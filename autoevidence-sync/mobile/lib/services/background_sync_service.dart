import 'dart:ui';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:workmanager/workmanager.dart';

import 'storage_service.dart';
import 'sync_coordinator.dart';

const String _periodicTaskUniqueName = 'autoevidence_periodic_sync';
const String _periodicTaskName = 'autoevidencePeriodicSync';

/// Headless background entrypoint called by AutoSyncService when MainActivity is not open.
@pragma('vm:entry-point')
Future<void> backgroundMediaSyncEntrypoint() async {
  WidgetsFlutterBinding.ensureInitialized();
  DartPluginRegistrant.ensureInitialized();

  try {
    final storage = StorageService();
    final config = await storage.loadPairingConfig();
    final autoSyncEnabled = await storage.loadAutoSyncEnabled();
    if (config != null && autoSyncEnabled) {
      await SyncCoordinator.instance.triggerSync(
        config: config,
        requestPermissionIfNeeded: false,
        quickRecentOnly: true,
      );
    }
  } finally {
    try {
      const doneChannel = MethodChannel('autoevidence/background_done');
      await doneChannel.invokeMethod<void>('done');
    } catch (_) {
      // Ignore if channel is no longer attached
    }
  }
}

/// WorkManager periodic background callback (every 15 minutes fallback).
@pragma('vm:entry-point')
void callbackDispatcher() {
  Workmanager().executeTask((String task, Map<String, dynamic>? inputData) async {
    WidgetsFlutterBinding.ensureInitialized();
    DartPluginRegistrant.ensureInitialized();

    final storage = StorageService();
    final config = await storage.loadPairingConfig();
    final autoSyncEnabled = await storage.loadAutoSyncEnabled();

    if (config != null && autoSyncEnabled) {
      await SyncCoordinator.instance.triggerSync(
        config: config,
        requestPermissionIfNeeded: false,
        quickRecentOnly: true,
      );
    }
    return true;
  });
}

class BackgroundSyncService {
  static const MethodChannel _syncChannel = MethodChannel('autoevidence/sync');
  static const EventChannel _mediaEventsChannel =
      EventChannel('autoevidence/media_events');

  static bool _workmanagerInitialized = false;

  static Future<void> initializeWorkmanager() async {
    if (_workmanagerInitialized) return;
    await Workmanager().initialize(callbackDispatcher);
    _workmanagerInitialized = true;
  }

  static Future<void> registerPeriodicFallback() async {
    await initializeWorkmanager();
    await Workmanager().registerPeriodicTask(
      _periodicTaskUniqueName,
      _periodicTaskName,
      frequency: const Duration(minutes: 15),
      constraints: Constraints(
        networkType: NetworkType.connected,
      ),
    );
  }

  static Future<void> cancelPeriodicFallback() async {
    await initializeWorkmanager();
    await Workmanager().cancelByUniqueName(_periodicTaskUniqueName);
  }

  static Future<bool> startForegroundWatcher() async {
    final result = await _syncChannel.invokeMethod<bool>('startService');
    // Schedule WorkManager fallback without blocking UI startup
    registerPeriodicFallback().catchError((Object _) {});
    return result ?? false;
  }

  static Future<bool> stopForegroundWatcher() async {
    final result = await _syncChannel.invokeMethod<bool>('stopService');
    cancelPeriodicFallback().catchError((Object _) {});
    return result ?? false;
  }

  static Future<bool> isServiceRunning() async {
    final result = await _syncChannel.invokeMethod<bool>('isRunning');
    return result ?? false;
  }

  static Future<void> openBatteryOptimizationSettings() async {
    await _syncChannel.invokeMethod<void>('openBatteryOptimizationSettings');
  }

  static Future<void> updateNotificationProgress(
    String fileName,
    int percent,
  ) async {
    try {
      await _syncChannel.invokeMethod<void>('updateProgress', <String, dynamic>{
        'fileName': fileName,
        'percent': percent,
      });
    } catch (_) {
      // Ignore when called from a headless/WorkManager isolate without UI channel
    }
  }

  static Future<void> resetNotification() async {
    try {
      await _syncChannel.invokeMethod<void>('resetNotification');
    } catch (_) {
      // Ignore when called from a headless/WorkManager isolate
    }
  }

  static Stream<dynamic> mediaChangeEvents() {
    return _mediaEventsChannel.receiveBroadcastStream();
  }
}
