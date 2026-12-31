# QUNDA Android app

QUNDA's Android wrapper uses Capacitor and Android Studio. On launch, the WebView opens `https://www.masiyatunda.net/qunda/` directly, without a separate entry button or an external browser. The Capacitor navigation allowlist keeps both QUNDA site hosts inside the WebView. The app requires an internet connection to load its remote entry page. The application ID is `com.masiyatunda.qunda`, the label is `QUNDA`, Internet access is enabled, and cleartext HTTP traffic is disabled.

## Generate and open the Android project

Install Node.js 22+, Android Studio, Android SDK Platform 35, and JDK 21. From the repository root, install the locked dependencies and generate the Capacitor platform once:

```powershell
npm.cmd ci
npm.cmd run android:add
npm.cmd run android:sync
```

Open `android\capacitor` in Android Studio. Run `npm.cmd run android:sync` after changing web assets or Capacitor plugins. The sync script stages the QUNDA web bundle, syncs Capacitor, configures the app version and manifest, and copies the QUNDA launcher icons. Android platform source is tracked; Gradle caches, local SDK settings, and build outputs are ignored.

The app's verified HTTPS App Link filters cover `https://masiyatunda.net/qunda...` and `https://www.masiyatunda.net/qunda...`. Native links to these hosts stay in the QUNDA WebView without an address bar. The website publishes `.well-known/assetlinks.json` for package ID `com.masiyatunda.qunda`; replace its SHA-256 fingerprint if it differs from the APK's signing certificate.

## Debug build

With the Android SDK installed, build a local debug APK:

```powershell
npm.cmd run android:sync
.\android\capacitor\gradlew.bat assembleDebug
```

Output: `android\capacitor\app\build\outputs\apk\debug\app-debug.apk`.

## Signed release APK

Keep the keystore outside the repository. For command-line signing, set these local environment variables (never add their values to source, Gradle files, or committed property files):

- `ANDROID_RELEASE_KEYSTORE_PATH`
- `ANDROID_RELEASE_STORE_PASSWORD`
- `ANDROID_RELEASE_KEY_ALIAS`
- `ANDROID_RELEASE_KEY_PASSWORD`
- `ANDROID_RELEASE_VERSION_CODE` (must exceed the published `36`)
- `ANDROID_RELEASE_VERSION_NAME`

Then run:

```powershell
npm.cmd run android:sync
.\android\capacitor\gradlew.bat assembleRelease
```

Alternatively, open the project in Android Studio and choose **Build > Generate Signed Bundle / APK > APK**. Select the QUNDA release variant, use an existing keystore or create one outside the repository, and keep the passwords local. A debug APK can be used if signing credentials are not available.

Release output: `android\capacitor\app\build\outputs\apk\release\app-release.apk`. To publish a verified release into the website download path, set the two release version variables and run:

```powershell
$env:ANDROID_RELEASE_VERSION_CODE = '37'
$env:ANDROID_RELEASE_VERSION_NAME = '37.0.0'
npm.cmd run android:package
npm.cmd run build:cloudflare
```

The packaging step requires a version code greater than the current published version and copies the APK to `qunda\download\QUNDA.apk`, updating `qunda\download\version.json`. Cloudflare Pages publishes the direct download at `/qunda/download/QUNDA.apk`; its build rejects files over the 25 MiB per-file limit. If a future APK exceeds that limit, host it on a public R2 custom domain and configure the build variable `APK_DOWNLOAD_URL` to the HTTPS APK URL.

After signing, update the fingerprint in `.well-known/assetlinks.json` if the signing certificate differs from the currently configured fingerprint. Publish the file at both `https://masiyatunda.com/.well-known/assetlinks.json` and `https://www.masiyatunda.com/.well-known/assetlinks.json`, then verify Android App Links. Before testing, remove any old QUNDA browser/PWA shortcut and install the new APK so an existing browser shortcut does not mask app-link behavior.

## GitHub Actions

The existing Android release workflow still targets the legacy root Gradle launcher. Build Capacitor releases locally with the steps above until that workflow is migrated. The repository ignores `*.jks`, `*.keystore`, signing properties, `.env` files, local SDK configuration, and generated build output.
