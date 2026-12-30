<p align="center">
  <img src="docs/assets/logo.png" alt="IG-Now" width="120" height="120"/>
</p>

<h1 align="center">IG-Now</h1>

<p align="center">
  <strong>A high-performance, cross-platform desktop client for <a href="https://instagram.com">Instagram</a></strong><br/>
  Built with <a href="https://tauri.app">Tauri v2</a> + Rust (Windows &amp; macOS) · <a href="https://www.electronjs.org">Electron</a> + Rust <code>ig-now-backend</code> (Linux)
</p>

<p align="center">
  <strong>🎉 v2.5.8 IS NOW LIVE! 🎉</strong><br/>
  <em>Dedicated IG-Now Audio Engine (Windows Volume Mixer + Electron parity) · <code>ignow://</code> deep links &amp; <code>Ctrl/Cmd+L</code> URL dialog · <code>Ctrl/Cmd+Q</code> quit hotkey · Configurable Keep running in background toggle</em>
</p>

<p align="center">
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-4285f4?style=flat-square&logo=windows&logoColor=white">
  <img alt="macOS" src="https://img.shields.io/badge/platform-macOS%20(Universal)-lightgrey?style=flat-square&logo=apple&logoColor=black">
  <img alt="Linux" src="https://img.shields.io/badge/platform-Linux%20(Electron)-FCC624?style=flat-square&logo=linux&logoColor=black">
  <img alt="Rust and Tauri 2" src="https://img.shields.io/badge/Windows%20%26%20macOS-Rust%20%2B%20Tauri%202-24C8DB?style=flat-square&logo=tauri&logoColor=white">
  <img alt="Electron Linux" src="https://img.shields.io/badge/Linux-Electron-47848F?style=flat-square&logo=electron&logoColor=white">
  <img alt="Version 2.5.8" src="https://img.shields.io/badge/version-2.5.8-e1306c?style=flat-square">
  <a href="https://github.com/benedictusrey"><img alt="Author" src="https://img.shields.io/badge/author-%40benedictusrey-black?style=flat-square&logo=github"/></a>
  <a href="https://buymeacoffee.com/benedictusrey"><img src="https://img.shields.io/badge/Sponsor-Buy%20Me%20a%20Coffee-2b3140?style=flat-square&logo=githubsponsors&logoColor=ea4aaa" alt="Sponsor on Buy Me a Coffee" /></a>
</p>

---

> **Disclaimer:** IG-Now is an independent open-source project and is not affiliated with, sponsored by, or maintained by Instagram or Meta Platforms, Inc. Use Instagram and media-saving tools in accordance with applicable laws and platform terms.

## ✨ Desktop Showcase

### 1. Native Performance & Centered Desktop Experience
Powered by **Tauri v2 + Rust** (~7 MB binary on Windows &amp; macOS) and **Electron-for-Linux** (`electron-linux/` backed by the shared Rust `ig-now-backend` RPC engine), IG-Now launches in a dark paint-ready frame sized at **`1588 × 1025`** centered on your active monitor work area. Native layout-safe zoom (`50%–200%`, persisted in `zoom.json`) scales cleanly without clipping Instagram's fixed sidebar or Reels, and Windows hide-to-tray switches WebView2 to low-memory targeting while keeping background DM notifications alive. Instagram's official feed and original native **Comments** panel stay intact with zero overlapping action icons.

<p align="center">
  <img src="docs/assets/IG-Now%20hero.png" alt="IG-Now Desktop Experience Hero Showcase" width="100%"/>
</p>

### 2. Immersive Reels, Seeking & Synced Audio Controls
Every video across Reels, the home feed, and Search hover previews gets native playback controls handled cleanly above page overlays:
- **Interactive Seek Bar & Skip:** Click or drag anywhere along the seek line, jump `-5s` / `+5s`, or step Reels with `⏮` / `⏭`.
- **Two-Way Volume Sync, Unmuted by Default & Persistent Preference:** Videos and posts start unmuted out of the box on fresh installs across Windows, macOS, and Linux; hovering reveals the volume slider synced with Instagram's corner mute button, and muting or unmuting saves your preference across launches automatically.

<p align="center">
  <img src="docs/assets/IG-Now%20features.png" alt="IG-Now In-Depth Features and Media Overlay" width="100%"/>
</p>

### 3. System Tray, IG-Now Audio Engine, Link Opening & Background Control
- **Tray Navigation, `ignow://` Links & Background Toggle:** Jump straight to Home, **Following** (`/?variant=following`), Explore, Reels, Messages, Notifications, Profile, or **Open Instagram URL...** (`Ctrl+L` / `Cmd+L`) from **Places**, open `ignow://` links directly into the running IG-Now window (plus optional browser userscript `docs/open-in-ignow.user.js`), adjust zoom from **View → Zoom in / Zoom out / Reset zoom** (`D`/`+`, `A`/`-`, `Ctrl/Cmd + =/+/-/0`), quit anytime with `Ctrl+Q` / `Cmd+Q`, or toggle **Keep running in background** in Settings (`Ctrl+,` / `Cmd+,`) to choose between hiding to tray or exiting completely on close.
- **Minimize Pause & Dedicated `"IG-Now"` Audio Engine:** Hiding or minimizing pauses active video and silences audio immediately without altering your Windows Volume Mixer state; on Windows, the Audio Engine binds IG-Now's WebView2 audio processes directly to a single **`IG-Now`** Volume Mixer entry (with no separate `Microsoft Edge WebView2` entry), while macOS and Electron-for-Linux mirror the same WebView-first silencing model.

<p align="center">
  <img src="docs/assets/IG-Now%20tray.png" alt="IG-Now System Tray Menu and OS Shortcuts" width="100%"/>
</p>

### 4. Built-In Downloader UI & Sidebar Refresh / Back / Forward Navigation
- **Downloader Workbench (`1040 × 720` Centered) & Image Viewer:** Open **Downloader** from the sidebar, click the corner circular download button on any photo (including every photo slide in up-to-20 mixed photo+video carousels), click the video bar download icon, or open the **right-click context menu** — choose **View Image** on photos (alongside `Ctrl/Cmd + Left-click`) to open the zoomable popup viewer (`D`/`+` in, `A`/`-` out, `Ctrl/Cmd+0` fit), plus 5 save/download/browser actions. Powered by smart Rust video/image detection (`media_detect.rs` rejects AVIF/HEIC `ftyp` spoofing, resolves sparse Reel/video seeds, and shows detected `PNG`/`WEBP`/`GIF`/`JPEG`/`MP4 · AAC` badges). Auto-inspects links/clipboard, previews carousel thumbnails in a Sunset Darkroom Studio borderless shell with smooth pan/zoom clamping and a keyboard shortcuts overlay, and saves H.264+AAC `.mp4`, **`Audio Only (.m4a)`**, or **`Save Full Post`** batches concurrently with `source_username-YYYYMMDD-<8hex>` names (`-slide-01`..`-slide-20` on 10+ slides) plus `caption.txt` and `metadata.json` under `Downloads/IG-Now`.
- **Sidebar Refresh, Downloader, Forward & Back (`Esc` Return):** Native-styled **Refresh (`↻`)**, **Downloader (`↓`)**, **Forward (`→`)**, and **Back (`←`)** buttons sit cleanly above **More** across dark, light, and compact rails — paired with route-aware smart refresh (`F5` / `Ctrl+R` / `Cmd+R` / Tray **Refresh page** with unsent-draft protection), `Esc` returning cleanly to your pre-click view (`Close` or `history.back()`), and `Alt + Left` / `Alt + Right`.

<p align="center">
  <img src="docs/assets/IG-Now%20downloader.png" alt="IG-Now Native Downloader UI and Sidebar Back Forward Navigation" width="100%"/>
</p>

---

## ⚔️ IG-Now v2.5.8 vs Instagram Web

| Capability | 🟣 IG-Now v2.5.8 | 🌐 Instagram Web |
|---|---|---|
| **Tray & Window Lifecycle** | Dedicated centered `1588 × 1025` borderless window, `ignow://` deep links & `Ctrl/Cmd+L` URL prompt, `Ctrl/Cmd+Q` quit hotkey, configurable **Keep running in background** toggle with low-memory idle mode (live DM alerts) | Lost in browser tabs; plays audio in background |
| **OS Audio Mixer & Mute Sync** | Dedicated IG-Now Audio Engine (single `"IG-Now"` Windows Volume Mixer entry bound to WebView2 audio + Electron/macOS parity) | Generic browser tab audio |
| **Video Controls** | Click/drag seek bar on **all** videos + `-5s`/`+5s` + `⏮`/`⏭` + hover volume slider | Limited controls; locked on many feeds |
| **Media & Carousel Saving** | `1040 × 720` Sunset Darkroom Downloader with smart Rust video/image detection (H.264+AAC `.mp4`, `.m4a`, `.png`/`.jpg`/`.gif`, up-to-20 carousels, captions) + right-click **View Image** / `Ctrl/Cmd+Click` popup viewer | Unavailable natively |
| **Navigation & Comments** | Sidebar **Refresh**, **Downloader**, **Forward**, **Back** + `Esc` pre-click return; native layout-safe zoom (`D`/`+` in, `A`/`-` out, `Ctrl/Cmd + =/+/-/0` reset); Notes music clip waveform selector; original IG comments | Relies on full browser bar; fixed music clip start |
| **Footprint & Launch** | ~7 MB native Tauri v2 (Windows/macOS) + Electron-for-Linux backed by shared Rust `ig-now-backend` | Heavy multi-process browser tabs |

---

## 📦 Downloads & Platform Setup

Pre-built universal packages and SHA-256 manifests (`checksums.txt`, `SHA256SUMS.txt`) are published on [GitHub Releases](https://github.com/benedictusrey/IG-Now/releases).

| Platform | Package / Installer | Architecture & Runtime Notes |
|---|---|---|
| **Windows 10 / 11** | `IG-Now_2.5.8_x64-setup.exe` / `IG-Now_2.5.8_x64_en-US.msi` | x64 Tauri v2; auto-offers [Edge WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) if missing |
| **macOS 11+** | `IG-Now_2.5.8_universal.dmg` / `IG-Now_universal.app.tar.gz` | Universal Tauri v2 (`arm64` Apple Silicon + `x86_64` Intel); first run: right-click → **Open** |
| **Linux (Universal)** | `IG-Now_2.5.8_amd64.AppImage` | Portable Electron-for-Linux + Rust `ig-now-backend` x64 binary (`chmod +x` then run) |
| **Linux (Packages)** | `IG-Now_2.5.8_amd64.deb` / `IG-Now-2.5.8-1.x86_64.rpm` | `sudo apt install ./IG-Now_2.5.8_amd64.deb` or `sudo dnf install ./IG-Now-2.5.8-1.x86_64.rpm` |

*Downloads save to `Downloads/IG-Now`. Optional `ffmpeg` on `PATH` unlocks DASH H.264+AAC `.mp4` muxing, incompatible video/audio transcoding, WebP/AVIF/HEIC conversion, and `.m4a` extraction (compatible `.mp4` and JPEG/PNG/GIF images work without it).*

---

## 🔒 Privacy, Building & License

- **Local & Private:** Credentials and cookies live strictly inside your OS webview/app profile with zero analytics, zero external APIs, and HTTP(S)-validated external links; see [SECURITY.md](SECURITY.md).
- **Build from Source:** Requires [Rust](https://rustup.rs/) + [Node.js](https://nodejs.org/) (plus platform prerequisites in [CONTRIBUTING.md](CONTRIBUTING.md)):
  ```bash
  npm ci && npm test
  node --check frontend/instagram-tools.js && node --check frontend/direct-messages.js && node --check frontend/downloader.js
  cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
  cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets
  # Windows / macOS:
  npm run tauri build
  # Linux (Electron-for-Linux):
  cd electron-linux && npm ci && npm test && npm run dist
  ```
- **Author & License:** Conceived, designed, engineered, and maintained solely by **Benedictus Reynaldo Hartanto** ([@benedictusrey](https://github.com/benedictusrey)). Licensed under the **IG-Now Source & Contribution License** (Anti-Rebranding Clause applies — preserve author credits and cite [benedictusrey/IG-Now](https://github.com/benedictusrey/IG-Now); see [LICENSE](LICENSE)).
