// 後端 API 自動測試：node --test tests/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../server/server.mjs';
import { buildMockGlb } from '../server/providers/mock.mjs';

const PNG_1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const BIG_PNG = PNG_1x1.replace('iVBOR', 'iVBOR') + 'A'.repeat(400); // 仍是合法 base64 前綴的 PNG
const SESSION = 'test-session-1234567890';

function makeCfg(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmas-'));
  return {
    port: 0, host: '127.0.0.1', provider: 'mock', meshyKey: '', meshyModel: 'latest', meshyPolycount: 12000,
    falKey: '', falModel: '', anthropicKey: '', anthropicModel: '', maxImageBytes: 1024 * 1024,
    maxModelBytes: 5e6, jobTimeoutMs: 10000, requestTimeoutMs: 5000, pollIntervalMs: 50, jobsPerHour: 50,
    mockDelayMs: 100, dataDir, publicDir: path.resolve('public'), sharedTree: true, maxOrnaments: 300,
    ornamentsPerHour: 100, adminToken: 'admin-secret', ...overrides,
  };
}

async function start(cfg) {
  const app = createApp(cfg);
  const server = http.createServer(app.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { app, server, base, stop: () => { app.close(); server.close(); } };
}

const post = (base, p, body, headers = {}) => fetch(base + p, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Id': SESSION, ...headers }, body: JSON.stringify(body),
});

let S;
before(async () => { S = await start(makeCfg()); });
after(() => S.stop());

test('首頁與靜態檔可讀取，且擋下路徑穿越', async () => {
  const r = await fetch(S.base + '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /My Christmas Tree/);
  const bad = await fetch(S.base + '/..%2f..%2fpackage.json');
  assert.ok([403, 404].includes(bad.status));
});

test('config 回報可用服務', async () => {
  const j = await (await fetch(S.base + '/api/config')).json();
  assert.equal(j.image3d, 'mock');
  assert.equal(j.vision, false);
});

test('缺少工作階段會被拒絕', async () => {
  const r = await fetch(S.base + '/api/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 400);
});

test('拒絕非圖片內容（偽裝 MIME）', async () => {
  const fake = 'data:image/png;base64,' + Buffer.from('hello this is not an image at all').toString('base64');
  const r = await post(S.base, '/api/jobs', { image: fake });
  assert.equal(r.status, 415);
  assert.equal((await r.json()).error.code, 'UNSUPPORTED_IMAGE');
});

test('拒絕過大的照片', async () => {
  const huge = 'data:image/png;base64,' + 'A'.repeat(2 * 1024 * 1024);
  const r = await post(S.base, '/api/jobs', { image: huge });
  assert.equal(r.status, 413);
});

test('模擬模式完整流程：建立 → 進度 → 成功 → 下載有效 GLB', async () => {
  const r = await post(S.base, '/api/jobs', { image: BIG_PNG, idempotencyKey: 'k-flow' });
  assert.equal(r.status, 202);
  const job = await r.json();
  assert.equal(job.simulated, true);
  let st;
  for (let i = 0; i < 60; i++) {
    await new Promise((res) => setTimeout(res, 50));
    st = await (await fetch(`${S.base}/api/jobs/${job.id}`, { headers: { 'X-Session-Id': SESSION } })).json();
    if (st.status === 'succeeded' || st.status === 'failed') break;
  }
  assert.equal(st.status, 'succeeded', JSON.stringify(st));
  const glb = Buffer.from(await (await fetch(S.base + st.modelUrl)).arrayBuffer());
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
  assert.equal(glb.readUInt32LE(8), glb.length);
});

test('重複送出同一個 idempotencyKey 不會產生第二個任務', async () => {
  const a = await (await post(S.base, '/api/jobs', { image: BIG_PNG, idempotencyKey: 'dup-1' })).json();
  const b = await (await post(S.base, '/api/jobs', { image: BIG_PNG, idempotencyKey: 'dup-1' })).json();
  assert.equal(a.id, b.id);
});

test('其他訪客看不到別人的任務', async () => {
  const a = await (await post(S.base, '/api/jobs', { image: BIG_PNG, idempotencyKey: 'iso' })).json();
  const r = await fetch(`${S.base}/api/jobs/${a.id}`, { headers: { 'X-Session-Id': 'other-session-0987654321' } });
  assert.equal(r.status, 404);
});

test('未設定金鑰時回傳 503 NO_PROVIDER（前端改用 2.5D）', async () => {
  const s2 = await start(makeCfg({ provider: 'none' }));
  try {
    const r = await post(s2.base, '/api/jobs', { image: BIG_PNG });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error.code, 'NO_PROVIDER');
  } finally { s2.stop(); }
});

test('AI 服務失敗時任務標示 failed 並附上原因，伺服器不崩潰', async () => {
  // meshy 但金鑰錯誤且網路不可達 → 應為 failed，而非整個伺服器出錯
  const s3 = await start(makeCfg({ provider: 'meshy', meshyKey: 'bad', requestTimeoutMs: 1500 }));
  try {
    const job = await (await post(s3.base, '/api/jobs', { image: BIG_PNG })).json();
    let st;
    for (let i = 0; i < 80; i++) {
      await new Promise((res) => setTimeout(res, 100));
      st = await (await fetch(`${s3.base}/api/jobs/${job.id}`, { headers: { 'X-Session-Id': SESSION } })).json();
      if (st.status !== 'running' && st.status !== 'queued') break;
    }
    assert.equal(st.status, 'failed');
    assert.ok(st.error.message.length > 0);
    assert.equal((await fetch(s3.base + '/api/health')).status, 200);
  } finally { s3.stop(); }
});

test('mock GLB 結構正確', () => {
  const b = buildMockGlb();
  const jsonLen = b.readUInt32LE(12);
  const gltf = JSON.parse(b.toString('utf8', 20, 20 + jsonLen));
  assert.equal(gltf.asset.version, '2.0');
  assert.equal(gltf.meshes.length, 1);
});

// ---------------- 共享聖誕樹 ----------------
const OTHER = 'other-visitor-abcdefghijkl';
const place = (candidate) => ({ hang: [0.5, 2, 0.5], length: 0.17, yaw: 0, tilt: 0, scale: 1, candidate });
const ornamentBody = (candidate, extra = {}) => ({
  name: '貓咪', mode: '2.5d', colors: ['#e08a3c'], description: '', placement: place(candidate),
  photo: BIG_PNG, cutout: BIG_PNG, contour: [0, 0, 1, 0, 1, 1, 0, 1], ...extra,
});
const req = (base, p, method, body, session = SESSION, headers = {}) => fetch(base + p, {
  method, headers: { 'Content-Type': 'application/json', 'X-Session-Id': session, ...headers }, body: body ? JSON.stringify(body) : undefined,
});

test('共享樹：掛上吊飾後，其他訪客看得到吊飾，但看不到原始照片', async () => {
  const r = await req(S.base, '/api/tree/ornaments', 'POST', ornamentBody(101));
  assert.equal(r.status, 201, await r.clone().text());
  const { ornament } = await r.json();
  assert.equal(ornament.mine, true);
  assert.ok(ornament.photoUrl);
  const other = await (await req(S.base, '/api/tree', 'GET', null, OTHER)).json();
  const seen = other.ornaments.find((o) => o.id === ornament.id);
  assert.ok(seen, '其他訪客應看到吊飾');
  assert.equal(seen.mine, false);
  assert.equal(seen.photoUrl, undefined);
  assert.ok(seen.cutoutUrl);
  const file = await fetch(S.base + seen.cutoutUrl);
  assert.equal(file.status, 200);
});

test('共享樹：同一個位置不能被掛兩次（409）', async () => {
  await req(S.base, '/api/tree/ornaments', 'POST', ornamentBody(202));
  const r = await req(S.base, '/api/tree/ornaments', 'POST', ornamentBody(202), OTHER);
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error.code, 'PLACEMENT_TAKEN');
});

test('共享樹：只有建立者或管理者能移除、改名', async () => {
  const { ornament } = await (await req(S.base, '/api/tree/ornaments', 'POST', ornamentBody(303))).json();
  assert.equal((await req(S.base, `/api/tree/ornaments/${ornament.id}`, 'DELETE', null, OTHER)).status, 403);
  assert.equal((await req(S.base, `/api/tree/ornaments/${ornament.id}`, 'PATCH', { name: '壞人改名' }, OTHER)).status, 403);
  assert.equal((await req(S.base, `/api/tree/ornaments/${ornament.id}`, 'PATCH', { name: '新名字' })).status, 200);
  assert.equal((await req(S.base, `/api/tree/ornaments/${ornament.id}`, 'DELETE')).status, 200);
  const { ornament: o2 } = await (await req(S.base, '/api/tree/ornaments', 'POST', ornamentBody(304))).json();
  const admin = await req(S.base, `/api/tree/ornaments/${o2.id}`, 'DELETE', null, OTHER, { 'X-Admin-Token': 'admin-secret' });
  assert.equal(admin.status, 200);
});

test('共享樹：拒絕不合法的位置與輪廓', async () => {
  const bad1 = await req(S.base, '/api/tree/ornaments', 'POST', ornamentBody(405, { placement: { hang: [99, 2, 0] } }));
  assert.equal(bad1.status, 400);
  const bad2 = await req(S.base, '/api/tree/ornaments', 'POST', ornamentBody(406, { contour: ['x'] }));
  assert.equal(bad2.status, 400);
});

test('共享樹：AI 模式用自己的任務模型，不能拿別人的任務', async () => {
  const job = await (await post(S.base, '/api/jobs', { image: BIG_PNG, idempotencyKey: 'tree-ai' })).json();
  for (let i = 0; i < 60; i++) {
    await new Promise((res) => setTimeout(res, 50));
    const st = await (await fetch(`${S.base}/api/jobs/${job.id}`, { headers: { 'X-Session-Id': SESSION } })).json();
    if (st.status === 'succeeded') break;
  }
  const stolen = await req(S.base, '/api/tree/ornaments', 'POST', ornamentBody(501, { mode: 'mock', jobId: job.id, cutout: undefined, contour: undefined }), OTHER);
  assert.equal(stolen.status, 404);
  const ok = await req(S.base, '/api/tree/ornaments', 'POST', ornamentBody(502, { mode: 'mock', jobId: job.id, cutout: undefined, contour: undefined }));
  assert.equal(ok.status, 201);
  const { ornament } = await ok.json();
  const glb = Buffer.from(await (await fetch(S.base + ornament.glbUrl)).arrayBuffer());
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
});

test('共享樹：伺服器重新啟動後資料仍在；since 參數可省流量', async () => {
  const cfg = makeCfg();
  const a = await start(cfg);
  const { ornament } = await (await req(a.base, '/api/tree/ornaments', 'POST', ornamentBody(601))).json();
  const v = (await (await req(a.base, '/api/tree', 'GET')).json()).version;
  a.stop();
  await new Promise((r) => setTimeout(r, 100));
  const b = await start(cfg);
  try {
    const list = await (await req(b.base, '/api/tree', 'GET', null, OTHER)).json();
    assert.ok(list.ornaments.some((o) => o.id === ornament.id));
    const same = await (await req(b.base, `/api/tree?since=${v}`, 'GET')).json();
    assert.equal(same.unchanged, true);
  } finally { b.stop(); }
});

test('共享樹：關閉時 API 回 404，前端會改用各自的樹', async () => {
  const s2 = await start(makeCfg({ sharedTree: false }));
  try {
    assert.equal((await req(s2.base, '/api/tree', 'GET')).status, 404);
    assert.equal((await (await fetch(s2.base + '/api/config')).json()).sharedTree, false);
  } finally { s2.stop(); }
});
