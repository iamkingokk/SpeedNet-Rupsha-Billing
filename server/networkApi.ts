import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import type {
  Customer,
  CustomerStatus,
  MikrotikConnectionMode,
  MikrotikLiveLogItem,
  MikrotikPollingIntervalSec,
  MikrotikRouterInfo,
  MikrotikSession,
  MikrotikStatusSnapshot,
  MikrotikSyslogTopic,
  NetworkConnectionSummary,
} from '../src/types/portal';
import {
  createMikrotikSessionIndex,
  findMatchingSessionForCustomer,
  formatDowntimeDuration,
  normalizeMacAddress,
  parseMikrotikSessionsPayload,
  parseNullableNumber,
  parseRouterOsTimestampIso,
  stripPppoeRealm,
} from '../src/utils/network.js';
import {
  buildRestRootUrl,
  pullMikrotikNativeSessions,
} from './mikrotikClient.js';

export const DEFAULT_SYSLOG_TOPICS: MikrotikSyslogTopic[] = [
  'info',
  'error',
  'warning',
  'pppoe',
  'critical',
];

export interface StoredMikrotikConfig {
  apiUrl: string;
  username: string;
  password?: string;
  routerName: string;
  mode: MikrotikConnectionMode;
  apiPort?: number;
  useSsl?: boolean;
  autoSyncEnabled: boolean;
  realTimePushEnabled?: boolean;
  triggerPppoeAlert?: boolean;
  triggerNetwatchAlert?: boolean;
  triggerBandwidthTelemetry?: boolean;
  syslogEnabled?: boolean;
  syslogHost?: string;
  syslogPort?: number;
  syslogTopics?: MikrotikSyslogTopic[];
  pollingIntervalSec?: MikrotikPollingIntervalSec;
  ingestSecret?: string;
  lastSyncAt?: string;
  lastWebhookAt?: string;
  lastSyslogAt?: string;
  lastPingMs?: number;
  lastError?: string;
  routerInfo?: MikrotikRouterInfo;
  isDemoPreview?: boolean;
  isDisconnected?: boolean;
  /** True when user temporarily turns off / disconnects MikroTik without deleting saved credentials */
  paused?: boolean;
}

const CLOUD_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

export function sanitizeHostInput(raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).hostname.trim();
    } catch {
      return trimmed;
    }
  }
  const noPath = trimmed.split('/')[0].trim();
  if (noPath.startsWith('[')) {
    const closeIdx = noPath.indexOf(']');
    return closeIdx > 0 ? noPath.slice(1, closeIdx) : noPath;
  }
  const colonCount = (noPath.match(/:/g) || []).length;
  if (colonCount === 1) {
    return noPath.split(':')[0].trim();
  }
  return noPath;
}

export async function validateHostTarget(
  rawHost: string,
  options?: { allowPrivateLan?: boolean }
): Promise<{ ok: true; host: string } | { ok: false; error: string }> {
  const allowPrivateLan = Boolean(options?.allowPrivateLan);
  const host = sanitizeHostInput(rawHost);
  if (!host || host.length > 255 || /\s/.test(host)) {
    return {
      ok: false,
      error: 'অনুগ্রহ করে একটি বৈধ IP বা Hostname দিন (যেমন 192.168.88.1 বা router.isp.com)।',
    };
  }

  const lower = host.toLowerCase();
  if (CLOUD_METADATA_HOSTS.has(lower)) {
    return { ok: false, error: 'উক্ত হোস্টনেম নিরাপত্তা কারণে অনুমোদিত নয়।' };
  }
  if (!allowPrivateLan && (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal'))) {
    return {
      ok: false,
      error:
        'লোকালহোস্ট বা ইন্টারনাল হোস্টনেম ক্লাউড সার্ভার থেকে সরাসরি কানেক্ট করা যায় না। লোকাল সার্ভার ব্যবহার করুন অথবা পাবলিক IP/DDNS দিন।',
    };
  }

  if (net.isIPv4(host)) {
    const parts = host.split('.').map((p) => Number(p));
    const isLoopbackOrMetadata =
      parts.length !== 4 ||
      parts.some((n) => Number.isNaN(n)) ||
      parts[0] === 0 ||
      parts[0] === 127 ||
      (parts[0] === 169 && parts[1] === 254) ||
      parts[0] >= 224;
    if (isLoopbackOrMetadata && !(allowPrivateLan && host.startsWith('127.'))) {
      return { ok: false, error: `রিজার্ভড বা মেটাডাটা IP (${host}) অনুমোদিত নয়।` };
    }
    if (!allowPrivateLan && isPrivateOrReservedIp(host)) {
      return {
        ok: false,
        error:
          'প্রাইভেট LAN IP (যেমন 192.168.x.x / 10.x.x.x) ক্লাউড সার্ভার থেকে সরাসরি কানেক্ট হয় না। লোকাল সার্ভার থেকে রান করুন অথবা পাবলিক IP/Tunnel দিন।',
      };
    }
    return { ok: true, host };
  }

  if (net.isIPv6(host)) {
    const cleanV6 = host.toLowerCase();
    if (cleanV6 === '::' || cleanV6.startsWith('fe80:')) {
      return { ok: false, error: 'অবৈধ বা লিংক-লোকাল IPv6 ঠিকানা।' };
    }
    if (!allowPrivateLan && (cleanV6 === '::1' || cleanV6.startsWith('fc') || cleanV6.startsWith('fd'))) {
      return { ok: false, error: 'প্রাইভেট IPv6 ক্লাউড সার্ভার থেকে অনুমোদিত নয়।' };
    }
    return { ok: true, host };
  }

  if (!/^[a-z0-9.-]+$/i.test(host)) {
    return { ok: false, error: 'Hostname ফরম্যাট সঠিক নয়।' };
  }

  if (!allowPrivateLan) {
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records || records.length === 0) {
        return { ok: false, error: `হোস্টনেম (${host}) DNS-এ খুঁজে পাওয়া যায়নি।` };
      }
      if (records.some((r) => isPrivateOrReservedIp(r.address))) {
        return {
          ok: false,
          error: 'ডোমেইনটি প্রাইভেট LAN IP-তে পয়েন্ট করছে। লোকাল সার্ভার ব্যবহার করুন অথবা পাবলিক IP দিন।',
        };
      }
    } catch {
      return { ok: false, error: `হোস্টনেম (${host}) রিজলভ করা যায়নি।` };
    }
  }

  return { ok: true, host };
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (cleaned === '::1' || cleaned === '::' || cleaned.startsWith('fe80:') || cleaned.startsWith('fc') || cleaned.startsWith('fd')) {
    return true;
  }
  const v4MappedMatch = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(cleaned);
  const ipv4 = v4MappedMatch ? v4MappedMatch[1] : cleaned;

  if (net.isIPv4(ipv4)) {
    const parts = ipv4.split('.').map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true;
    return false;
  }
  return false;
}

export function validateHardwareApiUrlSyntax(
  rawUrl: string,
  options?: { allowPrivateLan?: boolean }
): { ok: true; url: URL } | { ok: false; error: string } {
  const allowPrivateLan = Boolean(options?.allowPrivateLan);
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 1024) {
    return { ok: false, error: 'অনুগ্রহ করে একটি বৈধ API URL দিন (যেমন https://router.example.com)।' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL ফরম্যাট সঠিক নয়। http:// বা https:// দিয়ে শুরু করুন।' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'শুধুমাত্র http:// অথবা https:// প্রোটোকল অনুমোদিত।' };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'URL-এর ভেতরে ইউজারনেম বা পাসওয়ার্ড লিখবেন না; আলাদা বক্সে দিন।',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'metadata.google.internal' || host === 'metadata' || host === 'instance-data') {
    return { ok: false, error: 'উক্ত হোস্টনেম নিরাপত্তা কারণে অনুমোদিত নয়।' };
  }
  if (!allowPrivateLan && (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal'))) {
    return {
      ok: false,
      error:
        'লোকালহোস্ট বা ইন্টারনাল হোস্টনেম সরাসরি ক্লাউড সার্ভার থেকে অনুমোদিত নয়। পাবলিক DDNS / Tunnel URL দিন অথবা LAN Push Script ব্যবহার করুন।',
    };
  }

  if (net.isIPv4(host)) {
    const parts = host.split('.').map((p) => Number(p));
    if (parts[0] === 169 && parts[1] === 254) {
      return { ok: false, error: 'লিংক-লোকাল মেটাডাটা IP অনুমোদিত নয়।' };
    }
  }

  if (!allowPrivateLan && isPrivateOrReservedIp(host)) {
    return {
      ok: false,
      error:
        'প্রাইভেট LAN IP (যেমন 192.168.x.x / 10.x.x.x) ক্লাউড সার্ভার থেকে সরাসরি কানেক্ট করা যায় না। পাবলিক IP / DDNS / Cloudflare Tunnel URL দিন, অথবা Push Script ব্যবহার করে লোকাল নেটওয়ার্ক থেকে লাইভ ডাটা পাঠান।',
    };
  }

  return { ok: true, url: parsed };
}

export async function validateExternalHardwareUrl(
  rawUrl: string,
  options?: { allowPrivateLan?: boolean }
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  const allowPrivateLan = Boolean(options?.allowPrivateLan);
  const syntaxCheck = validateHardwareApiUrlSyntax(rawUrl, { allowPrivateLan });
  if (!syntaxCheck.ok) return syntaxCheck;

  const host = syntaxCheck.url.hostname;
  if (!net.isIP(host)) {
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records || records.length === 0) {
        return { ok: false, error: `হোস্টনেম (${host}) DNS-এ খুঁজে পাওয়া যায়নি।` };
      }
      if (
        !allowPrivateLan &&
        records.some((r) => isPrivateOrReservedIp(r.address))
      ) {
        return {
          ok: false,
          error:
            'উক্ত ডোমেইনটি প্রাইভেট বা রিজার্ভড IP-তে পয়েন্ট করছে। পাবলিক IP/Tunnel ব্যবহার করুন অথবা Push Script দিয়ে ডাটা পাঠান।',
        };
      }
    } catch {
      return {
        ok: false,
        error: `হোস্টনেম (${host}) রিজলভ করা যায়নি। ইন্টারনেট বা DDNS সেটিংস যাচাই করুন।`,
      };
    }
  }

  return syntaxCheck;
}

export function maskSecretPreview(secret: string | undefined): string {
  const s = String(secret || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}••••`;
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

export function verifyConstantTimeSecret(provided: string, expected: string | undefined): boolean {
  const a = String(provided || '').trim();
  const b = String(expected || '').trim();
  if (!a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function generateIngestToken(prefix: 'mk' = 'mk'): string {
  return `${prefix}_${crypto.randomBytes(18).toString('hex')}`;
}

function parseEnvBoolean(raw: string | undefined): boolean | undefined {
  const val = String(raw || '').trim().toLowerCase();
  if (!val) return undefined;
  if (val === 'true' || val === '1' || val === 'yes' || val === 'on') return true;
  if (val === 'false' || val === '0' || val === 'no' || val === 'off') return false;
  return undefined;
}

function parseEnvPort(raw: string | undefined): number | undefined {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return undefined;
  return parsed;
}

function parseEnvMikrotikMode(raw: string | undefined): MikrotikConnectionMode | undefined {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'rest' || val === 'native' || val === 'hybrid' || val === 'push') {
    return val;
  }
  return undefined;
}

function parseEnvPollingInterval(raw: string | undefined): MikrotikPollingIntervalSec | undefined {
  const n = Number(String(raw || '').trim());
  if (n === 3 || n === 5 || n === 10 || n === 30) return n;
  return undefined;
}

export function resolveMikrotikEnvConfig() {
  const apiUrl = String(process.env.MIKROTIK_API_URL || '').trim();
  const username = String(process.env.MIKROTIK_USERNAME || '').trim();
  const password = String(process.env.MIKROTIK_PASSWORD || '').trim();
  const ingestSecret = String(process.env.MIKROTIK_INGEST_SECRET || '').trim();
  const routerName = String(process.env.MIKROTIK_ROUTER_NAME || '').trim();
  const mode = parseEnvMikrotikMode(process.env.MIKROTIK_MODE);
  const useSsl = parseEnvBoolean(process.env.MIKROTIK_USE_SSL);
  const apiPort = parseEnvPort(process.env.MIKROTIK_API_PORT);
  const autoSyncEnabled = parseEnvBoolean(process.env.MIKROTIK_AUTO_SYNC);
  const pollingIntervalSec = parseEnvPollingInterval(process.env.MIKROTIK_POLLING_INTERVAL_SEC);

  return {
    apiUrl,
    username,
    password,
    ingestSecret,
    routerName,
    mode,
    useSsl,
    apiPort,
    autoSyncEnabled,
    pollingIntervalSec,
  };
}

export function hasAnyMikrotikEnvConfig(): boolean {
  const env = resolveMikrotikEnvConfig();
  return Boolean(
    env.apiUrl ||
      env.username ||
      env.password ||
      env.ingestSecret ||
      env.routerName ||
      env.mode !== undefined ||
      env.useSsl !== undefined ||
      env.apiPort !== undefined ||
      env.autoSyncEnabled !== undefined ||
      env.pollingIntervalSec !== undefined
  );
}

export function resolveEffectiveMikrotikConfig(
  config: StoredMikrotikConfig | undefined
): StoredMikrotikConfig {
  if (config?.isDisconnected) {
    return {
      ...config,
      apiUrl: '',
      username: '',
      password: '',
      ingestSecret: '',
      routerName: config.routerName || 'SpeedNet Core MikroTik',
      mode: config.mode || 'rest',
      apiPort: config.apiPort || 8728,
      useSsl: false,
      autoSyncEnabled: false,
      realTimePushEnabled: false,
      syslogEnabled: false,
      syslogHost: '',
      syslogPort: 514,
      syslogTopics: [...DEFAULT_SYSLOG_TOPICS],
      pollingIntervalSec: config.pollingIntervalSec || 10,
    };
  }

  const env = resolveMikrotikEnvConfig();
  const apiUrl = config?.apiUrl?.trim() || env.apiUrl;
  const username = config?.username?.trim() || env.username;
  const password = config?.password || env.password;
  const ingestSecret = config?.ingestSecret || env.ingestSecret;
  const mode: MikrotikConnectionMode = config?.mode || env.mode || 'rest';
  const useSsl = config?.useSsl !== undefined ? Boolean(config.useSsl) : Boolean(env.useSsl);
  const apiPort = Number(config?.apiPort) || env.apiPort || (useSsl ? 8729 : 8728);
  const pollingIntervalSec: MikrotikPollingIntervalSec =
    config?.pollingIntervalSec === 3 ||
    config?.pollingIntervalSec === 5 ||
    config?.pollingIntervalSec === 10 ||
    config?.pollingIntervalSec === 30
      ? config.pollingIntervalSec
      : env.pollingIntervalSec || 10;
  const autoSyncEnabled =
    config?.autoSyncEnabled !== undefined
      ? Boolean(config.autoSyncEnabled)
      : env.autoSyncEnabled !== undefined
        ? env.autoSyncEnabled
        : Boolean(apiUrl);

  return {
    ...(config || {}),
    apiUrl,
    username,
    password,
    ingestSecret,
    routerName: config?.routerName?.trim() || env.routerName || 'SpeedNet Core MikroTik',
    mode,
    useSsl,
    apiPort,
    autoSyncEnabled,
    realTimePushEnabled:
      config?.realTimePushEnabled ?? (mode === 'hybrid' || mode === 'push'),
    triggerPppoeAlert: config?.triggerPppoeAlert ?? true,
    triggerNetwatchAlert: config?.triggerNetwatchAlert ?? true,
    triggerBandwidthTelemetry: config?.triggerBandwidthTelemetry ?? true,
    syslogEnabled: Boolean(config?.syslogEnabled),
    syslogHost: config?.syslogHost || '',
    syslogPort: Number(config?.syslogPort) || 514,
    syslogTopics:
      Array.isArray(config?.syslogTopics) && config.syslogTopics.length > 0
        ? config.syslogTopics
        : [...DEFAULT_SYSLOG_TOPICS],
    pollingIntervalSec,
    paused: Boolean(config?.paused),
  };
}

export function buildMikrotikPublicSnapshot(
  config: StoredMikrotikConfig | undefined,
  sessions: MikrotikSession[],
  runtime?: {
    syslogListening?: boolean;
    syslogError?: string | null;
    recentLogs?: MikrotikLiveLogItem[];
    persistedVia?: 'sheets' | 'env' | 'local' | 'neon' | 'device';
    isServerless?: boolean;
    hasEnvConfig?: boolean;
    neonConfigured?: boolean;
  }
): MikrotikStatusSnapshot {
  const effective = resolveEffectiveMikrotikConfig(config);
  const hasEnv = runtime?.hasEnvConfig ?? hasAnyMikrotikEnvConfig();
  const hasPassword = Boolean(effective.password);
  const ingestSecret = effective.ingestSecret || '';
  const paused = Boolean(effective.paused);
  const realTimePushEnabled = Boolean(effective.realTimePushEnabled);
  const syslogListening = !paused && Boolean(runtime?.syslogListening);
  const streamStatus: 'listening' | 'inactive' =
    !paused && realTimePushEnabled && (Boolean(ingestSecret) || syslogListening)
      ? 'listening'
      : 'inactive';

  return {
    configured: Boolean(effective.apiUrl || ingestSecret),
    paused,
    apiUrl: effective.apiUrl,
    username: effective.username,
    hasPassword,
    routerName: effective.routerName,
    mode: effective.mode,
    apiPort: Number(effective.apiPort) || (effective.useSsl ? 8729 : 8728),
    useSsl: Boolean(effective.useSsl),
    autoSyncEnabled: Boolean(effective.autoSyncEnabled),
    realTimePushEnabled,
    triggerPppoeAlert: effective.triggerPppoeAlert ?? true,
    triggerNetwatchAlert: effective.triggerNetwatchAlert ?? true,
    triggerBandwidthTelemetry: effective.triggerBandwidthTelemetry ?? true,
    syslogEnabled: Boolean(effective.syslogEnabled),
    syslogHost: effective.syslogHost || '',
    syslogPort: Number(effective.syslogPort) || 514,
    syslogTopics: effective.syslogTopics || [...DEFAULT_SYSLOG_TOPICS],
    syslogListening,
    syslogError: runtime?.syslogError || null,
    pollingIntervalSec: effective.pollingIntervalSec || 10,
    streamStatus,
    ingestSecretPreview: maskSecretPreview(ingestSecret),
    ingestEndpoint: '/api/mikrotik/ingest',
    webhookEndpoint: '/api/mikrotik/webhook',
    webhookToken: ingestSecret,
    lastSyncAt: config?.lastSyncAt || null,
    lastWebhookAt: config?.lastWebhookAt || null,
    lastSyslogAt: config?.lastSyslogAt || null,
    lastPingMs: config?.lastPingMs ?? null,
    lastError: config?.lastError || null,
    routerInfo: config?.routerInfo || null,
    recentLogs: runtime?.recentLogs || [],
    isDemoPreview: Boolean(config?.isDemoPreview),
    persistedVia: runtime?.persistedVia || (hasEnv ? 'env' : 'local'),
    isServerless: Boolean(runtime?.isServerless),
    hasEnvConfig: hasEnv,
    neonConfigured: Boolean(runtime?.neonConfigured),
    sessions,
  };
}

export function buildNetworkConnectionSummary(
  mikrotikConfig: StoredMikrotikConfig | undefined,
  options?: { neonConfigured?: boolean }
): NetworkConnectionSummary {
  const effectiveMk = resolveEffectiveMikrotikConfig(mikrotikConfig);
  const mkApiUrl = effectiveMk.apiUrl;
  const mkSecret = effectiveMk.ingestSecret || '';
  const paused = Boolean(effectiveMk.paused);
  const mkRealTime = Boolean(effectiveMk.realTimePushEnabled);

  return {
    mikrotikConfigured: Boolean(mkApiUrl || mkSecret),
    mikrotikPaused: paused,
    mikrotikRouterName: effectiveMk.routerName || 'SpeedNet Core MikroTik',
    mikrotikMode: effectiveMk.mode || 'rest',
    mikrotikAutoSync: !paused && Boolean(effectiveMk.autoSyncEnabled),
    mikrotikRealTime: !paused && mkRealTime,
    mikrotikStreamStatus: !paused && mkRealTime && Boolean(mkSecret) ? 'listening' : 'inactive',
    mikrotikLastSyncAt: mikrotikConfig?.lastSyncAt || null,
    mikrotikLastPingMs: mikrotikConfig?.lastPingMs ?? null,
    mikrotikPollingSec: effectiveMk.pollingIntervalSec || 10,
    mikrotikLastError: mikrotikConfig?.lastError || null,
    mikrotikDemo: Boolean(mikrotikConfig?.isDemoPreview),
    neonConfigured: Boolean(options?.neonConfigured),
  };
}

export async function pullMikrotikRestSessions(config: {
  apiUrl: string;
  username: string;
  password: string;
  allowPrivateLan?: boolean;
}): Promise<{ ok: true; sessions: MikrotikSession[]; latencyMs: number } | { ok: false; error: string }> {
  const startMs = Date.now();
  const validated = await validateExternalHardwareUrl(config.apiUrl, {
    allowPrivateLan: config.allowPrivateLan,
  });
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const restRoot = buildRestRootUrl(validated.url.toString());
  const activeEndpoint = `${restRoot}/ppp/active`;
  const secretEndpoint = `${restRoot}/ppp/secret`;
  const ifaceEndpoint = `${restRoot}/interface?type=pppoe-in`;

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (config.username || config.password) {
    const creds = Buffer.from(`${config.username}:${config.password}`).toString('base64');
    headers.Authorization = `Basic ${creds}`;
  }

  try {
    const [activeRes, secretRes, ifaceRes] = await Promise.all([
      fetch(activeEndpoint, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(9000),
      }),
      fetch(secretEndpoint, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(9000),
      }).catch(() => null),
      fetch(ifaceEndpoint, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(9000),
      }).catch(() => null),
    ]);

    if (!activeRes.ok) {
      return {
        ok: false,
        error: `MikroTik REST API HTTP ${activeRes.status} — ইউজারনেম/পাসওয়ার্ড বা RouterOS v7 REST সক্রিয় আছে কিনা দেখুন।`,
      };
    }

    const activePayload = (await activeRes.json()) as unknown;
    const activeSessions = parseMikrotikSessionsPayload(activePayload);

    // Enrich active sessions with Upload / Download traffic counters from /rest/interface?type=pppoe-in
    if (ifaceRes && ifaceRes.ok) {
      try {
        const ifaceRaw = (await ifaceRes.json()) as unknown;
        if (Array.isArray(ifaceRaw)) {
          const bytesByUser = new Map<string, { rx: number | null; tx: number | null }>();
          for (const rawIf of ifaceRaw) {
            if (!rawIf || typeof rawIf !== 'object') continue;
            const iface = rawIf as Record<string, unknown>;
            const rawName = String(iface.name ?? '').trim();
            const match = /^<pppoe-(.+)>$/i.exec(rawName);
            const uname = (match ? match[1] : rawName).trim().toLowerCase();
            if (!uname) continue;
            const entry = {
              rx: parseNullableNumber(iface['rx-byte']),
              tx: parseNullableNumber(iface['tx-byte']),
            };
            bytesByUser.set(uname, entry);
            const base = stripPppoeRealm(uname);
            if (base && base !== uname && !bytesByUser.has(base)) {
              bytesByUser.set(base, entry);
            }
          }
          for (const s of activeSessions) {
            const key = s.username.trim().toLowerCase();
            const c = bytesByUser.get(key) || bytesByUser.get(stripPppoeRealm(key));
            if (!c) continue;
            if (s.rxBytes === undefined && c.rx !== null) {
              s.rxBytes = c.rx;
              s.downloadBytes = c.rx;
            }
            if (s.txBytes === undefined && c.tx !== null) {
              s.txBytes = c.tx;
              s.uploadBytes = c.tx;
            }
          }
        }
      } catch {
        // Ignore interface parse errors and preserve active sessions
      }
    }

    // Enrich with /rest/ppp/secret so we also know offline, disabled, expired-profile & last-logged-out users
    if (secretRes && secretRes.ok) {
      try {
        const secretRaw = (await secretRes.json()) as unknown;
        if (Array.isArray(secretRaw)) {
          const byUser = new Map<string, MikrotikSession>();
          for (const s of activeSessions) {
            byUser.set(s.username.trim().toLowerCase(), s);
          }
          const nowIso = new Date().toISOString();

          for (let i = 0; i < secretRaw.length; i += 1) {
            const rawItem = secretRaw[i];
            if (!rawItem || typeof rawItem !== 'object') continue;
            const sec = rawItem as Record<string, unknown>;
            const uname = String(sec.name ?? sec.username ?? '').trim();
            if (!uname) continue;
            const key = uname.toLowerCase();
            const profile = String(sec.profile ?? '').trim() || undefined;
            const isDisabled =
              sec.disabled === true ||
              String(sec.disabled ?? '').trim().toLowerCase() === 'true';
            const lastLoggedOut =
              String(sec['last-logged-out'] ?? sec.lastLoggedOut ?? '').trim() || undefined;
            const callerIdRaw = String(sec['last-caller-id'] ?? sec['caller-id'] ?? '').trim();
            const callerId = callerIdRaw ? normalizeMacAddress(callerIdRaw) : undefined;
            const accountStatus: CustomerStatus =
              isDisabled || /expire/i.test(profile || '')
                ? 'Expired'
                : /disable|block|suspend/i.test(profile || '')
                  ? 'Disabled'
                  : 'Active';

            const existingActive = byUser.get(key);
            if (existingActive) {
              if (!existingActive.profile && profile) existingActive.profile = profile;
              if (!existingActive.lastLog && lastLoggedOut) existingActive.lastLog = lastLoggedOut;
              if (isDisabled || accountStatus !== 'Active') {
                existingActive.disabled = isDisabled;
                existingActive.accountStatus = accountStatus;
              }
            } else {
              const offlineSince = parseRouterOsTimestampIso(lastLoggedOut);
              const downtime = formatDowntimeDuration(offlineSince, lastLoggedOut);
              const offlineSession: MikrotikSession = {
                id: String(sec['.id'] ?? `mk-sec-${i + 1}-${uname}`),
                username: uname,
                online: false,
                ...(callerId ? { callerId } : {}),
                ...(profile ? { profile } : {}),
                service: String(sec.service ?? 'pppoe').trim() || 'pppoe',
                accountStatus,
                ...(isDisabled ? { disabled: true } : {}),
                ...(offlineSince ? { offlineSince } : {}),
                ...(downtime ? { downtime } : {}),
                ...(lastLoggedOut ? { lastLog: lastLoggedOut } : {}),
                lastSeenAt: nowIso,
              };
              activeSessions.push(offlineSession);
              byUser.set(key, offlineSession);
            }
          }
        }
      } catch {
        // Ignore secret parse errors and keep active sessions
      }
    }

    return { ok: true, sessions: activeSessions, latencyMs: Math.max(1, Date.now() - startMs) };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `MikroTik API সংযোগ ব্যর্থ: ${err.message}`
          : 'MikroTik রাউটারে কানেক্ট করা যায়নি।',
    };
  }
}

export async function pullMikrotikSessionsByConfig(config: {
  apiUrl: string;
  username: string;
  password: string;
  mode: MikrotikConnectionMode;
  apiPort?: number;
  useSsl?: boolean;
  allowPrivateLan?: boolean;
}): Promise<
  | {
      ok: true;
      sessions: MikrotikSession[];
      latencyMs: number;
      routerInfo?: MikrotikRouterInfo;
    }
  | { ok: false; error: string }
> {
  const mode = config.mode || 'rest';
  const raw = String(config.apiUrl || '').trim();
  const isHttpUrl = /^https?:\/\//i.test(raw);

  if (mode === 'native') {
    return pullMikrotikNativeSessions({
      apiUrl: raw,
      username: config.username,
      password: config.password,
      apiPort: config.apiPort,
      useSsl: config.useSsl,
      allowPrivateLan: config.allowPrivateLan,
    });
  }

  if (mode === 'hybrid') {
    if (!isHttpUrl) {
      return pullMikrotikNativeSessions({
        apiUrl: raw,
        username: config.username,
        password: config.password,
        apiPort: config.apiPort,
        useSsl: config.useSsl,
        allowPrivateLan: config.allowPrivateLan,
      });
    }
    const restRes = await pullMikrotikRestSessions({
      apiUrl: raw,
      username: config.username,
      password: config.password,
      allowPrivateLan: config.allowPrivateLan,
    });
    if (restRes.ok) return restRes;
    return pullMikrotikNativeSessions({
      apiUrl: raw,
      username: config.username,
      password: config.password,
      apiPort: config.apiPort,
      useSsl: config.useSsl,
      allowPrivateLan: config.allowPrivateLan,
    });
  }

  return pullMikrotikRestSessions({
    apiUrl: raw,
    username: config.username,
    password: config.password,
    allowPrivateLan: config.allowPrivateLan,
  });
}

/**
 * Reconciles new MikroTik sessions against previous session snapshots so:
 * - Online sessions calculate instantaneous upload/download rates (bps) and preserve MAC caller-id.
 * - Offline sessions preserve last-known Caller-ID MAC, set/retain `offlineSince`, and compute `downtime`.
 * - Previously known users omitted when only active sessions are queried transition cleanly to Offline.
 */
export function reconcileMikrotikSessionHistory(
  prevSessions: MikrotikSession[],
  nextSessions: MikrotikSession[],
  nowIso = new Date().toISOString()
): MikrotikSession[] {
  const nowMs = Date.parse(nowIso) || Date.now();
  const prevByUser = new Map<string, MikrotikSession>();
  for (const s of prevSessions) {
    const key = s.username.trim().toLowerCase();
    if (key) prevByUser.set(key, s);
  }

  const seenKeys = new Set<string>();
  const merged = nextSessions.map((s) => {
    const key = s.username.trim().toLowerCase();
    if (key) seenKeys.add(key);
    const prev = key ? prevByUser.get(key) : undefined;
    const callerId = s.callerId || prev?.callerId;

    if (s.online) {
      let uploadRateBps = s.uploadRateBps;
      let downloadRateBps = s.downloadRateBps;

      if (prev && prev.online && prev.lastSeenAt) {
        const prevMs = Date.parse(prev.lastSeenAt);
        const dtSec = (nowMs - prevMs) / 1000;
        if (Number.isFinite(dtSec) && dtSec >= 1 && dtSec <= 300) {
          const prevUl = prev.uploadBytes ?? prev.txBytes ?? null;
          const prevDl = prev.downloadBytes ?? prev.rxBytes ?? null;
          const curUl = s.uploadBytes ?? s.txBytes ?? null;
          const curDl = s.downloadBytes ?? s.rxBytes ?? null;
          if (prevUl !== null && curUl !== null) {
            if (curUl >= prevUl) {
              uploadRateBps = Math.round(((curUl - prevUl) * 8) / dtSec);
            } else if (prev.uploadRateBps !== undefined) {
              uploadRateBps = prev.uploadRateBps;
            }
          } else if (uploadRateBps === undefined && prev.uploadRateBps !== undefined) {
            uploadRateBps = prev.uploadRateBps;
          }
          if (prevDl !== null && curDl !== null) {
            if (curDl >= prevDl) {
              downloadRateBps = Math.round(((curDl - prevDl) * 8) / dtSec);
            } else if (prev.downloadRateBps !== undefined) {
              downloadRateBps = prev.downloadRateBps;
            }
          } else if (downloadRateBps === undefined && prev.downloadRateBps !== undefined) {
            downloadRateBps = prev.downloadRateBps;
          }
        } else if (Number.isFinite(dtSec) && dtSec >= 0 && dtSec < 1) {
          // Rapid back-to-back sync tick: keep previously computed live speed instead of clearing it
          if (uploadRateBps === undefined && prev.uploadRateBps !== undefined) {
            uploadRateBps = prev.uploadRateBps;
          }
          if (downloadRateBps === undefined && prev.downloadRateBps !== undefined) {
            downloadRateBps = prev.downloadRateBps;
          }
        }
      }

      return {
        ...s,
        ...(callerId ? { callerId } : {}),
        offlineSince: undefined,
        downtime: undefined,
        ...(uploadRateBps !== undefined ? { uploadRateBps } : {}),
        ...(downloadRateBps !== undefined ? { downloadRateBps } : {}),
        lastSeenAt: s.lastSeenAt || nowIso,
      };
    }

    const offlineSince =
      prev && prev.online
        ? nowIso
        : s.offlineSince ||
          prev?.offlineSince ||
          parseRouterOsTimestampIso(s.lastLog || prev?.lastLog, nowMs) ||
          nowIso;
    const downtime =
      formatDowntimeDuration(offlineSince, s.lastLog || prev?.lastLog, nowMs) || s.downtime || '0s';

    const uploadBytes = s.uploadBytes ?? prev?.uploadBytes;
    const downloadBytes = s.downloadBytes ?? prev?.downloadBytes;
    const rxBytes = s.rxBytes ?? prev?.rxBytes;
    const txBytes = s.txBytes ?? prev?.txBytes;

    return {
      ...s,
      ...(callerId ? { callerId } : {}),
      ...(uploadBytes !== undefined ? { uploadBytes } : {}),
      ...(downloadBytes !== undefined ? { downloadBytes } : {}),
      ...(rxBytes !== undefined ? { rxBytes } : {}),
      ...(txBytes !== undefined ? { txBytes } : {}),
      offlineSince,
      downtime,
      uploadRateBps: undefined,
      downloadRateBps: undefined,
      lastLog: s.lastLog || prev?.lastLog || `Offline (${downtime})`,
      lastSeenAt: s.lastSeenAt || nowIso,
    };
  });

  // Carry over previously known users dropped from active-only pulls as Offline with MAC + Downtime
  for (const prev of prevSessions) {
    const key = prev.username.trim().toLowerCase();
    if (!key || seenKeys.has(key)) continue;
    const offlineSince = prev.online ? nowIso : prev.offlineSince || nowIso;
    const downtime = formatDowntimeDuration(offlineSince, prev.lastLog, nowMs) || '0s';
    merged.push({
      ...prev,
      online: false,
      ipAddress: undefined,
      uptime: undefined,
      offlineSince,
      downtime,
      uploadRateBps: undefined,
      downloadRateBps: undefined,
      lastLog: prev.online ? `Disconnected · ${new Date(nowMs).toLocaleTimeString()}` : prev.lastLog || `Offline (${downtime})`,
      lastSeenAt: nowIso,
    });
  }

  return merged;
}

export function syncCustomerStatusesFromMikrotik(
  customers: Customer[],
  sessions: MikrotikSession[],
  today: string
): boolean {
  if (sessions.length === 0 || customers.length === 0) return false;

  let changed = false;
  const nowIso = new Date().toISOString();
  const sessionIndex = createMikrotikSessionIndex(sessions);

  for (const c of customers) {
    const matched = findMatchingSessionForCustomer(c, sessions, sessionIndex);
    if (!matched) continue;

    if (!c.pppoeUsername && matched.username) {
      c.pppoeUsername = matched.username;
      c.updatedAt = nowIso;
      changed = true;
    }

    if (!c.onuMac && matched.callerId) {
      c.onuMac = normalizeMacAddress(matched.callerId);
      c.updatedAt = nowIso;
      changed = true;
    }

    if (!matched.online) {
      const logoutText = matched.lastLog || (matched.downtime ? `Down ${matched.downtime}` : undefined);
      if (logoutText && c.lastLogout !== logoutText) {
        c.lastLogout = logoutText;
        c.updatedAt = nowIso;
        changed = true;
      }
    }

    if (matched.disabled || matched.accountStatus === 'Expired') {
      if (c.status !== 'Disabled' && c.status !== 'Expired') {
        c.status = 'Expired';
        c.updatedAt = nowIso;
        changed = true;
      }
    } else if (matched.accountStatus === 'Disabled') {
      if (c.status !== 'Disabled') {
        c.status = 'Disabled';
        c.updatedAt = nowIso;
        changed = true;
      }
    } else if (
      matched.online &&
      matched.accountStatus === 'Active' &&
      c.status === 'Expired' &&
      c.expDate >= today
    ) {
      c.status = 'Active';
      c.updatedAt = nowIso;
      changed = true;
    }
  }

  return changed;
}

export function buildDemoMikrotikSessions(customers: Customer[]): MikrotikSession[] {
  const baseCustomers = customers.slice(0, 10);
  const nowIso = new Date().toISOString();

  if (baseCustomers.length === 0) {
    return [
      {
        id: 'mk-demo-1',
        username: 'jakir_15011',
        online: true,
        ipAddress: '10.20.1.11',
        callerId: 'E0:67:B3:11:22:33',
        uptime: '2d 14h 22m',
        service: 'pppoe',
        profile: '50Mbps',
        rxBytes: 1845493760,
        txBytes: 429916160,
        downloadBytes: 1845493760,
        uploadBytes: 429916160,
        accountStatus: 'Active',
        lastLog: 'Connected · 2d 14h ago',
        lastSeenAt: nowIso,
      },
      {
        id: 'mk-demo-2',
        username: 'karim_15012',
        online: true,
        ipAddress: '10.20.1.12',
        callerId: 'B4:A5:AC:44:55:66',
        uptime: '18h 05m',
        service: 'pppoe',
        profile: '30Mbps',
        rxBytes: 642252800,
        txBytes: 158334976,
        downloadBytes: 642252800,
        uploadBytes: 158334976,
        accountStatus: 'Active',
        lastLog: 'Connected · 18h ago',
        lastSeenAt: nowIso,
      },
      {
        id: 'mk-demo-3',
        username: 'salam_15013',
        online: false,
        callerId: '4C:5E:0C:77:88:99',
        service: 'pppoe',
        profile: 'expired',
        disabled: true,
        accountStatus: 'Expired',
        lastLog: 'Disconnected · 2026-12-08 21:40',
        lastSeenAt: nowIso,
      },
      {
        id: 'mk-demo-4',
        username: 'hasan_15014',
        online: true,
        ipAddress: '10.20.2.14',
        callerId: 'A4:2B:B0:22:33:44',
        uptime: '4d 06h 11m',
        service: 'pppoe',
        profile: '40Mbps',
        rxBytes: 2450000000,
        txBytes: 512000000,
        downloadBytes: 2450000000,
        uploadBytes: 512000000,
        accountStatus: 'Active',
        lastLog: 'Connected · 4d ago',
        lastSeenAt: nowIso,
      },
      {
        id: 'mk-demo-5',
        username: 'rafiq_15015',
        online: false,
        callerId: 'D8:50:E6:55:66:77',
        service: 'pppoe',
        profile: '30Mbps',
        accountStatus: 'Active',
        lastLog: 'Power Off · 2026-12-09 18:10',
        lastSeenAt: nowIso,
      },
      {
        id: 'mk-demo-6',
        username: 'mizan_15016',
        online: true,
        ipAddress: '10.20.3.16',
        callerId: 'C0:25:E9:88:99:AA',
        uptime: '9h 42m',
        service: 'pppoe',
        profile: '60Mbps',
        rxBytes: 980000000,
        txBytes: 215000000,
        downloadBytes: 980000000,
        uploadBytes: 215000000,
        accountStatus: 'Active',
        lastLog: 'Connected · 9h ago',
        lastSeenAt: nowIso,
      },
    ];
  }

  return baseCustomers.map((c, idx) => {
    const isOffline = c.status === 'Disabled' || c.status === 'Expired' || idx % 5 === 4;
    const isExpired = c.status === 'Expired';
    const hexIdx = (16 + idx).toString(16).toUpperCase().padStart(2, '0');
    const dlBytes = (idx + 1) * 425_000_000;
    const ulBytes = (idx + 1) * 95_000_000;
    const uptimeStr = `${(idx % 4) + 1}d ${(idx * 3 + 5) % 24}h ${(idx * 11 + 12) % 60}m`;
    return {
      id: `mk-demo-${idx + 1}`,
      username: c.pppoeUsername?.trim() || c.custId,
      online: !isOffline,
      ...(isOffline ? {} : { ipAddress: `10.20.${1 + (idx % 4)}.${10 + idx}` }),
      callerId: c.onuMac ? normalizeMacAddress(c.onuMac) : `E0:67:B3:10:20:${hexIdx}`,
      ...(isOffline ? {} : { uptime: uptimeStr }),
      service: 'pppoe',
      profile: isExpired ? 'expired' : c.packageName || '30Mbps',
      accountStatus: isExpired ? 'Expired' : c.status === 'Disabled' ? 'Disabled' : 'Active',
      ...(isExpired ? { disabled: true } : {}),
      lastLog: isOffline
        ? c.lastLogout || 'Offline · Last disconnect logged'
        : `Connected · ${uptimeStr}`,
      ...(isOffline
        ? {}
        : {
            rxBytes: dlBytes,
            txBytes: ulBytes,
            downloadBytes: dlBytes,
            uploadBytes: ulBytes,
          }),
      lastSeenAt: nowIso,
    };
  });
}

