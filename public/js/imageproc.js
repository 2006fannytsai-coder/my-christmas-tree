// @ts-check
// 照片處理：解碼（含 HEIC 轉檔）、縮圖、主色分析、本機去背、輪廓擷取。

export const MAX_UPLOAD_MB = 20;
const ACCEPT = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

/** @param {File|Blob} file */
function isHeic(file) {
  const name = /** @type {File} */ (file).name || '';
  return /image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(name);
}

/** 動態載入 heic2any（僅在需要時從 CDN 下載）。 */
function loadHeic2any() {
  const w = /** @type {any} */ (window);
  if (w.heic2any) return Promise.resolve(w.heic2any);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js';
    s.onload = () => (w.heic2any ? resolve(w.heic2any) : reject(new Error('heic2any 載入失敗')));
    s.onerror = () => reject(new Error('無法下載 HEIC 解碼器'));
    document.head.appendChild(s);
  });
}

/**
 * 驗證並解碼照片，回傳可繪製的 ImageBitmap/HTMLImageElement。
 * @param {File|Blob} file
 */
export async function decodePhoto(file) {
  const name = /** @type {File} */ (file).name || '';
  const typeOk = ACCEPT.includes(file.type) || /\.(jpe?g|png|webp|hei[cf])$/i.test(name) || file.type === '';
  if (!typeOk) throw new Error('不支援這種檔案格式，請選擇 JPG、PNG、WebP 或 HEIC 照片。');
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) throw new Error(`照片太大了（上限 ${MAX_UPLOAD_MB} MB）。`);
  if (file.size < 100) throw new Error('這個檔案是空的或已損毀。');
  let blob = file;
  try {
    return await toDrawable(blob);
  } catch (err) {
    if (!isHeic(file)) throw new Error('無法讀取這張照片，檔案可能已損毀。');
  }
  // Safari 以外的瀏覽器通常無法直接解碼 HEIC → 轉成 JPG
  try {
    const heic2any = await loadHeic2any();
    const out = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.9 });
    blob = Array.isArray(out) ? out[0] : out;
    return await toDrawable(blob);
  } catch {
    throw new Error('這個瀏覽器無法讀取 HEIC 照片，請改用 JPG/PNG，或在手機設定中把相機格式改為「最相容」。');
  }
}

/** @param {Blob} blob @returns {Promise<ImageBitmap | HTMLImageElement>} */
async function toDrawable(blob) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* fall through */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** @param {number} w @param {number} h */
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/**
 * 縮放到最長邊 max 像素。
 * @param {CanvasImageSource & { width: number, height: number }} src @param {number} max
 */
export function resizeToCanvas(src, max) {
  const s = Math.min(1, max / Math.max(src.width, src.height));
  const c = makeCanvas(src.width * s, src.height * s);
  const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/** @param {HTMLCanvasElement} c @param {string} type @param {number} [q] @returns {Promise<Blob>} */
export function canvasToBlob(c, type = 'image/jpeg', q = 0.88) {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('影像編碼失敗'))), type, q));
}

/** @param {Blob} blob @returns {Promise<string>} */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** @param {number[]} rgb */
const hex = (rgb) => '#' + rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/**
 * 簡易 k-means 主色分析。
 * @param {Uint8ClampedArray} data RGBA @param {Uint8Array|null} mask 1=前景 @param {number} k
 */
export function dominantColors(data, mask, k = 4) {
  /** @type {number[][]} */
  const px = [];
  const n = data.length / 4;
  const step = Math.max(1, Math.floor(n / 4000));
  for (let i = 0; i < n; i += step) {
    if (mask && !mask[i]) continue;
    if (data[i * 4 + 3] < 128) continue;
    px.push([data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]);
  }
  if (!px.length) return ['#c9a26b'];
  let centers = Array.from({ length: Math.min(k, px.length) }, (_, i) => px[Math.floor((i + 0.5) * px.length / k)].slice());
  /** @type {number[]} */
  let counts = [];
  for (let it = 0; it < 8; it++) {
    const sums = centers.map(() => [0, 0, 0]);
    counts = centers.map(() => 0);
    for (const p of px) {
      let best = 0, bd = Infinity;
      centers.forEach((c, ci) => { const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2; if (d < bd) { bd = d; best = ci; } });
      sums[best][0] += p[0]; sums[best][1] += p[1]; sums[best][2] += p[2]; counts[best]++;
    }
    centers = centers.map((c, ci) => (counts[ci] ? sums[ci].map((v) => v / counts[ci]) : c));
  }
  return centers.map((c, i) => ({ c, n: counts[i] })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).map((x) => hex(x.c));
}

/**
 * 本機去背：以邊緣顏色建立背景模型 → 從邊緣洪水填充 → 取最大前景區塊 → 補洞 → 平滑。
 * 回傳：去背 PNG 畫布（已裁切置中）、輪廓（0..1 座標）、主色、是否成功去背。
 * @param {CanvasImageSource & { width: number, height: number }} src
 */
export function cutoutObject(src) {
  const work = resizeToCanvas(src, 360);
  const W = work.width, H = work.height, N = W * H;
  const ctx = /** @type {CanvasRenderingContext2D} */ (work.getContext('2d', { willReadFrequently: true }));
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;

  // 1) 背景色樣本：四邊像素做 k-means（最多 4 群）
  /** @type {number[][]} */
  const border = [];
  for (let x = 0; x < W; x += 2) { border.push(px(x, 0)); border.push(px(x, H - 1)); }
  for (let y = 0; y < H; y += 2) { border.push(px(0, y)); border.push(px(W - 1, y)); }
  /** @param {number} x @param {number} y */
  function px(x, y) { const i = (y * W + x) * 4; return [d[i], d[i + 1], d[i + 2]]; }
  let bg = [border[0], border[Math.floor(border.length / 3)], border[Math.floor(2 * border.length / 3)], border[border.length - 1]].map((c) => c.slice());
  for (let it = 0; it < 6; it++) {
    const sums = bg.map(() => [0, 0, 0, 0]);
    for (const p of border) {
      let b = 0, bd = Infinity;
      bg.forEach((c, ci) => { const dd = cdist(c, p); if (dd < bd) { bd = dd; b = ci; } });
      sums[b][0] += p[0]; sums[b][1] += p[1]; sums[b][2] += p[2]; sums[b][3]++;
    }
    bg = bg.map((c, ci) => (sums[ci][3] ? [sums[ci][0] / sums[ci][3], sums[ci][1] / sums[ci][3], sums[ci][2] / sums[ci][3]] : c));
  }
  /** @param {number[]} a @param {number[]} b 感知加權 RGB 距離 */
  function cdist(a, b) {
    const rm = (a[0] + b[0]) / 2, dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
    return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
  }

  // 2) 每個像素到背景的距離
  const dist = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const p = [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]];
    let m = Infinity;
    for (const c of bg) m = Math.min(m, cdist(c, p));
    dist[i] = m;
  }
  // 邊緣像素距離的分佈決定門檻（背景雜訊越大門檻越高）
  const bd = border.map((p) => Math.min(...bg.map((c) => cdist(c, p)))).sort((a, b) => a - b);
  const thr = Math.max(38, Math.min(150, bd[Math.floor(bd.length * 0.9)] * 1.6 + 22));

  // 3) 從邊緣洪水填充背景（只穿過「像背景」的像素）
  const bgMask = new Uint8Array(N);
  const stack = new Int32Array(N);
  let sp = 0;
  const seed = (/** @type {number} */ i) => { if (!bgMask[i] && dist[i] < thr) { bgMask[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
  while (sp) {
    const i = stack[--sp], x = i % W, y = (i / W) | 0;
    if (x > 0) seed(i - 1);
    if (x < W - 1) seed(i + 1);
    if (y > 0) seed(i - W);
    if (y < H - 1) seed(i + W);
  }
  let fg = new Uint8Array(N);
  for (let i = 0; i < N; i++) fg[i] = bgMask[i] ? 0 : 1;

  // 4) 形態學開閉運算去雜點、平滑邊緣
  fg = morph(morph(fg, W, H, false, 2), W, H, true, 2);   // open
  fg = morph(morph(fg, W, H, true, 3), W, H, false, 3);   // close
  fg = largestComponent(fg, W, H);
  fg = fillHoles(fg, W, H);

  let area = 0;
  for (let i = 0; i < N; i++) area += fg[i];
  const ratio = area / N;
  let ok = ratio > 0.04 && ratio < 0.93;
  if (!ok) {
    // 去背失敗 → 改成圓角相框形狀（仍保留整張照片內容）
    fg.fill(0);
    const r = Math.min(W, H) * 0.12, mx = W * 0.06, my = H * 0.06;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const cx = Math.max(mx + r - x, 0, x - (W - mx - r)), cy = Math.max(my + r - y, 0, y - (H - my - r));
      if (x >= mx && x < W - mx && y >= my && y < H - my && cx * cx + cy * cy <= r * r) fg[y * W + x] = 1;
    }
  }

  // 5) 外框與輪廓
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (fg[y * W + x]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const contourPx = simplify(traceContour(fg, W, H), 1.1);
  const smooth = chaikin(contourPx, 2);

  // 6) 輸出高解析去背圖（以原始尺寸 768 重新取樣，遮罩羽化）
  const hi = resizeToCanvas(src, 768);
  const sx = hi.width / W, sy = hi.height / H;
  const bw = (x1 - x0 + 1) * sx, bh = (y1 - y0 + 1) * sy;
  const pad = 0.04 * Math.max(bw, bh);
  const side = Math.max(bw, bh) + pad * 2;
  const out = makeCanvas(side, side);
  const octx = /** @type {CanvasRenderingContext2D} */ (out.getContext('2d'));
  const ox = (side - bw) / 2 - x0 * sx, oy = (side - bh) / 2 - y0 * sy;
  // 遮罩：以平滑輪廓填色後再柔化
  const maskC = makeCanvas(side, side);
  const mctx = /** @type {CanvasRenderingContext2D} */ (maskC.getContext('2d'));
  mctx.filter = 'blur(1.2px)';
  mctx.beginPath();
  smooth.forEach(([x, y], i) => { const X = x * sx + ox, Y = y * sy + oy; if (i) mctx.lineTo(X, Y); else mctx.moveTo(X, Y); });
  mctx.closePath();
  mctx.fillStyle = '#fff';
  mctx.fill();
  octx.drawImage(hi, ox, oy);
  octx.globalCompositeOperation = 'destination-in';
  octx.drawImage(maskC, 0, 0);
  octx.globalCompositeOperation = 'source-over';

  // 輪廓正規化到 0..1（以裁切後的正方形為基準，y 向上）
  /** @type {number[]} */
  const contour = [];
  for (const [x, y] of smooth) contour.push((x * sx + ox) / side, 1 - (y * sy + oy) / side);

  const colors = dominantColors(d, fg, 4);
  return { canvas: out, contour, colors, backgroundRemoved: ok, aspect: bw / bh };
}

/** @param {Uint8Array} m @param {number} W @param {number} H @param {boolean} dilate @param {number} r */
function morph(m, W, H, dilate, r) {
  const tmp = new Uint8Array(m.length), out = new Uint8Array(m.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = dilate ? 0 : 1;
    for (let k = -r; k <= r; k++) { const xx = Math.min(W - 1, Math.max(0, x + k)); const s = m[y * W + xx]; if (dilate ? s : !s) { v = dilate ? 1 : 0; break; } }
    tmp[y * W + x] = v;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = dilate ? 0 : 1;
    for (let k = -r; k <= r; k++) { const yy = Math.min(H - 1, Math.max(0, y + k)); const s = tmp[yy * W + x]; if (dilate ? s : !s) { v = dilate ? 1 : 0; break; } }
    out[y * W + x] = v;
  }
  return out;
}

/** @param {Uint8Array} m @param {number} W @param {number} H */
function largestComponent(m, W, H) {
  const label = new Int32Array(m.length);
  const stack = new Int32Array(m.length);
  let best = 0, bestSize = 0, cur = 0;
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || label[s]) continue;
    cur++;
    let sp = 0, size = 0;
    stack[sp++] = s; label[s] = cur;
    while (sp) {
      const i = stack[--sp]; size++;
      const x = i % W;
      const nb = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W];
      for (const j of nb) if (j >= 0 && j < m.length && m[j] && !label[j]) { label[j] = cur; stack[sp++] = j; }
    }
    if (size > bestSize) { bestSize = size; best = cur; }
  }
  const out = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) out[i] = label[i] === best ? 1 : 0;
  return out;
}

/** @param {Uint8Array} m @param {number} W @param {number} H */
function fillHoles(m, W, H) {
  const outside = new Uint8Array(m.length);
  const stack = new Int32Array(m.length);
  let sp = 0;
  const push = (/** @type {number} */ i) => { if (!m[i] && !outside[i]) { outside[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (sp) {
    const i = stack[--sp], x = i % W, y = (i / W) | 0;
    if (x > 0) push(i - 1); if (x < W - 1) push(i + 1); if (y > 0) push(i - W); if (y < H - 1) push(i + W);
  }
  const out = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

/**
 * Moore-neighbor 邊界追蹤，回傳像素座標輪廓。
 * @param {Uint8Array} m @param {number} W @param {number} H @returns {number[][]}
 */
function traceContour(m, W, H) {
  const at = (/** @type {number} */ x, /** @type {number} */ y) => (x >= 0 && y >= 0 && x < W && y < H ? m[y * W + x] : 0);
  let sx = -1, sy = -1;
  outer: for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) { sx = x; sy = y; break outer; }
  if (sx < 0) return [[0, 0], [W, 0], [W, H], [0, H]];
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  /** @type {number[][]} */
  const pts = [[sx, sy]];
  let cx = sx, cy = sy, dir = 6; // 從上方開始找
  for (let guard = 0; guard < W * H * 2; guard++) {
    let found = false;
    for (let k = 0; k < 8; k++) {
      const nd = (dir + 6 + k) % 8; // 逆時針回退兩格後順時針掃描
      const nx = cx + dirs[nd][0], ny = cy + dirs[nd][1];
      if (at(nx, ny)) { cx = nx; cy = ny; dir = nd; found = true; break; }
    }
    if (!found) break;
    if (cx === sx && cy === sy) break;
    pts.push([cx, cy]);
  }
  return pts.length >= 3 ? pts : [[sx - 1, sy - 1], [sx + 1, sy - 1], [sx + 1, sy + 1], [sx - 1, sy + 1]];
}

/** Ramer–Douglas–Peucker @param {number[][]} pts @param {number} eps */
function simplify(pts, eps) {
  if (pts.length < 8) return pts;
  /** @param {number} a @param {number} b @returns {number[][]} */
  const rdp = (a, b) => {
    let maxD = 0, idx = -1;
    const [x1, y1] = pts[a], [x2, y2] = pts[b];
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    for (let i = a + 1; i < b; i++) {
      const dd = Math.abs((y2 - y1) * pts[i][0] - (x2 - x1) * pts[i][1] + x2 * y1 - y2 * x1) / len;
      if (dd > maxD) { maxD = dd; idx = i; }
    }
    if (maxD > eps && idx > 0) return [...rdp(a, idx).slice(0, -1), ...rdp(idx, b)];
    return [pts[a], pts[b]];
  };
  const mid = Math.floor(pts.length / 2);
  const res = [...rdp(0, mid).slice(0, -1), ...rdp(mid, pts.length - 1)];
  return res.length >= 3 ? res : pts;
}

/** @param {number[][]} pts @param {number} iterations */
function chaikin(pts, iterations) {
  let p = pts;
  for (let it = 0; it < iterations; it++) {
    /** @type {number[][]} */
    const q = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      q.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    p = q;
  }
  return p;
}

/** 依主色產生本機描述名稱（沒有 AI 辨識時使用）。 @param {string} hexColor */
export function colorName(hexColor) {
  const n = parseInt(hexColor.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 510, s = max === min ? 0 : (max - min) / (255 - Math.abs(max + min - 255));
  if (l > 0.85) return '雪白';
  if (l < 0.15) return '墨黑';
  if (s < 0.15) return '銀灰';
  let h = 0;
  if (max === r) h = ((g - b) / (max - min)) % 6; else if (max === g) h = (b - r) / (max - min) + 2; else h = (r - g) / (max - min) + 4;
  h = (h * 60 + 360) % 360;
  if (h < 15 || h >= 345) return '莓紅';
  if (h < 40) return l < 0.4 ? '可可棕' : '暖橘';
  if (h < 65) return '金黃';
  if (h < 160) return '松綠';
  if (h < 200) return '湖水藍';
  if (h < 255) return '星空藍';
  if (h < 300) return '葡萄紫';
  return '玫瑰粉';
}
