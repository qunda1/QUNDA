import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const source = path.resolve('qunda');
const webDir = path.resolve('android/capacitor-web');
const requiredFiles = [
  'index.html',
  'manifest.json',
  'sw.js',
  'splash.css',
  'splash.js',
  'app/brand-scenes.css',
  'brand/qunda-icon.webp',
  'brand/qunda-lockup.webp',
  'assets/qunda_watermark.png',
  'app/main.js',
  'app/core/video-watermark.js',
];
const brandImages = ['47261.webp', '47262.webp', '47263.webp', '47264.webp'];

for (const file of requiredFiles) {
  if (!existsSync(path.join(source, file))) {
    throw new Error(`Android web source is missing ${file}.`);
  }
  for (const file of brandImages) {
    if (!existsSync(path.join(stagedImageDir, file))) {
      throw new Error(`Android web staging did not produce img/${file}.`);
    }
  }
}

rmSync(webDir, { recursive: true, force: true });
mkdirSync(path.dirname(webDir), { recursive: true });
cpSync(source, webDir, {
  recursive: true,
  filter: file => path.relative(source, file).split(path.sep)[0] !== 'download',
});

const stagedImageDir = path.join(webDir, 'img');
mkdirSync(stagedImageDir, { recursive: true });
for (const file of brandImages) {
  const image = path.resolve('img', file);
  if (!existsSync(image)) throw new Error(`QUNDA brand image is missing: img/${file}.`);
  cpSync(image, path.join(stagedImageDir, file));
}

for (const file of requiredFiles) {
  if (!existsSync(path.join(webDir, file))) {
    throw new Error(`Android web staging did not produce ${file}.`);
  }
}

console.log(`Android web assets staged in ${path.relative(process.cwd(), webDir)}.`);
