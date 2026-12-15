(() => {
  if (!globalThis.WebPlay) return;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function fmt(value) {
    return Math.round(value).toLocaleString("en-US");
  }

  const SECTIONS = [
    ["PAGE TEXT", [
      ["letters", "Letters"],
      ["chars", "Characters"],
      ["noSpaces", "Chars (no spaces)"],
      ["words", "Words"],
      ["digits", "Digits"],
      ["sentences", "Sentences"],
      ["avgWord", "Avg letters / word"]
    ]],
    ["DOM ELEMENTS", [
      ["elements", "Elements (total)"],
      ["divs", "Divs"],
      ["spans", "Spans"],
      ["links", "Links"],
      ["images", "Images"],
      ["videos", "Videos"],
      ["headings", "Headings"],
      ["paras", "Paragraphs"],
      ["buttons", "Buttons"],
      ["fields", "Form fields"],
      ["lists", "Lists"],
      ["tables", "Tables"],
      ["scripts", "Scripts"],
      ["styles", "Styles"],
      ["textNodes", "Text nodes"],
      ["maxDepth", "Max depth"]
    ]],
    ["PAGE SIZE", [
      ["htmlChars", "HTML characters"],
      ["htmlKb", "HTML size"],
      ["scans", "Stats scans"],
      ["lastScan", "Last scan"]
    ]],
    ["SESSION", [
      ["points", "Eco points"],
      ["uptime", "Uptime"]
    ]]
  ];

  WebPlay.registerEffect({
    id: "ecomode",

    enable(ctx) {
      const doc = ctx.document;
      const state = {
        active: true,
        intensity: clamp(Number(ctx.settings.intensity) || 0, 0, 100),
        scanlines: clamp(Number(ctx.settings.scanlines) || 0, 0, 100),
        tint: clamp(Number(ctx.settings.tint) || 0, 0, 100),
        flicker: ctx.settings.flicker !== false,
        dashboard: ctx.settings.dashboard !== false,
        live: ctx.settings.live !== false,
        refresh: clamp(Number(ctx.settings.refresh) || 1500, 500, 5000),
        audio: Boolean(ctx.settings.audio),
        saved: ctx.helpers.rand(0, 6),
        startedAt: performance.now(),
        scans: 0,
        last: 0,
        timer: 0,
        scanTimer: 0,
        scanDebounce: 0,
        observer: null,
        overlay: null,
        counter: null,
        rows: {},
        co2Row: null,
        pointsRow: null,
        uptimeRow: null,
        apply: null,
        scan: null
      };
      // scanlines/tint/refresh of 0 are valid settings, not "missing".
      if (ctx.settings.scanlines === undefined) state.scanlines = 55;
      if (ctx.settings.tint === undefined) state.tint = 45;
      if (ctx.settings.refresh === undefined) state.refresh = 1500;

      const overlay = doc.createElement("div");
      overlay.id = "webplay-eco-overlay";

      const counter = doc.createElement("div");
      counter.id = "webplay-eco-counter";
      const title = doc.createElement("div");
      title.className = "eco-title";
      title.textContent = "● ECO MODE ON";
      const co2Line = doc.createElement("div");
      co2Line.className = "eco-co2";
      co2Line.append(doc.createTextNode("CO₂ saved "));
      const valueEl = doc.createElement("span");
      valueEl.textContent = state.saved.toFixed(2);
      co2Line.append(valueEl, doc.createTextNode(" g"));

      const statsBox = doc.createElement("div");
      statsBox.className = "eco-stats";
      for (const [section, rows] of SECTIONS) {
        const head = doc.createElement("div");
        head.className = "eco-section";
        head.textContent = section;
        statsBox.appendChild(head);
        for (const [key, label] of rows) {
          const row = doc.createElement("div");
          row.className = "eco-row";
          const name = doc.createElement("span");
          name.textContent = label;
          const val = doc.createElement("span");
          val.className = "eco-val";
          val.textContent = "…";
          row.append(name, val);
          statsBox.appendChild(row);
          state.rows[key] = val;
        }
      }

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
        "    linear-gradient(rgba(0, 255, 140, var(--eco-tint, 0.1)), rgba(0, 255, 140, var(--eco-tint, 0.1)));",
        "  animation: webplay-eco-flicker var(--eco-speed, 6s) steps(60) infinite;",
        "}",
        "@keyframes webplay-eco-flicker {",
        "  0%, 100% { filter: brightness(1); }",
        "  48% { filter: brightness(1.06); }",
        "  50% { filter: brightness(0.95); }",
        "  52% { filter: brightness(1.04); }",
        "}",
        "#webplay-eco-counter {",
        "  position: fixed; right: 14px; top: 14px; z-index: 2147483646;",
        "  width: 248px; max-height: calc(100vh - 28px); overflow: hidden;",
        "  pointer-events: none; font: 700 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;",
        "  color: #4ade80; background: rgba(3, 15, 8, 0.88);",
        "  border: 1px solid rgba(74, 222, 128, 0.45); border-radius: 10px;",
        "  padding: 10px 12px; letter-spacing: 0.03em;",
        "  text-shadow: 0 0 8px rgba(74, 222, 128, 0.8);",
        "  box-shadow: 0 0 22px rgba(74, 222, 128, 0.25);",
        "}",
        "#webplay-eco-counter.mini .eco-stats { display: none; }",
        "#webplay-eco-counter .eco-title { color: #d1fae5; letter-spacing: 0.12em; }",
        "#webplay-eco-counter .eco-co2 { margin: 2px 0 6px; }",
        "#webplay-eco-counter .eco-co2 span { color: #d1fae5; }",
        "#webplay-eco-counter .eco-section {",
        "  margin-top: 8px; padding-top: 6px;",
        "  border-top: 1px solid rgba(74, 222, 128, 0.3);",
        "  color: #86efac; font-size: 10px; letter-spacing: 0.18em;",
        "}",
        "#webplay-eco-counter .eco-row {",
        "  display: flex; justify-content: space-between; gap: 12px;",
        "  font-weight: 400; color: rgba(187, 247, 208, 0.85);",
        "}",
        "#webplay-eco-counter .eco-val { color: #d1fae5; font-weight: 700; white-space: nowrap; }"
      ].join("\n"));

      counter.append(title, co2Line, statsBox);
      doc.documentElement.append(overlay, counter);
      state.co2Row = valueEl;
      state.pointsRow = state.rows.points;
      state.uptimeRow = state.rows.uptime;

      function depthOf(el) {
        let depth = 0;
        let current = el;
        while (current && depth < 300) {
          depth++;
          current = current.parentElement;
        }
        return depth;
      }

      function setRow(key, text) {
        const el = state.rows[key];
        if (el) el.textContent = text;
      }

      function scanStats() {
        if (!state.active || !doc.body) return;
        state.scans++;

        let letters = 0, digits = 0, spaces = 0, chars = 0, words = 0, sentences = 0, textNodes = 0;
        try {
          const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
              const parent = node.parentElement;
              if (!parent) return NodeFilter.FILTER_REJECT;
              if (parent.closest("#webplay-eco-counter")) return NodeFilter.FILTER_REJECT;
              const tag = parent.tagName;
              if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEMPLATE") {
                return NodeFilter.FILTER_REJECT;
              }
              return NodeFilter.FILTER_ACCEPT;
            }
          });
          let node;
          while ((node = walker.nextNode())) {
            const text = node.nodeValue || "";
            if (!text) continue;
            textNodes++;
            chars += text.length;
            letters += (text.match(/\p{L}/gu) || []).length;
            digits += (text.match(/\p{N}/gu) || []).length;
            spaces += (text.match(/\s/g) || []).length;
            sentences += (text.match(/[.!?]+/g) || []).length;
            const trimmed = text.trim();
            if (trimmed) words += trimmed.split(/\s+/).length;
          }
        } catch {}

        let elements = 0, divs = 0, spans = 0, links = 0, images = 0, videos = 0;
        let headings = 0, paras = 0, buttons = 0, fields = 0, lists = 0, tables = 0;
        let scripts = 0, styles = 0, maxDepth = 0;
        try {
          for (const el of doc.querySelectorAll("*")) {
            if (el.closest("#webplay-eco-counter, #webplay-eco-overlay")) continue;
            elements++;
            const tag = el.tagName;
            if (tag === "DIV") divs++;
            else if (tag === "SPAN") spans++;
            else if (tag === "A") links++;
            else if (tag === "IMG") images++;
            else if (tag === "VIDEO") videos++;
            else if (tag === "P") paras++;
            else if (tag === "BUTTON") buttons++;
            else if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") fields++;
            else if (tag === "UL" || tag === "OL") lists++;
            else if (tag === "TABLE") tables++;
            else if (tag === "SCRIPT") scripts++;
            else if (tag === "STYLE") styles++;
            if (/^H[1-6]$/.test(tag)) headings++;
            const depth = depthOf(el);
            if (depth > maxDepth) maxDepth = depth;
          }
        } catch {}

        let htmlChars = 0;
        try {
          htmlChars = doc.documentElement.outerHTML.length;
          htmlChars -= counter.outerHTML.length + overlay.outerHTML.length;
          htmlChars = Math.max(0, htmlChars);
        } catch {}

        setRow("letters", fmt(letters));
        setRow("chars", fmt(chars));
        setRow("noSpaces", fmt(chars - spaces));
        setRow("words", fmt(words));
        setRow("digits", fmt(digits));
        setRow("sentences", fmt(sentences));
        setRow("avgWord", words ? (letters / words).toFixed(1) : "0");
        setRow("elements", fmt(elements));
        setRow("divs", fmt(divs));
        setRow("spans", fmt(spans));
        setRow("links", fmt(links));
        setRow("images", fmt(images));
        setRow("videos", fmt(videos));
        setRow("headings", fmt(headings));
        setRow("paras", fmt(paras));
        setRow("buttons", fmt(buttons));
        setRow("fields", fmt(fields));
        setRow("lists", fmt(lists));
        setRow("tables", fmt(tables));
        setRow("scripts", fmt(scripts));
        setRow("styles", fmt(styles));
        setRow("textNodes", fmt(textNodes));
        setRow("maxDepth", fmt(maxDepth));
        setRow("htmlChars", fmt(htmlChars));
        setRow("htmlKb", (htmlChars / 1024).toFixed(1) + " KB");
        setRow("scans", fmt(state.scans));
        setRow("lastScan", new Date().toLocaleTimeString());
      }

      function queueScan() {
        clearTimeout(state.scanDebounce);
        state.scanDebounce = setTimeout(scanStats, 350);
      }

      function syncObserver() {
        if (state.live && !state.observer && doc.body) {
          state.observer = new MutationObserver((mutations) => {
            const relevant = mutations.some((mutation) => {
              const target = mutation.target;
              const el = target.nodeType === 1 ? target : target.parentElement;
              return el && !el.closest("#webplay-eco-counter, #webplay-eco-overlay");
            });
            if (relevant) queueScan();
          });
          state.observer.observe(doc.body, { childList: true, subtree: true, characterData: true });
        } else if (!state.live && state.observer) {
          state.observer.disconnect();
          state.observer = null;
        }
      }

      function restartScanTimer() {
        clearInterval(state.scanTimer);
        state.scanTimer = setInterval(scanStats, state.refresh);
      }

      function apply() {
        const lineAlpha = 0.02 + (state.scanlines / 100) * 0.38;
        const tintAlpha = (state.tint / 100) * 0.22;
        const speed = Math.max(2.5, 9 - state.intensity * 0.06).toFixed(2) + "s";
        overlay.style.setProperty("--eco-line", lineAlpha.toFixed(3));
        overlay.style.setProperty("--eco-tint", tintAlpha.toFixed(3));
        overlay.style.setProperty("--eco-speed", speed);
        overlay.style.animation = state.flicker ? "" : "none";
        counter.classList.toggle("mini", !state.dashboard);
        restartScanTimer();
        syncObserver();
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
        if (state.pointsRow) state.pointsRow.textContent = fmt(state.saved * 10);
        if (state.uptimeRow) {
          const secs = Math.floor((now - state.startedAt) / 1000);
          const mm = String(Math.floor(secs / 60)).padStart(2, "0");
          const ss = String(secs % 60).padStart(2, "0");
          state.uptimeRow.textContent = mm + ":" + ss;
        }
      }

      state.overlay = overlay;
      state.counter = counter;
      state.apply = apply;
      state.scan = scanStats;

      apply();
      scanStats();
      state.timer = setInterval(tickCounter, 160);

      ctx.onCleanup(() => {
        state.active = false;
        clearInterval(state.timer);
        clearInterval(state.scanTimer);
        clearTimeout(state.scanDebounce);
        if (state.observer) state.observer.disconnect();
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
      state.scanlines = settings.scanlines === undefined ? 55 : clamp(Number(settings.scanlines) || 0, 0, 100);
      state.tint = settings.tint === undefined ? 45 : clamp(Number(settings.tint) || 0, 0, 100);
      state.flicker = settings.flicker !== false;
      state.dashboard = settings.dashboard !== false;
      state.live = settings.live !== false;
      state.refresh = settings.refresh === undefined ? 1500 : clamp(Number(settings.refresh) || 1500, 500, 5000);
      state.audio = Boolean(settings.audio);
      if (state.apply) state.apply();
      if (state.scan) state.scan();
    }
  });
})();
