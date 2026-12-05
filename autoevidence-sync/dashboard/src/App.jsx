import { useEffect, useState, useMemo, useCallback } from 'react';
import QRCode from 'qrcode';
import {
  Activity,
  ArrowUpDown,
  ArrowUpRight,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  FolderOpen,
  HardDrive,
  Home,
  Image as ImageIcon,
  Laptop,
  Layers,
  LayoutGrid,
  List,
  Menu,
  Monitor,
  Play,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  Smartphone,
  Trash2,
  UploadCloud,
  Video,
  X,
} from 'lucide-react';

const API_BASE = window.location.origin;

function isLocalHostname(hostname) {
  if (!hostname) return true;
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '[::1]' ||
    h.endsWith('.local')
  ) {
    return true;
  }
  if (/^192\.168\.\d+\.\d+$/.test(h) || /^10\.\d+\.\d+\.\d+$/.test(h)) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(h)) {
    return true;
  }
  return false;
}

const IS_CLOUD_PORTAL =
  !isLocalHostname(window.location.hostname) ||
  new URLSearchParams(window.location.search).get('mode') === 'portal';

const CLOUD_DESKTOP_WIN_URL =
  import.meta.env.VITE_DESKTOP_WIN_URL ||
  'https://drive.google.com/uc?export=download&id=1NtIn-TekJJfhhnteJZi4gGQ975boBuWe';

const CLOUD_MOBILE_APK_URL =
  import.meta.env.VITE_MOBILE_APK_URL ||
  'https://drive.google.com/uc?export=download&id=19NNNfrlzM-eeRj8NklVAv-iQpGYnTBnC';

function isExternalUrl(url) {
  return /^https?:\/\//i.test(url || '');
}

function resolveDownloadUrl(url) {
  if (!url) return '#';
  return isExternalUrl(url) ? url : `${API_BASE}${url}`;
}

const DEFAULT_INSTALLERS = [
  {
    name: 'AutoEvidence Sync Setup 1.0.0.exe',
    platform: 'Windows',
    size: 86417662,
    url: IS_CLOUD_PORTAL
      ? CLOUD_DESKTOP_WIN_URL
      : '/downloads/desktop/AutoEvidence%20Sync%20Setup%201.0.0.exe',
  },
];

const DEFAULT_MOBILE_APPS = [
  {
    name: 'AutoEvidence-Sync-Android.apk',
    downloadName: 'AutoEvidence-Sync-Android.apk',
    platform: 'Android',
    variant: 'release',
    size: null,
    url: IS_CLOUD_PORTAL
      ? CLOUD_MOBILE_APK_URL
      : '/downloads/mobile/AutoEvidence-Sync-Android.apk',
  },
];

const PAGE_SIZE = 8;

function formatFileSize(bytes) {
  if (bytes === 0) return '0 B';
  if (!bytes || Number.isNaN(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatDateTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isToday(isoString) {
  if (!isoString) return false;
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return false;
  const now = new Date();
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

function isWithinDays(isoString, days) {
  if (!isoString) return false;
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return false;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  return date.getTime() >= cutoff;
}

export default function App() {
  const [activeNav, setActiveNav] = useState('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [recordings, setRecordings] = useState([]);
  const [devices, setDevices] = useState([]);
  const [activeUploads, setActiveUploads] = useState([]);
  const [desktopInstallers, setDesktopInstallers] = useState(DEFAULT_INSTALLERS);
  const [mobileApps, setMobileApps] = useState(DEFAULT_MOBILE_APPS);
  const [mobileLanHost, setMobileLanHost] = useState('');
  const [mobileModalOpen, setMobileModalOpen] = useState(false);
  const [mobileQrDataUrl, setMobileQrDataUrl] = useState('');
  const [copiedApkUrl, setCopiedApkUrl] = useState(false);

  const [loading, setLoading] = useState(!IS_CLOUD_PORTAL);
  const [error, setError] = useState('');
  const [openingFolder, setOpeningFolder] = useState(false);
  const [folderMessage, setFolderMessage] = useState('');

  const [health, setHealth] = useState({
    online: false,
    laptopName: '—',
    employeeId: 'EMP001',
    lanIp: '',
    port: 8787,
    saveRoot: '',
  });

  // Filters, view mode & pagination
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState('all'); // 'all' | 'today' | '7d'
  const [deviceFilter, setDeviceFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all'); // 'all' | 'video' | 'image'
  const [sortAsc, setSortAsc] = useState(false);
  const [viewMode, setViewMode] = useState('list'); // 'list' | 'grid'
  const [currentPage, setCurrentPage] = useState(1);

  const [selectedRecording, setSelectedRecording] = useState(null);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/health`);
      if (!res.ok) throw new Error('Health check failed');
      const data = await res.json();
      setHealth({
        online: data.status === 'ok',
        laptopName: data.laptopName || '—',
        employeeId: data.employeeId || 'EMP001',
        lanIp: data.lanIp || '',
        port: data.port || 8787,
        saveRoot: data.saveRoot || '',
      });
    } catch {
      setHealth((prev) => ({ ...prev, online: false }));
    }
  }, []);

  const fetchRecordings = useCallback(async () => {
    try {
      setError('');
      const res = await fetch(`${API_BASE}/recordings`);
      if (!res.ok) throw new Error(`Failed to load recordings (${res.status})`);
      const data = await res.json();
      setRecordings(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(err.message || 'Unable to reach receiver');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchDevices = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/devices`);
      if (!res.ok) return;
      const data = await res.json();
      setDevices(Array.isArray(data) ? data : []);
    } catch {
      // Ignore if offline
    }
  }, []);

  const fetchDesktopInstallers = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/downloads/desktop`);
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.files) && data.files.length > 0) {
        setDesktopInstallers(data.files);
      }
    } catch {
      // Keep default fallback download button visible
    }
  }, []);

  const fetchMobileApps = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/downloads/mobile`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.lanIp) {
        setMobileLanHost(`${data.lanIp}:${data.port || 8787}`);
      }
      if (Array.isArray(data.files) && data.files.length > 0) {
        setMobileApps(data.files);
      }
    } catch {
      // Keep default fallback Android APK button visible
    }
  }, []);

  const handleOpenStorageFolder = useCallback(async () => {
    setOpeningFolder(true);
    setFolderMessage('');
    try {
      const res = await fetch(`${API_BASE}/open-folder`, { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Unable to open folder (${res.status})`);
      }
      const data = await res.json();
      if (data.path) {
        setFolderMessage(`Opened folder: ${data.path}`);
        setTimeout(() => setFolderMessage(''), 4000);
      }
    } catch (err) {
      setFolderMessage(
        err.message ||
          `Storage folder: ${health.saveRoot || '~/AutoEvidenceSync'}`
      );
    } finally {
      setOpeningFolder(false);
    }
  }, [health.saveRoot]);

  const handleDeleteRecording = useCallback(
    async (rec) => {
      if (!window.confirm(`Delete "${rec.filename}" from your laptop?`)) {
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/recordings/${rec.id}`, {
          method: 'DELETE',
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || `Delete failed (${res.status})`);
        }
        setRecordings((prev) => prev.filter((item) => item.id !== rec.id));
        if (selectedRecording && selectedRecording.id === rec.id) {
          setSelectedRecording(null);
        }
      } catch (err) {
        setError(err.message || 'Failed to delete recording');
      }
    },
    [selectedRecording]
  );

  const handleRefreshAll = useCallback(() => {
    if (IS_CLOUD_PORTAL) return;
    setLoading(true);
    fetchHealth();
    fetchRecordings();
    fetchDevices();
  }, [fetchHealth, fetchRecordings, fetchDevices]);

  useEffect(() => {
    if (IS_CLOUD_PORTAL) {
      setLoading(false);
      return;
    }

    fetchHealth();
    fetchRecordings();
    fetchDevices();
    fetchDesktopInstallers();
    fetchMobileApps();

    const healthInterval = setInterval(fetchHealth, 10000);
    // Poll recordings every 5s so files deleted in Explorer disappear automatically
    const recordingsInterval = setInterval(fetchRecordings, 5000);

    const handleFocus = () => {
      fetchRecordings();
      fetchHealth();
    };
    window.addEventListener('focus', handleFocus);

    const eventSource = new EventSource(`${API_BASE}/upload-progress`);
    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (Array.isArray(data.uploads)) {
          setActiveUploads(data.uploads);
        }
        if (data.completed) {
          fetchRecordings();
          fetchDevices();
        }
      } catch {
        // Ignore malformed SSE frames
      }
    };

    return () => {
      clearInterval(healthInterval);
      clearInterval(recordingsInterval);
      window.removeEventListener('focus', handleFocus);
      eventSource.close();
    };
  }, [fetchHealth, fetchRecordings, fetchDevices, fetchDesktopInstallers, fetchMobileApps]);

  useEffect(() => {
    if (!selectedRecording) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setSelectedRecording(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedRecording]);

  // Reset to page 1 when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, dateFilter, deviceFilter, typeFilter]);

  const totalCount = recordings.length;
  const todayCount = useMemo(
    () => recordings.filter((rec) => isToday(rec.capturedAt || rec.uploadedAt)).length,
    [recordings]
  );

  const storageStats = useMemo(() => {
    let totalBytes = 0;
    let videoBytes = 0;
    let imageBytes = 0;
    let videoCount = 0;
    let imageCount = 0;

    for (const rec of recordings) {
      const sz = Number(rec.size) || 0;
      totalBytes += sz;
      if (rec.mediaType === 'video') {
        videoBytes += sz;
        videoCount += 1;
      } else {
        imageBytes += sz;
        imageCount += 1;
      }
    }
    return { totalBytes, videoBytes, imageBytes, videoCount, imageCount };
  }, [recordings]);

  const uniqueDevices = useMemo(() => {
    const set = new Set();
    for (const rec of recordings) {
      if (rec.deviceName) set.add(rec.deviceName);
    }
    return Array.from(set).sort();
  }, [recordings]);

  const filteredRecordings = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const list = recordings.filter((rec) => {
      if (typeFilter !== 'all' && rec.mediaType !== typeFilter) return false;
      if (deviceFilter !== 'all' && rec.deviceName !== deviceFilter) return false;

      const ts = rec.capturedAt || rec.uploadedAt;
      if (dateFilter === 'today' && !isToday(ts)) return false;
      if (dateFilter === '7d' && !isWithinDays(ts, 7)) return false;

      if (!query) return true;
      const filenameMatch = (rec.filename || '').toLowerCase().includes(query);
      const deviceMatch = (rec.deviceName || '').toLowerCase().includes(query);
      return filenameMatch || deviceMatch;
    });

    list.sort((a, b) => {
      const ta = new Date(a.capturedAt || a.uploadedAt).getTime() || 0;
      const tb = new Date(b.capturedAt || b.uploadedAt).getTime() || 0;
      return sortAsc ? ta - tb : tb - ta;
    });

    return list;
  }, [recordings, searchQuery, typeFilter, deviceFilter, dateFilter, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(filteredRecordings.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRecordings = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredRecordings.slice(start, start + PAGE_SIZE);
  }, [filteredRecordings, safePage]);

  const primaryInstaller = desktopInstallers[0] || DEFAULT_INSTALLERS[0];
  const primaryMobileApp = mobileApps[0] || DEFAULT_MOBILE_APPS[0];

  const primaryInstallerHref = resolveDownloadUrl(primaryInstaller.url);
  const primaryInstallerExternal = isExternalUrl(primaryInstallerHref);
  const primaryMobileHref = resolveDownloadUrl(primaryMobileApp.url);

  const phoneApkUrl = useMemo(() => {
    if (IS_CLOUD_PORTAL || isExternalUrl(primaryMobileApp.url)) {
      return primaryMobileHref;
    }
    if (health.lanIp) {
      return `http://${health.lanIp}:${health.port || 8787}${primaryMobileApp.url}`;
    }
    if (mobileLanHost) {
      return `http://${mobileLanHost}${primaryMobileApp.url}`;
    }
    return `${API_BASE}${primaryMobileApp.url}`;
  }, [health.lanIp, health.port, mobileLanHost, primaryMobileApp.url, primaryMobileHref]);

  useEffect(() => {
    if (!mobileModalOpen) return;
    QRCode.toDataURL(phoneApkUrl, {
      width: 240,
      margin: 1,
      color: { dark: '#18181B', light: '#FFFFFF' },
    })
      .then(setMobileQrDataUrl)
      .catch(() => setMobileQrDataUrl(''));
  }, [mobileModalOpen, phoneApkUrl]);

  const handleCopyApkUrl = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(phoneApkUrl);
      setCopiedApkUrl(true);
      setTimeout(() => setCopiedApkUrl(false), 2000);
    } catch {
      // Ignore clipboard permission failures
    }
  }, [phoneApkUrl]);

  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: Home },
    { id: 'recordings', label: 'Recordings', icon: Play },
    { id: 'devices', label: 'Devices', icon: Laptop },
    { id: 'storage', label: 'Storage', icon: Database },
    { id: 'history', label: 'Sync History', icon: Clock },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const pageMeta = {
    dashboard: {
      title: 'Dashboard',
      subtitle: 'Capture, sync and manage your evidence recordings automatically.',
    },
    recordings: {
      title: 'Recordings',
      subtitle: 'Browse, filter, stream, and download all captured videos and screenshots.',
    },
    devices: {
      title: 'Devices',
      subtitle: 'Paired Android phones authorized to upload to this receiver.',
    },
    storage: {
      title: 'Storage',
      subtitle: 'Local laptop folder location and disk usage breakdown.',
    },
    history: {
      title: 'Sync History',
      subtitle: 'Chronological transfer log of received recordings and SHA-256 digests.',
    },
    settings: {
      title: 'Settings',
      subtitle: 'Local receiver configuration, endpoints, and desktop installer.',
    },
  }[activeNav];

  // Visual bar percentage against a 1 GB milestone (capped 4%–100% when non-empty)
  const storageBarPercent =
    storageStats.totalBytes === 0
      ? 0
      : Math.min(100, Math.max(4, Math.round((storageStats.totalBytes / (1024 * 1024 * 1024)) * 100)));

  return (
    <div className="flex min-h-screen bg-zinc-50 text-zinc-900">
      {/* Mobile Sidebar Backdrop */}
      {mobileNavOpen && (
        <div
          onClick={() => setMobileNavOpen(false)}
          className="fixed inset-0 z-30 bg-black/30 lg:hidden"
        />
      )}

      {/* Left Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col justify-between border-r border-zinc-200 bg-white transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          {/* Brand */}
          <div className="flex items-center justify-between px-5 py-5">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-900 text-white">
                <Layers className="h-4.5 w-4.5" />
              </div>
              <span className="text-base font-semibold tracking-tight text-zinc-900">
                AutoEvidence Sync
              </span>
            </div>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="rounded p-1 text-zinc-400 hover:text-zinc-700 lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Nav Links */}
          <nav className="mt-1 space-y-1 px-3">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveNav(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`flex w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-[15px] font-medium transition ${
                    isActive
                      ? 'bg-zinc-100 text-zinc-900'
                      : 'text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900'
                  }`}
                >
                  <Icon
                    className={`h-4.5 w-4.5 ${isActive ? 'text-zinc-900' : 'text-zinc-400'}`}
                  />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Storage Card */}
        <div className="p-3.5">
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/80 p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-zinc-900">Storage</span>
              <span className="text-xs font-medium text-zinc-500">
                {totalCount} file{totalCount === 1 ? '' : 's'}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-500">
              {formatFileSize(storageStats.totalBytes)} used locally
            </p>
            <div className="mt-3 flex items-center gap-2">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-zinc-200">
                <div
                  className="h-full rounded-full bg-zinc-900 transition-all"
                  style={{ width: `${storageBarPercent}%` }}
                />
              </div>
              <span className="text-xs font-medium text-zinc-500 tabular-nums">
                {storageBarPercent}%
              </span>
            </div>
            {health.saveRoot && (
              <p
                className="mt-2 truncate font-mono text-[11px] text-zinc-400"
                title={health.saveRoot}
              >
                {health.saveRoot}
              </p>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-8">
          {/* Top Header */}
          <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="mt-0.5 rounded-lg border border-zinc-200 bg-white p-2 text-zinc-600 hover:bg-zinc-50 lg:hidden"
                aria-label="Open menu"
              >
                <Menu className="h-4 w-4" />
              </button>
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-zinc-900 sm:text-[26px]">
                  {pageMeta.title}
                </h1>
                <p className="mt-1 text-[15px] text-zinc-500">{pageMeta.subtitle}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {!IS_CLOUD_PORTAL && (
                <button
                  type="button"
                  onClick={handleOpenStorageFolder}
                  disabled={openingFolder || !health.online}
                  title={
                    health.saveRoot
                      ? `Open ${health.saveRoot}`
                      : 'Open laptop storage folder'
                  }
                  className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 py-2.5 text-sm font-medium text-zinc-700 shadow-2xs transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <FolderOpen className="h-4 w-4 text-zinc-600" />
                  Open Storage
                </button>
              )}

              <a
                href={primaryInstallerHref}
                download={primaryInstallerExternal ? undefined : primaryInstaller.name}
                target={primaryInstallerExternal ? '_blank' : undefined}
                rel={primaryInstallerExternal ? 'noopener noreferrer' : undefined}
                className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white shadow-2xs transition hover:bg-zinc-800"
                title={`Download ${primaryInstaller.name}`}
              >
                <Download className="h-4 w-4" />
                Download App
                {primaryInstaller.size ? ` (${formatFileSize(primaryInstaller.size)})` : ''}
              </a>

              <button
                type="button"
                onClick={() => setMobileModalOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 py-2.5 text-sm font-medium text-zinc-700 shadow-2xs transition hover:bg-zinc-50"
                title="Show QR code to download Android app on your phone"
              >
                <QrCode className="h-4 w-4 text-zinc-700" />
                Android APK
                {primaryMobileApp.size ? ` (${formatFileSize(primaryMobileApp.size)})` : ''}
              </button>

              {!IS_CLOUD_PORTAL && (
                <>
                  <button
                    type="button"
                    onClick={handleRefreshAll}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 shadow-2xs transition hover:bg-zinc-50"
                    title="Refresh"
                  >
                    <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                  </button>

                  <div
                    className="inline-flex h-10 items-center gap-1.5 rounded-full bg-zinc-200/80 px-3.5 text-sm font-semibold text-zinc-700"
                    title={`Employee ${health.employeeId}`}
                  >
                    {health.employeeId}
                  </div>
                </>
              )}
            </div>
          </header>

          {/* Folder / Error Banners */}
          {folderMessage && (
            <div className="mt-4 rounded-lg border border-zinc-200 bg-white px-4 py-2.5 text-xs font-medium text-zinc-700 shadow-2xs">
              {folderMessage}
            </div>
          )}
          {error && (
            <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          {/* Live Incoming Uploads Banner */}
          {activeUploads.length > 0 && (
            <section className="mt-5 rounded-xl border border-zinc-300 bg-white p-4 shadow-2xs">
              <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-zinc-700">
                <UploadCloud className="h-4 w-4 animate-pulse text-zinc-900" />
                Incoming Upload{activeUploads.length > 1 ? 's' : ''} in Progress
              </div>
              <div className="space-y-2.5">
                {activeUploads.map((upload) => (
                  <div
                    key={upload.id}
                    className="rounded-lg border border-zinc-200 bg-zinc-50 p-3"
                  >
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-zinc-900">
                          {upload.filename}
                        </p>
                        <p className="text-zinc-500">
                          {upload.deviceName} · {upload.stage || 'Uploading'} ·{' '}
                          {formatFileSize(upload.bytesReceived)}
                          {upload.totalBytes > 0
                            ? ` / ${formatFileSize(upload.totalBytes)}`
                            : ''}
                        </p>
                      </div>
                      <span className="shrink-0 text-sm font-bold text-zinc-900 tabular-nums">
                        {upload.percent}%
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
                      <div
                        className="h-full rounded-full bg-zinc-900 transition-all duration-150"
                        style={{ width: `${upload.percent}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* DASHBOARD & RECORDINGS VIEW */}
          {(activeNav === 'dashboard' || activeNav === 'recordings') && IS_CLOUD_PORTAL && (
            <section className="mt-6 space-y-5">
              <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-2xs">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                      Download Portal Ready
                    </span>
                    <h2 className="mt-3 text-lg font-semibold text-zinc-900">
                      Install AutoEvidence Sync on Laptop &amp; Phone
                    </h2>
                    <p className="mt-1 max-w-2xl text-sm text-zinc-500">
                      Sync happens directly over your local Wi-Fi into your laptop&apos;s{' '}
                      <span className="font-mono text-xs text-zinc-700">AutoEvidenceSync</span>{' '}
                      folder. Install both apps below, then open your local dashboard at{' '}
                      <span className="font-mono text-xs text-zinc-700">http://localhost:8787</span>{' '}
                      to view and manage synced recordings.
                    </p>
                  </div>
                </div>

                <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/70 p-4">
                    <div>
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-900 text-white">
                        <Monitor className="h-4.5 w-4.5" />
                      </div>
                      <h3 className="mt-3 text-sm font-semibold text-zinc-900">
                        1. Desktop Receiver (Windows)
                      </h3>
                      <p className="mt-1 text-xs text-zinc-500">
                        Runs quietly in your system tray, saves incoming recordings, and serves your local dashboard.
                      </p>
                    </div>
                    <a
                      href={primaryInstallerHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-4 inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-zinc-800"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download Windows Installer
                    </a>
                  </div>

                  <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/70 p-4">
                    <div>
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-900">
                        <QrCode className="h-4.5 w-4.5" />
                      </div>
                      <h3 className="mt-3 text-sm font-semibold text-zinc-900">
                        2. Android App (Phone QR)
                      </h3>
                      <p className="mt-1 text-xs text-zinc-500">
                        Scan the QR code with your Android camera to download and install the APK directly on your phone.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMobileModalOpen(true)}
                      className="mt-4 inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-300 bg-white px-3.5 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-100"
                    >
                      <QrCode className="h-3.5 w-3.5" />
                      Show Android APK QR Code
                    </button>
                  </div>

                  <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/70 p-4">
                    <div>
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-900">
                        <Smartphone className="h-4.5 w-4.5" />
                      </div>
                      <h3 className="mt-3 text-sm font-semibold text-zinc-900">
                        3. Pair &amp; Open Local Dashboard
                      </h3>
                      <p className="mt-1 text-xs text-zinc-500">
                        Launch AutoEvidence Sync on your laptop, scan the Pair Phone QR in the mobile app, then open your local viewer.
                      </p>
                    </div>
                    <a
                      href="http://localhost:8787"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-4 inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100"
                    >
                      <ArrowUpRight className="h-3.5 w-3.5" />
                      Open Local Dashboard (localhost:8787)
                    </a>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* DASHBOARD & RECORDINGS VIEW (LOCAL RECEIVER) */}
          {(activeNav === 'dashboard' || activeNav === 'recordings') && !IS_CLOUD_PORTAL && (
            <>
              {/* 4 Stat Cards (shown on Dashboard) */}
              {activeNav === 'dashboard' && (
                <section className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <StatCard
                    icon={<Video className="h-4 w-4 text-zinc-700" />}
                    label="Total Recordings"
                    value={totalCount}
                    badge={totalCount > 0 ? 'Synced' : null}
                  />
                  <StatCard
                    icon={<Calendar className="h-4 w-4 text-zinc-700" />}
                    label="Today's Recordings"
                    value={todayCount}
                    badge={todayCount > 0 ? 'Today' : null}
                  />
                  <StatCard
                    icon={<Activity className="h-4 w-4 text-zinc-700" />}
                    label="Receiver Status"
                    value={
                      <span className="inline-flex items-center gap-2">
                        <span
                          className={`h-2.5 w-2.5 rounded-full ${
                            health.online ? 'bg-emerald-500' : 'bg-rose-500'
                          }`}
                        />
                        {health.online ? 'Online' : 'Offline'}
                      </span>
                    }
                  />
                  <StatCard
                    icon={<Laptop className="h-4 w-4 text-zinc-700" />}
                    label="Active Device"
                    value={health.laptopName}
                  />
                </section>
              )}

              {/* Search & Filter Toolbar */}
              <section className="mt-6 flex flex-wrap items-center justify-between gap-3">
                <div className="relative min-w-[240px] flex-1 sm:max-w-md">
                  <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search recordings..."
                    className="w-full rounded-lg border border-zinc-200 bg-white py-2.5 pr-3.5 pl-10 text-sm text-zinc-900 placeholder-zinc-400 shadow-2xs focus:border-zinc-400 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <select
                    value={dateFilter}
                    onChange={(e) => setDateFilter(e.target.value)}
                    className="rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-sm font-medium text-zinc-700 shadow-2xs focus:border-zinc-400 focus:outline-none"
                  >
                    <option value="all">All Dates</option>
                    <option value="today">Today</option>
                    <option value="7d">Last 7 Days</option>
                  </select>

                  <select
                    value={deviceFilter}
                    onChange={(e) => setDeviceFilter(e.target.value)}
                    className="rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-sm font-medium text-zinc-700 shadow-2xs focus:border-zinc-400 focus:outline-none"
                  >
                    <option value="all">All Devices</option>
                    {uniqueDevices.map((dev) => (
                      <option key={dev} value={dev}>
                        {dev}
                      </option>
                    ))}
                  </select>

                  <select
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className="rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-sm font-medium text-zinc-700 shadow-2xs focus:border-zinc-400 focus:outline-none"
                  >
                    <option value="all">All Types</option>
                    <option value="video">Video</option>
                    <option value="image">Image</option>
                  </select>

                  {/* List / Grid View Switcher */}
                  <div className="inline-flex rounded-lg border border-zinc-200 bg-white p-1 shadow-2xs">
                    <button
                      type="button"
                      onClick={() => setViewMode('list')}
                      className={`rounded-md p-2 transition ${
                        viewMode === 'list'
                          ? 'bg-zinc-900 text-white'
                          : 'text-zinc-500 hover:text-zinc-900'
                      }`}
                      title="List view"
                    >
                      <List className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('grid')}
                      className={`rounded-md p-2 transition ${
                        viewMode === 'grid'
                          ? 'bg-zinc-900 text-white'
                          : 'text-zinc-500 hover:text-zinc-900'
                      }`}
                      title="Grid view"
                    >
                      <LayoutGrid className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </section>

              {/* Recordings Content */}
              <section className="mt-4">
                {loading && recordings.length === 0 ? (
                  <div className="rounded-xl border border-zinc-200 bg-white py-16 text-center text-sm text-zinc-500">
                    Loading recordings...
                  </div>
                ) : filteredRecordings.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-zinc-300 bg-white py-16 text-center">
                    <Video className="mx-auto h-9 w-9 text-zinc-300" />
                    <p className="mt-3 text-sm font-medium text-zinc-700">
                      No recordings found
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      {recordings.length === 0
                        ? 'Captured videos and screenshots from your paired Android phone will appear here.'
                        : 'Try adjusting your search or filters.'}
                    </p>
                  </div>
                ) : viewMode === 'list' ? (
                  /* Table / List View matching the mockup */
                  <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xs">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b border-zinc-200 bg-zinc-50/70 text-xs font-medium text-zinc-500">
                            <th className="px-5 py-3.5">Recording</th>
                            <th className="px-4 py-3.5">Device</th>
                            <th className="px-4 py-3.5">
                              <button
                                type="button"
                                onClick={() => setSortAsc((prev) => !prev)}
                                className="inline-flex items-center gap-1 font-medium text-zinc-600 hover:text-zinc-900"
                              >
                                Captured At
                                <ArrowUpDown className="h-3.5 w-3.5" />
                              </button>
                            </th>
                            <th className="px-4 py-3.5">Size</th>
                            <th className="px-4 py-3.5">Type</th>
                            <th className="px-5 py-3.5 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-100">
                          {paginatedRecordings.map((rec) => {
                            const isVideo = rec.mediaType === 'video';
                            const mediaUrl = `${API_BASE}/media/${rec.id}`;
                            const downloadUrl = `${API_BASE}/download/${rec.id}`;

                            return (
                              <tr
                                key={rec.id}
                                className="transition hover:bg-zinc-50/80"
                              >
                                <td className="px-5 py-4">
                                  <div className="flex items-center gap-4">
                                    <button
                                      type="button"
                                      onClick={() => setSelectedRecording(rec)}
                                      className="group relative h-14 w-24 shrink-0 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-900"
                                    >
                                      {isVideo ? (
                                        <video
                                          src={`${mediaUrl}#t=0.5`}
                                          preload="metadata"
                                          muted
                                          playsInline
                                          className="h-full w-full object-cover opacity-90"
                                        />
                                      ) : (
                                        <img
                                          src={mediaUrl}
                                          alt={rec.filename}
                                          className="h-full w-full object-cover"
                                        />
                                      )}
                                      <span className="absolute right-1.5 bottom-1.5 flex h-5 w-5 items-center justify-center rounded bg-black/70 text-white">
                                        {isVideo ? (
                                          <Play className="h-3 w-3 fill-current" />
                                        ) : (
                                          <ImageIcon className="h-3 w-3" />
                                        )}
                                      </span>
                                    </button>
                                    <div className="min-w-0 max-w-[300px]">
                                      <p
                                        className="truncate text-sm font-semibold text-zinc-900"
                                        title={rec.filename}
                                      >
                                        {rec.filename}
                                      </p>
                                      <p
                                        className="mt-0.5 truncate text-xs text-zinc-500"
                                        title={rec.filePath || ''}
                                      >
                                        {isVideo ? 'Screen Recording' : 'Screenshot'} ·{' '}
                                        {rec.deviceName || 'Android'}
                                      </p>
                                    </div>
                                  </div>
                                </td>
                                <td className="px-4 py-4 whitespace-nowrap text-sm text-zinc-600">
                                  <span className="inline-flex items-center gap-1.5">
                                    <Smartphone className="h-4 w-4 text-zinc-400" />
                                    {rec.deviceName || 'Unknown'}
                                  </span>
                                </td>
                                <td className="px-4 py-4 whitespace-nowrap text-sm text-zinc-600">
                                  {formatDateTime(rec.capturedAt)}
                                </td>
                                <td className="px-4 py-4 whitespace-nowrap text-sm font-medium text-zinc-700 tabular-nums">
                                  {formatFileSize(rec.size)}
                                </td>
                                <td className="px-4 py-4 whitespace-nowrap">
                                  <span className="inline-flex items-center rounded-md border border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-700">
                                    {isVideo ? 'Video' : 'Image'}
                                  </span>
                                </td>
                                <td className="px-5 py-4 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setSelectedRecording(rec)}
                                      className="rounded-md p-2 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                                      title={isVideo ? 'Play' : 'View'}
                                    >
                                      <Play className="h-4.5 w-4.5" />
                                    </button>
                                    <a
                                      href={downloadUrl}
                                      download={rec.filename}
                                      className="rounded-md p-2 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                                      title="Download"
                                    >
                                      <Download className="h-4.5 w-4.5" />
                                    </a>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteRecording(rec)}
                                      className="rounded-md p-2 text-zinc-400 hover:bg-rose-50 hover:text-rose-600"
                                      title="Delete"
                                    >
                                      <Trash2 className="h-4.5 w-4.5" />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  /* Grid View */
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {paginatedRecordings.map((rec) => {
                      const isVideo = rec.mediaType === 'video';
                      const mediaUrl = `${API_BASE}/media/${rec.id}`;
                      const downloadUrl = `${API_BASE}/download/${rec.id}`;

                      return (
                        <article
                          key={rec.id}
                          className="flex flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xs transition hover:shadow-sm"
                        >
                          <div
                            onClick={() => setSelectedRecording(rec)}
                            className="group relative aspect-video cursor-pointer overflow-hidden bg-zinc-900"
                          >
                            {isVideo ? (
                              <video
                                src={`${mediaUrl}#t=0.5`}
                                preload="metadata"
                                muted
                                playsInline
                                className="h-full w-full object-cover opacity-90 transition group-hover:scale-105"
                              />
                            ) : (
                              <img
                                src={mediaUrl}
                                alt={rec.filename}
                                loading="lazy"
                                className="h-full w-full object-cover transition group-hover:scale-105"
                              />
                            )}
                            <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 rounded-md bg-zinc-900/85 px-2 py-0.5 text-[11px] font-medium text-white">
                              {isVideo ? 'Video' : 'Image'}
                            </span>
                          </div>
                          <div className="flex flex-1 flex-col justify-between p-4">
                            <div>
                              <h2
                                className="truncate text-xs font-semibold text-zinc-900"
                                title={rec.filename}
                              >
                                {rec.filename}
                              </h2>
                              <p className="mt-1 text-[11px] text-zinc-500">
                                {rec.deviceName} · {formatFileSize(rec.size)} ·{' '}
                                {formatDateTime(rec.capturedAt)}
                              </p>
                            </div>
                            <div className="mt-3 flex items-center gap-2 border-t border-zinc-100 pt-3">
                              <button
                                type="button"
                                onClick={() => setSelectedRecording(rec)}
                                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
                              >
                                <Play className="h-3.5 w-3.5" />
                                {isVideo ? 'Play' : 'View'}
                              </button>
                              <a
                                href={downloadUrl}
                                download={rec.filename}
                                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                              >
                                <Download className="h-3.5 w-3.5" />
                                Download
                              </a>
                              <button
                                type="button"
                                onClick={() => handleDeleteRecording(rec)}
                                className="inline-flex items-center justify-center rounded-lg border border-zinc-200 p-1.5 text-zinc-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                                title="Delete"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}

                {/* Pagination Bar */}
                {filteredRecordings.length > 0 && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-zinc-500">
                    <p>
                      Showing {(safePage - 1) * PAGE_SIZE + 1}–
                      {Math.min(safePage * PAGE_SIZE, filteredRecordings.length)} of{' '}
                      {filteredRecordings.length} recordings
                    </p>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200/60 disabled:opacity-40"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((page) => (
                        <button
                          key={page}
                          type="button"
                          onClick={() => setCurrentPage(page)}
                          className={`h-8 min-w-8 rounded-md px-2.5 text-sm font-medium transition ${
                            page === safePage
                              ? 'bg-zinc-900 text-white'
                              : 'text-zinc-600 hover:bg-zinc-200/60'
                          }`}
                        >
                          {page}
                        </button>
                      ))}
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                        className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200/60 disabled:opacity-40"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </>
          )}

          {/* DEVICES VIEW */}
          {activeNav === 'devices' && (
            <section className="mt-6 rounded-xl border border-zinc-200 bg-white shadow-2xs">
              <div className="border-b border-zinc-200 px-5 py-4">
                <h2 className="text-sm font-semibold text-zinc-900">
                  Paired Android Devices ({devices.length})
                </h2>
              </div>
              {devices.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  No paired devices yet. Scan the receiver QR code in the mobile app.
                </div>
              ) : (
                <div className="divide-y divide-zinc-100">
                  {devices.map((dev) => (
                    <div
                      key={dev.deviceId}
                      className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 text-xs"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700">
                          <Smartphone className="h-4 w-4" />
                        </div>
                        <div>
                          <p className="font-semibold text-zinc-900">{dev.deviceName}</p>
                          <p className="font-mono text-[11px] text-zinc-500">
                            ID: {dev.deviceId}
                          </p>
                        </div>
                      </div>
                      <span className="text-zinc-500">
                        Paired: {formatDateTime(dev.pairedAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* STORAGE VIEW */}
          {activeNav === 'storage' && (
            <section className="mt-6 space-y-4">
              <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700">
                      <HardDrive className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-xs font-medium text-zinc-500">
                        Laptop Storage Root
                      </p>
                      <p className="mt-0.5 font-mono text-sm font-semibold text-zinc-900">
                        {health.saveRoot || '~/AutoEvidenceSync'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleOpenStorageFolder}
                    disabled={!health.online}
                    className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Open Storage Folder
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <StatCard
                  icon={<Database className="h-4 w-4 text-zinc-700" />}
                  label="Total Disk Used"
                  value={formatFileSize(storageStats.totalBytes)}
                />
                <StatCard
                  icon={<Video className="h-4 w-4 text-zinc-700" />}
                  label={`Videos (${storageStats.videoCount})`}
                  value={formatFileSize(storageStats.videoBytes)}
                />
                <StatCard
                  icon={<ImageIcon className="h-4 w-4 text-zinc-700" />}
                  label={`Images (${storageStats.imageCount})`}
                  value={formatFileSize(storageStats.imageBytes)}
                />
              </div>
            </section>
          )}

          {/* SYNC HISTORY VIEW */}
          {activeNav === 'history' && (
            <section className="mt-6 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xs">
              <div className="border-b border-zinc-200 px-5 py-4">
                <h2 className="text-sm font-semibold text-zinc-900">
                  Recent Transfers ({recordings.length})
                </h2>
              </div>
              {recordings.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  No transfers logged yet.
                </div>
              ) : (
                <div className="divide-y divide-zinc-100">
                  {recordings.map((rec) => (
                    <div
                      key={rec.id}
                      className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-zinc-900">
                          {rec.filename}
                        </p>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-400">
                          SHA-256: {rec.sha256}
                        </p>
                      </div>
                      <div className="text-right text-zinc-500">
                        <p className="font-medium text-zinc-700">
                          {rec.deviceName} · {formatFileSize(rec.size)}
                        </p>
                        <p className="text-[11px]">
                          Uploaded: {formatDateTime(rec.uploadedAt)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* SETTINGS VIEW */}
          {activeNav === 'settings' && (
            <section className="mt-6 space-y-4">
              <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs">
                <h2 className="text-sm font-semibold text-zinc-900">
                  Receiver Details
                </h2>
                <dl className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                  <div className="rounded-lg border border-zinc-100 bg-zinc-50 p-3">
                    <dt className="text-zinc-500">Employee ID</dt>
                    <dd className="mt-1 font-semibold text-zinc-900">
                      {health.employeeId}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-zinc-100 bg-zinc-50 p-3">
                    <dt className="text-zinc-500">Laptop Hostname</dt>
                    <dd className="mt-1 font-semibold text-zinc-900">
                      {health.laptopName}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-zinc-100 bg-zinc-50 p-3 sm:col-span-2">
                    <dt className="text-zinc-500">Storage Root</dt>
                    <dd className="mt-1 font-mono font-semibold text-zinc-900">
                      {health.saveRoot || '~/AutoEvidenceSync'}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs">
                <h2 className="text-sm font-semibold text-zinc-900">
                  Desktop Receiver Installer
                </h2>
                <p className="mt-1 text-xs text-zinc-500">
                  Install the background tray app on Windows or macOS laptops without using a terminal.
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {desktopInstallers.map((installer) => {
                    const href = resolveDownloadUrl(installer.url);
                    const external = isExternalUrl(href);
                    return (
                      <a
                        key={installer.name}
                        href={href}
                        download={external ? undefined : installer.name}
                        target={external ? '_blank' : undefined}
                        rel={external ? 'noopener noreferrer' : undefined}
                        className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-zinc-800"
                      >
                        <Monitor className="h-3.5 w-3.5" />
                        Download {installer.platform} App
                        {installer.size ? ` (${formatFileSize(installer.size)})` : ''}
                      </a>
                    );
                  })}
                  {mobileApps.map((apk) => (
                    <button
                      key={apk.name}
                      type="button"
                      onClick={() => setMobileModalOpen(true)}
                      className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                    >
                      <QrCode className="h-3.5 w-3.5" />
                      Get Android APK (QR)
                      {apk.size ? ` (${formatFileSize(apk.size)})` : ''}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}
        </main>
      </div>

      {/* Android APK Phone QR Modal */}
      {mobileModalOpen && (
        <div
          onClick={() => setMobileModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
              <div className="flex items-center gap-2.5">
                <Smartphone className="h-4.5 w-4.5 text-zinc-900" />
                <h3 className="text-base font-semibold text-zinc-900">
                  Install Android App
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setMobileModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex flex-col items-center p-6 text-center">
              <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-zinc-200 bg-white p-3">
                {mobileQrDataUrl ? (
                  <img
                    src={mobileQrDataUrl}
                    alt="QR code to download Android APK"
                    className="h-full w-full"
                  />
                ) : (
                  <span className="text-xs text-zinc-400">Generating QR...</span>
                )}
              </div>

              <p className="mt-4 text-sm font-medium text-zinc-900">
                Scan with your Android phone camera
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {IS_CLOUD_PORTAL || isExternalUrl(phoneApkUrl)
                  ? 'Opens the Google Drive download link directly in your phone browser.'
                  : 'Make sure your phone is on the same Wi-Fi network as this laptop.'}
              </p>

              {IS_CLOUD_PORTAL || isExternalUrl(phoneApkUrl) ? (
                <div className="mt-3 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
                  If Google Drive shows a virus-scan notice, tap{' '}
                  <span className="font-semibold text-zinc-800">Download anyway</span>, then allow{' '}
                  <span className="font-semibold text-zinc-800">Install unknown apps</span> on Android.
                </div>
              ) : (
                !health.online && (
                  <div className="mt-3 w-full rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    Receiver on port 8787 appears offline. Start the receiver so your phone can download over Wi-Fi.
                  </div>
                )
              )}

              <div className="mt-4 flex w-full items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-700">
                  {phoneApkUrl}
                </span>
                <button
                  type="button"
                  onClick={handleCopyApkUrl}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100"
                >
                  {copiedApkUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy
                    </>
                  )}
                </button>
              </div>

              <a
                href={primaryMobileHref}
                download={
                  isExternalUrl(primaryMobileHref)
                    ? undefined
                    : primaryMobileApp.downloadName || primaryMobileApp.name
                }
                target={isExternalUrl(primaryMobileHref) ? '_blank' : undefined}
                rel={isExternalUrl(primaryMobileHref) ? 'noopener noreferrer' : undefined}
                className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 underline hover:text-zinc-900"
              >
                <Download className="h-3.5 w-3.5" />
                {isExternalUrl(primaryMobileHref)
                  ? 'Open APK Google Drive link directly'
                  : `Download ${primaryMobileApp.downloadName || primaryMobileApp.name} on this laptop`}
                {primaryMobileApp.size ? ` (${formatFileSize(primaryMobileApp.size)})` : ''}
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Media Preview Modal */}
      {selectedRecording && (
        <div
          onClick={() => setSelectedRecording(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-4 py-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-zinc-900">
                  {selectedRecording.filename}
                </h3>
                <p className="text-xs text-zinc-500">
                  {selectedRecording.deviceName} · {formatFileSize(selectedRecording.size)} ·{' '}
                  {formatDateTime(selectedRecording.capturedAt)}
                </p>
                {selectedRecording.filePath && (
                  <p
                    className="mt-0.5 truncate font-mono text-[11px] text-zinc-400"
                    title={selectedRecording.filePath}
                  >
                    Saved at: {selectedRecording.filePath}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={`${API_BASE}/download/${selectedRecording.id}`}
                  download={selectedRecording.filename}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </a>
                <button
                  type="button"
                  onClick={() => handleDeleteRecording(selectedRecording)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-rose-600 hover:border-rose-200 hover:bg-rose-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedRecording(null)}
                  className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
                  aria-label="Close preview"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="flex flex-1 items-center justify-center overflow-auto bg-zinc-950 p-4">
              {selectedRecording.mediaType === 'video' ? (
                <video
                  src={`${API_BASE}/media/${selectedRecording.id}`}
                  controls
                  autoPlay
                  className="max-h-[72vh] w-full rounded"
                />
              ) : (
                <img
                  src={`${API_BASE}/media/${selectedRecording.id}`}
                  alt={selectedRecording.filename}
                  className="max-h-[72vh] max-w-full rounded object-contain"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ icon, label, value, badge }) {
  return (
    <div className="flex items-center gap-4 rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50">
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-zinc-500">{label}</p>
        <div className="mt-1 flex items-center justify-between gap-2">
          <div className="truncate text-xl font-bold tracking-tight text-zinc-900">
            {value}
          </div>
          {badge && (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
              <ArrowUpRight className="h-3.5 w-3.5" />
              {badge}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
