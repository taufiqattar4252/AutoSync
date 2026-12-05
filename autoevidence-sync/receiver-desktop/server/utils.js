const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * Expand a leading "~" in a file path to the current user's home directory.
 */
function expandHomeDir(inputPath) {
  if (!inputPath) return os.homedir();
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return path.resolve(inputPath);
}

/**
 * Detect the laptop's primary LAN IPv4 address.
 * Prefers RFC1918 private LAN addresses on physical/Wi-Fi interfaces.
 */
function getLanIpAddress() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      // Only consider non-internal IPv4 addresses and ignore link-local (169.254.x.x)
      if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
        candidates.push({ name, address: addr.address });
      }
    }
  }

  if (candidates.length === 0) {
    return '127.0.0.1';
  }

  // Score candidates so real Wi-Fi / Ethernet adapters rank above virtual adapters
  const scoreCandidate = ({ name, address }) => {
    let score = 0;
    const lower = name.toLowerCase();
    if (lower.includes('wi-fi') || lower.includes('wifi') || lower.includes('wlan') || lower.includes('en0')) {
      score += 20;
    } else if (lower.includes('ethernet') || lower.includes('eth')) {
      score += 10;
    }
    if (
      lower.includes('vethernet') ||
      lower.includes('wsl') ||
      lower.includes('docker') ||
      lower.includes('vmware') ||
      lower.includes('virtualbox') ||
      lower.includes('vbox')
    ) {
      score -= 30;
    }
    // Prefer standard home/office private subnets (192.168.x.x, 10.x.x.x)
    if (address.startsWith('192.168.') || address.startsWith('10.')) {
      score += 10;
    }
    return score;
  };

  candidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
  return candidates[0].address;
}

/**
 * Read a JSON file safely, returning fallbackValue if the file doesn't exist.
 */
function readJsonFile(filePath, fallbackValue) {
  try {
    if (!fs.existsSync(filePath)) {
      return fallbackValue;
    }
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return fallbackValue;
    return JSON.parse(raw);
  } catch (err) {
    console.error(`Failed to read JSON file ${filePath}:`, err.message);
    return fallbackValue;
  }
}

/**
 * Write data as formatted JSON to disk, creating parent directories if needed.
 */
function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

/**
 * Compute the SHA-256 hex digest of a file using streams (never loads file into RAM).
 */
function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

/**
 * Move a file from src to dest, handling cross-drive moves (EXDEV) on Windows.
 */
async function moveFile(src, dest) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  try {
    await fs.promises.rename(src, dest);
  } catch (err) {
    if (err.code === 'EXDEV') {
      await fs.promises.copyFile(src, dest);
      await fs.promises.unlink(src);
    } else {
      throw err;
    }
  }
}

/**
 * Safely delete a file if it exists (used to clean up temp files on error/duplicate).
 */
async function safeDeleteFile(filePath) {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error(`Failed to delete temp file ${filePath}:`, err.message);
    }
  }
}

/**
 * Sanitize an original filename so it cannot escape directories or fail on Windows.
 */
function sanitizeFilename(filename) {
  const base = path.basename(filename || 'recording');
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
  return cleaned || 'recording';
}

/**
 * Build the storage directory path:
 * <saveRoot>/<employeeId>/<YYYY>/<MonthName>/<videos|images>
 */
function buildDestinationPath(saveRoot, employeeId, mediaType, capturedAtIso, originalName) {
  const parsedDate = capturedAtIso ? new Date(capturedAtIso) : new Date();
  const date = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

  const year = String(date.getFullYear());
  const monthName = MONTH_NAMES[date.getMonth()];
  const mediaFolder = mediaType === 'video' ? 'videos' : 'images';

  const timestamp = Date.now();
  const safeName = sanitizeFilename(originalName);
  const savedFilename = `${timestamp}_${safeName}`;

  const fullPath = path.join(saveRoot, employeeId, year, monthName, mediaFolder, savedFilename);
  return { fullPath, savedFilename, safeName, isoDate: date.toISOString() };
}

module.exports = {
  expandHomeDir,
  getLanIpAddress,
  readJsonFile,
  writeJsonFile,
  computeFileSha256,
  moveFile,
  safeDeleteFile,
  sanitizeFilename,
  buildDestinationPath,
};

