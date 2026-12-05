# LeadHarvest

A local-first Chrome side-panel extension that harvests business leads from Google Maps search
results. It scrolls the results feed, reads each card, optionally opens every listing to enrich it
with contact and hours data, then exports a clean, de-duplicated CSV or JSON file that is ready for
a spreadsheet, CRM, or data warehouse.

No build step. No server. No uploads. Everything runs in your browser and stays in
`chrome.storage.local` until you export or clear it.

## Contents

- [What it collects](#what-it-collects)
- [Install](#install)
- [Quick start](#quick-start)
- [Architecture](#architecture)
- [Messaging protocol](#messaging-protocol)
- [How it works](#how-it-works)
- [Selector reference](#selector-reference)
- [Settings](#settings)
- [Data quality pipeline](#data-quality-pipeline)
- [ETL reference](#etl-reference)
- [Export columns](#export-columns)
- [Example record](#example-record)
- [Loading into a warehouse](#loading-into-a-warehouse)
- [Limits and best practices](#limits-and-best-practices)
- [Troubleshooting](#troubleshooting)
- [Verification checklist](#verification-checklist)
- [FAQ](#faq)
- [Privacy and terms](#privacy-and-terms)
- [Files](#files)
- [Development](#development)
- [Extending](#extending)

## What it collects

For every business it can find:

- Name, primary category, and all visible categories
- Rating and review count
- Open/closed status and today's hours
- Full weekly hours (when enriched)
- Phone number, plus normalized E.164 and digits-only variants
- Website, address, plus code, and price level
- Visible service attributes (delivery, in-store shopping, accessibility, etc.)
- Snippet/description text
- Latitude, longitude, Google place ID, feature ID, and Maps URL
- The search query, confidence score, anomaly flags, provenance, and scrape timestamp

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `LeadHarvest/` folder.
3. Pin the extension to the toolbar.
4. Open a Google Maps search results page (for example `cloth store in kolkata`) and click the
   LeadHarvest icon to open the side panel.

Chrome 116 or newer is required for the side panel API.

After reloading the extension from `chrome://extensions`, reload any open Google Maps tab. Chrome
does not re-inject content scripts into tabs that were already open, so a reloaded extension can
otherwise keep talking to an older content script. The panel detects this version mismatch and asks
you to reload the tab.

## Quick start

1. Search Google Maps for a term that produces a results list.
2. Open the LeadHarvest side panel.
3. Check the connection badge: it should say **Feed detected**.
4. Press **Scan results**. The page scrolls automatically and rows appear in the table.
5. Press **Enrich all** (or select specific rows and press **Enrich selected**) to open each listing
   and fill in website, full hours, plus code, price level, and other detail-pane fields.
6. Filter, sort, and inspect rows in the drawer.
7. Export **CSV**, **JSON**, or **Copy CSV**.

If the current tab is not on a Maps results page, type a query and press **Open search**. The
extension opens the search in the current Maps tab, waits for the feed, and reconnects.

## Architecture

LeadHarvest has three extension contexts plus one shared library:

```
Google Maps tab                         Chrome side panel
┌──────────────────────────┐            ┌──────────────────────────┐
│ content.js               │  LH_EVENT  │ sidepanel.js             │
│  - find/scroll feed      │ ─────────► │  - connection state      │
│  - parse result cards    │            │  - ingest + merge rows   │
│  - open/close details    │ ◄───────── │  - table, drawer, filters│
│  - extract detail fields │  LH_START  │  - CSV/JSON export       │
│  - in-memory state       │  LH_ENRICH │  - session persistence   │
└────────────┬─────────────┘            └────────────┬─────────────┘
             │                                       │
             └──────────────┬────────────────────────┘
                            │
                    ┌───────▼────────┐
                    │ shared.js      │
                    │ ETL + exports  │
                    └───────┬────────┘
                            │
                    ┌───────▼────────┐
                    │ background.js  │
                    │ side panel +   │
                    │ context menu   │
                    └────────────────┘
```

- `shared.js` is loaded in both the Maps tab and the side panel. It has no DOM or Chrome API
  dependencies, so the same normalization, merge, and export code runs in both places.
- `content.js` owns the live page interaction and the authoritative in-memory row map for the tab.
- `sidepanel.js` owns the visible session, filters, selection, drawer, and export. It merges rows
  from content events with rows restored from `chrome.storage.local`.
- `background.js` only wires the toolbar action, side panel behavior, and context menu.

Data flow for a single lead:

1. `content.js` reads a result card.
2. `shared.js` normalizes it (`normalizePlace`) and computes anomalies, confidence, and dedupe key.
3. The content script finds an existing row (`findPlaceKey`), merges (`mergePlace`), and emits
   `LH_EVENT` / `row`.
4. `sidepanel.js` ingests the row, merges again against its saved session, and schedules a render.
5. Enrichment repeats the process with `source: "detail"`, so the merged row gains detail fields.

The double merge is deliberate: the content script dedupes within the live tab, and the side panel
dedupes across tab reloads and restored sessions.

## Messaging protocol

All messages are sent with `chrome.tabs.sendMessage` from the panel, except events, which the
content script sends with `chrome.runtime.sendMessage`.

| Message | Direction | Purpose |
| --- | --- | --- |
| `LH_PING` | panel → content | Connection check. Returns `ok`, `version`, `isMaps`, `hasFeed`, `running`, `enriching`, `found`, `phase`, `searchQuery`. |
| `LH_GET_STATE` | panel → content | Full snapshot: `version`, `places`, `running`, `enriching`, `phase`, `searchQuery`, `log`, `options`. |
| `LH_START` | panel → content | Start a quick scan with `options` (`maxResults`, `delay`, `autoScroll`, `enrichWhileScanning`, `reset`, `query`). |
| `LH_STOP` | panel → content | Ask the current scan or enrichment to stop after the current step. |
| `LH_ENRICH` | panel → content | Enrich `places` (array) or `targets` (`"all"` or keys). |
| `LH_EVENT` | content → panel | Stream of `ready`, `row`, `progress`, `log`, `done`, and `error` events. |

Event payloads:

| Event | Data |
| --- | --- |
| `ready` | `{ url }` |
| `row` | A fully normalized place record. |
| `progress` | `{ phase, found, enriched, running, enriching, searchQuery, elapsedMs }` |
| `log` | `{ level, message, at }` |
| `done` | `{ phase, count, stopped }` |
| `error` | `{ message }` |

The panel ignores events from tabs other than the one it is currently connected to. If the panel is
closed and reopened, it reconnects with `LH_PING` and pulls the current state with `LH_GET_STATE`.

The panel also compares the content script `version` to its expected version. If a Maps tab is still
running an older injected script after an extension reload, the panel shows **Reload Maps tab**
instead of starting a scan against stale code.

## How it works

### Quick scan

The content script finds the Maps results feed (`div[role="feed"]`), parses each result card, and
scrolls the feed in steps. It stops when it reaches the configured maximum, the end of the list, or
when several scrolls produce no new leads. Card data is normalized immediately, so rows are usable
before enrichment.

### Enrichment

Enrichment re-finds each listing in the feed, opens it, waits for the detail pane to match the
listing name, expands the hours table if needed, extracts the detail fields, and closes the pane.
Failures are recorded instead of aborting the run. A failed row is marked `enriched=true` with an
`enrich_error` so it is not retried automatically; select it and use **Enrich selected** to retry.

Both stages use randomized delays (0.75x to 1.25x of the configured delay) to stay gentle on the
page.

## Selector reference

Google Maps is a single-page app with obfuscated class names. LeadHarvest keeps every selector in
one place at the top of `content.js`:

| Key | Selector | Used for |
| --- | --- | --- |
| `feed` | `div[role="feed"]` | Results list container and scroll target |
| `article` | `div[role="article"]` | One result card |
| `placeLink` | `a[href*="/maps/place/"]` | Listing URL and detail trigger |
| `name` | `.qBF1Pd, .fontHeadlineSmall, [class*='fontHeadlineSmall']` | Card business name |
| `rating` | `.MW4etd` | Card rating |
| `reviews` | `.UY7F9` | Card review count |
| `block` | `.W4Efsd` | Category/address/status text blocks |
| `services` | `.dc6iWb, .qty3Ue` | Service attribute labels |
| `snippet` | `.lRw1J, .OA1n8, .MyEned` | Snippet/description |
| `detailName` | `.fontHeadlineLarge, div[role="main"] h1, h1` | Detail pane heading |
| `detailAddress` | `[data-item-id="address"]` | Detail address |
| `detailWebsite` | `a[data-item-id="authority"]` | Detail website |
| `detailPhone` | `[data-item-id^="phone:tel:"], a[href^="tel:"]` | Detail phone |
| `detailPlusCode` | `[data-item-id="oloc"]` | Plus code |
| `detailHours` | `[data-item-id="oh"]` | Hours block |
| `detailPrice` | `[aria-label*="Price"], .mgr77e` | Price level |
| `backButton` | `button[aria-label="Back"], button[aria-label="Close"], button[jsaction*="back"], button[jsaction*="close"]` | Close the detail pane |

The detail loader does not trust the URL alone. It waits for the detail heading to be similar to the
card name and for at least one of address, website, or hours to exist. This prevents enriching the
wrong listing when Maps keeps a previous detail pane open.

If Google changes the DOM:

1. Open DevTools on a Maps results page.
2. Inspect a result card and the detail pane.
3. Update the matching value in `SEL`.
4. Reload the extension from `chrome://extensions`.
5. Run a small scan and one enrichment to confirm.

Only change the selectors, not the parser shape, if you can avoid it. The ETL and exports expect the
raw record shape produced by `parseCard` and `extractDetail`.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Max results | 120 | Stop after this many unique leads. `0` means no explicit cap. |
| Delay | 1200 ms | Base pause between scrolls and detail opens. The actual delay is randomized. |
| Auto-scroll | on | Scroll the results feed while scanning. Turn off to harvest only visible cards. |
| Enrich while scanning | off | Run detail enrichment automatically after the quick scan. |
| Keep existing rows | off | When off, a new scan clears the previous session first. |
| Quality filter | All leads | Filter by enrichment state, phone, website, anomalies, or confidence. |

Settings and the current row set are saved to `chrome.storage.local` and restored when the panel is
reopened. Use **Clear data** to remove the saved session.

## Data quality pipeline

All records pass through the same deterministic ETL in `shared.js`. The same input always produces
the same normalized output.

### Normalization

- Whitespace, zero-width characters, control characters, and separators are cleaned.
- Ratings are clamped to a 0-5 scale and rounded to one decimal.
- Review counts understand `1.2K`, `3M`, and `1.5 lakh`.
- Phones are normalized to a display form, digits-only form, and E.164 when the country can be
  inferred from the address, website, or name. The E.164 conversion is a heuristic, not a carrier
  lookup.
- Websites are resolved to absolute URLs, restricted to `http(s)`, stripped of fragments, and
  Google redirect URLs are unwrapped when possible.
- Statuses become `open`, `open_24h`, `closed`, `closes_soon`, `opens_soon`, or `unknown`.
- Weekly hours are normalized to `Monday` through `Sunday`, and missing days are left blank rather
  than invented.
- Addresses are normalized without destroying suite or floor text.
- Duplicate services and categories are removed while preserving order.

### Anomaly flags

Each row carries an `anomalies` array. Possible flags:

`missing_name`, `missing_category`, `missing_address`, `address_truncated`, `missing_rating`,
`missing_reviews`, `suspicious_rating`, `zero_reviews`, `missing_hours`, `missing_contact`,
`missing_phone`, `missing_website`, `suspicious_phone`, `invalid_website`, `missing_coordinates`,
`invalid_latitude`, `invalid_longitude`, `missing_place_id`, `unknown_status`, `name_too_long`,
`address_too_long`.

Use the **Has anomalies** quality filter to review incomplete records before exporting.

### Confidence score

A 0-100 weighted score based on field coverage:

| Field | Weight |
| --- | --- |
| Name | 18 |
| Address | 14 |
| Rating | 12 |
| Reviews | 10 |
| Phone | 12 |
| Website | 12 |
| Category | 8 |
| Hours | 6 |
| Coordinates | 5 |
| Place ID | 3 |

A quick-scan row without contact details usually lands in the 60s. A fully enriched row with phone,
website, hours, and coordinates lands near 100.

### De-duplication and merging

Rows are keyed in this order:

1. `pid:<placeId>` when a place ID is available.
2. `pid:<placeId>` parsed from the Maps URL.
3. `url:<mapsUrl>` for a place URL without an extractable ID.
4. `name:<lowercased name>|<lowercased address>` as a last resort.

Records with neither a name nor an address are dropped. When two records share a key they are
merged:

- Enriched/detail data wins over quick-scan data.
- The longer, more complete address wins.
- The higher review count wins.
- Services, categories, and weekly hours are unioned.
- Missing fields are filled from the other record.
- The earliest `scraped_at` is kept.
- Provenance precedence is `detail` > `detail-error` > `panel` > `quick`.
- A successful detail pass clears an older enrichment error.

### Merge examples

| Situation | Result |
| --- | --- |
| Quick row has phone, detail row has website | Merged row keeps the phone and gains the website. |
| Quick row has a truncated address ending in `…` | Detail row's longer address wins and the truncation flag disappears. |
| Quick row has 74 reviews, detail row has 74 | The higher count is kept. |
| Detail row failed after a quick row succeeded | Phone, address, and other quick fields survive; `enrich_error` is recorded. |
| A later detail row succeeds after a failure | `enrich_error` is cleared and `source` returns to `detail`. |
| A row has no place ID but another row has the same name and address | The rows merge under the place-ID key. |

## ETL reference

`shared.js` exposes a single `globalThis.LeadHarvestETL` object. The important functions:

| Function | Purpose |
| --- | --- |
| `cleanText`, `cleanLine` | Remove zero-width/control characters, normalize whitespace and newlines. |
| `cleanName` | Strip visited/saved suffixes, collapse separator noise, keep the real business name. |
| `stripPrefix` | Remove labels such as `Address:`, `Phone:`, `Plus code:`, `Price:`. |
| `normalizePlace` | The main entry point. Normalizes every field, derives status/hours, computes anomalies, confidence, and dedupe key. |
| `normalizeCategory`, `normalizeCategories` | Split and de-duplicate category text. |
| `normalizeAddress` | Clean separators, whitespace, and address labels. |
| `normalizeRating`, `normalizeReviews` | Parse ratings and counts, including `K`, `M`, and `lakh`. |
| `normalizePhone` | Produce display, digits-only, and best-effort E.164 forms. |
| `normalizeStatus`, `canonicalStatus` | Map raw status text to canonical status values. |
| `todayHoursFromStatus` | Extract the hours portion of a status line such as `Closed · Opens 11 am Sat`. |
| `normalizeWeeklyHours`, `normalizeDay`, `weeklyHoursToString` | Parse weekly hours from arrays, objects, tables, or text. |
| `normalizeUrl`, `normalizeWebsite` | Resolve absolute URLs, restrict to HTTP(S), unwrap Google redirects. |
| `normalizeServices`, `normalizeSnippet` | Clean service labels and description text. |
| `parseCoords` | Extract latitude/longitude from Maps URLs. |
| `parsePlaceId` | Extract Google place/feature IDs from URLs. |
| `parseSearchQuery` | Best-effort query extraction from Maps URLs. |
| `slugify` | Safe export filename fragment. |
| `dedupeKey` | Stable key: place ID, place URL, or name + address. |
| `detectAnomalies` | Return the anomaly flag list. |
| `confidenceScore` | Return the 0-100 coverage score. |
| `mergePlace` | Merge two normalized records with the rules above. |
| `findPlaceKey` | Find an existing map key for an incoming record, including cross-key matches. |
| `dedupePlaces` | Normalize, merge, and dedupe an arbitrary array. |
| `csvEscape`, `toCSV`, `toJSON` | Serialize normalized rows for export. |
| `summarize` | Totals, average confidence, contact coverage, and anomaly counts for the stats bar. |

All functions are deterministic and idempotent. Calling `normalizePlace` twice on the same input
returns the same record, apart from the first-capture timestamp.

## Export columns

CSV columns (UTF-8 with BOM, CRLF line endings, quoted when needed):

| Column | Notes |
| --- | --- |
| `name` | Business name |
| `category` | Primary category |
| `categories` | Semicolon-separated categories |
| `rating` | 0-5, one decimal |
| `reviews` | Integer review count |
| `status` | Canonical status |
| `status_text` | Raw status line from Maps |
| `today_hours` | Today's hours as shown on the card/detail pane |
| `weekly_hours` | `Monday: 11 am-9 pm; ...` |
| `phone` | Display form |
| `phone_e164` | Best-effort E.164 form |
| `phone_digits` | Digits only |
| `website` | Absolute URL |
| `address` | Normalized address |
| `plus_code` | Google plus code |
| `price_level` | Price symbol or range |
| `services` | Semicolon-separated service attributes |
| `snippet` | Description/editorial snippet |
| `latitude` | Decimal degrees |
| `longitude` | Decimal degrees |
| `place_id` | Google place ID |
| `feature_id` | Google feature ID when available |
| `maps_url` | Listing URL |
| `search_query` | Query that produced the row |
| `confidence` | 0-100 score |
| `anomalies` | Semicolon-separated flags |
| `enriched` | `true`/`false` |
| `source` | `quick`, `detail`, `detail-error`, or `panel` |
| `enrich_error` | Failure message, if any |
| `scraped_at` | ISO timestamp of first capture |

If any rows are selected, export uses the selection. Otherwise it exports every row.

## Example record

A CSV row can look like this (wrapped here for readability; the real file is one line per lead):

```csv
Pooja Garment,Clothing store,Clothing store,4.8,74,closed,Closed ⋅ Opens 11 am Sat,Opens 11 am Sat,Monday: 11 am–9 pm; Tuesday: 11 am–9 pm; Wednesday: 11 am–9 pm; Thursday: 11 am–9 pm; Friday: 11 am–9 pm; Saturday: 11 am–9 pm; Sunday: Closed,098310 90433,+919831090433,09831090433,https://example.com/pooja,"1st Floor, 23, Rabindra Sarani, Barabazar Market, Kolkata, West Bengal 700007, India",H9J3+H5 Kolkata,₹₹,In-store shopping; Delivery,Clothing store,22.578,88.352,0x39f882dbe1e8c1a3:0x1234abcd,0x39f882dbe1e8c1a3:0x1234abcd,https://www.google.com/maps/place/Pooja+Garment/...,cloth store in kolkata,100,,true,detail,,2026-12-04T10:15:00.000Z
```

The JSON export contains the full normalized object, including fields that are not separate CSV
columns:

```json
{
  "placeId": "0x39f882dbe1e8c1a3:0x1234abcd",
  "featureId": "0x39f882dbe1e8c1a3:0x1234abcd",
  "name": "Pooja Garment",
  "category": "Clothing store",
  "categories": ["Clothing store"],
  "rating": 4.8,
  "reviews": 74,
  "status": "closed",
  "statusText": "Closed ⋅ Opens 11 am Sat",
  "todayHours": "Opens 11 am Sat",
  "weeklyHours": {
    "Monday": "11 am–9 pm",
    "Tuesday": "11 am–9 pm",
    "Wednesday": "11 am–9 pm",
    "Thursday": "11 am–9 pm",
    "Friday": "11 am–9 pm",
    "Saturday": "11 am–9 pm",
    "Sunday": "Closed"
  },
  "weeklyHoursText": "Monday: 11 am–9 pm; ...; Sunday: Closed",
  "phone": "098310 90433",
  "phoneE164": "+919831090433",
  "phoneDigits": "09831090433",
  "website": "https://example.com/pooja",
  "address": "1st Floor, 23, Rabindra Sarani, Barabazar Market, Kolkata, West Bengal 700007, India",
  "plusCode": "H9J3+H5 Kolkata",
  "priceLevel": "₹₹",
  "services": ["In-store shopping", "Delivery"],
  "snippet": "Clothing store",
  "latitude": 22.578,
  "longitude": 88.352,
  "mapsUrl": "https://www.google.com/maps/place/Pooja+Garment/...",
  "searchQuery": "cloth store in kolkata",
  "enriched": true,
  "enrichError": "",
  "source": "detail",
  "scrapedAt": "2026-12-04T10:15:00.000Z",
  "anomalies": [],
  "confidence": 100,
  "dedupeKey": "pid:0x39f882dbe1e8c1a3:0x1234abcd"
}
```

## Loading into a warehouse

- The CSV is UTF-8 with a BOM and CRLF line endings, so Excel opens it without mangling non-ASCII
  text. Strip the BOM if your loader does not handle it.
- Use `place_id` as the primary key when it is present. Fall back to `maps_url`, then to a
  normalized `name + address` pair.
- `rating` and `latitude`/`longitude` are floats, `reviews` and `confidence` are integers,
  `enriched` is `true`/`false` text, and `scraped_at` is ISO-8601.
- `categories`, `services`, and `anomalies` are semicolon-separated. Split them into arrays in the
  loader if your warehouse prefers array columns.
- Keep `source` and `enrich_error` for lineage. A row with `source = detail-error` and a non-empty
  `enrich_error` is usable but incomplete.
- The export is a snapshot. Re-running a scan merges within the panel, but each export file is a
  point-in-time capture. Use `place_id` + `scraped_at` if you need to track changes over time.
- Treat the phone fields as best-effort. `phone_e164` may be empty when the country cannot be
  inferred; `phone_digits` is the safest value to join on within a single country.

## Limits and best practices

- Google Maps changes its DOM regularly. Card and detail selectors live in `content.js` under `SEL`;
  update them if fields stop appearing.
- Keep the volume modest. The extension randomizes delays, but Google can still show a CAPTCHA or
  consent screen. Complete it manually, then retry.
- Quick scan only sees what the results feed renders. Enrichment is what fills website, full hours,
  plus code, price level, and exact coordinates.
- E.164 inference is heuristic. Verify phone numbers before dialing or importing into a CRM.
- Weekly hours reflect what Maps displays at capture time, including holidays and temporary changes.
- The content script keeps its in-memory state if the side panel is closed. Reopen the panel and it
  syncs via `LH_GET_STATE`. Reloading the Maps tab clears that in-memory state; the panel's saved
  session remains until you clear it.
- Exports are generated locally. Nothing is uploaded.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "No results feed found" | Make sure you are on a search results list, not a single place page. Use **Open search**. |
| "Reload Maps tab" | The extension was loaded after the tab opened, or the tab is running an older content script. Reload the Maps tab, then press **Use current page**. |
| "findExistingKey is not defined" or fields behave like an old build | The Maps tab is running a stale content script. Reload the extension, then reload the Maps tab. |
| CAPTCHA or consent screen | Complete it in the tab, then retry. |
| "Detail pane did not load" | Increase the delay, reduce max results, or retry the affected rows with **Enrich selected**. |
| Missing website or hours | Run enrichment; quick scan only reads card data. |
| Duplicate-looking rows | Check the drawer's dedupe key. If a place ID was missing, rows fall back to name + address. |
| Side panel will not open | Chrome 116+ is required. Click the toolbar icon, or reload the extension. |

## Verification checklist

Use this after changing the extension or before sharing a build:

1. Reload the extension from `chrome://extensions` with no errors.
2. Open a Maps search results page and confirm the badge says **Feed detected**.
3. Scan 5 leads with auto-scroll on. Confirm rows appear and the count stops at 5.
4. Enrich one row. Confirm the drawer gains website, full hours, plus code, and coordinates.
5. Enrich a row twice. Confirm the row count does not increase and no duplicate appears.
6. Filter by **Has anomalies**, **Has phone**, and **Enrichment failed**.
7. Export CSV. Open it in a spreadsheet and confirm the header, BOM, and quoting.
8. Export JSON. Confirm it parses and includes `dedupeKey` and `weeklyHours`.
9. Close the side panel, reopen it, and confirm the session is restored.
10. Navigate to a non-Maps tab. Confirm the panel shows **Open Google Maps** and does not keep a
    stale running state.

## FAQ

**Does it work on regional Google domains?**
Yes. The manifest covers `google.com`, `google.co.in`, `google.co.uk`, `google.ca`,
`google.com.au`, `google.de`, `google.fr`, `google.es`, `google.it`, `google.ae`,
`google.com.sg`, and `google.com.br` Maps URLs, plus `maps.google.com`.

**Does it upload anything?**
No. There is no backend, no analytics, and no remote storage. Exports are generated in the browser.

**Can it run without an open Maps tab?**
No. It drives the real Maps results page. There is no headless mode and no direct API access.

**Why are some websites, hours, or plus codes empty?**
Quick scan only reads result cards. Run enrichment to open each listing and fill detail fields.

**Why is `phone_e164` sometimes empty?**
The E.164 conversion needs a country hint from the address, website, or name. If the hint is missing
or the number length is unusual, only `phone` and `phone_digits` are kept.

**Does it collect individual reviews?**
No. It collects the review count and rating, not review text or reviewer identities.

**Does it bypass CAPTCHAs or consent screens?**
No. Complete them manually in the tab, then retry. The extension detects common blockers and stops
with a message instead of hammering the page.

**Can I scrape a single place page?**
The quick scan is designed for the results feed. If there is no feed, use **Open search** or navigate
to a search results list first.

**Where is my data stored?**
In `chrome.storage.local` for the current browser profile. Use **Clear data** to remove it, or clear
the extension's storage from `chrome://extensions`.

## Privacy and terms

LeadHarvest reads the Google Maps page you already have open. It does not call a backend, does not
use analytics, and does not upload your data. Harvested rows are stored in
`chrome.storage.local` and exported only when you ask.

Google's Terms of Service prohibit automated scraping of Google services. Use this extension only
for personal research or where you have explicit authorization, keep request volume low, and respect
Google's terms, robots rules, and applicable law. Do not resell scraped data or use it to build a
competing database.

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 manifest, permissions, content-script matches, side panel |
| `background.js` | Side panel behavior, toolbar action, context menu |
| `shared.js` | Pure ETL: normalization, anomalies, confidence, merge, dedupe, CSV/JSON |
| `content.js` | Maps feed scan, card parsing, detail enrichment, messaging |
| `sidepanel.html` | Side-panel markup |
| `sidepanel.css` | Side-panel theme and layout |
| `sidepanel.js` | Panel state, connection, table, drawer, filters, exports |

## Development

There is no build step. Edit the files, then reload the extension from `chrome://extensions`.

`CONTENT_VERSION` in `content.js`, `EXPECTED_CONTENT_VERSION` in `sidepanel.js`, and `version` in
`manifest.json` must stay in sync. Bump all three when the content script changes so the panel can
detect tabs that are still running an older injected script.

Useful checks:

```sh
node --check LeadHarvest/shared.js
node --check LeadHarvest/content.js
node --check LeadHarvest/background.js
node --check LeadHarvest/sidepanel.js
node -e "JSON.parse(require('fs').readFileSync('LeadHarvest/manifest.json','utf8'))"
```

To test the ETL without Chrome, load `shared.js` in Node and call
`globalThis.LeadHarvestETL.normalizePlace(...)`, `mergePlace(...)`, `dedupePlaces(...)`, or
`toCSV(...)` with sample records.

The extractor is intentionally isolated in `content.js`. A future version can add a faster internal
Maps data source behind the same normalized record shape without changing the ETL, table, or export
code.

## Extending

### Add a field

1. Read the raw value in `content.js` (`parseCard` or `extractDetail`).
2. Add it to the object passed to `normalizePlace`.
3. Normalize it in `normalizePlace` and include it in the returned object.
4. Add merge behavior in `mergePlace` if the field can arrive from both quick and detail passes.
5. Add it to `CSV_COLUMNS` if it should appear in the CSV.
6. Show it in `renderDrawer` and, if useful, in the table.
7. Document it in this README.

### Add a new source

Produce the same raw shape (`name`, `address`, `rating`, `reviews`, `mapsUrl`, `phone`, `website`,
`weeklyHours`, `source`, etc.) and pass it through `normalizePlace`. If it is a new provenance, add
it to the `rank` map in `mergePlace` and to the `source` column documentation. Keep the normalized
record shape stable so the table, drawer, and exports keep working.

### Add an export format

Use `toJSON` and `toCSV` as templates. Normalize every row with `normalizePlace` before serializing
so the output is consistent with the rest of the pipeline. Add a button in `sidepanel.html` and wire
it in `bindEvents`.

### Change the UI

The panel is plain HTML/CSS/JS. Keep element IDs stable or update every `$("#id")` reference in
`sidepanel.js`. The ID checker used during development is a simple regex over `sidepanel.html` and
`sidepanel.js`; if you add a new control, add the matching element and listener together.

### Performance notes

- A quick scan parses every rendered card on each scroll round. This is cheap for a few hundred
  cards and keeps the parser tolerant of recycled DOM nodes.
- Rendering is debounced by 90 ms, so a fast stream of `row` events does not repaint for every row.
- Session saves are debounced by 600 ms to avoid hammering `chrome.storage.local`.
- Enrichment is intentionally serial. Opening listings in parallel would be faster but much more
  likely to trigger rate limiting or CAPTCHAs.
