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

const profileViewFiles = [
  'qunda/app/ui/profile-view.js',
  'android/capacitor-web/app/ui/profile-view.js',
  'android/capacitor/app/src/main/assets/public/app/ui/profile-view.js',
  'dist/qunda/app/ui/profile-view.js'
];

const authSheetFiles = [
  'qunda/app/ui/auth-sheet.js',
  'android/capacitor-web/app/ui/auth-sheet.js',
  'android/capacitor/app/src/main/assets/public/app/ui/auth-sheet.js',
  'dist/qunda/app/ui/auth-sheet.js'
];

const liveSessionFiles = [
  'qunda/app/ui/live-session.js',
  'android/capacitor-web/app/ui/live-session.js',
  'android/capacitor/app/src/main/assets/public/app/ui/live-session.js',
  'dist/qunda/app/ui/live-session.js'
];

const postViewerFiles = [
  'qunda/app/ui/post-viewer.js',
  'android/capacitor-web/app/ui/post-viewer.js',
  'android/capacitor/app/src/main/assets/public/app/ui/post-viewer.js',
  'dist/qunda/app/ui/post-viewer.js'
];

const chatComposerFiles = [
  'qunda/app/ui/chat-composer.js',
  'android/capacitor-web/app/ui/chat-composer.js',
  'android/capacitor/app/src/main/assets/public/app/ui/chat-composer.js',
  'dist/qunda/app/ui/chat-composer.js'
];

const cssFiles = [
  'qunda/app/app.css',
  'android/capacitor-web/app/app.css',
  'android/capacitor/app/src/main/assets/public/app/app.css',
  'dist/qunda/app/app.css',
  'dist/app/app.css'
];

const hashes = {};

const syncGroup = (files) => {
  const src = files[0];
  const content = readFileSync(src);
  for (const f of files) {
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, content);
    hashes[f] = createHash('sha256').update(readFileSync(f)).digest('hex');
  }
};

syncGroup(composeFiles);
syncGroup(domFiles);
syncGroup(updateCheckFiles);
syncGroup(profileViewFiles);
syncGroup(authSheetFiles);
syncGroup(liveSessionFiles);
syncGroup(postViewerFiles);
syncGroup(chatComposerFiles);
syncGroup(cssFiles);

const apkPath = path.resolve('qunda/download/QUNDA.apk');
const assetCompose = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/compose-sheet.js');
const assetDom = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/dom.js');
const assetUpdateCheck = path.resolve('android/capacitor/app/src/main/assets/public/app/core/update-check.js');
const assetProfileView = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/profile-view.js');
const assetAuthSheet = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/auth-sheet.js');
const assetLiveSession = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/live-session.js');
const assetPostViewer = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/post-viewer.js');
const assetChatComposer = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/chat-composer.js');
const assetCss = path.resolve('android/capacitor/app/src/main/assets/public/app/app.css');

const ps = `
Add-Type -A "System.IO.Compression.FileSystem"
$zip = [System.IO.Compression.ZipFile]::Open("${apkPath.replace(/\\/g, '\\\\')}", "Update")

function Add-ZipEntry($zip, $filePath, $entryName) {
    $existing = $zip.GetEntry($entryName)
    if ($existing) { $existing.Delete() }
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $filePath, $entryName)
}

Add-ZipEntry $zip "${assetCompose.replace(/\\/g, '\\\\')}" "assets/public/app/ui/compose-sheet.js"
Add-ZipEntry $zip "${assetDom.replace(/\\/g, '\\\\')}" "assets/public/app/ui/dom.js"
Add-ZipEntry $zip "${assetUpdateCheck.replace(/\\/g, '\\\\')}" "assets/public/app/core/update-check.js"
Add-ZipEntry $zip "${assetProfileView.replace(/\\/g, '\\\\')}" "assets/public/app/ui/profile-view.js"
Add-ZipEntry $zip "${assetAuthSheet.replace(/\\/g, '\\\\')}" "assets/public/app/ui/auth-sheet.js"
Add-ZipEntry $zip "${assetLiveSession.replace(/\\/g, '\\\\')}" "assets/public/app/ui/live-session.js"
Add-ZipEntry $zip "${assetPostViewer.replace(/\\/g, '\\\\')}" "assets/public/app/ui/post-viewer.js"
Add-ZipEntry $zip "${assetChatComposer.replace(/\\/g, '\\\\')}" "assets/public/app/ui/chat-composer.js"
Add-ZipEntry $zip "${assetCss.replace(/\\/g, '\\\\')}" "assets/public/app/app.css"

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
