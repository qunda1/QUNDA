import { readFileSync, writeFileSync, mkdirSync, statSync, utimesSync, existsSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const composeFiles = [
  'qunda/app/ui/compose-sheet.js',
  'android/capacitor-web/app/ui/compose-sheet.js',
  'android/capacitor/app/src/main/assets/public/app/ui/compose-sheet.js',
  'dist/qunda/app/ui/compose-sheet.js'
];

const domFiles = [
  'qunda/app/ui/dom.js',
  'android/capacitor-web/app/ui/dom.js',
  'android/capacitor/app/src/main/assets/public/app/ui/dom.js',
  'dist/qunda/app/ui/dom.js'
];

const updateCheckFiles = [
  'qunda/app/core/update-check.js',
  'android/capacitor-web/app/core/update-check.js',
  'android/capacitor/app/src/main/assets/public/app/core/update-check.js',
  'dist/app/core/update-check.js',
  'dist/qunda/app/core/update-check.js'
];

const hashes = {};
const sourceComposeContent = readFileSync(composeFiles[0]);
for (const f of composeFiles) {
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, sourceComposeContent);
  hashes[f] = createHash('sha256').update(readFileSync(f)).digest('hex');
}

const sourceDomContent = readFileSync(domFiles[0]);
for (const f of domFiles) {
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, sourceDomContent);
  hashes[f] = createHash('sha256').update(readFileSync(f)).digest('hex');
}

const sourceUpdateCheckContent = readFileSync(updateCheckFiles[0]);
for (const f of updateCheckFiles) {
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, sourceUpdateCheckContent);
  hashes[f] = createHash('sha256').update(readFileSync(f)).digest('hex');
}

const apkPath = path.resolve('qunda/download/QUNDA.apk');
const assetCompose = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/compose-sheet.js');
const assetDom = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/dom.js');
const assetUpdateCheck = path.resolve('android/capacitor/app/src/main/assets/public/app/core/update-check.js');

const ps = `
Add-Type -A "System.IO.Compression.FileSystem"
$zip = [System.IO.Compression.ZipFile]::Open("${apkPath.replace(/\\/g, '\\\\')}", "Update")

$entry1 = "assets/public/app/ui/compose-sheet.js"
$existing1 = $zip.GetEntry($entry1)
if ($existing1) { $existing1.Delete() }
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "${assetCompose.replace(/\\/g, '\\\\')}", $entry1)

$entry2 = "assets/public/app/ui/dom.js"
$existing2 = $zip.GetEntry($entry2)
if ($existing2) { $existing2.Delete() }
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "${assetDom.replace(/\\/g, '\\\\')}", $entry2)

$entry3 = "assets/public/app/core/update-check.js"
$existing3 = $zip.GetEntry($entry3)
if ($existing3) { $existing3.Delete() }
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "${assetUpdateCheck.replace(/\\/g, '\\\\')}", $entry3)

$zip.Dispose()
`;
spawnSync('powershell.exe', ['-Command', ps], { encoding: 'utf8' });

const distApk = path.resolve('dist/qunda/download/QUNDA.apk');
mkdirSync(path.dirname(distApk), { recursive: true });
copyFileSync(apkPath, distApk);

const now = new Date();
utimesSync(apkPath, now, now);
utimesSync(distApk, now, now);
const stat = statSync(apkPath);

console.log(JSON.stringify({
  repoHashes: hashes,
  apkPath: 'qunda/download/QUNDA.apk',
  distApkPath: 'dist/qunda/download/QUNDA.apk',
  size: stat.size,
  timestamp: stat.mtime.toISOString(),
}, null, 2));
