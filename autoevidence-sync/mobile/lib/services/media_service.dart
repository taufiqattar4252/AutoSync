import 'package:path/path.dart' as p;
import 'package:photo_manager/photo_manager.dart';

import '../models/sync_settings.dart';
import '../models/transfer_item.dart';
import 'storage_service.dart';

class MediaScanResult {
  const MediaScanResult({
    required this.items,
    required this.detectedFolderPaths,
  });

  final List<TransferItem> items;
  final List<String> detectedFolderPaths;
}

class MediaService {
  static const PermissionRequestOption _permissionOption =
      PermissionRequestOption(
    androidPermission: AndroidPermission(
      type: RequestType.common,
      mediaLocation: false,
    ),
  );

  /// Check detailed permission state without showing UI (safe in background).
  Future<PermissionState> getDetailedPermissionState() {
    return PhotoManager.getPermissionState(requestOption: _permissionOption);
  }

  /// Request media permission via photo_manager and return full PermissionState.
  Future<PermissionState> requestDetailedPermission() {
    return PhotoManager.requestPermissionExtend(
      requestOption: _permissionOption,
    );
  }

  /// Check media permission status without showing UI (safe in background isolates).
  Future<bool> hasMediaPermission() async {
    final state = await getDetailedPermissionState();
    return state.isAuth || state.hasAccess;
  }

  /// Request media permission via photo_manager:
  /// - Android 13+: READ_MEDIA_VIDEO and READ_MEDIA_IMAGES
  /// - Android 10-12: READ_EXTERNAL_STORAGE
  Future<bool> requestMediaPermission() async {
    final state = await requestDetailedPermission();
    return state.isAuth || state.hasAccess;
  }

  /// Load all media albums/folders on the entire phone (used by Gallery screen).
  Future<List<AssetPathEntity>> loadGalleryAlbums({
    RequestType type = RequestType.common,
  }) async {
    final filterOption = FilterOptionGroup(
      orders: <OrderOption>[
        const OrderOption(type: OrderOptionType.createDate, asc: false),
      ],
    );
    return PhotoManager.getAssetPathList(
      type: type,
      filterOption: filterOption,
    );
  }

  /// Convert a single AssetEntity into a TransferItem for manual upload from Gallery.
  Future<TransferItem?> toTransferItem(AssetEntity asset) async {
    if (asset.type != AssetType.video && asset.type != AssetType.image) {
      return null;
    }

    final file = await asset.file ?? await asset.originFile;
    if (file == null || !await file.exists()) {
      return null;
    }

    final relPath = (asset.relativePath ?? '').trim();
    final category = _classifyAsset(asset, relPath) ??
        (asset.type == AssetType.video
            ? MediaCategory.cameraVideo
            : MediaCategory.cameraPhoto);

    return TransferItem(
      assetId: asset.id,
      fileName: _resolveFileName(asset, file.path),
      file: file,
      mediaType: asset.type == AssetType.video ? 'video' : 'image',
      category: category,
      capturedAt: asset.createDateTime,
      relativePath: relPath,
    );
  }

  /// Fetch media assets (last 7 days by default, or entire phone when syncAllMedia is ON),
  /// classify by relative path, apply Settings toggles, and skip already-uploaded assets.
  /// When [quickRecentOnly] is true (used by auto-sync events), only inspects the newest
  /// 30 assets and skips album enumeration so uploads begin in milliseconds.
  Future<MediaScanResult> scanPendingMedia({
    required SyncSettings settings,
    required StorageService storageService,
    bool quickRecentOnly = false,
  }) async {
    final now = DateTime.now();
    final sevenDaysAgo = now.subtract(const Duration(days: 7));

    final filterOption = FilterOptionGroup(
      createTimeCond: settings.syncAllMedia
          ? null
          : DateTimeCond(
              min: sevenDaysAgo,
              // Add 1 day buffer so newly captured media is never missed by second-level rounding
              max: now.add(const Duration(days: 1)),
            ),
      orders: <OrderOption>[
        const OrderOption(type: OrderOptionType.createDate, asc: false),
      ],
    );

    final albums = await PhotoManager.getAssetPathList(
      type: RequestType.common,
      onlyAll: true,
      filterOption: filterOption,
    );

    final uploadedMap = await storageService.loadUploadedMap();
    final detectedPaths = <String>{};
    final pendingItems = <TransferItem>[];

    if (albums.isNotEmpty) {
      final allAlbum = albums.first;
      final totalCount = await allAlbum.assetCountAsync;
      final scanLimit =
          quickRecentOnly && totalCount > 30 ? 30 : totalCount;
      const pageSize = 100;

      for (int start = 0; start < scanLimit; start += pageSize) {
        final end =
            (start + pageSize) > scanLimit ? scanLimit : (start + pageSize);
        final assets = await allAlbum.getAssetListRange(start: start, end: end);

        for (final asset in assets) {
          if (asset.type != AssetType.video && asset.type != AssetType.image) {
            continue;
          }

          final relPath = (asset.relativePath ?? '').trim();
          if (_isNoiseDevPath(relPath)) {
            continue;
          }
          if (relPath.isNotEmpty) {
            detectedPaths.add(relPath);
          }

          final category = _classifyAsset(asset, relPath);
          final includeAsset = settings.syncAllMedia ||
              (category != null && _isCategoryEnabled(category, settings));

          if (!includeAsset) {
            continue;
          }

          if (uploadedMap.containsKey(asset.id)) {
            continue;
          }

          final file = await asset.file ?? await asset.originFile;
          if (file == null || !await file.exists()) {
            continue;
          }

          final fileName = _resolveFileName(asset, file.path);
          final mediaType = asset.type == AssetType.video ? 'video' : 'image';
          final resolvedCategory = category ??
              (asset.type == AssetType.video
                  ? MediaCategory.cameraVideo
                  : MediaCategory.cameraPhoto);

          pendingItems.add(
            TransferItem(
              assetId: asset.id,
              fileName: fileName,
              file: file,
              mediaType: mediaType,
              category: resolvedCategory,
              capturedAt: asset.createDateTime,
              relativePath: relPath,
            ),
          );
        }
      }
    }

    final sortedFolders = detectedPaths
        .where((path) => !_isNoiseDevPath(path))
        .toList()
      ..sort();

    if (quickRecentOnly) {
      return MediaScanResult(
        items: pendingItems,
        detectedFolderPaths: sortedFolders,
      );
    }

    // Include video albums (all dates) so screen-recording folders are always visible
    // without flooding the debug line with hundreds of node_modules image folders.
    final videoAlbums = await PhotoManager.getAssetPathList(
      type: RequestType.video,
    );
    for (final album in videoAlbums) {
      final name = album.name.trim();
      if (!album.isAll && name.isNotEmpty && !_isNoiseDevAlbum(name)) {
        final count = await album.assetCountAsync;
        final label = 'video-album:$name ($count)';
        if (!sortedFolders.contains(label)) {
          sortedFolders.add(label);
        }
      }
    }

    return MediaScanResult(
      items: pendingItems,
      detectedFolderPaths: sortedFolders,
    );
  }

  bool _isNoiseDevPath(String relPath) {
    final lower = relPath.toLowerCase();
    return lower.contains('node_modules') ||
        lower.contains('/.git') ||
        lower.contains('android/data/');
  }

  bool _isNoiseDevAlbum(String name) {
    final lower = name.toLowerCase();
    return lower == 'node_modules' ||
        lower.startsWith('.') ||
        lower == '__tests__' ||
        lower == '_tests';
  }

  MediaCategory? _classifyAsset(AssetEntity asset, String relativePath) {
    final normalized = relativePath.replaceAll('\\', '/').toLowerCase();

    if (asset.type == AssetType.video) {
      if (normalized.contains('screen recordings') ||
          normalized.contains('screen recording') ||
          normalized.contains('screenrecording') ||
          normalized.contains('screenrecorder') ||
          normalized.contains('screen recorder') ||
          normalized.contains('screen record') ||
          normalized.contains('screen_record') ||
          normalized.contains('screenshots')) {
        return MediaCategory.screenRecording;
      }
      if (normalized.contains('dcim/camera')) {
        return MediaCategory.cameraVideo;
      }
      return null;
    }

    if (asset.type == AssetType.image) {
      if (normalized.contains('screenshots')) {
        return MediaCategory.screenshot;
      }
      if (normalized.contains('dcim/camera')) {
        return MediaCategory.cameraPhoto;
      }
      return null;
    }

    return null;
  }

  bool _isCategoryEnabled(MediaCategory category, SyncSettings settings) {
    switch (category) {
      case MediaCategory.screenRecording:
        return settings.syncScreenRecordings;
      case MediaCategory.screenshot:
        return settings.syncScreenshots;
      case MediaCategory.cameraVideo:
        return settings.syncCameraVideos;
      case MediaCategory.cameraPhoto:
        return settings.syncCameraPhotos;
    }
  }

  String _resolveFileName(AssetEntity asset, String filePath) {
    final baseName = p.basename(filePath);
    if (baseName.isNotEmpty) {
      return baseName;
    }
    return asset.title ?? 'evidence_${asset.id}';
  }
}
