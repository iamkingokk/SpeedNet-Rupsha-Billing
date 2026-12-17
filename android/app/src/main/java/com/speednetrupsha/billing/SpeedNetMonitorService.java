package com.speednetrupsha.billing;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

public class SpeedNetMonitorService extends Service {
    private static final String TAG = "SpeedNetMonitorSvc";

    public static final String ACTION_START = "com.speednetrupsha.billing.ACTION_START_MONITOR";
    public static final String ACTION_STOP = "com.speednetrupsha.billing.ACTION_STOP_MONITOR";

    private static final String PREFS_NAME = "speednet_monitor_prefs";
    private static final String KEY_MONITOR_ENABLED = "monitor_enabled";

    private static final String CHANNEL_SERVICE_ID = "speednet_monitor_service";
    private static final String CHANNEL_ALERTS_ID = "speednet_live_alerts_v2";
    private static final int FOREGROUND_NOTIF_ID = 1001;

    private static final Object ALERT_LOCK = new Object();
    private static final LinkedHashSet<String> DELIVERED_ALERT_IDS = new LinkedHashSet<>();
    private static final AtomicInteger ALERT_NOTIF_SEQ = new AtomicInteger(2000);

    private final AtomicBoolean pollingActive = new AtomicBoolean(false);
    private Thread pollerThread = null;
    private String lastStatusText = "MikroTik 24/7 লাইভ মনিটরিং চালু আছে";

    public static boolean isMonitorEnabled(Context ctx) {
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        return prefs.getBoolean(KEY_MONITOR_ENABLED, true);
    }

    public static void setMonitorEnabled(Context ctx, boolean enabled) {
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        prefs.edit().putBoolean(KEY_MONITOR_ENABLED, enabled).apply();
    }

    public static void ensureNotificationChannels(Context rawCtx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        Context ctx = rawCtx.getApplicationContext();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;

        // 1. Silent low-priority ongoing service indicator
        NotificationChannel serviceChannel = new NotificationChannel(
            CHANNEL_SERVICE_ID,
            "SpeedNet 24/7 Background Monitor",
            NotificationManager.IMPORTANCE_LOW
        );
        serviceChannel.setDescription("অ্যাপ কেটে দিলেও ব্যাকগ্রাউন্ডে MikroTik লাইভ মনিটরিং চালু রাখে।");
        serviceChannel.setShowBadge(false);
        nm.createNotificationChannel(serviceChannel);

        // 2. High-priority Heads-Up Pop-Up + Lock-Screen + Sound + Vibration channel
        NotificationChannel alertChannel = new NotificationChannel(
            CHANNEL_ALERTS_ID,
            "SpeedNet Live Network & Admin Alerts",
            NotificationManager.IMPORTANCE_HIGH
        );
        alertChannel.setDescription("Link Down, Still Offline, Back Online এবং Admin পপ-আপ নোটিফিকেশন।");
        alertChannel.enableLights(true);
        alertChannel.setLightColor(Color.parseColor("#059669"));
        alertChannel.enableVibration(true);
        alertChannel.setVibrationPattern(new long[] { 0, 350, 180, 350 });
        alertChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        alertChannel.setBypassDnd(true);
        Uri defaultSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        AudioAttributes audioAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        alertChannel.setSound(defaultSound, audioAttrs);
        nm.createNotificationChannel(alertChannel);
    }

    /**
     * Fires a real Android OS Heads-Up & Lock-Screen Notification with sound + vibration.
     * Shared by both the 24/7 background Foreground Service AND foreground JS bridge (Test Popup / Live alerts).
     */
    public static boolean postAlertNotification(
        Context rawCtx,
        String title,
        String body,
        String severity,
        String dedupeId
    ) {
        Context ctx = rawCtx.getApplicationContext();
        String cleanId = dedupeId != null ? dedupeId.trim() : "";
        if (!cleanId.isEmpty()) {
            synchronized (ALERT_LOCK) {
                if (DELIVERED_ALERT_IDS.contains(cleanId)) {
                    return false;
                }
                DELIVERED_ALERT_IDS.add(cleanId);
                while (DELIVERED_ALERT_IDS.size() > 300) {
                    Iterator<String> it = DELIVERED_ALERT_IDS.iterator();
                    if (it.hasNext()) {
                        it.next();
                        it.remove();
                    } else {
                        break;
                    }
                }
            }
        }

        ensureNotificationChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return false;

        int notifId = ALERT_NOTIF_SEQ.incrementAndGet();
        if (notifId > 2900) {
            ALERT_NOTIF_SEQ.set(2000);
            notifId = 2001;
        }

        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
            ctx,
            notifId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        int accentColor = "critical".equals(severity)
            ? Color.parseColor("#e11d48")
            : "warning".equals(severity)
                ? Color.parseColor("#d97706")
                : Color.parseColor("#059669");

        Uri defaultSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        String safeTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "SpeedNet Live Alert";
        String safeBody = body != null ? body.trim() : "";

        Notification notif = new NotificationCompat.Builder(ctx, CHANNEL_ALERTS_ID)
            .setSmallIcon(R.drawable.ic_stat_speednet)
            .setColor(accentColor)
            .setContentTitle(safeTitle)
            .setContentText(safeBody)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(safeBody))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setSound(defaultSound)
            .setVibrate(new long[] { 0, 350, 180, 350 })
            .setAutoCancel(true)
            .setContentIntent(openPi)
            .build();

        nm.notify(notifId, notif);
        return true;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureNotificationChannels(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;

        if (ACTION_STOP.equals(action)) {
            setMonitorEnabled(this, false);
            pollingActive.set(false);
            if (pollerThread != null) {
                pollerThread.interrupt();
                pollerThread = null;
            }
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }

        setMonitorEnabled(this, true);
        startForegroundSafe(buildOngoingNotification(lastStatusText));

        if (NodeRuntimeBridge.isNativeSupported()) {
            NodeRuntimeBridge.ensureStarted(this);
            startAlertPollerLoop();
        }

        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        pollingActive.set(false);
        if (pollerThread != null) {
            pollerThread.interrupt();
            pollerThread = null;
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startForegroundSafe(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceCompat.startForeground(
                    this,
                    FOREGROUND_NOTIF_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                );
            } else {
                startForeground(FOREGROUND_NOTIF_ID, notification);
            }
        } catch (Throwable t) {
            Log.e(TAG, "startForeground failed: " + t.getMessage());
        }
    }

    private Notification buildOngoingNotification(String subtitle) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
            this,
            100,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent stopIntent = new Intent(this, SpeedNetMonitorService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(
            this,
            101,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        return new NotificationCompat.Builder(this, CHANNEL_SERVICE_ID)
            .setSmallIcon(R.drawable.ic_stat_speednet)
            .setColor(Color.parseColor("#059669"))
            .setContentTitle("SpeedNet Rupsha · 24/7 Live Monitor")
            .setContentText(subtitle)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openPi)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopPi)
            .build();
    }

    private void startAlertPollerLoop() {
        if (!pollingActive.compareAndSet(false, true)) return;

        pollerThread = new Thread(() -> {
            int readyPort = NodeRuntimeBridge.waitForLocalServer(this, 20000);
            if (readyPort <= 0) {
                Log.w(TAG, "Embedded server did not become ready for background alerts.");
                pollingActive.set(false);
                return;
            }

            while (pollingActive.get()) {
                try {
                    pollLocalAlertsOnce(NodeRuntimeBridge.getActivePort());
                } catch (Throwable ignored) {
                    // keep resilient background monitor alive
                }
                try {
                    Thread.sleep(3500);
                } catch (InterruptedException ignored) {
                    break;
                }
            }
            pollingActive.set(false);
        }, "SpeedNetAlertPoller");
        pollerThread.setDaemon(true);
        pollerThread.start();
    }

    private void pollLocalAlertsOnce(int port) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL("http://127.0.0.1:" + port + "/api/mobile-local/alerts");
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(1500);
            conn.setReadTimeout(2000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("x-mobile-notify-secret", NodeRuntimeBridge.getNotifySecret());

            if (conn.getResponseCode() != 200) return;

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }

            JSONObject json = new JSONObject(sb.toString());
            boolean mkConnected = json.optBoolean("mikrotikConnected", false);
            int onlineCount = json.optInt("onlineCount", 0);
            int offlineCount = json.optInt("offlineCount", 0);

            String nextStatus = mkConnected
                ? ("MikroTik Live · Online: " + onlineCount + " · Offline: " + offlineCount)
                : "লোকাল ইঞ্জিন চালু · Online DB সংযুক্ত";
            if (!nextStatus.equals(lastStatusText)) {
                lastStatusText = nextStatus;
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.notify(FOREGROUND_NOTIF_ID, buildOngoingNotification(lastStatusText));
                }
            }

            JSONArray alerts = json.optJSONArray("alerts");
            if (alerts == null || alerts.length() == 0) return;

            for (int i = alerts.length() - 1; i >= 0; i--) {
                JSONObject item = alerts.optJSONObject(i);
                if (item == null) continue;
                String id = item.optString("id", "").trim();
                String title = item.optString("title", "SpeedNet Live Alert");
                String body = item.optString("body", "");
                String severity = item.optString("severity", "info");
                postAlertNotification(this, title, body, severity, id);
            }
        } catch (Throwable ignored) {
            // ignore transient local read hiccup
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
