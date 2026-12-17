package com.speednetrupsha.billing;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "SpeedNetMobile";
    private static final int REQ_POST_NOTIFICATIONS = 4101;
    private boolean jsBridgeAttached = false;

    public class AndroidNotificationBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public boolean hasNotificationPermission() {
            if (!NotificationManagerCompat.from(MainActivity.this).areNotificationsEnabled()) {
                return false;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                return ContextCompat.checkSelfPermission(
                    MainActivity.this,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED;
            }
            return true;
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> requestNotificationPermissionIfNeeded());
        }

        @JavascriptInterface
        public boolean showOsNotification(String title, String body, String severity, String dedupeId) {
            if (!hasNotificationPermission()) {
                runOnUiThread(() -> requestNotificationPermissionIfNeeded());
            }
            return SpeedNetMonitorService.postAlertNotification(
                MainActivity.this,
                title,
                body,
                severity,
                dedupeId
            );
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        SpeedNetMonitorService.ensureNotificationChannels(this);
        attachJsNotificationBridge();
        requestNotificationPermissionIfNeeded();

        if (NodeRuntimeBridge.isNativeSupported()) {
            startMonitorServiceAndLoadUi();
        }
    }

    private void attachJsNotificationBridge() {
        if (jsBridgeAttached || bridge == null || bridge.getWebView() == null) return;
        jsBridgeAttached = true;
        bridge.getWebView().addJavascriptInterface(new AndroidNotificationBridge(), "speednetAndroid");
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                    this,
                    new String[] { Manifest.permission.POST_NOTIFICATIONS },
                    REQ_POST_NOTIFICATIONS
                );
            }
        }
    }

    private void startMonitorServiceAndLoadUi() {
        try {
            SpeedNetMonitorService.setMonitorEnabled(this, true);
            Intent svc = new Intent(this, SpeedNetMonitorService.class);
            svc.setAction(SpeedNetMonitorService.ACTION_START);
            ContextCompat.startForegroundService(this, svc);
        } catch (Throwable t) {
            Log.w(TAG, "Foreground service start fallback to direct Node start: " + t.getMessage());
            NodeRuntimeBridge.ensureStarted(this);
        }

        Thread waitThread = new Thread(() -> {
            int readyPort = NodeRuntimeBridge.waitForLocalServer(this, 18000);
            if (readyPort > 0) {
                final String localUrl = "http://127.0.0.1:" + readyPort + "/";
                Log.i(TAG, "Embedded Mobile Local Server ready at " + localUrl);
                runOnUiThread(() -> attachAndLoadLocalWebView(localUrl));
            } else {
                Log.w(TAG, "Local server did not respond in time; staying on default WebView.");
            }
        }, "SpeedNetUiWait");
        waitThread.start();
    }

    private void attachAndLoadLocalWebView(String localUrl) {
        if (bridge == null || bridge.getWebView() == null) return;
        WebView webView = bridge.getWebView();
        attachJsNotificationBridge();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String host = uri.getHost() != null ? uri.getHost() : "";
                String scheme = uri.getScheme() != null ? uri.getScheme() : "";
                if (("http".equals(scheme) || "https".equals(scheme)) &&
                    ("127.0.0.1".equals(host) || "localhost".equals(host))) {
                    return false;
                }
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                    startActivity(intent);
                    return true;
                } catch (Throwable ignored) {
                    return false;
                }
            }
        });

        webView.loadUrl(localUrl);
    }
}
