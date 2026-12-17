package com.speednetrupsha.billing;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import androidx.core.content.ContextCompat;

import java.io.File;

public class BootReceiver extends BroadcastReceiver {
    private static final String TAG = "SpeedNetBootReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }
        if (!SpeedNetMonitorService.isMonitorEnabled(context)) return;

        // Only auto-start background monitor after reboot if the user has already initialized the app
        File dbFile = new File(new File(context.getFilesDir(), "data"), "speednet-db.json");
        if (!dbFile.exists()) return;

        try {
            Intent svc = new Intent(context, SpeedNetMonitorService.class);
            svc.setAction(SpeedNetMonitorService.ACTION_START);
            ContextCompat.startForegroundService(context, svc);
        } catch (Throwable t) {
            Log.w(TAG, "Auto-start background monitor skipped: " + t.getMessage());
        }
    }
}
