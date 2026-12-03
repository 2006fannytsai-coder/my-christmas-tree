// @ts-check
// 吊飾：建立模型（AI GLB 或 2.5D 立體）、掛鉤與掛繩、隨機掛載、落下與擺動動畫、資源釋放。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TREE, radiusAt } from './tree.js';

const gltfLoader = new GLTFLoader();
const MAX_TEX = 1024;          // 貼圖最大邊長（手機效能）
const TARGET_SIZE = 0.42;       // 吊飾最長邊的基準尺寸（樹高約 4.3）

/** @param {THREE.Object3D} root */
export function disposeObject(root) {
  root.traverse((o) => {
    const mesh = /** @type {THREE.Mesh} */ (o);
    if (mesh.geometry) mesh.geometry.dispose();
    const mats = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
    for (const m of mats) {
      for (const key of Object.keys(m)) {
        const v = /** @type {any} */ (m)[key];
        if (v && v.isTexture) v.dispose();
      }
      m.dispose();
    }
  });
}

/** 把過大的貼圖縮小，避免拖慢手機。 @param {THREE.Object3D} root */
function shrinkTextures(root) {
  /** @type {Set<THREE.Texture>} */
  const seen = new Set();
  root.traverse((o) => {
    const mesh = /** @type {THREE.Mesh} */ (o);
    const mats = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
    for (const m of mats) for (const key of Object.keys(m)) {
      const tex = /** @type {any} */ (m)[key];
      if (!tex || !tex.isTexture || seen.has(tex)) continue;
      seen.add(tex);
      const img = tex.image;
      if (!img || !img.width || Math.max(img.width, img.height) <= MAX_TEX) continue;
      const s = MAX_TEX / Math.max(img.width, img.height);
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).drawImage(img, 0, 0, c.width, c.height);
      if (img.close) img.close();
      tex.image = c;
      tex.needsUpdate = true;
    }
  });
}

/** @param {THREE.Object3D} root */
export function countTriangles(root) {
  let n = 0;
  root.traverse((o) => {
    const g = /** @type {THREE.Mesh} */ (o).geometry;
    if (g) n += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  return Math.round(n);
}

/**
 * 正規化模型：置中、縮放到目標尺寸、把頂端放在 y=0（掛鉤位置）。
 * @param {THREE.Object3D} model
 */
function normalizeModel(model) {
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  // 依比例調整：細長物品略大一些，扁平物品略小，讓視覺份量接近
  const aspect = size.y / Math.max(size.x, size.z, 1e-6);
  const target = TARGET_SIZE * THREE.MathUtils.clamp(0.9 + (aspect - 1) * 0.12, 0.85, 1.15);
  const s = target / maxDim;
  model.scale.multiplyScalar(s);
  const box2 = new THREE.Box3().setFromObject(model);
  const center = box2.getCenter(new THREE.Vector3());
  model.position.x -= center.x;
  model.position.z -= center.z;
  model.position.y -= box2.max.y;
  const finalSize = box2.getSize(new THREE.Vector3());
  // 碰撞半徑：以最長邊估計（扁平吊飾若用對角線會過度保守）
  return { size: finalSize, radius: Math.max(finalSize.x, finalSize.y, finalSize.z) / 2 * 0.9 };
}

/**
 * 載入 AI 產生的 GLB。
 * @param {ArrayBuffer} buffer
 */
export async function buildFromGlb(buffer) {
  const gltf = await gltfLoader.parseAsync(buffer, '');
  const model = gltf.scene;
  model.traverse((o) => {
    const mesh = /** @type {THREE.Mesh} */ (o);
    if (mesh.isMesh) {
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((m) => { /** @type {any} */ (m).envMapIntensity = 1.1; });
    }
  });
  shrinkTextures(model);
  const tris = countTriangles(model);
  const wrapper = new THREE.Group();
  wrapper.add(model);
  const info = normalizeModel(wrapper);
  return { object: wrapper, ...info, triangles: tris };
}

/**
 * 2.5D 備援：把去背圖依輪廓擠出成有厚度、圓角、亮面的立體吊飾。
 * @param {HTMLCanvasElement | ImageBitmap | HTMLImageElement} image 去背圖（正方形）
 * @param {number[]} contour 0..1 輪廓（x,y 交錯）
 * @param {string} edgeColor
 */
export function buildFromCutout(image, contour, edgeColor) {
  const shape = new THREE.Shape();
  for (let i = 0; i < contour.length; i += 2) {
    if (i === 0) shape.moveTo(contour[i], contour[i + 1]); else shape.lineTo(contour[i], contour[i + 1]);
  }
  shape.closePath();
  const depth = 0.07;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.012, bevelSegments: 3, curveSegments: 4, steps: 1,
  });
  geo.translate(-0.5, -0.5, -depth / 2);
  // 正反面的 UV 直接對應圖片座標（ExtrudeGeometry 以 x,y 當 UV）
  const uv = geo.attributes.uv;
  const pos = geo.attributes.position;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, pos.getX(i) + 0.5, pos.getY(i) + 0.5);
  }
  uv.needsUpdate = true;
  geo.computeVertexNormals();

  const tex = new THREE.Texture(/** @type {any} */ (image));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  const face = new THREE.MeshPhysicalMaterial({
    map: tex, roughness: 0.55, metalness: 0.0, clearcoat: 0.45, clearcoatRoughness: 0.3, envMapIntensity: 0.45, alphaTest: 0.02, transparent: false,
  });
  const edge = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(edgeColor).lerp(new THREE.Color(0xf3c77a), 0.3), roughness: 0.38, metalness: 0.45, clearcoat: 0.6, envMapIntensity: 0.7,
  });
  // ExtrudeGeometry 群組：0 = 正反面、1 = 側邊
  const mesh = new THREE.Mesh(geo, [face, edge]);
  mesh.castShadow = true;
  const wrapper = new THREE.Group();
  wrapper.add(mesh);
  const info = normalizeModel(wrapper);
  return { object: wrapper, ...info, triangles: countTriangles(wrapper) };
}

// ---- 掛鉤與掛繩 ----
const capGeo = new THREE.CylinderGeometry(0.022, 0.026, 0.03, 16);
const ringGeo = new THREE.TorusGeometry(0.014, 0.0035, 8, 20);
const hookCurve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.02, 0.006), new THREE.Vector3(0.004, 0.04, 0.012),
  new THREE.Vector3(0.012, 0.052, 0.006), new THREE.Vector3(0.016, 0.046, -0.004),
]);
const hookGeo = new THREE.TubeGeometry(hookCurve, 12, 0.0028, 6, false);
const goldMat = new THREE.MeshStandardMaterial({ color: 0xe8c071, metalness: 1, roughness: 0.28 });
const stringMat = new THREE.MeshStandardMaterial({ color: 0xc9312f, roughness: 0.6 });
const stringGeo = new THREE.CylinderGeometry(0.003, 0.003, 1, 5, 1);
stringGeo.translate(0, -0.5, 0); // 由頂端向下延伸

/**
 * @typedef {{ hang: [number, number, number], length: number, yaw: number, tilt: number, scale: number, candidate: number }} Placement
 */

/**
 * 掛在樹上的吊飾（pivot 在掛點，模型在下方，可擺動）。
 */
export class HangingOrnament {
  /**
   * @param {string} id
   * @param {{ object: THREE.Object3D, size: THREE.Vector3, radius: number }} built
   * @param {Placement} placement
   */
  constructor(id, built, placement) {
    this.id = id;
    this.placement = placement;
    this.radius = built.radius * placement.scale;
    this.halfHeight = (built.size.y * placement.scale) / 2;
    this.pivot = new THREE.Group();
    this.pivot.name = `ornament:${id}`;
    this.pivot.position.set(...placement.hang);
    this.body = new THREE.Group();
    this.body.position.y = -placement.length;
    this.model = built.object;
    this.model.scale.multiplyScalar(placement.scale);
    this.model.rotation.y = placement.yaw;
    this.model.rotation.z = placement.tilt;
    this.body.add(this.model);

    // 金色蓋子 + 小環
    const cap = new THREE.Mesh(capGeo, goldMat);
    cap.position.y = 0.006;
    const ring = new THREE.Mesh(ringGeo, goldMat);
    ring.position.y = 0.032;
    this.body.add(cap, ring);
    // 掛繩
    this.string = new THREE.Mesh(stringGeo, stringMat);
    this.string.scale.y = placement.length - 0.04;
    this.pivot.add(this.string);
    // 掛在樹枝上的小鉤
    const hook = new THREE.Mesh(hookGeo, goldMat);
    hook.position.y = -0.045;
    this.pivot.add(hook);
    this.pivot.add(this.body);
    this.shared = [cap, ring, this.string, hook];

    // 動畫狀態（擺動：阻尼擺）
    this.swing = { ax: 0, az: 0, vx: 0, vz: 0 };
    this.drop = 1; // 1 = 完成
    this.phase = Math.random() * Math.PI * 2;
  }

  /** 開始「落下 → 擺動 → 停止」動畫 */
  playDrop() {
    this.drop = 0;
    this.swing.ax = 0; this.swing.az = 0;
    this.swing.vx = (Math.random() - 0.5) * 1.2;
    this.swing.vz = (Math.random() > 0.5 ? 1 : -1) * (1.2 + Math.random() * 0.6);
  }

  /** @param {number} dt @param {number} time @param {number} wind */
  update(dt, time, wind) {
    if (this.drop < 1) {
      this.drop = Math.min(1, this.drop + dt / 0.7);
      const t = this.drop;
      // easeOutBack：落下時略為超出再回彈
      const c1 = 1.4, c3 = c1 + 1;
      const e = 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
      const fall = (1 - e) * 0.9;
      this.body.position.y = -this.placement.length + fall;
      this.string.scale.y = Math.max(0.01, this.placement.length - 0.04 - fall);
      this.body.scale.setScalar(0.6 + 0.4 * Math.min(1, t * 1.6));
    }
    // 阻尼擺：k 越大擺動越快，damping 讓它自然停下
    const k = 9.8 / Math.max(0.12, this.placement.length + 0.15);
    const damping = 1.6;
    const s = this.swing;
    const breeze = wind * Math.sin(time * 1.3 + this.phase) * 0.02;
    s.vx += (-k * s.ax - damping * s.vx) * dt;
    s.vz += (-k * s.az - damping * s.vz + breeze) * dt;
    s.ax += s.vx * dt;
    s.az += s.vz * dt;
    // 限制最大角度，避免穿進樹枝
    s.ax = THREE.MathUtils.clamp(s.ax, -0.22, 0.22);
    s.az = THREE.MathUtils.clamp(s.az, -0.22, 0.22);
    this.pivot.rotation.set(s.ax, 0, s.az);
    this.model.rotation.y = this.placement.yaw + Math.sin(time * 0.4 + this.phase) * 0.12;
  }

  /** 吊飾本體中心的世界座標（掛點下方） */
  center() {
    const p = this.placement;
    return new THREE.Vector3(p.hang[0], p.hang[1] - p.length - this.halfHeight, p.hang[2]);
  }

  /** 被點擊時輕輕晃動 */
  nudge() { this.swing.vz += 1.4; this.swing.vx += (Math.random() - 0.5) * 0.6; }

  dispose() {
    this.pivot.removeFromParent();
    // 共用的幾何/材質不釋放；只釋放此吊飾自己的模型資源
    disposeObject(this.model);
  }
}

/**
 * 隨機掛載：從樹枝候選點中挑一個「空的、不穿模、不與其他吊飾重疊」的位置。
 * 採用「隨機抽樣中取最分散者」讓分布自然又均勻。
 * @param {{ candidates: import('./tree.js').HangCandidate[], grid: import('./tree.js').SpatialHash }} tree
 * @param {{ radius: number, size: THREE.Vector3 }} built
 * @param {HangingOrnament[]} existing
 * @param {() => number} [rand]
 * @returns {Placement | null}
 */
export function choosePlacement(tree, built, existing, rand = Math.random) {
  const used = new Set(existing.map((o) => o.placement.candidate));
  const others = existing.map((o) => {
    const p = o.placement;
    return { center: new THREE.Vector3(p.hang[0], p.hang[1] - p.length - o.halfHeight, p.hang[2]), r: o.radius };
  });

  for (const fallback of [1, 0.85, 0.72]) {
    /** @type {{ p: Placement, score: number } | null} */
    let best = null;
    const tries = Math.min(tree.candidates.length, 400);
    for (let i = 0; i < tries; i++) {
      const ci = Math.floor(rand() * tree.candidates.length);
      if (used.has(ci)) continue;
      const c = tree.candidates[ci];
      if (c.t < 0.65) continue; // 只掛在靠近枝端的位置，才看得到、不會埋進樹裡
      // 越高的樹枝越短，吊飾也跟著小一點，看起來比例自然
      const heightScale = THREE.MathUtils.clamp(1.05 - ((c.pos.y - 1) / 3.2) * 0.4, 0.62, 1);
      const scale = fallback * heightScale;
      const r = built.radius * scale;
      const halfH = (built.size.y * scale) / 2;
      for (const length of [0.1, 0.14, 0.19]) {
        const center = new THREE.Vector3(c.pos.x, c.pos.y - length - halfH, c.pos.z);
        if (center.y - halfH < 0.75) continue; // 不能碰到樹盆或地面
        // 1) 必須在樹的外層（接近外輪廓），不會埋進枝葉深處
        if (Math.hypot(center.x, center.z) < radiusAt(center.y) * 0.8) continue;
        // 2) 不穿透樹枝：與最近的針葉簇保持距離（允許稍微貼近蓬鬆的針葉尖端）
        const clearance = tree.grid.nearest(center, r + 0.3);
        if (clearance < r * 0.4 + 0.02) continue;
        // 3) 與其他吊飾不重疊
        let minOther = Infinity;
        for (const o of others) minOther = Math.min(minOther, center.distanceTo(o.center) - o.r - r);
        if (minOther < 0.03) continue;
        const score = Math.min(minOther, 1.2) * 1.5 + clearance * 0.8 + rand() * 0.3;
        if (!best || score > best.score) {
          best = {
            score,
            p: {
              hang: [c.pos.x, c.pos.y, c.pos.z], length, scale,
              yaw: Math.atan2(c.pos.x, c.pos.z) + (rand() - 0.5) * 0.6, // 大致面向外側
              tilt: (rand() - 0.5) * 0.12, candidate: ci,
            },
          };
        }
      }
    }
    if (best) return best.p;
  }
  return null;
}

export const ORNAMENT_LIMIT_HINT = 60;
export { TREE };
