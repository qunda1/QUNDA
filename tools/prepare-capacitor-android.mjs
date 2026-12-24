import { copyFileSync, cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const androidRoot = path.resolve('android/capacitor');
const appRoot = path.join(androidRoot, 'app');
const resourceRoot = path.join(appRoot, 'src/main/res');
const buildFile = path.join(appRoot, 'build.gradle');
const manifestPath = path.join(appRoot, 'src/main/AndroidManifest.xml');
const config = JSON.parse(readFileSync('capacitor.config.json', 'utf8'));
const release = JSON.parse(readFileSync('qunda/download/version.json', 'utf8'));
const configuredVersionCode = process.env.ANDROID_RELEASE_VERSION_CODE;
const versionCode = configuredVersionCode ? Number(configuredVersionCode) : release.versionCode;
const versionName = process.env.ANDROID_RELEASE_VERSION_NAME || release.versionName;
const signingEnvironment = [
  'ANDROID_RELEASE_KEYSTORE_PATH',
  'ANDROID_RELEASE_STORE_PASSWORD',
  'ANDROID_RELEASE_KEY_ALIAS',
  'ANDROID_RELEASE_KEY_PASSWORD',
];
const signingConfigured = signingEnvironment.some(name => process.env[name]);

if (config.android?.path !== 'android/capacitor'
  || config.webDir !== 'android/capacitor-web'
  || config.appName !== 'QUNDA'
  || config.appId !== 'com.masiyatunda.qunda') {
  throw new Error('Capacitor paths, app name, or QUNDA application ID are misconfigured.');
}
if (!existsSync(buildFile) || !existsSync(manifestPath)) {
  throw new Error('Capacitor Android is not generated. Run npm run android:add first.');
}
if (!Number.isInteger(versionCode) || versionCode <= 0
  || typeof versionName !== 'string'
  || !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/.test(versionName)) {
  throw new Error('Android app version must be a positive version code and a non-empty version name.');
}
if (configuredVersionCode && versionCode <= release.versionCode) {
  throw new Error('Android release version must be newer than the currently published APK.');
}
if (signingConfigured && signingEnvironment.some(name => !process.env[name])) {
  throw new Error('All Android release signing environment variables must be configured.');
}

let gradle = readFileSync(buildFile, 'utf8');
if (!gradle.includes('defaultConfig {') || !gradle.includes('buildTypes {')) {
  throw new Error('Generated Android app Gradle file has an unsupported structure.');
}
gradle = gradle
  .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s+["'][^"']*["']/, `versionName "${versionName}"`);

if (signingConfigured) {
  const buildTypesIndex = gradle.indexOf('    buildTypes {');
  if (buildTypesIndex < 0) throw new Error('Generated Android app has no buildTypes block.');
  if (!gradle.includes('signingConfigs {')) {
    gradle = `${gradle.slice(0, buildTypesIndex)}    signingConfigs {
        release {
            storeFile file(System.getenv('ANDROID_RELEASE_KEYSTORE_PATH'))
            storePassword System.getenv('ANDROID_RELEASE_STORE_PASSWORD')
            keyAlias System.getenv('ANDROID_RELEASE_KEY_ALIAS')
            keyPassword System.getenv('ANDROID_RELEASE_KEY_PASSWORD')
        }
    }

${gradle.slice(buildTypesIndex)}`;
  }
  const updatedBuildTypesIndex = gradle.indexOf('    buildTypes {');
  const releaseIndex = gradle.indexOf('        release {', updatedBuildTypesIndex);
  if (releaseIndex < 0) throw new Error('Generated Android app has no release build type.');
  const configStart = releaseIndex + '        release {'.length;
  const releaseBlock = gradle.slice(configStart, gradle.indexOf('\n        }', configStart));
  if (!releaseBlock.includes('signingConfig')) {
    gradle = `${gradle.slice(0, configStart)}\n            signingConfig signingConfigs.release${gradle.slice(configStart)}`;
  }
}
writeFileSync(buildFile, gradle);

let manifest = readFileSync(manifestPath, 'utf8');
if (/android:usesCleartextTraffic\s*=\s*"true"/.test(manifest)) {
  manifest = manifest.replace(/android:usesCleartextTraffic\s*=\s*"true"/, 'android:usesCleartextTraffic="false"');
} else if (!/android:usesCleartextTraffic\s*=/.test(manifest)) {
  manifest = manifest.replace('<application', '<application android:usesCleartextTraffic="false"');
}
if (!/android\.permission\.INTERNET/.test(manifest)) {
  manifest = manifest.replace('</manifest>', '    <uses-permission android:name="android.permission.INTERNET" />\n</manifest>');
}
for (const permission of ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS']) {
  if (!manifest.includes(`android:name="${permission}"`)) {
    manifest = manifest.replace('</manifest>', `    <uses-permission android:name="${permission}" />\n</manifest>`);
  }
}
manifest = manifest.replace(/<intent-filter\b[\s\S]*?<\/intent-filter>/g, filter => {
  const isHttpAppLink = /android:name="android\.intent\.action\.VIEW"/.test(filter)
    && /android:scheme="https"/.test(filter);
  const isAppRoute = /android:path(?:Prefix|Pattern)?="\/(?:qunda|milkyway)/.test(filter);
  return isHttpAppLink && isAppRoute ? '' : filter;
});
const appLinkFilters = `            <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="masiyatunda.com" android:pathPrefix="/qunda" />
            </intent-filter>

            <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="www.masiyatunda.com" android:pathPrefix="/qunda" />
            </intent-filter>

`;
if (!manifest.includes('        </activity>')) throw new Error('Generated Android manifest has no activity closing tag.');
manifest = manifest.replace('        </activity>', `${appLinkFilters}        </activity>`);
if (!manifest.includes('android:scheme="com.masiyatunda.qunda"')) {
  const oauthFilter = `            <intent-filter android:label="QUNDA OAuth callback">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="com.masiyatunda.qunda" android:host="auth" android:path="/callback" />
            </intent-filter>

`;
  manifest = manifest.replace('        </activity>', `${oauthFilter}        </activity>`);
}
writeFileSync(manifestPath, manifest);

const legacyResources = path.resolve('app/src/main/res');
for (const name of readdirSync(legacyResources)) {
  if (!name.startsWith('mipmap-')) continue;
  const source = path.join(legacyResources, name);
  if (existsSync(source)) {
    cpSync(source, path.join(resourceRoot, name), { recursive: true, force: true });
  }
}
const launcherIcon = path.join(legacyResources, 'drawable', 'qunda_icon.png');
if (existsSync(launcherIcon)) {
  const drawable = path.join(resourceRoot, 'drawable');
  if (!existsSync(drawable)) cpSync(path.dirname(launcherIcon), drawable, { recursive: true });
  else copyFileSync(launcherIcon, path.join(drawable, 'qunda_icon.png'));
}

console.log(`Prepared Capacitor Android ${versionName} (${versionCode})${signingConfigured ? ' with local release signing' : ''}.`);
