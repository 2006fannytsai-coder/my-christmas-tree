// @ts-check
// 極簡 .env 載入器（不需安裝 dotenv）。已存在的系統環境變數優先。
import fs from 'node:fs';
import path from 'node:path';

/** @param {string} file */
export function loadEnvFile(file) {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

/** @param {string} root */
export function loadConfig(root) {
  loadEnvFile(path.join(root, '.env'));
  const env = process.env;
  const num = (/** @type {string|undefined} */ v, /** @type {number} */ d) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  /** @type {'meshy'|'fal'|'mock'|'none'} */
  let provider = 'none';
  const wanted = (env.IMAGE3D_PROVIDER || 'auto').toLowerCase();
  if (wanted === 'mock' || process.argv.includes('--mock')) provider = 'mock';
  else if (wanted === 'meshy' && env.MESHY_API_KEY) provider = 'meshy';
  else if (wanted === 'fal' && env.FAL_KEY) provider = 'fal';
  else if (wanted === 'auto') {
    if (env.MESHY_API_KEY) provider = 'meshy';
    else if (env.FAL_KEY) provider = 'fal';
  }
  return {
    port: num(env.PORT, 5173),
    host: env.HOST || '127.0.0.1',
    provider,
    meshyKey: env.MESHY_API_KEY || '',
    meshyModel: env.MESHY_AI_MODEL || 'latest',
    meshyPolycount: num(env.MESHY_TARGET_POLYCOUNT, 12000),
    falKey: env.FAL_KEY || '',
    falModel: env.FAL_MODEL || 'fal-ai/hunyuan3d/v2/mini',
    anthropicKey: env.ANTHROPIC_API_KEY || '',
    anthropicModel: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    maxImageBytes: num(env.MAX_IMAGE_MB, 8) * 1024 * 1024,
    maxModelBytes: num(env.MAX_MODEL_MB, 25) * 1024 * 1024,
    jobTimeoutMs: num(env.JOB_TIMEOUT_SEC, 420) * 1000,
    requestTimeoutMs: num(env.REQUEST_TIMEOUT_SEC, 45) * 1000,
    pollIntervalMs: num(env.POLL_INTERVAL_MS, 4000),
    jobsPerHour: num(env.JOBS_PER_HOUR, 20),
    mockDelayMs: num(env.MOCK_DELAY_MS, 1200),
    dataDir: env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.join(root, 'data'),
    sharedTree: (env.SHARED_TREE || 'off').toLowerCase() === 'on',
    maxOrnaments: num(env.MAX_ORNAMENTS, 300),
    ornamentsPerHour: num(env.ORNAMENTS_PER_HOUR, 30),
    adminToken: env.ADMIN_TOKEN || '',
    publicDir: path.join(root, 'public'),
  };
}

/** @typedef {ReturnType<typeof loadConfig>} AppConfig */
