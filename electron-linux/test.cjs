"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const backend = require("./backend");

test("URL safety and Instagram navigation host scoping", () => {
  assert.equal(backend.isSafeHttpUrl("https://www.instagram.com/p/ABC/"), true);
  assert.equal(backend.isSafeHttpUrl("javascript:alert(1)"), false);
  assert.equal(backend.isSafeHttpUrl("https://www.instagram.com/\r\nEvil"), false);
  assert.equal(backend.isAllowedInstagramNavUrl("https://www.instagram.com/reels/XYZ/"), true);
  assert.equal(backend.isAllowedInstagramNavUrl("https://evil.example/"), false);
});

test("IPC origin helpers narrow Instagram origins and harden downloader file URLs", () => {
  assert.equal(backend.isAllowedInstagramIpcOrigin("https://l.instagram.com/"), false);
  assert.equal(backend.isAllowedInstagramIpcOrigin("https://i.instagram.com/"), false);
  assert.equal(backend.isAllowedInstagramIpcOrigin("http://www.instagram.com/"), false);
  assert.equal(backend.isAllowedInstagramIpcOrigin("https://user@www.instagram.com/"), false);
  assert.equal(backend.isAllowedInstagramIpcOrigin("https://www.instagram.com\\@evil.com/"), false);
  assert.equal(backend.isAllowedInstagramIpcOrigin("https://www.instagram.com:8443/"), false);
  assert.equal(backend.isAllowedInstagramIpcOrigin("https://www.instagram.com/reels/ extra"), false);
  assert.equal(backend.isAllowedInstagramIpcOrigin("https://www.instagram.com/reels/"), true);
  assert.equal(backend.isAllowedInstagramIpcOrigin("https://instagram.com/"), true);

  assert.equal(
    backend.isDownloaderFileOrigin("file://evil.host/downloader.html", "file:///app/frontend/downloader.html"),
    false
  );
  assert.equal(
    backend.isDownloaderFileOrigin("file:///app/frontend/../evil/downloader.html", "file:///app/frontend/downloader.html"),
    false
  );
  assert.equal(
    backend.isDownloaderFileOrigin("file:///app/frontend/downloader.html", "file:///app/frontend/downloader.html"),
    true
  );
  assert.equal(
    backend.isDownloaderFileOrigin("file:///D:/GitHub%20Projects/IG-Now/frontend/downloader.html", "file:///D:/GitHub%20Projects/IG-Now/frontend/downloader.html"),
    true
  );

  const preloadIg = fs.readFileSync(path.join(__dirname, "preload-instagram.js"), "utf8");
  const guardIdx = preloadIg.indexOf("if (isTop && isIg)");
  const exposeIdx = preloadIg.indexOf('contextBridge.exposeInMainWorld("__TAURI__"');
  assert.ok(guardIdx !== -1 && exposeIdx > guardIdx, "__TAURI__ must only be exposed inside if (isTop && isIg)");
  assert.ok(!preloadIg.includes('endsWith(".instagram.com")'), "preload-instagram.js must not expose IPC to arbitrary *.instagram.com subdomains");

  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  assert.ok(mainSrc.includes("isAllowedInstagramIpcOrigin"), "main.js must use backend.isAllowedInstagramIpcOrigin");
  assert.ok(mainSrc.includes("isDownloaderFileOrigin"), "main.js must use backend.isDownloaderFileOrigin");
  assert.ok(mainSrc.includes("event.senderFrame === instagramWin.webContents.mainFrame"), "main.js must verify mainFrame for Instagram IPC");
  assert.ok(mainSrc.includes("event.senderFrame === downloaderWin.webContents.mainFrame"), "main.js must verify mainFrame for Downloader IPC");
  assert.ok(mainSrc.includes("lastVerifiedUpdate"), "main.js must cache lastVerifiedUpdate instead of trusting renderer update URL/hash");
  assert.ok(mainSrc.includes("showItemInFolder(downloaded.path)"), "main.js must reveal AppImage instead of xdg-open");
  assert.ok(mainSrc.includes("const openErr = await shell.openPath("), "main.js must check shell.openPath return value");
});

test("cookie header sanitization and deduplication via Rust backend", async () => {
  const client = new backend.RustBackendClient();
  try {
    const { cookieHeader, csrfToken } = await client.call("cookie_header_and_csrf_from_pairs", {
      pairs: [
        { name: "sessionid", value: "abc123\r\n" },
        { name: "csrftoken", value: 'tok"999' },
        { name: "sessionid", value: "dup" },
      ],
    });
    assert.equal(cookieHeader, 'sessionid=abc123; csrftoken=tok"999');
    assert.equal(csrfToken, 'tok"999');
  } finally {
    client.shutdown();
  }
});

test("check_dm_unread suppresses baseline/focused alerts and coalesces bursts via Rust backend", async () => {
  const client = new backend.RustBackendClient();
  try {
    const check = (count, suppress, nowMs) =>
      client.call("check_dm_unread", { count, suppress, nowMs }).then((r) => r.notify);
    assert.equal(await check(4, false, 1000), false);
    assert.equal(await check(4, false, 2000), false);
    assert.equal(await check(0, false, 3000), false);
    assert.equal(await check(1, true, 4000), false);
    assert.equal(await check(2, false, 5000), true);
    assert.equal(await check(3, false, 6000), false);
    assert.equal(await check(4, false, 11000), true);
  } finally {
    client.shutdown();
  }

  const graceClient = new backend.RustBackendClient();
  try {
    // Default applyGrace suppresses during the initial 10s after backend startup,
    // while applyGrace: false delegates startup grace to the caller (no double 10s window).
    assert.equal((await graceClient.call("check_dm_unread", { count: 0, suppress: false })).notify, false);
    assert.equal((await graceClient.call("check_dm_unread", { count: 1, suppress: false })).notify, false);
    assert.equal(
      (await graceClient.call("check_dm_unread", { count: 2, suppress: false, applyGrace: false })).notify,
      true
    );
  } finally {
    graceClient.shutdown();
  }
});

test("centered work-area frame math via Rust backend and chrome overhead estimation", async () => {
  const client = new backend.RustBackendClient();
  try {
    const frame = await client.call("compute_centered_work_area_frame", {
      workX: 0,
      workY: 24,
      workWidth: 1920,
      workHeight: 1056,
      overheadWidth: 8,
      overheadHeight: 36,
      scale: 1,
      defaultWidth: 1588,
      defaultHeight: 1025,
      minWidth: 900,
      minHeight: 680,
    });
    assert.equal(frame.target_height, 1020);
    assert.equal(frame.outer_y, 24);
    const oh = backend.estimateChromeOverhead(
      { width: 1596, height: 1061 },
      { width: 1588, height: 1025 },
      null
    );
    assert.deepEqual(oh, { overheadW: 8, overheadH: 36 });
  } finally {
    client.shutdown();
  }
});

test("autostart desktop entry and Linux startup switches", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ignow-autostart-"));
  try {
    const env = { XDG_CONFIG_HOME: tmpDir };
    assert.equal(backend.isAutostartEnabled(env), false);
    const exec = backend.buildAutostartExecCommand(true, "/usr/bin/ig-now", "/app", {
      APPIMAGE: "/home/user/Applications/IG-Now_2.5.5_amd64.AppImage",
    });
    backend.setAutostartEnabled(true, exec, env);
    assert.equal(backend.isAutostartEnabled(env), true);
    assert.ok(fs.readFileSync(backend.getAutostartDesktopPath(env), "utf8").includes("IG-Now_2.5.5_amd64.AppImage"));
    backend.setAutostartEnabled(false, exec, env);
    assert.equal(backend.isAutostartEnabled(env), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const wslSwitches = backend.getLinuxStartupSwitches("linux", [], { WSL_DISTRO_NAME: "archlinux" }, "microsoft", "/usr/bin/electron");
  assert.ok(wslSwitches.some(([k]) => k === "disable-gpu-compositing"));
  assert.equal(backend.isWaylandOzoneSession("linux", [], { WAYLAND_DISPLAY: "wayland-0" }, "6.10.0-arch"), true);
});

test("tray Places menu includes Following shortcut, zoom IPC, and compact memory", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
  assert.equal(pkg.desktopName, "ig-now.desktop");
  assert.equal(pkg.build?.linux?.syncDesktopName, true);

  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  const preloadIg = fs.readFileSync(path.join(__dirname, "preload-instagram.js"), "utf8");
  const preloadDl = fs.readFileSync(path.join(__dirname, "preload-downloader.js"), "utf8");
  assert.ok(mainSrc.includes('label: "Following", click: () => navigateInstagram("/?variant=following")'));
  const refreshIdx = mainSrc.indexOf('label: "Refresh page"');
  const viewIdx = mainSrc.indexOf('label: "View"');
  assert.ok(refreshIdx !== -1 && viewIdx > refreshIdx, "Places menu must include Refresh page before View");
  const refreshBlock = mainSrc.slice(refreshIdx, viewIdx);
  assert.ok(
    refreshBlock.includes("window.__ignowRefresh") && refreshBlock.includes("source: 'tray'"),
    "Tray Refresh page must route through window.__ignowRefresh({ source: 'tray' })"
  );
  assert.ok(
    refreshBlock.includes("window.location.reload()") && refreshBlock.includes("win.webContents.reload()"),
    "Tray Refresh page must fall back to window.location.reload() and win.webContents.reload()"
  );
  assert.ok(mainSrc.includes('label: "Settings..."'));
  assert.ok(mainSrc.includes('label: "Check for Updates..."'));
  assert.ok(mainSrc.indexOf('label: "Settings..."') > mainSrc.indexOf('label: "How to IG-Now"'), "Settings... must sit in main menu after How to IG-Now");
  assert.ok(mainSrc.indexOf('label: "Check for Updates..."') > mainSrc.indexOf('label: "Settings..."'), "Check for Updates... must follow Settings... in main menu");
  assert.ok(mainSrc.indexOf('label: "Check for Updates..."') < mainSrc.indexOf('label: "About IG-Now"'), "Check for Updates... must sit above About IG-Now");
  assert.ok(mainSrc.includes('case "get_audio_status":'));
  assert.ok(mainSrc.includes('is_maximized'));
  assert.ok(mainSrc.includes('return { maximized:'));
  assert.ok(mainSrc.includes("setAudioMuted("));
  assert.ok(mainSrc.includes('case "adjust_zoom":'));
  assert.ok(mainSrc.includes('case "get_settings":'));
  assert.ok(mainSrc.includes('case "update_settings":'));
  assert.ok(mainSrc.includes('case "window_control":'));
  assert.ok(mainSrc.includes('case "check_for_updates":'));
  assert.ok(mainSrc.includes('case "download_update":'));
  assert.ok(mainSrc.includes('case "restart_app":'));
  assert.ok(mainSrc.includes("frame: !launchBorderless"));
  assert.ok(mainSrc.includes("Menu.setApplicationMenu(null)"));
  assert.ok(mainSrc.includes("supported: false"));
  assert.ok(mainSrc.includes("__ignowCompactMemory"));
  assert.ok(mainSrc.includes("disableBackdropBlur:"));
  assert.ok(preloadIg.includes('"adjust_zoom"'));
  assert.ok(preloadIg.includes('"update_settings"'));
  assert.ok(preloadIg.includes('"window_control"'));
  assert.ok(preloadIg.includes('"check_for_updates"'));
  assert.ok(preloadIg.includes('"inspect_instagram_post"'));
  assert.ok(preloadIg.includes('"download_post_selection"'));
  assert.ok(preloadIg.includes("__IG_SETTINGS__"));
  assert.ok(preloadDl.includes('"adjust_zoom"'));
  assert.ok(preloadDl.includes('"window_control"'), "Downloader preload must allow window_control for borderless controls");
  assert.ok(mainSrc.includes("frame: false"), "Downloader window must launch borderless in Electron-Linux");
  assert.ok(mainSrc.includes("prefetchedInspection"), "Electron-Linux must prefetch Downloader inspection on open");
  assert.ok(preloadIg.includes("__ignowDisableBackdropBlur"));
});

test("update_settings sanitizes and persists via Rust backend", async () => {
  const client = new backend.RustBackendClient();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ignow-settings-rpc-"));
  try {
    const clean = await client.call("update_settings", {
      configDir: tmpDir,
      patch: {
        showImageDownloadButton: false,
        appearance: "AMOLED",
        autoCheckUpdates: false,
      },
    });
    assert.equal(clean.borderlessTitlebar, true);
    assert.equal(clean.showImageDownloadButton, false);
    assert.equal(clean.appearance, "amoled");
    assert.equal(clean.autoCheckUpdates, false);

    const invalid = await client.call("update_settings", {
      configDir: tmpDir,
      patch: { appearance: "invalid", borderlessTitlebar: false },
    });
    assert.equal(invalid.appearance, "match");
    assert.equal(invalid.borderlessTitlebar, false);
  } finally {
    client.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("RustBackendClient executes live RPC calls and recovers after unexpected exit", async () => {
  const client = new backend.RustBackendClient();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ignow-rpc-test-"));
  try {
    const ping = await client.call("ping");
    assert.ok(ping.version);

    const zoomed = await client.call("step_zoom", { current: 1.0, action: "in" });
    assert.equal(zoomed, 1.1);

    const avifFile = path.join(tmpDir, "test.bin");
    fs.writeFileSync(avifFile, Buffer.from("\x00\x00\x00\x20ftypavif\x00\x00\x00\x00avifmif1", "binary"));
    const detected = await client.call("classify_media_file", { path: avifFile });
    assert.equal(detected.kind, "image");
    assert.equal(detected.ext, "avif");

    const sampleJson = JSON.stringify({
      items: [
        {
          pk: "3456789012345678901",
          code: "C9xTokyoNight",
          taken_at: 1731700000,
          user: { username: "derinjapan1" },
          video_versions: [{ url: "https://cdn.instagram.com/v/prog_720.mp4", width: 720, height: 1280 }],
        },
      ],
    });
    const post = await client.call("extract_post_from_json", {
      text: sampleJson,
      shortcode: "C9xTokyoNight",
      hasFfmpeg: false,
    });
    assert.equal(post.username, "derinjapan1");
    assert.equal(post.items[0].kind, "video");

    const sparseVideo = JSON.stringify({
      code: "C9SparseVid",
      media_type: 2,
      user: { username: "creator" },
      image_versions2: { candidates: [{ url: "https://cdn.instagram.com/cover.jpg", width: 720, height: 1280 }] },
    });
    const sparsePost = await client.call("extract_post_from_json", {
      text: sparseVideo,
      shortcode: "C9SparseVid",
      hasFfmpeg: false,
    });
    const complete = await client.call("is_complete_seed", {
      seedJson: sparseVideo,
      post: sparsePost,
      shortcode: "C9SparseVid",
      urlHint: "https://www.instagram.com/reel/C9SparseVid/",
    });
    assert.equal(complete, false, "sparse video seed must not short-circuit inspection");

    // Simulate unexpected crash -> next RPC must respawn cleanly.
    const oldChild = client.child;
    assert.ok(oldChild);
    const exitPromise = new Promise((resolve) => oldChild.once("exit", resolve));
    oldChild.kill("SIGKILL");
    await exitPromise;

    const pingAfter = await client.call("ping");
    assert.equal(pingAfter.version, ping.version);
  } finally {
    client.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("RustBackendClient guards stale child exit and respects maxRestarts", async () => {
  const backendSrc = fs.readFileSync(path.join(__dirname, "backend.js"), "utf8");
  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  assert.ok(
    backendSrc.includes('stdio: ["pipe", "pipe", "ignore"]'),
    "RustBackendClient must ignore stderr to prevent 64 KB pipe deadlock"
  );
  assert.ok(
    backendSrc.includes("detached: process.platform !== \"win32\""),
    "RustBackendClient must spawn in a dedicated process group on POSIX"
  );
  const quitIdx = mainSrc.indexOf('label: "Quit IG-Now"');
  assert.match(mainSrc.slice(quitIdx, quitIdx + 100), /click: \(\) => quitCleanly\(\)/);
  const cleanIdx = mainSrc.indexOf("function quitCleanly()");
  const quitBlock = mainSrc.slice(cleanIdx, cleanIdx + 220);
  assert.ok(
    quitBlock.includes("backend.shutdown()") &&
      quitBlock.indexOf("backend.shutdown()") < quitBlock.indexOf("app.exit(0)"),
    "quitCleanly must call backend.shutdown() before app.exit(0)"
  );
  const restartIdx = mainSrc.indexOf('case "restart_app":');
  const restartBlock = mainSrc.slice(restartIdx, restartIdx + 200);
  assert.ok(
    restartBlock.includes("backend.shutdown()") &&
      restartBlock.indexOf("backend.shutdown()") < restartBlock.indexOf("app.exit(0)"),
    "restart_app must call backend.shutdown() before app.exit(0)"
  );

  // Stale child exit must not reject the replacement child's pending RPC or bump restarts.
  const client = new backend.RustBackendClient(null, { maxRestarts: 2 });
  try {
    const ping1 = await client.call("ping", {}, { timeoutMs: 5000 });
    assert.ok(ping1.version);
    const oldChild = client.child;
    const oldExit = new Promise((resolve) => oldChild.once("exit", resolve));
    // Simulate a replacement child taking ownership before oldChild emits exit.
    client.child = { killed: false, exitCode: null, stdin: { write: () => true, end: () => {} }, kill: () => {} };
    client.pending.set(99999, {
      resolve: () => {},
      reject: () => {
        throw new Error("stale child exit must not reject replacement child pending entry");
      },
      timer: setTimeout(() => {}, 5000),
      child: client.child,
    });
    const restartsBefore = client.restarts;
    oldChild.kill("SIGKILL");
    await oldExit;
    assert.equal(client.restarts, restartsBefore, "stale child exit must not increment restarts");
    const entry = client.pending.get(99999);
    assert.ok(entry, "replacement child pending entry must remain intact");
    clearTimeout(entry.timer);
    client.pending.delete(99999);
    client.child = null;

    // Enforce maxRestarts when repeated crashes exhaust the restart budget.
    const limited = new backend.RustBackendClient(null, { maxRestarts: 2 });
    limited.restarts = 2;
    await assert.rejects(() => limited.call("ping"), /max.*restart/i);
  } finally {
    client.shutdown();
  }
});

test("isBackdropBlurDisabled returns true when --disable-gpu-compositing or --disable-gpu is passed", () => {
  assert.equal(typeof backend.isBackdropBlurDisabled, "function");
  assert.equal(backend.isBackdropBlurDisabled("linux", ["--disable-gpu-compositing"], {}, "6.12.0-arch"), true);
  assert.equal(backend.isBackdropBlurDisabled("linux", ["--disable-gpu"], {}, "6.12.0-arch"), true);
  assert.equal(backend.isBackdropBlurDisabled("linux", [], {}, "6.12.0-arch"), false);
  assert.equal(backend.isBackdropBlurDisabled("linux", [], { WSL_DISTRO_NAME: "archlinux" }, "microsoft"), true);
});

test("toggling borderlessTitlebar preserves launchBorderless in live page until restart", () => {
  assert.equal(typeof backend.livePageSettings, "function");
  const updated = {
    borderlessTitlebar: false,
    showImageDownloadButton: true,
    showSidebarFollowingButton: true,
    muteReelsByDefault: false,
    muteAppAudio: false,
    appearance: "amoled",
    autoCheckUpdates: true,
    lastUpdateCheckAt: 0,
  };
  const live = backend.livePageSettings(updated, true);
  assert.equal(live.borderlessTitlebar, true, "live page must keep launchBorderless=true until restart");
  assert.equal(live.appearance, "amoled");
  assert.equal(updated.borderlessTitlebar, false, "must not mutate persisted settings object");

  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  assert.ok(mainSrc.includes("launchBorderless"), "main.js must track launchBorderless");
  assert.ok(mainSrc.includes("livePageSettings("), "main.js must pass livePageSettings to page");
});

test("RustBackendClient build_about_js matches Electron Linux parity", async () => {
  const client = new backend.RustBackendClient();
  try {
    const blurred = await client.call("build_about_js", {
      runtimeLabel: "Electron Linux",
      subtitle: "Desktop client for Instagram powered by a shared Rust downloader.",
      version: "2.5.7",
      disableBackdropBlur: false,
    });
    const solid = await client.call("build_about_js", {
      runtimeLabel: "Electron Linux",
      subtitle: "Desktop client for Instagram powered by a shared Rust downloader.",
      version: "2.5.7",
      disableBackdropBlur: true,
    });
    assert.ok(blurred.includes("backdrop-filter:blur(12px)"));
    assert.ok(!solid.includes("backdrop-filter:blur("));
    assert.ok(solid.includes("var(--ab-scrim-solid)"));
    for (const needle of [
      "__ignow_about",
      "ignow-ab-grid",
      "ignow-ab-runtime",
      "Electron Linux",
      "Media Downloader",
      "Smart Audio Monitor",
      "Borderless Window",
      "Settings and Updater",
      "Quick Image Viewer",
      "github.com/benedictusrey/IG-Now",
      "prefers-reduced-motion:reduce",
      "cubic-bezier(0.23,1,0.32,1)",
    ]) {
      assert.ok(solid.includes(needle), `missing parity piece: ${needle}`);
    }
    assert.ok(!solid.replace(/\/\*[\s\S]*?\*\//g, "").includes("\u00b7"), "no middle dots outside CSS stamp comments in About dialog");
    assert.ok(!solid.includes("\u2197"), "no glued arrow glyph in About dialog");
  } finally {
    client.shutdown();
  }
});

test("buildRelaunchOptions uses APPIMAGE execPath and strips --minimized", () => {
  assert.equal(typeof backend.buildRelaunchOptions, "function");

  const appImageOpts = backend.buildRelaunchOptions(
    { APPIMAGE: "  /home/user/Applications/IG-Now_2.5.7_amd64.AppImage  " },
    ["/tmp/.mount_IG-Now/ig-now", "--minimized", "--ozone-platform=wayland", "--minimized"]
  );
  assert.deepEqual(appImageOpts, {
    execPath: "/home/user/Applications/IG-Now_2.5.7_amd64.AppImage",
    args: ["--ozone-platform=wayland"],
  });

  const nonAppImageOpts = backend.buildRelaunchOptions(
    { APPIMAGE: "   " },
    ["/usr/bin/ig-now", "--minimized", "--disable-gpu"]
  );
  assert.deepEqual(nonAppImageOpts, { args: ["--disable-gpu"] });
  assert.equal("execPath" in nonAppImageOpts, false, "non-AppImage relaunch must omit execPath");

  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  const restartIdx = mainSrc.indexOf('case "restart_app":');
  const audioIdx = mainSrc.indexOf('case "get_audio_status":');
  assert.ok(restartIdx !== -1 && audioIdx > restartIdx);
  const restartBlock = mainSrc.slice(restartIdx, audioIdx);
  assert.ok(
    restartBlock.includes("app.relaunch(backend.buildRelaunchOptions(process.env, process.argv))"),
    "restart_app must pass backend.buildRelaunchOptions(process.env, process.argv) to app.relaunch"
  );
  assert.ok(
    restartBlock.indexOf("app.relaunch(") < restartBlock.indexOf("backend.shutdown()"),
    "restart_app must call app.relaunch(...) before backend.shutdown()"
  );
});

test("update_settings pushes liveSettings directly to __ignowApplySettings without assigning non-writable __IG_SETTINGS__ and computes requiresRestart against launchBorderless", () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  const updateIdx = mainSrc.indexOf('case "update_settings":');
  const winCtrlIdx = mainSrc.indexOf('case "window_control":');
  assert.ok(updateIdx !== -1 && winCtrlIdx > updateIdx);
  const updateBlock = mainSrc.slice(updateIdx, winCtrlIdx);

  assert.ok(
    !/window\.__IG_SETTINGS__\s*=/.test(updateBlock),
    "update_settings must not assign non-writable contextBridge window.__IG_SETTINGS__"
  );
  assert.ok(
    updateBlock.includes("window.__ignowApplySettings(${JSON.stringify(live)})"),
    "update_settings must pass live JSON directly to window.__ignowApplySettings"
  );
  assert.ok(
    updateBlock.includes("next.borderlessTitlebar !== launchBorderless"),
    "requiresRestart must compare next.borderlessTitlebar against launchBorderless"
  );
  assert.ok(
    updateBlock.includes("liveSettings: live"),
    "update_settings must return liveSettings: live"
  );
});

test("extraResources packages only Linux ig-now-backend binary (never .exe) and download_media uses 300s timeout", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
  const extra = pkg.build?.extraResources || [];
  const binRes = extra.find((e) => e.from === "bin");
  assert.ok(binRes, "extraResources must include bin entry");
  assert.deepEqual(binRes.filter, ["ig-now-backend"], "bin extraResources filter must only match Linux ig-now-backend");

  const feRes = extra.find((e) => e.from === "../frontend");
  assert.ok(feRes, "extraResources must include ../frontend entry");
  assert.equal(feRes.filter.includes("!**/*.test.*"), false, "frontend extraResources must not carry redundant !**/*.test.* filter");

  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  const dlIdx = mainSrc.indexOf('case "download_media":');
  const saveIdx = mainSrc.indexOf('case "save_media_bytes":');
  assert.ok(dlIdx !== -1 && saveIdx > dlIdx);
  const dlBlock = mainSrc.slice(dlIdx, saveIdx);
  assert.match(
    dlBlock,
    /backend\.rpc\(\s*"download_media"[\s\S]*?,\s*300000\s*\)/,
    "download_media must pass 300000ms timeout to backend.rpc"
  );

  const closedIdx = mainSrc.indexOf('downloaderWin.on("closed",');
  const loadIdx = mainSrc.indexOf("downloaderWin.loadFile(", closedIdx);
  assert.ok(closedIdx !== -1 && loadIdx > closedIdx);
  const closedBlock = mainSrc.slice(closedIdx, loadIdx);
  assert.ok(
    closedBlock.includes("downloaderZoomFactor = 1;"),
    "downloaderWin closed handler must reset downloaderZoomFactor = 1"
  );
  assert.ok(
    mainSrc.includes('pkg.version || "2.5.8"'),
    "APP_VERSION fallback must be 2.5.8"
  );
});

test("computeElectronAudioState enforces webViewMuted = manualMute || hidden and main.js routes hide/show/settings through syncElectronAudio", () => {
  assert.equal(typeof backend.computeElectronAudioState, "function", "backend must export computeElectronAudioState");
  assert.deepEqual(backend.computeElectronAudioState(false, false), { manualMute: false, hidden: false, muted: false });
  assert.deepEqual(backend.computeElectronAudioState(false, true), { manualMute: false, hidden: true, muted: true });
  assert.deepEqual(backend.computeElectronAudioState(true, false), { manualMute: true, hidden: false, muted: true });
  assert.deepEqual(backend.computeElectronAudioState(true, true), { manualMute: true, hidden: true, muted: true });

  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  assert.ok(mainSrc.includes("function syncElectronAudio("), "main.js must define syncElectronAudio");
  assert.ok(mainSrc.includes("window.__ignowSyncAudioState"), "syncElectronAudio must sync page audio state");
  assert.ok(mainSrc.includes("setAudioMuted(audioState.muted)"), "syncElectronAudio must call setAudioMuted");
  assert.ok(
    mainSrc.includes("syncElectronAudio({ hidden: true })"),
    "hide/minimize/close-to-tray paths must call syncElectronAudio({ hidden: true })"
  );
  assert.ok(
    mainSrc.includes("syncElectronAudio({ hidden: false })"),
    "show/restore/focus paths must call syncElectronAudio({ hidden: false })"
  );
});

test("update_settings persists closeToTray: false via Rust backend and quit_app/closeToTray are wired in Electron", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ignow-close-to-tray-"));
  const client = new backend.RustBackendClient();
  try {
    const initial = await client.call("get_settings", { configDir: dir });
    assert.equal(initial.closeToTray, true, "closeToTray must default to true");
    const updated = await client.call("update_settings", {
      configDir: dir,
      patch: { closeToTray: false },
    });
    assert.equal(updated.closeToTray, false, "update_settings must persist closeToTray: false");
    const reloaded = await client.call("get_settings", { configDir: dir });
    assert.equal(reloaded.closeToTray, false, "closeToTray: false must survive reload");
  } finally {
    client.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  const preloadIg = fs.readFileSync(path.join(__dirname, "preload-instagram.js"), "utf8");
  const preloadDl = fs.readFileSync(path.join(__dirname, "preload-downloader.js"), "utf8");
  assert.ok(preloadIg.includes('"quit_app"'), "preload-instagram.js must allowlist quit_app");
  assert.ok(preloadDl.includes('"quit_app"'), "preload-downloader.js must allowlist quit_app");
  assert.ok(mainSrc.includes('case "quit_app":'), "main.js must handle quit_app IPC command");
  assert.ok(
    mainSrc.includes("cachedSettings?.closeToTray !== false"),
    "main.js close paths must honor cachedSettings.closeToTray"
  );
});

test("parse_deep_link_url RPC validates ignow:// links and Electron registers ignow protocol + second-instance forwarding", async () => {
  const client = new backend.RustBackendClient();
  try {
    const ok = await client.call("parse_deep_link_url", {
      raw: "ignow://open?url=https%3A%2F%2Fwww.instagram.com%2Freel%2FTest99%2F",
    });
    assert.equal(ok.url, "https://www.instagram.com/reel/Test99/");
    const mob = await client.call("parse_deep_link_url", {
      raw: "https://m.instagram.com/p/Mobile99/",
    });
    assert.equal(mob.url, "https://www.instagram.com/p/Mobile99/");
    const full = await client.call("parse_deep_link_url", {
      raw: "ignow://https://www.instagram.com/p/Full1/",
    });
    assert.equal(full.url, "https://www.instagram.com/p/Full1/");
    for (const unsafeRaw of [
      "ignow://https://evil.com/p/Full1/",
      "ignow://open?url=https://evil.com/@instagram.com",
      "https://www.instagram.com/linkshim/?u=https://evil.com",
      "ignow://www.instagram.com//evil.com/phish",
      "https://www.instagram.com/reel/A%5CB/",
    ]) {
      const bad = await client.call("parse_deep_link_url", { raw: unsafeRaw });
      assert.equal(bad.url, null, `RPC must reject unsafe URL: ${unsafeRaw}`);
    }
  } finally {
    client.shutdown();
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
  const protocols = pkg.build?.protocols || [];
  assert.ok(
    protocols.some((p) => Array.isArray(p.schemes) && p.schemes.includes("ignow")),
    "electron-linux/package.json must register ignow protocol scheme"
  );

  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  assert.ok(mainSrc.includes('setAsDefaultProtocolClient("ignow")'), "main.js must register ignow protocol client");
  assert.ok(mainSrc.includes("Open Instagram URL..."), "tray Places menu must include Open Instagram URL...");
  assert.ok(mainSrc.includes("parse_deep_link_url"), "main.js must parse deep links via Rust backend");
});

test("getLinuxStartupSwitches enables no-user-gesture-required autoplay unless explicitly overridden", () => {
  const hasAutoplay = (switches) =>
    switches.some(([k, v]) => k === "autoplay-policy" && v === "no-user-gesture-required");

  const bareMetal = backend.getLinuxStartupSwitches(
    "linux",
    ["ig-now"],
    { DISPLAY: ":0" },
    "Linux 6.12",
    "/usr/bin/ig-now"
  );
  assert.ok(hasAutoplay(bareMetal), "bare-metal Linux must enable no-user-gesture-required autoplay");

  const wsl = backend.getLinuxStartupSwitches(
    "linux",
    ["ig-now"],
    { WSL_DISTRO_NAME: "archlinux" },
    "microsoft-standard-WSL2",
    "/usr/bin/ig-now"
  );
  assert.ok(hasAutoplay(wsl), "WSL Linux must enable no-user-gesture-required autoplay");

  const overridden = backend.getLinuxStartupSwitches(
    "linux",
    ["ig-now", "--autoplay-policy=user-gesture-required"],
    { DISPLAY: ":0" },
    "Linux 6.12",
    "/usr/bin/ig-now"
  );
  assert.equal(
    overridden.some(([k]) => k === "autoplay-policy"),
    false,
    "explicit --autoplay-policy CLI flag must not be duplicated or overridden"
  );

  assert.deepEqual(backend.getLinuxStartupSwitches("win32", ["ig-now"], {}), []);
});

test("after-pack gives packaged files safe modes and refuses filesystems that ignore chmod", { skip: process.platform === "win32" }, () => {
  const { normalizeModes } = require("./scripts/after-pack");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ignow-modes-"));
  try {
    fs.mkdirSync(path.join(dir, "bin"));
    fs.writeFileSync(path.join(dir, "bin", "program"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0]));
    fs.writeFileSync(path.join(dir, "data.js"), "x");
    for (const p of ["bin/program", "data.js", "bin", "."]) fs.chmodSync(path.join(dir, p), 0o777);
    normalizeModes(dir);
    const mode = p => fs.statSync(path.join(dir, p)).mode & 0o777;
    assert.equal(mode("."), 0o755);
    assert.equal(mode("bin"), 0o755);
    assert.equal(mode("bin/program"), 0o755);
    assert.equal(mode("data.js"), 0o644);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("release packaging goes through the mode-safe scripts", () => {
  const pkg = require("./package.json");
  assert.equal(pkg.build.afterPack, "scripts/after-pack.js");
  assert.match(pkg.scripts.dist, /scripts\/dist\.js/);
});

test("isQuitShortcut follows the typed letter and ignores repeats", () => {
  const key = (o) => ({ type: "keyDown", control: true, alt: false, shift: false, meta: false, isAutoRepeat: false, ...o });
  assert.equal(backend.isQuitShortcut(key({ key: "q", code: "KeyA" })), true);
  assert.equal(backend.isQuitShortcut(key({ key: "a", code: "KeyQ" })), false);
  assert.equal(backend.isQuitShortcut(key({ key: "\u0439", code: "KeyQ" })), true);
  assert.equal(backend.isQuitShortcut(key({ key: "q", code: "KeyQ", alt: true })), false);
  assert.equal(backend.isQuitShortcut(key({ key: "q", code: "KeyQ", isAutoRepeat: true })), false);
  assert.equal(backend.isQuitShortcut(key({ key: "q", code: "KeyQ", type: "keyUp" })), false);
});
