# IG-Now v2.5.7

**Released 2026-12-25**, featuring the Sunset Darkroom Studio redesign across the Downloader workbench, Settings modal, and About dialog (with the borderless title bar now enabled by default), a native left-sidebar Refresh button backed by unified route-aware smart refresh, full Rust single-source-of-truth consolidation in the concurrent Tokio `ig-now-backend` RPC engine, and targeted cross-platform fixes across Windows, macOS 11+, and Linux.

---

## What's New & Fixed in v2.5.7

### Sunset Darkroom Studio Redesign
- **Downloader Workbench (`frontend/downloader.html`, `frontend/downloader.js`):** Rebuilt in a `1040 × 720` borderless editorial darkroom frame with custom minimize, maximize/restore, and close controls, auto-inspect on launch, smooth clamped pan/zoom preview controls, dynamic `PNG` / `WEBP` / `GIF` / `JPEG` / `MP4` format labels, and a built-in keyboard shortcuts overlay.
- **Settings Modal & About Dialog:** Aligned Settings and About with the Sunset Darkroom visual language and enabled the borderless title bar by default for a cleaner desktop frame out of the box.

### Left Sidebar Refresh Button & Unified Smart Refresh
- **Left Rail Refresh Control (`frontend/instagram-tools.js`, `src-tauri/src/tray.rs`, `electron-linux/main.js`):** Mounted a native-styled **Refresh** button directly above **Downloader** on the left sidebar across expanded, compact, dark, light, and floating fallback layouts.
- **Unified Route-Aware Refresh (`window.__ignowRefresh`):** Connected Sidebar **Refresh**, `F5` / `Ctrl+R` / `Cmd+R`, and Tray **Refresh page** through one path: in-place refresh on For You (`/`), `/explore/`, and `/reels/`; clean hard reload preserving navigation history and audio preferences on `/reel/<id>/`, profiles, Following, and DMs; plus an unsent-draft warning guard so typed replies and captions are not lost accidentally.

### Rust Single-Source-of-Truth Consolidation & Performance
- **Concurrent Tokio `ig-now-backend` Engine (`src-tauri/`, `electron-linux/`):** Consolidated About modal generation, zoom persistence, DM unread tracking, settings management, media probe parsing, media/caption saving, and post bundle downloads into the shared Rust RPC engine.
- **Faster Pipelines & Leaner Bundle:** Added cooperative HTTP cascade cancellation, concurrent DASH video+audio downloads, single-pass UTF-8-safe URL unescaping, and removed ~491 KB from the embedded Tauri bundle by moving tests and unused assets out of `frontend/`.

### Cross-Platform Fixes (Windows, macOS 11+, Linux)
- **macOS 11+:** Fixed WKWebView `.instagram.com` auth cookie filtering, preserved `Option+Arrow` word editing inside text inputs, set `minimumSystemVersion` to macOS 11+ (matching `WKWebView.setPageZoom:`), improved runtime borderless restart handling, and fixed Apple Silicon CI asset selection.
- **Windows:** Fixed `--minimized` Core Audio state locking and added a concurrent update download guard. The built-in updater verifies downloads with pure-Rust SHA-256 against release digests and `checksums.txt` over HTTPS-only GitHub hosts (`github.com` and `release-assets.githubusercontent.com`).
- **Linux (Electron-for-Linux) & UI Polish:** Fixed live Settings propagation and AppImage `restart_app` relaunching, corrected modal `z-index` stacking below borderless window controls, restored DM unread observer reconnection across SPA transitions, and improved Note Clip `fetch`/XHR commit reliability.

---

## Universal Downloads (Windows, macOS & Linux)

| Platform | Package / Installer | Runtime & Notes |
| --- | --- | --- |
| **Windows 10 / 11** | `IG-Now_2.5.7_x64-setup.exe` (NSIS)<br>`IG-Now_2.5.7_x64_en-US.msi` (WiX) | Tauri v2 + Edge WebView2 (`downloadBootstrapper`; preinstalled on Windows 11) |
| **macOS 11+** | `IG-Now_2.5.7_universal.dmg`<br>`IG-Now_universal.app.tar.gz` | Tauri v2 Universal binary (`arm64` Apple Silicon + `x86_64` Intel); first run: right-click, then **Open** |
| **Linux (Universal)** | `IG-Now_2.5.7_amd64.AppImage` | Electron-for-Linux + Rust `ig-now-backend` portable x64 |
| **Linux (Packages)** | `IG-Now_2.5.7_amd64.deb`<br>`IG-Now-2.5.7-1.x86_64.rpm` | Native packages (`sudo apt install ./IG-Now_2.5.7_amd64.deb` / `sudo dnf install ./IG-Now-2.5.7-1.x86_64.rpm`) |

- **Verify Checksums:** Both `checksums.txt` and `SHA256SUMS.txt` are published with every release (`sha256sum -c checksums.txt` on macOS/Linux, or `Get-FileHash` in PowerShell on Windows).
- **Optional FFmpeg:** Having `ffmpeg` on `PATH` unlocks DASH H.264+AAC `.mp4` muxing, incompatible codec transcoding, WebP/AVIF/HEIC conversion, and `.m4a` extraction.

---

Crafted with care by [@benedictusrey](https://github.com/benedictusrey).
