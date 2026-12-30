//! IG-Now's own Volume Mixer levels, one per output device.
//!
//! Windows saves a mixer level per device, program path and session ID. Every
//! WebView2 app plays through the same `msedgewebview2.exe`, so Windows' saved
//! level may belong to another app. IG-Now keeps its own copy here instead.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

const LEVELS_FILE: &str = "mixer-levels.json";
/// Written by earlier v2.5.8 builds; its job is done here now.
const OLD_MUTE_OWNER_FILE: &str = "mixer-mute";

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Level {
    pub volume: f32,
    pub muted: bool,
}

impl Default for Level {
    fn default() -> Self {
        Self {
            volume: 1.0,
            muted: false,
        }
    }
}

impl Level {
    fn in_range(self) -> Self {
        Self {
            volume: if self.volume.is_finite() {
                self.volume.clamp(0.0, 1.0)
            } else {
                1.0
            },
            muted: self.muted,
        }
    }
}

/// What a session should be set to: the user's level, silenced by "Mute IG-Now".
pub fn wanted(saved: Level, manual_mute: bool) -> Level {
    Level {
        volume: saved.volume,
        muted: saved.muted || manual_mute,
    }
}

pub struct LevelStore {
    file: Option<PathBuf>,
    levels: BTreeMap<String, Level>,
}

impl LevelStore {
    pub fn load(dir: Option<PathBuf>) -> Self {
        if let Some(dir) = &dir {
            let _ = std::fs::remove_file(dir.join(OLD_MUTE_OWNER_FILE));
        }
        let file = dir.map(|dir| dir.join(LEVELS_FILE));
        let levels: BTreeMap<String, Level> = file
            .as_ref()
            .and_then(|file| std::fs::read_to_string(file).ok())
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        Self {
            file,
            levels: levels
                .into_iter()
                .map(|(device, level)| (device, level.in_range()))
                .collect(),
        }
    }

    pub fn get(&self, device: &str) -> Level {
        self.levels.get(device).copied().unwrap_or_default()
    }

    /// Remember a level the user set in the mixer. While "Mute IG-Now" is on, the
    /// mute seen there is IG-Now's own, so only the volume is taken.
    /// Returns whether anything changed.
    pub fn observe(&mut self, device: &str, seen: Level, manual_mute: bool) -> bool {
        let saved = self.get(device);
        let next = Level {
            volume: seen.volume,
            muted: if manual_mute { saved.muted } else { seen.muted },
        }
        .in_range();
        if next == saved {
            return false;
        }
        self.levels.insert(device.to_string(), next);
        if let Err(error) = self.save() {
            eprintln!("[IG-Now][Audio] cannot save mixer levels: {error}");
        }
        true
    }

    fn save(&self) -> Result<(), String> {
        let Some(file) = &self.file else {
            return Ok(());
        };
        let text = serde_json::to_string(&self.levels).map_err(|e| e.to_string())?;
        let temp = crate::downloader::unique_temp_media_path_near(file, "levels", "tmp");
        std::fs::write(&temp, text).map_err(|e| e.to_string())?;
        crate::downloader::replace_file_atomically(&temp, file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "ignow-levels-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn level(volume: f32, muted: bool) -> Level {
        Level { volume, muted }
    }

    #[test]
    fn a_device_without_a_record_starts_full_and_unmuted() {
        assert_eq!(LevelStore::load(None).get("spk"), level(1.0, false));
    }

    #[test]
    fn each_device_keeps_its_own_level_across_launches() {
        let dir = temp_dir();
        let mut store = LevelStore::load(Some(dir.clone()));
        assert!(store.observe("spk", level(0.4, true), false));
        assert!(store.observe("hp", level(0.7, false), false));
        assert!(!store.observe("hp", level(0.7, false), false), "no change");
        let again = LevelStore::load(Some(dir));
        assert_eq!(again.get("spk"), level(0.4, true));
        assert_eq!(again.get("hp"), level(0.7, false));
    }

    #[test]
    fn ig_nows_own_mute_is_never_saved_as_the_users() {
        let mut store = LevelStore::load(None);
        store.observe("spk", level(0.5, true), true);
        assert_eq!(store.get("spk"), level(0.5, false));
        assert_eq!(wanted(store.get("spk"), true), level(0.5, true));
        assert_eq!(wanted(store.get("spk"), false), level(0.5, false));
    }

    #[test]
    fn a_mute_the_user_set_survives_ig_nows_own_mute() {
        let mut store = LevelStore::load(None);
        store.observe("spk", level(1.0, true), false);
        store.observe("spk", level(0.6, true), true);
        assert_eq!(wanted(store.get("spk"), false), level(0.6, true));
    }

    #[test]
    fn damaged_or_out_of_range_files_fall_back_safely() {
        let dir = temp_dir();
        let file = dir.join("mixer-levels.json");
        std::fs::write(&file, "{oops").unwrap();
        assert_eq!(
            LevelStore::load(Some(dir.clone())).get("spk"),
            Level::default()
        );
        std::fs::write(&file, r#"{"spk":{"volume":9.0,"muted":false}}"#).unwrap();
        assert_eq!(LevelStore::load(Some(dir)).get("spk").volume, 1.0);
    }

    #[test]
    fn the_old_mute_owner_file_is_removed() {
        let dir = temp_dir();
        std::fs::write(dir.join("mixer-mute"), "user").unwrap();
        LevelStore::load(Some(dir.clone()));
        assert!(!dir.join("mixer-mute").exists());
    }
}
