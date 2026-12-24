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

const APP_VERSION = pkg.version || "2.5.5";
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
const DOWNLOADER_WIDTH = 765;
const DOWNLOADER_HEIGHT = 885;
const DOWNLOADER_MIN_WIDTH = 580;
const DOWNLOADER_MIN_HEIGHT = 620;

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
  "get_audio_status",
]);

const DOWNLOADER_COMMANDS = new Set([
  "open_downloader_window",
  "take_pending_downloader_context",
  "inspect_instagram_post",
  "download_post_selection",
  "save_caption_file",
  "open_downloads_folder",
  "open_external_url",
  "prepare_download_folder",
  "adjust_zoom",
]);

const startedAtMs = Date.now();
const unreadTracker = new backend.UnreadTracker();
const pendingProbes = new Map();
let pendingDownloaderContext = null;
let probeSeq = 1;

let instagramWin = null;
let downloaderWin = null;
let tray = null;
let isQuitting = false;

let cachedInitScripts = null;
let cachedAboutLogoB64 = null;
let cachedSmallIcon = null;
let cachedLargeIcon = null;
let cachedChromeOverhead = { overheadW: 0, overheadH: 0 };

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
  if (cachedAboutLogoB64 === null) {
    fsp
      .readFile(path.join(ICONS_DIR, "128x128.png"))
      .then((buf) => {
        if (cachedAboutLogoB64 === null) cachedAboutLogoB64 = buf.toString("base64");
      })
      .catch(() => {
        if (cachedAboutLogoB64 === null) cachedAboutLogoB64 = "";
      });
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

function getAboutLogoB64() {
  if (cachedAboutLogoB64 === null) {
    try {
      cachedAboutLogoB64 = fs.readFileSync(path.join(ICONS_DIR, "128x128.png")).toString("base64");
    } catch {
      cachedAboutLogoB64 = "";
    }
  }
  return cachedAboutLogoB64;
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

function isInstagramOrigin(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === "https:" && (host === "instagram.com" || host.endsWith(".instagram.com"));
  } catch {
    return false;
  }
}

function isDownloaderOrigin(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl);
    const expected = new URL(DOWNLOADER_FILE_URL);
    return parsed.protocol === "file:" && parsed.pathname === expected.pathname;
  } catch {
    return false;
  }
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
    pairs = cookies.map((c) => [c.name, c.value]);
  } catch {
    pairs = [];
  }
  const merged = backend.cookieHeaderAndCsrfFromPairs(pairs);
  if (merged.cookieHeader) return merged;
  const cleanFb = fallbackCookie ? backend.sanitizeHeaderValue(fallbackCookie).trim() : "";
  return { cookieHeader: cleanFb || null, csrfToken: null };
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
  n.on("click", () => openInstagramWindow());
  n.show();
}

function evalInInstagram(code) {
  if (!instagramWin || instagramWin.isDestroyed()) return;
  instagramWin.webContents.executeJavaScript(code, false).catch(() => {});
}

function openInstagramWindow() {
  if (!instagramWin || instagramWin.isDestroyed()) {
    createInstagramWindow(false);
    return null;
  }
  const wasHidden = !instagramWin.isVisible() || instagramWin.isMinimized();
  if (instagramWin.isMinimized()) instagramWin.restore();
  instagramWin.show();
  instagramWin.focus();
  if (wasHidden && instagramWin.__ignowApplyInitialFit) {
    instagramWin.__ignowApplyInitialFit();
  }
  evalInInstagram("if (window.__resumeIfNeeded) window.__resumeIfNeeded();");
  return instagramWin;
}

function toggleShowHide() {
  if (!instagramWin || instagramWin.isDestroyed()) {
    createInstagramWindow(false);
    return;
  }
  const wasHidden = !instagramWin.isVisible() || instagramWin.isMinimized();
  const needsRestore = wasHidden || !instagramWin.isFocused();
  if (needsRestore) {
    if (instagramWin.isMinimized()) instagramWin.restore();
    instagramWin.show();
    instagramWin.focus();
    if (wasHidden && instagramWin.__ignowApplyInitialFit) {
      instagramWin.__ignowApplyInitialFit();
    }
    evalInInstagram("if (window.__resumeIfNeeded) window.__resumeIfNeeded();");
  } else {
    evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
    instagramWin.hide();
  }
}

function getAutostartExecCommand() {
  return backend.buildAutostartExecCommand(app.isPackaged, process.execPath, __dirname, process.env);
}

function loadInitialSettingsSync() {
  try {
    const raw = fs.readFileSync(path.join(app.getPath("userData"), "settings.json"), "utf8");
    return backend.sanitizeSettings(JSON.parse(raw));
  } catch {
    return backend.sanitizeSettings(null);
  }
}

let cachedSettings = null;
let instagramZoomFactor = 1;
let downloaderZoomFactor = 1;

function clampZoomFactor(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 1;
  return Math.round(Math.min(2, Math.max(0.5, n)) * 100) / 100;
}

function getZoomConfigPath() {
  return path.join(app.getPath("userData"), "zoom.json");
}

function loadSavedZoomFactor() {
  try {
    const parsed = JSON.parse(fs.readFileSync(getZoomConfigPath(), "utf8"));
    return clampZoomFactor(parsed?.zoom);
  } catch {
    return 1;
  }
}

function saveZoomFactor(factor) {
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(getZoomConfigPath(), JSON.stringify({ zoom: clampZoomFactor(factor) }), "utf8");
  } catch {
    // Non-fatal preference write failure.
  }
}

function stepZoomFactor(current, action) {
  const base = clampZoomFactor(current);
  switch (String(action || "").trim().toLowerCase()) {
    case "in": return clampZoomFactor(base + 0.1);
    case "out": return clampZoomFactor(base - 0.1);
    case "reset": return 1;
    case "get": return base;
    default: throw new Error(`Unsupported zoom action: ${action}`);
  }
}

function applyNativeZoom(win, action, persistKey = null, showToast = true) {
  if (!win || win.isDestroyed()) return 1;
  const isIg = persistKey === "instagram";
  const current = isIg ? instagramZoomFactor : downloaderZoomFactor;
  const next = stepZoomFactor(current, action);
  if (isIg) {
    instagramZoomFactor = next;
    if (String(action).toLowerCase() !== "get") saveZoomFactor(next);
  } else {
    downloaderZoomFactor = next;
  }
  win.webContents.executeJavaScript("if(document.body&&document.body.style.zoom)document.body.style.zoom='';", false).catch(() => {});
  win.webContents.setZoomFactor(next);
  if (showToast && String(action).toLowerCase() !== "get") {
    const pct = Math.round(next * 100);
    win.webContents.executeJavaScript(`if(window.showToast)window.showToast('Zoom: ${pct}%');`, false).catch(() => {});
  }
  return next;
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
          label: "Refresh page",
          click: () => {
            if (openInstagramWindow()) evalInInstagram("window.location.reload();");
          },
        },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Zoom in (+10%)",
          click: () => {
            const win = openInstagramWindow();
            if (win) applyNativeZoom(win, "in", "instagram", true);
          },
        },
        {
          label: "Zoom out (-10%)",
          click: () => {
            const win = openInstagramWindow();
            if (win) applyNativeZoom(win, "out", "instagram", true);
          },
        },
        {
          label: "Reset zoom (100%)",
          click: () => {
            const win = openInstagramWindow();
            if (win) applyNativeZoom(win, "reset", "instagram", true);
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
          click: () => openDownloaderWindow({}),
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
          click: () => {
            if (openInstagramWindow() && instagramWin && !instagramWin.isDestroyed()) {
              instagramWin.webContents.openDevTools({ mode: "detach" });
            }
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
        { label: "External links: Right-click link to open in browser", enabled: false },
        { label: "Instagram actions: Click, double-click, and swipe stay native", enabled: false },
      ],
    },
    { type: "separator" },
    {
      label: "Settings...",
      click: () => {
        if (openInstagramWindow()) {
          evalInInstagram("if (window.__ignowOpenSettings) window.__ignowOpenSettings();");
        }
      },
    },
    {
      label: "Check for Updates...",
      click: () => {
        if (openInstagramWindow()) {
          evalInInstagram("if (window.__ignowOpenSettings) window.__ignowOpenSettings({ checkUpdates: true });");
        }
      },
    },
    { type: "separator" },
    {
      label: "About IG-Now",
      click: () => {
        if (openInstagramWindow()) {
          evalInInstagram(
            backend.buildAboutJs(APP_VERSION, getAboutLogoB64(), {
              disableBackdropBlur: backend.shouldDisableGpuCompositing(process.platform, process.argv),
            })
          );
        }
      },
    },
    { type: "separator" },
    {
      label: "Quit IG-Now",
      click: () => {
        isQuitting = true;
        app.exit(0);
      },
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
  if (openInstagramWindow()) {
    const targetUrl = `https://www.instagram.com${String(igPath || "/")}`;
    evalInInstagram(`window.location.href=${JSON.stringify(targetUrl)};`);
  }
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

function scheduleChromeFit(win, initFrame, defaultW, defaultH, minW, minH) {
  const wayland = isWaylandSession();
  const applyOnce = () => {
    if (!win || win.isDestroyed() || win.__ignowChromeFitted) return;
    win.__ignowChromeFitted = true;
    if (wayland) {
      const waFrame = backend.computeCenteredWorkAreaFrame(
        getWorkAreaForDisplay(win),
        defaultW,
        defaultH,
        minW,
        minH
      );
      if (waFrame.width !== initFrame.width || waFrame.height !== initFrame.height) {
        applyFrameToWindow(win, waFrame, minW, minH, true);
      }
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
      const fitted = backend.computeCenteredWorkAreaFrame(
        getWorkAreaForDisplay(win),
        defaultW,
        defaultH,
        minW,
        minH,
        effectiveOverhead.overheadW,
        effectiveOverhead.overheadH
      );
      if (
        fitted.width !== initFrame.width ||
        fitted.height !== initFrame.height ||
        fitted.x !== initFrame.x ||
        fitted.y !== initFrame.y
      ) {
        applyFrameToWindow(win, fitted, minW, minH, false);
      }
    }, 150);
    if (typeof timer.unref === "function") timer.unref();
  };
  win.__ignowApplyInitialFit = applyOnce;
  return applyOnce;
}

function createInstagramWindow(startMinimized = false) {
  if (instagramWin && !instagramWin.isDestroyed()) {
    if (!startMinimized) openInstagramWindow();
    return instagramWin;
  }

  const wayland = isWaylandSession();
  const frame = backend.computeCenteredWorkAreaFrame(
    screen.getPrimaryDisplay().workArea,
    DEFAULT_WIDTH,
    DEFAULT_HEIGHT,
    MIN_WIDTH,
    MIN_HEIGHT,
    wayland ? 0 : cachedChromeOverhead.overheadW,
    wayland ? 0 : cachedChromeOverhead.overheadH
  );

  if (!cachedSettings) cachedSettings = loadInitialSettingsSync();
  const winOptions = {
    title: "IG-Now",
    frame: !cachedSettings.borderlessTitlebar,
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
  instagramWin.webContents.setAudioMuted(Boolean(cachedSettings.muteAppAudio));

  const applyInitialFit = scheduleChromeFit(
    instagramWin,
    frame,
    DEFAULT_WIDTH,
    DEFAULT_HEIGHT,
    MIN_WIDTH,
    MIN_HEIGHT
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

  instagramWin.webContents.on("did-finish-load", () => {
    if (instagramWin && !instagramWin.isDestroyed()) {
      if (Math.abs(instagramZoomFactor - 1) > 0.001) {
        instagramWin.webContents.setZoomFactor(instagramZoomFactor);
      }
      if (instagramWin.isVisible() && !instagramWin.isMinimized()) {
        evalInInstagram("if (window.__ignowEnsureForegroundAudio) window.__ignowEnsureForegroundAudio();");
      }
    }
  });

  instagramWin.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
      instagramWin.hide();
    }
  });

  instagramWin.on("minimize", () => {
    evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
  });

  instagramWin.on("restore", () => {
    evalInInstagram(
      "if (window.__resumeIfNeeded) window.__resumeIfNeeded(); if (window.__ignowEnsureForegroundAudio) window.__ignowEnsureForegroundAudio();"
    );
  });

  instagramWin.on("focus", () => {
    if (instagramWin && !instagramWin.isDestroyed() && instagramWin.isVisible() && !instagramWin.isMinimized()) {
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
    instagramWin = null;
  });

  instagramWin.loadURL("https://www.instagram.com/");
  return instagramWin;
}

function openDownloaderWindow(args = {}) {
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
  }

  const wayland = isWaylandSession();
  if (downloaderWin && !downloaderWin.isDestroyed()) {
    const hiddenOrMin = !downloaderWin.isVisible() || downloaderWin.isMinimized();
    if (downloaderWin.isMinimized()) downloaderWin.restore();
    if (hiddenOrMin) {
      const fitted = backend.computeCenteredWorkAreaFrame(
        getWorkAreaForDisplay(instagramWin),
        DOWNLOADER_WIDTH,
        DOWNLOADER_HEIGHT,
        DOWNLOADER_MIN_WIDTH,
        DOWNLOADER_MIN_HEIGHT,
        wayland ? 0 : cachedChromeOverhead.overheadW,
        wayland ? 0 : cachedChromeOverhead.overheadH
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

  const frame = backend.computeCenteredWorkAreaFrame(
    getWorkAreaForDisplay(instagramWin),
    DOWNLOADER_WIDTH,
    DOWNLOADER_HEIGHT,
    DOWNLOADER_MIN_WIDTH,
    DOWNLOADER_MIN_HEIGHT,
    wayland ? 0 : cachedChromeOverhead.overheadW,
    wayland ? 0 : cachedChromeOverhead.overheadH
  );

  const dlOptions = {
    title: "IG-Now Downloader",
    width: frame.width,
    height: frame.height,
    minWidth: frame.minWidth,
    minHeight: frame.minHeight,
    backgroundColor: "#111318",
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
    DOWNLOADER_MIN_HEIGHT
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
    if (!isDownloaderOrigin(targetUrl)) event.preventDefault();
  });

  downloaderWin.on("closed", () => {
    if (revealTimer) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
    downloaderWin = null;
  });

  downloaderWin.loadFile(DOWNLOADER_HTML_PATH);
}

async function openDownloadsFolder() {
  const dir = await prepareDownloadFolder();
  const err = await shell.openPath(dir);
  if (err) throw new Error(err);
}

function probePostViaInstagramWindow(cleanInput, shortcode, hasFfmpeg) {
  return new Promise((resolve) => {
    if (!instagramWin || instagramWin.isDestroyed()) {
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
    const timer = setTimeout(() => {
      pendingProbes.delete(requestId);
      resolve(null);
    }, 15000);

    pendingProbes.set(requestId, async (rawPayload) => {
      clearTimeout(timer);
      if (!rawPayload) {
        resolve(null);
        return;
      }
      try {
        const fromJson = await backend.rpc("extract_post_from_json", {
          text: rawPayload,
          shortcode,
          hasFfmpeg,
        });
        if (fromJson) {
          resolve(fromJson);
          return;
        }
        const fromHtml = await backend.rpc("extract_post_from_html", {
          html: rawPayload,
          shortcode,
          hasFfmpeg,
        });
        resolve(fromHtml || null);
      } catch {
        resolve(null);
      }
    });

    const script = `if (window.__ignowTools && window.__ignowTools.probePostForDownloader) window.__ignowTools.probePostForDownloader(${JSON.stringify(
      requestId
    )}, ${JSON.stringify(cleanInput)});`;
    instagramWin.webContents.executeJavaScript(script, false).catch(() => {
      clearTimeout(timer);
      pendingProbes.delete(requestId);
      resolve(null);
    });
  });
}

async function saveMediaBytesCmd({ data, mediaType, subfolder, fileStem }) {
  const buf = backend.toMediaBuffer(data);
  if (!buf || buf.length === 0) {
    throw new Error("Instagram returned an empty media response.");
  }
  const kind = String(mediaType || "");
  const kindLower = kind.toLowerCase();
  const targetPath = await mediaTargetPath(kind, subfolder, fileStem);
  const tmp = backend.uniqueTempPath("bytes", "tmp");
  try {
    await fsp.writeFile(tmp, buf);
    const detected = await backend.rpc("classify_media_file", { path: tmp });
    if (kindLower === "video") {
      if (detected?.kind !== "video") {
        throw new Error(
          detected?.kind === "image"
            ? `Instagram returned a ${String(detected.ext || "image").toUpperCase()} image instead of a video stream.`
            : "The downloaded video was only a media fragment, not a complete MP4."
        );
      }
      await backend.replaceFileAtomically(tmp, targetPath);
      return targetPath;
    }
    if (kindLower === "image") {
      if (detected?.kind !== "image") {
        throw new Error(
          detected?.kind === "video"
            ? "Instagram returned a video stream instead of an image."
            : "Instagram returned a non-image response (expired link or login page)."
        );
      }
      const res = await backend.rpc("normalize_image", { inputPath: tmp, targetPath });
      return res.path;
    }
    await backend.replaceFileAtomically(tmp, targetPath);
    return targetPath;
  } finally {
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

async function saveCaptionFileCmd({ post, customCaption, subfolder, fileStem }) {
  const finalPost = { ...(post || {}) };
  if (typeof customCaption === "string") finalPost.caption = customCaption;
  const stem =
    fileStem ||
    (await backend.rpc("build_filename_stem", {
      username: finalPost.username || "",
      takenAt: finalPost.takenAt || "",
      shortcode: finalPost.shortcode || "",
    }));
  const doc = await backend.rpc("format_caption", { post: finalPost });
  return saveMediaBytesCmd({
    data: Buffer.from(doc, "utf8"),
    mediaType: "text",
    subfolder: subfolder || null,
    fileStem: stem,
  });
}

function collectItemFallbackCandidates(item, primaryUrl) {
  return (item?.formats || [])
    .filter((f) => f.videoUrl !== primaryUrl)
    .map((f) => [f.videoUrl, f.audioUrl || null]);
}

async function inspectInstagramPostCmd({ url, seedPayloadJson }) {
  const cleanInput = String(url || "").trim();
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
  const httpPromise = backend
    .rpc("inspect_post", {
      url: cleanInput,
      seedPayloadJson: seedPayloadJson || null,
      cookieHeader,
      csrfToken,
    })
    .then((post) => ({ ok: true, post }), (err) => ({ ok: false, err }));
  const probePromise = probePostViaInstagramWindow(cleanInput, shortcode, hasFfmpeg);
  const httpRes = await httpPromise;
  if (httpRes.ok && httpRes.post) {
    let best = seedPost
      ? await backend.rpc("pick_richer_post", { httpPost: httpRes.post, seedPost })
      : httpRes.post;
    if (!best.username && (best.items?.length || 0) <= 1) {
      const probed = await probePromise;
      if (probed) best = await backend.rpc("pick_richer_post", { httpPost: best, seedPost: probed });
    }
    return best;
  }
  const probed = await probePromise;
  if (probed) {
    return seedPost
      ? await backend.rpc("pick_richer_post", { httpPost: probed, seedPost })
      : probed;
  }
  if (seedPost) return seedPost;
  throw httpRes.err || new Error("Instagram did not return playable media.");
}

async function downloadPostSelectionCmd({ post, itemIndex, formatId, mode, customCaption }) {
  const finalPost = { ...(post || {}) };
  if (typeof customCaption === "string") finalPost.caption = customCaption;
  const modeLower = String(mode || "").toLowerCase();

  if (modeLower === "caption") {
    const captionPath = await saveCaptionFileCmd({ post: finalPost });
    return {
      savedPaths: [],
      captionPath,
      metadataPath: null,
      subfolder: null,
      warning: null,
    };
  }

  const items = Array.isArray(finalPost.items) ? finalPost.items : [];
  if (!items.length) {
    throw new Error("No downloadable video or image items found for this post.");
  }

  const referer = backend.isSafeHttpUrl(finalPost.postUrl)
    ? finalPost.postUrl
    : "https://www.instagram.com/";
  const ua = backend.DEFAULT_UA;
  const { cookieHeader } = await getInstagramAuthHeaders();
  const idx = Number.isInteger(itemIndex) ? itemIndex : 0;

  if (modeLower === "audio") {
    const item = items[idx] || items[0];
    if (!item || String(item.kind).toLowerCase() !== "video") {
      throw new Error("Audio Only (.m4a) is only available for video or Reel items.");
    }
    const chosen = (formatId && item.formats.find((f) => f.id === formatId)) || item.formats[0];
    if (!chosen) throw new Error("No downloadable audio source found for this video.");
    const audioCandidate = chosen.audioUrl || item.formats.find((f) => f.audioUrl)?.audioUrl || null;
    const stem = await backend.rpc("single_selection_file_stem", {
      username: finalPost.username || "",
      takenAt: finalPost.takenAt || "",
      shortcode: finalPost.shortcode || "",
      itemIndex: item.index,
      itemCount: items.length,
    });
    const targetPath = await mediaTargetPath("audio", null, stem);
    await backend.rpc("download_audio", {
      videoUrl: chosen.videoUrl,
      audioUrl: audioCandidate,
      referer,
      userAgent: ua,
      cookieHeader,
      targetPath,
    });
    return {
      savedPaths: [targetPath],
      captionPath: null,
      metadataPath: null,
      subfolder: null,
      warning: null,
    };
  }

  if (modeLower === "single") {
    const item = items[idx] || items[0];
    const chosen = (formatId && item?.formats?.find((f) => f.id === formatId)) || item?.formats?.[0];
    if (!chosen) throw new Error("No downloadable format available for this item.");
    const stem = await backend.rpc("single_selection_file_stem", {
      username: finalPost.username || "",
      takenAt: finalPost.takenAt || "",
      shortcode: finalPost.shortcode || "",
      itemIndex: item.index,
      itemCount: items.length,
    });
    const targetPath = await mediaTargetPath(item.kind, null, stem);
    const fallbackAudio =
      item.formats.map((f) => f.audioUrl).find((a) => a && a !== chosen.audioUrl) || null;
    const result = await backend.rpc("download_media", {
      url: chosen.videoUrl,
      fallbackCandidates: collectItemFallbackCandidates(item, chosen.videoUrl),
      mediaType: item.kind,
      audioUrl: chosen.audioUrl || null,
      fallbackAudioUrl: fallbackAudio,
      referer,
      userAgent: ua,
      cookieHeader,
      targetPath,
    });
    return {
      savedPaths: [result.path],
      captionPath: null,
      metadataPath: null,
      subfolder: null,
      warning: result.warning || null,
    };
  }

  const postStem = await backend.rpc("build_filename_stem", {
    username: finalPost.username || "",
    takenAt: finalPost.takenAt || "",
    shortcode: finalPost.shortcode || "",
  });
  const subfolder = postStem;
  const total = items.length;
  let completed = 0;
  const emitProgress = () => {
    if (downloaderWin && !downloaderWin.isDestroyed()) {
      downloaderWin.webContents.send("ignow:downloader-progress", { completed, total });
    }
  };

  const tasks = items.map((item, i) => {
    const chosen =
      i === idx && formatId
        ? item.formats.find((f) => f.id === formatId) || item.formats[0]
        : item.formats[0];
    if (!chosen) return null;
    return async () => {
      const stem = await backend.rpc("carousel_slide_stem", {
        base: postStem,
        itemIndex: i,
        itemCount: total,
      });
      const targetPath = await mediaTargetPath(item.kind, subfolder, stem);
      const fallbackAudio =
        item.formats.map((f) => f.audioUrl).find((a) => a && a !== chosen.audioUrl) || null;
      try {
        const result = await backend.rpc("download_media", {
          url: chosen.videoUrl,
          fallbackCandidates: collectItemFallbackCandidates(item, chosen.videoUrl),
          mediaType: item.kind,
          audioUrl: chosen.audioUrl || null,
          fallbackAudioUrl: fallbackAudio,
          referer,
          userAgent: ua,
          cookieHeader,
          targetPath,
        });
        return { idx: i, targetPath: result.path, ok: true, warn: result.warning || null };
      } catch (err) {
        return { idx: i, targetPath, ok: false, error: err.message || String(err) };
      } finally {
        completed += 1;
        emitProgress();
      }
    };
  }).filter(Boolean);

  const results = new Array(tasks.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(6, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const myIdx = cursor++;
      results[myIdx] = await tasks[myIdx]();
    }
  });
  await Promise.all(workers);

  results.sort((a, b) => a.idx - b.idx);
  const savedPaths = [];
  let firstWarning = null;
  const failedSlides = [];
  for (const res of results) {
    if (res.ok) {
      savedPaths.push(res.targetPath);
      if (!firstWarning && res.warn) firstWarning = res.warn;
    } else {
      failedSlides.push(res.idx + 1);
      if (!firstWarning) firstWarning = res.error;
    }
  }
  if (failedSlides.length) {
    const slideList = failedSlides.join(", ");
    firstWarning = firstWarning
      ? `Slides [${slideList}] failed (${firstWarning}).`
      : `Slides [${slideList}] could not be downloaded.`;
  }

  let captionPath = null;
  try {
    captionPath = await saveCaptionFileCmd({
      post: finalPost,
      subfolder,
      fileStem: "caption",
    });
  } catch {
    captionPath = null;
  }

  let metadataPath = null;
  try {
    const metaJson = await backend.rpc("build_metadata_json", { post: finalPost });
    metadataPath = await saveMediaBytesCmd({
      data: Buffer.from(metaJson, "utf8"),
      mediaType: "json",
      subfolder,
      fileStem: "metadata",
    });
  } catch {
    metadataPath = null;
  }

  if (!savedPaths.length && !captionPath) {
    throw new Error(firstWarning || "Post download failed.");
  }

  return {
    savedPaths,
    captionPath,
    metadataPath,
    subfolder,
    warning: firstWarning,
  };
}

async function handleIpcCommand(event, command, args = {}) {
  const frameUrl = event.senderFrame?.url || "";
  const fromIg = instagramWin && !instagramWin.isDestroyed() && event.sender === instagramWin.webContents;
  const fromDl = downloaderWin && !downloaderWin.isDestroyed() && event.sender === downloaderWin.webContents;

  const allowed =
    (fromIg && isInstagramOrigin(frameUrl) && REMOTE_COMMANDS.has(command)) ||
    (fromDl && isDownloaderOrigin(frameUrl) && DOWNLOADER_COMMANDS.has(command));
  if (!allowed) {
    throw new Error(`Unauthorized IPC command "${command}" from origin "${frameUrl}".`);
  }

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
      if (unreadTracker.update(count, suppress, Date.now())) {
        try {
          showNotification("You have new Instagram messages. Open IG-Now to read them.");
        } catch (err) {
          throw new Error(err.message);
        }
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
      const result = await backend.rpc("download_media", {
        url,
        mediaType,
        audioUrl: args.audioUrl || null,
        fallbackAudioUrl: null,
        fallbackCandidates: [],
        referer,
        userAgent: ua,
        cookieHeader,
        targetPath,
      });
      return result.path;
    }
    case "save_media_bytes":
      return saveMediaBytesCmd(args);
    case "open_downloader_window":
      openDownloaderWindow(args);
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
      const prev = cachedSettings || loadInitialSettingsSync();
      const next = backend.sanitizeSettings(
        await backend.rpc("update_settings", {
          configDir: app.getPath("userData"),
          patch: args.patch || {},
        })
      );
      cachedSettings = next;
      if (prev.muteAppAudio !== next.muteAppAudio && instagramWin && !instagramWin.isDestroyed()) {
        instagramWin.webContents.setAudioMuted(next.muteAppAudio);
      }
      const requiresRestart = prev.borderlessTitlebar !== next.borderlessTitlebar;
      const uiChanged =
        JSON.stringify({ ...prev, lastUpdateCheckAt: 0 }) !==
        JSON.stringify({ ...next, lastUpdateCheckAt: 0 });
      if (uiChanged) {
        evalInInstagram(
          `window.__IG_SETTINGS__=${JSON.stringify(next)};if(window.__ignowApplySettings)window.__ignowApplySettings(window.__IG_SETTINGS__);`
        );
      }
      return { settings: next, requiresRestart };
    }
    case "window_control": {
      const win = fromIg ? instagramWin : downloaderWin;
      if (!win || win.isDestroyed()) return null;
      const act = String(args.action || "").trim().toLowerCase();
      if (act === "minimize") {
        win.minimize();
        return { maximized: win.isMaximized() };
      } else if (act === "toggle_maximize" || act === "maximize") {
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
        return { maximized: win.isMaximized() };
      } else if (act === "is_maximized") {
        return { maximized: win.isMaximized() };
      } else if (act === "close") {
        if (fromIg) {
          evalInInstagram("if (window.__onWindowHidden) window.__onWindowHidden();");
          win.hide();
        } else {
          win.close();
        }
      }
      return { maximized: win.isMaximized() };
    }
    case "check_for_updates":
      return backend.rpc("check_for_updates", { currentVersion: APP_VERSION }, 30000);
    case "download_update": {
      const updatesDir = path.join(getDownloadsBaseDir(), "Updates");
      const downloaded = await backend.rpc(
        "download_update",
        {
          assetUrl: String(args.assetUrl || ""),
          assetName: String(args.assetName || ""),
          expectedSha256: args.expectedSha256 || null,
          checksumsUrl: args.checksumsUrl || null,
          updatesDir,
        },
        320000
      );
      if (downloaded?.path) {
        await shell.openPath(downloaded.path).catch(() => {});
      }
      return downloaded;
    }
    case "restart_app":
      isQuitting = true;
      app.relaunch();
      app.exit(0);
      return null;
    case "get_audio_status": {
      const muted = Boolean(
        instagramWin && !instagramWin.isDestroyed() && instagramWin.webContents.isAudioMuted()
      );
      const userMuted = Boolean(cachedSettings?.muteAppAudio);
      return {
        supported: true,
        muted: muted || userMuted,
        userMuted,
        hiddenMuted: false,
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
    const fromIg = instagramWin && !instagramWin.isDestroyed() && event.sender === instagramWin.webContents;
    if (fromIg && isInstagramOrigin(frameUrl)) {
      if (!cachedSettings) cachedSettings = loadInitialSettingsSync();
      event.returnValue = {
        ...getInitScripts(),
        settings: cachedSettings,
        disableBackdropBlur: backend.shouldDisableGpuCompositing(process.platform, process.argv),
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
    if (!argv.includes("--minimized")) openInstagramWindow();
  });

  app.on("before-quit", () => {
    isQuitting = true;
    backend.shutdown();
  });

  app.on("window-all-closed", () => {
    if (isQuitting) app.quit();
  });

  app.whenReady().then(() => {
    instagramZoomFactor = loadSavedZoomFactor();
    warmStartupAssets();
    preconnectInstagramSession();
    registerIpcHandlers();
    setupTray();
    const startMinimized = process.argv.includes("--minimized");
    createInstagramWindow(startMinimized);
  });
}
