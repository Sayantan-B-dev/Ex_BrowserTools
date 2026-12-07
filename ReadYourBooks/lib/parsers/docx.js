import { openHtmlLike } from "./htmlview.js";

export async function openDocx(file, viewer, hooks) {
  if (!globalThis.mammoth || typeof globalThis.mammoth.convertToHtml !== "function") {
    throw new Error("The Word document engine did not load. Reload the extension and try again.");
  }
  const arrayBuffer = await file.arrayBuffer();
  const result = await globalThis.mammoth.convertToHtml(
    { arrayBuffer },
    {
      styleMap: [
        "p[style-name='Title'] => h1:fresh",
        "p[style-name='Subtitle'] => h2:fresh"
      ]
    }
  );
  const html = result.value || "<p>This document has no readable text.</p>";
  return openHtmlLike(viewer, {
    html,
    title: file.name,
    kind: "docx",
    hooks
  });
}
