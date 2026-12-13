(() => {
  if (!globalThis.WebPlay) return;

  const MAX_TARGETS = 240;
  const MAX_SCAN = 9000;
  const SKIP = new Set([
    "SCRIPT", "STYLE", "LINK", "META", "NOSCRIPT", "TEMPLATE", "HEAD",
    "SVG", "PATH", "BR", "HR", "IFRAME", "CANVAS"
  ]);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  WebPlay.registerEffect({
    id: "bounceit",

    enable(ctx) {
      const doc = ctx.document;
      const state = {
        active: true,
        gravity: clamp(Number(ctx.settings.gravity) || 0, 0, 100),
        bounciness: clamp(Number(ctx.settings.bounciness) || 0, 0, 100),
        targets: [],
        targetSet: new Set(),
        frame: 0,
        last: 0,
        scrollQueued: false
      };

      function gravitySpeed() {
        return (state.gravity / 100) * 2600;
      }

      function bounceFactor() {
        return (state.bounciness / 100) * 0.86;
      }

      function computeFloor(target) {
        const rect = target.el.getBoundingClientRect();
        const originalTop = rect.top - target.ty;
        target.floor = Math.max(0, window.innerHeight - originalTop - rect.height);
      }

      function buildTargets() {
        if (!state.active || !doc.body) return;

        for (const target of state.targets) target.el.style.translate = "";
        state.targets = [];
        state.targetSet = new Set();

        const list = [];
        let scanned = 0;

        for (const el of doc.body.querySelectorAll("*")) {
          if (scanned++ > MAX_SCAN) break;
          const tag = el.tagName;
          if (SKIP.has(tag)) continue;
          if (el.closest("#webplay-toast")) continue;
          if (el.children.length > 0) continue;

          const rect = el.getBoundingClientRect();
          if (rect.width < 6 || rect.height < 6) continue;
          if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
          if (rect.right < 0 || rect.left > window.innerWidth) continue;

          const style = getComputedStyle(el);
          if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
            continue;
          }
          if (style.display === "contents" || style.display === "table-column" || style.display === "table-column-group") {
            continue;
          }
          const replaced =
            tag === "IMG" || tag === "VIDEO" || tag === "CANVAS" ||
            tag === "IFRAME" || tag === "INPUT" || tag === "BUTTON" || tag === "SELECT";
          if (style.display === "inline" && !replaced) continue;

          list.push(el);
        }

        let chosen = list;
        if (list.length > MAX_TARGETS) {
          const step = list.length / MAX_TARGETS;
          chosen = [];
          for (let i = 0; i < MAX_TARGETS; i++) chosen.push(list[Math.floor(i * step)]);
        }

        for (const el of chosen) {
          const target = {
            el: el,
            ty: 0,
            vy: ctx.helpers.rand(20, 120),
            floor: 0,
            resting: false
          };
          computeFloor(target);
          state.targets.push(target);
          state.targetSet.add(el);
        }

        state.last = 0;
        start();
      }

      function start() {
        if (!state.frame && state.active) state.frame = requestAnimationFrame(tick);
      }

      function tick(now) {
        state.frame = 0;
        if (!state.active) return;

        const dt = state.last ? Math.min((now - state.last) / 1000, 0.05) : 0.016;
        state.last = now;
        const g = gravitySpeed();
        const bounce = bounceFactor();

        for (const target of state.targets) {
          if (target.resting) {
            if (target.ty !== target.floor) target.el.style.translate = "0px " + target.floor.toFixed(1) + "px";
            continue;
          }

          target.vy += g * dt;
          target.ty += target.vy * dt;

          if (target.ty >= target.floor) {
            target.ty = target.floor;
            if (Math.abs(target.vy) < 70) {
              target.vy = 0;
              target.resting = true;
            } else {
              target.vy = -target.vy * bounce;
            }
          }

          target.el.style.translate = "0px " + target.ty.toFixed(1) + "px";
        }

        start();
      }

      function findTarget(node) {
        let current = node;
        while (current && current !== doc.body) {
          if (state.targetSet.has(current)) return current;
          current = current.parentElement;
        }
        return null;
      }

      function onPointerDown(event) {
        const el = findTarget(event.target);
        if (!el) return;
        const target = state.targets.find((item) => item.el === el);
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        target.resting = false;
        target.vy = -(760 + ctx.helpers.rand(0, 520));
      }

      function onViewportChange() {
        if (!state.active || state.scrollQueued) return;
        state.scrollQueued = true;
        requestAnimationFrame(() => {
          state.scrollQueued = false;
          if (!state.active) return;
          for (const target of state.targets) computeFloor(target);
        });
      }

      ctx.addStyle([
        "html.webplay-active body * { cursor: grab !important; }",
        "html.webplay-active body *:active { cursor: grabbing !important; }"
      ].join("\n"));

      buildTargets();

      doc.addEventListener("pointerdown", onPointerDown, true);
      window.addEventListener("scroll", onViewportChange, { passive: true });
      window.addEventListener("resize", onViewportChange);

      ctx.onCleanup(() => {
        state.active = false;
        if (state.frame) {
          cancelAnimationFrame(state.frame);
          state.frame = 0;
        }
        doc.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("scroll", onViewportChange);
        window.removeEventListener("resize", onViewportChange);
        for (const target of state.targets) target.el.style.translate = "";
        state.targets = [];
        state.targetSet = new Set();
      });

      ctx._state = state;
    },

    onSettings(ctx, settings) {
      const state = ctx._state;
      if (!state) return;
      state.gravity = clamp(Number(settings.gravity) || 0, 0, 100);
      state.bounciness = clamp(Number(settings.bounciness) || 0, 0, 100);
      for (const target of state.targets) target.resting = false;
    }
  });
})();
