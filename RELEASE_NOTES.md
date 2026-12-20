# IG-Now v2.5.5

**Released 2026-12-20** — Native layout-safe zoom & keyboard shortcuts ([issue #11](https://github.com/benedictusrey/IG-Now/issues/11)), **Following** shortcut in tray **Places** ([issue #10](https://github.com/benedictusrey/IG-Now/issues/10)), smart Rust media detection engine (`media_detect.rs`), Windows WebView2 low-memory idle mode (`memory.rs`), renderer cache/observer speedups, and unified **Rust `ig-now-backend`** engine powering Electron-for-Linux.

---

## 🔧 What's New & Fixed in v2.5.5

### Issues #10 & #11 Resolved
- **Following Shortcut (`Places` Menu):** Added **Following** (`https://www.instagram.com/?variant=following`) right under **Home feed** in both Tauri (Windows/macOS) and Electron (Linux) tray menus.
- **Native Layout-Safe Zoom + Keyboard Shortcuts:** Replaced CSS `body.style.zoom` (which clipped Instagram's fixed sidebar and Reels at `110%`) with native `WebviewWindow::set_zoom` / `webContents.setZoomFactor` (`50%–200%`, persisted across restarts in `zoom.json`). Press `D` / `+` to zoom in and `A` / `-` to zoom out outside text inputs (for both page zoom and the image zoom viewer), or `Ctrl` (Windows/Linux) / `Cmd` (macOS) with `+`/`=`, `-`, or `0` (including Numpad) anywhere in Instagram or Downloader. Right-click any image post and choose **View Image** (or `Ctrl/Cmd + Left-click`) to open the popup image viewer.

### Smart Downloader Video vs. Image Detection (`src-tauri/src/media_detect.rs`)
- **Accurate ISO-BMFF & Magic-Byte Classification:** `is_valid_mp4_header()` now rejects AVIF/HEIC/MIF1 image files that share the `ftyp` header prefix, and `classify_media_bytes()` detects `MP4`, `WebM`, `JPEG`, `PNG`, `GIF`, `WebP`, `AVIF`, `HEIC`, and HTML/JSON error pages cleanly.
- **Sparse Video Seed Protection:** Posts and carousel slides flagged as video (`media_type: 2`, `is_video: true`, `product_type: clips/igtv`, or `/reel/` URLs) without video streams no longer short-circuit as cover JPEGs; Downloader fetches the full stream automatically and shows detected `PNG`/`WEBP`/`GIF`/`JPEG`/`MP4 · AAC` badges.

### Lower Idle RAM & Shared Rust Backend Engine
- **Windows Low-Memory Tray Mode (`src-tauri/src/memory.rs`):** Hide-to-tray switches WebView2 to `COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW` (never suspending background DM notifications), while **Compact memory and cache** invokes `window.__ignowCompactMemory()` alongside cache clearing.
- **Leaner Renderer Hot Path (`frontend/instagram-tools.js`):** Notes music JSON parsing now runs only on `/direct` routes, `mediaCache` uses one 48-entry LRU without retaining raw GraphQL/React node closures, `pendingNetworkPayloads` caps at 4, and detached `<video>` teardown runs on Windows, macOS, and Linux.
- **Unified Rust Backend (`ig-now-backend`):** `electron-linux/backend.js` dropped from ~80 KB (2,267 lines) to a lightweight resilient NDJSON RPC client backed directly by the shared Rust `ig_now_lib` engine.

---

## 📦 Universal Downloads (Windows, macOS & Linux)

| Platform | Package / Installer | Runtime & Notes |
| --- | --- | --- |
| **Windows 10 / 11** | `IG-Now_2.5.5_x64-setup.exe` (NSIS)<br>`IG-Now_2.5.5_x64_en-US.msi` (WiX) | Tauri v2 + Edge WebView2 (`downloadBootstrapper`; preinstalled on Windows 11) |
| **macOS 10.15+** | `IG-Now_2.5.5_universal.dmg`<br>`IG-Now_universal.app.tar.gz` | Tauri v2 Universal binary (`arm64` Apple Silicon + `x86_64` Intel); first run: right-click → **Open** |
| **Linux (Universal)** | `IG-Now_2.5.5_amd64.AppImage` | Electron-for-Linux + Rust `ig-now-backend` portable x64 |
| **Linux (Packages)** | `IG-Now_2.5.5_amd64.deb`<br>`IG-Now-2.5.5-1.x86_64.rpm` | Native packages (`sudo apt install ./IG-Now_2.5.5_amd64.deb` / `sudo dnf install ./IG-Now-2.5.5-1.x86_64.rpm`) |

- **Verify Checksums:** Both `checksums.txt` and `SHA256SUMS.txt` are published with every release (`sha256sum -c checksums.txt` on macOS/Linux, or `Get-FileHash` in PowerShell on Windows).
- **Optional FFmpeg:** Having `ffmpeg` on `PATH` unlocks DASH H.264+AAC `.mp4` muxing, incompatible codec transcoding, WebP/AVIF/HEIC conversion, and `.m4a` extraction.

---

## 🙌 Community Feedback & Thanks

Thanks to the community members whose reports shaped **v2.5.5**:

<a href="https://github.com/l6889l"><img alt="Issue #10: @l6889l" src="https://img.shields.io/badge/issue%20%2310-%40l6889l-e1306c?style=flat-square&logo=github"/></a> <a href="https://github.com/khewweifeng"><img alt="Issue #11: @khewweifeng" src="https://img.shields.io/badge/issue%20%2311-%40khewweifeng-24C8DB?style=flat-square&logo=github"/></a>

- [@l6889l](https://github.com/l6889l): suggested adding the **Following** feed shortcut in tray **Places** ([issue #10](https://github.com/benedictusrey/IG-Now/issues/10)).
- [@khewweifeng](https://github.com/khewweifeng): reported the `110%` zoom layout issue and requested keyboard zoom shortcuts ([issue #11](https://github.com/benedictusrey/IG-Now/issues/11)).

---

Crafted with care by [@benedictusrey](https://github.com/benedictusrey).
