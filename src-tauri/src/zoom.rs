use std::{collections::HashMap, fs, path::Path, sync::Mutex};

pub const MIN_ZOOM: f64 = 0.5;
pub const MAX_ZOOM: f64 = 2.0;
pub const ZOOM_STEP: f64 = 0.1;
pub const DEFAULT_ZOOM: f64 = 1.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ZoomAction {
    In,
    Out,
    Reset,
    Get,
}

pub fn parse_action(raw: &str) -> Result<ZoomAction, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "in" => Ok(ZoomAction::In),
        "out" => Ok(ZoomAction::Out),
        "reset" => Ok(ZoomAction::Reset),
        "get" => Ok(ZoomAction::Get),
        other => Err(format!("Unsupported zoom action: {other}")),
    }
}

pub fn clamp_zoom(factor: f64) -> f64 {
    if !factor.is_finite() {
        return DEFAULT_ZOOM;
    }
    (factor.clamp(MIN_ZOOM, MAX_ZOOM) * 100.0).round() / 100.0
}

pub fn step_zoom(current: f64, action: ZoomAction) -> f64 {
    let base = clamp_zoom(current);
    match action {
        ZoomAction::In => clamp_zoom(base + ZOOM_STEP),
        ZoomAction::Out => clamp_zoom(base - ZOOM_STEP),
        ZoomAction::Reset => DEFAULT_ZOOM,
        ZoomAction::Get => base,
    }
}

pub fn zoom_percent(factor: f64) -> u32 {
    (clamp_zoom(factor) * 100.0).round() as u32
}

pub fn load_saved_zoom(dir: &Path) -> f64 {
    let path = dir.join("zoom.json");
    let Ok(raw) = fs::read_to_string(path) else {
        return DEFAULT_ZOOM;
    };
    serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|val| val.get("zoom").and_then(|z| z.as_f64()))
        .map(clamp_zoom)
        .unwrap_or(DEFAULT_ZOOM)
}

pub fn save_zoom(dir: &Path, factor: f64) {
    let _ = fs::create_dir_all(dir);
    let path = dir.join("zoom.json");
    let body = serde_json::json!({ "zoom": clamp_zoom(factor) }).to_string();
    let _ = fs::write(path, body);
}

#[derive(Default)]
pub struct ZoomState {
    levels: Mutex<HashMap<String, f64>>,
}

impl ZoomState {
    pub fn get(&self, label: &str) -> f64 {
        self.levels
            .lock()
            .ok()
            .and_then(|map| map.get(label).copied())
            .map(clamp_zoom)
            .unwrap_or(DEFAULT_ZOOM)
    }

    pub fn set(&self, label: &str, factor: f64) -> f64 {
        let clean = clamp_zoom(factor);
        if let Ok(mut map) = self.levels.lock() {
            map.insert(label.to_string(), clean);
        }
        clean
    }

    pub fn apply_action(&self, label: &str, action: ZoomAction) -> f64 {
        let mut map = match self.levels.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let current = map.get(label).copied().unwrap_or(DEFAULT_ZOOM);
        let next = step_zoom(current, action);
        map.insert(label.to_string(), next);
        next
    }
}

pub fn apply_window_zoom(
    window: &tauri::WebviewWindow,
    factor: f64,
    show_toast: bool,
) -> Result<f64, String> {
    let clean = clamp_zoom(factor);
    let _ = window
        .eval("if (document.body && document.body.style.zoom) document.body.style.zoom = '';");
    window.set_zoom(clean).map_err(|e| e.to_string())?;
    if show_toast {
        let pct = zoom_percent(clean);
        let _ = window.eval(&format!(
            "if (window.showToast) window.showToast('Zoom: {pct}%');"
        ));
    }
    Ok(clean)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn clamps_bounds_and_avoids_float_drift() {
        assert_eq!(clamp_zoom(f64::NAN), 1.0);
        assert_eq!(clamp_zoom(0.1), 0.5);
        assert_eq!(clamp_zoom(5.0), 2.0);

        let mut z = 1.0;
        for _ in 0..3 {
            z = step_zoom(z, ZoomAction::In);
        }
        assert_eq!(z, 1.3);
        assert_eq!(zoom_percent(z), 130);

        for _ in 0..20 {
            z = step_zoom(z, ZoomAction::In);
        }
        assert_eq!(z, 2.0);

        for _ in 0..30 {
            z = step_zoom(z, ZoomAction::Out);
        }
        assert_eq!(z, 0.5);
        assert_eq!(step_zoom(z, ZoomAction::Reset), 1.0);
        assert_eq!(step_zoom(1.4, ZoomAction::Get), 1.4);
    }

    #[test]
    fn parse_action_accepts_known_verbs_and_rejects_unknown() {
        assert_eq!(parse_action("in"), Ok(ZoomAction::In));
        assert_eq!(parse_action("OUT"), Ok(ZoomAction::Out));
        assert_eq!(parse_action(" reset "), Ok(ZoomAction::Reset));
        assert_eq!(parse_action("get"), Ok(ZoomAction::Get));
        assert!(parse_action("warp").is_err());
    }

    #[test]
    fn persists_and_reloads_zoom_factor() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("ignow-zoom-test-{stamp}"));
        assert_eq!(load_saved_zoom(&dir), 1.0);
        save_zoom(&dir, 1.2);
        assert_eq!(load_saved_zoom(&dir), 1.2);
        save_zoom(&dir, 9.9);
        assert_eq!(load_saved_zoom(&dir), 2.0);
        fs::write(dir.join("zoom.json"), "{broken").unwrap();
        assert_eq!(load_saved_zoom(&dir), 1.0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn zoom_state_tracks_windows_independently() {
        let state = ZoomState::default();
        assert_eq!(state.apply_action("instagram", ZoomAction::In), 1.1);
        assert_eq!(state.get("downloader"), 1.0);
        assert_eq!(state.apply_action("downloader", ZoomAction::Out), 0.9);
        assert_eq!(state.get("instagram"), 1.1);
        assert_eq!(state.apply_action("instagram", ZoomAction::Reset), 1.0);
        assert_eq!(state.get("downloader"), 0.9);
    }
}
