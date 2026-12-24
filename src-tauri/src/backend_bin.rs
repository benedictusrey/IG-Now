use std::{
    fs,
    io::{self, BufRead, Read, Write},
    path::Path,
};

use ig_now_lib::{
    build_target_path, carousel_slide_stem, compute_centered_work_area_frame, downloader,
    fetch_audio_only_to_path, fetch_media_with_fallbacks, media_detect, sanitize_header_value,
    sanitize_path_segment, settings, single_selection_file_stem, updater, zoom,
};
use serde_json::{json, Value};

const DEFAULT_UA: &str =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

fn opt_str<'a>(params: &'a Value, key: &str) -> Option<&'a str> {
    params.get(key).and_then(|v| v.as_str())
}

fn opt_u64(params: &Value, key: &str) -> Option<u64> {
    params.get(key).and_then(|v| v.as_u64())
}

fn opt_f64(params: &Value, key: &str) -> Option<f64> {
    params.get(key).and_then(|v| v.as_f64())
}

fn opt_bool(params: &Value, key: &str) -> Option<bool> {
    params.get(key).and_then(|v| v.as_bool())
}

fn classify_kind_json(kind: media_detect::DetectedMediaKind) -> Value {
    match kind {
        media_detect::DetectedMediaKind::VideoMp4 => json!({ "kind": "video", "ext": "mp4" }),
        media_detect::DetectedMediaKind::VideoWebm => json!({ "kind": "video", "ext": "webm" }),
        media_detect::DetectedMediaKind::Image(img) => json!({
            "kind": "image",
            "ext": img.ext,
            "isLosslessOrAlpha": img.is_lossless_or_alpha
        }),
        media_detect::DetectedMediaKind::HtmlOrText => json!({ "kind": "html_or_text" }),
        media_detect::DetectedMediaKind::Unknown => json!({ "kind": "unknown" }),
    }
}

pub fn handle_op(op: &str, params: &Value) -> Result<Value, String> {
    match op {
        "ping" => Ok(json!({ "version": env!("CARGO_PKG_VERSION") })),
        "find_ffmpeg" => Ok(json!(
            downloader::find_ffmpeg_binary().map(|p| p.to_string_lossy().into_owned())
        )),
        "shortcode_from_url" => {
            let input = opt_str(params, "url").unwrap_or("");
            Ok(json!(downloader::shortcode_from_url(input)))
        }
        "shortcode_to_media_id" => {
            let code = opt_str(params, "shortcode").unwrap_or("");
            Ok(json!(downloader::shortcode_to_media_id(code)))
        }
        "media_id_to_shortcode" => {
            let id = opt_str(params, "mediaId").unwrap_or("");
            Ok(json!(downloader::media_id_to_shortcode(id)))
        }
        "strip_media_range_params" => {
            let url = opt_str(params, "url").unwrap_or("");
            Ok(json!(downloader::strip_media_range_params(url)))
        }
        "sanitize_path_segment" => {
            let raw = opt_str(params, "raw").unwrap_or("");
            Ok(json!(sanitize_path_segment(raw)))
        }
        "build_target_path" => {
            let base =
                opt_str(params, "baseDir").ok_or_else(|| "baseDir is required".to_string())?;
            let media_type = opt_str(params, "mediaType").unwrap_or("image");
            let subfolder = opt_str(params, "subfolder");
            let file_stem = opt_str(params, "fileStem");
            let timestamp_ms = opt_u64(params, "timestampMs").unwrap_or(0) as u128;
            let target =
                build_target_path(base.into(), media_type, subfolder, file_stem, timestamp_ms);
            Ok(json!(target.to_string_lossy().into_owned()))
        }
        "build_filename_stem" => {
            let username = opt_str(params, "username").unwrap_or("");
            let taken_at = opt_str(params, "takenAt").unwrap_or("");
            let shortcode = opt_str(params, "shortcode").unwrap_or("");
            Ok(json!(downloader::build_source_filename_stem(
                username, taken_at, shortcode
            )))
        }
        "carousel_slide_stem" => {
            let base = opt_str(params, "base").unwrap_or("");
            let index = opt_u64(params, "itemIndex").unwrap_or(0) as usize;
            let count = opt_u64(params, "itemCount").unwrap_or(1) as usize;
            Ok(json!(carousel_slide_stem(base, index, count)))
        }
        "single_selection_file_stem" => {
            let username = opt_str(params, "username").unwrap_or("");
            let taken_at = opt_str(params, "takenAt").unwrap_or("");
            let shortcode = opt_str(params, "shortcode").unwrap_or("");
            let index = opt_u64(params, "itemIndex").unwrap_or(0) as usize;
            let count = opt_u64(params, "itemCount").unwrap_or(1) as usize;
            Ok(json!(single_selection_file_stem(
                username, taken_at, shortcode, index, count
            )))
        }
        "format_caption" => {
            let post_val = params
                .get("post")
                .ok_or_else(|| "post is required".to_string())?;
            let post: downloader::InspectedPost =
                serde_json::from_value(post_val.clone()).map_err(|e| e.to_string())?;
            Ok(json!(downloader::format_caption_document(&post)))
        }
        "build_metadata_json" => {
            let post_val = params
                .get("post")
                .ok_or_else(|| "post is required".to_string())?;
            let post: downloader::InspectedPost =
                serde_json::from_value(post_val.clone()).map_err(|e| e.to_string())?;
            Ok(json!(downloader::build_metadata_json(&post)?))
        }
        "step_zoom" => {
            let current = opt_f64(params, "current").unwrap_or(zoom::DEFAULT_ZOOM);
            let action = zoom::parse_action(opt_str(params, "action").unwrap_or("get"))?;
            Ok(json!(zoom::step_zoom(current, action)))
        }
        "compute_frame" => {
            let frame = compute_centered_work_area_frame(
                params.get("workX").and_then(|v| v.as_i64()).unwrap_or(0) as i32,
                params.get("workY").and_then(|v| v.as_i64()).unwrap_or(0) as i32,
                opt_u64(params, "workWidth").unwrap_or(1920) as u32,
                opt_u64(params, "workHeight").unwrap_or(1080) as u32,
                opt_u64(params, "overheadWidth").unwrap_or(0) as u32,
                opt_u64(params, "overheadHeight").unwrap_or(0) as u32,
                opt_f64(params, "scale").unwrap_or(1.0),
                opt_f64(params, "defaultWidth").unwrap_or(1588.0),
                opt_f64(params, "defaultHeight").unwrap_or(1025.0),
                opt_f64(params, "minWidth").unwrap_or(900.0),
                opt_f64(params, "minHeight").unwrap_or(680.0),
            );
            serde_json::to_value(frame).map_err(|e| e.to_string())
        }
        "classify_media_file" => {
            let path = opt_str(params, "path").ok_or_else(|| "path is required".to_string())?;
            let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
            let mut buf = [0_u8; 64];
            let n = file.read(&mut buf).map_err(|e| e.to_string())?;
            Ok(classify_kind_json(media_detect::classify_media_bytes(
                &buf[..n],
            )))
        }
        "extract_post_from_json" => {
            let text = opt_str(params, "text").unwrap_or("");
            let shortcode = opt_str(params, "shortcode");
            let has_ffmpeg = opt_bool(params, "hasFfmpeg")
                .unwrap_or_else(|| downloader::find_ffmpeg_binary().is_some());
            let post = downloader::extract_post_from_json_text(text, shortcode, has_ffmpeg);
            serde_json::to_value(post).map_err(|e| e.to_string())
        }
        "extract_post_from_html" => {
            let html = opt_str(params, "html").unwrap_or("");
            let shortcode = opt_str(params, "shortcode");
            let has_ffmpeg = opt_bool(params, "hasFfmpeg")
                .unwrap_or_else(|| downloader::find_ffmpeg_binary().is_some());
            let post = downloader::extract_post_from_html(html, shortcode, has_ffmpeg);
            serde_json::to_value(post).map_err(|e| e.to_string())
        }
        "is_complete_seed" => {
            let seed_json = opt_str(params, "seedJson").unwrap_or("");
            let shortcode = opt_str(params, "shortcode");
            let url_hint = opt_str(params, "urlHint");
            let post_val = params
                .get("post")
                .ok_or_else(|| "post is required".to_string())?;
            let post: downloader::InspectedPost =
                serde_json::from_value(post_val.clone()).map_err(|e| e.to_string())?;
            Ok(json!(downloader::is_complete_seed_post_for_url(
                seed_json, &post, shortcode, url_hint
            )))
        }
        "pick_richer_post" => {
            let http_post: downloader::InspectedPost = serde_json::from_value(
                params
                    .get("httpPost")
                    .cloned()
                    .ok_or_else(|| "httpPost is required".to_string())?,
            )
            .map_err(|e| e.to_string())?;
            let seed_post: downloader::InspectedPost = serde_json::from_value(
                params
                    .get("seedPost")
                    .cloned()
                    .ok_or_else(|| "seedPost is required".to_string())?,
            )
            .map_err(|e| e.to_string())?;
            serde_json::to_value(downloader::pick_richer_inspected_post(http_post, seed_post))
                .map_err(|e| e.to_string())
        }
        "inspect_post" => {
            let url = opt_str(params, "url").ok_or_else(|| "url is required".to_string())?;
            let seed_json = opt_str(params, "seedPayloadJson").filter(|s| !s.trim().is_empty());
            let cookie_header = opt_str(params, "cookieHeader");
            let csrf_token = opt_str(params, "csrfToken");
            let shortcode = downloader::shortcode_from_url(url);
            let has_ffmpeg = downloader::find_ffmpeg_binary().is_some();
            let seed_post = seed_json.and_then(|raw| {
                let post =
                    downloader::extract_post_from_json_text(raw, shortcode.as_deref(), has_ffmpeg)?;
                Some((raw, post))
            });
            if let Some((raw, post)) = &seed_post {
                if downloader::is_complete_seed_post_for_url(
                    raw,
                    post,
                    shortcode.as_deref(),
                    Some(url),
                ) {
                    return serde_json::to_value(post).map_err(|e| e.to_string());
                }
            }
            let http_res = downloader::inspect_via_http_cascade(url, cookie_header, csrf_token);
            let result = match (http_res, seed_post.map(|(_, p)| p)) {
                (Ok(http_post), Some(seed)) => {
                    Ok(downloader::pick_richer_inspected_post(http_post, seed))
                }
                (Ok(http_post), None) => Ok(http_post),
                (Err(_), Some(seed)) => Ok(seed),
                (Err(err), None) => Err(err),
            }?;
            serde_json::to_value(result).map_err(|e| e.to_string())
        }
        "download_media" => {
            let url = opt_str(params, "url").ok_or_else(|| "url is required".to_string())?;
            let media_type = opt_str(params, "mediaType").unwrap_or("image");
            let audio_url = opt_str(params, "audioUrl");
            let fallback_audio_url = opt_str(params, "fallbackAudioUrl");
            let referer = opt_str(params, "referer").unwrap_or("https://www.instagram.com/");
            let ua = opt_str(params, "userAgent")
                .map(sanitize_header_value)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| DEFAULT_UA.to_string());
            let cookie_header = opt_str(params, "cookieHeader");
            let target_path = opt_str(params, "targetPath")
                .ok_or_else(|| "targetPath is required".to_string())?;
            let fallback_candidates: Vec<(String, Option<String>)> = params
                .get("fallbackCandidates")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|item| {
                            if let Some(pair) = item.as_array() {
                                let v_url = pair.first()?.as_str()?.to_string();
                                let a_url =
                                    pair.get(1).and_then(|a| a.as_str()).map(str::to_string);
                                Some((v_url, a_url))
                            } else {
                                Some((item.as_str()?.to_string(), None))
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();
            let (final_path, warning) = fetch_media_with_fallbacks(
                url,
                &fallback_candidates,
                media_type,
                audio_url,
                fallback_audio_url,
                referer,
                &ua,
                cookie_header,
                Path::new(target_path),
            )?;
            Ok(json!({
                "path": final_path.to_string_lossy().into_owned(),
                "warning": warning
            }))
        }
        "download_audio" => {
            let video_url =
                opt_str(params, "videoUrl").ok_or_else(|| "videoUrl is required".to_string())?;
            let audio_url = opt_str(params, "audioUrl");
            let referer = opt_str(params, "referer").unwrap_or("https://www.instagram.com/");
            let ua = opt_str(params, "userAgent")
                .map(sanitize_header_value)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| DEFAULT_UA.to_string());
            let cookie_header = opt_str(params, "cookieHeader");
            let target_path = opt_str(params, "targetPath")
                .ok_or_else(|| "targetPath is required".to_string())?;
            fetch_audio_only_to_path(
                video_url,
                audio_url,
                referer,
                &ua,
                cookie_header,
                Path::new(target_path),
            )?;
            Ok(json!({ "path": target_path }))
        }
        "normalize_image" => {
            let input_path =
                opt_str(params, "inputPath").ok_or_else(|| "inputPath is required".to_string())?;
            let target_path = opt_str(params, "targetPath")
                .ok_or_else(|| "targetPath is required".to_string())?;
            let final_path = downloader::normalize_image_file(
                downloader::find_ffmpeg_binary().as_deref(),
                Path::new(input_path),
                Path::new(target_path),
            )?;
            Ok(json!({ "path": final_path.to_string_lossy().into_owned() }))
        }
        "get_settings" => {
            let dir =
                opt_str(params, "configDir").ok_or_else(|| "Missing configDir".to_string())?;
            let current = settings::load_settings(Path::new(dir));
            serde_json::to_value(current).map_err(|e| e.to_string())
        }
        "update_settings" => {
            let dir =
                opt_str(params, "configDir").ok_or_else(|| "Missing configDir".to_string())?;
            let patch_val = params.get("patch").cloned().unwrap_or_else(|| json!({}));
            let patch: settings::SettingsPatch =
                serde_json::from_value(patch_val).map_err(|e| e.to_string())?;
            let current = settings::load_settings(Path::new(dir));
            let next = settings::apply_patch(current, patch);
            settings::save_settings(Path::new(dir), &next)?;
            serde_json::to_value(next).map_err(|e| e.to_string())
        }
        "check_for_updates" => {
            let current_version =
                opt_str(params, "currentVersion").unwrap_or(env!("CARGO_PKG_VERSION"));
            let res = updater::check_for_updates(current_version)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "download_update" => {
            let asset_url =
                opt_str(params, "assetUrl").ok_or_else(|| "Missing assetUrl".to_string())?;
            let asset_name =
                opt_str(params, "assetName").ok_or_else(|| "Missing assetName".to_string())?;
            let updates_dir =
                opt_str(params, "updatesDir").ok_or_else(|| "Missing updatesDir".to_string())?;
            let res = updater::download_verified_update(
                asset_url,
                asset_name,
                opt_str(params, "expectedSha256"),
                opt_str(params, "checksumsUrl"),
                Path::new(updates_dir),
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        other => Err(format!("Unknown backend op: {other}")),
    }
}

pub fn handle_rpc_line(line: &str) -> String {
    let parsed: Result<Value, _> = serde_json::from_str(line);
    let req = match parsed {
        Ok(v) => v,
        Err(err) => {
            return json!({ "id": Value::Null, "ok": false, "error": format!("Invalid JSON: {err}") })
                .to_string()
        }
    };
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let op = req.get("op").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").unwrap_or(&Value::Null);
    match handle_op(op, params) {
        Ok(value) => json!({ "id": id, "ok": true, "value": value }).to_string(),
        Err(error) => json!({ "id": id, "ok": false, "error": error }).to_string(),
    }
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    for line in stdin.lock().lines() {
        let Ok(raw) = line else {
            break;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resp = handle_rpc_line(trimmed);
        if writeln!(out, "{resp}").is_err() || out.flush().is_err() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rpc_ping_and_step_zoom_roundtrip() {
        let ping: Value =
            serde_json::from_str(&handle_rpc_line(r#"{"id":1,"op":"ping"}"#)).unwrap();
        assert_eq!(ping["id"], 1);
        assert_eq!(ping["ok"], true);
        assert_eq!(ping["value"]["version"], env!("CARGO_PKG_VERSION"));

        let zoom_res: Value = serde_json::from_str(&handle_rpc_line(
            r#"{"id":2,"op":"step_zoom","params":{"current":1.0,"action":"in"}}"#,
        ))
        .unwrap();
        assert_eq!(zoom_res["ok"], true);
        assert_eq!(zoom_res["value"], 1.1);
    }

    #[test]
    fn rpc_classifies_avif_and_handles_unknown_op() {
        let dir = std::env::temp_dir();
        let avif_path = dir.join(format!("ignow-rpc-avif-{}.bin", std::process::id()));
        fs::write(
            &avif_path,
            b"\x00\x00\x00\x20ftypavif\x00\x00\x00\x00avifmif1",
        )
        .unwrap();
        let req = json!({
            "id": 3,
            "op": "classify_media_file",
            "params": { "path": avif_path.to_string_lossy() }
        })
        .to_string();
        let res: Value = serde_json::from_str(&handle_rpc_line(&req)).unwrap();
        let _ = fs::remove_file(&avif_path);
        assert_eq!(res["ok"], true);
        assert_eq!(res["value"]["kind"], "image");
        assert_eq!(res["value"]["ext"], "avif");

        let bad: Value =
            serde_json::from_str(&handle_rpc_line(r#"{"id":4,"op":"no_such_op"}"#)).unwrap();
        assert_eq!(bad["ok"], false);
    }

    #[test]
    fn rpc_settings_roundtrip() {
        let dir = std::env::temp_dir().join(format!("ignow-rpc-settings-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let patch_req = json!({
            "id": 5,
            "op": "update_settings",
            "params": {
                "configDir": dir.to_string_lossy(),
                "patch": { "showImageDownloadButton": false, "appearance": "amoled" }
            }
        })
        .to_string();
        let patched: Value = serde_json::from_str(&handle_rpc_line(&patch_req)).unwrap();
        assert_eq!(patched["ok"], true);
        assert_eq!(patched["value"]["showImageDownloadButton"], false);
        assert_eq!(patched["value"]["appearance"], "amoled");

        let get_req = json!({
            "id": 6,
            "op": "get_settings",
            "params": { "configDir": dir.to_string_lossy() }
        })
        .to_string();
        let got: Value = serde_json::from_str(&handle_rpc_line(&get_req)).unwrap();
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(got["ok"], true);
        assert_eq!(got["value"]["showImageDownloadButton"], false);
        assert_eq!(got["value"]["appearance"], "amoled");
    }
}
