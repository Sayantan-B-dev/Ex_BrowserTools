# ReadIt

Select text on any page and hear it read back in a natural voice, generated **entirely on your
computer**. ReadIt runs the open-weight [Kokoro-82M](https://github.com/hexgrad/kokoro) speech model
in your browser with ONNX Runtime Web — no account, no API key, no per-character billing, and the
text you select is never uploaded anywhere.

Reading keeps going after you close the popup, the current part is highlighted in the page, and
playback speed can be changed while it speaks. Speech is streamed in small chunks: audio starts after
a few words while the next chunks are already being prepared. Configurable keyboard shortcuts read a
selection without opening the popup, with only a tiny progress indicator in the corner of the page.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `ReadIt/` folder.
3. Pin ReadIt to the toolbar.
4. Open a normal website and select a paragraph (or a whole article).
5. Click the ReadIt icon and press **Read aloud**, or select text and press **Ctrl+Shift+Y**.

Requires Chrome 116+ (offscreen documents, CSS Custom Highlight API). Chromium browsers such as Edge
and Brave work. Protected pages (`chrome://`, the Web Store, extension pages) cannot be read.

ReadIt injects its content script on demand for pages that were already open when it was installed or
updated. If a page still cannot be read, reload that tab once.

## First run

The first **Read aloud** downloads the speech model from Hugging Face and reports progress in the
popup:

| File | Size |
| --- | --- |
| `model_quantized.onnx` (recommended model) | 88 MB |
| `tokenizer.json` | 3 KB |
| Voice file (one per voice, on demand) | 0.5 MB |

Everything is cached in the browser's Cache API (`readit-kokoro-v1`), so later runs start in about a
second and work offline. The ONNX Runtime WebAssembly runtime (15 MB) is bundled with the extension,
not downloaded at runtime.

You can pick **High precision (32-bit, 311 MB)** instead of the recommended 8-bit model in the popup.
On CPU it is around twice as slow and three and a half times the download; it exists for people who
want maximum fidelity and can accept the waiting.

## Using it

| Control | What it does |
| --- | --- |
| **Read aloud** | Captures the current selection and starts speaking |
| **Read again** | Restarts from the first part and visibly resets the progress bar |
| **Pause / Resume** | Stops and restarts audio and generation |
| **■ Stop** | Ends the session and clears the highlight |
| **Voice** | Twelve English voices (US and UK, female and male). Changing voice mid-read restarts from the current part in the new voice |
| **Speed** | 0.75×, 1×, 1.25×, 1.5×, 2× — applied by changing playback rate, not by regenerating audio, so it takes effect immediately |
| **Model** | Switches between the 8-bit and 32-bit models; the download is cached |
| **Reading rhythm** | Adjust words and characters per chunk, and toggle punctuation pauses. Larger chunks sound more natural; smaller chunks start sooner |
| **Shortcuts** | Configurable page-level hotkeys: read the selection, play/pause, or stop |
| **Activity log** | A rolling, timestamped log of model loads, synthesis timing, playback and errors |
| **Delete model** | Removes the downloaded model from disk to free space; it downloads again the next time you read |

### Shortcuts without opening the popup

Select text on any page and press the **Read selection** shortcut (default **Ctrl+Shift+Y**). The
page highlights the spoken part and shows a tiny status pill in the bottom-right corner with progress
and a stop button. Click the pill to pause or resume. Two more shortcuts are available by default:
**Ctrl+Alt+Y** toggles play/pause and **Ctrl+Alt+X** stops.

Open the popup's **Shortcuts** section and click a shortcut button, then press the combination you
want. Shortcuts require at least Ctrl, Alt or Meta so normal typing is never captured. They are stored
in `chrome.storage.local` and picked up by every open tab immediately.

### Download once, delete when you need the space

The model is downloaded the first time you read and stored in the browser's Cache API. Every later
session, including after a browser restart, loads from that cache instead of downloading again.

The popup shows the current disk usage and a **Delete model** button. Deleting frees the cached model
(and any voices); nothing else on your computer is touched. The next **Read aloud** or shortcut
downloads it again, so this is a good way to reclaim about 88 MB (or 311 MB for the high-precision
model) when you are not using ReadIt.

The highlighted part follows the audio and the page scrolls to keep it visible. The popup can be
closed at any time: audio continues in an offscreen document, and the corner HUD shows progress.
Reopen the popup to see progress, controls and the activity log.

## How it works

```
Selection in the page
      │  content script: builds text + chunk offsets, hotkeys + corner HUD
      ▼
Popup / hotkey ──► service worker ──► offscreen document
                                         │  audio queue (one <audio>)
                                         ▼
                                  dedicated TTS worker
                                         │  text → IPA phonemes (espeak-ng, WASM)
                                         │  IPA → tokens → Kokoro-82M (ONNX Runtime Web)
                                         │  waveform 24 kHz → float samples
                                         ▼
                                  streamed back, enqueued, played
```

- **`content/content.js`** reads the selection into a string plus a map of character offsets to DOM
  text nodes. The same offsets are used to highlight the spoken part with the CSS Custom Highlight API,
  so the page's DOM is never modified. It also owns the configurable hotkeys and the bottom-right HUD.
- **`tts/text-processor.js`** splits text into sentences (handling abbreviations, decimals, initials
  and ellipses), then subdivides sentences into short word chunks while keeping absolute offsets.
- **`offscreen/tts-worker.js`** runs on its own thread: it drives `tts/kokoro-engine.js` to download
  and cache the model, phonemise and run inference. Because inference never touches the offscreen
  document's main thread, audio playback and status messages stay responsive.
- **`offscreen/offscreen.js`** owns the reading session and streams chunks: while chunk N is playing,
  chunks N+1..N+5 are synthesised. It resolves hazards such as pause, stop, voice/model switches and
  worker crashes, and reports detailed state and timings.
- **`offscreen/audio-player.js`** keeps a few short chunks buffered and plays them in order through one
  `<audio>` element, with back-pressure so memory stays bounded.
- **`background/service-worker.js`** creates the offscreen document on demand, accepts hotkey commands
  from the page, mirrors state into `chrome.storage.session`, forwards state to the page HUD, and keeps
  a rolling activity log.

### Why small streamed chunks?

A long article is never handed to the model in one piece, and no single chunk waits for the whole
selection. Chunks are sized from the popup's **Reading rhythm** controls, with a smaller opening chunk
so playback starts quickly. Punctuation pauses are optional and only split after a substantial phrase,
which avoids choppy five-word fragments in comma-heavy text. If one chunk fails, it is logged and
skipped instead of stalling the session.

### Measured speed

Measured on a 6-core desktop CPU using single-threaded WebAssembly in Chromium, per short chunk:

| Model | Audio generated | Time to generate | Ratio |
| --- | --- | --- | --- |
| Recommended (8-bit) | 3.0 s | 4.5 s | ≈ 1.5× realtime |
| High precision (32-bit) | 3.0 s | 9.1 s | ≈ 3× realtime |

Cached model load is about 1.2 s. The manifest opts the extension origin into cross-origin isolation,
so ONNX Runtime can run multi-threaded WebAssembly and use the machine's cores; the table above is the
conservative single-thread baseline. The `session:ready` log entry reports the thread count the
runtime actually obtained. The streaming pipeline keeps about five short chunks buffered, so short
selections start quickly. On a long article with the 8-bit model, generation can still be slower than
playback, and the activity log shows the synthesis/audio ratio for each chunk.

## Limits

- **CPU-only (WASM).** WebGPU is not wired up. The quantised model it would accelerate is not a good
  WebGPU match, and extension offscreen documents have no reliable GPU path; this is the obvious next
  optimisation for long-form reading.
- **Long selections may still pause.** See the speed table above — generation is the limit, not
  playback. The activity log shows where time goes if a session feels slow.
- **English only.** The twelve voices are English; Kokoro supports other languages but ReadIt only
  ships the English phoneme set and voices currently.
- **One-off download.** 88 MB (or 311 MB) on first use; clearing site/extension data means downloading
  again. `unlimitedStorage` is requested so Chrome does not evict the cached model. You can also
  delete it yourself from the popup when you want the space back.
- **Highlight and hotkeys need the content script.** If you reload the page or navigate while audio is
  playing, speech continues but highlighting stops; hotkeys work again after the page reloads.
- **Selections only.** ReadIt reads what you select; it does not have an article extractor, so select
  the text you want (Ctrl+A works well on article pages).

## Privacy

- Selected text is processed inside the extension's own offscreen document and a local worker.
  Nothing is sent to a server, and there is no analytics or telemetry.
- The only network requests are model/voice downloads from `huggingface.co` (and its CDN), which are
  cached locally.
- Settings (voice, speed, model, shortcuts) are stored in `chrome.storage.local`; the current reading
  state and the activity log live in `chrome.storage.session` and are cleared when the browser
  restarts. Log entries contain short text previews, not full page content.

## Troubleshooting

- **"Nothing selected"** — select text first, then click the toolbar icon. Clicking the page clears
  the selection, so select again if needed.
- **"This page cannot be read"** — browser-internal pages block content scripts. Use a normal site.
- **Extension icon does nothing / no selection found after installing** — reload the tab so the
  content script is injected.
- **Download fails** — the model is fetched from `huggingface.co`. Check connectivity or a proxy that
  allows it, then press **Read aloud** again; partial downloads are not cached.
- **No sound** — check the site is not muted and that Chrome is allowed to play audio. ReadIt outputs
  through the offscreen document, so tab muting does not apply, but system audio does.
- **Shortcut does nothing** — reload the page once after installing or updating ReadIt, because pages
  that were already open have no content script. The shortcut only fires on normal web pages, and the
  selection must still be highlighted when you press it.
- **Reading feels slow** — open the popup's **Activity log**. It shows model load time, per-chunk
  synthesis time and the audio duration, so you can see whether generation or playback is the limit.
- **Speech has odd pronunciation** — Kokoro uses espeak-ng phonemisation; unusual names and acronyms
  can be mispronounced.

## Third-party components

| Component | Version | Licence |
| --- | --- | --- |
| `vendor/ort/` — ONNX Runtime Web (WASM build) | 1.31.1 | MIT |
| `vendor/phonemizer.js` — espeak-ng compiled to WebAssembly | 1.2.1 | Apache-2.0 (espeak-ng: GPL-3.0) |
| Kokoro-82M model and voices (downloaded, not bundled) | v1.0 | Apache-2.0 |

The model and voices keep their upstream licences and are not redistributed with this extension.
