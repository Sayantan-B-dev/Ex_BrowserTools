/* CollectIt side panel: collect, browse, select and export page assets. */
"use strict";

const $ = (selector) => document.querySelector(selector);

const GROUPS = {
  images: { label: "Images", folder: "images", glyph: "▣" },
  fonts: { label: "Fonts", folder: "fonts", glyph: "Aa" },
  videos: { label: "Video", folder: "videos", glyph: "▶" },
  audio: { label: "Audio", folder: "audio", glyph: "♪" },
  models: { label: "3D assets", folder: "3d", glyph: "◫" },
  links: { label: "Links", folder: "links", glyph: "↗" }
};

const VIEWS = {
  all: { title: "All assets", note: "Everything collected from the page, grouped by kind." },
  design: { title: "Design system", note: "Palette, type and layout cues pulled from the live page." },
  images: {
    title: "Images",
    note: "Grouped by format. Filter a type, or hide the ones you do not need."
  },
  fonts: { title: "Fonts", note: "Web fonts and every family the page declares." },
  videos: { title: "Video", note: "Video files and poster frames." },
  audio: { title: "Audio", note: "Audio files and their sources." },
  models: { title: "3D assets", note: "GLB, GLTF, OBJ, FBX, HDR, USDZ and friends." },
  links: { title: "Links", note: "Every destination on the page, deduped." }
};

const IMAGE_FORMAT_ORDER = ["jpg", "png", "svg", "webp", "gif", "avif", "ico", "other"];
const IMAGE_FORMAT_LABELS = {
  jpg: "JPG",
  png: "PNG",
  svg: "SVG",
  webp: "WebP",
  gif: "GIF",
  avif: "AVIF",
  ico: "ICO",
  other: "Other"
};
const IMAGE_FORMAT_HINTS = {
  jpg: "JPEG photos",
  png: "PNG images",
  svg: "Vector files and inline SVG",
  webp: "WebP images",
  gif: "GIF animations",
  avif: "AVIF images",
  ico: "Favicons and icons",
  other: "Extensionless or uncommon image formats"
};

const state = {
  page: null,
  items: [],
  colors: [],
  families: [],
  cssVars: {},
  stylesheets: [],
  selection: new Set(),
  view: "all",
  query: "",
  imageFormat: "all",
  hiddenFormats: new Set(),
  busy: false,
  lightboxItem: null
};

/* ---------------- small helpers ---------------- */
const escapeHtml = (value) =>
  String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const escAttr = (value) => escapeHtml(value).replace(/'/g, "&#39;");

function slugify(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\.[a-z0-9]{1,6}$/i, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "asset";
}

function extOf(url) {
  try {
    const match = new URL(url).pathname.match(/\.([a-z0-9]{1,6})$/i);
    return match ? match[1].toLowerCase() : "";
  } catch {
    return "";
  }
}

function nameOf(url) {
  let file = "asset";
  let ext = extOf(url);
  try {
    const segment = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
    if (segment) file = segment;
  } catch {
    /* keep fallback */
  }
  if (!ext && file) {
    const match = file.match(/\.([a-z0-9]{1,6})$/i);
    if (match) ext = match[1].toLowerCase();
  }
  return { base: slugify(file), ext };
}

function normalizeImageFormat(ext, markup) {
  if (markup) return "svg";
  const value = String(ext || "").toLowerCase();
  if (value === "jpeg" || value === "jpg") return "jpg";
  if (value === "svg" || value === "svgz" || value === "svg+xml") return "svg";
  if (value === "icon" || value === "x-icon" || value === "vnd.microsoft.icon") return "ico";
  if (["png", "webp", "gif", "avif", "ico"].includes(value)) return value;
  return "other";
}

function formatOfItem(item) {
  if (!item || item.group !== "images") return "";
  if (item.format) return item.format;
  if (item.markup) return "svg";
  const raw = String(item.url || "");
  const data = /^data:image\/([a-z0-9.+-]+)/i.exec(raw);
  if (data) return normalizeImageFormat(data[1], item.markup);
  return normalizeImageFormat(item.ext || extOf(raw), item.markup);
}

function imageFormatCounts() {
  const counts = { all: 0 };
  state.items.forEach((item) => {
    if (item.group !== "images") return;
    const format = formatOfItem(item);
    counts.all += 1;
    counts[format] = (counts[format] || 0) + 1;
  });
  return counts;
}

function isImageHidden(item) {
  return item.group === "images" && state.hiddenFormats.has(formatOfItem(item));
}

const EXT_BY_TYPE = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/x-icon": "ico",
  "font/woff": "woff",
  "font/woff2": "woff2",
  "font/ttf": "ttf",
  "font/otf": "otf",
  "application/font-woff": "woff",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/mp4": "m4a",
  "model/gltf-binary": "glb",
  "model/gltf+json": "gltf"
};

const IMAGE_EXT = /^(png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?)$/i;
const FONT_EXT = /^(woff2?|ttf|otf|eot)$/i;
const VIDEO_EXT = /^(mp4|webm|mov|m4v|ogv|avi|mkv)$/i;
const AUDIO_EXT = /^(mp3|wav|ogg|m4a|aac|flac|opus)$/i;
const MODEL_EXT = /^(glb|gltf|obj|fbx|stl|usdz|hdr|exr|ply|dae|ktx2|bin)$/i;

function bytesLabel(bytes) {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function rgbToHex(value) {
  const match = /^rgba?\(([^)]+)\)$/.exec((value || "").trim());
  if (!match) return null;
  const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(parseFloat);
  if (parts.length < 3 || parts.some(Number.isNaN)) return null;
  const alpha = parts.length > 3 ? parts[3] : 1;
  if (alpha < 0.15) return null;
  return (
    "#" +
    parts
      .slice(0, 3)
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0"))
      .join("")
  );
}

function normalizeHex(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(raw)) {
    return "#" + raw.slice(1).split("").map((c) => c + c).join("");
  }
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-f]{8}$/.test(raw)) return raw.slice(0, 7);
  return null;
}

function luminance(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    node.hidden = true;
  }, 3800);
}

function setStatus(text) {
  $("#status").textContent = text;
}

function setBusy(isBusy, label) {
  state.busy = isBusy;
  $("#collectBtn").disabled = isBusy;
  $("#heroCollect").disabled = isBusy;
  $("#collectLabel").textContent = isBusy ? label || "Working…" : state.page ? "Recollect" : "Collect page";
}

/* ---------------- collection ---------------- */
async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs && tabs[0];
}

async function collect() {
  if (state.busy) return;
  setBusy(true, "Reading…");
  setStatus("reading page");
  try {
    const tab = await getActiveTab();
    if (!tab || !tab.id) throw new Error("No active tab found.");
    if (/^(chrome|edge|brave|about|chrome-extension):/i.test(tab.url || "")) {
      throw new Error("Browser internal pages cannot be read. Open a normal website first.");
    }

    const injection = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: pageCollector
    });
    const result = injection && injection[0] && injection[0].result;
    if (!result || !result.page) throw new Error("The page did not return any data. Reload it and try again.");

    setStatus("scanning styles");
    const scanned = await scanStylesheets(result.stylesheets || [], result.page.url);
    buildLibrary(result, scanned);
    renderAll();
    $("#hero").hidden = true;
    $("#results").hidden = false;
    setStatus("collected");
    toast(
      `Collected ${state.items.length} assets and ${state.colors.length} colours.`
    );
  } catch (error) {
    setStatus("failed");
    toast(error && error.message ? error.message : "Could not collect this page.");
  } finally {
    setBusy(false);
  }
}

async function fetchText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(url, { signal: controller.signal, credentials: "omit" });
    if (!response.ok) return "";
    const text = await response.text();
    return text.slice(0, 1600000);
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function parseCss(text, baseUrl) {
  const out = { fonts: [], images: [], videos: [], audio: [], models: [], colors: {}, families: new Set() };
  const colorCounts = out.colors;
  const noteColor = (hex) => {
    if (hex) colorCounts[hex] = (colorCounts[hex] || 0) + 1;
  };

  const faceRe = /@font-face\s*\{([^}]+)\}/gi;
  let face;
  while ((face = faceRe.exec(text))) {
    const block = face[1];
    const familyMatch = block.match(/font-family\s*:\s*([^;]+)/i);
    const family = familyMatch ? familyMatch[1].replace(/["']/g, "").trim() : "";
    if (family) out.families.add(family);
    const urlRe = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
    let urlMatch;
    while ((urlMatch = urlRe.exec(block))) {
      const resolved = resolveUrl(urlMatch[2], baseUrl);
      if (resolved) out.fonts.push({ url: resolved, family, note: (family || "web font") + " · @font-face" });
    }
  }

  const urlRe = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  let match;
  while ((match = urlRe.exec(text))) {
    const resolved = resolveUrl(match[2], baseUrl);
    if (!resolved) continue;
    const ext = extOf(resolved);
    if (FONT_EXT.test(ext)) out.fonts.push({ url: resolved, note: "@font-face" });
    else if (VIDEO_EXT.test(ext)) out.videos.push({ url: resolved });
    else if (AUDIO_EXT.test(ext)) out.audio.push({ url: resolved });
    else if (MODEL_EXT.test(ext)) out.models.push({ url: resolved });
    else if (!ext || IMAGE_EXT.test(ext)) out.images.push({ url: resolved });
  }

  const hexRe = /#([0-9a-f]{3}|[0-9a-f]{6})\b/gi;
  let hex;
  while ((hex = hexRe.exec(text))) noteColor(normalizeHex("#" + hex[1]));

  const rgbRe = /rgba?\([^)]+\)/gi;
  let rgb;
  while ((rgb = rgbRe.exec(text))) noteColor(rgbToHex(rgb[0]));

  return out;
}

function resolveUrl(value, baseUrl) {
  const raw = String(value || "").trim();
  if (!raw || raw.startsWith("data:") || raw.startsWith("blob:")) return null;
  try {
    return new URL(raw, baseUrl).href;
  } catch {
    return null;
  }
}

async function scanStylesheets(hrefs, pageUrl) {
  const merged = {
    fonts: [],
    images: [],
    videos: [],
    audio: [],
    models: [],
    colors: {},
    families: new Set()
  };
  const unique = Array.from(new Set(hrefs)).slice(0, 14);
  for (const href of unique) {
    const text = await fetchText(href);
    if (!text) continue;
    const parsed = parseCss(text, href);
    merged.fonts.push(...parsed.fonts);
    merged.images.push(...parsed.images);
    merged.videos.push(...parsed.videos);
    merged.audio.push(...parsed.audio);
    merged.models.push(...parsed.models);
    Object.keys(parsed.colors).forEach((key) => {
      merged.colors[key] = (merged.colors[key] || 0) + parsed.colors[key];
    });
    parsed.families.forEach((family) => merged.families.add(family));
  }

  // Relative favicon/stylesheet values are resolved against the page, not the CSS.
  const extraImages = [];
  const favicon = resolveUrl("/favicon.ico", pageUrl);
  if (favicon) extraImages.push({ url: favicon, source: "favicon" });
  merged.images.push(...extraImages);
  return merged;
}

function buildLibrary(result, scanned) {
  const pageUrl = result.page.url;
  const assets = result.assets || {};
  const items = [];
  const seen = new Set();
  const familySet = new Set(scanned.families);

  const add = (group, url, extra) => {
    if (!url || seen.has(group + "|" + url)) return;
    seen.add(group + "|" + url);
    const naming = nameOf(url);
    const ext = extra && extra.ext ? extra.ext : naming.ext || (group === "models" ? "glb" : "");
    const format = group === "images" ? normalizeImageFormat(ext, extra && extra.markup) : "";
    items.push({
      id: group + ":" + url,
      group,
      url,
      name: (extra && extra.name) || naming.base,
      ext,
      format,
      note: (extra && extra.note) || "",
      width: (extra && extra.width) || 0,
      height: (extra && extra.height) || 0,
      poster: (extra && extra.poster) || "",
      text: (extra && extra.text) || "",
      internal: !!(extra && extra.internal),
      markup: (extra && extra.markup) || "",
      bytes: 0,
      fetchState: "pending"
    });
  };

  (assets.images || []).forEach((item) =>
    add("images", item.url, { note: item.source === "css" ? "CSS background" : "page image", width: item.width, height: item.height })
  );
  (assets.svgs || []).forEach((svg) => {
    const markup = svg.markup || "";
    const ext = "svg";
    add("images", "inline-svg:" + svg.index, {
      ext,
      name: "inline-svg-" + (svg.index + 1),
      note: "inline SVG",
      markup,
      width: 0,
      height: 0
    });
  });
  (assets.fonts || []).forEach((font) => {
    if (font.alt) familySet.add(font.alt);
    if (font.url) add("fonts", font.url, { note: font.alt || "web font" });
  });
  (assets.videos || []).forEach((video) =>
    add("videos", video.url, { note: "video", width: video.width, height: video.height, poster: video.poster })
  );
  (assets.audio || []).forEach((audio) => add("audio", audio.url, { note: "audio" }));
  (assets.models || []).forEach((model) => add("models", model.url, { note: "3D asset" }));
  (assets.links || []).forEach((link) =>
    add("links", link.url, { note: link.text, text: link.text, internal: link.internal })
  );
  (scanned.fonts || []).forEach((font) => add("fonts", font.url, { note: font.note }));
  (scanned.images || []).forEach((image) => add("images", image.url, { note: "stylesheet asset" }));
  (scanned.videos || []).forEach((video) => add("videos", video.url, { note: "stylesheet asset" }));
  (scanned.audio || []).forEach((audio) => add("audio", audio.url, { note: "stylesheet asset" }));
  (scanned.models || []).forEach((model) => add("models", model.url, { note: "stylesheet asset" }));

  // Colours: computed census + stylesheet census, merged by hex.
  const colorMap = {};
  (result.colors || []).forEach((entry) => {
    const hex = normalizeHex(entry.hex);
    if (hex) colorMap[hex] = (colorMap[hex] || 0) + entry.count;
  });
  Object.keys(scanned.colors || {}).forEach((hex) => {
    const clean = normalizeHex(hex);
    if (clean) colorMap[clean] = (colorMap[clean] || 0) + scanned.colors[hex];
  });

  state.page = Object.assign({}, result.page, { favicon: resolveUrl(result.page.favicon, pageUrl) || "" });
  state.items = items;
  state.families = Array.from(familySet).filter(Boolean).slice(0, 24);
  state.cssVars = result.cssVars || {};
  state.colors = Object.entries(colorMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 48)
    .map(([hex, count]) => ({ hex, count }));
  state.selection = new Set();
  state.view = "all";
  state.query = "";
  state.imageFormat = "all";
  state.hiddenFormats = new Set();
  $("#search").value = "";
  document.querySelectorAll(".rail-item").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === "all");
  });

  const chip = $("#pageChip");
  chip.classList.add("live");
  $("#chipTitle").textContent = state.page.title || state.page.host || "Untitled page";
  $("#chipHost").textContent = state.page.host || "";
  chip.title = pageUrl;
  $("#heroHint").textContent = "Collected. Recollect after the page changes.";
  $("#statusLeft").textContent = pageUrl;
  $("#statusRight").textContent = "nothing uploaded";
}

/* ---------------- rendering ---------------- */
function visibleItems() {
  const query = state.query.trim().toLowerCase();
  return state.items.filter((item) => {
    if (state.view !== "all" && item.group !== state.view) return false;
    if (isImageHidden(item)) return false;
    if (state.view === "images" && state.imageFormat !== "all" && formatOfItem(item) !== state.imageFormat) {
      return false;
    }
    if (!query) return true;
    const format = item.group === "images" ? formatOfItem(item) : "";
    return (
      item.name.toLowerCase().includes(query) ||
      item.url.toLowerCase().includes(query) ||
      item.group.includes(query) ||
      (item.note || "").toLowerCase().includes(query) ||
      (format && (format.includes(query) || IMAGE_FORMAT_LABELS[format].toLowerCase().includes(query)))
    );
  });
}

function renderAll() {
  renderFormatBar();
  renderCounts();
  renderStats();
  renderHead();
  renderGallery();
  renderSelectionState();
}

function renderCounts() {
  const counts = { all: 0, design: state.colors.length };
  state.items.forEach((item) => {
    if (isImageHidden(item)) return;
    counts.all += 1;
    counts[item.group] = (counts[item.group] || 0) + 1;
  });
  document.querySelectorAll("[data-count]").forEach((node) => {
    node.textContent = counts[node.dataset.count] || 0;
  });
}

function renderStats() {
  const images = state.items.filter((item) => item.group === "images" && !isImageHidden(item));
  const formats = new Set(images.map(formatOfItem));
  const fonts = state.items.filter((item) => item.group === "fonts").length;
  const media =
    state.items.filter((item) => item.group === "videos").length +
    state.items.filter((item) => item.group === "audio").length;
  const entries = [
    [
      "Images",
      images.length,
      formats.size ? `${formats.size} format${formats.size === 1 ? "" : "s"}` : "none found"
    ],
    ["Fonts", fonts, state.families.length + " families"],
    ["Colours", state.colors.length, "top palette"],
    ["Media", media, "video + audio"],
    ["3D", state.items.filter((item) => item.group === "models").length, "models · hdri"],
    ["Links", state.items.filter((item) => item.group === "links").length, "deduped hrefs"]
  ];
  $("#stats").innerHTML = entries
    .map(
      ([label, value, note]) =>
        `<div class="stat"><span>${label}</span><strong>${value}</strong><small>${escapeHtml(note)}</small></div>`
    )
    .join("");
}

function renderHead() {
  const meta = VIEWS[state.view] || VIEWS.all;
  const items = visibleItems();
  const count = state.view === "design" ? state.colors.length : items.length;
  $("#viewHead").innerHTML = `<h2>${escapeHtml(meta.title)}<span>${count} ${
    count === 1 ? "item" : "items"
  }</span></h2><p>${escapeHtml(meta.note)}</p>`;
}

function renderFormatBar() {
  const bar = $("#formatBar");
  if (!bar) return;
  if (!state.page || state.view !== "images") {
    bar.hidden = true;
    bar.innerHTML = "";
    return;
  }
  const counts = imageFormatCounts();
  if (!counts.all) {
    bar.hidden = true;
    bar.innerHTML = "";
    return;
  }

  bar.hidden = false;
  const visibleCount = state.items.filter((item) => item.group === "images" && !isImageHidden(item)).length;
  const chips = [
    `<div class="format-chip${state.imageFormat === "all" ? " is-active" : ""}">
      <button type="button" class="format-filter" data-format-filter="all">All formats <em>${visibleCount}</em></button>
    </div>`
  ];

  IMAGE_FORMAT_ORDER.forEach((format) => {
    const count = counts[format] || 0;
    if (!count) return;
    const hidden = state.hiddenFormats.has(format);
    const label = IMAGE_FORMAT_LABELS[format];
    chips.push(`<div class="format-chip${state.imageFormat === format ? " is-active" : ""}${
      hidden ? " is-hidden" : ""
    }">
      <button type="button" class="format-filter" data-format-filter="${format}" title="${escAttr(
        IMAGE_FORMAT_HINTS[format] || label
      )}">${label} <em>${count}</em></button>
      <button type="button" class="format-eye" data-format-hide="${format}" aria-pressed="${
        hidden ? "true" : "false"
      }" title="${hidden ? "Show" : "Hide"} ${label}">${hidden ? "↺" : "✕"}</button>
    </div>`);
  });

  if (state.hiddenFormats.size) {
    chips.push(`<button type="button" class="format-reset" data-reset-formats>Show hidden</button>`);
  }

  bar.innerHTML = `<span class="format-label">formats</span><div class="format-chips">${chips.join(
    ""
  )}</div>`;
}

function cardMarkup(item) {
  const selected = state.selection.has(item.id) ? " is-selected" : "";
  const dims = item.width && item.height ? `${item.width}×${item.height}` : item.note || "";
  const format = item.group === "images" ? formatOfItem(item) : "";
  const formatClass = format ? ` format-${format}` : "";
  const badge = item.group === "images" ? IMAGE_FORMAT_LABELS[format] : item.ext || item.group;
  const sub = [item.ext || item.group, dims, item.bytes ? bytesLabel(item.bytes) : ""].filter(Boolean).join(" · ");
  let thumb;
  if (item.group === "images" && item.markup) {
    thumb = `<img loading="lazy" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      item.markup
    )}" alt="" />`;
  } else if (item.group === "images") {
    thumb = `<img loading="lazy" src="${escAttr(item.url)}" alt="" data-fallback="▣" />`;
  } else if (item.group === "fonts") {
    thumb = `<span class="glyph" style="font-family:'${escAttr((item.note || "").split(" · ")[0])}',serif">Aa</span>`;
  } else if (item.group === "videos") {
    thumb = `<span class="glyph">▶</span>`;
  } else if (item.group === "audio") {
    thumb = `<span class="glyph">♪</span>`;
  } else if (item.group === "models") {
    thumb = `<span class="glyph">◫</span>`;
  } else {
    thumb = `<span class="glyph">↗</span>`;
  }
  const openButton =
    item.group === "images"
      ? '<button class="icon-btn" data-act="open" title="Open image in a new tab">↗</button>'
      : "";
  return `<article class="card${selected}${formatClass}" data-id="${escAttr(item.id)}" tabindex="0" role="button" aria-pressed="${
    selected ? "true" : "false"
  }">
    <div class="thumb">${thumb}<span class="ext">${escapeHtml(badge)}</span></div>
    <span class="tick" aria-hidden="true">✓</span>
    <div class="card-actions">
      ${openButton}
      <button class="icon-btn" data-act="view" title="Preview">◎</button>
      <button class="icon-btn" data-act="download" title="Download file">↓</button>
    </div>
    <div class="card-meta">
      <span class="card-name" title="${escAttr(item.url)}">${escapeHtml(item.name)}</span>
      <span class="card-sub">${escapeHtml(sub)}</span>
    </div>
  </article>`;
}

function linksMarkup(items) {
  return `<div class="link-list">${items
    .map(
      (item) => `<div class="link-row${state.selection.has(item.id) ? " is-selected" : ""}" data-id="${escAttr(
        item.id
      )}" tabindex="0" role="button" aria-pressed="${state.selection.has(item.id) ? "true" : "false"}">
        <div class="link-text">
          <strong>${escapeHtml(item.text || item.name)}</strong>
          <code>${escapeHtml(item.url)}</code>
        </div>
        <span class="badge ${item.internal ? "internal" : ""}">${item.internal ? "internal" : "external"}</span>
        <button class="icon-btn" data-act="open" title="Open link">↗</button>
      </div>`
    )
    .join("")}</div>`;
}

function gridSection(group, items, options) {
  if (!items.length) return "";
  const label = (GROUPS[group] && GROUPS[group].label) || "Assets";
  const showHead = !options || options.head !== false;
  return `${
    showHead
      ? `<div class="section-head"><h3>${escapeHtml(label)}</h3><span class="count">${items.length}</span><span class="rule"></span><button data-select-group="${group}">select all</button></div>`
      : ""
  }<div class="grid">${items.map(cardMarkup).join("")}</div>`;
}

function renderImageFormats(items) {
  const labelFor = (format) => IMAGE_FORMAT_LABELS[format] || "Other";
  if (state.imageFormat !== "all") {
    const format = state.imageFormat;
    return `<div class="section-head"><h3><span class="format-dot format-${format}"></span>${labelFor(
      format
    )}</h3><span class="count">${items.length}</span><span class="rule"></span><button data-select-format="${format}">select all</button></div><div class="grid">${items
      .map(cardMarkup)
      .join("")}</div>`;
  }

  const buckets = new Map();
  items.forEach((item) => {
    const format = formatOfItem(item);
    if (!buckets.has(format)) buckets.set(format, []);
    buckets.get(format).push(item);
  });

  return IMAGE_FORMAT_ORDER.filter((format) => buckets.has(format))
    .map((format) => {
      const entries = buckets.get(format);
      return `<div class="section-head"><h3><span class="format-dot format-${format}"></span>${labelFor(
        format
      )}</h3><span class="count">${entries.length}</span><span class="rule"></span><button data-select-format="${format}">select all</button></div><div class="grid">${entries
        .map(cardMarkup)
        .join("")}</div>`;
    })
    .join("");
}

function renderGallery() {
  const host = $("#gallery");
  if (!state.page) {
    host.innerHTML = "";
    return;
  }
  if (state.view === "design") {
    host.innerHTML = renderDesign();
    return;
  }

  const items = visibleItems();
  if (!items.length) {
    const note = state.query
      ? "Nothing matches that filter."
      : state.view === "images" && (state.hiddenFormats.size || state.imageFormat !== "all")
        ? "No visible images. Clear the format filter or restore hidden formats."
        : "Nothing of this kind was found on the page.";
    host.innerHTML = `<div class="empty-note">${note}</div>`;
    return;
  }

  if (state.view === "links") {
    host.innerHTML = `<div class="section-head"><h3>Destinations</h3><span class="count">${items.length}</span><span class="rule"></span><button data-select-group="links">select all</button></div>${linksMarkup(
      items
    )}`;
    return;
  }

  if (state.view === "images") {
    host.innerHTML = renderImageFormats(items);
    return;
  }

  if (state.view !== "all") {
    host.innerHTML =
      state.view === "fonts"
        ? renderFonts(items, false)
        : gridSection(state.view, items, { head: false });
    return;
  }

  const order = ["images", "fonts", "videos", "audio", "models", "links"];
  host.innerHTML =
    renderPaletteTeaser() +
    order
      .map((group) => {
        const groupItems = items.filter((item) => item.group === group);
        if (!groupItems.length) return "";
        if (group === "links") {
          return `<div class="section-head"><h3>Links</h3><span class="count">${groupItems.length}</span><span class="rule"></span><button data-select-group="links">select all</button></div>${linksMarkup(
            groupItems
          )}`;
        }
        if (group === "images") {
          return `<div class="section-head"><h3>Images</h3><span class="count">${groupItems.length}</span><span class="rule"></span><button data-view-jump="images">group by format</button><button data-select-group="images">select all</button></div><div class="grid">${groupItems
            .map(cardMarkup)
            .join("")}</div>`;
        }
        if (group === "fonts") return renderFonts(groupItems, true);
        return gridSection(group, groupItems);
      })
      .join("");
}

function renderPaletteTeaser() {
  if (!state.colors.length) return "";
  return `<div class="section-head"><h3>Palette</h3><span class="count">${state.colors.length}</span><span class="rule"></span><button data-view-jump="design">open design system</button></div>
  <div class="palette">${state.colors
    .slice(0, 10)
    .map(
      (color) =>
        `<button class="swatch" data-copy="${escAttr(color.hex)}" title="Copy ${escAttr(color.hex)}"><i style="background:${escAttr(
          color.hex
        )}"></i><span>${escapeHtml(color.hex)}</span></button>`
    )
    .join("")}</div>`;
}

function renderFonts(items, withHead) {
  const families = state.families;
  return `${
    withHead !== false
      ? `<div class="section-head"><h3>Fonts</h3><span class="count">${items.length}</span><span class="rule"></span><button data-select-group="fonts">select all</button></div>`
      : ""
  }
    <div class="grid" style="grid-template-columns:1fr">
      ${items
        .map((item) => {
          const family = (item.note || "").split(" · ")[0] || item.name;
          return `<article class="card${state.selection.has(item.id) ? " is-selected" : ""}" data-id="${escAttr(
            item.id
          )}" tabindex="0" role="button" aria-pressed="false">
            <div class="font-card">
              <div class="font-specimen" style="font-family:'${escAttr(family)}',serif">Aa</div>
              <div class="font-info">
                <strong>${escapeHtml(family)}</strong>
                <span>${escapeHtml(item.name)}.${escapeHtml(item.ext || "woff2")}</span>
                <span>${escapeHtml(item.note || "web font")}</span>
              </div>
              <div class="card-actions" style="opacity:1;position:static;transform:none">
                <button class="icon-btn" data-act="download" title="Download font">↓</button>
              </div>
            </div>
            <span class="tick" aria-hidden="true">✓</span>
          </article>`;
        })
        .join("")}
    </div>
    ${
      families.length
        ? `<div class="panel-card" style="margin-top:12px"><h3>Declared families</h3><div class="kv"><span>families</span><strong>${families
            .slice(0, 8)
            .map((family) => escapeHtml(family))
            .join(", ")}</strong></div></div>`
        : ""
    }`;
}

function renderDesign() {
  const page = state.page;
  const total = state.colors.reduce((sum, color) => sum + color.count, 0) || 1;
  const counts = {};
  state.items.forEach((item) => {
    counts[item.group] = (counts[item.group] || 0) + 1;
  });
  const formatCounts = imageFormatCounts();
  const formatRows = IMAGE_FORMAT_ORDER.filter((format) => formatCounts[format])
    .map(
      (format) =>
        `<div class="kv"><span><span class="format-dot format-${format}"></span>${IMAGE_FORMAT_LABELS[format]}</span><strong>${formatCounts[format]}</strong></div>`
    )
    .join("");
  const swatches = state.colors
    .map((color) => {
      const share = Math.round((color.count / total) * 100);
      return `<button class="swatch" data-copy="${escAttr(color.hex)}" title="Copy ${escAttr(color.hex)}">
        <i style="background:${escAttr(color.hex)}"></i>
        <span>${escapeHtml(color.hex)}</span><em>${share}% · ${luminance(color.hex) > 0.55 ? "light" : "deep"}</em>
      </button>`;
    })
    .join("");

  const vars = Object.entries(state.cssVars).slice(0, 14);
  const families = state.families;

  return `<div class="palette" style="margin-bottom:6px">${swatches || '<div class="empty-note">No colours detected.</div>'}</div>
  <div class="design-grid" style="margin-top:16px">
    <div class="panel-card">
      <h3>Page</h3>
      <div class="kv"><span>title</span><strong>${escapeHtml(page.title || "—")}</strong></div>
      <div class="kv"><span>host</span><strong>${escapeHtml(page.host || "—")}</strong></div>
      <div class="kv"><span>language</span><strong>${escapeHtml(page.lang || "—")}</strong></div>
      <div class="kv"><span>viewport</span><strong>${escapeHtml(page.viewport || "—")}</strong></div>
      <div class="kv"><span>theme colour</span><strong>${escapeHtml(page.themeColor || "—")}</strong></div>
    </div>
    <div class="panel-card">
      <h3>Typography</h3>
      ${
        families.length
          ? families
              .map(
                (family) =>
                  `<div class="kv"><span style="font-family:'${escAttr(family)}',serif;font-size:15px;color:var(--ink)">Aa</span><strong>${escapeHtml(
                    family
                  )}</strong></div>`
              )
              .join("")
          : '<div class="empty-note">No font families found.</div>'
      }
    </div>
    <div class="panel-card">
      <h3>Inventory</h3>
      ${Object.keys(GROUPS)
        .map(
          (group) =>
            `<div class="kv"><span>${escapeHtml(GROUPS[group].label)}</span><strong>${
              counts[group] || 0
            }</strong></div>`
        )
        .join("")}
      <div class="kv"><span>colours</span><strong>${state.colors.length}</strong></div>
    </div>
    <div class="panel-card">
      <h3>Image formats</h3>
      ${formatRows || '<div class="empty-note">No images detected.</div>'}
    </div>
    <div class="panel-card">
      <h3>CSS variables</h3>
      ${
        vars.length
          ? vars
              .map(
                ([name, value]) =>
                  `<div class="var-row"><code>${escapeHtml(name)}</code><span>${escapeHtml(value)}</span></div>`
              )
              .join("")
          : '<div class="empty-note">No custom properties exposed on :root.</div>'
      }
    </div>
  </div>
  <div class="section-head"><span class="rule"></span><button id="designDownload">download DESIGN.md</button></div>`;
}

/* ---------------- preview & selection ---------------- */
function findItem(id) {
  return state.items.find((item) => item.id === id);
}

function openItem(item) {
  if (!item) return;
  if (item.url && item.url.startsWith("inline-svg:")) {
    const markup = item.markup || "";
    if (!markup) {
      toast("This inline SVG has no markup to open.");
      return;
    }
    const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(markup);
    window.open(url, "_blank", "noopener");
    return;
  }
  if (!item.url) {
    toast("This asset has no URL to open.");
    return;
  }
  window.open(item.url, "_blank", "noopener");
}

function toggleItem(id) {
  if (!id) return;
  if (state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  const nodes = document.querySelectorAll(`[data-id="${CSS.escape(id)}"]`);
  nodes.forEach((node) => {
    node.classList.toggle("is-selected", state.selection.has(id));
    node.setAttribute("aria-pressed", state.selection.has(id) ? "true" : "false");
  });
  renderSelectionState();
}

function renderSelectionState() {
  $("#selCount").textContent = state.selection.size;
  $("#zipSelected").disabled = state.selection.size === 0;
}

function openLightbox(item) {
  if (!item) return;
  state.lightboxItem = item;
  const preview = $("#lightboxPreview");
  if (item.group === "images" && item.markup) {
    preview.innerHTML = `<img alt="${escAttr(item.name)}" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      item.markup
    )}" />`;
  } else if (item.group === "images") {
    preview.innerHTML = `<img alt="${escAttr(item.name)}" src="${escAttr(item.url)}" />`;
  } else if (item.group === "videos") {
    preview.innerHTML = `<video controls preload="metadata" poster="${escAttr(
      item.poster
    )}" src="${escAttr(item.url)}"></video>`;
  } else if (item.group === "fonts") {
    preview.innerHTML = `<div style="font-family:'${escAttr(
      (item.note || "").split(" · ")[0]
    )}',serif;font-size:78px;color:var(--accent);padding:34px">Aa Bb Cc 123</div>`;
  } else {
    preview.innerHTML = `<span class="glyph">${escapeHtml(GROUPS[item.group].glyph)}</span>`;
  }
  $("#lightboxName").textContent = item.name + (item.ext ? "." + item.ext : "");
  $("#lightboxUrl").textContent = item.url;
  $("#lightbox").hidden = false;
}

function closeLightbox() {
  $("#lightbox").hidden = true;
  $("#lightboxPreview").innerHTML = "";
  state.lightboxItem = null;
}

/* ---------------- file naming & fetching ---------------- */
function assignPaths(items) {
  const used = new Set();
  return items.map((item) => {
    let folder = GROUPS[item.group] ? GROUPS[item.group].folder : "assets";
    if (item.group === "images") folder += "/" + formatOfItem(item);
    let ext = item.ext || (item.group === "fonts" ? "woff2" : "bin");
    const base = item.name || "asset";
    if (item.group === "links") ext = "url";
    let path = `${folder}/${base}.${ext}`;
    let counter = 2;
    while (used.has(path)) {
      path = `${folder}/${base}-${counter}.${ext}`;
      counter += 1;
    }
    used.add(path);
    return { item, path, ext };
  });
}

async function fetchAsset(item) {
  if (item.group === "images" && item.markup) {
    return { data: new TextEncoder().encode(item.markup), type: "image/svg+xml", size: item.markup.length };
  }
  if (item.group === "links") {
    const line = `${item.url}\n`;
    return { data: new TextEncoder().encode(line), type: "text/plain", size: line.length };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(item.url, { credentials: "omit", signal: controller.signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const blob = await response.blob();
    if (blob.size > 160 * 1024 * 1024) throw new Error("too large");
    return {
      data: new Uint8Array(await blob.arrayBuffer()),
      type: blob.type || response.headers.get("content-type") || "",
      size: blob.size
    };
  } finally {
    clearTimeout(timer);
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function downloadOne(item) {
  if (item.group === "links") {
    toast("Links live in links.csv inside the zip.");
    return;
  }
  try {
    toast("Fetching " + item.name + "…");
    const fetched = await fetchAsset(item);
    const ext = item.ext || EXT_BY_TYPE[fetched.type] || "bin";
    downloadBlob(new Blob([fetched.data], { type: fetched.type || "application/octet-stream" }), `${item.name}.${ext}`);
  } catch (error) {
    toast("Could not fetch that file: " + (error.message || "blocked"));
  }
}

/* ---------------- DESIGN.md ---------------- */
function designMarkdown() {
  const page = state.page || {};
  const total = state.colors.reduce((sum, color) => sum + color.count, 0) || 1;
  const counts = {};
  state.items.forEach((item) => {
    counts[item.group] = (counts[item.group] || 0) + 1;
  });
  const lines = [];
  lines.push(`# Design brief — ${page.title || page.host || "Untitled page"}`);
  lines.push("");
  lines.push(`> Captured with CollectIt from ${page.url || ""} on ${new Date().toISOString().slice(0, 10)}.`);
  lines.push("");
  lines.push("## Page");
  lines.push("");
  lines.push("| Field | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Title | ${page.title || "—"} |`);
  lines.push(`| Host | ${page.host || "—"} |`);
  lines.push(`| Language | ${page.lang || "—"} |`);
  lines.push(`| Viewport | ${page.viewport || "—"} |`);
  lines.push(`| Theme colour | ${page.themeColor || "—"} |`);
  lines.push(`| Description | ${(page.description || "—").replace(/\|/g, "/")} |`);
  lines.push("");
  lines.push("## Palette");
  lines.push("");
  lines.push("| Swatch | Hex | Share | Tone |");
  lines.push("| --- | --- | --- | --- |");
  state.colors.forEach((color) => {
    const share = Math.round((color.count / total) * 100);
    lines.push(
      `| █ | \`${color.hex}\` | ${share}% | ${luminance(color.hex) > 0.55 ? "light" : "deep"} |`
    );
  });
  lines.push("");
  lines.push("## Typography");
  lines.push("");
  if (state.families.length) state.families.forEach((family) => lines.push(`- **${family}**`));
  else lines.push("_No font families were declared._");
  lines.push("");
  lines.push(`Font files collected: **${counts.fonts || 0}**`);
  lines.push("");
  lines.push("## Inventory");
  lines.push("");
  lines.push("| Kind | Count |");
  lines.push("| --- | --- |");
  Object.keys(GROUPS).forEach((group) => {
    lines.push(`| ${GROUPS[group].label} | ${counts[group] || 0} |`);
  });
  lines.push(`| Colours | ${state.colors.length} |`);
  lines.push("");
  const formatCounts = imageFormatCounts();
  if (formatCounts.all) {
    lines.push("## Image formats");
    lines.push("");
    lines.push("| Format | Count |");
    lines.push("| --- | --- |");
    IMAGE_FORMAT_ORDER.forEach((format) => {
      if (formatCounts[format]) lines.push(`| ${IMAGE_FORMAT_LABELS[format]} | ${formatCounts[format]} |`);
    });
    lines.push("");
  }
  if (Object.keys(state.cssVars).length) {
    lines.push("## CSS variables");
    lines.push("");
    lines.push("| Token | Value |");
    lines.push("| --- | --- |");
    Object.entries(state.cssVars)
      .slice(0, 30)
      .forEach(([name, value]) => lines.push(`| \`${name}\` | \`${value}\` |`));
    lines.push("");
  }
  const links = state.items.filter((item) => item.group === "links");
  if (links.length) {
    lines.push("## Key links");
    lines.push("");
    links.slice(0, 20).forEach((link) => lines.push(`- [${link.text || link.name}](${link.url})`));
    lines.push("");
  }
  lines.push("## Notes for a designer");
  lines.push("");
  lines.push("- Palette percentages come from computed styles, so they reflect what is painted, not brand tokens.");
  lines.push("- Font files are the exact URLs the page requested; licensing still applies.");
  lines.push("- Use `assets.json` for machine-readable paths, bytes and fetch status.");
  lines.push("");
  return lines.join("\n");
}

function paletteCss() {
  const lines = [":root {"];
  state.colors.forEach((color, index) => {
    lines.push(`  --color-${index + 1}: ${color.hex};`);
  });
  lines.push("}");
  return lines.join("\n") + "\n";
}

/* ---------------- zip export ---------------- */
function zipName() {
  const host = (state.page && state.page.host ? state.page.host : "page").replace(/^www\./, "").replace(/[^a-z0-9.-]/gi, "");
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `collectit-${slugify(host)}-${stamp}.zip`;
}

async function buildZip(items, mode) {
  if (!items.length && !state.page) {
    toast("Nothing selected yet.");
    return;
  }
  const progress = $("#progress");
  const bar = $("#progressBar");
  const countLabel = $("#progressCount");
  const label = $("#progressLabel");
  progress.hidden = false;
  label.textContent = mode === "selected" ? "Packing selection…" : "Packing everything…";
  let done = 0;
  const plans = assignPaths(items);
  countLabel.textContent = `0 / ${plans.length}`;
  bar.style.width = plans.length ? "4%" : "100%";

  const files = [];
  const manifest = {
    generator: "CollectIt " + chrome.runtime.getManifest().version,
    capturedAt: new Date().toISOString(),
    page: state.page,
    assets: []
  };

  const queue = plans.slice();
  const workers = new Array(Math.min(6, Math.max(1, queue.length))).fill(0).map(async () => {
    while (queue.length) {
      const plan = queue.shift();
      const item = plan.item;
      try {
        const fetched = await fetchAsset(item);
        const typeExt = EXT_BY_TYPE[(fetched.type || "").split(";")[0].trim()];
        let path = plan.path;
        if (typeExt && (plan.ext === "bin" || (!item.ext && item.group === "fonts")) && typeExt !== "bin") {
          path = path.replace(/\.(bin|woff2)$/, "." + typeExt);
        }
        files.push({ name: path, data: fetched.data });
        manifest.assets.push({ type: item.group, url: item.url, path, bytes: fetched.size, status: "ok" });
      } catch (error) {
        manifest.assets.push({
          type: item.group,
          url: item.url,
          path: null,
          status: "unavailable",
          error: error.message || "fetch failed"
        });
      }
      done += 1;
      countLabel.textContent = `${done} / ${plans.length}`;
      bar.style.width = Math.max(4, Math.round((done / Math.max(1, plans.length)) * 100)) + "%";
    }
  });
  await Promise.all(workers);

  files.push({ name: "DESIGN.md", data: designMarkdown() });
  files.push({ name: "assets.json", data: JSON.stringify(manifest, null, 2) });
  if (state.colors.length) {
    files.push({ name: "palette.css", data: paletteCss() });
    files.push({
      name: "tokens.json",
      data: JSON.stringify(
        {
          colors: state.colors.map((color) => color.hex),
          fonts: state.families,
          cssVariables: state.cssVars
        },
        null,
        2
      )
    });
  }
  const links = (state.view === "links" || mode === "all" ? state.items : items).filter(
    (item) => item.group === "links"
  );
  const csv = ["text,url,scope"]
    .concat(
      links.map(
        (link) =>
          `"${(link.text || "").replace(/"/g, '""')}","${link.url.replace(/"/g, '""')}","${
            link.internal ? "internal" : "external"
          }"`
      )
    )
    .join("\n");
  files.push({ name: "links.csv", data: csv });

  const zip = CollectItZip.createZip(files);
  const failed = manifest.assets.filter((entry) => entry.status !== "ok").length;
  downloadBlob(zip, zipName());
  progress.hidden = true;
  setStatus("exported");
  $("#statusRight").textContent = `${files.length} files · ${bytesLabel(zip.size)}`;
  toast(
    failed
      ? `Zip saved with ${files.length} files. ${failed} asset${failed === 1 ? "" : "s"} could not be fetched (see assets.json).`
      : `Zip saved — ${files.length} files, ${bytesLabel(zip.size)}.`
  );
}

/* ---------------- events ---------------- */
document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;

  const copy = target.closest("[data-copy]");
  if (copy) {
    navigator.clipboard.writeText(copy.dataset.copy).then(
      () => toast("Copied " + copy.dataset.copy),
      () => toast("Could not copy.")
    );
    return;
  }

  const formatFilter = target.closest("[data-format-filter]");
  if (formatFilter) {
    setImageFormat(formatFilter.dataset.formatFilter);
    return;
  }

  const formatHide = target.closest("[data-format-hide]");
  if (formatHide) {
    toggleFormatHidden(formatHide.dataset.formatHide);
    return;
  }

  const resetFormats = target.closest("[data-reset-formats]");
  if (resetFormats) {
    state.hiddenFormats.clear();
    state.imageFormat = "all";
    renderAll();
    return;
  }

  const selectFormat = target.closest("[data-select-format]");
  if (selectFormat) {
    selectFormatItems(selectFormat.dataset.selectFormat);
    return;
  }

  const jumper = target.closest("[data-view-jump]");
  if (jumper) {
    switchView(jumper.dataset.viewJump);
    return;
  }

  const designDl = target.closest("#designDownload");
  if (designDl) {
    downloadDesign();
    return;
  }

  const selectGroup = target.closest("[data-select-group]");
  if (selectGroup) {
    selectGroupItems(selectGroup.dataset.selectGroup);
    return;
  }

  const action = target.closest("[data-act]");
  if (action) {
    const holder = action.closest("[data-id]");
    if (!holder) return;
    const item = findItem(holder.dataset.id);
    event.stopPropagation();
    if (!item) return;
    if (action.dataset.act === "view") openLightbox(item);
    if (action.dataset.act === "download") downloadOne(item);
    if (action.dataset.act === "open") openItem(item);
    return;
  }

  const holder = target.closest("[data-id]");
  if (holder) toggleItem(holder.dataset.id);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#lightbox").hidden) closeLightbox();
  if ((event.key === "Enter" || event.key === " ") && event.target instanceof Element) {
    const holder = event.target.closest("[data-id]");
    if (holder && holder === event.target) {
      event.preventDefault();
      toggleItem(holder.dataset.id);
    }
  }
});

function setImageFormat(format) {
  if (format !== "all") {
    state.hiddenFormats.delete(format);
    state.imageFormat = state.imageFormat === format ? "all" : format;
  } else {
    state.imageFormat = "all";
  }
  renderFormatBar();
  renderCounts();
  renderStats();
  renderHead();
  renderGallery();
}

function toggleFormatHidden(format) {
  if (!format) return;
  if (state.hiddenFormats.has(format)) {
    state.hiddenFormats.delete(format);
  } else {
    state.hiddenFormats.add(format);
    if (state.imageFormat === format) state.imageFormat = "all";
  }
  renderAll();
}

function toggleItems(items) {
  const allSelected = items.length > 0 && items.every((item) => state.selection.has(item.id));
  items.forEach((item) => {
    if (allSelected) state.selection.delete(item.id);
    else state.selection.add(item.id);
  });
  document.querySelectorAll("[data-id]").forEach((node) => {
    const selected = state.selection.has(node.dataset.id);
    node.classList.toggle("is-selected", selected);
    if (node.getAttribute("role") === "button") node.setAttribute("aria-pressed", selected ? "true" : "false");
  });
  renderSelectionState();
  toast(allSelected ? "Cleared that group." : `Selected ${items.length} items.`);
}

function selectGroupItems(group) {
  const items = state.items.filter(
    (item) => (group === "all" ? true : item.group === group) && !isImageHidden(item)
  );
  toggleItems(items);
}

function selectFormatItems(format) {
  const items = state.items.filter(
    (item) => item.group === "images" && formatOfItem(item) === format && !state.hiddenFormats.has(format)
  );
  toggleItems(items);
}

function switchView(view) {
  if (!VIEWS[view]) return;
  state.view = view;
  document.querySelectorAll(".rail-item").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === view);
  });
  renderFormatBar();
  renderCounts();
  renderHead();
  renderGallery();
  $(".stage").scrollTop = 0;
}

function downloadDesign() {
  if (!state.page) {
    toast("Collect a page first.");
    return;
  }
  downloadBlob(new Blob([designMarkdown()], { type: "text/markdown" }), "DESIGN.md");
  toast("DESIGN.md downloaded.");
}

const THEME_KEY = "collectit:theme";

function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  const button = $("#themeToggle");
  if (button) {
    button.textContent = next === "light" ? "Dark" : "Light";
    button.setAttribute("aria-pressed", String(next === "light"));
  }
}

function initTheme() {
  let saved = "";
  try {
    saved = localStorage.getItem(THEME_KEY) || "";
  } catch {
    saved = "";
  }
  applyTheme(saved || "dark");
  const button = $("#themeToggle");
  if (button) {
    button.addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
      applyTheme(next);
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // Theme still applies for this session.
      }
    });
  }
}

initTheme();

document.querySelectorAll(".rail-item").forEach((button) => {
  button.addEventListener("click", () => switchView(button.dataset.view));
});

$("#collectBtn").addEventListener("click", collect);
$("#heroCollect").addEventListener("click", collect);
$("#zipAll").addEventListener("click", () => buildZip(state.items.filter((item) => item.group !== "links"), "all"));
$("#zipSelected").addEventListener("click", () => {
  const items = state.items.filter((item) => state.selection.has(item.id));
  buildZip(items, "selected");
});
$("#designBtn").addEventListener("click", downloadDesign);
$("#selectVisible").addEventListener("click", () => {
  visibleItems().forEach((item) => state.selection.add(item.id));
  renderGallery();
  renderSelectionState();
});
$("#clearSel").addEventListener("click", () => {
  state.selection.clear();
  renderGallery();
  renderSelectionState();
});
$("#search").addEventListener("input", (event) => {
  state.query = event.target.value;
  renderHead();
  renderGallery();
});
$("#lightboxClose").addEventListener("click", closeLightbox);
$("#lightbox").addEventListener("click", (event) => {
  if (event.target === $("#lightbox")) closeLightbox();
});
$("#lightboxCopy").addEventListener("click", () => {
  if (!state.lightboxItem) return;
  navigator.clipboard.writeText(state.lightboxItem.url).then(
    () => toast("URL copied."),
    () => toast("Could not copy.")
  );
});
$("#lightboxDownload").addEventListener("click", () => {
  if (state.lightboxItem) downloadOne(state.lightboxItem);
});

// Keep asset thumbnails graceful when a server blocks hotlinking.
document.addEventListener(
  "error",
  (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement) || !img.dataset.fallback) return;
    const glyph = document.createElement("span");
    glyph.className = "glyph";
    glyph.textContent = img.dataset.fallback;
    img.replaceWith(glyph);
  },
  true
);
