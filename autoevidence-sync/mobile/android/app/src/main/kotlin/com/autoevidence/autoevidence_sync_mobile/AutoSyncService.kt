package com.autoevidence.autoevidence_sync_mobile

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.database.ContentObserver
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Log
import io.flutter.FlutterInjector
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.dart.DartExecutor
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.GeneratedPluginRegistrant
import java.util.concurrent.atomic.AtomicBoolean

class AutoSyncService : Service() {

    companion object {
        private const val TAG = "AutoSyncService"
        private const val CHANNEL_ID = "autoevidence_sync_watcher"
        private const val CHANNEL_NAME = "AutoEvidence Sync Watcher"
        private const val NOTIFICATION_ID = 8787
        private const val DEBOUNCE_DELAY_MS = 400L
        private const val FOLLOWUP_DELAY_MS = 3500L
        private const val SAFETY_POLL_INTERVAL_MS = 30_000L
        private const val WAKELOCK_TIMEOUT_MS = 90_000L

        private val running = AtomicBoolean(false)

        @Volatile
        private var eventSink: EventChannel.EventSink? = null

        @Volatile
        private var uiEngineAttached: Boolean = false

        @Volatile
        private var activeInstance: AutoSyncService? = null

        fun isServiceRunning(): Boolean = running.get()

        fun setUiEngineAttached(attached: Boolean) {
            uiEngineAttached = attached
        }

        fun setEventSink(sink: EventChannel.EventSink?) {
            eventSink = sink
        }

        fun updateProgressNotification(fileName: String, percent: Int) {
            activeInstance?.postProgressNotification(fileName, percent)
        }

        fun resetNotification() {
            activeInstance?.postWatchingNotification()
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var mediaObserver: ContentObserver? = null
    private var pendingSyncRunnable: Runnable? = null
    private var followUpSyncRunnable: Runnable? = null
    private var safetyPollRunnable: Runnable? = null
    private var headlessEngine: FlutterEngine? = null
    private var pendingHeadlessResync = false
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        activeInstance = this
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        running.set(true)
        registerMediaObservers()
        startSafetyPoll()
        Log.d(TAG, "Foreground watcher started")
        return START_STICKY
    }

    override fun onDestroy() {
        activeInstance = null
        running.set(false)
        pendingSyncRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingSyncRunnable = null
        followUpSyncRunnable?.let { mainHandler.removeCallbacks(it) }
        followUpSyncRunnable = null
        safetyPollRunnable?.let { mainHandler.removeCallbacks(it) }
        safetyPollRunnable = null

        mediaObserver?.let {
            contentResolver.unregisterContentObserver(it)
        }
        mediaObserver = null

        headlessEngine?.destroy()
        headlessEngine = null
        releaseWakeLock()

        Log.d(TAG, "Foreground watcher stopped")
        super.onDestroy()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        val prefs = getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
        val autoSyncEnabled = prefs.getBoolean("flutter.auto_sync_enabled", false)
        if (autoSyncEnabled) {
            try {
                val restartIntent = Intent(applicationContext, AutoSyncService::class.java)
                val pendingIntent = PendingIntent.getForegroundService(
                    applicationContext,
                    1001,
                    restartIntent,
                    PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
                )
                val alarmManager = getSystemService(Context.ALARM_SERVICE) as AlarmManager
                alarmManager.set(
                    AlarmManager.ELAPSED_REALTIME_WAKEUP,
                    SystemClock.elapsedRealtime() + 1000L,
                    pendingIntent
                )
                Log.d(TAG, "Scheduled AutoSyncService restart after task removal")
            } catch (e: Exception) {
                Log.w(TAG, "Failed to schedule restart on task removal: ${e.message}")
            }
        }
        super.onTaskRemoved(rootIntent)
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            CHANNEL_NAME,
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Monitors screen recordings and screenshots for automatic Wi-Fi sync"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("AutoEvidence Sync")
            .setContentText("AutoEvidence Sync is watching for new recordings")
            .setSmallIcon(applicationInfo.icon)
            .setOngoing(true)
            .setContentIntent(pendingIntent)
            .build()
    }

    private fun postProgressNotification(fileName: String, percent: Int) {
        if (!running.get()) return
        mainHandler.post {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val clamped = percent.coerceIn(0, 100)
            val notification = Notification.Builder(this, CHANNEL_ID)
                .setContentTitle("Uploading $clamped%")
                .setContentText(fileName)
                .setSmallIcon(applicationInfo.icon)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setProgress(100, clamped, false)
                .build()
            manager.notify(NOTIFICATION_ID, notification)
        }
    }

    private fun postWatchingNotification() {
        if (!running.get()) return
        mainHandler.post {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.notify(NOTIFICATION_ID, buildNotification())
        }
    }

    private fun registerMediaObservers() {
        if (mediaObserver != null) return

        val observer = object : ContentObserver(mainHandler) {
            override fun onChange(selfChange: Boolean) {
                super.onChange(selfChange)
                Log.d(TAG, "MediaStore onChange()")
                scheduleDebouncedSync()
            }

            override fun onChange(selfChange: Boolean, uri: Uri?) {
                super.onChange(selfChange, uri)
                Log.d(TAG, "MediaStore onChange(uri=$uri)")
                scheduleDebouncedSync()
            }
        }
        mediaObserver = observer

        contentResolver.registerContentObserver(
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
            true,
            observer
        )
        contentResolver.registerContentObserver(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            true,
            observer
        )
        contentResolver.registerContentObserver(
            MediaStore.Files.getContentUri("external"),
            true,
            observer
        )
    }

    private fun startSafetyPoll() {
        if (safetyPollRunnable != null) return
        val runnable = object : Runnable {
            override fun run() {
                if (!running.get()) return
                notifyFlutterOfMediaChange()
                mainHandler.postDelayed(this, SAFETY_POLL_INTERVAL_MS)
            }
        }
        safetyPollRunnable = runnable
        mainHandler.postDelayed(runnable, SAFETY_POLL_INTERVAL_MS)
    }

    private fun scheduleDebouncedSync() {
        // Trigger quickly (400ms) on the first MediaStore change without resetting forever
        if (pendingSyncRunnable == null) {
            val runnable = Runnable {
                pendingSyncRunnable = null
                notifyFlutterOfMediaChange()
            }
            pendingSyncRunnable = runnable
            mainHandler.postDelayed(runnable, DEBOUNCE_DELAY_MS)
        }

        // Follow-up check 3.5s after the last event to catch files that cleared IS_PENDING later
        followUpSyncRunnable?.let { mainHandler.removeCallbacks(it) }
        val followUp = Runnable {
            followUpSyncRunnable = null
            notifyFlutterOfMediaChange()
        }
        followUpSyncRunnable = followUp
        mainHandler.postDelayed(followUp, FOLLOWUP_DELAY_MS)
    }

    private fun acquireShortWakeLock() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "AutoEvidenceSync::MediaSyncWakeLock"
                ).apply {
                    setReferenceCounted(false)
                }
            }
            wakeLock?.acquire(WAKELOCK_TIMEOUT_MS)
        } catch (e: Exception) {
            Log.w(TAG, "Could not acquire wake lock: ${e.message}")
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
    }

    private fun notifyFlutterOfMediaChange() {
        acquireShortWakeLock()

        val sink = eventSink
        if (sink != null && uiEngineAttached) {
            Log.d(TAG, "Sending media_changed via EventChannel")
            sink.success("media_changed")
            return
        }

        // MainActivity UI engine is detached/closed: run headless Dart entrypoint
        if (headlessEngine != null) {
            pendingHeadlessResync = true
            Log.d(TAG, "Headless sync already active; queued follow-up sync")
            return
        }

        Log.d(TAG, "Launching headless FlutterEngine for background media sync")
        val loader = FlutterInjector.instance().flutterLoader()
        loader.startInitialization(applicationContext)
        loader.ensureInitializationComplete(applicationContext, null)

        val engine = FlutterEngine(applicationContext)
        GeneratedPluginRegistrant.registerWith(engine)
        headlessEngine = engine

        MethodChannel(engine.dartExecutor.binaryMessenger, "autoevidence/sync")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "updateProgress" -> {
                        val fileName = call.argument<String>("fileName") ?: "File"
                        val percent = call.argument<Int>("percent") ?: 0
                        postProgressNotification(fileName, percent)
                        result.success(null)
                    }
                    "resetNotification" -> {
                        postWatchingNotification()
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            }

        MethodChannel(engine.dartExecutor.binaryMessenger, "autoevidence/background_done")
            .setMethodCallHandler { call, result ->
                if (call.method == "done") {
                    result.success(null)
                    mainHandler.post {
                        headlessEngine?.destroy()
                        headlessEngine = null
                        if (pendingHeadlessResync) {
                            pendingHeadlessResync = false
                            notifyFlutterOfMediaChange()
                        } else {
                            releaseWakeLock()
                        }
                    }
                } else {
                    result.notImplemented()
                }
            }

        val entrypoint = DartExecutor.DartEntrypoint(
            loader.findAppBundlePath(),
            "backgroundMediaSyncEntrypoint"
        )
        engine.dartExecutor.executeDartEntrypoint(entrypoint)
    }
}
