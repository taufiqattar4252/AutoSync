const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('stream');
const express = require('express');
const multer = require('multer');
const qrcode = require('qrcode-terminal');

const {
  expandHomeDir,
  getLanIpAddress,
  readJsonFile,
  writeJsonFile,
  computeFileSha256,
  moveFile,
  safeDeleteFile,
  buildDestinationPath,
} = require('./utils');

// --- 1. Load Configuration ---
const PORT = 8787;
const HOST = '0.0.0.0';

const CONFIG_PATH = path.join(__dirname, 'config.json');
const defaultConfig = {
  employeeId: 'EMP001',
  saveRoot: '~/AutoEvidenceSync',
  maxFileSizeMB: 500,
  allowedMimeTypes: ['video/mp4', 'video/webm', 'image/png', 'image/jpeg'],
};

const userConfig = readJsonFile(CONFIG_PATH, {});
const config = { ...defaultConfig, ...userConfig };
const saveRoot = expandHomeDir(config.saveRoot);
const maxFileSizeBytes = Number(config.maxFileSizeMB) * 1024 * 1024;

// --- 2. Prepare Data Directories & State Files ---
const DATA_DIR = path.join(__dirname, 'data');
const TMP_DIR = path.join(DATA_DIR, 'tmp');
const PAIRING_FILE = path.join(DATA_DIR, 'pairing.json');
const DEVICES_FILE = path.join(DATA_DIR, 'devices.json');
const RECORDINGS_FILE = path.join(DATA_DIR, 'recordings.json');
const TRANSFER_LOG_FILE = path.join(DATA_DIR, 'transfer.log');
const DASHBOARD_DIST_DIR = path.resolve(__dirname, '..', 'dashboard', 'dist');
const DESKTOP_INSTALLER_DIR = path.resolve(__dirname, '..', 'receiver-desktop', 'dist-installer');
const MOBILE_APK_DIR = path.resolve(
  __dirname,
  '..',
  'mobile',
  'build',
  'app',
  'outputs',
  'flutter-apk'
);

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(saveRoot, { recursive: true });

if (!fs.existsSync(DEVICES_FILE)) {
  writeJsonFile(DEVICES_FILE, []);
}
if (!fs.existsSync(RECORDINGS_FILE)) {
  writeJsonFile(RECORDINGS_FILE, []);
}

// --- 3. Generate Pairing Token on Startup ---
const pairingToken = crypto.randomBytes(32).toString('hex');
writeJsonFile(PAIRING_FILE, {
  token: pairingToken,
  createdAt: new Date().toISOString(),
});

/**
 * Append a line to receiver/data/transfer.log with an ISO timestamp.
 */
function logTransfer(status, message) {
  const line = `[${new Date().toISOString()}] [${status}] ${message}\n`;
  fs.appendFile(TRANSFER_LOG_FILE, line, (err) => {
    if (err) {
      console.error('Failed to write to transfer.log:', err.message);
    }
  });
}

// --- 4. Configure Express & Multer (Disk Storage, Never in Memory) ---
const app = express();
app.use(express.json());
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  next(err);
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, TMP_DIR);
  },
  filename: (req, file, cb) => {
    const uniquePrefix = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    cb(null, `${uniquePrefix}.part`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: maxFileSizeBytes,
  },
  fileFilter: (req, file, cb) => {
    if (req._activeUploadId && activeUploads.has(req._activeUploadId)) {
      const entry = activeUploads.get(req._activeUploadId);
      entry.filename = file.originalname || entry.filename;
      entry.mediaType = file.mimetype.startsWith('video/') ? 'video' : 'image';
      broadcastUploadProgress();
    }
    if (!config.allowedMimeTypes.includes(file.mimetype)) {
      const err = new Error(`Unsupported MIME type: ${file.mimetype}`);
      err.statusCode = 400;
      return cb(err);
    }
    cb(null, true);
  },
});

// --- Active Upload Progress Tracking (SSE + JSON) ---
const activeUploads = new Map();
const sseClients = new Set();

function broadcastUploadProgress(completed = false) {
  if (sseClients.size === 0) return;
  const payload = JSON.stringify({
    uploads: Array.from(activeUploads.values()),
    completed,
  });
  const frame = `data: ${payload}\n\n`;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(frame);
    } catch {
      sseClients.delete(clientRes);
    }
  }
}

/**
 * Middleware: Verify "Authorization: Bearer <deviceToken>" against data/devices.json.
 */
function authenticateDevice(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);

  if (!match) {
    logTransfer('FAILURE', 'Upload rejected: missing Authorization Bearer token');
    return res.status(401).json({ error: 'Missing Authorization Bearer token' });
  }

  const token = match[1].trim();
  const devices = readJsonFile(DEVICES_FILE, []);
  const device = devices.find((d) => d.deviceToken === token);

  if (!device) {
    logTransfer('FAILURE', 'Upload rejected: invalid deviceToken');
    return res.status(401).json({ error: 'Invalid device token' });
  }

  req.device = device;
  next();
}

// --- 5. API Endpoints ---

// Health check used by the dashboard and phone app
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    employeeId: config.employeeId,
    laptopName: os.hostname(),
    lanIp: getLanIpAddress(),
    port: PORT,
    saveRoot,
    time: new Date().toISOString(),
  });
});

// Open the laptop storage folder in File Explorer / Finder (localhost only)
app.post('/open-folder', (req, res) => {
  const remoteAddr = req.socket ? req.socket.remoteAddress : '';
  const isLocalhost =
    remoteAddr === '127.0.0.1' ||
    remoteAddr === '::1' ||
    remoteAddr === '::ffff:127.0.0.1';

  if (!isLocalhost) {
    return res.status(403).json({ error: 'Forbidden: localhost only' });
  }

  fs.mkdirSync(saveRoot, { recursive: true });
  const cmd =
    process.platform === 'win32'
      ? 'explorer.exe'
      : process.platform === 'darwin'
      ? 'open'
      : 'xdg-open';

  const child = spawn(cmd, [saveRoot], { detached: true, stdio: 'ignore' });
  child.unref();
  return res.json({ ok: true, path: saveRoot });
});

// Pair a phone using the startup pairing token
app.post('/pair', (req, res) => {
  const { token, deviceName, deviceId } = req.body || {};

  if (!token || !deviceName || !deviceId) {
    return res.status(400).json({ error: 'token, deviceName, and deviceId are required' });
  }

  const pairingData = readJsonFile(PAIRING_FILE, {});
  if (!pairingData.token || token !== pairingData.token) {
    return res.status(401).json({ error: 'Invalid pairing token' });
  }

  const deviceToken = crypto.randomBytes(32).toString('hex');
  const devices = readJsonFile(DEVICES_FILE, []);

  const existingIndex = devices.findIndex((d) => d.deviceId === deviceId);
  const deviceRecord = {
    deviceId: String(deviceId),
    deviceName: String(deviceName),
    deviceToken,
    pairedAt: new Date().toISOString(),
  };

  if (existingIndex >= 0) {
    devices[existingIndex] = deviceRecord;
  } else {
    devices.push(deviceRecord);
  }

  writeJsonFile(DEVICES_FILE, devices);
  console.log(`Paired device: ${deviceRecord.deviceName} (${deviceRecord.deviceId})`);

  return res.json({
    ok: true,
    deviceToken,
  });
});

// Server-Sent Events stream for live upload percentage on the dashboard
app.get('/upload-progress', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();

  sseClients.add(res);
  const initialPayload = JSON.stringify({
    uploads: Array.from(activeUploads.values()),
    completed: false,
  });
  res.write(`data: ${initialPayload}\n\n`);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

// JSON snapshot of active uploads
app.get('/uploads/active', (req, res) => {
  res.json(Array.from(activeUploads.values()));
});

// Upload a video or screenshot from a paired phone
app.post('/upload', authenticateDevice, (req, res) => {
  const uploadTrackingId = crypto.randomUUID();
  const totalBytes = Number(req.headers['content-length']) || 0;
  const startSocketBytes = req.socket ? req.socket.bytesRead : 0;

  req._activeUploadId = uploadTrackingId;
  activeUploads.set(uploadTrackingId, {
    id: uploadTrackingId,
    deviceName: req.device.deviceName,
    filename: 'Incoming file...',
    mediaType: 'file',
    stage: 'Uploading',
    bytesReceived: 0,
    totalBytes,
    percent: 0,
    startedAt: new Date().toISOString(),
  });
  broadcastUploadProgress();

  const progressTimer = setInterval(() => {
    const entry = activeUploads.get(uploadTrackingId);
    if (!entry || !req.socket || entry.stage !== 'Uploading') return;
    const received = Math.max(0, req.socket.bytesRead - startSocketBytes);
    const clamped = totalBytes > 0 ? Math.min(received, totalBytes) : received;
    const nextPercent =
      totalBytes > 0 ? Math.min(99, Math.round((clamped / totalBytes) * 100)) : 0;
    if (nextPercent !== entry.percent || clamped !== entry.bytesReceived) {
      entry.bytesReceived = clamped;
      entry.percent = nextPercent;
      broadcastUploadProgress();
    }
  }, 80);

  let cleanedUp = false;
  const cleanupUploadTracking = (didCompleteNewFile = false) => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(progressTimer);
    const entry = activeUploads.get(uploadTrackingId);
    if (!entry) return;

    if (didCompleteNewFile) {
      entry.bytesReceived = entry.totalBytes || entry.bytesReceived;
      entry.percent = 100;
      entry.stage = 'Completed';
      broadcastUploadProgress(true);
      setTimeout(() => {
        activeUploads.delete(uploadTrackingId);
        broadcastUploadProgress(false);
      }, 1500);
    } else {
      activeUploads.delete(uploadTrackingId);
      broadcastUploadProgress(false);
    }
  };

  // Use res.on('close') instead of req.on('close'): in Node 20+, req emits 'close'
  // as soon as the request body finishes reading, before SHA-256 verification completes.
  res.on('close', () => {
    if (!res.writableEnded) {
      cleanupUploadTracking(false);
    }
  });

  upload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      cleanupUploadTracking(false);
      await safeDeleteFile(req.file && req.file.path);
      const status = uploadErr.code === 'LIMIT_FILE_SIZE' ? 400 : (uploadErr.statusCode || 400);
      const msg =
        uploadErr.code === 'LIMIT_FILE_SIZE'
          ? `File exceeds maxFileSizeMB (${config.maxFileSizeMB} MB)`
          : uploadErr.message;
      logTransfer('FAILURE', `device=${req.device.deviceId} error="${msg}"`);
      return res.status(status).json({ error: msg });
    }

    if (!req.file) {
      cleanupUploadTracking(false);
      logTransfer('FAILURE', `device=${req.device.deviceId} error="No file provided"`);
      return res.status(400).json({ error: 'No file field uploaded' });
    }

    const tempPath = req.file.path;
    const activeEntry = activeUploads.get(uploadTrackingId);
    if (activeEntry) {
      activeEntry.filename = (req.body && req.body.originalName) || req.file.originalname || activeEntry.filename;
      activeEntry.bytesReceived = activeEntry.totalBytes || req.file.size;
      activeEntry.percent = 99;
      activeEntry.stage = 'Verifying & saving...';
      broadcastUploadProgress();
    }

    try {
      const { sha256, deviceId, originalName, mediaType, capturedAt } = req.body || {};

      // Validate deviceId if sent by client
      if (deviceId && deviceId !== req.device.deviceId) {
        cleanupUploadTracking(false);
        await safeDeleteFile(tempPath);
        logTransfer(
          'FAILURE',
          `device=${req.device.deviceId} providedDeviceId=${deviceId} error="deviceId mismatch"`
        );
        return res.status(403).json({ error: 'deviceId does not match paired token' });
      }

      // Validate sha256 field
      if (!sha256 || typeof sha256 !== 'string') {
        cleanupUploadTracking(false);
        await safeDeleteFile(tempPath);
        logTransfer('FAILURE', `device=${req.device.deviceId} error="Missing sha256 field"`);
        return res.status(400).json({ error: 'sha256 field is required' });
      }

      const expectedSha = sha256.trim().toLowerCase();
      const actualSha = await computeFileSha256(tempPath);

      if (actualSha !== expectedSha) {
        cleanupUploadTracking(false);
        await safeDeleteFile(tempPath);
        logTransfer(
          'FAILURE',
          `device=${req.device.deviceId} file="${originalName || req.file.originalname}" error="SHA-256 mismatch (expected=${expectedSha}, actual=${actualSha})"`
        );
        return res.status(400).json({ error: 'SHA-256 checksum mismatch' });
      }

      // Check for duplicate recording by SHA-256 (ignore entries deleted from disk)
      const recordings = readJsonFile(RECORDINGS_FILE, []);
      const existing = recordings.find(
        (r) => r.sha256 === actualSha && r.filePath && fs.existsSync(r.filePath)
      );
      if (existing) {
        cleanupUploadTracking(false);
        await safeDeleteFile(tempPath);
        logTransfer(
          'DUPLICATE',
          `device=${req.device.deviceId} sha256=${actualSha} existingId=${existing.id}`
        );
        return res.status(200).json({ duplicate: true });
      }

      // Determine mediaType ("video" or "image")
      const resolvedMediaType =
        mediaType === 'video' || mediaType === 'image'
          ? mediaType
          : req.file.mimetype.startsWith('video/')
          ? 'video'
          : 'image';

      const sourceName = originalName || req.file.originalname || 'evidence';
      const { fullPath, savedFilename, isoDate } = buildDestinationPath(
        saveRoot,
        config.employeeId,
        resolvedMediaType,
        capturedAt,
        sourceName
      );

      // Move file from temp folder to final organized folder
      await moveFile(tempPath, fullPath);

      const newRecording = {
        id: crypto.randomUUID(),
        filename: savedFilename,
        filePath: fullPath,
        mimeType: req.file.mimetype,
        size: req.file.size,
        mediaType: resolvedMediaType,
        deviceId: req.device.deviceId,
        deviceName: req.device.deviceName,
        capturedAt: isoDate,
        uploadedAt: new Date().toISOString(),
        sha256: actualSha,
      };

      recordings.push(newRecording);
      writeJsonFile(RECORDINGS_FILE, recordings);

      logTransfer(
        'SUCCESS',
        `id=${newRecording.id} device=${req.device.deviceId} file="${savedFilename}" size=${req.file.size} sha256=${actualSha}`
      );

      cleanupUploadTracking(true);
      return res.json({ ok: true, id: newRecording.id });
    } catch (err) {
      cleanupUploadTracking(false);
      await safeDeleteFile(tempPath);
      logTransfer('FAILURE', `device=${req.device.deviceId} error="${err.message}"`);
      console.error('Upload error:', err);
      return res.status(500).json({ error: 'Internal server error during upload' });
    }
  });
});

// List all recordings (newest first, pruning any deleted from disk)
app.get('/recordings', (req, res) => {
  const recordings = readJsonFile(RECORDINGS_FILE, []);
  const existing = recordings.filter((r) => r.filePath && fs.existsSync(r.filePath));
  if (existing.length !== recordings.length) {
    writeJsonFile(RECORDINGS_FILE, existing);
  }
  const result = existing
    .map(({ id, filename, filePath, size, mediaType, deviceName, capturedAt, uploadedAt, sha256 }) => ({
      id,
      filename,
      filePath,
      size,
      mediaType,
      deviceName,
      capturedAt,
      uploadedAt,
      sha256,
    }))
    .sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));

  res.json(result);
});

// Delete a recording from disk and metadata (localhost only)
app.delete('/recordings/:id', async (req, res) => {
  const remoteAddr = req.socket ? req.socket.remoteAddress : '';
  const isLocalhost =
    remoteAddr === '127.0.0.1' ||
    remoteAddr === '::1' ||
    remoteAddr === '::ffff:127.0.0.1';

  if (!isLocalhost) {
    return res.status(403).json({ error: 'Forbidden: localhost only' });
  }

  const recordings = readJsonFile(RECORDINGS_FILE, []);
  const index = recordings.findIndex((r) => r.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ error: 'Recording not found' });
  }

  const [removed] = recordings.splice(index, 1);
  writeJsonFile(RECORDINGS_FILE, recordings);
  await safeDeleteFile(removed.filePath);
  broadcastUploadProgress(true);
  return res.json({ ok: true });
});

// Stream media file with HTTP Range support for video seeking
app.get('/media/:id', (req, res) => {
  const recordings = readJsonFile(RECORDINGS_FILE, []);
  const recording = recordings.find((r) => r.id === req.params.id);

  if (!recording || !recording.filePath || !fs.existsSync(recording.filePath)) {
    return res.status(404).json({ error: 'Recording not found' });
  }

  const stat = fs.statSync(recording.filePath);
  const fileSize = stat.size;
  const contentType = recording.mimeType || 'application/octet-stream';
  const range = req.headers.range;

  if (!range) {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
    });
    const stream = fs.createReadStream(recording.filePath);
    pipeline(stream, res, () => {});
    return;
  }

  // Parse Range header, e.g. "bytes=0-1023" or "bytes=1024-"
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match || fileSize === 0) {
    res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
    return res.end();
  }

  let start;
  let end;

  if (match[1] === '' && match[2] !== '') {
    // Suffix byte range: bytes=-N
    const suffixLength = Number(match[2]);
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? fileSize - 1 : Math.min(Number(match[2]), fileSize - 1);
  }

  if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end || start >= fileSize) {
    res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
    return res.end();
  }

  const chunkSize = end - start + 1;
  res.writeHead(206, {
    'Content-Range': `bytes ${start}-${end}/${fileSize}`,
    'Accept-Ranges': 'bytes',
    'Content-Length': chunkSize,
    'Content-Type': contentType,
  });

  const stream = fs.createReadStream(recording.filePath, { start, end });
  pipeline(stream, res, () => {});
});

// Download recording as an attachment
app.get('/download/:id', (req, res) => {
  const recordings = readJsonFile(RECORDINGS_FILE, []);
  const recording = recordings.find((r) => r.id === req.params.id);

  if (!recording || !recording.filePath || !fs.existsSync(recording.filePath)) {
    return res.status(404).json({ error: 'Recording not found' });
  }

  res.download(recording.filePath, recording.filename);
});

// List paired devices (omitting secret deviceToken)
app.get('/devices', (req, res) => {
  const devices = readJsonFile(DEVICES_FILE, []);
  const safeList = devices.map(({ deviceId, deviceName, pairedAt }) => ({
    deviceId,
    deviceName,
    pairedAt,
  }));
  res.json(safeList);
});

// List available desktop installers (.exe / .dmg) so users can download from the dashboard
app.get('/downloads/desktop', (req, res) => {
  if (!fs.existsSync(DESKTOP_INSTALLER_DIR)) {
    return res.json({ files: [] });
  }
  const entries = fs.readdirSync(DESKTOP_INSTALLER_DIR, { withFileTypes: true });
  const files = entries
    .filter((entry) => {
      if (!entry.isFile()) return false;
      const lower = entry.name.toLowerCase();
      return (
        (lower.endsWith('.exe') || lower.endsWith('.dmg')) &&
        !lower.startsWith('__uninstaller')
      );
    })
    .map((entry) => {
      const fullPath = path.join(DESKTOP_INSTALLER_DIR, entry.name);
      const stat = fs.statSync(fullPath);
      const platform = entry.name.toLowerCase().endsWith('.dmg') ? 'macOS' : 'Windows';
      return {
        name: entry.name,
        platform,
        size: stat.size,
        url: `/downloads/desktop/${encodeURIComponent(entry.name)}`,
      };
    });
  res.json({ files });
});

// Download a desktop installer file
app.get('/downloads/desktop/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename || '');
  const lower = safeName.toLowerCase();
  if ((!lower.endsWith('.exe') && !lower.endsWith('.dmg')) || lower.startsWith('__uninstaller')) {
    return res.status(400).json({ error: 'Invalid installer file' });
  }
  const fullPath = path.join(DESKTOP_INSTALLER_DIR, safeName);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'Installer not found' });
  }
  res.download(fullPath, safeName);
});

// Helper to find built Android APK files (preferring release over debug)
function getMobileApkFiles() {
  if (!fs.existsSync(MOBILE_APK_DIR)) return [];
  const entries = fs.readdirSync(MOBILE_APK_DIR, { withFileTypes: true });
  const apks = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.apk'))
    .map((entry) => {
      const fullPath = path.join(MOBILE_APK_DIR, entry.name);
      const stat = fs.statSync(fullPath);
      const isRelease = entry.name.toLowerCase().includes('release');
      return {
        name: entry.name,
        downloadName: isRelease
          ? 'AutoEvidence-Sync-Android.apk'
          : 'AutoEvidence-Sync-Android-debug.apk',
        platform: 'Android',
        variant: isRelease ? 'release' : 'debug',
        size: stat.size,
        url: `/downloads/mobile/${encodeURIComponent(entry.name)}`,
      };
    })
    .sort((a, b) => (a.variant === 'release' ? -1 : 1) - (b.variant === 'release' ? -1 : 1));

  const releaseOnly = apks.filter((a) => a.variant === 'release');
  return releaseOnly.length > 0 ? releaseOnly : apks.slice(0, 1);
}

// List available Android APK downloads
app.get('/downloads/mobile', (req, res) => {
  res.json({
    lanIp: getLanIpAddress(),
    port: PORT,
    files: getMobileApkFiles(),
  });
});

// Download Android APK with proper MIME type so Android installs it directly
app.get('/downloads/mobile/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename || '');
  if (!safeName.toLowerCase().endsWith('.apk')) {
    return res.status(400).json({ error: 'Invalid APK file' });
  }
  let fullPath = path.join(MOBILE_APK_DIR, safeName);
  if (!fs.existsSync(fullPath)) {
    const fallback = getMobileApkFiles()[0];
    if (!fallback) {
      return res.status(404).json({ error: 'Android APK not built yet' });
    }
    fullPath = path.join(MOBILE_APK_DIR, fallback.name);
  }
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.download(fullPath, safeName);
});

// --- 6. Serve Built Dashboard ---
if (fs.existsSync(DASHBOARD_DIST_DIR)) {
  app.use(express.static(DASHBOARD_DIST_DIR));
  app.get('/', (req, res) => {
    res.sendFile(path.join(DASHBOARD_DIST_DIR, 'index.html'));
  });
} else {
  app.get('/', (req, res) => {
    res
      .status(200)
      .send(
        '<h1>AutoEvidence Sync Receiver Running</h1><p>Dashboard is not built yet. Run <code>npm run build</code> inside <code>dashboard/</code>.</p>'
      );
  });
}

// --- 7. Start Server & Print Pairing QR Code ---
app.listen(PORT, HOST, () => {
  const lanIp = getLanIpAddress();
  const pairingPayload = {
    host: lanIp,
    port: PORT,
    token: pairingToken,
    employeeId: config.employeeId,
  };
  const pairingJson = JSON.stringify(pairingPayload);

  console.log('\n==================================================');
  console.log('  AutoEvidence Sync Receiver');
  console.log('==================================================');
  console.log(`  Dashboard : http://localhost:${PORT}`);
  console.log(`  LAN URL   : http://${lanIp}:${PORT}`);
  console.log(`  Save Root : ${saveRoot}`);
  console.log('--------------------------------------------------');
  console.log('  Scan this QR code in the Android app to pair:\n');
  qrcode.generate(pairingJson, { small: true });
  console.log('  Pairing JSON:');
  console.log(`  ${pairingJson}`);
  console.log('==================================================\n');
});

