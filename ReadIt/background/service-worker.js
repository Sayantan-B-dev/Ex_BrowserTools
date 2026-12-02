/*
 * ReadIt service worker.
 *
 * Creates the offscreen document on demand, forwards commands to it, mirrors
 * reading state into chrome.storage.session (so a reopened popup can restore
 * the controls) and highlights the spoken sentence in the page.
 */
const OFFSCREEN_URL = 'offscreen/offscreen.html';
const STATE_KEY = 'readit:state';
const CURSOR_KEY = 'readit:cursor';
const ACTIVE_STATUSES = new Set(['playing', 'paused', 'loading']);
const DEFAULT_SETTINGS = { voice: 'af_heart', speed: 1, model: 'compact' };

let creating = null;
let lastHighlight = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function hasOffscreen() {
  if (!chrome.runtime.getContexts) return false;
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (creating) return creating;
  creating = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Keep reading aloud after the ReadIt popup is closed.'
    })
    .catch((error) => {
      // A parallel caller may have created it first.
      if (!String(error && error.message).includes('Only a single offscreen document')) throw error;
    })
    .finally(() => {
      creating = null;
    });
  return creating;
}

function sendToTab(tabId, message) {
  if (typeof tabId !== 'number') return;
  chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

/*
 * The offscreen document is created asynchronously and its module scripts may
 * still be loading when createDocument() resolves. Ping until its message
 * listener answers so the first "Read aloud" click is never dropped.
 */
async function waitForOffscreen(timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'readit:offscreen', action: 'ping' });
      if (response && response.ok) return true;
    } catch {
      // No receiver yet — the offscreen page is still starting up.
    }
    await sleep(100);
  }
  return false;
}

async function dispatchToOffscreen(action, payload = {}) {
  await ensureOffscreen();
  const message = { type: 'readit:offscreen', action, payload };
  try {
    return await chrome.runtime.sendMessage(message);
  } catch {
    // The document exists but its listener is still loading; wait and retry.
  }
  if (!(await waitForOffscreen())) throw new Error('The speech engine did not start. Try again.');
  return chrome.runtime.sendMessage(message);
}

async function clearHighlight() {
  if (!lastHighlight) return;
  sendToTab(lastHighlight.tabId, { type: 'readit:clear-highlight' });
  lastHighlight = null;
}

async function handleState(state) {
  if (!state || !state.status) return;
  await chrome.storage.session.set({ [STATE_KEY]: { ...state, updatedAt: Date.now() } });

  const active = ACTIVE_STATUSES.has(state.status) && typeof state.index === 'number' && state.index >= 0;
  if (!active) {
    await clearHighlight();
    return;
  }
  if (
    lastHighlight &&
    lastHighlight.tabId === state.tabId &&
    lastHighlight.id === state.id &&
    lastHighlight.index === state.index
  ) {
    return;
  }
  lastHighlight = { tabId: state.tabId, id: state.id, index: state.index };
  sendToTab(state.tabId, { type: 'readit:highlight', id: state.id, index: state.index });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (message.type === 'readit:command') {
    dispatchToOffscreen(message.action, message.payload || {})
      .then((response) => sendResponse(response || { ok: true }))
      .catch((error) => sendResponse({ ok: false, error: String(error && error.message ? error.message : error) }));
    return true;
  }

  if (message.type === 'readit:hover-word') {
    const word = String(message.word || '').trim().slice(0, 64);
    if (!word) return;
    chrome.storage.local
      .get(DEFAULT_SETTINGS)
      .then((settings) =>
        dispatchToOffscreen('speak-word', {
          word,
          voice: settings.voice,
          speed: settings.speed,
          model: settings.model
        })
      )
      .catch(() => {});
    return;
  }

  if (message.type === 'readit:cursor-state') {
    const state = message.state || {};
    chrome.storage.session
      .set({ [CURSOR_KEY]: { ...state, updatedAt: Date.now() } })
      .catch(() => {});
    return;
  }

  if (message.type === 'readit:state') {
    handleState(message.state).catch(() => {});
    return;
  }
});

chrome.runtime.onStartup.addListener(() => {
  chrome.storage.session.remove([STATE_KEY, CURSOR_KEY]).catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.session.remove([STATE_KEY, CURSOR_KEY]).catch(() => {});
});
