const EFFECTS = globalThis.WEBPLAY_EFFECTS || [];

const selectEl = document.getElementById("effect");
const powerBtn = document.getElementById("power");
const emojiEl = document.getElementById("emoji");
const nameEl = document.getElementById("name");
const blurbEl = document.getElementById("blurb");
const controlsEl = document.getElementById("controls");
const statusEl = document.getElementById("status");

let tabId = null;
let activeId = null;
let selectedId = (EFFECTS[0] && EFFECTS[0].id) || null;
let saveTimer = null;

function metaById(id) {
  return EFFECTS.find((effect) => effect.id === id) || null;
}

function setStatus(text) {
  statusEl.textContent = text || "";
}

async function getActiveTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs[0] ? tabs[0] : null;
  } catch {
    return null;
  }
}

function injectionFiles() {
  const files = ["shared/effects.js", "content/core.js"];
  for (const effect of EFFECTS) files.push("content/effects/" + effect.id + ".js");
  return files;
}

async function ensureInjected() {
  if (tabId == null) return false;
  try {
    await chrome.tabs.sendMessage(tabId, { type: "webplay:state" });
    return true;
  } catch {}

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tabId },
      files: injectionFiles()
    });
    return true;
  } catch {
    return false;
  }
}

function updateBadge() {
  if (tabId == null) return;
  const meta = activeId ? metaById(activeId) : null;
  try {
    chrome.action.setBadgeBackgroundColor({ tabId: tabId, color: meta ? meta.accent : "#6b7280" });
    chrome.action.setBadgeText({ tabId: tabId, text: activeId ? "ON" : "" });
    chrome.action.setTitle({
      tabId: tabId,
      title: activeId ? "WebPlay — " + (meta ? meta.name : activeId) + " is on" : "WebPlay — pick a toy"
    });
  } catch {}
}

async function activate(id) {
  const injected = await ensureInjected();
  if (!injected) {
    setStatus("This page can't be changed by extensions.");
    return;
  }

  try {
    const result = await chrome.tabs.sendMessage(tabId, { type: "webplay:select", id: id });
    activeId = result && result.activeId ? result.activeId : null;
  } catch {
    activeId = null;
  }

  if (activeId) selectedId = activeId;
  await render();
}

async function deactivate() {
  try {
    if (tabId != null) await chrome.tabs.sendMessage(tabId, { type: "webplay:disable" });
  } catch {}
  activeId = null;
  await render();
}

function scheduleSave(meta, settings) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    WebPlayUI.saveSettings(meta, settings);
  }, 150);
}

async function render() {
  const meta = metaById(selectedId) || EFFECTS[0];
  if (!meta) {
    setStatus("No effects available.");
    return;
  }

  document.documentElement.style.setProperty("--accent", meta.accent);
  document.documentElement.style.setProperty("--accent-soft", meta.accent + "33");

  selectEl.value = meta.id;
  emojiEl.textContent = meta.emoji || "🎮";
  nameEl.textContent = meta.name;
  blurbEl.textContent = meta.blurb || "";

  powerBtn.classList.toggle("on", Boolean(activeId));
  powerBtn.title = activeId ? "Turn off" : "Turn on";

  const settings = await WebPlayUI.loadSettings(meta);
  WebPlayUI.renderControls(controlsEl, meta, settings, (key, value) => {
    scheduleSave(meta, settings);
    void key;
    void value;
  });

  updateBadge();

  if (activeId) {
    const activeMeta = metaById(activeId);
    setStatus((activeMeta ? activeMeta.name : activeId) + " is on this tab.");
  } else {
    setStatus("Off. Pick an effect to start.");
  }
}

function buildSelect() {
  selectEl.innerHTML = "";
  for (const effect of EFFECTS) {
    const option = document.createElement("option");
    option.value = effect.id;
    option.textContent = effect.emoji + "  " + effect.name;
    selectEl.append(option);
  }
}

selectEl.addEventListener("change", () => {
  selectedId = selectEl.value;
  activate(selectedId);
});

powerBtn.addEventListener("click", () => {
  if (activeId) deactivate();
  else activate(selectedId);
});

(async function init() {
  buildSelect();
  const tab = await getActiveTab();
  tabId = tab ? tab.id : null;

  if (tabId != null) {
    try {
      const state = await chrome.tabs.sendMessage(tabId, { type: "webplay:state" });
      activeId = state && state.activeId ? state.activeId : null;
    } catch {
      activeId = null;
    }
  }

  if (activeId && metaById(activeId)) selectedId = activeId;
  await render();
})();
