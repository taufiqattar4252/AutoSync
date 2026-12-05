class SyncSettings {
  const SyncSettings({
    this.syncScreenRecordings = true,
    this.syncScreenshots = true,
    this.syncCameraVideos = false,
    this.syncCameraPhotos = false,
    this.syncAllMedia = false,
  });

  final bool syncScreenRecordings;
  final bool syncScreenshots;
  final bool syncCameraVideos;
  final bool syncCameraPhotos;
  final bool syncAllMedia;

  SyncSettings copyWith({
    bool? syncScreenRecordings,
    bool? syncScreenshots,
    bool? syncCameraVideos,
    bool? syncCameraPhotos,
    bool? syncAllMedia,
  }) {
    return SyncSettings(
      syncScreenRecordings: syncScreenRecordings ?? this.syncScreenRecordings,
      syncScreenshots: syncScreenshots ?? this.syncScreenshots,
      syncCameraVideos: syncCameraVideos ?? this.syncCameraVideos,
      syncCameraPhotos: syncCameraPhotos ?? this.syncCameraPhotos,
      syncAllMedia: syncAllMedia ?? this.syncAllMedia,
    );
  }
}
