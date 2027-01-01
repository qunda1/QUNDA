const CANONICAL_HOST = 'www.masiyatunda.net';
const NON_CANONICAL_HOSTS = new Set(['masiyatunda.net']);

export function onRequest({ request, next }) {
  const url = new URL(request.url);
  if (!NON_CANONICAL_HOSTS.has(url.hostname.toLowerCase())) return next();
  if (url.pathname === '/.well-known/assetlinks.json') return next();
  url.hostname = CANONICAL_HOST;
  url.protocol = 'https:';
  return Response.redirect(url, 308);
}
