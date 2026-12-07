const MAX_CHUNK = 240;

function splitText(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || [clean];
  const chunks = [];
  for (const sentence of sentences) {
    const value = sentence.trim();
    if (!value) continue;
    if (value.length <= MAX_CHUNK) {
      chunks.push(value);
      continue;
    }
    const words = value.split(/\s+/);
    let current = "";
    for (const word of words) {
      if ((current + " " + word).trim().length > MAX_CHUNK) {
        if (current) chunks.push(current.trim());
        current = word;
      } else {
        current += ` ${word}`;
      }
    }
    if (current.trim()) chunks.push(current.trim());
  }
  return chunks;
}

export class ReaderTTS {
  constructor(onChange) {
    this.synth = globalThis.speechSynthesis || null;
    this.onChange = typeof onChange === "function" ? onChange : () => {};
    this.queue = [];
    this.index = 0;
    this.state = "idle";
    this.text = "";
    this.opts = { voiceName: "", rate: 1 };
    this.currentUtterance = null;
  }

  supported() {
    return Boolean(this.synth);
  }

  voices() {
    if (!this.synth) return [];
    return this.synth.getVoices().slice().sort((a, b) => {
      if (a.lang === b.lang) return a.name.localeCompare(b.name);
      return a.lang.localeCompare(b.lang);
    });
  }

  setState(state) {
    this.state = state;
    this.onChange(this.snapshot());
  }

  snapshot() {
    return {
      supported: this.supported(),
      state: this.state,
      index: this.index,
      total: this.queue.length
    };
  }

  speak(text, opts = {}) {
    if (!this.synth) return false;
    this.stop();
    this.queue = splitText(text);
    this.index = 0;
    this.text = String(text || "");
    this.opts = {
      voiceName: opts.voiceName || "",
      rate: Number(opts.rate) || 1
    };
    if (!this.queue.length) {
      this.setState("idle");
      return false;
    }
    this.setState("playing");
    this.next();
    return true;
  }

  next() {
    if (!this.synth || this.state === "idle") return;
    if (this.index >= this.queue.length) {
      this.queue = [];
      this.index = 0;
      this.currentUtterance = null;
      this.setState("idle");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(this.queue[this.index]);
    utterance.rate = this.opts.rate;
    const voices = this.voices();
    const voice =
      voices.find((item) => item.name === this.opts.voiceName) ||
      voices.find((item) => item.default) ||
      voices[0];
    if (voice) utterance.voice = voice;
    utterance.onend = () => {
      if (this.state !== "playing") return;
      this.index += 1;
      this.onChange(this.snapshot());
      this.next();
    };
    utterance.onerror = () => {
      if (this.state === "playing") this.setState("idle");
    };
    this.currentUtterance = utterance;
    this.synth.speak(utterance);
  }

  pause() {
    if (!this.synth || this.state !== "playing") return;
    this.synth.pause();
    this.setState("paused");
  }

  resume() {
    if (!this.synth || this.state !== "paused") return;
    this.synth.resume();
    this.setState("playing");
  }

  toggle() {
    if (this.state === "playing") this.pause();
    else if (this.state === "paused") this.resume();
  }

  stop() {
    if (this.synth) this.synth.cancel();
    this.queue = [];
    this.index = 0;
    this.currentUtterance = null;
    this.text = "";
    this.setState("idle");
  }
}
