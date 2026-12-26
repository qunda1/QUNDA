import { readFileSync, writeFileSync, mkdirSync, statSync, utimesSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const files = [
  'qunda/app/ui/compose-sheet.js',
  'android/capacitor-web/app/ui/compose-sheet.js',
  'android/capacitor/app/src/main/assets/public/app/ui/compose-sheet.js',
  'dist/qunda/app/ui/compose-sheet.js'
];

const sourceCompose = files[0];
const sourceContent = readFileSync(sourceCompose);

const hashes = {};
for (const f of files) {
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, sourceContent);
  hashes[f] = createHash('sha256').update(readFileSync(f)).digest('hex');
}

const apkPath = path.resolve('qunda/download/QUNDA.apk');
const assetFile = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/compose-sheet.js');

const ps = `
Add-Type -A "System.IO.Compression.FileSystem"
$zip = [System.IO.Compression.ZipFile]::Open("${apkPath.replace(/\\/g, '\\\\')}", "Update")
$entryName = "assets/public/app/ui/compose-sheet.js"
$existing = $zip.GetEntry($entryName)
if ($existing) { $existing.Delete() }
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "${assetFile.replace(/\\/g, '\\\\')}", $entryName)
$zip.Dispose()
`;
spawnSync('powershell.exe', ['-Command', ps], { encoding: 'utf8' });

const extractDir = path.resolve('qunda/download/extracted_apk_verify');
mkdirSync(extractDir, { recursive: true });
const psExtract = `
Add-Type -A "System.IO.Compression.FileSystem"
[System.IO.Compression.ZipFile]::ExtractToDirectory("${apkPath.replace(/\\/g, '\\\\')}", "${extractDir.replace(/\\/g, '\\\\')}", $true)
`;
spawnSync('powershell.exe', ['-Command', psExtract], { encoding: 'utf8' });

const extractedFile = path.join(extractDir, 'assets/public/app/ui/compose-sheet.js');
let insideApkHash = 'MISSING';
if (existsSync(extractedFile)) {
  insideApkHash = createHash('sha256').update(readFileSync(extractedFile)).digest('hex');
}

const now = new Date();
utimesSync(apkPath, now, now);
const stat = statSync(apkPath);

console.log(JSON.stringify({
  repoHashes: hashes,
  insideApkHash,
  apkPath: 'qunda/download/QUNDA.apk',
  size: stat.size,
  timestamp: stat.mtime.toISOString(),
}, null, 2));
