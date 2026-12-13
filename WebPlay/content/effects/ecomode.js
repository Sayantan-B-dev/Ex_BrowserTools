(() => {
  if (!globalThis.WebPlay) return;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  WebPlay.registerEffect({
    id: "ecomode",

    enable(ctx) {
      const doc = ctx.document;
      const state = {
        active: true,
        intensity: clamp(Number(ctx.settings.intensity) || 0, 0, 100),
        audio: Boolean(ctx.settings.audio),
        saved: ctx.helpers.rand(0, 6),
        last: 0,
        timer: 0,
        overlay: null,
        counter: null,
        valueEl: null,
        apply: null
      };

      const overlay = doc.createElement("div");
      overlay.id = "webplay-eco-overlay";

      const counter = doc.createElement("div");
      counter.id = "webplay-eco-counter";
      const title = doc.createElement("div");
      title.textContent = "● ECO MODE ON";
      const line = doc.createElement("div");
      line.append(doc.createTextNode("CO₂ saved "));
      const valueEl = doc.createElement("span");
      valueEl.textContent = state.saved.toFixed(2);
      line.append(valueEl, doc.createTextNode(" g"));

      ctx.addStyle([
        "#webplay-eco-overlay {",
        "  position: fixed; inset: 0; pointer-events: none;",
        "  z-index: 2147483645;",
        "  background:",
        "    repeating-linear-gradient(0deg,",
        "      rgba(0, 0, 0, var(--eco-line, 0.15)) 0px,",
        "      rgba(0, 0, 0, var(--eco-line, 0.15)) 1px,",
        "      transparent 1px, transparent 3px),",
        "    radial-gradient(ellipse at center, transparent 52%, rgba(0, 22, 8, 0.7) 100%),",
        "    linear-gradient(rgba(0, 255, 140, 0.10), rgba(0, 255, 140, 0.10));",
        "  animation: webplay-eco-flicker var(--eco-speed, 6s) steps(60) infinite;",
        "}",
        "@keyframes webplay-eco-flicker {",
        "  0%, 100% { filter: brightness(1); }",
        "  48% { filter: brightness(1.06); }",
        "  50% { filter: brightness(0.95); }",
        "  52% { filter: brightness(1.04); }",
        "}",
        "#webplay-eco-counter {",
        "  position: fixed; right: 14px; bottom: 14px; z-index: 2147483646;",
        "  pointer-events: none; font: 700 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;",
        "  color: #4ade80; background: rgba(3, 15, 8, 0.82);",
        "  border: 1px solid rgba(74, 222, 128, 0.4); border-radius: 10px;",
        "  padding: 8px 12px; letter-spacing: 0.04em;",
        "  text-shadow: 0 0 8px rgba(74, 222, 128, 0.8);",
        "  box-shadow: 0 0 22px rgba(74, 222, 128, 0.25);",
        "}",
        "#webplay-eco-counter span { color: #d1fae5; }"
      ].join("\n"));

      counter.append(title, line);
      doc.documentElement.append(overlay, counter);

      function apply() {
        const lineAlpha = 0.05 + (state.intensity / 100) * 0.3;
        const speed = Math.max(2.5, 9 - state.intensity * 0.06).toFixed(2) + "s";
        overlay.style.setProperty("--eco-line", lineAlpha.toFixed(3));
        overlay.style.setProperty("--eco-speed", speed);
        if (state.audio) ctx.audio.startHum(58, 0.012 + (state.intensity / 100) * 0.02);
        else ctx.audio.stopHum();
      }

      function tickCounter() {
        const now = performance.now();
        if (!state.last) state.last = now;
        const dt = Math.min((now - state.last) / 1000, 0.5);
        state.last = now;
        state.saved += (0.04 + (state.intensity / 100) * 0.14) * dt;
        valueEl.textContent = state.saved.toFixed(2);
      }

      state.overlay = overlay;
      state.counter = counter;
      state.valueEl = valueEl;
      state.apply = apply;

      apply();
      state.timer = setInterval(tickCounter, 160);

      ctx.onCleanup(() => {
        state.active = false;
        clearInterval(state.timer);
        ctx.audio.stopHum();
        overlay.remove();
        counter.remove();
      });

      ctx._state = state;
    },

    onSettings(ctx, settings) {
      const state = ctx._state;
      if (!state) return;
      state.intensity = clamp(Number(settings.intensity) || 0, 0, 100);
      state.audio = Boolean(settings.audio);
      if (state.apply) state.apply();
    }
  });
})();
