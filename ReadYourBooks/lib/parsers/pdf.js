import {
  capturePdfSelection,
  renderPdfHighlightOverlays
} from "../highlights.js";
import { clamp, snippetAround, throttleFrame } from "../util.js";

let pdfjsPromise = null;

function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import("../../vendor/pdfjs/pdf.min.mjs").then((module) => {
      module.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
        "vendor/pdfjs/pdf.worker.min.mjs"
      );
      return module;
    });
  }
  return pdfjsPromise;
}

function loadingMarkup() {
  return '<div class="doc-loading"><span class="spinner" aria-hidden="true"></span><span>Opening PDF…</span></div>';
}

export async function openPdf(file, viewer, hooks) {
  viewer.innerHTML = loadingMarkup();
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  let pdf;
  try {
    pdf = await pdfjs.getDocument({
      data,
      cMapUrl: chrome.runtime.getURL("vendor/pdfjs/cmaps/"),
      cMapPacked: true,
      standardFontDataUrl: chrome.runtime.getURL("vendor/pdfjs/standard_fonts/"),
      isEvalSupported: false,
      enableXfa: false
    }).promise;
  } catch (error) {
    if (error && String(error.name) === "PasswordException") {
      throw new Error("This PDF is password protected and cannot be opened offline.");
    }
    throw new Error("This PDF could not be opened. The file may be damaged.");
  }

  const pageCount = pdf.numPages;
  const pages = [];
  for (let index = 0; index < pageCount; index += 1) {
    pages.push(await pdf.getPage(index + 1));
  }

  const docEl = document.createElement("div");
  docEl.className = "pdf-doc";
  viewer.replaceChildren(docEl);

  let zoom = 1;
  let scale = 1;
  let destroyed = false;
  let lastWidth = 0;
  let highlightList = [];
  const pageViews = [];
  const textCache = new Map();

  const computeScale = () => {
    const available = Math.max(220, viewer.clientWidth - 24);
    const base = pages[0].getViewport({ scale: 1 });
    return (available / base.width) * zoom;
  };

  scale = computeScale();

  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index];
    const baseViewport = page.getViewport({ scale: 1 });
    const pageEl = document.createElement("div");
    pageEl.className = "pdf-page";
    pageEl.dataset.page = String(index + 1);
    pageEl.style.width = `${Math.floor(baseViewport.width * scale)}px`;
    pageEl.style.height = `${Math.floor(baseViewport.height * scale)}px`;
    pageEl.style.setProperty("--scale-factor", String(scale));

    const canvas = document.createElement("canvas");
    canvas.className = "pdf-canvas";
    const textLayer = document.createElement("div");
    textLayer.className = "textLayer";
    const highlightLayer = document.createElement("div");
    highlightLayer.className = "pdf-hl-layer";
    pageEl.append(canvas, textLayer, highlightLayer);
    docEl.appendChild(pageEl);

    pageViews.push({
      pageNumber: index + 1,
      page,
      el: pageEl,
      canvas,
      text: textLayer,
      hl: highlightLayer,
      baseWidth: baseViewport.width,
      baseHeight: baseViewport.height,
      rendered: false,
      rendering: false,
      textRendered: false,
      renderTask: null
    });
  }

  const byElement = new Map(pageViews.map((item) => [item.el, item]));

  const highlightsForPage = (pageNumber) =>
    highlightList.filter((item) => Number(item.page) === pageNumber);

  const paintHighlights = (pageView) => {
    renderPdfHighlightOverlays(pageView.hl, highlightsForPage(pageView.pageNumber));
  };

  const renderPage = async (pageView) => {
    if (destroyed || !pageView || pageView.rendered || pageView.rendering) return;
    pageView.rendering = true;
    try {
      const viewport = pageView.page.getViewport({ scale });
      const deviceScale = Math.min(2.5, window.devicePixelRatio || 1);
      pageView.canvas.width = Math.max(1, Math.floor(viewport.width * deviceScale));
      pageView.canvas.height = Math.max(1, Math.floor(viewport.height * deviceScale));
      pageView.canvas.style.width = "100%";
      pageView.canvas.style.height = "100%";
      const context = pageView.canvas.getContext("2d", { alpha: false });
      pageView.renderTask = pageView.page.render({
        canvasContext: context,
        viewport,
        transform: deviceScale === 1 ? null : [deviceScale, 0, 0, deviceScale, 0, 0]
      });
      await pageView.renderTask.promise;
      if (destroyed) return;
      pageView.rendered = true;

      if (!pageView.textRendered) {
        pageView.text.replaceChildren();
        const textContent = await pageView.page.getTextContent();
        if (destroyed) return;
        const layer = new pdfjs.TextLayer({
          textContentSource: textContent,
          container: pageView.text,
          viewport
        });
        await layer.render();
        pageView.textRendered = true;
      }
      paintHighlights(pageView);
    } catch (error) {
      if (error && error.name !== "RenderingCancelledException") {
        console.warn("ReadYourBooks: page render failed", error);
      }
    } finally {
      pageView.rendering = false;
    }
  };

  const viewportRect = () => viewer.getBoundingClientRect();

  const renderVisible = () => {
    if (destroyed) return;
    const viewerRect = viewportRect();
    for (const pageView of pageViews) {
      const rect = pageView.el.getBoundingClientRect();
      if (rect.bottom > viewerRect.top - 800 && rect.top < viewerRect.bottom + 800) {
        renderPage(pageView);
      }
    }
  };

  const currentPage = () => {
    const viewerRect = viewportRect();
    for (const pageView of pageViews) {
      const rect = pageView.el.getBoundingClientRect();
      if (rect.bottom > viewerRect.top + 90) return pageView.pageNumber;
    }
    return pageViews.length;
  };

  const locationFor = () => {
    const page = currentPage();
    const pageView = pageViews[page - 1];
    const viewerRect = viewportRect();
    const rect = pageView.el.getBoundingClientRect();
    const fraction = clamp((viewerRect.top - rect.top) / Math.max(1, rect.height), 0, 1);
    return {
      page,
      label: `Page ${page} of ${pageCount}`,
      progress: clamp(((page - 1) + fraction) / pageCount, 0, 1)
    };
  };

  const emitLocation = throttleFrame(() => {
    if (!destroyed) hooks.onLocation(locationFor());
  });

  const onScroll = () => {
    emitLocation();
    renderVisible();
  };
  viewer.addEventListener("scroll", onScroll, { passive: true });

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const pageView = byElement.get(entry.target);
          if (pageView) renderPage(pageView);
        }
      }
    },
    { root: viewer, rootMargin: "900px 0px" }
  );
  for (const pageView of pageViews) observer.observe(pageView.el);

  const goToPage = (page) => {
    const target = pageViews[clamp(Number(page) || 1, 1, pageCount) - 1];
    if (!target) return;
    viewer.scrollTop = Math.max(0, target.el.offsetTop - 10);
    emitLocation();
    renderVisible();
  };

  const applyZoom = (mode = "ratio") => {
    if (destroyed) return;
    const page = currentPage();
    const ratio =
      viewer.scrollHeight > viewer.clientHeight
        ? viewer.scrollTop / (viewer.scrollHeight - viewer.clientHeight)
        : 0;
    scale = computeScale();
    for (const pageView of pageViews) {
      if (pageView.renderTask) {
        try {
          pageView.renderTask.cancel();
        } catch {
          void 0;
        }
        pageView.renderTask = null;
      }
      const viewport = pageView.page.getViewport({ scale });
      pageView.el.style.width = `${Math.floor(viewport.width)}px`;
      pageView.el.style.height = `${Math.floor(viewport.height)}px`;
      pageView.el.style.setProperty("--scale-factor", String(scale));
      pageView.canvas.width = 1;
      pageView.canvas.height = 1;
      pageView.canvas.style.width = "100%";
      pageView.canvas.style.height = "100%";
      pageView.text.replaceChildren();
      pageView.hl.replaceChildren();
      pageView.rendered = false;
      pageView.textRendered = false;
      pageView.rendering = false;
    }
    if (mode === "page") goToPage(page);
    else {
      viewer.scrollTop = ratio * Math.max(0, viewer.scrollHeight - viewer.clientHeight);
    }
    renderVisible();
    emitLocation();
  };

  const resizeObserver = new ResizeObserver(() => {
    if (destroyed) return;
    const width = viewer.clientWidth;
    if (!width) return;
    if (Math.abs(width - lastWidth) > 24) {
      lastWidth = width;
      applyZoom("ratio");
    }
  });
  resizeObserver.observe(viewer);
  lastWidth = viewer.clientWidth;

  const pageText = async (pageNumber) => {
    if (textCache.has(pageNumber)) return textCache.get(pageNumber);
    const page = pages[pageNumber - 1];
    if (!page) return "";
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => (typeof item.str === "string" ? item.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    textCache.set(pageNumber, text);
    return text;
  };

  const search = async (query) => {
    const needle = String(query || "").trim();
    if (!needle) return [];
    const lower = needle.toLowerCase();
    const results = [];
    for (let pageNumber = 1; pageNumber <= pageCount && results.length < 80; pageNumber += 1) {
      const text = await pageText(pageNumber);
      const index = text.toLowerCase().indexOf(lower);
      if (index >= 0) {
        results.push({
          page: pageNumber,
          label: `Page ${pageNumber}`,
          snippet: snippetAround(text, index, 160)
        });
      }
    }
    return results;
  };

  const clearSearch = () => {};

  const goToSearch = (result) => {
    if (!result) return;
    goToPage(result.page);
    flashPage(result.page);
  };

  const flashPage = (pageNumber) => {
    const pageView = pageViews[pageNumber - 1];
    if (!pageView) return;
    pageView.el.classList.remove("flash");
    void pageView.el.offsetWidth;
    pageView.el.classList.add("flash");
    setTimeout(() => pageView.el.classList.remove("flash"), 1100);
  };

  const buildToc = async () => {
    let outline = null;
    try {
      outline = await pdf.getOutline();
    } catch {
      outline = null;
    }
    if (!outline || !outline.length) return [];
    const output = [];

    const visit = async (items, level) => {
      for (const item of items.slice(0, 300)) {
        if (!item) continue;
        let page = null;
        try {
          let destination = item.dest;
          if (typeof destination === "string") {
            destination = await pdf.getDestination(destination);
          }
          if (Array.isArray(destination) && destination[0]) {
            page = (await pdf.getPageIndex(destination[0])) + 1;
          }
        } catch {
          page = null;
        }
        if (page) {
          output.push({
            label: String(item.title || `Page ${page}`).trim() || `Page ${page}`,
            level,
            page
          });
        }
        if (item.items && item.items.length && level < 3) {
          await visit(item.items, level + 1);
        }
      }
    };
    await visit(outline, 0);
    return output;
  };

  const getText = async () => {
    let text = "";
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      text += `${await pageText(pageNumber)}\n\n`;
      if (text.length > 2000000) break;
    }
    return text.slice(0, 2000000);
  };

  const api = {
    kind: "pdf",
    title: file.name,
    pageCount,
    toc: [],
    get zoom() {
      return zoom;
    },
    get location() {
      return locationFor();
    },
    goToPage,
    nextPage() {
      goToPage(currentPage() + 1);
    },
    prevPage() {
      goToPage(currentPage() - 1);
    },
    setZoom(value) {
      zoom = clamp(Number(value) || 1, 0.5, 4);
      applyZoom("page");
    },
    fitWidth() {
      zoom = 1;
      applyZoom("page");
    },
    search,
    clearSearch,
    goToSearch,
    captureSelection() {
      const selection = window.getSelection();
      if (!selection || !selection.rangeCount) return null;
      const range = selection.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      const pageEl = element && element.closest(".pdf-page");
      if (!pageEl) return null;
      return capturePdfSelection(pageEl);
    },
    setHighlights(list) {
      highlightList = Array.isArray(list) ? list : [];
      for (const pageView of pageViews) {
        if (pageView.rendered) paintHighlights(pageView);
      }
    },
    goToHighlight(highlight) {
      if (!highlight) return;
      goToPage(highlight.page);
      flashPage(highlight.page);
    },
    getText,
    getReadableText() {
      const page = currentPage();
      return pageText(page).then((text) => text.slice(0, 30000));
    },
    destroy() {
      destroyed = true;
      viewer.removeEventListener("scroll", onScroll);
      observer.disconnect();
      resizeObserver.disconnect();
      for (const pageView of pageViews) {
        if (pageView.renderTask) {
          try {
            pageView.renderTask.cancel();
          } catch {
            void 0;
          }
        }
      }
      try {
        pdf.destroy();
      } catch {
        void 0;
      }
      viewer.replaceChildren();
    }
  };

  requestAnimationFrame(async () => {
    if (destroyed) return;
    renderVisible();
    hooks.onLocation(locationFor());
    const toc = await buildToc();
    if (!destroyed) {
      api.toc = toc;
      if (hooks.onToc) hooks.onToc(toc);
    }
  });

  return api;
}
