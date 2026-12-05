import 'dart:async';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:path/path.dart' as p;

import '../models/pairing_config.dart';
import '../models/transfer_item.dart';
import 'storage_service.dart';

class _DigestSink implements Sink<Digest> {
  Digest? value;

  @override
  void add(Digest data) {
    value = data;
  }

  @override
  void close() {}
}

class HealthResult {
  const HealthResult({
    required this.online,
    this.laptopName,
    this.employeeId,
  });

  final bool online;
  final String? laptopName;
  final String? employeeId;
}

class UploadService {
  UploadService()
      : _dio = Dio(
          BaseOptions(
            connectTimeout: const Duration(seconds: 10),
            receiveTimeout: const Duration(seconds: 60),
            sendTimeout: const Duration(minutes: 5),
          ),
        );

  final Dio _dio;

  /// Ping GET /health on the receiver.
  Future<HealthResult> pingHealth(PairingConfig config) async {
    try {
      final response = await _dio.get<Map<String, dynamic>>(
        '${config.baseUrl}/health',
        options: Options(
          receiveTimeout: const Duration(seconds: 5),
          sendTimeout: const Duration(seconds: 5),
        ),
      );
      final data = response.data;
      if (response.statusCode == 200 && data != null && data['status'] == 'ok') {
        return HealthResult(
          online: true,
          laptopName: data['laptopName']?.toString(),
          employeeId: data['employeeId']?.toString(),
        );
      }
      return const HealthResult(online: false);
    } catch (_) {
      return const HealthResult(online: false);
    }
  }

  /// Pair with POST /pair and return the issued deviceToken.
  Future<String> pairDevice({
    required String host,
    required int port,
    required String token,
    required String deviceName,
    required String deviceId,
  }) async {
    final response = await _dio.post<Map<String, dynamic>>(
      'http://$host:$port/pair',
      data: <String, dynamic>{
        'token': token,
        'deviceName': deviceName,
        'deviceId': deviceId,
      },
      options: Options(contentType: Headers.jsonContentType),
    );

    final data = response.data;
    if (response.statusCode == 200 && data != null && data['ok'] == true) {
      final deviceToken = data['deviceToken']?.toString();
      if (deviceToken != null && deviceToken.isNotEmpty) {
        return deviceToken;
      }
    }
    throw Exception('Invalid response from receiver during pairing');
  }

  /// Compute SHA-256 of a file by streaming chunks from disk (never loads whole file into RAM).
  Future<String> computeSha256Streaming(File file) async {
    final sink = _DigestSink();
    final input = sha256.startChunkedConversion(sink);

    await for (final chunk in file.openRead()) {
      input.add(chunk);
    }
    input.close();

    final digest = sink.value;
    if (digest == null) {
      throw StateError('Failed to compute SHA-256 for ${file.path}');
    }
    return digest.toString().toLowerCase();
  }

  /// Upload a single TransferItem with up to 3 network retries (2s, 4s, 8s backoff).
  /// Returns true if the receiver was reachable (done/duplicate/4xx),
  /// or false if the receiver was unreachable (item marked Pending for retry).
  Future<bool> uploadItem({
    required TransferItem item,
    required PairingConfig config,
    required StorageService storageService,
    required void Function() onUpdate,
  }) async {
    item.status = TransferStatus.uploading;
    item.progress = 0.0;
    item.errorMessage = null;
    onUpdate();

    try {
      final fileSha256 = await computeSha256Streaming(item.file);

      // Check local SHA-256 cache before sending over the network
      final uploadedMap = await storageService.loadUploadedMap();
      if (uploadedMap.containsKey(item.assetId) ||
          uploadedMap.containsValue(fileSha256)) {
        item.status = TransferStatus.duplicate;
        item.progress = 1.0;
        await storageService.markAssetUploaded(item.assetId, fileSha256);
        onUpdate();
        return true;
      }

      final mimeType = _resolveMimeType(item.fileName, item.mediaType);

      const maxAttempts = 4; // Initial attempt + 3 retries
      const backoffSeconds = <int>[2, 4, 8];

      for (int attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          final formData = FormData.fromMap(<String, dynamic>{
            'file': await MultipartFile.fromFile(
              item.file.path,
              filename: item.fileName,
              contentType: mimeType,
            ),
            'sha256': fileSha256,
            'deviceId': config.deviceId,
            'originalName': item.fileName,
            'mediaType': item.mediaType,
            'capturedAt': item.capturedAt.toUtc().toIso8601String(),
          });

          final response = await _dio.post<Map<String, dynamic>>(
            '${config.baseUrl}/upload',
            data: formData,
            options: Options(
              headers: <String, String>{
                'Authorization': 'Bearer ${config.deviceToken}',
              },
            ),
            onSendProgress: (int sent, int total) {
              if (total > 0) {
                item.progress = sent / total;
                onUpdate();
              }
            },
          );

          final data = response.data;
          if (data != null && data['duplicate'] == true) {
            item.status = TransferStatus.duplicate;
            item.progress = 1.0;
            await storageService.markAssetUploaded(item.assetId, fileSha256);
            onUpdate();
            return true;
          }

          if (data != null && data['ok'] == true) {
            item.status = TransferStatus.done;
            item.progress = 1.0;
            await storageService.markAssetUploaded(item.assetId, fileSha256);
            onUpdate();
            return true;
          }

          throw Exception('Unexpected server response: $data');
        } on DioException catch (e) {
          final isNetworkError = _isRetryableNetworkError(e);
          if (isNetworkError && attempt < maxAttempts) {
            final delaySec = backoffSeconds[attempt - 1];
            item.progress = 0.0;
            onUpdate();
            await Future<void>.delayed(Duration(seconds: delaySec));
            continue;
          }

          if (isNetworkError) {
            // Receiver unreachable: keep item Pending so the next trigger retries it
            item.status = TransferStatus.pending;
            item.progress = 0.0;
            item.errorMessage = 'Receiver offline — will retry on next sync';
            onUpdate();
            return false;
          }

          // Non-network HTTP error (e.g. 400/401)
          final serverError = _extractServerError(e);
          throw Exception(serverError);
        }
      }
      return true;
    } catch (e) {
      item.status = TransferStatus.failed;
      item.errorMessage = e.toString().replaceFirst('Exception: ', '');
      onUpdate();
      return true;
    }
  }

  bool _isRetryableNetworkError(DioException e) {
    switch (e.type) {
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
      case DioExceptionType.connectionError:
      case DioExceptionType.unknown:
        return true;
      case DioExceptionType.badCertificate:
      case DioExceptionType.badResponse:
      case DioExceptionType.cancel:
      case DioExceptionType.transformTimeout:
        return false;
    }
  }

  String _extractServerError(DioException e) {
    final data = e.response?.data;
    if (data is Map && data['error'] != null) {
      return data['error'].toString();
    }
    return e.message ?? 'Network error during upload';
  }

  DioMediaType _resolveMimeType(String fileName, String mediaType) {
    final ext = p.extension(fileName).toLowerCase();
    switch (ext) {
      case '.mp4':
        return DioMediaType('video', 'mp4');
      case '.webm':
        return DioMediaType('video', 'webm');
      case '.png':
        return DioMediaType('image', 'png');
      case '.jpg':
      case '.jpeg':
        return DioMediaType('image', 'jpeg');
      default:
        return mediaType == 'video'
            ? DioMediaType('video', 'mp4')
            : DioMediaType('image', 'jpeg');
    }
  }
}
