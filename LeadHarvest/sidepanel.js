/* LeadHarvest side panel: harvest, normalise, de-duplicate, inspect and export. */
"use strict";

const ETL = globalThis.LeadHarvestETL;
const $ = (selector) => document.querySelector(selector);
const EXPECTED_CONTENT_VERSION = "1.0.1";
const SESSION_KEY = "leadharvest_session";
const MAPS_RE =
  /^https:\/\/(?:www\.)?google\.(?:com|co\.in|co\.uk|ca|com\.au|de|fr|es|it|ae|com\.sg|com\.br)\/maps\//i;
const MAPS_ALT_RE = /^https:\/\/maps\.google\.com\//i;
const STATUS_CLASSES = ["open", "open_24h", "closed", "closes_soon", "opens_soon"];

const state = {
  tabId: null,
  hasFeed: false,
  rows: new Map(),
  selection: new Set(),
  filter: "",
  qualityFilter: "all",
  sort: { key: "name", dir: 1 },
  busy: false,
  scanning: false,
  enriching: false,
  phase: "idle",
  found: 0,
  enriched: 0,
  startedAt: 0,
  log: [],
  logKeys: new Set(),
  drawerKey: null,
  refreshing: false,
  elapsedTimer: null,
  renderTimer: null,
  clearArmed: false,
  clearTimer: null
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const escAttr = (value) => escapeHtml(value);

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    node.hidden = true;
  }, 3600);
}

function setStatus(text) {
  $("#statusLeft").textContent = text;
}

function setStatusRight(text) {
  $("#statusRight").textContent = text;
}

function formatNumber(value) {
  if (value == null || value === "") return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return number.toLocaleString("en-US");
}

function formatRating(value) {
  return value == null || value === "" ? "—" : Number(value).toFixed(1);
}

function formatDate(value) {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return String(value);
  }
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? minutes + "m " + String(seconds).padStart(2, "0") + "s" : seconds + "s";
}

function debounce(fn, wait) {
  let timer;
  return function debounced(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}

function downloadBlob(content, filename, type) {
  const blob =
    content instanceof Blob
      ? content
      : new Blob([content], { type: type || "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function isMapsUrl(url) {
  return typeof url === "string" && (MAPS_RE.test(url) || MAPS_ALT_RE.test(url));
}

function websiteLabel(url) {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function todayKey() {
  return ETL.DAYS[(new Date().getDay() + 6) % 7];
}

function todayHoursFor(row) {
  if (row.todayHours) return row.todayHours;
  const hours = row.weeklyHours || {};
  return hours[todayKey()] || "";
}

function statusLabel(row) {
  switch (row.status) {
    case "open":
      return "Open";
    case "open_24h":
      return "Open 24h";
    case "closed":
      return "Closed";
    case "closes_soon":
      return "Closes soon";
    case "opens_soon":
      return "Opens soon";
    default:
      return row.statusText ? "Unknown" : "—";
  }
}

/* ------------------------------------------------------------------ */
/* session persistence                                                 */
/* ------------------------------------------------------------------ */

const saveSession = debounce(() => {
  const payload = {
    rows: Array.from(state.rows.values()),
    query: $("#queryInput").value.trim(),
    options: readOptions(),
    savedAt: Date.now()
  };
  chrome.storage.local.set({ [SESSION_KEY]: payload }).catch(() => {});
}, 600);

async function loadSession() {
  try {
    const stored = await chrome.storage.local.get(SESSION_KEY);
    const session = stored && stored[SESSION_KEY];
    if (!session) return;
    if (Array.isArray(session.rows)) {
      for (const raw of session.rows) ingest(raw);
    }
    if (session.query && !$("#queryInput").value.trim()) {
      $("#queryInput").value = session.query;
    }
    if (session.options) applyOptions(session.options);
    renderAll();
  } catch {
    /* a corrupt session must never block the panel */
  }
}

function readOptions() {
  return {
    maxResults: Number($("#maxResults").value) || 0,
    delay: Number($("#delay").value) || 1200,
    autoScroll: $("#autoScroll").checked,
    enrichWhileScanning: $("#enrichToggle").checked,
    keepRows: $("#keepRows").checked
  };
}

function applyOptions(options) {
  if (!options) return;
  if (options.maxResults != null) $("#maxResults").value = options.maxResults;
  if (options.delay != null) $("#delay").value = options.delay;
  if (options.autoScroll != null) $("#autoScroll").checked = !!options.autoScroll;
  if (options.enrichWhileScanning != null) {
    $("#enrichToggle").checked = !!options.enrichWhileScanning;
  }
  if (options.keepRows != null) $("#keepRows").checked = !!options.keepRows;
}

/* ------------------------------------------------------------------ */
/* ETL ingest + dedupe                                                 */
/* ------------------------------------------------------------------ */

function ingest(raw) {
  if (!raw) return;
  const place = ETL.normalizePlace(raw);
  if (!place.dedupeKey) return;

  const existingKey = ETL.findPlaceKey(state.rows, place);
  const key = existingKey || place.dedupeKey;
  const existing = state.rows.get(key);
  const merged = existing ? ETL.mergePlace(existing, place) : place;
  const finalKey = merged.dedupeKey;

  if (key !== finalKey) {
    state.rows.delete(key);
    if (state.selection.delete(key)) state.selection.add(finalKey);
    if (state.drawerKey === key) state.drawerKey = finalKey;
  }
  state.rows.set(finalKey, merged);
  if (state.drawerKey === finalKey) renderDrawer();

  saveSession();
  scheduleRender();
}

function scheduleRender() {
  clearTimeout(state.renderTimer);
  state.renderTimer = setTimeout(renderAll, 90);
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */

function renderAll() {
  renderStats();
  renderTable();
  renderButtons();
  renderProgress();
  renderSortIndicators();
}

function statMarkup(label, value, note, className) {
  return `<div class="stat ${className || ""}"><span>${escapeHtml(
    label
  )}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(
    note
  )}</small></div>`;
}

function renderStats() {
  const summary = ETL.summarize(Array.from(state.rows.values()));
  const flags = Object.values(summary.anomalies).reduce((sum, count) => sum + count, 0);
  const qualityClass =
    summary.avgConfidence >= 80 ? "good" : summary.avgConfidence >= 55 ? "accent" : "bad";
  $("#stats").innerHTML = [
    statMarkup("Leads", summary.total, "unique records", ""),
    statMarkup(
      "Enriched",
      summary.enriched,
      summary.total
        ? Math.round((summary.enriched / summary.total) * 100) + "% complete"
        : "0% complete",
      "accent"
    ),
    statMarkup("Phone", summary.withPhone, "contactable", "good"),
    statMarkup("Website", summary.withWebsite, "linked", "good"),
    statMarkup("Quality", summary.avgConfidence, "avg confidence", qualityClass),
    statMarkup("Flags", flags, "anomalies", flags ? "bad" : "good")
  ].join("");
}

function sortValue(row, key) {
  switch (key) {
    case "rating":
      return row.rating == null ? -1 : row.rating;
    case "reviews":
      return row.reviews == null ? -1 : row.reviews;
    case "confidence":
      return row.confidence == null ? -1 : row.confidence;
    case "status": {
      const order = {
        open: 6,
        open_24h: 5,
        closes_soon: 4,
        opens_soon: 3,
        closed: 2,
        unknown: 1
      };
      return order[row.status] || 0;
    }
    case "name":
    default:
      return (row.name || "").toLowerCase();
  }
}

function compareRows(a, b) {
  const av = sortValue(a, state.sort.key);
  const bv = sortValue(b, state.sort.key);
  if (av < bv) return -1 * state.sort.dir;
  if (av > bv) return 1 * state.sort.dir;
  return (a.name || "").localeCompare(b.name || "") * state.sort.dir;
}

function matchesQuality(row) {
  switch (state.qualityFilter) {
    case "needs":
      return !row.enriched;
    case "enriched":
      return !!row.enriched;
    case "failed":
      return !!row.enrichError;
    case "phone":
      return !!row.phone;
    case "website":
      return !!row.website;
    case "anomaly":
      return (row.anomalies || []).length > 0;
    case "high":
      return (row.confidence || 0) >= 80;
    case "all":
    default:
      return true;
  }
}

function matchesQuery(row) {
  if (!state.filter) return true;
  const haystack = [
    row.name,
    row.category,
    (row.categories || []).join(" "),
    row.address,
    row.phone,
    row.phoneE164,
    row.website,
    row.statusText,
    row.snippet,
    (row.services || []).join(" "),
    row.searchQuery
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(state.filter);
}

function visibleRows() {
  state.filter = $("#filter").value.trim().toLowerCase();
  const rows = Array.from(state.rows.values()).filter(
    (row) => matchesQuality(row) && matchesQuery(row)
  );
  rows.sort(compareRows);
  return rows;
}

function rowMarkup(row) {
  const key = escAttr(row.dedupeKey);
  const selected = state.selection.has(row.dedupeKey);
  const statusClass = STATUS_CLASSES.includes(row.status) ? row.status : "unknown";
  const quality = row.confidence || 0;
  const qualityClass = quality >= 80 ? "good" : quality >= 55 ? "mid" : "low";
  const anomalies = (row.anomalies || []).length;
  const hours = todayHoursFor(row);
  const website = row.website
    ? `<a class="link" href="${escAttr(row.website)}" target="_blank" rel="noopener" title="${escAttr(
        row.website
      )}">${escapeHtml(websiteLabel(row.website))}</a>`
    : '<span class="muted">—</span>';

  return `<tr data-key="${key}" class="${selected ? "is-selected" : ""}">
    <td class="col-check"><input type="checkbox" data-check="${key}" ${
      selected ? "checked" : ""
    } aria-label="Select ${escAttr(row.name || "lead")}" /></td>
    <td>
      <div class="biz">
        <strong title="${escAttr(row.name)}">${escapeHtml(row.name || "Untitled")}</strong>
        <span title="${escAttr(row.category)}">${escapeHtml(row.category || "—")}</span>
      </div>
    </td>
    <td><span class="rating-cell"><span class="star">★</span>${escapeHtml(
      formatRating(row.rating)
    )}</span></td>
    <td>${escapeHtml(formatNumber(row.reviews))}</td>
    <td><span class="status ${statusClass}" title="${escAttr(
      row.statusText || ""
    )}">${escapeHtml(statusLabel(row))}</span></td>
    <td><span class="cell-text" title="${escAttr(hours)}">${escapeHtml(hours || "—")}</span></td>
    <td><span class="cell-text" title="${escAttr(row.phone || "")}">${escapeHtml(
      row.phone || "—"
    )}</span></td>
    <td>${website}</td>
    <td><span class="cell-text wrap" title="${escAttr(row.address || "")}">${escapeHtml(
      row.address || "—"
    )}</span></td>
    <td>
      <div class="quality ${qualityClass}">
        <div class="quality-top"><span>${quality}</span><span>${
          anomalies ? anomalies + " flag" + (anomalies === 1 ? "" : "s") : "clean"
        }</span></div>
        <div class="quality-track"><i style="width:${quality}%"></i></div>
      </div>
    </td>
  </tr>`;
}

function renderTable() {
  const rows = visibleRows();
  const host = $("#rows");
  const empty = $("#empty");
  if (!rows.length) {
    host.innerHTML = "";
    empty.hidden = false;
  } else {
    empty.hidden = true;
    host.innerHTML = rows.map(rowMarkup).join("");
  }
  updateCheckAll(rows);
}

function updateCheckAll(rows) {
  const checkAll = $("#checkAll");
  if (!rows.length) {
    checkAll.checked = false;
    checkAll.indeterminate = false;
    return;
  }
  const selected = rows.filter((row) => state.selection.has(row.dedupeKey)).length;
  checkAll.checked = selected === rows.length;
  checkAll.indeterminate = selected > 0 && selected < rows.length;
}

function renderButtons() {
  const connected = !!state.tabId;
  const canRun = connected && state.hasFeed;
  const anyUnenriched = Array.from(state.rows.values()).some((row) => !row.enriched);

  $("#startBtn").disabled = state.busy || !canRun;
  $("#stopBtn").disabled = !state.busy;
  $("#enrichSelected").disabled =
    state.busy || !canRun || state.selection.size === 0;
  $("#enrichAll").disabled = state.busy || !canRun || !anyUnenriched;

  $("#startLabel").textContent = state.busy
    ? state.enriching
      ? "Enriching…"
      : "Scanning…"
    : "Scan results";
  const glyph = $("#startBtn").querySelector(".glyph");
  if (glyph) glyph.textContent = state.busy ? "◷" : "▶";
}

function progressPercent() {
  const max = Number($("#maxResults").value) || 0;
  const total = state.rows.size;
  if (state.phase === "enrich") {
    return total ? Math.min(98, Math.round((state.enriched / total) * 100)) : 5;
  }
  if (state.phase === "scan") {
    if (max > 0) return Math.min(95, Math.round((state.found / max) * 100));
    return Math.min(90, 6 + state.found * 2);
  }
  return total ? 100 : 4;
}

function updateElapsed() {
  if (!state.startedAt) {
    $("#progressElapsed").textContent = "0s";
    return;
  }
  $("#progressElapsed").textContent = formatDuration(Date.now() - state.startedAt);
}

function startElapsed() {
  if (state.elapsedTimer) return;
  state.elapsedTimer = setInterval(updateElapsed, 500);
}

function stopElapsed() {
  if (!state.elapsedTimer) return;
  clearInterval(state.elapsedTimer);
  state.elapsedTimer = null;
}

function renderProgress() {
  const show = state.busy || state.phase !== "idle";
  $("#progressWrap").hidden = !show;
  if (!show) {
    stopElapsed();
    return;
  }
  $("#progressLabel").textContent = state.enriching
    ? "Opening each listing…"
    : state.scanning
      ? "Scrolling the results feed…"
      : "Working…";
  $("#progressCount").textContent =
    state.found + " lead" + (state.found === 1 ? "" : "s") + " · " +
    state.enriched + " enriched";
  $("#progressPhase").textContent = state.phase;
  $("#progressBar").style.width = progressPercent() + "%";
  updateElapsed();
  if (state.busy) startElapsed();
  else stopElapsed();
}

function renderSortIndicators() {
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    const existing = th.querySelector(".sort");
    if (existing) existing.remove();
    if (th.dataset.sort === state.sort.key) {
      const span = document.createElement("span");
      span.className = "sort";
      span.textContent = state.sort.dir === 1 ? "▲" : "▼";
      th.appendChild(span);
    }
  });
}

/* ------------------------------------------------------------------ */
/* activity log                                                        */
/* ------------------------------------------------------------------ */

function appendLog(entry) {
  if (!entry || !entry.message) return;
  const key = (entry.at || "") + "|" + (entry.level || "info") + "|" + entry.message;
  if (state.logKeys.has(key)) return;
  state.logKeys.add(key);
  state.log.push({
    level: entry.level || "info",
    message: entry.message,
    at: entry.at || new Date().toISOString()
  });
  if (state.log.length > 300) state.log.shift();
  renderLog();
}

function renderLog() {
  const host = $("#log");
  host.innerHTML = state.log
    .slice(-160)
    .map((entry) => {
      const time = new Date(entry.at);
      const stamp = Number.isNaN(time.getTime())
        ? "--:--:--"
        : time.toLocaleTimeString([], { hour12: false });
      return `<div class="log-line ${escapeHtml(entry.level)}"><time>${stamp}</time><span class="lvl">${escapeHtml(
        entry.level
      )}</span><span>${escapeHtml(entry.message)}</span></div>`;
    })
    .join("");
  host.scrollTop = host.scrollHeight;
}

/* ------------------------------------------------------------------ */
/* drawer                                                              */
/* ------------------------------------------------------------------ */

function kv(label, value, options) {
  const opts = options || {};
  let content;
  if (value == null || value === "") {
    content = '<span class="muted">—</span>';
  } else if (opts.html) {
    content = value;
  } else if (opts.code) {
    content = "<code>" + escapeHtml(value) + "</code>";
  } else {
    content = escapeHtml(value);
  }
  return `<div class="kv"><span>${escapeHtml(label)}</span><strong>${content}</strong></div>`;
}

function chips(values, className) {
  if (!values || !values.length) return '<span class="muted">—</span>';
  return `<div class="chips">${values
    .map((value) => `<span class="chip ${className || ""}">${escapeHtml(value)}</span>`)
    .join("")}</div>`;
}

function detailSection(title, body) {
  return `<div class="detail-section"><h3>${escapeHtml(title)}</h3>${body}</div>`;
}

function linkMarkup(url, label) {
  if (!url) return "";
  return `<a class="link" href="${escAttr(url)}" target="_blank" rel="noopener">${escapeHtml(
    label || url
  )}</a>`;
}

function renderDrawer() {
  const row = state.rows.get(state.drawerKey);
  if (!row) {
    closeDrawer();
    return;
  }

  $("#drawerTitle").textContent = row.name || "Lead";

  const today = todayKey();
  const week = ETL.DAYS.map(
    (day) =>
      `<div class="kv"><span>${escapeHtml(day)}</span><strong class="${
        day === today ? "today" : ""
      }">${escapeHtml((row.weeklyHours || {})[day] || "—")}</strong></div>`
  ).join("");

  const identity = [
    kv("Name", row.name),
    kv("Category", row.category),
    kv("Categories", chips(row.categories), { html: true }),
    kv("Rating", row.rating == null ? "" : formatRating(row.rating)),
    kv("Reviews", row.reviews == null ? "" : formatNumber(row.reviews)),
    kv("Status", statusLabel(row)),
    kv("Status text", row.statusText),
    kv("Price level", row.priceLevel),
    kv("Confidence", (row.confidence || 0) + " / 100"),
    kv("Anomalies", chips(row.anomalies, "anomaly"), { html: true })
  ].join("");

  const contact = [
    kv("Phone", row.phone),
    kv("Phone E.164", row.phoneE164, { code: true }),
    kv("Website", linkMarkup(row.website, websiteLabel(row.website)), { html: true }),
    kv("Address", row.address),
    kv("Plus code", row.plusCode, { code: true }),
    kv("Maps URL", linkMarkup(row.mapsUrl, "Open in Google Maps"), { html: true })
  ].join("");

  const todayValue =
    (row.weeklyHours || {})[today] || todayHoursFor(row);
  const hours = [
    kv("Today", todayValue),
    week,
    kv("Status text", row.statusText)
  ].join("");

  const location = [
    kv("Latitude", row.latitude == null ? "" : row.latitude, { code: true }),
    kv("Longitude", row.longitude == null ? "" : row.longitude, { code: true }),
    kv("Place ID", row.placeId, { code: true }),
    kv("Feature ID", row.featureId, { code: true }),
    kv("Search query", row.searchQuery)
  ].join("");

  const notes = [
    kv("Services", chips(row.services), { html: true }),
    kv("Snippet", row.snippet)
  ].join("");

  const provenance = [
    kv("Source", row.source),
    kv("Enriched", row.enriched ? "yes" : "no"),
    kv("Enrich error", row.enrichError),
    kv("Scraped at", formatDate(row.scrapedAt)),
    kv("Dedupe key", row.dedupeKey, { code: true })
  ].join("");

  $("#drawerBody").innerHTML = [
    detailSection("Identity", identity),
    detailSection("Contact", contact),
    detailSection("Hours", hours),
    detailSection("Location", location),
    detailSection("Notes", notes),
    detailSection("Provenance", provenance)
  ].join("");

  $("#drawerMaps").href =
    row.mapsUrl ||
    "https://www.google.com/maps/search/?api=1&query=" +
      encodeURIComponent([row.name, row.address].filter(Boolean).join(" "));
}

function openDrawer(key) {
  if (!state.rows.has(key)) return;
  state.drawerKey = key;
  renderDrawer();
  $("#drawer").hidden = false;
}

function closeDrawer() {
  state.drawerKey = null;
  $("#drawer").hidden = true;
  $("#drawerBody").innerHTML = "";
}

/* ------------------------------------------------------------------ */
/* connection + messaging                                              */
/* ------------------------------------------------------------------ */

function setConn(kind, text) {
  const conn = $("#conn");
  conn.className = "conn " + kind;
  $("#connText").textContent = text;
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs && tabs[0];
}

async function ensureContentScript(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["shared.js", "content.js"]
  });
}

async function sendToTab(message) {
  if (!state.tabId) throw new Error("No Google Maps tab is active.");
  try {
    return await chrome.tabs.sendMessage(state.tabId, message);
  } catch {
    await ensureContentScript(state.tabId);
    return await chrome.tabs.sendMessage(state.tabId, message);
  }
}

async function refreshConnection() {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const tab = await getActiveTab();
    const maps = tab && isMapsUrl(tab.url);
    if (!maps) {
      state.tabId = null;
      state.hasFeed = false;
      state.busy = false;
      state.scanning = false;
      state.enriching = false;
      state.phase = "idle";
      stopElapsed();
      setConn("off", "Open Google Maps");
      $("#sourceHint").textContent =
        "LeadHarvest only runs on Google Maps search pages. Open Maps and search for a term.";
      renderAll();
      return;
    }

    state.tabId = tab.id;
    let ping = null;
    try {
      ping = await chrome.tabs.sendMessage(tab.id, { type: "LH_PING" });
    } catch {
      try {
        await ensureContentScript(tab.id);
        ping = await chrome.tabs.sendMessage(tab.id, { type: "LH_PING" });
      } catch {
        ping = null;
      }
    }

    if (!ping || !ping.ok) {
      state.hasFeed = false;
      setConn("warn", "Reload Maps tab");
      $("#sourceHint").textContent =
        "Reload the Google Maps tab, then press Use current page.";
      renderAll();
      return;
    }

    if (ping.version !== EXPECTED_CONTENT_VERSION) {
      state.hasFeed = false;
      state.busy = false;
      state.scanning = false;
      state.enriching = false;
      state.phase = "idle";
      stopElapsed();
      setConn("warn", "Reload Maps tab");
      $("#sourceHint").textContent =
        "This Maps tab is running an older LeadHarvest content script. Reload the tab, then press Use current page.";
      renderAll();
      return;
    }

    state.hasFeed = !!ping.hasFeed;
    setConn(
      state.hasFeed ? "live" : "warn",
      state.hasFeed ? "Feed detected" : "No results feed"
    );

    if (ping.searchQuery && !$("#queryInput").value.trim()) {
      $("#queryInput").value = ping.searchQuery;
    }
    $("#sourceHint").textContent = state.hasFeed
      ? "Feed detected. Scan results to harvest card data, then enrich for website and full hours."
      : "No results feed found. Use Open search to load a Maps search results page.";

    state.scanning = !!ping.running;
    state.enriching = !!ping.enriching;
    state.busy = state.scanning || state.enriching;
    state.phase = ping.phase || (state.busy ? "scan" : "idle");
    if (state.busy && !state.startedAt) state.startedAt = Date.now();
    if (!state.busy) stopElapsed();
    renderAll();
  } finally {
    state.refreshing = false;
  }
}

async function syncFromContent() {
  if (!state.tabId) return;
  try {
    const snapshot = await chrome.tabs.sendMessage(state.tabId, {
      type: "LH_GET_STATE"
    });
    if (!snapshot || !snapshot.ok) return;
    if (snapshot.version !== EXPECTED_CONTENT_VERSION) return;
    for (const place of snapshot.places || []) ingest(place);
    if (snapshot.searchQuery && !$("#queryInput").value.trim()) {
      $("#queryInput").value = snapshot.searchQuery;
    }
    for (const entry of snapshot.log || []) appendLog(entry);
    state.scanning = !!snapshot.running;
    state.enriching = !!snapshot.enriching;
    state.busy = state.scanning || state.enriching;
    state.phase = snapshot.phase || (state.busy ? "scan" : "idle");
    if (state.busy && !state.startedAt) state.startedAt = Date.now();
    if (!state.busy) stopElapsed();
    renderAll();
  } catch {
    /* the tab may have navigated away */
  }
}

/* ------------------------------------------------------------------ */
/* actions                                                             */
/* ------------------------------------------------------------------ */

async function startScan() {
  if (state.busy) return;
  await refreshConnection();
  if (state.busy) {
    toast("A scan or enrichment is already running.");
    return;
  }
  if (!state.tabId || !state.hasFeed) {
    toast("Open a Google Maps search results page first.");
    return;
  }

  const options = {
    maxResults: Number($("#maxResults").value) || 0,
    delay: Number($("#delay").value) || 1200,
    autoScroll: $("#autoScroll").checked,
    enrichWhileScanning: $("#enrichToggle").checked,
    reset: !$("#keepRows").checked,
    query: $("#queryInput").value.trim()
  };

  const backup = options.reset
    ? {
        rows: new Map(state.rows),
        selection: new Set(state.selection),
        log: state.log.slice(),
        logKeys: new Set(state.logKeys),
        drawerKey: state.drawerKey
      }
    : null;

  state.busy = true;
  state.scanning = true;
  state.enriching = false;
  state.phase = "scan";
  state.startedAt = Date.now();

  if (options.reset) {
    state.rows.clear();
    state.selection.clear();
    state.log = [];
    state.logKeys.clear();
    state.drawerKey = null;
    closeDrawer();
    state.found = 0;
    state.enriched = 0;
    saveSession();
  } else {
    state.found = state.rows.size;
    state.enriched = Array.from(state.rows.values()).filter((row) => row.enriched).length;
  }

  setStatus("scanning");
  renderAll();

  try {
    const response = await sendToTab({ type: "LH_START", options });
    if (!response || !response.ok) {
      throw new Error((response && response.error) || "Could not start the scan.");
    }
  } catch (error) {
    if (backup) {
      state.rows = backup.rows;
      state.selection = backup.selection;
      state.log = backup.log;
      state.logKeys = backup.logKeys;
      state.drawerKey = backup.drawerKey;
      state.found = state.rows.size;
      state.enriched = Array.from(state.rows.values()).filter((row) => row.enriched).length;
      saveSession();
    }
    state.busy = false;
    state.scanning = false;
    state.enriching = false;
    state.phase = "idle";
    toast(error.message || "Could not start the scan.");
    appendLog({
      level: "error",
      message: error.message || "Could not start the scan.",
      at: new Date().toISOString()
    });
    renderAll();
  }
}

async function stopJob() {
  if (!state.busy) return;
  setStatus("stopping");
  try {
    await sendToTab({ type: "LH_STOP" });
  } catch {
    /* the tab may be gone */
  }
  setTimeout(() => {
    if (!state.busy) return;
    state.busy = false;
    state.scanning = false;
    state.enriching = false;
    state.phase = "idle";
    setStatus("idle");
    renderAll();
  }, 4000);
}

async function startEnrich(rows) {
  if (state.busy) {
    toast("Wait for the current job to finish.");
    return;
  }
  if (!rows.length) {
    toast("No leads to enrich.");
    return;
  }
  await refreshConnection();
  if (state.busy) {
    toast("A scan or enrichment is already running.");
    return;
  }
  if (!state.tabId || !state.hasFeed) {
    toast("Open the Google Maps results page first.");
    return;
  }

  state.busy = true;
  state.scanning = false;
  state.enriching = true;
  state.phase = "enrich";
  state.startedAt = Date.now();
  state.found = state.rows.size;
  state.enriched = Array.from(state.rows.values()).filter((row) => row.enriched).length;
  setStatus("enriching");
  renderAll();

  try {
    const response = await sendToTab({ type: "LH_ENRICH", places: rows });
    if (!response || !response.ok) {
      throw new Error((response && response.error) || "Could not start enrichment.");
    }
  } catch (error) {
    state.busy = false;
    state.enriching = false;
    state.phase = "idle";
    toast(error.message || "Could not start enrichment.");
    appendLog({
      level: "error",
      message: error.message || "Could not start enrichment.",
      at: new Date().toISOString()
    });
    renderAll();
  }
}

function enrichSelected() {
  const rows = Array.from(state.selection)
    .map((key) => state.rows.get(key))
    .filter(Boolean);
  if (!rows.length) {
    toast("Select one or more leads first.");
    return;
  }
  startEnrich(rows);
}

function enrichAll() {
  const rows = Array.from(state.rows.values()).filter((row) => !row.enriched);
  if (!rows.length) {
    toast("Every lead is already enriched.");
    return;
  }
  startEnrich(rows);
}

async function openSearch() {
  if (state.busy) {
    toast("Wait for the current job to finish.");
    return;
  }
  const query = $("#queryInput").value.trim();
  if (!query) {
    toast("Type a search query first.");
    return;
  }
  const url = "https://www.google.com/maps/search/" + encodeURIComponent(query);
  try {
    if (state.tabId) {
      await chrome.tabs.update(state.tabId, { url });
    } else {
      const tab = await chrome.tabs.create({ url, active: true });
      state.tabId = tab.id;
    }
    setStatus("opening search");
    await waitForMaps(state.tabId, 15000);
    await refreshConnection();
    await syncFromContent();
  } catch {
    toast("Could not open the search. Check the tab and try again.");
  }
}

async function waitForMaps(tabId, timeout) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const ping = await chrome.tabs.sendMessage(tabId, { type: "LH_PING" });
      if (
        ping &&
        ping.ok &&
        ping.hasFeed &&
        ping.version === EXPECTED_CONTENT_VERSION
      ) {
        return true;
      }
    } catch {
      /* page still loading */
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  return false;
}

async function useCurrentPage() {
  const tab = await getActiveTab();
  if (!tab || !isMapsUrl(tab.url)) {
    toast("Open a Google Maps page first.");
    return;
  }
  state.tabId = tab.id;
  const query = ETL.parseSearchQuery(tab.url, "");
  if (query) $("#queryInput").value = query;
  await refreshConnection();
  await syncFromContent();
}

/* ------------------------------------------------------------------ */
/* export                                                              */
/* ------------------------------------------------------------------ */

function exportRows() {
  if (state.selection.size) {
    return Array.from(state.selection)
      .map((key) => state.rows.get(key))
      .filter(Boolean);
  }
  return Array.from(state.rows.values());
}

function currentQuery() {
  const typed = $("#queryInput").value.trim();
  if (typed) return typed;
  for (const row of state.rows.values()) {
    if (row.searchQuery) return row.searchQuery;
  }
  return "leads";
}

function fileName(extension) {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return "leadharvest-" + ETL.slugify(currentQuery()) + "-" + stamp + "." + extension;
}

function exportCsv() {
  const rows = exportRows();
  if (!rows.length) {
    toast("Nothing to export yet.");
    return;
  }
  downloadBlob(
    ETL.toCSV(rows),
    fileName("csv"),
    "text/csv;charset=utf-8"
  );
  toast("CSV saved — " + rows.length + " leads.");
  setStatusRight("CSV exported · " + rows.length + " leads");
}

function exportJson() {
  const rows = exportRows();
  if (!rows.length) {
    toast("Nothing to export yet.");
    return;
  }
  downloadBlob(
    ETL.toJSON(rows),
    fileName("json"),
    "application/json;charset=utf-8"
  );
  toast("JSON saved — " + rows.length + " leads.");
  setStatusRight("JSON exported · " + rows.length + " leads");
}

async function copyCsv() {
  const rows = exportRows();
  if (!rows.length) {
    toast("Nothing to copy yet.");
    return;
  }
  try {
    await navigator.clipboard.writeText(ETL.toCSV(rows));
    toast("CSV copied to clipboard.");
  } catch {
    toast("Could not copy. Try the CSV download instead.");
  }
}

/* ------------------------------------------------------------------ */
/* selection                                                           */
/* ------------------------------------------------------------------ */

function toggleSelection(key) {
  if (state.selection.has(key)) state.selection.delete(key);
  else state.selection.add(key);
  renderTable();
  renderButtons();
}

function selectShown() {
  visibleRows().forEach((row) => state.selection.add(row.dedupeKey));
  renderTable();
  renderButtons();
}

function clearSelection() {
  state.selection.clear();
  renderTable();
  renderButtons();
}

/* ------------------------------------------------------------------ */
/* clear                                                               */
/* ------------------------------------------------------------------ */

function clearRows() {
  if (state.busy && state.tabId) {
    sendToTab({ type: "LH_STOP" }).catch(() => {});
  }
  state.rows.clear();
  state.selection.clear();
  state.log = [];
  state.logKeys.clear();
  state.busy = false;
  state.scanning = false;
  state.enriching = false;
  state.phase = "idle";
  state.found = 0;
  state.enriched = 0;
  state.startedAt = 0;
  state.drawerKey = null;
  closeDrawer();
  chrome.storage.local.remove(SESSION_KEY).catch(() => {});
  renderAll();
  renderLog();
  setStatus("idle");
  setStatusRight("local · nothing uploaded");
  toast("Cleared all harvested data.");
}

/* ------------------------------------------------------------------ */
/* events                                                              */
/* ------------------------------------------------------------------ */

function bindEvents() {
  $("#startBtn").addEventListener("click", startScan);
  $("#stopBtn").addEventListener("click", stopJob);
  $("#enrichSelected").addEventListener("click", enrichSelected);
  $("#enrichAll").addEventListener("click", enrichAll);
  $("#openSearch").addEventListener("click", openSearch);
  $("#useCurrent").addEventListener("click", useCurrentPage);

  $("#selectAll").addEventListener("click", selectShown);
  $("#clearSel").addEventListener("click", clearSelection);
  $("#exportCsv").addEventListener("click", exportCsv);
  $("#exportJson").addEventListener("click", exportJson);
  $("#copyCsv").addEventListener("click", copyCsv);

  $("#clearAll").addEventListener("click", () => {
    const button = $("#clearAll");
    if (!state.clearArmed) {
      state.clearArmed = true;
      button.textContent = "Confirm clear";
      clearTimeout(state.clearTimer);
      state.clearTimer = setTimeout(() => {
        state.clearArmed = false;
        button.textContent = "Clear data";
      }, 3500);
      return;
    }
    clearTimeout(state.clearTimer);
    state.clearArmed = false;
    button.textContent = "Clear data";
    clearRows();
  });

  $("#clearLog").addEventListener("click", () => {
    state.log = [];
    state.logKeys.clear();
    renderLog();
  });

  $("#filter").addEventListener("input", renderTable);
  $("#qualityFilter").addEventListener("change", () => {
    state.qualityFilter = $("#qualityFilter").value;
    renderTable();
  });

  $("#checkAll").addEventListener("change", () => {
    const rows = visibleRows();
    if ($("#checkAll").checked) {
      rows.forEach((row) => state.selection.add(row.dedupeKey));
    } else {
      rows.forEach((row) => state.selection.delete(row.dedupeKey));
    }
    renderTable();
    renderButtons();
  });

  $("#rows").addEventListener("click", (event) => {
    const checkbox = event.target.closest("[data-check]");
    if (checkbox) {
      event.stopPropagation();
      toggleSelection(checkbox.dataset.check);
      return;
    }
    const link = event.target.closest("a");
    if (link) {
      event.stopPropagation();
      return;
    }
    const tr = event.target.closest("tr[data-key]");
    if (tr) openDrawer(tr.dataset.key);
  });

  document.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (state.sort.key === key) state.sort.dir *= -1;
      else {
        state.sort.key = key;
        state.sort.dir = 1;
      }
      renderSortIndicators();
      renderTable();
    });
  });

  $("#drawerClose").addEventListener("click", closeDrawer);
  $("#drawerEnrich").addEventListener("click", () => {
    const row = state.rows.get(state.drawerKey);
    if (!row) return;
    startEnrich([row]);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("#drawer").hidden) closeDrawer();
  });

  document.addEventListener("click", (event) => {
    if ($("#drawer").hidden) return;
    if (event.target.closest("#drawer")) return;
    if (event.target.closest("tr[data-key]")) return;
    closeDrawer();
  });

  $("#queryInput").addEventListener("input", saveSession);
  $("#maxResults").addEventListener("change", saveSession);
  $("#delay").addEventListener("change", saveSession);
  $("#autoScroll").addEventListener("change", saveSession);
  $("#enrichToggle").addEventListener("change", saveSession);
  $("#keepRows").addEventListener("change", saveSession);

  chrome.tabs.onActivated.addListener(debounce(refreshConnection, 350));
  chrome.tabs.onUpdated.addListener(
    debounce((tabId, info) => {
      if (tabId === state.tabId || info.url) refreshConnection();
    }, 400)
  );
  chrome.windows.onFocusChanged.addListener(debounce(refreshConnection, 350));

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (!message || message.type !== "LH_EVENT") return;
    if (sender.tab && (!state.tabId || sender.tab.id !== state.tabId)) return;
    handleEvent(message.kind, message.data);
  });
}

function handleEvent(kind, data) {
  if (kind === "ready") {
    refreshConnection();
    return;
  }
  if (kind === "row") {
    ingest(data);
    state.found = state.rows.size;
    renderStats();
    renderButtons();
    return;
  }
  if (kind === "progress") {
    applyProgress(data);
    return;
  }
  if (kind === "log") {
    appendLog(data);
    return;
  }
  if (kind === "done") {
    state.busy = false;
    state.scanning = false;
    state.enriching = false;
    state.phase = "idle";
    stopElapsed();
    setStatus(data && data.phase === "enrich" ? "enrichment done" : "scan done");
    appendLog({
      level: "ok",
      message:
        data && data.phase === "enrich"
          ? "Enrichment finished."
          : "Scan finished.",
      at: new Date().toISOString()
    });
    renderAll();
    saveSession();
    refreshConnection();
    return;
  }
  if (kind === "error") {
    state.busy = false;
    state.scanning = false;
    state.enriching = false;
    state.phase = "idle";
    stopElapsed();
    setStatus("error");
    appendLog({
      level: "error",
      message: (data && data.message) || "Unknown error.",
      at: new Date().toISOString()
    });
    toast((data && data.message) || "Something went wrong.");
    renderAll();
  }
}

function applyProgress(data) {
  if (!data) return;
  if (data.phase) state.phase = data.phase;
  if (data.found != null) state.found = data.found;
  if (data.enriched != null) state.enriched = data.enriched;
  state.scanning = !!data.running;
  state.enriching = !!data.enriching;
  state.busy = state.scanning || state.enriching;
  if (data.searchQuery && !$("#queryInput").value.trim()) {
    $("#queryInput").value = data.searchQuery;
  }
  if (state.busy && !state.startedAt) state.startedAt = Date.now();
  renderProgress();
  renderButtons();
  renderStats();
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  bindEvents();
  await loadSession();
  await refreshConnection();
  await syncFromContent();
  renderAll();
  renderLog();
  setStatus("idle");
  setStatusRight("local · nothing uploaded");
}

init();
