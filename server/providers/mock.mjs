// @ts-check
// 模擬模式（IMAGE3D_PROVIDER=mock）：不呼叫任何 AI，只產生一個「示範用」鈴鐺 GLB，
// 用來在沒有 API 金鑰時測試完整的模式 A 流程。前端會清楚標示為「模擬」。
import { sleep } from './http.mjs';

/** 產生鈴鐺形狀的 lathe 幾何（位置、法線、索引）。 */
function bellGeometry(seg = 32) {
  // 輪廓 (半徑, 高度)，由上到下
  const profile = [
    [0.0, 1.0], [0.12, 0.98], [0.2, 0.92], [0.26, 0.8], [0.3, 0.6], [0.34, 0.4],
    [0.42, 0.2], [0.5, 0.06], [0.52, 0.0], [0.46, -0.02], [0.0, -0.02],
  ];
  /** @type {number[]} */ const pos = [];
  /** @type {number[]} */ const nor = [];
  /** @type {number[]} */ const idx = [];
  for (let i = 0; i < profile.length; i++) {
    const [r, y] = profile[i];
    const prev = profile[Math.max(0, i - 1)];
    const next = profile[Math.min(profile.length - 1, i + 1)];
    const dr = next[0] - prev[0];
    const dy = next[1] - prev[1];
    // 輪廓切線 (dr, dy) 的法線為 (dy, -dr)
    let nx = dy, ny = -dr;
    const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      pos.push(r * c, y - 0.5, r * s);
      nor.push(nx * c, ny, nx * s);
    }
  }
  const row = seg + 1;
  for (let i = 0; i < profile.length - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * row + j, b = a + row;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  return { pos, nor, idx };
}

/** @param {[number, number, number]} color */
export function buildMockGlb(color = [0.85, 0.66, 0.25]) {
  const { pos, nor, idx } = bellGeometry();
  const posBuf = Buffer.from(new Float32Array(pos).buffer);
  const norBuf = Buffer.from(new Float32Array(nor).buffer);
  const idxBuf = Buffer.from(new Uint16Array(idx).buffer);
  const pad = (/** @type {Buffer} */ b) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b);
  const bin = Buffer.concat([pad(posBuf), pad(norBuf), pad(idxBuf)]);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], pos[i + k]); max[k] = Math.max(max[k], pos[i + k]); }
  const o1 = pad(posBuf).length, o2 = o1 + pad(norBuf).length;
  const gltf = {
    asset: { version: '2.0', generator: 'my-christmas-tree mock' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'MockBell' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: 'Gold', pbrMetallicRoughness: { baseColorFactor: [...color, 1], metallicFactor: 0.8, roughnessFactor: 0.3 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length, target: 34962 },
      { buffer: 0, byteOffset: o1, byteLength: norBuf.length, target: 34962 },
      { buffer: 0, byteOffset: o2, byteLength: idxBuf.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: nor.length / 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: idx.length, type: 'SCALAR' },
    ],
  };
  let json = Buffer.from(JSON.stringify(gltf));
  if (json.length % 4) json = Buffer.concat([json, Buffer.alloc(4 - (json.length % 4), 0x20)]);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jh, json, bh, bin]);
}

/**
 * @param {import('../env.mjs').AppConfig} cfg
 * @param {{ imageDataUrl: string, signal: AbortSignal, onProgress: (p:number, stage:string)=>void }} job
 */
export async function generateWithMock(cfg, job) {
  for (let p = 10; p <= 90; p += 20) {
    job.onProgress(p, 'modeling');
    await sleep(cfg.mockDelayMs / 5, job.signal);
  }
  if (job.imageDataUrl.length < 200) throw new Error('mock: image too small');
  return { glb: buildMockGlb(), provider: 'mock', taskId: 'mock' };
}
