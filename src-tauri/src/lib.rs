// IG-Now — High-Performance Desktop Client for Instagram
// Sole Author & Creator: Benedictus Reynaldo Hartanto (@benedictusrey)
// Repository: https://github.com/benedictusrey/IG-Now
// All rights reserved. See LICENSE for details.

mod about_logo;
mod audio;
pub mod deep_link;
pub mod downloader;
pub mod media_detect;
pub mod memory;
pub mod notifications;
pub mod settings;
mod single_instance;
pub mod tray;
pub mod updater;
pub mod zoom;

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{SystemTime, UNIX_EPOCH},
};

static PROBE_SEQ: AtomicU64 = AtomicU64::new(1);
static DOWNLOAD_UPDATE_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

struct UpdateDownloadGuard;

impl UpdateDownloadGuard {
    fn try_acquire() -> Option<Self> {
        DOWNLOAD_UPDATE_IN_FLIGHT
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for UpdateDownloadGuard {
    fn drop(&mut self) {
        DOWNLOAD_UPDATE_IN_FLIGHT.store(false, Ordering::Release);
    }
}

use tauri::{utils::config::Color, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_shell::ShellExt;

const INSTAGRAM_WINDOW_LABEL: &str = "instagram";
const DOWNLOADER_WINDOW_LABEL: &str = "downloader";
const INSTAGRAM_HELPER_SCRIPT: &str = include_str!("../../frontend/instagram-tools.js");
const DIRECT_MESSAGES_SCRIPT: &str = include_str!("../../frontend/direct-messages.js");

/// Default window geometry (logical px): 1588 x 1025, launched centered in the
/// monitor's work area (screen minus the top system bar and the bottom
/// taskbar) so it never opens clipped on either edge.
const DEFAULT_WINDOW_WIDTH: f64 = 1588.0;
const DEFAULT_WINDOW_HEIGHT: f64 = 1025.0;
/// Hard minimum, enforced by the builder's `min_inner_size` as well.
const MIN_WINDOW_WIDTH: f64 = 900.0;
const MIN_WINDOW_HEIGHT: f64 = 680.0;
/// Standalone Downloader window default geometry (logical px): sized so all
/// controls fit on a single screen without scrolling the outer UI, while the
/// caption textarea scrolls internally.
const DOWNLOADER_WINDOW_WIDTH: f64 = 1040.0;
const DOWNLOADER_WINDOW_HEIGHT: f64 = 720.0;
const DOWNLOADER_MIN_WIDTH: f64 = 580.0;
const DOWNLOADER_MIN_HEIGHT: f64 = 600.0;

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct WorkAreaFrame {
    target_width: f64,
    target_height: f64,
    outer_x: i32,
    outer_y: i32,
}

#[allow(clippy::too_many_arguments)]
pub fn compute_centered_work_area_frame(
    work_x: i32,
    work_y: i32,
    work_width: u32,
    work_height: u32,
    overhead_width: u32,
    overhead_height: u32,
    scale: f64,
    default_width: f64,
    default_height: f64,
    min_width: f64,
    min_height: f64,
) -> WorkAreaFrame {
    let safe_scale = if scale > 0.0 { scale } else { 1.0 };
    let max_inner_width = ((work_width as f64 - overhead_width as f64) / safe_scale).max(0.0);
    let max_inner_height = ((work_height as f64 - overhead_height as f64) / safe_scale).max(0.0);
    let target_width = default_width.min(max_inner_width).max(min_width);
    let target_height = default_height.min(max_inner_height).max(min_height);
    let expected_outer_w = (target_width * safe_scale).round() + overhead_width as f64;
    let expected_outer_h = (target_height * safe_scale).round() + overhead_height as f64;
    let outer_x = work_x + (((work_width as f64 - expected_outer_w).max(0.0)) / 2.0).floor() as i32;
    let outer_y =
        work_y + (((work_height as f64 - expected_outer_h).max(0.0)) / 2.0).floor() as i32;
    WorkAreaFrame {
        target_width,
        target_height,
        outer_x,
        outer_y,
    }
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
fn is_window_hidden_state(minimized: Option<bool>, visible: Option<bool>) -> bool {
    minimized.unwrap_or(false) || !visible.unwrap_or(false)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn dmabuf_disable_reason(
    dmabuf_override: Option<&std::ffi::OsStr>,
    is_wsl: bool,
    is_nvidia: bool,
    has_render_node: bool,
    using_x11: bool,
    x11_has_dri3: bool,
) -> Option<&'static str> {
    if !cfg!(target_os = "linux") || dmabuf_override.is_some() {
        return None;
    }
    if is_wsl {
        return Some("wslg");
    }
    if is_nvidia {
        return Some("nvidia");
    }
    if !has_render_node {
        return Some("no-render-node");
    }
    if using_x11 && !x11_has_dri3 {
        return Some("x11-no-dri3");
    }
    None
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn should_demote_nvdec_plugins(
    gst_rank_override: Option<&std::ffi::OsStr>,
    dmabuf_disabled: bool,
) -> bool {
    cfg!(target_os = "linux") && dmabuf_disabled && gst_rank_override.is_none()
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn recommended_skia_cpu_threads(available_cpus: usize) -> usize {
    if available_cpus < 4 {
        available_cpus.max(1)
    } else {
        (available_cpus / 2).clamp(4, 8)
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn should_configure_cpu_fallback_tuning(
    dmabuf_disabled: bool,
    env_override: Option<&std::ffi::OsStr>,
) -> bool {
    cfg!(target_os = "linux") && dmabuf_disabled && env_override.is_none()
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn should_default_x11_backend(
    gdk_backend: Option<&std::ffi::OsStr>,
    wayland_display: Option<&std::ffi::OsStr>,
    x11_display: Option<&std::ffi::OsStr>,
) -> bool {
    cfg!(target_os = "linux")
        && gdk_backend.is_none()
        && wayland_display.is_some_and(|v| !v.is_empty())
        && x11_display.is_some_and(|v| !v.is_empty())
}

#[cfg(target_os = "linux")]
fn is_wsl_runtime() -> bool {
    if std::env::var_os("WSL_DISTRO_NAME").is_some_and(|v| !v.is_empty())
        || std::env::var_os("WSL_INTEROP").is_some_and(|v| !v.is_empty())
        || std::env::var_os("WSL2_GUI_APPS_ENABLED").is_some_and(|v| !v.is_empty())
    {
        return true;
    }
    fs::read_to_string("/proc/sys/kernel/osrelease")
        .map(|s| {
            let lower = s.to_ascii_lowercase();
            lower.contains("microsoft") || lower.contains("wsl")
        })
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn has_drm_render_node_in_dir(dir: &Path) -> bool {
    fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok())
        .any(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with("renderD"))
        })
}

#[cfg(target_os = "linux")]
fn is_nvidia_gpu() -> bool {
    Path::new("/proc/driver/nvidia/version").exists() || Path::new("/sys/module/nvidia").exists()
}

#[cfg(target_os = "linux")]
fn x11_supports_dri3() -> bool {
    let Ok(xlib) = x11_dl::xlib::Xlib::open() else {
        return false;
    };
    // Safety: XOpenDisplay(null), XQueryExtension, and XCloseDisplay are standard
    // libX11 queries against a valid non-null Display pointer.
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        if display.is_null() {
            return false;
        }
        let mut major = 0;
        let mut event = 0;
        let mut error = 0;
        let ok = (xlib.XQueryExtension)(
            display,
            c"DRI3".as_ptr(),
            &mut major,
            &mut event,
            &mut error,
        ) != 0;
        (xlib.XCloseDisplay)(display);
        ok
    }
}

#[cfg(target_os = "linux")]
static LINUX_DMABUF_REASON: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();

/// Apply Linux runtime graphics fallbacks before Tauri/GTK/WebKit initializes:
/// 1) Route Wayland sessions through XWayland (`GDK_BACKEND=x11`) when `DISPLAY`
///    is available and user did not set `GDK_BACKEND`, avoiding GNOME Wayland +
///    AMD black screens/CSD titlebar clipping and cutting UI host CPU ~3-4x.
/// 2) Disable WebKitGTK zero-copy DMA-BUF on WSLg (D3D12 `pthread_mutex_lock`
///    crashes), NVIDIA drivers, missing `/dev/dri/renderD128`, or DRI3-less
///    X11/XWayland; allow native DMA-BUF on bare-metal Mesa/DRI3 GPUs unless
///    the user explicitly sets `WEBKIT_DISABLE_DMABUF_RENDERER`.
/// 3) When DMA-BUF is disabled (CPU/SHM transport), demote NVDEC CUDA decoders
///    below software `avdec_h264` so each preloaded Reel does not allocate a
///    ~200 MB CUDA driver context only to read frames back to CPU RAM, and
///    disable invisible video playback unless overridden.
pub fn configure_linux_runtime_env() {
    if should_default_x11_backend(
        std::env::var_os("GDK_BACKEND").as_deref(),
        std::env::var_os("WAYLAND_DISPLAY").as_deref(),
        std::env::var_os("DISPLAY").as_deref(),
    ) {
        std::env::set_var("GDK_BACKEND", "x11");
    }

    #[cfg(target_os = "linux")]
    {
        let dmabuf_override = std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER");
        let reason = if dmabuf_override.is_some() {
            "user-override"
        } else {
            let is_wsl = is_wsl_runtime();
            let is_nvidia = is_nvidia_gpu();
            let has_render_node = has_drm_render_node_in_dir(Path::new("/dev/dri"));
            let using_x11 = !is_wayland_session();
            let x11_has_dri3 = if using_x11 && !is_wsl && !is_nvidia && has_render_node {
                x11_supports_dri3()
            } else {
                false
            };
            if let Some(disable_reason) = dmabuf_disable_reason(
                dmabuf_override.as_deref(),
                is_wsl,
                is_nvidia,
                has_render_node,
                using_x11,
                x11_has_dri3,
            ) {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
                disable_reason
            } else {
                "enabled"
            }
        };
        let _ = LINUX_DMABUF_REASON.set(reason);
    }

    let dmabuf_disabled = std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER")
        .is_some_and(|v| v == std::ffi::OsStr::new("1"));
    if should_demote_nvdec_plugins(
        std::env::var_os("GST_PLUGIN_FEATURE_RANK").as_deref(),
        dmabuf_disabled,
    ) {
        std::env::set_var(
            "GST_PLUGIN_FEATURE_RANK",
            "nvh264dec:NONE,nvh265dec:NONE,nvvp8dec:NONE,nvvp9dec:NONE,nvav1dec:NONE",
        );
    }
    if should_configure_cpu_fallback_tuning(
        dmabuf_disabled,
        std::env::var_os("WEBKIT_SKIA_CPU_PAINTING_THREADS").as_deref(),
    ) {
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        std::env::set_var(
            "WEBKIT_SKIA_CPU_PAINTING_THREADS",
            recommended_skia_cpu_threads(cpus).to_string(),
        );
    }
    if should_configure_cpu_fallback_tuning(
        dmabuf_disabled,
        std::env::var_os("WEBKIT_FORCE_VBLANK_TIMER").as_deref(),
    ) {
        std::env::set_var("WEBKIT_FORCE_VBLANK_TIMER", "1");
    }
    if std::env::var_os("WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS").is_none() {
        std::env::set_var("WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS", "0");
    }
}

fn is_wayland_session_from_env(wayland_display: Option<&str>, gdk_backend: Option<&str>) -> bool {
    if !cfg!(target_os = "linux") {
        return false;
    }
    if let Some(backend) = gdk_backend {
        if let Some(first) = backend.split(',').map(str::trim).find(|s| !s.is_empty()) {
            return first.eq_ignore_ascii_case("wayland");
        }
    }
    wayland_display.is_some_and(|v| !v.is_empty())
}

fn is_wayland_session() -> bool {
    let wayland = std::env::var("WAYLAND_DISPLAY").ok();
    let backend = std::env::var("GDK_BACKEND").ok();
    is_wayland_session_from_env(wayland.as_deref(), backend.as_deref())
}

/// Clamp the window to the target monitor's WORK AREA (excludes the taskbar and
/// any top system bar) and center it there. Uses live `outer_size` when no
/// resize was issued, and `frame.outer_x`/`outer_y` after resizing so Win32
/// async resize latency cannot leave the window off-center.
fn fit_window_to_work_area_on_monitor(
    window: &tauri::WebviewWindow,
    anchor_monitor: Option<tauri::Monitor>,
    default_width: f64,
    default_height: f64,
    min_width: f64,
    min_height: f64,
) {
    let Ok(inner) = window.inner_size() else {
        return;
    };
    let Ok(outer) = window.outer_size() else {
        return;
    };
    let Some(monitor) = anchor_monitor
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
    else {
        return;
    };
    let scale = monitor.scale_factor();
    let work = monitor.work_area();

    // Decoration overhead (title bar + borders) in physical pixels.
    let overhead_width = outer.width.saturating_sub(inner.width);
    let overhead_height = outer.height.saturating_sub(inner.height);

    let frame = compute_centered_work_area_frame(
        work.position.x,
        work.position.y,
        work.size.width,
        work.size.height,
        overhead_width,
        overhead_height,
        scale,
        default_width,
        default_height,
        min_width,
        min_height,
    );

    let current_width = inner.width as f64 / scale;
    let current_height = inner.height as f64 / scale;
    let needs_resize = (current_width - frame.target_width).abs() > 0.5
        || (current_height - frame.target_height).abs() > 0.5;
    if needs_resize {
        let _ = window.set_size(tauri::LogicalSize::new(
            frame.target_width,
            frame.target_height,
        ));
    }

    // Wayland compositors manage window placement and reject/ignore client positioning.
    if is_wayland_session() {
        return;
    }

    if !needs_resize {
        if let Ok(final_outer) = window.outer_size() {
            let x = work.position.x
                + (((work.size.width as f64 - final_outer.width as f64).max(0.0)) / 2.0).floor()
                    as i32;
            let y = work.position.y
                + (((work.size.height as f64 - final_outer.height as f64).max(0.0)) / 2.0).floor()
                    as i32;
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
            return;
        }
    }
    let _ = window.set_position(tauri::PhysicalPosition::new(frame.outer_x, frame.outer_y));
}

fn fit_window_to_work_area(window: &tauri::WebviewWindow) {
    fit_window_to_work_area_on_monitor(
        window,
        None,
        DEFAULT_WINDOW_WIDTH,
        DEFAULT_WINDOW_HEIGHT,
        MIN_WINDOW_WIDTH,
        MIN_WINDOW_HEIGHT,
    );
}

/// Guards the playback watchdog so it is spawned at most once at a time;
/// reset via `WatchdogGuard` when the watchdog exits so relaunches restart it.
static WATCHDOG_STARTED: AtomicBool = AtomicBool::new(false);

fn instagram_data_directory(app: &AppHandle) -> Result<PathBuf, String> {
    // Keep the existing Personal WebView2 data directory so removing the
    // profile manager does not sign the current Instagram session out.
    app.path()
        .app_data_dir()
        .map(|path| path.join("profiles").join("profile-personal"))
        .map_err(|error| error.to_string())
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
fn startup_diagnostics_enabled() -> bool {
    cfg!(debug_assertions) || std::env::var_os("IGNOW_STARTUP_REPORT").is_some()
}

/// JS that pauses everything via the page helpers and returns a diagnostics report.
const PAUSE_JS: &str = r#"(function(){
    if (window.__onWindowHidden) window.__onWindowHidden();
    return window.__ignowPauseReport ? window.__ignowPauseReport() : 'no-report';
})()"#;

/// JS that returns the current page-state diagnostics (for re-checks).
/// NOTE: must be an IIFE — WebView2's ExecuteScript rejects top-level `return`.
const REPORT_JS: &str = r#"(function(){
    // Pick the AUDIBLE video: the tools' active video, else the first
    // currently-playing one, else the first video element. Sampling only the
    // first element was misleading — Instagram preloads neighbor videos, and
    // the first element may not be the one that is actually playing.
    var _pickVideo = function() {
        var v = (window.__ignowActiveVideo && window.__ignowActiveVideo()) || null;
        if (!v) {
            var vs = document.querySelectorAll('video');
            for (var i = 0; i < vs.length; i++) { if (!vs[i].paused) { v = vs[i]; break; } }
            v = v || vs[0] || null;
        }
        return v;
    };
    return JSON.stringify({
        url: location.href,
        title: document.title,
        ready: document.readyState,
        hasPause: typeof window.__onWindowHidden,
        hasResume: typeof window.__resumeIfNeeded,
        hasReport: typeof window.__ignowPauseReport,
        hasToast: typeof window.showToast,
        media: document.querySelectorAll('video, audio').length,
        mediaMuted: (function(){ var v = _pickVideo(); return v ? v.muted : null; })(),
        mediaVolume: (function(){ var v = _pickVideo(); return v ? v.volume : null; })(),
        mediaPaused: (function(){ var v = _pickVideo(); return v ? v.paused : null; })()
    });
})()"#;

/// Guards the 2.5 s pause re-check so at most ONE runs at a time. The old
/// per-call detached thread piled up threads on rapid minimize/restore
/// cycles (v2.1.0 perf fix).
static PAUSE_RECHECK_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

fn current_manual_mute(app: &AppHandle) -> bool {
    app.try_state::<settings::SettingsState>()
        .map(|s| s.get().mute_app_audio)
        .unwrap_or(false)
}

pub(crate) fn sync_audio_state(app: &AppHandle, window_hidden: bool) {
    if let Some(engine) = app.try_state::<std::sync::Arc<audio::AudioEngine>>() {
        engine.sync(app, current_manual_mute(app), window_hidden);
    }
}

/// Pause playback when the window becomes hidden/minimized. Layered:
/// page-side pause (in `__onWindowHidden`), plus `AudioEngine` WebView mute
/// (without muting the Windows Volume Mixer entry).
fn pause_media_for_hidden(w: &tauri::WebviewWindow) {
    let diag = startup_diagnostics_enabled();
    if diag {
        let _ = w.eval_with_callback(PAUSE_JS, |report| {
            eprintln!("[IG-Now] Watchdog pause report: {}", report);
        });
        // Re-check a moment later only when diagnostics are enabled.
        if !PAUSE_RECHECK_IN_FLIGHT.swap(true, Ordering::Relaxed) {
            let w2 = w.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(2500));
                let _ = w2.eval_with_callback(REPORT_JS, |report| {
                    eprintln!("[IG-Now] Watchdog recheck: {}", report);
                });
                PAUSE_RECHECK_IN_FLIGHT.store(false, Ordering::Relaxed);
            });
        }
    } else {
        let _ = w.eval("if (window.__onWindowHidden) window.__onWindowHidden();");
    }
    sync_audio_state(w.app_handle(), true);
    memory::set_webview_low_memory_mode(w, true);
}

/// Resume playback when the window becomes visible again.
/// Unmute WebView + clear `state.engineAudioMuted` FIRST so `__resumeIfNeeded()`
/// never sees a stale hidden-mute flag.
#[cfg(not(target_os = "linux"))]
fn resume_media_for_visible(w: &tauri::WebviewWindow) {
    let diag = startup_diagnostics_enabled();
    memory::set_webview_low_memory_mode(w, false);
    sync_audio_state(w.app_handle(), false);
    let _ = w.eval("if (window.__resumeIfNeeded) window.__resumeIfNeeded();");
    if diag {
        let _ = w.eval_with_callback(REPORT_JS, |report| {
            eprintln!("[IG-Now] Watchdog visible report: {}", report);
        });
    }
}

#[cfg(not(target_os = "linux"))]
struct WatchdogGuard;

#[cfg(not(target_os = "linux"))]
impl Drop for WatchdogGuard {
    fn drop(&mut self) {
        WATCHDOG_STARTED.store(false, Ordering::Relaxed);
    }
}

/// Playback watchdog for the Instagram window.
///
/// Some WebView2/WebKit builds never fire `visibilitychange` (or a resize
/// event) for a minimized window, so the page would keep playing audio in the
/// background. This thread polls the REAL window state and drives the page
/// helpers + `AudioEngine` on every hidden/visible transition, plus a quiet
/// ~30 s refresh while audio plays to catch newly connected headsets.
#[cfg(not(target_os = "linux"))]
fn watch_instagram_window(w: tauri::WebviewWindow) {
    let _watchdog_guard = WatchdogGuard;
    // Treat unsupported `is_minimized` queries (e.g. Wayland) as not minimized;
    // visibility is still checked via `!is_visible()`.
    let state_hidden = || is_window_hidden_state(w.is_minimized().ok(), w.is_visible().ok());
    let mut last_hidden = state_hidden();
    sync_audio_state(w.app_handle(), last_hidden);
    let diag = startup_diagnostics_enabled();
    let mut startup_ticks = 0u32;
    let mut startup_reported = !diag;
    let mut refresh_ticks = 0u32;
    loop {
        std::thread::sleep(std::time::Duration::from_millis(800));
        if w.app_handle()
            .get_webview_window(INSTAGRAM_WINDOW_LABEL)
            .is_none()
        {
            break;
        }
        let hidden = state_hidden();
        if hidden && !last_hidden {
            if diag {
                eprintln!("[IG-Now] Watchdog: window hidden -> pausing media");
            }
            pause_media_for_hidden(&w);
        } else if !hidden && last_hidden {
            if diag {
                eprintln!("[IG-Now] Watchdog: window visible -> resuming media");
            }
            resume_media_for_visible(&w);
        }
        last_hidden = hidden;
        // Every ~10 s (12 * 800 ms), refresh Windows mixer entries only while audio plays
        // so newly plugged headsets/devices are branded promptly with zero idle work.
        refresh_ticks = refresh_ticks.wrapping_add(1);
        if refresh_ticks % 12 == 0 {
            if let Some(engine) = w
                .app_handle()
                .try_state::<std::sync::Arc<audio::AudioEngine>>()
            {
                engine.refresh_while_playing(
                    w.app_handle(),
                    current_manual_mute(w.app_handle()),
                    hidden,
                );
            }
        }
        // Cold-start diagnostic (debug builds or IGNOW_STARTUP_REPORT=1).
        if !startup_reported {
            if hidden {
                startup_reported = true;
            } else {
                startup_ticks += 1;
                if startup_ticks >= 25 {
                    startup_reported = true;
                    let _ = w.eval_with_callback(REPORT_JS, |report| {
                        eprintln!("[IG-Now] Watchdog startup report: {}", report);
                    });
                }
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn maybe_log_linux_startup_report(w: tauri::WebviewWindow) {
    if !startup_diagnostics_enabled() {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(20));
        if w.app_handle()
            .get_webview_window(INSTAGRAM_WINDOW_LABEL)
            .is_none()
        {
            return;
        }
        let _ = w.eval_with_callback(REPORT_JS, |report| {
            eprintln!("[IG-Now] Watchdog startup report: {}", report);
        });
    });
}

pub fn launch_instagram_internal(app: &AppHandle, start_minimized: bool) -> Result<(), String> {
    launch_instagram_with_url(app, start_minimized, None)
}

pub(crate) fn open_instagram_deep_link(app: &AppHandle, raw_url: &str) -> bool {
    let Some(canonical) = deep_link::parse_instagram_deep_link(raw_url) else {
        return false;
    };
    if let Err(error) = launch_instagram_with_url(app, false, Some(&canonical)) {
        eprintln!("[IG-Now] Failed to open deep link {canonical}: {error}");
        return false;
    }
    true
}

pub fn launch_instagram_with_url(
    app: &AppHandle,
    start_minimized: bool,
    target_url: Option<&str>,
) -> Result<(), String> {
    let profile_data_dir = instagram_data_directory(app)?;
    fs::create_dir_all(&profile_data_dir).map_err(|error| error.to_string())?;
    let resolved_target = target_url
        .and_then(deep_link::parse_instagram_deep_link)
        .unwrap_or_else(|| "https://www.instagram.com/".to_string());

    if let Some(window) = app.get_webview_window(INSTAGRAM_WINDOW_LABEL) {
        // Autostart (`--minimized`) never pops a window over the user's work.
        if !start_minimized {
            memory::set_webview_low_memory_mode(&window, false);
            sync_audio_state(app, false);
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            if target_url.is_none() {
                let _ = window.eval("if (window.__resumeIfNeeded) window.__resumeIfNeeded();");
            }
        }
        if target_url.is_some() {
            if let Ok(parsed) = resolved_target.parse::<tauri::Url>() {
                let _ = window.navigate(parsed);
            }
        }
        return Ok(());
    }

    // On Linux/Wayland, creating a GTK window hidden and calling `.show()` later
    // can freeze native decorations/input mapping; show immediately unless `--minimized`.
    let start_visible_now = !start_minimized && cfg!(target_os = "linux");

    // On Linux, boot onto about:blank so WebKitGTK CacheModel::WebBrowser and smooth
    // scrolling are configured BEFORE the initial https://www.instagram.com/ navigation.
    let initial_url = if cfg!(target_os = "linux") {
        "about:blank"
    } else {
        resolved_target.as_str()
    };

    let saved_zoom = app
        .path()
        .app_data_dir()
        .map(|dir| zoom::load_saved_zoom(&dir))
        .unwrap_or(zoom::DEFAULT_ZOOM);
    if let Some(zoom_state) = app.try_state::<zoom::ZoomState>() {
        zoom_state.set(INSTAGRAM_WINDOW_LABEL, saved_zoom);
    }

    let saved_settings = app
        .path()
        .app_data_dir()
        .map(|dir| settings::load_settings(&dir))
        .unwrap_or_default();
    if let Some(settings_state) = app.try_state::<settings::SettingsState>() {
        settings_state.set(saved_settings.clone());
    }
    let settings_script = settings::settings_init_js(&saved_settings);

    let browser_app = app.clone();
    let page_load_app = app.clone();
    let initial_geometry_applied = std::sync::Arc::new(AtomicBool::new(false));
    let initial_reveal_done = std::sync::Arc::new(AtomicBool::new(start_visible_now));
    let initial_geometry_for_load = std::sync::Arc::clone(&initial_geometry_applied);
    let initial_reveal_for_load = std::sync::Arc::clone(&initial_reveal_done);
    let window = WebviewWindowBuilder::new(
        app,
        INSTAGRAM_WINDOW_LABEL,
        WebviewUrl::External(initial_url.parse().unwrap()),
    )
    .title("IG-Now")
    .decorations(!saved_settings.borderless_titlebar)
    .inner_size(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT)
    .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
    .resizable(true)
    .center()
    .zoom_hotkeys_enabled(false)
    // Anti-flash: the webview paints Instagram's near-black from the first
    // frame instead of white, and on Windows/macOS the window is only shown
    // once the page finishes loading (on_page_load below).
    .background_color(Color(18, 18, 18, 255))
    .visible(start_visible_now)
    .data_directory(profile_data_dir)
    .initialization_script(settings_script)
    .initialization_script(DIRECT_MESSAGES_SCRIPT)
    .initialization_script(INSTAGRAM_HELPER_SCRIPT)
    .on_page_load(move |window, payload| {
        if payload.event() == tauri::webview::PageLoadEvent::Finished
            && !start_minimized
            && matches!(payload.url().scheme(), "http" | "https")
        {
            if let Some(zoom_state) = page_load_app.try_state::<zoom::ZoomState>() {
                let current_zoom = zoom_state.get(INSTAGRAM_WINDOW_LABEL);
                let _ = zoom::apply_window_zoom(&window, current_zoom, false);
            }
            if !initial_geometry_for_load.swap(true, Ordering::Relaxed) {
                fit_window_to_work_area(&window);
            }
            if !initial_reveal_for_load.swap(true, Ordering::Relaxed) {
                let _ = window.show();
                let _ = window.set_focus();
                let _ = window.unminimize();
            }
            if let Some(engine) = page_load_app.try_state::<std::sync::Arc<audio::AudioEngine>>() {
                engine.sync_live(&page_load_app, current_manual_mute(&page_load_app));
            }
            let _ = window.eval(
                "if (window.__ignowSyncTitlebar) window.__ignowSyncTitlebar(); if (window.__ignowEnsureForegroundAudio) window.__ignowEnsureForegroundAudio();",
            );
        }
    })
    .on_new_window(move |url, _features| {
        if let Err(error) = open_external_url(browser_app.clone(), url.to_string()) {
            eprintln!("[IG-Now] Failed to open a link in the default browser: {error}");
        }
        tauri::webview::NewWindowResponse::Deny
    })
    .on_navigation(|_| true)
    .build()
    .map_err(|error| error.to_string())?;

    // Paint-ready show: `on_page_load` (builder above) reveals the window
    // only once the page has finished loading, killing the launch flash.
    // This fallback guarantees the window still appears if a page never
    // reaches load-finished (offline start, stalled navigation).
    if !start_minimized && !start_visible_now {
        let fallback = window.clone();
        let initial_geometry_for_fallback = std::sync::Arc::clone(&initial_geometry_applied);
        let initial_reveal_for_fallback = std::sync::Arc::clone(&initial_reveal_done);
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(8));
            if !fallback.is_visible().unwrap_or(true) {
                if !initial_geometry_for_fallback.swap(true, Ordering::Relaxed) {
                    fit_window_to_work_area(&fallback);
                }
                if !initial_reveal_for_fallback.swap(true, Ordering::Relaxed) {
                    let _ = fallback.show();
                    let _ = fallback.set_focus();
                }
            }
        });
    }

    // 1588x1025 default, clamped to the work area and centered between the
    // top system bar and the bottom taskbar (also applied for the
    // autostart-hidden case so restoring shows the right geometry).
    fit_window_to_work_area(&window);
    #[cfg(windows)]
    quit_on_ctrl_q(&window);
    if let Some(engine) = app.try_state::<std::sync::Arc<audio::AudioEngine>>() {
        engine.attach(&window);
        engine.sync(app, saved_settings.mute_app_audio, start_minimized);
    }
    if (saved_zoom - zoom::DEFAULT_ZOOM).abs() > 0.001 {
        let _ = zoom::apply_window_zoom(&window, saved_zoom, false);
    }

    #[cfg(target_os = "linux")]
    {
        use webkit2gtk::{
            CacheModel, HardwareAccelerationPolicy, SettingsExt, WebContextExt, WebViewExt,
        };
        let scale_factor = window
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| m.scale_factor())
            .unwrap_or(1.0);
        let wayland_session = is_wayland_session();
        let smooth_scroll = true;
        let initial_muted = saved_settings.mute_app_audio;
        let linux_target_url = resolved_target.clone();
        let _ = window.with_webview(move |platform_webview| {
            let wv = platform_webview.inner();
            wv.set_is_muted(initial_muted);
            if let Some(settings) = wv.settings() {
                settings.set_enable_smooth_scrolling(smooth_scroll);
                settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Always);
                settings.set_media_playback_requires_user_gesture(false);
            }
            let cache_model = if let Some(ctx) = wv.context() {
                if ctx.cache_model() != CacheModel::WebBrowser {
                    ctx.set_cache_model(CacheModel::WebBrowser);
                }
                format!("{:?}", ctx.cache_model())
            } else {
                "none".to_string()
            };
            let gdk_backend = std::env::var("GDK_BACKEND").unwrap_or_else(|_| "unset".into());
            let dmabuf_val = std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER")
                .unwrap_or_else(|_| "0(unset)".into());
            let dmabuf_reason = LINUX_DMABUF_REASON.get().copied().unwrap_or("unknown");
            let skia_threads = std::env::var("WEBKIT_SKIA_CPU_PAINTING_THREADS")
                .unwrap_or_else(|_| "default".into());
            let vblank_timer =
                std::env::var("WEBKIT_FORCE_VBLANK_TIMER").unwrap_or_else(|_| "default".into());
            let gst_rank =
                std::env::var("GST_PLUGIN_FEATURE_RANK").unwrap_or_else(|_| "default".into());
            eprintln!(
                "[IG-Now] Linux runtime: gdk_backend={gdk_backend} wayland_window={wayland_session} scale={scale_factor:.2} dmabuf_disabled={dmabuf_val} ({dmabuf_reason}) skia_threads={skia_threads} vblank_timer={vblank_timer} smooth_scroll={smooth_scroll} cache_model={cache_model} gst_rank={gst_rank}"
            );
            wv.load_uri(&linux_target_url);
        });
    }

    // Start the playback watchdog once on Windows/macOS; on Linux rely on window/tray events.
    if !WATCHDOG_STARTED.swap(true, Ordering::Relaxed) {
        #[cfg(not(target_os = "linux"))]
        {
            let w = window.clone();
            std::thread::spawn(move || watch_instagram_window(w));
        }
        #[cfg(target_os = "linux")]
        maybe_log_linux_startup_report(window.clone());
    }

    Ok(())
}

pub(crate) fn apply_instagram_zoom(app: &AppHandle, action: zoom::ZoomAction) {
    if let Some(window) = app.get_webview_window(INSTAGRAM_WINDOW_LABEL) {
        let next = if let Some(state) = app.try_state::<zoom::ZoomState>() {
            state.apply_action(INSTAGRAM_WINDOW_LABEL, action)
        } else {
            zoom::step_zoom(zoom::DEFAULT_ZOOM, action)
        };
        if action != zoom::ZoomAction::Get {
            if let Ok(dir) = app.path().app_data_dir() {
                zoom::save_zoom(&dir, next);
            }
        }
        let _ = zoom::apply_window_zoom(&window, next, action != zoom::ZoomAction::Get);
    }
}

#[tauri::command]
fn adjust_zoom(
    app: AppHandle,
    window: tauri::WebviewWindow,
    zoom_state: tauri::State<'_, zoom::ZoomState>,
    action: String,
) -> Result<f64, String> {
    let parsed = zoom::parse_action(&action)?;
    let label = window.label().to_string();
    let next = zoom_state.apply_action(&label, parsed);
    if parsed != zoom::ZoomAction::Get && label == INSTAGRAM_WINDOW_LABEL {
        if let Ok(dir) = app.path().app_data_dir() {
            zoom::save_zoom(&dir, next);
        }
    }
    zoom::apply_window_zoom(&window, next, parsed != zoom::ZoomAction::Get)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateSettingsResponse {
    settings: settings::AppSettings,
    requires_restart: bool,
}

/// Current settings for a freshly loaded page. The title bar value is what the
/// window actually uses, because macOS applies a change only after a restart.
#[tauri::command]
fn get_settings(
    window: tauri::WebviewWindow,
    settings_state: tauri::State<'_, settings::SettingsState>,
) -> settings::AppSettings {
    let mut current = settings_state.get();
    if let Ok(decorated) = window.is_decorated() {
        current.borderless_titlebar = !decorated;
    }
    current
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    window: tauri::WebviewWindow,
    settings_state: tauri::State<'_, settings::SettingsState>,
    patch: settings::SettingsPatch,
) -> Result<UpdateSettingsResponse, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let (prev, next) =
        settings_state.update_with(patch, |candidate| settings::save_settings(&dir, candidate))?;
    let mut requires_restart = false;
    if prev.borderless_titlebar != next.borderless_titlebar {
        #[cfg(target_os = "macos")]
        {
            // tao 0.35.3 strips NSWindowStyleMaskMiniaturizable when toggling decorations live.
            requires_restart = true;
        }
        #[cfg(not(target_os = "macos"))]
        if window.set_decorations(!next.borderless_titlebar).is_err() {
            requires_restart = true;
        }
    }
    if prev.mute_app_audio != next.mute_app_audio {
        if let Some(engine) = app.try_state::<std::sync::Arc<audio::AudioEngine>>() {
            engine.sync_live(&app, next.mute_app_audio);
        }
    }
    let mut prev_ui = prev.clone();
    prev_ui.last_update_check_at = next.last_update_check_at;
    if prev_ui != next {
        let init_js = settings::settings_init_js(&next);
        let _ = window.eval(&format!(
            "{init_js} if (window.__ignowApplySettings) window.__ignowApplySettings(window.__IG_SETTINGS__);"
        ));
    }
    Ok(UpdateSettingsResponse {
        settings: next,
        requires_restart,
    })
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowControlResponse {
    maximized: bool,
}

fn should_close_to_tray(app: &AppHandle) -> bool {
    app.try_state::<settings::SettingsState>()
        .map(|s| s.get().close_to_tray)
        .unwrap_or(true)
}

/// Everything that must happen before the process ends, however it ends.
fn prepare_to_leave(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(INSTAGRAM_WINDOW_LABEL) {
        let _ = win.eval("if (window.__onWindowHidden) window.__onWindowHidden();");
    }
    sync_audio_state(app, true);
    if let Some(engine) = app.try_state::<std::sync::Arc<audio::AudioEngine>>() {
        engine.shutdown();
    }
    if let Some(inst) = app.try_state::<single_instance::SingleInstance>() {
        inst.release();
    }
}

/// Ctrl+Q as Windows reports it: the key code already follows the keyboard
/// layout, so Ctrl+A on AZERTY is not a match. AltGr arrives as Ctrl+Alt.
#[cfg(any(windows, test))]
fn is_quit_accelerator(key: u32, ctrl: bool, shift: bool, alt: bool) -> bool {
    key == u32::from(b'Q') && ctrl && !shift && !alt
}

/// Quit on Ctrl+Q whatever page is open. The page's own handler only works on
/// instagram.com, because no other site may call IG-Now's commands.
#[cfg(windows)]
fn quit_on_ctrl_q(window: &tauri::WebviewWindow) {
    use webview2_com::{
        AcceleratorKeyPressedEventHandler,
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_PHYSICAL_KEY_STATUS,
        },
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, VIRTUAL_KEY, VK_CONTROL, VK_MENU, VK_SHIFT,
    };
    fn held(key: VIRTUAL_KEY) -> bool {
        unsafe { GetKeyState(i32::from(key.0)) < 0 }
    }
    let app = window.app_handle().clone();
    let _ = window.with_webview(move |view| {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = Default::default();
            let mut key = 0;
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            unsafe {
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut key)?;
                args.PhysicalKeyStatus(&mut status)?;
            }
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                || !is_quit_accelerator(key, held(VK_CONTROL), held(VK_SHIFT), held(VK_MENU))
            {
                return Ok(());
            }
            unsafe { args.SetHandled(true)? };
            if !status.WasKeyDown.as_bool() {
                // Leave WebView2's callback before tearing the window down.
                let app = app.clone();
                std::thread::spawn(move || {
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || quit_application_cleanly(&handle));
                });
            }
            Ok(())
        }));
        let mut token = 0;
        if let Err(error) = unsafe {
            view.controller()
                .add_AcceleratorKeyPressed(&handler, &mut token)
        } {
            eprintln!("[IG-Now] Ctrl+Q works on Instagram pages only: {error}");
        }
    });
}

pub(crate) fn quit_application_cleanly(app: &AppHandle) {
    prepare_to_leave(app);
    app.exit(0);
}

#[tauri::command]
fn window_control(
    window: tauri::WebviewWindow,
    action: String,
) -> Result<WindowControlResponse, String> {
    match action.trim().to_ascii_lowercase().as_str() {
        "minimize" => {
            window.minimize().map_err(|e| e.to_string())?;
            Ok(WindowControlResponse {
                maximized: window.is_maximized().unwrap_or(false),
            })
        }
        "toggle_maximize" | "maximize" => {
            let max = window.is_maximized().unwrap_or(false);
            if max {
                window.unmaximize().map_err(|e| e.to_string())?;
            } else {
                window.maximize().map_err(|e| e.to_string())?;
            }
            Ok(WindowControlResponse { maximized: !max })
        }
        "is_maximized" => Ok(WindowControlResponse {
            maximized: window.is_maximized().unwrap_or(false),
        }),
        "close" => {
            if window.label() == INSTAGRAM_WINDOW_LABEL {
                if should_close_to_tray(window.app_handle()) {
                    let _ = window.eval("if (window.__onWindowHidden) window.__onWindowHidden();");
                    sync_audio_state(window.app_handle(), true);
                    memory::set_webview_low_memory_mode(&window, true);
                    window.hide().map_err(|e| e.to_string())?;
                } else {
                    quit_application_cleanly(window.app_handle());
                }
            } else {
                window.close().map_err(|e| e.to_string())?;
            }
            Ok(WindowControlResponse {
                maximized: window.is_maximized().unwrap_or(false),
            })
        }
        "drag" => {
            window.start_dragging().map_err(|e| e.to_string())?;
            Ok(WindowControlResponse {
                maximized: window.is_maximized().unwrap_or(false),
            })
        }
        other => Err(format!("Unsupported window action: {other}")),
    }
}

#[tauri::command]
async fn check_for_updates(
    verified_update: tauri::State<'_, updater::VerifiedUpdateState>,
) -> Result<updater::UpdateCheckResult, String> {
    let result =
        tokio::task::spawn_blocking(|| updater::check_for_updates(env!("CARGO_PKG_VERSION")))
            .await
            .map_err(|e| e.to_string())??;
    verified_update.set(result.clone());
    Ok(result)
}

#[tauri::command]
async fn download_update(
    app: AppHandle,
    verified_update: tauri::State<'_, updater::VerifiedUpdateState>,
    asset_url: Option<String>,
    asset_name: Option<String>,
    expected_sha256: Option<String>,
    checksums_url: Option<String>,
) -> Result<updater::DownloadedUpdate, String> {
    // Keep legacy optional params for caller compatibility, but never trust renderer-supplied URLs/hashes.
    let _ = (asset_url, asset_name, expected_sha256, checksums_url);
    let _guard = UpdateDownloadGuard::try_acquire()
        .ok_or_else(|| "An update download is already in progress.".to_string())?;
    let verified = match verified_update
        .get()
        .filter(|r| r.has_update && r.asset_url.is_some() && r.asset_name.is_some())
    {
        Some(cached) => cached,
        None => {
            let fresh = tokio::task::spawn_blocking(|| {
                updater::check_for_updates(env!("CARGO_PKG_VERSION"))
            })
            .await
            .map_err(|e| e.to_string())??;
            verified_update.set(fresh.clone());
            fresh
        }
    };
    if !verified.has_update {
        return Err("No verified update is available to download.".to_string());
    }
    let trusted_url = verified
        .asset_url
        .ok_or_else(|| "Verified release is missing an asset URL.".to_string())?;
    let trusted_name = verified
        .asset_name
        .ok_or_else(|| "Verified release is missing an asset name.".to_string())?;
    let updates_dir = app
        .path()
        .download_dir()
        .map_err(|e| e.to_string())?
        .join("IG-Now")
        .join("Updates");
    let result = tokio::task::spawn_blocking(move || {
        updater::download_verified_update(
            &trusted_url,
            &trusted_name,
            verified.expected_sha256.as_deref(),
            verified.checksums_url.as_deref(),
            &updates_dir,
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    if !updater::is_allowed_installer_ext(&result.path) {
        return Err("Refusing to open disallowed update file type.".to_string());
    }
    if let Err(err) = app.shell().open(result.path.clone(), None) {
        return Err(format!(
            "Update verified and saved to {}, but launching installer failed: {err}",
            result.path
        ));
    }
    Ok(result)
}

#[tauri::command]
fn restart_app(app: AppHandle) {
    prepare_to_leave(&app);
    app.restart();
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    quit_application_cleanly(&app);
}

#[tauri::command]
async fn get_audio_status(
    app: AppHandle,
    audio_engine: tauri::State<'_, std::sync::Arc<audio::AudioEngine>>,
) -> Result<audio::AudioStatus, String> {
    let engine = audio_engine.inner().clone();
    tokio::task::spawn_blocking(move || engine.status(&app))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    if !downloader::is_safe_http_url(&url) {
        return Err("Only safe HTTP(S) URLs can be opened externally.".to_string());
    }

    app.shell()
        .open(url, None)
        .map_err(|error| error.to_string())
}

pub(crate) fn prepare_download_folder(app: AppHandle) -> Result<String, String> {
    let download_dir = app
        .path()
        .download_dir()
        .map_err(|error| error.to_string())?
        .join("IG-Now");
    fs::create_dir_all(&download_dir).map_err(|error| error.to_string())?;
    Ok(download_dir.to_string_lossy().into_owned())
}

#[tauri::command]
fn open_downloads_folder(app: AppHandle) -> Result<(), String> {
    let path = prepare_download_folder(app.clone())?;
    app.shell().open(path, None).map_err(|e| e.to_string())
}

pub fn open_downloader_window_internal(
    app: &AppHandle,
    url: Option<String>,
    payload_json: Option<String>,
    slide_index: Option<usize>,
    slide_hint: Option<String>,
) -> Result<(), String> {
    let clean_url = url.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let clean_payload = payload_json
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let clean_slide_hint = slide_hint
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if clean_url.is_some()
        || clean_payload.is_some()
        || slide_index.is_some()
        || clean_slide_hint.is_some()
    {
        let open_url = clean_url.clone().unwrap_or_default();
        let open_payload = clean_payload.clone();
        let probe_state = app.state::<downloader::DownloaderProbeState>();
        probe_state.set_pending_open(Some(downloader::PendingDownloadOpen {
            url: open_url.clone(),
            payload_json: open_payload.clone(),
            slide_index,
            slide_hint: clean_slide_hint,
        }));
        if !open_url.is_empty() || open_payload.is_some() {
            let entry = probe_state.start_prefetch(open_url.trim().to_string());
            let app_for_prefetch = app.clone();
            tauri::async_runtime::spawn(async move {
                let result =
                    inspect_instagram_post_core(&app_for_prefetch, open_url, open_payload).await;
                entry.publish(result);
            });
        }
    }

    let ig_monitor = app
        .get_webview_window(INSTAGRAM_WINDOW_LABEL)
        .and_then(|ig| ig.current_monitor().ok().flatten());

    if let Some(window) = app.get_webview_window(DOWNLOADER_WINDOW_LABEL) {
        let hidden_or_min =
            !window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false);
        let _ = window.unminimize();
        if hidden_or_min {
            fit_window_to_work_area_on_monitor(
                &window,
                ig_monitor,
                DOWNLOADER_WINDOW_WIDTH,
                DOWNLOADER_WINDOW_HEIGHT,
                DOWNLOADER_MIN_WIDTH,
                DOWNLOADER_MIN_HEIGHT,
            );
        }
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.eval(
            "if (window.__ignowLoadDownloaderContext) window.__ignowLoadDownloaderContext();",
        );
        return Ok(());
    }

    let dl_visible_now = cfg!(target_os = "linux");
    let dl_win = WebviewWindowBuilder::new(
        app,
        DOWNLOADER_WINDOW_LABEL,
        WebviewUrl::App("downloader.html".into()),
    )
    .title("IG-Now Downloader")
    .decorations(false)
    .inner_size(DOWNLOADER_WINDOW_WIDTH, DOWNLOADER_WINDOW_HEIGHT)
    .min_inner_size(DOWNLOADER_MIN_WIDTH, DOWNLOADER_MIN_HEIGHT)
    .resizable(true)
    .zoom_hotkeys_enabled(false)
    .visible(dl_visible_now)
    .background_color(Color(9, 10, 13, 255))
    .build()
    .map_err(|error| error.to_string())?;
    fit_window_to_work_area_on_monitor(
        &dl_win,
        ig_monitor,
        DOWNLOADER_WINDOW_WIDTH,
        DOWNLOADER_WINDOW_HEIGHT,
        DOWNLOADER_MIN_WIDTH,
        DOWNLOADER_MIN_HEIGHT,
    );
    if !dl_visible_now {
        let _ = dl_win.show();
        let _ = dl_win.set_focus();
    }

    Ok(())
}

#[tauri::command]
async fn open_downloader_window(
    app: AppHandle,
    url: Option<String>,
    payload_json: Option<String>,
    slide_index: Option<usize>,
    slide_hint: Option<String>,
) -> Result<(), String> {
    open_downloader_window_internal(&app, url, payload_json, slide_index, slide_hint)
}

#[tauri::command]
fn take_pending_downloader_context(
    state: tauri::State<'_, downloader::DownloaderProbeState>,
) -> Option<downloader::PendingDownloadOpen> {
    state.take_pending_open()
}

#[tauri::command]
fn submit_downloader_probe(
    state: tauri::State<'_, downloader::DownloaderProbeState>,
    request_id: String,
    payload_json: String,
) -> bool {
    state.resolve_probe(&request_id, payload_json)
}

fn merge_cookie_fallback(
    webview_pairs: Vec<(String, String)>,
    fallback_cookie: Option<&str>,
) -> (Option<String>, Option<String>) {
    let (header, csrf) = downloader::cookie_header_and_csrf_from_pairs(&webview_pairs);
    if header.is_some() {
        return (header, csrf);
    }
    let clean_fallback = fallback_cookie
        .map(sanitize_header_value)
        .filter(|s| !s.is_empty());
    (clean_fallback, None)
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_instagram_cookie_domain(domain: &str) -> bool {
    let trimmed = domain.trim();
    let host = trimmed.strip_prefix('.').unwrap_or(trimmed);
    matches!(
        host.to_ascii_lowercase().as_str(),
        "instagram.com" | "www.instagram.com"
    )
}

fn instagram_auth_headers(
    app: &AppHandle,
    fallback_cookie: Option<&str>,
) -> (Option<String>, Option<String>) {
    let mut pairs = Vec::new();
    if let Some(win) = app.get_webview_window(INSTAGRAM_WINDOW_LABEL) {
        #[cfg(target_os = "macos")]
        {
            // WKWebView cookies_for_url drops leading-dot .instagram.com cookies on macOS.
            if let Ok(cookies) = win.cookies() {
                for cookie in cookies {
                    if is_instagram_cookie_domain(cookie.domain().unwrap_or("")) {
                        pairs.push((cookie.name().to_string(), cookie.value().to_string()));
                    }
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            if let Ok(ig_url) = "https://www.instagram.com/".parse() {
                if let Ok(cookies) = win.cookies_for_url(ig_url) {
                    for cookie in cookies {
                        pairs.push((cookie.name().to_string(), cookie.value().to_string()));
                    }
                }
            }
        }
    }
    merge_cookie_fallback(pairs, fallback_cookie)
}

pub fn sanitize_path_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == '_');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        String::new()
    } else {
        trimmed.chars().take(80).collect()
    }
}

pub fn media_extension(media_type: &str) -> &'static str {
    if media_type.eq_ignore_ascii_case("video") {
        "mp4"
    } else if media_type.eq_ignore_ascii_case("audio")
        || media_type.eq_ignore_ascii_case("audio-m4a")
    {
        "m4a"
    } else if media_type.eq_ignore_ascii_case("mp3") || media_type.eq_ignore_ascii_case("audio-mp3")
    {
        "mp3"
    } else if media_type.eq_ignore_ascii_case("text") || media_type.eq_ignore_ascii_case("caption")
    {
        "txt"
    } else if media_type.eq_ignore_ascii_case("json") {
        "json"
    } else {
        "jpg"
    }
}

pub fn sanitize_header_value(raw: &str) -> String {
    raw.chars()
        .filter(|&c| c != '\r' && c != '\n' && c != '\0')
        .collect()
}

pub fn build_target_path(
    base_dir: PathBuf,
    media_type: &str,
    subfolder: Option<&str>,
    file_stem: Option<&str>,
    timestamp_ms: u128,
) -> PathBuf {
    let extension = media_extension(media_type);
    let mut dir = base_dir;
    if let Some(sub) = subfolder
        .map(sanitize_path_segment)
        .filter(|s| !s.is_empty())
    {
        dir = dir.join(sub);
    }
    let stem = file_stem
        .map(sanitize_path_segment)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("IG-Now-Instagram-{timestamp_ms}"));
    dir.join(format!("{stem}.{extension}"))
}

fn media_target_path(
    app: &AppHandle,
    media_type: &str,
    subfolder: Option<&str>,
    file_stem: Option<&str>,
) -> Result<PathBuf, String> {
    let download_dir = app
        .path()
        .download_dir()
        .map_err(|error| error.to_string())?
        .join("IG-Now");
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis();
    let target = build_target_path(download_dir, media_type, subfolder, file_stem, timestamp);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    Ok(target)
}

fn validate_video_file(path: &Path, allow_webm: bool) -> Result<(), String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut header = [0_u8; 64];
    let n = file.read(&mut header).unwrap_or(0);
    let slice = &header[..n];
    match media_detect::classify_media_bytes(slice) {
        media_detect::DetectedMediaKind::VideoMp4 => Ok(()),
        media_detect::DetectedMediaKind::VideoWebm if allow_webm => Ok(()),
        media_detect::DetectedMediaKind::Image(img) => Err(format!(
            "Instagram returned a {} image instead of a video stream.",
            img.ext.to_ascii_uppercase()
        )),
        media_detect::DetectedMediaKind::HtmlOrText => Err(
            "Instagram returned an HTML or JSON page instead of a video stream (expired link or login required)."
                .to_string(),
        ),
        _ => Err(
            "The downloaded video was only a media fragment, not a complete MP4.".to_string(),
        ),
    }
}

#[cfg(test)]
fn validate_mp4_file(path: &Path) -> Result<(), String> {
    validate_video_file(path, false)
}

fn curl_download_to_file(
    url: &str,
    referer: &str,
    ua: &str,
    cookie_header: Option<&str>,
    target_path: &Path,
) -> Result<(), String> {
    if !downloader::is_safe_http_url(url) {
        return Err("Instagram did not provide a downloadable HTTP(S) media URL.".to_string());
    }
    // Windows ships `curl.exe`; macOS/Linux use the system `curl`.
    let curl = if cfg!(windows) { "curl.exe" } else { "curl" };
    let mut cmd = Command::new(curl);
    downloader::apply_no_window(&mut cmd);
    let send_auth = downloader::is_instagram_app_host(url)
        && !downloader::build_curl_stdin_headers(cookie_header, None).is_empty();
    cmd.args(downloader::build_curl_transport_args(send_auth));
    cmd.args([
        "--retry",
        "2",
        "--connect-timeout",
        "20",
        "--max-time",
        "300",
        "--user-agent",
    ])
    .arg(ua)
    .arg("--referer")
    .arg(referer);
    cmd.args(["--header", "Accept: */*", "--output"])
        .arg(target_path)
        .arg(url);
    let output = downloader::run_curl_with_auth_stdin(&mut cmd, url, cookie_header, None)
        .map_err(|error| format!("Unable to start {curl}: {error}"))?;

    if !output.status.success() {
        let _ = fs::remove_file(target_path);
        return Err(format!("{curl} exited with status {}", output.status));
    }
    let metadata = fs::metadata(target_path).map_err(|error| error.to_string())?;
    if metadata.len() == 0 {
        let _ = fs::remove_file(target_path);
        return Err("The downloaded media file was empty.".to_string());
    }
    Ok(())
}

fn validate_or_remove_video_input(path: &Path, allow_webm: bool) -> Result<(), String> {
    if let Err(err) = validate_video_file(path, allow_webm) {
        let _ = fs::remove_file(path);
        return Err(err);
    }
    Ok(())
}

fn validate_or_remove_mp4(path: &Path) -> Result<(), String> {
    validate_or_remove_video_input(path, false)
}

fn validate_or_remove_image(path: &Path) -> Result<(), String> {
    let mut file = match fs::File::open(path) {
        Ok(f) => f,
        Err(err) => {
            let _ = fs::remove_file(path);
            return Err(err.to_string());
        }
    };
    let mut header = [0_u8; 64];
    let n = file.read(&mut header).unwrap_or(0);
    match media_detect::classify_media_bytes(&header[..n]) {
        media_detect::DetectedMediaKind::Image(_) => Ok(()),
        media_detect::DetectedMediaKind::VideoMp4 | media_detect::DetectedMediaKind::VideoWebm => {
            let _ = fs::remove_file(path);
            Err("Instagram returned a video stream instead of an image.".to_string())
        }
        _ => {
            let _ = fs::remove_file(path);
            Err("Instagram returned a non-image response (expired link or login page).".to_string())
        }
    }
}

pub fn collect_item_fallback_candidates(
    item: &downloader::MediaItemSpec,
    primary_url: &str,
) -> Vec<(String, Option<String>)> {
    item.formats
        .iter()
        .filter(|f| f.video_url != primary_url)
        .map(|f| (f.video_url.clone(), f.audio_url.clone()))
        .collect()
}

#[allow(clippy::too_many_arguments)]
pub fn fetch_media_with_fallbacks(
    primary_url: &str,
    fallback_candidates: &[(String, Option<String>)],
    media_type: &str,
    audio_url: Option<&str>,
    fallback_audio_url: Option<&str>,
    referer: &str,
    ua: &str,
    cookie_header: Option<&str>,
    target_path: &Path,
) -> Result<(PathBuf, Option<String>), String> {
    let primary = fetch_media_to_path(
        primary_url,
        media_type,
        audio_url,
        fallback_audio_url,
        referer,
        ua,
        cookie_header,
        target_path,
    );
    if let Ok((_, ref warn)) = primary {
        let dash_audio_failed = audio_url.is_some()
            && warn
                .as_deref()
                .is_some_and(|w| w.contains("DASH audio muxing failed"));
        if !dash_audio_failed || fallback_candidates.is_empty() {
            return primary;
        }
        for (alt_url, alt_audio) in fallback_candidates {
            let alt_target = downloader::unique_temp_media_path_near(target_path, "alt", "mp4");
            let alt_fb_audio = alt_audio.as_deref().or(fallback_audio_url);
            if let Ok((alt_path, None)) = fetch_media_to_path(
                alt_url,
                media_type,
                alt_audio.as_deref(),
                alt_fb_audio,
                referer,
                ua,
                cookie_header,
                &alt_target,
            ) {
                if downloader::replace_file_atomically(&alt_path, target_path).is_ok() {
                    return Ok((target_path.to_path_buf(), None));
                }
                let _ = fs::remove_file(&alt_path);
            } else {
                let _ = fs::remove_file(&alt_target);
            }
        }
        return primary;
    }
    for (alt_url, alt_audio) in fallback_candidates {
        let _ = fs::remove_file(target_path);
        let alt_fb_audio = alt_audio.as_deref().or(fallback_audio_url);
        if let Ok(outcome) = fetch_media_to_path(
            alt_url,
            media_type,
            alt_audio.as_deref(),
            alt_fb_audio,
            referer,
            ua,
            cookie_header,
            target_path,
        ) {
            return Ok(outcome);
        }
    }
    primary
}

pub fn carousel_slide_stem(base: &str, item_index: usize, item_count: usize) -> String {
    if item_count >= 10 {
        format!("{base}-slide-{:02}", item_index + 1)
    } else if item_count > 1 {
        format!("{base}-slide-{}", item_index + 1)
    } else {
        base.to_string()
    }
}

pub fn single_selection_file_stem(
    username: &str,
    taken_at: &str,
    shortcode: &str,
    item_index: usize,
    item_count: usize,
) -> String {
    let base = downloader::build_source_filename_stem(username, taken_at, shortcode);
    carousel_slide_stem(&base, item_index, item_count)
}

#[allow(clippy::too_many_arguments)]
pub fn fetch_media_to_path(
    url: &str,
    media_type: &str,
    audio_url: Option<&str>,
    fallback_audio_url: Option<&str>,
    referer: &str,
    ua: &str,
    cookie_header: Option<&str>,
    target_path: &Path,
) -> Result<(PathBuf, Option<String>), String> {
    let clean_audio = audio_url
        .map(str::trim)
        .filter(|s| downloader::is_safe_http_url(s));
    let clean_fallback = fallback_audio_url
        .map(str::trim)
        .filter(|s| downloader::is_safe_http_url(s));
    if media_type.eq_ignore_ascii_case("video") {
        let ffmpeg = downloader::find_ffmpeg_binary();
        if let Some(a_url) = clean_audio {
            if let Some(ref ff) = ffmpeg {
                let temp_v = downloader::unique_temp_media_path_near(target_path, "video", "bin");
                let temp_a = downloader::unique_temp_media_path("audio", "bin");
                let (video_res, audio_res) = std::thread::scope(|scope| {
                    let v_handle = scope
                        .spawn(|| curl_download_to_file(url, referer, ua, cookie_header, &temp_v));
                    let a_handle = scope.spawn(|| {
                        curl_download_to_file(a_url, referer, ua, cookie_header, &temp_a)
                    });
                    let v = v_handle
                        .join()
                        .unwrap_or_else(|_| Err("Video download thread panicked.".to_string()));
                    let a = a_handle
                        .join()
                        .unwrap_or_else(|_| Err("Audio download thread panicked.".to_string()));
                    (v, a)
                });
                if let Err(err) = video_res {
                    let _ = fs::remove_file(&temp_v);
                    let _ = fs::remove_file(&temp_a);
                    return Err(err);
                }
                if let Err(err) = validate_or_remove_video_input(&temp_v, true) {
                    let _ = fs::remove_file(&temp_a);
                    return Err(err);
                }
                let mut muxed_ok = if audio_res.is_ok() {
                    downloader::mux_video_audio_ffmpeg(ff, &temp_v, &temp_a, target_path).is_ok()
                        && validate_or_remove_mp4(target_path).is_ok()
                } else {
                    false
                };
                let _ = fs::remove_file(&temp_a);
                if !muxed_ok {
                    if let Some(fb_url) = clean_fallback.filter(|fb| *fb != a_url) {
                        let temp_fb = downloader::unique_temp_media_path("fallback-audio", "bin");
                        if curl_download_to_file(fb_url, referer, ua, cookie_header, &temp_fb)
                            .is_ok()
                        {
                            muxed_ok = downloader::mux_video_audio_ffmpeg(
                                ff,
                                &temp_v,
                                &temp_fb,
                                target_path,
                            )
                            .is_ok()
                                && validate_or_remove_mp4(target_path).is_ok();
                        }
                        let _ = fs::remove_file(&temp_fb);
                    }
                }
                if muxed_ok {
                    let _ = fs::remove_file(&temp_v);
                    return Ok((target_path.to_path_buf(), None));
                }
                let norm_res = downloader::normalize_video_mp4_with_streams_owned(
                    ff,
                    &temp_v,
                    None,
                    target_path,
                    None,
                );
                let _ = fs::remove_file(&temp_v);
                let warn = norm_res?;
                validate_or_remove_mp4(target_path)?;
                return Ok((
                    target_path.to_path_buf(),
                    warn.map(|_| {
                        "Saved .mp4 video stream only; DASH audio muxing failed.".to_string()
                    }),
                ));
            }
            curl_download_to_file(url, referer, ua, cookie_header, target_path)?;
            validate_or_remove_mp4(target_path)?;
            return Ok((
                target_path.to_path_buf(),
                Some(
                    "Saved .mp4 video stream only; install ffmpeg to combine DASH audio."
                        .to_string(),
                ),
            ));
        }

        if let Some(ref ff) = ffmpeg {
            let temp_v = downloader::unique_temp_media_path_near(target_path, "video", "bin");
            if let Err(err) = curl_download_to_file(url, referer, ua, cookie_header, &temp_v) {
                let _ = fs::remove_file(&temp_v);
                return Err(err);
            }
            validate_or_remove_video_input(&temp_v, true)?;
            let mut temp_fb: Option<std::path::PathBuf> = None;
            let preprobed = if let Some(fb_url) = clean_fallback {
                let streams = downloader::probe_media_streams(ff, &temp_v);
                if streams.audio_state == downloader::Mp4AudioState::Missing {
                    let candidate = downloader::unique_temp_media_path("fallback-audio", "bin");
                    if curl_download_to_file(fb_url, referer, ua, cookie_header, &candidate).is_ok()
                    {
                        temp_fb = Some(candidate);
                    } else {
                        let _ = fs::remove_file(&candidate);
                    }
                }
                Some(streams)
            } else {
                None
            };
            let ensure_res = downloader::normalize_video_mp4_with_streams_owned(
                ff,
                &temp_v,
                temp_fb.as_deref(),
                target_path,
                preprobed.as_ref(),
            );
            let _ = fs::remove_file(&temp_v);
            if let Some(ref p) = temp_fb {
                let _ = fs::remove_file(p);
            }
            let warn = ensure_res?;
            validate_or_remove_mp4(target_path)?;
            return Ok((target_path.to_path_buf(), warn));
        }

        curl_download_to_file(url, referer, ua, cookie_header, target_path)?;
        validate_or_remove_mp4(target_path)?;
        return Ok((target_path.to_path_buf(), None));
    }

    if media_type.eq_ignore_ascii_case("image") {
        let temp_img = downloader::unique_temp_media_path_near(target_path, "imgdl", "tmp");
        if let Err(err) = curl_download_to_file(url, referer, ua, cookie_header, &temp_img) {
            let _ = fs::remove_file(&temp_img);
            return Err(err);
        }
        validate_or_remove_image(&temp_img)?;
        let res = downloader::normalize_image_file_owned(
            downloader::find_ffmpeg_binary().as_deref(),
            &temp_img,
            target_path,
        );
        let _ = fs::remove_file(&temp_img);
        let final_path = res?;
        return Ok((final_path, None));
    }

    curl_download_to_file(url, referer, ua, cookie_header, target_path)?;
    Ok((target_path.to_path_buf(), None))
}

pub fn fetch_audio_only_to_path(
    video_url: &str,
    audio_url: Option<&str>,
    referer: &str,
    ua: &str,
    cookie_header: Option<&str>,
    target_path: &Path,
) -> Result<(), String> {
    let ffmpeg = downloader::find_ffmpeg_binary()
        .ok_or_else(|| "FFmpeg is required to extract Audio Only (.m4a) files.".to_string())?;
    let clean_audio = audio_url
        .map(str::trim)
        .filter(|s| downloader::is_safe_http_url(s));
    if let Some(a_url) = clean_audio {
        let temp_a = downloader::unique_temp_media_path("audio-src", "bin");
        if curl_download_to_file(a_url, referer, ua, cookie_header, &temp_a).is_ok() {
            let ext_res = downloader::extract_audio_aac_m4a_ffmpeg(&ffmpeg, &temp_a, target_path);
            let _ = fs::remove_file(&temp_a);
            if ext_res.is_ok() {
                validate_or_remove_mp4(target_path)?;
                return Ok(());
            }
        } else {
            let _ = fs::remove_file(&temp_a);
        }
    }

    let temp_v = downloader::unique_temp_media_path("audio-vid", "bin");
    curl_download_to_file(video_url, referer, ua, cookie_header, &temp_v)?;
    validate_or_remove_video_input(&temp_v, true)?;
    let streams = downloader::probe_media_streams(&ffmpeg, &temp_v);
    if streams.audio_state == downloader::Mp4AudioState::Missing {
        let _ = fs::remove_file(&temp_v);
        return Err("This Instagram video stream has no audio track to extract.".to_string());
    }
    let res = downloader::extract_audio_aac_m4a_ffmpeg_with_streams(
        &ffmpeg,
        &temp_v,
        target_path,
        Some(&streams),
    );
    let _ = fs::remove_file(&temp_v);
    res?;
    validate_or_remove_mp4(target_path)?;
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn download_media(
    app: AppHandle,
    url: String,
    media_type: String,
    referer: Option<String>,
    subfolder: Option<String>,
    file_stem: Option<String>,
    cookies: Option<String>,
    user_agent: Option<String>,
    audio_url: Option<String>,
) -> Result<String, String> {
    if !downloader::is_safe_http_url(&url) {
        return Err("Instagram did not provide a downloadable HTTP(S) media URL.".to_string());
    }

    let target_path = media_target_path(
        &app,
        &media_type,
        subfolder.as_deref(),
        file_stem.as_deref(),
    )?;
    let referer = referer
        .filter(|value| downloader::is_safe_http_url(value))
        .unwrap_or_else(|| "https://www.instagram.com/".to_string());
    let ua = user_agent
        .map(|s| sanitize_header_value(&s))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36".into());
    let (cookie_header, _) = instagram_auth_headers(&app, cookies.as_deref());

    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let (final_path, _) = fetch_media_to_path(
            &url,
            &media_type,
            audio_url.as_deref(),
            None,
            &referer,
            &ua,
            cookie_header.as_deref(),
            &target_path,
        )?;
        Ok(final_path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|error| error.to_string())?
}

struct ProbeCancelGuard<'a> {
    probe_state: &'a downloader::DownloaderProbeState,
    request_id: String,
}

impl Drop for ProbeCancelGuard<'_> {
    fn drop(&mut self) {
        self.probe_state.cancel_probe(&self.request_id);
    }
}

fn is_complete_inspected_post(
    post: &downloader::InspectedPost,
    requested_shortcode: Option<&str>,
) -> bool {
    if post.username.trim().is_empty() || post.shortcode.trim().is_empty() || post.items.is_empty()
    {
        return false;
    }
    if let Some(sc) = requested_shortcode.map(str::trim).filter(|s| !s.is_empty()) {
        if !post.shortcode.eq_ignore_ascii_case(sc) {
            return false;
        }
    }
    post.items.iter().all(|item| {
        !item.formats.is_empty()
            && item
                .formats
                .iter()
                .all(|fmt| !fmt.video_url.trim().is_empty())
    })
}

pub fn select_fallback_audio(
    formats: &[downloader::VideoFormat],
    chosen_audio: Option<&str>,
) -> Option<String> {
    formats
        .iter()
        .filter_map(|f| f.audio_url.as_deref())
        .find(|fb| !fb.is_empty() && chosen_audio != Some(*fb))
        .map(str::to_string)
}

async fn probe_post_via_instagram_window(
    app: &AppHandle,
    probe_state: &tauri::State<'_, downloader::DownloaderProbeState>,
    clean_input: &str,
    shortcode: Option<&str>,
    has_ffmpeg: bool,
) -> Option<downloader::InspectedPost> {
    let ig_win = app.get_webview_window(INSTAGRAM_WINDOW_LABEL)?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = PROBE_SEQ.fetch_add(1, Ordering::Relaxed);
    let request_id = format!("probe-{nanos}-{seq}");
    let (tx, rx) = tokio::sync::oneshot::channel();
    probe_state.register_probe(request_id.clone(), tx);
    let _guard = ProbeCancelGuard {
        probe_state,
        request_id: request_id.clone(),
    };

    let url_json = serde_json::to_string(clean_input).ok()?;
    let req_json = serde_json::to_string(&request_id).ok()?;
    let script = format!(
        "if (window.__ignowTools && window.__ignowTools.probePostForDownloader) window.__ignowTools.probePostForDownloader({req_json}, {url_json});"
    );
    if ig_win.eval(&script).is_err() {
        return None;
    }
    let waited = tokio::time::timeout(std::time::Duration::from_secs(9), rx).await;
    if let Ok(Ok(raw_payload)) = waited {
        return downloader::extract_post_from_json_text(&raw_payload, shortcode, has_ffmpeg)
            .or_else(|| downloader::extract_post_from_html(&raw_payload, shortcode, has_ffmpeg));
    }
    None
}

#[tauri::command]
async fn inspect_instagram_post(
    app: AppHandle,
    probe_state: tauri::State<'_, downloader::DownloaderProbeState>,
    url: String,
    seed_payload_json: Option<String>,
) -> Result<downloader::InspectedPost, String> {
    let clean_input = url.trim().to_string();
    if let Some(mut entry) = probe_state.take_prefetch_for(&clean_input) {
        let prefetched = entry.wait(std::time::Duration::from_secs(16)).await;
        if let Some(Ok(post)) = prefetched {
            let shortcode = downloader::shortcode_from_url(&clean_input);
            let missing_video = crate::media_detect::is_video_route_url(Some(&clean_input))
                && !post.items.iter().any(|i| i.kind == "video");
            if is_complete_inspected_post(&post, shortcode.as_deref()) && !missing_video {
                return Ok(post);
            }
            let fallback = inspect_instagram_post_core(&app, url, seed_payload_json).await;
            return Ok(match fallback {
                Ok(fresh) => downloader::pick_richer_inspected_post(fresh, post),
                Err(_) => post,
            });
        }
    }
    inspect_instagram_post_core(&app, url, seed_payload_json).await
}

async fn inspect_instagram_post_core(
    app: &AppHandle,
    url: String,
    seed_payload_json: Option<String>,
) -> Result<downloader::InspectedPost, String> {
    let probe_state = app.state::<downloader::DownloaderProbeState>();
    let clean_input = url.trim().to_string();
    let shortcode = downloader::shortcode_from_url(&clean_input);
    let has_ffmpeg = downloader::find_ffmpeg_binary().is_some();

    let seed_post = seed_payload_json
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .and_then(|seed| {
            let post =
                downloader::extract_post_from_json_text(seed, shortcode.as_deref(), has_ffmpeg)?;
            Some((seed, post))
        });

    if let Some((seed_raw, post)) = &seed_post {
        if downloader::is_complete_seed_post_for_url(
            seed_raw,
            post,
            shortcode.as_deref(),
            Some(&clean_input),
        ) {
            return Ok(post.clone());
        }
    }

    let seed_post = seed_post.map(|(_, post)| post);

    let (cookie_header, csrf_token) = instagram_auth_headers(app, None);
    let input_for_http = clean_input.clone();
    struct CancelOnDrop(Arc<AtomicBool>);
    impl Drop for CancelOnDrop {
        fn drop(&mut self) {
            self.0.store(true, Ordering::Release);
        }
    }
    let cancel_http = Arc::new(AtomicBool::new(false));
    let _cancel_guard = CancelOnDrop(Arc::clone(&cancel_http));
    let cancel_for_http = Arc::clone(&cancel_http);
    let mut http_handle = tokio::task::spawn_blocking(move || {
        downloader::inspect_via_http_cascade_cancellable(
            &input_for_http,
            cookie_header.as_deref(),
            csrf_token.as_deref(),
            &cancel_for_http,
        )
    });
    let probe_fut = probe_post_via_instagram_window(
        app,
        &probe_state,
        &clean_input,
        shortcode.as_deref(),
        has_ffmpeg,
    );
    tokio::pin!(probe_fut);

    tokio::select! {
        probe_res = &mut probe_fut => {
            if let Some(probed) = probe_res {
                let missing_video = crate::media_detect::is_video_route_url(Some(&clean_input))
                    && !probed.items.iter().any(|i| i.kind == "video");
                if is_complete_inspected_post(&probed, shortcode.as_deref()) && !missing_video {
                    cancel_http.store(true, Ordering::Release);
                    return Ok(match seed_post {
                        Some(seed) => downloader::pick_richer_inspected_post(probed, seed),
                        None => probed,
                    });
                }
                let http_res = http_handle.await.map_err(|e| e.to_string())?;
                if let Ok(post) = http_res {
                    let best = match seed_post {
                        Some(seed) => downloader::pick_richer_inspected_post(post, seed),
                        None => post,
                    };
                    return Ok(downloader::pick_richer_inspected_post(best, probed));
                }
                return Ok(match seed_post {
                    Some(seed) => downloader::pick_richer_inspected_post(probed, seed),
                    None => probed,
                });
            }
            let http_res = http_handle.await.map_err(|e| e.to_string())?;
            if let Ok(post) = http_res {
                return Ok(match seed_post {
                    Some(seed) => downloader::pick_richer_inspected_post(post, seed),
                    None => post,
                });
            }
            if let Some(post) = seed_post {
                return Ok(post);
            }
            http_res
        }
        http_joined = &mut http_handle => {
            let http_res = http_joined.map_err(|e| e.to_string())?;
            if let Ok(post) = http_res {
                let mut best = match seed_post {
                    Some(seed) => downloader::pick_richer_inspected_post(post, seed),
                    None => post,
                };
                let missing_video = crate::media_detect::is_video_route_url(Some(&clean_input))
                    && !best.items.iter().any(|i| i.kind == "video");
                if !is_complete_inspected_post(&best, shortcode.as_deref())
                    || missing_video
                    || best.caption.trim().is_empty()
                {
                    if let Some(probed) = probe_fut.await {
                        best = downloader::pick_richer_inspected_post(best, probed);
                    }
                }
                return Ok(best);
            }
            if let Some(post) = seed_post {
                return Ok(post);
            }
            if let Some(post) = probe_fut.await {
                return Ok(post);
            }
            http_res
        }
    }
}

pub fn save_caption_file_core(
    base_dir: &Path,
    post: downloader::InspectedPost,
    custom_caption: Option<String>,
    subfolder: Option<&str>,
    file_stem: Option<&str>,
) -> Result<String, String> {
    let mut final_post = post;
    if let Some(cap) = custom_caption {
        final_post.caption = cap;
    }
    let stem = file_stem
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            downloader::build_source_filename_stem(
                &final_post.username,
                &final_post.taken_at,
                &final_post.shortcode,
            )
        });
    let doc = downloader::format_caption_document(&final_post);
    save_media_bytes_core(base_dir, doc.into_bytes(), "text", subfolder, Some(&stem))
}

#[tauri::command]
async fn save_caption_file(
    app: AppHandle,
    post: downloader::InspectedPost,
    custom_caption: Option<String>,
    subfolder: Option<String>,
    file_stem: Option<String>,
) -> Result<String, String> {
    let base_dir = app
        .path()
        .download_dir()
        .map_err(|error| error.to_string())?
        .join("IG-Now");
    tokio::task::spawn_blocking(move || {
        save_caption_file_core(
            &base_dir,
            post,
            custom_caption,
            subfolder.as_deref(),
            file_stem.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn finalize_bundle_outcome(
    mut indexed_results: Vec<(usize, Result<(PathBuf, Option<String>), String>)>,
    caption_path: Option<String>,
    metadata_path: Option<String>,
    subfolder: String,
) -> Result<downloader::DownloadOutcome, String> {
    indexed_results.sort_by_key(|(idx, _)| *idx);
    let mut saved_paths = Vec::new();
    let mut first_warning = None;
    let mut failed_slides = Vec::new();
    for (idx, res) in indexed_results {
        match res {
            Ok((final_path, warn_opt)) => {
                saved_paths.push(final_path.to_string_lossy().into_owned());
                if first_warning.is_none() {
                    first_warning = warn_opt;
                }
            }
            Err(err) => {
                failed_slides.push(idx + 1);
                if first_warning.is_none() {
                    first_warning = Some(err);
                }
            }
        }
    }
    if !failed_slides.is_empty() {
        let slide_list: String = failed_slides
            .iter()
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(", ");
        let detail = first_warning.take().unwrap_or_default();
        first_warning = Some(if detail.is_empty() {
            format!("Slides [{slide_list}] could not be downloaded.")
        } else {
            format!("Slides [{slide_list}] failed ({detail}).")
        });
    }

    if saved_paths.is_empty() {
        return Err(first_warning.unwrap_or_else(|| "Post download failed.".to_string()));
    }

    Ok(downloader::DownloadOutcome {
        saved_paths,
        caption_path,
        metadata_path,
        subfolder: Some(subfolder),
        warning: first_warning,
    })
}

fn target_path_in_base_dir(
    base_dir: &Path,
    media_type: &str,
    subfolder: Option<&str>,
    file_stem: Option<&str>,
) -> Result<PathBuf, String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis();
    let target = build_target_path(
        base_dir.to_path_buf(),
        media_type,
        subfolder,
        file_stem,
        timestamp,
    );
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    Ok(target)
}

#[allow(clippy::too_many_arguments)]
pub async fn download_post_selection_core<F>(
    base_dir: PathBuf,
    post: downloader::InspectedPost,
    item_index: usize,
    format_id: Option<String>,
    mode: String,
    custom_caption: Option<String>,
    cookie_header: Option<String>,
    user_agent: &str,
    mut on_progress: F,
) -> Result<downloader::DownloadOutcome, String>
where
    F: FnMut(usize, usize),
{
    let mut final_post = post;
    if let Some(cap) = custom_caption {
        final_post.caption = cap;
    }
    if mode.eq_ignore_ascii_case("caption") {
        let cap_path = tokio::task::spawn_blocking(move || {
            save_caption_file_core(&base_dir, final_post, None, None, None)
        })
        .await
        .map_err(|e| e.to_string())??;
        return Ok(downloader::DownloadOutcome {
            saved_paths: Vec::new(),
            caption_path: Some(cap_path),
            metadata_path: None,
            subfolder: None,
            warning: None,
        });
    }

    if final_post.items.is_empty() {
        return Err("No downloadable video or image items found for this post.".to_string());
    }

    let referer = if downloader::is_safe_http_url(&final_post.post_url) {
        final_post.post_url.clone()
    } else {
        "https://www.instagram.com/".to_string()
    };
    let ua = sanitize_header_value(user_agent);
    let ua = if ua.is_empty() {
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36".to_string()
    } else {
        ua
    };

    if mode.eq_ignore_ascii_case("audio") {
        let resolved_idx = if item_index < final_post.items.len() {
            item_index
        } else {
            0
        };
        let item = final_post
            .items
            .get(resolved_idx)
            .ok_or_else(|| "Selected media item not found.".to_string())?;
        if !item.kind.eq_ignore_ascii_case("video") {
            return Err("Audio Only (.m4a) is only available for video or Reel items.".to_string());
        }
        let chosen = format_id
            .as_deref()
            .and_then(|id| item.formats.iter().find(|f| f.id == id))
            .or_else(|| item.formats.first())
            .ok_or_else(|| "No downloadable audio source found for this video.".to_string())?;
        let audio_candidate = chosen
            .audio_url
            .clone()
            .or_else(|| item.formats.iter().find_map(|f| f.audio_url.clone()));
        let video_url = chosen.video_url.clone();
        let stem = single_selection_file_stem(
            &final_post.username,
            &final_post.taken_at,
            &final_post.shortcode,
            resolved_idx,
            final_post.items.len(),
        );
        let target_path = target_path_in_base_dir(&base_dir, "audio", None, Some(&stem))?;
        let target_str = target_path.to_string_lossy().into_owned();
        tokio::task::spawn_blocking(move || {
            fetch_audio_only_to_path(
                &video_url,
                audio_candidate.as_deref(),
                &referer,
                &ua,
                cookie_header.as_deref(),
                &target_path,
            )
        })
        .await
        .map_err(|e| e.to_string())??;

        return Ok(downloader::DownloadOutcome {
            saved_paths: vec![target_str],
            caption_path: None,
            metadata_path: None,
            subfolder: None,
            warning: None,
        });
    }

    if mode.eq_ignore_ascii_case("single") {
        let resolved_idx = if item_index < final_post.items.len() {
            item_index
        } else {
            0
        };
        let item = final_post
            .items
            .get(resolved_idx)
            .ok_or_else(|| "Selected media item not found.".to_string())?;
        let chosen = format_id
            .as_deref()
            .and_then(|id| item.formats.iter().find(|f| f.id == id))
            .or_else(|| item.formats.first())
            .ok_or_else(|| "No downloadable format available for this item.".to_string())?;

        let stem = single_selection_file_stem(
            &final_post.username,
            &final_post.taken_at,
            &final_post.shortcode,
            resolved_idx,
            final_post.items.len(),
        );
        let target_path = target_path_in_base_dir(&base_dir, &item.kind, None, Some(&stem))?;
        let video_url = chosen.video_url.clone();
        let audio_url = chosen.audio_url.clone();
        let fallback_audio = select_fallback_audio(&item.formats, audio_url.as_deref());
        let fallback_candidates = collect_item_fallback_candidates(item, &video_url);
        let kind = item.kind.clone();
        let (final_path, warning) = tokio::task::spawn_blocking(move || {
            fetch_media_with_fallbacks(
                &video_url,
                &fallback_candidates,
                &kind,
                audio_url.as_deref(),
                fallback_audio.as_deref(),
                &referer,
                &ua,
                cookie_header.as_deref(),
                &target_path,
            )
        })
        .await
        .map_err(|e| e.to_string())??;

        return Ok(downloader::DownloadOutcome {
            saved_paths: vec![final_path.to_string_lossy().into_owned()],
            caption_path: None,
            metadata_path: None,
            subfolder: None,
            warning,
        });
    }

    let post_stem = downloader::build_source_filename_stem(
        &final_post.username,
        &final_post.taken_at,
        &final_post.shortcode,
    );
    let subfolder = post_stem.clone();

    let item_count = final_post.items.len();
    let work_items: Vec<(usize, &downloader::MediaItemSpec, &downloader::VideoFormat)> = final_post
        .items
        .iter()
        .enumerate()
        .filter_map(|(idx, item)| {
            let chosen = if idx == item_index {
                format_id
                    .as_deref()
                    .and_then(|id| item.formats.iter().find(|f| f.id == id))
                    .or_else(|| item.formats.first())
            } else {
                item.formats.first()
            }?;
            Some((idx, item, chosen))
        })
        .collect();
    if work_items.is_empty() {
        return Err("No downloadable video or image items found for this post.".to_string());
    }
    let total_work = work_items.len();
    let mut indexed_results: Vec<(usize, Result<(PathBuf, Option<String>), String>)> =
        Vec::with_capacity(total_work);
    let mut join_set = tokio::task::JoinSet::new();

    for (idx, item, fmt) in work_items {
        let stem = carousel_slide_stem(&post_stem, idx, item_count);
        let target_path =
            target_path_in_base_dir(&base_dir, &item.kind, Some(&subfolder), Some(&stem))?;
        let v_url = fmt.video_url.clone();
        let a_url = fmt.audio_url.clone();
        let fb_audio = select_fallback_audio(&item.formats, a_url.as_deref());
        let fallback_candidates = collect_item_fallback_candidates(item, &v_url);
        let kind = item.kind.clone();
        let ref_clone = referer.clone();
        let ua_clone = ua.clone();
        let cookie_clone = cookie_header.clone();

        while join_set.len() >= 6 {
            if let Some(joined) = join_set.join_next().await {
                indexed_results.push(joined.map_err(|e| e.to_string())?);
                on_progress(indexed_results.len(), total_work);
            }
        }

        join_set.spawn_blocking(move || {
            let res = fetch_media_with_fallbacks(
                &v_url,
                &fallback_candidates,
                &kind,
                a_url.as_deref(),
                fb_audio.as_deref(),
                &ref_clone,
                &ua_clone,
                cookie_clone.as_deref(),
                &target_path,
            );
            (idx, res)
        });
    }

    while let Some(joined) = join_set.join_next().await {
        indexed_results.push(joined.map_err(|e| e.to_string())?);
        on_progress(indexed_results.len(), total_work);
    }

    let any_media_saved = indexed_results.iter().any(|(_, res)| res.is_ok());
    let (caption_path, metadata_path) = if any_media_saved {
        let sub_cap = subfolder.clone();
        let base_cap = base_dir.clone();
        let post_cap = final_post.clone();
        let cap = tokio::task::spawn_blocking(move || {
            save_caption_file_core(&base_cap, post_cap, None, Some(&sub_cap), Some("caption"))
        })
        .await
        .ok()
        .and_then(|r| r.ok());
        let meta = match downloader::build_metadata_json(&final_post) {
            Ok(meta_json) => {
                let sub_meta = subfolder.clone();
                tokio::task::spawn_blocking(move || {
                    save_media_bytes_core(
                        &base_dir,
                        meta_json.into_bytes(),
                        "json",
                        Some(&sub_meta),
                        Some("metadata"),
                    )
                })
                .await
                .ok()
                .and_then(|r| r.ok())
            }
            Err(_) => None,
        };
        (cap, meta)
    } else {
        (None, None)
    };

    finalize_bundle_outcome(indexed_results, caption_path, metadata_path, subfolder)
}

#[tauri::command]
async fn download_post_selection(
    app: AppHandle,
    post: downloader::InspectedPost,
    item_index: usize,
    format_id: Option<String>,
    mode: String,
    custom_caption: Option<String>,
) -> Result<downloader::DownloadOutcome, String> {
    let base_dir = app
        .path()
        .download_dir()
        .map_err(|error| error.to_string())?
        .join("IG-Now");
    let (cookie_header, _) = instagram_auth_headers(&app, None);
    let ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
    let app_progress = app.clone();
    download_post_selection_core(
        base_dir,
        post,
        item_index,
        format_id,
        mode,
        custom_caption,
        cookie_header,
        ua,
        move |completed, total| {
            if let Some(dl_win) = app_progress.get_webview_window(DOWNLOADER_WINDOW_LABEL) {
                let _ = dl_win.emit(
                    "downloader-progress",
                    serde_json::json!({ "completed": completed, "total": total }),
                );
            }
        },
    )
    .await
}

pub fn save_media_bytes_core(
    base_dir: &Path,
    data: Vec<u8>,
    media_type: &str,
    subfolder: Option<&str>,
    file_stem: Option<&str>,
) -> Result<String, String> {
    if data.is_empty() {
        return Err("Instagram returned an empty media response.".to_string());
    }
    let target_path = target_path_in_base_dir(base_dir, media_type, subfolder, file_stem)?;
    if media_type.eq_ignore_ascii_case("video") {
        let ffmpeg = downloader::find_ffmpeg_binary();
        if !downloader::is_valid_download_video_header(&data, ffmpeg.is_some()) {
            return Err(
                "The downloaded video was only a media fragment, not a complete MP4.".to_string(),
            );
        }
        let temp_path = downloader::unique_temp_media_path_near(&target_path, "vbytes", "bin");
        if let Err(err) = fs::write(&temp_path, data) {
            let _ = fs::remove_file(&temp_path);
            return Err(err.to_string());
        }
        let res = if let Some(ref ff) = ffmpeg {
            downloader::normalize_video_mp4_with_streams_owned(
                ff,
                &temp_path,
                None,
                &target_path,
                None,
            )
            .map(|_| ())
        } else {
            downloader::replace_file_atomically(&temp_path, &target_path)
        };
        let _ = fs::remove_file(&temp_path);
        res?;
        validate_or_remove_mp4(&target_path)?;
        return Ok(target_path.to_string_lossy().into_owned());
    }
    if media_type.eq_ignore_ascii_case("image") {
        if !downloader::is_valid_image_header(&data) {
            return Err(
                "Instagram returned a non-image response (expired link or login page).".to_string(),
            );
        }
        let temp_path = downloader::unique_temp_media_path_near(&target_path, "ibytes", "tmp");
        if let Err(err) = fs::write(&temp_path, data) {
            let _ = fs::remove_file(&temp_path);
            return Err(err.to_string());
        }
        let res = downloader::normalize_image_file_owned(
            downloader::find_ffmpeg_binary().as_deref(),
            &temp_path,
            &target_path,
        );
        let _ = fs::remove_file(&temp_path);
        let final_path = res?;
        return Ok(final_path.to_string_lossy().into_owned());
    }
    let temp_path = downloader::unique_temp_media_path_near(&target_path, "bytes", "tmp");
    if let Err(err) = fs::write(&temp_path, data) {
        let _ = fs::remove_file(&temp_path);
        return Err(err.to_string());
    }
    let res = downloader::replace_file_atomically(&temp_path, &target_path);
    let _ = fs::remove_file(&temp_path);
    res?;
    let metadata = fs::metadata(&target_path).map_err(|error| error.to_string())?;
    if metadata.len() == 0 {
        let _ = fs::remove_file(&target_path);
        return Err("The saved media file was empty.".to_string());
    }
    Ok(target_path.to_string_lossy().into_owned())
}

#[tauri::command]
async fn save_media_bytes(
    app: AppHandle,
    data: Vec<u8>,
    media_type: String,
    subfolder: Option<String>,
    file_stem: Option<String>,
) -> Result<String, String> {
    let base_dir = app
        .path()
        .download_dir()
        .map_err(|error| error.to_string())?
        .join("IG-Now");
    tokio::task::spawn_blocking(move || {
        save_media_bytes_core(
            &base_dir,
            data,
            &media_type,
            subfolder.as_deref(),
            file_stem.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn spawn_startup_auto_update_check(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(6));
        loop {
            let Some(settings_state) = app.try_state::<settings::SettingsState>() else {
                break;
            };
            let current = settings_state.get();
            if !current.auto_check_updates {
                std::thread::sleep(std::time::Duration::from_secs(86_400));
                continue;
            }
            let now_sec = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let elapsed = now_sec.saturating_sub(current.last_update_check_at);
            if elapsed >= 86_400 {
                if let Ok(res) = updater::check_for_updates(env!("CARGO_PKG_VERSION")) {
                    if let Some(verified) = app.try_state::<updater::VerifiedUpdateState>() {
                        verified.set(res.clone());
                    }
                    if let Ok(dir) = app.path().app_data_dir() {
                        let _ = settings_state.update_with(
                            settings::SettingsPatch {
                                last_update_check_at: Some(now_sec),
                                ..Default::default()
                            },
                            |candidate| settings::save_settings(&dir, candidate),
                        );
                    }
                    if res.has_update {
                        if let Some(win) = app.get_webview_window(INSTAGRAM_WINDOW_LABEL) {
                            let msg = format!(
                                "IG-Now v{} is available. Open Settings to update.",
                                res.latest_version
                            );
                            if let Ok(msg_json) = serde_json::to_string(&msg) {
                                let _ = win.eval(&format!(
                                    "if (window.showToast) window.showToast({msg_json});"
                                ));
                            }
                        }
                    }
                }
                std::thread::sleep(std::time::Duration::from_secs(86_400));
            } else {
                std::thread::sleep(std::time::Duration::from_secs((86_400 - elapsed).max(60)));
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(notifications::MessageNotifications::default())
        .manage(audio::AudioEngine::new())
        .manage(downloader::DownloaderProbeState::default())
        .manage(settings::SettingsState::default())
        .manage(updater::VerifiedUpdateState::default())
        .manage(zoom::ZoomState::default())
        .plugin(tauri_plugin_shell::init())
        // Launch-on-startup support; the app reads the `--minimized` argument
        // itself and starts hidden to the tray (autostart never pops a window).
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .invoke_handler(tauri::generate_handler![
            notifications::report_dm_unread,
            open_external_url,
            open_downloads_folder,
            download_media,
            save_media_bytes,
            open_downloader_window,
            take_pending_downloader_context,
            inspect_instagram_post,
            submit_downloader_probe,
            download_post_selection,
            save_caption_file,
            adjust_zoom,
            update_settings,
            window_control,
            get_settings,
            check_for_updates,
            download_update,
            restart_app,
            quit_app,
            get_audio_status
        ])
        .setup(|app| {
            let startup_deep_link =
                deep_link::extract_deep_link_from_args(std::env::args().skip(1));
            let lock_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("ig-now"));
            let handoff_handle = app.handle().clone();
            match single_instance::SingleInstance::try_acquire(
                &lock_dir,
                startup_deep_link.as_deref(),
                move |incoming_url| {
                    let validated_url = match incoming_url {
                        Some(raw) => match deep_link::parse_instagram_deep_link(&raw) {
                            Some(canonical) => Some(canonical),
                            None => return,
                        },
                        None => None,
                    };
                    let handle = handoff_handle.clone();
                    let _ = handoff_handle.run_on_main_thread(move || {
                        if let Some(url) = validated_url {
                            let _ = open_instagram_deep_link(&handle, &url);
                        } else if let Some(window) =
                            handle.get_webview_window(INSTAGRAM_WINDOW_LABEL)
                        {
                            memory::set_webview_low_memory_mode(&window, false);
                            sync_audio_state(&handle, false);
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                            let _ = window.eval(
                                "if (window.__resumeIfNeeded) window.__resumeIfNeeded();",
                            );
                        } else if let Err(error) = launch_instagram_internal(&handle, false) {
                            eprintln!("[IG-Now] Failed to launch Instagram on handoff: {error}");
                        }
                    });
                },
            ) {
                single_instance::AcquireOutcome::Primary(guard) => {
                    app.manage(guard);
                }
                single_instance::AcquireOutcome::HandedOff => {
                    app.handle().exit(0);
                    return Ok(());
                }
                single_instance::AcquireOutcome::Failed(err) => {
                    eprintln!("[IG-Now] Single-instance lock unavailable ({err}); continuing");
                }
            }

            #[cfg(windows)]
            deep_link::register_windows_url_protocol();

            if let Err(error) = tray::setup_tray(app.handle()) {
                eprintln!("[IG-Now] Tray setup failed: {error}");
            }

            // Launch hidden to tray when started by the OS autostart feature,
            // unless explicitly invoked with a deep-link URL.
            let start_minimized = startup_deep_link.is_none()
                && std::env::args().any(|arg| arg == "--minimized");

            if let Err(error) = launch_instagram_with_url(
                app.handle(),
                start_minimized,
                startup_deep_link.as_deref(),
            ) {
                eprintln!("[IG-Now] Failed to launch Instagram: {error}");
            }

            spawn_startup_auto_update_check(app.handle().clone());

            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if window.label() == INSTAGRAM_WINDOW_LABEL {
                    if should_close_to_tray(window.app_handle()) {
                        // Minimal, deterministic close-to-tray: prevent the close
                        // FIRST, pause via a plain eval, silence WebView via AudioEngine, then hide.
                        api.prevent_close();
                        if let Some(win) = window.get_webview_window(INSTAGRAM_WINDOW_LABEL) {
                            let _ =
                                win.eval("if (window.__onWindowHidden) window.__onWindowHidden();");
                            sync_audio_state(win.app_handle(), true);
                            memory::set_webview_low_memory_mode(&win, true);
                            let _ = win.hide();
                        }
                    } else {
                        api.prevent_close();
                        quit_application_cleanly(window.app_handle());
                    }
                }
            }
            // Fast path: tao emits Resized(0x0) the moment the window minimizes,
            // while the watchdog polls at 800 ms. Pause immediately here too.
            tauri::WindowEvent::Resized(_) => {
                if window.label() == INSTAGRAM_WINDOW_LABEL
                    && window.is_minimized().unwrap_or(false)
                {
                    if let Some(win) = window.get_webview_window(INSTAGRAM_WINDOW_LABEL) {
                        pause_media_for_hidden(&win);
                    }
                }
            }
            tauri::WindowEvent::Focused(true) => {
                if window.label() == INSTAGRAM_WINDOW_LABEL
                    && window.is_visible().unwrap_or(false)
                    && !window.is_minimized().unwrap_or(false)
                {
                    sync_audio_state(window.app_handle(), false);
                    if let Some(win) = window.get_webview_window(INSTAGRAM_WINDOW_LABEL) {
                        memory::set_webview_low_memory_mode(&win, false);
                        #[cfg(target_os = "linux")]
                        let _ = win.eval(
                            "if (window.__resumeIfNeeded) window.__resumeIfNeeded(); if (window.__ignowEnsureForegroundAudio) window.__ignowEnsureForegroundAudio();",
                        );
                        #[cfg(not(target_os = "linux"))]
                        let _ = win.eval(
                            "if (window.__ignowEnsureForegroundAudio) window.__ignowEnsureForegroundAudio();",
                        );
                    }
                }
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building IG-Now")
        .run(|app_handle, event| {
            // Installers and signing out close the app without asking it to quit.
            // Does nothing when `prepare_to_leave` already ran.
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(engine) = app_handle.try_state::<std::sync::Arc<audio::AudioEngine>>() {
                    engine.shutdown();
                }
            }
            #[cfg(target_os = "macos")]
            match event {
                tauri::RunEvent::Reopen {
                    has_visible_windows: false,
                    ..
                } => {
                    if let Some(window) = app_handle.get_webview_window(INSTAGRAM_WINDOW_LABEL) {
                        memory::set_webview_low_memory_mode(&window, false);
                        sync_audio_state(app_handle, false);
                        let _ = window.unminimize();
                        let _ = window.show();
                        let _ = window.set_focus();
                        let _ = window.eval("if (window.__resumeIfNeeded) window.__resumeIfNeeded();");
                    } else if let Err(error) = launch_instagram_internal(app_handle, false) {
                        eprintln!("[IG-Now] Failed to reopen Instagram window: {error}");
                    }
                }
                tauri::RunEvent::Opened { urls } => {
                    for url in urls {
                        if open_instagram_deep_link(app_handle, url.as_str()) {
                            break;
                        }
                    }
                }
                _ => {}
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app_handle, event);
        });
}

#[cfg(test)]
mod download_tests {
    use super::{build_target_path, media_extension, sanitize_path_segment, validate_mp4_file};
    use std::{fs, path::PathBuf};

    #[test]
    fn sanitizes_unsafe_path_segments() {
        assert_eq!(sanitize_path_segment("../../etc/passwd"), "etc_passwd");
        assert_eq!(sanitize_path_segment(".."), "");
        assert_eq!(
            sanitize_path_segment("IG-Now-Post-user.1_abc"),
            "IG-Now-Post-user.1_abc"
        );
        assert_eq!(sanitize_path_segment("a".repeat(120).as_str()).len(), 80);
    }

    #[test]
    fn resolves_extensions_and_subfolders() {
        assert_eq!(media_extension("video"), "mp4");
        assert_eq!(media_extension("audio"), "m4a");
        assert_eq!(media_extension("audio-m4a"), "m4a");
        assert_eq!(media_extension("mp3"), "mp3");
        assert_eq!(media_extension("text"), "txt");
        assert_eq!(media_extension("caption"), "txt");
        assert_eq!(media_extension("json"), "json");
        assert_eq!(media_extension("image"), "jpg");

        let base = PathBuf::from("IG-Now");
        assert_eq!(
            build_target_path(
                base.clone(),
                "video",
                Some("IG-Now-Post-user-123"),
                Some("01-video"),
                42
            ),
            base.join("IG-Now-Post-user-123").join("01-video.mp4")
        );
        assert_eq!(
            build_target_path(base.clone(), "text", Some("../post"), Some("caption"), 42),
            base.join("post").join("caption.txt")
        );
        assert_eq!(
            build_target_path(base.clone(), "image", None, None, 99),
            base.join("IG-Now-Instagram-99.jpg")
        );
    }

    #[test]
    fn validates_mp4_ftyp_header() {
        let mut dir = std::env::temp_dir();
        let unique = format!("ignow-mp4-test-{}.mp4", std::process::id());
        dir.push(unique);

        fs::write(&dir, b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00").unwrap();
        assert!(validate_mp4_file(&dir).is_ok());

        fs::write(&dir, b"\x00\x00\x00\x08moof\x00\x00\x00\x00").unwrap();
        assert!(validate_mp4_file(&dir).is_err());

        let _ = fs::remove_file(&dir);
    }

    #[test]
    fn merges_webview_cookies_or_uses_sanitized_fallback() {
        let (header, csrf) = super::merge_cookie_fallback(
            vec![("sessionid".to_string(), "sess1".to_string())],
            Some("ignored=1"),
        );
        assert_eq!(header.as_deref(), Some("sessionid=sess1"));
        assert!(csrf.is_none());

        let (fb_header, _) = super::merge_cookie_fallback(Vec::new(), Some("ds_user=9\r\n"));
        assert_eq!(fb_header.as_deref(), Some("ds_user=9"));
    }

    #[test]
    fn single_selection_disambiguates_carousel_slides() {
        let s1 =
            super::single_selection_file_stem("alice", "2024-11-15T12:00:00Z", "C9xPost", 0, 2);
        let s2 =
            super::single_selection_file_stem("alice", "2024-11-15T12:00:00Z", "C9xPost", 1, 2);
        assert_ne!(s1, s2);
        assert!(s2.ends_with("-slide-2"));

        let ten_first =
            super::single_selection_file_stem("alice", "2024-11-15T12:00:00Z", "C9xPost", 0, 10);
        let ten_last =
            super::single_selection_file_stem("alice", "2024-11-15T12:00:00Z", "C9xPost", 9, 10);
        assert!(ten_first.ends_with("-slide-01"));
        assert!(ten_last.ends_with("-slide-10"));

        let single =
            super::single_selection_file_stem("alice", "2024-11-15T12:00:00Z", "C9xPost", 0, 1);
        let parts: Vec<&str> = single.split('-').collect();
        assert_eq!(parts.len(), 3, "expected username-date-hash, got {single}");
        assert_eq!(parts[0], "alice");
        assert_eq!(parts[1], "20241115");
        assert_eq!(parts[2].len(), 8);
        assert!(parts[2].chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn validate_or_remove_mp4_cleans_invalid_file() {
        let mut p = std::env::temp_dir();
        p.push(format!("ignow-invalid-cleanup-{}.mp4", std::process::id()));
        fs::write(&p, b"\x00\x00\x00\x08moof\x00\x00\x00\x00").unwrap();
        assert!(super::validate_or_remove_mp4(&p).is_err());
        assert!(!p.exists(), "invalid MP4 target must be deleted");
    }

    #[test]
    fn cookie_header_only_sent_to_instagram_app_hosts() {
        assert!(crate::downloader::is_instagram_app_host(
            "https://www.instagram.com/p/ABC/"
        ));
        assert!(crate::downloader::is_instagram_app_host(
            "https://instagram.com/reels/XYZ/"
        ));
        assert!(!crate::downloader::is_instagram_app_host(
            "https://scontent.cdninstagram.com/v/t50.mp4"
        ));
        assert!(!crate::downloader::is_instagram_app_host(
            "https://video.xx.fbcdn.net/v/video.mp4"
        ));
        assert!(!crate::downloader::is_instagram_app_host(
            "https://evilinstagram.com/track"
        ));
    }

    #[test]
    fn validates_image_headers_and_removes_html_error_responses() {
        assert!(crate::downloader::is_valid_image_header(
            b"\xFF\xD8\xFF\xE0\x00\x10JFIF\x00\x01"
        ));
        assert!(crate::downloader::is_valid_image_header(
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0d"
        ));
        assert!(crate::downloader::is_valid_image_header(
            b"RIFF\x24\x00\x00\x00WEBP"
        ));
        assert!(crate::downloader::is_valid_image_header(
            b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00"
        ));
        assert!(!crate::downloader::is_valid_image_header(
            b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00"
        ));
        assert!(!crate::downloader::is_valid_image_header(
            b"<!DOCTYPE html><html>"
        ));

        let mut p = std::env::temp_dir();
        p.push(format!("ignow-invalid-img-{}.jpg", std::process::id()));
        fs::write(&p, b"<!DOCTYPE html><html>Login required</html>").unwrap();
        assert!(super::validate_or_remove_image(&p).is_err());
        assert!(!p.exists(), "non-image HTML response must be deleted");
    }

    #[test]
    fn default_window_1588x1025_centers_and_clamps_to_work_area() {
        assert_eq!(super::DEFAULT_WINDOW_WIDTH, 1588.0);
        assert_eq!(super::DEFAULT_WINDOW_HEIGHT, 1025.0);

        // 2560x1440 monitor (1392px work height after 48px taskbar) at 100% scale:
        let qhd = super::compute_centered_work_area_frame(
            0,
            0,
            2560,
            1392,
            16,
            39,
            1.0,
            super::DEFAULT_WINDOW_WIDTH,
            super::DEFAULT_WINDOW_HEIGHT,
            super::MIN_WINDOW_WIDTH,
            super::MIN_WINDOW_HEIGHT,
        );
        assert_eq!(qhd.target_width, 1588.0);
        assert_eq!(qhd.target_height, 1025.0);
        assert_eq!(qhd.outer_x, 478); // (2560 - (1588 + 16)) / 2
        assert_eq!(qhd.outer_y, 164); // (1392 - (1025 + 39)) / 2

        // 1920x1080 monitor (1032px work height) clamps height cleanly instead of clipping under taskbar:
        let fhd = super::compute_centered_work_area_frame(
            1920,
            0,
            1920,
            1032,
            16,
            39,
            1.0,
            super::DEFAULT_WINDOW_WIDTH,
            super::DEFAULT_WINDOW_HEIGHT,
            super::MIN_WINDOW_WIDTH,
            super::MIN_WINDOW_HEIGHT,
        );
        assert_eq!(fhd.target_width, 1588.0);
        assert_eq!(fhd.target_height, 993.0);
        assert_eq!(fhd.outer_x, 1920 + 158);
        assert_eq!(fhd.outer_y, 0);

        assert_eq!(super::DOWNLOADER_WINDOW_WIDTH, 1040.0);
        assert_eq!(super::DOWNLOADER_WINDOW_HEIGHT, 720.0);
        let dl = super::compute_centered_work_area_frame(
            0,
            0,
            2560,
            1392,
            16,
            39,
            1.0,
            super::DOWNLOADER_WINDOW_WIDTH,
            super::DOWNLOADER_WINDOW_HEIGHT,
            super::DOWNLOADER_MIN_WIDTH,
            super::DOWNLOADER_MIN_HEIGHT,
        );
        assert_eq!(dl.target_width, 1040.0);
        assert_eq!(dl.target_height, 720.0);
        assert_eq!(dl.outer_x, 752);
        assert_eq!(dl.outer_y, 316);

        // Secondary left monitor at negative origin (-1920, 0) and 125% DPI scaling (1536x825 work area):
        let scaled_dl = super::compute_centered_work_area_frame(
            -1920,
            0,
            1920,
            1032,
            20,
            49,
            1.25,
            super::DOWNLOADER_WINDOW_WIDTH,
            super::DOWNLOADER_WINDOW_HEIGHT,
            super::DOWNLOADER_MIN_WIDTH,
            super::DOWNLOADER_MIN_HEIGHT,
        );
        assert_eq!(scaled_dl.target_width, 1040.0);
        assert!(
            scaled_dl.target_height <= 720.0 && scaled_dl.target_height >= 600.0,
            "125% scaled 1080p work area must fit Studio Deck Downloader cleanly: {}",
            scaled_dl.target_height
        );
        let expected_dl_x =
            -1920 + ((1920.0 - ((1040.0 * 1.25_f64).round() + 20.0)) / 2.0).floor() as i32;
        assert_eq!(scaled_dl.outer_x, expected_dl_x);
        assert_eq!(scaled_dl.outer_y, 41);
    }

    #[test]
    fn collects_fallback_candidates_for_both_video_and_image_items() {
        let vid_item = super::downloader::MediaItemSpec {
            index: 0,
            kind: "video".to_string(),
            thumbnail_url: None,
            output_filename_preview: String::new(),
            formats: vec![
                super::downloader::VideoFormat {
                    id: "dash-0".to_string(),
                    label: "1080p".to_string(),
                    width: 1080,
                    height: 1920,
                    bandwidth: 3000,
                    codecs: String::new(),
                    ext: "mp4".to_string(),
                    requires_mux: true,
                    video_url: "https://cdn.instagram.com/v/primary.mp4".to_string(),
                    audio_url: Some("https://cdn.instagram.com/v/primary.m4a".to_string()),
                },
                super::downloader::VideoFormat {
                    id: "prog-0".to_string(),
                    label: "720p".to_string(),
                    width: 720,
                    height: 1280,
                    bandwidth: 1500,
                    codecs: String::new(),
                    ext: "mp4".to_string(),
                    requires_mux: false,
                    video_url: "https://cdn.instagram.com/v/fallback.mp4".to_string(),
                    audio_url: None,
                },
            ],
        };
        let fb = super::collect_item_fallback_candidates(
            &vid_item,
            "https://cdn.instagram.com/v/primary.mp4",
        );
        assert_eq!(
            fb,
            vec![("https://cdn.instagram.com/v/fallback.mp4".to_string(), None)]
        );
    }

    #[test]
    fn unsupported_minimized_query_does_not_force_window_hidden() {
        assert!(!super::is_window_hidden_state(None, Some(true)));
        assert!(super::is_window_hidden_state(Some(true), Some(true)));
        assert!(super::is_window_hidden_state(Some(false), Some(false)));
        assert!(super::is_window_hidden_state(None, None));
    }

    #[test]
    fn linux_x11_backend_default_and_wayland_detection_respect_overrides() {
        use std::ffi::OsStr;
        let expected_linux = cfg!(target_os = "linux");

        assert_eq!(
            super::dmabuf_disable_reason(None, true, false, true, true, false),
            expected_linux.then_some("wslg")
        );
        assert_eq!(
            super::dmabuf_disable_reason(None, false, true, true, true, true),
            expected_linux.then_some("nvidia")
        );
        assert_eq!(
            super::dmabuf_disable_reason(None, false, false, false, true, true),
            expected_linux.then_some("no-render-node")
        );
        assert_eq!(
            super::dmabuf_disable_reason(None, false, false, true, true, false),
            expected_linux.then_some("x11-no-dri3")
        );
        assert_eq!(
            super::dmabuf_disable_reason(None, false, false, true, true, true),
            None
        );
        assert_eq!(
            super::dmabuf_disable_reason(Some(OsStr::new("0")), true, true, false, true, false),
            None
        );

        assert_eq!(
            super::should_demote_nvdec_plugins(None, true),
            expected_linux
        );
        assert!(!super::should_demote_nvdec_plugins(None, false));
        assert!(!super::should_demote_nvdec_plugins(
            Some(OsStr::new("nvh264dec:MAX")),
            true,
        ));

        assert_eq!(super::recommended_skia_cpu_threads(1), 1);
        assert_eq!(super::recommended_skia_cpu_threads(2), 2);
        assert_eq!(super::recommended_skia_cpu_threads(4), 4);
        assert_eq!(super::recommended_skia_cpu_threads(12), 6);
        assert_eq!(super::recommended_skia_cpu_threads(20), 8);

        assert_eq!(
            super::should_configure_cpu_fallback_tuning(true, None),
            expected_linux
        );
        assert!(!super::should_configure_cpu_fallback_tuning(false, None));
        assert!(!super::should_configure_cpu_fallback_tuning(
            true,
            Some(OsStr::new("0")),
        ));

        assert_eq!(
            super::should_default_x11_backend(
                None,
                Some(OsStr::new("wayland-0")),
                Some(OsStr::new(":0")),
            ),
            expected_linux
        );
        assert!(!super::should_default_x11_backend(
            Some(OsStr::new("wayland")),
            Some(OsStr::new("wayland-0")),
            Some(OsStr::new(":0")),
        ));
        assert!(!super::should_default_x11_backend(
            None,
            Some(OsStr::new("wayland-0")),
            None,
        ));
        assert!(!super::should_default_x11_backend(
            None,
            Some(OsStr::new("wayland-0")),
            Some(OsStr::new("")),
        ));

        assert!(!super::is_wayland_session_from_env(
            Some("wayland-0"),
            Some("x11"),
        ));
        assert_eq!(
            super::is_wayland_session_from_env(Some("wayland-0"), None),
            expected_linux
        );
        assert_eq!(
            super::is_wayland_session_from_env(Some("wayland-0"), Some("wayland,x11")),
            expected_linux
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn drm_render_node_detection_checks_any_render_device() {
        let mut dir = std::env::temp_dir();
        dir.push(format!("ignow-drm-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("card0"), b"").unwrap();
        assert!(!super::has_drm_render_node_in_dir(&dir));
        fs::write(dir.join("renderD129"), b"").unwrap();
        assert!(super::has_drm_render_node_in_dir(&dir));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn select_fallback_audio_picks_second_format_when_first_matches_chosen_and_tray_reduced_motion_covers_ver(
    ) {
        let formats = vec![
            super::downloader::VideoFormat {
                id: "fmt-0".to_string(),
                label: "1080p".to_string(),
                width: 1080,
                height: 1920,
                bandwidth: 3000,
                codecs: String::new(),
                ext: "mp4".to_string(),
                requires_mux: true,
                video_url: "https://cdn.instagram.com/v/0.mp4".to_string(),
                audio_url: Some("https://cdn.instagram.com/v/a0.m4a".to_string()),
            },
            super::downloader::VideoFormat {
                id: "fmt-1".to_string(),
                label: "720p".to_string(),
                width: 720,
                height: 1280,
                bandwidth: 1500,
                codecs: String::new(),
                ext: "mp4".to_string(),
                requires_mux: true,
                video_url: "https://cdn.instagram.com/v/1.mp4".to_string(),
                audio_url: Some("https://cdn.instagram.com/v/a1.m4a".to_string()),
            },
        ];
        assert_eq!(
            super::select_fallback_audio(&formats, Some("https://cdn.instagram.com/v/a0.m4a")),
            Some("https://cdn.instagram.com/v/a1.m4a".to_string())
        );
        assert_eq!(
            super::select_fallback_audio(&formats, Some("https://cdn.instagram.com/v/a1.m4a")),
            Some("https://cdn.instagram.com/v/a0.m4a".to_string())
        );
        assert!(
            super::tray::ABOUT_JS.contains(".ignow-ab-ver{transition:none!important;}")
                || super::tray::ABOUT_JS
                    .contains("@media (prefers-reduced-motion:reduce){#' + ID + ',#' + ID + '_card,#' + ID + ' .ignow-ab-btn,#' + ID + ' .ignow-ab-ver{transition:none!important;}}")
                || super::tray::ABOUT_JS.contains(".ignow-ab-ver{transition:none"),
            "tray::ABOUT_JS prefers-reduced-motion must cover .ignow-ab-ver"
        );
    }

    #[test]
    fn bundle_returns_error_when_all_media_items_fail_even_if_caption_saved() {
        let res = super::finalize_bundle_outcome(
            vec![
                (0, Err("network error".to_string())),
                (1, Err("403 forbidden".to_string())),
            ],
            Some("C:\\Downloads\\IG-Now\\post\\caption.txt".to_string()),
            Some("C:\\Downloads\\IG-Now\\post\\metadata.json".to_string()),
            "post".to_string(),
        );
        assert!(
            res.is_err(),
            "bundle must return Err when zero media files were saved even if caption.txt succeeded"
        );
    }

    #[test]
    fn instagram_cookie_domain_matches_dot_prefixed_and_www_hosts() {
        assert!(super::is_instagram_cookie_domain(".instagram.com"));
        assert!(super::is_instagram_cookie_domain("instagram.com"));
        assert!(super::is_instagram_cookie_domain("www.instagram.com"));
        assert!(super::is_instagram_cookie_domain(".www.instagram.com"));
        assert!(super::is_instagram_cookie_domain("INSTAGRAM.COM"));
        assert!(!super::is_instagram_cookie_domain("evil-instagram.com"));
        assert!(!super::is_instagram_cookie_domain("instagram.com.evil.com"));
        assert!(!super::is_instagram_cookie_domain("sub.instagram.com"));
        assert!(!super::is_instagram_cookie_domain(""));
    }

    #[test]
    fn download_update_guard_rejects_concurrent_reentry_and_releases_on_drop() {
        let first = super::UpdateDownloadGuard::try_acquire();
        assert!(first.is_some(), "first acquisition must succeed");
        assert!(
            super::UpdateDownloadGuard::try_acquire().is_none(),
            "concurrent acquisition must be rejected while guard is held"
        );
        drop(first);
        let second = super::UpdateDownloadGuard::try_acquire();
        assert!(
            second.is_some(),
            "acquisition must succeed again after guard is dropped"
        );
    }

    #[test]
    fn tray_quit_uses_the_clean_exit() {
        let tray = include_str!("tray.rs");
        assert!(tray.contains(r#""quit" => crate::quit_application_cleanly(app)"#));
        assert!(!tray.contains("app.exit(0)"));
    }

    #[test]
    fn quit_accelerator_is_ctrl_q_only() {
        use super::is_quit_accelerator;
        assert!(is_quit_accelerator(0x51, true, false, false));
        assert!(
            !is_quit_accelerator(0x41, true, false, false),
            "AZERTY Ctrl+A"
        );
        assert!(!is_quit_accelerator(0x51, true, true, false));
        assert!(!is_quit_accelerator(0x51, true, false, true), "AltGr");
        assert!(!is_quit_accelerator(0x51, false, false, false));
    }
}
