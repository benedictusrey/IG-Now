# IG-Now v2.5.8

**Released 2026-12-30**, introducing the dedicated IG-Now Audio Engine across both Tauri (Windows, macOS, Linux) and Electron-for-Linux so Windows Volume Mixer routes WebView2 audio cleanly under `IG-Now` instead of `Microsoft Edge WebView2`, adding OS-level `ignow://` link handling and a `Ctrl+L` / `Cmd+L` **Open Instagram URL** dialog with authenticated single-instance handoff, adding a `Ctrl+Q` / `Cmd+Q` quit hotkey with expanded shortcut hints in **How to IG-Now**, and adding a persisted **Keep running in background** (`closeToTray`) toggle in Settings.

---

## Community Contributors & Issue Appreciation

Thank you to the community members who reported bugs and suggested improvements for v2.5.8:

<p>
  <a href="https://github.com/l6889l"><img alt="l6889l" src="https://img.shields.io/badge/%40l6889l-Issues%20%2316%20%26%20%2317-e1306c?style=flat-square&logo=github"/></a>
  <a href="https://github.com/khewweifeng"><img alt="khewweifeng" src="https://img.shields.io/badge/%40khewweifeng-Issues%20%2319%20%26%20%2320-4285f4?style=flat-square&logo=github"/></a>
</p>

---

## What's New & Fixed in v2.5.8

### Dedicated IG-Now Audio Engine for Tauri & Electron-for-Linux ([#16](https://github.com/benedictusrey/IG-Now/issues/16))
- **Windows Core Audio & WebView2 Integration (`src-tauri/src/audio/`):** Rebuilt the audio layer around a WebView-first state machine (`AudioDesiredState`, `AudioStateMachine`, `AudioEngine`) paired with `ICoreWebView2_8::add_IsDocumentPlayingAudioChanged`, `SetIsMuted`, and `ICoreWebView2Environment8::GetProcessInfos()`. Windows Volume Mixer now shows a single real `IG-Now` session bound directly to IG-Now's WebView2 audio process with no separate `Microsoft Edge WebView2` entry and no dummy `IG-Now.exe` session. Hiding or minimizing silences playback without flipping your Windows Volume Mixer mute state, while a mute you set yourself in Volume Mixer or EarTrumpet stays in place, including after a relaunch. IG-Now now remembers its own Volume Mixer level for each output device, separately from TubeNow and other WebView2 apps. The first launch after updating starts at 100% and unmuted; set your level again if you had changed it. If the Volume mixer page is already open when IG-Now first plays sound, reopen the page to see the IG-Now icon, because Windows reads it only once.
- **macOS, Linux & Electron-for-Linux Parity (`electron-linux/main.js`, `electron-linux/backend.js`, `frontend/instagram-tools.js`):** Unified mute and hidden-window silencing through `computeElectronAudioState` and `syncElectronAudio` (`webContents.setAudioMuted`), backed by `window.__ignowSyncAudioState` and capture-phase media guards so only IG-Now-silenced elements restore when unmuted.
- **Unmuted Audio by Default with Persistent Preference:** Fresh installs now start Reels and feed videos unmuted automatically across Windows, macOS, and Linux (enabling unmuted autoplay on Linux Electron and WebKitGTK and defending active videos against Instagram hydration re-mutes). Whenever you mute or unmute a video (or toggle **Settings -> Audio -> Start videos muted**), IG-Now saves that choice in `settings.json` so every future launch keeps your preference.
- **Mute Reliability:** Instagram's own mute button now works in every interface language, a Reel you unmuted earlier respects a later mute, hiding to the tray on Linux no longer turns an unmuted Reel into a muted one, and settings changed during a session survive a full page load on Windows and macOS.

### Open Instagram Links in IG-Now (`ignow://`, Single-Instance Handoff & `Ctrl+L` / `Cmd+L`) ([#17](https://github.com/benedictusrey/IG-Now/issues/17))
- **Quit from any page:** `Ctrl+Q` now also works outside Instagram pages, such as the Facebook login page. Quit in the tray menu and Restart use the same clean exit.
- **One window for several links:** Opening two links at the same moment starts one IG-Now, not two.
- **Linux updates match your install:** The updater offers the `.deb`, `.rpm`, or `.AppImage` you installed.
- **OS Custom Protocol & Authenticated Single-Instance Handoff (`src-tauri/src/deep_link.rs`, `src-tauri/src/single_instance.rs`, `src-tauri/Info.plist`, `electron-linux/main.js`):** Registered `ignow://` on Windows (`HKCU\Software\Classes\ignow`, no admin privileges needed, with verbatim path normalization), macOS (`Info.plist` + `RunEvent::Opened`), and Linux (`setAsDefaultProtocolClient` + desktop protocol handler in the `.deb` and `.rpm`). A plain AppImage has no installed desktop entry, so `ignow://` links need the `.deb`, the `.rpm`, or an AppImage integration tool; `Ctrl+L` works everywhere. Opening `ignow://open?url=https://www.instagram.com/reel/...`, `https://m.instagram.com/...`, `ignow://reel/...`, or `ignow://p/...` strictly validates that the destination belongs to `instagram.com` (blocking open-redirect shims like `/linkshim` and `/l.php`, double-slash paths, encoded CRLF/backslashes, credentials, and oversized inputs) and forwards it to the already-running IG-Now window on the UI thread over a token-authenticated loopback handoff without spawning a duplicate window.
- **Tray & Keyboard Shortcut Dialog:** Added **Places -> Open Instagram URL...** and `Ctrl+L` / `Cmd+L` to open an accessible, wheel-isolated URL prompt that opportunistically prefills an Instagram link from your clipboard, validates it with the same strict rules, and navigates directly.
- **Optional Browser Redirector & Bookmarklet:** Added an optional companion userscript at `docs/open-in-ignow.user.js` (`Alt+Shift+O` or optional auto-redirect, guarding Tauri, Electron, login, and link-shim routes) for Tampermonkey or Violentmonkey, plus a one-line browser bookmarklet you can save in any browser bookmarks bar:
  ```javascript
  javascript:location.href='ignow://open?url='+encodeURIComponent(location.href)
  ```

### Quit Hotkey (`Ctrl+Q` / `Cmd+Q`) & Expanded Shortcuts Guide ([#19](https://github.com/benedictusrey/IG-Now/issues/19))
- **Global Quit Shortcut (`frontend/instagram-tools.js`, `frontend/downloader.js`, `src-tauri/src/lib.rs`, `electron-linux/main.js`):** Press `Ctrl+Q` (Windows/Linux) or `Cmd+Q` (macOS) from either the main window or the Downloader window to pause media and quit IG-Now immediately.
- **Expanded `How to IG-Now` Tray Submenu (`src-tauri/src/tray.rs`, `electron-linux/main.js`):** Added quick hints for **Open URL (`Ctrl+L` / `Cmd+L`)**, **Refresh page (`F5` / `Ctrl+R` / `Cmd+R`)**, **Settings (`Ctrl+,` / `Cmd+,`)**, and **Quit IG-Now (`Ctrl+Q` / `Cmd+Q`)**.

### Keep Running in Background Toggle (`closeToTray`) ([#20](https://github.com/benedictusrey/IG-Now/issues/20))
- **Settings -> General -> Keep running in background (`src-tauri/src/settings.rs`, `src-tauri/src/lib.rs`, `electron-linux/main.js`, `frontend/instagram-tools.js`):** Enabled by default (`closeToTray: true`) so closing hides IG-Now to the system tray. Turning it off makes `Alt+F4`, OS window close, and the borderless `X` button quit IG-Now completely with no background process left running, and updates the borderless close button tooltip dynamically between `Hide to tray` and `Close IG-Now`.

### Sidebar & Reels Fixes for Instagram's Current Layout
- **Following button:** Shows in the sidebar again after Instagram changed its page layout.
- **Corner download button:** Turning **Show corner download button** on now applies at once, without a reload.
- **Reels mute icon:** Instagram's mute icon now stays in step with IG-Now's own mute button.

---

## Universal Downloads (Windows, macOS & Linux)

| Platform | Package / Installer | Runtime & Notes |
| --- | --- | --- |
| **Windows 10 / 11** | `IG-Now_2.5.8_x64-setup.exe` (NSIS)<br>`IG-Now_2.5.8_x64_en-US.msi` (WiX) | Tauri v2 + Edge WebView2 (`downloadBootstrapper`; preinstalled on Windows 11) |
| **macOS 11+** | `IG-Now_2.5.8_universal.dmg`<br>`IG-Now_universal.app.tar.gz` | Tauri v2 Universal binary (`arm64` Apple Silicon + `x86_64` Intel); first run: right-click, then **Open** |
| **Linux (Universal)** | `IG-Now_2.5.8_amd64.AppImage` | Electron-for-Linux + Rust `ig-now-backend` portable x64 |
| **Linux (Packages)** | `IG-Now_2.5.8_amd64.deb`<br>`IG-Now-2.5.8-1.x86_64.rpm` | Native packages (`sudo apt install ./IG-Now_2.5.8_amd64.deb` / `sudo dnf install ./IG-Now-2.5.8-1.x86_64.rpm`) |

- **Verify Checksums:** Both `checksums.txt` and `SHA256SUMS.txt` are published with every release (`sha256sum -c checksums.txt` on macOS/Linux, or `Get-FileHash` in PowerShell on Windows).
- **Optional FFmpeg:** Having `ffmpeg` on `PATH` unlocks DASH H.264+AAC `.mp4` muxing, incompatible codec transcoding, WebP/AVIF/HEIC conversion, and `.m4a` extraction.

---

Crafted with care by [@benedictusrey](https://github.com/benedictusrey).

## Known limits

- `ignow://` links are set up by the `.deb` and `.rpm` packages, not by a plain AppImage.
- Removing the Windows MSI leaves the `ignow://` entry in the registry. The setup `.exe` removes it.
- Links are opened from the browser with the companion userscript. There is no packaged browser extension.
- A WebView2 app that starts while IG-Now is running can still begin at IG-Now's mixer level, because Windows saves one level for all of them.
- This version was not tested on macOS before release.
