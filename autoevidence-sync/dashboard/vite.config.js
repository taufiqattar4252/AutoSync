import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function getLanIpAddress() {
  const interfaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    const lower = name.toLowerCase();
    if (lower.includes('vethernet') || lower.includes('wsl') || lower.includes('docker')) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
        return addr.address;
      }
    }
  }
  return '127.0.0.1';
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const installerDir = path.resolve(__dirname, '..', 'receiver-desktop', 'dist-installer');
const mobileApkDir = path.resolve(
  __dirname,
  '..',
  'mobile',
  'build',
  'app',
  'outputs',
  'flutter-apk'
);

function getMobileApkFiles() {
  if (!fs.existsSync(mobileApkDir)) return [];
  const apks = fs
    .readdirSync(mobileApkDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.apk'))
    .map((entry) => {
      const stat = fs.statSync(path.join(mobileApkDir, entry.name));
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

function getInstallerFiles() {
  if (!fs.existsSync(installerDir)) return [];
  return fs
    .readdirSync(installerDir, { withFileTypes: true })
    .filter((entry) => {
      if (!entry.isFile()) return false;
      const lower = entry.name.toLowerCase();
      return (
        (lower.endsWith('.exe') || lower.endsWith('.dmg')) &&
        !lower.startsWith('__uninstaller')
      );
    })
    .map((entry) => {
      const stat = fs.statSync(path.join(installerDir, entry.name));
      return {
        name: entry.name,
        platform: entry.name.toLowerCase().endsWith('.dmg') ? 'macOS' : 'Windows',
        size: stat.size,
        url: `/downloads/desktop/${encodeURIComponent(entry.name)}`,
      };
    });
}

// Serve desktop installers directly in Vite dev mode even when the receiver on 8787 is off
function desktopInstallerDevPlugin() {
  return {
    name: 'desktop-installer-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/open-folder', (req, res, next) => {
        if (req.method !== 'POST') return next();
        const saveRoot = path.join(os.homedir(), 'AutoEvidenceSync');
        fs.mkdirSync(saveRoot, { recursive: true });
        const cmd =
          process.platform === 'win32'
            ? 'explorer.exe'
            : process.platform === 'darwin'
            ? 'open'
            : 'xdg-open';
        const child = spawn(cmd, [saveRoot], { detached: true, stdio: 'ignore' });
        child.unref();
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, path: saveRoot }));
      });

      server.middlewares.use('/downloads/mobile', (req, res, next) => {
        const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
        if (reqPath === '/' || reqPath === '') {
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              lanIp: getLanIpAddress(),
              port: 8787,
              files: getMobileApkFiles(),
            })
          );
          return;
        }
        const safeName = path.basename(reqPath);
        let fullPath = path.join(mobileApkDir, safeName);
        if (!fs.existsSync(fullPath)) {
          const fallback = getMobileApkFiles()[0];
          if (!fallback) {
            res.statusCode = 404;
            res.end('Android APK not built yet');
            return;
          }
          fullPath = path.join(mobileApkDir, fallback.name);
        }
        const stat = fs.statSync(fullPath);
        res.setHeader('Content-Type', 'application/vnd.android.package-archive');
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        fs.createReadStream(fullPath).pipe(res);
      });

      server.middlewares.use('/downloads/desktop', (req, res, next) => {
        const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
        if (reqPath === '/' || reqPath === '') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ files: getInstallerFiles() }));
          return;
        }
        const safeName = path.basename(reqPath);
        const fullPath = path.join(installerDir, safeName);
        if (!fs.existsSync(fullPath)) {
          res.statusCode = 404;
          res.end('Installer not found');
          return;
        }
        const stat = fs.statSync(fullPath);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        fs.createReadStream(fullPath).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), desktopInstallerDevPlugin()],
  build: {
    // Output directly to dashboard/dist so the receiver can serve it
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    // Helpful when running "npm run dev" separately from the receiver
    proxy: {
      '/health': 'http://localhost:8787',
      '/recordings': 'http://localhost:8787',
      '/media': 'http://localhost:8787',
      '/download': 'http://localhost:8787',
      '/devices': 'http://localhost:8787',
      '/upload-progress': 'http://localhost:8787',
      '/uploads': 'http://localhost:8787',
    },
  },
});
