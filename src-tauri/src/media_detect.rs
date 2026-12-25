use serde_json::Value;

use crate::downloader::InspectedPost;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageFormatKind {
    Jpg,
    Png,
    Gif,
    Webp,
    Avif,
    Heic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageFormat {
    pub kind: ImageFormatKind,
    pub ext: &'static str,
    pub is_lossless_or_alpha: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DetectedMediaKind {
    VideoMp4,
    VideoWebm,
    Image(ImageFormat),
    HtmlOrText,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NodeMediaHint {
    Video,
    Image,
    Carousel,
    Unknown,
}

pub fn detect_image_format(bytes: &[u8]) -> Option<ImageFormat> {
    if bytes.len() < 6 {
        return None;
    }
    if bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(ImageFormat {
            kind: ImageFormatKind::Jpg,
            ext: "jpg",
            is_lossless_or_alpha: false,
        });
    }
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(ImageFormat {
            kind: ImageFormatKind::Png,
            ext: "png",
            is_lossless_or_alpha: true,
        });
    }
    if &bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a" {
        return Some(ImageFormat {
            kind: ImageFormatKind::Gif,
            ext: "gif",
            is_lossless_or_alpha: true,
        });
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let chunk = bytes.get(12..16).unwrap_or(b"");
        let is_lossless_or_alpha =
            chunk == b"VP8L" || (chunk == b"VP8X" && bytes.len() >= 21 && (bytes[20] & 0x10) != 0);
        return Some(ImageFormat {
            kind: ImageFormatKind::Webp,
            ext: "webp",
            is_lossless_or_alpha,
        });
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        const IMAGE_BRANDS: &[&str] = &[
            "avif", "avis", "heic", "heix", "hevc", "hevx", "mif1", "msf1",
        ];
        let mut brands = vec![String::from_utf8_lossy(&bytes[8..12]).to_ascii_lowercase()];
        let ftyp_end = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
        let limit = if ftyp_end >= 16 {
            ftyp_end.min(bytes.len()).min(64)
        } else {
            bytes.len().min(64)
        };
        let mut i = 16;
        while i + 4 <= limit {
            brands.push(String::from_utf8_lossy(&bytes[i..i + 4]).to_ascii_lowercase());
            i += 4;
        }
        if !brands.iter().any(|b| IMAGE_BRANDS.contains(&b.as_str())) {
            return None;
        }
        let is_avif = brands.iter().any(|b| b == "avif" || b == "avis");
        return Some(if is_avif {
            ImageFormat {
                kind: ImageFormatKind::Avif,
                ext: "avif",
                is_lossless_or_alpha: false,
            }
        } else {
            ImageFormat {
                kind: ImageFormatKind::Heic,
                ext: "heic",
                is_lossless_or_alpha: false,
            }
        });
    }
    None
}

pub fn is_valid_image_header(bytes: &[u8]) -> bool {
    detect_image_format(bytes).is_some()
}

pub fn is_valid_mp4_header(bytes: &[u8]) -> bool {
    if detect_image_format(bytes).is_some() {
        return false;
    }
    bytes.len() >= 8
        && matches!(
            &bytes[4..8],
            b"ftyp" | b"styp" | b"wide" | b"free" | b"moov"
        )
}

pub fn is_valid_webm_header(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && bytes[0..4] == [0x1a, 0x45, 0xdf, 0xa3]
}

pub fn is_valid_download_video_header(bytes: &[u8], allow_webm: bool) -> bool {
    is_valid_mp4_header(bytes) || (allow_webm && is_valid_webm_header(bytes))
}

pub fn classify_media_bytes(bytes: &[u8]) -> DetectedMediaKind {
    if let Some(img) = detect_image_format(bytes) {
        return DetectedMediaKind::Image(img);
    }
    if is_valid_webm_header(bytes) {
        return DetectedMediaKind::VideoWebm;
    }
    if is_valid_mp4_header(bytes) {
        return DetectedMediaKind::VideoMp4;
    }
    let trimmed = bytes
        .iter()
        .copied()
        .skip_while(|b| b.is_ascii_whitespace())
        .take(16)
        .collect::<Vec<u8>>();
    let head = String::from_utf8_lossy(&trimmed).to_ascii_lowercase();
    if head.starts_with("<html") || head.starts_with("<!doctype") || head.starts_with('{') {
        return DetectedMediaKind::HtmlOrText;
    }
    DetectedMediaKind::Unknown
}

pub fn is_video_route_url(url_hint: Option<&str>) -> bool {
    let Some(raw) = url_hint.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let lower = raw.to_ascii_lowercase();
    lower.contains("/reel/") || lower.contains("/reels/") || lower.contains("/tv/")
}

pub fn infer_image_ext_from_url(url: &str) -> &'static str {
    let path_part = url
        .split(['?', '#'])
        .next()
        .unwrap_or(url)
        .to_ascii_lowercase();
    if path_part.ends_with(".png") {
        "png"
    } else if path_part.ends_with(".webp") {
        "webp"
    } else if path_part.ends_with(".gif") {
        "gif"
    } else if path_part.ends_with(".avif") {
        "avif"
    } else if path_part.ends_with(".heic") || path_part.ends_with(".heif") {
        "heic"
    } else {
        "jpg"
    }
}

pub fn image_format_label(width: u32, height: u32, ext: &str) -> String {
    let upper = match ext.to_ascii_lowercase().as_str() {
        "png" => "PNG",
        "webp" => "WEBP",
        "gif" => "GIF",
        "avif" => "AVIF",
        "heic" => "HEIC",
        _ => "JPG",
    };
    if width > 0 && height > 0 {
        format!("{width}x{height} {upper}")
    } else {
        format!("Original {upper}")
    }
}

pub fn infer_node_media_kind(node: &Value, url_hint: Option<&str>) -> NodeMediaHint {
    if let Some(obj) = node.as_object() {
        if obj
            .get("carousel_media")
            .and_then(|v| v.as_array())
            .is_some_and(|a| !a.is_empty())
            || obj
                .get("edge_sidecar_to_children")
                .and_then(|v| v.get("edges"))
                .and_then(|v| v.as_array())
                .is_some_and(|a| !a.is_empty())
            || obj.get("media_type").and_then(|v| v.as_u64()) == Some(8)
            || obj
                .get("__typename")
                .and_then(|v| v.as_str())
                .is_some_and(|t| t.to_ascii_lowercase().contains("sidecar"))
        {
            return NodeMediaHint::Carousel;
        }

        let media_type = obj.get("media_type").and_then(|v| v.as_u64());
        let is_video = obj.get("is_video").and_then(|v| v.as_bool());
        let product_type = obj
            .get("product_type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let typename = obj
            .get("__typename")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let video_duration = obj
            .get("video_duration")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);

        if media_type == Some(2)
            || is_video == Some(true)
            || matches!(product_type.as_str(), "clips" | "igtv")
            || typename.contains("video")
            || video_duration > 0.0
            || is_video_route_url(url_hint)
        {
            return NodeMediaHint::Video;
        }

        if media_type == Some(1) || is_video == Some(false) || typename.contains("image") {
            return NodeMediaHint::Image;
        }
    }
    if is_video_route_url(url_hint) {
        NodeMediaHint::Video
    } else {
        NodeMediaHint::Unknown
    }
}

pub fn seed_has_unresolved_video(
    val: &Value,
    post: &InspectedPost,
    url_hint: Option<&str>,
) -> bool {
    if is_video_route_url(url_hint) && !post.items.iter().any(|i| i.kind == "video") {
        return true;
    }
    fn check_node(node: &Value, post: &InspectedPost, depth: usize) -> bool {
        if depth > 12 {
            return false;
        }
        match node {
            Value::Object(map) => {
                let matches_post = !post.shortcode.is_empty()
                    && ["code", "shortcode"].iter().any(|k| {
                        map.get(*k)
                            .and_then(|v| v.as_str())
                            .is_some_and(|c| c.eq_ignore_ascii_case(&post.shortcode))
                    });
                if matches_post {
                    if let Some(children) = map.get("carousel_media").and_then(|v| v.as_array()) {
                        for (idx, child) in children.iter().enumerate() {
                            if infer_node_media_kind(child, None) == NodeMediaHint::Video {
                                let resolved = post
                                    .items
                                    .iter()
                                    .find(|item| item.index == idx)
                                    .is_some_and(|item| item.kind == "video");
                                if !resolved {
                                    return true;
                                }
                            }
                        }
                        return false;
                    }
                    if let Some(edges) = map
                        .get("edge_sidecar_to_children")
                        .and_then(|v| v.get("edges"))
                        .and_then(|v| v.as_array())
                    {
                        for (idx, edge) in edges.iter().enumerate() {
                            if let Some(child) = edge.get("node") {
                                if infer_node_media_kind(child, None) == NodeMediaHint::Video {
                                    let resolved = post
                                        .items
                                        .iter()
                                        .find(|item| item.index == idx)
                                        .is_some_and(|item| item.kind == "video");
                                    if !resolved {
                                        return true;
                                    }
                                }
                            }
                        }
                        return false;
                    }
                    if infer_node_media_kind(node, None) == NodeMediaHint::Video
                        && !post.items.iter().any(|i| i.kind == "video")
                    {
                        return true;
                    }
                }
                map.values().any(|v| check_node(v, post, depth + 1))
            }
            Value::Array(arr) => arr.iter().any(|v| check_node(v, post, depth + 1)),
            _ => false,
        }
    }
    check_node(val, post, 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::downloader::{MediaItemSpec, VideoFormat};

    #[test]
    fn mp4_header_rejects_avif_and_heic_ftyp_images() {
        let avif = b"\x00\x00\x00\x20ftypavif\x00\x00\x00\x00avifmif1";
        let heic = b"\x00\x00\x00\x20ftypheic\x00\x00\x00\x00heicmif1";
        let mp4 = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41";
        let webm = b"\x1a\x45\xdf\xa3\x93B\x82\x88webm";

        assert!(!is_valid_mp4_header(avif));
        assert!(!is_valid_mp4_header(heic));
        assert!(is_valid_mp4_header(mp4));
        assert!(matches!(
            classify_media_bytes(avif),
            DetectedMediaKind::Image(ImageFormat {
                kind: ImageFormatKind::Avif,
                ..
            })
        ));
        assert!(matches!(
            classify_media_bytes(heic),
            DetectedMediaKind::Image(ImageFormat {
                kind: ImageFormatKind::Heic,
                ..
            })
        ));
        assert_eq!(classify_media_bytes(mp4), DetectedMediaKind::VideoMp4);
        assert_eq!(classify_media_bytes(webm), DetectedMediaKind::VideoWebm);
        assert_eq!(
            classify_media_bytes(b"<!DOCTYPE html><html>"),
            DetectedMediaKind::HtmlOrText
        );
    }

    #[test]
    fn sparse_video_seed_and_reel_url_are_flagged_unresolved() {
        let sparse_val = serde_json::json!({
            "code": "C9Reel01",
            "media_type": 2,
            "image_versions2": {
                "candidates": [{ "url": "https://cdn.instagram.com/cover.jpg", "width": 720, "height": 1280 }]
            }
        });
        let img_post = InspectedPost {
            shortcode: "C9Reel01".to_string(),
            pk: "1".to_string(),
            username: "creator".to_string(),
            post_url: "https://www.instagram.com/reel/C9Reel01/".to_string(),
            taken_at: String::new(),
            caption: String::new(),
            ffmpeg_available: true,
            output_stem_preview: String::new(),
            items: vec![MediaItemSpec {
                index: 0,
                kind: "image".to_string(),
                thumbnail_url: None,
                output_filename_preview: String::new(),
                formats: vec![VideoFormat {
                    id: "img-0".to_string(),
                    label: "720x1280 JPG".to_string(),
                    width: 720,
                    height: 1280,
                    bandwidth: 1,
                    codecs: String::new(),
                    ext: "jpg".to_string(),
                    requires_mux: false,
                    video_url: "https://cdn.instagram.com/cover.jpg".to_string(),
                    audio_url: None,
                }],
            }],
        };
        assert!(seed_has_unresolved_video(&sparse_val, &img_post, None));
        assert!(seed_has_unresolved_video(
            &serde_json::json!({}),
            &img_post,
            Some("https://www.instagram.com/reel/C9Reel01/")
        ));
    }

    #[test]
    fn infers_image_ext_and_photo_hint_correctly() {
        assert_eq!(
            infer_image_ext_from_url("https://cdn.instagram.com/pic.png?stp=dst"),
            "png"
        );
        assert_eq!(
            infer_image_ext_from_url("https://cdn.instagram.com/anim.webp?x=1"),
            "webp"
        );
        assert_eq!(
            infer_image_ext_from_url("https://cdn.instagram.com/photo.jpg?x=1"),
            "jpg"
        );
        let photo_node = serde_json::json!({ "media_type": 1, "is_video": false });
        assert_eq!(
            infer_node_media_kind(&photo_node, None),
            NodeMediaHint::Image
        );
        let carousel_node = serde_json::json!({ "media_type": 8, "carousel_media": [{}] });
        assert_eq!(
            infer_node_media_kind(&carousel_node, None),
            NodeMediaHint::Carousel
        );
    }

    #[test]
    fn seed_has_unresolved_video_matches_sparse_carousel_by_item_index() {
        let sparse_carousel = serde_json::json!({
            "code": "C9Sparse",
            "carousel_media": [
                { "media_type": 1, "image_versions2": { "candidates": [{ "url": "https://cdn.instagram.com/0.jpg" }] } },
                { "media_type": 1 },
                { "media_type": 2, "video_versions": [{ "url": "https://cdn.instagram.com/2.mp4" }] }
            ]
        });
        let post = InspectedPost {
            shortcode: "C9Sparse".to_string(),
            pk: "1".to_string(),
            username: "creator".to_string(),
            post_url: "https://www.instagram.com/p/C9Sparse/".to_string(),
            taken_at: String::new(),
            caption: String::new(),
            ffmpeg_available: true,
            output_stem_preview: String::new(),
            items: vec![
                MediaItemSpec {
                    index: 0,
                    kind: "image".to_string(),
                    thumbnail_url: None,
                    output_filename_preview: String::new(),
                    formats: vec![],
                },
                MediaItemSpec {
                    index: 2,
                    kind: "video".to_string(),
                    thumbnail_url: None,
                    output_filename_preview: String::new(),
                    formats: vec![],
                },
            ],
        };
        assert!(
            !seed_has_unresolved_video(&sparse_carousel, &post, None),
            "item at carousel index 2 is already resolved as video"
        );
    }

    #[test]
    fn detect_image_format_bounds_ftyp_scan_to_box_size() {
        // 20-byte ftyp box (size=0x14, major="isom", minor=0, compat="mp41"),
        // followed immediately by a free box whose payload contains "hevc" and "mif1".
        let mp4_with_free =
            b"\x00\x00\x00\x14ftypisom\x00\x00\x02\x00mp41\x00\x00\x00\x10freehevcmif1";
        assert_eq!(detect_image_format(mp4_with_free), None);
        assert!(is_valid_mp4_header(mp4_with_free));
    }
}
