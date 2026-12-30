//! IG-Now's audio engine: one place decides whether IG-Now is silent.
//!
//!   web_view_muted      = manual_mute || window_hidden
//!   Windows mixer level = the user's own for each device (`levels.rs`), muted by manual_mute
//!
//! On Windows, `ICoreWebView2_8::SetIsMuted` silences WebView2 directly before
//! touching the Windows Volume Mixer, `IsDocumentPlayingAudioChanged` wakes the
//! single `"ig-now-audio"` worker thread when playback begins, and
//! `ICoreWebView2Environment8::GetProcessInfos` discovers IG-Now's exact WebView2
//! processes (including its Audio Service) so every real audio session is branded
//! `"IG-Now"` with IG-Now's icon and unique group GUID — never creating a dummy
//! `IG-Now.exe` session or touching unrelated apps.
//! On macOS and Linux (Tauri), the same decision flows to `window.__ignowSyncAudioState`
//! (and WebKitGTK `set_is_muted` on Linux).

use std::sync::{Arc, Condvar, Mutex, Once};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};

#[cfg(windows)]
mod levels;
#[cfg(windows)]
mod mixer;

const INSTAGRAM_WINDOW_LABEL: &str = "instagram";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    pub supported: bool,
    pub muted: bool,
    pub user_muted: bool,
    pub hidden_muted: bool,
    pub volume: f32,
    pub peak: f32,
    pub active_sessions: u32,
}

/// Everything IG-Now's mute decision depends on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AudioDesiredState {
    pub manual_mute: bool,
    pub window_hidden: bool,
}

impl AudioDesiredState {
    pub fn web_view_muted(self) -> bool {
        self.manual_mute || self.window_hidden
    }

    #[cfg(any(windows, test))]
    pub fn mixer_muted(self) -> bool {
        self.manual_mute
    }
}

#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    WebView(bool),
    Mixer(bool),
}

/// The web view always goes first: unmuting the mixer while the window is
/// hidden must not let a burst of sound escape.
#[cfg(any(windows, test))]
fn plan(state: AudioDesiredState) -> [Step; 2] {
    [
        Step::WebView(state.web_view_muted()),
        Step::Mixer(state.mixer_muted()),
    ]
}

#[derive(Default)]
struct Shared {
    desired: AudioDesiredState,
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    playing: bool,
    generation: u64,
    /// The user moved a level in the Windows mixer.
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    mixer_changed: bool,
    /// A session or output device appeared: look until it is found.
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    sessions_changed: bool,
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    leaving: bool,
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    worker_running: bool,
}

/// What the mixer worker should do next.
#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Work {
    Leave,
    Pass(u64, AudioDesiredState),
    SaveLevels,
}

/// Tracks the latest desired state and a monotonic generation counter so stale
/// background work stops before overriding a newer decision.
#[derive(Default)]
pub struct AudioStateMachine {
    shared: Mutex<Shared>,
    #[cfg_attr(not(windows), allow(dead_code))]
    changed: Condvar,
}

impl AudioStateMachine {
    pub fn record_desired(&self, state: AudioDesiredState) -> u64 {
        let mut shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        shared.desired = state;
        shared.generation = shared.generation.wrapping_add(1);
        self.changed.notify_all();
        shared.generation
    }

    pub fn current(&self) -> (u64, AudioDesiredState) {
        let shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        (shared.generation, shared.desired)
    }

    #[cfg(windows)]
    fn request_pass(&self) -> u64 {
        let mut shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        shared.generation = shared.generation.wrapping_add(1);
        self.changed.notify_all();
        shared.generation
    }

    #[cfg(any(windows, test))]
    fn is_stale(&self, generation: u64) -> bool {
        let shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        shared.leaving || shared.generation != generation
    }

    #[cfg(any(windows, test))]
    fn set_playing(&self, playing: bool) {
        let mut shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        shared.playing = playing;
        if playing {
            shared.generation = shared.generation.wrapping_add(1);
            self.changed.notify_all();
        }
    }

    #[cfg(any(windows, test))]
    fn should_refresh(&self) -> bool {
        self.shared
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .playing
    }

    #[cfg(any(windows, test))]
    fn mixer_changed(&self) {
        let mut shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        shared.mixer_changed = true;
        self.changed.notify_all();
    }

    #[cfg(windows)]
    fn sessions_changed(&self) {
        let mut shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        shared.sessions_changed = true;
        shared.generation = shared.generation.wrapping_add(1);
        self.changed.notify_all();
    }

    #[cfg(windows)]
    fn take_sessions_changed(&self) -> bool {
        let mut shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        std::mem::take(&mut shared.sessions_changed)
    }

    #[cfg(any(windows, test))]
    fn wait_for_work(&self, handled: u64) -> Work {
        let guard = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        let mut shared = self
            .changed
            .wait_while(guard, |shared| {
                !shared.leaving && !shared.mixer_changed && shared.generation == handled
            })
            .unwrap_or_else(|p| p.into_inner());
        if shared.leaving {
            Work::Leave
        } else if shared.generation != handled {
            Work::Pass(shared.generation, shared.desired)
        } else {
            shared.mixer_changed = false;
            Work::SaveLevels
        }
    }

    /// Let a slider drag finish before saving, unless something else needs doing.
    #[cfg(windows)]
    fn settle(&self, handled: u64) {
        let guard = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        drop(self.changed.wait_timeout_while(
            guard,
            std::time::Duration::from_millis(250),
            |shared| !shared.leaving && shared.generation == handled,
        ));
    }

    #[cfg(any(windows, test))]
    fn worker_started(&self) {
        let mut shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        shared.worker_running = true;
    }

    #[cfg(any(windows, test))]
    fn worker_stopped(&self) {
        let mut shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        shared.worker_running = false;
        self.changed.notify_all();
    }

    /// Ask the worker to finish. Returns whether it did within `limit`.
    #[cfg(any(windows, test))]
    fn leave(&self, limit: std::time::Duration) -> bool {
        let mut shared = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        shared.leaving = true;
        self.changed.notify_all();
        let (shared, _) = self
            .changed
            .wait_timeout_while(shared, limit, |shared| shared.worker_running)
            .unwrap_or_else(|p| p.into_inner());
        !shared.worker_running
    }
}

pub struct AudioEngine {
    machine: AudioStateMachine,
    #[cfg_attr(not(windows), allow(dead_code))]
    worker: Once,
    #[cfg(windows)]
    last_pids: Mutex<Vec<u32>>,
}

impl AudioEngine {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            machine: AudioStateMachine::default(),
            worker: Once::new(),
            #[cfg(windows)]
            last_pids: Mutex::new(Vec::new()),
        })
    }

    /// Listen for the Instagram webview starting and stopping audio playback.
    #[cfg(windows)]
    pub fn attach(self: &Arc<Self>, window: &WebviewWindow) {
        use webview2_com::{
            IsDocumentPlayingAudioChangedEventHandler,
            Microsoft::Web::WebView2::Win32::ICoreWebView2_8,
        };
        use windows::core::Interface;
        let engine = self.clone();
        let _ = window.with_webview(move |view| {
            let subscribed = unsafe {
                (|| -> windows::core::Result<()> {
                    let core = view
                        .controller()
                        .CoreWebView2()?
                        .cast::<ICoreWebView2_8>()?;
                    let handler = IsDocumentPlayingAudioChangedEventHandler::create(Box::new(
                        move |sender, _| {
                            let Some(sender) = sender else {
                                return Ok(());
                            };
                            let mut playing = Default::default();
                            sender
                                .cast::<ICoreWebView2_8>()?
                                .IsDocumentPlayingAudio(&mut playing)?;
                            engine.machine.set_playing(playing.as_bool());
                            Ok(())
                        },
                    ));
                    let mut token = 0;
                    core.add_IsDocumentPlayingAudioChanged(&handler, &mut token)
                })()
            };
            if let Err(error) = subscribed {
                eprintln!("[IG-Now][Audio] cannot watch page audio: {error}");
            }
        });
    }

    #[cfg(not(windows))]
    pub fn attach(self: &Arc<Self>, _window: &WebviewWindow) {}

    /// Record the latest desired audio state and apply it to WebView + mixer.
    pub fn sync(self: &Arc<Self>, app: &AppHandle, manual_mute: bool, window_hidden: bool) {
        self.machine.record_desired(AudioDesiredState {
            manual_mute,
            window_hidden,
        });
        self.apply_to_page(app);
        #[cfg(windows)]
        {
            let (engine, app) = (self.clone(), app.clone());
            self.worker.call_once(|| {
                self.machine.worker_started();
                let started = std::thread::Builder::new()
                    .name("ig-now-audio".into())
                    .spawn(move || engine.keep_mixer_in_step(app));
                if let Err(error) = started {
                    self.machine.worker_stopped();
                    eprintln!("[IG-Now][Audio] mixer worker did not start: {error}");
                }
            });
        }
    }

    /// Save the user's mixer levels and give Windows back the shared one. Call
    /// after silencing the page, right before the app exits.
    pub fn shutdown(self: &Arc<Self>) {
        #[cfg(windows)]
        if !self.machine.leave(std::time::Duration::from_millis(500)) {
            eprintln!("[IG-Now][Audio] mixer worker did not finish in time");
        }
    }

    /// Read the Instagram window's current visibility/minimized state and sync.
    pub fn sync_live(self: &Arc<Self>, app: &AppHandle, manual_mute: bool) {
        let hidden = app
            .get_webview_window(INSTAGRAM_WINDOW_LABEL)
            .is_some_and(|w| {
                crate::is_window_hidden_state(w.is_minimized().ok(), w.is_visible().ok())
            });
        self.sync(app, manual_mute, hidden);
    }

    /// Called about every 30 s: catches newly connected output devices or
    /// restarted WebView2 audio processes while audio plays.
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    pub fn refresh_while_playing(
        self: &Arc<Self>,
        app: &AppHandle,
        manual_mute: bool,
        window_hidden: bool,
    ) {
        let wanted = AudioDesiredState {
            manual_mute,
            window_hidden,
        };
        if self.machine.current().1 != wanted {
            self.sync(app, manual_mute, window_hidden);
            return;
        }
        #[cfg(windows)]
        if self.machine.should_refresh() {
            self.machine.request_pass();
        }
    }

    /// Read-only live status for Settings -> Audio meter.
    pub fn status(self: &Arc<Self>, app: &AppHandle) -> AudioStatus {
        let (_, state) = self.machine.current();
        #[cfg(windows)]
        {
            let mut pids = self
                .last_pids
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone();
            let mut refreshed = false;
            if pids.is_empty() {
                if let Some(fresh) = self.confirm_web_view(app) {
                    pids = fresh;
                    refreshed = true;
                }
            }
            let status = mixer::read_status(&pids, state.manual_mute, state.window_hidden);
            if status.active_sessions == 0 && !refreshed && self.machine.should_refresh() {
                if let Some(fresh) = self.confirm_web_view(app) {
                    return mixer::read_status(&fresh, state.manual_mute, state.window_hidden);
                }
            }
            status
        }
        #[cfg(not(windows))]
        {
            let _ = app;
            AudioStatus {
                supported: false,
                muted: state.web_view_muted(),
                user_muted: state.manual_mute,
                hidden_muted: state.window_hidden,
                volume: 1.0,
                peak: 0.0,
                active_sessions: 0,
            }
        }
    }

    /// Non-blocking UI-thread sync: reads the newest state inside the closure so
    /// an earlier call can never overwrite a later state.
    fn apply_to_page(self: &Arc<Self>, app: &AppHandle) {
        let (engine, handle) = (self.clone(), app.clone());
        let _ = app.run_on_main_thread(move || {
            let Some(window) = handle.get_webview_window(INSTAGRAM_WINDOW_LABEL) else {
                return;
            };
            let state = engine.machine.current().1;
            #[cfg(windows)]
            {
                let engine_for_wv = engine.clone();
                let _ = window.with_webview(move |view| {
                    let _ = engine_for_wv.mute_web_view(&view);
                });
            }
            #[cfg(target_os = "linux")]
            {
                use webkit2gtk::WebViewExt;
                let muted = state.web_view_muted();
                let _ = window.with_webview(move |platform_webview| {
                    platform_webview.inner().set_is_muted(muted);
                });
            }
            let _ = window.eval(format!(
                "if (window.__ignowSyncAudioState) window.__ignowSyncAudioState({{ manualMute: {}, muted: {} }});",
                state.manual_mute,
                state.web_view_muted()
            ));
        });
    }

    /// UI thread only.
    #[cfg(windows)]
    fn mute_web_view(&self, view: &tauri::webview::PlatformWebview) -> windows::core::Result<()> {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
        use windows::core::Interface;
        let muted = self.machine.current().1.web_view_muted();
        unsafe {
            view.controller()
                .CoreWebView2()?
                .cast::<ICoreWebView2_8>()?
                .SetIsMuted(muted)
        }
    }

    /// Mute WebView2 on the UI thread, wait up to 250 ms without holding any
    /// lock, and return IG-Now's exact WebView2 process IDs (including Audio Service).
    #[cfg(windows)]
    fn confirm_web_view(self: &Arc<Self>, app: &AppHandle) -> Option<Vec<u32>> {
        let window = app.get_webview_window(INSTAGRAM_WINDOW_LABEL)?;
        let (reply, answer) = std::sync::mpsc::sync_channel(1);
        let engine = self.clone();
        window
            .with_webview(move |view| {
                let result = engine
                    .mute_web_view(&view)
                    .and_then(|()| web_view_processes(&view));
                let _ = reply.try_send(result.ok());
            })
            .ok()?;
        let pids = answer
            .recv_timeout(std::time::Duration::from_millis(250))
            .ok()??;
        *self.last_pids.lock().unwrap_or_else(|p| p.into_inner()) = pids.clone();
        Some(pids)
    }

    #[cfg(windows)]
    fn keep_mixer_in_step(self: Arc<Self>, app: AppHandle) {
        let waker = self.clone();
        let level_changed = Arc::new(move || waker.machine.mixer_changed());
        let waker = self.clone();
        let sessions_changed = Arc::new(move || waker.machine.sessions_changed());
        let mut mixer = match mixer::Mixer::open(
            app.path().app_data_dir().ok(),
            level_changed,
            sessions_changed,
        ) {
            Ok(mixer) => mixer,
            Err(error) => {
                self.machine.worker_stopped();
                eprintln!("[IG-Now][Audio] Windows mixer unavailable: {error}");
                return;
            }
        };
        let mut handled = 0;
        loop {
            let (generation, state) = match self.machine.wait_for_work(handled) {
                Work::Pass(generation, state) => (generation, state),
                Work::SaveLevels => {
                    self.machine.settle(handled);
                    mixer.save_changes();
                    continue;
                }
                Work::Leave => break,
            };
            handled = generation;
            let expect_new = self.machine.take_sessions_changed();
            // WebView2 opens its audio session a moment after playback starts.
            for attempt in 0..session_tries(self.machine.should_refresh(), state) {
                if attempt > 0 {
                    std::thread::sleep(std::time::Duration::from_millis(if attempt < 4 {
                        35
                    } else {
                        100
                    }));
                }
                if self.machine.is_stale(generation) {
                    break;
                }
                let mut processes = None;
                let mut found = false;
                for step in plan(state) {
                    match (step, &processes) {
                        (Step::WebView(_), _) => processes = self.confirm_web_view(&app),
                        (Step::Mixer(muted), Some(ids)) => {
                            let applied = mixer.apply(ids, muted);
                            // Windows may list a new session a moment after announcing it.
                            found = applied.new_sessions > 0
                                || (applied.sessions > 0 && (!expect_new || attempt >= 3));
                        }
                        (Step::Mixer(_), None) => {}
                    }
                }
                if found {
                    break;
                }
            }
        }
        mixer.restore_shared();
        self.machine.worker_stopped();
    }
}

/// Retry budget (4x 35 ms then 100 ms up to ~3 s whenever sound is expected,
/// including right after an unmute or restore before a second playing event fires).
#[cfg(any(windows, test))]
fn session_tries(_playing: bool, state: AudioDesiredState) -> usize {
    if !state.web_view_muted() {
        30
    } else {
        4
    }
}

/// UI thread only. Returns every process in IG-Now's WebView2 environment
/// (including WebView2's Audio Service process) without scanning unrelated apps.
#[cfg(windows)]
fn web_view_processes(view: &tauri::webview::PlatformWebview) -> windows::core::Result<Vec<u32>> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment8;
    use windows::core::Interface;
    unsafe {
        let infos = view
            .environment()
            .cast::<ICoreWebView2Environment8>()?
            .GetProcessInfos()?;
        let mut count = 0;
        infos.Count(&mut count)?;
        (0..count)
            .map(|index| {
                let mut id = 0;
                infos.GetValueAtIndex(index)?.ProcessId(&mut id)?;
                Ok(id as u32)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VISIBLE: AudioDesiredState = AudioDesiredState {
        manual_mute: false,
        window_hidden: false,
    };
    const HIDDEN: AudioDesiredState = AudioDesiredState {
        manual_mute: false,
        window_hidden: true,
    };
    const MANUAL: AudioDesiredState = AudioDesiredState {
        manual_mute: true,
        window_hidden: false,
    };
    const MANUAL_HIDDEN: AudioDesiredState = AudioDesiredState {
        manual_mute: true,
        window_hidden: true,
    };

    #[test]
    fn web_view_is_silent_when_hidden_or_manually_muted() {
        assert!(!VISIBLE.web_view_muted());
        assert!(HIDDEN.web_view_muted());
        assert!(MANUAL.web_view_muted());
        assert!(MANUAL_HIDDEN.web_view_muted());
    }

    #[test]
    fn mixer_mute_follows_only_manual_mute() {
        assert!(!VISIBLE.mixer_muted());
        assert!(
            !HIDDEN.mixer_muted(),
            "hiding must not mute the Windows Volume Mixer entry"
        );
        assert!(MANUAL.mixer_muted());
        assert!(MANUAL_HIDDEN.mixer_muted());
    }

    #[test]
    fn plan_silences_web_view_before_mixer() {
        assert_eq!(plan(HIDDEN), [Step::WebView(true), Step::Mixer(false)]);
        assert_eq!(plan(MANUAL), [Step::WebView(true), Step::Mixer(true)]);
        assert_eq!(plan(VISIBLE), [Step::WebView(false), Step::Mixer(false)]);
    }

    #[test]
    fn newer_generation_invalidates_older_pass() {
        let machine = AudioStateMachine::default();
        let hide = machine.record_desired(HIDDEN);
        let show = machine.record_desired(VISIBLE);
        assert!(machine.is_stale(hide));
        assert!(!machine.is_stale(show));
        assert_eq!(machine.current(), (show, VISIBLE));
    }

    #[test]
    fn playing_event_wakes_pass_and_extends_retry_budget() {
        let machine = AudioStateMachine::default();
        let initial = machine.record_desired(VISIBLE);
        assert!(!machine.should_refresh());
        machine.set_playing(true);
        assert!(machine.should_refresh());
        assert!(machine.is_stale(initial));
        assert_eq!(session_tries(true, VISIBLE), 30);
        assert_eq!(session_tries(false, VISIBLE), 30);
        assert_eq!(session_tries(true, HIDDEN), 4);
        assert_eq!(session_tries(false, MANUAL), 4);
        machine.set_playing(false);
        assert!(!machine.should_refresh());
    }

    #[test]
    fn a_mixer_change_wakes_the_worker_without_a_full_pass() {
        let machine = AudioStateMachine::default();
        let handled = machine.record_desired(VISIBLE);
        machine.mixer_changed();
        assert!(!machine.is_stale(handled), "no page work for a slider move");
        assert_eq!(machine.wait_for_work(handled), Work::SaveLevels);
        machine.record_desired(MANUAL);
        assert!(matches!(
            machine.wait_for_work(handled),
            Work::Pass(_, MANUAL)
        ));
    }

    #[test]
    fn leaving_wins_over_everything_and_is_acknowledged() {
        let machine = Arc::new(AudioStateMachine::default());
        let handled = machine.record_desired(VISIBLE);
        machine.worker_started();
        let worker = {
            let machine = machine.clone();
            std::thread::spawn(move || {
                assert_eq!(machine.wait_for_work(handled), Work::Leave);
                machine.worker_stopped();
            })
        };
        assert!(machine.leave(std::time::Duration::from_millis(500)));
        worker.join().unwrap();
    }

    #[test]
    fn leaving_without_a_worker_does_not_wait() {
        let machine = AudioStateMachine::default();
        let start = std::time::Instant::now();
        assert!(machine.leave(std::time::Duration::from_millis(500)));
        assert!(start.elapsed().as_millis() < 100);
    }
}
