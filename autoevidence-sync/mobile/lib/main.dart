import 'package:flutter/material.dart';

import 'models/pairing_config.dart';
import 'screens/home_screen.dart';
import 'screens/pair_screen.dart';
import 'services/background_sync_service.dart';
import 'services/storage_service.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await StorageService().releaseCrossIsolateLock();
  await BackgroundSyncService.initializeWorkmanager();
  runApp(const AutoEvidenceSyncApp());
}

class AutoEvidenceSyncApp extends StatefulWidget {
  const AutoEvidenceSyncApp({super.key});

  @override
  State<AutoEvidenceSyncApp> createState() => _AutoEvidenceSyncAppState();
}

class _AutoEvidenceSyncAppState extends State<AutoEvidenceSyncApp> {
  final StorageService _storageService = StorageService();
  late final Future<PairingConfig?> _startupFuture;

  @override
  void initState() {
    super.initState();
    _startupFuture = _storageService.loadPairingConfig();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'AutoEvidence Sync',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorSchemeSeed: Colors.indigo,
        useMaterial3: true,
      ),
      home: FutureBuilder<PairingConfig?>(
        future: _startupFuture,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Scaffold(
              body: Center(child: CircularProgressIndicator()),
            );
          }

          final config = snapshot.data;
          if (config != null) {
            return HomeScreen(initialConfig: config);
          }
          return const PairScreen();
        },
      ),
    );
  }
}
