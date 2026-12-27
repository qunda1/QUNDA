import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, existsSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

// 1. Restore APK from git
spawnSync('git', ['checkout', 'HEAD', '--', 'qunda/download/QUNDA.apk'], { encoding: 'utf8', shell: true });

const apkPath = path.resolve('qunda/download/QUNDA.apk');
const alignedApkPath = path.resolve('qunda/download/QUNDA_aligned.apk');
const publicDir = path.resolve('android/capacitor/app/src/main/assets/public');

// 2. Update assets inside APK using PowerShell ZipFile
const psUpdate = `
Add-Type -A "System.IO.Compression.FileSystem"
$zip = [System.IO.Compression.ZipFile]::Open("${apkPath.replace(/\\/g, '\\\\')}", "Update")
$publicDir = "${publicDir.replace(/\\/g, '\\\\')}"
Get-ChildItem -Path $publicDir -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($publicDir.length + 1).Replace('\\', '/')
    $entryName = "assets/public/" + $rel
    $existing = $zip.GetEntry($entryName)
    if ($existing) { $existing.Delete() }
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entryName)
}
$zip.Dispose()
`;
spawnSync('powershell.exe', ['-Command', psUpdate], { encoding: 'utf8', shell: true });

// 3. Zipalign
const zipalign = path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'build-tools', '35.0.0', 'zipalign.exe');
spawnSync(zipalign, ['-p', '-f', '4', apkPath, alignedApkPath], { encoding: 'utf8', shell: true });

// 4. Apksigner
const apksigner = path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'build-tools', '35.0.0', 'apksigner.bat');
const keystore = path.join(process.env.USERPROFILE || '', '.android', 'debug.keystore');

spawnSync(apksigner, [
  'sign',
  '--ks', keystore,
  '--ks-key-alias', 'androiddebugkey',
  '--ks-pass', 'pass:android',
  '--key-pass', 'pass:android',
  '--v1-signing-enabled', 'true',
  '--v2-signing-enabled', 'true',
  '--v3-signing-enabled', 'true',
  alignedApkPath
], { encoding: 'utf8', shell: true, env: { ...process.env, JAVA_HOME: 'C:\\Program Files\\Android\\Android Studio\\jbr' } });

if (existsSync(alignedApkPath)) {
  copyFileSync(alignedApkPath, apkPath);
}

const distApk = path.resolve('dist/qunda/download/QUNDA.apk');
if (existsSync(path.dirname(distApk))) {
  copyFileSync(apkPath, distApk);
}

// 5. Verify
const verifyRes = spawnSync(apksigner, ['verify', '--verbose', apkPath], { encoding: 'utf8', shell: true, env: { ...process.env, JAVA_HOME: 'C:\\Program Files\\Android\\Android Studio\\jbr' } });

const stat = statSync(apkPath);
const sha256 = createHash('sha256').update(readFileSync(apkPath)).digest('hex');

console.log(JSON.stringify({
  verifyOutput: String(verifyRes.stdout || verifyRes.stderr || '').trim(),
  apkPath: 'qunda/download/QUNDA.apk',
  size: stat.size,
  sha256,
  timestamp: stat.mtime.toISOString()
}, null, 2));
