// Builds the static site for Cloudflare Pages into dist/. Mirrors what server.js exposes: only public web assets,
// never SQL, notes, sources, tooling, or binary APKs. The /api routes are served by functions/api/_middleware.js.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
const blocked = /\.(sql|bak|md|txt|map|gradle|java|ts|apk|idsig)$/i;
const maxBytes = 25 * 1024 * 1024; // Cloudflare Pages per-file limit

const configuredSupabaseUrl = process.env.VITE_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || '';
const configuredSupabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY?.trim() || '';
const configuredMediaUrl = process.env.MEDIA_URL?.trim() || process.env.VITE_MEDIA_URL?.trim() || '';
const configuredR2Bucket = process.env.R2_BUCKET?.trim() || process.env.VITE_R2_BUCKET?.trim() || '';
const configuredQundaReleaseBaseUrl = process.env.QUNDA_RELEASE_BASE_URL?.trim() || '';
const configuredApkDownloadUrl = process.env.APK_DOWNLOAD_URL?.trim() || '';
let buildSupabaseUrl = '';

const buildId = String(process.env.CF_PAGES_COMMIT_SHA || process.env.BUILD_VERSION || Date.now().toString(36))
  .trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80);

if (!buildId) throw new Error('Could not determine a valid deployment version.');

if (configuredMediaUrl) {
  let address;
  try { address = new URL(configuredMediaUrl); }
  catch { throw new Error('MEDIA_URL must be a public HTTPS URL.'); }
  if (address.protocol !== 'https:' || !address.hostname || address.username || address.password || address.search || address.hash) {
    throw new Error('MEDIA_URL must be a public HTTPS URL without credentials, query, or fragment.');
  }
}

if (configuredSupabaseUrl) {
  let address;
  try { address = new URL(configuredSupabaseUrl); }
  catch { throw new Error('Invalid VITE_SUPABASE_URL or SUPABASE_URL; provide a plain HTTPS origin.'); }
  if (address.protocol !== 'https:' || !address.hostname || address.username || address.password || address.pathname !== '/' || address.search || address.hash) {
    throw new Error('Invalid VITE_SUPABASE_URL or SUPABASE_URL; expected an HTTPS origin.');
  }
  buildSupabaseUrl = address.origin;
}

if (configuredApkDownloadUrl && configuredQundaReleaseBaseUrl) {
  throw new Error('Configure only one APK source: APK_DOWNLOAD_URL or QUNDA_RELEASE_BASE_URL.');
}

let stableApkUrl = 'https://qunda-releases.r2.dev/QUNDA.apk';
if (configuredApkDownloadUrl) {
  let apkAddress;
  try { apkAddress = new URL(configuredApkDownloadUrl); }
  catch { throw new Error('APK_DOWNLOAD_URL must be a valid HTTPS URL.'); }
  if (apkAddress.protocol !== 'https:' || !apkAddress.hostname || /(?:^|\.)masiyatunda\.com$/i.test(apkAddress.hostname)) {
    throw new Error('APK_DOWNLOAD_URL must be a public HTTPS R2 URL (never http:// or masiyatunda.com).');
  }
  stableApkUrl = apkAddress.href;
} else if (configuredQundaReleaseBaseUrl) {
  let releaseBase;
  try { releaseBase = new URL(configuredQundaReleaseBaseUrl); }
  catch { throw new Error('QUNDA_RELEASE_BASE_URL must be a valid HTTPS URL.'); }
  if (releaseBase.protocol !== 'https:' || !releaseBase.hostname || /(?:^|\.)masiyatunda\.com$/i.test(releaseBase.hostname)) {
    throw new Error('QUNDA_RELEASE_BASE_URL must be a public HTTPS R2 URL (never http:// or masiyatunda.com).');
  }
  if (!releaseBase.pathname.endsWith('/')) releaseBase.pathname += '/';
  stableApkUrl = new URL('QUNDA.apk', releaseBase).href;
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const sourceDownloads = join(root, 'qunda', 'download');
const filter = source => {
  if (blocked.test(source)) return false;
  const baseName = source.split(sep).pop().toLowerCase();
  if (baseName.startsWith('safi-je-tengeza') || baseName.startsWith('tengeneza-background') || baseName.startsWith('usiiandike-app')) return false;
  const downloadsPath = `${sourceDownloads}${sep}`;
  const lowerSource = source.toLowerCase();
  if (lowerSource.startsWith(downloadsPath.toLowerCase()) && lowerSource.endsWith('.apk')) return false;
  const info = statSync(source);
  if (info.isFile() && info.size > maxBytes) { console.warn(`Skipped ${source} (over 25 MB).`); return false; }
  return true;
};

for (const file of ['index.html', 'sw.js', 'sw-cache.js', 'manifest.webmanifest', 'placeholder.svg', 'masiyatunda-modern.css', 'site-appearance.css', 'site-appearance.js', 'careers.html', 'media.html', 'sanaa.html', 'admin.html', 'privacy.html', 'account-deletion.html', 'qunda-apk.html', 'robots.txt', 'sitemap.xml', 'gallary -ico.png']) {
  if (existsSync(join(root, file))) cpSync(join(root, file), join(out, file));
}
for (const file of ['masiyatunda-modern.css', 'site-appearance.css', 'site-appearance.js']) {
  if (!existsSync(join(out, file))) throw new Error(`The root website asset was not copied into the Cloudflare build: ${file}`);
}

const rootHomepage = readFileSync(join(out, 'index.html'), 'utf8');
if (/<(?:link|script)\b[^>]*(?:href|src)=["']\/qunda\/[^"']+\.(?:css|js)(?:\?[^"']*)?["']/i.test(rootHomepage)) {
  throw new Error('The root website must not load QUNDA application CSS or JavaScript.');
}
if ((rootHomepage.match(/<a\b[^>]*href=["']\/qunda\/["']/gi) || []).length !== 1) {
  throw new Error('The root website must contain exactly one QUNDA app link.');
}
if (existsSync(join(root, '.well-known'))) cpSync(join(root, '.well-known'), join(out, '.well-known'), { recursive: true });
for (const folder of ['img', 'slides', 'qunda', 'functions']) {
  if (existsSync(join(root, folder))) cpSync(join(root, folder), join(out, folder), { recursive: true, filter });
}

const qundaAppAssets = [
  'qunda/index.html',
  'qunda/sw.js',
  'qunda/manifest.json',
  'qunda/app/app.css',
  'qunda/app/brand-scenes.css',
  'qunda/app/main.js',
  'qunda/app/core/video-watermark.js',
  'qunda/assets/qunda_watermark.png',
  'img/47261.webp',
  'qunda/brand/qunda-icon.webp',
  'qunda/brand/qunda-lockup.webp',
];
for (const file of qundaAppAssets) {
  if (!existsSync(join(out, file)) || !statSync(join(out, file)).isFile()) {
    throw new Error(`QUNDA app shell asset is missing from the Cloudflare build: ${file}`);
  }
}

const qundaHtml = readFileSync(join(out, 'qunda', 'index.html'), 'utf8');
for (const asset of ['app/app.css', 'app/brand-scenes.css', 'app/main.js', 'manifest.json']) {
  if (!qundaHtml.includes(asset)) throw new Error(`QUNDA app shell does not reference its expected asset: ${asset}`);
}

const appVersion = { buildId, updatedAt: new Date().toISOString() };
writeFileSync(join(out, 'qunda', 'app', 'app-version.json'), `${JSON.stringify(appVersion, null, 2)}\n`);

{
  const appIndex = join(out, 'qunda', 'index.html');
  const html = readFileSync(appIndex, 'utf8');
  const config = JSON.stringify(buildSupabaseUrl).replace(/</g, '\\u003c');
  const anonKey = JSON.stringify(configuredSupabaseAnonKey).replace(/</g, '\\u003c');
  const deployment = JSON.stringify(buildId).replace(/</g, '\\u003c');
  const supabaseOverrides = [
    ...(buildSupabaseUrl ? [`url:${config}`] : []),
    ...(configuredSupabaseAnonKey ? [`anonKey:${anonKey}`] : []),
  ];
  const supabaseConfig = supabaseOverrides.length
    ? `supabase:{...((window.MW_CONFIG||{}).supabase||{}),${supabaseOverrides.join(',')}},`
    : '';
  const mediaOverrides = [
    ...(configuredMediaUrl ? [`url:${JSON.stringify(configuredMediaUrl)}`] : []),
    ...(configuredR2Bucket ? [`bucket:${JSON.stringify(configuredR2Bucket)}`] : []),
  ];
  const mediaConfig = mediaOverrides.length
    ? `media:{...((window.MW_CONFIG||{}).media||{}),${mediaOverrides.join(',')}},`
    : '';
  const injection = `<script>window.MW_CONFIG={...(window.MW_CONFIG||{}),deploymentId:${deployment},${supabaseConfig}${mediaConfig}};</script>\n`;
  writeFileSync(appIndex, html.replace('<!-- Optional provider overrides', `${injection}<!-- Optional provider overrides`));
}

const downloads = join(out, 'qunda', 'download');
mkdirSync(downloads, { recursive: true });
writeFileSync(join(downloads, 'version.json'), `${JSON.stringify({ versionCode: 40, versionName: '40.0.0', url: stableApkUrl, apk: stableApkUrl }, null, 2)}\n`);

const apkPage = join(out, 'qunda-apk.html');
if (existsSync(apkPage)) {
  const apkPageSource = readFileSync(apkPage, 'utf8');
  const apkPageHtml = apkPageSource
    .replace(/const APK_DOWNLOAD_URL = "[^"]*";/, `const APK_DOWNLOAD_URL = ${JSON.stringify(stableApkUrl)};`)
    .replace(/(id="apkDownload" href=")[^"]*(")/, `$1${stableApkUrl}$2`)
    .replace(/"softwareVersion":\s*"[^"]*"/, '"softwareVersion":"40.0.0"')
    .replace(/(<strong>Latest version<\/strong><span>)[^<]*/, '$140.0.0 (Available via HTTPS)');
  writeFileSync(apkPage, apkPageHtml);
}

const redirectRules = [
  '/account.html /qunda/ 301',
  '/account /qunda/ 301',
  '/portal.html / 301',
  '/portal / 301',
  '',
].join('\n');
writeFileSync(join(out, '_redirects'), redirectRules);

writeFileSync(join(out, '_headers'), `/*
  Permissions-Policy: camera=(self), microphone=(self), autoplay=(self), fullscreen=(self), geolocation=()
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Content-Security-Policy: default-src 'self' https: data: blob: wss:; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; connect-src 'self' https: wss: data: blob:; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; upgrade-insecure-requests
/*.html
  Cache-Control: no-cache
/sw.js
  Cache-Control: no-cache
/sw-cache.js
  Cache-Control: no-cache
/*.webmanifest
  Cache-Control: no-cache
/qunda/app/*
  Cache-Control: public, max-age=0, must-revalidate
/qunda/download/version.json
  Cache-Control: no-cache
  Access-Control-Allow-Origin: *
/qunda/app/app-version.json
  Cache-Control: no-store
`);

console.log('Cloudflare Pages build successfully written to dist/ (web assets only).');
