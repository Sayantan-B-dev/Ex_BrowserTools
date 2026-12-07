import {
  applyHtmlHighlights,
  captureHtmlSelection,
  rangeFromOffsets,
  scrollRangeIntoView,
  textNodesOf
} from "../highlights.js";
import { snippetAround, throttleFrame } from "../util.js";

const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);
const NOTES_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide";
const IMAGE_TYPE_PREFIX = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";

function normalizePath(baseDir, target) {
  const parts = `${baseDir}/${target}`.split("/");
  const output = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") output.pop();
    else output.push(part);
  }
  return output.join("/");
}

function dirOf(path) {
  const index = path.lastIndexOf("/");
  return index >= 0 ? path.slice(0, index) : "";
}

function parseXml(bytes, label) {
  if (!bytes) return null;
  const text = new TextDecoder("utf-8").decode(bytes);
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error(`Could not read ${label}.`);
  }
  return doc;
}

function elementsByLocalName(root, name) {
  return Array.from(root.getElementsByTagName("*")).filter((node) => node.localName === name);
}

function paragraphsIn(root) {
  return elementsByLocalName(root, "p")
    .map((paragraph) =>
      elementsByLocalName(paragraph, "t")
        .map((node) => node.textContent || "")
        .join("")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean);
}

function relsFor(files, relsPath, sourcePath) {
  const bytes = files[relsPath];
  if (!bytes) return new Map();
  const doc = parseXml(bytes, relsPath);
  if (!doc) return new Map();
  const map = new Map();
  for (const rel of elementsByLocalName(doc, "Relationship")) {
    const id = rel.getAttribute("Id");
    const target = rel.getAttribute("Target");
    if (!id || !target) continue;
    map.set(id, {
      type: rel.getAttribute("Type") || "",
      path: normalizePath(dirOf(sourcePath), target)
    });
  }
  return map;
}

function relationshipId(element) {
  for (const attribute of Array.from(element.attributes || [])) {
    if (attribute.localName === "id" || attribute.name === "r:id") return attribute.value;
  }
  return "";
}

function mimeFor(path) {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const map = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    bmp: "image/bmp",
    svg: "image/svg+xml"
  };
  return map[ext] || "application/octet-stream";
}

export async function openPptx(file, viewer, hooks) {
  if (!globalThis.fflate || typeof globalThis.fflate.unzipSync !== "function") {
    throw new Error("The slide engine did not load. Reload the extension and try again.");
  }
  const arrayBuffer = await file.arrayBuffer();
  let files;
  try {
    files = globalThis.fflate.unzipSync(new Uint8Array(arrayBuffer));
  } catch {
    throw new Error("This PowerPoint file could not be unpacked. If it is an old .ppt file, save it as .pptx first.");
  }

  const presentationPath = "ppt/presentation.xml";
  const presentationDoc = parseXml(files[presentationPath], "the slide list");
  if (!presentationDoc) {
    throw new Error("This file does not look like a PowerPoint presentation.");
  }
  const presentationRels = relsFor(
    files,
    "ppt/_rels/presentation.xml.rels",
    presentationPath
  );
  const slideIds = elementsByLocalName(presentationDoc, "sldId");
  const slidePaths = slideIds
    .map((element) => {
      const relId = relationshipId(element);
      const rel = presentationRels.get(relId);
      return rel ? rel.path : "";
    })
    .filter(Boolean);

  if (!slidePaths.length) {
    const fallback = Object.keys(files)
      .filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path))
      .sort((a, b) => {
        const an = Number(a.match(/(\d+)\.xml$/)[1]);
        const bn = Number(b.match(/(\d+)\.xml$/)[1]);
        return an - bn;
      });
    slidePaths.push(...fallback);
  }
  if (!slidePaths.length) throw new Error("No slides were found in this presentation.");

  const slides = [];
  const objectUrls = [];
  for (let index = 0; index < slidePaths.length; index += 1) {
    const slidePath = slidePaths[index];
    const slideDoc = parseXml(files[slidePath], `slide ${index + 1}`);
    if (!slideDoc) continue;
    const body = elementsByLocalName(slideDoc, "cSld")[0] || slideDoc;
    const lines = paragraphsIn(body);
    const title = lines[0] || `Slide ${index + 1}`;
    const bodyLines = lines.length > 1 ? lines.slice(1) : [];

    const rels = relsFor(
      files,
      `${dirOf(slidePath)}/_rels/${slidePath.slice(slidePath.lastIndexOf("/") + 1)}.rels`,
      slidePath
    );
    let notes = [];
    const images = [];
    for (const rel of rels.values()) {
      if (rel.type === NOTES_TYPE) {
        const notesDoc = parseXml(files[rel.path], `notes for slide ${index + 1}`);
        if (notesDoc) notes = paragraphsIn(notesDoc);
      } else if (rel.type.startsWith(IMAGE_TYPE_PREFIX)) {
        const ext = rel.path.slice(rel.path.lastIndexOf(".") + 1).toLowerCase();
        if (!IMAGE_EXT.has(ext)) continue;
        const bytes = files[rel.path];
        if (!bytes) continue;
        const url = URL.createObjectURL(new Blob([bytes], { type: mimeFor(rel.path) }));
        objectUrls.push(url);
        images.push({ url, alt: rel.path.slice(rel.path.lastIndexOf("/") + 1) });
      }
    }

    slides.push({
      page: index + 1,
      title,
      lines,
      bodyLines,
      notes,
      images
    });
  }

  if (!slides.length) throw new Error("No readable slides were found in this presentation.");

  const root = document.createElement("div");
  root.className = "pptx-doc";
  const toc = [];
  let ranges = new Map();
  let searchRanges = [];

  for (const slide of slides) {
    const card = document.createElement("section");
    card.className = "slide-card";
    card.dataset.page = String(slide.page);
    card.dataset.label = slide.title;

    const head = document.createElement("div");
    head.className = "slide-head";
    const number = document.createElement("span");
    number.className = "slide-number";
    number.textContent = String(slide.page).padStart(2, "0");
    const title = document.createElement("h2");
    title.textContent = slide.title;
    head.append(number, title);
    card.appendChild(head);

    if (slide.bodyLines.length) {
      const body = document.createElement("div");
      body.className = "slide-body";
      for (const line of slide.bodyLines) {
        const paragraph = document.createElement("p");
        paragraph.textContent = line;
        body.appendChild(paragraph);
      }
      card.appendChild(body);
    } else if (slide.lines.length <= 1) {
      const empty = document.createElement("p");
      empty.className = "slide-empty";
      empty.textContent = "This slide contains no text.";
      card.appendChild(empty);
    }

    if (slide.images.length) {
      const media = document.createElement("div");
      media.className = "slide-media";
      for (const image of slide.images) {
        const img = document.createElement("img");
        img.src = image.url;
        img.alt = image.alt;
        img.loading = "lazy";
        media.appendChild(img);
      }
      card.appendChild(media);
    }

    if (slide.notes.length) {
      const details = document.createElement("details");
      details.className = "slide-notes";
      const summary = document.createElement("summary");
      summary.textContent = "Speaker notes";
      const content = document.createElement("div");
      for (const line of slide.notes) {
        const paragraph = document.createElement("p");
        paragraph.textContent = line;
        content.appendChild(paragraph);
      }
      details.append(summary, content);
      card.appendChild(details);
    }

    root.appendChild(card);
    toc.push({ label: slide.title, level: 1, page: slide.page });
  }

  viewer.replaceChildren(root);
  const cards = Array.from(root.querySelectorAll(".slide-card"));
  let destroyed = false;

  const locationFor = () => {
    const viewerRect = viewer.getBoundingClientRect();
    let active = cards[0];
    for (const card of cards) {
      if (card.getBoundingClientRect().top - viewerRect.top <= 100) active = card;
      else break;
    }
    const page = active ? Number(active.dataset.page) || 1 : 1;
    return {
      page,
      label: active ? active.dataset.label || `Slide ${page}` : titleFallback(slides),
      progress: Math.min(1, Math.max(0, viewer.scrollTop / Math.max(1, viewer.scrollHeight - viewer.clientHeight)))
    };
  };

  const emitLocation = throttleFrame(() => hooks.onLocation(locationFor()));
  const onScroll = () => emitLocation();
  viewer.addEventListener("scroll", onScroll, { passive: true });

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

  const goToPage = (page) => {
    const target = cards.find((card) => Number(card.dataset.page) === Number(page));
    if (target) target.scrollIntoView({ block: "start", behavior: "instant" });
  };

  const api = {
    kind: "pptx",
    title: file.name,
    pageCount: slides.length,
    toc,
    get location() {
      return locationFor();
    },
    goToPage,
    nextPage() {
      goToPage(Math.min(slides.length, locationFor().page + 1));
    },
    prevPage() {
      goToPage(Math.max(1, locationFor().page - 1));
    },
    search(query) {
      clearSearch();
      const needle = String(query || "").trim().toLowerCase();
      if (!needle) return [];
      const results = [];
      for (const card of cards) {
        const nodes = textNodesOf(card);
        const full = nodes.map((node) => node.nodeValue).join("");
        const lower = full.toLowerCase();
        let index = lower.indexOf(needle);
        while (index >= 0 && results.length < 80) {
          const range = rangeFromOffsets(nodes, index, index + needle.length);
          if (range) {
            results.push({
              page: Number(card.dataset.page) || 1,
              label: card.dataset.label || "Slide",
              snippet: snippetAround(full, index, 150),
              range
            });
            searchRanges.push(range);
          }
          index = lower.indexOf(needle, index + Math.max(1, needle.length));
        }
      }
      if (searchRanges.length && globalThis.CSS && CSS.highlights) {
        CSS.highlights.set("ryb-search", new Highlight(...searchRanges));
      }
      return results;
    },
    clearSearch,
    goToSearch(result) {
      if (!result || !result.range) return;
      scrollRangeIntoView(viewer, result.range);
      const node = result.range.startContainer;
      const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      flash(element && element.closest(".slide-card"));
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
        const node = range.startContainer;
        const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
        flash(element && element.closest(".slide-card"));
        return;
      }
      if (highlight.page) goToPage(highlight.page);
    },
    getText() {
      return slides
        .map((slide) => `Slide ${slide.page}: ${slide.lines.join(". ")}${slide.notes.length ? ` Notes: ${slide.notes.join(". ")}` : ""}`)
        .join("\n")
        .slice(0, 2000000);
    },
    getReadableText() {
      const slide = slides.find((item) => item.page === locationFor().page) || slides[0];
      if (!slide) return "";
      return `${slide.title}. ${slide.bodyLines.join(". ")}`.slice(0, 30000);
    },
    destroy() {
      destroyed = true;
      viewer.removeEventListener("scroll", onScroll);
      clearSearch();
      applyHtmlHighlights(root, []);
      for (const url of objectUrls) URL.revokeObjectURL(url);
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

function titleFallback(slides) {
  return slides[0] ? slides[0].title : "Slides";
}
