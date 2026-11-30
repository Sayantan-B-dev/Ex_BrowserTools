/*
 * CollectIt page collector.
 * Runs inside the inspected tab via chrome.scripting.executeScript, so it must
 * be fully self-contained and only return JSON-serialisable data.
 */
function pageCollector() {
  const assets = { images: [], videos: [], audio: [], fonts: [], models: [], links: [], svgs: [] };
  const seen = new Set();
  const abs = (value) => {
    if (!value) return null;
    const raw = String(value).trim().replace(/^['"]|['"]$/g, "");
    if (!raw || raw.startsWith("data:image/svg") || raw.startsWith("javascript:")) return null;
    try {
      return new URL(raw, document.baseURI).href;
    } catch {
      return null;
    }
  };
  const push = (bucket, url, extra) => {
    const href = abs(url);
    if (!href || seen.has(bucket + href)) return;
    seen.add(bucket + href);
    assets[bucket].push({
      url: href,
      alt: (extra && extra.alt) || "",
      width: (extra && extra.width) || 0,
      height: (extra && extra.height) || 0,
      poster: (extra && extra.poster) || "",
      source: (extra && extra.source) || "dom"
    });
  };

  // Images: <img>, srcset, <picture>, CSS backgrounds, og:image.
  document.querySelectorAll("img").forEach((img) => {
    push("images", img.currentSrc || img.src, {
      alt: img.alt,
      width: img.naturalWidth,
      height: img.naturalHeight,
      source: "img"
    });
    (img.getAttribute("srcset") || "").split(",").forEach((part) => {
      push("images", part.trim().split(/\s+/)[0], { alt: img.alt, source: "srcset" });
    });
  });
  document.querySelectorAll("picture source, source[type^='image']").forEach((node) => {
    (node.getAttribute("srcset") || "").split(",").forEach((part) => {
      push("images", part.trim().split(/\s+/)[0], { source: "picture" });
    });
  });
  document.querySelectorAll("meta[property='og:image'], meta[name='twitter:image']").forEach((meta) => {
    push("images", meta.getAttribute("content"), { source: "meta" });
  });

  const styled = Array.from(document.querySelectorAll("body, body *")).slice(0, 2500);
  styled.forEach((el) => {
    const bg = getComputedStyle(el).backgroundImage;
    if (!bg || bg === "none") return;
    const urls = bg.match(/url\((?:'|")?([^'")]+)/g) || [];
    urls.forEach((chunk) => push("images", chunk.replace(/^url\((?:'|")?/, ""), { source: "css" }));
  });

  // Inline SVGs become real .svg files in the export.
  Array.from(document.querySelectorAll("svg"))
    .slice(0, 60)
    .forEach((svg, index) => {
      const markup = svg.outerHTML;
      if (markup.length > 40000) return;
      assets.svgs.push({ index, markup });
    });

  // Video + poster frames.
  document.querySelectorAll("video").forEach((video) => {
    push("videos", video.currentSrc || video.src, {
      poster: abs(video.poster) || "",
      width: video.videoWidth,
      height: video.videoHeight,
      source: "video"
    });
    video.querySelectorAll("source").forEach((source) => {
      push("videos", source.src, { source: "source", poster: abs(video.poster) || "" });
    });
  });

  // Audio.
  document.querySelectorAll("audio").forEach((audio) => {
    push("audio", audio.currentSrc || audio.src, { source: "audio" });
    audio.querySelectorAll("source").forEach((source) => push("audio", source.src, { source: "source" }));
  });

  // Preloaded / declared fonts and the FontFaceSet families.
  document.querySelectorAll("link[rel='preload'][as='font'], link[rel='stylesheet']").forEach((link) => {
    if ((link.getAttribute("as") || "") === "font") push("fonts", link.href, { source: "preload" });
  });
  try {
    document.fonts.forEach((face) => {
      const found = assets.fonts.find((font) => font.alt === face.family);
      if (!found) {
        assets.fonts.push({ url: "", alt: face.family, weight: face.weight, style: face.style, source: "font-face" });
      }
    });
  } catch {
    /* FontFaceSet is best-effort. */
  }

  // 3D-ish assets promised by URLs anywhere in the markup.
  const modelPattern = /https?:\/\/[^\s"'<>\\)]+?\.(?:glb|gltf|obj|fbx|stl|usdz|hdr|exr|ply|dae|ktx2)(?:\?[^\s"'<>\\)]*)?/gi;
  const html = document.documentElement.outerHTML.slice(0, 4000000);
  (html.match(modelPattern) || []).forEach((url) => push("models", url, { source: "markup" }));
  document.querySelectorAll("model-viewer, a[href], script[src]").forEach((node) => {
    const value = node.getAttribute("src") || node.getAttribute("href") || "";
    if (/\.(glb|gltf|obj|fbx|stl|usdz|hdr|exr|ply|dae|ktx2)(\?|$)/i.test(value)) {
      push("models", value, { source: "markup" });
    }
  });

  // Every outbound link, deduped by href.
  const linkSeen = new Set();
  document.querySelectorAll("a[href]").forEach((anchor) => {
    const href = abs(anchor.getAttribute("href"));
    if (!href || href.startsWith("javascript:") || linkSeen.has(href)) return;
    linkSeen.add(href);
    assets.links.push({
      url: href,
      text: (anchor.textContent || "").trim().slice(0, 140),
      rel: anchor.rel || "",
      internal: href.startsWith(location.origin)
    });
  });

  // Colour census from computed styles.
  const colorCounts = {};
  const note = (value) => {
    const match = /^rgba?\(([^)]+)\)$/.exec((value || "").trim());
    if (!match) return;
    const parts = match[1].split(",").map((n) => parseFloat(n));
    const alpha = parts.length > 3 ? parts[3] : 1;
    if (alpha < 0.15) return;
    const hex =
      "#" +
      parts
        .slice(0, 3)
        .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0"))
        .join("");
    colorCounts[hex] = (colorCounts[hex] || 0) + 1;
  };
  styled.forEach((el) => {
    const style = getComputedStyle(el);
    note(style.color);
    note(style.backgroundColor);
    note(style.borderTopColor);
  });
  const rootStyle = getComputedStyle(document.documentElement);
  const cssVars = {};
  for (let i = 0; i < rootStyle.length && i < 400; i += 1) {
    const name = rootStyle[i];
    if (!name.startsWith("--")) continue;
    const value = rootStyle.getPropertyValue(name).trim();
    if (value && value.length < 80) cssVars[name] = value;
    note(value);
  }

  const meta = (selector) => {
    const node = document.querySelector(selector);
    return node ? (node.getAttribute("content") || node.getAttribute("href") || "") : "";
  };

  return {
    page: {
      url: location.href,
      origin: location.origin,
      host: location.host,
      title: document.title,
      description: meta("meta[name='description']") || meta("meta[property='og:description']"),
      lang: document.documentElement.lang || "",
      themeColor: meta("meta[name='theme-color']"),
      favicon: meta("link[rel='icon']") || meta("link[rel='shortcut icon']") || "/favicon.ico",
      viewport: `${window.innerWidth}x${window.innerHeight}`
    },
    assets,
    colors: Object.entries(colorCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40)
      .map(([hex, count]) => ({ hex, count })),
    cssVars,
    stylesheets: Array.from(document.styleSheets)
      .map((sheet) => sheet.href)
      .filter(Boolean),
    inlineStyleBytes: Array.from(document.querySelectorAll("style"))
      .reduce((sum, node) => sum + node.textContent.length, 0)
  };
}
