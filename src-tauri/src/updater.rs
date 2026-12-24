//! Built-in GitHub Release update checker and SHA-256 verifier.
//! Reuses system `curl`/`curl.exe` with strict HTTPS-only flags and a compact
//! pure-Rust SHA-256 implementation so no extra crates are added.

use std::{
    cmp::Ordering,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Command,
};

use serde::{Deserialize, Serialize};

use crate::downloader::apply_no_window;

pub const LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/benedictusrey/IG-Now/releases/latest";
pub const RELEASES_PAGE_URL: &str = "https://github.com/benedictusrey/IG-Now/releases/latest";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseAsset {
    pub name: String,
    pub browser_download_url: String,
    pub size: u64,
    #[serde(default)]
    pub digest: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub notes_summary: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub expected_sha256: Option<String>,
    pub checksums_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedUpdate {
    pub path: String,
    pub sha256: String,
    pub verified: bool,
}

fn parse_semver_parts(raw: &str) -> (u64, u64, u64) {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next().unwrap_or(trimmed);
    let mut parts = core.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

pub fn compare_semver(current: &str, candidate: &str) -> Ordering {
    parse_semver_parts(current).cmp(&parse_semver_parts(candidate))
}

pub fn is_allowed_update_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.contains(['\r', '\n', ' ']) {
        return false;
    }
    lower.starts_with("https://github.com/benedictusrey/ig-now/releases/")
        || lower.starts_with("https://api.github.com/repos/benedictusrey/ig-now/releases/")
        || lower.starts_with("https://objects.githubusercontent.com/")
        || lower.starts_with("https://release-assets.githubusercontent.com/")
}

pub fn current_platform_key() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

pub fn select_release_asset<'a>(
    assets: &'a [ReleaseAsset],
    platform: &str,
) -> Option<&'a ReleaseAsset> {
    let match_primary = |name: &str| match platform {
        "windows" => name.ends_with("_x64-setup.exe"),
        "macos" => name.ends_with("_universal.dmg"),
        "linux" => name.ends_with("_amd64.AppImage"),
        _ => false,
    };
    let match_fallback = |name: &str| match platform {
        "windows" => name.ends_with("_x64_en-US.msi"),
        "linux" => name.ends_with("_amd64.deb"),
        _ => false,
    };
    assets
        .iter()
        .find(|a| match_primary(&a.name))
        .or_else(|| assets.iter().find(|a| match_fallback(&a.name)))
}

pub fn parse_checksum_for_asset(manifest: &str, asset_name: &str) -> Option<String> {
    let target = asset_name.trim();
    for line in manifest.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let hash = parts.next()?;
        let name = parts.next()?;
        let clean_name = name.trim_start_matches('*');
        if clean_name == target && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn clean_digest(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    let hex = s.strip_prefix("sha256:").unwrap_or(s);
    if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(hex.to_ascii_lowercase())
    } else {
        None
    }
}

fn summarize_release_notes(body: &str) -> String {
    let lines: Vec<&str> = body
        .lines()
        .map(str::trim)
        .filter(|l| {
            !l.is_empty() && !l.starts_with('#') && !l.starts_with("---") && !l.starts_with('<')
        })
        .take(5)
        .collect();
    let joined = lines.join("\n");
    if joined.chars().count() > 420 {
        format!("{}...", joined.chars().take(417).collect::<String>())
    } else {
        joined
    }
}

pub fn parse_release_json(
    raw: &str,
    current_version: &str,
    platform: &str,
) -> Result<UpdateCheckResult, String> {
    let val: serde_json::Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let latest_tag = val
        .get("tag_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "GitHub release response is missing tag_name.".to_string())?;
    let release_url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .filter(|u| is_allowed_update_url(u))
        .unwrap_or(RELEASES_PAGE_URL)
        .to_string();
    let notes_summary =
        summarize_release_notes(val.get("body").and_then(|v| v.as_str()).unwrap_or(""));

    let mut assets = Vec::new();
    if let Some(arr) = val.get("assets").and_then(|v| v.as_array()) {
        for item in arr {
            let Some(name) = item.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(url) = item.get("browser_download_url").and_then(|v| v.as_str()) else {
                continue;
            };
            if !is_allowed_update_url(url) {
                continue;
            }
            assets.push(ReleaseAsset {
                name: name.to_string(),
                browser_download_url: url.to_string(),
                size: item.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                digest: item
                    .get("digest")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string),
            });
        }
    }

    let chosen = select_release_asset(&assets, platform);
    let checksums_url = assets
        .iter()
        .find(|a| a.name == "checksums.txt" || a.name == "SHA256SUMS.txt")
        .map(|a| a.browser_download_url.clone());

    let latest_version = latest_tag.trim().trim_start_matches(['v', 'V']).to_string();
    let has_update = compare_semver(current_version, &latest_version) == Ordering::Less;

    Ok(UpdateCheckResult {
        current_version: current_version.trim_start_matches(['v', 'V']).to_string(),
        latest_version,
        has_update,
        release_url,
        notes_summary,
        asset_name: chosen.map(|a| a.name.clone()),
        asset_url: chosen.map(|a| a.browser_download_url.clone()),
        asset_size: chosen.map(|a| a.size),
        expected_sha256: chosen.and_then(|a| clean_digest(a.digest.as_deref())),
        checksums_url,
    })
}

fn curl_fetch_text(url: &str, max_time_secs: u32) -> Result<String, String> {
    if !is_allowed_update_url(url) {
        return Err("Blocked disallowed update URL.".to_string());
    }
    let curl = if cfg!(windows) { "curl.exe" } else { "curl" };
    let mut cmd = Command::new(curl);
    apply_no_window(&mut cmd);
    let output = cmd
        .args([
            "--fail",
            "--location",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-redirs",
            "5",
            "--silent",
            "--show-error",
            "--connect-timeout",
            "8",
            "--max-time",
            &max_time_secs.to_string(),
            "--user-agent",
            concat!("IG-Now/", env!("CARGO_PKG_VERSION")),
            "--header",
            "Accept: application/vnd.github+json",
            url,
        ])
        .output()
        .map_err(|e| format!("Unable to start {curl}: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Update check failed: {}", stderr.trim()));
    }
    String::from_utf8(output.stdout).map_err(|e| e.to_string())
}

fn curl_download_file(url: &str, target: &Path) -> Result<(), String> {
    if !is_allowed_update_url(url) {
        return Err("Blocked disallowed update download URL.".to_string());
    }
    let curl = if cfg!(windows) { "curl.exe" } else { "curl" };
    let mut cmd = Command::new(curl);
    apply_no_window(&mut cmd);
    let output = cmd
        .args([
            "--fail",
            "--location",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-redirs",
            "5",
            "--silent",
            "--show-error",
            "--connect-timeout",
            "15",
            "--max-time",
            "300",
            "--user-agent",
            concat!("IG-Now/", env!("CARGO_PKG_VERSION")),
            "--output",
        ])
        .arg(target)
        .arg(url)
        .output()
        .map_err(|e| format!("Unable to start {curl}: {e}"))?;
    if !output.status.success() {
        let _ = fs::remove_file(target);
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Update download failed: {}", stderr.trim()));
    }
    Ok(())
}

pub fn check_for_updates(current_version: &str) -> Result<UpdateCheckResult, String> {
    let raw = curl_fetch_text(LATEST_RELEASE_API, 15)?;
    let mut result = parse_release_json(&raw, current_version, current_platform_key())?;
    if result.has_update && result.expected_sha256.is_none() {
        if let (Some(manifest_url), Some(asset_name)) = (
            result.checksums_url.as_deref(),
            result.asset_name.as_deref(),
        ) {
            if let Ok(manifest) = curl_fetch_text(manifest_url, 15) {
                result.expected_sha256 = parse_checksum_for_asset(&manifest, asset_name);
            }
        }
    }
    Ok(result)
}

pub fn download_verified_update(
    asset_url: &str,
    asset_name: &str,
    expected_sha256: Option<&str>,
    checksums_url: Option<&str>,
    updates_dir: &Path,
) -> Result<DownloadedUpdate, String> {
    let safe_name = Path::new(asset_name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty() && !n.contains(".."))
        .ok_or_else(|| "Invalid update file name.".to_string())?;
    if !is_allowed_update_url(asset_url) {
        return Err("Blocked disallowed update download URL.".to_string());
    }

    let expected = match clean_digest(expected_sha256) {
        Some(h) => Some(h),
        None => match checksums_url {
            Some(url) => {
                let manifest = curl_fetch_text(url, 15)?;
                parse_checksum_for_asset(&manifest, safe_name)
            }
            None => None,
        },
    }
    .ok_or_else(|| {
        "Refusing update install: missing SHA-256 checksum for this release asset.".to_string()
    })?;

    fs::create_dir_all(updates_dir).map_err(|e| e.to_string())?;
    let target: PathBuf = updates_dir.join(safe_name);
    let tmp: PathBuf = updates_dir.join(format!("{safe_name}.download"));
    let _ = fs::remove_file(&tmp);

    curl_download_file(asset_url, &tmp)?;
    let actual = match sha256_file_hex(&tmp) {
        Ok(h) => h,
        Err(err) => {
            let _ = fs::remove_file(&tmp);
            return Err(err);
        }
    };
    if actual != expected {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "SHA-256 mismatch for {safe_name}: expected {expected}, got {actual}."
        ));
    }
    crate::downloader::replace_file_atomically(&tmp, &target)?;
    #[cfg(unix)]
    if safe_name.ends_with(".AppImage") {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(&target) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = fs::set_permissions(&target, perms);
        }
    }
    Ok(DownloadedUpdate {
        path: target.to_string_lossy().into_owned(),
        sha256: actual,
        verified: true,
    })
}

// Minimal pure-Rust FIPS 180-4 SHA-256 so updater verification adds zero crates.
const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

struct Sha256 {
    h: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Sha256 {
    fn new() -> Self {
        Self {
            h: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                0x5be0cd19,
            ],
            buf: [0; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for (i, chunk) in block.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K256[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, val) in self.h.iter_mut().zip([a, b, c, d, e, f, g, h]) {
            *slot = slot.wrapping_add(val);
        }
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        let mut chunks = data.chunks_exact(64);
        for chunk in &mut chunks {
            let block: &[u8; 64] = chunk.try_into().unwrap();
            self.compress(block);
        }
        let rem = chunks.remainder();
        if !rem.is_empty() {
            self.buf[..rem.len()].copy_from_slice(rem);
            self.buf_len = rem.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        self.compress(&block);
        let mut out = String::with_capacity(64);
        for word in self.h {
            out.push_str(&format!("{word:08x}"));
        }
        out
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher.finalize_hex()
}

pub fn sha256_file_hex(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize_hex())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn semver_url_allowlist_asset_selection_and_checksum_parsing() {
        assert_eq!(compare_semver("2.5.5", "v2.5.6"), Ordering::Less);
        assert_eq!(compare_semver("v2.5.6", "2.5.6"), Ordering::Equal);
        assert_eq!(compare_semver("2.10.0", "2.9.9"), Ordering::Greater);

        assert!(is_allowed_update_url(
            "https://github.com/benedictusrey/IG-Now/releases/download/v2.5.6/IG-Now_2.5.6_x64-setup.exe"
        ));
        assert!(is_allowed_update_url(
            "https://release-assets.githubusercontent.com/github-production-release-asset/1323524194/asset"
        ));
        assert!(!is_allowed_update_url(
            "http://release-assets.githubusercontent.com/github-production-release-asset/1323524194/asset"
        ));
        assert!(!is_allowed_update_url(
            "http://github.com/benedictusrey/IG-Now/releases/latest"
        ));
        assert!(!is_allowed_update_url(
            "https://evil.example/IG-Now_2.5.6_x64-setup.exe"
        ));

        let sample = r##"{
            "tag_name": "v2.5.6",
            "html_url": "https://github.com/benedictusrey/IG-Now/releases/tag/v2.5.6",
            "body": "# IG-Now v2.5.6\n\n- Added Settings modal\n- Fixed Reel mute bug",
            "assets": [
                {"name": "IG-Now_2.5.6_x64-setup.exe", "browser_download_url": "https://github.com/benedictusrey/IG-Now/releases/download/v2.5.6/IG-Now_2.5.6_x64-setup.exe", "size": 100, "digest": "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"},
                {"name": "IG-Now_2.5.6_universal.dmg", "browser_download_url": "https://github.com/benedictusrey/IG-Now/releases/download/v2.5.6/IG-Now_2.5.6_universal.dmg", "size": 200},
                {"name": "IG-Now_2.5.6_amd64.AppImage", "browser_download_url": "https://github.com/benedictusrey/IG-Now/releases/download/v2.5.6/IG-Now_2.5.6_amd64.AppImage", "size": 300},
                {"name": "checksums.txt", "browser_download_url": "https://github.com/benedictusrey/IG-Now/releases/download/v2.5.6/checksums.txt", "size": 64}
            ]
        }"##;
        let win = parse_release_json(sample, "2.5.5", "windows").expect("parsed win");
        assert!(win.has_update);
        assert_eq!(
            win.asset_name.as_deref(),
            Some("IG-Now_2.5.6_x64-setup.exe")
        );
        assert_eq!(
            win.expected_sha256.as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );

        let linux = parse_release_json(sample, "2.5.5", "linux").expect("parsed linux");
        assert_eq!(
            linux.asset_name.as_deref(),
            Some("IG-Now_2.5.6_amd64.AppImage")
        );

        let manifest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  IG-Now_2.5.6_amd64.AppImage\n";
        assert_eq!(
            parse_checksum_for_asset(manifest, "IG-Now_2.5.6_amd64.AppImage").as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
    }
}
