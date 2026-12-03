// @ts-check
// 程序化生成高品質 3D 聖誕樹（固定亂數種子 → 每次載入完全相同，已掛的吊飾不會移位）。
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const TREE_SEED = 20261225;
export const TREE_VERSION = 1;

/** @param {number} seed */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const TREE = { height: 4.3, foliageBase: 0.5, maxRadius: 1.6 };

/** 樹在高度 y 的外輪廓半徑 @param {number} y */
export function radiusAt(y) {
  const t = (y - TREE.foliageBase) / (TREE.height - TREE.foliageBase);
  if (t < 0 || t > 1) return 0;
  return TREE.maxRadius * Math.pow(1 - t, 0.92) * (0.96 + 0.04 * Math.sin(t * 9));
}

/** 一簇針葉：沿 +X 軸的瓶刷狀，多根細長針葉放射排列。 @param {number} needles */
function tuftGeometry(needles) {
  /** @type {number[]} */ const pos = [];
  /** @type {number[]} */ const nor = [];
  /** @type {number[]} */ const col = [];
  const len = 0.105, w = 0.0062, axisLen = 0.17;
  const rnd = mulberry32(7);
  for (let i = 0; i < needles; i++) {
    const ax = (i / needles) * axisLen - axisLen * 0.45;
    const ang = i * 2.399 + rnd() * 0.4;
    const dir = new THREE.Vector3(0.75, Math.cos(ang), Math.sin(ang)).normalize(); // 向前傾斜放射，較柔順
    const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(1, 0, 0)).normalize().multiplyScalar(w);
    const base = new THREE.Vector3(ax, 0, 0);
    const l = len * (0.75 + rnd() * 0.45);
    const tip = base.clone().addScaledVector(dir, l);
    const a = base.clone().add(side), b = base.clone().sub(side);
    const n = new THREE.Vector3().crossVectors(side, dir).normalize();
    // 讓法線偏向外側，產生柔和的體積光感
    n.lerp(dir, 0.5).normalize();
    for (const v of [a, b, tip]) { pos.push(v.x, v.y, v.z); nor.push(n.x, n.y, n.z); }
    const shade = 0.7 + rnd() * 0.3; // 根部暗、尖端亮
    col.push(shade * 0.75, shade * 0.75, shade * 0.75, shade * 0.75, shade * 0.75, shade * 0.75, shade * 1.1, shade * 1.1, shade * 1.1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/** 樹皮貼圖（程序化） */
function barkTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 256;
  const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  const rnd = mulberry32(3);
  ctx.fillStyle = '#4a2f1c';
  ctx.fillRect(0, 0, 64, 256);
  for (let i = 0; i < 140; i++) {
    ctx.strokeStyle = rnd() > 0.5 ? 'rgba(30,18,10,0.6)' : 'rgba(110,78,52,0.35)';
    ctx.lineWidth = 1 + rnd() * 2;
    const x = rnd() * 64;
    ctx.beginPath(); ctx.moveTo(x, rnd() * 256); ctx.lineTo(x + (rnd() - 0.5) * 6, rnd() * 256); ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.repeat.set(2, 3);
  return t;
}

/**
 * @typedef {{ pos: THREE.Vector3, dir: THREE.Vector3, branch: number, t: number }} HangCandidate
 */

/**
 * 建立聖誕樹。
 * @param {{ quality: 'high'|'low' }} opts
 */
export function buildTree(opts) {
  const rnd = mulberry32(TREE_SEED);
  const group = new THREE.Group();
  group.name = 'ChristmasTree';
  const low = opts.quality === 'low';

  // ---- 樹幹 ----
  const bark = barkTexture();
  const trunkMat = new THREE.MeshStandardMaterial({ map: bark, color: 0xb08a6a, roughness: 0.95 });
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.13, TREE.height, 14, 8), trunkMat);
  trunk.position.y = TREE.height / 2;
  trunk.castShadow = true;
  group.add(trunk);

  // ---- 內層填充（讓枝葉看起來濃密，不透光） ----
  const innerMat = new THREE.MeshStandardMaterial({ color: 0x173f2b, roughness: 1 });
  const layers = 9;
  for (let i = 0; i < layers; i++) {
    const y0 = TREE.foliageBase + (i / layers) * (TREE.height - TREE.foliageBase - 0.2);
    const h = (TREE.height - TREE.foliageBase) / layers * 1.9;
    const r = radiusAt(y0) * 0.78;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(Math.max(r, 0.05), h, 18, 1, true), innerMat);
    cone.position.y = y0 + h / 2 - 0.05;
    cone.receiveShadow = true;
    group.add(cone);
  }

  // ---- 主枝與小枝 ----
  /** @type {THREE.BufferGeometry[]} */
  const stemGeos = [];
  /** @type {THREE.Matrix4[]} */
  const tuftMatrices = [];
  /** @type {number[]} */
  const tuftShade = [];
  /** @type {THREE.Vector3[]} */
  const obstacles = []; // 針葉簇與枝幹取樣點（掛吊飾時的碰撞檢查）
  /** @type {HangCandidate[]} */
  const candidates = [];

  const tuftSpacing = low ? 0.066 : 0.046;
  const up = new THREE.Vector3(0, 1, 0);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), roll = new THREE.Quaternion();

  /**
   * @param {THREE.Vector3[]} pts @param {number} radius @param {number} branchIndex @param {boolean} isMain
   */
  function addBranch(pts, radius, branchIndex, isMain) {
    const curve = new THREE.CatmullRomCurve3(pts);
    stemGeos.push(new THREE.TubeGeometry(curve, low ? 4 : 6, radius, 4, false));
    const length = curve.getLength();
    const count = Math.max(2, Math.floor(length / tuftSpacing));
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      if (isMain && t < 0.12) continue; // 靠近樹幹處較稀疏
      const p = curve.getPointAt(t);
      const tan = curve.getTangentAt(t);
      q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), tan);
      roll.setFromAxisAngle(tan, rnd() * Math.PI * 2);
      q.premultiply(roll);
      const sc = (0.9 + rnd() * 0.45) * (isMain ? 1.1 - t * 0.25 : 0.9);
      s.set(sc, sc, sc);
      tuftMatrices.push(m.compose(p, q, s).clone());
      tuftShade.push(t);
      obstacles.push(p.clone());
      if (isMain && t > 0.5 && t < 0.97) candidates.push({ pos: p.clone(), dir: tan.clone(), branch: branchIndex, t });
    }
  }

  let branchIndex = 0;
  const levels = low ? 15 : 19;
  for (let L = 0; L < levels; L++) {
    const lt = L / (levels - 1);
    const y = TREE.foliageBase + 0.06 + lt * (TREE.height - TREE.foliageBase - 0.35);
    const R = radiusAt(y);
    const perLevel = Math.max(4, Math.round(9 - lt * 4));
    const offset = rnd() * Math.PI * 2;
    for (let k = 0; k < perLevel; k++) {
      const ang = offset + (k / perLevel) * Math.PI * 2 + (rnd() - 0.5) * 0.35;
      const len = R * (0.88 + rnd() * 0.2) + 0.08;
      const outward = new THREE.Vector3(Math.cos(ang), 0, Math.sin(ang));
      const start = new THREE.Vector3(0, y + (rnd() - 0.5) * 0.06, 0).addScaledVector(outward, 0.04);
      const droop = 0.12 + rnd() * 0.1 + (1 - lt) * 0.12;
      /** @type {THREE.Vector3[]} */
      const pts = [];
      for (let i = 0; i <= 4; i++) {
        const t = i / 4;
        const p = start.clone().addScaledVector(outward, len * t);
        p.y += -droop * Math.sin(t * Math.PI * 0.85) * len * 0.6 + t * t * 0.1 * len; // 先下垂再微微上翹（雲杉特徵）
        pts.push(p);
      }
      addBranch(pts, 0.006 + (1 - lt) * 0.006, branchIndex, true);

      // 小枝：兩側斜出
      const twigs = low ? 3 : 4 + Math.floor(rnd() * 2);
      const side = new THREE.Vector3().crossVectors(outward, up).normalize();
      for (let w = 0; w < twigs; w++) {
        const t = 0.3 + (w / twigs) * 0.55 + rnd() * 0.08;
        const base = new THREE.CatmullRomCurve3(pts).getPointAt(Math.min(t, 0.95));
        const sgn = w % 2 ? 1 : -1;
        const tdir = outward.clone().multiplyScalar(0.7).addScaledVector(side, sgn * 0.7).normalize();
        const tl = len * (0.3 + rnd() * 0.15) * (1 - t * 0.4);
        const p1 = base.clone().addScaledVector(tdir, tl * 0.5); p1.y -= 0.02;
        const p2 = base.clone().addScaledVector(tdir, tl); p2.y += 0.01;
        addBranch([base, p1, p2], 0.0035, branchIndex, false);
      }
      branchIndex++;
    }
  }
  // 頂端的直立小枝（不是裝飾品）
  addBranch([new THREE.Vector3(0, TREE.height - 0.35, 0), new THREE.Vector3(0, TREE.height - 0.1, 0), new THREE.Vector3(0.01, TREE.height + 0.1, 0)], 0.01, branchIndex++, false);

  const stemMat = new THREE.MeshStandardMaterial({ color: 0x2a1d14, roughness: 0.95 });
  const stems = new THREE.Mesh(mergeGeometries(stemGeos), stemMat);
  stems.castShadow = true;
  group.add(stems);
  stemGeos.forEach((g) => g.dispose());

  // ---- 針葉（InstancedMesh：一次繪製上千簇） ----
  const needleMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.78, metalness: 0.0, side: THREE.DoubleSide,
  });
  const tuft = tuftGeometry(low ? 14 : 22);
  const needles = new THREE.InstancedMesh(tuft, needleMat, tuftMatrices.length);
  const base = new THREE.Color();
  const deep = new THREE.Color(0x1d5a3a), fresh = new THREE.Color(0x4f9a63), blue = new THREE.Color(0x2b6a5a);
  tuftMatrices.forEach((mat, i) => {
    needles.setMatrixAt(i, mat);
    const tip = tuftShade[i];
    base.copy(deep).lerp(fresh, tip * 0.8 + rnd() * 0.15).lerp(blue, rnd() * 0.25);
    needles.setColorAt(i, base);
  });
  needles.castShadow = true;
  needles.receiveShadow = true;
  needles.computeBoundingSphere();
  group.add(needles);

  // ---- 樹盆（木桶），不屬於吊飾 ----
  const potMat = new THREE.MeshStandardMaterial({ color: 0x8a5a36, roughness: 0.7 });
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.34, 0.5, 28), potMat);
  pot.position.y = 0.25;
  pot.castShadow = true; pot.receiveShadow = true;
  group.add(pot);
  const bandMat = new THREE.MeshStandardMaterial({ color: 0xc8a165, metalness: 0.75, roughness: 0.35 });
  for (const yy of [0.1, 0.4]) {
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.39 - yy * 0.08 + 0.02, 0.016, 8, 40), bandMat);
    band.rotation.x = Math.PI / 2;
    band.position.y = yy;
    group.add(band);
  }
  const soil = new THREE.Mesh(new THREE.CircleGeometry(0.4, 28), new THREE.MeshStandardMaterial({ color: 0x2b1c12, roughness: 1 }));
  soil.rotation.x = -Math.PI / 2;
  soil.position.y = 0.48;
  group.add(soil);

  // 空間雜湊，加速碰撞查詢
  const grid = new SpatialHash(0.2);
  obstacles.forEach((p) => grid.add(p));

  return {
    group,
    candidates,
    grid,
    dispose() {
      group.traverse((o) => {
        const mesh = /** @type {THREE.Mesh} */ (o);
        if (mesh.geometry) mesh.geometry.dispose();
      });
      [trunkMat, innerMat, stemMat, needleMat, potMat, bandMat].forEach((mm) => mm.dispose());
      bark.dispose();
    },
  };
}

export class SpatialHash {
  /** @param {number} cell */
  constructor(cell) {
    this.cell = cell;
    /** @type {Map<string, THREE.Vector3[]>} */
    this.map = new Map();
  }
  /** @param {number} x @param {number} y @param {number} z */
  key(x, y, z) { return `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)},${Math.floor(z / this.cell)}`; }
  /** @param {THREE.Vector3} p */
  add(p) {
    const k = this.key(p.x, p.y, p.z);
    let arr = this.map.get(k);
    if (!arr) this.map.set(k, (arr = []));
    arr.push(p);
  }
  /** 回傳離 c 最近的障礙距離（只搜尋 r 範圍內） @param {THREE.Vector3} c @param {number} r */
  nearest(c, r) {
    let best = Infinity;
    const n = Math.ceil(r / this.cell);
    const cx = Math.floor(c.x / this.cell), cy = Math.floor(c.y / this.cell), cz = Math.floor(c.z / this.cell);
    for (let x = cx - n; x <= cx + n; x++) for (let y = cy - n; y <= cy + n; y++) for (let z = cz - n; z <= cz + n; z++) {
      const arr = this.map.get(`${x},${y},${z}`);
      if (!arr) continue;
      for (const p of arr) { const d = p.distanceTo(c); if (d < best) best = d; }
    }
    return best;
  }
}
