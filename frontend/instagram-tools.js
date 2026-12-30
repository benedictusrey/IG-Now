// IG-Now — High-Performance Desktop Client for Instagram
// Sole Author & Creator: Benedictus Reynaldo Hartanto (@benedictusrey)
// Repository: https://github.com/benedictusrey/IG-Now
// All rights reserved. See LICENSE for details.

(function () {
  if (window.top !== window || window.location?.protocol === "about:") return;
  if (window.__ignowMediaToolsInstalled) return;
  window.__ignowMediaToolsInstalled = true;

  const invoke = window.__TAURI__?.core?.invoke;
  const mediaCacheMap = new Map();
  const DEFAULT_SETTINGS = {
    borderlessTitlebar: true,
    closeToTray: true,
    showImageDownloadButton: true,
    showSidebarFollowingButton: true,
    muteReelsByDefault: false,
    muteAppAudio: false,
    appearance: "match",
    autoCheckUpdates: true,
    lastUpdateCheckAt: 0
  };
  const initialSettings = {
    ...DEFAULT_SETTINGS,
    ...(window.__IG_SETTINGS__ && typeof window.__IG_SETTINGS__ === "object" ? window.__IG_SETTINGS__ : {})
  };
  const state = {
    menu: null,
    toast: null,
    viewer: null,
    settingsModal: null,
    openUrlModal: null,
    noteClipModal: null,
    settings: initialSettings,
    userAudioPreference: initialSettings.muteReelsByDefault ? "muted" : "auto",
    activeVideo: null,
    videoAudioUnlocked: !initialSettings.muteReelsByDefault,
    // True while IG-Now itself is assigning `video.muted` — the volumechange
    // guard must not fight our own assignments (they fire synchronously).
    volumeGuardSuppressed: false,
    // True while IG-Now itself is clicking Instagram's native mute toggle —
    // prevents neighbor video volumechange events from flipping global pref.
    autoNativeSyncActive: false,
    // Driven by native AudioEngine (`window.__ignowSyncAudioState`): true when
    // either manual app mute or hidden-window silence is active.
    engineAudioMuted: Boolean(initialSettings.muteAppAudio),
    navHistory: [window.location.href],
    navIndex: 0,
    mediaCache: mediaCacheMap,
    rawNodeCache: mediaCacheMap
  };
  const REFRESH_STATE_KEY = "__ignow_refresh_state";
  const REFRESH_STATE_MAX_AGE_MS = 30000;
  const DRAFT_WARNING_WINDOW_MS = 3000;
  const isMacPlatform = () => /Mac|iPhone|iPad|iPod/i.test(
    navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ""
  );
  const modKeyLabel = () => (isMacPlatform() ? "Cmd" : "Ctrl");
  let activeBorderless = Boolean(state.settings.borderlessTitlebar);
  let borderlessRestartPending = false;
  let pendingBorderlessPatch = false;
  let settingsSaveQueue = Promise.resolve();
  let lastDraftWarnAt = 0;
  let refreshSpinTimer = null;

  (function restoreRefreshState() {
    try {
      const raw = window.sessionStorage?.getItem(REFRESH_STATE_KEY);
      if (!raw) return;
      window.sessionStorage.removeItem(REFRESH_STATE_KEY);
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== "object") return;
      if (typeof saved.ts !== "number" || !Number.isFinite(saved.ts) || Date.now() - saved.ts > REFRESH_STATE_MAX_AGE_MS || saved.ts - Date.now() > 5000) {
        return;
      }
      if (Array.isArray(saved.navHistory) && saved.navHistory.length > 0) {
        const allValid = saved.navHistory.filter(u => typeof u === "string" && u.length > 0);
        const trimmedCount = Math.max(0, allValid.length - 60);
        const cleaned = trimmedCount > 0 ? allValid.slice(-60) : allValid;
        if (cleaned.length > 0) {
          state.navHistory = cleaned;
          const idx = typeof saved.navIndex === "number" && Number.isFinite(saved.navIndex)
            ? Math.trunc(saved.navIndex) - trimmedCount
            : cleaned.length - 1;
          state.navIndex = Math.max(0, Math.min(idx, cleaned.length - 1));
        }
      }
      if (saved.userAudioPreference === "muted" || saved.userAudioPreference === "unmuted" || saved.userAudioPreference === "auto") {
        state.userAudioPreference = saved.userAudioPreference;
      }
    } catch {
      // Ignore storage restrictions or malformed snapshots.
    }
  })();
  const controlActions = new WeakMap();
  const videoControllers = new WeakMap();

  const style = document.createElement("style");
  style.textContent = `
    .ignow-media-viewer,
    .ignow-media-viewer *,
    .ignow-media-menu,
    .ignow-media-menu * {
      box-sizing: border-box;
    }

    .ignow-media-viewer {
      position: fixed;
      inset: 0;
      z-index: 2147483646;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 22px;
      background: rgba(0, 0, 0, 0.82);
      backdrop-filter: blur(12px);
      font: 13px "Segoe UI", Arial, sans-serif;
    }

    .ignow-media-viewer__panel {
      position: relative;
      display: flex;
      flex-direction: column;
      width: min(96vw, 1160px);
      height: min(94vh, 900px);
      overflow: hidden;
      border: 1px solid rgba(255, 255, 255, 0.18);
      border-radius: 18px;
      background: rgba(18, 18, 22, 0.96);
      box-shadow: 0 24px 80px rgba(0, 0, 0, 0.55);
    }

    .ignow-media-viewer__toolbar {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 54px;
      padding: 9px 12px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.12);
      color: #fff;
    }

    .ignow-media-viewer__toolbar button,
    .ignow-media-viewer__toolbar input {
      accent-color: #e1306c;
    }

    .ignow-media-viewer__toolbar button {
      min-width: 32px;
      height: 32px;
      padding: 0 9px;
      border: 0;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.12);
      color: #fff;
      cursor: pointer;
    }

    .ignow-media-viewer__toolbar button:hover {
      background: rgba(255, 255, 255, 0.24);
    }

    .ignow-media-viewer__toolbar button:focus-visible {
      outline: 2px solid #4a90ff;
      outline-offset: 2px;
    }

    .ignow-media-viewer__toolbar .ignow-media-viewer__close {
      margin-left: auto;
      font-size: 19px;
    }

    .ignow-media-viewer__zoom {
      width: 180px;
      cursor: pointer;
    }

    .ignow-media-viewer__zoom-label {
      min-width: 45px;
      color: #ddd;
      text-align: right;
      font-variant-numeric: tabular-nums;
    }

    .ignow-media-viewer__viewport {
      position: relative;
      flex: 1;
      min-height: 0;
      overflow: hidden;
      cursor: grab;
      touch-action: none;
      user-select: none;
    }

    .ignow-media-viewer__viewport:active {
      cursor: grabbing;
    }

    .ignow-media-viewer__image {
      position: absolute;
      top: 50%;
      left: 50%;
      display: block;
      width: auto;
      height: auto;
      min-width: 0;
      min-height: 0;
      max-width: none;
      max-height: none;
      margin: 0;
      padding: 0;
      border: 0;
      object-fit: contain;
      opacity: 0;
      transform-origin: center center;
      will-change: transform;
      user-select: none;
      pointer-events: none;
    }

    .ignow-media-menu {
      position: fixed;
      z-index: 2147483647;
      min-width: 248px;
      padding: 6px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 10px;
      background: #141417;
      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.48);
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
    }

    .ignow-media-menu button {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 9px 11px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: #f5f5f5;
      text-align: left;
      cursor: pointer;
    }

    .ignow-media-menu button:hover,
    .ignow-media-menu button:focus-visible {
      background: rgba(255, 255, 255, 0.1);
      outline: 2px solid #4a90ff;
      outline-offset: -2px;
    }

    .ignow-media-menu__divider {
      height: 1px;
      margin: 4px 6px;
      background: rgba(255, 255, 255, 0.1);
    }

    .ignow-video-host {
      position: relative !important;
    }

    .ignow-video-controls {
      position: absolute !important;
      right: 0 !important;
      bottom: 0 !important;
      left: 0 !important;
      z-index: 2147483642 !important;
      display: flex !important;
      align-items: center !important;
      gap: 4px !important;
      min-height: 28px !important;
      /* 76px right reserve: Instagram floats its own mute / fullscreen
         buttons over the video's bottom-right corner. Our controls flex
         inside the remaining space so the two never overlap (v2.1.0). */
      padding: 0 76px 12px 10px !important;
      border: 0 !important;
      border-radius: 0 !important;
      background: transparent !important;
      box-shadow: none !important;
      color: #fff !important;
      font: 12px "Segoe UI", Arial, sans-serif !important;
      opacity: 1 !important;
      /* Let Instagram's own mute/fullscreen controls receive clicks everywhere
         except the small IG-Now play and Search seek controls. */
      pointer-events: none !important;
      user-select: none !important;
      touch-action: none !important;
    }

    .ignow-video-controls button {
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      flex: 0 0 auto !important;
      width: 24px !important;
      height: 26px !important;
      padding: 0 !important;
      border: 0 !important;
      border-radius: 4px !important;
      background: transparent !important;
      color: #fff !important;
      cursor: pointer !important;
      font: 15px/1 "Segoe UI Symbol", "Segoe UI", Arial, sans-serif !important;
      text-shadow: 0 1px 4px rgba(0, 0, 0, 0.85) !important;
      pointer-events: auto !important;
    }

    .ignow-video-controls button:hover,
    .ignow-video-controls button:focus-visible {
      background: rgba(255, 255, 255, 0.18) !important;
      outline: 2px solid #f4f5f7 !important;
      outline-offset: 1px !important;
    }

    .ignow-video-controls__time {
      flex: 0 0 auto !important;
      min-width: 30px !important;
      color: rgba(255, 255, 255, 0.92) !important;
      font-variant-numeric: tabular-nums !important;
      text-align: left !important;
      white-space: nowrap !important;
      text-shadow: 0 1px 4px rgba(0, 0, 0, 0.85) !important;
    }

    .ignow-video-controls__time--total {
      text-align: right !important;
    }

    /* Mute toggle — lives in the LEFT cluster next to the play button so it
       can never sit on top of the total-time label (v2.1.0 fix), and so
       Instagram's own right-side controls (mute, fullscreen) are never
       overlapped either. It owns a hover-expand LEVEL slider: hover/focus
       the button (or drag the slider) to reveal a 64px horizontal volume
       track synchronized with Instagram's own vertical slider (both read
       and write the video element — single source of truth, v2.1.0). */
    .ignow-video-controls__volume {
      flex: 0 0 auto !important;
      width: 28px !important;
      height: 26px !important;
      font-size: 15px !important;
    }

    /* Level slider — an ABSOLUTE overlay anchored to the right of the mute
       button: it participates ZERO in flex layout, so the bar's geometry
       (and above all the seek line's width) is INVARIANT whether the track
       is open, closed, or mid-transition (a flex participant squeezed the
       seek line to its 28px minimum and shifted every control by ~56px
       whenever the track expanded — caught live by the Edge suite). Open
       state: group hover/focus, or the JS-open class while dragging. */
    .ignow-video-controls__volume-group {
      position: relative !important;
      display: inline-flex !important;
      align-items: center !important;
      flex: 0 0 auto !important;
      gap: 0 !important;
    }

    .ignow-video-controls__volume-group:hover .ignow-video-controls__volume-slider,
    .ignow-video-controls__volume-group.ignow-volume-open .ignow-video-controls__volume-slider {
      transform: scaleX(1) !important;
      opacity: 1 !important;
      pointer-events: auto !important;
    }

    .ignow-video-controls__volume-slider {
      position: absolute !important;
      left: 0 !important;
      bottom: 100% !important;
      top: auto !important;
      z-index: 2 !important;
      flex: 0 0 auto !important;
      width: 64px !important;
      min-width: 0 !important;
      height: 23px !important;
      min-height: 23px !important;
      margin: 0 !important;
      padding: 10px 0 !important;
      border: 0 !important;
      border-radius: 999px !important;
      transform: scaleX(0) !important;
      transform-origin: left center !important;
      opacity: 0 !important;
      overflow: hidden !important;
      box-sizing: border-box !important;
      background: linear-gradient(
        to right,
        #fff 0%,
        #fff var(--ignow-volume, 50%),
        rgba(255, 255, 255, 0.42) var(--ignow-volume, 50%),
        rgba(255, 255, 255, 0.42) 100%
      ) !important;
      background-clip: content-box !important;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.75) !important;
      cursor: pointer !important;
      pointer-events: none !important;
      appearance: none !important;
      -webkit-appearance: none !important;
      accent-color: #fff !important;
      transition: transform 0.16s ease, opacity 0.16s ease !important;
    }

    .ignow-video-controls__volume-slider::-webkit-slider-runnable-track {
      height: 3px !important;
      border: 0 !important;
      border-radius: 999px !important;
      background: transparent !important;
    }

    .ignow-video-controls__volume-slider::-webkit-slider-thumb {
      width: 10px !important;
      height: 10px !important;
      margin-top: -3.5px !important;
      border: 0 !important;
      border-radius: 50% !important;
      background: #fff !important;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.8) !important;
    }

    .ignow-video-controls__volume-slider:focus-visible {
      transform: scaleX(1) !important;
      opacity: 1 !important;
      pointer-events: auto !important;
      outline: 2px solid #f4f5f7 !important;
      outline-offset: 2px !important;
    }

    /* Mute-first users: a muted element shows its audible level on the
       slider (matches Instagram's native slider behaviour) while the icon
       carries the muted state. */
    .ignow-video-controls__volume--muted {
      color: rgba(255, 255, 255, 0.72) !important;
    }

    /* Dedicated −5s / +5s seek buttons flanking the progress line — the
       mouse/touch equivalent of the Left/Right arrow keys. */
    .ignow-video-controls__skip {
      flex: 0 0 auto !important;
      width: auto !important;
      min-width: 24px !important;
      padding: 0 3px !important;
      font: 600 10px/1 "Segoe UI", Arial, sans-serif !important;
      letter-spacing: 0.01em !important;
    }

    /* Dedicated previous / next buttons — the mouse/touch equivalent of the
       Up/Down arrow keys (reel navigation, page scroll elsewhere). */
    .ignow-video-controls__nav {
      flex: 0 0 auto !important;
      width: 28px !important;
      height: 26px !important;
      font-size: 14px !important;
    }

    .ignow-video-controls__download {
      flex: 0 0 auto !important;
      width: 28px !important;
      height: 26px !important;
    }

    .ignow-sidebar-refresh,
    .ignow-sidebar-back,
    .ignow-sidebar-forward,
    .ignow-sidebar-downloader {
      display: flex;
      align-items: center;
      gap: 16px;
      width: 100%;
      height: 48px;
      margin: 4px 0;
      padding: 12px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: #f5f5f5;
      font: 400 16px/20px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      text-align: left;
      cursor: pointer;
      box-sizing: border-box;
      transition: background-color 140ms ease, opacity 140ms ease;
    }

    .ignow-sidebar-refresh:hover,
    .ignow-sidebar-back:hover:not([aria-disabled="true"]),
    .ignow-sidebar-forward:hover:not([aria-disabled="true"]),
    .ignow-sidebar-downloader:hover {
      background: rgba(128, 128, 128, 0.16);
    }

    .ignow-sidebar-refresh:active,
    .ignow-sidebar-back:active:not([aria-disabled="true"]),
    .ignow-sidebar-forward:active:not([aria-disabled="true"]),
    .ignow-sidebar-downloader:active {
      transform: scale(0.98);
    }

    .ignow-sidebar-refresh:focus-visible,
    .ignow-sidebar-back:focus-visible,
    .ignow-sidebar-forward:focus-visible,
    .ignow-sidebar-downloader:focus-visible {
      outline: 2px solid #f5f5f5;
      outline-offset: 2px;
    }

    .ignow-sidebar-back[aria-disabled="true"],
    .ignow-sidebar-forward[aria-disabled="true"] {
      opacity: 0.42;
    }

    .ignow-sidebar-refresh__icon,
    .ignow-sidebar-back__icon,
    .ignow-sidebar-forward__icon,
    .ignow-sidebar-downloader__icon {
      flex: 0 0 auto;
      width: 24px;
      height: 24px;
      transition: transform 140ms ease;
    }

    @keyframes ignow-refresh-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }

    .ignow-sidebar-refresh--spinning .ignow-sidebar-refresh__icon {
      animation: ignow-refresh-spin 320ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    .ignow-sidebar-back:hover:not([aria-disabled="true"]) .ignow-sidebar-back__icon {
      transform: translateX(-2px);
    }

    .ignow-sidebar-forward:hover:not([aria-disabled="true"]) .ignow-sidebar-forward__icon {
      transform: translateX(2px);
    }

    .ignow-sidebar-refresh__label,
    .ignow-sidebar-back__label,
    .ignow-sidebar-forward__label,
    .ignow-sidebar-downloader__label {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .ignow-sidebar-refresh--compact,
    .ignow-sidebar-back--compact,
    .ignow-sidebar-forward--compact,
    .ignow-sidebar-downloader--compact {
      width: 48px;
      justify-content: center;
      padding: 12px;
      gap: 0;
    }

    .ignow-sidebar-refresh--compact .ignow-sidebar-refresh__label,
    .ignow-sidebar-back--compact .ignow-sidebar-back__label,
    .ignow-sidebar-forward--compact .ignow-sidebar-forward__label,
    .ignow-sidebar-downloader--compact .ignow-sidebar-downloader__label {
      display: none;
    }

    .ignow-sidebar-floating-nav {
      position: fixed;
      left: 12px;
      bottom: 84px;
      z-index: 2147483640;
      display: flex;
      flex-direction: column;
      gap: 4px;
      color: #f5f5f5;
    }

    /* Narrow hosts (Search cards, small embeds): there is no room for the
       navigation pair OR the seek-skip pair next to Instagram's own
       controls — hide both (the arrow keys still do both jobs) so the
       progress line gets the width instead of being squeezed to a sliver.
       Also drop the wide right reserve, which only exists to clear
       Instagram's floating corner buttons on large players. */
    .ignow-video-controls--compact {
      gap: 4px !important;
      padding-right: 12px !important;
    }

    .ignow-video-controls--compact .ignow-video-controls__nav {
      display: none !important;
    }

    .ignow-video-controls--compact .ignow-video-controls__skip {
      display: none !important;
    }

    /* Compact hosts have no width for a level slider either — the mute
       toggle and the Up/Down/Left/Right arrows keep doing the job. */
    .ignow-video-controls--compact .ignow-video-controls__volume-slider {
      display: none !important;
    }

    .ignow-video-controls--compact .ignow-video-controls__time {
      min-width: 30px !important;
      font-size: 11px !important;
    }

    .ignow-video-controls__progress {
      position: relative !important;
      flex: 1 1 auto !important;
      min-width: 28px !important;
      /* 3px visual line with a 23px pointer hit area (10px transparent
         padding, clipped from the background): easy to grab on every video,
         without growing the visible strip or stealing big page areas. */
      height: 23px !important;
      min-height: 23px !important;
      margin: -10px 0 !important;
      padding: 10px 0 !important;
      box-sizing: border-box !important;
      border: 0 !important;
      border-radius: 999px !important;
      background: linear-gradient(
        to right,
        #fff 0%,
        #fff var(--ignow-progress, 0%),
        rgba(255, 255, 255, 0.42) var(--ignow-progress, 0%),
        rgba(255, 255, 255, 0.42) 100%
      ) !important;
      background-clip: content-box !important;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.75) !important;
      cursor: pointer !important;
      pointer-events: auto !important;
      appearance: none !important;
      -webkit-appearance: none !important;
      accent-color: #fff !important;
    }

    .ignow-video-controls__progress:focus-visible {
      outline: 2px solid #f4f5f7 !important;
      outline-offset: 2px !important;
    }

    .ignow-video-controls__progress::-webkit-slider-runnable-track {
      height: 3px !important;
      border: 0 !important;
      border-radius: 999px !important;
      background: transparent !important;
    }

    .ignow-video-controls__progress::-webkit-slider-thumb {
      width: 10px !important;
      height: 10px !important;
      margin-top: -3.5px !important;
      border: 0 !important;
      border-radius: 50% !important;
      background: #fff !important;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.75) !important;
      appearance: none !important;
      -webkit-appearance: none !important;
    }

    .ignow-video-controls__progress::-moz-range-track {
      height: 3px !important;
      border: 0 !important;
      border-radius: 999px !important;
      background: rgba(255, 255, 255, 0.42) !important;
    }

    .ignow-video-controls__progress::-moz-range-progress {
      height: 3px !important;
      border-radius: 999px !important;
      background: #fff !important;
    }

    .ignow-video-controls__progress::-moz-range-thumb {
      width: 10px !important;
      height: 10px !important;
      border: 0 !important;
      border-radius: 50% !important;
      background: #fff !important;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.75) !important;
    }

    .ignow-image-host {
      position: relative !important;
    }

    .ignow-image-download-btn {
      position: absolute !important;
      right: 12px !important;
      bottom: 12px !important;
      z-index: 2147483642 !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      width: 32px !important;
      height: 32px !important;
      padding: 0 !important;
      margin: 0 !important;
      border: 1px solid rgba(255, 255, 255, 0.2) !important;
      border-radius: 999px !important;
      background: rgba(16, 18, 23, 0.88) !important;
      color: #f4f5f7 !important;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4) !important;
      cursor: pointer !important;
      pointer-events: auto !important;
      transition: background-color 140ms ease, border-color 140ms ease, transform 80ms ease !important;
    }

    .ignow-image-download-btn--lifted {
      bottom: 52px !important;
    }

    .ignow-image-download-btn:hover {
      background: rgba(24, 27, 34, 0.94) !important;
      border-color: rgba(255, 255, 255, 0.42) !important;
    }

    .ignow-image-download-btn:active {
      transform: scale(0.95) !important;
    }

    .ignow-image-download-btn:focus-visible {
      outline: 2px solid #f4f5f7 !important;
      outline-offset: 2px !important;
    }

    @media (prefers-reduced-motion: reduce) {
      .ignow-image-download-btn,
      .ignow-video-controls__volume-slider,
      .ignow-sidebar-refresh,
      .ignow-sidebar-back,
      .ignow-sidebar-forward,
      .ignow-sidebar-downloader,
      .ignow-sidebar-refresh__icon,
      .ignow-sidebar-back__icon,
      .ignow-sidebar-forward__icon,
      .ignow-sidebar-downloader__icon {
        transition: none !important;
      }
      .ignow-sidebar-refresh--spinning .ignow-sidebar-refresh__icon {
        animation: none !important;
      }
    }

    .ignow-toast {
      position: fixed;
      right: 18px;
      bottom: 18px;
      z-index: 2147483647;
      max-width: min(460px, calc(100vw - 36px));
      padding: 10px 14px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 8px;
      background: #141417;
      color: #f5f5f5;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4);
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
      font-variant-numeric: tabular-nums;
    }

    .ignow-note-clip-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 26px;
      margin: 0 6px 0 0;
      padding: 0 10px;
      border: 1px solid rgba(255, 255, 255, 0.2);
      border-radius: 999px;
      background: #232429;
      color: #f5f5f5;
      font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      flex: 0 0 auto;
    }

    .ignow-note-clip-btn:hover {
      background: #30323a;
      border-color: rgba(255, 255, 255, 0.34);
    }

    .ignow-note-clip-btn:focus-visible {
      outline: 2px solid #f4f5f7;
      outline-offset: 2px;
    }

    .ignow-note-clip-btn--floating {
      position: absolute;
      right: calc(100% + 6px);
      top: 50%;
      transform: translateY(-50%);
      margin: 0;
      white-space: nowrap;
      z-index: 2;
    }
    ${window.__ignowDisableBackdropBlur ? `
    .ignow-media-viewer,
    .ignow-note-clip-modal {
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      background: rgba(0, 0, 0, 0.9) !important;
    }` : ""}

    html.ignow-hide-image-dl .ignow-image-download-btn {
      display: none !important;
    }

    html[data-ignow-appearance="graphite"] body,
    html[data-ignow-appearance="graphite"] main,
    html[data-ignow-appearance="graphite"] [role="navigation"] {
      background-color: #16171a !important;
    }
    html[data-ignow-appearance="graphite"] .ignow-media-menu {
      --st-surface: #16171a;
      --st-bg: #111215;
      --st-surface-alt: #1b1d22;
      --st-border-strong: rgba(255, 255, 255, 0.16);
    }

    html[data-ignow-appearance="amoled"] body,
    html[data-ignow-appearance="amoled"] main,
    html[data-ignow-appearance="amoled"] [role="navigation"] {
      background-color: #000 !important;
    }
    html[data-ignow-appearance="amoled"] .ignow-media-menu {
      --st-surface: #050506;
      --st-bg: #000000;
      --st-surface-alt: #0a0a0c;
      --st-border-strong: rgba(255, 255, 255, 0.20);
    }

    .ignow-sidebar-following {
      display: flex;
      align-items: center;
      gap: 16px;
      width: 100%;
      min-height: 44px;
      margin: 2px 0;
      padding: 10px 12px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: inherit;
      font: 400 15px/20px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
      text-align: left;
      cursor: pointer;
      transition: background-color 140ms cubic-bezier(0.23, 1, 0.32, 1);
    }
    .ignow-sidebar-following:hover {
      background: rgba(128, 128, 128, 0.14);
    }
    .ignow-sidebar-following:focus-visible {
      outline: 2px solid #4a90ff;
      outline-offset: -2px;
    }
    .ignow-sidebar-following__icon {
      width: 24px;
      height: 24px;
      flex: 0 0 24px;
    }
    .ignow-sidebar-following--compact {
      justify-content: center;
      gap: 0;
      padding: 10px 0;
    }
    .ignow-sidebar-following--compact .ignow-sidebar-following__label {
      display: none;
    }

    html.ignow-borderless .ignow-media-viewer {
      padding-top: 44px;
    }

    #ignow-titlebar-overlay,
    #ignow-titlebar-overlay * {
      box-sizing: border-box;
    }
    #ignow-titlebar-overlay {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: 32px;
      z-index: 2147483647;
      display: flex;
      align-items: stretch;
      justify-content: flex-end;
      pointer-events: none;
      font: 12px/1 "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif;
    }
    #ignow-titlebar-overlay .ignow-titlebar-drag {
      flex: 1 1 auto;
      height: 12px;
      pointer-events: auto;
      -webkit-app-region: drag;
      cursor: default;
    }
    #ignow-titlebar-overlay .ignow-titlebar-controls {
      display: inline-flex;
      align-items: stretch;
      height: 32px;
      pointer-events: auto;
      -webkit-app-region: no-drag;
      background: rgba(20, 20, 24, 0.88);
      ${window.__ignowDisableBackdropBlur ? "" : "backdrop-filter: blur(8px);"}
      border-bottom-left-radius: 10px;
      border-left: 1px solid rgba(255, 255, 255, 0.14);
      border-bottom: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
      overflow: hidden;
    }
    #ignow-titlebar-overlay[data-theme="light"] .ignow-titlebar-controls {
      background: rgba(248, 249, 251, 0.92);
      border-color: rgba(0, 0, 0, 0.14);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
      color: #141417;
    }
    #ignow-titlebar-overlay .ignow-titlebar-btn {
      width: 44px;
      height: 32px;
      padding: 0;
      border: 0;
      background: transparent;
      color: #f5f5f5;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background-color 120ms cubic-bezier(0.23, 1, 0.32, 1);
    }
    #ignow-titlebar-overlay .ignow-titlebar-btn svg {
      width: 12px;
      height: 12px;
      display: block;
      pointer-events: none;
    }
    #ignow-titlebar-overlay[data-theme="light"] .ignow-titlebar-btn {
      color: #141417;
    }
    #ignow-titlebar-overlay .ignow-titlebar-btn:hover {
      background: rgba(255, 255, 255, 0.14);
    }
    #ignow-titlebar-overlay .ignow-titlebar-btn:active {
      background: rgba(255, 255, 255, 0.22);
    }
    #ignow-titlebar-overlay[data-theme="light"] .ignow-titlebar-btn:hover {
      background: rgba(0, 0, 0, 0.08);
    }
    #ignow-titlebar-overlay[data-theme="light"] .ignow-titlebar-btn:active {
      background: rgba(0, 0, 0, 0.16);
    }
    #ignow-titlebar-overlay .ignow-titlebar-btn--close:hover {
      background: #e11d48;
      color: #fff;
    }
    #ignow-titlebar-overlay .ignow-titlebar-btn--close:active {
      background: #be123c;
      color: #fff;
    }
    #ignow-titlebar-overlay .ignow-titlebar-btn:focus-visible {
      outline: 2px solid #4a90ff;
      outline-offset: -2px;
    }
    @media (prefers-reduced-motion: reduce) {
      .ignow-sidebar-following,
      .ignow-titlebar-btn {
        transition: none !important;
      }
    }
  `;

  let noteClipStyleEl = null;
  function ensureNoteClipStyle() {
    if (noteClipStyleEl?.isConnected) return noteClipStyleEl;
    const existing = document.getElementById("ignow-note-clip-style");
    if (existing) {
      noteClipStyleEl = existing;
      return existing;
    }
    const el = document.createElement("style");
    el.id = "ignow-note-clip-style";
    el.textContent = `
    .ignow-note-clip-modal {
      position: fixed;
      inset: 0;
      z-index: 2147483646;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      background: rgba(6, 7, 10, 0.8);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      color: #f5f5f5;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }

    .ignow-note-clip-modal * {
      box-sizing: border-box;
    }

    .ignow-note-clip-card {
      width: 440px;
      max-width: 100%;
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 18px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 18px;
      background: #121214;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.78);
      font-variant-numeric: tabular-nums;
    }

    .ignow-note-clip-header {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .ignow-note-clip-cover {
      width: 48px;
      height: 48px;
      border-radius: 10px;
      object-fit: cover;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: #1f2026;
      flex: 0 0 auto;
    }

    .ignow-note-clip-meta {
      min-width: 0;
      flex: 1 1 auto;
    }

    .ignow-note-clip-title-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .ignow-note-clip-title {
      margin: 0;
      font-size: 15px;
      font-weight: 700;
      color: #f5f5f5;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .ignow-note-clip-explicit {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 16px;
      height: 16px;
      border-radius: 3px;
      background: rgba(255, 255, 255, 0.18);
      color: #f5f5f5;
      font-size: 10px;
      font-weight: 700;
      flex: 0 0 auto;
    }

    .ignow-note-clip-artist {
      margin-top: 2px;
      font-size: 12.5px;
      color: #a1a1aa;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .ignow-note-clip-close {
      width: 30px;
      height: 30px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 999px;
      background: #1d1e23;
      color: #e4e4e7;
      font-size: 16px;
      cursor: pointer;
      flex: 0 0 auto;
    }

    .ignow-note-clip-controls {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .ignow-note-clip-play {
      width: 34px;
      height: 34px;
      border: 0;
      border-radius: 999px;
      background: #f5f5f5;
      color: #121214;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
    }

    .ignow-note-clip-progress {
      position: relative;
      flex: 1 1 auto;
      height: 4px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.16);
      overflow: hidden;
    }

    .ignow-note-clip-progress-fill {
      height: 100%;
      width: 100%;
      transform-origin: left center;
      transform: scaleX(0);
      border-radius: 999px;
      background: linear-gradient(90deg, #f97316, #ec4899);
    }

    .ignow-note-clip-dur-badge {
      min-width: 34px;
      height: 26px;
      padding: 0 8px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.25);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      font-weight: 700;
      color: #f5f5f5;
    }

    .ignow-note-clip-waveform {
      position: relative;
      height: 68px;
      padding: 8px 10px;
      border-radius: 12px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: #1a1b20;
      display: flex;
      align-items: center;
      cursor: ew-resize;
      touch-action: none;
      user-select: none;
      overflow: hidden;
    }

    .ignow-note-clip-window {
      position: absolute;
      left: 0;
      width: 100%;
      top: 4px;
      bottom: 4px;
      transform-origin: left center;
      border-radius: 10px;
      background: linear-gradient(90deg, #facc15 0%, #f97316 34%, #ec4899 68%, #a855f7 100%);
      pointer-events: none;
    }

    .ignow-note-clip-bars {
      position: relative;
      z-index: 1;
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      gap: 2px;
      pointer-events: none;
    }

    .ignow-note-clip-bar {
      flex: 1 1 0;
      min-width: 2px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.22);
    }

    .ignow-note-clip-bar[data-active="1"] {
      background: rgba(255, 255, 255, 0.56);
    }

    .ignow-note-clip-bar[data-played="1"] {
      background: #ffffff;
    }

    .ignow-note-clip-times,
    .ignow-note-clip-dur-row,
    .ignow-note-clip-chips,
    .ignow-note-clip-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
      color: #a1a1aa;
    }

    .ignow-note-clip-chips {
      justify-content: flex-start;
    }

    .ignow-note-clip-pill {
      height: 26px;
      padding: 0 10px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 999px;
      background: #1d1e23;
      color: #e4e4e7;
      font: 600 12px/1 inherit;
      cursor: pointer;
    }

    .ignow-note-clip-pill[aria-pressed="true"] {
      background: #f5f5f5;
      border-color: #f5f5f5;
      color: #121214;
    }

    .ignow-note-clip-range {
      flex: 1 1 110px;
      accent-color: #ec4899;
      cursor: pointer;
    }

    .ignow-note-clip-footer {
      justify-content: flex-end;
      padding-top: 6px;
      border-top: 1px solid rgba(255, 255, 255, 0.09);
    }

    .ignow-note-clip-apply {
      height: 32px;
      padding: 0 14px;
      border: 0;
      border-radius: 999px;
      background: #f5f5f5;
      color: #121214;
      font: 700 12.5px/1 inherit;
      cursor: pointer;
    }

    .ignow-note-clip-close:focus-visible,
    .ignow-note-clip-play:focus-visible,
    .ignow-note-clip-waveform:focus-visible,
    .ignow-note-clip-pill:focus-visible,
    .ignow-note-clip-range:focus-visible,
    .ignow-note-clip-apply:focus-visible {
      outline: 2px solid #3b82f6;
      outline-offset: 2px;
    }
    ${window.__ignowDisableBackdropBlur ? `
    .ignow-note-clip-modal {
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      background: rgba(0, 0, 0, 0.9) !important;
    }` : ""}
    `;
    (document.head || document.documentElement)?.appendChild(el);
    noteClipStyleEl = el;
    return el;
  }

  let settingsStyleEl = null;
  function ensureSettingsStyle() {
    if (settingsStyleEl?.isConnected) return settingsStyleEl;
    const existing = document.getElementById("ignow-settings-style");
    if (existing) {
      settingsStyleEl = existing;
      return existing;
    }
    const el = document.createElement("style");
    el.id = "ignow-settings-style";
    el.textContent = `
    html[data-ignow-appearance="graphite"] .ignow-settings-modal {
      --st-surface: #16171a;
      --st-bg: #111215;
      --st-surface-alt: #1b1d22;
      --st-border-strong: rgba(255, 255, 255, 0.16);
    }
    html[data-ignow-appearance="amoled"] .ignow-settings-modal {
      --st-surface: #050506;
      --st-bg: #000000;
      --st-surface-alt: #0a0a0c;
      --st-border-strong: rgba(255, 255, 255, 0.20);
    }
    ${window.__ignowDisableBackdropBlur ? `
    .ignow-settings-modal {
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      background: rgba(0, 0, 0, 0.9) !important;
    }` : ""}

    /* Hallmark · shape: modal · theme: sunset-studio (custom) · v2.5.7 */
    /* critique: 2-pane 680x332 Settings dialog (180px rail + aligned 52px cross-pane header hairline, Sunset top key light, 16-seg LED meter, SVG theme check badges) */
    .ignow-settings-modal,
    .ignow-settings-modal * {
      box-sizing: border-box;
    }
    .ignow-settings-modal ::selection {
      background: var(--st-sel);
      color: var(--st-ink);
    }
    .ignow-settings-modal {
      color-scheme: dark;
      --st-bg: #09070b;
      --st-surface: #0e0b12;
      --st-surface-alt: #130f18;
      --st-rail-bg: rgba(9, 7, 11, 0.24);
      --st-well: #1a1522;
      --st-well-alt: #231d2e;
      --st-well-hover: #2d253b;
      --st-border: rgba(255, 244, 248, 0.085);
      --st-border-strong: rgba(255, 244, 248, 0.16);
      --st-border-control: rgba(255, 244, 248, 0.40);
      --st-border-hover: rgba(255, 244, 248, 0.50);
      --st-toggle-border: rgba(255, 244, 248, 0.42);
      --st-toggle-border-hover: rgba(255, 244, 248, 0.58);
      --st-scrim: rgba(7, 5, 9, 0.84);
      --st-scrim-solid: rgba(7, 5, 9, 0.94);
      --st-bloom-amber: rgba(245, 166, 35, 0.11);
      --st-bloom-rose: rgba(244, 63, 126, 0.075);
      --st-inset-bevel: rgba(255, 244, 248, 0.14);
      --st-shadow-panel: 0 32px 80px rgba(0, 0, 0, 0.84);
      --st-shadow-btn: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 1px 3px rgba(0, 0, 0, 0.48);
      --st-shadow-thumb: 0 1px 2px rgba(0, 0, 0, 0.45);
      --st-shadow-check: 0 2px 6px rgba(0, 0, 0, 0.52);
      --st-led-off: rgba(255, 244, 248, 0.11);
      --st-led-border: rgba(255, 244, 248, 0.07);
      --st-led-sheen: inset 0 1px 0 rgba(255, 255, 255, 0.22);
      --st-swatch-match-bg: #0e0b12;
      --st-swatch-match-nav: #1c1625;
      --st-swatch-match-main: linear-gradient(135deg, rgba(245, 166, 35, 0.34), rgba(249, 115, 22, 0.28), rgba(244, 63, 126, 0.38));
      --st-swatch-graphite-bg: #16171a;
      --st-swatch-graphite-nav: #111215;
      --st-swatch-graphite-main: #2b2e35;
      --st-swatch-amoled-bg: #000000;
      --st-swatch-amoled-nav: #070709;
      --st-swatch-amoled-main: #0f0f13;
      --st-ink: #faf5f7;
      --st-ink-contrast: #fff6f9;
      --st-muted: #c2b6c9;
      --st-dim: #9d90a6;
      --st-amber: #f5a623;
      --st-accent: #c91f5c;
      --st-accent-hover: #b51b53;
      --st-accent-grad: linear-gradient(135deg, #c91f5c 0%, #a8184e 100%);
      --st-accent-grad-hover: linear-gradient(135deg, #b51b53 0%, #961444 100%);
      --st-accent-soft: rgba(244, 63, 126, 0.14);
      --st-accent-border: rgba(244, 63, 126, 0.42);
      --st-accent-text: #ff7aa8;
      --st-focus: #f5a623;
      --st-ok: #34d399;
      --st-warn: #fbbf24;
      --st-err: #fb7185;
      --st-disabled-bg: #15111b;
      --st-disabled-line: rgba(255, 244, 248, 0.10);
      --st-disabled-ink: #8a7e94;
      --st-sel: rgba(244, 63, 126, 0.28);
      --st-scroll: rgba(194, 182, 201, 0.30);
      --st-scroll-hover: rgba(244, 63, 126, 0.48);
      --st-sans: "Segoe UI Variable Text", "Segoe UI", "SF Pro Text", -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
      --st-mono: ui-monospace, "Cascadia Mono", SFMono-Regular, Menlo, Consolas, monospace;
      --st-ease: cubic-bezier(0.23, 1, 0.32, 1);
      position: fixed;
      inset: 0;
      z-index: 2147483646;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      text-align: left;
      background: ${window.__ignowDisableBackdropBlur ? "var(--st-scrim-solid)" : "var(--st-scrim)"};
      ${window.__ignowDisableBackdropBlur ? "" : "backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);"}
      font: 13px/1.5 var(--st-sans);
      opacity: 0;
      transition: opacity 180ms var(--st-ease);
      -webkit-font-smoothing: antialiased;
    }
    .ignow-settings-modal[data-open="1"] {
      opacity: 1;
    }
    .ignow-settings-panel {
      position: relative;
      width: min(680px, 95vw);
      height: min(332px, 86dvh);
      display: grid;
      grid-template-columns: 180px minmax(0, 1fr);
      overflow: hidden;
      border-radius: 16px;
      border: 1px solid var(--st-border-strong);
      background:
        radial-gradient(ellipse 76% 126px at 50% 0%, var(--st-bloom-amber), var(--st-bloom-rose) 48%, transparent 78%),
        var(--st-surface);
      color: var(--st-ink);
      box-shadow: inset 0 1px 0 var(--st-inset-bevel), var(--st-shadow-panel);
      transform: translateY(8px) scale(0.97);
      transition: transform 200ms var(--st-ease);
      outline: none;
    }
    .ignow-settings-modal[data-open="1"] .ignow-settings-panel {
      transform: translateY(0) scale(1);
    }
    .ignow-settings-rail {
      background: var(--st-rail-bg);
      border-right: 1px solid var(--st-border);
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0;
      min-height: 0;
    }
    .ignow-settings-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      height: 52px;
      padding: 0 16px;
      border-bottom: 1px solid var(--st-border);
      min-width: 0;
      flex-shrink: 0;
    }
    .ignow-settings-mark {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: var(--st-accent-soft);
      border: 1px solid var(--st-accent-border);
      color: var(--st-accent-text);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .ignow-settings-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.015em;
      line-height: 1.2;
      color: var(--st-ink);
    }
    .ignow-settings-subtitle {
      margin: 2px 0 0;
      font-size: 12px;
      color: var(--st-dim);
      line-height: 1.2;
    }
    .ignow-settings-nav {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 12px 12px 0;
      flex: 1 1 auto;
      min-height: 0;
    }
    .ignow-settings-tab {
      height: 34px;
      width: 100%;
      padding: 0 10px;
      border: 1px solid transparent;
      border-radius: 8px;
      background: transparent;
      color: var(--st-muted);
      font: 500 12.5px/1 var(--st-sans);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 9px;
      text-align: left;
      transition: background-color 140ms var(--st-ease), border-color 140ms var(--st-ease), color 140ms var(--st-ease), transform 120ms var(--st-ease);
    }
    .ignow-settings-tab svg {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
    }
    .ignow-settings-tab:active {
      transform: scale(0.97);
    }
    .ignow-settings-tab[aria-selected="true"] {
      background: var(--st-accent-soft);
      border-color: var(--st-accent-border);
      color: var(--st-accent-text);
      font-weight: 600;
    }
    .ignow-settings-foot {
      padding: 10px 16px 14px;
      border-top: 1px solid var(--st-border);
      background: transparent;
      flex-shrink: 0;
    }
    .ignow-settings-note {
      margin: 0;
      font-size: 12px;
      line-height: 1.45;
      color: var(--st-dim);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ignow-settings-keys {
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .ignow-kbd-sep {
      color: var(--st-dim);
      font-size: 12px;
    }
    .ignow-settings-kbd {
      display: inline-flex;
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--st-border-strong);
      background: var(--st-well);
      color: var(--st-ink);
      font: 500 12px/1.2 var(--st-mono);
      font-variant-numeric: tabular-nums;
    }
    .ignow-settings-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      background: transparent;
    }
    .ignow-settings-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      height: 52px;
      padding: 0 20px;
      border-bottom: 1px solid var(--st-border);
      background: transparent;
      flex-shrink: 0;
    }
    .ignow-settings-pane-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--st-ink);
    }
    .ignow-settings-body {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 16px 20px 20px;
      scrollbar-width: thin;
      scrollbar-color: var(--st-scroll) transparent;
    }
    .ignow-settings-body::-webkit-scrollbar {
      width: 6px;
      height: 6px;
    }
    .ignow-settings-body::-webkit-scrollbar-track {
      background: transparent;
    }
    .ignow-settings-body::-webkit-scrollbar-button {
      display: none;
      width: 0;
      height: 0;
    }
    .ignow-settings-body::-webkit-scrollbar-thumb {
      background: var(--st-scroll);
      border-radius: 999px;
    }
    .ignow-settings-body::-webkit-scrollbar-thumb:hover {
      background: var(--st-scroll-hover);
    }
    .ignow-settings-close {
      width: 32px;
      height: 32px;
      padding: 0;
      border: 1px solid var(--st-border-control);
      border-radius: 8px;
      background: transparent;
      color: var(--st-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 140ms var(--st-ease), border-color 140ms var(--st-ease), color 140ms var(--st-ease), transform 120ms var(--st-ease);
    }
    .ignow-settings-close:active {
      transform: scale(0.97);
    }
    .ignow-settings-section {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .ignow-settings-section[hidden] {
      display: none;
    }
    .ignow-settings-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--st-border);
    }
    .ignow-settings-row:last-child,
    .ignow-settings-row--last,
    .ignow-settings-row--before-card {
      padding-bottom: 0;
      border-bottom: 0;
    }
    .ignow-settings-label {
      min-width: 0;
    }
    .ignow-settings-label strong {
      display: block;
      font-size: 13px;
      font-weight: 600;
      color: var(--st-ink);
      line-height: 1.35;
    }
    .ignow-settings-label span {
      display: block;
      font-size: 12px;
      color: var(--st-muted);
      line-height: 1.4;
      margin-top: 2px;
    }
    .ignow-settings-toggle {
      position: relative;
      width: 40px;
      height: 24px;
      flex: 0 0 40px;
      margin: 0;
      appearance: none;
      border: 1px solid var(--st-toggle-border);
      border-radius: 9999px;
      background: var(--st-well-alt);
      cursor: pointer;
      transition: background-color 160ms var(--st-ease), border-color 160ms var(--st-ease);
    }
    .ignow-settings-toggle::after {
      content: "";
      position: absolute;
      top: 2px;
      left: 2px;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: var(--st-ink);
      box-shadow: var(--st-shadow-thumb);
      transition: transform 160ms var(--st-ease);
    }
    .ignow-settings-toggle:active:not(:disabled)::after {
      transform: scale(0.92);
    }
    .ignow-settings-toggle:checked {
      background: var(--st-accent);
      border-color: var(--st-accent);
    }
    .ignow-settings-toggle:checked::after {
      transform: translateX(16px);
      background: var(--st-ink-contrast);
    }
    .ignow-settings-toggle:checked:active:not(:disabled)::after {
      transform: translateX(16px) scale(0.92);
    }
    .ignow-settings-toggle:disabled {
      background: var(--st-disabled-bg);
      border-color: var(--st-disabled-line);
      cursor: not-allowed;
    }
    .ignow-settings-toggle:disabled::after {
      background: var(--st-disabled-ink);
    }
    .ignow-theme-cards {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
      margin-top: 12px;
    }
    .ignow-theme-card {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 8px;
      padding: 8px;
      border-radius: 8px;
      border: 1px solid var(--st-border-control);
      background: var(--st-bg);
      color: var(--st-muted);
      font: 500 12px/1.2 var(--st-sans);
      cursor: pointer;
      text-align: left;
      transition: border-color 140ms var(--st-ease), background-color 140ms var(--st-ease), color 140ms var(--st-ease), transform 120ms var(--st-ease);
    }
    .ignow-theme-card:active {
      transform: scale(0.97);
    }
    .ignow-theme-card[aria-pressed="true"] {
      border-color: var(--st-accent);
      background: var(--st-accent-soft);
      color: var(--st-ink);
      font-weight: 600;
    }
    .ignow-theme-check {
      position: absolute;
      right: 12px;
      top: 12px;
      width: 18px;
      height: 18px;
      border-radius: 9999px;
      background: var(--st-accent);
      color: var(--st-ink-contrast);
      display: none;
      align-items: center;
      justify-content: center;
      box-shadow: var(--st-shadow-check);
    }
    .ignow-theme-card[aria-pressed="true"] .ignow-theme-check {
      display: inline-flex;
    }
    .ignow-theme-card:focus-visible {
      outline: 2px solid var(--st-focus);
      outline-offset: 2px;
    }
    .ignow-theme-preview {
      position: relative;
      width: 100%;
      height: 44px;
      border-radius: 6px;
      border: 1px solid var(--st-border-strong);
      overflow: hidden;
    }
    .ignow-theme-preview::before {
      content: "";
      position: absolute;
      left: 7px;
      top: 7px;
      width: 26%;
      height: 28px;
      border-radius: 4px;
    }
    .ignow-theme-preview::after {
      content: "";
      position: absolute;
      left: 40%;
      right: 7px;
      top: 7px;
      height: 28px;
      border-radius: 4px;
    }
    .ignow-theme-preview--match {
      background: var(--st-swatch-match-bg);
    }
    .ignow-theme-preview--match::before {
      background: var(--st-swatch-match-nav);
    }
    .ignow-theme-preview--match::after {
      background: var(--st-swatch-match-main);
    }
    .ignow-theme-preview--graphite {
      background: var(--st-swatch-graphite-bg);
    }
    .ignow-theme-preview--graphite::before {
      background: var(--st-swatch-graphite-nav);
    }
    .ignow-theme-preview--graphite::after {
      background: var(--st-swatch-graphite-main);
    }
    .ignow-theme-preview--amoled {
      background: var(--st-swatch-amoled-bg);
    }
    .ignow-theme-preview--amoled::before {
      background: var(--st-swatch-amoled-nav);
      box-shadow: inset 0 0 0 1px var(--st-border-strong);
    }
    .ignow-theme-preview--amoled::after {
      background: var(--st-swatch-amoled-main);
      box-shadow: inset 0 0 0 1px var(--st-border-strong);
    }
    .ignow-theme-hint {
      margin: 14px 0 0;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--st-border);
      background: var(--st-bg);
      font-size: 12px;
      line-height: 1.45;
      color: var(--st-muted);
    }
    .ignow-sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }
    .ignow-settings-select-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
    }
    .ignow-settings-select-chevron {
      position: absolute;
      right: 9px;
      width: 13px;
      height: 13px;
      color: var(--st-muted);
      pointer-events: none;
    }
    .ignow-settings-select {
      height: 32px;
      padding: 0 28px 0 11px;
      appearance: none;
      border-radius: 8px;
      border: 1px solid var(--st-border-control);
      background: var(--st-well);
      color: var(--st-ink);
      font: 500 12.5px/1 var(--st-sans);
      cursor: pointer;
      transition: border-color 140ms var(--st-ease), background-color 140ms var(--st-ease);
    }
    .ignow-settings-select option {
      background: var(--st-well);
      color: var(--st-ink);
    }
    .ignow-settings-btn {
      height: 32px;
      padding: 0 13px;
      border: 1px solid var(--st-border-control);
      border-radius: 8px;
      background: var(--st-well);
      color: var(--st-ink);
      font: 600 12px/1 var(--st-sans);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
      transition: background-color 140ms var(--st-ease), border-color 140ms var(--st-ease), transform 120ms var(--st-ease);
    }
    .ignow-settings-btn:active:not(:disabled) {
      transform: scale(0.97);
    }
    .ignow-settings-btn:disabled,
    .ignow-settings-select:disabled {
      background: var(--st-disabled-bg);
      border-color: var(--st-disabled-line);
      color: var(--st-disabled-ink);
      cursor: not-allowed;
    }
    .ignow-settings-btn--primary {
      border-color: var(--st-accent);
      background: var(--st-accent-grad);
      color: var(--st-ink-contrast);
      box-shadow: var(--st-shadow-btn);
    }
    @media (hover: hover) and (pointer: fine) {
      .ignow-settings-tab:hover:not([aria-selected="true"]) {
        background: var(--st-well);
        color: var(--st-ink);
      }
      .ignow-settings-close:hover {
        background: var(--st-well);
        border-color: var(--st-border-control);
        color: var(--st-ink);
      }
      .ignow-settings-toggle:hover:not(:disabled) {
        border-color: var(--st-toggle-border-hover);
      }
      .ignow-settings-select:hover:not(:disabled) {
        border-color: var(--st-border-hover);
        background: var(--st-well-hover);
      }
      .ignow-theme-card:hover:not([aria-pressed="true"]) {
        border-color: var(--st-border-hover);
        color: var(--st-ink);
      }
      .ignow-settings-btn:hover:not(:disabled) {
        background: var(--st-well-hover);
        border-color: var(--st-border-hover);
      }
      .ignow-settings-btn--primary:hover:not(:disabled) {
        background: var(--st-accent-grad-hover);
        border-color: var(--st-accent-hover);
      }
    }
    .ignow-settings-tab:focus-visible,
    .ignow-settings-close:focus-visible,
    .ignow-settings-toggle:focus-visible,
    .ignow-settings-select:focus-visible,
    .ignow-settings-btn:focus-visible {
      outline: 2px solid var(--st-focus);
      outline-offset: 2px;
    }
    .ignow-settings-update-box {
      padding: 12px 13px;
      border-radius: 10px;
      border: 1px solid var(--st-border-strong);
      background: var(--st-bg);
      font-size: 12px;
      line-height: 1.45;
      color: var(--st-ink);
    }
    .ignow-settings-update-box[hidden] {
      display: none;
    }
    .ignow-settings-update-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 9px;
    }
    .ignow-audio-status {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px;
      border-radius: 10px;
      border: 1px solid var(--st-border);
      background: var(--st-bg);
      font-size: 12px;
      color: var(--st-ink);
      font-variant-numeric: tabular-nums;
    }
    .ignow-audio-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .ignow-audio-title-group {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      color: var(--st-muted);
      font-weight: 600;
    }
    .ignow-audio-status svg {
      width: 14px;
      height: 14px;
      color: var(--st-amber);
      flex-shrink: 0;
    }
    .ignow-audio-status__label {
      flex: 0 0 144px;
      text-align: right;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-weight: 600;
      color: var(--st-ink);
      font-variant-numeric: tabular-nums;
    }
    .ignow-audio-meter {
      display: grid;
      grid-template-columns: repeat(16, minmax(0, 1fr));
      gap: 3px;
      width: 100%;
      height: 10px;
    }
    .ignow-audio-seg {
      border-radius: 3px;
      background: var(--st-led-off);
      border: 1px solid var(--st-led-border);
      transition: background-color 100ms linear, border-color 100ms linear;
    }
    .ignow-audio-seg[data-on="ok"] {
      background: var(--st-ok);
      box-shadow: var(--st-led-sheen);
    }
    .ignow-audio-seg[data-on="warn"] {
      background: var(--st-warn);
      box-shadow: var(--st-led-sheen);
    }
    .ignow-audio-seg[data-on="err"] {
      background: var(--st-err);
      box-shadow: var(--st-led-sheen);
    }
    @media (max-width: 600px) {
      .ignow-settings-panel {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: auto minmax(0, 1fr);
        height: min(560px, 88dvh);
      }
      .ignow-settings-rail {
        border-right: 0;
        border-bottom: 1px solid var(--st-border);
        padding: 12px;
        gap: 8px;
      }
      .ignow-settings-brand {
        height: auto;
        padding: 0 0 8px;
        border-bottom: 0;
      }
      .ignow-settings-nav {
        flex-direction: row;
        overflow-x: auto;
        padding: 0;
        gap: 4px;
        scrollbar-width: thin;
        scrollbar-color: var(--st-scroll) transparent;
      }
      .ignow-settings-nav::-webkit-scrollbar {
        height: 4px;
      }
      .ignow-settings-nav::-webkit-scrollbar-thumb {
        background: var(--st-scroll);
        border-radius: 999px;
      }
      .ignow-settings-tab {
        width: auto;
        flex-shrink: 0;
        padding: 0 10px;
      }
      .ignow-settings-foot {
        display: none;
      }
      .ignow-theme-cards {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .ignow-settings-modal,
      .ignow-settings-panel,
      .ignow-settings-tab,
      .ignow-settings-close,
      .ignow-settings-toggle,
      .ignow-settings-toggle::after,
      .ignow-settings-select,
      .ignow-settings-btn,
      .ignow-theme-card,
      .ignow-audio-seg {
        transition: none !important;
      }
    }
  `;
    (document.head || document.documentElement)?.appendChild(el);
    settingsStyleEl = el;
    return el;
  }

  function appendStyle() {
    if (document.documentElement) document.documentElement.appendChild(style);
    else document.addEventListener("DOMContentLoaded", appendStyle, { once: true });
  }

  appendStyle();

  function elementFromTarget(target) {
    if (target instanceof Element) return target;
    return target?.parentElement instanceof Element ? target.parentElement : null;
  }

  // Mute changes made by IG-Now itself must not be "corrected" by our own
  // volumechange guard. This flag only covers listeners that run during the
  // assignment: browsers queue `volumechange` as a task, so it usually arrives
  // after the flag is reset. The guard must therefore also check
  // `shouldKeepVideoMuted` before it unmutes anything.
  function setVideoMuted(video, muted) {
    state.volumeGuardSuppressed = true;
    try {
      video.muted = muted;
    } finally {
      state.volumeGuardSuppressed = false;
    }
  }

  // Trusted LEVEL change from IG-Now's volume slider. Writes only
  // `video.volume` — muted stays whatever it was (dragging to 0 equals
  // silence without touching the mute flag, mirroring Instagram's own
  // slider; the level icons keep meaning unmuted states).
  function setVideoVolume(video, volume) {
    state.volumeGuardSuppressed = true;
    try {
      video.volume = volume;
    } finally {
      state.volumeGuardSuppressed = false;
    }
  }

  // Once the user presses the volume button for the FIRST time — either
  // direction — this element's audio is user-owned and the guard defends it
  // against page-driven changes. (Marking only on unmute left mute-first
  // users unprotected: the page player un-muted their muted reel right
  // back — the reported "muted icon but sound keeps playing" bug.)
  function markAudioUserControlled(video) {
    video.dataset.ignowAudioUserActivated = "1";
  }

  function isAboutOverlayOpen() {
    const about = document.getElementById("__ignow_about");
    if (!about || !about.isConnected || about.hidden) return false;
    const cs = typeof getComputedStyle === "function" ? getComputedStyle(about) : null;
    return !cs || (cs.display !== "none" && cs.visibility !== "hidden");
  }

  function isModalOverlayBlocking(target) {
    return Boolean(
      state.viewer
      || state.settingsModal
      || state.openUrlModal
      || state.noteClipModal
      || isAboutOverlayOpen()
      || elementFromTarget(target)?.closest?.(".ignow-media-viewer, .ignow-note-clip-modal, .ignow-settings-modal, .ignow-open-url-modal, #__ignow_about, #ignow-titlebar-overlay")
    );
  }

  function isOverlayBlockingControls(target) {
    return Boolean(
      state.menu
      || isModalOverlayBlocking(target)
      || elementFromTarget(target)?.closest?.(".ignow-media-menu")
    );
  }

  function controlButtonFromTarget(target, x, y, getPointElements = null) {
    if (isOverlayBlockingControls(target)) return null;
    const selector = ".ignow-video-controls button, .ignow-image-download-btn";
    const direct = elementFromTarget(target)?.closest?.(selector) || null;
    if (direct && controlActions.has(direct)) return direct;
    // Same overlay-proofing as the seek line: find our button beneath a
    // covering page layer at the click point.
    if (typeof x === "number" && typeof y === "number") {
      const elements = getPointElements
        ? getPointElements()
        : (document.elementsFromPoint ? document.elementsFromPoint(x, y) : []);
      for (const element of elements) {
        const button = element?.closest?.(selector);
        if (button && controlActions.has(button)) return button;
      }
    }
    return null;
  }

  // Pointer events on the bar that we do not otherwise handle are isolated
  // at the window capture level so Instagram's gesture layers never see them.
  // NOTE: pointerdown/pointerup are deliberately NOT here — the activation
  // handlers below own them (a stopImmediatePropagation here would kill
  // every later window-capture listener, including the activation and seek
  // handlers — a real bug the regression harness caught).
  ["pointercancel", "mousedown", "mouseup"].forEach(type => {
    window.addEventListener(type, event => {
      const element = elementFromTarget(event.target);
      if (!element?.closest?.(".ignow-video-controls, .ignow-image-download-btn")) return;
      if (element.closest?.(".ignow-video-controls__progress")) return;
      if (element.closest?.(".ignow-video-controls__volume-slider")) return;
      event.stopImmediatePropagation();
    }, true);
  });

  // BUTTON ACTIVATION — window-capture pointer pair resolved by POINT, not
  // by event target (final v2.1.0 hardening; probed live on the binary).
  // The seek line always worked on real Instagram while every button died,
  // and the difference was resolution mode: the seek path scans the full
  // element stack at the pointer position, so gradient scrims / portal
  // overlays stacked ABOVE the bar never mattered — while the buttons gated
  // on `event.target` being inside the bar and re-resolved at the release
  // point. An overlay target (J4) or a real hand's 1–3px drift between
  // press and release (J3) silently dropped the press; pressing one button
  // and sliding to a neighbor even fired the WRONG one (J6). Buttons now
  // use the model that made the seek line bulletproof:
  //   pointerdown — isolate the press, remember the button resolved BY POINT
  //   pointerup   — fire the PRESSED button when the release stays on/next
  //                 to it (small slop for hand drift); a release over a
  //                 different button or a real drag-away cancels like a
  //                 native button; nothing leaks toward the page either way
  //   click       — the synthetic click of a handled press is swallowed
  //                 exactly once (it may target the bar, the gap, or a page
  //                 overlay above the bar — never Instagram). Keyboard
  //                 activation (Enter/Space — no pointer press) still runs.
  let pendingPointerPress = null; // { button, pointerId } while the finger is down
  let suppressedClick = null; // { at } arms ONE swallow for a handled press
  let pressOnOurBarId = null; // pointerId of a press that started on our bar

  // Release tolerance for hand drift. Safe to be generous: slop applies
  // ONLY when the release resolves to no button at all — a release over any
  // real button resolves to that button and must equal the pressed one, so
  // a wide slop can never fire the wrong control. 24px covers the bar's own
  // padding plus a few px past its edge (probed: a release 3px below the
  // bar is ~17px below the button).
  const PRESS_SLOP_PX = 24;
  // The UA generates a press's click synchronously in the input pipeline
  // (single-digit ms, even on janky pages — it is not subject to page JS).
  // 150ms is a safe upper bound for receiving it, and far below human
  // follow-up timing, so a stale swallow can never eat the user's NEXT
  // click (e.g. after a release outside the content area, which produces
  // no click at all — harness-verified failure mode).
  const CLICK_SWALLOW_WINDOW_MS = 150;

  function releaseWithinSlop(button, x, y) {
    const rect = button.getBoundingClientRect();
    return x >= rect.left - PRESS_SLOP_PX && x <= rect.right + PRESS_SLOP_PX
      && y >= rect.top - PRESS_SLOP_PX && y <= rect.bottom + PRESS_SLOP_PX;
  }

  function armClickSwallow() {
    suppressedClick = { at: Date.now() };
  }

  function runControlAction(button) {
    const action = controlActions.get(button);
    if (!action) return;
    try {
      Promise.resolve(action()).catch(error => {
        console.warn("IG-Now video control action failed:", error);
      });
    } catch (error) {
      console.warn("IG-Now video control action failed:", error);
    }
  }

  // Single merged capture-phase pointerdown listener: calls
  // document.elementsFromPoint at most ONCE per event across seek sliders,
  // control buttons, and video stage activation.
  window.addEventListener("pointerdown", event => {
    if (isOverlayBlockingControls(event.target)) return;
    let cachedPointElements = null;
    const getPointElements = () => {
      if (cachedPointElements === null) {
        cachedPointElements = (typeof event.clientX === "number"
          && typeof event.clientY === "number"
          && typeof document.elementsFromPoint === "function")
          ? (document.elementsFromPoint(event.clientX, event.clientY) || [])
          : [];
      }
      return cachedPointElements;
    };

    const targetEl = elementFromTarget(event.target);

    // 1. Seek line / volume slider delegation
    const seekInput = seekInputFromTarget(event.target, event.clientX, event.clientY, getPointElements);
    if (seekInput) {
      if (event.button !== 0 && event.pointerType === "mouse") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      try {
        seekInput.setPointerCapture?.(event.pointerId);
      } catch (error) {
        console.warn("IG-Now could not capture the pointer for seeking:", error);
      }
      activePointerSeeks.set(event.pointerId, seekInput);
      lastPointerSeekByPointerId.set(event.pointerId, { input: seekInput, clientX: event.clientX });
      seekViaDelegate(seekInput, event.clientX);
      return;
    }
    if (targetEl?.closest?.(".ignow-video-controls__progress, .ignow-video-controls__volume-slider")) return;

    // 2. Control bar / image download button activation
    const button = controlButtonFromTarget(event.target, event.clientX, event.clientY, getPointElements);
    const overOurBar = button || targetEl?.closest?.(".ignow-video-controls, .ignow-image-download-btn");
    if (overOurBar) {
      if (event.button !== 0 && event.pointerType === "mouse") return;
      event.stopImmediatePropagation();
      pressOnOurBarId = event.pointerId;
      pendingPointerPress = button ? { button, pointerId: event.pointerId } : null;
      return;
    }

    // 3. Native Instagram audio toggle or video stage activation
    if (markNativeAudioInteraction(event)) return;
    if (targetEl?.closest?.(".ignow-video-controls, button, [role='button'], a, input, textarea, [contenteditable='true']")) return;
    if (event.button !== 0) return;
    const media = mediaFromTarget(event.target) || mediaAtPoint(event.clientX, event.clientY, getPointElements);
    if (!(media instanceof HTMLVideoElement)) return;
    if (media.dataset.ignowNativeControls !== "1") installNativeVideoControls(media, true);
    state.activeVideo = media;
    if (isSearchCardVideo(media)) {
      state.videoAudioUnlocked = true;
      media.volume = 0.2;
      setVideoMuted(media, true);
    } else {
      activateVideoAudio(media);
    }
    pauseOtherVideos(media);
  }, true);

  window.addEventListener("pointerup", event => {
    const barPressId = pressOnOurBarId;
    pressOnOurBarId = null;
    const press = pendingPointerPress;
    pendingPointerPress = null;
    if (barPressId === null || event.pointerId !== barPressId) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    // No preventDefault (same user-activation reason as pointerdown).
    event.stopImmediatePropagation();
    const releaseButton = controlButtonFromTarget(event.target, event.clientX, event.clientY);
    // Fire the PRESSED button: release over it, or drifted only a hand's
    // width off it. A different button under the release, or a real
    // drag-away, cancels — like a native button.
    if (press) {
      const fired = releaseButton === press.button
        || (!releaseButton && releaseWithinSlop(press.button, event.clientX, event.clientY));
      if (fired) runControlAction(press.button);
    }
    // The synthetic click lands on whatever is under the RELEASE point —
    // the bar, a gap, or a page overlay above the bar. Arm the swallow so
    // a handled press can never leak into Instagram (e.g. a scrim click
    // toggling playback under our button).
    armClickSwallow();
  }, true);

  window.addEventListener("pointercancel", event => {
    if (pendingPointerPress && event.pointerId === pendingPointerPress.pointerId) {
      pendingPointerPress = null;
    }
    if (event.pointerId === pressOnOurBarId) pressOnOurBarId = null;
  }, true);
  window.addEventListener("blur", () => {
    pendingPointerPress = null; // alt-tab mid-press: abandon like native
    pressOnOurBarId = null;
    if (activePointerSeeks.size) {
      for (const input of activePointerSeeks.values()) {
        seekDelegates.get(input)?.release?.();
      }
      activePointerSeeks.clear();
      lastPointerSeekByPointerId.clear();
    }
  });

  // Clicks inside the control bar are still fully isolated so Instagram's
  // video-area click handler never toggles playback. If the click belongs to
  // a pointer press we already activated, it is swallowed ONCE (consumed) as
  // the browser's synthetic duplicate; keyboard-activated clicks (Enter/
  // Space) have no pointer press and always run.
  window.addEventListener("click", event => {
    // First: the synthetic click of a press we just handled may target the
    // bar, the gap, or a page overlay above the bar — swallow it once.
    // Time-boxed: the UA generates a press's click within milliseconds, so
    // a swallow older than the window is stale (e.g. the press released
    // OUTSIDE the content area, which produces no click at all) and must
    // never eat a later, unrelated user click. A late click still clears
    // the stale state.
    if (suppressedClick) {
      const stale = Date.now() - suppressedClick.at > CLICK_SWALLOW_WINDOW_MS;
      suppressedClick = null; // exactly one swallow per handled press
      if (!stale && !isOverlayBlockingControls(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }
    if (isOverlayBlockingControls(event.target)) return;
    if (!elementFromTarget(event.target)?.closest?.(".ignow-video-controls, .ignow-image-download-btn")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const button = controlButtonFromTarget(event.target, event.clientX, event.clientY);
    if (button) runControlAction(button); // keyboard clicks (Enter/Space) land here
  }, true);

  window.addEventListener("dblclick", event => {
    if (!elementFromTarget(event.target)?.closest?.(".ignow-video-controls, .ignow-image-download-btn")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  // ── Seek-line delegation (window capture phase) ─────────────────────────
  // ROOT CAUSE of the unclickable seek bar (v2.1.0): Instagram registers
  // capture-phase pointer handlers on document/window that call
  // stopPropagation(); capture runs BEFORE target-phase listeners, so any
  // listener attached to the seek line itself could be silently skipped.
  // Handling pointerdown/move/up/cancel HERE at the window capture level runs
  // ahead of every page handler and cannot be intercepted. The per-video
  // install registers its line in `seekDelegates`; these delegates resolve
  // the fraction from clientX and seek the owning video.
  const seekDelegates = new WeakMap();
  const activePointerSeeks = new Map();
  // Latest pointer position of an active seek drag — read inside the rAF
  // coalescer above (v2.1.0). Cleared with the drag in stopPointerSeek.
  const lastPointerSeekByPointerId = new Map();

  function seekInputFromTarget(target, x, y, getPointElements = null) {
    if (isOverlayBlockingControls(target)) return null;
    // Matches BOTH delegated inputs: the seek line and the volume level
    // slider share this window-capture pointer path (v2.1.0).
    const direct = elementFromTarget(target)?.closest?.(
      ".ignow-video-controls__progress, .ignow-video-controls__volume-slider"
    ) || null;
    if (direct && seekDelegates.has(direct)) return direct;
    // A page overlay (e.g. an Instagram gesture layer) may sit ABOVE the seek
    // line, making the event target the overlay instead of the line. Scan the
    // full element stack at the point to find our line beneath it. Runs only
    // on pointerdown (never per-move), so the cost is negligible.
    if (typeof x === "number" && typeof y === "number") {
      const elements = getPointElements
        ? getPointElements()
        : (document.elementsFromPoint ? document.elementsFromPoint(x, y) : []);
      for (const element of elements) {
        const input = element?.closest?.(
          ".ignow-video-controls__progress, .ignow-video-controls__volume-slider"
        );
        if (input && seekDelegates.has(input)) return input;
      }
    }
    return null;
  }

  function seekViaDelegate(input, clientX) {
    const delegate = seekDelegates.get(input);
    if (!delegate) return;
    const rect = input.getBoundingClientRect();
    if (!rect.width) return;
    delegate.activate();
    delegate.seek(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)));
  }

  // Coalesce drag seeking to ONE seek per animation frame: pointermove can
  // fire at 100+ Hz while the display repaints at ~60 Hz, so every in-between
  // move did a getBoundingClientRect + fastSeek/currentTime + full sync() that
  // was discarded before it could ever be painted — measurable layout and
  // paint pressure on mid-range machines during seek drags (v2.1.0 perf fix).
  // rAF runs identically in jsdom (`pretendToBeVisual`), so the harnesses lock
  // the semantics in.
  let seekFramePending = false;
  window.addEventListener("pointermove", event => {
    const input = activePointerSeeks.get(event.pointerId);
    if (!input) return;
    // Record the LATEST position first, then coalesce: the rAF callback must
    // always read the most recent move, never a stale one (the first draft
    // scheduled the frame but never refreshed the entry — drags would have
    // re-seeked to the press position forever).
    lastPointerSeekByPointerId.set(event.pointerId, { input, clientX: event.clientX });
    if (seekFramePending) return;
    seekFramePending = true;
    requestAnimationFrame(() => {
      seekFramePending = false;
      const seek = lastPointerSeekByPointerId.get(event.pointerId);
      if (!seek) return;
      seekViaDelegate(seek.input, seek.clientX);
    });
  }, true);

  const stopPointerSeek = event => {
    const input = activePointerSeeks.get(event.pointerId);
    if (!input) return;
    const pending = lastPointerSeekByPointerId.get(event.pointerId);
    activePointerSeeks.delete(event.pointerId);
    lastPointerSeekByPointerId.delete(event.pointerId);
    // Flush final scrub coordinate on fast pointerup arriving before next rAF.
    if (event.type === "pointerup") {
      const finalX = typeof event.clientX === "number" ? event.clientX : pending?.clientX;
      if (typeof finalX === "number") {
        seekViaDelegate(input, finalX);
      }
    }
    try {
      input.releasePointerCapture?.(event.pointerId);
    } catch (error) {
      console.warn("IG-Now could not release the seek pointer:", error);
    }
    // Optional per-delegate end hook (the volume slider collapses itself;
    // the seek delegate has none).
    seekDelegates.get(input)?.release?.();
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("pointerup", stopPointerSeek, true);
  window.addEventListener("pointercancel", stopPointerSeek, true);

  function isVisible(element) {
    if (!(element instanceof Element)) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden";
  }

  function isPostImage(image) {
    if (!(image instanceof HTMLImageElement)) return false;
    if (image.closest("header, nav, aside, .ignow-media-viewer, #__ignow_about")) return false;
    if (image.naturalWidth > 0 && (image.naturalWidth < 120 || image.naturalHeight < 120)) return false;
    const rect = image.getBoundingClientRect();
    const hasPostContext = Boolean(image.closest("article, [role=dialog]"));
    return (hasPostContext || (rect.width >= 260 && rect.height >= 260))
      && rect.width >= 120
      && rect.height >= 120;
  }

  function isPostVideo(video) {
    if (!(video instanceof HTMLVideoElement)) return false;
    if (video.closest("header, nav, aside, .ignow-media-viewer, #__ignow_about")) return false;
    const rect = video.getBoundingClientRect();
    const hasPostContext = Boolean(video.closest("article, [role=dialog]"));
    return (hasPostContext || (rect.width >= 260 && rect.height >= 260))
      && rect.width >= 120
      && rect.height >= 120;
  }

  function mediaFromTarget(target) {
    const element = elementFromTarget(target);
    const media = element?.closest?.("img, video");
    if (media instanceof HTMLImageElement && isPostImage(media)) return media;
    if (media instanceof HTMLVideoElement && isPostVideo(media)) return media;
    return null;
  }

  function mediaVisibleAreaInViewport(media) {
    const r = media.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return 0;
    const viewport = media.closest("[role='presentation'], [role='dialog'], article");
    const vr = viewport ? viewport.getBoundingClientRect() : null;
    const minX = vr && vr.width > 0 ? Math.max(0, vr.left) : 0;
    const maxX = vr && vr.width > 0 ? Math.min(window.innerWidth, vr.right) : window.innerWidth;
    const minY = vr && vr.height > 0 ? Math.max(0, vr.top) : 0;
    const maxY = vr && vr.height > 0 ? Math.min(window.innerHeight, vr.bottom) : window.innerHeight;
    const w = Math.max(0, Math.min(r.right, maxX) - Math.max(r.left, minX));
    const h = Math.max(0, Math.min(r.bottom, maxY) - Math.max(r.top, minY));
    return w * h;
  }

  function mediaAtPoint(x, y, getPointElements = null) {
    const elements = getPointElements
      ? getPointElements()
      : (document.elementsFromPoint?.(x, y) || []);
    for (const element of elements) {
      const media = mediaFromTarget(element);
      if (!media) continue;
      const cs = getComputedStyle(media);
      if (cs.opacity === "0" || cs.visibility === "hidden" || cs.display === "none") continue;
      return media;
    }

    const container = elements
      .find(element => element.closest?.("article, [role=dialog], [data-ignow-media-stage]"))
      ?.closest?.("article, [role=dialog], [data-ignow-media-stage]") || null;
    if (!container) return null;
    const matches = Array.from(container.querySelectorAll("img, video"))
      .filter(media => {
        if (!(media instanceof HTMLVideoElement ? isPostVideo(media) : isPostImage(media))) return false;
        const rect = media.getBoundingClientRect();
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return false;
        return getComputedStyle(media).opacity !== "0";
      })
      .map(media => ({
        media,
        score: mediaVisibleAreaInViewport(media) + (media instanceof HTMLVideoElement ? 500 : 0)
      }))
      .sort((a, b) => b.score - a.score);
    return matches[0]?.media || null;
  }

  function buttonAccessibleLabel(button) {
    if (!(button instanceof Element)) return "";
    return `${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""} ${button.querySelector("svg[aria-label]")?.getAttribute("aria-label") || ""} ${button.querySelector("svg title")?.textContent || ""}`
      .replace(/\s+/g, " ")
      .trim();
  }

  function isNativeAudioButton(button) {
    if (!(button instanceof Element)) return false;
    if (button.closest(".ignow-video-controls, .ignow-sidebar-refresh, .ignow-sidebar-back, .ignow-sidebar-forward, .ignow-sidebar-downloader, .ignow-sidebar-floating-nav, #__ignow_about")) return false;
    // The Reels "Pause reel" button covers the video and holds the mute button.
    if (button.querySelector("button, [role='button']")) return false;
    const label = buttonAccessibleLabel(button);
    if (!label) return false;
    if (/(download|caption|comment|like|share|repost|save|bookmark|close|dismiss|next|prev|back|more|settings)/i.test(label)) return false;
    if (!/(audio\s+is\s+(?:muted|playing)|\b(?:un)?mute\b|toggle\s+audio|\bsound\b)/i.test(label)) return false;
    return isVisible(button);
  }

  function readNativeButtonMuted(button) {
    const label = buttonAccessibleLabel(button);
    if (!label) return null;
    if (/audio\s+is\s+muted|unmute|\bmuted\b/i.test(label)) return true;
    if (/audio\s+is\s+playing|\bmute\b|sound\s+on/i.test(label)) return false;
    const svg = button.querySelector("svg");
    if (svg) {
      if (svg.querySelectorAll("line").length >= 1) return true;
      if (svg.querySelectorAll("path").length >= 2) return false;
    }
    return null;
  }

  const nativeMuteButtons = typeof WeakMap === "function" ? new WeakMap() : null;

  function findNativeMuteButton(video) {
    if (!(video instanceof HTMLVideoElement)) return null;
    const currentSrc = video.currentSrc || video.src || "";
    const cached = nativeMuteButtons?.get(video);
    if (cached && cached.btn.isConnected && cached.src === currentSrc && isNativeAudioButton(cached.btn)) {
      return cached.btn;
    }
    let vRect = null;
    let bestBtn = null;
    let bestDist = Infinity;
    let scope = video.parentElement;
    for (let depth = 0; scope && scope !== document.body && scope !== document.documentElement && depth < 7; depth += 1, scope = scope.parentElement) {
      const candidates = Array.from(scope.querySelectorAll("button, [role='button']")).filter(isNativeAudioButton);
      if (candidates.length) {
        if (candidates.length === 1) {
          bestBtn = candidates[0];
        } else {
          if (!vRect) vRect = video.getBoundingClientRect();
          for (const btn of candidates) {
            const r = btn.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const tx = vRect.width > 0 ? vRect.right : cx;
            const ty = vRect.height > 0 ? vRect.bottom : cy;
            const dist = Math.hypot(cx - tx, cy - ty);
            if (dist < bestDist) {
              bestDist = dist;
              bestBtn = btn;
            }
          }
        }
        if (bestBtn) {
          nativeMuteButtons?.set(video, { btn: bestBtn, src: currentSrc });
          return bestBtn;
        }
      }
      if (scope.matches("[data-ignow-media-stage], article, [role='dialog'], main")) break;
    }
    // Reels lay the button over the video from a container of its own.
    const over = video.getBoundingClientRect();
    if (over.width <= 0 || over.height <= 0) return null;
    bestBtn = Array.from(document.querySelectorAll("button, [role='button']")).find(btn => {
      if (!isNativeAudioButton(btn)) return false;
      const r = btn.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      return x >= over.left && x <= over.right && y >= over.top && y <= over.bottom;
    }) || null;
    if (bestBtn) nativeMuteButtons?.set(video, { btn: bestBtn, src: currentSrc });
    return bestBtn;
  }

  function isWindowForeground() {
    return !document.hidden && (typeof document.hasFocus !== "function" || document.hasFocus());
  }

  // Instagram localizes its mute button label, so a label match alone misses
  // every non-English UI. A small icon-only button on top of a video counts as a
  // candidate; it only matters if that same video's mute state then changes.
  function videoUnderIconButton(button) {
    if (button.matches("[class*='ignow-']") || button.closest(".ignow-video-controls, .ignow-media-viewer, .ignow-settings-modal, .ignow-open-url-modal, .ignow-note-clip-modal, #ignow-titlebar-overlay, #__ignow_about")) return null;
    if (button.textContent.trim() && !button.querySelector("svg")) return null;
    const r = button.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.width > 72 || r.height > 72) return null;
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    return Array.from(document.querySelectorAll("video")).find(v => {
      const vr = v.getBoundingClientRect();
      return !v.paused && x >= vr.left && x <= vr.right && y >= vr.top && y <= vr.bottom;
    }) || null;
  }

  function markNativeAudioInteraction(event) {
    if (state.autoNativeSyncActive) return false;
    const targetEl = elementFromTarget(event.target);
    const nativeAudioBtn = targetEl?.closest?.("button, [role='button']");
    if (!nativeAudioBtn) return false;
    if (!isNativeAudioButton(nativeAudioBtn)) {
      const video = videoUnderIconButton(nativeAudioBtn);
      if (video) video.dataset.ignowNativeToggleAt = String(Date.now());
      return Boolean(video);
    }
    const scope = nativeAudioBtn.closest("[data-ignow-media-stage], article, [role='dialog'], main") || document;
    const now = String(Date.now());
    scope.querySelectorAll("video").forEach(v => {
      v.dataset.ignowNativeToggleAt = now;
    });
    return true;
  }

  window.addEventListener("click", event => {
    markNativeAudioInteraction(event);
  }, true);

  function isStandaloneReelPage() {
    return /^\/(reel|reels)(\/|$)/i.test(window.location.pathname);
  }

  function isSearchPage() {
    return /^\/explore\/search(?:\/|$)/i.test(window.location.pathname);
  }

  function isStandaloneVideo(video) {
    return isStandaloneReelPage() || Boolean(video?.closest?.("[role=dialog]"));
  }

  function isSearchCardVideo(video) {
    return isSearchPage() && !isStandaloneVideo(video);
  }

  function defaultVolumeForVideo(video) {
    return isSearchCardVideo(video) ? 0.1 : 0.5;
  }

  // Speaker icon for an AUDIBLE state, by level — mirrors how Instagram's
  // own icon reacts to its native slider (muted is handled separately with
  // the crossed-out icon).
  function audibleIconForVolume(volume) {
    const level = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.5;
    if (level <= 0.005) return "muted";
    if (level < 0.34) return "low";
    if (level < 0.67) return "mid";
    return "high";
  }

  function volumeSvgMarkup(levelKind) {
    if (levelKind === "muted") {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>'
        + '<line x1="22" y1="9" x2="16" y2="15"/>'
        + '<line x1="16" y1="9" x2="22" y2="15"/></svg>';
    }
    if (levelKind === "low") {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>'
        + '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>'
      + '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>'
      + '<path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
  }

  function resetVideoStateOnSourceChange(video) {
    if (!(video instanceof HTMLVideoElement)) return;
    const currentUrl = video.currentSrc || video.src || "";
    if (!currentUrl) return;
    if (video.dataset.ignowSourceUrl && video.dataset.ignowSourceUrl !== currentUrl) {
      video.dataset.ignowMutedByIgnow = "";
      video.dataset.ignowAudioUserActivated = "";
      video.dataset.ignowAutoUnmuted = "";
      video.dataset.ignowAudioProfile = "";
    }
    video.dataset.ignowSourceUrl = currentUrl;
  }

  function applyDefaultVideoAudio(video) {
    if (!(video instanceof HTMLVideoElement)) return;
    resetVideoStateOnSourceChange(video);
    const profile = isSearchCardVideo(video) ? "search-card" : "full-view";
    const profileKey = `${profile}:${defaultVolumeForVideo(video)}`;
    if (video.dataset.ignowAudioProfile === profileKey) return;
    try {
      video.volume = defaultVolumeForVideo(video);
      // Never clobber audio the user explicitly took control of.
      if (state.settings?.muteAppAudio && !video.muted) {
        setVideoMuted(video, true);
      } else if (isSearchCardVideo(video) && video.dataset.ignowAudioUserActivated !== "1") {
        setVideoMuted(video, true);
      }
      video.dataset.ignowAudioProfile = profileKey;
    } catch (error) {
      console.warn("IG-Now could not apply the video audio default:", error);
    }
  }

  let lastReelScrollAt = 0;
  let pendingNativeMuteSyncTimer = null;
  let pendingNativeMuteSyncRaf = null;

  function markReelScrolling() {
    lastReelScrollAt = Date.now();
  }

  function cancelPendingNativeMuteSync() {
    if (pendingNativeMuteSyncTimer !== null) {
      window.clearTimeout(pendingNativeMuteSyncTimer);
      pendingNativeMuteSyncTimer = null;
    }
    if (pendingNativeMuteSyncRaf !== null && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(pendingNativeMuteSyncRaf);
      pendingNativeMuteSyncRaf = null;
    }
  }

  function syncNativeMuteButtonNow(video, desiredMuted) {
    const nativeBtn = findNativeMuteButton(video);
    if (!nativeBtn) return;
    const nativeMuted = readNativeButtonMuted(nativeBtn);
    if (nativeMuted !== null && nativeMuted !== desiredMuted) {
      video.dataset.ignowAutoNativeSyncAt = String(Date.now());
      state.autoNativeSyncActive = true;
      try {
        nativeBtn.click();
      } finally {
        state.autoNativeSyncActive = false;
      }
    }
  }

  function scheduleNativeMuteSync(video, desiredMuted) {
    cancelPendingNativeMuteSync();
    const run = () => {
      pendingNativeMuteSyncTimer = null;
      pendingNativeMuteSyncRaf = null;
      if (!(video instanceof HTMLVideoElement) || !video.isConnected) return;
      if (video.paused || Boolean(video.muted) !== Boolean(desiredMuted)) return;
      if (state.activeVideo && state.activeVideo !== video && !state.activeVideo.paused) return;
      if (video.dataset.ignowSyncingNative === "1") return;
      video.dataset.ignowSyncingNative = "1";
      try {
        syncNativeMuteButtonNow(video, Boolean(desiredMuted));
      } finally {
        video.dataset.ignowSyncingNative = "";
      }
    };
    const elapsed = Date.now() - lastReelScrollAt;
    if (elapsed < 180) {
      pendingNativeMuteSyncTimer = window.setTimeout(run, 180 - elapsed);
    } else if (typeof window.requestAnimationFrame === "function") {
      pendingNativeMuteSyncRaf = window.requestAnimationFrame(run);
    } else {
      pendingNativeMuteSyncTimer = window.setTimeout(run, 16);
    }
  }

  function setMediaMuteSynced(video, targetMuted, userExplicit = false) {
    if (!(video instanceof HTMLVideoElement) || video.dataset.ignowSyncingNative === "1") return;
    video.dataset.ignowSyncingNative = "1";
    try {
      const desiredMuted = state.settings?.muteAppAudio ? true : Boolean(targetMuted);
      if (userExplicit) {
        cancelPendingNativeMuteSync();
        markAudioUserControlled(video);
        video.dataset.ignowAutoUnmuted = "";
        state.userAudioPreference = desiredMuted ? "muted" : "unmuted";
        if (!isSearchCardVideo(video) && !state.settings?.muteAppAudio) {
          persistDefaultMutePreference(desiredMuted);
        }
      } else if (!desiredMuted && state.userAudioPreference !== "muted") {
        video.dataset.ignowAudioUserActivated = "";
      }
      video.dataset.ignowMutedByIgnow = desiredMuted ? "1" : "";

      if (video.muted !== desiredMuted) {
        setVideoMuted(video, desiredMuted);
      }
      if (!desiredMuted && (!Number.isFinite(video.volume) || video.volume < 0.1)) {
        setVideoVolume(video, defaultVolumeForVideo(video));
      }
      videoControllers.get(video)?.refresh?.();

      if (userExplicit) {
        syncNativeMuteButtonNow(video, desiredMuted);
      } else if (!video.paused) {
        scheduleNativeMuteSync(video, desiredMuted);
      }
    } finally {
      video.dataset.ignowSyncingNative = "";
    }
  }

  function shouldKeepVideoMuted(video) {
    if (state.engineAudioMuted || state.settings?.muteAppAudio) return true;
    if (state.userAudioPreference === "muted") return true;
    if (state.settings?.muteReelsByDefault && state.userAudioPreference !== "unmuted") return true;
    if (video?.dataset?.ignowAudioUserActivated === "1" && video?.dataset?.ignowMutedByIgnow === "1") return true;
    return false;
  }

  function activateVideoAudio(video) {
    if (!(video instanceof HTMLVideoElement)) return;
    try {
      state.videoAudioUnlocked = true;
      if (shouldKeepVideoMuted(video)) {
        if (!video.muted) setVideoMuted(video, true);
        return;
      }
      setMediaMuteSynced(video, false, false);
      if (!isSearchCardVideo(video)) {
        video.dataset.ignowAutoUnmuted = "1";
      }
    } catch (error) {
      console.warn("IG-Now could not enable video audio after the user gesture:", error);
    }
  }

  function pauseOtherVideos(activeVideo) {
    document.querySelectorAll("video").forEach(video => {
      if (video !== activeVideo && !video.paused) video.pause();
    });
  }

  function isGridVideoTile(video) {
    return !isStandaloneVideo(video) && Boolean(video?.closest?.("a[href]"));
  }

  let deferredVideoObserver = null;
  const observedDeferredVideos = typeof WeakSet === "function" ? new WeakSet() : null;

  function restoreDeferredVideo(video) {
    if (!(video instanceof HTMLVideoElement)) return false;
    const deferred = video.dataset.ignowDeferredSrc;
    if (!deferred) return false;
    delete video.dataset.ignowDeferredSrc;
    video.preload = isGridVideoTile(video) ? "none" : "metadata";
    video.src = deferred;
    return true;
  }

  function deferVideoSource(video) {
    if (!(video instanceof HTMLVideoElement)) return false;
    if (!video.paused) video.pause();
    if (video.preload !== "none") video.preload = "none";
    const src = video.currentSrc || video.src || "";
    if (/^https?:\/\//i.test(src)
      && !video.dataset.ignowDeferredSrc
      && !video.querySelector("source")) {
      video.dataset.ignowDeferredSrc = src;
      trackDeferredVideo(video);
      video.removeAttribute("src");
      video.load();
      return true;
    }
    return false;
  }

  function trackDeferredVideo(video) {
    if (!deferredVideoObserver && typeof IntersectionObserver === "function") {
      deferredVideoObserver = new IntersectionObserver(entries => {
        for (let i = 0; i < entries.length; i += 1) {
          const target = entries[i].target;
          if (!(target instanceof HTMLVideoElement)) continue;
          if (entries[i].isIntersecting) {
            restoreDeferredVideo(target);
          } else if (isGridVideoTile(target) && target !== state.activeVideo && !target.closest("[role='dialog']")) {
            deferVideoSource(target);
          }
        }
      }, { rootMargin: "300px 10000px" });
    }
    if (deferredVideoObserver && observedDeferredVideos && !observedDeferredVideos.has(video)) {
      observedDeferredVideos.add(video);
      deferredVideoObserver.observe(video);
    }
  }

  function capOffscreenVideos(activeVideo = null, videoList = null) {
    const videos = videoList || document.querySelectorAll("video");
    if (!videos.length) return;
    const vh = window.innerHeight || 720;
    const feedMinTop = -vh * 1.5;
    const feedMaxTop = vh * 2.5;
    const linuxMode = isLinuxWebKitRuntime();
    for (let i = 0; i < videos.length; i += 1) {
      const video = videos[i];
      if (video === activeVideo) continue;
      const isGrid = isGridVideoTile(video);
      if (isGrid && video.paused && video.preload !== "none") {
        video.preload = "none";
      }
      if (isGrid && deferredVideoObserver && observedDeferredVideos?.has(video)) {
        continue;
      }
      const rect = video.getBoundingClientRect();
      const hiddenOffRoute = rect.height <= 0 && !video.closest("[role='dialog']");
      if (hiddenOffRoute) {
        if (!video.paused) video.pause();
        if (video.preload !== "none") video.preload = "none";
        deferVideoSource(video);
        if (linuxMode && video.dataset.ignowNativeControls === "1") {
          videoControllers.get(video)?.teardown?.();
        }
        continue;
      }
      if (rect.height <= 0) continue;
      const minTop = isGrid ? 0 : feedMinTop;
      const maxTop = isGrid ? vh : feedMaxTop;
      const offscreen = rect.bottom < minTop || rect.top > maxTop;
      if (offscreen) {
        if (!video.paused) video.pause();
        // Progressive HTTPS videos on Explore grid / Home feed can be unloaded
        // safely and restored via IntersectionObserver; never strip active
        // standalone Reels blob: MSE URLs.
        if (!isStandaloneVideo(video) && deferVideoSource(video)) {
          // Unloaded progressive src cleanly.
        } else if (video.preload !== "none" && video.preload !== "metadata") {
          video.preload = "metadata";
        }
        if (linuxMode && video.paused && video.dataset.ignowNativeControls === "1"
          && (rect.bottom < -vh * 2.5 || rect.top > vh * 3.5)) {
          videoControllers.get(video)?.teardown?.();
        }
      } else if (video.dataset.ignowDeferredSrc) {
        restoreDeferredVideo(video);
      } else if (isGrid) {
        trackDeferredVideo(video);
      }
    }
  }

  function videoElementRectIfOnScreen(video) {
    if (!(video instanceof Element) || !video.isConnected) return null;
    const rect = video.getBoundingClientRect();
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    if (rect.width <= 0 || rect.height <= 0) return null;
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= vh || rect.left >= vw) return null;
    const cs = getComputedStyle(video);
    if (cs.visibility === "hidden" || cs.opacity === "0") return null;
    return rect;
  }

  function isVideoActivelyOnScreen(video, cachedRect = null) {
    const rect = cachedRect || videoElementRectIfOnScreen(video);
    if (!rect) return false;
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    if (vw <= 0 || vh <= 0) return true;
    const visW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
    const visH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
    const visArea = visW * visH;
    const totalArea = rect.width * rect.height;
    return visH >= 180 || (totalArea > 0 && visArea / totalArea >= 0.35);
  }

  function findActiveOnScreenVideo(videoList = null) {
    const videos = videoList || document.querySelectorAll("video");
    let best = null;
    let bestArea = 0;
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    for (let i = 0; i < videos.length; i += 1) {
      const v = videos[i];
      if (!v.isConnected || v.paused || isSearchCardVideo(v)) continue;
      const r = videoElementRectIfOnScreen(v);
      if (!r || !isVideoActivelyOnScreen(v, r)) continue;
      const visW = vw > 0 ? Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) : r.width;
      const visH = vh > 0 ? Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0)) : r.height;
      const area = visW * visH;
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    }
    return best;
  }

  function isVideoOnScreen(video) {
    return videoElementRectIfOnScreen(video) !== null;
  }

  function measureVisiblePostVideos() {
    const candidates = [];
    const videos = document.querySelectorAll("video");
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    for (let i = 0; i < videos.length; i += 1) {
      const video = videos[i];
      if (video.closest("header, nav, aside, .ignow-media-viewer, #__ignow_about")) continue;
      const rect = video.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 120) continue;
      if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= vh || rect.left >= vw) continue;
      const hasPostContext = (rect.width >= 260 && rect.height >= 260) || Boolean(video.closest("article, [role=dialog]"));
      if (!hasPostContext) continue;
      if (getComputedStyle(video).visibility === "hidden") continue;
      candidates.push({ video, area: rect.width * rect.height });
    }
    return candidates;
  }

  function visibleVideos() {
    return measureVisiblePostVideos().map(item => item.video);
  }

  function activeVideoForKeyboard() {
    if (videoElementRectIfOnScreen(state.activeVideo)) return state.activeVideo;
    const candidates = measureVisiblePostVideos();
    const playing = candidates.find(item => !item.video.paused);
    if (playing) return playing.video;
    if (!candidates.length) return null;
    candidates.sort((left, right) => right.area - left.area);
    return candidates[0].video;
  }

  function seekVideo(video, seconds) {
    if (!(video instanceof HTMLVideoElement)) return;
    if (video.dataset.ignowNativeControls !== "1") installNativeVideoControls(video, true, true);
    state.activeVideo = video;
    videoControllers.get(video)?.seek?.(seconds);
  }

  function reelPageStep() {
    return Math.max(400, window.innerHeight || 720);
  }

  function dispatchReelArrowFallback(deltaY) {
    const goingDown = deltaY > 0;
    const fallback = new KeyboardEvent("keydown", {
      key: goingDown ? "ArrowDown" : "ArrowUp",
      code: goingDown ? "ArrowDown" : "ArrowUp",
      bubbles: true,
      cancelable: true
    });
    fallback.__ignowSyntheticNavigation = true;
    const origin = document.activeElement instanceof Element
      ? document.activeElement
      : document.body;
    origin.dispatchEvent(fallback);
  }

  let scheduleScanRef = null;

  function navigateReel(deltaY) {
    const se = document.scrollingElement || document.documentElement;
    const canDocScroll = Boolean(se && se.scrollHeight > (window.innerHeight || 0) + 4);
    const video = (isStandaloneReelPage() && !canDocScroll)
      ? (state.activeVideo?.isConnected ? state.activeVideo : null)
      : activeVideoForKeyboard();
    const target = video || document.scrollingElement || document.body;
    const wheelEvent = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaMode: 0,
      deltaY
    });
    // Marker consumed by our own keydown capture below: the ArrowDown/Up
    // fallback we dispatch here must NOT re-enter navigateReel (loop guard).
    wheelEvent.__ignowSyntheticNavigation = true;
    target.dispatchEvent(wheelEvent);
    if (!wheelEvent.defaultPrevented) {
      if (!canDocScroll) {
        dispatchReelArrowFallback(deltaY);
        scheduleScanRef?.(80);
        return;
      }
      if (window.scrollBy) {
        const before = window.scrollY;
        window.scrollBy({ top: deltaY, behavior: "smooth" });
        // Synthetic wheel events cannot drive Instagram's slide-based reel
        // viewer (it reacts to real input or its own keyboard layer), and
        // scrollBy is a no-op when the viewer doesn't scroll. If the view did
        // not move, hand the navigation to Instagram's OWN arrow-key handling —
        // the exact path the Up/Down arrow keys use, which works everywhere
        // the user can navigate. Dispatched through the real pipeline so
        // capture and bubble listeners both see it.
        window.setTimeout(() => {
          if (Math.abs(window.scrollY - before) < 4) {
            dispatchReelArrowFallback(deltaY);
          }
          scheduleScanRef?.(80);
        }, 220);
        return;
      }
    }
    scheduleScanRef?.(80);
  }

  function linkFromTarget(target) {
    const element = elementFromTarget(target);
    const link = element?.closest?.("a[href]");
    return link && /^https?:\/\//i.test(link.href) ? link : null;
  }

  function linkAtPoint(x, y) {
    const element = document.elementsFromPoint?.(x, y)?.find(item => item.closest?.("a[href]"));
    return linkFromTarget(element);
  }

  function sourceUrl(media) {
    const candidates = [
      media.dataset?.ignowDeferredSrc,
      media.currentSrc,
      media.src,
      media.getAttribute("src"),
      ...["data-src", "data-video-url", "data-media-url", "data-original"]
        .map(attribute => media.getAttribute(attribute)),
      ...Array.from(media.querySelectorAll?.("source[src]") || []).map(source => source.src)
    ];
    if (media instanceof HTMLImageElement) candidates.push(media.poster);
    return candidates.find(url => /^(https?:\/\/|blob:)/i.test(url || "")) || "";
  }

  function normalizeInstagramPostUrl(href) {
    if (!href) return "";
    try {
      const url = new URL(href, window.location.href);
      if (url.origin !== window.location.origin) return "";
      // Match both `/p/<code/>` and collaboration/profile-scoped `/<user>/p/<code/>` URLs.
      if (!/^\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv)\/[^/?#]+/i.test(url.pathname)) return "";
      return url.href;
    } catch (error) {
      return "";
    }
  }

  function postLinksInRoot(root) {
    return Array.from(root.querySelectorAll(
      "a[href*='/p/'], a[href*='/reel/'], a[href*='/reels/'], a[href*='/tv/']"
    )).map(link => ({ link, url: normalizeInstagramPostUrl(link.href) })).filter(item => item.url);
  }

  function closestPostLink(media) {
    for (let current = media; current instanceof Element; current = current.parentElement) {
      if (!current.matches("a[href]")) continue;
      const url = normalizeInstagramPostUrl(current.href);
      if (url) return url;
    }
    return "";
  }

  function bestPostLinkInRoot(root, media) {
    const candidates = postLinksInRoot(root);
    if (!candidates.length) return "";
    const containingLink = candidates.find(({ link }) => link.contains(media));
    if (containingLink) return containingLink.url;
    if (candidates.length === 1) return candidates[0].url;

    const mediaRect = media.getBoundingClientRect();
    const mediaCenterX = mediaRect.left + mediaRect.width / 2;
    const mediaCenterY = mediaRect.top + mediaRect.height / 2;
    return candidates
      .map(candidate => {
        const rect = candidate.link.getBoundingClientRect();
        const overlaps = rect.right >= mediaRect.left
          && rect.left <= mediaRect.right
          && rect.bottom >= mediaRect.top
          && rect.top <= mediaRect.bottom;
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const distance = Math.hypot(centerX - mediaCenterX, centerY - mediaCenterY);
        return { ...candidate, score: (overlaps ? 1000000 : 0) - distance };
      })
      .sort((left, right) => right.score - left.score)[0]?.url || "";
  }

  function postUrlForMedia(media) {
    const directPostLink = closestPostLink(media);
    if (directPostLink) return directPostLink;

    const article = media.closest("article");
    if (article) {
      const articlePostLink = bestPostLinkInRoot(article, media);
      if (articlePostLink) return articlePostLink;
    }

    const dialog = media.closest("[role=dialog]");
    if (dialog) {
      const dialogPostLink = bestPostLinkInRoot(dialog, media);
      if (dialogPostLink) return dialogPostLink;
    }

    const roots = [];
    for (let current = media.parentElement, depth = 0;
      current instanceof Element && depth < 12;
      current = current.parentElement, depth += 1) {
      roots.push(current);
    }
    const seenRoots = new Set();
    for (const root of roots) {
      if (seenRoots.has(root)) continue;
      seenRoots.add(root);
      if (root.matches?.("section")) break;
      const links = postLinksInRoot(root);
      const uniqueUrls = Array.from(new Set(links.map(item => item.url)));
      if (uniqueUrls.length === 1) return uniqueUrls[0];
    }

    const currentUrl = normalizeInstagramPostUrl(window.location.href);
    if (currentUrl) return currentUrl;

    const canonicalUrl = document.querySelector("link[rel='canonical']")?.href
      || document.querySelector("meta[property='og:url']")?.content;
    return normalizeInstagramPostUrl(canonicalUrl);
  }

  function getInvoke() {
    return window.__TAURI__?.core?.invoke;
  }

  let sourceHashSeq = 1;

  function sanitizeSegment(raw) {
    return String(raw || "")
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^[._]+|[._]+$/g, "")
      .slice(0, 80);
  }

  function buildSourceFileStem(username = "", takenAt = "", shortcode = "") {
    const cleanUser = sanitizeSegment(username).slice(0, 40) || "instagram";
    const isoDigits = String(takenAt || "").slice(0, 10).replace(/\D+/g, "");
    const datePart = isoDigits.length === 8
      ? isoDigits
      : new Date().toISOString().slice(0, 10).replace(/\D+/g, "");
    const seed = `${cleanUser}|${datePart}|${shortcode || ""}|${Date.now()}|${sourceHashSeq++}`;
    let hash = 0x811c9dc5;
    for (let i = 0; i < seed.length; i += 1) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `${cleanUser}-${datePart}-${hash.toString(16).padStart(8, "0")}`;
  }

  function shortcodeFromPostUrl(url) {
    const match = String(url || "").match(/\/(?:p|reel|reels|tv)\/([^/?#]+)/i);
    return match ? match[1] : "";
  }

  function stripMediaRangeParams(url) {
    if (!/^https?:\/\//i.test(url || "")) return "";
    try {
      const parsed = new URL(url);
      let changed = false;
      for (const param of ["bytestart", "byteend", "range", "segment", "chunk", "part"]) {
        if (parsed.searchParams.has(param)) {
          parsed.searchParams.delete(param);
          changed = true;
        }
      }
      return changed ? parsed.toString() : url;
    } catch {
      return url;
    }
  }

  function isLikelyMediaSegment(url) {
    return /(?:[?&](?:range|bytestart|byteend|segment|chunk|part)=|\/(?:segment|chunk)(?:\/|$))/i.test(url || "");
  }

  function normalizeMediaUrl(url) {
    return String(url || "")
      .replaceAll("\\u0026", "&")
      .replaceAll("\\u003A", ":")
      .replaceAll("\\u002F", "/")
      .replaceAll("\\u003F", "?")
      .replaceAll("\\u003D", "=")
      .replaceAll("\\/", "/")
      .replaceAll("&amp;", "&");
  }

  function videoCodecRank(codecs) {
    const c = String(codecs ?? "").trim().toLowerCase();
    if (!c) return 2;
    if (c.includes("avc1") || c.includes("avc3") || c.includes("h264")) return 4;
    if (c.includes("hev1") || c.includes("hvc1") || c.includes("hevc")) return 3;
    if (c.includes("vp09") || c.includes("vp9") || c.includes("vp8")) return 1;
    if (c.includes("av01") || c.includes("av1")) return 0;
    return 2;
  }

  function audioCodecRank(codecs) {
    const c = String(codecs ?? "").trim().toLowerCase();
    if (!c) return 2;
    if (c.includes("mp4a") || c.includes("aac")) return 3;
    if (c.includes("opus")) return 0;
    return 1;
  }

  function bestUrlsFromVersions(versions) {
    if (!Array.isArray(versions)) return [];
    return versions
      .filter(entry => entry && typeof entry.url === "string" && /^https?:\/\//i.test(entry.url))
      .slice()
      .sort((a, b) =>
        ((Number(b.width) || 0) * (Number(b.height) || 0)) - ((Number(a.width) || 0) * (Number(a.height) || 0))
        || videoCodecRank(b.codecs) - videoCodecRank(a.codecs)
        || (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0)
      )
      .map(entry => normalizeMediaUrl(entry.url))
      .filter(url => url && !isLikelyMediaSegment(url));
  }

  const IG_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

  function shortcodeToMediaId(shortcode) {
    const code = String(shortcode || "").trim();
    if (!code || code.length > 11) return "";
    let id = 0n;
    for (const ch of code) {
      const idx = IG_ALPHABET.indexOf(ch);
      if (idx < 0) return "";
      id = (id << 6n) + BigInt(idx);
    }
    return id > 0n ? id.toString() : "";
  }

  function mediaIdToShortcode(mediaId) {
    const raw = String(mediaId || "").split("_")[0].trim();
    if (!/^\d+$/.test(raw)) return "";
    let id = BigInt(raw);
    if (id <= 0n) return "";
    let out = "";
    while (id > 0n) {
      out = IG_ALPHABET[Number(id & 63n)] + out;
      id >>= 6n;
    }
    return out;
  }

  function getCookieValue(name) {
    try {
      const pairs = String(document.cookie || "").split(";");
      for (const pair of pairs) {
        const idx = pair.indexOf("=");
        if (idx > 0 && pair.slice(0, idx).trim() === name) {
          return decodeURIComponent(pair.slice(idx + 1).trim());
        }
      }
    } catch {
      // Ignore cookie read failures.
    }
    return "";
  }

  function instagramApiHeaders() {
    const headers = {
      "X-IG-App-ID": "936619743392459",
      "X-Requested-With": "XMLHttpRequest"
    };
    const csrf = getCookieValue("csrftoken");
    if (csrf) headers["X-CSRFToken"] = csrf;
    return headers;
  }

  function readXmlAttr(tag, name) {
    const m = String(tag || "").match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
    return m ? (m[1] ?? m[2] ?? "") : "";
  }

  function extractDashTracks(xmlText) {
    if (typeof xmlText !== "string" || !xmlText.includes("<BaseURL")) {
      return { videoUrls: [], audioUrl: "" };
    }
    const videoTracks = [];
    const audioTracks = [];
    const setRegex = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
    let setMatch;
    while ((setMatch = setRegex.exec(xmlText)) !== null) {
      const attrs = setMatch[1] || "";
      const body = setMatch[2] || "";
      const setMime = (readXmlAttr(attrs, "mimeType") || readXmlAttr(attrs, "contentType")).toLowerCase();
      const repRegex = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
      let repMatch;
      let matchedRep = false;
      while ((repMatch = repRegex.exec(body)) !== null) {
        matchedRep = true;
        const repAttrs = repMatch[1] || "";
        const repBody = repMatch[2] || "";
        const codecs = readXmlAttr(repAttrs, "codecs");
        const repMime = (readXmlAttr(repAttrs, "mimeType") || setMime).toLowerCase();
        const width = Number.parseInt(readXmlAttr(repAttrs, "width") || readXmlAttr(attrs, "width") || "0", 10) || 0;
        const height = Number.parseInt(readXmlAttr(repAttrs, "height") || readXmlAttr(attrs, "height") || "0", 10) || 0;
        const bandwidth = Number.parseInt(readXmlAttr(repAttrs, "bandwidth") || "0", 10) || 0;
        const baseMatch = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/i.exec(repBody);
        if (!baseMatch) continue;
        const decoded = stripMediaRangeParams(normalizeMediaUrl(baseMatch[1].trim()));
        if (!/^https?:\/\//i.test(decoded) || isLikelyMediaSegment(decoded)) continue;
        const lowerCodecs = codecs.toLowerCase();
        const isAudio = repMime.includes("audio")
          || lowerCodecs.startsWith("mp4a")
          || lowerCodecs.includes("opus")
          || (width === 0 && height === 0 && (setMime.includes("audio") || /audiosamplingrate/i.test(repAttrs)));
        const track = { url: decoded, width, height, bandwidth, codecs };
        if (isAudio) audioTracks.push(track);
        else videoTracks.push(track);
      }
      if (!matchedRep) {
        const isAudioSet = /contentType=["']audio|mimeType=["']audio\//i.test(attrs)
          || (/codecs=["']mp4a/i.test(body) && !/width=["']\d/i.test(body));
        const baseRegex = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/gi;
        let baseMatch;
        while ((baseMatch = baseRegex.exec(body)) !== null) {
          const decoded = stripMediaRangeParams(normalizeMediaUrl(baseMatch[1].trim()));
          if (!/^https?:\/\//i.test(decoded) || isLikelyMediaSegment(decoded)) continue;
          const track = { url: decoded, width: 0, height: 0, bandwidth: 0, codecs: "" };
          if (isAudioSet) audioTracks.push(track);
          else videoTracks.push(track);
        }
      }
    }
    if (!videoTracks.length && !audioTracks.length) {
      const matches = xmlText.matchAll(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/gi);
      for (const match of matches) {
        const decoded = stripMediaRangeParams(normalizeMediaUrl(match[1].trim()));
        if (/^https?:\/\//i.test(decoded) && !isLikelyMediaSegment(decoded)) {
          videoTracks.push({ url: decoded, width: 0, height: 0, bandwidth: 0, codecs: "" });
        }
      }
    }
    videoTracks.sort((a, b) =>
      (b.width * b.height) - (a.width * a.height)
      || videoCodecRank(b.codecs) - videoCodecRank(a.codecs)
      || b.bandwidth - a.bandwidth
    );
    audioTracks.sort((a, b) =>
      audioCodecRank(b.codecs) - audioCodecRank(a.codecs)
      || b.bandwidth - a.bandwidth
    );
    return {
      videoUrls: Array.from(new Set(videoTracks.map(t => t.url))),
      audioUrl: audioTracks[0]?.url || ""
    };
  }

  function extractCompactSeedObject(node) {
    const pk = String(node.pk || node.id || "").split("_")[0].replace(/\D+/g, "");
    const code = node.code || node.shortcode || mediaIdToShortcode(pk) || "";
    return {
      pk: node.pk || node.id || "",
      code: code || undefined,
      media_type: node.media_type,
      carousel_media_count: node.carousel_media_count,
      is_video: node.is_video,
      video_duration: node.video_duration,
      product_type: node.product_type,
      __typename: node.__typename,
      taken_at: node.taken_at || node.taken_at_timestamp || 0,
      dimensions: node.dimensions,
      original_width: node.original_width,
      original_height: node.original_height,
      user: node.user?.username ? { username: node.user.username } : undefined,
      owner: node.owner?.username ? { username: node.owner.username } : undefined,
      coauthor_producers: Array.isArray(node.coauthor_producers) ? node.coauthor_producers : undefined,
      caption: node.caption?.text ? { text: node.caption.text } : node.caption,
      edge_media_to_caption: node.edge_media_to_caption,
      video_versions: Array.isArray(node.video_versions) ? node.video_versions : undefined,
      video_url: node.video_url,
      video_dash_manifest: typeof node.video_dash_manifest === "string" ? node.video_dash_manifest : undefined,
      image_versions2: node.image_versions2,
      display_url: node.display_url,
      display_resources: Array.isArray(node.display_resources) ? node.display_resources : undefined,
      carousel_media: Array.isArray(node.carousel_media) ? node.carousel_media : undefined,
      edge_sidecar_to_children: node.edge_sidecar_to_children
    };
  }

  function mediaItemFromNode(child) {
    if (!child || typeof child !== "object") return null;
    const dash = extractDashTracks(child.video_dash_manifest);
    const videoUrls = Array.from(new Set([
      ...bestUrlsFromVersions(child.video_versions),
      ...(typeof child.video_url === "string" ? [normalizeMediaUrl(child.video_url)] : []),
      ...dash.videoUrls
    ].filter(url => /^https?:\/\//i.test(url || "") && !isLikelyMediaSegment(url))));
    if (videoUrls.length) {
      const entry = { kind: "video", urls: videoUrls };
      if (dash.audioUrl && /^https?:\/\//i.test(dash.audioUrl)) entry.audioUrl = dash.audioUrl;
      return entry;
    }
    const imageUrls = [
      ...bestUrlsFromVersions(child.image_versions2?.candidates),
      ...(Array.isArray(child.display_resources)
        ? child.display_resources.slice().reverse().map(r => normalizeMediaUrl(r?.src))
        : []),
      ...(typeof child.display_url === "string" ? [normalizeMediaUrl(child.display_url)] : [])
    ].filter(url => /^https?:\/\//i.test(url || ""));
    const cleanImages = Array.from(new Set(imageUrls));
    return cleanImages.length ? { kind: "image", urls: cleanImages } : null;
  }

  function buildMediaBundleFromNode(node) {
    if (!node || typeof node !== "object") return null;
    const items = [];
    const pushItem = entry => {
      if (entry && Array.isArray(entry.urls) && entry.urls.length) items.push(entry);
    };

    if (Array.isArray(node.carousel_media) && node.carousel_media.length) {
      for (const child of node.carousel_media) {
        pushItem(mediaItemFromNode(child));
      }
    } else if (Array.isArray(node.edge_sidecar_to_children?.edges) && node.edge_sidecar_to_children.edges.length) {
      for (const edge of node.edge_sidecar_to_children.edges) {
        pushItem(mediaItemFromNode(edge?.node));
      }
    } else {
      pushItem(mediaItemFromNode(node));
    }

    if (!items.length) return null;
    const caption = String(
      node.caption?.text
      || node.edge_media_to_caption?.edges?.[0]?.node?.text
      || (typeof node.caption === "string" ? node.caption : "")
      || ""
    ).trim();
    const username = sanitizeSegment(
      node.user?.username
      || node.owner?.username
      || node.coauthor_producers?.[0]?.username
      || ""
    );
    const pk = String(node.pk || node.id || "").split("_")[0].replace(/\D+/g, "");
    const shortcode = sanitizeSegment(node.code || node.shortcode || mediaIdToShortcode(pk) || "");
    const takenEpoch = Number(node.taken_at || node.taken_at_timestamp || 0);
    const takenAt = Number.isFinite(takenEpoch) && takenEpoch > 0
      ? new Date(takenEpoch * 1000).toISOString()
      : "";
    // Capture ONLY compact seed fields immediately so the raw GraphQL/React node
    // tree (with parent edges/fibers) can be garbage-collected right away.
    let compactSeed = extractCompactSeedObject(node);
    let cachedRawNodeJson = null;
    const bundle = { items, caption, username, shortcode, pk, takenAt };
    Object.defineProperty(bundle, "rawNodeJson", {
      enumerable: true,
      get() {
        if (cachedRawNodeJson === null) {
          try {
            const raw = JSON.stringify(compactSeed);
            cachedRawNodeJson = raw.length <= 2 * 1024 * 1024 ? raw : "";
          } catch {
            cachedRawNodeJson = "";
          }
          compactSeed = null;
        }
        return cachedRawNodeJson;
      }
    });
    return bundle;
  }

  function isSafeDataObject(value) {
    if (!value || typeof value !== "object") return false;
    try {
      if (value === window || value === document) return false;
      if (typeof Node === "function" && value instanceof Node) return false;
      if (typeof Event === "function" && value instanceof Event) return false;
      if (typeof value.self === "object" && value.self === value) return false;
      if (typeof value.window === "object" && value.window === value) return false;
      return true;
    } catch {
      return false;
    }
  }

  function isInstagramMediaNode(node) {
    if (!isSafeDataObject(node)) return false;
    try {
      return Boolean(
        Array.isArray(node.video_versions)
        || Array.isArray(node.carousel_media)
        || Array.isArray(node.edge_sidecar_to_children?.edges)
        || (typeof node.video_dash_manifest === "string" && node.video_dash_manifest.includes("<BaseURL"))
        || (Array.isArray(node.image_versions2?.candidates) && (node.code || node.pk || node.caption || node.user))
        || (typeof node.video_url === "string" && (node.shortcode || node.code || node.edge_media_to_caption))
        || (typeof node.display_url === "string" && (node.shortcode || node.code))
      );
    } catch {
      return false;
    }
  }

  function cacheMediaBundle(bundle) {
    if (!bundle || (!bundle.shortcode && !bundle.pk)) return;
    const shouldReplace = key => {
      const prev = state.mediaCache.get(key);
      return !prev || bundleRichnessScore(bundle) >= bundleRichnessScore(prev);
    };
    const putLru = (map, key, val) => {
      map.delete(key);
      map.set(key, val);
    };
    const MAX_MEDIA_CACHE_ENTRIES = 48;
    if (bundle.shortcode && shouldReplace(bundle.shortcode)) {
      putLru(state.mediaCache, bundle.shortcode, bundle);
    }
    if (bundle.pk && shouldReplace(`pk:${bundle.pk}`)) {
      putLru(state.mediaCache, `pk:${bundle.pk}`, bundle);
    }
    while (state.mediaCache.size > MAX_MEDIA_CACHE_ENTRIES) {
      state.mediaCache.delete(state.mediaCache.keys().next().value);
    }
  }

  function bundleRichnessScore(bundle, targetShortcode = "") {
    if (!bundle) return -1;
    let score = (bundle.items?.length || 0) * 100;
    if (targetShortcode && bundle.shortcode === targetShortcode) score += 10000;
    const videoCount = Array.isArray(bundle.items)
      ? bundle.items.filter(item => item?.kind === "video").length
      : 0;
    score += videoCount * 250;
    if (bundle.items?.some(item => Boolean(item?.audioUrl))) score += 40;
    if (bundle.username) score += 25;
    if (bundle.caption) score += 15;
    if (bundle.takenAt) score += 10;
    if (bundle.shortcode) score += 5;
    return score;
  }

  function isBundleRichForTarget(bundle, targetShortcode = "", targetUrl = "") {
    if (!bundle || !Array.isArray(bundle.items) || !bundle.items.length) return false;
    if (targetShortcode && bundle.shortcode !== targetShortcode) return false;
    if (/\/(?:reel|reels|tv)\//i.test(String(targetUrl || "")) && !bundle.items.some(i => i?.kind === "video")) {
      return false;
    }
    return Boolean(bundle.username && bundle.caption && bundle.takenAt);
  }

  function scanObjectForBundles(root, targetShortcode, maxNodes = 12000, maxDepth = 24, seen = new WeakSet()) {
    if (!isSafeDataObject(root) || seen.has(root)) return [];
    const results = [];
    const stack = [{ value: root, depth: 0 }];
    let visited = 0;

    while (stack.length && visited < maxNodes) {
      const { value, depth } = stack.pop();
      if (!isSafeDataObject(value) || depth > maxDepth || seen.has(value)) continue;
      seen.add(value);
      visited += 1;

      try {
        if (isInstagramMediaNode(value)) {
          const bundle = buildMediaBundleFromNode(value);
          if (bundle) {
            cacheMediaBundle(bundle);
            if (targetShortcode && bundle.shortcode === targetShortcode) {
              results.push(bundle);
              if (isBundleRichForTarget(bundle, targetShortcode)) return [bundle];
            } else {
              results.push(bundle);
              // Only stop early without a shortcode if we already captured a full carousel node;
              // a single-slide item may be nested inside the parent carousel object.
              if (!targetShortcode && bundle.items.length > 1 && bundle.caption && bundle.username) return [bundle];
            }
          }
        }

        if (Array.isArray(value)) {
          for (let i = value.length - 1; i >= 0; i -= 1) {
            try {
              const item = value[i];
              if (isSafeDataObject(item)) stack.push({ value: item, depth: depth + 1 });
            } catch {
              // Skip unreadable array slots (e.g., cross-origin Window proxies).
            }
          }
        } else {
          const keys = Object.keys(value);
          for (let i = keys.length - 1; i >= 0; i -= 1) {
            const key = keys[i];
            if (
              key === "stateNode" || key === "_owner" || key === "return" || key === "child"
              || key === "sibling" || key === "alternate" || key === "window" || key === "frames"
              || key === "view" || key === "ownerDocument" || key === "parentNode"
            ) continue;
            try {
              const child = value[key];
              if (isSafeDataObject(child)) stack.push({ value: child, depth: depth + 1 });
            } catch {
              // Skip cross-origin frames or throwing getters inside React Fiber trees.
            }
          }
        }
      } catch {
        // Skip unreadable host objects without aborting the remaining traversal.
      }
    }
    results.sort((a, b) => bundleRichnessScore(b, targetShortcode) - bundleRichnessScore(a, targetShortcode));
    return results;
  }

  function cacheBundlesFromPayload(root) {
    if (!isSafeDataObject(root)) return;
    const seen = new WeakSet();
    const stack = [{ value: root, depth: 0 }];
    let visited = 0;
    while (stack.length && visited < 12000) {
      const { value, depth } = stack.pop();
      if (!isSafeDataObject(value) || depth > 24 || seen.has(value)) continue;
      seen.add(value);
      visited += 1;
      try {
        if (isInstagramMediaNode(value)) {
          cacheMediaBundle(buildMediaBundleFromNode(value));
        }
        const children = Array.isArray(value) ? value : Object.values(value);
        for (let i = children.length - 1; i >= 0; i -= 1) {
          if (isSafeDataObject(children[i])) stack.push({ value: children[i], depth: depth + 1 });
        }
      } catch {
        // Ignore unreadable host objects.
      }
    }
  }

  function extractFromReactFiber(media, targetShortcode) {
    let fallbackBundle = null;
    const seen = new WeakSet();
    const seenFibers = new WeakSet();
    for (let el = media, steps = 0; el && steps < 22; el = el.parentElement, steps += 1) {
      let keys = [];
      try {
        keys = Object.keys(el).filter(k => k.startsWith("__reactFiber$") || k.startsWith("__reactProps$"));
      } catch {
        continue;
      }
      for (const key of keys) {
        let fiber = el[key];
        for (let hop = 0; fiber && hop < 36; hop += 1) {
          if (typeof fiber === "object" && seenFibers.has(fiber)) break;
          if (typeof fiber === "object") seenFibers.add(fiber);
          const candidates = [fiber.memoizedProps, fiber.pendingProps];
          let hookState = fiber.memoizedState;
          for (let h = 0; hookState && h < 20; h += 1) {
            try {
              if (isSafeDataObject(hookState.memoizedState)) {
                candidates.push(hookState.memoizedState);
              }
              hookState = hookState.next;
            } catch {
              break;
            }
          }
          candidates.push(fiber);
          for (const candidate of candidates) {
            if (!isSafeDataObject(candidate)) continue;
            try {
              const found = scanObjectForBundles(candidate, targetShortcode, 3000, 18, seen);
              for (const bundle of found) {
                if (targetShortcode && bundle.shortcode === targetShortcode) return bundle;
                if (!fallbackBundle || bundleRichnessScore(bundle, targetShortcode) > bundleRichnessScore(fallbackBundle, targetShortcode)) {
                  fallbackBundle = bundle;
                }
              }
            } catch {
              // Keep climbing Fiber ancestors even if one candidate throws on host inspection.
            }
          }
          fiber = fiber.return;
        }
      }
    }
    return fallbackBundle;
  }

  const pendingNetworkPayloads = [];
  let pendingNetworkFlushHandle = null;
  let pendingNetworkFlushUsesIdle = false;

  function cancelPendingNetworkFlush() {
    if (pendingNetworkFlushHandle === null) return;
    if (pendingNetworkFlushUsesIdle && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(pendingNetworkFlushHandle);
    } else {
      window.clearTimeout(pendingNetworkFlushHandle);
    }
    pendingNetworkFlushHandle = null;
    pendingNetworkFlushUsesIdle = false;
  }

  function processQueuedNetworkPayload(item) {
    if (!item) return;
    if (item.type === "obj") cacheBundlesFromPayload(item.data);
    else if (item.type === "text") extractBundlesFromJsonText(item.data, "", true);
  }

  function flushPendingNetworkPayloads() {
    cancelPendingNetworkFlush();
    while (pendingNetworkPayloads.length) {
      processQueuedNetworkPayload(pendingNetworkPayloads.shift());
    }
  }

  function scheduleNetworkPayloadFlush() {
    if (pendingNetworkFlushHandle !== null || !pendingNetworkPayloads.length) return;
    const drainChunk = deadline => {
      pendingNetworkFlushHandle = null;
      pendingNetworkFlushUsesIdle = false;
      const start = Date.now();
      while (pendingNetworkPayloads.length) {
        processQueuedNetworkPayload(pendingNetworkPayloads.shift());
        const outOfBudget = deadline && typeof deadline.timeRemaining === "function"
          ? deadline.timeRemaining() <= 2
          : (Date.now() - start >= 8);
        if (outOfBudget && pendingNetworkPayloads.length) {
          scheduleNetworkPayloadFlush();
          break;
        }
      }
    };
    if (typeof window.requestIdleCallback === "function") {
      pendingNetworkFlushUsesIdle = true;
      pendingNetworkFlushHandle = window.requestIdleCallback(drainChunk, { timeout: 1500 });
    } else {
      pendingNetworkFlushUsesIdle = false;
      pendingNetworkFlushHandle = window.setTimeout(() => drainChunk(null), 50);
    }
  }

  function queueNetworkPayload(type, data) {
    if (pendingNetworkPayloads.length >= 4) pendingNetworkPayloads.shift();
    pendingNetworkPayloads.push({ type, data });
    scheduleNetworkPayloadFlush();
  }

  function extractBundlesFromJsonText(text, targetShortcode, cacheOnly = false) {
    if (typeof text !== "string" || !text.trim() || text.length > 4 * 1024 * 1024) return null;
    const cleaned = text.replace(/^\s*for\s*\(;;\);/, "");
    const lines = cleaned.indexOf("\n") === -1 ? [cleaned] : cleaned.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) continue;
      try {
        const parsed = JSON.parse(trimmed);
        cacheBundlesFromPayload(parsed);
        if (cacheOnly) continue;
        if (targetShortcode && state.mediaCache.has(targetShortcode)) {
          return state.mediaCache.get(targetShortcode);
        }
        const bundles = scanObjectForBundles(parsed, targetShortcode, 6000, 26);
        if (bundles.length) return bundles[0];
      } catch {
        // Ignore non-JSON lines.
      }
    }
    return null;
  }

  function extractFromPageScripts(targetShortcode) {
    flushPendingNetworkPayloads();
    if (targetShortcode && state.mediaCache.has(targetShortcode)) {
      return state.mediaCache.get(targetShortcode);
    }
    const scripts = document.querySelectorAll("script[type='application/json']");
    for (const script of scripts) {
      const bundle = extractBundlesFromJsonText(script.textContent || "", targetShortcode);
      if (bundle && (!targetShortcode || bundle.shortcode === targetShortcode)) return bundle;
    }
    return targetShortcode && state.mediaCache.has(targetShortcode)
      ? state.mediaCache.get(targetShortcode)
      : null;
  }

  function resourceEntries() {
    return typeof performance?.getEntriesByType === "function"
      ? performance.getEntriesByType("resource")
      : [];
  }

  function mediaUrlsFromResources(media) {
    const isVideo = media instanceof HTMLVideoElement;
    const rawEntries = resourceEntries()
      .filter(entry => /^https?:\/\//i.test(entry.name || ""))
      .filter(entry => {
        const url = entry.name || "";
        const initiatorType = String(entry.initiatorType || "").toLowerCase();
        if (isVideo && initiatorType === "video") return true;
        return isVideo
          ? /\.mp4(?:[?#]|$)/i.test(url) || /\/v\/t50\./i.test(url)
          : /\.(?:jpe?g|png|webp|avif)(?:[?#]|$)/i.test(url);
      })
      .map(entry => entry.name)
      .reverse();

    if (!isVideo) return Array.from(new Set(rawEntries));
    const complete = rawEntries.filter(url => !isLikelyMediaSegment(url));
    const stripped = rawEntries
      .filter(isLikelyMediaSegment)
      .map(stripMediaRangeParams)
      .filter(url => url && !isLikelyMediaSegment(url));
    return Array.from(new Set([...complete, ...stripped]));
  }

  function inspectedPostToBundle(post) {
    if (!post || !Array.isArray(post.items) || !post.items.length) return null;
    return {
      postUrl: post.postUrl || "",
      shortcode: post.shortcode || "",
      pk: post.pk || "",
      username: post.username || "",
      takenAt: post.takenAt || "",
      caption: post.caption || "",
      items: post.items.map(item => {
        const formats = Array.isArray(item.formats) ? item.formats : [];
        const entry = {
          kind: item.kind === "video" ? "video" : "image",
          urls: formats.map(f => f.videoUrl).filter(Boolean)
        };
        const audioUrl = formats.find(f => f.audioUrl)?.audioUrl;
        if (audioUrl) entry.audioUrl = audioUrl;
        return entry;
      })
    };
  }

  async function inspectPostViaRust(inputOrShortcode, seedPayloadJson = null) {
    const invokeFn = getInvoke();
    const raw = String(inputOrShortcode || "").trim();
    if (typeof invokeFn !== "function" || (!raw && !seedPayloadJson)) return null;
    try {
      return await invokeFn("inspect_instagram_post", {
        url: raw,
        seedPayloadJson: seedPayloadJson || null
      });
    } catch {
      return null;
    }
  }

  function extractCaptionFromDom(media) {
    const container = media.closest("article, [role=dialog], main, section") || document;
    let username = "";
    const links = Array.from(container.querySelectorAll("a[href^='/']"));
    for (const link of links) {
      const href = link.getAttribute("href") || "";
      const match = href.match(/^\/([A-Za-z0-9._]+)\/?$/);
      if (match && !/^(?:explore|reels?|direct|accounts|stories|p|tv)$/i.test(match[1])) {
        username = match[1];
        break;
      }
    }

    let caption = "";
    const captionCandidates = [
      container.querySelector("[data-ignow-caption]"),
      ...Array.from(container.querySelectorAll("[data-testid='post-comment-root'] span[dir='auto'], h1, span[dir='auto']"))
    ].filter(node => node && !node.closest("[role='presentation'], header, nav, button, [role='button']"));
    for (const node of captionCandidates) {
      const text = node.textContent?.trim() || "";
      if (text && text !== username && text.length > 1) {
        caption = text;
        break;
      }
    }
    if (!caption) {
      const alt = container.querySelector("img[alt]")?.getAttribute("alt")?.trim() || "";
      if (alt && !/^(?:Photo|Image|Video) by /i.test(alt)) {
        caption = alt;
      } else {
        caption = document.querySelector("meta[property='og:description']")?.content?.trim() || "";
      }
    }
    return { username: sanitizeSegment(username), caption };
  }

  function urlBasenameToken(url) {
    try {
      return new URL(String(url || "")).pathname.split("/").pop()?.toLowerCase() || "";
    } catch {
      return "";
    }
  }

  function hasCarouselInDom(media) {
    const container = media?.closest?.("article, [role=dialog], [data-ignow-media-stage]") || null;
    if (!container) return false;
    if (container.querySelector("[aria-label*='Next' i], [aria-label*='Go Back' i]")) return true;
    const ul = container.querySelector("ul");
    return Boolean(ul && ul.querySelectorAll("li").length > 1);
  }

  function resolveSlideMatchForMedia(media, bundle) {
    const items = bundle?.items || [];
    if (!items.length) return { index: -1, item: null };
    if (items.length === 1) return { index: 0, item: items[0] };

    const directUrl = sourceUrl(media);
    const directToken = urlBasenameToken(directUrl);
    if (directUrl && !directUrl.startsWith("blob:")) {
      const byUrl = items.findIndex(item => item.urls.some(u => (
        u === directUrl || (directToken && urlBasenameToken(u) === directToken)
      )));
      if (byUrl >= 0) return { index: byUrl, item: items[byUrl] };
    }

    const postHref = postUrlForMedia(media) || window.location.href;
    const imgIdxMatch = String(postHref || "").match(/[?&]img_index=(\d+)/i);
    if (imgIdxMatch) {
      const parsed = Number(imgIdxMatch[1]) - 1;
      if (parsed >= 0 && parsed < items.length) return { index: parsed, item: items[parsed] };
    }

    const ul = media?.closest?.("ul");
    const li = media?.closest?.("li");
    if (ul && li) {
      const slideItems = Array.from(ul.children).filter(child => child.querySelector("img, video"));
      if (slideItems.length === items.length) {
        const idx = slideItems.indexOf(li);
        if (idx >= 0) return { index: idx, item: items[idx] };
      }
    }

    const isVideo = media instanceof HTMLVideoElement;
    const stage = media?.closest?.("[role='presentation'], article, [role='dialog']") || null;
    if (stage) {
      const containerRect = stage.getBoundingClientRect();
      const stageMedia = Array.from(stage.querySelectorAll(isVideo ? "video" : "img"))
        .filter(el => (el instanceof HTMLVideoElement ? isPostVideo(el) : isPostImage(el)));
      const visibleIdx = stageMedia.findIndex(el => el === media);
      if (visibleIdx >= 0 && stageMedia.length === items.filter(i => i.kind === (isVideo ? "video" : "image")).length) {
        let count = -1;
        for (let i = 0; i < items.length; i += 1) {
          if (items[i].kind === (isVideo ? "video" : "image")) {
            count += 1;
            if (count === visibleIdx) return { index: i, item: items[i] };
          }
        }
      }
      if (containerRect.width > 0) {
        const liParent = media?.closest?.("li");
        const liRect = liParent?.getBoundingClientRect();
        if (liParent && ul && liRect && liRect.width > 0) {
          const idxGuess = Math.round((liRect.left - ul.getBoundingClientRect().left) / Math.max(1, containerRect.width));
          if (idxGuess >= 0 && idxGuess < items.length && items[idxGuess].kind === (isVideo ? "video" : "image")) {
            return { index: idxGuess, item: items[idxGuess] };
          }
        }
      }
    }
    return { index: -1, item: null };
  }

  async function extractPostBundle(media) {
    flushPendingNetworkPayloads();
    const rawPostUrl = postUrlForMedia(media) || normalizeInstagramPostUrl(window.location.href) || "";
    let shortcode = shortcodeFromPostUrl(rawPostUrl);
    const fiberBundle = extractFromReactFiber(media, shortcode);
    if (!shortcode && fiberBundle?.shortcode) shortcode = fiberBundle.shortcode;
    const scriptBundle = (!fiberBundle || (shortcode && fiberBundle.shortcode !== shortcode))
      ? extractFromPageScripts(shortcode)
      : null;
    if (!shortcode && scriptBundle?.shortcode) shortcode = scriptBundle.shortcode;
    let primary = (fiberBundle && (!shortcode || fiberBundle.shortcode === shortcode))
      ? fiberBundle
      : (scriptBundle || fiberBundle || null);
    const resolvedPostUrl = rawPostUrl || (shortcode ? `https://www.instagram.com/p/${shortcode}/` : "");
    if ((!primary || (hasCarouselInDom(media) && (primary.items?.length || 0) <= 1)) && (resolvedPostUrl || shortcode)) {
      const apiBundle = inspectedPostToBundle(
        await inspectPostViaRust(resolvedPostUrl || shortcode, primary?.rawNodeJson || null)
      );
      if (apiBundle && (!primary || bundleRichnessScore(apiBundle, shortcode) > bundleRichnessScore(primary, shortcode))) {
        primary = apiBundle;
      }
    }

    const domMeta = extractCaptionFromDom(media);
    const kind = media instanceof HTMLVideoElement ? "video" : "image";
    const items = primary?.items?.length
      ? primary.items
      : [{ kind, urls: await mediaUrlCandidates(media) }];

    return {
      postUrl: resolvedPostUrl,
      shortcode: primary?.shortcode || shortcode,
      pk: primary?.pk || shortcodeToMediaId(primary?.shortcode || shortcode),
      username: primary?.username || domMeta.username,
      takenAt: primary?.takenAt || "",
      caption: primary?.caption || domMeta.caption,
      items
    };
  }

  async function resolvePlayableSources(media) {
    flushPendingNetworkPayloads();
    const directUrl = sourceUrl(media);
    const candidates = [];
    let pairedAudioUrl = "";
    let metaUsername = "";
    let metaTakenAt = "";
    let matchedSlideIndex = -1;
    let itemCount = 0;
    const addCandidate = url => {
      if (!url || candidates.includes(url)) return;
      candidates.push(url);
    };
    const isVideo = media instanceof HTMLVideoElement;
    const postUrl = postUrlForMedia(media);
    let shortcode = shortcodeFromPostUrl(postUrl);
    let bundle = extractFromReactFiber(media, shortcode) || extractFromPageScripts(shortcode);
    const targetForApi = postUrl || shortcode || (bundle?.shortcode ? `https://www.instagram.com/p/${bundle.shortcode}/` : "");
    if ((!bundle || (hasCarouselInDom(media) && (bundle.items?.length || 0) <= 1)) && targetForApi) {
      const apiBundle = inspectedPostToBundle(
        await inspectPostViaRust(targetForApi, bundle?.rawNodeJson || null)
      );
      if (apiBundle && (!bundle || bundleRichnessScore(apiBundle, shortcode) > bundleRichnessScore(bundle, shortcode))) {
        bundle = apiBundle;
      }
    }
    if (bundle) {
      if (!shortcode && bundle.shortcode) shortcode = bundle.shortcode;
      if (bundle.username) metaUsername = bundle.username;
      if (bundle.takenAt) metaTakenAt = bundle.takenAt;
      itemCount = bundle.items?.length || 0;
      const match = resolveSlideMatchForMedia(media, bundle);
      if (match.item && match.item.kind === (isVideo ? "video" : "image")) {
        matchedSlideIndex = match.index;
        match.item.urls.forEach(addCandidate);
        if (isVideo && match.item.audioUrl) pairedAudioUrl = match.item.audioUrl;
      } else if (itemCount <= 1 || isVideo) {
        for (const item of bundle.items) {
          if ((isVideo && item.kind === "video") || (!isVideo && item.kind === "image")) {
            item.urls.forEach(addCandidate);
            if (isVideo && !pairedAudioUrl && item.audioUrl) pairedAudioUrl = item.audioUrl;
            break;
          }
        }
      }
    }

    if (isVideo) {
      if (!candidates.length && targetForApi) {
        const apiBundle = inspectedPostToBundle(await inspectPostViaRust(targetForApi));
        const apiUrl = apiBundle?.items?.find(i => i.kind === "video")?.urls?.[0] || apiBundle?.items?.[0]?.urls?.[0] || "";
        addCandidate(apiUrl);
      }
      mediaUrlsFromResources(media).forEach(addCandidate);
      addCandidate(directUrl);
    } else {
      addCandidate(directUrl);
      mediaUrlsFromResources(media).forEach(addCandidate);
      if (!candidates.length && targetForApi) {
        const apiBundle = inspectedPostToBundle(await inspectPostViaRust(targetForApi));
        const apiUrl = apiBundle?.items?.find(i => i.kind === "image")?.urls?.[0] || apiBundle?.items?.[0]?.urls?.[0] || "";
        addCandidate(apiUrl);
      }
    }
    if (!metaUsername) {
      metaUsername = extractCaptionFromDom(media).username || "";
    }
    return {
      urls: candidates,
      audioUrl: pairedAudioUrl,
      username: metaUsername,
      takenAt: metaTakenAt,
      shortcode,
      matchedSlideIndex,
      itemCount
    };
  }

  async function mediaUrlCandidates(media) {
    return (await resolvePlayableSources(media)).urls;
  }

  function openDefaultBrowser(url) {
    if (!/^https?:\/\//i.test(url || "")) return;
    const invokeFn = getInvoke();
    if (typeof invokeFn === "function") {
      invokeFn("open_external_url", { url }).catch(() => {
        window.open(url, "_blank", "noopener,noreferrer");
      });
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  function showToast(message) {
    state.toast?.remove();
    const toast = document.createElement("div");
    toast.className = "ignow-toast";
    toast.setAttribute("role", "status");
    toast.textContent = message;
    document.body.appendChild(toast);
    state.toast = toast;
    window.setTimeout(() => {
      if (state.toast === toast) {
        toast.remove();
        state.toast = null;
      }
    }, 5000);
  }
  // Exposed for Rust-side evals (tray menu feedback, watchdog reports).
  window.showToast = showToast;

  async function saveBytesInApp(buffer, kind, subfolder = null, fileStem = null) {
    const invokeFn = getInvoke();
    if (typeof invokeFn !== "function") throw new Error("IG-Now native bridge is unavailable.");
    const bytes = Array.from(new Uint8Array(buffer));
    return invokeFn("save_media_bytes", {
      data: bytes,
      mediaType: kind,
      subfolder: subfolder || null,
      fileStem: fileStem || null
    });
  }

  async function downloadFromSignedInPage(url, kind, subfolder = null, fileStem = null) {
    const response = await fetch(url, {
      credentials: "include",
      cache: "no-store"
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") || "";
    if (/text\/html|application\/json/i.test(contentType)) {
      throw new Error(`Instagram returned ${contentType} instead of media.`);
    }
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength) throw new Error("Instagram returned an empty media response.");
    return saveBytesInApp(buffer, kind, subfolder, fileStem);
  }

  async function saveMediaSources(sources, kind, referer, subfolder = null, fileStem = null, audioUrl = null) {
    const invokeFn = getInvoke();
    if (typeof invokeFn !== "function") {
      throw new Error("IG-Now native bridge is unavailable.");
    }
    const cookies = String(document.cookie || "");
    const userAgent = String(navigator.userAgent || "");
    for (const source of sources) {
      if (/^https?:\/\//i.test(source)) {
        try {
          return await invokeFn("download_media", {
            url: source,
            mediaType: kind,
            referer,
            subfolder: subfolder || null,
            fileStem: fileStem || null,
            cookies: cookies || null,
            userAgent: userAgent || null,
            audioUrl: (kind === "video" && audioUrl) ? audioUrl : null
          });
        } catch (error) {
          console.warn("IG-Now native URL media download failed; trying the next source:", error);
        }
      }
      try {
        return await downloadFromSignedInPage(source, kind, subfolder, fileStem);
      } catch (error) {
        console.warn("IG-Now signed-in media save failed; trying the next source:", error);
      }
    }
    return "";
  }

  async function saveMedia(media, options = {}) {
    const kind = options.kind || (media instanceof HTMLVideoElement ? "video" : "image");
    const postUrl = postUrlForMedia(media);
    const referer = postUrl || "https://www.instagram.com/";
    if (!options.quiet) {
      showToast(kind === "video" ? "Downloading video..." : "Saving image...");
    }

    let sources = Array.isArray(options.urls) && options.urls.length ? options.urls : null;
    let audioUrl = options.audioUrl || null;
    let matchedSlideIndex = -1;
    let itemCount = 0;
    let meta = {
      username: options.username || "",
      takenAt: options.takenAt || "",
      shortcode: options.shortcode || shortcodeFromPostUrl(postUrl)
    };
    if (!sources) {
      const resolved = await resolvePlayableSources(media);
      sources = resolved.urls;
      if (!audioUrl) audioUrl = resolved.audioUrl || null;
      matchedSlideIndex = Number.isInteger(resolved.matchedSlideIndex) ? resolved.matchedSlideIndex : -1;
      itemCount = Number(resolved.itemCount) || 0;
      meta = {
        username: meta.username || resolved.username || "",
        takenAt: meta.takenAt || resolved.takenAt || "",
        shortcode: meta.shortcode || resolved.shortcode || ""
      };
    } else if (!meta.username) {
      const domMeta = extractCaptionFromDom(media);
      meta.username = domMeta.username || "";
    }
    const resolvedPostUrl = postUrl
      || (meta.shortcode ? `https://www.instagram.com/p/${meta.shortcode}/` : "")
      || window.location.href;
    if (!sources.length) {
      if (!options.quiet) {
        showToast("Opening IG-Now Downloader...");
        openNativeDownloader(resolvedPostUrl, media);
      }
      return "";
    }

    let fileStem = options.fileStem || buildSourceFileStem(meta.username, meta.takenAt, meta.shortcode);
    if (!options.fileStem && matchedSlideIndex > 0 && itemCount > 1) {
      const slideNum = itemCount >= 10
        ? String(matchedSlideIndex + 1).padStart(2, "0")
        : String(matchedSlideIndex + 1);
      fileStem = `${fileStem}-slide-${slideNum}`;
    }

    try {
      const savedPath = await saveMediaSources(
        sources,
        kind,
        postUrl || resolvedPostUrl || "https://www.instagram.com/",
        options.subfolder || null,
        fileStem,
        audioUrl
      );
      if (savedPath) {
        if (!options.quiet) showToast(`Saved ${kind} to ${savedPath}`);
        return savedPath;
      }
    } catch (error) {
      console.warn("IG-Now media save failed:", error);
    }

    if (!options.quiet) {
      showToast("Opening IG-Now Downloader...");
      openNativeDownloader(resolvedPostUrl, media);
    }
    return "";
  }

  async function savePostBundle(media) {
    const invokeFn = getInvoke();
    if (typeof invokeFn !== "function") {
      showToast("IG-Now native download bridge is unavailable.");
      return null;
    }
    showToast("Preparing post download...");
    flushPendingNetworkPayloads();
    const rawPostUrl = postUrlForMedia(media) || normalizeInstagramPostUrl(window.location.href) || "";
    const shortcode = shortcodeFromPostUrl(rawPostUrl);
    const seedBundle = extractFromReactFiber(media, shortcode) || extractFromPageScripts(shortcode);
    const resolvedUrl = rawPostUrl || (seedBundle?.shortcode ? `https://www.instagram.com/p/${seedBundle.shortcode}/` : "");
    const seedPayloadJson = rawNodePayloadForTarget(resolvedUrl, media, seedBundle);
    const domMeta = extractCaptionFromDom(media);
    let post;
    try {
      post = await invokeFn("inspect_instagram_post", {
        url: resolvedUrl || shortcode || "",
        seedPayloadJson: seedPayloadJson || null
      });
    } catch (error) {
      showToast(error?.message || "Could not inspect this post.");
      return null;
    }
    if (!post || !Array.isArray(post.items) || !post.items.length) {
      showToast("Could not download media or caption for this post.");
      return null;
    }
    try {
      const result = await invokeFn("download_post_selection", {
        post,
        itemIndex: 0,
        formatId: null,
        mode: "bundle",
        customCaption: post.caption || domMeta.caption || null
      });
      const savedCount = result?.savedPaths?.length || 0;
      const subfolder = result?.subfolder || "";
      const doneMsg = `Saved post (${savedCount}/${post.items.length} media${result?.captionPath ? " + caption.txt" : ""}) to Downloads/IG-Now${subfolder ? "/" + subfolder : ""}`;
      showToast(result?.warning ? `${doneMsg} (${result.warning})` : doneMsg);
      return result;
    } catch (error) {
      showToast(error?.message || "Could not download media or caption for this post.");
      return null;
    }
  }

  async function downloadPostByUrl(postUrlOrShortcode, mode = "bundle", onStatus) {
    const invokeFn = getInvoke();
    const input = String(postUrlOrShortcode || "").trim();
    if (!input) {
      const msg = "Paste an Instagram post or Reel URL first.";
      if (onStatus) onStatus(msg);
      showToast(msg);
      return null;
    }
    if (typeof invokeFn !== "function") {
      const msg = "IG-Now native download bridge is unavailable.";
      if (onStatus) onStatus(msg);
      showToast(msg);
      return null;
    }
    if (onStatus) onStatus("Inspecting post via IG-Now Rust engine...");
    const post = await inspectPostViaRust(input, null);
    if (!post || !post.items?.length) {
      const msg = "Could not resolve media for that URL. Ensure you are signed in and the link is valid.";
      if (onStatus) onStatus(msg);
      showToast(msg);
      return null;
    }
    const targetMode = mode === "single" ? "single" : "bundle";
    try {
      const result = await invokeFn("download_post_selection", {
        post,
        itemIndex: 0,
        formatId: null,
        mode: targetMode,
        customCaption: post.caption || null
      });
      const baseMsg = targetMode === "single"
        ? `Saved ${result?.savedPaths?.[0] || "file"}`
        : `Saved post (${result?.savedPaths?.length || 0}/${post.items.length} media${result?.captionPath ? " + caption.txt" : ""}) to Downloads/IG-Now${result?.subfolder ? "/" + result.subfolder : ""}`;
      const msg = `${baseMsg}${result?.warning ? ` (${result.warning})` : ""}`;
      if (onStatus) onStatus(msg);
      showToast(msg);
      return result;
    } catch (error) {
      const msg = error?.message || "Could not download media for this post.";
      if (onStatus) onStatus(msg);
      showToast(msg);
      return null;
    }
  }

  function pickActiveFeedMedia() {
    if (state.activeVideo && state.activeVideo.isConnected && isVisible(state.activeVideo)) {
      const vr = state.activeVideo.getBoundingClientRect();
      if (vr.bottom > 40 && vr.top < window.innerHeight - 40) return state.activeVideo;
    }
    const candidates = Array.from(document.querySelectorAll("video, img")).filter(el => (
      el instanceof HTMLVideoElement ? isPostVideo(el) : isPostImage(el)
    ));
    if (!candidates.length) return null;
    const viewMid = window.innerHeight / 2;
    let best = candidates[0];
    let bestScore = -Infinity;
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      const visibleH = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
      const dist = Math.abs((r.top + r.height / 2) - viewMid);
      const score = (visibleH > 40 ? 100000 : 0) + visibleH - dist;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  function rawNodePayloadForTarget(initialUrl, targetMedia, preMatchedBundle = undefined) {
    const code = shortcodeFromPostUrl(initialUrl);
    if (code && state.rawNodeCache.has(code)) {
      const cached = state.rawNodeCache.get(code);
      return typeof cached === "string" ? cached : (cached?.rawNodeJson || "");
    }
    if (preMatchedBundle !== undefined) {
      return preMatchedBundle?.rawNodeJson || "";
    }
    if (targetMedia) {
      const bundle = extractFromReactFiber(targetMedia, code);
      if (bundle?.rawNodeJson) return bundle.rawNodeJson;
    }
    return "";
  }

  async function openNativeDownloader(initialUrl = "", targetMedia = null) {
    flushPendingNetworkPayloads();
    closeMenu();
    const pagePostUrl = normalizeInstagramPostUrl(window.location.href) || "";
    const resolvedTarget = targetMedia || (!initialUrl ? pickActiveFeedMedia() : null);
    let detectedUrl = normalizeInstagramPostUrl(initialUrl)
      || (!targetMedia && pagePostUrl ? pagePostUrl : "")
      || (resolvedTarget ? postUrlForMedia(resolvedTarget) : "")
      || pagePostUrl
      || "";
    const codeHint = shortcodeFromPostUrl(detectedUrl);
    const cachedBundle = codeHint ? state.mediaCache.get(codeHint) : null;
    const matchedBundle = isBundleRichForTarget(cachedBundle, codeHint, detectedUrl)
      ? cachedBundle
      : (resolvedTarget
        ? (extractFromReactFiber(resolvedTarget, codeHint) || cachedBundle || null)
        : (cachedBundle || null));
    const payloadJson = rawNodePayloadForTarget(detectedUrl, resolvedTarget, matchedBundle);
    if (!shortcodeFromPostUrl(detectedUrl) && payloadJson) {
      try {
        const parsed = JSON.parse(payloadJson);
        const recoveredCode = sanitizeSegment(
          parsed?.code
          || parsed?.shortcode
          || mediaIdToShortcode(parsed?.pk || parsed?.id || "")
          || ""
        );
        if (recoveredCode) detectedUrl = `https://www.instagram.com/p/${recoveredCode}/`;
      } catch {
        // Leave detectedUrl empty if seed payload is non-JSON.
      }
    }
    const slideMatch = resolvedTarget && matchedBundle
      ? resolveSlideMatchForMedia(resolvedTarget, matchedBundle)
      : { index: -1, item: null };
    const rawHintSrc = resolvedTarget ? sourceUrl(resolvedTarget) : "";
    const slideHint = rawHintSrc && !rawHintSrc.startsWith("blob:") ? rawHintSrc : "";
    const slideIndex = slideMatch.index >= 0 ? slideMatch.index : null;
    const invokeFn = getInvoke();
    if (typeof invokeFn !== "function") {
      showToast("IG-Now Downloader native bridge is unavailable.");
      return false;
    }
    try {
      await invokeFn("open_downloader_window", {
        url: detectedUrl || null,
        payloadJson: payloadJson || null,
        slideIndex,
        slideHint: slideHint || null
      });
      return true;
    } catch (error) {
      console.warn("IG-Now could not open Downloader window:", error);
      showToast("Could not open IG-Now Downloader window.");
      return false;
    }
  }

  async function probePostForDownloader(requestId, targetUrl) {
    flushPendingNetworkPayloads();
    const invokeFn = getInvoke();
    if (!requestId || typeof invokeFn !== "function") return false;
    let payloadJson = "";
    const code = shortcodeFromPostUrl(targetUrl);
    if (code && state.rawNodeCache.has(code)) {
      const cached = state.rawNodeCache.get(code);
      if (isBundleRichForTarget(cached, code, targetUrl)) {
        payloadJson = typeof cached === "string" ? cached : (cached?.rawNodeJson || "");
      }
    }
    if (!payloadJson && typeof fetch === "function") {
      const headers = instagramApiHeaders();
      const mediaId = code ? shortcodeToMediaId(code) : "";
      const timeoutSignal = () => (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(4500)
        : undefined);
      const tasks = [];
      if (mediaId) {
        tasks.push((async () => {
          const infoRes = await fetch(`https://www.instagram.com/api/v1/media/${mediaId}/info/`, {
            credentials: "include",
            headers,
            signal: timeoutSignal()
          });
          if (!infoRes.ok) return null;
          const infoText = await infoRes.text();
          const bundle = extractBundlesFromJsonText(infoText, code);
          return bundle ? { text: infoText, score: bundleRichnessScore(bundle, code) } : null;
        })().catch(() => null));
      }
      if (code) {
        tasks.push((async () => {
          const csrf = getCookieValue("csrftoken");
          const form = new URLSearchParams({
            variables: JSON.stringify({ shortcode: code }),
            doc_id: "8845758582119845"
          });
          const postHeaders = { ...headers, "Content-Type": "application/x-www-form-urlencoded" };
          if (csrf) postHeaders["X-CSRFToken"] = csrf;
          const gqlRes = await fetch("https://www.instagram.com/api/graphql", {
            method: "POST",
            credentials: "include",
            headers: postHeaders,
            body: form.toString(),
            signal: timeoutSignal()
          });
          if (!gqlRes.ok) return null;
          const gqlText = await gqlRes.text();
          const bundle = extractBundlesFromJsonText(gqlText, code);
          return bundle ? { text: gqlText, score: bundleRichnessScore(bundle, code) } : null;
        })().catch(() => null));
      }
      if (tasks.length) {
        const results = await Promise.all(tasks);
        let best = null;
        for (const r of results) {
          if (r && (!best || r.score > best.score)) best = r;
        }
        if (best) payloadJson = best.text;
      }
      if (!payloadJson && code && state.rawNodeCache.has(code)) {
        const cached = state.rawNodeCache.get(code);
        payloadJson = typeof cached === "string" ? cached : (cached?.rawNodeJson || "");
      }
    }
    try {
      await invokeFn("submit_downloader_probe", {
        requestId,
        payloadJson: payloadJson || ""
      });
      return true;
    } catch {
      return false;
    }
  }

  async function copyTextReliable(text) {
    const value = String(text || "");
    if (!value) return false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {
      // Fall through to execCommand fallback when WebView transient activation expired.
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = Boolean(document.execCommand?.("copy"));
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  async function copyCaptionText(media) {
    const bundle = await extractPostBundle(media);
    if (!bundle.caption) {
      showToast("No caption text found on this post.");
      return false;
    }
    if (await copyTextReliable(bundle.caption)) {
      showToast("Copied post caption to clipboard.");
      return true;
    }
    showToast("Could not access clipboard for caption text.");
    return false;
  }

  async function openMediaInBrowser(media) {
    const isVideo = media instanceof HTMLVideoElement;
    const postUrl = postUrlForMedia(media);
    if (postUrl) {
      openDefaultBrowser(postUrl);
      return;
    }
    const fiberBundle = extractFromReactFiber(media, "") || extractFromPageScripts("");
    if (fiberBundle?.shortcode) {
      openDefaultBrowser(`https://www.instagram.com/p/${fiberBundle.shortcode}/`);
      return;
    }
    const currentReelUrl = normalizeInstagramPostUrl(window.location.href);
    if (currentReelUrl) {
      openDefaultBrowser(currentReelUrl);
      return;
    }
    const candidates = await mediaUrlCandidates(media);
    const httpMediaUrl = candidates.find(u => /^https?:\/\//i.test(u || ""));
    if (httpMediaUrl) {
      openDefaultBrowser(httpMediaUrl);
      return;
    }
    showToast(`IG-Now could not resolve the exact ${isVideo ? "video " : ""}post link.`);
  }

  function closeMenu(restoreFocus = true) {
    const prev = state.menu;
    if (!prev) return;
    const returnFocus = prev.__ignowPrevFocus;
    const shouldRestore = restoreFocus && document.activeElement && prev.contains(document.activeElement);
    prev.remove();
    state.menu = null;
    if (shouldRestore && returnFocus && typeof returnFocus.focus === "function" && returnFocus.isConnected) {
      try { returnFocus.focus({ preventScroll: true }); } catch {
        try { returnFocus.focus(); } catch {}
      }
    }
  }

  function showMenu(items, x, y) {
    const prevFocus = document.activeElement;
    closeMenu(false);
    const menu = document.createElement("div");
    menu.className = "ignow-media-menu";
    menu.setAttribute("role", "menu");
    menu.__ignowPrevFocus = prevFocus;
    ["pointerdown", "mousedown", "mouseup", "pointerup", "dblclick"].forEach(type => {
      menu.addEventListener(type, event => event.stopPropagation());
    });
    menu.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopPropagation();
    });
    items.forEach(({ label, action, divider }) => {
      if (divider) {
        const sep = document.createElement("div");
        sep.className = "ignow-media-menu__divider";
        menu.appendChild(sep);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.textContent = label;
      button.addEventListener("click", async event => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const menuPrevFocus = state.menu?.__ignowPrevFocus || null;
        closeMenu(false);
        try {
          await action(menuPrevFocus);
        } catch (err) {
          console.warn("IG-Now context menu action failed:", err);
          showToast(err?.message || "IG-Now menu action failed.");
        }
        if (!state.viewer && !state.menu && menuPrevFocus && typeof menuPrevFocus.focus === "function" && menuPrevFocus.isConnected) {
          try { menuPrevFocus.focus({ preventScroll: true }); } catch {
            try { menuPrevFocus.focus(); } catch {}
          }
        }
      });
      menu.appendChild(button);
    });
    menu.addEventListener("keydown", event => {
      const btns = Array.from(menu.querySelectorAll("button[role='menuitem']"));
      if (!btns.length) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const curIdx = btns.indexOf(document.activeElement);
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + btns.length) % btns.length;
        btns[nextIdx].focus();
      }
    });
    menu.style.left = `${Math.max(8, x)}px`;
    menu.style.top = `${Math.max(8, y)}px`;
    document.body.appendChild(menu);
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
    state.menu = menu;
    const firstBtn = menu.querySelector("button[role='menuitem']");
    if (firstBtn) {
      try { firstBtn.focus({ preventScroll: true }); } catch {
        try { firstBtn.focus(); } catch {}
      }
    }
  }

  function updateViewerTransform() {
    if (!state.viewer) return;
    const { image, zoomInput, zoomLabel, scale, offsetX, offsetY } = state.viewer;
    image.style.transform = `translate(calc(-50% + ${offsetX}px), calc(-50% + ${offsetY}px)) scale(${scale})`;
    const pctNum = String(Math.round(scale * 100));
    if (pctNum !== state.viewer.lastZoomPct) {
      state.viewer.lastZoomPct = pctNum;
      zoomInput.value = pctNum;
      zoomLabel.textContent = `${pctNum}%`;
    }
  }

  function setViewerScale(scale) {
    if (!state.viewer) return;
    state.viewer.scale = Math.max(0.1, Math.min(4, scale));
    updateViewerTransform();
  }

  function fitViewer() {
    if (!state.viewer || !state.viewer.image.naturalWidth || !state.viewer.image.naturalHeight) return;
    const vw = state.viewer.viewport.clientWidth;
    const vh = state.viewer.viewport.clientHeight;
    if ((vw <= 32 || vh <= 32) && !state.viewer.fitRetried) {
      state.viewer.fitRetried = true;
      const schedule = typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame.bind(window)
        : fn => window.setTimeout(fn, 16);
      const viewerRef = state.viewer;
      schedule(() => {
        if (state.viewer === viewerRef) fitViewer();
      });
      return;
    }
    const fitScale = (vw <= 32 || vh <= 32)
      ? 1
      : Math.max(
        0.1,
        Math.min(
          4,
          Math.max(1, vw - 32) / state.viewer.image.naturalWidth,
          Math.max(1, vh - 32) / state.viewer.image.naturalHeight
        )
      );
    state.viewer.fitScale = fitScale;
    state.viewer.scale = fitScale;
    state.viewer.offsetX = 0;
    state.viewer.offsetY = 0;
    state.viewer.image.style.opacity = "1";
    updateViewerTransform();
  }

  function closeViewer() {
    const current = state.viewer;
    if (!current) return;
    current.cancelPan?.();
    current.overlay.remove();
    state.viewer = null;
    const prevFocus = current.previousFocus;
    if (prevFocus && typeof prevFocus.focus === "function" && prevFocus.isConnected) {
      try { prevFocus.focus({ preventScroll: true }); } catch {
        try { prevFocus.focus(); } catch {}
      }
    }
  }

  let windowResizeDebounceTimer = null;
  window.addEventListener("resize", () => {
    if (windowResizeDebounceTimer !== null) window.clearTimeout(windowResizeDebounceTimer);
    windowResizeDebounceTimer = window.setTimeout(() => {
      windowResizeDebounceTimer = null;
      if (state.viewer && Math.abs(state.viewer.scale - state.viewer.fitScale) < 0.02) fitViewer();
      installSidebarBackButton(true);
    }, 100);
  }, { passive: true });

  function showViewer(image, restoreFocusTarget) {
    closeViewer();
    closeMenu(false);
    const previousFocus = restoreFocusTarget || document.activeElement;
    const overlay = document.createElement("div");
    overlay.className = "ignow-media-viewer";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Image viewer");
    const panel = document.createElement("section");
    panel.className = "ignow-media-viewer__panel";
    const toolbar = document.createElement("div");
    toolbar.className = "ignow-media-viewer__toolbar";

    const saveButton = document.createElement("button");
    saveButton.type = "button";
    saveButton.textContent = "Save";
    saveButton.addEventListener("click", () => saveMedia(image));

    const savePostButton = document.createElement("button");
    savePostButton.type = "button";
    savePostButton.textContent = "Download Post";
    savePostButton.addEventListener("click", () => savePostBundle(image));

    const zoomOut = document.createElement("button");
    zoomOut.type = "button";
    zoomOut.textContent = "-";
    zoomOut.setAttribute("aria-label", "Zoom out");
    zoomOut.addEventListener("click", () => setViewerScale((state.viewer?.scale || 1) - 0.1));

    const zoomInput = document.createElement("input");
    zoomInput.className = "ignow-media-viewer__zoom";
    zoomInput.type = "range";
    zoomInput.min = "10";
    zoomInput.max = "400";
    zoomInput.value = "100";
    zoomInput.setAttribute("aria-label", "Image zoom");
    zoomInput.addEventListener("input", () => setViewerScale(Number(zoomInput.value) / 100));

    const zoomLabel = document.createElement("span");
    zoomLabel.className = "ignow-media-viewer__zoom-label";
    zoomLabel.textContent = "100%";

    const zoomIn = document.createElement("button");
    zoomIn.type = "button";
    zoomIn.textContent = "+";
    zoomIn.setAttribute("aria-label", "Zoom in");
    zoomIn.addEventListener("click", () => setViewerScale((state.viewer?.scale || 1) + 0.1));

    const reset = document.createElement("button");
    reset.type = "button";
    reset.textContent = "Fit";
    reset.addEventListener("click", fitViewer);

    const close = document.createElement("button");
    close.className = "ignow-media-viewer__close";
    close.type = "button";
    close.textContent = "\u00D7";
    close.setAttribute("aria-label", "Close image viewer");
    close.addEventListener("click", closeViewer);

    toolbar.append(saveButton, savePostButton, zoomOut, zoomInput, zoomLabel, zoomIn, reset, close);

    const viewport = document.createElement("div");
    viewport.className = "ignow-media-viewer__viewport";
    const enlarged = document.createElement("img");
    enlarged.className = "ignow-media-viewer__image";
    if (image.referrerPolicy) enlarged.referrerPolicy = image.referrerPolicy;
    if (image.crossOrigin) enlarged.crossOrigin = image.crossOrigin;
    let triedFallbackSrc = false;
    enlarged.addEventListener("error", () => {
      if (state.viewer?.image !== enlarged) return;
      const fallbackSrc = image.currentSrc || image.getAttribute("src") || "";
      if (!triedFallbackSrc && fallbackSrc && fallbackSrc !== enlarged.src) {
        triedFallbackSrc = true;
        enlarged.src = fallbackSrc;
        return;
      }
      enlarged.style.opacity = "1";
      showToast("Could not load full image.");
    });
    enlarged.src = sourceUrl(image) || image.currentSrc || image.src || "";
    enlarged.alt = image.alt || "Instagram image";
    enlarged.draggable = false;
    viewport.appendChild(enlarged);
    panel.append(toolbar, viewport);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    state.viewer = {
      overlay,
      viewport,
      image: enlarged,
      zoomInput,
      zoomLabel,
      previousFocus,
      scale: 1,
      fitScale: 1,
      fitRetried: false,
      offsetX: 0,
      offsetY: 0,
      lastZoomPct: "",
      cancelPan: null
    };
    updateViewerTransform();
    enlarged.addEventListener("load", () => {
      if (state.viewer?.image === enlarged) fitViewer();
    }, { once: true });
    if (enlarged.complete && enlarged.naturalWidth > 0) {
      fitViewer();
    } else if (typeof enlarged.decode === "function") {
      enlarged.decode().then(() => {
        if (state.viewer?.image === enlarged) fitViewer();
      }).catch(() => {});
    }

    let sawPointerDown = false;
    let backdropPointerDown = false;
    overlay.addEventListener("pointerdown", event => {
      sawPointerDown = true;
      backdropPointerDown = event.target === overlay;
      event.stopPropagation();
    });
    ["mousedown", "mouseup", "pointerup", "dblclick"].forEach(type => {
      overlay.addEventListener(type, event => event.stopPropagation());
    });
    overlay.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopPropagation();
    });
    overlay.addEventListener("wheel", event => {
      event.preventDefault();
      event.stopPropagation();
    }, { passive: false });
    overlay.addEventListener("click", event => {
      event.stopPropagation();
      const shouldClose = event.target === overlay && (!sawPointerDown || backdropPointerDown);
      sawPointerDown = false;
      backdropPointerDown = false;
      if (shouldClose) closeViewer();
    });
    overlay.addEventListener("keydown", event => {
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        panel.querySelectorAll("button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])")
      ).filter(el => !el.closest("[hidden]"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !overlay.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !overlay.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    });
    viewport.addEventListener("wheel", event => {
      event.preventDefault();
      event.stopPropagation();
      if (!event.deltaY) return;
      setViewerScale((state.viewer?.scale || 1) + (event.deltaY < 0 ? 0.1 : -0.1));
    }, { passive: false });

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let panRafId = null;
    let pendingPanX = 0;
    let pendingPanY = 0;
    const schedulePanFrame = typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame.bind(window)
      : fn => window.setTimeout(fn, 16);
    const cancelPanFrame = typeof window.cancelAnimationFrame === "function"
      ? window.cancelAnimationFrame.bind(window)
      : window.clearTimeout.bind(window);
    const flushPan = () => {
      panRafId = null;
      if (!state.viewer) return;
      state.viewer.offsetX = pendingPanX - startX;
      state.viewer.offsetY = pendingPanY - startY;
      updateViewerTransform();
    };
    const cancelPan = () => {
      if (panRafId !== null) {
        cancelPanFrame(panRafId);
        panRafId = null;
      }
    };
    state.viewer.cancelPan = cancelPan;
    const stopDrag = event => {
      if (!dragging) return;
      dragging = false;
      if (panRafId !== null) {
        cancelPan();
        flushPan();
      }
      if (event?.pointerId !== undefined) {
        try { viewport.releasePointerCapture?.(event.pointerId); } catch {}
      }
    };
    viewport.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !state.viewer) return;
      dragging = true;
      startX = event.clientX - state.viewer.offsetX;
      startY = event.clientY - state.viewer.offsetY;
      pendingPanX = event.clientX;
      pendingPanY = event.clientY;
      try { viewport.setPointerCapture?.(event.pointerId); } catch {}
    });
    viewport.addEventListener("pointermove", event => {
      if (!dragging || !state.viewer) return;
      pendingPanX = event.clientX;
      pendingPanY = event.clientY;
      if (panRafId === null) {
        panRafId = schedulePanFrame(flushPan);
      }
    });
    viewport.addEventListener("pointerup", stopDrag);
    viewport.addEventListener("pointercancel", event => {
      dragging = false;
      cancelPan();
      if (event?.pointerId !== undefined) {
        try { viewport.releasePointerCapture?.(event.pointerId); } catch {}
      }
    });
    viewport.addEventListener("lostpointercapture", () => {
      dragging = false;
      cancelPan();
    });
    try { close.focus({ preventScroll: true }); } catch {
      try { close.focus(); } catch {}
    }
  }

  function isMoreControl(element) {
    if (!(element instanceof Element)) return false;
    if (element.closest(".ignow-sidebar-refresh, .ignow-sidebar-back, .ignow-sidebar-forward, .ignow-sidebar-downloader, .ignow-video-controls")) return false;
    const aria = `${element.getAttribute("aria-label") || ""} ${element.getAttribute("title") || ""}`.trim();
    if (/^(?:more|settings|options)$/i.test(aria)) return true;
    const svgAria = element.querySelector("svg[aria-label]")?.getAttribute("aria-label") || "";
    const svgTitle = element.querySelector("svg title")?.textContent?.trim() || "";
    if (/^(?:more|settings|options)$/i.test(svgAria.trim()) || /^(?:more|settings|options)$/i.test(svgTitle)) return true;

    const leafTexts = Array.from(element.querySelectorAll("span, div"))
      .filter(node => !node.closest("svg") && node.children.length === 0)
      .map(node => node.textContent?.trim() || "")
      .filter(Boolean);
    if (leafTexts.some(t => /^more$/i.test(t))) return true;

    const fullText = Array.from(element.childNodes)
      .filter(n => n.nodeType === 3 || (n instanceof Element && !n.matches("svg")))
      .map(n => n.textContent?.trim() || "")
      .join(" ")
      .trim();
    if (/^more$/i.test(fullText)) return true;

    const svg = element.querySelector("svg");
    if (svg) {
      const lines = svg.querySelectorAll("line, path");
      const rect = element.getBoundingClientRect();
      if (lines.length === 3 && rect.height > 0 && rect.top >= window.innerHeight * 0.5
        && !/meta|threads|create|home|search|explore|reels|messages|notifications/i.test(element.textContent || "")) {
        return true;
      }
    }
    return false;
  }

  function findSidebarContainer() {
    const isRail = element => {
      const rect = element.getBoundingClientRect();
      return rect.width >= 44 && rect.width <= 360 && rect.left <= 60 && rect.height >= 240;
    };
    const navs = Array.from(document.querySelectorAll("nav, [role='navigation'], [data-ignow-sidebar]"));
    const nav = navs.find(isRail);
    if (nav) return nav;
    // Instagram's sidebar can be plain divs, with the footer as the only nav.
    for (const home of document.querySelectorAll("a[href='/']")) {
      if (home.closest("main, article, [role='dialog']")) continue;
      let rail = null;
      for (let el = home.parentElement; el && el !== document.body; el = el.parentElement) {
        if (isRail(el)) rail = el;
        else if (rail) break;
      }
      if (rail) return rail;
    }
    return navs[0] || null;
  }

  function findSidebarMoreRow() {
    const candidates = Array.from(document.querySelectorAll("a, button, [role='button'], [role='link']"))
      .filter(el => {
        if (el.closest("main, article, [role='dialog'], .ignow-sidebar-refresh, .ignow-sidebar-back, .ignow-sidebar-forward, .ignow-sidebar-downloader, .ignow-video-controls")) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          return Boolean(el.closest("nav, [role='navigation'], [data-ignow-sidebar]"));
        }
        return rect.left >= 0 && rect.left <= 120 && rect.width <= 320 && rect.top >= window.innerHeight * 0.35;
      });
    const match = candidates.find(isMoreControl);
    if (!match) return null;

    let row = match;
    for (let i = 0; i < 6 && row.parentElement && row.parentElement !== document.body; i += 1) {
      const parent = row.parentElement;
      const interactiveCount = parent.querySelectorAll("a, button, [role='button'], [role='link']").length;
      if (interactiveCount > 1) break;
      const rect = parent.getBoundingClientRect();
      if (rect.height > 76) break;
      row = parent;
    }
    return { control: match, row };
  }

  function recordNavUrl(url, replace = false) {
    const normalized = String(url || window.location.href);
    if (!normalized) return;
    if (replace) {
      state.navHistory[state.navIndex] = normalized;
    } else if (state.navHistory[state.navIndex] !== normalized) {
      state.navHistory = state.navHistory.slice(0, state.navIndex + 1);
      state.navHistory.push(normalized);
      if (state.navHistory.length > 60) state.navHistory.shift();
      state.navIndex = state.navHistory.length - 1;
    }
    updateSidebarBackButtonState();
  }

  function canGoBack() {
    return Boolean(
      state.viewer
      || state.menu
      || state.navIndex > 0
    );
  }

  function canGoForward() {
    return state.navIndex < state.navHistory.length - 1;
  }

  let sidebarBtnCache = { refresh: null, back: null, fwd: null, dl: null };
  let lastSidebarDisabledState = { back: "", fwd: "" };

  function updateSidebarBackButtonState() {
    if (!sidebarBtnCache.back?.isConnected) sidebarBtnCache.back = document.querySelector(".ignow-sidebar-back");
    if (!sidebarBtnCache.fwd?.isConnected) sidebarBtnCache.fwd = document.querySelector(".ignow-sidebar-forward");
    const backVal = canGoBack() ? "false" : "true";
    if (sidebarBtnCache.back && lastSidebarDisabledState.back !== backVal) {
      lastSidebarDisabledState.back = backVal;
      sidebarBtnCache.back.setAttribute("aria-disabled", backVal);
    }
    const fwdVal = canGoForward() ? "false" : "true";
    if (sidebarBtnCache.fwd && lastSidebarDisabledState.fwd !== fwdVal) {
      lastSidebarDisabledState.fwd = fwdVal;
      sidebarBtnCache.fwd.setAttribute("aria-disabled", fwdVal);
    }
  }

  function navigateBack() {
    if (state.viewer) {
      closeViewer();
      updateSidebarBackButtonState();
      return true;
    }
    if (state.menu) {
      closeMenu();
      updateSidebarBackButtonState();
      return true;
    }
    if (state.navIndex > 0) {
      state.navIndex -= 1;
      if (window.history.length > 1) {
        window.history.back();
      } else if (state.navHistory[state.navIndex]) {
        window.location.href = state.navHistory[state.navIndex];
      }
      updateSidebarBackButtonState();
      return true;
    }
    if (document.querySelector("[role=dialog]")) {
      return closeInstagramVideo();
    }
    if (window.location.pathname !== "/") {
      window.location.href = "https://www.instagram.com/";
      return true;
    }
    return false;
  }

  function navigateForward(fromButton = false) {
    if (fromButton && !canGoForward()) return false;
    if (canGoForward()) {
      state.navIndex += 1;
    }
    if (window.history.length > 1 || typeof window.history.forward === "function") {
      window.history.forward?.();
    } else if (state.navHistory[state.navIndex]) {
      window.location.href = state.navHistory[state.navIndex];
    }
    updateSidebarBackButtonState();
    return true;
  }

  function isElementDisplayed(el) {
    if (!(el instanceof Element) || !el.isConnected) return false;
    let cur = el;
    while (cur && cur instanceof Element) {
      if (cur.hasAttribute("hidden") || cur.getAttribute("aria-hidden") === "true") return false;
      const cs = getComputedStyle(cur);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      cur = cur.parentElement;
    }
    return true;
  }

  function hasUnsentDraft() {
    const composers = document.querySelectorAll('[contenteditable="true"], [role="textbox"], textarea');
    for (let i = 0; i < composers.length; i += 1) {
      const el = composers[i];
      if (el.closest(".ignow-settings-modal, .ignow-note-clip-modal, #__ignow_about")) continue;
      if (el.disabled || el.readOnly || el.getAttribute("aria-readonly") === "true") continue;
      if (!isElementDisplayed(el)) continue;
      const text = String(el.value ?? el.textContent ?? "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
      if (text.length > 0) return true;
    }
    return false;
  }

  function hasOpenInstagramDialog() {
    const dialogs = document.querySelectorAll("[role='dialog']");
    for (let i = 0; i < dialogs.length; i += 1) {
      const d = dialogs[i];
      if (d.closest(".ignow-settings-modal, .ignow-note-clip-modal, .ignow-media-viewer, .ignow-media-menu, #__ignow_about")) {
        continue;
      }
      if (isElementDisplayed(d)) return true;
    }
    return false;
  }

  function findSidebarNavLink(targetPath) {
    const scope = findSidebarContainer();
    if (!scope) return null;
    const want = String(targetPath || "/").replace(/\/+$/, "") || "/";
    const links = Array.from(scope.querySelectorAll("a[href]"));
    return links.find(a => {
      if (a.closest(".ignow-sidebar-refresh, .ignow-sidebar-following, .ignow-sidebar-back, .ignow-sidebar-forward, .ignow-sidebar-downloader")) {
        return false;
      }
      const rawHref = (a.getAttribute("href") || "").trim();
      if (!rawHref || rawHref.startsWith("#")) return false;
      try {
        const u = new URL(rawHref, window.location.href);
        const p = u.pathname.replace(/\/+$/, "") || "/";
        return u.origin === window.location.origin && p === want && !u.search && !u.hash;
      } catch {
        return false;
      }
    }) || null;
  }

  function scrollToTopInstant() {
    try {
      window.scrollTo({ top: 0, behavior: "instant" });
    } catch {
      try {
        window.scrollTo(0, 0);
      } catch {
        // Ignore in headless/test environments without scrollTo.
      }
    }
  }

  function triggerRefreshSpin() {
    const btn = sidebarBtnCache.refresh?.isConnected
      ? sidebarBtnCache.refresh
      : document.querySelector(".ignow-sidebar-refresh");
    if (!btn) return;
    btn.classList.remove("ignow-sidebar-refresh--spinning");
    void btn.offsetWidth;
    btn.classList.add("ignow-sidebar-refresh--spinning");
    if (refreshSpinTimer !== null) window.clearTimeout(refreshSpinTimer);
    refreshSpinTimer = window.setTimeout(() => {
      refreshSpinTimer = null;
      btn.classList.remove("ignow-sidebar-refresh--spinning");
    }, 340);
  }

  function reloadPage() {
    if (typeof window.__ignowReloadForTest === "function") {
      window.__ignowReloadForTest();
      return;
    }
    window.location.reload();
  }

  function refreshCurrentView({ forceHard = false, source = "sidebar" } = {}) {
    void source;
    triggerRefreshSpin();

    if (typeof closeMenu === "function") closeMenu(false);
    if (typeof closeViewer === "function") closeViewer();
    if (typeof closeSettingsModal === "function") closeSettingsModal();
    if (typeof closeOpenUrlModal === "function") closeOpenUrlModal();
    if (typeof closeNoteClipModal === "function") closeNoteClipModal();
    const aboutEl = document.getElementById("__ignow_about");
    if (aboutEl) {
      if (typeof aboutEl.__ignowClose === "function") aboutEl.__ignowClose();
      else aboutEl.remove();
    }

    if (!forceHard && hasUnsentDraft()) {
      const now = Date.now();
      if (!lastDraftWarnAt || now - lastDraftWarnAt > DRAFT_WARNING_WINDOW_MS) {
        lastDraftWarnAt = now;
        showToast("Unsent draft detected — click Refresh again to reload");
        return false;
      }
    }
    lastDraftWarnAt = 0;

    if (!forceHard && !hasOpenInstagramDialog()) {
      const pathname = String(window.location?.pathname || "/");
      const searchParams = new URLSearchParams(window.location?.search || "");
      const variant = searchParams.get("variant");

      if (pathname === "/" && (!variant || variant === "home")) {
        const homeLink = findSidebarHomeRow()?.control || findSidebarNavLink("/");
        if (homeLink) {
          homeLink.click();
          scrollToTopInstant();
          return true;
        }
      } else if (pathname === "/explore" || pathname === "/explore/") {
        const exploreLink = findSidebarNavLink("/explore/");
        if (exploreLink) {
          exploreLink.click();
          scrollToTopInstant();
          return true;
        }
      } else if (/^\/reels(?:\/[^/]+)?\/?$/i.test(pathname)) {
        const reelsLink = findSidebarNavLink("/reels/");
        if (reelsLink) {
          reelsLink.click();
          return true;
        }
      }
    }

    document.querySelectorAll("video").forEach(v => {
      try { v.pause(); } catch {}
    });
    try {
      window.sessionStorage?.setItem(REFRESH_STATE_KEY, JSON.stringify({
        navHistory: state.navHistory,
        navIndex: state.navIndex,
        userAudioPreference: state.userAudioPreference,
        ts: Date.now()
      }));
    } catch {
      // Ignore storage restrictions.
    }
    reloadPage();
    return true;
  }

  window.__ignowRefresh = refreshCurrentView;

  function createSidebarButtons() {
    let refreshBtn = document.querySelector(".ignow-sidebar-refresh");
    if (!refreshBtn) {
      refreshBtn = document.createElement("button");
      refreshBtn.type = "button";
      refreshBtn.className = "ignow-sidebar-refresh";
      refreshBtn.setAttribute("aria-label", "Refresh");
      refreshBtn.title = `Refresh (F5 / ${modKeyLabel()}+R · Shift+Click for full reload)`;
      refreshBtn.innerHTML =
        '<svg class="ignow-sidebar-refresh__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M21 12a9 9 0 1 1-2.64-6.36"></path><path d="M21 3v6h-6"></path></svg>' +
        '<span class="ignow-sidebar-refresh__label">Refresh</span>';
      refreshBtn.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        refreshCurrentView({ forceHard: Boolean(event.shiftKey), source: "sidebar" });
      });
    }

    let dlBtn = document.querySelector(".ignow-sidebar-downloader");
    if (!dlBtn) {
      dlBtn = document.createElement("button");
      dlBtn.type = "button";
      dlBtn.className = "ignow-sidebar-downloader";
      dlBtn.setAttribute("aria-label", "IG-Now Downloader");
      dlBtn.title = "Open IG-Now Downloader (Paste link)";
      dlBtn.innerHTML =
        '<svg class="ignow-sidebar-downloader__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M12 3v12"></path><path d="M7 10l5 5 5-5"></path><path d="M5 20h14"></path></svg>' +
        '<span class="ignow-sidebar-downloader__label">Downloader</span>';
      dlBtn.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        openNativeDownloader("", pickActiveFeedMedia());
      });
    }

    let fwdBtn = document.querySelector(".ignow-sidebar-forward");
    if (!fwdBtn) {
      fwdBtn = document.createElement("button");
      fwdBtn.type = "button";
      fwdBtn.className = "ignow-sidebar-forward";
      fwdBtn.setAttribute("aria-label", "Forward");
      fwdBtn.title = "Forward (Alt+Right)";
      fwdBtn.innerHTML =
        '<svg class="ignow-sidebar-forward__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M5 12h14"></path><path d="m12 5 7 7-7 7"></path></svg>' +
        '<span class="ignow-sidebar-forward__label">Forward</span>';
      fwdBtn.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        navigateForward(true);
      });
    }

    let backBtn = document.querySelector(".ignow-sidebar-back");
    if (!backBtn) {
      backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "ignow-sidebar-back";
      backBtn.setAttribute("aria-label", "Back");
      backBtn.title = "Back (Alt+Left)";
      backBtn.innerHTML =
        '<svg class="ignow-sidebar-back__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M19 12H5"></path><path d="M12 19l-7-7 7-7"></path></svg>' +
        '<span class="ignow-sidebar-back__label">Back</span>';
      backBtn.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        navigateBack();
      });
    }
    return { refreshBtn, dlBtn, fwdBtn, backBtn };
  }

  function resolveSidebarSurfaceColor(refEl) {
    const bodyBg = getComputedStyle(document.body || document.documentElement).backgroundColor || "";
    const bgMatch = bodyBg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    const lightSurface = bgMatch && ((Number(bgMatch[1]) + Number(bgMatch[2]) + Number(bgMatch[3])) / 3) > 160;
    if (!lightSurface) return "#f5f5f5";
    const refColor = refEl ? getComputedStyle(refEl).color : getComputedStyle(document.body || document.documentElement).color;
    return refColor && refColor !== "rgba(0, 0, 0, 0)" ? refColor : "#0f1419";
  }

  function applySidebarButtonsColor(buttons, refEl) {
    const resolvedColor = resolveSidebarSurfaceColor(refEl);
    for (const btn of buttons) {
      if (btn.style.color !== resolvedColor) btn.style.color = resolvedColor;
    }
  }

  function setSidebarButtonsCompact(refreshBtn, dlBtn, fwdBtn, backBtn, compact) {
    refreshBtn.classList.toggle("ignow-sidebar-refresh--compact", compact);
    dlBtn.classList.toggle("ignow-sidebar-downloader--compact", compact);
    fwdBtn.classList.toggle("ignow-sidebar-forward--compact", compact);
    backBtn.classList.toggle("ignow-sidebar-back--compact", compact);
  }

  let mountedMoreInfo = null;
  let sidebarResizeObserver = null;
  let observedSidebarEl = null;

  function observeSidebarResize(targetEl) {
    if (typeof ResizeObserver !== "function") return;
    if (!targetEl || !targetEl.isConnected) {
      if (sidebarResizeObserver) {
        sidebarResizeObserver.disconnect();
        observedSidebarEl = null;
      }
      return;
    }
    if (observedSidebarEl === targetEl) return;
    if (!sidebarResizeObserver) {
      sidebarResizeObserver = new ResizeObserver(() => {
        installSidebarBackButton(true);
      });
    } else {
      sidebarResizeObserver.disconnect();
    }
    observedSidebarEl = targetEl;
    sidebarResizeObserver.observe(targetEl);
  }

  function installSidebarBackButton(forceMeasure = true) {
    if (!forceMeasure
      && mountedMoreInfo
      && mountedMoreInfo.row.isConnected
      && mountedMoreInfo.control.isConnected) {
      if (!sidebarBtnCache.refresh?.isConnected) sidebarBtnCache.refresh = document.querySelector(".ignow-sidebar-refresh");
      if (!sidebarBtnCache.back?.isConnected) sidebarBtnCache.back = document.querySelector(".ignow-sidebar-back");
      if (!sidebarBtnCache.fwd?.isConnected) sidebarBtnCache.fwd = document.querySelector(".ignow-sidebar-forward");
      if (!sidebarBtnCache.dl?.isConnected) sidebarBtnCache.dl = document.querySelector(".ignow-sidebar-downloader");
      const { refresh: refreshBtn, back: backBtn, fwd: fwdBtn, dl: dlBtn } = sidebarBtnCache;
      if (refreshBtn && backBtn && fwdBtn && dlBtn
        && backBtn.nextElementSibling === mountedMoreInfo.row
        && fwdBtn.nextElementSibling === backBtn
        && dlBtn.nextElementSibling === fwdBtn
        && refreshBtn.nextElementSibling === dlBtn) {
        if (!observedSidebarEl || !observedSidebarEl.isConnected) {
          observeSidebarResize(findSidebarContainer() || mountedMoreInfo.row.parentElement);
        }
        updateSidebarBackButtonState();
        if (state.settings?.showSidebarFollowingButton && !document.querySelector(".ignow-sidebar-following")) {
          installSidebarFollowingButton(null, backBtn.classList.contains("ignow-sidebar-back--compact"));
        }
        return backBtn;
      }
    }

    const moreInfo = findSidebarMoreRow();
    const sidebar = findSidebarContainer();
    const { refreshBtn, dlBtn, fwdBtn, backBtn } = createSidebarButtons();
    sidebarBtnCache = { refresh: refreshBtn, dl: dlBtn, fwd: fwdBtn, back: backBtn };

    if (moreInfo && moreInfo.row.parentElement) {
      mountedMoreInfo = moreInfo;
      document.querySelector(".ignow-sidebar-floating-nav")?.remove();
      const container = moreInfo.row.parentElement;
      if (backBtn.nextElementSibling !== moreInfo.row) {
        container.insertBefore(backBtn, moreInfo.row);
      }
      if (fwdBtn.nextElementSibling !== backBtn) {
        container.insertBefore(fwdBtn, backBtn);
      }
      if (dlBtn.nextElementSibling !== fwdBtn) {
        container.insertBefore(dlBtn, fwdBtn);
      }
      if (refreshBtn.nextElementSibling !== dlBtn) {
        container.insertBefore(refreshBtn, dlBtn);
      }

      const moreRect = moreInfo.control.getBoundingClientRect();
      const sidebarWidth = sidebar ? sidebar.getBoundingClientRect().width : moreRect.width;
      const labelNodes = Array.from(moreInfo.control.querySelectorAll("span, div"))
        .filter(el => !el.closest("svg") && el.children.length === 0 && el.textContent?.trim());
      const moreTextVisible = labelNodes.some(el => {
        const s = getComputedStyle(el);
        return s.display !== "none" && s.visibility !== "hidden" && el.getBoundingClientRect().width !== 0;
      }) || (moreRect.width === 0 && labelNodes.length > 0);
      const compact = (sidebarWidth > 0 && sidebarWidth < 120)
        || (moreRect.width > 0 && moreRect.width < 90)
        || (moreRect.width > 0 && !moreTextVisible);
      setSidebarButtonsCompact(refreshBtn, dlBtn, fwdBtn, backBtn, compact);
      const refColorEl = labelNodes.find(el => getComputedStyle(el).color) || moreInfo.control;
      applySidebarButtonsColor([refreshBtn, dlBtn, fwdBtn, backBtn], refColorEl);
      updateSidebarBackButtonState();
      observeSidebarResize(sidebar || container);
      installSidebarFollowingButton(sidebar, compact);
      return backBtn;
    }

    if (document.body) {
      let floating = document.querySelector(".ignow-sidebar-floating-nav");
      if (!floating) {
        floating = document.createElement("div");
        floating.className = "ignow-sidebar-floating-nav";
        document.body.appendChild(floating);
      }
      if (backBtn.parentElement !== floating) floating.appendChild(backBtn);
      if (fwdBtn.nextElementSibling !== backBtn) floating.insertBefore(fwdBtn, backBtn);
      if (dlBtn.nextElementSibling !== fwdBtn) floating.insertBefore(dlBtn, fwdBtn);
      if (refreshBtn.nextElementSibling !== dlBtn) floating.insertBefore(refreshBtn, dlBtn);
      const sidebarWidth = sidebar ? sidebar.getBoundingClientRect().width : 0;
      const compact = sidebarWidth > 0 && sidebarWidth < 120;
      setSidebarButtonsCompact(refreshBtn, dlBtn, fwdBtn, backBtn, compact);
      applySidebarButtonsColor([refreshBtn, dlBtn, fwdBtn, backBtn], null);
      updateSidebarBackButtonState();
      observeSidebarResize(sidebar);
      installSidebarFollowingButton(sidebar, compact);
      return backBtn;
    }
    installSidebarFollowingButton(sidebar, false);
    return null;
  }

  function findSidebarHomeRow(sidebar) {
    const scope = sidebar || findSidebarContainer();
    if (!scope) return null;
    const links = Array.from(scope.querySelectorAll("a[href]"));
    const home = links.find(a => {
      if (a.closest(".ignow-sidebar-refresh, .ignow-sidebar-following, .ignow-sidebar-back, .ignow-sidebar-forward, .ignow-sidebar-downloader")) return false;
      const rawHref = (a.getAttribute("href") || "").trim();
      if (!rawHref || rawHref.startsWith("#")) return false;
      try {
        const u = new URL(rawHref, window.location.href);
        if (u.origin !== window.location.origin || u.pathname !== "/" || u.searchParams.get("variant") === "following" || u.hash) return false;
      } catch {
        return false;
      }
      const aria = `${a.getAttribute("aria-label") || ""} ${a.querySelector("svg[aria-label]")?.getAttribute("aria-label") || ""} ${a.querySelector("svg title")?.textContent || ""} ${a.textContent || ""}`;
      return !/instagram/i.test(aria) || /home/i.test(aria);
    });
    if (!home) return null;
    let row = home;
    while (row.parentElement && row.parentElement !== scope && row.parentElement.children.length === 1) {
      row = row.parentElement;
    }
    return { row, control: home };
  }

  function installSidebarFollowingButton(sidebar, compactHint = false) {
    const existing = document.querySelector(".ignow-sidebar-following");
    if (!state.settings?.showSidebarFollowingButton) {
      existing?.remove();
      return null;
    }
    const homeInfo = findSidebarHomeRow(sidebar);
    if (!homeInfo || !homeInfo.row.parentElement) return existing || null;
    let btn = existing;
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ignow-sidebar-following";
      btn.setAttribute("aria-label", "Following");
      btn.title = "Following feed";
      btn.innerHTML =
        '<svg class="ignow-sidebar-following__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path>' +
        '<circle cx="9" cy="7" r="4"></circle>' +
        '<path d="M22 21v-2a4 4 0 0 0-3-3.87"></path>' +
        '<path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>' +
        '<span class="ignow-sidebar-following__label">Following</span>';
      btn.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        window.location.href = "https://www.instagram.com/?variant=following";
      });
    }
    if (btn.nextElementSibling !== homeInfo.row) {
      homeInfo.row.parentElement.insertBefore(btn, homeInfo.row);
    }
    const homeRect = homeInfo.control.getBoundingClientRect();
    const compact = Boolean(compactHint) || (homeRect.width > 0 && homeRect.width < 90);
    btn.classList.toggle("ignow-sidebar-following--compact", compact);
    applySidebarButtonsColor([btn], homeInfo.control);
    return btn;
  }

  let settingsDomHooked = false;
  let titlebarResizeHooked = false;
  let titlebarResizeRaf = 0;

  function applySettingsClasses() {
    const docEl = document.documentElement;
    if (!docEl) {
      if (!settingsDomHooked) {
        settingsDomHooked = true;
        const onReady = () => {
          if (!settingsDomHooked) return;
          settingsDomHooked = false;
          document.removeEventListener("DOMContentLoaded", onReady);
          document.removeEventListener("readystatechange", onReadyState);
          applySettingsClasses();
        };
        const onReadyState = () => {
          if (document.documentElement) onReady();
        };
        document.addEventListener("DOMContentLoaded", onReady, { once: true });
        document.addEventListener("readystatechange", onReadyState);
      }
      return;
    }
    if (state.settings.showImageDownloadButton && docEl.classList.contains("ignow-hide-image-dl")) {
      queueImagesInNode(document.body);
      visibilityScanHook?.();
    }
    docEl.classList.toggle("ignow-hide-image-dl", !state.settings.showImageDownloadButton);
    docEl.classList.toggle("ignow-borderless", Boolean(activeBorderless));
    docEl.setAttribute("data-ignow-appearance", state.settings.appearance || "match");
    if (!state.settings.showImageDownloadButton) {
      document.querySelectorAll(".ignow-image-download-btn").forEach(btn => btn.remove());
    }
    if (!document.body && !settingsDomHooked) {
      settingsDomHooked = true;
      document.addEventListener("DOMContentLoaded", () => {
        settingsDomHooked = false;
        applySettingsClasses();
      }, { once: true });
    }
    syncTitlebarOverlay();
    installSidebarFollowingButton(findSidebarContainer(), false);
  }

  function titlebarSvgIcon(kind) {
    if (kind === "minimize") {
      return '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><line x1="2" y1="6.5" x2="10" y2="6.5"/></svg>';
    }
    if (kind === "restore") {
      return '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.15" aria-hidden="true"><rect x="2" y="3.5" width="6.5" height="6.5" rx="0.6"/><path d="M4 3.5V2.3a.3.3 0 0 1 .3-.3h5.4a.3.3 0 0 1 .3.3v5.4a.3.3 0 0 1-.3.3H8.5"/></svg>';
    }
    if (kind === "maximize") {
      return '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="0.6"/></svg>';
    }
    return '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" aria-hidden="true"><line x1="2.2" y1="2.2" x2="9.8" y2="9.8"/><line x1="9.8" y1="2.2" x2="2.2" y2="9.8"/></svg>';
  }

  function setTitlebarMaximizeState(bar, maximized) {
    const maxBtn = bar?.querySelector?.("[data-action='toggle_maximize']");
    if (!maxBtn) return;
    const isMax = Boolean(maximized);
    maxBtn.dataset.maximized = String(isMax);
    const label = isMax ? "Restore window" : "Maximize window";
    maxBtn.setAttribute("aria-label", label);
    maxBtn.title = label;
    maxBtn.innerHTML = titlebarSvgIcon(isMax ? "restore" : "maximize");
  }

  function queryTitlebarMaximizeState(bar) {
    const invoke = getInvoke();
    if (!invoke || !bar) return;
    invoke("window_control", { action: "is_maximized" })
      .then(res => {
        if (typeof res?.maximized === "boolean") setTitlebarMaximizeState(bar, res.maximized);
      })
      .catch(() => {});
  }

  function syncTitlebarOverlay() {
    const existing = document.getElementById("ignow-titlebar-overlay");
    if (!activeBorderless) {
      existing?.remove();
      document.documentElement?.classList?.remove("ignow-borderless");
      return;
    }
    document.documentElement?.classList?.add("ignow-borderless");
    let bar = existing;
    if (!bar && document.body) {
      bar = document.createElement("div");
      bar.id = "ignow-titlebar-overlay";
      const drag = document.createElement("div");
      drag.className = "ignow-titlebar-drag";
      drag.setAttribute("data-tauri-drag-region", "");
      drag.addEventListener("mousedown", event => {
        if (event.button === 0 && event.detail === 1) {
          getInvoke()?.("window_control", { action: "drag" }).catch(() => {});
        }
      });
      drag.addEventListener("dblclick", () => {
        getInvoke()?.("window_control", { action: "toggle_maximize" })
          .then(res => {
            if (typeof res?.maximized === "boolean") setTitlebarMaximizeState(bar, res.maximized);
          })
          .catch(() => {});
      });

      const controls = document.createElement("div");
      controls.className = "ignow-titlebar-controls";
      const makeBtn = (action, iconKind, label, extraClass = "") => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `ignow-titlebar-btn ${extraClass}`.trim();
        b.dataset.action = action;
        b.innerHTML = titlebarSvgIcon(iconKind);
        b.setAttribute("aria-label", label);
        b.title = label;
        b.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          const invoke = getInvoke();
          if (!invoke) return;
          invoke("window_control", { action })
            .then(res => {
              if (action === "toggle_maximize" && typeof res?.maximized === "boolean") {
                setTitlebarMaximizeState(bar, res.maximized);
              }
            })
            .catch(() => {});
        });
        return b;
      };
      const maxBtn = makeBtn("toggle_maximize", "maximize", "Maximize window");
      maxBtn.dataset.maximized = "false";
      const closeLabel = state.settings.closeToTray === false ? "Close IG-Now" : "Hide to tray";
      controls.append(
        makeBtn("minimize", "minimize", "Minimize"),
        maxBtn,
        makeBtn("close", "close", closeLabel, "ignow-titlebar-btn--close")
      );
      bar.append(drag, controls);
      document.body.appendChild(bar);
      queryTitlebarMaximizeState(bar);
    }
    if (bar) {
      const closeBtn = bar.querySelector(".ignow-titlebar-btn--close");
      if (closeBtn) {
        const closeLabel = state.settings.closeToTray === false ? "Close IG-Now" : "Hide to tray";
        closeBtn.setAttribute("aria-label", closeLabel);
        closeBtn.title = closeLabel;
      }
    }
    if (!titlebarResizeHooked) {
      titlebarResizeHooked = true;
      window.addEventListener("resize", () => {
        if (titlebarResizeRaf) window.clearTimeout(titlebarResizeRaf);
        titlebarResizeRaf = window.setTimeout(() => {
          titlebarResizeRaf = 0;
          const activeBar = document.getElementById("ignow-titlebar-overlay");
          if (activeBar && activeBorderless) queryTitlebarMaximizeState(activeBar);
        }, 120);
      }, { passive: true });
    }
    if (bar) {
      const parseOpaqueBg = el => {
        if (!el) return null;
        const m = (getComputedStyle(el).backgroundColor || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
        if (!m) return null;
        if (m[4] !== undefined && Number(m[4]) <= 0.05) return null;
        return (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3;
      };
      const lum = parseOpaqueBg(document.body) ?? parseOpaqueBg(document.documentElement);
      bar.setAttribute("data-theme", lum !== null && lum > 160 ? "light" : "dark");
    }
  }

  function closeSettingsModal() {
    const current = state.settingsModal;
    if (!current) return;
    current.stopAudioPolling?.();
    if (current.audioTimer !== null && current.audioTimer !== undefined) {
      window.clearInterval(current.audioTimer);
    }
    current.overlay.remove();
    state.settingsModal = null;
    const prev = current.previousFocus;
    if (prev && typeof prev.focus === "function" && prev.isConnected) {
      try { prev.focus({ preventScroll: true }); } catch {
        try { prev.focus(); } catch {}
      }
    }
  }

  async function executeSettingsPatch(patch) {
    const invoke = getInvoke();
    const prevKeys = {};
    for (const key of Object.keys(patch || {})) {
      prevKeys[key] = state.settings[key];
    }
    const prevAudioPref = state.userAudioPreference;
    const patchHasBorderless = typeof patch?.borderlessTitlebar === "boolean";
    state.settings = { ...state.settings, ...patch };
    const mutedByThisPatch = [];
    const unmutedByThisPatch = [];
    if (typeof patch.muteReelsByDefault === "boolean") {
      if (patch.muteReelsByDefault) {
        state.userAudioPreference = "muted";
        document.querySelectorAll("video").forEach(v => {
          if (!v.paused && !v.muted) {
            mutedByThisPatch.push({ v, prevMutedByIgnow: v.dataset.ignowMutedByIgnow || "" });
            setMediaMuteSynced(v, true, false);
          }
        });
      } else if (state.userAudioPreference === "muted") {
        state.userAudioPreference = "auto";
      }
    }
    if (typeof patch.muteAppAudio === "boolean") {
      state.engineAudioMuted = patch.muteAppAudio;
      if (patch.muteAppAudio) {
        document.querySelectorAll("video, audio").forEach(v => {
          if (!v.muted) {
            mutedByThisPatch.push({ v, prevMutedByIgnow: v.dataset.ignowMutedByIgnow || "" });
            v.dataset.ignowEngineMuted = "1";
            setVideoMuted(v, true);
          }
        });
      } else {
        document.querySelectorAll("video, audio").forEach(v => {
          const engineMuted = v.dataset.ignowEngineMuted === "1";
          if (engineMuted) delete v.dataset.ignowEngineMuted;
          if (!state.settings.muteReelsByDefault && state.userAudioPreference !== "muted"
            && isWindowForeground() && v.muted && v.dataset.ignowMutedByIgnow !== "1"
            && (!v.paused || engineMuted)) {
            unmutedByThisPatch.push({ v, prevMutedByIgnow: v.dataset.ignowMutedByIgnow || "" });
            if (v instanceof HTMLVideoElement) setMediaMuteSynced(v, false, false);
            else setVideoMuted(v, false);
          }
        });
      }
    }
    if (!invoke) {
      if (patchHasBorderless) activeBorderless = Boolean(state.settings.borderlessTitlebar);
      applySettingsClasses();
      return { settings: state.settings, requiresRestart: false };
    }
    applySettingsClasses();
    try {
      let res;
      pendingBorderlessPatch = patchHasBorderless;
      try {
        res = await invoke("update_settings", { patch });
      } finally {
        pendingBorderlessPatch = false;
      }
      if (res?.settings) {
        state.settings = { ...DEFAULT_SETTINGS, ...res.settings };
      }
      if (typeof res?.liveSettings?.borderlessTitlebar === "boolean") {
        activeBorderless = res.liveSettings.borderlessTitlebar;
        borderlessRestartPending = Boolean(state.settings.borderlessTitlebar) !== activeBorderless;
      } else if (res?.requiresRestart) {
        borderlessRestartPending = Boolean(state.settings.borderlessTitlebar) !== activeBorderless;
      } else if (patchHasBorderless) {
        activeBorderless = Boolean(state.settings.borderlessTitlebar);
        borderlessRestartPending = false;
      }
      applySettingsClasses();
      return res || { settings: state.settings, requiresRestart: false };
    } catch (err) {
      state.settings = { ...state.settings, ...prevKeys };
      if (typeof patch.muteReelsByDefault === "boolean") {
        state.userAudioPreference = prevAudioPref;
      }
      if (typeof patch.muteAppAudio === "boolean") {
        state.engineAudioMuted = Boolean(prevKeys.muteAppAudio);
      }
      if (mutedByThisPatch.length || unmutedByThisPatch.length) {
        cancelPendingNativeMuteSync();
      }
      mutedByThisPatch.forEach(({ v, prevMutedByIgnow }) => {
        if (prevMutedByIgnow) v.dataset.ignowMutedByIgnow = prevMutedByIgnow;
        else delete v.dataset.ignowMutedByIgnow;
        if (v.isConnected && !shouldKeepVideoMuted(v)) {
          setMediaMuteSynced(v, false, false);
          if (prevMutedByIgnow) v.dataset.ignowMutedByIgnow = prevMutedByIgnow;
          else delete v.dataset.ignowMutedByIgnow;
        }
      });
      unmutedByThisPatch.forEach(({ v, prevMutedByIgnow }) => {
        if (v.isConnected) {
          setMediaMuteSynced(v, true, false);
        }
        if (prevMutedByIgnow) v.dataset.ignowMutedByIgnow = prevMutedByIgnow;
        else delete v.dataset.ignowMutedByIgnow;
      });
      applySettingsClasses();
      throw err;
    }
  }

  let defaultMutePersistSeq = 0;

  function persistDefaultMutePreference(desiredMuted) {
    const nextMuted = Boolean(desiredMuted);
    if (Boolean(state.settings.muteReelsByDefault) === nextMuted) return;
    state.settings.muteReelsByDefault = nextMuted;
    const seq = ++defaultMutePersistSeq;
    const optEl = document.getElementById("ignow-opt-muteReelsByDefault");
    if (optEl && "checked" in optEl) optEl.checked = nextMuted;
    const invoke = getInvoke();
    if (!invoke) return;
    const run = async () => {
      try {
        const res = await invoke("update_settings", { patch: { muteReelsByDefault: nextMuted } });
        if (seq === defaultMutePersistSeq && res?.settings && typeof res.settings === "object") {
          state.settings = { ...DEFAULT_SETTINGS, ...res.settings };
          const liveOpt = document.getElementById("ignow-opt-muteReelsByDefault");
          if (liveOpt && "checked" in liveOpt) {
            liveOpt.checked = Boolean(state.settings.muteReelsByDefault);
          }
        }
      } catch {
        // Non-fatal: keep in-memory preference without fighting playback.
      }
    };
    const next = settingsSaveQueue.then(run, run);
    settingsSaveQueue = next.catch(() => {});
  }

  function saveSettingsPatch(patch) {
    const run = () => executeSettingsPatch(patch);
    const next = settingsSaveQueue.then(run, run);
    settingsSaveQueue = next.catch(() => {});
    return next;
  }

  function openSettingsModal(opts = {}) {
    ensureSettingsStyle();
    closeMenu(false);
    closeSettingsModal();
    const previousFocus = document.activeElement;
    const overlay = document.createElement("div");
    overlay.className = "ignow-settings-modal";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "IG-Now Settings");

    const panel = document.createElement("section");
    panel.className = "ignow-settings-panel";
    panel.tabIndex = -1;

    // Left 176px Sunset Studio Navigation Rail
    const rail = document.createElement("aside");
    rail.className = "ignow-settings-rail";
    const brand = document.createElement("div");
    brand.className = "ignow-settings-brand";
    const mark = document.createElement("span");
    mark.className = "ignow-settings-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="17" x2="20" y2="17"/><circle cx="9" cy="7" r="2.2" fill="var(--st-bg)"/><circle cx="15" cy="17" r="2.2" fill="var(--st-bg)"/></svg>';
    const titleWrap = document.createElement("div");
    const title = document.createElement("h2");
    title.className = "ignow-settings-title";
    title.textContent = "Settings";
    const subtitle = document.createElement("p");
    subtitle.className = "ignow-settings-subtitle";
    subtitle.textContent = "Auto-saved";
    titleWrap.append(title, subtitle);
    brand.append(mark, titleWrap);

    const nav = document.createElement("nav");
    nav.className = "ignow-settings-nav";
    nav.setAttribute("role", "tablist");
    nav.setAttribute("aria-label", "Settings categories");

    const foot = document.createElement("div");
    foot.className = "ignow-settings-foot";
    const note = document.createElement("div");
    note.className = "ignow-settings-note";
    const noteKeys = document.createElement("span");
    noteKeys.className = "ignow-settings-keys";
    const kbdCtrl = document.createElement("kbd");
    kbdCtrl.className = "ignow-settings-kbd";
    kbdCtrl.textContent = modKeyLabel();
    const kbdSep = document.createElement("span");
    kbdSep.className = "ignow-kbd-sep";
    kbdSep.textContent = "+";
    const kbdComma = document.createElement("kbd");
    kbdComma.className = "ignow-settings-kbd";
    kbdComma.textContent = ",";
    noteKeys.append(kbdCtrl, kbdSep, kbdComma);
    const noteText = document.createElement("span");
    noteText.textContent = "or Tray > Settings...";
    note.append(noteKeys, noteText);
    foot.appendChild(note);
    rail.append(brand, nav, foot);

    // Right Main Content Pane
    const main = document.createElement("div");
    main.className = "ignow-settings-main";
    const head = document.createElement("div");
    head.className = "ignow-settings-head";
    const paneTitle = document.createElement("h3");
    paneTitle.className = "ignow-settings-pane-title";
    paneTitle.textContent = "General";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ignow-settings-close";
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    closeBtn.setAttribute("aria-label", "Close settings");
    closeBtn.addEventListener("click", closeSettingsModal);
    head.append(paneTitle, closeBtn);

    const body = document.createElement("div");
    body.className = "ignow-settings-body";
    main.append(head, body);
    panel.append(rail, main);

    const restartRow = document.createElement("div");
    restartRow.className = "ignow-settings-update-box";
    restartRow.hidden = !borderlessRestartPending;
    const restartMsg = document.createElement("div");
    restartMsg.textContent = "Restart IG-Now to apply the title bar change.";
    const restartBtn = document.createElement("button");
    restartBtn.type = "button";
    restartBtn.className = "ignow-settings-btn ignow-settings-btn--primary";
    restartBtn.textContent = "Restart Now";
    restartBtn.style.marginTop = "8px";
    restartBtn.addEventListener("click", () => {
      getInvoke()?.("restart_app").catch(() => {});
    });
    restartRow.append(restartMsg, restartBtn);

    const addToggleRow = (parent, key, heading, desc) => {
      const row = document.createElement("div");
      row.className = "ignow-settings-row";
      const label = document.createElement("label");
      label.className = "ignow-settings-label";
      const id = `ignow-opt-${key}`;
      label.setAttribute("for", id);
      const strong = document.createElement("strong");
      strong.textContent = heading;
      const span = document.createElement("span");
      span.textContent = desc;
      label.append(strong, span);
      const input = document.createElement("input");
      input.id = id;
      input.type = "checkbox";
      input.className = "ignow-settings-toggle";
      input.checked = Boolean(state.settings[key]);
      input.addEventListener("change", async () => {
        const nextVal = input.checked;
        try {
          await saveSettingsPatch({ [key]: nextVal });
          restartRow.hidden = !borderlessRestartPending;
        } catch (err) {
          input.checked = Boolean(state.settings[key]);
          showToast(err?.message || "Could not save setting.");
        }
      });
      row.append(label, input);
      parent.appendChild(row);
    };

    const makeSection = id => {
      const sec = document.createElement("div");
      sec.className = "ignow-settings-section";
      sec.id = `ignow-pane-${id}`;
      sec.setAttribute("role", "tabpanel");
      sec.hidden = id !== "general";
      body.appendChild(sec);
      return sec;
    };

    const generalSec = makeSection("general");
    addToggleRow(generalSec, "borderlessTitlebar", "Borderless title bar", "Hide OS title bar and overlay compact window controls.");
    addToggleRow(generalSec, "closeToTray", "Keep running in background", "Minimize to the system tray on close (Alt+F4 / X). Turn off to quit IG-Now completely when closed.");
    addToggleRow(generalSec, "showImageDownloadButton", "Show corner download button", "Show the floating button on photos. Right-click stays available.");
    addToggleRow(generalSec, "showSidebarFollowingButton", "Show Following in sidebar", "Place a Following shortcut button right above Home.");
    generalSec.querySelector(".ignow-settings-row:last-of-type")?.classList.add("ignow-settings-row--last");
    generalSec.appendChild(restartRow);

    const audioSec = makeSection("audio");
    addToggleRow(audioSec, "muteReelsByDefault", "Start videos muted", "Off by default so videos start unmuted. Automatically saved whenever you mute or unmute a video.");
    addToggleRow(audioSec, "muteAppAudio", "Mute IG-Now audio", "Mute IG-Now's own OS audio session so no video can leak sound.");
    audioSec.querySelector(".ignow-settings-row:last-of-type")?.classList.add("ignow-settings-row--before-card");

    const audioStatusRow = document.createElement("div");
    audioStatusRow.className = "ignow-audio-status";
    const audioHead = document.createElement("div");
    audioHead.className = "ignow-audio-head";
    const audioTitleGroup = document.createElement("span");
    audioTitleGroup.className = "ignow-audio-title-group";
    const audioIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    audioIcon.setAttribute("viewBox", "0 0 24 24");
    audioIcon.setAttribute("fill", "none");
    audioIcon.setAttribute("stroke", "currentColor");
    audioIcon.setAttribute("stroke-width", "1.8");
    audioIcon.setAttribute("stroke-linecap", "round");
    audioIcon.setAttribute("stroke-linejoin", "round");
    audioIcon.setAttribute("aria-hidden", "true");
    audioIcon.innerHTML = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>';
    const audioHeading = document.createElement("span");
    audioHeading.textContent = "Live output level";
    audioTitleGroup.append(audioIcon, audioHeading);
    const audioStatusText = document.createElement("span");
    audioStatusText.className = "ignow-audio-status__label";
    audioStatusText.textContent = "Audio: checking...";
    audioHead.append(audioTitleGroup, audioStatusText);

    const METER_SEGS = 16;
    const audioMeter = document.createElement("div");
    audioMeter.className = "ignow-audio-meter";
    audioMeter.setAttribute("aria-hidden", "true");
    const audioSegs = [];
    for (let i = 0; i < METER_SEGS; i++) {
      const seg = document.createElement("span");
      seg.className = "ignow-audio-seg";
      audioSegs.push(seg);
      audioMeter.appendChild(seg);
    }
    audioStatusRow.append(audioHead, audioMeter);
    audioSec.appendChild(audioStatusRow);

    const appearanceSec = makeSection("appearance");
    const appearanceRow = document.createElement("div");
    const appLabel = document.createElement("label");
    appLabel.className = "ignow-settings-label";
    appLabel.setAttribute("for", "ignow-opt-appearance");
    const appStrong = document.createElement("strong");
    appStrong.textContent = "Chrome tint";
    const appDesc = document.createElement("span");
    appDesc.textContent = "Choose the frame tone surrounding Instagram.";
    appLabel.append(appStrong, appDesc);

    const select = document.createElement("select");
    select.id = "ignow-opt-appearance";
    select.className = "ignow-settings-select ignow-sr-only";
    const themeOptions = [
      ["match", "Match IG"],
      ["graphite", "Dark Graphite"],
      ["amoled", "AMOLED Black"]
    ];
    themeOptions.forEach(([val, text]) => {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = text;
      select.appendChild(opt);
    });
    select.value = state.settings.appearance || "match";

    const themeCards = document.createElement("div");
    themeCards.className = "ignow-theme-cards";
    themeCards.setAttribute("role", "group");
    themeCards.setAttribute("aria-label", "Chrome tint options");
    const cardButtons = [];
    const syncThemeCards = mode => {
      cardButtons.forEach(({ val, btn }) => {
        btn.setAttribute("aria-pressed", val === mode ? "true" : "false");
      });
    };
    const commitAppearance = async nextMode => {
      select.value = nextMode;
      syncThemeCards(nextMode);
      try {
        await saveSettingsPatch({ appearance: nextMode });
      } catch (err) {
        const current = state.settings.appearance || "match";
        select.value = current;
        syncThemeCards(current);
        showToast(err?.message || "Could not save setting.");
      }
    };
    themeOptions.forEach(([val, text]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ignow-theme-card";
      btn.setAttribute("data-theme-mode", val);
      btn.setAttribute("aria-pressed", select.value === val ? "true" : "false");
      const swatch = document.createElement("span");
      swatch.className = `ignow-theme-preview ignow-theme-preview--${val}`;
      swatch.setAttribute("aria-hidden", "true");
      const check = document.createElement("span");
      check.className = "ignow-theme-check";
      check.setAttribute("aria-hidden", "true");
      check.innerHTML = '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m3.5 8.5 3 3 6-6.5"/></svg>';
      const caption = document.createElement("span");
      caption.textContent = text;
      btn.append(swatch, check, caption);
      btn.addEventListener("click", () => commitAppearance(val));
      cardButtons.push({ val, btn });
      themeCards.appendChild(btn);
    });
    select.addEventListener("change", () => commitAppearance(select.value));
    const themeHint = document.createElement("p");
    themeHint.className = "ignow-theme-hint";
    themeHint.textContent = "Applies live across Instagram chrome and menus with no restart required. Borderless title bars stay crisp on all three tints.";
    appearanceRow.append(appLabel, select, themeCards, themeHint);
    appearanceSec.appendChild(appearanceRow);

    const updSection = makeSection("updates");
    addToggleRow(updSection, "autoCheckUpdates", "Check for updates automatically", "Check GitHub Releases once per day on startup.");
    const updRow = document.createElement("div");
    updRow.className = "ignow-settings-row";
    const updLabel = document.createElement("div");
    updLabel.className = "ignow-settings-label";
    const updStrong = document.createElement("strong");
    updStrong.textContent = "Manual check";
    const updDesc = document.createElement("span");
    updDesc.textContent = "Verified against GitHub release SHA-256 checksums.";
    updLabel.append(updStrong, updDesc);
    const checkBtn = document.createElement("button");
    checkBtn.type = "button";
    checkBtn.className = "ignow-settings-btn";
    checkBtn.textContent = "Check for Updates";
    updRow.append(updLabel, checkBtn);
    updSection.appendChild(updRow);

    const updBox = document.createElement("div");
    updBox.className = "ignow-settings-update-box";
    updBox.hidden = true;
    updSection.appendChild(updBox);

    const tabDefs = [
      ["general", "General", generalSec, '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/></svg>'],
      ["audio", "Audio", audioSec, '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>'],
      ["appearance", "Appearance", appearanceSec, '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none"/></svg>'],
      ["updates", "Updates", updSection, '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>']
    ];
    const tabButtons = [];
    let audioTimer = null;
    let pollAudioStatusRef = null;
    const stopAudioPolling = () => {
      if (audioTimer !== null) {
        window.clearInterval(audioTimer);
        audioTimer = null;
      }
      if (state.settingsModal?.overlay === overlay) {
        state.settingsModal.audioTimer = null;
      }
    };
    const startAudioPolling = () => {
      if (!getInvoke() || !state.settingsModal || state.settingsModal.overlay !== overlay) return;
      if (audioTimer === null && pollAudioStatusRef) {
        audioTimer = window.setInterval(pollAudioStatusRef, 600);
        state.settingsModal.audioTimer = audioTimer;
      }
    };
    const selectTab = targetId => {
      tabDefs.forEach(([id, label, sec], idx) => {
        const active = id === targetId;
        sec.hidden = !active;
        tabButtons[idx].setAttribute("aria-selected", active ? "true" : "false");
        if (active) paneTitle.textContent = label;
      });
      if (targetId === "audio") {
        pollAudioStatusRef?.();
        startAudioPolling();
      } else {
        stopAudioPolling();
      }
    };
    tabDefs.forEach(([id, label, sec, iconSvg]) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "ignow-settings-tab";
      tab.setAttribute("role", "tab");
      tab.setAttribute("data-tab", id);
      tab.setAttribute("aria-controls", sec.id);
      tab.setAttribute("aria-selected", id === "general" ? "true" : "false");
      tab.innerHTML = `${iconSvg}<span>${label}</span>`;
      tab.addEventListener("click", () => selectTab(id));
      tabButtons.push(tab);
      nav.appendChild(tab);
    });

    const runUpdateCheck = async () => {
      const invoke = getInvoke();
      updBox.hidden = false;
      if (!invoke) {
        updBox.textContent = "Updater requires the IG-Now desktop bridge.";
        return;
      }
      checkBtn.disabled = true;
      updBox.textContent = "Checking GitHub Releases...";
      try {
        const res = await invoke("check_for_updates");
        updBox.textContent = "";
        if (!res?.hasUpdate) {
          updBox.textContent = `You are up to date (v${res?.currentVersion || ""}).`;
          return;
        }
        const msg = document.createElement("div");
        msg.textContent = `Update available: v${res.latestVersion} (current v${res.currentVersion}).`;
        updBox.appendChild(msg);
        if (res.notesSummary) {
          const notes = document.createElement("div");
          notes.style.cssText = "margin-top:6px;white-space:pre-line;opacity:0.78;";
          notes.textContent = res.notesSummary;
          updBox.appendChild(notes);
        }
        const actions = document.createElement("div");
        actions.className = "ignow-settings-update-actions";
        if (res.assetUrl && res.assetName) {
          const dlBtn = document.createElement("button");
          dlBtn.type = "button";
          dlBtn.className = "ignow-settings-btn ignow-settings-btn--primary";
          dlBtn.textContent = `Download ${res.assetName}`;
          dlBtn.addEventListener("click", async () => {
            dlBtn.disabled = true;
            dlBtn.textContent = "Downloading & verifying...";
            try {
              const dl = await invoke("download_update", {
                assetUrl: res.assetUrl,
                assetName: res.assetName,
                expectedSha256: res.expectedSha256 || null,
                checksumsUrl: res.checksumsUrl || null
              });
              dlBtn.textContent = "Verified & Opened";
              showToast(`Verified update saved: ${dl?.path || res.assetName}`);
            } catch (err) {
              dlBtn.disabled = false;
              dlBtn.textContent = `Retry ${res.assetName}`;
              showToast(err?.message || "Update download failed.");
            }
          });
          actions.appendChild(dlBtn);
        }
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "ignow-settings-btn";
        openBtn.textContent = "Open Release Page";
        openBtn.addEventListener("click", () => openDefaultBrowser(res.releaseUrl));
        actions.appendChild(openBtn);
        updBox.appendChild(actions);
      } catch (err) {
        updBox.textContent = err?.message || "Could not check for updates.";
      } finally {
        checkBtn.disabled = false;
      }
    };
    checkBtn.addEventListener("click", runUpdateCheck);

    overlay.appendChild(panel);
    overlay.addEventListener("keydown", event => {
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        panel.querySelectorAll("button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])")
      ).filter(el => !el.closest("[hidden]"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !focusable.includes(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !focusable.includes(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    });
    ["pointerdown", "mousedown", "mouseup", "pointerup", "dblclick"].forEach(t => {
      overlay.addEventListener(t, event => event.stopPropagation());
    });
    overlay.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopPropagation();
    });
    overlay.addEventListener("wheel", event => {
      event.stopPropagation();
      if (event.target === overlay) event.preventDefault();
    }, { passive: false });
    overlay.addEventListener("click", event => {
      event.stopPropagation();
      if (event.target === overlay) closeSettingsModal();
    });
    const setLedMeter = (ratio, forcedTone = "") => {
      const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
      const lit = Math.round(clamped * METER_SEGS);
      audioSegs.forEach((seg, idx) => {
        if (idx >= lit) {
          seg.removeAttribute("data-on");
        } else if (forcedTone) {
          seg.setAttribute("data-on", forcedTone);
        } else if (idx >= 13) {
          seg.setAttribute("data-on", "err");
        } else if (idx >= 10) {
          seg.setAttribute("data-on", "warn");
        } else {
          seg.setAttribute("data-on", "ok");
        }
      });
    };
    const pollAudioStatus = async () => {
      const invoke = getInvoke();
      if (!invoke || !state.settingsModal || state.settingsModal.overlay !== overlay) return;
      try {
        const s = await invoke("get_audio_status");
        if (!state.settingsModal || state.settingsModal.overlay !== overlay) return;
        const activeVid = findActiveOnScreenVideo();
        const pct = Math.round(Math.max(0, Math.min(1, Number(s?.peak || 0))) * 100);
        let label = "Idle (no video)";
        let barTone = "";
        let barScale = 0;
        if (s?.muted) {
          label = s.userMuted ? "Muted (app)" : (s.hiddenMuted ? "Muted (hidden)" : "Muted (OS mixer)");
          barTone = "err";
          barScale = 0.19;
        } else if (!activeVid && pct === 0) {
          label = "Idle (no video)";
        } else if (activeVid && activeVid.muted) {
          label = "Video muted";
          barTone = "warn";
          barScale = 0.19;
        } else {
          label = s?.supported ? `Active ${pct}%` : "Active";
          barScale = Math.max(0, Math.min(1, Number(s?.peak || 0)));
        }
        audioStatusText.textContent = `Audio: ${label}`;
        setLedMeter(barScale, barTone);
      } catch {
        if (state.settingsModal?.overlay === overlay) {
          audioStatusText.textContent = "Audio: unavailable";
          setLedMeter(0);
        }
      }
    };
    pollAudioStatusRef = pollAudioStatus;
    document.body.appendChild(overlay);
    state.settingsModal = { overlay, previousFocus, audioTimer: null, stopAudioPolling };
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => overlay.setAttribute("data-open", "1"));
    } else {
      overlay.setAttribute("data-open", "1");
    }
    try { panel.focus({ preventScroll: true }); } catch {}
    if (opts.checkUpdates) {
      selectTab("updates");
      runUpdateCheck();
    } else if (opts.tab) {
      selectTab(opts.tab);
    } else if (getInvoke()) {
      // Populate initial meter readout once without keeping a background interval off the Audio tab.
      pollAudioStatus();
    }
  }

  window.__ignowApplySettings = function (next) {
    if (next && typeof next === "object") {
      const prevSavedBorderless = state.settings.borderlessTitlebar;
      state.settings = { ...DEFAULT_SETTINGS, ...next };
      if (pendingBorderlessPatch || borderlessRestartPending) {
        state.settings.borderlessTitlebar = prevSavedBorderless;
      } else if (typeof next.borderlessTitlebar === "boolean") {
        activeBorderless = next.borderlessTitlebar;
      }
      if (state.settings.muteAppAudio) {
        document.querySelectorAll("video, audio").forEach(v => {
          if (!v.muted) {
            v.dataset.ignowEngineMuted = "1";
            setVideoMuted(v, true);
          }
        });
      }
      if (state.settings.muteReelsByDefault && state.userAudioPreference === "auto") {
        state.userAudioPreference = "muted";
      } else if (!state.settings.muteReelsByDefault && state.userAudioPreference === "muted") {
        state.userAudioPreference = "auto";
      }
      applySettingsClasses();
    }
  };

  // Tauri injects the settings captured when the window was created, so every
  // full page load starts from launch-time values. Fetch the current ones.
  // (Electron already injects live settings.)
  async function refreshSettingsFromHost() {
    const invoke = getInvoke();
    if (!invoke || window.__IGNOW_ELECTRON__) return;
    try {
      const live = await invoke("get_settings");
      // A mute choice made while this was in flight is newer than the reply.
      if (!live || typeof live !== "object" || defaultMutePersistSeq > 0) return;
      window.__ignowApplySettings(live);
      window.__ignowSyncTitlebar?.();
      document.querySelectorAll("video").forEach(v => {
        if (!v.muted && shouldKeepVideoMuted(v)) setVideoMuted(v, true);
      });
    } catch {
      // Pages outside instagram.com have no IPC access; keep injected settings.
    }
  }

  window.__ignowSyncAudioState = function (payload) {
    if (!payload || typeof payload !== "object") return;
    if (typeof payload.manualMute === "boolean") {
      state.settings.muteAppAudio = payload.manualMute;
    }
    const shouldMute = Boolean(payload.muted || state.settings.muteAppAudio);
    state.engineAudioMuted = shouldMute;
    const prevSuppressed = state.volumeGuardSuppressed;
    state.volumeGuardSuppressed = true;
    try {
      document.querySelectorAll("video, audio").forEach(el => {
        if (shouldMute) {
          if (!el.muted) {
            el.dataset.ignowEngineMuted = "1";
            el.muted = true;
          }
        } else if (el.dataset.ignowEngineMuted === "1") {
          delete el.dataset.ignowEngineMuted;
          if (!state.settings.muteAppAudio) {
            el.muted = false;
          }
        }
      });
    } finally {
      state.volumeGuardSuppressed = prevSuppressed;
    }
  };
  const IG_SHORTHAND_HOSTS = new Set(["reel", "reels", "p", "tv", "stories", "explore", "direct"]);
  const IG_ALLOWED_HOSTS = new Set(["instagram.com", "www.instagram.com", "m.instagram.com"]);

  function isForbiddenInstagramPath(pathname) {
    const p = String(pathname || "/");
    if (p.startsWith("//")) return true;
    const lower = p.toLowerCase();
    return lower === "/linkshim"
      || lower.startsWith("/linkshim/")
      || lower === "/l.php"
      || lower.startsWith("/l.php/");
  }

  function parseInstagramOpenUrl(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed || trimmed.length > 2048) return null;
    if (/[\s\u0000-\u001f\u007f\\]/.test(trimmed) || /%(?:5c|00|0a|0d)/i.test(trimmed)) return null;

    const normalizeHttps = candidate => {
      if (!candidate || candidate.length > 2048) return null;
      if (/[\s\u0000-\u001f\u007f\\]/.test(candidate) || /%(?:5c|00|0a|0d)/i.test(candidate)) return null;
      try {
        const parsed = new URL(candidate);
        if (parsed.protocol !== "https:") return null;
        if (parsed.username || parsed.password || parsed.port) return null;
        const host = parsed.hostname.toLowerCase();
        if (!IG_ALLOWED_HOSTS.has(host)) return null;
        const path = parsed.pathname && parsed.pathname.startsWith("/") ? parsed.pathname : "/";
        if (path.includes("\\") || /%(?:5c|00|0a|0d)/i.test(path) || isForbiddenInstagramPath(path)) {
          return null;
        }
        return `https://www.instagram.com${path}${parsed.search}${parsed.hash}`;
      } catch {
        return null;
      }
    };

    if (/^ignow:\/\//i.test(trimmed)) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.username || parsed.password || parsed.port) return null;
        const host = parsed.hostname.toLowerCase();
        if (host === "open") {
          const inner = parsed.searchParams.get("url") || "";
          return inner && !/^ignow:\/\//i.test(inner.trim()) ? normalizeHttps(inner.trim()) : null;
        }
        // `ignow://` typed in front of a full link: "https" is read as the host.
        if (host === "https" && parsed.pathname.startsWith("//")) {
          return normalizeHttps(`https:${parsed.pathname}${parsed.search}${parsed.hash}`);
        }
        if (IG_ALLOWED_HOSTS.has(host)) {
          return normalizeHttps(`https://www.instagram.com${parsed.pathname || "/"}${parsed.search}${parsed.hash}`);
        }
        if (IG_SHORTHAND_HOSTS.has(host)) {
          const tail = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "/";
          return normalizeHttps(`https://www.instagram.com/${host}${tail}${parsed.search}${parsed.hash}`);
        }
        return null;
      } catch {
        return null;
      }
    }

    if (/^https:\/\//i.test(trimmed)) return normalizeHttps(trimmed);
    if (/^(?:(?:www|m)\.)?instagram\.com(?:\/|\?|#|$)/i.test(trimmed)) {
      return normalizeHttps(`https://${trimmed}`);
    }
    return null;
  }

  function navigateToInstagramUrl(url) {
    if (typeof window.__ignowNavigateForTest === "function") {
      window.__ignowNavigateForTest(url);
      return;
    }
    window.location.assign(url);
  }

  function ensureOpenUrlStyle() {
    if (document.getElementById("ignow-open-url-style")) return;
    const style = document.createElement("style");
    style.id = "ignow-open-url-style";
    style.textContent = `
      .ignow-open-url-modal {
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background: rgba(10, 9, 12, 0.72);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      }
      .ignow-open-url-panel {
        width: min(520px, 94vw);
        background: var(--st-bg, #141216);
        color: var(--st-text, #f4f1f2);
        border: 1px solid var(--st-border, rgba(255, 255, 255, 0.12));
        border-radius: 16px;
        box-shadow: 0 24px 72px rgba(0, 0, 0, 0.62);
        padding: 20px 22px 18px;
      }
      .ignow-open-url-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 12px;
      }
      .ignow-open-url-title {
        margin: 0;
        font-size: 16px;
        font-weight: 700;
        letter-spacing: -0.01em;
      }
      .ignow-open-url-close {
        width: 30px;
        height: 30px;
        border: 0;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.08);
        color: #f4f1f2;
        font-size: 18px;
        cursor: pointer;
      }
      .ignow-open-url-close:hover { background: rgba(255, 255, 255, 0.16); }
      .ignow-open-url-close:focus-visible,
      .ignow-open-url-input:focus-visible,
      .ignow-open-url-submit:focus-visible,
      .ignow-open-url-cancel:focus-visible {
        outline: 2px solid #e1306c;
        outline-offset: 2px;
      }
      .ignow-open-url-hint {
        margin: 0 0 12px;
        font-size: 12.5px;
        color: #a69ea2;
        line-height: 1.45;
      }
      .ignow-open-url-input {
        width: 100%;
        box-sizing: border-box;
        height: 40px;
        padding: 0 12px;
        border-radius: 10px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: #1c1920;
        color: #f4f1f2;
        font-size: 13.5px;
      }
      .ignow-open-url-error {
        min-height: 18px;
        margin: 8px 0 12px;
        font-size: 12px;
        color: #ff6b8b;
      }
      .ignow-open-url-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
      }
      .ignow-open-url-cancel,
      .ignow-open-url-submit {
        height: 34px;
        padding: 0 14px;
        border-radius: 9px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      .ignow-open-url-cancel {
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: transparent;
        color: #d6cfd2;
      }
      .ignow-open-url-cancel:hover { background: rgba(255, 255, 255, 0.08); }
      .ignow-open-url-submit {
        border: 0;
        background: var(--st-accent, #c91f5c);
        color: #fff;
      }
      .ignow-open-url-submit:hover { background: #b11a50; }
      @media (prefers-reduced-motion: reduce) {
        .ignow-open-url-modal,
        .ignow-open-url-panel { transition: none !important; animation: none !important; }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function closeOpenUrlModal() {
    if (!state.openUrlModal) return;
    const { overlay, onKeyDown, prevFocus } = state.openUrlModal;
    state.openUrlModal = null;
    if (onKeyDown) window.removeEventListener("keydown", onKeyDown, true);
    if (overlay && overlay.isConnected) overlay.remove();
    if (prevFocus && typeof prevFocus.focus === "function" && prevFocus.isConnected) {
      try { prevFocus.focus({ preventScroll: true }); } catch {}
    }
  }

  function openUrlModal() {
    if (state.openUrlModal) {
      const existingInput = state.openUrlModal.overlay?.querySelector(".ignow-open-url-input");
      if (existingInput) {
        existingInput.focus();
        existingInput.select();
      }
      return;
    }
    closeMenu(false);
    closeViewer();
    closeNoteClipModal();
    closeSettingsModal();
    const aboutEl = document.getElementById("__ignow_about");
    if (aboutEl) {
      if (typeof aboutEl.__ignowClose === "function") aboutEl.__ignowClose();
      else aboutEl.remove();
    }
    ensureOpenUrlStyle();

    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overlay = document.createElement("div");
    overlay.className = "ignow-open-url-modal";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "ignow-open-url-title");

    const panel = document.createElement("div");
    panel.className = "ignow-open-url-panel";

    const head = document.createElement("div");
    head.className = "ignow-open-url-head";
    const title = document.createElement("h2");
    title.id = "ignow-open-url-title";
    title.className = "ignow-open-url-title";
    title.textContent = "Open Instagram URL";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ignow-open-url-close";
    closeBtn.setAttribute("aria-label", "Close Open Instagram URL dialog");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", closeOpenUrlModal);
    head.append(title, closeBtn);

    const hint = document.createElement("p");
    hint.className = "ignow-open-url-hint";
    hint.textContent = `Paste an instagram.com or ignow:// link (${modKeyLabel()}+L).`;

    const form = document.createElement("form");
    form.noValidate = true;
    const input = document.createElement("input");
    input.type = "url";
    input.className = "ignow-open-url-input";
    input.placeholder = "https://www.instagram.com/reel/...";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("aria-label", "Instagram URL");

    const errEl = document.createElement("div");
    errEl.id = "ignow-open-url-error";
    errEl.className = "ignow-open-url-error";
    errEl.setAttribute("role", "alert");
    input.setAttribute("aria-describedby", errEl.id);

    const actions = document.createElement("div");
    actions.className = "ignow-open-url-actions";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "ignow-open-url-cancel";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", closeOpenUrlModal);
    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "ignow-open-url-submit";
    submitBtn.textContent = "Open";
    actions.append(cancelBtn, submitBtn);

    form.append(input, errEl, actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const canonical = parseInstagramOpenUrl(input.value);
      if (!canonical) {
        errEl.textContent = "Enter a valid instagram.com or ignow:// link.";
        input.setAttribute("aria-invalid", "true");
        input.focus();
        return;
      }
      input.removeAttribute("aria-invalid");
      closeOpenUrlModal();
      navigateToInstagramUrl(canonical);
    });
    input.addEventListener("input", () => {
      if (errEl.textContent) errEl.textContent = "";
      if (input.hasAttribute("aria-invalid")) input.removeAttribute("aria-invalid");
    });

    panel.append(head, hint, form);
    overlay.appendChild(panel);
    overlay.addEventListener("click", event => {
      if (event.target === overlay) closeOpenUrlModal();
    });
    overlay.addEventListener("wheel", event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { passive: false });
    overlay.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    });

    const onKeyDown = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeOpenUrlModal();
        return;
      }
      if (event.key === "Tab") {
        const focusables = [closeBtn, input, cancelBtn, submitBtn];
        const idx = focusables.indexOf(document.activeElement);
        event.preventDefault();
        const nextIdx = event.shiftKey
          ? (idx <= 0 ? focusables.length - 1 : idx - 1)
          : (idx === -1 || idx >= focusables.length - 1 ? 0 : idx + 1);
        focusables[nextIdx].focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    state.openUrlModal = { overlay, onKeyDown, prevFocus };
    (document.body || document.documentElement).appendChild(overlay);
    input.focus();

    if (navigator.clipboard?.readText) {
      Promise.resolve(navigator.clipboard.readText())
        .then(clip => {
          if (!state.openUrlModal || !input.isConnected || input.value.trim()) return;
          const canonical = parseInstagramOpenUrl(clip);
          if (canonical) {
            input.value = canonical;
            input.select();
          }
        })
        .catch(() => {});
    }
  }

  window.__ignowOpenSettings = openSettingsModal;
  window.__ignowOpenUrlDialog = openUrlModal;
  window.__ignowSyncTitlebar = syncTitlebarOverlay;
  window.__ignowActiveOnScreenVideo = findActiveOnScreenVideo;

  function closeInstagramVideo() {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch?.(() => {});
      return true;
    }

    const aboutEl = document.getElementById("__ignow_about");
    if (aboutEl) {
      if (typeof aboutEl.__ignowClose === "function") aboutEl.__ignowClose();
      else aboutEl.remove();
      return true;
    }

    const closeButton = Array.from(document.querySelectorAll("button, [role=button]"))
      .find(button => !button.closest(".ignow-sidebar-refresh, .ignow-sidebar-back, .ignow-sidebar-forward, .ignow-sidebar-downloader, .ignow-video-controls, .ignow-image-download-btn")
        && isVisible(button)
        && /close|dismiss/i.test(`${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""} ${button.querySelector("svg[aria-label]")?.getAttribute("aria-label") || ""} ${button.querySelector("svg title")?.textContent || ""}`));
    if (closeButton) {
      closeButton.click();
      return true;
    }

    const path = window.location.pathname;
    if (/^\/(?:(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv)|stories)(?:\/|$)/i.test(path) || document.querySelector("[role=dialog]")) {
      if (state.navIndex > 0) {
        return navigateBack();
      }
      window.location.href = "https://www.instagram.com/";
      return true;
    }
    return false;
  }

  document.addEventListener("click", event => {
    const targetEl = elementFromTarget(event.target);
    if (targetEl?.closest?.(".ignow-media-viewer, .ignow-media-menu, .ignow-video-controls, .ignow-settings-modal, .ignow-open-url-modal, .ignow-note-clip-modal, #__ignow_about, #ignow-titlebar-overlay")) return;
    if (isModalOverlayBlocking(event.target)) return;

    if (!event.ctrlKey && !event.metaKey) {
      closeMenu();
      return;
    }

    const media = mediaFromTarget(event.target) || mediaAtPoint(event.clientX, event.clientY);
    if (media instanceof HTMLImageElement) {
      event.preventDefault();
      event.stopImmediatePropagation();
      showViewer(media);
      return;
    }
    closeMenu();
  }, true);

  document.addEventListener("contextmenu", event => {
    if (elementFromTarget(event.target)?.closest?.(".ignow-video-controls, .ignow-media-viewer, .ignow-media-menu, .ignow-note-clip-modal, .ignow-settings-modal, .ignow-open-url-modal, #__ignow_about, #ignow-titlebar-overlay")
      || isModalOverlayBlocking(event.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const media = mediaFromTarget(event.target) || mediaAtPoint(event.clientX, event.clientY);
    const link = media ? null : (linkFromTarget(event.target) || linkAtPoint(event.clientX, event.clientY));
    if (!media && !link) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    if (media) {
      const kind = media instanceof HTMLVideoElement ? "video" : "image";
      const items = [
        {
          label: kind === "video"
            ? "Save video to Downloads/IG-Now"
            : "Save image to Downloads/IG-Now",
          action: () => saveMedia(media)
        },
        {
          label: "Download post (media + caption)",
          action: () => savePostBundle(media)
        },
        {
          label: "Copy caption text",
          action: () => copyCaptionText(media)
        },
        {
          label: "Open IG-Now Downloader...",
          action: () => openNativeDownloader(postUrlForMedia(media) || window.location.href, media)
        },
        {
          divider: true,
          label: kind === "video" ? "Open video post in default browser" : "Open post in default browser",
          action: () => openMediaInBrowser(media)
        }
      ];
      if (kind === "image") {
        items.unshift({ label: "View Image", action: prevFocus => showViewer(media, prevFocus) });
      }
      showMenu(items, event.clientX, event.clientY);
    } else {
      showMenu([
        { label: "Open link in default browser", action: () => openDefaultBrowser(link.href) }
      ], event.clientX, event.clientY);
    }
  }, true);

  function isTextEditableTarget(target) {
    const node = elementFromTarget(target);
    if (!node) return false;
    if (node.isContentEditable === true) return true;
    const el = node.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable=''], [contenteditable='plaintext-only'], [role='textbox']");
    if (!el) return false;
    if (el.tagName === "INPUT") {
      const t = String(el.type || "text").toLowerCase();
      if (t === "range" || t === "checkbox" || t === "radio" || t === "button" || t === "submit" || t === "reset") {
        return false;
      }
    }
    return true;
  }

  function zoomShortcutAction(event, allowBareKeys) {
    if (event.isComposing) return "";
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (event.key === "+" || event.key === "=" || event.code === "Equal" || event.code === "NumpadAdd") return "in";
      if (event.key === "-" || event.key === "_" || event.code === "Minus" || event.code === "NumpadSubtract") return "out";
      if (event.key === "0" || event.code === "Digit0" || event.code === "Numpad0") return "reset";
      return "";
    }
    if (allowBareKeys && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === "d" || event.key === "D" || event.code === "KeyD"
        || event.key === "+" || event.key === "=" || event.code === "Equal" || event.code === "NumpadAdd") return "in";
      if (event.key === "a" || event.key === "A" || event.code === "KeyA"
        || event.key === "-" || event.code === "Minus" || event.code === "NumpadSubtract") return "out";
    }
    return "";
  }

  // Match the typed letter, not the physical key: `code === "KeyQ"` is the A key
  // on AZERTY. The physical key is used only for non-Latin layouts (Cyrillic,
  // Greek, ...), whose keys never produce a Latin letter.
  function matchesLetterShortcut(event, letter) {
    const key = String(event.key || "").toLowerCase();
    if (key === letter) return true;
    const noLatinKey = !key || key === "unidentified" || (key.length === 1 && key > "\u024f");
    return noLatinKey && event.code === `Key${letter.toUpperCase()}`;
  }

  window.addEventListener("keydown", event => {
    const target = elementFromTarget(event.target);
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === ",") {
      event.preventDefault();
      event.stopImmediatePropagation();
      openSettingsModal();
      return;
    }
    if (!event.isComposing && !event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey)
      && matchesLetterShortcut(event, "l")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) openUrlModal();
      return;
    }
    if (!event.isComposing && !event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey)
      && matchesLetterShortcut(event, "q")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) getInvoke()?.("quit_app").catch(() => {});
      return;
    }
    if (!event.isComposing && !event.altKey) {
      const isF5 = event.key === "F5";
      const isModR = (event.ctrlKey || event.metaKey)
        && matchesLetterShortcut(event, "r");
      if (isF5 || isModR) {
        if (isTextEditableTarget(target) && event.shiftKey) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) return;
        refreshCurrentView({
          forceHard: Boolean(event.shiftKey || (isF5 && (event.ctrlKey || event.metaKey))),
          source: "shortcut"
        });
        return;
      }
    }
    if (state.settingsModal) return;
    if (state.openUrlModal) return;
    if (isAboutOverlayOpen()) return;
    if (state.viewer) {
      const viewerAction = zoomShortcutAction(event, !isTextEditableTarget(target));
      if (viewerAction) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (viewerAction === "in") setViewerScale((state.viewer.scale || 1) + 0.1);
        else if (viewerAction === "out") setViewerScale((state.viewer.scale || 1) - 0.1);
        else if (viewerAction === "reset") fitViewer();
        return;
      }
    } else {
      const allowBare = !(noteMusicState.modal || target?.closest?.(".ignow-note-clip-modal")) && !isTextEditableTarget(target);
      const zoomAction = zoomShortcutAction(event, allowBare);
      if (zoomAction) {
        const invoke = getInvoke();
        if (invoke) {
          event.preventDefault();
          event.stopImmediatePropagation();
          invoke("adjust_zoom", { action: zoomAction }).catch(() => {});
          return;
        }
      }
    }

    if (noteMusicState.modal || target?.closest?.(".ignow-note-clip-modal")) return;
    // Arrow keys belong to the volume slider while it has keyboard focus.
    if (target?.classList?.contains("ignow-video-controls__volume-slider")
      && (event.key === "ArrowLeft" || event.key === "ArrowRight"
        || event.key === "ArrowUp" || event.key === "ArrowDown")) {
      return;
    }
    if (isTextEditableTarget(target)) return;

    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopImmediatePropagation();
        navigateBack();
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        event.stopImmediatePropagation();
        navigateForward();
        return;
      }
    }

    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const video = activeVideoForKeyboard();
      if (!video) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      seekVideo(video, event.key === "ArrowLeft" ? -5 : 5);
      return;
    }

    if (event.__ignowSyntheticNavigation) return; // our own fallback — never re-navigate
    if (isStandaloneReelPage() && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      navigateReel(event.key === "ArrowUp" ? -reelPageStep() : reelPageStep());
    }
  }, true);

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    const target = elementFromTarget(event.target);
    if (isTextEditableTarget(target)
      && !target.closest?.(".ignow-video-controls, .ignow-note-clip-modal, .ignow-media-viewer, .ignow-settings-modal")) return;

    if (state.settingsModal) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeSettingsModal();
      return;
    }
    if (state.viewer) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeViewer();
      return;
    }
    if (noteMusicState.modal) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeNoteClipModal();
      return;
    }
    if (state.menu) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeMenu();
      return;
    }
    if (closeInstagramVideo()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);

  let lazyVideoControlsObserver = null;
  const observedLazyVideos = typeof WeakSet === "function" ? new WeakSet() : null;

  function isVideoNearViewport(video) {
    if (!(video instanceof HTMLVideoElement) || !video.isConnected) return false;
    if (!video.paused || video === state.activeVideo) return true;
    const rect = video.getBoundingClientRect();
    const vh = window.innerHeight || 720;
    return rect.height > 0 && rect.bottom >= -vh && rect.top <= vh * 2;
  }

  function trackLazyVideoControls(video) {
    if (!lazyVideoControlsObserver && typeof IntersectionObserver === "function") {
      lazyVideoControlsObserver = new IntersectionObserver(entries => {
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i];
          if (!entry.isIntersecting) continue;
          const target = entry.target;
          lazyVideoControlsObserver.unobserve(target);
          if (target instanceof HTMLVideoElement
            && target.isConnected
            && target.dataset.ignowNativeControls !== "1") {
            installNativeVideoControls(target, true);
          }
        }
      }, { rootMargin: "100% 0px" });
    }
    if (lazyVideoControlsObserver && observedLazyVideos && !observedLazyVideos.has(video)) {
      observedLazyVideos.add(video);
      lazyVideoControlsObserver.observe(video);
    }
  }

  function installNativeVideoControls(video, force = false, skipInitialCompactMeasure = false) {
    if (!(video instanceof HTMLVideoElement)) return;
    if (isGridVideoTile(video) && !isSearchCardVideo(video)) {
      if (video.paused && video.preload !== "none") video.preload = "none";
      return;
    }
    if (video.dataset.ignowNativeControls === "1") {
      applyDefaultVideoAudio(video);
      if (!video.paused && isStandaloneVideo(video)) {
        if (state.videoAudioUnlocked && video.muted && !shouldKeepVideoMuted(video)) {
          activateVideoAudio(video);
        } else if (shouldKeepVideoMuted(video) && !video.muted) {
          setVideoMuted(video, true);
        }
        if (video !== state.activeVideo) {
          state.activeVideo = video;
          pauseOtherVideos(video);
        }
      }
      return;
    }
    if (!force && !isVideoNearViewport(video)) {
      trackLazyVideoControls(video);
      return;
    }
    const host = video.parentElement;
    if (!host) return;

    neutralizeLinuxVideoBackdropBlur(video);
    scheduleLinuxBlurScan();

    video.dataset.ignowNativeControls = "1";
    video.controls = false;
    host.classList.add("ignow-video-host");

    const controls = document.createElement("div");
    controls.className = "ignow-video-controls";
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", "Video controls");

    const createButton = (label, title) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.title = title;
      button.setAttribute("aria-label", title);
      return button;
    };

    const playButton = createButton("\u25B6", "Play video");
    const volumeButton = createButton("", "Mute video (drag or hover for volume slider)");
    volumeButton.className = "ignow-video-controls__volume";
    volumeButton.innerHTML = volumeSvgMarkup("high");
    // Volume LEVEL slider (v2.1.0): hover/focus the mute button or drag the
    // track to reveal it; bidirectionally synchronized with Instagram's own
    // slider through the video element (single source of truth).
    const volumeGroup = document.createElement("div");
    volumeGroup.className = "ignow-video-controls__volume-group";
    const volumeSlider = document.createElement("input");
    volumeSlider.type = "range";
    volumeSlider.className = "ignow-video-controls__volume-slider";
    volumeSlider.min = "0";
    volumeSlider.max = "100";
    volumeSlider.step = "1";
    volumeSlider.value = "50";
    // Natively tabbable like the seek line (input default): a keyboard user
    // reaches it with Tab and adjusts with the arrows (the global keydown
    // seek handler deliberately yields to it — see the class guard there).
    volumeSlider.setAttribute("role", "slider");
    volumeSlider.setAttribute("aria-label", "Video volume level");
    volumeSlider.setAttribute("aria-valuemin", "0");
    volumeSlider.setAttribute("aria-valuemax", "100");
    volumeSlider.setAttribute("aria-valuenow", "50");
    volumeSlider.style.setProperty("--ignow-volume", "50%");
    volumeGroup.append(volumeButton, volumeSlider);
    const rewindButton = createButton("\u22125s", "Back 5 seconds (Left arrow)");
    rewindButton.className = "ignow-video-controls__skip";
    const forwardButton = createButton("+5s", "Forward 5 seconds (Right arrow)");
    forwardButton.className = "ignow-video-controls__skip";
    const prevButton = createButton("\u23EE", "Previous reel or scroll up (Up arrow)");
    prevButton.className = "ignow-video-controls__nav";
    const nextButton = createButton("\u23ED", "Next reel or scroll down (Down arrow)");
    nextButton.className = "ignow-video-controls__nav";
    const downloadButton = createButton("", "Open IG-Now Downloader (auto-inspect this video)");
    downloadButton.className = "ignow-video-controls__download";
    downloadButton.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M12 3v12"></path><path d="M7 10l5 5 5-5"></path><path d="M5 20h14"></path></svg>';
    const elapsedLabel = document.createElement("span");
    elapsedLabel.className = "ignow-video-controls__time";
    elapsedLabel.textContent = "0:00";

    const progressLine = document.createElement("input");
    progressLine.type = "range";
    progressLine.className = "ignow-video-controls__progress";
    progressLine.min = "0";
    progressLine.max = "100";
    progressLine.step = "0.1";
    progressLine.value = "0";
    progressLine.setAttribute("role", "slider");
    progressLine.setAttribute(
      "aria-label",
      "Video progress; click or drag the white line to seek"
    );
    progressLine.setAttribute("aria-valuemin", "0");
    progressLine.setAttribute("aria-valuemax", "100");
    progressLine.setAttribute("aria-valuenow", "0");
    progressLine.style.setProperty("--ignow-progress", "0%");

    const totalLabel = document.createElement("span");
    totalLabel.className = "ignow-video-controls__time ignow-video-controls__time--total";
    totalLabel.textContent = "0:00";

    // Order: play + volume + previous / next (LEFT cluster) | elapsed | −5s |
    // seek | +5s | total. Every IG-Now control lives in the bar's left half —
    // Instagram floats its own mute/fullscreen buttons over the bottom-right
    // corner of the video, so the right edge is reserved (104px padding) and
    // never overlapped (v2.1.0 layout fix).
    controls.append(
      playButton,
      volumeGroup,
      prevButton,
      nextButton,
      downloadButton,
      elapsedLabel,
      rewindButton,
      progressLine,
      forwardButton,
      totalLabel
    );
    // Compact mode: Search cards (muted hover previews) and narrow players
    // have no room for the navigation and skip pairs — they are hidden and
    // the arrow keys keep doing both jobs, leaving the progress line the
    // width. Measured from the VIDEO's rect (clientWidth is 0 for un-laid-
    // out hosts and would falsely compact) and RE-EVALUATED on every sync:
    // Instagram mounts media before layout settles, so a width decided once
    // at install time sticks wrong (observed: a 542px dialog stuck with the
    // compact bar, prev/next missing entirely — reads as "buttons dead").
    host.appendChild(controls);
    const updateCompactMode = () => {
      const width = video.getBoundingClientRect().width;
      const shouldCompact = isSearchCardVideo(video) || (width > 0 && width < 380);
      controls.classList.toggle("ignow-video-controls--compact", shouldCompact);
    };
    if (!skipInitialCompactMeasure) updateCompactMode();

    const formatVideoTime = seconds => {
      if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
      const totalSeconds = Math.floor(seconds);
      const minutes = Math.floor(totalSeconds / 60);
      const remainingSeconds = totalSeconds % 60;
      if (minutes < 60) return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
      const hours = Math.floor(minutes / 60);
      return `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
    };

    applyDefaultVideoAudio(video);
    if (!video.paused) {
      if (!isSearchCardVideo(video) && isWindowForeground()) {
        if (shouldKeepVideoMuted(video)) {
          if (!video.muted) setVideoMuted(video, true);
        } else if (isVideoActivelyOnScreen(video)) {
          activateVideoAudio(video);
        }
      }
      if (isStandaloneVideo(video)) pauseOtherVideos(video);
    }

    // Streams may report duration NaN/Infinity while buffered ranges already
    // know the playable end — fall back to seekable so the seek line keeps
    // working during those windows.
    const effectiveDuration = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
      try {
        if (video.seekable && video.seekable.length > 0) {
          const end = video.seekable.end(video.seekable.length - 1);
          if (Number.isFinite(end) && end > 0) return end;
        }
      } catch (error) {
        console.warn("IG-Now could not read the buffered duration:", error);
      }
      return 0;
    };

    // The aria-label is already set once at construction above — sync never
    // rewrites constant attributes (v2.1.0 perf fix).
    let lastProgressStr = "";
    let lastProgressInt = "";
    let lastElapsedText = "";
    let lastTotalText = "";
    let lastPausedState = null;
    const sync = () => {
      // The seek line's aria-label is CONSTANT — set it once (below), not on
      // every timeupdate (~4×/s per video): sync must not write attributes
      // that never change (v2.1.0 perf fix).
      applyDefaultVideoAudio(video);
      const duration = effectiveDuration();
      const progress = duration > 0
        ? Math.max(0, Math.min(1, video.currentTime / duration))
        : 0;
      const pct = progress * 100;
      const pctStep = Math.round(pct * 2) / 2;
      const pctStr = `${pctStep}%`;
      const pctInt = String(Math.round(pct));
      if (pctStr !== lastProgressStr) {
        lastProgressStr = pctStr;
        progressLine.value = String(pctStep);
        progressLine.style.setProperty("--ignow-progress", pctStr);
      }
      if (pctInt !== lastProgressInt) {
        lastProgressInt = pctInt;
        progressLine.setAttribute("aria-valuenow", pctInt);
      }
      const elapsedText = formatVideoTime(video.currentTime);
      if (elapsedText !== lastElapsedText) {
        lastElapsedText = elapsedText;
        elapsedLabel.textContent = elapsedText;
      }
      const totalText = formatVideoTime(duration);
      if (totalText !== lastTotalText) {
        lastTotalText = totalText;
        totalLabel.textContent = totalText;
      }
      const isPaused = Boolean(video.paused);
      if (isPaused !== lastPausedState) {
        lastPausedState = isPaused;
        playButton.textContent = isPaused ? "\u25B6" : "\u23F8";
        playButton.title = isPaused ? "Play video" : "Pause video";
        playButton.setAttribute("aria-label", playButton.title);
      }
      syncVolume();
    };

    const seekBy = seconds => {
      const duration = effectiveDuration();
      if (!(duration > 0)) return;
      const nextTime = Math.max(0, Math.min(duration, video.currentTime + seconds));
      try {
        if (typeof video.fastSeek === "function") video.fastSeek(nextTime);
      } catch (error) {
        console.warn("IG-Now fast seeking is unavailable; using normal seeking:", error);
      }
      try {
        video.currentTime = nextTime;
      } catch (error) {
        console.warn("IG-Now could not seek this video with the arrow key:", error);
      }
      sync();
    };

    const seekToFraction = fraction => {
      const duration = effectiveDuration();
      if (!(duration > 0)) return;
      const nextTime = Math.max(0, Math.min(1, fraction)) * duration;
      try {
        if (typeof video.fastSeek === "function") video.fastSeek(nextTime);
      } catch (error) {
        console.warn("IG-Now fast seeking is unavailable; using normal seeking:", error);
      }
      try {
        video.currentTime = nextTime;
      } catch (error) {
        console.warn("IG-Now could not seek this video:", error);
      }
      sync();
    };

    // Volume: the video element is the SINGLE SOURCE OF TRUTH. The mute
    // button flips `muted`; the level slider writes `volume`; and every
    // `volumechange` — ours, Instagram's native slider, the page player —
    // re-mirrors the element state back into the UI. IG-Now's icon/track and
    // Instagram's own vertical slider can therefore never disagree, in
    // either direction (v2.1.0 synchronization).
    // The icon reflects the AUDIBLE level (muted counts as off), matching
    // how Instagram's own icon reacts to its native slider.
    let lastVolSignature = "";
    let lastSliderPct = -1;
    const volumeSliderSync = () => {
      const isSilenced = Boolean(video.muted || !Number.isFinite(video.volume) || video.volume <= 0.005);
      const level = isSilenced ? 0 : video.volume;
      const pct = Math.round(Math.max(0, Math.min(1, level)) * 100);
      if (pct === lastSliderPct) return;
      lastSliderPct = pct;
      volumeSlider.value = String(pct);
      volumeSlider.setAttribute("aria-valuenow", String(pct));
      volumeSlider.setAttribute("aria-valuetext", `${pct}%`);
      volumeSlider.style.setProperty("--ignow-volume", `${pct}%`);
    };
    const syncVolume = () => {
      const isMuted = Boolean(video.muted || !Number.isFinite(video.volume) || video.volume <= 0.005);
      const levelKind = isMuted ? "muted" : audibleIconForVolume(video.volume);
      const sig = `${levelKind}:${Math.round((isMuted ? 0 : video.volume) * 100)}`;
      if (sig !== lastVolSignature) {
        lastVolSignature = sig;
        volumeButton.innerHTML = volumeSvgMarkup(levelKind);
        volumeButton.title = isMuted ? "Unmute video" : "Mute video";
        volumeButton.setAttribute("aria-label", volumeButton.title);
        volumeButton.setAttribute("aria-pressed", String(!isMuted));
        volumeButton.dataset.ignowMutedState = isMuted ? "muted" : "audible";
        volumeButton.classList.toggle("ignow-video-controls__volume--muted", isMuted);
      }
      volumeSliderSync();
    };
    controlActions.set(volumeButton, () => {
      state.activeVideo = video;
      try {
        const wasSilenced = Boolean(video.muted || !Number.isFinite(video.volume) || video.volume <= 0.005);
        setMediaMuteSynced(video, !wasSilenced, true);
        if (wasSilenced) {
          state.videoAudioUnlocked = true;
          if (video.paused && !isSearchCardVideo(video)) video.play()?.catch?.(() => {});
        }
      } catch (error) {
        console.warn("IG-Now could not toggle the video mute:", error);
      }
      syncVolume();
    });

    // The volume slider shares the seek line's bulletproof pointer path:
    // the window-capture delegation resolves it BY POINT (overlay-proof),
    // captures the pointer, and rAF-coalesces drags (see the seek section).
    // Writes go through setVideoVolume — `muted` is never touched, so a
    // chosen mute state survives level adjustments; silent-at-zero behaves
    // exactly like Instagram's own slider (drag to the far left = silent,
    // drag back = audible again).
    seekDelegates.set(volumeSlider, {
      activate: () => {
        state.activeVideo = video;
        // Hold the track open for the whole drag: pointer capture can carry
        // the pointer off the group (hover ends, the class keeps it open).
        volumeGroup.classList.add("ignow-volume-open");
      },
      // Pointer drags end by BLURRING the slider: Chromium keeps :focus-visible
      // on range inputs after a mouse-initiated focus, which would otherwise
      // leave the track permanently expanded — squeezing the seek line and
      // shifting the bar layout until the next click elsewhere (observed in
      // the Edge suite: the seek line shrank to its 28px minimum after one
      // volume drag). Keyboard use never pointer-downs, so arrows users are
      // unaffected and keep the expanded track while focused.
      release: () => {
        volumeGroup.classList.remove("ignow-volume-open");
        try {
          volumeSlider.blur(); // drop :focus-visible so the track collapses
        } catch (error) {
          console.warn("IG-Now could not collapse the volume slider:", error);
        }
      },
      seek: fraction => {
        try {
          const nextVol = Math.max(0, Math.min(1, fraction));
          setVideoVolume(video, nextVol);
          if (nextVol > 0.005 && video.muted && !state.settings?.muteAppAudio) {
            setMediaMuteSynced(video, false, true);
          } else {
            markAudioUserControlled(video);
          }
          state.videoAudioUnlocked = true;
        } catch (error) {
          console.warn("IG-Now could not set the video volume:", error);
        }
        syncVolume();
      }
    });

    const startSearchHoverPreview = () => {
      if (!isSearchCardVideo(video)) return;
      video.volume = 0.1;
      setVideoMuted(video, true);
      pauseOtherVideos(video);
      video.play().catch(() => {});
      sync();
    };

    const stopSearchHoverPreview = () => {
      if (!isSearchCardVideo(video)) return;
      if (!video.paused) video.pause();
      sync();
    };

    const listenerAc = typeof AbortController === "function" ? new AbortController() : null;
    const sigOpt = listenerAc ? { signal: listenerAc.signal } : undefined;
    host.addEventListener("pointerenter", startSearchHoverPreview, sigOpt);
    host.addEventListener("pointerleave", stopSearchHoverPreview, sigOpt);

    const toggle = () => {
      state.activeVideo = video;
      if (isSearchCardVideo(video)) {
        video.volume = 0.1;
        setVideoMuted(video, true);
      } else {
        activateVideoAudio(video);
      }
      if (video.paused) video.play().catch(() => {});
      else video.pause();
    };

    const teardown = () => {
      listenerAc?.abort();
      controls.remove();
      delete video.dataset.ignowNativeControls;
      videoControllers.delete(video);
      observedLazyVideos?.delete(video);
      lazyVideoControlsObserver?.unobserve?.(video);
      if (video.isConnected) {
        trackLazyVideoControls(video);
      } else {
        observedDeferredVideos?.delete(video);
        deferredVideoObserver?.unobserve?.(video);
      }
    };

    videoControllers.set(video, { seek: seekBy, toggle, refresh: sync, teardown });
    controlActions.set(playButton, toggle);
    controlActions.set(rewindButton, () => {
      state.activeVideo = video;
      seekBy(-5);
    });
    controlActions.set(forwardButton, () => {
      state.activeVideo = video;
      seekBy(5);
    });
    controlActions.set(prevButton, () => {
      state.activeVideo = video;
      navigateReel(-reelPageStep());
    });
    controlActions.set(nextButton, () => {
      state.activeVideo = video;
      navigateReel(reelPageStep());
    });
    controlActions.set(downloadButton, () => {
      state.activeVideo = video;
      const postUrl = postUrlForMedia(video) || normalizeInstagramPostUrl(window.location.href) || window.location.href;
      return openNativeDownloader(postUrl, video);
    });
    // The seek line itself gets NO element-level pointer listeners: the
    // window-capture delegation above is the single pointer path (see the
    // ROOT CAUSE note there). Registering here keeps the delegate paired
    // with this video even after Instagram re-parents the controls.
    seekDelegates.set(progressLine, {
      activate: () => {
        state.activeVideo = video;
      },
      seek: seekToFraction
    });

    ["click", "dblclick", "pointerdown", "pointermove", "pointerup", "pointercancel", "input", "change"]
      .forEach(type => {
      controls.addEventListener(type, event => event.stopPropagation());
    });
    controls.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopPropagation();
    });

    progressLine.addEventListener("input", () => {
      state.activeVideo = video;
      seekToFraction(Number(progressLine.value) / 100);
    }, sigOpt);
    volumeSlider.addEventListener("input", () => {
      state.activeVideo = video;
      try {
        const nextVol = Math.max(0, Math.min(1, Number(volumeSlider.value) / 100));
        setVideoVolume(video, nextVol);
        if (nextVol > 0.005 && video.muted && !state.settings?.muteAppAudio) {
          setMediaMuteSynced(video, false, true);
        } else {
          markAudioUserControlled(video);
        }
        state.videoAudioUnlocked = true;
      } catch (error) {
        console.warn("IG-Now could not set the video volume:", error);
      }
      syncVolume();
    }, sigOpt);

    video.addEventListener("timeupdate", sync, sigOpt);
    video.addEventListener("loadedmetadata", () => {
      resetVideoStateOnSourceChange(video);
      updateCompactMode();
      sync();
    }, sigOpt);
    video.addEventListener("durationchange", sync, sigOpt);
    video.addEventListener("playing", updateCompactMode, sigOpt);
    video.addEventListener("volumechange", () => {
      try {
        if (!state.volumeGuardSuppressed && !isSearchCardVideo(video)) {
          if (state.engineAudioMuted || state.settings?.muteAppAudio) {
            if (!video.muted) setVideoMuted(video, true);
          } else {
            const now = Date.now();
            const fromAutoSync = state.autoNativeSyncActive || (now - Number(video.dataset.ignowAutoNativeSyncAt || 0) < 500);
            const fromNativeBtn = !fromAutoSync && now - Number(video.dataset.ignowNativeToggleAt || 0) < 500;
            if (fromNativeBtn) {
              video.dataset.ignowMutedByIgnow = video.muted ? "1" : "";
              video.dataset.ignowAutoUnmuted = "";
              state.userAudioPreference = video.muted ? "muted" : "unmuted";
              markAudioUserControlled(video);
              if (!isSearchCardVideo(video) && !state.settings?.muteAppAudio) {
                persistDefaultMutePreference(Boolean(video.muted));
              }
            } else if (!fromAutoSync && video.dataset.ignowAudioUserActivated === "1") {
              if (video.muted && video.dataset.ignowMutedByIgnow !== "1") {
                // A later mute on another video still applies to this one.
                if (!shouldKeepVideoMuted(video)) video.muted = false;
              } else if (!video.muted && video.dataset.ignowMutedByIgnow === "1") {
                video.muted = true;
              }
            } else if (!fromAutoSync && video.dataset.ignowAutoUnmuted === "1"
              && video.dataset.ignowMutedByIgnow !== "1"
              && video.muted && !shouldKeepVideoMuted(video) && isVideoActivelyOnScreen(video)) {
              setVideoMuted(video, false);
              if (!video.paused) scheduleNativeMuteSync(video, false);
            }
          }
        }
      } catch (error) {
        console.warn("IG-Now could not keep the video audio as the user set it:", error);
      }
      syncVolume();
    }, sigOpt);
    video.addEventListener("play", () => {
      resetVideoStateOnSourceChange(video);
      const rect = video.getBoundingClientRect();
      if (rect.height <= 0) return;
      const isSearchCardHovered = host.matches(":hover") || video.matches(":hover");
      if (isSearchCardVideo(video) && !isSearchCardHovered) {
        video.pause();
        return;
      }
      if (!isSearchCardVideo(video) && isWindowForeground()) {
        if (shouldKeepVideoMuted(video)) {
          if (!video.muted) setVideoMuted(video, true);
        } else if (isVideoActivelyOnScreen(video)) {
          activateVideoAudio(video);
        }
      }
      pauseOtherVideos(video);
      state.activeVideo = video;
      sync();
    }, sigOpt);
    video.addEventListener("pause", sync, sigOpt);
    syncVolume();
    sync();
  }

  function elementInStageViewport(el, sr) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    return cx >= sr.left - 8 && cx <= sr.right + 8 && cy >= sr.top - 8 && cy <= sr.bottom + 8;
  }

  function activeStageVideo(stage, stageRect = null) {
    if (!(stage instanceof Element)) return null;
    const videos = Array.from(stage.querySelectorAll("video"));
    if (!videos.length) return null;
    const sr = stageRect || stage.getBoundingClientRect();
    if (sr.width <= 0 || sr.height <= 0) return videos[0];
    return videos.find(video => isPostVideo(video) && elementInStageViewport(video, sr)) || null;
  }

  function findImageStageHost(image) {
    if (!isPostImage(image)) return null;
    const inPostContainer = Boolean(image.closest("article, [role='dialog']"));
    if (!inPostContainer && image.closest("a[href]")) return null;
    const imgRect = image.getBoundingClientRect();
    if (!inPostContainer && (imgRect.width < 320 || imgRect.height < 260)) {
      return null;
    }

    let stage = image.closest("ul")?.parentElement || image.parentElement;
    while (stage instanceof Element && stage.matches("picture, a, li, ul")) {
      const parent = stage.parentElement;
      if (!parent || parent.matches("body, html, main, section")) break;
      stage = parent;
    }
    // Climb out of wide multi-slide carousel tracks, horizontal scroll wrappers, and
    // nested transform layers into the clipped viewport box (typically `[role="presentation"]`
    // alongside Instagram's Next/Tag controls) so the corner button stays visible onscreen.
    let sr = stage instanceof Element ? stage.getBoundingClientRect() : null;
    for (let hop = 0; stage instanceof Element && hop < 5; hop += 1) {
      const parent = stage.parentElement;
      if (!parent || parent.matches("article, [role='dialog'], body, html, main, section")) break;
      const pr = parent.getBoundingClientRect();
      const horizontalStrip = stage.scrollWidth > stage.clientWidth + 8
        || sr.width > imgRect.width * 1.25;
      const clippedViewportWrapper = Math.abs(pr.width - imgRect.width) <= 48
        && pr.height >= 120
        && pr.height <= imgRect.height + 72
        && (stage.getAttribute("role") !== "presentation"
          && (parent.getAttribute("role") === "presentation"
            || Boolean(parent.querySelector("[aria-label*='Next' i], [aria-label*='Go Back' i]"))));
      if (!horizontalStrip && !clippedViewportWrapper) break;
      stage = parent;
      sr = pr;
    }
    if (!(stage instanceof Element) || stage.matches("body, html, main, section, header, nav, aside")) {
      return null;
    }
    const stageRect = sr || stage.getBoundingClientRect();
    if (stageRect.width < 120 || stageRect.height < 120) return null;
    if (activeStageVideo(stage, stageRect)) return null;
    return stage;
  }

  function hasBottomRightNativeButton(stage, stageRect = stage.getBoundingClientRect()) {
    const sr = stageRect;
    if (sr.width <= 0 || sr.height <= 0) return false;
    return Array.from(stage.querySelectorAll("button, [role='button']")).some(el => {
      if (el.closest(".ignow-image-download-btn, .ignow-video-controls")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right >= sr.right - 56 && r.bottom >= sr.bottom - 56;
    });
  }

  function activeStageImage(stage, fallbackImage, stageRect = stage.getBoundingClientRect()) {
    const sr = stageRect;
    const imgs = Array.from(stage.querySelectorAll("img")).filter(isPostImage);
    const inViewport = imgs.find(img => elementInStageViewport(img, sr));
    return inViewport || fallbackImage || imgs[0] || null;
  }

  const mountedImageStages = typeof WeakMap === "function" ? new WeakMap() : null;
  const offscreenImages = typeof WeakSet === "function" ? new WeakSet() : null;
  const observedImages = typeof WeakSet === "function" ? new WeakSet() : null;
  const pendingImages = new Set();
  const dirtyImageStages = new Set();
  let imageVisibilityObserver = null;
  let visibilityScanHook = null;

  function queueImagesInNode(node) {
    if (!(node instanceof Element)) return;
    if (node instanceof HTMLImageElement) {
      pendingImages.add(node);
      return;
    }
    const imgs = node.querySelectorAll?.("img");
    if (!imgs || !imgs.length) return;
    for (let i = 0; i < imgs.length; i += 1) {
      pendingImages.add(imgs[i]);
    }
  }

  function markDirtyImageStagesIn(scope) {
    const root = scope instanceof Element
      ? (scope.closest("article, [role='dialog']") || scope)
      : null;
    if (!root) return;
    queueImagesInNode(root);
    const btns = root.querySelectorAll?.(".ignow-image-download-btn");
    if (!btns || !btns.length) return;
    for (let i = 0; i < btns.length; i += 1) {
      if (btns[i].parentElement) dirtyImageStages.add(btns[i].parentElement);
    }
  }

  function unobserveImage(image) {
    if (!image) return;
    imageVisibilityObserver?.unobserve?.(image);
    observedImages?.delete(image);
    offscreenImages?.delete(image);
  }

  function unobserveDetachedImagesInNode(node) {
    if (!imageVisibilityObserver || !(node instanceof Element)) return;
    if (node instanceof HTMLImageElement) {
      unobserveImage(node);
      return;
    }
    const imgs = node.querySelectorAll?.("img");
    if (!imgs || !imgs.length) return;
    for (let i = 0; i < imgs.length; i += 1) {
      unobserveImage(imgs[i]);
    }
  }

  function trackImageVisibility(image) {
    if (!imageVisibilityObserver && typeof IntersectionObserver === "function") {
      imageVisibilityObserver = new IntersectionObserver(entries => {
        let becameVisible = false;
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i];
          if (!entry.target.isConnected) {
            unobserveImage(entry.target);
            continue;
          }
          if (entry.isIntersecting) {
            const wasOffscreen = offscreenImages?.has(entry.target);
            if (wasOffscreen) offscreenImages.delete(entry.target);
            if (mountedImageStages?.has(entry.target)) {
              unobserveImage(entry.target);
            } else if (wasOffscreen || !mountedImageStages?.has(entry.target)) {
              pendingImages.add(entry.target);
              becameVisible = true;
            }
          } else {
            offscreenImages?.add(entry.target);
          }
        }
        if (becameVisible) visibilityScanHook?.();
      }, { rootMargin: "300px 10000px" });
    }
    if (imageVisibilityObserver && observedImages && !observedImages.has(image)) {
      observedImages.add(image);
      imageVisibilityObserver.observe(image);
    }
  }

  function installNativeImageControls(image, checkedStages = null) {
    if (!state.settings?.showImageDownloadButton) return;
    if (!(image instanceof HTMLImageElement)) return;
    if (image.getAttribute("aria-hidden") === "true" || image.src?.startsWith("data:")) return;
    if (image.naturalWidth > 0 && (image.naturalWidth < 120 || image.naturalHeight < 120)) return;
    if (image.parentElement?.classList?.contains("ignow-video-host")) return;
    if (image.closest("header, nav, aside, .ignow-video-controls, .ignow-media-viewer, #__ignow_about")) return;
    if (!image.closest("article, [role='dialog']") && image.closest("a[href]")) return;
    const mounted = mountedImageStages?.get(image);
    if (mounted && mounted.stage.isConnected && mounted.btn.isConnected && mounted.btn.parentElement === mounted.stage) {
      if (!checkedStages || checkedStages.has(mounted.stage)) return;
      checkedStages.add(mounted.stage);
      return;
    }

    trackImageVisibility(image);
    if (offscreenImages?.has(image)) return;

    const stage = findImageStageHost(image);
    if (!stage) return;
    const stageRect = stage.getBoundingClientRect();
    if (!elementInStageViewport(image, stageRect)) return;
    if (!stage.classList.contains("ignow-image-host") && getComputedStyle(stage).position === "static") {
      stage.classList.add("ignow-image-host");
    }

    let btn = Array.from(stage.children).find(el => el.classList?.contains("ignow-image-download-btn")) || null;
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ignow-image-download-btn";
      btn.setAttribute("aria-label", "Open IG-Now Downloader (save image or carousel)");
      btn.title = "Open IG-Now Downloader (save image or carousel)";
      btn.innerHTML =
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M12 3v12"></path><path d="m7 10 5 5 5-5"></path><path d="M5 20h14"></path></svg>';
      btn.addEventListener("contextmenu", event => {
        event.preventDefault();
        event.stopPropagation();
      });
      stage.appendChild(btn);
    }

    btn.classList.toggle("ignow-image-download-btn--lifted", hasBottomRightNativeButton(stage, stageRect));
    mountedImageStages?.set(image, { stage, btn });
    unobserveImage(image);
    checkedStages?.add(stage);
    controlActions.set(btn, () => {
      const targetImg = activeStageImage(stage, image);
      const postUrl = postUrlForMedia(targetImg) || normalizeInstagramPostUrl(window.location.href) || "";
      return openNativeDownloader(postUrl, targetImg);
    });
  }

  const linuxPerfRuleCount = typeof WeakMap === "function" ? new WeakMap() : null;
  let linuxPerfStyleEl = null;
  let linuxBlurScanTimer = null;
  let linuxBlurLoadHooked = false;
  let lastCheckedStyleSignature = "";

  function linuxStyleSheetSignature(sheets) {
    if (!sheets || !sheets.length) return "0";
    let total = 0;
    for (let i = 0; i < sheets.length; i += 1) {
      const s = sheets[i];
      if (!s || s.ownerNode === style || s.ownerNode === linuxPerfStyleEl) continue;
      try {
        total += s.cssRules?.length || 0;
      } catch {
        // Ignore cross-origin stylesheets.
      }
    }
    return `${sheets.length}:${total}`;
  }

  function isLinuxWebKitRuntime() {
    return /Linux/i.test(String(navigator?.platform || ""))
      && !/(?:Chrome|Chromium|Edg)\//i.test(String(navigator?.userAgent || ""));
  }

  function ensureLinuxPerfBaseStyle() {
    if (!isLinuxWebKitRuntime()) return null;
    const targetParent = document.head || document.documentElement;
    if (!targetParent) return null;
    if (!linuxPerfStyleEl || !linuxPerfStyleEl.isConnected) {
      linuxPerfStyleEl = document.getElementById("__ignow-linux-perf");
      if (!linuxPerfStyleEl) {
        linuxPerfStyleEl = document.createElement("style");
        linuxPerfStyleEl.id = "__ignow-linux-perf";
        linuxPerfStyleEl.textContent =
          ".ignow-media-viewer, .ignow-note-clip-modal { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; background: rgba(0, 0, 0, 0.9) !important; }\n" +
          ".ignow-video-controls button, .ignow-video-controls__time { text-shadow: 0 1px 0 rgba(0, 0, 0, 0.9) !important; }\n" +
          ".ignow-video-controls__progress, .ignow-video-controls__volume-slider, .ignow-image-download-btn { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55) !important; }\n" +
          ".ignow-video-controls__progress::-webkit-slider-thumb, .ignow-video-controls__volume-slider::-webkit-slider-thumb { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55) !important; }\n" +
          ".ignow-video-controls__progress::-moz-range-thumb { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55) !important; }\n" +
          "video ~ img[aria-hidden='true'], .ignow-linux-no-blur { filter: none !important; -webkit-filter: none !important; opacity: 0.14 !important; }\n";
        targetParent.appendChild(linuxPerfStyleEl);
      }
    }
    return linuxPerfStyleEl;
  }

  function neutralizeLinuxVideoBackdropBlur(video) {
    if (!isLinuxWebKitRuntime() || !(video instanceof HTMLVideoElement)) return;
    const stage = video.parentElement?.parentElement || video.parentElement;
    if (!stage) return;
    const hiddenImgs = stage.querySelectorAll("img[aria-hidden='true']");
    for (let i = 0; i < hiddenImgs.length; i += 1) {
      hiddenImgs[i].classList.add("ignow-linux-no-blur");
    }
  }

  function isIgnowOwnStyleSheet(s, perfEl = linuxPerfStyleEl) {
    if (!s || s.ownerNode === style || s.ownerNode === perfEl) return true;
    const ownerId = s.ownerNode?.id;
    if (ownerId === "__ignow-linux-perf" || ownerId === "__ignow-tools-style") return true;
    if (s.ownerNode === undefined) {
      try {
        const firstSel = s.cssRules?.[0]?.selectorText || "";
        if (/^\.ignow-media-viewer\b/.test(firstSel)) return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  function scheduleLinuxBlurScan(force = false) {
    if (!isLinuxWebKitRuntime()) return;
    const sheets = document.styleSheets;
    const sig = linuxStyleSheetSignature(sheets);
    if (!force && document.readyState === "complete" && lastCheckedStyleSignature === sig && linuxBlurScanTimer === null) {
      return;
    }
    if (document.readyState === "complete") {
      syncLinuxBlurMitigation();
      return;
    }
    let totalRules = 0;
    if (sheets) {
      for (let i = 0; i < sheets.length; i += 1) {
        const s = sheets[i];
        if (isIgnowOwnStyleSheet(s, linuxPerfStyleEl)) continue;
        try {
          totalRules += s.cssRules?.length || 0;
        } catch {
          // Ignore cross-origin stylesheets.
        }
        if (totalRules > 200) break;
      }
    }
    if (totalRules > 0 && totalRules <= 200) {
      syncLinuxBlurMitigation();
      return;
    }
    if (!linuxBlurLoadHooked) {
      linuxBlurLoadHooked = true;
      window.addEventListener("load", () => syncLinuxBlurMitigation(), { once: true });
    }
  }

  // On Linux WebKitGTK (Skia + software/DMABUF-disabled compositing), CSS blur()
  // and backdrop-filter: blur() layered over active <video> elements (e.g., Reels
  // ambient 140px blurred thumbnail) trigger CPU SkBlurEngine passes on the main
  // thread every frame, dropping playback to ~6-10 FPS. Neutralize blur filters
  // incrementally as stylesheets load or grow via insertRule() without altering
  // non-blur filters (brightness/invert), deferred off cold startup.
  function syncLinuxBlurMitigation() {
    const perfEl = ensureLinuxPerfBaseStyle();
    if (!perfEl) return;
    const sheets = document.styleSheets;
    if (!sheets || !sheets.length) return;
    const chunks = [];
    const scanRules = (rules, startIdx = 0, maxCount = Infinity) => {
      if (!rules) return startIdx;
      const limit = Math.min(rules.length, startIdx + maxCount);
      for (let i = startIdx; i < limit; i += 1) {
        const rule = rules[i];
        const styleObj = rule.style;
        const selector = rule.selectorText;
        if (styleObj && selector) {
          const filterVal = String(
            styleObj.getPropertyValue?.("filter")
            || styleObj.filter
            || styleObj.getPropertyValue?.("-webkit-filter")
            || styleObj.webkitFilter
            || ""
          );
          const backdropVal = String(
            styleObj.getPropertyValue?.("backdrop-filter")
            || styleObj.backdropFilter
            || styleObj.getPropertyValue?.("-webkit-backdrop-filter")
            || styleObj.webkitBackdropFilter
            || ""
          );
          if (/(?:blur\s*\(|url\s*\(#)/i.test(filterVal)) {
            const isLargeBgBlur = /blur\s*\(\s*(?:[4-9]\d|\d{3,})/i.test(filterVal);
            chunks.push(`${selector} { filter: none !important; -webkit-filter: none !important;${isLargeBgBlur ? " opacity: 0.14 !important;" : ""} }`);
          }
          if (/blur\s*\(/i.test(backdropVal)) {
            chunks.push(`${selector} { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }`);
          }
        }
        if (rule.cssRules?.length) {
          scanRules(rule.cssRules, 0, Infinity);
        }
      }
      return limit;
    };
    let hasMoreDeferred = false;
    for (let sIdx = 0; sIdx < sheets.length; sIdx += 1) {
      const sheet = sheets[sIdx];
      if (isIgnowOwnStyleSheet(sheet, perfEl)) continue;
      let rules = null;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      if (!rules) continue;
      const prevLen = linuxPerfRuleCount?.get(sheet) || 0;
      if (rules.length <= prevLen) continue;
      const nextIdx = scanRules(rules, prevLen, 2000);
      linuxPerfRuleCount?.set(sheet, nextIdx);
      if (nextIdx < rules.length) hasMoreDeferred = true;
    }
    if (chunks.length) {
      perfEl.appendChild(document.createTextNode("\n" + chunks.join("\n") + "\n"));
    }
    if (!hasMoreDeferred) {
      lastCheckedStyleSignature = linuxStyleSheetSignature(sheets);
    }
    if (hasMoreDeferred && linuxBlurScanTimer === null) {
      const runNext = () => {
        linuxBlurScanTimer = null;
        syncLinuxBlurMitigation();
      };
      if (typeof window.requestIdleCallback === "function") {
        linuxBlurScanTimer = window.requestIdleCallback(runNext, { timeout: 250 });
      } else {
        linuxBlurScanTimer = window.setTimeout(runNext, 16);
      }
    }
  }

  function scanVideos() {
    ensureLinuxPerfBaseStyle();
    scheduleLinuxBlurScan();
    if (activeBorderless && document.body && !document.getElementById("ignow-titlebar-overlay")) {
      syncTitlebarOverlay();
    }
    if (state.activeVideo && !state.activeVideo.isConnected) state.activeVideo = null;
    if (_ignowPlayingVideo && !_ignowPlayingVideo.isConnected) _ignowPlayingVideo = null;
    if (_ignowPlayingAudio && !_ignowPlayingAudio.isConnected) _ignowPlayingAudio = null;
    if (_ignowMutedVideo && !_ignowMutedVideo.isConnected) _ignowMutedVideo = null;
    const videos = document.querySelectorAll("video");
    for (let i = 0; i < videos.length; i += 1) {
      installNativeVideoControls(videos[i], false);
    }
    capOffscreenVideos(state.activeVideo, videos);
    if (isWindowForeground() && !state.settings?.muteAppAudio && !state.settings?.muteReelsByDefault && state.userAudioPreference !== "muted") {
      const onScreenPlaying = findActiveOnScreenVideo(videos);
      if (onScreenPlaying && !shouldKeepVideoMuted(onScreenPlaying)) {
        if (onScreenPlaying.muted && onScreenPlaying.dataset.ignowMutedByIgnow !== "1") {
          activateVideoAudio(onScreenPlaying);
        } else if (!onScreenPlaying.muted) {
          const cornerBtn = findNativeMuteButton(onScreenPlaying);
          if (cornerBtn && readNativeButtonMuted(cornerBtn) === true) {
            scheduleNativeMuteSync(onScreenPlaying, false);
          }
        }
      }
    }
    const checkedStages = new Set();
    document.querySelectorAll(".ignow-image-download-btn").forEach(btn => {
      const stage = btn.parentElement;
      if (!stage || !stage.isConnected) {
        btn.remove();
        return;
      }
      if (!dirtyImageStages.has(stage)) {
        checkedStages.add(stage);
        return;
      }
      const sr = stage.getBoundingClientRect();
      if (activeStageVideo(stage, sr) || !activeStageImage(stage, null, sr)) {
        btn.remove();
      } else {
        checkedStages.add(stage);
      }
    });
    dirtyImageStages.clear();
    if (pendingImages.size) {
      const batch = Array.from(pendingImages);
      pendingImages.clear();
      for (let i = 0; i < batch.length; i += 1) {
        if (batch[i].isConnected) installNativeImageControls(batch[i], checkedStages);
      }
    }
    installSidebarBackButton(false);
    syncNoteMusicClipButton();
  }

  const noteMusicState = {
    tracksById: new Map(),
    tracksByTitle: new Map(),
    lastTrack: null,
    activeTrackKey: "",
    committedClip: null,
    modal: null,
    modalReqId: 0,
    lastRemoveBtn: null,
    lastRemoveParent: null,
    lastFloating: false,
    lastClipBtn: null,
    lastBtnLabel: null,
    originalFetch: typeof window.fetch === "function" ? window.fetch.bind(window) : null
  };

  function formatMmSs(ms) {
    const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${String(sec).padStart(2, "0")}`;
  }

  function recordMusicTrack(raw, { updateLastTrack = true } = {}) {
    if (!raw || typeof raw !== "object") return null;
    const title = String(raw.title || "").trim();
    const audioClusterId = String(raw.audio_cluster_id || "").trim();
    const audioAssetId = String(raw.audio_asset_id || raw.id || "").trim();
    if (!title && !audioClusterId && !audioAssetId) return null;
    const key = audioClusterId || audioAssetId || title.toLowerCase();
    const existing = noteMusicState.tracksById.get(key);
    const durationRaw = Number(raw.duration_in_ms);
    const durationMs = Number.isFinite(durationRaw) && durationRaw > 0
      ? Math.max(1000, durationRaw)
      : (existing?.durationMs || 30000);
    const highlights = Array.isArray(raw.highlight_start_times_in_ms)
      ? raw.highlight_start_times_in_ms.map(Number).filter(n => Number.isFinite(n) && n >= 0)
      : (existing?.highlights || []);
    const fullCandidate = normalizeMediaUrl(
      raw.fast_start_progressive_download_url || raw.progressive_download_url || ""
    );
    const previewCandidate = normalizeMediaUrl(raw.web_30s_preview_download_url || "");
    const record = {
      key,
      id: String(raw.id || audioAssetId || audioClusterId || key),
      audioClusterId: audioClusterId || existing?.audioClusterId || "",
      audioAssetId: audioAssetId || existing?.audioAssetId || "",
      title: title || existing?.title || "Selected Song",
      artist: String(raw.display_artist || raw.artist_name || existing?.artist || "").trim(),
      durationMs,
      coverUrl: normalizeMediaUrl(raw.cover_artwork_uri || raw.cover_artwork_thumbnail_uri || "") || existing?.coverUrl || "",
      fullUrl: /^https?:\/\//i.test(fullCandidate) ? fullCandidate : (existing?.fullUrl || ""),
      previewUrl: /^https?:\/\//i.test(previewCandidate) ? previewCandidate : (existing?.previewUrl || ""),
      highlights,
      isExplicit: Boolean(raw.is_explicit ?? existing?.isExplicit)
    };
    if (noteMusicState.tracksById.has(key)) noteMusicState.tracksById.delete(key);
    if (record.audioAssetId && record.audioAssetId !== key && noteMusicState.tracksById.has(record.audioAssetId)) {
      noteMusicState.tracksById.delete(record.audioAssetId);
    }
    const idNeeded = record.audioAssetId && record.audioAssetId !== key ? 2 : 1;
    while (noteMusicState.tracksById.size + idNeeded > 200) {
      const oldest = noteMusicState.tracksById.keys().next().value;
      if (oldest === undefined) break;
      noteMusicState.tracksById.delete(oldest);
    }
    noteMusicState.tracksById.set(key, record);
    if (record.audioAssetId && record.audioAssetId !== key) {
      noteMusicState.tracksById.set(record.audioAssetId, record);
    }
    if (record.title) {
      const tKey = record.title.toLowerCase();
      const taKey = record.artist ? `${tKey}|${record.artist.toLowerCase()}` : "";
      if (noteMusicState.tracksByTitle.has(tKey)) noteMusicState.tracksByTitle.delete(tKey);
      if (taKey && noteMusicState.tracksByTitle.has(taKey)) noteMusicState.tracksByTitle.delete(taKey);
      const titleNeeded = taKey ? 2 : 1;
      while (noteMusicState.tracksByTitle.size + titleNeeded > 300) {
        const oldest = noteMusicState.tracksByTitle.keys().next().value;
        if (oldest === undefined) break;
        noteMusicState.tracksByTitle.delete(oldest);
      }
      noteMusicState.tracksByTitle.set(tKey, record);
      if (taKey) {
        noteMusicState.tracksByTitle.set(taKey, record);
      }
    }
    if (updateLastTrack) noteMusicState.lastTrack = record;
    return record;
  }

  function cacheMusicTracksFromObject(root) {
    if (!root || typeof root !== "object") return;
    const stack = [[root, 0]];
    const seen = new WeakSet();
    let visited = 0;
    while (stack.length && visited < 4000) {
      const [node, depth] = stack.pop();
      if (!node || typeof node !== "object" || seen.has(node) || depth > 20) continue;
      seen.add(node);
      visited += 1;
      if (!Array.isArray(node) && (node.audio_cluster_id || node.web_30s_preview_download_url || node.fast_start_progressive_download_url) && (node.title || node.duration_in_ms)) {
        recordMusicTrack(node);
      }
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i -= 1) {
          if (node[i] && typeof node[i] === "object") stack.push([node[i], depth + 1]);
        }
      } else {
        const vals = Object.values(node);
        for (let i = vals.length - 1; i >= 0; i -= 1) {
          if (vals[i] && typeof vals[i] === "object") stack.push([vals[i], depth + 1]);
        }
      }
    }
  }

  function cacheMusicTracksFromText(text) {
    if (typeof text !== "string") return;
    if (!text.includes("audio_cluster_id") && !text.includes("web_30s_preview_download_url") && !text.includes("music_asset_info")) {
      return;
    }
    const cleaned = text.replace(/^\s*for\s*\(;;\);/, "");
    const lines = cleaned.indexOf("\n") === -1 ? [cleaned] : cleaned.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line || (line[0] !== "{" && line[0] !== "[")) continue;
      try {
        cacheMusicTracksFromObject(JSON.parse(line));
      } catch {
        // Ignore non-JSON chunks.
      }
    }
  }

  function mutateMusicNoteInfo(node, clip, depth = 0) {
    if (!node || typeof node !== "object" || depth > 14) return false;
    let changed = false;
    if (!Array.isArray(node) && node.music_note_create_info && typeof node.music_note_create_info === "object") {
      node.music_note_create_info.start_time = Math.round(clip.startMs);
      node.music_note_create_info.duration = Math.round(clip.durationMs);
      changed = true;
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (let i = 0; i < children.length; i += 1) {
      if (children[i] && typeof children[i] === "object" && mutateMusicNoteInfo(children[i], clip, depth + 1)) {
        changed = true;
      }
    }
    return changed;
  }

  function patchMusicNoteRequestBody(body) {
    const clip = noteMusicState.committedClip;
    if (!clip || !body) return { body, patched: false };
    try {
      if ((ArrayBuffer.isView(body) || body instanceof ArrayBuffer || Object.prototype.toString.call(body) === "[object ArrayBuffer]")
        && typeof TextDecoder === "function"
        && typeof TextEncoder === "function") {
        const decoded = new TextDecoder().decode(body);
        if (!decoded.includes("music_note_create_info")) return { body, patched: false };
        const strRes = patchMusicNoteRequestBody(decoded);
        if (!strRes.patched) return { body, patched: false };
        const encoded = new TextEncoder().encode(strRes.body);
        const isArrBuf = body instanceof ArrayBuffer || Object.prototype.toString.call(body) === "[object ArrayBuffer]";
        return { body: isArrBuf ? encoded.buffer : encoded, patched: true };
      }
      if (typeof body === "string") {
        if (!body.includes("music_note_create_info")) return { body, patched: false };
        const trimmed = body.trim();
        if (trimmed.startsWith("{")) {
          const parsed = JSON.parse(trimmed);
          let changed = mutateMusicNoteInfo(parsed, clip);
          if (!changed && typeof parsed.variables === "string" && parsed.variables.includes("music_note_create_info")) {
            try {
              const innerVars = JSON.parse(parsed.variables);
              if (mutateMusicNoteInfo(innerVars, clip)) {
                parsed.variables = JSON.stringify(innerVars);
                changed = true;
              }
            } catch {}
          }
          if (changed) {
            return { body: JSON.stringify(parsed), patched: true };
          }
          return { body, patched: false };
        }
        const params = new URLSearchParams(body);
        const varsRaw = params.get("variables");
        if (varsRaw) {
          const parsedVars = JSON.parse(varsRaw);
          if (mutateMusicNoteInfo(parsedVars, clip)) {
            params.set("variables", JSON.stringify(parsedVars));
            return { body: params.toString(), patched: true };
          }
        }
      } else if (typeof URLSearchParams === "function" && body instanceof URLSearchParams) {
        const varsRaw = body.get("variables");
        if (varsRaw && varsRaw.includes("music_note_create_info")) {
          const parsedVars = JSON.parse(varsRaw);
          if (mutateMusicNoteInfo(parsedVars, clip)) {
            const next = new URLSearchParams(body);
            next.set("variables", JSON.stringify(parsedVars));
            return { body: next, patched: true };
          }
        }
      } else if (typeof FormData === "function" && body instanceof FormData) {
        const varsRaw = body.get("variables");
        if (typeof varsRaw === "string" && varsRaw.includes("music_note_create_info")) {
          const parsedVars = JSON.parse(varsRaw);
          if (mutateMusicNoteInfo(parsedVars, clip)) {
            const next = new FormData();
            const patchedVarsJson = JSON.stringify(parsedVars);
            let replaced = false;
            body.forEach((value, key) => {
              if (key === "variables") {
                if (!replaced) {
                  next.append("variables", patchedVarsJson);
                  replaced = true;
                }
              } else {
                next.append(key, value);
              }
            });
            if (!replaced) next.set("variables", patchedVarsJson);
            return { body: next, patched: true };
          }
        }
      }
    } catch {
      // Never break outgoing requests on malformed payloads.
    }
    return { body, patched: false };
  }

  function resolveAttachedNoteTrack(removeBtn) {
    let fallbackTexts = [];
    let scope = removeBtn?.parentElement || null;
    for (let depth = 0; depth < 5 && scope; depth += 1, scope = scope.parentElement) {
      const texts = Array.from(scope.querySelectorAll?.("span, div, p") || [])
        .filter(el => !el.closest?.(".ignow-note-clip-btn") && el.childElementCount === 0)
        .map(el => el.textContent?.trim() || "")
        .filter(Boolean);
      if (texts.length && !fallbackTexts.length) fallbackTexts = texts;
      for (let i = 0; i < texts.length; i += 1) {
        const titleKey = texts[i].toLowerCase();
        for (let j = i + 1; j < texts.length && j <= i + 3; j += 1) {
          const exactPair = noteMusicState.tracksByTitle.get(`${titleKey}|${texts[j].toLowerCase()}`);
          if (exactPair) return exactPair;
        }
      }
      for (let i = 0; i < texts.length; i += 1) {
        const hit = noteMusicState.tracksByTitle.get(texts[i].toLowerCase());
        if (hit) return hit;
      }
    }
    if (noteMusicState.lastTrack) return noteMusicState.lastTrack;
    return {
      key: fallbackTexts[0] || "note-track",
      id: "",
      audioClusterId: "",
      audioAssetId: "",
      title: fallbackTexts[0] || "Selected Song",
      artist: fallbackTexts[1] || "",
      durationMs: 30000,
      coverUrl: "",
      fullUrl: "",
      previewUrl: "",
      highlights: [],
      isExplicit: false
    };
  }

  async function ensureFullTrackMetadata(track) {
    if (track.fullUrl || (!track.audioClusterId && !track.audioAssetId)) return track;
    const doFetch = noteMusicState.originalFetch || window.fetch;
    if (typeof doFetch !== "function") return track;
    try {
      const body = new URLSearchParams({
        audio_cluster_id: track.audioClusterId || track.audioAssetId,
        original_sound_audio_asset_id: track.audioAssetId || track.audioClusterId
      }).toString();
      const res = await doFetch("https://www.instagram.com/api/v1/clips/music/", {
        method: "POST",
        credentials: "include",
        headers: {
          ...instagramApiHeaders(),
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body
      });
      if (!res?.ok) return track;
      const json = typeof res.json === "function" ? await res.json() : JSON.parse(await res.text());
      const asset = json?.metadata?.music_info?.music_asset_info;
      if (asset) {
        const stillActive = !noteMusicState.activeTrackKey || noteMusicState.activeTrackKey === track.key;
        return recordMusicTrack({ ...track, ...asset }, { updateLastTrack: stillActive }) || track;
      }
    } catch {
      // Keep preview fallback when clips/music is unavailable.
    }
    return track;
  }

  function deterministicWaveformPeaks(seedStr, count = 60) {
    let h = 2166136261;
    for (let i = 0; i < seedStr.length; i += 1) {
      h ^= seedStr.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    const bars = [];
    for (let i = 0; i < count; i += 1) {
      h = (Math.imul(h ^ (i + 17), 1664525) + 1013904223) >>> 0;
      bars.push(0.24 + ((h % 76) / 100));
    }
    return bars;
  }

  async function decodeWaveformPeaksIfAllowed(url, count = 60, signal = null) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const doFetch = noteMusicState.originalFetch || window.fetch;
    if (!url || !AudioCtx || typeof doFetch !== "function" || signal?.aborted) return null;
    try {
      const fetchOpts = signal ? { mode: "cors", signal } : { mode: "cors" };
      const res = await doFetch(url, fetchOpts);
      if (signal?.aborted || !res?.ok || typeof res.arrayBuffer !== "function") return null;
      const buf = await res.arrayBuffer();
      if (signal?.aborted) return null;
      const ctx = new AudioCtx();
      try {
        const decoded = await ctx.decodeAudioData(buf);
        const chan = decoded.getChannelData(0);
        const step = Math.max(1, Math.floor(chan.length / count));
        const peaks = [];
        for (let i = 0; i < count; i += 1) {
          let peak = 0;
          const start = i * step;
          const end = Math.min(chan.length, start + step);
          for (let j = start; j < end; j += Math.max(1, Math.floor(step / 24))) {
            const v = Math.abs(chan[j]);
            if (v > peak) peak = v;
          }
          peaks.push(Math.max(0.18, Math.min(1, peak)));
        }
        return peaks;
      } finally {
        ctx.close?.().catch?.(() => {});
      }
    } catch {
      return null;
    }
  }

  function closeNoteClipModal() {
    noteMusicState.modalReqId += 1;
    const modalState = noteMusicState.modal;
    if (!modalState) return;
    noteMusicState.modal = null;
    state.noteClipModal = null;
    modalState.cleanup?.();
    modalState.overlay.remove();
    if (modalState.previousFocus?.isConnected && typeof modalState.previousFocus.focus === "function") {
      try { modalState.previousFocus.focus({ preventScroll: true }); } catch {
        try { modalState.previousFocus.focus(); } catch {}
      }
    }
  }

  function updateNoteClipButtonLabel() {
    const btn = noteMusicState.lastClipBtn?.isConnected
      ? noteMusicState.lastClipBtn
      : document.querySelector(".ignow-note-clip-btn");
    if (!btn) return;
    noteMusicState.lastClipBtn = btn;
    const clip = noteMusicState.committedClip;
    const label = clip
      ? `Clip ${formatMmSs(clip.startMs)}\u2013${formatMmSs(clip.startMs + clip.durationMs)}`
      : "Select clip";
    if (noteMusicState.lastBtnLabel !== label) {
      noteMusicState.lastBtnLabel = label;
      btn.textContent = label;
    }
  }

  async function openNoteClipModal(initialTrack, triggerBtn) {
    ensureNoteClipStyle();
    closeNoteClipModal();
    const reqId = (noteMusicState.modalReqId += 1);
    const expectedTrackKey = initialTrack?.key || "";
    if (expectedTrackKey && expectedTrackKey !== noteMusicState.activeTrackKey) {
      noteMusicState.activeTrackKey = expectedTrackKey;
      noteMusicState.committedClip = null;
    }
    const previousFocus = triggerBtn || document.activeElement;
    let track = await ensureFullTrackMetadata(initialTrack);
    if (noteMusicState.modalReqId !== reqId) return;
    if (triggerBtn && !triggerBtn.isConnected) return;
    if (expectedTrackKey && noteMusicState.activeTrackKey && noteMusicState.activeTrackKey !== expectedTrackKey) return;
    if (noteMusicState.lastRemoveBtn?.isConnected) {
      const currentAttached = resolveAttachedNoteTrack(noteMusicState.lastRemoveBtn);
      if (currentAttached?.key && expectedTrackKey
        && currentAttached.key !== expectedTrackKey
        && currentAttached.key !== track.key) {
        noteMusicState.activeTrackKey = currentAttached.key;
        noteMusicState.committedClip = null;
        return;
      }
    }
    if (track?.key) noteMusicState.activeTrackKey = track.key;
    const totalMs = Math.max(1000, track.durationMs || 30000);
    const committed = noteMusicState.committedClip?.trackKey === track.key
      ? noteMusicState.committedClip
      : null;
    let clipDurationMs = Math.min(totalMs, Math.max(Math.min(5000, totalMs), committed?.durationMs || 30000));
    let startMs = Math.max(0, Math.min(totalMs - clipDurationMs, committed?.startMs || 0));

    const overlay = document.createElement("div");
    overlay.className = "ignow-note-clip-modal";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "ignow-clip-title");

    const card = document.createElement("section");
    card.className = "ignow-note-clip-card";

    const header = document.createElement("div");
    header.className = "ignow-note-clip-header";
    const cover = document.createElement("img");
    cover.className = "ignow-note-clip-cover";
    cover.alt = track.title;
    if (track.coverUrl) cover.src = track.coverUrl;
    const meta = document.createElement("div");
    meta.className = "ignow-note-clip-meta";
    const titleRow = document.createElement("div");
    titleRow.className = "ignow-note-clip-title-row";
    const titleEl = document.createElement("h2");
    titleEl.id = "ignow-clip-title";
    titleEl.className = "ignow-note-clip-title";
    titleEl.textContent = track.title;
    titleRow.appendChild(titleEl);
    if (track.isExplicit) {
      const exp = document.createElement("span");
      exp.className = "ignow-note-clip-explicit";
      exp.textContent = "E";
      exp.setAttribute("aria-label", "Explicit");
      titleRow.appendChild(exp);
    }
    const artistEl = document.createElement("div");
    artistEl.className = "ignow-note-clip-artist";
    artistEl.textContent = track.artist || "Instagram Audio";
    meta.append(titleRow, artistEl);
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ignow-note-clip-close";
    closeBtn.textContent = "\u00D7";
    closeBtn.setAttribute("aria-label", "Close clip selector");
    closeBtn.addEventListener("click", closeNoteClipModal);
    header.append(cover, meta, closeBtn);

    const audio = document.createElement("audio");
    audio.className = "ignow-note-clip-audio";
    audio.preload = "metadata";
    const audioUrl = track.fullUrl || track.previewUrl;
    if (audioUrl) audio.src = audioUrl;

    const controls = document.createElement("div");
    controls.className = "ignow-note-clip-controls";
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "ignow-note-clip-play";
    playBtn.textContent = "\u25B6";
    playBtn.setAttribute("aria-label", "Play clip preview");
    const progTrack = document.createElement("div");
    progTrack.className = "ignow-note-clip-progress";
    const progFill = document.createElement("div");
    progFill.className = "ignow-note-clip-progress-fill";
    progTrack.appendChild(progFill);
    const durBadge = document.createElement("span");
    durBadge.className = "ignow-note-clip-dur-badge";
    controls.append(playBtn, progTrack, durBadge);

    const waveform = document.createElement("div");
    waveform.className = "ignow-note-clip-waveform";
    waveform.tabIndex = 0;
    waveform.setAttribute("role", "slider");
    waveform.setAttribute("aria-label", "Music clip start position");
    waveform.setAttribute("aria-valuemin", "0");
    const winOverlay = document.createElement("div");
    winOverlay.className = "ignow-note-clip-window";
    const barsWrap = document.createElement("div");
    barsWrap.className = "ignow-note-clip-bars";
    const BAR_COUNT = 60;
    const barEls = [];
    const applyPeaks = peaks => {
      for (let i = 0; i < barEls.length; i += 1) {
        barEls[i].style.height = `${Math.round((peaks[i] ?? 0.5) * 100)}%`;
      }
    };
    for (let i = 0; i < BAR_COUNT; i += 1) {
      const b = document.createElement("span");
      b.className = "ignow-note-clip-bar";
      barEls.push(b);
      barsWrap.appendChild(b);
    }
    applyPeaks(deterministicWaveformPeaks(`${track.title}|${track.artist}|${track.id}`, BAR_COUNT));
    waveform.append(winOverlay, barsWrap);

    const timesRow = document.createElement("div");
    timesRow.className = "ignow-note-clip-times";
    const rangeLabel = document.createElement("span");
    const totalLabel = document.createElement("span");
    totalLabel.textContent = `Track ${formatMmSs(totalMs)}`;
    timesRow.append(rangeLabel, totalLabel);

    const durRow = document.createElement("div");
    durRow.className = "ignow-note-clip-dur-row";
    const durBtns = [5, 10, 15, 30]
      .filter(sec => sec * 1000 <= totalMs || sec === 5)
      .map(sec => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ignow-note-clip-pill";
        b.dataset.clipDuration = String(sec);
        b.textContent = `${sec}s`;
        b.addEventListener("click", () => setClipDuration(sec * 1000));
        return b;
      });
    const maxSec = Math.max(5, Math.min(30, Math.floor(totalMs / 1000)));
    const minSec = Math.min(5, maxSec);
    const durSlider = document.createElement("input");
    durSlider.type = "range";
    durSlider.className = "ignow-note-clip-range";
    durSlider.min = String(minSec);
    durSlider.max = String(maxSec);
    durSlider.step = "1";
    durSlider.setAttribute("aria-label", "Clip duration seconds");
    durSlider.addEventListener("input", () => setClipDuration(Number(durSlider.value) * 1000));
    durRow.append(...durBtns, durSlider);

    const chipsRow = document.createElement("div");
    chipsRow.className = "ignow-note-clip-chips";
    if (track.highlights?.length) {
      track.highlights.slice(0, 4).forEach(ms => {
        const clamped = Math.max(0, Math.min(totalMs - clipDurationMs, ms));
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "ignow-note-clip-pill";
        chip.dataset.highlightMs = String(ms);
        chip.textContent = `\u2605 ${formatMmSs(clamped)}`;
        chip.addEventListener("click", () => {
          setClipStart(ms, true);
        });
        chipsRow.appendChild(chip);
      });
    }

    const footer = document.createElement("div");
    footer.className = "ignow-note-clip-footer";
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "ignow-note-clip-pill";
    resetBtn.textContent = "Reset";
    resetBtn.addEventListener("click", () => {
      clipDurationMs = Math.min(totalMs, 30000);
      setClipStart(0, false);
    });
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "ignow-note-clip-pill";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", closeNoteClipModal);
    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "ignow-note-clip-apply";
    applyBtn.textContent = "Apply clip";
    applyBtn.addEventListener("click", () => {
      noteMusicState.committedClip = {
        trackKey: track.key,
        startMs: Math.round(startMs),
        durationMs: Math.round(clipDurationMs)
      };
      updateNoteClipButtonLabel();
      closeNoteClipModal();
    });
    footer.append(resetBtn, cancelBtn, applyBtn);

    card.append(header, controls, waveform, timesRow, durRow);
    if (chipsRow.childElementCount) card.appendChild(chipsRow);
    card.append(footer, audio);
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const waveformAc = typeof AbortController === "function" ? new AbortController() : null;
    let pendingSeekSec = null;
    let previewWindowNoticeShown = false;
    const isPreviewClipOutOfBounds = () => Number.isFinite(audio.duration)
      && audio.duration > 0
      && (startMs / 1000) >= audio.duration - 0.25;
    const maybeNotifyBoundedPreview = () => {
      if (previewWindowNoticeShown || noteMusicState.modal?.overlay !== overlay) return;
      previewWindowNoticeShown = true;
      showToast("Full track audio is unavailable; playing preview from start (selected clip time still applies).");
    };
    const barActiveState = new Uint8Array(BAR_COUNT).fill(255);
    const barPlayedState = new Uint8Array(BAR_COUNT).fill(255);
    let lastWinTransform = "";
    let lastProgTransform = "";
    let lastSecDur = -1;
    let lastRangeText = "";
    let lastValuemax = "";
    let lastValuenow = "";
    let lastValuetext = "";
    let lastPausedState = null;

    const renderState = () => {
      const maxStart = Math.max(0, totalMs - clipDurationMs);
      startMs = Math.max(0, Math.min(maxStart, startMs));
      const endMs = startMs + clipDurationMs;
      const leftPct = (startMs / totalMs) * 100;
      const widthFrac = Math.max(0.04, clipDurationMs / totalMs);
      const winTransform = `translateX(${leftPct.toFixed(2)}%) scaleX(${widthFrac.toFixed(4)})`;
      if (winTransform !== lastWinTransform) {
        lastWinTransform = winTransform;
        winOverlay.style.transform = winTransform;
      }

      const boundedPreview = isPreviewClipOutOfBounds();
      const curMs = Number.isFinite(audio.currentTime) ? audio.currentTime * 1000 : startMs;
      const previewOffsetMs = boundedPreview ? curMs : (curMs - startMs);
      const rel = clipDurationMs > 0 ? Math.max(0, Math.min(1, previewOffsetMs / clipDurationMs)) : 0;
      const fillFrac = audio.paused ? 0 : rel;
      const progTransform = `scaleX(${fillFrac.toFixed(4)})`;
      if (progTransform !== lastProgTransform) {
        lastProgTransform = progTransform;
        progFill.style.transform = progTransform;
      }

      const secDur = Math.round(clipDurationMs / 1000);
      if (secDur !== lastSecDur) {
        lastSecDur = secDur;
        durBadge.textContent = `${secDur}s`;
        durSlider.value = String(secDur);
        durBtns.forEach(b => b.setAttribute("aria-pressed", String(Number(b.dataset.clipDuration) === secDur)));
      }
      const rangeText = `${formatMmSs(startMs)} \u2013 ${formatMmSs(endMs)}`;
      if (rangeText !== lastRangeText) {
        lastRangeText = rangeText;
        rangeLabel.textContent = rangeText;
      }

      const maxAttr = String(Math.round(maxStart / 1000));
      const nowAttr = String(Math.round(startMs / 1000));
      const textAttr = `${formatMmSs(startMs)} to ${formatMmSs(endMs)}`;
      if (maxAttr !== lastValuemax) {
        lastValuemax = maxAttr;
        waveform.setAttribute("aria-valuemax", maxAttr);
      }
      if (nowAttr !== lastValuenow) {
        lastValuenow = nowAttr;
        waveform.setAttribute("aria-valuenow", nowAttr);
      }
      if (textAttr !== lastValuetext) {
        lastValuetext = textAttr;
        waveform.setAttribute("aria-valuetext", textAttr);
      }

      const playCutoff = audio.paused ? startMs : (boundedPreview ? startMs + curMs : curMs);
      for (let i = 0; i < BAR_COUNT; i += 1) {
        const barStart = (i / BAR_COUNT) * totalMs;
        const barEnd = ((i + 1) / BAR_COUNT) * totalMs;
        const active = barEnd > startMs && barStart < endMs ? 1 : 0;
        const played = active && !audio.paused && barStart <= playCutoff ? 1 : 0;
        if (barActiveState[i] !== active) {
          barActiveState[i] = active;
          barEls[i].setAttribute("data-active", active ? "1" : "0");
        }
        if (barPlayedState[i] !== played) {
          barPlayedState[i] = played;
          barEls[i].setAttribute("data-played", played ? "1" : "0");
        }
      }
      const isPaused = Boolean(audio.paused);
      if (isPaused !== lastPausedState) {
        lastPausedState = isPaused;
        playBtn.textContent = isPaused ? "\u25B6" : "\u25A0";
        playBtn.setAttribute("aria-label", isPaused ? "Play clip preview" : "Stop clip preview");
      }
    };

    const seekPreviewToStart = (notifyIfBounded = false) => {
      if (!audioUrl) return;
      const wantedSec = startMs / 1000;
      if (Number(audio.readyState) < 1) {
        pendingSeekSec = wantedSec;
        return;
      }
      pendingSeekSec = null;
      const bounded = isPreviewClipOutOfBounds();
      if (bounded && notifyIfBounded) maybeNotifyBoundedPreview();
      try { audio.currentTime = bounded ? 0 : wantedSec; } catch {}
    };

    let lastDragAudioSeekAt = 0;
    let deferredDragAudioSeek = false;
    const setClipStart = (ms, seekAudio = false, fromDrag = false) => {
      startMs = Math.max(0, Math.min(Math.max(0, totalMs - clipDurationMs), Math.round(ms)));
      if (seekAudio && !audio.paused) {
        if (fromDrag) {
          const now = Date.now();
          if (!lastDragAudioSeekAt || now - lastDragAudioSeekAt >= 60) {
            lastDragAudioSeekAt = now;
            deferredDragAudioSeek = false;
            seekPreviewToStart();
          } else {
            deferredDragAudioSeek = true;
          }
        } else {
          seekPreviewToStart();
        }
      }
      renderState();
    };

    function setClipDuration(ms) {
      const clampedMin = Math.min(5000, totalMs);
      clipDurationMs = Math.max(clampedMin, Math.min(Math.min(30000, totalMs), Math.round(ms)));
      startMs = Math.max(0, Math.min(totalMs - clipDurationMs, startMs));
      renderState();
    }

    let previewErrorShown = false;
    const reportPreviewUnavailable = () => {
      if (noteMusicState.modal?.overlay !== overlay) return;
      renderState();
      if (!previewErrorShown) {
        previewErrorShown = true;
        showToast("Preview audio is unavailable for this track.");
      }
    };

    playBtn.addEventListener("click", () => {
      if (!audioUrl) {
        showToast("Preview audio is unavailable for this track.");
        return;
      }
      if (!audio.paused) {
        audio.pause();
        renderState();
        return;
      }
      previewErrorShown = false;
      seekPreviewToStart(true);
      const playAttempt = audio.play();
      if (playAttempt && typeof playAttempt.then === "function") {
        playAttempt.then(renderState).catch(err => {
          if (err?.name === "AbortError") return;
          reportPreviewUnavailable();
        });
      } else {
        renderState();
      }
    });

    audio.addEventListener("loadedmetadata", () => {
      if (pendingSeekSec !== null) {
        const wanted = pendingSeekSec;
        pendingSeekSec = null;
        const bounded = Number.isFinite(audio.duration) && audio.duration > 0 && wanted >= audio.duration - 0.25;
        if (bounded && !audio.paused) maybeNotifyBoundedPreview();
        try { audio.currentTime = bounded ? 0 : wanted; } catch {}
        renderState();
      }
    });
    audio.addEventListener("timeupdate", () => {
      const loopLimitMs = isPreviewClipOutOfBounds() ? clipDurationMs : (startMs + clipDurationMs);
      if (!audio.paused && audio.currentTime * 1000 >= loopLimitMs) {
        seekPreviewToStart(false);
      }
      renderState();
    });
    audio.addEventListener("ended", () => {
      try { audio.pause(); } catch {}
      seekPreviewToStart();
      renderState();
    });
    audio.addEventListener("error", () => {
      try { audio.pause(); } catch {}
      reportPreviewUnavailable();
    });
    audio.addEventListener("pause", renderState);
    audio.addEventListener("play", renderState);

    let scrubbing = false;
    let scrubRect = null;
    let scrubRafId = null;
    let latestScrubX = 0;
    const scheduleScrubFrame = typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame.bind(window)
      : fn => window.setTimeout(fn, 16);
    const cancelScrubFrame = typeof window.cancelAnimationFrame === "function"
      ? window.cancelAnimationFrame.bind(window)
      : window.clearTimeout.bind(window);
    const invalidateScrubRect = () => { scrubRect = null; };
    const scrubFromClientX = (clientX, fromDrag = false) => {
      const rect = scrubRect && scrubRect.width ? scrubRect : waveform.getBoundingClientRect();
      scrubRect = rect;
      if (!rect.width) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const centerMs = ratio * totalMs;
      setClipStart(centerMs - clipDurationMs / 2, true, fromDrag);
    };
    const flushScrubMove = () => {
      scrubRafId = null;
      if (!scrubbing) return;
      scrubFromClientX(latestScrubX, true);
    };
    const cancelScrubRaf = () => {
      if (scrubRafId !== null) {
        cancelScrubFrame(scrubRafId);
        scrubRafId = null;
      }
    };
    const stopScrub = event => {
      if (!scrubbing) return;
      if (scrubRafId !== null) {
        cancelScrubRaf();
        scrubFromClientX(latestScrubX, false);
      } else if (deferredDragAudioSeek && !audio.paused) {
        seekPreviewToStart();
      }
      deferredDragAudioSeek = false;
      scrubbing = false;
      scrubRect = null;
      if (event?.pointerId !== undefined) {
        try { waveform.releasePointerCapture?.(event.pointerId); } catch {}
      }
    };
    waveform.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      scrubbing = true;
      lastDragAudioSeekAt = 0;
      deferredDragAudioSeek = false;
      scrubRect = waveform.getBoundingClientRect();
      latestScrubX = event.clientX;
      try { waveform.setPointerCapture?.(event.pointerId); } catch {}
      scrubFromClientX(event.clientX, false);
    });
    waveform.addEventListener("pointermove", event => {
      if (!scrubbing) return;
      latestScrubX = event.clientX;
      if (scrubRafId === null) {
        scrubRafId = scheduleScrubFrame(flushScrubMove);
      }
    });
    waveform.addEventListener("pointerup", stopScrub);
    waveform.addEventListener("pointercancel", () => {
      scrubbing = false;
      deferredDragAudioSeek = false;
      scrubRect = null;
      cancelScrubRaf();
    });
    waveform.addEventListener("lostpointercapture", () => {
      scrubbing = false;
      deferredDragAudioSeek = false;
      scrubRect = null;
      cancelScrubRaf();
    });
    window.addEventListener("resize", invalidateScrubRect);
    window.addEventListener("blur", stopScrub);

    waveform.addEventListener("keydown", event => {
      const step = event.shiftKey ? 5000 : 1000;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setClipStart(startMs - step, true);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setClipStart(startMs + step, true);
      } else if (event.key === "Home") {
        event.preventDefault();
        setClipStart(0, true);
      } else if (event.key === "End") {
        event.preventDefault();
        setClipStart(totalMs - clipDurationMs, true);
      }
    });

    ["pointerdown", "mousedown", "mouseup", "pointerup", "dblclick"].forEach(type => {
      overlay.addEventListener(type, event => event.stopPropagation());
    });
    overlay.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopPropagation();
    });
    overlay.addEventListener("wheel", event => {
      event.preventDefault();
      event.stopPropagation();
    }, { passive: false });
    overlay.addEventListener("click", event => {
      event.stopPropagation();
      if (event.target === overlay) closeNoteClipModal();
    });

    overlay.addEventListener("keydown", event => {
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        card.querySelectorAll("button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])")
      ).filter(el => el.offsetParent !== null || el === document.activeElement);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !focusable.includes(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !focusable.includes(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    });

    noteMusicState.modal = {
      overlay,
      previousFocus,
      cleanup: () => {
        waveformAc?.abort();
        cancelScrubRaf();
        pendingSeekSec = null;
        scrubRect = null;
        window.removeEventListener("resize", invalidateScrubRect);
        window.removeEventListener("blur", stopScrub);
        try {
          audio.pause();
          audio.removeAttribute("src");
          audio.load();
        } catch {}
      }
    };
    state.noteClipModal = noteMusicState.modal;
    renderState();
    try { waveform.focus({ preventScroll: true }); } catch {
      try { waveform.focus(); } catch {}
    }
    decodeWaveformPeaksIfAllowed(audioUrl, BAR_COUNT, waveformAc?.signal || null).then(peaks => {
      if (peaks && noteMusicState.modal?.overlay === overlay) applyPeaks(peaks);
    });
  }

  function syncNoteMusicClipButton() {
    if (!String(window.location?.pathname || "").startsWith("/direct")) return;
    let removeBtn = noteMusicState.lastRemoveBtn;
    if (!removeBtn || !removeBtn.isConnected) {
      removeBtn = document.querySelector("button[aria-label='Remove song'], [role='button'][aria-label='Remove song']");
      noteMusicState.lastRemoveBtn = removeBtn;
      noteMusicState.lastRemoveParent = null;
    }
    if (!removeBtn) {
      if (noteMusicState.lastClipBtn?.isConnected || document.querySelector(".ignow-note-clip-btn")) {
        document.querySelectorAll(".ignow-note-clip-btn").forEach(el => el.remove());
      }
      if (noteMusicState.modal) closeNoteClipModal();
      noteMusicState.lastClipBtn = null;
      noteMusicState.lastBtnLabel = null;
      noteMusicState.lastRemoveParent = null;
      noteMusicState.committedClip = null;
      noteMusicState.activeTrackKey = "";
      return;
    }
    const currentTrack = resolveAttachedNoteTrack(removeBtn);
    if (currentTrack.key !== noteMusicState.activeTrackKey) {
      noteMusicState.activeTrackKey = currentTrack.key;
      noteMusicState.committedClip = null;
      if (noteMusicState.modal) closeNoteClipModal();
    }
    let btn = noteMusicState.lastClipBtn;
    if (!btn || !btn.isConnected || btn.parentElement !== removeBtn.parentElement) {
      document.querySelectorAll(".ignow-note-clip-btn").forEach(el => el.remove());
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ignow-note-clip-btn";
      btn.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        openNoteClipModal(resolveAttachedNoteTrack(removeBtn), btn);
      });
      removeBtn.parentElement?.insertBefore(btn, removeBtn);
      noteMusicState.lastClipBtn = btn;
      noteMusicState.lastBtnLabel = null;
    }
    const parentEl = removeBtn.parentElement;
    if (parentEl && parentEl !== noteMusicState.lastRemoveParent) {
      noteMusicState.lastRemoveParent = parentEl;
      const parentPos = typeof window.getComputedStyle === "function"
        ? window.getComputedStyle(parentEl).position
        : "";
      noteMusicState.lastFloating = parentPos === "absolute" || parentPos === "fixed";
    }
    btn.classList.toggle("ignow-note-clip-btn--floating", Boolean(noteMusicState.lastFloating));
    updateNoteClipButtonLabel();
  }

  function installNetworkMediaObserver() {
    const shouldInspectUrl = url => /\/(?:api\/v1\/|api\/graphql|graphql)/i.test(url)
      && !/\/(?:logging_client_events|bulk-route-definitions|ads\/|direct_v2\/inbox|news\/inbox|presence|qp\/batch|fxcal|bloks|web_info)/i.test(url);
    if (typeof window.fetch === "function") {
      const originalFetch = window.fetch;
      noteMusicState.originalFetch = originalFetch.bind(window);
      window.fetch = function (input, init, ...rest) {
        let nextInit = init;
        let sentClip = null;
        let pending;
        if (init && typeof init === "object" && "body" in init) {
          const candidateClip = noteMusicState.committedClip;
          const res = patchMusicNoteRequestBody(init.body);
          if (res.patched) {
            sentClip = candidateClip;
            nextInit = { ...init, body: res.body };
          }
          pending = originalFetch.call(this, input, nextInit, ...rest);
        } else if (
          noteMusicState.committedClip
          && typeof Request === "function"
          && input instanceof Request
          && input.method !== "GET"
          && input.method !== "HEAD"
        ) {
          const self = this;
          const candidateClip = noteMusicState.committedClip;
          pending = input.clone().text().then(rawText => {
            const res = patchMusicNoteRequestBody(rawText);
            if (res.patched) {
              const patchedReq = new Request(input, { body: res.body });
              sentClip = candidateClip;
              return patchedReq;
            }
            return input;
          }).catch(() => input).then(req => originalFetch.call(self, req, nextInit, ...rest));
        } else {
          pending = originalFetch.call(this, input, nextInit, ...rest);
        }
        const onFetchResponse = response => {
          if (!response || response.ok === false) return response;
          if (sentClip && noteMusicState.committedClip === sentClip) {
            noteMusicState.committedClip = null;
            updateNoteClipButtonLabel();
          }
          const url = String(response?.url || (typeof input === "string" ? input : input?.url) || "");
          if (!shouldInspectUrl(url)) return response;
          const contentType = String(response.headers?.get?.("content-type") || "");
          if (contentType && !/json|text|javascript/i.test(contentType)) return response;
          if (Number(response.headers?.get?.("content-length")) > 1536 * 1024) return response;
          const onDirectRoute = String(window.location?.pathname || "").startsWith("/direct");
          response.clone?.().text?.().then(text => {
            if (!text || text.length > 1536 * 1024) return;
            if (text.includes("video_") || text.includes("image_versions2") || text.includes("display_url") || text.includes("carousel_media")) {
              queueNetworkPayload("text", text);
            }
            if (onDirectRoute) cacheMusicTracksFromText(text);
          }).catch(() => {});
          return response;
        };
        if (pending && typeof pending.then === "function") {
          return pending.then(onFetchResponse);
        }
        return pending;
      };
    }
    if (typeof window.XMLHttpRequest === "function") {
      const originalOpen = window.XMLHttpRequest.prototype.open;
      const originalSend = window.XMLHttpRequest.prototype.send;
      const xhrUrls = new WeakMap();
      const xhrSentClips = new WeakMap();
      window.XMLHttpRequest.prototype.open = function (method, url) {
        if (!xhrUrls.has(this)) {
          this.addEventListener("load", () => {
            const sentClip = xhrSentClips.get(this);
            xhrSentClips.delete(this);
            const okStatus = typeof this.status !== "number"
              || this.status === 0
              || (this.status >= 200 && this.status < 300);
            if (sentClip && okStatus && noteMusicState.committedClip === sentClip) {
              noteMusicState.committedClip = null;
              updateNoteClipButtonLabel();
            }
            const reqUrl = String(xhrUrls.get(this) || "");
            if (!shouldInspectUrl(reqUrl) || !okStatus) return;
            try {
              const onDirectRoute = String(window.location?.pathname || "").startsWith("/direct");
              if (this.responseType === "json") {
                if (this.response && typeof this.response === "object") {
                  queueNetworkPayload("obj", this.response);
                  if (onDirectRoute) cacheMusicTracksFromObject(this.response);
                }
              } else {
                const text = this.responseText;
                if (text && text.length <= 1536 * 1024) {
                  if (text.includes("video_") || text.includes("image_versions2") || text.includes("display_url") || text.includes("carousel_media")) {
                    queueNetworkPayload("text", text);
                  }
                  if (onDirectRoute) cacheMusicTracksFromText(text);
                }
              }
            } catch {
              // Ignore non-JSON responses.
            }
          });
          this.addEventListener("error", () => { xhrSentClips.delete(this); });
          this.addEventListener("abort", () => { xhrSentClips.delete(this); });
        }
        xhrUrls.set(this, url);
        return originalOpen.apply(this, arguments);
      };
      if (typeof originalSend === "function") {
        window.XMLHttpRequest.prototype.send = function (body, ...rest) {
          const candidateClip = noteMusicState.committedClip;
          const res = patchMusicNoteRequestBody(body);
          if (res.patched && candidateClip) {
            xhrSentClips.set(this, candidateClip);
          } else {
            xhrSentClips.delete(this);
          }
          return originalSend.call(this, res.body, ...rest);
        };
      }
    }
  }

  function resolvePopstateIndex(currentUrl) {
    if (state.navHistory[state.navIndex] === currentUrl) return state.navIndex;
    if (state.navIndex > 0 && state.navHistory[state.navIndex - 1] === currentUrl) return state.navIndex - 1;
    if (state.navIndex < state.navHistory.length - 1 && state.navHistory[state.navIndex + 1] === currentUrl) {
      return state.navIndex + 1;
    }
    return state.navHistory.lastIndexOf(currentUrl);
  }

  function installHistoryHooks(onRouteChange) {
    for (const method of ["pushState", "replaceState"]) {
      const original = window.history[method];
      if (typeof original !== "function") continue;
      window.history[method] = function (...args) {
        const result = original.apply(this, args);
        recordNavUrl(window.location.href, method === "replaceState");
        onRouteChange(window.location.href);
        return result;
      };
    }
    window.addEventListener("popstate", () => {
      const matchIdx = resolvePopstateIndex(window.location.href);
      if (matchIdx >= 0) state.navIndex = matchIdx;
      updateSidebarBackButtonState();
      onRouteChange(window.location.href);
    });
  }

  const detachedVideosPending = new Set();
  let detachedVideoCleanupTimer = null;

  function queueDetachedVideosInNode(node) {
    if (!(node instanceof Element)) return;
    if (node instanceof HTMLVideoElement) {
      detachedVideosPending.add(node);
    } else {
      const videos = node.querySelectorAll?.("video");
      if (!videos || !videos.length) return;
      for (let i = 0; i < videos.length; i += 1) {
        detachedVideosPending.add(videos[i]);
      }
    }
    if (detachedVideoCleanupTimer !== null) return;
    detachedVideoCleanupTimer = window.setTimeout(() => {
      detachedVideoCleanupTimer = null;
      const batch = Array.from(detachedVideosPending);
      detachedVideosPending.clear();
      for (let i = 0; i < batch.length; i += 1) {
        const v = batch[i];
        if (v.isConnected) continue;
        try {
          videoControllers.get(v)?.teardown?.();
          observedLazyVideos?.delete(v);
          lazyVideoControlsObserver?.unobserve?.(v);
          observedDeferredVideos?.delete(v);
          deferredVideoObserver?.unobserve?.(v);
          if (!v.paused) v.pause();
          if (v.srcObject) v.srcObject = null;
          if (v.hasAttribute("src") || v.currentSrc) {
            v.removeAttribute("src");
            v.load();
          }
        } catch {
          // Ignore teardown errors on already-disposed media elements.
        }
      }
    }, 150);
  }

  function observeVideoChanges() {
    if (!document.documentElement) return;
    installNetworkMediaObserver();
    queueImagesInNode(document.documentElement);
    scanVideos();

    let scanTimer = null;
    let scrollScanDueAt = 0;
    const runScheduledScan = () => {
      scanTimer = null;
      scrollScanDueAt = 0;
      scanVideos();
    };
    const scheduleScan = (delay = 120) => {
      if (scanTimer !== null) return;
      const ms = typeof delay === "number" && delay >= 0 ? delay : 120;
      scanTimer = window.setTimeout(runScheduledScan, ms);
    };
    scheduleScanRef = scheduleScan;
    const scheduleScrollScan = () => {
      markReelScrolling();
      const now = Date.now();
      const idleDelay = 120;
      const maxDelay = isLinuxWebKitRuntime() ? 550 : 350;
      if (!scrollScanDueAt) scrollScanDueAt = now + maxDelay;
      if (now >= scrollScanDueAt) {
        if (scanTimer !== null) {
          window.clearTimeout(scanTimer);
          scanTimer = null;
        }
        runScheduledScan();
        return;
      }
      if (scanTimer !== null) window.clearTimeout(scanTimer);
      scanTimer = window.setTimeout(runScheduledScan, Math.min(idleDelay, Math.max(16, scrollScanDueAt - now)));
    };
    visibilityScanHook = () => scheduleScan(16);
    let lastRoute = window.location.href;
    installHistoryHooks(route => {
      if (route) lastRoute = route;
      scheduleScan(16);
    });

    const isOwnNode = node => node instanceof Element
      && Boolean(
        node.closest?.(".ignow-sidebar-refresh, .ignow-sidebar-back, .ignow-sidebar-forward, .ignow-sidebar-downloader, .ignow-sidebar-following, .ignow-sidebar-floating-nav, .ignow-video-controls, .ignow-image-download-btn, .ignow-media-menu, .ignow-toast, .ignow-media-viewer, .ignow-note-clip-btn, .ignow-note-clip-modal, .ignow-settings-modal, #ignow-titlebar-overlay")
      );
    const hasRelevantSubtree = node => node instanceof Element
      && !isOwnNode(node)
      && (mountedMoreInfo === null
        || node.matches?.("video, img, article, nav, [role='dialog'], [role='navigation'], [data-ignow-sidebar]")
        || Boolean(node.querySelector?.("video, img, [role='dialog'], [role='navigation'], nav"))
        || (String(window.location?.pathname || "").startsWith("/direct")
          && (node.matches?.("[aria-label='Remove song']") || Boolean(node.querySelector?.("[aria-label='Remove song']")))));

    new MutationObserver(mutations => {
      let hasNewVideo = false;
      let relevant = false;
      for (let m = 0; m < mutations.length; m += 1) {
        const mutation = mutations[m];
        if (isOwnNode(mutation.target)) continue;
        if (mutation.type === "attributes") {
          const t = mutation.target;
          if (mutation.attributeName === "aria-hidden"
            && (t === document.body || t === document.documentElement)) {
            continue;
          }
          if (t instanceof Element
            && !t.closest?.("video, audio, svg, button")
            && (t instanceof HTMLImageElement
              || t.closest?.(".ignow-image-host")
              || Boolean(t.querySelector?.("img, .ignow-image-download-btn")))) {
            markDirtyImageStagesIn(t);
            relevant = true;
          }
          continue;
        }
        if (mutation.type !== "childList") continue;
        for (let i = 0; i < mutation.addedNodes.length; i += 1) {
          const node = mutation.addedNodes[i];
          if (node instanceof Element && (node.tagName === "STYLE" || (node.tagName === "LINK" && node.rel?.toLowerCase() === "stylesheet"))) {
            scheduleLinuxBlurScan(true);
          }
          if (!hasRelevantSubtree(node)) continue;
          relevant = true;
          queueImagesInNode(node);
          const hasVideo = node instanceof HTMLVideoElement || Boolean(node.querySelector?.("video"));
          if (hasVideo) {
            hasNewVideo = true;
            markDirtyImageStagesIn(node.parentElement || mutation.target);
          }
        }
        for (let i = 0; i < mutation.removedNodes.length; i += 1) {
          const node = mutation.removedNodes[i];
          if (!(node instanceof Element)) continue;
          if (node.matches?.(".ignow-sidebar-refresh, .ignow-sidebar-back, .ignow-sidebar-forward, .ignow-sidebar-downloader, .ignow-note-clip-btn")) {
            relevant = true;
          } else if (!isOwnNode(node) && (node.matches?.("video, img, [role='dialog'], [aria-label='Remove song']") || node.querySelector?.("video, img, [aria-label='Remove song']"))) {
            relevant = true;
            markDirtyImageStagesIn(mutation.target);
            queueDetachedVideosInNode(node);
            unobserveDetachedImagesInNode(node);
          }
        }
      }
      if (relevant) scheduleScan(hasNewVideo ? 16 : 120);
    }).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "aria-hidden"]
    });
    const ensureLazyControlsOnPlayback = event => {
      const target = event.target;
      if (!(target instanceof HTMLVideoElement)) return;
      if (target.dataset.ignowNativeControls === "1") return;
      if (isGridVideoTile(target) && !isSearchCardVideo(target)) return;
      const immediate = event.type === "play" || event.type === "playing";
      if (!immediate && !isVideoNearViewport(target)) return;
      installNativeVideoControls(target, true, event.type === "play");
    };
    const enforceEngineAudioMute = event => {
      if (state.volumeGuardSuppressed || !(state.engineAudioMuted || state.settings?.muteAppAudio)) return;
      const target = event.target;
      if (!(target instanceof HTMLMediaElement)) return;
      if (!target.muted) {
        const prev = state.volumeGuardSuppressed;
        state.volumeGuardSuppressed = true;
        try {
          target.dataset.ignowEngineMuted = "1";
          target.muted = true;
        } finally {
          state.volumeGuardSuppressed = prev;
        }
      }
    };
    document.addEventListener("volumechange", enforceEngineAudioMute, true);
    document.addEventListener("play", enforceEngineAudioMute, true);
    document.addEventListener("play", ensureLazyControlsOnPlayback, true);
    document.addEventListener("playing", ensureLazyControlsOnPlayback, true);
    document.addEventListener("canplay", ensureLazyControlsOnPlayback, true);
    document.addEventListener("loadeddata", ensureLazyControlsOnPlayback, true);
    window.addEventListener("wheel", markReelScrolling, { capture: true, passive: true });
    window.addEventListener("scroll", scheduleScrollScan, { capture: true, passive: true });
    window.addEventListener("hashchange", () => scheduleScan(16));
    document.addEventListener("transitionend", event => {
      if (event.propertyName !== "transform") return;
      const target = elementFromTarget(event.target);
      if (!target || isOwnNode(target)) return;
      if (target.closest("ul, [role='presentation']") || target.querySelector?.("img, video")) {
        markDirtyImageStagesIn(target);
        scheduleScan();
      }
    }, { capture: true, passive: true });
    document.addEventListener("click", event => {
      const navBtn = elementFromTarget(event.target)?.closest?.("[aria-label*='Next' i], [aria-label*='Go Back' i], [aria-label*='Previous' i]");
      if (navBtn && !navBtn.closest(".ignow-video-controls, .ignow-sidebar-refresh, .ignow-sidebar-back, .ignow-sidebar-forward")) {
        markDirtyImageStagesIn(navBtn);
        scheduleScan(160);
      }
    }, true);
    document.addEventListener("load", event => {
      if (event.target instanceof HTMLImageElement) {
        const img = event.target;
        if (img.getAttribute("aria-hidden") === "true" || img.src?.startsWith("data:")) return;
        if (img.naturalWidth > 0 && (img.naturalWidth < 120 || img.naturalHeight < 120)) return;
        if (img.closest("header, nav, aside, .ignow-video-controls, .ignow-media-viewer, #__ignow_about")) return;
        pendingImages.add(img);
        scheduleScan();
      } else if (event.target instanceof HTMLLinkElement && event.target.rel?.toLowerCase() === "stylesheet") {
        scheduleLinuxBlurScan(true);
      }
    }, true);
  }

  refreshSettingsFromHost();

  window.__ignowTools = {
    saveMedia,
    savePostBundle,
    extractPostBundle,
    downloadPostByUrl,
    openNativeDownloader,
    probePostForDownloader,
    shortcodeToMediaId,
    mediaIdToShortcode,
    copyCaptionText,
    installSidebarBackButton,
    refresh: refreshCurrentView,
    navigateBack,
    navigateForward,
    closeInstagramVideo,
    stripMediaRangeParams,
    buildSourceFileStem
  };

  // ── Pause-on-minimize / resume-on-restore helpers ────────────────────────
  // Driven by the Rust playback watchdog: it evals `__onWindowHidden` on every
  // hidden/visible transition of the host window (minimize, close-to-tray,
  // autostart-hidden) and `__resumeIfNeeded` on restore. Idempotent — the
  // visibilitychange handler below just mirrors the watchdog for pages where
  // the event DOES fire. The OS-level audio-session mute in Rust is the real
  // guarantee; these helpers give instant response and keep the site's own
  // player state in sync.
  var _ignowResumeOnVisible = false;
  var _ignowPlayingVideo = null;
  var _ignowPlayingAudio = null;
  var _ignowMutedVideo = null;
  var _ignowMutedByHide = false;

  window.__ignowActiveVideo = function () {
    if (state.activeVideo && state.activeVideo.isConnected) return state.activeVideo;
    const playing = Array.from(document.querySelectorAll("video")).find(v => !v.paused);
    return playing || document.querySelector("video") || null;
  };

  window.__onWindowHidden = function () {
    try {
      const videos = Array.from(document.querySelectorAll("video"));
      const audios = Array.from(document.querySelectorAll("audio"));
      const newlyPlaying = videos.find(v => !v.paused) || null;
      const newlyPlayingAudio = audios.find(a => !a.paused) || null;
      // Idempotent: the Resized fast-path AND the watchdog both call this on
      // one minimize — a second call must NEVER clear the first capture, or
      // restore would lose the resume intent (observed in E2E).
      if (newlyPlaying) _ignowPlayingVideo = newlyPlaying;
      if (newlyPlayingAudio) _ignowPlayingAudio = newlyPlayingAudio;
      _ignowResumeOnVisible = _ignowResumeOnVisible
        || Boolean(_ignowPlayingVideo)
        || Boolean(_ignowPlayingAudio);
      // Mute-backup applies ONLY to the video that was actually playing —
      // never to a paused element (a stale mute would silence a later
      // autoplay after restore). The OS session mute covers everything else.
      if (_ignowPlayingVideo && !_ignowMutedVideo) {
        // The host may have engine-muted the page first (Electron does); that is
        // not the user's mute and must not be restored as one.
        _ignowMutedByHide = _ignowPlayingVideo.muted
          && _ignowPlayingVideo.dataset.ignowEngineMuted !== "1";
        _ignowMutedVideo = _ignowPlayingVideo;
        setVideoMuted(_ignowPlayingVideo, true); // instant silence; the OS session mute is the guarantee
      }
      videos.forEach(v => { if (!v.paused) v.pause(); });
      audios.forEach(a => { if (!a.paused) a.pause(); });
      return "paused";
    } catch (error) {
      console.warn("IG-Now pause-on-hide failed:", error);
      return "error";
    }
  };

  window.__resumeIfNeeded = function () {
    try {
      // Clear hidden-window engine mute immediately so restore never sees a
      // stale `engineAudioMuted = true` when JS visibilitychange fires before
      // the native unmute eval arrives.
      state.engineAudioMuted = Boolean(state.settings?.muteAppAudio);
      if (!state.engineAudioMuted) {
        const prevSuppressed = state.volumeGuardSuppressed;
        state.volumeGuardSuppressed = true;
        try {
          document.querySelectorAll("video, audio").forEach(el => {
            if (el.dataset.ignowEngineMuted === "1") {
              delete el.dataset.ignowEngineMuted;
              el.muted = false;
            }
          });
        } finally {
          state.volumeGuardSuppressed = prevSuppressed;
        }
      }
      // 1. Always restore our own mute-backup on the exact element we muted —
      // independent of any resume decision below. Restores the ORIGINAL mute
      // state (we forced it to true at hide; undo that even if it was false).
      if (_ignowMutedVideo && _ignowMutedVideo.isConnected) {
        const restoreMuted = Boolean(_ignowMutedByHide) || shouldKeepVideoMuted(_ignowMutedVideo);
        setMediaMuteSynced(_ignowMutedVideo, restoreMuted, false);
      }
      _ignowMutedVideo = null;
      _ignowMutedByHide = false;
      if (!_ignowResumeOnVisible) return "no-resume";
      _ignowResumeOnVisible = false;

      // 2. Resume following Instagram's own rules: only media that is still
      // ON SCREEN may play. Prefer the exact element that was playing; if it
      // is gone or scrolled away, hand control to the current in-view video
      // (Instagram's engine autoplays in-view media — we only nudge it, and
      // never fight it by replaying off-screen elements).
      const wasPlaying = _ignowPlayingVideo && _ignowPlayingVideo.isConnected
        ? _ignowPlayingVideo
        : null;
      _ignowPlayingVideo = null;
      const target = (wasPlaying && isVisible(wasPlaying) && isVideoOnScreen(wasPlaying))
        ? wasPlaying
        : (visibleVideos()[0] || null);
      if (!target) {
        if (_ignowPlayingAudio && _ignowPlayingAudio.isConnected) {
          if (state.settings?.muteAppAudio) _ignowPlayingAudio.muted = true;
          _ignowPlayingAudio.play().catch(() => {});
          _ignowPlayingAudio = null;
          return "resumed-audio";
        }
        _ignowPlayingAudio = null;
        return "no-video";
      }
      _ignowPlayingAudio = null;
      applyDefaultVideoAudio(target);
      if (!isSearchCardVideo(target)) activateVideoAudio(target);
      target.play().catch(() => {});
      return "resumed";
    } catch (error) {
      console.warn("IG-Now resume-on-restore failed:", error);
      return "error";
    }
  };

  window.__ignowEnsureForegroundAudio = function () {
    try {
      if (!isWindowForeground()) return "hidden";
      const videos = Array.from(document.querySelectorAll("video"));
      let unmutedCount = 0;
      for (const v of videos) {
        if (!v.isConnected || v.paused || isSearchCardVideo(v) || v === _ignowMutedVideo) continue;
        if (v.dataset.ignowMutedByIgnow === "1") continue;
        if (shouldKeepVideoMuted(v)) {
          if (!v.muted) setVideoMuted(v, true);
          continue;
        }
        if (v.dataset.ignowAudioUserActivated === "1" && v.volume <= 0.005) continue;
        const onScreen = isVideoActivelyOnScreen(v);
        if (onScreen && (v.muted || v.volume <= 0.005)) {
          setMediaMuteSynced(v, false, false);
          unmutedCount += 1;
        }
      }
      if (_ignowMutedVideo && _ignowMutedVideo.isConnected && _ignowMutedVideo.dataset.ignowMutedByIgnow !== "1") {
        const restoreMuted = Boolean(_ignowMutedByHide) || shouldKeepVideoMuted(_ignowMutedVideo);
        setMediaMuteSynced(_ignowMutedVideo, restoreMuted, false);
        _ignowMutedVideo = null;
        _ignowMutedByHide = false;
      }
      return unmutedCount ? `unmuted:${unmutedCount}` : "ok";
    } catch {
      return "error";
    }
  };

  window.__ignowCompactMemory = function () {
    try {
      state.mediaCache.clear();
      pendingNetworkPayloads.length = 0;
      cancelPendingNetworkFlush();
      if (!String(window.location?.pathname || "").startsWith("/direct")) {
        noteMusicState.tracksById.clear();
        noteMusicState.tracksByTitle.clear();
        noteMusicState.lastTrack = null;
      }
      capOffscreenVideos(state.activeVideo);
      return "compacted";
    } catch {
      return "error";
    }
  };

  window.__ignowPauseReport = function () {
    try {
      const videos = Array.from(document.querySelectorAll("video"));
      const playing = videos.filter(v => !v.paused);
      const active = window.__ignowActiveVideo();
      return JSON.stringify({
        paused: videos.length > 0 && playing.length === 0,
        playing: playing.length,
        total: videos.length,
        activePaused: active ? active.paused : null,
        muted: active ? active.muted : null,
        volume: active ? active.volume : null,
        resumeFlag: _ignowResumeOnVisible
      });
    } catch (error) {
      return JSON.stringify({ error: String(error) });
    }
  };

  document.addEventListener("visibilitychange", () => {
    try {
      if (document.hidden) window.__onWindowHidden();
      else window.__resumeIfNeeded();
    } catch (error) {
      console.warn("IG-Now visibility handler failed:", error);
    }
  });


  applySettingsClasses();

  if (document.documentElement) observeVideoChanges();
  else document.addEventListener("DOMContentLoaded", observeVideoChanges, { once: true });
})();
