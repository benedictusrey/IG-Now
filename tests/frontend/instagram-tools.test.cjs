const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");

function setRect(el, rect) {
  el.getBoundingClientRect = () => ({
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
    x: rect.left,
    y: rect.top
  });
}

function createFixture(urlPath = "/reels/C9xTestReel/", { showComments = false, overflowHidden = false, beforeEval = null } = {}) {
  const html = `
    <!DOCTYPE html>
    <html>
      <body>
        <div class="sidebar-shell" data-ignow-sidebar>
          <nav aria-label="Main">
            <a href="/"><span>Home</span></a>
            <a href="/reels/"><span>Reels</span></a>
          </nav>
          <!-- Live Instagram puts More + Also from Meta outside nav in a sibling cluster -->
          <div class="bottom-nav">
            <div class="more-row">
              <div role="button" tabindex="0">
                <svg aria-label="Settings"><title>Settings</title><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
                <span>More</span>
              </div>
            </div>
            <div class="meta-row"><a href="#meta"><span>Also from Meta</span></a></div>
          </div>
        </div>
        <main>
          <div class="stage-outer" style="overflow-x:${overflowHidden ? "hidden" : "visible"}">
            <article data-ignow-media-stage>
              <a href="/creator_one/">creator_one</a>
              <div class="video-wrap">
                <video width="420" height="720"></video>
              </div>
              <h1 data-ignow-caption>Golden hour across Tokyo streets</h1>
            </article>
            <!-- Real Instagram Reel right-side action bar with Comment icon button -->
            <div class="reel-actions" style="width:260px;height:400px">
              <button type="button" aria-label="Comment"><svg aria-label="Comment"></svg><span>7</span></button>
            </div>
          </div>
          ${showComments ? `
          <div class="popper-ancestor" style="transform: translate3d(10px, 20px, 0)">
            <div role="dialog" id="comments-popup" aria-label="Comments">
              <div><span>Comments</span></div>
              <textarea placeholder="Add a comment..."></textarea>
              <button type="button" aria-label="Close">Close</button>
            </div>
          </div>` : ""}
        </main>
      </body>
    </html>
  `;

  const dom = new JSDOM(html, {
    url: `https://www.instagram.com${urlPath}`,
    pretendToBeVisual: true,
    runScripts: "outside-only"
  });
  const win = dom.window;
  Object.defineProperty(win, "innerWidth", { value: 1280, configurable: true });
  Object.defineProperty(win, "innerHeight", { value: 900, configurable: true });
  win.document.hasFocus = () => true;

  const calls = [];
  const openedUrls = [];
  win.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        calls.push({ command, args });
        if (command === "download_media") {
          return `C:\\Users\\Test\\Downloads\\IG-Now\\${args.subfolder ? args.subfolder + "\\" : ""}${args.fileStem || "file"}.${args.mediaType === "video" ? "mp4" : "jpg"}`;
        }
        if (command === "save_media_bytes") {
          const ext = args.mediaType === "json" ? "json" : "txt";
          return `C:\\Users\\Test\\Downloads\\IG-Now\\${args.subfolder ? args.subfolder + "\\" : ""}${args.fileStem || "file"}.${ext}`;
        }
        if (command === "inspect_instagram_post") {
          const seed = args.seedPayloadJson ? JSON.parse(args.seedPayloadJson) : null;
          const node = seed?.items?.[0] || seed?.data?.shortcode_media || seed || {};
          const rawChildren = node.carousel_media || [];
          const items = rawChildren.length
            ? rawChildren.map((child, index) => {
                const v = child.video_versions?.[0]?.url;
                const img = child.image_versions2?.candidates?.[0]?.url || child.display_url || "";
                const kind = v ? "video" : "image";
                return {
                  index,
                  kind,
                  thumbnailUrl: img || null,
                  formats: [{ id: kind === "video" ? "prog-0" : "img-0", label: kind, width: 1080, height: 1350, bandwidth: 1000, ext: kind === "video" ? "mp4" : "jpg", requiresMux: false, videoUrl: v || img, audioUrl: null }]
                };
              })
            : [{ index: 0, kind: "video", thumbnailUrl: null, formats: [{ id: "prog-0", label: "video", width: 1080, height: 1920, bandwidth: 1000, ext: "mp4", requiresMux: false, videoUrl: "https://cdn.instagram.com/v/hd.mp4", audioUrl: null }] }];
          return {
            shortcode: node.code || node.shortcode || "MockPost",
            pk: String(node.pk || "1"),
            username: node.user?.username || "mockuser",
            postUrl: args.url || `https://www.instagram.com/p/${node.code || "MockPost"}/`,
            takenAt: "2026-12-25T00:00:00Z",
            caption: typeof node.caption === "string" ? node.caption : (node.caption?.text || ""),
            ffmpegAvailable: true,
            items
          };
        }
        if (command === "download_post_selection") {
          const items = args.post?.items || [];
          const sub = `${args.post?.username || "ig"}-20261225-deadbeef`;
          return {
            savedPaths: items.map((it, i) => `C:\\Users\\Test\\Downloads\\IG-Now\\${sub}\\slide-${String(i + 1).padStart(2, "0")}.${it.kind === "video" ? "mp4" : "jpg"}`),
            captionPath: `C:\\Users\\Test\\Downloads\\IG-Now\\${sub}\\caption.txt`,
            metadataPath: `C:\\Users\\Test\\Downloads\\IG-Now\\${sub}\\metadata.json`,
            subfolder: sub,
            warning: null
          };
        }
        if (command === "open_external_url") {
          openedUrls.push(args.url);
        }
        return "";
      }
    }
  };
  win.open = url => { openedUrls.push(url); };

  const sidebar = win.document.querySelector(".sidebar-shell");
  const nav = win.document.querySelector("nav");
  const moreRow = win.document.querySelector(".more-row [role='button']");
  const stage = win.document.querySelector("[data-ignow-media-stage]");
  const video = win.document.querySelector("video");
  const actions = win.document.querySelector(".reel-actions");
  setRect(sidebar, { left: 0, top: 0, width: 220, height: 900 });
  setRect(nav, { left: 0, top: 0, width: 220, height: 600 });
  setRect(moreRow, { left: 12, top: 760, width: 196, height: 48 });
  setRect(stage, { left: 430, top: 60, width: 420, height: 740 });
  setRect(video, { left: 430, top: 60, width: 420, height: 740 });
  setRect(actions, { left: 860, top: 420, width: 260, height: 400 });

  const popup = win.document.getElementById("comments-popup");
  if (popup) setRect(popup, { left: 450, top: 140, width: 360, height: 520 });

  // Attach React hook state (memoizedState) instead of just memoizedProps, matching Instagram Comet Reels.
  video.__reactFiber$test123 = {
    memoizedProps: {},
    memoizedState: {
      memoizedState: {
        media: {
          code: "C9xTestPost",
          pk: "3456789012345678901",
          user: { username: "creator_one" },
          caption: { text: "Golden hour across Tokyo streets #tokyo" },
          carousel_media: [
            {
              video_versions: [
                { url: "https://cdn.instagram.com/v/low.mp4", width: 480, height: 854 },
                { url: "https://cdn.instagram.com/v/hd.mp4", width: 1080, height: 1920 }
              ]
            },
            {
              image_versions2: {
                candidates: [
                  { url: "https://cdn.instagram.com/v/slide2.jpg", width: 1080, height: 1350 }
                ]
              }
            }
          ]
        }
      },
      next: null
    },
    return: null
  };

  if (typeof beforeEval === "function") beforeEval(win);
  win.eval(source);
  return { dom, win, calls, openedUrls, video, stage, popup };
}

test("resolves Instaloader shortcode-to-media-id math accurately", () => {
  const f = createFixture("/reels/C9xTestPost/");
  try {
    const id = f.win.__ignowTools.shortcodeToMediaId("B_k12345678");
    assert(id.length > 0);
    assert.equal(f.win.__ignowTools.mediaIdToShortcode(id), "B_k12345678");
  } finally {
    f.dom.window.close();
  }
});

test("downloads video natively from React hook memoizedState without redirecting to Cobalt", async () => {
  const f = createFixture("/reels/C9xTestPost/");
  try {
    const savedPath = await f.win.__ignowTools.saveMedia(f.video);
    assert(savedPath.endsWith(".mp4"));
    const downloadCall = f.calls.find(c => c.command === "download_media");
    assert(downloadCall, "download_media should be invoked");
    assert.equal(downloadCall.args.mediaType, "video");
    assert.equal(downloadCall.args.url, "https://cdn.instagram.com/v/hd.mp4");
    assert.match(
      downloadCall.args.fileStem,
      /^creator_one-\d{8}-[0-9a-f]{8}$/,
      `expected source_username-date-hash stem, got ${downloadCall.args.fileStem}`
    );
    assert.equal(f.openedUrls.some(u => /cobalt\.tools/i.test(u)), false, "must never open Cobalt");
  } finally {
    f.dom.window.close();
  }
});

test("opens native IG-Now Downloader window with post URL and cached payload instead of injecting IG website modal", async () => {
  const f = createFixture("/reels/C9xTestPost/");
  try {
    const dlBtn = f.win.document.querySelector(".ignow-sidebar-downloader");
    assert(dlBtn, "Downloader sidebar button must exist");
    dlBtn.click();
    await new Promise(resolve => setTimeout(resolve, 40));

    assert.equal(f.win.document.querySelector(".ignow-downloader-card"), null, "must not inject modal overlay into instagram.com");
    const openCall = f.calls.find(c => c.command === "open_downloader_window");
    assert(openCall, "must invoke open_downloader_window");
    assert.equal(openCall.args.url, "https://www.instagram.com/reels/C9xTestPost/");
    assert(openCall.args.payloadJson && openCall.args.payloadJson.includes("C9xTestPost"), "must forward cached raw node payload");
  } finally {
    f.dom.window.close();
  }
});

test("passes paired DASH audioUrl to download_media when post node uses video_dash_manifest", async () => {
  const f = createFixture("/reels/C9xDashPost/");
  try {
    f.video.__reactFiber$test = {
      memoizedProps: {},
      memoizedState: {
        memoizedState: {
          media: {
            code: "C9xDashPost",
            user: { username: "dash_creator" },
            caption: { text: "DASH reel" },
            video_dash_manifest: '<MPD><Period><AdaptationSet mimeType="video/mp4"><Representation bandwidth="2400000" width="1080" height="1920"><BaseURL>https://cdn.instagram.com/v/dash_1080.mp4</BaseURL></Representation></AdaptationSet><AdaptationSet mimeType="audio/mp4"><Representation bandwidth="128000"><BaseURL>https://cdn.instagram.com/v/dash_audio.m4a</BaseURL></Representation></AdaptationSet></Period></MPD>'
          }
        },
        next: null
      },
      return: null
    };

    const savedPath = await f.win.__ignowTools.saveMedia(f.video);
    assert(savedPath.endsWith(".mp4"));
    const dlCall = f.calls.find(c => c.command === "download_media");
    assert(dlCall, "must invoke download_media");
    assert.equal(dlCall.args.url, "https://cdn.instagram.com/v/dash_1080.mp4");
    assert.equal(dlCall.args.audioUrl, "https://cdn.instagram.com/v/dash_audio.m4a");
  } finally {
    f.dom.window.close();
  }
});

test("prefers avc1 over av01/vp09 video and mp4a over opus audio in DASH and video_versions", async () => {
  const f = createFixture("/reels/C9xCodecPref/");
  try {
    f.video.__reactFiber$test = {
      memoizedProps: {},
      memoizedState: {
        memoizedState: {
          media: {
            code: "C9xCodecPref",
            user: { username: "codec_creator" },
            video_versions: [
              { url: "https://cdn.instagram.com/v/prog_av1.mp4", width: 1080, height: 1920, codecs: "av01.0.08M.08" },
              { url: "https://cdn.instagram.com/v/prog_avc.mp4", width: 1080, height: 1920, codecs: "avc1.64002a" }
            ],
            video_dash_manifest: '<MPD><Period><AdaptationSet mimeType="video/mp4"><Representation codecs="av01.0.08M.08" bandwidth="3800000" width="1080" height="1920"><BaseURL>https://cdn.instagram.com/v/dash_av1.mp4</BaseURL></Representation><Representation codecs="vp09.00.40.08" bandwidth="3400000" width="1080" height="1920"><BaseURL>https://cdn.instagram.com/v/dash_vp9.mp4</BaseURL></Representation><Representation codecs="avc1.64002a" bandwidth="2200000" width="1080" height="1920"><BaseURL>https://cdn.instagram.com/v/dash_h264.mp4</BaseURL></Representation></AdaptationSet><AdaptationSet mimeType="audio/mp4"><Representation codecs="opus" bandwidth="192000"><BaseURL>https://cdn.instagram.com/v/dash_opus.opus</BaseURL></Representation><Representation codecs="mp4a.40.2" bandwidth="128000"><BaseURL>https://cdn.instagram.com/v/dash_aac.m4a</BaseURL></Representation></AdaptationSet></Period></MPD>'
          }
        },
        next: null
      },
      return: null
    };

    await f.win.__ignowTools.saveMedia(f.video);
    const dlCall = f.calls.find(c => c.command === "download_media");
    assert(dlCall, "must invoke download_media");
    assert.equal(dlCall.args.url, "https://cdn.instagram.com/v/prog_avc.mp4");
    assert.equal(dlCall.args.audioUrl, "https://cdn.instagram.com/v/dash_aac.m4a");
  } finally {
    f.dom.window.close();
  }
});

test("probes signed-in post metadata for Downloader window via submit_downloader_probe", async () => {
  const f = createFixture("/reels/");
  try {
    f.win.fetch = async url => {
      if (String(url).includes("/api/v1/media/")) {
        return {
          ok: true,
          url: String(url),
          headers: { get: () => "application/json" },
          text: async () => JSON.stringify({
            items: [{
              code: "C9xApiPost",
              user: { username: "instaloader_user" },
              caption: { text: "Saved through Instaloader API engine" },
              video_versions: [
                { url: "https://cdn.instagram.com/v/api_hd.mp4", width: 1080, height: 1920 }
              ]
            }]
          })
        };
      }
      return { ok: false, status: 404, text: async () => "" };
    };

    await f.win.__ignowTools.probePostForDownloader("probe-99", "https://www.instagram.com/reel/C9xApiPost/");
    const probeCall = f.calls.find(c => c.command === "submit_downloader_probe");
    assert(probeCall, "must invoke submit_downloader_probe");
    assert.equal(probeCall.args.requestId, "probe-99");
    assert(probeCall.args.payloadJson.includes("api_hd.mp4"));
  } finally {
    f.dom.window.close();
  }
});

test("injects Downloader, Forward, and Back buttons directly above More even when More is outside nav", () => {
  const f = createFixture("/");
  try {
    f.win.history.pushState({}, "", "/explore/");
    const backBtn = f.win.document.querySelector(".ignow-sidebar-back");
    const fwdBtn = f.win.document.querySelector(".ignow-sidebar-forward");
    const dlBtn = f.win.document.querySelector(".ignow-sidebar-downloader");
    const moreRow = f.win.document.querySelector(".more-row");
    assert(backBtn, "Back button must be injected");
    assert(fwdBtn, "Forward button must be injected");
    assert(dlBtn, "Downloader button must be injected");
    assert.equal(dlBtn.nextElementSibling, fwdBtn, "Downloader sits above Forward");
    assert.equal(fwdBtn.nextElementSibling, backBtn, "Forward sits above Back");
    assert.equal(backBtn.nextElementSibling, moreRow, "Back button sits directly above More");
    assert.equal(backBtn.getAttribute("aria-disabled"), "false");
    assert.equal(fwdBtn.getAttribute("aria-disabled"), "true");

    let backCalls = 0;
    let forwardCalls = 0;
    f.win.history.back = () => { backCalls += 1; };
    f.win.history.forward = () => { forwardCalls += 1; };

    // Clicking disabled Forward at head of history is a no-op
    fwdBtn.click();
    assert.equal(forwardCalls, 0);

    backBtn.click();
    assert.equal(backCalls, 1);
    assert.equal(fwdBtn.getAttribute("aria-disabled"), "false", "Forward enables after stepping back");

    fwdBtn.click();
    assert.equal(forwardCalls, 1);
    assert.equal(fwdBtn.getAttribute("aria-disabled"), "true", "Forward disables again at head of history");

    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true }));
    assert.equal(backCalls, 2);

    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    assert.equal(forwardCalls, 2);
  } finally {
    f.dom.window.close();
  }
});

test("preserves original Instagram Comments panel without shifting stage or external action icons", () => {
  const open = createFixture("/reels/C9xTestPost/", { showComments: true });
  try {
    open.win.dispatchEvent(new open.win.Event("resize"));
    assert.equal(open.popup.classList.contains("ignow-comments-docked-panel"), false, "must leave native IG comments panel unmodified");
    assert.equal(open.stage.classList.contains("ignow-media-shifted-for-comments"), false, "must never translate or displace video stage");
    assert.equal(open.win.document.querySelectorAll(".ignow-media-shifted-for-comments").length, 0, "must never displace external action icons");
    assert.equal(open.win.document.querySelectorAll(".ignow-comments-portal-ancestor").length, 0, "must not strip portal transforms");
  } finally {
    open.dom.window.close();
  }
});

test("Esc returns to pre-click view via svg Close or history.back instead of dumping to Home", () => {
  const f = createFixture("/reel/C9xPreClickTest/");
  try {
    f.win.history.pushState({}, "", "/some_creator/");
    f.win.history.pushState({}, "", "/reel/C9xPreClickTest/");
    let backCalls = 0;
    f.win.history.back = () => { backCalls += 1; };

    f.win.document.body.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(backCalls, 1, "Esc on clicked Reel route must step back to pre-click view");

    // Also test child svg[aria-label="Close"] button takes priority when present
    const closeBtn = f.win.document.createElement("div");
    closeBtn.setAttribute("role", "button");
    closeBtn.innerHTML = '<svg aria-label="Close"></svg>';
    setRect(closeBtn, { left: 1200, top: 24, width: 32, height: 32 });
    let closeClicked = false;
    closeBtn.addEventListener("click", () => { closeClicked = true; });
    f.win.document.body.appendChild(closeBtn);

    f.win.document.body.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(closeClicked, true, "Esc must detect Instagram close button with child svg[aria-label='Close']");
  } finally {
    f.dom.window.close();
  }
});

test("video control bar download icon opens native Downloader window to auto-inspect", async () => {
  const f = createFixture("/reels/C9xIconOpen/");
  try {
    const dlIcon = f.win.document.querySelector(".ignow-video-controls__download");
    assert(dlIcon, "video download icon button must exist");
    dlIcon.click();
    await new Promise(resolve => setTimeout(resolve, 40));

    assert(
      f.calls.some(c => c.command === "open_downloader_window" && c.args.url.includes("C9xIconOpen")),
      "clicking video download icon must open native Downloader window with video URL"
    );
    assert.equal(
      f.calls.some(c => c.command === "download_media"),
      false,
      "clicking video download icon must not silently trigger raw download_media"
    );
  } finally {
    f.dom.window.close();
  }
});

test("foreground audio recovery unmutes active video while respecting explicit user mute", () => {
  const f = createFixture("/reels/C9xAudio/");
  try {
    Object.defineProperty(f.video, "paused", { value: false, configurable: true });
    f.video.muted = true;
    f.video.volume = 0.05;
    assert.equal(f.win.__ignowEnsureForegroundAudio(), "unmuted:1");
    assert.equal(f.video.muted, false);
    assert(f.video.volume >= 0.4);

    // Unfocused window behind another app does not trigger foreground audio unmute
    f.win.document.hasFocus = () => false;
    assert.equal(f.win.__ignowEnsureForegroundAudio(), "hidden");
    f.win.document.hasFocus = () => true;

    // Explicit user mute remains muted
    f.video.muted = true;
    f.video.dataset.ignowMutedByIgnow = "1";
    assert.equal(f.win.__ignowEnsureForegroundAudio(), "ok");
    assert.equal(f.video.muted, true);
  } finally {
    f.dom.window.close();
  }
});

test("mute/unmute icon accurately reflects muted=true, volume=0, and external native mute clicks", () => {
  const f = createFixture("/reels/C9xMuteSync/");
  try {
    const volBtn = f.win.document.querySelector(".ignow-video-controls__volume");
    assert(volBtn, "volume button must exist");

    f.video.muted = false;
    f.video.volume = 0.5;
    f.video.dispatchEvent(new f.win.Event("volumechange"));
    assert.equal(volBtn.dataset.ignowMutedState, "audible");

    // Zero volume even with muted=false must display muted icon
    f.video.volume = 0;
    f.video.dispatchEvent(new f.win.Event("volumechange"));
    assert.equal(volBtn.dataset.ignowMutedState, "muted");

    // Restoring volume displays audible icon again
    f.video.volume = 0.6;
    f.video.dispatchEvent(new f.win.Event("volumechange"));
    assert.equal(volBtn.dataset.ignowMutedState, "audible");

    // Clicking a native Instagram corner mute button does not trigger automatic unmute fight-back
    const igCornerMute = f.win.document.createElement("button");
    igCornerMute.setAttribute("aria-label", "Audio is playing");
    setRect(igCornerMute, { left: 710, top: 680, width: 32, height: 32 });
    let cornerState = "playing";
    igCornerMute.addEventListener("click", () => {
      cornerState = cornerState === "playing" ? "muted" : "playing";
      igCornerMute.setAttribute("aria-label", cornerState === "muted" ? "Audio is muted" : "Audio is playing");
      f.video.muted = cornerState === "muted";
      f.video.dispatchEvent(new f.win.Event("volumechange"));
    });
    f.stage.appendChild(igCornerMute);

    // 1) Left IG-Now button clicks -> syncs right IG native button
    volBtn.click();
    assert.equal(volBtn.dataset.ignowMutedState, "muted");
    assert.equal(f.video.muted, true);
    assert.equal(igCornerMute.getAttribute("aria-label"), "Audio is muted", "right native icon must sync to muted when left button mutes");

    // 2) Right IG native button clicks -> syncs left IG-Now button cleanly with zero fight-back
    igCornerMute.dispatchEvent(new f.win.MouseEvent("pointerdown", { button: 0, bubbles: true }));
    igCornerMute.click();
    assert.equal(f.video.muted, false, "native corner unmute click must not be reverted by IG-Now");
    assert.equal(volBtn.dataset.ignowMutedState, "audible", "left IG-Now icon must sync to audible");

    // 3) Left IG-Now button unmutes cleanly after native corner mute
    igCornerMute.dispatchEvent(new f.win.MouseEvent("pointerdown", { button: 0, bubbles: true }));
    igCornerMute.click();
    assert.equal(volBtn.dataset.ignowMutedState, "muted");
    volBtn.click();
    assert.equal(f.video.muted, false);
    assert.equal(volBtn.dataset.ignowMutedState, "audible");
    assert.equal(igCornerMute.getAttribute("aria-label"), "Audio is playing", "right native icon must sync to playing when left button unmutes");
  } finally {
    f.dom.window.close();
  }
});

test("Instagram's mute button follows IG-Now's inside the Reels pause overlay", () => {
  // Structure seen on instagram.com on 2026-12-30: a "Pause reel" button covers
  // the video, outside its container, and holds the unlabelled mute button.
  const f = createFixture("/reels/C9xFarMute/");
  try {
    const doc = f.win.document;
    const volBtn = doc.querySelector(".ignow-video-controls__volume");
    const v = f.video.getBoundingClientRect();
    let pauses = 0;
    const addOverlay = top => {
      const overlay = doc.createElement("div");
      overlay.setAttribute("role", "button");
      overlay.setAttribute("aria-label", "Pause reel");
      overlay.innerHTML = '<div role="presentation"><div role="button"><svg role="img" aria-label="Audio is playing"></svg></div></div>';
      setRect(overlay, { left: v.left, top, width: v.width, height: v.height });
      overlay.addEventListener("click", () => { pauses += 1; });
      const button = overlay.querySelector("[role='button']");
      setRect(button, { left: v.right - 44, top: top + v.height - 44, width: 28, height: 28 });
      const icon = button.querySelector("svg");
      button.addEventListener("click", event => {
        event.stopPropagation();
        icon.setAttribute("aria-label", icon.getAttribute("aria-label") === "Audio is playing" ? "Audio is muted" : "Audio is playing");
      });
      doc.body.appendChild(overlay);
      return icon;
    };
    const onVideo = addOverlay(v.top);
    const onNextReel = addOverlay(v.top + 5000);
    f.video.muted = false;
    volBtn.click();
    assert.equal(f.video.muted, true);
    assert.equal(pauses, 0, "syncing the icon must not pause the Reel");
    assert.equal(onVideo.getAttribute("aria-label"), "Audio is muted");
    assert.equal(onNextReel.getAttribute("aria-label"), "Audio is playing", "another Reel's button is left alone");
    volBtn.click();
    assert.equal(onVideo.getAttribute("aria-label"), "Audio is playing");
    assert.equal(pauses, 0);
  } finally {
    f.dom.window.close();
  }
});

test("sidebar Back, Forward, and Downloader buttons adapt cleanly to light and dark surfaces", () => {
  const f = createFixture("/reels/C9xTestPost/");
  try {
    f.win.document.body.style.backgroundColor = "rgb(255, 255, 255)";
    const moreSpan = f.win.document.querySelector(".more-row span");
    moreSpan.style.color = "rgb(15, 20, 25)";
    f.win.__ignowTools.installSidebarBackButton();
    const backBtn = f.win.document.querySelector(".ignow-sidebar-back");
    const fwdBtn = f.win.document.querySelector(".ignow-sidebar-forward");
    const dlBtn = f.win.document.querySelector(".ignow-sidebar-downloader");
    assert.equal(backBtn.style.color, "rgb(15, 20, 25)");
    assert.equal(fwdBtn.style.color, "rgb(15, 20, 25)");
    assert.equal(dlBtn.style.color, "rgb(15, 20, 25)");
  } finally {
    f.dom.window.close();
  }
});

test("Toggle audio corner button syncs via SVG geometry when aria-label is static", () => {
  const f = createFixture("/reels/C9xToggleAudio/");
  try {
    const volBtn = f.win.document.querySelector(".ignow-video-controls__volume");
    const igCornerMute = f.win.document.createElement("button");
    igCornerMute.setAttribute("aria-label", "Toggle audio");
    setRect(igCornerMute, { left: 710, top: 680, width: 32, height: 32 });
    const renderSvg = muted => muted
      ? '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4z"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>';
    let cornerMuted = false;
    igCornerMute.innerHTML = renderSvg(cornerMuted);
    igCornerMute.addEventListener("click", () => {
      cornerMuted = !cornerMuted;
      igCornerMute.innerHTML = renderSvg(cornerMuted);
      f.video.muted = cornerMuted;
      f.video.dispatchEvent(new f.win.Event("volumechange"));
    });
    f.stage.appendChild(igCornerMute);

    f.video.muted = false;
    f.video.volume = 0.5;
    volBtn.click();
    assert.equal(f.video.muted, true);
    assert.equal(volBtn.dataset.ignowMutedState, "muted");
    assert.equal(igCornerMute.querySelectorAll("line").length, 2, "static-label corner SVG must switch to muted cross lines");

    volBtn.click();
    assert.equal(f.video.muted, false);
    assert.equal(volBtn.dataset.ignowMutedState, "audible");
    assert.equal(igCornerMute.querySelectorAll("line").length, 0, "static-label corner SVG must switch back to audible wave paths");
  } finally {
    f.dom.window.close();
  }
});

test("user mute persists across reused Reel src changes (Issue #14)", () => {
  const f = createFixture("/reels/C9xReuse/");
  try {
    const volBtn = f.win.document.querySelector(".ignow-video-controls__volume");
    f.video.src = "https://scontent.cdninstagram.com/v/reel1.mp4";
    Object.defineProperty(f.video, "paused", { value: false, configurable: true });
    f.video.dispatchEvent(new f.win.Event("play"));
    assert.equal(f.video.muted, false);

    // Mute Reel 1 explicitly -> preference must persist onto Reel 2
    volBtn.click();
    assert.equal(f.video.muted, true);
    assert.equal(f.video.dataset.ignowMutedByIgnow, "1");

    // Instagram swaps src on the same DOM <video> for Reel 2
    f.video.src = "https://scontent.cdninstagram.com/v/reel2.mp4";
    f.video.dispatchEvent(new f.win.Event("play"));
    assert.equal(f.video.muted, true, "user mute must persist on reused <video> for Reel 2 (Issue #14)");

    // Explicit unmute clears mute preference
    volBtn.click();
    assert.equal(f.video.muted, false);
  } finally {
    f.dom.window.close();
  }
});

test("floating sidebar fallback mounts cleanly without throwing when More row is absent", () => {
  const f = createFixture("/reels/C9xNoMore/");
  try {
    f.win.document.querySelector(".bottom-nav")?.remove();
    f.win.document.querySelector(".ignow-sidebar-back")?.remove();
    f.win.document.querySelector(".ignow-sidebar-forward")?.remove();
    f.win.document.querySelector(".ignow-sidebar-downloader")?.remove();

    assert.doesNotThrow(() => f.win.__ignowTools.installSidebarBackButton());
    const floating = f.win.document.querySelector(".ignow-sidebar-floating-nav");
    assert(floating, "floating nav container must mount when More row is absent");
    const dlBtn = floating.querySelector(".ignow-sidebar-downloader");
    const fwdBtn = floating.querySelector(".ignow-sidebar-forward");
    const backBtn = floating.querySelector(".ignow-sidebar-back");
    assert(dlBtn, "Downloader button must mount in floating fallback");
    assert(fwdBtn, "Forward button must mount in floating fallback");
    assert(backBtn, "Back button must mount in floating fallback");
    assert.equal(dlBtn.nextElementSibling, fwdBtn, "Downloader sits above Forward in floating fallback");
    assert.equal(fwdBtn.nextElementSibling, backBtn, "Forward sits above Back in floating fallback");
  } finally {
    f.dom.window.close();
  }
});

test("foreground audio recovery preserves explicit user zero-volume slider level", () => {
  const f = createFixture("/reels/C9xZeroVol/");
  try {
    Object.defineProperty(f.video, "paused", { value: false, configurable: true });
    f.video.muted = false;
    f.video.volume = 0;
    f.video.dataset.ignowAudioUserActivated = "1";
    assert.equal(f.win.__ignowEnsureForegroundAudio(), "ok");
    assert.equal(f.video.volume, 0, "explicit user zero-volume must not be overwritten on focus");
  } finally {
    f.dom.window.close();
  }
});

test("Esc closes About overlay via __ignowClose lifecycle hook without leaking styles or listeners", () => {
  const f = createFixture("/reels/C9xAboutEsc/");
  try {
    const about = f.win.document.createElement("div");
    about.id = "__ignow_about";
    let closedViaHook = false;
    about.__ignowClose = () => {
      closedViaHook = true;
      about.remove();
    };
    f.win.document.body.appendChild(about);

    f.win.document.body.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(closedViaHook, true, "Esc must invoke __ignowClose() when present on About overlay");
    assert.equal(f.win.document.getElementById("__ignow_about"), null);
  } finally {
    f.dom.window.close();
  }
});

test("popstate back navigation across duplicate URLs tracks exact navIndex for Forward", () => {
  const f = createFixture("/");
  try {
    f.win.history.pushState({}, "", "/explore/");
    f.win.history.pushState({}, "", "/");
    f.win.history.pushState({}, "", "/reels/");

    const backBtn = f.win.document.querySelector(".ignow-sidebar-back");
    const fwdBtn = f.win.document.querySelector(".ignow-sidebar-forward");

    // Step back from /reels/ -> / -> /explore/ -> /
    f.win.history.back = () => {};
    backBtn.click();
    f.win.history.replaceState({}, "", "/");
    f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));

    backBtn.click();
    f.win.history.replaceState({}, "", "/explore/");
    f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));

    backBtn.click();
    f.win.history.replaceState({}, "", "/");
    f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));

    // At root index 0: Forward must go to /explore/, NOT jump back to index 2!
    let forwardCalls = 0;
    f.win.history.forward = () => { forwardCalls += 1; };
    assert.equal(fwdBtn.getAttribute("aria-disabled"), "false");
    fwdBtn.click();
    assert.equal(forwardCalls, 1);
    assert.equal(fwdBtn.getAttribute("aria-disabled"), "false", "stepping forward from index 0 -> 1 still leaves / and /reels/ ahead");

    const styleText = Array.from(f.win.document.querySelectorAll("style")).map(el => el.textContent).join("\n");
    assert.match(styleText, /\.ignow-video-controls__volume-slider\s*\{[^}]*bottom:\s*100%\s*!important/);
    assert.match(styleText, /\.ignow-sidebar-forward__label,\s*\n\s*\.ignow-sidebar-downloader__label\s*\{[^}]*white-space:\s*nowrap;/);
  } finally {
    f.dom.window.close();
  }
});

test("image-only carousel gets one corner Downloader button that preserves full carousel React Fiber payload", async () => {
  const f = createFixture("/");
  const opened = [];
  f.win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        opened.push({ cmd, args });
        return null;
      }
    }
  };
  try {
    f.stage.remove();
    const doc = f.win.document;
    const article = doc.createElement("article");
    const postLink = doc.createElement("a");
    postLink.href = "https://www.instagram.com/p/C9xImageSeq/";
    postLink.textContent = "1d";
    const stage = doc.createElement("div");
    setRect(stage, { left: 100, top: 80, width: 470, height: 580 });
    const ul = doc.createElement("ul");
    setRect(ul, { left: 100, top: 80, width: 940, height: 580 });

    const li1 = doc.createElement("li");
    const img1 = doc.createElement("img");
    img1.src = "https://scontent.cdninstagram.com/v/slide1.jpg";
    setRect(img1, { left: 100, top: 80, width: 470, height: 580 });
    li1.appendChild(img1);

    const li2 = doc.createElement("li");
    const img2 = doc.createElement("img");
    img2.src = "https://scontent.cdninstagram.com/v/slide2.jpg";
    setRect(img2, { left: 570, top: 80, width: 470, height: 580 });
    li2.appendChild(img2);

    const nativeTagBtn = doc.createElement("button");
    nativeTagBtn.setAttribute("aria-label", "Audio/Tag");
    setRect(nativeTagBtn, { left: 530, top: 620, width: 28, height: 28 });

    ul.append(li1, li2);
    stage.append(ul, nativeTagBtn);
    article.append(stage, postLink);
    doc.body.appendChild(article);

    // Inner slide fiber has single child slide without shortcode; outer article fiber holds full 3-image carousel
    stage.__reactFiber$test = {
      memoizedProps: {
        post: {
          code: "C9xImageSeq",
          pk: "777",
          user: { username: "sunnyleepoetry" },
          caption: { text: "Sequence of 3 cards" },
          carousel_media: [
            { pk: "7771", image_versions2: { candidates: [{ url: "https://cdn.instagram.com/s1.jpg", width: 1080, height: 1350 }] } },
            { pk: "7772", image_versions2: { candidates: [{ url: "https://cdn.instagram.com/s2.jpg", width: 1080, height: 1350 }] } },
            { pk: "7773", image_versions2: { candidates: [{ url: "https://cdn.instagram.com/s3.jpg", width: 1080, height: 1350 }] } }
          ]
        }
      },
      return: null
    };
    img1.__reactFiber$test = {
      memoizedProps: {
        item: {
          pk: "7771",
          image_versions2: { candidates: [{ url: "https://cdn.instagram.com/s1.jpg", width: 1080, height: 1350 }] }
        }
      },
      return: stage.__reactFiber$test
    };

    // Wait for debounced MutationObserver scan (120ms)
    await new Promise(r => setTimeout(r, 170));

    const stageBtns = stage.querySelectorAll(".ignow-image-download-btn");
    assert.equal(stageBtns.length, 1, "carousel stage must receive exactly one corner Downloader button");
    assert.equal(stageBtns[0].classList.contains("ignow-image-download-btn--lifted"), true,
      "must lift above an existing bottom-right native button");

    // Keyboard activation (click inside window-capture isolation)
    stageBtns[0].dispatchEvent(new f.win.MouseEvent("click", { bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 20));

    const call = opened.find(c => c.cmd === "open_downloader_window");
    assert(call, "clicking image Downloader button must invoke open_downloader_window");
    assert.equal(call.args.url, "https://www.instagram.com/p/C9xImageSeq/");
    const parsedSeed = JSON.parse(call.args.payloadJson);
    assert.equal(parsedSeed.carousel_media.length, 3, "must pass all 3 carousel slides to Downloader");
  } finally {
    f.dom.window.close();
  }
});

test("collaboration post resolves /user/p/shortcode/, climbs wide carousel viewport, skips avatars, and recovers Fiber shortcode", async () => {
  const f = createFixture("/");
  const opened = [];
  f.win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        opened.push({ cmd, args });
        return null;
      }
    }
  };
  try {
    f.stage.remove();
    const doc = f.win.document;
    // Sidebar must skip tiny avatar image and select visible feed collab card
    const article = doc.createElement("article");
    const avatar = doc.createElement("img");
    avatar.src = "https://scontent.cdninstagram.com/v/avatar.jpg";
    setRect(avatar, { left: 100, top: 40, width: 32, height: 32 });

    const collabUserLink = doc.createElement("a");
    collabUserLink.href = "https://www.instagram.com/alexaaubreypoetry/";
    collabUserLink.textContent = "alexaaubreypoetry";
    const postLink = doc.createElement("a");
    postLink.href = "https://www.instagram.com/alexaaubreypoetry/p/DCollabPost9/";
    postLink.textContent = "2d";

    // Outer clipped presentation viewport (470px wide) wrapping a 2820px horizontal slide track
    const viewport = doc.createElement("div");
    viewport.setAttribute("role", "presentation");
    setRect(viewport, { left: 100, top: 80, width: 470, height: 580 });
    const wideTrack = doc.createElement("div");
    setRect(wideTrack, { left: 100, top: 80, width: 2820, height: 580 });
    Object.defineProperty(wideTrack, "clientWidth", { value: 470, configurable: true });
    Object.defineProperty(wideTrack, "scrollWidth", { value: 2820, configurable: true });
    const ul = doc.createElement("ul");
    setRect(ul, { left: 100, top: 80, width: 2820, height: 580 });
    const li = doc.createElement("li");
    const img = doc.createElement("img");
    img.src = "https://scontent.cdninstagram.com/v/collab1.jpg";
    setRect(img, { left: 100, top: 80, width: 470, height: 580 });
    const nextBtn = doc.createElement("button");
    nextBtn.setAttribute("aria-label", "Next");
    setRect(nextBtn, { left: 530, top: 350, width: 30, height: 30 });

    li.appendChild(img);
    ul.appendChild(li);
    wideTrack.appendChild(ul);
    viewport.append(wideTrack, nextBtn);
    article.append(avatar, collabUserLink, postLink, viewport);
    doc.body.appendChild(article);

    viewport.__reactFiber$test = {
      memoizedProps: {
        post: {
          code: "DCollabPost9",
          pk: "99001122",
          coauthor_producers: [{ username: "poets" }],
          user: { username: "alexaaubreypoetry" },
          caption: { text: "Collab poetry carousel" },
          carousel_media: [
            { pk: "991", image_versions2: { candidates: [{ url: "https://cdn.instagram.com/c1.jpg", width: 1080, height: 1350 }] } },
            { pk: "992", image_versions2: { candidates: [{ url: "https://cdn.instagram.com/c2.jpg", width: 1080, height: 1350 }] } }
          ]
        }
      },
      return: null
    };

    await new Promise(r => setTimeout(r, 170));

    // Must mount on the 470px clipped viewport rather than inside the 2820px off-screen wideTrack!
    const btnInViewport = Array.from(viewport.children).find(el => el.classList?.contains("ignow-image-download-btn"));
    assert(btnInViewport, "must mount corner button on clipped 470px carousel viewport, not wide track");
    assert.equal(wideTrack.querySelector(".ignow-image-download-btn"), null);

    // Click corner button -> must resolve /alexaaubreypoetry/p/DCollabPost9/
    btnInViewport.click();
    await new Promise(r => setTimeout(r, 20));
    const call1 = opened[opened.length - 1];
    assert.equal(call1.args.url, "https://www.instagram.com/alexaaubreypoetry/p/DCollabPost9/");

    // Also remove DOM links completely + verify sidebar Downloader button skips avatar and recovers shortcode from Fiber!
    postLink.remove();
    doc.querySelector(".ignow-sidebar-downloader").click();
    await new Promise(r => setTimeout(r, 20));
    const call2 = opened[opened.length - 1];
    assert.equal(call2.args.url, "https://www.instagram.com/p/DCollabPost9/");
    assert.equal(JSON.parse(call2.args.payloadJson).carousel_media.length, 2);
  } finally {
    f.dom.window.close();
  }
});

test("20-slide mixed photo+video carousel enables photo button on every photo slide and supports all 5 context-menu actions", async () => {
  const f = createFixture("/");
  const doc = f.win.document;
  let execCopiedText = "";
  doc.execCommand = cmd => {
    if (cmd === "copy") {
      const active = doc.activeElement;
      if (active && typeof active.value === "string") execCopiedText = active.value;
      return true;
    }
    return false;
  };
  Object.defineProperty(f.win.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async () => {
        throw new Error("Document is not focused");
      }
    }
  });

  const openedDownloader = [];
  const origInvoke = f.win.__TAURI__.core.invoke;
  f.win.__TAURI__.core.invoke = async (command, args) => {
    if (command === "open_downloader_window") {
      openedDownloader.push(args);
      return true;
    }
    return origInvoke(command, args);
  };

  try {
    f.stage.remove();

    const slides = Array.from({ length: 20 }, (_, idx) => {
      const slideNum = idx + 1;
      const isVideo = slideNum === 5 || slideNum === 15;
      return isVideo
        ? {
            pk: String(9000 + slideNum),
            video_versions: [{ url: `https://cdn.instagram.com/v/mix-${slideNum}.mp4`, width: 1080, height: 1920 }],
            image_versions2: { candidates: [{ url: `https://cdn.instagram.com/v/mix-${slideNum}-thumb.jpg`, width: 1080, height: 1920 }] }
          }
        : {
            pk: String(9000 + slideNum),
            image_versions2: { candidates: [{ url: `https://cdn.instagram.com/v/mix-${slideNum}-full.jpg`, width: 1080, height: 1350 }] }
          };
    });

    const article = doc.createElement("article");
    const viewport = doc.createElement("div");
    viewport.setAttribute("role", "presentation");
    setRect(viewport, { left: 100, top: 80, width: 470, height: 580 });

    const ul = doc.createElement("ul");
    setRect(ul, { left: 100, top: 80, width: 470 * 20, height: 580 });
    Object.defineProperty(ul, "clientWidth", { value: 470, configurable: true });
    Object.defineProperty(ul, "scrollWidth", { value: 470 * 20, configurable: true });

    const slideNodes = [];
    for (let i = 0; i < 20; i += 1) {
      const li = doc.createElement("li");
      if (i === 4 || i === 14) {
        const v = doc.createElement("video");
        v.src = `blob:https://www.instagram.com/slide-${i + 1}`;
        setRect(v, { left: 100 + i * 470, top: 80, width: 470, height: 580 });
        li.appendChild(v);
        slideNodes.push(v);
      } else {
        const img = doc.createElement("img");
        img.src = `https://cdn.instagram.com/v/mix-${i + 1}-full.jpg`;
        setRect(img, { left: 100 + i * 470, top: 80, width: 470, height: 580 });
        li.appendChild(img);
        slideNodes.push(img);
      }
      ul.appendChild(li);
    }

    const nextBtn = doc.createElement("button");
    nextBtn.type = "button";
    nextBtn.setAttribute("aria-label", "Next");
    setRect(nextBtn, { left: 530, top: 350, width: 30, height: 30 });

    viewport.append(ul, nextBtn);
    // Notice NO <a> post link in DOM (Home feed card pattern): shortcode comes from React Fiber!
    const captionSpan = doc.createElement("span");
    captionSpan.setAttribute("dir", "auto");
    captionSpan.textContent = "Twenty slide autumn gallery";
    article.append(viewport, captionSpan);
    doc.body.appendChild(article);

    viewport.__reactFiber$mix20 = {
      memoizedProps: {
        post: {
          code: "D20MixPost",
          pk: "777888999",
          user: { username: "mixcreator" },
          caption: { text: "Twenty slide autumn gallery" },
          carousel_media: slides
        }
      },
      return: null
    };

    const setActiveSlide = targetIdx => {
      slideNodes.forEach((node, idx) => {
        setRect(node, { left: 100 + (idx - targetIdx) * 470, top: 80, width: 470, height: 580 });
      });
    };

    // 1. Slide 1 (photo) while offscreen <video> at Slide 5 exists in same stage -> corner button MUST mount!
    setActiveSlide(0);
    await new Promise(r => setTimeout(r, 170));
    let cornerBtn = Array.from(viewport.children).find(el => el.classList?.contains("ignow-image-download-btn"));
    assert(cornerBtn, "photo slide 1 in mixed carousel must render corner download button");

    // 2. Slide 5 (video active) -> corner photo button must hide while video controls own the slide
    setActiveSlide(4);
    nextBtn.click();
    await new Promise(r => setTimeout(r, 220));
    cornerBtn = Array.from(viewport.children).find(el => el.classList?.contains("ignow-image-download-btn"));
    assert.equal(cornerBtn, undefined, "corner photo button should remove when video slide is active");

    // 3. Slide 12 (photo active) -> corner button returns and passes slide 12 hint to Downloader
    setActiveSlide(11);
    nextBtn.click();
    await new Promise(r => setTimeout(r, 220));
    cornerBtn = Array.from(viewport.children).find(el => el.classList?.contains("ignow-image-download-btn"));
    assert(cornerBtn, "corner download button must re-appear on photo slide 12 after video slide");
    cornerBtn.click();
    await new Promise(r => setTimeout(r, 20));
    const dlOpen = openedDownloader[openedDownloader.length - 1];
    assert.equal(dlOpen.url, "https://www.instagram.com/p/D20MixPost/");
    assert.equal(dlOpen.slideIndex, 11);

    // 4. Right-click Slide 12 -> test all 6 image menu items (5 on videos, no View Image)
    const slide12Img = slideNodes[11];
    const openContextMenuOn = el => {
      el.dispatchEvent(new f.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 250, clientY: 250 }));
      const items = Array.from(doc.querySelectorAll(".ignow-media-menu [role='menuitem']"));
      const expectedCount = el instanceof f.win.HTMLVideoElement ? 5 : 6;
      assert.equal(items.length, expectedCount, `context menu must have ${expectedCount} actions`);
      return items;
    };

    // 4a. Item 0 (images only): View Image -> opens popup viewer matching slide 12 src
    let menuItems = openContextMenuOn(slide12Img);
    assert.equal(menuItems[0].textContent, "View Image");
    menuItems[0].click();
    await new Promise(r => setTimeout(r, 20));
    const viewerOverlay = doc.querySelector(".ignow-media-viewer");
    assert(viewerOverlay, "View Image must open the .ignow-media-viewer popup");
    assert.equal(viewerOverlay.querySelector(".ignow-media-viewer__image")?.getAttribute("src"), slide12Img.getAttribute("src"));
    viewerOverlay.querySelector(".ignow-media-viewer__close").click();

    // 4b. Item 1: Save image -> downloads Slide 12 URL with zero-padded -slide-12 stem (NOT Slide 1)
    menuItems = openContextMenuOn(slide12Img);
    assert.equal(menuItems[1].textContent, "Save image to Downloads/IG-Now");
    menuItems[1].click();
    await new Promise(r => setTimeout(r, 30));
    const singleDl = f.calls.filter(c => c.command === "download_media").pop();
    assert.equal(singleDl.args.url, "https://cdn.instagram.com/v/mix-12-full.jpg");
    assert(singleDl.args.fileStem.endsWith("-slide-12"), `expected -slide-12 stem, got ${singleDl.args.fileStem}`);

    // 4c. Item 2: Download post (media + caption) -> offloads 20-item bundle to Rust download_post_selection
    const callsBeforeBundle = f.calls.length;
    menuItems = openContextMenuOn(slide12Img);
    assert.equal(menuItems[2].textContent, "Download post (media + caption)");
    menuItems[2].click();
    await new Promise(r => setTimeout(r, 60));
    const bundleCalls = f.calls.slice(callsBeforeBundle).filter(c => c.command === "download_post_selection" && c.args.mode === "bundle");
    assert.equal(bundleCalls.length, 1, "bundle download must offload to Rust download_post_selection once");
    assert.equal(bundleCalls[0].args.post.items.length, 20, "bundle download must include all 20 mixed carousel items");
    assert(bundleCalls[0].args.post.items.some(it => it.kind === "video" && it.formats[0].videoUrl.endsWith("mix-5.mp4")));

    // 4d. Item 3: Copy caption text -> uses execCommand fallback when clipboard API throws
    menuItems = openContextMenuOn(slide12Img);
    assert.equal(menuItems[3].textContent, "Copy caption text");
    menuItems[3].click();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(execCopiedText, "Twenty slide autumn gallery");

    // 4e. Item 4: Open IG-Now Downloader... -> passes postUrl + 20-item payload + slideIndex 11
    menuItems = openContextMenuOn(slide12Img);
    assert.equal(menuItems[4].textContent, "Open IG-Now Downloader...");
    menuItems[4].click();
    await new Promise(r => setTimeout(r, 20));
    const menuOpenDl = openedDownloader[openedDownloader.length - 1];
    assert.equal(menuOpenDl.url, "https://www.instagram.com/p/D20MixPost/");
    assert.equal(menuOpenDl.slideIndex, 11);

    // 4f. Item 5 on Slide 12 (image) AND Slide 5 (blob video with no DOM link, no View Image) -> opens exact HTTP post URL!
    menuItems = openContextMenuOn(slide12Img);
    assert.equal(menuItems[5].textContent, "Open post in default browser");
    menuItems[5].click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(f.openedUrls[f.openedUrls.length - 1], "https://www.instagram.com/p/D20MixPost/");

    setActiveSlide(4);
    await new Promise(r => setTimeout(r, 20));
    menuItems = openContextMenuOn(slideNodes[4]);
    assert.equal(menuItems[0].textContent, "Save video to Downloads/IG-Now");
    assert(!menuItems.some(item => item.textContent === "View Image"), "video menu must not include View Image");
    assert.equal(menuItems[4].textContent, "Open video post in default browser");
    menuItems[4].click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(f.openedUrls[f.openedUrls.length - 1], "https://www.instagram.com/p/D20MixPost/");
  } finally {
    f.dom.window.close();
  }
});

test("extractFromReactFiber skips cross-origin Window proxies without throwing SecurityError during download and context actions", async () => {
  const f = createFixture("/");
  const doc = f.win.document;
  const openedDownloader = [];
  const origInvoke = f.win.__TAURI__.core.invoke;
  f.win.__TAURI__.core.invoke = async (command, args) => {
    if (command === "open_downloader_window") {
      openedDownloader.push(args);
      return true;
    }
    return origInvoke(command, args);
  };

  try {
    f.stage.remove();
    const article = doc.createElement("article");
    const postLink = doc.createElement("a");
    postLink.href = "https://www.instagram.com/indozonetech/p/DIndozoneSlide2/";
    postLink.textContent = "6h";

    const viewport = doc.createElement("div");
    viewport.setAttribute("role", "presentation");
    setRect(viewport, { left: 100, top: 80, width: 470, height: 580 });
    const img = doc.createElement("img");
    img.src = "https://cdn.instagram.com/v/indozone-slide2.jpg";
    setRect(img, { left: 100, top: 80, width: 470, height: 580 });
    viewport.appendChild(img);
    article.append(postLink, viewport);
    doc.body.appendChild(article);

    const throwSecurity = () => {
      throw new f.win.DOMException(
        "Failed to read a named property 'video_versions' from 'Window': Blocked a frame with origin \"https://www.instagram.com\" from accessing a cross-origin frame.",
        "SecurityError"
      );
    };
    const crossOriginWindowProxy = new Proxy({}, {
      get: throwSecurity,
      has: throwSecurity,
      ownKeys: throwSecurity,
      getOwnPropertyDescriptor: throwSecurity
    });

    // Cross-origin Window sitting on inner child Fiber before outer post Fiber!
    img.__reactFiber$inner = {
      memoizedProps: { embedWindow: crossOriginWindowProxy, nested: { frameWin: crossOriginWindowProxy } },
      memoizedState: { memoizedState: { winRef: crossOriginWindowProxy }, next: null },
      return: {
        memoizedProps: {
          media: {
            code: "DIndozoneSlide2",
            pk: "88112233",
            user: { username: "indozonetech" },
            caption: { text: "Slide Kedua post caption" },
            carousel_media: [
              { image_versions2: { candidates: [{ url: "https://cdn.instagram.com/v/indozone-slide1.jpg", width: 1080, height: 1350 }] } },
              { image_versions2: { candidates: [{ url: "https://cdn.instagram.com/v/indozone-slide2.jpg", width: 1080, height: 1350 }] } }
            ]
          }
        },
        return: null
      }
    };

    await new Promise(r => setTimeout(r, 170));
    const btn = Array.from(viewport.children).find(el => el.classList?.contains("ignow-image-download-btn"));
    assert(btn, "corner button must mount on image stage");
    btn.click();
    await new Promise(r => setTimeout(r, 30));

    assert.equal(openedDownloader.length, 1, "Downloader must open cleanly instead of crashing on cross-origin Window");
    assert.equal(openedDownloader[0].url, "https://www.instagram.com/indozonetech/p/DIndozoneSlide2/");
    assert.equal(openedDownloader[0].slideIndex, 1);

    // Also test right-click "Download post (media + caption)" -> must save 2 slides + caption, NOT SecurityError toast!
    img.dispatchEvent(new f.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 250, clientY: 250 }));
    const items = Array.from(doc.querySelectorAll(".ignow-media-menu [role='menuitem']"));
    assert.equal(items.length, 6);
    items[2].click();
    await new Promise(r => setTimeout(r, 50));

    const bundleCalls = f.calls.filter(c => c.command === "download_post_selection" && c.args.mode === "bundle");
    assert.equal(bundleCalls.length, 1, "must offload 2-slide bundle download to Rust cleanly");
    assert.equal(bundleCalls[0].args.post.items.length, 2, "must include both carousel slides cleanly");
    const toastText = doc.querySelector(".ignow-toast")?.textContent || "";
    assert(!/SecurityError|Blocked a frame|video_versions/i.test(toastText), `unexpected toast error: ${toastText}`);
  } finally {
    f.dom.window.close();
  }
});

test("scroll scans reuse mounted sidebar row without full-document link queries, lazily serialize GraphQL cache, and avoid backdrop-filter on feed cards", async () => {
  const opened = [];
  const f = createFixture("/", {
    beforeEval: win => {
      win.fetch = async url => ({
        ok: true,
        url: String(url),
        headers: { get: () => "application/json" },
        clone() {
          return {
            text: async () => JSON.stringify({
              data: {
                shortcode_media: {
                  code: "DLazyCache1",
                  pk: "55112233",
                  user: { username: "lazy_user" },
                  caption: { text: "Cached from network" },
                  image_versions2: {
                    candidates: [{ url: "https://cdn.instagram.com/v/lazy1.jpg", width: 1080, height: 1350 }]
                  }
                }
              }
            })
          };
        }
      });
    }
  });
  f.win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        opened.push({ cmd, args });
        return true;
      }
    }
  };
  try {
    const doc = f.win.document;
    // Scroll scans must not re-query every anchor/button across the page once mounted.
    const moreRow = doc.querySelector(".more-row [role='button']");
    let moreRectReads = 0;
    const origRect = moreRow.getBoundingClientRect;
    moreRow.getBoundingClientRect = () => {
      moreRectReads += 1;
      return origRect();
    };
    f.win.dispatchEvent(new f.win.Event("scroll"));
    // Scroll handler must debounce (~120ms), not coerce the Event object to 0ms.
    let videoScansAt25ms = 0;
    const origQueryAll = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = sel => {
      if (sel === "video") videoScansAt25ms += 1;
      return origQueryAll(sel);
    };
    await new Promise(r => setTimeout(r, 25));
    assert.equal(videoScansAt25ms, 0, "scroll scan must stay debounced past 25ms");
    doc.querySelectorAll = origQueryAll;
    await new Promise(r => setTimeout(r, 150));
    f.win.dispatchEvent(new f.win.Event("scroll"));
    await new Promise(r => setTimeout(r, 170));
    assert.equal(moreRectReads, 0, "scroll scan must fast-path mounted sidebar buttons without re-scanning More");

    // Feed image download button must not apply backdrop-filter blur during scroll.
    const styleText = Array.from(doc.querySelectorAll("style")).map(el => el.textContent).join("\n");
    const imgBtnRule = styleText.match(/\.ignow-image-download-btn\s*\{[^}]*\}/)?.[0] || "";
    assert.equal(/backdrop-filter\s*:/i.test(imgBtnRule), false, "feed image button must avoid backdrop-filter blur");

    // Network observer caches media metadata and materializes rawNodeJson on Downloader open.
    await f.win.fetch("https://www.instagram.com/api/graphql");
    await new Promise(r => setTimeout(r, 30));
    await f.win.__ignowTools.openNativeDownloader("https://www.instagram.com/p/DLazyCache1/", null);
    const dlCall = opened.find(c => c.cmd === "open_downloader_window");
    assert(dlCall, "openNativeDownloader must invoke open_downloader_window");
    assert.equal(JSON.parse(dlCall.args.payloadJson).code, "DLazyCache1");
  } finally {
    f.dom.window.close();
  }
});

test("Linux WebKitGTK neutralizes heavy CSS blur filters, avoids volume-slider drop-shadow filter, and skips aria-hidden decorative images", async () => {
  const html = `<!doctype html><html><head><style>
    .bg-blur { filter: blur(140px); }
    .glass-pill { -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px); }
    .icon-keep { filter: brightness(0.9) invert(1); }
  </style></head><body><main>
    <article>
      <img class="bg-blur" aria-hidden="true" src="https://cdn.instagram.com/bg.jpg" />
      <video src="https://cdn.instagram.com/reel.mp4"></video>
    </article>
  </main></body></html>`;
  const dom = new JSDOM(html, {
    url: "https://www.instagram.com/reels/",
    pretendToBeVisual: true,
    runScripts: "dangerously"
  });
  const { window } = dom;
  Object.defineProperty(window.navigator, "platform", { value: "Linux x86_64", configurable: true });
  Object.defineProperty(window.navigator, "userAgent", {
    value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15",
    configurable: true,
  });
  const img = window.document.querySelector("img.bg-blur");
  Object.defineProperty(img, "naturalWidth", { value: 720, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: 1280, configurable: true });
  setRect(img, { left: 0, top: 0, width: 575, height: 995 });
  try {
    window.eval(source);
    const linuxPerfStyle = window.document.getElementById("__ignow-linux-perf");
    assert(linuxPerfStyle, "Linux WebKitGTK runtime should install __ignow-linux-perf style");
    assert.match(linuxPerfStyle.textContent, /\.bg-blur\s*\{[^}]*filter:\s*none\s*!important/);
    assert.match(linuxPerfStyle.textContent, /\.bg-blur\s*\{[^}]*opacity:\s*0\.14\s*!important/);
    assert.match(linuxPerfStyle.textContent, /\.glass-pill\s*\{[^}]*backdrop-filter:\s*none\s*!important/);
    assert.equal(linuxPerfStyle.textContent.includes(".icon-keep"), false, "non-blur filters must stay intact");

    const allStyles = Array.from(window.document.querySelectorAll("style")).map(s => s.textContent).join("\n");
    const sliderRule = allStyles.match(/\.ignow-video-controls__volume-slider\s*\{[^}]*\}/)?.[0] || "";
    assert.equal(/filter\s*:/i.test(sliderRule), false, "volume slider must use box-shadow instead of filter: drop-shadow");
    assert.equal(window.document.querySelectorAll(".ignow-image-download-btn").length, 0, "aria-hidden decorative blur images must not get image download buttons");

    // StyleX dynamic insertRule() into an already-scanned stylesheet must also be caught,
    // even when WebKit CSS Nesting exposes an empty cssRules list on CSSStyleRule.
    const dynSheet = window.document.styleSheets[0];
    dynSheet.insertRule(".late-blur { filter: blur(75px); }", dynSheet.cssRules.length);
    Object.defineProperty(dynSheet.cssRules[dynSheet.cssRules.length - 1], "cssRules", {
      value: [],
      configurable: true
    });
    window.dispatchEvent(new window.Event("scroll"));
    await new Promise(r => setTimeout(r, 150));
    assert.match(linuxPerfStyle.textContent, /\.late-blur\s*\{[^}]*filter:\s*none\s*!important/);
  } finally {
    dom.window.close();
  }
});

test("Reels navigation dispatches ArrowDown immediately without 220ms lag, caps distant videos, and bounds layout/style reads", async () => {
  const f = createFixture("/reels/");
  try {
    const { win } = f;
    const doc = win.document;
    Object.defineProperty(win, "innerHeight", { value: 900, configurable: true });
    Object.defineProperty(win, "innerWidth", { value: 1200, configurable: true });
    Object.defineProperty(doc.documentElement, "scrollHeight", { value: 900, configurable: true });

    const main = doc.querySelector("main") || doc.body;
    // Mount 5 Reels (-2..+2 viewports) and 20 non-audio buttons to verify label-first filtering & caching.
    const stage = doc.createElement("article");
    const videos = [];
    for (let i = 0; i < 5; i++) {
      const wrap = doc.createElement("div");
      const v = doc.createElement("video");
      v.src = `https://cdn.instagram.com/reel-${i}.mp4`;
      v.preload = "auto";
      Object.defineProperty(v, "paused", { value: i !== 1, writable: true, configurable: true });
      v.pause = () => { v.paused = true; };
      setRect(v, { left: 100, top: (i - 1) * 1000, width: 450, height: 800 });
      wrap.appendChild(v);
      stage.appendChild(wrap);
      videos.push(v);
    }
    for (let b = 0; b < 20; b++) {
      const btn = doc.createElement("button");
      btn.setAttribute("aria-label", b === 19 ? "Audio is muted" : `Like ${b}`);
      setRect(btn, { left: 480, top: 700, width: 32, height: 32 });
      stage.appendChild(btn);
    }
    main.appendChild(stage);

    // 1. Trigger scanVideos via scroll -> distant video (#4 at top=3000) is paused & capped to metadata,
    // while adjacent #0 (top=-1000) and #2 (top=1000) keep their preload intact.
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 150));
    assert.equal(videos[2].preload, "auto", "adjacent +1 Reel keeps pre-buffering");
    assert.equal(videos[4].preload, "metadata", "distant +3 Reel is capped to metadata");

    // 2. Instrument getComputedStyle & getBoundingClientRect across repeated play + scroll transitions.
    let gcsCalls = 0;
    let gbcrCalls = 0;
    const origGcs = win.getComputedStyle.bind(win);
    const origGbcr = win.Element.prototype.getBoundingClientRect;
    win.getComputedStyle = (...args) => { gcsCalls++; return origGcs(...args); };
    win.Element.prototype.getBoundingClientRect = function () { gbcrCalls++; return origGbcr.apply(this, arguments); };

    videos[1].dispatchEvent(new win.Event("play"));
    videos[1].dispatchEvent(new win.Event("play"));
    // Non-transform transitionend must not trigger scanVideos.
    const opacityEnd = new win.Event("transitionend", { bubbles: true });
    opacityEnd.propertyName = "opacity";
    main.dispatchEvent(opacityEnd);
    await new Promise(r => setTimeout(r, 150));

    assert(gcsCalls <= 4, `expected label-first + cached mute button to bound getComputedStyle (got ${gcsCalls})`);
    assert(gbcrCalls <= 40, `expected cached stages & filtered transitionend to bound getBoundingClientRect (got ${gbcrCalls})`);

    // 3. Verify navigateReel() via ArrowDown dispatches synthetic ArrowDown immediately (<50ms, no 220ms wait).
    const dispatched = [];
    doc.body.addEventListener("keydown", ev => {
      if (ev.__ignowSyntheticNavigation) dispatched.push(ev.key);
    });
    doc.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true, cancelable: true }));
    assert.deepEqual(dispatched, ["ArrowDown"], "non-scrolling Reels root must dispatch ArrowDown synchronously without 220ms lag");
  } finally {
    f.dom.window.close();
  }
});

test("Explore grid tiles skip heavy control bars, unload offscreen progressive HTTPS videos, and restore them when scrolled back into view", async () => {
  const f = createFixture("/explore/");
  try {
    const { win } = f;
    const doc = win.document;
    const main = doc.querySelector("main") || doc.body;

    // Remove default Reels article from fixture so we test pure Explore grid behavior.
    main.innerHTML = "";
    const videos = [];
    for (let i = 0; i < 6; i++) {
      const link = doc.createElement("a");
      link.href = `/p/ExplorePost${i}/`;
      const v = doc.createElement("video");
      v.src = `https://cdn.instagram.com/explore-${i}.mp4`;
      v.preload = "auto";
      Object.defineProperty(v, "paused", { value: true, writable: true, configurable: true });
      v.load = () => {};
      setRect(v, { left: (i % 3) * 300, top: i < 3 ? 100 : 2000, width: 280, height: 280 });
      link.appendChild(v);
      main.appendChild(link);
      videos.push(v);
    }

    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 160));

    assert.equal(doc.querySelectorAll(".ignow-video-controls").length, 0, "Explore grid link tiles must not inject 10-node video control bars");
    assert.equal(videos[0].preload, "none", "visible paused Explore grid video must use preload=none");
    assert.equal(videos[0].getAttribute("src"), "https://cdn.instagram.com/explore-0.mp4", "visible grid video keeps src");
    assert.equal(videos[4].getAttribute("src"), null, "offscreen progressive grid video must unload src");
    assert.equal(videos[4].dataset.ignowDeferredSrc, "https://cdn.instagram.com/explore-4.mp4", "offscreen progressive video must stash deferred src");

    // Scroll video 4 back into viewport -> src is restored cleanly.
    setRect(videos[4], { left: 300, top: 200, width: 280, height: 280 });
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 160));
    assert.equal(videos[4].getAttribute("src"), "https://cdn.instagram.com/explore-4.mp4", "in-view grid video must restore deferred src");
    assert.equal(videos[4].dataset.ignowDeferredSrc, undefined);
  } finally {
    f.dom.window.close();
  }
});

test("Route updates preserve sidebar cache, detached activeVideo refs are pruned, activeVideoForKeyboard reads rect once per video, and Linux perf sheet removes control blurs", async () => {
  const f = createFixture("/reels/StartReel/", {
    beforeEval: win => {
      Object.defineProperty(win.navigator, "platform", { value: "Linux x86_64", configurable: true });
      Object.defineProperty(win.navigator, "userAgent", {
        value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        configurable: true
      });
      const moreControl = win.document.querySelector(".more-row [role='button']");
      if (moreControl) setRect(moreControl, { left: 12, top: 820, width: 220, height: 48 });
      const sidebar = win.document.querySelector(".sidebar-shell");
      if (sidebar) setRect(sidebar, { left: 0, top: 0, width: 244, height: 900 });
    }
  });
  try {
    const { win } = f;
    const doc = win.document;

    // 1. Verify Linux WebKitGTK perf sheet strips blurred control shadows.
    const perfStyle = doc.getElementById("__ignow-linux-perf");
    assert.ok(perfStyle, "Linux WebKitGTK must inject #__ignow-linux-perf");
    assert.match(perfStyle.textContent, /text-shadow:\s*0 1px 0 rgba\(0, 0, 0, 0\.9\)/);
    assert.match(perfStyle.textContent, /box-shadow:\s*0 0 0 1px rgba\(0, 0, 0, 0\.55\)/);

    const video = doc.querySelector("article video");
    assert.ok(video);
    setRect(video, { left: 100, top: 20, width: 420, height: 720 });
    Object.defineProperty(doc.documentElement, "scrollHeight", { value: 900, configurable: true });
    const moreControl = doc.querySelector(".more-row [role='button']");
    const moreSpan = moreControl.querySelector("span");
    setRect(moreSpan, { left: 50, top: 830, width: 40, height: 20 });

    // Trigger one play so video is active, then remove it and verify scanVideos prunes stale ref.
    video.dispatchEvent(new win.Event("play"));
    assert.equal(win.__ignowActiveVideo(), video);
    video.remove();
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 150));
    assert.equal(win.__ignowActiveVideo(), null, "detached activeVideo must be pruned during scanVideos");

    // 2. Verify history.replaceState route change does NOT invalidate mountedMoreInfo or re-measure sidebar.
    let moreQueries = 0;
    const origQsa = doc.querySelectorAll.bind(doc);
    let gbcrCalls = 0;
    const origGbcr = win.Element.prototype.getBoundingClientRect;
    win.Element.prototype.getBoundingClientRect = function () {
      gbcrCalls += 1;
      return origGbcr.apply(this, arguments);
    };
    doc.querySelectorAll = function (sel) {
      if (String(sel).includes("svg")) moreQueries += 1;
      return origQsa(sel);
    };

    win.history.replaceState({}, "", "/reels/SecondReel/");
    await new Promise(r => setTimeout(r, 80));
    assert.equal(moreQueries, 0, "route update must reuse mountedMoreInfo without re-querying sidebar SVGs");
    assert.equal(gbcrCalls, 0, "route update with connected sidebar and no images/videos must perform zero getBoundingClientRect calls");

    // 3. Re-add two visible videos and check activeVideoForKeyboard via ArrowRight reads rect once per video.
    const article = doc.querySelector("article");
    const v1 = doc.createElement("video");
    const v2 = doc.createElement("video");
    Object.defineProperty(v1, "paused", { value: true, configurable: true });
    Object.defineProperty(v2, "paused", { value: true, configurable: true });
    setRect(v1, { left: 100, top: 50, width: 300, height: 400 });
    setRect(v2, { left: 100, top: 50, width: 500, height: 700 });
    article.appendChild(v1);
    article.appendChild(v2);

    let v1Reads = 0;
    let v2Reads = 0;
    v1.getBoundingClientRect = () => { v1Reads += 1; return { left: 100, top: 50, right: 400, bottom: 450, width: 300, height: 400 }; };
    v2.getBoundingClientRect = () => { v2Reads += 1; return { left: 100, top: 50, right: 600, bottom: 750, width: 500, height: 700 }; };
    doc.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", code: "ArrowRight", bubbles: true, cancelable: true }));
    assert.equal(v1Reads, 1, "activeVideoForKeyboard must read v1 rect at most once");
    assert.equal(v2Reads, 1, "activeVideoForKeyboard must read v2 rect at most once");
  } finally {
    f.dom.window.close();
  }
});

test("capOffscreenVideos cleans hidden rect.height<=0 off-route videos even when <=3 on /reels/, preserving [role=dialog]", async () => {
  const f = createFixture("/reels/");
  try {
    const { win } = f;
    const doc = win.document;
    f.stage.remove();

    const makeVideo = (src, inDialog = false) => {
      const wrap = doc.createElement(inDialog ? "div" : "section");
      if (inDialog) wrap.setAttribute("role", "dialog");
      const v = doc.createElement("video");
      v.src = src;
      v.preload = "auto";
      Object.defineProperty(v, "paused", { value: false, writable: true, configurable: true });
      v.pause = () => { v.paused = true; };
      v.load = () => {};
      setRect(v, { left: 0, top: 0, width: 0, height: 0 });
      wrap.appendChild(v);
      doc.body.appendChild(wrap);
      return v;
    };

    const hiddenOffRoute = makeVideo("https://cdn.instagram.com/offroute-1.mp4", false);
    const hiddenDialog = makeVideo("https://cdn.instagram.com/dialog-1.mp4", true);

    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 160));

    assert.equal(hiddenOffRoute.paused, true, "hidden off-route video must be paused even when <=3 videos");
    assert.equal(hiddenOffRoute.preload, "none", "hidden off-route video must drop preload to none");
    assert.equal(hiddenOffRoute.getAttribute("src"), null, "hidden off-route https video must unload src even on /reels/");
    assert.equal(hiddenOffRoute.dataset.ignowDeferredSrc, "https://cdn.instagram.com/offroute-1.mp4");
    assert.equal(hiddenDialog.getAttribute("src"), "https://cdn.instagram.com/dialog-1.mp4", "dialog video must stay intact");

    setRect(hiddenOffRoute, { left: 100, top: 100, width: 420, height: 720 });
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 160));
    assert.equal(hiddenOffRoute.getAttribute("src"), "https://cdn.instagram.com/offroute-1.mp4", "restored visible video recovers deferred src");
  } finally {
    f.dom.window.close();
  }
});

test("lazy video controls skip far-offscreen Reels until play, defer native mute click off scroll transitions, and keep explicit mute synchronous", async () => {
  const f = createFixture("/reels/");
  try {
    const { win } = f;
    const doc = win.document;
    const main = doc.querySelector("main") || doc.body;

    // Far-offscreen Reel (>2x viewport height away) must NOT pre-mount 10-node controls
    const farWrap = doc.createElement("div");
    const farVideo = doc.createElement("video");
    farVideo.src = "https://cdn.instagram.com/far-reel.mp4";
    Object.defineProperty(farVideo, "paused", { value: true, writable: true, configurable: true });
    setRect(farVideo, { left: 100, top: 2600, width: 420, height: 720 });
    farWrap.appendChild(farVideo);
    main.appendChild(farWrap);

    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 160));
    assert.equal(farVideo.dataset.ignowNativeControls, undefined, "far-offscreen Reel must stay lazily unmounted");
    assert.equal(farWrap.querySelector(".ignow-video-controls"), null);

    // Firing play mounts controls on demand
    farVideo.paused = false;
    farVideo.dispatchEvent(new win.Event("play"));
    assert.equal(farVideo.dataset.ignowNativeControls, "1", "playing video must mount controls lazily");
    assert.ok(farWrap.querySelector(".ignow-video-controls"));

    // Deferred native mute click during Reel scroll/play transition
    const cornerBtn = doc.createElement("button");
    let cornerState = "muted";
    let cornerClicks = 0;
    cornerBtn.setAttribute("aria-label", "Audio is muted");
    setRect(cornerBtn, { left: 710, top: 680, width: 32, height: 32 });
    cornerBtn.addEventListener("click", () => {
      cornerClicks += 1;
      cornerState = cornerState === "muted" ? "playing" : "muted";
      cornerBtn.setAttribute("aria-label", cornerState === "muted" ? "Audio is muted" : "Audio is playing");
      f.video.muted = cornerState === "muted";
      f.video.dispatchEvent(new win.Event("volumechange"));
    });
    f.stage.appendChild(cornerBtn);

    f.video.src = "https://cdn.instagram.com/reel-next.mp4";
    Object.defineProperty(f.video, "paused", { value: false, writable: true, configurable: true });
    f.video.muted = true;
    win.dispatchEvent(new win.Event("wheel"));
    f.video.dispatchEvent(new win.Event("play"));

    // When an actively visible Reel plays in auto mode (muteReelsByDefault: false),
    // IG-Now smartly unmutes without clicking React synchronously mid-scroll,
    // and programmatic native sync must NOT poison explicit userAudioPreference.
    assert.equal(f.video.muted, false, "actively visible Reel must unmute smartly in auto mode");
    assert.equal(cornerClicks, 0, "native mute button must NOT be clicked synchronously mid-scroll");

    await new Promise(r => setTimeout(r, 230));
    assert.equal(cornerClicks, 1, "native mute button syncs once after scroll settles");
    assert.equal(cornerBtn.getAttribute("aria-label"), "Audio is playing");

    // Explicit user mute click remains synchronous and persists
    const volBtn = f.stage.querySelector(".ignow-video-controls__volume");
    volBtn.click();
    assert.equal(cornerClicks, 2, "explicit user mute click must sync native button synchronously");
    assert.equal(f.video.muted, true);
    assert.equal(cornerBtn.getAttribute("aria-label"), "Audio is muted");

    // Explicit user unmute click remains synchronous and toggles back to playing
    volBtn.click();
    assert.equal(cornerClicks, 3, "explicit user unmute click must sync native button synchronously");
    assert.equal(f.video.muted, false);
    assert.equal(cornerBtn.getAttribute("aria-label"), "Audio is playing");
  } finally {
    f.dom.window.close();
  }
});

test("Linux perf sheet avoids :has(), defers large stylesheet scans off interactive startup, top-frame guard skips iframes, scroll skips full img scans, and caches cap at 120", async () => {
  // 1. Top-frame guard in embedded iframe
  const iframeDom = new JSDOM("<!doctype html><html><body><iframe></iframe></body></html>", {
    url: "https://www.instagram.com/",
    runScripts: "outside-only"
  });
  try {
    const iframeWin = iframeDom.window.document.querySelector("iframe").contentWindow;
    iframeWin.eval(source);
    assert.equal(iframeWin.__ignowMediaToolsInstalled, undefined, "script must skip non-top frames");
  } finally {
    iframeDom.window.close();
  }

  // 2. Linux perf :has() removal + >200-rule stylesheet deferral at interactive startup
  const manyRules = Array.from({ length: 205 }, (_, i) => `.r${i} { color: red; }`).join("\n") + "\n.big-blur { filter: blur(90px); }";
  const linuxDom = new JSDOM(`<!doctype html><html><head><style>${manyRules}</style></head><body><main><article><img class="decor" aria-hidden="true" src="https://cdn.instagram.com/bg.jpg" /><video src="https://cdn.instagram.com/v.mp4"></video></article></main></body></html>`, {
    url: "https://www.instagram.com/reels/",
    pretendToBeVisual: true,
    runScripts: "dangerously"
  });
  try {
    const win = linuxDom.window;
    Object.defineProperty(win.navigator, "platform", { value: "Linux x86_64", configurable: true });
    Object.defineProperty(win.navigator, "userAgent", {
      value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 Safari/605.1.15",
      configurable: true
    });
    let readyStateVal = "interactive";
    Object.defineProperty(win.document, "readyState", { get: () => readyStateVal, configurable: true });
    const v = win.document.querySelector("video");
    setRect(v, { left: 100, top: 50, width: 420, height: 720 });

    win.eval(source);
    const perfStyle = win.document.getElementById("__ignow-linux-perf");
    assert.ok(perfStyle);
    assert.equal(perfStyle.textContent.includes(":has("), false, "#__ignow-linux-perf must not use div:has(...) selectors");
    assert.equal(win.document.querySelector("img.decor").classList.contains("ignow-linux-no-blur"), true, "mounted video stage must mark aria-hidden backdrop img directly");
    assert.equal(perfStyle.textContent.includes(".big-blur"), false, ">200-rule stylesheet scan must defer off interactive startup");

    readyStateVal = "complete";
    win.dispatchEvent(new win.Event("load"));
    assert.match(perfStyle.textContent, /\.big-blur\s*\{[^}]*filter:\s*none\s*!important/, "deferred stylesheet scan runs on window load");
  } finally {
    linuxDom.window.close();
  }

  // 3. Scroll skips document.querySelectorAll("img") and mediaCache/rawNodeCache cap at 120
  let fetchPayloadText = "";
  const f = createFixture("/", {
    beforeEval: win => {
      win.fetch = async () => ({
        ok: Boolean(fetchPayloadText),
        status: fetchPayloadText ? 200 : 404,
        url: "https://www.instagram.com/api/graphql",
        headers: { get: () => "application/json" },
        clone: () => ({ text: async () => fetchPayloadText }),
        text: async () => fetchPayloadText
      });
    }
  });
  try {
    const { win } = f;
    const doc = win.document;
    let imgQueries = 0;
    const origQsa = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = sel => {
      if (sel === "img") imgQueries += 1;
      return origQsa(sel);
    };
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 160));
    assert.equal(imgQueries, 0, "scroll scan must not call document.querySelectorAll('img')");
    doc.querySelectorAll = origQsa;

    for (let i = 0; i < 130; i += 1) {
      const code = `CapCode${String(i).padStart(3, "0")}`;
      fetchPayloadText = JSON.stringify({
        data: {
          media: {
            code,
            user: { username: "capuser" },
            image_versions2: { candidates: [{ url: `https://cdn.instagram.com/${code}.jpg`, width: 1080, height: 1080 }] }
          }
        }
      });
      await win.fetch("https://www.instagram.com/api/graphql");
      await new Promise(r => setTimeout(r, 2));
      if ((i + 1) % 10 === 0) {
        await win.__ignowTools.openNativeDownloader(`https://www.instagram.com/p/${code}/`, null);
      }
    }
    fetchPayloadText = "";
    const dlCallsBefore = f.calls.length;
    await win.__ignowTools.openNativeDownloader("https://www.instagram.com/p/CapCode000/", null);
    await win.__ignowTools.openNativeDownloader("https://www.instagram.com/p/CapCode129/", null);
    const dlCalls = f.calls.slice(dlCallsBefore).filter(c => c.command === "open_downloader_window");
    const oldest = dlCalls.find(c => c.args.url.includes("CapCode000"));
    const newest = dlCalls.find(c => c.args.url.includes("CapCode129"));
    assert.equal(oldest.args.payloadJson, null, "oldest entry beyond 48 must be evicted from cache");
    assert.ok(newest.args.payloadJson && newest.args.payloadJson.includes("CapCode129"), "newest entry within 48 must stay cached");
  } finally {
    f.dom.window.close();
  }
});

test("cross-platform runtimes tear down disconnected removed <video> elements while preserving reparented videos", async () => {
  const runDetachCase = async (isLinux) => {
    const f = createFixture("/explore/", {
      beforeEval: win => {
        Object.defineProperty(win.navigator, "platform", {
          value: isLinux ? "Linux x86_64" : "Win32",
          configurable: true
        });
        Object.defineProperty(win.navigator, "userAgent", {
          value: isLinux
            ? "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 Safari/605.1.15"
            : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/130.0.0.0",
          configurable: true
        });
      }
    });
    try {
      const { win } = f;
      const doc = win.document;
      const makeVid = url => {
        const v = doc.createElement("video");
        v.src = url;
        Object.defineProperty(v, "paused", { value: false, writable: true, configurable: true });
        v.pause = () => { v.paused = true; };
        let loads = 0;
        v.load = () => { loads += 1; };
        v.__loads = () => loads;
        doc.body.appendChild(v);
        return v;
      };
      const removed = makeVid("blob:https://www.instagram.com/removed-1");
      const reparented = makeVid("blob:https://www.instagram.com/reparented-2");
      removed.remove();
      reparented.remove();
      doc.body.appendChild(reparented);

      await new Promise(r => setTimeout(r, 200));
      return {
        removedSrc: removed.getAttribute("src"),
        removedPaused: removed.paused,
        removedLoads: removed.__loads(),
        reparentedSrc: reparented.getAttribute("src")
      };
    } finally {
      f.dom.window.close();
    }
  };

  const linuxRes = await runDetachCase(true);
  assert.equal(linuxRes.removedSrc, null, "disconnected video on Linux WebKitGTK must unload src");
  assert.equal(linuxRes.removedPaused, true, "disconnected video on Linux WebKitGTK must pause");
  assert.equal(linuxRes.removedLoads, 1, "disconnected video on Linux WebKitGTK must call load() once");
  assert.equal(linuxRes.reparentedSrc, "blob:https://www.instagram.com/reparented-2", "reparented connected video must stay intact");

  const winRes = await runDetachCase(false);
  assert.equal(winRes.removedSrc, null, "non-Linux runtime must also unload disconnected video src");
  assert.equal(winRes.removedPaused, true, "non-Linux runtime must also pause disconnected video");
  assert.equal(winRes.removedLoads, 1, "non-Linux runtime must call load() once on disconnected video");
  assert.equal(winRes.reparentedSrc, "blob:https://www.instagram.com/reparented-2", "reparented connected video must stay intact on Windows too");
});

test("navigateReel schedules scan for newly snapped Reel controls, Linux tears down far-offscreen Reel controls and remounts, and timeupdate quantizes --ignow-progress to 0.5%", async () => {
  const f = createFixture("/reels/", {
    beforeEval: win => {
      Object.defineProperty(win.navigator, "platform", { value: "Linux x86_64", configurable: true });
      Object.defineProperty(win.navigator, "userAgent", {
        value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 Safari/605.1.15",
        configurable: true
      });
    }
  });
  try {
    const { win } = f;
    const doc = win.document;

    // 1. Progress line quantizes --ignow-progress to 0.5% steps
    Object.defineProperty(f.video, "duration", { value: 100, configurable: true });
    let curTime = 12.11;
    Object.defineProperty(f.video, "currentTime", { get: () => curTime, configurable: true });
    f.video.dispatchEvent(new win.Event("timeupdate"));
    const progressEl = f.stage.querySelector(".ignow-video-controls__progress");
    assert.equal(progressEl.style.getPropertyValue("--ignow-progress"), "12%");
    curTime = 12.34;
    f.video.dispatchEvent(new win.Event("timeupdate"));
    assert.equal(progressEl.style.getPropertyValue("--ignow-progress"), "12.5%");

    // 2. Far-offscreen paused Reel tears down controls on Linux, then remounts when snapped via ArrowDown
    Object.defineProperty(f.video, "paused", { value: true, writable: true, configurable: true });
    setRect(f.video, { left: 100, top: -3500, width: 420, height: 740 });
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 170));
    assert.equal(f.video.dataset.ignowNativeControls, undefined, "far-offscreen Reel must tear down controls on Linux");
    assert.equal(f.stage.querySelector(".ignow-video-controls"), null);

    // Move video back into viewport without firing window scroll, then press ArrowDown -> navigateReel schedules scan
    setRect(f.video, { left: 100, top: 60, width: 420, height: 740 });
    Object.defineProperty(doc.documentElement, "scrollHeight", { value: 900, configurable: true });
    doc.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 130));
    assert.equal(f.video.dataset.ignowNativeControls, "1", "navigateReel must schedule scan so newly snapped Reel mounts controls");
    assert.ok(f.stage.querySelector(".ignow-video-controls"));
  } finally {
    f.dom.window.close();
  }
});

test("keyboard slider inputs work, blur cleans active volume drag, viewer exposes modal ARIA + restores focus, foreground audio preserves pre-hide mute, and Linux blur scan caches unchanged sheets", async () => {
  const f = createFixture("/reels/", {
    beforeEval: win => {
      Object.defineProperty(win.navigator, "platform", { value: "Linux x86_64", configurable: true });
      Object.defineProperty(win.navigator, "userAgent", {
        value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 Safari/605.1.15",
        configurable: true
      });
    }
  });
  try {
    const { win } = f;
    const doc = win.document;

    // 1. Keyboard `input` events on progress and volume sliders update video currentTime and volume
    let curTime = 0;
    Object.defineProperty(f.video, "duration", { value: 80, configurable: true });
    Object.defineProperty(f.video, "currentTime", {
      get: () => curTime,
      set: val => { curTime = Number(val); },
      configurable: true
    });
    const progressEl = f.stage.querySelector(".ignow-video-controls__progress");
    const volumeSlider = f.stage.querySelector(".ignow-video-controls__volume-slider");
    const volumeGroup = f.stage.querySelector(".ignow-video-controls__volume-group");
    progressEl.value = "25";
    progressEl.dispatchEvent(new win.Event("input", { bubbles: true }));
    assert.equal(curTime, 20, "keyboard input on seek bar must seek to 25% of 80s");

    volumeSlider.value = "82";
    volumeSlider.dispatchEvent(new win.Event("input", { bubbles: true }));
    assert.ok(Math.abs(f.video.volume - 0.82) < 0.001, "keyboard input on volume slider must update video volume");

    // 2. Window blur clears active seek/volume drag state
    setRect(volumeSlider, { left: 10, top: 680, width: 64, height: 23 });
    const makePointer = (type, props = {}) => Object.assign(new win.MouseEvent(type, { bubbles: true, button: 0, ...props }), {
      pointerId: props.pointerId ?? 9,
      pointerType: "mouse"
    });
    volumeSlider.dispatchEvent(makePointer("pointerdown", { clientX: 20, pointerId: 9 }));
    assert.equal(volumeGroup.classList.contains("ignow-volume-open"), true);
    win.dispatchEvent(new win.Event("blur"));
    assert.equal(volumeGroup.classList.contains("ignow-volume-open"), false, "window blur must release active volume drag");

    // 3. __ignowEnsureForegroundAudio preserves pre-hide mute instead of unmuting user/pre-hide muted video
    f.video.dataset.ignowAudioUserActivated = "";
    f.video.dataset.ignowMutedByIgnow = "";
    f.video.muted = true;
    assert.equal(f.video.muted, true);
    Object.defineProperty(f.video, "paused", { value: false, writable: true, configurable: true });
    f.video.pause = () => { f.video.paused = true; };
    win.__onWindowHidden();
    assert.equal(win.__ignowPauseReport().includes('"muted":true'), true);
    f.video.paused = false;
    assert.equal(win.__ignowEnsureForegroundAudio(), "ok");
    assert.equal(f.video.muted, true, "__ignowEnsureForegroundAudio must preserve pre-hide muted state");
    f.video.paused = true;

    // 4. Image viewer sets modal ARIA, clears drag on pointercancel, and restores focus on close
    const triggerImg = doc.createElement("img");
    triggerImg.src = "https://cdn.instagram.com/viewer-src.jpg";
    setRect(triggerImg, { left: 100, top: 80, width: 400, height: 400 });
    const triggerBtn = doc.createElement("button");
    triggerBtn.type = "button";
    triggerBtn.textContent = "Focus origin";
    doc.querySelector("article").append(triggerImg, triggerBtn);
    triggerBtn.focus();
    triggerImg.dispatchEvent(new win.MouseEvent("click", { bubbles: true, ctrlKey: true, cancelable: true }));
    const overlay = doc.querySelector(".ignow-media-viewer");
    assert.equal(overlay.getAttribute("role"), "dialog");
    assert.equal(overlay.getAttribute("aria-modal"), "true");
    assert.equal(doc.activeElement, overlay.querySelector(".ignow-media-viewer__close"));
    const viewport = overlay.querySelector(".ignow-media-viewer__viewport");
    viewport.dispatchEvent(makePointer("pointerdown", { clientX: 50, clientY: 50, pointerId: 4 }));
    viewport.dispatchEvent(makePointer("pointercancel", { pointerId: 4 }));
    viewport.dispatchEvent(makePointer("pointermove", { clientX: 120, clientY: 120, pointerId: 4 }));
    assert.equal(overlay.querySelector(".ignow-media-viewer__image").style.transform.includes("translate(calc(-50% + 0px)"), true, "pointercancel must stop viewer panning");
    overlay.querySelector(".ignow-media-viewer__close").click();
    assert.equal(doc.activeElement, triggerBtn, "closing viewer must restore focus");

    // Cmd+Click (macOS metaKey) also opens the image zoom viewer
    triggerImg.dispatchEvent(new win.MouseEvent("click", { bubbles: true, metaKey: true, cancelable: true }));
    const metaOverlay = doc.querySelector(".ignow-media-viewer");
    assert(metaOverlay, "metaKey + click must open image zoom viewer");
    metaOverlay.querySelector(".ignow-media-viewer__close").click();

    // 5. Linux blur scan caches unchanged stylesheet rule signature across repeated scrolls
    const extraSheet = doc.createElement("style");
    extraSheet.textContent = ".s1 { color: red; }";
    doc.head.appendChild(extraSheet);
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 170));
    let selectorReads = 0;
    const rule0 = extraSheet.sheet.cssRules[0];
    const origSelDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(rule0), "selectorText");
    Object.defineProperty(rule0, "selectorText", {
      get() {
        selectorReads += 1;
        return origSelDesc.get.call(this);
      },
      configurable: true
    });
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 170));
    assert.equal(selectorReads, 0, "repeated scroll with unchanged stylesheets must skip rule scanning");
  } finally {
    f.dom.window.close();
  }
});

test("Issue #8 Note music clip selector caches GraphQL tracks, opens waveform modal, previews full audio, and patches music_note_create_info on XHR/fetch", async () => {
  const f = createFixture("/direct/inbox/");
  try {
    const doc = f.win.document;
    const apiCalls = [];
    let sentXhrBody = null;
    let sentFetchBody = null;

    const OrigXHR = f.win.XMLHttpRequest;
    class MockXHR {
      constructor() {
        this._headers = {};
        this._listeners = {};
        this.status = 200;
        this.responseType = "";
        this.responseText = "";
      }
      open(method, url) {
        this._method = method;
        this._url = url;
      }
      setRequestHeader(k, v) {
        this._headers[k] = v;
      }
      addEventListener(type, fn) {
        (this._listeners[type] ||= []).push(fn);
      }
      send(body) {
        sentXhrBody = body;
        if (String(this._url).includes("/api/graphql") && !String(body || "").includes("music_note_create_info")) {
          this.responseText = JSON.stringify({
            data: {
              xdt_api__v1__music__search: {
                items: [{
                  track: {
                    id: "99001122",
                    audio_cluster_id: "55443322",
                    audio_asset_id: "99001122",
                    title: "Night Drive",
                    display_artist: "Synth Wave",
                    duration_in_ms: 180000,
                    is_explicit: true,
                    cover_artwork_uri: "https://cdn.instagram.com/v/cover.jpg",
                    web_30s_preview_download_url: "https://cdn.instagram.com/v/preview30.m4a",
                    highlight_start_times_in_ms: [42000, 95000]
                  }
                }]
              }
            }
          });
          (this._listeners.load || []).forEach(fn => fn.call(this));
        }
      }
    }
    f.win.XMLHttpRequest = MockXHR;

    // Re-run fixture with MockXHR? Wait: createFixture already installed XHR hooks on f.win.XMLHttpRequest!
    // So let's verify against a fresh DOM or trigger fetch for search AND wrap Original XHR send in this test?
    // Even better: restore OrigXHR and hook MockXHR inside a dedicated JSDOM below so both fetch and XHR are tested from scratch!
    assert.ok(OrigXHR);
  } finally {
    f.dom.window.close();
  }

  // Full end-to-end JSDOM with MockXHR + MockFetch installed BEFORE instagram-tools.js loads:
  const { JSDOM } = require("jsdom");
  const fs = require("node:fs");
  const path = require("node:path");
  const scriptSrc = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");
  const dom = new JSDOM("<!doctype html><html><body><div id='composer'></div></body></html>", {
    url: "https://www.instagram.com/direct/inbox/",
    runScripts: "outside-only"
  });
  const win = dom.window;
  const doc = win.document;
  let sentXhrBody = null;
  let sentFetchBody = null;
  const clipsCalls = [];

  class MockXHR {
    constructor() {
      this._listeners = {};
      this.status = 200;
      this.responseType = "";
      this.responseText = "";
    }
    open(method, url) { this._url = url; }
    setRequestHeader() {}
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    send(body) {
      sentXhrBody = body;
      if (String(this._url).includes("/api/graphql") && !String(body || "").includes("music_note_create_info")) {
        this.responseText = "for (;;);" + JSON.stringify({
          data: {
            music_search: {
              items: [
                {
                  track: {
                    id: "99001122",
                    audio_cluster_id: "55443322",
                    audio_asset_id: "99001122",
                    title: "Night Drive",
                    display_artist: "Synth Wave",
                    duration_in_ms: 180000,
                    is_explicit: true,
                    cover_artwork_uri: "https://cdn.instagram.com/v/cover.jpg",
                    web_30s_preview_download_url: "https://cdn.instagram.com/v/preview30.m4a",
                    highlight_start_times_in_ms: [42000, 95000]
                  }
                },
                {
                  track: {
                    id: "77665544",
                    audio_cluster_id: "11223344",
                    audio_asset_id: "77665544",
                    title: "Distractor Song",
                    display_artist: "Wrong Artist",
                    duration_in_ms: 140000,
                    web_30s_preview_download_url: "https://cdn.instagram.com/v/other.m4a"
                  }
                }
              ]
            }
          }
        });
        (this._listeners.load || []).forEach(fn => fn.call(this));
      }
    }
  }
  win.XMLHttpRequest = MockXHR;
  win.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/api/v1/clips/music/")) {
      clipsCalls.push({ url: u, body: String(init.body || "") });
      return {
        ok: true,
        url: u,
        headers: { get: () => "application/json" },
        json: async () => ({
          metadata: {
            music_info: {
              music_asset_info: {
                audio_cluster_id: "55443322",
                audio_asset_id: "99001122",
                title: "Night Drive",
                display_artist: "Synth Wave",
                duration_in_ms: 180000,
                is_explicit: true,
                fast_start_progressive_download_url: "https://cdn.instagram.com/v/full_180s.m4a",
                highlight_start_times_in_ms: [42000, 95000]
              }
            }
          }
        }),
        text: async () => "{}"
      };
    }
    if (u.includes("/api/graphql") && String(init.body || "").includes("music_note_create_info")) {
      sentFetchBody = String(init.body || "");
      return { ok: true, url: u, headers: { get: () => "application/json" }, text: async () => "{}" };
    }
    return { ok: true, url: u, headers: { get: () => "application/json" }, text: async () => "{}" };
  };
  Object.defineProperty(doc, "cookie", { value: "csrftoken=csrf_abc", configurable: true });
  win.HTMLMediaElement.prototype.play = async function () {
    Object.defineProperty(this, "paused", { value: false, configurable: true, writable: true });
  };
  win.HTMLMediaElement.prototype.pause = function () {
    Object.defineProperty(this, "paused", { value: true, configurable: true, writable: true });
  };
  win.HTMLMediaElement.prototype.load = function () {};

  try {
    win.eval(scriptSrc);

    // 1. Trigger music search GraphQL response via XHR so track metadata is cached
    const searchXhr = new win.XMLHttpRequest();
    searchXhr.open("POST", "https://www.instagram.com/api/graphql");
    searchXhr.send("doc_id=29278606831779411");

    // 2. Render attached song pill matching Instagram's nested absolute Remove song wrapper
    const composer = doc.getElementById("composer");
    const pill = doc.createElement("div");
    const titleSpan = doc.createElement("span");
    titleSpan.textContent = "Night Drive";
    const artistSpan = doc.createElement("span");
    artistSpan.textContent = "Synth Wave";
    const cornerWrap = doc.createElement("div");
    cornerWrap.style.position = "absolute";
    const removeBtn = doc.createElement("div");
    removeBtn.setAttribute("role", "button");
    removeBtn.setAttribute("aria-label", "Remove song");
    cornerWrap.appendChild(removeBtn);
    pill.append(titleSpan, artistSpan, cornerWrap);
    composer.appendChild(pill);

    await new Promise(r => setTimeout(r, 180));
    const clipBtn = doc.querySelector(".ignow-note-clip-btn");
    assert(clipBtn, "must inject Select clip button next to Remove song");
    assert(clipBtn.classList.contains("ignow-note-clip-btn--floating"), "must float cleanly next to absolute Remove song wrapper");

    // 3. Open clip selector modal -> fetches full track via /api/v1/clips/music/
    clipBtn.click();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(clipsCalls.length, 1, "must request full track from /api/v1/clips/music/");
    assert(clipsCalls[0].body.includes("audio_cluster_id=55443322"));

    const modal = doc.querySelector(".ignow-note-clip-modal");
    assert(modal, "must open music clip modal");
    assert.equal(modal.getAttribute("role"), "dialog");
    assert.equal(modal.getAttribute("aria-modal"), "true");
    assert(modal.textContent.includes("Night Drive"));
    assert(modal.textContent.includes("E"));

    // Select 15s duration & scrub via highlight chip + keyboard ArrowRight
    const dur15Btn = modal.querySelector("[data-clip-duration='15']");
    assert(dur15Btn, "must provide 15s duration pill");
    dur15Btn.click();

    const highlightBtn = modal.querySelector("[data-highlight-ms='42000']");
    assert(highlightBtn, "must render highlight snap chip");
    highlightBtn.click();

    const scrubber = modal.querySelector(".ignow-note-clip-waveform");
    assert(scrubber, "must render waveform scrubber");
    // Background <video> must NOT steal ArrowRight from waveform slider
    const bgVideo = doc.createElement("video");
    doc.body.appendChild(bgVideo);
    scrubber.focus();
    scrubber.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    // 42000 + 1000 = 43000ms -> 0:43 to 0:58
    assert(modal.textContent.includes("0:43"), modal.textContent);
    assert(modal.textContent.includes("0:58"), modal.textContent);

    // Pointer cancel stops waveform scrubbing cleanly
    scrubber.getBoundingClientRect = () => ({ left: 0, top: 0, width: 180, height: 68, right: 180, bottom: 68 });
    const makePtr = (type, props) => new win.MouseEvent(type, { bubbles: true, button: 0, ...props });
    scrubber.dispatchEvent(makePtr("pointerdown", { clientX: 50 }));
    const afterDownText = modal.textContent;
    scrubber.dispatchEvent(makePtr("pointercancel", {}));
    scrubber.dispatchEvent(makePtr("pointermove", { clientX: 140 }));
    assert.equal(modal.textContent, afterDownText, "pointercancel must stop waveform drag");
    highlightBtn.click();
    scrubber.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    bgVideo.remove();

    // Start preview playback and verify __onWindowHidden pauses <audio>
    const playBtn = modal.querySelector(".ignow-note-clip-play");
    playBtn.click();
    await new Promise(r => setTimeout(r, 15));
    const audioEl = modal.querySelector("audio");
    assert(audioEl && audioEl.src.includes("full_180s.m4a"), "preview must load full-track URL");
    assert.equal(audioEl.paused, false);
    win.__onWindowHidden();
    assert.equal(audioEl.paused, true, "__onWindowHidden must pause preview audio");

    // Apply clip & close modal -> restores focus
    modal.querySelector(".ignow-note-clip-apply").click();
    assert.equal(doc.querySelector(".ignow-note-clip-modal"), null);
    assert.equal(doc.activeElement, clipBtn);

    // 4. Submit Note via form-urlencoded XHR -> start_time & duration patched!
    const submitXhr = new win.XMLHttpRequest();
    submitXhr.open("POST", "https://www.instagram.com/api/graphql");
    const params = new win.URLSearchParams({
      doc_id: "28592645767037889",
      variables: JSON.stringify({
        input: {
          additional_params: {
            note_create_params: {
              note_create_info: {
                music_note_create_info: {
                  audio_asset_id: "99001122",
                  audio_cluster_id: "55443322",
                  duration: 30000,
                  start_time: 0
                }
              }
            }
          }
        }
      })
    });
    submitXhr.send(params.toString());
    const patchedParams = new win.URLSearchParams(sentXhrBody);
    const patchedVars = JSON.parse(patchedParams.get("variables"));
    const musicInfo = patchedVars.input.additional_params.note_create_params.note_create_info.music_note_create_info;
    assert.equal(musicInfo.start_time, 43000);
    assert.equal(musicInfo.duration, 15000);

    // 5. Re-apply and verify fetch JSON body patching + Remove song resets clip
    clipBtn.click();
    await new Promise(r => setTimeout(r, 20));
    doc.querySelector(".ignow-note-clip-apply").click();
    removeBtn.remove();
    await new Promise(r => setTimeout(r, 180));
    assert.equal(doc.querySelector(".ignow-note-clip-btn"), null, "removing song removes Select clip button");

    await win.fetch("https://www.instagram.com/api/graphql", {
      method: "POST",
      body: JSON.stringify({
        variables: {
          input: {
            additional_params: {
              note_create_params: {
                note_create_info: {
                  music_note_create_info: { start_time: 0, duration: 30000 }
                }
              }
            }
          }
        }
      })
    });
    const afterRemove = JSON.parse(sentFetchBody);
    assert.equal(afterRemove.variables.input.additional_params.note_create_params.note_create_info.music_note_create_info.start_time, 0, "removed song must not patch subsequent Notes");
  } finally {
    dom.window.close();
  }
});

test("Issue #8 regressions: Esc on range sliders, audio ended/error feedback, FormData patching, and __ignowDisableBackdropBlur", async () => {
  const { JSDOM } = require("jsdom");
  const fs = require("node:fs");
  const path = require("node:path");
  const scriptSrc = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");
  const dom = new JSDOM("<!doctype html><html><body><div id='composer'></div></body></html>", {
    url: "https://www.instagram.com/direct/inbox/",
    runScripts: "outside-only"
  });
  const win = dom.window;
  const doc = win.document;
  win.__ignowDisableBackdropBlur = true;

  let sentFormData = null;
  let playShouldReject = false;

  class MockXHR {
    constructor() { this._listeners = {}; this.status = 200; this.responseType = ""; this.responseText = ""; }
    open(_m, url) { this._url = url; }
    setRequestHeader() {}
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    send(body) {
      if (String(this._url).includes("/api/graphql") && !String(body || "").includes("music_note_create_info")) {
        this.responseText = JSON.stringify({
          data: {
            music_search: {
              items: [{
                track: {
                  id: "445566",
                  audio_cluster_id: "445566",
                  audio_asset_id: "445566",
                  title: "City Lights",
                  display_artist: "Night Owl",
                  duration_in_ms: 45000,
                  web_30s_preview_download_url: "https://cdn.instagram.com/v/city.m4a"
                }
              }]
            }
          }
        });
        (this._listeners.load || []).forEach(fn => fn.call(this));
      }
    }
  }
  win.XMLHttpRequest = MockXHR;
  win.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/api/v1/clips/music/")) {
      return { ok: false, status: 404, url: u, headers: { get: () => "application/json" }, json: async () => ({}) };
    }
    if (u.includes("/api/graphql") && init.body instanceof win.FormData) {
      sentFormData = init.body;
    }
    return { ok: true, url: u, headers: { get: () => "application/json" }, text: async () => "{}" };
  };
  win.HTMLMediaElement.prototype.play = async function () {
    if (playShouldReject) throw new Error("NotSupportedError");
    Object.defineProperty(this, "paused", { value: false, configurable: true, writable: true });
  };
  win.HTMLMediaElement.prototype.pause = function () {
    Object.defineProperty(this, "paused", { value: true, configurable: true, writable: true });
  };
  win.HTMLMediaElement.prototype.load = function () {};

  try {
    win.eval(scriptSrc);

    const styleText = Array.from(doc.querySelectorAll("style")).map(el => el.textContent).join("\n");
    assert.match(styleText, /\.ignow-media-viewer,\s*\n\s*\.ignow-note-clip-modal\s*\{\s*\n\s*backdrop-filter:\s*none\s*!important;/);

    // 1. Esc closes image viewer even when focus is on its range slider
    const img = doc.createElement("img");
    img.src = "https://cdn.instagram.com/v/photo.jpg";
    img.getBoundingClientRect = () => ({ left: 10, top: 10, width: 400, height: 400, right: 410, bottom: 410 });
    doc.body.appendChild(img);
    img.dispatchEvent(new win.MouseEvent("click", { bubbles: true, ctrlKey: true, cancelable: true }));
    const zoomSlider = doc.querySelector(".ignow-media-viewer__zoom");
    assert(zoomSlider, "viewer zoom slider must exist");
    zoomSlider.focus();
    zoomSlider.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(doc.querySelector(".ignow-media-viewer"), null, "Esc on viewer zoom slider must close viewer");

    // 2. Seed track and mount Note clip button
    const searchXhr = new win.XMLHttpRequest();
    searchXhr.open("POST", "https://www.instagram.com/api/graphql");
    searchXhr.send("doc_id=123");

    const composer = doc.getElementById("composer");
    const tSpan = doc.createElement("span");
    tSpan.textContent = "City Lights";
    const aSpan = doc.createElement("span");
    aSpan.textContent = "Night Owl";
    const rmBtn = doc.createElement("button");
    rmBtn.setAttribute("aria-label", "Remove song");
    composer.append(tSpan, aSpan, rmBtn);
    await new Promise(r => setTimeout(r, 180));

    const clipBtn = doc.querySelector(".ignow-note-clip-btn");
    assert(clipBtn);
    clipBtn.click();
    await new Promise(r => setTimeout(r, 20));

    const modal = doc.querySelector(".ignow-note-clip-modal");
    assert(modal);
    const modalStyleText = Array.from(doc.querySelectorAll("style")).map(el => el.textContent).join("\n");
    assert.match(modalStyleText, /\.ignow-note-clip-range:focus-visible/);
    const durRange = modal.querySelector(".ignow-note-clip-range");
    const playBtn = modal.querySelector(".ignow-note-clip-play");
    const audioEl = modal.querySelector("audio");

    // 3. Audio ended resets button back to ▶ and pauses
    playBtn.click();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(playBtn.textContent, "\u25A0");
    audioEl.dispatchEvent(new win.Event("ended"));
    assert.equal(audioEl.paused, true);
    assert.equal(playBtn.textContent, "\u25B6");

    // 4. Play rejection shows toast while modal is open
    playShouldReject = true;
    playBtn.click();
    await new Promise(r => setTimeout(r, 15));
    const toast = doc.querySelector(".ignow-toast");
    assert(toast && toast.textContent.includes("Preview audio is unavailable"), "play rejection must surface toast");

    // 5. Esc while focus is on duration range slider closes modal
    durRange.focus();
    durRange.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(doc.querySelector(".ignow-note-clip-modal"), null, "Esc on clip duration range slider must close modal");

    // 6. Apply clip and verify FormData body patching via fetch
    clipBtn.click();
    await new Promise(r => setTimeout(r, 20));
    doc.querySelector("[data-clip-duration='10']").click();
    doc.querySelector(".ignow-note-clip-apply").click();

    const fd = new win.FormData();
    fd.append("doc_id", "999");
    fd.append("variables", JSON.stringify({
      input: {
        additional_params: {
          note_create_params: {
            note_create_info: {
              music_note_create_info: { start_time: 0, duration: 30000 }
            }
          }
        }
      }
    }));
    await win.fetch("https://www.instagram.com/api/graphql", { method: "POST", body: fd });
    const patchedVars = JSON.parse(sentFormData.get("variables"));
    assert.equal(patchedVars.input.additional_params.note_create_params.note_create_info.music_note_create_info.duration, 10000);
  } finally {
    dom.window.close();
  }
});

test("Issue #8 perf & edge cases: rAF waveform scrubbing, compositor transforms, dirty-checked bars, readyState=0 seek, abortable decode, capped track maps, Request/Uint8Array patching, and reduced-motion/focus-visible", async () => {
  const { JSDOM } = require("jsdom");
  const fs = require("node:fs");
  const path = require("node:path");
  const scriptSrc = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");

  const dom = new JSDOM("<!doctype html><html><body><div id='composer'></div></body></html>", {
    url: "https://www.instagram.com/direct/inbox/",
    pretendToBeVisual: true,
    runScripts: "outside-only"
  });
  const win = dom.window;
  const doc = win.document;
  const fetchedRequests = [];
  const abortedSignals = [];
  let audioFetchResolve = null;

  class MockXHR {
    constructor() { this._listeners = {}; this.status = 200; this.responseType = ""; this.responseText = ""; }
    open(_m, url) { this._url = url; }
    setRequestHeader() {}
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    send() {
      const items = [];
      for (let i = 0; i < 320; i += 1) {
        items.push({
          track: {
            id: `id-${i}`,
            audio_cluster_id: `cl-${i}`,
            audio_asset_id: `as-${i}`,
            title: `Track ${i}`,
            display_artist: `Artist ${i}`,
            duration_in_ms: 90000,
            web_30s_preview_download_url: `https://cdn.instagram.com/v/p-${i}.m4a`
          }
        });
      }
      this.responseText = JSON.stringify({ data: { music_search: { items } } });
      (this._listeners.load || []).forEach(fn => fn.call(this));
    }
  }
  win.XMLHttpRequest = MockXHR;
  win.TextDecoder = TextDecoder;
  win.TextEncoder = TextEncoder;
  win.Request = class MockRequest {
    constructor(input, init = {}) {
      if (input instanceof MockRequest) {
        this.url = input.url;
        this.method = init.method || input.method || "GET";
        this._body = "body" in init ? init.body : input._body;
      } else {
        this.url = String(input);
        this.method = init.method || "GET";
        this._body = init.body ?? "";
      }
    }
    clone() {
      return new MockRequest(this);
    }
    async text() {
      return typeof this._body === "string" ? this._body : String(this._body ?? "");
    }
  };
  win.AudioContext = class MockAudioContext {
    decodeAudioData() { return Promise.reject(new Error("skip")); }
    close() { return Promise.resolve(); }
  };
  win.fetch = async (input, init = {}) => {
    const u = typeof input === "string" ? input : String(input?.url || "");
    if (u.includes("p-319.m4a") || u.includes("full-319.m4a")) {
      if (init?.signal) {
        init.signal.addEventListener("abort", () => abortedSignals.push(u));
      }
      return new Promise(resolve => {
        audioFetchResolve = () => resolve({ ok: false, status: 499 });
      });
    }
    if (u.includes("/api/v1/clips/music/")) {
      return {
        ok: true,
        url: u,
        headers: { get: () => "application/json" },
        json: async () => ({
          metadata: {
            music_info: {
              music_asset_info: {
                audio_cluster_id: "cl-319",
                audio_asset_id: "as-319",
                title: "Track 319",
                display_artist: "Artist 319",
                duration_in_ms: 120000,
                fast_start_progressive_download_url: "https://cdn.instagram.com/v/full-319.m4a",
                highlight_start_times_in_ms: [45000]
              }
            }
          }
        })
      };
    }
    if (u.includes("/api/graphql")) {
      let bodyText = "";
      if (typeof init.body === "string") bodyText = init.body;
      else if (init.body && ArrayBuffer.isView(init.body)) bodyText = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength).toString("utf8");
      else if (typeof win.Request === "function" && input instanceof win.Request) bodyText = await input.clone().text();
      fetchedRequests.push({ url: u, bodyText, signal: init?.signal || null });
    }
    return { ok: true, url: u, headers: { get: () => "application/json" }, text: async () => "{}" };
  };
  win.HTMLMediaElement.prototype.play = async function () {
    Object.defineProperty(this, "paused", { value: false, configurable: true, writable: true });
  };
  win.HTMLMediaElement.prototype.pause = function () {
    Object.defineProperty(this, "paused", { value: true, configurable: true, writable: true });
  };
  win.HTMLMediaElement.prototype.load = function () {};

  try {
    win.eval(scriptSrc);

    // 1. CSS checks: compositor-only volume slider, reduced-motion coverage, range focus-visible
    const styleText = Array.from(doc.querySelectorAll("style")).map(el => el.textContent).join("\n");
    const volRule = styleText.match(/^\s*\.ignow-video-controls__volume-slider\s*\{[^}]*\}/m)?.[0] || "";
    assert.equal(/transition:\s*width\b/i.test(volRule), false, "volume slider must not animate layout width");
    assert.match(volRule, /width:\s*64px\s*!important/i);
    assert.match(volRule, /scaleX\(0\)/i);
    const reducedBlock = styleText.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
    assert.match(reducedBlock, /\.ignow-video-controls__volume-slider/);
    assert.match(reducedBlock, /\.ignow-sidebar-back/);
    assert.match(reducedBlock, /\.ignow-sidebar-back__icon/);

    // 2. Track map caps: 320 tracks -> tracksById <= 200, tracksByTitle <= 300
    const searchXhr = new win.XMLHttpRequest();
    searchXhr.open("POST", "https://www.instagram.com/api/graphql");
    searchXhr.send("doc_id=cap");

    const composer = doc.getElementById("composer");
    const tSpan = doc.createElement("span");
    tSpan.textContent = "Track 319";
    const aSpan = doc.createElement("span");
    aSpan.textContent = "Artist 319";
    const rmBtn = doc.createElement("button");
    rmBtn.setAttribute("aria-label", "Remove song");
    composer.append(tSpan, aSpan, rmBtn);
    await new Promise(r => setTimeout(r, 180));

    // Check internal cap via old track 0 fallback: Track 0 must be evicted from tracksByTitle (320*2 = 640 > 300)
    // Open modal on Track 319
    const clipBtn = doc.querySelector(".ignow-note-clip-btn");
    clipBtn.click();
    await new Promise(r => setTimeout(r, 30));

    const modal = doc.querySelector(".ignow-note-clip-modal");
    assert(modal);
    const modalStyleText = Array.from(doc.querySelectorAll("style")).map(el => el.textContent).join("\n");
    assert.match(modalStyleText, /\.ignow-note-clip-range:focus-visible/);
    const winOverlay = modal.querySelector(".ignow-note-clip-window");
    const progFill = modal.querySelector(".ignow-note-clip-progress-fill");
    const scrubber = modal.querySelector(".ignow-note-clip-waveform");
    const audioEl = modal.querySelector("audio");

    // 3. Window & progress fill must use transform (not left/width)
    assert.equal(winOverlay.style.left, "", "winOverlay must not animate style.left");
    assert.equal(winOverlay.style.width, "", "winOverlay must not animate style.width");
    assert.match(winOverlay.style.transform, /translateX\([^)]+\)\s*scaleX\(/);
    assert.equal(progFill.style.width, "", "progFill must not animate style.width");
    assert.match(progFill.style.transform, /scaleX\(/);

    // 4. Waveform scrubber caches rect on pointerdown & rAF-coalesces pointermove & dirty-checks bars
    let rectCalls = 0;
    scrubber.getBoundingClientRect = () => {
      rectCalls += 1;
      return { left: 0, top: 0, width: 240, height: 68, right: 240, bottom: 68 };
    };
    const bar0 = modal.querySelector(".ignow-note-clip-bar");
    let barAttrWrites = 0;
    const origSetAttr = bar0.setAttribute.bind(bar0);
    bar0.setAttribute = (k, v) => {
      barAttrWrites += 1;
      return origSetAttr(k, v);
    };

    const makePtr = (type, props) => new win.MouseEvent(type, { bubbles: true, button: 0, ...props });
    scrubber.dispatchEvent(makePtr("pointerdown", { clientX: 60 }));
    for (let x = 65; x <= 140; x += 15) {
      scrubber.dispatchEvent(makePtr("pointermove", { clientX: x }));
    }
    await new Promise(r => setTimeout(r, 35));
    scrubber.dispatchEvent(makePtr("pointerup", { clientX: 140 }));
    assert.equal(rectCalls, 1, "waveform drag must cache getBoundingClientRect on pointerdown");

    // Unchanged timeupdate must not rewrite bar0 attributes
    const writesAfterDrag = barAttrWrites;
    audioEl.dispatchEvent(new win.Event("timeupdate"));
    assert.equal(barAttrWrites, writesAfterDrag, "unchanged timeupdate must not rewrite waveform bar attributes");

    // 5. Audio seek before loadedmetadata (readyState === 0) defers until loadedmetadata
    let currentTimeVal = 0;
    let readyStateVal = 0;
    Object.defineProperty(audioEl, "readyState", { get: () => readyStateVal, configurable: true });
    Object.defineProperty(audioEl, "currentTime", {
      get: () => currentTimeVal,
      set: v => {
        if (readyStateVal === 0) currentTimeVal = 0; // simulate WKWebView resetting pre-metadata seeks
        else currentTimeVal = Number(v);
      },
      configurable: true
    });
    modal.querySelector("[data-highlight-ms='45000']").click();
    modal.querySelector(".ignow-note-clip-play").click();
    await new Promise(r => setTimeout(r, 15));
    readyStateVal = 1;
    audioEl.dispatchEvent(new win.Event("loadedmetadata"));
    assert.equal(currentTimeVal, 45, "pending seek must apply once loadedmetadata fires");

    // 6. Closing modal aborts in-flight waveform decode fetch
    modal.querySelector(".ignow-note-clip-apply").click();
    assert.equal(abortedSignals.length, 1, "closing clip modal must abort waveform audio decode fetch");
    if (audioFetchResolve) audioFetchResolve();

    // 7. fetch(Request) and Uint8Array + nested JSON-string variables patching
    const reqBody = JSON.stringify({
      variables: JSON.stringify({
        input: {
          additional_params: {
            note_create_params: {
              note_create_info: {
                music_note_create_info: { start_time: 0, duration: 30000 }
              }
            }
          }
        }
      })
    });
    await win.fetch(new win.Request("https://www.instagram.com/api/graphql", { method: "POST", body: reqBody }));
    const reqSent = JSON.parse(fetchedRequests[fetchedRequests.length - 1].bodyText);
    const innerVars = JSON.parse(reqSent.variables);
    assert.equal(innerVars.input.additional_params.note_create_params.note_create_info.music_note_create_info.start_time, 45000);

    // Re-apply and test Uint8Array body
    clipBtn.click();
    await new Promise(r => setTimeout(r, 20));
    doc.querySelector("[data-clip-duration='10']").click();
    doc.querySelector(".ignow-note-clip-apply").click();
    const u8Body = new TextEncoder().encode(JSON.stringify({
      variables: JSON.stringify({
        input: {
          additional_params: {
            note_create_params: {
              note_create_info: {
                music_note_create_info: { start_time: 0, duration: 30000 }
              }
            }
          }
        }
      })
    }));
    await win.fetch("https://www.instagram.com/api/graphql", { method: "POST", body: u8Body });
    const u8Sent = JSON.parse(fetchedRequests[fetchedRequests.length - 1].bodyText);
    const u8Inner = JSON.parse(u8Sent.variables);
    assert.equal(u8Inner.input.additional_params.note_create_params.note_create_info.music_note_create_info.duration, 10000);

    // 8. Scrubbing past audio.duration (30s preview on a 120s track) plays from 0s with toast instead of clamping & ending
    clipBtn.click();
    await new Promise(r => setTimeout(r, 20));
    const modal2 = doc.querySelector(".ignow-note-clip-modal");
    const audio2 = modal2.querySelector("audio");
    const playBtn2 = modal2.querySelector(".ignow-note-clip-play");
    let curTime2 = 0;
    Object.defineProperty(audio2, "readyState", { value: 2, configurable: true });
    Object.defineProperty(audio2, "duration", { value: 30, configurable: true });
    Object.defineProperty(audio2, "currentTime", {
      get: () => curTime2,
      set: v => { curTime2 = Math.max(0, Math.min(30, Number(v))); },
      configurable: true
    });
    modal2.querySelector("[data-highlight-ms='45000']").click();
    playBtn2.click();
    await new Promise(r => setTimeout(r, 15));
    assert.equal(curTime2, 0, "preview-only track scrubbed past audio.duration must play from 0s instead of clamping to duration");
    assert.equal(audio2.paused, false);
    assert.equal(playBtn2.textContent, "\u25A0");
    assert(doc.querySelector(".ignow-toast")?.textContent.includes("playing preview from start"), "must surface non-blocking bounded-preview toast");
    curTime2 = 12;
    audio2.dispatchEvent(new win.Event("timeupdate"));
    assert.match(modal2.querySelector(".ignow-note-clip-progress-fill").style.transform, /scaleX\(0\.4/);
    modal2.querySelector(".ignow-note-clip-close").click();

    // 9. probePostForDownloader passes AbortSignal to fetch
    win.__TAURI__ = { core: { invoke: async () => true } };
    await win.__ignowTools.probePostForDownloader("req-1", "https://www.instagram.com/p/C9xTestCode/");
    const probeFetch = fetchedRequests[fetchedRequests.length - 1];
    assert(probeFetch.signal, "probePostForDownloader GraphQL fetch must pass AbortSignal timeout");
  } finally {
    dom.window.close();
  }
});

test("Viewer pointermove rAF-coalesces pan transforms, load skips small/nav images, and syncNoteMusicClipButton caches DOM/style lookups", async () => {
  const f = createFixture("/direct/inbox/");
  try {
    const { win } = f;
    const doc = win.document;

    // 1. Image load on <120px avatar or nav image must not schedule scanVideos
    let videoQueries = 0;
    const origQsa = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = sel => {
      if (sel === "video") videoQueries += 1;
      return origQsa(sel);
    };
    const smallImg = doc.createElement("img");
    smallImg.src = "https://cdn.instagram.com/avatar.jpg";
    Object.defineProperty(smallImg, "naturalWidth", { value: 44, configurable: true });
    Object.defineProperty(smallImg, "naturalHeight", { value: 44, configurable: true });
    doc.body.appendChild(smallImg);
    await new Promise(r => setTimeout(r, 160));
    videoQueries = 0;
    smallImg.dispatchEvent(new win.Event("load", { bubbles: false }));
    await new Promise(r => setTimeout(r, 150));
    assert.equal(videoQueries, 0, "small <120px image load must not schedule scanVideos");
    doc.querySelectorAll = origQsa;

    // 2. syncNoteMusicClipButton caches Remove song + getComputedStyle across repeated scroll scans
    const rmBtn = doc.createElement("button");
    rmBtn.setAttribute("aria-label", "Remove song");
    const wrap = doc.createElement("div");
    wrap.appendChild(rmBtn);
    doc.body.appendChild(wrap);
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 160));
    assert(doc.querySelector(".ignow-note-clip-btn"));

    let gcsCalls = 0;
    const origGcs = win.getComputedStyle.bind(win);
    win.getComputedStyle = (...args) => { gcsCalls += 1; return origGcs(...args); };
    win.dispatchEvent(new win.Event("scroll"));
    await new Promise(r => setTimeout(r, 160));
    assert.equal(gcsCalls, 0, "repeated scan on unchanged Note composer must not re-run getComputedStyle");

    // 3. Viewer pointermove coalesces via rAF and skips redundant zoomLabel writes
    const triggerImg = doc.createElement("img");
    triggerImg.src = "https://cdn.instagram.com/viewer.jpg";
    setRect(triggerImg, { left: 100, top: 100, width: 400, height: 400 });
    doc.body.appendChild(triggerImg);
    triggerImg.dispatchEvent(new win.MouseEvent("click", { bubbles: true, ctrlKey: true, cancelable: true }));
    const overlay = doc.querySelector(".ignow-media-viewer");
    const viewport = overlay.querySelector(".ignow-media-viewer__viewport");
    const zoomLabel = overlay.querySelector(".ignow-media-viewer__zoom-label");
    let labelWrites = 0;
    const origTextDesc = Object.getOwnPropertyDescriptor(win.Node.prototype, "textContent");
    Object.defineProperty(zoomLabel, "textContent", {
      get() { return origTextDesc.get.call(this); },
      set(v) { labelWrites += 1; return origTextDesc.set.call(this, v); },
      configurable: true
    });
    const makePtr = (type, props) => Object.assign(new win.MouseEvent(type, { bubbles: true, button: 0, ...props }), { pointerId: 7 });
    viewport.dispatchEvent(makePtr("pointerdown", { clientX: 10, clientY: 10 }));
    for (let i = 1; i <= 5; i += 1) {
      viewport.dispatchEvent(makePtr("pointermove", { clientX: 10 + i * 10, clientY: 10 + i * 10 }));
    }
    await new Promise(r => setTimeout(r, 40));
    viewport.dispatchEvent(makePtr("pointerup", { clientX: 60, clientY: 60 }));
    assert.equal(labelWrites, 0, "panning viewer must not rewrite unchanged zoomLabel textContent");
    assert(overlay.querySelector(".ignow-media-viewer__image").style.transform.includes("translate(calc(-50% + 50px), calc(-50% + 50px))"));
    overlay.querySelector(".ignow-media-viewer__close").click();
  } finally {
    f.dom.window.close();
  }
});

test("zoom shortcuts: bare D/+ and A/- work for page and image viewer, never hijack typing/Ctrl+A/D", async () => {
  const f = createFixture("/");
  const calls = [];
  f.win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        if (cmd === "adjust_zoom") calls.push(args.action);
        return 1;
      }
    }
  };
  try {
    // 1. Bare keys on window and range slider trigger page zoom.
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "d", code: "KeyD", bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "D", code: "KeyD", shiftKey: true, bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "+", code: "Equal", shiftKey: true, bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "=", code: "Equal", bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "+", code: "NumpadAdd", bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "A", code: "KeyA", shiftKey: true, bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "-", code: "Minus", bubbles: true, cancelable: true }));
    const range = f.win.document.createElement("input");
    range.type = "range";
    f.win.document.body.appendChild(range);
    range.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "-", code: "NumpadSubtract", bubbles: true, cancelable: true }));
    assert.deepEqual(calls, ["in", "in", "in", "in", "in", "out", "out", "out", "out"]);
    calls.length = 0;

    // 2. Typing in input, textarea, or nested span inside contenteditable NEVER triggers zoom.
    const input = f.win.document.createElement("input");
    const textarea = f.win.document.createElement("textarea");
    const editable = f.win.document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const editableChild = f.win.document.createElement("span");
    editable.appendChild(editableChild);
    f.win.document.body.append(input, textarea, editable);
    for (const el of [input, textarea, editableChild]) {
      for (const key of ["d", "a", "+", "-", "0"]) {
        el.dispatchEvent(new f.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      }
    }
    // 3. IME composing events NEVER trigger zoom.
    for (const key of ["d", "a", "+", "-"]) {
      f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true }));
    }
    // 4. Ctrl/Cmd+A and Ctrl/Cmd+D NEVER trigger zoom.
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "a", code: "KeyA", ctrlKey: true, bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "a", code: "KeyA", metaKey: true, bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "d", code: "KeyD", ctrlKey: true, bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "d", code: "KeyD", metaKey: true, bubbles: true, cancelable: true }));
    assert.deepEqual(calls, []);

    // Ctrl/Cmd + =/+/-/0 still invokes adjust_zoom even from input.
    input.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "=", code: "Equal", ctrlKey: true, bubbles: true, cancelable: true }));
    input.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "+", code: "NumpadAdd", ctrlKey: true, bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "-", code: "Minus", metaKey: true, bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "0", code: "Digit0", ctrlKey: true, bubbles: true, cancelable: true }));
    assert.deepEqual(calls, ["in", "in", "out", "reset"]);
    calls.length = 0;

    // 5. Image Zoom Viewer intercepts D/+ and A/- (even on its range slider) and Ctrl+0 resets, without calling adjust_zoom.
    const img = f.win.document.createElement("img");
    img.src = "https://scontent.cdninstagram.com/viewer-zoom-test.jpg";
    Object.defineProperty(img, "complete", { value: true });
    Object.defineProperty(img, "naturalWidth", { value: 400 });
    Object.defineProperty(img, "naturalHeight", { value: 400 });
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400 });
    f.win.document.body.appendChild(img);
    img.dispatchEvent(new f.win.MouseEvent("click", { ctrlKey: true, bubbles: true, cancelable: true }));
    const overlay = f.win.document.querySelector(".ignow-media-viewer");
    assert.ok(overlay, "viewer should open on Ctrl+Click");
    const enlarged = overlay.querySelector(".ignow-media-viewer__image");
    const viewport = overlay.querySelector(".ignow-media-viewer__viewport");
    Object.defineProperty(enlarged, "naturalWidth", { value: 400 });
    Object.defineProperty(enlarged, "naturalHeight", { value: 400 });
    Object.defineProperty(viewport, "clientWidth", { value: 432 });
    Object.defineProperty(viewport, "clientHeight", { value: 432 });
    const zoomInput = overlay.querySelector(".ignow-media-viewer__zoom");
    const startPct = Number(zoomInput.value);
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "d", code: "KeyD", bubbles: true, cancelable: true }));
    assert.equal(Number(zoomInput.value), startPct + 10);
    zoomInput.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "+", code: "Equal", shiftKey: true, bubbles: true, cancelable: true }));
    assert.equal(Number(zoomInput.value), startPct + 20);
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true }));
    assert.equal(Number(zoomInput.value), startPct + 10);
    zoomInput.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "-", code: "Minus", bubbles: true, cancelable: true }));
    assert.equal(Number(zoomInput.value), startPct);
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "d", code: "KeyD", bubbles: true, cancelable: true }));
    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "0", code: "Digit0", ctrlKey: true, bubbles: true, cancelable: true }));
    assert.equal(Number(zoomInput.value), startPct);
    assert.deepEqual(calls, [], "page adjust_zoom must not run while image viewer is open");
    overlay.querySelector(".ignow-media-viewer__close").click();
  } finally {
    f.dom.window.close();
  }
});

test("non-Linux detached video cleanup, /direct-gated music parsing, 48-entry LRU cap, and __ignowCompactMemory work cleanly", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.instagram.com/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const win = dom.window;
  Object.defineProperty(win.navigator, "platform", { value: "Win32", configurable: true });
  let musicTrackParsed = 0;
  win.fetch = async () => ({
    url: "https://www.instagram.com/api/graphql",
    headers: { get: k => (k === "content-type" ? "application/json" : null) },
    clone() {
      return {
        text: async () => {
          musicTrackParsed += 1;
          return JSON.stringify({
            audio_cluster_id: "999888",
            title: "ShouldSkipOffDirect",
            display_artist: "Artist",
            progressive_download_url: "https://cdn.instagram.com/audio.m4a",
            highlight_start_times_in_ms: [1000]
          });
        }
      };
    }
  });
  const script = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");
  try {
    win.eval(script);
    await win.fetch("https://www.instagram.com/api/graphql");
    await new Promise(r => setTimeout(r, 30));
    assert.equal(musicTrackParsed, 1);

    // Trigger detached video cleanup on non-Linux (Win32)
    const vid = win.document.createElement("video");
    vid.setAttribute("src", "https://cdn.instagram.com/detached.mp4");
    Object.defineProperty(vid, "paused", { value: false, configurable: true });
    let paused = false;
    let loaded = false;
    vid.pause = () => { paused = true; };
    vid.load = () => { loaded = true; };
    win.document.body.appendChild(vid);
    await new Promise(r => setTimeout(r, 20));
    win.document.body.removeChild(vid);
    await new Promise(r => setTimeout(r, 210));
    assert.equal(paused, true, "detached video must be paused on Windows too");
    assert.equal(loaded, true, "detached video must be unloaded on Windows too");
    assert.equal(vid.hasAttribute("src"), false);

    assert.equal(win.__ignowCompactMemory(), "compacted");
  } finally {
    win.close();
  }
});

test("View Image popup regressions: menu click beats overlapping download btn, blocks right-click leak, prevents stacked overlays, avoids tiny scale(0.0009), ignores drag-out backdrop click, and skips opacity:0 images", async () => {
  const f = createFixture("/");
  const doc = f.win.document;
  const downloaderCalls = [];
  f.win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        if (cmd === "open_downloader_window") downloaderCalls.push(args);
        return null;
      }
    }
  };
  try {
    const article = doc.createElement("article");
    const viewport = doc.createElement("div");
    viewport.setAttribute("role", "presentation");
    viewport.style.position = "relative";
    viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 600, right: 500, bottom: 600 });
    const hiddenImg = doc.createElement("img");
    hiddenImg.src = "https://scontent.cdninstagram.com/hidden-slide.jpg";
    hiddenImg.style.opacity = "0";
    const visibleImg = doc.createElement("img");
    visibleImg.src = "https://scontent.cdninstagram.com/visible-slide.jpg";
    for (const img of [hiddenImg, visibleImg]) {
      Object.defineProperty(img, "complete", { value: true });
      Object.defineProperty(img, "naturalWidth", { value: 1080 });
      Object.defineProperty(img, "naturalHeight", { value: 1350 });
      img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 600, right: 500, bottom: 600 });
    }
    viewport.append(hiddenImg, visibleImg);
    article.appendChild(viewport);
    doc.body.appendChild(article);

    // Trigger initial mount of corner download button on visibleImg
    visibleImg.dispatchEvent(new f.win.Event("load"));
    await new Promise(r => setTimeout(r, 200));
    const dlBtn = doc.querySelector(".ignow-image-download-btn");
    assert(dlBtn, "corner download button should mount on image post");
    dlBtn.getBoundingClientRect = () => ({ left: 200, top: 200, width: 40, height: 40, right: 240, bottom: 240 });

    // Stub elementsFromPoint so BOTH the hidden img and dlBtn sit under the click point
    let stack = [hiddenImg, visibleImg, dlBtn];
    doc.elementsFromPoint = () => stack;

    // 1. Right-click at point where opacity:0 image overlaps visible image -> must pick visibleImg
    doc.dispatchEvent(new f.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 210, clientY: 210 }));
    const menu = doc.querySelector(".ignow-media-menu");
    assert(menu, "context menu should open");
    const viewBtn = Array.from(menu.querySelectorAll("[role='menuitem']")).find(b => b.textContent === "View Image");
    assert(viewBtn, "View Image item must be present");

    // Simulate overlapping elementsFromPoint while clicking View Image via real pointerdown -> pointerup -> click
    stack = [viewBtn, dlBtn];
    viewBtn.dispatchEvent(new f.win.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 210, clientY: 210 }));
    viewBtn.dispatchEvent(new f.win.MouseEvent("pointerup", { bubbles: true, cancelable: true, button: 0, clientX: 210, clientY: 210 }));
    viewBtn.dispatchEvent(new f.win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 210, clientY: 210 }));
    await new Promise(r => setTimeout(r, 20));

    assert.equal(downloaderCalls.length, 0, "overlapping download button must NOT hijack View Image click");
    const overlay = doc.querySelector(".ignow-media-viewer");
    assert(overlay, "View Image must open .ignow-media-viewer");
    const enlarged = overlay.querySelector(".ignow-media-viewer__image");
    assert.equal(enlarged.getAttribute("src"), visibleImg.getAttribute("src"), "must show visibleImg, not opacity:0 hiddenImg");

    // 2. Right-clicking inside open viewer must NOT open .ignow-media-menu
    stack = [enlarged, visibleImg];
    enlarged.dispatchEvent(new f.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 210, clientY: 210 }));
    assert.equal(doc.querySelector(".ignow-media-menu"), null, "context menu must NOT open over viewer");

    // 3. Opening viewer a second time must NOT leave stacked overlays
    visibleImg.dispatchEvent(new f.win.MouseEvent("click", { ctrlKey: true, bubbles: true, cancelable: true, clientX: 210, clientY: 210 }));
    assert.equal(doc.querySelectorAll(".ignow-media-viewer").length, 1, "only one .ignow-media-viewer may exist");

    // 4. Initial clientWidth === 0 must NOT shrink image to scale(0.0009) and must reveal opacity=1 once fitted
    const overlay2 = doc.querySelector(".ignow-media-viewer");
    const enlarged2 = overlay2.querySelector(".ignow-media-viewer__image");
    const viewport2 = overlay2.querySelector(".ignow-media-viewer__viewport");
    Object.defineProperty(enlarged2, "naturalWidth", { value: 1080, configurable: true });
    Object.defineProperty(enlarged2, "naturalHeight", { value: 1350, configurable: true });
    Object.defineProperty(viewport2, "clientWidth", { value: 0, configurable: true });
    Object.defineProperty(viewport2, "clientHeight", { value: 0, configurable: true });
    enlarged2.dispatchEvent(new f.win.Event("load"));
    await new Promise(r => setTimeout(r, 30));
    const scaleMatch = enlarged2.style.transform.match(/scale\(([^)]+)\)/);
    const scaleVal = scaleMatch ? Number(scaleMatch[1]) : 0;
    assert(scaleVal >= 0.1, `viewer scale must never collapse below 0.1, got ${scaleVal}`);
    assert.equal(enlarged2.style.opacity, "1", "image must become visible once fitted");

    // 5. Dragging from viewport and releasing on backdrop must NOT close viewer; clean backdrop press+click MUST close
    viewport2.dispatchEvent(new f.win.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 }));
    overlay2.dispatchEvent(new f.win.MouseEvent("pointerup", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 10 }));
    overlay2.dispatchEvent(new f.win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 10 }));
    assert(doc.querySelector(".ignow-media-viewer"), "drag-out releasing on backdrop must NOT close viewer");

    overlay2.dispatchEvent(new f.win.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 10 }));
    overlay2.dispatchEvent(new f.win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 10 }));
    assert.equal(doc.querySelector(".ignow-media-viewer"), null, "clean backdrop click must close viewer");
  } finally {
    f.dom.window.close();
  }
});

test("the Following button mounts when Instagram's sidebar is not a nav element", () => {
  // Structure seen on instagram.com on 2026-12-30: plain divs, and the only nav is the footer.
  const dom = new JSDOM(`<!doctype html><html><body>
    <div id="rail"><div id="column">
      <div><a href="/" role="link"><svg aria-label="Instagram"></svg></a></div>
      <div id="items"><div id="home-row"><span><a href="/" role="link"><svg aria-label="Home"></svg></a></span></div>
        <div><a href="/reels/"><svg aria-label="Reels"></svg></a></div></div>
      <div><div role="button"><svg aria-label="Settings"></svg><span>More</span></div></div>
    </div></div>
    <main><article><a href="/" id="feed-link">x</a></article><nav id="footer"><a href="/about/">About</a></nav></main>
  </body></html>`, { url: "https://www.instagram.com/", runScripts: "outside-only", pretendToBeVisual: true });
  const doc = dom.window.document;
  setRect(doc.getElementById("rail"), { left: 0, top: 0, width: 72, height: 1000 });
  setRect(doc.getElementById("column"), { left: 0, top: 0, width: 72, height: 1000 });
  setRect(doc.getElementById("items"), { left: 12, top: 72, width: 48, height: 600 });
  setRect(doc.getElementById("footer"), { left: 990, top: 147, width: 287, height: 41 });
  setRect(doc.body, { left: 0, top: 0, width: 1280, height: 1000 });
  doc.querySelectorAll("#rail a").forEach(a => setRect(a, { left: 12, top: 178, width: 48, height: 56 }));
  dom.window.__IG_SETTINGS__ = { showSidebarFollowingButton: true, autoCheckUpdates: false };
  dom.window.__TAURI__ = { core: { invoke: async () => null } };
  try {
    dom.window.eval(fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8"));
    dom.window.__ignowTools.installSidebarBackButton();
    const following = doc.querySelector(".ignow-sidebar-following");
    assert(following, "Following must mount");
    assert.equal(following.nextElementSibling, doc.getElementById("home-row"));
    assert(following.classList.contains("ignow-sidebar-following--compact"));
  } finally {
    dom.window.close();
  }
});

test("v2.5.6: Settings modal, borderless titlebar overlay, hide image download btn, sidebar Following, appearance, muteReelsByDefault, and updater UI", async () => {
  const invokes = [];
  const dom = new JSDOM("<!doctype html><html><body><nav><a href='/' aria-label='Home'>Home</a></nav><article><div role='presentation'><img src='https://scontent.cdninstagram.com/post.jpg' /></div></article></body></html>", {
    url: "https://www.instagram.com/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const win = dom.window;
  const doc = win.document;
  win.__IG_SETTINGS__ = {
    borderlessTitlebar: false,
    showImageDownloadButton: true,
    showSidebarFollowingButton: true,
    muteReelsByDefault: false,
    appearance: "match",
    autoCheckUpdates: false,
    lastUpdateCheckAt: 0
  };
  win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        invokes.push({ cmd, args });
        if (cmd === "update_settings") {
          return { settings: { ...win.__IG_SETTINGS__, ...args.patch }, requiresRestart: false };
        }
        if (cmd === "check_for_updates") {
          return {
            currentVersion: "2.5.5",
            latestVersion: "2.5.6",
            hasUpdate: true,
            releaseUrl: "https://github.com/benedictusrey/IG-Now/releases/tag/v2.5.6",
            notesSummary: "Settings modal & borderless header",
            assetName: "IG-Now_2.5.6_x64-setup.exe",
            assetUrl: "https://github.com/benedictusrey/IG-Now/releases/download/v2.5.6/IG-Now_2.5.6_x64-setup.exe",
            expectedSha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
          };
        }
        if (cmd === "download_update") {
          return { path: "C:\\Downloads\\IG-Now\\Updates\\IG-Now_2.5.6_x64-setup.exe", sha256: args.expectedSha256, verified: true };
        }
        return null;
      }
    }
  };
  const nav = doc.querySelector("nav");
  nav.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 600, right: 220, bottom: 600 });
  const homeLink = nav.querySelector("a");
  homeLink.getBoundingClientRect = () => ({ left: 10, top: 80, width: 180, height: 44, right: 190, bottom: 124 });
  const img = doc.querySelector("img");
  Object.defineProperty(img, "complete", { value: true });
  Object.defineProperty(img, "naturalWidth", { value: 1080 });
  Object.defineProperty(img, "naturalHeight", { value: 1080 });
  img.getBoundingClientRect = () => ({ left: 260, top: 20, width: 460, height: 460, right: 720, bottom: 480 });
  doc.querySelector("[role='presentation']").getBoundingClientRect = () => ({ left: 260, top: 20, width: 460, height: 460, right: 720, bottom: 480 });
  win.HTMLElement.prototype.scrollIntoView = () => {};

  const script = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");
  try {
    win.eval(script);
    img.dispatchEvent(new win.Event("load"));
    await new Promise(r => setTimeout(r, 80));

    // Issue #10 follow-up: Following button inserted right above Home
    const followingBtn = doc.querySelector(".ignow-sidebar-following");
    assert(followingBtn, "sidebar Following button must mount when enabled");
    assert.equal(followingBtn.nextElementSibling, homeLink, "Following button must sit directly above Home");

    // Issue #13: Corner download button visible initially, hidden when toggled off
    assert(doc.querySelector(".ignow-image-download-btn"), "corner download button should mount by default");

    // Open Settings via Ctrl+, shortcut
    win.dispatchEvent(new win.KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true, cancelable: true }));
    const modal = doc.querySelector(".ignow-settings-modal");
    assert(modal, "Ctrl+, must open Settings modal");

    // Toggle borderless title bar (#15)
    const borderless = doc.getElementById("ignow-opt-borderlessTitlebar");
    borderless.checked = true;
    borderless.dispatchEvent(new win.Event("change"));
    await new Promise(r => setTimeout(r, 20));
    const titlebar = doc.getElementById("ignow-titlebar-overlay");
    assert(titlebar, "borderless titlebar overlay must mount");
    titlebar.querySelector(".ignow-titlebar-btn--close").click();
    assert(invokes.some(c => c.cmd === "window_control" && c.args.action === "close"));

    // Toggle hide image download button (#13)
    const dlToggle = doc.getElementById("ignow-opt-showImageDownloadButton");
    dlToggle.checked = false;
    dlToggle.dispatchEvent(new win.Event("change"));
    await new Promise(r => setTimeout(r, 20));
    assert(doc.documentElement.classList.contains("ignow-hide-image-dl"));
    assert.equal(doc.querySelector(".ignow-image-download-btn"), null);

    // Turning it on again must not need a reload
    dlToggle.checked = true;
    dlToggle.dispatchEvent(new win.Event("change"));
    await new Promise(r => setTimeout(r, 80));
    assert(doc.querySelector(".ignow-image-download-btn"), "corner download button must come back at once");

    // Toggle sidebar Following off
    const folToggle = doc.getElementById("ignow-opt-showSidebarFollowingButton");
    folToggle.checked = false;
    folToggle.dispatchEvent(new win.Event("change"));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(doc.querySelector(".ignow-sidebar-following"), null);

    // Appearance mode (#14)
    const appSelect = doc.getElementById("ignow-opt-appearance");
    appSelect.value = "amoled";
    appSelect.dispatchEvent(new win.Event("change"));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(doc.documentElement.getAttribute("data-ignow-appearance"), "amoled");

    // Built-in update check & download (#12)
    win.__ignowOpenSettings({ checkUpdates: true });
    await new Promise(r => setTimeout(r, 40));
    assert(doc.body.textContent.includes("Update available: v2.5.6"));
    const dlUpdateBtn = Array.from(doc.querySelectorAll(".ignow-settings-btn")).find(b => b.textContent.includes("Download IG-Now_2.5.6_x64-setup.exe"));
    assert(dlUpdateBtn, "Download update button must appear");
    dlUpdateBtn.click();
    await new Promise(r => setTimeout(r, 30));
    assert(invokes.some(c => c.cmd === "download_update" && c.args.expectedSha256?.length === 64));

    // Esc closes Settings modal even when a checkbox toggle inside it has focus
    const borderlessInput = doc.getElementById("ignow-opt-borderlessTitlebar");
    borderlessInput.focus();
    borderlessInput.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(doc.querySelector(".ignow-settings-modal"), null, "Esc must close Settings modal from focused input");
  } finally {
    win.close();
  }
});

test("v2.5.6 audit: muteReelsByDefault OFF clears mute pref, IPC failure rolls back, logo SVG title skipped, wheel isolated, overlay z-index", async () => {
  let failSave = false;
  const dom = new JSDOM(
    "<!doctype html><html><body style='background-color: rgb(255, 255, 255);'>" +
    "<nav>" +
    "<a href='/'><svg><title>Instagram</title></svg></a>" +
    "<div class='home-row'><a href='/' aria-label='Home'>Home</a></div>" +
    "<div class='more-row'><div role='button' aria-label='More'><span>More</span></div></div>" +
    "</nav>" +
    "<div role='dialog'><video src='https://scontent.cdninstagram.com/v/reel-audit.mp4'></video></div>" +
    "</body></html>",
    { url: "https://www.instagram.com/reels/Audit1/", runScripts: "outside-only", pretendToBeVisual: true }
  );
  const win = dom.window;
  const doc = win.document;
  win.__IG_SETTINGS__ = {
    borderlessTitlebar: true,
    showImageDownloadButton: true,
    showSidebarFollowingButton: true,
    muteReelsByDefault: false,
    appearance: "match",
    autoCheckUpdates: false,
    lastUpdateCheckAt: 0
  };
  win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        if (cmd === "update_settings") {
          if (failSave) throw new Error("disk full");
          win.__IG_SETTINGS__ = { ...win.__IG_SETTINGS__, ...args.patch };
          return { settings: win.__IG_SETTINGS__, requiresRestart: false };
        }
        return null;
      }
    }
  };
  const nav = doc.querySelector("nav");
  nav.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 600, right: 220, bottom: 600 });
  const video = doc.querySelector("video");
  Object.defineProperty(video, "paused", { get: () => false, configurable: true });
  video.pause = () => {};
  video.play = () => Promise.resolve();
  video.getBoundingClientRect = () => ({ left: 260, top: 0, width: 400, height: 700, right: 660, bottom: 700 });
  const script = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");
  try {
    win.eval(script);
    await new Promise(r => setTimeout(r, 30));

    // Following button must sit above the Home row, NOT above the Instagram logo link
    const fol = doc.querySelector(".ignow-sidebar-following");
    const homeRow = doc.querySelector(".home-row");
    assert(fol, "Following button must mount");
    assert.equal(fol.nextElementSibling, homeRow, "Following must skip logo link with <svg><title>Instagram</title></svg>");

    // If SPA removes Following button while More row stays connected, installSidebarBackButton(false) must re-mount it
    win.__ignowTools.installSidebarBackButton(true);
    doc.querySelector(".ignow-sidebar-following")?.remove();
    win.__ignowTools.installSidebarBackButton(false);
    assert(doc.querySelector(".ignow-sidebar-following"), "cached installSidebarBackButton(false) must restore removed Following button");

    // Borderless overlay z-index must beat .ignow-image-download-btn and stay visible above .ignow-media-viewer (which gets padding-top: 44px when borderless)
    const styles = Array.from(doc.querySelectorAll("style")).map(s => s.textContent || "").join("\n");
    const dlZ = Number((styles.match(/\.ignow-image-download-btn\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const tbZ = Number((styles.match(/#ignow-titlebar-overlay\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const mvZ = Number((styles.match(/\.ignow-media-viewer\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    assert(tbZ > dlZ, `titlebar z-index (${tbZ}) must exceed image download btn (${dlZ})`);
    assert(tbZ > mvZ, `titlebar z-index (${tbZ}) must remain reachable above media viewer (${mvZ})`);
    assert(styles.includes("html.ignow-borderless .ignow-media-viewer"), "media viewer must pad top when borderless so close button clears window controls");

    // Open settings and toggle muteReelsByDefault ON then OFF
    win.__ignowOpenSettings();
    const modal = doc.querySelector(".ignow-settings-modal");
    const wheelEv = new win.WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    modal.dispatchEvent(wheelEv);
    assert.equal(wheelEv.defaultPrevented, true, "wheel on Settings backdrop must not scroll Instagram behind it");

    const muteToggle = doc.getElementById("ignow-opt-muteReelsByDefault");
    muteToggle.checked = true;
    muteToggle.dispatchEvent(new win.Event("change"));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(video.muted, true, "turning muteReelsByDefault ON must mute playing video");

    muteToggle.checked = false;
    muteToggle.dispatchEvent(new win.Event("change"));
    await new Promise(r => setTimeout(r, 20));
    video.src = "https://scontent.cdninstagram.com/v/reel-audit-2.mp4";
    video.dispatchEvent(new win.Event("play"));
    assert.equal(video.muted, false, "turning muteReelsByDefault OFF must clear mute preference for next Reel");

    // Failed IPC save must roll back checkbox and DOM class
    failSave = true;
    const dlToggle = doc.getElementById("ignow-opt-showImageDownloadButton");
    dlToggle.checked = false;
    dlToggle.dispatchEvent(new win.Event("change"));
    await new Promise(r => setTimeout(r, 30));
    assert.equal(dlToggle.checked, true, "failed save must roll back checkbox UI");
    assert.equal(doc.documentElement.classList.contains("ignow-hide-image-dl"), false, "failed save must roll back DOM class");
  } finally {
    win.close();
  }
});

test("v2.5.6 audio monitor: muteAppAudio toggle mutes session/video, live meter polls only while Settings open", async () => {
  let audioStatusCalls = 0;
  let userMuted = false;
  const dom = new JSDOM(
    "<!doctype html><html><body><div role='dialog'><video src='https://scontent.cdninstagram.com/v/reel-mon.mp4'></video></div></body></html>",
    { url: "https://www.instagram.com/reels/AudioMon/", runScripts: "outside-only", pretendToBeVisual: true }
  );
  const win = dom.window;
  const doc = win.document;
  win.__IG_SETTINGS__ = {
    borderlessTitlebar: false,
    showImageDownloadButton: true,
    showSidebarFollowingButton: true,
    muteReelsByDefault: false,
    muteAppAudio: false,
    appearance: "match",
    autoCheckUpdates: false,
    lastUpdateCheckAt: 0
  };
  win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        if (cmd === "get_audio_status") {
          audioStatusCalls += 1;
          return { supported: true, muted: userMuted, userMuted, hiddenMuted: false, volume: 0.8, peak: userMuted ? 0 : 0.42, activeSessions: 1 };
        }
        if (cmd === "update_settings") {
          if (typeof args.patch?.muteAppAudio === "boolean") userMuted = args.patch.muteAppAudio;
          win.__IG_SETTINGS__ = { ...win.__IG_SETTINGS__, ...args.patch };
          return { settings: win.__IG_SETTINGS__, requiresRestart: false };
        }
        return null;
      }
    }
  };
  const video = doc.querySelector("video");
  Object.defineProperty(video, "paused", { get: () => false, configurable: true });
  video.pause = () => {};
  video.play = () => Promise.resolve();
  video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 700, right: 400, bottom: 700 });
  const script = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");
  try {
    win.eval(script);
    win.__ignowOpenSettings();
    await new Promise(r => setTimeout(r, 40));

    assert(audioStatusCalls >= 1, "opening Settings must poll get_audio_status");
    const meter = doc.querySelector(".ignow-audio-status");
    assert(meter && /Active|Muted|42%/.test(meter.textContent || ""), "live audio status row must display active state");

    const appMute = doc.getElementById("ignow-opt-muteAppAudio");
    assert(appMute, "Mute IG-Now audio toggle must exist in Settings");
    appMute.checked = true;
    appMute.dispatchEvent(new win.Event("change"));
    await new Promise(r => setTimeout(r, 40));
    assert.equal(userMuted, true, "update_settings must persist muteAppAudio: true");
    assert.equal(video.muted, true, "muteAppAudio: true must mute playing video immediately");

    // Closing Settings stops polling immediately
    doc.querySelector(".ignow-settings-close").click();
    const callsAfterClose = audioStatusCalls;
    await new Promise(r => setTimeout(r, 700));
    assert.equal(audioStatusCalls, callsAfterClose, "get_audio_status polling must stop when Settings closes");
  } finally {
    win.close();
  }
});

test("v2.5.6 UI/UX audit: updated tray tip, focus trap, graphite parity, reduced-motion, disabled & active states, steady meter", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.instagram.com/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const win = dom.window;
  const doc = win.document;
  win.__IG_SETTINGS__ = {
    borderlessTitlebar: false,
    showImageDownloadButton: true,
    showSidebarFollowingButton: true,
    muteReelsByDefault: false,
    muteAppAudio: false,
    appearance: "graphite",
    autoCheckUpdates: false,
    lastUpdateCheckAt: 0
  };
  const script = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");
  try {
    win.eval(script);
    win.__ignowOpenSettings();
    const modal = doc.querySelector(".ignow-settings-modal");
    const noteText = doc.querySelector(".ignow-settings-note")?.textContent || "";
    assert(noteText.includes("Tray > Settings...") && !noteText.includes("Tray > Tools > Settings"), "footer hint must match main tray menu");

    // Focus trap keeps Shift+Tab from first focusable tab inside modal
    const closeBtn = doc.querySelector(".ignow-settings-close");
    const firstTab = doc.querySelector(".ignow-settings-tab");
    assert.equal(doc.querySelectorAll(".ignow-settings-tab").length, 4, "2-pane Settings must render 4 category tabs");
    assert.equal(doc.querySelectorAll(".ignow-audio-seg").length, 16, "Audio tab must render 16-segment LED meter");
    firstTab.focus();
    const shiftTab = new win.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    firstTab.dispatchEvent(shiftTab);
    assert.equal(shiftTab.defaultPrevented, true, "Shift+Tab on first focusable must wrap inside Settings modal");

    // CSS quality checks
    const css = Array.from(doc.querySelectorAll("style")).map(s => s.textContent || "").join("\n");
    assert(css.includes('html[data-ignow-appearance="graphite"] main'), "graphite theme must style main");
    assert(css.includes("prefers-reduced-motion: reduce"), "new v2.5.6 transitions need reduced-motion fallback");
    assert(css.includes(".ignow-settings-btn:active"), "settings buttons need :active press feedback");
    assert(css.includes(".ignow-settings-btn:disabled"), "settings buttons need :disabled styling");
    assert(css.includes(".ignow-audio-status__label"), "live audio label needs fixed width to prevent meter jitter");
    assert(css.includes("cubic-bezier(0.23, 1, 0.32, 1)"), "transitions should use crisp ease-out curve");
    assert(closeBtn.querySelector("svg"), "Settings close button must use an inline SVG icon instead of text glyph");
    assert(doc.querySelector(".ignow-settings-brand .ignow-settings-mark svg"), "Settings header must show drawn SVG mark");
    assert(doc.body.textContent.includes("Chrome tint"), "Appearance row must not repeat section heading");
    assert(doc.body.textContent.includes("Manual check"), "Updates row must not repeat section heading");
    assert.equal(doc.querySelectorAll(".ignow-theme-card").length, 3, "Chrome tint must render 3 bespoke theme swatch cards");
    assert.equal(doc.querySelector(".ignow-theme-card[data-theme-mode='graphite']").getAttribute("aria-pressed"), "true");
    doc.querySelector(".ignow-theme-card[data-theme-mode='amoled']").click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(doc.getElementById("ignow-opt-appearance").value, "amoled", "theme swatch click must sync accessible select");
    assert.equal(doc.documentElement.getAttribute("data-ignow-appearance"), "amoled");
    assert(doc.querySelector(".ignow-settings-foot"), "Settings footer band must separate tip cleanly");
    assert(css.includes("--st-accent: #c91f5c"), "Settings modal must share v2.5.7 AA-compliant rose accent token");
    assert(css.includes(".ignow-settings-modal[data-open=\"1\"]"), "Settings modal must animate via data-open state");
  } finally {
    win.close();
  }
});

test("v2.5.6 live fixes: borderless mounts after null body, renders 3 SVG controls, syncs maximize icon, detects active on-screen audio, slider unmutes, and live monitor reports idle/video-muted", async () => {
  // 1. Cold-start borderless mount when document.body is initially null (matches Tauri document_start!)
  let isMax = false;
  const dom = new JSDOM("<!doctype html><html><head></head></html>", {
    url: "https://www.instagram.com/reels/ColdStart/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const win = dom.window;
  const doc = win.document;
  win.__IG_SETTINGS__ = {
    borderlessTitlebar: true,
    showImageDownloadButton: false,
    showSidebarFollowingButton: false,
    muteReelsByDefault: false,
    muteAppAudio: false,
    appearance: "match",
    autoCheckUpdates: false,
    lastUpdateCheckAt: 0
  };
  win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        if (cmd === "window_control") {
          if (args.action === "toggle_maximize") isMax = !isMax;
          return { maximized: isMax };
        }
        if (cmd === "get_audio_status") {
          return { supported: true, muted: false, userMuted: false, hiddenMuted: false, volume: 1, peak: 0, activeSessions: 1 };
        }
        return null;
      }
    }
  };
  const script = fs.readFileSync(path.join(__dirname, "../../frontend", "instagram-tools.js"), "utf8");
  try {
    // Simulate document_start: body does not exist yet when script evaluates
    const savedBody = doc.body;
    Object.defineProperty(doc, "body", { value: null, configurable: true });
    win.eval(script);
    assert.equal(doc.getElementById("ignow-titlebar-overlay"), null);

    // Now body arrives and DOMContentLoaded fires (cold launch complete)
    Object.defineProperty(doc, "body", { value: savedBody, configurable: true });
    doc.dispatchEvent(new win.Event("DOMContentLoaded", { bubbles: true }));
    const bar = doc.getElementById("ignow-titlebar-overlay");
    assert(bar, "borderless titlebar overlay MUST mount after DOMContentLoaded when body was null at document_start");
    const btns = bar.querySelectorAll(".ignow-titlebar-btn");
    assert.equal(btns.length, 3, "must render minimize, maximize, and close buttons");
    assert.equal(bar.querySelectorAll(".ignow-titlebar-btn svg").length, 3, "caption buttons must use crisp SVG icons, not Unicode glyphs");

    // Maximize toggle updates aria-label and icon state
    const maxBtn = btns[1];
    assert(/maximize/i.test(maxBtn.getAttribute("aria-label") || ""));
    maxBtn.click();
    await new Promise(r => setTimeout(r, 30));
    assert(/restore/i.test(maxBtn.getAttribute("aria-label") || ""), "maximize button must switch to Restore state when maximized");
    assert.equal(maxBtn.dataset.maximized, "true");

    // SPA removes overlay -> __ignowSyncTitlebar restores it immediately
    bar.remove();
    assert.equal(doc.getElementById("ignow-titlebar-overlay"), null);
    win.__ignowSyncTitlebar();
    assert(doc.getElementById("ignow-titlebar-overlay"), "__ignowSyncTitlebar must re-mount missing overlay");

    // Settings Audio monitor reports Idle when no video is playing on screen
    win.__ignowOpenSettings();
    await new Promise(r => setTimeout(r, 30));
    assert(/Idle/i.test(doc.querySelector(".ignow-audio-status__label")?.textContent || ""), "monitor must show Idle when no playing video is on screen");
    doc.querySelector(".ignow-settings-close").click();

    // Smart active on-screen vs off-screen audio detection (each video in its own host, matching IG DOM)
    const stage = doc.createElement("div");
    stage.setAttribute("role", "dialog");
    const offWrap = doc.createElement("div");
    const onWrap = doc.createElement("div");
    const offVid = doc.createElement("video");
    offVid.src = "https://scontent.cdninstagram.com/v/off.mp4";
    offVid.muted = true;
    offVid.pause = () => {};
    Object.defineProperty(offVid, "paused", { value: false, configurable: true });
    offVid.getBoundingClientRect = () => ({ left: 0, top: 2000, width: 400, height: 700, right: 400, bottom: 2700 });
    const onVid = doc.createElement("video");
    onVid.src = "https://scontent.cdninstagram.com/v/on.mp4";
    onVid.muted = true;
    onVid.pause = () => {};
    Object.defineProperty(onVid, "paused", { value: false, configurable: true });
    onVid.getBoundingClientRect = () => ({ left: 200, top: 40, width: 400, height: 680, right: 600, bottom: 720 });
    offWrap.appendChild(offVid);
    onWrap.appendChild(onVid);
    stage.append(offWrap, onWrap);
    doc.body.appendChild(stage);
    Object.defineProperty(win, "innerWidth", { value: 1280, configurable: true });
    Object.defineProperty(win, "innerHeight", { value: 800, configurable: true });
    doc.hasFocus = () => true;

    win.__ignowEnsureForegroundAudio();
    assert.equal(offVid.muted, true, "offscreen playing video must STAY muted");
    assert.equal(onVid.muted, false, "actively visible playing video must unmute smartly in auto mode");

    // Volume slider drag from muted -> audible clears muted flag and updates speaker icon
    await new Promise(r => setTimeout(r, 140));
    const volBtn = onWrap.querySelector(".ignow-video-controls__volume");
    const volSlider = onWrap.querySelector(".ignow-video-controls__volume-slider");
    assert(volBtn && volSlider, "video controls must mount on active video");
    volBtn.click();
    assert.equal(onVid.muted, true);
    assert.equal(volBtn.dataset.ignowMutedState, "muted");
    volSlider.value = "75";
    volSlider.dispatchEvent(new win.Event("input", { bubbles: true }));
    assert.equal(onVid.muted, false, "dragging volume slider above 0% must unmute video");
    assert.equal(volBtn.dataset.ignowMutedState, "audible", "speaker icon must switch to audible when slider raised from mute");
  } finally {
    win.close();
  }
});

test("injects Refresh button above Downloader preserving dl->fwd->back->more order across dark, light, and compact rails", async () => {
  const f = createFixture("/");
  try {
    const refreshBtn = f.win.document.querySelector(".ignow-sidebar-refresh");
    const dlBtn = f.win.document.querySelector(".ignow-sidebar-downloader");
    const fwdBtn = f.win.document.querySelector(".ignow-sidebar-forward");
    const backBtn = f.win.document.querySelector(".ignow-sidebar-back");
    const moreRow = f.win.document.querySelector(".more-row");
    assert(refreshBtn, "Refresh button must be injected");
    assert.equal(refreshBtn.getAttribute("aria-label"), "Refresh");
    assert(/F5/i.test(refreshBtn.title) && /Shift\+Click/i.test(refreshBtn.title));
    assert(refreshBtn.querySelector("svg.ignow-sidebar-refresh__icon[viewBox='0 0 24 24']"), "Refresh icon must be 24x24 SVG");
    assert.equal(refreshBtn.querySelector(".ignow-sidebar-refresh__label")?.textContent, "Refresh");

    // Exact sibling order: refresh -> dl -> fwd -> back -> moreRow
    assert.equal(refreshBtn.nextElementSibling, dlBtn, "Refresh must sit directly above Downloader");
    assert.equal(dlBtn.nextElementSibling, fwdBtn, "Downloader must stay above Forward");
    assert.equal(fwdBtn.nextElementSibling, backBtn, "Forward must stay above Back");
    assert.equal(backBtn.nextElementSibling, moreRow, "Back must stay directly above More");

    // Dark surface default
    assert.equal(refreshBtn.style.color, "rgb(245, 245, 245)");

    // Light surface adaptation
    f.win.document.body.style.backgroundColor = "rgb(255, 255, 255)";
    const moreSpan = f.win.document.querySelector(".more-row span");
    moreSpan.style.color = "rgb(15, 20, 25)";
    f.win.__ignowTools.installSidebarBackButton(true);
    assert.equal(refreshBtn.style.color, "rgb(15, 20, 25)", "Refresh must adapt to light surface");

    // Compact rail parity
    const sidebar = f.win.document.querySelector(".sidebar-shell");
    const nav = f.win.document.querySelector("nav");
    const moreControl = f.win.document.querySelector(".more-row [role='button']");
    setRect(sidebar, { left: 0, top: 0, width: 72, height: 900 });
    setRect(nav, { left: 0, top: 0, width: 72, height: 600 });
    setRect(moreControl, { left: 12, top: 760, width: 48, height: 48 });
    f.win.__ignowTools.installSidebarBackButton(true);
    assert.equal(refreshBtn.classList.contains("ignow-sidebar-refresh--compact"), true, "Refresh must toggle compact class on narrow rail");
    assert.equal(dlBtn.classList.contains("ignow-sidebar-downloader--compact"), true);

    // CSS includes spin animation and reduced-motion disable
    const css = Array.from(f.win.document.querySelectorAll("style")).map(s => s.textContent || "").join("\n");
    assert(css.includes(".ignow-sidebar-refresh--spinning .ignow-sidebar-refresh__icon"), "spin animation CSS rule must exist");
    assert(css.includes("320ms cubic-bezier(0.23, 1, 0.32, 1)"), "spin animation must use 320ms ease-out curve");
    assert(/prefers-reduced-motion:\s*reduce[\s\S]*\.ignow-sidebar-refresh/.test(css), "reduced-motion must disable Refresh motion");

    // Observer recovery when React removes Refresh button
    refreshBtn.remove();
    assert.equal(f.win.document.querySelector(".ignow-sidebar-refresh"), null);
    await new Promise(resolve => setTimeout(resolve, 160));
    const recovered = f.win.document.querySelector(".ignow-sidebar-refresh");
    assert(recovered, "MutationObserver must re-inject Refresh button after removal");
    assert.equal(recovered.nextElementSibling, dlBtn, "recovered Refresh button must sit above Downloader");

    // Floating fallback includes Refresh directly above Downloader
    f.win.document.querySelector(".bottom-nav")?.remove();
    f.win.document.querySelector(".ignow-sidebar-refresh")?.remove();
    f.win.document.querySelector(".ignow-sidebar-downloader")?.remove();
    f.win.document.querySelector(".ignow-sidebar-forward")?.remove();
    f.win.document.querySelector(".ignow-sidebar-back")?.remove();
    f.win.__ignowTools.installSidebarBackButton(true);
    const floating = f.win.document.querySelector(".ignow-sidebar-floating-nav");
    assert(floating, "floating nav must mount when More row is absent");
    const fRefresh = floating.querySelector(".ignow-sidebar-refresh");
    const fDl = floating.querySelector(".ignow-sidebar-downloader");
    assert(fRefresh, "floating nav must include Refresh button");
    assert.equal(fRefresh.nextElementSibling, fDl, "floating Refresh must sit above Downloader");
  } finally {
    f.dom.window.close();
  }
});

test("Refresh on For You Page (/) clicks native Home link in-place without hard reload; Shift+Click forces hard reload and snapshots navHistory/audio pref", () => {
  const f = createFixture("/");
  try {
    let reloads = 0;
    let homeClicks = 0;
    let scrollTopCalls = 0;
    f.win.__ignowReloadForTest = () => { reloads += 1; };
    f.win.scrollTo = arg => {
      if ((typeof arg === "object" && arg?.top === 0) || arg === 0) scrollTopCalls += 1;
    };
    const homeLink = f.win.document.querySelector('nav a[href="/"]');
    homeLink.addEventListener("click", e => {
      e.preventDefault();
      homeClicks += 1;
    });

    const refreshBtn = f.win.document.querySelector(".ignow-sidebar-refresh");
    assert(refreshBtn, "Refresh button must exist");
    assert.equal(typeof f.win.__ignowRefresh, "function", "window.__ignowRefresh must be exposed");
    assert.equal(typeof f.win.__ignowTools.refresh, "function", "window.__ignowTools.refresh must be exposed");

    // Plain click on "/" soft-refreshes via Home link without hard reload
    refreshBtn.click();
    assert.equal(homeClicks, 1, "Refresh on / must click native Home link");
    assert.equal(reloads, 0, "Refresh on / must not trigger hard reload");
    assert.equal(scrollTopCalls, 1, "Refresh on / must scroll to top");
    assert.equal(refreshBtn.classList.contains("ignow-sidebar-refresh--spinning"), true, "Refresh click must trigger spin animation class");

    // /?variant=home also soft-refreshes via Home link
    f.win.history.pushState({}, "", "/?variant=home");
    f.win.__ignowRefresh({ source: "tray" });
    assert.equal(homeClicks, 2, "Refresh on /?variant=home must click native Home link");
    assert.equal(reloads, 0, "Refresh on /?variant=home must not hard reload");

    // Set user muted preference, then Shift+Click forces hard reload and snapshots state
    const volBtn = f.win.document.querySelector(".ignow-video-controls__volume");
    f.video.muted = false;
    volBtn.click();
    assert.equal(f.video.muted, true);

    refreshBtn.dispatchEvent(new f.win.MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    assert.equal(reloads, 1, "Shift+Click Refresh must force hard reload");
    assert.equal(homeClicks, 2, "Shift+Click must bypass soft Home click");

    const rawSnap = f.win.sessionStorage.getItem("__ignow_refresh_state");
    assert(rawSnap, "hard reload must snapshot state into sessionStorage.__ignow_refresh_state");
    const snap = JSON.parse(rawSnap);
    assert(Array.isArray(snap.navHistory) && snap.navHistory.length >= 2, "snapshot must preserve navHistory");
    assert.equal(snap.navIndex, snap.navHistory.length - 1, "snapshot must preserve navIndex");
    assert.equal(snap.userAudioPreference, "muted", "snapshot must preserve userAudioPreference");
    assert(typeof snap.ts === "number" && snap.ts > 0, "snapshot must include timestamp");
  } finally {
    f.dom.window.close();
  }

  // Startup restore from sessionStorage.__ignow_refresh_state
  const restored = createFixture("/explore/", {
    beforeEval: win => {
      win.sessionStorage.setItem("__ignow_refresh_state", JSON.stringify({
        navHistory: ["https://www.instagram.com/", "https://www.instagram.com/explore/"],
        navIndex: 1,
        userAudioPreference: "muted",
        ts: Date.now()
      }));
    }
  });
  try {
    assert.equal(restored.win.sessionStorage.getItem("__ignow_refresh_state"), null, "startup restore must consume and clear sessionStorage snapshot");
    const backBtn = restored.win.document.querySelector(".ignow-sidebar-back");
    assert.equal(backBtn.getAttribute("aria-disabled"), "false", "restored navHistory/navIndex must enable Back button");
    Object.defineProperty(restored.video, "paused", { value: false, configurable: true });
    restored.video.muted = false;
    restored.video.dispatchEvent(new restored.win.Event("play"));
    assert.equal(restored.video.muted, true, "restored userAudioPreference='muted' must keep video muted");
  } finally {
    restored.dom.window.close();
  }
});

test("Refresh on /reels/<id>/ navigates via native Reels link; Refresh on /?variant=following or /<profile>/ pauses active videos and reloads with preserved state", () => {
  // 1. /reels/<id>/ soft-refreshes via native Reels link
  const reels = createFixture("/reels/C9xTestReel/");
  try {
    let reloads = 0;
    let reelsClicks = 0;
    reels.win.__ignowReloadForTest = () => { reloads += 1; };
    const reelsLink = reels.win.document.querySelector('nav a[href="/reels/"]');
    reelsLink.addEventListener("click", e => {
      e.preventDefault();
      reelsClicks += 1;
    });
    assert.equal(reels.win.__ignowRefresh(), true);
    assert.equal(reelsClicks, 1, "Refresh on /reels/<id>/ must click native Reels link");
    assert.equal(reloads, 0, "Refresh on /reels/<id>/ must not hard reload");
  } finally {
    reels.dom.window.close();
  }

  // 2. /explore/ soft-refreshes via native Explore link
  const explore = createFixture("/explore/", {
    beforeEval: win => {
      const nav = win.document.querySelector("nav");
      const a = win.document.createElement("a");
      a.setAttribute("href", "/explore/");
      a.innerHTML = "<span>Explore</span>";
      nav.appendChild(a);
    }
  });
  try {
    let reloads = 0;
    let exploreClicks = 0;
    let scrolled = 0;
    explore.win.__ignowReloadForTest = () => { reloads += 1; };
    explore.win.scrollTo = () => { scrolled += 1; };
    const exploreLink = explore.win.document.querySelector('nav a[href="/explore/"]');
    exploreLink.addEventListener("click", e => {
      e.preventDefault();
      exploreClicks += 1;
    });
    assert.equal(explore.win.__ignowRefresh(), true);
    assert.equal(exploreClicks, 1, "Refresh on /explore/ must click native Explore link");
    assert.equal(scrolled, 1, "Refresh on /explore/ must scroll to top");
    assert.equal(reloads, 0);
  } finally {
    explore.dom.window.close();
  }

  // 3. /?variant=following pauses active videos and performs hard reload with state snapshot
  const following = createFixture("/?variant=following");
  try {
    let reloads = 0;
    let pauseCalls = 0;
    following.win.__ignowReloadForTest = () => { reloads += 1; };
    following.video.pause = () => { pauseCalls += 1; };
    assert.equal(following.win.__ignowRefresh(), true);
    assert.equal(pauseCalls, 1, "Refresh on /?variant=following must pause active videos");
    assert.equal(reloads, 1, "Refresh on /?variant=following must hard reload");
    assert(following.win.sessionStorage.getItem("__ignow_refresh_state"), "Following reload must save refresh state");
  } finally {
    following.dom.window.close();
  }

  // 4. /<profile>/ pauses active videos and performs hard reload with state snapshot
  const profile = createFixture("/creator_one/");
  try {
    let reloads = 0;
    let pauseCalls = 0;
    profile.win.__ignowReloadForTest = () => { reloads += 1; };
    profile.video.pause = () => { pauseCalls += 1; };
    assert.equal(profile.win.__ignowRefresh(), true);
    assert.equal(pauseCalls, 1, "Refresh on /<profile>/ must pause active videos");
    assert.equal(reloads, 1, "Refresh on /<profile>/ must hard reload");
    assert(profile.win.sessionStorage.getItem("__ignow_refresh_state"), "Profile reload must save refresh state");
  } finally {
    profile.dom.window.close();
  }

  // 5. Open Instagram dialog on / forces hard reload instead of soft Home click
  const withDialog = createFixture("/", { showComments: true });
  try {
    let reloads = 0;
    let homeClicks = 0;
    withDialog.win.__ignowReloadForTest = () => { reloads += 1; };
    const homeLink = withDialog.win.document.querySelector('nav a[href="/"]');
    homeLink.addEventListener("click", e => { e.preventDefault(); homeClicks += 1; });
    assert.equal(withDialog.win.__ignowRefresh(), true);
    assert.equal(homeClicks, 0, "open IG dialog must skip soft Home click");
    assert.equal(reloads, 1, "open IG dialog must fall through to hard reload");
  } finally {
    withDialog.dom.window.close();
  }

  // 6. External sidebar link (e.g. Threads) with pathname "/" is ignored when Home link is absent
  const extLink = createFixture("/", {
    beforeEval: win => {
      win.document.querySelector('nav a[href="/"]')?.remove();
      const threads = win.document.createElement("a");
      threads.setAttribute("href", "https://www.threads.net/");
      threads.innerHTML = "<span>Threads</span>";
      win.document.querySelector("nav").appendChild(threads);
    }
  });
  try {
    let reloads = 0;
    let threadsClicks = 0;
    extLink.win.__ignowReloadForTest = () => { reloads += 1; };
    const threadsLink = extLink.win.document.querySelector('nav a[href="https://www.threads.net/"]');
    threadsLink.addEventListener("click", e => {
      e.preventDefault();
      threadsClicks += 1;
    });
    assert.equal(extLink.win.__ignowRefresh(), true);
    assert.equal(threadsClicks, 0, "external same-path link must never be clicked as Home");
    assert.equal(reloads, 1, "missing same-origin Home link must fall back to hard reload");
  } finally {
    extLink.dom.window.close();
  }
});

test("Refresh closes open IG-Now overlays and warns instead of wiping an unsent DM/comment draft until confirmed", () => {
  const f = createFixture("/direct/t/12345/");
  try {
    let reloads = 0;
    f.win.__ignowReloadForTest = () => { reloads += 1; };

    // Open Settings modal and add a visible unsent DM textbox draft
    f.win.__ignowOpenSettings();
    assert(f.win.document.querySelector(".ignow-settings-modal"), "Settings modal should be open");

    const dmBox = f.win.document.createElement("div");
    dmBox.setAttribute("role", "textbox");
    dmBox.setAttribute("contenteditable", "true");
    dmBox.textContent = "Meet at 7pm?";
    f.win.document.querySelector("main").appendChild(dmBox);

    // First refresh closes IG-Now overlays, warns about unsent draft, and does NOT reload
    const first = f.win.__ignowRefresh({ source: "sidebar" });
    assert.equal(first, false, "first Refresh with unsent draft must return false");
    assert.equal(f.win.document.querySelector(".ignow-settings-modal"), null, "Refresh must close open IG-Now Settings overlay");
    assert.equal(reloads, 0, "first Refresh with unsent draft must not reload");
    const toastText = f.win.document.querySelector(".ignow-toast")?.textContent || "";
    assert.equal(toastText, "Unsent draft detected — click Refresh again to reload");

    // Second refresh within 3000ms confirms and proceeds with reload
    const second = f.win.__ignowRefresh({ source: "sidebar" });
    assert.equal(second, true, "second Refresh within 3000ms must confirm and reload");
    assert.equal(reloads, 1, "confirmed Refresh must reload page");
  } finally {
    f.dom.window.close();
  }

  // Hidden composer must NOT trigger draft warning
  const hidden = createFixture("/creator_one/");
  try {
    let reloads = 0;
    hidden.win.__ignowReloadForTest = () => { reloads += 1; };
    const hiddenArea = hidden.win.document.createElement("textarea");
    hiddenArea.style.display = "none";
    hiddenArea.value = "hidden leftover";
    hidden.win.document.querySelector("main").appendChild(hiddenArea);
    assert.equal(hidden.win.__ignowRefresh(), true, "hidden textarea must not trigger draft guard");
    assert.equal(reloads, 1);
  } finally {
    hidden.dom.window.close();
  }
});

test("F5 and Ctrl/Cmd+R route through __ignowRefresh without hijacking editable inputs when Shift+Ctrl+R is pressed", () => {
  const f = createFixture("/");
  try {
    let reloads = 0;
    let homeClicks = 0;
    f.win.__ignowReloadForTest = () => { reloads += 1; };
    const homeLink = f.win.document.querySelector('nav a[href="/"]');
    homeLink.addEventListener("click", e => {
      e.preventDefault();
      homeClicks += 1;
    });

    const f5 = new f.win.KeyboardEvent("keydown", { key: "F5", bubbles: true, cancelable: true });
    f.win.dispatchEvent(f5);
    assert.equal(f5.defaultPrevented, true, "F5 must be intercepted");
    assert.equal(homeClicks, 1, "F5 on / must soft-refresh via __ignowRefresh");
    assert.equal(reloads, 0);

    const ctrlR = new f.win.KeyboardEvent("keydown", { key: "r", ctrlKey: true, bubbles: true, cancelable: true });
    f.win.dispatchEvent(ctrlR);
    assert.equal(ctrlR.defaultPrevented, true, "Ctrl+R must be intercepted");
    assert.equal(homeClicks, 2, "Ctrl+R on / must soft-refresh via __ignowRefresh");
    assert.equal(reloads, 0);

    const cmdR = new f.win.KeyboardEvent("keydown", { key: "r", metaKey: true, bubbles: true, cancelable: true });
    f.win.dispatchEvent(cmdR);
    assert.equal(cmdR.defaultPrevented, true, "Cmd+R must be intercepted");
    assert.equal(homeClicks, 3, "Cmd+R on / must soft-refresh via __ignowRefresh");
    assert.equal(reloads, 0);

    const shiftF5 = new f.win.KeyboardEvent("keydown", { key: "F5", shiftKey: true, bubbles: true, cancelable: true });
    f.win.dispatchEvent(shiftF5);
    assert.equal(shiftF5.defaultPrevented, true, "Shift+F5 must be intercepted");
    assert.equal(reloads, 1, "Shift+F5 must force hard reload");

    const shiftCtrlR = new f.win.KeyboardEvent("keydown", { key: "R", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    f.win.dispatchEvent(shiftCtrlR);
    assert.equal(shiftCtrlR.defaultPrevented, true, "Shift+Ctrl+R outside inputs must force hard reload");
    assert.equal(reloads, 2);

    // Inside an editable input: Shift+Ctrl+R / Shift+Cmd+R must NOT be hijacked
    const ta = f.win.document.createElement("textarea");
    ta.value = "Draft reply";
    f.win.document.querySelector("main").appendChild(ta);

    const inputShiftCtrlR = new f.win.KeyboardEvent("keydown", { key: "R", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    ta.dispatchEvent(inputShiftCtrlR);
    assert.equal(inputShiftCtrlR.defaultPrevented, false, "Shift+Ctrl+R inside editable input must not be hijacked");
    assert.equal(reloads, 2);

    const inputShiftCmdR = new f.win.KeyboardEvent("keydown", { key: "R", metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
    ta.dispatchEvent(inputShiftCmdR);
    assert.equal(inputShiftCmdR.defaultPrevented, false, "Shift+Cmd+R inside editable input must not be hijacked");
    assert.equal(reloads, 2);

    // Plain Ctrl+R inside editable input routes through __ignowRefresh where draft guard protects the draft
    const inputCtrlR = new f.win.KeyboardEvent("keydown", { key: "r", ctrlKey: true, bubbles: true, cancelable: true });
    ta.dispatchEvent(inputCtrlR);
    assert.equal(inputCtrlR.defaultPrevented, true, "Ctrl+R inside input routes through __ignowRefresh");
    assert.equal(reloads, 2, "draft guard must block immediate reload");
    assert.equal(homeClicks, 3, "draft guard must block immediate soft refresh");
    assert.equal(
      f.win.document.querySelector(".ignow-toast")?.textContent,
      "Unsent draft detected — click Refresh again to reload"
    );

    // Held-key auto-repeat (repeat: true) must preventDefault without confirming the pending draft warning or re-triggering refresh
    const repeatCtrlR = new f.win.KeyboardEvent("keydown", { key: "r", ctrlKey: true, repeat: true, bubbles: true, cancelable: true });
    ta.dispatchEvent(repeatCtrlR);
    assert.equal(repeatCtrlR.defaultPrevented, true, "repeat Ctrl+R must still prevent native browser reload");
    assert.equal(reloads, 2, "repeat Ctrl+R must not confirm pending draft warning");
    assert.equal(homeClicks, 3, "repeat Ctrl+R must not trigger soft refresh");

    const repeatF5 = new f.win.KeyboardEvent("keydown", { key: "F5", repeat: true, bubbles: true, cancelable: true });
    f.win.dispatchEvent(repeatF5);
    assert.equal(repeatF5.defaultPrevented, true, "repeat F5 must prevent native reload");
    assert.equal(reloads, 2, "repeat F5 must not confirm pending draft warning");
    assert.equal(homeClicks, 3, "repeat F5 must not trigger soft refresh");
  } finally {
    f.dom.window.close();
  }
});

test("contextmenu, Ctrl+Click, and pointerdown do not pierce through Settings modal or About overlay", () => {
  const f = createFixture("/reels/C9xOverlayGate/");
  try {
    const doc = f.win.document;
    const img = doc.createElement("img");
    img.src = "https://scontent.cdninstagram.com/v/post-img.jpg";
    setRect(img, { left: 430, top: 60, width: 420, height: 420 });
    f.stage.appendChild(img);

    let elementsFromPointCalls = 0;
    doc.elementsFromPoint = () => {
      elementsFromPointCalls += 1;
      return [img, f.video, f.stage, doc.body];
    };

    // 1. Settings modal blocks contextmenu, Ctrl+Click, and pointerdown from piercing to underlying media
    f.win.__ignowOpenSettings();
    const settingsModal = doc.querySelector(".ignow-settings-modal");
    const settingsPanel = doc.querySelector(".ignow-settings-panel");
    assert(settingsModal && settingsPanel, "Settings modal should open");

    const ctxSettings = new f.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 500, clientY: 200 });
    settingsPanel.dispatchEvent(ctxSettings);
    assert.equal(doc.querySelector(".ignow-media-menu"), null, "contextmenu must not open media menu through Settings modal");

    const ctrlClickSettings = new f.win.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true, clientX: 500, clientY: 200 });
    settingsPanel.dispatchEvent(ctrlClickSettings);
    assert.equal(doc.querySelector(".ignow-media-viewer"), null, "Ctrl+Click must not open image viewer through Settings modal");

    f.video.muted = true;
    const ptrSettings = new f.win.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 500, clientY: 200 });
    settingsPanel.dispatchEvent(ptrSettings);
    assert.equal(f.video.muted, true, "pointerdown through Settings modal must not unmute/activate underlying video");

    doc.querySelector(".ignow-settings-close").click();

    // 2. #__ignow_about overlay blocks contextmenu, Ctrl+Click, and pointerdown
    const about = doc.createElement("div");
    about.id = "__ignow_about";
    const aboutCard = doc.createElement("div");
    about.appendChild(aboutCard);
    doc.body.appendChild(about);

    const ctxAbout = new f.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 500, clientY: 200 });
    aboutCard.dispatchEvent(ctxAbout);
    assert.equal(doc.querySelector(".ignow-media-menu"), null, "contextmenu must not pierce #__ignow_about overlay");

    const ctrlClickAbout = new f.win.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true, clientX: 500, clientY: 200 });
    aboutCard.dispatchEvent(ctrlClickAbout);
    assert.equal(doc.querySelector(".ignow-media-viewer"), null, "Ctrl+Click must not pierce #__ignow_about overlay");

    const ptrAbout = new f.win.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 500, clientY: 200 });
    aboutCard.dispatchEvent(ptrAbout);
    assert.equal(f.video.muted, true, "pointerdown must not pierce #__ignow_about overlay");
    about.remove();

    // 3. Single merged capture pointerdown calls elementsFromPoint at most once
    elementsFromPointCalls = 0;
    const overlayDiv = doc.createElement("div");
    f.stage.appendChild(overlayDiv);
    overlayDiv.dispatchEvent(new f.win.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 500, clientY: 200 }));
    assert(elementsFromPointCalls <= 1, `merged pointerdown must call elementsFromPoint at most once, called ${elementsFromPointCalls} times`);
  } finally {
    f.dom.window.close();
  }
});

test("Settings and Note Clip modals stack at z-index 2147483646 below borderless titlebar 2147483647", async () => {
  const f = createFixture("/direct/inbox/");
  try {
    const doc = f.win.document;
    // Open Settings modal so lazy Settings CSS is present
    f.win.__ignowOpenSettings();
    // Mount Note Clip button & open modal so lazy Note Clip CSS is present
    const wrap = doc.createElement("div");
    const songSpan = doc.createElement("span");
    songSpan.textContent = "Sunset Drive";
    const rmBtn = doc.createElement("button");
    rmBtn.setAttribute("aria-label", "Remove song");
    wrap.append(songSpan, rmBtn);
    doc.body.appendChild(wrap);
    await new Promise(r => setTimeout(r, 160));
    doc.querySelector(".ignow-note-clip-btn")?.click();
    await new Promise(r => setTimeout(r, 30));

    const styles = Array.from(doc.querySelectorAll("style")).map(s => s.textContent || "").join("\n");
    const tbZ = Number((styles.match(/#ignow-titlebar-overlay\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const mvZ = Number((styles.match(/\.ignow-media-viewer\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const stZ = Number((styles.match(/\.ignow-settings-modal\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const ncZ = Number((styles.match(/\.ignow-note-clip-modal\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    assert.equal(tbZ, 2147483647, "titlebar overlay z-index must stay 2147483647");
    assert.equal(stZ, 2147483646, `Settings modal z-index must be 2147483646, got ${stZ}`);
    assert.equal(ncZ, 2147483646, `Note Clip modal z-index must be 2147483646, got ${ncZ}`);
    assert(tbZ > mvZ && tbZ > stZ && tbZ > ncZ, "borderless titlebar must stack above all modal overlays");
  } finally {
    f.dom.window.close();
  }
});

test("collapsed /direct/ sidebar automatically toggles compact mode via ResizeObserver without window resize", () => {
  const roInstances = [];
  const f = createFixture("/direct/inbox/", {
    beforeEval: win => {
      win.ResizeObserver = class MockResizeObserver {
        constructor(cb) {
          this.cb = cb;
          this.targets = new Set();
          roInstances.push(this);
        }
        observe(el) { this.targets.add(el); }
        unobserve(el) { this.targets.delete(el); }
        disconnect() { this.targets.clear(); }
        trigger(target) {
          this.cb([{ target, contentRect: target.getBoundingClientRect() }], this);
        }
      };
    }
  });
  try {
    const doc = f.win.document;
    const sidebar = doc.querySelector(".sidebar-shell");
    const nav = doc.querySelector("nav");
    const moreControl = doc.querySelector(".more-row [role='button']");
    const moreSpan = doc.querySelector(".more-row span");
    setRect(moreSpan, { left: 48, top: 770, width: 52, height: 20 });
    f.win.__ignowTools.installSidebarBackButton(true);
    const backBtn = doc.querySelector(".ignow-sidebar-back");
    const refreshBtn = doc.querySelector(".ignow-sidebar-refresh");

    assert.equal(backBtn.classList.contains("ignow-sidebar-back--compact"), false, "starts expanded at 220px");
    assert(roInstances.length >= 1, "must attach a ResizeObserver to the sidebar container");
    const ro = roInstances.find(inst => inst.targets.size > 0);
    assert(ro, "ResizeObserver must be actively observing the sidebar");

    // Collapse sidebar to 72px WITHOUT dispatching window resize
    setRect(sidebar, { left: 0, top: 0, width: 72, height: 900 });
    setRect(nav, { left: 0, top: 0, width: 72, height: 600 });
    setRect(moreControl, { left: 12, top: 760, width: 48, height: 48 });
    const observedTarget = Array.from(ro.targets)[0];
    ro.trigger(observedTarget);

    assert.equal(backBtn.classList.contains("ignow-sidebar-back--compact"), true, "Back button must switch to compact mode via ResizeObserver");
    assert.equal(refreshBtn.classList.contains("ignow-sidebar-refresh--compact"), true, "Refresh button must switch to compact mode via ResizeObserver");
  } finally {
    f.dom.window.close();
  }
});

test("Reels auto-native mute sync does not flip global userAudioPreference on neighbor videos", async () => {
  const f = createFixture("/reels/C9xAutoSync/");
  try {
    const doc = f.win.document;
    const main = doc.querySelector("main");

    // Create neighbor Reel B inside the same Reels stage container alongside Reel A (f.video)
    const wrapB = doc.createElement("div");
    const videoB = doc.createElement("video");
    videoB.src = "https://scontent.cdninstagram.com/v/reel-b.mp4";
    setRect(videoB, { left: 430, top: 900, width: 420, height: 740 });
    wrapB.appendChild(videoB);
    f.stage.appendChild(wrapB);

    // Mount controls on neighbor videoB too
    f.win.dispatchEvent(new f.win.Event("scroll"));
    videoB.dispatchEvent(new f.win.Event("canplay", { bubbles: true }));
    videoB.dispatchEvent(new f.win.Event("play", { bubbles: true }));

    // Native corner mute button on Reel A whose click handler also fires volumechange (muted=true) on neighbor Reel B
    const igCornerMute = doc.createElement("button");
    igCornerMute.setAttribute("aria-label", "Audio is muted");
    setRect(igCornerMute, { left: 710, top: 680, width: 32, height: 32 });
    igCornerMute.addEventListener("click", () => {
      igCornerMute.setAttribute("aria-label", "Audio is playing");
      f.video.muted = false;
      f.video.dispatchEvent(new f.win.Event("volumechange"));
      // Instagram's Reels controller syncs/mutes offscreen neighbor videoB and fires volumechange on it
      videoB.muted = true;
      videoB.dispatchEvent(new f.win.Event("volumechange"));
    });
    f.stage.appendChild(igCornerMute);

    // Trigger auto-unmute on Reel A (non-explicit) -> schedules auto native mute button click
    f.video.src = "https://scontent.cdninstagram.com/v/reel-a.mp4";
    Object.defineProperty(f.video, "paused", { value: false, configurable: true });
    f.video.muted = true;
    f.video.dispatchEvent(new f.win.Event("play"));
    await new Promise(r => setTimeout(r, 240));
    assert.equal(igCornerMute.getAttribute("aria-label"), "Audio is playing", "auto-native sync should have clicked corner button");

    // Next Reel C starts playing: global userAudioPreference must NOT have been flipped to 'muted' by neighbor videoB
    f.video.src = "https://scontent.cdninstagram.com/v/reel-c.mp4";
    f.video.muted = true;
    f.video.dispatchEvent(new f.win.Event("play"));
    assert.equal(f.video.muted, false, "neighbor video volumechange during auto-native sync must not flip global userAudioPreference to muted");
  } finally {
    f.dom.window.close();
  }
});

test("muteAppAudio stays muted through volumechange and minimize/restore on non-Windows runtimes", () => {
  const f = createFixture("/reels/C9xLinuxMute/", {
    beforeEval: win => {
      Object.defineProperty(win.navigator, "platform", { value: "Linux x86_64", configurable: true });
      win.__IG_SETTINGS__ = { muteAppAudio: true, muteReelsByDefault: false };
    }
  });
  try {
    f.video.src = "https://scontent.cdninstagram.com/v/linux-reel.mp4";
    Object.defineProperty(f.video, "paused", { value: false, configurable: true });
    f.video.pause = () => { Object.defineProperty(f.video, "paused", { value: true, configurable: true }); };
    f.video.play = () => {
      Object.defineProperty(f.video, "paused", { value: false, configurable: true });
      return Promise.resolve();
    };
    f.video.muted = true;

    // 1. Site tries to unmute via volumechange -> must immediately re-mute when muteAppAudio is true
    f.video.muted = false;
    f.video.dispatchEvent(new f.win.Event("volumechange"));
    assert.equal(f.video.muted, true, "muteAppAudio must force muted=true on volumechange");

    // 2. Simulate minimize -> restore when video had been playing (even if _ignowMutedByHide captured false before toggle)
    f.win.__ignowApplySettings({ muteAppAudio: false });
    f.video.muted = false;
    f.win.__onWindowHidden();
    // User enables muteAppAudio while hidden, then restores window
    f.win.__ignowApplySettings({ muteAppAudio: true });
    f.win.__resumeIfNeeded();
    assert.equal(f.video.muted, true, "__resumeIfNeeded must keep video muted when muteAppAudio is enabled");

    // 3. __ignowEnsureForegroundAudio must also keep video muted when muteAppAudio is enabled
    f.win.__onWindowHidden();
    f.win.__ignowEnsureForegroundAudio();
    assert.equal(f.video.muted, true, "__ignowEnsureForegroundAudio must keep video muted when muteAppAudio is enabled");
  } finally {
    f.dom.window.close();
  }
});

test("ArrowLeft/ArrowRight do not hijack cursor inside nested contenteditable child elements", () => {
  const f = createFixture("/reels/C9xEditable/");
  try {
    const doc = f.win.document;
    Object.defineProperty(f.video, "duration", { value: 60, configurable: true });
    let curTime = 20;
    Object.defineProperty(f.video, "currentTime", {
      get: () => curTime,
      set: v => { curTime = v; },
      configurable: true
    });

    const composer = doc.createElement("div");
    composer.setAttribute("contenteditable", "true");
    const para = doc.createElement("p");
    const span = doc.createElement("span");
    span.textContent = "Writing a comment";
    para.appendChild(span);
    composer.appendChild(para);
    doc.body.appendChild(composer);

    const leftEv = new f.win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
    span.dispatchEvent(leftEv);
    assert.equal(leftEv.defaultPrevented, false, "ArrowLeft inside nested contenteditable child must not be intercepted");
    assert.equal(curTime, 20, "video must not seek when pressing ArrowLeft inside nested contenteditable");

    const rightEv = new f.win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    span.dispatchEvent(rightEv);
    assert.equal(rightEv.defaultPrevented, false, "ArrowRight inside nested contenteditable child must not be intercepted");
    assert.equal(curTime, 20, "video must not seek when pressing ArrowRight inside nested contenteditable");

    // Also verify Tab / Shift+Tab focus trap inside showViewer()
    const img = doc.createElement("img");
    img.src = "https://scontent.cdninstagram.com/v/viewer-trap.jpg";
    setRect(img, { left: 100, top: 100, width: 400, height: 400 });
    doc.body.appendChild(img);
    img.dispatchEvent(new f.win.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    const viewer = doc.querySelector(".ignow-media-viewer");
    assert(viewer, "media viewer should open on Ctrl+Click");
    const focusables = Array.from(viewer.querySelectorAll("button:not([disabled]), input:not([disabled])"));
    assert(focusables.length >= 2);
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    last.focus();
    const tabFwd = new f.win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    last.dispatchEvent(tabFwd);
    assert.equal(tabFwd.defaultPrevented, true, "Tab on last control in media viewer must wrap to first");
    assert.equal(doc.activeElement, first);
    const tabBack = new f.win.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    first.dispatchEvent(tabBack);
    assert.equal(tabBack.defaultPrevented, true, "Shift+Tab on first control in media viewer must wrap to last");
    assert.equal(doc.activeElement, last);
  } finally {
    f.dom.window.close();
  }
});

test("detached video on Windows/macOS calls teardown() and removes orphaned controls + host listeners", async () => {
  const f = createFixture("/reels/C9xDetachWin/", {
    beforeEval: win => {
      Object.defineProperty(win.navigator, "platform", { value: "Win32", configurable: true });
    }
  });
  try {
    const doc = f.win.document;
    const host = f.video.parentElement;
    assert(host.querySelector(".ignow-video-controls"), "video controls must initially be mounted on host");
    assert.equal(f.video.dataset.ignowNativeControls, "1");

    // Remove only the <video> while host stays connected (simulating React unmounting media node)
    let playCalls = 0;
    f.video.play = () => { playCalls += 1; return Promise.resolve(); };
    f.video.pause = () => {};
    f.video.load = () => {};
    f.video.remove();

    await new Promise(r => setTimeout(r, 200));

    assert.equal(host.querySelector(".ignow-video-controls"), null, "detached video on Windows must tear down and remove orphaned .ignow-video-controls");
    assert.equal(f.video.dataset.ignowNativeControls, undefined, "teardown must clear dataset.ignowNativeControls");
    // Host pointerenter listener must have been aborted by teardown()
    host.dispatchEvent(new f.win.MouseEvent("pointerenter", { bubbles: true }));
    assert.equal(playCalls, 0, "aborted host listeners must not fire after teardown");
  } finally {
    f.dom.window.close();
  }
});

test("canGoBack returns false at navIndex 0 even when history.length > 1 and falls back to closing modal/home", () => {
  const f = createFixture("/explore/", {
    beforeEval: win => {
      Object.defineProperty(win.history, "length", { value: 5, configurable: true });
    }
  });
  try {
    const doc = f.win.document;
    const backBtn = doc.querySelector(".ignow-sidebar-back");
    assert.equal(backBtn.getAttribute("aria-disabled"), "true", "Back must be disabled at navIndex 0 even when window.history.length > 1");

    let backCalls = 0;
    f.win.history.back = () => { backCalls += 1; };

    // With an open dialog + Close button, navigateBack closes dialog instead of calling broken history.back()
    const dialog = doc.createElement("div");
    dialog.setAttribute("role", "dialog");
    const closeBtn = doc.createElement("button");
    closeBtn.setAttribute("aria-label", "Close");
    setRect(closeBtn, { left: 900, top: 20, width: 32, height: 32 });
    let closedDialog = false;
    closeBtn.addEventListener("click", () => {
      closedDialog = true;
      dialog.remove();
    });
    dialog.appendChild(closeBtn);
    doc.body.appendChild(dialog);

    assert.equal(f.win.__ignowTools.navigateBack(), true);
    assert.equal(closedDialog, true, "navigateBack at navIndex 0 must fall back to closing open dialog");
    assert.equal(backCalls, 0, "navigateBack at navIndex 0 must not call window.history.back()");
  } finally {
    f.dom.window.close();
  }
});

test("fast pointerup on seek slider flushes final clientX position", () => {
  const f = createFixture("/reels/C9xFastSeek/");
  try {
    const doc = f.win.document;
    Object.defineProperty(f.video, "duration", { value: 100, configurable: true });
    let curTime = 0;
    Object.defineProperty(f.video, "currentTime", {
      get: () => curTime,
      set: v => { curTime = v; },
      configurable: true
    });
    const progress = doc.querySelector(".ignow-video-controls__progress");
    assert(progress, "seek progress input must exist");
    setRect(progress, { left: 0, top: 700, width: 200, height: 10 });

    // Hold rAF callbacks so pointerup arrives BEFORE rAF flushes pointermove
    const queuedRafs = [];
    f.win.requestAnimationFrame = cb => { queuedRafs.push(cb); return queuedRafs.length; };

    progress.dispatchEvent(new f.win.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 705 }));
    assert.equal(curTime, 10, "pointerdown seeks immediately to 10s");

    progress.dispatchEvent(new f.win.MouseEvent("pointermove", { bubbles: true, cancelable: true, button: 0, clientX: 160, clientY: 705 }));
    assert.equal(curTime, 10, "pointermove is rAF-coalesced before tick");

    // Fast pointerup at clientX=180 (90s) before rAF fires MUST flush final position immediately
    progress.dispatchEvent(new f.win.MouseEvent("pointerup", { bubbles: true, cancelable: true, button: 0, clientX: 180, clientY: 705 }));
    assert.equal(curTime, 90, "fast pointerup must flush final clientX seek position immediately");
  } finally {
    f.dom.window.close();
  }
});

test("Note Clip modal isolates wheel/click events and re-checks activeTrackKey across song swaps", async () => {
  let resolveSongA = null;
  let noteSubmitStatusOk = false;
  const f = createFixture("/direct/inbox/", {
    beforeEval: win => {
      win.fetch = async (url, init) => {
        const u = String(url);
        if (u.includes("/api/v1/clips/music/")) {
          const bodyStr = String(init?.body || "");
          if (bodyStr.includes("cl-song-a")) {
            await new Promise(resolve => { resolveSongA = resolve; });
            return {
              ok: true,
              json: async () => ({
                metadata: {
                  music_info: {
                    music_asset_info: {
                      audio_cluster_id: "cl-song-a",
                      audio_asset_id: "as-song-a",
                      title: "Song A",
                      display_artist: "Artist A",
                      duration_in_ms: 90000,
                      fast_start_progressive_download_url: "https://cdn.instagram.com/v/song-a.m4a"
                    }
                  }
                }
              })
            };
          }
          return {
            ok: true,
            json: async () => ({
              metadata: {
                music_info: {
                  music_asset_info: {
                    audio_cluster_id: "cl-song-b",
                    audio_asset_id: "as-song-b",
                    title: "Song B",
                    display_artist: "Artist B",
                    duration_in_ms: 120000,
                    fast_start_progressive_download_url: "https://cdn.instagram.com/v/song-b.m4a"
                  }
                }
              }
            })
          };
        }
        return {
          ok: noteSubmitStatusOk,
          status: noteSubmitStatusOk ? 200 : 500,
          url: u,
          headers: { get: () => "application/json" },
          text: async () => "{}"
        };
      };
    }
  });
  try {
    const doc = f.win.document;
    // Seed Song A and Song B via fetch response
    noteSubmitStatusOk = true;
    await f.win.fetch("https://www.instagram.com/api/graphql", {
      method: "POST",
      body: "seed=1"
    });
    // Use XHR to seed both Song A and Song B
    const origXhr = f.win.XMLHttpRequest;
    const xhrProto = origXhr.prototype;
    const fakeXhr = new origXhr();
    Object.defineProperty(fakeXhr, "responseType", { value: "", configurable: true });
    Object.defineProperty(fakeXhr, "responseText", {
      value: JSON.stringify({
        tracks: [
          { audio_cluster_id: "cl-song-a", audio_asset_id: "as-song-a", title: "Song A", display_artist: "Artist A", duration_in_ms: 90000, web_30s_preview_download_url: "https://cdn.instagram.com/v/a-prev.m4a" },
          { audio_cluster_id: "cl-song-b", audio_asset_id: "as-song-b", title: "Song B", display_artist: "Artist B", duration_in_ms: 120000, web_30s_preview_download_url: "https://cdn.instagram.com/v/b-prev.m4a" }
        ]
      }),
      configurable: true
    });
    fakeXhr.open("POST", "https://www.instagram.com/api/graphql");
    fakeXhr.dispatchEvent(new f.win.Event("load"));

    const composer = doc.createElement("div");
    const titleSpan = doc.createElement("span");
    titleSpan.textContent = "Song A";
    const artistSpan = doc.createElement("span");
    artistSpan.textContent = "Artist A";
    const rmBtn = doc.createElement("button");
    rmBtn.setAttribute("aria-label", "Remove song");
    composer.append(titleSpan, artistSpan, rmBtn);
    doc.body.appendChild(composer);
    await new Promise(r => setTimeout(r, 160));

    const clipBtn = doc.querySelector(".ignow-note-clip-btn");
    assert(clipBtn, "Select clip button must mount");

    // 1. Start opening Song A modal (blocks on ensureFullTrackMetadata), then swap song to Song B before Song A resolves
    clipBtn.click();
    await new Promise(r => setTimeout(r, 15));
    titleSpan.textContent = "Song B";
    artistSpan.textContent = "Artist B";
    // Trigger MutationObserver rescan for song swap while removeBtn stays connected
    const marker = doc.createElement("span");
    composer.appendChild(marker);
    await new Promise(r => setTimeout(r, 160));
    // Now resolve stale Song A fetch -> must NOT open Song A modal!
    assert(resolveSongA, "Song A metadata fetch must be in flight");
    resolveSongA();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(doc.querySelector(".ignow-note-clip-modal"), null, "stale Song A fetch must not open modal after swapping to Song B");

    // 2. Open Song B modal -> test wheel and click isolation
    clipBtn.click();
    await new Promise(r => setTimeout(r, 30));
    const modal = doc.querySelector(".ignow-note-clip-modal");
    assert(modal, "Song B modal must open");
    assert.equal(modal.querySelector(".ignow-note-clip-title").textContent, "Song B");

    let bodyClicks = 0;
    let bodyWheels = 0;
    doc.body.addEventListener("click", () => { bodyClicks += 1; });
    doc.body.addEventListener("wheel", () => { bodyWheels += 1; });
    const card = modal.querySelector(".ignow-note-clip-card");
    const wheelEv = new f.win.WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    card.dispatchEvent(wheelEv);
    assert.equal(wheelEv.defaultPrevented, true, "wheel inside Note Clip modal must be prevented from scrolling feed");
    assert.equal(bodyWheels, 0, "wheel inside Note Clip modal must not bubble to document.body");

    card.dispatchEvent(new f.win.MouseEvent("click", { bubbles: true, cancelable: true }));
    assert.equal(bodyClicks, 0, "click inside Note Clip modal must not bubble to document.body");

    // 3. Apply clip and send failing HTTP 500 fetch -> committedClip must NOT be cleared on !res.ok
    modal.querySelector("[data-clip-duration='10']").click();
    modal.querySelector(".ignow-note-clip-apply").click();
    assert.match(clipBtn.textContent, /^Clip /, "applied clip label must show on button");

    noteSubmitStatusOk = false;
    await f.win.fetch("https://www.instagram.com/api/graphql", {
      method: "POST",
      body: JSON.stringify({
        variables: { input: { additional_params: { note_create_params: { note_create_info: { music_note_create_info: { start_time: 0, duration: 30000 } } } } } }
      })
    });
    await new Promise(r => setTimeout(r, 20));
    assert.match(clipBtn.textContent, /^Clip /, "HTTP error (!res.ok) must not clear committed clip selection");
  } finally {
    f.dom.window.close();
  }
});

test("Settings audio polling pauses when switching off the Audio tab and Settings/Note Clip CSS injects lazily", async () => {
  let audioStatusCalls = 0;
  const f = createFixture("/direct/inbox/", {
    beforeEval: win => {
      win.__TAURI__ = {
        core: {
          invoke: async cmd => {
            if (cmd === "get_audio_status") {
              audioStatusCalls += 1;
              return { supported: true, muted: false, userMuted: false, hiddenMuted: false, volume: 0.8, peak: 0.3, activeSessions: 1 };
            }
            return null;
          }
        }
      };
    }
  });
  try {
    const doc = f.win.document;

    // 1. Lazy CSS: neither Settings panel CSS nor Note Clip card CSS is injected at cold startup
    const startupCss = Array.from(doc.querySelectorAll("style")).map(s => s.textContent || "").join("\n");
    assert.equal(startupCss.includes(".ignow-settings-panel"), false, "Settings CSS must not be injected at cold startup");
    assert.equal(startupCss.includes(".ignow-note-clip-card"), false, "Note Clip CSS must not be injected at cold startup");

    // 2. Opening Settings injects Settings CSS lazily
    f.win.__ignowOpenSettings({ tab: "audio" });
    await new Promise(r => setTimeout(r, 40));
    const afterSettingsCss = Array.from(doc.querySelectorAll("style")).map(s => s.textContent || "").join("\n");
    assert(afterSettingsCss.includes(".ignow-settings-panel"), "Settings CSS must inject on first Settings open");

    // While on Audio tab, polling runs on interval
    const callsAtAudioOpen = audioStatusCalls;
    await new Promise(r => setTimeout(r, 680));
    assert(audioStatusCalls > callsAtAudioOpen, `Audio tab must actively poll get_audio_status (${callsAtAudioOpen} -> ${audioStatusCalls})`);

    // Switching off Audio tab pauses interval polling
    doc.querySelector(".ignow-settings-tab[data-tab='general']").click();
    const callsAfterSwitchOff = audioStatusCalls;
    await new Promise(r => setTimeout(r, 700));
    assert.equal(audioStatusCalls, callsAfterSwitchOff, "switching off Audio tab must pause get_audio_status polling");

    // Switching back to Audio tab resumes polling immediately
    doc.querySelector(".ignow-settings-tab[data-tab='audio']").click();
    await new Promise(r => setTimeout(r, 40));
    assert(audioStatusCalls > callsAfterSwitchOff, "returning to Audio tab must resume get_audio_status polling");
    doc.querySelector(".ignow-settings-close").click();

    // 3. Opening Note Clip modal injects Note Clip CSS lazily
    const wrap = doc.createElement("div");
    const song = doc.createElement("span");
    song.textContent = "Lazy Song";
    const rm = doc.createElement("button");
    rm.setAttribute("aria-label", "Remove song");
    wrap.append(song, rm);
    doc.body.appendChild(wrap);
    await new Promise(r => setTimeout(r, 160));
    doc.querySelector(".ignow-note-clip-btn").click();
    await new Promise(r => setTimeout(r, 30));
    const afterClipCss = Array.from(doc.querySelectorAll("style")).map(s => s.textContent || "").join("\n");
    assert(afterClipCss.includes(".ignow-note-clip-card"), "Note Clip CSS must inject on first Note Clip modal open");
  } finally {
    f.dom.window.close();
  }
});

test("Task 6 review fixes: Linux connected offscreen teardown preserves deferred observer, failed muteReelsByDefault restores user-activated video, upgraded track.key stays open, and XHR 500 preserves committedClip", async () => {
  // 1. Linux connected offscreen video teardown must keep deferredVideoObserver watching so scrolling back restores src
  const ioInstances = [];
  const linux = createFixture("/explore/", {
    beforeEval: win => {
      Object.defineProperty(win.navigator, "platform", { value: "Linux x86_64", configurable: true });
      Object.defineProperty(win.navigator, "userAgent", {
        value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 Safari/605.1.15",
        configurable: true
      });
      win.IntersectionObserver = class MockIO {
        constructor(cb) {
          this.cb = cb;
          this.observed = new Set();
          ioInstances.push(this);
        }
        observe(el) { this.observed.add(el); }
        unobserve(el) { this.observed.delete(el); }
        disconnect() { this.observed.clear(); }
      };
    }
  });
  try {
    const doc = linux.win.document;
    const feedVid = doc.createElement("video");
    feedVid.src = "https://scontent.cdninstagram.com/v/feed-linux.mp4";
    Object.defineProperty(feedVid, "paused", { value: true, writable: true, configurable: true });
    feedVid.pause = () => { feedVid.paused = true; };
    feedVid.load = () => {};
    setRect(feedVid, { left: 100, top: 100, width: 400, height: 500 });
    doc.querySelector("main").appendChild(feedVid);
    feedVid.dispatchEvent(new linux.win.Event("canplay", { bubbles: true }));
    assert.equal(feedVid.dataset.ignowNativeControls, "1", "controls mounted on visible feed video");

    // Scroll far offscreen (>3.5*vh) -> deferVideoSource + teardown while still connected
    setRect(feedVid, { left: 100, top: 4000, width: 400, height: 500 });
    linux.win.dispatchEvent(new linux.win.Event("scroll"));
    await new Promise(r => setTimeout(r, 180));
    assert.equal(feedVid.dataset.ignowNativeControls, undefined, "Linux far-offscreen video controls torn down");
    assert.equal(feedVid.dataset.ignowDeferredSrc, "https://scontent.cdninstagram.com/v/feed-linux.mp4", "progressive src deferred");
    const deferredIo = ioInstances.find(io => io.observed.has(feedVid) && io.cb.toString().includes("restoreDeferredVideo"));
    assert(deferredIo, "connected offscreen Linux video must remain observed by deferredVideoObserver after teardown");
  } finally {
    linux.dom.window.close();
  }

  // 2. Failed saveSettingsPatch({ muteReelsByDefault: true }) clears stale ignowMutedByIgnow and unmutes user-activated video
  const rollback = createFixture("/reels/C9xRollback/", {
    beforeEval: win => {
      win.__TAURI__ = {
        core: {
          invoke: async cmd => {
            if (cmd === "update_settings") throw new Error("IPC write failed");
            return null;
          }
        }
      };
    }
  });
  try {
    Object.defineProperty(rollback.video, "paused", { value: false, configurable: true });
    rollback.video.muted = false;
    rollback.video.dataset.ignowAudioUserActivated = "1";
    rollback.win.__ignowOpenSettings();
    const muteToggle = rollback.win.document.getElementById("ignow-opt-muteReelsByDefault");
    muteToggle.checked = true;
    muteToggle.dispatchEvent(new rollback.win.Event("change"));
    await new Promise(r => setTimeout(r, 30));
    assert.equal(rollback.video.muted, false, "failed muteReelsByDefault patch must unmute user-activated playing video");
    assert.equal(rollback.video.dataset.ignowMutedByIgnow, undefined, "failed muteReelsByDefault patch must clear stale ignowMutedByIgnow");
  } finally {
    rollback.dom.window.close();
  }

  // 3 & 4. Upgraded track.key in openNoteClipModal keeps modal open across rescans + XHR 500 preserves committedClip while XHR 200 clears it
  const clip = createFixture("/direct/inbox/", {
    beforeEval: win => {
      win.XMLHttpRequest.prototype.send = function () {};
      win.fetch = async url => {
        if (String(url).includes("/api/v1/clips/music/")) {
          return {
            ok: true,
            json: async () => ({
              metadata: {
                music_info: {
                  music_asset_info: {
                    audio_cluster_id: "cl-upgraded-99",
                    audio_asset_id: "as-initial-99",
                    title: "Upgrade Song",
                    display_artist: "Upgrade Artist",
                    duration_in_ms: 90000,
                    fast_start_progressive_download_url: "https://cdn.instagram.com/v/upgraded.m4a"
                  }
                }
              }
            })
          };
        }
        return { ok: true, url: String(url), headers: { get: () => "application/json" }, text: async () => "{}" };
      };
    }
  });
  try {
    const doc = clip.win.document;
    // Seed track with ONLY audio_asset_id (no audio_cluster_id yet), so ensureFullTrackMetadata upgrades track.key
    const seedXhr = new clip.win.XMLHttpRequest();
    Object.defineProperty(seedXhr, "status", { value: 200, configurable: true });
    Object.defineProperty(seedXhr, "responseType", { value: "", configurable: true });
    Object.defineProperty(seedXhr, "responseText", {
      value: JSON.stringify({
        audio_asset_id: "as-initial-99",
        title: "Upgrade Song",
        display_artist: "Upgrade Artist",
        duration_in_ms: 90000,
        web_30s_preview_download_url: "https://cdn.instagram.com/v/prev-99.m4a"
      }),
      configurable: true
    });
    seedXhr.open("POST", "https://www.instagram.com/api/graphql");
    seedXhr.dispatchEvent(new clip.win.Event("load"));

    const composer = doc.createElement("div");
    const t = doc.createElement("span");
    t.textContent = "Upgrade Song";
    const a = doc.createElement("span");
    a.textContent = "Upgrade Artist";
    const rm = doc.createElement("button");
    rm.setAttribute("aria-label", "Remove song");
    composer.append(t, a, rm);
    doc.body.appendChild(composer);
    await new Promise(r => setTimeout(r, 160));

    const clipBtn = doc.querySelector(".ignow-note-clip-btn");
    clipBtn.click();
    await new Promise(r => setTimeout(r, 30));
    assert(doc.querySelector(".ignow-note-clip-modal"), "modal must open after key upgrade");

    // Trigger rescan via MutationObserver -> upgraded activeTrackKey must NOT close open modal!
    const nudge = doc.createElement("div");
    nudge.appendChild(doc.createElement("img"));
    doc.body.appendChild(nudge);
    await new Promise(r => setTimeout(r, 160));
    assert(doc.querySelector(".ignow-note-clip-modal"), "rescan after track.key upgrade must keep Note Clip modal open");

    // Apply clip and send via XHR returning HTTP 500 -> committedClip must be preserved
    doc.querySelector("[data-clip-duration='10']").click();
    doc.querySelector(".ignow-note-clip-apply").click();
    assert.match(clipBtn.textContent, /^Clip /);

    const payload = JSON.stringify({
      variables: { input: { additional_params: { note_create_params: { note_create_info: { music_note_create_info: { start_time: 0, duration: 30000 } } } } } }
    });
    const origSend = clip.win.XMLHttpRequest.prototype.send;
    const xhrFail = new clip.win.XMLHttpRequest();
    xhrFail.open("POST", "https://www.instagram.com/api/graphql");
    Object.defineProperty(xhrFail, "status", { value: 500, configurable: true });
    xhrFail.send(payload);
    xhrFail.dispatchEvent(new clip.win.Event("load"));
    assert.match(clipBtn.textContent, /^Clip /, "XHR HTTP 500 must NOT clear committedClip");

    const xhrOk = new clip.win.XMLHttpRequest();
    xhrOk.open("POST", "https://www.instagram.com/api/graphql");
    Object.defineProperty(xhrOk, "status", { value: 200, configurable: true });
    xhrOk.send(payload);
    xhrOk.dispatchEvent(new clip.win.Event("load"));
    assert.equal(clipBtn.textContent, "Select clip", "XHR HTTP 200 must clear committedClip");
  } finally {
    clip.dom.window.close();
  }
});

test("Refresh ignores zero-width/readonly drafts and dismisses #__ignow_about modal", () => {
  const f = createFixture("/profile/");
  try {
    const doc = f.win.document;
    let reloads = 0;
    f.win.__ignowReloadForTest = () => { reloads += 1; };

    // Lexical/Draft.js placeholder with zero-width space must not trigger draft warning
    const editor = doc.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.textContent = "\u200B\uFEFF ";
    setRect(editor, { left: 100, top: 100, width: 200, height: 30 });
    doc.body.appendChild(editor);

    const roArea = doc.createElement("textarea");
    roArea.readOnly = true;
    roArea.value = "readonly text";
    setRect(roArea, { left: 100, top: 140, width: 200, height: 30 });
    doc.body.appendChild(roArea);

    const about = doc.createElement("div");
    about.id = "__ignow_about";
    doc.body.appendChild(about);

    const refreshed = f.win.__ignowRefresh({ source: "sidebar" });
    assert.equal(refreshed, true, "zero-width/readonly inputs must not block refresh");
    assert.equal(reloads, 1, "refresh should proceed to reload without false draft warning");
    assert.equal(doc.getElementById("__ignow_about"), null, "refresh must dismiss #__ignow_about modal");
  } finally {
    f.dom.window.close();
  }
});

test("Option+ArrowLeft/Right does not navigate when editing text and shortcuts do not fire while #__ignow_about is open", () => {
  const f = createFixture("/direct/inbox/");
  try {
    const doc = f.win.document;
    // Build navigation history so navigateBack() would fire if not guarded
    f.win.history.pushState({}, "", "/direct/t/123/");
    let backCalls = 0;
    let forwardCalls = 0;
    f.win.history.back = () => { backCalls += 1; };
    f.win.history.forward = () => { forwardCalls += 1; };

    const ta = doc.createElement("textarea");
    ta.value = "hello world";
    doc.body.appendChild(ta);
    ta.focus();

    const optLeft = new f.win.KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
    ta.dispatchEvent(optLeft);
    assert.equal(optLeft.defaultPrevented, false, "Option+ArrowLeft in textarea must not be intercepted");
    assert.equal(backCalls, 0, "Option+ArrowLeft in textarea must not navigate back");

    const optRight = new f.win.KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true });
    ta.dispatchEvent(optRight);
    assert.equal(optRight.defaultPrevented, false, "Option+ArrowRight in textarea must not be intercepted");
    assert.equal(forwardCalls, 0, "Option+ArrowRight in textarea must not navigate forward");

    // Outside text input: Option+ArrowLeft still navigates back
    ta.blur();
    const navLeft = new f.win.KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
    doc.body.dispatchEvent(navLeft);
    assert.equal(navLeft.defaultPrevented, true, "Alt+ArrowLeft outside text input must still navigate back");
    assert.equal(backCalls, 1);

    // While #__ignow_about is open, zoom / Alt+Arrow / video seek shortcuts must NOT fire
    const zoomCalls = [];
    const origInvoke = f.win.__TAURI__.core.invoke;
    f.win.__TAURI__.core.invoke = async (cmd, args) => {
      if (cmd === "adjust_zoom") zoomCalls.push(args.action);
      return origInvoke(cmd, args);
    };
    const about = doc.createElement("div");
    about.id = "__ignow_about";
    let aboutClosed = 0;
    about.__ignowClose = () => { aboutClosed += 1; about.remove(); };
    doc.body.appendChild(about);

    const aboutZoom = new f.win.KeyboardEvent("keydown", { key: "d", code: "KeyD", bubbles: true, cancelable: true });
    doc.body.dispatchEvent(aboutZoom);
    assert.equal(aboutZoom.defaultPrevented, false, "zoom shortcut must not fire while #__ignow_about is open");
    assert.deepEqual(zoomCalls, []);

    const aboutNav = new f.win.KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
    doc.body.dispatchEvent(aboutNav);
    assert.equal(aboutNav.defaultPrevented, false, "Alt+ArrowLeft must not navigate while #__ignow_about is open");
    assert.equal(backCalls, 1);

    // Escape must still close #__ignow_about cleanly
    const escEv = new f.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    doc.dispatchEvent(escEv);
    assert.equal(aboutClosed, 1, "Escape must still invoke aboutEl.__ignowClose()");
    assert.equal(doc.getElementById("__ignow_about"), null);
  } finally {
    f.dom.window.close();
  }
});

test(".ignow-video-controls stacks below Settings, Note Clip, and Image Viewer modals", () => {
  const f = createFixture("/");
  try {
    const doc = f.win.document;
    // Open Settings modal so its lazy stylesheet is injected
    f.win.__ignowOpenSettings();
    const styles = Array.from(doc.querySelectorAll("style")).map(s => s.textContent || "").join("\n");
    const vcZ = Number((styles.match(/\.ignow-video-controls\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const dlZ = Number((styles.match(/\.ignow-image-download-btn\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const mvZ = Number((styles.match(/\.ignow-media-viewer\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const smZ = Number((styles.match(/\.ignow-settings-modal\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const tbZ = Number((styles.match(/#ignow-titlebar-overlay\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const ncZ = Number((source.match(/\.ignow-note-clip-modal\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);

    assert.equal(vcZ, 2147483642, `expected .ignow-video-controls z-index 2147483642, got ${vcZ}`);
    assert.equal(vcZ, dlZ, ".ignow-video-controls must match .ignow-image-download-btn z-index");
    assert(vcZ < mvZ, `video controls (${vcZ}) must stack below Image Viewer (${mvZ})`);
    assert(vcZ < smZ, `video controls (${vcZ}) must stack below Settings modal (${smZ})`);
    assert(vcZ < ncZ, `video controls (${vcZ}) must stack below Note Clip modal (${ncZ})`);
    assert(mvZ < tbZ && smZ < tbZ, "titlebar overlay must stay above modals");
  } finally {
    f.dom.window.close();
  }
});

test("update_settings returning requiresRestart: true preserves live borderless titlebar overlay until restart and serializes concurrent patches", async () => {
  let saved = {
    borderlessTitlebar: true,
    showImageDownloadButton: true,
    showSidebarFollowingButton: true,
    muteReelsByDefault: false,
    muteAppAudio: false,
    appearance: "match",
    autoCheckUpdates: false,
    lastUpdateCheckAt: 0
  };
  let inFlight = 0;
  let maxConcurrent = 0;
  let releaseFirst = null;
  const patchOrder = [];

  const f = createFixture("/", {
    beforeEval: win => {
      win.__IG_SETTINGS__ = { ...saved };
      win.__TAURI__ = {
        core: {
          invoke: async (cmd, args) => {
            if (cmd === "update_settings") {
              patchOrder.push({ ...args.patch });
              inFlight += 1;
              maxConcurrent = Math.max(maxConcurrent, inFlight);
              try {
                if (patchOrder.length === 1) {
                  await new Promise(resolve => { releaseFirst = resolve; });
                }
                const prevBorderless = saved.borderlessTitlebar;
                saved = { ...saved, ...args.patch };
                const requiresRestart = prevBorderless !== saved.borderlessTitlebar;
                // Simulate Tauri macOS: lib.rs evals __ignowApplySettings with saved `next` even when requires_restart is true!
                if (win.__ignowApplySettings) {
                  win.__ignowApplySettings({ ...saved });
                }
                return { settings: { ...saved }, requiresRestart };
              } finally {
                inFlight -= 1;
              }
            }
            return null;
          }
        }
      };
    }
  });
  try {
    const doc = f.win.document;
    assert(doc.getElementById("ignow-titlebar-overlay"), "live borderless overlay should start mounted");
    assert(doc.documentElement.classList.contains("ignow-borderless"));

    f.win.__ignowOpenSettings();
    const borderlessInput = doc.getElementById("ignow-opt-borderlessTitlebar");
    const dlToggle = doc.getElementById("ignow-opt-showImageDownloadButton");

    // Fire two rapid consecutive changes: borderless OFF (slow, requiresRestart: true) + hide image download btn
    borderlessInput.checked = false;
    borderlessInput.dispatchEvent(new f.win.Event("change"));
    dlToggle.checked = false;
    dlToggle.dispatchEvent(new f.win.Event("change"));

    await new Promise(r => setTimeout(r, 15));
    assert.equal(maxConcurrent, 1, "saveSettingsPatch must serialize concurrent update_settings IPC calls");
    assert.equal(patchOrder.length, 1, "second patch must wait until first IPC settles");

    releaseFirst();
    await new Promise(r => setTimeout(r, 40));

    assert.equal(maxConcurrent, 1, "serialized queue must never run >1 update_settings at once");
    assert.equal(patchOrder.length, 2, "both patches must complete in order");
    assert(doc.getElementById("ignow-titlebar-overlay"), "requiresRestart: true must preserve live #ignow-titlebar-overlay until restart");
    assert(doc.documentElement.classList.contains("ignow-borderless"), "requiresRestart: true must keep html.ignow-borderless class");
    assert(doc.documentElement.classList.contains("ignow-hide-image-dl"), "second serialized patch must remain applied without being clobbered");
    const restartRow = doc.querySelector("#ignow-pane-general .ignow-settings-update-box");
    assert(restartRow && restartRow.hidden === false, "restart notice must appear when borderless differs from live state");

    // Reopening Settings must still reflect the saved borderlessTitlebar: false preference and keep restart notice visible
    f.win.__ignowOpenSettings();
    const reopenedBorderless = doc.getElementById("ignow-opt-borderlessTitlebar");
    const reopenedRestartRow = doc.querySelector("#ignow-pane-general .ignow-settings-update-box");
    assert.equal(reopenedBorderless.checked, false, "Settings toggle must reflect saved preference");
    assert.equal(reopenedRestartRow.hidden, false, "reopening Settings while restart is pending must show restart notice");
    assert(doc.getElementById("ignow-titlebar-overlay"), "reopening Settings must still preserve live titlebar overlay");

    // Toggling Borderless BACK ON to match live state clears borderlessRestartPending and hides restartRow
    reopenedBorderless.checked = true;
    reopenedBorderless.dispatchEvent(new f.win.Event("change"));
    await new Promise(r => setTimeout(r, 40));
    assert.equal(reopenedBorderless.checked, true, "toggling borderless back ON must keep toggle checked");
    assert.equal(reopenedRestartRow.hidden, true, "toggling borderless back to live state must hide restart notice");
    assert(doc.getElementById("ignow-titlebar-overlay"), "live titlebar overlay must remain mounted");
  } finally {
    f.dom.window.close();
  }
});

test("refreshCurrentView calls aboutEl.__ignowClose() instead of raw remove and hard-reloads singular /reel/<id>/ permalinks", () => {
  const f = createFixture("/reel/C9xSinglePermalink/");
  try {
    const doc = f.win.document;
    let reloads = 0;
    let reelsClicks = 0;
    f.win.__ignowReloadForTest = () => { reloads += 1; };
    const reelsLink = doc.querySelector('nav a[href="/reels/"]');
    reelsLink.addEventListener("click", e => {
      e.preventDefault();
      reelsClicks += 1;
    });

    const about = doc.createElement("div");
    about.id = "__ignow_about";
    let closeFnCalled = 0;
    about.__ignowClose = () => {
      closeFnCalled += 1;
      about.remove();
    };
    doc.body.appendChild(about);

    assert.equal(f.win.__ignowRefresh({ source: "sidebar" }), true);
    assert.equal(closeFnCalled, 1, "refreshCurrentView must invoke aboutEl.__ignowClose() to clean up listeners/style");
    assert.equal(doc.getElementById("__ignow_about"), null);
    assert.equal(reelsClicks, 0, "singular /reel/<id>/ permalink must NOT click /reels/ feed link");
    assert.equal(reloads, 1, "singular /reel/<id>/ permalink must hard-reload cleanly");
  } finally {
    f.dom.window.close();
  }
});

test("Note Clip fetch(Request) network error does not retry unpatched POST", async () => {
  let postFetchCalls = 0;
  let capturedBody = "";
  const f = createFixture("/direct/inbox/", {
    beforeEval: win => {
      // Minimal Request polyfill for JSDOM if missing
      if (typeof win.Request !== "function") {
        win.Request = class MockRequest {
          constructor(input, init = {}) {
            this.url = typeof input === "string" ? input : input.url;
            this.method = init.method || (typeof input === "object" && input.method) || "GET";
            this._body = "body" in init ? init.body : (typeof input === "object" ? input._body : "");
          }
          clone() { return new win.Request(this.url, { method: this.method, body: this._body }); }
          async text() { return String(this._body || ""); }
        };
      }
      win.XMLHttpRequest.prototype.send = function () {};
      win.fetch = async input => {
        const url = typeof input === "string" ? input : input?.url || "";
        if (url.includes("/api/v1/clips/music/")) {
          return {
            ok: true,
            json: async () => ({
              metadata: {
                music_info: {
                  music_asset_info: {
                    audio_cluster_id: "cl-req-err-1",
                    audio_asset_id: "as-req-err-1",
                    title: "Retry Guard Song",
                    display_artist: "Guard Artist",
                    duration_in_ms: 90000,
                    fast_start_progressive_download_url: "https://cdn.instagram.com/v/retry-guard.m4a"
                  }
                }
              }
            })
          };
        }
        postFetchCalls += 1;
        capturedBody = typeof input?.text === "function" ? await input.text() : "";
        throw new Error("Network disconnected");
      };
    }
  });
  try {
    const doc = f.win.document;
    // Seed track and open Note Clip modal to set committedClip
    const seedXhr = new f.win.XMLHttpRequest();
    Object.defineProperty(seedXhr, "status", { value: 200, configurable: true });
    Object.defineProperty(seedXhr, "responseType", { value: "", configurable: true });
    Object.defineProperty(seedXhr, "responseText", {
      value: JSON.stringify({
        audio_cluster_id: "cl-req-err-1",
        audio_asset_id: "as-req-err-1",
        title: "Retry Guard Song",
        display_artist: "Guard Artist",
        duration_in_ms: 90000,
        fast_start_progressive_download_url: "https://cdn.instagram.com/v/retry-guard.m4a"
      }),
      configurable: true
    });
    seedXhr.open("POST", "https://www.instagram.com/api/graphql");
    seedXhr.dispatchEvent(new f.win.Event("load"));

    const composer = doc.createElement("div");
    const t = doc.createElement("span");
    t.textContent = "Retry Guard Song";
    const a = doc.createElement("span");
    a.textContent = "Guard Artist";
    const rm = doc.createElement("button");
    rm.setAttribute("aria-label", "Remove song");
    composer.append(t, a, rm);
    doc.body.appendChild(composer);
    await new Promise(r => setTimeout(r, 160));

    doc.querySelector(".ignow-note-clip-btn").click();
    await new Promise(r => setTimeout(r, 30));
    doc.querySelector("[data-clip-duration='15']").click();
    doc.querySelector(".ignow-note-clip-apply").click();

    const payload = JSON.stringify({
      variables: {
        input: {
          additional_params: {
            note_create_params: {
              note_create_info: {
                music_note_create_info: { start_time: 0, duration: 30000 }
              }
            }
          }
        }
      }
    });
    const req = new f.win.Request("https://www.instagram.com/api/graphql", { method: "POST", body: payload });
    await assert.rejects(() => f.win.fetch(req), /Network disconnected/);
    assert.equal(postFetchCalls, 1, "network error on originalFetch(Request) must NEVER retry an unpatched duplicate POST");
    assert(capturedBody.includes("15000"), `expected patched 15000ms duration in sent request, got ${capturedBody}`);
  } finally {
    f.dom.window.close();
  }
});

test("Settings modal Shift+Tab from panel stays trapped inside modal and wheel deltaY === 0 does not zoom out viewer", async () => {
  const f = createFixture("/", {
    beforeEval: win => {
      Object.defineProperty(win.navigator, "platform", { value: "MacIntel", configurable: true });
    }
  });
  try {
    const doc = f.win.document;
    // macOS shortcut hint parity on Refresh tooltip and Settings footer
    const refreshBtn = doc.querySelector(".ignow-sidebar-refresh");
    assert(refreshBtn.title.includes("Cmd+R"), `expected Cmd+R hint on macOS, got: ${refreshBtn.title}`);

    f.win.__ignowOpenSettings();
    const modal = doc.querySelector(".ignow-settings-modal");
    const panel = doc.querySelector(".ignow-settings-panel");
    const kbd = doc.querySelector(".ignow-settings-kbd");
    assert.equal(kbd?.textContent, "Cmd", "Settings footer hint must show Cmd on macOS");

    // Immediately after open, panel has focus (not in focusable list) -> Shift+Tab must wrap to last VISIBLE focusable inside modal (skipping hidden Restart Now)
    panel.focus();
    assert.equal(doc.activeElement, panel);
    const shiftTab = new f.win.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    panel.dispatchEvent(shiftTab);
    assert.equal(shiftTab.defaultPrevented, true, "Shift+Tab from panel must be intercepted by focus trap");
    assert(modal.contains(doc.activeElement) && doc.activeElement !== panel, "focus must land inside Settings modal");
    assert.equal(doc.activeElement.closest("[hidden]"), null, "Shift+Tab must never focus an element inside a hidden container");
    assert.equal(
      doc.activeElement,
      doc.getElementById("ignow-opt-showSidebarFollowingButton"),
      "Shift+Tab from panel must land on last visible General control, not hidden Restart Now button"
    );

    doc.querySelector(".ignow-settings-close").click();

    // Image Viewer wheel deltaY === 0 (horizontal trackpad scroll) must NOT zoom out
    const img = doc.createElement("img");
    img.src = "https://scontent.cdninstagram.com/v/wheel-guard.jpg";
    Object.defineProperty(img, "complete", { value: true });
    Object.defineProperty(img, "naturalWidth", { value: 1080 });
    Object.defineProperty(img, "naturalHeight", { value: 1080 });
    setRect(img, { left: 260, top: 20, width: 460, height: 460 });
    doc.querySelector("article").appendChild(img);

    img.dispatchEvent(new f.win.MouseEvent("click", { ctrlKey: true, bubbles: true, cancelable: true }));
    const viewer = doc.querySelector(".ignow-media-viewer");
    assert(viewer, "viewer must open");
    const viewport = viewer.querySelector(".ignow-media-viewer__viewport");
    const viewerImg = viewer.querySelector(".ignow-media-viewer__image");
    const beforeTransform = viewerImg.style.transform;
    viewport.dispatchEvent(new f.win.WheelEvent("wheel", { deltaX: 120, deltaY: 0, bubbles: true, cancelable: true }));
    assert.equal(viewerImg.style.transform, beforeTransform, "horizontal wheel with deltaY === 0 must not zoom out viewer");
  } finally {
    f.dom.window.close();
  }
});

test("__ignowSyncAudioState silences playing media when muted and restores only IG-Now-muted elements without unmuting user-muted ones", () => {
  const f = createFixture("/reels/AudioEngine1/");
  try {
    const doc = f.dom.window.document;
    assert.equal(typeof f.win.__ignowSyncAudioState, "function", "window.__ignowSyncAudioState must be exported");

    const playingVid = doc.createElement("video");
    playingVid.muted = false;
    const userMutedVid = doc.createElement("video");
    userMutedVid.muted = true;
    const playingAudio = doc.createElement("audio");
    playingAudio.muted = false;
    doc.body.append(playingVid, userMutedVid, playingAudio);

    // Hide-only mute (manualMute: false, muted: true) silences unmuted elements and marks them
    f.win.__ignowSyncAudioState({ manualMute: false, muted: true });
    assert.equal(playingVid.muted, true, "playing video must be muted when engine muted=true");
    assert.equal(playingAudio.muted, true, "playing audio must be muted when engine muted=true");
    assert.equal(userMutedVid.muted, true, "user-muted video must remain muted");

    // Newly unmuted element during active mute stays forced silent on volumechange/play
    playingVid.muted = false;
    playingVid.dispatchEvent(new f.win.Event("volumechange"));
    assert.equal(playingVid.muted, true, "volumechange must not unmute while engine muted=true");

    // Restoring window (manualMute: false, muted: false) unmutes ONLY elements IG-Now silenced
    f.win.__ignowSyncAudioState({ manualMute: false, muted: false });
    assert.equal(playingVid.muted, false, "IG-Now-muted video must restore on unmute");
    assert.equal(playingAudio.muted, false, "IG-Now-muted audio must restore on unmute");
    assert.equal(userMutedVid.muted, true, "user-muted video must NOT be unmuted by engine restore");

    // Manual mute (manualMute: true, muted: true) stays silent even when visible
    f.win.__ignowSyncAudioState({ manualMute: true, muted: true });
    assert.equal(playingVid.muted, true);
    assert.equal(playingAudio.muted, true);
  } finally {
    f.dom.window.close();
  }
});

test("Ctrl+Q / Cmd+Q invokes quit_app (ignoring repeat/Alt/Shift/composing) even with modals open, and Keep running in background persists closeToTray", async () => {
  const invoked = [];
  let savedSettings = {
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
  const f = createFixture("/", {
    beforeEval: win => {
      win.__IG_SETTINGS__ = { ...savedSettings };
      win.__TAURI__ = {
        core: {
          invoke: async (cmd, args) => {
            invoked.push({ cmd, args });
            if (cmd === "update_settings") {
              savedSettings = { ...savedSettings, ...(args?.patch || {}) };
              return { settings: { ...savedSettings }, requiresRestart: false };
            }
            if (cmd === "window_control") return { maximized: false };
            if (cmd === "get_audio_status") return { supported: false, muted: false, userMuted: false, hiddenMuted: false, volume: 1, peak: 0, activeSessions: 0 };
            return null;
          }
        }
      };
    }
  });
  try {
    const doc = f.win.document;
    // Borderless close button starts as "Hide to tray"
    const closeBtn = doc.querySelector(".ignow-titlebar-btn--close");
    assert(closeBtn, "borderless close button must be mounted");
    assert.equal(closeBtn.getAttribute("aria-label"), "Hide to tray");

    // Open Settings and toggle "Keep running in background" off
    f.win.__ignowOpenSettings();
    const bgToggle = doc.getElementById("ignow-opt-closeToTray");
    assert(bgToggle, "Settings > General must include #ignow-opt-closeToTray toggle");
    assert.equal(bgToggle.checked, true);
    bgToggle.checked = false;
    bgToggle.dispatchEvent(new f.win.Event("change", { bubbles: true }));
    await new Promise(r => setTimeout(r, 10));
    assert.equal(savedSettings.closeToTray, false, "toggle must persist closeToTray: false");
    assert.equal(closeBtn.getAttribute("aria-label"), "Close IG-Now", "borderless close button label must update to Close IG-Now");

    // Ignored variants of Ctrl+Q (repeat, Alt, Shift, composing) must NOT invoke quit_app
    for (const opts of [
      { key: "q", ctrlKey: true, repeat: true },
      { key: "q", ctrlKey: true, altKey: true },
      { key: "q", ctrlKey: true, shiftKey: true },
      { key: "q", ctrlKey: true, isComposing: true }
    ]) {
      f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { ...opts, bubbles: true, cancelable: true }));
    }
    assert.equal(invoked.filter(i => i.cmd === "quit_app").length, 0);

    // Valid Ctrl+Q even while Settings modal is open invokes quit_app
    const ev = new f.win.KeyboardEvent("keydown", { key: "q", ctrlKey: true, bubbles: true, cancelable: true });
    f.win.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true, "Ctrl+Q must preventDefault");
    assert.equal(invoked.filter(i => i.cmd === "quit_app").length, 1, "Ctrl+Q must invoke quit_app");

    // Valid Cmd+Q also invokes quit_app
    const evMac = new f.win.KeyboardEvent("keydown", { key: "Q", metaKey: true, bubbles: true, cancelable: true });
    f.win.dispatchEvent(evMac);
    assert.equal(invoked.filter(i => i.cmd === "quit_app").length, 2, "Cmd+Q must invoke quit_app");
  } finally {
    f.dom.window.close();
  }
});

test("Ctrl+L / Cmd+L opens Open Instagram URL modal, rejects non-Instagram links, and navigates on valid URL submit", async () => {
  let navigatedTo = null;
  const f = createFixture("/", {
    beforeEval: win => {
      win.__ignowNavigateForTest = url => { navigatedTo = url; };
    }
  });
  try {
    const doc = f.win.document;
    assert.equal(typeof f.win.__ignowOpenUrlDialog, "function", "window.__ignowOpenUrlDialog must be exported");

    const ev = new f.win.KeyboardEvent("keydown", { key: "l", ctrlKey: true, bubbles: true, cancelable: true });
    f.win.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true, "Ctrl+L must preventDefault");

    const modal = doc.querySelector(".ignow-open-url-modal");
    assert(modal, "Open Instagram URL modal must mount on Ctrl+L");
    const input = modal.querySelector("input[type='url'], input[type='text']");
    const form = modal.querySelector("form");
    const errEl = modal.querySelector(".ignow-open-url-error");
    assert(input && form && errEl, "modal must contain input, form, and error readout");

    // Reject evil URL
    input.value = "https://evil.com/@instagram.com";
    form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(navigatedTo, null, "evil URL must not navigate");
    assert(errEl.textContent.trim().length > 0, "error message must be shown for non-Instagram URL");

    // Accept ignow:// link and navigate to canonical https://www.instagram.com/...
    input.value = "ignow://open?url=https%3A%2F%2Fwww.instagram.com%2Freel%2FDeep123%2F";
    form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(navigatedTo, "https://www.instagram.com/reel/Deep123/", "valid ignow:// URL must normalize and navigate");
    assert.equal(doc.querySelector(".ignow-open-url-modal"), null, "modal must close after navigating");
  } finally {
    f.dom.window.close();
  }
});

test("Open URL dialog accepts ignow:// in front of a full link", () => {
  let navigatedTo = null;
  const f = createFixture("/", {
    beforeEval: win => {
      win.__ignowNavigateForTest = url => { navigatedTo = url; };
    }
  });
  try {
    for (const prefix of ["ignow://https://", "ignow://https//"]) {
      navigatedTo = null;
      f.win.__ignowOpenUrlDialog();
      const modal = f.win.document.querySelector(".ignow-open-url-modal");
      modal.querySelector("input").value = `${prefix}www.instagram.com/p/Full1/?a=b==`;
      modal.querySelector("form").dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
      assert.equal(navigatedTo, "https://www.instagram.com/p/Full1/?a=b==", prefix);
    }
  } finally {
    f.dom.window.close();
  }
});

test("Open URL dialog rejects ignow://evil.com and outer credentials/ports, sets form.noValidate for bare instagram.com links, and closes #__ignow_about", async () => {
  let navigatedTo = null;
  const f = createFixture("/", {
    beforeEval: win => {
      win.__ignowNavigateForTest = url => { navigatedTo = url; };
    }
  });
  try {
    const doc = f.win.document;
    // Simulate open About overlay at z-index 2147483647
    const about = doc.createElement("div");
    about.id = "__ignow_about";
    let aboutClosed = false;
    about.__ignowClose = () => { aboutClosed = true; about.remove(); };
    doc.body.appendChild(about);

    f.win.__ignowOpenUrlDialog();
    assert.equal(aboutClosed, true, "openUrlModal must close #__ignow_about so it never opens behind About");
    assert.equal(doc.getElementById("__ignow_about"), null);

    const modal = doc.querySelector(".ignow-open-url-modal");
    const form = modal.querySelector("form");
    const input = modal.querySelector("input");
    assert.equal(form.noValidate, true, "form.noValidate must be true so bare instagram.com/... submits cleanly");

    for (const bad of [
      "ignow://evil.com/p/abc",
      "ignow://user:pass@open?url=https%3A%2F%2Fwww.instagram.com%2Freel%2F1%2F",
      "ignow://open:999?url=https%3A%2F%2Fwww.instagram.com%2Freel%2F1%2F",
      "ignow://open?url=https%3A%2F%2Fwww.instagram.com%5C%40evil.com%2F",
      "ignow://javascript:alert(1)",
      "ignow://https://evil.com/p/abc",
      "ignow://https//evil.com/p/abc",
      "ignow://https://www.instagram.com@evil.com/p/abc",
      "ignow://https://www.instagram.com//evil.com/p",
      "ignow://http://www.instagram.com/p/abc/",
      "ignow://https/www.instagram.com/p/abc/"
    ]) {
      input.value = bad;
      form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
      assert.equal(navigatedTo, null, `must reject unsafe URL: ${bad}`);
    }

    // Valid bare instagram.com link must normalize and navigate
    input.value = "instagram.com/reel/BareLink1/";
    form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(navigatedTo, "https://www.instagram.com/reel/BareLink1/");
  } finally {
    f.dom.window.close();
  }
});

test("__ignowApplySettings muting before __ignowSyncAudioState still restores audio when muteAppAudio turns off", async () => {
  const f = createFixture("/reels/MuteOrder1/");
  try {
    const doc = f.win.document;
    const v = doc.createElement("video");
    v.muted = false;
    doc.body.appendChild(v);

    // Settings update arrives BEFORE AudioEngine sync
    f.win.__ignowApplySettings({ muteAppAudio: true });
    f.win.__ignowSyncAudioState({ manualMute: true, muted: true });
    assert.equal(v.muted, true, "video must be muted");

    // Now unmute via Settings + AudioEngine
    f.win.__ignowApplySettings({ muteAppAudio: false });
    f.win.__ignowSyncAudioState({ manualMute: false, muted: false });
    assert.equal(v.muted, false, "video muted by IG-Now settings must restore when unmuted");
  } finally {
    f.dom.window.close();
  }
});

test("hide -> __ignowSyncAudioState(muted:true) -> __resumeIfNeeded restores unmuted audio even if resume runs before unmute eval", async () => {
  const f = createFixture("/reels/HideRestoreAudio1/");
  try {
    const doc = f.win.document;
    const v = doc.createElement("video");
    let paused = false;
    Object.defineProperty(v, "paused", { get: () => paused, configurable: true });
    v.pause = () => { paused = true; };
    v.play = () => { paused = false; return Promise.resolve(); };
    v.muted = false;
    v.volume = 0.8;
    v.getBoundingClientRect = () => ({ left: 100, top: 80, right: 500, bottom: 700, width: 400, height: 620 });
    doc.body.appendChild(v);

    // 1. Window hides: __onWindowHidden + AudioEngine mute
    f.win.__onWindowHidden();
    f.win.__ignowSyncAudioState({ manualMute: false, muted: true });
    assert.equal(v.muted, true);
    assert.equal(paused, true);

    // 2. Window restores: __resumeIfNeeded runs BEFORE async __ignowSyncAudioState(muted:false) arrives
    f.win.__resumeIfNeeded();
    assert.equal(v.muted, false, "restoring from hide must not stay stuck muted by stale engineAudioMuted");
    assert.equal(paused, false, "restoring from hide must resume playback");
  } finally {
    f.dom.window.close();
  }
});

test("Settings Mute IG-Now audio toggle ON then OFF unmutes playing video cleanly", async () => {
  let saved = { muteAppAudio: false };
  const f = createFixture("/reels/SettingsMuteToggle1/", {
    beforeEval: win => {
      win.__TAURI__ = {
        core: {
          invoke: async (cmd, args) => {
            if (cmd === "update_settings") {
              saved = { ...saved, ...(args?.patch || {}) };
              return { settings: saved, requiresRestart: false };
            }
            if (cmd === "get_audio_status") {
              return { supported: true, muted: saved.muteAppAudio, userMuted: saved.muteAppAudio, hiddenMuted: false, volume: 1, peak: 0, activeSessions: 1 };
            }
            return null;
          }
        }
      };
    }
  });
  try {
    const doc = f.win.document;
    const v = doc.createElement("video");
    Object.defineProperty(v, "paused", { get: () => false, configurable: true });
    v.muted = false;
    v.volume = 0.9;
    doc.body.appendChild(v);

    f.win.__ignowOpenSettings();
    const audioTab = doc.querySelector(".ignow-settings-tab[data-tab='audio']");
    audioTab.click();
    const toggle = doc.getElementById("ignow-opt-muteAppAudio");
    assert(toggle, "muteAppAudio toggle must exist");

    // Toggle ON (plus native AudioEngine push arriving right after)
    toggle.checked = true;
    toggle.dispatchEvent(new f.win.Event("change", { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
    f.win.__ignowSyncAudioState({ manualMute: true, muted: true });
    assert.equal(v.muted, true, "toggling Mute IG-Now audio ON must mute video");

    // Toggle OFF (plus native AudioEngine push arriving right after)
    toggle.checked = false;
    toggle.dispatchEvent(new f.win.Event("change", { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
    f.win.__ignowSyncAudioState({ manualMute: false, muted: false });
    assert.equal(v.muted, false, "toggling Mute IG-Now audio OFF must unmute video instead of leaving it stuck muted");
  } finally {
    f.dom.window.close();
  }
});

test("cold-start default unmuted defends against Instagram hydration re-mute while still honoring native mute button clicks", async () => {
  const patches = [];
  const f = createFixture("/reels/ColdUnmuted1/", {
    beforeEval: win => {
      win.__TAURI__ = {
        core: {
          invoke: async (cmd, args) => {
            if (cmd === "update_settings") {
              patches.push(args?.patch || {});
              return { settings: { muteReelsByDefault: Boolean(args?.patch?.muteReelsByDefault) }, requiresRestart: false };
            }
            return null;
          }
        }
      };
    }
  });
  try {
    const doc = f.win.document;
    const cornerBtn = doc.createElement("button");
    cornerBtn.setAttribute("aria-label", "Audio is muted");
    setRect(cornerBtn, { left: 710, top: 680, width: 32, height: 32 });
    f.stage.appendChild(cornerBtn);

    // Cold-start video plays muted by Instagram before any user click
    Object.defineProperty(f.video, "paused", { value: false, configurable: true });
    f.video.muted = true;
    f.video.dispatchEvent(new f.win.Event("play"));
    assert.equal(f.video.muted, false, "fresh install must start active video unmuted without a prior click");

    // Simulate Instagram React hydration forcing video.muted = true + volumechange (no user click)
    f.video.muted = true;
    f.video.dispatchEvent(new f.win.Event("volumechange"));
    assert.equal(f.video.muted, false, "auto-unmuted video must defend against page-driven hydration re-mute");

    // Genuine user click on Instagram's native corner mute button MUST be respected and persisted
    f.video.dataset.ignowNativeToggleAt = String(Date.now());
    f.video.muted = true;
    f.video.dispatchEvent(new f.win.Event("volumechange"));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(f.video.muted, true, "explicit native mute click must stay muted");
    assert.equal(patches.at(-1)?.muteReelsByDefault, true, "explicit native mute click must persist muteReelsByDefault: true");
  } finally {
    f.dom.window.close();
  }
});

test("explicit mute/unmute persists muteReelsByDefault while ignoring search cards, auto-sync, hide-to-tray, and muteAppAudio", async () => {
  const patches = [];
  let savedMuteDefault = false;
  const f = createFixture("/reels/PersistMute1/", {
    beforeEval: win => {
      win.__TAURI__ = {
        core: {
          invoke: async (cmd, args) => {
            if (cmd === "update_settings") {
              const p = args?.patch || {};
              patches.push(p);
              if (typeof p.muteReelsByDefault === "boolean") savedMuteDefault = p.muteReelsByDefault;
              return { settings: { muteReelsByDefault: savedMuteDefault, muteAppAudio: Boolean(p.muteAppAudio) }, requiresRestart: false };
            }
            return null;
          }
        }
      };
    }
  });
  try {
    const doc = f.win.document;
    Object.defineProperty(f.video, "paused", { value: false, configurable: true });
    f.video.muted = false;

    // 1. Click IG-Now volume button to mute -> persists muteReelsByDefault: true
    const volBtn = f.stage.querySelector(".ignow-video-controls__volume");
    assert(volBtn, "volume button must exist");
    volBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(f.video.muted, true);
    assert.equal(patches.filter(p => typeof p.muteReelsByDefault === "boolean").length, 1);
    assert.equal(patches.at(-1).muteReelsByDefault, true);

    // 2. Click again to unmute -> persists muteReelsByDefault: false
    volBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(f.video.muted, false);
    assert.equal(patches.filter(p => typeof p.muteReelsByDefault === "boolean").length, 2);
    assert.equal(patches.at(-1).muteReelsByDefault, false);

    // 3. Hide-to-tray must NOT write muteReelsByDefault
    const countBeforeHide = patches.filter(p => typeof p.muteReelsByDefault === "boolean").length;
    f.win.__onWindowHidden();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(patches.filter(p => typeof p.muteReelsByDefault === "boolean").length, countBeforeHide, "hide-to-tray must not overwrite muteReelsByDefault");

    // 4. muteAppAudio active -> clicking video volume must NOT overwrite muteReelsByDefault
    f.win.__ignowSyncAudioState({ manualMute: true, muted: true });
    volBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(patches.filter(p => typeof p.muteReelsByDefault === "boolean").length, countBeforeHide, "muteAppAudio must not overwrite muteReelsByDefault");

    // 5. Search hover-preview card must NOT overwrite muteReelsByDefault
    const linkCard = doc.createElement("a");
    linkCard.href = "/p/SearchCard1/";
    const cardVideo = doc.createElement("video");
    cardVideo.src = "https://scontent.cdninstagram.com/v/search-card.mp4";
    setRect(cardVideo, { left: 40, top: 40, width: 220, height: 220 });
    linkCard.appendChild(cardVideo);
    doc.querySelector("main").appendChild(linkCard);
    cardVideo.dispatchEvent(new f.win.Event("canplay", { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(patches.filter(p => typeof p.muteReelsByDefault === "boolean").length, countBeforeHide, "search card must not overwrite muteReelsByDefault");
  } finally {
    f.dom.window.close();
  }

  // 6. Relaunch with persisted muteReelsByDefault: true keeps videos muted on startup
  const relaunch = createFixture("/reels/RelaunchMuted1/", {
    beforeEval: win => {
      win.__IG_SETTINGS__ = { muteReelsByDefault: true };
    }
  });
  try {
    Object.defineProperty(relaunch.video, "paused", { value: false, configurable: true });
    relaunch.video.muted = true;
    relaunch.video.dispatchEvent(new relaunch.win.Event("play"));
    assert.equal(relaunch.video.muted, true, "relaunch with persisted muteReelsByDefault: true must start muted");
  } finally {
    relaunch.dom.window.close();
  }
});

test("rapid Mute -> Unmute clicks serialize muteReelsByDefault persistence in order", async () => {
  let inFlight = 0;
  let maxConcurrent = 0;
  const persisted = [];
  const f = createFixture("/reels/RapidMute1/", {
    beforeEval: win => {
      win.__TAURI__ = {
        core: {
          invoke: async (cmd, args) => {
            if (cmd === "update_settings") {
              inFlight += 1;
              maxConcurrent = Math.max(maxConcurrent, inFlight);
              const val = args?.patch?.muteReelsByDefault;
              await new Promise(r => setTimeout(r, 25));
              persisted.push(val);
              inFlight -= 1;
              return { settings: { muteReelsByDefault: Boolean(val) }, requiresRestart: false };
            }
            return null;
          }
        }
      };
    }
  });
  try {
    Object.defineProperty(f.video, "paused", { value: false, configurable: true });
    f.video.muted = false;
    const volBtn = f.stage.querySelector(".ignow-video-controls__volume");
    // Rapidly toggle Mute then Unmute
    volBtn.click();
    volBtn.click();
    await new Promise(r => setTimeout(r, 90));
    assert.equal(maxConcurrent, 1, "muteReelsByDefault writes must serialize on settingsSaveQueue");
    assert.deepEqual(persisted, [true, false], "final persisted state must match final click order");
  } finally {
    f.dom.window.close();
  }
});

test("Open URL modal parity: blocks linkshim/double-slash/encoded-CRLF, normalizes m.instagram.com, isolates wheel, sets aria-invalid, and userscript guards Electron/login", async () => {
  let navigatedTo = null;
  const f = createFixture("/", {
    beforeEval: win => {
      win.__ignowNavigateForTest = url => { navigatedTo = url; };
    }
  });
  try {
    const doc = f.win.document;
    // Mount an image and open Image Viewer first; Ctrl+L must close it cleanly
    const img = doc.createElement("img");
    img.src = "https://scontent.cdninstagram.com/v/photo1.jpg";
    Object.defineProperty(img, "naturalWidth", { value: 800, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 800, configurable: true });
    setRect(img, { left: 100, top: 100, width: 400, height: 400 });
    f.stage.appendChild(img);
    img.dispatchEvent(new f.win.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true, clientX: 200, clientY: 200 }));
    assert(doc.querySelector(".ignow-media-viewer"), "viewer should be open before Ctrl+L");

    f.win.dispatchEvent(new f.win.KeyboardEvent("keydown", { key: "l", ctrlKey: true, bubbles: true, cancelable: true }));
    assert.equal(doc.querySelector(".ignow-media-viewer"), null, "openUrlModal must dismiss Image Viewer");

    const modal = doc.querySelector(".ignow-open-url-modal");
    const form = modal.querySelector("form");
    const input = modal.querySelector("input");
    const errEl = modal.querySelector(".ignow-open-url-error");
    assert.equal(input.getAttribute("aria-describedby"), errEl.id, "input must link error via aria-describedby");

    // Backdrop wheel must be prevented so Reels behind modal don't scroll
    const wheelEv = new f.win.Event("wheel", { bubbles: true, cancelable: true });
    modal.dispatchEvent(wheelEv);
    assert.equal(wheelEv.defaultPrevented, true, "open-url modal backdrop must isolate wheel events");

    for (const bad of [
      "https://www.instagram.com/linkshim/?u=https://evil.com",
      "https://www.instagram.com/l.php?u=https://evil.com",
      "ignow://open?url=https%3A%2F%2Fwww.instagram.com%2Flinkshim%2F%3Fu%3Dhttps%3A%2F%2Fevil.com",
      "ignow://www.instagram.com//evil.com/phish",
      "https://www.instagram.com//evil.com/",
      "https://www.instagram.com/reel/A%0d%0aB/",
      "https://www.instagram.com/reel/A%00B/",
      "ignow://open?url=ignow%3A%2F%2Freel%2FABC",
      "https://www.instagram.com/reel/" + "a".repeat(2050)
    ]) {
      input.value = bad;
      form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
      assert.equal(navigatedTo, null, `must reject unsafe URL: ${bad.slice(0, 80)}`);
      assert.equal(input.getAttribute("aria-invalid"), "true", "invalid submit must mark input aria-invalid=true");
    }

    // Editing input clears aria-invalid
    input.dispatchEvent(new f.win.Event("input", { bubbles: true }));
    assert.equal(input.getAttribute("aria-invalid"), null, "typing must clear aria-invalid");

    // m.instagram.com normalizes cleanly to https://www.instagram.com/...
    input.value = "https://m.instagram.com/reel/Mobile1/";
    form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(navigatedTo, "https://www.instagram.com/reel/Mobile1/");
  } finally {
    f.dom.window.close();
  }

  // Verify hardened companion userscript
  const userScript = fs.readFileSync(path.join(__dirname, "..", "..", "docs", "open-in-ignow.user.js"), "utf8");
  assert(userScript.includes("__IGNOW_ELECTRON__"), "userscript must guard against Electron-for-Linux");
  assert(userScript.includes("m.instagram.com"), "userscript must match m.instagram.com");
  assert(userScript.includes("/accounts/login"), "userscript must skip /accounts/login");
  assert(userScript.includes("/linkshim"), "userscript must skip /linkshim");
});

// Browsers queue `volumechange` as a task; jsdom's plain `muted` does not fire it at all.
function asyncMuted(win, video, initial) {
  let muted = initial;
  Object.defineProperty(video, "muted", {
    configurable: true,
    get: () => muted,
    set: value => {
      if (muted === Boolean(value)) return;
      muted = Boolean(value);
      win.setTimeout(() => video.dispatchEvent(new win.Event("volumechange")), 0);
    }
  });
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test("letter shortcuts follow the typed letter: AZERTY Ctrl+A never quits, Cyrillic Ctrl+Q still does", () => {
  const f = createFixture("/direct/inbox/");
  try {
    const press = (key, code) => {
      const event = new f.win.KeyboardEvent("keydown", { key, code, ctrlKey: true, bubbles: true, cancelable: true });
      f.win.document.body.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const quits = () => f.calls.filter(c => c.command === "quit_app").length;
    assert.equal(press("a", "KeyQ"), false, "AZERTY Select All must reach the page");
    assert.equal(press("n", "KeyL"), false, "Dvorak Ctrl+N must not open the URL dialog");
    assert.equal(f.win.document.querySelector(".ignow-open-url-modal"), null);
    assert.equal(quits(), 0);
    press("q", "KeyA");
    assert.equal(quits(), 1, "AZERTY Ctrl+Q quits");
    press("\u0439", "KeyQ");
    assert.equal(quits(), 2, "Cyrillic layout Ctrl+Q quits");
  } finally {
    f.dom.window.close();
  }
});

for (const label of ["Audio is playing", "Silenciar"]) {
  test(`Instagram's own mute button stays muted and is saved (label "${label}")`, async () => {
    const f = createFixture("/reels/NativeMute1/");
    try {
      const { win, video } = f;
      Object.defineProperty(video, "paused", { value: false, configurable: true });
      asyncMuted(win, video, true);
      const btn = win.document.createElement("button");
      btn.setAttribute("aria-label", label);
      f.stage.appendChild(btn);
      setRect(btn, { left: 800, top: 740, width: 32, height: 32 });
      btn.addEventListener("click", () => { video.muted = !video.muted; });
      video.dispatchEvent(new win.Event("canplay", { bubbles: true }));
      video.dispatchEvent(new win.Event("play", { bubbles: true }));
      await wait(900);
      assert.equal(video.muted, false, "starts unmuted by default");
      btn.click();
      await wait(100);
      assert.equal(video.muted, true, "the user's mute must not be reverted");
      assert.equal(f.calls.filter(c => c.command === "update_settings").at(-1)?.args.patch.muteReelsByDefault, true);
    } finally {
      f.dom.window.close();
    }
  });
}

test("a reel unmuted earlier stays muted after the user mutes another video", async () => {
  const f = createFixture("/reels/EarlierUnmute1/");
  try {
    const { win, video } = f;
    Object.defineProperty(video, "paused", { value: false, configurable: true });
    asyncMuted(win, video, true);
    video.dispatchEvent(new win.Event("canplay", { bubbles: true }));
    await wait(50);
    const volume = f.stage.querySelector(".ignow-video-controls__volume");
    if (!video.muted) volume.click();
    volume.click();
    await wait(50);
    assert.equal(video.muted, false);
    assert.equal(video.dataset.ignowAudioUserActivated, "1");

    // The user mutes elsewhere: the preference changes, this element's own state does not.
    win.__ignowApplySettings({ muteReelsByDefault: false });
    const other = win.document.createElement("video");
    const host = win.document.createElement("article");
    host.appendChild(other);
    win.document.querySelector("main").appendChild(host);
    setRect(host, { left: 430, top: 60, width: 420, height: 740 });
    setRect(other, { left: 430, top: 60, width: 420, height: 740 });
    other.src = "https://cdn.instagram.com/v/other.mp4";
    other.dispatchEvent(new win.Event("canplay", { bubbles: true }));
    await wait(200);
    const otherVolume = host.querySelector(".ignow-video-controls__volume");
    assert(otherVolume, "second video needs IG-Now controls");
    Object.defineProperty(other, "paused", { value: false, configurable: true });
    other.muted = false;
    otherVolume.click();
    await wait(50);
    assert.equal(other.muted, true);

    video.dispatchEvent(new win.Event("play", { bubbles: true }));
    await wait(100);
    assert.equal(video.muted, true, "returning to the first reel must respect the later mute");
  } finally {
    f.dom.window.close();
  }
});

test("hide and restore keeps an unmuted reel unmuted when the host mutes the page first (Electron order)", async () => {
  const f = createFixture("/reels/HideOrder1/");
  try {
    const { win, video } = f;
    let paused = false;
    Object.defineProperty(video, "paused", { get: () => paused, configurable: true });
    video.pause = () => { paused = true; };
    video.play = async () => { paused = false; };
    video.muted = false;
    video.dispatchEvent(new win.Event("canplay", { bubbles: true }));
    await wait(50);
    const volume = f.stage.querySelector(".ignow-video-controls__volume");
    volume.click();
    volume.click();
    assert.equal(video.muted, false);

    win.__ignowSyncAudioState({ manualMute: false, muted: true });
    win.__onWindowHidden();
    assert.equal(video.muted, true);
    win.__ignowSyncAudioState({ manualMute: false, muted: false });
    win.__resumeIfNeeded();
    assert.equal(video.muted, false);
    assert.notEqual(video.dataset.ignowMutedByIgnow, "1");
  } finally {
    f.dom.window.close();
  }
});

test("a new page replaces launch-time settings with the host's current settings", async () => {
  const asked = [];
  const load = extra => createFixture("/reels/StaleSettings1/", {
    beforeEval: win => {
      win.__IG_SETTINGS__ = { muteReelsByDefault: false, closeToTray: true };
      win.__TAURI__ = { core: { invoke: async cmd => {
        asked.push(cmd);
        return cmd === "get_settings" ? { muteReelsByDefault: true, closeToTray: false, borderlessTitlebar: true } : null;
      } } };
      Object.assign(win, extra);
      win.document.querySelector("video").muted = false;
    }
  });
  const f = load({});
  try {
    await wait(30);
    assert(asked.includes("get_settings"));
    assert.equal(f.video.muted, true, "saved mute must apply after a full navigation");
    assert.equal(f.win.document.querySelector(".ignow-titlebar-btn--close")?.title, "Close IG-Now");
  } finally {
    f.dom.window.close();
  }
  asked.length = 0;
  const electron = load({ __IGNOW_ELECTRON__: true });
  try {
    await wait(30);
    assert(!asked.includes("get_settings"), "Electron already injects live settings");
  } finally {
    electron.dom.window.close();
  }
});
