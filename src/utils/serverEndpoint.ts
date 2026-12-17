// Runtime detection & backend server endpoint switcher for:
// - Windows Desktop App (Electron embedded local server + Online DB)
// - Android Native App (Capacitor APK connecting to Online Cloud or Office PC LAN)
// - Web Browser / PWA (same-origin)

export const DEFAULT_CLOUD_SERVER_URL = 'https://speed-net-rupsha-billing.vercel.app';
export const GITHUB_RELEASES_URL =
  'https://github.com/iamkingokk/SpeedNet-Rupsha-Billing/releases/latest';

const SERVER_URL_STORAGE_KEY = 'speednet_api_server_url';
const NATIVE_TOKEN_STORAGE_KEY = 'speednet_native_auth_token';

interface SpeedNetDesktopBridge {
  isElectron?: boolean;
  platform?: string;
  version?: string;
  serverPort?: number;
  lanUrls?: string[];
  dataDir?: string;
  envFilePath?: string;
  openEnvFolder?: () => Promise<boolean>;
  getAutoStart?: () => Promise<boolean>;
  setAutoStart?: (enabled: boolean) => Promise<boolean>;
  showOsNotification?: (payload: {
    title: string;
    body: string;
    severity?: string;
    id?: string;
  }) => Promise<boolean>;
}

interface SpeedNetAndroidNativeBridge {
  isAvailable?: () => boolean;
  hasNotificationPermission?: () => boolean;
  requestNotificationPermission?: () => void;
  showOsNotification?: (
    title: string,
    body: string,
    severity: string,
    dedupeId: string
  ) => boolean;
}

declare global {
  interface Window {
    speednetDesktop?: SpeedNetDesktopBridge;
    speednetAndroid?: SpeedNetAndroidNativeBridge;
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  }
}

export function isElectronDesktopApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.speednetDesktop?.isElectron);
}

export function isAndroidLocalApp(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  const hasPort = Boolean(window.location.port);
  const isAndroidUa = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');
  return isAndroidUa && hasPort && (host === '127.0.0.1' || host === 'localhost');
}

export function isCapacitorNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  if (isAndroidLocalApp()) return true;
  try {
    if (typeof window.Capacitor?.isNativePlatform === 'function') {
      return Boolean(window.Capacitor.isNativePlatform());
    }
    return window.location.protocol === 'capacitor:';
  } catch {
    return false;
  }
}

export function getDesktopBridge(): SpeedNetDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return window.speednetDesktop?.isElectron ? window.speednetDesktop : null;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

export function getConfiguredServerBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  // Electron desktop app & Android embedded Node.js local app ALWAYS talk to their own local 127.0.0.1 server
  if (isElectronDesktopApp() || isAndroidLocalApp()) return '';
  try {
    const saved = normalizeServerUrl(localStorage.getItem(SERVER_URL_STORAGE_KEY) || '');
    if (saved) return saved;
  } catch {
    // ignore storage errors
  }
  if (isCapacitorNativeApp()) {
    return DEFAULT_CLOUD_SERVER_URL;
  }
  return '';
}

export function setConfiguredServerBaseUrl(rawUrl: string): string {
  const normalized = normalizeServerUrl(rawUrl);
  try {
    if (normalized) {
      localStorage.setItem(SERVER_URL_STORAGE_KEY, normalized);
    } else {
      localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return normalized;
}

export function isCrossOriginServerActive(): boolean {
  const base = getConfiguredServerBaseUrl();
  if (!base || typeof window === 'undefined') return false;
  return base !== window.location.origin;
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getConfiguredServerBaseUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function loadPersistedNativeAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  if (!isCapacitorNativeApp() && !isCrossOriginServerActive()) return null;
  try {
    const token = localStorage.getItem(NATIVE_TOKEN_STORAGE_KEY);
    return token && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

export function savePersistedNativeAuthToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token && (isCapacitorNativeApp() || isCrossOriginServerActive())) {
      localStorage.setItem(NATIVE_TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(NATIVE_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export async function testServerEndpointHealth(rawBaseUrl: string): Promise<{
  ok: boolean;
  url: string;
  latencyMs: number;
  error?: string;
}> {
  const normalized = normalizeServerUrl(rawBaseUrl);
  const target = normalized ? `${normalized}/api/health` : '/api/health';
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(target, {
        method: 'GET',
        headers: { 'X-Requested-With': 'SpeedNetPortal' },
        signal: controller.signal,
      });
      const latencyMs = Math.max(1, Date.now() - started);
      if (!res.ok) {
        return {
          ok: false,
          url: normalized || window.location.origin,
          latencyMs,
          error: `Server responded HTTP ${res.status}`,
        };
      }
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
      if (!data.ok) {
        return {
          ok: false,
          url: normalized || window.location.origin,
          latencyMs,
          error: 'Endpoint is not a SpeedNet Billing server.',
        };
      }
      return { ok: true, url: normalized || window.location.origin, latencyMs };
    } finally {
      window.clearTimeout(timer);
    }
  } catch (err) {
    return {
      ok: false,
      url: normalized || (typeof window !== 'undefined' ? window.location.origin : ''),
      latencyMs: Math.max(1, Date.now() - started),
      error:
        err instanceof Error
          ? err.name === 'AbortError'
            ? 'Connection timed out (7s)'
            : err.message
          : 'Could not reach server',
    };
  }
}
