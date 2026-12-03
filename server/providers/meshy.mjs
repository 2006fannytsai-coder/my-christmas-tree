// @ts-check
// Meshy Image-to-3D（文件：https://docs.meshy.ai/api/v2/image-to-3d）
// image_url 可直接傳 data URI（JPG/PNG/WebP，≤20MB），輸出 GLB。
import { fetchWithTimeout, upstreamError, sleep, downloadLimited } from './http.mjs';
import { HttpError } from '../image.mjs';

const BASE = 'https://api.meshy.ai/openapi';

/**
 * @param {import('../env.mjs').AppConfig} cfg
 * @param {{ imageDataUrl: string, signal: AbortSignal, onProgress: (p:number, stage:string)=>void }} job
 */
export async function generateWithMeshy(cfg, job) {
  const headers = { Authorization: `Bearer ${cfg.meshyKey}`, 'Content-Type': 'application/json' };
  const body = {
    image_url: job.imageDataUrl,
    ai_model: cfg.meshyModel,
    should_texture: true,
    texture_model: 'meshy-7',
    enable_pbr: true,
    texture_resolution: '2k',
    should_remesh: true,
    target_polycount: cfg.meshyPolycount, // 控制面數，避免拖慢手機
    target_formats: ['glb'],
  };
  const res = await fetchWithTimeout(`${BASE}/v2/image-to-3d`, {
    method: 'POST', headers, body: JSON.stringify(body), signal: job.signal, timeoutMs: cfg.requestTimeoutMs,
  });
  if (!res.ok) throw await upstreamError(res, 'Meshy');
  const created = await res.json().catch(() => ({}));
  const taskId = created.id || created.result || (res.headers.get('location') || '').split('/').pop();
  if (!taskId) throw new HttpError(502, 'UPSTREAM_BAD_RESPONSE', 'Meshy 沒有回傳任務編號。');
  job.onProgress(5, 'modeling');

  let wait = Number(res.headers.get('retry-after')) * 1000 || cfg.pollIntervalMs;
  for (;;) {
    await sleep(wait, job.signal);
    wait = cfg.pollIntervalMs;
    const r = await fetchWithTimeout(`${BASE}/v2/tasks/${encodeURIComponent(taskId)}`, {
      headers, signal: job.signal, timeoutMs: cfg.requestTimeoutMs,
    });
    if (r.status === 429) { wait = (Number(r.headers.get('retry-after')) || 10) * 1000; continue; }
    if (!r.ok) throw await upstreamError(r, 'Meshy');
    const t = await r.json();
    const status = String(t.status || '').toUpperCase();
    job.onProgress(Math.max(5, Math.min(95, Number(t.progress) || 0)), 'modeling');
    if (status === 'SUCCEEDED') {
      const url = t.output?.model_urls?.glb || t.model_urls?.glb;
      if (!url) throw new HttpError(502, 'UPSTREAM_BAD_RESPONSE', 'Meshy 任務完成但沒有 GLB 網址。');
      job.onProgress(96, 'downloading');
      return { glb: await downloadLimited(url, cfg.maxModelBytes, job.signal), provider: 'meshy', taskId };
    }
    if (['FAILED', 'CANCELED', 'CANCELLED', 'EXPIRED'].includes(status)) {
      const msg = t.task_error?.message || status;
      throw new HttpError(502, 'UPSTREAM_FAILED', `Meshy 生成失敗：${msg}`);
    }
  }
}
