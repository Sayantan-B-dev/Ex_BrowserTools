/* CollectIt service worker: opens the gallery in Chrome's side panel. */
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});
});

// Fallback for browsers where setPanelBehavior is unavailable.
chrome.action.onClicked.addListener((tab) => {
  if (!tab || !tab.windowId) return;
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
});
