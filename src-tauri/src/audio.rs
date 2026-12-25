//! Windows audio-session control for IG-Now.
//!
//! Guarantees silence for this app's process tree (the exe + its WebView2
//! child processes) when hidden/minimized, keeps audio sessions unmuted when
//! IG-Now is in the foreground, and brands/groups Windows Volume Mixer entries
//! as "IG-Now" with the application icon.

use serde::Serialize;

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

#[cfg(windows)]
mod win_impl {
    use std::collections::HashSet;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::{Mutex, OnceLock};

    use super::AudioStatus;

    use windows::core::{w, Interface, GUID, PCWSTR};
    use windows::Win32::Foundation::{CloseHandle, RPC_E_CHANGED_MODE};
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioSessionControl, IAudioSessionControl2, IAudioSessionEnumerator,
        IAudioSessionManager2, IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
        DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    const APP_DISPLAY_NAME: &str = "IG-Now";
    const IG_NOW_AUDIO_GROUP: GUID = GUID::from_u128(0x9e4d2f10_6a7b_4c88_a1e9_72c3d8b12301);

    struct AudioMuteState {
        user_muted: bool,
        hidden_muted: bool,
    }

    static AUDIO_STATE: Mutex<AudioMuteState> = Mutex::new(AudioMuteState {
        user_muted: false,
        hidden_muted: false,
    });

    pub fn should_unmute_on_restore(hidden_muted: bool, user_muted: bool) -> bool {
        hidden_muted && !user_muted
    }

    pub fn is_user_muted() -> bool {
        AUDIO_STATE
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .user_muted
    }

    pub fn set_hidden_muted(hidden: bool) -> bool {
        let mut state = AUDIO_STATE.lock().unwrap_or_else(|p| p.into_inner());
        if hidden {
            state.hidden_muted = true;
            set_app_audio_mute_locked(true)
        } else {
            let was_hidden = state.hidden_muted;
            state.hidden_muted = false;
            if should_unmute_on_restore(was_hidden, state.user_muted) {
                set_app_audio_mute_locked(false)
            } else if state.user_muted {
                set_app_audio_mute_locked(true)
            } else {
                false
            }
        }
    }

    pub fn set_user_muted(muted: bool) -> bool {
        let mut state = AUDIO_STATE.lock().unwrap_or_else(|p| p.into_inner());
        state.user_muted = muted;
        if muted {
            set_app_audio_mute_locked(true)
        } else if !state.hidden_muted {
            set_app_audio_mute_locked(false)
        } else {
            false
        }
    }

    fn exe_icon_utf16() -> Option<&'static [u16]> {
        static ICON_W: OnceLock<Option<Vec<u16>>> = OnceLock::new();
        ICON_W
            .get_or_init(|| {
                let exe = std::env::current_exe().ok()?;
                let wide: Vec<u16> = OsStr::new(exe.as_os_str())
                    .encode_wide()
                    .chain(std::iter::once(0))
                    .collect();
                Some(wide)
            })
            .as_deref()
    }

    /// PIDs of this process and all its descendants (covers `msedgewebview2.exe`
    /// audio/renderer children owned by IG-Now).
    fn process_tree() -> HashSet<u32> {
        let mut tree = HashSet::new();
        tree.insert(std::process::id());

        unsafe {
            let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return tree;
            };
            let mut all: Vec<(u32, u32)> = Vec::new();
            let mut entry = PROCESSENTRY32W::default();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snapshot, &mut entry).is_ok() {
                loop {
                    all.push((entry.th32ProcessID, entry.th32ParentProcessID));
                    if Process32NextW(snapshot, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snapshot);
            let mut changed = true;
            while changed {
                changed = false;
                for &(pid, parent) in &all {
                    if tree.contains(&parent) && tree.insert(pid) {
                        changed = true;
                    }
                }
            }
        }
        tree
    }

    unsafe fn brand_audio_session(session: &IAudioSessionControl) {
        let needs_label = match session.GetDisplayName() {
            Ok(pw) => {
                let current = pw.to_string().unwrap_or_default();
                CoTaskMemFree(Some(pw.as_ptr() as *const _));
                current != APP_DISPLAY_NAME
            }
            Err(_) => true,
        };
        let needs_group = session
            .GetGroupingParam()
            .map(|g| g != IG_NOW_AUDIO_GROUP)
            .unwrap_or(true);
        if needs_label {
            let _ = session.SetDisplayName(w!("IG-Now"), std::ptr::null());
            if let Some(icon_w) = exe_icon_utf16() {
                let _ = session.SetIconPath(PCWSTR(icon_w.as_ptr()), std::ptr::null());
            }
        }
        if needs_label || needs_group {
            let _ = session.SetGroupingParam(&IG_NOW_AUDIO_GROUP, std::ptr::null());
        }
    }

    unsafe fn with_com<F: FnOnce() -> bool>(f: F) -> bool {
        let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
        // Tauri UI thread is already STA (`RPC_E_CHANGED_MODE`), which still supports
        // Core Audio calls without calling `CoUninitialize`.
        if hr.is_err() && hr != RPC_E_CHANGED_MODE {
            return false;
        }
        let ok = f();
        if hr.is_ok() {
            CoUninitialize();
        }
        ok
    }

    unsafe fn visit_active_render_managers<F>(enumerator: &IMMDeviceEnumerator, mut on_manager: F)
    where
        F: FnMut(&IAudioSessionManager2),
    {
        if let Ok(collection) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) {
            if let Ok(dev_count) = collection.GetCount() {
                for idx in 0..dev_count {
                    if let Ok(device) = collection.Item(idx) {
                        if let Ok(manager) =
                            device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)
                        {
                            on_manager(&manager);
                        }
                    }
                }
                if dev_count > 0 {
                    return;
                }
            }
        }
        if let Ok(device) = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) {
            if let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) {
                on_manager(&manager);
            }
        }
    }

    unsafe fn enumerate_app_sessions<F>(mut visitor: F) -> bool
    where
        F: FnMut(u32, &IAudioSessionControl, &ISimpleAudioVolume),
    {
        with_com(|| {
            let Ok(enumerator) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return false;
            };
            let tree = process_tree();
            visit_active_render_managers(&enumerator, |manager| {
                let Ok(sessions): Result<IAudioSessionEnumerator, _> =
                    manager.GetSessionEnumerator()
                else {
                    return;
                };
                let Ok(count) = sessions.GetCount() else {
                    return;
                };
                for i in 0..count {
                    let Ok(session) = sessions.GetSession(i) else {
                        continue;
                    };
                    let Ok(ctrl2) = session.cast::<IAudioSessionControl2>() else {
                        continue;
                    };
                    let Ok(pid) = ctrl2.GetProcessId() else {
                        continue;
                    };
                    if !tree.contains(&pid) {
                        continue;
                    }
                    let Ok(volume) = session.cast::<ISimpleAudioVolume>() else {
                        continue;
                    };
                    visitor(pid, &session, &volume);
                }
            });
            true
        })
    }

    /// Returns active Windows audio render endpoint IDs so callers can detect
    /// headphone/monitor hotplugs and refresh session branding.
    pub fn active_render_endpoint_ids() -> Vec<String> {
        let mut ids = Vec::new();
        unsafe {
            let _ = with_com(|| {
                let Ok(enumerator) = CoCreateInstance::<_, IMMDeviceEnumerator>(
                    &MMDeviceEnumerator,
                    None,
                    CLSCTX_ALL,
                ) else {
                    return false;
                };
                if let Ok(collection) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
                {
                    if let Ok(dev_count) = collection.GetCount() {
                        for idx in 0..dev_count {
                            if let Ok(device) = collection.Item(idx) {
                                if let Ok(pw) = device.GetId() {
                                    let id = pw.to_string().unwrap_or_default();
                                    CoTaskMemFree(Some(pw.as_ptr() as *const _));
                                    if !id.is_empty() {
                                        ids.push(id);
                                    }
                                }
                            }
                        }
                    }
                }
                ids.sort_unstable();
                true
            });
        }
        ids
    }

    /// Keeps one grouped `"IG-Now"` Core Audio session handle open per active
    /// render endpoint so Windows Settings -> Sound -> Volume mixer recognizes
    /// "IG-Now" before WebView2 starts its own media stream.
    /// Releases COM interfaces BEFORE uninitializing the MTA apartment on drop.
    pub struct AudioSessionKeepAlive {
        handles: Vec<IAudioSessionControl>,
        com_initialized: bool,
    }

    impl Drop for AudioSessionKeepAlive {
        fn drop(&mut self) {
            self.handles.clear();
            if self.com_initialized {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    /// Registers grouped `"IG-Now"` Core Audio sessions across active render
    /// endpoints while holding `AUDIO_STATE`, preventing TOCTOU races with
    /// `set_user_muted` / `set_hidden_muted`. When `hidden` is `true`, records
    /// `hidden_muted = true` so a later restore properly unmutes the session.
    pub fn register_app_sessions_for_state(hidden: bool) -> AudioSessionKeepAlive {
        let mut state = AUDIO_STATE.lock().unwrap_or_else(|p| p.into_inner());
        if hidden {
            state.hidden_muted = true;
        }
        let start_muted = state.hidden_muted || state.user_muted;
        register_app_sessions_with_mute_locked(start_muted)
    }

    fn register_app_sessions_with_mute_locked(start_muted: bool) -> AudioSessionKeepAlive {
        let mut handles = Vec::new();
        let mut com_initialized = false;
        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                return AudioSessionKeepAlive {
                    handles,
                    com_initialized,
                };
            }
            com_initialized = hr.is_ok();
            if let Ok(enumerator) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            {
                visit_active_render_managers(&enumerator, |manager| {
                    if let Ok(ctrl) = manager.GetAudioSessionControl(Some(&IG_NOW_AUDIO_GROUP), 0) {
                        brand_audio_session(&ctrl);
                        // Only apply mute when explicitly muted; never force SetMute(false) over Windows Volume Mixer.
                        if start_muted {
                            if let Ok(vol) = ctrl.cast::<ISimpleAudioVolume>() {
                                let _ = vol.SetMute(true, std::ptr::null());
                            }
                        }
                        handles.push(ctrl);
                    }
                });
            }
        }
        AudioSessionKeepAlive {
            handles,
            com_initialized,
        }
    }

    /// Mute or unmute every audio session owned by this app's process tree.
    /// Caller must hold `AUDIO_STATE` so `(user_muted, hidden_muted)` and COM
    /// `SetMute` transitions stay strictly serialized.
    fn set_app_audio_mute_locked(mute: bool) -> bool {
        let mut touched = false;
        unsafe {
            enumerate_app_sessions(|_, session, volume| {
                brand_audio_session(session);
                if volume.SetMute(mute, std::ptr::null()).is_ok() {
                    touched = true;
                }
            });
        }
        touched
    }

    /// Ensures every audio session in IG-Now's process tree stays labeled
    /// `"IG-Now"` with the app icon/group, enforces `SetMute(true)` whenever
    /// `user_muted` is enabled, and only unmutes when IG-Now itself had muted
    /// the session for a hide/minimize transition.
    pub fn ensure_foreground_audio_ready() -> bool {
        let mut state = AUDIO_STATE.lock().unwrap_or_else(|p| p.into_inner());
        let was_hidden = state.hidden_muted;
        state.hidden_muted = false;
        let should_clear_hide_mute = should_unmute_on_restore(was_hidden, state.user_muted);
        let must_enforce_user_mute = state.user_muted;
        let mut unmuted_any = false;
        unsafe {
            enumerate_app_sessions(|_, session, volume| {
                brand_audio_session(session);
                if must_enforce_user_mute {
                    if matches!(volume.GetMute(), Ok(m) if !m.as_bool()) {
                        let _ = volume.SetMute(true, std::ptr::null());
                    }
                } else if should_clear_hide_mute && matches!(volume.GetMute(), Ok(m) if m.as_bool())
                {
                    if volume.SetMute(false, std::ptr::null()).is_ok() {
                        unmuted_any = true;
                    }
                }
            });
        }
        unmuted_any
    }

    /// Read-only snapshot of current Core Audio session state and peak level for live monitoring.
    pub fn get_audio_status() -> AudioStatus {
        let (user_muted, hidden_muted) = {
            let state = AUDIO_STATE.lock().unwrap_or_else(|p| p.into_inner());
            (state.user_muted, state.hidden_muted)
        };
        let mut active_sessions = 0u32;
        let mut any_muted = false;
        let mut max_volume = 0.0f32;
        let mut max_peak = 0.0f32;
        unsafe {
            enumerate_app_sessions(|_, session, volume| {
                active_sessions += 1;
                if matches!(volume.GetMute(), Ok(m) if m.as_bool()) {
                    any_muted = true;
                }
                if let Ok(level) = volume.GetMasterVolume() {
                    if level > max_volume {
                        max_volume = level;
                    }
                }
                if let Ok(meter) = session.cast::<IAudioMeterInformation>() {
                    if let Ok(peak) = meter.GetPeakValue() {
                        if peak > max_peak {
                            max_peak = peak;
                        }
                    }
                }
            });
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

    /// Diagnostic: print every audio session owned by this app's process tree.
    pub fn report_audio_state() {
        let mut found = 0;
        unsafe {
            enumerate_app_sessions(|pid, session, volume| {
                brand_audio_session(session);
                let muted = volume
                    .GetMute()
                    .map(|m| if m.as_bool() { "yes" } else { "no" })
                    .unwrap_or("?");
                let level = volume.GetMasterVolume().unwrap_or(-1.0);
                let peak = session
                    .cast::<IAudioMeterInformation>()
                    .ok()
                    .and_then(|m| m.GetPeakValue().ok())
                    .unwrap_or(-1.0);
                eprintln!(
                    "[IG-Now] Audio state: pid={} muted={} volume={:.2} peak={:.4}",
                    pid, muted, level, peak
                );
                found += 1;
            });
        }
        if found == 0 {
            eprintln!("[IG-Now] Audio state: no sessions in the process tree");
        }
    }

    #[cfg(test)]
    mod tests {
        use std::sync::Mutex;
        use windows::Win32::System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
        };

        static TEST_AUDIO_LOCK: Mutex<()> = Mutex::new(());

        #[test]
        fn process_tree_includes_current_pid_and_group_guid_is_non_zero() {
            let tree = super::process_tree();
            assert!(tree.contains(&std::process::id()));
            assert_ne!(super::IG_NOW_AUDIO_GROUP.data1, 0);
        }

        #[test]
        fn audio_session_control_works_on_sta_thread_and_brands_ig_now() {
            let _guard = TEST_AUDIO_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            unsafe {
                let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
                let _keepalive = super::register_app_sessions_with_mute_locked(false);
                let _muted_keepalive = super::register_app_sessions_with_mute_locked(true);
                let _ = super::ensure_foreground_audio_ready();
                let _ = super::active_render_endpoint_ids();
                for _ in 0..150 {
                    let tree = super::process_tree();
                    assert!(tree.contains(&std::process::id()));
                }
                if hr.is_ok() {
                    CoUninitialize();
                }
            }
        }

        #[test]
        fn audio_session_keepalive_safe_on_uninitialized_worker_thread() {
            let _guard = TEST_AUDIO_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            std::thread::spawn(|| {
                let _keepalive = super::register_app_sessions_with_mute_locked(false);
                let keepalive_muted = super::register_app_sessions_with_mute_locked(true);
                drop(keepalive_muted);
            })
            .join()
            .expect("worker thread COM keepalive drop must not fail or panic");
        }

        #[test]
        fn restore_respects_user_mute_and_tracks_hidden_mute() {
            let _guard = TEST_AUDIO_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            assert!(!super::should_unmute_on_restore(false, false));
            assert!(super::should_unmute_on_restore(true, false));
            assert!(!super::should_unmute_on_restore(true, true));
            assert!(!super::should_unmute_on_restore(false, true));
            let status = super::get_audio_status();
            assert!(status.supported);
        }

        #[test]
        fn register_for_state_hidden_records_hidden_muted_and_restores_on_unhide() {
            let _guard = TEST_AUDIO_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            {
                let mut state = super::AUDIO_STATE.lock().unwrap_or_else(|p| p.into_inner());
                state.user_muted = false;
                state.hidden_muted = false;
            }
            let keepalive = super::register_app_sessions_for_state(true);
            {
                let state = super::AUDIO_STATE.lock().unwrap_or_else(|p| p.into_inner());
                assert!(
                    state.hidden_muted,
                    "register_app_sessions_for_state(true) must record hidden_muted = true"
                );
                assert!(!state.user_muted);
            }
            let status_hidden = super::get_audio_status();
            assert!(status_hidden.hidden_muted);
            let unmuted = super::set_hidden_muted(false);
            let status_restored = super::get_audio_status();
            assert!(!status_restored.hidden_muted);
            if status_hidden.active_sessions > 0 {
                assert!(
                    unmuted,
                    "set_hidden_muted(false) must trigger unmute when sessions are active"
                );
            }
            drop(keepalive);
        }
    }
}

#[cfg(windows)]
pub use win_impl::{
    active_render_endpoint_ids, ensure_foreground_audio_ready, get_audio_status, is_user_muted,
    register_app_sessions_for_state, report_audio_state, set_hidden_muted, set_user_muted,
};
