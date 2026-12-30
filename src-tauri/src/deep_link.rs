//! Strict `ignow://` and `instagram.com` deep-link parser and Windows HKCU
//! per-user protocol registration (`ignow://` -> IG-Now, zero admin/UAC).

use tauri::Url;

const SHORTHAND_ROUTES: &[&str] = &["reel", "reels", "p", "tv", "stories", "explore", "direct"];
const MAX_DEEP_LINK_LEN: usize = 2048;

fn has_forbidden_chars(raw: &str) -> bool {
    if raw.is_empty()
        || raw.len() > MAX_DEEP_LINK_LEN
        || raw.contains('\\')
        || raw.chars().any(char::is_whitespace)
        || raw.chars().any(char::is_control)
    {
        return true;
    }
    let lower = raw.to_ascii_lowercase();
    lower.contains("%5c") || lower.contains("%00") || lower.contains("%0a") || lower.contains("%0d")
}

fn is_forbidden_instagram_path(path: &str) -> bool {
    if path.starts_with("//") {
        return true;
    }
    let lower = path.to_ascii_lowercase();
    lower == "/linkshim"
        || lower.starts_with("/linkshim/")
        || lower == "/l.php"
        || lower.starts_with("/l.php/")
}

fn is_allowed_instagram_host(host: &str) -> bool {
    matches!(
        host,
        "instagram.com" | "www.instagram.com" | "m.instagram.com"
    )
}

fn normalize_https_instagram_url(raw: &str) -> Option<String> {
    if has_forbidden_chars(raw) {
        return None;
    }
    let parsed = Url::parse(raw).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.port().is_some() {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !is_allowed_instagram_host(&host) {
        return None;
    }
    if is_forbidden_instagram_path(parsed.path()) {
        return None;
    }
    let mut out = format!("https://www.instagram.com{}", parsed.path());
    if let Some(q) = parsed.query() {
        out.push('?');
        out.push_str(q);
    }
    if let Some(f) = parsed.fragment() {
        out.push('#');
        out.push_str(f);
    }
    Some(out)
}

/// Normalizes a trusted `https://(www.|m.)instagram.com/...` or `ignow://...` link
/// into a canonical `https://www.instagram.com/...` URL. Returns `None` for any
/// non-Instagram, non-HTTPS, open-redirect shim, malformed, or unsafe input.
pub fn parse_instagram_deep_link(raw: &str) -> Option<String> {
    if has_forbidden_chars(raw) {
        return None;
    }
    let parsed = Url::parse(raw).ok()?;
    match parsed.scheme() {
        "https" => normalize_https_instagram_url(raw),
        "ignow" => {
            if !parsed.username().is_empty()
                || parsed.password().is_some()
                || parsed.port().is_some()
            {
                return None;
            }
            let host = parsed.host_str()?.to_ascii_lowercase();
            if host == "open" {
                let candidate = parsed
                    .query_pairs()
                    .find(|(k, _)| k.eq_ignore_ascii_case("url"))
                    .map(|(_, v)| v.into_owned())?;
                return normalize_https_instagram_url(&candidate);
            }
            // `ignow://` typed in front of a full link: "https" is read as the host.
            if host == "https" && parsed.path().starts_with("//") {
                let mut rebuilt = format!("https:{}", parsed.path());
                if let Some(q) = parsed.query() {
                    rebuilt.push('?');
                    rebuilt.push_str(q);
                }
                if let Some(f) = parsed.fragment() {
                    rebuilt.push('#');
                    rebuilt.push_str(f);
                }
                return normalize_https_instagram_url(&rebuilt);
            }
            if is_allowed_instagram_host(&host) {
                let mut rebuilt = format!("https://www.instagram.com{}", parsed.path());
                if let Some(q) = parsed.query() {
                    rebuilt.push('?');
                    rebuilt.push_str(q);
                }
                if let Some(f) = parsed.fragment() {
                    rebuilt.push('#');
                    rebuilt.push_str(f);
                }
                return normalize_https_instagram_url(&rebuilt);
            }
            if SHORTHAND_ROUTES.contains(&host.as_str()) {
                let mut rebuilt = format!("https://www.instagram.com/{host}{}", parsed.path());
                if let Some(q) = parsed.query() {
                    rebuilt.push('?');
                    rebuilt.push_str(q);
                }
                if let Some(f) = parsed.fragment() {
                    rebuilt.push('#');
                    rebuilt.push_str(f);
                }
                return normalize_https_instagram_url(&rebuilt);
            }
            None
        }
        _ => None,
    }
}

pub fn extract_deep_link_from_args<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .find_map(|arg| parse_instagram_deep_link(arg.as_ref()))
}

fn clean_windows_exe_path(exe_path: &str) -> Option<String> {
    let cleaned = if let Some(unc) = exe_path
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| exe_path.strip_prefix(r"\\?\unc\"))
    {
        format!(r"\\{unc}")
    } else {
        exe_path
            .strip_prefix(r"\\?\")
            .unwrap_or(exe_path)
            .to_string()
    };
    if cleaned.is_empty() || cleaned.contains('"') || cleaned.chars().any(char::is_control) {
        return None;
    }
    Some(cleaned)
}

pub fn windows_protocol_command(exe_path: &str) -> Option<String> {
    let clean = clean_windows_exe_path(exe_path)?;
    Some(format!("\"{clean}\" \"%1\""))
}

/// The program in a registered open command: `"<program>" "%1"`.
#[cfg(any(windows, test))]
fn command_program(command: &str) -> Option<&str> {
    command
        .strip_prefix('"')?
        .split_once('"')
        .map(|(exe, _)| exe)
}

/// Whether this copy may own `ignow://`. A build folder never does, and a second
/// copy does not take the links away from another one that still exists.
#[cfg(any(windows, test))]
fn should_register(existing_command: Option<&str>, exe: &str, existing_exe_exists: bool) -> bool {
    let lower = exe.to_ascii_lowercase();
    if lower.contains(r"\target\release\") || lower.contains(r"\target\debug\") {
        return false;
    }
    match existing_command.and_then(command_program) {
        Some(owner) => owner.eq_ignore_ascii_case(exe) || !existing_exe_exists,
        None => true,
    }
}

/// Registers `ignow://` under `HKCU\Software\Classes\ignow` (per-user, no UAC)
/// so clicking `ignow://` links in browsers launches or forwards to IG-Now.
#[cfg(windows)]
pub fn register_windows_url_protocol() {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyW, RegGetValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, REG_SZ,
        RRF_RT_REG_SZ,
    };

    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe_str = exe.to_string_lossy().into_owned();
    let lower = exe_str.to_ascii_lowercase();
    if lower.contains("\\deps\\") || !lower.ends_with(".exe") {
        return;
    }
    let Some(clean_exe) = clean_windows_exe_path(&exe_str) else {
        return;
    };
    let Some(cmd_val) = windows_protocol_command(&clean_exe) else {
        return;
    };

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    unsafe fn set_reg_sz(subkey: &str, name: Option<&str>, value: &str) {
        let subkey_w = to_wide(subkey);
        let mut hkey = HKEY::default();
        if RegCreateKeyW(HKEY_CURRENT_USER, PCWSTR(subkey_w.as_ptr()), &mut hkey).is_err() {
            return;
        }
        let val_w = to_wide(value);
        let val_bytes = std::slice::from_raw_parts(val_w.as_ptr() as *const u8, val_w.len() * 2);
        let name_w = name.map(to_wide);
        let name_ptr = name_w
            .as_ref()
            .map(|w| PCWSTR(w.as_ptr()))
            .unwrap_or(PCWSTR::null());
        let _ = RegSetValueExW(hkey, name_ptr, None, REG_SZ, Some(val_bytes));
        let _ = RegCloseKey(hkey);
    }

    fn registered_command() -> Option<String> {
        let key = to_wide(r"Software\Classes\ignow\shell\open\command");
        let mut text = [0u16; 2048];
        let mut bytes = std::mem::size_of_val(&text) as u32;
        let read = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR::null(),
                RRF_RT_REG_SZ,
                None,
                Some(text.as_mut_ptr().cast()),
                Some(&mut bytes),
            )
        };
        if read.is_err() {
            return None;
        }
        let end = text.iter().position(|c| *c == 0)?;
        Some(String::from_utf16_lossy(&text[..end]))
    }

    let existing = registered_command();
    let owner_exists = existing
        .as_deref()
        .and_then(command_program)
        .is_some_and(|owner| std::path::Path::new(owner).is_file());
    if !should_register(existing.as_deref(), &clean_exe, owner_exists) {
        return;
    }

    let icon_val = format!("{clean_exe},0");
    unsafe {
        set_reg_sz(r"Software\Classes\ignow", None, "URL:IG-Now Protocol");
        set_reg_sz(r"Software\Classes\ignow", Some("URL Protocol"), "");
        set_reg_sz(r"Software\Classes\ignow\DefaultIcon", None, &icon_val);
        set_reg_sz(r"Software\Classes\ignow\shell\open\command", None, &cmd_val);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_instagram_and_ignow_deep_links() {
        assert_eq!(
            parse_instagram_deep_link("https://www.instagram.com/reel/ABC123/?igsh=xyz"),
            Some("https://www.instagram.com/reel/ABC123/?igsh=xyz".to_string())
        );
        assert_eq!(
            parse_instagram_deep_link("https://instagram.com/p/XYZ99/"),
            Some("https://www.instagram.com/p/XYZ99/".to_string())
        );
        assert_eq!(
            parse_instagram_deep_link(
                "ignow://open?url=https%3A%2F%2Fwww.instagram.com%2Freel%2FABC123%2F"
            ),
            Some("https://www.instagram.com/reel/ABC123/".to_string())
        );
        assert_eq!(
            parse_instagram_deep_link("ignow://www.instagram.com/nasa/"),
            Some("https://www.instagram.com/nasa/".to_string())
        );
        assert_eq!(
            parse_instagram_deep_link("ignow://reel/ABC123"),
            Some("https://www.instagram.com/reel/ABC123".to_string())
        );
        assert_eq!(
            parse_instagram_deep_link("ignow://p/XYZ99"),
            Some("https://www.instagram.com/p/XYZ99".to_string())
        );
        assert_eq!(
            parse_instagram_deep_link("https://m.instagram.com/reel/Mob1/"),
            Some("https://www.instagram.com/reel/Mob1/".to_string())
        );
        assert_eq!(
            parse_instagram_deep_link(
                "ignow://open?url=https%3A%2F%2Fm.instagram.com%2Fp%2FMob2%2F"
            ),
            Some("https://www.instagram.com/p/Mob2/".to_string())
        );
    }

    /// `ignow://` typed in front of a copied link. Browsers drop the second colon.
    #[test]
    fn accepts_ignow_in_front_of_a_full_link() {
        let want =
            "https://www.instagram.com/p/DhIkuF7jyim/?utm_source=ig_web_copy_link&fqnt=NTc4MQ==";
        let tail = "www.instagram.com/p/DhIkuF7jyim/?utm_source=ig_web_copy_link&fqnt=NTc4MQ==";
        for prefix in ["ignow://https://", "ignow://https//", "IGNOW://HTTPS://"] {
            assert_eq!(
                parse_instagram_deep_link(&format!("{prefix}{tail}")).as_deref(),
                Some(want),
                "{prefix}"
            );
        }
        for bad in [
            "ignow://https://evil.com/p/ABC",
            "ignow://https//evil.com/p/ABC",
            "ignow://https://www.instagram.com@evil.com/p/ABC",
            "ignow://https://user:pass@www.instagram.com/p/ABC/",
            "ignow://https://www.instagram.com:8443/p/ABC/",
            "ignow://https://www.instagram.com//evil.com/p",
            "ignow://https://www.instagram.com/linkshim/?u=https://evil.com",
            "ignow://http://www.instagram.com/p/ABC/",
            "ignow://https/www.instagram.com/p/ABC/",
            "ignow://https",
        ] {
            assert_eq!(parse_instagram_deep_link(bad), None, "{bad}");
        }
    }

    #[test]
    fn rejects_non_instagram_and_malformed_deep_links() {
        let overlong = format!("https://www.instagram.com/reel/{}", "a".repeat(2060));
        for bad in [
            "",
            "https://evil.com/p/ABC",
            "http://www.instagram.com/p/ABC/",
            "ignow://evil.com/p/ABC",
            "ignow://open?url=https://evil.com/@instagram.com",
            r"ignow://open?url=https://www.instagram.com\@evil.com/",
            "ignow://javascript:alert(1)",
            "ignow://open?url=file:///etc/passwd",
            "https://www.instagram.com:8443/p/ABC/",
            "https://user:pass@www.instagram.com/p/ABC/",
            "https://www.instagram.com/p/ABC/ trailing",
            "ignow://open?url=https://www.instagram.com/p/ABC/\r\nX-Test:1",
            "https://www.instagram.com/linkshim/?u=https://evil.com",
            "https://www.instagram.com/l.php?u=https://evil.com",
            "ignow://open?url=https%3A%2F%2Fwww.instagram.com%2Flinkshim%2F%3Fu%3Dhttps%3A%2F%2Fevil.com",
            "ignow://www.instagram.com//evil.com/phish",
            "https://www.instagram.com//evil.com/",
            "https://www.instagram.com/reel/A%5CB/",
            "https://www.instagram.com/reel/A%0d%0aB/",
            "https://www.instagram.com/reel/A%00B/",
            "ignow://open?url=ignow%3A%2F%2Freel%2FABC",
            overlong.as_str(),
        ] {
            assert_eq!(
                parse_instagram_deep_link(bad),
                None,
                "must reject unsafe deep link: {bad:?}"
            );
        }
    }

    #[test]
    fn windows_protocol_command_strips_verbatim_prefix_and_rejects_unsafe_paths() {
        assert_eq!(
            windows_protocol_command(r"C:\Program Files\IG-Now\IG-Now.exe").as_deref(),
            Some("\"C:\\Program Files\\IG-Now\\IG-Now.exe\" \"%1\"")
        );
        assert_eq!(
            windows_protocol_command(r"\\?\C:\Program Files\IG-Now\IG-Now.exe").as_deref(),
            Some("\"C:\\Program Files\\IG-Now\\IG-Now.exe\" \"%1\"")
        );
        assert_eq!(
            windows_protocol_command(r"\\?\UNC\fileserver\share\IG-Now.exe").as_deref(),
            Some("\"\\\\fileserver\\share\\IG-Now.exe\" \"%1\"")
        );
        assert_eq!(windows_protocol_command("C:\\Bad\"Quote\\IG-Now.exe"), None);
        assert_eq!(windows_protocol_command("C:\\Bad\nLine\\IG-Now.exe"), None);
    }

    #[test]
    fn ignow_links_stay_with_the_installed_app() {
        const APP: &str = r"C:\Apps\IG-Now\IG-Now.exe";
        assert!(should_register(None, APP, false));
        assert!(should_register(
            Some(r#""C:\Gone\IG-Now.exe" "%1""#),
            APP,
            false
        ));
        assert!(!should_register(
            Some(r#""C:\Other\IG-Now.exe" "%1""#),
            APP,
            true
        ));
        assert!(should_register(
            Some(r#""c:\apps\ig-now\IG-Now.exe" "%1""#),
            APP,
            true
        ));
        assert!(!should_register(
            None,
            r"D:\src\target\release\IG-Now.exe",
            false
        ));
        assert!(!should_register(
            None,
            r"D:\src\target\debug\IG-Now.exe",
            false
        ));
    }

    #[test]
    fn the_registered_program_is_read_from_the_open_command() {
        assert_eq!(
            command_program(r#""C:\Program Files\IG-Now\IG-Now.exe" "%1""#),
            Some(r"C:\Program Files\IG-Now\IG-Now.exe")
        );
        assert_eq!(command_program("garbage"), None);
    }
}
