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
  OltConnectionMode,
  OltDevicePublic,
  OltVendor,
  OltWebProtocol,
  VsolOltStatusSnapshot,
  VsolOnuRecord,
} from '../src/types/portal';
import {
  createMikrotikSessionIndex,
  findMatchingCustomerForSession,
  findMatchingSessionForCustomer,
  formatDowntimeDuration,
  getOnuAllMacs,
  normalizeMacAddress,
  parseMikrotikSessionsPayload,
  parseNullableNumber,
  parseRouterOsTimestampIso,
  parseVsolOltOnuPayload,
  stripPppoeRealm,
} from '../src/utils/network.js';
import {
  buildRestRootUrl,
  pullMikrotikNativeSessions,
} from './mikrotikClient.js';
import {
  normalizeOltVendor,
  pollOltViaSnmp,
  sanitizeOltHostInput,
  validateOltHostTarget,
} from './oltSnmp.js';
import {
  buildOltWebOriginCandidates,
  normalizeOltWebProtocol,
  pollOltViaTelnetFallback,
  pollOltViaWebHttpFallback,
  requestOltHttpOrHttps,
} from './oltWebTelnet.js';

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
}

export interface StoredOltConfig {
  apiUrl: string;
  oltModel: string;
  username: string;
  password?: string;
  opticalEndpointPath: string;
  mode: 'api' | 'push';
  autoSyncEnabled: boolean;
  ingestSecret?: string;
  lastSyncAt?: string;
  lastError?: string;
  isDemoPreview?: boolean;
}

export interface StoredOltDevice {
  id: string;
  clientOwner: string;
  name: string;
  ipHost: string;
  vendor: OltVendor;
  snmpCommunity: string;
  snmpPort: number;
  snmpProfile: string;
  webTelnetUser: string;
  webPassword?: string;
  webProtocol?: OltWebProtocol;
  httpPort: number;
  httpsPort?: number;
  telnetPort?: number;
  enabled: boolean;
  mode: OltConnectionMode;
  opticalEndpointPath?: string;
  ponPortCount?: number;
  ponPorts?: string[];
  ingestSecret?: string;
  lastSyncAt?: string;
  lastError?: string;
  sysName?: string;
  sysDescr?: string;
  isDemoPreview?: boolean;
  createdAt: string;
  updatedAt: string;
}

export function parseOltPonPortCount(value: unknown): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined;
  const num = Number(value);
  if (!Number.isFinite(num)) return undefined;
  const rounded = Math.trunc(num);
  if (rounded < 1 || rounded > 64) return undefined;
  return rounded;
}

function inferOltPonSlotPrefix(ports: string[], snmpProfile?: string): string {
  for (const p of ports) {
    const m = /^([a-z]+\d+(?:\/\d+)*\/)\d+$/i.exec(String(p || '').trim());
    if (m) return m[1].toUpperCase();
  }
  return /gpon/i.test(String(snmpProfile || '')) ? 'GPON0/' : 'EPON0/';
}

function extractTrailingSlotNumber(portName: string): number | null {
  const m = /(\d+)$/.exec(String(portName || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function resolveOltPonPorts(
  device: Pick<StoredOltDevice, 'snmpProfile' | 'ponPortCount' | 'ponPorts'>,
  deviceOnus: VsolOnuRecord[] = []
): string[] {
  const portSet = new Set<string>();
  for (const p of device.ponPorts || []) {
    const clean = String(p || '').trim().toUpperCase();
    if (clean) portSet.add(clean);
  }
  for (const onu of deviceOnus) {
    const clean = String(onu.ponPort || '').trim().toUpperCase();
    if (clean) portSet.add(clean);
  }

  const existing = Array.from(portSet);
  const slotCount = parseOltPonPortCount(device.ponPortCount);
  if (slotCount) {
    const prefix = inferOltPonSlotPrefix(existing, device.snmpProfile);
    const coveredIndices = new Set<number>();
    for (const p of existing) {
      const idx = extractTrailingSlotNumber(p);
      if (idx !== null) coveredIndices.add(idx);
    }
    for (let i = 1; i <= slotCount; i += 1) {
      if (!coveredIndices.has(i)) {
        portSet.add(`${prefix}${i}`);
      }
    }
  }

  return Array.from(portSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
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

export function generateIngestToken(prefix: 'mk' | 'olt'): string {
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
  };
}

export function buildMikrotikPublicSnapshot(
  config: StoredMikrotikConfig | undefined,
  sessions: MikrotikSession[],
  runtime?: {
    syslogListening?: boolean;
    syslogError?: string | null;
    recentLogs?: MikrotikLiveLogItem[];
    persistedVia?: 'sheets' | 'env' | 'local';
    isServerless?: boolean;
    hasEnvConfig?: boolean;
  }
): MikrotikStatusSnapshot {
  const effective = resolveEffectiveMikrotikConfig(config);
  const hasEnv = runtime?.hasEnvConfig ?? hasAnyMikrotikEnvConfig();
  const hasPassword = Boolean(effective.password);
  const ingestSecret = effective.ingestSecret || '';
  const realTimePushEnabled = Boolean(effective.realTimePushEnabled);
  const syslogListening = Boolean(runtime?.syslogListening);
  const streamStatus: 'listening' | 'inactive' =
    realTimePushEnabled && (Boolean(ingestSecret) || syslogListening)
      ? 'listening'
      : 'inactive';

  return {
    configured: Boolean(effective.apiUrl || ingestSecret),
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
    sessions,
  };
}

export function resolveStoredOlts(
  legacyConfig: StoredOltConfig | undefined,
  olts: StoredOltDevice[] | undefined
): StoredOltDevice[] {
  if (Array.isArray(olts)) {
    return olts;
  }
  if (
    legacyConfig &&
    (legacyConfig.apiUrl || legacyConfig.ingestSecret || legacyConfig.oltModel)
  ) {
    let host = sanitizeOltHostInput(legacyConfig.apiUrl || '');
    let httpPort = 80;
    try {
      if (legacyConfig.apiUrl && /^https?:\/\//i.test(legacyConfig.apiUrl)) {
        const u = new URL(legacyConfig.apiUrl);
        host = u.hostname;
        httpPort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
      }
    } catch {
      // keep sanitized host
    }
    const vendor: OltVendor = normalizeOltVendor(legacyConfig.oltModel);
    const cleanedName = String(legacyConfig.oltModel || `${vendor} OLT`)
      .replace(new RegExp(`^(?:${vendor}\\s*·\\s*)+`, 'i'), '')
      .trim() || `${vendor} OLT`;
    const nowIso = legacyConfig.lastSyncAt || new Date().toISOString();
    return [
      {
        id: 'olt-primary',
        clientOwner: 'SpeedNet Rupsha',
        name: cleanedName,
        ipHost: host,
        vendor,
        snmpCommunity: 'public',
        snmpPort: 161,
        snmpProfile: 'v2c',
        webTelnetUser: legacyConfig.username || '',
        webPassword: legacyConfig.password || '',
        httpPort: Number.isFinite(httpPort) && httpPort > 0 ? httpPort : 80,
        enabled: legacyConfig.autoSyncEnabled !== false,
        mode: legacyConfig.mode === 'push' ? 'push' : 'api',
        opticalEndpointPath: legacyConfig.opticalEndpointPath || '/api/olt/onus',
        ingestSecret: legacyConfig.ingestSecret,
        lastSyncAt: legacyConfig.lastSyncAt,
        lastError: legacyConfig.lastError,
        isDemoPreview: legacyConfig.isDemoPreview,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];
  }
  return [];
}

export function buildOltDevicePublic(
  device: StoredOltDevice,
  allOnus: VsolOnuRecord[],
  isSingleDevice = false
): OltDevicePublic {
  const deviceOnus = allOnus.filter(
    (o) => o.oltId === device.id || (isSingleDevice && !o.oltId)
  );
  const ponPorts = resolveOltPonPorts(device, deviceOnus);
  const ponPortCount =
    parseOltPonPortCount(device.ponPortCount) ?? (ponPorts.length > 0 ? ponPorts.length : undefined);
  return {
    id: device.id,
    clientOwner: device.clientOwner || '',
    name: device.name,
    ipHost: device.ipHost,
    vendor: device.vendor,
    snmpCommunity: device.snmpCommunity || 'public',
    hasSnmpCommunity: Boolean(device.snmpCommunity),
    snmpPort: device.snmpPort || 161,
    snmpProfile: device.snmpProfile || 'v2c',
    webTelnetUser: device.webTelnetUser || '',
    hasWebPassword: Boolean(device.webPassword),
    webProtocol: normalizeOltWebProtocol(device.webProtocol),
    httpPort: device.httpPort || 80,
    httpsPort: device.httpsPort ?? null,
    telnetPort: device.telnetPort || 23,
    enabled: Boolean(device.enabled),
    mode: device.mode || 'snmp',
    opticalEndpointPath: device.opticalEndpointPath || '/api/olt/onus',
    ponPortCount,
    ponPorts: ponPorts.length > 0 ? ponPorts : undefined,
    ingestSecretPreview: maskSecretPreview(device.ingestSecret),
    ingestEndpoint: '/api/olt/ingest',
    lastSyncAt: device.lastSyncAt || null,
    lastError: device.lastError || null,
    sysName: device.sysName || null,
    sysDescr: device.sysDescr || null,
    onuCount: deviceOnus.length,
    isDemoPreview: Boolean(device.isDemoPreview),
    createdAt: device.createdAt,
    updatedAt: device.updatedAt,
  };
}

export function buildVsolOltPublicSnapshot(
  config: StoredOltConfig | undefined,
  onus: VsolOnuRecord[],
  olts?: StoredOltDevice[],
  options?: { allowPrivateLan?: boolean }
): VsolOltStatusSnapshot {
  const envUrl = String(process.env.VSOL_OLT_API_URL || '').trim();
  const envUser = String(process.env.VSOL_OLT_USERNAME || '').trim();
  const envPass = String(process.env.VSOL_OLT_PASSWORD || '').trim();
  const envSecret = String(process.env.VSOL_OLT_INGEST_SECRET || '').trim();

  const resolvedOlts = resolveStoredOlts(config, olts);
  const primary = resolvedOlts.find((d) => d.enabled) || resolvedOlts[0];

  const apiUrl = (primary ? buildOltHttpBaseUrl(primary) : config?.apiUrl) || envUrl;
  const username = primary?.webTelnetUser || config?.username || envUser;
  const hasPassword = Boolean(primary?.webPassword || config?.password || envPass);
  const ingestSecret = primary?.ingestSecret || config?.ingestSecret || envSecret;
  const latestSyncAt =
    resolvedOlts
      .map((d) => d.lastSyncAt)
      .filter((t): t is string => Boolean(t))
      .sort()
      .reverse()[0] ||
    config?.lastSyncAt ||
    null;
  const firstError =
    resolvedOlts.find((d) => d.enabled && d.lastError)?.lastError ||
    primary?.lastError ||
    config?.lastError ||
    null;

  return {
    configured: Boolean(resolvedOlts.length > 0 || apiUrl || ingestSecret),
    apiUrl,
    oltModel: primary ? `${primary.vendor} · ${primary.name}` : config?.oltModel || 'VSOL EPON V1600D',
    username,
    hasPassword,
    opticalEndpointPath: primary?.opticalEndpointPath || config?.opticalEndpointPath || '/api/olt/onus',
    mode: primary?.mode || config?.mode || 'snmp',
    autoSyncEnabled: primary ? primary.enabled : Boolean(config?.autoSyncEnabled),
    ingestSecretPreview: maskSecretPreview(ingestSecret),
    ingestEndpoint: '/api/olt/ingest',
    lastSyncAt: latestSyncAt,
    lastError: firstError,
    isDemoPreview: Boolean(primary?.isDemoPreview ?? config?.isDemoPreview),
    olts: resolvedOlts.map((d) => buildOltDevicePublic(d, onus, resolvedOlts.length === 1)),
    allowPrivateLan: options?.allowPrivateLan ?? true,
    onus,
  };
}

export function buildNetworkConnectionSummary(
  mikrotikConfig: StoredMikrotikConfig | undefined,
  oltConfig: StoredOltConfig | undefined,
  olts?: StoredOltDevice[],
  oltOnus: VsolOnuRecord[] = []
): NetworkConnectionSummary {
  const effectiveMk = resolveEffectiveMikrotikConfig(mikrotikConfig);
  const mkApiUrl = effectiveMk.apiUrl;
  const mkSecret = effectiveMk.ingestSecret || '';
  const resolvedOlts = resolveStoredOlts(oltConfig, olts);
  const enabledOlts = resolvedOlts.filter((o) => o.enabled);
  const primaryOlt = enabledOlts[0] || resolvedOlts[0];
  const oltApiUrl =
    primaryOlt?.ipHost || oltConfig?.apiUrl || String(process.env.VSOL_OLT_API_URL || '').trim();
  const oltSecret =
    primaryOlt?.ingestSecret ||
    oltConfig?.ingestSecret ||
    String(process.env.VSOL_OLT_INGEST_SECRET || '').trim();
  const lastOltSync =
    resolvedOlts
      .map((d) => d.lastSyncAt)
      .filter((t): t is string => Boolean(t))
      .sort()
      .reverse()[0] ||
    oltConfig?.lastSyncAt ||
    null;
  const oltLastError =
    enabledOlts.find((d) => d.lastError)?.lastError ||
    primaryOlt?.lastError ||
    oltConfig?.lastError ||
    null;

  const mkRealTime = Boolean(effectiveMk.realTimePushEnabled);

  const oltPortTargetList = enabledOlts.length > 0 ? enabledOlts : resolvedOlts;
  const resolvedPortSet = new Set<string>();
  const isSingleOlt = oltPortTargetList.length === 1;
  for (const olt of oltPortTargetList) {
    const devOnus = oltOnus.filter(
      (o) => o.oltId === olt.id || (isSingleOlt && !o.oltId)
    );
    for (const p of resolveOltPonPorts(olt, devOnus)) {
      resolvedPortSet.add(p);
    }
  }
  const oltPonPorts = Array.from(resolvedPortSet).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })
  );
  const oltPonPortCount =
    oltPonPorts.length > 0
      ? oltPonPorts.length
      : parseOltPonPortCount(primaryOlt?.ponPortCount);

  return {
    mikrotikConfigured: Boolean(mkApiUrl || mkSecret),
    mikrotikRouterName: effectiveMk.routerName || 'SpeedNet Core MikroTik',
    mikrotikMode: effectiveMk.mode || 'rest',
    mikrotikAutoSync: Boolean(effectiveMk.autoSyncEnabled),
    mikrotikRealTime: mkRealTime,
    mikrotikStreamStatus: mkRealTime && Boolean(mkSecret) ? 'listening' : 'inactive',
    mikrotikLastSyncAt: mikrotikConfig?.lastSyncAt || null,
    mikrotikLastPingMs: mikrotikConfig?.lastPingMs ?? null,
    mikrotikPollingSec: effectiveMk.pollingIntervalSec || 10,
    mikrotikLastError: mikrotikConfig?.lastError || null,
    mikrotikDemo: Boolean(mikrotikConfig?.isDemoPreview),
    oltConfigured: Boolean(resolvedOlts.length > 0 || oltApiUrl || oltSecret),
    oltModel:
      resolvedOlts.length > 1
        ? `${resolvedOlts.length} OLTs (${Array.from(new Set(resolvedOlts.map((o) => o.vendor))).join(', ')})`
        : primaryOlt
          ? `${primaryOlt.vendor} · ${primaryOlt.name}`
          : oltConfig?.oltModel || 'VSOL EPON V1600D',
    oltName: primaryOlt?.name,
    oltVendor: primaryOlt?.vendor,
    oltCount: resolvedOlts.length,
    oltEnabledCount: enabledOlts.length,
    ...(oltPonPortCount ? { oltPonPortCount } : {}),
    ...(oltPonPorts.length > 0 ? { oltPonPorts } : {}),
    oltMode: primaryOlt?.mode || oltConfig?.mode || 'snmp',
    oltAutoSync: enabledOlts.length > 0 || Boolean(oltConfig?.autoSyncEnabled),
    oltLastSyncAt: lastOltSync,
    oltLastError,
    oltDemo: Boolean(primaryOlt?.isDemoPreview ?? oltConfig?.isDemoPreview),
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
        if (Number.isFinite(dtSec) && dtSec >= 1 && dtSec <= 120) {
          const prevUl = prev.uploadBytes ?? prev.txBytes ?? null;
          const prevDl = prev.downloadBytes ?? prev.rxBytes ?? null;
          const curUl = s.uploadBytes ?? s.txBytes ?? null;
          const curDl = s.downloadBytes ?? s.rxBytes ?? null;
          if (prevUl !== null && curUl !== null && curUl >= prevUl) {
            uploadRateBps = Math.round(((curUl - prevUl) * 8) / dtSec);
          }
          if (prevDl !== null && curDl !== null && curDl >= prevDl) {
            downloadRateBps = Math.round(((curDl - prevDl) * 8) / dtSec);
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

export async function pullVsolOltOnus(config: {
  apiUrl: string;
  opticalEndpointPath: string;
  username: string;
  password: string;
  allowPrivateLan?: boolean;
}): Promise<{ ok: true; onus: VsolOnuRecord[] } | { ok: false; error: string }> {
  const validated = await validateExternalHardwareUrl(config.apiUrl, {
    allowPrivateLan: config.allowPrivateLan,
  });
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const baseOrigin = validated.url.toString().replace(/\/+$/, '');
  const cleanPath = String(config.opticalEndpointPath || '').trim();
  const targetUrl = cleanPath
    ? cleanPath.startsWith('/')
      ? `${baseOrigin}${cleanPath}`
      : `${baseOrigin}/${cleanPath}`
    : baseOrigin;

  const targetValidated = await validateExternalHardwareUrl(targetUrl, {
    allowPrivateLan: config.allowPrivateLan,
  });
  if (!targetValidated.ok) {
    return { ok: false, error: targetValidated.error };
  }

  const headers: Record<string, string> = {
    Accept: 'application/json, text/html;q=0.9',
  };
  if (config.username || config.password) {
    const creds = Buffer.from(`${config.username}:${config.password}`).toString('base64');
    headers.Authorization = `Basic ${creds}`;
  }

  try {
    const res = await requestOltHttpOrHttps({
      urlString: targetValidated.url.toString(),
      method: 'GET',
      headers,
      timeoutMs: 9000,
    });

    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        error: `OLT Web API HTTP ${res.status} — Endpoint Path এবং OLT ইউজার/পাসওয়ার্ড যাচাই করুন।`,
      };
    }

    const onus = parseVsolOltOnuPayload(res.body);
    return { ok: true, onus };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `OLT Web API সংযোগ ব্যর্থ: ${err.message}`
          : 'OLT-তে কানেক্ট করা যায়নি।',
    };
  }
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

export function buildDemoVsolOnus(customers: Customer[]): VsolOnuRecord[] {
  const baseCustomers = customers.slice(0, 10);
  const nowIso = new Date().toISOString();

  if (baseCustomers.length === 0) {
    return [
      {
        id: 'onu-demo-1',
        ponPort: 'EPON0/1',
        onuId: '1',
        onuName: 'Jakir-15011',
        macOrSn: 'E0:67:B3:11:22:33',
        status: 'Online',
        powerStatus: 'Power On',
        onuRxDbm: -19.45,
        oltRxDbm: -21.8,
        txPowerDbm: 2.1,
        distanceMeters: 420,
        oltToTjMeters: 365,
        tjNumber: 'TJ-01',
        tjDistanceMeters: 55,
        temperatureC: 41.2,
        uptime: '2d 14h 22m',
        lastLog: 'Online · Auth OK',
        downloadBytes: 1845493760,
        uploadBytes: 429916160,
        description: 'ID: 15011',
        custId: '15011',
        pppoeUsername: 'jakir_15011',
        lastUpdatedAt: nowIso,
      },
      {
        id: 'onu-demo-2',
        ponPort: 'EPON0/1',
        onuId: '2',
        onuName: 'Karim-15012',
        macOrSn: 'B4:A5:AC:44:55:66',
        status: 'Online',
        powerStatus: 'Power On',
        onuRxDbm: -25.85,
        oltRxDbm: -27.4,
        txPowerDbm: 1.9,
        distanceMeters: 1280,
        oltToTjMeters: 1140,
        tjNumber: 'TJ-02',
        tjDistanceMeters: 140,
        temperatureC: 44.5,
        uptime: '18h 05m',
        lastLog: 'Weak Rx warning (-25.85 dBm)',
        downloadBytes: 642252800,
        uploadBytes: 158334976,
        description: 'ID: 15012',
        custId: '15012',
        pppoeUsername: 'karim_15012',
        lastUpdatedAt: nowIso,
      },
      {
        id: 'onu-demo-3',
        ponPort: 'EPON0/2',
        onuId: '1',
        onuName: 'Salam-15013',
        macOrSn: '4C:5E:0C:77:88:99',
        status: 'LOS',
        powerStatus: 'LOS (No Optical)',
        onuRxDbm: -31.4,
        oltRxDbm: null,
        distanceMeters: 890,
        oltToTjMeters: 795,
        tjNumber: 'TJ-03',
        tjDistanceMeters: 95,
        lastLog: 'LOS · 2026-12-08 21:40',
        description: 'ID: 15013',
        custId: '15013',
        pppoeUsername: 'salam_15013',
        lastUpdatedAt: nowIso,
      },
      {
        id: 'onu-demo-4',
        ponPort: 'EPON0/2',
        onuId: '2',
        onuName: 'Hasan-15014',
        macOrSn: 'A4:2B:B0:22:33:44',
        status: 'Online',
        powerStatus: 'Power On',
        onuRxDbm: -21.1,
        oltRxDbm: -22.9,
        txPowerDbm: 2.25,
        distanceMeters: 865,
        oltToTjMeters: 795,
        tjNumber: 'TJ-03',
        tjDistanceMeters: 70,
        temperatureC: 40.8,
        uptime: '4d 06h 11m',
        lastLog: 'Online · Stable link',
        downloadBytes: 2450000000,
        uploadBytes: 512000000,
        description: 'ID: 15014',
        custId: '15014',
        pppoeUsername: 'hasan_15014',
        lastUpdatedAt: nowIso,
      },
      {
        id: 'onu-demo-5',
        ponPort: 'EPON0/3',
        onuId: '1',
        onuName: 'Rafiq-15015',
        macOrSn: 'D8:50:E6:55:66:77',
        status: 'DyingGasp',
        powerStatus: 'Power Off (DyingGasp)',
        onuRxDbm: null,
        oltRxDbm: null,
        distanceMeters: 710,
        oltToTjMeters: 630,
        tjNumber: 'TJ-04',
        tjDistanceMeters: 80,
        lastLog: 'DyingGasp · 2026-12-09 18:10',
        description: 'ID: 15015',
        custId: '15015',
        pppoeUsername: 'rafiq_15015',
        lastUpdatedAt: nowIso,
      },
      {
        id: 'onu-demo-6',
        ponPort: 'EPON0/4',
        onuId: '1',
        onuName: 'Mizan-15016',
        macOrSn: 'C0:25:E9:88:99:AA',
        status: 'Online',
        powerStatus: 'Power On',
        onuRxDbm: -28.9,
        oltRxDbm: -29.6,
        txPowerDbm: 1.65,
        distanceMeters: 1850,
        oltToTjMeters: 1685,
        tjNumber: 'TJ-05',
        tjDistanceMeters: 165,
        temperatureC: 46.1,
        uptime: '9h 42m',
        lastLog: 'Critical Rx alert (-28.90 dBm)',
        downloadBytes: 980000000,
        uploadBytes: 215000000,
        description: 'ID: 15016',
        custId: '15016',
        pppoeUsername: 'mizan_15016',
        lastUpdatedAt: nowIso,
      },
    ];
  }

  const sampleSignals = [-18.4, -20.15, -23.6, -26.2, -30.5, -19.8, -21.45, -25.3, -29.1, -18.9];
  const sampleLaser = [-20.2, -22.4, -25.1, -27.9, null, -21.7, -23.1, -26.8, -29.4, -20.8];
  const sampleDistances = [245, 480, 760, 1280, 910, 355, 620, 1540, 1790, 410];
  const sampleTjDistances = [45, 70, 95, 130, 85, 55, 75, 145, 160, 60];

  return baseCustomers.map((c, idx) => {
    const isLos = idx % 5 === 4;
    const isDying = !isLos && (c.status === 'Disabled' || idx % 7 === 6);
    const status = isLos ? 'LOS' : isDying ? 'DyingGasp' : 'Online';
    const hexIdx = (16 + idx).toString(16).toUpperCase().padStart(2, '0');
    const ponNum = (idx % 4) + 1;
    const uptimeStr = `${(idx % 4) + 1}d ${(idx * 3 + 5) % 24}h ${(idx * 11 + 12) % 60}m`;
    const dlBytes = (idx + 1) * 425_000_000;
    const ulBytes = (idx + 1) * 95_000_000;
      const totalDist = sampleDistances[idx % sampleDistances.length];
      const dropDist = c.tjDistanceMeters ?? sampleTjDistances[idx % sampleTjDistances.length];
      const trunkDist =
        c.oltToTjMeters ?? (totalDist >= dropDist ? totalDist - dropDist : Math.round(totalDist * 0.85));
      return {
      id: `onu-demo-${idx + 1}`,
      ponPort: `EPON0/${ponNum}`,
      onuId: String(Math.floor(idx / 4) + 1),
      onuName: `${c.name.split(' ')[0]}-${c.custId}`,
      macOrSn: c.onuMac ? normalizeMacAddress(c.onuMac) : `E0:67:B3:10:20:${hexIdx}`,
      status,
      powerStatus:
        status === 'Online'
          ? 'Power On'
          : status === 'DyingGasp'
            ? 'Power Off (DyingGasp)'
            : 'LOS (No Optical)',
      onuRxDbm: isDying ? null : sampleSignals[idx % sampleSignals.length],
      oltRxDbm: isDying ? null : sampleLaser[idx % sampleLaser.length],
      txPowerDbm: status === 'Online' ? Number((1.8 + (idx % 3) * 0.25).toFixed(2)) : null,
      distanceMeters: c.oltToTjMeters !== undefined && c.tjDistanceMeters !== undefined ? c.oltToTjMeters + c.tjDistanceMeters : totalDist,
      oltToTjMeters: trunkDist,
      tjNumber: c.tjNumber || `TJ-0${ponNum}`,
      tjDistanceMeters: dropDist,
      temperatureC: status === 'Online' ? Number((39.5 + idx * 0.9).toFixed(1)) : null,
      ...(status === 'Online'
        ? {
            uptime: uptimeStr,
            downloadBytes: dlBytes,
            uploadBytes: ulBytes,
            lastLog: `Online · ${uptimeStr}`,
          }
        : {
            lastLog:
              c.lastLogout ||
              (status === 'DyingGasp' ? 'DyingGasp · Power off' : 'LOS · Fiber link down'),
          }),
      description: `${c.custId} · ${c.name}`,
      custId: c.custId,
      pppoeUsername: c.pppoeUsername || c.custId,
      lastUpdatedAt: nowIso,
    };
  });
}

/**
 * Merges incoming live VSOL OLT ONU snapshots with previously stored ONU metadata so
 * live optical polling/ingest never erases user-tagged TJ boxes, fiber distances, or
 * manual customer/PPPoE bindings when the OLT API does not supply them.
 */
export function mergeIncomingVsolOnus(
  existingOnus: VsolOnuRecord[] | undefined,
  incomingOnus: VsolOnuRecord[],
  targetOltId?: string
): VsolOnuRecord[] {
  const prevList = Array.isArray(existingOnus) ? existingOnus : [];
  const otherOltOnus = targetOltId
    ? prevList.filter((o) => o.oltId && o.oltId !== targetOltId)
    : [];
  const relevantPrev = targetOltId
    ? prevList.filter((o) => !o.oltId || o.oltId === targetOltId)
    : prevList;

  if (relevantPrev.length === 0) {
    return [
      ...otherOltOnus,
      ...incomingOnus.map((inc) => ({
        ...inc,
        lastKnownOnuRxDbm:
          inc.onuRxDbm !== null && inc.onuRxDbm !== undefined
            ? inc.onuRxDbm
            : inc.lastKnownOnuRxDbm ?? null,
      })),
    ];
  }

  const prevByMac = new Map<string, VsolOnuRecord>();
  const prevByPortOnu = new Map<string, VsolOnuRecord>();
  const prevById = new Map<string, VsolOnuRecord>();

  for (const prev of relevantPrev) {
    prevById.set(prev.id, prev);
    const mac = normalizeMacAddress(prev.macOrSn);
    if (mac && !mac.startsWith('ONU-')) {
      prevByMac.set(mac, prev);
    }
    const portKey = `${prev.ponPort.trim().toLowerCase()}::${prev.onuId.trim().toLowerCase()}`;
    prevByPortOnu.set(portKey, prev);
  }

  const mergedCurrent = incomingOnus.map((inc) => {
    const mac = normalizeMacAddress(inc.macOrSn);
    const portKey = `${inc.ponPort.trim().toLowerCase()}::${inc.onuId.trim().toLowerCase()}`;
    const prev =
      (mac && !mac.startsWith('ONU-') ? prevByMac.get(mac) : undefined) ||
      prevByPortOnu.get(portKey) ||
      prevById.get(inc.id);
    if (!prev) {
      return {
        ...inc,
        lastKnownOnuRxDbm:
          inc.onuRxDbm !== null && inc.onuRxDbm !== undefined
            ? inc.onuRxDbm
            : inc.lastKnownOnuRxDbm ?? null,
      };
    }

    const lastKnownOnuRxDbm =
      inc.onuRxDbm !== null && inc.onuRxDbm !== undefined
        ? inc.onuRxDbm
        : inc.lastKnownOnuRxDbm !== null && inc.lastKnownOnuRxDbm !== undefined
          ? inc.lastKnownOnuRxDbm
          : prev.onuRxDbm !== null && prev.onuRxDbm !== undefined
            ? prev.onuRxDbm
            : prev.lastKnownOnuRxDbm ?? null;

    return {
      ...inc,
      id: prev.id || inc.id,
      oltId: inc.oltId || prev.oltId,
      oltName: inc.oltName || prev.oltName,
      vendor: inc.vendor || prev.vendor,
      clientOwner: inc.clientOwner || prev.clientOwner,
      onuName: inc.onuName || prev.onuName,
      description: inc.description || prev.description,
      custId: inc.custId || prev.custId,
      pppoeUsername: inc.pppoeUsername || prev.pppoeUsername,
      tjNumber: inc.tjNumber || prev.tjNumber,
      lastKnownOnuRxDbm,
      oltToTjMeters:
        inc.oltToTjMeters !== undefined && inc.oltToTjMeters !== null
          ? inc.oltToTjMeters
          : prev.oltToTjMeters,
      tjDistanceMeters:
        inc.tjDistanceMeters !== undefined && inc.tjDistanceMeters !== null
          ? inc.tjDistanceMeters
          : prev.tjDistanceMeters,
      distanceMeters:
        inc.distanceMeters !== undefined && inc.distanceMeters !== null
          ? inc.distanceMeters
          : prev.distanceMeters,
    };
  });

  return [...otherOltOnus, ...mergedCurrent];
}

export function buildOltHttpBaseUrl(device: StoredOltDevice): string {
  const host = sanitizeOltHostInput(device.ipHost);
  if (!host) return '';
  const candidates = buildOltWebOriginCandidates({
    host,
    webProtocol: device.webProtocol,
    httpPort: device.httpPort,
    httpsPort: device.httpsPort,
  });
  return candidates[0]?.origin || '';
}

export async function pollStoredOltDevice(
  device: StoredOltDevice,
  options?: { allowPrivateLan?: boolean }
): Promise<
  | { ok: true; onus: VsolOnuRecord[]; ponPorts?: string[]; sysName?: string; sysDescr?: string }
  | { ok: false; error: string }
> {
  const stampOnus = (rows: VsolOnuRecord[]): VsolOnuRecord[] =>
    rows.map((r) => ({
      ...r,
      oltId: device.id,
      oltName: device.name,
      vendor: device.vendor,
      ...(device.clientOwner ? { clientOwner: device.clientOwner } : {}),
    }));

  if (device.mode === 'push') {
    return {
      ok: false,
      error: `${device.name} Push মোডে আছে — Collector Push বা JSON/HTML Import ব্যবহার করুন।`,
    };
  }

  const runTelnetAcrossPorts = async (candidatePorts: Array<number | undefined>) => {
    if (!device.webTelnetUser?.trim()) return null;
    const uniquePorts = Array.from(
      new Set(
        candidatePorts.filter(
          (p): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1 && p <= 65535
        )
      )
    );
    const errors: string[] = [];
    for (const tPort of uniquePorts) {
      const telRes = await pollOltViaTelnetFallback({
        host: sanitizeOltHostInput(device.ipHost),
        port: tPort,
        vendor: device.vendor,
        username: device.webTelnetUser || '',
        password: device.webPassword || '',
      });
      if (telRes.ok) {
        return { ok: true as const, onus: telRes.onus, portUsed: telRes.portUsed };
      }
      errors.push(telRes.error);
    }
    return errors.length > 0 ? { ok: false as const, error: errors.join(' · ') } : null;
  };

  if (device.mode === 'api') {
    const hostCheck = await validateOltHostTarget(device.ipHost, options);
    if (!hostCheck.ok) return hostCheck;
    const origins = buildOltWebOriginCandidates({
      host: hostCheck.host,
      webProtocol: device.webProtocol,
      httpPort: device.httpPort,
      httpsPort: device.httpsPort,
    });
    if (origins.length === 0) {
      return { ok: false, error: `${device.name}-এর IP/Host সেট করা নেই।` };
    }

    const apiErrors: string[] = [];
    for (const orig of origins) {
      const res = await pullVsolOltOnus({
        apiUrl: orig.origin,
        opticalEndpointPath: device.opticalEndpointPath || '/api/olt/onus',
        username: device.webTelnetUser || '',
        password: device.webPassword || '',
        allowPrivateLan: options?.allowPrivateLan,
      });
      if (res.ok && res.onus.length > 0) {
        return { ok: true, onus: stampOnus(res.onus) };
      }
      if (!res.ok) apiErrors.push(res.error);
    }

    const webRes = await pollOltViaWebHttpFallback({
      host: hostCheck.host,
      webProtocol: device.webProtocol,
      httpPort: Number(device.httpPort) || 80,
      httpsPort: device.httpsPort ?? null,
      vendor: device.vendor,
      username: device.webTelnetUser || '',
      password: device.webPassword || '',
      customPath: device.opticalEndpointPath,
    });
    if (webRes.ok) {
      return {
        ok: true,
        sysName: device.name,
        sysDescr: `${device.vendor} Web (${webRes.matchedUrl})`,
        onus: stampOnus(webRes.onus),
      };
    }

    // If web port spoke Telnet CLI OR custom telnetPort is set, fall back to Telnet
    if (webRes.detectedTelnetPort || (device.telnetPort && device.telnetPort !== 23)) {
      const telnetRes = await runTelnetAcrossPorts([
        webRes.detectedTelnetPort,
        device.telnetPort || 23,
      ]);
      if (telnetRes?.ok) {
        return {
          ok: true,
          sysName: device.name,
          sysDescr: `${device.vendor} Telnet CLI (:${telnetRes.portUsed})`,
          onus: stampOnus(telnetRes.onus),
        };
      }
    }

    return {
      ok: false,
      error: [apiErrors[0], webRes.error].filter(Boolean).join(' | '),
    };
  }

  // Primary SNMP mode (tries SNMP v2c + automatic v1 fallback)
  const snmpRes = await pollOltViaSnmp(
    {
      id: device.id,
      name: device.name,
      clientOwner: device.clientOwner,
      ipHost: device.ipHost,
      vendor: device.vendor,
      snmpCommunity: device.snmpCommunity || 'public',
      snmpPort: Number(device.snmpPort) || 161,
      snmpProfile: device.snmpProfile || 'v2c',
    },
    options
  );
  if (snmpRes.ok && snmpRes.onus.length > 0) {
    return {
      ok: true,
      sysName: snmpRes.sysName,
      sysDescr: snmpRes.sysDescr,
      onus: stampOnus(snmpRes.onus),
      ponPorts: snmpRes.ponPorts,
    };
  }

  // When SNMP timed out OR returned 0 vendor-OID ONUs, automatically try HTTP/HTTPS Web Panel & Telnet CLI
  const hostCheck = await validateOltHostTarget(device.ipHost, options);
  if (hostCheck.ok) {
    const httpRes = await pollOltViaWebHttpFallback({
      host: hostCheck.host,
      webProtocol: device.webProtocol,
      httpPort: Number(device.httpPort) || 80,
      httpsPort: device.httpsPort ?? null,
      vendor: device.vendor,
      username: device.webTelnetUser || '',
      password: device.webPassword || '',
      customPath: device.opticalEndpointPath,
    });
    if (httpRes.ok) {
      return {
        ok: true,
        sysName: snmpRes.ok ? snmpRes.sysName : device.name,
        sysDescr: `${device.vendor} Web Fallback (${httpRes.matchedUrl})`,
        onus: stampOnus(httpRes.onus),
        ...(snmpRes.ok && snmpRes.ponPorts.length > 0 ? { ponPorts: snmpRes.ponPorts } : {}),
      };
    }

    // Prefer detected Telnet port (e.g. forwarded CLI port like 6363) and configured telnetPort before generic :23
    const telnetPortQueue = httpRes.detectedTelnetPort
      ? [httpRes.detectedTelnetPort, ...(device.telnetPort && device.telnetPort !== 23 ? [device.telnetPort] : [])]
      : [device.telnetPort || 23];

    const telnetRes = await runTelnetAcrossPorts(telnetPortQueue);
    if (telnetRes?.ok) {
      return {
        ok: true,
        sysName: snmpRes.ok ? snmpRes.sysName : device.name,
        sysDescr: `${device.vendor} Telnet CLI (:${telnetRes.portUsed})`,
        onus: stampOnus(telnetRes.onus),
        ...(snmpRes.ok && snmpRes.ponPorts.length > 0 ? { ponPorts: snmpRes.ponPorts } : {}),
      };
    }

    if (snmpRes.ok) {
      return {
        ok: true,
        sysName: snmpRes.sysName,
        sysDescr: snmpRes.sysDescr,
        onus: stampOnus(snmpRes.onus),
        ponPorts: snmpRes.ponPorts,
      };
    }

    const extraNotes = [httpRes.error, telnetRes?.error].filter(Boolean).join(' · ');
    return {
      ok: false,
      error: `${snmpRes.error}${extraNotes ? ` | ${extraNotes}` : ''}`,
    };
  }

  return snmpRes;
}

/**
 * Matches OLT ONU MAC addresses (and learned FDB client MACs) against MikroTik PPPoE
 * caller-id values, binding live optical data directly to each PPPoE ID and Customer.
 */
export function correlateOltOnusWithMikrotikAndCustomers(params: {
  onus: VsolOnuRecord[];
  mikrotikSessions: MikrotikSession[];
  customers: Customer[];
}): {
  onus: VsolOnuRecord[];
  matchedPppoeCount: number;
  customersChanged: boolean;
} {
  const { onus, mikrotikSessions, customers } = params;
  if (onus.length === 0) {
    return { onus, matchedPppoeCount: 0, customersChanged: false };
  }

  const sessionByMac = new Map<string, MikrotikSession>();
  const sessionByUser = new Map<string, MikrotikSession>();
  for (const s of mikrotikSessions) {
    if (s.username?.trim()) {
      sessionByUser.set(s.username.trim().toLowerCase(), s);
    }
    if (s.callerId) {
      sessionByMac.set(normalizeMacAddress(s.callerId), s);
    }
  }

  const customerByPppoe = new Map<string, Customer>();
  const customerByCustId = new Map<string, Customer>();
  const customerByMac = new Map<string, Customer>();
  for (const c of customers) {
    if (c.pppoeUsername?.trim()) {
      customerByPppoe.set(c.pppoeUsername.trim().toLowerCase(), c);
    }
    if (c.custId?.trim()) {
      customerByCustId.set(c.custId.trim().toLowerCase(), c);
    }
    if (c.onuMac?.trim()) {
      customerByMac.set(normalizeMacAddress(c.onuMac), c);
    }
  }

  let matchedPppoeCount = 0;
  let customersChanged = false;
  const nowIso = new Date().toISOString();

  const updatedOnus = onus.map((onu) => {
    const macs = getOnuAllMacs(onu);
    let matchedMac = '';
    let matchedCustomer: Customer | undefined;
    let matchedSession: MikrotikSession | undefined;

    // 1. Direct Google Sheet ONU MAC correlation (exact customer.onuMac match takes priority)
    for (const m of macs) {
      const c = customerByMac.get(m);
      if (c) {
        matchedCustomer = c;
        matchedMac = m;
        break;
      }
    }

    // 2. MikroTik caller-id MAC correlation -> PPPoE ID
    for (const m of macs) {
      const s = sessionByMac.get(m);
      if (s) {
        matchedSession = s;
        if (!matchedMac) matchedMac = m;
        break;
      }
    }

    // 3. Cross-fill Customer <-> MikroTik Session and fallback by PPPoE / Cust ID
    if (matchedCustomer) {
      if (!matchedSession) {
        matchedSession = findMatchingSessionForCustomer(matchedCustomer, mikrotikSessions);
      }
    } else if (matchedSession) {
      matchedCustomer =
        findMatchingCustomerForSession(matchedSession, customers) ||
        (matchedMac ? customerByMac.get(matchedMac) : undefined);
    } else {
      const onuPppoeKey = onu.pppoeUsername?.trim().toLowerCase() || '';
      const onuCustKey = onu.custId?.trim().toLowerCase() || '';
      if (onuPppoeKey) {
        matchedCustomer =
          customerByPppoe.get(onuPppoeKey) ||
          customerByCustId.get(onuPppoeKey) ||
          findMatchingCustomerForSession(
            { id: onu.id, username: onu.pppoeUsername || '', online: onu.status === 'Online' },
            customers
          );
      }
      if (!matchedCustomer && onuCustKey) {
        matchedCustomer = customerByCustId.get(onuCustKey);
      }
      if (matchedCustomer) {
        matchedSession = findMatchingSessionForCustomer(matchedCustomer, mikrotikSessions);
      } else if (onuPppoeKey || onuCustKey) {
        const lookupKey = onuPppoeKey || onuCustKey;
        matchedSession =
          sessionByUser.get(lookupKey) ||
          mikrotikSessions.find(
            (s) => stripPppoeRealm(s.username) === stripPppoeRealm(lookupKey)
          );
      }
    }

    const effectivePppoe =
      matchedSession?.username || matchedCustomer?.pppoeUsername || onu.pppoeUsername;
    const effectiveCustId = matchedCustomer?.custId || onu.custId;
    if (effectivePppoe) {
      matchedPppoeCount += 1;
    }

    // Auto-update customer ONU MAC & PPPoE ID when matched live via MikroTik / OLT
    if (matchedCustomer) {
      const realOnuMac =
        onu.macOrSn && !/^onu-/i.test(onu.macOrSn) ? normalizeMacAddress(onu.macOrSn) : matchedMac;
      if (realOnuMac && matchedCustomer.onuMac !== realOnuMac) {
        matchedCustomer.onuMac = realOnuMac;
        matchedCustomer.updatedAt = nowIso;
        customersChanged = true;
      }
      if (!matchedCustomer.pppoeUsername && matchedSession?.username) {
        matchedCustomer.pppoeUsername = matchedSession.username;
        matchedCustomer.updatedAt = nowIso;
        customersChanged = true;
      }
    }

    if (
      effectivePppoe === onu.pppoeUsername &&
      effectiveCustId === onu.custId
    ) {
      return onu;
    }

    return {
      ...onu,
      ...(effectivePppoe ? { pppoeUsername: effectivePppoe } : {}),
      ...(effectiveCustId ? { custId: effectiveCustId } : {}),
    };
  });

  return { onus: updatedOnus, matchedPppoeCount, customersChanged };
}
