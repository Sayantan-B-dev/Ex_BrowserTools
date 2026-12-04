/*
 * ReadIt speech worker.
 *
 * Runs the Kokoro model on its own thread so the offscreen document (and the
 * audio element it owns) never has to wait for WASM inference. The offscreen
 * document talks to this worker with tiny messages and pipes the returned
 * float samples straight into the audio queue.
 *
 * Messages in:
 *   { type: 'load',     id, model, voice }
 *   { type: 'set-voice', id, voice }
 *   { type: 'speak',    id, text, voice }
 *   { type: 'clear',    id }
 *   { type: 'ping',     id }
 *
 * Messages out:
 *   { type: 'progress', id, phase, progress }
 *   { type: 'loaded',   id, model, voice }
 *   { type: 'audio',    id, samples, synthMs, chars }
 *   { type: 'cleared',  id }
 *   { type: 'pong',     id }
 *   { type: 'error',    id, error }
 */
// espeak-ng's filesystem shim lazily references `window`; a worker has no
// window, so alias it before loading the engine. This is inert unless the
// IndexedDB-backed filesystem is actually used (ReadIt uses the in-memory FS).
if (typeof self.window === 'undefined') self.window = self;

const loaded = { model: null, voice: null };
let chain = Promise.resolve();
let enginePromise = null;
let engineInstance = null;

function post(message, transfer) {
  self.postMessage(message, transfer || []);
}

function preview(text) {
  return String(text || '').replace(/\s+/g, ' ').slice(0, 80);
}

async function getEngine() {
  if (engineInstance) return engineInstance;
  if (!enginePromise) {
    enginePromise = import('../tts/kokoro-engine.js').then(({ KokoroEngine }) => {
      engineInstance = new KokoroEngine();
      return engineInstance;
    });
  }
  return enginePromise;
}

async function ensureLoaded(engine, model, voice, id, force = false) {
  if (force) {
    await engine.evictModel(model, voice);
    if (loaded.model === model) loaded.model = null;
    if (loaded.voice === voice) loaded.voice = null;
  }
  if (model && loaded.model !== model) {
    let lastAt = 0;
    let lastPhase = '';
    await engine.loadModel(model, (progress) => {
      const phase = (progress && progress.phase) || 'model';
      const ratio = progress && progress.total ? progress.loaded / progress.total : progress && progress.cached ? 1 : null;
      const now = performance.now();
      // Throttle: a model download can emit thousands of network chunks, and
      // forwarding every one would flood the extension message channel.
      if (phase !== lastPhase || ratio === null || ratio >= 1 || now - lastAt > 150) {
        lastAt = now;
        lastPhase = phase;
        post({ type: 'progress', id, phase, progress });
      }
    });
    loaded.model = model;
  }
  if (voice && loaded.voice !== voice) {
    await engine.loadVoice(voice);
    loaded.voice = voice;
  }
}

async function handle(message) {
  const { type, id } = message;
  if (type === 'ping') {
    post({ type: 'pong', id });
    return;
  }

  const engine = await getEngine();
  switch (type) {
    case 'load':
      await ensureLoaded(engine, message.model, message.voice, id, Boolean(message.force));
      post({ type: 'loaded', id, model: loaded.model, voice: loaded.voice, threads: engine.threads });
      break;

    case 'set-voice':
      await ensureLoaded(engine, loaded.model, message.voice, id);
      post({ type: 'loaded', id, model: loaded.model, voice: loaded.voice, threads: engine.threads });
      break;

    case 'speak': {
      if (message.model && loaded.model !== message.model) {
        await ensureLoaded(engine, message.model, message.voice, id);
      }
      const started = performance.now();
      const samples = await engine.speak(message.text, { voiceId: message.voice });
      const synthMs = Math.round(performance.now() - started);
      // Copy before transferring so we never detach a buffer ORT still owns.
      const copy = samples && samples.length ? samples.slice() : new Float32Array(0);
      post(
        { type: 'audio', id, samples: copy, synthMs, chars: message.text.length, text: preview(message.text) },
        copy.length ? [copy.buffer] : []
      );
      break;
    }

    case 'clear':
      await engine.clearCache();
      loaded.model = null;
      loaded.voice = null;
      post({ type: 'cleared', id });
      break;

    default:
      post({ type: 'error', id, error: `Unknown worker message: ${type}` });
  }
}

// Register synchronously before any async import resolves so the first
// postMessage from offscreen.js is never dropped.
self.addEventListener('message', (event) => {
  const message = event.data;
  if (!message || !message.type) return;
  // Serialise everything: one inference at a time keeps timing predictable.
  chain = chain.then(async () => {
    try {
      await handle(message);
    } catch (error) {
      post({ type: 'error', id: message.id, error: String((error && error.message) || error) });
    }
  });
});

// Eagerly begin loading the speech engine module right away.
getEngine().catch((error) => {
  console.error('[ReadIt] worker engine import failed', error);
});
