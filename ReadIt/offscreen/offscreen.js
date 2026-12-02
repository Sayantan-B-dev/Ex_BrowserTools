/*
 * ReadIt offscreen document.
 *
 * Lives independently of the popup, so reading continues when the popup closes.
 * It owns the speech engine, the audio queue and the current reading session,
 * and reports every change to the service worker (which persists the state and
 * forwards the current sentence to the page for highlighting).
 */
import { KokoroEngine } from '../tts/kokoro-engine.js';
import { MODELS } from '../tts/voices.js';
import { AudioQueue, encodeWav } from './audio-player.js';

const engine = new KokoroEngine();

let reading = null;
let lastStatus = 'idle';

const CURSOR_MAX_WORD = 64;
const cursor = {
  enabled: false,
  settings: { voice: 'af_heart', speed: 1, model: 'compact' },
  seq: 0,
  request: null,
  processing: false,
  controller: null,
  audio: null,
  url: null
};

const queue = new AudioQueue({
  onStart: (index) => {
    if (!reading) return;
    reading.index = index;
    publish({ status: reading.paused ? 'paused' : 'playing', index });
  },
  onIdle: () => {
    if (!reading) return;
    if (reading.generationDone && !reading.paused) {
      publish({ status: 'done', index: reading.sentences.length - 1 });
    }
  }
});

function publish(patch = {}) {
  if (!reading) {
    chrome.runtime.sendMessage({ type: 'readit:state', state: { status: 'idle' } }).catch(() => {});
    return;
  }
  const state = {
    status: patch.status || lastStatus,
    id: reading.id,
    tabId: reading.tabId,
    title: reading.title,
    voice: reading.voice,
    model: reading.model,
    speed: reading.speed,
    index: patch.index !== undefined ? patch.index : reading.index,
    total: reading.sentences.length,
    detail: patch.detail || '',
    error: patch.error || ''
  };
  if (patch.status) lastStatus = patch.status;
  chrome.runtime.sendMessage({ type: 'readit:state', state }).catch(() => {});
}

function percent(progress) {
  if (!progress || !progress.total) return '';
  const mb = (progress.loaded / 1048576).toFixed(1);
  const totalMb = progress.total / 1048576;
  if (progress.cached) return '';
  return `${mb} / ${totalMb.toFixed(0)} MB`;
}

function describeDownload(progress) {
  if (!progress) return 'Downloading speech model…';
  if (progress.cached) return 'Loading speech model from cache…';
  const size = percent(progress);
  return size ? `Downloading speech model — ${size}` : 'Downloading speech model…';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitWhilePaused(token) {
  while (token === reading && token.paused && !token.aborted) await sleep(120);
}

function teardown(token) {
  if (!token) return;
  token.aborted = true;
  token.run += 1;
  try {
    token.controller.abort();
  } catch {
    // Ignore.
  }
  queue.stop();
}

function start(payload) {
  teardown(reading);
  if (cursor.enabled) {
    cursor.enabled = false;
    cancelCursorRequest();
    publishCursor({ status: 'idle' });
  }
  if (!Array.isArray(payload.sentences) || payload.sentences.length === 0) {
    publish({ status: 'error', error: 'Nothing to read' });
    return;
  }

  const token = {
    id: payload.id,
    tabId: payload.tabId,
    title: payload.title || '',
    sentences: payload.sentences,
    voice: payload.voice || 'af_heart',
    model: MODELS[payload.model] ? payload.model : 'compact',
    speed: Number(payload.speed) || 1,
    index: 0,
    cursor: 0,
    paused: false,
    aborted: false,
    generationDone: false,
    run: 0,
    controller: new AbortController()
  };
  reading = token;
  queue.stop();
  queue.stopped = false;
  queue.paused = false;
  queue.setSpeed(token.speed);

  publish({ status: 'loading', index: 0, detail: 'Preparing the speech engine…' });
  // Do not block the command response on a long model download; state updates
  // report progress and the offscreen document keeps running on its own.
  runStart(token);
}

async function runStart(token) {
  try {
    await engine.loadModel(token.model, (progress) => {
      if (token !== reading) return;
      publish({ status: 'loading', detail: describeDownload(progress) });
    });
    if (token !== reading) return;

    await engine.loadVoice(token.voice);
    if (token !== reading) return;

    publish({ status: 'playing', index: 0, detail: '' });
    await generate(token);
  } catch (error) {
    if (token !== reading) return;
    console.error('[ReadIt] synthesis failed', error);
    publish({
      status: 'error',
      error: error && error.message ? error.message : 'Speech generation failed'
    });
    teardown(token);
    reading = null;
  }
}

function generationActive(token, run) {
  return token === reading && !token.aborted && token.run === run;
}

async function generate(token) {
  const run = token.run;
  // `cursor` tracks synthesis; `index` tracks what is being spoken.
  for (; token.cursor < token.sentences.length; token.cursor++) {
    if (!generationActive(token, run)) return;
    await waitWhilePaused(token);
    if (!generationActive(token, run)) return;

    const position = token.cursor;
    const sentence = token.sentences[position];
    if (!sentence || !sentence.text) continue;

    const samples = await engine.speak(sentence.text, {
      voiceId: token.voice,
      signal: token.controller.signal
    });
    if (!generationActive(token, run)) return;

    try {
      await queue.enqueue(position, samples);
    } catch {
      return; // Playback was stopped while waiting for room in the queue.
    }
  }
  if (!generationActive(token, run)) return;
  token.generationDone = true;
  if (queue.queueLength === 0) publish({ status: 'done', index: token.sentences.length - 1 });
}

async function pause() {
  if (!reading) return;
  reading.paused = true;
  queue.pause();
  publish({ status: 'paused' });
}

function resume() {
  if (!reading) return;
  reading.paused = false;
  queue.resume();
  publish({ status: 'playing' });
}

function stop() {
  teardown(reading);
  reading = null;
  lastStatus = 'idle';
  publish({ status: 'idle' });
}

async function setSpeed(speed) {
  if (!reading) return;
  const value = Math.min(2, Math.max(0.5, Number(speed) || 1));
  reading.speed = value;
  queue.setSpeed(value);
  publish({});
}

async function restartFrom(index) {
  const token = reading;
  if (!token) return;
  try {
    token.controller.abort();
  } catch {
    // Ignore.
  }
  token.run += 1;
  queue.stop();
  queue.stopped = false;
  queue.setSpeed(token.speed);
  token.index = Math.max(0, Math.min(index, token.sentences.length - 1));
  token.cursor = token.index;
  token.generationDone = false;
  token.controller = new AbortController();
  publish({ status: token.paused ? 'paused' : 'playing', index: token.index });
  generate(token).catch((error) => {
    if (token !== reading) return;
    console.error('[ReadIt] synthesis failed', error);
    publish({ status: 'error', error: error && error.message ? error.message : 'Speech generation failed' });
  });
}

async function setVoice(voiceId) {
  if (!reading) return;
  reading.voice = voiceId;
  if (lastStatus === 'playing' || lastStatus === 'paused' || lastStatus === 'loading') {
    try {
      await engine.loadVoice(voiceId);
    } catch {
      // loadVoice retries on the next sentence.
    }
    await restartFrom(queue.position >= 0 ? queue.position : reading.index);
  } else {
    publish({});
  }
}

async function setModel(modelId) {
  if (!reading || !MODELS[modelId] || modelId === reading.model) return;
  reading.model = modelId;
  publish({ status: 'loading', detail: 'Switching speech model…' });
  try {
    await engine.loadModel(modelId, (progress) => {
      if (reading) publish({ status: 'loading', detail: describeDownload(progress) });
    });
    await restartFrom(queue.position >= 0 ? queue.position : reading.index);
  } catch (error) {
    publish({ status: 'error', error: error.message || 'Could not switch model' });
  }
}

function publishCursor(patch = {}) {
  const state = {
    enabled: cursor.enabled,
    status: patch.status || 'idle',
    word: patch.word || '',
    detail: patch.detail || ''
  };
  chrome.runtime.sendMessage({ type: 'readit:cursor-state', state }).catch(() => {});
}

function stopCursorAudio() {
  const audio = cursor.audio;
  cursor.audio = null;
  if (audio) {
    try {
      audio.pause();
    } catch {
      // Ignore teardown races.
    }
  }
  if (cursor.url) {
    try {
      URL.revokeObjectURL(cursor.url);
    } catch {
      // Ignore.
    }
    cursor.url = null;
  }
}

function cancelCursorRequest() {
  cursor.seq += 1;
  cursor.request = null;
  if (cursor.controller) {
    try {
      cursor.controller.abort();
    } catch {
      // Ignore.
    }
    cursor.controller = null;
  }
  stopCursorAudio();
}

function playCursorWord(samples, speed) {
  stopCursorAudio();
  if (!samples || samples.length === 0) return;
  const url = URL.createObjectURL(encodeWav(samples));
  const audio = new Audio();
  audio.preload = 'auto';
  audio.preservesPitch = true;
  audio.playbackRate = Math.min(2, Math.max(0.5, Number(speed) || 1));
  audio.src = url;
  cursor.audio = audio;
  cursor.url = url;
  audio.addEventListener('ended', () => {
    if (cursor.audio !== audio) return;
    cursor.audio = null;
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore.
    }
    if (cursor.url === url) cursor.url = null;
    if (cursor.enabled) publishCursor({ status: 'ready' });
  });
  const started = audio.play();
  if (started && typeof started.catch === 'function') {
    started.catch(() => {
      if (cursor.audio !== audio) return;
      cursor.audio = null;
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore.
      }
      if (cursor.url === url) cursor.url = null;
      if (cursor.enabled) publishCursor({ status: 'ready' });
    });
  }
}

function requestWord(payload) {
  const word = String(payload.word || '').trim().slice(0, CURSOR_MAX_WORD);
  if (!word) return;
  if (payload.voice) cursor.settings.voice = payload.voice;
  if (payload.model) cursor.settings.model = payload.model;
  if (payload.speed) cursor.settings.speed = Number(payload.speed) || 1;

  cursor.seq += 1;
  const seq = cursor.seq;
  cursor.request = { word, seq };
  if (cursor.controller) {
    try {
      cursor.controller.abort();
    } catch {
      // Ignore.
    }
    cursor.controller = null;
  }
  stopCursorAudio();
  publishCursor({ status: 'speaking', word });
  if (!cursor.processing) processCursorQueue();
}

async function processCursorQueue() {
  cursor.processing = true;
  try {
    while (cursor.request) {
      const request = cursor.request;
      cursor.request = null;
      try {
        await engine.loadModel(cursor.settings.model);
        if (request.seq !== cursor.seq) continue;
        await engine.loadVoice(cursor.settings.voice);
        if (request.seq !== cursor.seq) continue;

        const controller = new AbortController();
        cursor.controller = controller;
        const samples = await engine.speak(request.word, {
          voiceId: cursor.settings.voice,
          signal: controller.signal
        });
        if (cursor.controller === controller) cursor.controller = null;
        if (request.seq !== cursor.seq) continue;
        if (!samples || samples.length === 0) {
          publishCursor({ status: 'ready' });
          continue;
        }
        playCursorWord(samples, cursor.settings.speed);
      } catch (error) {
        if (request.seq === cursor.seq) {
          publishCursor({
            status: 'error',
            detail: error && error.message ? error.message : 'Could not read the word'
          });
        }
      }
    }
  } finally {
    cursor.processing = false;
  }
}

function setCursorMode(payload = {}) {
  const enabled = Boolean(payload.enabled);
  if (payload.voice) cursor.settings.voice = payload.voice;
  if (payload.model) cursor.settings.model = payload.model;
  if (payload.speed) cursor.settings.speed = Number(payload.speed) || 1;

  if (!enabled) {
    cursor.enabled = false;
    cancelCursorRequest();
    publishCursor({ status: 'idle' });
    return;
  }

  if (reading) stop();
  cursor.enabled = true;
  cancelCursorRequest();
  publishCursor({ status: 'loading', detail: 'Preparing the cursor reader…' });
  (async () => {
    try {
      await engine.loadModel(cursor.settings.model);
      if (!cursor.enabled) return;
      await engine.loadVoice(cursor.settings.voice);
      if (!cursor.enabled) return;
      publishCursor({ status: 'ready', detail: 'Hover over a word to hear it.' });
    } catch (error) {
      if (!cursor.enabled) return;
      publishCursor({
        status: 'error',
        detail: error && error.message ? error.message : 'Could not load the voice'
      });
    }
  })();
}

async function clearModel() {
  if (reading) stop();
  cursor.enabled = false;
  cancelCursorRequest();
  publishCursor({ status: 'idle' });
  await engine.clearCache();
  return { cleared: true };
}

async function handle(action, payload = {}) {
  switch (action) {
    case 'start':
      start(payload);
      break;
    case 'pause':
      await pause();
      break;
    case 'resume':
      resume();
      break;
    case 'stop':
      stop();
      break;
    case 'set-speed':
      await setSpeed(payload.speed);
      break;
    case 'set-voice':
      await setVoice(payload.voice);
      break;
    case 'set-model':
      await setModel(payload.model);
      break;
    case 'speak-word':
      requestWord(payload);
      break;
    case 'set-cursor-mode':
      setCursorMode(payload);
      break;
    case 'clear-model':
      return clearModel();
    case 'ping':
    default:
      break;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== 'readit:offscreen') return;
  handle(message.action, message.payload || {})
    .then((result) => sendResponse({ ok: true, ...(result || {}) }))
    .catch((error) => {
      console.error('[ReadIt] offscreen action failed', message.action, error);
      if (reading) publish({ status: 'error', error: error.message || 'Something went wrong' });
      sendResponse({ ok: false, error: error && error.message ? error.message : 'Something went wrong' });
    });
  return true;
});
