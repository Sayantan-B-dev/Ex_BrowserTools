const BLOCKED_TAGS = new Set([
  "script",
  "style",
  "link",
  "meta",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "base",
  "form",
  "input",
  "button",
  "select",
  "option",
  "textarea",
  "template",
  "noscript"
]);

const URL_ATTRIBUTES = new Set(["href", "src", "xlink:href", "formaction", "poster", "action"]);

function isSafeUrl(value) {
  const url = String(value || "").trim();
  if (!url) return false;
  if (/^data:image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml);/i.test(url)) return true;
  if (/^blob:/i.test(url)) return true;
  if (/^(https?:|mailto:|tel:|#)/i.test(url)) return true;
  return false;
}

export function sanitizeHtml(html) {
  const template = document.createElement("template");
  template.innerHTML = String(html || "");

  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_ELEMENT);
  const remove = [];
  let node = walker.nextNode();
  while (node) {
    const tag = node.localName.toLowerCase();
    if (BLOCKED_TAGS.has(tag)) {
      remove.push(node);
    } else {
      for (const attribute of Array.from(node.attributes)) {
        const name = attribute.name.toLowerCase();
        if (name.startsWith("on") || name === "srcdoc") {
          node.removeAttribute(attribute.name);
          continue;
        }
        if (URL_ATTRIBUTES.has(name) && !isSafeUrl(attribute.value)) {
          node.removeAttribute(attribute.name);
        }
      }
      if (tag === "a") {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
      if (tag === "img") {
        node.setAttribute("loading", "lazy");
        node.setAttribute("decoding", "async");
      }
    }
    node = walker.nextNode();
  }
  for (const item of remove) item.remove();
  return template.innerHTML;
}
