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
        scrollQueued: false,
        drag: null
      };

      function gravitySpeed() {
        return (state.gravity / 100) * 2600;
      }

      function bounceFactor() {
        return (state.bounciness / 100) * 0.86;
      }

      function computeBounds(target) {
        const rect = target.el.getBoundingClientRect();
        const originalLeft = rect.left - target.tx;
        const originalTop = rect.top - target.ty;
        target.minTx = -originalLeft;
        target.maxTx = Math.max(target.minTx, window.innerWidth - originalLeft - rect.width);
        target.minTy = -originalTop;
        target.maxTy = Math.max(target.minTy, window.innerHeight - originalTop - rect.height);
        target.tx = clamp(target.tx, target.minTx, target.maxTx);
        target.ty = clamp(target.ty, target.minTy, target.maxTy);
      }

      function restitution() {
        return clamp(bounceFactor() * ctx.helpers.rand(0.78, 1.12), 0.05, 0.95);
      }

      function scatter(target, power) {
        target.vx = clamp(target.vx + ctx.helpers.rand(-power, power), -950, 950);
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
            tx: 0,
            ty: 0,
            vx: ctx.helpers.rand(-150, 150),
            vy: ctx.helpers.rand(20, 140),
            minTx: 0,
            maxTx: 0,
            minTy: 0,
            maxTy: 0,
            dragging: false
          };
          computeBounds(target);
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

        for (const target of state.targets) {
          if (target.dragging) continue;

          target.vy += g * dt;
          target.vx *= 1 - 0.1 * dt;
          target.tx += target.vx * dt;
          target.ty += target.vy * dt;

          if (target.tx <= target.minTx) {
            target.tx = target.minTx;
            target.vx = Math.abs(target.vx) * restitution();
            target.vy += ctx.helpers.rand(-150, 150);
          } else if (target.tx >= target.maxTx) {
            target.tx = target.maxTx;
            target.vx = -Math.abs(target.vx) * restitution();
            target.vy += ctx.helpers.rand(-150, 150);
          }

          if (target.ty <= target.minTy) {
            target.ty = target.minTy;
            target.vy = Math.abs(target.vy) * restitution();
            scatter(target, 280);
          } else if (target.ty >= target.maxTy) {
            target.ty = target.maxTy;
            target.vy = -Math.abs(target.vy) * restitution();
            // Hit the floor, then scatter off in a random direction
            // instead of settling and stacking up along the bottom.
            scatter(target, 560);
            if (Math.abs(target.vy) < 160) {
              target.vy = -ctx.helpers.rand(180, 520);
            }
          }

          target.el.style.translate =
            target.tx.toFixed(1) + "px " + target.ty.toFixed(1) + "px";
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
        if (state.drag) return;
        const el = findTarget(event.target);
        if (!el) return;
        const target = state.targets.find((item) => item.el === el);
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();

        const rect = el.getBoundingClientRect();
        target.dragging = true;
        target.vx = 0;
        target.vy = 0;
        state.drag = {
          target: target,
          pointerId: event.pointerId,
          offsetX: event.clientX - rect.left,
          offsetY: event.clientY - rect.top,
          originalLeft: rect.left - target.tx,
          originalTop: rect.top - target.ty,
          lastX: event.clientX,
          lastY: event.clientY,
          lastT: performance.now(),
          throwVx: 0,
          throwVy: 0
        };
        try {
          doc.documentElement.setPointerCapture?.(event.pointerId);
        } catch {}
      }

      function onPointerMove(event) {
        const drag = state.drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        event.preventDefault();
        const target = drag.target;

        const now = performance.now();
        const dt = (now - drag.lastT) / 1000;
        if (dt > 0.001) {
          drag.throwVx = drag.throwVx * 0.65 + ((event.clientX - drag.lastX) / dt) * 0.35;
          drag.throwVy = drag.throwVy * 0.65 + ((event.clientY - drag.lastY) / dt) * 0.35;
          drag.lastX = event.clientX;
          drag.lastY = event.clientY;
          drag.lastT = now;
        }

        target.tx = clamp(event.clientX - drag.offsetX - drag.originalLeft, target.minTx, target.maxTx);
        target.ty = clamp(event.clientY - drag.offsetY - drag.originalTop, target.minTy, target.maxTy);
        target.el.style.translate = target.tx.toFixed(1) + "px " + target.ty.toFixed(1) + "px";
      }

      function onPointerUp(event) {
        const drag = state.drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        const target = drag.target;
        state.drag = null;
        target.dragging = false;

        target.vx = clamp(drag.throwVx + ctx.helpers.rand(-120, 120), -1400, 1400);
        target.vy = clamp(drag.throwVy, -1400, 1400);
        if (Math.hypot(target.vx, target.vy) < 80) {
          // A plain click (no throw) still kicks the piece back up.
          target.vx = ctx.helpers.rand(-420, 420);
          target.vy = -ctx.helpers.rand(420, 940);
        }
      }

      function onViewportChange() {
        if (!state.active || state.scrollQueued) return;
        state.scrollQueued = true;
        requestAnimationFrame(() => {
          state.scrollQueued = false;
          if (!state.active) return;
          for (const target of state.targets) {
            computeBounds(target);
            if (!target.dragging) {
              target.el.style.translate =
                target.tx.toFixed(1) + "px " + target.ty.toFixed(1) + "px";
            }
          }
        });
      }

      ctx.addStyle([
        "html.webplay-active body * { cursor: grab !important; touch-action: none !important; }",
        "html.webplay-active body *:active { cursor: grabbing !important; }"
      ].join("\n"));

      buildTargets();

      doc.addEventListener("pointerdown", onPointerDown, true);
      window.addEventListener("pointermove", onPointerMove, { passive: false });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
      window.addEventListener("scroll", onViewportChange, { passive: true });
      window.addEventListener("resize", onViewportChange);

      ctx.onCleanup(() => {
        state.active = false;
        state.drag = null;
        if (state.frame) {
          cancelAnimationFrame(state.frame);
          state.frame = 0;
        }
        doc.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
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
      for (const target of state.targets) {
        target.vx = clamp(target.vx + ctx.helpers.rand(-320, 320), -950, 950);
        if (Math.abs(target.vy) < 60) target.vy -= ctx.helpers.rand(120, 360);
      }
    }
  });
})();
