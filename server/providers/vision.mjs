// @ts-check
// AI 物品辨識（選用）：使用 Anthropic Messages API 的影像理解。
// 沒有 ANTHROPIC_API_KEY 時，前端會改用本機顏色分析並讓使用者自行命名。
import { fetchWithTimeout, upstreamError } from './http.mjs';
import { HttpError } from '../image.mjs';

const PROMPT = `You are helping turn a user's photo into a cute miniature Christmas-tree ornament.
Identify the single main object in the photo. Reply with ONLY a JSON object, no prose:
{"name_zh": "<繁體中文短名稱, max 8 chars>", "name_en": "<short English name>",
 "category": "<animal|food|drink|toy|clothing|plant|object|person|other>",
 "main_colors": ["#rrggbb", "#rrggbb", "#rrggbb"],
 "features": "<one sentence: shape, texture, proportions, the details that make it recognizable>",
 "prompt_3d": "<one English sentence describing it as a cute miniature collectible ornament that keeps its recognizable features>"}
If no clear object is visible, set category to "other" and name_zh to "神秘吊飾".`;

/**
 * @param {import('../env.mjs').AppConfig} cfg
 * @param {{ mime: string, buffer: Buffer }} image
 * @param {AbortSignal} [signal]
 */
export async function recognizeObject(cfg, image, signal) {
  if (!cfg.anthropicKey) throw new HttpError(503, 'NO_VISION', '未設定 ANTHROPIC_API_KEY，改用本機分析。');
  const res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal,
    timeoutMs: cfg.requestTimeoutMs,
    headers: {
      'x-api-key': cfg.anthropicKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: cfg.anthropicModel,
      max_tokens: 400,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: image.mime, data: image.buffer.toString('base64') } },
          { type: 'text', text: PROMPT },
        ],
      }],
    }),
  });
  if (!res.ok) throw await upstreamError(res, '物品辨識');
  const data = await res.json();
  const text = (data.content || []).map((/** @type {any} */ c) => c.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new HttpError(502, 'VISION_PARSE', '物品辨識結果無法解析。');
  /** @type {any} */
  let j;
  try { j = JSON.parse(m[0]); } catch { throw new HttpError(502, 'VISION_PARSE', '物品辨識結果無法解析。'); }
  const hex = (/** @type {unknown} */ c) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : null);
  return {
    nameZh: String(j.name_zh || '神秘吊飾').slice(0, 12),
    nameEn: String(j.name_en || '').slice(0, 40),
    category: String(j.category || 'other').slice(0, 20),
    colors: Array.isArray(j.main_colors) ? j.main_colors.map(hex).filter(Boolean).slice(0, 4) : [],
    features: String(j.features || '').slice(0, 300),
    prompt3d: String(j.prompt_3d || '').slice(0, 400),
    source: 'anthropic',
  };
}
