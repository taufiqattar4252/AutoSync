package com.autoevidence.autoevidence_sync_mobile

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {

    companion object {
        private const val SYNC_CHANNEL = "autoevidence/sync"
        private const val MEDIA_EVENTS_CHANNEL = "autoevidence/media_events"
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        AutoSyncService.setUiEngineAttached(true)

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, SYNC_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "startService" -> {
                        val intent = Intent(this, AutoSyncService::class.java)
                        ContextCompat.startForegroundService(this, intent)
                        result.success(true)
                    }
                    "stopService" -> {
                        val intent = Intent(this, AutoSyncService::class.java)
                        stopService(intent)
                        result.success(true)
                    }
                    "isRunning" -> {
                        result.success(AutoSyncService.isServiceRunning())
                    }
                    "openBatteryOptimizationSettings" -> {
                        openBatteryOptimizationSettings()
                        result.success(true)
                    }
                    "updateProgress" -> {
                        val fileName = call.argument<String>("fileName") ?: "File"
                        val percent = call.argument<Int>("percent") ?: 0
                        AutoSyncService.updateProgressNotification(fileName, percent)
                        result.success(null)
                    }
                    "resetNotification" -> {
                        AutoSyncService.resetNotification()
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            }

        EventChannel(flutterEngine.dartExecutor.binaryMessenger, MEDIA_EVENTS_CHANNEL)
            .setStreamHandler(object : EventChannel.StreamHandler {
                override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                    AutoSyncService.setEventSink(events)
                }

                override fun onCancel(arguments: Any?) {
                    AutoSyncService.setEventSink(null)
                }
            })
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        // Clear EventSink before FlutterJNI detaches so AutoSyncService falls back
        // to the headless FlutterEngine instead of sending to a dead UI engine.
        AutoSyncService.setUiEngineAttached(false)
        AutoSyncService.setEventSink(null)
        super.cleanUpFlutterEngine(flutterEngine)
    }

    override fun onDestroy() {
        AutoSyncService.setUiEngineAttached(false)
        AutoSyncService.setEventSink(null)
        super.onDestroy()
    }

    private fun openBatteryOptimizationSettings() {
        val directIntent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:$packageName")
        }
        try {
            startActivity(directIntent)
            return
        } catch (_: Exception) {
        }

        val batteryIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
        try {
            startActivity(batteryIntent)
        } catch (_: Exception) {
            val appDetailsIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.fromParts("package", packageName, null)
            }
            startActivity(appDetailsIntent)
        }
    }
}
