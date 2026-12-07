import {
  $,
  $$,
  baseName,
  clamp,
  debounce,
  downloadText,
  escapeHtml,
  extOf,
  fileId,
  formatBytes,
  formatDate,
  formatDuration,
  isSupportedName,
  kindForFile,
  kindLabel,
  safeFilename,
  throttleFrame,
  uid
} from "./lib/util.js";
import * as db from "./lib/db.js";
import * as store from "./lib/storage.js";
import { openDocument } from "./lib/doc-engine.js";
import { colorCss, HIGHLIGHT_COLORS } from "./lib/highlights.js";
import { renderMarkdown } from "./lib/markdown.js";
import { searchLibrary } from "./lib/search.js";
import { ReadingStats } from "./lib/stats.js";
import { ReaderTTS } from "./lib/tts.js";

const el = {
  themeBtn: $("#themeBtn"),
  settingsBtn: $("#settingsBtn"),
  tabs: $$(".tab"),
  views: {
    reader: $("#viewReader"),
    library: $("#viewLibrary"),
    folders: $("#viewFolders"),
    stats: $("#viewStats")
  },
  emptyState: $("#emptyState"),
  dropzone: $("#dropzone"),
  browseBtn: $("#browseBtn"),
  emptyFolderBtn: $("#emptyFolderBtn"),
  recentMini: $("#recentMini"),
  readerState: $("#readerState"),
  backBtn: $("#backBtn"),
  docTitle: $("#docTitle"),
  docMeta: $("#docMeta"),
  readerNoteBtn: $("#readerNoteBtn"),
  prevPage: $("#prevPage"),
  nextPage: $("#nextPage"),
  pageInput: $("#pageInput"),
  pageTotal: $("#pageTotal"),
  zoomGroup: $("#zoomGroup"),
  zoomOut: $("#zoomOut"),
  zoomLabel: $("#zoomLabel"),
  zoomIn: $("#zoomIn"),
  tocBtn: $("#tocBtn"),
  findBtn: $("#findBtn"),
  ttsBtn: $("#ttsBtn"),
  autoBtn: $("#autoBtn"),
  focusBtn: $("#focusBtn"),
  viewer: $("#viewer"),
  progressBar: $("#progressBar"),
  bottomLabel: $("#bottomLabel"),
  bottomProgress: $("#bottomProgress"),
  noteBtn: $("#noteBtn"),
  libraryBrowse: $("#libraryBrowse"),
  librarySearch: $("#librarySearch"),
  librarySort: $("#librarySort"),
  libraryList: $("#libraryList"),
  libraryEmpty: $("#libraryEmpty"),
  addFolderBtn: $("#addFolderBtn"),
  folderList: $("#folderList"),
  foldersEmpty: $("#foldersEmpty"),
  folderBrowse: $("#folderBrowse"),
  folderBack: $("#folderBack"),
  folderBrowseName: $("#folderBrowseName"),
  rescanFolder: $("#rescanFolder"),
  folderSearch: $("#folderSearch"),
  folderFiles: $("#folderFiles"),
  folderEmpty: $("#folderEmpty"),
  goalInput: $("#goalInput"),
  statCards: $("#statCards"),
  statsChart: $("#statsChart"),
  chartTotal: $("#chartTotal"),
  tocPop: $("#tocPop"),
  tocList: $("#tocList"),
  findPop: $("#findPop"),
  findInput: $("#findInput"),
  findResults: $("#findResults"),
  ttsPop: $("#ttsPop"),
  ttsVoice: $("#ttsVoice"),
  ttsRate: $("#ttsRate"),
  ttsPlay: $("#ttsPlay"),
  ttsPlayLabel: $("#ttsPlayLabel"),
  ttsPause: $("#ttsPause"),
  ttsStop: $("#ttsStop"),
  ttsStatus: $("#ttsStatus"),
  settingsModal: $("#settingsModal"),
  closeSettings: $("#closeSettings"),
  setTheme: $("#setTheme"),
  setFont: $("#setFont"),
  fontOut: $("#fontOut"),
  setLine: $("#setLine"),
  lineOut: $("#lineOut"),
  setSpeed: $("#setSpeed"),
  speedOut: $("#speedOut"),
  setOffline: $("#setOffline"),
  setLimit: $("#setLimit"),
  storageUsed: $("#storageUsed"),
  clearCacheBtn: $("#clearCacheBtn"),
  eraseAllBtn: $("#eraseAllBtn"),
  selectionBar: $("#selectionBar"),
  selectionNote: $("#selectionNote"),
  noteDrawer: $("#noteDrawer"),
  drawerGrip: $("#drawerGrip"),
  closeNoteDrawer: $("#closeNoteDrawer"),
  noteState: $("#noteState"),
  noteText: $("#noteText"),
  notePreview: $("#notePreview"),
  notePreviewBtn: $("#notePreviewBtn"),
  exportNoteBtn: $("#exportNoteBtn"),
  highlightCount: $("#highlightCount"),
  highlightList: $("#highlightList"),
  noteTabs: $$(".drawer-tab"),
  fileInput: $("#fileInput"),
  refileInput: $("#refileInput"),
  dropOverlay: $("#dropOverlay"),
  toast: $("#toast"),
  focusRuler: $("#focusRuler")
};

const state = {
  settings: { ...store.DEFAULT_SETTINGS },
  library: [],
  notes: { docs: {}, scratchpad: { text: "", updatedAt: 0 } },
  highlights: {},
  folders: [],
  view: "reader",
  current: null,
  engine: null,
  location: { page: 1, label: "", progress: 0 },
  libraryQuery: "",
  librarySort: "recent",
  libraryToken: 0,
  openFolderId: null,
  folderEntries: [],
  folderQuery: "",
  folderLoading: false,
  folderError: "",
  folderCache: new Map(),
  noteTab: "doc",
  noteDirty: false,
  notePreview: false,
  noteTimer: 0,
  toc: [],
  findToken: 0,
  findResults: [],
  tts: null,
  autoScroll: false,
  autoPaused: false,
  autoRaf: 0,
  autoLast: 0,
  focusMode: false,
  pendingSelection: null,
  pendingEntry: null,
  stats: null,
  dragDepth: 0,
  toastTimer: 0
};

const persistLibrarySoon = debounce(() => {
  store.saveLibrary(state.library).catch(() => {});
}, 800);

const captureSelectionSoon = debounce(() => {
  if (state.view !== "reader" || !state.engine) {
    hideSelectionBar();
    return;
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) {
    hideSelectionBar();
    return;
  }
  const range = selection.getRangeAt(0);
  if (!el.viewer.contains(range.commonAncestorContainer)) {
    hideSelectionBar();
    return;
  }
  const captured = state.engine.captureSelection();
  if (!captured) {
    hideSelectionBar();
    return;
  }
  state.pendingSelection = captured;
  markAutoPause();
  showSelectionBar(range.getBoundingClientRect());
}, 80);

function applySettings() {
  const root = document.documentElement;
  const theme = ["paper", "sepia", "dark"].includes(state.settings.theme)
    ? state.settings.theme
    : "paper";
  root.dataset.theme = theme;
  root.style.setProperty("--reader-font", `${state.settings.fontSize}px`);
  root.style.setProperty("--reader-line", String(state.settings.lineHeight));
  syncSettingsControls();
}

function syncSettingsControls() {
  if (el.setTheme) el.setTheme.value = state.settings.theme;
  if (el.setFont) el.setFont.value = String(state.settings.fontSize);
  if (el.fontOut) el.fontOut.textContent = `${state.settings.fontSize}px`;
  if (el.setLine) el.setLine.value = String(state.settings.lineHeight);
  if (el.lineOut) el.lineOut.textContent = state.settings.lineHeight.toFixed(1);
  if (el.setSpeed) el.setSpeed.value = String(state.settings.autoScrollSpeed);
  if (el.speedOut) el.speedOut.textContent = String(state.settings.autoScrollSpeed);
  if (el.setOffline) el.setOffline.checked = Boolean(state.settings.offlineCopies);
  if (el.setLimit) el.setLimit.value = String(state.settings.offlineLimitMb);
  if (el.goalInput) el.goalInput.value = String(state.settings.statsGoal);
}

function toast(message, error = false) {
  clearTimeout(state.toastTimer);
  el.toast.textContent = message;
  el.toast.hidden = false;
  el.toast.classList.toggle("error", Boolean(error));
  state.toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 3400);
}

function switchView(view, options = {}) {
  state.view = view;
  for (const tab of el.tabs) {
    const active = tab.dataset.view === view;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  for (const [name, panel] of Object.entries(el.views)) {
    panel.hidden = name !== view;
  }
  if (view !== "reader") {
    hideSelectionBar();
    closePopovers();
  }
  if (view === "library") renderLibrary();
  if (view === "folders") renderFolders();
  if (view === "stats") {
    renderStats();
    state.stats?.flush();
  }
  if (options.remember !== false) {
    state.settings.lastView = view;
    store.saveSettings({ lastView: view }).catch(() => {});
  }
}

function handleLocation(location) {
  if (!location) return;
  state.location = location;
  const engine = state.engine;
  const total = engine ? engine.pageCount : 1;
  el.pageInput.max = String(total);
  el.pageTotal.textContent = `/ ${total}`;
  if (document.activeElement !== el.pageInput) el.pageInput.value = String(location.page);
  const progress = clamp(Number(location.progress) || 0, 0, 1);
  el.progressBar.style.width = `${progress * 100}%`;
  el.bottomProgress.style.width = `${progress * 100}%`;
  if (state.current) {
    el.bottomLabel.textContent = `${state.current.meta.name} · ${location.label}`;
    state.current.meta.lastPage = location.page;
    state.current.meta.progress = progress;
    state.current.meta.label = location.label;
    persistLibrarySoon();
  } else {
    el.bottomLabel.textContent = location.label || "Nothing open";
  }
  state.stats?.setLocation(location.page);
  if (engine && engine.kind === "pdf") syncZoom();
}

function syncZoom() {
  if (!state.engine || state.engine.kind !== "pdf") return;
  const percent = Math.round((state.engine.zoom || 1) * 100);
  el.zoomLabel.textContent = `${percent}%`;
}

function showReaderError(error) {
  const card = document.createElement("div");
  card.className = "doc-error";
  const title = document.createElement("h2");
  title.textContent = "Could not open this file";
  const text = document.createElement("p");
  text.textContent = (error && error.message) || "The file could not be read.";
  const button = document.createElement("button");
  button.className = "btn btn-primary btn-small";
  button.textContent = "Browse another file";
  button.addEventListener("click", () => el.fileInput.click());
  card.append(title, text, button);
  el.viewer.replaceChildren(card);
  el.pageTotal.textContent = "/ 1";
  el.pageInput.value = "1";
  el.progressBar.style.width = "0%";
  el.bottomProgress.style.width = "0%";
}

async function openFile(file, source = null, options = {}) {
  const kind = kindForFile(file);
  if (!kind) {
    toast("This file type is not supported yet. Try a PDF, DOCX, PPTX, text or image.", true);
    return;
  }
  await flushNoteSave();
  stopAutoScroll();
  closePopovers();
  hideSelectionBar();
  state.tts?.stop();
  await state.stats?.stop();

  if (state.engine) {
    try {
      state.engine.destroy();
    } catch {
      void 0;
    }
    state.engine = null;
  }

  const id = await fileId(file);
  const now = Date.now();
  let meta = state.library.find((item) => item.id === id);
  if (!meta) {
    meta = {
      id,
      name: file.name,
      ext: extOf(file.name),
      kind,
      size: file.size,
      lastModified: file.lastModified || now,
      addedAt: now,
      lastOpenedAt: now,
      lastPage: 1,
      progress: 0,
      label: "",
      pinned: false,
      source: source || { type: "file" },
      offline: false
    };
    state.library.unshift(meta);
  } else {
    meta.lastOpenedAt = now;
    meta.kind = kind;
    meta.ext = extOf(file.name);
    meta.size = file.size;
    meta.lastModified = file.lastModified || meta.lastModified;
    if (source) meta.source = source;
  }
  await store.saveLibrary(state.library);
  state.settings.lastDocId = id;
  store.saveSettings({ lastDocId: id, lastView: "reader" }).catch(() => {});

  state.current = {
    id,
    file,
    meta,
    highlights: state.highlights[id] || []
  };

  el.emptyState.hidden = true;
  el.readerState.hidden = false;
  el.docTitle.textContent = file.name;
  el.docMeta.textContent = `${kindLabel(kind)} · ${formatBytes(file.size)}`;
  el.pageInput.value = "1";
  el.pageTotal.textContent = "/ 1";
  el.progressBar.style.width = "0%";
  el.bottomProgress.style.width = "0%";
  el.bottomLabel.textContent = file.name;
  el.zoomGroup.style.display = kind === "pdf" ? "" : "none";
  switchView("reader", { remember: false });

  state.toc = [];
  renderHighlights();
  loadNoteEditor();

  const hooks = {
    onLocation: handleLocation,
    onToc: (toc) => {
      state.toc = toc || [];
      if (!el.tocPop.hidden) renderToc();
    }
  };

  try {
    const engine = await openDocument(file, el.viewer, hooks);
    if (!state.current || state.current.id !== id) {
      engine.destroy();
      return;
    }
    state.engine = engine;
    state.toc = engine.toc || [];
    engine.setHighlights(state.current.highlights);
    el.zoomGroup.style.display = engine.kind === "pdf" ? "" : "none";
    if (meta.lastPage && meta.lastPage > 1 && engine.pageCount > 1) {
      setTimeout(() => {
        if (state.engine === engine) engine.goToPage(Math.min(meta.lastPage, engine.pageCount));
      }, 90);
    }
    syncZoom();
    await state.stats.start(id, kind);
    cacheCurrentFile(file, meta);
    indexCurrentText(id);
    renderRecent();
    renderLibrary();
    if (options.toast !== false) toast(`Opened ${file.name}`);
  } catch (error) {
    console.error("ReadYourBooks:", error);
    state.engine = null;
    showReaderError(error);
  }
}

async function openEntry(meta, options = {}) {
  if (!meta) return;
  const file = await resolveEntryFile(meta);
  if (!file) {
    if (options.quiet) return;
    state.pendingEntry = meta;
    el.refileInput.value = "";
    el.refileInput.click();
    toast("The offline copy is missing. Pick this file again to reopen it.");
    return;
  }
  await openFile(file, meta.source, { toast: options.quiet ? false : true });
}

async function resolveEntryFile(meta) {
  try {
    const record = await db.getFile(meta.id);
    if (record && record.blob) {
      return new File([record.blob], record.name || meta.name, {
        type: record.type || "",
        lastModified: record.lastModified || meta.lastModified || Date.now()
      });
    }
  } catch {
    void 0;
  }

  if (meta.source && meta.source.type === "folder" && meta.source.folderId) {
    try {
      const handle = await getFolderHandle(meta.source.folderId);
      if (!handle) return null;
      const allowed = await ensurePermission(handle, true);
      if (!allowed) {
        toast("Reconnect this folder from the Folders tab first.", true);
        return null;
      }
      let dir = handle;
      for (const part of meta.source.path || []) {
        dir = await dir.getDirectoryHandle(part);
      }
      const fileHandle = await dir.getFileHandle(meta.name);
      return await fileHandle.getFile();
    } catch (error) {
      console.warn("ReadYourBooks: folder reopen failed", error);
    }
  }
  return null;
}

async function cacheCurrentFile(file, meta) {
  if (!state.settings.offlineCopies) return;
  const limitBytes = Number(state.settings.offlineLimitMb) * 1024 * 1024;
  if (file.size > limitBytes || file.size > 1024 * 1024 * 1024) return;
  try {
    await db.putFile({
      id: meta.id,
      blob: file,
      name: file.name,
      type: file.type || "",
      lastModified: file.lastModified || Date.now(),
      size: file.size,
      savedAt: Date.now()
    });
    meta.offline = true;
    await store.saveLibrary(state.library);
    enforceCacheLimit();
  } catch (error) {
    console.warn("ReadYourBooks: offline copy failed", error);
  }
}

async function enforceCacheLimit() {
  try {
    const files = await db.listFiles();
    const limit = Number(state.settings.offlineLimitMb) * 1024 * 1024;
    const pinned = new Set(state.library.filter((item) => item.pinned).map((item) => item.id));
    files.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
    let total = files.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
    if (total <= limit) return;
    let changed = false;
    for (const record of files) {
      if (total <= limit) break;
      if (pinned.has(record.id) || (state.current && state.current.id === record.id)) continue;
      await db.deleteFile(record.id);
      total -= Number(record.size) || 0;
      const meta = state.library.find((item) => item.id === record.id);
      if (meta) meta.offline = false;
      changed = true;
    }
    if (changed) await store.saveLibrary(state.library);
  } catch {
    void 0;
  }
}

function indexCurrentText(id) {
  const engine = state.engine;
  if (!engine) return;
  setTimeout(async () => {
    if (!state.current || state.current.id !== id || state.engine !== engine) return;
    try {
      const text = await Promise.resolve(engine.getText());
      if (text && text.trim()) {
        await db.putText({
          id,
          text: text.slice(0, 2000000),
          updatedAt: Date.now()
        });
      }
    } catch {
      void 0;
    }
  }, 1400);
}

function renderRecent() {
  const recent = state.library
    .slice()
    .sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0))
    .slice(0, 3);
  el.recentMini.replaceChildren();
  if (!recent.length) return;
  const label = document.createElement("div");
  label.className = "recent-label";
  label.innerHTML = "<span>Continue reading</span><span>Recent</span>";
  el.recentMini.appendChild(label);
  for (const meta of recent) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "recent-row";
    const kind = document.createElement("span");
    kind.className = "kind";
    kind.textContent = kindLabel(meta.kind);
    const name = document.createElement("span");
    name.className = "name";
    const strong = document.createElement("strong");
    strong.textContent = meta.name;
    const small = document.createElement("span");
    small.textContent = `${formatDate(meta.lastOpenedAt)} · ${Math.round((meta.progress || 0) * 100)}%`;
    name.append(strong, small);
    row.append(kind, name);
    row.addEventListener("click", () => openEntry(meta));
    el.recentMini.appendChild(row);
  }
}

function sortDocs(docs) {
  const value = state.librarySort;
  return docs.slice().sort((a, b) => {
    if (a.pinned !== b.pinned && value !== "name") return a.pinned ? -1 : 1;
    if (value === "name") return String(a.name).localeCompare(String(b.name));
    if (value === "progress") return (b.progress || 0) - (a.progress || 0);
    if (value === "pinned") return Number(b.pinned || 0) - Number(a.pinned || 0);
    return (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0);
  });
}

async function renderLibrary() {
  const token = ++state.libraryToken;
  const query = state.libraryQuery.trim();
  let results = null;
  if (query.length >= 2) {
    results = await searchLibrary(query, state.library);
    if (token !== state.libraryToken) return;
  }

  const snippets = new Map();
  let docs;
  if (results) {
    docs = results.map((item) => {
      snippets.set(item.doc.id, item.snippet);
      return item.doc;
    });
    if (state.librarySort !== "name") {
      docs = sortDocs(docs);
    }
  } else {
    docs = sortDocs(state.library);
  }

  el.libraryList.replaceChildren();
  el.libraryEmpty.hidden = state.library.length > 0 || Boolean(query);
  el.libraryEmpty.querySelector("h2").textContent = state.library.length
    ? "No matches"
    : "Nothing on the shelf yet";
  if (query && !docs.length) {
    const empty = document.createElement("div");
    empty.className = "placeholder";
    empty.innerHTML = "<h2>No matches</h2><p>Try a different title or word from inside a document you have opened before.</p>";
    el.libraryList.appendChild(empty);
    return;
  }

  for (const meta of docs) {
    const card = document.createElement("div");
    card.className = `shelf-card${meta.pinned ? " pinned" : ""}`;
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `Open ${meta.name}`);
    const badge = document.createElement("span");
    badge.className = `doc-badge k-${meta.kind || "text"}`;
    badge.textContent = kindLabel(meta.kind);
    const main = document.createElement("div");
    main.className = "shelf-main";
    const title = document.createElement("div");
    title.className = "shelf-title";
    title.textContent = meta.name;
    const metaLine = document.createElement("div");
    metaLine.className = "shelf-meta";
    const parts = [
      formatDate(meta.lastOpenedAt),
      `${Math.round((meta.progress || 0) * 100)}%`,
      meta.offline ? "cached" : "not cached"
    ];
    for (let index = 0; index < parts.length; index += 1) {
      if (index > 0) {
        const dot = document.createElement("span");
        dot.className = "dot";
        metaLine.appendChild(dot);
      }
      const span = document.createElement("span");
      span.textContent = parts[index];
      metaLine.appendChild(span);
    }
    main.append(title);
    const snippet = snippets.get(meta.id);
    if (snippet) {
      const text = document.createElement("div");
      text.className = "shelf-snippet";
      text.textContent = snippet;
      main.appendChild(text);
    }
    main.appendChild(metaLine);

    const progress = document.createElement("div");
    progress.className = "shelf-progress";
    progress.style.setProperty("--value", String(Math.round((meta.progress || 0) * 100)));
    const ring = document.createElement("span");
    ring.className = "progress-ring";
    const percent = document.createElement("span");
    percent.textContent = `${Math.round((meta.progress || 0) * 100)}%`;
    progress.append(ring, percent);

    const actions = document.createElement("div");
    actions.className = "shelf-actions";
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = `icon-btn${meta.pinned ? " pinned" : ""}`;
    pin.title = meta.pinned ? "Unpin" : "Pin";
    pin.dataset.action = "pin";
    pin.innerHTML = '<svg class="icon"><use href="#i-pin"></use></svg>';
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-btn";
    remove.title = "Remove from library";
    remove.dataset.action = "remove";
    remove.innerHTML = '<svg class="icon"><use href="#i-trash"></use></svg>';
    actions.append(pin, remove);

    card.append(badge, main, progress, actions);
    card.addEventListener("click", (event) => {
      const action = event.target.closest("[data-action]");
      if (action) {
        event.stopPropagation();
        if (action.dataset.action === "pin") togglePin(meta);
        else removeEntry(meta);
        return;
      }
      openEntry(meta);
    });
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openEntry(meta);
      }
    });
    el.libraryList.appendChild(card);
  }
}

async function togglePin(meta) {
  meta.pinned = !meta.pinned;
  await store.saveLibrary(state.library);
  if (meta.pinned) toast("Pinned. Its offline copy will not be evicted.");
  else toast("Unpinned.");
  renderLibrary();
  enforceCacheLimit();
}

async function removeEntry(meta) {
  if (!window.confirm(`Remove "${meta.name}" from the library? Notes and highlights stay saved.`)) return;
  state.library = state.library.filter((item) => item.id !== meta.id);
  await store.saveLibrary(state.library);
    try {
      state.engine.destroy();
    } catch {
      void 0;
    }
  if (state.current && state.current.id === meta.id) closeCurrentDocument();
  renderRecent();
  renderLibrary();
  toast("Removed from library.");
}

function closeCurrentDocument() {
  state.tts?.stop();
  state.stats?.stop();
  stopAutoScroll();
  if (state.engine) {
    try {
      state.engine.destroy();
    } catch {
      void 0;
    }
  }
  state.engine = null;
  state.current = null;
  state.toc = [];
  el.readerState.hidden = true;
  el.emptyState.hidden = false;
  el.bottomLabel.textContent = "Nothing open";
  el.bottomProgress.style.width = "0%";
  el.progressBar.style.width = "0%";
  renderHighlights();
  if (state.noteTab === "doc") {
    state.noteTab = "scratch";
    loadNoteEditor();
  }
  store.saveSettings({ lastDocId: "" }).catch(() => {});
}

async function getFolderHandle(id) {
  const cache = state.folderCache.get(id);
  if (cache && cache.handle) return cache.handle;
  const record = await db.getHandle(id);
  if (record && record.handle) {
    const next = { ...(cache || {}), handle: record.handle };
    state.folderCache.set(id, next);
    return record.handle;
  }
  return null;
}

async function ensurePermission(handle, interactive) {
  if (!handle) return false;
  try {
    if (typeof handle.queryPermission === "function") {
      const status = await handle.queryPermission({ mode: "read" });
      if (status === "granted") return true;
    }
    if (!interactive || typeof handle.requestPermission !== "function") return false;
    const result = await handle.requestPermission({ mode: "read" });
    return result === "granted";
  } catch {
    return false;
  }
}

async function addFolder() {
  if (typeof window.showDirectoryPicker !== "function") {
    toast("This browser does not expose the folder picker. Drag a folder onto the panel instead.", true);
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ id: "readyourbooks-folders", mode: "read" });
    await addFolderFromHandle(handle);
  } catch (error) {
    if (error && error.name !== "AbortError") {
      toast("Could not add that folder.", true);
    }
  }
}

async function addFolderFromHandle(handle) {
  if (!handle || handle.kind !== "directory") return;
  const allowed = await ensurePermission(handle, true);
  if (!allowed) {
    toast("Folder access was not granted.", true);
    return;
  }
  const id = `folder-${uid("f")}`;
  const meta = {
    id,
    name: handle.name || "Folder",
    addedAt: Date.now(),
    lastScan: 0
  };
  state.folders.push(meta);
  await db.putHandle({ id, name: meta.name, handle });
  await store.saveFolders(state.folders);
  state.folderCache.set(id, { handle, entries: [], scannedAt: 0 });
  switchView("folders");
  renderFolders();
  await browseFolder(meta);
  toast(`Added ${meta.name}`);
}

async function scanFolder(meta) {
  const handle = await getFolderHandle(meta.id);
  if (!handle) throw new Error("The folder handle is missing. Add the folder again.");
  const allowed = await ensurePermission(handle, true);
  if (!allowed) {
    const cache = state.folderCache.get(meta.id) || {};
    state.folderCache.set(meta.id, { ...cache, handle, needsPermission: true });
    throw new Error("Folder access needs to be reconnected.");
  }

  const entries = [];
  const walk = async (dir, path, depth) => {
    if (depth > 6 || entries.length >= 4000) return;
    for await (const [name, child] of dir.entries()) {
      if (name.startsWith(".") || name === "node_modules") continue;
      if (child.kind === "directory") {
        await walk(child, [...path, name], depth + 1);
      } else if (isSupportedName(name)) {
        entries.push({
          name,
          path,
          ext: extOf(name),
          handle: child
        });
      }
    }
  };
  await walk(handle, [], 0);
  entries.sort((a, b) => {
    const pathA = [...a.path, a.name].join("/").toLowerCase();
    const pathB = [...b.path, b.name].join("/").toLowerCase();
    return pathA.localeCompare(pathB);
  });
  state.folderCache.set(meta.id, {
    handle,
    entries,
    scannedAt: Date.now(),
    needsPermission: false
  });
  meta.lastScan = Date.now();
  await store.saveFolders(state.folders);
  return entries;
}

async function browseFolder(meta) {
  state.openFolderId = meta.id;
  state.folderQuery = "";
  state.folderEntries = [];
  state.folderError = "";
  el.folderSearch.value = "";
  renderFolders();
  state.folderLoading = true;
  renderFolders();
  try {
    const entries = await scanFolder(meta);
    if (state.openFolderId !== meta.id) return;
    state.folderEntries = entries;
  } catch (error) {
    if (state.openFolderId !== meta.id) return;
    state.folderError = error.message || "Could not read this folder.";
  } finally {
    state.folderLoading = false;
    if (state.openFolderId === meta.id) renderFolders();
  }
}

function renderFolders() {
  const openMeta = state.folders.find((item) => item.id === state.openFolderId);
  if (!openMeta) state.openFolderId = null;
  const browsing = Boolean(openMeta);
  el.folderBrowse.hidden = !browsing;
  el.folderList.hidden = browsing;
  el.foldersEmpty.hidden = browsing || state.folders.length > 0;
  el.addFolderBtn.style.display = browsing ? "none" : "";

  if (browsing) {
    el.folderBrowseName.textContent = openMeta.name;
    if (state.folderLoading) {
      el.folderFiles.innerHTML = '<div class="doc-loading"><span class="spinner" aria-hidden="true"></span><span>Scanning folder…</span></div>';
      el.folderEmpty.hidden = true;
      return;
    }
    if (state.folderError) {
      el.folderFiles.replaceChildren();
      el.folderEmpty.hidden = false;
      el.folderEmpty.innerHTML = `<h2>Could not open folder</h2><p>${escapeHtml(state.folderError)}</p>`;
      return;
    }
    renderFolderFiles(openMeta);
    return;
  }

  el.folderList.replaceChildren();
  for (const meta of state.folders) {
    const cache = state.folderCache.get(meta.id) || {};
    const card = document.createElement("div");
    card.className = "folder-card";
    const icon = document.createElement("span");
    icon.className = "folder-icon";
    icon.innerHTML = '<svg class="icon"><use href="#i-folder"></use></svg>';
    const main = document.createElement("div");
    main.className = "folder-main";
    const name = document.createElement("strong");
    name.textContent = meta.name;
    const metaLine = document.createElement("span");
    const count = Array.isArray(cache.entries) ? `${cache.entries.length} files` : "Not scanned yet";
    metaLine.textContent = cache.needsPermission ? "Access needs reconnecting" : count;
    main.append(name, metaLine);
    const actions = document.createElement("div");
    actions.className = "folder-actions";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "btn btn-ghost";
    open.textContent = cache.needsPermission ? "Reconnect" : "Browse";
    open.addEventListener("click", async () => {
      if (cache.needsPermission) {
        const handle = await getFolderHandle(meta.id);
        if (!handle || !(await ensurePermission(handle, true))) {
          toast("Folder access was not granted.", true);
          return;
        }
      }
      browseFolder(meta);
    });
    const forget = document.createElement("button");
    forget.type = "button";
    forget.className = "icon-btn";
    forget.title = "Forget folder";
    forget.innerHTML = '<svg class="icon"><use href="#i-trash"></use></svg>';
    forget.addEventListener("click", () => forgetFolder(meta));
    actions.append(open, forget);
    card.append(icon, main, actions);
    el.folderList.appendChild(card);
  }
}

function renderFolderFiles(meta) {
  const query = state.folderQuery.trim().toLowerCase();
  const entries = state.folderEntries.filter((entry) => {
    if (!query) return true;
    return `${entry.path.join("/")}/${entry.name}`.toLowerCase().includes(query);
  });
  el.folderFiles.replaceChildren();
  if (!entries.length) {
    el.folderEmpty.hidden = false;
    el.folderEmpty.innerHTML =
      '<h2>No readable files here</h2><p>Supported: PDF, DOCX, PPTX, MD, TXT, HTML, CSV, JSON and images.</p>';
    return;
  }
  el.folderEmpty.hidden = true;
  for (const entry of entries) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "file-row";
    const badge = document.createElement("span");
    badge.className = "file-ext";
    badge.textContent = entry.ext;
    const name = document.createElement("span");
    name.className = "file-name";
    name.textContent = entry.name;
    const path = document.createElement("span");
    path.className = "file-path";
    path.textContent = entry.path.length ? entry.path.join("/") : "";
    row.append(badge, name, path);
    row.addEventListener("click", async () => {
      try {
        const file = await entry.handle.getFile();
        await openFile(file, {
          type: "folder",
          folderId: meta.id,
          path: entry.path
        });
      } catch (error) {
        console.error(error);
        toast("Could not open that file. Reconnect the folder and try again.", true);
      }
    });
    el.folderFiles.appendChild(row);
  }
}

async function forgetFolder(meta) {
  if (!window.confirm(`Forget "${meta.name}"? Cached copies of its files stay in the library.`)) return;
  state.folders = state.folders.filter((item) => item.id !== meta.id);
  await store.saveFolders(state.folders);
  try {
    await db.deleteFile(meta.id);
  } catch {
    void 0;
  }
  state.folderCache.delete(meta.id);
  if (state.openFolderId === meta.id) state.openFolderId = null;
  renderFolders();
  toast("Folder forgotten.");
}

function renderStats() {
  if (!state.stats) return;
  const today = state.stats.today();
  const goal = Number(state.settings.statsGoal) || 0;
  const minutes = Math.round((today.seconds || 0) / 60);
  const streak = state.stats.streak();
  el.goalInput.value = String(goal);

  const cards = [
    { label: "Today", value: `${minutes}`, unit: "min", note: goal ? `goal ${goal} min` : "no goal set" },
    { label: "Pages today", value: `${today.pages || 0}`, unit: "pages", note: "unique pages visited" },
    { label: "Documents", value: `${today.docs || 0}`, unit: "opened", note: "today" },
    { label: "Streak", value: `${streak}`, unit: "days", note: "consecutive reading" }
  ];
  el.statCards.innerHTML = cards
    .map(
      (card) =>
        `<div class="stat-card"><span>${escapeHtml(card.label)}</span><strong>${escapeHtml(card.value)}</strong><small>${escapeHtml(card.unit)} · ${escapeHtml(card.note)}</small></div>`
    )
    .join("");

  const days = state.stats.recentDays(14);
  const total = days.reduce((sum, day) => sum + day.seconds, 0);
  el.chartTotal.textContent = `${formatDuration(total)} in 14 days`;
  const max = Math.max(60, ...days.map((day) => day.seconds));
  el.statsChart.replaceChildren();
  days.forEach((day, index) => {
    const column = document.createElement("div");
    column.className = `bar-col${index === days.length - 1 ? " today" : ""}`;
    column.title = `${day.key} · ${formatDuration(day.seconds)}`;
    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    const height = Math.max(2, Math.round((day.seconds / max) * 100));
    fill.style.height = `${height}%`;
    track.appendChild(fill);
    const label = document.createElement("span");
    label.className = "bar-label";
    label.textContent = String(day.date.getDate());
    column.append(track, label);
    el.statsChart.appendChild(column);
  });
}

function showSelectionBar(rect) {
  if (!rect || (!rect.width && !rect.height)) {
    hideSelectionBar();
    return;
  }
  el.selectionBar.hidden = false;
  const width = el.selectionBar.offsetWidth || 190;
  const half = width / 2;
  const left = clamp(rect.left + rect.width / 2, half + 6, window.innerWidth - half - 6);
  const below = rect.top < 62;
  const top = below ? Math.min(window.innerHeight - 45, rect.bottom + 8) : Math.max(10, rect.top - 8);
  el.selectionBar.classList.toggle("below", below);
  el.selectionBar.style.left = `${left}px`;
  el.selectionBar.style.top = `${top}px`;
}

function hideSelectionBar() {
  el.selectionBar.hidden = true;
  el.selectionBar.classList.remove("below");
}

async function createHighlight(color, withNote = false) {
  if (!state.current || !state.engine) return;
  const captured = state.pendingSelection;
  if (!captured) {
    toast("Select some text first.");
    return;
  }
  const highlight = {
    id: uid("hl"),
    color: HIGHLIGHT_COLORS[color] ? color : "yellow",
    quote: captured.quote || "",
    page: captured.page,
    note: "",
    createdAt: Date.now()
  };
  if (captured.rects) highlight.rects = captured.rects;
  else {
    highlight.start = captured.start;
    highlight.end = captured.end;
  }
  const list = [...(state.highlights[state.current.id] || []), highlight];
  state.highlights[state.current.id] = list;
  state.current.highlights = list;
  await store.saveHighlights(state.highlights);
  state.engine.setHighlights(list);
  renderHighlights();
  hideSelectionBar();
  state.pendingSelection = null;
  const selection = window.getSelection();
  if (selection) selection.removeAllRanges();
  if (withNote) {
    openNoteDrawer("doc");
    setTimeout(() => {
      const input = el.highlightList.querySelector(`.hl-note[data-id="${highlight.id}"]`);
      if (input) {
        input.focus();
        input.scrollIntoView({ block: "nearest" });
      }
    }, 160);
  } else {
    toast("Highlight saved.");
  }
}

function highlightLabel(highlight) {
  const kind = state.engine ? state.engine.kind : "";
  if (highlight.page == null || highlight.page === "doc") return "Document";
  if (kind === "pdf") return `Page ${highlight.page}`;
  if (kind === "pptx") return `Slide ${highlight.page}`;
  return state.engine && state.engine.pageCount > 1 ? `Section ${highlight.page}` : "Document";
}

function renderHighlights() {
  const list = state.current ? state.highlights[state.current.id] || [] : [];
  el.highlightCount.textContent = String(list.length);
  el.highlightList.replaceChildren();
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "highlight-empty";
    empty.textContent = "Select text in the document, then pick a colour.";
    el.highlightList.appendChild(empty);
    return;
  }
  for (const highlight of list) {
    const item = document.createElement("div");
    item.className = "highlight-item";
    const dot = document.createElement("span");
    dot.className = "hl-dot";
    dot.style.background = colorCss(highlight.color);
    const main = document.createElement("div");
    main.className = "hl-main";
    const quote = document.createElement("div");
    quote.className = "hl-quote";
    quote.textContent = highlight.quote || "(highlight)";
    const meta = document.createElement("div");
    meta.className = "hl-meta";
    meta.textContent = highlightLabel(highlight);
    const note = document.createElement("input");
    note.className = "hl-note";
    note.dataset.id = highlight.id;
    note.placeholder = "Add a note";
    note.value = highlight.note || "";
    main.append(quote, meta, note);
    const actions = document.createElement("div");
    actions.className = "hl-actions";
    const jump = document.createElement("button");
    jump.type = "button";
    jump.className = "icon-btn";
    jump.title = "Jump to highlight";
    jump.dataset.hlJump = highlight.id;
    jump.innerHTML = '<svg class="icon"><use href="#i-right"></use></svg>';
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-btn";
    remove.title = "Delete highlight";
    remove.dataset.hlDelete = highlight.id;
    remove.innerHTML = '<svg class="icon"><use href="#i-trash"></use></svg>';
    actions.append(jump, remove);
    item.append(dot, main, actions);
    el.highlightList.appendChild(item);
  }
}

async function updateHighlightNote(id, value) {
  if (!state.current) return;
  const list = state.highlights[state.current.id] || [];
  const highlight = list.find((item) => item.id === id);
  if (!highlight) return;
  highlight.note = value;
  await store.saveHighlights(state.highlights);
}

async function deleteHighlight(id) {
  if (!state.current) return;
  const list = (state.highlights[state.current.id] || []).filter((item) => item.id !== id);
  state.highlights[state.current.id] = list;
  state.current.highlights = list;
  await store.saveHighlights(state.highlights);
  state.engine?.setHighlights(list);
  renderHighlights();
  toast("Highlight removed.");
}

function loadNoteEditor() {
  const text =
    state.noteTab === "scratch"
      ? state.notes.scratchpad.text || ""
      : state.current
        ? (state.notes.docs[state.current.id] && state.notes.docs[state.current.id].text) || ""
        : "";
  el.noteText.value = text;
  for (const tab of el.noteTabs) {
    const active = tab.dataset.noteTab === state.noteTab;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  el.noteText.placeholder =
    state.noteTab === "scratch"
      ? "A scratchpad for anything you want to remember…"
      : "Write a note about this document…";
  el.noteState.textContent = "Saved";
  el.noteState.classList.add("saved");
  if (state.notePreview) updateNotePreview();
}

function updateNotePreview() {
  el.notePreview.innerHTML =
    renderMarkdown(el.noteText.value) || '<p class="doc-empty">Nothing to preview yet.</p>';
}

function setNotePreview(on) {
  state.notePreview = on;
  el.notePreviewBtn.classList.toggle("active", on);
  el.notePreview.hidden = !on;
  el.noteText.hidden = on;
  if (on) updateNotePreview();
}

function openNoteDrawer(tab) {
  if (tab === "doc" && !state.current) {
    toast("Open a document first, or use the scratchpad.");
    tab = "scratch";
  }
  if (tab) state.noteTab = tab;
  if (state.noteTab === "doc" && !state.current) state.noteTab = "scratch";
  const height = clamp(Number(state.settings.noteHeight) || 46, 25, 92);
  el.noteDrawer.style.height = `${height}vh`;
  el.noteDrawer.dataset.open = "true";
  el.noteDrawer.setAttribute("aria-hidden", "false");
  loadNoteEditor();
  renderHighlights();
  setTimeout(() => el.noteText.focus(), 220);
}

async function closeNoteDrawer() {
  await saveNoteNow();
  el.noteDrawer.dataset.open = "false";
  el.noteDrawer.setAttribute("aria-hidden", "true");
}

function scheduleNoteSave() {
  if (state.noteTab === "doc" && !state.current) return;
  state.noteDirty = true;
  el.noteState.textContent = "Saving…";
  el.noteState.classList.remove("saved");
  clearTimeout(state.noteTimer);
  state.noteTimer = setTimeout(saveNoteNow, 450);
}

async function saveNoteNow() {
  clearTimeout(state.noteTimer);
  if (!state.noteDirty) return;
  if (state.noteTab === "doc" && !state.current) return;
  const text = el.noteText.value;
  const updatedAt = Date.now();
  if (state.noteTab === "scratch") {
    state.notes.scratchpad = { text, updatedAt };
  } else {
    state.notes.docs[state.current.id] = { text, updatedAt };
  }
  try {
    await store.saveNotes(state.notes);
    state.noteDirty = false;
    el.noteState.textContent = "Saved";
    el.noteState.classList.add("saved");
  } catch {
    el.noteState.textContent = "Not saved";
    el.noteState.classList.remove("saved");
  }
}

async function flushNoteSave() {
  if (state.noteDirty) await saveNoteNow();
}

async function switchNoteTab(tab) {
  if (tab === "doc" && !state.current) {
    toast("Open a document to keep notes beside it.");
    return;
  }
  await flushNoteSave();
  state.noteTab = tab;
  setNotePreview(false);
  loadNoteEditor();
  renderHighlights();
}

function replaceSelection(before, after, fallback = "") {
  const textarea = el.noteText;
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const selected = textarea.value.slice(start, end) || fallback;
  textarea.setRangeText(`${before}${selected}${after}`, start, end, "end");
  textarea.focus();
  scheduleNoteSave();
  if (state.notePreview) updateNotePreview();
}

function prefixSelectedLines(prefix) {
  const textarea = el.noteText;
  const value = textarea.value;
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = value.indexOf("\n", end);
  const stop = lineEnd === -1 ? value.length : lineEnd;
  const block = value.slice(lineStart, stop);
  const next = block
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
  textarea.setRangeText(next, lineStart, stop, "end");
  textarea.focus();
  scheduleNoteSave();
  if (state.notePreview) updateNotePreview();
}

function insertAtCursor(text) {
  const textarea = el.noteText;
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  textarea.setRangeText(text, start, end, "end");
  textarea.focus();
  scheduleNoteSave();
  if (state.notePreview) updateNotePreview();
}

async function exportNote() {
  const meta = state.current ? state.current.meta : null;
  const body =
    state.noteTab === "scratch"
      ? state.notes.scratchpad.text
      : meta
        ? (state.notes.docs[meta.id] && state.notes.docs[meta.id].text) || ""
        : "";
  const title = state.noteTab === "scratch" ? "Scratchpad" : meta ? meta.name : "Notes";
  const header = `# Notes — ${title}\n\n_Exported ${new Date().toLocaleString()}_\n\n`;
  downloadText(`${safeFilename(baseName(title))}-notes.md`, `${header}${body}\n`);
  toast("Note exported.");
}

async function applyPendingClip(clip) {
  if (!clip || !clip.text) return;
  await flushNoteSave();
  const quote = String(clip.text)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const source = clip.pageUrl
    ? `\n\n— ${clip.pageUrl} · ${new Date(clip.at || Date.now()).toLocaleString()}`
    : `\n\n— Selection · ${new Date(clip.at || Date.now()).toLocaleString()}`;
  const current = state.notes.scratchpad.text || "";
  state.notes.scratchpad.text = `${current}${current ? "\n\n" : ""}${quote}${source}`;
  await store.saveNotes(state.notes);
  await store.clearPendingClip();
  openNoteDrawer("scratch");
  toast("Selection saved to the scratchpad.");
}

function toggleAutoScroll() {
  state.autoScroll = !state.autoScroll;
  el.autoBtn.classList.toggle("active", state.autoScroll);
  el.viewer.classList.toggle("auto-scrolling", state.autoScroll);
  if (state.autoScroll) {
    state.autoPaused = false;
    state.autoLast = performance.now();
    state.autoRaf = requestAnimationFrame(autoStep);
    toast("Auto-scroll on. Scroll to pause.");
  } else {
    cancelAnimationFrame(state.autoRaf);
    state.autoRaf = 0;
  }
}

function stopAutoScroll() {
  state.autoScroll = false;
  state.autoPaused = false;
  el.autoBtn.classList.remove("active");
  el.viewer.classList.remove("auto-scrolling");
  cancelAnimationFrame(state.autoRaf);
  state.autoRaf = 0;
}

function autoStep(time) {
  if (!state.autoScroll) return;
  const delta = Math.min(64, time - state.autoLast);
  state.autoLast = time;
  if (!state.autoPaused && state.view === "reader") {
    const speed = Number(state.settings.autoScrollSpeed) || 42;
    el.viewer.scrollTop += (speed * delta) / 1000;
  }
  state.autoRaf = requestAnimationFrame(autoStep);
}

let autoPauseTimer = 0;
function markAutoPause() {
  if (!state.autoScroll) return;
  state.autoPaused = true;
  clearTimeout(autoPauseTimer);
  autoPauseTimer = setTimeout(() => {
    state.autoPaused = false;
  }, 2600);
}

function toggleFocusMode() {
  state.focusMode = !state.focusMode;
  document.body.classList.toggle("focus-mode", state.focusMode);
  el.focusBtn.classList.toggle("active", state.focusMode);
  if (state.focusMode) closePopovers();
}

function closePopovers(except) {
  for (const popover of $$(".popover")) {
    if (popover === except) continue;
    if (!popover.hidden) {
      if (popover === el.findPop) state.engine?.clearSearch();
      popover.hidden = true;
    }
  }
}

function openPopover(popover) {
  closePopovers(popover);
  popover.hidden = false;
}

function renderToc() {
  el.tocList.replaceChildren();
  const toc = state.engine ? state.engine.toc || [] : state.toc;
  if (!toc.length) {
    const empty = document.createElement("div");
    empty.className = "find-empty";
    empty.textContent = "No outline found for this document.";
    el.tocList.appendChild(empty);
    return;
  }
  for (const item of toc) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `toc-item lvl-${clamp(item.level || 1, 1, 3)}`;
    const label = document.createElement("span");
    label.textContent = item.label;
    const page = document.createElement("span");
    page.className = "pg";
    page.textContent = String(item.page);
    button.append(label, page);
    button.addEventListener("click", () => {
      state.engine?.goToPage(item.page);
      closePopovers();
    });
    el.tocList.appendChild(button);
  }
}

async function runFind() {
  const query = el.findInput.value.trim();
  const engine = state.engine;
  if (!engine) return;
  const token = ++state.findToken;
  if (!query) {
    engine.clearSearch();
    el.findResults.replaceChildren();
    return;
  }
  el.findResults.innerHTML = '<div class="find-empty">Searching…</div>';
  const results = await engine.search(query);
  if (token !== state.findToken || state.engine !== engine) return;
  state.findResults = results;
  el.findResults.replaceChildren();
  if (!results.length) {
    const empty = document.createElement("div");
    empty.className = "find-empty";
    empty.textContent = "No matches in this document.";
    el.findResults.appendChild(empty);
    return;
  }
  for (const result of results) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "find-result";
    const label = document.createElement("strong");
    label.textContent = result.label;
    const snippet = document.createElement("span");
    snippet.textContent = result.snippet;
    button.append(label, snippet);
    button.addEventListener("click", () => engine.goToSearch(result));
    el.findResults.appendChild(button);
  }
}

const runFindSoon = debounce(runFind, 280);

function populateVoices() {
  if (!state.tts) return;
  const voices = state.tts.voices();
  el.ttsVoice.replaceChildren();
  if (!voices.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "System default";
    el.ttsVoice.appendChild(option);
    return;
  }
  for (const voice of voices) {
    const option = document.createElement("option");
    option.value = voice.name;
    option.textContent = `${voice.name} (${voice.lang})`;
    el.ttsVoice.appendChild(option);
  }
  const saved = state.settings.ttsVoice;
  if (saved && voices.some((voice) => voice.name === saved)) {
    el.ttsVoice.value = saved;
  } else {
    const preferred =
      voices.find((voice) => voice.default) ||
      voices.find((voice) => /^en/i.test(voice.lang)) ||
      voices[0];
    if (preferred) el.ttsVoice.value = preferred.name;
  }
}

function updateTTS(snapshot) {
  const status = snapshot && snapshot.state ? snapshot.state : "idle";
  if (status === "playing") {
    el.ttsPlayLabel.textContent = "Pause";
    el.ttsPause.disabled = false;
    el.ttsStatus.textContent = `Reading ${snapshot.index + 1} of ${snapshot.total}.`;
  } else if (status === "paused") {
    el.ttsPlayLabel.textContent = "Resume";
    el.ttsPause.disabled = false;
    el.ttsStatus.textContent = "Paused.";
  } else {
    el.ttsPlayLabel.textContent = "Read page";
    el.ttsPause.disabled = true;
    el.ttsStatus.textContent = "Ready. Uses the voices already installed in your browser.";
  }
}

async function toggleTTS() {
  if (!state.tts) return;
  if (state.tts.state === "playing") {
    state.tts.pause();
    return;
  }
  if (state.tts.state === "paused") {
    state.tts.resume();
    return;
  }
  const engine = state.engine;
  if (!engine) {
    toast("Open a document first.");
    return;
  }
  let text = "";
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && el.viewer.contains(selection.anchorNode)) {
    text = selection.toString();
  }
  if (!text) text = await Promise.resolve(engine.getReadableText());
  text = String(text || "").trim();
  if (!text) {
    toast("There is no readable text on this page.");
    return;
  }
  state.settings.ttsVoice = el.ttsVoice.value;
  state.settings.ttsRate = Number(el.ttsRate.value) || 1;
  store.saveSettings({ ttsVoice: state.settings.ttsVoice, ttsRate: state.settings.ttsRate }).catch(() => {});
  state.tts.speak(text, { voiceName: el.ttsVoice.value, rate: Number(el.ttsRate.value) || 1 });
}

async function openSettings() {
  el.settingsModal.hidden = false;
  syncSettingsControls();
  try {
    const stats = await db.fileStats();
    el.storageUsed.textContent = `${stats.count} cached files · ${formatBytes(stats.total)}`;
  } catch {
    el.storageUsed.textContent = "Cache unavailable";
  }
}

async function clearCache() {
  if (!window.confirm("Delete all cached document copies? Your library entries stay, but files will need to be reopened.")) return;
  await db.clearFiles();
  for (const meta of state.library) meta.offline = false;
  await store.saveLibrary(state.library);
  try {
    const stats = await db.fileStats();
    el.storageUsed.textContent = `${stats.count} cached files · ${formatBytes(stats.total)}`;
  } catch {
    el.storageUsed.textContent = "0 cached files";
  }
  renderLibrary();
  toast("Cached files cleared.");
}

async function eraseEverything() {
  if (!window.confirm("Erase the library, notes, highlights, folders and reading stats? This cannot be undone.")) return;
  await flushNoteSave();
  await state.stats?.flush();
  await db.clearAll();
  await store.clearUserData();
  location.reload();
}

function bindEvents() {
  for (const tab of el.tabs) {
    tab.addEventListener("click", () => switchView(tab.dataset.view));
  }

  el.browseBtn.addEventListener("click", () => el.fileInput.click());
  el.libraryBrowse.addEventListener("click", () => el.fileInput.click());
  el.emptyFolderBtn.addEventListener("click", addFolder);
  el.addFolderBtn.addEventListener("click", addFolder);
  el.themeBtn.addEventListener("click", () => {
    const order = ["paper", "sepia", "dark"];
    const next = order[(order.indexOf(state.settings.theme) + 1) % order.length];
    state.settings.theme = next;
    applySettings();
    store.saveSettings({ theme: next }).catch(() => {});
  });
  el.settingsBtn.addEventListener("click", openSettings);
  el.closeSettings.addEventListener("click", () => {
    el.settingsModal.hidden = true;
  });
  el.settingsModal.addEventListener("click", (event) => {
    if (event.target === el.settingsModal) el.settingsModal.hidden = true;
  });

  el.fileInput.addEventListener("change", async () => {
    const file = el.fileInput.files && el.fileInput.files[0];
    el.fileInput.value = "";
    if (file) await openFile(file, { type: "file" });
  });
  el.refileInput.addEventListener("change", async () => {
    const file = el.refileInput.files && el.refileInput.files[0];
    el.refileInput.value = "";
    if (file) await openFile(file, state.pendingEntry ? state.pendingEntry.source : { type: "file" });
  });

  el.backBtn.addEventListener("click", () => switchView("library"));
  el.readerNoteBtn.addEventListener("click", () => openNoteDrawer("doc"));
  el.noteBtn.addEventListener("click", () => {
    if (el.noteDrawer.dataset.open === "true") closeNoteDrawer();
    else openNoteDrawer(state.noteTab);
  });
  el.closeNoteDrawer.addEventListener("click", closeNoteDrawer);

  el.prevPage.addEventListener("click", () => state.engine?.prevPage());
  el.nextPage.addEventListener("click", () => state.engine?.nextPage());
  el.pageInput.addEventListener("change", () => {
    if (!state.engine) return;
    const page = clamp(Number(el.pageInput.value) || 1, 1, state.engine.pageCount);
    el.pageInput.value = String(page);
    state.engine.goToPage(page);
  });
  el.pageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      el.pageInput.blur();
    }
  });
  el.zoomOut.addEventListener("click", () => {
    if (state.engine?.kind !== "pdf") return;
    state.engine.setZoom((state.engine.zoom || 1) - 0.15);
    syncZoom();
  });
  el.zoomIn.addEventListener("click", () => {
    if (state.engine?.kind !== "pdf") return;
    state.engine.setZoom((state.engine.zoom || 1) + 0.15);
    syncZoom();
  });
  el.zoomLabel.addEventListener("click", () => {
    if (state.engine?.kind !== "pdf") return;
    state.engine.fitWidth();
    syncZoom();
  });

  el.tocBtn.addEventListener("click", () => {
    if (!state.engine) return;
    if (!el.tocPop.hidden) {
      el.tocPop.hidden = true;
      return;
    }
    openPopover(el.tocPop);
    renderToc();
  });
  el.findBtn.addEventListener("click", () => {
    if (!state.engine) return;
    if (!el.findPop.hidden) {
      el.findPop.hidden = true;
      state.engine.clearSearch();
      return;
    }
    openPopover(el.findPop);
    el.findInput.focus();
    el.findInput.select();
  });
  el.findInput.addEventListener("input", runFindSoon);
  el.findInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      runFind().then(() => {
        const first = state.findResults[0];
        if (first) state.engine?.goToSearch(first);
      });
    }
  });
  el.ttsBtn.addEventListener("click", () => {
    if (!el.ttsPop.hidden) {
      el.ttsPop.hidden = true;
      return;
    }
    openPopover(el.ttsPop);
    populateVoices();
    state.tts && updateTTS(state.tts.snapshot());
  });
  el.ttsPlay.addEventListener("click", toggleTTS);
  el.ttsPause.addEventListener("click", () => {
    if (!state.tts) return;
    if (state.tts.state === "playing") state.tts.pause();
    else if (state.tts.state === "paused") state.tts.resume();
  });
  el.ttsStop.addEventListener("click", () => state.tts?.stop());
  el.ttsVoice.addEventListener("change", () => {
    state.settings.ttsVoice = el.ttsVoice.value;
    store.saveSettings({ ttsVoice: el.ttsVoice.value }).catch(() => {});
  });
  el.ttsRate.addEventListener("change", () => {
    state.settings.ttsRate = Number(el.ttsRate.value) || 1;
    store.saveSettings({ ttsRate: state.settings.ttsRate }).catch(() => {});
  });

  el.autoBtn.addEventListener("click", toggleAutoScroll);
  el.focusBtn.addEventListener("click", toggleFocusMode);
  el.viewer.addEventListener("scroll", () => {
    hideSelectionBar();
    markAutoPause();
  }, { passive: true });
  el.viewer.addEventListener("wheel", markAutoPause, { passive: true });
  el.viewer.addEventListener("pointerdown", markAutoPause, { passive: true });

  el.librarySearch.addEventListener("input", () => {
    state.libraryQuery = el.librarySearch.value;
    renderLibrary();
  });
  el.librarySort.addEventListener("change", () => {
    state.librarySort = el.librarySort.value;
    renderLibrary();
  });
  el.goalInput.addEventListener("change", () => {
    const value = clamp(Number(el.goalInput.value) || 0, 0, 600);
    state.settings.statsGoal = value;
    store.saveSettings({ statsGoal: value }).catch(() => {});
    renderStats();
  });

  el.folderBack.addEventListener("click", () => {
    state.openFolderId = null;
    state.folderEntries = [];
    state.folderError = "";
    renderFolders();
  });
  el.rescanFolder.addEventListener("click", async () => {
    const meta = state.folders.find((item) => item.id === state.openFolderId);
    if (!meta) return;
    state.folderCache.delete(meta.id);
    await browseFolder(meta);
  });
  el.folderSearch.addEventListener("input", () => {
    state.folderQuery = el.folderSearch.value;
    const meta = state.folders.find((item) => item.id === state.openFolderId);
    if (meta) renderFolderFiles(meta);
  });

  el.setTheme.addEventListener("change", () => {
    state.settings.theme = el.setTheme.value;
    applySettings();
    store.saveSettings({ theme: state.settings.theme }).catch(() => {});
  });
  el.setFont.addEventListener("input", () => {
    state.settings.fontSize = Number(el.setFont.value) || 18;
    applySettings();
    store.saveSettings({ fontSize: state.settings.fontSize }).catch(() => {});
  });
  el.setLine.addEventListener("input", () => {
    state.settings.lineHeight = Number(el.setLine.value) || 1.7;
    applySettings();
    store.saveSettings({ lineHeight: state.settings.lineHeight }).catch(() => {});
  });
  el.setSpeed.addEventListener("input", () => {
    state.settings.autoScrollSpeed = Number(el.setSpeed.value) || 42;
    syncSettingsControls();
    store.saveSettings({ autoScrollSpeed: state.settings.autoScrollSpeed }).catch(() => {});
  });
  el.setOffline.addEventListener("change", () => {
    state.settings.offlineCopies = el.setOffline.checked;
    store.saveSettings({ offlineCopies: state.settings.offlineCopies }).catch(() => {});
    if (state.settings.offlineCopies && state.current) cacheCurrentFile(state.current.file, state.current.meta);
  });
  el.setLimit.addEventListener("change", () => {
    state.settings.offlineLimitMb = clamp(Number(el.setLimit.value) || 250, 20, 4096);
    syncSettingsControls();
    store.saveSettings({ offlineLimitMb: state.settings.offlineLimitMb }).catch(() => {});
    enforceCacheLimit();
  });
  el.clearCacheBtn.addEventListener("click", clearCache);
  el.eraseAllBtn.addEventListener("click", eraseEverything);

  el.noteTabs.forEach((tab) => {
    tab.addEventListener("click", () => switchNoteTab(tab.dataset.noteTab));
  });
  el.noteText.addEventListener("input", () => {
    scheduleNoteSave();
    if (state.notePreview) updateNotePreview();
  });
  el.notePreviewBtn.addEventListener("click", () => setNotePreview(!state.notePreview));
  el.exportNoteBtn.addEventListener("click", exportNote);
  const noteTools = $(".note-tools");
  noteTools.addEventListener("mousedown", (event) => {
    if (event.target.closest(".fmt-btn")) event.preventDefault();
  });
  noteTools.addEventListener("click", (event) => {
    const button = event.target.closest("[data-md]");
    if (!button) return;
    const action = button.dataset.md;
    if (action === "bold") replaceSelection("**", "**", "bold text");
    else if (action === "italic") replaceSelection("_", "_", "italic text");
    else if (action === "code") replaceSelection("`", "`", "code");
    else if (action === "heading") prefixSelectedLines("## ");
    else if (action === "list") prefixSelectedLines("- ");
    else if (action === "quote") prefixSelectedLines("> ");
    else if (action === "stamp") {
      const now = new Date();
      insertAtCursor(`[${now.toLocaleDateString()} ${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}]\n`);
    } else if (action === "page") {
      insertAtCursor(
        state.engine && state.engine.kind !== "pptx"
          ? `Page ${state.location.page} — `
          : `Slide ${state.location.page} — `
      );
    }
  });

  el.highlightList.addEventListener("click", (event) => {
    const jump = event.target.closest("[data-hl-jump]");
    if (jump) {
      const highlight = (state.highlights[state.current?.id] || []).find(
        (item) => item.id === jump.dataset.hlJump
      );
      if (highlight) state.engine?.goToHighlight(highlight);
      return;
    }
    const remove = event.target.closest("[data-hl-delete]");
    if (remove) deleteHighlight(remove.dataset.hlDelete);
  });
  el.highlightList.addEventListener("change", (event) => {
    const input = event.target.closest(".hl-note");
    if (input) updateHighlightNote(input.dataset.id, input.value);
  });

  el.selectionBar.addEventListener("mousedown", (event) => event.preventDefault());
  el.selectionBar.addEventListener("click", (event) => {
    const swatch = event.target.closest("[data-color]");
    if (swatch) {
      createHighlight(swatch.dataset.color);
      return;
    }
    if (event.target.closest("#selectionNote")) createHighlight("yellow", true);
  });
  document.addEventListener("selectionchange", captureSelectionSoon);
  document.addEventListener("mouseup", captureSelectionSoon, true);

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-close-pop]")) {
      const popover = event.target.closest(".popover");
      if (popover) {
        if (popover === el.findPop) state.engine?.clearSearch();
        popover.hidden = true;
      }
      return;
    }
    if (
      !event.target.closest(".popover") &&
      !event.target.closest("#tocBtn") &&
      !event.target.closest("#findBtn") &&
      !event.target.closest("#ttsBtn")
    ) {
      closePopovers();
    }
    if (!event.target.closest(".selection-bar")) hideSelectionBar();
  });

  el.drawerGrip.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = el.noteDrawer.offsetHeight;
    const maxHeight = window.innerHeight * 0.92;
    const onMove = (moveEvent) => {
      const height = clamp(startHeight + (startY - moveEvent.clientY), 190, maxHeight);
      el.noteDrawer.style.height = `${height}px`;
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      const percent = clamp(Math.round((el.noteDrawer.offsetHeight / window.innerHeight) * 100), 25, 92);
      state.settings.noteHeight = percent;
      store.saveSettings({ noteHeight: percent }).catch(() => {});
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!el.settingsModal.hidden) {
        el.settingsModal.hidden = true;
        return;
      }
      if (!el.tocPop.hidden || !el.findPop.hidden || !el.ttsPop.hidden) {
        closePopovers();
        return;
      }
      if (el.noteDrawer.dataset.open === "true") {
        closeNoteDrawer();
        return;
      }
      if (state.focusMode) toggleFocusMode();
      hideSelectionBar();
      return;
    }

    const target = event.target;
    const typing =
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable);

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      if (state.view === "reader" && state.engine) {
        event.preventDefault();
        if (el.findPop.hidden) openPopover(el.findPop);
        el.findInput.focus();
        el.findInput.select();
      }
      return;
    }
    if (typing || !state.engine || state.view !== "reader") return;

    if (event.key === "n") {
      event.preventDefault();
      openNoteDrawer("doc");
    } else if (event.key === "j") {
      event.preventDefault();
      el.viewer.scrollTop += 90;
      markAutoPause();
    } else if (event.key === "k") {
      event.preventDefault();
      el.viewer.scrollTop -= 90;
      markAutoPause();
    } else if (event.key === "]") {
      event.preventDefault();
      state.engine.nextPage();
    } else if (event.key === "[") {
      event.preventDefault();
      state.engine.prevPage();
    } else if (event.key === "f") {
      event.preventDefault();
      toggleFocusMode();
    } else if (event.key === "s") {
      event.preventDefault();
      toggleAutoScroll();
    } else if (event.key === "+" || event.key === "=") {
      if (state.engine.kind === "pdf") {
        event.preventDefault();
        state.engine.setZoom((state.engine.zoom || 1) + 0.15);
        syncZoom();
      }
    } else if (event.key === "-") {
      if (state.engine.kind === "pdf") {
        event.preventDefault();
        state.engine.setZoom((state.engine.zoom || 1) - 0.15);
        syncZoom();
      }
    }
  });

  document.addEventListener("mousemove", (event) => {
    if (!state.focusMode) return;
    el.focusRuler.style.top = `${clamp(event.clientY - 17, 0, window.innerHeight - 34)}px`;
  });

  let dragTimer = 0;
  window.addEventListener("dragenter", (event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes("Files")) return;
    event.preventDefault();
    state.dragDepth += 1;
    el.dropOverlay.hidden = false;
    el.dropzone.classList.add("drag");
  });
  window.addEventListener("dragover", (event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", () => {
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (!state.dragDepth) {
      el.dropOverlay.hidden = true;
      el.dropzone.classList.remove("drag");
    }
  });
  window.addEventListener("dragend", () => {
    state.dragDepth = 0;
    el.dropOverlay.hidden = true;
    el.dropzone.classList.remove("drag");
  });
  window.addEventListener("drop", async (event) => {
    if (!event.dataTransfer) return;
    const hasFiles = Array.from(event.dataTransfer.types || []).includes("Files");
    if (!hasFiles) return;
    event.preventDefault();
    state.dragDepth = 0;
    el.dropOverlay.hidden = true;
    el.dropzone.classList.remove("drag");
    clearTimeout(dragTimer);

    const items = Array.from(event.dataTransfer.items || []).filter((item) => item.kind === "file");
    const collected = items.map((item) => {
      let handlePromise = null;
      try {
        if (typeof item.getAsFileSystemHandle === "function") {
          handlePromise = item.getAsFileSystemHandle();
        }
      } catch {
        handlePromise = null;
      }
      return {
        file: typeof item.getAsFile === "function" ? item.getAsFile() : null,
        handlePromise
      };
    });

    if (!collected.length) {
      const file = event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) await openFile(file, { type: "file" });
      return;
    }

    for (const entry of collected) {
      let handle = null;
      if (entry.handlePromise) {
        try {
          handle = await entry.handlePromise;
        } catch {
          handle = null;
        }
      }
      if (handle && handle.kind === "directory") {
        await addFolderFromHandle(handle);
        return;
      }
      let file = entry.file;
      if (!file && handle && handle.kind === "file") {
        try {
          file = await handle.getFile();
        } catch {
          file = null;
        }
      }
      if (file) {
        if (kindForFile(file)) {
          await openFile(file, { type: "file" });
        } else {
          toast("That file type is not supported yet.", true);
        }
        return;
      }
    }
    toast("No readable file was found in that drop.", true);
  });

  window.addEventListener("beforeunload", () => {
    flushNoteSave();
    state.stats?.flush();
    state.tts?.stop();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const change = changes["ryb.pendingClip"];
    if (change && change.newValue) applyPendingClip(change.newValue);
  });
}

async function boot() {
  state.settings = await store.getSettings();
  state.library = await store.getLibrary();
  state.notes = await store.getNotes();
  state.highlights = await store.getHighlights();
  state.folders = await store.getFolders();
  state.stats = new ReadingStats();
  await state.stats.load();
  state.tts = new ReaderTTS(updateTTS);
  applySettings();
  bindEvents();
  renderRecent();
  await renderLibrary();
  renderFolders();
  renderStats();
  updateTTS(state.tts.snapshot());

  if (state.settings.ttsVoice) el.ttsVoice.value = state.settings.ttsVoice;
  if (window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = () => {
      if (!el.ttsPop.hidden) populateVoices();
    };
  }
  setInterval(() => {
    if (state.view === "stats") renderStats();
  }, 15000);

  if (state.settings.lastDocId) {
    const meta = state.library.find((item) => item.id === state.settings.lastDocId);
    if (meta) {
      const cached = await db.getFile(meta.id).catch(() => null);
      if (cached) await openEntry(meta, { quiet: true });
    }
  }

  const clip = await store.getPendingClip().catch(() => null);
  if (clip) await applyPendingClip(clip);
}

boot().catch((error) => {
  console.error("ReadYourBooks failed to start:", error);
  toast("ReadYourBooks could not start. Reload the extension.", true);
});
