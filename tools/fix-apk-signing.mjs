import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, existsSync, copyFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const apkPath = path.resolve('qunda/download/QUNDA.apk');
const alignedApkPath = path.resolve('qunda/download/QUNDA_aligned.apk');
const distApkPath = path.resolve('dist/QUNDA.apk');

// 1. Zipalign (-f -v 4)
const zipalign = path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'build-tools', '35.0.0', 'zipalign.exe');
spawnSync(zipalign, ['-f', '-v', '4', apkPath, alignedApkPath], { encoding: 'utf8', shell: true });

if (existsSync(alignedApkPath)) {
  copyFileSync(alignedApkPath, apkPath);
}

// 2. Apksigner (v1 + v2 + v3)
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
  apkPath
], { encoding: 'utf8', shell: true, env: { ...process.env, JAVA_HOME: 'C:\\Program Files\\Android\\Android Studio\\jbr' } });

// 3. Copy to dist/QUNDA.apk
mkdirSync(path.dirname(distApkPath), { recursive: true });
copyFileSync(apkPath, distApkPath);
copyFileSync(apkPath, path.resolve('dist/qunda/download/QUNDA.apk'));

// 4. Verify with apksigner verify --verbose dist/QUNDA.apk
const verifyRes = spawnSync(apksigner, ['verify', '--verbose', distApkPath], { encoding: 'utf8', shell: true, env: { ...process.env, JAVA_HOME: 'C:\\Program Files\\Android\\Android Studio\\jbr' } });

const stat = statSync(distApkPath);
const sha256 = createHash('sha256').update(readFileSync(distApkPath)).digest('hex');
const verifyOutput = String(verifyRes.stdout || verifyRes.stderr || '').trim();

console.log(`Path: dist/QUNDA.apk`);
console.log(`Size: ${stat.size} bytes`);
console.log(`SHA-256: ${sha256}`);
console.log(`apksigner verify result:\n${verifyOutput}`);
