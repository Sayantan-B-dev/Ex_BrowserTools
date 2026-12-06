# TrackTab

TrackTab is a local Chrome extension that monitors your open tabs and stores the data in a single JSON file that you control. It is part of the ReadAssistent workspace; see [the workspace README](../README.md) for the other extensions.

It tracks per tab uptime, active time, resource counts, transfer and decoded bytes, page-reported JS heap, network type, and origin storage. It also tracks per site totals, visit counts, recent sessions, system wide CPU, memory and disks, plus live browser and hardware facts.

The live diagnostics panel reports current values only:

- Built-in browser AI model availability, including whether each exposed model is ready on-device, downloadable, downloading, or unavailable.
- WebGPU and adapter identity when the browser exposes it.
- CPU, system memory, disks, screen, device-memory hint, logical cores, platform, architecture, languages, timezone, and user agent.
- Network online state, effective connection type, downlink, RTT, and save-data flag.
- Origin storage usage/quota, usage details, persistence, and attached disk capacity.
- Permission states, available media devices, and battery state when exposed.
- TrackTab version, platform info, idle state, and cross-origin isolation.

## Install

1. Open `chrome://extensions`.
2. Turn on Developer mode.
3. Click Load unpacked and select the `TrackTab` folder.
4. Pin the extension to the toolbar.

## Use

- Click the TrackTab icon to see a quick summary and the tracking switch.
- Turn the switch off to pause collection. Existing data is kept.
- Click Dashboard to open the full view.

The dashboard has these sections:

- Summary cards for open tabs, sites, active time, uptime, fresh scans, system CPU, memory, JS heap, network, and origin storage.
- A live browser and hardware panel with a manual Re-scan action.
- A donut chart of time by site.
- A bar chart of active time by tab.
- A tabs table with per tab resources, transfer bytes, images, streams, origin storage, scan freshness, and actions.
- A sites table with totals and actions.
- Recent sessions with a date when the session is not from today.
- TrackTab own stats at the very bottom, including fresh and stale scan counts.

Active time only counts the tab you are actually watching. A tab counts as watched when it is the active tab, its window is focused, and the system is not idle. Uptime is counted from each tab's own open/scan timestamp, so a newly opened tab cannot inherit a full previous interval.

## Database file

TrackTab saves a hot copy in `chrome.storage.local` and can mirror it to `C:\Users\Virus404\Documents\tracktab.txt` as the primary database.

Because Chrome extensions cannot silently write to an absolute path, you choose the file once:

1. Open the dashboard.
2. Click Link file.
3. Choose the Documents folder and name the file `tracktab.txt`.

After that, the file handle is stored in IndexedDB and the dashboard writes the JSON state to the file every 30 seconds and after changes.

Other database actions:

- Open file: pick an existing `tracktab.txt` or JSON file and merge it.
- Reload from file: read the linked file again and merge newer values.
- Save now: write the current state immediately.
- Unlink: forget the file handle. Browser storage keeps working.
- Export JSON: download a copy.
- Import JSON: merge a previously exported file.
- Clear all: delete all tracked data.

If Chrome asks for permission again, click Reconnect.

## Browser support

File sync uses the File System Access API, which Brave and some Chromium forks do not expose. The
dashboard checks for it at startup and switches to a browser storage mode instead of showing an
error:

- The Link file, Reconnect, Reload from file, and Unlink buttons are hidden.
- Open file becomes Load backup and opens the normal file picker to merge a saved copy.
- Save now becomes Download copy and downloads the current database from browser storage.
- The status line explains that auto sync to a file is unavailable.

Tracking, history, and the dashboard keep working in this mode. Back up with Download copy and
restore with Load backup, or use Export JSON and Import JSON. Chrome and other Chromium browsers
with the File System Access API keep the full linked-file behavior.

The file is plain JSON with a version, timestamps, settings, a `tabs` map, a `domains` map, a `sessions` array, system stats, and extension stats.

## Fresh data rules

TrackTab separates historical records from live metrics so old numbers are never presented as current:

- A page scan is fresh only when the tab is open, the scan succeeded, the scan is no more than 10 minutes old, and the scanned URL still matches the tab URL.
- Live summary cards use only fresh open-tab scans. Closed tabs and stale scans stay in the tabs table but are marked stale or archived and excluded from live totals.
- Origin storage is deduplicated by origin. Two tabs on the same origin do not double-count the same storage bucket.
- System CPU, memory, and disk values show their sample age. CPU usage is `n/a` until two samples exist and is clamped to 0-100%.
- Closed tabs older than 7 days and sessions older than 30 days are pruned. Re-importing a file reconciles imported open/closed state with the tabs that are actually open now.
- Uptime uses each tab's own last tick timestamp, and active time uses one active-since timestamp, so tab switches and newly opened tabs do not gain phantom time.

## Metric limits

Chrome does not expose full per tab process memory or per tab CPU to extensions on Windows. TrackTab reports what is available:

- Page JS heap via `performance.memory` when the page exposes it.
- Resource counts, transfer and decoded bytes via the Resource Timing API.
- Image and stream counts from resource entries and DOM queries.
- Network type via `navigator.connection`.
- Origin storage via `navigator.storage.estimate()`, including usage details when Chrome exposes them.
- Event loop lag as a light responsiveness proxy.
- System wide CPU, memory, and disks via `chrome.system.cpu`, `chrome.system.memory`, and `chrome.system.storage`.
- Browser and hardware facts from `navigator`, `navigator.userAgentData`, WebGPU, `navigator.permissions`, `navigator.mediaDevices`, and `chrome.runtime.getPlatformInfo`.

Built-in AI rows call the browser's availability API only. Chrome exposes whether a model is ready, downloadable, downloading, or unavailable; it does not expose arbitrary model files or download caches to extensions. TrackTab therefore never claims a model file exists just because a site or browser may have cached one.

Pages with restricted URLs, such as `chrome://` pages, cannot be scanned and are marked as restricted. Some browser facts are unavailable on non-Chromium browsers or require permissions; they show `n/a` or `not exposed` instead of guesses.

## Privacy

Everything stays on your device. TrackTab makes no network requests and sends no data anywhere.

## Low overhead

Updates are event driven. A 1 minute alarm advances uptime and active time. A 5 minute alarm scans page resources. Ticks use a 15 second timer while the service worker is awake. The dashboard refreshes its view every 15 seconds and writes the database file at most every 30 seconds.

## Files

- `manifest.json`: extension manifest.
- `background.js`: tracking state, alarms, real elapsed-time accounting, metric collection, freshness fields, and message handling.
- `diagnostics.js`: live browser, hardware, storage, permissions, media, battery, and built-in AI capability probes.
- `popup.html`, `popup.css`, `popup.js`: quick view, on/off switch, and live AI/GPU/battery/storage/freshness summary.
- `dashboard.html`, `dashboard.css`, `dashboard.js`: full dashboard, diagnostics panel, stale/fresh handling, file database sync, and the browser storage fallback.
- `utils.js`: shared formatting and freshness helpers.
