/*
 * ReadIt offscreen document.
 *
 * Lives independently of the popup, so reading continues when the popup
 * closes. It owns the audio queue and the reading session, and drives a
 * dedicated Web Worker that runs the speech model.
 *
 * Why a worker? Kokoro inference is CPU heavy. Running it off the main thread
 * keeps the audio element and status/log messages responsive, and lets us
 * cancel work instantly by terminating the worker.
 *
 * The pipeline streams very small text chunks: while chunk N is being spoken,
 * chunk N+1..N+k are synthesised, so audio starts after a few words instead of
 * waiting for the whole selection.
 */
import { MODELS } from '../tts/voices.js';
import { AudioQueue, SAMPLE_RATE, encodeWav } from './audio-player.js';

const WORKER_URL = chrome.runtime.getURL('offscreen/tts-worker.js');
const CACHE_NAME = 'readit-kokoro-v1';
const DEFAULT_SETTINGS = { voice: 'af_heart', speed: 1, model: 'compact' };

let reading = null;
let modelTask = null;
let lastStatus = 'idle';

/*
 * Chrome closes an AUDIO_PLAYBACK offscreen document after 30 seconds without
 * audio. Model loading (and a long pause) can exceed that, so a silent looping
 * clip keeps the document alive for the whole session. It carries no audible
 * signal, so it never reaches the user's speakers.
 */
const KEEPALIVE_URL = URL.createObjectURL(encodeWav(new Float32Array(4000), 8000, 0));
let keepAlive = null;

function startKeepAlive() {
  if (keepAlive) return;
  try {
    const audio = new Audio(KEEPALIVE_URL);
    audio.loop = true;
    audio.volume = 0.01;
    const started = audio.play();
    if (started && typeof started.catch === 'function') {
      started.catch((error) => log('warn', 'keepalive:blocked', { message: String((error && error.message) || error) }));
    }
    keepAlive = audio;
  } catch (error) {
    log('warn', 'keepalive:failed', { message: String((error && error.message) || error) });
  }
}

function stopKeepAlive() {
  if (!keepAlive) return;
  try {
    keepAlive.pause();
    keepAlive.removeAttribute('src');
    keepAlive.load();
  } catch {
    // Ignore teardown races.
  }
  keepAlive = null;
}

/* ------------------------------------------------------------------ logging */

function notifyBackground(message) {
  try {
    const result = chrome.runtime.sendMessage(message);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    // The extension is unloading; nothing left to notify.
  }
}

function log(level, event, data) {
  const entry = {
    t: Date.now(),
    level,
    event,
    session: reading ? reading.id : null,
    data: data || {}
  };
  const method = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log';
  console[method]('[ReadIt]', event, data || '');
  notifyBackground({ type: 'readit:log', entry });
}

function preview(text, size = 70) {
  return String(text || '').replace(/\s+/g, ' ').slice(0, size);
}

/* ------------------------------------------------------------ worker plumbing */

let worker = null;
let seq = 0;
const pending = new Map();

function rejectAllPending(error) {
  for (const [id, entry] of pending) {
    pending.delete(id);
    entry.reject(error);
  }
}

function ensureWorker() {
  if (worker) return worker;
  const created = new Worker(WORKER_URL, { type: 'module' });
  created.addEventListener('message', onWorkerMessage);
  created.addEventListener('error', (event) => {
    const message = event && event.message ? event.message : 'The speech worker crashed';
    log('error', 'worker:crash', { message });
    rejectAllPending(new Error(message));
    try {
      created.terminate();
    } catch {
      // Ignore.
    }
    if (worker === created) worker = null;
    if (reading) failSession(reading, new Error(message));
  });
  worker = created;
  log('info', 'worker:start', {});
  return worker;
}

function onWorkerMessage(event) {
  const message = event.data || {};
  const entry = pending.get(message.id);
  if (message.type === 'progress') {
    if (entry && entry.onProgress) entry.onProgress(message.progress, message.phase);
    return;
  }
  if (!entry) return;
  pending.delete(message.id);
  if (message.type === 'error') {
    entry.reject(new Error(message.error || 'The speech engine reported an error'));
    return;
  }
  entry.resolve(message);
}

function request(type, payload = {}, options = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    let timer = null;
    const entry = {
      resolve: (value) => {
        if (timer) clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        if (timer) clearTimeout(timer);
        reject(error);
      },
      onProgress: options.onProgress
    };
    pending.set(id, entry);
    if (options.timeout) {
      timer = setTimeout(() => {
        if (pending.delete(id)) {
          reject(new Error(`${type} timed out after ${Math.round(options.timeout / 1000)}s`));
        }
      }, options.timeout);
    }
    try {
      ensureWorker().postMessage({ type, id, ...payload });
    } catch (error) {
      if (timer) clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
}

function terminateWorker(reason) {
  const old = worker;
  worker = null;
  if (old) {
    try {
      old.terminate();
    } catch {
      // Ignore.
    }
  }
  rejectAllPending(new Error(reason || 'The speech engine was restarted'));
  log('warn', 'worker:terminate', { reason });
}

/* ------------------------------------------------------------------- session */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function active(token, run) {
  return token === reading && !token.aborted && token.run === run;
}

function sessionStatus(token) {
  if (token.paused) return token.readyAt ? 'paused' : 'loading';
  if (!token.readyAt) return 'loading';
  return token.buffering ? 'buffering' : 'playing';
}

function publish(patch = {}) {
  if (!reading) {
    notifyBackground({ type: 'readit:state', state: { status: 'idle', tabId: patch.tabId, title: patch.title || '' } });
    return;
  }
  const total = reading.chunks.length;
  const index = patch.index !== undefined ? patch.index : reading.index;
  let progress = patch.progress;
  if (progress === undefined) {
    progress = total ? Math.min(1, (reading.index + reading.currentFraction) / total) : 0;
  }
  const state = {
    status: patch.status || lastStatus,
    id: reading.id,
    tabId: reading.tabId,
    title: reading.title,
    voice: reading.voice,
    model: reading.model,
    speed: reading.speed,
    index,
    total,
    wordCount: reading.wordCount || 0,
    progress: Math.max(0, Math.min(1, progress || 0)),
    loadingProgress: patch.loadingProgress !== undefined ? patch.loadingProgress : reading.loadingProgress,
    buffered: queue.queueLength,
    detail: patch.detail !== undefined ? patch.detail : '',
    error: patch.error || '',
    elapsedMs: Date.now() - reading.startedAt
  };
  if (patch.status) lastStatus = patch.status;
  if (patch.loadingProgress !== undefined) reading.loadingProgress = patch.loadingProgress;
  notifyBackground({ type: 'readit:state', state });
}

function describeProgress(progress, phase) {
  if (!progress) return 'Preparing the speech engine…';
  if (phase === 'tokenizer') return progress.cached ? 'Loading tokenizer…' : 'Fetching tokenizer…';
  if (progress.cached) return 'Loading speech model from cache…';
  if (!progress.total) return 'Downloading speech model…';
  const loaded = (progress.loaded / 1048576).toFixed(1);
  const total = (progress.total / 1048576).toFixed(0);
  return `Downloading speech model — ${loaded} / ${total} MB`;
}

function progressRatio(progress) {
  if (!progress) return null;
  if (progress.cached) return 1;
  if (!progress.total) return null;
  return Math.max(0, Math.min(1, progress.loaded / progress.total));
}

function countWords(text) {
  const words = String(text || '').trim().match(/[^\s]+/g);
  return words ? words.length : 0;
}

function trailingFor(text) {
  const value = String(text || '').trim();
  if (/[.!?…]["'”’)\]]?$/.test(value)) return 0.13;
  if (/[,;:—]$/.test(value)) return 0.06;
  return 0.04;
}

const queue = new AudioQueue({
  onStart: (index) => {
    if (!reading) return;
    reading.index = index;
    reading.currentFraction = 0;
    reading.buffering = false;
    publish({ status: sessionStatus(reading), index, detail: '' });
    const chunk = reading.chunks[index];
    log('info', 'playback:chunk', { index, text: preview(chunk && chunk.text) });
  },
  onProgress: (index, fraction) => {
    if (!reading) return;
    reading.currentFraction = fraction;
    const total = reading.chunks.length;
    publish({ index, progress: total ? (index + fraction) / total : 0 });
  },
  onIdle: () => {
    if (!reading) return;
    if (reading.generationDone) {
      if (!reading.completed) complete(reading);
      return;
    }
    if (reading.paused || reading.buffering) return;
    reading.buffering = true;
    log('warn', 'playback:underrun', { index: reading.index, chunks: reading.chunks.length });
    publish({ status: 'buffering', detail: 'Generating more audio…' });
  },
  onError: (index, message) => {
    log('error', 'playback:error', { index, message });
  }
});

function resetAudio() {
  queue.reset();
  queue.setSpeed(reading ? reading.speed : 1);
}

function start(payload) {
  const chunks = Array.isArray(payload.chunks)
    ? payload.chunks
    : Array.isArray(payload.sentences)
      ? payload.sentences
      : [];
  const usable = chunks.filter((chunk) => chunk && String(chunk.text || '').trim());
  if (usable.length === 0) {
    log('warn', 'session:empty', {});
    notifyBackground({
      type: 'readit:state',
      state: {
        status: 'error',
        tabId: payload.tabId,
        title: payload.title || '',
        error: 'There was no readable text in the selection.'
      }
    });
    return;
  }

  if (modelTask) {
    modelTask.aborted = true;
    modelTask = null;
  }
  if (reading) {
    reading.aborted = true;
    reading.run += 1;
  }
  // Starting a new selection while an old one is still synthesising: cancel
  // the old work instead of making the new selection wait behind it.
  if (pending.size > 0) terminateWorker('new session');
  queue.stop();

  const token = {
    id: payload.id || `readit-${Date.now()}`,
    tabId: payload.tabId,
    title: payload.title || '',
    chunks: usable,
    wordCount: usable.reduce((sum, chunk) => sum + countWords(chunk.text), 0),
    voice: payload.voice || DEFAULT_SETTINGS.voice,
    model: MODELS[payload.model] ? payload.model : DEFAULT_SETTINGS.model,
    speed: Number(payload.speed) || 1,
    index: 0,
    produced: 0,
    currentFraction: 0,
    paused: false,
    buffering: false,
    aborted: false,
    generationDone: false,
    completed: false,
    readyAt: 0,
    loadingProgress: null,
    lastProgressAt: 0,
    enqueued: 0,
    startedAt: Date.now(),
    run: 0
  };
  reading = token;
  lastStatus = 'loading';
  startKeepAlive();
  resetAudio();

  log('info', 'session:start', {
    chunks: usable.length,
    words: usable.reduce((sum, chunk) => sum + countWords(chunk.text), 0),
    voice: token.voice,
    model: token.model,
    speed: token.speed,
    source: payload.source || 'popup'
  });
  publish({ status: 'loading', index: 0, progress: 0, loadingProgress: null, detail: 'Preparing the speech engine…' });
  // Do not await: state updates report progress while the worker loads.
  runSession(token);
}

async function runSession(token) {
  const run = token.run;
  const started = performance.now();
  let watchdog = null;
  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (active(token, run)) {
        failSession(token, new Error('The speech engine stopped responding while loading. Try again.'));
      }
    }, 60000);
  };
  armWatchdog();
  try {
    const loadedInfo = await request(
      'load',
      { model: token.model, voice: token.voice },
      {
        onProgress: (progress, phase) => {
          if (!active(token, run)) return;
          armWatchdog();
          const ratio = progressRatio(progress);
          const now = performance.now();
          if (!(progress && progress.cached) && ratio !== 1 && now - token.lastProgressAt < 200) return;
          token.lastProgressAt = now;
          publish({
            status: 'loading',
            detail: describeProgress(progress, phase),
            loadingProgress: ratio
          });
        }
      }
    );
    if (!active(token, run)) return;
    token.readyAt = performance.now();
    token.loadingProgress = null;
    log('info', 'session:ready', {
      ms: Math.round(token.readyAt - started),
      threads: loadedInfo && loadedInfo.threads
    });
    // Stay in "loading" until the first chunk actually reaches the speakers;
    // onStart will switch the state to playing.
    publish({
      status: token.paused ? 'paused' : 'loading',
      index: token.index,
      detail: token.paused ? 'Paused' : 'Generating the first words…',
      loadingProgress: null,
      progress: token.chunks.length ? token.index / token.chunks.length : 0
    });
    await produce(token, run);
  } catch (error) {
    if (!active(token, run)) return;
    failSession(token, error);
  } finally {
    clearTimeout(watchdog);
  }
}

async function produce(token, run) {
  for (let i = token.produced; i < token.chunks.length; i++) {
    if (!active(token, run)) return;

    while (token.paused && active(token, run)) await sleep(120);
    if (!active(token, run)) return;

    const chunk = token.chunks[i];
    if (!chunk || !String(chunk.text || '').trim()) {
      token.produced = i + 1;
      continue;
    }

    // Back-pressure: enqueue() waits until there is room in the audio queue.
    // We check active before spending CPU on the next chunk.
    const synthStarted = performance.now();
    let result;
    try {
      result = await request(
        'speak',
        { text: chunk.text, voice: token.voice, model: token.model },
        { timeout: 120000 }
      );
    } catch (error) {
      if (!active(token, run)) return;
      const message = String((error && error.message) || error);
      log('error', 'chunk:error', { index: i, message, text: preview(chunk.text) });
      if (/timed out/i.test(message)) {
        // The worker itself is wedged; skipping would just time out again.
        failSession(token, new Error(message));
        return;
      }
      token.produced = i + 1;
      publish({ detail: 'Skipped a part that could not be spoken; continuing.' });
      continue;
    }
    if (!active(token, run)) return;

    const synthMs = Math.round(performance.now() - synthStarted);
    token.produced = i + 1;
    const samples = result.samples;
    const audioSeconds = samples ? samples.length / SAMPLE_RATE : 0;
    log('info', 'chunk:synth', {
      index: i,
      chars: chunk.text.length,
      words: countWords(chunk.text),
      synthMs,
      audioSec: Number(audioSeconds.toFixed(2)),
      rtf: audioSeconds > 0 ? Number((synthMs / 1000 / audioSeconds).toFixed(2)) : null,
      text: preview(chunk.text)
    });
    if (!samples || samples.length === 0) {
      log('warn', 'chunk:empty', { index: i, text: preview(chunk.text) });
      continue;
    }

    try {
      await queue.enqueue({ index: i, samples, trailing: trailingFor(chunk.text) });
    } catch {
      return; // Playback was stopped or restarted while waiting for room.
    }
    if (!active(token, run)) return;
    token.enqueued += 1;
    publish({ detail: '' });
  }
  if (!active(token, run)) return;
  if (token.enqueued === 0) {
    failSession(token, new Error('Could not generate any audio for this selection.'));
    return;
  }
  token.generationDone = true;
  log('info', 'session:synthesized', {
    chunks: token.chunks.length,
    ms: Date.now() - token.startedAt,
    buffered: queue.queueLength
  });
  if (queue.queueLength === 0 && !token.completed) complete(token);
}

function complete(token) {
  if (token.completed) return;
  token.completed = true;
  token.paused = false;
  token.buffering = false;
  stopKeepAlive();
  log('info', 'session:done', { ms: Date.now() - token.startedAt, chunks: token.chunks.length });
  publish({ status: 'done', progress: 1, index: token.chunks.length - 1, detail: '' });
}

function failSession(token, error) {
  if (!token || token.aborted) return;
  const message = String((error && error.message) || error || 'Speech generation failed');
  token.aborted = true;
  token.run += 1;
  queue.stop();
  stopKeepAlive();
  log('error', 'session:error', { message });
  publish({ status: 'error', error: message, detail: '' });
  reading = null;
  lastStatus = 'error';
  terminateWorker('fatal session error');
}

/* -------------------------------------------------------------------- actions */

async function pause() {
  if (!reading) return;
  if (reading.generationDone && queue.queueLength === 0) return;
  reading.paused = true;
  queue.pause();
  log('info', 'session:pause', { index: reading.index });
  publish({ status: sessionStatus(reading) });
}

function resume() {
  if (!reading) return;
  if (reading.generationDone && queue.queueLength === 0) return;
  reading.paused = false;
  if (!reading.generationDone && queue.queueLength === 0) reading.buffering = true;
  queue.resume();
  log('info', 'session:resume', { index: reading.index });
  publish({ status: sessionStatus(reading) });
}

function toggle() {
  if (!reading) return;
  if (reading.generationDone && queue.queueLength === 0) return;
  if (reading.paused) resume();
  else pause();
}

function stop() {
  const token = reading;
  const hadModelTask = Boolean(modelTask);
  const hadPending = pending.size > 0;
  if (modelTask) {
    modelTask.aborted = true;
    modelTask = null;
  }
  if (token) {
    token.aborted = true;
    token.run += 1;
  }
  queue.stop();
  stopKeepAlive();
  if (hadPending || hadModelTask) terminateWorker('session stopped');
  reading = null;
  lastStatus = 'idle';
  log('info', 'session:stop', { hadPending });
  notifyBackground({
    type: 'readit:state',
    state: { status: 'idle', tabId: token ? token.tabId : null, title: token ? token.title : '' }
  });
}

function replay(payload = {}) {
  if (!reading || !Array.isArray(reading.chunks) || reading.chunks.length === 0) {
    return { ok: false, error: 'There is no previous reading to replay.' };
  }
  const token = reading;
  // Reuse the same id so the page can still highlight the chunks it captured.
  start({
    id: token.id,
    tabId: token.tabId,
    title: token.title,
    chunks: token.chunks,
    voice: payload.voice || token.voice,
    model: payload.model || token.model,
    speed: payload.speed || token.speed,
    source: 'replay'
  });
  return { ok: true };
}

function seek(targetIndex) {
  if (!reading || reading.completed || !reading.readyAt) return;
  const token = reading;
  const total = token.chunks.length;
  if (total === 0) return;
  const target = Math.max(0, Math.min(total - 1, Math.trunc(Number(targetIndex) || 0)));
  token.run += 1;
  const run = token.run;
  queue.reset();
  queue.setSpeed(token.speed);
  if (token.paused) queue.pause();
  token.index = target;
  token.produced = target;
  token.currentFraction = 0;
  token.generationDone = false;
  token.buffering = !token.paused;
  token.completed = false;
  token.enqueued = 0;
  log('info', 'session:seek', { index: target, total });
  publish({
    status: sessionStatus(token),
    index: target,
    progress: target / total,
    detail: token.paused ? 'Paused' : 'Jumping to part…'
  });
  produce(token, run).catch((error) => {
    if (!active(token, run)) return;
    failSession(token, error);
  });
}

function skip(delta) {
  if (!reading || reading.completed || !reading.readyAt) return;
  const step = Number(delta) || 0;
  seek((reading.index || 0) + step);
}

function setSpeed(speed) {
  if (!reading) return;
  const value = Math.min(2, Math.max(0.5, Number(speed) || 1));
  reading.speed = value;
  queue.setSpeed(value);
  log('info', 'session:speed', { speed: value });
  publish({});
}

function setVoice(voiceId) {
  if (!reading || reading.completed || !voiceId || voiceId === reading.voice) return;
  const token = reading;
  token.voice = voiceId;
  // If the model is still downloading/loading, let runSession finish and pick up the new voice.
  if (!token.readyAt) {
    log('info', 'session:voice', { voice: voiceId, index: token.index, pendingLoad: true });
    publish({ voice: voiceId });
    return;
  }
  const index = Math.max(0, token.index);
  token.run += 1;
  const run = token.run;
  queue.reset();
  queue.setSpeed(token.speed);
  if (token.paused) queue.pause();
  token.index = index;
  token.produced = index;
  token.currentFraction = 0;
  token.generationDone = false;
  token.buffering = false;
  token.completed = false;
  token.readyAt = 0;
  log('info', 'session:voice', { voice: voiceId, index });
  publish({ status: 'loading', index, detail: 'Switching voice…', loadingProgress: null, progress: index / token.chunks.length });
  // Return immediately; the rest continues in the background so the message
  // channel (and the popup) never has to wait for the whole reading to finish.
  request('set-voice', { voice: voiceId }, { timeout: 60000 })
    .then(() => {
      if (!active(token, run)) return;
      token.readyAt = performance.now();
      publish({ status: sessionStatus(token), index, detail: '', loadingProgress: null });
      return produce(token, run);
    })
    .catch((error) => {
      if (!active(token, run)) return;
      failSession(token, error);
    });
}

function setModel(modelId) {
  if (!reading || reading.completed || !MODELS[modelId] || modelId === reading.model) return;
  const token = reading;
  const index = Math.max(0, token.index);
  token.model = modelId;
  token.run += 1;
  queue.stop();
  terminateWorker('model changed');
  queue.reset();
  queue.setSpeed(token.speed);
  if (token.paused) queue.pause();
  token.index = index;
  token.produced = index;
  token.currentFraction = 0;
  token.generationDone = false;
  token.buffering = false;
  token.completed = false;
  token.readyAt = 0;
  log('info', 'session:model', { model: modelId, index });
  publish({ status: 'loading', index, detail: 'Loading the new model…', loadingProgress: null });
  runSession(token);
}

async function downloadModel(payload = {}) {
  const modelId = MODELS[payload.model] ? payload.model : DEFAULT_SETTINGS.model;
  const voice = payload.voice || DEFAULT_SETTINGS.voice;
  const force = Boolean(payload.force);

  stop();
  if (force && worker) terminateWorker('redownload requested');

  const task = {
    id: `model-${Date.now()}`,
    model: modelId,
    voice,
    aborted: false,
    startedAt: Date.now(),
    lastProgressAt: 0
  };
  modelTask = task;
  startKeepAlive();
  log('info', force ? 'model:redownload' : 'model:download', { model: modelId, voice });
  notifyBackground({
    type: 'readit:state',
    state: {
      status: 'loading',
      id: task.id,
      tabId: null,
      title: '',
      model: modelId,
      voice,
      index: -1,
      total: 0,
      progress: 0,
      loadingProgress: null,
      detail: force ? 'Clearing old model and redownloading…' : 'Preparing model download…',
      elapsedMs: 0
    }
  });

  let watchdog = null;
  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (modelTask === task && !task.aborted) {
        task.aborted = true;
        modelTask = null;
        stopKeepAlive();
        terminateWorker('model download timed out');
        const msg = 'Model download timed out. Try again.';
        log('error', 'model:error', { model: modelId, message: msg });
        notifyBackground({
          type: 'readit:state',
          state: { status: 'error', id: task.id, tabId: null, error: msg }
        });
      }
    }, 60000);
  };
  armWatchdog();

  try {
    const info = await request(
      'load',
      { model: modelId, voice, force },
      {
        onProgress: (progress, phase) => {
          if (modelTask !== task || task.aborted) return;
          armWatchdog();
          const ratio = progressRatio(progress);
          const now = performance.now();
          if (!(progress && progress.cached) && ratio !== 1 && now - task.lastProgressAt < 200) return;
          task.lastProgressAt = now;
          notifyBackground({
            type: 'readit:state',
            state: {
              status: 'loading',
              id: task.id,
              tabId: null,
              title: '',
              model: modelId,
              voice,
              index: -1,
              total: 0,
              progress: ratio || 0,
              loadingProgress: ratio,
              detail: describeProgress(progress, phase),
              elapsedMs: Date.now() - task.startedAt
            }
          });
        }
      }
    );
    if (modelTask !== task || task.aborted) return;
    modelTask = null;
    stopKeepAlive();
    log('info', 'model:ready', {
      model: modelId,
      ms: Date.now() - task.startedAt,
      threads: info && info.threads
    });
    notifyBackground({
      type: 'readit:state',
      state: { status: 'idle', tabId: null, detail: '' }
    });
  } catch (error) {
    if (modelTask !== task || task.aborted) return;
    modelTask = null;
    stopKeepAlive();
    terminateWorker('model download failed');
    const msg = String((error && error.message) || error || 'Could not download model.');
    log('error', 'model:error', { model: modelId, message: msg });
    notifyBackground({
      type: 'readit:state',
      state: { status: 'error', id: task.id, tabId: null, error: msg }
    });
  } finally {
    clearTimeout(watchdog);
  }
}

async function clearModel() {
  stop();
  terminateWorker('model deleted');
  try {
    await caches.delete(CACHE_NAME);
  } catch {
    // The popup also deletes the cache; ignore failures here.
  }
  log('info', 'model:cleared', {});
  return { cleared: true };
}

async function handle(action, payload = {}) {
  switch (action) {
    case 'start':
      start(payload);
      break;
    case 'download-model':
      downloadModel(payload);
      break;
    case 'pause':
      await pause();
      break;
    case 'resume':
      resume();
      break;
    case 'toggle':
      toggle();
      break;
    case 'stop':
      stop();
      break;
    case 'replay':
      return replay(payload);
    case 'seek':
      seek(payload.index);
      break;
    case 'skip':
      skip(payload.delta);
      break;
    case 'set-speed':
      setSpeed(payload.speed);
      break;
    case 'set-voice':
      await setVoice(payload.voice);
      break;
    case 'set-model':
      await setModel(payload.model);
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
      log('error', 'action:error', { action: message.action, message: String((error && error.message) || error) });
      sendResponse({ ok: false, error: (error && error.message) || 'Something went wrong' });
    });
  return true;
});

log('info', 'offscreen:ready', {});
