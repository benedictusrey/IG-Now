//! IG-Now's entry in the Windows Volume Mixer (real WebView2 sessions only).

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use windows::core::{Interface, Result, GUID, HSTRING};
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

use super::AudioStatus;

/// Groups every IG-Now WebView2 audio session into one Windows Volume Mixer entry.
/// Dedicated IG-Now GUID (distinct from TubeNow and other Tauri apps).
pub(crate) const IG_NOW_AUDIO_GROUP: GUID = GUID::from_u128(0x9e4d2f10_6a7b_4c88_a1e9_72c3d8b12301);
const APP_DISPLAY_NAME: &str = "IG-Now";
const MUTE_OWNER_FILE: &str = "mixer-mute";

pub struct Mixer {
    devices: IMMDeviceEnumerator,
    icon: Option<HSTRING>,
    known: HashSet<String>,
    muted: Option<bool>,
    ownership: MuteOwnership,
}

/// Remembers, across launches, whether the mute Windows saved for IG-Now's entry
/// was written by IG-Now. Only then may IG-Now clear it; any other mute belongs
/// to the user (Volume Mixer, EarTrumpet, ...).
struct MuteOwnership {
    file: Option<PathBuf>,
    ours: bool,
}

impl MuteOwnership {
    /// With no record yet, assume the mute is ours once: v2.5.7 muted the entry
    /// whenever it was hidden and could quit in that state.
    fn load(dir: Option<PathBuf>) -> Self {
        let file = dir.map(|dir| dir.join(MUTE_OWNER_FILE));
        let saved = file
            .as_ref()
            .and_then(|file| std::fs::read_to_string(file).ok());
        Self {
            ours: saved.is_none_or(|text| text.trim() != "user"),
            file,
        }
    }

    fn set(&mut self, ours: bool) {
        if self.ours == ours && self.file.as_ref().is_none_or(|file| file.exists()) {
            return;
        }
        self.ours = ours;
        if let Some(file) = &self.file {
            if let Err(error) = std::fs::write(file, if ours { "ig-now" } else { "user" }) {
                eprintln!("[IG-Now][Audio] cannot save mixer mute owner: {error}");
            }
        }
    }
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
                muted: None,
                ownership: MuteOwnership::load(state_dir),
            })
        }
    }

    /// Brand, group, and mute sessions owned by `processes` on every active output device.
    /// Returns how many matching sessions were found.
    pub fn apply(&mut self, processes: &[u32], muted: bool) -> usize {
        let mut present = HashSet::new();
        if muted {
            self.ownership.set(true);
        }
        for session in enumerate_sessions_for_pids(&self.devices, processes) {
            match self.update(&session, muted) {
                Ok(id) => {
                    present.insert(id);
                }
                Err(error) => eprintln!("[IG-Now][Audio] cannot update a mixer entry: {error}"),
            }
        }
        // Forget closed sessions so a reconnected headset or restarted audio process counts as new.
        self.known = present;
        self.muted = Some(muted);
        // Our own mute is cleared once a live session has accepted the unmute.
        if !muted && !self.known.is_empty() {
            self.ownership.set(false);
        }
        self.known.len()
    }

    fn update(&self, session: &IAudioSessionControl2, muted: bool) -> Result<String> {
        unsafe {
            let raw = session.GetSessionInstanceIdentifier()?;
            let id = raw.to_string();
            CoTaskMemFree(Some(raw.0.cast()));
            let id = id?;
            let is_new = !self.known.contains(&id);
            if must_write_mute(is_new, self.muted, muted, self.ownership.ours) {
                session
                    .cast::<ISimpleAudioVolume>()?
                    .SetMute(muted, std::ptr::null())?;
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
                    for session in &sessions {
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
) -> Vec<IAudioSessionControl2> {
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
        .filter(|session| unsafe { session.GetProcessId() }.is_ok_and(|id| processes.contains(&id)))
        .collect()
}

fn device_sessions(device: &IMMDevice) -> Result<Vec<IAudioSessionControl2>> {
    unsafe {
        let list = device
            .Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)?
            .GetSessionEnumerator()?;
        (0..list.GetCount()?)
            .map(|index| list.GetSession(index)?.cast())
            .collect()
    }
}

/// Write the mute only for a new session or when IG-Now's own manual mute changed,
/// and never clear a mute that IG-Now did not set itself.
pub(crate) fn must_write_mute(
    is_new: bool,
    previous: Option<bool>,
    wanted: bool,
    mute_is_ours: bool,
) -> bool {
    (is_new || previous != Some(wanted)) && (wanted || mute_is_ours)
}

/// `<program>,0`: the first icon resource embedded inside `IG-Now.exe`.
pub(crate) fn icon_location(program: &Path) -> String {
    format!("{},0", program.display())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn must_write_mute_never_clears_a_mute_the_user_set() {
        // Launch or recreated session: Windows restored the user's own mute.
        assert!(!must_write_mute(true, None, false, false));
        assert!(!must_write_mute(true, Some(false), false, false));
        // Refresh of a known session.
        assert!(!must_write_mute(false, Some(false), false, true));
        // IG-Now's own mute is written and later cleared.
        assert!(must_write_mute(true, None, true, false));
        assert!(must_write_mute(false, Some(false), true, false));
        assert!(must_write_mute(false, Some(true), false, true));
        assert!(must_write_mute(true, Some(false), false, true));
    }

    #[test]
    fn mute_ownership_survives_relaunch_and_defaults_to_ours_once() {
        let dir = std::env::temp_dir().join(format!("ignow-mute-owner-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let load = || MuteOwnership::load(Some(dir.clone()));

        let mut first = load();
        assert!(
            first.ours,
            "upgrade from v2.5.7 may carry IG-Now's own mute"
        );
        first.set(false);
        let mut second = load();
        assert!(!second.ours, "later mixer mutes belong to the user");
        second.set(true);
        assert!(load().ours, "IG-Now's mute can be cleared after a relaunch");
        let _ = std::fs::remove_dir_all(&dir);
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
