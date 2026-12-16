import type {
  Customer,
  CustomerStatus,
  MikrotikSession,
} from '../types/portal';
import { getEffectiveCustomerStatus } from './billing.js';
import { formatTjLabel } from './pon.js';

export type SignalHealthLevel = 'good' | 'weak' | 'critical' | 'high' | 'unknown';

export interface SignalHealthInfo {
  level: SignalHealthLevel;
  label: string;
  labelBn: string;
}

export interface CustomerNetworkTelemetry {
  online: boolean | null;
  pppoeUsername?: string;
  profile?: string;
  accountStatus?: CustomerStatus;
  mikrotikDisabled?: boolean;
  uptime?: string;
  downtime?: string;
  offlineSince?: string;
  ipAddress?: string;
  callerId?: string;
  onuMac?: string;
  tjNumber?: string;
  tjDistanceMeters?: number | null;
  uploadBytes: number | null;
  downloadBytes: number | null;
  uploadRateBps: number | null;
  downloadRateBps: number | null;
  lastLog?: string;
  signalHealth: SignalHealthInfo;
  hasMikrotikMatch: boolean;
}

export function normalizeMacAddress(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-F0-9]/g, '');
  if (cleaned.length !== 12) return String(raw || '').trim().toUpperCase();
  return cleaned.match(/.{1,2}/g)?.join(':') || cleaned;
}

export function parseNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  const str = String(val)
    .replace(/dBm|dbm|meters?|meter|m\b|km\b|°C/gi, '')
    .trim();
  if (!str || str === '--' || str === 'N/A' || str === '-') return null;
  const num = Number(str);
  return Number.isFinite(num) ? num : null;
}

export function classifyOpticalSignal(rxDbm: number | null | undefined): SignalHealthInfo {
  if (rxDbm === null || rxDbm === undefined || !Number.isFinite(rxDbm)) {
    return { level: 'unknown', label: 'No Signal', labelBn: 'সিগন্যাল নেই' };
  }
  if (rxDbm > -8) {
    return { level: 'high', label: 'Too High', labelBn: 'অতিরিক্ত পাওয়ার' };
  }
  if (rxDbm >= -24.9) {
    return { level: 'good', label: 'Good', labelBn: 'ভালো সিগন্যাল' };
  }
  if (rxDbm >= -27.9) {
    return { level: 'weak', label: 'Weak', labelBn: 'দুর্বল সিগন্যাল' };
  }
  return { level: 'critical', label: 'Critical / LOS', labelBn: 'খুবই কম (LOS)' };
}

export function formatDbm(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toFixed(2)} dBm`;
}

export function formatDistanceMeters(meters: number | null | undefined): string {
  if (meters === null || meters === undefined || !Number.isFinite(meters) || meters < 0) {
    return '—';
  }
  const rounded = Math.round(meters);
  if (rounded >= 1000) {
    const km = (rounded / 1000).toFixed(2);
    return `${rounded.toLocaleString('en-US')} m (${km} km)`;
  }
  return `${rounded} m`;
}

export function formatBytesCompact(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function normalizeToken(val: string | undefined): string {
  return String(val || '').trim().toLowerCase();
}

export function stripPppoeRealm(val: string | undefined): string {
  const token = normalizeToken(val);
  if (!token) return '';
  const atIdx = token.indexOf('@');
  return atIdx > 0 ? token.slice(0, atIdx) : token;
}

const ROUTEROS_MONTH_MAP: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/**
 * Parses ISO dates as well as RouterOS `last-logged-out` timestamps such as
 * "dec/10/2026 14:10:05" or "dec/10 14:10:05".
 */
export function parseRouterOsTimestampIso(raw: string | undefined, nowMs = Date.now()): string | undefined {
  const s = String(raw || '').trim();
  if (!s) return undefined;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
  }
  const rosMatch = /^([a-z]{3})\/(\d{1,2})(?:\/(\d{4}))?\s+(\d{1,2}):(\d{2}):(\d{2})$/i.exec(s);
  if (rosMatch) {
    const mon = ROUTEROS_MONTH_MAP[rosMatch[1].toLowerCase()];
    if (mon === undefined) return undefined;
    const day = Number(rosMatch[2]);
    const nowDate = new Date(nowMs);
    const year = rosMatch[3] ? Number(rosMatch[3]) : nowDate.getFullYear();
    const hour = Number(rosMatch[4]);
    const min = Number(rosMatch[5]);
    const sec = Number(rosMatch[6]);
    const parsed = new Date(year, mon, day, hour, min, sec);
    if (!rosMatch[3] && parsed.getTime() > nowMs + 86_400_000) {
      parsed.setFullYear(year - 1);
    }
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

export function formatDowntimeDuration(
  offlineSinceIso?: string | null,
  fallbackTimestampText?: string | null,
  nowMs = Date.now()
): string | undefined {
  const resolvedIso =
    (offlineSinceIso && Number.isFinite(Date.parse(offlineSinceIso)) ? offlineSinceIso : undefined) ||
    parseRouterOsTimestampIso(fallbackTimestampText || undefined, nowMs);
  if (!resolvedIso) return undefined;
  const startMs = Date.parse(resolvedIso);
  if (!Number.isFinite(startMs) || startMs > nowMs + 5000) return undefined;
  const totalSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m ${secs}s`;
}

export function formatBpsRate(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps) || bps <= 0) return '';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  if (bps >= 1_000) return `${Math.round(bps / 1_000)} Kbps`;
  return `${Math.round(bps)} bps`;
}

export function formatCombinedBpsRate(
  uploadBps: number | null | undefined,
  downloadBps: number | null | undefined
): string {
  if (uploadBps == null && downloadBps == null) return '';
  return formatBpsRate((uploadBps ?? 0) + (downloadBps ?? 0));
}

/**
 * Checks whether a MikroTik PPPoE username (e.g. "bakkar15000@sp" or "15000") matches
 * a portal Customer's pppoeUsername or custId ("15000").
 */
function scoreCustomerIdentityMatch(
  candidateUser: string | undefined,
  candidateMac: string | undefined,
  customer: Pick<Customer, 'custId' | 'pppoeUsername' | 'onuMac'>
): number {
  const userFull = normalizeToken(candidateUser);
  const userBase = stripPppoeRealm(candidateUser);
  const macToken = candidateMac ? normalizeMacAddress(candidateMac) : '';

  const custPppoeFull = normalizeToken(customer.pppoeUsername);
  const custPppoeBase = stripPppoeRealm(customer.pppoeUsername);
  const custIdFull = normalizeToken(customer.custId);
  const custIdBase = stripPppoeRealm(customer.custId);
  const custMac = customer.onuMac ? normalizeMacAddress(customer.onuMac) : '';

  if (custPppoeFull && userFull && custPppoeFull === userFull) return 100;
  if (custIdFull && userFull && custIdFull === userFull) return 95;
  if (custPppoeBase && userBase && custPppoeBase === userBase) return 90;
  if (custIdBase && userBase && custIdBase === userBase) return 85;
  if (custMac && macToken && custMac === macToken) return 80;

  // Embedded suffix/ID match: e.g. PPPoE "bakkar15000@sp" (base "bakkar15000") matches Cust ID "15000"
  if (custIdFull.length >= 3 && userBase && userBase !== custIdFull) {
    const idx = userBase.lastIndexOf(custIdFull);
    if (idx > 0 && idx + custIdFull.length === userBase.length) {
      const charBefore = userBase[idx - 1];
      if (!/[0-9]/.test(charBefore)) {
        return 60;
      }
    }
  }
  return 0;
}

export function findMatchingCustomerForSession(
  session: MikrotikSession,
  customers: Customer[]
): Customer | undefined {
  let bestCustomer: Customer | undefined;
  let bestScore = 0;
  let tie = false;

  for (const c of customers) {
    const score = scoreCustomerIdentityMatch(session.username, session.callerId, c);
    if (score > bestScore) {
      bestScore = score;
      bestCustomer = c;
      tie = false;
    } else if (score > 0 && score === bestScore) {
      tie = true;
    }
  }

  // Allow fuzzy suffix ties ONLY when unique (exact/MAC matches are still unambiguous above 80)
  if (bestScore > 0 && bestScore < 80 && tie) {
    return undefined;
  }
  return bestCustomer;
}

export interface MikrotikSessionIndex {
  sessions: MikrotikSession[];
  byExactUser: Map<string, MikrotikSession>;
  byBaseUser: Map<string, MikrotikSession>;
  byMac: Map<string, MikrotikSession>;
  bySuffixUser: Map<string, MikrotikSession>;
}

export function createMikrotikSessionIndex(sessions: MikrotikSession[]): MikrotikSessionIndex {
  const byExactUser = new Map<string, MikrotikSession>();
  const byBaseUser = new Map<string, MikrotikSession>();
  const byMac = new Map<string, MikrotikSession>();
  const bySuffixUser = new Map<string, MikrotikSession>();

  for (const s of sessions) {
    const userFull = normalizeToken(s.username);
    const userBase = stripPppoeRealm(s.username);
    const macToken = s.callerId ? normalizeMacAddress(s.callerId) : '';

    if (userFull && !byExactUser.has(userFull)) {
      byExactUser.set(userFull, s);
    }
    if (userBase && !byBaseUser.has(userBase)) {
      byBaseUser.set(userBase, s);
    }
    if (macToken && !byMac.has(macToken)) {
      byMac.set(macToken, s);
    }
    if (userBase && userBase.length > 3) {
      for (let i = 1; i <= userBase.length - 3; i += 1) {
        if (!/[0-9]/.test(userBase[i - 1])) {
          const suffix = userBase.slice(i);
          if (!bySuffixUser.has(suffix)) {
            bySuffixUser.set(suffix, s);
          }
        }
      }
    }
  }

  return { sessions, byExactUser, byBaseUser, byMac, bySuffixUser };
}

export function findMatchingSessionForCustomer(
  customer: Pick<Customer, 'custId' | 'pppoeUsername' | 'onuMac'>,
  mikrotikSessions: MikrotikSession[],
  sessionIndex?: MikrotikSessionIndex
): MikrotikSession | undefined {
  if (sessionIndex) {
    if (sessionIndex.sessions.length === 0) return undefined;
    const custPppoeFull = normalizeToken(customer.pppoeUsername);
    if (custPppoeFull) {
      const m100 = sessionIndex.byExactUser.get(custPppoeFull);
      if (m100) return m100;
    }
    const custIdFull = normalizeToken(customer.custId);
    if (custIdFull) {
      const m95 = sessionIndex.byExactUser.get(custIdFull);
      if (m95) return m95;
    }
    const custPppoeBase = stripPppoeRealm(customer.pppoeUsername);
    if (custPppoeBase) {
      const m90 = sessionIndex.byBaseUser.get(custPppoeBase);
      if (m90) return m90;
    }
    const custIdBase = stripPppoeRealm(customer.custId);
    if (custIdBase) {
      const m85 = sessionIndex.byBaseUser.get(custIdBase);
      if (m85) return m85;
    }
    const custMac = customer.onuMac ? normalizeMacAddress(customer.onuMac) : '';
    if (custMac) {
      const m80 = sessionIndex.byMac.get(custMac);
      if (m80) return m80;
    }
    if (custIdFull.length >= 3) {
      const m60 = sessionIndex.bySuffixUser.get(custIdFull);
      if (m60 && stripPppoeRealm(m60.username) !== custIdFull) {
        return m60;
      }
    }
    return undefined;
  }

  let bestSession: MikrotikSession | undefined;
  let bestScore = 0;
  for (const s of mikrotikSessions) {
    const score = scoreCustomerIdentityMatch(s.username, s.callerId, customer);
    if (score > bestScore) {
      bestScore = score;
      bestSession = s;
    }
  }
  return bestSession;
}

export type PortalMikrotikConnectionState = 'online' | 'offline' | 'not-synced' | 'unlinked';

export interface PortalMikrotikCustomerRow {
  customer: Customer;
  session?: MikrotikSession;
  connectionState: PortalMikrotikConnectionState;
}

export function buildPortalMikrotikCustomerRows(
  customers: Customer[],
  mikrotikSessions: MikrotikSession[],
  hasSuccessfulSync: boolean
): PortalMikrotikCustomerRow[] {
  const sessionIndex = createMikrotikSessionIndex(mikrotikSessions);

  return customers.map((customer) => {
    const session = findMatchingSessionForCustomer(customer, mikrotikSessions, sessionIndex);
    const connectionState: PortalMikrotikConnectionState = session
      ? session.online
        ? 'online'
        : 'offline'
      : customer.pppoeUsername?.trim()
        ? hasSuccessfulSync
          ? 'offline'
          : 'not-synced'
        : 'unlinked';

    return { customer, session, connectionState };
  });
}

export function getCustomerNetworkTelemetry(
  customer: Customer,
  mikrotikSessions: MikrotikSession[],
  sessionIndex?: MikrotikSessionIndex
): CustomerNetworkTelemetry {
  const matchedSession = findMatchingSessionForCustomer(customer, mikrotikSessions, sessionIndex);
  const hasMikrotikData = mikrotikSessions.length > 0;
  const online = matchedSession
    ? Boolean(matchedSession.online)
    : hasMikrotikData
      ? false
      : null;

  const uploadBytes = matchedSession?.uploadBytes ?? matchedSession?.txBytes ?? null;
  const downloadBytes = matchedSession?.downloadBytes ?? matchedSession?.rxBytes ?? null;
  const uploadRateBps = matchedSession?.uploadRateBps ?? null;
  const downloadRateBps = matchedSession?.downloadRateBps ?? null;
  const downtime =
    matchedSession && !matchedSession.online
      ? matchedSession.downtime ||
        formatDowntimeDuration(matchedSession.offlineSince, matchedSession.lastLog || customer.lastLogout)
      : undefined;
  const lastLog = matchedSession?.lastLog || customer.lastLogout || matchedSession?.lastSeenAt;

  let accountStatus: CustomerStatus = customer.status;
  if (customer.status === 'Disabled' || matchedSession?.accountStatus === 'Disabled') {
    accountStatus = 'Disabled';
  } else if (matchedSession?.accountStatus === 'Expired' || matchedSession?.disabled) {
    accountStatus = 'Expired';
  }

  const manualPowerDbm =
    customer.manualPowerDbm !== undefined &&
    customer.manualPowerDbm !== null &&
    Number.isFinite(customer.manualPowerDbm)
      ? customer.manualPowerDbm
      : null;

  return {
    online,
    pppoeUsername: matchedSession?.username || customer.pppoeUsername,
    profile: matchedSession?.profile,
    accountStatus,
    mikrotikDisabled: Boolean(matchedSession?.disabled),
    uptime: matchedSession?.uptime,
    downtime,
    offlineSince: matchedSession?.offlineSince,
    ipAddress: matchedSession?.ipAddress,
    callerId: matchedSession?.callerId,
    onuMac: matchedSession?.callerId || customer.onuMac,
    tjNumber: formatTjLabel(customer.tjNumber) || undefined,
    tjDistanceMeters:
      customer.tjDistanceMeters !== undefined &&
      customer.tjDistanceMeters !== null &&
      Number.isFinite(customer.tjDistanceMeters)
        ? Math.round(customer.tjDistanceMeters)
        : null,
    uploadBytes,
    downloadBytes,
    uploadRateBps,
    downloadRateBps,
    lastLog,
    signalHealth: classifyOpticalSignal(manualPowerDbm),
    hasMikrotikMatch: Boolean(matchedSession),
  };
}

export function parseMikrotikSessionsPayload(payload: unknown): MikrotikSession[] {
  const list = Array.isArray(payload)
    ? payload
    : payload &&
        typeof payload === 'object' &&
        Array.isArray((payload as Record<string, unknown>).sessions)
      ? ((payload as Record<string, unknown>).sessions as unknown[])
      : payload &&
          typeof payload === 'object' &&
          Array.isArray((payload as Record<string, unknown>).data)
        ? ((payload as Record<string, unknown>).data as unknown[])
        : [];

  const sessions: MikrotikSession[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const username = String(
      item.username ?? item.name ?? item.user ?? item.pppoe ?? ''
    ).trim();
    if (!username) continue;
    const key = username.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const statusRaw = String(item.status ?? item.online ?? '').trim().toLowerCase();
    const online =
      typeof item.online === 'boolean'
        ? item.online
        : statusRaw === 'offline' || statusRaw === 'false' || statusRaw === 'down'
          ? false
          : true;

    const ipAddress = String(item.ipAddress ?? item.address ?? item.ip ?? '').trim() || undefined;
    const callerIdRaw = String(
      item.callerId ?? item['caller-id'] ?? item.mac ?? item.macAddress ?? ''
    ).trim();
    const callerId = callerIdRaw ? normalizeMacAddress(callerIdRaw) : undefined;
    const uptime = String(item.uptime ?? '').trim() || undefined;
    const service = String(item.service ?? 'pppoe').trim() || undefined;
    const profile = String(item.profile ?? '').trim() || undefined;
    const rxBytes = parseNullableNumber(item.rxBytes ?? item['rx-byte'] ?? item.rx);
    const txBytes = parseNullableNumber(item.txBytes ?? item['tx-byte'] ?? item.tx);
    const downloadBytes =
      parseNullableNumber(item.downloadBytes ?? item.download ?? item.downBytes ?? item.down) ??
      rxBytes;
    const uploadBytes =
      parseNullableNumber(item.uploadBytes ?? item.upload ?? item.upBytes ?? item.up) ??
      txBytes;
    const disabled =
      item.disabled === true ||
      String(item.disabled ?? '').trim().toLowerCase() === 'true';
    const rawAccStatus = String(
      item.accountStatus ?? item.userStatus ?? item.billingStatus ?? ''
    )
      .trim()
      .toLowerCase();
    let accountStatus: CustomerStatus = 'Active';
    if (rawAccStatus === 'disabled' || /disable|block|suspend/i.test(profile || '')) {
      accountStatus = 'Disabled';
    } else if (
      rawAccStatus === 'expired' ||
      disabled ||
      /expire/i.test(profile || '')
    ) {
      accountStatus = 'Expired';
    } else if (!online && statusRaw === 'expired') {
      accountStatus = 'Expired';
    }
    const lastLog =
      String(
        item.lastLog ??
          item.last_log ??
          item['last-logged-out'] ??
          item.lastLogout ??
          item.lastDisconnectedAt ??
          ''
      ).trim() || undefined;

    sessions.push({
      id: String(item['.id'] ?? item.id ?? `mk-${i + 1}-${username}`),
      username,
      online,
      ...(ipAddress ? { ipAddress } : {}),
      ...(callerId ? { callerId } : {}),
      ...(uptime ? { uptime } : {}),
      ...(service ? { service } : {}),
      ...(profile ? { profile } : {}),
      ...(rxBytes !== null ? { rxBytes } : {}),
      ...(txBytes !== null ? { txBytes } : {}),
      ...(uploadBytes !== null ? { uploadBytes } : {}),
      ...(downloadBytes !== null ? { downloadBytes } : {}),
      accountStatus,
      ...(disabled ? { disabled } : {}),
      ...(lastLog ? { lastLog } : {}),
      lastSeenAt: new Date().toISOString(),
    });
  }

  return sessions;
}

export type LiveBillingStatus = 'Active' | 'Expiring Soon' | 'Expired' | 'Disabled';

export function getCustomerLiveAccountStatus(
  customer: Pick<Customer, 'expDate' | 'status' | 'custId' | 'pppoeUsername' | 'onuMac'>,
  mikrotikSessions: MikrotikSession[],
  referenceDate: string,
  sessionIndex?: MikrotikSessionIndex
): LiveBillingStatus {
  const baseStatus = getEffectiveCustomerStatus(customer, referenceDate);
  if (baseStatus === 'Disabled') return 'Disabled';

  const matched = findMatchingSessionForCustomer(customer, mikrotikSessions, sessionIndex);

  if (matched?.accountStatus === 'Disabled') return 'Disabled';
  if (matched?.accountStatus === 'Expired' || matched?.disabled) return 'Expired';
  return baseStatus;
}

export type CustomerLiveLinkState = 'online' | 'offline' | 'unlinked';

export interface CustomerLiveLinkInfo {
  state: CustomerLiveLinkState;
  online: boolean | null;
  matchedSession?: MikrotikSession;
  uptime?: string;
  downtime?: string;
  offlineSince?: string;
  ipAddress?: string;
  uploadBytes: number | null;
  downloadBytes: number | null;
  uploadRateBps: number | null;
  downloadRateBps: number | null;
}

export function getCustomerLiveLinkState(
  customer: Pick<Customer, 'custId' | 'pppoeUsername' | 'onuMac' | 'lastLogout'>,
  mikrotikSessions: MikrotikSession[],
  sessionIndex?: MikrotikSessionIndex
): CustomerLiveLinkInfo {
  const matchedSession = findMatchingSessionForCustomer(customer, mikrotikSessions, sessionIndex);
  const hasRouterData = mikrotikSessions.length > 0;
  const state: CustomerLiveLinkState = matchedSession
    ? matchedSession.online
      ? 'online'
      : 'offline'
    : hasRouterData
      ? 'offline'
      : 'unlinked';

  const online = state === 'online' ? true : state === 'offline' ? false : null;
  const downtime =
    state === 'offline' && matchedSession
      ? matchedSession.downtime ||
        formatDowntimeDuration(
          matchedSession.offlineSince,
          matchedSession.lastLog || customer.lastLogout
        )
      : undefined;

  return {
    state,
    online,
    matchedSession,
    uptime: state === 'online' ? matchedSession?.uptime : undefined,
    downtime,
    offlineSince: matchedSession?.offlineSince,
    ipAddress: state === 'online' ? matchedSession?.ipAddress : matchedSession?.ipAddress,
    uploadBytes: matchedSession?.uploadBytes ?? matchedSession?.txBytes ?? null,
    downloadBytes: matchedSession?.downloadBytes ?? matchedSession?.rxBytes ?? null,
    uploadRateBps: state === 'online' ? (matchedSession?.uploadRateBps ?? null) : null,
    downloadRateBps: state === 'online' ? (matchedSession?.downloadRateBps ?? null) : null,
  };
}

export interface CustomerOnlineStats {
  total: number;
  onlineCount: number;
  offlineCount: number;
  linkedCount: number;
  hasRouterData: boolean;
}

export function summarizeCustomerOnlineStats(
  customers: Customer[],
  mikrotikSessions: MikrotikSession[],
  sessionIndex?: MikrotikSessionIndex
): CustomerOnlineStats {
  const index = sessionIndex || createMikrotikSessionIndex(mikrotikSessions);
  const hasRouterData = mikrotikSessions.length > 0;
  let onlineCount = 0;
  let offlineCount = 0;
  let linkedCount = 0;

  for (const customer of customers) {
    const info = getCustomerLiveLinkState(customer, mikrotikSessions, index);
    if (info.matchedSession) linkedCount += 1;
    if (info.state === 'online') onlineCount += 1;
    else if (info.state === 'offline') offlineCount += 1;
  }

  return {
    total: customers.length,
    onlineCount,
    offlineCount,
    linkedCount,
    hasRouterData,
  };
}


export type RouterWebProtocol = 'http' | 'https';

export interface CustomerRouterWebLink {
  url: string;
  alternateUrl: string;
  protocol: RouterWebProtocol;
  alternateProtocol: RouterWebProtocol;
  ip: string;
  port?: number;
  displayAddress: string;
  source: 'custom' | 'live';
}

export function sanitizeRouterWebPort(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  const cleaned = String(raw).trim().replace(/^:/, '');
  if (!cleaned || !/^\d{1,5}$/.test(cleaned)) return undefined;
  const parsed = Number(cleaned);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return undefined;
  return parsed;
}

export function sanitizeRouterWebProtocol(raw: unknown): RouterWebProtocol | undefined {
  if (raw === undefined || raw === null) return undefined;
  const lower = String(raw).trim().toLowerCase().replace(/:\/\/$/, '');
  if (lower === 'https') return 'https';
  if (lower === 'http') return 'http';
  return undefined;
}

export function sanitizeRouterWebIp(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  let value = String(raw).trim();
  if (!value || value.length > 80) return undefined;
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1).trim();
  }
  if (!value || /\s/.test(value)) return undefined;
  if (/[/?#@\\<>"'`]/.test(value)) return undefined;

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    const octets = value.split('.').map(Number);
    if (octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return octets.join('.');
    }
    return undefined;
  }

  if (value.includes(':')) {
    const colonCount = (value.match(/:/g) || []).length;
    if (colonCount >= 2 && /^[0-9a-fA-F:.]+$/.test(value)) {
      return value;
    }
    return undefined;
  }

  if (
    /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(
      value
    )
  ) {
    return value;
  }

  return undefined;
}

export function sanitizeRouterWebPassword(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const cleaned = String(raw).trim().slice(0, 120);
  return cleaned || undefined;
}

/**
 * Parses pasted router access strings such as:
 * - "https://172.19.112.194:2020"
 * - "http://172.19.112.194:8080/"
 * - "172.19.112.194:2020"
 * - "172.19.112.194"
 */
export function parseRouterWebEndpointInput(raw: string): {
  protocol?: RouterWebProtocol;
  ip?: string;
  port?: number;
} {
  let trimmed = String(raw || '').trim();
  if (!trimmed) return {};

  let protocol: RouterWebProtocol | undefined;
  const protoMatch = /^(https?):\/\//i.exec(trimmed);
  if (protoMatch) {
    protocol = protoMatch[1].toLowerCase() === 'https' ? 'https' : 'http';
    trimmed = trimmed.slice(protoMatch[0].length);
  }

  const cutIdx = trimmed.search(/[/?#]/);
  if (cutIdx !== -1) {
    trimmed = trimmed.slice(0, cutIdx);
  }
  trimmed = trimmed.trim();
  if (!trimmed) return { ...(protocol ? { protocol } : {}) };

  let hostCandidate = trimmed;
  let portCandidate: string | undefined;

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx !== -1) {
      hostCandidate = trimmed.slice(1, closeIdx);
      const rest = trimmed.slice(closeIdx + 1);
      if (rest.startsWith(':')) {
        portCandidate = rest.slice(1);
      }
    }
  } else {
    const firstColon = trimmed.indexOf(':');
    const lastColon = trimmed.lastIndexOf(':');
    if (firstColon !== -1 && firstColon === lastColon) {
      hostCandidate = trimmed.slice(0, firstColon);
      portCandidate = trimmed.slice(firstColon + 1);
    }
  }

  const ip = sanitizeRouterWebIp(hostCandidate);
  const port = portCandidate !== undefined ? sanitizeRouterWebPort(portCandidate) : undefined;
  return {
    ...(protocol ? { protocol } : {}),
    ...(ip ? { ip } : {}),
    ...(port !== undefined ? { port } : {}),
  };
}

export function buildCustomerRouterWebLink(params: {
  liveIp?: string | null;
  customIp?: string | null;
  port?: number | null;
  protocol?: RouterWebProtocol | null;
}): CustomerRouterWebLink | null {
  const cleanCustomIp = sanitizeRouterWebIp(params.customIp);
  const cleanLiveIp = sanitizeRouterWebIp(params.liveIp);
  const ip = cleanCustomIp || cleanLiveIp;
  if (!ip) return null;

  const source: 'custom' | 'live' = cleanCustomIp ? 'custom' : 'live';
  const port = sanitizeRouterWebPort(params.port);
  const explicitProtocol = sanitizeRouterWebProtocol(params.protocol);
  const protocol: RouterWebProtocol =
    explicitProtocol || (port === 443 || port === 8443 ? 'https' : 'http');
  const alternateProtocol: RouterWebProtocol = protocol === 'https' ? 'http' : 'https';

  const isIpv6 = ip.includes(':');
  const hostForUrl = isIpv6 ? `[${ip}]` : ip;
  const portSuffix = port ? `:${port}` : '';
  const url = `${protocol}://${hostForUrl}${portSuffix}`;
  const alternateUrl = `${alternateProtocol}://${hostForUrl}${portSuffix}`;
  const displayAddress = port ? `${isIpv6 ? `[${ip}]` : ip}:${port}` : ip;

  return {
    url,
    alternateUrl,
    protocol,
    alternateProtocol,
    ip,
    ...(port !== undefined ? { port } : {}),
    displayAddress,
    source,
  };
}
