(() => {
  if (!globalThis.WebPlay) return;

  const RADIUS = 240;
  const MAX_PUSH = 70;
  const EASE = 0.2;
  const MAX_TARGETS = 450;
  const MAX_SCAN = 6000;
  // Page-framing containers (sections, main, sidebars, full-width bands)
  // stay put; only the smaller contents inside them dodge the cursor.
  const LANDMARKS = new Set(["SECTION", "MAIN", "HEADER", "FOOTER", "NAV", "ASIDE"]);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function isHugeContainer(el, rect) {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const wf = rect.width / vw;
    const hf = rect.height / vh;
    const af = wf * hf;

    if (af >= 0.28) return true;
    if (wf >= 0.55 && hf >= 0.35) return true;
    if (wf >= 0.85 && hf >= 0.18) return true;
    if (hf >= 0.85 && wf >= 0.3) return true;
    if (LANDMARKS.has(el.tagName) && (wf >= 0.5 || hf >= 0.5 || af >= 0.12)) return true;
    // A wrapper holding lots of contents is a container, even when its
    // own box is not huge (e.g. an inbox sidebar full of rows).
    if (af >= 0.06 && el.getElementsByTagName("*").length >= 12) return true;
    return false;
  }

  WebPlay.registerEffect({
    id: "touchit",

    enable(ctx) {
      const doc = ctx.document;
      const state = {
        active: true,
        repulsion: clamp(Number(ctx.settings.repulsion) || 0, 0, 100),
        targets: [],
        mouseX: -9999,
        mouseY: -9999,
        inside: false,
        frame: 0,
        schedule: null
      };

      function pushStrength() {
        return (state.repulsion / 100) * MAX_PUSH;
      }

      function buildTargets() {
        if (!state.active || !doc.body) return;

        for (const target of state.targets) target.el.style.translate = "";

        const list = [];
        let scanned = 0;

        for (const el of doc.body.querySelectorAll("*")) {
          if (scanned++ > MAX_SCAN) break;
          const tag = el.tagName;
          if (
            tag === "SCRIPT" || tag === "STYLE" || tag === "LINK" ||
            tag === "META" || tag === "NOSCRIPT" || tag === "TEMPLATE" ||
            tag === "HEAD" || tag === "SVG" || tag === "PATH"
          ) {
            continue;
          }
          if (el.closest("#webplay-toast")) continue;

          const rect = el.getBoundingClientRect();
          if (rect.width < 10 || rect.height < 10) continue;
          if (rect.bottom < -80 || rect.top > window.innerHeight + 80) continue;
          if (rect.right < -80 || rect.left > window.innerWidth + 80) continue;
          if (isHugeContainer(el, rect)) continue;

          const style = getComputedStyle(el);
          if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
            continue;
          }

          list.push({
            el: el,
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
          state.targets = sampled;
        } else {
          state.targets = list;
        }

        schedule();
      }

      function schedule() {
        if (!state.frame && state.active) state.frame = requestAnimationFrame(tick);
      }

      function tick() {
        state.frame = 0;
        if (!state.active) return;

        const maxPush = pushStrength();
        let moving = false;

        for (const target of state.targets) {
          let desiredX = 0;
          let desiredY = 0;

          if (state.inside) {
            const dx = target.bx - state.mouseX;
            const dy = target.by - state.mouseY;
            const distance = Math.hypot(dx, dy);
            if (distance < RADIUS && distance > 0.001) {
              const falloff = 1 - distance / RADIUS;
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
        state.mouseX = event.clientX;
        state.mouseY = event.clientY;
        state.inside = true;
        schedule();
      }

      function onPointerLeave(event) {
        if (event && event.relatedTarget) return;
        state.inside = false;
        schedule();
      }

      function onViewportChange() {
        if (!state.active) return;
        requestAnimationFrame(() => {
          if (state.active) buildTargets();
        });
      }

      state.schedule = schedule;

      ctx.addStyle([
        "html.webplay-active, html.webplay-active * {",
        "  -webkit-user-select: none !important;",
        "  user-select: none !important;",
        "}",
        "html.webplay-active body * {",
        "  pointer-events: none !important;",
        "}"
      ].join("\n"));

      buildTargets();

      doc.addEventListener("pointermove", onPointerMove, { passive: true });
      doc.addEventListener("pointerdown", onPointerMove, { passive: true });
      doc.addEventListener("mouseleave", onPointerLeave);
      window.addEventListener("scroll", onViewportChange, { passive: true });
      window.addEventListener("resize", onViewportChange);

      ctx.onCleanup(() => {
        state.active = false;
        if (state.frame) {
          cancelAnimationFrame(state.frame);
          state.frame = 0;
        }
        doc.removeEventListener("pointermove", onPointerMove);
        doc.removeEventListener("pointerdown", onPointerMove);
        doc.removeEventListener("mouseleave", onPointerLeave);
        window.removeEventListener("scroll", onViewportChange);
        window.removeEventListener("resize", onViewportChange);
        for (const target of state.targets) target.el.style.translate = "";
        state.targets = [];
      });

      ctx._state = state;
    },

    onSettings(ctx, settings) {
      const state = ctx._state;
      if (!state) return;
      state.repulsion = clamp(Number(settings.repulsion) || 0, 0, 100);
      if (state.active && state.schedule) state.schedule();
    }
  });
})();
