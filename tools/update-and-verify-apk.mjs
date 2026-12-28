import { readFileSync, writeFileSync, mkdirSync, statSync, utimesSync, existsSync, copyFileSync, unlinkSync } from 'node:fs';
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

const inboxViewFiles = [
  'qunda/app/ui/inbox-view.js',
  'android/capacitor-web/app/ui/inbox-view.js',
  'android/capacitor/app/src/main/assets/public/app/ui/inbox-view.js',
  'dist/qunda/app/ui/inbox-view.js'
];

const groupViewFiles = [
  'qunda/app/ui/group-view.js',
  'android/capacitor-web/app/ui/group-view.js',
  'android/capacitor/app/src/main/assets/public/app/ui/group-view.js',
  'dist/qunda/app/ui/group-view.js'
];

const mediaActionSheetFiles = [
  'qunda/app/ui/media-action-sheet.js',
  'android/capacitor-web/app/ui/media-action-sheet.js',
  'android/capacitor/app/src/main/assets/public/app/ui/media-action-sheet.js',
  'dist/qunda/app/ui/media-action-sheet.js'
];

const feedViewFiles = [
  'qunda/app/ui/feed-view.js',
  'android/capacitor-web/app/ui/feed-view.js',
  'android/capacitor/app/src/main/assets/public/app/ui/feed-view.js',
  'dist/qunda/app/ui/feed-view.js'
];

const feedFiles = [
  'qunda/app/data/feed.js',
  'android/capacitor-web/app/data/feed.js',
  'android/capacitor/app/src/main/assets/public/app/data/feed.js',
  'dist/qunda/app/data/feed.js',
  'dist/app/data/feed.js'
];

const playbackFiles = [
  'qunda/app/ui/playback.js',
  'android/capacitor-web/app/ui/playback.js',
  'android/capacitor/app/src/main/assets/public/app/ui/playback.js',
  'dist/qunda/app/ui/playback.js'
];

const offlineImagesFiles = [
  'qunda/app/core/offline-images.js',
  'android/capacitor-web/app/core/offline-images.js',
  'android/capacitor/app/src/main/assets/public/app/core/offline-images.js',
  'dist/qunda/app/core/offline-images.js'
];

const mediaOptimizerFiles = [
  'qunda/app/core/media-optimizer.js',
  'android/capacitor-web/app/core/media-optimizer.js',
  'android/capacitor/app/src/main/assets/public/app/core/media-optimizer.js',
  'dist/qunda/app/core/media-optimizer.js'
];

const mediaStorageFiles = [
  'qunda/app/core/media-storage.js',
  'android/capacitor-web/app/core/media-storage.js',
  'android/capacitor/app/src/main/assets/public/app/core/media-storage.js',
  'dist/qunda/app/core/media-storage.js'
];

const indexFiles = [
  'qunda/index.html',
  'android/capacitor-web/index.html',
  'android/capacitor/app/src/main/assets/public/index.html',
  'dist/qunda/index.html'
];

const mainFiles = [
  'qunda/app/main.js',
  'android/capacitor-web/app/main.js',
  'android/capacitor/app/src/main/assets/public/app/main.js',
  'dist/qunda/app/main.js'
];

const cssFiles = [
  'qunda/app/app.css',
  'android/capacitor-web/app/app.css',
  'android/capacitor/app/src/main/assets/public/app/app.css',
  'dist/qunda/app/app.css',
  'dist/app/app.css'
];

const swFiles = [
  'qunda/sw.js',
  'android/capacitor-web/sw.js',
  'android/capacitor/app/src/main/assets/public/sw.js',
  'dist/qunda/sw.js',
  'dist/sw.js'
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
syncGroup(inboxViewFiles);
syncGroup(groupViewFiles);
syncGroup(mediaActionSheetFiles);
syncGroup(feedViewFiles);
syncGroup(feedFiles);
syncGroup(playbackFiles);
syncGroup(offlineImagesFiles);
syncGroup(mediaOptimizerFiles);
syncGroup(mediaStorageFiles);
syncGroup(indexFiles);
syncGroup(mainFiles);
syncGroup(cssFiles);
syncGroup(swFiles);

const apkPath = path.resolve('qunda/download/QUNDA.apk');
const alignedApkPath = path.resolve('qunda/download/QUNDA_aligned.apk');
const distApkPath = path.resolve('dist/QUNDA.apk');

const assetCompose = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/compose-sheet.js');
const assetDom = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/dom.js');
const assetUpdateCheck = path.resolve('android/capacitor/app/src/main/assets/public/app/core/update-check.js');
const assetProfileView = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/profile-view.js');
const assetAuthSheet = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/auth-sheet.js');
const assetLiveSession = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/live-session.js');
const assetPostViewer = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/post-viewer.js');
const assetChatComposer = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/chat-composer.js');
const assetInboxView = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/inbox-view.js');
const assetGroupView = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/group-view.js');
const assetMediaActionSheet = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/media-action-sheet.js');
const assetFeedView = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/feed-view.js');
const assetFeed = path.resolve('android/capacitor/app/src/main/assets/public/app/data/feed.js');
const assetPlayback = path.resolve('android/capacitor/app/src/main/assets/public/app/ui/playback.js');
const assetOfflineImages = path.resolve('android/capacitor/app/src/main/assets/public/app/core/offline-images.js');
const assetMediaOptimizer = path.resolve('android/capacitor/app/src/main/assets/public/app/core/media-optimizer.js');
const assetMediaStorage = path.resolve('android/capacitor/app/src/main/assets/public/app/core/media-storage.js');
const assetIndex = path.resolve('android/capacitor/app/src/main/assets/public/index.html');
const assetMain = path.resolve('android/capacitor/app/src/main/assets/public/app/main.js');
const assetCss = path.resolve('android/capacitor/app/src/main/assets/public/app/app.css');
const assetSw = path.resolve('android/capacitor/app/src/main/assets/public/sw.js');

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
Add-ZipEntry $zip "${assetInboxView.replace(/\\/g, '\\\\')}" "assets/public/app/ui/inbox-view.js"
Add-ZipEntry $zip "${assetGroupView.replace(/\\/g, '\\\\')}" "assets/public/app/ui/group-view.js"
Add-ZipEntry $zip "${assetMediaActionSheet.replace(/\\/g, '\\\\')}" "assets/public/app/ui/media-action-sheet.js"
Add-ZipEntry $zip "${assetFeedView.replace(/\\/g, '\\\\')}" "assets/public/app/ui/feed-view.js"
Add-ZipEntry $zip "${assetFeed.replace(/\\/g, '\\\\')}" "assets/public/app/data/feed.js"
Add-ZipEntry $zip "${assetPlayback.replace(/\\/g, '\\\\')}" "assets/public/app/ui/playback.js"
Add-ZipEntry $zip "${assetOfflineImages.replace(/\\/g, '\\\\')}" "assets/public/app/core/offline-images.js"
Add-ZipEntry $zip "${assetMediaOptimizer.replace(/\\/g, '\\\\')}" "assets/public/app/core/media-optimizer.js"
Add-ZipEntry $zip "${assetMediaStorage.replace(/\\/g, '\\\\')}" "assets/public/app/core/media-storage.js"
Add-ZipEntry $zip "${assetIndex.replace(/\\/g, '\\\\')}" "assets/public/index.html"
Add-ZipEntry $zip "${assetMain.replace(/\\/g, '\\\\')}" "assets/public/app/main.js"
Add-ZipEntry $zip "${assetCss.replace(/\\/g, '\\\\')}" "assets/public/app/app.css"
Add-ZipEntry $zip "${assetSw.replace(/\\/g, '\\\\')}" "assets/public/sw.js"

$zip.Dispose()
`;
spawnSync('powershell.exe', ['-Command', ps], { encoding: 'utf8' });

// Zipalign
const zipalign = path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'build-tools', '35.0.0', 'zipalign.exe');
spawnSync(zipalign, ['-f', '-v', '4', apkPath, alignedApkPath], { encoding: 'utf8', shell: true });
if (existsSync(alignedApkPath)) {
  if (existsSync(apkPath)) try { unlinkSync(apkPath); } catch {}
  copyFileSync(alignedApkPath, apkPath);
  try { unlinkSync(alignedApkPath); } catch {}
}

// Apksigner (v1 + v2 + v3)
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

// Copy to dist/QUNDA.apk and dist/qunda/download/QUNDA.apk
mkdirSync(path.dirname(distApkPath), { recursive: true });
if (existsSync(distApkPath)) try { unlinkSync(distApkPath); } catch {}
copyFileSync(apkPath, distApkPath);
const distSub = path.resolve('dist/qunda/download/QUNDA.apk');
if (existsSync(distSub)) try { unlinkSync(distSub); } catch {}
copyFileSync(apkPath, distSub);

const now = new Date();
utimesSync(apkPath, now, now);
utimesSync(distApkPath, now, now);

// Verify with apksigner verify --verbose
const verifyRes = spawnSync(apksigner, ['verify', '--verbose', distApkPath], { encoding: 'utf8', shell: true, env: { ...process.env, JAVA_HOME: 'C:\\Program Files\\Android\\Android Studio\\jbr' } });

const stat = statSync(distApkPath);
const sha256 = createHash('sha256').update(readFileSync(distApkPath)).digest('hex');
const verifyOutput = String(verifyRes.stdout || verifyRes.stderr || '').trim();

console.log(`Path: dist/QUNDA.apk`);
console.log(`Size: ${stat.size} bytes`);
console.log(`SHA-256: ${sha256}`);
console.log(`apksigner verify result:\n${verifyOutput}`);
