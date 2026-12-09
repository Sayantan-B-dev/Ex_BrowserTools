(() => {
  if (window.__touchItLoaded) return;
  window.__touchItLoaded = true;

  const DEFAULT_REPULSION = 55;
  const RADIUS = 240;
  const MAX_PUSH = 70;
  const EASE = 0.2;
  const MAX_TARGETS = 450;
  const MAX_SCAN = 6000;

  let active = false;
  let repulsion = DEFAULT_REPULSION;
  let targets = [];
  let mouseX = -9999;
  let mouseY = -9999;
  let pointerInside = false;
  let frame = 0;
  let styleEl = null;
  let toastEl = null;
  let toastTimer = 0;
  let rebuildQueued = false;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function pushStrength() {
    return (clamp(repulsion, 0, 100) / 100) * MAX_PUSH;
  }

  function readSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get({ repulsion: DEFAULT_REPULSION }, (stored) => {
          repulsion = clamp(Number(stored && stored.repulsion) || 0, 0, 100);
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }

  function buildTargets() {
    if (!active || !document.body) return;

    for (const target of targets) target.el.style.translate = "";

    const list = [];
    const all = document.body.querySelectorAll("*");
    let scanned = 0;

    for (const el of all) {
      if (scanned++ > MAX_SCAN) break;
      const tag = el.tagName;
      if (
        tag === "SCRIPT" ||
        tag === "STYLE" ||
        tag === "LINK" ||
        tag === "META" ||
        tag === "NOSCRIPT" ||
        tag === "TEMPLATE" ||
        tag === "HEAD" ||
        tag === "SVG" ||
        tag === "PATH"
      ) {
        continue;
      }
      if (el.id === "touchit-toast" || el.closest("#touchit-toast")) continue;

      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) continue;
      if (rect.bottom < -80 || rect.top > window.innerHeight + 80) continue;
      if (rect.right < -80 || rect.left > window.innerWidth + 80) continue;

      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
        continue;
      }

      list.push({
        el,
        bx: rect.left + rect.width / 2,
        by: rect.top + rect.height / 2,
        tx: 0,
        ty: 0
      });
    }

    if (list.length > MAX_TARGETS) {
      const step = list.length / MAX_TARGETS;
      const sampled = [];
      for (let i = 0; i < MAX_TARGETS; i++) sampled.push(list[Math.floor(i * step)]);
      targets = sampled;
    } else {
      targets = list;
    }

    schedule();
  }

  function schedule() {
    if (!frame && active) frame = requestAnimationFrame(tick);
  }

  function tick() {
    frame = 0;
    if (!active) return;

    const radius = RADIUS;
    const maxPush = pushStrength();
    let moving = false;

    for (const target of targets) {
      let desiredX = 0;
      let desiredY = 0;

      if (pointerInside) {
        const dx = target.bx - mouseX;
        const dy = target.by - mouseY;
        const distance = Math.hypot(dx, dy);
        if (distance < radius && distance > 0.001) {
          const falloff = 1 - distance / radius;
          const push = falloff * falloff * maxPush;
          desiredX = (dx / distance) * push;
          desiredY = (dy / distance) * push;
        }
      }

      target.tx += (desiredX - target.tx) * EASE;
      target.ty += (desiredY - target.ty) * EASE;

      if (Math.abs(target.tx) < 0.05 && Math.abs(target.ty) < 0.05) {
        if (target.tx || target.ty) {
          target.tx = 0;
          target.ty = 0;
          target.el.style.translate = "";
        }
        continue;
      }

      moving = true;
      target.el.style.translate = target.tx.toFixed(2) + "px " + target.ty.toFixed(2) + "px";
    }

    if (moving) schedule();
  }

  function onPointerMove(event) {
    mouseX = event.clientX;
    mouseY = event.clientY;
    pointerInside = true;
    schedule();
  }

  function onPointerLeave(event) {
    if (event && event.relatedTarget) return;
    pointerInside = false;
    schedule();
  }

  function onViewportChange() {
    if (!active || rebuildQueued) return;
    rebuildQueued = true;
    requestAnimationFrame(() => {
      rebuildQueued = false;
      if (active) buildTargets();
    });
  }

  function addStyle() {
    if (styleEl) return;
    styleEl = document.createElement("style");
    styleEl.id = "touchit-style";
    styleEl.textContent = [
      "html.touchit-active, html.touchit-active * {",
      "  -webkit-user-select: none !important;",
      "  user-select: none !important;",
      "}",
      "html.touchit-active body * {",
      "  pointer-events: none !important;",
      "}",
      "#touchit-toast {",
      "  position: fixed;",
      "  top: 18px;",
      "  left: 50%;",
      "  transform: translateX(-50%);",
      "  z-index: 2147483647;",
      "  background: #111827;",
      "  color: #f9fafb;",
      "  font: 600 13px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;",
      "  padding: 10px 16px;",
      "  border-radius: 999px;",
      "  border: 1px solid rgba(255, 255, 255, 0.18);",
      "  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.35);",
      "  pointer-events: none !important;",
      "  opacity: 0;",
      "  animation: touchit-toast-in 0.18s ease forwards;",
      "}",
      "@keyframes touchit-toast-in { to { opacity: 1; } }"
    ].join("\n");
    (document.head || document.documentElement).appendChild(styleEl);
    document.documentElement.classList.add("touchit-active");
  }

  function removeToast() {
    clearTimeout(toastTimer);
    if (toastEl) {
      toastEl.remove();
      toastEl = null;
    }
  }

  function showToast(text) {
    removeToast();
    toastEl = document.createElement("div");
    toastEl.id = "touchit-toast";
    toastEl.textContent = text;
    document.documentElement.appendChild(toastEl);
    toastTimer = setTimeout(removeToast, 3000);
  }

  async function enable() {
    if (active) return true;
    await readSettings();
    if (!document.body) return false;

    active = true;
    addStyle();
    buildTargets();

    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerdown", onPointerMove, { passive: true });
    document.addEventListener("mouseleave", onPointerLeave);
    window.addEventListener("scroll", onViewportChange, { passive: true });
    window.addEventListener("resize", onViewportChange);

    showToast("touchIt is on. Everything dodges your cursor. Click the toolbar icon to stop.");
    return true;
  }

  function disable() {
    if (!active) return false;
    active = false;

    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }

    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerdown", onPointerMove);
    document.removeEventListener("mouseleave", onPointerLeave);
    window.removeEventListener("scroll", onViewportChange);
    window.removeEventListener("resize", onViewportChange);

    pointerInside = false;
    for (const target of targets) target.el.style.translate = "";
    targets = [];

    if (styleEl) {
      styleEl.remove();
      styleEl = null;
    }
    document.documentElement.classList.remove("touchit-active");
    removeToast();
    return false;
  }

  if (chrome && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes.repulsion) return;
      repulsion = clamp(Number(changes.repulsion.newValue) || 0, 0, 100);
      if (active) schedule();
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string" || !message.type.startsWith("touchit:")) {
      return;
    }

    if (message.type === "touchit:state") {
      sendResponse({ enabled: active });
      return;
    }

    if (message.type === "touchit:enable") {
      enable().then(() => sendResponse({ enabled: active }));
      return true;
    }

    if (message.type === "touchit:disable") {
      sendResponse({ enabled: disable() });
      return;
    }

    if (message.type === "touchit:toggle") {
      if (active) {
        sendResponse({ enabled: disable() });
      } else {
        enable().then(() => sendResponse({ enabled: active }));
        return true;
      }
    }
  });
})();
