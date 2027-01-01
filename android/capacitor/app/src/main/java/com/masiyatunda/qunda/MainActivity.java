package com.masiyatunda.qunda;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.PowerManager;
import android.net.Uri;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.content.ActivityNotFoundException;

import androidx.core.app.NotificationCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        registerPlugin(QundaAudioPlugin.class);

        WebView webView = getBridge().getWebView();
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            settings.setSupportMultipleWindows(false);
            settings.setAllowFileAccess(true);
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);
            settings.setDatabaseEnabled(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            }

            webView.setWebChromeClient(new WebChromeClient() {
                @Override
                public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                    if (MainActivity.this.filePathCallback != null) {
                        MainActivity.this.filePathCallback.onReceiveValue(null);
                    }
                    MainActivity.this.filePathCallback = filePathCallback;
                    Intent intent = fileChooserParams.createIntent();
                    try {
                        startActivityForResult(intent, FILE_CHOOSER_REQUEST_CODE);
                    } catch (ActivityNotFoundException e) {
                        MainActivity.this.filePathCallback = null;
                        Toast.makeText(MainActivity.this, "File browser unavailable", Toast.LENGTH_SHORT).show();
                        return false;
                    }
                    return true;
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

                @Override
                public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
                    super.onReceivedError(view, request, error);
                }
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                String dataString = data.getDataString();
                if (dataString != null) {
                    results = new Uri[]{Uri.parse(dataString)};
                } else if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        } else {
            super.onActivityResult(requestCode, resultCode, data);
        }
    }

    private boolean isSiteUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null) return true;
        String host = uri.getHost();
        if ("capacitor".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            if (host == null || host.isEmpty() || "localhost".equalsIgnoreCase(host) || "fqruvgmwvxfqghuamdcq.supabase.co".equalsIgnoreCase(host)) return true;
            if ("masiyatunda.net".equalsIgnoreCase(host) || "www.masiyatunda.net".equalsIgnoreCase(host)) {
                String path = uri.getPath();
                if (path == null || path.isEmpty() || path.startsWith("/qunda") || path.startsWith("/api") || path.startsWith("/auth")) return true;
            }
        }
        return false;
    }

    private boolean isHttpsR2OrApk(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) return false;
        String host = uri.getHost();
        String path = uri.getPath();
        return (path != null && path.toLowerCase().endsWith(".apk"))
            || (host != null && host.toLowerCase().endsWith(".r2.dev"));
    }

    private boolean handleNavigation(WebView view, Uri uri) {
        if (uri == null) return true;
        String urlStr = uri.toString();
        String host = uri.getHost();

        if (isHttpsR2OrApk(uri)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (ActivityNotFoundException error) {
                Toast.makeText(this, R.string.external_link_unavailable, Toast.LENGTH_SHORT).show();
            }
            return true;
        }

        if (isSiteUrl(uri)) {
            if ("masiyatunda.net".equalsIgnoreCase(host)) {
                String secureUrl = urlStr.replaceFirst("^https://masiyatunda\\.net", "https://www.masiyatunda.net");
                view.loadUrl(secureUrl);
                return true;
            }
            return false;
        }

        // Block all external / parking redirects (return true)
        String scheme = uri.getScheme();
        if ("mailto".equalsIgnoreCase(scheme) || "tel".equalsIgnoreCase(scheme) || "sms".equalsIgnoreCase(scheme)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (ActivityNotFoundException error) {
                Toast.makeText(this, R.string.external_link_unavailable, Toast.LENGTH_SHORT).show();
            }
        }
        return true;
    }

    @CapacitorPlugin(name = "MilkyWayNative")
    public static class QundaAudioPlugin extends Plugin {
        @PluginMethod
        public void syncBackgroundAudio(PluginCall call) {
            boolean mediaActive = call.getBoolean("mediaActive", false);
            boolean micActive = call.getBoolean("microphoneActive", false);
            Context context = getContext();
            Intent intent = new Intent(context, QundaAudioService.class);
            intent.putExtra("active", mediaActive || micActive);
            if (mediaActive || micActive) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent);
                } else {
                    context.startService(intent);
                }
            } else {
                context.stopService(intent);
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        }
    }

    public static class QundaAudioService extends Service {
        private static final String CHANNEL_ID = "qunda_audio_channel";
        private PowerManager.WakeLock wakeLock;
        private AudioManager audioManager;
        private AudioFocusRequest audioFocusRequest;

        @Override
        public void onCreate() {
            super.onCreate();
            createNotificationChannel();
        }

        @Override
        public int onStartCommand(Intent intent, int flags, int startId) {
            boolean active = intent == null || intent.getBooleanExtra("active", true);
            if (active) {
                Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
                        .setContentTitle("QUNDA LIVE & Audio")
                        .setContentText("Playing live audio/media in background")
                        .setSmallIcon(android.R.drawable.ic_media_play)
                        .setPriority(NotificationCompat.PRIORITY_LOW)
                        .setOngoing(true)
                        .build();
                startForeground(1001, notification);
                acquireWakeLockAndFocus();
            } else {
                releaseWakeLockAndFocus();
                stopForeground(true);
                stopSelf();
            }
            return START_STICKY;
        }

        private void acquireWakeLockAndFocus() {
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null && (wakeLock == null || !wakeLock.isHeld())) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "QUNDA::AudioWakeLock");
                    wakeLock.acquire(4 * 3600 * 1000L);
                }
                audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                if (audioManager != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                                .setAudioAttributes(new AudioAttributes.Builder()
                                        .setUsage(AudioAttributes.USAGE_MEDIA)
                                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                                        .build())
                                .build();
                        audioManager.requestAudioFocus(audioFocusRequest);
                    } else {
                        audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
                    }
                }
            } catch (Exception ignored) {}
        }

        private void releaseWakeLockAndFocus() {
            try {
                if (wakeLock != null && wakeLock.isHeld()) {
                    wakeLock.release();
                    wakeLock = null;
                }
                if (audioManager != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest != null) {
                        audioManager.abandonAudioFocusRequest(audioFocusRequest);
                        audioFocusRequest = null;
                    } else {
                        audioManager.abandonAudioFocus(null);
                    }
                }
            } catch (Exception ignored) {}
        }

        private void createNotificationChannel() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "QUNDA Audio Service", NotificationManager.IMPORTANCE_LOW);
                NotificationManager manager = getSystemService(NotificationManager.class);
                if (manager != null) manager.createNotificationChannel(channel);
            }
        }

        @Override
        public IBinder onBind(Intent intent) {
            return null;
        }

        @Override
        public void onDestroy() {
            releaseWakeLockAndFocus();
            super.onDestroy();
        }
    }
}
