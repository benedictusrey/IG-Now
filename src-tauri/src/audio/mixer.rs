//! IG-Now's entry in the Windows Volume Mixer (real WebView2 sessions only).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;

use windows::core::{implement, Interface, Ref, Result, BOOL, GUID, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{
    eRender, AudioSessionDisconnectReason, AudioSessionState, AudioSessionStateExpired, EDataFlow,
    ERole, IAudioSessionControl, IAudioSessionControl2, IAudioSessionEvents,
    IAudioSessionEvents_Impl, IAudioSessionManager2, IAudioSessionNotification,
    IAudioSessionNotification_Impl, IMMDevice, IMMDeviceEnumerator, IMMNotificationClient,
    IMMNotificationClient_Impl, ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE,
    DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};

use super::levels::{wanted, Level, LevelStore, SharedLevels};
use super::AudioStatus;

/// Groups every IG-Now WebView2 audio session into one Windows Volume Mixer entry.
/// Dedicated IG-Now GUID (distinct from TubeNow and other Tauri apps).
pub(crate) const IG_NOW_AUDIO_GROUP: GUID = GUID::from_u128(0x9e4d2f10_6a7b_4c88_a1e9_72c3d8b12301);
/// Marks IG-Now's own level writes, so they are not mistaken for the user's.
const IG_NOW_WRITE: GUID = GUID::from_u128(0x4b1f7c52_93de_4a06_b8c1_5d20e7a9f314);
const APP_DISPLAY_NAME: &str = "IG-Now";

pub struct Mixer {
    devices: IMMDeviceEnumerator,
    icon: Option<HSTRING>,
    known: HashMap<String, Session>,
    /// Other apps' sessions that share IG-Now's saved level. Never written to.
    others: HashMap<String, Session>,
    manual_mute: Option<bool>,
    levels: LevelStore,
    shared: SharedLevels,
    changes: Receiver<Change>,
    report: Sender<Change>,
    level_changed: Signal,
    /// Output devices that report new sessions.
    watched: HashMap<String, WatchedDevice>,
    device_listener: Option<IMMNotificationClient>,
    sessions_changed: Signal,
}

/// Called from Core Audio threads, so it must return at once.
pub type Signal = Arc<dyn Fn() + Send + Sync>;

pub struct Applied {
    pub sessions: usize,
    pub new_sessions: usize,
}

struct WatchedDevice {
    manager: IAudioSessionManager2,
    listener: IAudioSessionNotification,
}

impl WatchedDevice {
    fn new(manager: IAudioSessionManager2, opened: Signal) -> Result<Self> {
        let listener: IAudioSessionNotification = SessionListener { opened }.into();
        unsafe {
            manager.RegisterSessionNotification(&listener)?;
            // Windows sends nothing until the sessions were listed once.
            manager.GetSessionEnumerator()?.GetCount()?;
        }
        Ok(Self { manager, listener })
    }
}

impl Drop for WatchedDevice {
    fn drop(&mut self) {
        unsafe {
            let _ = self.manager.UnregisterSessionNotification(&self.listener);
        }
    }
}

#[implement(IAudioSessionNotification)]
struct SessionListener {
    opened: Signal,
}

#[allow(non_snake_case)]
impl IAudioSessionNotification_Impl for SessionListener_Impl {
    fn OnSessionCreated(&self, _: Ref<'_, IAudioSessionControl>) -> Result<()> {
        (self.opened)();
        Ok(())
    }
}

#[implement(IMMNotificationClient)]
struct DeviceListener {
    changed: Signal,
}

#[allow(non_snake_case)]
impl IMMNotificationClient_Impl for DeviceListener_Impl {
    fn OnDeviceStateChanged(&self, _: &PCWSTR, _: DEVICE_STATE) -> Result<()> {
        (self.changed)();
        Ok(())
    }
    fn OnDefaultDeviceChanged(&self, _: EDataFlow, _: ERole, _: &PCWSTR) -> Result<()> {
        (self.changed)();
        Ok(())
    }
    fn OnDeviceAdded(&self, _: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn OnDeviceRemoved(&self, _: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn OnPropertyValueChanged(&self, _: &PCWSTR, _: &PROPERTYKEY) -> Result<()> {
        Ok(())
    }
}

impl Drop for Mixer {
    fn drop(&mut self) {
        if let Some(listener) = &self.device_listener {
            unsafe {
                let _ = self
                    .devices
                    .UnregisterEndpointNotificationCallback(listener);
            }
        }
    }
}

type Change = (Source, Level);

#[derive(Clone, PartialEq, Eq, Hash)]
enum Source {
    IgNow { device: String },
    OtherApp { device: String, session: String },
}

/// One live session, watched for level changes until it is dropped.
struct Session {
    device: String,
    /// The key under which Windows saves the level; other WebView2 apps share it.
    saved_as: String,
    control: IAudioSessionControl2,
    watcher: IAudioSessionEvents,
}

impl Drop for Session {
    fn drop(&mut self) {
        unsafe {
            let _ = self
                .control
                .UnregisterAudioSessionNotification(&self.watcher);
        }
    }
}

/// Runs on a Core Audio thread, so it only passes the new level on.
#[implement(IAudioSessionEvents)]
struct Watcher {
    source: Source,
    report: Sender<Change>,
    wake: Signal,
    closed: Signal,
}

#[allow(non_snake_case)]
impl IAudioSessionEvents_Impl for Watcher_Impl {
    fn OnSimpleVolumeChanged(&self, volume: f32, muted: BOOL, context: *const GUID) -> Result<()> {
        if unsafe { context.as_ref() } != Some(&IG_NOW_WRITE) {
            let level = Level {
                volume,
                muted: muted.as_bool(),
            };
            if self.report.send((self.source.clone(), level)).is_ok() {
                (self.wake)();
            }
        }
        Ok(())
    }
    fn OnDisplayNameChanged(&self, _: &PCWSTR, _: *const GUID) -> Result<()> {
        Ok(())
    }
    fn OnIconPathChanged(&self, _: &PCWSTR, _: *const GUID) -> Result<()> {
        Ok(())
    }
    fn OnChannelVolumeChanged(&self, _: u32, _: *const f32, _: u32, _: *const GUID) -> Result<()> {
        Ok(())
    }
    fn OnGroupingParamChanged(&self, _: *const GUID, _: *const GUID) -> Result<()> {
        Ok(())
    }
    fn OnStateChanged(&self, state: AudioSessionState) -> Result<()> {
        if state == AudioSessionStateExpired {
            (self.closed)();
        }
        Ok(())
    }
    fn OnSessionDisconnected(&self, _: AudioSessionDisconnectReason) -> Result<()> {
        Ok(())
    }
}

impl Mixer {
    /// Call once, on the long-lived `"ig-now-audio"` worker thread.
    /// `level_changed` means the user moved a level and `save_changes` should
    /// follow; `sessions_changed` means a session or device came or went and
    /// `apply` should follow.
    pub fn open(
        state_dir: Option<PathBuf>,
        level_changed: Signal,
        sessions_changed: Signal,
    ) -> Result<Self> {
        let (report, changes) = channel();
        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                return Err(windows::core::Error::from(hr));
            }
            let devices: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let listener: IMMNotificationClient = DeviceListener {
                changed: sessions_changed.clone(),
            }
            .into();
            let device_listener = match devices.RegisterEndpointNotificationCallback(&listener) {
                Ok(()) => Some(listener),
                Err(error) => {
                    eprintln!("[IG-Now][Audio] cannot watch output devices: {error}");
                    None
                }
            };
            Ok(Self {
                devices,
                icon: std::env::current_exe()
                    .ok()
                    .map(|exe| HSTRING::from(icon_location(&exe))),
                known: HashMap::new(),
                others: HashMap::new(),
                manual_mute: None,
                levels: LevelStore::load(state_dir.clone()),
                shared: SharedLevels::load(state_dir),
                changes,
                report,
                level_changed,
                watched: HashMap::new(),
                device_listener,
                sessions_changed,
            })
        }
    }

    /// Set, brand and group the sessions owned by `processes` on every active
    /// output device.
    pub fn apply(&mut self, processes: &[u32], manual_mute: bool) -> Applied {
        // Changes made so far belong to the previous "Mute IG-Now" state.
        self.save_changes();
        self.watch_devices();
        let mut present = HashMap::new();
        let mut new_sessions = 0;
        for (device, control) in enumerate_sessions_for_pids(&self.devices, processes) {
            match self.update(device, control, manual_mute) {
                Ok((id, session, is_new)) => {
                    present.insert(id, session);
                    new_sessions += usize::from(is_new);
                }
                Err(error) => eprintln!("[IG-Now][Audio] cannot update a mixer entry: {error}"),
            }
        }
        // Forget closed sessions so a reconnected headset or restarted audio process counts as new.
        self.known = present;
        self.manual_mute = Some(manual_mute);
        self.look_at_other_apps();
        Applied {
            sessions: self.known.len(),
            new_sessions,
        }
    }

    /// Ask every active output device to report new sessions.
    fn watch_devices(&mut self) {
        let mut present = HashMap::new();
        for device in active_devices(&self.devices) {
            let Ok(id) = (unsafe { device.GetId().and_then(|raw| take_string(raw)) }) else {
                continue;
            };
            let watched = self.watched.remove(&id).or_else(|| {
                let manager = unsafe { device.Activate(CLSCTX_ALL, None) }.ok()?;
                WatchedDevice::new(manager, self.sessions_changed.clone()).ok()
            });
            if let Some(watched) = watched {
                present.insert(id, watched);
            }
        }
        self.watched = present;
    }

    /// Read, never write, the sessions that share IG-Now's saved level, so that a
    /// level the user gave another app is not overwritten when IG-Now exits.
    fn look_at_other_apps(&mut self) {
        let mut present = HashMap::new();
        for device in active_devices(&self.devices) {
            for (device, control) in device_sessions(&device).unwrap_or_default() {
                if let Ok(Some((id, session))) = self.look_at(device, control) {
                    present.insert(id, session);
                }
            }
        }
        // Let go of closed sessions, or their mixer entries could stay.
        self.others = present;
    }

    fn look_at(
        &mut self,
        device: String,
        control: IAudioSessionControl2,
    ) -> Result<Option<(String, Session)>> {
        unsafe {
            let id = take_string(control.GetSessionInstanceIdentifier()?)?;
            let saved_as = take_string(control.GetSessionIdentifier()?)?;
            let shares = self.known.values().any(|own| own.saved_as == saved_as);
            if !shares
                || self.known.contains_key(&id)
                || control.GetState()? == AudioSessionStateExpired
            {
                return Ok(None);
            }
            let session = match self.others.remove(&id) {
                Some(session) => session,
                None => {
                    let source = Source::OtherApp {
                        device: device.clone(),
                        session: id.clone(),
                    };
                    self.watch(device, saved_as, control, source)?
                }
            };
            self.shared
                .other_seen(&session.device, &id, level_of(&session.control)?);
            Ok(Some((id, session)))
        }
    }

    unsafe fn watch(
        &self,
        device: String,
        saved_as: String,
        control: IAudioSessionControl2,
        source: Source,
    ) -> Result<Session> {
        let watcher: IAudioSessionEvents = Watcher {
            source,
            report: self.report.clone(),
            wake: self.level_changed.clone(),
            closed: self.sessions_changed.clone(),
        }
        .into();
        control.RegisterAudioSessionNotification(&watcher)?;
        Ok(Session {
            device,
            saved_as,
            control,
            watcher,
        })
    }

    /// Store the levels the user set in the mixer since the last call.
    pub fn save_changes(&mut self) {
        let latest: HashMap<Source, Level> = self.changes.try_iter().collect();
        for (source, level) in latest {
            match source {
                Source::IgNow { device } => {
                    self.levels
                        .observe(&device, level, self.manual_mute.unwrap_or(false));
                    self.shared.wrote(&device, level);
                }
                Source::OtherApp { device, session } => {
                    self.shared.other_seen(&device, &session, level);
                }
            }
        }
    }

    /// Give Windows back the level it had saved before IG-Now started, because
    /// the next WebView2 app to play sound will inherit it. Silence the page first.
    pub fn restore_shared(&mut self) {
        self.save_changes();
        self.look_at_other_apps();
        for session in self.known.values() {
            let Some(level) = self.shared.to_restore(&session.device) else {
                continue;
            };
            if let Err(error) = unsafe { set_level(&session.control, level) } {
                eprintln!("[IG-Now][Audio] cannot restore a mixer level: {error}");
            }
        }
        for session in self.known.values() {
            self.shared.restored(&session.device);
        }
    }

    fn update(
        &mut self,
        device: String,
        control: IAudioSessionControl2,
        manual_mute: bool,
    ) -> Result<(String, Session, bool)> {
        unsafe {
            let id = take_string(control.GetSessionInstanceIdentifier()?)?;
            let level = wanted(self.levels.get(&device), manual_mute);
            if let Some(session) = self.known.remove(&id) {
                if self.manual_mute != Some(manual_mute) {
                    session
                        .control
                        .cast::<ISimpleAudioVolume>()?
                        .SetMute(level.muted, &IG_NOW_WRITE)?;
                    self.shared
                        .wrote(&session.device, level_of(&session.control)?);
                }
                return Ok((id, session, false));
            }
            // Windows Settings reads the icon and name once, when the session
            // appears, so set them before anything else and the icon first.
            if let Some(icon) = &self.icon {
                control.SetIconPath(icon, std::ptr::null())?;
            }
            control.SetDisplayName(&HSTRING::from(APP_DISPLAY_NAME), std::ptr::null())?;
            let saved_as = take_string(control.GetSessionIdentifier()?)?;
            let source = Source::IgNow {
                device: device.clone(),
            };
            let session = self.watch(device, saved_as, control, source)?;
            let control = &session.control;
            self.shared
                .session_opened(&session.device, level_of(control)?);
            set_level(control, level)?;
            self.shared.wrote(&session.device, level);
            control.SetDuckingPreference(true)?;
            control.SetGroupingParam(&IG_NOW_AUDIO_GROUP, std::ptr::null())?;
            Ok((id, session, true))
        }
    }
}

/// Mute before changing the volume and unmute after it, so nothing gets loud between.
unsafe fn set_level(control: &IAudioSessionControl2, level: Level) -> Result<()> {
    let volume = control.cast::<ISimpleAudioVolume>()?;
    if level.muted {
        volume.SetMute(true, &IG_NOW_WRITE)?;
    }
    volume.SetMasterVolume(level.volume, &IG_NOW_WRITE)?;
    if !level.muted {
        volume.SetMute(false, &IG_NOW_WRITE)?;
    }
    Ok(())
}

unsafe fn level_of(control: &IAudioSessionControl2) -> Result<Level> {
    let volume = control.cast::<ISimpleAudioVolume>()?;
    Ok(Level {
        volume: volume.GetMasterVolume()?,
        muted: volume.GetMute()?.as_bool(),
    })
}

/// Copy a string Core Audio allocated, then free it.
unsafe fn take_string(raw: PWSTR) -> Result<String> {
    let text = raw.to_string();
    CoTaskMemFree(Some(raw.0.cast()));
    Ok(text?)
}

/// Read-only Settings Audio meter query over the exact WebView2 `processes` list.
/// Never brands, creates dummy sessions, or mutates volume/mute state.
pub fn read_status(processes: &[u32], user_muted: bool, hidden_muted: bool) -> AudioStatus {
    let mut active_sessions = 0u32;
    let mut any_muted = false;
    let mut max_volume = 0.0f32;
    let mut max_peak = 0.0f32;

    if !processes.is_empty() {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            if hr.is_ok() || hr == RPC_E_CHANGED_MODE {
                if let Ok(devices) = CoCreateInstance::<_, IMMDeviceEnumerator>(
                    &MMDeviceEnumerator,
                    None,
                    CLSCTX_ALL,
                ) {
                    let sessions = enumerate_sessions_for_pids(&devices, processes);
                    for (_, session) in &sessions {
                        active_sessions += 1;
                        if let Ok(volume) = session.cast::<ISimpleAudioVolume>() {
                            if matches!(volume.GetMute(), Ok(m) if m.as_bool()) {
                                any_muted = true;
                            }
                            if let Ok(level) = volume.GetMasterVolume() {
                                if level > max_volume {
                                    max_volume = level;
                                }
                            }
                        }
                        if let Ok(meter) = session.cast::<IAudioMeterInformation>() {
                            if let Ok(peak) = meter.GetPeakValue() {
                                if peak > max_peak {
                                    max_peak = peak;
                                }
                            }
                        }
                    }
                    // Drop COM sessions and device enumerator before CoUninitialize.
                    drop(sessions);
                    drop(devices);
                }
                if hr.is_ok() {
                    CoUninitialize();
                }
            }
        }
    }

    AudioStatus {
        supported: true,
        muted: any_muted || user_muted || hidden_muted,
        user_muted,
        hidden_muted,
        volume: if active_sessions > 0 { max_volume } else { 1.0 },
        peak: max_peak.clamp(0.0, 1.0),
        active_sessions,
    }
}

fn enumerate_sessions_for_pids(
    devices: &IMMDeviceEnumerator,
    processes: &[u32],
) -> Vec<(String, IAudioSessionControl2)> {
    if processes.is_empty() {
        return Vec::new();
    }
    // Skip any output device that vanishes or refuses enumeration so the rest succeed.
    active_devices(devices)
        .iter()
        .flat_map(|device| device_sessions(device).unwrap_or_default())
        .filter(|(_, session)| {
            unsafe { session.GetProcessId() }.is_ok_and(|id| processes.contains(&id))
        })
        .collect()
}

fn active_devices(devices: &IMMDeviceEnumerator) -> Vec<IMMDevice> {
    unsafe {
        devices
            .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
            .and_then(|collection| {
                (0..collection.GetCount()?)
                    .map(|index| collection.Item(index))
                    .collect::<Result<Vec<_>>>()
            })
            .unwrap_or_default()
    }
}

fn device_sessions(device: &IMMDevice) -> Result<Vec<(String, IAudioSessionControl2)>> {
    unsafe {
        let id = take_string(device.GetId()?)?;
        let list = device
            .Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)?
            .GetSessionEnumerator()?;
        (0..list.GetCount()?)
            .map(|index| Ok((id.clone(), list.GetSession(index)?.cast()?)))
            .collect()
    }
}

/// `<program>,0`: the first icon resource embedded inside `IG-Now.exe`.
pub(crate) fn icon_location(program: &Path) -> String {
    format!("{},0", program.display())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    use windows::Win32::Media::Audio::{eConsole, IAudioClient, AUDCLNT_SHAREMODE_SHARED};

    /// A real, never-started stream of this process on the default output device,
    /// left at the level another app with the same program path would leave.
    struct Stream {
        _client: IAudioClient,
        volume: ISimpleAudioVolume,
        session: IAudioSessionControl2,
        device: String,
    }

    impl Stream {
        fn inherited(volume: f32, muted: bool) -> Self {
            let stream = Self::open();
            stream.set(volume, muted);
            stream
        }

        fn open() -> Self {
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let devices: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).unwrap();
                let device = devices.GetDefaultAudioEndpoint(eRender, eConsole).unwrap();
                let client: IAudioClient = device.Activate(CLSCTX_ALL, None).unwrap();
                let format = client.GetMixFormat().unwrap();
                client
                    .Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 1_000_000, 0, format, None)
                    .unwrap();
                CoTaskMemFree(Some(format.cast()));
                Self {
                    volume: client.GetService().unwrap(),
                    session: client
                        .GetService::<windows::Win32::Media::Audio::IAudioSessionControl>()
                        .unwrap()
                        .cast()
                        .unwrap(),
                    device: take_string(device.GetId().unwrap()).unwrap(),
                    _client: client,
                }
            }
        }

        /// Change the level the way the Windows mixer does: without IG-Now's mark.
        fn set(&self, volume: f32, muted: bool) {
            unsafe {
                self.volume
                    .SetMasterVolume(volume, std::ptr::null())
                    .unwrap();
                self.volume.SetMute(muted, std::ptr::null()).unwrap();
            }
        }

        fn level(&self) -> (f32, bool) {
            unsafe {
                (
                    self.volume.GetMasterVolume().unwrap(),
                    self.volume.GetMute().unwrap().as_bool(),
                )
            }
        }
    }

    fn mixer() -> Mixer {
        Mixer::open(None, Arc::new(|| {}), Arc::new(|| {})).unwrap()
    }

    fn me() -> [u32; 1] {
        [std::process::id()]
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_new_session_uses_ig_nows_level_not_the_inherited_one() {
        let stream = Stream::inherited(0.3, true);
        let mut mixer = mixer();
        assert!(mixer.apply(&me(), false).new_sessions >= 1);
        assert_eq!(stream.level(), (1.0, false));
        let name = unsafe { take_string(stream.session.GetDisplayName().unwrap()).unwrap() };
        assert_eq!(name, "IG-Now");
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_refresh_leaves_a_mixer_change_alone() {
        let stream = Stream::inherited(1.0, false);
        let mut mixer = mixer();
        mixer.apply(&me(), false);
        stream.set(0.4, true);
        mixer.apply(&me(), false);
        assert_eq!(stream.level(), (0.4, true));
    }

    /// Core Audio reports level changes on its own thread, a moment later.
    fn wait_for(mut done: impl FnMut() -> bool) -> bool {
        for _ in 0..50 {
            if done() {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        false
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_mixer_change_is_saved_without_another_pass() {
        let stream = Stream::inherited(1.0, false);
        let woken = Arc::new(AtomicBool::new(false));
        let flag = woken.clone();
        let mut mixer = Mixer::open(
            None,
            Arc::new(move || flag.store(true, Ordering::SeqCst)),
            Arc::new(|| {}),
        )
        .unwrap();
        mixer.apply(&me(), false);
        stream.set(0.25, true);
        assert!(wait_for(|| {
            mixer.save_changes();
            mixer.levels.get(&stream.device)
                == Level {
                    volume: 0.25,
                    muted: true,
                }
        }));
        assert!(woken.load(Ordering::SeqCst), "the worker must be woken");
    }

    #[test]
    #[ignore = "needs an output device"]
    fn ig_nows_own_writes_are_not_saved() {
        let stream = Stream::inherited(0.3, true);
        let woken = Arc::new(AtomicBool::new(false));
        let flag = woken.clone();
        let mut mixer = Mixer::open(
            None,
            Arc::new(move || flag.store(true, Ordering::SeqCst)),
            Arc::new(|| {}),
        )
        .unwrap();
        mixer.apply(&me(), true);
        mixer.apply(&me(), false);
        assert!(!wait_for(|| woken.load(Ordering::SeqCst)));
        mixer.save_changes();
        assert_eq!(mixer.levels.get(&stream.device), Level::default());
    }

    #[test]
    #[ignore = "needs an output device"]
    fn exit_puts_the_shared_level_back() {
        let stream = Stream::inherited(0.3, true);
        let mut mixer = mixer();
        mixer.apply(&me(), false);
        stream.set(0.6, false);
        assert!(wait_for(|| {
            mixer.save_changes();
            mixer.levels.get(&stream.device).volume == 0.6
        }));
        mixer.restore_shared();
        assert_eq!(stream.level(), (0.3, true));
        mixer.save_changes();
        assert_eq!(mixer.levels.get(&stream.device).volume, 0.6);
    }

    /// Windows saves the level of an open session a few seconds late.
    fn let_windows_save() {
        std::thread::sleep(std::time::Duration::from_secs(7));
    }

    /// Another app with the same program path: this test program, started again.
    /// It prints the level it starts at, then sets each level it is told to.
    struct OtherApp {
        child: std::process::Child,
        said: std::io::Lines<std::io::BufReader<std::process::ChildStdout>>,
    }

    impl OtherApp {
        fn start() -> (Self, String) {
            use std::io::BufRead;
            use std::process::Stdio;
            let mut child = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--ignored", "--exact", "--nocapture"])
                .arg("audio::mixer::tests::other_app_process")
                .env("IGNOW_TEST_OTHER_APP", "1")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let said = std::io::BufReader::new(child.stdout.take().unwrap()).lines();
            let mut app = Self { child, said };
            let level = app.answer();
            (app, level)
        }

        fn answer(&mut self) -> String {
            self.said
                .by_ref()
                .map(|line| line.unwrap())
                .find_map(|line| line.split_once("level=").map(|(_, l)| l.to_string()))
                .unwrap()
        }

        fn set(&mut self, volume: f32, muted: bool) {
            use std::io::Write;
            writeln!(self.child.stdin.as_mut().unwrap(), "{volume} {muted}").unwrap();
            self.answer();
        }

        fn quit(mut self) {
            drop(self.child.stdin.take());
            self.child.wait().unwrap();
        }
    }

    #[test]
    #[ignore = "helper process for the tests below"]
    fn other_app_process() {
        if std::env::var_os("IGNOW_TEST_OTHER_APP").is_none() {
            return;
        }
        let stream = Stream::open();
        println!("\nlevel={:?}", stream.level());
        for line in std::io::stdin().lines() {
            let line = line.unwrap();
            let (volume, muted) = line.split_once(' ').unwrap();
            stream.set(volume.parse().unwrap(), muted.parse().unwrap());
            println!("\nlevel={:?}", stream.level());
        }
    }

    #[test]
    #[ignore = "needs an output device"]
    fn another_app_never_starts_at_ig_nows_level_after_ig_now_quits() {
        let stream = Stream::inherited(0.8, false);
        let mut mixer = mixer();
        mixer.apply(&me(), false);
        stream.set(0.3, true);
        mixer.apply(&me(), true);
        mixer.restore_shared();
        let_windows_save();
        let (other, level) = OtherApp::start();
        assert_eq!(level, "(0.8, false)");
        other.quit();
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_change_in_another_open_app_survives_ig_now_quitting() {
        let stream = Stream::inherited(0.8, false);
        let mut mixer = mixer();
        mixer.apply(&me(), false);
        let (mut other, _) = OtherApp::start();
        mixer.apply(&me(), false);
        other.set(0.2, false);
        assert_eq!(stream.level(), (1.0, false), "IG-Now is not moved");
        mixer.restore_shared();
        other.quit();
        let_windows_save();
        let (other, level) = OtherApp::start();
        assert_eq!(level, "(0.2, false)");
        other.quit();
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_change_in_another_app_that_closed_at_once_survives_too() {
        let _stream = Stream::inherited(0.8, false);
        let mut mixer = mixer();
        mixer.apply(&me(), false);
        let (mut other, _) = OtherApp::start();
        mixer.apply(&me(), false);
        other.set(0.2, true);
        other.quit();
        mixer.restore_shared();
        let_windows_save();
        let (other, level) = OtherApp::start();
        assert_eq!(level, "(0.2, true)");
        other.quit();
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_closed_app_is_let_go() {
        let _stream = Stream::inherited(0.8, false);
        let closed = Arc::new(AtomicBool::new(false));
        let flag = closed.clone();
        let mut mixer = Mixer::open(
            None,
            Arc::new(|| {}),
            Arc::new(move || flag.store(true, Ordering::SeqCst)),
        )
        .unwrap();
        let (other, _) = OtherApp::start();
        mixer.apply(&me(), false);
        assert_eq!(mixer.others.len(), 1);
        closed.store(false, Ordering::SeqCst);
        other.quit();
        assert!(wait_for(|| closed.load(Ordering::SeqCst)));
        mixer.apply(&me(), false);
        assert_eq!(mixer.others.len(), 0);
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_new_session_on_any_device_wakes_the_worker() {
        let _stream = Stream::inherited(1.0, false);
        let opened = Arc::new(AtomicBool::new(false));
        let flag = opened.clone();
        let mut mixer = Mixer::open(
            None,
            Arc::new(|| {}),
            Arc::new(move || flag.store(true, Ordering::SeqCst)),
        )
        .unwrap();
        mixer.apply(&me(), false);
        opened.store(false, Ordering::SeqCst);
        let (other, _) = OtherApp::start();
        assert!(wait_for(|| opened.load(Ordering::SeqCst)));
        other.quit();
    }

    #[test]
    fn icon_location_targets_first_exe_icon_and_group_guid_is_unique() {
        assert_eq!(
            icon_location(Path::new(r"C:\IG-Now\IG-Now.exe")),
            r"C:\IG-Now\IG-Now.exe,0"
        );
        assert_ne!(
            IG_NOW_AUDIO_GROUP,
            GUID::from_u128(0x6d3b9e4a_8c12_4f7e_9a54_2e1b7c8d3f90),
            "IG-Now must not share TubeNow's audio grouping GUID"
        );
    }
}
