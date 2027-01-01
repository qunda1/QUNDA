import { ApiError } from './supa.js';

export function r2Bucket(request, name = 'R2_BUCKET') {
  const primaryName = ['R2_BUCKET', 'R2_PRIVATE_BUCKET', 'R2_RECORDINGS_BUCKET', 'R2_RELEASES_BUCKET'].includes(name) ? name : 'R2_BUCKET';
  const bucket = request?.env?.[primaryName];

  if (!bucket || typeof bucket.put !== 'function' || typeof bucket.get !== 'function' || typeof bucket.delete !== 'function') {
    const method = (request?.method || 'GET').toUpperCase();
    const isRead = method === 'GET' || method === 'HEAD';
    console.warn(`[r2] Missing Cloudflare R2 binding: ${primaryName} (${method})`);
    if (isRead) {
      return {
        get: async () => null,
        put: async () => { throw new ApiError(503, `R2 bucket binding ${primaryName} is not configured.`); },
        delete: async () => {},
        list: async () => ({ objects: [] }),
      };
    }
    throw new ApiError(503, `R2 bucket binding ${primaryName} is not configured.`);
  }
  return bucket;
}

export function publicMediaUrl(request, key) {
  const base = String(request?.env?.MEDIA_URL || process.env.MEDIA_URL || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  let address;
  try { address = new URL(base); }
  catch { throw new ApiError(503, 'MEDIA_URL is not a valid HTTPS URL.'); }
  if (address.protocol !== 'https:' || address.username || address.password || address.search || address.hash) {
    throw new ApiError(503, 'MEDIA_URL must be a public HTTPS URL without credentials, query, or fragment.');
  }
  return `${address.href.replace(/\/+$/, '')}/${String(key).split('/').map(encodeURIComponent).join('/')}`;
}

export function publicMediaKey(request, value) {
  const source = String(value || '').trim().replace(/^(?:\.\/)+/, '');
  if (!source) return '';
  if (/^\/api\/milkyway-media\b/i.test(source) || /^https?:\/\/[^/]+\/api\/milkyway-media\b/i.test(source)) {
    try {
      const address = new URL(source, 'https://www.masiyatunda.net');
      const proxyKey = address.searchParams.get('key');
      if (address.searchParams.get('action') === 'redirect' && proxyKey) return mediaKey(proxyKey);
    } catch { return ''; }
  }
  let path = source;
  if (/^https?:\/\//i.test(source)) {
    let address;
    try { address = new URL(source); } catch { return ''; }
    const legacy = address.pathname.match(/\/storage\/v1\/object\/(?:public|sign)\/portfolio\/(.+)$/i);
    if (legacy) path = legacy[1];
    else {
      const baseValue = String(request?.env?.MEDIA_URL || process.env.MEDIA_URL || '').trim().replace(/\/+$/, '');
      if (!baseValue) return '';
      const base = new URL(baseValue);
      const basePath = base.pathname.replace(/\/+$/, '');
      if (address.origin !== base.origin || !address.pathname.startsWith(`${basePath}/`)) return '';
      path = address.pathname.slice(basePath.length + 1);
    }
  }
  path = path.split(/([?#])/, 1)[0].replace(/^\/+/, '');
  if (path.startsWith('portfolio/')) path = path.slice('portfolio/'.length);
  try { return mediaKey(path); } catch { return ''; }
}

export function mediaKey(value) {
  let key;
  try {
    key = String(value || '').split('/').map(segment => decodeURIComponent(segment)).join('/');
  } catch {
    throw new ApiError(400, 'Invalid media key.');
  }
  if (!key || key.length > 700 || key.startsWith('/') || key.includes('\\')
    || key.split('/').some(segment => !segment || segment === '.' || segment === '..' || /[\u0000-\u001f\u007f]/.test(segment))) {
    throw new ApiError(400, 'Invalid media key.');
  }
  return key;
}

export function ownedMediaKey(key, userId, scope) {
  const ownerPrefix = `milkyway/${userId}/`;
  if (scope === 'public') return key.startsWith(ownerPrefix) && key.length > ownerPrefix.length;
  if (key.startsWith(`mw-dm-ephemeral/${userId}/`)) return true;
  const walkie = /^mw-group-walkie\/([a-f0-9-]{36})\/([a-f0-9-]{36})\/([a-f0-9-]{36})$/i.exec(key);
  return Boolean(walkie && walkie[2].toLowerCase() === String(userId).toLowerCase());
}

export function boundedBody(body, maxBytes) {
  if (!body || typeof body.getReader !== 'function') {
    throw new ApiError(400, 'A streamed media file is required.');
  }
  const reader = body.getReader();
  let length = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) { controller.close(); return; }
        length += value.byteLength;
        if (length > maxBytes) {
          await reader.cancel('Upload exceeds the file size limit.');
          controller.error(new ApiError(413, 'Media exceeds the upload size limit.'));
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}

// Cloudflare R2Bucket.put() requires a body with a known byte length (Uint8Array / ArrayBuffer / FixedLengthStream).
export async function boundedUploadBody(body, maxBytes, declaredLength = 0) {
  if (!body || typeof body.getReader !== 'function') {
    throw new ApiError(400, 'A streamed media file is required.');
  }
  const STREAM_THRESHOLD = 25 * 1024 * 1024;
  if (Number.isInteger(declaredLength) && declaredLength > STREAM_THRESHOLD && declaredLength <= maxBytes
    && typeof globalThis.FixedLengthStream === 'function') {
    const fixed = new globalThis.FixedLengthStream(declaredLength);
    boundedBody(body, maxBytes).pipeTo(fixed.writable).catch(() => {});
    return fixed.readable;
  }
  const reader = body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      length += chunk.byteLength;
      if (length > maxBytes) {
        await reader.cancel('Upload exceeds the file size limit.');
        throw new ApiError(413, 'Media exceeds the upload size limit.');
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock?.();
  }
  if (!length) throw new ApiError(400, 'Media file is empty.');
  const combined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export function mediaProxyUrl(key) {
  return `/api/milkyway-media?action=redirect&key=${encodeURIComponent(key)}`;
}
