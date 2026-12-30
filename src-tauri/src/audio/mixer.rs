//! IG-Now's entry in the Windows Volume Mixer (real WebView2 sessions only).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;

use windows::core::{implement, Interface, Result, BOOL, GUID, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{
    eRender, AudioSessionDisconnectReason, AudioSessionState, IAudioSessionControl2,
    IAudioSessionEvents, IAudioSessionEvents_Impl, IAudioSessionManager2, IMMDevice,
    IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};

use super::levels::{wanted, Level, LevelStore};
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
    manual_mute: Option<bool>,
    levels: LevelStore,
    /// What Windows had saved for each device before IG-Now changed it.
    shared: HashMap<String, Level>,
    changes: Receiver<Change>,
    report: Sender<Change>,
    wake: Arc<dyn Fn() + Send + Sync>,
}

type Change = (String, Level);

/// One live session of IG-Now, watched for level changes until it is dropped.
struct Session {
    device: String,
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
    device: String,
    report: Sender<Change>,
    wake: Arc<dyn Fn() + Send + Sync>,
}

#[allow(non_snake_case)]
impl IAudioSessionEvents_Impl for Watcher_Impl {
    fn OnSimpleVolumeChanged(&self, volume: f32, muted: BOOL, context: *const GUID) -> Result<()> {
        if unsafe { context.as_ref() } != Some(&IG_NOW_WRITE) {
            let level = Level {
                volume,
                muted: muted.as_bool(),
            };
            if self.report.send((self.device.clone(), level)).is_ok() {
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
    fn OnStateChanged(&self, _: AudioSessionState) -> Result<()> {
        Ok(())
    }
    fn OnSessionDisconnected(&self, _: AudioSessionDisconnectReason) -> Result<()> {
        Ok(())
    }
}

impl Mixer {
    /// Call once, on the long-lived `"ig-now-audio"` worker thread.
    /// `wake` is called from a Core Audio thread when the user changes a level;
    /// `save_changes` should follow.
    pub fn open(state_dir: Option<PathBuf>, wake: Arc<dyn Fn() + Send + Sync>) -> Result<Self> {
        let (report, changes) = channel();
        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                return Err(windows::core::Error::from(hr));
            }
            Ok(Self {
                devices: CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?,
                icon: std::env::current_exe()
                    .ok()
                    .map(|exe| HSTRING::from(icon_location(&exe))),
                known: HashMap::new(),
                manual_mute: None,
                levels: LevelStore::load(state_dir),
                shared: HashMap::new(),
                changes,
                report,
                wake,
            })
        }
    }

    /// Set, brand and group the sessions owned by `processes` on every active
    /// output device. Returns how many matching sessions were found.
    pub fn apply(&mut self, processes: &[u32], manual_mute: bool) -> usize {
        // Changes made so far belong to the previous "Mute IG-Now" state.
        self.save_changes();
        let mut present = HashMap::new();
        for (device, control) in enumerate_sessions_for_pids(&self.devices, processes) {
            match self.update(device, control, manual_mute) {
                Ok((id, session)) => {
                    present.insert(id, session);
                }
                Err(error) => eprintln!("[IG-Now][Audio] cannot update a mixer entry: {error}"),
            }
        }
        // Forget closed sessions so a reconnected headset or restarted audio process counts as new.
        self.known = present;
        self.manual_mute = Some(manual_mute);
        self.known.len()
    }

    /// Store the levels the user set in the mixer since the last call.
    pub fn save_changes(&mut self) {
        let latest: HashMap<String, Level> = self.changes.try_iter().collect();
        for (device, level) in latest {
            self.levels
                .observe(&device, level, self.manual_mute.unwrap_or(false));
        }
    }

    /// Give Windows back the level it had saved before IG-Now started, because
    /// the next WebView2 app to play sound will inherit it. Silence the page first.
    pub fn restore_shared(&mut self) {
        self.save_changes();
        for session in self.known.values() {
            let Some(level) = self.shared.get(&session.device) else {
                continue;
            };
            if let Err(error) = unsafe { set_level(&session.control, *level) } {
                eprintln!("[IG-Now][Audio] cannot restore a mixer level: {error}");
            }
        }
    }

    fn update(
        &mut self,
        device: String,
        control: IAudioSessionControl2,
        manual_mute: bool,
    ) -> Result<(String, Session)> {
        unsafe {
            let id = take_string(control.GetSessionInstanceIdentifier()?)?;
            let level = wanted(self.levels.get(&device), manual_mute);
            if let Some(session) = self.known.remove(&id) {
                if self.manual_mute != Some(manual_mute) {
                    session
                        .control
                        .cast::<ISimpleAudioVolume>()?
                        .SetMute(level.muted, &IG_NOW_WRITE)?;
                }
                return Ok((id, session));
            }
            // Windows Settings reads the icon and name once, when the session
            // appears, so set them before anything else and the icon first.
            if let Some(icon) = &self.icon {
                control.SetIconPath(icon, std::ptr::null())?;
            }
            control.SetDisplayName(&HSTRING::from(APP_DISPLAY_NAME), std::ptr::null())?;
            let watcher: IAudioSessionEvents = Watcher {
                device: device.clone(),
                report: self.report.clone(),
                wake: self.wake.clone(),
            }
            .into();
            control.RegisterAudioSessionNotification(&watcher)?;
            let session = Session {
                device,
                control,
                watcher,
            };
            let control = &session.control;
            let volume = control.cast::<ISimpleAudioVolume>()?;
            let found = Level {
                volume: volume.GetMasterVolume()?,
                muted: volume.GetMute()?.as_bool(),
            };
            let before = self.shared.get(&session.device).copied();
            self.shared
                .insert(session.device.clone(), shared_level(before, found, level));
            set_level(control, level)?;
            control.SetDuckingPreference(true)?;
            control.SetGroupingParam(&IG_NOW_AUDIO_GROUP, std::ptr::null())?;
            Ok((id, session))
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

/// The level to give back on exit. A new session that starts at IG-Now's own
/// level only shows what IG-Now wrote earlier, so the older answer stands.
fn shared_level(before: Option<Level>, found: Level, ours: Level) -> Level {
    match before {
        Some(before) if found == ours => before,
        _ => found,
    }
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
    let list = unsafe {
        devices
            .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
            .and_then(|collection| {
                (0..collection.GetCount()?)
                    .map(|index| collection.Item(index))
                    .collect::<Result<Vec<_>>>()
            })
    };
    // Skip any output device that vanishes or refuses enumeration so the rest succeed.
    list.unwrap_or_default()
        .iter()
        .flat_map(|device| device_sessions(device).unwrap_or_default())
        .filter(|(_, session)| {
            unsafe { session.GetProcessId() }.is_ok_and(|id| processes.contains(&id))
        })
        .collect()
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
                let stream = Self {
                    volume: client.GetService().unwrap(),
                    session: client
                        .GetService::<windows::Win32::Media::Audio::IAudioSessionControl>()
                        .unwrap()
                        .cast()
                        .unwrap(),
                    device: take_string(device.GetId().unwrap()).unwrap(),
                    _client: client,
                };
                stream.set(volume, muted);
                stream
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

    fn me() -> [u32; 1] {
        [std::process::id()]
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_new_session_uses_ig_nows_level_not_the_inherited_one() {
        let stream = Stream::inherited(0.3, true);
        let mut mixer = Mixer::open(None, Arc::new(|| {})).unwrap();
        assert!(mixer.apply(&me(), false) >= 1);
        assert_eq!(stream.level(), (1.0, false));
        let name = unsafe { take_string(stream.session.GetDisplayName().unwrap()).unwrap() };
        assert_eq!(name, "IG-Now");
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_refresh_leaves_a_mixer_change_alone() {
        let stream = Stream::inherited(1.0, false);
        let mut mixer = Mixer::open(None, Arc::new(|| {})).unwrap();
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
        let mut mixer =
            Mixer::open(None, Arc::new(move || flag.store(true, Ordering::SeqCst))).unwrap();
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
        let mut mixer =
            Mixer::open(None, Arc::new(move || flag.store(true, Ordering::SeqCst))).unwrap();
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
        let mut mixer = Mixer::open(None, Arc::new(|| {})).unwrap();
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

    #[test]
    fn a_restarted_audio_process_does_not_forget_the_other_apps_level() {
        let other = Level {
            volume: 0.3,
            muted: true,
        };
        let ours = Level::default();
        assert_eq!(shared_level(None, other, ours), other);
        assert_eq!(
            shared_level(Some(other), ours, ours),
            other,
            "it reads back what IG-Now wrote"
        );
        let newer = Level {
            volume: 0.8,
            muted: false,
        };
        assert_eq!(shared_level(Some(other), newer, ours), newer);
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
