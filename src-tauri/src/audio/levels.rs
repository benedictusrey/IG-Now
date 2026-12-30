//! IG-Now's own Volume Mixer levels, one per output device.
//!
//! Windows saves a mixer level per device, program path and session ID. Every
//! WebView2 app plays through the same `msedgewebview2.exe`, so Windows' saved
//! level may belong to another app. IG-Now keeps its own copy here instead.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const LEVELS_FILE: &str = "mixer-levels.json";
const SHARED_FILE: &str = "mixer-shared.json";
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
    /// mute seen there is IG-Now's own, so only the volume and an unmute are taken.
    /// Returns whether anything changed.
    pub fn observe(&mut self, device: &str, seen: Level, manual_mute: bool) -> bool {
        let saved = self.get(device);
        let next = Level {
            volume: seen.volume,
            muted: seen.muted && (saved.muted || !manual_mute),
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
        write_json(self.file.as_deref(), &self.levels)
    }
}

fn write_json(file: Option<&Path>, value: &impl Serialize) -> Result<(), String> {
    let Some(file) = file else {
        return Ok(());
    };
    let text = serde_json::to_string(value).map_err(|e| e.to_string())?;
    let temp = crate::downloader::unique_temp_media_path_near(file, "levels", "tmp");
    std::fs::write(&temp, text).map_err(|e| e.to_string())?;
    crate::downloader::replace_file_atomically(&temp, file)
}

/// The level Windows has saved for all WebView2 apps on a device. IG-Now has to
/// overwrite it while running and gives it back when it exits.
pub struct SharedLevels {
    file: Option<PathBuf>,
    borrowed: BTreeMap<String, Borrowed>,
    /// Other apps' open sessions and the level each was last seen at.
    others: HashMap<String, Level>,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
struct Borrowed {
    give_back: Level,
    /// What IG-Now left there last, to tell its own level from another app's.
    ours: Level,
}

/// Windows may round the volume it saves.
fn same(a: Level, b: Level) -> bool {
    a.muted == b.muted && (a.volume - b.volume).abs() < 0.005
}

impl SharedLevels {
    /// Anything still in the file was not given back, because IG-Now was closed by force.
    pub fn load(dir: Option<PathBuf>) -> Self {
        let file = dir.map(|dir| dir.join(SHARED_FILE));
        Self {
            borrowed: file
                .as_ref()
                .and_then(|file| std::fs::read_to_string(file).ok())
                .and_then(|text| serde_json::from_str(&text).ok())
                .unwrap_or_default(),
            file,
            others: HashMap::new(),
        }
    }

    /// A new IG-Now session started at `found`.
    pub fn session_opened(&mut self, device: &str, found: Level) {
        let give_back = match self.borrowed.get(device) {
            Some(known) if same(found, known.ours) => known.give_back,
            _ => found,
        };
        self.put(
            device,
            Borrowed {
                give_back,
                ours: found,
            },
        );
    }

    /// IG-Now's session is at `level` now, set by IG-Now or by the user.
    pub fn wrote(&mut self, device: &str, level: Level) {
        if let Some(known) = self.borrowed.get(device).copied() {
            self.put(
                device,
                Borrowed {
                    ours: level,
                    ..known
                },
            );
        }
    }

    /// Another app's open session is at `level`. Where it started says nothing,
    /// because that may be IG-Now's level; a later change is that app's own.
    pub fn other_seen(&mut self, device: &str, session: &str, level: Level) {
        let before = self.others.insert(session.to_string(), level);
        if before.is_some_and(|before| !same(before, level)) {
            if let Some(known) = self.borrowed.get(device).copied() {
                self.put(
                    device,
                    Borrowed {
                        give_back: level,
                        ..known
                    },
                );
            }
        }
    }

    pub fn to_restore(&self, device: &str) -> Option<Level> {
        self.borrowed
            .get(device)
            .map(|known| known.give_back.in_range())
    }

    pub fn restored(&mut self, device: &str) {
        if self.borrowed.remove(device).is_some() {
            self.save();
        }
    }

    fn put(&mut self, device: &str, next: Borrowed) {
        if self.borrowed.insert(device.to_string(), next) != Some(next) {
            self.save();
        }
    }

    fn save(&self) {
        if let Err(error) = write_json(self.file.as_deref(), &self.borrowed) {
            eprintln!("[IG-Now][Audio] cannot save the shared mixer level: {error}");
        }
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

    #[test]
    fn unmuting_in_the_mixer_counts_while_ig_now_is_muted() {
        let mut store = LevelStore::load(None);
        store.observe("spk", level(1.0, true), false);
        store.observe("spk", level(1.0, false), true);
        assert_eq!(store.get("spk"), level(1.0, false));
    }

    const OTHER: Level = Level {
        volume: 0.8,
        muted: false,
    };

    #[test]
    fn the_first_level_found_is_given_back() {
        let mut shared = SharedLevels::load(None);
        shared.session_opened("spk", OTHER);
        shared.wrote("spk", level(0.4, false));
        assert_eq!(shared.to_restore("spk"), Some(OTHER));
        shared.restored("spk");
        assert_eq!(shared.to_restore("spk"), None);
    }

    #[test]
    fn a_restarted_audio_process_does_not_pass_ig_nows_level_off_as_the_other_apps() {
        let mut shared = SharedLevels::load(None);
        shared.session_opened("spk", OTHER);
        shared.wrote("spk", level(0.4, true));
        // Windows may round the volume it saved.
        shared.session_opened("spk", level(0.4004, true));
        assert_eq!(shared.to_restore("spk"), Some(OTHER));
        // Something else wrote the level since: that is the newer answer.
        shared.session_opened("spk", level(0.6, false));
        assert_eq!(shared.to_restore("spk"), Some(level(0.6, false)));
    }

    #[test]
    fn a_change_in_another_open_app_is_the_level_to_give_back() {
        let mut shared = SharedLevels::load(None);
        shared.session_opened("spk", OTHER);
        shared.wrote("spk", level(0.4, false));
        shared.other_seen("spk", "tube", level(0.4, false));
        assert_eq!(
            shared.to_restore("spk"),
            Some(OTHER),
            "it only started at IG-Now's level"
        );
        shared.other_seen("spk", "tube", level(0.2, false));
        assert_eq!(shared.to_restore("spk"), Some(level(0.2, false)));
    }

    #[test]
    fn a_crash_does_not_turn_ig_nows_level_into_the_other_apps() {
        let dir = temp_dir();
        let mut shared = SharedLevels::load(Some(dir.clone()));
        shared.session_opened("spk", OTHER);
        shared.wrote("spk", level(0.4, true));
        drop(shared);
        let mut next = SharedLevels::load(Some(dir));
        next.session_opened("spk", level(0.4, true));
        assert_eq!(next.to_restore("spk"), Some(OTHER));
    }
}
