/*
 * Audio queue.
 *
 * Sentences are synthesized ahead of playback and played in order through a
 * single <audio> element, which gives pause/resume and live speed changes for
 * free. The queue applies back-pressure so a long article never keeps hundreds
 * of megabytes of audio in memory.
 */
const SAMPLE_RATE = 24000;
const TRAILING_SILENCE = 0.12;
const MAX_AHEAD = 4;

export function encodeWav(samples, sampleRate = SAMPLE_RATE) {
  const total = samples.length + Math.round(TRAILING_SILENCE * sampleRate);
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
  constructor({ onStart, onIdle } = {}) {
    this.element = new Audio();
    this.element.preload = 'auto';
    this.element.preservesPitch = true;
    this.queue = [];
    this.current = null;
    this.paused = false;
    this.stopped = true;
    this.speed = 1;
    this.onStart = onStart || (() => {});
    this.onIdle = onIdle || (() => {});
    this.waiters = [];
    this.playing = false;

    this.element.addEventListener('ended', () => this.advance());
    this.element.addEventListener('error', () => this.advance());
  }

  get queueLength() {
    return this.queue.length + (this.current ? 1 : 0);
  }

  async enqueue(index, samples) {
    if (samples.length === 0) return;
    while (this.queueLength >= MAX_AHEAD && !this.stopped) {
      await new Promise((resolve, reject) => {
        this.waiters.push({ resolve, reject });
      });
    }
    if (this.stopped) return;
    const url = URL.createObjectURL(encodeWav(samples));
    this.queue.push({ index, url });
    if (!this.playing && !this.paused) this.playNext();
  }

  notifyWaiters() {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter.resolve();
  }

  rejectWaiters() {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter.reject(new Error('Playback stopped'));
  }

  playNext() {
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
      const started = this.element.play();
      if (started && typeof started.catch === 'function') started.catch(() => {});
    } else if (this.queue.length > 0) {
      this.playNext();
    }
  }

  setSpeed(speed) {
    this.speed = speed;
    this.element.playbackRate = speed;
  }

  /** Number of sentences already played or being played. */
  get position() {
    return this.current ? this.current.index : -1;
  }

  stop() {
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
    this.rejectWaiters();
  }
}
