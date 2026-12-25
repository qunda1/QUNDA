import { authenticate, ApiError, isOwner } from './_lib/supa.js';
import { boundedUploadBody, mediaKey, mediaProxyUrl, publicMediaUrl, r2Bucket, ownedMediaKey } from './_lib/r2.js';

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const PUBLIC_TYPES = /^(?:image\/(?:jpeg|png|webp|gif|avif)|video\/(?:mp4|webm|quicktime|ogg)|audio\/(?:mpeg|mp4|ogg|webm|wav|aac)|application\/(?:pdf|msword|vnd\.openxmlformats-officedocument\.(?:wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|vnd\.ms-(?:excel|powerpoint))|text\/(?:plain|csv))$/i;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const sendError = (response, error) => {
  const status = error instanceof ApiError ? error.status : 503;
  if (!(error instanceof ApiError)) console.error('[media] R2 request failed', error);
  return response.status(status).json({ error: error instanceof ApiError ? error.message : 'Media service unavailable.' });
};

async function upload(request, response, ctx) {
  const length = Number(request.headers['content-length'] || 0);
  if (length > MAX_UPLOAD_BYTES) throw new ApiError(413, 'Media exceeds the 100 MB upload limit.');
  const contentType = String(request.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (!PUBLIC_TYPES.test(contentType)) throw new ApiError(415, 'This media type is not supported.');
  const scope = String(request.headers['x-media-scope'] || 'public').toLowerCase();
  if (!['public', 'private'].includes(scope)) throw new ApiError(400, 'Invalid media scope.');
  const key = mediaKey(request.headers['x-media-key']);
  const ownKey = ownedMediaKey(key, ctx.user.id, scope);
  const allowedOwnerContent = isOwner(ctx.user)
    && scope === 'public'
    && /^(?:uploads|news|leaders|arts|site-media|campaigns)\//i.test(key);
  if (!ownKey && !allowedOwnerContent) throw new ApiError(403, 'Not allowed to upload to this media path.');
  const configuredUrl = scope === 'public' ? publicMediaUrl(request, key) : '';
  const url = scope === 'public' ? (configuredUrl || mediaProxyUrl(key)) : '';
  const bucket = r2Bucket(request, scope === 'public' ? 'R2_BUCKET' : 'R2_PRIVATE_BUCKET');
  const body = await boundedUploadBody(request.rawBody, MAX_UPLOAD_BYTES, length);
  await bucket.put(key, body, {
    httpMetadata: { contentType, cacheControl: scope === 'public' ? 'public, max-age=31536000, immutable' : 'private, no-store' },
    customMetadata: { ownerId: ctx.user.id },
  });
  return response.status(201).json({
    key,
    path: key,
    url,
  });
}

async function remove(request, response, ctx) {
  const body = request.body && typeof request.body === 'object' ? request.body : {};
  const scope = String(body.scope || 'public').toLowerCase();
  const keys = [...new Set((Array.isArray(body.keys) ? body.keys : []).map(mediaKey))].slice(0, 20);
  if (!['public', 'private'].includes(scope) || !keys.length) throw new ApiError(400, 'Provide media keys and a valid scope.');
  if (!keys.every(key => ownedMediaKey(key, ctx.user.id, scope))) throw new ApiError(403, 'Not allowed to remove this media.');
  const bucket = r2Bucket(request, scope === 'public' ? 'R2_BUCKET' : 'R2_PRIVATE_BUCKET');
  await bucket.delete(keys);
  return response.status(200).json({ ok: true, removed: keys.length });
}

async function groupWalkie(request, response, ctx) {
  const query = request.query || {};
  const group = String(query.group || '');
  const sender = String(query.sender || '');
  const id = String(query.id || '');
  if (!UUID.test(group) || !UUID.test(sender) || !UUID.test(id)) throw new ApiError(400, 'Invalid group transmission.');
  let authorized = false;
  for (const [table, filters] of [
    ['mw_dm_group_members', `group_id=eq.${group}&user_id=eq.${ctx.user.id}`],
    ['group_members', `group_id=eq.${group}&user_id=eq.${ctx.user.id}`],
  ]) {
    try {
      const members = await ctx.rest(`${table}?select=role,join_status&${filters}&limit=1`);
      authorized = members.some(member => ['active', 'approved', ''].includes(String(member.join_status || '').toLowerCase())
        || ['admin', 'owner', 'co_admin'].includes(String(member.role || '').toLowerCase()));
      if (authorized) break;
    } catch (error) {
      if (![400, 403, 404].includes(error.status)) throw error;
    }
  }
  if (!authorized) {
    for (const [table, column] of [
      ['mw_dm_groups', 'created_by'], ['groups', 'created_by'], ['groups', 'creator_id'],
      ['groups', 'owner_id'], ['groups', 'user_id'],
    ]) {
      try {
        const groups = await ctx.rest(`${table}?select=${column}&id=eq.${group}&limit=1`);
        authorized = groups.some(item => item[column] === ctx.user.id);
        if (authorized) break;
      } catch (error) {
        if (![400, 403, 404].includes(error.status)) throw error;
      }
    }
  }
  if (!authorized) throw new ApiError(403, 'You are not a member of this group.');
  const transmission = await ctx.rest(
    `mw_dm_group_messages?select=id,media_metadata&group_id=eq.${group}&sender_id=eq.${sender}&id=eq.${id}&limit=1`,
  );
  if (!transmission?.some(row => row.media_metadata?.storage_path === `${group}/${sender}/${id}`)) {
    throw new ApiError(404, 'This group transmission is unavailable.');
  }
  const key = `mw-group-walkie/${group}/${sender}/${id}`;
  const object = await r2Bucket(request, 'R2_PRIVATE_BUCKET').get(key);
  if (!object) throw new ApiError(404, 'This group transmission is unavailable.');
  const bytes = await object.arrayBuffer();
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Content-Type', object.httpMetadata?.contentType || 'audio/webm');
  response.setHeader('Content-Length', String(bytes.byteLength));
  response.setHeader('X-Content-Type-Options', 'nosniff');
  return response.status(200).send(Buffer.from(bytes));
}

export default async function handler(request, response) {
  const action = String(request.query?.action || '').toLowerCase();
  if (!['POST', 'GET'].includes(request.method)) return response.status(405).json({ error: 'Method not allowed.' });
  if (action === 'redirect' && request.method === 'GET') {
    try {
      const key = mediaKey(request.query?.key);
      if (/^(?:mw-dm-ephemeral|mw-group-walkie|mw-documents)\//i.test(key)) throw new ApiError(404, 'Media not found.');
      const url = publicMediaUrl(request, key);
      if (url) return response.redirect(302, url);
      const bucket = r2Bucket(request, 'R2_BUCKET');
      const object = await bucket.get(key);
      if (!object) throw new ApiError(404, 'Media not found.');
      const bytes = await object.arrayBuffer();
      response.setHeader('Content-Type', object.httpMetadata?.contentType || 'application/octet-stream');
      response.setHeader('Content-Length', String(bytes.byteLength));
      response.setHeader('Cache-Control', object.httpMetadata?.cacheControl || 'public, max-age=3600');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      return response.status(200).send(Buffer.from(bytes));
    } catch (error) {
      return sendError(response, error);
    }
  }
  const ctx = await authenticate(request, response);
  if (!ctx) return;
  try {
    if (action === 'upload' && request.method === 'POST') return await upload(request, response, ctx);
    if (action === 'delete' && request.method === 'POST') return await remove(request, response, ctx);
    if (action === 'group-walkie' && request.method === 'GET') return await groupWalkie(request, response, ctx);
    throw new ApiError(400, 'Unsupported media action.');
  } catch (error) {
    return sendError(response, error);
  }
}
