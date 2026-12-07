const GROUP_PREFIX = "ryb-hl-";

export const HIGHLIGHT_COLORS = {
  yellow: { label: "Yellow", css: "rgba(255, 213, 74, 0.52)" },
  green: { label: "Green", css: "rgba(93, 214, 139, 0.42)" },
  blue: { label: "Blue", css: "rgba(97, 174, 255, 0.4)" },
  pink: { label: "Pink", css: "rgba(255, 122, 165, 0.4)" },
  purple: { label: "Purple", css: "rgba(178, 138, 255, 0.42)" }
};

const COLOR_NAMES = Object.keys(HIGHLIGHT_COLORS);

export function colorFor(name) {
  return HIGHLIGHT_COLORS[name] ? name : "yellow";
}

export function colorCss(name) {
  return (HIGHLIGHT_COLORS[colorFor(name)] || HIGHLIGHT_COLORS.yellow).css;
}

export function textNodesOf(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const nodes = [];
  let node = walker.nextNode();
  while (node) {
    nodes.push(node);
    node = walker.nextNode();
  }
  return nodes;
}

function offsetToPoint(nodes, offset) {
  let remaining = Math.max(0, offset);
  for (const node of nodes) {
    const length = node.nodeValue.length;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
  }
  const last = nodes[nodes.length - 1];
  return last ? { node: last, offset: last.nodeValue.length } : null;
}

export function rangeFromOffsets(nodes, start, end) {
  if (!nodes.length) return null;
  const startPoint = offsetToPoint(nodes, start);
  const endPoint = offsetToPoint(nodes, end);
  if (!startPoint || !endPoint) return null;
  const range = document.createRange();
  try {
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
    return range;
  } catch {
    return null;
  }
}

export function pageContainerFor(root, page) {
  if (page == null || page === "" || page === "doc") return root;
  const selector = `[data-page="${String(page).replace(/"/g, '\\"')}"]`;
  return root.querySelector(selector) || root;
}

export function captureHtmlSelection(root) {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const commonEl = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
  if (!commonEl || !root.contains(commonEl)) return null;
  const quote = range.toString().replace(/\s+/g, " ").trim();
  if (!quote) return null;

  const container = commonEl.closest("[data-page]");
  const page = container && container.dataset ? container.dataset.page : "doc";
  const target = container && root.contains(container) ? container : root;

  const beforeRange = document.createRange();
  beforeRange.selectNodeContents(target);
  try {
    beforeRange.setEnd(range.startContainer, range.startOffset);
  } catch {
    return null;
  }
  const start = beforeRange.toString().length;
  const end = start + range.toString().length;
  const rect = range.getBoundingClientRect();

  return {
    page: page === "doc" ? "doc" : Number(page) || page,
    start,
    end,
    quote: quote.slice(0, 4000),
    rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
  };
}

function clearGroups() {
  if (!globalThis.CSS || !CSS.highlights) return;
  for (const name of COLOR_NAMES) CSS.highlights.delete(`${GROUP_PREFIX}${name}`);
}

export function applyHtmlHighlights(root, highlights) {
  const ranges = new Map();
  if (!globalThis.CSS || !CSS.highlights || typeof Highlight !== "function") return ranges;
  clearGroups();
  const groups = new Map(COLOR_NAMES.map((name) => [name, []]));

  for (const highlight of highlights || []) {
    const container = pageContainerFor(root, highlight.page);
    const nodes = textNodesOf(container);
    const range = rangeFromOffsets(nodes, highlight.start, highlight.end);
    if (!range) continue;
    ranges.set(highlight.id, range);
    const color = colorFor(highlight.color);
    if (!groups.has(color)) groups.set(color, []);
    groups.get(color).push(range);
  }

  for (const [name, list] of groups) {
    if (list.length) CSS.highlights.set(`${GROUP_PREFIX}${name}`, new Highlight(...list));
  }
  return ranges;
}

export function capturePdfSelection(pageEl) {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!element || !pageEl.contains(element)) return null;

  const quote = range.toString().replace(/\s+/g, " ").trim();
  if (!quote) return null;

  const pageRect = pageEl.getBoundingClientRect();
  const rects = [];
  for (const raw of Array.from(range.getClientRects())) {
    if (raw.width < 1 || raw.height < 1) continue;
    const left = (raw.left - pageRect.left) / pageRect.width;
    const top = (raw.top - pageRect.top) / pageRect.height;
    const width = raw.width / pageRect.width;
    const height = raw.height / pageRect.height;
    if (left < -0.02 || left > 1.02 || top < -0.02 || top > 1.02) continue;
    rects.push({
      x: Math.max(0, left),
      y: Math.max(0, top),
      w: Math.min(1, width),
      h: Math.min(1, height)
    });
  }
  if (!rects.length) return null;

  return {
    page: Number(pageEl.dataset.page) || 1,
    quote: quote.slice(0, 4000),
    rects
  };
}

export function renderPdfHighlightOverlays(layer, highlights) {
  if (!layer) return;
  layer.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (const highlight of highlights || []) {
    for (const rect of highlight.rects || []) {
      const mark = document.createElement("span");
      mark.className = "pdf-hl";
      mark.style.left = `${rect.x * 100}%`;
      mark.style.top = `${rect.y * 100}%`;
      mark.style.width = `${rect.w * 100}%`;
      mark.style.height = `${rect.h * 100}%`;
      mark.style.background = colorCss(highlight.color);
      mark.dataset.highlightId = highlight.id;
      fragment.appendChild(mark);
    }
  }
  layer.appendChild(fragment);
}

export function scrollRangeIntoView(root, range, offset = 70) {
  if (!range) return false;
  const rect = range.getBoundingClientRect();
  const rootRect = root.getBoundingClientRect();
  if (!rect.height && !rect.width) return false;
  root.scrollTop += rect.top - rootRect.top - offset;
  return true;
}
