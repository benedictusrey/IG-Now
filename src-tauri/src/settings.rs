//! Persistent user settings shared across Tauri (Windows/macOS) and
//! Electron-for-Linux (`ig-now-backend`). Stored as `settings.json`.

use std::{fs, path::Path, sync::Mutex};

use serde::{Deserialize, Serialize};

pub const SETTINGS_FILE_NAME: &str = "settings.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub borderless_titlebar: bool,
    pub close_to_tray: bool,
    pub show_image_download_button: bool,
    pub show_sidebar_following_button: bool,
    pub mute_reels_by_default: bool,
    pub mute_app_audio: bool,
    pub appearance: String,
    pub auto_check_updates: bool,
    pub last_update_check_at: u64,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            borderless_titlebar: true,
            close_to_tray: true,
            show_image_download_button: true,
            show_sidebar_following_button: true,
            mute_reels_by_default: false,
            mute_app_audio: false,
            appearance: "match".to_string(),
            auto_check_updates: true,
            last_update_check_at: 0,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SettingsPatch {
    pub borderless_titlebar: Option<bool>,
    pub close_to_tray: Option<bool>,
    pub show_image_download_button: Option<bool>,
    pub show_sidebar_following_button: Option<bool>,
    pub mute_reels_by_default: Option<bool>,
    pub mute_app_audio: Option<bool>,
    pub appearance: Option<String>,
    pub auto_check_updates: Option<bool>,
    pub last_update_check_at: Option<u64>,
}

pub fn normalize_appearance(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "graphite" => "graphite".to_string(),
        "amoled" => "amoled".to_string(),
        _ => "match".to_string(),
    }
}

pub fn sanitize_settings(mut settings: AppSettings) -> AppSettings {
    settings.appearance = normalize_appearance(&settings.appearance);
    settings
}

pub fn apply_patch(mut current: AppSettings, patch: SettingsPatch) -> AppSettings {
    if let Some(v) = patch.borderless_titlebar {
        current.borderless_titlebar = v;
    }
    if let Some(v) = patch.close_to_tray {
        current.close_to_tray = v;
    }
    if let Some(v) = patch.show_image_download_button {
        current.show_image_download_button = v;
    }
    if let Some(v) = patch.show_sidebar_following_button {
        current.show_sidebar_following_button = v;
    }
    if let Some(v) = patch.mute_reels_by_default {
        current.mute_reels_by_default = v;
    }
    if let Some(v) = patch.mute_app_audio {
        current.mute_app_audio = v;
    }
    if let Some(v) = patch.appearance {
        current.appearance = normalize_appearance(&v);
    }
    if let Some(v) = patch.auto_check_updates {
        current.auto_check_updates = v;
    }
    if let Some(v) = patch.last_update_check_at {
        current.last_update_check_at = v;
    }
    sanitize_settings(current)
}

pub fn load_settings(dir: &Path) -> AppSettings {
    let path = dir.join(SETTINGS_FILE_NAME);
    let Ok(raw) = fs::read_to_string(path) else {
        return AppSettings::default();
    };
    serde_json::from_str::<AppSettings>(&raw)
        .map(sanitize_settings)
        .unwrap_or_default()
}

pub fn save_settings(dir: &Path, settings: &AppSettings) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let clean = sanitize_settings(settings.clone());
    let path = dir.join(SETTINGS_FILE_NAME);
    let tmp = crate::downloader::unique_temp_media_path_near(&path, "settings", "tmp");
    let body = serde_json::to_string_pretty(&clean).map_err(|e| e.to_string())?;
    if let Err(err) = fs::write(&tmp, body) {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    crate::downloader::replace_file_atomically(&tmp, &path)
}

pub fn settings_init_js(settings: &AppSettings) -> String {
    let json = serde_json::to_string(&sanitize_settings(settings.clone()))
        .unwrap_or_else(|_| "{}".to_string());
    format!("window.__IG_SETTINGS__ = {json};")
}

#[derive(Default)]
pub struct SettingsState {
    inner: Mutex<AppSettings>,
}

impl SettingsState {
    pub fn get(&self) -> AppSettings {
        self.inner.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    pub fn set(&self, next: AppSettings) -> AppSettings {
        let clean = sanitize_settings(next);
        *self.inner.lock().unwrap_or_else(|p| p.into_inner()) = clean.clone();
        clean
    }

    pub fn update_with<F>(
        &self,
        patch: SettingsPatch,
        persist: F,
    ) -> Result<(AppSettings, AppSettings), String>
    where
        F: FnOnce(&AppSettings) -> Result<(), String>,
    {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let prev = guard.clone();
        let next = apply_patch(prev.clone(), patch);
        persist(&next)?;
        *guard = next.clone();
        Ok((prev, next))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_and_partial_patch_preserve_other_fields() {
        let base = AppSettings::default();
        assert!(base.borderless_titlebar);
        assert!(base.close_to_tray);
        assert!(base.show_image_download_button);
        assert!(base.show_sidebar_following_button);
        assert!(!base.mute_reels_by_default);
        assert_eq!(base.appearance, "match");
        assert!(base.auto_check_updates);

        let patched = apply_patch(
            base,
            SettingsPatch {
                borderless_titlebar: Some(false),
                show_image_download_button: Some(false),
                appearance: Some("AMOLED".to_string()),
                ..Default::default()
            },
        );
        assert!(!patched.borderless_titlebar);
        assert!(!patched.show_image_download_button);
        assert!(patched.show_sidebar_following_button);
        assert_eq!(patched.appearance, "amoled");

        let invalid = apply_patch(
            patched,
            SettingsPatch {
                appearance: Some("neon-slop".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(invalid.appearance, "match");
    }

    #[test]
    fn round_trips_settings_json_to_disk() {
        let dir = std::env::temp_dir().join(format!("ignow-settings-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let original = AppSettings {
            borderless_titlebar: true,
            close_to_tray: false,
            show_image_download_button: false,
            show_sidebar_following_button: true,
            mute_reels_by_default: true,
            mute_app_audio: true,
            appearance: "graphite".to_string(),
            auto_check_updates: false,
            last_update_check_at: 1_700_000_000,
        };
        save_settings(&dir, &original).expect("save settings");
        let loaded = load_settings(&dir);
        assert_eq!(loaded, original);
        assert!(settings_init_js(&loaded).contains("\"borderlessTitlebar\":true"));
        assert!(settings_init_js(&loaded).contains("\"closeToTray\":false"));
        // Legacy settings.json missing closeToTray must default to true.
        fs::write(dir.join(SETTINGS_FILE_NAME), r#"{"appearance":"amoled"}"#).unwrap();
        let legacy = load_settings(&dir);
        assert!(legacy.close_to_tray);
        assert_eq!(legacy.appearance, "amoled");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_saves_use_unique_temp_files_without_corrupting_json() {
        use std::sync::Arc;
        use std::thread;

        let dir = Arc::new(std::env::temp_dir().join(format!(
            "ignow-settings-concurrent-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        )));
        let _ = fs::remove_dir_all(&*dir);
        fs::create_dir_all(&*dir).unwrap();

        let mut handles = Vec::new();
        for tid in 0..8u64 {
            let dir_c = Arc::clone(&dir);
            handles.push(thread::spawn(move || {
                for iter in 0..20u64 {
                    let s = AppSettings {
                        last_update_check_at: tid * 100 + iter,
                        appearance: if (tid + iter) % 2 == 0 {
                            "amoled".to_string()
                        } else {
                            "graphite".to_string()
                        },
                        ..Default::default()
                    };
                    let _ = save_settings(&dir_c, &s);
                    let loaded = load_settings(&dir_c);
                    assert!(matches!(
                        loaded.appearance.as_str(),
                        "match" | "graphite" | "amoled"
                    ));
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }

        let raw = fs::read_to_string(dir.join(SETTINGS_FILE_NAME)).expect("settings.json exists");
        let parsed: AppSettings =
            serde_json::from_str(&raw).expect("settings.json must stay valid JSON");
        assert!(matches!(parsed.appearance.as_str(), "graphite" | "amoled"));
        let leftover_tmp: Vec<_> = fs::read_dir(&*dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        let _ = fs::remove_dir_all(&*dir);
        assert!(
            leftover_tmp.is_empty(),
            "unexpected leftover temp files: {leftover_tmp:?}"
        );
    }
}
