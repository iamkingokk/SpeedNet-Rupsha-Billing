import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { PortalDatabase } from './seedData';
import type { StoredMikrotikConfig } from './networkApi';
import type { MikrotikSession, OnuLinkStatus, PonTjBox, VsolOnuRecord } from '../src/types/portal';
import { parseFlexibleDate } from '../src/utils/billing.js';
import { normalizeMacAddress } from '../src/utils/network.js';
import { clampOfflineNotifyDelaySec } from '../src/utils/networkNotifications.js';
import { createDefaultPonGroups, formatTjLabel } from '../src/utils/pon.js';

const SEALED_SECRET_PREFIX = 'enc:v1:';

function getMikrotikSealKey(): Buffer | null {
  const raw =
    process.env.MIKROTIK_CONFIG_KEY ||
    process.env.SESSION_SECRET ||
    process.env.GOOGLE_APPS_SCRIPT_SECRET ||
    process.env.ADMIN_PIN ||
    '';
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  return crypto.createHash('sha256').update(`speednet-mk-sheets-v1:${trimmed}`).digest();
}

function sealSecretValue(plain: string | undefined): string {
  const val = String(plain || '');
  if (!val) return '';
  if (val.startsWith(SEALED_SECRET_PREFIX)) return val;
  const key = getMikrotikSealKey();
  if (!key) return val;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(val, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SEALED_SECRET_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function unsealSecretValue(stored: string | undefined): string {
  const val = String(stored || '');
  if (!val) return '';
  if (!val.startsWith(SEALED_SECRET_PREFIX)) return val;
  const key = getMikrotikSealKey();
  if (!key) return '';
  const body = val.slice(SEALED_SECRET_PREFIX.length);
  const parts = body.split('.');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function sealMikrotikConfigForSheets(
  config: StoredMikrotikConfig | undefined
): StoredMikrotikConfig | undefined {
  if (!config) return undefined;
  return {
    ...config,
    password: sealSecretValue(config.password),
    ingestSecret: sealSecretValue(config.ingestSecret),
  };
}

export function unsealMikrotikConfigFromSheets(
  config: StoredMikrotikConfig | undefined
): StoredMikrotikConfig | undefined {
  if (!config) return undefined;
  return {
    ...config,
    password: unsealSecretValue(config.password),
    ingestSecret: unsealSecretValue(config.ingestSecret),
  };
}

function compactMikrotikSessionsForSheets(sessions: MikrotikSession[] | undefined): MikrotikSession[] {
  if (!Array.isArray(sessions) || sessions.length === 0) return [];
  return sessions.slice(0, 250).map((s) => ({
    id: String(s.id || s.username || ''),
    username: String(s.username || '').trim(),
    online: Boolean(s.online),
    ...(s.ipAddress ? { ipAddress: s.ipAddress } : {}),
    ...(s.callerId ? { callerId: s.callerId } : {}),
    ...(s.uptime ? { uptime: s.uptime } : {}),
    ...(s.downtime ? { downtime: s.downtime } : {}),
    ...(s.offlineSince ? { offlineSince: s.offlineSince } : {}),
    ...(s.service ? { service: s.service } : {}),
    ...(s.profile ? { profile: s.profile } : {}),
    ...(s.uploadBytes !== undefined ? { uploadBytes: s.uploadBytes } : {}),
    ...(s.downloadBytes !== undefined ? { downloadBytes: s.downloadBytes } : {}),
    ...(s.accountStatus ? { accountStatus: s.accountStatus } : {}),
    ...(s.disabled ? { disabled: true } : {}),
    ...(s.lastLog ? { lastLog: String(s.lastLog).slice(0, 120) } : {}),
    ...(s.lastSeenAt ? { lastSeenAt: s.lastSeenAt } : {}),
  }));
}

function normalizeSheetDate(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  return parseFlexibleDate(raw) || raw;
}

function cleanOptionalMeters(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
}

function cleanNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function omitOltToTjDistance<T extends { oltToTjMeters?: number | null }>(
  record: T
): Omit<T, 'oltToTjMeters'> {
  const copy = { ...record };
  delete copy.oltToTjMeters;
  return copy;
}

function cleanOptionalDbm(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= -60 && n <= 15 ? Number(n.toFixed(2)) : undefined;
}

function cleanOnuStatus(value: unknown): OnuLinkStatus {
  const s = String(value ?? '').trim();
  if (s === 'Online' || s === 'Offline' || s === 'LOS' || s === 'DyingGasp') return s;
  const low = s.toLowerCase();
  if (low.includes('los')) return 'LOS';
  if (low.includes('dying') || low.includes('power')) return 'DyingGasp';
  if (low === 'offline' || low === 'down') return 'Offline';
  return 'Online';
}

export interface DatabaseIntegrityReport {
  healthy: boolean;
  repairedCount: number;
  repairs: string[];
}

/**
 * Validates and normalizes every collection and relational link in PortalDatabase:
 * - Normalizes ISO dates & numeric fields (no NaN or empty-string numbers)
 * - Guarantees default PONs exist
 * - Prunes orphaned Area/TJ ponIds and prevents cyclic/invalid parentTjId chains
 * - Canonicalizes TJ labels & MAC addresses
 */
export function sanitizeAndNormalizeDatabase(database: PortalDatabase): {
  database: PortalDatabase;
  report: DatabaseIntegrityReport;
} {
  const repairs: string[] = [];

  // 1. PONs
  const rawPons = Array.isArray(database.pons) ? database.pons : [];
  const seenPonIds = new Set<string>();
  const pons = rawPons
    .filter((p) => {
      if (!p || !p.id || !String(p.name || '').trim() || seenPonIds.has(p.id)) {
        repairs.push('Removed invalid or duplicate PON entry');
        return false;
      }
      seenPonIds.add(p.id);
      return true;
    })
    .map((p) => {
      const splitterRatio = String(p.splitterRatio || '').trim().slice(0, 16);
      const measuredPowerDbm = cleanOptionalDbm(p.measuredPowerDbm);
      const coreColor = String(p.coreColor || '').trim().slice(0, 32);
      return {
        ...p,
        ...(splitterRatio ? { splitterRatio } : {}),
        ...(measuredPowerDbm !== undefined ? { measuredPowerDbm } : {}),
        ...(coreColor ? { coreColor } : {}),
      };
    });
  const finalPons = pons.length > 0 ? pons : createDefaultPonGroups();
  if (pons.length === 0 && rawPons.length === 0 && !Array.isArray(database.pons)) {
    repairs.push('Initialized default PON-1..PON-4 groups');
  }
  const validPonIdSet = new Set(finalPons.map((p) => p.id));

  // 2. Areas
  const seenAreaIds = new Set<string>();
  const areas = (Array.isArray(database.areas) ? database.areas : []).filter((a) => {
    if (!a || !a.id || !String(a.name || '').trim() || seenAreaIds.has(a.id)) {
      repairs.push('Removed invalid or duplicate Area entry');
      return false;
    }
    if (!validPonIdSet.has(a.ponId)) {
      repairs.push(`Removed orphaned Area "${a.name}" (missing PON ${a.ponId})`);
      return false;
    }
    seenAreaIds.add(a.id);
    return true;
  });

  // 3. TJ Boxes / Splitters (canonicalize & break invalid/cyclic parentTjId links)
  const seenTjIds = new Set<string>();
  const prelimTjs: PonTjBox[] = [];
  for (const rawTj of Array.isArray(database.tjBoxes) ? database.tjBoxes : []) {
    if (!rawTj || !rawTj.id || seenTjIds.has(rawTj.id)) {
      repairs.push('Removed invalid or duplicate TJ Box entry');
      continue;
    }
    const formattedName = formatTjLabel(rawTj.name);
    if (!formattedName || !validPonIdSet.has(rawTj.ponId)) {
      repairs.push(`Removed orphaned/unnamed TJ Box (${rawTj.id})`);
      continue;
    }
    seenTjIds.add(rawTj.id);
    const cleanedOltDist = cleanOptionalMeters(rawTj.oltToTjMeters);
    const cleanedPower = cleanOptionalDbm(rawTj.measuredPowerDbm);
    const cleanedArea = String(rawTj.area || '').trim();
    const cleanedRatio = String(rawTj.splitterRatio || '').trim();
    const cleanedParent = String(rawTj.parentTjId || '').trim();
    const cleanedCoreColor = String(rawTj.coreColor || '').trim().slice(0, 32);
    const rawParentPort = Number(rawTj.parentSplitterPort);
    const cleanedParentPort =
      Number.isInteger(rawParentPort) && rawParentPort >= 1 && rawParentPort <= 32
        ? rawParentPort
        : undefined;
    prelimTjs.push({
      id: rawTj.id,
      ponId: rawTj.ponId,
      name: formattedName,
      ...(cleanedArea ? { area: cleanedArea } : {}),
      ...(cleanedParent ? { parentTjId: cleanedParent } : {}),
      ...(cleanedParentPort !== undefined ? { parentSplitterPort: cleanedParentPort } : {}),
      ...(cleanedRatio ? { splitterRatio: cleanedRatio } : {}),
      ...(cleanedOltDist !== undefined ? { oltToTjMeters: cleanedOltDist } : {}),
      ...(cleanedPower !== undefined ? { measuredPowerDbm: cleanedPower } : {}),
      ...(cleanedCoreColor ? { coreColor: cleanedCoreColor } : {}),
      createdAt: rawTj.createdAt || new Date().toISOString(),
    });
  }

  const tjById = new Map(prelimTjs.map((t) => [t.id, t]));
  const tjBoxes = prelimTjs.map((tj) => {
    if (!tj.parentTjId) return tj;
    const parent = tjById.get(tj.parentTjId);
    if (!parent || parent.id === tj.id || parent.ponId !== tj.ponId) {
      repairs.push(`Cleared invalid parentTjId on ${tj.name}`);
      const { parentTjId: _removed, ...rest } = tj;
      return rest;
    }
    // Check for cycle
    const visited = new Set<string>([tj.id]);
    let cursor: PonTjBox | undefined = parent;
    while (cursor) {
      if (visited.has(cursor.id)) {
        repairs.push(`Broke cyclic parentTjId chain on ${tj.name}`);
        const { parentTjId: _removed, ...rest } = tj;
        return rest;
      }
      visited.add(cursor.id);
      cursor = cursor.parentTjId ? tjById.get(cursor.parentTjId) : undefined;
    }
    return tj;
  });

  // 4. Customers
  const seenCustIds = new Set<string>();
  const customers = (Array.isArray(database.customers) ? database.customers : [])
    .filter((c) => {
      if (!c || !c.id || seenCustIds.has(c.id)) {
        repairs.push('Removed duplicate or malformed customer record');
        return false;
      }
      seenCustIds.add(c.id);
      return true;
    })
    .map((c) => {
      const ponId = c.ponId && validPonIdSet.has(c.ponId) ? c.ponId : undefined;
      if (c.ponId && !ponId) {
        repairs.push(`Cleared orphaned ponId on customer ${c.custId}`);
      }
      const tjNumber = formatTjLabel(c.tjNumber) || undefined;
      const oltToTjMeters = cleanOptionalMeters(c.oltToTjMeters);
      const tjDistanceMeters = cleanOptionalMeters(c.tjDistanceMeters);
      const manualPowerDbm = cleanOptionalDbm(c.manualPowerDbm);
      const fiberCoreColor = String(c.fiberCoreColor || '').trim().slice(0, 32) || undefined;
      const rawSplitterPort = Number(c.splitterPort);
      const splitterPort =
        Number.isInteger(rawSplitterPort) && rawSplitterPort >= 1 && rawSplitterPort <= 32
          ? rawSplitterPort
          : undefined;
      const linkDownSmsEnabled =
        typeof c.linkDownSmsEnabled === 'boolean' ? c.linkDownSmsEnabled : undefined;
      const linkDownMuted = c.linkDownMuted === true ? true : undefined;
      const onuMac = c.onuMac ? normalizeMacAddress(c.onuMac) : undefined;
      const netBillNum = Number(c.netBill);
      const balNum = Number(c.balance);
      return {
        ...c,
        netBill: Number.isFinite(netBillNum) && netBillNum >= 0 ? Math.round(netBillNum) : 0,
        balance: Number.isFinite(balNum) ? Math.round(balNum) : 0,
        expDate: normalizeSheetDate(c.expDate),
        ponId,
        tjNumber,
        oltToTjMeters,
        tjDistanceMeters,
        ...(manualPowerDbm !== undefined ? { manualPowerDbm } : {}),
        ...(fiberCoreColor ? { fiberCoreColor } : {}),
        ...(splitterPort !== undefined ? { splitterPort } : {}),
        ...(linkDownSmsEnabled !== undefined ? { linkDownSmsEnabled } : {}),
        ...(linkDownMuted ? { linkDownMuted: true } : {}),
        onuMac,
        lastPaymentDate: c.lastPaymentDate ? normalizeSheetDate(c.lastPaymentDate) : undefined,
        newConnectionUntil: c.newConnectionUntil
          ? normalizeSheetDate(c.newConnectionUntil)
          : undefined,
      };
    });

  // 5. Receipts
  const seenRcptIds = new Set<string>();
  const receipts = (Array.isArray(database.receipts) ? database.receipts : [])
    .filter((r) => {
      if (!r || !r.id || seenRcptIds.has(r.id)) {
        repairs.push('Removed duplicate or malformed receipt record');
        return false;
      }
      seenRcptIds.add(r.id);
      return true;
    })
    .map((r) => ({
      ...r,
      amount: Number.isFinite(Number(r.amount)) ? Number(r.amount) : 0,
      extendDays: Number.isFinite(Number(r.extendDays)) ? Number(r.extendDays) : 30,
      paymentDate: normalizeSheetDate(r.paymentDate),
      previousExpDate: normalizeSheetDate(r.previousExpDate),
      newExpDate: normalizeSheetDate(r.newExpDate),
    }));

  // 6. OLT ONUs
  const seenOnuIds = new Set<string>();
  const oltOnus: VsolOnuRecord[] = [];
  for (const rawOnu of Array.isArray(database.oltOnus) ? database.oltOnus : []) {
    if (!rawOnu || !rawOnu.id || seenOnuIds.has(rawOnu.id)) continue;
    seenOnuIds.add(rawOnu.id);
    const tjNumber = formatTjLabel(rawOnu.tjNumber) || undefined;
    const oltToTjMeters = cleanNullableNumber(rawOnu.oltToTjMeters);
    const tjDistanceMeters = cleanNullableNumber(rawOnu.tjDistanceMeters);
    const distanceMeters = cleanNullableNumber(rawOnu.distanceMeters);
    const clientMacs = Array.isArray(rawOnu.clientMacs)
      ? Array.from(
          new Set(
            rawOnu.clientMacs
              .map((m) => normalizeMacAddress(String(m || '')))
              .filter(Boolean)
          )
        )
      : undefined;
    oltOnus.push({
      ...rawOnu,
      ponPort: String(rawOnu.ponPort || 'EPON0/1').trim(),
      onuId: String(rawOnu.onuId || '1').trim(),
      macOrSn: rawOnu.macOrSn ? normalizeMacAddress(rawOnu.macOrSn) : rawOnu.id,
      ...(clientMacs && clientMacs.length > 0 ? { clientMacs } : { clientMacs: undefined }),
      status: cleanOnuStatus(rawOnu.status),
      onuRxDbm: cleanNullableNumber(rawOnu.onuRxDbm),
      oltRxDbm: cleanNullableNumber(rawOnu.oltRxDbm),
      txPowerDbm:
        rawOnu.txPowerDbm !== undefined ? cleanNullableNumber(rawOnu.txPowerDbm) : undefined,
      distanceMeters: distanceMeters !== null ? Math.round(distanceMeters) : null,
      ...(tjNumber ? { tjNumber } : { tjNumber: undefined }),
      ...(oltToTjMeters !== null ? { oltToTjMeters: Math.round(oltToTjMeters) } : {}),
      ...(tjDistanceMeters !== null ? { tjDistanceMeters: Math.round(tjDistanceMeters) } : {}),
    });
  }

  // 7. Push Subscriptions (deduplicated by endpoint) & Broadcast Notifications
  const seenEndpoints = new Set<string>();
  const pushSubscriptions = (
    Array.isArray(database.pushSubscriptions) ? database.pushSubscriptions : []
  ).filter((sub) => {
    if (
      !sub ||
      !sub.endpoint ||
      !sub.keys?.p256dh ||
      !sub.keys?.auth ||
      seenEndpoints.has(sub.endpoint)
    ) {
      return false;
    }
    seenEndpoints.add(sub.endpoint);
    return true;
  });

  const seenBroadcastIds = new Set<string>();
  const broadcastNotifications = (
    Array.isArray(database.broadcastNotifications) ? database.broadcastNotifications : []
  )
    .filter((b) => {
      if (!b || !b.id || !b.title || seenBroadcastIds.has(b.id)) return false;
      seenBroadcastIds.add(b.id);
      return true;
    })
    .slice(0, 60);
  const pendingNetworkAlertDeliveries = Array.isArray(database.pendingNetworkAlertDeliveries)
    ? database.pendingNetworkAlertDeliveries.filter(
        (delivery) =>
          delivery &&
          typeof delivery.id === 'string' &&
          typeof delivery.employeeId === 'string' &&
          (delivery.phase === 'initial' || delivery.phase === 'followup') &&
          Number.isFinite(Date.parse(delivery.dueAt)) &&
          delivery.event &&
          typeof delivery.event.id === 'string' &&
          typeof delivery.usernameKey === 'string'
      )
    : [];

  const unsealedMikrotik = unsealMikrotikConfigFromSheets(database.mikrotikConfig);

  const normalizedAutoPushConfig = database.autoPushConfig
    ? {
        ...database.autoPushConfig,
        offlineNotifyDelaySec: clampOfflineNotifyDelaySec(
          database.autoPushConfig.offlineNotifyDelaySec
        ),
      }
    : undefined;

  const normalizedDb: PortalDatabase = {
    ...database,
    ...(unsealedMikrotik ? { mikrotikConfig: unsealedMikrotik } : {}),
    customers,
    receipts,
    employees: Array.isArray(database.employees) ? database.employees : [],
    pons: finalPons,
    areas,
    tjBoxes,
    oltOnus,
    mikrotikSessions: Array.isArray(database.mikrotikSessions) ? database.mikrotikSessions : [],
    ...(database.networkDiagram ? { networkDiagram: database.networkDiagram } : {}),
    pushSubscriptions,
    broadcastNotifications,
    pendingNetworkAlertDeliveries,
    ...(normalizedAutoPushConfig ? { autoPushConfig: normalizedAutoPushConfig } : {}),
  };

  return {
    database: normalizedDb,
    report: {
      healthy: repairs.length === 0,
      repairedCount: repairs.length,
      repairs,
    },
  };
}

export function normalizeDatabaseDates(database: PortalDatabase): PortalDatabase {
  return sanitizeAndNormalizeDatabase(database).database;
}

/**
 * Strips connection secrets and removed OLT telemetry while retaining billing and PON data.
 * Google Sheets live sync passes `{ includeMikrotikConfig: true }` with sealed secrets.
 */
export function buildSanitizedPortableDatabase(
  database: PortalDatabase,
  options?: { includePushRuntime?: boolean; includeMikrotikConfig?: boolean }
): PortalDatabase {
  const { database: normalized } = sanitizeAndNormalizeDatabase(database);
  const includePushRuntime = options?.includePushRuntime ?? true;
  const includeMikrotikConfig = options?.includeMikrotikConfig ?? false;
  const sealedMikrotik =
    includeMikrotikConfig && normalized.mikrotikConfig
      ? sealMikrotikConfigForSheets(normalized.mikrotikConfig)
      : undefined;
  const compactSessions =
    includeMikrotikConfig && Array.isArray(normalized.mikrotikSessions) && normalized.mikrotikSessions.length > 0
      ? compactMikrotikSessionsForSheets(normalized.mikrotikSessions)
      : undefined;

  return {
    adminClaimed: Boolean(normalized.adminClaimed),
    customers: normalized.customers.map(omitOltToTjDistance),
    receipts: normalized.receipts,
    employees: normalized.employees,
    pons: normalized.pons || [],
    areas: normalized.areas || [],
    tjBoxes: (normalized.tjBoxes || []).map(omitOltToTjDistance),
    ...(normalized.networkDiagram ? { networkDiagram: normalized.networkDiagram } : {}),
    ...(sealedMikrotik ? { mikrotikConfig: sealedMikrotik } : {}),
    ...(compactSessions ? { mikrotikSessions: compactSessions } : {}),
    ...(includePushRuntime && normalized.pushVapidKeys
      ? { pushVapidKeys: normalized.pushVapidKeys }
      : {}),
    ...(includePushRuntime ? { pushSubscriptions: normalized.pushSubscriptions || [] } : {}),
    pendingNetworkAlertDeliveries: normalized.pendingNetworkAlertDeliveries || [],
    broadcastNotifications: normalized.broadcastNotifications || [],
    ...(normalized.autoPushConfig ? { autoPushConfig: normalized.autoPushConfig } : {}),
  };
}

const ALLOWED_APPS_SCRIPT_HOSTS = new Set([
  'script.google.com',
  'script.googleusercontent.com',
]);

const MAX_REDIRECT_HOPS = 4;

/**
 * Validates that a Google Apps Script Web App URL uses HTTPS, an allowlisted Google Apps Script host,
 * and a valid Web App /macros/.../exec deployment path.
 */
export function validateAppsScriptUrl(rawUrl: string): URL | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_APPS_SCRIPT_HOSTS.has(host)) return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.pathname.includes('/macros/')) return null;
    if (!parsed.pathname.endsWith('/exec')) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Validates redirect targets returned by Google Apps Script Web Apps (which issue a 302 redirect
 * to script.googleusercontent.com/macros/echo?...) against the strict HTTPS host allowlist.
 */
export function validateAppsScriptRedirectUrl(rawUrl: string, base: URL): URL | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 4096) return null;
  try {
    const parsed = new URL(trimmed, base);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_APPS_SCRIPT_HOSTS.has(host)) return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function stripOuterQuotes(value: string): string {
  const trimmed = String(value || '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function getConfiguredAppsScriptUrl(overrideUrl?: string): URL | null {
  const portalUrl = validateAppsScriptUrl(stripOuterQuotes(overrideUrl || ''));
  if (portalUrl) return portalUrl;
  return validateAppsScriptUrl(stripOuterQuotes(process.env.GOOGLE_APPS_SCRIPT_URL || ''));
}

export function isSheetsDatabaseConfigured(overrideUrl?: string): boolean {
  return getConfiguredAppsScriptUrl(overrideUrl) !== null;
}

export function hasAppsScriptSecretConfigured(): boolean {
  return Boolean(stripOuterQuotes(process.env.GOOGLE_APPS_SCRIPT_SECRET || ''));
}

function getAppsScriptSecret(): string {
  return stripOuterQuotes(process.env.GOOGLE_APPS_SCRIPT_SECRET || '');
}

/**
 * Performs an SSRF-safe POST request to an allowlisted Google Apps Script Web App URL,
 * manually checking every redirect hop against ALLOWED_APPS_SCRIPT_HOSTS.
 */
async function postAppsScriptJson<T>(
  initialUrl: URL,
  payload: Record<string, unknown>,
  timeoutMs: number
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  let currentUrl = initialUrl;
  let method: 'POST' | 'GET' = 'POST';
  const bodyString = JSON.stringify(payload);

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const response = await fetch(currentUrl.toString(), {
      method,
      redirect: 'manual',
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? bodyString : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location') || '';
      const nextUrl = validateAppsScriptRedirectUrl(location, currentUrl);
      if (!nextUrl) {
        return {
          ok: false,
          error:
            'Google Apps Script redirected to an unverified address (check that Web App access is set to "Anyone").',
        };
      }
      currentUrl = nextUrl;
      // Google Apps Script responds to POST with 302 -> GET on script.googleusercontent.com/macros/echo
      if (response.status === 301 || response.status === 302 || response.status === 303) {
        method = 'GET';
      }
      continue;
    }

    if (!response.ok) {
      return { ok: false, error: `Google Sheets API HTTP ${response.status}` };
    }

    const text = await response.text();
    try {
      const data = JSON.parse(text) as T;
      return { ok: true, data };
    } catch {
      return {
        ok: false,
        error:
          'Google Apps Script did not return JSON. Make sure you deployed Code.gs as a Web App with "Who has access: Anyone".',
      };
    }
  }

  return { ok: false, error: 'Too many redirects from Google Apps Script.' };
}

export interface SheetsFetchResult {
  ok: boolean;
  empty?: boolean;
  schemaVersion?: string;
  database?: PortalDatabase;
  error?: string;
}

export function isTransientAppsScriptError(errorMessage: string | undefined): boolean {
  const msg = String(errorMessage || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('範囲の行数には') ||
    msg.includes('範囲の列数には') ||
    msg.includes('must be at least 1') ||
    msg.includes('number of rows in the range') ||
    msg.includes('number of columns in the range') ||
    msg.includes('could not acquire lock') ||
    msg.includes('lock timeout') ||
    msg.includes('waitlock') ||
    msg.includes('service invoked too many times') ||
    msg.includes('http 429') ||
    msg.includes('http 502') ||
    msg.includes('http 503') ||
    msg.includes('timed out') ||
    msg.includes('timeout')
  );
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetches the full live portal database from the configured Google Apps Script Web App API.
 */
export async function fetchDatabaseFromSheets(overrideUrl?: string): Promise<SheetsFetchResult> {
  const url = getConfiguredAppsScriptUrl(overrideUrl);
  if (!url) {
    return { ok: false, error: 'Google Apps Script URL is not configured.' };
  }

  const maxAttempts = 3;
  let lastError = 'Unable to reach Google Apps Script API.';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await postAppsScriptJson<{
        ok?: boolean;
        empty?: boolean;
        schemaVersion?: string;
        database?: PortalDatabase;
        error?: string;
      }>(
        url,
        {
          action: 'readAll',
          secret: getAppsScriptSecret(),
        },
        9000
      );

      if (!res.ok) {
        lastError = res.error;
        if (attempt < maxAttempts && isTransientAppsScriptError(lastError)) {
          await waitMs(700 * attempt);
          continue;
        }
        return { ok: false, error: lastError };
      }

      const data = res.data;
      if (!data?.ok) {
        lastError = data?.error || 'Google Sheets API rejected read request.';
        if (attempt < maxAttempts && isTransientAppsScriptError(lastError)) {
          await waitMs(700 * attempt);
          continue;
        }
        return { ok: false, error: lastError };
      }

      return {
        ok: true,
        empty: Boolean(data.empty),
        schemaVersion: typeof data.schemaVersion === 'string' ? data.schemaVersion : undefined,
        database: data.database ? normalizeDatabaseDates(data.database) : undefined,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Unable to reach Google Apps Script API.';
      if (attempt < maxAttempts && isTransientAppsScriptError(lastError)) {
        await waitMs(700 * attempt);
        continue;
      }
      return {
        ok: false,
        error: lastError,
      };
    }
  }

  return { ok: false, error: lastError };
}

/**
 * Pushes the current portal database snapshot to Google Sheets via Google Apps Script Web App API.
 */
export async function pushDatabaseToSheets(
  database: PortalDatabase,
  overrideUrl?: string
): Promise<{ ok: boolean; syncedAt?: string; schemaVersion?: string; error?: string }> {
  const url = getConfiguredAppsScriptUrl(overrideUrl);
  if (!url) {
    return { ok: false, error: 'Google Apps Script URL is not configured.' };
  }

  // Include sealed MikroTik config & sessions when syncing to Google Sheets, while stripping OLT fields.
  const sanitizedDb = buildSanitizedPortableDatabase(database, {
    includePushRuntime: true,
    includeMikrotikConfig: true,
  });

  const maxAttempts = 2;
  let lastError = 'Unable to sync with Google Apps Script API.';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await postAppsScriptJson<{
        ok?: boolean;
        syncedAt?: string;
        schemaVersion?: string;
        error?: string;
      }>(
        url,
        {
          action: 'syncAll',
          secret: getAppsScriptSecret(),
          database: sanitizedDb,
        },
        15000
      );

      if (!res.ok) {
        lastError = res.error;
        if (attempt < maxAttempts && isTransientAppsScriptError(lastError)) {
          await waitMs(850 * attempt);
          continue;
        }
        return { ok: false, error: lastError };
      }

      const data = res.data;
      if (!data?.ok) {
        lastError = data?.error || 'Google Sheets API rejected write request.';
        if (attempt < maxAttempts && isTransientAppsScriptError(lastError)) {
          await waitMs(850 * attempt);
          continue;
        }
        return { ok: false, error: lastError };
      }
      return {
        ok: true,
        syncedAt: data.syncedAt,
        schemaVersion: typeof data.schemaVersion === 'string' ? data.schemaVersion : undefined,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Unable to sync with Google Apps Script API.';
      if (attempt < maxAttempts && isTransientAppsScriptError(lastError)) {
        await waitMs(850 * attempt);
        continue;
      }
      return {
        ok: false,
        error: lastError,
      };
    }
  }

  return { ok: false, error: lastError };
}

export function readAppsScriptTemplate(): string {
  const templatePath = path.resolve(process.cwd(), 'google-apps-script', 'Code.gs');
  if (fs.existsSync(templatePath)) {
    return fs.readFileSync(templatePath, 'utf-8');
  }
  return '';
}
