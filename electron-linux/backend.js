"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

const DEFAULT_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function isSafeHttpUrl(raw) {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) return false;
  if (/[\r\n\0]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function isAllowedInstagramNavUrl(raw) {
  if (!isSafeHttpUrl(raw)) return false;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === "instagram.com" ||
      host.endsWith(".instagram.com") ||
      host === "facebook.com" ||
      host.endsWith(".facebook.com") ||
      host === "meta.com" ||
      host.endsWith(".meta.com")
    );
  } catch {
    return false;
  }
}

function toMediaBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (Array.isArray(data)) return Buffer.from(data);
  return null;
}

function sanitizeHeaderValue(raw) {
  return String(raw ?? "").replace(/[\r\n\0]/g, "");
}

function cookieHeaderAndCsrfFromPairs(pairs) {
  const seen = new Set();
  const cookies = [];
  let csrfToken = null;
  for (const [rawKey, rawVal] of pairs || []) {
    const key = sanitizeHeaderValue(rawKey).trim();
    const val = sanitizeHeaderValue(rawVal).trim();
    if (!key || !val || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    cookies.push(`${key}=${val}`);
    if (key.toLowerCase() === "csrftoken") csrfToken = val;
  }
  return { cookieHeader: cookies.length ? cookies.join("; ") : null, csrfToken };
}

function resolveAssetDirs(baseDir = __dirname, resourcesPath = process.resourcesPath) {
  const hasPackagedDir = (subdir) =>
    typeof resourcesPath === "string" &&
    resourcesPath.length > 0 &&
    fs.existsSync(path.join(resourcesPath, subdir));
  return {
    frontendDir: hasPackagedDir("frontend")
      ? path.join(resourcesPath, "frontend")
      : path.resolve(baseDir, "..", "frontend"),
    iconsDir: hasPackagedDir("icons")
      ? path.join(resourcesPath, "icons")
      : path.resolve(baseDir, "..", "src-tauri", "icons"),
  };
}

function resolveBackendBinaryPath(baseDir = __dirname, resourcesPath = process.resourcesPath) {
  const binName = process.platform === "win32" ? "ig-now-backend.exe" : "ig-now-backend";
  const candidates = [];
  if (process.env.IGNOW_BACKEND_BIN) candidates.push(process.env.IGNOW_BACKEND_BIN);
  if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
    candidates.push(path.join(resourcesPath, "bin", binName));
  }
  candidates.push(path.join(baseDir, "bin", binName));
  if (process.env.CARGO_TARGET_DIR) {
    candidates.push(path.join(process.env.CARGO_TARGET_DIR, "release", binName));
    candidates.push(path.join(process.env.CARGO_TARGET_DIR, "debug", binName));
  }
  candidates.push(path.resolve(baseDir, "..", "src-tauri", "target", "release", binName));
  candidates.push(path.resolve(baseDir, "..", "src-tauri", "target", "debug", binName));
  return candidates.find((p) => p && fs.existsSync(p)) || candidates[0];
}

class RustBackendClient {
  constructor(binaryPath = null, options = {}) {
    this.binaryPath = binaryPath;
    this.timeoutMs = options.timeoutMs || 60000;
    this.maxRestarts = options.maxRestarts ?? 5;
    this.restarts = 0;
    this.child = null;
    this.rl = null;
    this.seq = 1;
    this.pending = new Map();
    this.shuttingDown = false;
  }

  _ensureProcess() {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }
    const bin = this.binaryPath || resolveBackendBinaryPath();
    if (!bin || !fs.existsSync(bin)) {
      throw new Error(`Rust backend helper binary not found at "${bin}". Run "npm run build:backend".`);
    }
    this.shuttingDown = false;
    const child = spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    this.rl = readline.createInterface({ input: child.stdout });
    this.rl.on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.value);
      else entry.reject(new Error(msg.error || "Rust backend RPC error."));
    });
    const failAll = (err) => {
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      this.pending.clear();
      if (this.rl) {
        try { this.rl.close(); } catch { /* ignore */ }
        this.rl = null;
      }
      if (this.child === child) this.child = null;
      if (!this.shuttingDown && this.restarts < this.maxRestarts) {
        this.restarts += 1;
      }
    };
    child.on("error", (err) => failAll(err));
    child.on("exit", (code, signal) => {
      failAll(new Error(`Rust backend exited unexpectedly (code=${code}, signal=${signal}).`));
    });
    child.stdin.on("error", () => {});
    return child;
  }

  call(op, params = {}, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = this._ensureProcess();
      } catch (err) {
        reject(err);
        return;
      }
      const id = this.seq++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Rust backend RPC timeout for "${op}" after ${timeoutMs}ms.`));
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, op, params })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  shutdown() {
    this.shuttingDown = true;
    const child = this.child;
    this.child = null;
    if (this.rl) {
      try { this.rl.close(); } catch { /* ignore */ }
      this.rl = null;
    }
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Rust backend shutting down."));
    }
    this.pending.clear();
    if (child && !child.killed) {
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
    }
  }
}

const defaultClient = new RustBackendClient();

function rpc(op, params = {}, timeoutMs) {
  return defaultClient.call(op, params, timeoutMs);
}

function shutdown() {
  defaultClient.shutdown();
}

function uniqueTempPath(tag = "tmp", ext = "bin") {
  return path.join(os.tmpdir(), `ignow-${tag}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.${ext}`);
}

async function replaceFileAtomically(tempPath, targetPath) {
  try {
    await fsp.rename(tempPath, targetPath);
    return;
  } catch {
    await fsp.copyFile(tempPath, targetPath);
    await fsp.rm(tempPath, { force: true }).catch(() => {});
  }
}

class UnreadTracker {
  constructor() {
    this.count = null;
    this.lastAlertMs = null;
  }

  update(count, suppress, nowMs = Date.now()) {
    const clamped = Math.max(0, Math.min(9999, Math.trunc(Number(count) || 0)));
    const prev = this.count;
    this.count = clamped;
    const increased = prev !== null && clamped > prev;
    if (!increased || suppress) return false;
    if (this.lastAlertMs !== null && nowMs - this.lastAlertMs < 5000) return false;
    this.lastAlertMs = nowMs;
    return true;
  }
}

function getAutostartDesktopPath(env = process.env) {
  const configHome = env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(configHome, "autostart", "IG-Now.desktop");
}

function isAutostartEnabled(env = process.env) {
  return fs.existsSync(getAutostartDesktopPath(env));
}

function buildAutostartDesktopEntry(execCommand) {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    "Name=IG-Now",
    "Comment=IG-Now Desktop Client for Instagram",
    `Exec=${execCommand}`,
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

function setAutostartEnabled(enabled, execCommand, env = process.env) {
  const desktopPath = getAutostartDesktopPath(env);
  if (enabled) {
    fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
    fs.writeFileSync(desktopPath, buildAutostartDesktopEntry(execCommand), "utf8");
    return true;
  }
  if (fs.existsSync(desktopPath)) fs.unlinkSync(desktopPath);
  return false;
}

function computeCenteredWorkAreaFrame(workArea, defaultW, defaultH, minW, minH, overheadW = 0, overheadH = 0) {
  const waX = Number(workArea?.x) || 0;
  const waY = Number(workArea?.y) || 0;
  const waW = Math.max(0, Number(workArea?.width) || defaultW);
  const waH = Math.max(0, Number(workArea?.height) || defaultH);
  const ohW = Math.max(0, Number(overheadW) || 0);
  const ohH = Math.max(0, Number(overheadH) || 0);
  const maxInnerW = Math.max(1, waW - ohW);
  const maxInnerH = Math.max(1, waH - ohH);
  const effectiveMinW = Math.min(minW, maxInnerW);
  const effectiveMinH = Math.min(minH, maxInnerH);
  const width = Math.max(effectiveMinW, Math.min(defaultW, maxInnerW));
  const height = Math.max(effectiveMinH, Math.min(defaultH, maxInnerH));
  const x = waX + Math.floor(Math.max(0, waW - (width + ohW)) / 2);
  const y = waY + Math.floor(Math.max(0, waH - (height + ohH)) / 2);
  return { width, height, x, y, minWidth: effectiveMinW, minHeight: effectiveMinH };
}

function estimateChromeOverhead(outerBounds, contentBounds, requestedPos) {
  let overheadW = Math.max(0, (outerBounds?.width || 0) - (contentBounds?.width || 0));
  let overheadH = Math.max(0, (outerBounds?.height || 0) - (contentBounds?.height || 0));
  if (overheadW === 0 && overheadH === 0 && requestedPos && contentBounds) {
    const dx = (contentBounds.x ?? 0) - (requestedPos.x ?? 0);
    const dy = (contentBounds.y ?? 0) - (requestedPos.y ?? 0);
    if (dx >= 0 && dx <= 40 && dy >= 0 && dy <= 80 && (dx > 0 || dy > 0)) {
      overheadW = dx * 2;
      overheadH = dy + dx;
    }
  }
  return { overheadW, overheadH };
}

function buildAboutJs(version, logoB64, options = {}) {
  const safeVer = String(version || "2.5.5").replace(/[^\w.-]/g, "");
  const safeB64 = String(logoB64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
  const disableBackdropBlur =
    typeof options.disableBackdropBlur === "boolean"
      ? options.disableBackdropBlur
      : isWslEnvironment();
  const overlayBgCss = disableBackdropBlur
    ? "background:rgba(6,7,10,0.90);"
    : "background:rgba(6,7,10,0.80);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);";
  return `(function(){
  var ID='__ignow_about',STYLE_ID='__ignow_about_style';
  var old=document.getElementById(ID);
  if(old){if(typeof old.__ignowClose==='function')old.__ignowClose();else old.remove();return;}
  var prevStyle=document.getElementById(STYLE_ID);if(prevStyle)prevStyle.remove();
  var styleEl=document.createElement('style');styleEl.id=STYLE_ID;
  styleEl.textContent='#'+ID+'{position:fixed;inset:0;${overlayBgCss}display:flex;align-items:center;justify-content:center;padding:20px;z-index:2147483647;font-family:"Segoe UI Variable Text","Segoe UI",-apple-system,BlinkMacSystemFont,Roboto,sans-serif;opacity:0;transition:opacity 160ms ease;}#'+ID+'[data-open="1"]{opacity:1;}#'+ID+' *{box-sizing:border-box;}#'+ID+'_card{width:520px;max-width:100%;max-height:88vh;overflow-y:auto;background:#101217;border:1px solid rgba(255,255,255,0.12);border-radius:14px;box-shadow:0 24px 64px rgba(0,0,0,0.78);color:#f4f5f7;text-align:left;}#'+ID+' .ignow-ab-btn{height:34px;padding:0 14px;background:#191c23;color:#e5e7eb;font:500 12px/1 inherit;border:1px solid rgba(255,255,255,0.15);border-radius:8px;cursor:pointer;}#'+ID+' .ignow-ab-btn--primary{background:#f4f5f7;color:#0b0c0f;border-color:#f4f5f7;font-weight:600;}';
  (document.head||document.documentElement).appendChild(styleEl);
  function close(){document.removeEventListener('keydown',esc,true);var o=document.getElementById(ID);if(o)o.remove();var s=document.getElementById(STYLE_ID);if(s)s.remove();}
  function esc(e){if(e.key==='Escape'){e.preventDefault();close();}}
  document.addEventListener('keydown',esc,true);
  var o=document.createElement('div');o.id=ID;o.setAttribute('role','dialog');o.setAttribute('aria-modal','true');o.__ignowClose=close;o.onclick=function(e){if(e.target===o)close();};
  var c=document.createElement('div');c.id=ID+'_card';c.style.cssText='padding:22px;display:flex;flex-direction:column;gap:14px;';
  var h=document.createElement('div');h.style.cssText='display:flex;align-items:center;gap:12px;';
  var img=document.createElement('img');img.style.cssText='width:42px;height:42px;border-radius:10px;';if('${safeB64}')img.src='data:image/png;base64,${safeB64}';img.alt='IG-Now';
  var t=document.createElement('div');t.innerHTML='<strong style="font-size:17px">IG-Now v${safeVer}</strong><div style="font-size:12px;color:#a4aab6">Desktop Client · Rust Backend + Electron (Linux)</div>';
  h.appendChild(img);h.appendChild(t);c.appendChild(h);
  var p=document.createElement('p');p.style.cssText='margin:0;font-size:12.5px;color:#c4cad6;line-height:1.5;';p.textContent='Powered by the shared IG-Now Rust media, detection, and downloader engine.';c.appendChild(p);
  var f=document.createElement('div');f.style.cssText='display:flex;justify-content:flex-end;gap:8px;';
  var b=document.createElement('button');b.type='button';b.className='ignow-ab-btn ignow-ab-btn--primary';b.textContent='Close';b.onclick=close;f.appendChild(b);c.appendChild(f);
  o.appendChild(c);document.body.appendChild(o);requestAnimationFrame(function(){o.setAttribute('data-open','1');b.focus();});
})();`;
}

function buildAutostartExecCommand(isPackaged = false, execPath = process.execPath, appDir = __dirname, env = process.env) {
  if (isPackaged) {
    const appImagePath = typeof env?.APPIMAGE === "string" ? env.APPIMAGE.trim() : "";
    return `"${appImagePath || execPath}" --minimized`;
  }
  return `"${execPath}" "${appDir}" --minimized`;
}

function resolveDownloadsBaseDir(electronDownloadsPath, homeDir = os.homedir()) {
  const home = path.resolve(homeDir || os.homedir());
  const raw = typeof electronDownloadsPath === "string" ? electronDownloadsPath.trim() : "";
  const base = !raw || path.resolve(raw) === home ? path.join(home, "Downloads") : raw;
  return path.join(base, "IG-Now");
}

function isWslEnvironment(env = process.env, osRelease = null) {
  if (env && (env.WSL_DISTRO_NAME || env.WSL_INTEROP || env.WSL2_GUI_APPS_ENABLED)) return true;
  if (typeof osRelease === "string") return /microsoft|wsl/i.test(osRelease);
  try {
    return /microsoft|wsl/i.test(fs.readFileSync("/proc/sys/kernel/osrelease", "utf8"));
  } catch {
    return false;
  }
}

function shouldDisableGpuCompositing(platform = process.platform, argv = process.argv, env = process.env, osRelease = null) {
  if (platform !== "linux" || !isWslEnvironment(env, osRelease)) return false;
  return !(Array.isArray(argv) && argv.includes("--disable-gpu-compositing"));
}

function hasCliSwitch(argv, name) {
  if (!Array.isArray(argv)) return false;
  const prefix = `--${name}=`;
  return argv.some((a) => a === `--${name}` || (typeof a === "string" && a.startsWith(prefix)));
}

function getCliSwitchValue(argv, name) {
  if (!Array.isArray(argv)) return null;
  const prefix = `--${name}=`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== "string") continue;
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
    if (arg === `--${name}` && typeof argv[i + 1] === "string") return argv[i + 1];
  }
  return null;
}

function hasSuidChromeSandbox(execPath) {
  if (!execPath || typeof execPath !== "string") return false;
  try {
    const st = fs.statSync(path.join(path.dirname(execPath), "chrome-sandbox"));
    return st.uid === 0 && (st.mode & 0o4000) !== 0;
  } catch {
    return false;
  }
}

function shouldDisableChromiumSandbox(platform = process.platform, argv = process.argv, env = process.env, osRelease = null, execPath = process.execPath) {
  if (platform !== "linux" || hasCliSwitch(argv, "no-sandbox")) return false;
  if (isWslEnvironment(env, osRelease) || Boolean(env?.APPIMAGE)) return true;
  return !hasSuidChromeSandbox(execPath);
}

function isWaylandOzoneSession(platform = process.platform, argv = process.argv, env = process.env, osRelease = null) {
  if (platform !== "linux") return false;
  const explicit = getCliSwitchValue(argv, "ozone-platform");
  if (explicit) return explicit.toLowerCase() === "wayland";
  if (isWslEnvironment(env, osRelease)) return false;
  return Boolean(env?.WAYLAND_DISPLAY) || String(env?.XDG_SESSION_TYPE || "").toLowerCase() === "wayland";
}

function getLinuxStartupSwitches(platform = process.platform, argv = process.argv, env = process.env, osRelease = null, execPath = process.execPath) {
  if (platform !== "linux") return [];
  const switches = [];
  if (shouldDisableChromiumSandbox(platform, argv, env, osRelease, execPath)) {
    switches.push(["no-sandbox"]);
  }
  if (isWslEnvironment(env, osRelease)) {
    if (shouldDisableGpuCompositing(platform, argv, env, osRelease)) {
      switches.push(["disable-gpu-compositing"]);
    }
    return switches;
  }
  if (!hasCliSwitch(argv, "ozone-platform") && !hasCliSwitch(argv, "ozone-platform-hint")) {
    switches.push(["ozone-platform-hint", "auto"]);
  }
  if (!hasCliSwitch(argv, "disable-gpu") && !hasCliSwitch(argv, "disable-gpu-compositing") && !hasCliSwitch(argv, "enable-features")) {
    switches.push(["enable-features", "VaapiVideoDecodeLinuxGL,VaapiVideoDecoder"]);
  }
  return switches;
}

const DEFAULT_SETTINGS = {
  borderlessTitlebar: false,
  showImageDownloadButton: true,
  showSidebarFollowingButton: true,
  muteReelsByDefault: false,
  muteAppAudio: false,
  appearance: "match",
  autoCheckUpdates: true,
  lastUpdateCheckAt: 0,
};

function sanitizeSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const appRaw = typeof src.appearance === "string" ? src.appearance.trim().toLowerCase() : "";
  const appearance = appRaw === "graphite" || appRaw === "amoled" ? appRaw : "match";
  const ts = Number(src.lastUpdateCheckAt);
  return {
    borderlessTitlebar: typeof src.borderlessTitlebar === "boolean" ? src.borderlessTitlebar : DEFAULT_SETTINGS.borderlessTitlebar,
    showImageDownloadButton: typeof src.showImageDownloadButton === "boolean" ? src.showImageDownloadButton : DEFAULT_SETTINGS.showImageDownloadButton,
    showSidebarFollowingButton: typeof src.showSidebarFollowingButton === "boolean" ? src.showSidebarFollowingButton : DEFAULT_SETTINGS.showSidebarFollowingButton,
    muteReelsByDefault: typeof src.muteReelsByDefault === "boolean" ? src.muteReelsByDefault : DEFAULT_SETTINGS.muteReelsByDefault,
    muteAppAudio: typeof src.muteAppAudio === "boolean" ? src.muteAppAudio : DEFAULT_SETTINGS.muteAppAudio,
    appearance,
    autoCheckUpdates: typeof src.autoCheckUpdates === "boolean" ? src.autoCheckUpdates : DEFAULT_SETTINGS.autoCheckUpdates,
    lastUpdateCheckAt: Number.isFinite(ts) && ts >= 0 ? Math.floor(ts) : 0,
  };
}

module.exports = {
  DEFAULT_UA,
  DEFAULT_SETTINGS,
  sanitizeSettings,
  RustBackendClient,
  rpc,
  shutdown,
  resolveBackendBinaryPath,
  isSafeHttpUrl,
  isAllowedInstagramNavUrl,
  toMediaBuffer,
  sanitizeHeaderValue,
  cookieHeaderAndCsrfFromPairs,
  uniqueTempPath,
  replaceFileAtomically,
  UnreadTracker,
  getAutostartDesktopPath,
  isAutostartEnabled,
  buildAutostartDesktopEntry,
  setAutostartEnabled,
  computeCenteredWorkAreaFrame,
  estimateChromeOverhead,
  buildAboutJs,
  resolveAssetDirs,
  buildAutostartExecCommand,
  resolveDownloadsBaseDir,
  isWslEnvironment,
  shouldDisableGpuCompositing,
  shouldDisableChromiumSandbox,
  isWaylandOzoneSession,
  getLinuxStartupSwitches,
};
