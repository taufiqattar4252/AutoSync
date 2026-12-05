const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('stream');
const express = require('express');
const multer = require('multer');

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

const DEFAULT_CONFIG = {
  employeeId: 'EMP001',
  saveRoot: '~/AutoEvidenceSync',
  maxFileSizeMB: 500,
  allowedMimeTypes: ['video/mp4', 'video/webm', 'image/png', 'image/jpeg'],
};

let httpServer = null;
let currentState = null;

/**
 * Return the current pairing JSON payload: { host, port, token, employeeId }.
 */
function getPairingInfo() {
  if (!currentState) {
    return null;
  }
  return {
    host: currentState.lanIp,
    port: currentState.port,
    token: currentState.pairingToken,
    employeeId: currentState.config.employeeId,
  };
}

/**
 * Generate a fresh 32-byte pairing token, save it to pairing.json, and return getPairingInfo().
 */
function regeneratePairingToken() {
  if (!currentState) {
    return null;
  }
  const newToken = crypto.randomBytes(32).toString('hex');
  currentState.pairingToken = newToken;
  writeJsonFile(currentState.pairingFile, {
    token: newToken,
    createdAt: new Date().toISOString(),
  });
  return getPairingInfo();
}

/**
 * Start the Express receiver HTTP server without calling listen at module load.
 * @param {object} options
 * @param {number} [options.port=8787]
 * @param {string} options.dataDir - Directory holding config.json and runtime data/
 * @param {string} [options.saveRoot] - Optional expanded root directory for saved media
 * @param {string} [options.publicDir] - Directory containing built dashboard static files
 * @returns {Promise<{ lanIp: string, port: number, pairingToken: string, laptopName: string }>}
 */
function startServer({ port = 8787, dataDir, saveRoot, publicDir, onOpenFolder } = {}) {
  if (httpServer) {
    return Promise.resolve({
      lanIp: currentState.lanIp,
      port: currentState.port,
      pairingToken: currentState.pairingToken,
      laptopName: currentState.laptopName,
    });
  }

  if (!dataDir) {
    return Promise.reject(new Error('dataDir is required to start the receiver'));
  }

  const resolvedPort = Number(port) || 8787;
  const host = '0.0.0.0';

  // --- 1. Load Config from dataDir ---
  const configPath = path.join(dataDir, 'config.json');
  const userConfig = readJsonFile(configPath, {});
  const config = { ...DEFAULT_CONFIG, ...userConfig };
  const resolvedSaveRoot = saveRoot
    ? path.resolve(saveRoot)
    : expandHomeDir(config.saveRoot);
  const maxFileSizeBytes = Number(config.maxFileSizeMB) * 1024 * 1024;

  // --- 2. Prepare Runtime Data Directories & Files inside dataDir ---
  const runtimeDataDir = path.join(dataDir, 'data');
  const tmpDir = path.join(runtimeDataDir, 'tmp');
  const pairingFile = path.join(runtimeDataDir, 'pairing.json');
  const devicesFile = path.join(runtimeDataDir, 'devices.json');
  const recordingsFile = path.join(runtimeDataDir, 'recordings.json');
  const transferLogFile = path.join(runtimeDataDir, 'transfer.log');
  const resolvedPublicDir = publicDir
    ? path.resolve(publicDir)
    : path.join(__dirname, 'public');
  const desktopInstallerDir = path.resolve(__dirname, '..', 'dist-installer');
  const mobileApkSearchDirs = [
    path.resolve(__dirname, '..', '..', 'mobile', 'build', 'app', 'outputs', 'flutter-apk'),
    path.join(dataDir, 'mobile-apk'),
    path.join(process.resourcesPath || '', 'mobile-apk'),
  ];

  fs.mkdirSync(runtimeDataDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(resolvedSaveRoot, { recursive: true });

  if (!fs.existsSync(devicesFile)) {
    writeJsonFile(devicesFile, []);
  }
  if (!fs.existsSync(recordingsFile)) {
    writeJsonFile(recordingsFile, []);
  }

  // --- 3. Generate Pairing Token on Startup ---
  const pairingToken = crypto.randomBytes(32).toString('hex');
  writeJsonFile(pairingFile, {
    token: pairingToken,
    createdAt: new Date().toISOString(),
  });

  const lanIp = getLanIpAddress();
  const laptopName = os.hostname();

  const activeUploads = new Map();
  const sseClients = new Set();

  currentState = {
    config,
    port: resolvedPort,
    lanIp,
    laptopName,
    pairingToken,
    pairingFile,
    sseClients,
    activeUploads,
  };

  function logTransfer(status, message) {
    const line = `[${new Date().toISOString()}] [${status}] ${message}\n`;
    fs.appendFile(transferLogFile, line, (err) => {
      if (err) {
        console.error('Failed to write to transfer.log:', err.message);
      }
    });
  }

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

  // --- 4. Configure Express & Multer (Disk Storage in dataDir/data/tmp) ---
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
      cb(null, tmpDir);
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

  function authenticateDevice(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);

    if (!match) {
      logTransfer('FAILURE', 'Upload rejected: missing Authorization Bearer token');
      return res.status(401).json({ error: 'Missing Authorization Bearer token' });
    }

    const token = match[1].trim();
    const devices = readJsonFile(devicesFile, []);
    const device = devices.find((d) => d.deviceToken === token);

    if (!device) {
      logTransfer('FAILURE', 'Upload rejected: invalid deviceToken');
      return res.status(401).json({ error: 'Invalid device token' });
    }

    req.device = device;
    next();
  }

  // --- 5. API Endpoints ---

  app.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      employeeId: config.employeeId,
      laptopName,
      lanIp,
      port: resolvedPort,
      saveRoot: resolvedSaveRoot,
      time: new Date().toISOString(),
    });
  });

  // Open the laptop storage folder in File Explorer / Finder (localhost only)
  app.post('/open-folder', async (req, res) => {
    const remoteAddr = req.socket ? req.socket.remoteAddress : '';
    const isLocalhost =
      remoteAddr === '127.0.0.1' ||
      remoteAddr === '::1' ||
      remoteAddr === '::ffff:127.0.0.1';

    if (!isLocalhost) {
      return res.status(403).json({ error: 'Forbidden: localhost only' });
    }

    fs.mkdirSync(resolvedSaveRoot, { recursive: true });
    if (typeof onOpenFolder === 'function') {
      await onOpenFolder(resolvedSaveRoot);
    } else {
      const cmd =
        process.platform === 'win32'
          ? 'explorer.exe'
          : process.platform === 'darwin'
          ? 'open'
          : 'xdg-open';
      const child = spawn(cmd, [resolvedSaveRoot], { detached: true, stdio: 'ignore' });
      child.unref();
    }
    return res.json({ ok: true, path: resolvedSaveRoot });
  });

  // Localhost-only pairing info endpoint
  app.get('/pairing-info', (req, res) => {
    const remoteAddr = req.socket ? req.socket.remoteAddress : '';
    const isLocalhost =
      remoteAddr === '127.0.0.1' ||
      remoteAddr === '::1' ||
      remoteAddr === '::ffff:127.0.0.1';

    if (!isLocalhost) {
      return res.status(403).json({ error: 'Forbidden: localhost only' });
    }

    return res.json(getPairingInfo());
  });

  app.post('/pair', (req, res) => {
    const { token, deviceName, deviceId } = req.body || {};

    if (!token || !deviceName || !deviceId) {
      return res.status(400).json({ error: 'token, deviceName, and deviceId are required' });
    }

    const pairingData = readJsonFile(pairingFile, {});
    if (!pairingData.token || token !== pairingData.token) {
      return res.status(401).json({ error: 'Invalid pairing token' });
    }

    const deviceToken = crypto.randomBytes(32).toString('hex');
    const devices = readJsonFile(devicesFile, []);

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

    writeJsonFile(devicesFile, devices);
    return res.json({
      ok: true,
      deviceToken,
    });
  });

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

  app.get('/uploads/active', (req, res) => {
    res.json(Array.from(activeUploads.values()));
  });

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
        activeEntry.filename =
          (req.body && req.body.originalName) || req.file.originalname || activeEntry.filename;
        activeEntry.bytesReceived = activeEntry.totalBytes || req.file.size;
        activeEntry.percent = 99;
        activeEntry.stage = 'Verifying & saving...';
        broadcastUploadProgress();
      }

      try {
        const { sha256, deviceId, originalName, mediaType, capturedAt } = req.body || {};

        if (deviceId && deviceId !== req.device.deviceId) {
          cleanupUploadTracking(false);
          await safeDeleteFile(tempPath);
          logTransfer(
            'FAILURE',
            `device=${req.device.deviceId} providedDeviceId=${deviceId} error="deviceId mismatch"`
          );
          return res.status(403).json({ error: 'deviceId does not match paired token' });
        }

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

        const recordings = readJsonFile(recordingsFile, []);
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

        const resolvedMediaType =
          mediaType === 'video' || mediaType === 'image'
            ? mediaType
            : req.file.mimetype.startsWith('video/')
            ? 'video'
            : 'image';

        const sourceName = originalName || req.file.originalname || 'evidence';
        const { fullPath, savedFilename, isoDate } = buildDestinationPath(
          resolvedSaveRoot,
          config.employeeId,
          resolvedMediaType,
          capturedAt,
          sourceName
        );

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
        writeJsonFile(recordingsFile, recordings);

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

  app.get('/recordings', (req, res) => {
    const recordings = readJsonFile(recordingsFile, []);
    const existing = recordings.filter((r) => r.filePath && fs.existsSync(r.filePath));
    if (existing.length !== recordings.length) {
      writeJsonFile(recordingsFile, existing);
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

  app.delete('/recordings/:id', async (req, res) => {
    const remoteAddr = req.socket ? req.socket.remoteAddress : '';
    const isLocalhost =
      remoteAddr === '127.0.0.1' ||
      remoteAddr === '::1' ||
      remoteAddr === '::ffff:127.0.0.1';

    if (!isLocalhost) {
      return res.status(403).json({ error: 'Forbidden: localhost only' });
    }

    const recordings = readJsonFile(recordingsFile, []);
    const index = recordings.findIndex((r) => r.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: 'Recording not found' });
    }

    const [removed] = recordings.splice(index, 1);
    writeJsonFile(recordingsFile, recordings);
    await safeDeleteFile(removed.filePath);
    broadcastUploadProgress(true);
    return res.json({ ok: true });
  });

  app.get('/media/:id', (req, res) => {
    const recordings = readJsonFile(recordingsFile, []);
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

    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || fileSize === 0) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      return res.end();
    }

    let start;
    let end;

    if (match[1] === '' && match[2] !== '') {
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

  app.get('/download/:id', (req, res) => {
    const recordings = readJsonFile(recordingsFile, []);
    const recording = recordings.find((r) => r.id === req.params.id);

    if (!recording || !recording.filePath || !fs.existsSync(recording.filePath)) {
      return res.status(404).json({ error: 'Recording not found' });
    }

    res.download(recording.filePath, recording.filename);
  });

  app.get('/devices', (req, res) => {
    const devices = readJsonFile(devicesFile, []);
    const safeList = devices.map(({ deviceId, deviceName, pairedAt }) => ({
      deviceId,
      deviceName,
      pairedAt,
    }));
    res.json(safeList);
  });

  app.get('/downloads/desktop', (req, res) => {
    if (!fs.existsSync(desktopInstallerDir)) {
      return res.json({ files: [] });
    }
    const entries = fs.readdirSync(desktopInstallerDir, { withFileTypes: true });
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
        const fullPath = path.join(desktopInstallerDir, entry.name);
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

  app.get('/downloads/desktop/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename || '');
    const lower = safeName.toLowerCase();
    if ((!lower.endsWith('.exe') && !lower.endsWith('.dmg')) || lower.startsWith('__uninstaller')) {
      return res.status(400).json({ error: 'Invalid installer file' });
    }
    const fullPath = path.join(desktopInstallerDir, safeName);
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'Installer not found' });
    }
    res.download(fullPath, safeName);
  });

  function resolveMobileApkDir() {
    for (const dir of mobileApkSearchDirs) {
      if (dir && fs.existsSync(dir)) {
        const hasApk = fs
          .readdirSync(dir, { withFileTypes: true })
          .some((e) => e.isFile() && e.name.toLowerCase().endsWith('.apk'));
        if (hasApk) return dir;
      }
    }
    return null;
  }

  function getMobileApkFiles() {
    const dir = resolveMobileApkDir();
    if (!dir) return [];
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const apks = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.apk'))
      .map((entry) => {
        const fullPath = path.join(dir, entry.name);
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

  app.get('/downloads/mobile', (req, res) => {
    res.json({
      lanIp,
      port: resolvedPort,
      files: getMobileApkFiles(),
    });
  });

  app.get('/downloads/mobile/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename || '');
    if (!safeName.toLowerCase().endsWith('.apk')) {
      return res.status(400).json({ error: 'Invalid APK file' });
    }
    const dir = resolveMobileApkDir();
    if (!dir) {
      return res.status(404).json({ error: 'Android APK not built yet' });
    }
    let fullPath = path.join(dir, safeName);
    if (!fs.existsSync(fullPath)) {
      const fallback = getMobileApkFiles()[0];
      if (!fallback) {
        return res.status(404).json({ error: 'Android APK not built yet' });
      }
      fullPath = path.join(dir, fallback.name);
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.download(fullPath, safeName);
  });

  // --- 6. Serve Built Dashboard ---
  if (fs.existsSync(resolvedPublicDir)) {
    app.use(express.static(resolvedPublicDir));
    app.get('/', (req, res) => {
      res.sendFile(path.join(resolvedPublicDir, 'index.html'));
    });
  } else {
    app.get('/', (req, res) => {
      res
        .status(200)
        .send('<h1>AutoEvidence Sync Receiver Running</h1><p>Dashboard public directory missing.</p>');
    });
  }

  return new Promise((resolve, reject) => {
    const server = app.listen(resolvedPort, host);

    const onError = (err) => {
      server.removeListener('listening', onListening);
      currentState = null;
      reject(err);
    };

    const onListening = () => {
      server.removeListener('error', onError);
      httpServer = server;
      resolve({
        lanIp,
        port: resolvedPort,
        pairingToken,
        laptopName,
      });
    };

    server.once('error', onError);
    server.once('listening', onListening);
  });
}

/**
 * Gracefully stop the HTTP server and close any open SSE connections.
 */
function stopServer() {
  if (!httpServer) {
    currentState = null;
    return Promise.resolve();
  }

  if (currentState && currentState.sseClients) {
    for (const clientRes of currentState.sseClients) {
      try {
        clientRes.end();
      } catch {
        // Ignore already-closed clients
      }
    }
    currentState.sseClients.clear();
  }

  const serverToClose = httpServer;
  httpServer = null;
  currentState = null;

  return new Promise((resolve, reject) => {
    if (typeof serverToClose.closeAllConnections === 'function') {
      serverToClose.closeAllConnections();
    }
    serverToClose.close((err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

module.exports = {
  startServer,
  stopServer,
  getPairingInfo,
  regeneratePairingToken,
};
