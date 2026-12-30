(() => {
  const studioShell = document.getElementById("studio-shell");
  const urlStrip = document.getElementById("url-strip");
  const urlInput = document.getElementById("url-input");
  const clearUrlBtn = document.getElementById("clear-url-btn");
  const urlHint = document.getElementById("url-hint");
  const pasteBtn = document.getElementById("paste-btn");
  const inspectBtn = document.getElementById("inspect-btn");
  const openFolderBtn = document.getElementById("open-folder-btn");
  const shortcutsBtn = document.getElementById("shortcuts-btn");
  const shortcutsModal = document.getElementById("shortcuts-modal");
  const shortcutsCloseBtn = document.getElementById("shortcuts-close-btn");
  const pickersGrid = document.getElementById("pickers-grid");
  const slideStrip = document.getElementById("slide-strip");
  const slideSelect = document.getElementById("slide-select");
  const prevSlideBtn = document.getElementById("prev-slide-btn");
  const nextSlideBtn = document.getElementById("next-slide-btn");
  const formatSelect = document.getElementById("format-select");
  const formatPresets = document.getElementById("format-presets");
  const captionInput = document.getElementById("caption-input");
  const captionCount = document.getElementById("caption-count");
  const copyCaptionBtn = document.getElementById("copy-caption-btn");
  const saveCaptionBtn = document.getElementById("save-caption-btn");
  const downloadSelectedBtn = document.getElementById("download-selected-btn");
  const downloadSelectedLabel = document.getElementById("download-selected-label");
  const downloadAudioBtn = document.getElementById("download-audio-btn");
  const downloadBundleBtn = document.getElementById("download-bundle-btn");
  const downloadBundleLabel = document.getElementById("download-bundle-label");
  const actionsGrid = document.querySelector(".actions-grid");
  const actionsNote = document.getElementById("actions-note");
  const postSummary = document.getElementById("post-summary");
  const engineBadge = document.getElementById("engine-badge");
  const postSection = document.getElementById("post-section");
  const statusFooter = document.getElementById("status-footer");
  const progressTrack = document.getElementById("progress-track");
  const statusProgressFill = document.getElementById("status-progress-fill");
  const statusBox = document.getElementById("status-box");
  const titlebarEl = document.getElementById("dl-titlebar");
  const winMaxBtn = document.getElementById("win-max-btn");
  const winMinBtn = document.getElementById("win-min-btn");
  const winCloseBtn = document.getElementById("win-close-btn");
  const statusOpenBtn = document.getElementById("status-open-btn");
  const previewBox = document.getElementById("preview-box");
  const previewFrame = document.getElementById("preview-frame");
  const previewEmpty = document.getElementById("preview-empty");
  const previewEmptyText = document.getElementById("preview-empty-text");
  const previewTag = document.getElementById("preview-tag");
  const previewZoomBar = document.getElementById("preview-zoom-bar");
  const previewZoomOutBtn = document.getElementById("preview-zoom-out-btn");
  const previewZoomSlider = document.getElementById("preview-zoom-slider");
  const previewZoomLabel = document.getElementById("preview-zoom-label");
  const previewZoomInBtn = document.getElementById("preview-zoom-in-btn");
  const previewZoomResetBtn = document.getElementById("preview-zoom-reset-btn");
  const outputNamePreview = document.getElementById("output-name-preview");
  const copyStemBtn = document.getElementById("copy-stem-btn");
  const audioSpecPreview = document.getElementById("audio-spec-preview");

  let currentPost = null;
  let busy = false;
  let activeDownloadMode = "";
  let previewThumb = null;
  let previewZoom = 100;
  let previewPanX = 0;
  let previewPanY = 0;
  let isPanning = false;
  let panStartX = 0;
  let panStartY = 0;
  let panOriginX = 0;
  let panOriginY = 0;
  let panBoundsCache = null;
  let panRafId = null;
  let pendingPanX = 0;
  let pendingPanY = 0;
  const schedulePanFrame = typeof window.requestAnimationFrame === "function"
    ? window.requestAnimationFrame.bind(window)
    : fn => window.setTimeout(fn, 16);
  const cancelPanFrame = typeof window.cancelAnimationFrame === "function"
    ? window.cancelAnimationFrame.bind(window)
    : window.clearTimeout.bind(window);
  let copyStemTimer = null;
  let copyCaptionTimer = null;
  let shortcutsPrevFocus = null;
  let lastAutoClipboardUrl = "";
  let queuedContext = null;
  const isMacPlatform = /Mac|iPhone|iPad|iPod/i.test(
    navigator.userAgentData?.platform || navigator.platform || ""
  );
  const modKeyLabel = isMacPlatform ? "Cmd" : "Ctrl";

  function invoke(command, args = {}) {
    const fn = window.__TAURI__?.core?.invoke;
    if (typeof fn !== "function") {
      return Promise.reject(new Error("IG-Now native bridge is unavailable."));
    }
    return fn(command, args);
  }

  function setStatus(message, tone = "", showOpenFolder = false) {
    statusBox.textContent = String(message || "");
    if (tone) {
      statusBox.setAttribute("data-tone", tone);
      if (statusFooter) statusFooter.setAttribute("data-tone", tone);
    } else {
      statusBox.removeAttribute("data-tone");
      if (statusFooter) statusFooter.removeAttribute("data-tone");
    }
    if (statusOpenBtn) statusOpenBtn.hidden = !showOpenFolder;
  }

  function setPreviewEmptyMessage(text, state = "idle") {
    if (previewBox) previewBox.setAttribute("data-state", state);
    if (previewEmptyText) {
      previewEmptyText.textContent = text;
    } else if (previewEmpty) {
      previewEmpty.textContent = text;
    }
  }

  function setUrlHintWithKeycap(prefix, suffix) {
    if (!urlHint) return;
    urlHint.textContent = "";
    urlHint.appendChild(document.createTextNode(prefix));
    const keys = document.createElement("span");
    keys.className = suffix.startsWith(".") ? "hint-keys hint-keys--end" : "hint-keys";
    const mod = document.createElement("kbd");
    mod.className = "hint-kbd";
    mod.textContent = modKeyLabel;
    const sep = document.createElement("span");
    sep.className = "kbd-sep";
    sep.textContent = "+";
    const key = document.createElement("kbd");
    key.className = "hint-kbd";
    key.textContent = "L";
    keys.append(mod, sep, key);
    urlHint.append(keys, document.createTextNode(suffix));
  }

  function updateUrlControls() {
    const val = urlInput.value.trim();
    if (clearUrlBtn) clearUrlBtn.hidden = !val;
    if (urlHint) {
      if (!val) {
        setUrlHintWithKeycap("Auto-inspects on open or paste. Press", "to focus.");
      } else if (isInstagramMediaLink(val) || /^[A-Za-z0-9_-]{5,32}$/.test(val)) {
        urlHint.textContent = "Instagram link detected";
      } else {
        urlHint.textContent = "Enter an instagram.com/p/ or /reel/ URL";
      }
    }
  }

  function updateCaptionCounter() {
    if (!captionCount) return;
    const len = captionInput.value.length;
    captionCount.textContent = `${len.toLocaleString()} char${len === 1 ? "" : "s"}`;
  }

  function imageExt(item) {
    return String(item?.formats?.[0]?.ext || "jpg").replace(/^\./, "").toLowerCase() || "jpg";
  }

  function formatOutputPattern(post, item, slideIndex, extOverride = null) {
    if (!post || !item) return "username-YYYYMMDD-hash.mp4";
    if (!extOverride && typeof item.outputFilenamePreview === "string" && item.outputFilenamePreview.trim()) {
      return item.outputFilenamePreview.trim();
    }
    const ext = extOverride || (item.kind === "video" ? "mp4" : imageExt(item));
    const total = post.items?.length || 0;
    const slideNum = total >= 10 ? String(slideIndex + 1).padStart(2, "0") : String(slideIndex + 1);
    const slideSuffix = total > 1 ? `-slide-${slideNum}` : "";
    if (typeof post.outputStemPreview === "string" && post.outputStemPreview.trim()) {
      return `${post.outputStemPreview.trim()}${slideSuffix}.${ext}`;
    }
    const user = String(post.username || "instagram")
      .trim()
      .replace(/[^A-Za-z0-9._]+/g, "_")
      .replace(/^[._]+|[._]+$/g, "")
      .slice(0, 40) || "instagram";
    const isoDigits = String(post.takenAt || "").slice(0, 10).replace(/\D+/g, "");
    const datePart = isoDigits.length === 8
      ? isoDigits
      : new Date().toISOString().slice(0, 10).replace(/\D+/g, "");
    return `${user}-${datePart}-<hash>${slideSuffix}.${ext}`;
  }

  function currentSlideIndex() {
    return Math.max(0, Number(slideSelect.value) || 0);
  }

  function currentSlideItem() {
    const idx = currentSlideIndex();
    return currentPost?.items?.[idx] || currentPost?.items?.[0] || null;
  }

  function selectedFormatForItem(item) {
    if (!item || !Array.isArray(item.formats) || !item.formats.length) return null;
    return item.formats.find(f => f.id === formatSelect.value) || item.formats[0] || null;
  }

  function updateAudioAndFormatSpec(item) {
    if (!audioSpecPreview || !item) return;
    const fmt = selectedFormatForItem(item);
    const dims = fmt?.width && fmt?.height ? `${fmt.width}\u00d7${fmt.height}` : "";
    if (item.kind === "video") {
      const audioDesc = currentPost?.ffmpegAvailable
        ? (fmt?.requiresMux ? "DASH + AAC 192 kbps (muxed)" : "AAC 192 kbps (MP4 / M4A)")
        : "Source MP4 audio";
      audioSpecPreview.textContent = dims ? `${dims}, ${audioDesc}` : audioDesc;
    } else {
      audioSpecPreview.textContent = dims ? `${dims}, still image (no audio)` : "Still image (no audio)";
    }
    audioSpecPreview.setAttribute("data-empty", "0");
  }

  function syncPreviewZoomUi() {
    if (!previewZoomBar) return;
    const hasThumb = Boolean(previewThumb && !previewThumb.hidden);
    previewZoomBar.hidden = !hasThumb;
    if (previewZoomSlider) {
      previewZoomSlider.value = String(previewZoom);
      const pct = ((previewZoom - 50) / 350) * 100;
      previewZoomSlider.style.setProperty("--zoom-pct", `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`);
    }
    if (previewZoomLabel) previewZoomLabel.textContent = `${Math.round(previewZoom)}%`;
    if (previewZoomOutBtn) previewZoomOutBtn.disabled = previewZoom <= 50;
    if (previewZoomInBtn) previewZoomInBtn.disabled = previewZoom >= 400;
    if (previewZoomResetBtn) previewZoomResetBtn.disabled = previewZoom === 100 && previewPanX === 0 && previewPanY === 0;
    if (previewBox) previewBox.classList.toggle("is-zoomable", hasThumb && previewZoom > 100);
  }

  function cancelPendingPanFrame() {
    if (panRafId !== null) {
      cancelPanFrame(panRafId);
      panRafId = null;
    }
  }

  function measurePanBounds() {
    if (!previewThumb) return null;
    const boxW = previewBox?.clientWidth || previewBox?.getBoundingClientRect?.().width || 0;
    const boxH = previewBox?.clientHeight || previewBox?.getBoundingClientRect?.().height || 0;
    const imgW = previewThumb.offsetWidth
      || previewThumb.clientWidth
      || previewThumb.getBoundingClientRect?.().width
      || previewThumb.naturalWidth
      || boxW;
    const imgH = previewThumb.offsetHeight
      || previewThumb.clientHeight
      || previewThumb.getBoundingClientRect?.().height
      || previewThumb.naturalHeight
      || boxH;
    return {
      refBoxW: boxW > 0 ? boxW : imgW,
      refBoxH: boxH > 0 ? boxH : imgH,
      imgW,
      imgH
    };
  }

  function clampPreviewPan(nextX, nextY, zoom = previewZoom, bounds = null) {
    const scale = zoom / 100;
    if (scale <= 1 || !previewThumb) return { x: 0, y: 0 };
    const b = bounds || measurePanBounds();
    if (!b) return { x: 0, y: 0 };
    const maxX = Math.max(0, (b.imgW * scale - b.refBoxW) / 2);
    const maxY = Math.max(0, (b.imgH * scale - b.refBoxH) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, Number(nextX) || 0)),
      y: Math.max(-maxY, Math.min(maxY, Number(nextY) || 0))
    };
  }

  function applyPreviewZoom(nextZoom, smooth = true) {
    cancelPendingPanFrame();
    const clamped = Math.max(50, Math.min(400, Math.round(Number(nextZoom) || 100)));
    previewZoom = clamped;
    if (clamped <= 100) {
      previewPanX = 0;
      previewPanY = 0;
    } else {
      const bounded = clampPreviewPan(previewPanX, previewPanY, clamped);
      previewPanX = bounded.x;
      previewPanY = bounded.y;
    }
    if (previewThumb) {
      previewThumb.classList.toggle("is-smooth-zoom", Boolean(smooth));
      const scale = clamped / 100;
      previewThumb.style.transform = clamped === 100
        ? ""
        : (clamped < 100
          ? `scale(${scale.toFixed(2)})`
          : `translate3d(${Math.round(previewPanX)}px, ${Math.round(previewPanY)}px, 0) scale(${scale.toFixed(2)})`);
    }
    syncPreviewZoomUi();
  }

  function resetPreviewZoom() {
    cancelPendingPanFrame();
    isPanning = false;
    panBoundsCache = null;
    if (previewBox) previewBox.classList.remove("is-panning");
    applyPreviewZoom(100, false);
  }

  function setProgressRatio(ratio) {
    if (!statusFooter) return;
    if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) {
      statusFooter.removeAttribute("data-progress");
      statusFooter.style.setProperty("--dl-progress", "0");
      if (progressTrack) {
        progressTrack.hidden = true;
        progressTrack.setAttribute("aria-valuenow", "0");
      }
      return;
    }
    const clamped = Math.max(0, Math.min(1, Number(ratio)));
    statusFooter.setAttribute("data-progress", "determinate");
    statusFooter.style.setProperty("--dl-progress", clamped.toFixed(3));
    if (progressTrack) {
      progressTrack.hidden = false;
      progressTrack.setAttribute("aria-valuenow", String(Math.round(clamped * 100)));
    }
    if (statusProgressFill) statusProgressFill.style.transform = `scaleX(${clamped.toFixed(3)})`;
  }

  function setBusy(nextBusy, mode = "inspect") {
    busy = nextBusy;
    if (statusFooter) statusFooter.setAttribute("data-busy", nextBusy ? "1" : "0");
    if (!nextBusy) {
      setProgressRatio(null);
      if (statusProgressFill) statusProgressFill.style.transform = "";
    }
    if (postSection) postSection.setAttribute("aria-busy", nextBusy ? "true" : "false");
    inspectBtn.disabled = nextBusy;
    inspectBtn.textContent = nextBusy && mode === "inspect" ? "Inspecting..." : "Inspect";
    updateActionButtons();
  }

  async function drainQueuedContext() {
    if (!queuedContext || busy) return;
    const next = queuedContext;
    queuedContext = null;
    urlInput.value = next.url || "";
    updateUrlControls();
    await inspectUrl(next.url || "", next.payloadJson || null, next);
  }

  function setBundleButtonLabel(text) {
    if (downloadBundleLabel) {
      downloadBundleLabel.textContent = text;
    } else if (downloadBundleBtn) {
      downloadBundleBtn.textContent = text;
    }
  }

  function updateActionButtons() {
    const items = currentPost?.items || [];
    const hasPost = Boolean(currentPost && Array.isArray(items) && items.length);
    if (studioShell) studioShell.setAttribute("data-loaded", hasPost ? "1" : "0");
    const slideIdx = currentSlideIndex();
    const activeItem = currentSlideItem();
    const hasAnyVideo = hasPost && items.some(item => item.kind === "video");
    const isVideoSlide = Boolean(hasPost && activeItem?.kind === "video");
    const isImageOnlyPost = Boolean(hasPost && !hasAnyVideo);
    slideSelect.disabled = busy || !hasPost;
    formatSelect.disabled = busy || !hasPost;
    if (prevSlideBtn) prevSlideBtn.disabled = busy || !hasPost || items.length <= 1 || slideIdx <= 0;
    if (nextSlideBtn) nextSlideBtn.disabled = busy || !hasPost || items.length <= 1 || slideIdx >= items.length - 1;
    downloadSelectedBtn.disabled = busy || !hasPost;
    downloadBundleBtn.disabled = busy || !hasPost;
    if (actionsGrid) {
      if (isImageOnlyPost) actionsGrid.setAttribute("data-image-only", "1");
      else actionsGrid.removeAttribute("data-image-only");
    }
    if (downloadAudioBtn) {
      downloadAudioBtn.hidden = isImageOnlyPost;
      downloadAudioBtn.disabled = busy || !isVideoSlide;
      downloadAudioBtn.title = isVideoSlide
        ? "Extract 192 kbps stereo AAC (.m4a)"
        : "Audio extraction is available for video slides only";
    }
    if (isImageOnlyPost) {
      if (items.length > 1) {
        setBundleButtonLabel(`Save All ${items.length} Images + Caption`);
        if (actionsNote) {
          actionsNote.textContent = `Save All ${items.length} Images saves the full image sequence in order alongside caption.txt and metadata.json into one dated folder.`;
        }
      } else {
        setBundleButtonLabel("Save Image + Caption");
        if (actionsNote) {
          actionsNote.textContent = "Save Image + Caption exports the full-resolution image alongside caption.txt and metadata.json into one dated folder.";
        }
      }
    } else if (items.length > 1) {
      setBundleButtonLabel(`Save Full Post (${items.length} items)`);
      if (actionsNote) {
        actionsNote.textContent = `Save Full Post exports all ${items.length} carousel slides alongside caption.txt and metadata.json into one dated folder.`;
      }
    } else {
      setBundleButtonLabel("Save Full Post");
      if (actionsNote) {
        actionsNote.textContent = "Save Full Post exports all carousel slides alongside caption.txt and metadata.json into one dated folder.";
      }
    }
    if (slideStrip) {
      slideStrip.querySelectorAll("button[data-slide-idx]").forEach(btn => {
        btn.disabled = busy;
      });
    }
    if (formatPresets) {
      formatPresets.querySelectorAll("button[data-format-id]").forEach(btn => {
        btn.disabled = busy || !hasPost;
      });
    }
    if (copyStemBtn) copyStemBtn.disabled = busy || !hasPost;
    const hasCaptionOrPost = Boolean(currentPost || captionInput.value.trim());
    copyCaptionBtn.disabled = busy || !captionInput.value.trim();
    saveCaptionBtn.disabled = busy || !hasCaptionOrPost;
    updateCaptionCounter();
  }

  function removePreviewThumb() {
    if (previewThumb) {
      previewThumb.onload = null;
      previewThumb.onerror = null;
      previewThumb.src = "";
      previewThumb.remove();
      previewThumb = null;
    }
    if (previewFrame) previewFrame.hidden = true;
    resetPreviewZoom();
  }

  function updatePreview(item, slideIndex) {
    if (!previewBox || !previewEmpty || !previewTag) return;
    resetPreviewZoom();
    if (!item) {
      removePreviewThumb();
      previewEmpty.hidden = false;
      previewTag.hidden = true;
      setPreviewEmptyMessage("Drop an Instagram link to preview", "idle");
      if (outputNamePreview) {
        outputNamePreview.textContent = "username-YYYYMMDD-hash.mp4";
        outputNamePreview.setAttribute("data-empty", "1");
      }
      if (audioSpecPreview) {
        audioSpecPreview.textContent = "No stream selected";
        audioSpecPreview.setAttribute("data-empty", "1");
      }
      syncPreviewZoomUi();
      return;
    }

    const rawImgExt = imageExt(item).toUpperCase();
    const imgBadge = rawImgExt === "JPG" ? "JPEG" : rawImgExt;
    const ext = item.kind === "video" ? "MP4 AAC" : imgBadge;
    previewTag.textContent = (currentPost?.items?.length || 0) > 1
      ? `${slideIndex + 1}/${currentPost.items.length} | ${ext}`
      : ext;
    previewTag.setAttribute("data-kind", item.kind === "video" ? "video" : "image");
    previewTag.hidden = false;

    const thumbCandidates = [
      item.thumbnailUrl,
      ...(item.kind === "image" ? (item.formats || []).map(f => f.videoUrl) : [])
    ].filter((u, idx, arr) => u && /^https?:\/\//i.test(u) && arr.indexOf(u) === idx);
    let thumbIdx = 0;

    if (thumbCandidates.length) {
      if (!previewThumb) {
        previewThumb = document.createElement("img");
        previewThumb.id = "preview-thumb";
        previewThumb.alt = "Selected Instagram media preview";
        previewThumb.referrerPolicy = "no-referrer";
        (previewFrame || previewBox).prepend(previewThumb);
      }
      const activeThumb = previewThumb;
      activeThumb.onload = () => {
        if (previewThumb !== activeThumb) return;
        previewThumb.hidden = false;
        if (previewFrame) previewFrame.hidden = false;
        previewEmpty.hidden = true;
        previewBox.setAttribute("data-state", "ready");
        syncPreviewZoomUi();
      };
      activeThumb.onerror = () => {
        if (previewThumb !== activeThumb) return;
        thumbIdx += 1;
        if (thumbIdx < thumbCandidates.length && previewThumb) {
          previewThumb.src = thumbCandidates[thumbIdx];
          return;
        }
        removePreviewThumb();
        previewEmpty.hidden = false;
        setPreviewEmptyMessage("Thumbnail preview unavailable, media formats are ready", "unavailable");
        syncPreviewZoomUi();
      };
      previewThumb.src = thumbCandidates[0];
      previewThumb.hidden = false;
      if (previewFrame) previewFrame.hidden = false;
      previewEmpty.hidden = true;
      previewBox.setAttribute("data-state", "ready");
    } else {
      removePreviewThumb();
      previewEmpty.hidden = false;
      setPreviewEmptyMessage("Thumbnail preview unavailable, media formats are ready", "unavailable");
    }

    if (outputNamePreview) {
      outputNamePreview.textContent = formatOutputPattern(currentPost, item, slideIndex);
      outputNamePreview.setAttribute("data-empty", "0");
    }
    updateAudioAndFormatSpec(item);
    syncPreviewZoomUi();
  }

  function setPrimaryDownloadLabel(text) {
    if (downloadSelectedLabel) {
      downloadSelectedLabel.textContent = text;
    } else {
      downloadSelectedBtn.textContent = text;
    }
  }

  function syncSlideStrip(slideIndex) {
    if (!slideStrip) return;
    slideStrip.querySelectorAll("button[data-slide-idx]").forEach(btn => {
      const isSelected = Number(btn.getAttribute("data-slide-idx")) === slideIndex;
      btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
      if (isSelected) btn.scrollIntoView?.({ block: "nearest", inline: "center" });
    });
  }

  function renderSlideStrip(items) {
    if (!slideStrip) return;
    slideStrip.innerHTML = "";
    if (!Array.isArray(items) || items.length <= 1) {
      slideStrip.hidden = true;
      return;
    }
    slideStrip.hidden = false;
    items.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "slide-strip__btn";
      btn.setAttribute("data-slide-idx", String(idx));
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("aria-label", `Select slide ${idx + 1} (${item.kind === "video" ? "Video" : "Photo"})`);
      btn.title = `Slide ${idx + 1} (${item.kind === "video" ? "Video .mp4" : `Photo .${imageExt(item)}`})`;
      const thumbSrc = item.thumbnailUrl || (item.kind === "image" ? item.formats?.[0]?.videoUrl : "") || "";
      if (/^https?:\/\//i.test(thumbSrc)) {
        const img = document.createElement("img");
        img.className = "slide-strip__thumb";
        img.alt = "";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        img.src = thumbSrc;
        btn.appendChild(img);
      }
      const num = document.createElement("span");
      num.className = "slide-strip__num";
      num.textContent = String(idx + 1);
      btn.appendChild(num);
      if (item.kind === "video") {
        const badge = document.createElement("span");
        badge.className = "slide-strip__video";
        badge.innerHTML = '<svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor" aria-hidden="true"><path d="m8 5 11 7-11 7z"/></svg>';
        btn.appendChild(badge);
      }
      btn.addEventListener("click", () => {
        if (busy) return;
        slideSelect.value = String(idx);
        renderFormatsForSlide(idx);
      });
      slideStrip.appendChild(btn);
    });
  }

  function mediaUrlBasename(url) {
    try {
      const parsed = new URL(String(url || ""));
      return parsed.pathname.split("/").pop()?.toLowerCase() || "";
    } catch {
      return "";
    }
  }

  function resolveInitialSlideIndex(post, rawUrl, slideCtx = null) {
    const items = post?.items || [];
    if (items.length <= 1) return 0;
    const urlHint = String(slideCtx?.slideHint || "").trim();
    const hintBase = mediaUrlBasename(urlHint);
    if (urlHint) {
      const exactIdx = items.findIndex(item => (
        item.thumbnailUrl === urlHint
        || (item.formats || []).some(f => f.videoUrl === urlHint)
        || (hintBase && (
          mediaUrlBasename(item.thumbnailUrl) === hintBase
          || (item.formats || []).some(f => mediaUrlBasename(f.videoUrl) === hintBase)
        ))
      ));
      if (exactIdx >= 0) return exactIdx;
    }
    if (Number.isInteger(slideCtx?.slideIndex) && slideCtx.slideIndex >= 0 && slideCtx.slideIndex < items.length) {
      return slideCtx.slideIndex;
    }
    const urlStr = String(rawUrl || post.postUrl || "");
    const idxMatch = urlStr.match(/[?&]img_index=(\d+)/i);
    if (idxMatch) {
      const parsedIdx = Number(idxMatch[1]) - 1;
      if (parsedIdx >= 0 && parsedIdx < items.length) return parsedIdx;
    }
    return 0;
  }

  function formatReadyStatus(post, slideIndex) {
    const items = post?.items || [];
    const total = items.length;
    const videoCount = items.filter(i => i.kind === "video").length;
    const imageCount = total - videoCount;
    const slideNum = slideIndex + 1;
    const activeImgExt = imageExt(items[slideIndex] || items[0]);
    if (videoCount === 0 && total > 1) {
      return `Ready: ${total} images in sequence. Save Slide ${slideNum} (.${activeImgExt}) or all ${total} images.`;
    }
    if (videoCount === 0) {
      return `Ready: 1 full-resolution image (.${activeImgExt}). Download Image or Save Image + Caption.`;
    }
    if (imageCount > 0) {
      const photoWord = imageCount === 1 ? "photo" : "photos";
      const videoWord = videoCount === 1 ? "video" : "videos";
      return `Ready: ${total} carousel items (${imageCount} ${photoWord}, ${videoCount} ${videoWord}). Viewing Slide ${slideNum}.`;
    }
    if (total > 1) {
      return `Ready: ${total} video items. Viewing Slide ${slideNum} (.mp4).`;
    }
    return "Ready: 1 video (.mp4). Choose Video (.mp4), Audio Only (.m4a), or Full Post.";
  }

  function formatPresetLabel(fmt, idx) {
    const ext = String(fmt?.ext || "mp4").replace(/^\./, "").toUpperCase();
    const shortEdge = fmt?.width && fmt?.height
      ? Math.min(Number(fmt.width), Number(fmt.height))
      : (Number(fmt?.height) || Number(fmt?.width) || 0);
    const res = shortEdge > 0 ? `${shortEdge}p` : "";
    if (res && fmt?.requiresMux) return `${res} ${ext}+`;
    if (res) return `${res} ${ext}`;
    const raw = String(fmt?.label || `${ext} #${idx + 1}`).trim();
    return raw.length > 18 ? `${raw.slice(0, 17).trim()}…` : raw;
  }

  function syncFormatPresets() {
    if (!formatPresets) return;
    const active = formatSelect.value;
    formatPresets.querySelectorAll("button[data-format-id]").forEach(btn => {
      btn.setAttribute("aria-pressed", btn.getAttribute("data-format-id") === active ? "true" : "false");
    });
  }

  function renderFormatPresets(item) {
    if (!formatPresets) return;
    formatPresets.innerHTML = "";
    const formats = Array.isArray(item?.formats) ? item.formats : [];
    if (formats.length < 2 || formats.length > 5) {
      formatPresets.hidden = true;
      if (pickersGrid) pickersGrid.removeAttribute("data-presets");
      return;
    }
    formats.forEach((fmt, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "preset-chip";
      btn.setAttribute("data-format-id", fmt.id);
      btn.setAttribute("aria-pressed", fmt.id === formatSelect.value ? "true" : "false");
      btn.title = fmt.label || fmt.id;
      btn.textContent = formatPresetLabel(fmt, idx);
      btn.addEventListener("click", () => {
        if (busy) return;
        formatSelect.value = fmt.id;
        syncFormatPresets();
        const cur = currentSlideItem();
        if (cur) updateAudioAndFormatSpec(cur);
      });
      formatPresets.appendChild(btn);
    });
    formatPresets.hidden = false;
    if (pickersGrid) pickersGrid.setAttribute("data-presets", "1");
  }

  function renderFormatsForSlide(slideIndex) {
    formatSelect.innerHTML = "";
    const item = currentPost?.items?.[slideIndex] || currentPost?.items?.[0];
    if (!item || !Array.isArray(item.formats) || !item.formats.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No formats detected";
      formatSelect.appendChild(opt);
      renderFormatPresets(null);
      setPrimaryDownloadLabel("Download Selected");
      syncSlideStrip(slideIndex);
      updatePreview(item || null, slideIndex);
      updateActionButtons();
      return;
    }
    item.formats.forEach((fmt, idx) => {
      const opt = document.createElement("option");
      opt.value = fmt.id;
      opt.textContent = fmt.label || `${fmt.ext?.toUpperCase() || "MP4"} #${idx + 1}`;
      formatSelect.appendChild(opt);
    });
    renderFormatPresets(item);
    const totalSlides = currentPost?.items?.length || 0;
    if (item.kind === "video") {
      setPrimaryDownloadLabel(totalSlides > 1 ? `Download Slide ${slideIndex + 1} (.mp4)` : "Download Video (.mp4)");
    } else {
      const imgExt = imageExt(item);
      setPrimaryDownloadLabel(totalSlides > 1 ? `Download Slide ${slideIndex + 1} (.${imgExt})` : `Download Image (.${imgExt})`);
    }
    syncSlideStrip(slideIndex);
    updatePreview(item, slideIndex);
    updateActionButtons();
    if (!busy && /^Ready:/i.test(statusBox?.textContent || "")) {
      setStatus(formatReadyStatus(currentPost, slideIndex), "info");
    }
  }

  function renderPost(post, rawUrl = "", slideCtx = null) {
    currentPost = post;
    if (post.postUrl && (!urlInput.value.trim() || !isInstagramMediaLink(urlInput.value))) {
      urlInput.value = post.postUrl;
      updateUrlControls();
    }
    const userLabel = post.username ? `@${post.username}` : "@instagram";
    const codeLabel = post.shortcode || "post";
    const dateStamp = post.takenAt ? String(post.takenAt).slice(0, 10) : "";
    const total = post.items.length;
    const videoCount = post.items.filter(i => i.kind === "video").length;
    const imageCount = total - videoCount;
    let countLabel = `${total} item${total === 1 ? "" : "s"}`;
    if (videoCount === 0) {
      countLabel = `${total} image${total === 1 ? "" : "s"}`;
    } else if (imageCount === 0) {
      countLabel = `${total} video${total === 1 ? "" : "s"}`;
    }
    postSummary.textContent = "";
    const parts = [userLabel, codeLabel, ...(dateStamp ? [dateStamp] : []), countLabel];
    parts.forEach((part, idx) => {
      if (idx > 0) postSummary.appendChild(document.createTextNode(" "));
      const span = document.createElement("span");
      span.className = idx === parts.length - 1 ? "meta-chip summary-part summary-part--count" : "meta-chip summary-part";
      span.textContent = part;
      postSummary.appendChild(span);
    });
    const badgeLabel = post.ffmpegAvailable
      ? "FFmpeg AAC"
      : "MP4 Direct";
    engineBadge.textContent = badgeLabel;
    engineBadge.setAttribute("data-ready", post.ffmpegAvailable ? "ffmpeg" : "progressive");
    captionInput.value = post.caption || "";

    slideSelect.innerHTML = "";
    post.items.forEach((item, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      const kindDesc = item.kind === "video" ? "Video .mp4" : `Image .${imageExt(item)}`;
      opt.textContent = total > 1
        ? `Slide ${idx + 1} / ${total} (${kindDesc})`
        : `Slide 1 (${kindDesc})`;
      slideSelect.appendChild(opt);
    });
    renderSlideStrip(post.items);
    const startIdx = resolveInitialSlideIndex(post, rawUrl, slideCtx);
    slideSelect.value = String(startIdx);
    renderFormatsForSlide(startIdx);
    updateActionButtons();
  }

  function isInstagramMediaLink(text) {
    return /https?:\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv|stories)\/[^/?#\s]+/i.test(String(text || ""));
  }

  function shortcodeFromUrl(text) {
    const m = String(text || "").match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})/i);
    if (m) return m[1];
    const trimmed = String(text || "").trim();
    return /^[A-Za-z0-9_-]{5,32}$/.test(trimmed) ? trimmed : "";
  }

  async function inspectUrl(rawUrl, seedPayloadJson = null, slideCtx = null) {
    if (busy) return;
    const targetUrl = String(rawUrl ?? urlInput.value ?? "").trim();
    if (!targetUrl && !seedPayloadJson) {
      setStatus("Paste an Instagram Post or Reel URL first.", "warn");
      return;
    }
    const targetCode = shortcodeFromUrl(targetUrl);
    const switchingPost = Boolean(
      currentPost && (
        (targetCode && currentPost.shortcode && targetCode !== currentPost.shortcode)
        || (targetUrl && currentPost.postUrl && targetUrl !== currentPost.postUrl && !targetCode)
        || (seedPayloadJson && !targetUrl)
      )
    );
    const inspectStartedAt = typeof performance?.now === "function" ? performance.now() : Date.now();
    if (switchingPost) {
      currentPost = null;
      removePreviewThumb();
      previewEmpty.hidden = false;
      previewTag.hidden = true;
      slideStrip.innerHTML = "";
      slideStrip.hidden = true;
      slideSelect.innerHTML = '<option value="">No link loaded</option>';
      formatSelect.innerHTML = '<option value="">No formats yet</option>';
      captionInput.value = "";
      postSummary.textContent = "Inspecting new link...";
      if (outputNamePreview) {
        outputNamePreview.textContent = "username-YYYYMMDD-hash.mp4";
        outputNamePreview.setAttribute("data-empty", "1");
      }
      if (audioSpecPreview) {
        audioSpecPreview.textContent = "No stream selected";
        audioSpecPreview.setAttribute("data-empty", "1");
      }
      renderFormatPresets(null);
    }
    setBusy(true, "inspect");
    if (previewBox && !previewThumb && previewBox.getAttribute("data-state") !== "ready") {
      previewEmpty.hidden = false;
      setPreviewEmptyMessage("Fetching formats, audio streams, and caption...", "loading");
    }
    setStatus("Inspecting Instagram formats, audio tracks, and caption...");
    try {
      const post = await invoke("inspect_instagram_post", {
        url: targetUrl,
        seedPayloadJson: seedPayloadJson || null
      });
      const elapsedMs = Math.max(1, Math.round((typeof performance?.now === "function" ? performance.now() : Date.now()) - inspectStartedAt));
      renderPost(post, targetUrl, slideCtx);
      const destNote = document.getElementById("destination-note");
      if (destNote) {
        destNote.textContent = "Saves to Downloads/IG-Now";
        destNote.title = `Last inspected in ${elapsedMs} ms`;
      }
      setUrlHintWithKeycap(`Inspected in ${elapsedMs} ms. Press`, "for another link.");
      setStatus(formatReadyStatus(post, currentSlideIndex()), "info");
    } catch (error) {
      if (previewBox && previewBox.getAttribute("data-state") === "loading") {
        setPreviewEmptyMessage("Preview loads automatically on inspection", "idle");
      }
      if (!currentPost) {
        postSummary.textContent = "Paste or drop any Reel or post link to inspect.";
      }
      setStatus(error?.message || String(error), "err");
    } finally {
      setBusy(false);
      await drainQueuedContext();
    }
  }

  async function tryAutoInspectClipboard() {
    if (busy || urlInput.value.trim()) return false;
    try {
      const clip = await navigator.clipboard?.readText?.();
      const clean = String(clip || "").trim();
      if (clean && clean !== lastAutoClipboardUrl && isInstagramMediaLink(clean)) {
        lastAutoClipboardUrl = clean;
        urlInput.value = clean;
        updateUrlControls();
        await inspectUrl(clean);
        return true;
      }
    } catch {
      // Clipboard access requires focus in some environments.
    }
    return false;
  }

  let pendingContextPromise = null;
  let rerunPendingContext = false;

  async function runLoadPendingContextOnce() {
    try {
      const ctx = await invoke("take_pending_downloader_context");
      if (ctx && (ctx.url || ctx.payloadJson)) {
        if (busy) {
          queuedContext = {
            url: ctx.url || "",
            payloadJson: ctx.payloadJson || null,
            slideIndex: ctx.slideIndex ?? null,
            slideHint: ctx.slideHint || null
          };
          return;
        }
        urlInput.value = ctx.url || "";
        updateUrlControls();
        await inspectUrl(ctx.url || "", ctx.payloadJson || null, ctx);
        return;
      }
    } catch {
      // No pending context on standalone launch.
    }
    await tryAutoInspectClipboard();
  }

  function loadPendingContext() {
    if (pendingContextPromise) {
      rerunPendingContext = true;
      return pendingContextPromise;
    }
    pendingContextPromise = (async () => {
      try {
        do {
          rerunPendingContext = false;
          await runLoadPendingContextOnce();
        } while (rerunPendingContext);
      } finally {
        pendingContextPromise = null;
      }
    })();
    return pendingContextPromise;
  }

  pasteBtn.addEventListener("click", async () => {
    if (busy) return;
    try {
      const clip = await navigator.clipboard?.readText?.();
      if (clip && clip.trim()) {
        urlInput.value = clip.trim();
        updateUrlControls();
        await inspectUrl(clip.trim());
        return;
      }
    } catch {
      // Clipboard read may be unavailable without focus gesture.
    }
    urlInput.focus();
    setStatus(`Press ${modKeyLabel}+V to paste link; inspection starts automatically.`);
  });

  if (clearUrlBtn) {
    clearUrlBtn.addEventListener("click", () => {
      if (busy) return;
      urlInput.value = "";
      updateUrlControls();
      urlInput.focus();
    });
  }

  urlInput.addEventListener("input", updateUrlControls);

  urlInput.addEventListener("paste", () => {
    window.setTimeout(() => {
      updateUrlControls();
      const pasted = urlInput.value.trim();
      if (pasted && !busy && isInstagramMediaLink(pasted)) {
        inspectUrl(pasted);
      }
    }, 25);
  });

  inspectBtn.addEventListener("click", () => inspectUrl());
  urlInput.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      inspectUrl();
    }
  });

  function isTextEditableTarget(target) {
    if (!target) return false;
    if (target.isContentEditable === true) return true;
    const el = target.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='textbox']");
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

  function isShortcutsOpen() {
    return Boolean(shortcutsModal && !shortcutsModal.hidden);
  }

  function openShortcutsModal() {
    if (!shortcutsModal) return;
    shortcutsPrevFocus = document.activeElement;
    shortcutsModal.querySelectorAll("[data-mod-only='1']").forEach(el => {
      el.textContent = modKeyLabel;
    });
    shortcutsModal.hidden = false;
    const dialog = shortcutsModal.querySelector(".shortcuts-dialog");
    const openFrame = () => {
      if (shortcutsModal.hidden) return;
      shortcutsModal.setAttribute("data-open", "1");
      try { (shortcutsCloseBtn || dialog)?.focus({ preventScroll: true }); } catch {}
    };
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(openFrame);
    } else {
      openFrame();
    }
  }

  function closeShortcutsModal() {
    if (!shortcutsModal || shortcutsModal.hidden) return;
    shortcutsModal.setAttribute("data-open", "0");
    shortcutsModal.hidden = true;
    if (shortcutsPrevFocus && typeof shortcutsPrevFocus.focus === "function") {
      try { shortcutsPrevFocus.focus({ preventScroll: true }); } catch {}
    }
    shortcutsPrevFocus = null;
  }

  if (shortcutsBtn) shortcutsBtn.addEventListener("click", openShortcutsModal);
  if (shortcutsCloseBtn) shortcutsCloseBtn.addEventListener("click", closeShortcutsModal);
  if (shortcutsModal) {
    shortcutsModal.addEventListener("click", event => {
      if (event.target === shortcutsModal) closeShortcutsModal();
    });
    shortcutsModal.addEventListener("keydown", event => {
      if (event.key !== "Tab") return;
      const focusable = Array.from(shortcutsModal.querySelectorAll("button:not([disabled]), [tabindex]:not([tabindex='-1'])"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  // Drag-and-drop Instagram links onto omnibox or cinema stage
  function bindUrlDropZone(zone) {
    if (!zone) return;
    zone.addEventListener("dragover", event => {
      event.preventDefault();
      if (busy) return;
      zone.setAttribute("data-drag-over", "1");
    });
    zone.addEventListener("dragleave", event => {
      if (event.target === zone || !zone.contains(event.relatedTarget)) {
        zone.removeAttribute("data-drag-over");
      }
    });
    zone.addEventListener("drop", event => {
      event.preventDefault();
      zone.removeAttribute("data-drag-over");
      if (busy) return;
      const raw = String(
        event.dataTransfer?.getData("text/uri-list")
        || event.dataTransfer?.getData("text/plain")
        || ""
      ).trim().split(/\r?\n/).find(line => line && !line.startsWith("#")) || "";
      if (!raw) return;
      urlInput.value = raw;
      updateUrlControls();
      if (isInstagramMediaLink(raw) || /^[A-Za-z0-9_-]{5,32}$/.test(raw)) {
        inspectUrl(raw);
      }
    });
  }
  bindUrlDropZone(urlStrip);
  bindUrlDropZone(previewBox);

  // Preview zoom bar & pointer pan
  if (previewZoomOutBtn) previewZoomOutBtn.addEventListener("click", () => applyPreviewZoom(previewZoom - 25));
  if (previewZoomInBtn) previewZoomInBtn.addEventListener("click", () => applyPreviewZoom(previewZoom + 25));
  if (previewZoomResetBtn) previewZoomResetBtn.addEventListener("click", () => applyPreviewZoom(100));
  if (previewZoomSlider) {
    previewZoomSlider.addEventListener("input", () => applyPreviewZoom(Number(previewZoomSlider.value), false));
  }
  if (previewBox) {
    const flushPan = () => {
      panRafId = null;
      if (!previewThumb || previewZoom <= 100) return;
      previewPanX = pendingPanX;
      previewPanY = pendingPanY;
      const scale = previewZoom / 100;
      previewThumb.classList.remove("is-smooth-zoom");
      previewThumb.style.transform = `translate3d(${Math.round(previewPanX)}px, ${Math.round(previewPanY)}px, 0) scale(${scale.toFixed(2)})`;
    };
    previewBox.addEventListener("wheel", event => {
      if (!previewThumb || previewThumb.hidden || !event.deltaY) return;
      if (event.ctrlKey || event.metaKey || previewZoom > 100) {
        event.preventDefault();
        applyPreviewZoom(previewZoom + (event.deltaY < 0 ? 20 : -20), false);
      }
    }, { passive: false });
    previewBox.addEventListener("pointerdown", event => {
      if (event.button !== 0 || previewZoom <= 100 || !previewThumb || previewThumb.hidden) return;
      isPanning = true;
      panStartX = event.clientX;
      panStartY = event.clientY;
      panOriginX = previewPanX;
      panOriginY = previewPanY;
      panBoundsCache = measurePanBounds();
      previewBox.classList.add("is-panning");
      previewBox.setPointerCapture?.(event.pointerId);
    });
    previewBox.addEventListener("pointermove", event => {
      if (!isPanning || !previewThumb) return;
      const bounded = clampPreviewPan(
        panOriginX + (event.clientX - panStartX),
        panOriginY + (event.clientY - panStartY),
        previewZoom,
        panBoundsCache
      );
      pendingPanX = bounded.x;
      pendingPanY = bounded.y;
      if (panRafId === null) {
        panRafId = schedulePanFrame(flushPan);
      }
    });
    const endPan = event => {
      if (!isPanning) return;
      if (panRafId !== null) {
        cancelPendingPanFrame();
        flushPan();
      }
      isPanning = false;
      panBoundsCache = null;
      previewBox.classList.remove("is-panning");
      if (event?.pointerId !== undefined) {
        try { previewBox.releasePointerCapture?.(event.pointerId); } catch {}
      }
      syncPreviewZoomUi();
    };
    previewBox.addEventListener("pointerup", endPan);
    previewBox.addEventListener("pointercancel", endPan);
    previewBox.addEventListener("lostpointercapture", endPan);
    window.addEventListener("blur", endPan);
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
    if (!event.isComposing && !event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey)
      && matchesLetterShortcut(event, "q")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) invoke("quit_app").catch(() => {});
      return;
    }
    if (isShortcutsOpen()) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeShortcutsModal();
      }
      return;
    }
    const target = event.target instanceof Element ? event.target : document.activeElement;
    const editable = isTextEditableTarget(target);
    const hasLoadedThumb = Boolean(previewThumb && !previewThumb.hidden);
    if (hasLoadedThumb && !editable && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === "+" || event.key === "=" || event.code === "Equal" || event.code === "NumpadAdd") {
        event.preventDefault();
        applyPreviewZoom(previewZoom + 25);
        return;
      }
      if (event.key === "-" || event.code === "Minus" || event.code === "NumpadSubtract") {
        event.preventDefault();
        applyPreviewZoom(previewZoom - 25);
        return;
      }
      if (event.key === "0" || event.key === "f" || event.key === "F") {
        event.preventDefault();
        applyPreviewZoom(100);
        return;
      }
    }
    const zoomAction = zoomShortcutAction(event, !editable);
    if (zoomAction && typeof invoke === "function") {
      event.preventDefault();
      invoke("adjust_zoom", { action: zoomAction }).catch(() => {});
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
      event.preventDefault();
      urlInput.focus();
      urlInput.select();
      return;
    }
    const activeTag = document.activeElement?.tagName;
    if (!event.altKey && !event.ctrlKey && !event.metaKey
      && activeTag !== "INPUT" && activeTag !== "TEXTAREA" && activeTag !== "SELECT") {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepSlide(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stepSlide(1);
      }
    }
  });

  function stepSlide(delta) {
    const items = currentPost?.items || [];
    if (busy || items.length <= 1) return;
    const nextIdx = Math.max(0, Math.min(items.length - 1, currentSlideIndex() + delta));
    if (nextIdx !== currentSlideIndex()) {
      slideSelect.value = String(nextIdx);
      renderFormatsForSlide(nextIdx);
    }
  }

  slideSelect.addEventListener("change", () => {
    renderFormatsForSlide(currentSlideIndex());
  });

  if (prevSlideBtn) prevSlideBtn.addEventListener("click", () => stepSlide(-1));
  if (nextSlideBtn) nextSlideBtn.addEventListener("click", () => stepSlide(1));

  formatSelect.addEventListener("change", () => {
    syncFormatPresets();
    const item = currentSlideItem();
    if (item) updateAudioAndFormatSpec(item);
  });

  captionInput.addEventListener("input", updateActionButtons);

  function flashCopiedButton(btn, copiedText, originalText, timerRefName) {
    if (!btn) return;
    btn.textContent = copiedText;
    btn.classList.add("is-copied");
    const prev = timerRefName === "stem" ? copyStemTimer : copyCaptionTimer;
    if (prev) window.clearTimeout(prev);
    const id = window.setTimeout(() => {
      btn.textContent = originalText;
      btn.classList.remove("is-copied");
      if (timerRefName === "stem") copyStemTimer = null;
      else copyCaptionTimer = null;
    }, 1200);
    if (timerRefName === "stem") copyStemTimer = id;
    else copyCaptionTimer = id;
  }

  if (copyStemBtn) {
    copyStemBtn.addEventListener("click", async () => {
      const stem = outputNamePreview?.textContent?.trim();
      if (!stem) return;
      try {
        await navigator.clipboard?.writeText?.(stem);
        flashCopiedButton(copyStemBtn, "Copied", "Copy", "stem");
      } catch {
        setStatus("Could not write to clipboard.", "warn");
      }
    });
  }

  copyCaptionBtn.addEventListener("click", async () => {
    const text = captionInput.value;
    if (!text.trim()) return;
    try {
      await navigator.clipboard?.writeText?.(text);
      flashCopiedButton(copyCaptionBtn, "Copied", "Copy Caption", "caption");
      setStatus("Copied caption text to clipboard.", "ok");
    } catch {
      setStatus("Could not write to clipboard.", "warn");
    }
  });

  saveCaptionBtn.addEventListener("click", async () => {
    if (busy) return;
    const postPayload = currentPost || {
      shortcode: "",
      pk: "",
      username: "",
      postUrl: urlInput.value.trim(),
      takenAt: "",
      caption: captionInput.value,
      ffmpegAvailable: false,
      items: []
    };
    setBusy(true, "save");
    setStatus("Saving caption (.txt) to Downloads/IG-Now...");
    try {
      const savedPath = await invoke("save_caption_file", {
        post: postPayload,
        customCaption: captionInput.value,
        subfolder: null,
        fileStem: null
      });
      setStatus(`Saved caption to ${savedPath}`, "ok", true);
    } catch (error) {
      setStatus(error?.message || String(error), "err");
    } finally {
      setBusy(false);
      await drainQueuedContext();
    }
  });

  async function runDownload(mode) {
    if (busy || !currentPost) return;
    const itemIndex = currentSlideIndex();
    const formatId = formatSelect.value || null;
    activeDownloadMode = mode;
    if (progressTrack) {
      progressTrack.setAttribute("aria-label", mode === "bundle" ? "Full post download progress" : "Download progress");
    }
    setBusy(true, "download");
    if (mode === "audio") {
      setStatus("Extracting Audio Only (.m4a AAC) to Downloads/IG-Now...");
    } else if (mode === "bundle") {
      const hasVideo = currentPost.items.some(i => i.kind === "video");
      setStatus(hasVideo
        ? `Downloading full post (0/${currentPost.items.length} slides)...`
        : `Saving ${currentPost.items.length} image(s) + caption to Downloads/IG-Now...`);
    } else {
      const item = currentSlideItem();
      setStatus(item?.kind === "image"
        ? "Saving full-resolution image to Downloads/IG-Now..."
        : "Downloading selected media...");
    }
    try {
      const result = await invoke("download_post_selection", {
        post: currentPost,
        itemIndex,
        formatId,
        mode,
        customCaption: captionInput.value
      });
      if (mode === "bundle") {
        const dest = result.subfolder ? `Downloads/IG-Now/${result.subfolder}` : "Downloads/IG-Now";
        const msg = `Saved ${result.savedPaths.length} file(s)${result.captionPath ? " + caption.txt" : ""} to ${dest}`;
        setStatus(result.warning ? `${msg}\nNote: ${result.warning}` : msg, result.warning ? "warn" : "ok", true);
      } else {
        const msg = `Saved ${result.savedPaths[0] || "file"}`;
        setStatus(result.warning ? `${msg}\nNote: ${result.warning}` : msg, result.warning ? "warn" : "ok", true);
      }
    } catch (error) {
      setStatus(error?.message || String(error), "err");
    } finally {
      activeDownloadMode = "";
      setBusy(false);
      await drainQueuedContext();
    }
  }

  downloadSelectedBtn.addEventListener("click", () => runDownload("single"));
  if (downloadAudioBtn) {
    downloadAudioBtn.addEventListener("click", () => runDownload("audio"));
  }
  downloadBundleBtn.addEventListener("click", () => runDownload("bundle"));

  if (typeof window.__TAURI__?.event?.listen === "function") {
    window.__TAURI__.event.listen("downloader-progress", event => {
      if (!busy || activeDownloadMode !== "bundle") return;
      const completed = Number(event?.payload?.completed);
      const total = Number(event?.payload?.total);
      if (Number.isFinite(completed) && Number.isFinite(total) && total > 0) {
        setProgressRatio(completed / total);
        setStatus(`Saving full post (${completed}/${total} slides)...`);
      }
    }).catch(() => {});
  }

  function syncWindowMaxButton(maximized) {
    const isMax = Boolean(maximized);
    if (studioShell) studioShell.setAttribute("data-maximized", isMax ? "1" : "0");
    if (!winMaxBtn) return;
    winMaxBtn.dataset.maximized = String(isMax);
    const label = isMax ? "Restore window" : "Maximize window";
    winMaxBtn.setAttribute("aria-label", label);
    winMaxBtn.title = label;
  }

  if (winMinBtn) {
    winMinBtn.addEventListener("click", () => {
      invoke("window_control", { action: "minimize" }).catch(() => {});
    });
  }
  if (winMaxBtn) {
    winMaxBtn.addEventListener("click", () => {
      invoke("window_control", { action: "toggle_maximize" })
        .then(res => {
          if (typeof res?.maximized === "boolean") syncWindowMaxButton(res.maximized);
        })
        .catch(() => {});
    });
  }
  if (winCloseBtn) {
    winCloseBtn.addEventListener("click", () => {
      invoke("window_control", { action: "close" }).catch(() => { window.close(); });
    });
  }
  if (titlebarEl) {
    titlebarEl.addEventListener("mousedown", event => {
      if (event.button !== 0 || event.detail !== 1) return;
      if (event.target.closest?.("button, input, select, a, .bar-actions, .caption-bar")) return;
      invoke("window_control", { action: "drag" }).catch(() => {});
    });
    titlebarEl.addEventListener("dblclick", event => {
      if (event.target.closest?.("button, input, select, a, .bar-actions, .caption-bar")) return;
      invoke("window_control", { action: "toggle_maximize" })
        .then(res => {
          if (typeof res?.maximized === "boolean") syncWindowMaxButton(res.maximized);
        })
        .catch(() => {});
    });
  }
  let dlResizeTimer = null;
  window.addEventListener("resize", () => {
    if (dlResizeTimer) window.clearTimeout(dlResizeTimer);
    dlResizeTimer = window.setTimeout(() => {
      dlResizeTimer = null;
      invoke("window_control", { action: "is_maximized" })
        .then(res => {
          if (typeof res?.maximized === "boolean") syncWindowMaxButton(res.maximized);
        })
        .catch(() => {});
    }, 120);
  }, { passive: true });
  invoke("window_control", { action: "is_maximized" })
    .then(res => {
      if (typeof res?.maximized === "boolean") syncWindowMaxButton(res.maximized);
    })
    .catch(() => {});

  const openFolderHandler = () => {
    invoke("open_downloads_folder").catch(error => {
      setStatus(error?.message || String(error), "err");
    });
  };
  openFolderBtn.addEventListener("click", openFolderHandler);
  if (statusOpenBtn) statusOpenBtn.addEventListener("click", openFolderHandler);

  window.__ignowLoadDownloaderContext = loadPendingContext;
  updateUrlControls();
  updateActionButtons();
  loadPendingContext();
})();
