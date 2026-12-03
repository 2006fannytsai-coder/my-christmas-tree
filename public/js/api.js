// @ts-check
// 前端 API 客戶端：逾時、錯誤訊息、離線（純靜態部署）偵測。
import { getSessionId } from './storage.js';

export class ApiError extends Error {
  /** @param {string} code @param {string} message @param {number} [status] */
  constructor(code, message, status = 0) { super(message); this.code = code; this.status = status; }
}

/**
 * @param {string} path @param {RequestInit & { timeoutMs?: number }} [opts]
 */
async function request(path, opts = {}) {
  const { timeoutMs = 30000, ...rest } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const outer = rest.signal;
  if (outer) outer.addEventListener('abort', () => ctrl.abort(), { once: true });
  let res;
  try {
    res = await fetch(path, {
      ...rest,
      signal: ctrl.signal,
      headers: /** @type {Record<string, string>} */ ({ 'Content-Type': 'application/json', 'X-Session-Id': getSessionId(), ...(/** @type {Record<string, string>} */ (rest.headers || {})) }),
    });
  } catch (err) {
    if (outer?.aborted) throw new ApiError('CANCELLED', '已取消。');
    if (ctrl.signal.aborted) throw new ApiError('TIMEOUT', '連線逾時，請檢查網路後再試。');
    throw new ApiError('OFFLINE', '無法連線到伺服器。');
  } finally {
    clearTimeout(timer);
  }
  const type = res.headers.get('content-type') || '';
  if (!type.includes('application/json')) {
    // 純靜態主機（沒有後端）會回 404 HTML
    throw new ApiError('NO_BACKEND', '找不到後端服務。', res.status);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body?.error?.code || `HTTP_${res.status}`, body?.error?.message || `伺服器錯誤 (${res.status})`, res.status);
  return body;
}

export const api = {
  /** @returns {Promise<{ image3d: string|null, vision: boolean, maxImageMB: number, sharedTree?: boolean }>} */
  async config() {
    try { return await request('/api/config', { method: 'GET', timeoutMs: 6000 }); } catch { return { image3d: null, vision: false, maxImageMB: 8, sharedTree: false }; }
  },
  /** @param {string} image @param {AbortSignal} [signal] */
  recognize: (image, signal) => request('/api/recognize', { method: 'POST', body: JSON.stringify({ image }), timeoutMs: 40000, signal }),
  /** @param {string} image @param {string} idempotencyKey @param {AbortSignal} [signal] */
  createJob: (image, idempotencyKey, signal) => request('/api/jobs', { method: 'POST', body: JSON.stringify({ image, idempotencyKey }), timeoutMs: 60000, signal }),
  /** @param {string} id @param {AbortSignal} [signal] */
  getJob: (id, signal) => request(`/api/jobs/${id}`, { method: 'GET', timeoutMs: 20000, signal }),
  /** @param {string} id */
  cancelJob: (id) => request(`/api/jobs/${id}`, { method: 'DELETE', timeoutMs: 8000 }).catch(() => {}),
  // ---- 共享聖誕樹 ----
  /** @param {number} [since] */
  tree: (since) => request(`/api/tree${since !== undefined ? `?since=${since}` : ''}`, { method: 'GET', timeoutMs: 20000 }),
  /** @param {object} body @param {AbortSignal} [signal] */
  addOrnament: (body, signal) => request('/api/tree/ornaments', { method: 'POST', body: JSON.stringify(body), timeoutMs: 60000, signal }),
  /** @param {string} id */
  deleteOrnament: (id) => request(`/api/tree/ornaments/${id}`, { method: 'DELETE', timeoutMs: 15000 }),
  /** @param {string} id @param {string} name */
  renameOrnament: (id, name) => request(`/api/tree/ornaments/${id}`, { method: 'PATCH', body: JSON.stringify({ name }), timeoutMs: 15000 }),
  /** @param {string} url @param {AbortSignal} [signal] */
  async downloadModel(url, signal) {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new ApiError('MODEL_DOWNLOAD', `下載模型失敗 (${res.status})`);
    return res.blob();
  },
};
