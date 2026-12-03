// @ts-check
// IndexedDB 儲存：每位訪客的資料只存在自己的瀏覽器。
// 資料架構預留 treeId / ownerId，第二階段可擴充成「分享聖誕樹網址」。

const DB_NAME = 'my-christmas-tree';
const DB_VERSION = 1;

/**
 * @typedef {{ hang: [number, number, number], length: number, yaw: number, tilt: number, scale: number, candidate: number }} Placement
 * @typedef {{
 *   id: string, treeId: string, ownerId: string, name: string, createdAt: number,
 *   mode: 'ai3d' | '2.5d' | 'mock', photo?: Blob, cutout?: Blob, contour?: number[], glb?: Blob,
 *   colors: string[], description?: string, placement: Placement, schema: number,
 *   mine?: boolean, photoUrl?: string, cutoutUrl?: string, glbUrl?: string
 * }} OrnamentRecord  photoUrl/cutoutUrl/glbUrl/mine 只用於共享聖誕樹（資料在伺服器）
 */

/** @type {Promise<IDBDatabase> | null} */
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('此瀏覽器不支援 IndexedDB'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('ornaments')) {
        const s = db.createObjectStore('ornaments', { keyPath: 'id' });
        s.createIndex('treeId', 'treeId');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('資料庫被其他分頁占用，請關閉其他分頁後重試'));
  });
  return dbPromise;
}

/**
 * @template T
 * @param {string} store @param {IDBTransactionMode} mode @param {(s: IDBObjectStore) => IDBRequest<T>} fn
 * @returns {Promise<T>}
 */
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r.result);
    t.onerror = () => reject(t.error || r.error);
    t.onabort = () => reject(t.error || new Error('儲存被中止（可能是空間不足）'));
  });
}

export const storage = {
  /** @param {string} treeId @returns {Promise<OrnamentRecord[]>} */
  async listOrnaments(treeId) {
    const all = /** @type {OrnamentRecord[]} */ (await tx('ornaments', 'readonly', (s) => s.index('treeId').getAll(treeId)));
    return all.sort((a, b) => a.createdAt - b.createdAt);
  },
  /** @param {OrnamentRecord} rec */
  saveOrnament: (rec) => tx('ornaments', 'readwrite', (s) => s.put(rec)),
  /** @param {string} id */
  deleteOrnament: (id) => tx('ornaments', 'readwrite', (s) => s.delete(id)),
  /** @param {string} treeId */
  async clearTree(treeId) {
    const all = await this.listOrnaments(treeId);
    for (const r of all) await this.deleteOrnament(r.id);
  },
  /** @param {string} key */
  getMeta: (key) => tx('meta', 'readonly', (s) => s.get(key)),
  /** @param {string} key @param {unknown} value */
  setMeta: (key, value) => tx('meta', 'readwrite', (s) => s.put(value, key)),
};

/** 匿名工作階段：不需登入，每台裝置自動產生。 */
export function getSessionId() {
  const KEY = 'mct.session';
  /** @type {string | null} */
  let id = null;
  try { id = localStorage.getItem(KEY); } catch { /* 隱私模式 */ }
  if (!id || !/^[a-zA-Z0-9-]{16,64}$/.test(id)) {
    id = crypto.randomUUID ? crypto.randomUUID() : `s-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    try { localStorage.setItem(KEY, id); } catch { /* ignore */ }
  }
  return /** @type {string} */ (id);
}

export function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : `o-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
