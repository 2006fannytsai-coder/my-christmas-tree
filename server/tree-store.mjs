// @ts-check
// 共享聖誕樹：所有訪客看到同一棵樹。資料存在伺服器的 DATA_DIR（JSON + 檔案）。
// - 任何人都能看到吊飾；只有建立者（同一個匿名工作階段）能改名或移除。
// - 原始照片只回傳給建立者；其他人只看到吊飾本身。
// - 設定 ADMIN_TOKEN 後，管理者可以移除任何不當吊飾。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, parseImageDataUrl } from './image.mjs';

/**
 * @typedef {{ hang: number[], length: number, yaw: number, tilt: number, scale: number, candidate: number }} Placement
 * @typedef {{ id: string, owner: string, name: string, createdAt: number, mode: '2.5d'|'ai3d'|'mock',
 *   colors: string[], description: string, placement: Placement, contour?: number[],
 *   files: { photo: string, cutout?: string, glb?: string } }} StoredOrnament
 */

const hashSession = (/** @type {string} */ s) => crypto.createHash('sha256').update('mct:' + s).digest('hex').slice(0, 32);

/** @param {{ dataDir: string, maxImageBytes: number, maxOrnaments: number, adminToken: string }} cfg */
export function createTreeStore(cfg) {
  const dir = path.join(cfg.dataDir, 'tree');
  const filesDir = path.join(dir, 'files');
  const dbFile = path.join(dir, 'ornaments.json');
  fs.mkdirSync(filesDir, { recursive: true });

  /** @type {StoredOrnament[]} */
  let ornaments = [];
  let version = 0;
  try {
    const raw = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    ornaments = Array.isArray(raw.ornaments) ? raw.ornaments : [];
    version = Number(raw.version) || ornaments.length;
  } catch { /* 第一次啟動 */ }

  // 寫入排隊，避免同時寫壞檔案；先寫暫存檔再改名（原子寫入）
  let writing = Promise.resolve();
  function persist() {
    version++;
    const snapshot = JSON.stringify({ version, ornaments });
    writing = writing.then(async () => {
      const tmp = `${dbFile}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, snapshot);
      await fsp.rename(tmp, dbFile);
    }).catch((err) => console.error('[tree] persist failed', err));
    return writing;
  }

  /** @param {string} session */
  function view(session) {
    const me = hashSession(session);
    return {
      version,
      ornaments: ornaments.map((o) => ({
        id: o.id, name: o.name, createdAt: o.createdAt, mode: o.mode, colors: o.colors, description: o.description,
        placement: o.placement, contour: o.contour,
        cutoutUrl: o.files.cutout ? `/api/tree/files/${o.files.cutout}` : undefined,
        glbUrl: o.files.glb ? `/api/tree/files/${o.files.glb}` : undefined,
        photoUrl: o.owner === me ? `/api/tree/files/${o.files.photo}` : undefined,
        mine: o.owner === me,
      })),
    };
  }

  /** @param {unknown} v */
  function validPlacement(v) {
    const p = /** @type {any} */ (v);
    const finite = (/** @type {unknown} */ n) => typeof n === 'number' && Number.isFinite(n);
    if (!p || !Array.isArray(p.hang) || p.hang.length !== 3 || !p.hang.every(finite)) return null;
    if (![p.length, p.yaw, p.tilt, p.scale, p.candidate].every(finite)) return null;
    if (Math.abs(p.hang[0]) > 3 || p.hang[1] < 0 || p.hang[1] > 6 || Math.abs(p.hang[2]) > 3) return null;
    if (p.length < 0.05 || p.length > 0.4 || p.scale < 0.3 || p.scale > 1.5) return null;
    return { hang: p.hang.map(Number), length: p.length, yaw: p.yaw, tilt: p.tilt, scale: p.scale, candidate: Math.floor(p.candidate) };
  }

  /** @param {Buffer} buf @param {string} ext */
  async function saveFile(buf, ext) {
    const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
    await fsp.writeFile(path.join(filesDir, name), buf);
    return name;
  }

  return {
    get version() { return version; },
    get count() { return ornaments.length; },
    view,

    /**
     * @param {string} session
     * @param {any} body
     * @param {(jobId: string) => Promise<string>} takeJobModel 把已完成任務的 GLB 移到樹的資料夾，回傳檔名
     */
    async add(session, body, takeJobModel) {
      if (ornaments.length >= cfg.maxOrnaments) {
        throw new HttpError(409, 'TREE_FULL', '這棵樹已經掛滿了！請等管理者整理後再來。');
      }
      const placement = validPlacement(body.placement);
      if (!placement) throw new HttpError(400, 'BAD_PLACEMENT', '吊飾位置資料不正確。');
      if (ornaments.some((o) => o.placement.candidate === placement.candidate)) {
        throw new HttpError(409, 'PLACEMENT_TAKEN', '這個位置剛剛被別人掛走了。');
      }
      const mode = ['2.5d', 'ai3d', 'mock'].includes(body.mode) ? body.mode : '2.5d';
      const name = String(body.name || '').trim().slice(0, 16) || '神秘吊飾';
      const colors = Array.isArray(body.colors) ? body.colors.filter((/** @type {unknown} */ c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)).slice(0, 4) : [];
      const description = String(body.description || '').slice(0, 300);
      const photo = parseImageDataUrl(body.photo, cfg.maxImageBytes);
      /** @type {StoredOrnament['files']} */
      const files = { photo: await saveFile(photo.buffer, photo.mime === 'image/png' ? 'png' : photo.mime === 'image/webp' ? 'webp' : 'jpg') };
      /** @type {number[] | undefined} */
      let contour;
      if (mode === '2.5d') {
        const cut = parseImageDataUrl(body.cutout, cfg.maxImageBytes);
        if (cut.mime !== 'image/png') throw new HttpError(415, 'BAD_CUTOUT', '去背圖必須是 PNG。');
        if (!Array.isArray(body.contour) || body.contour.length < 6 || body.contour.length > 8000
          || !body.contour.every((/** @type {unknown} */ n) => typeof n === 'number' && Number.isFinite(n) && n >= -0.1 && n <= 1.1)) {
          throw new HttpError(400, 'BAD_CONTOUR', '吊飾輪廓資料不正確。');
        }
        contour = body.contour.map((/** @type {number} */ n) => Math.round(n * 10000) / 10000);
        files.cutout = await saveFile(cut.buffer, 'png');
      } else {
        if (typeof body.jobId !== 'string') throw new HttpError(400, 'NO_JOB', '缺少 3D 生成任務。');
        files.glb = await takeJobModel(body.jobId);
      }
      // 寫檔期間可能有別人搶到同一個位置，再檢查一次
      if (ornaments.some((o) => o.placement.candidate === placement.candidate)) {
        for (const f of Object.values(files)) if (f) fsp.rm(path.join(filesDir, f), { force: true }).catch(() => {});
        throw new HttpError(409, 'PLACEMENT_TAKEN', '這個位置剛剛被別人掛走了。');
      }
      /** @type {StoredOrnament} */
      const rec = {
        id: crypto.randomUUID(), owner: hashSession(session), name, createdAt: Date.now(), mode,
        colors, description, placement, contour, files,
      };
      ornaments.push(rec);
      await persist();
      return view(session).ornaments.find((o) => o.id === rec.id);
    },

    /** @param {string} session @param {string} id @param {string} [adminToken] */
    async remove(session, id, adminToken) {
      const i = ornaments.findIndex((o) => o.id === id);
      if (i < 0) throw new HttpError(404, 'NOT_FOUND', '找不到這個吊飾，可能已被移除。');
      const isAdmin = Boolean(cfg.adminToken) && adminToken === cfg.adminToken;
      if (ornaments[i].owner !== hashSession(session) && !isAdmin) {
        throw new HttpError(403, 'NOT_OWNER', '只有掛上這個吊飾的人可以移除它。');
      }
      const [rec] = ornaments.splice(i, 1);
      await persist();
      for (const f of Object.values(rec.files)) if (f) fsp.rm(path.join(filesDir, f), { force: true }).catch(() => {});
    },

    /** @param {string} session @param {string} id @param {unknown} name */
    async rename(session, id, name) {
      const rec = ornaments.find((o) => o.id === id);
      if (!rec) throw new HttpError(404, 'NOT_FOUND', '找不到這個吊飾。');
      if (rec.owner !== hashSession(session)) throw new HttpError(403, 'NOT_OWNER', '只有建立者可以改名。');
      const v = String(name || '').trim().slice(0, 16);
      if (!v) throw new HttpError(400, 'BAD_NAME', '名稱不能是空的。');
      rec.name = v;
      await persist();
    },

    /** @param {string} name */
    filePath(name) {
      if (!/^[0-9a-f]{32}\.(jpg|png|webp|glb)$/.test(name)) return null;
      return path.join(filesDir, name);
    },
    filesDir,
  };
}
