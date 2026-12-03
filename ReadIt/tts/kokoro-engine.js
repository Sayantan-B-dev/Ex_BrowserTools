/*
 * Kokoro-82M speech engine.
 *
 * Runs inside the offscreen document's dedicated speech worker: ONNX Runtime
 * Web (WASM) for the acoustic model, espeak-ng compiled to WebAssembly for
 * phonemisation. Model,
 * tokenizer and voice files are downloaded once from Hugging Face and kept in
 * the Cache API, so later sessions work offline.
 */
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { phonemize } from '../vendor/phonemizer.js';
import { MODELS, VOICES } from './voices.js';

const BASE = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';
const CACHE_NAME = 'readit-kokoro-v1';

// Kokoro accepts at most 510 phoneme tokens; leave room for the two boundaries.
const MAX_TOKENS = 500;
const STYLE_ROWS = 510;
const STYLE_WIDTH = 256;

// Resolve the bundled runtime relative to this module so the engine works both
// in the offscreen document and inside a dedicated Web Worker.
ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
// The manifest opts extension pages into cross-origin isolation, which enables
// SharedArrayBuffer and therefore multi-threaded WASM. Without isolation ORT
// silently falls back to one thread, so only ask for more when it is real.
const ISOLATED = typeof SharedArrayBuffer === 'function' && Boolean(globalThis.crossOriginIsolated);
export const WASM_THREADS = ISOLATED
  ? Math.max(2, Math.min(8, (globalThis.navigator && navigator.hardwareConcurrency) || 4))
  : 1;
ort.env.wasm.numThreads = WASM_THREADS;
ort.env.wasm.simd = true;
ort.env.wasm.proxy = false;
ort.env.logLevel = 'error';

async function cachedFetch(url, onProgress, shouldCache) {
  const cache = await caches.open(CACHE_NAME);
  const hit = await cache.match(url);
  if (hit) {
    if (onProgress) onProgress({ loaded: 1, total: 1, cached: true });
    return new Uint8Array(await hit.arrayBuffer());
  }

  // `no-store` keeps the browser's HTTP cache from holding a second copy of the
  // model; ReadIt stores it only in its own Cache API so "Delete model" really
  // frees the space.
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Kokoro download failed (${response.status}) for ${url}`);

  const total = Number(response.headers.get('content-length')) || 0;
  const chunks = [];
  let loaded = 0;
  if (response.body && onProgress) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onProgress({ loaded, total, cached: false });
    }
  } else {
    chunks.push(new Uint8Array(await response.arrayBuffer()));
    loaded = chunks[0].byteLength;
    if (onProgress) onProgress({ loaded, total: total || loaded, cached: false });
  }

  if (shouldCache && !shouldCache()) throw new Error('Download cancelled');
  const blob = new Blob(chunks, { type: 'application/octet-stream' });
  await cache.put(url, new Response(blob, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(loaded)
    }
  }));
  return new Uint8Array(await blob.arrayBuffer());
}

export class KokoroEngine {
  constructor() {
    this.threads = WASM_THREADS;
    this.session = null;
    this.modelId = null;
    this.tokenizer = null;
    this.voices = new Map();
    this.pendingLoad = null;
    this.lock = null;
    // Bumped whenever the cache is cleared so in-flight loads are discarded.
    this.epoch = 0;
  }

  get ready() {
    return Boolean(this.session && this.tokenizer);
  }

  async loadTokenizer(onProgress) {
    if (this.tokenizer) return this.tokenizer;
    const epoch = this.epoch;
    const bytes = await cachedFetch(
      `${BASE}tokenizer.json`,
      (progress) => onProgress?.({ ...(progress || {}), phase: 'tokenizer' }),
      () => this.epoch === epoch
    );
    if (this.epoch !== epoch) throw new Error('Download cancelled');
    const json = JSON.parse(new TextDecoder().decode(bytes));
    const vocab = json.model.vocab;
    const pattern = json.normalizer?.pattern?.Regex
      ? new RegExp(json.normalizer.pattern.Regex.slice(1, -1), 'gu')
      : null;
    this.tokenizer = { vocab, pattern };
    return this.tokenizer;
  }

  async loadModel(modelId, onProgress) {
    if (this.session && this.modelId === modelId) return this.session;
    // Two starts in quick succession must not download or build the model twice.
    if (this.pendingLoad) {
      try {
        await this.pendingLoad;
      } catch {
        // The other load failed; try again below.
      }
      if (this.session && this.modelId === modelId) return this.session;
    }
    this.pendingLoad = this.createSession(modelId, onProgress);
    try {
      return await this.pendingLoad;
    } finally {
      this.pendingLoad = null;
    }
  }

  async createSession(modelId, onProgress) {
    const model = MODELS[modelId] || MODELS.compact;
    const epoch = this.epoch;
    await this.loadTokenizer(onProgress);
    if (this.epoch !== epoch) throw new Error('Download cancelled');
    const bytes = await cachedFetch(`${BASE}${model.file}`, onProgress, () => this.epoch === epoch);
    if (this.epoch !== epoch) throw new Error('Download cancelled');
    const session = await ort.InferenceSession.create(bytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all'
    });
    if (this.epoch !== epoch) {
      try {
        await session.release();
      } catch {
        // Ignore.
      }
      throw new Error('Download cancelled');
    }
    if (this.session) {
      try {
        await this.session.release();
      } catch {
        // Releasing an already-released session is harmless.
      }
      this.session = null;
      this.modelId = null;
    }
    this.session = session;
    this.modelId = model.id;
    return this.session;
  }

  async loadVoice(voiceId) {
    const id = VOICES.some(v => v.id === voiceId) ? voiceId : 'af_heart';
    if (this.voices.has(id)) return this.voices.get(id);
    const epoch = this.epoch;
    const bytes = await cachedFetch(`${BASE}voices/${id}.bin`, undefined, () => this.epoch === epoch);
    if (this.epoch !== epoch) throw new Error('Download cancelled');
    if (bytes.byteLength % (STYLE_WIDTH * 4) !== 0) throw new Error(`Voice file ${id} is malformed`);
    const voice = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    this.voices.set(id, voice);
    return voice;
  }

  tokenize(phonemes) {
    const { vocab, pattern } = this.tokenizer;
    const cleaned = pattern ? phonemes.replace(pattern, '') : phonemes;
    const ids = [0];
    for (const char of cleaned) {
      const id = vocab[char];
      if (id !== undefined) ids.push(id);
    }
    ids.push(0);
    return ids;
  }

  async phonemes(text) {
    const lines = await phonemize(text, 'en-us');
    return lines.join(' ').replace(/\s+/g, ' ').trim();
  }

  /*
   * ONNX Runtime sessions are not safe for concurrent runs, so every synthesis
   * request is serialised through this promise chain.
   */
  async speak(text, options = {}) {
    if (options.signal?.aborted) return new Float32Array(0);
    const run = (this.lock || Promise.resolve()).then(() => {
      if (options.signal?.aborted) return new Float32Array(0);
      return this.speakNow(text, options);
    });
    this.lock = run.catch(() => {});
    return run;
  }

  async speakNow(text, { voiceId, signal } = {}) {
    if (!this.ready) throw new Error('Speech engine is not loaded yet');
    if (signal?.aborted) return new Float32Array(0);

    const phonemes = await this.phonemes(text);
    if (!phonemes) return new Float32Array(0);
    if (signal?.aborted) return new Float32Array(0);

    let ids = this.tokenize(phonemes);
    if (ids.length > MAX_TOKENS) {
      // Fall back to smaller pieces rather than losing the ending of a sentence.
      const words = text.trim().split(/\s+/).filter(Boolean);
      let firstText;
      let secondText;
      if (words.length > 1) {
        const middle = Math.ceil(words.length / 2);
        firstText = words.slice(0, middle).join(' ');
        secondText = words.slice(middle).join(' ');
      } else if (text.length > 1) {
        // A single enormous token (a URL or hash) cannot be split on spaces.
        const chars = Array.from(text);
        const middle = Math.ceil(chars.length / 2);
        firstText = chars.slice(0, middle).join('');
        secondText = chars.slice(middle).join('');
      } else {
        return new Float32Array(0);
      }
      if (!firstText || !secondText) return new Float32Array(0);
      const first = await this.speakNow(firstText, { voiceId, signal });
      if (signal?.aborted) return first;
      const second = await this.speakNow(secondText, { voiceId, signal });
      return concat(first, second);
    }
    if (ids.length <= 2) return new Float32Array(0);

    const voice = await this.loadVoice(voiceId);
    const row = Math.min(ids.length, STYLE_ROWS - 1);
    const style = voice.subarray(row * STYLE_WIDTH, row * STYLE_WIDTH + STYLE_WIDTH);

    if (signal?.aborted) return new Float32Array(0);
    const result = await this.session.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
      style: new ort.Tensor('float32', style, [1, STYLE_WIDTH]),
      speed: new ort.Tensor('float32', Float32Array.from([1]), [1])
    });
    const audio = result.waveform.data;
    return audio instanceof Float32Array ? audio : Float32Array.from(audio);
  }

  async clearCache() {
    this.epoch += 1;
    await this.release();
    await caches.delete(CACHE_NAME);
  }

  async release() {
    if (this.session) {
      try {
        await this.session.release();
      } catch {
        // Releasing an already-released session is harmless.
      }
    }
    this.session = null;
    this.modelId = null;
    this.tokenizer = null;
    this.voices.clear();
  }
}

function concat(a, b) {
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
