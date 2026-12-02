# ReadIt

Select text on any page and hear it read back in a natural voice, generated **entirely on your
computer**. ReadIt runs the open-weight [Kokoro-82M](https://github.com/hexgrad/kokoro) speech model
in your browser with ONNX Runtime Web — no account, no API key, no per-character billing, and the
text you select is never uploaded anywhere.

Reading keeps going after you close the popup, the current sentence is highlighted in the page, and
playback speed can be changed while it speaks.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `ReadIt/` folder.
3. Pin ReadIt to the toolbar.
4. Open a normal website and select a paragraph (or a whole article).
5. Click the ReadIt icon and press **Read aloud**.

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
| **Pause / Resume** | Stops and restarts audio and generation |
| **■ Stop** | Ends the session and clears the highlight |
| **Voice** | Twelve English voices (US and UK, female and male). Changing voice mid-read re-speaks the current sentence in the new voice |
| **Speed** | 0.75×, 1×, 1.25×, 1.5×, 2× — applied by changing playback rate, not by regenerating audio, so it takes effect immediately |
| **Model** | Switches between the 8-bit and 32-bit models; the download is cached |
| **Follow cursor** | Reads the word under the pointer and speaks each new word as you move the mouse |
| **Delete model** | Removes the downloaded model from disk to free space; it downloads again the next time you read |

### Follow the cursor

Turn on **Follow cursor** and hover over words on the page. ReadIt finds the word under the pointer,
speaks it, and switches to each new word as you move along a line. Moving to a new word cancels the
previous one, so only the word you are pointing at is heard. The model loads once when you enable
it, then hover reading is immediate (subject to the same CPU synthesis speed as normal reading).

The cursor reader and normal selection reading are mutually exclusive: enabling **Follow cursor**
stops the current reading, and pressing **Read aloud** turns the cursor reader off.

### Download once, delete when you need the space

The model is downloaded the first time you read and stored in the browser's Cache API. Every later
session, including after a browser restart, loads from that cache instead of downloading again.

The popup shows the current disk usage and a **Delete model** button. Deleting frees the cached model
(and any voices); nothing else on your computer is touched. The next **Read aloud** or **Follow
cursor** downloads it again, so this is a good way to reclaim about 88 MB (or 311 MB for the
high-precision model) when you are not using ReadIt.

The highlighted sentence follows the audio and the page scrolls to keep it visible. The popup can be
closed at any time: audio continues in an offscreen document. Reopen the popup to see progress and
controls.

## How it works

```
Selection in the page
      │  content script: builds text + sentence offsets, highlights with CSS ::highlight()
      ▼
Popup ──► service worker ──► offscreen document
                                  │  text → IPA phonemes (espeak-ng, WASM)
                                  │  IPA → tokens → Kokoro-82M (ONNX Runtime Web)
                                  │  waveform 24 kHz → WAV → queued <audio>
                                  ▼
                          playback with pause/resume/rate
```

- **`content/content.js`** reads the selection into a string plus a map of character offsets to DOM
  text nodes. The same offsets are later used to highlight the spoken sentence with the CSS Custom
  Highlight API, so the page's DOM is never modified.
- **`tts/text-processor.js`** splits text into sentences (handling abbreviations, decimals, initials
  and ellipses) and keeps each sentence's offsets.
- **`tts/kokoro-engine.js`** downloads and caches the model, tokenizer and voice files, phonemises
  with espeak-ng, and runs inference in chunks of one sentence.
- **`offscreen/audio-player.js`** keeps up to four synthesised sentences buffered and plays them in
  order through one `<audio>` element.
- **`background/service-worker.js`** creates the offscreen document on demand, mirrors state into
  `chrome.storage.session` so a reopened popup can restore the controls, and forwards the current
  sentence index to the page for highlighting.

### Why sentence chunks?

A long article is never handed to the model in one piece. Each sentence is phonemised and synthesised
separately, then queued, so playback can start after the first sentence and memory stays bounded.
Sentences that exceed the model's 510-token limit are split further at word boundaries.

### Measured speed

Measured on a 6-core desktop CPU using single-threaded WebAssembly in Chromium, per sentence:

| Model | Audio generated | Time to generate | Ratio |
| --- | --- | --- | --- |
| Recommended (8-bit) | 3.0 s | 4.5 s | ≈ 1.5× realtime |
| High precision (32-bit) | 3.0 s | 9.1 s | ≈ 3× realtime |

Cached model load is about 1.2 s. Single-threaded WASM is the bottleneck: extension pages are not
cross-origin isolated, so WebAssembly threads (shared memory) are unavailable. Speech is generated
about four sentences ahead, which hides the gap on short selections; on a long article generation is
slower than playback and you will hear pauses between sentences.

## Limits

- **CPU-only (WASM).** WebGPU is not wired up. The quantised model it would accelerate is not a good
  WebGPU match, and extension offscreen documents have no reliable GPU path; this is the obvious next
  optimisation for long-form reading.
- **Long selections may stutter.** See the speed table above — generation is the limit, not playback.
- **English only.** The twelve voices are English; Kokoro supports other languages but ReadIt only
  ships the English phoneme set and voices currently.
- **One-off download.** 88 MB (or 311 MB) on first use; clearing site/extension data means downloading
  again. `unlimitedStorage` is requested so Chrome does not evict the cached model. You can also
  delete it yourself from the popup when you want the space back.
- **Follow cursor is one word at a time.** Each word is synthesised on the CPU, so very fast mouse
  movement skips ahead to the latest word rather than queuing every word in between.
- **Highlight needs the content script.** If you reload the page or navigate while audio is playing,
  speech continues but highlighting stops.
- **Selections only.** ReadIt reads what you select; it does not have an article extractor, so select
  the text you want (Ctrl+A works well on article pages).

## Privacy

- Selected text and hovered words are processed inside the extension's own offscreen document.
  Nothing is sent to a server, and there is no analytics or telemetry.
- The only network requests are model/voice downloads from `huggingface.co` (and its CDN), which are
  cached locally.
- Settings (voice, speed, model) are stored in `chrome.storage.local`; the current reading state lives
  in `chrome.storage.session` and is cleared when the browser restarts.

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
- **Follow cursor does nothing** — reload the page once after installing or updating ReadIt, because
  pages that were already open have no content script. Wait for the popup to say the cursor reader is
  ready; the first enable loads the model.
- **Speech has odd pronunciation** — Kokoro uses espeak-ng phonemisation; unusual names and acronyms
  can be mispronounced.

## Third-party components

| Component | Version | Licence |
| --- | --- | --- |
| `vendor/ort/` — ONNX Runtime Web (WASM build) | 1.31.1 | MIT |
| `vendor/phonemizer.js` — espeak-ng compiled to WebAssembly | 1.2.1 | Apache-2.0 (espeak-ng: GPL-3.0) |
| Kokoro-82M model and voices (downloaded, not bundled) | v1.0 | Apache-2.0 |

The model and voices keep their upstream licences and are not redistributed with this extension.
