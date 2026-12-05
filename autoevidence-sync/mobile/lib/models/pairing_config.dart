class PairingConfig {
  const PairingConfig({
    required this.host,
    required this.port,
    required this.deviceToken,
    required this.employeeId,
    required this.deviceId,
    required this.deviceName,
  });

  final String host;
  final int port;
  final String deviceToken;
  final String employeeId;
  final String deviceId;
  final String deviceName;

  String get baseUrl => 'http://$host:$port';
}
