import { MODELS, VOICES } from '../tts/voices.js';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const DEFAULT_SETTINGS = {
  voice: 'af_heart',
  speed: 1,
  model: 'compact',
  autoScroll: true,
  chunkWords: 14,
  chunkChars: 120,
  punctuationPauses: true
};
const DEFAULT_HOTKEYS = {
  read: { ctrl: true, alt: false, shift: true, meta: false, key: 'Y' },
  toggle: { ctrl: true, alt: true, shift: false, meta: false, key: 'Y' },
  stop: { ctrl: true, alt: true, shift: false, meta: false, key: 'X' }
};
const STATE_KEY = 'readit:state';
const LOG_KEY = 'readit:logs';
const CACHE_NAME = 'readit-kokoro-v1';
const MODEL_BASE = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';
const ACTIVE = new Set(['loading', 'playing', 'paused', 'buffering']);

const els = {
  pageTitle: document.getElementById('page-title'),
  wordCount: document.getElementById('word-count'),
  preview: document.getElementById('preview'),
  refresh: document.getElementById('refresh'),
  readPage: document.getElementById('read-page'),
  prev: document.getElementById('prev'),
  play: document.getElementById('play'),
  playGlyph: document.getElementById('play-glyph'),
  playLabel: document.getElementById('play-label'),
  next: document.getElementById('next'),
  stop: document.getElementById('stop'),
  status: document.getElementById('status'),
  barFill: document.getElementById('bar-fill'),
  statusText: document.getElementById('status-text'),
  voice: document.getElementById('voice'),
  model: document.getElementById('model'),
  autoScroll: document.getElementById('auto-scroll'),
  speeds: document.getElementById('speeds'),
  chunkWords: document.getElementById('chunk-words'),
  chunkWordsValue: document.getElementById('chunk-words-value'),
  chunkChars: document.getElementById('chunk-chars'),
  chunkCharsValue: document.getElementById('chunk-chars-value'),
  punctuationPauses: document.getElementById('punctuation-pauses'),
  resetRhythm: document.getElementById('reset-rhythm'),
  hotkeyRead: document.getElementById('hotkey-read'),
  hotkeyToggle: document.getElementById('hotkey-toggle'),
  hotkeyStop: document.getElementById('hotkey-stop'),
  resetHotkeys: document.getElementById('reset-hotkeys'),
  storageStatus: document.getElementById('storage-status'),
  storageNote: document.getElementById('storage-note'),
  downloadModel: document.getElementById('download-model'),
  deleteModel: document.getElementById('delete-model'),
  logsPanel: document.getElementById('logs-panel'),
  logList: document.getElementById('log-list'),
  logCount: document.getElementById('log-count'),
  clearLogs: document.getElementById('clear-logs')
};

const state = {
  settings: { ...DEFAULT_SETTINGS },
  hotkeys: normalizeHotkeys(DEFAULT_HOTKEYS),
  selection: null,
  selectionError: '',
  reading: null,
  otherReading: null,
  tabId: null,
  tabTitle: '',
  logs: [],
  recording: null,
  captureHandler: null,
  captureBlur: null,
  cacheInfo: null
};

/* ---------------------------------------------------------------- messaging */

function send(action, payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'readit:command', action, payload }, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        resolve({ ok: false, error: error.message });
        return;
      }
      resolve(response || { ok: false, error: 'No response from ReadIt' });
    });
  });
}

function sendToTab(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response || { ok: false, error: 'No response from the page' });
    });
  });
}

function missingReceiver(response) {
  return Boolean(response && !response.ok && /Receiving end|Could not establish|message port|Extension context/i.test(response.error || ''));
}

async function ensureInjected(tabId) {
  if (!chrome.scripting) return false;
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

async function offscreenExists() {
  if (!chrome.runtime.getContexts) return false;
  try {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    return contexts.length > 0;
  } catch {
    return false;
  }
}

/* ----------------------------------------------------------------- controls */

function buildOptions() {
  for (const voice of VOICES) {
    const option = document.createElement('option');
    option.value = voice.id;
    option.textContent = voice.label;
    els.voice.appendChild(option);
  }
  for (const model of Object.values(MODELS)) {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent = model.label;
    els.model.appendChild(option);
  }
  for (const speed of SPEEDS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${speed}×`;
    button.addEventListener('click', () => changeSpeed(speed));
    els.speeds.appendChild(button);
  }
}

function syncControls() {
  els.voice.value = state.settings.voice;
  els.model.value = state.settings.model;
  if (els.autoScroll) els.autoScroll.checked = state.settings.autoScroll !== false;
  if (els.chunkWords) els.chunkWords.value = String(state.settings.chunkWords);
  if (els.chunkChars) els.chunkChars.value = String(state.settings.chunkChars);
  if (els.chunkWordsValue) els.chunkWordsValue.textContent = `${state.settings.chunkWords} words`;
  if (els.chunkCharsValue) els.chunkCharsValue.textContent = `${state.settings.chunkChars} chars`;
  if (els.punctuationPauses) {
    els.punctuationPauses.checked = state.settings.punctuationPauses !== false;
  }
  for (const button of els.speeds.children) {
    const value = Number(button.textContent.replace('×', ''));
    button.setAttribute('aria-pressed', String(Math.abs(value - state.settings.speed) < 0.001));
  }
}

function estimateSeconds(words, speed) {
  const count = Number(words) || 0;
  if (count <= 0) return 0;
  const wpm = 155 * (Number(speed) || 1);
  return Math.max(1, Math.round((count / wpm) * 60));
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
}

function setStatus(kind, text) {
  els.status.dataset.state = kind;
  els.statusText.textContent = text;
}

function setProgress(ratio, indeterminate) {
  const clamped = Math.max(0, Math.min(1, ratio || 0));
  els.status.dataset.indeterminate = indeterminate ? 'true' : 'false';
  els.barFill.style.width = `${clamped * 100}%`;
}

function renderSelection() {
  if (state.selection) {
    els.pageTitle.textContent = state.selection.title || 'Current page';
    const stale = state.selection.stale ? ' · last selection' : '';
    const eta = estimateSeconds(state.selection.wordCount, state.settings.speed);
    const etaText = eta ? ` · ~${formatDuration(eta)}` : '';
    els.wordCount.textContent = `${state.selection.wordCount} words · ${state.selection.sentences.length} parts${etaText}${stale}`;
    els.preview.textContent = state.selection.preview;
  } else if (state.tabTitle) {
    els.pageTitle.textContent = state.tabTitle;
    els.wordCount.textContent = '';
    els.preview.textContent = state.selectionError || 'Nothing selected yet.';
  }
}

function canReplay(reading) {
  return Boolean(reading && reading.id && (typeof reading.tabId !== 'number' || reading.tabId === state.tabId));
}

function render() {
  const reading = state.reading;
  const canStart = Boolean(state.selection);
  const busy = Boolean(reading && ACTIVE.has(reading.status)) ||
    Boolean(state.otherReading && ACTIVE.has(state.otherReading.status));
  if (els.downloadModel) els.downloadModel.disabled = busy;

  renderSelection();

  if (!reading || reading.status === 'idle') {
    els.prev.disabled = true;
    els.next.disabled = true;
    els.play.disabled = !canStart;
    els.playGlyph.textContent = '▶';
    els.playLabel.textContent = 'Read aloud';
    if (state.otherReading && ACTIVE.has(state.otherReading.status)) {
      const title = state.otherReading.title ? `: ${state.otherReading.title}` : '';
      const label = state.otherReading.status === 'paused' ? 'Paused in another tab' : 'Reading in another tab';
      els.stop.disabled = false;
      setStatus(state.otherReading.status, `${label}${title}`);
      setProgress(state.otherReading.progress || 0, state.otherReading.status === 'loading');
      return;
    }
    els.stop.disabled = true;
    setStatus('idle', canStart ? 'Ready when you are.' : 'Select text, right-click a page, or use Read main page.');
    setProgress(0, false);
    return;
  }

  if (reading.status === 'loading') {
    els.prev.disabled = true;
    els.next.disabled = true;
    els.play.disabled = true;
    els.playGlyph.textContent = '…';
    els.playLabel.textContent = 'Preparing';
    els.stop.disabled = false;
    setStatus('loading', reading.detail || 'Loading the speech engine…');
    const ratio = typeof reading.loadingProgress === 'number' ? reading.loadingProgress : null;
    setProgress(ratio === null ? 1 : ratio, ratio === null);
    return;
  }

  if (reading.status === 'playing' || reading.status === 'paused' || reading.status === 'buffering') {
    const total = reading.total || 0;
    const index = typeof reading.index === 'number' ? reading.index : 0;
    const ratio = typeof reading.progress === 'number'
      ? reading.progress
      : total
        ? (index + 1) / total
        : 0;
    const percent = Math.round(ratio * 100);
    const words = reading.wordCount || (state.selection && state.selection.wordCount) || 0;
    const remainingSec = words ? Math.round(estimateSeconds(words, state.settings.speed) * Math.max(0, 1 - ratio)) : 0;
    const leftText = remainingSec > 0 ? ` · ~${formatDuration(remainingSec)} left` : '';
    els.prev.disabled = index <= 0;
    els.next.disabled = total ? index >= total - 1 : false;
    els.play.disabled = false;
    els.playGlyph.textContent = reading.status === 'paused' ? '▶' : '❚❚';
    els.playLabel.textContent = reading.status === 'paused' ? 'Resume' : 'Pause';
    els.stop.disabled = false;
    setProgress(ratio, false);
    const where = total ? ` · part ${Math.min(index + 1, total)} of ${total}` : '';
    const label = reading.status === 'paused'
      ? `Paused · ${percent}%${where}${leftText}`
      : reading.status === 'buffering'
        ? `Buffering · ${percent}%${where}${leftText}`
        : `Playing · ${percent}%${where}${leftText}`;
    setStatus(reading.status, label);
    return;
  }

  if (reading.status === 'done') {
    els.prev.disabled = true;
    els.next.disabled = true;
    els.play.disabled = !canStart && !canReplay(reading);
    els.playGlyph.textContent = '▶';
    els.playLabel.textContent = 'Read again';
    els.stop.disabled = true;
    const parts = reading.total ? ` · ${reading.total} parts` : '';
    const seconds = reading.elapsedMs ? ` · ${Math.round(reading.elapsedMs / 1000)}s` : '';
    setStatus('done', `Finished${parts}${seconds}.`);
    setProgress(1, false);
    return;
  }

  els.prev.disabled = true;
  els.next.disabled = true;
  els.play.disabled = !canStart;
  els.playGlyph.textContent = '▶';
  els.playLabel.textContent = 'Try again';
  els.stop.disabled = false;
  setStatus('error', reading.error || 'Something went wrong.');
  setProgress(0, false);
}

/* ----------------------------------------------------------------- hotkeys */

function normalizeHotkeys(value) {
  const merged = JSON.parse(JSON.stringify(DEFAULT_HOTKEYS));
  if (value && typeof value === 'object') {
    for (const name of Object.keys(DEFAULT_HOTKEYS)) {
      const hk = value[name];
      if (hk && typeof hk === 'object' && hk.key) {
        merged[name] = {
          ctrl: Boolean(hk.ctrl),
          alt: Boolean(hk.alt),
          shift: Boolean(hk.shift),
          meta: Boolean(hk.meta),
          key: String(hk.key).toUpperCase()
        };
      }
    }
  }
  return merged;
}

function displayKey(key) {
  const special = { Up: '↑', Down: '↓', Left: '←', Right: '→', Esc: 'Esc', Space: 'Space' };
  return special[key] || key;
}

function formatHotkey(hotkey) {
  if (!hotkey || !hotkey.key) return 'Not set';
  const parts = [];
  if (hotkey.ctrl) parts.push('Ctrl');
  if (hotkey.alt) parts.push('Alt');
  if (hotkey.shift) parts.push('Shift');
  if (hotkey.meta) parts.push('Meta');
  parts.push(displayKey(hotkey.key));
  return parts.join(' + ');
}

function renderHotkeys() {
  const buttons = { read: els.hotkeyRead, toggle: els.hotkeyToggle, stop: els.hotkeyStop };
  for (const [name, button] of Object.entries(buttons)) {
    const recording = state.recording === name;
    button.textContent = recording ? 'Press keys…' : formatHotkey(state.hotkeys[name]);
    button.classList.toggle('recording', recording);
    button.classList.toggle('unset', !state.hotkeys[name] || !state.hotkeys[name].key);
  }
}

function keyFromEvent(event) {
  const code = event.code || '';
  let match;
  if ((match = /^Key([A-Z])$/.exec(code))) return match[1];
  if ((match = /^Digit([0-9])$/.exec(code))) return match[1];
  if ((match = /^(F(?:[1-9]|1[0-2]))$/.exec(code))) return match[1];
  const named = {
    Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete',
    Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc'
  };
  if (named[code]) return named[code];
  const punctuation = {
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`'
  };
  if (punctuation[code]) return punctuation[code];
  if (event.key && event.key.length === 1) return event.key.toUpperCase();
  return '';
}

function endCapture() {
  if (state.captureHandler) {
    window.removeEventListener('keydown', state.captureHandler, true);
    state.captureHandler = null;
  }
  if (state.captureBlur) {
    window.removeEventListener('blur', state.captureBlur);
    state.captureBlur = null;
  }
  state.recording = null;
  renderHotkeys();
}

function sameHotkey(a, b) {
  return Boolean(a && b && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.meta === b.meta && a.key === b.key);
}

function beginCapture(name) {
  endCapture();
  state.recording = name;
  renderHotkeys();
  const handler = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      endCapture();
      return;
    }
    if (event.getModifierState && event.getModifierState('AltGraph')) return;
    const key = keyFromEvent(event);
    if (!key) return; // Wait for a non-modifier key.
    // Require a real modifier so normal typing can never trigger reading.
    if (!event.ctrlKey && !event.altKey && !event.metaKey) return;
    const nextHotkey = {
      ctrl: event.ctrlKey,
      alt: event.altKey,
      shift: event.shiftKey,
      meta: event.metaKey,
      key
    };
    const next = { ...state.hotkeys };
    for (const other of Object.keys(next)) {
      if (other !== name && sameHotkey(next[other], nextHotkey)) {
        next[other] = state.hotkeys[name];
      }
    }
    next[name] = nextHotkey;
    state.hotkeys = next;
    endCapture();
    chrome.storage.local.set({ hotkeys: state.hotkeys }).catch(() => {});
    renderHotkeys();
  };
  state.captureHandler = handler;
  state.captureBlur = () => endCapture();
  window.addEventListener('keydown', handler, true);
  window.addEventListener('blur', state.captureBlur);
}

function resetHotkeys() {
  state.hotkeys = normalizeHotkeys(DEFAULT_HOTKEYS);
  chrome.storage.local.set({ hotkeys: state.hotkeys }).catch(() => {});
  renderHotkeys();
}

/* -------------------------------------------------------------------- logs */

function formatTime(timestamp) {
  if (!timestamp) return '--:--:--';
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], { hour12: false });
}

function summarize(data) {
  if (!data || (typeof data === 'object' && Object.keys(data).length === 0)) return '';
  try {
    const text = JSON.stringify(data);
    return text.length > 170 ? `${text.slice(0, 170)}…` : text;
  } catch {
    return '';
  }
}

function renderLogs() {
  const logs = Array.isArray(state.logs) ? state.logs : [];
  els.logCount.textContent = logs.length ? `${logs.length}` : '';
  els.logList.textContent = '';
  for (const entry of logs.slice(-220)) {
    const row = document.createElement('div');
    row.className = `log-row ${entry.level || 'info'}`;
    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = formatTime(entry.t);
    const event = document.createElement('span');
    event.className = 'log-event';
    event.textContent = entry.event || 'log';
    const data = document.createElement('span');
    data.className = 'log-data';
    data.textContent = summarize(entry.data);
    row.append(time, event, data);
    els.logList.appendChild(row);
  }
  if (els.logsPanel.open) els.logList.scrollTop = els.logList.scrollHeight;
}

/* ----------------------------------------------------------------- storage */

function formatBytes(bytes) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

async function readCacheInfo() {
  if (!('caches' in self)) return { supported: false };
  const cache = await caches.open(CACHE_NAME);
  const requests = await cache.keys();
  const urlToModel = new Map(Object.values(MODELS).map((model) => [`${MODEL_BASE}${model.file}`, model.id]));
  const models = new Set();
  let bytes = 0;
  let hasTokenizer = false;
  let voices = 0;
  for (const request of requests) {
    const response = await cache.match(request);
    if (!response) continue;
    bytes += Number(response.headers.get('content-length')) || 0;
    const url = request.url;
    if (urlToModel.has(url)) models.add(urlToModel.get(url));
    else if (url.endsWith('/tokenizer.json')) hasTokenizer = true;
    else if (url.includes('/voices/')) voices += 1;
  }
  return {
    supported: true,
    count: requests.length,
    bytes,
    models,
    hasModel: models.size > 0,
    hasTokenizer,
    voices
  };
}

async function refreshCache() {
  const busy = Boolean(state.reading && ACTIVE.has(state.reading.status)) ||
    Boolean(state.otherReading && ACTIVE.has(state.otherReading.status));
  try {
    const info = await readCacheInfo();
    state.cacheInfo = info;
    if (!info.supported) {
      els.storageStatus.textContent = 'Model storage is not available.';
      els.downloadModel.disabled = true;
      els.deleteModel.disabled = true;
      return;
    }
    const selectedModel = MODELS[state.settings.model] || MODELS.compact;
    const selectedShort = selectedModel.id === 'fast' ? '32-bit' : '8-bit';
    const hasSelected = info.models.has(selectedModel.id);
    const sizeMb = Math.round(selectedModel.bytes / (1024 * 1024));
    els.downloadModel.disabled = busy;
    if (hasSelected) {
      els.storageStatus.textContent = `${selectedShort} ready · ${formatBytes(info.bytes)} on disk`;
      els.downloadModel.textContent = 'Redownload';
      els.deleteModel.disabled = false;
    } else if (info.hasModel) {
      els.storageStatus.textContent = `${selectedShort} not cached (${sizeMb} MB) · ${formatBytes(info.bytes)} on disk`;
      els.downloadModel.textContent = 'Download';
      els.deleteModel.disabled = false;
    } else if (info.count > 0) {
      els.storageStatus.textContent = `Partial download · ${formatBytes(info.bytes)}`;
      els.downloadModel.textContent = 'Redownload';
      els.deleteModel.disabled = false;
    } else {
      els.storageStatus.textContent = `${selectedShort} not downloaded yet (${sizeMb} MB once).`;
      els.downloadModel.textContent = 'Download';
      els.deleteModel.disabled = busy ? false : true;
    }
  } catch {
    els.storageStatus.textContent = 'Could not read model storage.';
    els.downloadModel.disabled = busy;
    els.deleteModel.disabled = true;
  }
}

async function downloadOrRedownloadModel() {
  const info = state.cacheInfo;
  const force = Boolean(info && (info.models.has(state.settings.model) || info.count > 0));
  els.downloadModel.disabled = true;
  state.reading = {
    status: 'loading',
    id: `model-${Date.now()}`,
    tabId: null,
    title: '',
    model: state.settings.model,
    voice: state.settings.voice,
    index: -1,
    total: 0,
    progress: 0,
    loadingProgress: null,
    detail: force ? 'Clearing old model and redownloading…' : 'Starting model download…'
  };
  render();
  const response = await send('download-model', {
    model: state.settings.model,
    voice: state.settings.voice,
    force
  });
  if (!response.ok) {
    state.reading = { status: 'error', error: response.error || 'Could not download model.' };
    render();
    await refreshCache();
  }
}

async function deleteModel() {
  els.deleteModel.disabled = true;
  els.downloadModel.disabled = true;
  els.storageStatus.textContent = 'Deleting downloaded model…';
  try {
    if (await offscreenExists()) await send('clear-model');
  } catch {
    // Fall through to deleting the cache directly.
  }
  try {
    await caches.delete(CACHE_NAME);
  } catch {
    // Ignore; the status below reflects what actually remains.
  }
  if (state.reading && ACTIVE.has(state.reading.status)) {
    state.reading = null;
    render();
  }
  await refreshCache();
}

/* ---------------------------------------------------------------- selection */

async function loadSelection() {
  state.selection = null;
  state.selectionError = '';
  if (typeof state.tabId !== 'number') {
    state.selectionError = 'Open a normal web page to read from it.';
    render();
    return;
  }
  const tab = await new Promise((resolve) => chrome.tabs.get(state.tabId, (info) => {
    void chrome.runtime.lastError;
    resolve(info || null);
  }));
  state.tabTitle = tab && tab.title ? tab.title : '';
  const url = tab && tab.url ? tab.url : '';
  if (/^(chrome|edge|brave|vivaldi|opera|about|devtools|chrome-extension|view-source):/i.test(url) ||
      url.startsWith('https://chromewebstore.google.com') ||
      url.startsWith('https://chrome.google.com/webstore') ||
      url.startsWith('https://microsoftedge.microsoft.com/addons')) {
    state.selectionError = 'This page cannot be read. Open a normal website and try again.';
    render();
    return;
  }

  let response = await sendToTab(state.tabId, { type: 'readit:get-selection' });
  let blockedPage = false;
  if (missingReceiver(response)) {
    if (await ensureInjected(state.tabId)) {
      response = await sendToTab(state.tabId, { type: 'readit:get-selection' });
    } else {
      blockedPage = true;
    }
  }
  if (!response.ok && response.reason === 'no-selection') {
    // Clicking the toolbar icon can clear the browser selection. Fall back to
    // the page's last captured reading so "Read again" still has something to do.
    const last = await sendToTab(state.tabId, { type: 'readit:get-last-selection' });
    if (last && last.ok) response = last;
  }
  if (!response.ok) {
    if (blockedPage || missingReceiver(response)) {
      state.selectionError = 'This page cannot be read. Open a normal website and try again.';
    } else if (response.reason === 'no-selection') {
      state.selectionError = 'Nothing selected. Select a paragraph on the page first.';
    } else {
      state.selectionError = response.error || 'Select some text, then press Read aloud.';
    }
    state.selection = null;
  } else {
    const text = response.sentences.map((chunk) => chunk.text).join(' ').replace(/\s+/g, ' ').trim();
    state.selection = {
      id: response.id,
      sentences: response.sentences,
      wordCount: response.wordCount,
      title: response.title,
      stale: Boolean(response.stale),
      preview: text.length > 260 ? `${text.slice(0, 260)}…` : text
    };
  }
  render();
}

async function readMainPage() {
  if (typeof state.tabId !== 'number') return;
  let response = await sendToTab(state.tabId, { type: 'readit:get-article' });
  if (missingReceiver(response) && (await ensureInjected(state.tabId))) {
    response = await sendToTab(state.tabId, { type: 'readit:get-article' });
  }
  if (!response || !response.ok) {
    state.selectionError = 'No readable English text found on this page.';
    state.selection = null;
    render();
    return;
  }
  const text = response.sentences.map((chunk) => chunk.text).join(' ').replace(/\s+/g, ' ').trim();
  state.selectionError = '';
  state.selection = {
    id: response.id,
    sentences: response.sentences,
    wordCount: response.wordCount,
    title: response.title,
    stale: false,
    preview: text.length > 260 ? `${text.slice(0, 260)}…` : text
  };
  await startReading();
}

async function replayReading() {
  const previous = state.reading;
  if (!previous || !previous.id) return;
  state.reading = {
    ...previous,
    status: 'loading',
    index: 0,
    progress: 0,
    loadingProgress: null,
    detail: 'Restarting…',
    error: ''
  };
  render();
  const response = await send('replay', {
    voice: state.settings.voice,
    model: state.settings.model,
    speed: state.settings.speed
  });
  if (!response.ok) {
    state.reading = { ...previous, status: 'error', error: response.error || 'Could not restart the reading.' };
    render();
  }
}

async function startReading() {
  if (!state.selection) return;
  const selection = state.selection;
  // Optimistically show loading so "Read again" visibly resets and animates
  // immediately, even before the offscreen document answers.
  state.reading = {
    status: 'loading',
    id: selection.id,
    tabId: state.tabId,
    title: selection.title,
    voice: state.settings.voice,
    model: state.settings.model,
    speed: state.settings.speed,
    index: 0,
    total: selection.sentences.length,
    progress: 0,
    loadingProgress: null,
    detail: 'Starting…'
  };
  render();
  const response = await send('start', {
    id: selection.id,
    tabId: state.tabId,
    title: selection.title,
    chunks: selection.sentences,
    voice: state.settings.voice,
    speed: state.settings.speed,
    model: state.settings.model
  });
  if (!response.ok) {
    state.reading = { status: 'error', error: response.error || 'Could not start reading.' };
    render();
  }
}

/* --------------------------------------------------------------- settings */

async function changeSpeed(speed) {
  state.settings.speed = speed;
  syncControls();
  render();
  await chrome.storage.local.set({ speed });
  if (state.reading && ACTIVE.has(state.reading.status)) await send('set-speed', { speed });
}

async function changeAutoScroll(enabled) {
  state.settings.autoScroll = Boolean(enabled);
  await chrome.storage.local.set({ autoScroll: state.settings.autoScroll });
}

async function changeChunkWords(value) {
  state.settings.chunkWords = Math.max(6, Math.min(24, Number(value) || DEFAULT_SETTINGS.chunkWords));
  syncControls();
  await chrome.storage.local.set({ chunkWords: state.settings.chunkWords });
}

async function changeChunkChars(value) {
  state.settings.chunkChars = Math.max(60, Math.min(200, Number(value) || DEFAULT_SETTINGS.chunkChars));
  syncControls();
  await chrome.storage.local.set({ chunkChars: state.settings.chunkChars });
}

async function changePunctuationPauses(enabled) {
  state.settings.punctuationPauses = Boolean(enabled);
  await chrome.storage.local.set({ punctuationPauses: state.settings.punctuationPauses });
}

async function resetRhythm() {
  state.settings.chunkWords = DEFAULT_SETTINGS.chunkWords;
  state.settings.chunkChars = DEFAULT_SETTINGS.chunkChars;
  state.settings.punctuationPauses = DEFAULT_SETTINGS.punctuationPauses;
  syncControls();
  await chrome.storage.local.set({
    chunkWords: state.settings.chunkWords,
    chunkChars: state.settings.chunkChars,
    punctuationPauses: state.settings.punctuationPauses
  });
}

async function changeVoice(voice) {
  state.settings.voice = voice;
  await chrome.storage.local.set({ voice });
  if (state.reading && ACTIVE.has(state.reading.status)) await send('set-voice', { voice });
}

async function changeModel(model) {
  state.settings.model = model;
  await chrome.storage.local.set({ model });
  refreshCache();
  if (state.reading && ACTIVE.has(state.reading.status)) await send('set-model', { model });
}

function applyReading(reading) {
  state.reading = reading && reading.status !== 'idle' ? reading : null;
  if (state.reading && ACTIVE.has(state.reading.status)) {
    if (state.reading.voice) state.settings.voice = state.reading.voice;
    if (state.reading.speed) state.settings.speed = state.reading.speed;
    if (state.reading.model) state.settings.model = state.reading.model;
  }
  syncControls();
  render();
  if (state.reading && state.reading.status === 'error') {
    els.logsPanel.open = true;
    renderLogs();
  }
}

function applyLogs(logs) {
  state.logs = Array.isArray(logs) ? logs : [];
  renderLogs();
}

/* -------------------------------------------------------------------- wire */

function wire() {
  els.play.addEventListener('click', async () => {
    const reading = state.reading;
    if (!reading || reading.status === 'idle' || reading.status === 'done' || reading.status === 'error') {
      if (state.selection) await startReading();
      else if (reading && canReplay(reading)) await replayReading();
      return;
    }
    if (reading.status === 'playing' || reading.status === 'buffering') await send('pause');
    else if (reading.status === 'paused') await send('resume');
  });

  els.prev.addEventListener('click', () => send('skip', { delta: -1 }));
  els.next.addEventListener('click', () => send('skip', { delta: 1 }));

  els.stop.addEventListener('click', async () => {
    state.reading = null;
    state.otherReading = null;
    render();
    await send('stop');
  });

  els.refresh.addEventListener('click', () => loadSelection());
  els.readPage.addEventListener('click', () => readMainPage());
  els.voice.addEventListener('change', () => changeVoice(els.voice.value));
  els.model.addEventListener('change', () => changeModel(els.model.value));
  els.autoScroll.addEventListener('change', () => changeAutoScroll(els.autoScroll.checked));
  els.chunkWords.addEventListener('input', () => changeChunkWords(els.chunkWords.value));
  els.chunkChars.addEventListener('input', () => changeChunkChars(els.chunkChars.value));
  els.punctuationPauses.addEventListener('change', () =>
    changePunctuationPauses(els.punctuationPauses.checked)
  );
  els.resetRhythm.addEventListener('click', () => resetRhythm());
  els.downloadModel.addEventListener('click', () => downloadOrRedownloadModel());
  els.deleteModel.addEventListener('click', () => deleteModel());

  els.hotkeyRead.addEventListener('click', () => beginCapture('read'));
  els.hotkeyToggle.addEventListener('click', () => beginCapture('toggle'));
  els.hotkeyStop.addEventListener('click', () => beginCapture('stop'));
  els.resetHotkeys.addEventListener('click', () => resetHotkeys());

  els.clearLogs.addEventListener('click', async () => {
    state.logs = [];
    renderLogs();
    await chrome.storage.session.set({ [LOG_KEY]: [] });
  });

  els.logsPanel.addEventListener('toggle', () => {
    if (els.logsPanel.open) els.logList.scrollTop = els.logList.scrollHeight;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session') {
      if (changes[STATE_KEY]) {
        const value = changes[STATE_KEY].newValue || null;
        // Ignore readings that belong to another tab, except to show an active-elsewhere hint.
        const relevant = !value || typeof value.tabId !== 'number' || value.tabId === state.tabId;
        if (relevant) {
          state.otherReading = null;
          const before = state.reading && state.reading.status;
          applyReading(value);
          const after = state.reading && state.reading.status;
          if (after !== before && (!after || after === 'playing' || after === 'done' || after === 'error')) refreshCache();
        } else {
          state.otherReading = ACTIVE.has(value.status) ? value : null;
          render();
        }
      }
      if (changes[LOG_KEY]) applyLogs(changes[LOG_KEY].newValue || []);
    }
    if (area === 'local' && changes.hotkeys) {
      state.hotkeys = normalizeHotkeys(changes.hotkeys.newValue);
      if (!state.recording) renderHotkeys();
    }
  });
}

/* -------------------------------------------------------------------- init */

async function readLogs() {
  try {
    const stored = await chrome.storage.session.get(LOG_KEY);
    state.logs = Array.isArray(stored[LOG_KEY]) ? stored[LOG_KEY] : [];
  } catch {
    state.logs = [];
  }
  renderLogs();
}

async function init() {
  buildOptions();
  wire();

  const stored = await chrome.storage.local.get({
    ...DEFAULT_SETTINGS,
    hotkeys: DEFAULT_HOTKEYS
  });
  state.settings = {
    voice: VOICES.some((v) => v.id === stored.voice) ? stored.voice : DEFAULT_SETTINGS.voice,
    speed: SPEEDS.includes(Number(stored.speed)) ? Number(stored.speed) : 1,
    model: MODELS[stored.model] ? stored.model : DEFAULT_SETTINGS.model,
    autoScroll: stored.autoScroll !== false,
    chunkWords: Math.max(6, Math.min(24, Number(stored.chunkWords) || DEFAULT_SETTINGS.chunkWords)),
    chunkChars: Math.max(60, Math.min(200, Number(stored.chunkChars) || DEFAULT_SETTINGS.chunkChars)),
    punctuationPauses: stored.punctuationPauses !== false
  };
  state.hotkeys = normalizeHotkeys(stored.hotkeys);
  syncControls();
  renderHotkeys();
  render();
  renderLogs();
  refreshCache();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  state.tabId = tab ? tab.id : null;
  state.tabTitle = tab && tab.title ? tab.title : '';

  const session = await chrome.storage.session.get([STATE_KEY]);
  const storedReading = session[STATE_KEY] || null;
  const relevant = !storedReading || typeof storedReading.tabId !== 'number' || storedReading.tabId === state.tabId;
  const relevantReading = relevant ? storedReading : null;
  state.otherReading = !relevant && ACTIVE.has(storedReading.status) ? storedReading : null;
  applyReading(relevantReading);
  await readLogs();

  await loadSelection();
}

init();
