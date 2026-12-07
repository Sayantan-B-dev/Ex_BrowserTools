import { listTexts } from "./db.js";
import { snippetAround } from "./util.js";

export async function searchLibrary(query, library) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return [];
  const results = [];
  const texts = await listTexts();
  const textById = new Map(texts.map((record) => [record.id, record.text || ""]));

  for (const doc of library) {
    const name = String(doc.name || "");
    const text = textById.get(doc.id) || "";
    const nameIndex = name.toLowerCase().indexOf(needle);
    const textIndex = text.toLowerCase().indexOf(needle);
    if (nameIndex < 0 && textIndex < 0) continue;

    let snippet = "";
    let score = 0;
    if (nameIndex >= 0) {
      score += 4;
      snippet = name;
    }
    if (textIndex >= 0) {
      score += 2;
      if (!snippet) snippet = snippetAround(text, textIndex, 160);
    }
    results.push({ doc, snippet, score });
  }

  results.sort((a, b) => b.score - a.score || (b.doc.lastOpenedAt || 0) - (a.doc.lastOpenedAt || 0));
  return results.slice(0, 60);
}
