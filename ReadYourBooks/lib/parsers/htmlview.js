import { sanitizeHtml } from "../sanitize.js";
import {
  applyHtmlHighlights,
  captureHtmlSelection,
  rangeFromOffsets,
  scrollRangeIntoView,
  textNodesOf
} from "../highlights.js";
import { snippetAround, throttleFrame } from "../util.js";

function wrapSections(root, fallbackTitle) {
  const nodes = Array.from(root.childNodes);
  const fragment = document.createDocumentFragment();
  const sections = [];
  const toc = [];
  let current = null;
  let count = 0;

  const startSection = (heading) => {
    count += 1;
    const section = document.createElement("section");
    section.className = "doc-section";
    section.dataset.page = String(count);
    let label = fallbackTitle;
    let level = 1;
    if (heading) {
      label = heading.textContent.trim() || fallbackTitle;
      level = Number(heading.tagName.slice(1)) || 1;
      section.dataset.label = label;
      if (!heading.id) heading.id = `ryb-section-${count}`;
      toc.push({ label, level, page: count });
    }
    sections.push(section);
    fragment.appendChild(section);
    current = section;
    return section;
  };

  for (const node of nodes) {
    const isHeading =
      node.nodeType === Node.ELEMENT_NODE && /^H[1-6]$/.test(node.tagName);
    if (isHeading) {
      const section = startSection(node);
      section.appendChild(node);
      continue;
    }
    if (!current) startSection(null);
    current.appendChild(node);
  }

  if (!sections.length) startSection(null);
  root.replaceChildren(fragment);
  return { sections, toc };
}

function buildSearchRanges(sections, query) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return [];
  const results = [];
  const allRanges = [];

  for (const section of sections) {
    const nodes = textNodesOf(section);
    const full = nodes.map((node) => node.nodeValue).join("");
    const lower = full.toLowerCase();
    let index = lower.indexOf(needle);
    while (index >= 0 && results.length < 80) {
      const range = rangeFromOffsets(nodes, index, index + needle.length);
      if (range) {
        const page = Number(section.dataset.page) || 1;
        const label = section.dataset.label || `Section ${page}`;
        results.push({
          page,
          label,
          snippet: snippetAround(full, index, 150),
          range
        });
        allRanges.push(range);
      }
      index = lower.indexOf(needle, index + Math.max(1, needle.length));
    }
    if (results.length >= 80) break;
  }
  return { results, allRanges };
}

export function openHtmlLike(viewer, options) {
  const { html, title, kind, hooks } = options;
  const root = document.createElement("article");
  root.className = "doc-prose";
  root.setAttribute("tabindex", "-1");
  root.innerHTML = sanitizeHtml(html);
  viewer.replaceChildren(root);

  if (!root.textContent.trim()) {
    const empty = document.createElement("p");
    empty.className = "doc-empty";
    empty.textContent = "This document has no readable text.";
    root.appendChild(empty);
  }

  const { sections, toc } = wrapSections(root, title);
  const pageCount = Math.max(1, sections.length);
  let ranges = new Map();
  let searchRanges = [];
  let destroyed = false;

  const locationFor = () => {
    const viewerRect = viewer.getBoundingClientRect();
    let active = sections[0];
    for (const section of sections) {
      const rect = section.getBoundingClientRect();
      if (rect.top - viewerRect.top <= 120) active = section;
      else break;
    }
    const page = Number(active.dataset.page) || 1;
    const label = active.dataset.label || (toc.length ? title : "Document");
    const scrollable = Math.max(1, viewer.scrollHeight - viewer.clientHeight);
    return {
      page,
      label: pageCount > 1 ? `${label}` : "Document",
      progress: Math.min(1, Math.max(0, viewer.scrollTop / scrollable))
    };
  };

  const emitLocation = throttleFrame(() => hooks.onLocation(locationFor()));

  const onScroll = () => emitLocation();
  viewer.addEventListener("scroll", onScroll, { passive: true });

  const goToPage = (page) => {
    const target = sections.find((section) => Number(section.dataset.page) === Number(page));
    if (target) target.scrollIntoView({ block: "start", behavior: "instant" });
  };

  const flash = (element) => {
    if (!element) return;
    element.classList.remove("flash");
    void element.offsetWidth;
    element.classList.add("flash");
    setTimeout(() => element.classList.remove("flash"), 1100);
  };

  const clearSearch = () => {
    searchRanges = [];
    if (globalThis.CSS && CSS.highlights) CSS.highlights.delete("ryb-search");
  };

  const api = {
    kind,
    title,
    pageCount,
    toc,
    get location() {
      return locationFor();
    },
    goToPage,
    nextPage() {
      const current = locationFor().page;
      goToPage(Math.min(pageCount, current + 1));
    },
    prevPage() {
      const current = locationFor().page;
      goToPage(Math.max(1, current - 1));
    },
    search(query) {
      clearSearch();
      const built = buildSearchRanges(sections, query);
      searchRanges = built.allRanges;
      if (searchRanges.length && globalThis.CSS && CSS.highlights) {
        CSS.highlights.set("ryb-search", new Highlight(...searchRanges));
      }
      return built.results;
    },
    clearSearch,
    goToSearch(result) {
      if (!result || !result.range) return;
      scrollRangeIntoView(viewer, result.range);
      const section = result.range.startContainer.parentElement
        ? result.range.startContainer.parentElement.closest(".doc-section")
        : result.range.commonAncestorContainer.parentElement &&
          result.range.commonAncestorContainer.parentElement.closest(".doc-section");
      flash(section || sections[0]);
    },
    captureSelection() {
      return captureHtmlSelection(root);
    },
    setHighlights(list) {
      ranges = applyHtmlHighlights(root, list);
    },
    goToHighlight(highlight) {
      const range = ranges.get(highlight.id);
      if (range) {
        scrollRangeIntoView(viewer, range);
        const section =
          range.startContainer.parentElement &&
          range.startContainer.parentElement.closest(".doc-section");
        flash(section || sections[0]);
        return;
      }
      if (highlight.page) goToPage(highlight.page);
    },
    getText() {
      return (root.innerText || "").slice(0, 2000000);
    },
    getReadableText() {
      const active = locationFor().page;
      const section = sections.find((item) => Number(item.dataset.page) === active) || sections[0];
      const text = section ? section.innerText || "" : root.innerText || "";
      return text.slice(0, 30000);
    },
    destroy() {
      destroyed = true;
      viewer.removeEventListener("scroll", onScroll);
      clearSearch();
      applyHtmlHighlights(root, []);
      viewer.replaceChildren();
    }
  };

  requestAnimationFrame(() => {
    if (destroyed) return;
    hooks.onLocation(locationFor());
    if (hooks.onToc) hooks.onToc(toc);
  });

  return api;
}
