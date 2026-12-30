use std::{
    fs,
    io::{self, BufRead, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

static SETTINGS_WRITE_LOCK: Mutex<()> = Mutex::new(());
static UNREAD_STATE: OnceLock<(Instant, Mutex<ig_now_lib::notifications::UnreadTracker>)> =
    OnceLock::new();

fn unread_state() -> &'static (Instant, Mutex<ig_now_lib::notifications::UnreadTracker>) {
    UNREAD_STATE.get_or_init(|| {
        (
            Instant::now(),
            Mutex::new(ig_now_lib::notifications::UnreadTracker::default()),
        )
    })
}

use ig_now_lib::{
    build_target_path, carousel_slide_stem, compute_centered_work_area_frame,
    download_post_selection_core, downloader, fetch_audio_only_to_path, fetch_media_with_fallbacks,
    media_detect, sanitize_header_value, save_caption_file_core, save_media_bytes_core, settings,
    single_selection_file_stem, tray, updater, zoom,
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

const MAX_SAVE_MEDIA_BYTES: usize = 128 * 1024 * 1024;

fn decode_base64_with_limit(input: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
    let max_b64_len = max_bytes.div_ceil(3) * 4;
    if input.len() > max_b64_len {
        return Err("Media payload exceeds maximum allowed size (128 MiB).".to_string());
    }
    fn val(b: u8) -> Option<u32> {
        match b {
            b'A'..=b'Z' => Some((b - b'A') as u32),
            b'a'..=b'z' => Some((b - b'a' + 26) as u32),
            b'0'..=b'9' => Some((b - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut acc: u32 = 0;
    let mut bits: u32 = 0;
    for b in input.bytes() {
        if b == b'=' || b.is_ascii_whitespace() {
            continue;
        }
        let v = val(b).ok_or_else(|| "Invalid base64 media payload.".to_string())?;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            if out.len() >= max_bytes {
                return Err("Media payload exceeds maximum allowed size (128 MiB).".to_string());
            }
            out.push(((acc >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

fn parse_media_bytes_param(params: &Value, max_bytes: usize) -> Result<Vec<u8>, String> {
    if let Some(b64) = opt_str(params, "dataBase64") {
        decode_base64_with_limit(b64, max_bytes)
    } else if let Some(arr) = params.get("data").and_then(|v| v.as_array()) {
        if arr.len() > max_bytes {
            return Err("Media payload exceeds maximum allowed size (128 MiB).".to_string());
        }
        let mut bytes = Vec::with_capacity(arr.len());
        for v in arr {
            let byte = v
                .as_u64()
                .and_then(|n| u8::try_from(n).ok())
                .ok_or_else(|| "Invalid byte in data array.".to_string())?;
            bytes.push(byte);
        }
        Ok(bytes)
    } else {
        Err("dataBase64 or data is required".to_string())
    }
}

fn parse_cookie_pairs(params: &Value) -> Vec<(String, String)> {
    params
        .get("pairs")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    if let Some(pair) = item.as_array() {
                        Some((
                            pair.first()?.as_str()?.to_string(),
                            pair.get(1)?.as_str()?.to_string(),
                        ))
                    } else {
                        Some((
                            item.get("name")?.as_str()?.to_string(),
                            item.get("value")?.as_str()?.to_string(),
                        ))
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn handle_op_with_emit<F>(op: &str, params: &Value, mut emit: F) -> Result<Value, String>
where
    F: FnMut(&str, Value),
{
    match op {
        "ping" => Ok(json!({ "version": env!("CARGO_PKG_VERSION") })),
        "find_ffmpeg" => Ok(json!(
            downloader::find_ffmpeg_binary().map(|p| p.to_string_lossy().into_owned())
        )),
        "shortcode_from_url" => {
            let input = opt_str(params, "url").unwrap_or("");
            Ok(json!(downloader::shortcode_from_url(input)))
        }
        "build_about_js" => {
            let runtime_label = opt_str(params, "runtimeLabel").unwrap_or("Electron Linux");
            let subtitle = opt_str(params, "subtitle")
                .unwrap_or("Desktop client for Instagram powered by a shared Rust downloader.");
            let version = opt_str(params, "version").unwrap_or(env!("CARGO_PKG_VERSION"));
            let disable_blur = opt_bool(params, "disableBackdropBlur").unwrap_or(false);
            Ok(json!(tray::build_about_js(
                runtime_label,
                subtitle,
                version,
                disable_blur
            )))
        }
        "load_zoom" => {
            let dir =
                opt_str(params, "configDir").ok_or_else(|| "Missing configDir".to_string())?;
            Ok(json!(zoom::load_saved_zoom(Path::new(dir))))
        }
        "save_zoom" => {
            let dir =
                opt_str(params, "configDir").ok_or_else(|| "Missing configDir".to_string())?;
            let factor = opt_f64(params, "factor").unwrap_or(zoom::DEFAULT_ZOOM);
            let clamped = zoom::clamp_zoom(factor);
            zoom::save_zoom(Path::new(dir), clamped);
            Ok(json!(clamped))
        }
        "check_dm_unread" => {
            let count = opt_u64(params, "count").unwrap_or(0).min(9999) as u32;
            let (started, tracker) = unread_state();
            let now_ms = opt_u64(params, "nowMs");
            let (suppress, now) = match now_ms {
                Some(ms) => (
                    opt_bool(params, "suppress").unwrap_or(false),
                    *started + Duration::from_millis(ms),
                ),
                None => {
                    let now = Instant::now();
                    let apply_grace = opt_bool(params, "applyGrace").unwrap_or(true);
                    let grace =
                        apply_grace && now.duration_since(*started) < Duration::from_secs(10);
                    (grace || opt_bool(params, "suppress").unwrap_or(false), now)
                }
            };
            let notify = tracker
                .lock()
                .map_err(|_| "Notification state unavailable".to_string())?
                .update(count, suppress, now);
            Ok(json!({ "notify": notify }))
        }
        "parse_deep_link_url" => {
            let raw = opt_str(params, "raw").unwrap_or("");
            let url = ig_now_lib::deep_link::parse_instagram_deep_link(raw);
            Ok(json!({ "url": url }))
        }
        "cookie_header_and_csrf_from_pairs" => {
            let pairs = parse_cookie_pairs(params);
            let (header, csrf) = downloader::cookie_header_and_csrf_from_pairs(&pairs);
            if header.is_some() {
                return Ok(json!({ "cookieHeader": header, "csrfToken": csrf }));
            }
            let fallback = opt_str(params, "fallbackCookie")
                .map(sanitize_header_value)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            Ok(json!({ "cookieHeader": fallback, "csrfToken": Value::Null }))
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
        "compute_centered_work_area_frame" => {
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
        "extract_post_from_probe" => {
            let payload = opt_str(params, "payload").unwrap_or("");
            let shortcode = opt_str(params, "shortcode");
            let has_ffmpeg = opt_bool(params, "hasFfmpeg")
                .unwrap_or_else(|| downloader::find_ffmpeg_binary().is_some());
            let post = downloader::extract_post_from_json_text(payload, shortcode, has_ffmpeg)
                .or_else(|| downloader::extract_post_from_html(payload, shortcode, has_ffmpeg));
            serde_json::to_value(post).map_err(|e| e.to_string())
        }
        "save_media_bytes" => {
            let base_dir =
                opt_str(params, "baseDir").ok_or_else(|| "baseDir is required".to_string())?;
            let media_type = opt_str(params, "mediaType").unwrap_or("image");
            let subfolder = opt_str(params, "subfolder");
            let file_stem = opt_str(params, "fileStem");
            let data = parse_media_bytes_param(params, MAX_SAVE_MEDIA_BYTES)?;
            let saved =
                save_media_bytes_core(Path::new(base_dir), data, media_type, subfolder, file_stem)?;
            Ok(json!(saved))
        }
        "save_caption_file" => {
            let base_dir =
                opt_str(params, "baseDir").ok_or_else(|| "baseDir is required".to_string())?;
            let post: downloader::InspectedPost = serde_json::from_value(
                params
                    .get("post")
                    .cloned()
                    .ok_or_else(|| "post is required".to_string())?,
            )
            .map_err(|e| e.to_string())?;
            let custom_caption = opt_str(params, "customCaption").map(str::to_string);
            let subfolder = opt_str(params, "subfolder");
            let file_stem = opt_str(params, "fileStem");
            let saved = save_caption_file_core(
                Path::new(base_dir),
                post,
                custom_caption,
                subfolder,
                file_stem,
            )?;
            Ok(json!(saved))
        }
        "download_post_selection" => {
            let base_dir = PathBuf::from(
                opt_str(params, "baseDir").ok_or_else(|| "baseDir is required".to_string())?,
            );
            let post: downloader::InspectedPost = serde_json::from_value(
                params
                    .get("post")
                    .cloned()
                    .ok_or_else(|| "post is required".to_string())?,
            )
            .map_err(|e| e.to_string())?;
            let item_index = opt_u64(params, "itemIndex").unwrap_or(0) as usize;
            let format_id = opt_str(params, "formatId").map(str::to_string);
            let mode = opt_str(params, "mode").unwrap_or("single").to_string();
            let custom_caption = opt_str(params, "customCaption").map(str::to_string);
            let cookie_header = opt_str(params, "cookieHeader").map(str::to_string);
            let ua = opt_str(params, "userAgent").unwrap_or(DEFAULT_UA);
            let fut = download_post_selection_core(
                base_dir,
                post,
                item_index,
                format_id,
                mode,
                custom_caption,
                cookie_header,
                ua,
                |completed, total| {
                    emit(
                        "downloader-progress",
                        json!({ "completed": completed, "total": total }),
                    );
                },
            );
            let outcome = match tokio::runtime::Handle::try_current() {
                Ok(handle) => handle.block_on(fut)?,
                Err(_) => tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|e| e.to_string())?
                    .block_on(fut)?,
            };
            serde_json::to_value(outcome).map_err(|e| e.to_string())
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
            let _guard = SETTINGS_WRITE_LOCK
                .lock()
                .unwrap_or_else(|p| p.into_inner());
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

pub fn handle_op(op: &str, params: &Value) -> Result<Value, String> {
    handle_op_with_emit(op, params, |_, _| {})
}

pub fn handle_rpc_line_with_emit<F>(line: &str, mut emit: F) -> String
where
    F: FnMut(Value),
{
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
    let id_for_emit = id.clone();
    match handle_op_with_emit(op, params, |event_name, payload| {
        emit(json!({ "id": id_for_emit, "event": event_name, "payload": payload }));
    }) {
        Ok(value) => json!({ "id": id, "ok": true, "value": value }).to_string(),
        Err(error) => json!({ "id": id, "ok": false, "error": error }).to_string(),
    }
}

pub fn handle_rpc_line(line: &str) -> String {
    handle_rpc_line_with_emit(line, |_| {})
}

pub async fn dispatch_rpc_stream<R, W, F>(reader: R, writer: W, handler: F)
where
    R: BufRead,
    W: Write + Send + 'static,
    F: Fn(&str, &mut dyn FnMut(Value)) -> String + Send + Sync + 'static,
{
    let out = Arc::new(Mutex::new(io::BufWriter::new(writer)));
    let write_failed = Arc::new(AtomicBool::new(false));
    let handler = Arc::new(handler);
    let mut in_flight = tokio::task::JoinSet::new();

    for line in reader.lines() {
        while in_flight.try_join_next().is_some() {}
        if write_failed.load(Ordering::Relaxed) {
            break;
        }
        let Ok(raw) = line else {
            break;
        };
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        let out = Arc::clone(&out);
        let write_failed = Arc::clone(&write_failed);
        let handler = Arc::clone(&handler);
        in_flight.spawn_blocking(move || {
            let out_emit = Arc::clone(&out);
            let wf_emit = Arc::clone(&write_failed);
            let mut emit = move |ev: Value| {
                let mut guard = out_emit.lock().unwrap_or_else(|p| p.into_inner());
                if writeln!(guard, "{ev}").is_err() || guard.flush().is_err() {
                    wf_emit.store(true, Ordering::Relaxed);
                }
            };
            let resp = handler(&trimmed, &mut emit);
            let mut guard = out.lock().unwrap_or_else(|p| p.into_inner());
            if writeln!(guard, "{resp}").is_err() || guard.flush().is_err() {
                write_failed.store(true, Ordering::Relaxed);
            }
        });
    }

    while in_flight.join_next().await.is_some() {}
}

fn main() {
    let _ = unread_state();
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to initialize Tokio runtime");
    rt.block_on(async {
        let stdin = io::stdin();
        dispatch_rpc_stream(stdin.lock(), io::stdout(), |line, emit| {
            handle_rpc_line_with_emit(line, emit)
        })
        .await;
    });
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

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn rpc_handles_concurrent_requests_without_hol_blocking() {
        use std::sync::{Condvar, Mutex};

        let input = "{\"id\":1,\"op\":\"slow\"}\n{\"id\":2,\"op\":\"fast\"}\n";
        let shared_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
        struct SharedWriter(Arc<Mutex<Vec<u8>>>);
        impl Write for SharedWriter {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }

        let gate = Arc::new((Mutex::new(false), Condvar::new()));
        let gate_for_handler = Arc::clone(&gate);
        dispatch_rpc_stream(
            io::Cursor::new(input),
            SharedWriter(Arc::clone(&shared_buf)),
            move |line, emit| {
                let req: Value = serde_json::from_str(line).unwrap();
                let id = req["id"].as_u64().unwrap();
                if id == 1 {
                    let (lock, cvar) = &*gate_for_handler;
                    let guard = lock.lock().unwrap();
                    let (_guard, timeout) = cvar
                        .wait_timeout_while(guard, std::time::Duration::from_secs(2), |done| !*done)
                        .unwrap();
                    assert!(
                        !timeout.timed_out(),
                        "op 1 waited for op 2: head-of-line blocking detected"
                    );
                    emit(json!({ "id": 1, "event": "downloader-progress", "payload": { "completed": 1, "total": 1 } }));
                    json!({ "id": 1, "ok": true, "value": "slow-done" }).to_string()
                } else {
                    let (lock, cvar) = &*gate_for_handler;
                    *lock.lock().unwrap() = true;
                    cvar.notify_all();
                    json!({ "id": 2, "ok": true, "value": "fast-done" }).to_string()
                }
            },
        )
        .await;

        let out = String::from_utf8(shared_buf.lock().unwrap().clone()).unwrap();
        let messages: Vec<Value> = out
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let events: Vec<&Value> = messages
            .iter()
            .filter(|v| v.get("event").is_some())
            .collect();
        let responses: Vec<&Value> = messages.iter().filter(|v| v.get("ok").is_some()).collect();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["event"], "downloader-progress");
        assert_eq!(responses.len(), 2);
        let ids: Vec<u64> = responses
            .iter()
            .map(|v| v["id"].as_u64().unwrap())
            .collect();
        assert!(ids.contains(&1) && ids.contains(&2));
        for resp in &responses {
            assert_eq!(resp["ok"], true);
        }
    }

    #[test]
    fn rpc_build_about_js_and_zoom_persistence_roundtrip() {
        let ver = env!("CARGO_PKG_VERSION");
        let about_req = json!({
            "id": 10,
            "op": "build_about_js",
            "params": {
                "runtimeLabel": "Electron Linux",
                "subtitle": "Desktop client for Instagram powered by a shared Rust downloader.",
                "version": ver,
                "disableBackdropBlur": true
            }
        })
        .to_string();
        let about_res: Value = serde_json::from_str(&handle_rpc_line(&about_req)).unwrap();
        assert_eq!(about_res["ok"], true, "build_about_js failed: {about_res}");
        let js = about_res["value"].as_str().unwrap();
        assert!(js.contains("Electron Linux"));
        assert!(js.contains(&format!("v{ver}")));
        assert!(!js.contains("backdrop-filter:blur("));
        assert!(js.contains("var(--ab-scrim-solid)"));

        let dir = std::env::temp_dir().join(format!("ignow-rpc-zoom-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let save_req = json!({
            "id": 11,
            "op": "save_zoom",
            "params": { "configDir": dir.to_string_lossy(), "factor": 1.3 }
        })
        .to_string();
        let saved: Value = serde_json::from_str(&handle_rpc_line(&save_req)).unwrap();
        assert_eq!(saved["ok"], true, "save_zoom failed: {saved}");
        assert_eq!(saved["value"], 1.3);

        let load_req = json!({
            "id": 12,
            "op": "load_zoom",
            "params": { "configDir": dir.to_string_lossy() }
        })
        .to_string();
        let loaded: Value = serde_json::from_str(&handle_rpc_line(&load_req)).unwrap();
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(loaded["ok"], true, "load_zoom failed: {loaded}");
        assert_eq!(loaded["value"], 1.3);

        let cookie_req = json!({
            "id": 13,
            "op": "cookie_header_and_csrf_from_pairs",
            "params": {
                "pairs": [
                    { "name": "sessionid", "value": "abc123\r\n" },
                    { "name": "csrftoken", "value": "tok999" },
                    { "name": "sessionid", "value": "dup" }
                ]
            }
        })
        .to_string();
        let cookie_res: Value = serde_json::from_str(&handle_rpc_line(&cookie_req)).unwrap();
        assert_eq!(cookie_res["ok"], true, "cookie RPC failed: {cookie_res}");
        assert_eq!(
            cookie_res["value"]["cookieHeader"],
            "sessionid=abc123; csrftoken=tok999"
        );
        assert_eq!(cookie_res["value"]["csrfToken"], "tok999");

        let cap_dir =
            std::env::temp_dir().join(format!("ignow-rpc-caption-{}", std::process::id()));
        let _ = fs::remove_dir_all(&cap_dir);
        let cap_req = json!({
            "id": 14,
            "op": "save_caption_file",
            "params": {
                "baseDir": cap_dir.to_string_lossy(),
                "post": {
                    "shortcode": "C9TestCap",
                    "pk": "123",
                    "username": "author",
                    "postUrl": "https://www.instagram.com/p/C9TestCap/",
                    "takenAt": "2026-12-25T00:00:00Z",
                    "caption": "hello rust",
                    "ffmpegAvailable": false,
                    "items": []
                },
                "fileStem": "cap_out"
            }
        })
        .to_string();
        let cap_res: Value = serde_json::from_str(&handle_rpc_line(&cap_req)).unwrap();
        assert_eq!(cap_res["ok"], true, "save_caption_file failed: {cap_res}");
        let cap_path = cap_res["value"].as_str().unwrap();
        assert!(fs::read_to_string(cap_path).unwrap().contains("hello rust"));
        let _ = fs::remove_dir_all(&cap_dir);

        let unread = |id, count, suppress, now_ms| -> Value {
            let req = json!({
                "id": id,
                "op": "check_dm_unread",
                "params": { "count": count, "suppress": suppress, "nowMs": now_ms }
            })
            .to_string();
            serde_json::from_str(&handle_rpc_line(&req)).unwrap()
        };
        assert_eq!(unread(15, 4, false, 1000)["value"]["notify"], false);
        assert_eq!(unread(16, 4, false, 2000)["value"]["notify"], false);
        assert_eq!(unread(17, 0, false, 3000)["value"]["notify"], false);
        assert_eq!(unread(18, 1, true, 4000)["value"]["notify"], false);
        assert_eq!(unread(19, 2, false, 5000)["value"]["notify"], true);
        assert_eq!(unread(20, 3, false, 6000)["value"]["notify"], false);
        assert_eq!(unread(21, 4, false, 11000)["value"]["notify"], true);

        for removed in [
            "shortcode_to_media_id",
            "media_id_to_shortcode",
            "strip_media_range_params",
            "sanitize_path_segment",
        ] {
            let req = json!({ "id": 99, "op": removed }).to_string();
            let res: Value = serde_json::from_str(&handle_rpc_line(&req)).unwrap();
            assert_eq!(res["ok"], false, "unused op {removed} should be pruned");
        }
    }

    #[test]
    fn rpc_save_media_bytes_rejects_invalid_bytes_and_oversize_payload() {
        assert_eq!(
            MAX_SAVE_MEDIA_BYTES.div_ceil(3) * 4,
            (MAX_SAVE_MEDIA_BYTES + 2) / 3 * 4
        );
        let dir = std::env::temp_dir().join(format!("ignow-rpc-cap-{}", std::process::id()));
        for bad_data in [json!([256]), json!([-1]), json!(["x"])] {
            let req = json!({
                "id": 100,
                "op": "save_media_bytes",
                "params": {
                    "baseDir": dir.to_string_lossy(),
                    "mediaType": "text",
                    "data": bad_data
                }
            })
            .to_string();
            let res: Value = serde_json::from_str(&handle_rpc_line(&req)).unwrap();
            assert_eq!(res["ok"], false, "invalid data {bad_data} must fail: {res}");
        }

        let oversize_arr = json!({ "data": vec![0u8; 17] });
        assert!(parse_media_bytes_param(&oversize_arr, 16).is_err());

        let oversize_b64 = json!({ "dataBase64": "A".repeat(25) });
        assert!(parse_media_bytes_param(&oversize_b64, 16).is_err());

        let oversize_decoded_b64 = json!({ "dataBase64": "A".repeat(24) });
        assert!(parse_media_bytes_param(&oversize_decoded_b64, 16).is_err());

        let bad_b64_req = json!({
            "id": 101,
            "op": "save_media_bytes",
            "params": {
                "baseDir": dir.to_string_lossy(),
                "mediaType": "text",
                "dataBase64": "!!!"
            }
        })
        .to_string();
        let bad_b64_res: Value = serde_json::from_str(&handle_rpc_line(&bad_b64_req)).unwrap();
        assert_eq!(bad_b64_res["ok"], false);

        let valid_b64 = json!({ "dataBase64": "aGVsbG8=" });
        assert_eq!(parse_media_bytes_param(&valid_b64, 16).unwrap(), b"hello");
    }

    #[test]
    fn rpc_parse_deep_link_url_validates_ignow_and_rejects_unsafe_urls() {
        let req_ok = json!({
            "id": 201,
            "op": "parse_deep_link_url",
            "params": { "raw": "ignow://open?url=https%3A%2F%2Fwww.instagram.com%2Freel%2FABC123%2F" }
        })
        .to_string();
        let res_ok: Value = serde_json::from_str(&handle_rpc_line(&req_ok)).unwrap();
        assert_eq!(res_ok["ok"], true);
        assert_eq!(
            res_ok["value"]["url"],
            "https://www.instagram.com/reel/ABC123/"
        );

        let req_bad = json!({
            "id": 202,
            "op": "parse_deep_link_url",
            "params": { "raw": "ignow://open?url=https://evil.com/@instagram.com" }
        })
        .to_string();
        let res_bad: Value = serde_json::from_str(&handle_rpc_line(&req_bad)).unwrap();
        assert_eq!(res_bad["ok"], true);
        assert!(res_bad["value"]["url"].is_null());
    }
}
