package com.speednetrupsha.billing;

import android.content.Intent;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.getcapacitor.BridgeActivity;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "SpeedNetMobile";
    private static volatile boolean nativeLibLoaded = false;
    private static volatile boolean nodeThreadStarted = false;
    private static volatile int activePort = 3000;

    static {
        try {
            System.loadLibrary("node");
            System.loadLibrary("native-lib");
            nativeLibLoaded = true;
        } catch (Throwable t) {
            Log.w(TAG, "Embedded libnode.so not loaded (fallback to Capacitor mode): " + t.getMessage());
            nativeLibLoaded = false;
        }
    }

    public native int startNodeWithArguments(String[] arguments, String[] envPairs);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (nativeLibLoaded) {
            startEmbeddedLocalServerAndLoad();
        }
    }

    private void startEmbeddedLocalServerAndLoad() {
        final File filesDir = getFilesDir();
        final File cacheDir = getCacheDir();
        final File backendDir = new File(filesDir, "nodejs-backend");
        final File webDistDir = new File(filesDir, "web-dist");
        final File dataDir = new File(filesDir, "data");
        final File envFile = new File(filesDir, "speednet.env");
        final File serverJs = new File(backendDir, "server.cjs");

        Thread bootThread = new Thread(() -> {
            try {
                if (!dataDir.exists()) dataDir.mkdirs();

                String assetVersion = readAssetText("nodejs-backend/version.txt").trim();
                File stampFile = new File(filesDir, ".extracted-version");
                String currentStamp = readFileText(stampFile).trim();

                if (assetVersion.isEmpty() || !assetVersion.equals(currentStamp) || !serverJs.exists() || !new File(webDistDir, "index.html").exists()) {
                    Log.i(TAG, "Extracting embedded SpeedNet Mobile Local assets...");
                    deleteRecursive(backendDir);
                    deleteRecursive(webDistDir);
                    copyAssetFolder(getAssets(), "nodejs-backend", backendDir);
                    copyAssetFolder(getAssets(), "public", webDistDir);
                    writeFileText(stampFile, assetVersion.isEmpty() ? "1" : assetVersion);
                }

                if (!nodeThreadStarted && serverJs.exists()) {
                    nodeThreadStarted = true;
                    final String[] args = new String[] { "node", serverJs.getAbsolutePath() };
                    final String[] envPairs = new String[] {
                        "NODE_ENV=production",
                        "SPEEDNET_MOBILE_LOCAL=1",
                        "SPEEDNET_MOBILE_PORT=3000",
                        "SPEEDNET_DATA_DIR=" + dataDir.getAbsolutePath(),
                        "SPEEDNET_DIST_DIR=" + webDistDir.getAbsolutePath(),
                        "SPEEDNET_RESOURCES_DIR=" + backendDir.getAbsolutePath(),
                        "SPEEDNET_ENV_FILE=" + envFile.getAbsolutePath(),
                        "HOME=" + filesDir.getAbsolutePath(),
                        "TMPDIR=" + cacheDir.getAbsolutePath()
                    };
                    Thread nodeThread = new Thread(() -> {
                        try {
                            startNodeWithArguments(args, envPairs);
                        } catch (Throwable t) {
                            Log.e(TAG, "Embedded Node.js exited with error: " + t.getMessage());
                        }
                    }, "SpeedNetNodeRuntime");
                    nodeThread.setDaemon(true);
                    nodeThread.start();
                }

                // Wait for http://127.0.0.1:<port>/api/health to respond 200 OK
                int readyPort = waitForLocalServer(dataDir, 15000);
                if (readyPort > 0) {
                    activePort = readyPort;
                    final String localUrl = "http://127.0.0.1:" + readyPort + "/";
                    Log.i(TAG, "Embedded Mobile Local Server ready at " + localUrl);
                    runOnUiThread(() -> attachAndLoadLocalWebView(localUrl));
                } else {
                    Log.w(TAG, "Local server did not respond in time; staying on default WebView.");
                }
            } catch (Throwable t) {
                Log.e(TAG, "Failed to boot embedded local server: " + t.getMessage());
            }
        }, "SpeedNetMobileBoot");
        bootThread.start();
    }

    private void attachAndLoadLocalWebView(String localUrl) {
        if (bridge == null || bridge.getWebView() == null) return;
        WebView webView = bridge.getWebView();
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
                // Open tel:, WhatsApp, Customer Router login pages, and GitHub links in native Android apps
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

    private int waitForLocalServer(File dataDir, long timeoutMs) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        File portFile = new File(dataDir, ".mobile-port");
        while (System.currentTimeMillis() < deadline) {
            int candidate = activePort;
            if (portFile.exists()) {
                try {
                    int parsed = Integer.parseInt(readFileText(portFile).trim());
                    if (parsed > 0 && parsed < 65536) candidate = parsed;
                } catch (Throwable ignored) {}
            }
            if (isHealthOk(candidate)) {
                return candidate;
            }
            try {
                Thread.sleep(120);
            } catch (InterruptedException ignored) {
                break;
            }
        }
        return -1;
    }

    private boolean isHealthOk(int port) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL("http://127.0.0.1:" + port + "/api/health");
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(400);
            conn.setReadTimeout(400);
            conn.setRequestMethod("GET");
            return conn.getResponseCode() == 200;
        } catch (Throwable ignored) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String readAssetText(String assetPath) {
        try (InputStream is = getAssets().open(assetPath);
             BufferedReader br = new BufferedReader(new InputStreamReader(is))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line).append('\n');
            return sb.toString();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private String readFileText(File f) {
        if (!f.exists()) return "";
        try (InputStream is = new FileInputStream(f);
             BufferedReader br = new BufferedReader(new InputStreamReader(is))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line).append('\n');
            return sb.toString();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private void writeFileText(File f, String content) {
        try (FileOutputStream fos = new FileOutputStream(f)) {
            fos.write(content.getBytes("UTF-8"));
        } catch (Throwable ignored) {}
    }

    private void deleteRecursive(File target) {
        if (!target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        target.delete();
    }

    private void copyAssetFolder(AssetManager assets, String fromAssetPath, File toDir) throws IOException {
        String[] entries = assets.list(fromAssetPath);
        if (entries == null || entries.length == 0) {
            copyAssetFile(assets, fromAssetPath, toDir);
            return;
        }
        if (!toDir.exists()) toDir.mkdirs();
        for (String entry : entries) {
            String childAsset = fromAssetPath + "/" + entry;
            File childOut = new File(toDir, entry);
            String[] sub = assets.list(childAsset);
            if (sub != null && sub.length > 0) {
                copyAssetFolder(assets, childAsset, childOut);
            } else {
                copyAssetFile(assets, childAsset, childOut);
            }
        }
    }

    private void copyAssetFile(AssetManager assets, String fromAssetPath, File toFile) throws IOException {
        File parent = toFile.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        try (InputStream in = assets.open(fromAssetPath);
             FileOutputStream out = new FileOutputStream(toFile)) {
            byte[] buf = new byte[16384];
            int len;
            while ((len = in.read(buf)) > 0) {
                out.write(buf, 0, len);
            }
        }
    }
}
