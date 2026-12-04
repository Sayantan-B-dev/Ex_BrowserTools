/* LeadHarvest service worker: opens the lead console in Chrome's side panel. */
const MAPS_PATTERNS = [
  "https://www.google.com/maps/*",
  "https://maps.google.com/*",
  "https://www.google.co.in/maps/*",
  "https://www.google.co.uk/maps/*",
  "https://www.google.ca/maps/*",
  "https://www.google.com.au/maps/*",
  "https://www.google.de/maps/*",
  "https://www.google.fr/maps/*",
  "https://www.google.es/maps/*",
  "https://www.google.it/maps/*",
  "https://www.google.ae/maps/*",
  "https://www.google.com.sg/maps/*",
  "https://www.google.com.br/maps/*"
];
const MENU_ID = "leadharvest-open";

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: MENU_ID,
        title: "Open LeadHarvest on this Maps page",
        contexts: ["page"],
        documentUrlPatterns: MAPS_PATTERNS
      },
      () => void chrome.runtime.lastError
    );
  });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});
});

// Fallback for browsers where setPanelBehavior is unavailable.
chrome.action.onClicked.addListener((tab) => {
  if (!tab || !tab.windowId) return;
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab || !tab.windowId) return;
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
});
