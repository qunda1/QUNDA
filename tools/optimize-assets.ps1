Add-Type -Assembly System.Drawing

function Compress-ToJpeg($src, $dest, $maxW, $maxH, $quality) {
    if (-not (Test-Path $src)) { return }
    $resolved = (Resolve-Path $src).Path
    $bytes = [System.IO.File]::ReadAllBytes($resolved)
    $ms = New-Object System.IO.MemoryStream(,$bytes)
    $bmp = [System.Drawing.Bitmap]::FromStream($ms)

    $w = $bmp.Width
    $h = $bmp.Height
    if ($maxW -and $w -gt $maxW) {
        $h = [int]($h * ($maxW / $w))
        $w = $maxW
    }
    $newBmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($newBmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.Clear([System.Drawing.Color]::FromArgb(3, 10, 32)) # QUNDA background color
    $g.DrawImage($bmp, 0, 0, $w, $h)
    $bmp.Dispose()
    $ms.Dispose()
    $g.Dispose()

    # Save as JPEG with quality
    $jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" }
    $encoderParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $encoderParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$quality)

    $destPath = [System.IO.Path]::GetFullPath($dest)
    if (Test-Path $destPath) { Remove-Item -Force $destPath }
    $newBmp.Save($destPath, $jpegCodec, $encoderParams)
    $newBmp.Dispose()
    Write-Output "Compressed $src -> $dest"
}

Compress-ToJpeg "qunda/brand/qunda-icon.webp" "qunda/brand/qunda-icon.webp" 512 512 85
Compress-ToJpeg "qunda/assets/qunda_watermark.png" "qunda/assets/qunda_watermark.png" 600 600 80
Compress-ToJpeg "qunda/assets/qunda-icon-512.png" "qunda/assets/qunda-icon-512.png" 512 512 85
Compress-ToJpeg "qunda/assets/qunda-icon-192.png" "qunda/assets/qunda-icon-192.png" 192 192 85
Compress-ToJpeg "qunda/assets/qunda-icon-180.png" "qunda/assets/qunda-icon-180.png" 180 180 85
