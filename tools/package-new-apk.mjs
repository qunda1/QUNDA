import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import path from 'node:path';

console.log('1. Syncing web assets from qunda/ to android/capacitor-web and android/capacitor/app/src/main/assets/public...');
const qundaDir = path.resolve('qunda');
const capWebDir = path.resolve('android/capacitor-web');
const capAssetsDir = path.resolve('android/capacitor/app/src/main/assets/public');

rmSync(capWebDir, { recursive: true, force: true });
mkdirSync(capWebDir, { recursive: true });
cpSync(qundaDir, capWebDir, {
  recursive: true,
  filter: file => path.relative(qundaDir, file).split(path.sep)[0] !== 'download',
});

rmSync(capAssetsDir, { recursive: true, force: true });
mkdirSync(capAssetsDir, { recursive: true });
cpSync(qundaDir, capAssetsDir, {
  recursive: true,
  filter: file => path.relative(qundaDir, file).split(path.sep)[0] !== 'download',
});

console.log('2. Updating QUNDA.apk with latest assets via tools/update-apk.ps1...');
const apkPath = path.resolve('qunda/download/QUNDA.apk');
const alignedApkPath = path.resolve('qunda/download/QUNDA_aligned.apk');

execSync('powershell.exe -ExecutionPolicy Bypass -File tools/update-apk.ps1', { stdio: 'inherit' });

console.log('3. Running zipalign...');
const sdkBuildTools = path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'build-tools', '35.0.0');
const zipalign = path.join(sdkBuildTools, 'zipalign.exe');
if (existsSync(alignedApkPath)) unlinkSync(alignedApkPath);
execSync(`"${zipalign}" -f -v 4 "${apkPath}" "${alignedApkPath}"`, { stdio: 'inherit' });

if (existsSync(alignedApkPath)) {
  unlinkSync(apkPath);
  cpSync(alignedApkPath, apkPath);
  unlinkSync(alignedApkPath);
}

console.log('4. Signing APK with apksigner...');
const apksigner = path.join(sdkBuildTools, 'apksigner.bat');
const keystore = path.join(process.env.USERPROFILE || '', '.android', 'debug.keystore');
const javaHome = 'C:\\Program Files\\Android\\Android Studio\\jbr';

execSync(`"${apksigner}" sign --ks "${keystore}" --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass pass:android --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true "${apkPath}"`, {
  stdio: 'inherit',
  env: { ...process.env, JAVA_HOME: javaHome },
});

console.log('5. Deleting old APK files in dist/...');
const oldApk37 = path.resolve('dist/qunda/download/QUNDA-37.apk');
if (existsSync(oldApk37)) {
  unlinkSync(oldApk37);
  console.log(`Deleted old APK: ${oldApk37}`);
}

console.log('6. Building dist/ website for Cloudflare Pages deployment...');
execSync('node tools/build-cloudflare.mjs', { stdio: 'inherit' });

console.log('7. Verifying generated APKs in dist/...');
const distApk = path.resolve('dist/qunda/download/QUNDA.apk');
const distVersionedApk = path.resolve('dist/qunda/download/QUNDA-38.apk');

const verifyOutput = execSync(`"${apksigner}" verify --verbose "${distApk}"`, {
  encoding: 'utf8',
  env: { ...process.env, JAVA_HOME: javaHome },
});

const stat = statSync(distApk);
const sha256 = createHash('sha256').update(readFileSync(distApk)).digest('hex');

console.log('=== BUILD COMPLETE ===');
console.log(`Main APK Path: ${distApk}`);
console.log(`Versioned APK Path: ${distVersionedApk}`);
console.log(`Size: ${stat.size} bytes (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`);
console.log(`Modified: ${stat.mtime.toISOString()}`);
console.log(`SHA-256: ${sha256}`);
console.log(`apksigner verification:\n${verifyOutput.trim()}`);
