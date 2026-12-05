import 'dart:io';

enum TransferStatus {
  pending,
  uploading,
  done,
  duplicate,
  failed,
}

enum MediaCategory {
  screenRecording,
  screenshot,
  cameraVideo,
  cameraPhoto,
}

class TransferItem {
  TransferItem({
    required this.assetId,
    required this.fileName,
    required this.file,
    required this.mediaType,
    required this.category,
    required this.capturedAt,
    required this.relativePath,
    this.status = TransferStatus.pending,
    this.progress = 0.0,
    this.errorMessage,
  });

  final String assetId;
  final String fileName;
  final File file;
  final String mediaType; // "video" or "image"
  final MediaCategory category;
  final DateTime capturedAt;
  final String relativePath;
  TransferStatus status;
  double progress; // 0.0 to 1.0
  String? errorMessage;

  String get statusLabel {
    switch (status) {
      case TransferStatus.pending:
        return 'Pending';
      case TransferStatus.uploading:
        final int percent = (progress * 100).clamp(0, 100).round();
        return 'Uploading $percent%';
      case TransferStatus.done:
        return 'Done';
      case TransferStatus.duplicate:
        return 'Duplicate';
      case TransferStatus.failed:
        return 'Failed';
    }
  }
}
