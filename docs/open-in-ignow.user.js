// ==UserScript==
// @name         Open Instagram Links in IG-Now
// @namespace    https://github.com/benedictusrey/IG-Now
// @version      1.1.0
// @description  Adds a lightweight "Open in IG-Now" button (Alt+Shift+O or optional auto-redirect) on instagram.com using the ignow:// protocol handler.
// @author       Benedictus Reynaldo Hartanto (@benedictusrey)
// @match        https://www.instagram.com/*
// @match        https://instagram.com/*
// @match        https://m.instagram.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";
  // Set to true to automatically hand off every eligible browser tab on instagram.com into IG-Now.
  const AUTO_REDIRECT = false;

  if (
    window.__TAURI__ ||
    window.__IGNOW_ELECTRON__ ||
    window.__ignowMediaToolsInstalled ||
    window.top !== window
  ) {
    return;
  }

  const ALLOWED_HOSTS = new Set(["instagram.com", "www.instagram.com", "m.instagram.com"]);

  function isEligiblePage() {
    if (window.location.protocol !== "https:") return false;
    if (!ALLOWED_HOSTS.has(window.location.hostname.toLowerCase())) return false;
    const p = (window.location.pathname || "/").toLowerCase();
    if (p.startsWith("//")) return false;
    if (
      p === "/linkshim" ||
      p.startsWith("/linkshim/") ||
      p === "/l.php" ||
      p.startsWith("/l.php/") ||
      p.startsWith("/accounts/login")
    ) {
      return false;
    }
    return true;
  }

  function openInIgNow() {
    if (!isEligiblePage()) return;
    window.location.href = "ignow://open?url=" + encodeURIComponent(window.location.href);
  }

  if (AUTO_REDIRECT) {
    openInIgNow();
    return;
  }

  function mountButton() {
    if (!document.body || document.getElementById("ignow-open-browser-btn")) return;
    const btn = document.createElement("button");
    btn.id = "ignow-open-browser-btn";
    btn.type = "button";
    btn.textContent = "Open in IG-Now";
    btn.title = "Open this Instagram page in IG-Now (Alt+Shift+O)";
    btn.style.cssText =
      "position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:8px 14px;border-radius:999px;" +
      "border:1px solid rgba(255,255,255,0.18);background:#18161a;color:#f5f2f7;font:600 13px/1 system-ui,sans-serif;" +
      "cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,0.35);";
    btn.addEventListener("click", openInIgNow);
    document.body.appendChild(btn);
  }

  window.addEventListener("keydown", function (event) {
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === "KeyO") {
      event.preventDefault();
      openInIgNow();
    }
  });

  if (document.body) mountButton();
  else document.addEventListener("DOMContentLoaded", mountButton, { once: true });
})();
