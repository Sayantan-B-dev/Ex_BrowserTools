import { openHtmlLike } from "./htmlview.js";
import { renderMarkdown } from "../markdown.js";
import { escapeHtml, extOf, formatBytes } from "../util.js";

function documentHtml(file, kind, text) {
  if (kind === "markdown") return renderMarkdown(text);
  if (kind === "html") {
    const parsed = new DOMParser().parseFromString(text, "text/html");
    const title = parsed.title;
    const body = parsed.body ? parsed.body.innerHTML : escapeHtml(text);
    return `<div class="html-note">Reading a local HTML file. External styles and scripts are blocked.</div>${body}<p class="html-source">${escapeHtml(title || file.name)}</p>`;
  }
  if (kind === "data") {
    let value = text;
    if (extOf(file.name) === "json") {
      try {
        value = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        value = text;
      }
    }
    return `<pre class="doc-plain">${escapeHtml(value)}</pre>`;
  }
  return `<pre class="doc-plain">${escapeHtml(text)}</pre>`;
}

async function openImage(file, viewer, hooks, title) {
  const url = URL.createObjectURL(file);
  const wrap = document.createElement("figure");
  wrap.className = "image-doc";
  wrap.dataset.page = "1";
  wrap.dataset.label = title;
  const image = document.createElement("img");
  image.src = url;
  image.alt = title;
  const caption = document.createElement("figcaption");
  caption.textContent = `${title} · ${formatBytes(file.size)}`;
  wrap.append(image, caption);
  viewer.replaceChildren(wrap);

  const report = () =>
    hooks.onLocation({
      page: 1,
      label: "Image",
      progress: 1
    });

  requestAnimationFrame(report);

  return {
    kind: "image",
    title,
    pageCount: 1,
    toc: [],
    get location() {
      return { page: 1, label: "Image", progress: 1 };
    },
    goToPage() {},
    nextPage() {},
    prevPage() {},
    search() {
      return [];
    },
    clearSearch() {},
    goToSearch() {},
    captureSelection() {
      return null;
    },
    setHighlights() {},
    goToHighlight() {},
    getText() {
      return "";
    },
    getReadableText() {
      return "";
    },
    destroy() {
      URL.revokeObjectURL(url);
      viewer.replaceChildren();
    }
  };
}

export async function openText(file, kind, viewer, hooks) {
  const title = file.name;
  if (kind === "image") return openImage(file, viewer, hooks, title);
  const text = await file.text();
  const html = documentHtml(file, kind, text);
  return openHtmlLike(viewer, {
    html,
    title,
    kind,
    hooks
  });
}
