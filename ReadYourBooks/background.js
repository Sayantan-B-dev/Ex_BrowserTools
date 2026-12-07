"use strict";

const MENU_ID = "ryb-save-selection";
const PENDING_CLIP_KEY = "ryb.pendingClip";

function enableActionPanel() {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});
}

function openPanel(windowId) {
  if (!windowId) return;
  chrome.sidePanel.open({ windowId }).catch(() => {});
}

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: MENU_ID,
        title: "Save selection to ReadYourBooks",
        contexts: ["selection"]
      },
      () => void chrome.runtime.lastError
    );
  });
}

chrome.runtime.onInstalled.addListener(() => {
  enableActionPanel();
  createMenus();
});

chrome.runtime.onStartup.addListener(() => {
  enableActionPanel();
});

chrome.action.onClicked.addListener((tab) => {
  openPanel(tab && tab.windowId);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "open-panel") return;
  const windowId = tab && tab.windowId;
  if (windowId) {
    openPanel(windowId);
    return;
  }
  chrome.windows.getCurrent((win) => openPanel(win && win.id));
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  const text = String(info.selectionText || "").trim();
  if (text) {
    const clip = {
      text: text.slice(0, 20000),
      pageUrl: info.pageUrl || "",
      at: Date.now()
    };
    chrome.storage.local.set({ [PENDING_CLIP_KEY]: clip }).catch(() => {});
  }
  openPanel(tab && tab.windowId);
});
