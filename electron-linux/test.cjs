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

test("cookie header sanitization and deduplication", () => {
  const { cookieHeader, csrfToken } = backend.cookieHeaderAndCsrfFromPairs([
    ["sessionid", "abc123\r\n"],
    ["csrftoken", 'tok"999'],
    ["sessionid", "dup"],
  ]);
  assert.equal(cookieHeader, 'sessionid=abc123; csrftoken=tok"999');
  assert.equal(csrfToken, 'tok"999');
});

test("UnreadTracker suppresses baseline/focused alerts and coalesces bursts", () => {
  const tracker = new backend.UnreadTracker();
  assert.equal(tracker.update(4, false, 1000), false);
  assert.equal(tracker.update(4, false, 2000), false);
  assert.equal(tracker.update(0, false, 3000), false);
  assert.equal(tracker.update(1, true, 4000), false);
  assert.equal(tracker.update(2, false, 5000), true);
  assert.equal(tracker.update(3, false, 6000), false);
  assert.equal(tracker.update(4, false, 11000), true);
});

test("centered work-area frame math and chrome overhead estimation", () => {
  const frame = backend.computeCenteredWorkAreaFrame(
    { x: 0, y: 24, width: 1920, height: 1056 },
    1588,
    1025,
    900,
    680,
    8,
    36
  );
  assert.equal(frame.height, 1020);
  assert.equal(frame.y, 24);
  const oh = backend.estimateChromeOverhead(
    { width: 1596, height: 1061 },
    { width: 1588, height: 1025 },
    null
  );
  assert.deepEqual(oh, { overheadW: 8, overheadH: 36 });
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
  assert.ok(mainSrc.includes("frame: !cachedSettings.borderlessTitlebar"));
  assert.ok(mainSrc.includes("__ignowCompactMemory"));
  assert.ok(mainSrc.includes("disableBackdropBlur:"));
  assert.ok(preloadIg.includes('"adjust_zoom"'));
  assert.ok(preloadIg.includes('"update_settings"'));
  assert.ok(preloadIg.includes('"window_control"'));
  assert.ok(preloadIg.includes('"check_for_updates"'));
  assert.ok(preloadIg.includes("__IG_SETTINGS__"));
  assert.ok(preloadDl.includes('"adjust_zoom"'));
  assert.ok(preloadIg.includes("__ignowDisableBackdropBlur"));
});

test("sanitizeSettings rejects wrong-typed values and normalizes appearance", () => {
  assert.equal(typeof backend.sanitizeSettings, "function");
  const clean = backend.sanitizeSettings({
    borderlessTitlebar: "false",
    showImageDownloadButton: false,
    showSidebarFollowingButton: "yes",
    muteReelsByDefault: 1,
    muteAppAudio: "true",
    appearance: "AMOLED",
    autoCheckUpdates: false,
    lastUpdateCheckAt: -5,
  });
  assert.equal(clean.borderlessTitlebar, false, "string 'false' must not enable borderless mode");
  assert.equal(clean.showImageDownloadButton, false);
  assert.equal(clean.showSidebarFollowingButton, true);
  assert.equal(clean.muteReelsByDefault, false);
  assert.equal(clean.muteAppAudio, false, "string 'true' must not enable muteAppAudio");
  assert.equal(clean.appearance, "amoled");
  assert.equal(clean.autoCheckUpdates, false);
  assert.equal(clean.lastUpdateCheckAt, 0);
  assert.equal(backend.sanitizeSettings({ appearance: "invalid" }).appearance, "match");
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
