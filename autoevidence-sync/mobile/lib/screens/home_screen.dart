import 'dart:async';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/material.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:photo_manager/photo_manager.dart';

import '../models/pairing_config.dart';
import '../models/transfer_item.dart';
import '../services/background_sync_service.dart';
import '../services/media_service.dart';
import '../services/storage_service.dart';
import '../services/sync_coordinator.dart';
import 'gallery_screen.dart';
import 'settings_screen.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.initialConfig});

  final PairingConfig initialConfig;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  final StorageService _storageService = StorageService();
  final MediaService _mediaService = MediaService();
  final SyncCoordinator _coordinator = SyncCoordinator.instance;

  late PairingConfig _config;
  Timer? _healthTimer;
  StreamSubscription<dynamic>? _mediaEventSubscription;

  bool _autoSyncEnabled = false;
  bool _isServiceWatching = false;
  bool _isTogglingAutoSync = false;
  bool _isLimitedMediaAccess = false;
  String _activeRulesSummary = 'Screen recordings, Screenshots';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _config = widget.initialConfig;
    _coordinator.addListener(_onCoordinatorChanged);

    _coordinator.checkHealth(_config);
    _healthTimer = Timer.periodic(
      const Duration(seconds: 15),
      (_) => _coordinator.checkHealth(_config),
    );

    _mediaEventSubscription = BackgroundSyncService.mediaChangeEvents().listen(
      (_) {
        _coordinator.triggerSync(
          config: _config,
          requestPermissionIfNeeded: false,
          quickRecentOnly: true,
        );
      },
    );

    _restoreAutoSyncState();
    _checkMediaAccessMode();
    _loadRulesSummary();
  }

  Future<void> _loadRulesSummary() async {
    final s = await _storageService.loadSyncSettings();
    if (!mounted) return;
    if (s.syncAllMedia) {
      setState(() {
        _activeRulesSummary = 'Entire gallery (all folders & dates)';
      });
      return;
    }
    final enabled = <String>[
      if (s.syncScreenRecordings) 'Screen recordings',
      if (s.syncScreenshots) 'Screenshots',
      if (s.syncCameraVideos) 'Camera videos',
      if (s.syncCameraPhotos) 'Camera photos',
    ];
    setState(() {
      _activeRulesSummary =
          enabled.isEmpty ? 'None (enable types in Settings)' : enabled.join(', ');
    });
  }

  Future<void> _checkMediaAccessMode() async {
    final state = await _mediaService.getDetailedPermissionState();
    if (!mounted) return;
    setState(() {
      _isLimitedMediaAccess = !state.isAuth && state.hasAccess;
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _healthTimer?.cancel();
    _mediaEventSubscription?.cancel();
    _coordinator.removeListener(_onCoordinatorChanged);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _coordinator.checkHealth(_config);
      _restoreAutoSyncState();
      _checkMediaAccessMode();
      _loadRulesSummary();
    }
  }

  void _onCoordinatorChanged() {
    if (mounted) {
      setState(() {});
    }
  }

  Future<void> _restoreAutoSyncState() async {
    final enabled = await _storageService.loadAutoSyncEnabled();
    bool running = await BackgroundSyncService.isServiceRunning();

    if (enabled && !running) {
      await BackgroundSyncService.startForegroundWatcher();
      running = true;
    }

    if (!mounted) return;
    setState(() {
      _autoSyncEnabled = enabled;
      _isServiceWatching = running;
    });
  }

  Future<void> _toggleAutoSync(bool value) async {
    if (_isTogglingAutoSync) return;

    if (!value) {
      // Stop immediately and update UI without waiting
      setState(() {
        _autoSyncEnabled = false;
        _isServiceWatching = false;
      });
      await _storageService.saveAutoSyncEnabled(false);
      await BackgroundSyncService.stopForegroundWatcher();
      return;
    }

    // Flip UI immediately when turning ON so there is zero perceived lag
    setState(() {
      _isTogglingAutoSync = true;
      _autoSyncEnabled = true;
      _isServiceWatching = true;
    });

    try {
      // Request POST_NOTIFICATIONS only if not already granted on Android 13+
      final androidInfo = await DeviceInfoPlugin().androidInfo;
      if (androidInfo.version.sdkInt >= 33) {
        final alreadyNotif = await Permission.notification.isGranted;
        if (!alreadyNotif) {
          final notifStatus = await Permission.notification.request();
          if (!notifStatus.isGranted) {
            if (!mounted) return;
            setState(() {
              _autoSyncEnabled = false;
              _isServiceWatching = false;
            });
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(
                content: Text(
                  'Notification permission is required to run the background watcher.',
                ),
              ),
            );
            return;
          }
        }
      }

      // Request media permission only if not already granted
      bool hasMedia = await _mediaService.hasMediaPermission();
      if (!hasMedia) {
        hasMedia = await _mediaService.requestMediaPermission();
      }
      if (!hasMedia) {
        if (!mounted) return;
        setState(() {
          _autoSyncEnabled = false;
          _isServiceWatching = false;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Media access permission is required for auto-sync.',
            ),
          ),
        );
        return;
      }

      await BackgroundSyncService.startForegroundWatcher();
      await _storageService.saveAutoSyncEnabled(true);

      if (!mounted) return;
      setState(() {
        _isTogglingAutoSync = false;
      });

      // Run initial quick sync in the background without blocking the toggle
      _coordinator.triggerSync(
        config: _config,
        requestPermissionIfNeeded: false,
        quickRecentOnly: true,
      );
    } finally {
      if (mounted && _isTogglingAutoSync) {
        setState(() {
          _isTogglingAutoSync = false;
        });
      }
    }
  }

  Future<void> _syncNow() async {
    await _coordinator.triggerSync(
      config: _config,
      requestPermissionIfNeeded: true,
    );
    await _checkMediaAccessMode();
  }

  Future<void> _openGallery() async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => GalleryScreen(config: _config),
      ),
    );
    await _checkMediaAccessMode();
  }

  Future<void> _openSettings() async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => const SettingsScreen(),
      ),
    );
    await _loadRulesSummary();
  }

  Color _statusColor(TransferStatus status) {
    switch (status) {
      case TransferStatus.pending:
        return Colors.grey.shade700;
      case TransferStatus.uploading:
        return Colors.blue.shade700;
      case TransferStatus.done:
        return Colors.green.shade700;
      case TransferStatus.duplicate:
        return Colors.orange.shade800;
      case TransferStatus.failed:
        return Colors.red.shade700;
    }
  }

  @override
  Widget build(BuildContext context) {
    final folderDebugText = _coordinator.detectedFolderPaths.isEmpty
        ? 'Detected folders: (tap Sync now to scan)'
        : 'Detected folders: ${_coordinator.detectedFolderPaths.join(', ')}';

    final isOnline = _coordinator.isReceiverOnline;
    final laptopName = _coordinator.laptopName;
    final transfers = _coordinator.transfers;

    return Scaffold(
      appBar: AppBar(
        title: const Text('AutoEvidence Sync'),
        actions: [
          IconButton(
            onPressed: _openGallery,
            icon: const Icon(Icons.photo_library),
            tooltip: 'Phone Gallery',
          ),
          IconButton(
            onPressed: _openSettings,
            icon: const Icon(Icons.settings),
            tooltip: 'Settings',
          ),
        ],
      ),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Receiver Info & Health Card
            Card(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Expanded(
                          child: Text(
                            _config.baseUrl,
                            style: const TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.circle,
                              size: 12,
                              color: isOnline ? Colors.green : Colors.red,
                            ),
                            const SizedBox(width: 6),
                            Text(
                              isOnline ? 'Online' : 'Receiver offline',
                              style: TextStyle(
                                fontWeight: FontWeight.w600,
                                color: isOnline
                                    ? Colors.green.shade800
                                    : Colors.red.shade800,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'Employee: ${_config.employeeId}'
                      '${laptopName != null ? ' · Laptop: $laptopName' : ''}',
                      style: const TextStyle(color: Colors.black54, fontSize: 13),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 10),

            // Auto-sync Background Watcher Card
            Card(
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 8,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: const Text(
                        'Auto-sync (background)',
                        style: TextStyle(fontWeight: FontWeight.w600),
                      ),
                      subtitle: Text(
                        'Status: ${_isServiceWatching ? 'Watching' : 'Stopped'}'
                        '${_coordinator.lastSyncTimeLabel != null ? ' · Last check: ${_coordinator.lastSyncTimeLabel}' : ''}',
                        style: TextStyle(
                          fontWeight: FontWeight.w600,
                          color: _isServiceWatching
                              ? Colors.green.shade700
                              : Colors.grey.shade700,
                        ),
                      ),
                      value: _autoSyncEnabled,
                      onChanged: _isTogglingAutoSync ? null : _toggleAutoSync,
                    ),
                    Text(
                      'Syncing: $_activeRulesSummary',
                      style: const TextStyle(fontSize: 12, color: Colors.black54),
                    ),
                    const Divider(height: 10),
                    Row(
                      children: [
                        const Expanded(
                          child: Text(
                            'Disable battery optimisation for this app so Android does not kill background sync.',
                            style: TextStyle(fontSize: 12, color: Colors.black54),
                          ),
                        ),
                        const SizedBox(width: 8),
                        TextButton.icon(
                          onPressed: BackgroundSyncService
                              .openBatteryOptimizationSettings,
                          icon: const Icon(Icons.battery_saver, size: 18),
                          label: const Text('Battery'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 10),

            // Sync Now & Browse Gallery Buttons
            Row(
              children: [
                Expanded(
                  child: ElevatedButton.icon(
                    onPressed: _coordinator.isSyncing ? null : _syncNow,
                    icon: _coordinator.isSyncing
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.sync),
                    label:
                        Text(_coordinator.isSyncing ? 'Syncing...' : 'Sync now'),
                    style: ElevatedButton.styleFrom(
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                OutlinedButton.icon(
                  onPressed: _openGallery,
                  icon: const Icon(Icons.photo_library),
                  label: const Text('Gallery'),
                  style: OutlinedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(
                      vertical: 14,
                      horizontal: 14,
                    ),
                  ),
                ),
              ],
            ),

            if (_isLimitedMediaAccess) ...[
              const SizedBox(height: 8),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  color: Colors.amber.shade100,
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Row(
                  children: [
                    const Expanded(
                      child: Text(
                        'Android granted limited media access. Allow all photos & videos to see the entire gallery.',
                        style: TextStyle(fontSize: 12),
                      ),
                    ),
                    TextButton(
                      onPressed: () async {
                        await PhotoManager.openSetting();
                        await _checkMediaAccessMode();
                      },
                      child: const Text('Allow all'),
                    ),
                  ],
                ),
              ),
            ],

            if (_coordinator.statusMessage != null) ...[
              const SizedBox(height: 8),
              Text(
                _coordinator.statusMessage!,
                style: const TextStyle(fontSize: 13, color: Colors.black87),
              ),
            ],

            // Debug line listing detected folder paths (scrollable so it never overflows)
            const SizedBox(height: 8),
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 72),
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: Colors.grey.shade100,
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: Colors.grey.shade300),
                ),
                child: SingleChildScrollView(
                  child: Text(
                    folderDebugText,
                    style: const TextStyle(
                      fontSize: 11,
                      fontFamily: 'monospace',
                      color: Colors.black87,
                    ),
                  ),
                ),
              ),
            ),

            const SizedBox(height: 14),
            const Text(
              'Recent Transfers',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 8),

            // Recent Transfers List
            Expanded(
              child: transfers.isEmpty
                  ? const Center(
                      child: Text(
                        'No transfers yet. Tap "Sync now" or enable Auto-sync.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Colors.black54),
                      ),
                    )
                  : ListView.separated(
                      itemCount: transfers.length,
                      separatorBuilder: (_, __) => const Divider(height: 1),
                      itemBuilder: (context, index) {
                        final item = transfers[index];
                        return ListTile(
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 4,
                            vertical: 2,
                          ),
                          leading: Icon(
                            item.mediaType == 'video'
                                ? Icons.videocam
                                : Icons.image,
                          ),
                          title: Text(
                            item.fileName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                          subtitle: item.status == TransferStatus.uploading
                              ? Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    const SizedBox(height: 4),
                                    LinearProgressIndicator(
                                      value: item.progress > 0
                                          ? item.progress.clamp(0.0, 1.0)
                                          : null,
                                    ),
                                  ],
                                )
                              : item.errorMessage != null
                                  ? Text(
                                      item.errorMessage!,
                                      style: TextStyle(
                                        color:
                                            item.status == TransferStatus.pending
                                                ? Colors.orange.shade800
                                                : Colors.red,
                                        fontSize: 12,
                                      ),
                                    )
                                  : Text(
                                      item.relativePath.isEmpty
                                          ? item.mediaType
                                          : item.relativePath,
                                      style: const TextStyle(fontSize: 12),
                                    ),
                          trailing: Text(
                            item.statusLabel,
                            style: TextStyle(
                              fontWeight: FontWeight.w600,
                              color: _statusColor(item.status),
                            ),
                          ),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}
