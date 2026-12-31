$ErrorActionPreference = 'Stop'
Add-Type -A "System.IO.Compression.FileSystem"

$apkFile = (Resolve-Path "qunda/download/QUNDA.apk").Path
$publicDir = (Resolve-Path "android/capacitor/app/src/main/assets/public").Path

Write-Host "Opening APK: $apkFile"
$zip = [System.IO.Compression.ZipFile]::Open($apkFile, "Update")

$entriesToRemove = @()
foreach ($entry in $zip.Entries) {
    if ($entry.FullName -like "META-INF/*.SF" -or $entry.FullName -like "META-INF/*.RSA" -or $entry.FullName -like "META-INF/*.DSA" -or $entry.FullName -like "META-INF/CERT.*" -or $entry.FullName -like "META-INF/*.MF") {
        $entriesToRemove += $entry
    }
}
Write-Host "Removing $($entriesToRemove.Count) signature entries..."
foreach ($entry in $entriesToRemove) { $entry.Delete() }

$files = Get-ChildItem -Path $publicDir -Recurse -File
Write-Host "Updating $($files.Count) assets..."
foreach ($file in $files) {
    $rel = $file.FullName.Substring($publicDir.length + 1).Replace('\', '/')
    $entryName = "assets/public/" + $rel
    $existing = $zip.GetEntry($entryName)
    if ($existing) { $existing.Delete() }
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file.FullName, $entryName) | Out-Null
}
$zip.Dispose()
Write-Host "APK assets updated successfully."
