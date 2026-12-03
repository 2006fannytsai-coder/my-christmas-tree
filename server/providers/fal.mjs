// @ts-check
// fal.ai 佇列 API（例：fal-ai/hunyuan3d/v2/mini）。
// 送出：POST https://queue.fal.run/{model} → { request_id, status_url, response_url }
import { fetchWithTimeout, upstreamError, sleep, downloadLimited } from './http.mjs';
import { HttpError } from '../image.mjs';

/**
 * @param {import('../env.mjs').AppConfig} cfg
 * @param {{ imageDataUrl: string, signal: AbortSignal, onProgress: (p:number, stage:string)=>void }} job
 */
export async function generateWithFal(cfg, job) {
  const headers = { Authorization: `Key ${cfg.falKey}`, 'Content-Type': 'application/json' };
  const res = await fetchWithTimeout(`https://queue.fal.run/${cfg.falModel}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ input_image_url: job.imageDataUrl, textured_mesh: true }),
    signal: job.signal,
    timeoutMs: cfg.requestTimeoutMs,
  });
  if (!res.ok) throw await upstreamError(res, 'fal.ai');
  const q = await res.json();
  if (!q.status_url || !q.response_url) throw new HttpError(502, 'UPSTREAM_BAD_RESPONSE', 'fal.ai 沒有回傳任務網址。');
  let progress = 5;
  job.onProgress(progress, 'modeling');
  for (;;) {
    await sleep(cfg.pollIntervalMs, job.signal);
    const s = await fetchWithTimeout(q.status_url, { headers, signal: job.signal, timeoutMs: cfg.requestTimeoutMs });
    if (!s.ok) throw await upstreamError(s, 'fal.ai');
    const st = await s.json();
    // fal 不提供百分比，以時間估計（明確標示為估計值）
    progress = Math.min(90, progress + 4);
    job.onProgress(progress, 'modeling');
    if (st.status === 'COMPLETED') break;
    if (st.status && !['IN_QUEUE', 'IN_PROGRESS'].includes(st.status)) {
      throw new HttpError(502, 'UPSTREAM_FAILED', `fal.ai 任務狀態異常：${st.status}`);
    }
  }
  const r = await fetchWithTimeout(q.response_url, { headers, signal: job.signal, timeoutMs: cfg.requestTimeoutMs });
  if (!r.ok) throw await upstreamError(r, 'fal.ai');
  const out = await r.json();
  const url = out.model_glb?.url || out.model_mesh?.url || out.glb?.url;
  if (!url) throw new HttpError(502, 'UPSTREAM_BAD_RESPONSE', 'fal.ai 沒有回傳 GLB 模型。');
  job.onProgress(96, 'downloading');
  return { glb: await downloadLimited(url, cfg.maxModelBytes, job.signal), provider: 'fal', taskId: q.request_id };
}
