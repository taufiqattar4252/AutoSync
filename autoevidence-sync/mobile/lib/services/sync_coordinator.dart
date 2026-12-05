import 'package:flutter/foundation.dart';

import '../models/pairing_config.dart';
import '../models/transfer_item.dart';
import 'background_sync_service.dart';
import 'media_service.dart';
import 'storage_service.dart';
import 'upload_service.dart';

class SyncCoordinator extends ChangeNotifier {
  SyncCoordinator._();

  static final SyncCoordinator instance = SyncCoordinator._();

  final StorageService _storageService = StorageService();
  final UploadService _uploadService = UploadService();
  final MediaService _mediaService = MediaService();

  bool _isSyncing = false;
  bool _queuedTrigger = false;

  bool isReceiverOnline = false;
  String? laptopName;
  String? statusMessage;
  String? lastSyncTimeLabel;
  List<String> detectedFolderPaths = <String>[];
  final List<TransferItem> transfers = <TransferItem>[];

  bool get isSyncing => _isSyncing;

  /// Ping GET /health and update receiver online/offline state.
  Future<bool> checkHealth(PairingConfig config) async {
    final result = await _uploadService.pingHealth(config);
    isReceiverOnline = result.online;
    if (result.laptopName != null) {
      laptopName = result.laptopName;
    }
    notifyListeners();
    return result.online;
  }

  /// Run media detection + sequential uploads.
  /// Guarantees only ONE sync/upload runs at a time; concurrent triggers are queued.
  Future<void> triggerSync({
    required PairingConfig config,
    bool requestPermissionIfNeeded = true,
    bool quickRecentOnly = false,
  }) async {
    if (_isSyncing) {
      _queuedTrigger = true;
      statusMessage = 'Upload in progress — queued next sync check...';
      notifyListeners();
      return;
    }

    _isSyncing = true;
    notifyListeners();

    try {
      do {
        _queuedTrigger = false;
        await _executeSingleSyncPass(
          config: config,
          requestPermissionIfNeeded: requestPermissionIfNeeded,
          quickRecentOnly: quickRecentOnly,
        );
      } while (_queuedTrigger);
    } finally {
      _isSyncing = false;
      notifyListeners();
    }
  }

  Future<void> _executeSingleSyncPass({
    required PairingConfig config,
    required bool requestPermissionIfNeeded,
    required bool quickRecentOnly,
  }) async {
    final acquiredLock = await _storageService.tryAcquireCrossIsolateLock(
      ttl: const Duration(minutes: 2),
    );
    if (!acquiredLock) {
      statusMessage = 'Background sync already running — skipping duplicate.';
      notifyListeners();
      return;
    }

    final now = DateTime.now();
    lastSyncTimeLabel =
        '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}:${now.second.toString().padLeft(2, '0')}';

    try {
      statusMessage = requestPermissionIfNeeded
          ? 'Checking media permissions...'
          : 'Scanning for new recordings...';
      notifyListeners();

      final hasPermission = requestPermissionIfNeeded
          ? await _mediaService.requestMediaPermission()
          : await _mediaService.hasMediaPermission();

      if (!hasPermission) {
        statusMessage =
            'Media permission denied. Please grant access in Settings.';
        notifyListeners();
        return;
      }

      statusMessage = 'Scanning media from the last 7 days...';
      notifyListeners();

      final settings = await _storageService.loadSyncSettings();
      final scanResult = await _mediaService.scanPendingMedia(
        settings: settings,
        storageService: _storageService,
        quickRecentOnly: quickRecentOnly,
      );

      if (scanResult.detectedFolderPaths.isNotEmpty && !quickRecentOnly) {
        detectedFolderPaths = scanResult.detectedFolderPaths;
      } else if (detectedFolderPaths.isEmpty) {
        detectedFolderPaths = scanResult.detectedFolderPaths;
      }

      // Merge newly discovered items without duplicating entries in the list
      final existingById = <String, TransferItem>{
        for (final item in transfers) item.assetId: item,
      };

      for (final scanned in scanResult.items.reversed) {
        final existing = existingById[scanned.assetId];
        if (existing == null) {
          transfers.insert(0, scanned);
        } else if (existing.status == TransferStatus.failed) {
          existing.status = TransferStatus.pending;
          existing.progress = 0.0;
          existing.errorMessage = null;
        }
      }

      final pendingItems = transfers
          .where((item) => item.status == TransferStatus.pending)
          .toList();

      if (pendingItems.isEmpty) {
        await checkHealth(config);
        statusMessage = isReceiverOnline
            ? 'No new files to upload.'
            : 'Receiver offline. No pending files.';
        notifyListeners();
        return;
      }

      // Only run an extra /health pre-flight when we aren't already marked online
      if (!isReceiverOnline || !quickRecentOnly) {
        final online = await checkHealth(config);
        if (!online) {
          for (final item in pendingItems) {
            item.status = TransferStatus.pending;
            item.progress = 0.0;
            item.errorMessage = 'Receiver offline — will retry on next trigger';
          }
          statusMessage =
              'Receiver offline (${pendingItems.length} item(s) kept Pending).';
          notifyListeners();
          return;
        }
      }

      statusMessage = 'Uploading ${pendingItems.length} file(s)...';
      notifyListeners();

      for (final item in pendingItems) {
        int lastNotifiedPct = -1;
        DateTime lastNotifyAt = DateTime.fromMillisecondsSinceEpoch(0);
        final reachable = await _uploadService.uploadItem(
          item: item,
          config: config,
          storageService: _storageService,
          onUpdate: () {
            notifyListeners();
            if (item.status == TransferStatus.uploading) {
              final pct = (item.progress * 100).clamp(0, 100).round();
              final now = DateTime.now();
              final elapsedMs = now.difference(lastNotifyAt).inMilliseconds;
              if (pct != lastNotifiedPct && (elapsedMs >= 500 || pct == 100)) {
                lastNotifiedPct = pct;
                lastNotifyAt = now;
                BackgroundSyncService.updateNotificationProgress(
                  item.fileName,
                  pct,
                );
              }
            }
          },
        );

        if (!reachable) {
          isReceiverOnline = false;
          for (final remaining in pendingItems) {
            if (remaining.status == TransferStatus.pending) {
              remaining.errorMessage =
                  'Receiver offline — will retry on next trigger';
            }
          }
          statusMessage =
              'Receiver offline. Remaining items kept Pending for retry.';
          await BackgroundSyncService.resetNotification();
          notifyListeners();
          return;
        }
      }

      await BackgroundSyncService.resetNotification();
      statusMessage = 'Sync finished.';
      notifyListeners();
    } catch (e) {
      statusMessage = 'Sync error: $e';
      notifyListeners();
    } finally {
      await _storageService.releaseCrossIsolateLock();
    }
  }

  /// Upload a specific file chosen from the Gallery screen using the single-flight lock.
  Future<void> uploadManualItem({
    required PairingConfig config,
    required TransferItem item,
  }) async {
    final existingIndex =
        transfers.indexWhere((t) => t.assetId == item.assetId);
    if (existingIndex >= 0) {
      final existing = transfers[existingIndex];
      if (existing.status == TransferStatus.done ||
          existing.status == TransferStatus.duplicate ||
          existing.status == TransferStatus.uploading) {
        return;
      }
      existing.status = TransferStatus.pending;
      existing.progress = 0.0;
      existing.errorMessage = null;
    } else {
      transfers.insert(0, item);
    }
    notifyListeners();

    if (_isSyncing) {
      _queuedTrigger = true;
      statusMessage = 'Upload queued...';
      notifyListeners();
      return;
    }

    _isSyncing = true;
    notifyListeners();

    try {
      final target = transfers.firstWhere((t) => t.assetId == item.assetId);
      final online = await checkHealth(config);
      if (!online) {
        target.status = TransferStatus.pending;
        target.errorMessage = 'Receiver offline — will retry on next trigger';
        statusMessage = 'Receiver offline. File kept Pending.';
        notifyListeners();
        return;
      }

      statusMessage = 'Uploading ${target.fileName}...';
      notifyListeners();

      int lastNotifiedPct = -1;
      DateTime lastNotifyAt = DateTime.fromMillisecondsSinceEpoch(0);
      final reachable = await _uploadService.uploadItem(
        item: target,
        config: config,
        storageService: _storageService,
        onUpdate: () {
          notifyListeners();
          if (target.status == TransferStatus.uploading) {
            final pct = (target.progress * 100).clamp(0, 100).round();
            final now = DateTime.now();
            final elapsedMs = now.difference(lastNotifyAt).inMilliseconds;
            if (pct != lastNotifiedPct && (elapsedMs >= 500 || pct == 100)) {
              lastNotifiedPct = pct;
              lastNotifyAt = now;
              BackgroundSyncService.updateNotificationProgress(
                target.fileName,
                pct,
              );
            }
          }
        },
      );

      await BackgroundSyncService.resetNotification();
      if (!reachable) {
        isReceiverOnline = false;
        statusMessage = 'Receiver offline. File kept Pending.';
      } else {
        statusMessage = 'Upload finished.';
      }
      notifyListeners();
    } finally {
      _isSyncing = false;
      notifyListeners();
    }
  }

  void clearSession() {
    transfers.clear();
    detectedFolderPaths = <String>[];
    statusMessage = null;
    isReceiverOnline = false;
    laptopName = null;
    notifyListeners();
  }
}
