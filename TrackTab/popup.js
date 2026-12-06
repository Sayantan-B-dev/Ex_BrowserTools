const elements = {
  statusDot: document.getElementById("statusDot"),
  trackingHint: document.getElementById("trackingHint"),
  toggle: document.getElementById("trackToggle"),
  openTabs: document.getElementById("openTabs"),
  activeTime: document.getElementById("activeTime"),
  topSite: document.getElementById("topSite"),
  sites: document.getElementById("sites"),
  cpuUsage: document.getElementById("cpuUsage"),
  memory: document.getElementById("memory"),
  lastSync: document.getElementById("lastSync"),
  aiState: document.getElementById("aiState"),
  gpuState: document.getElementById("gpuState"),
  batteryState: document.getElementById("batteryState"),
  storageState: document.getElementById("storageState"),
  freshState: document.getElementById("freshState")
};

function setLive(element, text, kind) {
  if (!element) return;
  element.textContent = text;
  element.classList.remove("ok", "warn");
  if (kind) element.classList.add(kind);
}

function renderFreshness(state) {
  const tabs = Object.values((state && state.tabs) || {}).filter(
    (tab) => tab.open && tab.domain !== "internal"
  );
  const fresh =
    typeof tabMetricsFresh === "function"
      ? tabs.filter((tab) => tabMetricsFresh(tab)).length
      : 0;
  const latest =
    typeof latestFreshScan === "function" ? latestFreshScan(tabs) : 0;
  setLive(
    elements.freshState,
    fresh + " / " + tabs.length + (latest ? " · " + timeAgo(latest) : ""),
    fresh ? "ok" : "warn"
  );
}

function aiSummary(ai) {
  if (!ai || !ai.supported || !ai.models || !ai.models.length) return "not exposed";
  if (ai.ready) return ai.ready + " ready";
  const downloadable = ai.models.filter((model) => model.state === "downloadable").length;
  const downloading = ai.models.filter((model) => model.state === "downloading").length;
  if (downloading) return downloading + " downloading";
  if (downloadable) return downloadable + " not downloaded";
  return "detected";
}

function gpuSummary(gpu) {
  if (!gpu || !gpu.supported) return "not exposed";
  if (!gpu.adapter) return "adapter unavailable";
  const parts = [gpu.adapter.vendor, gpu.adapter.architecture, gpu.adapter.device].filter(Boolean);
  return parts.length ? parts.join(" · ") : "adapter present";
}

function batterySummary(battery) {
  if (!battery || !battery.supported || battery.level == null) return "not exposed";
  const level = Math.round(battery.level * 100) + "%";
  return battery.charging ? level + " · charging" : level;
}

function storageSummary(storage) {
  if (!storage || !storage.supported) return "not exposed";
  return formatBytes(storage.usage) + " / " + formatBytes(storage.quota);
}

async function collectLive() {
  if (!self.TrackTabDiagnostics) return;
  try {
    const diag = await self.TrackTabDiagnostics.collect({ quick: true });
    setLive(elements.aiState, aiSummary(diag.ai), diag.ai && diag.ai.ready ? "ok" : "warn");
    setLive(elements.gpuState, gpuSummary(diag.gpu), diag.gpu && diag.gpu.supported ? "ok" : "warn");
    setLive(
      elements.batteryState,
      batterySummary(diag.battery),
      diag.battery && diag.battery.supported ? "ok" : "warn"
    );
    setLive(
      elements.storageState,
      storageSummary(diag.storage),
      diag.storage && diag.storage.supported ? "ok" : "warn"
    );
  } catch {
    setLive(elements.aiState, "scan failed", "warn");
    setLive(elements.gpuState, "scan failed", "warn");
    setLive(elements.batteryState, "scan failed", "warn");
    setLive(elements.storageState, "scan failed", "warn");
  }
}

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

function render(state) {
  if (!state) return;

  const enabled = Boolean(state.settings && state.settings.enabled);
  elements.toggle.checked = enabled;
  elements.statusDot.classList.toggle("on", enabled);
  elements.trackingHint.textContent = enabled ? "Collecting tab data" : "Tracking paused";

  const tabs = Object.values(state.tabs || {}).filter((tab) => tab.domain !== "internal");
  const openTabs = tabs.filter((tab) => tab.open);
  const domains = Object.values(state.domains || {}).filter((domain) => domain.domain !== "internal");
  const totalActive = domains.reduce((sum, domain) => sum + (domain.activeMs || 0), 0);
  const top = topDomain(state);

  elements.openTabs.textContent = String(openTabs.length);
  elements.activeTime.textContent = formatDuration(totalActive);
  elements.topSite.textContent = top ? top.domain : "none";
  elements.topSite.title = top ? top.domain : "";
  elements.sites.textContent = String(domains.length);

  const cpuUsage = state.system && typeof state.system.cpuUsage === "number" ? state.system.cpuUsage : null;
  elements.cpuUsage.textContent = cpuUsage === null ? "n/a" : cpuUsage + "%";

  const memory = state.system && state.system.memory;
  if (memory && memory.capacity) {
    const used = memory.capacity - memory.availableCapacity;
    elements.memory.textContent = formatBytes(used) + " / " + formatBytes(memory.capacity);
  } else {
    elements.memory.textContent = "n/a";
  }

  elements.lastSync.textContent = state.updatedAt ? "Saved " + timeAgo(state.updatedAt) : "Local only";
  renderFreshness(state);
}

async function refresh() {
  const response = await send("getState");
  if (response.ok) render(response.state);
}

elements.toggle.addEventListener("change", async () => {
  const enabled = elements.toggle.checked;
  const response = await send("setEnabled", { enabled });
  if (response.ok) render(response.state);
});

function openDashboard() {
  chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
  window.close();
}

document.getElementById("openDashboard").addEventListener("click", openDashboard);
document.getElementById("openDashboardBig").addEventListener("click", openDashboard);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.tracktab_state && changes.tracktab_state.newValue) {
    render(changes.tracktab_state.newValue);
  }
});

refresh();
collectLive();
