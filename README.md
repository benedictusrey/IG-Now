<p align="center">
  <img src="docs/assets/logo.png" alt="IG-Now" width="120" height="120"/>
</p>

<h1 align="center">IG-Now</h1>

<p align="center">
  <strong>A high-performance, cross-platform desktop client for <a href="https://instagram.com">Instagram</a></strong><br/>
  Built with <a href="https://tauri.app">Tauri v2</a> + Rust (Windows &amp; macOS) · <a href="https://www.electronjs.org">Electron</a> + Rust <code>ig-now-backend</code> (Linux)
</p>

<p align="center">
  <strong>v2.5.8 is out</strong><br/>
  <em>Its own audio engine · open Instagram links in the app · <code>Ctrl/Cmd+Q</code> to quit · choose what closing does</em><br/>
  <a href="https://github.com/benedictusrey/IG-Now/releases/latest">Download</a> · <a href="RELEASE_NOTES.md">Release notes</a>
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

## ✨ Features

### Built for the desktop
- Opens in a centered `1588 × 1025` window with Instagram's own feed and comments.
- Zooms from 50% to 200% without clipping the sidebar or Reels, and remembers your level.
- Runs on Tauri v2 + Rust (Windows, macOS) and Electron with a shared Rust backend (Linux).

<p align="center">
  <img src="docs/assets/IG-Now%20hero.png" alt="IG-Now desktop window" width="100%"/>
</p>

### Full video controls
- Seek bar, `-5s` / `+5s`, and previous / next Reel on every video.
- Volume slider in step with Instagram's own mute button.
- Videos start with sound. Your last mute choice is remembered.

<p align="center">
  <img src="docs/assets/IG-Now%20features.png" alt="IG-Now video controls" width="100%"/>
</p>

### Tray, links and audio
- **Tray:** Jump to Home, Following, Explore, Reels, Messages, Notifications or Profile. DM alerts keep working in the background.
- **Links:** Press `Ctrl/Cmd+L` to paste an Instagram link, or open `ignow://` links from anywhere. An optional [browser userscript](docs/open-in-ignow.user.js) sends Instagram pages to the app.
- **Audio:** On Windows, IG-Now has one entry in Volume Mixer and keeps its own level for each output device. Hiding or minimizing pauses the sound.
- **Closing:** Turn **Keep running in background** on or off in Settings.

<p align="center">
  <img src="docs/assets/IG-Now%20tray.png" alt="IG-Now tray menu" width="100%"/>
</p>

### Built-in Downloader
- Save photos, Reels, videos and carousels of up to 20 items, or audio only.
- Choose the format: `.mp4` (H.264 + AAC), `.m4a`, `.png`, `.jpg` or `.gif`. Captions can be saved too.
- Right-click a photo to view, save or copy its caption.
- The sidebar adds **Refresh**, **Downloader**, **Forward** and **Back**.

<p align="center">
  <img src="docs/assets/IG-Now%20downloader.png" alt="IG-Now Downloader" width="100%"/>
</p>

### Shortcuts

| Action | Windows / Linux | macOS |
|---|---|---|
| Open Instagram link | `Ctrl+L` | `Cmd+L` |
| Refresh | `F5` / `Ctrl+R` | `Cmd+R` |
| Settings | `Ctrl+,` | `Cmd+,` |
| Zoom in / out / reset | `Ctrl` + `+` / `-` / `0` | `Cmd` + `+` / `-` / `0` |
| Back to previous view | `Esc` | `Esc` |
| Quit | `Ctrl+Q` | `Cmd+Q` |

---

## ⚔️ IG-Now vs Instagram Web

| | 🟣 IG-Now | 🌐 Instagram Web |
|---|---|---|
| **Window** | Own window, tray and shortcuts | A browser tab |
| **Volume** | Own Volume Mixer entry (Windows) | Shared with the browser |
| **Video** | Seek, skip and volume on every video | Limited controls |
| **Saving media** | Built-in Downloader | Not available |
| **Navigation** | Refresh, Back and Forward in the sidebar | Browser buttons |

---

## 📦 Download

Get the latest version from [GitHub Releases](https://github.com/benedictusrey/IG-Now/releases/latest).

| Platform | File | Notes |
|---|---|---|
| **Windows 10 / 11** (x64) | `IG-Now_2.5.8_x64-setup.exe` or `IG-Now_2.5.8_x64_en-US.msi` | Installs [Edge WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) if missing |
| **macOS 11+** (Apple Silicon, Intel) | `IG-Now_2.5.8_universal.dmg` | First run: right-click, then **Open** |
| **Linux** (x64, portable) | `IG-Now_2.5.8_amd64.AppImage` | `chmod +x`, then run |
| **Debian / Ubuntu** | `IG-Now_2.5.8_amd64.deb` | `sudo apt install ./IG-Now_2.5.8_amd64.deb` |
| **Fedora / RHEL** | `IG-Now-2.5.8-1.x86_64.rpm` | `sudo dnf install ./IG-Now-2.5.8-1.x86_64.rpm` |

- Check your download against `checksums.txt` in the release.
- Media is saved to `Downloads/IG-Now`.
- Optional: install [`ffmpeg`](https://ffmpeg.org) to merge separate video and audio, convert formats and extract `.m4a`.

---

## 🔒 Privacy

Your login and cookies stay in the app's profile on your device. IG-Now has no analytics. See [SECURITY.md](SECURITY.md).

## 🛠️ Build from source

You need [Rust](https://rustup.rs/), [Node.js](https://nodejs.org/) and the platform tools listed in [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm ci && npm test
cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets

# Windows / macOS
npm run tauri build

# Linux
cd electron-linux && npm ci && npm test && npm run dist
```

## 📄 License

Created and maintained by **Benedictus Reynaldo Hartanto** ([@benedictusrey](https://github.com/benedictusrey)) under the **IG-Now Source & Contribution License**. The Anti-Rebranding Clause applies: keep the author credits and cite this repository. See [LICENSE](LICENSE).
