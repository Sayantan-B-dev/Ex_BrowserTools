# touchIt

A fun Chrome extension that makes every element on the page run away from your cursor. Turn it on
and the whole website turns into a chaotic, unclickable playground. Turn it off (or reload the page)
and everything snaps back to normal.

## Features

- One click on the toolbar icon enables cursor repulsion on the current tab.
- Every element within reach is pushed away from the pointer, then springs back when you move on.
- Clicking, text selection and hover behaviour are disabled while it is on, so nothing works until
  you stop it.
- A **Repulsion** slider in the settings controls how far elements fly (0 = off, 100 = maximum chaos).
- Per-tab and in-memory: it only affects the tab you enabled it on, and it never survives a reload.
- No network requests, no tracking, no data leaves your browser.

## Requirements

- A Chromium browser (Chrome, Edge, Brave) with Manifest V3 support.
- Extension pages load on normal `http(s)` and `file://` pages. Browser pages such as
  `chrome://extensions` cannot be modified.

## Installation

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this `touchIt` folder (the one containing `manifest.json`).
4. Pin **touchIt** to the toolbar.

## Usage

1. Open any website.
2. Click the **touchIt** toolbar icon. The badge changes to **ON**.
3. Move the mouse. Elements dodge the cursor, and clicking or selecting no longer works.
4. Click the toolbar icon again to turn it off. Reloading the page (Ctrl+R) also restores it.

The tooltip on the toolbar icon shows whether the current tab is on or off.

## Settings

Right-click the toolbar icon and choose **Options**, or open
`chrome://extensions` → touchIt → **Details** → **Extension options**.

- **Repulsion** (0-100): how far elements are pushed. The change saves automatically and applies
  live to pages where touchIt is already running.

The setting only controls strength. The reach is fixed at roughly 240 pixels around the cursor.

## How it works

- Clicking the toolbar icon injects `content.js` into the active tab using `activeTab` + `scripting`.
- The content script finds visible elements, caches their centre points, and on every pointer move
  applies a springy `translate` offset away from the cursor inside the repulsion radius.
- A small stylesheet disables `pointer-events` and text selection for the duration.
- Turning it off clears every inline `translate`, removes the listener and stylesheet, and deletes
  the badge. Because state lives only in the page, a reload is always a clean reset.

## File map

| File | Purpose |
| --- | --- |
| `manifest.json` | Manifest V3 declaration, permissions and options page |
| `background.js` | Toolbar click handling, script injection and badge state |
| `content.js` | The repulsion engine and enable/disable logic |
| `options.html/.css/.js` | Repulsion slider and short instructions |

## Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| Nothing happens on a site | Chrome blocks script injection on `chrome://`, the Web Store and some built-in pages. Try a normal website. |
| Badge says ON but nothing moves | Reload the page, then click the icon once to re-enable. |
| The site still looks broken after turning it off | Reload the page. Everything is inline, so a refresh guarantees a clean slate. |
| Repulsion feels too strong | Lower **Repulsion** in Options; it applies immediately. |

## Safety

touchIt is deliberately disruptive. It disables clicking and selection on the active tab until you
turn it off or reload. It does not change any files, make network requests, or store any browsing
data. Settings are kept in `chrome.storage.local`.
