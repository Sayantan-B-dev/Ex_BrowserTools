import { getStats, saveStats } from "./storage.js";
import { todayKey } from "./util.js";

const IDLE_LIMIT_MS = 3 * 60 * 1000;
const TICK_MS = 10 * 1000;

export class ReadingStats {
  constructor() {
    this.data = { days: {}, updatedAt: 0 };
    this.loaded = false;
    this.session = null;
    this.timer = 0;
    this.lastFlush = 0;
  }

  async load() {
    if (this.loaded) return this.data;
    this.data = await getStats();
    this.loaded = true;
    return this.data;
  }

  day(date = new Date()) {
    const key = todayKey(date);
    if (!this.data.days[key]) {
      this.data.days[key] = { seconds: 0, pages: 0, docs: 0 };
    }
    return this.data.days[key];
  }

  async start(docId, kind) {
    await this.load();
    if (this.session) await this.stop();
    this.session = {
      docId,
      kind,
      pages: new Set(),
      startedAt: Date.now(),
      lastTick: Date.now(),
      lastActivity: Date.now(),
      countedDoc: false
    };
    this.lastFlush = Date.now();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pointermove", this.onActivity, { passive: true });
    window.addEventListener("keydown", this.onActivity, { passive: true });
    window.addEventListener("scroll", this.onActivity, { passive: true });
  }

  onVisibility = () => {
    if (this.session) this.session.lastActivity = Date.now();
  };

  onActivity = () => {
    if (this.session) this.session.lastActivity = Date.now();
  };

  setLocation(page) {
    if (!this.session) return;
    if (page != null && Number.isFinite(Number(page))) this.session.pages.add(Number(page));
    this.session.lastActivity = Date.now();
  }

  tick() {
    const session = this.session;
    if (!session) return;
    const now = Date.now();
    const elapsed = Math.min((now - session.lastTick) / 1000, 30);
    session.lastTick = now;
    if (document.visibilityState === "visible" && now - session.lastActivity < IDLE_LIMIT_MS) {
      const day = this.day();
      day.seconds += elapsed;
      if (session.pages.size) {
        const previous = Number(day.pages) || 0;
        day.pages = previous + session.pages.size;
        session.pages.clear();
      }
      if (!session.countedDoc) {
        day.docs = (Number(day.docs) || 0) + 1;
        session.countedDoc = true;
      }
      this.data.updatedAt = now;
    }
    if (now - this.lastFlush > 25000) this.flush();
  }

  async stop() {
    if (!this.session) return;
    clearInterval(this.timer);
    this.timer = 0;
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pointermove", this.onActivity);
    window.removeEventListener("keydown", this.onActivity);
    window.removeEventListener("scroll", this.onActivity);
    this.session = null;
    await this.flush();
  }

  async flush() {
    this.data.updatedAt = Date.now();
    this.lastFlush = Date.now();
    try {
      await saveStats(this.data);
    } catch {
      void 0;
    }
  }

  snapshot() {
    return this.data;
  }

  today() {
    const key = todayKey();
    return this.data.days[key] || { seconds: 0, pages: 0, docs: 0 };
  }

  streak() {
    let count = 0;
    const cursor = new Date();
    for (let i = 0; i < 370; i += 1) {
      const key = todayKey(cursor);
      const day = this.data.days[key];
      if (day && (day.seconds > 0 || day.pages > 0)) {
        count += 1;
        cursor.setDate(cursor.getDate() - 1);
        continue;
      }
      if (i === 0) {
        cursor.setDate(cursor.getDate() - 1);
        continue;
      }
      break;
    }
    return count;
  }

  recentDays(count = 14) {
    const days = [];
    const cursor = new Date();
    for (let i = count - 1; i >= 0; i -= 1) {
      const date = new Date(cursor);
      date.setDate(cursor.getDate() - i);
      const key = todayKey(date);
      days.push({
        key,
        date,
        seconds: (this.data.days[key] && this.data.days[key].seconds) || 0,
        pages: (this.data.days[key] && this.data.days[key].pages) || 0
      });
    }
    return days;
  }
}
