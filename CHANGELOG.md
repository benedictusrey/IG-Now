# 📜 Changelog

All notable changes to **IG-Now** are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) conventions, and versioning follows [Semantic Versioning](https://semver.org/).

---

## [2.5.8] - 2026-12-30

### Added
- **Dedicated IG-Now Audio Engine for Tauri & Electron-for-Linux ([issue #16](https://github.com/benedictusrey/IG-Now/issues/16), `src-tauri/src/audio/`, `electron-linux/main.js`, `electron-linux/backend.js`, `frontend/instagram-tools.js`):** Replaced the legacy dummy-session Core Audio code with a WebView-first `AudioEngine` (`AudioDesiredState`, `AudioStateMachine`, `ICoreWebView2_8::add_IsDocumentPlayingAudioChanged`, `SetIsMuted`, `ICoreWebView2Environment8::GetProcessInfos`) so Windows Volume Mixer binds real WebView2 audio directly to a single `IG-Now` entry (with no separate `Microsoft Edge WebView2` session), while unifying macOS/Linux/Electron audio silencing through `syncElectronAudio` and `window.__ignowSyncAudioState`.
- **Unmuted Audio by Default & Persistent Mute Preference (`electron-linux/backend.js`, `src-tauri/src/lib.rs`, `frontend/instagram-tools.js`):** Enabled unmuted autoplay on Linux Electron and WebKitGTK, defended cold-start active videos against Instagram React hydration re-mutes, and persisted explicit video mute/unmute choices to `settings.json::muteReelsByDefault` across launches (while keeping search cards, hide-to-tray, and `muteAppAudio` isolated).
- **Open Instagram Links in IG-Now ([issue #17](https://github.com/benedictusrey/IG-Now/issues/17), `src-tauri/src/deep_link.rs`, `src-tauri/src/single_instance.rs`, `src-tauri/Info.plist`, `electron-linux/main.js`, `frontend/instagram-tools.js`, `docs/open-in-ignow.user.js`):** Added hardened `ignow://` protocol registration across Windows (`HKCU\Software\Classes\ignow` with verbatim-prefix stripping), macOS (`CFBundleURLTypes` + `RunEvent::Opened`), and Linux (`setAsDefaultProtocolClient` + `.desktop` schemes), zero-dependency token-authenticated loopback single-instance forwarding dispatched on the UI thread, strict URL validation parity (`m.instagram.com` normalization, `/linkshim` & `/l.php` open-redirect blocking, double-slash & encoded CRLF/backslash rejection, 2048-byte cap), accessible wheel-isolated **Places -> Open Instagram URL...** + `Ctrl+L` / `Cmd+L` modal dialog, and an optional Electron-safe companion userscript.
- **Quit Hotkey & Expanded Shortcuts Menu ([issue #19](https://github.com/benedictusrey/IG-Now/issues/19), `src-tauri/src/lib.rs`, `src-tauri/src/tray.rs`, `electron-linux/main.js`, `frontend/instagram-tools.js`, `frontend/downloader.js`):** Added `Ctrl+Q` / `Cmd+Q` (`quit_app`) in both the Instagram and Downloader windows and expanded Tray **How to IG-Now** with shortcuts for Open URL, Refresh, Settings, and Quit.
- **Keep Running in Background Toggle ([issue #20](https://github.com/benedictusrey/IG-Now/issues/20), `src-tauri/src/settings.rs`, `src-tauri/src/lib.rs`, `electron-linux/main.js`, `frontend/instagram-tools.js`):** Added persisted `closeToTray` (`true` by default) in Settings -> General so users can disable background tray persistence and quit cleanly on `Alt+F4`, OS Close, or borderless `X`.

### Fixed
- **IG-Now's mixer level is independent of other WebView2 apps (`src-tauri/src/audio/levels.rs`, `src-tauri/src/audio/mixer.rs`):** Windows saves one level for everything played through `msedgewebview2.exe`, so IG-Now could start at TubeNow's volume or mute. IG-Now now keeps its own level per output device, saves mixer changes as they happen, follows output device changes at once, and gives the shared level back when it exits (or on the next run if it was closed by force).
- **Instagram's mute icon on Reels matches the sound again (`frontend/instagram-tools.js`):** Instagram moved the button outside the video's container, so IG-Now no longer found it and the first click could seem to do nothing.
- **The Following button is back in the sidebar (`frontend/instagram-tools.js`):** Instagram's sidebar no longer uses a `nav` element, so IG-Now could not find where to put it.
- **"Show corner download button" applies at once when turned on (`frontend/instagram-tools.js`),** without a reload.
- **The mixer icon is set before the name (`src-tauri/src/audio/mixer.rs`),** because Windows Settings reads both only once.
- **`Ctrl+Q` works on every page in the main window (`src-tauri/src/lib.rs`, `electron-linux/main.js`),** and tray Quit and Restart use the same clean exit.
- **`ignow://` stays with the installed app and is removed by the setup uninstaller (`src-tauri/src/deep_link.rs`, `src-tauri/windows/hooks.nsh`).**
- **Simultaneous launches open one IG-Now (`src-tauri/src/single_instance.rs`).**
- **Linux updates match the installed package type (`src-tauri/src/updater.rs`).**
- **Instagram's mute button in non-English interfaces, and earlier-unmuted Reels ignoring a later mute (`frontend/instagram-tools.js`).**
- **Unmuted Reels no longer return muted after hide and restore on Linux (`frontend/instagram-tools.js`).**
- **Settings stay current after full page loads on Windows and macOS (`get_settings`, `src-tauri/src/lib.rs`).**
- **Keyboard shortcuts follow the typed letter, so `Ctrl+A` on AZERTY selects text instead of matching `Ctrl+Q` (`frontend/instagram-tools.js`, `frontend/downloader.js`).**
- **Linux packages no longer ship world-writable files when built from a Windows drive in WSL (`electron-linux/scripts/dist.js`, `electron-linux/scripts/after-pack.js`).**

### Changed
- **Releases start only on demand (`.github/workflows/release.yml`):** Pushing a tag no longer starts a macOS build.

## [2.5.7] - 2026-12-25

### Added
- **Sunset Darkroom Studio Redesign (`frontend/downloader.html`, `frontend/downloader.js`, `frontend/instagram-tools.js`, `src-tauri/src/tray.rs`):** Redesigned the Downloader workbench (`1040 × 720` borderless window with custom minimize/maximize/close controls, auto-inspect on launch, clamped pan/zoom preview, dynamic PNG/WEBP/GIF format labels, and keyboard shortcuts overlay), Settings modal, and About dialog, with borderless title bar enabled by default.
- **Left Sidebar Refresh Button & Unified Smart Refresh (`frontend/instagram-tools.js`, `src-tauri/src/tray.rs`, `electron-linux/main.js`):** Added a native-styled Refresh button above Downloader across expanded, compact, dark, light, and floating layouts, unifying Sidebar, `F5` / `Ctrl+R` / `Cmd+R`, and Tray **Refresh page** through `window.__ignowRefresh` (in-place refresh on `/`, `/explore/`, `/reels/`; history- and audio-preserving reload on `/reel/<id>/`, profiles, Following, and DMs; unsent-draft warning guard).

### Changed & Optimized
- **Rust Single-Source-of-Truth Consolidation (`src-tauri/`, `electron-linux/`):** Consolidated About modal generation, zoom, DM unread tracking, settings, probe parsing, media/caption saving, and post bundle downloads into the concurrent Tokio `ig-now-backend` RPC engine; added cooperative HTTP cascade cancellation, concurrent DASH video+audio downloads, and single-pass UTF-8-safe URL unescaping.
- **Smaller Embedded Bundle & Hybrid Release CI (`.github/workflows/release.yml`, `tests/frontend/`):** Removed ~491 KB from the embedded Tauri bundle by relocating tests and unused assets out of `frontend/`, and updated CI to run macOS Universal builds by default while running `--all-targets` Rust tests.

### Fixed
- **macOS 11+ Parity (`src-tauri/`, `frontend/instagram-tools.js`):** Fixed WKWebView `.instagram.com` auth cookie filtering, `Option+Arrow` word editing inside text inputs, macOS 11+ `minimumSystemVersion` (`WKWebView.setPageZoom:`), runtime borderless restart handling, and Apple Silicon CI asset selection.
- **Windows, Linux & Frontend Reliability (`src-tauri/`, `electron-linux/`, `frontend/`):** Fixed Windows `--minimized` Core Audio state locking, concurrent update download race, updater host allowlist (`github.com` and `release-assets.githubusercontent.com`), Electron-for-Linux live Settings propagation and AppImage `restart_app`, modal `z-index` stacking below borderless controls, DM unread observer reconnection, and Note Clip `fetch`/XHR commit reliability.

## [2.5.6] - 2026-12-24

### Added
- **Unified Settings Modal & Main Tray Menu (`frontend/instagram-tools.js`, `src-tauri/src/settings.rs`, `src-tauri/src/tray.rs`, `electron-linux/main.js`):** Added an atomic `settings.json` store shared by Tauri and Electron-for-Linux (via `ig-now-backend`), accessible from `Ctrl+,` / `Cmd+,` or directly from the main tray menu (**Settings...** and **Check for Updates...** promoted above **About IG-Now**). Includes accessible focus trap, `Esc` close from focused inputs, backdrop wheel isolation, rollback on failed saves, sentence-case groupings, and `prefers-reduced-motion` support.
- **Borderless Title Bar with SVG Window Controls ([issue #15](https://github.com/benedictusrey/IG-Now/issues/15)):** Optional borderless mode (`decorations: false` / `frame: false`) overlaying Windows-style `44x32` SVG minimize, maximize/restore (synced to live window state), and close (hide to tray) controls plus a thin top drag strip, mounting reliably across cold launches, SPA hydrations, and `View Image`.
- **Built-In GitHub Release Updater ([issue #12](https://github.com/benedictusrey/IG-Now/issues/12), `src-tauri/src/updater.rs`):** Pure-Rust FIPS 180-4 SHA-256 verification against release digests and `checksums.txt`, strict HTTPS GitHub allowlist (including `objects.githubusercontent.com` and `release-assets.githubusercontent.com`), atomic file placement in `Downloads/IG-Now/Updates`, and optional 24h startup check (stamped only on successful check).
- **Hide Corner Photo Download Button ([issue #13](https://github.com/benedictusrey/IG-Now/issues/13)):** Toggleable `showImageDownloadButton` setting immediately hides/removes `.ignow-image-download-btn` while keeping the right-click menu intact.
- **Sidebar Following Shortcut ([issue #10](https://github.com/benedictusrey/IG-Now/issues/10)):** Toggleable **Following** button mounted right above **Home** in expanded and compact sidebars (skips Instagram logo SVG `<title>` nodes).
- **App-Level Mute, Live Audio Monitor & Appearance Modes ([issue #14](https://github.com/benedictusrey/IG-Now/issues/14)):** Added **Start videos muted**, **Mute IG-Now audio** (Windows Core Audio session mute, Electron `webContents.setAudioMuted`, JS fallback), live peak meter inside Settings (polled only while open, distinguishing `Idle`, `Video muted`, `Muted`, and `Active N%`), and `Match IG` / `Dark Graphite` / `AMOLED Black` chrome themes.

### Fixed
- **Windows Audio Watchdog Overriding User/EarTrumpet Mutes (`src-tauri/src/audio.rs`, `src-tauri/src/lib.rs`):** Replaced unconditional 800 ms `SetMute(false)` unmuting with separate `HIDDEN_MUTED` / `USER_MUTED` state tracking so OS mixer and EarTrumpet mutes are respected permanently, and slowed endpoint hotplug polling from 800 ms to ~4 s.
- **Smart On-Screen Active Audio Detection (`frontend/instagram-tools.js`):** Fixed stuck muted icons in auto mode, stopped unmuting offscreen/preloaded videos, separated programmatic native button clicks (`ignowAutoNativeSyncAt`) from user clicks (`ignowNativeToggleAt`), and auto-unmuted when dragging the volume slider above `0%`.

## [2.5.5] — 2026-12-20

### Added
- **Following Shortcut in Tray `Places` Menu ([issue #10](https://github.com/benedictusrey/IG-Now/issues/10), `src-tauri/src/tray.rs`, `electron-linux/main.js`):** Added **Following** directly below **Home feed** to navigate straight to `https://www.instagram.com/?variant=following`.
- **View Image Right-Click Option (`frontend/instagram-tools.js`, `src-tauri/src/tray.rs`, `electron-linux/main.js`):** Added **View Image** to the right-click context menu on image posts (alongside `Ctrl/Cmd + Left-click`) to open the zoomable popup image viewer; videos keep their existing 5-item menu.
- **Native Layout-Safe Zoom & Keyboard Shortcuts ([issue #11](https://github.com/benedictusrey/IG-Now/issues/11), `src-tauri/src/zoom.rs`, `frontend/instagram-tools.js`, `frontend/downloader.js`, `electron-linux/main.js`):** Replaced CSS `body.style.zoom` with native `WebviewWindow::set_zoom` (Tauri) and `webContents.setZoomFactor` (Electron) clamped `50%–200%` with persistence (`zoom.json`), added `D` / `+` (zoom in) and `A` / `-` (zoom out) shortcuts outside text inputs alongside `Ctrl/Cmd + = / + / - / 0` (including Numpad) for both page zoom and the image zoom viewer with `Zoom: N%` toast feedback, and added a shortcut hint in **How to IG-Now**.
- **Shared Rust Backend Engine (`src-tauri/src/backend_bin.rs`, `electron-linux/backend.js`, `electron-linux/scripts/build-backend.js`):** Replaced ~1,800 lines of duplicated JS Downloader/FFmpeg/DASH/media-validation logic in `electron-linux/backend.js` with a persistent, auto-respawning NDJSON RPC client backed by the shared Rust `ig_now_lib` engine (built as a Cargo `[[example]]` target so Tauri packages only `IG-Now` on Windows/macOS).

### Fixed & Optimized
- **Smart Downloader Video vs. Image Detection (`src-tauri/src/media_detect.rs`, `src-tauri/src/downloader.rs`, `src-tauri/src/lib.rs`, `frontend/downloader.js`):** Fixed `is_valid_mp4_header()` to reject ISO-BMFF AVIF/HEIC/MIF1 images starting with `ftyp`, added unified `classify_media_bytes()` + `infer_node_media_kind()` + `seed_has_unresolved_video()` checks so sparse video seeds (`media_type: 2`, `is_video: true`, or `/reel/` URLs without `video_versions`) never short-circuit as poster JPEGs, improved download validation error messages on media-type mismatch, and updated Downloader preview badges to display detected `PNG`/`WEBP`/`GIF`/`JPEG` formats.
- **Lower Idle RAM & Faster Scroll Hot Paths (`src-tauri/src/memory.rs`, `frontend/instagram-tools.js`, `src-tauri/src/tray.rs`, `electron-linux/main.js`):** Added Windows WebView2 `ICoreWebView2_19::SetMemoryUsageTargetLevel(LOW)` on hide-to-tray (keeping background DM notifications alive without `TrySuspend`), wired `window.__ignowCompactMemory()` into **Compact memory and cache**, gated Notes music track JSON parsing strictly to `/direct` routes, unified `mediaCache`/`rawNodeCache` into a single 48-entry LRU capturing compact seed fields instead of raw GraphQL/React node closures, capped `pendingNetworkPayloads` at 4, and enabled detached `<video>` cleanup across Windows, macOS, and Linux.

## [2.5.3] — 2026-11-27

### Added
- **Instagram Notes Music Clip Selector ([issue #8](https://github.com/benedictusrey/IG-Now/issues/8), `frontend/instagram-tools.js`):** Added an Instagram-style dark waveform clip selector modal on `/direct/inbox/` Notes when a track is attached (`Select clip` beside `Remove song`), supporting track metadata interception (`PolarisNotesMusicSearchQuery` / `PolarisNotesMusicPlaylistQuery`), full-track lookup (`POST /api/v1/clips/music/`), adjustable `5s`–`30s` duration pills + slider, 60-bar pointer/keyboard waveform scrubber with `mm:ss` timestamps and highlight chips, live audio preview paused on `__onWindowHidden()`, and request payload patching (`music_note_create_info.start_time` / `duration`).
- **Electron-for-Linux Release Client (`electron-linux/`):** Packaged Linux x64 builds (`IG-Now_2.5.3_amd64.AppImage`, `IG-Now_2.5.3_amd64.deb`, `IG-Now-2.5.3-1.x86_64.rpm`) using the isolated `electron-linux/` host reusing `frontend/` directly (`persist:profile-personal` session, tray & close-to-tray, DM unread notifications, XDG `.desktop` autostart with `APPIMAGE` path resolution, native Downloader workbench, and WSLg/bare-metal GPU switch tuning), while Windows and macOS remain on Tauri v2 + Rust.
- **Unified Hybrid CI Release Pipeline (`.github/workflows/release.yml`):** Builds Windows & macOS Tauri packages alongside Electron-for-Linux `.AppImage`, `.deb`, and `.rpm` artifacts, verifies all 7 release asset patterns, and publishes unified `checksums.txt` and `SHA256SUMS.txt` manifests.

### Fixed & Improved
- **Cross-Platform Video Codec Preference & MP4 Compatibility (`src-tauri/src/downloader.rs`, `src-tauri/src/lib.rs`, `electron-linux/backend.js`, `frontend/instagram-tools.js`):** Ranks DASH & JSON video tracks `avc1` > `hev1`/`hvc1` > `vp09`/`vp9` > `av01` and audio `mp4a` > `opus` at equal resolution; preserves native H.264 `yuv420p` + AAC `+faststart` MP4s byte-for-byte; losslessly remuxes fragmented (`moof`/`styp`) or late-`moov` MP4s with `+faststart`; and transcodes only incompatible video/audio streams (including WebM inputs) to universal H.264 + AAC `.mp4`.
- **Cross-Platform Image Magic-Byte Validation & Extension Parity (`src-tauri/src/downloader.rs`, `src-tauri/src/lib.rs`, `electron-linux/backend.js`, `frontend/downloader.js`):** Rejects non-image `ftyp` headers (such as `ftypisom`), preserves authentic JPEG/PNG/GIF bytes with matching `.jpg`/`.png`/`.gif` extensions, converts WebP/AVIF/HEIC to `.png` (lossless/alpha) or high-quality `.jpg` via `ffmpeg`, and reports the actual saved path.
- **macOS Dock, Tray, Shortcuts & Typography (`src-tauri/src/lib.rs`, `src-tauri/src/tray.rs`, `frontend/instagram-tools.js`, `frontend/direct-messages.js`, `frontend/downloader.js`):** Reopens hidden-to-tray windows on macOS Dock icon clicks (`RunEvent::Reopen`), opens the macOS menu-bar tray menu on left-click, adds `Cmd+Click` image zoom and platform-aware `Cmd+L` / `Cmd+V` Downloader hints, switches `.ignow-dmlink` to the cross-platform system font stack, and suppresses Linux-only `dead_code` warnings on non-Linux Rust builds.

## [2.5.2] — 2026-11-26

### Fixed
- **Linux Off-Route & Detached `<video>` Pipeline Leaks (`frontend/instagram-tools.js`):** Fixed `capOffscreenVideos()` so hidden/off-route `rect.height <= 0` videos outside `[role='dialog']` are paused, lowered to `preload="none"`, and unloaded even when `videos.length <= 3`, and added Linux-only `queueDetachedVideosInNode()` teardown (`pause()`, `srcObject = null`, `removeAttribute("src")`, `load()`) for unmounted route trees — cutting Arch WSLg multi-route Reels entry memory/decoders from `2,191 MB / 448 threads` down to `963–1,032 MB / 62–99 threads`.
- **Reel-to-Reel Scroll Transition Stutters (`frontend/instagram-tools.js`):** Stopped pre-mounting 10-node `.ignow-video-controls` bars on far-offscreen Reels (`isVideoNearViewport`, `IntersectionObserver`, playback capture hooks, Linux far-offscreen `teardown()`), and deferred automatic post-scroll native mute-button `.click()` calls via `scheduleNativeMuteSync()` while keeping explicit user clicks synchronous.
- **Linux Minimize/Tray Resume & Pre-Hide Mute Preservation (`src-tauri/src/lib.rs`, `src-tauri/src/tray.rs`, `frontend/instagram-tools.js`):** Invoked `window.__resumeIfNeeded()` on Linux `WindowEvent::Focused(true)` and `open_instagram_window()` after removing the permanent `800 ms` watchdog polling loop on Linux, and fixed `__ignowEnsureForegroundAudio` to skip `_ignowMutedVideo` and restore `_ignowMutedByHide`.
- **Windows Core Audio COM Apartment Lifetime (`src-tauri/src/audio.rs`):** Moved `CoInitializeEx`/`CoUninitialize` lifetime into `Drop for AudioSessionKeepAlive` so COM proxies (`handles`) are always released before `CoUninitialize()`.
- **Downloader Atomicity, Same-FS Remux & Curl Protocol Hardening (`src-tauri/src/downloader.rs`, `src-tauri/src/lib.rs`):** Added `unique_temp_media_path_near()` and `replace_file_atomically()` (safe backup/rollback preventing cross-device `EXDEV` copies or data loss on failure), fixed `temp_fb` cleanup when FFmpeg audio repair errors, and restricted `curl` helpers with `--proto =http,https --proto-redir =http,https --max-redirs 5`.

### Changed & Optimized
- **Linux Graphics Auto-Detection & Pre-Navigation WebKitGTK Setup (`src-tauri/src/main.rs`, `src-tauri/src/lib.rs`, `src-tauri/Cargo.toml`):** Route Wayland sessions with `DISPLAY` through XWayland (`GDK_BACKEND=x11`), probe DRI3 (`x11_supports_dri3`) and `/dev/dri/renderD*` nodes to keep native WebKitGTK DMA-BUF enabled on capable Mesa GPUs while falling back safely on WSLg/NVIDIA/no-render-node/no-DRI3 with NVDEC demotion, `WEBKIT_SKIA_CPU_PAINTING_THREADS`, and `WEBKIT_FORCE_VBLANK_TIMER=1`. Boot Linux on `about:blank` to configure `CacheModel::WebBrowser`, smooth scrolling, and `HardwareAccelerationPolicy::Always` before loading `instagram.com`, and narrow `tokio` features in `Cargo.toml`.
- **CSSOM Blur Neutralization & Observer Scoping (`frontend/instagram-tools.js`, `frontend/direct-messages.js`):** Replaced generic `div:has(...)` selectors in `#__ignow-linux-perf` with direct `.ignow-linux-no-blur` marking, deferred `>200`-rule stylesheet scans to `load`/`requestIdleCallback`, cached `linuxStyleSheetSignature()` across unchanged scrolls, added top-frame/`about:` guards to both injected scripts, moved image button & Explore grid video tracking to `IntersectionObserver` deltas, capped `mediaCache`/`rawNodeCache` at 120 LRU entries, quantized `--ignow-progress` to `0.5%`, and filtered noisy non-media endpoints from `fetch` inspection.

### Accessibility & UX
- **Keyboard Range Sliders, Focus Rings & Modal/Drag Polish (`frontend/instagram-tools.js`, `src-tauri/src/tray.rs`, `frontend/downloader.html`, `frontend/downloader.js`):** Wired `input` handlers on seek and volume range sliders for keyboard arrow control, cleaned active seeks/pans on window `blur` and `pointercancel`/`lostpointercapture`, restored visible `:focus-visible` outlines, added dialog ARIA + focus restoration + arrow-key menu cycling in image viewer/context menu, disabled `backdrop-filter` and added `Tab` trapping in the Linux About overlay, fixed Tray `"copy_url"` fallback, styled dark `<select>` options, and scoped Downloader `setBusy()` labels + `aria-busy`.

## [2.5.1] — 2026-11-25

### Fixed
- **Linux Wayland / WebKitGTK Freeze on Launch & Video Playback ([issue #6](https://github.com/benedictusrey/IG-Now/issues/6)):** Default `WEBKIT_DISABLE_DMABUF_RENDERER=1` on Linux (`src-tauri/src/main.rs`) when unset by the user, preventing WebKitGTK DMA-BUF compositor hangs on Arch Linux, GNOME Wayland, AMD Vega iGPUs, and NVIDIA setups while preserving explicit environment overrides.
- **Wayland Window Lifecycle & Visibility Guards (`src-tauri/src/lib.rs`, `src-tauri/src/notifications.rs`):** Show Linux windows paint-ready at creation (unless `--minimized`) to avoid Wayland `.visible(false)` -> `.show()` surface/decoration freezes; skip unsupported `set_position` calls on Wayland (`is_wayland_session`); stop treating unsupported `is_minimized()` errors (`Err`/`None`) as permanently minimized/hidden in `watch_instagram_window` (`is_window_hidden_state`) and `report_dm_unread`; restrict 800 ms `is_focused()` polling to Windows (preserving `WindowEvent::Focused(true)` on Linux/macOS).

### Changed & Optimized
- **Zero-Thrash DOM & Sidebar Scanning (`frontend/instagram-tools.js`):** Fast-path `installSidebarBackButton(false)` when sidebar buttons are already mounted before `More` (eliminating repeated whole-document link queries + `getBoundingClientRect()` sweeps on scroll), skip `header`/`nav`/`aside` and small images before layout reads in `isPostImage`/`isPostVideo`/`installNativeImageControls`, drop noisy `style`/`class` attribute observation from `MutationObserver` (keeping `childList` + `hidden`/`aria-hidden`), avoid full `sync()` work on already-mounted videos during `scanVideos()`, cache unchanged video control DOM writes in `sync()`, and run carousel nav rescans in a single `scheduleScan(160)` timer.
- **Single-Pass Network Caching & Lazy Serialization (`frontend/instagram-tools.js`, `frontend/direct-messages.js`):** Removed the duplicate 6,000-node object traversal in `installNetworkMediaObserver()` (`cacheOnly` mode), added content-type prefiltering, made `bundle.rawNodeJson` lazy so scrolling feed/Reel GraphQL responses incur zero eager `JSON.stringify` allocations until Downloader opens, and guarded `direct-messages.js` `MutationObserver` against non-`childList` array allocations.
- **Compositor Paint Relief (`frontend/instagram-tools.js`):** Replaced per-card `backdrop-filter: blur(8px)` on `.ignow-image-download-btn` with an opaque-alpha dark pill (`rgba(16, 18, 23, 0.88)`) so feed scrolling avoids per-frame offscreen blur passes.

---

## [2.5.0] — 2026-11-17

### Added
- Standalone native **IG-Now Downloader** window (`765 × 885` centered to IG-Now's active monitor work area, locked outer viewport with scrollable caption panel) launched via sidebar **Downloader**, the video bar download icon, corner image download buttons (`.ignow-image-download-btn`), or the 5-action right-click menu, with automatic link/clipboard inspection and initial slide selection.
- Full support for **up-to-20 mixed photo + video carousels**, **image-only posts**, and **collaboration posts** (`/{user}/p/{code}/`, `coauthor_producers` fallback): GraphQL + `?__a=1&__d=dis` + React Fiber resolution, **Audio Only (`.m4a`)** FFmpeg extraction, **H.264 + AAC `.mp4`** muxing, MIME/header-validated full-res images, 6-worker concurrent bundle downloads with live progress, zero-padded `-slide-01`..`-slide-20` filenames, and `caption.txt` + `metadata.json` output in `Downloads/IG-Now`.
- Windows Core Audio grouped session registration (`audio::register_app_sessions` + `ensure_foreground_audio_ready`) that registers `"IG-Now"` in Windows Settings Volume mixer across active render endpoints and keeps audio unmuted whenever IG-Now is in the foreground.
- Sidebar **Downloader**, **Forward**, and **Back** controls directly above `More` (adapting to expanded, collapsed, light, and dark sidebar surfaces with duplicate-URL `popstate` tracking), paired with `Esc` returning to the pre-click view (`Close` or `history.back()`) and `Alt + Left` / `Alt + Right`.

### Changed
- Set default main desktop window resolution to `1588 × 1025` logical px and Downloader window resolution to `765 × 885` logical px (`fit_window_to_work_area_on_monitor`), clamped and centered within the active monitor work area.
- Removed custom DOM comment docking/stage transforms and Cobalt redirect in favor of Instagram's original native Comments panel and built-in native Rust downloader.
- Hardened React Fiber inspection against cross-origin `WindowProxy` `SecurityError` (`isSafeDataObject`), synchronized `.ignow-video-controls__volume` and Instagram's native corner mute button bidirectionally with auto-unmute in the foreground, and redesigned the About sheet with crisp inline SVGs.

## [2.2.0] — 2026-10-04

### Added
- Native desktop notifications when the Instagram unread-message count increases, including when IG-Now is hidden to the tray. Existing unread messages form the startup baseline; rapid updates are coalesced and an actively focused inbox does not produce redundant alerts.
- Tools → Test message notification checks operating-system notification delivery.
- Automated DM link buttons restored from Instagram's own responses, based on PR #2 by @yash-8923, with thread matching, safe HTTP(S) destinations, bounded memory and deduplication.

### Fixed
- Removed the duplicate outer scrollbar on Direct routes while preserving Instagram's inner conversation scrolling.
- Prevented hidden DM links from appearing in unrelated chats or a global floating list.
- Release publishing now requires all platform packages and two checksum manifests; asset failures stop publication.

### Verification
- Link parsing, DM DOM/route behavior, notification state, tray contracts, and media-overlay browser regression checks.

## [2.1.0] — 2026-09-19

### 🎨 Changed (UI/UX polish round)
- **About overlay redesigned** — gradient banner header with the **IG-Now app logo** (the real `icon.png`, embedded byte-identical as a data URL — no network request, crisp on any DPI), pill version badge, a two-column feature grid, GitHub author + repo links (opened via the native bridge in the OS browser), a footer actions row (Got It! + GitHub ↗), smooth fade/scale entrance, and full dismissal paths: Esc, backdrop click, ×, and Got It!.
- **Tray menu polish** — Tools leads with a working **Open downloads folder** shortcut (same `Downloads/IG-Now` folder the media-saving pipeline uses, created on demand); terser truthful labels ("Developer tools", "Copy page URL", "Open page in browser", "Cobalt video downloader"); the autostart toggle is visually separated at the end of the group.
- **Regression locks grew to 11 Rust unit tests** — T9 asserts the About contract (logo data-URL marker, no stale Instagram-SVG) and T9b decodes the embedded base64 back to the exact 128×128 app icon (PNG magic + dimensions).

### 🚀 Added
- **Dedicated −5s / +5s seek buttons** flanking the progress line — the mouse/touch equivalent of the Left/Right arrow keys, on every video.
- **Dedicated previous / next buttons** at the right end of the control bar — the mouse equivalent of the Up/Down arrows for reel navigation and page scrolling.
- **Volume button in the video overlay** — a mute/unmute toggle that flips only the element's mute flag (never OS/session volume) and no longer gets auto-remuted by the page player.

### 🎨 Changed
- **The seek bar is now clickable with the mouse on every video.** Seeking is handled at the window capture phase, ahead of Instagram's own pointer handlers that previously swallowed the clicks; drags use pointer capture and keep tracking outside the line.
- **Volume toggle repositioned to the left cluster** next to the play button — it no longer sits on (or next to) the total-time label, and stays clear of Instagram's own right-side controls.
- **No launch/navigation flash** — the webview background is Instagram-dark from the first frame and the window is shown paint-ready (`on_page_load`) with an 8-second failsafe reveal.
- **Default window size is now 1180 × 1032** (logical px), clamped to the monitor's work area and centered between the top system bar and the bottom taskbar — never clipped, gracefully shrunk on small displays.
- **Leaner watchdog** — the 2.5 s pause re-check is guarded to one in-flight thread instead of spawning per minimize/restore cycle.
- **Cross-platform wording** — tray help items and docs say "your Downloads / IG-Now folder" instead of a Windows-only `Downloads\IG-Now` path.
- Packaged metadata no longer embeds the maintainer's personal display name; authorship is credited through the public `@benedictusrey` handle only.

### ⚡ Performance
- **Drag seeking is coalesced to one seek per animation frame.** Pointer moves can fire at 100+ Hz while the display repaints at ~60 Hz — every in-between move used to run a `getBoundingClientRect` + `fastSeek`/`currentTime` + full control-bar sync that was discarded before it could ever be painted. The drag path now records the latest position and seeks once per frame, at the newest position (locked in by harness scenario C37).
- **Control-bar sync no longer writes what never changes.** The seek line's constant `aria-label` was being re-set on every `timeupdate` (~4×/s per video) and `sync()` re-applied the audio default on every tick; both are now write-once / change-only (locked in by scenario C38).
- **Launch shows paint-ready.** The window is revealed only after the page finishes loading (`on_page_load`) with an 8 s failsafe — no white/black flash frames to composite on startup or in-app navigation (webview background = Instagram-dark from the first frame).
- **Watchdog cadence audited:** two cheap window-state reads every 800 ms with page evals only on hidden/visible transitions, and the 2.5 s pause re-check is guarded to at most one in-flight thread — no timers, observers, or threads accumulate.
- **No memory hot spots:** media scanning is debounced (120 ms), all registries are `WeakMap`s keyed by the page's own nodes, event listeners attach once per element, and the only Maps (`activePointerSeeks`) are bounded per pointerId and cleared on every release/cancel.

### 🔧 Fixed
- **Buttons survive real-hand input and page overlays** (the "only the seekbar is clickable" report, fully resolved). Root cause, reproduced live on the shipped binary: buttons gated activation on the event *target* being inside the control bar and re-resolved the action at the *release point*, while the seek line scanned the element stack at the pointer position — so Instagram's gradient scrims / portal overlays stacked above the bar silently killed every button press, and a 1–3px drift between press and release dropped it too. Buttons now use the seek line's proven model: point-scan resolution, press-then-slop release firing (24 px, safe because a release over any real button resolves to that button), drag-away cancels like a native button, a release over a different button never fires, and the synthetic click of a handled press is swallowed exactly once — even when it lands on a page overlay. Verified with **real OS-level clicks** (user32 pointer injection with mid-press jitter) into the production window: 8/8 hardware proof, 33/33 in-app, 30/30 Edge, 9/9 realistic-input, 75/75 jsdom.
- **Volume is now fully synchronized** (the mute icon could disagree with Instagram's own volume slider, and there was no level control in the bar). The video element is the single source of truth: every `volumechange` — our button, our slider, Instagram's native vertical slider, the page player — re-mirrors the audible state into the icon, a **hover-expand level track**, and the button itself, in both directions. New hover-expand **volume level slider** (absolute overlay — bar geometry, above all the seek line's width, is provably invariant to its open/closed state): drag writes `video.volume` through the same overlay-proof, rAF-coalesced pointer model as the seek line; dragging to zero silences without flipping the mute flag (mirroring Instagram's slider); a chosen mute survives level drags and unmute restores the pre-mute level; the speaker icon now reflects the *audible* level (three states) while the crossed-out icon carries the muted state; arrow keys adjust the level on a focused track without hijacking the global seek shortcuts. **30/30 Edge, 33/33 in-app on the shipped binary**, including real-mouse drags and pixel-proof of the icon flip.
- **All overlay buttons now activate reliably.** Button presses are handled in the window capture phase (immune to the page interception that killed the seek clicks), with per-press dedupe so the browser's synthetic click never double-fires an action — while rapid repeated presses and keyboard (Enter/Space) activation still work.
- **The volume mute now sticks.** The bidirectional audio guard defends the element in *both* directions once the user has pressed the volume button: the page player can neither re-mute what the user unmuted nor silently un-mute what the user muted (observed in the field: a muted reel whose sound kept playing). Mute-first users are now protected too, and IG-Now's own assignments are exempt via a suppression flag so the guard never fights the user's own click.
- **Nothing overlaps Instagram's corner controls.** Prev/next live in the left cluster and the bar reserves ~104 px of right padding, so the total-time label (and every IG-Now control) stays clear of Instagram's floating mute/fullscreen buttons on large players.
- **Compact mode now tracks reality.** It is re-evaluated whenever the video's size is known (metadata loaded, playback started, every sync) instead of being decided once before layout settles — a media dialog that mounts before measuring no longer gets stuck with the narrow-card bar (which made prev/next appear missing entirely).
- **Search cards get a clean lineup.** On narrow hosts the seek-skip pair and prev/next yield their space to the progress line (which keeps well over a third of the bar) and the time labels slim down — ▶ 🔇 elapsed ▬▬▬ total, nothing squeezed to a sliver.
- **Button presses no longer cancel browser activation.** The activation handlers stop isolating with `preventDefault`, which in production WebView2 suppressed the very user gesture the actions rely on (the reason play seemed dead while seek/volume — which need no gesture — kept working). Pointer capture now keeps presses that slide off a button working like real buttons.
- **Navigation works even when the wheel is swallowed.** If the view cannot scroll (Instagram's slide-based reel viewer), prev/next fall through to Instagram's own arrow-key handling — the exact path the Up/Down keys use — with a loop guard against re-entry.
- macOS (Intel) DMG returned to the release pipeline via the `macos-15-intel` runner (`macos-latest` is ARM-only, and the old `macos-13` image was retired in December 2025).
- Rust caches are keyed per platform **and** target, so the two macOS jobs no longer thrash each other's caches.
- Homebrew's `sbin` (glib tools) is added through `GITHUB_PATH` — portable across the runners' default shells.
- Every release now ships a **SHA-256 `checksums.txt`** covering all assets (built on Linux after all platforms finish).
- Windows installers offer to fetch the Edge WebView2 Runtime automatically (`downloadBootstrapper`); macOS bundle declares a minimum of 10.15.

---

## [2.0.0] — 2026-08-07

### 🚀 Added
- **Close-to-tray**: closing the Instagram window hides it to the system tray instead of destroying it; media pauses instantly on close.
- **Pause-on-minimize**: a Rust playback watchdog (800 ms poll + resize fast-path) pauses all video/audio the moment the window hides and resumes on restore — with a **Windows OS-level audio-session mute** as a hard guarantee even if the page misbehaves.
- **Smart tray toggle**: tray-icon click and the new **"Show / Hide IG-Now"** menu item restore the app whenever it is minimized/hidden/unfocused, and hide it (pausing first) only when visible and focused.
- **🚀 Launch on Startup** tray toggle — starts hidden to the tray (`--minimized`) so autostart never pops a window over your work.
- **Stale audio-session cleanup**: a startup watchdog clears any Windows-persisted session mute within seconds of launch, and reports OS session state (mute/volume/peak) for diagnostics.
- **Seamless About overlay**: tray → About now renders an in-app overlay inside the Instagram window (Instagram-gradient branding, version, author link) — no separate window.
- **Documentation suite**: `RELEASE_NOTES.md`, `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md` with per-platform (Windows/macOS/Linux) guides.

### 🎨 Changed
- **About UX**: replaced the separate hidden hub window + modal with the in-app overlay (hub window and its frontend files removed).
- **Tray menu structure**: "Show / Hide IG-Now" at the top, "Launch on Startup" under tools, tooltip "IG-Now Desktop".
- **Resume semantics follow Instagram**: restore replays only the element that was playing *and is still on-screen*; off-screen media is handed back to Instagram's own in-view autoplay engine.

### 🔧 Fixed
- Double-pause race: both the resize fast-path and the watchdog firing on one minimize no longer wipe the resume intent (restore silently stayed paused before).
- Mute-backup restore now always restores the original mute state of the exact element that was muted.
- Search-card videos keep their intended 20%-muted preview profile after restore.

### 🧹 Removed
- Hidden `main` hub window, `hide_about` command, and `frontend/index.html` / `main.js` / `style.css` (About now lives in the Instagram window itself).

---

## [1.0.0] — 2026-08-05

### 🚀 Initial release
- **Tauri v2 + Rust** desktop wrapper around [Instagram](https://www.instagram.com/) with a persistent signed-in WebView2 profile.
- **System-tray app** with navigation (Home, Explore, Reels, DMs, Notifications, Profile), refresh, zoom controls, always-on-top, memory compaction, dev tools, copy URL, open-in-browser, and Cobalt video-downloader hand-off.
- **Media tools** injected into every Instagram page:
  - Right-click images → save to `Downloads\IG-Now`; right-click videos → copy post link + open Cobalt.
  - Ctrl+click images → built-in zoom viewer (10%–400%) with drag-to-pan.
  - Keyboard: `←`/`→` seek 5 s, `↑`/`↓` between Reels, `Esc` to close viewer/leave a Reel.
  - Search-card hover previews with a draggable seek line at 20% volume; standalone Reels at 50% after your first interaction.
  - External links routed to the default browser; Instagram links stay in-app.
- **Hub window** with an About card (replaced in v2.0.0 by the in-app overlay).
- Cross-platform release pipeline (Windows `.exe`/`.msi`, macOS `.dmg`, Linux `.AppImage`/`.deb`/`.rpm`).

---

*Conceived, authored, and maintained with ❤️ by [Benedictus Reynaldo Hartanto (@benedictusrey)](https://github.com/benedictusrey)*
