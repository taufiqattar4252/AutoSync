const fs = require('fs');
const path = require('path');
const { app, Tray, Menu, BrowserWindow, shell, dialog, ipcMain, nativeImage } = require('electron');
const QRCode = require('qrcode');

const {
  startServer,
  stopServer,
  getPairingInfo,
  regeneratePairingToken,
} = require('./server');

const PORT = 8787;

// Note for macOS distribution: hardenedRuntime is false for this unsigned MVP.
// Production macOS distribution requires Apple Developer ID signing & notarization via company IT.

let tray = null;
let pairingWindow = null;
let serverRunning = false;
let serverMeta = null;
let dataDir = '';
let resolvedSaveRoot = '';
let logFilePath = '';

function writeLog(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${message}\n`;
  if (!logFilePath) return;
  try {
    fs.appendFileSync(logFilePath, line, 'utf8');
  } catch {
    // Ignore logging errors
  }
}

function expandHomeWithElectron(inputPath) {
  const home = app.getPath('home');
  if (!inputPath || inputPath === '~') return home;
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(home, inputPath.slice(2));
  }
  return path.resolve(inputPath);
}

function ensureConfigAndSaveRoot() {
  fs.mkdirSync(dataDir, { recursive: true });
  const targetConfigPath = path.join(dataDir, 'config.json');
  const defaultConfigPath = path.join(__dirname, 'server', 'config.json');

  if (!fs.existsSync(targetConfigPath)) {
    fs.copyFileSync(defaultConfigPath, targetConfigPath);
    writeLog('INFO', `Copied default config.json to ${targetConfigPath}`);
  }

  let parsed = {};
  try {
    parsed = JSON.parse(fs.readFileSync(targetConfigPath, 'utf8'));
  } catch (err) {
    writeLog('WARN', `Could not parse config.json, using defaults: ${err.message}`);
  }

  resolvedSaveRoot = expandHomeWithElectron(parsed.saveRoot || '~/AutoEvidenceSync');
  fs.mkdirSync(resolvedSaveRoot, { recursive: true });
}

async function buildPairingPayload() {
  const pairingInfo = getPairingInfo();
  if (!serverRunning || !pairingInfo) {
    return { running: false, pairingInfo: null, qrDataUrl: null };
  }
  const qrDataUrl = await QRCode.toDataURL(JSON.stringify(pairingInfo), {
    width: 360,
    margin: 1,
    color: {
      dark: '#111827',
      light: '#FFFFFF',
    },
  });
  return { running: true, pairingInfo, qrDataUrl };
}

async function notifyPairingWindow() {
  if (!pairingWindow || pairingWindow.isDestroyed()) return;
  const payload = await buildPairingPayload();
  pairingWindow.webContents.send('pairing:updated', payload);
}

function createOrShowPairingWindow() {
  if (pairingWindow && !pairingWindow.isDestroyed()) {
    pairingWindow.show();
    pairingWindow.focus();
    notifyPairingWindow();
    return;
  }

  pairingWindow = new BrowserWindow({
    width: 400,
    height: 540,
    useContentSize: true,
    resizable: false,
    frame: false,
    backgroundColor: '#FFFFFF',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  pairingWindow.loadFile(path.join(__dirname, 'pairing.html'));
  pairingWindow.once('ready-to-show', () => {
    if (pairingWindow && !pairingWindow.isDestroyed()) {
      pairingWindow.show();
      notifyPairingWindow();
    }
  });
  pairingWindow.on('closed', () => {
    pairingWindow = null;
  });
}

function updateTrayMenu() {
  if (!tray) return;

  const statusLabel =
    serverRunning && serverMeta
      ? `AutoEvidence Sync — Running on ${serverMeta.lanIp}:${serverMeta.port}`
      : 'AutoEvidence Sync — Stopped';

  const loginSettings = app.getLoginItemSettings();

  const contextMenu = Menu.buildFromTemplate([
    { label: statusLabel, enabled: false },
    { type: 'separator' },
    {
      label: 'Open Dashboard',
      enabled: serverRunning,
      click: () => {
        shell.openExternal(`http://localhost:${PORT}`);
      },
    },
    {
      label: 'Show Pairing QR',
      click: () => {
        createOrShowPairingWindow();
      },
    },
    {
      label: 'Open Recordings Folder',
      click: () => {
        fs.mkdirSync(resolvedSaveRoot, { recursive: true });
        shell.openPath(resolvedSaveRoot);
      },
    },
    {
      label: serverRunning ? 'Stop Receiver' : 'Start Receiver',
      click: async () => {
        if (serverRunning) {
          await handleStopReceiver();
        } else {
          await handleStartReceiver();
        }
      },
    },
    {
      label: 'Launch at Login',
      type: 'checkbox',
      checked: Boolean(loginSettings.openAtLogin),
      click: (menuItem) => {
        app.setLoginItemSettings({
          openAtLogin: menuItem.checked,
          openAsHidden: true,
        });
        writeLog('INFO', `Launch at Login set to ${menuItem.checked}`);
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: async () => {
        await handleStopReceiver();
        app.quit();
      },
    },
  ]);

  tray.setToolTip(statusLabel);
  tray.setContextMenu(contextMenu);
}

async function handleStartReceiver() {
  if (serverRunning) return;
  try {
    ensureConfigAndSaveRoot();
    const publicDir = path.join(__dirname, 'server', 'public');
    serverMeta = await startServer({
      port: PORT,
      dataDir,
      saveRoot: resolvedSaveRoot,
      publicDir,
      onOpenFolder: (folderPath) => shell.openPath(folderPath),
    });
    serverRunning = true;
    writeLog(
      'INFO',
      `Receiver started on ${serverMeta.lanIp}:${serverMeta.port} (saveRoot=${resolvedSaveRoot})`
    );
  } catch (err) {
    serverRunning = false;
    serverMeta = null;
    writeLog('ERROR', `Failed to start receiver: ${err.message}`);

    if (err && err.code === 'EADDRINUSE') {
      dialog.showErrorBox(
        'Port 8787 Already in Use',
        'AutoEvidence Sync could not start because port 8787 is already in use by another application.\n\nClose the other receiver process and choose "Start Receiver" from the tray menu.'
      );
    } else {
      dialog.showErrorBox('Receiver Start Error', `Failed to start receiver: ${err.message}`);
    }
  } finally {
    updateTrayMenu();
    await notifyPairingWindow();
  }
}

async function handleStopReceiver() {
  if (!serverRunning) return;
  try {
    await stopServer();
    writeLog('INFO', 'Receiver stopped');
  } catch (err) {
    writeLog('ERROR', `Error stopping receiver: ${err.message}`);
  } finally {
    serverRunning = false;
    serverMeta = null;
    updateTrayMenu();
    await notifyPairingWindow();
  }
}

function createTrayIcon() {
  const iconFile =
    process.platform === 'darwin'
      ? path.join(__dirname, 'assets', 'trayTemplate.png')
      : path.join(__dirname, 'assets', 'tray-32.png');

  const image = nativeImage.createFromPath(iconFile);
  if (process.platform === 'darwin') {
    image.setTemplateImage(true);
  }
  return image;
}

// Enforce single instance
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    createOrShowPairingWindow();
  });

  // Keep running in the tray even when all windows are closed
  app.on('window-all-closed', () => {
    // Intentionally empty: tray app stays active
  });

  app.on('before-quit', async () => {
    if (serverRunning) {
      await stopServer().catch(() => {});
    }
  });

  app.whenReady().then(async () => {
    if (process.platform === 'darwin' && app.dock) {
      app.dock.hide();
    }

    dataDir = app.getPath('userData');
    logFilePath = path.join(dataDir, 'app.log');
    ensureConfigAndSaveRoot();
    writeLog('INFO', `App ready (userData=${dataDir})`);

    ipcMain.handle('pairing:get-data', () => buildPairingPayload());
    ipcMain.handle('pairing:regenerate', async () => {
      if (serverRunning) {
        regeneratePairingToken();
        writeLog('INFO', 'Pairing token regenerated');
      }
      return buildPairingPayload();
    });
    ipcMain.on('pairing:close', () => {
      if (pairingWindow && !pairingWindow.isDestroyed()) {
        pairingWindow.close();
      }
    });

    tray = new Tray(createTrayIcon());
    tray.on('double-click', () => {
      createOrShowPairingWindow();
    });

    updateTrayMenu();
    await handleStartReceiver();
  });
}
