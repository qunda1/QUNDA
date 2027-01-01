const CANONICAL_HOST = 'www.masiyatunda.net';
const NON_CANONICAL_HOSTS = new Set(['masiyatunda.net']);
const BLOCKED_HOSTS = new Set(['masiyatunda.com', 'www.masiyatunda.com', 'exploreonlineresult.com', 'www.exploreonlineresult.com']);

export function onRequest({ request, next }) {
  const url = new URL(request.url);
  if (BLOCKED_HOSTS.has(url.hostname.toLowerCase())) {
    return new Response('Blocked.', { status: 404 });
  }
  if (!NON_CANONICAL_HOSTS.has(url.hostname.toLowerCase())) return next();
  if (url.pathname === '/.well-known/assetlinks.json') return next();
  url.hostname = CANONICAL_HOST;
  return Response.redirect(url, 308);
}
