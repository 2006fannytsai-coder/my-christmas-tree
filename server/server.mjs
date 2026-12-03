// @ts-check
// My Christmas Tree — 後端伺服器（只使用 Node.js 內建模組，免安裝套件）
// 啟動：node server/server.mjs   → 開啟 http://localhost:5173
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './env.mjs';
import { HttpError, parseImageDataUrl } from './image.mjs';
import { generateWithMeshy } from './providers/meshy.mjs';
import { generateWithFal } from './providers/fal.mjs';
import { generateWithMock } from './providers/mock.mjs';
import { recognizeObject } from './providers/vision.mjs';
import { createTreeStore } from './tree-store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @type {Record<string, string>} */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

/**
 * @typedef {{ id: string, session: string, status: 'queued'|'running'|'succeeded'|'failed'|'cancelled',
 *   stage: string, progress: number, createdAt: number, updatedAt: number, provider: string,
 *   error?: { code: string, message: string }, modelFile?: string, modelBytes?: number,
 *   controller: AbortController }} Job
 */

/** @param {import('./env.mjs').AppConfig} cfg */
export function createApp(cfg) {
  /** @type {Map<string, Job>} */
  const jobs = new Map();
  /** @type {Map<string, { jobId: string, at: number }>} */
  const idempotency = new Map();
  /** @type {Map<string, number[]>} */
  const rate = new Map();
  const modelsDir = path.join(cfg.dataDir, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });
  const tree = cfg.sharedTree ? createTreeStore(cfg) : null;
  /** @type {Map<string, number[]>} */
  const treeRate = new Map();

  // 定期清理：任務保留 1 小時；前端會把 GLB 存進 IndexedDB，伺服器不需長期保存。
  const cleanup = setInterval(async () => {
    const now = Date.now();
    for (const [id, j] of jobs) {
      if (now - j.updatedAt > 3600_000) {
        jobs.delete(id);
        if (j.modelFile) fsp.rm(path.join(modelsDir, j.modelFile), { force: true }).catch(() => {});
      }
    }
    for (const [k, v] of idempotency) if (now - v.at > 600_000) idempotency.delete(k);
  }, 60_000);
  cleanup.unref();

  /** @param {string} key @param {Map<string, number[]>} [map] @param {number} [limit] */
  function checkRate(key, map = rate, limit = cfg.jobsPerHour) {
    const now = Date.now();
    const list = (map.get(key) || []).filter((t) => now - t < 3600_000);
    if (list.length >= limit) throw new HttpError(429, 'RATE_LIMIT', '這一小時的次數已達上限，請稍後再試。');
    list.push(now);
    map.set(key, list);
  }

  /** 把已完成任務的 GLB 移到共享樹的資料夾（只能用自己的任務） @param {string} session @param {string} jobId */
  async function takeJobModel(session, jobId) {
    const job = jobs.get(jobId);
    if (!job || job.session !== session) throw new HttpError(404, 'JOB_NOT_FOUND', '找不到 3D 生成任務（可能已過期），請重新生成。');
    if (job.status !== 'succeeded' || !job.modelFile) throw new HttpError(409, 'JOB_NOT_READY', '3D 模型還沒完成。');
    if (!tree) throw new HttpError(500, 'NO_TREE', 'no tree');
    const name = job.modelFile;
    await fsp.copyFile(path.join(modelsDir, name), path.join(tree.filesDir, name));
    return name;
  }

  /** @param {Job} job @param {string} imageDataUrl */
  async function runJob(job, imageDataUrl) {
    const timer = setTimeout(() => job.controller.abort(), cfg.jobTimeoutMs);
    job.status = 'running';
    job.stage = 'modeling';
    const onProgress = (/** @type {number} */ p, /** @type {string} */ stage) => {
      job.progress = Math.max(job.progress, Math.round(p));
      job.stage = stage;
      job.updatedAt = Date.now();
    };
    try {
      const params = { imageDataUrl, signal: job.controller.signal, onProgress };
      const result = cfg.provider === 'meshy' ? await generateWithMeshy(cfg, params)
        : cfg.provider === 'fal' ? await generateWithFal(cfg, params)
          : await generateWithMock(cfg, params);
      const file = `${crypto.randomBytes(16).toString('hex')}.glb`;
      await fsp.writeFile(path.join(modelsDir, file), result.glb);
      job.modelFile = file;
      job.modelBytes = result.glb.length;
      job.progress = 100;
      job.stage = 'done';
      job.status = 'succeeded';
    } catch (err) {
      const e = /** @type {any} */ (err);
      const timedOut = job.controller.signal.aborted && job.status === 'running';
      job.status = e.code === 'CANCELLED' && !timedOut ? 'cancelled' : 'failed';
      job.error = timedOut
        ? { code: 'JOB_TIMEOUT', message: '3D 生成時間過長，已停止。可以重試或改用 2.5D 吊飾。' }
        : { code: e.code || 'INTERNAL', message: e instanceof HttpError ? e.message : '3D 生成時發生未預期的錯誤。' };
      if (!(e instanceof HttpError)) console.error('[job]', job.id, err);
      else console.warn('[job]', job.id, e.code, e.message, e.detail || '');
    } finally {
      clearTimeout(timer);
      job.updatedAt = Date.now();
    }
  }

  /** @param {Job} j */
  const publicJob = (j) => ({
    id: j.id, status: j.status, stage: j.stage, progress: j.progress, provider: j.provider,
    error: j.error, modelUrl: j.modelFile ? `/api/models/${j.modelFile}` : undefined, modelBytes: j.modelBytes,
    simulated: j.provider === 'mock',
  });

  /** @param {http.IncomingMessage} req @param {number} limit */
  async function readJson(req, limit) {
    const type = req.headers['content-type'] || '';
    if (!type.includes('application/json')) throw new HttpError(415, 'BAD_CONTENT_TYPE', '請以 JSON 傳送。');
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) throw new HttpError(413, 'IMAGE_TOO_LARGE', `照片太大（上限 ${Math.round(cfg.maxImageBytes / 1048576)} MB）。`);
    /** @type {Buffer[]} */ const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > limit) throw new HttpError(413, 'IMAGE_TOO_LARGE', `照片太大（上限 ${Math.round(cfg.maxImageBytes / 1048576)} MB）。`);
      chunks.push(c);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'BAD_JSON', '請求格式錯誤。'); }
  }

  /** @param {http.ServerResponse} res @param {number} status @param {unknown} body */
  function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  /** 取得用戶 IP（部署在 Render 等平台時，真實 IP 在 X-Forwarded-For） @param {http.IncomingMessage} req */
  function clientIp(req) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return xff || String(req.socket.remoteAddress || 'local');
  }

  /** @param {http.IncomingMessage} req */
  function sessionOf(req) {
    const s = String(req.headers['x-session-id'] || '');
    if (!/^[a-zA-Z0-9-]{16,64}$/.test(s)) throw new HttpError(400, 'NO_SESSION', '缺少匿名工作階段編號。');
    return s;
  }

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {string} pathname */
  async function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(cfg.publicDir, rel));
    if (!file.startsWith(cfg.publicDir + path.sep)) throw new HttpError(403, 'FORBIDDEN', 'Forbidden');
    let stat;
    try { stat = await fsp.stat(file); } catch { throw new HttpError(404, 'NOT_FOUND', '找不到檔案'); }
    if (!stat.isFile()) throw new HttpError(404, 'NOT_FOUND', '找不到檔案');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': rel === '/index.html' ? 'no-cache' : 'public, max-age=300',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  /** @type {http.RequestListener} */
  const handler = async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const p = url.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      if (p === '/api/health') return sendJson(res, 200, { ok: true });

      if (p === '/api/config' && req.method === 'GET') {
        return sendJson(res, 200, {
          image3d: cfg.provider === 'none' ? null : cfg.provider,
          vision: Boolean(cfg.anthropicKey),
          maxImageMB: Math.round(cfg.maxImageBytes / 1048576),
          sharedTree: Boolean(tree),
        });
      }

      // ---------- 共享聖誕樹 ----------
      if (p === '/api/tree' && req.method === 'GET') {
        if (!tree) throw new HttpError(404, 'NO_SHARED_TREE', '共享聖誕樹未啟用');
        const session = sessionOf(req);
        const since = Number(url.searchParams.get('since'));
        if (Number.isFinite(since) && since === tree.version) return sendJson(res, 200, { version: tree.version, unchanged: true });
        return sendJson(res, 200, tree.view(session));
      }
      if (p === '/api/tree/ornaments' && req.method === 'POST') {
        if (!tree) throw new HttpError(404, 'NO_SHARED_TREE', '共享聖誕樹未啟用');
        const session = sessionOf(req);
        const body = await readJson(req, cfg.maxImageBytes * 3 + 256 * 1024);
        checkRate(clientIp(req), treeRate, cfg.ornamentsPerHour);
        const created = await tree.add(session, body, (jobId) => takeJobModel(session, jobId));
        return sendJson(res, 201, { ornament: created, version: tree.version });
      }
      const tm = p.match(/^\/api\/tree\/ornaments\/([0-9a-f-]{36})$/);
      if (tm && tree) {
        const session = sessionOf(req);
        if (req.method === 'DELETE') {
          await tree.remove(session, tm[1], String(req.headers['x-admin-token'] || ''));
          return sendJson(res, 200, { ok: true, version: tree.version });
        }
        if (req.method === 'PATCH') {
          const body = await readJson(req, 4096);
          await tree.rename(session, tm[1], body.name);
          return sendJson(res, 200, { ok: true, version: tree.version });
        }
      }
      const tf = p.match(/^\/api\/tree\/files\/([0-9a-f]{32}\.(?:jpg|png|webp|glb))$/);
      if (tf && tree) {
        const file = tree.filePath(tf[1]);
        let stat;
        try { stat = file ? await fsp.stat(file) : null; } catch { stat = null; }
        if (!file || !stat) throw new HttpError(404, 'FILE_NOT_FOUND', '找不到檔案');
        const ext = path.extname(file);
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': 'public, max-age=31536000, immutable' });
        return fs.createReadStream(file).pipe(res);
      }

      if (p === '/api/recognize' && req.method === 'POST') {
        sessionOf(req);
        const body = await readJson(req, cfg.maxImageBytes * 1.4 + 4096);
        const img = parseImageDataUrl(body.image, cfg.maxImageBytes);
        return sendJson(res, 200, await recognizeObject(cfg, img));
      }

      if (p === '/api/jobs' && req.method === 'POST') {
        const session = sessionOf(req);
        if (cfg.provider === 'none') {
          throw new HttpError(503, 'NO_PROVIDER', '尚未設定 AI 3D 服務金鑰，將使用 2.5D 備援模式。');
        }
        const body = await readJson(req, cfg.maxImageBytes * 1.4 + 4096);
        const key = typeof body.idempotencyKey === 'string' ? `${session}:${body.idempotencyKey.slice(0, 64)}` : '';
        if (key && idempotency.has(key)) {
          const existing = jobs.get(/** @type {any} */ (idempotency.get(key)).jobId);
          if (existing) return sendJson(res, 200, publicJob(existing)); // 重複送出：回傳同一個任務
        }
        const img = parseImageDataUrl(body.image, cfg.maxImageBytes);
        const running = [...jobs.values()].filter((j) => j.session === session && (j.status === 'running' || j.status === 'queued'));
        if (running.length >= 2) throw new HttpError(429, 'TOO_MANY_RUNNING', '已有生成中的吊飾，請等它完成。');
        checkRate(clientIp(req));
        /** @type {Job} */
        const job = {
          id: crypto.randomUUID(), session, status: 'queued', stage: 'queued', progress: 0,
          createdAt: Date.now(), updatedAt: Date.now(), provider: cfg.provider, controller: new AbortController(),
        };
        jobs.set(job.id, job);
        if (key) idempotency.set(key, { jobId: job.id, at: Date.now() });
        runJob(job, img.dataUrl);
        return sendJson(res, 202, publicJob(job));
      }

      const jm = p.match(/^\/api\/jobs\/([0-9a-f-]{36})$/);
      if (jm) {
        const session = sessionOf(req);
        const job = jobs.get(jm[1]);
        if (!job || job.session !== session) throw new HttpError(404, 'JOB_NOT_FOUND', '找不到這個生成任務。');
        if (req.method === 'DELETE') {
          job.controller.abort();
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 200, publicJob(job));
      }

      const mm = p.match(/^\/api\/models\/([0-9a-f]{32}\.glb)$/);
      if (mm) {
        const file = path.join(modelsDir, mm[1]);
        let stat;
        try { stat = await fsp.stat(file); } catch { throw new HttpError(404, 'MODEL_NOT_FOUND', '模型已過期，請重新生成。'); }
        res.writeHead(200, { 'Content-Type': 'model/gltf-binary', 'Content-Length': stat.size, 'Cache-Control': 'private, max-age=3600' });
        return fs.createReadStream(file).pipe(res);
      }

      if (p.startsWith('/api/')) throw new HttpError(404, 'NOT_FOUND', '找不到 API');
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'METHOD', 'Method not allowed');
      return await serveStatic(req, res, p);
    } catch (err) {
      const e = /** @type {any} */ (err);
      if (e instanceof HttpError) {
        if (p.startsWith('/api/')) return sendJson(res, e.status, { error: { code: e.code, message: e.message } });
        res.writeHead(e.status, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(e.message);
      }
      console.error('[server]', err);
      if (!res.headersSent) sendJson(res, 500, { error: { code: 'INTERNAL', message: '伺服器發生錯誤。' } });
      else res.end();
    }
  };

  return { handler, jobs, close: () => clearInterval(cleanup) };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cfg = loadConfig(ROOT);
  const app = createApp(cfg);
  const server = http.createServer(app.handler);
  server.requestTimeout = 120_000;
  server.listen(cfg.port, cfg.host, () => {
    const host = cfg.host === '0.0.0.0' ? 'localhost' : cfg.host;
    console.log(`\n🎄 My Christmas Tree 已啟動：http://${host}:${cfg.port}`);
    console.log(`   AI 3D 生成：${cfg.provider === 'none' ? '未設定（使用 2.5D 備援）' : cfg.provider}`);
    console.log(`   AI 物品辨識：${cfg.anthropicKey ? '已啟用' : '未設定（使用本機顏色分析）'}`);
    console.log(`   共享聖誕樹：${cfg.sharedTree ? `開啟（資料位置：${cfg.dataDir}）` : '關閉（每人各自一棵）'}\n`);
  });
}
