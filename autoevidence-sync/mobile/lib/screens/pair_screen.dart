import 'dart:convert';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:permission_handler/permission_handler.dart';

import '../models/pairing_config.dart';
import '../services/storage_service.dart';
import '../services/upload_service.dart';
import 'home_screen.dart';

class PairScreen extends StatefulWidget {
  const PairScreen({super.key});

  @override
  State<PairScreen> createState() => _PairScreenState();
}

class _PairScreenState extends State<PairScreen> {
  final StorageService _storageService = StorageService();
  final UploadService _uploadService = UploadService();

  bool _isScanning = false;
  bool _isPairing = false;
  String? _statusMessage;
  bool _isError = false;
  MobileScannerController? _scannerController;

  @override
  void dispose() {
    _scannerController?.dispose();
    super.dispose();
  }

  Future<void> _startScan() async {
    final cameraStatus = await Permission.camera.request();
    if (!mounted) return;

    if (!cameraStatus.isGranted) {
      setState(() {
        _isError = true;
        _statusMessage =
            'Camera permission is required to scan the receiver QR code.';
      });
      return;
    }

    _scannerController?.dispose();
    _scannerController = MobileScannerController(
      detectionSpeed: DetectionSpeed.noDuplicates,
    );

    setState(() {
      _isScanning = true;
      _statusMessage = null;
      _isError = false;
    });
  }

  Future<void> _stopScan() async {
    await _scannerController?.stop();
    if (!mounted) return;
    setState(() {
      _isScanning = false;
    });
  }

  Future<void> _onBarcodeDetect(BarcodeCapture capture) async {
    if (_isPairing) return;

    String? rawValue;
    for (final barcode in capture.barcodes) {
      if (barcode.rawValue != null && barcode.rawValue!.isNotEmpty) {
        rawValue = barcode.rawValue;
        break;
      }
    }
    if (rawValue == null) return;

    await _scannerController?.stop();
    if (!mounted) return;

    setState(() {
      _isScanning = false;
      _isPairing = true;
      _isError = false;
      _statusMessage = 'Pairing with receiver...';
    });

    try {
      final decoded = jsonDecode(rawValue);
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException('QR code does not contain a JSON object.');
      }

      final host = decoded['host']?.toString().trim() ?? '';
      final portRaw = decoded['port'];
      final port = portRaw is int
          ? portRaw
          : int.tryParse(portRaw?.toString() ?? '') ?? 0;
      final token = decoded['token']?.toString().trim() ?? '';
      final employeeId = decoded['employeeId']?.toString().trim() ?? '';

      if (host.isEmpty || port <= 0 || token.isEmpty || employeeId.isEmpty) {
        throw const FormatException(
          'QR JSON missing host, port, token, or employeeId.',
        );
      }

      final deviceId = await _storageService.getOrCreateDeviceId();
      final deviceInfo = DeviceInfoPlugin();
      final androidInfo = await deviceInfo.androidInfo;
      final deviceName =
          '${androidInfo.manufacturer} ${androidInfo.model}'.trim();

      final deviceToken = await _uploadService.pairDevice(
        host: host,
        port: port,
        token: token,
        deviceName: deviceName.isEmpty ? 'Android Phone' : deviceName,
        deviceId: deviceId,
      );

      final config = PairingConfig(
        host: host,
        port: port,
        deviceToken: deviceToken,
        employeeId: employeeId,
        deviceId: deviceId,
        deviceName: deviceName.isEmpty ? 'Android Phone' : deviceName,
      );

      await _storageService.savePairingConfig(config);
      if (!mounted) return;

      setState(() {
        _isPairing = false;
        _isError = false;
        _statusMessage = 'Paired successfully as ${config.deviceName}!';
      });

      Navigator.of(context).pushReplacement(
        MaterialPageRoute<void>(
          builder: (_) => HomeScreen(initialConfig: config),
        ),
      );
    } on DioException catch (e) {
      if (!mounted) return;
      final respData = e.response?.data;
      final serverMsg = (respData is Map && respData['error'] != null)
          ? respData['error'].toString()
          : (e.message ?? 'Could not reach receiver on Wi-Fi.');
      setState(() {
        _isPairing = false;
        _isError = true;
        _statusMessage = 'Pairing failed: $serverMsg';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _isPairing = false;
        _isError = true;
        _statusMessage =
            'Pairing failed: ${e.toString().replaceFirst('Exception: ', '')}';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final scannerController = _scannerController;
    return Scaffold(
      appBar: AppBar(
        title: const Text('AutoEvidence Sync — Pair'),
      ),
      body: Padding(
        padding: const EdgeInsets.all(20),
        child: _isScanning && scannerController != null
            ? Column(
                children: [
                  Expanded(
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(12),
                      child: MobileScanner(
                        controller: scannerController,
                        onDetect: _onBarcodeDetect,
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    'Point the camera at the QR code in your laptop terminal.',
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 12),
                  OutlinedButton.icon(
                    onPressed: _stopScan,
                    icon: const Icon(Icons.close),
                    label: const Text('Cancel'),
                  ),
                ],
              )
            : Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Icon(
                    Icons.qr_code_scanner,
                    size: 72,
                    color: Colors.indigo,
                  ),
                  const SizedBox(height: 20),
                  const Text(
                    'Pair with Laptop Receiver',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(height: 8),
                  const Text(
                    'Ensure your phone and laptop are on the same Wi-Fi network, then scan the QR code printed by the receiver.',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Colors.black54),
                  ),
                  const SizedBox(height: 28),
                  ElevatedButton.icon(
                    onPressed: _isPairing ? null : _startScan,
                    icon: _isPairing
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.qr_code),
                    label: Text(_isPairing ? 'Pairing...' : 'Scan QR to pair'),
                    style: ElevatedButton.styleFrom(
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                  ),
                  if (_statusMessage != null) ...[
                    const SizedBox(height: 20),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: _isError
                            ? Colors.red.shade50
                            : Colors.green.shade50,
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(
                          color: _isError
                              ? Colors.red.shade200
                              : Colors.green.shade200,
                        ),
                      ),
                      child: Text(
                        _statusMessage!,
                        style: TextStyle(
                          color: _isError
                              ? Colors.red.shade900
                              : Colors.green.shade900,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
      ),
    );
  }
}
