package com.masiyatunda.qunda;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        WebView webView = getBridge().getWebView();
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            settings.setSupportMultipleWindows(false);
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
        }
    }

    private boolean isSiteUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null) return true;
        if ("capacitor".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme)) {
            String host = uri.getHost();
            if (host == null || host.isEmpty() || "localhost".equalsIgnoreCase(host)) return true;
            if (host != null && (host.equalsIgnoreCase("masiyatunda.com") || host.equalsIgnoreCase("www.masiyatunda.com") || host.endsWith(".pages.dev"))) {
                String path = uri.getPath();
                if (path != null && (path.equals("/qunda/") || path.startsWith("/qunda/"))) return true;
            }
        }
        return false;
    }

    private boolean handleNavigation(WebView view, Uri uri) {
        if (isSiteUrl(uri)) {
            String host = uri.getHost();
            if (host != null && host.equalsIgnoreCase("masiyatunda.com")) {
                String secureUrl = uri.toString().replace("https://masiyatunda.com/qunda", "https://www.masiyatunda.com/qunda");
                view.loadUrl(secureUrl);
                return true;
            }
            return false;
        }
        String scheme = uri == null ? null : uri.getScheme();
        if (!"https".equalsIgnoreCase(scheme)
            && !"http".equalsIgnoreCase(scheme)
            && !"mailto".equalsIgnoreCase(scheme)
            && !"tel".equalsIgnoreCase(scheme)
            && !"sms".equalsIgnoreCase(scheme)) return true;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, R.string.external_link_unavailable, Toast.LENGTH_SHORT).show();
        }
        return true;
    }
}
