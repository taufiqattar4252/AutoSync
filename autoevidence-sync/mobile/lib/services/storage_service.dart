import 'dart:convert';
import 'dart:math';

import 'package:shared_preferences/shared_preferences.dart';

import '../models/pairing_config.dart';
import '../models/sync_settings.dart';

class StorageService {
  static const String _keyHost = 'pairing_host';
  static const String _keyPort = 'pairing_port';
  static const String _keyDeviceToken = 'pairing_device_token';
  static const String _keyEmployeeId = 'pairing_employee_id';
  static const String _keyDeviceId = 'device_id';
  static const String _keyDeviceName = 'device_name';

  static const String _keySyncScreenRecordings = 'sync_screen_recordings';
  static const String _keySyncScreenshots = 'sync_screenshots';
  static const String _keySyncCameraVideos = 'sync_camera_videos';
  static const String _keySyncCameraPhotos = 'sync_camera_photos';
  static const String _keySyncAllMedia = 'sync_all_media';
  static const String _keyAutoSyncEnabled = 'auto_sync_enabled';
  static const String _keySyncLockUntilMs = 'sync_lock_until_ms';

  // JSON map stored as: { "<assetId>": "<sha256>" }
  static const String _keyUploadedMap = 'uploaded_assets_map';

  Future<String> getOrCreateDeviceId() async {
    final prefs = await SharedPreferences.getInstance();
    final existing = prefs.getString(_keyDeviceId);
    if (existing != null && existing.isNotEmpty) {
      return existing;
    }

    final random = Random.secure();
    final bytes = List<int>.generate(12, (_) => random.nextInt(256));
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    final newId = 'android-$hex';
    await prefs.setString(_keyDeviceId, newId);
    return newId;
  }

  Future<void> savePairingConfig(PairingConfig config) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_keyHost, config.host);
    await prefs.setInt(_keyPort, config.port);
    await prefs.setString(_keyDeviceToken, config.deviceToken);
    await prefs.setString(_keyEmployeeId, config.employeeId);
    await prefs.setString(_keyDeviceId, config.deviceId);
    await prefs.setString(_keyDeviceName, config.deviceName);
  }

  Future<PairingConfig?> loadPairingConfig() async {
    final prefs = await SharedPreferences.getInstance();
    final host = prefs.getString(_keyHost);
    final port = prefs.getInt(_keyPort);
    final deviceToken = prefs.getString(_keyDeviceToken);
    final employeeId = prefs.getString(_keyEmployeeId);
    final deviceId = prefs.getString(_keyDeviceId);
    final deviceName = prefs.getString(_keyDeviceName);

    if (host == null ||
        host.isEmpty ||
        port == null ||
        deviceToken == null ||
        deviceToken.isEmpty ||
        employeeId == null ||
        deviceId == null) {
      return null;
    }

    return PairingConfig(
      host: host,
      port: port,
      deviceToken: deviceToken,
      employeeId: employeeId,
      deviceId: deviceId,
      deviceName: deviceName ?? 'Android Device',
    );
  }

  Future<void> clearPairing() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_keyHost);
    await prefs.remove(_keyPort);
    await prefs.remove(_keyDeviceToken);
    await prefs.remove(_keyEmployeeId);
    await prefs.remove(_keyAutoSyncEnabled);
  }

  Future<bool> loadAutoSyncEnabled() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_keyAutoSyncEnabled) ?? false;
  }

  Future<void> saveAutoSyncEnabled(bool enabled) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_keyAutoSyncEnabled, enabled);
  }

  Future<bool> tryAcquireCrossIsolateLock({
    Duration ttl = const Duration(minutes: 5),
  }) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final lockUntil = prefs.getInt(_keySyncLockUntilMs) ?? 0;
    if (lockUntil > nowMs) {
      return false;
    }
    await prefs.setInt(_keySyncLockUntilMs, nowMs + ttl.inMilliseconds);
    return true;
  }

  Future<void> releaseCrossIsolateLock() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_keySyncLockUntilMs);
  }

  Future<SyncSettings> loadSyncSettings() async {
    final prefs = await SharedPreferences.getInstance();
    return SyncSettings(
      syncScreenRecordings: prefs.getBool(_keySyncScreenRecordings) ?? true,
      syncScreenshots: prefs.getBool(_keySyncScreenshots) ?? true,
      syncCameraVideos: prefs.getBool(_keySyncCameraVideos) ?? false,
      syncCameraPhotos: prefs.getBool(_keySyncCameraPhotos) ?? false,
      syncAllMedia: prefs.getBool(_keySyncAllMedia) ?? false,
    );
  }

  Future<void> saveSyncSettings(SyncSettings settings) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_keySyncScreenRecordings, settings.syncScreenRecordings);
    await prefs.setBool(_keySyncScreenshots, settings.syncScreenshots);
    await prefs.setBool(_keySyncCameraVideos, settings.syncCameraVideos);
    await prefs.setBool(_keySyncCameraPhotos, settings.syncCameraPhotos);
    await prefs.setBool(_keySyncAllMedia, settings.syncAllMedia);
  }

  Future<Map<String, String>> loadUploadedMap() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    final raw = prefs.getString(_keyUploadedMap);
    if (raw == null || raw.isEmpty) {
      return <String, String>{};
    }
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        return decoded.map(
          (key, value) => MapEntry(key, value?.toString() ?? ''),
        );
      }
    } catch (_) {
      // Ignore corrupted local cache and start clean
    }
    return <String, String>{};
  }

  Future<void> markAssetUploaded(String assetId, String sha256) async {
    final prefs = await SharedPreferences.getInstance();
    final current = await loadUploadedMap();
    current[assetId] = sha256;
    await prefs.setString(_keyUploadedMap, jsonEncode(current));
  }
}
