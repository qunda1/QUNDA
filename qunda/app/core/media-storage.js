import { config } from '../config.js';
import { accessToken, api } from './net.js';

const encodeKey = key => String(key || '').split('/').map(encodeURIComponent).join('/');

async function uploadRequest(file, { key, scope, contentType, timeout, onProgress, token }) {
  let uploadData = file;
  if (file && typeof file.arrayBuffer === 'function') {
    try {
      const buffer = await file.arrayBuffer();
      if (buffer && buffer.byteLength > 0) {
        uploadData = buffer;
      }
    } catch (err) {
      console.warn('[media-storage] ArrayBuffer conversion fallback', err);
    }
  }

  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', config.media.uploadEndpoint, true);
    request.timeout = timeout;
    request.responseType = 'text';
    request.setRequestHeader('apikey', config.supabase.anonKey);
    request.setRequestHeader('Authorization', `Bearer ${token}`);
    request.setRequestHeader('Content-Type', contentType || 'application/octet-stream');
    request.setRequestHeader('X-Media-Key', encodeKey(key));
    request.setRequestHeader('X-Media-Scope', scope);
    request.upload.addEventListener('progress', event => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.min(100, Math.round(event.loaded / event.total * 100)));
      }
    });
    request.addEventListener('load', () => {
      let payload;
      try { payload = JSON.parse(request.responseText); } catch { payload = null; }
      if (request.status >= 200 && request.status < 300 && payload?.key) {
        resolve({ key: payload.key, path: payload.path || key, url: payload.url || '' });
        return;
      }
      const statusCode = request.status || 500;
      const errorCode = payload?.code || payload?.error || 'UPLOAD_FAILED';
      console.warn(`[media-storage] R2 upload failed (HTTP ${statusCode}, code: ${errorCode})`);
      reject(Object.assign(new Error(payload?.error || `Media upload failed (HTTP ${statusCode}).`), {
        statusCode,
        code: errorCode,
      }));
    }, { once: true });
    request.addEventListener('error', () => {
      console.warn(`[media-storage] R2 upload network error (HTTP ${request.status || 0})`);
      reject(Object.assign(new Error(`Network request failed during media upload (HTTP ${request.status || 0}).`), {
        statusCode: request.status || 0,
        code: 'NETWORK_ERROR',
      }));
    }, { once: true });
    request.addEventListener('timeout', () => reject(new Error('Media upload timed out.')), { once: true });
    request.addEventListener('abort', () => reject(Object.assign(new Error('Media upload was cancelled.'), { name: 'AbortError' })), { once: true });
    request.send(uploadData);
  });
}

export async function uploadMediaObject(file, {
  key,
  scope = 'public',
  contentType = file?.type || 'application/octet-stream',
  timeout = 180_000,
  onProgress,
} = {}) {
  if (!file || !key || !['public', 'private'].includes(scope)) {
    throw new Error('A media file, object key, and valid storage scope are required.');
  }
  const token = await accessToken();
  if (!token) throw new Error('A signed-in session is required to upload media.');
  return uploadRequest(file, { key, scope, contentType, timeout, onProgress, token });
}

export async function deleteMediaObjects(keys, { scope = 'public' } = {}) {
  const list = [...new Set((Array.isArray(keys) ? keys : [keys]).filter(key => typeof key === 'string' && key.trim()))];
  if (!list.length) return;
  if (!['public', 'private'].includes(scope)) throw new Error('Invalid media storage scope.');
  return api(config.media.deleteEndpoint, { method: 'POST', body: { keys: list, scope }, timeout: 20_000 });
}
