/*
 * ReadIt content script.
 *
 * Reads the current text selection out of the page, and highlights the sentence
 * that is currently being spoken. Highlighting uses the CSS Custom Highlight API
 * so the page's DOM is never modified.
 */
(function () {
  if (globalThis.__readitLoaded) return;
  globalThis.__readitLoaded = true;

  const HIGHLIGHT_NAME = 'readit-sentence';
  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIGCAPTION',
    'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR',
    'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT',
    'TH', 'THEAD', 'TR', 'UL'
  ]);

  let capture = null; // { id, text, sentences, segments }
  let sheet = null;

  let cursorEnabled = false;
  let cursorTimer = null;
  let lastHoveredWord = '';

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

  function readSelection() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const root = range.commonAncestorContainer.nodeType === Node.TEXT_NODE
      ? range.commonAncestorContainer.parentNode
      : range.commonAncestorContainer;
    if (!root) return null;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const segments = [];
    let text = '';
    let previousBlock = null;
    let node;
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
    }

    if (!text.trim() || segments.length === 0) return null;
    const sentences = ReadItTextProcessor.splitSentences(text);
    if (sentences.length === 0) return null;

    return {
      id: newId(),
      text,
      sentences,
      segments,
      wordCount: ReadItTextProcessor.countWords(text),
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

  const WORD_CHAR = /[A-Za-z0-9\u00C0-\u024F'’\-]/;
  const HAS_LETTER = /[A-Za-z0-9\u00C0-\u024F]/;

  function wordAtPoint(x, y) {
    let node = null;
    let offset = 0;
    if (typeof document.caretPositionFromPoint === 'function') {
      const position = document.caretPositionFromPoint(x, y);
      if (position) {
        node = position.offsetNode;
        offset = position.offset;
      }
    }
    if (!node && typeof document.caretRangeFromPoint === 'function') {
      const range = document.caretRangeFromPoint(x, y);
      if (range) {
        node = range.startContainer;
        offset = range.startOffset;
      }
    }
    if (!node || node.nodeType !== Node.TEXT_NODE) return '';
    const text = node.nodeValue || '';
    if (!text) return '';

    let index = Math.max(0, Math.min(offset, text.length - 1));
    if (!WORD_CHAR.test(text[index] || '')) {
      if (index > 0 && WORD_CHAR.test(text[index - 1] || '')) index -= 1;
      else return '';
    }
    let start = index;
    let end = index + 1;
    while (start > 0 && WORD_CHAR.test(text[start - 1])) start--;
    while (end < text.length && WORD_CHAR.test(text[end])) end++;
    const word = text.slice(start, end).replace(/^['’\-]+|['’\-]+$/g, '');
    return HAS_LETTER.test(word) ? word : '';
  }

  function scheduleHover(x, y) {
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => {
      if (!cursorEnabled) return;
      const word = wordAtPoint(x, y);
      if (!word) {
        lastHoveredWord = '';
        return;
      }
      if (word === lastHoveredWord) return;
      lastHoveredWord = word;
      try {
        chrome.runtime.sendMessage({ type: 'readit:hover-word', word }).catch(() => {});
      } catch {
        // The extension was reloaded; stop quietly until the page is refreshed.
      }
    }, 70);
  }

  function onMouseMove(event) {
    if (!cursorEnabled) return;
    scheduleHover(event.clientX, event.clientY);
  }

  function setCursorEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === cursorEnabled) return;
    cursorEnabled = next;
    lastHoveredWord = '';
    clearTimeout(cursorTimer);
    if (cursorEnabled) document.addEventListener('mousemove', onMouseMove, { passive: true });
    else document.removeEventListener('mousemove', onMouseMove);
  }

  try {
    chrome.storage.local
      .get({ followCursor: false })
      .then(({ followCursor }) => {
        if (followCursor) setCursorEnabled(true);
      })
      .catch(() => {});
  } catch {
    // Storage is unavailable on some pages; the popup can still enable it.
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'readit:get-selection') {
      const result = readSelection();
      if (result) {
        ensureHighlightStyles();
        // Keep the same id when the selection is unchanged so a reopened popup
        // does not break highlighting for an in-progress reading.
        const id = capture && capture.text === result.text ? capture.id : result.id;
        capture = { id, text: result.text, sentences: result.sentences, segments: result.segments };
        sendResponse({
          ok: true,
          id,
          sentences: result.sentences,
          wordCount: result.wordCount,
          title: result.title,
          url: result.url
        });
      } else {
        sendResponse({ ok: false, reason: 'no-selection' });
      }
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
    if (message.type === 'readit:cursor-mode') {
      setCursorEnabled(message.enabled);
      sendResponse({ ok: true });
      return true;
    }
  });
})();
