"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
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

function isAllowedInstagramIpcOrigin(raw) {
  if (typeof raw !== "string") return false;
  if (/[\x00-\x1f\x7f]/.test(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes("\\")) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password || parsed.port !== "") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "instagram.com" || host === "www.instagram.com";
  } catch {
    return false;
  }
}

function isDownloaderFileOrigin(rawUrl, expectedFileUrl) {
  if (typeof rawUrl !== "string" || typeof expectedFileUrl !== "string") return false;
  if (/[\x00-\x1f\x7f]/.test(rawUrl) || /[\x00-\x1f\x7f]/.test(expectedFileUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    const expected = new URL(expectedFileUrl);
    if (parsed.protocol !== "file:" || expected.protocol !== "file:") return false;
    if (parsed.hostname !== "" || expected.hostname !== "") return false;
    const norm = (p) => path.posix.normalize(decodeURIComponent(p));
    return norm(parsed.pathname) === norm(expected.pathname);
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
  const priorityCandidates = [];
  if (process.env.IGNOW_BACKEND_BIN) priorityCandidates.push(process.env.IGNOW_BACKEND_BIN);
  if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
    priorityCandidates.push(path.join(resourcesPath, "bin", binName));
  }
  const priorityHit = priorityCandidates.find((p) => p && fs.existsSync(p));
  if (priorityHit) return priorityHit;

  const devCandidates = [path.join(baseDir, "bin", binName)];
  if (process.env.CARGO_TARGET_DIR) {
    devCandidates.push(path.join(process.env.CARGO_TARGET_DIR, "release", "examples", binName));
    devCandidates.push(path.join(process.env.CARGO_TARGET_DIR, "debug", "examples", binName));
    devCandidates.push(path.join(process.env.CARGO_TARGET_DIR, "release", binName));
    devCandidates.push(path.join(process.env.CARGO_TARGET_DIR, "debug", binName));
  }
  devCandidates.push(path.resolve(baseDir, "..", "src-tauri", "target", "release", "examples", binName));
  devCandidates.push(path.resolve(baseDir, "..", "src-tauri", "target", "debug", "examples", binName));
  devCandidates.push(path.resolve(baseDir, "..", "src-tauri", "target", "release", binName));
  devCandidates.push(path.resolve(baseDir, "..", "src-tauri", "target", "debug", binName));

  let bestPath = null;
  let bestMtime = -1;
  for (const p of devCandidates) {
    if (!p) continue;
    try {
      const mtime = fs.statSync(p).mtimeMs;
      if (mtime > bestMtime) {
        bestMtime = mtime;
        bestPath = p;
      }
    } catch {
      // Candidate does not exist.
    }
  }
  return bestPath || priorityCandidates[0] || devCandidates[0];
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
    if (this.restarts >= this.maxRestarts) {
      throw new Error(`Rust backend exceeded maximum restart attempts (${this.maxRestarts}).`);
    }
    const bin = this.binaryPath || resolveBackendBinaryPath();
    if (!bin || !fs.existsSync(bin)) {
      throw new Error(`Rust backend helper binary not found at "${bin}". Run "npm run build:backend".`);
    }
    this.shuttingDown = false;
    const child = spawn(bin, [], {
      stdio: ["pipe", "pipe", "ignore"],
      detached: process.platform !== "win32",
    });
    this.child = child;
    const rl = readline.createInterface({ input: child.stdout });
    this.rl = rl;
    rl.on("line", (line) => {
      if (this.child !== child) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry || entry.child !== child) return;
      if (typeof msg.event === "string") {
        if (typeof entry.onEvent === "function") entry.onEvent(msg.event, msg.payload);
        return;
      }
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.ok) {
        this.restarts = 0;
        entry.resolve(msg.value);
      } else {
        entry.reject(new Error(msg.error || "Rust backend RPC error."));
      }
    });
    const failAll = (err) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.rl === rl) {
        try { this.rl.close(); } catch { /* ignore */ }
        this.rl = null;
      }
      for (const [id, entry] of this.pending) {
        if (entry.child !== child) continue;
        clearTimeout(entry.timer);
        this.pending.delete(id);
        entry.reject(err);
      }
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
    const onEvent = timeoutMs && typeof timeoutMs === "object" && typeof timeoutMs.onEvent === "function"
      ? timeoutMs.onEvent
      : null;
    const effectiveTimeout =
      typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : timeoutMs &&
            typeof timeoutMs === "object" &&
            typeof timeoutMs.timeoutMs === "number" &&
            Number.isFinite(timeoutMs.timeoutMs) &&
            timeoutMs.timeoutMs > 0
          ? timeoutMs.timeoutMs
          : this.timeoutMs;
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
        reject(new Error(`Rust backend RPC timeout for "${op}" after ${effectiveTimeout}ms.`));
      }, effectiveTimeout);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, { resolve, reject, timer, child, onEvent });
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
    if (child && child.exitCode === null && !child.killed) {
      try { child.stdin.end(); } catch { /* ignore */ }
      try {
        if (process.platform !== "win32" && Number.isInteger(child.pid) && child.pid > 0) {
          process.kill(-child.pid, "SIGTERM");
        } else {
          child.kill();
        }
      } catch {
        try { child.kill(); } catch { /* ignore */ }
      }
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

function buildAutostartExecCommand(isPackaged = false, execPath = process.execPath, appDir = __dirname, env = process.env) {
  if (isPackaged) {
    const appImagePath = typeof env?.APPIMAGE === "string" ? env.APPIMAGE.trim() : "";
    return `"${appImagePath || execPath}" --minimized`;
  }
  return `"${execPath}" "${appDir}" --minimized`;
}

function buildRelaunchOptions(env = process.env, argv = process.argv) {
  const appImage = typeof env?.APPIMAGE === "string" ? env.APPIMAGE.trim() : "";
  const args = (Array.isArray(argv) ? argv.slice(1) : []).filter((a) => a !== "--minimized");
  return { ...(appImage ? { execPath: appImage } : {}), args };
}

function resolveDownloadsBaseDir(electronDownloadsPath, homeDir = os.homedir()) {
  const home = path.resolve(homeDir || os.homedir());
  const raw = typeof electronDownloadsPath === "string" ? electronDownloadsPath.trim() : "";
  const base = !raw || path.resolve(raw) === home ? path.join(home, "Downloads") : raw;
  return path.join(base, "IG-Now");
}

let cachedIsWsl = null;

function isWslEnvironment(env = process.env, osRelease = null) {
  const useCache = env === process.env && osRelease === null;
  if (useCache && cachedIsWsl !== null) return cachedIsWsl;
  let result = false;
  if (env && (env.WSL_DISTRO_NAME || env.WSL_INTEROP || env.WSL2_GUI_APPS_ENABLED)) {
    result = true;
  } else if (typeof osRelease === "string") {
    result = /microsoft|wsl/i.test(osRelease);
  } else {
    try {
      result = /microsoft|wsl/i.test(fs.readFileSync("/proc/sys/kernel/osrelease", "utf8"));
    } catch {
      result = false;
    }
  }
  if (useCache) cachedIsWsl = result;
  return result;
}

function shouldDisableGpuCompositing(platform = process.platform, argv = process.argv, env = process.env, osRelease = null) {
  if (platform !== "linux" || !isWslEnvironment(env, osRelease)) return false;
  return !(Array.isArray(argv) && argv.includes("--disable-gpu-compositing"));
}

function isBackdropBlurDisabled(platform = process.platform, argv = process.argv, env = process.env, osRelease = null) {
  if (hasCliSwitch(argv, "disable-gpu-compositing") || hasCliSwitch(argv, "disable-gpu")) {
    return true;
  }
  return platform === "linux" && isWslEnvironment(env, osRelease);
}

function livePageSettings(settings, launchBorderless) {
  return {
    ...(settings && typeof settings === "object" ? settings : {}),
    borderlessTitlebar: Boolean(launchBorderless),
  };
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

function computeElectronAudioState(manualMute, hidden) {
  const m = Boolean(manualMute);
  const h = Boolean(hidden);
  return { manualMute: m, hidden: h, muted: m || h };
}

function getLinuxStartupSwitches(platform = process.platform, argv = process.argv, env = process.env, osRelease = null, execPath = process.execPath) {
  if (platform !== "linux") return [];
  const switches = [];
  if (!hasCliSwitch(argv, "autoplay-policy")) {
    switches.push(["autoplay-policy", "no-user-gesture-required"]);
  }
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

/** Ctrl+Q by the letter typed; by key position only on layouts without a Latin Q. */
function isQuitShortcut(input) {
  if (input?.type !== "keyDown" || input.isAutoRepeat) return false;
  if (!input.control || input.alt || input.shift || input.meta) return false;
  const key = String(input.key || "").toLowerCase();
  if (key === "q") return true;
  const noLatinKey = !key || key === "unidentified" || (key.length === 1 && key > "\u024f");
  return noLatinKey && input.code === "KeyQ";
}

module.exports = {
  isQuitShortcut,
  DEFAULT_UA,
  RustBackendClient,
  rpc,
  shutdown,
  resolveBackendBinaryPath,
  isSafeHttpUrl,
  isAllowedInstagramNavUrl,
  isAllowedInstagramIpcOrigin,
  isDownloaderFileOrigin,
  toMediaBuffer,
  sanitizeHeaderValue,
  getAutostartDesktopPath,
  isAutostartEnabled,
  buildAutostartDesktopEntry,
  setAutostartEnabled,
  estimateChromeOverhead,
  resolveAssetDirs,
  buildAutostartExecCommand,
  buildRelaunchOptions,
  computeElectronAudioState,
  resolveDownloadsBaseDir,
  isWslEnvironment,
  shouldDisableGpuCompositing,
  isBackdropBlurDisabled,
  livePageSettings,
  shouldDisableChromiumSandbox,
  isWaylandOzoneSession,
  getLinuxStartupSwitches,
};
