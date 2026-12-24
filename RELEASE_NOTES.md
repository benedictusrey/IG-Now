# IG-Now v2.5.6

**Released 2026-12-24**, featuring a unified Settings modal and main tray menu shortcuts, an optional borderless title bar with crisp SVG window controls ([issue #15](https://github.com/benedictusrey/IG-Now/issues/15)), a built-in GitHub Releases updater with SHA-256 verification ([issue #12](https://github.com/benedictusrey/IG-Now/issues/12)), smart active audio detection plus app-level muting and live peak monitoring ([issue #14](https://github.com/benedictusrey/IG-Now/issues/14)), toggleable corner photo download button ([issue #13](https://github.com/benedictusrey/IG-Now/issues/13)), and a toggleable sidebar Following shortcut above Home ([issue #10](https://github.com/benedictusrey/IG-Now/issues/10)).

---

## What's New & Fixed in v2.5.6

### Settings Modal & Main Tray Menu
- **Unified Settings (`Ctrl+,` / `Cmd+,` or `Tray > Settings...`):** Houses toggles for Borderless title bar, Show corner download button, Show Following in sidebar, Start videos muted, Mute IG-Now audio, Check for updates automatically, Appearance (`Match IG`, `Dark Graphite`, `AMOLED Black`), live audio monitor, and update controls. Accessible focus trap, `Esc` close from any focused control, backdrop wheel isolation, rollback on failed saves, and `prefers-reduced-motion` support.
- **Main Tray Menu Promotion:** Moved **Settings...** and **Check for Updates...** out of `Tools` directly onto the main tray menu right above **About IG-Now** on Windows, macOS, and Linux.
- **Shared Cross-Platform Store (`src-tauri/src/settings.rs`):** Persists preferences atomically in `settings.json` across Tauri (Windows/macOS) and Electron-for-Linux (via `ig-now-backend` RPC with input sanitization).

### Issues #10, #12, #13, #14 & #15 Resolved
- **Borderless Title Bar & SVG Window Controls ([issue #15](https://github.com/benedictusrey/IG-Now/issues/15)):** Toggle **Borderless title bar** in Settings to hide the native OS title bar and overlay compact top-right SVG controls (`Minimize`, `Maximize`/`Restore` synced to live window state, `Hide to tray`) plus a thin top drag strip. Reliably mounts across cold launches, SPA hydrations, and `View Image`.
- **Built-In Update Checker ([issue #12](https://github.com/benedictusrey/IG-Now/issues/12), `src-tauri/src/updater.rs`):** Open `Tray > Check for Updates...` or **Settings > Updates** to query GitHub Releases, verify downloads with pure-Rust FIPS 180-4 SHA-256 against release digests / `checksums.txt` over HTTPS-only GitHub hosts (`objects.githubusercontent.com` and `release-assets.githubusercontent.com`), save to `Downloads/IG-Now/Updates`, and optionally auto-check once per day.
- **Hide Corner Download Button ([issue #13](https://github.com/benedictusrey/IG-Now/issues/13)):** Turn off **Show corner download button** in Settings to hide the floating circular button on photos immediately. Right-click **View Image**, **Save**, and **Open IG-Now Downloader...** stay available.
- **Sidebar Following Button ([issue #10](https://github.com/benedictusrey/IG-Now/issues/10)):** Adds a toggleable **Following** shortcut right above **Home** in both expanded and compact left sidebars (navigating to `https://www.instagram.com/?variant=following`).
- **Smart Audio Detection, App-Level Mute & Appearance ([issue #14](https://github.com/benedictusrey/IG-Now/issues/14), `src-tauri/src/audio.rs`):**
  - Fixed the Windows 800 ms watchdog loop that blindly unmuted OS audio sessions and fought Windows Volume Mixer / EarTrumpet. IG-Now now tracks hide mutes separately from user mutes, so OS mixer mutes are respected permanently.
  - Added smart on-screen visibility detection so active visible videos in auto mode reflect accurate sound and icon state, offscreen/preloaded videos stay muted, programmatic native sync clicks no longer corrupt mute preference, and raising the volume slider from muted unmutes cleanly.
  - Added **Start videos muted**, **Mute IG-Now audio** (Windows Core Audio session mute, Electron `webContents.setAudioMuted`, JS fallback), and a live audio monitor bar distinguishing `Idle (no video)`, `Video muted`, `Muted (app / OS mixer / hidden)`, and `Active N%`.
  - Added **Appearance** modes (`Match IG`, `Dark Graphite`, `AMOLED Black`) tinting outer chrome, sidebar, menus, and Settings.

### Scope Notes on Meta Policies & Web Client Limits
- IG-Now wraps `instagram.com` directly to keep sessions safe and avoid bans or malicious-activity flags. Server-side features such as **anonymous story views** and blocking **read receipts** cannot be implemented safely in a web client. You can turn off read receipts natively in Instagram under **Settings > Messages and story replies > Show read receipts**.
- **Notes music creation** availability is controlled server-side per account and region by Meta. When Instagram Web renders an attached song on `/direct/inbox/`, IG-Now's waveform clip selector activates automatically.

---

## Universal Downloads (Windows, macOS & Linux)

| Platform | Package / Installer | Runtime & Notes |
| --- | --- | --- |
| **Windows 10 / 11** | `IG-Now_2.5.6_x64-setup.exe` (NSIS)<br>`IG-Now_2.5.6_x64_en-US.msi` (WiX) | Tauri v2 + Edge WebView2 (`downloadBootstrapper`; preinstalled on Windows 11) |
| **macOS 10.15+** | `IG-Now_2.5.6_universal.dmg`<br>`IG-Now_universal.app.tar.gz` | Tauri v2 Universal binary (`arm64` Apple Silicon + `x86_64` Intel); first run: right-click, then **Open** |
| **Linux (Universal)** | `IG-Now_2.5.6_amd64.AppImage` | Electron-for-Linux + Rust `ig-now-backend` portable x64 |
| **Linux (Packages)** | `IG-Now_2.5.6_amd64.deb`<br>`IG-Now-2.5.6-1.x86_64.rpm` | Native packages (`sudo apt install ./IG-Now_2.5.6_amd64.deb` / `sudo dnf install ./IG-Now-2.5.6-1.x86_64.rpm`) |

- **Verify Checksums:** Both `checksums.txt` and `SHA256SUMS.txt` are published with every release (`sha256sum -c checksums.txt` on macOS/Linux, or `Get-FileHash` in PowerShell on Windows).
- **Optional FFmpeg:** Having `ffmpeg` on `PATH` unlocks DASH H.264+AAC `.mp4` muxing, incompatible codec transcoding, WebP/AVIF/HEIC conversion, and `.m4a` extraction.

---

## Community Feedback & Thanks

Thanks to the community members whose reports shaped **v2.5.6**:

<a href="https://github.com/G1NYU"><img alt="Issue #15: @G1NYU" src="https://img.shields.io/badge/issue%20%2315-%40G1NYU-4285f4?style=flat-square&logo=github"/></a> <a href="https://github.com/ulguerieoiq2"><img alt="Issue #14: @ulguerieoiq2" src="https://img.shields.io/badge/issue%20%2314-%40ulguerieoiq2-24C8DB?style=flat-square&logo=github"/></a> <a href="https://github.com/l6889l"><img alt="Issues #10, #12, #13, #14: @l6889l" src="https://img.shields.io/badge/issues%20%2310%20%2312%20%2313%20%2314-%40l6889l-e1306c?style=flat-square&logo=github"/></a>

- [@G1NYU](https://github.com/G1NYU): requested the borderless title bar with integrated window controls ([issue #15](https://github.com/benedictusrey/IG-Now/issues/15)).
- [@ulguerieoiq2](https://github.com/ulguerieoiq2): reported muted Reel audio leaking and requested appearance customization ([issue #14](https://github.com/benedictusrey/IG-Now/issues/14)).
- [@l6889l](https://github.com/l6889l): suggested the sidebar **Following** button ([issue #10](https://github.com/benedictusrey/IG-Now/issues/10)), built-in updates ([issue #12](https://github.com/benedictusrey/IG-Now/issues/12)), hiding the corner download button ([issue #13](https://github.com/benedictusrey/IG-Now/issues/13)), and confirmed the muted Reel audio issue with the EarTrumpet workaround ([issue #14](https://github.com/benedictusrey/IG-Now/issues/14)).

---

Crafted with care by [@benedictusrey](https://github.com/benedictusrey).
