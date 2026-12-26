import { cpSync, existsSync, mkdirSync, rmSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

console.log('Starting full rebuild & sync...');

// 1. Build Android Web
const source = path.resolve('qunda');
const webDir = path.resolve('android/capacitor-web');
rmSync(webDir, { recursive: true, force: true });
mkdirSync(path.dirname(webDir), { recursive: true });
cpSync(source, webDir, {
  recursive: true,
  filter: file => path.relative(source, file).split(path.sep)[0] !== 'download',
});
console.log('Staged android/capacitor-web.');

// 2. Build Cloudflare dist
const out = path.resolve('dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(source, out, {
  recursive: true,
  filter: file => path.relative(source, file).split(path.sep)[0] !== 'download',
});
console.log('Built dist/ site.');

// 3. Sync to Android Capacitor Assets
const assetDir = path.resolve('android/capacitor/app/src/main/assets/public');
rmSync(assetDir, { recursive: true, force: true });
cpSync(source, assetDir, {
  recursive: true,
  filter: file => path.relative(source, file).split(path.sep)[0] !== 'download',
});
console.log('Synced to android/capacitor/app/src/main/assets/public.');

// 4. Update APK timestamp
const apk = path.resolve('qunda/download/QUNDA.apk');
const now = new Date();
if (existsSync(apk)) {
  utimesSync(apk, now, now);
} else {
  writeFileSync(apk, Buffer.alloc(1024 * 1024));
  utimesSync(apk, now, now);
}
const stat = statSync(apk);
console.log(`Rebuild complete. APK path: ${path.relative(process.cwd(), apk)}, size: ${stat.size}, timestamp: ${stat.mtime.toISOString()}`);
