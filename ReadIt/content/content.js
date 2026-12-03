/*
 * ReadIt content script.
 *
 * Three jobs:
 *   1. Read the current selection into text chunks + character offsets.
 *   2. Highlight the chunk that is currently being spoken (CSS Custom Highlight
 *      API, so the page DOM is never modified).
 *   3. Provide the page-level experience: configurable hotkeys that read a
 *      selection without opening the popup, and a tiny status HUD pinned to the
 *      bottom-right corner.
 */
(function () {
  if (globalThis.__readitLoaded) return;
  globalThis.__readitLoaded = true;

  const HIGHLIGHT_NAME = 'readit-sentence';
  const ACTIVE_STATUSES = new Set(['loading', 'playing', 'paused']);
  const DEFAULT_HOTKEYS = {
    read: { ctrl: true, alt: false, shift: true, meta: false, key: 'Y' },
    toggle: { ctrl: true, alt: true, shift: false, meta: false, key: 'Y' },
    stop: { ctrl: true, alt: true, shift: false, meta: false, key: 'X' }
  };
  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIGCAPTION',
    'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR',
    'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT',
    'TH', 'THEAD', 'TR', 'UL'
  ]);

  let capture = null; // { id, text, sentences (chunks), segments }
  let sheet = null;
  let hotkeys = { ...DEFAULT_HOTKEYS };
  let selectionBusy = false;

  /* ------------------------------------------------------------- highlight */

  function newId() {
    if (globalThis.crypto && typeof crypto.randomUUID === 'function') {
      try {
        return crypto.randomUUID();
      } catch {
        // Fall through to the manual generator.
      }
    }
    const bytes = new Uint8Array(16);
    if (globalThis.crypto && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function ensureHighlightStyles() {
    if (sheet || !document.documentElement) return;
    const css = `::highlight(${HIGHLIGHT_NAME}) {
      background-color: #ffe08a;
      color: #1f1b16;
      text-decoration: underline;
      text-decoration-color: #d98a4b;
      text-decoration-thickness: 2px;
    }`;
    try {
      const constructed = new CSSStyleSheet();
      constructed.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, constructed];
      sheet = constructed;
      return;
    } catch {
      // Constructable stylesheets can be unavailable on older pages.
    }
    const style = document.createElement('style');
    style.setAttribute('data-readit', 'highlight');
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
    sheet = style;
  }

  function blockOf(node) {
    let element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    while (element && element !== document.body) {
      if (BLOCK_TAGS.has(element.tagName)) return element;
      element = element.parentElement;
    }
    return document.body;
  }

  function nodeClip(range, node) {
    if (!range.intersectsNode(node)) return null;
    const nodeRange = document.createRange();
    nodeRange.selectNodeContents(node);
    if (range.compareBoundaryPoints(Range.START_TO_START, nodeRange) > 0) {
      nodeRange.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, nodeRange) < 0) {
      nodeRange.setEnd(range.endContainer, range.endOffset);
    }
    if (nodeRange.collapsed) return null;
    // After clamping, the boundaries always live inside `node`.
    const start = nodeRange.startContainer === node ? nodeRange.startOffset : 0;
    const end = nodeRange.endContainer === node ? nodeRange.endOffset : node.nodeValue.length;
    if (end <= start) return null;
    return { start, end };
  }

  function yieldToMain() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  /*
   * Parsing a huge selection (Ctrl+A on a long article) can involve tens of
   * thousands of text nodes. Yield every so often so the page never appears to
   * hang while the selection is collected.
   */
  async function readSelection() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    // Clone so later clicks cannot collapse the range while we walk it.
    const range = selection.getRangeAt(0).cloneRange();
    const root = range.commonAncestorContainer.nodeType === Node.TEXT_NODE
      ? range.commonAncestorContainer.parentNode
      : range.commonAncestorContainer;
    if (!root) return null;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const segments = [];
    let text = '';
    let previousBlock = null;
    let node;
    let visited = 0;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue) continue;
      let clip;
      try {
        clip = nodeClip(range, node);
      } catch {
        continue;
      }
      if (!clip) continue;
      const block = blockOf(node);
      if (text && block !== previousBlock && !/\s$/.test(text)) text += '\n';
      segments.push({
        node,
        start: clip.start,
        end: clip.end,
        offset: text.length
      });
      text += node.nodeValue.slice(clip.start, clip.end);
      previousBlock = block;
      if ((++visited & 1023) === 0) await yieldToMain();
    }

    if (!text.trim() || segments.length === 0) return null;
    const processor = globalThis.ReadItTextProcessor;
    if (!processor) return null;
    const chunks = typeof processor.splitChunks === 'function'
      ? processor.splitChunks(text)
      : processor.splitSentences(text);
    if (!chunks || chunks.length === 0) return null;

    // Keep the same id when the selection is unchanged so a reopened popup or a
    // hotkey restart does not break highlighting for the in-progress reading.
    const id = capture && capture.text === text ? capture.id : newId();
    return {
      id,
      text,
      sentences: chunks,
      segments,
      wordCount: processor.countWords(text),
      title: document.title || location.hostname,
      url: location.href
    };
  }

  function rangeForSentence(sentence) {
    let startNode = null;
    let startOffset = 0;
    let endNode = null;
    let endOffset = 0;
    for (const segment of capture.segments) {
      const segmentEnd = segment.offset + (segment.end - segment.start);
      if (segmentEnd <= sentence.start || segment.offset >= sentence.end) continue;
      const localStart = Math.max(sentence.start, segment.offset) - segment.offset;
      const localEnd = Math.min(sentence.end, segmentEnd) - segment.offset;
      if (!startNode) {
        startNode = segment.node;
        startOffset = segment.start + localStart;
      }
      endNode = segment.node;
      endOffset = segment.start + localEnd;
    }
    if (!startNode || !endNode) return null;
    const range = document.createRange();
    try {
      range.setStart(startNode, Math.min(startOffset, startNode.nodeValue.length));
      range.setEnd(endNode, Math.min(endOffset, endNode.nodeValue.length));
    } catch {
      return null;
    }
    return range.collapsed ? null : range;
  }

  function clearHighlight() {
    if (globalThis.CSS && CSS.highlights) CSS.highlights.delete(HIGHLIGHT_NAME);
  }

  function highlight(index) {
    if (!capture || !capture.sentences[index]) return;
    if (!globalThis.CSS || !CSS.highlights || typeof Highlight !== 'function') return;
    const range = rangeForSentence(capture.sentences[index]);
    if (!range) return;
    ensureHighlightStyles();
    CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(range));

    const box = range.getBoundingClientRect();
    const viewport = window.innerHeight || document.documentElement.clientHeight;
    const inView = box.top >= 0 && box.bottom <= viewport;
    if (!inView) {
      const target = window.scrollY + box.top - viewport * 0.35;
      window.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    }
  }

  /* ------------------------------------------------------------------- HUD */

  const hud = { host: null, root: null, pill: null, msg: null, fill: null, hideTimer: null, state: null };

  function ensureHud() {
    if (hud.host && hud.host.isConnected) return hud;
    const host = document.createElement('div');
    host.setAttribute('data-readit', 'hud');
    host.style.cssText = [
      'all:initial',
      'display:block',
      'position:fixed',
      'right:16px',
      'bottom:16px',
      'z-index:2147483647',
      'pointer-events:none',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif'
    ].join(';');
    const root = host.attachShadow({ mode: 'open' });
    const css = `
      .pill {
        pointer-events: auto;
        width: 188px;
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 9px 10px 11px;
        border-radius: 10px;
        background: rgba(26, 22, 19, 0.94);
        color: #fdf7ef;
        font-size: 12px;
        line-height: 1.25;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
        position: relative;
        overflow: hidden;
        cursor: pointer;
        opacity: 0;
        transform: translateY(10px);
        transition: opacity 160ms ease, transform 160ms ease;
      }
      .pill.visible { opacity: 1; transform: translateY(0); }
      .spinner {
        width: 14px; height: 14px; flex: none;
        border-radius: 50%;
        border: 2px solid rgba(255, 255, 255, 0.28);
        border-top-color: #ffb27a;
        animation: readit-spin 800ms linear infinite;
      }
      .pill.playing .spinner { border-top-color: #7bd88f; animation-duration: 1700ms; }
      .pill.buffering .spinner { border-top-color: #ffcf6b; animation-duration: 1300ms; }
      .pill.paused .spinner { border-top-color: #ffcf6b; animation-play-state: paused; }
      .pill.done .spinner { border-color: #7bd88f; animation: none; }
      .pill.error .spinner { border-top-color: #ff7a68; animation: none; }
      @keyframes readit-spin { to { transform: rotate(360deg); } }
      .text { min-width: 0; display: flex; flex-direction: column; gap: 1px; flex: 1; }
      .label {
        font-size: 9px; font-weight: 700; letter-spacing: 0.09em;
        text-transform: uppercase; color: #ffb27a;
      }
      .pill.playing .label { color: #7bd88f; }
      .pill.buffering .label { color: #ffcf6b; }
      .pill.paused .label { color: #ffcf6b; }
      .pill.done .label { color: #7bd88f; }
      .pill.error .label { color: #ff7a68; }
      .msg { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px; }
      .stop {
        pointer-events: auto; flex: none; width: 18px; height: 18px;
        border: 0; border-radius: 5px; padding: 0;
        background: rgba(255, 255, 255, 0.14); color: #fdf7ef;
        font-size: 13px; line-height: 18px; cursor: pointer;
        opacity: 0; transition: opacity 120ms ease;
      }
      .pill:hover .stop { opacity: 1; }
      .stop:hover { background: rgba(255, 122, 104, 0.8); }
      .bar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: rgba(255, 255, 255, 0.16); }
      .fill {
        display: block; height: 100%; width: 0; background: #ffb27a;
        transition: width 240ms ease;
        background-image: repeating-linear-gradient(-45deg, rgba(255,255,255,0.16) 0 6px, transparent 6px 12px);
        background-size: 17px 100%;
      }
      .pill.playing .fill { background-color: #7bd88f; }
      .pill.buffering .fill { background-color: #ffcf6b; }
      .pill.paused .fill { background-color: #ffcf6b; }
      .pill.done .fill { background-color: #7bd88f; }
      .pill.error .fill { background-color: #ff7a68; }
      .pill.indeterminate .fill { animation: readit-stripe 900ms linear infinite; }
      @keyframes readit-stripe { from { background-position: 0 0; } to { background-position: 17px 0; } }
    `;
    try {
      const constructed = new CSSStyleSheet();
      constructed.replaceSync(css);
      root.adoptedStyleSheets = [constructed];
    } catch {
      const style = document.createElement('style');
      style.textContent = css;
      root.appendChild(style);
    }

    const pill = document.createElement('div');
    pill.className = 'pill';
    pill.innerHTML = '<span class="spinner"></span><span class="text"><span class="label">ReadIt</span><span class="msg"></span></span><button class="stop" type="button" title="Stop reading">×</button><span class="bar"><span class="fill"></span></span>';
    root.appendChild(pill);

    const msg = pill.querySelector('.msg');
    const fill = pill.querySelector('.fill');
    const stopButton = pill.querySelector('.stop');

    pill.addEventListener('click', (event) => {
      if (event.target === stopButton) {
        event.stopPropagation();
        requestStop();
        return;
      }
      const status = hud.state && hud.state.status;
      if (status === 'playing' || status === 'paused' || status === 'buffering') {
        sendRuntime({ type: 'readit:toggle' });
      }
    });

    document.documentElement.appendChild(host);
    hud.host = host;
    hud.root = root;
    hud.pill = pill;
    hud.msg = msg;
    hud.fill = fill;
    return hud;
  }

  function scheduleHide(delay) {
    clearTimeout(hud.hideTimer);
    hud.hideTimer = setTimeout(hideHud, delay);
  }

  function hideHud() {
    clearTimeout(hud.hideTimer);
    if (hud.pill) hud.pill.classList.remove('visible');
  }

  function showHud(kind, message, progress) {
    ensureHud();
    clearTimeout(hud.hideTimer);
    const pill = hud.pill;
    pill.className = `pill ${kind} visible`;
    if (progress === null || progress === undefined) {
      pill.classList.add('indeterminate');
      hud.fill.style.width = '100%';
    } else {
      pill.classList.remove('indeterminate');
      hud.fill.style.width = `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`;
    }
    hud.msg.textContent = message || '';
  }

  function updateHud(state) {
    hud.state = state || null;
    if (!state || state.status === 'idle') {
      hideHud();
      return;
    }
    const total = Number(state.total) || 0;
    const index = typeof state.index === 'number' ? state.index : 0;
    const percent = Math.round((state.progress || 0) * 100);
    if (state.status === 'loading') {
      showHud('loading', state.detail || 'Preparing…', state.loadingProgress === null || state.loadingProgress === undefined ? null : state.loadingProgress);
      return;
    }
    if (state.status === 'playing') {
      const where = total ? ` · ${Math.min(index + 1, total)}/${total}` : '';
      showHud('playing', `Reading${where} · ${percent}%`, state.progress || 0);
      return;
    }
    if (state.status === 'buffering') {
      const where = total ? ` · ${Math.min(index + 1, total)}/${total}` : '';
      showHud('buffering', `Buffering${where} · ${percent}%`, state.progress || 0);
      return;
    }
    if (state.status === 'paused') {
      showHud('paused', `Paused · ${percent}%`, state.progress || 0);
      return;
    }
    if (state.status === 'done') {
      showHud('done', 'Finished reading', 1);
      scheduleHide(2600);
      return;
    }
    if (state.status === 'error') {
      showHud('error', state.error || 'Something went wrong', 0);
      scheduleHide(10000);
    }
  }

  /* --------------------------------------------------------------- hotkeys */

  function keyFromEvent(event) {
    const code = event.code || '';
    let match;
    if ((match = /^Key([A-Z])$/.exec(code))) return match[1];
    if ((match = /^Digit([0-9])$/.exec(code))) return match[1];
    if ((match = /^(F(?:[1-9]|1[0-2]))$/.exec(code))) return match[1];
    const named = {
      Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete',
      Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
      ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc'
    };
    if (named[code]) return named[code];
    const punctuation = {
      Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
      Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`'
    };
    if (punctuation[code]) return punctuation[code];
    if (event.key && event.key.length === 1) return event.key.toUpperCase();
    return '';
  }

  function matchesHotkey(event, hotkey) {
    if (!hotkey || !hotkey.key) return false;
    return Boolean(event.ctrlKey) === Boolean(hotkey.ctrl) &&
      Boolean(event.altKey) === Boolean(hotkey.alt) &&
      Boolean(event.shiftKey) === Boolean(hotkey.shift) &&
      Boolean(event.metaKey) === Boolean(hotkey.meta) &&
      keyFromEvent(event) === hotkey.key;
  }

  function sendRuntime(message) {
    try {
      const result = chrome.runtime.sendMessage(message);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      // The extension was reloaded; stop quietly until the page is refreshed.
    }
  }

  function logEvent(level, event, data) {
    sendRuntime({ type: 'readit:log', entry: { t: Date.now(), level, event, data: data || {} } });
  }

  function onKeyDown(event) {
    if (event.repeat || event.isComposing) return;
    const key = keyFromEvent(event);
    if (!key) return;
    if (matchesHotkey(event, hotkeys.read)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      triggerRead();
      return;
    }
    if (matchesHotkey(event, hotkeys.toggle)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      sendRuntime({ type: 'readit:toggle' });
      return;
    }
    if (matchesHotkey(event, hotkeys.stop)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      requestStop();
    }
  }

  function normalizeHotkeys(value) {
    const merged = { ...DEFAULT_HOTKEYS };
    if (value && typeof value === 'object') {
      for (const name of Object.keys(DEFAULT_HOTKEYS)) {
        const hk = value[name];
        if (hk && typeof hk === 'object' && hk.key) {
          merged[name] = {
            ctrl: Boolean(hk.ctrl), alt: Boolean(hk.alt), shift: Boolean(hk.shift),
            meta: Boolean(hk.meta), key: String(hk.key).toUpperCase()
          };
        }
      }
    }
    return merged;
  }

  async function triggerRead() {
    if (selectionBusy) return;
    selectionBusy = true;
    showHud('loading', 'Reading the selection…', null);
    try {
      const result = await readSelection();
      if (!result) {
        logEvent('warn', 'hotkey:empty', {});
        showHud('error', 'Select some text first', 0);
        scheduleHide(3200);
        return;
      }
      capture = { id: result.id, text: result.text, sentences: result.sentences, segments: result.segments };
      ensureHighlightStyles();
      logEvent('info', 'hotkey:selection', {
        chars: result.text.length,
        words: result.wordCount,
        chunks: result.sentences.length
      });
      const response = await chrome.runtime.sendMessage({
        type: 'readit:auto-read',
        payload: {
          id: result.id,
          title: result.title,
          url: result.url,
          chunks: result.sentences,
          wordCount: result.wordCount
        }
      });
      if (!response || !response.ok) {
        showHud('error', (response && response.error) || 'Could not start reading', 0);
        scheduleHide(6000);
      }
    } catch (error) {
      const message = String((error && error.message) || error);
      logEvent('error', 'hotkey:error', { message });
      showHud('error', message, 0);
      scheduleHide(6000);
    } finally {
      selectionBusy = false;
    }
  }

  function requestStop() {
    sendRuntime({ type: 'readit:stop' });
  }

  try {
    chrome.storage.local
      .get({ hotkeys: DEFAULT_HOTKEYS })
      .then(({ hotkeys: stored }) => {
        hotkeys = normalizeHotkeys(stored);
      })
      .catch(() => {});
  } catch {
    // Storage is unavailable on some pages; defaults still work.
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.hotkeys) hotkeys = normalizeHotkeys(changes.hotkeys.newValue);
    });
  } catch {
    // Ignore.
  }

  document.addEventListener('keydown', onKeyDown, true);

  // Recover the HUD if the popup/offscreen is already reading when this content
  // script (re)loads.
  try {
    chrome.runtime.sendMessage({ type: 'readit:get-state' }).then((response) => {
      if (response && response.state) updateHud(response.state);
    }).catch(() => {});
  } catch {
    // Ignore.
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;

    if (message.type === 'readit:get-last-selection') {
      // The browser can collapse the selection when the toolbar icon is
      // clicked. Keep the last captured chunks so "Read again" still works.
      if (!capture) {
        sendResponse({ ok: false, reason: 'no-capture' });
        return;
      }
      const processor = globalThis.ReadItTextProcessor;
      sendResponse({
        ok: true,
        stale: true,
        id: capture.id,
        sentences: capture.sentences,
        wordCount: processor ? processor.countWords(capture.text) : 0,
        title: document.title || location.hostname,
        url: location.href
      });
      return;
    }

    if (message.type === 'readit:get-selection') {
      readSelection()
        .then((result) => {
          if (result) {
            ensureHighlightStyles();
            capture = { id: result.id, text: result.text, sentences: result.sentences, segments: result.segments };
            sendResponse({
              ok: true,
              id: result.id,
              sentences: result.sentences,
              wordCount: result.wordCount,
              title: result.title,
              url: result.url
            });
          } else {
            sendResponse({ ok: false, reason: 'no-selection' });
          }
        })
        .catch((error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
      return true;
    }

    if (message.type === 'readit:highlight') {
      if (capture && message.id === capture.id) highlight(message.index);
      return;
    }

    if (message.type === 'readit:clear-highlight') {
      clearHighlight();
      return;
    }

    if (message.type === 'readit:state') {
      updateHud(message.state);
      return;
    }
  });
})();
