// 読み取った領収書を、この端末の中（IndexedDB）に保存する
const DB_NAME = "receipt-checker";
const STORE = "records";
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function run(mode, op) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = op(t.objectStore(STORE));
    let value;
    req.onsuccess = () => { value = req.result; };
    t.oncomplete = () => resolve(value);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const putRecord = (rec) => run("readwrite", (s) => s.put(rec));
export const getRecord = (id) => run("readonly", (s) => s.get(id));
export const deleteRecord = (id) => run("readwrite", (s) => s.delete(id));
export const clearAll = () => run("readwrite", (s) => s.clear());
export async function listRecords() {
  const all = await run("readonly", (s) => s.getAll());
  return (all || []).sort((a, b) => (a.id < b.id ? 1 : -1));
}

// 設定（APIキーなど）は localStorage に。使えない環境でも落ちないようにする
const mem = {};
export function getSetting(k, def = "") {
  try { const v = localStorage.getItem("rc." + k); return v === null ? def : v; } catch { return mem[k] ?? def; }
}
export function setSetting(k, v) {
  try { localStorage.setItem("rc." + k, v); } catch { mem[k] = v; }
}
