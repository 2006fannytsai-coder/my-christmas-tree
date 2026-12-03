// @ts-check
import { HttpError } from '../image.mjs';

/**
 * fetch + 逾時 + 取消。逾時會丟出 HttpError(504)。
 * @param {string} url
 * @param {RequestInit & { timeoutMs?: number, signal?: AbortSignal }} opts
 */
export async function fetchWithTimeout(url, opts = {}) {
  const { timeoutMs = 45000, signal, ...rest } = opts;
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    return await fetch(url, { ...rest, signal: combined });
  } catch (err) {
    if (signal?.aborted) throw new HttpError(499, 'CANCELLED', '任務已取消。');
    if (timeout.aborted) throw new HttpError(504, 'UPSTREAM_TIMEOUT', 'AI 服務回應逾時，請稍後再試。');
    throw new HttpError(502, 'UPSTREAM_NETWORK', `無法連線到 AI 服務：${/** @type {Error} */ (err).message}`);
  }
}

/** @param {Response} res @param {string} who */
export async function upstreamError(res, who) {
  let detail = '';
  try { detail = (await res.text()).slice(0, 300); } catch { /* ignore */ }
  /** @type {Record<number, string>} */
  const map = {
    400: '請求內容被拒絕（照片可能無法辨識）',
    401: 'API 金鑰無效或未設定',
    402: 'API 點數不足，請到服務商後台儲值',
    403: '照片未通過內容審查或沒有權限',
    429: '請求太頻繁或排隊任務過多，請稍候再試',
  };
  const msg = map[res.status] || `服務回應錯誤 (${res.status})`;
  const e = new HttpError(502, `UPSTREAM_${res.status}`, `${who}：${msg}`);
  /** @type {any} */ (e).detail = detail;
  return e;
}

/** @param {number} ms @param {AbortSignal} [signal] */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new HttpError(499, 'CANCELLED', '任務已取消。')); }, { once: true });
  });
}

/**
 * 下載模型檔並限制大小。
 * @param {string} url @param {number} maxBytes @param {AbortSignal} [signal]
 */
export async function downloadLimited(url, maxBytes, signal) {
  const res = await fetchWithTimeout(url, { timeoutMs: 90000, signal });
  if (!res.ok || !res.body) throw new HttpError(502, 'MODEL_DOWNLOAD', `下載 3D 模型失敗 (${res.status})`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > maxBytes) throw new HttpError(502, 'MODEL_TOO_LARGE', '產生的 3D 模型檔案過大。');
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  for await (const chunk of /** @type {any} */ (res.body)) {
    total += chunk.length;
    if (total > maxBytes) throw new HttpError(502, 'MODEL_TOO_LARGE', '產生的 3D 模型檔案過大。');
    chunks.push(Buffer.from(chunk));
  }
  const buf = Buffer.concat(chunks);
  if (buf.toString('ascii', 0, 4) !== 'glTF') throw new HttpError(502, 'MODEL_INVALID', 'AI 服務回傳的不是有效的 GLB 模型。');
  return buf;
}
