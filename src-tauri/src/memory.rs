pub const COMPACT_MEMORY_JS: &str = r#"(function(){
  if (window.__ignowCompactMemory) window.__ignowCompactMemory();
  if (window.caches && caches.keys) {
    caches.keys().then(function(keys){
      keys.forEach(function(key){ caches.delete(key); });
    }).catch(function(){});
  }
  if (window.showToast) window.showToast('Compacted memory and cache');
})();"#;

#[cfg(windows)]
pub fn set_webview_low_memory_mode(window: &tauri::WebviewWindow, low: bool) {
    let target = if low {
        webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    } else {
        webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    };
    let _ = window.with_webview(move |platform_webview| unsafe {
        use windows::core::Interface;
        if let Ok(core) = platform_webview.controller().CoreWebView2() {
            if let Ok(core19) =
                core.cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_19>()
            {
                let _ = core19.SetMemoryUsageTargetLevel(target);
            }
        }
    });
}

#[cfg(not(windows))]
pub fn set_webview_low_memory_mode(_window: &tauri::WebviewWindow, _low: bool) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_memory_js_clears_app_and_browser_caches() {
        assert!(COMPACT_MEMORY_JS.contains("__ignowCompactMemory"));
        assert!(COMPACT_MEMORY_JS.contains("caches.keys"));
        assert!(COMPACT_MEMORY_JS.contains("caches.delete"));
    }
}
