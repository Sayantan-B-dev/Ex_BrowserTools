import { MODELS, VOICES } from '../tts/voices.js';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const DEFAULT_SETTINGS = { voice: 'af_heart', speed: 1, model: 'compact', followCursor: false };
const STATE_KEY = 'readit:state';
const CURSOR_KEY = 'readit:cursor';
const CACHE_NAME = 'readit-kokoro-v1';
const MODEL_BASE = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';
const ACTIVE = new Set(['loading', 'playing', 'paused']);

const els = {
  pageTitle: document.getElementById('page-title'),
  wordCount: document.getElementById('word-count'),
  preview: document.getElementById('preview'),
  refresh: document.getElementById('refresh'),
  play: document.getElementById('play'),
  playGlyph: document.getElementById('play-glyph'),
  playLabel: document.getElementById('play-label'),
  stop: document.getElementById('stop'),
  status: document.getElementById('status'),
  barFill: document.getElementById('bar-fill'),
  statusText: document.getElementById('status-text'),
  voice: document.getElementById('voice'),
  model: document.getElementById('model'),
  speeds: document.getElementById('speeds'),
  followCursor: document.getElementById('follow-cursor'),
  cursorStatus: document.getElementById('cursor-status'),
  storageStatus: document.getElementById('storage-status'),
  storageNote: document.getElementById('storage-note'),
  deleteModel: document.getElementById('delete-model')
};

const state = {
  settings: { ...DEFAULT_SETTINGS },
  followCursor: false,
  cursor: null,
  selection: null,
  reading: null,
  tabId: null,
  tabTitle: ''
};

function send(action, payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'readit:command', action, payload }, (response) => {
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
  for (const button of els.speeds.children) {
    const value = Number(button.textContent.replace('×', ''));
    button.setAttribute('aria-pressed', String(Math.abs(value - state.settings.speed) < 0.001));
  }
}

function setStatus(kind, text) {
  els.status.dataset.state = kind;
  els.statusText.textContent = text;
}

function setProgress(ratio) {
  const clamped = Math.max(0, Math.min(1, ratio || 0));
  els.barFill.style.width = `${clamped * 100}%`;
}

function renderSelection() {
  if (state.selection) {
    els.pageTitle.textContent = state.selection.title || 'Current page';
    els.wordCount.textContent = `${state.selection.wordCount} words · ${state.selection.sentences.length} sentences`;
    els.preview.textContent = state.selection.preview;
  } else if (state.tabTitle) {
    els.pageTitle.textContent = state.tabTitle;
    els.wordCount.textContent = '';
    els.preview.textContent = state.selectionError || 'Nothing selected yet.';
  }
}

function render() {
  const reading = state.reading;
  const canStart = Boolean(state.selection);

  renderSelection();

  if (!reading || reading.status === 'idle') {
    els.play.disabled = !canStart;
    els.playGlyph.textContent = '▶';
    els.playLabel.textContent = 'Read aloud';
    els.stop.disabled = true;
    setStatus('idle', canStart
      ? 'Ready when you are.'
      : 'Select some text on the page to begin.');
    setProgress(0);
    return;
  }

  if (reading.status === 'loading') {
    els.play.disabled = true;
    els.playGlyph.textContent = '…';
    els.playLabel.textContent = 'Preparing';
    els.stop.disabled = false;
    setStatus('loading', reading.detail || 'Loading the speech engine…');
    setProgress(1);
    return;
  }

  if (reading.status === 'playing' || reading.status === 'paused') {
    const done = reading.status === 'playing' ? 'Pause' : 'Resume';
    els.play.disabled = false;
    els.playGlyph.textContent = reading.status === 'playing' ? '❚❚' : '▶';
    els.playLabel.textContent = done;
    els.stop.disabled = false;
    const position = Math.min(reading.index + 1, reading.total);
    setProgress(reading.total ? (reading.index + 1) / reading.total : 0);
    const where = reading.title ? ` · ${reading.title}` : '';
    setStatus(reading.status === 'paused' ? 'paused' : 'playing',
      reading.status === 'paused'
        ? `Paused at sentence ${position} of ${reading.total}${where}`
        : `Sentence ${position} of ${reading.total}${where}`);
    return;
  }

  if (reading.status === 'done') {
    els.play.disabled = !canStart;
    els.playGlyph.textContent = '▶';
    els.playLabel.textContent = 'Read again';
    els.stop.disabled = true;
    setStatus('done', `Finished all ${reading.total} sentences.`);
    setProgress(1);
    return;
  }

  els.play.disabled = !canStart;
  els.playGlyph.textContent = '▶';
  els.playLabel.textContent = 'Try again';
  els.stop.disabled = false;
  setStatus('error', reading.error || 'Something went wrong.');
  setProgress(0);
}

function renderCursor() {
  els.followCursor.checked = state.followCursor;
  if (!state.followCursor) {
    els.cursorStatus.textContent = '';
    els.cursorStatus.removeAttribute('data-state');
    return;
  }
  const cursor = state.cursor || {};
  const status = cursor.status || 'loading';
  let text = 'Hover over a word to hear it.';
  if (status === 'loading') text = 'Preparing the cursor reader…';
  else if (status === 'speaking') text = cursor.word ? `Reading “${cursor.word}”` : 'Reading…';
  else if (status === 'error') text = cursor.detail || 'The cursor reader could not start.';
  else if (status === 'ready' && cursor.detail) text = cursor.detail;
  els.cursorStatus.textContent = text;
  els.cursorStatus.dataset.state = status;
}

function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

async function readCacheInfo() {
  if (!('caches' in self)) return { supported: false };
  const cache = await caches.open(CACHE_NAME);
  const requests = await cache.keys();
  const modelUrls = new Set(Object.values(MODELS).map((model) => `${MODEL_BASE}${model.file}`));
  let bytes = 0;
  let hasModel = false;
  let hasTokenizer = false;
  let voices = 0;
  for (const request of requests) {
    const response = await cache.match(request);
    if (!response) continue;
    bytes += Number(response.headers.get('content-length')) || 0;
    const url = request.url;
    if (modelUrls.has(url)) hasModel = true;
    else if (url.endsWith('/tokenizer.json')) hasTokenizer = true;
    else if (url.includes('/voices/')) voices += 1;
  }
  return { supported: true, count: requests.length, bytes, hasModel, hasTokenizer, voices };
}

async function refreshCache() {
  try {
    const info = await readCacheInfo();
    if (!info.supported) {
      els.storageStatus.textContent = 'Model storage is not available.';
      els.deleteModel.disabled = true;
      return;
    }
    if (info.hasModel) {
      els.storageStatus.textContent = `Model ready · ${formatBytes(info.bytes)} on disk`;
      els.deleteModel.disabled = false;
    } else if (info.count > 0) {
      els.storageStatus.textContent = `Partial download · ${formatBytes(info.bytes)}`;
      els.deleteModel.disabled = false;
    } else {
      els.storageStatus.textContent = 'Model not downloaded yet (88 MB once).';
      els.deleteModel.disabled = true;
    }
  } catch {
    els.storageStatus.textContent = 'Could not read model storage.';
    els.deleteModel.disabled = true;
  }
}

async function deleteModel() {
  els.deleteModel.disabled = true;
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
  await refreshCache();
}

async function setTabCursor(enabled) {
  if (typeof state.tabId !== 'number') return false;
  const message = { type: 'readit:cursor-mode', enabled };
  let response = await sendToTab(state.tabId, message);
  if (missingReceiver(response)) {
    if (await ensureInjected(state.tabId)) response = await sendToTab(state.tabId, message);
  }
  return Boolean(response && response.ok);
}

async function pushCursorSettings() {
  if (!state.followCursor) return;
  await send('set-cursor-mode', {
    enabled: true,
    voice: state.settings.voice,
    speed: state.settings.speed,
    model: state.settings.model
  });
}

async function changeCursorMode(enabled) {
  state.followCursor = Boolean(enabled);
  await chrome.storage.local.set({ followCursor: state.followCursor });
  renderCursor();

  const attached = await setTabCursor(state.followCursor);
  if (state.followCursor) {
    state.cursor = { enabled: true, status: 'loading', word: '', detail: '' };
    if (!attached) {
      state.cursor = {
        enabled: true,
        status: 'error',
        word: '',
        detail: 'Reload this page once so ReadIt can follow the cursor.'
      };
    }
    renderCursor();
    await send('set-cursor-mode', {
      enabled: true,
      voice: state.settings.voice,
      speed: state.settings.speed,
      model: state.settings.model
    });
  } else {
    state.cursor = { enabled: false, status: 'idle', word: '', detail: '' };
    renderCursor();
    if (await offscreenExists()) await send('set-cursor-mode', { enabled: false });
  }
}

async function loadSelection() {
  state.selection = null;
  state.selectionError = '';
  if (typeof state.tabId !== 'number') {
    state.selectionError = 'Open a normal web page to read from it.';
    render();
    return;
  }
  const tab = await new Promise((resolve) => chrome.tabs.get(state.tabId, resolve));
  state.tabTitle = tab && tab.title ? tab.title : '';
  const url = tab && tab.url ? tab.url : '';
  if (/^(chrome|edge|about|devtools|chrome-extension|view-source):/i.test(url) || url.startsWith('https://chromewebstore.google.com')) {
    state.selectionError = 'This page cannot be read. Open a normal website and try again.';
    render();
    return;
  }

  let response = await sendToTab(state.tabId, { type: 'readit:get-selection' });
  if (missingReceiver(response)) {
    if (await ensureInjected(state.tabId)) {
      response = await sendToTab(state.tabId, { type: 'readit:get-selection' });
    }
  }
  if (!response.ok) {
    state.selectionError = response.error || 'Select some text, then press Read aloud.';
    if (response.reason === 'no-selection') {
      state.selectionError = 'Nothing selected. Select a paragraph on the page first.';
    }
    state.selection = null;
  } else {
    const text = response.sentences.map((s) => s.text).join(' ');
    state.selection = {
      id: response.id,
      sentences: response.sentences,
      wordCount: response.wordCount,
      title: response.title,
      preview: text.length > 260 ? `${text.slice(0, 260)}…` : text
    };
  }
  render();
}

async function startReading() {
  if (!state.selection) return;
  if (state.followCursor) await changeCursorMode(false);
  const response = await send('start', {
    id: state.selection.id,
    tabId: state.tabId,
    title: state.selection.title,
    sentences: state.selection.sentences,
    voice: state.settings.voice,
    speed: state.settings.speed,
    model: state.settings.model
  });
  if (!response.ok) {
    setStatus('error', response.error || 'Could not start reading.');
  }
}

async function changeSpeed(speed) {
  state.settings.speed = speed;
  syncControls();
  await chrome.storage.local.set({ speed });
  if (state.reading && ACTIVE.has(state.reading.status)) await send('set-speed', { speed });
  await pushCursorSettings();
}

async function changeVoice(voice) {
  state.settings.voice = voice;
  await chrome.storage.local.set({ voice });
  if (state.reading && ACTIVE.has(state.reading.status)) await send('set-voice', { voice });
  await pushCursorSettings();
}

async function changeModel(model) {
  state.settings.model = model;
  await chrome.storage.local.set({ model });
  if (state.reading && ACTIVE.has(state.reading.status)) await send('set-model', { model });
  await pushCursorSettings();
}

function applyReading(reading) {
  state.reading = reading && reading.status !== 'idle' ? reading : null;
  if (state.reading && state.reading.voice) state.settings.voice = state.reading.voice;
  if (state.reading && state.reading.speed) state.settings.speed = state.reading.speed;
  if (state.reading && state.reading.model) state.settings.model = state.reading.model;
  syncControls();
  render();
}

function applyCursor(cursor) {
  state.cursor = cursor || null;
  renderCursor();
}

function wire() {
  els.play.addEventListener('click', async () => {
    const reading = state.reading;
    if (!reading || reading.status === 'idle' || reading.status === 'done' || reading.status === 'error') {
      await startReading();
      return;
    }
    if (reading.status === 'playing') await send('pause');
    else if (reading.status === 'paused') await send('resume');
  });

  els.stop.addEventListener('click', () => send('stop'));
  els.refresh.addEventListener('click', () => loadSelection());
  els.voice.addEventListener('change', () => changeVoice(els.voice.value));
  els.model.addEventListener('change', () => changeModel(els.model.value));
  els.followCursor.addEventListener('change', () => changeCursorMode(els.followCursor.checked));
  els.deleteModel.addEventListener('click', () => deleteModel());

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session') return;
    if (changes[STATE_KEY]) {
      const before = state.reading && state.reading.status;
      applyReading(changes[STATE_KEY].newValue || null);
      const after = state.reading && state.reading.status;
      if (after !== before && (after === 'playing' || after === 'done')) refreshCache();
    }
    if (changes[CURSOR_KEY]) applyCursor(changes[CURSOR_KEY].newValue || null);
  });
}

async function init() {
  buildOptions();
  wire();

  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  state.settings = {
    voice: VOICES.some((v) => v.id === stored.voice) ? stored.voice : DEFAULT_SETTINGS.voice,
    speed: SPEEDS.includes(Number(stored.speed)) ? Number(stored.speed) : 1,
    model: MODELS[stored.model] ? stored.model : DEFAULT_SETTINGS.model
  };
  state.followCursor = Boolean(stored.followCursor);
  syncControls();
  renderCursor();
  render();
  refreshCache();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  state.tabId = tab ? tab.id : null;
  state.tabTitle = tab && tab.title ? tab.title : '';

  const session = await chrome.storage.session.get([STATE_KEY, CURSOR_KEY]);
  applyReading(session[STATE_KEY] || null);
  applyCursor(session[CURSOR_KEY] || null);

  await loadSelection();

  if (state.followCursor) {
    const attached = await setTabCursor(true);
    if (!attached) {
      state.cursor = {
        enabled: true,
        status: 'error',
        word: '',
        detail: 'Reload this page once so ReadIt can follow the cursor.'
      };
      renderCursor();
    } else {
      await pushCursorSettings();
    }
  }
}

init();
