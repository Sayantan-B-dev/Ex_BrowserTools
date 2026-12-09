const els = {
  statusLine: document.getElementById("statusLine"),
  refreshBtn: document.getElementById("refreshBtn"),
  toggleBtn: document.getElementById("toggleBtn"),
  dbDot: document.getElementById("dbDot"),
  dbStatus: document.getElementById("dbStatus"),
  linkBtn: document.getElementById("linkBtn"),
  openFileBtn: document.getElementById("openFileBtn"),
  reconnectBtn: document.getElementById("reconnectBtn"),
  reloadBtn: document.getElementById("reloadBtn"),
  saveBtn: document.getElementById("saveBtn"),
  unlinkBtn: document.getElementById("unlinkBtn"),
  exportBtn: document.getElementById("exportBtn"),
  importBtn: document.getElementById("importBtn"),
  importInput: document.getElementById("importInput"),
  clearBtn: document.getElementById("clearBtn"),
  cards: document.getElementById("cards"),
  diagnostics: document.getElementById("diagnostics"),
  diagnosticsAt: document.getElementById("diagnosticsAt"),
  diagnosticsBtn: document.getElementById("diagnosticsBtn"),
  donut: document.getElementById("donut"),
  donutTotal: document.getElementById("donutTotal"),
  bars: document.getElementById("bars"),
  tabsBody: document.getElementById("tabsBody"),
  domainsBody: document.getElementById("domainsBody"),
  sessions: document.getElementById("sessions"),
  showClosed: document.getElementById("showClosed"),
  ownStats: document.getElementById("ownStats")
};

const COLORS = [
  "#4f8cff",
  "#22c55e",
  "#f59e0b",
  "#ef4444",
  "#a855f7",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
  "#f97316",
  "#14b8a6"
];

const fsSupported =
  typeof window.showSaveFilePicker === "function" &&
  typeof window.showOpenFilePicker === "function";

const IDB_NAME = "tracktab_db";
const IDB_STORE = "handles";
const IDB_KEY = "db";
const FRESH_MS = typeof TRACKTAB_FRESH_MS === "number" ? TRACKTAB_FRESH_MS : 10 * 60 * 1000;
const CLOSED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

let currentState = null;
let diagnostics = null;
let diagnosticsBusy = false;
let fileHandle = null;
let lastWrite = 0;
let lastWrittenUpdatedAt = 0;
let fileWriteTimer = null;
let syncing = false;

function send(type, payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, ...(payload || {}) }, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response || { ok: false, error: "No response" });
    });
  });
}

function setDbStatus(text, kind) {
  els.dbStatus.textContent = text;
  els.dbDot.className = "db-dot " + (kind || "");
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const request = tx.objectStore(IDB_STORE).get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function idbSet(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDel(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function mergeStates(local, file) {
  const base = local && typeof local === "object" ? local : {};
  const incoming = file && typeof file === "object" ? file : {};
  const out = JSON.parse(JSON.stringify(base));
  out.settings = { ...(base.settings || {}), ...(incoming.settings || {}) };
  out.system =
    incoming.system && (incoming.system.collectedAt || 0) > ((base.system && base.system.collectedAt) || 0)
      ? incoming.system
      : base.system || {};
  out.own = { ...(base.own || {}) };

  const tabs = { ...(base.tabs || {}) };
  for (const [id, tab] of Object.entries(incoming.tabs || {})) {
    if (!tab) continue;
    if (!tab.open && Date.now() - (tab.closedAt || tab.lastSeen || 0) > CLOSED_RETENTION_MS) {
      continue;
    }
    const current = tabs[id];
    if (!current) {
      tabs[id] = tab;
      continue;
    }
    const currentMetricsAt = (current.metrics && current.metrics.collectedAt) || 0;
    const incomingMetricsAt = (tab.metrics && tab.metrics.collectedAt) || 0;
    const localNewer = (current.lastSeen || 0) >= (tab.lastSeen || 0);
    tabs[id] = {
      ...current,
      ...tab,
      activeMs: Math.max(current.activeMs || 0, tab.activeMs || 0),
      upMs: Math.max(current.upMs || 0, tab.upMs || 0),
      visits: Math.max(current.visits || 0, tab.visits || 0),
      firstSeen: Math.min(
        current.firstSeen || Number.MAX_SAFE_INTEGER,
        tab.firstSeen || Number.MAX_SAFE_INTEGER
      ),
      lastSeen: Math.max(current.lastSeen || 0, tab.lastSeen || 0),
      open: localNewer ? Boolean(current.open) : Boolean(tab.open),
      closedAt: Math.max(current.closedAt || 0, tab.closedAt || 0),
      metrics: incomingMetricsAt >= currentMetricsAt ? tab.metrics : current.metrics
    };
  }
  out.tabs = tabs;

  const domains = { ...(base.domains || {}) };
  for (const [name, domain] of Object.entries(incoming.domains || {})) {
    const current = domains[name];
    if (!current) {
      domains[name] = domain;
      continue;
    }
    domains[name] = {
      ...current,
      ...domain,
      activeMs: Math.max(current.activeMs || 0, domain.activeMs || 0),
      upMs: Math.max(current.upMs || 0, domain.upMs || 0),
      visits: Math.max(current.visits || 0, domain.visits || 0),
      firstSeen: Math.min(
        current.firstSeen || Number.MAX_SAFE_INTEGER,
        domain.firstSeen || Number.MAX_SAFE_INTEGER
      ),
      lastSeen: Math.max(current.lastSeen || 0, domain.lastSeen || 0)
    };
  }
  out.domains = domains;

  const sessionMap = new Map();
  for (const session of [...(base.sessions || []), ...(incoming.sessions || [])]) {
    if (!session || !session.id) continue;
    const existing = sessionMap.get(session.id);
    if (
      !existing ||
      (session.end || 0) > (existing.end || 0) ||
      (session.ms || 0) > (existing.ms || 0)
    ) {
      sessionMap.set(session.id, session);
    }
  }
  out.sessions = Array.from(sessionMap.values())
    .sort((a, b) => (a.start || 0) - (b.start || 0))
    .slice(-500);
  out.updatedAt = Math.max(base.updatedAt || 0, incoming.updatedAt || 0);
  return out;
}

function metricsFreshness(tab, now) {
  const at = Number(now) || Date.now();
  const metrics = tab && tab.metrics;
  if (!tab || !tab.open) return { fresh: false, reason: "tab closed", age: null };
  if (!metrics) return { fresh: false, reason: "not scanned yet", age: null };
  const age = metrics.collectedAt ? Math.max(0, at - metrics.collectedAt) : null;
  if (!metrics.available) {
    return { fresh: false, reason: metrics.reason || "scan unavailable", age };
  }
  if (age == null) return { fresh: false, reason: "scan time missing", age: null };
  if (age > FRESH_MS) {
    return { fresh: false, reason: "last scan " + timeAgo(metrics.collectedAt), age };
  }
  if (!metrics.url) return { fresh: false, reason: "scan URL missing", age };
  if (tab.url && !samePageUrl(metrics.url, tab.url)) {
    return { fresh: false, reason: "page changed since scan", age };
  }
  return { fresh: true, reason: "fresh", age };
}

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function latestScanAt(tabs) {
  return tabs.reduce((latest, tab) => {
    const at = tab.metrics && tab.metrics.collectedAt ? tab.metrics.collectedAt : 0;
    return Math.max(latest, at);
  }, 0);
}

function freshScanTabs(tabs, now) {
  return tabs.filter((tab) => metricsFreshness(tab, now).fresh);
}

function render(state) {
  currentState = state;
  if (!state) return;

  const enabled = Boolean(state.settings && state.settings.enabled);
  els.toggleBtn.textContent = enabled ? "Pause tracking" : "Resume tracking";
  els.toggleBtn.classList.toggle("active", enabled);

  const now = Date.now();
  const tabs = Object.values(state.tabs || {}).filter((tab) => tab.domain !== "internal");
  const openTabs = tabs.filter((tab) => tab.open);
  const freshTabs = freshScanTabs(openTabs, now);
  const domains = Object.values(state.domains || {}).filter((domain) => domain.domain !== "internal");
  const totalActive = domains.reduce((sum, domain) => sum + (domain.activeMs || 0), 0);
  const totalUptime = openTabs.reduce((sum, tab) => sum + (tab.upMs || 0), 0);
  const scanAt = latestScanAt(freshTabs);

  els.statusLine.textContent = enabled
    ? openTabs.length +
      " open tabs, " +
      domains.length +
      " sites, " +
      freshTabs.length +
      (freshTabs.length === 1 ? " fresh scan" : " fresh scans") +
      (scanAt ? ", scanned " + timeAgo(scanAt) : "") +
      ", updated " +
      timeAgo(state.updatedAt)
    : "Tracking paused, updated " + timeAgo(state.updatedAt);

  renderCards(state, openTabs, freshTabs, domains, totalActive, totalUptime, scanAt);
  renderDonut(domains);
  renderBars(openTabs);
  renderTabsTable(tabs);
  renderDomainsTable(domains, tabs);
  renderSessions(state.sessions || []);
  renderOwn(state, freshTabs, scanAt);
  if (diagnostics) renderDiagnostics(diagnostics);
}

function renderCards(state, openTabs, freshTabs, domains, totalActive, totalUptime, scanAt) {
  const memory = state.system && state.system.memory;
  const memoryText =
    memory && memory.capacity
      ? formatBytes(memory.capacity - memory.availableCapacity) + " / " + formatBytes(memory.capacity)
      : "n/a";
  const cpuText =
    state.system && typeof state.system.cpuUsage === "number"
      ? state.system.cpuUsage + "%"
      : "n/a";

  const latestNetwork = freshTabs
    .filter((tab) => tab.metrics && tab.metrics.conn)
    .sort((a, b) => (b.metrics.collectedAt || 0) - (a.metrics.collectedAt || 0))[0];
  const networkText = latestNetwork
    ? latestNetwork.metrics.conn.effectiveType || "unknown"
    : "n/a";

  const originStorage = new Map();
  for (const tab of freshTabs) {
    const metrics = tab.metrics;
    if (!metrics || !metrics.storage || !metrics.storage.usage) continue;
    const origin = safeOrigin(metrics.url || tab.url);
    if (!origin) continue;
    originStorage.set(origin, Math.max(originStorage.get(origin) || 0, metrics.storage.usage));
  }
  const storageBytes = Array.from(originStorage.values()).reduce((sum, value) => sum + value, 0);

  const heapBytes = freshTabs.reduce(
    (sum, tab) => sum + ((tab.metrics && tab.metrics.mem && tab.metrics.mem.used) || 0),
    0
  );

  const cards = [
    ["Open tabs", String(openTabs.length), "live tabs"],
    ["Sites", String(domains.length), "tracked domains"],
    ["Active time", formatDuration(totalActive), "watched tab only"],
    ["Uptime", formatDuration(totalUptime), "open tabs"],
    ["Fresh scans", freshTabs.length + " / " + openTabs.length, scanAt ? "scanned " + timeAgo(scanAt) : "none fresh"],
    ["System CPU", cpuText, state.system && state.system.collectedAt ? "sampled " + timeAgo(state.system.collectedAt) : "system wide"],
    ["Memory", memoryText, "system wide"],
    ["JS heap", formatBytes(heapBytes), "fresh page scans"],
    ["Network", networkText, latestNetwork ? "latest fresh scan" : "no fresh scan"],
    ["Origin storage", formatBytes(storageBytes), originStorage.size + " unique origins"]
  ];

  els.cards.innerHTML = cards
    .map(
      ([label, value, hint]) =>
        '<div class="card">' +
        '<span class="card-label">' +
        escapeHtml(label) +
        "</span>" +
        '<span class="card-value">' +
        escapeHtml(value) +
        "</span>" +
        '<span class="card-hint">' +
        escapeHtml(hint) +
        "</span>" +
        "</div>"
    )
    .join("");
}

function renderDonut(domains) {
  const items = domains
    .filter((domain) => (domain.activeMs || 0) > 0)
    .sort((a, b) => b.activeMs - a.activeMs);
  const total = items.reduce((sum, domain) => sum + domain.activeMs, 0);
  els.donutTotal.textContent = total ? formatDuration(total) : "";

  if (!total) {
    els.donut.innerHTML = '<div class="empty">No active time recorded yet.</div>';
    return;
  }

  const top = items.slice(0, 8);
  const rest = items.slice(8);
  if (rest.length) {
    top.push({
      domain: "Other",
      activeMs: rest.reduce((sum, domain) => sum + domain.activeMs, 0)
    });
  }

  const radius = 70;
  const stroke = 26;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  let circles = "";

  top.forEach((item, index) => {
    const fraction = item.activeMs / total;
    const dash = fraction * circumference;
    circles +=
      '<circle cx="90" cy="90" r="' +
      radius +
      '" fill="none" stroke="' +
      COLORS[index % COLORS.length] +
      '" stroke-width="' +
      stroke +
      '" stroke-dasharray="' +
      dash +
      " " +
      (circumference - dash) +
      '" stroke-dashoffset="' +
      -offset +
      '" transform="rotate(-90 90 90)"></circle>';
    offset += dash;
  });

  const legend = top
    .map((item, index) => {
      const pct = Math.round((item.activeMs / total) * 100);
      return (
        '<div class="legend-row">' +
        '<span class="legend-dot" style="background:' +
        COLORS[index % COLORS.length] +
        '"></span>' +
        '<span class="legend-name" title="' +
        escapeHtml(item.domain) +
        '">' +
        escapeHtml(item.domain) +
        "</span>" +
        '<span class="legend-value">' +
        formatDuration(item.activeMs) +
        "</span>" +
        '<span class="legend-pct">' +
        pct +
        "%</span>" +
        "</div>"
      );
    })
    .join("");

  els.donut.innerHTML =
    '<div class="donut">' +
    '<svg viewBox="0 0 180 180" role="img" aria-label="Time by site">' +
    '<circle cx="90" cy="90" r="' +
    radius +
    '" fill="none" stroke="var(--line)" stroke-width="' +
    stroke +
    '"></circle>' +
    circles +
    '<text x="90" y="86" text-anchor="middle" class="donut-total">' +
    formatDuration(total) +
    "</text>" +
    '<text x="90" y="104" text-anchor="middle" class="donut-sub">total active</text>' +
    "</svg>" +
    '<div class="legend">' +
    legend +
    "</div>" +
    "</div>";
}

function renderBars(openTabs) {
  const items = openTabs
    .filter((tab) => (tab.activeMs || 0) > 0)
    .sort((a, b) => b.activeMs - a.activeMs)
    .slice(0, 8);

  if (!items.length) {
    els.bars.innerHTML = '<div class="empty">No active time recorded yet.</div>';
    return;
  }

  const max = items[0].activeMs || 1;
  els.bars.innerHTML = items
    .map((tab) => {
      const pct = Math.max(2, Math.round((tab.activeMs / max) * 100));
      const label = tab.domain || tab.title || "unknown";
      return (
        '<div class="bar-row">' +
        '<span class="bar-label" title="' +
        escapeHtml(tab.title || tab.domain) +
        '">' +
        escapeHtml(label) +
        "</span>" +
        '<span class="bar-track"><span class="bar-fill" style="width:' +
        pct +
        '%"></span></span>' +
        '<span class="bar-value">' +
        formatDuration(tab.activeMs) +
        "</span>" +
        "</div>"
      );
    })
    .join("");
}

function renderTabsTable(tabs) {
  const showClosed = els.showClosed.checked;
  let list = tabs.slice().sort((a, b) => {
    if (a.open !== b.open) return a.open ? -1 : 1;
    return (b.activeMs || 0) - (a.activeMs || 0);
  });

  if (!showClosed) list = list.filter((tab) => tab.open);
  list = list.slice(0, 200);

  if (!list.length) {
    els.tabsBody.innerHTML = '<tr><td colspan="12" class="empty">No tabs tracked yet.</td></tr>';
    return;
  }

  els.tabsBody.innerHTML = list
    .map((tab) => {
      const metrics = tab.metrics || {};
      const freshness = metricsFreshness(tab);
      const stale = !freshness.fresh;
      const staleClass = stale ? " stale-cell" : "";
      const staleTitle = stale ? "Stale: " + freshness.reason + ". " : "";
      const memory = metrics.mem && metrics.mem.used ? formatBytes(metrics.mem.used) : "n/a";
      const memoryTitle = metrics.mem
        ? staleTitle + "used " + formatBytes(metrics.mem.used) + " of " + formatBytes(metrics.mem.limit)
        : staleTitle + "JS heap not exposed";
      const network = metrics.conn && metrics.conn.effectiveType ? metrics.conn.effectiveType : "n/a";
      const networkTitle = metrics.conn
        ? staleTitle + metrics.conn.downlink + " Mbps, " + metrics.conn.rtt + " ms RTT"
        : staleTitle + "connection info not exposed";
      const lag = metrics.available && typeof metrics.lagMs === "number" ? metrics.lagMs + " ms" : "n/a";
      const lagTitle =
        metrics.visibility === "hidden"
          ? staleTitle + "lag is not sampled while the tab is hidden"
          : staleTitle + "event loop delay proxy";
      const resources = metrics.available
        ? formatNumber(metrics.resources) + " · " + formatBytes(metrics.transferBytes)
        : "n/a";
      const resourceTitle = metrics.available
        ? staleTitle +
          "decoded " +
          formatBytes(metrics.decodedBytes) +
          ", " +
          formatNumber(metrics.cachedResources) +
          " cached"
        : staleTitle + "not scanned";
      const media = metrics.available
        ? formatNumber(metrics.imageCount) +
          " img / " +
          formatNumber(metrics.streamCount) +
          " stream"
        : "n/a";
      const mediaTitle = metrics.available
        ? staleTitle +
          "image bytes " +
          formatBytes(metrics.imageBytes) +
          "; video/audio resources " +
          formatNumber(metrics.streamCount)
        : staleTitle + "not scanned";
      const storage = metrics.storage && metrics.storage.usage ? formatBytes(metrics.storage.usage) : "n/a";
      const storageDetails = metrics.storage && metrics.storage.usageDetails
        ? Object.entries(metrics.storage.usageDetails)
            .filter(([, value]) => value > 0)
            .map(([key, value]) => key + " " + formatBytes(value))
            .join(", ")
        : "";
      const storageTitle = metrics.storage
        ? staleTitle +
          "origin storage; quota " +
          formatBytes(metrics.storage.quota) +
          (storageDetails ? "; " + storageDetails : "")
        : staleTitle + "origin storage not exposed";
      const title = tab.title || tab.url || "";
      const status = tab.open ? "" : ' <span class="badge">closed</span>';
      const scanLabel = tab.open
        ? freshness.fresh
          ? "fresh · " + timeAgo(metrics.collectedAt)
          : freshness.age == null
            ? "never"
            : timeAgo(metrics.collectedAt)
        : "closed";
      const scanClass = tab.open ? (freshness.fresh ? "fresh" : "stale") : "closed";
      const scanTitle = tab.open
        ? freshness.reason + (metrics.url ? " · " + metrics.url : "")
        : "closed tab; metrics are historical";

      return (
        '<tr class="' +
        (tab.open ? "" : "closed-row") +
        (stale ? " stale-row" : "") +
        '">' +
        '<td class="site"><span class="site-name" title="' +
        escapeHtml(tab.domain) +
        '">' +
        escapeHtml(tab.domain || "unknown") +
        "</span>" +
        status +
        "</td>" +
        '<td class="title-cell" title="' +
        escapeHtml(title) +
        '">' +
        escapeHtml(title) +
        (stale ? ' <span class="badge stale">' + (tab.open ? "stale" : "archived") + "</span>" : "") +
        "</td>" +
        "<td>" +
        formatDuration(tab.activeMs) +
        "</td>" +
        "<td>" +
        formatDuration(tab.upMs) +
        "</td>" +
        '<td class="' +
        staleClass.trim() +
        '" title="' +
        escapeHtml(memoryTitle) +
        '">' +
        memory +
        "</td>" +
        '<td class="' +
        staleClass.trim() +
        '" title="' +
        escapeHtml(networkTitle) +
        '">' +
        escapeHtml(network) +
        "</td>" +
        '<td class="' +
        staleClass.trim() +
        '" title="' +
        escapeHtml(lagTitle) +
        '">' +
        lag +
        "</td>" +
        '<td><span class="scan-badge ' +
        scanClass +
        '" title="' +
        escapeHtml(scanTitle) +
        '">' +
        scanLabel +
        "</span></td>" +
        '<td class="' +
        staleClass.trim() +
        '" title="' +
        escapeHtml(resourceTitle) +
        '">' +
        resources +
        "</td>" +
        '<td class="' +
        staleClass.trim() +
        '" title="' +
        escapeHtml(mediaTitle) +
        '">' +
        media +
        "</td>" +
        '<td class="' +
        staleClass.trim() +
        '" title="' +
        escapeHtml(storageTitle) +
        '">' +
        storage +
        "</td>" +
        '<td class="row-actions">' +
        (tab.open
          ? '<button class="icon-btn" data-action="collect" data-tab="' +
            tab.id +
            '" type="button">Scan</button>'
          : "") +
        '<button class="icon-btn danger" data-action="delete-tab" data-tab="' +
        tab.id +
        '" type="button">Delete</button>' +
        "</td>" +
        "</tr>"
      );
    })
    .join("");
}

function renderDomainsTable(domains, tabs) {
  const sorted = domains.slice().sort((a, b) => (b.activeMs || 0) - (a.activeMs || 0));

  if (!sorted.length) {
    els.domainsBody.innerHTML = '<tr><td colspan="7" class="empty">No sites tracked yet.</td></tr>';
    return;
  }

  const tabCounts = {};
  for (const tab of tabs) {
    if (!tab.open) continue;
    tabCounts[tab.domain] = (tabCounts[tab.domain] || 0) + 1;
  }

  els.domainsBody.innerHTML = sorted
    .map(
      (domain) =>
        "<tr>" +
        '<td class="site">' +
        escapeHtml(domain.domain) +
        "</td>" +
        "<td>" +
        formatDuration(domain.activeMs) +
        "</td>" +
        "<td>" +
        formatDuration(domain.upMs) +
        "</td>" +
        "<td>" +
        formatNumber(domain.visits) +
        "</td>" +
        "<td>" +
        formatNumber(tabCounts[domain.domain] || 0) +
        "</td>" +
        "<td>" +
        (domain.lastSeen ? timeAgo(domain.lastSeen) : "never") +
        "</td>" +
        '<td class="row-actions">' +
        '<button class="icon-btn danger" data-action="delete-domain" data-domain="' +
        escapeHtml(domain.domain) +
        '" type="button">Delete</button>' +
        "</td>" +
        "</tr>"
    )
    .join("");
}

function renderSessions(sessions) {
  const list = sessions
    .slice()
    .sort((a, b) => (b.start || 0) - (a.start || 0))
    .slice(0, 12);

  if (!list.length) {
    els.sessions.innerHTML = '<div class="empty">No sessions recorded yet.</div>';
    return;
  }

  const today = new Date();
  els.sessions.innerHTML = list
    .map((session) => {
      const date = new Date(session.start);
      const sameDay =
        date.getFullYear() === today.getFullYear() &&
        date.getMonth() === today.getMonth() &&
        date.getDate() === today.getDate();
      const when = sameDay
        ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : date.toLocaleString([], {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit"
          });
      return (
        '<div class="session-row">' +
        '<span class="session-domain">' +
        escapeHtml(session.domain) +
        "</span>" +
        '<span class="session-time" title="' +
        escapeHtml(date.toLocaleString()) +
        '">' +
        escapeHtml(when) +
        "</span>" +
        '<span class="session-dur">' +
        formatDuration(session.ms) +
        "</span>" +
        "</div>"
      );
    })
    .join("");
}

function renderOwn(state, freshTabs, scanAt) {
  const own = state.own || {};
  const dashHeap =
    performance.memory && performance.memory.usedJSHeapSize
      ? formatBytes(performance.memory.usedJSHeapSize)
      : "n/a";
  const allOpen = Object.values(state.tabs || {}).filter(
    (tab) => tab.open && tab.domain !== "internal"
  );
  const staleOpen = allOpen.length - freshTabs.length;

  const items = [
    ["Worker starts", formatNumber(own.boots)],
    ["Ticks", formatNumber(own.ticks)],
    ["Metric scans", formatNumber(own.collects)],
    ["Last scan", own.lastCollect ? timeAgo(own.lastCollect) : "never"],
    ["Scan time", own.collectMs ? formatNumber(own.collectMs) + " ms" : "n/a"],
    ["Fresh scans", freshTabs.length + " / " + allOpen.length],
    ["Stale open tabs", formatNumber(Math.max(0, staleOpen))],
    ["Latest scan", scanAt ? timeAgo(scanAt) : "never"],
    ["System sample", state.system && state.system.collectedAt ? timeAgo(state.system.collectedAt) : "never"],
    ["Storage", own.storageBytes ? formatBytes(own.storageBytes) : "n/a"],
    ["Dashboard heap", dashHeap],
    ["Dashboard DOM", formatNumber(document.getElementsByTagName("*").length)],
    ["File save", lastWrite ? timeAgo(lastWrite) : "never"]
  ];

  els.ownStats.innerHTML = items
    .map(
      ([label, value]) =>
        '<div class="own-item">' +
        '<span class="own-label">' +
        escapeHtml(label) +
        "</span>" +
        '<span class="own-value">' +
        escapeHtml(value) +
        "</span>" +
        "</div>"
    )
    .join("");
}

function diagRow(label, value, options) {
  const opts = options || {};
  return (
    '<div class="diag-row"' +
    (opts.title ? ' title="' + escapeHtml(opts.title) + '"' : "") +
    '><span class="diag-label">' +
    escapeHtml(label) +
    '</span><span class="diag-value' +
    (opts.mono ? " mono" : "") +
    '">' +
    (opts.html ? value : escapeHtml(value)) +
    "</span></div>"
  );
}

function stateBadge(state, text) {
  return (
    '<span class="state-badge state-' +
    escapeHtml(state) +
    '">' +
    escapeHtml(text) +
    "</span>"
  );
}

function diagGroup(title, rows, hint) {
  return (
    '<div class="diag-group"><h3>' +
    escapeHtml(title) +
    '</h3><div class="diag-rows">' +
    rows.join("") +
    "</div>" +
    (hint ? '<p class="diag-hint">' + escapeHtml(hint) + "</p>" : "") +
    "</div>"
  );
}

function renderDiagnostics(diag) {
  if (!diag || !els.diagnostics) return;
  els.diagnosticsAt.textContent = "scanned " + timeAgo(diag.collectedAt);

  const groups = [];

  const aiRows = [];
  if (diag.ai && diag.ai.models && diag.ai.models.length) {
    for (const model of diag.ai.models) {
      aiRows.push(
        diagRow(model.name, stateBadge(model.state, model.label), {
          html: true,
          title: model.raw ? "API value: " + model.raw : ""
        })
      );
    }
    aiRows.push(
      diagRow("Ready models", diag.ai.ready + " / " + diag.ai.models.length)
    );
  } else {
    aiRows.push(diagRow("Built-in AI API", "not exposed by this browser"));
  }
  groups.push(
    diagGroup(
      "Built-in AI models",
      aiRows,
      "Availability only. TrackTab never downloads or runs a model; Chrome does not expose raw model files."
    )
  );

  const gpuRows = [];
  if (diag.gpu) {
    gpuRows.push(diagRow("WebGPU", diag.gpu.supported ? "available" : "not exposed"));
    if (diag.gpu.adapter) {
      if (diag.gpu.adapter.vendor) gpuRows.push(diagRow("Vendor", diag.gpu.adapter.vendor));
      if (diag.gpu.adapter.architecture)
        gpuRows.push(diagRow("Architecture", diag.gpu.adapter.architecture));
      if (diag.gpu.adapter.device) gpuRows.push(diagRow("Device", diag.gpu.adapter.device));
      if (diag.gpu.adapter.description)
        gpuRows.push(diagRow("Description", diag.gpu.adapter.description));
      gpuRows.push(
        diagRow(
          "Features",
          diag.gpu.features.length ? formatNumber(diag.gpu.features.length) + " advertised" : "none",
          { title: diag.gpu.features.join(", ") }
        )
      );
    } else if (diag.gpu.reason) {
      gpuRows.push(diagRow("Adapter", diag.gpu.reason));
    }
  }
  const hardware = diag.hardware || {};
  const cpu = diag.system && diag.system.cpu;
  const memory = diag.system && diag.system.memory;
  if (cpu) {
    gpuRows.push(diagRow("CPU", cpu.modelName || "unknown"));
    gpuRows.push(diagRow("CPU cores", formatNumber(cpu.numOfProcessors)));
  } else if (hardware.cores != null) {
    gpuRows.push(diagRow("Logical cores", formatNumber(hardware.cores)));
  }
  if (memory) {
    gpuRows.push(
      diagRow(
        "System memory",
        formatBytes(memory.capacity - memory.availableCapacity) +
          " / " +
          formatBytes(memory.capacity)
      )
    );
  }
  if (hardware.deviceMemory != null) {
    gpuRows.push(diagRow("Device memory hint", hardware.deviceMemory + " GB"));
  }
  if (hardware.screen) {
    gpuRows.push(
      diagRow(
        "Screen",
        hardware.screen.width +
          "×" +
          hardware.screen.height +
          " @ " +
          (hardware.screen.devicePixelRatio || 1) +
          "x"
      )
    );
  }
  groups.push(diagGroup("Hardware & graphics", gpuRows));

  const browserRows = [];
  const browser = diag.browser || {};
  if (browser.brands && browser.brands.length) {
    browserRows.push(
      diagRow(
        "Brands",
        browser.brands.map((brand) => brand.brand + " " + brand.version).join(", ")
      )
    );
  }
  if (browser.highEntropy) {
    const high = browser.highEntropy;
    if (high.fullVersionList) {
      browserRows.push(
        diagRow(
          "Full versions",
          high.fullVersionList.map((brand) => brand.brand + " " + brand.version).join(", ")
        )
      );
    }
    if (high.architecture) {
      browserRows.push(
        diagRow(
          "Architecture",
          high.architecture + (high.bitness ? " (" + high.bitness + "-bit)" : "")
        )
      );
    }
    if (high.platformVersion) browserRows.push(diagRow("Platform version", high.platformVersion));
  }
  if (browser.platform) browserRows.push(diagRow("Platform", browser.platform));
  if (browser.mobile != null) browserRows.push(diagRow("Mobile", browser.mobile ? "yes" : "no"));
  if (hardware.timezone) browserRows.push(diagRow("Timezone", hardware.timezone));
  if (hardware.languages && hardware.languages.length) {
    browserRows.push(diagRow("Languages", hardware.languages.join(", ")));
  }
  if (browser.userAgent) {
    browserRows.push(
      diagRow("User agent", browser.userAgent, {
        mono: true,
        title: browser.userAgent
      })
    );
  }
  groups.push(diagGroup("Browser identity", browserRows));

  const network = diag.network || {};
  groups.push(
    diagGroup("Network", [
      diagRow("Online", network.online ? "yes" : "no"),
      diagRow("Effective type", network.effectiveType || "unknown"),
      diagRow(
        "Downlink",
        network.downlink == null ? "n/a" : network.downlink + " Mbps"
      ),
      diagRow("RTT", network.rtt == null ? "n/a" : network.rtt + " ms"),
      diagRow(
        "Save data",
        network.saveData == null ? "n/a" : network.saveData ? "on" : "off"
      )
    ])
  );

  const storageRows = [];
  const storage = diag.storage || {};
  if (storage.supported) {
    storageRows.push(
      diagRow(
        "Origin storage",
        formatBytes(storage.usage) + " / " + formatBytes(storage.quota)
      )
    );
    storageRows.push(
      diagRow(
        "Persisted",
        storage.persisted == null ? "n/a" : storage.persisted ? "yes" : "no"
      )
    );
    if (storage.usageDetails) {
      const detail = Object.entries(storage.usageDetails)
        .filter(([, value]) => value > 0)
        .map(([key, value]) => key + " " + formatBytes(value))
        .join(", ");
      if (detail) storageRows.push(diagRow("Usage detail", detail));
    }
  } else {
    storageRows.push(diagRow("Origin storage", "not exposed"));
  }
  const disks = (diag.system && diag.system.disks) || [];
  if (disks.length) {
    for (const disk of disks) {
      storageRows.push(
        diagRow(
          disk.name || disk.id || "Disk",
          formatBytes(disk.availableCapacity) + " free / " + formatBytes(disk.capacity),
          { title: disk.type || "" }
        )
      );
    }
  }
  groups.push(diagGroup("Storage", storageRows));

  const permissionRows = [];
  if (diag.permissions && diag.permissions.length) {
    for (const permission of diag.permissions) {
      if (permission.state === "unsupported") continue;
      permissionRows.push(
        diagRow(
          permission.name,
          stateBadge(permission.state, permission.state),
          { html: true }
        )
      );
    }
  }
  if (!permissionRows.length) {
    permissionRows.push(diagRow("Permissions API", "not exposed"));
  }
  groups.push(
    diagGroup("Permission states", permissionRows, "No permission prompt is triggered by this scan.")
  );

  const mediaRows = [];
  const media = diag.media;
  if (media && media.supported) {
    mediaRows.push(diagRow("Cameras", formatNumber(media.videoInput)));
    mediaRows.push(diagRow("Microphones", formatNumber(media.audioInput)));
    mediaRows.push(diagRow("Speakers", formatNumber(media.audioOutput)));
    mediaRows.push(
      diagRow(
        "Device labels",
        media.labelsAvailable ? "visible" : "hidden until a permission is granted"
      )
    );
  } else {
    mediaRows.push(diagRow("Media devices", "not exposed"));
  }
  groups.push(diagGroup("Media devices", mediaRows));

  const batteryRows = [];
  const battery = diag.battery;
  if (battery && battery.supported && battery.level != null) {
    batteryRows.push(
      diagRow("Level", Math.round(battery.level * 100) + "%")
    );
    batteryRows.push(diagRow("Charging", battery.charging ? "yes" : "no"));
    if (battery.charging && Number.isFinite(battery.chargingTime)) {
      batteryRows.push(diagRow("Full in", formatDuration(battery.chargingTime * 1000)));
    }
    if (!battery.charging && Number.isFinite(battery.dischargingTime)) {
      batteryRows.push(
        diagRow("Empty in", formatDuration(battery.dischargingTime * 1000))
      );
    }
  } else {
    batteryRows.push(diagRow("Battery", "not exposed"));
  }
  groups.push(diagGroup("Battery", batteryRows));

  const extensionRows = [];
  if (diag.extension) {
    extensionRows.push(diagRow("TrackTab version", diag.extension.version));
  }
  if (diag.platform) {
    extensionRows.push(
      diagRow("Operating system", diag.platform.os + " · " + diag.platform.arch)
    );
  }
  if (diag.idle) extensionRows.push(diagRow("Idle state", diag.idle));
  if (hardware.maxTouchPoints != null)
    extensionRows.push(diagRow("Touch points", formatNumber(hardware.maxTouchPoints)));
  if (hardware.pdfViewerEnabled != null)
    extensionRows.push(diagRow("PDF viewer", hardware.pdfViewerEnabled ? "enabled" : "disabled"));
  extensionRows.push(
    diagRow("Cross-origin isolated", hardware.crossOriginIsolated ? "yes" : "no")
  );
  groups.push(diagGroup("Extension context", extensionRows));

  els.diagnostics.innerHTML = groups.join("");
}

async function collectDiagnostics() {
  if (diagnosticsBusy) return;
  diagnosticsBusy = true;
  if (els.diagnosticsBtn) {
    els.diagnosticsBtn.disabled = true;
    els.diagnosticsBtn.textContent = "Scanning...";
  }
  try {
    if (self.TrackTabDiagnostics) {
      diagnostics = await self.TrackTabDiagnostics.collect();
      renderDiagnostics(diagnostics);
    }
  } catch (error) {
    if (els.diagnostics) {
      els.diagnostics.innerHTML =
        '<div class="empty">Diagnostics unavailable: ' +
        escapeHtml(String((error && error.message) || error)) +
        "</div>";
    }
    if (els.diagnosticsAt) els.diagnosticsAt.textContent = "scan failed";
  } finally {
    diagnosticsBusy = false;
    if (els.diagnosticsBtn) {
      els.diagnosticsBtn.disabled = false;
      els.diagnosticsBtn.textContent = "Re-scan";
    }
  }
}

async function refreshState() {
  const response = await send("getState");
  if (response.ok) render(response.state);
}

async function refreshMetrics() {
  els.refreshBtn.disabled = true;
  els.refreshBtn.textContent = "Scanning...";
  try {
    const response = await send("collect");
    if (response.ok) {
      render(response.state);
      scheduleFileWrite();
    }
    await collectDiagnostics();
  } finally {
    els.refreshBtn.disabled = false;
    els.refreshBtn.textContent = "Refresh metrics";
  }
}

async function toggleTracking() {
  const enabled = !(currentState && currentState.settings && currentState.settings.enabled);
  const response = await send("setEnabled", { enabled });
  if (response.ok) {
    render(response.state);
    scheduleFileWrite();
  }
}

function scheduleFileWrite() {
  if (!fileHandle) return;
  clearTimeout(fileWriteTimer);
  fileWriteTimer = setTimeout(() => {
    writeStateToFile().catch(() => {});
  }, 1500);
}

async function readStateFromFile() {
  if (!fileHandle) return null;
  const file = await fileHandle.getFile();
  const text = await file.text();
  if (!text.trim()) return null;
  return JSON.parse(text);
}

async function writeStateToFile() {
  if (!fileHandle) {
    setDbStatus("No file linked.", "warn");
    return false;
  }

  try {
    const permission = await fileHandle.queryPermission({ mode: "readwrite" });
    if (permission !== "granted") {
      setDbStatus("File permission needed. Click Reconnect.", "warn");
      return false;
    }

    const state = currentState || (await send("getState")).state;
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(state, null, 2));
    await writable.close();

    lastWrite = Date.now();
    lastWrittenUpdatedAt = state.updatedAt || 0;
    const openTabs = Object.values(state.tabs || {}).filter(
      (tab) => tab.open && tab.domain !== "internal"
    );
    const freshTabs = freshScanTabs(openTabs, Date.now());
    renderOwn(state, freshTabs, latestScanAt(freshTabs));
    return true;
  } catch (error) {
    setDbStatus("Write failed: " + (error.message || error), "error");
    return false;
  }
}

async function autoSync() {
  if (!fileHandle || syncing) return;
  syncing = true;

  try {
    const local = currentState || (await send("getState")).state;
    const file = await readStateFromFile();
    const merged = file ? mergeStates(local, file) : local;
    const response = await send("importState", { state: merged });

    if (response.ok) {
      render(response.state);
      await writeStateToFile();
      setDbStatus("Synced with " + fileHandle.name, "ok");
    }
  } catch (error) {
    setDbStatus("Sync failed: " + (error.message || error), "error");
  } finally {
    syncing = false;
  }
}

async function linkFile() {
  if (!fsSupported) {
    setDbStatus("Auto sync to a file needs the File System Access API. Use Download copy instead.", "warn");
    return;
  }

  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: "tracktab.txt",
      startIn: "documents",
      types: [
        {
          description: "TrackTab database",
          accept: { "text/plain": [".txt"] }
        }
      ]
    });

    fileHandle = handle;
    await idbSet(IDB_KEY, handle);
    els.reconnectBtn.classList.add("hidden");

    const saved = await writeStateToFile();
    if (saved) {
      setDbStatus("Linked to " + handle.name + ". Data saved.", "ok");
    }
  } catch (error) {
    if (error && error.name === "AbortError") return;
    setDbStatus("Link failed: " + (error.message || error), "error");
  }
}

async function openExistingFile() {
  if (!fsSupported) {
    els.importInput.click();
    return;
  }

  try {
    const handles = await window.showOpenFilePicker({
      multiple: false,
      types: [
        {
          description: "TrackTab database",
          accept: { "text/plain": [".txt", ".json"] }
        }
      ]
    });

    const handle = handles && handles[0];
    if (!handle) return;

    let permission = await handle.queryPermission({ mode: "readwrite" });
    if (permission !== "granted") {
      permission = await handle.requestPermission({ mode: "readwrite" });
    }
    if (permission !== "granted") {
      setDbStatus("Permission denied.", "error");
      return;
    }

    fileHandle = handle;
    await idbSet(IDB_KEY, handle);
    els.reconnectBtn.classList.add("hidden");
    await autoSync();
  } catch (error) {
    if (error && error.name === "AbortError") return;
    setDbStatus("Open failed: " + (error.message || error), "error");
  }
}

async function reconnectFile() {
  if (!fileHandle) return;

  try {
    const permission = await fileHandle.requestPermission({ mode: "readwrite" });
    if (permission !== "granted") {
      setDbStatus("Permission denied.", "error");
      return;
    }
    els.reconnectBtn.classList.add("hidden");
    await autoSync();
  } catch (error) {
    setDbStatus("Reconnect failed: " + (error.message || error), "error");
  }
}

async function reloadFromFile() {
  if (!fileHandle) {
    setDbStatus("No file linked. Click Link file first.", "warn");
    return;
  }
  await autoSync();
}

async function unlinkFile() {
  fileHandle = null;
  lastWrittenUpdatedAt = 0;
  try {
    await idbDel(IDB_KEY);
  } catch {}
  els.reconnectBtn.classList.add("hidden");
  setDbStatus("Database unlinked. Tracking still saved in browser storage.", "warn");
}

function exportJson() {
  const state = currentState;
  if (!state) return;

  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "tracktab-export-" + new Date().toISOString().slice(0, 10) + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function importJson(file) {
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const local = currentState || (await send("getState")).state;
    const merged = mergeStates(local, parsed);
    const response = await send("importState", { state: merged });

    if (response.ok) {
      render(response.state);
      if (fileHandle) await writeStateToFile();
      setDbStatus("Imported " + file.name, "ok");
    }
  } catch (error) {
    setDbStatus("Import failed: " + (error.message || error), "error");
  } finally {
    els.importInput.value = "";
  }
}

async function clearAll() {
  const confirmed = confirm("Delete all tracked tabs, sites, and sessions? This cannot be undone.");
  if (!confirmed) return;

  const response = await send("clearAll");
  if (response.ok) {
    render(response.state);
    if (fileHandle) await writeStateToFile();
    setDbStatus("All tracking data cleared.", "warn");
  }
}

async function loadStoredHandle() {
  if (!fsSupported) {
    setDbStatus(
      "Browser storage only. This browser blocks auto sync to a file, so use Download copy to back up and Import JSON to restore.",
      "warn"
    );
    return;
  }

  try {
    fileHandle = await idbGet(IDB_KEY);
  } catch {
    fileHandle = null;
  }

  if (!fileHandle) {
    setDbStatus("Database not linked. Click Link file and choose Documents/tracktab.txt.", "warn");
    return;
  }

  try {
    const permission = await fileHandle.queryPermission({ mode: "readwrite" });
    if (permission === "granted") {
      setDbStatus("Linked to " + fileHandle.name, "ok");
      els.reconnectBtn.classList.add("hidden");
      await autoSync();
    } else {
      setDbStatus("Permission needed for " + fileHandle.name + ". Click Reconnect.", "warn");
      els.reconnectBtn.classList.remove("hidden");
    }
  } catch {
    fileHandle = null;
    setDbStatus("Linked file is no longer available. Link again.", "error");
  }
}

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;

  const action = target.dataset.action;

  if (action === "collect") {
    target.disabled = true;
    await send("collectTab", { tabId: Number(target.dataset.tab) });
    target.disabled = false;
    await refreshState();
    scheduleFileWrite();
  }

  if (action === "delete-tab") {
    if (!confirm("Delete this tab record?")) return;
    const response = await send("deleteTab", { tabId: Number(target.dataset.tab) });
    if (response.ok) {
      render(response.state);
      if (fileHandle) await writeStateToFile();
    }
  }

  if (action === "delete-domain") {
    if (!confirm("Delete this site, its tabs, and its sessions?")) return;
    const response = await send("deleteDomain", { domain: target.dataset.domain });
    if (response.ok) {
      render(response.state);
      if (fileHandle) await writeStateToFile();
    }
  }
});

els.refreshBtn.addEventListener("click", refreshMetrics);
els.toggleBtn.addEventListener("click", toggleTracking);
els.diagnosticsBtn.addEventListener("click", collectDiagnostics);
els.linkBtn.addEventListener("click", linkFile);
els.openFileBtn.addEventListener("click", openExistingFile);
els.reconnectBtn.addEventListener("click", reconnectFile);
els.reloadBtn.addEventListener("click", reloadFromFile);
els.saveBtn.addEventListener("click", async () => {
  if (!fsSupported) {
    exportJson();
    setDbStatus("Downloaded a database copy from browser storage.", "ok");
    return;
  }
  const saved = await writeStateToFile();
  if (saved && fileHandle) setDbStatus("Saved to " + fileHandle.name, "ok");
});
els.unlinkBtn.addEventListener("click", unlinkFile);
els.exportBtn.addEventListener("click", exportJson);
els.importBtn.addEventListener("click", () => els.importInput.click());
els.importInput.addEventListener("change", () => {
  const file = els.importInput.files && els.importInput.files[0];
  if (file) importJson(file);
});
els.clearBtn.addEventListener("click", clearAll);
els.showClosed.addEventListener("change", () => {
  if (currentState) render(currentState);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.tracktab_state && changes.tracktab_state.newValue) {
    render(changes.tracktab_state.newValue);
  }
});

function applyBrowserFallback() {
  if (fsSupported) return;
  els.linkBtn.classList.add("hidden");
  els.reconnectBtn.classList.add("hidden");
  els.reloadBtn.classList.add("hidden");
  els.unlinkBtn.classList.add("hidden");
  els.openFileBtn.textContent = "Load backup";
  els.saveBtn.textContent = "Download copy";
}

async function boot() {
  applyBrowserFallback();
  await refreshState();
  await loadStoredHandle();
  collectDiagnostics().catch(() => {});

  setInterval(refreshState, 15000);

  setInterval(() => {
    if (!fileHandle) return;
    if (!currentState) return;
    if ((currentState.updatedAt || 0) === lastWrittenUpdatedAt) return;
    writeStateToFile().catch(() => {});
  }, 30000);
}

boot();
