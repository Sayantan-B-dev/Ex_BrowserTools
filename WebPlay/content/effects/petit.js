(() => {
  if (!globalThis.WebPlay) return;

  const PETS = { cat: "🐱", dog: "🐶", dragon: "🐲", ghost: "👻" };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  WebPlay.registerEffect({
    id: "petit",

    enable(ctx) {
      const doc = ctx.document;
      const state = {
        active: true,
        pet: PETS[ctx.settings.pet] ? ctx.settings.pet : "cat",
        size: clamp(Number(ctx.settings.size) || 56, 32, 96),
        x: ctx.helpers.rand(20, Math.max(40, window.innerWidth - 120)),
        targetX: 0,
        dir: 1,
        speed: 34,
        hop: 0,
        pop: 1,
        pauseUntil: 0,
        loveUntil: 0,
        sleeping: false,
        frame: 0,
        last: 0
      };

      const wrap = doc.createElement("div");
      wrap.id = "webplay-pet";
      const tag = doc.createElement("span");
      tag.className = "tag";
      const body = doc.createElement("span");
      body.className = "body";
      body.textContent = PETS[state.pet];
      wrap.append(tag, body);

      ctx.addStyle([
        "#webplay-pet {",
        "  position: fixed; left: 0; bottom: 10px; z-index: 2147483647;",
        "  pointer-events: none; will-change: transform;",
        "  filter: drop-shadow(0 8px 12px rgba(0, 0, 0, 0.35));",
        "}",
        "#webplay-pet .body {",
        "  display: inline-block; pointer-events: auto; cursor: pointer;",
        "  -webkit-user-select: none; user-select: none; line-height: 1;",
        "  transition: transform 0.08s ease;",
        "}",
        "#webplay-pet .tag {",
        "  position: absolute; bottom: 100%; left: 50%; transform: translate(-50%, -6px);",
        "  background: #0b1020; color: #fff; font: 600 12px/1 system-ui, sans-serif;",
        "  padding: 5px 8px; border-radius: 999px; opacity: 0;",
        "  transition: opacity 0.15s ease; white-space: nowrap;",
        "  border: 1px solid rgba(255, 255, 255, 0.18);",
        "}",
        ".webplay-heart {",
        "  position: fixed; z-index: 2147483647; pointer-events: none;",
        "  font-size: 18px; animation: webplay-heart-up 1.1s ease-out forwards;",
        "}",
        "@keyframes webplay-heart-up {",
        "  to { transform: translateY(-74px) scale(1.5) rotate(12deg); opacity: 0; }",
        "}"
      ].join("\n"));

      doc.documentElement.appendChild(wrap);

      function clampX() {
        const max = Math.max(12, window.innerWidth - state.size - 16);
        state.x = clamp(state.x, 8, max);
        return max;
      }

      function chooseTarget(now) {
        const max = clampX();
        state.targetX = ctx.helpers.rand(8, max);
        if (Math.random() < 0.45) state.pauseUntil = now + ctx.helpers.rand(700, 2200);
      }

      function paint(now) {
        clampX();
        const moving = now >= state.pauseUntil;
        const bob = moving ? Math.sin(now / 150) * 2.6 : 0;
        wrap.style.transform = "translateX(" + state.x.toFixed(1) + "px) translateY(" + (state.hop + bob).toFixed(1) + "px)";
        body.style.fontSize = state.size + "px";
        body.style.transform = "scale(" + state.pop.toFixed(3) + ") rotate(" + (moving ? Math.sin(now / 130) * 5 : 0).toFixed(1) + "deg)";
        tag.textContent = state.sleeping ? "💤" : now < state.loveUntil ? "❤️" : "";
        tag.style.opacity = tag.textContent ? "1" : "0";
      }

      function schedule() {
        if (!state.frame && state.active) state.frame = requestAnimationFrame(tick);
      }

      function tick(now) {
        state.frame = 0;
        if (!state.active) return;
        if (!state.last) state.last = now;
        const dt = Math.min((now - state.last) / 1000, 0.05);
        state.last = now;

        state.hop += (0 - state.hop) * Math.min(1, dt * 9);
        state.pop += (1 - state.pop) * Math.min(1, dt * 8);

        if (now < state.pauseUntil) {
          state.sleeping = now > state.pauseUntil - 850;
        } else {
          state.sleeping = false;
          const dx = state.targetX - state.x;
          if (Math.abs(dx) < 3) {
            chooseTarget(now);
          } else {
            state.dir = dx >= 0 ? 1 : -1;
            state.x += state.dir * state.speed * dt;
          }
        }

        paint(now);
        schedule();
      }

      function spawnHeart() {
        const rect = body.getBoundingClientRect();
        const heart = doc.createElement("span");
        heart.className = "webplay-heart";
        heart.textContent = ctx.helpers.pick(["❤️", "💖", "💕", "✨"]);
        heart.style.left = rect.left + rect.width / 2 + ctx.helpers.rand(-14, 14) + "px";
        heart.style.top = rect.top + "px";
        doc.documentElement.appendChild(heart);
        heart.addEventListener("animationend", () => heart.remove());
        setTimeout(() => heart.remove(), 1400);
      }

      function feed(event) {
        event.preventDefault();
        state.loveUntil = performance.now() + 1600;
        state.pop = 1.35;
        state.hop = -12;
        spawnHeart();
        schedule();
      }

      function onScroll() {
        if (!state.active) return;
        state.hop = Math.min(state.hop, -12);
        if (Math.random() < 0.4) chooseTarget(performance.now());
        schedule();
      }

      function onResize() {
        clampX();
        paint(performance.now());
      }

      chooseTarget(performance.now());
      state.pauseUntil = performance.now() + 400;
      paint(performance.now());

      body.addEventListener("click", feed);
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("resize", onResize);
      schedule();

      ctx.onCleanup(() => {
        state.active = false;
        if (state.frame) {
          cancelAnimationFrame(state.frame);
          state.frame = 0;
        }
        body.removeEventListener("click", feed);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("resize", onResize);
        wrap.remove();
        for (const node of doc.querySelectorAll(".webplay-heart")) node.remove();
      });

      ctx._state = state;
      ctx._body = body;
    },

    onSettings(ctx, settings) {
      const state = ctx._state;
      if (!state) return;
      if (PETS[settings.pet]) state.pet = settings.pet;
      state.size = clamp(Number(settings.size) || 56, 32, 96);
      if (ctx._body) ctx._body.textContent = PETS[state.pet];
    }
  });
})();
