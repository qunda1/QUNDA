// Cloudflare Pages Function: serves every api/<name>.js handler at /api/<name>, exactly like server.js does on Render.
// A directory middleware runs for every request under /api/, so one file covers all endpoints.
// Passes Cloudflare bindings to each handler; nodejs_compat provides Buffer and node:crypto.
import { runApi } from '../../api/_lib/fetch-adapter.js';

const NATIVE_ORIGINS = new Set([
  'https://localhost', 'http://localhost', 'capacitor://localhost', 'https://www.masiyatunda.net', 'https://masiyatunda.net',
]);
const ALLOWED_HEADERS = new Set([
  'accept', 'apikey', 'authorization', 'content-type', 'x-media-key', 'x-media-scope', 'x-requested-with',
]);

function corsResponse(response, origin) {
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Methods', 'GET, HEAD, POST, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', [...ALLOWED_HEADERS].join(', '));
  headers.set('Access-Control-Max-Age', '600');
  headers.append('Vary', 'Origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export const onRequest = async ({ request, env }) => {
  const origin = request.headers.get('Origin') || '';
  if (NATIVE_ORIGINS.has(origin) && request.method === 'OPTIONS') {
    const requestedHeaders = (request.headers.get('Access-Control-Request-Headers') || '')
      .split(',').map(header => header.trim().toLowerCase()).filter(Boolean);
    if (requestedHeaders.some(header => !ALLOWED_HEADERS.has(header))) {
      return new Response(null, { status: 403, headers: { 'Vary': 'Origin' } });
    }
    return corsResponse(new Response(null, { status: 204 }), origin);
  }
  const name = decodeURIComponent(new URL(request.url).pathname.replace(/^\/api\/?/, '').split('/')[0] || '');
  const response = await runApi(name, request, env);
  return NATIVE_ORIGINS.has(origin) ? corsResponse(response, origin) : response;
};
