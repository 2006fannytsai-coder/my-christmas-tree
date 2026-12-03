// @ts-check
// My Christmas Tree — 主程式：UI 流程、生成管線、儲存與恢復。
import { createScene, createDetailViewer } from './scene.js';
import { buildFromCutout, buildFromGlb, choosePlacement, HangingOrnament } from './ornaments.js';
import { storage, uid } from './storage.js';
import { api, ApiError } from './api.js';
import { decodePhoto, resizeToCanvas, canvasToBlob, blobToDataUrl, cutoutObject, colorName } from './imageproc.js';
import { TREE_VERSION } from './tree.js';

const TREE_ID = 'default';
/** @param {string} id */
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

// ---------------- 狀態 ----------------
/** @type {{ image3d: string|null, vision: boolean, maxImageMB: number, sharedTree?: boolean }} */
let config = { image3d: null, vision: false, maxImageMB: 8, sharedTree: false };
/** 共享模式：所有訪客看到同一棵樹（資料在伺服器）；否則每人各自存在瀏覽器 */
const shared = () => Boolean(config.sharedTree);
let treeVersion = -1;
/** @type {Map<string, { rec: import('./storage.js').OrnamentRecord, hanging: HangingOrnament }>} */
const ornaments = new Map();
let busy = false;
/** @type {ReturnType<typeof createScene>} */
let world;

/**
 * @typedef {{ drawable: ImageBitmap | HTMLImageElement, previewUrl: string, photoBlob: Blob, uploadDataUrl: string,
 *   key: string, source: 'camera'|'file', cutout?: ReturnType<typeof cutoutObject> }} PhotoState
 */
/** @type {PhotoState | null} */
let currentPhoto = null;

// ---------------- 小工具 ----------------
let toastTimer = 0;
/** @param {string} msg @param {number} [ms] */
function toast(msg, ms = 2800) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { t.hidden = true; }, ms);
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** @param {number} ts */
const formatDate = (ts) => new Date(ts).toLocaleString('zh-TW', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function setBusy(/** @type {boolean} */ b) {
  busy = b;
  for (const id of ['btn-camera', 'btn-upload']) /** @type {HTMLButtonElement} */ ($(id)).disabled = b;
}

function updateCounts() {
  const n = ornaments.size;
  const mine = [...ornaments.values()].filter((o) => o.rec.mine !== false).length;
  $('count-label').textContent = !n ? (shared() ? '大家的聖誕樹還空著，掛上第一個吊飾吧' : '還沒有吊飾，拍下第一個物品吧')
    : shared() ? `大家已掛上 ${n} 個吊飾${mine ? `・你掛了 ${mine} 個` : ''}` : `樹上已有 ${n} 個獨一無二的吊飾`;
  const badge = $('collection-badge');
  badge.hidden = n === 0;
  badge.textContent = String(n);
  $('empty-hint').hidden = n > 0 || busy;
}

// ---------------- 開啟/關閉面板 ----------------
/** @type {HTMLElement[]} */
const openStack = [];
/** @param {HTMLElement} el */
function openPanel(el) { el.hidden = false; openStack.push(el); }
/** @param {HTMLElement} el */
function closePanel(el) {
  el.hidden = true;
  const i = openStack.indexOf(el);
  if (i >= 0) openStack.splice(i, 1);
  if (el.id === 'detail-sheet') closeDetailViewer();
  if (el.id === 'camera-sheet') stopCamera();
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openStack.length) closePanel(openStack[openStack.length - 1]);
});
for (const id of ['collection-drawer', 'info-drawer']) {
  const el = $(id);
  el.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    if (target === el || target.closest('[data-close]')) closePanel(el);
  });
}
for (const id of ['preview-sheet', 'detail-sheet']) {
  const el = $(id);
  el.addEventListener('click', (e) => { if (e.target === el) closePanel(el); });
}

// ---------------- 照片來源 ----------------
const fileAny = /** @type {HTMLInputElement} */ ($('file-any'));
const fileCapture = /** @type {HTMLInputElement} */ ($('file-capture'));
$('btn-upload').addEventListener('click', () => { if (!busy) { fileAny.value = ''; fileAny.click(); } });
$('btn-camera').addEventListener('click', () => { if (!busy) openCamera(); });
$('btn-reset-view').addEventListener('click', () => world.resetView());
fileAny.addEventListener('change', () => { if (fileAny.files?.[0]) handleFile(fileAny.files[0], 'file'); });
fileCapture.addEventListener('change', () => { if (fileCapture.files?.[0]) handleFile(fileCapture.files[0], 'camera'); });

/** @type {MediaStream | null} */
let stream = null;
let facing = 'environment';
const video = /** @type {HTMLVideoElement} */ ($('camera-video'));

async function openCamera() {
  const coarse = matchMedia('(pointer: coarse)').matches;
  // 手機：使用系統相機（畫質最好、操作最熟悉）；電腦：網頁內相機
  if (coarse || !navigator.mediaDevices?.getUserMedia || !isSecureContext) {
    fileCapture.value = '';
    fileCapture.click();
    return;
  }
  openPanel($('camera-sheet'));
  await startStream();
}
async function startStream() {
  stopCamera(false);
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
    video.srcObject = stream;
    await video.play();
  } catch (err) {
    closePanel($('camera-sheet'));
    const name = /** @type {Error} */ (err).name;
    if (name === 'NotAllowedError') toast('相機權限被拒絕。你可以在瀏覽器網址列允許相機，或改用「相簿」上傳照片。', 5000);
    else if (name === 'NotFoundError' || name === 'OverconstrainedError') toast('找不到可用的相機，請改用「相簿」上傳照片。', 4000);
    else toast('無法開啟相機，請改用「相簿」上傳照片。', 4000);
    fileAny.value = '';
  }
}
function stopCamera(clear = true) {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  if (clear) video.srcObject = null;
}
$('camera-cancel').addEventListener('click', () => closePanel($('camera-sheet')));
$('camera-flip').addEventListener('click', () => { facing = facing === 'environment' ? 'user' : 'environment'; startStream(); });
$('camera-shoot').addEventListener('click', async () => {
  if (!video.videoWidth) return;
  const c = document.createElement('canvas');
  c.width = video.videoWidth; c.height = video.videoHeight;
  /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).drawImage(video, 0, 0);
  const blob = await canvasToBlob(c, 'image/jpeg', 0.92);
  closePanel($('camera-sheet'));
  handleFile(blob, 'camera');
});

/** @param {Blob} file @param {'camera'|'file'} source */
async function handleFile(file, source) {
  try {
    const drawable = await decodePhoto(file);
    const big = resizeToCanvas(drawable, 1280);
    const photoBlob = await canvasToBlob(big, 'image/jpeg', 0.86);
    const up = resizeToCanvas(drawable, 1024);
    const uploadDataUrl = await blobToDataUrl(await canvasToBlob(up, 'image/jpeg', 0.88));
    if (currentPhoto) URL.revokeObjectURL(currentPhoto.previewUrl);
    currentPhoto = { drawable, previewUrl: URL.createObjectURL(photoBlob), photoBlob, uploadDataUrl, key: uid(), source };
    showPreview();
  } catch (err) {
    toast(/** @type {Error} */ (err).message || '無法讀取照片', 4500);
  }
}

function showPreview() {
  if (!currentPhoto) return;
  /** @type {HTMLImageElement} */ ($('preview-img')).src = currentPhoto.previewUrl;
  const aiOk = Boolean(config.image3d);
  const aiRadio = /** @type {HTMLInputElement} */ (document.querySelector('input[name="mode"][value="ai3d"]'));
  aiRadio.disabled = !aiOk;
  aiRadio.closest('label')?.classList.toggle('disabled', !aiOk);
  $('mode-ai-desc').textContent = aiOk
    ? (config.image3d === 'mock' ? '模擬模式（示範流程，不是真的 AI）' : `使用 ${config.image3d === 'meshy' ? 'Meshy' : 'fal.ai'} 產生真正的 3D 模型（約 1–3 分鐘）`)
    : '伺服器尚未設定 API 金鑰，目前無法使用';
  if (!aiOk && aiRadio.checked) /** @type {HTMLInputElement} */ (document.querySelector('input[name="mode"][value="auto"]')).checked = true;
  $('preview-name-hint').textContent = (config.vision ? '留空時由 AI 辨識物品並自動命名' : '留空時依照片顏色自動命名')
    + (shared() ? '。這是大家共用的聖誕樹，所有人都會看到你的吊飾和名稱。' : '');
  /** @type {HTMLButtonElement} */ ($('preview-confirm')).disabled = false;
  if ($('preview-sheet').hidden) openPanel($('preview-sheet'));
}
$('preview-retake').addEventListener('click', () => {
  const src = currentPhoto?.source;
  closePanel($('preview-sheet'));
  if (src === 'camera') openCamera(); else { fileAny.value = ''; fileAny.click(); }
});
$('preview-confirm').addEventListener('click', () => {
  if (busy || !currentPhoto) return;
  /** @type {HTMLButtonElement} */ ($('preview-confirm')).disabled = true; // 防止重複送出
  const mode = /** @type {HTMLInputElement} */ (document.querySelector('input[name="mode"]:checked')).value;
  const name = /** @type {HTMLInputElement} */ ($('preview-name')).value.trim();
  closePanel($('preview-sheet'));
  generate(currentPhoto, /** @type {any} */ (mode), name);
});

// ---------------- 進度 UI ----------------
const STEPS = ['analyze', 'recognize', 'model', 'prepare', 'hang'];
/** @param {string} step @param {'active'|'done'|'error'|'skip'|''} state @param {string} [note] */
function setStep(step, state, note) {
  const li = /** @type {HTMLElement} */ (document.querySelector(`#progress-steps li[data-step="${step}"]`));
  li.className = state;
  const old = li.querySelector('.note');
  if (old) old.remove();
  if (note) { const s = document.createElement('span'); s.className = 'note'; s.textContent = note; li.appendChild(s); }
}
/** @param {number} pct */
function setBar(pct) { /** @type {HTMLElement} */ ($('progress-bar')).style.width = `${Math.max(0, Math.min(100, pct))}%`; }
/** @param {string} title @param {string} sub */
function setProgressText(title, sub) { $('progress-title').textContent = title; $('progress-sub').textContent = sub; }

/** @type {AbortController | null} */
let genAbort = null;
/** @type {string | null} */
let activeJobId = null;
$('progress-cancel').addEventListener('click', () => {
  genAbort?.abort();
  if (activeJobId) api.cancelJob(activeJobId);
});

/** @type {{ photo: PhotoState, name: string, mode: 'auto'|'ai3d'|'2.5d' } | null} */
let lastRequest = null;
$('err-retry').addEventListener('click', () => { if (lastRequest) generate(lastRequest.photo, lastRequest.mode, lastRequest.name, true); });
$('err-fallback').addEventListener('click', () => { if (lastRequest) generate(lastRequest.photo, '2.5d', lastRequest.name, true); });
$('err-close').addEventListener('click', () => {
  $('progress-sheet').hidden = true;
  setBusy(false);
  updateCounts();
  if (currentPhoto) showPreview(); // 保留照片，可以稍後再試
});

class StepError extends Error {
  /** @param {string} step @param {string} message @param {{ canFallback?: boolean }} [opts] */
  constructor(step, message, opts = {}) { super(message); this.step = step; this.canFallback = opts.canFallback ?? true; }
}

/**
 * 生成管線：分析 → 辨識 → 建模 → 準備 → 掛上。
 * @param {PhotoState} photo @param {'auto'|'ai3d'|'2.5d'} mode @param {string} userName @param {boolean} [isRetry]
 */
async function generate(photo, mode, userName, isRetry = false) {
  if (busy && !isRetry) return;
  setBusy(true);
  lastRequest = { photo, mode, name: userName };
  genAbort = new AbortController();
  const signal = genAbort.signal;
  activeJobId = null;
  $('empty-hint').hidden = true;
  $('progress-error').hidden = true;
  $('progress-cancel').hidden = false;
  /** @type {HTMLImageElement} */ ($('progress-img')).src = photo.previewUrl;
  STEPS.forEach((s) => setStep(s, ''));
  setBar(2);
  setProgressText('正在製作吊飾', '請稍候，這需要一點時間');
  $('progress-sheet').hidden = false;
  let step = 'analyze';
  const checkCancel = () => { if (signal.aborted) throw new ApiError('CANCELLED', '已取消'); };

  try {
    // 1) 分析照片（本機）：去背、主色、輪廓
    setStep('analyze', 'active');
    await nextFrame();
    if (!photo.cutout) photo.cutout = cutoutObject(photo.drawable);
    const cut = photo.cutout;
    setStep('analyze', 'done', cut.backgroundRemoved ? '已去除背景' : '背景較複雜，改用相框外形');
    setBar(12);
    checkCancel();

    // 2) 辨識物品
    step = 'recognize';
    setStep('recognize', 'active');
    let name = userName;
    let description = '';
    let recognizedBy = 'local';
    if (config.vision) {
      try {
        const r = await api.recognize(photo.uploadDataUrl, signal);
        if (!name) name = r.nameZh;
        description = r.features || '';
        recognizedBy = 'ai';
        setStep('recognize', 'done', `AI：${r.nameZh}`);
      } catch (err) {
        if (/** @type {ApiError} */ (err).code === 'CANCELLED') throw err;
        setStep('recognize', 'done', 'AI 辨識暫時無法使用，改用顏色分析');
      }
    } else {
      setStep('recognize', 'done', '未設定 AI 辨識，使用顏色分析');
    }
    if (!name) name = `${colorName(cut.colors[0] || '#c9a26b')}小收藏`;
    if (!description) description = recognizedBy === 'ai' ? '' : `主色：${cut.colors.slice(0, 3).map(colorName).join('、')}`;
    setBar(22);
    checkCancel();

    // 3) 建立 3D 模型
    step = 'model';
    setStep('model', 'active');
    /** @type {'ai3d'|'2.5d'|'mock'} */
    let finalMode = '2.5d';
    /** @type {Blob | undefined} */
    let glbBlob;
    /** @type {string | undefined} */
    let jobId;
    const wantAi = mode !== '2.5d' && Boolean(config.image3d);
    if (mode === 'ai3d' && !config.image3d) {
      throw new StepError('model', '伺服器尚未設定 AI 3D 服務的 API 金鑰（MESHY_API_KEY 或 FAL_KEY），所以無法生成真正的 3D 模型。可以改用 2.5D 立體吊飾。');
    }
    if (wantAi) {
      try {
        setProgressText('AI 正在建立 3D 模型', config.image3d === 'mock' ? '模擬模式：示範流程' : '通常需要 1–3 分鐘，可以先轉轉聖誕樹');
        let job = await api.createJob(photo.uploadDataUrl, photo.key + (isRetry ? `-r${Date.now()}` : ''), signal);
        activeJobId = job.id;
        const started = Date.now();
        while (job.status === 'queued' || job.status === 'running') {
          await sleep(job.provider === 'mock' ? 400 : 2500);
          checkCancel();
          job = await api.getJob(job.id, signal);
          setBar(22 + job.progress * 0.5);
          const secs = Math.round((Date.now() - started) / 1000);
          setStep('model', 'active', `${job.progress}%・${secs} 秒`);
        }
        if (job.status !== 'succeeded') {
          throw new StepError('model', job.error?.message || 'AI 3D 生成失敗。');
        }
        glbBlob = await api.downloadModel(job.modelUrl, signal);
        jobId = job.id;
        finalMode = job.simulated ? 'mock' : 'ai3d';
        setStep('model', 'done', job.simulated ? '模擬模型' : `AI 3D 模型 ${(job.modelBytes / 1048576).toFixed(1)} MB`);
      } catch (err) {
        const e = /** @type {any} */ (err);
        if (e.code === 'CANCELLED') throw err;
        const unavailable = ['NO_PROVIDER', 'NO_BACKEND', 'OFFLINE'].includes(e.code);
        if (mode === 'auto' && unavailable) {
          setStep('model', 'active', 'AI 3D 服務無法使用，改做 2.5D 立體吊飾');
        } else if (e instanceof StepError) {
          throw e;
        } else {
          throw new StepError('model', e.message || 'AI 3D 生成失敗。');
        }
      }
    }
    if (!glbBlob) {
      setProgressText('正在製作 2.5D 立體吊飾', '把去背照片做成有厚度的亮面吊飾');
      setStep('model', 'done', '2.5D 立體吊飾');
      finalMode = '2.5d';
    }
    setBar(76);
    checkCancel();

    // 4) 準備吊飾（載入、最佳化、縮放）
    step = 'prepare';
    setStep('prepare', 'active');
    await nextFrame();
    /** @type {Blob | undefined} */
    let cutoutBlob;
    let built;
    if (glbBlob) {
      try {
        built = await buildFromGlb(await glbBlob.arrayBuffer());
      } catch (err) {
        console.error(err);
        throw new StepError('prepare', 'AI 產生的 3D 模型無法載入（檔案可能損毀）。');
      }
      setStep('prepare', 'done', `${built.triangles.toLocaleString()} 面`);
    } else {
      cutoutBlob = await canvasToBlob(cut.canvas, 'image/png');
      built = buildFromCutout(cut.canvas, cut.contour, cut.colors[0] || '#c9a26b');
      setStep('prepare', 'done');
    }
    setBar(88);
    checkCancel();

    // 5) 掛上聖誕樹
    step = 'hang';
    setStep('hang', 'active');
    setProgressText('正在掛上聖誕樹', '找一根好樹枝…');
    /** @type {import('./storage.js').OrnamentRecord} */
    let rec;
    /** @type {HangingOrnament} */
    let hanging;
    if (shared()) {
      // 共享樹：先上傳到伺服器，位置被別人搶走時重新同步再選
      const photoDataUrl = await blobToDataUrl(photo.photoBlob);
      const cutoutDataUrl = cutoutBlob ? await blobToDataUrl(cutoutBlob) : undefined;
      /** @type {any} */
      let saved = null;
      for (let attempt = 0; attempt < 4 && !saved; attempt++) {
        checkCancel();
        const placement = choosePlacement(world.tree, built, [...ornaments.values()].map((o) => o.hanging));
        if (!placement) throw new StepError('hang', '樹上已經沒有適合的空位了！', { canFallback: false });
        try {
          const r = await api.addOrnament({
            name, mode: finalMode, colors: cut.colors, description, placement, photo: photoDataUrl,
            cutout: cutoutDataUrl, contour: glbBlob ? undefined : cut.contour, jobId,
          }, signal);
          saved = r.ornament;
        } catch (err) {
          const e = /** @type {any} */ (err);
          if (e.code === 'PLACEMENT_TAKEN') { await syncTree(); continue; }
          if (e.code === 'CANCELLED') throw err;
          throw new StepError('hang', `無法把吊飾掛到大家的樹上：${e.message}`, { canFallback: false });
        }
      }
      if (!saved) throw new StepError('hang', '同時有很多人在掛吊飾，請再試一次。', { canFallback: false });
      rec = { ...saved, treeId: TREE_ID, ownerId: 'me', schema: TREE_VERSION, photo: photo.photoBlob, cutout: cutoutBlob, glb: glbBlob };
      if (ornaments.has(saved.id)) ornaments.get(saved.id)?.hanging.dispose(); // 同步時已先載入
      hanging = new HangingOrnament(saved.id, built, saved.placement);
    } else {
      const placement = choosePlacement(world.tree, built, [...ornaments.values()].map((o) => o.hanging));
      if (!placement) {
        throw new StepError('hang', '樹上已經沒有適合的空位了。可以先移除一些吊飾再新增。', { canFallback: false });
      }
      const id = uid();
      rec = {
        id, treeId: TREE_ID, ownerId: 'local', name, createdAt: Date.now(), mode: finalMode,
        photo: photo.photoBlob, cutout: cutoutBlob, contour: glbBlob ? undefined : cut.contour, glb: glbBlob,
        colors: cut.colors, description, placement, schema: TREE_VERSION,
      };
      hanging = new HangingOrnament(id, built, placement);
      try {
        await storage.saveOrnament(rec);
      } catch (err) {
        console.error(err);
        toast('吊飾已掛上，但儲存失敗（瀏覽器空間可能不足），重新整理後可能會消失。', 6000);
      }
    }
    const id = rec.id;
    world.ornamentsGroup.add(hanging.pivot);
    hanging.playDrop();
    ornaments.set(id, { rec, hanging });
    world.focusOn(hanging.center());
    await sleep(800);
    setStep('hang', 'done');
    setBar(100);
    setProgressText('完成！', `「${name}」已經掛上樹了`);
    await sleep(900);
    $('progress-sheet').hidden = true;
    toast(finalMode === 'mock' ? `🎄「${name}」掛好了（模擬模型）` : `🎄「${name}」掛好了！點它可以放大看看`);
    if (currentPhoto === photo) currentPhoto = null;
    setBusy(false);
    updateCounts();
    return id;
  } catch (err) {
    const e = /** @type {any} */ (err);
    activeJobId = null;
    if (e.code === 'CANCELLED') {
      $('progress-sheet').hidden = true;
      setBusy(false);
      updateCounts();
      toast('已取消，照片還保留著。');
      showPreview();
      return null;
    }
    console.error(err);
    setStep(e.step || step, 'error');
    setProgressText('吊飾沒有完成', '照片已保留，可以重試');
    $('progress-error-text').textContent = e.message || '發生未預期的錯誤。';
    $('err-fallback').hidden = !(e.canFallback ?? true) || (lastRequest?.mode === '2.5d');
    $('progress-error').hidden = false;
    $('progress-cancel').hidden = true;
    return null;
  }
}

// ---------------- 共享聖誕樹同步 ----------------
/** @param {import('./storage.js').OrnamentRecord} rec */
async function buildRecord(rec) {
  if (rec.glb) return buildFromGlb(await rec.glb.arrayBuffer());
  if (rec.glbUrl) return buildFromGlb(await (await api.downloadModel(rec.glbUrl)).arrayBuffer());
  if (rec.contour && (rec.cutout || rec.cutoutUrl)) {
    const blob = rec.cutout || await (await fetch(/** @type {string} */ (rec.cutoutUrl))).blob();
    const bmp = await createImageBitmap(blob);
    return buildFromCutout(bmp, rec.contour, rec.colors[0] || '#c9a26b');
  }
  throw new Error('資料不完整');
}

let syncing = /** @type {Promise<void> | null} */ (null);
/** 從伺服器取得最新的共享樹：新增別人掛的吊飾、移除被刪掉的、更新名稱。 @param {boolean} [animate] */
function syncTree(animate = true) {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const data = await api.tree(treeVersion >= 0 ? treeVersion : undefined);
      if (data.unchanged) return;
      treeVersion = data.version;
      /** @type {any[]} */
      const list = data.ornaments || [];
      const ids = new Set(list.map((r) => r.id));
      for (const [id, o] of ornaments) {
        if (!ids.has(id)) { ornaments.delete(id); o.hanging.dispose(); if (detailId === id) closePanel($('detail-sheet')); }
      }
      let failed = 0;
      for (const r of list) {
        const cur = ornaments.get(r.id);
        if (cur) { cur.rec.name = r.name; cur.rec.mine = r.mine; continue; }
        /** @type {import('./storage.js').OrnamentRecord} */
        const rec = { ...r, treeId: TREE_ID, ownerId: r.mine ? 'me' : 'other', schema: TREE_VERSION };
        try {
          const built = await buildRecord(rec);
          if (ornaments.has(r.id)) continue; // 建立期間已由其他流程加入
          const hanging = new HangingOrnament(r.id, built, r.placement);
          world.ornamentsGroup.add(hanging.pivot);
          if (animate) hanging.playDrop();
          ornaments.set(r.id, { rec, hanging });
        } catch (err) {
          console.warn('load ornament failed', r.id, err);
          failed++;
        }
      }
      if (failed) toast(`有 ${failed} 個吊飾暫時無法載入。`, 3500);
      updateCounts();
      if (!$('collection-drawer').hidden) renderCollection();
    } catch (err) {
      console.warn('sync failed', err);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

// 每 8 秒看看有沒有別人掛上新吊飾（頁面在背景時暫停）
setInterval(() => { if (shared() && !document.hidden && world) syncTree(true); }, 8000);
document.addEventListener('visibilitychange', () => { if (shared() && !document.hidden && world) syncTree(true); });

// ---------------- 恢復已儲存的吊飾 ----------------
async function restore() {
  if (shared()) {
    await syncTree(false);
    if (treeVersion < 0) toast('暫時連不到伺服器，稍後會自動重試。', 4000);
    return;
  }
  let records = [];
  try {
    records = await storage.listOrnaments(TREE_ID);
  } catch (err) {
    console.error(err);
    toast('無法讀取已儲存的吊飾（瀏覽器可能停用了儲存空間）。', 5000);
    return;
  }
  let failed = 0;
  for (const rec of records) {
    try {
      const built = await buildRecord(rec);
      const hanging = new HangingOrnament(rec.id, built, rec.placement);
      world.ornamentsGroup.add(hanging.pivot);
      ornaments.set(rec.id, { rec, hanging });
    } catch (err) {
      console.warn('restore failed', rec.id, err);
      failed++;
    }
  }
  if (failed) toast(`有 ${failed} 個吊飾無法載入。`, 4000);
}

// ---------------- 吊飾詳情 ----------------
/** @type {{ dispose: () => void } | null} */
let viewer = null;
/** @type {string | null} */
let detailId = null;
let photoUrl = '';
function closeDetailViewer() {
  viewer?.dispose();
  viewer = null;
  detailId = null;
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoUrl = '';
}
const MODE_LABEL = { ai3d: 'AI 3D 模型', '2.5d': '2.5D 立體', mock: '模擬模型' };
/** @param {string} id */
function openDetail(id) {
  const o = ornaments.get(id);
  if (!o) return;
  if (!$('detail-sheet').hidden) closePanel($('detail-sheet'));
  detailId = id;
  o.hanging.nudge();
  world.focusOn(o.hanging.center());
  const { rec } = o;
  /** @type {HTMLInputElement} */ ($('detail-name')).value = rec.name;
  const pill = $('detail-mode');
  pill.textContent = MODE_LABEL[rec.mode];
  pill.classList.toggle('mock', rec.mode === 'mock');
  $('detail-date').textContent = `生成於 ${formatDate(rec.createdAt)}`;
  $('detail-desc').textContent = rec.description || '';
  const fig = /** @type {HTMLElement} */ (document.querySelector('.detail-photo'));
  const img = /** @type {HTMLImageElement} */ ($('detail-photo'));
  if (rec.photo) { photoUrl = URL.createObjectURL(rec.photo); img.src = photoUrl; }
  else if (rec.photoUrl) img.src = rec.photoUrl;
  else img.removeAttribute('src');
  img.hidden = !img.getAttribute('src');
  /** @type {HTMLElement} */ (fig.querySelector('figcaption')).textContent = img.hidden ? '為了保護隱私，原始照片只有掛上它的人看得到' : '原始照片';
  const canEdit = rec.mine !== false;
  /** @type {HTMLInputElement} */ ($('detail-name')).readOnly = !canEdit;
  $('detail-delete').hidden = !canEdit;
  $('detail-mode').textContent = MODE_LABEL[rec.mode] + (shared() ? (canEdit ? '・我掛的' : '・別人掛的') : '');
  resetDeleteButton();
  openPanel($('detail-sheet'));
  // 每次建立新的 canvas（舊的 WebGL context 已釋放）
  const stage = /** @type {HTMLElement} */ (document.querySelector('.detail-stage'));
  stage.querySelector('canvas')?.remove();
  const canvas = document.createElement('canvas');
  canvas.id = 'detail-canvas';
  canvas.setAttribute('aria-label', '吊飾 3D 放大檢視，可拖曳旋轉');
  stage.prepend(canvas);
  requestAnimationFrame(() => {
    if (detailId !== id) return;
    try { viewer = createDetailViewer(canvas, o.hanging.model); } catch (err) { console.error(err); }
  });
}
$('detail-close').addEventListener('click', () => closePanel($('detail-sheet')));
$('detail-name').addEventListener('change', async () => {
  const o = detailId ? ornaments.get(detailId) : null;
  if (!o) return;
  const v = /** @type {HTMLInputElement} */ ($('detail-name')).value.trim().slice(0, 16);
  if (!v) { /** @type {HTMLInputElement} */ ($('detail-name')).value = o.rec.name; return; }
  if (o.rec.mine === false) return;
  try {
    if (shared()) await api.renameOrnament(o.rec.id, v); else await storage.saveOrnament({ ...o.rec, name: v });
    o.rec.name = v;
    toast('名稱已更新');
  } catch (err) {
    /** @type {HTMLInputElement} */ ($('detail-name')).value = o.rec.name;
    toast(`名稱儲存失敗：${/** @type {Error} */ (err).message}`);
  }
});
let deleteArmed = false;
function resetDeleteButton() { deleteArmed = false; $('detail-delete').textContent = '移除這個吊飾'; }
$('detail-delete').addEventListener('click', async () => {
  if (!detailId) return;
  if (!deleteArmed) { deleteArmed = true; $('detail-delete').textContent = '再按一次確認移除'; return; }
  const id = detailId;
  closePanel($('detail-sheet'));
  if (await removeOrnament(id)) toast('吊飾已移除');
});
/** @param {string} id */
async function removeOrnament(id) {
  const o = ornaments.get(id);
  if (!o) return false;
  if (shared()) {
    try { await api.deleteOrnament(id); } catch (err) { toast(`無法移除：${/** @type {Error} */ (err).message}`, 4000); return false; }
  } else {
    await storage.deleteOrnament(id).catch((err) => { console.error(err); toast('刪除儲存資料失敗'); });
  }
  ornaments.delete(id);
  o.hanging.dispose();
  updateCounts();
  renderCollection();
  return true;
}

// ---------------- 收藏與說明 ----------------
/** @type {string[]} */
let thumbUrls = [];
function renderCollection() {
  thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  thumbUrls = [];
  const list = $('collection-list');
  list.replaceChildren();
  const items = [...ornaments.values()].sort((a, b) => Number(b.rec.mine !== false) - Number(a.rec.mine !== false) || b.rec.createdAt - a.rec.createdAt);
  $('collection-title').textContent = shared() ? '大家的吊飾' : '我的收藏';
  $('collection-empty').hidden = items.length > 0;
  for (const { rec } of items) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    const img = document.createElement('img');
    const blob = rec.cutout || rec.photo;
    if (blob) { const url = URL.createObjectURL(blob); thumbUrls.push(url); img.src = url; }
    else if (rec.cutoutUrl) img.src = rec.cutoutUrl;
    else img.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5.5" r="3.5" fill="${rec.colors[0] || '#e0485a'}"/><rect x="4.3" y="1.3" width="1.4" height="1" fill="#e8c071"/></svg>`);
    img.alt = ''; img.loading = 'lazy';
    const span = document.createElement('span');
    span.textContent = (shared() && rec.mine !== false ? '⭐ ' : '') + rec.name;
    b.append(img, span);
    b.addEventListener('click', () => {
      closePanel($('collection-drawer'));
      const h = ornaments.get(rec.id)?.hanging;
      if (h) world.focusOn(h.center());
      setTimeout(() => openDetail(rec.id), 650);
    });
    li.appendChild(b);
    list.appendChild(li);
  }
}
$('btn-collection').addEventListener('click', () => { renderCollection(); openPanel($('collection-drawer')); });
$('btn-info').addEventListener('click', () => {
  const li = (/** @type {string} */ k, /** @type {string} */ v, /** @type {boolean} */ ok) => `<li><span>${k}</span><span class="${ok ? 'ok' : 'off'}">${v}</span></li>`;
  $('status-list').innerHTML =
    li('AI 3D 生成', config.image3d === 'meshy' ? 'Meshy 已啟用' : config.image3d === 'fal' ? 'fal.ai 已啟用' : config.image3d === 'mock' ? '模擬模式' : '未設定（使用 2.5D）', Boolean(config.image3d)) +
    li('AI 物品辨識', config.vision ? '已啟用' : '未設定（顏色分析）', config.vision) +
    li('聖誕樹', shared() ? '大家共用（存在伺服器）' : '只有你看得到（存在瀏覽器）', true);
  clearArmed = false;
  $('btn-clear-all').textContent = shared() ? '移除我掛的所有吊飾' : '清除這棵樹的所有吊飾';
  $('privacy-note').textContent = shared()
    ? '這是大家共用的聖誕樹：所有訪客都會看到吊飾與名稱。原始照片只有掛上它的人看得到，也只有本人能改名或移除。'
    : '你的照片與吊飾只儲存在這台裝置的瀏覽器中（IndexedDB），其他訪客看不到。';
  openPanel($('info-drawer'));
});
let clearArmed = false;
$('btn-clear-all').addEventListener('click', async () => {
  const targets = [...ornaments.values()].filter((o) => o.rec.mine !== false).map((o) => o.rec.id);
  if (!targets.length) { toast(shared() ? '你還沒有掛吊飾' : '樹上還沒有吊飾'); return; }
  if (!clearArmed) { clearArmed = true; $('btn-clear-all').textContent = `再按一次：確定移除 ${targets.length} 個`; return; }
  for (const id of targets) await removeOrnament(id);
  clearArmed = false;
  closePanel($('info-drawer'));
  toast(shared() ? '已移除你掛的吊飾' : '已清除所有吊飾');
});

// ---------------- 啟動 ----------------
async function boot() {
  try {
    world = createScene(/** @type {HTMLCanvasElement} */ ($('scene')));
  } catch (err) {
    console.error(err);
    $('fatal-text').textContent = '你的瀏覽器或裝置不支援 WebGL 3D 繪圖。請改用新版 Chrome、Safari 或 Edge。';
    $('fatal').hidden = false;
    $('loader').hidden = true;
    return;
  }
  /** @type {any} */ (window).__xmasBooted = true;
  world.addTicker((dt, t) => { for (const { hanging } of ornaments.values()) hanging.update(dt, t, 1); });
  world.setOnPick(openDetail);
  config = await api.config();
  await restore();
  updateCounts();
  const loader = $('loader');
  loader.classList.add('fade');
  setTimeout(() => { loader.hidden = true; }, 650);
}

// ---------------- 自動測試用介面（僅操作本頁資料） ----------------
/** @type {any} */ (window).__xmas = {
  get ready() { return Boolean(world) && $('loader').hidden; },
  get busy() { return busy; },
  count: () => ornaments.size,
  ids: () => [...ornaments.keys()],
  records: () => [...ornaments.values()].map(({ rec, hanging }) => ({
    id: rec.id, name: rec.name, mode: rec.mode, placement: rec.placement,
    world: hanging.pivot.position.toArray(), radius: hanging.radius, halfHeight: hanging.halfHeight,
  })),
  /** @param {Blob} blob @param {'auto'|'ai3d'|'2.5d'} [mode] @param {string} [name] */
  async addPhoto(blob, mode = '2.5d', name = '') {
    const drawable = await decodePhoto(blob);
    const big = resizeToCanvas(drawable, 1280);
    const photoBlob = await canvasToBlob(big, 'image/jpeg', 0.86);
    const uploadDataUrl = await blobToDataUrl(await canvasToBlob(resizeToCanvas(drawable, 1024), 'image/jpeg', 0.88));
    return generate({ drawable, previewUrl: URL.createObjectURL(photoBlob), photoBlob, uploadDataUrl, key: uid(), source: 'file' }, mode, name);
  },
  openDetail,
  remove: removeOrnament,
  info: () => world.info(),
  frames: () => world.frames,
  config: () => config,
};

boot();
