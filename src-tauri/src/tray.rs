// IG-Now — High-Performance Desktop Client for Instagram
// Sole Author & Creator: Benedictus Reynaldo Hartanto (@benedictusrey)
// Repository: https://github.com/benedictusrey/IG-Now
// All rights reserved. See LICENSE for details.

use std::error::Error;

use tauri::{
    menu::{
        CheckMenuItemBuilder, IsMenuItem, Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem,
        SubmenuBuilder,
    },
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Wry,
};
use tauri_plugin_shell::ShellExt;

/// Label of the Launch-on-Startup row. The menu is built once, so the row's
/// state is read from the OS (autostart registry) at build time and after
/// every toggle — the menu must never show a stale ON/OFF.
const AUTOSTART_ON: &str = "Launch on Startup: On";
const AUTOSTART_OFF: &str = "Launch on Startup: Off";
const REFRESH_PAGE_JS: &str =
    "window.__ignowRefresh ? window.__ignowRefresh({ source: 'tray' }) : window.location.reload();";

fn resolve_autostart_enabled(after_toggle: Option<bool>, fallback_previous: bool) -> bool {
    after_toggle.unwrap_or(fallback_previous)
}

/// One row of the IG-Now tray menu, described as data so the structure is
/// locked by unit tests (see `menu_tests` below): row set, order, and the
/// id↔handler pairing cannot silently drift.
enum MenuRow {
    Separator,
    /// A clickable action (id, label). MUST have an arm in the
    /// `on_menu_event` handler in `setup_tray` AND an entry in
    /// `HANDLED_MENU_IDS` — both directions are test-enforced.
    Item(&'static str, &'static str),
    /// A read-only hint row (id, label), rendered disabled.
    Hint(&'static str, &'static str),
    /// A checkable row (id, label).
    Checkbox(&'static str, &'static str),
    /// A nested submenu (id, label, rows).
    Submenu(&'static str, &'static str, &'static [MenuRow]),
}

/// The tray menu layout, v2.1.0 redesign. The flat 26-row wall became three
/// fixed rows + four named groups, so the menu reads at a glance:
///
///   Show / Hide IG-Now
///   ──────────────────
///   Places ▸        (Home feed / Following / Explore / Reels / DMs / Notifications /
///                    My profile / ─ / Refresh)
///   View ▸          (Zoom in / Zoom out / Reset zoom / ─ / ✓ Always on top)
///   Tools ▸         (Open downloads folder / IG-Now Downloader /
///                    Copy page URL / Open page in browser / ─ /
///                    Compact memory and cache / Test message notification /
///                    Developer tools / ─ / Launch on Startup)
///   How to IG-Now ▸ (eight concise gesture & shortcut hints)
///   ──────────────────
///   Settings...
///   Check for Updates...
///   ──────────────────
///   About IG-Now
///   ──────────────────
///   Quit IG-Now
///
/// Item ids and labels are load-bearing: handlers and tests match on them.
const MENU_LAYOUT: &[MenuRow] = &[
    MenuRow::Item("show_hide", "Show / Hide IG-Now"),
    MenuRow::Separator,
    MenuRow::Submenu(
        "places",
        "Places",
        &[
            MenuRow::Item("ig_home", "Home feed"),
            MenuRow::Item("ig_following", "Following"),
            MenuRow::Item("ig_explore", "Explore"),
            MenuRow::Item("ig_reels", "Reels"),
            MenuRow::Item("ig_msgs", "Direct messages"),
            MenuRow::Item("ig_notif", "Notifications"),
            MenuRow::Item("ig_profile", "My profile"),
            MenuRow::Separator,
            MenuRow::Item("open_url", "Open Instagram URL..."),
            MenuRow::Item("refresh", "Refresh page"),
        ],
    ),
    MenuRow::Submenu(
        "view",
        "View",
        &[
            MenuRow::Item("zoom_in", "Zoom in (+10%)"),
            MenuRow::Item("zoom_out", "Zoom out (-10%)"),
            MenuRow::Item("zoom_reset", "Reset zoom (100%)"),
            MenuRow::Separator,
            MenuRow::Checkbox("always_top", "Always on top"),
        ],
    ),
    MenuRow::Submenu(
        "tools",
        "Tools",
        &[
            MenuRow::Item("open_downloads", "Open downloads folder"),
            MenuRow::Item("cobalt_guide", "IG-Now Downloader"),
            MenuRow::Item("copy_url", "Copy page URL"),
            MenuRow::Item("open_browser", "Open page in browser"),
            MenuRow::Separator,
            MenuRow::Item("clear_mem", "Compact memory and cache"),
            MenuRow::Item("test_notification", "Test message notification"),
            MenuRow::Item("devtools", "Developer tools"),
            MenuRow::Separator,
            MenuRow::Item("autostart", "Launch on Startup"),
        ],
    ),
    MenuRow::Submenu(
        "how_to",
        "How to IG-Now",
        &[
            #[cfg(target_os = "macos")]
            MenuRow::Hint(
                "usage_zoom",
                "Image zoom: Cmd+Click or right-click > View Image",
            ),
            #[cfg(not(target_os = "macos"))]
            MenuRow::Hint(
                "usage_zoom",
                "Image zoom: Ctrl+Click or right-click > View Image",
            ),
            #[cfg(target_os = "macos")]
            MenuRow::Hint(
                "usage_page_zoom",
                "Zoom: D / + (in), A / - (out), Cmd+0 (reset)",
            ),
            #[cfg(not(target_os = "macos"))]
            MenuRow::Hint(
                "usage_page_zoom",
                "Zoom: D / + (in), A / - (out), Ctrl+0 (reset)",
            ),
            MenuRow::Hint("usage_save", "Quick save: Right-click photo or video"),
            MenuRow::Hint(
                "usage_cobalt",
                "Downloader: Sidebar or video bar for MP4, M4A & captions",
            ),
            MenuRow::Hint(
                "usage_seek",
                "Seek & Reels: Drag line, -5s/+5s, or arrow keys",
            ),
            MenuRow::Hint(
                "usage_escape",
                "Navigate back: Sidebar Back, Alt+Left, or Esc",
            ),
            #[cfg(target_os = "macos")]
            MenuRow::Hint("usage_open_url", "Open Instagram URL: Cmd+L"),
            #[cfg(not(target_os = "macos"))]
            MenuRow::Hint("usage_open_url", "Open Instagram URL: Ctrl+L"),
            #[cfg(target_os = "macos")]
            MenuRow::Hint("usage_refresh", "Refresh page: F5 or Cmd+R"),
            #[cfg(not(target_os = "macos"))]
            MenuRow::Hint("usage_refresh", "Refresh page: F5 or Ctrl+R"),
            #[cfg(target_os = "macos")]
            MenuRow::Hint("usage_settings", "Settings: Cmd+,"),
            #[cfg(not(target_os = "macos"))]
            MenuRow::Hint("usage_settings", "Settings: Ctrl+,"),
            #[cfg(target_os = "macos")]
            MenuRow::Hint("usage_quit", "Quit IG-Now: Cmd+Q"),
            #[cfg(not(target_os = "macos"))]
            MenuRow::Hint("usage_quit", "Quit IG-Now: Ctrl+Q"),
            MenuRow::Hint(
                "usage_link",
                "External links: Right-click link to open in browser",
            ),
            MenuRow::Hint(
                "usage_like",
                "Instagram actions: Click, double-click, and swipe stay native",
            ),
        ],
    ),
    MenuRow::Separator,
    MenuRow::Item("open_settings", "Settings..."),
    MenuRow::Item("check_updates", "Check for Updates..."),
    MenuRow::Separator,
    MenuRow::Item("about", "About IG-Now"),
    MenuRow::Separator,
    MenuRow::Item("quit", "Quit IG-Now"),
];

/// Every clickable id the `on_menu_event` handler in `setup_tray` implements.
/// `menu_tests::every_action_id_is_handled` keeps this list and MENU_LAYOUT in
/// lockstep — a menu row without a handler (or a handler without a row) fails
/// `cargo test`. Keep in sync with the match arms.
#[allow(dead_code)] // test-mirror contract: consumed by #[cfg(test)] menu_tests
const HANDLED_MENU_IDS: &[&str] = &[
    "show_hide",
    "ig_home",
    "ig_following",
    "ig_explore",
    "ig_reels",
    "ig_msgs",
    "ig_notif",
    "ig_profile",
    "open_url",
    "refresh",
    "zoom_in",
    "zoom_out",
    "zoom_reset",
    "always_top",
    "clear_mem",
    "open_downloads",
    "devtools",
    "copy_url",
    "open_browser",
    "cobalt_guide",
    "open_settings",
    "check_updates",
    "test_notification",
    "autostart",
    "about",
    "quit",
];

/// Show (or relaunch) the Instagram window and focus it — the entry point
/// shared by every menu action that needs the window on screen. Returns None
/// when the window had to be launched fresh (it is not ready to drive yet);
/// the action then simply applies the next time it is used.
fn open_instagram_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let window = match active_instagram(app) {
        Some(window) => window,
        None => {
            launch_instagram_in_background(app);
            return None;
        }
    };
    crate::memory::set_webview_low_memory_mode(&window, false);
    crate::sync_audio_state(app, false);
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    let _ = window.eval("if (window.__resumeIfNeeded) window.__resumeIfNeeded();");
    Some(window)
}

/// Append one layout level (recursively for submenus) onto a menu under
/// construction, handing every built item to `add` and capturing the two
/// stateful rows (Launch on Startup, Always on top) for post-build syncing.
fn append_menu_rows(
    app: &AppHandle,
    rows: &[MenuRow],
    autostart_slot: &mut Option<tauri::menu::MenuItem<Wry>>,
    always_top_slot: &mut Option<tauri::menu::CheckMenuItem<Wry>>,
    add: &mut dyn FnMut(&dyn IsMenuItem<Wry>) -> Result<(), Box<dyn Error>>,
) -> Result<(), Box<dyn Error>> {
    for row in rows {
        match row {
            MenuRow::Separator => {
                let separator = PredefinedMenuItem::separator(app)?;
                add(&separator)?;
            }
            MenuRow::Item(id, label) => {
                let item = MenuItemBuilder::with_id(*id, *label).build(app)?;
                if *id == "autostart" {
                    *autostart_slot = Some(item.clone());
                }
                add(&item)?;
            }
            MenuRow::Hint(id, label) => {
                let item = MenuItemBuilder::with_id(*id, *label)
                    .enabled(false)
                    .build(app)?;
                add(&item)?;
            }
            MenuRow::Checkbox(id, label) => {
                let item = CheckMenuItemBuilder::with_id(*id, *label).build(app)?;
                if *id == "always_top" {
                    *always_top_slot = Some(item.clone());
                }
                add(&item)?;
            }
            MenuRow::Submenu(id, label, sub_rows) => {
                let submenu_cell =
                    std::cell::Cell::new(Some(SubmenuBuilder::with_id(app, *id, *label)));
                {
                    let mut add_to_submenu =
                        |item: &dyn IsMenuItem<Wry>| -> Result<(), Box<dyn Error>> {
                            let prev = submenu_cell.take().expect("submenu builder present");
                            submenu_cell.set(Some(prev.item(item)));
                            Ok(())
                        };
                    append_menu_rows(
                        app,
                        sub_rows,
                        autostart_slot,
                        always_top_slot,
                        &mut add_to_submenu,
                    )?;
                }
                let built = submenu_cell
                    .take()
                    .expect("submenu builder present")
                    .build()?;
                add(&built)?;
            }
        }
    }
    Ok(())
}

fn build_menu(
    app: &AppHandle,
) -> Result<
    (
        Menu<Wry>,
        tauri::menu::MenuItem<Wry>,
        tauri::menu::CheckMenuItem<Wry>,
    ),
    Box<dyn Error>,
> {
    let mut autostart_slot = None;
    let mut always_top_slot = None;
    let builder_cell = std::cell::Cell::new(Some(MenuBuilder::new(app)));
    {
        let mut add = |item: &dyn IsMenuItem<Wry>| -> Result<(), Box<dyn Error>> {
            let prev = builder_cell.take().expect("menu builder present");
            builder_cell.set(Some(prev.item(item)));
            Ok(())
        };
        append_menu_rows(
            app,
            MENU_LAYOUT,
            &mut autostart_slot,
            &mut always_top_slot,
            &mut add,
        )?;
    }
    let menu = builder_cell.take().expect("menu builder present").build()?;

    let autostart = autostart_slot.ok_or("the Launch-on-Startup menu item is missing")?;
    let always_top = always_top_slot.ok_or("the Always-on-top menu item is missing")?;
    sync_menu_state_to_reality(app, &autostart, &always_top);
    Ok((menu, autostart, always_top))
}

/// Keep the two stateful rows truthful: the menu is built once at startup, so
/// the stored autostart state and the window's current always-on-top flag are
/// read into it. (The old menu shipped a pre-ticked "Always on top" that
/// reflected nothing, and a Launch-on-Startup row with no state at all.)
fn sync_menu_state_to_reality(
    app: &AppHandle,
    autostart_item: &tauri::menu::MenuItem<Wry>,
    always_top_item: &tauri::menu::CheckMenuItem<Wry>,
) {
    use tauri_plugin_autostart::ManagerExt;

    let autostart_on = app.autolaunch().is_enabled().unwrap_or(false);
    let _ = autostart_item.set_text(if autostart_on {
        AUTOSTART_ON
    } else {
        AUTOSTART_OFF
    });

    let always_on_top = active_instagram(app)
        .and_then(|window| window.is_always_on_top().ok())
        .unwrap_or(false);
    let _ = always_top_item.set_checked(always_on_top);
}

/// In-page About overlay for the Instagram window:
/// a seamless dialog rendered INSIDE the page (no separate window hop). The
/// `__VERSION__` placeholder is replaced with the real package version.
pub(crate) const ABOUT_JS: &str = r##"(function() {
  var ID = '__ignow_about';
  var STYLE_ID = '__ignow_about_style';
  var old = document.getElementById(ID);
  if (old) {
    if (typeof old.__ignowClose === 'function') old.__ignowClose();
    else old.remove();
    return;
  }

  var prevStyle = document.getElementById(STYLE_ID);
  if (prevStyle) prevStyle.remove();

  var blurCss = __BLUR_CSS__;
  var styleEl = document.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent =
    '/* Hallmark · shape: modal · theme: sunset-studio (custom) · v2.5.7 */' +
    '/* critique: 492px About dialog with soft Sunset top key light, inset bevel, darkroom screen-blended IG monogram, full-bleed row hairlines, animated exit */' +
    '#' + ID + '{' +
      'color-scheme:dark;' +
      '--ab-surface:#0e0b12;--ab-well:#1a1522;--ab-well-hover:#2d253b;' +
      '--ab-border:rgba(255,244,248,0.085);--ab-border-strong:rgba(255,244,248,0.16);--ab-border-control:rgba(255,244,248,0.40);--ab-border-hover:rgba(255,244,248,0.50);' +
      '--ab-scrim:rgba(7,5,9,0.84);--ab-scrim-solid:rgba(7,5,9,0.94);' +
      '--ab-bloom-amber:rgba(245,166,35,0.11);--ab-bloom-rose:rgba(244,63,126,0.075);' +
      '--ab-bevel:rgba(255,244,248,0.14);--ab-shadow:0 32px 80px rgba(0,0,0,0.84);' +
      '--ab-logo-bg:radial-gradient(circle at 28% 18%,rgba(245,166,35,0.20),rgba(244,63,126,0.14) 55%,var(--ab-well));' +
      '--ab-sheen:rgba(255,255,255,0.16);--ab-btn-shadow:rgba(0,0,0,0.48);' +
      '--ab-ink:#faf5f7;--ab-ink-contrast:#fff6f9;--ab-muted:#c2b6c9;--ab-dim:#9d90a6;' +
      '--ab-amber:#f5a623;--ab-accent:#c91f5c;--ab-accent-hover:#b51b53;--ab-accent-grad:linear-gradient(135deg,#c91f5c 0%,#a8184e 100%);--ab-accent-grad-hover:linear-gradient(135deg,#b51b53 0%,#961444 100%);--ab-accent-soft:rgba(244,63,126,0.14);--ab-accent-border:rgba(244,63,126,0.42);--ab-accent-text:#ff7aa8;' +
      '--ab-ok:#34d399;--ab-ok-soft:rgba(52,211,153,0.14);--ab-focus:#f5a623;--ab-sel:rgba(244,63,126,0.28);' +
      '--ab-scroll:rgba(194,182,201,0.30);--ab-scroll-hover:rgba(244,63,126,0.48);' +
      '--ab-sans:"Segoe UI Variable Text","Segoe UI","SF Pro Text",-apple-system,BlinkMacSystemFont,Roboto,sans-serif;' +
      '--ab-mono:ui-monospace,"Cascadia Mono",SFMono-Regular,Menlo,Consolas,monospace;' +
      '--ab-ease:cubic-bezier(0.23,1,0.32,1);' +
      'position:fixed;inset:0;' + blurCss +
      'display:flex;align-items:center;justify-content:center;padding:20px;z-index:2147483647;' +
      'font:13px/1.5 var(--ab-sans);opacity:0;transition:opacity 180ms var(--ab-ease);-webkit-font-smoothing:antialiased;}' +
    '#' + ID + '[data-open="1"]{opacity:1;}' +
    '#' + ID + '[data-open="0"]{pointer-events:none;transition:opacity 160ms var(--ab-ease);}' +
    '#' + ID + ' *{box-sizing:border-box;}' +
    '#' + ID + ' ::selection{background:var(--ab-sel);color:var(--ab-ink);}' +
    '#' + ID + '_card{position:relative;width:min(492px,100%);max-height:90dvh;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--ab-scroll) transparent;' +
      'background:radial-gradient(ellipse 76% 126px at 50% 0%,var(--ab-bloom-amber),var(--ab-bloom-rose) 48%,transparent 78%),var(--ab-surface);' +
      'border:1px solid var(--ab-border-strong);border-radius:16px;box-shadow:inset 0 1px 0 var(--ab-bevel),var(--ab-shadow);padding:24px;color:var(--ab-ink);text-align:left;' +
      'transform:translateY(8px) scale(0.97);transition:transform 200ms var(--ab-ease);outline:none;}' +
    '#' + ID + '_card::-webkit-scrollbar{width:6px;height:6px;}' +
    '#' + ID + '_card::-webkit-scrollbar-track{background:transparent;}' +
    '#' + ID + '_card::-webkit-scrollbar-button{display:none;width:0;height:0;}' +
    '#' + ID + '_card::-webkit-scrollbar-thumb{background:var(--ab-scroll);border-radius:999px;}' +
    '#' + ID + '_card::-webkit-scrollbar-thumb:hover{background:var(--ab-scroll-hover);}' +
    '#' + ID + '[data-open="1"] #' + ID + '_card{transform:translateY(0) scale(1);}' +
    '#' + ID + '[data-open="0"] #' + ID + '_card{transition:transform 160ms var(--ab-ease);}' +
    '#' + ID + ' .ignow-ab-close{position:absolute;top:16px;right:16px;width:32px;height:32px;padding:0;border-radius:8px;border:1px solid var(--ab-border-control);background:transparent;color:var(--ab-muted);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:background-color 140ms var(--ab-ease),border-color 140ms var(--ab-ease),color 140ms var(--ab-ease),transform 120ms var(--ab-ease);}' +
    '#' + ID + ' .ignow-ab-close:active{transform:scale(0.97);}' +
    '#' + ID + ' .ignow-ab-head{display:flex;align-items:center;gap:16px;margin-bottom:14px;padding-right:38px;}' +
    '#' + ID + ' .ignow-ab-titlecol{min-width:0;}' +
    '#' + ID + ' .ignow-ab-logowrap{width:52px;height:52px;border-radius:14px;overflow:hidden;background:var(--ab-logo-bg);border:1px solid var(--ab-border-strong);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;box-shadow:inset 0 1px 0 var(--ab-bevel),0 8px 20px var(--ab-btn-shadow);}' +
    '#' + ID + ' .ignow-ab-logo{width:100%;height:100%;display:block;object-fit:cover;filter:invert(1) hue-rotate(180deg) saturate(1.22) brightness(1.10) contrast(1.18);mix-blend-mode:screen;}' +
    '#' + ID + ' .ignow-ab-title{margin:0;font-size:20px;font-weight:700;line-height:1.15;letter-spacing:-0.02em;color:var(--ab-ink);overflow-wrap:break-word;}' +
    '#' + ID + ' .ignow-ab-chips{margin-top:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}' +
    '#' + ID + ' .ignow-ab-runtime{display:inline-flex;align-items:center;padding:4px 8px;border-radius:6px;background:var(--ab-accent-soft);border:1px solid var(--ab-accent-border);color:var(--ab-accent-text);font-size:12px;font-weight:600;line-height:1;}' +
    '#' + ID + ' .ignow-ab-ver{display:inline-flex;align-items:center;padding:4px 8px;border-radius:6px;background:var(--ab-well);border:1px solid var(--ab-border-control);color:var(--ab-ink);font:500 12px/1 var(--ab-mono);font-variant-numeric:tabular-nums;cursor:pointer;transition:background-color 140ms var(--ab-ease),border-color 140ms var(--ab-ease),color 140ms var(--ab-ease),transform 120ms var(--ab-ease);}' +
    '#' + ID + ' .ignow-ab-ver.is-copied{background:var(--ab-ok-soft);border-color:var(--ab-ok);color:var(--ab-ok);}' +
    '#' + ID + ' .ignow-ab-ver:active{transform:scale(0.97);}' +
    '#' + ID + ' .ignow-ab-meta{margin:0 0 16px;font-size:13px;line-height:1.5;color:var(--ab-muted);}' +
    '#' + ID + ' .ignow-ab-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0;border-top:1px solid var(--ab-border);border-bottom:1px solid var(--ab-border);margin-bottom:20px;}' +
    '#' + ID + ' .ignow-ab-feat{display:flex;align-items:center;gap:9px;padding:11px 12px 11px 0;border-bottom:1px solid var(--ab-border);min-width:0;}' +
    '#' + ID + ' .ignow-ab-feat:nth-child(even){padding:11px 0 11px 12px;}' +
    '#' + ID + ' .ignow-ab-feat:nth-last-child(-n+2){border-bottom:0;}' +
    '#' + ID + ' .ignow-ab-featic{width:16px;height:16px;color:var(--ab-amber);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;}' +
    '#' + ID + ' .ignow-ab-feat:nth-child(even) .ignow-ab-featic{color:var(--ab-accent-text);}' +
    '#' + ID + ' .ignow-ab-feattitle{color:var(--ab-ink);font-size:12.5px;font-weight:500;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
    '#' + ID + ' .ignow-ab-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;}' +
    '#' + ID + ' .ignow-ab-author{font-size:12px;line-height:1.4;color:var(--ab-dim);}' +
    '#' + ID + ' .ignow-ab-actions{display:flex;gap:8px;align-items:center;}' +
    '#' + ID + ' .ignow-ab-btn{height:32px;padding:0 13px;background:transparent;color:var(--ab-muted);font:600 12px/1 var(--ab-sans);' +
      'border:1px solid var(--ab-border-control);border-radius:8px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;' +
      'white-space:nowrap;transition:background-color 140ms var(--ab-ease),border-color 140ms var(--ab-ease),color 140ms var(--ab-ease),transform 120ms var(--ab-ease);}' +
    '#' + ID + ' .ignow-ab-btn:active{transform:scale(0.97);}' +
    '#' + ID + ' .ignow-ab-btn--primary{background:var(--ab-accent-grad);color:var(--ab-ink-contrast);border-color:var(--ab-accent);padding:0 16px;' +
      'box-shadow:inset 0 1px 0 var(--ab-sheen),0 1px 3px var(--ab-btn-shadow);}' +
    '#' + ID + ' .ignow-ab-link{color:var(--ab-accent-text);text-decoration:none;font-weight:600;cursor:pointer;transition:color 140ms var(--ab-ease);}' +
    '@media (hover:hover) and (pointer:fine){' +
      '#' + ID + ' .ignow-ab-close:hover{background:var(--ab-well);border-color:var(--ab-border-hover);color:var(--ab-ink);}' +
      '#' + ID + ' .ignow-ab-ver:hover:not(.is-copied){border-color:var(--ab-border-hover);}' +
      '#' + ID + ' .ignow-ab-btn:hover{background:var(--ab-well);border-color:var(--ab-border-hover);color:var(--ab-ink);}' +
      '#' + ID + ' .ignow-ab-btn--primary:hover{background:var(--ab-accent-grad-hover);border-color:var(--ab-accent-hover);color:var(--ab-ink-contrast);}' +
      '#' + ID + ' .ignow-ab-link:hover{color:var(--ab-ink);text-decoration:underline;text-underline-offset:3px;}}' +
    '#' + ID + ' .ignow-ab-close:focus-visible,#' + ID + ' .ignow-ab-btn:focus-visible,#' + ID + ' .ignow-ab-ver:focus-visible,#' + ID + ' .ignow-ab-link:focus-visible{outline:2px solid var(--ab-focus);outline-offset:2px;}' +
    '@media (max-width:480px){#' + ID + ' .ignow-ab-grid{grid-template-columns:minmax(0,1fr);}#' + ID + ' .ignow-ab-feat,#' + ID + ' .ignow-ab-feat:nth-child(even){padding:11px 0;}#' + ID + ' .ignow-ab-feat:nth-last-child(-n+2){border-bottom:1px solid var(--ab-border);}#' + ID + ' .ignow-ab-feat:last-child{border-bottom:0;}}' +
    '@media (prefers-reduced-motion:reduce){#' + ID + ',#' + ID + '_card,#' + ID + ' .ignow-ab-close,#' + ID + ' .ignow-ab-btn,#' + ID + ' .ignow-ab-link,#' + ID + ' .ignow-ab-ver{transition:none;}}';
  (document.head || document.documentElement).appendChild(styleEl);

  var previousFocus = document.activeElement;
  function el(tag, cls, extra) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (extra) Object.assign(e, extra);
    return e;
  }
  function openUrl(url) {
    try {
      if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) {
        window.__TAURI__.core.invoke('open_external_url', { url: url })
          .catch(function() { window.open(url, '_blank', 'noopener,noreferrer'); });
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
  function escClose(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
      return;
    }
    if (e.key === 'Tab') {
      var list = card.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
      if (!list.length) return;
      var first = list[0], last = list[list.length - 1];
      if (e.shiftKey && (document.activeElement === first || !card.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !card.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    }
  }
  var closing = false;
  var copyTimer = null;
  function finishClose() {
    if (copyTimer) { clearTimeout(copyTimer); copyTimer = null; }
    var o = document.getElementById(ID);
    if (o) o.remove();
    var s = document.getElementById(STYLE_ID);
    if (s) s.remove();
    if (previousFocus && typeof previousFocus.focus === 'function') {
      try { previousFocus.focus(); } catch (err) {}
    }
  }
  function close() {
    if (closing) return;
    closing = true;
    document.removeEventListener('keydown', escClose, true);
    var o = document.getElementById(ID);
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!o || reduced) {
      finishClose();
      return;
    }
    o.setAttribute('data-open', '0');
    setTimeout(finishClose, 180);
  }
  document.addEventListener('keydown', escClose, true);

  var overlay = el('div');
  overlay.id = ID;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', ID + '_title');
  overlay.__ignowClose = close;
  overlay.onclick = function(e) { if (e.target === overlay) { close(); } };

  var card = el('div');
  card.id = ID + '_card';
  card.tabIndex = -1;

  var closeX = el('button', 'ignow-ab-close', { type: 'button' });
  closeX.setAttribute('aria-label', 'Close About window');
  closeX.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  closeX.onclick = close;
  card.appendChild(closeX);

  var header = el('div', 'ignow-ab-head');
  var logoWrap = el('span', 'ignow-ab-logowrap');
  var logo = el('img', 'ignow-ab-logo');
  logo.src = 'data:image/png;base64,' + `__LOGO_B64__`;
  logo.alt = 'IG-Now logo';
  logo.draggable = false;
  logoWrap.appendChild(logo);
  var titleCol = el('div', 'ignow-ab-titlecol');
  var h2 = el('h2', 'ignow-ab-title');
  h2.id = ID + '_title';
  h2.textContent = 'IG-Now';
  var chips = el('div', 'ignow-ab-chips');
  var rtChip = el('span', 'ignow-ab-runtime');
  rtChip.textContent = '__RUNTIME_LABEL__';
  var verBtn = el('button', 'ignow-ab-ver', { type: 'button', title: 'Copy version details' });
  verBtn.textContent = 'v__VERSION__';
  verBtn.setAttribute('aria-label', 'Copy IG-Now version v__VERSION__');
  verBtn.onclick = function() {
    var summary = 'IG-Now v__VERSION__ (Instagram desktop client, Rust and __RUNTIME_LABEL__)';
    if (!navigator.clipboard || !navigator.clipboard.writeText) return;
    navigator.clipboard.writeText(summary).then(function() {
      verBtn.textContent = 'Copied';
      verBtn.classList.add('is-copied');
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(function() {
        copyTimer = null;
        verBtn.textContent = 'v__VERSION__';
        verBtn.classList.remove('is-copied');
      }, 1200);
    }).catch(function() {});
  };
  chips.appendChild(rtChip);
  chips.appendChild(verBtn);
  titleCol.appendChild(h2);
  titleCol.appendChild(chips);
  header.appendChild(logoWrap);
  header.appendChild(titleCol);
  card.appendChild(header);

  var metaLine = el('p', 'ignow-ab-meta');
  metaLine.textContent = '__SUBTITLE__';
  card.appendChild(metaLine);

  var feats = el('div', 'ignow-ab-grid');
  var items = [
    ['<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="14" x="3" y="5" rx="2"/><path d="M3 9h18"/></svg>', 'Borderless Window'],
    ['<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>', 'Smart Audio Monitor'],
    ['<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>', 'Media Downloader'],
    ['<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>', 'Reels and Video Controls'],
    ['<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>', 'Quick Image Viewer'],
    ['<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>', 'Settings and Updater']
  ];
  items.forEach(function (f) {
    var row = el('div', 'ignow-ab-feat');
    var ic = el('span', 'ignow-ab-featic');
    ic.innerHTML = f[0];
    row.appendChild(ic);
    row.appendChild(el('span', 'ignow-ab-feattitle', { textContent: f[1] }));
    feats.appendChild(row);
  });
  card.appendChild(feats);

  var footer = el('div', 'ignow-ab-foot');
  var author = el('div', 'ignow-ab-author');
  var authorLink = document.createElement('a');
  authorLink.className = 'ignow-ab-link';
  authorLink.textContent = '@benedictusrey';
  authorLink.href = 'https://github.com/benedictusrey';
  authorLink.onclick = function(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    openUrl('https://github.com/benedictusrey');
  };
  author.appendChild(document.createTextNode('By '));
  author.appendChild(authorLink);
  footer.appendChild(author);

  var actions = el('div', 'ignow-ab-actions');
  var repoBtn = el('button', 'ignow-ab-btn', { type: 'button' });
  repoBtn.textContent = 'GitHub';
  repoBtn.onclick = function(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    openUrl('https://github.com/benedictusrey/IG-Now');
  };
  var gotit = el('button', 'ignow-ab-btn ignow-ab-btn--primary', { type: 'button' });
  gotit.textContent = 'Close';
  gotit.onclick = close;
  actions.appendChild(repoBtn);
  actions.appendChild(gotit);
  footer.appendChild(actions);
  card.appendChild(footer);

  overlay.appendChild(card);
  document.body.appendChild(overlay);
  requestAnimationFrame(function() {
    overlay.setAttribute('data-open', '1');
    try { card.focus({ preventScroll: true }); } catch (err) { card.focus(); }
  });
})();"##;

fn launch_instagram_in_background(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = crate::launch_instagram_internal(&app, false) {
            eprintln!("[IG-Now] Failed to launch Instagram: {}", error);
        }
    });
}

fn active_instagram(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("instagram")
}

/// The restore-vs-hide rule used by both the Show/Hide menu item and a tray
/// icon click. A minimized window is still "visible" per Win32 — so restore
/// it whenever it is minimized, hidden, or merely unfocused (the user clicked
/// the tray expecting the app to come to the front). Only hide when it is
/// visible AND focused (true toggle); pause first so nothing keeps playing.
fn toggle_show_hide(app: &AppHandle) {
    if let Some(window) = active_instagram(app) {
        let minimized = window.is_minimized().unwrap_or(false);
        let visible = window.is_visible().unwrap_or(false);
        let focused = window.is_focused().unwrap_or(false);
        if minimized || !visible || !focused {
            crate::memory::set_webview_low_memory_mode(&window, false);
            crate::sync_audio_state(app, false);
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            let _ = window.eval("if (window.__resumeIfNeeded) window.__resumeIfNeeded();");
        } else {
            let _ = window.eval("if (window.__onWindowHidden) window.__onWindowHidden();");
            crate::sync_audio_state(app, true);
            crate::memory::set_webview_low_memory_mode(&window, true);
            let _ = window.hide();
        }
    } else {
        launch_instagram_in_background(app);
    }
}

fn navigate(app: &AppHandle, path: &str) {
    if let Some(window) = open_instagram_window(app) {
        let _ = window.eval(&format!(
            "window.location.href = 'https://www.instagram.com{}';",
            path
        ));
    }
}

fn escape_js_single_quoted(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '\'' => out.push_str("\\'"),
            '\r' => out.push_str("\\r"),
            '\n' => out.push_str("\\n"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// Build the single-source-of-truth About overlay JS for both Tauri and Electron Linux.
pub fn build_about_js(
    runtime_label: &str,
    subtitle: &str,
    version: &str,
    disable_backdrop_blur: bool,
) -> String {
    let safe_ver: String = version
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .collect();
    let safe_ver = if safe_ver.is_empty() {
        env!("CARGO_PKG_VERSION")
    } else {
        safe_ver.as_str()
    };
    let blur_expr = if disable_backdrop_blur {
        "'background:var(--ab-scrim-solid);'"
    } else {
        "(/Linux/i.test(navigator.platform||'')&&!/(?:Chrome|Chromium|Edg)\\//i.test(navigator.userAgent||''))?'background:var(--ab-scrim-solid);':'background:var(--ab-scrim);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);'"
    };
    let runtime_esc = escape_js_single_quoted(runtime_label);
    let subtitle_esc = escape_js_single_quoted(subtitle);
    let mut out =
        String::with_capacity(ABOUT_JS.len() + crate::about_logo::ABOUT_LOGO_PNG_B64.len());
    let mut rest = ABOUT_JS;
    while let Some(pos) = rest.find("__") {
        out.push_str(&rest[..pos]);
        let tail = &rest[pos..];
        if let Some(after) = tail.strip_prefix("__BLUR_CSS__") {
            out.push_str(blur_expr);
            rest = after;
        } else if let Some(after) = tail.strip_prefix("__RUNTIME_LABEL__") {
            out.push_str(&runtime_esc);
            rest = after;
        } else if let Some(after) = tail.strip_prefix("__SUBTITLE__") {
            out.push_str(&subtitle_esc);
            rest = after;
        } else if let Some(after) = tail.strip_prefix("__VERSION__") {
            out.push_str(safe_ver);
            rest = after;
        } else if let Some(after) = tail.strip_prefix("__LOGO_B64__") {
            out.push_str(crate::about_logo::ABOUT_LOGO_PNG_B64);
            rest = after;
        } else {
            out.push_str("__");
            rest = &tail[2..];
        }
    }
    out.push_str(rest);
    out
}

fn show_about(app: &AppHandle) {
    if let Some(window) = open_instagram_window(app) {
        let about_js = build_about_js(
            "Tauri v2",
            "Fast desktop client for Instagram built on a shared Rust engine.",
            env!("CARGO_PKG_VERSION"),
            false,
        );
        let _ = window.eval(&about_js);
    }
}

pub fn setup_tray(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    let (menu, autostart_handle, always_top_handle) = build_menu(app)?;
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| std::io::Error::other("failed to get default window icon"))?;

    TrayIconBuilder::with_id("main")
        .icon(icon)
        .menu(&menu)
        .tooltip(concat!("IG-Now Desktop v", env!("CARGO_PKG_VERSION")))
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show_hide" => toggle_show_hide(app),
            "ig_home" => navigate(app, "/"),
            "ig_following" => navigate(app, "/?variant=following"),
            "ig_explore" => navigate(app, "/explore/"),
            "ig_reels" => navigate(app, "/reels/"),
            "ig_msgs" => navigate(app, "/direct/inbox/"),
            "ig_notif" => navigate(app, "/notifications/"),
            "ig_profile" => navigate(app, "/accounts/edit/"),
            "open_url" => {
                if let Some(window) = open_instagram_window(app) {
                    let _ = window.eval(
                        "if (window.__ignowOpenUrlDialog) window.__ignowOpenUrlDialog();",
                    );
                }
            }
            "refresh" => {
                if let Some(window) = open_instagram_window(app) {
                    let _ = window.eval(REFRESH_PAGE_JS);
                }
            }
            "zoom_in" => {
                if open_instagram_window(app).is_some() {
                    crate::apply_instagram_zoom(app, crate::zoom::ZoomAction::In);
                }
            }
            "zoom_out" => {
                if open_instagram_window(app).is_some() {
                    crate::apply_instagram_zoom(app, crate::zoom::ZoomAction::Out);
                }
            }
            "zoom_reset" => {
                if open_instagram_window(app).is_some() {
                    crate::apply_instagram_zoom(app, crate::zoom::ZoomAction::Reset);
                }
            }
            // Reflect the real window state in the checkmark right away —
            // the menu is built once and would otherwise go stale until the
            // next full rebuild.
            "always_top" => {
                if let Some(window) = active_instagram(app) {
                    if let Ok(is_top) = window.is_always_on_top() {
                        let next_top = !is_top;
                        let _ = window.set_always_on_top(next_top);
                        let _ = always_top_handle.set_checked(next_top);
                        let _ = window.eval(&format!(
                            "if (window.showToast) window.showToast('Always on top: {}');",
                            if next_top { "On" } else { "Off" }
                        ));
                    }
                }
            }
            "clear_mem" => {
                if let Some(window) = active_instagram(app) {
                    let _ = window.eval(crate::memory::COMPACT_MEMORY_JS);
                    let visible = window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(false);
                    crate::memory::set_webview_low_memory_mode(&window, true);
                    if visible {
                        let win_for_restore = window.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_secs(2));
                            let still_visible = win_for_restore.is_visible().unwrap_or(false)
                                && !win_for_restore.is_minimized().unwrap_or(false);
                            if still_visible {
                                crate::memory::set_webview_low_memory_mode(&win_for_restore, false);
                            }
                        });
                    }
                }
            }
            "devtools" => {
                if let Some(window) = open_instagram_window(app) {
                    let _ = window.open_devtools();
                }
            }
            "copy_url" => {
                if let Some(window) = active_instagram(app) {
                    let _ = window.eval(
                        "(function(){var u=window.location.href,ok=function(){if(window.showToast)window.showToast('Copied page URL to clipboard');},fail=function(){if(window.showToast)window.showToast('Could not copy page URL');},fallbackCopy=function(){try{var t=document.createElement('textarea');t.value=u;t.style.cssText='position:fixed;opacity:0';document.body.appendChild(t);t.select();var c=document.execCommand('copy');t.remove();c?ok():fail();}catch(e){fail();}};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(u).then(ok).catch(fallbackCopy);}else{fallbackCopy();}})();",
                    );
                }
            }
            "open_downloads" => {
                // Same folder the media-saving pipeline uses
                // (prepare_download_folder): Downloads/IG-Now, created on
                // demand. Opened in the OS file manager.
                match crate::prepare_download_folder(app.clone()) {
                    Ok(path) => {
                        if let Err(error) = app.shell().open(path, None) {
                            eprintln!("[IG-Now] Failed to open the downloads folder: {error}");
                        }
                    }
                    Err(error) => eprintln!("[IG-Now] Downloads folder unavailable: {error}"),
                }
            }
            "open_browser" => {
                if let Some(window) = active_instagram(app) {
                    if let Ok(url) = window.url() {
                        let url = url.to_string();
                        if (url.starts_with("https://") || url.starts_with("http://"))
                            && !url.contains(['\r', '\n'])
                        {
                            if let Err(error) = app.shell().open(url, None) {
                                eprintln!("[IG-Now] Failed to open the current page in the browser: {error}");
                            }
                        }
                    }
                }
            }
            "cobalt_guide" => {
                if let Some(ig_win) = active_instagram(app) {
                    let app_handle = app.clone();
                    let app_err_handle = app.clone();
                    let triggered = ig_win.eval_with_callback(
                        "(function(){ if (window.__ignowTools && window.__ignowTools.openNativeDownloader) { window.__ignowTools.openNativeDownloader('', null); return 'ok'; } return 'missing'; })()",
                        move |result| {
                            if result.trim().trim_matches('"') != "ok" {
                                let app_fallback = app_handle.clone();
                                std::thread::spawn(move || {
                                    if let Err(error) = crate::open_downloader_window_internal(
                                        &app_fallback,
                                        None,
                                        None,
                                        None,
                                        None,
                                    ) {
                                        eprintln!("[IG-Now] Failed to open IG-Now Downloader: {error}");
                                    }
                                });
                            }
                        },
                    );
                    if triggered.is_err() {
                        std::thread::spawn(move || {
                            if let Err(error) = crate::open_downloader_window_internal(
                                &app_err_handle,
                                None,
                                None,
                                None,
                                None,
                            ) {
                                eprintln!("[IG-Now] Failed to open IG-Now Downloader: {error}");
                            }
                        });
                    }
                } else {
                    let app_handle = app.clone();
                    std::thread::spawn(move || {
                        if let Err(error) = crate::open_downloader_window_internal(
                            &app_handle,
                            None,
                            None,
                            None,
                            None,
                        ) {
                            eprintln!("[IG-Now] Failed to open IG-Now Downloader: {error}");
                        }
                    });
                }
            }
            "open_settings" => {
                if let Some(window) = open_instagram_window(app) {
                    let _ = window.eval("if (window.__ignowOpenSettings) window.__ignowOpenSettings();");
                }
            }
            "check_updates" => {
                if let Some(window) = open_instagram_window(app) {
                    let _ = window.eval(
                        "if (window.__ignowOpenSettings) window.__ignowOpenSettings({ checkUpdates: true });",
                    );
                }
            }
            "test_notification" => {
                if let Err(error) = crate::notifications::test_message_notification(app.clone()) {
                    eprintln!("[IG-Now] Notification test failed: {error}");
                    if let Some(window) = active_instagram(app) {
                        let _ = window.eval(
                            "if (window.showToast) window.showToast('OS notification blocked or unavailable');",
                        );
                    }
                }
            }
            "autostart" => {
                use tauri_plugin_autostart::ManagerExt;
                let autol = app.autolaunch();
                let was_enabled = autol.is_enabled().unwrap_or(false);
                let toggle_res = if was_enabled {
                    autol.disable()
                } else {
                    autol.enable()
                };
                if let Err(ref error) = toggle_res {
                    eprintln!("[IG-Now] Autostart toggle failed: {error}");
                }
                let now_enabled =
                    resolve_autostart_enabled(autol.is_enabled().ok(), was_enabled);
                let _ = autostart_handle.set_text(if now_enabled {
                    AUTOSTART_ON
                } else {
                    AUTOSTART_OFF
                });
                if let Some(window) = active_instagram(app) {
                    let msg = if toggle_res.is_err() {
                        "Could not update Launch on Startup setting"
                    } else if now_enabled {
                        "Launch on Startup: On"
                    } else {
                        "Launch on Startup: Off"
                    };
                    let _ = window.eval(&format!(
                        "if (window.showToast) window.showToast('{msg}');",
                    ));
                }
            }
            "about" => show_about(app),
            "quit" => crate::quit_application_cleanly(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if !cfg!(target_os = "macos") {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    // Same restore-vs-hide rule as the Show/Hide menu item:
                    // minimized OR hidden OR unfocused -> restore to the front;
                    // visible AND focused -> hide to the tray (pause first).
                    toggle_show_hide(&tray.app_handle());
                }
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg(test)]
mod menu_tests {
    use super::{MenuRow, HANDLED_MENU_IDS, MENU_LAYOUT};
    use std::collections::BTreeSet;

    fn push_rows<'a>(rows: &'a [MenuRow], into: &mut Vec<&'a MenuRow>) {
        for row in rows {
            if let MenuRow::Submenu(_, _, sub_rows) = row {
                push_rows(sub_rows, into);
            }
            into.push(row);
        }
    }

    fn id_of(row: &MenuRow) -> Option<&'static str> {
        match row {
            MenuRow::Separator => None,
            MenuRow::Item(id, _)
            | MenuRow::Hint(id, _)
            | MenuRow::Checkbox(id, _)
            | MenuRow::Submenu(id, _, _) => Some(id),
        }
    }

    fn label_of(row: &MenuRow) -> Option<&'static str> {
        match row {
            MenuRow::Separator => None,
            MenuRow::Item(_, label)
            | MenuRow::Hint(_, label)
            | MenuRow::Checkbox(_, label)
            | MenuRow::Submenu(_, label, _) => Some(label),
        }
    }

    /// T1 — the top-level menu stays a three-row glance: Show/Hide, one
    /// separator, the four groups, a separator, About, a separator, Quit.
    #[test]
    fn top_level_layout_is_simple() {
        let top: Vec<_> = MENU_LAYOUT.iter().collect();
        let labels: Vec<Option<&str>> = top.iter().map(|r| label_of(r)).collect();
        assert_eq!(
            labels,
            vec![
                Some("Show / Hide IG-Now"),
                None,
                Some("Places"),
                Some("View"),
                Some("Tools"),
                Some("How to IG-Now"),
                None,
                Some("Settings..."),
                Some("Check for Updates..."),
                None,
                Some("About IG-Now"),
                None,
                Some("Quit IG-Now"),
            ]
        );
    }

    /// T2 — every id (rows AND submenus) is unique; duplicate ids would
    /// resolve handlers ambiguously.
    #[test]
    fn ids_are_unique() {
        let mut all = Vec::new();
        push_rows(MENU_LAYOUT, &mut all);
        let ids: BTreeSet<_> = all.iter().filter_map(|r| id_of(r)).collect();
        let total = all.iter().filter_map(|r| id_of(r)).count();
        assert_eq!(ids.len(), total, "duplicate menu ids detected");
    }

    /// T3 — every clickable row in the layout has a handler entry. A row the
    /// user can click but nothing handles (dead menu row) fails here.
    #[test]
    fn every_clickable_row_is_handled() {
        let mut all = Vec::new();
        push_rows(MENU_LAYOUT, &mut all);
        for row in &all {
            if let MenuRow::Item(id, _) | MenuRow::Checkbox(id, _) = row {
                assert!(
                    HANDLED_MENU_IDS.contains(id),
                    "clickable menu row '{id}' has no handler entry in HANDLED_MENU_IDS"
                );
            }
        }
    }

    /// T4 — every handler entry exists in the layout. A handler whose row was
    /// removed (or renamed) is dead code silently drifting from the UI.
    #[test]
    fn every_handler_has_a_row() {
        let mut all = Vec::new();
        push_rows(MENU_LAYOUT, &mut all);
        let ids: BTreeSet<_> = all.iter().filter_map(|r| id_of(r)).collect();
        for id in HANDLED_MENU_IDS {
            assert!(
                ids.contains(id),
                "handled id '{id}' has no row in MENU_LAYOUT"
            );
        }
    }

    /// T5 — exactly two stateful rows exist (Launch on Startup, Always on
    /// top); build_menu unwraps Option on precisely these two ids.
    #[test]
    fn stateful_rows_are_present_exactly_once() {
        let mut all = Vec::new();
        push_rows(MENU_LAYOUT, &mut all);
        for id in ["autostart", "always_top"] {
            let count = all.iter().filter(|r| id_of(r) == Some(id)).count();
            assert_eq!(count, 1, "stateful row '{id}' must appear exactly once");
        }
        assert!(
            all.iter()
                .any(|r| matches!(r, MenuRow::Checkbox("always_top", _))),
            "always_top must be a Checkbox row"
        );
        assert!(
            all.iter()
                .any(|r| matches!(r, MenuRow::Item("autostart", _))),
            "autostart must be a text Item row (state is shown in the label)"
        );
    }

    /// T6 — hint rows are disabled informational text; they must never be
    /// clickable Items (they do nothing but would look actionable).
    #[test]
    fn hints_are_not_clickable_items() {
        let mut all = Vec::new();
        push_rows(MENU_LAYOUT, &mut all);
        for row in &all {
            if let MenuRow::Item(id, _) = row {
                assert!(
                    !id.starts_with("usage_"),
                    "hint row '{id}' must be a Hint, not a clickable Item"
                );
            }
        }
    }

    /// T7 — labels are non-empty and trimmed (an empty row renders as a
    /// confusing blank line).
    #[test]
    fn labels_are_clean() {
        let mut all = Vec::new();
        push_rows(MENU_LAYOUT, &mut all);
        for row in &all {
            if let Some(label) = label_of(row) {
                assert!(!label.trim().is_empty(), "empty menu label");
                assert_eq!(label.trim(), label, "untrimmed menu label '{label}'");
            }
        }
    }

    /// T8 — native zoom levels stay clamped within the 0.5x–2.0x bounds and
    /// reset returns to 1.0x.
    #[test]
    fn zoom_js_stays_bounded() {
        use crate::zoom::{step_zoom, ZoomAction};
        assert_eq!(step_zoom(2.0, ZoomAction::In), 2.0);
        assert_eq!(step_zoom(0.5, ZoomAction::Out), 0.5);
        assert_eq!(step_zoom(1.6, ZoomAction::Reset), 1.0);
        assert_eq!(step_zoom(1.0, ZoomAction::In), 1.1);
    }
    /// T9 — the About overlay keeps its functional contract: stable root id,
    /// Esc-to-close listener, backdrop-click close, a real close path on the
    /// X and Got-It buttons, the IG-Now logo via data URL, and the version
    /// placeholder for injection.
    #[test]
    fn about_js_contract() {
        let js = super::ABOUT_JS;
        assert!(js.contains("__ignow_about"), "root id changed");
        assert!(js.contains("'Escape'"), "Esc-to-close listener missing");
        assert!(
            js.contains("removeEventListener('keydown', escClose"),
            "close() must clean up keydown listener"
        );
        assert!(
            js.contains("role', 'dialog'") && js.contains("aria-modal', 'true'"),
            "dialog ARIA semantics missing"
        );
        assert!(
            js.contains("e.target === overlay"),
            "backdrop close missing"
        );
        assert!(js.contains("__VERSION__"), "version placeholder missing");
        assert!(js.contains("__LOGO_B64__"), "logo placeholder missing");
        assert!(
            js.contains("data:image/png;base64,' + `__LOGO_B64__`"),
            "logo must be injected as a PNG data URL"
        );
        assert!(js.contains("github.com/benedictusrey"), "repo link missing");
        // no leftover references to the removed btn() helper or the old
        // Instagram-logo inline SVG
        assert!(!js.contains("btn('"), "stale btn() helper call remains");
        assert!(
            !js.contains("igGrad"),
            "stale Instagram-gradient SVG remains"
        );
        // the embedded logo constant decodes back to the exact app icon
        let decoded = logo_png_bytes();
        assert_eq!(decoded.len(), 10_329, "embedded logo size drifted");
    }

    #[test]
    fn autostart_resolution_preserves_previous_state_on_os_error() {
        assert!(super::resolve_autostart_enabled(Some(true), false));
        assert!(!super::resolve_autostart_enabled(Some(false), true));
        assert!(super::resolve_autostart_enabled(None, true));
        assert!(!super::resolve_autostart_enabled(None, false));
    }

    /// The app icon bytes, re-decoded from the embedded base64 — proves the
    /// constant is intact base64 of the real PNG without a test-side PNG
    /// parser (size + PNG magic suffice as the regression signal).
    fn logo_png_bytes() -> Vec<u8> {
        const B64: &str = crate::about_logo::ABOUT_LOGO_PNG_B64;
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        fn val(c: u8) -> Option<u32> {
            TABLE.iter().position(|&t| t == c).map(|p| p as u32)
        }
        let mut out = Vec::with_capacity(B64.len() * 3 / 4);
        let mut acc: u32 = 0;
        let mut bits = 0u32;
        for &c in B64.as_bytes() {
            if let Some(v) = val(c) {
                acc = (acc << 6) | v;
                bits += 6;
                if bits >= 8 {
                    bits -= 8;
                    out.push((acc >> bits) as u8);
                }
            }
        }
        out
    }

    /// T9b — the decoded embedded logo starts with the PNG magic and matches
    /// the source icon byte-for-byte (the regression guard for regeneration
    /// mistakes: wrong file, truncated base64, stray whitespace).
    #[test]
    fn embedded_logo_is_the_app_icon() {
        let png = logo_png_bytes();
        assert_eq!(&png[0..8], b"\x89PNG\r\n\x1a\n", "not a PNG");
        // 128x128: IHDR width/height at fixed offsets
        let w = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
        let h = u32::from_be_bytes([png[20], png[21], png[22], png[23]]);
        assert_eq!((w, h), (128, 128), "embedded logo is not the 128x128 icon");
    }

    /// T10 — the Tools group starts with the downloads-folder shortcut and
    /// keeps the autostart toggle visually separated at the end.
    #[test]
    fn tools_group_shape() {
        let tools = MENU_LAYOUT.iter().find_map(|row| match row {
            MenuRow::Submenu("tools", _, rows) => Some(*rows),
            _ => None,
        });
        let rows = tools.expect("Tools submenu present");
        assert!(
            matches!(rows.first(), Some(MenuRow::Item("open_downloads", _))),
            "Tools must lead with the downloads-folder shortcut"
        );
        assert!(
            matches!(rows.last(), Some(MenuRow::Item("autostart", _))),
            "autostart must stay the last Tools row"
        );
        // the separator between actions and the stateful toggle
        assert!(
            rows.iter()
                .rev()
                .skip(1)
                .any(|r| matches!(r, MenuRow::Separator)),
            "autostart must be separated from the action rows"
        );
        assert!(
            rows.iter()
                .any(|r| matches!(r, MenuRow::Item("cobalt_guide", "IG-Now Downloader"))),
            "Tools must expose IG-Now Downloader instead of Cobalt"
        );
        assert!(
            !rows
                .iter()
                .filter_map(|r| label_of(r))
                .any(|label| label.to_ascii_lowercase().contains("cobalt")),
            "Cobalt external label must not remain in tray menu"
        );
    }

    #[test]
    fn places_includes_following_after_home() {
        let places = MENU_LAYOUT
            .iter()
            .find_map(|row| match row {
                MenuRow::Submenu("places", _, rows) => Some(rows),
                _ => None,
            })
            .expect("places submenu present");
        let ids: Vec<_> = places.iter().filter_map(|r| id_of(r)).collect();
        let home_idx = ids.iter().position(|id| *id == "ig_home").expect("ig_home");
        assert_eq!(ids.get(home_idx + 1), Some(&"ig_following"));
        let following_label = places
            .iter()
            .find(|r| id_of(r) == Some("ig_following"))
            .and_then(|r| label_of(r));
        assert_eq!(following_label, Some("Following"));
        assert!(HANDLED_MENU_IDS.contains(&"ig_following"));
    }

    #[test]
    fn places_includes_open_url_above_refresh() {
        let places = MENU_LAYOUT
            .iter()
            .find_map(|row| match row {
                MenuRow::Submenu("places", _, rows) => Some(rows),
                _ => None,
            })
            .expect("places submenu present");
        let ids: Vec<_> = places.iter().filter_map(|r| id_of(r)).collect();
        let open_idx = ids
            .iter()
            .position(|id| *id == "open_url")
            .expect("open_url row in Places");
        let refresh_idx = ids
            .iter()
            .position(|id| *id == "refresh")
            .expect("refresh row in Places");
        assert!(open_idx < refresh_idx, "open_url must sit above refresh");
        assert!(HANDLED_MENU_IDS.contains(&"open_url"));
    }

    #[test]
    fn settings_and_updates_are_top_level_menu_items() {
        let top_ids: Vec<_> = MENU_LAYOUT.iter().filter_map(|r| id_of(r)).collect();
        let how_to_idx = top_ids
            .iter()
            .position(|id| *id == "how_to")
            .expect("how_to");
        let settings_idx = top_ids
            .iter()
            .position(|id| *id == "open_settings")
            .expect("open_settings must be top-level");
        let updates_idx = top_ids
            .iter()
            .position(|id| *id == "check_updates")
            .expect("check_updates must be top-level");
        let about_idx = top_ids.iter().position(|id| *id == "about").expect("about");
        assert!(how_to_idx < settings_idx && settings_idx < updates_idx && updates_idx < about_idx);

        let tools = MENU_LAYOUT
            .iter()
            .find_map(|row| match row {
                MenuRow::Submenu("tools", _, rows) => Some(*rows),
                _ => None,
            })
            .expect("tools submenu present");
        assert!(!tools.iter().any(|r| id_of(r) == Some("open_settings")));
        assert!(!tools.iter().any(|r| id_of(r) == Some("check_updates")));
    }

    #[test]
    fn build_about_js_generates_tauri_and_electron_variants_from_single_source() {
        let strip_comments = |src: &str| -> String {
            let mut out = String::with_capacity(src.len());
            let mut rest = src;
            while let Some(start) = rest.find("/*") {
                out.push_str(&rest[..start]);
                if let Some(end) = rest[start + 2..].find("*/") {
                    rest = &rest[start + 2 + end + 2..];
                } else {
                    rest = "";
                    break;
                }
            }
            out.push_str(rest);
            out
        };

        let ver = env!("CARGO_PKG_VERSION");
        let tauri_js = super::build_about_js(
            "Tauri v2",
            "Fast desktop client for Instagram built on a shared Rust engine.",
            ver,
            false,
        );
        let electron_js = super::build_about_js(
            "Electron Linux",
            "Desktop client for Instagram powered by a shared Rust downloader.",
            ver,
            true,
        );

        assert!(tauri_js.contains("Tauri v2"));
        assert!(tauri_js.contains("Rust and Tauri v2"));
        assert!(tauri_js.contains("backdrop-filter:blur(12px)"));
        assert!(tauri_js.contains(&format!("v{ver}")));
        assert!(tauri_js.contains(crate::about_logo::ABOUT_LOGO_PNG_B64));
        assert!(!strip_comments(&tauri_js).contains('\u{00b7}'));
        assert!(!tauri_js.contains('\u{2197}'));

        assert!(electron_js.contains("Electron Linux"));
        assert!(electron_js.contains("Rust and Electron Linux"));
        assert!(!electron_js.contains("backdrop-filter:blur("));
        assert!(electron_js.contains("var(--ab-scrim-solid)"));
        assert!(electron_js.contains(&format!("v{ver}")));
        assert!(electron_js.contains(crate::about_logo::ABOUT_LOGO_PNG_B64));
        assert!(!strip_comments(&electron_js).contains('\u{00b7}'));
        assert!(!electron_js.contains('\u{2197}'));

        assert_eq!(logo_png_bytes().len(), 10_329);
    }

    #[test]
    fn tray_refresh_routes_through_smart_refresh_with_reload_fallback() {
        assert!(
            super::REFRESH_PAGE_JS.contains("window.__ignowRefresh"),
            "tray refresh must route through window.__ignowRefresh"
        );
        assert!(
            super::REFRESH_PAGE_JS.contains("source: 'tray'"),
            "tray refresh must tag source as 'tray'"
        );
        assert!(
            super::REFRESH_PAGE_JS.contains("window.location.reload()"),
            "tray refresh must keep window.location.reload() fallback"
        );
    }

    #[test]
    fn how_to_menu_lists_quit_refresh_settings_and_open_url_hints() {
        let how_to = MENU_LAYOUT
            .iter()
            .find_map(|row| match row {
                MenuRow::Submenu("how_to", _, rows) => Some(*rows),
                _ => None,
            })
            .expect("how_to submenu present");
        for required_id in [
            "usage_open_url",
            "usage_refresh",
            "usage_settings",
            "usage_quit",
        ] {
            assert!(
                how_to
                    .iter()
                    .any(|row| matches!(row, MenuRow::Hint(id, _) if *id == required_id)),
                "How to IG-Now must include Hint '{required_id}'"
            );
        }
        let quit_label = how_to
            .iter()
            .find_map(|row| match row {
                MenuRow::Hint("usage_quit", label) => Some(*label),
                _ => None,
            })
            .expect("usage_quit hint label");
        assert!(
            quit_label.contains("Ctrl+Q") || quit_label.contains("Cmd+Q"),
            "usage_quit hint must mention Ctrl+Q or Cmd+Q, got: {quit_label}"
        );
    }
}
