# ReadYourBooks

A local-first Chrome side-panel reader for PDF, Word, PowerPoint, Markdown, HTML, text, data and
image files. Keep notes, highlights and reading progress beside the page you are browsing, with no
account, server or upload.

Chrome 116 or newer is required for the side-panel API.

## Features

- Open a file by drag and drop, the file picker, or a favourite folder.
- Readers for PDF, DOCX, PPTX, Markdown, HTML, TXT, CSV, JSON and common images.
- PDF zoom, fit width, page navigation, outline, text search and selection highlights.
- DOCX rendering through Mammoth, with sanitized local HTML output.
- PPTX slide text, speaker notes and embedded images.
- Library with recents, pins, progress, offline-copy status and file-text search.
- Favourite folders through the File System Access API, including recursive scanning.
- Notes drawer with a document note and a global scratchpad, Markdown preview and export.
- Five highlight colours, per-highlight notes and jump-to-highlight.
- Read aloud with the voices already installed in your browser.
- Auto-scroll, focus mode and keyboard shortcuts.
- Local reading stats with daily time, pages, documents and a 14-day chart.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `ReadYourBooks/` folder.
3. Pin the extension and click the toolbar icon to open the side panel.

There is no build step and no network setup.

## Quick start

1. Drag a PDF, DOCX or text file onto the panel, or press **Browse file**.
2. Use the reader toolbar for page navigation, zoom, contents, find, read aloud, auto-scroll and
   focus mode.
3. Select text in the document and pick a colour to save a highlight.
4. Open the notes drawer to write beside the document or use the scratchpad.
5. Add a folder from the Folders tab to browse all supported files in one place.

## Supported formats

| Format | Extensions | Notes |
| --- | --- | --- |
| PDF | `.pdf` | Lazy page rendering, text layer, outline and highlights. |
| Word | `.docx` | Modern Word files only. Old `.doc` is not supported. |
| PowerPoint | `.pptx` | Slide cards with text, speaker notes and images. Not pixel-perfect slides. |
| Markdown | `.md`, `.markdown` | Local renderer with headings, lists, quotes, code and links. |
| HTML | `.html`, `.htm` | Scripts and external styles are removed; document text and images remain. |
| Text | `.txt`, `.log` | Plain text. |
| Data | `.csv`, `.tsv`, `.json` | Shown as formatted plain text; JSON is pretty-printed. |
| Images | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.bmp`, `.svg` | Shown in the reader at fit width. |

XLSX, EPUB, RTF, old `.ppt`, OCR and URL capture are not part of version 1.

## Favourite folders

Use **Add folder** or drag a folder onto the panel. Chrome stores a directory handle and asks for
permission again after a restart. Choose **Reconnect** when prompted.

Folder scans are recursive, skip dot files and `node_modules`, and stop after 4,000 supported files.
Opening a file also keeps an offline copy in IndexedDB when **Keep offline copies** is enabled.
Pinned library entries are protected from automatic cache trimming. The default cache limit is
250 MB.

## Notes, highlights and search

- Notes and highlights are saved in `chrome.storage.local`, keyed by document identity.
- A document identity is the file name, size and last-modified time. Re-opening the same file keeps
  its notes, highlights and page position.
- Library search looks at titles first, then cached plain text from documents you have opened.
- The right-click menu item **Save selection to ReadYourBooks** adds selected page text to the
  scratchpad.

## Read aloud

Read aloud uses the browser's local speech synthesis. The panel reads the current page, section or
slide, or the current selection when one exists. Nothing is sent to a server. Available voices depend
on the operating system and browser.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Alt+Shift+R` | Open the side panel |
| `Ctrl/Cmd+F` | Find in the document |
| `n` | Open notes |
| `j` / `k` | Scroll down / up |
| `[` / `]` | Previous / next page or section |
| `f` | Toggle focus mode |
| `s` | Toggle auto-scroll |
| `+` / `-` | Zoom a PDF |
| `Esc` | Close a popover, note drawer or settings |

Shortcuts other than the panel command only apply while focus is in the reader and not inside a text
field.

## Storage and privacy

- Library metadata, notes, highlights, folders and stats live in `chrome.storage.local`.
- Folder handles, offline file copies and searchable text live in IndexedDB.
- The extension makes no analytics or upload requests. PDF.js, Mammoth and fflate are bundled.
- Use **Settings > Clear cached files** to remove offline copies without deleting notes or metadata.
- Use **Settings > Erase** to remove all ReadYourBooks data from the profile.

Local HTML files can contain links or image references to remote resources. Scripts and external
styles are blocked, but a document's own remote images or links may still load when you interact with
them.

## Limits

- PDF pages are rendered on demand; very large PDFs use more memory and take longer to open.
- A PDF outline is shown only when the file contains one.
- PDF search returns the first match on each page and jumps to the page, not to the exact word.
- DOCX styling follows Mammoth's readable HTML conversion, not Word's page layout.
- PPTX rendering is a readable slide view, not a visual reproduction of the deck.
- Reading time pauses after three minutes without activity or while the panel is hidden.
- Chrome must be restarted or the folder reconnected when a directory permission expires.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| The side panel does not open | Chrome 116+ is required. Reload the extension and click the toolbar icon. |
| A folder asks to reconnect | Click **Reconnect** and allow read access. Chrome resets folder permission on restart. |
| A library file cannot reopen | Its offline copy may have been evicted. Pick the file again when prompted, or pin it before clearing the cache. |
| A DOCX or PPTX does not open | Confirm it is the modern `.docx`/`.pptx` format. Old binary Office files are not supported. |
| The PDF is blank | Reload the panel. If the file is password protected or damaged, it cannot be opened. |
| Read aloud is silent | Check the system volume and choose another installed voice. |
| Search misses document text | Open the document once and wait for indexing to finish, then search again. |

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 manifest, permissions, side panel and command |
| `background.js` | Side-panel behavior, toolbar action, command and context menu |
| `sidepanel.html` | Side-panel markup |
| `sidepanel.css` | Themes, reader, PDF text layer, drawer, popovers and charts |
| `sidepanel.js` | Application state and UI wiring |
| `lib/doc-engine.js` | Format dispatch |
| `lib/parsers/` | PDF, DOCX, PPTX and text/image readers |
| `lib/db.js` | IndexedDB handles, offline copies and text index |
| `lib/storage.js` | `chrome.storage.local` settings and user data |
| `lib/highlights.js` | HTML selection anchors and PDF highlight rectangles |
| `lib/search.js` | Library-wide file-name and text search |
| `lib/stats.js` | Active-time and page tracking |
| `lib/tts.js` | Speech synthesis queue |
| `lib/sanitize.js` | Document HTML sanitizer |
| `lib/markdown.js` | Notes and Markdown renderer |
| `vendor/` | Bundled PDF.js, Mammoth and fflate builds and licenses |

## Development

No build step. Edit the files and reload the extension from `chrome://extensions`.

Useful checks:

```sh
for f in ReadYourBooks/background.js ReadYourBooks/sidepanel.js ReadYourBooks/lib/*.js ReadYourBooks/lib/parsers/*.js; do
  node --input-type=module --check < "$f"
done
node -e "JSON.parse(require('fs').readFileSync('ReadYourBooks/manifest.json','utf8'))"
```

Third-party licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
