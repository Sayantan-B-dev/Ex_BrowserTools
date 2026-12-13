(() => {
  if (!globalThis.WebPlay) return;

  const EMOJI = ["🪩", "✨", "🎉", "💃", "🕺", "🎵", "🎶", "🔵", "🟡", "🟣", "🌈", "⭐", "🔥"];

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
        overlay: null,
        restart: null
      };

      function spawnEmoji() {
        const node = document.createElement("span");
        node.className = "webplay-disco-emoji";
        node.textContent = ctx.helpers.pick(EMOJI);
        node.style.left = ctx.helpers.rand(2, 94).toFixed(1) + "vw";
        node.style.fontSize = Math.round(ctx.helpers.rand(20, 46)) + "px";
        node.style.animationDuration = ctx.helpers.rand(1.6, 3.2).toFixed(2) + "s";
        node.style.animationDelay = ctx.helpers.rand(0, 0.4).toFixed(2) + "s";
        node.addEventListener("animationend", () => node.remove());
        doc.documentElement.appendChild(node);
        setTimeout(() => node.remove(), 4200);
      }

      function beat() {
        if (!state.active) return;
        if (state.overlay) {
          state.overlay.style.opacity = String(0.22 + state.intensity / 200);
          setTimeout(() => {
            if (state.overlay) state.overlay.style.opacity = "0";
          }, 110);
        }

        const count = 1 + Math.round(state.intensity / 28);
        for (let i = 0; i < count; i++) spawnEmoji();

        if (state.audio) ctx.audio.tone(220 + Math.random() * 520, 0.09, "square", 0.03);
      }

      function restart() {
        clearInterval(state.beatTimer);
        const ms = Math.max(360, 1000 - state.intensity * 6);
        state.beatTimer = setInterval(beat, ms);
      }

      state.restart = restart;

      ctx.addStyle([
        "html[data-webplay='discomode'] body {",
        "  animation: webplay-disco-hue 6s linear infinite !important;",
        "}",
        "@keyframes webplay-disco-hue {",
        "  from { filter: hue-rotate(0deg) saturate(1.45) brightness(1.02); }",
        "  to { filter: hue-rotate(360deg) saturate(1.45) brightness(1.02); }",
        "}",
        "#webplay-disco-overlay {",
        "  position: fixed; inset: 0; pointer-events: none;",
        "  z-index: 2147483646; mix-blend-mode: screen; opacity: 0;",
        "  transition: opacity 0.12s ease;",
        "  background: radial-gradient(circle at 50% 50%,",
        "    rgba(255, 0, 170, 0.55), rgba(0, 200, 255, 0.4) 42%, transparent 72%);",
        "}",
        ".webplay-disco-emoji {",
        "  position: fixed; top: -64px; z-index: 2147483646;",
        "  pointer-events: none; will-change: transform;",
        "  animation: webplay-disco-fall linear forwards;",
        "  filter: drop-shadow(0 6px 12px rgba(0, 0, 0, 0.35));",
        "}",
        "@keyframes webplay-disco-fall {",
        "  to { transform: translateY(115vh) rotate(720deg); opacity: 0; }",
        "}"
      ].join("\n"));

      state.overlay = document.createElement("div");
      state.overlay.id = "webplay-disco-overlay";
      doc.documentElement.appendChild(state.overlay);

      restart();

      ctx.onCleanup(() => {
        state.active = false;
        clearInterval(state.beatTimer);
        if (state.overlay) {
          state.overlay.remove();
          state.overlay = null;
        }
        for (const node of doc.querySelectorAll(".webplay-disco-emoji")) node.remove();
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
