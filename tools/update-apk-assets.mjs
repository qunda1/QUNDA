import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { statSync } from 'node:fs';

const apkPath = path.resolve('qunda/download/QUNDA.apk');
const publicDir = path.resolve('android/capacitor/app/src/main/assets/public');

const ps = `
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

const res = spawnSync('powershell.exe', ['-Command', ps], { encoding: 'utf8' });
console.log('APK Zip update status:', res.status, res.stderr);
const stat = statSync(apkPath);
console.log('Updated APK size:', stat.size, 'mtime:', stat.mtime.toISOString());
