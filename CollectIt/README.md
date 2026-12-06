# CollectIt

A local-first Chrome side panel that harvests **every visual asset on the page you are looking at** —
images, fonts, colours, video, audio, 3D models and links — into a sharp, dark gallery. Images are
sorted by format (JPG, PNG, SVG, WebP, GIF, AVIF, ICO and Other), so the pile stays readable.
Zip everything, zip only what you selected, or take a `DESIGN.md` away with you.

No account, no server, no database. Assets stay in the page and in your browser; nothing is uploaded.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `CollectIt/` folder.
3. Pin CollectIt to the toolbar.
4. Open any normal website and click the CollectIt icon — the gallery opens in the side panel.

Requires Chrome 116+ (side panel API). Chromium browsers such as Edge, Brave and Arc work.
The extension does not run on `chrome://`, the Web Store, or other protected pages.

## What it collects

| Kind | Sources |
| --- | --- |
| Images | `<img>`, `srcset`, `<picture>`, CSS `background-image`, `og:image`, favicon, inline SVG — grouped by JPG, PNG, SVG, WebP, GIF, AVIF, ICO and Other |
| Fonts | `@font-face` sources in linked stylesheets, `<link rel=preload as=font>`, declared families |
| Colours | Computed `color` / `background-color` / `border-color` census, CSS variables, stylesheet literals |
| Video | `<video>`, `<source>`, poster frames |
| Audio | `<audio>` and its sources |
| 3D assets | `.glb .gltf .obj .fbx .stl .usdz .hdr .exr .ply .dae .ktx2` URLs found in markup and CSS |
| Links | every deduped `a[href]`, marked internal or external |

It also reads up to 14 linked stylesheets (1.5 MB each) to find assets that never appear in the DOM.

## Image formats

Images are grouped by extension or data-URL MIME: **JPG** (`jpg`, `jpeg`), **PNG**, **SVG**
(including inline SVG), **WebP**, **GIF**, **AVIF**, **ICO** and **Other** for extensionless or
uncommon formats. The Images view shows one section per format and a compact format bar with counts.
Filter to a format, hide one everywhere, or restore hidden formats; the ZIP mirrors the same split
under `images/<format>/`.

## Using the gallery

- **Rail** filters by kind: All assets, Design system, Images, Fonts, Video, Audio, 3D assets, Links.
- **Image formats** — open **Images** to see separate JPG, PNG, SVG, WebP, GIF, AVIF, ICO and Other
  sections. Click a format chip to filter to it; use its `✕` button to hide that format everywhere,
  and **Show hidden** to bring hidden formats back. In **All assets**, the Images header also has a
  **group by format** shortcut.
- Hiding a format is a gallery filter, not a delete: **Zip everything** still includes every
  collected file. Use **Select shown** + **Zip selected** to export only what you can see.
- **Search** filters by name, URL, group, format or note.
- **Click a card** to select it. Image cards also show a small **open** (`↗`) button that opens the
  full image in a new tab. Preview (`◎`) and download (`↓`) stay next to it.
- **Links** select with a row highlight instead of a checkbox-style tick, and keep their own
  **Open link** button.
- **Palette swatches** copy their hex on click.
- **Select shown** selects everything matching the current filter; **Clear** empties the selection.
- **DESIGN.md** downloads the design brief immediately.
- **Zip selected** packs only your picks. **Zip everything** packs the whole library.

Nothing is persisted between sessions: close the panel and the collection is gone. Recollect whenever
the page changes.

## What is in the download

```
collectit-example-com-20261130.zip
├── DESIGN.md          # palette, type, inventory, CSS tokens, key links
├── assets.json        # machine-readable list: URL, path, bytes, fetch status
├── links.csv          # all (or selected) destinations, with internal/external scope
├── palette.css        # the detected palette as CSS custom properties
├── tokens.json        # colours, families and CSS variables
├── images/
│   ├── jpg/
│   ├── png/
│   ├── svg/
│   ├── webp/
│   ├── gif/
│   ├── avif/
│   ├── ico/
│   └── other/
├── fonts/
├── videos/
├── audio/
├── 3d/
└── links/             # .url shortcut files when links are zipped
```

Files are named from their URL, de-duplicated, and sorted into folders; images go one level deeper
into their format folder. If a server blocks a direct download, the file is skipped and the reason is
recorded in `assets.json` — the zip still succeeds. Links selected on their own become `.url` files;
links are also always present in `links.csv`.

## Design

CollectIt is deliberately crisp: near-black panels with mint, cyan and violet accents by default,
plus a high-contrast light theme from the **Light / Dark** toggle in the header. The choice is
remembered locally. Cards, controls and type are sized for comfortable reading in the side panel,
with sharp corners, monospace type, a custom flower cursor, and blossom petals drifting behind the
content. Each image format gets a quiet accent colour on its cards and section headings. Petals
respect `prefers-reduced-motion`. Everything is plain HTML/CSS/JS with no build step, no framework
and no dependency: the ZIP writer (`zipper.js`) is about 100 lines.

## Privacy

- Collection runs in the tab you click from, using `chrome.scripting`.
- Asset downloads are `fetch` calls made by the extension page itself; no third party is involved.
- No analytics, no remote config, no storage. `assets.json` is written only into the zip you asked for.

## Limits & troubleshooting

- **"Browser internal pages cannot be read"** — protected pages block script injection. Use a normal site.
- **Empty page after collecting** — some pages render assets lazily. Scroll the page first, then recollect.
- **A thumbnail is blank** — hotlink protection. The file can still often be fetched, and failed downloads
  are listed in `assets.json`.
- **Fewer colours than expected** — the census samples painted computed styles and CSS literals; colours
  applied dynamically after collection are not included.
- **Interesting fonts look wrong in the specimen** — the specimen uses the declared family name, which
  only renders correctly if that font is already available locally or loaded in the panel.
- **Videos can be large.** Individual files over 160 MB are skipped.
- The archive uses ZIP "store" (no compression) so it is fast and makes no CPU-heavy pass; expect sizes
  close to the sum of the assets.
