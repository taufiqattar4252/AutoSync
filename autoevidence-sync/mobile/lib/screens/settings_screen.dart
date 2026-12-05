import 'package:flutter/material.dart';

import '../models/sync_settings.dart';
import '../services/background_sync_service.dart';
import '../services/storage_service.dart';
import '../services/sync_coordinator.dart';
import 'pair_screen.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  final StorageService _storageService = StorageService();

  SyncSettings _settings = const SyncSettings();
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _loadSettings();
  }

  Future<void> _loadSettings() async {
    final loaded = await _storageService.loadSyncSettings();
    if (!mounted) return;
    setState(() {
      _settings = loaded;
      _loading = false;
    });
  }

  Future<void> _updateSettings(SyncSettings updated) async {
    setState(() {
      _settings = updated;
    });
    await _storageService.saveSyncSettings(updated);
  }

  Future<void> _unpair() async {
    await BackgroundSyncService.stopForegroundWatcher();
    SyncCoordinator.instance.clearSession();
    await _storageService.clearPairing();
    if (!mounted) return;
    Navigator.of(context).pushAndRemoveUntil(
      MaterialPageRoute<void>(builder: (_) => const PairScreen()),
      (route) => false,
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Settings'),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                SwitchListTile(
                  title: const Text('Sync screen recordings'),
                  subtitle: const Text(
                    'Videos in Screen recordings / ScreenRecorder folders',
                  ),
                  value: _settings.syncScreenRecordings,
                  onChanged: (val) => _updateSettings(
                    _settings.copyWith(syncScreenRecordings: val),
                  ),
                ),
                SwitchListTile(
                  title: const Text('Sync screenshots'),
                  subtitle: const Text('Images in Screenshots folders'),
                  value: _settings.syncScreenshots,
                  onChanged: (val) => _updateSettings(
                    _settings.copyWith(syncScreenshots: val),
                  ),
                ),
                SwitchListTile(
                  title: const Text('Sync camera videos'),
                  subtitle: const Text('Other videos in DCIM/Camera'),
                  value: _settings.syncCameraVideos,
                  onChanged: (val) => _updateSettings(
                    _settings.copyWith(syncCameraVideos: val),
                  ),
                ),
                SwitchListTile(
                  title: const Text('Sync camera photos'),
                  subtitle: const Text('Other images in DCIM/Camera'),
                  value: _settings.syncCameraPhotos,
                  onChanged: (val) => _updateSettings(
                    _settings.copyWith(syncCameraPhotos: val),
                  ),
                ),
                SwitchListTile(
                  title: const Text('Sync entire gallery (all folders & dates)'),
                  subtitle: const Text(
                    'Include every video and image on the phone, not just the last 7 days',
                  ),
                  value: _settings.syncAllMedia,
                  onChanged: (val) => _updateSettings(
                    _settings.copyWith(syncAllMedia: val),
                  ),
                ),
                const Divider(height: 32),
                ElevatedButton.icon(
                  onPressed: _unpair,
                  icon: const Icon(Icons.link_off),
                  label: const Text('Unpair'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: Colors.red.shade600,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 14),
                  ),
                ),
              ],
            ),
    );
  }
}
