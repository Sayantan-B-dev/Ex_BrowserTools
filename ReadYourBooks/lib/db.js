const DB_NAME = "readyourbooks";
const DB_VERSION = 1;
const STORES = {
  handles: "handles",
  files: "files",
  texts: "texts"
};

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.handles)) {
        db.createObjectStore(STORES.handles, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORES.files)) {
        db.createObjectStore(STORES.files, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORES.texts)) {
        db.createObjectStore(STORES.texts, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Database is blocked by another window."));
  });
  return dbPromise;
}

async function withStore(storeName, mode, callback) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    try {
      result = callback(store);
    } catch (error) {
      reject(error);
      return;
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function putHandle(record) {
  await withStore(STORES.handles, "readwrite", (store) => store.put(record));
}

export async function getHandle(id) {
  const db = await openDb();
  const tx = db.transaction(STORES.handles, "readonly");
  return requestResult(tx.objectStore(STORES.handles).get(id));
}

export async function listHandles() {
  const db = await openDb();
  const tx = db.transaction(STORES.handles, "readonly");
  return requestResult(tx.objectStore(STORES.handles).getAll());
}

export async function deleteHandle(id) {
  await withStore(STORES.handles, "readwrite", (store) => store.delete(id));
}

export async function putFile(record) {
  await withStore(STORES.files, "readwrite", (store) => store.put(record));
}

export async function getFile(id) {
  const db = await openDb();
  const tx = db.transaction(STORES.files, "readonly");
  return requestResult(tx.objectStore(STORES.files).get(id));
}

export async function deleteFile(id) {
  await withStore(STORES.files, "readwrite", (store) => store.delete(id));
}

export async function listFiles() {
  const db = await openDb();
  const tx = db.transaction(STORES.files, "readonly");
  return requestResult(tx.objectStore(STORES.files).getAll());
}

export async function clearFiles() {
  await withStore(STORES.files, "readwrite", (store) => store.clear());
}

export async function fileStats() {
  const files = await listFiles();
  const total = files.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
  return { count: files.length, total };
}

export async function putText(record) {
  await withStore(STORES.texts, "readwrite", (store) => store.put(record));
}

export async function getText(id) {
  const db = await openDb();
  const tx = db.transaction(STORES.texts, "readonly");
  return requestResult(tx.objectStore(STORES.texts).get(id));
}

export async function listTexts() {
  const db = await openDb();
  const tx = db.transaction(STORES.texts, "readonly");
  return requestResult(tx.objectStore(STORES.texts).getAll());
}

export async function deleteText(id) {
  await withStore(STORES.texts, "readwrite", (store) => store.delete(id));
}

export async function clearTexts() {
  await withStore(STORES.texts, "readwrite", (store) => store.clear());
}

export async function clearAll() {
  await Promise.all([clearFiles(), clearTexts()]);
  const handles = await listHandles();
  await Promise.all(handles.map((item) => deleteHandle(item.id)));
}
