importScripts("shared/effects.js");

function metaById(id) {
  return (globalThis.WEBPLAY_EFFECTS || []).find((effect) => effect.id === id) || null;
}

async function setBadge(tabId, activeId) {
  if (tabId == null) return;
  const meta = activeId ? metaById(activeId) : null;
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: meta ? meta.accent : "#6b7280" });
    await chrome.action.setBadgeText({ tabId, text: activeId ? "ON" : "" });
    await chrome.action.setTitle({
      tabId,
      title: activeId ? "WebPlay — " + (meta ? meta.name : activeId) + " is on" : "WebPlay — pick a toy"
    });
  } catch {}
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== "webplay:badge") return;
  setBadge(sender.tab ? sender.tab.id : null, message.activeId || null);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") setBadge(tabId, null);
});
