/*
 * LeadHarvest content engine.
 * Runs inside a Google Maps tab. Drives the results feed, extracts card data,
 * and optionally opens each listing to enrich it with detail-pane fields.
 */
(function () {
  "use strict";

  const CONTENT_VERSION = "1.0.1";

  if (
    globalThis.__leadHarvestLoaded &&
    globalThis.__leadHarvestVersion === CONTENT_VERSION
  ) {
    return;
  }
  globalThis.__leadHarvestLoaded = true;
  globalThis.__leadHarvestVersion = CONTENT_VERSION;

  const ETL = globalThis.LeadHarvestETL;
  if (!ETL) return;

  const SEL = {
    feed: 'div[role="feed"]',
    article: 'div[role="article"]',
    placeLink: 'a[href*="/maps/place/"]',
    name: ".qBF1Pd, .fontHeadlineSmall, [class*='fontHeadlineSmall']",
    rating: ".MW4etd",
    reviews: ".UY7F9",
    block: ".W4Efsd",
    services: ".dc6iWb, .qty3Ue",
    snippet: ".lRw1J, .OA1n8, .MyEned",
    detailName: '.fontHeadlineLarge, div[role="main"] h1, h1',
    detailAddress: '[data-item-id="address"]',
    detailWebsite: 'a[data-item-id="authority"]',
    detailPhone: '[data-item-id^="phone:tel:"], a[href^="tel:"]',
    detailPlusCode: '[data-item-id="oloc"]',
    detailHours: '[data-item-id="oh"]',
    detailPrice: '[aria-label*="Price"], .mgr77e',
    backButton:
      'button[aria-label="Back"], button[aria-label="Close"], button[jsaction*="back"], button[jsaction*="close"]'
  };

  const STATUS_PREFIX =
    /^(Open 24 hours|Permanently closed|Temporarily closed|Closes soon|Closing soon|Opens soon|Opening soon|Open|Closed)\b/i;
  const RATING_LINE = /^[\d.]+\([\d.,KkMm]+\)$/;
  const END_OF_LIST =
    /You've reached the end of the list|You have reached the end of the list|End of results|No more results/i;

  const state = {
    running: false,
    enriching: false,
    stopRequested: false,
    places: new Map(),
    emitted: new Map(),
    log: [],
    phase: "idle",
    options: defaultOptions(),
    searchQuery: "",
    startedAt: 0
  };

  /* ------------------------------------------------------------------ */
  /* small utilities                                                     */
  /* ------------------------------------------------------------------ */

  function defaultOptions() {
    return {
      maxResults: 120,
      delay: 1200,
      autoScroll: true,
      enrichWhileScanning: false,
      reset: true,
      query: ""
    };
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function delayMs() {
    const base = Math.max(300, Number(state.options.delay) || 1200);
    return Math.round(base * (0.75 + Math.random() * 0.5));
  }

  function waitFor(predicate, timeout, interval) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        let ok = false;
        try {
          ok = !!predicate();
        } catch {
          ok = false;
        }
        if (ok) return resolve(true);
        if (Date.now() - started >= timeout) return resolve(false);
        setTimeout(tick, interval || 150);
      };
      tick();
    });
  }

  function textOf(node) {
    return node ? ETL.cleanLine(node.innerText || node.textContent || "") : "";
  }

  function currentSearchQuery(fallback) {
    const box = document.querySelector("#searchboxinput");
    const typed =
      box && typeof box.value === "string" ? ETL.cleanLine(box.value) : "";
    if (typed) return typed;
    return ETL.parseSearchQuery(location.href, fallback || "");
  }

  function safeSend(payload) {
    try {
      chrome.runtime.sendMessage(payload, () => void chrome.runtime.lastError);
    } catch {
      /* panel closed; state still lives here and can be queried later */
    }
  }

  function sendEvent(kind, data) {
    safeSend({ type: "LH_EVENT", kind, data, at: Date.now() });
  }

  function log(level, message) {
    const entry = { level, message, at: new Date().toISOString() };
    state.log.push(entry);
    if (state.log.length > 300) state.log.shift();
    sendEvent("log", entry);
  }

  function enrichedCount() {
    let count = 0;
    for (const place of state.places.values()) if (place.enriched) count += 1;
    return count;
  }

  function emitProgress() {
    sendEvent("progress", {
      phase: state.phase,
      found: state.places.size,
      enriched: enrichedCount(),
      running: state.running,
      enriching: state.enriching,
      searchQuery: state.searchQuery,
      elapsedMs: state.startedAt ? Date.now() - state.startedAt : 0
    });
  }

  function reportError(error) {
    const message = error && error.message ? error.message : String(error);
    state.running = false;
    state.enriching = false;
    state.phase = "idle";
    log("error", message);
    emitProgress();
    sendEvent("error", { message });
  }

  /* ------------------------------------------------------------------ */
  /* ETL ingest                                                          */
  /* ------------------------------------------------------------------ */

  function upsert(raw, source) {
    const normalized = ETL.normalizePlace({
      ...raw,
      source: (raw && raw.source) || source || "quick"
    });
    if (!normalized.dedupeKey) return null;

    const existingKey = ETL.findPlaceKey(state.places, normalized);
    const key = existingKey || normalized.dedupeKey;
    const existing = state.places.get(key);
    const merged = existing ? ETL.mergePlace(existing, normalized) : normalized;
    const finalKey = merged.dedupeKey;

    if (key !== finalKey) {
      state.places.delete(key);
      state.emitted.delete(key);
    }
    state.places.set(finalKey, merged);

    const fingerprint = JSON.stringify(merged);
    if (state.emitted.get(finalKey) !== fingerprint) {
      state.emitted.set(finalKey, fingerprint);
      sendEvent("row", merged);
    }
    return merged;
  }

  /* ------------------------------------------------------------------ */
  /* feed + card parsing                                                 */
  /* ------------------------------------------------------------------ */

  function getFeed() {
    return document.querySelector(SEL.feed);
  }

  function cardForLink(link, root) {
    let node = link;
    while (node && node.parentElement && node.parentElement !== root) {
      if (node.matches(SEL.article)) return node;
      node = node.parentElement;
    }
    return node && node !== root ? node : link;
  }

  function getCards(feed) {
    const root = feed || getFeed();
    if (!root) return [];
    const articles = Array.from(root.querySelectorAll(SEL.article));
    if (articles.length) return articles;
    const seen = new Set();
    const cards = [];
    for (const link of root.querySelectorAll(SEL.placeLink)) {
      const card = cardForLink(link, root);
      if (!card || seen.has(card)) continue;
      seen.add(card);
      cards.push(card);
    }
    return cards;
  }

  function parseCard(card) {
    if (!card) return null;
    const link = card.matches(SEL.placeLink)
      ? card
      : card.querySelector(SEL.placeLink);
    if (!link) return null;
    const href = link.href || link.getAttribute("href") || "";
    if (!/\/maps\/place\//.test(href)) return null;

    const text = card.innerText || "";
    const lines = text
      .split(/\n/)
      .map((line) => ETL.cleanLine(line))
      .filter(Boolean);

    const statusLine =
      lines.find((line) => STATUS_PREFIX.test(line) && line.length < 200) || "";
    const beforeStatus = statusLine
      ? lines.slice(0, lines.indexOf(statusLine))
      : lines;

    let name = ETL.cleanName(
      link.getAttribute("aria-label") ||
        textOf(card.querySelector(SEL.name)) ||
        ""
    );
    if (!name) {
      name = ETL.cleanName(
        beforeStatus.find(
          (line) =>
            !RATING_LINE.test(line) &&
            !STATUS_PREFIX.test(line) &&
            !/^\(?\d+\)?$/.test(line)
        ) || ""
      );
    }

    let rating = null;
    let reviews = null;
    const star = card.querySelector(
      'span[role="img"][aria-label*="star"], span[aria-label*="stars"]'
    );
    if (star) {
      const label = star.getAttribute("aria-label") || "";
      const ratingMatch = label.match(/([\d.]+)\s*stars?/i);
      const reviewMatch = label.match(/([\d,]+)\s*reviews?/i);
      if (ratingMatch) rating = ETL.normalizeRating(ratingMatch[1]);
      if (reviewMatch) reviews = ETL.normalizeReviews(reviewMatch[1]);
    }
    if (rating == null) {
      const node = card.querySelector(SEL.rating);
      if (node) rating = ETL.normalizeRating(node.textContent);
    }
    if (reviews == null) {
      const node = card.querySelector(SEL.reviews);
      if (node) reviews = ETL.normalizeReviews(node.textContent);
    }
    if (rating == null || reviews == null) {
      const ratingLine = beforeStatus.find((line) => RATING_LINE.test(line));
      if (ratingLine) {
        const match = ratingLine.match(/^([\d.]+)\(([\d.,KkMm]+)\)$/);
        if (match) {
          if (rating == null) rating = ETL.normalizeRating(match[1]);
          if (reviews == null) reviews = ETL.normalizeReviews(match[2]);
        }
      }
    }

    let category = "";
    let address = "";
    for (const block of card.querySelectorAll(SEL.block)) {
      const blockText = ETL.cleanLine(block.innerText || "");
      if (!blockText) continue;
      const parts = blockText
        .split(/\s*[·•⋅]\s*/)
        .map((part) => ETL.cleanLine(part))
        .filter(Boolean);
      if (!parts.length) continue;
      if (!category) {
        const candidate = ETL.normalizeCategory(parts[0]);
        if (
          candidate &&
          !STATUS_PREFIX.test(candidate) &&
          !/^[\d.]+\(/.test(candidate)
        ) {
          category = candidate;
        }
      }
      if (!address && parts.length > 1) {
        const candidate = parts
          .slice(1)
          .find(
            (part) =>
              !STATUS_PREFIX.test(part) &&
              !/^\+?\d[\d\s().-]{6,}\d$/.test(part) &&
              !/opens?|closes?|open 24/i.test(part)
          );
        if (candidate) address = ETL.normalizeAddress(candidate);
      }
    }

    if (!category || !address) {
      const ratingIndex = beforeStatus.findIndex((line) => RATING_LINE.test(line));
      const categoryLine =
        (ratingIndex >= 0 && beforeStatus[ratingIndex + 1]) ||
        beforeStatus.find(
          (line) =>
            /\s[·•⋅]\s/.test(line) &&
            !STATUS_PREFIX.test(line) &&
            !RATING_LINE.test(line)
        ) ||
        "";
      if (categoryLine) {
        const parts = categoryLine
          .split(/\s*[·•⋅]\s*/)
          .map((part) => ETL.cleanLine(part))
          .filter(Boolean);
        if (!category && parts[0]) category = ETL.normalizeCategory(parts[0]);
        if (!address && parts.length > 1) {
          address = ETL.normalizeAddress(parts.slice(1).join(", "));
        }
      }
    }

    if (!address) {
      const candidate = beforeStatus.find(
        (line) =>
          line.length > 10 &&
          /\d/.test(line) &&
          /,/.test(line) &&
          !STATUS_PREFIX.test(line) &&
          !RATING_LINE.test(line) &&
          !/^\(?\d+\)?$/.test(line) &&
          !/opens?|closes?|open 24/i.test(line)
      );
      if (candidate) address = ETL.normalizeAddress(candidate);
    }

    const status = ETL.normalizeStatus(statusLine);
    let todayHours = "";
    let phone = "";
    if (statusLine) {
      const parts = statusLine
        .split(/\s*[·•⋅]\s*/)
        .map((part) => ETL.cleanLine(part))
        .filter(Boolean);
      const rest = parts.slice(1);
      phone =
        rest.find(
          (part) =>
            /(\+?\d[\d\s().-]{6,}\d)/.test(part) &&
            part.replace(/\D/g, "").length >= 7
        ) || "";
      todayHours = rest.filter((part) => part !== phone).join(" · ");
    }

    const services = [];
    for (const node of card.querySelectorAll(SEL.services)) {
      const label = ETL.cleanLine(
        node.getAttribute("aria-label") || node.textContent || ""
      );
      if (label) services.push(label);
    }
    for (const term of ETL.SERVICE_TERMS) {
      if (text.toLowerCase().includes(term.toLowerCase())) services.push(term);
    }

    const snippetNode = card.querySelector(SEL.snippet);
    let snippet = snippetNode ? ETL.normalizeSnippet(snippetNode.textContent) : "";
    if (!snippet) {
      const quoted = lines.find((line) => /^["'“”].+["'“”]$/.test(line));
      if (quoted) snippet = ETL.normalizeSnippet(quoted);
    }

    return {
      name,
      category,
      address,
      rating,
      reviews,
      statusText: statusLine,
      todayHours,
      phone,
      services,
      snippet,
      mapsUrl: href,
      searchQuery: state.searchQuery,
      source: "quick"
    };
  }

  function collectCurrentCards() {
    const feed = getFeed();
    if (!feed) return 0;
    let added = 0;
    for (const card of getCards(feed)) {
      if (state.stopRequested) break;
      const before = state.places.size;
      const place = parseCard(card);
      if (!place) continue;
      upsert(place, "quick");
      if (state.places.size > before) added += 1;
    }
    return added;
  }

  function feedAtEnd(feed) {
    const tail = (feed.innerText || "").slice(-2000);
    return END_OF_LIST.test(tail);
  }

  function scrollFeed(feed) {
    const step = Math.max(
      360,
      Math.floor((feed.clientHeight || window.innerHeight) * 0.85)
    );
    const before = feed.scrollTop;
    feed.scrollBy({ top: step, behavior: "auto" });
    if (feed.scrollTop === before) feed.scrollTop = before + step;
    if (feed.scrollTop === before) {
      window.scrollBy({ top: step, behavior: "auto" });
    }
  }

  function detectBlocker() {
    if (/\/sorry\//i.test(location.href)) {
      return "Google served a CAPTCHA/verification page. Complete it in the tab, then retry.";
    }
    const body = document.body ? document.body.innerText.slice(0, 6000) : "";
    if (/unusual traffic|automated queries|verify you are human|not a robot/i.test(body)) {
      return "Google is asking for human verification. Complete it in the tab, then retry.";
    }
    if (
      /Before you continue to Google/i.test(body) &&
      document.querySelector('form[action*="consent"]')
    ) {
      return "Accept Google's consent screen in the tab, then retry.";
    }
    return "";
  }

  /* ------------------------------------------------------------------ */
  /* quick scan                                                          */
  /* ------------------------------------------------------------------ */

  async function quickScan() {
    state.phase = "scan";
    state.stopRequested = false;
    state.startedAt = Date.now();
    state.searchQuery = currentSearchQuery(
      state.options.query || document.title
    );

    const feed = getFeed();
    if (!feed) {
      throw new Error(
        "No results feed found. Open a Google Maps search results page, or use Open search in the panel."
      );
    }
    const blocker = detectBlocker();
    if (blocker) throw new Error(blocker);

    log("info", "Scanning the results feed…");
    let stagnant = 0;
    let lastCount = -1;
    let rounds = 0;

    while (!state.stopRequested) {
      collectCurrentCards();
      emitProgress();
      const found = state.places.size;
      const max = Number(state.options.maxResults) || 0;
      if (max > 0 && found >= max) {
        log("info", "Reached the max of " + max + " leads.");
        break;
      }
      if (feedAtEnd(feed)) {
        log("info", "Reached the end of the results list.");
        break;
      }
      if (!state.options.autoScroll) break;

      scrollFeed(feed);
      await sleep(delayMs());
      collectCurrentCards();

      if (state.places.size === lastCount) stagnant += 1;
      else stagnant = 0;
      lastCount = state.places.size;
      rounds += 1;

      if (stagnant >= 4) {
        log("info", "No new results after several scrolls; stopping.");
        break;
      }
      if (rounds % 5 === 0) {
        const blockerNow = detectBlocker();
        if (blockerNow) throw new Error(blockerNow);
      }
    }

    collectCurrentCards();
    log("info", "Quick scan complete: " + state.places.size + " unique leads.");
  }

  /* ------------------------------------------------------------------ */
  /* detail extraction                                                   */
  /* ------------------------------------------------------------------ */

  function detailContainer() {
    const h1 = document.querySelector(SEL.detailName);
    if (!h1) return document.body;
    let node = h1;
    for (let i = 0; i < 8 && node; i += 1) {
      if (
        node.querySelector &&
        (node.querySelector(SEL.detailAddress) ||
          node.querySelector(SEL.detailHours) ||
          node.querySelector(SEL.detailWebsite))
      ) {
        return node;
      }
      node = node.parentElement;
    }
    return h1.parentElement || document.body;
  }

  function namesSimilar(a, b) {
    const x = ETL.cleanName(a)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    const y = ETL.cleanName(b)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (!x || !y) return true;
    if (x.includes(y) || y.includes(x)) return true;
    const tokens = y.split(" ").filter((token) => token.length > 2);
    const hits = tokens.filter((token) => x.includes(token)).length;
    return tokens.length > 0 && hits / tokens.length >= 0.6;
  }

  function waitForDetail(expectedName, timeout) {
    return waitFor(
      () => {
        const h1 = document.querySelector(SEL.detailName);
        if (!h1) return false;
        const hasDetail =
          document.querySelector(SEL.detailAddress) ||
          document.querySelector(SEL.detailWebsite) ||
          document.querySelector(SEL.detailHours);
        if (!hasDetail && !/\/maps\/place\//.test(location.href)) return false;
        return namesSimilar(h1.textContent || "", expectedName);
      },
      timeout || 12000,
      200
    );
  }

  function extractCategory(root) {
    const nodes = root.querySelectorAll(
      'button[jsaction*="category"], button.DkEaL, [jsaction*="rating.category"]'
    );
    for (const node of nodes) {
      const category = ETL.normalizeCategory(
        node.innerText || node.getAttribute("aria-label") || ""
      );
      if (category) return category;
    }
    return "";
  }

  function extractRatingReviews(root) {
    let rating = null;
    let reviews = null;
    let text = "";
    const nice = root.querySelector(".F7nice");
    if (nice) text = nice.innerText || "";
    if (!text) {
      const star = root.querySelector('span[aria-label*="stars"]');
      if (star) text = star.getAttribute("aria-label") || "";
    }
    const starMatch = text.match(/([\d.]+)\s*stars?/i);
    if (starMatch) rating = ETL.normalizeRating(starMatch[1]);
    const reviewMatch = text.match(/([\d,]+)\s*reviews?/i);
    if (reviewMatch) reviews = ETL.normalizeReviews(reviewMatch[1]);
    if (rating == null) {
      const node = root.querySelector(".ceNzKf, .MW4etd");
      if (node) rating = ETL.normalizeRating(node.textContent);
    }
    if (reviews == null) {
      const node = root.querySelector(".UY7F9");
      if (node) reviews = ETL.normalizeReviews(node.textContent);
    }
    if (reviews == null) {
      const paren = text.match(/\(([\d,]+)\)/);
      if (paren) reviews = ETL.normalizeReviews(paren[1]);
    }
    return { rating, reviews };
  }

  function extractAddress(root) {
    const node = root.querySelector(SEL.detailAddress);
    if (!node) return "";
    return ETL.normalizeAddress(
      node.getAttribute("aria-label") || node.innerText || ""
    );
  }

  function extractWebsite(root) {
    const node = root.querySelector(SEL.detailWebsite);
    if (!node) return "";
    return (
      node.href ||
      ETL.stripPrefix(node.getAttribute("aria-label") || "", ["Website"])
    );
  }

  function extractPhone(root) {
    const node = root.querySelector(SEL.detailPhone);
    if (!node) return "";
    const href = node.getAttribute("href") || "";
    const raw =
      node.getAttribute("aria-label") ||
      node.innerText ||
      (href.startsWith("tel:") ? href.slice(4) : "");
    return ETL.stripPrefix(raw, ["Phone", "Call"]);
  }

  function extractPlusCode(root) {
    const node = root.querySelector(SEL.detailPlusCode);
    if (!node) return "";
    return ETL.stripPrefix(
      node.getAttribute("aria-label") || node.innerText || "",
      ["Plus code", "Plus Code", "Code"]
    );
  }

  function extractPrice(root) {
    const node = root.querySelector(SEL.detailPrice);
    if (!node) return "";
    const raw =
      node.getAttribute("aria-label") ||
      node.innerText ||
      node.textContent ||
      "";
    return ETL.stripPrefix(raw, ["Price", "Price range"]);
  }

  function parseHoursTable(table) {
    const out = {};
    for (const row of table.querySelectorAll("tr")) {
      const cells = Array.from(row.querySelectorAll("td, th")).map((cell) =>
        ETL.cleanLine(cell.innerText || cell.getAttribute("aria-label") || "")
      );
      if (cells.length >= 2) {
        const day = ETL.normalizeDay(cells[0]);
        if (day) out[day] = ETL.cleanLine(cells.slice(1).join(" ")) || "Closed";
      } else if (cells.length === 1) {
        const match = cells[0].match(/^([A-Za-z]+)\s*[:,]?\s*(.+)$/);
        if (match) {
          const day = ETL.normalizeDay(match[1]);
          if (day) out[day] = ETL.cleanLine(match[2]);
        }
      }
    }
    return out;
  }

  function extractWeeklyHours(root) {
    const out = {};
    const hoursNode =
      root.querySelector(SEL.detailHours) ||
      root.querySelector('[aria-label*="Hours"]');
    if (hoursNode) {
      const table = hoursNode.querySelector("table");
      if (table) Object.assign(out, parseHoursTable(table));
      const aria =
        hoursNode.getAttribute("aria-label") ||
        hoursNode.getAttribute("data-tooltip") ||
        "";
      if (aria) Object.assign(out, ETL.normalizeWeeklyHours(aria));
      const text = hoursNode.innerText || "";
      if (text) Object.assign(out, ETL.normalizeWeeklyHours(text));
    }
    if (!Object.keys(out).length) {
      const table = root.querySelector("table");
      if (table) Object.assign(out, parseHoursTable(table));
    }
    return out;
  }

  function extractStatusLine(root) {
    const lines = (root.innerText || "")
      .split(/\n/)
      .map((line) => ETL.cleanLine(line))
      .filter(Boolean);
    return (
      lines.find((line) => STATUS_PREFIX.test(line) && line.length < 200) || ""
    );
  }

  function extractTodayHours(statusLine, fallback) {
    if (!statusLine) return fallback || "";
    const parts = statusLine
      .split(/\s*[·•⋅]\s*/)
      .map((part) => ETL.cleanLine(part))
      .filter(Boolean);
    const rest = parts
      .slice(1)
      .filter((part) => !/^\+?\d[\d\s().-]{6,}\d$/.test(part));
    return rest.join(" · ") || fallback || "";
  }

  async function ensureHoursExpanded() {
    const root = detailContainer();
    if (root.querySelector("table")) return;
    const toggle = root.querySelector(
      '[data-item-id="oh"], button[aria-label*="open hours"], button[aria-label*="hours"]'
    );
    if (!toggle) return;
    toggle.click();
    await sleep(450);
  }

  function extractDetail(place) {
    const root = detailContainer();
    const name =
      ETL.cleanName(textOf(root.querySelector("h1"))) || place.name || "";
    const ratingReviews = extractRatingReviews(root);
    const weeklyHours = extractWeeklyHours(root);
    const statusLine = extractStatusLine(root) || place.statusText || "";
    const status = ETL.normalizeStatus(statusLine);
    return ETL.normalizePlace({
      ...place,
      name,
      category: extractCategory(root) || place.category,
      rating:
        ratingReviews.rating != null ? ratingReviews.rating : place.rating,
      reviews:
        ratingReviews.reviews != null ? ratingReviews.reviews : place.reviews,
      address: extractAddress(root) || place.address,
      website: extractWebsite(root) || place.website,
      phone: extractPhone(root) || place.phone,
      plusCode: extractPlusCode(root) || place.plusCode,
      priceLevel: extractPrice(root) || place.priceLevel,
      weeklyHours,
      todayHours: extractTodayHours(statusLine, place.todayHours),
      statusText: statusLine || status.statusText,
      mapsUrl: /\/maps\/place\//.test(location.href) ? location.href : place.mapsUrl,
      searchQuery: place.searchQuery || state.searchQuery,
      enriched: true,
      source: "detail"
    });
  }

  /* ------------------------------------------------------------------ */
  /* enrichment                                                          */
  /* ------------------------------------------------------------------ */

  async function ensureAnchor(place) {
    const feed = getFeed();
    if (!feed) throw new Error("Results feed disappeared. Reopen the Maps search page.");
    const targetKey = ETL.dedupeKey(place);
    const targetId = (
      ETL.parsePlaceId(place.mapsUrl).placeId ||
      place.placeId ||
      ""
    ).toLowerCase();

    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (state.stopRequested) return null;
      for (const anchor of feed.querySelectorAll(SEL.placeLink)) {
        const href = anchor.href || anchor.getAttribute("href") || "";
        const parsed = ETL.parsePlaceId(href).placeId;
        const key = ETL.dedupeKey({ mapsUrl: href, placeId: parsed });
        if (key === targetKey || (targetId && parsed.toLowerCase() === targetId)) {
          return anchor;
        }
      }
      if (feedAtEnd(feed)) break;
      const before = feed.scrollTop;
      scrollFeed(feed);
      await sleep(Math.max(350, delayMs() * 0.6));
      if (feed.scrollTop === before) {
        feed.scrollTop = before + 300;
        await sleep(400);
      }
    }
    return null;
  }

  async function closeDetail() {
    const button = document.querySelector(SEL.backButton);
    if (button) button.click();
    else history.back();
    await sleep(Math.max(650, delayMs() * 0.7));
    if (!getFeed()) {
      const retry = document.querySelector(SEL.backButton);
      if (retry) retry.click();
      else history.back();
      await sleep(900);
    }
  }

  async function enrichOne(place) {
    const anchor = await ensureAnchor(place);
    if (!anchor) throw new Error("Listing not found in the feed");
    anchor.scrollIntoView({ block: "center", inline: "nearest" });
    await sleep(Math.max(250, delayMs() * 0.3));
    anchor.click();
    let loaded = await waitForDetail(place.name, 5000);
    if (!loaded) {
      anchor.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          view: window
        })
      );
      loaded = await waitForDetail(place.name, 10000);
    }
    if (!loaded) {
      const h1 = document.querySelector(SEL.detailName);
      const hasDetail =
        document.querySelector(SEL.detailAddress) ||
        document.querySelector(SEL.detailWebsite) ||
        document.querySelector(SEL.detailHours);
      const nameOk = h1 ? namesSimilar(h1.textContent || "", place.name) : false;
      if (!hasDetail || !nameOk) throw new Error("Detail pane did not load");
    }
    await sleep(Math.max(300, delayMs() * 0.35));
    await ensureHoursExpanded();
    const detail = extractDetail(place);
    await closeDetail();
    return detail;
  }

  function resolveTargets(targets) {
    if (targets === "all") {
      return Array.from(state.places.values()).filter((place) => !place.enriched);
    }
    if (!Array.isArray(targets)) return [];
    if (targets.length && typeof targets[0] === "object") {
      return targets.map((raw) => {
        const normalized = ETL.normalizePlace(raw);
        return state.places.get(normalized.dedupeKey) || normalized;
      });
    }
    return targets
      .map((key) => state.places.get(key))
      .filter((place) => place);
  }

  async function enrichTargets(targets) {
    if (state.enriching) throw new Error("Enrichment is already running.");
    if (state.running) throw new Error("Wait for the scan to finish before enriching.");

    state.enriching = true;
    state.stopRequested = false;
    state.phase = "enrich";
    state.startedAt = Date.now();
    emitProgress();

    const list = resolveTargets(targets);
    log(
      "info",
      "Enriching " + list.length + " lead" + (list.length === 1 ? "" : "s") + "…"
    );

    let done = 0;
    for (const place of list) {
      if (state.stopRequested) break;
      try {
        const detail = await enrichOne(place);
        upsert(detail, "detail");
        log("ok", "Enriched " + (detail.name || place.name || "a lead"));
      } catch (error) {
        const failed = ETL.normalizePlace({
          ...place,
          enriched: true,
          enrichError: error && error.message ? error.message : "Enrich failed",
          source: "detail-error"
        });
        upsert(failed, "detail-error");
        log(
          "warn",
          "Skipped " + (place.name || "a lead") + ": " +
            (error && error.message ? error.message : "detail unavailable")
        );
      }
      done += 1;
      emitProgress();
      await sleep(delayMs());
    }

    state.enriching = false;
    state.phase = "idle";
    emitProgress();
    log("info", "Enrichment complete: " + done + " processed.");
    sendEvent("done", {
      phase: "enrich",
      count: done,
      stopped: state.stopRequested
    });
  }

  async function runScan() {
    state.running = true;
    state.phase = "scan";
    try {
      await quickScan();
      state.running = false;
      if (state.options.enrichWhileScanning && !state.stopRequested) {
        await enrichTargets("all");
      }
    } catch (error) {
      reportError(error);
    } finally {
      state.running = false;
      if (!state.enriching) {
        state.phase = "idle";
        emitProgress();
        sendEvent("done", {
          phase: "scan",
          count: state.places.size,
          stopped: state.stopRequested
        });
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* messaging                                                           */
  /* ------------------------------------------------------------------ */

  function onRuntimeMessage(message, sender, sendResponse) {
    if (!message || !message.type) return undefined;

    if (message.type === "LH_PING") {
      sendResponse({
        ok: true,
        version: CONTENT_VERSION,
        isMaps: /\/maps\//.test(location.pathname),
        hasFeed: !!getFeed(),
        searchQuery: state.searchQuery || currentSearchQuery(""),
        running: state.running,
        enriching: state.enriching,
        found: state.places.size,
        phase: state.phase
      });
      return true;
    }

    if (message.type === "LH_GET_STATE") {
      sendResponse({
        ok: true,
        version: CONTENT_VERSION,
        places: Array.from(state.places.values()),
        running: state.running,
        enriching: state.enriching,
        phase: state.phase,
        searchQuery: state.searchQuery,
        log: state.log.slice(-200),
        options: state.options
      });
      return true;
    }

    if (message.type === "LH_START") {
      if (state.running || state.enriching) {
        sendResponse({
          ok: false,
          error: "A scan or enrichment is already running."
        });
        return true;
      }
      state.options = { ...defaultOptions(), ...(message.options || {}) };
      if (state.options.reset) {
        state.places.clear();
        state.emitted.clear();
        state.log = [];
      }
      state.searchQuery = currentSearchQuery(state.options.query || "");
      sendResponse({ ok: true });
      runScan().catch(reportError);
      return true;
    }

    if (message.type === "LH_STOP") {
      state.stopRequested = true;
      log("warn", "Stop requested.");
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === "LH_ENRICH") {
      if (state.running || state.enriching) {
        sendResponse({
          ok: false,
          error: "Wait for the current job to finish."
        });
        return true;
      }
      const places = Array.isArray(message.places) ? message.places : [];
      for (const place of places) {
        upsert(place, place.source || "panel");
      }
      const targets = places.length ? places : message.targets || "all";
      sendResponse({ ok: true });
      enrichTargets(targets).catch(reportError);
      return true;
    }

    return undefined;
  }

  if (globalThis.__leadHarvestOnMessage) {
    try {
      chrome.runtime.onMessage.removeListener(
        globalThis.__leadHarvestOnMessage
      );
    } catch {
      /* the previous context may be invalid after an extension reload */
    }
  }
  globalThis.__leadHarvestOnMessage = onRuntimeMessage;
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  // Announce readiness so an already-open side panel can refresh its state.
  safeSend({ type: "LH_EVENT", kind: "ready", data: { url: location.href } });
})();
