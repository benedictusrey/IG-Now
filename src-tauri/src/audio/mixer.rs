//! IG-Now's entry in the Windows Volume Mixer (real WebView2 sessions only).

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use windows::core::{Interface, Result, GUID, HSTRING, PWSTR};
use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{
    eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator,
    ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};

use super::levels::{wanted, LevelStore};
use super::AudioStatus;

/// Groups every IG-Now WebView2 audio session into one Windows Volume Mixer entry.
/// Dedicated IG-Now GUID (distinct from TubeNow and other Tauri apps).
pub(crate) const IG_NOW_AUDIO_GROUP: GUID = GUID::from_u128(0x9e4d2f10_6a7b_4c88_a1e9_72c3d8b12301);
const APP_DISPLAY_NAME: &str = "IG-Now";

pub struct Mixer {
    devices: IMMDeviceEnumerator,
    icon: Option<HSTRING>,
    known: HashSet<String>,
    manual_mute: Option<bool>,
    levels: LevelStore,
}

impl Mixer {
    /// Call once, on the long-lived `"ig-now-audio"` worker thread.
    pub fn open(state_dir: Option<PathBuf>) -> Result<Self> {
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
                known: HashSet::new(),
                manual_mute: None,
                levels: LevelStore::load(state_dir),
            })
        }
    }

    /// Set, brand and group the sessions owned by `processes` on every active
    /// output device. Returns how many matching sessions were found.
    pub fn apply(&mut self, processes: &[u32], manual_mute: bool) -> usize {
        let mut present = HashSet::new();
        for (device, session) in enumerate_sessions_for_pids(&self.devices, processes) {
            match self.update(&device, &session, manual_mute) {
                Ok(id) => {
                    present.insert(id);
                }
                Err(error) => eprintln!("[IG-Now][Audio] cannot update a mixer entry: {error}"),
            }
        }
        // Forget closed sessions so a reconnected headset or restarted audio process counts as new.
        self.known = present;
        self.manual_mute = Some(manual_mute);
        self.known.len()
    }

    fn update(
        &self,
        device: &str,
        session: &IAudioSessionControl2,
        manual_mute: bool,
    ) -> Result<String> {
        unsafe {
            let raw = session.GetSessionInstanceIdentifier()?;
            let id = take_string(raw)?;
            let is_new = !self.known.contains(&id);
            if is_new || self.manual_mute != Some(manual_mute) {
                let level = wanted(self.levels.get(device), manual_mute);
                let control = session.cast::<ISimpleAudioVolume>()?;
                // Mute before raising the volume, unmute after lowering it.
                if level.muted {
                    control.SetMute(true, std::ptr::null())?;
                }
                if is_new {
                    control.SetMasterVolume(level.volume, std::ptr::null())?;
                }
                if !level.muted {
                    control.SetMute(false, std::ptr::null())?;
                }
            }
            if is_new {
                session.SetDuckingPreference(true)?;
                session.SetGroupingParam(&IG_NOW_AUDIO_GROUP, std::ptr::null())?;
                session.SetDisplayName(&HSTRING::from(APP_DISPLAY_NAME), std::ptr::null())?;
                if let Some(icon) = &self.icon {
                    session.SetIconPath(icon, std::ptr::null())?;
                }
            }
            Ok(id)
        }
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
        let mut mixer = Mixer::open(None).unwrap();
        assert!(mixer.apply(&me(), false) >= 1);
        assert_eq!(stream.level(), (1.0, false));
        let name = unsafe { take_string(stream.session.GetDisplayName().unwrap()).unwrap() };
        assert_eq!(name, "IG-Now");
    }

    #[test]
    #[ignore = "needs an output device"]
    fn a_refresh_leaves_a_mixer_change_alone() {
        let stream = Stream::inherited(1.0, false);
        let mut mixer = Mixer::open(None).unwrap();
        mixer.apply(&me(), false);
        stream.set(0.4, true);
        mixer.apply(&me(), false);
        assert_eq!(stream.level(), (0.4, true));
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
