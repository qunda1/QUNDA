// Cloudflare Pages Function: serves every api/<name>.js handler at /api/<name>, exactly like server.js does on Render.
// A directory middleware runs for every request under /api/, so one file covers all endpoints.
// Passes Cloudflare bindings to each handler; nodejs_compat provides Buffer and node:crypto.
import { runApi } from '../../api/_lib/fetch-adapter.js';

const ALLOWED_HEADERS = [
  'accept', 'apikey', 'authorization', 'content-type', 'x-media-key', 'x-media-scope', 'x-requested-with',
].join(', ');

function isAllowedOrigin(origin) {
  if (!origin) return true;
  const lower = origin.toLowerCase();
  return lower === 'https://localhost'
    || lower === 'http://localhost'
    || lower === 'capacitor://localhost'
    || lower === 'app://localhost'
    || lower === 'https://www.masiyatunda.net'
    || lower === 'https://masiyatunda.net'
    || lower === 'https://milkyway-project.pages.dev'
    || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(lower);
}

function corsResponse(response, origin) {
  const headers = new Headers(response.headers);
  const allowOrigin = origin && isAllowedOrigin(origin) ? origin : '*';
  headers.set('Access-Control-Allow-Origin', allowOrigin);
  headers.set('Access-Control-Allow-Methods', 'GET, HEAD, POST, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', ALLOWED_HEADERS);
  headers.set('Access-Control-Max-Age', '86400');
  headers.append('Vary', 'Origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export const onRequest = async ({ request, env }) => {
  const origin = request.headers.get('Origin') || '';
  if (request.method === 'OPTIONS') {
    if (origin && !isAllowedOrigin(origin)) {
      return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
    }
    return corsResponse(new Response(null, { status: 204 }), origin || '*');
  }
  const name = decodeURIComponent(new URL(request.url).pathname.replace(/^\/api\/?/, '').split('/')[0] || '');
  const response = await runApi(name, request, env);
  return corsResponse(response, origin || '*');
};
