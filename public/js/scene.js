// @ts-check
// 3D 場景：渲染器、燈光、環境反射、背景聖誕燈光、雪地、飄雪、相機操作與點擊選取。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildTree, TREE, mulberry32 } from './tree.js';

const isMobile = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 600;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

/** 背景漸層 */
function gradientTexture() {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 256;
  const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#120c28');
  g.addColorStop(0.45, '#2b1b42');
  g.addColorStop(0.75, '#4a2a45');
  g.addColorStop(1, '#5a3440');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 柔和光點（散景）貼圖 */
function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.75)');
  g.addColorStop(0.6, 'rgba(255,255,255,0.18)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

/** 雪地貼圖（細微起伏） */
function snowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  ctx.fillStyle = '#e9eef8';
  ctx.fillRect(0, 0, 256, 256);
  const rnd = mulberry32(11);
  for (let i = 0; i < 2500; i++) {
    const v = 215 + rnd() * 40;
    ctx.fillStyle = `rgba(${v},${v + 4},${Math.min(255, v + 14)},0.5)`;
    ctx.beginPath(); ctx.arc(rnd() * 256, rnd() * 256, rnd() * 2.2, 0, 7); ctx.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 6);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * @param {HTMLCanvasElement} canvas
 */
export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.6 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const bgTex = gradientTexture();
  scene.background = bgTex;
  scene.fog = new THREE.Fog(0x2b1b42, 14, 34);

  // 環境反射（讓吊飾有自然的光澤反光）
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.55;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 80);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  // 可平移（右鍵／雙指）＋縮放對準游標，才能看清楚樹下方的吊飾
  controls.enablePan = true;
  controls.screenSpacePanning = true;
  controls.panSpeed = 0.8;
  controls.zoomToCursor = true;
  controls.minDistance = 1.2;
  controls.maxDistance = 12;
  controls.minPolarAngle = 0.35;
  controls.maxPolarAngle = Math.PI / 2 - 0.04;
  controls.rotateSpeed = isMobile ? 0.6 : 0.75;
  controls.zoomSpeed = 0.9;
  controls.target.set(0, TREE.height * 0.47, 0);

  // ---- 燈光 ----
  const hemi = new THREE.HemisphereLight(0xfff0d8, 0x24183a, 0.55);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffe1b8, 2.1);
  key.position.set(3.5, 7, 4.5);
  key.castShadow = true;
  key.shadow.mapSize.set(isMobile ? 1024 : 2048, isMobile ? 1024 : 2048);
  key.shadow.camera.left = -3; key.shadow.camera.right = 3;
  key.shadow.camera.top = 5.5; key.shadow.camera.bottom = -1;
  key.shadow.camera.near = 1; key.shadow.camera.far = 20;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 4;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x9fb6ff, 0.9);
  rim.position.set(-4, 3, -5);
  scene.add(rim);
  const warm = new THREE.PointLight(0xffa860, 6, 9, 1.8);
  warm.position.set(-2.4, 1.6, 2.2);
  scene.add(warm);
  const fill = new THREE.PointLight(0xffd6a0, 3, 8, 2);
  fill.position.set(2, 3.4, 2.6);
  scene.add(fill);

  // ---- 雪地 ----
  const snowTex = snowTexture();
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(16, 64),
    new THREE.MeshStandardMaterial({ map: snowTex, color: 0xc3cbe0, roughness: 0.92, metalness: 0 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  // 雪堆小丘
  const moundMat = new THREE.MeshStandardMaterial({ color: 0xeef2fb, roughness: 0.95 });
  const moundGeo = new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2);
  const rm = mulberry32(5);
  for (let i = 0; i < 9; i++) {
    const mound = new THREE.Mesh(moundGeo, moundMat);
    const a = rm() * Math.PI * 2, d = 2.6 + rm() * 4;
    mound.position.set(Math.cos(a) * d, -0.05, Math.sin(a) * d);
    mound.scale.set(0.6 + rm() * 0.9, 0.18 + rm() * 0.22, 0.6 + rm() * 0.9);
    mound.receiveShadow = true;
    scene.add(mound);
  }

  // ---- 聖誕樹 ----
  const tree = buildTree({ quality: isMobile ? 'low' : 'high' });
  scene.add(tree.group);

  const ornamentsGroup = new THREE.Group();
  ornamentsGroup.name = 'Ornaments';
  scene.add(ornamentsGroup);

  // ---- 背景聖誕燈光（散景） ----
  const glow = glowTexture();
  const bokehCount = isMobile ? 46 : 80;
  const bokehGeo = new THREE.BufferGeometry();
  const bp = new Float32Array(bokehCount * 3), bc = new Float32Array(bokehCount * 3), bphase = new Float32Array(bokehCount);
  const palette = [0xffc977, 0xff9a6b, 0xffe4b0, 0xff7a8a, 0xfff1d0];
  const rb = mulberry32(17);
  for (let i = 0; i < bokehCount; i++) {
    const a = rb() * Math.PI * 2, d = 13 + rb() * 9;
    bp.set([Math.cos(a) * d, 0.8 + rb() * 9, Math.sin(a) * d], i * 3);
    const col = new THREE.Color(palette[Math.floor(rb() * palette.length)]);
    bc.set([col.r, col.g, col.b], i * 3);
    bphase[i] = rb() * Math.PI * 2;
  }
  bokehGeo.setAttribute('position', new THREE.BufferAttribute(bp, 3));
  bokehGeo.setAttribute('color', new THREE.BufferAttribute(bc, 3));
  const bokehBase = bc.slice();
  const bokehMat = new THREE.PointsMaterial({
    size: isMobile ? 1.5 : 1.3, map: glow, vertexColors: true, transparent: true, opacity: 0.55,
    depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true, fog: false,
  });
  const bokeh = new THREE.Points(bokehGeo, bokehMat);
  scene.add(bokeh);

  // ---- 飄雪 ----
  const flakes = reducedMotion ? 120 : isMobile ? 380 : 700;
  const snowGeo = new THREE.BufferGeometry();
  const sp = new Float32Array(flakes * 3), sv = new Float32Array(flakes);
  const rs = mulberry32(23);
  for (let i = 0; i < flakes; i++) {
    sp.set([(rs() - 0.5) * 16, rs() * 9, (rs() - 0.5) * 16], i * 3);
    sv[i] = 0.18 + rs() * 0.3;
  }
  snowGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  const snowMat = new THREE.PointsMaterial({ size: 0.055, map: glow, color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false });
  const snow = new THREE.Points(snowGeo, snowMat);
  scene.add(snow);

  // ---- 相機與尺寸 ----
  function defaultCameraPosition() {
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    const dist = aspect < 0.8 ? 9.2 : aspect < 1.2 ? 8 : 7.2;
    return new THREE.Vector3(0, TREE.height * 0.58, dist);
  }
  camera.position.copy(defaultCameraPosition());

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // 直式螢幕：拉寬視角，確保整棵樹都看得到
    camera.fov = camera.aspect < 0.75 ? 50 : 40;
    camera.updateProjectionMatrix();
  }
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  /** @type {{ from: THREE.Vector3, to: THREE.Vector3, tFrom: THREE.Vector3, tTo: THREE.Vector3, t: number } | null} */
  let camTween = null;
  function resetView() {
    camTween = { from: camera.position.clone(), to: defaultCameraPosition(), tFrom: controls.target.clone(), tTo: new THREE.Vector3(0, TREE.height * 0.47, 0), t: 0 };
  }
  /** 讓鏡頭轉向某個吊飾 @param {THREE.Vector3} p */
  function focusOn(p) {
    const dir = new THREE.Vector3(p.x, 0, p.z).normalize();
    if (!Number.isFinite(dir.x) || dir.lengthSq() < 0.5) dir.set(0, 0, 1);
    // 對準吊飾本身的高度；目標點略低於吊飾，讓吊飾落在畫面中上方，不被底部按鈕遮住
    const target = new THREE.Vector3(p.x * 0.55, p.y - 0.12, p.z * 0.55);
    const dist = camera.aspect < 0.75 ? 3.4 : 2.8;
    const to = target.clone().addScaledVector(dir, dist);
    to.y = Math.max(0.35, p.y + 0.35);
    camTween = { from: camera.position.clone(), to, tFrom: controls.target.clone(), tTo: target, t: 0 };
  }
  /** 限制鏡頭不要飛離聖誕樹或鑽到地面下 */
  function clampView() {
    const t = controls.target;
    const r = Math.hypot(t.x, t.z), maxR = 1.3;
    if (r > maxR) { t.x *= maxR / r; t.z *= maxR / r; }
    t.y = THREE.MathUtils.clamp(t.y, 0.4, TREE.height - 0.1);
    if (camera.position.y < 0.25) camera.position.y = 0.25;
  }
  controls.addEventListener('start', () => { camTween = null; });

  // ---- 點擊選取（區分拖曳與點擊） ----
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  /** @type {((id: string) => void) | null} */
  let onPick = null;
  let down = { x: 0, y: 0, t: 0 };
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8 || performance.now() - down.t > 600) return;
    const id = pick(e.clientX, e.clientY);
    if (id && onPick) onPick(id);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || e.buttons) return;
    canvas.style.cursor = pick(e.clientX, e.clientY) ? 'pointer' : 'grab';
  });
  /** @param {number} cx @param {number} cy */
  function pick(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(ornamentsGroup.children, true);
    for (const h of hits) {
      let o = /** @type {THREE.Object3D | null} */ (h.object);
      while (o && !o.name.startsWith('ornament:')) o = o.parent;
      if (o) return o.name.slice('ornament:'.length);
    }
    return null;
  }

  // ---- 動畫迴圈 ----
  const clock = new THREE.Clock();
  /** @type {Set<(dt: number, t: number) => void>} */
  const tickers = new Set();
  let running = true;
  let frames = 0;
  function frame() {
    if (!running) return;
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    if (camTween) {
      camTween.t = Math.min(1, camTween.t + dt / 0.9);
      const e = 1 - Math.pow(1 - camTween.t, 3);
      camera.position.lerpVectors(camTween.from, camTween.to, e);
      controls.target.lerpVectors(camTween.tFrom, camTween.tTo, e);
      if (camTween.t >= 1) camTween = null;
    }
    controls.update();
    clampView();
    // 飄雪
    const pos = /** @type {THREE.BufferAttribute} */ (snowGeo.attributes.position);
    for (let i = 0; i < flakes; i++) {
      let y = pos.getY(i) - sv[i] * dt;
      if (y < 0) y = 9;
      pos.setY(i, y);
      pos.setX(i, pos.getX(i) + Math.sin(t * 0.6 + i) * 0.0015);
    }
    pos.needsUpdate = true;
    // 散景燈光柔和呼吸（不閃爍）
    const col = /** @type {THREE.BufferAttribute} */ (bokehGeo.attributes.color);
    for (let i = 0; i < bokehCount; i++) {
      const k = 0.7 + 0.3 * Math.sin(t * 0.5 + bphase[i]);
      col.setXYZ(i, bokehBase[i * 3] * k, bokehBase[i * 3 + 1] * k, bokehBase[i * 3 + 2] * k);
    }
    col.needsUpdate = true;
    for (const fn of tickers) fn(dt, t);
    renderer.render(scene, camera);
    frames++;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { running = false; } else if (!running) { running = true; clock.getDelta(); requestAnimationFrame(frame); }
  });

  renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); running = false; });
  renderer.domElement.addEventListener('webglcontextrestored', () => { running = true; requestAnimationFrame(frame); });

  return {
    renderer, scene, camera, controls, tree, ornamentsGroup, isMobile,
    resetView, focusOn,
    /** @param {(id: string) => void} fn */ setOnPick(fn) { onPick = fn; },
    /** @param {(dt: number, t: number) => void} fn */ addTicker(fn) { tickers.add(fn); return () => tickers.delete(fn); },
    get frames() { return frames; },
    info() { return { ...renderer.info.render, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }; },
  };
}

/**
 * 吊飾放大檢視用的小型 3D 視窗。
 * @param {HTMLCanvasElement} canvas @param {THREE.Object3D} source
 */
export function createDetailViewer(canvas, source) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.5;
  pmrem.dispose();
  scene.add(new THREE.HemisphereLight(0xfff0d8, 0x2a1a3a, 0.7));
  const d = new THREE.DirectionalLight(0xffe6c0, 1.4);
  d.position.set(2, 3, 4);
  scene.add(d);

  // 共用來源的幾何與材質（clone 不複製資源），關閉時不釋放共用資源
  const clone = source.clone(true);
  clone.position.set(0, 0, 0);
  clone.rotation.set(0, 0, 0);
  const box = new THREE.Box3().setFromObject(clone);
  const c = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3()).length();
  clone.position.sub(c);
  const holder = new THREE.Group();
  holder.add(clone);
  scene.add(holder);

  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
  camera.position.set(0, size * 0.25, size * 2.1);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 2.2;
  controls.minDistance = size * 0.9;
  controls.maxDistance = size * 4;

  let alive = true;
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();
  function loop() {
    if (!alive) return;
    controls.update();
    renderer.render(scene, camera);
    requestAnimationFrame(loop);
  }
  loop();
  return {
    dispose() {
      alive = false;
      ro.disconnect();
      controls.dispose();
      env.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
