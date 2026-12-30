# IG-Now v2.5.8

IG-Now now has its own audio engine, opens Instagram links, and lets you choose what closing does.

## New

- **Own audio engine ([#16](https://github.com/benedictusrey/IG-Now/issues/16)):** Windows Volume Mixer shows one **IG-Now** entry that really controls its sound. Your volume and mute are saved for each output device, separately from other WebView2 apps.
- **Open Instagram links ([#17](https://github.com/benedictusrey/IG-Now/issues/17)):** Press `Ctrl/Cmd+L` to paste a link, or open `ignow://` links from anywhere. An optional [browser userscript](https://github.com/benedictusrey/IG-Now/blob/main/docs/open-in-ignow.user.js) sends Instagram pages to the app.
- **Quit shortcut ([#19](https://github.com/benedictusrey/IG-Now/issues/19)):** `Ctrl/Cmd+Q` quits from any page and from the Downloader. More shortcuts are listed under **How to IG-Now** in the tray menu.
- **Keep running in background ([#20](https://github.com/benedictusrey/IG-Now/issues/20)):** Turn it off in **Settings > General** and closing the window quits IG-Now completely.
- **Sound on by default:** New installs start videos with sound, and your last mute choice is remembered.

## Fixed

- The **Following** button is back in the sidebar after Instagram changed its layout.
- **Show corner download button** applies at once when you turn it on.
- Instagram's mute button stays in step with IG-Now, in every language.
- Links opened at the same moment start one IG-Now, not two.
- Linux updates offer the package type you installed.
- Linux packages no longer contain files that every user on the computer can change.

## Good to know

- **Windows:** The first launch after updating starts at 100% volume, unmuted. Set your level again if you had changed it.
- **Windows MSI:** Uninstalling can leave the `ignow://` link registration behind. The setup `.exe` removes it.
- **Linux AppImage:** `ignow://` links need the `.deb` or `.rpm`. `Ctrl+L` works everywhere.
- **macOS:** This version has passed automated tests but has not been tried by hand. Please report anything odd.

## Download

| Platform | File |
| --- | --- |
| **Windows 10 / 11** | `IG-Now_2.5.8_x64-setup.exe` or `IG-Now_2.5.8_x64_en-US.msi` |
| **macOS 11+** | `IG-Now_2.5.8_universal.dmg` (first run: right-click, then **Open**) |
| **Linux, portable** | `IG-Now_2.5.8_amd64.AppImage` |
| **Debian / Ubuntu** | `IG-Now_2.5.8_amd64.deb` |
| **Fedora / RHEL** | `IG-Now-2.5.8-1.x86_64.rpm` |

Check your download against `checksums.txt`.

## Thank you

These community members raised the issues and suggested the ideas behind v2.5.8:

<a href="https://github.com/l6889l"><img alt="Issues #16, #17: @l6889l" src="https://img.shields.io/badge/issues%20%2316%20%2317-%40l6889l-e1306c?style=flat-square&logo=github"/></a> <a href="https://github.com/khewweifeng"><img alt="Issues #19, #20: @khewweifeng" src="https://img.shields.io/badge/issues%20%2319%20%2320-%40khewweifeng-4285f4?style=flat-square&logo=github"/></a>

- **@l6889l** reported the Volume Mixer problem and suggested opening Instagram links in the app.
- **@khewweifeng** suggested the quit shortcut, the longer shortcut list and the background setting.

Have an idea or found a bug? [Open an issue](https://github.com/benedictusrey/IG-Now/issues/new).
