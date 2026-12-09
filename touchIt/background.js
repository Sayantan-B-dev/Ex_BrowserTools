async function setBadge(tabId, enabled) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: enabled ? "#ff2d55" : "#6b7280" });
    await chrome.action.setBadgeText({ tabId, text: enabled ? "ON" : "" });
    await chrome.action.setTitle({
      tabId,
      title: enabled ? "touchIt is ON — click to stop" : "touchIt — click to start"
    });
  } catch {}
}

async function toggleForTab(tab) {
  if (!tab || tab.id == null) return;

  let state = null;
  try {
    state = await chrome.tabs.sendMessage(tab.id, { type: "touchit:toggle" });
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
      state = await chrome.tabs.sendMessage(tab.id, { type: "touchit:enable" });
    } catch {
      await setBadge(tab.id, false);
      return;
    }
  }

  await setBadge(tab.id, Boolean(state && state.enabled));
}

chrome.action.onClicked.addListener((tab) => {
  toggleForTab(tab).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") setBadge(tabId, false);
});
