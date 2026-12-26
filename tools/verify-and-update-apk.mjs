import { readFileSync, writeFileSync, mkdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const files = [
  'qunda/app/ui/compose-sheet.js',
  'android/capacitor-web/app/ui/compose-sheet.js',
  'android/capacitor/app/src/main/assets/public/app/ui/compose-sheet.js',
  'dist/qunda/app/ui/compose-sheet.js'
];

// 1. Get before hashes
const beforeHashes = files.map(f => createHash('sha256').update(readFileSync(f)).digest('hex'));

// Ensure all 4 are identical
const canonicalContent = readFileSync('qunda/app/ui/compose-sheet.js');
for (const f of files) {
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, canonicalContent);
}

const afterHashes = files.map(f => createHash('sha256').update(readFileSync(f)).digest('hex'));

// 2. Update APK zip entry using PowerShell .NET ZipFile
const apkPath = path.resolve('qunda/download/QUNDA.apk');
const assetSource = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/compose-sheet.js');

const psCommand = `
Add-Type -A "System.IO.Compression.FileSystem"
$zip = [System.IO.Compression.ZipFile]::Open("${apkPath.replace(/\\/g, '\\\\')}", "Update")
$entryName = "assets/public/app/ui/compose-sheet.js"
$existing = $zip.GetEntry($entryName)
if ($existing) { $existing.Delete() }
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "${assetSource.replace(/\\/g, '\\\\')}", $entryName)
$zip.Dispose()
`;

const psRes = spawnSync('powershell.exe', ['-Command', psCommand], { encoding: 'utf8' });
if (psRes.status !== 0) {
  console.error('PowerShell zip update failed:', psRes.stderr);
}

// 3. Extract and check entry from APK zip
const extractDir = path.resolve('qunda/download/extracted_apk_test');
mkdirSync(extractDir, { recursive: true });
const psExtract = `
Add-Type -A "System.IO.Compression.FileSystem"
[System.IO.Compression.ZipFile]::ExtractToDirectory("${apkPath.replace(/\\/g, '\\\\')}", "${extractDir.replace(/\\/g, '\\\\')}", $true)
`;
spawnSync('powershell.exe', ['-Command', psExtract], { encoding: 'utf8' });

const extractedComposePath = path.join(extractDir, 'assets/public/app/ui/compose-sheet.js');
let insideApkHash = 'MISSING';
if (existsSync(extractedComposePath)) {
  insideApkHash = createHash('sha256').update(readFileSync(extractedComposePath)).digest('hex');
}

const stat = statSync(apkPath);

console.log(JSON.stringify({
  beforeHashes,
  afterHashes,
  insideApkHash,
  apkPath: 'qunda/download/QUNDA.apk',
  size: stat.size,
  timestamp: stat.mtime.toISOString(),
}, null, 2));
