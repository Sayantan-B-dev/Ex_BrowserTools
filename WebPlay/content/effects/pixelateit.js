(() => {
  if (!globalThis.WebPlay) return;

  const MAX_TARGETS = 90;
  const MAX_SCAN = 1500;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function readPixelSize(value) {
    const n = Number(value);
    return clamp(Number.isFinite(n) ? n : 40, 0, 120);
  }

  WebPlay.registerEffect({
    id: "pixelateit",

    enable(ctx) {
      const doc = ctx.document;
      const state = {
        active: true,
        pixelSize: readPixelSize(ctx.settings.pixelSize),
        grid: Boolean(ctx.settings.grid),
        targets: [],
        frame: 0,
        last: 0,
        gridEl: null,
        observer: null,
        rebuildTimer: 0
      };

      ctx.addStyle([
        ".webplay-pixel-canvas { position: absolute; pointer-events: none; z-index: 2147483000; image-rendering: pixelated; }",
        "#webplay-pixel-grid {",
        "  position: fixed; inset: 0; pointer-events: none;",
        "  z-index: 2147483645; mix-blend-mode: overlay; opacity: 0.5;",
        "  background-image:",
        "    linear-gradient(rgba(255, 255, 255, 0.09) 1px, transparent 1px),",
        "    linear-gradient(90deg, rgba(255, 255, 255, 0.09) 1px, transparent 1px);",
        "}"
      ].join("\n"));

      function block() {
        return clamp(state.pixelSize, 0, 120);
      }

      function smallSize(rect) {
        const b = block();
        const divisor = b > 0 ? b : 1;
        return {
          w: Math.min(1024, Math.max(1, Math.round(rect.width / divisor))),
          h: Math.min(1024, Math.max(1, Math.round(rect.height / divisor)))
        };
      }

      function draw(target) {
        const el = target.el;
        const canvas = target.canvas;
        if (el.tagName === "VIDEO" && el.readyState < 2) return;
        try {
          const c2d = target.ctx2d;
          c2d.imageSmoothingEnabled = false;
          c2d.clearRect(0, 0, canvas.width, canvas.height);
          c2d.drawImage(el, 0, 0, canvas.width, canvas.height);
        } catch {}
      }

      function fit(target) {
        const rect = target.el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) {
          target.canvas.style.display = "none";
          return;
        }
        target.canvas.style.display = "block";
        target.canvas.style.left = (rect.left + window.scrollX).toFixed(1) + "px";
        target.canvas.style.top = (rect.top + window.scrollY).toFixed(1) + "px";
        target.canvas.style.width = rect.width.toFixed(1) + "px";
        target.canvas.style.height = rect.height.toFixed(1) + "px";

        const size = smallSize(rect);
        if (target.canvas.width !== size.w || target.canvas.height !== size.h) {
          target.canvas.width = size.w;
          target.canvas.height = size.h;
          draw(target);
        }
      }

      function clearTargets() {
        for (const target of state.targets) target.canvas.remove();
        state.targets = [];
      }

      function updateGrid() {
        if (!state.grid) {
          if (state.gridEl) {
            state.gridEl.remove();
            state.gridEl = null;
          }
          return;
        }
        if (!state.gridEl) {
          state.gridEl = doc.createElement("div");
          state.gridEl.id = "webplay-pixel-grid";
          doc.documentElement.appendChild(state.gridEl);
        }
        const size = Math.max(block(), 1) + "px";
        state.gridEl.style.backgroundSize = size + " " + size;
      }

      function build() {
        if (!state.active || !doc.body) return;

        clearTargets();

        let scanned = 0;
        for (const el of doc.body.querySelectorAll("img, video")) {
          if (scanned++ > MAX_SCAN) break;
          if (el.closest("#webplay-toast")) continue;
          if (state.targets.length >= MAX_TARGETS) break;

          const rect = el.getBoundingClientRect();
          if (rect.width < 16 || rect.height < 16) continue;
          if (rect.right <= 0 || rect.bottom <= 0) continue;

          const style = getComputedStyle(el);
          if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
            continue;
          }

          const canvas = doc.createElement("canvas");
          canvas.className = "webplay-pixel-canvas";
          const size = smallSize(rect);
          canvas.width = size.w;
          canvas.height = size.h;
          canvas.style.left = (rect.left + window.scrollX).toFixed(1) + "px";
          canvas.style.top = (rect.top + window.scrollY).toFixed(1) + "px";
          canvas.style.width = rect.width.toFixed(1) + "px";
          canvas.style.height = rect.height.toFixed(1) + "px";
          if (style.borderRadius && style.borderRadius !== "0px") {
            canvas.style.borderRadius = style.borderRadius;
          }

          doc.documentElement.appendChild(canvas);

          const target = { el: el, canvas: canvas, ctx2d: canvas.getContext("2d") };
          state.targets.push(target);

          if (el.tagName === "IMG") {
            if (el.complete && el.naturalWidth > 0) {
              draw(target);
            } else {
              el.addEventListener(
                "load",
                () => {
                  if (!state.active) return;
                  fit(target);
                  draw(target);
                },
                { once: true }
              );
            }
          } else {
            draw(target);
          }
        }

        updateGrid();
        start();
      }

      function start() {
        if (!state.frame && state.active) state.frame = requestAnimationFrame(tick);
      }

      function tick(now) {
        state.frame = 0;
        if (!state.active) return;

        if (now - state.last >= 70) {
          state.last = now;
          for (const target of state.targets) {
            if (target.el.tagName === "VIDEO" && target.el.readyState >= 2) draw(target);
          }
        }

        start();
      }

      function scheduleRebuild() {
        clearTimeout(state.rebuildTimer);
        state.rebuildTimer = setTimeout(() => {
          if (state.active) build();
        }, 320);
      }

      function onResize() {
        if (!state.active) return;
        for (const target of state.targets) fit(target);
        scheduleRebuild();
      }

      build();

      state.observer = new MutationObserver(scheduleRebuild);
      if (doc.body) state.observer.observe(doc.body, { childList: true, subtree: true });
      window.addEventListener("resize", onResize);

      ctx.onCleanup(() => {
        state.active = false;
        if (state.frame) {
          cancelAnimationFrame(state.frame);
          state.frame = 0;
        }
        clearTimeout(state.rebuildTimer);
        if (state.observer) state.observer.disconnect();
        window.removeEventListener("resize", onResize);
        clearTargets();
        if (state.gridEl) {
          state.gridEl.remove();
          state.gridEl = null;
        }
      });

      ctx._state = state;
      ctx._rebuild = build;
    },

    onSettings(ctx, settings) {
      const state = ctx._state;
      if (!state) return;
      state.pixelSize = readPixelSize(settings.pixelSize);
      state.grid = Boolean(settings.grid);
      if (state.active && ctx._rebuild) ctx._rebuild();
    }
  });
})();
