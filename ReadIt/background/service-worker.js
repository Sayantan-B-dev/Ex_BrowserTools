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
const DEFAULT_SETTINGS = {
  voice: 'af_heart',
  speed: 1,
  model: 'compact',
  chunkWords: 14,
  chunkChars: 120,
  punctuationPauses: true
};
const MENU_READ_SELECTION = 'readit-read-selection';
const MENU_READ_PAGE = 'readit-read-page';

try {
  if (typeof importScripts === 'function') importScripts('../tts/text-processor.js');
} catch {
  // Fallback splitter is still available if importScripts is unavailable.
}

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

async function ensureContentScript(tabId) {
  if (typeof tabId !== 'number' || !chrome.scripting) return false;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['tts/text-processor.js', 'content/content.js']
    });
    return true;
  } catch {
    return false;
  }
}

async function requestTab(tabId, message) {
  if (typeof tabId !== 'number') return { ok: false, error: 'Could not identify the tab.' };
  try {
    return (await chrome.tabs.sendMessage(tabId, message)) || { ok: false };
  } catch (error) {
    const text = String((error && error.message) || error || '');
    if (/Receiving end|Could not establish|message port/i.test(text) && (await ensureContentScript(tabId))) {
      try {
        return (await chrome.tabs.sendMessage(tabId, message)) || { ok: false };
      } catch (retryError) {
        return { ok: false, error: String((retryError && retryError.message) || retryError) };
      }
    }
    return { ok: false, error: text };
  }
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
    try {
      await chrome.offscreen.closeDocument();
    } catch {
      // Ignore if already closed.
    }
    throw new Error('The speech engine did not start. Try again.');
  }
  return chrome.runtime.sendMessage(message);
}

/* -------------------------------------------------------------------- state */

async function clearHighlight(fallbackTabId) {
  const tabId = lastHighlight ? lastHighlight.tabId : fallbackTabId;
  lastHighlight = null;
  if (typeof tabId === 'number') sendToTab(tabId, { type: 'readit:clear-highlight' });
}

async function readStoredState() {
  try {
    const stored = await chrome.storage.session.get(STATE_KEY);
    return stored[STATE_KEY] || null;
  } catch {
    return null;
  }
}

async function handleState(state) {
  if (!state || !state.status) return;
  const previous = lastState || (await readStoredState());
  const enriched = { ...state, updatedAt: Date.now() };
  if (enriched.tabId === undefined && previous && typeof previous.tabId === 'number') {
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
      await clearHighlight(tabId);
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

const NEEDS_OFFSCREEN = new Set(['start', 'replay', 'download-model']);

async function runCommand(action, payload, senderTabId) {
  if (action !== 'ping') log('info', 'command', { action });
  try {
    if (!NEEDS_OFFSCREEN.has(action) && !(await hasOffscreen())) {
      if (action === 'stop') {
        const previous = lastState || (await readStoredState());
        const tabId = (previous && typeof previous.tabId === 'number' ? previous.tabId : null) ??
          (typeof senderTabId === 'number' ? senderTabId : undefined);
        await handleState({ status: 'idle', tabId, title: (previous && previous.title) || '' });
      }
      return { ok: true };
    }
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
  const senderTabId = sender.tab && sender.tab.id;

  if (message.type === 'readit:command') {
    runCommand(message.action, message.payload, senderTabId).then(sendResponse);
    return true;
  }

  if (message.type === 'readit:auto-read') {
    handleAutoRead(message, sender)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
    return true;
  }

  if (message.type === 'readit:toggle') {
    runCommand('toggle', {}, senderTabId).then(sendResponse);
    return true;
  }

  if (message.type === 'readit:stop') {
    runCommand('stop', {}, senderTabId).then(sendResponse);
    return true;
  }

  if (message.type === 'readit:skip') {
    runCommand('skip', { delta: message.delta }, senderTabId).then(sendResponse);
    return true;
  }

  if (message.type === 'readit:set-speed') {
    const speed = Math.min(2, Math.max(0.5, Number(message.speed) || 1));
    chrome.storage.local.set({ speed }).catch(() => {});
    runCommand('set-speed', { speed }, senderTabId).then(sendResponse);
    return true;
  }

  if (message.type === 'readit:get-state') {
    chrome.storage.session
      .get(STATE_KEY)
      .then((stored) => {
        const value = stored[STATE_KEY] || lastState || null;
        // Only hand an active state back to the tab it belongs to, so a page
        // opened later does not flash a stale finished/error HUD or another tab's reading.
        const relevant = value && ACTIVE_STATUSES.has(value.status) &&
          (typeof value.tabId !== 'number' || value.tabId === senderTabId);
        sendResponse({ ok: true, state: relevant ? value : null });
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

function registerContextMenus() {
  if (!chrome.contextMenus) return;
  try {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      chrome.contextMenus.create({
        id: MENU_READ_SELECTION,
        title: 'Read selection with ReadIt',
        contexts: ['selection']
      }, () => { void chrome.runtime.lastError; });
      chrome.contextMenus.create({
        id: MENU_READ_PAGE,
        title: 'Read this page with ReadIt',
        contexts: ['page']
      }, () => { void chrome.runtime.lastError; });
    });
  } catch {
    // Ignore context menu registration errors.
  }
}

async function splitFallbackText(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  const processor = globalThis.ReadItTextProcessor;
  if (processor && typeof processor.splitChunks === 'function') {
    const settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
    return processor.splitChunks(text, {
      maxWords: settings.chunkWords,
      firstMaxWords: Math.min(settings.chunkWords, 10),
      maxChars: settings.chunkChars,
      punctuation: settings.punctuationPauses !== false
    });
  }
  return text.split(/(?<=[.!?])\s+/).filter(Boolean).map((chunk, i) => ({ text: chunk, start: i, end: i + chunk.length }));
}

async function startFromTabPayload(tabId, title, chunks, source, id) {
  const settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const words = chunks.reduce((sum, c) => sum + ((String(c && c.text || '').trim().match(/[^\s]+/g) || []).length), 0);
  log('info', `${source}:read`, {
    tabId,
    chunks: chunks.length,
    words,
    voice: settings.voice,
    model: settings.model,
    speed: settings.speed
  });
  try {
    await dispatchToOffscreen('start', {
      id,
      tabId,
      title: title || '',
      chunks,
      voice: settings.voice,
      speed: settings.speed,
      model: settings.model,
      source
    });
  } catch (error) {
    const text = String((error && error.message) || error);
    log('error', `${source}:error`, { tabId, message: text });
    sendToTab(tabId, {
      type: 'readit:state',
      state: { status: 'error', tabId, title: title || '', error: text }
    });
  }
}

if (chrome.contextMenus && chrome.contextMenus.onClicked) {
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    const tabId = tab && tab.id;
    if (typeof tabId !== 'number') return;

    if (info.menuItemId === MENU_READ_SELECTION) {
      sendToTab(tabId, {
        type: 'readit:state',
        state: { status: 'loading', tabId, title: tab.title || '', detail: 'Reading the selection…', loadingProgress: null }
      });
      const response = await requestTab(tabId, { type: 'readit:get-selection' });
      if (response && response.ok && Array.isArray(response.sentences) && response.sentences.length > 0) {
        await startFromTabPayload(tabId, response.title || tab.title, response.sentences, 'context-menu', response.id);
        return;
      }
      // Fallback for selections inside iframes or inputs where top-frame DOM capture returned empty.
      const fallbackChunks = await splitFallbackText(info.selectionText);
      if (fallbackChunks.length > 0) {
        await startFromTabPayload(tabId, tab.title || '', fallbackChunks, 'context-menu');
        return;
      }
      sendToTab(tabId, {
        type: 'readit:state',
        state: { status: 'error', tabId, title: tab.title || '', error: 'Select some text first.' }
      });
      return;
    }

    if (info.menuItemId === MENU_READ_PAGE) {
      sendToTab(tabId, {
        type: 'readit:state',
        state: { status: 'loading', tabId, title: tab.title || '', detail: 'Scanning page text…', loadingProgress: null }
      });
      const response = await requestTab(tabId, { type: 'readit:get-article' });
      if (response && response.ok && Array.isArray(response.sentences) && response.sentences.length > 0) {
        await startFromTabPayload(tabId, response.title || tab.title, response.sentences, 'context-page', response.id);
        return;
      }
      sendToTab(tabId, {
        type: 'readit:state',
        state: { status: 'error', tabId, title: tab.title || '', error: (response && response.error) || 'No readable text found on this page.' }
      });
    }
  });
}

chrome.runtime.onStartup.addListener(async () => {
  registerContextMenus();
  try {
    await chrome.storage.session.remove([STATE_KEY]);
  } catch {
    // Ignore.
  }
  log('info', 'worker:startup', {});
});

chrome.runtime.onInstalled.addListener(async (details) => {
  registerContextMenus();
  try {
    await chrome.storage.session.remove([STATE_KEY, LOG_KEY]);
  } catch {
    // Ignore.
  }
  log('info', 'worker:installed', { reason: details && details.reason, version: chrome.runtime.getManifest().version });
});
