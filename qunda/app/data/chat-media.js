// DM audio/video/image storage plus the authenticated one-view stream endpoint.
import { config } from '../config.js';
import { accessToken, api, auth } from '../core/net.js';
import { identifyMediaFile } from '../core/media-files.js';
import { optimizeVideo } from '../core/media-optimizer.js';
import { deleteMediaObjects, uploadMediaObject } from '../core/media-storage.js';

const extension = name => String(name || '').split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'bin';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const WALKIE_TYPES = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/wav']);

export async function uploadChatMedia(file, { id, viewOnce = false } = {}) {
  if (!auth.userId || !file || !id) throw new Error('Sign in and select a media file first.');
  const info = await identifyMediaFile(file);
  if (!['image', 'video', 'audio'].includes(info.kind) || !info.type) throw new Error('Choose a supported image, video or audio file.');
  let uploadFile = file;
  if (info.kind === 'video') {
    uploadFile = await optimizeVideo(file);
    if (uploadFile.size > 100 * 1024 * 1024) {
      throw new Error('Video exceeds the 100 MB maximum (104,857,600 bytes). Try a shorter or lower-resolution video.');
    }
  }
  const safeName = String(file.name || `${info.kind}.${info.extension}`).replace(/[^a-zA-Z0-9._-]/g, '-').slice(-80);
  const bucket = viewOnce ? 'mw-dm-ephemeral' : 'portfolio';
  const path = viewOnce
    ? `${auth.userId}/${id}.${extension(info.extension || safeName)}`
    : `milkyway/${auth.userId}/dm/${id}-${safeName}`;
  const key = viewOnce ? `${bucket}/${path}` : path;
  const result = await uploadMediaObject(uploadFile, {
    key, scope: viewOnce ? 'private' : 'public', contentType: info.type,
  });
  const url = viewOnce ? '' : result.url;
  if (!viewOnce && !url) {
    await deleteMediaObjects([path]).catch(error => console.warn('[dm-media] failed to remove unlinked upload', error));
    throw new Error('Media storage did not return a URL.');
  }
  return { id, bucket, path, url: url || '', mediaType: info.type, messageType: info.kind };
}

export async function removeChatMedia(media) {
  if (!media?.bucket || !media?.path) return;
  const privateObject = media.bucket === 'mw-dm-ephemeral';
  const key = privateObject ? `${media.bucket}/${media.path}` : media.path;
  await deleteMediaObjects([key], { scope: privateObject ? 'private' : 'public' });
}

export async function uploadGroupWalkieMedia(group, file, id) {
  if (!auth.userId || !UUID.test(String(group || '')) || !UUID.test(String(id || '')) || !file) {
    throw new Error('Sign in and select a group before sending a transmission.');
  }
  const info = await identifyMediaFile(file);
  const mediaType = String(info.type || file.type || '').split(';', 1)[0].trim().toLowerCase();
  if (info.kind !== 'audio' || !WALKIE_TYPES.has(mediaType)) {
    throw new Error('Choose a supported audio recording.');
  }
  const path = `${group}/${auth.userId}/${id}`;
  await uploadMediaObject(file, {
    key: `mw-group-walkie/${path}`, scope: 'private', contentType: mediaType,
  });
  return { path, mediaType };
}

export async function downloadGroupWalkieMedia(path) {
  const [group, sender, id] = String(path || '').split('/');
  if (!UUID.test(group || '') || !UUID.test(sender || '') || !UUID.test(id || '')) {
    throw new Error('Invalid group transmission.');
  }
  const token = await accessToken();
  if (!token) throw new Error('Sign in first.');
  const query = new URLSearchParams({ action: 'group-walkie', group, sender, id });
  const response = await fetch(`${config.api.media}?${query}`, {
    headers: { apikey: config.supabase.anonKey, Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || 'Could not load this group transmission.');
  }
  return response.blob();
}

export async function removeGroupWalkieMedia(path) {
  if (!path) return;
  await deleteMediaObjects([`mw-group-walkie/${path}`], { scope: 'private' });
}

export async function sendViewOnce(options) {
  const data = await api(`${config.api.message}?action=send-once`, { method: 'POST', body: options, timeout: 20000 });
  return data?.message;
}

export async function consumeViewOnce(id, group = '') {
  const token = await accessToken();
  if (!token) throw new Error('Sign in first.');
  const response = await fetch(config.api.message + '?action=consume-once', {
    method: 'POST',
    headers: {
      Accept: 'application/json, image/*, video/*, audio/*',
      'Content-Type': 'application/json',
      apikey: config.supabase.anonKey,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ id, group: group || '' }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || 'This view-once message is no longer available.');
  }
  if ((response.headers.get('content-type') || '').includes('application/json')) {
    const data = await response.json();
    return { body: String(data?.body || ''), mediaType: '', metadata: {} };
  }
  const blob = await response.blob();
  return {
    blob,
    mediaType: response.headers.get('content-type') || blob.type || 'application/octet-stream',
    metadata: {},
  };
}
