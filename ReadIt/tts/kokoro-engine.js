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

const LIGATURES = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st'
};

export function normalizeForSpeech(text) {
  let s = String(text || '');
  // Strip invisible characters and soft hyphens common in PDFs and web pages.
  s = s.replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '');
  // Expand typographic ligatures.
  s = s.replace(/[\uFB00-\uFB06]/g, (ch) => LIGATURES[ch] || ch);
  // Normalize spaces and smart punctuation.
  s = s
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐‑‒]/g, '-')
    .replace(/\u2026/g, '...');

  // Make URLs and emails speakable instead of reading raw query noise.
  s = s.replace(/\bhttps?:\/\/([^\s/]+)([^\s]*)/gi, (_, host) => {
    const cleanHost = host.replace(/^www\./i, '').replace(/\./g, ' dot ');
    return `${cleanHost}`;
  });
  s = s.replace(/\bwww\.([a-z0-9.-]+\.[a-z]{2,})([^\s]*)/gi, (_, host) => host.replace(/\./g, ' dot '));
  s = s.replace(/\b([a-z0-9._%+-]+)@([a-z0-9.-]+\.[a-z]{2,})\b/gi, (_, user, host) => {
    return `${user.replace(/[._-]+/g, ' ')} at ${host.replace(/\./g, ' dot ')}`;
  });

  // Expand common shorthand, units, and symbols that espeak-ng skips or mangles.
  s = s
    .replace(/\be\.g\./gi, 'for example')
    .replace(/\bi\.e\./gi, 'that is')
    .replace(/\betc\./gi, 'et cetera')
    .replace(/\bvs\./gi, 'versus')
    .replace(/\bw\/o\b/gi, 'without')
    .replace(/\bw\//gi, 'with ')
    .replace(/(\d)\s*°\s*C\b/g, '$1 degrees Celsius')
    .replace(/(\d)\s*°\s*F\b/g, '$1 degrees Fahrenheit')
    .replace(/°/g, ' degrees')
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\s*[→⇒➜]\s*/g, ' to ')
    .replace(/\s*±\s*/g, ' plus or minus ')
    .replace(/\s*≈\s*/g, ' approximately ')
    .replace(/\s*≠\s*/g, ' not equal to ')
    .replace(/\s*≤\s*/g, ' less than or equal to ')
    .replace(/\s*≥\s*/g, ' greater than or equal to ')
    .replace(/[©®™•▪▫◦‣▸▹●○■□✓✔✕✖★☆]/g, '')
    .replace(/([A-Za-z0-9])_([A-Za-z0-9])/g, '$1 $2')
    .replace(/[`*_~]/g, '');

  // Collapse excess whitespace for natural prosody.
  return s.replace(/\s+/g, ' ').trim();
}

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
ort.env.wasm.initTimeout = 15000;
ort.env.logLevel = 'error';

async function cachedFetch(url, onProgress, shouldCache) {
  const cache = await caches.open(CACHE_NAME);
  const hit = await cache.match(url);
  if (hit) {
    if (onProgress) onProgress({ loaded: 1, total: 1, cached: true });
    return { bytes: new Uint8Array(await hit.arrayBuffer()), fromCache: true };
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
    const single = new Uint8Array(await response.arrayBuffer());
    chunks.push(single);
    loaded = single.byteLength;
    if (onProgress) onProgress({ loaded, total: total || loaded, cached: false });
  }

  if (shouldCache && !shouldCache()) throw new Error('Download cancelled');
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    bytes.set(chunks[i], offset);
    offset += chunks[i].byteLength;
    chunks[i] = null;
  }
  chunks.length = 0;

  await cache.put(url, new Response(bytes, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(loaded)
    }
  }));
  return { bytes, fromCache: false };
}

async function evictCached(url) {
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.delete(url);
  } catch {
    // Ignore cache eviction errors.
  }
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
    const url = `${BASE}tokenizer.json`;
    const { bytes, fromCache } = await cachedFetch(
      url,
      (progress) => onProgress?.({ ...(progress || {}), phase: 'tokenizer' }),
      () => this.epoch === epoch
    );
    if (this.epoch !== epoch) throw new Error('Download cancelled');
    let json;
    try {
      json = JSON.parse(new TextDecoder().decode(bytes));
    } catch (error) {
      if (fromCache) await evictCached(url);
      throw error;
    }
    const vocab = json.model.vocab;
    let pattern = null;
    const rawRegex = json.normalizer?.pattern?.Regex;
    if (typeof rawRegex === 'string' && rawRegex.length > 0) {
      const body = rawRegex.startsWith('/') && rawRegex.endsWith('/') && rawRegex.length >= 2
        ? rawRegex.slice(1, -1)
        : rawRegex;
      try {
        pattern = new RegExp(body, 'gu');
      } catch {
        pattern = null;
      }
    }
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
    const url = `${BASE}${model.file}`;
    const { bytes, fromCache } = await cachedFetch(url, onProgress, () => this.epoch === epoch);
    if (this.epoch !== epoch) throw new Error('Download cancelled');
    let session;
    try {
      session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all'
      });
    } catch (error) {
      if (fromCache) await evictCached(url);
      throw error;
    }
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
    const url = `${BASE}voices/${id}.bin`;
    const { bytes, fromCache } = await cachedFetch(url, undefined, () => this.epoch === epoch);
    if (this.epoch !== epoch) throw new Error('Download cancelled');
    if (bytes.byteLength === 0 || bytes.byteLength % (STYLE_WIDTH * 4) !== 0) {
      if (fromCache) await evictCached(url);
      throw new Error(`Voice file ${id} is malformed`);
    }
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

  async phonemes(text, voiceId) {
    const clean = normalizeForSpeech(text);
    if (!clean) return '';
    // `gmw/en` switches reliably from `en-us` in espeak-ng (whereas `en-gb` stays sticky).
    const lang = voiceId && voiceId.startsWith('b') ? 'gmw/en' : 'en-us';
    const lines = await phonemize(clean, lang);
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

    const phonemes = await this.phonemes(text, voiceId);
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
    const row = Math.max(0, Math.min(ids.length - 2, STYLE_ROWS - 1));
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

  async evictModel(modelId, voiceId) {
    this.epoch += 1;
    const model = MODELS[modelId] || MODELS.compact;
    const urls = [`${BASE}tokenizer.json`, `${BASE}${model.file}`];
    if (voiceId) {
      const id = VOICES.some((v) => v.id === voiceId) ? voiceId : 'af_heart';
      urls.push(`${BASE}voices/${id}.bin`);
      this.voices.delete(id);
    }
    if (this.modelId === model.id) {
      if (this.session) {
        try {
          await this.session.release();
        } catch {
          // Ignore.
        }
      }
      this.session = null;
      this.modelId = null;
    }
    this.tokenizer = null;
    await Promise.all(urls.map((url) => evictCached(url)));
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
