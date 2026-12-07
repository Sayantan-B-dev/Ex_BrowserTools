const KEYS = {
  settings: "ryb.settings",
  library: "ryb.library",
  notes: "ryb.notes",
  highlights: "ryb.highlights",
  folders: "ryb.folders",
  stats: "ryb.stats",
  pendingClip: "ryb.pendingClip"
};

export const DEFAULT_SETTINGS = {
  theme: "paper",
  fontSize: 18,
  lineHeight: 1.7,
  autoScrollSpeed: 42,
  offlineCopies: true,
  offlineLimitMb: 250,
  ttsVoice: "",
  ttsRate: 1,
  statsGoal: 30,
  noteHeight: 46,
  lastDocId: "",
  lastView: "reader"
};

function storageGet(key) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(key, (result) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result ? result[key] : undefined);
    });
  });
}

function storageSet(key, value) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set({ [key]: value }, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

function storageRemove(key) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.remove(key, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

export async function getSettings() {
  const stored = await storageGet(KEYS.settings);
  return { ...DEFAULT_SETTINGS, ...(stored || {}) };
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await storageSet(KEYS.settings, next);
  return next;
}

export async function getLibrary() {
  const stored = await storageGet(KEYS.library);
  return Array.isArray(stored) ? stored : [];
}

export async function saveLibrary(list) {
  await storageSet(KEYS.library, Array.isArray(list) ? list : []);
}

export async function getNotes() {
  const stored = await storageGet(KEYS.notes);
  return {
    docs: (stored && stored.docs) || {},
    scratchpad: (stored && stored.scratchpad) || { text: "", updatedAt: 0 }
  };
}

export async function saveNotes(notes) {
  await storageSet(KEYS.notes, notes);
}

export async function getHighlights() {
  const stored = await storageGet(KEYS.highlights);
  return stored && typeof stored === "object" ? stored : {};
}

export async function saveHighlights(all) {
  await storageSet(KEYS.highlights, all || {});
}

export async function getFolders() {
  const stored = await storageGet(KEYS.folders);
  return Array.isArray(stored) ? stored : [];
}

export async function saveFolders(list) {
  await storageSet(KEYS.folders, Array.isArray(list) ? list : []);
}

export async function getStats() {
  const stored = await storageGet(KEYS.stats);
  return {
    days: (stored && stored.days) || {},
    updatedAt: (stored && stored.updatedAt) || 0
  };
}

export async function saveStats(stats) {
  await storageSet(KEYS.stats, stats);
}

export async function getPendingClip() {
  return storageGet(KEYS.pendingClip);
}

export async function clearPendingClip() {
  await storageRemove(KEYS.pendingClip);
}

export async function clearUserData() {
  await Promise.all([
    storageRemove(KEYS.library),
    storageRemove(KEYS.notes),
    storageRemove(KEYS.highlights),
    storageRemove(KEYS.folders),
    storageRemove(KEYS.stats)
  ]);
}
