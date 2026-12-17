package com.speednetrupsha.billing;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.SecureRandom;

public final class NodeRuntimeBridge {
    private static final String TAG = "SpeedNetNodeBridge";
    private static final Object START_LOCK = new Object();

    private static volatile boolean nativeLibLoaded = false;
    private static volatile boolean nodeThreadStarted = false;
    private static volatile int activePort = 3000;
    private static final String NOTIFY_SECRET = generateNotifySecret();

    static {
        try {
            System.loadLibrary("node");
            System.loadLibrary("native-lib");
            nativeLibLoaded = true;
        } catch (Throwable t) {
            Log.w(TAG, "Embedded libnode.so not loaded: " + t.getMessage());
            nativeLibLoaded = false;
        }
    }

    private NodeRuntimeBridge() {}

    public static native int startNodeWithArguments(String[] arguments, String[] envPairs);

    public static boolean isNativeSupported() {
        return nativeLibLoaded;
    }

    public static String getNotifySecret() {
        return NOTIFY_SECRET;
    }

    public static int getActivePort() {
        return activePort;
    }

    public static void ensureStarted(Context rawContext) {
        if (!nativeLibLoaded) return;
        final Context ctx = rawContext.getApplicationContext();

        synchronized (START_LOCK) {
            if (nodeThreadStarted) return;
            nodeThreadStarted = true;
        }

        Thread bootThread = new Thread(() -> {
            try {
                final File filesDir = ctx.getFilesDir();
                final File cacheDir = ctx.getCacheDir();
                final File backendDir = new File(filesDir, "nodejs-backend");
                final File webDistDir = new File(filesDir, "web-dist");
                final File dataDir = new File(filesDir, "data");
                final File envFile = new File(filesDir, "speednet.env");
                final File serverJs = new File(backendDir, "server.cjs");

                if (!dataDir.exists()) dataDir.mkdirs();

                String assetVersion = readAssetText(ctx.getAssets(), "nodejs-backend/version.txt").trim();
                File stampFile = new File(filesDir, ".extracted-version");
                String currentStamp = readFileText(stampFile).trim();

                if (assetVersion.isEmpty()
                        || !assetVersion.equals(currentStamp)
                        || !serverJs.exists()
                        || !new File(webDistDir, "index.html").exists()) {
                    Log.i(TAG, "Extracting embedded SpeedNet Mobile Local assets...");
                    deleteRecursive(backendDir);
                    deleteRecursive(webDistDir);
                    copyAssetFolder(ctx.getAssets(), "nodejs-backend", backendDir);
                    copyAssetFolder(ctx.getAssets(), "public", webDistDir);
                    writeFileText(stampFile, assetVersion.isEmpty() ? "1" : assetVersion);
                }

                if (!serverJs.exists()) {
                    Log.e(TAG, "server.cjs missing after extraction.");
                    synchronized (START_LOCK) {
                        nodeThreadStarted = false;
                    }
                    return;
                }

                final String[] args = new String[] { "node", serverJs.getAbsolutePath() };
                final String[] envPairs = new String[] {
                    "NODE_ENV=production",
                    "SPEEDNET_MOBILE_LOCAL=1",
                    "SPEEDNET_MOBILE_PORT=3000",
                    "SPEEDNET_MOBILE_NOTIFY_SECRET=" + NOTIFY_SECRET,
                    "SPEEDNET_DATA_DIR=" + dataDir.getAbsolutePath(),
                    "SPEEDNET_DIST_DIR=" + webDistDir.getAbsolutePath(),
                    "SPEEDNET_RESOURCES_DIR=" + backendDir.getAbsolutePath(),
                    "SPEEDNET_ENV_FILE=" + envFile.getAbsolutePath(),
                    "HOME=" + filesDir.getAbsolutePath(),
                    "TMPDIR=" + cacheDir.getAbsolutePath()
                };

                startNodeWithArguments(args, envPairs);
            } catch (Throwable t) {
                Log.e(TAG, "Embedded Node.js failed: " + t.getMessage());
                synchronized (START_LOCK) {
                    nodeThreadStarted = false;
                }
            }
        }, "SpeedNetNodeRuntime");
        bootThread.setDaemon(true);
        bootThread.start();
    }

    public static int waitForLocalServer(Context rawContext, long timeoutMs) {
        Context ctx = rawContext.getApplicationContext();
        File dataDir = new File(ctx.getFilesDir(), "data");
        File portFile = new File(dataDir, ".mobile-port");
        long deadline = System.currentTimeMillis() + timeoutMs;

        while (System.currentTimeMillis() < deadline) {
            int candidate = activePort;
            if (portFile.exists()) {
                try {
                    int parsed = Integer.parseInt(readFileText(portFile).trim());
                    if (parsed > 0 && parsed < 65536) candidate = parsed;
                } catch (Throwable ignored) {}
            }
            if (isHealthOk(candidate)) {
                activePort = candidate;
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

    public static boolean isHealthOk(int port) {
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

    private static String generateNotifySecret() {
        byte[] buf = new byte[24];
        new SecureRandom().nextBytes(buf);
        StringBuilder sb = new StringBuilder(buf.length * 2);
        for (byte b : buf) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }

    private static String readAssetText(AssetManager assets, String assetPath) {
        try (InputStream is = assets.open(assetPath);
             BufferedReader br = new BufferedReader(new InputStreamReader(is))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line).append('\n');
            return sb.toString();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static String readFileText(File f) {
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

    private static void writeFileText(File f, String content) {
        try (FileOutputStream fos = new FileOutputStream(f)) {
            fos.write(content.getBytes("UTF-8"));
        } catch (Throwable ignored) {}
    }

    private static void deleteRecursive(File target) {
        if (!target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        target.delete();
    }

    private static void copyAssetFolder(AssetManager assets, String fromAssetPath, File toDir) throws IOException {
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

    private static void copyAssetFile(AssetManager assets, String fromAssetPath, File toFile) throws IOException {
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
