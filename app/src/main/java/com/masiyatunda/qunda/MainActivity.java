package com.masiyatunda.qunda;

import android.Manifest;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.webkit.DownloadListener;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends AppCompatActivity {
    private static final int MEDIA_PERMISSION_REQUEST = 1001;
    private static final int FILE_CHOOSER_REQUEST = 1002;

    private WebView webView;
    private PermissionRequest pendingWebPermission;
    private ValueCallback<Uri[]> pendingFileChooser;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);

        webView = findViewById(R.id.qunda_web_view);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setSupportMultipleWindows(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                if (url != null) {
                    Uri uri = Uri.parse(url);
                    if (isApkUrl(uri)) {
                        downloadAndInstallApk(uri);
                    } else {
                        openExternalUri(uri);
                    }
                }
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(view, request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(view, Uri.parse(url));
            }

            @Override
            public void onReceivedSslError(WebView view, android.webkit.SslErrorHandler handler, android.net.http.SslError error) {
                handler.cancel();
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                requestWebPermissions(request);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFileChooser != null) {
                    pendingFileChooser.onReceiveValue(null);
                    pendingFileChooser = null;
                }
                pendingFileChooser = callback;

                try {
                    Intent intent = params.createIntent();
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    if (params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    Intent chooserIntent = Intent.createChooser(intent, "Chagua Picha au Video");
                    startActivityForResult(chooserIntent, FILE_CHOOSER_REQUEST);
                    return true;
                } catch (ActivityNotFoundException error) {
                    pendingFileChooser = null;
                    callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, R.string.external_link_unavailable, Toast.LENGTH_SHORT).show();
                    return true;
                }
            }
        });
        webView.loadUrl(routeForIntent(getIntent()).toString());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        webView.loadUrl(routeForIntent(intent).toString());
    }

    private Uri routeForIntent(Intent intent) {
        Uri incoming = intent == null ? null : intent.getData();
        if (!isQundaLink(incoming)) return Uri.parse("https://www.masiyatunda.net/qunda/");
        String urlStr = incoming.toString();
        if (urlStr.contains("masiyatunda.net/qunda") || urlStr.contains("masiyatunda.com/qunda")) {
            urlStr = urlStr.replace("https://masiyatunda.net/qunda", "https://www.masiyatunda.net/qunda")
                           .replace("https://www.masiyatunda.com/qunda", "https://www.masiyatunda.net/qunda")
                           .replace("https://masiyatunda.com/qunda", "https://www.masiyatunda.net/qunda");
        }
        return Uri.parse(urlStr);
    }

    private boolean isApkUrl(Uri uri) {
        if (uri == null) return false;
        String path = uri.getPath();
        return path != null && path.toLowerCase().endsWith(".apk");
    }

    private boolean isBlockedHost(String host) {
        if (host == null) return false;
        String lower = host.toLowerCase();
        return lower.contains("exploreonlineresult.com");
    }

    private boolean isQundaLink(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) return false;
        String host = uri.getHost();
        if (isBlockedHost(host)) return false;
        String path = uri.getPath();
        return host != null
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && (host.equalsIgnoreCase("masiyatunda.net") || host.equalsIgnoreCase("www.masiyatunda.net")
                || host.equalsIgnoreCase("masiyatunda.com") || host.equalsIgnoreCase("www.masiyatunda.com")
                || host.endsWith(".pages.dev"))
            && path != null
            && (path.equals("/qunda") || path.equals("/qunda/") || path.startsWith("/qunda/"))
            && !isApkUrl(uri);
    }

    private boolean handleNavigation(WebView view, Uri uri) {
        if (uri == null) return true;
        String urlStr = uri.toString();
        String host = uri.getHost();
        String scheme = uri.getScheme();

        if (isBlockedHost(host) || urlStr.toLowerCase().contains("exploreonlineresult.com")) {
            return true;
        }

        if (isApkUrl(uri)) {
            downloadAndInstallApk(uri);
            return true;
        }

        if (isQundaLink(uri)) {
            String secureUrl = urlStr.replace("https://masiyatunda.net/qunda", "https://www.masiyatunda.net/qunda")
                                     .replace("https://www.masiyatunda.com/qunda", "https://www.masiyatunda.net/qunda")
                                     .replace("https://masiyatunda.com/qunda", "https://www.masiyatunda.net/qunda");
            if (host != null) {
                view.loadUrl(secureUrl);
                return true;
            }
            return false;
        }

        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            if ("https".equalsIgnoreCase(scheme)) {
                openExternalUri(uri);
            }
            return true;
        }

        if ("mailto".equalsIgnoreCase(scheme) || "tel".equalsIgnoreCase(scheme) || "sms".equalsIgnoreCase(scheme)) {
            openExternalUri(uri);
            return true;
        }
        return true;
    }

    private void downloadAndInstallApk(Uri uri) {
        if (uri == null) return;
        try {
            String fileName = "QUNDA.apk";
            String path = uri.getPath();
            if (path != null && path.contains("/")) {
                String name = path.substring(path.lastIndexOf('/') + 1);
                if (name.toLowerCase().endsWith(".apk")) {
                    fileName = name;
                }
            }

            File destinationFile = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), fileName);
            if (destinationFile.exists()) {
                destinationFile.delete();
            }

            DownloadManager.Request request = new DownloadManager.Request(uri);
            request.setTitle("Inapakua QUNDA APK...");
            request.setDescription("Inapakua sasisho la QUNDA");
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationUri(Uri.fromFile(destinationFile));
            request.setMimeType("application/vnd.android.package-archive");

            DownloadManager downloadManager = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (downloadManager != null) {
                long downloadId = downloadManager.enqueue(request);
                Toast.makeText(this, "Upakuaji wa QUNDA APK umeanza...", Toast.LENGTH_SHORT).show();

                BroadcastReceiver receiver = new BroadcastReceiver() {
                    @Override
                    public void onReceive(Context context, Intent intent) {
                        long completedId = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
                        if (completedId == downloadId) {
                            try {
                                unregisterReceiver(this);
                            } catch (Exception ignored) {}
                            promptApkInstall(destinationFile);
                        }
                    }
                };

                IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
                ContextCompat.registerReceiver(this, receiver, filter, ContextCompat.RECEIVER_EXPORTED);
            } else {
                openExternalUri(uri);
            }
        } catch (Exception e) {
            openExternalUri(uri);
        }
    }

    private void promptApkInstall(File apkFile) {
        if (apkFile == null || !apkFile.exists()) {
            Toast.makeText(this, "Kosa: Faili la APK halikupatikana.", Toast.LENGTH_SHORT).show();
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!getPackageManager().canRequestPackageInstalls()) {
                Toast.makeText(this, "Ruhusu upakuaji wa programu zisizojulikana kwanza.", Toast.LENGTH_LONG).show();
                try {
                    Intent settingsIntent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                    settingsIntent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(settingsIntent);
                } catch (Exception ignored) {}
                return;
            }
        }

        try {
            Uri apkUri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", apkFile);
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(installIntent);
        } catch (Exception e) {
            Toast.makeText(this, "Imefeli kufungua kisakinishi cha APK.", Toast.LENGTH_SHORT).show();
        }
    }

    private void openExternalUri(Uri uri) {
        if (uri == null) return;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, R.string.external_link_unavailable, Toast.LENGTH_SHORT).show();
        }
    }

    private void requestWebPermissions(PermissionRequest request) {
        if (request == null) return;
        if (pendingWebPermission != null) {
            try { pendingWebPermission.deny(); } catch (Exception ignored) {}
            pendingWebPermission = null;
        }
        List<String> permissions = requiredRuntimePermissions(request);
        List<String> missing = new ArrayList<>();
        for (String permission : permissions) {
            if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) missing.add(permission);
        }
        if (missing.isEmpty()) {
            request.grant(request.getResources());
            return;
        }
        pendingWebPermission = request;
        requestPermissions(missing.toArray(new String[0]), MEDIA_PERMISSION_REQUEST);
    }

    private List<String> requiredRuntimePermissions(PermissionRequest request) {
        List<String> permissions = new ArrayList<>();
        if (request == null || request.getResources() == null) return permissions;
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                if (!permissions.contains(Manifest.permission.RECORD_AUDIO)) permissions.add(Manifest.permission.RECORD_AUDIO);
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                if (!permissions.contains(Manifest.permission.CAMERA)) permissions.add(Manifest.permission.CAMERA);
            }
        }
        return permissions;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != MEDIA_PERMISSION_REQUEST || pendingWebPermission == null) return;
        PermissionRequest request = pendingWebPermission;
        pendingWebPermission = null;
        List<String> required = requiredRuntimePermissions(request);
        for (String permission : required) {
            if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) {
                request.deny();
                return;
            }
        }
        request.grant(request.getResources());
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (pendingFileChooser != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK) {
                    if (data != null) {
                        String dataString = data.getDataString();
                        ClipData clipData = data.getClipData();
                        if (clipData != null && clipData.getItemCount() > 0) {
                            results = new Uri[clipData.getItemCount()];
                            for (int i = 0; i < clipData.getItemCount(); i++) {
                                results[i] = clipData.getItemAt(i).getUri();
                            }
                        } else if (dataString != null) {
                            results = new Uri[]{Uri.parse(dataString)};
                        } else if (data.getData() != null) {
                            results = new Uri[]{data.getData()};
                        }
                    }
                    if (results == null) {
                        results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                    }
                }
                pendingFileChooser.onReceiveValue(results);
                pendingFileChooser = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (pendingWebPermission != null) pendingWebPermission.deny();
        if (pendingFileChooser != null) pendingFileChooser.onReceiveValue(null);
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
