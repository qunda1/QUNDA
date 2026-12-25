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
                    return handleNavigation(request.getUrl());
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    return handleNavigation(Uri.parse(url));
                }
            });
        }
    }

    private boolean isSiteUrl(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) return false;
        String host = uri.getHost();
        return host != null
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && (host.equalsIgnoreCase("masiyatunda.com") || host.equalsIgnoreCase("www.masiyatunda.com"));
    }

    private boolean handleNavigation(Uri uri) {
        if (isSiteUrl(uri)) return false;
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
