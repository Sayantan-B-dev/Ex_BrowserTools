# ReadAssistent workspace

A small workspace of local-first Chrome extensions. Each extension lives in its own folder and has
its own detailed README covering install steps, settings, usage, limits, and troubleshooting.

## Projects

| Project | Folder | What it does |
| --- | --- | --- |
| SummarizeBuddy | [`SummarizeBuddy/`](SummarizeBuddy/README.md) | Summarizes the page you are reading and lets you chat about it with your own AI provider key. |
| TrackTab | [`TrackTab/`](TrackTab/README.md) | Tracks what you do in the browser: per tab uptime, active time, resources, sites, sessions, and system stats. |
| CollectIt | [`CollectIt/`](CollectIt/README.md) | Collects every image, font, colour, video, 3D asset, and link from the current page into a downloadable gallery. |
| ReadIt | [`ReadIt/`](ReadIt/README.md) | Reads selected text aloud with an on-device Kokoro speech model, with highlighting, speed control, and playback that survives closing the popup. |
| LeadHarvest | [`LeadHarvest/`](LeadHarvest/README.md) | Harvests Google Maps business leads into a clean, de-duplicated CSV/JSON export with phone, website, hours, coordinates, confidence, and anomaly flags. |
| ReadYourBooks | [`ReadYourBooks/`](ReadYourBooks/README.md) | Reads PDF, Word, PowerPoint, Markdown, HTML, text, data and image files in a side panel with local notes, highlights, folders, search, read-aloud and stats. |
| WebPlay | [`WebPlay/`](WebPlay/README.md) | A playground of one-at-a-time page toys: cursor-dodging touchIt, gravity bounceIt, discoMode, pixelateIt, petIt and the retro ecoMode, all in one picker. |

Use this file to find a project. Open the project's own README for full detail.

## Repository layout

```
ReadAssistent/
├── .env                  # your real keys (git-ignored, never commit)
├── README.md             # this workspace overview
├── List.md               # short project list
├── commit.js             # helper that replays the work as small commits
├── SummarizeBuddy/       # AI page summarizer side panel extension
│   ├── README.md         # detailed setup and usage guide
│   └── manifest.json ... # extension source
├── TrackTab/             # browser activity tracker and dashboard extension
│   ├── README.md         # detailed setup and metric guide
│   └── manifest.json ... # extension source
├── CollectIt/            # page asset collector with a downloadable gallery
│   ├── README.md         # detailed usage and export guide
│   └── manifest.json ... # extension source
├── ReadIt/               # local text-to-speech reader for any selection
│   ├── README.md         # detailed usage guide and performance notes
│   ├── manifest.json ... # extension source
│   └── vendor/           # bundled ONNX Runtime and espeak-ng WebAssembly
├── LeadHarvest/          # Google Maps lead harvester and CSV/JSON exporter
│   ├── README.md         # detailed data model and export guide
│   └── manifest.json ... # extension source
├── ReadYourBooks/        # local document reader for the side panel
│   ├── README.md         # usage, formats and storage guide
│   ├── manifest.json ... # extension source
│   └── vendor/           # bundled PDF.js, Mammoth and fflate
└── WebPlay/              # multi-effect page playground (touchIt, bounceIt, ...)
    ├── README.md         # usage, effects and settings guide
    ├── shared/           # effect metadata and shared UI renderer
    ├── content/          # core runtime and one module per effect
    ├── popup/            # effect picker and quick settings
    ├── options/          # full settings for every effect
    └── manifest.json ... # extension source
```

## Install an extension

All extensions install the same way:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the extension folder (`SummarizeBuddy`, `TrackTab`, `CollectIt`, `ReadIt`, `LeadHarvest`, `ReadYourBooks`, or `WebPlay`).
3. Pin the extension to the toolbar.
4. Follow that folder's README to finish setup.

After editing extension files, reload the extension from `chrome://extensions`.

## Browser support

The extensions target Chromium browsers. Brave and other Chromium forks work, with one difference:
Brave does not expose the File System Access API, so TrackTab cannot auto-sync to a file there. It
falls back to browser storage with manual backup and restore. See
[`TrackTab/README.md`](TrackTab/README.md#browser-support).

## Security

- Real API keys are not stored in extension source. They are read from your `.env` at setup time and
  saved to `chrome.storage.local` in your browser profile.
- `.env` is listed in `.gitignore`; keep it out of version control and never paste real keys into
  shared files or screenshots.
- Requests go directly from your browser to the provider you configure. There is no intermediary
  server.
- TrackTab keeps all tracking data on your device and makes no network requests.
- CollectIt reads assets from the tab you click from and fetches them directly in your browser. Nothing is uploaded, and nothing is stored after the panel closes.
- ReadIt renders speech on your device and never sends selected text anywhere. It downloads the Kokoro model and voices from Hugging Face once and caches them locally.
- LeadHarvest reads the Google Maps page you already have open, stores harvested rows in `chrome.storage.local`, and uploads nothing. Google's terms prohibit automated scraping, so use it only for personal research or with explicit authorization, at low volume.
- ReadYourBooks opens files you choose, keeps notes, highlights, folder handles and reading stats on your device, and uploads nothing. Bundled PDF.js, Mammoth and fflate run locally.
- WebPlay only modifies the page you enable an effect on, makes no network requests, and stores just
  its per-effect settings in `chrome.storage.local`. Every effect undoes its own DOM changes when
  switched off, and a reload always restores the page.
