/*
 * Audio queue.
 *
 * Chunks arrive from the speech worker small enough to start playing quickly.
 * A single <audio> element plays them in order, which gives pause/resume and
 * live speed changes for free. The queue applies back-pressure so a long
 * article never keeps more than a few seconds of audio in memory.
 */
export const SAMPLE_RATE = 24000;
const DEFAULT_TRAILING_SILENCE = 0.08;
const MAX_AHEAD = 5;

export function encodeWav(samples, sampleRate = SAMPLE_RATE, trailingSilence = DEFAULT_TRAILING_SILENCE) {
  const silence = Math.max(0, trailingSilence || 0);
  const total = samples.length + Math.round(silence * sampleRate);
  const buffer = new ArrayBuffer(44 + total * 2);
  const view = new DataView(buffer);
  const writeText = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + total * 2, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, total * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export class AudioQueue {
  constructor({ onStart, onProgress, onIdle, onError } = {}) {
    this.element = new Audio();
    this.element.preload = 'auto';
    this.element.preservesPitch = true;
    this.queue = [];
    this.current = null;
    this.paused = false;
    this.stopped = true;
    this.speed = 1;
    this.onStart = onStart || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onIdle = onIdle || (() => {});
    this.onError = onError || (() => {});
    this.waiters = [];
    this.playing = false;
    this.epoch = 0;
    this.lastProgressAt = 0;

    this.element.addEventListener('ended', () => this.advance());
    this.element.addEventListener('error', () => {
      const item = this.current;
      this.onError(item ? item.index : -1, 'The audio element could not play a chunk.');
      this.advance();
    });
    this.element.addEventListener('timeupdate', () => this.emitProgress());
  }

  get queueLength() {
    return this.queue.length + (this.current ? 1 : 0);
  }

  get position() {
    return this.current ? this.current.index : -1;
  }

  /** 0..1 progress inside the chunk that is currently playing. */
  get currentFraction() {
    if (!this.current) return 0;
    const duration = this.element.duration;
    if (!duration || !Number.isFinite(duration)) return 0;
    return Math.max(0, Math.min(1, this.element.currentTime / duration));
  }

  emitProgress() {
    if (!this.current) return;
    const now = Date.now();
    if (now - this.lastProgressAt < 300) return;
    this.lastProgressAt = now;
    const fraction = this.currentFraction;
    this.onProgress(this.current.index, fraction, this.element.currentTime, this.element.duration);
  }

  async enqueue(item) {
    const epoch = this.epoch;
    while (this.queueLength >= MAX_AHEAD && !this.stopped && epoch === this.epoch) {
      await new Promise((resolve, reject) => {
        this.waiters.push({ resolve, reject, epoch });
      });
    }
    if (this.stopped || epoch !== this.epoch) throw new Error('Playback stopped');
    if (!item.samples || item.samples.length === 0) return;
    const url = URL.createObjectURL(encodeWav(item.samples, SAMPLE_RATE, item.trailing));
    this.queue.push({ index: item.index, url });
    if (!this.playing && !this.paused) this.playNext();
  }

  notifyWaiters() {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter.resolve();
  }

  rejectWaiters(error) {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter.reject(error || new Error('Playback stopped'));
  }

  playNext() {
    if (this.stopped || this.paused) {
      this.playing = false;
      return;
    }
    const item = this.queue.shift();
    if (!item) {
      this.current = null;
      this.playing = false;
      this.onIdle();
      return;
    }
    this.current = item;
    this.playing = true;
    this.element.src = item.url;
    this.element.playbackRate = this.speed;
    this.onStart(item.index);
    const started = this.element.play();
    if (started && typeof started.catch === 'function') {
      started.catch((error) => {
        if (error && error.name === 'AbortError') return;
        // A browser that blocks playback should skip ahead, not stall the queue.
        this.onError(item.index, (error && error.message) || 'Playback was blocked.');
        this.advance();
      });
    }
    this.notifyWaiters();
  }

  advance() {
    if (this.current) {
      URL.revokeObjectURL(this.current.url);
      this.current = null;
    }
    if (this.stopped) {
      this.playing = false;
      return;
    }
    this.playNext();
  }

  pause() {
    this.paused = true;
    this.element.pause();
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.current) {
      this.element.playbackRate = this.speed;
      const started = this.element.play();
      if (started && typeof started.catch === 'function') {
        started.catch((error) => {
          if (error && error.name === 'AbortError') return;
          const index = this.current ? this.current.index : -1;
          this.onError(index, (error && error.message) || 'Playback was blocked.');
          this.advance();
        });
      }
    } else if (this.queue.length > 0) {
      this.playNext();
    }
  }

  setSpeed(speed) {
    this.speed = speed;
    this.element.playbackRate = speed;
  }

  stop() {
    this.epoch += 1;
    this.stopped = true;
    this.playing = false;
    this.paused = false;
    this.element.pause();
    this.element.removeAttribute('src');
    try {
      this.element.load();
    } catch {
      // Ignore teardown races.
    }
    for (const item of this.queue) URL.revokeObjectURL(item.url);
    this.queue = [];
    if (this.current) URL.revokeObjectURL(this.current.url);
    this.current = null;
    this.rejectWaiters(new Error('Playback stopped'));
  }

  reset() {
    this.stop();
    this.stopped = false;
    this.paused = false;
  }
}
