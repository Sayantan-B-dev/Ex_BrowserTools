import { openPdf } from "./parsers/pdf.js";
import { openDocx } from "./parsers/docx.js";
import { openPptx } from "./parsers/pptx.js";
import { openText } from "./parsers/text.js";
import { kindForFile } from "./util.js";

export async function openDocument(file, viewer, hooks) {
  const kind = kindForFile(file);
  if (!kind) {
    throw new Error(
      "This file type is not supported yet. Try a PDF, Word document (.docx), PowerPoint (.pptx), text, Markdown, HTML, CSV, JSON or image."
    );
  }
  if (kind === "pdf") return openPdf(file, viewer, hooks);
  if (kind === "docx") return openDocx(file, viewer, hooks);
  if (kind === "pptx") return openPptx(file, viewer, hooks);
  return openText(file, kind, viewer, hooks);
}
