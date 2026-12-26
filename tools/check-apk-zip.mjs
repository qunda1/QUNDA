import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const apkPath = path.resolve('qunda/download/QUNDA.apk');
const extractDir = path.resolve('qunda/download/extracted_apk');
mkdirSync(extractDir, { recursive: true });

const ps = `
Add-Type -A "System.IO.Compression.FileSystem"
[System.IO.Compression.ZipFile]::ExtractToDirectory("${apkPath.replace(/\\/g, '\\\\')}", "${extractDir.replace(/\\/g, '\\\\')}", $true)
`;

spawnSync('powershell.exe', ['-Command', ps], { encoding: 'utf8' });

const findFile = (dir, name) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(full, name);
      if (found) return found;
    } else if (entry.name === name) {
      return full;
    }
  }
  return null;
};

const targetFile = findFile(extractDir, 'compose-sheet.js');
if (targetFile) {
  const hash = createHash('sha256').update(readFileSync(targetFile)).digest('hex');
  console.log('EXTRACTED_APK_COMPOSE_SHEET_HASH:', hash);
  console.log('EXTRACTED_PATH:', targetFile);
} else {
  console.log('compose-sheet.js not found in extracted APK.');
}
