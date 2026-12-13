(() => {
  if (globalThis.__webplayCore) return;
  globalThis.__webplayCore = true;

  const EFFECTS = new Map();
  let activeId = null;
  let activeCtx = null;
  let toastEl = null;
  let toastTimer = 0;
  let baseStyle = null;

  function metaById(id) {
    return (globalThis.WEBPLAY_EFFECTS || []).find((effect) => effect.id === id) || null;
  }

  function settingsKey(id) {
    return "webplay.settings." + id;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function ensureBaseStyle() {
    if (baseStyle && baseStyle.isConnected) return;
    baseStyle = document.createElement("style");
    baseStyle.id = "webplay-base";
    baseStyle.textContent = [
      "#webplay-toast {",
      "  position: fixed; top: 18px; left: 50%; transform: translateX(-50%);",
      "  z-index: 2147483647; background: #0b1020; color: #f8fafc;",
      "  font: 700 13px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;",
      "  padding: 10px 16px; border-radius: 999px;",
      "  border: 1px solid rgba(255, 255, 255, 0.18);",
      "  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.4);",
      "  pointer-events: none !important; opacity: 0;",
      "  animation: webplay-toast-in 0.18s ease forwards;",
      "}",
      "@keyframes webplay-toast-in { to { opacity: 1; } }"
    ].join("\n");
    (document.head || document.documentElement).appendChild(baseStyle);
  }

  function showToast(text, accent) {
    ensureBaseStyle();
    clearTimeout(toastTimer);
    if (toastEl) toastEl.remove();
    toastEl = document.createElement("div");
    toastEl.id = "webplay-toast";
    toastEl.textContent = text;
    if (accent) toastEl.style.borderColor = accent;
    document.documentElement.appendChild(toastEl);
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.remove();
      toastEl = null;
    }, 3200);
  }

  function makeAudio() {
    let audioCtx = null;
    let hum = null;

    function ensure() {
      if (!audioCtx) {
        const Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) return null;
        audioCtx = new Ctor();
      }
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      return audioCtx;
    }

    return {
      tone(freq, duration, type, gain) {
        try {
          const ac = ensure();
          if (!ac) return;
          const osc = ac.createOscillator();
          const amp = ac.createGain();
          osc.type = type || "sine";
          osc.frequency.value = freq || 220;
          amp.gain.value = gain == null ? 0.05 : gain;
          osc.connect(amp).connect(ac.destination);
          const now = ac.currentTime;
          amp.gain.exponentialRampToValueAtTime(0.0001, now + (duration || 0.12));
          osc.start(now);
          osc.stop(now + (duration || 0.12));
        } catch {}
      },
      startHum(freq, gain) {
        try {
          const ac = ensure();
          if (!ac || hum) return;
          const osc = ac.createOscillator();
          const amp = ac.createGain();
          osc.type = "sawtooth";
          osc.frequency.value = freq || 60;
          amp.gain.value = gain == null ? 0.02 : gain;
          osc.connect(amp).connect(ac.destination);
          osc.start();
          hum = { osc: osc, amp: amp };
        } catch {}
      },
      stopHum() {
        try {
          if (!hum) return;
          hum.osc.stop();
          hum.osc.disconnect();
          hum.amp.disconnect();
          hum = null;
        } catch {}
      },
      close() {
        try {
          this.stopHum();
          if (audioCtx) {
            audioCtx.close();
            audioCtx = null;
          }
        } catch {}
      }
    };
  }

  function makeCtx(id) {
    const styles = [];
    const cleanup = [];
    const audio = makeAudio();
    const ctx = {
      id: id,
      document: document,
      window: window,
      audio: audio,
      settings: {},
      helpers: {
        clamp: clamp,
        rand: function (min, max) {
          return min + Math.random() * (max - min);
        },
        pick: function (list) {
          return list[Math.floor(Math.random() * list.length)];
        }
      },
      toast: function (text) {
        const meta = metaById(id);
        showToast(text, meta ? meta.accent : null);
      },
      addStyle: function (css) {
        const style = document.createElement("style");
        style.dataset.webplay = id;
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
        styles.push(style);
        return style;
      },
      onCleanup: function (fn) {
        if (typeof fn === "function") cleanup.push(fn);
      },
      _styles: styles,
      _cleanup: cleanup
    };
    return ctx;
  }

  async function loadSettings(id) {
    const meta = metaById(id) || { defaults: {} };
    const key = settingsKey(id);
    let stored = {};
    try {
      const got = await chrome.storage.local.get({ [key]: {} });
      stored = got[key] || {};
    } catch {}
    return Object.assign({}, meta.defaults, stored);
  }

  function registerEffect(definition) {
    if (!definition || !definition.id) return;
    EFFECTS.set(definition.id, definition);
  }

  function teardown(ctx) {
    if (!ctx) return;
    for (const fn of ctx._cleanup) {
      try {
        fn();
      } catch {}
    }
    for (const style of ctx._styles) {
      try {
        style.remove();
      } catch {}
    }
    try {
      ctx.audio.close();
    } catch {}
  }

  async function select(id) {
    if (!id) return { activeId: activeId };
    const impl = EFFECTS.get(id);
    if (!impl) return { activeId: activeId };
    if (activeId === id) return { activeId: activeId };

    disable();

    const ctx = makeCtx(id);
    ctx.settings = await loadSettings(id);
    activeId = id;
    activeCtx = ctx;
    document.documentElement.classList.add("webplay-active");
    document.documentElement.dataset.webplay = id;

    try {
      await impl.enable(ctx);
    } catch (error) {
      teardown(ctx);
      document.documentElement.classList.remove("webplay-active");
      delete document.documentElement.dataset.webplay;
      activeId = null;
      activeCtx = null;
      return { activeId: null, error: String(error) };
    }

    const meta = metaById(id);
    ctx.toast((meta ? meta.name : id) + " is on. Click the WebPlay icon to switch.");
    broadcastBadge();
    return { activeId: activeId };
  }

  function disable() {
    if (!activeId) return { activeId: null };
    const impl = EFFECTS.get(activeId);
    const ctx = activeCtx;
    try {
      if (impl && impl.disable) impl.disable(ctx);
    } catch {}
    teardown(ctx);
    document.documentElement.classList.remove("webplay-active");
    delete document.documentElement.dataset.webplay;
    activeId = null;
    activeCtx = null;
    broadcastBadge();
    return { activeId: null };
  }

  function broadcastBadge() {
    try {
      chrome.runtime.sendMessage({ type: "webplay:badge", activeId: activeId }, () => {
        void chrome.runtime.lastError;
      });
    } catch {}
  }

  if (chrome && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !activeId) return;
      const key = settingsKey(activeId);
      if (!changes[key]) return;
      const meta = metaById(activeId) || { defaults: {} };
      const next = Object.assign({}, meta.defaults, changes[key].newValue || {});
      if (!activeCtx) return;
      activeCtx.settings = next;
      const impl = EFFECTS.get(activeId);
      try {
        if (impl && impl.onSettings) impl.onSettings(activeCtx, next);
      } catch {}
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string" || message.type.indexOf("webplay:") !== 0) {
      return;
    }

    if (message.type === "webplay:state") {
      sendResponse({ activeId: activeId });
      return;
    }

    if (message.type === "webplay:select") {
      select(message.id)
        .then((result) => sendResponse(result))
        .catch(() => sendResponse({ activeId: null }));
      return true;
    }

    if (message.type === "webplay:disable") {
      sendResponse(disable());
      return;
    }
  });

  globalThis.WebPlay = {
    registerEffect: registerEffect,
    select: select,
    disable: disable,
    metaById: metaById,
    get activeId() {
      return activeId;
    }
  };
})();
