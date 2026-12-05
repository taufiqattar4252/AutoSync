package com.autoevidence.autoevidence_sync_mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class BootCompletedReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) {
            return
        }

        // SharedPreferences saved by Flutter's shared_preferences plugin uses "FlutterSharedPreferences"
        // with a "flutter." prefix on all keys.
        val prefs = context.getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
        val autoSyncEnabled = prefs.getBoolean("flutter.auto_sync_enabled", false)
        val deviceToken = prefs.getString("flutter.pairing_device_token", null)

        if (!autoSyncEnabled || deviceToken.isNullOrEmpty()) {
            return
        }

        val serviceIntent = Intent(context, AutoSyncService::class.java)
        try {
            ContextCompat.startForegroundService(context, serviceIntent)
        } catch (_: Exception) {
            // WorkManager periodic sync will still act as fallback if OS restricts boot FGS
        }
    }
}
