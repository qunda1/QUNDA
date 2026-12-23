# QUNDA Android app

## Project layout

The Android app is a native Android launcher in the root Gradle project (`app/`). It is not a Capacitor, TWA, or WebView app. The `android/` directory contains this guide; use the root `gradlew.bat` wrapper to build.

The app label is `QUNDA` and the production application ID is `com.masiyatunda.qunda`. Its launcher screen opens `https://www.masiyatunda.com/qunda/` in the user's browser. The QUNDA web app reads its Supabase URL and publishable key from its web configuration; the Android APK contains no Supabase or signing secrets.

The native manifest only requests Internet access. Launcher icons and the QUNDA splash artwork are in `app/src/main/res/`. Debug builds use the separate `com.masiyatunda.qunda.debug` application ID.

## Build a debug APK

Install JDK 21 and the Android SDK, and ensure `local.properties` points to the local SDK. Then run from the repository root:

```powershell
.\gradlew.bat clean assembleDebug
```

The debug APK is written to `app\build\outputs\apk\debug\app-debug.apk`.

## Build and publish a signed release APK

The release build uses a keystore kept outside the repository. Set these environment variables in the current user's local environment; never put their values in source files or commit keystore/property files:

- `ANDROID_RELEASE_KEYSTORE_PATH`
- `ANDROID_RELEASE_STORE_PASSWORD`
- `ANDROID_RELEASE_KEY_ALIAS`
- `ANDROID_RELEASE_KEY_PASSWORD`

The Gradle build also accepts the legacy `KEYSTORE_FILE`, `STORE_PASSWORD`, `KEY_ALIAS`, and `KEY_PASSWORD` names and a local, ignored `keystore.properties` file. A release build fails if signing credentials are missing; use `assembleDebug` when no release keystore is available.

The currently published version code is `35`; the next release must use a higher code. Example for version `36.0.0`:

```powershell
$env:QUNDA_VERSION_CODE = '36'
$env:QUNDA_VERSION_NAME = '36.0.0'
.\gradlew.bat clean assembleRelease
if ($LASTEXITCODE -ne 0) { throw 'Signed release build failed.' }

$env:ANDROID_RELEASE_VERSION_CODE = $env:QUNDA_VERSION_CODE
$env:ANDROID_RELEASE_VERSION_NAME = $env:QUNDA_VERSION_NAME
npm.cmd run android:package
if ($LASTEXITCODE -ne 0) { throw 'Publishing the release APK locally failed.' }
```

The release APK is built at `app\build\outputs\apk\release\app-release.apk`. Packaging copies it to `qunda\download\QUNDA.apk`, updates `qunda\download\version.json`, and creates the versioned download during the Cloudflare Pages build. The canonical APK is intentionally allowed through `.gitignore`; keystores, signing properties, environment files, and build outputs remain ignored.

Run the Cloudflare Pages build to verify and stage the website download:

```powershell
npm.cmd run build:cloudflare
```

The Pages build rejects APKs larger than 25 MiB, checks the APK ZIP signature, and places the download at `dist\qunda\download\QUNDA.apk`. For this small native launcher, the expected APK should fit the Pages per-file limit. If a future APK exceeds that limit, host it on a public R2 custom domain and configure `APK_DOWNLOAD_URL` in the Cloudflare Pages build environment to its HTTPS `.apk` URL.

The website's home download button links to `/qunda-apk.html`. When the verified APK is present during the Pages build, the build publishes the direct `/qunda/download/QUNDA.apk` link and release version details. Push the updated source and APK, then redeploy Cloudflare Pages.

## GitHub Actions release

The `Build and publish QUNDA APK` workflow can also create a signed GitHub Release. Configure these GitHub Actions repository secrets before running it:

- `QUNDA_KEYSTORE_BASE64`
- `QUNDA_STORE_PASSWORD`
- `QUNDA_KEY_ALIAS`
- `QUNDA_KEY_PASSWORD`

Supply a version code greater than the currently published code and a corresponding version name. The workflow publishes `QUNDA.apk` and `version.json` as release assets. Configure Cloudflare Pages with `APK_DOWNLOAD_URL` pointing to the public release asset if the APK should be fetched during its build instead of committed at `qunda/download/QUNDA.apk`.
