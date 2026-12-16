import {
  Check,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Laptop,
  MonitorDown,
  RefreshCw,
  Server,
  Share,
  Smartphone,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, resetTransportSession } from '../api/client';
import { usePWAInstall } from '../hooks/usePWAInstall';
import {
  DEFAULT_CLOUD_SERVER_URL,
  GITHUB_RELEASES_URL,
  getConfiguredServerBaseUrl,
  getDesktopBridge,
  isAndroidLocalApp,
  isCapacitorNativeApp,
  isElectronDesktopApp,
  normalizeServerUrl,
  setConfiguredServerBaseUrl,
  testServerEndpointHealth,
} from '../utils/serverEndpoint';

interface PWAInstallButtonProps {
  variant?: 'header' | 'login' | 'menu';
}

type PackModalTab = 'packs' | 'server';

export function PWAInstallButton({ variant = 'header' }: PWAInstallButtonProps) {
  const {
    canNativeInstall,
    isInstalled,
    isIOS,
    showFloatingBanner,
    dismissFloatingBanner,
    promptInstall,
  } = usePWAInstall();

  const isDesktop = isElectronDesktopApp();
  const isAndroidLocal = isAndroidLocalApp();
  const isNativeMobile = isCapacitorNativeApp();
  const desktopBridge = getDesktopBridge();

  const [showGuideModal, setShowGuideModal] = useState(false);
  const [activeTab, setActiveTab] = useState<PackModalTab>(isNativeMobile ? 'server' : 'packs');
  const [installing, setInstalling] = useState(false);

  // Desktop / LAN runtime info
  const [lanUrls, setLanUrls] = useState<string[]>(desktopBridge?.lanUrls || []);
  const [autoStartEnabled, setAutoStartEnabled] = useState(false);
  const [copiedText, setCopiedText] = useState<string | null>(null);

  // Mobile / Browser Server Switcher state
  const [serverInput, setServerInput] = useState<string>(() => getConfiguredServerBaseUrl());
  const [testingServer, setTestingServer] = useState(false);
  const [serverFeedback, setServerFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!showGuideModal) return;
    setServerInput(getConfiguredServerBaseUrl());
    setServerFeedback(null);
    if (desktopBridge?.getAutoStart) {
      void desktopBridge.getAutoStart().then(setAutoStartEnabled).catch(() => {});
    }
    if (variant === 'header') {
      void api
        .getAppRuntime()
        .then((info) => {
          if (info.lanUrls && info.lanUrls.length > 0) {
            setLanUrls(info.lanUrls);
          }
        })
        .catch(() => {});
    }
  }, [desktopBridge, showGuideModal, variant]);

  function handleCopy(value: string) {
    if (!value) return;
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedText(value);
    window.setTimeout(() => setCopiedText((cur) => (cur === value ? null : cur)), 2000);
  }

  async function handleQuickPwaInstall() {
    if (canNativeInstall) {
      setInstalling(true);
      try {
        const outcome = await promptInstall();
        if (outcome === 'unavailable') {
          setShowGuideModal(true);
        }
      } finally {
        setInstalling(false);
      }
      return;
    }
    setActiveTab('packs');
    setShowGuideModal(true);
  }

  async function handleToggleAutoStart(next: boolean) {
    if (!desktopBridge?.setAutoStart) return;
    const saved = await desktopBridge.setAutoStart(next).catch(() => next);
    setAutoStartEnabled(Boolean(saved));
  }

  async function handleTestServer(rawUrl = serverInput) {
    setTestingServer(true);
    setServerFeedback(null);
    try {
      const res = await testServerEndpointHealth(rawUrl);
      if (res.ok) {
        setServerFeedback({
          type: 'ok',
          text: `সার্ভার কানেক্টেড (${res.url}) · Ping ${res.latencyMs}ms`,
        });
      } else {
        setServerFeedback({
          type: 'err',
          text: res.error || 'সার্ভারে কানেক্ট করা যায়নি।',
        });
      }
    } finally {
      setTestingServer(false);
    }
  }

  function handleApplyServer(rawUrl: string) {
    const trimmed = rawUrl.trim();
    if (trimmed) {
      const normalized = normalizeServerUrl(trimmed);
      if (!normalized) {
        setServerFeedback({
          type: 'err',
          text: 'সঠিক সার্ভার URL দিন (যেমন: http://192.168.1.50:3000 বা https://speed-net-rupsha-billing.vercel.app)',
        });
        return;
      }
      setConfiguredServerBaseUrl(normalized);
      setServerInput(normalized);
    } else {
      setConfiguredServerBaseUrl('');
      setServerInput('');
    }
    resetTransportSession();
    setServerFeedback({
      type: 'ok',
      text: 'সার্ভার সেভ হয়েছে! অ্যাপ রিলোড হচ্ছে...',
    });
    window.setTimeout(() => window.location.reload(), 450);
  }

  const activeServerDisplay =
    isDesktop
      ? `Local Desktop Engine (Port ${desktopBridge?.serverPort || 3000}) + Online DB`
      : getConfiguredServerBaseUrl() || (typeof window !== 'undefined' ? window.location.origin : '');

  const buttonLabel = isDesktop
    ? 'Desktop Pack'
    : isNativeMobile
      ? 'Connection'
      : isInstalled
        ? 'App Pack'
        : installing
          ? 'Installing...'
          : 'Install App';

  // Keep Android APK in pure Mobile Mode: hide top-bar Server/Install button completely.
  if (isNativeMobile && variant !== 'menu') {
    return null;
  }
  if (!isNativeMobile && variant === 'menu') {
    return null;
  }

  // Inside the Embedded Node.js Android Local APK, show a clean read-only Mobile Local badge (no Server Switcher needed!)
  if (isAndroidLocal && variant === 'menu') {
    return (
      <div className="mb-2 w-full inline-flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
        <span className="inline-flex items-center gap-1.5">
          <Smartphone className="h-3.5 w-3.5" />
          Mobile Local Engine
        </span>
        <span className="text-[10px] font-mono">0s Live</span>
      </div>
    );
  }

  return (
    <>
      {variant === 'menu' ? (
        <button
          type="button"
          onClick={() => {
            setActiveTab('server');
            setShowGuideModal(true);
          }}
          className="mb-2 w-full inline-flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white/60 dark:bg-slate-800/60 px-3 py-2 text-[11.5px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 transition-colors"
        >
          <span className="inline-flex items-center gap-2">
            <Wifi className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            Online / Office WiFi Sync
          </span>
          <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400">Mobile</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            setActiveTab('packs');
            setShowGuideModal(true);
          }}
          disabled={installing}
          aria-label="PC & Mobile Local App Pack and Server Settings"
          title="Install Windows .exe / Android .apk or manage Desktop App Pack"
          className={
            variant === 'login'
              ? 'glass-panel inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-white dark:hover:bg-slate-800/90 active:scale-95 transition-all whitespace-nowrap'
              : 'inline-flex h-9 items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-50/85 dark:bg-emerald-950/50 px-2.5 sm:px-3 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 active:scale-95 transition-all whitespace-nowrap shrink-0'
          }
        >
          {isDesktop ? (
            <Laptop className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <Download className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className={variant === 'login' ? 'inline' : 'hidden sm:inline'}>{buttonLabel}</span>
        </button>
      )}

      {!isInstalled &&
        !isDesktop &&
        !isNativeMobile &&
        showFloatingBanner &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="region"
            aria-label="App install shortcut prompt"
            className="fixed bottom-24 lg:bottom-5 right-4 z-[90] max-w-xs rounded-2xl bg-white dark:bg-slate-900 p-3.5 shadow-2xl border border-emerald-500/35 flex items-start gap-3 no-print"
          >
            <img
              src="/icon.svg"
              alt="SpeedNet Rupsha WiFi icon"
              className="h-10 w-10 rounded-xl shrink-0 shadow-sm"
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-extrabold text-slate-900 dark:text-white leading-tight">
                Install SpeedNet App Pack
              </p>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
                Windows .exe, Android .apk অথবা ১-ট্যাপ হোম স্ক্রিন অ্যাপ ইনস্টল করুন।
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleQuickPwaInstall()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-emerald-600 to-teal-600 px-3 py-1.5 text-[11px] font-bold text-white shadow-sm hover:from-emerald-700 hover:to-teal-700"
                >
                  <Download className="h-3 w-3" />
                  Install Now
                </button>
                <button
                  type="button"
                  onClick={dismissFloatingBanner}
                  className="rounded-lg px-2 py-1.5 text-[11px] font-semibold text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  Later
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={dismissFloatingBanner}
              aria-label="Close install prompt"
              className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>,
          document.body
        )}

      {showGuideModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/65 backdrop-blur-sm p-3 sm:p-4 no-print"
            onClick={() => setShowGuideModal(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="pwa-install-guide-title"
              className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-700"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <img
                    src="/icon.svg"
                    alt="SpeedNet Rupsha icon"
                    className="h-11 w-11 rounded-2xl shadow-md shrink-0"
                  />
                  <div>
                    <h2
                      id="pwa-install-guide-title"
                      className="text-base font-extrabold text-slate-900 dark:text-white"
                    >
                      SpeedNet Local App Pack (PC + Mobile)
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      সফটওয়্যার লোকাল ইনস্টল · ডাটাবেজ ১০০% অনলাইন (Google Sheets + Neon)
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuideModal(false)}
                  aria-label="Close install dialog"
                  className="flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Tabs */}
              <div className="mt-4 grid grid-cols-2 gap-1.5 rounded-2xl bg-slate-100 dark:bg-slate-800/80 p-1">
                <button
                  type="button"
                  onClick={() => setActiveTab('packs')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition-all ${
                    activeTab === 'packs'
                      ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <MonitorDown className="h-3.5 w-3.5" />
                  PC &amp; Mobile Install
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('server')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition-all ${
                    activeTab === 'server'
                      ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Server className="h-3.5 w-3.5" />
                  Server &amp; LAN Sync
                </button>
              </div>

              {activeTab === 'packs' ? (
                <div className="mt-4 space-y-3 text-xs text-slate-700 dark:text-slate-300">
                  {/* Running inside Windows Desktop App status panel */}
                  {isDesktop && (
                    <div className="rounded-2xl border border-emerald-500/35 bg-emerald-50/80 dark:bg-emerald-950/35 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-extrabold text-emerald-800 dark:text-emerald-300">
                          <Laptop className="h-4 w-4" />
                          Windows Desktop App Active (v{desktopBridge?.version || '1.0.0'})
                        </span>
                        <span className="rounded-full bg-emerald-600 text-white px-2 py-0.5 text-[10px] font-bold">
                          0s Local Server
                        </span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-emerald-900/80 dark:text-emerald-200/85">
                        লোকাল ব্যাকগ্রাউন্ড সার্ভার পোর্ট{' '}
                        <strong className="font-mono">{desktopBridge?.serverPort || 3000}</strong>-এ
                        চলছে। সফটওয়্যার Uninstall করলে লোকাল MikroTik সিক্রেট স্বয়ংক্রিয়ভাবে মুছে যাবে।
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <label className="inline-flex items-center gap-2 text-[11px] font-bold cursor-pointer">
                          <input
                            type="checkbox"
                            checked={autoStartEnabled}
                            onChange={(e) => void handleToggleAutoStart(e.target.checked)}
                            className="h-3.5 w-3.5 rounded accent-emerald-600"
                          />
                          Windows চালু হলে অটো-স্টার্ট হবে
                        </label>
                        {desktopBridge?.openEnvFolder && (
                          <button
                            type="button"
                            onClick={() => void desktopBridge.openEnvFolder?.()}
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                            Online DB Config
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Windows Desktop Software (.exe) */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/40 p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-extrabold text-slate-900 dark:text-white">
                        <Laptop className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                        <span>Windows PC Software (.exe Installer)</span>
                      </div>
                      <span className="rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-300 px-2 py-0.5 text-[10px] font-bold">
                        Recommended
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      নিজের উইন্ডো + System Tray-তে ২৪/৭ লাইভ MikroTik 0s মনিটরিং, UDP Syslog এবং অনলাইন
                      Google Sheets + Neon PostgreSQL সিঙ্ক। কোনো ব্রাউজার বা টার্মিনাল লাগবে না।
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <a
                        href={GITHUB_RELEASES_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white px-3 py-1.5 text-[11px] font-bold shadow-xs transition-colors"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download Windows .exe
                        <ExternalLink className="h-3 w-3 opacity-80" />
                      </a>
                      <span className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono">
                        SpeedNet-Rupsha-Windows-Setup.exe
                      </span>
                    </div>
                  </div>

                  {/* Android Mobile App (.apk) */}
                  <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-extrabold text-emerald-800 dark:text-emerald-300">
                        <Smartphone className="h-4 w-4" />
                        <span>Android Mobile App (.apk)</span>
                      </div>
                      <span className="rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-[10px] font-bold">
                        Android 8+
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      সরাসরি ফোনে APK ইনস্টল করুন। বাইরে থাকলে 4G/5G অনলাইন সার্ভারে এবং অফিস WiFi-তে
                      থাকলে PC LAN সার্ভারে ১ ট্যাপে সুইচ করা যাবে।
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <a
                        href={GITHUB_RELEASES_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 text-[11px] font-bold shadow-xs transition-colors"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download Android .apk
                        <ExternalLink className="h-3 w-3 opacity-80" />
                      </a>
                      {canNativeInstall && !isInstalled && (
                        <button
                          type="button"
                          onClick={() => void handleQuickPwaInstall()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-white dark:bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50"
                        >
                          <Zap className="h-3.5 w-3.5" />
                          1-Tap PWA Install
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Quick Browser / iPhone PWA Guide */}
                  {isIOS ? (
                    <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/70 bg-white/60 dark:bg-slate-800/30 p-3.5 space-y-1.5">
                      <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                        <Smartphone className="h-4 w-4 text-emerald-600" />
                        <span>iPhone / iPad (Safari 1-Tap App)</span>
                      </div>
                      <p className="text-[11px] leading-relaxed">
                        Safari-এর নিচের <Share className="inline h-3.5 w-3.5 mx-0.5 text-emerald-600" />{' '}
                        <strong>Share</strong> → <strong>Add to Home Screen</strong> → <strong>Add</strong> চাপুন।
                      </p>
                    </div>
                  ) : (
                    !isDesktop &&
                    !isNativeMobile && (
                      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/70 bg-white/60 dark:bg-slate-800/30 p-3 text-[11px] leading-relaxed">
                        <strong className="text-slate-900 dark:text-white">Browser PWA শর্টকাট:</strong>{' '}
                        Chrome/Edge-এর মেনু (<strong>⋮</strong>) → <strong>Install app</strong> অথবা{' '}
                        <strong>Add to Home screen</strong> চাপলেও অ্যাপের মতো ইনস্টল হয়ে যাবে।
                      </div>
                    )
                  )}
                </div>
              ) : (
                <div className="mt-4 space-y-3.5 text-xs text-slate-700 dark:text-slate-300">
                  {/* Active connection badge */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 p-3.5 space-y-1">
                    <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Current Active Server
                    </p>
                    <p className="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-300 break-all">
                      {activeServerDisplay}
                    </p>
                  </div>

                  {/* Office PC LAN URLs (for connecting phones on Office WiFi!) */}
                  {lanUrls.length > 0 && (
                    <div className="rounded-2xl border border-sky-500/30 bg-sky-50/70 dark:bg-sky-950/30 p-3.5 space-y-2">
                      <div className="flex items-center gap-1.5 font-extrabold text-sky-800 dark:text-sky-300">
                        <Wifi className="h-4 w-4" />
                        <span>Office WiFi LAN Address (মোবাইল APK-এর জন্য)</span>
                      </div>
                      <p className="text-[11px] leading-relaxed">
                        অফিস WiFi-তে থাকা Android ফোন থেকে সরাসরি এই PC-র 0s লাইভ MikroTik সার্ভারে
                        কানেক্ট করতে নিচের URL-টি ফোনের Server Switcher-এ পেস্ট করুন:
                      </p>
                      <div className="space-y-1.5">
                        {lanUrls.map((url) => (
                          <div
                            key={url}
                            className="flex items-center justify-between gap-2 rounded-xl bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-800 px-3 py-1.5"
                          >
                            <code className="text-[11.5px] font-bold text-slate-800 dark:text-slate-100 truncate">
                              {url}
                            </code>
                            <button
                              type="button"
                              onClick={() => handleCopy(url)}
                              className="inline-flex items-center gap-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white px-2.5 py-1 text-[10.5px] font-bold shrink-0"
                            >
                              {copiedText === url ? (
                                <>
                                  <Check className="h-3 w-3" /> Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" /> Copy
                                </>
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Server Switcher (for Android APK / Mobile / Browser) */}
                  {!isDesktop && (
                    <div className="rounded-2xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-extrabold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                          <Cloud className="h-4 w-4 text-emerald-600" />
                          Switch Backend Server (Online / Office LAN)
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => setServerInput(DEFAULT_CLOUD_SERVER_URL)}
                          className="rounded-lg border border-emerald-500/35 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100"
                        >
                          Online Cloud (4G/5G)
                        </button>
                        {!isNativeMobile && (
                          <button
                            type="button"
                            onClick={() => setServerInput('')}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-slate-700 dark:text-slate-200"
                          >
                            Default (This Origin)
                          </button>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 block">
                          Server URL (Online Cloud বা Office PC LAN IP)
                        </label>
                        <input
                          type="text"
                          value={serverInput}
                          onChange={(e) => setServerInput(e.target.value)}
                          placeholder="http://192.168.1.50:3000 বা https://speed-net-rupsha-billing.vercel.app"
                          className="w-full glass-input rounded-xl px-3 py-2 text-xs font-mono outline-none"
                        />
                      </div>

                      {serverFeedback && (
                        <div
                          className={`rounded-xl px-3 py-2 text-[11px] font-semibold ${
                            serverFeedback.type === 'ok'
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                              : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-500/30'
                          }`}
                        >
                          {serverFeedback.text}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={testingServer}
                          onClick={() => void handleTestServer()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${testingServer ? 'animate-spin' : ''}`} />
                          Test Ping
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApplyServer(serverInput)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 text-xs font-bold shadow-xs"
                        >
                          Save &amp; Connect Server
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="mt-5 w-full rounded-xl bg-slate-900 dark:bg-emerald-600 py-2.5 text-xs font-bold text-white hover:opacity-95 transition-opacity"
              >
                Close
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
