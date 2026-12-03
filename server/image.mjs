// @ts-check
// 驗證上傳照片：只接受 data URL，檢查實際檔頭（magic bytes），不信任宣告的 MIME。

export class HttpError extends Error {
  /** @param {number} status @param {string} code @param {string} message */
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    /** @type {string|undefined} */
    this.detail = undefined;
  }
}

/** @param {Buffer} buf */
export function sniffImageType(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * @param {unknown} dataUrl
 * @param {number} maxBytes
 * @returns {{ mime: string, buffer: Buffer, dataUrl: string }}
 */
export function parseImageDataUrl(dataUrl, maxBytes) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    throw new HttpError(400, 'BAD_IMAGE', '照片格式不正確，請重新選擇照片。');
  }
  const comma = dataUrl.indexOf(',');
  if (comma < 0 || !dataUrl.slice(0, comma).endsWith(';base64')) {
    throw new HttpError(400, 'BAD_IMAGE', '照片資料不完整。');
  }
  const b64 = dataUrl.slice(comma + 1);
  if (b64.length > Math.ceil(maxBytes / 3) * 4 + 8) {
    throw new HttpError(413, 'IMAGE_TOO_LARGE', `照片太大（上限 ${Math.round(maxBytes / 1048576)} MB）。`);
  }
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length > maxBytes) {
    throw new HttpError(413, 'IMAGE_TOO_LARGE', `照片太大（上限 ${Math.round(maxBytes / 1048576)} MB）。`);
  }
  const mime = sniffImageType(buffer);
  if (!mime) {
    throw new HttpError(415, 'UNSUPPORTED_IMAGE', '只支援 JPG、PNG、WebP（HEIC 會在瀏覽器端先轉成 JPG）。');
  }
  return { mime, buffer, dataUrl: `data:${mime};base64,${b64}` };
}
