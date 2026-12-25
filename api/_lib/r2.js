import { ApiError } from './supa.js';

export function r2Bucket(request, name = 'R2_BUCKET') {
  const primaryName = name === 'R2_PRIVATE_BUCKET' ? 'R2_PRIVATE_BUCKET' : 'R2_BUCKET';
  const bucket = request?.env?.[primaryName] || request?.env?.[primaryName === 'R2_PRIVATE_BUCKET' ? 'R2_BUCKET' : 'R2_PRIVATE_BUCKET'];

  if (!bucket || typeof bucket.put !== 'function' || typeof bucket.get !== 'function' || typeof bucket.delete !== 'function') {
    const method = (request?.method || 'GET').toUpperCase();
    const isRead = method === 'GET' || method === 'HEAD';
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
      if (address.origin !== base.origin || !address.pathname.startsWith(`${base.pathname.replace(/\/+$/, '').length + 1}`)) return '';
      path = address.pathname.slice(base.pathname.replace(/\/+$/, '').length + 1);
    }
  }
  path = path.split(/[?#]/, 1)[0].replace(/^\/+/, '');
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
