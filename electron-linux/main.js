"use strict";

const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell,
} = require("electron");
const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const backend = require("./backend");
const pkg = require("./package.json");

const APP_VERSION = pkg.version || "2.5.8";
const { frontendDir: FRONTEND_DIR, iconsDir: ICONS_DIR } = backend.resolveAssetDirs(
  __dirname,
  process.resourcesPath
);
const DOWNLOADER_HTML_PATH = path.join(FRONTEND_DIR, "downloader.html");
const DOWNLOADER_FILE_URL = pathToFileURL(DOWNLOADER_HTML_PATH).href;
const PROFILE_PARTITION = "persist:profile-personal";

const DEFAULT_WIDTH = 1588;
const DEFAULT_HEIGHT = 1025;
const MIN_WIDTH = 900;
const MIN_HEIGHT = 680;
const DOWNLOADER_WIDTH = 1040;
const DOWNLOADER_HEIGHT = 720;
const DOWNLOADER_MIN_WIDTH = 580;
const DOWNLOADER_MIN_HEIGHT = 600;
const MAX_SAVE_MEDIA_BYTES = 128 * 1024 * 1024;

const REMOTE_COMMANDS = new Set([
  "download_media",
  "save_media_bytes",
  "open_external_url",
  "prepare_download_folder",
  "report_dm_unread",
  "open_downloader_window",
  "submit_downloader_probe",
  "adjust_zoom",
  "get_settings",
  "update_settings",
  "window_control",
  "check_for_updates",
  "download_update",
  "restart_app",
  "quit_app",
  "get_audio_status",
  "inspect_instagram_post",
  "download_post_selection",
]);

const DOWNLOADER_COMMANDS = new Set([
  "take_pending_downloader_context",
  "inspect_instagram_post",
  "download_post_selection",
  "save_caption_file",
  "open_downloads_folder",
  "open_external_url",
  "adjust_zoom",
  "window_control",
  "quit_app",
]);

const startedAtMs = Date.now();
const activeNotifications = new Set();
const pendingProbes = new Map();
let pendingDownloaderContext = null;
let prefetchedInspection = null;
let probeSeq = 1;

let instagramWin = null;
let downloaderWin = null;
let tray = null;
let isQuitting = false;
let launchBorderless = true;
let hiddenMuted = false;

let cachedInitScripts = null;
let cachedSmallIcon = null;
let cachedLargeIcon = null;
let cachedChromeOverhead = { overheadW: 0, overheadH: 0 };
let lastVerifiedUpdate = null;

function warmStartupAssets() {
  if (!cachedInitScripts) {
    Promise.all([
      fsp.readFile(path.join(FRONTEND_DIR, "direct-messages.js"), "utf8"),
      fsp.readFile(path.join(FRONTEND_DIR, "instagram-tools.js"), "utf8"),
    ])
      .then(([dmScript, toolsScript]) => {
        if (!cachedInitScripts) cachedInitScripts = { dmScript, toolsScript };
      })
      .catch(() => {});
  }
}

function getInitScripts() {
  if (!cachedInitScripts) {
    cachedInitScripts = {
      dmScript: fs.readFileSync(path.join(FRONTEND_DIR, "direct-messages.js"), "utf8"),
      toolsScript: fs.readFileSync(path.join(FRONTEND_DIR, "instagram-tools.js"), "utf8"),
    };
  }
  return cachedInitScripts;
}

function loadAppIcon(preferSmall = false) {
  if (preferSmall && cachedSmallIcon) return cachedSmallIcon;
  if (!preferSmall && cachedLargeIcon) return cachedLargeIcon;
  const candidates = preferSmall
    ? ["32x32.png", "64x64.png", "128x128.png"]
    : ["128x128.png", "64x64.png", "32x32.png"];
  let resolved = nativeImage.createEmpty();
  for (const name of candidates) {
    const p = path.join(ICONS_DIR, name);
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) {
        resolved = img;
        break;
      }
    }
  }
  if (preferSmall) cachedSmallIcon = resolved;
  else cachedLargeIcon = resolved;
  return resolved;
}

function getDownloadsBaseDir() {
  let base = "";
  try {
    base = app.getPath("downloads");
  } catch {
    base = "";
  }
  return backend.resolveDownloadsBaseDir(base, os.homedir());
}

async function prepareDownloadFolder() {
  const dir = getDownloadsBaseDir();
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

async function mediaTargetPath(mediaType, subfolder, fileStem) {
  const baseDir = getDownloadsBaseDir();
  const target = await backend.rpc("build_target_path", {
    baseDir,
    mediaType,
    subfolder: subfolder || null,
    fileStem: fileStem || null,
    timestampMs: Date.now(),
  });
  await fsp.mkdir(path.dirname(target), { recursive: true });
  return target;
}

async function getInstagramAuthHeaders(fallbackCookie = null) {
  let pairs = [];
  try {
    const igSession = session.fromPartition(PROFILE_PARTITION);
    const cookies = await igSession.cookies.get({ url: "https://www.instagram.com/" });
    pairs = cookies.map((c) => ({ name: c.name, value: c.value }));
  } catch {
    pairs = [];
  }
  return backend.rpc("cookie_header_and_csrf_from_pairs", {
    pairs,
    fallbackCookie: fallbackCookie || null,
  });
}

function showNotification(body) {
  if (!Notification.isSupported()) {
    throw new Error("Desktop notifications are not supported in this session.");
  }
  const n = new Notification({
    title: "IG-Now",
    body,
    icon: loadAppIcon(false),
  });
  activeNotifications.add(n);
  const cleanup = () => activeNotifications.delete(n);
  n.on("click", () => {
    cleanup();
    openInstagramWindow().catch(() => {});
  });
  n.on("close", cleanup);
  n.on("failed", cleanup);
  n.show();
}

function evalInInstagram(code) {
  if (!instagramWin || instagramWin.isDestroyed()) return;
  instagramWin.webContents.executeJavaScript(code, false).catch(() => {});
}

function syncElectronAudio(opts = {}) {
  if (!instagramWin || instagramWin.isDestroyed()) return;
  const hidden =
    typeof opts.hidden === "boolean"
      ? opts.hidden
      : !instagramWin.isVisible() || instagramWin.isMinimized();
  hiddenMuted = hidden;
  const manualMute = Boolean(cachedSettings?.muteAppAudio);
  const audioState = backend.computeElectronAudioState(manualMute, hidden);
  instagramWin.webContents.setAudioMuted(audioState.muted);
  evalInInstagram(
    `if (window.__ignowSyncAudioState) window.__ignowSyncAudioState(${JSON.stringify({
      manualMute: audioState.manualMute,
      muted: audioState.muted,
    })});`
  );
}

async function openInstagramWindow(initialUrl = null) {
  if (!instagramWin || instagramWin.isDestroyed()) {
    try {
      const created = await createInstagramWindow(false, initialUrl);
      return created && !created.isDestroyed() ? created : null;
    } catch (err) {
      console.error("[IG-Now] Failed to create Instagram window:", err.message);
      return null;
    }
  }
  const wasHidden = !instagramWin.isVisible() || instagramWin.isMinimized();
  if (instagramWin.isMinimized()) instagramWin.restore();
  instagramWin.show();
  instagramWin.focus();
  syncElectronAudio({ hidden: false });
  if (wasHidden && instagramWin.__ignowApplyInitialFit) {
    instagramWin.__ignowApplyInitialFit();
  }
  evalInInstagram("if (window.__resumeIfNeeded) window.__resumeIfNeeded();");
  return instagramWin;
}

function toggleShowHide() {
  if (!instagramWin || instagramWin.isDestroyed()) {
    createInstagramWindow(false).catch((err) => {
      console.error("[IG-Now] Failed to create Instagram window:", err.message);
    });
    return;
  }
  const wasHidden = !instagramWin.isVisible() || instagramWin.isMinimized();
  const needsRestore = wasHidden || !instagramWin.isFocused();
  if (needsRestore) {
    if (instagramWin.isMinimized()) instagramWin.restore();
    instagramWin.show();
    instagramWin.focus();
    syncElectronAudio({ hidden: false });
    if (wasHidden && instagramWin.__ignowApplyInitialFit) {
      instagramWin.__ignowApplyInitialFit();
    }
    evalInInstagram("if (window.__resumeIfNeeded) window.__resumeIfNeeded();");
  } else {
    syncElectronAudio({ hidden: true });
    evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
    instagramWin.hide();
  }
}

function getAutostartExecCommand() {
  return backend.buildAutostartExecCommand(app.isPackaged, process.execPath, __dirname, process.env);
}

let cachedSettings = null;
let instagramZoomFactor = 1;
let downloaderZoomFactor = 1;

async function ensureSettingsLoaded() {
  if (cachedSettings) return cachedSettings;
  cachedSettings = await backend.rpc("get_settings", { configDir: app.getPath("userData") });
  return cachedSettings;
}

async function applyNativeZoom(win, action, persistKey = null, showToast = true) {
  if (!win || win.isDestroyed()) return 1;
  const isIg = persistKey === "instagram";
  const current = isIg ? instagramZoomFactor : downloaderZoomFactor;
  const next = await backend.rpc("step_zoom", { current, action });
  if (isIg) {
    instagramZoomFactor = next;
    if (String(action).toLowerCase() !== "get") {
      await backend.rpc("save_zoom", { configDir: app.getPath("userData"), factor: next }).catch(() => {});
    }
  } else {
    downloaderZoomFactor = next;
  }
  if (!win.isDestroyed()) {
    win.webContents.executeJavaScript("if(document.body&&document.body.style.zoom)document.body.style.zoom='';", false).catch(() => {});
    win.webContents.setZoomFactor(next);
    if (showToast && String(action).toLowerCase() !== "get") {
      const pct = Math.round(next * 100);
      win.webContents.executeJavaScript(`if(window.showToast)window.showToast('Zoom: ${pct}%');`, false).catch(() => {});
    }
  }
  return next;
}

async function computeFrame(workArea, defaultW, defaultH, minW, minH, overheadW = 0, overheadH = 0) {
  const res = await backend.rpc("compute_centered_work_area_frame", {
    workX: Number(workArea?.x) || 0,
    workY: Number(workArea?.y) || 0,
    workWidth: Math.max(0, Number(workArea?.width) || defaultW),
    workHeight: Math.max(0, Number(workArea?.height) || defaultH),
    overheadWidth: Math.max(0, Number(overheadW) || 0),
    overheadHeight: Math.max(0, Number(overheadH) || 0),
    scale: 1,
    defaultWidth: defaultW,
    defaultHeight: defaultH,
    minWidth: minW,
    minHeight: minH,
  });
  const width = Math.round(res.target_width);
  const height = Math.round(res.target_height);
  return {
    width,
    height,
    x: res.outer_x,
    y: res.outer_y,
    minWidth: Math.min(minW, width),
    minHeight: Math.min(minH, height),
  };
}

function buildTrayMenu() {
  const autostartOn = backend.isAutostartEnabled();
  const alwaysOnTop = Boolean(instagramWin && !instagramWin.isDestroyed() && instagramWin.isAlwaysOnTop());

  const template = [
    { label: "Show / Hide IG-Now", click: () => toggleShowHide() },
    { type: "separator" },
    {
      label: "Places",
      submenu: [
        { label: "Home feed", click: () => navigateInstagram("/") },
        { label: "Following", click: () => navigateInstagram("/?variant=following") },
        { label: "Explore", click: () => navigateInstagram("/explore/") },
        { label: "Reels", click: () => navigateInstagram("/reels/") },
        { label: "Direct messages", click: () => navigateInstagram("/direct/inbox/") },
        { label: "Notifications", click: () => navigateInstagram("/notifications/") },
        { label: "My profile", click: () => navigateInstagram("/accounts/edit/") },
        { type: "separator" },
        {
          label: "Open Instagram URL...",
          click: async () => {
            try {
              const win = await openInstagramWindow();
              if (win && !win.isDestroyed()) {
                evalInInstagram("if (window.__ignowOpenUrlDialog) window.__ignowOpenUrlDialog();");
              }
            } catch {}
          },
        },
        {
          label: "Refresh page",
          click: async () => {
            try {
              const win = await openInstagramWindow();
              if (win && !win.isDestroyed()) {
                win.webContents
                  .executeJavaScript(
                    "window.__ignowRefresh ? window.__ignowRefresh({ source: 'tray' }) : window.location.reload();",
                    false
                  )
                  .catch(() => {
                    if (!win.isDestroyed()) win.webContents.reload();
                  });
              }
            } catch {}
          },
        },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Zoom in (+10%)",
          click: async () => {
            try {
              const win = await openInstagramWindow();
              if (win && !win.isDestroyed()) await applyNativeZoom(win, "in", "instagram", true);
            } catch {}
          },
        },
        {
          label: "Zoom out (-10%)",
          click: async () => {
            try {
              const win = await openInstagramWindow();
              if (win && !win.isDestroyed()) await applyNativeZoom(win, "out", "instagram", true);
            } catch {}
          },
        },
        {
          label: "Reset zoom (100%)",
          click: async () => {
            try {
              const win = await openInstagramWindow();
              if (win && !win.isDestroyed()) await applyNativeZoom(win, "reset", "instagram", true);
            } catch {}
          },
        },
        { type: "separator" },
        {
          label: "Always on top",
          type: "checkbox",
          checked: alwaysOnTop,
          click: () => {
            if (instagramWin && !instagramWin.isDestroyed()) {
              const nextTop = !instagramWin.isAlwaysOnTop();
              instagramWin.setAlwaysOnTop(nextTop);
              evalInInstagram(
                `if (window.showToast) window.showToast('Always on top: ${nextTop ? "On" : "Off"}');`
              );
              refreshTrayMenu();
            }
          },
        },
      ],
    },
    {
      label: "Tools",
      submenu: [
        {
          label: "Open downloads folder",
          click: () => {
            openDownloadsFolder().catch((err) => {
              console.error("[IG-Now] Failed to open downloads folder:", err.message);
            });
          },
        },
        {
          label: "IG-Now Downloader",
          click: () => {
            if (instagramWin && !instagramWin.isDestroyed()) {
              instagramWin.webContents
                .executeJavaScript(
                  'if (window.__ignowTools && window.__ignowTools.openNativeDownloader) { window.__ignowTools.openNativeDownloader("", null); true; } else { false; }',
                  false
                )
                .then((handled) => {
                  if (!handled) openDownloaderWindow({});
                })
                .catch(() => openDownloaderWindow({}));
            } else {
              openDownloaderWindow({});
            }
          },
        },
        {
          label: "Copy page URL",
          click: () => {
            if (instagramWin && !instagramWin.isDestroyed()) {
              evalInInstagram(
                "(function(){var u=window.location.href,ok=function(){if(window.showToast)window.showToast('Copied page URL to clipboard');},fail=function(){if(window.showToast)window.showToast('Could not copy page URL');},fb=function(){try{var t=document.createElement('textarea');t.value=u;t.style.cssText='position:fixed;opacity:0';document.body.appendChild(t);t.select();var c=document.execCommand('copy');t.remove();c?ok():fail();}catch(e){fail();}};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(u).then(ok).catch(fb);}else{fb();}})();"
              );
            }
          },
        },
        {
          label: "Open page in browser",
          click: () => {
            if (instagramWin && !instagramWin.isDestroyed()) {
              const url = instagramWin.webContents.getURL();
              if (backend.isSafeHttpUrl(url)) {
                shell.openExternal(url).catch((err) => {
                  console.error("[IG-Now] Failed to open browser:", err.message);
                });
              }
            }
          },
        },
        { type: "separator" },
        {
          label: "Compact memory and cache",
          click: async () => {
            if (instagramWin && !instagramWin.isDestroyed()) {
              evalInInstagram(
                "if (window.__ignowCompactMemory) window.__ignowCompactMemory(); if (window.caches) caches.keys().then(function(keys){keys.forEach(function(k){caches.delete(k);});}); if (window.showToast) window.showToast('Compacted memory and cache');"
              );
              await instagramWin.webContents.session.clearCache().catch(() => {});
            }
          },
        },
        {
          label: "Test message notification",
          click: () => {
            try {
              showNotification(
                "Message notifications are ready. Your operating system controls notification delivery."
              );
            } catch (err) {
              console.error("[IG-Now] Notification test failed:", err.message);
              evalInInstagram(
                "if (window.showToast) window.showToast('OS notification blocked or unavailable');"
              );
            }
          },
        },
        {
          label: "Developer tools",
          click: async () => {
            try {
              const win = await openInstagramWindow();
              if (win && !win.isDestroyed()) {
                win.webContents.openDevTools({ mode: "detach" });
              }
            } catch {}
          },
        },
        { type: "separator" },
        {
          label: autostartOn ? "Launch on Startup: On" : "Launch on Startup: Off",
          click: () => {
            let ok = true;
            let nowEnabled = autostartOn;
            try {
              nowEnabled = backend.setAutostartEnabled(!autostartOn, getAutostartExecCommand());
            } catch (err) {
              ok = false;
              console.error("[IG-Now] Autostart toggle failed:", err.message);
            }
            refreshTrayMenu();
            const msg = !ok
              ? "Could not update Launch on Startup setting"
              : nowEnabled
                ? "Launch on Startup: On"
                : "Launch on Startup: Off";
            evalInInstagram(`if (window.showToast) window.showToast('${msg}');`);
          },
        },
      ],
    },
    {
      label: "How to IG-Now",
      submenu: [
        { label: "Image zoom: Ctrl+Click or right-click > View Image", enabled: false },
        { label: "Zoom: D / + (in), A / - (out), Ctrl+0 (reset)", enabled: false },
        { label: "Quick save: Right-click photo or video", enabled: false },
        { label: "Downloader: Sidebar or video bar for MP4, M4A & captions", enabled: false },
        { label: "Seek & Reels: Drag line, -5s/+5s, or arrow keys", enabled: false },
        { label: "Navigate back: Sidebar Back, Alt+Left, or Esc", enabled: false },
        { label: "Open Instagram URL: Ctrl+L", enabled: false },
        { label: "Refresh page: F5 or Ctrl+R", enabled: false },
        { label: "Settings: Ctrl+,", enabled: false },
        { label: "Quit IG-Now: Ctrl+Q", enabled: false },
        { label: "External links: Right-click link to open in browser", enabled: false },
        { label: "Instagram actions: Click, double-click, and swipe stay native", enabled: false },
      ],
    },
    { type: "separator" },
    {
      label: "Settings...",
      click: async () => {
        try {
          const win = await openInstagramWindow();
          if (win && !win.isDestroyed()) {
            evalInInstagram("if (window.__ignowOpenSettings) window.__ignowOpenSettings();");
          }
        } catch {}
      },
    },
    {
      label: "Check for Updates...",
      click: async () => {
        try {
          const win = await openInstagramWindow();
          if (win && !win.isDestroyed()) {
            evalInInstagram("if (window.__ignowOpenSettings) window.__ignowOpenSettings({ checkUpdates: true });");
          }
        } catch {}
      },
    },
    { type: "separator" },
    {
      label: "About IG-Now",
      click: async () => {
        try {
          const win = await openInstagramWindow();
          if (!win || win.isDestroyed()) return;
          const aboutJs = await backend.rpc("build_about_js", {
            runtimeLabel: "Electron Linux",
            subtitle: "Desktop client for Instagram powered by a shared Rust downloader.",
            version: APP_VERSION,
            disableBackdropBlur: backend.isBackdropBlurDisabled(process.platform, process.argv),
          });
          evalInInstagram(aboutJs);
        } catch (err) {
          console.error("[IG-Now] Failed to build About overlay:", err.message);
        }
      },
    },
    { type: "separator" },
    {
      label: "Quit IG-Now",
      click: () => quitCleanly(),
    },
  ];
  return Menu.buildFromTemplate(template);
}

function refreshTrayMenu() {
  if (tray) tray.setContextMenu(buildTrayMenu());
}

function setupTray() {
  tray = new Tray(loadAppIcon(true));
  tray.setToolTip(`IG-Now Desktop v${APP_VERSION}`);
  tray.setContextMenu(buildTrayMenu());
  tray.on("click", () => toggleShowHide());
}

function navigateInstagram(igPath) {
  openInstagramWindow()
    .then((win) => {
      if (!win || win.isDestroyed()) return;
      const targetUrl = `https://www.instagram.com${String(igPath || "/")}`;
      if (backend.isAllowedInstagramNavUrl(targetUrl)) {
        win.loadURL(targetUrl).catch(() => {});
      }
    })
    .catch(() => {});
}

function isWaylandSession() {
  return backend.isWaylandOzoneSession(process.platform, process.argv, process.env);
}

function getWorkAreaForDisplay(anchorWin = instagramWin) {
  if (anchorWin && !anchorWin.isDestroyed()) {
    return screen.getDisplayMatching(anchorWin.getBounds()).workArea;
  }
  return screen.getPrimaryDisplay().workArea;
}

function applyFrameToWindow(win, frame, minW, minH, wayland) {
  if (!win || win.isDestroyed()) return;
  if (frame.minWidth < minW || frame.minHeight < minH) {
    win.setMinimumSize(frame.minWidth, frame.minHeight);
  }
  if (wayland) {
    win.setSize(frame.width, frame.height);
  } else {
    win.setBounds({ x: frame.x, y: frame.y, width: frame.width, height: frame.height });
  }
}

function scheduleChromeFit(win, initFrame, defaultW, defaultH, minW, minH, isBorderless = false) {
  const wayland = isWaylandSession();
  const applyOnce = () => {
    if (!win || win.isDestroyed() || win.__ignowChromeFitted) return;
    win.__ignowChromeFitted = true;
    if (wayland || isBorderless) {
      computeFrame(getWorkAreaForDisplay(win), defaultW, defaultH, minW, minH, 0, 0)
        .then((waFrame) => {
          if (waFrame.width !== initFrame.width || waFrame.height !== initFrame.height) {
            applyFrameToWindow(win, waFrame, minW, minH, wayland);
          }
        })
        .catch(() => {});
      return;
    }
    const timer = setTimeout(() => {
      if (!win || win.isDestroyed() || !win.isVisible()) return;
      const overhead = backend.estimateChromeOverhead(
        win.getBounds(),
        win.getContentBounds(),
        { x: initFrame.x, y: initFrame.y }
      );
      if (overhead.overheadW > 0 || overhead.overheadH > 0) {
        cachedChromeOverhead = overhead;
      }
      const effectiveOverhead =
        overhead.overheadW > 0 || overhead.overheadH > 0 ? overhead : cachedChromeOverhead;
      computeFrame(
        getWorkAreaForDisplay(win),
        defaultW,
        defaultH,
        minW,
        minH,
        effectiveOverhead.overheadW,
        effectiveOverhead.overheadH
      )
        .then((fitted) => {
          if (
            fitted.width !== initFrame.width ||
            fitted.height !== initFrame.height ||
            fitted.x !== initFrame.x ||
            fitted.y !== initFrame.y
          ) {
            applyFrameToWindow(win, fitted, minW, minH, false);
          }
        })
        .catch(() => {});
    }, 150);
    if (typeof timer.unref === "function") timer.unref();
  };
  win.__ignowApplyInitialFit = applyOnce;
  return applyOnce;
}

async function resolveDeepLinkFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const raw of argv) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("-")) continue;
    if (!/^ignow:\/\//i.test(trimmed) && !/^https:\/\/(?:(?:www|m)\.)?instagram\.com(?:\/|\?|#|$)/i.test(trimmed)) {
      continue;
    }
    try {
      const res = await backend.rpc("parse_deep_link_url", { raw: trimmed }, 10000);
      if (res && typeof res.url === "string" && backend.isAllowedInstagramNavUrl(res.url)) {
        return res.url;
      }
    } catch {
      // Ignore invalid or transient deep-link parse errors.
    }
  }
  return null;
}

async function createInstagramWindow(startMinimized = false, initialUrl = null) {
  if (instagramWin && !instagramWin.isDestroyed()) {
    if (!startMinimized) await openInstagramWindow();
    return instagramWin;
  }

  const settings = await ensureSettingsLoaded();
  launchBorderless = Boolean(settings.borderlessTitlebar);
  const wayland = isWaylandSession();
  const frame = await computeFrame(
    screen.getPrimaryDisplay().workArea,
    DEFAULT_WIDTH,
    DEFAULT_HEIGHT,
    MIN_WIDTH,
    MIN_HEIGHT,
    wayland || launchBorderless ? 0 : cachedChromeOverhead.overheadW,
    wayland || launchBorderless ? 0 : cachedChromeOverhead.overheadH
  );

  const winOptions = {
    title: "IG-Now",
    frame: !launchBorderless,
    width: frame.width,
    height: frame.height,
    minWidth: frame.minWidth,
    minHeight: frame.minHeight,
    backgroundColor: "#121212",
    icon: loadAppIcon(false),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload-instagram.js"),
      partition: PROFILE_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  };
  if (!wayland) {
    winOptions.x = frame.x;
    winOptions.y = frame.y;
  }

  instagramWin = new BrowserWindow(winOptions);
  instagramWin.setMenuBarVisibility(false);
  hiddenMuted = Boolean(startMinimized);
  instagramWin.webContents.setAudioMuted(Boolean(settings.muteAppAudio));

  const applyInitialFit = scheduleChromeFit(
    instagramWin,
    frame,
    DEFAULT_WIDTH,
    DEFAULT_HEIGHT,
    MIN_WIDTH,
    MIN_HEIGHT,
    launchBorderless
  );

  let revealTimer = null;
  const revealWindow = () => {
    if (revealTimer) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
    if (!instagramWin || instagramWin.isDestroyed()) return;
    if (!instagramWin.isVisible()) {
      instagramWin.show();
      instagramWin.focus();
    }
    syncElectronAudio({ hidden: false });
    applyInitialFit();
    evalInInstagram("if (window.__ignowEnsureForegroundAudio) window.__ignowEnsureForegroundAudio();");
  };

  if (!startMinimized) {
    instagramWin.once("ready-to-show", revealWindow);
    revealTimer = setTimeout(revealWindow, 4000);
    if (typeof revealTimer.unref === "function") revealTimer.unref();
  }

  instagramWin.webContents.setWindowOpenHandler(({ url }) => {
    if (backend.isSafeHttpUrl(url)) {
      shell.openExternal(url).catch((err) => {
        console.error("[IG-Now] Failed to open external link:", err.message);
      });
    }
    return { action: "deny" };
  });

  instagramWin.webContents.on("will-navigate", (event, targetUrl) => {
    if (!backend.isAllowedInstagramNavUrl(targetUrl)) {
      event.preventDefault();
      if (backend.isSafeHttpUrl(targetUrl)) {
        shell.openExternal(targetUrl).catch((err) => {
          console.error("[IG-Now] Failed to open external link:", err.message);
        });
      }
    }
  });

  const applySavedZoom = () => {
    if (instagramWin && !instagramWin.isDestroyed()) {
      instagramWin.webContents.setZoomFactor(instagramZoomFactor);
    }
  };
  instagramWin.webContents.on("dom-ready", applySavedZoom);

  // Works on every page; the in-page handler only runs on instagram.com.
  instagramWin.webContents.on("before-input-event", (event, input) => {
    if (!backend.isQuitShortcut(input)) return;
    event.preventDefault();
    quitCleanly();
  });

  instagramWin.webContents.on("did-finish-load", () => {
    if (instagramWin && !instagramWin.isDestroyed()) {
      applySavedZoom();
      syncElectronAudio();
      if (instagramWin.isVisible() && !instagramWin.isMinimized()) {
        evalInInstagram("if (window.__ignowEnsureForegroundAudio) window.__ignowEnsureForegroundAudio();");
      }
    }
  });

  instagramWin.on("close", (event) => {
    if (!isQuitting) {
      if (cachedSettings?.closeToTray !== false) {
        event.preventDefault();
        syncElectronAudio({ hidden: true });
        evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
        instagramWin.hide();
      } else {
        event.preventDefault();
        isQuitting = true;
        syncElectronAudio({ hidden: true });
        evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
        backend.shutdown();
        app.exit(0);
      }
    }
  });

  instagramWin.on("minimize", () => {
    syncElectronAudio({ hidden: true });
    evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
  });

  instagramWin.on("restore", () => {
    syncElectronAudio({ hidden: false });
    evalInInstagram(
      "if (window.__resumeIfNeeded) window.__resumeIfNeeded(); if (window.__ignowEnsureForegroundAudio) window.__ignowEnsureForegroundAudio();"
    );
  });

  instagramWin.on("focus", () => {
    if (instagramWin && !instagramWin.isDestroyed() && instagramWin.isVisible() && !instagramWin.isMinimized()) {
      syncElectronAudio({ hidden: false });
      evalInInstagram(
        "if (window.__resumeIfNeeded) window.__resumeIfNeeded(); if (window.__ignowEnsureForegroundAudio) window.__ignowEnsureForegroundAudio();"
      );
    }
  });

  instagramWin.on("closed", () => {
    if (revealTimer) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
    for (const [reqId, resolver] of pendingProbes) {
      pendingProbes.delete(reqId);
      resolver("");
    }
    instagramWin = null;
  });

  const loadTarget =
    typeof initialUrl === "string" && backend.isAllowedInstagramNavUrl(initialUrl)
      ? initialUrl
      : "https://www.instagram.com/";
  instagramWin.loadURL(loadTarget);
  return instagramWin;
}

async function openDownloaderWindow(args = {}) {
  const cleanUrl = typeof args.url === "string" ? args.url.trim() : "";
  const cleanPayload = typeof args.payloadJson === "string" ? args.payloadJson.trim() : "";
  const slideIndex = Number.isInteger(args.slideIndex) ? args.slideIndex : null;
  const cleanSlideHint = typeof args.slideHint === "string" ? args.slideHint.trim() : "";

  if (cleanUrl || cleanPayload || slideIndex !== null || cleanSlideHint) {
    pendingDownloaderContext = {
      url: cleanUrl,
      payloadJson: cleanPayload || null,
      slideIndex,
      slideHint: cleanSlideHint || null,
    };
    if (cleanUrl || cleanPayload) {
      const prefetchKey = prefetchKeyForInput(cleanUrl);
      const promise = inspectInstagramPostCmd(
        { url: cleanUrl, seedPayloadJson: cleanPayload || null },
        { skipPrefetch: true }
      );
      promise.catch(() => {});
      prefetchedInspection = { key: prefetchKey, promise, startedAt: Date.now() };
    }
  }

  const wayland = isWaylandSession();
  if (downloaderWin && !downloaderWin.isDestroyed()) {
    const hiddenOrMin = !downloaderWin.isVisible() || downloaderWin.isMinimized();
    if (downloaderWin.isMinimized()) downloaderWin.restore();
    if (hiddenOrMin) {
      const fitted = await computeFrame(
        getWorkAreaForDisplay(instagramWin),
        DOWNLOADER_WIDTH,
        DOWNLOADER_HEIGHT,
        DOWNLOADER_MIN_WIDTH,
        DOWNLOADER_MIN_HEIGHT,
        0,
        0
      );
      applyFrameToWindow(
        downloaderWin,
        fitted,
        DOWNLOADER_MIN_WIDTH,
        DOWNLOADER_MIN_HEIGHT,
        wayland
      );
    }
    downloaderWin.show();
    downloaderWin.focus();
    downloaderWin.webContents
      .executeJavaScript("if (window.__ignowLoadDownloaderContext) window.__ignowLoadDownloaderContext();", false)
      .catch(() => {});
    return;
  }

  const frame = await computeFrame(
    getWorkAreaForDisplay(instagramWin),
    DOWNLOADER_WIDTH,
    DOWNLOADER_HEIGHT,
    DOWNLOADER_MIN_WIDTH,
    DOWNLOADER_MIN_HEIGHT,
    0,
    0
  );

  const dlOptions = {
    title: "IG-Now Downloader",
    frame: false,
    width: frame.width,
    height: frame.height,
    minWidth: frame.minWidth,
    minHeight: frame.minHeight,
    backgroundColor: "#090a0d",
    icon: loadAppIcon(false),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload-downloader.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (!wayland) {
    dlOptions.x = frame.x;
    dlOptions.y = frame.y;
  }

  downloaderWin = new BrowserWindow(dlOptions);
  downloaderWin.setMenuBarVisibility(false);

  const applyInitialFit = scheduleChromeFit(
    downloaderWin,
    frame,
    DOWNLOADER_WIDTH,
    DOWNLOADER_HEIGHT,
    DOWNLOADER_MIN_WIDTH,
    DOWNLOADER_MIN_HEIGHT,
    true
  );

  let revealTimer = null;
  const revealDownloader = () => {
    if (revealTimer) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
    if (!downloaderWin || downloaderWin.isDestroyed()) return;
    if (!downloaderWin.isVisible()) {
      downloaderWin.show();
      downloaderWin.focus();
    }
    applyInitialFit();
  };
  downloaderWin.once("ready-to-show", revealDownloader);
  revealTimer = setTimeout(revealDownloader, 2500);
  if (typeof revealTimer.unref === "function") revealTimer.unref();

  downloaderWin.webContents.setWindowOpenHandler(({ url }) => {
    if (backend.isSafeHttpUrl(url)) shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });

  downloaderWin.webContents.on("will-navigate", (event, targetUrl) => {
    if (!backend.isDownloaderFileOrigin(targetUrl, DOWNLOADER_FILE_URL)) event.preventDefault();
  });

  downloaderWin.on("closed", () => {
    if (revealTimer) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
    downloaderZoomFactor = 1;
    downloaderWin = null;
  });

  downloaderWin.loadFile(DOWNLOADER_HTML_PATH);
}

async function openDownloadsFolder() {
  const dir = await prepareDownloadFolder();
  const err = await shell.openPath(dir);
  if (err) throw new Error(err);
}

function probePostViaInstagramWindow(cleanInput, shortcode, hasFfmpeg, cancelGuard = null) {
  return new Promise((resolve) => {
    if (!instagramWin || instagramWin.isDestroyed() || cancelGuard?.cancelled) {
      resolve(null);
      return;
    }
    if (pendingProbes.size >= 20) {
      const oldestKey = pendingProbes.keys().next().value;
      const oldestResolve = pendingProbes.get(oldestKey);
      pendingProbes.delete(oldestKey);
      if (oldestResolve) oldestResolve("");
    }
    const requestId = `probe-${Date.now()}-${probeSeq++}`;
    let settled = false;
    const cleanup = (value = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pendingProbes.delete(requestId);
      if (cancelGuard && cancelGuard.cancel === onCancel) cancelGuard.cancel = null;
      resolve(value);
    };
    const onCancel = () => cleanup(null);
    const timer = setTimeout(onCancel, 15000);
    if (typeof timer.unref === "function") timer.unref();
    if (cancelGuard) cancelGuard.cancel = onCancel;

    pendingProbes.set(requestId, async (rawPayload) => {
      clearTimeout(timer);
      if (!rawPayload || settled) {
        cleanup(null);
        return;
      }
      try {
        const post = await backend.rpc("extract_post_from_probe", {
          payload: rawPayload,
          shortcode,
          hasFfmpeg,
        });
        cleanup(post || null);
      } catch {
        cleanup(null);
      }
    });

    const script = `if (window.__ignowTools && window.__ignowTools.probePostForDownloader) window.__ignowTools.probePostForDownloader(${JSON.stringify(
      requestId
    )}, ${JSON.stringify(cleanInput)});`;
    instagramWin.webContents.executeJavaScript(script, false).catch(() => cleanup(null));
  });
}

async function saveMediaBytesCmd({ data, mediaType, subfolder, fileStem }) {
  const buf = backend.toMediaBuffer(data);
  if (!buf || buf.length === 0) {
    throw new Error("Instagram returned an empty media response.");
  }
  if (buf.length > MAX_SAVE_MEDIA_BYTES) {
    throw new Error("Media payload exceeds maximum allowed size (128 MiB).");
  }
  const baseDir = getDownloadsBaseDir();
  return backend.rpc("save_media_bytes", {
    baseDir,
    dataBase64: buf.toString("base64"),
    mediaType: String(mediaType || "image"),
    subfolder: subfolder || null,
    fileStem: fileStem || null,
  });
}

async function saveCaptionFileCmd({ post, customCaption, subfolder, fileStem }) {
  const baseDir = getDownloadsBaseDir();
  return backend.rpc("save_caption_file", {
    baseDir,
    post: post || {},
    customCaption: typeof customCaption === "string" ? customCaption : null,
    subfolder: subfolder || null,
    fileStem: fileStem || null,
  });
}

function prefetchKeyForInput(input) {
  const clean = String(input || "").trim();
  const match = clean.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})/i);
  if (match) return `sc:${match[1]}`;
  if (/^[A-Za-z0-9_-]{5,32}$/.test(clean)) return `sc:${clean}`;
  return clean;
}

function isVideoRouteUrl(input) {
  return /\/(?:reel|reels|tv)\//i.test(String(input || ""));
}

function isCompletePostResult(post, shortcode, urlHint) {
  if (!post || !post.username || !Array.isArray(post.items) || !post.items.length) return false;
  if (shortcode && post.shortcode && post.shortcode !== shortcode) return false;
  if (isVideoRouteUrl(urlHint) && !post.items.some((item) => item.kind === "video")) return false;
  return post.items.every((item) => Array.isArray(item.formats) && item.formats.length > 0 && item.formats.every((f) => f.videoUrl));
}

async function inspectInstagramPostCmd({ url, seedPayloadJson }, options = {}) {
  const cleanInput = String(url || "").trim();
  const canonicalKey = prefetchKeyForInput(cleanInput);
  if (!options.skipPrefetch && prefetchedInspection) {
    const entry = prefetchedInspection;
    prefetchedInspection = null;
    if (entry.key === canonicalKey && Date.now() - entry.startedAt < 20000) {
      try {
        const prefetched = await entry.promise;
        if (isCompletePostResult(prefetched, null, cleanInput)) return prefetched;
      } catch {
        // Fall through to a fresh inspection attempt.
      }
    }
  }
  const shortcode = await backend.rpc("shortcode_from_url", { url: cleanInput });
  const hasFfmpeg = Boolean(await backend.rpc("find_ffmpeg"));
  let seedPost = null;
  if (typeof seedPayloadJson === "string" && seedPayloadJson.trim()) {
    seedPost = await backend.rpc("extract_post_from_json", {
      text: seedPayloadJson,
      shortcode,
      hasFfmpeg,
    });
    if (
      seedPost &&
      (await backend.rpc("is_complete_seed", {
        seedJson: seedPayloadJson,
        post: seedPost,
        shortcode,
        urlHint: cleanInput,
      }))
    ) {
      return seedPost;
    }
  }
  const { cookieHeader, csrfToken } = await getInstagramAuthHeaders();
  const probeGuard = { cancelled: false, cancel: null };
  const cancelProbe = () => {
    probeGuard.cancelled = true;
    if (typeof probeGuard.cancel === "function") probeGuard.cancel();
  };
  const httpPromise = backend
    .rpc("inspect_post", {
      url: cleanInput,
      seedPayloadJson: seedPayloadJson || null,
      cookieHeader,
      csrfToken,
    })
    .then((post) => ({ source: "http", ok: true, post }), (err) => ({ source: "http", ok: false, err }));
  const probePromise = probePostViaInstagramWindow(cleanInput, shortcode, hasFfmpeg, probeGuard)
    .then((post) => ({ source: "probe", ok: Boolean(post), post }), () => ({ source: "probe", ok: false, post: null }));

  try {
    const first = await Promise.race([httpPromise, probePromise]);
    if (first.ok && first.post) {
      let best = seedPost
        ? await backend.rpc("pick_richer_post", { httpPost: first.post, seedPost })
        : first.post;
      if (isCompletePostResult(best, shortcode, cleanInput) && best.caption) {
        if (first.source === "http") cancelProbe();
        return best;
      }
      const second = await (first.source === "http" ? probePromise : httpPromise);
      if (second.ok && second.post) {
        best = await backend.rpc("pick_richer_post", { httpPost: best, seedPost: second.post });
      }
      return best;
    }
    const second = await (first.source === "http" ? probePromise : httpPromise);
    if (second.ok && second.post) {
      return seedPost
        ? await backend.rpc("pick_richer_post", { httpPost: second.post, seedPost })
        : second.post;
    }
    if (seedPost) return seedPost;
    const httpErr = first.source === "http" ? first.err : second.err;
    throw httpErr || new Error("Instagram did not return playable media.");
  } finally {
    cancelProbe();
  }
}

async function downloadPostSelectionCmd({ post, itemIndex, formatId, mode, customCaption }) {
  const baseDir = getDownloadsBaseDir();
  const { cookieHeader } = await getInstagramAuthHeaders();
  return backend.rpc(
    "download_post_selection",
    {
      baseDir,
      post: post || {},
      itemIndex: Number.isInteger(itemIndex) ? itemIndex : 0,
      formatId: formatId || null,
      mode: String(mode || "single"),
      customCaption: typeof customCaption === "string" ? customCaption : null,
      cookieHeader: cookieHeader || null,
      userAgent: backend.DEFAULT_UA,
    },
    {
      timeoutMs: 300000,
      onEvent: (eventName, payload) => {
        if (eventName === "downloader-progress" && downloaderWin && !downloaderWin.isDestroyed()) {
          downloaderWin.webContents.send("ignow:downloader-progress", payload);
        }
      },
    }
  );
}

function quitCleanly() {
  isQuitting = true;
  syncElectronAudio({ hidden: true });
  backend.shutdown();
  app.exit(0);
}

async function handleIpcCommand(event, command, rawArgs = {}) {
  const frameUrl = event.senderFrame?.url || "";
  const fromIg =
    Boolean(instagramWin && !instagramWin.isDestroyed()) &&
    event.sender === instagramWin.webContents &&
    event.senderFrame === instagramWin.webContents.mainFrame;
  const fromDl =
    Boolean(downloaderWin && !downloaderWin.isDestroyed()) &&
    event.sender === downloaderWin.webContents &&
    event.senderFrame === downloaderWin.webContents.mainFrame;

  const allowed =
    (fromIg && backend.isAllowedInstagramIpcOrigin(frameUrl) && REMOTE_COMMANDS.has(command)) ||
    (fromDl && backend.isDownloaderFileOrigin(frameUrl, DOWNLOADER_FILE_URL) && DOWNLOADER_COMMANDS.has(command));
  if (!allowed) {
    throw new Error(`Unauthorized IPC command "${command}" from origin "${frameUrl}".`);
  }
  const proto = rawArgs && typeof rawArgs === "object" ? Object.getPrototypeOf(rawArgs) : null;
  const isPlainArgs =
    rawArgs === undefined ||
    rawArgs === null ||
    (typeof rawArgs === "object" && !Array.isArray(rawArgs) && (proto === Object.prototype || proto === null));
  if (!isPlainArgs) {
    throw new Error(`Invalid IPC arguments for command "${command}".`);
  }
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};

  switch (command) {
    case "prepare_download_folder":
      return prepareDownloadFolder();
    case "open_downloads_folder":
      return openDownloadsFolder();
    case "open_external_url": {
      const url = String(args.url || "");
      if (!backend.isSafeHttpUrl(url)) {
        throw new Error("Only safe HTTP(S) URLs can be opened externally.");
      }
      await shell.openExternal(url);
      return null;
    }
    case "report_dm_unread": {
      const count = Number(args.count) || 0;
      const viewingInbox = Boolean(args.viewingInbox);
      const focusedInbox =
        viewingInbox &&
        Boolean(
          instagramWin &&
            !instagramWin.isDestroyed() &&
            instagramWin.isVisible() &&
            !instagramWin.isMinimized() &&
            instagramWin.isFocused()
        );
      const suppress = focusedInbox || Date.now() - startedAtMs < 10000;
      const check = await backend.rpc("check_dm_unread", { count, suppress, applyGrace: false });
      if (check?.notify) {
        showNotification("You have new Instagram messages. Open IG-Now to read them.");
      }
      return null;
    }
    case "download_media": {
      const url = String(args.url || "");
      if (!backend.isSafeHttpUrl(url)) {
        throw new Error("Instagram did not provide a downloadable HTTP(S) media URL.");
      }
      const mediaType = String(args.mediaType || "image");
      const targetPath = await mediaTargetPath(mediaType, args.subfolder, args.fileStem);
      const referer = backend.isSafeHttpUrl(args.referer) ? args.referer : "https://www.instagram.com/";
      const ua = backend.sanitizeHeaderValue(args.userAgent || "").trim() || backend.DEFAULT_UA;
      const { cookieHeader } = await getInstagramAuthHeaders(args.cookies || null);
      const result = await backend.rpc(
        "download_media",
        {
          url,
          mediaType,
          audioUrl: args.audioUrl || null,
          fallbackAudioUrl: null,
          fallbackCandidates: [],
          referer,
          userAgent: ua,
          cookieHeader,
          targetPath,
        },
        300000
      );
      return result.path;
    }
    case "save_media_bytes":
      return saveMediaBytesCmd(args);
    case "open_downloader_window":
      await openDownloaderWindow(args);
      return null;
    case "take_pending_downloader_context": {
      const ctx = pendingDownloaderContext;
      pendingDownloaderContext = null;
      return ctx;
    }
    case "submit_downloader_probe": {
      const resolver = pendingProbes.get(String(args.requestId || ""));
      if (!resolver) return false;
      pendingProbes.delete(String(args.requestId));
      resolver(String(args.payloadJson || ""));
      return true;
    }
    case "inspect_instagram_post":
      return inspectInstagramPostCmd(args);
    case "save_caption_file":
      return saveCaptionFileCmd(args);
    case "download_post_selection":
      return downloadPostSelectionCmd(args);
    case "adjust_zoom":
      return applyNativeZoom(
        fromIg ? instagramWin : downloaderWin,
        args.action,
        fromIg ? "instagram" : "downloader",
        true
      );
    case "get_settings": {
      const value = await backend.rpc("get_settings", { configDir: app.getPath("userData") });
      cachedSettings = value;
      return value;
    }
    case "update_settings": {
      const prev = await ensureSettingsLoaded();
      const next = await backend.rpc("update_settings", {
        configDir: app.getPath("userData"),
        patch: args.patch || {},
      });
      cachedSettings = next;
      if (prev.muteAppAudio !== next.muteAppAudio) {
        syncElectronAudio();
      }
      const requiresRestart = next.borderlessTitlebar !== launchBorderless;
      const live = backend.livePageSettings(next, launchBorderless);
      const uiChanged =
        JSON.stringify({ ...prev, lastUpdateCheckAt: 0 }) !==
        JSON.stringify({ ...next, lastUpdateCheckAt: 0 });
      if (uiChanged) {
        evalInInstagram(
          `if (window.__ignowApplySettings) window.__ignowApplySettings(${JSON.stringify(live)});`
        );
      }
      return { settings: next, liveSettings: live, requiresRestart };
    }
    case "window_control": {
      const win = fromIg ? instagramWin : downloaderWin;
      if (!win || win.isDestroyed()) return null;
      const act = String(args.action || "").trim().toLowerCase();
      if (act === "minimize") {
        win.minimize();
        return { maximized: win.isMaximized() };
      } else if (act === "toggle_maximize" || act === "maximize") {
        const wasMax = win.isMaximized();
        if (wasMax) win.unmaximize();
        else win.maximize();
        return { maximized: !wasMax };
      } else if (act === "is_maximized") {
        return { maximized: win.isMaximized() };
      } else if (act === "drag") {
        return { maximized: win.isMaximized() };
      } else if (act === "close") {
        if (fromIg) {
          if (cachedSettings?.closeToTray !== false) {
            syncElectronAudio({ hidden: true });
            evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
            win.hide();
          } else {
            isQuitting = true;
            syncElectronAudio({ hidden: true });
            evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
            backend.shutdown();
            app.exit(0);
          }
        } else {
          win.close();
        }
      }
      return { maximized: win.isMaximized() };
    }
    case "check_for_updates": {
      const result = await backend.rpc("check_for_updates", { currentVersion: APP_VERSION }, 30000);
      lastVerifiedUpdate = result && typeof result === "object" ? result : null;
      return result;
    }
    case "download_update": {
      let verified = lastVerifiedUpdate;
      if (!verified?.hasUpdate || !verified.assetUrl || !verified.assetName) {
        verified = await backend.rpc("check_for_updates", { currentVersion: APP_VERSION }, 30000);
        lastVerifiedUpdate = verified && typeof verified === "object" ? verified : null;
      }
      if (!verified?.hasUpdate || !verified.assetUrl || !verified.assetName) {
        throw new Error("No verified update asset is available to download.");
      }
      const updatesDir = path.join(getDownloadsBaseDir(), "Updates");
      const downloaded = await backend.rpc(
        "download_update",
        {
          assetUrl: verified.assetUrl,
          assetName: verified.assetName,
          expectedSha256: verified.expectedSha256 || null,
          checksumsUrl: verified.checksumsUrl || null,
          updatesDir,
        },
        320000
      );
      if (downloaded?.path) {
        const lowerPath = String(downloaded.path).toLowerCase();
        if (![".exe", ".msi", ".dmg", ".appimage", ".deb", ".rpm"].some((ext) => lowerPath.endsWith(ext))) {
          throw new Error("Refusing to open disallowed update file type.");
        }
        if (lowerPath.endsWith(".appimage")) {
          shell.showItemInFolder(downloaded.path);
        } else {
          const openErr = await shell.openPath(downloaded.path);
          if (openErr) {
            throw new Error(`Update saved to ${downloaded.path}, but opening failed: ${openErr}`);
          }
        }
      }
      return downloaded;
    }
    case "restart_app":
      isQuitting = true;
      app.relaunch(backend.buildRelaunchOptions(process.env, process.argv));
      backend.shutdown();
      app.exit(0);
      return null;
    case "quit_app":
      quitCleanly();
      return null;
    case "get_audio_status": {
      const muted = Boolean(
        instagramWin && !instagramWin.isDestroyed() && instagramWin.webContents.isAudioMuted()
      );
      const userMuted = Boolean(cachedSettings?.muteAppAudio);
      return {
        supported: false,
        muted: muted || userMuted || hiddenMuted,
        userMuted,
        hiddenMuted,
        volume: 1,
        peak: 0,
        activeSessions: instagramWin && !instagramWin.isDestroyed() ? 1 : 0,
      };
    }
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

function registerIpcHandlers() {
  ipcMain.on("ignow:get-init-scripts", (event) => {
    const frameUrl = event.senderFrame?.url || "";
    const fromIg =
      Boolean(instagramWin && !instagramWin.isDestroyed()) &&
      event.sender === instagramWin.webContents &&
      event.senderFrame === instagramWin.webContents.mainFrame;
    if (fromIg && backend.isAllowedInstagramIpcOrigin(frameUrl)) {
      event.returnValue = {
        ...getInitScripts(),
        settings: backend.livePageSettings(cachedSettings, launchBorderless),
        disableBackdropBlur: backend.isBackdropBlurDisabled(process.platform, process.argv),
      };
    } else {
      event.returnValue = null;
    }
  });

  ipcMain.handle("ignow:invoke", async (event, command, args) => {
    try {
      const value = await handleIpcCommand(event, command, args);
      return { ok: true, value };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });
}

function preconnectInstagramSession() {
  try {
    const igSession = session.fromPartition(PROFILE_PARTITION);
    for (const url of [
      "https://www.instagram.com",
      "https://static.cdninstagram.com",
      "https://scontent.cdninstagram.com",
    ]) {
      igSession.preconnect({ url, numSockets: 2 });
    }
  } catch {
    // Ignore preconnect failures.
  }
}

for (const [flag, val] of backend.getLinuxStartupSwitches(
  process.platform,
  process.argv,
  process.env,
  null,
  process.execPath
)) {
  if (val !== undefined) app.commandLine.appendSwitch(flag, val);
  else app.commandLine.appendSwitch(flag);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName("IG-Now");

  app.on("second-instance", (_event, argv) => {
    resolveDeepLinkFromArgv(argv)
      .then(async (deepUrl) => {
        if (deepUrl) {
          const existed = Boolean(instagramWin && !instagramWin.isDestroyed());
          const win = await openInstagramWindow(deepUrl);
          if (existed && win && !win.isDestroyed()) {
            win.loadURL(deepUrl).catch(() => {});
          }
          return;
        }
        if (!argv.includes("--minimized")) {
          await openInstagramWindow();
        }
      })
      .catch(() => {});
  });

  app.on("before-quit", () => {
    isQuitting = true;
    backend.shutdown();
  });

  app.on("window-all-closed", () => {
    if (isQuitting) app.quit();
  });

function scheduleAutoUpdateCheck() {
  const runCheck = async () => {
    if (isQuitting) return;
    let delayMs = 86400 * 1000;
    try {
      const settings = await ensureSettingsLoaded();
      if (settings.autoCheckUpdates) {
        const nowSec = Math.floor(Date.now() / 1000);
        const elapsed = Math.max(0, nowSec - Number(settings.lastUpdateCheckAt || 0));
        if (elapsed >= 86400) {
          const res = await backend.rpc("check_for_updates", { currentVersion: APP_VERSION }, 30000);
          lastVerifiedUpdate = res && typeof res === "object" ? res : null;
          cachedSettings = await backend.rpc("update_settings", {
            configDir: app.getPath("userData"),
            patch: { lastUpdateCheckAt: nowSec },
          });
          if (res?.hasUpdate) {
            evalInInstagram(
              `if (window.showToast) window.showToast(${JSON.stringify(`IG-Now v${res.latestVersion} is available. Open Settings to update.`)});`
            );
          }
        } else {
          delayMs = Math.max(60000, (86400 - elapsed) * 1000);
        }
      }
    } catch {
      // Non-fatal background update check failure.
    }
    if (!isQuitting) {
      const t = setTimeout(runCheck, delayMs);
      if (typeof t.unref === "function") t.unref();
    }
  };
  const initial = setTimeout(runCheck, 6000);
  if (typeof initial.unref === "function") initial.unref();
}

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    try {
      app.setAsDefaultProtocolClient("ignow");
    } catch {}
    const configDir = app.getPath("userData");
    try {
      const [zoom, settings] = await Promise.all([
        backend.rpc("load_zoom", { configDir }),
        backend.rpc("get_settings", { configDir }),
      ]);
      instagramZoomFactor = typeof zoom === "number" ? zoom : 1;
      cachedSettings = settings;
    } catch (err) {
      console.error("[IG-Now] Failed to load initial config from Rust backend:", err.message);
      cachedSettings = {
        borderlessTitlebar: true,
        closeToTray: true,
        showImageDownloadButton: true,
        showSidebarFollowingButton: true,
        muteReelsByDefault: false,
        muteAppAudio: false,
        appearance: "match",
        autoCheckUpdates: true,
        lastUpdateCheckAt: 0,
      };
    }
    warmStartupAssets();
    preconnectInstagramSession();
    registerIpcHandlers();
    setupTray();
    const initialDeepUrl = await resolveDeepLinkFromArgv(process.argv.slice(1));
    const startMinimized = !initialDeepUrl && process.argv.includes("--minimized");
    await createInstagramWindow(startMinimized, initialDeepUrl);
    scheduleAutoUpdateCheck();
  });
}
