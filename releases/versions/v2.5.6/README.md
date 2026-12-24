# IG-Now v2.5.6 release notes & provenance

Version **2.5.6**, prepared **2026-12-24** (`v2.5.5 -> v2.5.6`), resolving [issue #15](https://github.com/benedictusrey/IG-Now/issues/15) (borderless title bar with SVG minimize, maximize/restore, and close controls), [issue #14](https://github.com/benedictusrey/IG-Now/issues/14) (EarTrumpet-friendly stateful Windows Core Audio controller, smart on-screen audio detection, app-level mute with live peak meter, and Match IG / Dark Graphite / AMOLED Black themes), [issue #13](https://github.com/benedictusrey/IG-Now/issues/13) (toggleable corner photo download button), [issue #12](https://github.com/benedictusrey/IG-Now/issues/12) (built-in GitHub Releases updater with pure-Rust SHA-256 verification), and the [issue #10](https://github.com/benedictusrey/IG-Now/issues/10) follow-up (toggleable sidebar Following shortcut above Home). See `../versions.json` and `../../../RELEASE_NOTES.md`.

## Release Packaging

Gitignored installers for this release belong under `binaries/` alongside `checksums.txt` and `SHA256SUMS.txt`. The published `v2.5.6` GitHub Release merges locally built Windows (`.exe`, `.msi`) and Linux (`.AppImage`) artifacts with GitHub Actions macOS Universal (`.dmg`, `.app.tar.gz`) and Ubuntu `.deb`/`.rpm` packages, with authoritative SHA-256 digests in the release's `checksums.txt` and `SHA256SUMS.txt`.

## Verification Caveats
- macOS Universal (`.dmg`, `.app.tar.gz`) and Linux `.deb` / `.rpm` packages are built via `.github/workflows/release.yml` on GitHub Actions.
- `ig-now-backend` remains a Cargo `[[example]]` target (`src-tauri/src/backend_bin.rs`) with `autobins = false` so Tauri bundles only `IG-Now` on Windows and macOS.
- Server-side Instagram features (anonymous story views, fake read-receipt blocking, and account-gated Notes music creation) remain out of scope for safety and Meta policy compliance.
