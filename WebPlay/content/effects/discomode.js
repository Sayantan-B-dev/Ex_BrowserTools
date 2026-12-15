(() => {
  if (!globalThis.WebPlay) return;

  const EMOJI = ["🪩", "✨", "🎉", "💃", "🕺", "🎵", "🎶", "🔵", "🟡", "🟣", "🌈", "⭐", "🔥", "💥", "🎊"];

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  WebPlay.registerEffect({
    id: "discomode",

    enable(ctx) {
      const doc = ctx.document;
      const state = {
        active: true,
        intensity: clamp(Number(ctx.settings.intensity) || 0, 0, 100),
        audio: Boolean(ctx.settings.audio),
        beatTimer: 0,
        timers: [],
        overlay: null,
        restart: null
      };

      function later(fn, ms) {
        const id = setTimeout(() => {
          state.timers = state.timers.filter((item) => item !== id);
          if (state.active) fn();
        }, ms);
        state.timers.push(id);
        return id;
      }

      function clearTimers() {
        for (const id of state.timers) clearTimeout(id);
        state.timers = [];
      }

      function randomColor(alpha) {
        const hue = Math.round(ctx.helpers.rand(0, 360));
        const sat = Math.round(ctx.helpers.rand(70, 100));
        const light = Math.round(ctx.helpers.rand(42, 64));
        return "hsla(" + hue + ", " + sat + "%, " + light + "%, " + alpha + ")";
      }

      function randomFlashBg() {
        const a = randomColor(ctx.helpers.rand(0.45, 0.8));
        const b = randomColor(ctx.helpers.rand(0.35, 0.7));
        const c = randomColor(ctx.helpers.rand(0.3, 0.65));
        const angle = Math.round(ctx.helpers.rand(0, 360));
        const x = Math.round(ctx.helpers.rand(0, 100));
        const y = Math.round(ctx.helpers.rand(0, 100));
        const kind = Math.floor(ctx.helpers.rand(0, 6));
        if (kind === 0) return "linear-gradient(" + angle + "deg, " + a + ", " + b + ", " + c + ")";
        if (kind === 1) return "radial-gradient(circle at " + x + "% " + y + "%, " + a + ", " + b + " 48%, " + c + " 78%, transparent)";
        if (kind === 2) return "conic-gradient(from " + angle + "deg at " + x + "% " + y + "%, " + a + ", " + b + ", " + c + ", " + a + ")";
        if (kind === 3) {
          const band = Math.round(ctx.helpers.rand(24, 90));
          return "repeating-linear-gradient(" + angle + "deg, " + a + " 0 " + band + "px, " + b + " " + band + "px " + band * 2 + "px, " + c + " " + band * 2 + "px " + band * 3 + "px)";
        }
        if (kind === 4) return "radial-gradient(ellipse at " + x + "% " + y + "%, " + a + ", transparent 70%), linear-gradient(" + angle + "deg, " + b + ", " + c + ")";
        return a;
      }

      function flash() {
        if (!state.overlay) return;
        state.overlay.style.background = randomFlashBg();
        const strength = 0.4 + (state.intensity / 100) * 0.55;
        state.overlay.style.opacity = String(clamp(ctx.helpers.rand(0.35, 0.9) * strength, 0.15, 0.95));
        doc.documentElement.style.setProperty("--webplay-disco-hue-dur", ctx.helpers.rand(2, 9).toFixed(2) + "s");
        doc.documentElement.style.setProperty("--webplay-disco-sat", ctx.helpers.rand(1.1, 2).toFixed(2));
      }

      function fly(node, x, y, dx, dy) {
        node.style.left = x.toFixed(1) + "px";
        node.style.top = y.toFixed(1) + "px";
        node.style.setProperty("--dx", dx.toFixed(1) + "px");
        node.style.setProperty("--dy", dy.toFixed(1) + "px");
        node.style.setProperty("--rot", Math.round(ctx.helpers.rand(-720, 720)) + "deg");
        node.style.setProperty("--scale", ctx.helpers.rand(0.7, 1.8).toFixed(2));
      }

      function spawnEmoji() {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const roll = Math.random();
        let x, y, dx, dy;

        if (roll < 0.45) {
          const edge = ctx.helpers.pick(["top", "bottom", "left", "right"]);
          if (edge === "top") {
            x = ctx.helpers.rand(0, vw); y = -70;
            dx = ctx.helpers.rand(-vw * 0.45, vw * 0.45); dy = vh + 140;
          } else if (edge === "bottom") {
            x = ctx.helpers.rand(0, vw); y = vh + 20;
            dx = ctx.helpers.rand(-vw * 0.45, vw * 0.45); dy = -(vh + 140);
          } else if (edge === "left") {
            x = -70; y = ctx.helpers.rand(0, vh);
            dx = vw + 140; dy = ctx.helpers.rand(-vh * 0.45, vh * 0.45);
          } else {
            x = vw + 20; y = ctx.helpers.rand(0, vh);
            dx = -(vw + 140); dy = ctx.helpers.rand(-vh * 0.45, vh * 0.45);
          }
        } else if (roll < 0.8) {
          x = ctx.helpers.rand(vw * 0.12, vw * 0.88);
          y = ctx.helpers.rand(vh * 0.12, vh * 0.88);
          const angle = ctx.helpers.rand(0, Math.PI * 2);
          const dist = ctx.helpers.rand(vw * 0.15, vw * 0.55);
          dx = Math.cos(angle) * dist;
          dy = Math.sin(angle) * dist;
        } else {
          x = ctx.helpers.rand(0, vw); y = -70;
          dx = ctx.helpers.rand(-vw * 0.6, vw * 0.6); dy = vh + 140;
        }

        const node = document.createElement("span");
        node.className = "webplay-disco-emoji";
        node.textContent = ctx.helpers.pick(EMOJI);
        node.style.fontSize = Math.round(ctx.helpers.rand(20, 46) + state.intensity * 0.2) + "px";
        node.style.animationDuration =
          ctx.helpers.rand(1.3, 3.1) * (1.25 - state.intensity / 160) + "s";
        node.style.animationDelay = ctx.helpers.rand(0, 0.35).toFixed(2) + "s";
        fly(node, x, y, dx, dy);
        node.addEventListener("animationend", () => node.remove());
        doc.documentElement.appendChild(node);
        later(() => node.remove(), 4500);
      }

      function spawnBurst() {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const cx = ctx.helpers.rand(vw * 0.1, vw * 0.9);
        const cy = ctx.helpers.rand(vh * 0.1, vh * 0.9);
        const count = 6 + Math.round(state.intensity / 10);
        for (let i = 0; i < count; i++) {
          const node = document.createElement("span");
          node.className = "webplay-disco-dot";
          const size = ctx.helpers.rand(5, 14);
          node.style.width = size.toFixed(1) + "px";
          node.style.height = size.toFixed(1) + "px";
          node.style.background = randomColor(0.95);
          node.style.borderRadius = Math.random() < 0.5 ? "50%" : "2px";
          const angle = ctx.helpers.rand(0, Math.PI * 2);
          const dist = ctx.helpers.rand(80, Math.max(160, vw * 0.38));
          node.style.animationDuration = ctx.helpers.rand(0.7, 1.5).toFixed(2) + "s";
          fly(node, cx, cy, Math.cos(angle) * dist, Math.sin(angle) * dist);
          node.addEventListener("animationend", () => node.remove());
          doc.documentElement.appendChild(node);
          later(() => node.remove(), 2200);
        }
      }

      function beat() {
        if (!state.active) return;

        const flashes = 2 + (state.intensity > 70 ? 1 : 0) + (Math.random() < 0.4 ? 1 : 0);
        for (let i = 0; i < flashes; i++) {
          later(flash, i * ctx.helpers.rand(70, 150));
        }
        later(() => {
          if (state.overlay) state.overlay.style.opacity = "0";
        }, flashes * 150 + 120);

        const count = 2 + Math.round(state.intensity / 14);
        for (let i = 0; i < count; i++) spawnEmoji();
        if (Math.random() < 0.75) spawnBurst();

        if (state.audio) {
          ctx.audio.tone(ctx.helpers.rand(140, 880), 0.09, ctx.helpers.pick(["square", "sawtooth", "triangle"]), 0.03);
        }
      }

      function restart() {
        clearInterval(state.beatTimer);
        clearTimers();
        const ms = Math.max(360, 1000 - state.intensity * 6);
        state.beatTimer = setInterval(beat, ms);
        beat();
      }

      state.restart = restart;

      ctx.addStyle([
        "html[data-webplay='discomode'] body {",
        "  animation: webplay-disco-hue var(--webplay-disco-hue-dur, 6s) linear infinite !important;",
        "}",
        "@keyframes webplay-disco-hue {",
        "  from { filter: hue-rotate(0deg) saturate(var(--webplay-disco-sat, 1.45)) brightness(1.05); }",
        "  to { filter: hue-rotate(360deg) saturate(var(--webplay-disco-sat, 1.45)) brightness(1.05); }",
        "}",
        "#webplay-disco-overlay {",
        "  position: fixed; inset: 0; pointer-events: none;",
        "  z-index: 2147483646; mix-blend-mode: screen; opacity: 0;",
        "  transition: opacity 0.08s ease;",
        "}",
        ".webplay-disco-emoji {",
        "  position: fixed; left: 0; top: 0; z-index: 2147483646;",
        "  pointer-events: none; will-change: transform;",
        "  animation: webplay-disco-fly linear forwards;",
        "  filter: drop-shadow(0 6px 12px rgba(0, 0, 0, 0.35));",
        "}",
        "@keyframes webplay-disco-fly {",
        "  0% { transform: translate(0, 0) rotate(0deg) scale(1); opacity: 1; }",
        "  70% { opacity: 1; }",
        "  100% { transform: translate(var(--dx, 0px), var(--dy, 110vh)) rotate(var(--rot, 360deg)) scale(var(--scale, 1)); opacity: 0; }",
        "}",
        ".webplay-disco-dot {",
        "  position: fixed; left: 0; top: 0; z-index: 2147483646;",
        "  pointer-events: none; will-change: transform;",
        "  animation: webplay-disco-dot-fly ease-out forwards;",
        "}",
        "@keyframes webplay-disco-dot-fly {",
        "  to { transform: translate(var(--dx, 0px), var(--dy, 0px)) rotate(var(--rot, 180deg)) scale(var(--scale, 1)); opacity: 0; }",
        "}"
      ].join("\n"));

      state.overlay = document.createElement("div");
      state.overlay.id = "webplay-disco-overlay";
      doc.documentElement.appendChild(state.overlay);

      restart();

      ctx.onCleanup(() => {
        state.active = false;
        clearInterval(state.beatTimer);
        clearTimers();
        doc.documentElement.style.removeProperty("--webplay-disco-hue-dur");
        doc.documentElement.style.removeProperty("--webplay-disco-sat");
        if (state.overlay) {
          state.overlay.remove();
          state.overlay = null;
        }
        for (const node of doc.querySelectorAll(".webplay-disco-emoji, .webplay-disco-dot")) node.remove();
      });

      ctx._state = state;
    },

    onSettings(ctx, settings) {
      const state = ctx._state;
      if (!state) return;
      state.intensity = clamp(Number(settings.intensity) || 0, 0, 100);
      state.audio = Boolean(settings.audio);
      if (state.restart) state.restart();
    }
  });
})();
