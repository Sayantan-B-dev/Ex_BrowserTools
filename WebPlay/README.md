# WebPlay

A playground of page effects in one Chrome extension. Pick a toy from the toolbar popup and it runs
on the current tab. Only one effect runs at a time (radio-style), and reloading the page always
restores it.

## Effects

| Effect | Emoji | What it does |
| --- | --- | --- |
| touchIt | 🫧 | Small elements dodge your cursor; big page sections stay put. |
| bounceIt | 🏀 | Gravity drops the page; pieces scatter and bounce off every edge. Grab and throw any piece. |
| discoMode | 🪩 | Whole-screen random strobes, confetti bursts and emoji flying in from every direction. |
| pixelateIt | 👾 | Turns images and video into chunky pixels. |
| petIt | 🐱 | A little pixel pet that explores the page and reacts to you. |
| ecoMode | 🌿 | Retro green CRT scanlines, flicker, a CO₂ counter and a live page-stats dashboard. |

## Requirements

- A Chromium browser (Chrome, Edge, Brave) with Manifest V3 support.
- Effects load on normal `http(s)` and `file://` pages. Browser pages such as `chrome://extensions`
  cannot be modified.

## Installation

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this `WebPlay` folder (the one containing `manifest.json`).
4. Pin **WebPlay** to the toolbar.

## Usage

1. Open any website.
2. Click the **WebPlay** toolbar icon.
3. Choose an effect from the **Effect** dropdown. It turns on immediately.
4. Tune it with the sliders on the card. Changes save automatically.
5. Press the power button (or pick another effect) to switch off. Reloading also resets the page.

The badge shows **ON** while an effect is running. Settings live in the options page and apply to
every tab.

## File map

| File | Purpose |
| --- | --- |
| `manifest.json` | Manifest V3 declaration, popup, options and permissions |
| `background.js` | Badge state and reset on navigation |
| `shared/effects.js` | Effect metadata: names, accents, defaults and settings controls |
| `shared/ui.js` | Shared renderer for settings controls |
| `content/core.js` | Effect registry, single-active switch, toast, settings and messaging |
| `content/effects/*.js` | One self-registering file per effect |
| `popup/` | Effect picker and quick settings |
| `options/` | Full settings for every effect |

## Adding an effect

1. Add a metadata entry to `shared/effects.js`.
2. Create `content/effects/<id>.js` that calls `WebPlay.registerEffect({ id, enable, disable,
   onSettings })`.
3. That is it. The popup, options page, badge and injection list all read from the metadata.

## Safety

WebPlay only changes the page you enable it on. It makes no network requests, stores just its
settings in `chrome.storage.local`, and every effect undoes its own DOM changes on disable. A reload
is always a clean reset.
