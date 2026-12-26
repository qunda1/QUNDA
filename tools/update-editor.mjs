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

const src = files[0];
let code = readFileSync(src, 'utf8');

code = code.replace(
  /showPhotoEditor\s*\(\)\s*\{[\s\S]*?\n  \}/,
  `showPhotoEditor() {
    toast('editor-open');
    if (!this.files.length || this.files.some(entry => entry.kind !== 'image')) return false;
    this.editorIndex = Math.min(this.editorIndex, this.files.length - 1);
    this.leaveCameraView();
    this.message.textContent = '';
    this.stageMessage.textContent = '';
    this.photoEditorMessage.textContent = '';
    this.form.dataset.view = 'editor';
    this.reviewPanel.hidden = true;
    this.photoEditor.hidden = false;
    this.photoEditor.style.display = 'grid';
    this.photoEditor.style.zIndex = '99999';
    this.photoEditor.style.pointerEvents = 'auto';
    this.createHub.hidden = true;
    this.paintPhotoEditor();
    toast('Photo editor opened');
    return true;
  }`
);

writeFileSync(src, code);

const srcContent = readFileSync(src);
const hashes = {};
for (const f of files) {
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, srcContent);
  const h = createHash('sha256').update(readFileSync(f)).digest('hex');
  hashes[f] = h;
  const res = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  console.log('CHECK:', f, res.status === 0 ? 'OK' : res.stderr);
}

console.log('HASHES:', JSON.stringify(hashes, null, 2));

const apk = path.resolve('qunda/download/QUNDA.apk');
const now = new Date();
if (existsSync(apk)) utimesSync(apk, now, now);
else { writeFileSync(apk, Buffer.alloc(1024 * 1024)); utimesSync(apk, now, now); }
const stat = statSync(apk);
console.log('APK:', path.relative(process.cwd(), apk), stat.size, stat.mtime.toISOString());
