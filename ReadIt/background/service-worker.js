/*
 * ReadIt service worker.
 *
 * Creates the offscreen document on demand, forwards commands to it, mirrors
 * reading state into chrome.storage.session (so a reopened popup can restore
 * the controls), relays state to the page HUD, highlights the spoken chunk,
 * and keeps a rolling activity log for the popup.
 *
 * It also accepts hotkey commands from the content script so a selection can
 * be read without opening the popup.
 */
const OFFSCREEN_URL = 'offscreen/offscreen.html';
const STATE_KEY = 'readit:state';
const LOG_KEY = 'readit:logs';
const MAX_LOGS = 300;
const ACTIVE_STATUSES = new Set(['playing', 'paused', 'loading', 'buffering']);
const DEFAULT_SETTINGS = { voice: 'af_heart', speed: 1, model: 'compact' };

let creating = null;
let lastHighlight = null;
let lastState = null;
let lastLoggedStatus = '';
let logChain = Promise.resolve();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ logging */

function sanitize(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 220 ? `${value.slice(0, 220)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth > 3) return '…';
  if (Array.isArray(value)) return value.slice(0, 12).map((item) => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).slice(0, 16)) out[key] = sanitize(value[key], depth + 1);
    return out;
  }
  return String(value);
}

function log(level, event, data) {
  const entry = {
    t: Date.now(),
    level: level || 'info',
    event: String(event || 'log').slice(0, 80),
    session: data && data.session ? data.session : null,
    data: sanitize(data || {})
  };
  const method = entry.level === 'error' ? 'error' : entry.level === 'warn' ? 'warn' : 'log';
  console[method]('[ReadIt]', entry.event, entry.data);
  logChain = logChain
    .then(async () => {
      try {
        const stored = await chrome.storage.session.get(LOG_KEY);
        const logs = Array.isArray(stored[LOG_KEY]) ? stored[LOG_KEY] : [];
        logs.push(entry);
        if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
        await chrome.storage.session.set({ [LOG_KEY]: logs });
      } catch {
        // Logging must never break the extension.
      }
    })
    .catch(() => {});
  return logChain;
}

/* ---------------------------------------------------------------- offscreen */

async function hasOffscreen() {
  if (!chrome.runtime.getContexts) return false;
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (creating) return creating;
  log('info', 'offscreen:create', {});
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
 * listener answers so the first command is never dropped.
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
  if (!(await waitForOffscreen())) {
    log('error', 'offscreen:unreachable', { action });
    throw new Error('The speech engine did not start. Try again.');
  }
  return chrome.runtime.sendMessage(message);
}

/* -------------------------------------------------------------------- state */

async function clearHighlight() {
  if (!lastHighlight) return;
  sendToTab(lastHighlight.tabId, { type: 'readit:clear-highlight' });
  lastHighlight = null;
}

async function handleState(state) {
  if (!state || !state.status) return;
  const previous = lastState;
  const enriched = { ...state, updatedAt: Date.now() };
  if (typeof enriched.tabId !== 'number' && previous && typeof previous.tabId === 'number') {
    enriched.tabId = previous.tabId;
  }
  try {
    await chrome.storage.session.set({ [STATE_KEY]: enriched });
  } catch {
    // Session storage failures must not stop live state forwarding.
  }

  const tabId = typeof enriched.tabId === 'number' ? enriched.tabId : null;
  if (tabId !== null) sendToTab(tabId, { type: 'readit:state', state: enriched });

  const active = ACTIVE_STATUSES.has(state.status) && typeof state.index === 'number' && state.index >= 0;
  if (!active) {
    if (state.status === 'idle' || state.status === 'error' || state.status === 'done') {
      await clearHighlight();
    }
  } else if (
    !lastHighlight ||
    lastHighlight.tabId !== enriched.tabId ||
    lastHighlight.id !== state.id ||
    lastHighlight.index !== state.index
  ) {
    if (lastHighlight && lastHighlight.tabId !== enriched.tabId) {
      sendToTab(lastHighlight.tabId, { type: 'readit:clear-highlight' });
    }
    lastHighlight = { tabId: enriched.tabId, id: state.id, index: state.index };
    sendToTab(enriched.tabId, { type: 'readit:highlight', id: state.id, index: state.index });
  }

  if (state.status !== lastLoggedStatus) {
    lastLoggedStatus = state.status;
    if (state.status === 'error') {
      log('error', 'state:error', { message: state.error, session: state.id });
    } else if (state.status !== 'playing' && state.status !== 'paused') {
      log('info', `state:${state.status}`, {
        session: state.id,
        index: state.index,
        total: state.total,
        elapsedMs: state.elapsedMs
      });
    }
  } else if (state.status === 'error' && state.error && state.error !== (previous && previous.error)) {
    log('error', 'state:error', { message: state.error, session: state.id });
  }

  lastState = enriched;
}

/* ------------------------------------------------------------------ actions */

async function handleAutoRead(message, sender) {
  const tab = sender.tab;
  const tabId = tab && tab.id;
  if (typeof tabId !== 'number') return { ok: false, error: 'Could not identify the tab to read from.' };

  const payload = message.payload || {};
  const chunks = Array.isArray(payload.chunks) ? payload.chunks : [];
  if (chunks.length === 0) return { ok: false, error: 'Nothing is selected on the page.' };

  const settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  log('info', 'hotkey:read', {
    tabId,
    chunks: chunks.length,
    words: payload.wordCount,
    voice: settings.voice,
    model: settings.model,
    speed: settings.speed
  });

  try {
    const response = await dispatchToOffscreen('start', {
      id: payload.id,
      tabId,
      title: payload.title || (tab && tab.title) || '',
      chunks,
      voice: settings.voice,
      speed: settings.speed,
      model: settings.model,
      source: 'hotkey'
    });
    return response || { ok: true };
  } catch (error) {
    const text = String((error && error.message) || error);
    log('error', 'hotkey:error', { tabId, message: text });
    sendToTab(tabId, {
      type: 'readit:state',
      state: { status: 'error', tabId, title: payload.title || '', error: text }
    });
    return { ok: false, error: text };
  }
}

async function runCommand(action, payload) {
  if (action !== 'ping') log('info', 'command', { action });
  try {
    const response = await dispatchToOffscreen(action, payload || {});
    return response || { ok: true };
  } catch (error) {
    const text = String((error && error.message) || error);
    log('error', 'command:error', { action, message: text });
    return { ok: false, error: text };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (message.type === 'readit:command') {
    runCommand(message.action, message.payload).then(sendResponse);
    return true;
  }

  if (message.type === 'readit:auto-read') {
    handleAutoRead(message, sender)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
    return true;
  }

  if (message.type === 'readit:toggle') {
    runCommand('toggle', {}).then(sendResponse);
    return true;
  }

  if (message.type === 'readit:stop') {
    runCommand('stop', {}).then(sendResponse);
    return true;
  }

  if (message.type === 'readit:get-state') {
    const senderTabId = sender.tab && sender.tab.id;
    chrome.storage.session
      .get(STATE_KEY)
      .then((stored) => {
        const value = stored[STATE_KEY] || lastState || null;
        // Only hand a state back to the tab it belongs to, so a page opened
        // later does not show a HUD for another tab's reading.
        const state = value && typeof value.tabId === 'number' && value.tabId !== senderTabId ? null : value;
        sendResponse({ ok: true, state });
      })
      .catch(() => sendResponse({ ok: true, state: null }));
    return true;
  }

  if (message.type === 'readit:log') {
    const entry = message.entry || {};
    log(entry.level, entry.event, { ...(entry.data || {}), session: entry.session || null, t: entry.t })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'readit:state') {
    handleState(message.state)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});

chrome.runtime.onStartup.addListener(async () => {
  try {
    await chrome.storage.session.remove([STATE_KEY]);
  } catch {
    // Ignore.
  }
  log('info', 'worker:startup', {});
});

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    await chrome.storage.session.remove([STATE_KEY, LOG_KEY]);
  } catch {
    // Ignore.
  }
  log('info', 'worker:installed', { reason: details && details.reason, version: chrome.runtime.getManifest().version });
});
