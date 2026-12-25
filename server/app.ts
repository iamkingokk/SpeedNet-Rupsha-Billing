import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  createSeedData,
  ROLE_PERMISSION_PRESETS,
  type PortalDatabase,
  type PendingNetworkAlertDelivery,
  type StoredEmployee,
} from './seedData.js';
import {
  buildNetworkAlertDiscordPayload,
  DEFAULT_DISCORD_SEND_HOUR,
  DEFAULT_DISCORD_SEND_MINUTE,
  DEFAULT_DISCORD_TIMEZONE,
  DEFAULT_EXPIRED_INTERVAL_DAYS,
  formatSendTimeLabel,
  getDiscordReminderTargets,
  getExpiredDiscordTargets,
  getNextIntervalSendDate,
  getResolvedDiscordWebhook,
  getResolvedExpiredDiscordWebhook,
  getResolvedNetworkDiscordWebhook,
  getZonedClockParts,
  maskDiscordWebhookUrl,
  recordCustomersSentToDiscord,
  sendDiscordReminderDigest,
  sendExpiredDiscordReminderDigest,
  shouldRunScheduledDiscordReminder,
  shouldRunScheduledExpiredDiscordReminder,
  validateDiscordWebhookUrl,
} from './discordReminder.js';
import {
  getNeonStatusSnapshot,
  isNeonPostgresConfigured,
  loadNeonLiveState,
  parseNeonConnectionUrl,
  recordNeonNetworkEvents,
  saveNeonLiveKv,
  testNeonConnection,
  type NeonMikrotikTelemetry,
} from './neonPostgres.js';
import {
  createSessionToken,
  hasStableSessionKey,
  parseSessionCookie,
  revokeSessionToken,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  verifySessionToken,
} from './session.js';
import {
  buildSanitizedPortableDatabase,
  fetchDatabaseFromSheets,
  getConfiguredAppsScriptUrl,
  hasAppsScriptSecretConfigured,
  isSheetsDatabaseConfigured,
  pushDatabaseToSheets,
  readAppsScriptTemplate,
  sanitizeAndNormalizeDatabase,
  validateAppsScriptUrl,
} from './sheetsStorage.js';
import {
  buildDemoMikrotikSessions,
  buildMikrotikPublicSnapshot,
  buildNetworkConnectionSummary,
  DEFAULT_SYSLOG_TOPICS,
  generateIngestToken,
  hasAnyMikrotikEnvConfig,
  pullMikrotikSessionsByConfig,
  reconcileMikrotikSessionHistory,
  resolveEffectiveMikrotikConfig,
  sanitizeHostInput,
  syncCustomerStatusesFromMikrotik,
  validateExternalHardwareUrl,
  validateHostTarget,
  verifyConstantTimeSecret,
  type StoredMikrotikConfig,
} from './networkApi.js';
import {
  buildSingleWebhookSessionUpdate,
  testMikrotikConnection,
} from './mikrotikClient.js';
import {
  mikrotikSyslogManager,
  parseMikrotikSyslogPacket,
  syslogMatchesTopics,
} from './mikrotikSyslog.js';
import {
  createTransportHandshake,
  decryptTransportPayload,
  encryptTransportPayload,
  getTransportSessionKey,
} from './transportCrypto.js';
import {
  base64UrlDecode,
  broadcastWebPush,
  isSubscriptionTargetedByBroadcast,
  resolveVapidKeys,
  validatePushEndpointSyntax,
  type BroadcastPriority,
  type BroadcastTargetMode,
  type StoredBroadcastNotification,
  type StoredPushSubscription,
  type StoredVapidKeys,
  type WebPushPayload,
} from './webPush.js';
import type {
  AdminBroadcastRecord,
  AutoPushConfig,
  Customer,
  EmployeePublic,
  EmployeeNetworkAlertRoute,
  EmployeeRole,
  LinkDownAlertScope,
  MikrotikConnectionMode,
  MikrotikLiveLogItem,
  MikrotikPollingIntervalSec,
  MikrotikSession,
  MikrotikSyslogTopic,
  NavSection,
  NetworkDiagramConfig,
  NetworkNotificationEventItem,
  NotificationAlertKind,
  PaymentMethod,
  PaymentReceipt,
  PonArea,
  PonGroup,
  PonTjBox,
  PushDevicePublic,
  SectionPermissions,
} from '../src/types/portal';
import {
  addDaysToISO,
  DEFAULT_NEW_CONNECTION_DAYS,
  formatLongDate,
  fromBengaliDigits,
  generateInvoiceNo,
  getBangladeshISODate as getLocalISODate,
  normalizeBdMobile,
  parseFlexibleDate,
} from '../src/utils/billing.js';
import {
  findMatchingCustomerForSession,
  formatDowntimeDuration,
  normalizeMacAddress,
  parseMikrotikSessionsPayload,
  sanitizeRouterWebIp,
  sanitizeRouterWebPassword,
  sanitizeRouterWebPort,
  sanitizeRouterWebProtocol,
  stripPppoeRealm,
} from '../src/utils/network.js';
import {
  buildSessionOutageKey,
  clampOfflineNotifyDelaySec,
  DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
  DEFAULT_ROLE_NOTIFICATION_RULES,
  DEFAULT_TIME_OF_DAY_PERIODS,
  detectNetworkTransitionEvents,
  formatNetworkNotificationEvent,
  isCustomerNotificationEnabled,
  isNotificationKindAllowedForEmployee,
  normalizeEmployeeNotificationRules,
  normalizeNotificationMessageTemplates,
  normalizeRoleNotificationRules,
  normalizeTimeOfDayPeriods,
  resolveBroadcastNotificationKind,
  resolveCustomerFiberCoreDetails,
  type NetworkNotificationEvent,
} from '../src/utils/networkNotifications.js';
import {
  buildSessionOnlineLookup,
  GLOBAL_FOLLOWUP_RECIPIENT_ID,
  isUsernameOnlineInMap,
  partitionDueNetworkAlertDeliveries,
  planGlobalStillOfflineFollowup,
  planPendingNetworkAlertDeliveries,
  pruneOnlinePendingDeliveries,
} from './networkAlertRouting.js';
import { createDefaultPonGroups, formatTjLabel } from '../src/utils/pon.js';
import { inferPaymentDateFromUpload, mergeUploadedCustomers } from '../src/utils/uploadMerge.js';

export const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME
);
const ALLOW_PRIVATE_LAN = !IS_SERVERLESS;

const DATA_DIR = process.env.SPEEDNET_DATA_DIR
  ? path.resolve(process.env.SPEEDNET_DATA_DIR)
  : IS_SERVERLESS
    ? path.resolve(os.tmpdir(), 'speednet-rupsha-data')
    : path.resolve(process.cwd(), 'data');
const DB_FILE = path.resolve(DATA_DIR, 'speednet-db.json');
const DB_BACKUP_FILE = path.resolve(DATA_DIR, 'speednet-db.backup.json');

// Confinement check
if (!DB_FILE.startsWith(DATA_DIR + path.sep) || !DB_BACKUP_FILE.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Database path escaped data directory');
}

let lastLocalSavedAt: string | null = null;
let lastLocalWriteError: string | null = null;
let lastIntegrityRepairs: string[] = [];
let recoveredFromBackupOnBoot = false;

function normalizeMobile(mobile: string): string {
  return normalizeBdMobile(mobile);
}

function normalizePin(pin: string): string {
  return fromBengaliDigits(pin).trim();
}

function hashPin(pin: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, actualSalt, 32).toString('hex');
  return { salt: actualSalt, hash };
}

function verifyPin(pin: string, salt: unknown, expectedHash: unknown): boolean {
  const saltStr = String(salt ?? '').trim();
  const hashStr = String(expectedHash ?? '').trim();
  if (!saltStr || !hashStr) return false;
  try {
    const computed = crypto.scryptSync(pin, saltStr, 32);
    const expected = Buffer.from(hashStr, 'hex');
    if (computed.length !== expected.length) return false;
    return crypto.timingSafeEqual(computed, expected);
  } catch {
    return false;
  }
}

function toPublicEmployee(emp: StoredEmployee): EmployeePublic {
  return {
    id: emp.id,
    name: emp.name,
    mobile: emp.mobile,
    role: emp.role,
    active: emp.active,
    permissions: sanitizePermissions(emp.permissions),
    createdAt: emp.createdAt,
  };
}

function createInitialDatabase(): PortalDatabase {
  const { customers, receipts } = createSeedData();
  const defaultAdminMobile = normalizeMobile(process.env.ADMIN_MOBILE || '');

  const envAdminPin = normalizePin(process.env.ADMIN_PIN || '');
  const adminCreds = envAdminPin ? hashPin(envAdminPin) : { salt: '', hash: '' };

  const adminEmployee: StoredEmployee = {
    id: 'emp-admin',
    name: 'আব্দুল কাদের (Admin)',
    mobile: defaultAdminMobile,
    role: 'Admin',
    active: true,
    permissions: { ...ROLE_PERMISSION_PRESETS.Admin },
    pinSalt: adminCreds.salt,
    pinHash: adminCreds.hash,
    createdAt: new Date().toISOString(),
  };

  return {
    adminClaimed: Boolean(envAdminPin),
    customers,
    receipts,
    employees: [adminEmployee],
    pons: createDefaultPonGroups(),
    areas: [],
    tjBoxes: [],
  };
}

function syncEnvAdminOverrides(database: PortalDatabase): boolean {
  let changed = false;
  if (!Array.isArray(database.pons)) {
    database.pons = createDefaultPonGroups();
    changed = true;
  }
  if (!Array.isArray(database.areas)) {
    database.areas = [];
    changed = true;
  }
  if (!Array.isArray(database.tjBoxes)) {
    database.tjBoxes = [];
    changed = true;
  }
  for (const emp of database.employees) {
    if (typeof emp.permissions?.appsScript !== 'boolean') {
      emp.permissions = {
        ...emp.permissions,
        appsScript: emp.role === 'Admin' || Boolean(emp.permissions?.dataUpload),
      };
      changed = true;
    }
    if (typeof emp.permissions?.discord !== 'boolean') {
      emp.permissions = {
        ...emp.permissions,
        discord: emp.role === 'Admin',
      };
      changed = true;
    }
    if (typeof emp.permissions?.pon !== 'boolean') {
      emp.permissions = {
        ...emp.permissions,
        pon: emp.role === 'Admin' || Boolean(emp.permissions?.customers),
      };
      changed = true;
    }
    if (typeof emp.permissions?.mikrotik !== 'boolean') {
      emp.permissions = {
        ...emp.permissions,
        mikrotik: emp.role === 'Admin' || emp.role === 'Support',
      };
      changed = true;
    }
    if (typeof emp.permissions?.networkDiagram !== 'boolean') {
      emp.permissions = {
        ...emp.permissions,
        networkDiagram:
          emp.role === 'Admin' ||
          emp.role === 'Support' ||
          Boolean(emp.permissions?.pon),
      };
      changed = true;
    }
  }
  const envMobileRaw = (process.env.ADMIN_MOBILE || '').trim();
  const envPinRaw = normalizePin(process.env.ADMIN_PIN || '');
  const admin = database.employees.find((e) => e.id === 'emp-admin');
  if (admin) {
    if (!admin.permissions.appsScript) {
      admin.permissions.appsScript = true;
      changed = true;
    }
    if (!admin.permissions.discord) {
      admin.permissions.discord = true;
      changed = true;
    }
    if (!admin.permissions.pon) {
      admin.permissions.pon = true;
      changed = true;
    }
    if (!admin.permissions.networkDiagram) {
      admin.permissions.networkDiagram = true;
      changed = true;
    }
    if (!admin.permissions.mikrotik) {
      admin.permissions.mikrotik = true;
      changed = true;
    }
    if (envMobileRaw) {
      const normalizedEnvMobile = normalizeMobile(envMobileRaw);
      if (normalizedEnvMobile.length >= 10 && admin.mobile !== normalizedEnvMobile) {
        admin.mobile = normalizedEnvMobile;
        changed = true;
      }
    }
    if (envPinRaw) {
      if (!database.adminClaimed) {
        database.adminClaimed = true;
        changed = true;
      }
      if (!admin.active) {
        admin.active = true;
        changed = true;
      }
    }
  }
  return changed;
}

function saveDatabase(database: PortalDatabase): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const serialized = JSON.stringify(database, null, 2);

    // Keep rolling backup of the previous known-good database file before atomic swap
    if (fs.existsSync(DB_FILE)) {
      try {
        const stat = fs.statSync(DB_FILE);
        if (stat.size > 20) {
          fs.copyFileSync(DB_FILE, DB_BACKUP_FILE);
        }
      } catch {
        // Best-effort rolling backup
      }
    }

    const tmpFile = path.resolve(
      DATA_DIR,
      `speednet-db.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}.tmp`
    );
    fs.writeFileSync(tmpFile, serialized, 'utf-8');
    try {
      fs.renameSync(tmpFile, DB_FILE);
    } catch (renameErr) {
      // On Windows, AV/indexers can transiently lock DB_FILE with EPERM/EBUSY during rename
      const code = (renameErr as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        fs.copyFileSync(tmpFile, DB_FILE);
        try {
          fs.unlinkSync(tmpFile);
        } catch {
          // ignore temp cleanup failure
        }
      } else {
        try {
          if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
        } catch {
          // ignore
        }
        throw renameErr;
      }
    }
    lastLocalSavedAt = new Date().toISOString();
    lastLocalWriteError = null;
  } catch (err) {
    // On serverless read-only environments, local disk cache is best-effort only;
    // Google Sheets is the primary persistent store.
    lastLocalWriteError = err instanceof Error ? err.message : String(err);
    console.warn('[Local Cache] Write skipped:', lastLocalWriteError);
  }
}

function tryReadDatabaseFile(filePath: string): {
  raw: string;
  database: PortalDatabase;
  repairs: string[];
} | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsedRaw = JSON.parse(raw) as PortalDatabase;
    if (!parsedRaw || !Array.isArray(parsedRaw.customers) || !Array.isArray(parsedRaw.employees)) {
      return null;
    }
    const { database, report } = sanitizeAndNormalizeDatabase(parsedRaw);
    return { raw, database, repairs: report.repairs };
  } catch {
    return null;
  }
}

function loadDatabase(): PortalDatabase {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(DB_FILE) && !fs.existsSync(DB_BACKUP_FILE)) {
      const initial = createInitialDatabase();
      saveDatabase(initial);
      return initial;
    }

    let loaded = tryReadDatabaseFile(DB_FILE);
    let recovered = false;
    if (!loaded) {
      loaded = tryReadDatabaseFile(DB_BACKUP_FILE);
      if (loaded) {
        recovered = true;
        recoveredFromBackupOnBoot = true;
        console.warn('[Local DB] Primary speednet-db.json was unreadable; recovered cleanly from speednet-db.backup.json.');
      }
    }
    if (!loaded) {
      const initial = createInitialDatabase();
      saveDatabase(initial);
      return initial;
    }

    const { raw, database: parsed, repairs } = loaded;
    lastIntegrityRepairs = repairs;
    const hadNonIsoDate = raw.includes('GMT+');
    const envChanged = syncEnvAdminOverrides(parsed);
    if (envChanged || hadNonIsoDate || recovered || repairs.length > 0) {
      saveDatabase(parsed);
    } else if (fs.existsSync(DB_FILE)) {
      lastLocalSavedAt = fs.statSync(DB_FILE).mtime.toISOString();
    }
    return parsed;
  } catch {
    const initial = createInitialDatabase();
    saveDatabase(initial);
    return initial;
  }
}

let db: PortalDatabase = loadDatabase();
let sheetsSyncQueue: Promise<unknown> = Promise.resolve();
let hasHydratedFromSheets = false;
let lastHydratedAt = 0;
let hydrationInFlight: Promise<boolean> | null = null;
let lastSheetsReadError: string | null = null;
let lastSheetsWriteError: string | null = null;
let lastAppsScriptSchemaVersion: string | null = null;

const SERVERLESS_HYDRATE_TTL_MS = 120_000;

function enqueueSheetsOp<T>(fn: () => Promise<T>): Promise<T> {
  const run = sheetsSyncQueue.then(fn, fn);
  sheetsSyncQueue = run.catch(() => undefined);
  return run;
}

let bgSheetsTimer: ReturnType<typeof setTimeout> | null = null;
const networkStreamClients = new Set<Response>();

interface MobileNativeAlertItem {
  id: string;
  title: string;
  body: string;
  severity: 'critical' | 'warning' | 'success' | 'info';
  kind: 'offline' | 'still_offline' | 'online' | 'admin_notice';
  timestamp: string;
}

const mobileNativeAlertQueue: MobileNativeAlertItem[] = [];

function enqueueMobileNativeAlert(item: MobileNativeAlertItem): void {
  if (process.env.SPEEDNET_MOBILE_LOCAL !== '1' && process.env.SPEEDNET_DESKTOP_APP !== '1') {
    return;
  }
  if (!item.id || mobileNativeAlertQueue.some((existing) => existing.id === item.id)) return;
  mobileNativeAlertQueue.unshift(item);
  if (mobileNativeAlertQueue.length > 80) {
    mobileNativeAlertQueue.length = 80;
  }
}

export function getNetworkStreamViewerCount(): number {
  return networkStreamClients.size;
}

function getCurrentNetworkSummary() {
  const summary = buildNetworkConnectionSummary(getMikrotikConfigForRuntime(), {
    neonConfigured: isNeonPostgresConfigured(),
  });
  if (latestMikrotikTelemetry) {
    if (!summary.mikrotikLastSyncAt && latestMikrotikTelemetry.lastSyncAt) {
      summary.mikrotikLastSyncAt = latestMikrotikTelemetry.lastSyncAt;
    }
    if (summary.mikrotikLastPingMs === null && latestMikrotikTelemetry.lastPingMs !== undefined) {
      summary.mikrotikLastPingMs = latestMikrotikTelemetry.lastPingMs;
    }
    if (latestMikrotikTelemetry.paused !== undefined && !db.mikrotikConfig?.apiUrl) {
      summary.mikrotikPaused = latestMikrotikTelemetry.paused;
    }
    if (!summary.mikrotikConfigured && latestMikrotikTelemetry.lastSyncAt) {
      summary.mikrotikConfigured = true;
      if (latestMikrotikTelemetry.routerName) {
        summary.mikrotikRouterName = latestMikrotikTelemetry.routerName;
      }
      if (latestMikrotikTelemetry.mode) {
        summary.mikrotikMode = latestMikrotikTelemetry.mode;
      }
      if (latestMikrotikTelemetry.pollingIntervalSec) {
        summary.mikrotikPollingSec = latestMikrotikTelemetry.pollingIntervalSec;
      }
      if (latestMikrotikTelemetry.autoSyncEnabled !== undefined && !summary.mikrotikPaused) {
        summary.mikrotikAutoSync = latestMikrotikTelemetry.autoSyncEnabled;
      }
    }
  }
  return summary;
}

function buildLiveNetworkStreamPayload(reason: string): string {
  return JSON.stringify({
    reason,
    updatedAt: new Date().toISOString(),
    mikrotikSessions:
      IS_SERVERLESS && !isNeonPostgresConfigured() && !db.mikrotikSessions?.length
        ? []
        : db.mikrotikSessions || [],
    networkEvents: recentNetworkEvents.slice(0, 50),
    networkSummary: getCurrentNetworkSummary(),
  });
}

function broadcastNetworkLiveUpdate(reason: string): void {
  if (networkStreamClients.size === 0) return;
  const payload = buildLiveNetworkStreamPayload(reason);
  const frame = `event: snapshot\ndata: ${payload}\n\n`;
  for (const client of Array.from(networkStreamClients)) {
    if (client.writableEnded || client.destroyed) {
      networkStreamClients.delete(client);
      continue;
    }
    try {
      client.write(frame);
    } catch {
      networkStreamClients.delete(client);
    }
  }
}

function scheduleBackgroundSheetsPush(): void {
  if (bgSheetsTimer) {
    clearTimeout(bgSheetsTimer);
  }
  bgSheetsTimer = setTimeout(() => {
    bgSheetsTimer = null;
    const activeUrl = db.appsScriptUrl;
    if (!isSheetsDatabaseConfigured(activeUrl)) return;
    const snapshot: PortalDatabase = JSON.parse(JSON.stringify(db)) as PortalDatabase;
    void enqueueSheetsOp(() => pushDatabaseToSheets(snapshot, activeUrl))
      .then((res) => {
        if (!res.ok) {
          lastSheetsWriteError = res.error || 'Failed to sync to Google Sheets.';
          console.warn('[Sheets Sync] Background write warning:', lastSheetsWriteError);
          return;
        }
        lastSheetsWriteError = null;
        lastHydratedAt = Date.now();
        lastAppsScriptSchemaVersion = res.schemaVersion || '2.3';
      })
      .catch((err) => {
        lastSheetsWriteError = err instanceof Error ? err.message : String(err);
        console.warn('[Sheets Sync] Background error:', lastSheetsWriteError);
      });
  }, 350);
}

/**
 * Saves locally (write-through cache) and persists to Google Sheets.
 * On persistent Node servers (!IS_SERVERLESS), mutations return immediately after
 * atomic local save and coalesce Google Sheets pushes in the background unless
 * `options.awaitSheets` is explicitly set (e.g. initial setup, upload-sync, config save).
 */
async function persistDatabase(
  database: PortalDatabase,
  options?: { awaitSheets?: boolean }
): Promise<{ ok: boolean; error?: string; schemaVersion?: string }> {
  saveDatabase(database);
  const activeUrl = database.appsScriptUrl;
  if (!isSheetsDatabaseConfigured(activeUrl)) {
    return { ok: true };
  }

  const mustAwait = IS_SERVERLESS || Boolean(options?.awaitSheets);
  if (!mustAwait) {
    scheduleBackgroundSheetsPush();
    return {
      ok: true,
      schemaVersion: lastAppsScriptSchemaVersion || '2.3',
    };
  }

  if (bgSheetsTimer) {
    clearTimeout(bgSheetsTimer);
    bgSheetsTimer = null;
  }
  const snapshot: PortalDatabase = JSON.parse(JSON.stringify(database)) as PortalDatabase;

  try {
    const res = await enqueueSheetsOp(() => pushDatabaseToSheets(snapshot, activeUrl));
    if (!res.ok) {
      lastSheetsWriteError = res.error || 'Failed to sync to Google Sheets.';
      console.warn('[Sheets Sync] Write warning:', lastSheetsWriteError);
      return { ok: false, error: lastSheetsWriteError };
    }
    lastSheetsWriteError = null;
    lastHydratedAt = Date.now();
    lastAppsScriptSchemaVersion = res.schemaVersion || '1.0';
    return { ok: true, schemaVersion: lastAppsScriptSchemaVersion };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    lastSheetsWriteError = msg;
    console.warn('[Sheets Sync] Unexpected error:', msg);
    return { ok: false, error: msg };
  }
}

export async function hydrateFromSheets(pushIfEmpty = false): Promise<boolean> {
  const activeUrl = db.appsScriptUrl;
  if (!isSheetsDatabaseConfigured(activeUrl)) return false;

  const result = await enqueueSheetsOp(() => fetchDatabaseFromSheets(activeUrl));
  if (!result.ok) {
    lastSheetsReadError = result.error || 'Unable to read from Google Sheets.';
    console.warn('[Sheets Sync] Read warning:', lastSheetsReadError);
    return false;
  }

  lastSheetsReadError = null;
  hasHydratedFromSheets = true;
  lastHydratedAt = Date.now();
  lastAppsScriptSchemaVersion = result.schemaVersion || '1.0';

  if (result.empty || !result.database) {
    if (pushIfEmpty) {
      await enqueueSheetsOp(() => pushDatabaseToSheets(db, activeUrl));
    }
    return false;
  }

  const remote = result.database;
  if (
    Array.isArray(remote.customers) &&
    Array.isArray(remote.employees) &&
    remote.employees.length > 0
  ) {
    const hasConfiguredEmployee = remote.employees.some(
      (e) => e.active && Boolean(String(e.pinHash || '').trim())
    );

    // Older scripts may not preserve customer notification preferences; keep local values during migration.
    const isOutdatedRemote = result.schemaVersion !== '2.3';
    const localCustById = new Map(db.customers.map((c) => [c.id, c]));
    const localCustByCustId = new Map(
      db.customers.filter((c) => c.custId).map((c) => [c.custId.toLowerCase(), c])
    );
    const mergedCustomers = isOutdatedRemote
      ? remote.customers.map((rc) => {
          const prev =
            localCustById.get(rc.id) ||
            (rc.custId ? localCustByCustId.get(rc.custId.toLowerCase()) : undefined);
          if (!prev) return rc;
          return {
            ...rc,
            networkNotificationsEnabled:
              typeof rc.networkNotificationsEnabled === 'boolean'
                ? rc.networkNotificationsEnabled
                : prev.networkNotificationsEnabled,
            pppoeUsername: rc.pppoeUsername || prev.pppoeUsername,
            onuMac: rc.onuMac || prev.onuMac,
            tjDistanceMeters: rc.tjDistanceMeters ?? prev.tjDistanceMeters,
            lastLogout: rc.lastLogout || prev.lastLogout,
            routerWebIp: rc.routerWebIp || prev.routerWebIp,
            routerWebPort: rc.routerWebPort ?? prev.routerWebPort,
            routerWebProtocol: rc.routerWebProtocol || prev.routerWebProtocol,
            routerWebPassword: rc.routerWebPassword || prev.routerWebPassword,
          };
        })
      : remote.customers;

    const mergedDb: PortalDatabase = {
      adminClaimed: Boolean(remote.adminClaimed) || hasConfiguredEmployee,
      appsScriptUrl: db.appsScriptUrl,
      discordWebhook: db.discordWebhook,
      discordExpiredWebhook: db.discordExpiredWebhook,
      discordNetworkWebhook: remote.discordNetworkWebhook || db.discordNetworkWebhook,
      mikrotikConfig: db.mikrotikConfig,
      mikrotikSessions: db.mikrotikSessions || [],
      customers: mergedCustomers,
      receipts: Array.isArray(remote.receipts) ? remote.receipts : [],
      employees: remote.employees,
      pons: Array.isArray(remote.pons) ? remote.pons : db.pons || createDefaultPonGroups(),
      areas: Array.isArray(remote.areas) ? remote.areas : db.areas || [],
      tjBoxes: Array.isArray(remote.tjBoxes) ? remote.tjBoxes : db.tjBoxes || [],
      networkDiagram: remote.networkDiagram || db.networkDiagram,
      pushVapidKeys: remote.pushVapidKeys || db.pushVapidKeys,
      pushSubscriptions:
        Array.isArray(remote.pushSubscriptions) && remote.pushSubscriptions.length > 0
          ? remote.pushSubscriptions
          : db.pushSubscriptions || [],
      broadcastNotifications:
        Array.isArray(remote.broadcastNotifications) && remote.broadcastNotifications.length > 0
          ? remote.broadcastNotifications
          : db.broadcastNotifications || [],
      pendingNetworkAlertDeliveries:
        Array.isArray(remote.pendingNetworkAlertDeliveries) &&
        remote.pendingNetworkAlertDeliveries.length > 0
          ? remote.pendingNetworkAlertDeliveries
          : db.pendingNetworkAlertDeliveries || [],
      autoPushConfig: remote.autoPushConfig || db.autoPushConfig,
    };
    const { database: cleanMerged, report } = sanitizeAndNormalizeDatabase(mergedDb);
    db = cleanMerged;
    lastIntegrityRepairs = report.repairs;
    syncEnvAdminOverrides(db);
    initMikrotikRealtimeRuntime();
    saveDatabase(db);
    return true;
  }

  if (pushIfEmpty) {
    await enqueueSheetsOp(() => pushDatabaseToSheets(db, activeUrl));
  }
  return false;
}

async function persistNeonKvSafe(key: string, payload: unknown): Promise<void> {
  if (!isNeonPostgresConfigured()) return;
  if (IS_SERVERLESS) {
    await saveNeonLiveKv(key, payload).catch(() => false);
  } else {
    void saveNeonLiveKv(key, payload).catch(() => false);
  }
}

async function hydrateNeonLiveOnly(): Promise<boolean> {
  if (!isNeonPostgresConfigured()) return false;
  const neonState = await loadNeonLiveState().catch(() => null);
  if (!neonState) return false;
  if (Array.isArray(neonState.mikrotikSessions) && neonState.mikrotikSessions.length > 0) {
    db.mikrotikSessions = neonState.mikrotikSessions;
  }
  if (neonState.mikrotikTelemetry) {
    latestMikrotikTelemetry = neonState.mikrotikTelemetry;
  }
  if (neonState.discordNetworkWebhook) {
    db.discordNetworkWebhook = neonState.discordNetworkWebhook;
  }
  if (neonState.autoPushConfig) {
    db.autoPushConfig = { ...(db.autoPushConfig || {}), ...neonState.autoPushConfig };
  }
  if (Array.isArray(neonState.pendingNetworkAlertDeliveries)) {
    db.pendingNetworkAlertDeliveries = neonState.pendingNetworkAlertDeliveries;
  }
  if (Array.isArray(neonState.pushSubscriptions) && neonState.pushSubscriptions.length > 0) {
    db.pushSubscriptions = neonState.pushSubscriptions;
  }
  if (Array.isArray(neonState.networkEvents) && neonState.networkEvents.length > 0) {
    const existingIds = new Set(recentNetworkEvents.map((e) => e.id));
    recentNetworkEvents = [
      ...neonState.networkEvents.filter((e) => !existingIds.has(e.id)),
      ...recentNetworkEvents,
    ].slice(0, 100);
  }
  return true;
}

/**
 * Ensures the in-memory DB has hydrated from Google Sheets on cold start and overlays
 * fresher Neon PostgreSQL live state on top across Vercel serverless invocations.
 */
export async function ensureHydrated(options?: {
  force?: boolean;
  pushIfEmpty?: boolean;
}): Promise<boolean> {
  let hydratedSheets = false;
  const activeUrl = db.appsScriptUrl;
  if (isSheetsDatabaseConfigured(activeUrl)) {
    const force = Boolean(options?.force);
    const isStale =
      IS_SERVERLESS && Date.now() - lastHydratedAt > SERVERLESS_HYDRATE_TTL_MS;

    if (force || !hasHydratedFromSheets || isStale) {
      if (!hydrationInFlight) {
        const shouldPushIfEmpty =
          options?.pushIfEmpty !== undefined ? options.pushIfEmpty : !hasHydratedFromSheets;
        hydrationInFlight = hydrateFromSheets(shouldPushIfEmpty).finally(() => {
          hydrationInFlight = null;
        });
      }
      hydratedSheets = await hydrationInFlight;
    }
  }

  // Always overlay Neon PostgreSQL live state AFTER Sheets hydration so live telemetry,
  // Discord network webhook, notification rules, pending 2nd reminders & push devices never get overwritten
  if (
    isNeonPostgresConfigured() &&
    (hydratedSheets || !hasHydratedFromSheets || options?.force || IS_SERVERLESS)
  ) {
    await hydrateNeonLiveOnly();
  }

  return hydratedSheets;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.get('x-forwarded-proto') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return proto === 'https';
}

function setSessionCookie(res: Response, token: string, req?: Request): void {
  const maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000);
  const secure = req ? isHttpsRequest(req) : true;
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    ...(secure ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: Response, req?: Request): void {
  const secure = req ? isHttpsRequest(req) : true;
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    ...(secure ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function maskAppsScriptUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const parts = parsed.pathname.split('/');
    const idx = parts.indexOf('s');
    if (idx !== -1 && parts[idx + 1]) {
      const token = parts[idx + 1];
      parts[idx + 1] =
        token.length > 8 ? `${token.slice(0, 4)}••••${token.slice(-4)}` : '••••';
    }
    return `${parsed.origin}${parts.join('/')}`;
  } catch {
    return '••••';
  }
}

function getClientIp(req: Request): string {
  const forwarded = String(req.get('x-forwarded-for') || '')
    .split(',')[0]
    .trim();
  return forwarded || req.ip || req.socket?.remoteAddress || 'unknown';
}

function createSlidingRateLimiter(maxAttempts: number, windowMs: number) {
  const buckets = new Map<string, number[]>();
  const prune = (nowMs: number) => {
    if (buckets.size < 500) return;
    for (const [k, stamps] of buckets.entries()) {
      const active = stamps.filter((t) => nowMs - t < windowMs);
      if (active.length === 0) buckets.delete(k);
      else buckets.set(k, active);
    }
  };
  return {
    check(key: string, nowMs: number = Date.now()): { allowed: boolean; retryAfterSec: number } {
      prune(nowMs);
      const list = (buckets.get(key) || []).filter((t) => nowMs - t < windowMs);
      if (list.length >= maxAttempts) {
        const oldest = list[0];
        const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
        return { allowed: false, retryAfterSec };
      }
      return { allowed: true, retryAfterSec: 0 };
    },
    hit(key: string, nowMs: number = Date.now()): void {
      const list = (buckets.get(key) || []).filter((t) => nowMs - t < windowMs);
      list.push(nowMs);
      buckets.set(key, list);
    },
    reset(key: string): void {
      buckets.delete(key);
    },
  };
}

function verifyCsrfForCookieMutation(req: Request): boolean {
  const requestedWith = req.get('x-requested-with');
  if (requestedWith !== 'SpeedNetPortal') {
    return false;
  }
  const originHeader = req.get('origin');
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host;
      const expectedHost = (req.get('x-forwarded-host') || req.get('host') || '')
        .split(',')[0]
        .trim();
      if (expectedHost && originHost !== expectedHost) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function getAuthenticatedEmployee(
  req: Request
): { employee: StoredEmployee; viaCookie: boolean } | null {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    if (token) {
      const verified = verifySessionToken(token);
      if (verified) {
        const emp = db.employees.find((e) => e.id === verified.employeeId && e.active);
        if (emp) {
          emp.permissions = sanitizePermissions(emp.permissions);
          return { employee: emp, viaCookie: false };
        }
      }
    }
  }

  const cookieToken = parseSessionCookie(req.headers.cookie);
  if (cookieToken) {
    const verified = verifySessionToken(cookieToken);
    if (verified) {
      const emp = db.employees.find((e) => e.id === verified.employeeId && e.active);
      if (emp) {
        emp.permissions = sanitizePermissions(emp.permissions);
        return { employee: emp, viaCookie: true };
      }
    }
  }

  return null;
}

interface AuthedRequest extends Request {
  employee?: StoredEmployee;
}

async function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
    let authResult = getAuthenticatedEmployee(req);
    if (authResult) {
      // Already verified locally — keep serverless data fresh in background on GET reads only
      // (never fire async hydration on mutations where it could race with a write!)
      if (!isMutation && IS_SERVERLESS && Date.now() - lastHydratedAt > SERVERLESS_HYDRATE_TTL_MS) {
        void ensureHydrated({ pushIfEmpty: false });
      }
    } else {
      await ensureHydrated({ pushIfEmpty: false });
      authResult = getAuthenticatedEmployee(req);
      if (!authResult && isSheetsDatabaseConfigured(db.appsScriptUrl)) {
        // Re-check once against live Google Sheet in case employee was added on another instance
        await ensureHydrated({ force: true, pushIfEmpty: false });
        authResult = getAuthenticatedEmployee(req);
      }
    }
    if (!authResult) {
      const errorMsg =
        IS_SERVERLESS && !hasStableSessionKey()
          ? 'সেশন বিচ্ছিন্ন হয়েছে। Vercel-এ স্থায়ী লগইন ও Google Sheet কানেকশনের জন্য Vercel Project Settings -> Environment Variables-এ GOOGLE_APPS_SCRIPT_URL যোগ করে Redeploy করুন।'
          : 'Authentication required. Please log in.';
      res.status(401).json({ error: errorMsg });
      return;
    }

    if (authResult.viaCookie && isMutation && !verifyCsrfForCookieMutation(req)) {
      res.status(403).json({ error: 'Cross-site request rejected. Please refresh the portal.' });
      return;
    }

    req.employee = authResult.employee;
    next();
  } catch (err) {
    next(err);
  }
}

function requirePermission(section: NavSection) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const emp = req.employee;
    if (!emp || !emp.permissions[section]) {
      res.status(403).json({ error: `Permission denied for section: ${section}` });
      return;
    }
    next();
  };
}

function isEnvAdminOverrideActive(): boolean {
  return Boolean(normalizePin(process.env.ADMIN_PIN || ''));
}

function sanitizePermissions(input: unknown): SectionPermissions {
  const obj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return {
    dashboard: Boolean(obj.dashboard),
    dueAlert: Boolean(obj.dueAlert),
    notifications: obj.notifications === undefined ? true : Boolean(obj.notifications),
    accounts: Boolean(obj.accounts),
    paidCustomers: Boolean(obj.paidCustomers),
    customers: Boolean(obj.customers),
    pon: Boolean(obj.pon),
    networkDiagram: Boolean(obj.networkDiagram),
    mikrotik: Boolean(obj.mikrotik),
    dataUpload: Boolean(obj.dataUpload),
    appsScript: Boolean(obj.appsScript),
    discord: Boolean(obj.discord),
    employees: Boolean(obj.employees),
  };
}

const VALID_METHODS: PaymentMethod[] = ['Online', 'Cash', 'bKash', 'Nagad', 'Bank'];
const VALID_ROLES: EmployeeRole[] = ['Admin', 'Accounts', 'Collector', 'Support', 'Custom'];

let discordScheduleInFlight = false;
let networkSyncInFlight = false;
let networkAlertDeliveryInFlight = false;
const DEFAULT_AUTO_PUSH_CONFIG: AutoPushConfig = {
  enabled: true,
  notifyConnectionDown: true,
  notifyConnectionOnline: true,
  notifyAdminNotice: true,
  notifyHighDb: false,
  includeWeakDb: false,
  highLossThresholdDbm: -28,
  linkDownScope: 'all',
  offlineNotifyDelaySec: 0,
  smsGatewayUrl: '',
  smsAdminMobile: '',
  smsRelayDiscord: false,
  messageTemplates: DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
  timePeriods: DEFAULT_TIME_OF_DAY_PERIODS,
  inAppPopupsEnabled: true,
  employeeRoutingEnabled: false,
  employeeAlertRoutes: [],
  stillOfflineFollowupDelaySec: 0,
  roleNotificationRules: DEFAULT_ROLE_NOTIFICATION_RULES,
  employeeNotificationRules: {},
};

function parseEmployeeAlertRoutes(
  input: unknown
): EmployeeNetworkAlertRoute[] | undefined {
  if (!Array.isArray(input) || input.length > 200) return undefined;
  const activeEmployeeIds = new Set(
    db.employees
      .filter(
        (employee) =>
          employee.active &&
          employee.role !== 'Admin' &&
          sanitizePermissions(employee.permissions).notifications
      )
      .map((employee) => employee.id)
  );
  const seen = new Set<string>();
  const routes: EmployeeNetworkAlertRoute[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return undefined;
    const route = raw as Record<string, unknown>;
    const employeeId = typeof route.employeeId === 'string' ? route.employeeId.trim() : '';
    const delaySec = route.delaySec;
    if (
      !employeeId ||
      !activeEmployeeIds.has(employeeId) ||
      seen.has(employeeId) ||
      typeof delaySec !== 'number' ||
      !Number.isInteger(delaySec) ||
      delaySec < 0 ||
      delaySec > 86_400
    ) {
      return undefined;
    }
    seen.add(employeeId);
    routes.push({ employeeId, delaySec });
  }
  return routes;
}

function getResolvedAutoPushConfig(): AutoPushConfig {
  const saved = db.autoPushConfig;
  if (!saved) return { ...DEFAULT_AUTO_PUSH_CONFIG };
  const linkDownScope: LinkDownAlertScope =
    saved.linkDownScope === 'specific' ||
    saved.linkDownScope === 'off' ||
    saved.linkDownScope === 'all'
      ? saved.linkDownScope
      : 'all';
  return {
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : DEFAULT_AUTO_PUSH_CONFIG.enabled,
    notifyConnectionDown:
      typeof saved.notifyConnectionDown === 'boolean'
        ? saved.notifyConnectionDown
        : DEFAULT_AUTO_PUSH_CONFIG.notifyConnectionDown,
    notifyConnectionOnline:
      typeof saved.notifyConnectionOnline === 'boolean'
        ? saved.notifyConnectionOnline
        : DEFAULT_AUTO_PUSH_CONFIG.notifyConnectionOnline,
    notifyAdminNotice:
      typeof saved.notifyAdminNotice === 'boolean'
        ? saved.notifyAdminNotice
        : DEFAULT_AUTO_PUSH_CONFIG.notifyAdminNotice,
    notifyHighDb:
      typeof saved.notifyHighDb === 'boolean'
        ? saved.notifyHighDb
        : DEFAULT_AUTO_PUSH_CONFIG.notifyHighDb,
    includeWeakDb:
      typeof saved.includeWeakDb === 'boolean'
        ? saved.includeWeakDb
        : DEFAULT_AUTO_PUSH_CONFIG.includeWeakDb,
    highLossThresholdDbm:
      typeof saved.highLossThresholdDbm === 'number' &&
      saved.highLossThresholdDbm <= -20 &&
      saved.highLossThresholdDbm >= -35
        ? saved.highLossThresholdDbm
        : DEFAULT_AUTO_PUSH_CONFIG.highLossThresholdDbm,
    linkDownScope,
    offlineNotifyDelaySec: clampOfflineNotifyDelaySec(saved.offlineNotifyDelaySec),
    smsGatewayUrl: typeof saved.smsGatewayUrl === 'string' ? saved.smsGatewayUrl : '',
    smsAdminMobile: typeof saved.smsAdminMobile === 'string' ? saved.smsAdminMobile : '',
    smsRelayDiscord: Boolean(saved.smsRelayDiscord),
    messageTemplates: normalizeNotificationMessageTemplates(saved.messageTemplates),
    timePeriods: normalizeTimeOfDayPeriods(saved.timePeriods),
    inAppPopupsEnabled:
      typeof saved.inAppPopupsEnabled === 'boolean'
        ? saved.inAppPopupsEnabled
        : DEFAULT_AUTO_PUSH_CONFIG.inAppPopupsEnabled,
    employeeRoutingEnabled:
      typeof saved.employeeRoutingEnabled === 'boolean'
        ? saved.employeeRoutingEnabled
        : DEFAULT_AUTO_PUSH_CONFIG.employeeRoutingEnabled,
    employeeAlertRoutes:
      parseEmployeeAlertRoutes(saved.employeeAlertRoutes) ||
      DEFAULT_AUTO_PUSH_CONFIG.employeeAlertRoutes,
    stillOfflineFollowupDelaySec: clampOfflineNotifyDelaySec(
      saved.stillOfflineFollowupDelaySec ?? DEFAULT_AUTO_PUSH_CONFIG.stillOfflineFollowupDelaySec
    ),
    roleNotificationRules: normalizeRoleNotificationRules(saved.roleNotificationRules),
    employeeNotificationRules: normalizeEmployeeNotificationRules(saved.employeeNotificationRules),
  };
}

function filterEligiblePushSubscriptions(
  subs: StoredPushSubscription[],
  kinds: NotificationAlertKind | NotificationAlertKind[],
  autoCfg: AutoPushConfig
): StoredPushSubscription[] {
  const kindList = Array.isArray(kinds) ? kinds : [kinds];
  return subs.filter((sub) => {
    if (sub.enabled === false) return false;
    const emp = db.employees.find((e) => e.id === sub.employeeId && e.active);
    if (!emp) return false;
    return kindList.some((k) => isNotificationKindAllowedForEmployee(emp, k, autoCfg));
  });
}

let lastScheduledNetworkSyncAt = 0;
let lastMikrotikPollAt = 0;
let recentNetworkEvents: NetworkNotificationEvent[] = [];
let recentMikrotikLogs: MikrotikLiveLogItem[] = [];
let latestMikrotikTelemetry: NeonMikrotikTelemetry | null = null;
let serverOutageTrackingInitialized = false;
const serverNotifiedOutageKeys = new Set<string>();

const ALLOWED_SYSLOG_TOPICS: readonly MikrotikSyslogTopic[] = [
  'info',
  'error',
  'warning',
  'pppoe',
  'critical',
];

let syslogRuntimeInitialized = false;

function pushMikrotikLog(
  entry: Omit<MikrotikLiveLogItem, 'id' | 'timestamp'> & { id?: string; timestamp?: string }
): MikrotikLiveLogItem {
  const item: MikrotikLiveLogItem = {
    id: entry.id || `mklog-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
    topic: entry.topic || 'info',
    level: entry.level || 'info',
    source: entry.source || 'api',
    message: entry.message,
    ...(entry.username ? { username: entry.username } : {}),
  };
  recentMikrotikLogs = [item, ...recentMikrotikLogs].slice(0, 100);
  return item;
}

function normalizeConnectionMode(raw: unknown): MikrotikConnectionMode {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'native' || s === 'hybrid' || s === 'push' || s === 'rest') {
    return s;
  }
  return 'rest';
}

function normalizePollingIntervalSec(raw: unknown): MikrotikPollingIntervalSec {
  const n = Number(raw);
  if (n === 3 || n === 5 || n === 10 || n === 30) {
    return n;
  }
  return 10;
}

function normalizeSyslogTopics(raw: unknown): MikrotikSyslogTopic[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_SYSLOG_TOPICS];
  }
  const set = new Set<MikrotikSyslogTopic>();
  for (const item of raw) {
    const t = String(item ?? '').trim().toLowerCase() as MikrotikSyslogTopic;
    if ((ALLOWED_SYSLOG_TOPICS as readonly string[]).includes(t)) {
      set.add(t);
    }
  }
  return set.size > 0 ? Array.from(set) : [...DEFAULT_SYSLOG_TOPICS];
}

function parseOptionalPort(raw: unknown, fallback: number): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

function handleIncomingSyslogPacket(parsed: ReturnType<typeof parseMikrotikSyslogPacket>): void {
  const cfg = getMikrotikConfigForRuntime();
  if (!cfg || cfg.realTimePushEnabled === false || cfg.syslogEnabled !== true) {
    return;
  }
  const topics = normalizeSyslogTopics(cfg.syslogTopics);
  if (!syslogMatchesTopics(parsed.item.topic, topics)) {
    return;
  }
  cfg.lastSyslogAt = parsed.item.timestamp;
  pushMikrotikLog(parsed.item);

  if (parsed.pppoeUser && cfg.triggerPppoeAlert !== false) {
    const prevSessions = db.mikrotikSessions || [];
    const nextSessions = buildSingleWebhookSessionUpdate({
      existingSessions: prevSessions,
      username: parsed.pppoeUser,
      online: parsed.pppoeOnline !== false,
      lastLog: parsed.item.message,
    });
    db.mikrotikSessions = nextSessions;
    recordServerNetworkTransitions({ prevSessions, nextSessions });
    syncCustomerStatusesFromMikrotik(db.customers, nextSessions, getLocalISODate());
    saveDatabase(db);
    broadcastNetworkLiveUpdate('syslog-pppoe');
  }
}

export function initMikrotikRealtimeRuntime(): void {
  syslogRuntimeInitialized = true;
  const cfg = getMikrotikConfigForRuntime();
  const enabled = Boolean(
    !IS_SERVERLESS &&
      cfg &&
      !cfg.paused &&
      !cfg.isDisconnected &&
      cfg.realTimePushEnabled !== false &&
      cfg.syslogEnabled === true
  );
  const port =
    cfg?.syslogPort && Number.isInteger(cfg.syslogPort) && cfg.syslogPort >= 1 && cfg.syslogPort <= 65535
      ? cfg.syslogPort
      : 514;
  mikrotikSyslogManager.sync({
    enabled,
    port,
    isServerless: IS_SERVERLESS,
    onPacket: handleIncomingSyslogPacket,
  });
}

function getMikrotikPersistenceSource(): 'sheets' | 'env' | 'local' | 'neon' | 'device' {
  if (hasAnyMikrotikEnvConfig()) return 'env';
  if (isNeonPostgresConfigured()) return 'neon';
  if (IS_SERVERLESS && db.mikrotikConfig?.apiUrl) return 'device';
  return 'local';
}

function getMikrotikConfigForRuntime() {
  if (IS_SERVERLESS && !db.mikrotikConfig?.apiUrl && !db.mikrotikConfig?.paused) {
    return undefined;
  }
  return db.mikrotikConfig;
}

function buildNonSecretMikrotikTelemetry(): NeonMikrotikTelemetry {
  const cfg = db.mikrotikConfig;
  const prev = latestMikrotikTelemetry;
  return {
    ...(cfg?.lastSyncAt || prev?.lastSyncAt ? { lastSyncAt: cfg?.lastSyncAt || prev?.lastSyncAt } : {}),
    ...(cfg?.lastWebhookAt || prev?.lastWebhookAt
      ? { lastWebhookAt: cfg?.lastWebhookAt || prev?.lastWebhookAt }
      : {}),
    ...(cfg?.lastPingMs !== undefined
      ? { lastPingMs: cfg.lastPingMs }
      : prev?.lastPingMs !== undefined
        ? { lastPingMs: prev.lastPingMs }
        : {}),
    ...(cfg?.lastError ? { lastError: cfg.lastError } : {}),
    ...(cfg?.routerName || prev?.routerName ? { routerName: cfg?.routerName || prev?.routerName } : {}),
    ...(cfg?.mode || prev?.mode ? { mode: cfg?.mode || prev?.mode } : {}),
    ...(cfg?.pollingIntervalSec || prev?.pollingIntervalSec
      ? { pollingIntervalSec: cfg?.pollingIntervalSec || prev?.pollingIntervalSec }
      : {}),
    ...(cfg?.autoSyncEnabled !== undefined
      ? { autoSyncEnabled: cfg.autoSyncEnabled }
      : prev?.autoSyncEnabled !== undefined
        ? { autoSyncEnabled: prev.autoSyncEnabled }
        : {}),
    ...(cfg?.paused !== undefined
      ? { paused: cfg.paused }
      : prev?.paused !== undefined
        ? { paused: prev.paused }
        : {}),
    ...(cfg?.routerInfo || prev?.routerInfo ? { routerInfo: cfg?.routerInfo || prev?.routerInfo } : {}),
  };
}

function compactSessionsForNeon(sessions: MikrotikSession[]): MikrotikSession[] {
  if (!Array.isArray(sessions) || sessions.length === 0) return [];
  // Keep every portal customer's matched session first (fast ~15KB payload even on 1000+ router accounts)
  const portalMatched: MikrotikSession[] = [];
  const otherOnline: MikrotikSession[] = [];
  const seen = new Set<string>();
  for (const s of sessions) {
    const key = String(s.username || '').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const matched = findMatchingCustomerForSession(s, db.customers);
    if (matched) {
      portalMatched.push(s);
    } else if (otherOnline.length < 60 && s.online) {
      otherOnline.push({
        id: s.id,
        username: s.username,
        online: s.online,
        ipAddress: s.ipAddress,
        uptime: s.uptime,
        ...(s.rxBytes !== undefined ? { rxBytes: s.rxBytes } : {}),
        ...(s.txBytes !== undefined ? { txBytes: s.txBytes } : {}),
        ...(s.downloadBytes !== undefined ? { downloadBytes: s.downloadBytes } : {}),
        ...(s.uploadBytes !== undefined ? { uploadBytes: s.uploadBytes } : {}),
        ...(s.uploadRateBps !== undefined ? { uploadRateBps: s.uploadRateBps } : {}),
        ...(s.downloadRateBps !== undefined ? { downloadRateBps: s.downloadRateBps } : {}),
        ...(s.lastSeenAt ? { lastSeenAt: s.lastSeenAt } : {}),
      });
    }
  }
  return portalMatched.length > 0 ? [...portalMatched, ...otherOnline] : sessions.slice(0, 200);
}

function getCurrentMikrotikSnapshot() {
  const syslogState = mikrotikSyslogManager.getStatus();
  const snap = buildMikrotikPublicSnapshot(
    getMikrotikConfigForRuntime(),
    IS_SERVERLESS && !isNeonPostgresConfigured() && !db.mikrotikSessions?.length
      ? []
      : db.mikrotikSessions || [],
    {
      syslogListening: syslogState.listening,
      syslogError: syslogState.error || undefined,
      recentLogs: recentMikrotikLogs.slice(0, 40),
      persistedVia: getMikrotikPersistenceSource(),
      isServerless: IS_SERVERLESS,
      hasEnvConfig: hasAnyMikrotikEnvConfig(),
      neonConfigured: isNeonPostgresConfigured(),
    }
  );
  if (latestMikrotikTelemetry) {
    if (!snap.lastSyncAt && latestMikrotikTelemetry.lastSyncAt) {
      snap.lastSyncAt = latestMikrotikTelemetry.lastSyncAt;
    }
    if (!snap.lastWebhookAt && latestMikrotikTelemetry.lastWebhookAt) {
      snap.lastWebhookAt = latestMikrotikTelemetry.lastWebhookAt;
    }
    if (snap.lastPingMs === null && latestMikrotikTelemetry.lastPingMs !== undefined) {
      snap.lastPingMs = latestMikrotikTelemetry.lastPingMs;
    }
    if (!snap.routerInfo && latestMikrotikTelemetry.routerInfo) {
      snap.routerInfo = latestMikrotikTelemetry.routerInfo;
    }
    if (latestMikrotikTelemetry.paused !== undefined && !db.mikrotikConfig?.apiUrl) {
      snap.paused = latestMikrotikTelemetry.paused;
    }
    if (
      !snap.configured &&
      (latestMikrotikTelemetry.lastSyncAt ||
        latestMikrotikTelemetry.routerInfo ||
        (db.mikrotikSessions?.length || 0) > 0)
    ) {
      snap.configured = true;
    }
    if (!db.mikrotikConfig?.apiUrl) {
      if (latestMikrotikTelemetry.routerName) snap.routerName = latestMikrotikTelemetry.routerName;
      if (latestMikrotikTelemetry.mode) snap.mode = latestMikrotikTelemetry.mode;
      if (latestMikrotikTelemetry.pollingIntervalSec) {
        snap.pollingIntervalSec = latestMikrotikTelemetry.pollingIntervalSec;
      }
      if (latestMikrotikTelemetry.autoSyncEnabled !== undefined) {
        snap.autoSyncEnabled = latestMikrotikTelemetry.autoSyncEnabled;
      }
    }
  }
  return snap;
}

function getResolvedDiscordNetworkConfig() {
  const envEnabledRaw = String(process.env.DISCORD_NETWORK_WEBHOOK_ENABLED || '').trim().toLowerCase();
  const envEnabled = envEnabledRaw === '' ? true : envEnabledRaw !== 'false';
  const saved = db.discordNetworkWebhook;
  const autoCfg = getResolvedAutoPushConfig();
  const resolved = getResolvedNetworkDiscordWebhook(
    saved,
    db.discordWebhook,
    Boolean(autoCfg.smsRelayDiscord)
  );
  return {
    resolved,
    enabled: saved ? Boolean(saved.enabled) : Boolean(resolved.url) && envEnabled,
    notifyOffline: saved ? saved.notifyOffline !== false : true,
    notifyOnline: saved ? saved.notifyOnline !== false : true,
    notifyStillOffline: saved ? saved.notifyStillOffline !== false : true,
    lastSentAt: saved?.lastSentAt || null,
    lastError: saved?.lastError || null,
  };
}

async function sendDiscordNetworkAlert(
  events: NetworkNotificationEventItem[],
  kind: 'offline' | 'still_offline' | 'online'
): Promise<boolean> {
  if (events.length === 0) return false;
  const netCfg = getResolvedDiscordNetworkConfig();
  if (!netCfg.enabled || !netCfg.resolved.url) return false;
  if (kind === 'offline' && !netCfg.notifyOffline) return false;
  if (kind === 'still_offline' && !netCfg.notifyStillOffline) return false;
  if (kind === 'online' && !netCfg.notifyOnline) return false;

  const payload = buildNetworkAlertDiscordPayload(events, kind);
  try {
    const resp = await fetch(netCfg.resolved.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(6500),
    });
    const nowIso = new Date().toISOString();
    if (!resp.ok) {
      if (db.discordNetworkWebhook) {
        db.discordNetworkWebhook.lastError = `Discord HTTP ${resp.status}`;
      }
      return false;
    }
    if (db.discordNetworkWebhook) {
      db.discordNetworkWebhook.lastSentAt = nowIso;
      db.discordNetworkWebhook.lastError = undefined;
    }
    return true;
  } catch (err) {
    if (db.discordNetworkWebhook) {
      db.discordNetworkWebhook.lastError = err instanceof Error ? err.message : String(err);
    }
    return false;
  }
}

async function sendRoutedNetworkAlert(
  event: NetworkNotificationEventItem,
  employeeId: string,
  phase: PendingNetworkAlertDelivery['phase'],
  vapid: StoredVapidKeys
): Promise<{ record: StoredBroadcastNotification; expiredIds: string[] }> {
  const employee = db.employees.find((item) => item.id === employeeId && item.active);
  if (!employee) {
    throw new Error(`Employee ${employeeId} is no longer active for alert delivery.`);
  }
  const autoCfg = getResolvedAutoPushConfig();
  const alertKind: NotificationAlertKind =
    phase === 'followup'
      ? 'still_offline'
      : event.type === 'connection_online'
        ? 'online'
        : 'offline';
  const employeeAllowed = isNotificationKindAllowedForEmployee(employee, alertKind, autoCfg);
  const eventToFormat =
    phase === 'followup' && event.outageStartedAt
      ? {
          ...event,
          downTime: formatDowntimeDuration(event.outageStartedAt, undefined, Date.now()),
        }
      : event;
  const formatted = formatNetworkNotificationEvent(
    eventToFormat,
    autoCfg.messageTemplates,
    Date.now(),
    autoCfg.timePeriods
  );
  const id = `auto-route-${phase}-${event.id}-${employeeId}`;
  const subs = employeeAllowed
    ? (db.pushSubscriptions || []).filter(
        (sub) => sub.employeeId === employeeId && sub.enabled !== false
      )
    : [];
  const stats =
    subs.length > 0
      ? await broadcastWebPush(
          subs,
          {
            title: formatted.title,
            body: formatted.body,
            tag: `broadcast-${id}`,
            severity: event.severity,
            priority: event.severity === 'critical' ? 'urgent' : event.severity === 'warning' ? 'warning' : 'info',
            url: '/#notifications',
            broadcastId: id,
            sentByName: 'Auto Network Alert',
            timestamp: new Date().toISOString(),
          },
          vapid
        )
      : { targeted: 0, pushDelivered: 0, pushFailed: 0, expiredIds: [] };
  return {
    record: {
      id,
      title: formatted.title,
      body: formatted.body,
      priority: event.severity === 'critical' ? 'urgent' : event.severity === 'warning' ? 'warning' : 'info',
      targetMode: 'employee',
      targetValue: employeeId,
      sentById: 'system-auto',
      sentByName: 'Auto Network Alert',
      createdAt: new Date().toISOString(),
      delivery: {
        targeted: stats.targeted,
        pushDelivered: stats.pushDelivered,
        pushFailed: stats.pushFailed,
        prunedExpired: stats.expiredIds.length,
      },
    },
    expiredIds: stats.expiredIds,
  };
}

async function processPendingNetworkAlertDeliveries(): Promise<void> {
  if (networkAlertDeliveryInFlight) return;
  const pending = db.pendingNetworkAlertDeliveries || [];
  if (pending.length === 0) return;
  const autoCfg = getResolvedAutoPushConfig();
  const hasGlobalFollowup = (autoCfg.stillOfflineFollowupDelaySec || 0) > 0;
  if (
    !autoCfg.enabled ||
    !autoCfg.notifyConnectionDown ||
    autoCfg.linkDownScope === 'off' ||
    (!autoCfg.employeeRoutingEnabled && !hasGlobalFollowup)
  ) {
    db.pendingNetworkAlertDeliveries = [];
    await persistDatabase(db);
    if (isNeonPostgresConfigured()) {
      void saveNeonLiveKv('pending_network_alerts', []);
    }
    return;
  }

  networkAlertDeliveryInFlight = true;
  try {
    const sessionOnlineByUsername = buildSessionOnlineLookup(db.mikrotikSessions || []);
    const partition = partitionDueNetworkAlertDeliveries(
      pending,
      autoCfg.employeeAlertRoutes || [],
      sessionOnlineByUsername,
      hasGlobalFollowup,
      Date.now(),
      { employeeRoutingEnabled: Boolean(autoCfg.employeeRoutingEnabled) }
    );
    const remaining = [...partition.remaining];
    const newRecords: StoredBroadcastNotification[] = [];
    const expiredIds = new Set<string>();
    const firedGlobalStillOffline: NetworkNotificationEvent[] = [];
    const { keys: vapid, created } = resolveVapidKeys(db.pushVapidKeys);
    if (created || !db.pushVapidKeys) db.pushVapidKeys = vapid;
    const allSubs = Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : [];

    for (let offset = 0; offset < partition.due.length; offset += 20) {
      const results = await Promise.all(
        partition.due.slice(offset, offset + 20).map(async (delivery) => {
          // Re-verify live online state immediately before firing 2nd reminder — never fire if user came online!
          const liveCheckMap = buildSessionOnlineLookup(db.mikrotikSessions || []);
          if (isUsernameOnlineInMap(delivery.usernameKey, liveCheckMap) === true) {
            return { delivery, retry: false };
          }
          const customer = findMatchingCustomerForSession(
            { id: '', username: delivery.usernameKey, online: false },
            db.customers
          );
          if (!customer || !isCustomerNotificationEnabled(autoCfg.linkDownScope, customer)) {
            return { delivery, retry: false };
          }
          if (delivery.employeeId === GLOBAL_FOLLOWUP_RECIPIENT_ID) {
            try {
              const nowMs = Date.now();
              const nowIso = new Date(nowMs).toISOString();
              const downTime = delivery.event.outageStartedAt
                ? formatDowntimeDuration(delivery.event.outageStartedAt, undefined, nowMs)
                : delivery.event.downTime;
              const formatted = formatNetworkNotificationEvent(
                {
                  ...delivery.event,
                  id: `still-offline-${delivery.event.id}-${Math.floor(nowMs / 1000)}`,
                  severity: 'warning',
                  messageTemplate: 'connection_still_offline',
                  statusLabel: downTime ? `Still Offline (${downTime})` : 'Still Offline',
                  downTime,
                  timestamp: nowIso,
                },
                autoCfg.messageTemplates,
                nowMs,
                autoCfg.timePeriods
              );
              firedGlobalStillOffline.push(formatted);
              enqueueMobileNativeAlert({
                id: formatted.id,
                title: formatted.title,
                body: formatted.body,
                severity: 'warning',
                kind: 'still_offline',
                timestamp: formatted.timestamp,
              });
              const id = `auto-followup-${Date.now()}-${crypto.randomUUID().slice(0, 5)}`;
              const eligibleFollowupSubs = filterEligiblePushSubscriptions(
                allSubs,
                'still_offline',
                autoCfg
              );
              const stats =
                eligibleFollowupSubs.length > 0 && !autoCfg.employeeRoutingEnabled
                  ? await broadcastWebPush(
                      eligibleFollowupSubs,
                      {
                        title: formatted.title,
                        body: formatted.body,
                        tag: `broadcast-${id}`,
                        severity: 'warning',
                        priority: 'urgent',
                        url: '/#networkDiagram',
                        broadcastId: id,
                        sentByName: 'Still Offline 2nd Reminder',
                        timestamp: nowIso,
                      },
                      vapid
                    )
                  : { targeted: 0, pushDelivered: 0, pushFailed: 0, expiredIds: [] };
              const record: StoredBroadcastNotification = {
                id,
                title: formatted.title,
                body: formatted.body,
                priority: 'urgent',
                targetMode: 'all',
                sentById: 'system-auto',
                sentByName: 'Still Offline 2nd Reminder',
                createdAt: nowIso,
                delivery: {
                  targeted: stats.targeted,
                  pushDelivered: stats.pushDelivered,
                  pushFailed: stats.pushFailed,
                  prunedExpired: stats.expiredIds.length,
                },
              };
              return { delivery, retry: false, sent: { record, expiredIds: stats.expiredIds } };
            } catch (err) {
              console.warn(
                '[Auto Network Alert] Global still-offline delivery failed:',
                err instanceof Error ? err.message : String(err)
              );
              return { delivery, retry: true };
            }
          }
          try {
            return {
              delivery,
              retry: false,
              sent: await sendRoutedNetworkAlert(
                delivery.event,
                delivery.employeeId,
                delivery.phase,
                vapid
              ),
            };
          } catch (err) {
            console.warn(
              '[Auto Network Alert] Scheduled employee delivery failed:',
              err instanceof Error ? err.message : String(err)
            );
            return { delivery, retry: true };
          }
        })
      );
      for (const result of results) {
        if (result.retry) remaining.push(result.delivery);
        if (result.sent) {
          newRecords.push(result.sent.record);
          for (const id of result.sent.expiredIds) expiredIds.add(id);
        }
      }
    }

    if (firedGlobalStillOffline.length > 0) {
      // Final safeguard: drop any user who came online while Web Push was in-flight before broadcasting to Web/Discord
      const finalLiveMap = buildSessionOnlineLookup(db.mikrotikSessions || []);
      const stillOfflineVerified = firedGlobalStillOffline.filter(
        (ev) => !ev.pppoeUsername || isUsernameOnlineInMap(ev.pppoeUsername, finalLiveMap) !== true
      );
      const existingIds = new Set(recentNetworkEvents.map((e) => e.id));
      const uniqueFollowups = stillOfflineVerified.filter((e) => !existingIds.has(e.id));
      if (uniqueFollowups.length > 0) {
        recentNetworkEvents = [...uniqueFollowups, ...recentNetworkEvents].slice(0, 100);
        broadcastNetworkLiveUpdate('still-offline-followup');
        void sendDiscordNetworkAlert(uniqueFollowups, 'still_offline');
        if (isNeonPostgresConfigured()) {
          void recordNeonNetworkEvents(uniqueFollowups);
        }
      }
    }

    db.pendingNetworkAlertDeliveries = remaining;
    if (expiredIds.size > 0) {
      db.pushSubscriptions = (db.pushSubscriptions || []).filter((sub) => !expiredIds.has(sub.id));
    }
    if (newRecords.length > 0) {
      db.broadcastNotifications = [
        ...newRecords,
        ...(db.broadcastNotifications || []),
      ].slice(0, 60);
    }
    if (newRecords.length > 0 || remaining.length !== pending.length) {
      await persistDatabase(db);
      if (isNeonPostgresConfigured()) {
        void saveNeonLiveKv('pending_network_alerts', remaining);
      }
    }
  } finally {
    networkAlertDeliveryInFlight = false;
  }
}

async function dispatchAutoNetworkPushEvents(freshEvents: NetworkNotificationEvent[]): Promise<void> {
  const autoCfg = getResolvedAutoPushConfig();
  const recoveredUsers = new Set(
    freshEvents
      .filter((event) => event.type === 'connection_online')
      .map((event) => String(event.pppoeUsername || '').trim().toLowerCase())
      .filter(Boolean)
  );
  if (recoveredUsers.size > 0 && (db.pendingNetworkAlertDeliveries || []).length > 0) {
    const previousPendingCount = (db.pendingNetworkAlertDeliveries || []).length;
    db.pendingNetworkAlertDeliveries = (db.pendingNetworkAlertDeliveries || []).filter(
      (delivery) => !recoveredUsers.has(delivery.usernameKey)
    );
    if (db.pendingNetworkAlertDeliveries.length !== previousPendingCount) {
      await persistDatabase(db);
      if (isNeonPostgresConfigured()) {
        void saveNeonLiveKv('pending_network_alerts', db.pendingNetworkAlertDeliveries);
      }
    }
  }
  await processPendingNetworkAlertDeliveries();
  if (!autoCfg.enabled) return;

  const eligible = freshEvents.filter((ev) => {
    if (ev.type === 'connection_down') return autoCfg.notifyConnectionDown;
    if (ev.type === 'connection_online') return autoCfg.notifyConnectionOnline;
    if (ev.type === 'db_high') {
      if (!autoCfg.notifyHighDb) return false;
      if (ev.severity === 'warning' && !autoCfg.includeWeakDb) return false;
      return true;
    }
    return false;
  });
  if (eligible.length === 0) return;
  const formattedEligible = eligible.map((ev) =>
    formatNetworkNotificationEvent(ev, autoCfg.messageTemplates, Date.now(), autoCfg.timePeriods)
  );
  if (isNeonPostgresConfigured()) {
    void recordNeonNetworkEvents(formattedEligible);
  }
  for (const ev of formattedEligible) {
    enqueueMobileNativeAlert({
      id: ev.id,
      title: ev.title,
      body: ev.body,
      severity: ev.severity,
      kind:
        ev.type === 'connection_online'
          ? 'online'
          : ev.messageTemplate === 'connection_still_offline'
            ? 'still_offline'
            : 'offline',
      timestamp: ev.timestamp,
    });
  }
  const routedEvents = autoCfg.employeeRoutingEnabled
    ? eligible.filter((event) =>
        event.type === 'connection_down' || event.type === 'connection_online'
      )
    : [];
  const legacyFormattedEligible = formattedEligible.filter(
    (event) =>
      !autoCfg.employeeRoutingEnabled ||
      (event.type !== 'connection_down' && event.type !== 'connection_online')
  );

  const subs = Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : [];
  const { keys: vapid, created } = resolveVapidKeys(db.pushVapidKeys);
  if (created || !db.pushVapidKeys) {
    db.pushVapidKeys = vapid;
  }

  const nowIso = new Date().toISOString();
  const pushesToSend: Array<{
    id: string;
    title: string;
    body: string;
    priority: BroadcastPriority;
    severity: 'critical' | 'warning' | 'success';
    kinds: NotificationAlertKind[];
  }> = [];

  if (legacyFormattedEligible.length >= 5) {
    const downCount = legacyFormattedEligible.filter((e) => e.type === 'connection_down').length;
    const onlineCount = legacyFormattedEligible.filter((e) => e.type === 'connection_online').length;
    const parts = [
      downCount > 0 ? `${downCount} Link Down` : null,
      onlineCount > 0 ? `${onlineCount} Online` : null,
    ].filter(Boolean);
    const sampleMessages = legacyFormattedEligible
      .slice(0, 4)
      .map((e) => `${e.title}\n${e.body}`)
      .join('\n\n')
      .slice(0, 1800);
    const batchKinds: NotificationAlertKind[] = [];
    if (downCount > 0) batchKinds.push('offline');
    if (onlineCount > 0) batchKinds.push('online');
    pushesToSend.push({
      id: `auto-batch-${Date.now()}-${crypto.randomUUID().slice(0, 5)}`,
      title: `🚨 ${legacyFormattedEligible.length} Network Alerts (${parts.join(' · ')})`,
      body: `${sampleMessages}${legacyFormattedEligible.length > 4 ? `\n\n+${legacyFormattedEligible.length - 4} more alerts` : ''}`,
      priority: downCount > 0 ? 'urgent' : 'info',
      severity: downCount > 0 ? 'critical' : 'success',
      kinds: batchKinds.length > 0 ? batchKinds : ['offline'],
    });
  } else {
    for (const ev of legacyFormattedEligible) {
      pushesToSend.push({
        id: `auto-${Date.now()}-${crypto.randomUUID().slice(0, 5)}`,
        title: ev.title,
        body: ev.body,
        priority: ev.severity === 'critical' ? 'urgent' : ev.severity === 'warning' ? 'warning' : 'info',
        severity: ev.severity,
        kinds: [
          ev.type === 'connection_online'
            ? 'online'
            : ev.messageTemplate === 'connection_still_offline'
              ? 'still_offline'
              : 'offline',
        ],
      });
    }
  }

  const expiredIds = new Set<string>();
  const newRecords: StoredBroadcastNotification[] = [];

  for (const item of pushesToSend) {
    const payload: WebPushPayload = {
      title: item.title,
      body: item.body,
      tag: `broadcast-${item.id}`,
      severity: item.severity,
      priority: item.priority,
      url: '/#networkDiagram',
      broadcastId: item.id,
      sentByName: 'Auto Network Alert',
      timestamp: nowIso,
    };

    const eligibleSubs = filterEligiblePushSubscriptions(subs, item.kinds, autoCfg);
    const stats =
      eligibleSubs.length > 0
        ? await broadcastWebPush(eligibleSubs, payload, vapid)
        : { targeted: 0, pushDelivered: 0, pushFailed: 0, expiredIds: [] };
    for (const eid of stats.expiredIds) expiredIds.add(eid);

    newRecords.push({
      id: item.id,
      title: item.title,
      body: item.body,
      priority: item.priority,
      targetMode: 'all',
      sentById: 'system-auto',
      sentByName: 'Auto Network Alert',
      createdAt: nowIso,
      delivery: {
        targeted: stats.targeted,
        pushDelivered: stats.pushDelivered,
        pushFailed: stats.pushFailed,
        prunedExpired: stats.expiredIds.length,
      },
    });
  }

  let routingQueueChanged = false;
  const pendingNetworkAlerts = db.pendingNetworkAlertDeliveries || [];
  const knownPendingIds = new Set(pendingNetworkAlerts.map((item) => item.id));

  // Schedule global 2nd "Still Offline" reminder for Web Popup + Push + Discord whenever configured
  const followupSec = autoCfg.stillOfflineFollowupDelaySec || 0;
  if (followupSec > 0) {
    for (const ev of eligible) {
      if (ev.type !== 'connection_down' || ev.id.startsWith('test-down-')) continue;
      const planned = planGlobalStillOfflineFollowup(ev, followupSec);
      if (planned && !knownPendingIds.has(planned.id)) {
        pendingNetworkAlerts.push(planned);
        knownPendingIds.add(planned.id);
        routingQueueChanged = true;
      }
    }
  }

  const routeNow = async (
    event: NetworkNotificationEvent,
    employeeId: string,
    phase: PendingNetworkAlertDelivery['phase']
  ) => {
    try {
      const sent = await sendRoutedNetworkAlert(event, employeeId, phase, vapid);
      newRecords.push(sent.record);
      for (const id of sent.expiredIds) expiredIds.add(id);
    } catch (err) {
      console.warn(
        '[Auto Network Alert] Immediate employee delivery failed:',
        err instanceof Error ? err.message : String(err)
      );
    }
  };
  if (autoCfg.employeeRoutingEnabled) {
    const adminIds = db.employees
      .filter((employee) => employee.active && employee.role === 'Admin')
      .map((employee) => employee.id);
    const routeByEmployee = new Map(
      (autoCfg.employeeAlertRoutes || []).map((route) => [route.employeeId, route])
    );
    for (const event of routedEvents) {
      if (event.type === 'connection_online') {
        const recipients = new Set([
          ...adminIds,
          ...Array.from(routeByEmployee.keys()),
        ]);
        for (const employeeId of recipients) {
          await routeNow(event, employeeId, 'initial');
        }
        continue;
      }

      const isTestAlert = event.id.startsWith('test-down-');
      for (const employeeId of adminIds) {
        await routeNow(event, employeeId, 'initial');
      }
      for (const route of routeByEmployee.values()) {
        if (route.delaySec === 0 || isTestAlert) {
          await routeNow(event, route.employeeId, 'initial');
        }
      }
    }
    const plannedDeliveries = routedEvents
      .filter(
        (event) => event.type === 'connection_down' && !event.id.startsWith('test-down-')
      )
      .flatMap((event) =>
        planPendingNetworkAlertDeliveries(
          event,
          autoCfg.employeeAlertRoutes || [],
          autoCfg.stillOfflineFollowupDelaySec || 0
        )
      );
    for (const delivery of plannedDeliveries) {
      if (knownPendingIds.has(delivery.id)) continue;
      pendingNetworkAlerts.push(delivery);
      knownPendingIds.add(delivery.id);
      routingQueueChanged = true;
    }
  }
  if (routingQueueChanged) {
    db.pendingNetworkAlertDeliveries = pendingNetworkAlerts;
    await persistDatabase(db);
    if (isNeonPostgresConfigured()) {
      void saveNeonLiveKv('pending_network_alerts', pendingNetworkAlerts);
    }
    await processPendingNetworkAlertDeliveries();
  }

  // Relay Offline & Back-Online alerts to Dedicated Discord Network Webhook (or fallback webhook)
  const downAlerts = eligible.filter((e) => e.type === 'connection_down');
  const formattedDownAlerts = formattedEligible.filter((e) => e.type === 'connection_down');
  const formattedOnlineAlerts = formattedEligible.filter((e) => e.type === 'connection_online');
  if (formattedDownAlerts.length > 0) {
    await sendDiscordNetworkAlert(formattedDownAlerts, 'offline');
  }
  if (formattedOnlineAlerts.length > 0) {
    await sendDiscordNetworkAlert(formattedOnlineAlerts, 'online');
  }

  // Dispatch external HTTP SMS Gateway if configured & link-down events fired
  if (autoCfg.smsGatewayUrl && autoCfg.smsAdminMobile && downAlerts.length > 0) {
    const summarySms = formattedDownAlerts
      .slice(0, 5)
      .map((event) => `${event.title}\n${event.body}`)
      .join('\n\n')
      .slice(0, 1800);
    const hasTemplate =
      autoCfg.smsGatewayUrl.includes('{to}') ||
      autoCfg.smsGatewayUrl.includes('{mobile}') ||
      autoCfg.smsGatewayUrl.includes('{message}') ||
      autoCfg.smsGatewayUrl.includes('{text}');
    const targetCandidateUrl = hasTemplate
      ? autoCfg.smsGatewayUrl
          .replace(/\{to\}|\{mobile\}/g, encodeURIComponent(autoCfg.smsAdminMobile))
          .replace(/\{message\}|\{text\}/g, encodeURIComponent(summarySms))
      : autoCfg.smsGatewayUrl;
    const validSmsCheck = await validateExternalHardwareUrl(targetCandidateUrl, {
      allowPrivateLan: ALLOW_PRIVATE_LAN,
    });
    if (validSmsCheck.ok) {
      const finalUrl = validSmsCheck.url.toString();
      if (hasTemplate) {
        await fetch(finalUrl, { method: 'GET', signal: AbortSignal.timeout(6000) }).catch(() => {});
      } else {
        await fetch(finalUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: autoCfg.smsAdminMobile,
            mobile: autoCfg.smsAdminMobile,
            message: summarySms,
            events: downAlerts.slice(0, 10).map((e) => ({
              customerName: e.customerName,
              pppoeUsername: e.pppoeUsername || '',
              statusLabel: e.statusLabel,
              timestamp: e.timestamp,
            })),
          }),
          signal: AbortSignal.timeout(6000),
        }).catch(() => {});
      }
    }
  }

  if (expiredIds.size > 0) {
    db.pushSubscriptions = subs.filter((s) => !expiredIds.has(s.id));
  }
  const prevBroadcasts = Array.isArray(db.broadcastNotifications) ? db.broadcastNotifications : [];
  db.broadcastNotifications = [...newRecords, ...prevBroadcasts].slice(0, 60);
  await persistDatabase(db).catch((err) => {
    console.warn(
      '[Auto Network Alert] Could not persist delivered notifications:',
      err instanceof Error ? err.message : String(err)
    );
  });
}

function recordServerNetworkTransitions(params: {
  prevSessions?: typeof db.mikrotikSessions;
  nextSessions?: typeof db.mikrotikSessions;
}): void {
  const nextSessions = params.nextSessions || db.mikrotikSessions || [];
  const prevSessions = params.prevSessions || db.mikrotikSessions || [];
  if (!serverOutageTrackingInitialized) {
    serverOutageTrackingInitialized = true;
    for (const s of prevSessions) {
      if (s && !s.online && s.offlineSince) {
        serverNotifiedOutageKeys.add(buildSessionOutageKey(s.username, s.offlineSince));
      }
    }
  }
  for (const s of nextSessions) {
    if (s.online) {
      const uKey = String(s.username || '').trim().toLowerCase();
      if (uKey) {
        for (const k of Array.from(serverNotifiedOutageKeys)) {
          if (k.startsWith(`${uKey}::`)) {
            serverNotifiedOutageKeys.delete(k);
          }
        }
      }
    }
  }
  // Synchronously cancel any pending 2nd "Still Offline" reminder the instant a user comes back online
  if ((db.pendingNetworkAlertDeliveries || []).length > 0) {
    const pruned = pruneOnlinePendingDeliveries(
      db.pendingNetworkAlertDeliveries || [],
      nextSessions
    );
    if (pruned.length !== (db.pendingNetworkAlertDeliveries || []).length) {
      db.pendingNetworkAlertDeliveries = pruned;
      if (isNeonPostgresConfigured()) {
        void saveNeonLiveKv('pending_network_alerts', pruned);
      }
    }
  }
  const autoCfg = getResolvedAutoPushConfig();
  const detected = detectNetworkTransitionEvents({
    prevSessions,
    nextSessions,
    customers: db.customers,
    tjBoxes: db.tjBoxes,
    pons: db.pons,
    alreadyNotifiedOutageKeys: serverNotifiedOutageKeys,
    onlyPortalCustomers: true,
    prefs: {
      enabled: true,
      notifyConnectionDown: autoCfg.notifyConnectionDown,
      notifyConnectionOnline: autoCfg.notifyConnectionOnline,
      notifyHighDb: Boolean(autoCfg.notifyHighDb),
      includeWeakDb: Boolean(autoCfg.includeWeakDb),
      highLossThresholdDbm: autoCfg.highLossThresholdDbm,
      linkDownScope: autoCfg.linkDownScope || 'all',
      offlineNotifyDelaySec: autoCfg.offlineNotifyDelaySec ?? 0,
      soundEnabled: true,
    },
  });
  for (const ev of detected) {
    if (ev.type === 'connection_down' && ev.outageKey) {
      serverNotifiedOutageKeys.add(ev.outageKey);
    }
  }
  if (detected.length === 0) return;
  const existingIds = new Set(recentNetworkEvents.map((e) => e.id));
  const fresh = detected.filter((e) => !existingIds.has(e.id));
  if (fresh.length === 0) return;
  recentNetworkEvents = [...fresh, ...recentNetworkEvents].slice(0, 100);

  // Automatically trigger Web Push / Discord / SMS to registered Admin & staff
  void dispatchAutoNetworkPushEvents(fresh).catch((err) => {
    console.warn('[Auto Network Push] Warning:', err instanceof Error ? err.message : String(err));
  });
}

export async function runScheduledNetworkSync(force = false): Promise<{
  mikrotikSynced: boolean;
  errors: string[];
}> {
  if (networkSyncInFlight) {
    return { mikrotikSynced: false, errors: [] };
  }
  if (!syslogRuntimeInitialized) {
    initMikrotikRealtimeRuntime();
  }

  // Always check due 2nd "Still Offline" reminders & routed deliveries even between router polls
  await processPendingNetworkAlertDeliveries().catch(() => {});

  const now = Date.now();
  const mkCfg = getMikrotikConfigForRuntime();
  const effectiveCfg = resolveEffectiveMikrotikConfig(mkCfg);
  if (effectiveCfg.paused || effectiveCfg.isDisconnected) {
    return { mikrotikSynced: false, errors: [] };
  }
  const mkApiUrl = effectiveCfg.apiUrl;
  const mkMode: MikrotikConnectionMode = effectiveCfg.mode;
  const mkSupportsPull = mkMode === 'rest' || mkMode === 'native' || mkMode === 'hybrid';
  const configuredIntervalMs = Math.max(2_500, ((effectiveCfg.pollingIntervalSec as number | undefined) || 10) * 1000);
  const mkPollMs =
    networkStreamClients.size > 0
      ? Math.max(1_000, Math.min(configuredIntervalMs, 2_000))
      : configuredIntervalMs;
  const mkEnabled = Boolean(
    mkApiUrl &&
      mkSupportsPull &&
      effectiveCfg.autoSyncEnabled !== false &&
      (force || now - lastMikrotikPollAt >= mkPollMs)
  );

  if (!mkEnabled) {
    return { mikrotikSynced: false, errors: [] };
  }

  networkSyncInFlight = true;
  lastScheduledNetworkSyncAt = now;
  let mikrotikSynced = false;
  let customersChanged = false;
  const errors: string[] = [];

  try {
    const today = getLocalISODate();
    if (mkEnabled) {
      lastMikrotikPollAt = Date.now();
      const mkRes = await pullMikrotikSessionsByConfig({
        ...effectiveCfg,
        password: String(effectiveCfg.password || ''),
        allowPrivateLan: ALLOW_PRIVATE_LAN,
      });
      if (mkRes.ok) {
        const nowIso = new Date().toISOString();
        const prevSessions = db.mikrotikSessions || [];
        const nextSessions = reconcileMikrotikSessionHistory(prevSessions, mkRes.sessions, nowIso);
        db.mikrotikSessions = nextSessions;
        recordServerNetworkTransitions({ prevSessions, nextSessions });
        if (db.mikrotikConfig) {
          db.mikrotikConfig.lastSyncAt = nowIso;
          db.mikrotikConfig.lastError = undefined;
          db.mikrotikConfig.isDemoPreview = false;
          if (mkRes.latencyMs !== undefined) {
            db.mikrotikConfig.lastPingMs = mkRes.latencyMs;
          }
          if (mkRes.routerInfo) {
            db.mikrotikConfig.routerInfo = mkRes.routerInfo;
          }
        }
        latestMikrotikTelemetry = {
          ...buildNonSecretMikrotikTelemetry(),
          lastSyncAt: nowIso,
          mode: mkMode,
          ...(effectiveCfg.routerName ? { routerName: effectiveCfg.routerName } : {}),
          ...(effectiveCfg.pollingIntervalSec
            ? { pollingIntervalSec: effectiveCfg.pollingIntervalSec }
            : {}),
          autoSyncEnabled: effectiveCfg.autoSyncEnabled !== false,
          ...(mkRes.latencyMs !== undefined ? { lastPingMs: mkRes.latencyMs } : {}),
          ...(mkRes.routerInfo ? { routerInfo: mkRes.routerInfo } : {}),
        };
        if (syncCustomerStatusesFromMikrotik(db.customers, nextSessions, today)) {
          customersChanged = true;
        }
        mikrotikSynced = true;
      } else {
        errors.push(mkRes.error);
        if (db.mikrotikConfig) {
          db.mikrotikConfig.lastError = mkRes.error;
        }
      }
    }

    if (mikrotikSynced) {
      await persistNeonKvSafe('mikrotik_sessions', compactSessionsForNeon(db.mikrotikSessions || []));
      await persistNeonKvSafe('mikrotik_telemetry', latestMikrotikTelemetry);
      broadcastNetworkLiveUpdate('scheduled-poll');
    }
    if (customersChanged) {
      await persistDatabase(db);
    } else if (mikrotikSynced || errors.length > 0) {
      saveDatabase(db);
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'Network auto-sync failed.');
  } finally {
    networkSyncInFlight = false;
  }

  return { mikrotikSynced, errors };
}

export async function runScheduledDiscordCheck(): Promise<void> {
  if (discordScheduleInFlight) return;
  await ensureHydrated({ pushIfEmpty: false });

  const now = new Date();
  const resolved = getResolvedDiscordWebhook(db.discordWebhook);
  const expResolved = getResolvedExpiredDiscordWebhook(db.discordExpiredWebhook);

  const runUpcoming = shouldRunScheduledDiscordReminder(db.discordWebhook, now, resolved.url);
  const runExpired = shouldRunScheduledExpiredDiscordReminder(
    db.discordExpiredWebhook,
    now,
    expResolved.url
  );

  if (!runUpcoming && !runExpired) {
    return;
  }

  discordScheduleInFlight = true;
  try {
    if (runUpcoming && resolved.url) {
      const tz = db.discordWebhook?.timezone || DEFAULT_DISCORD_TIMEZONE;
      const sendHour =
        typeof db.discordWebhook?.sendHour === 'number'
          ? db.discordWebhook.sendHour
          : DEFAULT_DISCORD_SEND_HOUR;
      const sendMinute =
        typeof db.discordWebhook?.sendMinute === 'number'
          ? db.discordWebhook.sendMinute
          : DEFAULT_DISCORD_SEND_MINUTE;
      const clock = getZonedClockParts(now, tz);

      const result = await sendDiscordReminderDigest(resolved.url, db.customers, clock.isoDate, {
        isTest: false,
        sendTimeLabel: formatSendTimeLabel(sendHour, sendMinute),
        skipIfEmpty: true,
        sentKeys: db.discordWebhook?.sentKeys,
      });

      if (!db.discordWebhook) {
        db.discordWebhook = {
          webhookUrl: '',
          enabled: true,
          sendHour,
          sendMinute,
          timezone: tz,
        };
      }

      if (result.ok) {
        const sentNowIso = new Date().toISOString();
        db.discordWebhook.lastSentDate = clock.isoDate;
        if (result.sentMessages > 0) {
          db.discordWebhook.lastSentAt = sentNowIso;
          if (result.sentCustomers.length > 0) {
            db.discordWebhook.sentKeys = recordCustomersSentToDiscord(
              db.discordWebhook.sentKeys,
              result.sentCustomers,
              sentNowIso
            );
          }
        }
        db.discordWebhook.lastError = undefined;
        saveDatabase(db);
        console.log(
          result.sentMessages > 0
            ? `[Discord Reminder] Daily ${formatSendTimeLabel(sendHour, sendMinute)} (${tz}) 1-day-before reminder sent for ${result.customerCount} new customers (skipped ${result.alreadySentCount} already sent).`
            : `[Discord Reminder] Daily ${formatSendTimeLabel(sendHour, sendMinute)} (${tz}) check: 0 unsent customers expiring tomorrow (skipped ${result.alreadySentCount} already sent).`
        );
      } else {
        db.discordWebhook.lastError = result.error;
        saveDatabase(db);
        console.warn('[Discord Reminder] Scheduled send failed:', result.error);
      }
    }

    if (runExpired && expResolved.url) {
      const tz = db.discordExpiredWebhook?.timezone || DEFAULT_DISCORD_TIMEZONE;
      const sendHour =
        typeof db.discordExpiredWebhook?.sendHour === 'number'
          ? db.discordExpiredWebhook.sendHour
          : DEFAULT_DISCORD_SEND_HOUR;
      const sendMinute =
        typeof db.discordExpiredWebhook?.sendMinute === 'number'
          ? db.discordExpiredWebhook.sendMinute
          : DEFAULT_DISCORD_SEND_MINUTE;
      const intervalDays = Math.max(
        1,
        Math.min(
          30,
          Math.floor(db.discordExpiredWebhook?.intervalDays ?? DEFAULT_EXPIRED_INTERVAL_DAYS)
        )
      );
      const clock = getZonedClockParts(now, tz);

      const result = await sendExpiredDiscordReminderDigest(
        expResolved.url,
        db.customers,
        clock.isoDate,
        {
          isTest: false,
          sendTimeLabel: formatSendTimeLabel(sendHour, sendMinute),
          intervalDays,
          skipIfEmpty: true,
          sentKeys: db.discordExpiredWebhook?.sentKeys,
        }
      );

      if (!db.discordExpiredWebhook) {
        db.discordExpiredWebhook = {
          webhookUrl: '',
          enabled: true,
          sendHour,
          sendMinute,
          intervalDays,
          timezone: tz,
        };
      }

      if (result.ok) {
        const sentNowIso = new Date().toISOString();
        db.discordExpiredWebhook.lastSentDate = clock.isoDate;
        if (result.sentMessages > 0) {
          db.discordExpiredWebhook.lastSentAt = sentNowIso;
          if (result.sentCustomers.length > 0) {
            db.discordExpiredWebhook.sentKeys = recordCustomersSentToDiscord(
              db.discordExpiredWebhook.sentKeys,
              result.sentCustomers,
              sentNowIso
            );
          }
        }
        db.discordExpiredWebhook.lastError = undefined;
        saveDatabase(db);
        console.log(
          result.sentMessages > 0
            ? `[Discord Expired] Every-${intervalDays}-days ${formatSendTimeLabel(sendHour, sendMinute)} (${tz}) report sent for ${result.customerCount} new expired customers (skipped ${result.alreadySentCount} already sent).`
            : `[Discord Expired] Every-${intervalDays}-days check: 0 unsent expired customers (skipped ${result.alreadySentCount} already sent).`
        );
      } else {
        db.discordExpiredWebhook.lastError = result.error;
        saveDatabase(db);
        console.warn('[Discord Expired] Scheduled send failed:', result.error);
      }
    }
  } catch (err) {
    console.warn(
      '[Discord Reminder] Unexpected error:',
      err instanceof Error ? err.message : String(err)
    );
  } finally {
    discordScheduleInFlight = false;
  }
}

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  const loginFailureLimiter = createSlidingRateLimiter(8, 15 * 60 * 1000);
  const publicEndpointLimiter = createSlidingRateLimiter(300, 60 * 1000);
  const customerLookupLimiter = createSlidingRateLimiter(30, 60 * 1000);

  const isAllowedNativeOrigin = (origin: string): boolean => {
    const trimmed = origin.trim();
    if (!trimmed) return false;
    if (
      trimmed === 'https://localhost' ||
      trimmed === 'http://localhost' ||
      trimmed === 'capacitor://localhost' ||
      trimmed === 'ionic://localhost' ||
      trimmed === 'https://speed-net-rupsha-billing.vercel.app'
    ) {
      return true;
    }
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1') return true;
      if (host.endsWith('.vercel.app')) return true;
      if (!IS_SERVERLESS) {
        if (
          host.startsWith('192.168.') ||
          host.startsWith('10.') ||
          /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
        ) {
          return true;
        }
      }
    } catch {
      return false;
    }
    return false;
  };

  // Global security headers + CORS for Android Capacitor APK, Office LAN Desktop sync & public lookup API
  app.use((req, res, next) => {
    if (req.path === '/api/public/customer-lookup') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    } else {
      const reqOrigin = String(req.get('origin') || '').trim();
      if (reqOrigin && isAllowedNativeOrigin(reqOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Requested-With, X-Sec-Session'
        );
        res.setHeader('Access-Control-Expose-Headers', 'X-Sec-Encrypted, X-Sec-Rehandshake');
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      }
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (IS_SERVERLESS) {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    }
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob:",
        IS_SERVERLESS
          ? "connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com https://*.vercel.app http://localhost:* http://127.0.0.1:* ws: wss:"
          : "connect-src 'self' https: http: ws: wss:",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        IS_SERVERLESS
          ? "frame-ancestors 'self'"
          : "frame-ancestors 'self' https://aistudio.google.com https://*.aistudio.google.com https://*.google.com https://*.usercontent.goog https://*.googleusercontent.com vscode-webview: http://localhost:* http://127.0.0.1:*",
      ].join('; ')
    );
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  // Ephemeral ECDH P-256 + HKDF-SHA256 handshake for AES-256-GCM API payload protection
  app.post('/api/sec/handshake', (req, res) => {
    const ip = getClientIp(req);
    const rate = publicEndpointLimiter.check(`hs:${ip}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'অতিরিক্ত রিকোয়েস্ট। একটু পরে আবার চেষ্টা করুন।' });
      return;
    }
    publicEndpointLimiter.hit(`hs:${ip}`);

    const clientPublicKey = String(req.body?.clientPublicKey ?? '').trim();
    const result = createTransportHandshake(clientPublicKey);
    if (!result) {
      res.status(400).json({ error: 'Invalid transport handshake key.' });
      return;
    }
    res.json(result);
  });

  // Transparent AES-256-GCM transport decryption & encryption for browser sessions using X-Sec-Session
  app.use('/api', (req, res, next) => {
    if (
      req.path === '/sec/handshake' ||
      req.path === '/health' ||
      req.path === '/network/stream' ||
      req.path === '/mobile-local/alerts' ||
      req.path === '/public/customer-lookup'
    ) {
      next();
      return;
    }
    const sid = String(req.get('x-sec-session') || '').trim();
    if (!sid) {
      next();
      return;
    }
    const sessionKey = getTransportSessionKey(sid);
    if (!sessionKey) {
      res.setHeader('X-Sec-Rehandshake', '1');
      res.status(428).json({
        error: 'Secure transport session expired. Re-handshaking...',
        rehandshake: true,
      });
      return;
    }

    if (
      req.body &&
      typeof req.body === 'object' &&
      typeof (req.body as Record<string, unknown>)._enc === 'string'
    ) {
      try {
        req.body = decryptTransportPayload(
          sessionKey,
          String((req.body as Record<string, unknown>)._enc)
        );
      } catch {
        res.status(400).json({ error: 'Encrypted request payload could not be verified.' });
        return;
      }
    }

    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent) {
        return origJson(body);
      }
      try {
        const enc = encryptTransportPayload(sessionKey, body);
        res.setHeader('X-Sec-Encrypted', '1');
        return origJson({ _enc: enc });
      } catch {
        return origJson(body);
      }
    }) as typeof res.json;

    next();
  });

  app.get('/api/health', async (req, res, next) => {
    try {
      const authResult = getAuthenticatedEmployee(req);
      if (!authResult || authResult.employee.role !== 'Admin') {
        res.json({ ok: true, status: 'healthy' });
        return;
      }
      await ensureHydrated({ pushIfEmpty: false });
      res.json({
        ok: true,
        status: 'healthy',
        runtime: IS_SERVERLESS ? 'serverless' : 'node',
        sheetsConfigured: isSheetsDatabaseConfigured(db.appsScriptUrl),
        adminClaimed: db.adminClaimed,
        counts: {
          customers: db.customers.length,
          employees: db.employees.length,
        },
        sheetsError: lastSheetsReadError || lastSheetsWriteError || null,
      });
    } catch (err) {
      next(err);
    }
  });

  // Public URL-only Customer Lookup API for external websites
  // Usage: GET /api/public/customer-lookup?userId=<USER_ID>&mobile=<MOBILE>
  // Returns ONLY Name, Package, and Expiry Date when BOTH User ID (or PPPoE username) and Mobile match.
  app.get('/api/public/customer-lookup', async (req, res, next) => {
    try {
      const ip = getClientIp(req);
      const rate = customerLookupLimiter.check(`lookup:${ip}`);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          ok: false,
          found: false,
          error: `অতিরিক্ত রিকোয়েস্ট। ${rate.retryAfterSec} সেকেন্ড পরে আবার চেষ্টা করুন।`,
        });
        return;
      }
      customerLookupLimiter.hit(`lookup:${ip}`);

      const rawUserId = String(
        req.query.userId ??
          req.query.userid ??
          req.query.user_id ??
          req.query.custId ??
          req.query.cust_id ??
          req.query.id ??
          req.query.pppoe ??
          req.query.username ??
          ''
      ).trim();
      const rawMobile = String(
        req.query.mobile ??
          req.query.phone ??
          req.query.number ??
          req.query.mobileNumber ??
          req.query.mobile_number ??
          ''
      ).trim();

      const normalizedUserId = fromBengaliDigits(rawUserId).trim().toLowerCase().slice(0, 80);
      const normalizedMobile = normalizeBdMobile(rawMobile);

      if (!normalizedUserId || !rawMobile) {
        res.status(400).json({
          ok: false,
          found: false,
          error: 'User ID এবং Mobile নম্বর দুটোই দিতে হবে।',
        });
        return;
      }

      if (normalizedMobile.length < 10) {
        res.status(400).json({
          ok: false,
          found: false,
          error: 'সঠিক মোবাইল নম্বর দিন (কমপক্ষে ১০ সংখ্যা)।',
        });
        return;
      }

      if (
        isSheetsDatabaseConfigured(db.appsScriptUrl) &&
        (db.customers.length === 0 ||
          (IS_SERVERLESS && Date.now() - lastHydratedAt > SERVERLESS_HYDRATE_TTL_MS))
      ) {
        await ensureHydrated({ pushIfEmpty: false });
      }

      const queryBaseUser = stripPppoeRealm(normalizedUserId);
      const matched = db.customers.find((c) => {
        const custMobile = normalizeBdMobile(c.mobile || '');
        if (!custMobile || custMobile !== normalizedMobile) return false;

        const custId = fromBengaliDigits(String(c.custId || '')).trim().toLowerCase();
        if (custId && custId === normalizedUserId) return true;

        const pppoe = String(c.pppoeUsername || '').trim().toLowerCase();
        if (pppoe && pppoe === normalizedUserId) return true;
        if (pppoe && queryBaseUser && stripPppoeRealm(pppoe) === queryBaseUser) return true;

        return false;
      });

      if (!matched) {
        res.status(404).json({
          ok: false,
          found: false,
          error: 'এই User ID এবং Mobile নম্বরের সাথে কোনো গ্রাহক পাওয়া যায়নি।',
        });
        return;
      }

      const isoExp = parseFlexibleDate(matched.expDate) || String(matched.expDate || '').trim();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        found: true,
        customer: {
          name: String(matched.name || '').trim(),
          package: String(matched.packageName || '').trim(),
          expiryDate: isoExp,
          expiryDateFormatted: isoExp ? formatLongDate(isoExp) : '—',
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Runtime & Office LAN info for PC Desktop App + Mobile APK connection helper
  app.get('/api/app-runtime', requireAuth, (_req, res) => {
    const port = Number(process.env.SPEEDNET_ACTIVE_PORT || process.env.PORT) || 3000;
    const lanUrls: string[] = [];
    if (!IS_SERVERLESS) {
      const ifaces = os.networkInterfaces();
      for (const list of Object.values(ifaces)) {
        for (const addr of list || []) {
          if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
            lanUrls.push(`http://${addr.address}:${port}`);
          }
        }
      }
    }
    res.json({
      runtime:
        process.env.SPEEDNET_MOBILE_LOCAL === '1'
          ? 'android-local'
          : process.env.SPEEDNET_DESKTOP_APP === '1'
            ? 'desktop'
            : IS_SERVERLESS
              ? 'serverless'
              : 'node',
      port,
      lanUrls: Array.from(new Set(lanUrls)).slice(0, 4),
      sheetsConfigured: isSheetsDatabaseConfigured(db.appsScriptUrl),
      neonConfigured: isNeonPostgresConfigured(),
      dataDir: IS_SERVERLESS ? null : DATA_DIR,
    });
  });

  // Loopback-only internal alert feed for Android 24/7 Foreground Service & Windows Desktop Tray Toast notifications
  app.get('/api/mobile-local/alerts', (req, res) => {
    const expectedSecret = String(process.env.SPEEDNET_MOBILE_NOTIFY_SECRET || '').trim();
    const isLocalNativeApp =
      process.env.SPEEDNET_MOBILE_LOCAL === '1' || process.env.SPEEDNET_DESKTOP_APP === '1';
    if (!isLocalNativeApp || !expectedSecret) {
      res.status(404).json({ error: 'Not available' });
      return;
    }
    const remoteIp = String(req.socket?.remoteAddress || req.ip || '').trim();
    const isLoopback =
      remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1';
    const provided = String(req.get('x-mobile-notify-secret') || '').trim();
    if (!isLoopback || !provided || !verifyConstantTimeSecret(provided, expectedSecret)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const sessions = db.mikrotikSessions || [];
    let onlineCount = 0;
    let offlineCount = 0;
    for (const s of sessions) {
      if (findMatchingCustomerForSession(s, db.customers)) {
        if (s.online) onlineCount += 1;
        else offlineCount += 1;
      }
    }
    const effective = resolveEffectiveMikrotikConfig(getMikrotikConfigForRuntime());
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      mikrotikConnected: Boolean(effective.apiUrl && !effective.paused && !effective.isDisconnected),
      onlineCount,
      offlineCount,
      alerts: mobileNativeAlertQueue.slice(0, 30),
    });
  });

  // Auth status (public) — responds fast from local cache when claimed, hydrating Sheets in background
  app.get('/api/auth/status', async (req, res, next) => {
    try {
      const ip = getClientIp(req);
      const rate = publicEndpointLimiter.check(`status:${ip}`);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({ error: 'অতিরিক্ত রিকোয়েস্ট। অনুগ্রহ করে একটু অপেক্ষা করুন।' });
        return;
      }
      publicEndpointLimiter.hit(`status:${ip}`);
      res.setHeader('Cache-Control', 'no-store');
      const sheetsConfigured = isSheetsDatabaseConfigured(db.appsScriptUrl);
      const envActive = isEnvAdminOverrideActive();
      const hasConfiguredEmployeeLocal = db.employees.some(
        (e) => e.active && Boolean(String(e.pinHash || '').trim())
      );
      const localAuthResult = getAuthenticatedEmployee(req);

      if (localAuthResult || envActive || db.adminClaimed || hasConfiguredEmployeeLocal) {
        // Already known locally — return immediately and refresh Sheets in background if stale
        if (sheetsConfigured) {
          void ensureHydrated({ pushIfEmpty: false });
        }
      } else if (sheetsConfigured) {
        await ensureHydrated({ pushIfEmpty: false });
      }

      const hasConfiguredEmployee = db.employees.some(
        (e) => e.active && Boolean(String(e.pinHash || '').trim())
      );
      const isClaimed = envActive || db.adminClaimed || hasConfiguredEmployee;
      // If Sheets is configured on serverless but the initial read failed, do NOT falsely prompt Create Admin Access
      const readFailedOnSheets = sheetsConfigured && !hasHydratedFromSheets && Boolean(lastSheetsReadError);
      const needsSetup = !isClaimed && !readFailedOnSheets;
      const authResult = localAuthResult || getAuthenticatedEmployee(req);
      res.json({
        needsSetup,
        employee: authResult ? toPublicEmployee(authResult.employee) : null,
        sheetsConnected: sheetsConfigured && !readFailedOnSheets,
        sheetsWarning: readFailedOnSheets
          ? `Google Sheet থেকে ডেটা লোড করা যায়নি: ${lastSheetsReadError}`
          : IS_SERVERLESS && !sheetsConfigured
            ? 'Vercel-এ GOOGLE_APPS_SCRIPT_URL এনভায়রনমেন্ট ভ্যারিয়েবল সেট করা নেই—তাই প্রতিবার রিলোড হলে নতুন সেটআপ দেখাতে পারে।'
            : null,
      });
    } catch (err) {
      next(err);
    }
  });

  // First-run Online Database Connect (Google Apps Script + optional Neon PostgreSQL)
  // Allows freshly installed Desktop/Local apps to attach to an existing Online Google Sheet
  // without creating a duplicate Admin account. Locks permanently once claimed.
  app.post('/api/auth/connect-online-db', async (req, res, next) => {
    try {
      const ip = getClientIp(req);
      const rate = publicEndpointLimiter.check(`connect-db:${ip}`);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: `অতিরিক্ত প্রচেষ্টা। ${rate.retryAfterSec} সেকেন্ড পরে আবার চেষ্টা করুন।`,
        });
        return;
      }
      publicEndpointLimiter.hit(`connect-db:${ip}`);

      const envActive = isEnvAdminOverrideActive();
      const hasConfiguredEmployee = db.employees.some(
        (e) => e.active && Boolean(String(e.pinHash || '').trim())
      );
      if (envActive || db.adminClaimed || hasConfiguredEmployee) {
        res.status(409).json({
          error: 'এই পোর্টালে ইতিমধ্যেই ডাটাবেজ/অ্যাডমিন সেট করা আছে। লগইন করে Apps Script ট্যাব থেকে পরিবর্তন করুন।',
        });
        return;
      }

      const rawAppsUrl = String(req.body?.appsScriptUrl ?? '').trim();
      const validAppsUrl = validateAppsScriptUrl(rawAppsUrl);
      if (!validAppsUrl) {
        res.status(400).json({
          error:
            'সঠিক Google Apps Script Web App URL দিন (https://script.google.com/macros/s/.../exec)।',
        });
        return;
      }

      const rawNeonUrl = String(req.body?.neonDatabaseUrl ?? '').trim();
      let cleanNeonUrl = '';
      if (rawNeonUrl && !IS_SERVERLESS) {
        const parsedNeon = parseNeonConnectionUrl(rawNeonUrl);
        if (!parsedNeon) {
          res.status(400).json({
            error: 'সঠিক Neon PostgreSQL URL দিন (postgresql://...neon.tech/neondb?sslmode=require)।',
          });
          return;
        }
        cleanNeonUrl = rawNeonUrl;
      }

      const prevUrl = db.appsScriptUrl;
      db.appsScriptUrl = validAppsUrl.toString();

      if (cleanNeonUrl && !IS_SERVERLESS) {
        process.env.NEON_DATABASE_URL = cleanNeonUrl;
      }

      const hydrated = await hydrateFromSheets(false);
      if (!hydrated && lastSheetsReadError) {
        db.appsScriptUrl = prevUrl;
        res.status(502).json({
          error: `Google Apps Script কানেক্ট হয়নি: ${lastSheetsReadError}`,
        });
        return;
      }

      if (isNeonPostgresConfigured()) {
        await hydrateNeonLiveOnly().catch(() => false);
      }

      saveDatabase(db);

      // Persist to Desktop App's speednet.env if running inside Electron Desktop software
      const envFile = process.env.SPEEDNET_ENV_FILE;
      if (envFile && !IS_SERVERLESS) {
        try {
          const lines = fs.existsSync(envFile)
            ? fs.readFileSync(envFile, 'utf-8').split(/\r?\n/)
            : [];
          const setEnvLine = (key: string, value: string) => {
            const idx = lines.findIndex(
              (l) => l.trim().startsWith(`${key}=`) || l.trim().startsWith(`# ${key}=`)
            );
            const entry = `${key}=${value}`;
            if (idx >= 0) lines[idx] = entry;
            else lines.push(entry);
          };
          setEnvLine('GOOGLE_APPS_SCRIPT_URL', validAppsUrl.toString());
          if (cleanNeonUrl) {
            setEnvLine('NEON_DATABASE_URL', cleanNeonUrl);
          }
          fs.writeFileSync(envFile, `${lines.join('\n').trim()}\n`, 'utf-8');
        } catch {
          // non-fatal; db.appsScriptUrl is already saved in speednet-db.json
        }
      }

      const nowHasEmployee = db.employees.some(
        (e) => e.active && Boolean(String(e.pinHash || '').trim())
      );
      const needsSetupNow = !(db.adminClaimed || nowHasEmployee);
      res.json({
        ok: true,
        needsSetup: needsSetupNow,
        neonConfigured: isNeonPostgresConfigured(),
        counts: {
          customers: db.customers.length,
          employees: db.employees.length,
          receipts: db.receipts.length,
        },
        message: needsSetupNow
          ? 'অনলাইন Google Sheet কানেক্ট হয়েছে (শিটটি বর্তমানে খালি — এখন প্রথম অ্যাডমিন পিন তৈরি করুন)।'
          : `অনলাইন ডাটাবেজ সফলভাবে কানেক্ট হয়েছে (${db.customers.length} গ্রাহক, ${db.employees.length} কর্মচারী লোড হয়েছে)। এখন আপনার আগের মোবাইল নম্বর ও পিন দিয়ে লগইন করুন!`,
      });
    } catch (err) {
      next(err);
    }
  });

  // One-time first-run admin claim setup (locks permanently once claimed or when ADMIN_PIN env is set)
  app.post('/api/auth/setup', async (req, res, next) => {
    try {
      const ip = getClientIp(req);
      const setupRate = loginFailureLimiter.check(`setup:${ip}`);
      if (!setupRate.allowed) {
        res.setHeader('Retry-After', String(setupRate.retryAfterSec));
        res.status(429).json({
          error: `অতিরিক্ত প্রচেষ্টা। ${setupRate.retryAfterSec} সেকেন্ড পরে আবার চেষ্টা করুন।`,
        });
        return;
      }
      loginFailureLimiter.hit(`setup:${ip}`);

      const sheetsConfigured = isSheetsDatabaseConfigured(db.appsScriptUrl);
      await ensureHydrated({ force: true, pushIfEmpty: false });

      if (sheetsConfigured && lastSheetsReadError && !hasHydratedFromSheets) {
        res.status(503).json({
          error: `Google Sheet-এ কানেক্ট করা যায়নি (${lastSheetsReadError})। Apps Script URL, Secret এবং "Who has access: Anyone" যাচাই করুন।`,
        });
        return;
      }

      if (isEnvAdminOverrideActive() || db.adminClaimed) {
        res.status(409).json({ error: 'Admin account is already configured. Please log in.' });
        return;
      }

      const name = String(req.body?.name ?? 'আব্দুল কাদের (Admin)').trim().slice(0, 80);
      const mobile = normalizeMobile(String(req.body?.mobile ?? ''));
      const pin = normalizePin(String(req.body?.pin ?? ''));

      if (mobile.length < 10) {
        res.status(400).json({ error: 'Please enter a valid employee mobile number (11 digits).' });
        return;
      }
      if (pin.length < 4 || pin.length > 32) {
        res.status(400).json({ error: 'Admin PIN must be between 4 and 32 characters.' });
        return;
      }

      const { salt, hash } = hashPin(pin);
      const admin = db.employees.find((e) => e.id === 'emp-admin');
      if (admin) {
        admin.name = name || admin.name;
        admin.mobile = mobile;
        admin.pinSalt = salt;
        admin.pinHash = hash;
        admin.active = true;
        admin.permissions = { ...ROLE_PERMISSION_PRESETS.Admin };
      } else {
        db.employees.unshift({
          id: 'emp-admin',
          name: name || 'আব্দুল কাদের (Admin)',
          mobile,
          role: 'Admin',
          active: true,
          permissions: { ...ROLE_PERMISSION_PRESETS.Admin },
          pinSalt: salt,
          pinHash: hash,
          createdAt: new Date().toISOString(),
        });
      }

      db.adminClaimed = true;
      const syncRes = await persistDatabase(db, { awaitSheets: true });
      if (sheetsConfigured && !syncRes.ok) {
        res.status(502).json({
          error: `Google Sheet-এ অ্যাডমিন সেভ করা যায়নি: ${syncRes.error || 'Unknown error'}। Apps Script Deployment ("Who has access: Anyone") ও GOOGLE_APPS_SCRIPT_SECRET যাচাই করুন।`,
        });
        return;
      }

      const target = db.employees.find((e) => e.id === 'emp-admin')!;
      const token = createSessionToken(target.id);
      setSessionCookie(res, token, req);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ token, employee: toPublicEmployee(target) });
    } catch (err) {
      next(err);
    }
  });

  // Employee mobile number + PIN login
  app.post('/api/auth/login', async (req, res, next) => {
    try {
      const ip = getClientIp(req);
      const mobile = normalizeMobile(String(req.body?.mobile ?? ''));
      const pin = normalizePin(String(req.body?.pin ?? ''));
      const rateKey = `login:${ip}:${mobile || 'none'}`;
      const ipRateKey = `login-ip:${ip}`;

      const mobileRate = loginFailureLimiter.check(rateKey);
      const ipRate = loginFailureLimiter.check(ipRateKey);
      if (!mobileRate.allowed || !ipRate.allowed) {
        const retrySec = Math.max(mobileRate.retryAfterSec, ipRate.retryAfterSec);
        res.setHeader('Retry-After', String(retrySec));
        res.status(429).json({
          error: `নিরাপত্তার জন্য লগইন সাময়িকভাবে সীমিত করা হয়েছে। ${retrySec} সেকেন্ড পর আবার চেষ্টা করুন।`,
        });
        return;
      }

      if (!mobile || !pin) {
        res.status(400).json({ error: 'মোবাইল নম্বর এবং পিন (PIN) উভয়ই প্রয়োজন।' });
        return;
      }

      const checkCredentials = (): { emp: StoredEmployee | null; valid: boolean } => {
        const candidate = db.employees.find((e) => normalizeMobile(e.mobile) === mobile);
        if (!candidate || !candidate.active) {
          return { emp: null, valid: false };
        }

        const envAdminPin = normalizePin(process.env.ADMIN_PIN || '');
        let valid = false;
        if (candidate.id === 'emp-admin' && envAdminPin) {
          const a = crypto.createHash('sha256').update(pin).digest();
          const b = crypto.createHash('sha256').update(envAdminPin).digest();
          valid = crypto.timingSafeEqual(a, b);
        } else {
          valid = verifyPin(pin, candidate.pinSalt, candidate.pinHash);
        }
        return { emp: candidate, valid };
      };

      let result = checkCredentials();
      if ((!result.emp || !result.valid) && isSheetsDatabaseConfigured(db.appsScriptUrl)) {
        // Force-refresh from Google Sheets once before rejecting login (handles fresh Sheet updates)
        await ensureHydrated({ force: true, pushIfEmpty: false });
        result = checkCredentials();
      }

      if (!result.emp || !result.valid) {
        loginFailureLimiter.hit(rateKey);
        loginFailureLimiter.hit(ipRateKey);
        res.status(401).json({
          error: !result.emp
            ? 'এই মোবাইল নম্বরটি রেজিস্টার্ড নয় বা অ্যাকাউন্টটি নিষ্ক্রিয়। (Unregistered or inactive mobile number)'
            : 'ভুল পিন (PIN) দিয়েছেন। সঠিক পিন দিয়ে আবার চেষ্টা করুন। (Incorrect PIN)',
        });
        return;
      }

      loginFailureLimiter.reset(rateKey);
      loginFailureLimiter.reset(ipRateKey);

      const token = createSessionToken(result.emp.id);
      setSessionCookie(res, token, req);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ token, employee: toPublicEmployee(result.emp) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    const header = req.headers.authorization || '';
    const hasBearer = header.startsWith('Bearer ') && Boolean(header.slice(7).trim());
    if (!hasBearer && parseSessionCookie(req.headers.cookie) && !verifyCsrfForCookieMutation(req)) {
      res.status(403).json({ error: 'Cross-site logout rejected.' });
      return;
    }
    if (hasBearer) {
      revokeSessionToken(header.slice(7).trim());
    }
    const cookieToken = parseSessionCookie(req.headers.cookie);
    if (cookieToken) {
      revokeSessionToken(cookieToken);
    }
    clearSessionCookie(res, req);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ employee: toPublicEmployee(req.employee!) });
  });

  // Main portal snapshot (filtered by employee permissions; pulls live Google Sheets & Neon on refresh or cold start)
  app.get('/api/portal-data', requireAuth, async (req: AuthedRequest, res) => {
    if (
      (isSheetsDatabaseConfigured(db.appsScriptUrl) &&
        (req.query.refresh === '1' || (!hasHydratedFromSheets && db.customers.length === 0))) ||
      (IS_SERVERLESS && isNeonPostgresConfigured())
    ) {
      await ensureHydrated({
        force: req.query.refresh === '1',
        pushIfEmpty: false,
      });
    }
    if (req.query.refresh === '1') {
      await runScheduledNetworkSync(true);
    }
    const emp = req.employee!;
    const canSeeFinancials =
      emp.permissions.dashboard ||
      emp.permissions.dueAlert ||
      emp.permissions.accounts ||
      emp.permissions.paidCustomers ||
      emp.permissions.customers ||
      emp.permissions.dataUpload ||
      emp.permissions.discord;
    const canSeeCustomers =
      canSeeFinancials ||
      emp.permissions.pon ||
      emp.permissions.networkDiagram;
    const canSeeReceipts =
      emp.permissions.dashboard || emp.permissions.accounts || emp.permissions.paidCustomers;
    const canSeePon =
      canSeeCustomers || emp.permissions.pon || emp.permissions.networkDiagram;
    const canSeeTelemetry =
      emp.permissions.dashboard ||
      emp.permissions.customers ||
      emp.permissions.pon ||
      emp.permissions.networkDiagram ||
      emp.permissions.mikrotik;

    const scopedCustomers = !canSeeCustomers
      ? []
      : canSeeFinancials
        ? db.customers
        : db.customers.map((c) => ({
            ...c,
            netBill: 0,
            balance: 0,
            lastPaymentDate: undefined,
            lastInvoiceNo: undefined,
          }));

    await processPendingNetworkAlertDeliveries();

    res.json({
      customers: scopedCustomers,
      receipts: canSeeReceipts ? db.receipts : [],
      employees: emp.permissions.employees
        ? db.employees.map(toPublicEmployee)
        : [toPublicEmployee(emp)],
      pons: canSeePon ? db.pons || [] : [],
      areas: canSeePon ? db.areas || [] : [],
      tjBoxes: canSeePon ? db.tjBoxes || [] : [],
      networkDiagram: canSeePon ? db.networkDiagram || { positions: {} } : undefined,
      mikrotikSessions: canSeeTelemetry ? db.mikrotikSessions || [] : [],
      networkEvents: canSeeTelemetry ? recentNetworkEvents.slice(0, 50) : [],
      broadcasts: getVisibleBroadcastsForEmployee(emp),
      autoPushConfig: getResolvedAutoPushConfig(),
      networkSummary: canSeeTelemetry ? getCurrentNetworkSummary() : undefined,
      referenceDate: getLocalISODate(),
    });
  });

  // Real-Time 0s Server-Sent Events stream for MikroTik live status & outages
  app.get('/api/network/stream', requireAuth, async (req: AuthedRequest, res) => {
    const emp = req.employee!;
    const canSeeTelemetry =
      emp.permissions.dashboard ||
      emp.permissions.customers ||
      emp.permissions.pon ||
      emp.permissions.networkDiagram ||
      emp.permissions.mikrotik;
    if (!canSeeTelemetry) {
      res.status(403).json({ error: 'Permission denied for live network stream.' });
      return;
    }

    if (IS_SERVERLESS && isNeonPostgresConfigured()) {
      await hydrateNeonLiveOnly().catch(() => false);
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === 'function') {
      (res as unknown as { flushHeaders: () => void }).flushHeaders();
    }

    networkStreamClients.add(res);
    try {
      res.write(`event: snapshot\ndata: ${buildLiveNetworkStreamPayload('init')}\n\n`);
    } catch {
      networkStreamClients.delete(res);
      return;
    }

    const pingTimer = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        clearInterval(pingTimer);
        networkStreamClients.delete(res);
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(pingTimer);
        networkStreamClients.delete(res);
      }
    }, 15_000);

    req.on('close', () => {
      clearInterval(pingTimer);
      networkStreamClients.delete(res);
    });
  });

  // Download ready-to-deploy Google Apps Script template (Code.gs)
  app.get('/api/apps-script-template', requireAuth, (req: AuthedRequest, res) => {
    const emp = req.employee!;
    if (!emp.permissions.appsScript && !emp.permissions.dataUpload) {
      res.status(403).json({ error: 'Permission denied for Apps Script template.' });
      return;
    }
    const code = readAppsScriptTemplate();
    if (!code) {
      res.status(404).json({ error: 'Apps Script template not found.' });
      return;
    }
    res.json({ code, filename: 'Code.gs' });
  });

  // Google Sheets Apps Script connection overview
  app.get('/api/apps-script/status', requireAuth, requirePermission('appsScript'), (_req, res) => {
    const resolved = getConfiguredAppsScriptUrl(db.appsScriptUrl);
    const source = db.appsScriptUrl
      ? 'portal'
      : validateAppsScriptUrl(process.env.GOOGLE_APPS_SCRIPT_URL || '')
        ? 'env'
        : 'none';
    const rawUrlForDisplay = db.appsScriptUrl || (source === 'env' ? resolved?.toString() || '' : '');
    res.json({
      configured: Boolean(resolved),
      url: rawUrlForDisplay ? maskAppsScriptUrl(rawUrlForDisplay) : '',
      source,
      hasSecret: hasAppsScriptSecretConfigured(),
      isServerless: IS_SERVERLESS,
      counts: {
        customers: db.customers.length,
        receipts: db.receipts.length,
        employees: db.employees.length,
        pons: (db.pons || []).length,
        areas: (db.areas || []).length,
        tjBoxes: (db.tjBoxes || []).length,
        mikrotikSessions: (db.mikrotikSessions || []).length,
      },
      lastSheetsReadError,
      lastSheetsWriteError,
    });
  });

  // Live Database Health, Integrity Check & Local Backup Export
  app.get('/api/database/status', requireAuth, requirePermission('appsScript'), (_req, res) => {
    const { report } = sanitizeAndNormalizeDatabase(db);
    const dbExists = fs.existsSync(DB_FILE);
    const backupExists = fs.existsSync(DB_BACKUP_FILE);
    const dbSizeBytes = dbExists ? fs.statSync(DB_FILE).size : 0;
    const backupSizeBytes = backupExists ? fs.statSync(DB_BACKUP_FILE).size : 0;
    const resolvedSheets = getConfiguredAppsScriptUrl(db.appsScriptUrl);
    const sheetsSource = db.appsScriptUrl
      ? 'portal'
      : validateAppsScriptUrl(process.env.GOOGLE_APPS_SCRIPT_URL || '')
        ? 'env'
        : 'none';

    res.json({
      ok: true,
      schemaVersion: '2.3',
      storageMode: IS_SERVERLESS ? 'serverless_sheets' : 'local_json_plus_sheets',
      localFile: {
        exists: dbExists,
        sizeBytes: dbSizeBytes,
        backupExists,
        backupSizeBytes,
        lastSavedAt: lastLocalSavedAt,
        lastWriteError: lastLocalWriteError,
        recoveredFromBackupOnBoot,
      },
      sheets: {
        configured: Boolean(resolvedSheets),
        source: sheetsSource,
        hasSecret: hasAppsScriptSecretConfigured(),
        lastHydratedAt: lastHydratedAt > 0 ? new Date(lastHydratedAt).toISOString() : null,
        lastReadError: lastSheetsReadError,
        lastWriteError: lastSheetsWriteError,
      },
      integrity: {
        healthy: report.healthy && !lastLocalWriteError,
        pendingRepairs: report.repairs,
        bootRepairs: lastIntegrityRepairs,
      },
      counts: {
        customers: db.customers.length,
        receipts: db.receipts.length,
        employees: db.employees.length,
        pons: (db.pons || []).length,
        areas: (db.areas || []).length,
        tjBoxes: (db.tjBoxes || []).length,
        mikrotikSessions: (db.mikrotikSessions || []).length,
      },
    });
  });

  app.get('/api/database/backup', requireAuth, requirePermission('appsScript'), (_req, res) => {
    const safeSnapshot = buildSanitizedPortableDatabase(db, { includePushRuntime: false });
    const exportedAt = new Date().toISOString();
    const dateStamp = getLocalISODate();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="speednet-rupsha-db-backup-${dateStamp}.json"`
    );
    res.send(
      JSON.stringify(
        {
          app: 'SpeedNet Rupsha Billing Portal',
          schemaVersion: '2.0',
          exportedAt,
          database: safeSnapshot,
        },
        null,
        2
      )
    );
  });

  // Save & connect Google Apps Script Web App URL directly from the Apps Script page
  app.post(
    '/api/apps-script/config',
    requireAuth,
    requirePermission('appsScript'),
    async (req, res, next) => {
      try {
        const rawUrl = String(req.body?.url ?? '').trim();
        const validated = validateAppsScriptUrl(rawUrl);
        if (!validated) {
          res.status(400).json({
            error:
              'সঠিক Google Apps Script Web App URL দিন। URL-টি অবশ্যই https://script.google.com/macros/s/.../exec ফরম্যাটে হতে হবে।',
          });
          return;
        }

        const normalizedUrl = validated.toString();
        db.appsScriptUrl = normalizedUrl;
        saveDatabase(db);

        // Immediately verify live connectivity and initialize empty Google Sheet with current data
        const probe = await enqueueSheetsOp(() => fetchDatabaseFromSheets(normalizedUrl));
        if (!probe.ok) {
          res.json({
            ok: true,
            connected: false,
            url: maskAppsScriptUrl(normalizedUrl),
            source: 'portal',
            message: `URL সেভ হয়েছে, কিন্তু Google Sheet-এ কানেক্ট করা যায়নি: ${probe.error}`,
            counts: {
              customers: db.customers.length,
              receipts: db.receipts.length,
              employees: db.employees.length,
            },
          });
          return;
        }

        if (probe.empty) {
          const initPush = await enqueueSheetsOp(() => pushDatabaseToSheets(db, normalizedUrl));
          if (!initPush.ok) {
            res.json({
              ok: true,
              connected: false,
              url: normalizedUrl,
              source: 'portal',
              message: `URL সেভ হয়েছে, তবে প্রথম সিঙ্ক ব্যর্থ হয়েছে: ${initPush.error}`,
              counts: {
                customers: db.customers.length,
                receipts: db.receipts.length,
                employees: db.employees.length,
              },
            });
            return;
          }
          res.json({
            ok: true,
            connected: true,
            url: maskAppsScriptUrl(normalizedUrl),
            source: 'portal',
            syncedAt: initPush.syncedAt || new Date().toISOString(),
            message:
              'Google Apps Script URL সফলভাবে কানেক্ট হয়েছে এবং আপনার Google Sheet-এ সব ডাটা স্বয়ংক্রিয়ভাবে সিঙ্ক হয়েছে!',
            counts: {
              customers: db.customers.length,
              receipts: db.receipts.length,
              employees: db.employees.length,
            },
          });
          return;
        }

        // Hydrate live customers, receipts, employees, PONs, Areas & TJ Splitters from existing Google Sheet
        if (probe.database && Array.isArray(probe.database.customers)) {
          const remote = probe.database;
          const nextDb: PortalDatabase = {
            ...db,
            customers: remote.customers,
            receipts: Array.isArray(remote.receipts) ? remote.receipts : [],
            employees:
              Array.isArray(remote.employees) && remote.employees.length > 0
                ? remote.employees
                : db.employees,
            adminClaimed:
              Array.isArray(remote.employees) && remote.employees.length > 0
                ? Boolean(remote.adminClaimed)
                : db.adminClaimed,
            pons: Array.isArray(remote.pons) ? remote.pons : db.pons || createDefaultPonGroups(),
            areas: Array.isArray(remote.areas) ? remote.areas : db.areas || [],
            tjBoxes: Array.isArray(remote.tjBoxes) ? remote.tjBoxes : db.tjBoxes || [],
            networkDiagram: remote.networkDiagram || db.networkDiagram,
            mikrotikConfig: IS_SERVERLESS ? undefined : db.mikrotikConfig,
            mikrotikSessions: IS_SERVERLESS ? [] : db.mikrotikSessions || [],
          };
          const { database: cleanDb, report } = sanitizeAndNormalizeDatabase(nextDb);
          db = cleanDb;
          lastIntegrityRepairs = report.repairs;
          syncEnvAdminOverrides(db);
          initMikrotikRealtimeRuntime();
          hasHydratedFromSheets = true;
          lastHydratedAt = Date.now();
          saveDatabase(db);
        }

        res.json({
          ok: true,
          connected: true,
          url: maskAppsScriptUrl(normalizedUrl),
          source: 'portal',
          syncedAt: new Date().toISOString(),
          message:
            'Google Apps Script URL সফলভাবে কানেক্ট হয়েছে এবং আপনার Google Sheet থেকে সব ডাটা লোড হয়েছে!',
          counts: {
            customers: db.customers.length,
            receipts: db.receipts.length,
            employees: db.employees.length,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Disconnect saved portal Apps Script URL
  app.delete('/api/apps-script/config', requireAuth, requirePermission('appsScript'), (_req, res) => {
    delete db.appsScriptUrl;
    saveDatabase(db);
    const envFallback = validateAppsScriptUrl(process.env.GOOGLE_APPS_SCRIPT_URL || '');
    res.json({
      ok: true,
      configured: Boolean(envFallback),
      url: envFallback ? maskAppsScriptUrl(envFallback.toString()) : '',
      source: envFallback ? 'env' : 'none',
    });
  });

  // Manual two-way sync with Google Sheets Apps Script Web App
  app.post(
    '/api/apps-script/sync',
    requireAuth,
    requirePermission('appsScript'),
    async (req, res) => {
      const activeUrl = db.appsScriptUrl;
      if (!isSheetsDatabaseConfigured(activeUrl)) {
        res.status(400).json({
          error:
            'কোনো Google Apps Script URL সেট করা নেই। উপরে আপনার Web App URL (/exec) পেস্ট করে Save & Connect করুন।',
        });
        return;
      }

      const direction = req.body?.direction === 'pull' ? 'pull' : 'push';
      if (direction === 'pull') {
        const updated = await ensureHydrated({ force: true, pushIfEmpty: false });
        res.json({
          ok: true,
          direction: 'pull',
          message: updated
            ? 'Google Sheet থেকে সর্বশেষ ডাটা সফলভাবে সিঙ্ক হয়েছে।'
            : 'Google Sheet-এ কোনো নতুন রেকর্ড পাওয়া যায়নি বা শিটটি ফাঁকা রয়েছে।',
          syncedAt: new Date().toISOString(),
          counts: {
            customers: db.customers.length,
            receipts: db.receipts.length,
            employees: db.employees.length,
          },
        });
        return;
      }

      const pushResult = await enqueueSheetsOp(() => pushDatabaseToSheets(db, activeUrl));
      if (!pushResult.ok) {
        res.status(502).json({
          error:
            pushResult.error ||
            'Google Sheet-এ ডাটা পাঠাতে সমস্যা হয়েছে। Web App ডিপ্লয়মেন্ট ও পারমিশন যাচাই করুন।',
        });
        return;
      }

      lastAppsScriptSchemaVersion = pushResult.schemaVersion || '1.0';
      const isOutdatedScript = lastAppsScriptSchemaVersion !== '2.3';
      res.json({
        ok: true,
        direction: 'push',
        schemaVersion: lastAppsScriptSchemaVersion,
        outdatedScript: isOutdatedScript,
        message: isOutdatedScript
          ? 'ডাটা পাঠানো হয়েছে, তবে Apps Script v2.3 আপডেট প্রয়োজন। নতুন Code.gs বসিয়ে setup() চালান, তারপর Deploy → Manage deployments → Edit → New version দিয়ে redeploy করুন।'
          : 'গ্রাহক (PPPoE Username সহ), পেমেন্ট, PON/TJ এবং network diagram ডাটা Google Sheet-এ সেভ হয়েছে।',
        syncedAt: new Date().toISOString(),
        counts: {
          customers: db.customers.length,
          receipts: db.receipts.length,
          employees: db.employees.length,
        },
      });
    }
  );

  // Discord Webhook Reminder status (never exposes raw webhook token)
  app.get('/api/discord/status', requireAuth, requirePermission('discord'), (_req, res) => {
    const resolved = getResolvedDiscordWebhook(db.discordWebhook);
    const tz = db.discordWebhook?.timezone || DEFAULT_DISCORD_TIMEZONE;
    const sendHour =
      typeof db.discordWebhook?.sendHour === 'number'
        ? db.discordWebhook.sendHour
        : DEFAULT_DISCORD_SEND_HOUR;
    const sendMinute =
      typeof db.discordWebhook?.sendMinute === 'number'
        ? db.discordWebhook.sendMinute
        : DEFAULT_DISCORD_SEND_MINUTE;
    const clock = getZonedClockParts(new Date(), tz);
    const targets = getDiscordReminderTargets(
      db.customers,
      clock.isoDate,
      db.discordWebhook?.sentKeys
    );

    const expResolved = getResolvedExpiredDiscordWebhook(db.discordExpiredWebhook);
    const expTz = db.discordExpiredWebhook?.timezone || DEFAULT_DISCORD_TIMEZONE;
    const expSendHour =
      typeof db.discordExpiredWebhook?.sendHour === 'number'
        ? db.discordExpiredWebhook.sendHour
        : DEFAULT_DISCORD_SEND_HOUR;
    const expSendMinute =
      typeof db.discordExpiredWebhook?.sendMinute === 'number'
        ? db.discordExpiredWebhook.sendMinute
        : DEFAULT_DISCORD_SEND_MINUTE;
    const expIntervalDays = Math.max(
      1,
      Math.min(
        30,
        Math.floor(db.discordExpiredWebhook?.intervalDays ?? DEFAULT_EXPIRED_INTERVAL_DAYS)
      )
    );
    const expClock = getZonedClockParts(new Date(), expTz);
    const expTargets = getExpiredDiscordTargets(
      db.customers,
      expClock.isoDate,
      db.discordExpiredWebhook?.sentKeys
    );

    const netDiscord = getResolvedDiscordNetworkConfig();

    res.json({
      configured: Boolean(resolved.url),
      maskedUrl: resolved.rawUrl ? maskDiscordWebhookUrl(resolved.rawUrl) : '',
      source: resolved.source,
      enabled: db.discordWebhook ? Boolean(db.discordWebhook.enabled) : Boolean(resolved.url),
      sendHour,
      sendMinute,
      sendTime: formatSendTimeLabel(sendHour, sendMinute),
      timezone: tz,
      lastSentDate: db.discordWebhook?.lastSentDate || null,
      lastSentAt: db.discordWebhook?.lastSentAt || null,
      lastError: db.discordWebhook?.lastError || null,
      todayDate: clock.isoDate,
      tomorrowDate: targets.tomorrowDate,
      counts: {
        tomorrowExpiring: targets.tomorrowExpiring.length,
        totalTargets: targets.totalTargets,
        alreadySentCount: targets.alreadySentCount,
        alreadySentCustIds: targets.alreadySentCustIds,
      },
      expiredChannel: {
        configured: Boolean(expResolved.url),
        maskedUrl: expResolved.rawUrl ? maskDiscordWebhookUrl(expResolved.rawUrl) : '',
        source: expResolved.source,
        enabled: db.discordExpiredWebhook
          ? Boolean(db.discordExpiredWebhook.enabled)
          : Boolean(expResolved.url),
        sendHour: expSendHour,
        sendMinute: expSendMinute,
        sendTime: formatSendTimeLabel(expSendHour, expSendMinute),
        intervalDays: expIntervalDays,
        timezone: expTz,
        lastSentDate: db.discordExpiredWebhook?.lastSentDate || null,
        lastSentAt: db.discordExpiredWebhook?.lastSentAt || null,
        lastError: db.discordExpiredWebhook?.lastError || null,
        nextSendDate: getNextIntervalSendDate(
          db.discordExpiredWebhook?.lastSentDate,
          expIntervalDays,
          expClock.isoDate
        ),
        expiredCount: expTargets.totalTargets,
        alreadySentCount: expTargets.alreadySentCount,
        alreadySentCustIds: expTargets.alreadySentCustIds,
      },
      networkChannel: {
        configured: Boolean(netDiscord.resolved.url),
        maskedUrl: netDiscord.resolved.rawUrl
          ? maskDiscordWebhookUrl(netDiscord.resolved.rawUrl)
          : '',
        source: netDiscord.resolved.source,
        enabled: netDiscord.enabled,
        notifyOffline: netDiscord.notifyOffline,
        notifyOnline: netDiscord.notifyOnline,
        notifyStillOffline: netDiscord.notifyStillOffline,
        lastSentAt: netDiscord.lastSentAt,
        lastError: netDiscord.lastError,
      },
      neonStatus: getNeonStatusSnapshot(),
    });
  });

  // Dedicated Discord Live Network Alerts (Offline / Still-Offline 2nd Alert / Back-Online)
  app.get('/api/discord/network-status', requireAuth, (_req, res) => {
    const netDiscord = getResolvedDiscordNetworkConfig();
    res.json({
      configured: Boolean(netDiscord.resolved.url),
      maskedUrl: netDiscord.resolved.rawUrl
        ? maskDiscordWebhookUrl(netDiscord.resolved.rawUrl)
        : '',
      source: netDiscord.resolved.source,
      enabled: netDiscord.enabled,
      notifyOffline: netDiscord.notifyOffline,
      notifyOnline: netDiscord.notifyOnline,
      notifyStillOffline: netDiscord.notifyStillOffline,
      lastSentAt: netDiscord.lastSentAt,
      lastError: netDiscord.lastError,
      neonStatus: getNeonStatusSnapshot(),
    });
  });

  app.post('/api/discord/network-config', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (!emp.permissions.discord && !emp.permissions.notifications && emp.role !== 'Admin') {
        res.status(403).json({ error: 'Discord Network Webhook পরিবর্তনের অনুমতি নেই।' });
        return;
      }
      const rawUrl = String(req.body?.webhookUrl ?? '').trim();
      const prev = db.discordNetworkWebhook;
      let finalUrl = prev?.webhookUrl || '';
      if (rawUrl) {
        const validated = validateDiscordWebhookUrl(rawUrl);
        if (!validated) {
          res.status(400).json({
            error: 'সঠিক Discord Webhook URL দিন (https://discord.com/api/webhooks/...).',
          });
          return;
        }
        finalUrl = validated.toString();
      }
      const envUrl = (process.env.DISCORD_NETWORK_WEBHOOK_URL || '').trim();
      if (!finalUrl && !envUrl && !getResolvedDiscordWebhook(db.discordWebhook).url) {
        res.status(400).json({
          error: 'Discord Live Network Webhook URL পেস্ট করুন অথবা .env-এ DISCORD_NETWORK_WEBHOOK_URL সেট করুন।',
        });
        return;
      }

      db.discordNetworkWebhook = {
        webhookUrl: finalUrl,
        enabled: req.body?.enabled === undefined ? true : Boolean(req.body.enabled),
        notifyOffline:
          req.body?.notifyOffline === undefined
            ? prev?.notifyOffline ?? true
            : Boolean(req.body.notifyOffline),
        notifyOnline:
          req.body?.notifyOnline === undefined
            ? prev?.notifyOnline ?? true
            : Boolean(req.body.notifyOnline),
        notifyStillOffline:
          req.body?.notifyStillOffline === undefined
            ? prev?.notifyStillOffline ?? true
            : Boolean(req.body.notifyStillOffline),
        lastSentAt: prev?.lastSentAt,
        lastError: undefined,
      };
      await persistDatabase(db);
      await persistNeonKvSafe('discord_network_webhook', db.discordNetworkWebhook);
      const netDiscord = getResolvedDiscordNetworkConfig();
      res.json({
        ok: true,
        message: 'Discord লাইভ নেটওয়ার্ক Webhook সংরক্ষণ করা হয়েছে।',
        networkChannel: {
          configured: Boolean(netDiscord.resolved.url),
          maskedUrl: netDiscord.resolved.rawUrl
            ? maskDiscordWebhookUrl(netDiscord.resolved.rawUrl)
            : '',
          source: netDiscord.resolved.source,
          enabled: netDiscord.enabled,
          notifyOffline: netDiscord.notifyOffline,
          notifyOnline: netDiscord.notifyOnline,
          notifyStillOffline: netDiscord.notifyStillOffline,
          lastSentAt: netDiscord.lastSentAt,
          lastError: netDiscord.lastError,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/discord/network-config', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (!emp.permissions.discord && !emp.permissions.notifications && emp.role !== 'Admin') {
        res.status(403).json({ error: 'Discord Network Webhook মুছার অনুমতি নেই।' });
        return;
      }
      db.discordNetworkWebhook = undefined;
      await persistDatabase(db);
      await persistNeonKvSafe('discord_network_webhook', null);
      const netDiscord = getResolvedDiscordNetworkConfig();
      res.json({
        ok: true,
        message: 'Discord লাইভ নেটওয়ার্ক Webhook ডিসকানেক্ট করা হয়েছে।',
        networkChannel: {
          configured: Boolean(netDiscord.resolved.url),
          maskedUrl: netDiscord.resolved.rawUrl
            ? maskDiscordWebhookUrl(netDiscord.resolved.rawUrl)
            : '',
          source: netDiscord.resolved.source,
          enabled: netDiscord.enabled,
          notifyOffline: netDiscord.notifyOffline,
          notifyOnline: netDiscord.notifyOnline,
          notifyStillOffline: netDiscord.notifyStillOffline,
          lastSentAt: netDiscord.lastSentAt,
          lastError: netDiscord.lastError,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/discord/network-test', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (!emp.permissions.discord && !emp.permissions.notifications && emp.role !== 'Admin') {
        res.status(403).json({ error: 'টেস্ট এলার্ট পাঠানোর অনুমতি নেই।' });
        return;
      }
      const netDiscord = getResolvedDiscordNetworkConfig();
      if (!netDiscord.resolved.url) {
        res.status(400).json({
          error: 'আগে Discord Live Network Webhook URL সেভ করুন।',
        });
        return;
      }
      const autoCfg = getResolvedAutoPushConfig();
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const startedIso = new Date(nowMs - 15 * 60 * 1000).toISOString();
      const kind =
        req.body?.kind === 'online'
          ? 'online'
          : req.body?.kind === 'still_offline'
            ? 'still_offline'
            : 'offline';
      const sampleCustomer = db.customers[0];
      const sampleFiber = resolveCustomerFiberCoreDetails(sampleCustomer, db.tjBoxes, db.pons);
      const sample = formatNetworkNotificationEvent(
        {
          id: `discord-test-${nowMs}`,
          type: kind === 'online' ? 'connection_online' : 'connection_down',
          ...(kind === 'still_offline'
            ? { messageTemplate: 'connection_still_offline' as const }
            : {}),
          severity: kind === 'online' ? 'success' : kind === 'still_offline' ? 'warning' : 'critical',
          title: '',
          body: '',
          customerName: sampleCustomer?.name || 'Test Customer',
          area: sampleCustomer?.area || 'Rupsha',
          pppoeUsername: sampleCustomer?.pppoeUsername || 'test_user@sp',
          ponPort: sampleFiber.ponPort || 'PON-1',
          tjLabel: sampleFiber.tjLabel || sampleCustomer?.tjNumber || 'TJ-01',
          tjCoreColor: sampleFiber.tjCoreColor || 'C1 · Blue',
          fiberCoreColor: sampleFiber.fiberCoreColor || 'C3 · Green',
          splitterPort: sampleFiber.splitterPort || 2,
          outageStartedAt: startedIso,
          downTime: '15m',
          statusLabel:
            kind === 'online'
              ? 'PPPoE Online'
              : kind === 'still_offline'
                ? 'Still Offline (15m)'
                : 'PPPoE Offline',
          timestamp: nowIso,
        },
        autoCfg.messageTemplates,
        nowMs,
        autoCfg.timePeriods
      );
      const sent = await sendDiscordNetworkAlert([sample], kind);
      if (!sent) {
        res.status(502).json({
          error:
            db.discordNetworkWebhook?.lastError ||
            'Discord Webhook-এ টেস্ট মেসেজ পাঠানো যায়নি। URL ও Enabled স্টেটাস চেক করুন।',
        });
        return;
      }
      res.json({
        ok: true,
        message: `Discord-এ লাইভ টেস্ট (${kind === 'online' ? 'Back Online' : kind === 'still_offline' ? 'Still Offline 2nd Reminder' : 'User Offline'}) সফলভাবে পাঠানো হয়েছে!`,
      });
    } catch (err) {
      next(err);
    }
  });

  // Neon PostgreSQL Live Telemetry & Webhook Store status & test
  app.get('/api/neon/status', requireAuth, (_req, res) => {
    res.json(getNeonStatusSnapshot());
  });

  app.post('/api/neon/test', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      if (req.employee!.role !== 'Admin' && !req.employee!.permissions.mikrotik) {
        res.status(403).json({ error: 'Only Admin or MikroTik operators can test Neon PostgreSQL.' });
        return;
      }
      const result = await testNeonConnection();
      if (result.ok) {
        await saveNeonLiveKv('mikrotik_sessions', db.mikrotikSessions || []);
        await saveNeonLiveKv('auto_push_config', getResolvedAutoPushConfig());
        await saveNeonLiveKv('push_subscriptions', db.pushSubscriptions || []);
        if (db.discordNetworkWebhook) {
          await saveNeonLiveKv('discord_network_webhook', db.discordNetworkWebhook);
        }
      }
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Save or update Discord Webhook URL and daily schedule (defaults to 10:00 AM Bangladesh Time)
  app.post('/api/discord/config', requireAuth, requirePermission('discord'), (req, res) => {
    const rawInputUrl = String(req.body?.webhookUrl ?? '').trim();
    const enabled = req.body?.enabled === undefined ? true : Boolean(req.body.enabled);
    const rawHour = Number(req.body?.sendHour ?? DEFAULT_DISCORD_SEND_HOUR);
    const rawMinute = Number(req.body?.sendMinute ?? DEFAULT_DISCORD_SEND_MINUTE);

    if (!Number.isInteger(rawHour) || rawHour < 0 || rawHour > 23) {
      res.status(400).json({ error: 'সঠিক ঘণ্টা (0–23) নির্বাচন করুন।' });
      return;
    }
    if (!Number.isInteger(rawMinute) || rawMinute < 0 || rawMinute > 59) {
      res.status(400).json({ error: 'সঠিক মিনিট (0–59) নির্বাচন করুন।' });
      return;
    }

    let finalUrl = db.discordWebhook?.webhookUrl || '';
    if (rawInputUrl) {
      const validated = validateDiscordWebhookUrl(rawInputUrl);
      if (!validated) {
        res.status(400).json({
          error:
            'সঠিক Discord Webhook URL দিন। URL-টি অবশ্যই https://discord.com/api/webhooks/... ফরম্যাটে হতে হবে।',
        });
        return;
      }
      finalUrl = validated.toString();
    }

    const envResolved = getResolvedDiscordWebhook(
      finalUrl
        ? {
            webhookUrl: finalUrl,
            enabled,
            sendHour: rawHour,
            sendMinute: rawMinute,
            timezone: DEFAULT_DISCORD_TIMEZONE,
          }
        : undefined
    );

    if (!envResolved.url) {
      res.status(400).json({
        error: 'অনুগ্রহ করে প্রথমে আপনার Discord Webhook URL পেস্ট করুন।',
      });
      return;
    }

    db.discordWebhook = {
      webhookUrl: finalUrl,
      enabled,
      sendHour: rawHour,
      sendMinute: rawMinute,
      timezone: DEFAULT_DISCORD_TIMEZONE,
      lastSentDate: db.discordWebhook?.lastSentDate,
      lastSentAt: db.discordWebhook?.lastSentAt,
      lastError: undefined,
      sentKeys: db.discordWebhook?.sentKeys,
    };
    saveDatabase(db);

    const timeLabel = formatSendTimeLabel(rawHour, rawMinute);
    res.json({
      ok: true,
      configured: true,
      maskedUrl: maskDiscordWebhookUrl(envResolved.rawUrl),
      source: finalUrl ? 'portal' : envResolved.source,
      enabled,
      sendHour: rawHour,
      sendMinute: rawMinute,
      sendTime: timeLabel,
      timezone: DEFAULT_DISCORD_TIMEZONE,
      message: enabled
        ? `Discord Webhook সেভ হয়েছে! প্রতিদিন সকাল ${timeLabel} (Bangladesh Time) থেকে অটো রিমাইন্ডার পাঠানো হবে।`
        : 'Discord Webhook সেভ হয়েছে (অটো শিডিউল সাময়িকভাবে বন্ধ আছে)।',
    });
  });

  // Disconnect saved portal Discord Webhook URL
  app.delete('/api/discord/config', requireAuth, requirePermission('discord'), (_req, res) => {
    delete db.discordWebhook;
    saveDatabase(db);
    const resolved = getResolvedDiscordWebhook(undefined);
    res.json({
      ok: true,
      configured: Boolean(resolved.url),
      maskedUrl: resolved.rawUrl ? maskDiscordWebhookUrl(resolved.rawUrl) : '',
      source: resolved.source,
    });
  });

  // Manually send live Due & Expiry reminder digest to Discord right now
  app.post('/api/discord/send-now', requireAuth, requirePermission('discord'), async (req, res) => {
    const resolved = getResolvedDiscordWebhook(db.discordWebhook);
    if (!resolved.url) {
      res.status(400).json({
        error: 'কোনো Discord Webhook URL সেট করা নেই। আগে Webhook URL সেভ করুন।',
      });
      return;
    }

    const isTest = Boolean(req.body?.isTest);
    const tz = db.discordWebhook?.timezone || DEFAULT_DISCORD_TIMEZONE;
    const sendHour =
      typeof db.discordWebhook?.sendHour === 'number'
        ? db.discordWebhook.sendHour
        : DEFAULT_DISCORD_SEND_HOUR;
    const sendMinute =
      typeof db.discordWebhook?.sendMinute === 'number'
        ? db.discordWebhook.sendMinute
        : DEFAULT_DISCORD_SEND_MINUTE;
    const clock = getZonedClockParts(new Date(), tz);

    const result = await sendDiscordReminderDigest(resolved.url, db.customers, clock.isoDate, {
      isTest,
      sendTimeLabel: formatSendTimeLabel(sendHour, sendMinute),
      sentKeys: isTest ? undefined : db.discordWebhook?.sentKeys,
    });

    if (!result.ok) {
      if (db.discordWebhook) {
        db.discordWebhook.lastError = result.error;
        saveDatabase(db);
      }
      res.status(502).json({
        error: result.error || 'Discord-এ মেসেজ পাঠানো যায়নি। Webhook URL যাচাই করুন।',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    if (!isTest && result.sentMessages > 0 && result.sentCustomers.length > 0) {
      if (!db.discordWebhook) {
        db.discordWebhook = {
          webhookUrl: '',
          enabled: true,
          sendHour,
          sendMinute,
          timezone: tz,
        };
      }
      db.discordWebhook.sentKeys = recordCustomersSentToDiscord(
        db.discordWebhook.sentKeys,
        result.sentCustomers,
        nowIso
      );
      db.discordWebhook.lastSentAt = nowIso;
      db.discordWebhook.lastError = undefined;
      saveDatabase(db);
    } else if (db.discordWebhook && result.sentMessages > 0) {
      db.discordWebhook.lastSentAt = nowIso;
      db.discordWebhook.lastError = undefined;
      saveDatabase(db);
    }

    res.json({
      ok: true,
      sentMessages: result.sentMessages,
      customerCount: result.customerCount,
      skippedAlreadySent: result.alreadySentCount,
      sentAt: nowIso,
      message:
        result.customerCount > 0
          ? `Discord-এ আগামীকাল মেয়াদ শেষ হতে যাওয়া ${result.customerCount} জন নতুন গ্রাহকের রিমাইন্ডার পাঠানো হয়েছে!${
              result.alreadySentCount > 0
                ? ` (ইতিমধ্যে পাঠানো ${result.alreadySentCount} জন বাদ দেওয়া হয়েছে)`
                : ''
            }`
          : !isTest && result.alreadySentCount > 0
            ? `আগামীকালের সব গ্রাহক (${result.alreadySentCount} জন) ইতিমধ্যেই Discord-এ পাঠানো হয়ে গেছে — একই ডাটা ২য় বার পাঠানো হয়নি।`
            : 'আগামীকাল মেয়াদ শেষ হওয়ার মতো কোনো গ্রাহক নেই — টেস্ট কনফার্মেশন Discord-এ পাঠানো হয়েছে!',
    });
  });

  // Channel 2: Save or update Dedicated Expired Users List Discord Webhook (default every 3 days at 10:00 AM BD Time)
  app.post('/api/discord/expired/config', requireAuth, requirePermission('discord'), (req, res) => {
    const rawInputUrl = String(req.body?.webhookUrl ?? '').trim();
    const enabled = req.body?.enabled === undefined ? true : Boolean(req.body.enabled);
    const rawHour = Number(req.body?.sendHour ?? DEFAULT_DISCORD_SEND_HOUR);
    const rawMinute = Number(req.body?.sendMinute ?? DEFAULT_DISCORD_SEND_MINUTE);
    const rawInterval = Number(req.body?.intervalDays ?? DEFAULT_EXPIRED_INTERVAL_DAYS);

    if (!Number.isInteger(rawHour) || rawHour < 0 || rawHour > 23) {
      res.status(400).json({ error: 'সঠিক ঘণ্টা (0–23) নির্বাচন করুন।' });
      return;
    }
    if (!Number.isInteger(rawMinute) || rawMinute < 0 || rawMinute > 59) {
      res.status(400).json({ error: 'সঠিক মিনিট (0–59) নির্বাচন করুন।' });
      return;
    }
    if (!Number.isInteger(rawInterval) || rawInterval < 1 || rawInterval > 30) {
      res.status(400).json({ error: 'সঠিক ব্যবধান (১ থেকে ৩০ দিন) নির্বাচন করুন।' });
      return;
    }

    let finalUrl = db.discordExpiredWebhook?.webhookUrl || '';
    if (rawInputUrl) {
      const validated = validateDiscordWebhookUrl(rawInputUrl);
      if (!validated) {
        res.status(400).json({
          error:
            'সঠিক Discord Webhook URL দিন। URL-টি অবশ্যই https://discord.com/api/webhooks/... ফরম্যাটে হতে হবে।',
        });
        return;
      }
      finalUrl = validated.toString();
    }

    const envResolved = getResolvedExpiredDiscordWebhook(
      finalUrl
        ? {
            webhookUrl: finalUrl,
            enabled,
            sendHour: rawHour,
            sendMinute: rawMinute,
            intervalDays: rawInterval,
            timezone: DEFAULT_DISCORD_TIMEZONE,
          }
        : undefined
    );

    if (!envResolved.url) {
      res.status(400).json({
        error: 'অনুগ্রহ করে প্রথমে Expired List চ্যানেলের Discord Webhook URL পেস্ট করুন।',
      });
      return;
    }

    db.discordExpiredWebhook = {
      webhookUrl: finalUrl,
      enabled,
      sendHour: rawHour,
      sendMinute: rawMinute,
      intervalDays: rawInterval,
      timezone: DEFAULT_DISCORD_TIMEZONE,
      lastSentDate: db.discordExpiredWebhook?.lastSentDate,
      lastSentAt: db.discordExpiredWebhook?.lastSentAt,
      lastError: undefined,
      sentKeys: db.discordExpiredWebhook?.sentKeys,
    };
    saveDatabase(db);

    const timeLabel = formatSendTimeLabel(rawHour, rawMinute);
    const clock = getZonedClockParts(new Date(), DEFAULT_DISCORD_TIMEZONE);
    const nextSendDate = getNextIntervalSendDate(
      db.discordExpiredWebhook.lastSentDate,
      rawInterval,
      clock.isoDate
    );

    res.json({
      ok: true,
      configured: true,
      maskedUrl: maskDiscordWebhookUrl(envResolved.rawUrl),
      source: finalUrl ? 'portal' : envResolved.source,
      enabled,
      sendHour: rawHour,
      sendMinute: rawMinute,
      sendTime: timeLabel,
      intervalDays: rawInterval,
      timezone: DEFAULT_DISCORD_TIMEZONE,
      nextSendDate,
      message: enabled
        ? `Expired List Webhook সেভ হয়েছে! আজ থেকে প্রতি ${rawInterval} দিন পর পর সকাল ${timeLabel} (Bangladesh Time)-এ সকল মেয়াদোত্তীর্ণ তালিকা পাঠানো হবে।`
        : 'Expired List Webhook সেভ হয়েছে (অটো শিডিউল সাময়িকভাবে বন্ধ আছে)।',
    });
  });

  // Channel 2: Disconnect saved portal Expired List Discord Webhook
  app.delete(
    '/api/discord/expired/config',
    requireAuth,
    requirePermission('discord'),
    (_req, res) => {
      delete db.discordExpiredWebhook;
      saveDatabase(db);
      const resolved = getResolvedExpiredDiscordWebhook(undefined);
      res.json({
        ok: true,
        configured: Boolean(resolved.url),
        maskedUrl: resolved.rawUrl ? maskDiscordWebhookUrl(resolved.rawUrl) : '',
        source: resolved.source,
      });
    }
  );

  // Channel 2: Manually send All-Expired / Off-line customer list to Discord right now
  app.post(
    '/api/discord/expired/send-now',
    requireAuth,
    requirePermission('discord'),
    async (req, res) => {
      const resolved = getResolvedExpiredDiscordWebhook(db.discordExpiredWebhook);
      if (!resolved.url) {
        res.status(400).json({
          error: 'Expired List-এর কোনো Discord Webhook URL সেট করা নেই। আগে Webhook URL সেভ করুন।',
        });
        return;
      }

      const isTest = Boolean(req.body?.isTest);
      const tz = db.discordExpiredWebhook?.timezone || DEFAULT_DISCORD_TIMEZONE;
      const sendHour =
        typeof db.discordExpiredWebhook?.sendHour === 'number'
          ? db.discordExpiredWebhook.sendHour
          : DEFAULT_DISCORD_SEND_HOUR;
      const sendMinute =
        typeof db.discordExpiredWebhook?.sendMinute === 'number'
          ? db.discordExpiredWebhook.sendMinute
          : DEFAULT_DISCORD_SEND_MINUTE;
      const intervalDays = Math.max(
        1,
        Math.min(
          30,
          Math.floor(db.discordExpiredWebhook?.intervalDays ?? DEFAULT_EXPIRED_INTERVAL_DAYS)
        )
      );
      const clock = getZonedClockParts(new Date(), tz);

      const result = await sendExpiredDiscordReminderDigest(
        resolved.url,
        db.customers,
        clock.isoDate,
        {
          isTest,
          sendTimeLabel: formatSendTimeLabel(sendHour, sendMinute),
          intervalDays,
          sentKeys: isTest ? undefined : db.discordExpiredWebhook?.sentKeys,
        }
      );

      if (!result.ok) {
        if (db.discordExpiredWebhook) {
          db.discordExpiredWebhook.lastError = result.error;
          saveDatabase(db);
        }
        res.status(502).json({
          error: result.error || 'Expired List Discord-এ পাঠানো যায়নি। Webhook URL যাচাই করুন।',
        });
        return;
      }

      const nowIso = new Date().toISOString();
      if (!isTest && result.sentMessages > 0 && result.sentCustomers.length > 0) {
        if (!db.discordExpiredWebhook) {
          db.discordExpiredWebhook = {
            webhookUrl: '',
            enabled: true,
            sendHour,
            sendMinute,
            intervalDays,
            timezone: tz,
          };
        }
        db.discordExpiredWebhook.sentKeys = recordCustomersSentToDiscord(
          db.discordExpiredWebhook.sentKeys,
          result.sentCustomers,
          nowIso
        );
        db.discordExpiredWebhook.lastSentAt = nowIso;
        db.discordExpiredWebhook.lastSentDate = clock.isoDate;
        db.discordExpiredWebhook.lastError = undefined;
        saveDatabase(db);
      } else if (db.discordExpiredWebhook && result.sentMessages > 0) {
        db.discordExpiredWebhook.lastSentAt = nowIso;
        db.discordExpiredWebhook.lastError = undefined;
        saveDatabase(db);
      }

      const nextSendDate = getNextIntervalSendDate(
        db.discordExpiredWebhook?.lastSentDate,
        intervalDays,
        clock.isoDate
      );

      res.json({
        ok: true,
        sentMessages: result.sentMessages,
        customerCount: result.customerCount,
        skippedAlreadySent: result.alreadySentCount,
        sentAt: nowIso,
        lastSentDate: db.discordExpiredWebhook?.lastSentDate || null,
        nextSendDate,
        message:
          result.customerCount > 0
            ? `Expired List চ্যানেলে ${result.customerCount} জন নতুন মেয়াদোত্তীর্ণ গ্রাহকের তালিকা (${result.sentMessages}টি মেসেজ) পাঠানো হয়েছে!${
                result.alreadySentCount > 0
                  ? ` (ইতিমধ্যে পাঠানো ${result.alreadySentCount} জন বাদ দেওয়া হয়েছে)`
                  : ''
              }`
            : !isTest && result.alreadySentCount > 0
              ? `সব মেয়াদোত্তীর্ণ গ্রাহক (${result.alreadySentCount} জন) ইতিমধ্যেই Discord-এ পাঠানো হয়ে গেছে — একই ডাটা ২য় বার পাঠানো হয়নি।`
              : 'বর্তমানে কোনো মেয়াদোত্তীর্ণ গ্রাহক নেই — টেস্ট কনফার্মেশন Discord-এ পাঠানো হয়েছে!',
      });
    }
  );

  // Customers CRUD
  app.post(
    '/api/customers',
    requireAuth,
    requirePermission('customers'),
    async (req: AuthedRequest, res) => {
      const custId = String(req.body?.custId ?? '').trim().slice(0, 40);
      const name = String(req.body?.name ?? '').trim().slice(0, 100);
      const mobile = normalizeMobile(String(req.body?.mobile ?? ''));
      const packageName = String(req.body?.packageName ?? '30 Mbps').trim().slice(0, 60);
      const netBill = Math.max(0, Math.round(Number(req.body?.netBill ?? 0)));
      const balance = Math.round(Number(req.body?.balance ?? 0));
      const rawExpDate = String(req.body?.expDate ?? getLocalISODate()).trim();
      const expDate = parseFlexibleDate(rawExpDate) || rawExpDate;
      const rawPonId = String(req.body?.ponId ?? '').trim().slice(0, 60);
      const validPonId =
        rawPonId && (db.pons || []).some((p) => p.id === rawPonId) ? rawPonId : undefined;
      const area = String(req.body?.area ?? '').trim().slice(0, 80);
      const tjNumber = String(req.body?.tjNumber ?? '').trim().slice(0, 40);
      const rawTjDist = req.body?.tjDistanceMeters;
      const parsedTjDist =
        rawTjDist !== undefined && rawTjDist !== null && rawTjDist !== ''
          ? Number(rawTjDist)
          : Number.NaN;
      const tjDistanceMeters =
        Number.isFinite(parsedTjDist) && parsedTjDist >= 0 ? Math.round(parsedTjDist) : undefined;
      const pppoeUsername = String(req.body?.pppoeUsername ?? '').trim().slice(0, 80);
      const rawOnuMac = String(req.body?.onuMac ?? '').trim().slice(0, 40);
      const onuMac = rawOnuMac ? normalizeMacAddress(rawOnuMac) : '';
      const routerWebIp = sanitizeRouterWebIp(req.body?.routerWebIp);
      const routerWebPort = sanitizeRouterWebPort(req.body?.routerWebPort);
      const routerWebProtocol = sanitizeRouterWebProtocol(req.body?.routerWebProtocol);
      const routerWebPassword = sanitizeRouterWebPassword(req.body?.routerWebPassword);
      const rawManualPower = req.body?.manualPowerDbm;
      const parsedManualPower =
        rawManualPower !== undefined && rawManualPower !== null && rawManualPower !== ''
          ? Number(rawManualPower)
          : Number.NaN;
      const manualPowerDbm =
        Number.isFinite(parsedManualPower) && parsedManualPower >= -60 && parsedManualPower <= 15
          ? Number(parsedManualPower.toFixed(2))
          : undefined;
      const fiberCoreColor = String(req.body?.fiberCoreColor ?? '').trim().slice(0, 32);
      const rawSplitterPort = req.body?.splitterPort;
      const parsedSplitterPort =
        rawSplitterPort !== undefined && rawSplitterPort !== null && rawSplitterPort !== ''
          ? Number(rawSplitterPort)
          : Number.NaN;
      const splitterPort =
        Number.isInteger(parsedSplitterPort) && parsedSplitterPort >= 1 && parsedSplitterPort <= 32
          ? parsedSplitterPort
          : undefined;
      const linkDownSmsEnabled = Boolean(req.body?.linkDownSmsEnabled);
      const linkDownMuted = Boolean(req.body?.linkDownMuted);

      if (!custId || !name || mobile.length < 10) {
        res.status(400).json({ error: 'Cust ID, Name, and valid Mobile number are required.' });
        return;
      }
      if (db.customers.some((c) => c.custId.toLowerCase() === custId.toLowerCase())) {
        res.status(409).json({ error: `Customer ID ${custId} already exists.` });
        return;
      }

      const today = getLocalISODate();
      const status =
        req.body?.status === 'Disabled' ? 'Disabled' : expDate < today ? 'Expired' : 'Active';
      const rawLastPay = String(req.body?.lastPaymentDate ?? '').trim();
      const lastPaymentDate = /^\d{4}-\d{2}-\d{2}$/.test(rawLastPay) ? rawLastPay : undefined;
      const newConnectionUntil =
        req.body?.isNewConnection === false
          ? undefined
          : addDaysToISO(today, DEFAULT_NEW_CONNECTION_DAYS);

      const customer: Customer = {
        id: `cust-${crypto.randomUUID().slice(0, 8)}`,
        custId,
        name,
        mobile,
        packageName,
        netBill,
        balance,
        expDate,
        status,
        ...(validPonId ? { ponId: validPonId } : {}),
        area,
        ...(tjNumber ? { tjNumber } : {}),
        ...(tjDistanceMeters !== undefined ? { tjDistanceMeters } : {}),
        ...(manualPowerDbm !== undefined ? { manualPowerDbm } : {}),
        ...(fiberCoreColor ? { fiberCoreColor } : {}),
        ...(splitterPort !== undefined ? { splitterPort } : {}),
        ...(linkDownSmsEnabled ? { linkDownSmsEnabled: true } : {}),
        ...(linkDownMuted ? { linkDownMuted: true } : {}),
        ...(pppoeUsername ? { pppoeUsername } : {}),
        ...(onuMac ? { onuMac } : {}),
        ...(routerWebIp ? { routerWebIp } : {}),
        ...(routerWebPort !== undefined ? { routerWebPort } : {}),
        ...(routerWebProtocol ? { routerWebProtocol } : {}),
        ...(routerWebPassword ? { routerWebPassword } : {}),
        ...(lastPaymentDate ? { lastPaymentDate } : {}),
        ...(newConnectionUntil ? { newConnectionUntil } : {}),
        updatedAt: new Date().toISOString(),
      };

      db.customers.unshift(customer);
      if ((db.mikrotikSessions || []).length > 0) {
        syncCustomerStatusesFromMikrotik([customer], db.mikrotikSessions || [], today);
      }
      await persistDatabase(db);
      res.status(201).json({ customer });
    }
  );

  app.put(
    '/api/customers/:id',
    requireAuth,
    requirePermission('customers'),
    async (req: AuthedRequest, res) => {
      const target = db.customers.find((c) => c.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'Customer not found.' });
        return;
      }

      const custId = String(req.body?.custId ?? target.custId).trim().slice(0, 40);
      const name = String(req.body?.name ?? target.name).trim().slice(0, 100);
      const mobile = normalizeMobile(String(req.body?.mobile ?? target.mobile));
      const packageName = String(req.body?.packageName ?? target.packageName).trim().slice(0, 60);
      const netBill = Math.max(0, Math.round(Number(req.body?.netBill ?? target.netBill)));
      const balance = Math.round(Number(req.body?.balance ?? target.balance));
      const rawExpDate = String(req.body?.expDate ?? target.expDate).trim();
      const expDate = parseFlexibleDate(rawExpDate) || rawExpDate;
      const hasPonField = req.body?.ponId !== undefined;
      const rawPonId = hasPonField ? String(req.body.ponId ?? '').trim().slice(0, 60) : target.ponId || '';
      const validPonId =
        rawPonId && (db.pons || []).some((p) => p.id === rawPonId) ? rawPonId : undefined;
      const area = String(req.body?.area ?? target.area ?? '').trim().slice(0, 80);
      const hasTjField = req.body?.tjNumber !== undefined;
      const tjNumber = hasTjField ? String(req.body.tjNumber ?? '').trim().slice(0, 40) : target.tjNumber || '';
      const hasTjDistField = req.body?.tjDistanceMeters !== undefined;
      const parsedTjDist =
        hasTjDistField && req.body.tjDistanceMeters !== null && req.body.tjDistanceMeters !== ''
          ? Number(req.body.tjDistanceMeters)
          : Number.NaN;
      const tjDistanceMeters = hasTjDistField
        ? Number.isFinite(parsedTjDist) && parsedTjDist >= 0
          ? Math.round(parsedTjDist)
          : undefined
        : target.tjDistanceMeters;
      const hasPppoeField = req.body?.pppoeUsername !== undefined;
      const pppoeUsername = hasPppoeField
        ? String(req.body.pppoeUsername ?? '').trim().slice(0, 80)
        : target.pppoeUsername || '';
      const hasOnuMacField = req.body?.onuMac !== undefined;
      const rawOnuMac = hasOnuMacField
        ? String(req.body.onuMac ?? '').trim().slice(0, 40)
        : target.onuMac || '';
      const onuMac = rawOnuMac ? normalizeMacAddress(rawOnuMac) : '';
      const hasRouterWebIpField = req.body?.routerWebIp !== undefined;
      const routerWebIp = hasRouterWebIpField
        ? sanitizeRouterWebIp(req.body.routerWebIp)
        : target.routerWebIp;
      const hasRouterWebPortField = req.body?.routerWebPort !== undefined;
      const routerWebPort = hasRouterWebPortField
        ? sanitizeRouterWebPort(req.body.routerWebPort)
        : target.routerWebPort;
      const hasRouterWebProtocolField = req.body?.routerWebProtocol !== undefined;
      const routerWebProtocol = hasRouterWebProtocolField
        ? sanitizeRouterWebProtocol(req.body.routerWebProtocol)
        : target.routerWebProtocol;
      const hasRouterWebPasswordField = req.body?.routerWebPassword !== undefined;
      const routerWebPassword = hasRouterWebPasswordField
        ? sanitizeRouterWebPassword(req.body.routerWebPassword)
        : target.routerWebPassword;
      const hasManualPowerField = req.body?.manualPowerDbm !== undefined;
      const parsedManualPower =
        hasManualPowerField &&
        req.body.manualPowerDbm !== null &&
        req.body.manualPowerDbm !== ''
          ? Number(req.body.manualPowerDbm)
          : Number.NaN;
      const manualPowerDbm = hasManualPowerField
        ? Number.isFinite(parsedManualPower) && parsedManualPower >= -60 && parsedManualPower <= 15
          ? Number(parsedManualPower.toFixed(2))
          : undefined
        : target.manualPowerDbm;
      const hasFiberCoreField = req.body?.fiberCoreColor !== undefined;
      const fiberCoreColor = hasFiberCoreField
        ? String(req.body.fiberCoreColor ?? '').trim().slice(0, 32)
        : target.fiberCoreColor || '';
      const hasSplitterPortField = req.body?.splitterPort !== undefined;
      const parsedSplitterPort =
        hasSplitterPortField && req.body.splitterPort !== null && req.body.splitterPort !== ''
          ? Number(req.body.splitterPort)
          : Number.NaN;
      const splitterPort = hasSplitterPortField
        ? Number.isInteger(parsedSplitterPort) && parsedSplitterPort >= 1 && parsedSplitterPort <= 32
          ? parsedSplitterPort
          : undefined
        : target.splitterPort;
      const hasLinkDownSmsField = typeof req.body?.linkDownSmsEnabled === 'boolean';
      const hasLinkDownMutedField = typeof req.body?.linkDownMuted === 'boolean';

      if (!custId || !name || mobile.length < 10) {
        res.status(400).json({ error: 'Cust ID, Name, and valid Mobile number are required.' });
        return;
      }
      if (
        db.customers.some(
          (c) => c.id !== target.id && c.custId.toLowerCase() === custId.toLowerCase()
        )
      ) {
        res.status(409).json({ error: `Customer ID ${custId} is already in use.` });
        return;
      }

      const today = getLocalISODate();
      const prevBalance = target.balance;
      const prevExpDate = target.expDate;
      const prevPonId = target.ponId;
      const prevTjNumber = target.tjNumber;
      const nextStatus =
        req.body?.status === 'Disabled' ? 'Disabled' : expDate < today ? 'Expired' : 'Active';

      target.custId = custId;
      target.name = name;
      target.mobile = mobile;
      target.packageName = packageName;
      target.netBill = netBill;
      target.balance = balance;
      target.expDate = expDate;
      if (validPonId) {
        target.ponId = validPonId;
      } else if (hasPonField) {
        delete target.ponId;
      }
      target.area = area;
      if (tjNumber) {
        target.tjNumber = tjNumber;
      } else if (hasTjField) {
        delete target.tjNumber;
      }
      if (
        (prevPonId !== target.ponId || prevTjNumber !== target.tjNumber) &&
        db.networkDiagram?.positions?.[`cust::${target.id}`]
      ) {
        delete db.networkDiagram.positions[`cust::${target.id}`];
      }
      if (tjDistanceMeters !== undefined) {
        target.tjDistanceMeters = tjDistanceMeters;
      } else if (hasTjDistField) {
        delete target.tjDistanceMeters;
      }
      if (pppoeUsername) {
        target.pppoeUsername = pppoeUsername;
      } else if (hasPppoeField) {
        delete target.pppoeUsername;
      }
      if (onuMac) {
        target.onuMac = onuMac;
      } else if (hasOnuMacField) {
        delete target.onuMac;
      }
      if (routerWebIp) {
        target.routerWebIp = routerWebIp;
      } else if (hasRouterWebIpField) {
        delete target.routerWebIp;
      }
      if (routerWebPort !== undefined) {
        target.routerWebPort = routerWebPort;
      } else if (hasRouterWebPortField) {
        delete target.routerWebPort;
      }
      if (routerWebProtocol) {
        target.routerWebProtocol = routerWebProtocol;
      } else if (hasRouterWebProtocolField) {
        delete target.routerWebProtocol;
      }
      if (routerWebPassword) {
        target.routerWebPassword = routerWebPassword;
      } else if (hasRouterWebPasswordField) {
        delete target.routerWebPassword;
      }
      if (manualPowerDbm !== undefined) {
        target.manualPowerDbm = manualPowerDbm;
      } else if (hasManualPowerField) {
        delete target.manualPowerDbm;
      }
      if (fiberCoreColor) {
        target.fiberCoreColor = fiberCoreColor;
      } else if (hasFiberCoreField) {
        delete target.fiberCoreColor;
      }
      if (splitterPort !== undefined) {
        target.splitterPort = splitterPort;
      } else if (hasSplitterPortField) {
        delete target.splitterPort;
      }
      if (hasLinkDownSmsField) {
        if (req.body.linkDownSmsEnabled) target.linkDownSmsEnabled = true;
        else delete target.linkDownSmsEnabled;
      }
      if (hasLinkDownMutedField) {
        if (req.body.linkDownMuted) target.linkDownMuted = true;
        else delete target.linkDownMuted;
      }
      target.status = nextStatus;

      const rawLastPay = req.body?.lastPaymentDate;
      if (rawLastPay !== undefined) {
        const cleanedPay = String(rawLastPay ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(cleanedPay)) {
          target.lastPaymentDate = cleanedPay;
        } else if (cleanedPay === '') {
          delete target.lastPaymentDate;
        }
      } else if (
        nextStatus !== 'Disabled' &&
        ((prevBalance < 0 && balance >= 0) || (balance >= 0 && expDate > prevExpDate))
      ) {
        target.lastPaymentDate = inferPaymentDateFromUpload({
          expDate,
          referenceDate: today,
          expExtended: expDate > prevExpDate,
        });
      }

      if (req.body?.isNewConnection === false) {
        delete target.newConnectionUntil;
      } else if (req.body?.isNewConnection === true) {
        if (!target.newConnectionUntil || target.newConnectionUntil < today) {
          target.newConnectionUntil = addDaysToISO(today, DEFAULT_NEW_CONNECTION_DAYS);
        }
      }

      target.updatedAt = new Date().toISOString();
      if ((db.mikrotikSessions || []).length > 0) {
        syncCustomerStatusesFromMikrotik([target], db.mikrotikSessions || [], today);
      }

      await persistDatabase(db);
      broadcastNetworkLiveUpdate('customer-update');
      res.json({ customer: target });
    }
  );

  app.patch(
    '/api/customers/:id/link-down-alert',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const emp = req.employee!;
      if (
        !emp.permissions.customers &&
        !emp.permissions.mikrotik &&
        !emp.permissions.networkDiagram &&
        emp.role !== 'Admin'
      ) {
        res.status(403).json({ error: 'Permission denied to update customer link-down alert.' });
        return;
      }
      const target = db.customers.find((c) => c.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'Customer not found.' });
        return;
      }
      const hasEnabled = typeof req.body?.enabled === 'boolean';
      const hasMuted = typeof req.body?.muted === 'boolean';
      if (hasEnabled) {
        if (req.body.enabled) target.linkDownSmsEnabled = true;
        else delete target.linkDownSmsEnabled;
      }
      if (hasMuted) {
        if (req.body.muted) target.linkDownMuted = true;
        else delete target.linkDownMuted;
      }
      if (!hasEnabled && !hasMuted) {
        const enabled = Boolean(req.body?.enabled);
        if (enabled) target.linkDownSmsEnabled = true;
        else delete target.linkDownSmsEnabled;
      }
      target.updatedAt = new Date().toISOString();
      await persistDatabase(db);
      res.json({ ok: true, customer: target });
    }
  );

  app.patch(
    '/api/customers/:id/network-notifications',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const emp = req.employee!;
      if (
        !emp.permissions.customers &&
        !emp.permissions.mikrotik &&
        !emp.permissions.networkDiagram &&
        emp.role !== 'Admin'
      ) {
        res.status(403).json({ error: 'Permission denied to update customer notifications.' });
        return;
      }
      const target = db.customers.find((c) => c.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'Customer not found.' });
        return;
      }
      const enabled = req.body?.enabled !== false;
      if (enabled) delete target.networkNotificationsEnabled;
      else target.networkNotificationsEnabled = false;
      target.updatedAt = new Date().toISOString();
      await persistDatabase(db);
      res.json({ ok: true, customer: target });
    }
  );

  app.delete(
    '/api/customers/:id',
    requireAuth,
    requirePermission('customers'),
    async (req: AuthedRequest, res) => {
      const idx = db.customers.findIndex((c) => c.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ error: 'Customer not found.' });
        return;
      }
      const [removed] = db.customers.splice(idx, 1);
      if (removed && db.networkDiagram?.positions?.[`cust::${removed.id}`]) {
        delete db.networkDiagram.positions[`cust::${removed.id}`];
      }
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('customer-delete');
      res.json({ ok: true, networkDiagram: db.networkDiagram });
    }
  );

  // PON & Area Group Management
  app.post(
    '/api/pons',
    requireAuth,
    requirePermission('pon'),
    async (req: AuthedRequest, res) => {
      const name = String(req.body?.name ?? '').trim().slice(0, 60);
      const description = String(req.body?.description ?? '').trim().slice(0, 120);
      const splitterRatio = String(req.body?.splitterRatio ?? '').trim().slice(0, 16);
      const rawPower = req.body?.measuredPowerDbm;
      const parsedPower =
        rawPower !== undefined && rawPower !== null && rawPower !== ''
          ? Number(rawPower)
          : Number.NaN;
      const measuredPowerDbm =
        Number.isFinite(parsedPower) && parsedPower >= -60 && parsedPower <= 15
          ? Number(parsedPower.toFixed(2))
          : undefined;
      const coreColor = String(req.body?.coreColor ?? '').trim().slice(0, 32);
      if (!name) {
        res.status(400).json({ error: 'PON name is required (e.g. PON-5).' });
        return;
      }
      const pons = db.pons || (db.pons = []);
      if (pons.some((p) => p.name.trim().toLowerCase() === name.toLowerCase())) {
        res.status(409).json({ error: `PON "${name}" already exists.` });
        return;
      }
      const pon: PonGroup = {
        id: `pon-${crypto.randomUUID().slice(0, 8)}`,
        name,
        ...(description ? { description } : {}),
        ...(splitterRatio ? { splitterRatio } : {}),
        ...(measuredPowerDbm !== undefined ? { measuredPowerDbm } : {}),
        ...(coreColor ? { coreColor } : {}),
        createdAt: new Date().toISOString(),
      };
      pons.push(pon);
      await persistDatabase(db);
      res.status(201).json({ pon });
    }
  );

  app.put(
    '/api/pons/:id',
    requireAuth,
    requirePermission('pon'),
    async (req: AuthedRequest, res) => {
      const pons = db.pons || (db.pons = []);
      const target = pons.find((p) => p.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'PON not found.' });
        return;
      }
      const name = String(req.body?.name ?? target.name).trim().slice(0, 60);
      const description =
        req.body?.description !== undefined
          ? String(req.body.description ?? '').trim().slice(0, 120)
          : target.description || '';
      const hasSplitterRatio = req.body?.splitterRatio !== undefined;
      const splitterRatio = hasSplitterRatio
        ? String(req.body.splitterRatio ?? '').trim().slice(0, 16)
        : target.splitterRatio || '';
      const hasPower = req.body?.measuredPowerDbm !== undefined;
      const parsedPower =
        hasPower && req.body.measuredPowerDbm !== null && req.body.measuredPowerDbm !== ''
          ? Number(req.body.measuredPowerDbm)
          : Number.NaN;
      const measuredPowerDbm = hasPower
        ? Number.isFinite(parsedPower) && parsedPower >= -60 && parsedPower <= 15
          ? Number(parsedPower.toFixed(2))
          : undefined
        : target.measuredPowerDbm;
      const hasCoreColor = req.body?.coreColor !== undefined;
      const coreColor = hasCoreColor
        ? String(req.body.coreColor ?? '').trim().slice(0, 32)
        : target.coreColor || '';
      if (!name) {
        res.status(400).json({ error: 'PON name cannot be empty.' });
        return;
      }
      if (
        pons.some((p) => p.id !== target.id && p.name.trim().toLowerCase() === name.toLowerCase())
      ) {
        res.status(409).json({ error: `PON "${name}" already exists.` });
        return;
      }
      target.name = name;
      if (description) {
        target.description = description;
      } else {
        delete target.description;
      }
      if (splitterRatio) {
        target.splitterRatio = splitterRatio;
      } else if (hasSplitterRatio) {
        delete target.splitterRatio;
      }
      if (measuredPowerDbm !== undefined) {
        target.measuredPowerDbm = measuredPowerDbm;
      } else if (hasPower) {
        delete target.measuredPowerDbm;
      }
      if (coreColor) {
        target.coreColor = coreColor;
      } else if (hasCoreColor) {
        delete target.coreColor;
      }
      await persistDatabase(db);
      res.json({ pon: target });
    }
  );

  app.delete(
    '/api/pons/:id',
    requireAuth,
    requirePermission('pon'),
    async (req: AuthedRequest, res) => {
      const pons = db.pons || (db.pons = []);
      const idx = pons.findIndex((p) => p.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ error: 'PON not found.' });
        return;
      }
      const removedPon = pons[idx];
      pons.splice(idx, 1);

      // Remove areas & TJs under this PON and clear ponId on customers assigned to it
      db.areas = (db.areas || []).filter((a) => a.ponId !== removedPon.id);
      db.tjBoxes = (db.tjBoxes || []).filter((t) => t.ponId !== removedPon.id);
      for (const c of db.customers) {
        if (c.ponId === removedPon.id) {
          delete c.ponId;
        }
      }
      await persistDatabase(db);
      res.json({
        ok: true,
        areas: db.areas,
        tjBoxes: db.tjBoxes,
        customers: db.customers,
      });
    }
  );

  app.post(
    '/api/areas',
    requireAuth,
    requirePermission('pon'),
    async (req: AuthedRequest, res) => {
      const ponId = String(req.body?.ponId ?? '').trim();
      const name = String(req.body?.name ?? '').trim().slice(0, 80);
      const pons = db.pons || [];
      if (!ponId || !pons.some((p) => p.id === ponId)) {
        res.status(400).json({ error: 'Please select a valid PON first.' });
        return;
      }
      if (!name) {
        res.status(400).json({ error: 'Area name is required.' });
        return;
      }
      const areas = db.areas || (db.areas = []);
      if (
        areas.some(
          (a) => a.ponId === ponId && a.name.trim().toLowerCase() === name.toLowerCase()
        )
      ) {
        res.status(409).json({ error: `Area "${name}" already exists in this PON.` });
        return;
      }
      const area: PonArea = {
        id: `area-${crypto.randomUUID().slice(0, 8)}`,
        ponId,
        name,
        createdAt: new Date().toISOString(),
      };
      areas.push(area);
      await persistDatabase(db);
      res.status(201).json({ area });
    }
  );

  app.put(
    '/api/areas/:id',
    requireAuth,
    requirePermission('pon'),
    async (req: AuthedRequest, res) => {
      const areas = db.areas || (db.areas = []);
      const target = areas.find((a) => a.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'Area not found.' });
        return;
      }
      const ponId = String(req.body?.ponId ?? target.ponId).trim();
      const name = String(req.body?.name ?? target.name).trim().slice(0, 80);
      if (!ponId || !(db.pons || []).some((p) => p.id === ponId)) {
        res.status(400).json({ error: 'Please select a valid PON.' });
        return;
      }
      if (!name) {
        res.status(400).json({ error: 'Area name cannot be empty.' });
        return;
      }
      if (
        areas.some(
          (a) =>
            a.id !== target.id &&
            a.ponId === ponId &&
            a.name.trim().toLowerCase() === name.toLowerCase()
        )
      ) {
        res.status(409).json({ error: `Area "${name}" already exists in this PON.` });
        return;
      }

      const oldPonId = target.ponId;
      const oldNameLower = target.name.trim().toLowerCase();
      target.ponId = ponId;
      target.name = name;

      let customersUpdated = false;
      for (const c of db.customers) {
        const cAreaLower = String(c.area || '').trim().toLowerCase();
        if (cAreaLower === oldNameLower && (!c.ponId || c.ponId === oldPonId)) {
          c.ponId = ponId;
          c.area = name;
          customersUpdated = true;
        }
      }

      await persistDatabase(db);
      res.json({ area: target, ...(customersUpdated ? { customers: db.customers } : {}) });
    }
  );

  app.delete(
    '/api/areas/:id',
    requireAuth,
    requirePermission('pon'),
    async (req: AuthedRequest, res) => {
      const areas = db.areas || (db.areas = []);
      const idx = areas.findIndex((a) => a.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ error: 'Area not found.' });
        return;
      }
      const removed = areas[idx];
      areas.splice(idx, 1);

      const removedNameLower = removed.name.trim().toLowerCase();
      for (const c of db.customers) {
        if (
          c.ponId === removed.ponId &&
          String(c.area || '').trim().toLowerCase() === removedNameLower
        ) {
          c.area = '';
        }
      }

      await persistDatabase(db);
      res.json({ ok: true, customers: db.customers });
    }
  );

  // TJ Boxes nested inside PONs
  app.post(
    '/api/tjs',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const emp = req.employee!;
      if (!emp.permissions.pon && !emp.permissions.networkDiagram && emp.role !== 'Admin') {
        res.status(403).json({ error: 'Permission denied to manage TJ / Splitters.' });
        return;
      }
      const ponId = String(req.body?.ponId ?? '').trim();
      const rawName = String(req.body?.name ?? '').trim().slice(0, 40);
      const formattedName = formatTjLabel(rawName);
      const area = String(req.body?.area ?? '').trim().slice(0, 80);
      const rawParentTjId = String(req.body?.parentTjId ?? '').trim();
      const splitterRatio = String(req.body?.splitterRatio ?? '').trim().slice(0, 16);
      const rawMeasPower = req.body?.measuredPowerDbm;
      const parsedMeasPower =
        rawMeasPower !== undefined && rawMeasPower !== null && rawMeasPower !== ''
          ? Number(rawMeasPower)
          : Number.NaN;
      const measuredPowerDbm =
        Number.isFinite(parsedMeasPower) && parsedMeasPower >= -60 && parsedMeasPower <= 15
          ? Number(parsedMeasPower.toFixed(2))
          : undefined;
      const coreColor = String(req.body?.coreColor ?? '').trim().slice(0, 32);
      const rawParentPort = Number(req.body?.parentSplitterPort);
      const parentSplitterPort =
        Number.isInteger(rawParentPort) && rawParentPort >= 1 && rawParentPort <= 32
          ? rawParentPort
          : undefined;

      if (!ponId || !(db.pons || []).some((p) => p.id === ponId)) {
        res.status(400).json({ error: 'Please select a valid PON first.' });
        return;
      }
      if (!formattedName) {
        res.status(400).json({ error: 'TJ Box name/number is required (e.g. TJ-01).' });
        return;
      }
      const tjBoxes = db.tjBoxes || (db.tjBoxes = []);
      if (
        tjBoxes.some(
          (t) => t.ponId === ponId && t.name.trim().toLowerCase() === formattedName.toLowerCase()
        )
      ) {
        res.status(409).json({ error: `${formattedName} already exists inside this PON.` });
        return;
      }
      const validParentTj = rawParentTjId
        ? tjBoxes.find((t) => t.id === rawParentTjId && t.ponId === ponId)
        : undefined;
      if (rawParentTjId && !validParentTj) {
        res.status(400).json({ error: 'Selected parent TJ/Splitter must belong to the same PON.' });
        return;
      }

      const tjBox: PonTjBox = {
        id: `tj-${crypto.randomUUID().slice(0, 8)}`,
        ponId,
        name: formattedName,
        ...(area ? { area } : {}),
        ...(validParentTj ? { parentTjId: validParentTj.id } : {}),
        ...(parentSplitterPort !== undefined ? { parentSplitterPort } : {}),
        ...(splitterRatio ? { splitterRatio } : {}),
        ...(measuredPowerDbm !== undefined ? { measuredPowerDbm } : {}),
        ...(coreColor ? { coreColor } : {}),
        createdAt: new Date().toISOString(),
      };
      tjBoxes.push(tjBox);
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('tj-update');
      res.status(201).json({ tjBox });
    }
  );

  app.put(
    '/api/tjs/:id',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const emp = req.employee!;
      if (!emp.permissions.pon && !emp.permissions.networkDiagram && emp.role !== 'Admin') {
        res.status(403).json({ error: 'Permission denied to manage TJ / Splitters.' });
        return;
      }
      const tjBoxes = db.tjBoxes || (db.tjBoxes = []);
      const target = tjBoxes.find((t) => t.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'TJ Box not found.' });
        return;
      }

      const ponId = String(req.body?.ponId ?? target.ponId).trim();
      const rawName = String(req.body?.name ?? target.name).trim().slice(0, 40);
      const formattedName = formatTjLabel(rawName);
      const area =
        req.body?.area !== undefined
          ? String(req.body.area ?? '').trim().slice(0, 80)
          : target.area || '';
      const hasParentTjId = req.body?.parentTjId !== undefined;
      const requestedParentTjId = hasParentTjId
        ? String(req.body.parentTjId ?? '').trim()
        : target.parentTjId || '';
      const hasSplitterRatio = req.body?.splitterRatio !== undefined;
      const splitterRatio = hasSplitterRatio
        ? String(req.body.splitterRatio ?? '').trim().slice(0, 16)
        : target.splitterRatio || '';
      const hasMeasPower = req.body?.measuredPowerDbm !== undefined;
      const parsedMeasPower =
        hasMeasPower && req.body.measuredPowerDbm !== null && req.body.measuredPowerDbm !== ''
          ? Number(req.body.measuredPowerDbm)
          : Number.NaN;
      const measuredPowerDbm = hasMeasPower
        ? Number.isFinite(parsedMeasPower) && parsedMeasPower >= -60 && parsedMeasPower <= 15
          ? Number(parsedMeasPower.toFixed(2))
          : undefined
        : target.measuredPowerDbm;
      const hasCoreColor = req.body?.coreColor !== undefined;
      const coreColor = hasCoreColor
        ? String(req.body.coreColor ?? '').trim().slice(0, 32)
        : target.coreColor || '';
      const hasParentPort = req.body?.parentSplitterPort !== undefined;
      const parsedParentPort =
        hasParentPort &&
        req.body.parentSplitterPort !== null &&
        req.body.parentSplitterPort !== ''
          ? Number(req.body.parentSplitterPort)
          : Number.NaN;
      const parentSplitterPort = hasParentPort
        ? Number.isInteger(parsedParentPort) && parsedParentPort >= 1 && parsedParentPort <= 32
          ? parsedParentPort
          : undefined
        : target.parentSplitterPort;

      if (!ponId || !(db.pons || []).some((p) => p.id === ponId)) {
        res.status(400).json({ error: 'Please select a valid PON.' });
        return;
      }
      if (!formattedName) {
        res.status(400).json({ error: 'TJ Box name cannot be empty.' });
        return;
      }
      if (
        tjBoxes.some(
          (t) =>
            t.id !== target.id &&
            t.ponId === ponId &&
            t.name.trim().toLowerCase() === formattedName.toLowerCase()
        )
      ) {
        res.status(409).json({ error: `${formattedName} already exists inside this PON.` });
        return;
      }
      if (requestedParentTjId) {
        if (requestedParentTjId === target.id) {
          res.status(400).json({ error: 'A TJ/Splitter cannot be its own parent.' });
          return;
        }
        const parentTj = tjBoxes.find(
          (t) => t.id === requestedParentTjId && t.ponId === ponId
        );
        if (!parentTj) {
          res.status(400).json({ error: 'Parent TJ/Splitter must exist in the same PON.' });
          return;
        }
        // Prevent cycles up the parentTjId chain
        const seenAncestors = new Set<string>([target.id]);
        let cursor: PonTjBox | undefined = parentTj;
        while (cursor) {
          if (seenAncestors.has(cursor.id)) {
            res.status(400).json({ error: 'Circular parent TJ/Splitter reference is not allowed.' });
            return;
          }
          seenAncestors.add(cursor.id);
          cursor = cursor.parentTjId ? tjBoxes.find((t) => t.id === cursor?.parentTjId) : undefined;
        }
      }

      const oldPonId = target.ponId;
      const oldTjLower = target.name.trim().toLowerCase();
      target.ponId = ponId;
      target.name = formattedName;
      if (area) target.area = area;
      else delete target.area;
      if (requestedParentTjId) target.parentTjId = requestedParentTjId;
      else delete target.parentTjId;
      if (parentSplitterPort !== undefined) target.parentSplitterPort = parentSplitterPort;
      else if (hasParentPort) delete target.parentSplitterPort;
      if (splitterRatio) target.splitterRatio = splitterRatio;
      else delete target.splitterRatio;
      if (measuredPowerDbm !== undefined) target.measuredPowerDbm = measuredPowerDbm;
      else delete target.measuredPowerDbm;
      if (coreColor) target.coreColor = coreColor;
      else if (hasCoreColor) delete target.coreColor;

      // Sync linked customers who belonged to old (ponId, tjNumber)
      let customersUpdated = false;
      for (const c of db.customers) {
        const custTj = formatTjLabel(c.tjNumber)?.toLowerCase() || '';
        if (custTj === oldTjLower && (!c.ponId || c.ponId === oldPonId)) {
          c.ponId = ponId;
          c.tjNumber = formattedName;
          if (area) c.area = area;
          customersUpdated = true;
        }
      }

      await persistDatabase(db);
      broadcastNetworkLiveUpdate('tj-update');
      res.json({ tjBox: target, ...(customersUpdated ? { customers: db.customers } : {}) });
    }
  );

  app.delete(
    '/api/tjs/:id',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const emp = req.employee!;
      if (!emp.permissions.pon && !emp.permissions.networkDiagram && emp.role !== 'Admin') {
        res.status(403).json({ error: 'Permission denied to delete TJ / Splitters.' });
        return;
      }
      const tjBoxes = db.tjBoxes || (db.tjBoxes = []);
      const idx = tjBoxes.findIndex((t) => t.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ error: 'TJ Box not found.' });
        return;
      }
      const removed = tjBoxes[idx];
      tjBoxes.splice(idx, 1);
      for (const child of tjBoxes) {
        if (child.parentTjId === removed.id) {
          if (removed.parentTjId) {
            child.parentTjId = removed.parentTjId;
            if (removed.parentSplitterPort !== undefined) {
              child.parentSplitterPort = removed.parentSplitterPort;
            } else {
              delete child.parentSplitterPort;
            }
          } else {
            delete child.parentTjId;
            delete child.parentSplitterPort;
          }
        }
      }

      const removedLower = removed.name.trim().toLowerCase();
      for (const c of db.customers) {
        const custTj = formatTjLabel(c.tjNumber)?.toLowerCase() || '';
        if (c.ponId === removed.ponId && custTj === removedLower) {
          delete c.tjNumber;
          delete c.splitterPort;
        }
      }

      await persistDatabase(db);
      broadcastNetworkLiveUpdate('tj-delete');
      res.json({ ok: true, tjBoxes: db.tjBoxes, customers: db.customers });
    }
  );

  app.post(
    '/api/pon/assign-customers',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const emp = req.employee!;
      if (!emp.permissions.pon && !emp.permissions.networkDiagram && emp.role !== 'Admin') {
        res.status(403).json({ error: 'Permission denied to assign customers to PON.' });
        return;
      }
      const customerIds = Array.isArray(req.body?.customerIds)
        ? req.body.customerIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
        : [];
      const rawPonId = String(req.body?.ponId ?? '').trim();
      const hasArea = req.body?.area !== undefined;
      const areaName = hasArea ? String(req.body.area ?? '').trim().slice(0, 80) : undefined;
      const hasTj = req.body?.tjNumber !== undefined;
      const tjNumber = hasTj ? String(req.body.tjNumber ?? '').trim().slice(0, 40) : undefined;
      const hasTjDist = req.body?.tjDistanceMeters !== undefined;
      const parsedTjDist =
        hasTjDist && req.body.tjDistanceMeters !== null && req.body.tjDistanceMeters !== ''
          ? Number(req.body.tjDistanceMeters)
          : Number.NaN;
      const tjDistanceMeters =
        hasTjDist && Number.isFinite(parsedTjDist) && parsedTjDist >= 0
          ? Math.round(parsedTjDist)
          : undefined;
      const hasManualPower = req.body?.manualPowerDbm !== undefined;
      const parsedManualPower =
        hasManualPower &&
        req.body.manualPowerDbm !== null &&
        req.body.manualPowerDbm !== ''
          ? Number(req.body.manualPowerDbm)
          : Number.NaN;
      const manualPowerDbm =
        hasManualPower &&
        Number.isFinite(parsedManualPower) &&
        parsedManualPower >= -60 &&
        parsedManualPower <= 15
          ? Number(parsedManualPower.toFixed(2))
          : undefined;
      const hasFiberCore = req.body?.fiberCoreColor !== undefined;
      const fiberCoreColor = hasFiberCore
        ? String(req.body.fiberCoreColor ?? '').trim().slice(0, 32)
        : undefined;
      const hasSplitterPort = req.body?.splitterPort !== undefined;
      const parsedSplitterPort =
        hasSplitterPort && req.body.splitterPort !== null && req.body.splitterPort !== ''
          ? Number(req.body.splitterPort)
          : Number.NaN;
      const splitterPort =
        hasSplitterPort &&
        Number.isInteger(parsedSplitterPort) &&
        parsedSplitterPort >= 1 &&
        parsedSplitterPort <= 32
          ? parsedSplitterPort
          : undefined;

      if (customerIds.length === 0) {
        res.status(400).json({ error: 'Please select at least one customer to assign.' });
        return;
      }

      const unassign = Boolean(req.body?.unassign);
      let ponId = unassign ? '' : rawPonId;
      if (!unassign && !ponId && tjNumber) {
        const tjNorm = tjNumber.trim().toLowerCase();
        const matchingTjs = (db.tjBoxes || []).filter(
          (t) => t.name.trim().toLowerCase() === tjNorm && (db.pons || []).some((p) => p.id === t.ponId)
        );
        if (matchingTjs.length === 1) {
          ponId = matchingTjs[0].ponId;
        }
      }

      if (ponId && !(db.pons || []).some((p) => p.id === ponId)) {
        res.status(400).json({ error: 'Selected PON not found.' });
        return;
      }

      const idSet = new Set(customerIds);
      const nowIso = new Date().toISOString();
      let updatedCount = 0;

      for (const c of db.customers) {
        if (!idSet.has(c.id)) continue;
        const prevPonId = c.ponId;
        const prevTjNumber = c.tjNumber;

        if (unassign || !ponId) {
          delete c.ponId;
          c.area = '';
          delete c.tjNumber;
          delete c.splitterPort;
          delete c.tjDistanceMeters;
          if (hasManualPower && manualPowerDbm === undefined) {
            delete c.manualPowerDbm;
          }
          if (hasFiberCore && !fiberCoreColor) {
            delete c.fiberCoreColor;
          }
        } else {
          c.ponId = ponId;
          if (hasArea) {
            c.area = areaName || '';
          }
          if (hasTj) {
            if (tjNumber) {
              c.tjNumber = tjNumber;
            } else {
              delete c.tjNumber;
            }
          }
          if (hasTjDist) {
            if (tjDistanceMeters !== undefined) {
              c.tjDistanceMeters = tjDistanceMeters;
            } else {
              delete c.tjDistanceMeters;
            }
          }
          if (hasManualPower) {
            if (manualPowerDbm !== undefined) {
              c.manualPowerDbm = manualPowerDbm;
            } else {
              delete c.manualPowerDbm;
            }
          }
          if (hasFiberCore) {
            if (fiberCoreColor) {
              c.fiberCoreColor = fiberCoreColor;
            } else {
              delete c.fiberCoreColor;
            }
          }
          if (hasSplitterPort) {
            if (splitterPort !== undefined) {
              c.splitterPort = splitterPort;
            } else {
              delete c.splitterPort;
            }
          } else if (prevPonId !== c.ponId || (hasTj && prevTjNumber !== c.tjNumber)) {
            delete c.splitterPort;
          }
        }

        if (
          (prevPonId !== c.ponId || prevTjNumber !== c.tjNumber || unassign) &&
          db.networkDiagram?.positions?.[`cust::${c.id}`]
        ) {
          delete db.networkDiagram.positions[`cust::${c.id}`];
        }

        c.updatedAt = nowIso;
        updatedCount += 1;
      }

      if (updatedCount > 0) {
        await persistDatabase(db);
        broadcastNetworkLiveUpdate('customer-assign');
      }

      res.json({ updatedCount, customers: db.customers, networkDiagram: db.networkDiagram });
    }
  );

  // Manual Fiber Diagram Layout, Main Hub Label & Manual Power Persistence
  app.get(
    '/api/diagram/config',
    requireAuth,
    requirePermission('networkDiagram'),
    (_req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, networkDiagram: db.networkDiagram || { positions: {} } });
    }
  );

  app.put(
    '/api/diagram/config',
    requireAuth,
    requirePermission('networkDiagram'),
    async (req: AuthedRequest, res) => {
      const cur: NetworkDiagramConfig = db.networkDiagram || { positions: {} };
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const next: NetworkDiagramConfig = {
        ...(cur.rootLabel ? { rootLabel: cur.rootLabel } : {}),
        ...(cur.rootPowerDbm !== undefined ? { rootPowerDbm: cur.rootPowerDbm } : {}),
        positions: { ...(cur.positions || {}) },
      };

      if (body.rootLabel !== undefined) {
        const cleanedLabel = String(body.rootLabel ?? '').trim().slice(0, 60);
        if (cleanedLabel) next.rootLabel = cleanedLabel;
        else delete next.rootLabel;
      }
      if (body.rootPowerDbm !== undefined) {
        const p =
          body.rootPowerDbm === null || body.rootPowerDbm === '' ? Number.NaN : Number(body.rootPowerDbm);
        if (Number.isFinite(p) && p >= -60 && p <= 15) {
          next.rootPowerDbm = Number(p.toFixed(2));
        } else {
          delete next.rootPowerDbm;
        }
      }
      if (body.positions !== undefined && body.positions && typeof body.positions === 'object') {
        const sanitizedPos: Record<string, { x: number; y: number }> = {};
        for (const [k, v] of Object.entries(body.positions as Record<string, unknown>)) {
          if (!v || typeof v !== 'object') continue;
          const posObj = v as Record<string, unknown>;
          const x = Number(posObj.x);
          const y = Number(posObj.y);
          if (
            k.trim() &&
            Number.isFinite(x) &&
            Number.isFinite(y) &&
            Math.abs(x) <= 20000 &&
            Math.abs(y) <= 20000
          ) {
            sanitizedPos[k.trim().slice(0, 120)] = {
              x: Math.round(x),
              y: Math.round(y),
            };
          }
        }
        next.positions = sanitizedPos;
      }

      db.networkDiagram = next;
      await persistDatabase(db);
      res.json({ ok: true, networkDiagram: next });
    }
  );

  // Receive Payment & Generate Invoice
  app.post(
    '/api/payments',
    requireAuth,
    requirePermission('accounts'),
    async (req: AuthedRequest, res) => {
      const emp = req.employee!;
      const customerId = String(req.body?.customerId ?? '').trim();
      const custId = String(req.body?.custId ?? '').trim();
      const amount = Math.round(Number(req.body?.amount ?? 0));
      const paymentDate = String(req.body?.paymentDate ?? getLocalISODate()).trim();
      const extendDays = Math.max(
        1,
        Math.min(730, Math.round(Number(req.body?.extendDays ?? 30)))
      );
      const methodRaw = String(req.body?.method ?? 'Online') as PaymentMethod;
      const method: PaymentMethod = VALID_METHODS.includes(methodRaw) ? methodRaw : 'Online';

      const customer = db.customers.find(
        (c) => (customerId && c.id === customerId) || (custId && c.custId === custId)
      );
      if (!customer) {
        res.status(404).json({ error: 'Selected customer not found.' });
        return;
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        res.status(400).json({ error: 'Paid amount must be greater than 0.' });
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
        res.status(400).json({ error: 'Payment date must be in YYYY-MM-DD format.' });
        return;
      }

      const existingNos = new Set(db.receipts.map((r) => r.invoiceNo));
      const invoiceNo = generateInvoiceNo(paymentDate, existingNos);
      const previousExpDate = customer.expDate;
      const newExpDate = addDaysToISO(paymentDate, extendDays);

      // Update customer ledger
      customer.balance = customer.balance < 0 ? Math.min(0, customer.balance + amount) : 0;
      if (amount >= Math.abs(customer.balance)) {
        customer.balance = 0;
      }
      customer.expDate = newExpDate;
      customer.status = 'Active';
      customer.lastPaymentDate = paymentDate;
      customer.lastInvoiceNo = invoiceNo;
      customer.updatedAt = new Date().toISOString();

      const receipt: PaymentReceipt = {
        id: `rcpt-${crypto.randomUUID().slice(0, 8)}`,
        invoiceNo,
        custId: customer.custId,
        customerName: customer.name,
        customerMobile: customer.mobile,
        packageName: customer.packageName,
        amount,
        method,
        paymentDate,
        extendDays,
        previousExpDate,
        newExpDate,
        receivedBy: emp.name,
        receivedById: emp.id,
        createdAt: new Date().toISOString(),
      };

      db.receipts.unshift(receipt);
      await persistDatabase(db);
      res.status(201).json({ receipt, customer });
    }
  );

  // Bulk Data Upload Sync (29-column parsed rows)
  app.post(
    '/api/upload-sync',
    requireAuth,
    requirePermission('dataUpload'),
    async (req: AuthedRequest, res) => {
      const incoming = req.body?.rows;
      if (!Array.isArray(incoming) || incoming.length === 0) {
        res.status(400).json({ error: 'No valid rows provided for sync.' });
        return;
      }
      if (incoming.length > 5000) {
        res.status(400).json({ error: 'Maximum 5,000 rows per upload batch.' });
        return;
      }

      if (IS_SERVERLESS && !hasHydratedFromSheets) {
        await ensureHydrated({ pushIfEmpty: false });
      }

      const today = getLocalISODate();
      const nowIso = new Date().toISOString();
      const { added, updated, unchanged, skipped, paymentsDetected } = mergeUploadedCustomers(
        db.customers,
        incoming,
        {
          today,
          nowIso,
          createId: () => `cust-${crypto.randomUUID().slice(0, 8)}`,
        }
      );

      let corrChanged = false;
      if ((db.mikrotikSessions || []).length > 0) {
        if (syncCustomerStatusesFromMikrotik(db.customers, db.mikrotikSessions || [], today)) {
          corrChanged = true;
        }
      }

      let sheetsSaved = true;
      let sheetsWarning: string | undefined;
      if (added > 0 || updated > 0 || corrChanged) {
        const persistRes = await persistDatabase(db, { awaitSheets: true });
        if (!persistRes.ok) {
          sheetsSaved = false;
          sheetsWarning = `Google Sheet-এ সেভ করতে সমস্যা হয়েছে: ${persistRes.error || 'Unknown error'}`;
        } else if (
          isSheetsDatabaseConfigured(db.appsScriptUrl) &&
          persistRes.schemaVersion !== '2.3'
        ) {
          sheetsSaved = false;
          sheetsWarning =
            'আপনার Google Apps Script এখনো v2.3 নয় — নতুন Code.gs বসিয়ে setup() চালান, তারপর Deploy → Manage deployments → Edit → New version দিয়ে redeploy করুন এবং Sync দিন।';
        }
      }
      res.json({
        added,
        updated,
        unchanged,
        skipped,
        paymentsDetected,
        sheetsSaved,
        ...(sheetsWarning ? { sheetsWarning } : {}),
        appsScriptSchemaVersion: lastAppsScriptSchemaVersion,
        customers: db.customers,
      });
    }
  );

  // Employee Management & Per-Section RBAC
  app.post(
    '/api/employees',
    requireAuth,
    requirePermission('employees'),
    async (req: AuthedRequest, res) => {
      const name = String(req.body?.name ?? '').trim().slice(0, 80);
      const mobile = normalizeMobile(String(req.body?.mobile ?? ''));
      const pin = normalizePin(String(req.body?.pin ?? ''));
      const roleRaw = String(req.body?.role ?? 'Collector') as EmployeeRole;
      const role: EmployeeRole = VALID_ROLES.includes(roleRaw) ? roleRaw : 'Custom';
      const permissions = sanitizePermissions(req.body?.permissions);

      if (!name || mobile.length < 10) {
        res
          .status(400)
          .json({ error: 'Employee Name and valid 11-digit Mobile Number are required.' });
        return;
      }
      if (pin.length < 4 || pin.length > 32) {
        res.status(400).json({ error: 'Employee PIN must be at least 4 characters.' });
        return;
      }
      if (db.employees.some((e) => normalizeMobile(e.mobile) === mobile)) {
        res
          .status(409)
          .json({ error: `Mobile number ${mobile} is already registered to an employee.` });
        return;
      }

      const { salt, hash } = hashPin(pin);
      const employee: StoredEmployee = {
        id: `emp-${crypto.randomUUID().slice(0, 8)}`,
        name,
        mobile,
        role,
        active: req.body?.active !== false,
        permissions,
        pinSalt: salt,
        pinHash: hash,
        createdAt: new Date().toISOString(),
      };

      db.employees.push(employee);
      await persistDatabase(db);
      res.status(201).json({ employee: toPublicEmployee(employee) });
    }
  );

  app.put(
    '/api/employees/:id',
    requireAuth,
    requirePermission('employees'),
    async (req: AuthedRequest, res) => {
      const target = db.employees.find((e) => e.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'Employee not found.' });
        return;
      }

      const name = String(req.body?.name ?? target.name).trim().slice(0, 80);
      const mobile = normalizeMobile(String(req.body?.mobile ?? target.mobile));
      const roleRaw = String(req.body?.role ?? target.role) as EmployeeRole;
      const role: EmployeeRole = VALID_ROLES.includes(roleRaw) ? roleRaw : 'Custom';
      const permissions = sanitizePermissions(req.body?.permissions ?? target.permissions);
      const active = req.body?.active !== undefined ? Boolean(req.body.active) : target.active;
      const newPin = normalizePin(String(req.body?.pin ?? ''));

      if (!name || mobile.length < 10) {
        res.status(400).json({ error: 'Valid Employee Name and Mobile Number are required.' });
        return;
      }
      if (
        db.employees.some((e) => e.id !== target.id && normalizeMobile(e.mobile) === mobile)
      ) {
        res.status(409).json({ error: `Mobile number ${mobile} is already assigned.` });
        return;
      }

      const otherActiveAdmins = db.employees.filter(
        (e) => e.id !== target.id && e.active && e.permissions.employees
      );
      if ((!active || !permissions.employees) && otherActiveAdmins.length === 0) {
        res
          .status(400)
          .json({ error: 'At least one active Admin with Employee access must remain.' });
        return;
      }

      target.name = name;
      target.mobile = mobile;
      target.role = role;
      target.permissions = permissions;
      target.active = active;

      if (newPin) {
        if (newPin.length < 4 || newPin.length > 32) {
          res.status(400).json({ error: 'New PIN must be between 4 and 32 characters.' });
          return;
        }
        const { salt, hash } = hashPin(newPin);
        target.pinSalt = salt;
        target.pinHash = hash;
      }

      await persistDatabase(db);
      res.json({ employee: toPublicEmployee(target) });
    }
  );

  app.delete(
    '/api/employees/:id',
    requireAuth,
    requirePermission('employees'),
    async (req: AuthedRequest, res) => {
      const idx = db.employees.findIndex((e) => e.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ error: 'Employee not found.' });
        return;
      }
      const target = db.employees[idx];
      if (target.id === req.employee!.id) {
        res.status(400).json({ error: 'You cannot delete your own active account.' });
        return;
      }
      const otherActiveAdmins = db.employees.filter(
        (e) => e.id !== target.id && e.active && e.permissions.employees
      );
      if (target.permissions.employees && otherActiveAdmins.length === 0) {
        res.status(400).json({ error: 'At least one active Admin must remain.' });
        return;
      }

      db.employees.splice(idx, 1);
      await persistDatabase(db);
      res.json({ ok: true });
    }
  );

  // ============================================================================
  // MikroTik RouterOS API, Native TCP/TLS, Real-Time Webhooks & Syslog Telemetry
  // ============================================================================
  const validateMikrotikTargetInput = async (
    mode: MikrotikConnectionMode,
    rawTarget: string
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const trimmed = rawTarget.trim();
    if (!trimmed) return { ok: true };
    if (mode === 'rest') {
      const check = await validateExternalHardwareUrl(trimmed, {
        allowPrivateLan: ALLOW_PRIVATE_LAN,
      });
      return check.ok ? { ok: true } : { ok: false, error: check.error };
    }
    if (/^https?:\/\//i.test(trimmed)) {
      const check = await validateExternalHardwareUrl(trimmed, {
        allowPrivateLan: ALLOW_PRIVATE_LAN,
      });
      return check.ok ? { ok: true } : { ok: false, error: check.error };
    }
    const cleanHost = sanitizeHostInput(trimmed);
    const hostCheck = await validateHostTarget(cleanHost, {
      allowPrivateLan: ALLOW_PRIVATE_LAN,
    });
    return hostCheck.ok ? { ok: true } : { ok: false, error: hostCheck.error };
  };

  app.get('/api/mikrotik/status', requireAuth, requirePermission('mikrotik'), async (_req, res) => {
    if (IS_SERVERLESS) {
      // Load live sessions & Last Sync/Ping directly from Neon (~40ms) without blocking on Google Sheets
      await hydrateNeonLiveOnly();
      const effective = resolveEffectiveMikrotikConfig(getMikrotikConfigForRuntime());
      if (
        effective.apiUrl &&
        effective.mode !== 'push' &&
        !effective.paused &&
        !effective.isDisconnected &&
        effective.autoSyncEnabled !== false
      ) {
        await runScheduledNetworkSync(false).catch(() => {});
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(getCurrentMikrotikSnapshot());
  });

  app.post(
    '/api/mikrotik/config',
    requireAuth,
    requirePermission('mikrotik'),
    async (req, res) => {
      const storageMode = String(req.body?.storageMode || 'local').trim();
      if (IS_SERVERLESS && storageMode !== 'device' && !isNeonPostgresConfigured()) {
        res.status(409).json({
          error:
            'Vercel Serverless-এ MikroTik কানেক্ট করতে Device-Local Secret Vault চালু রাখুন অথবা Vercel Environment Variables / NEON_DATABASE_URL সেট করুন।',
        });
        return;
      }

      const mode = normalizeConnectionMode(req.body?.mode);
      const apiUrl = String(req.body?.apiUrl ?? '').trim().slice(0, 500);
      const useSsl = Boolean(req.body?.useSsl);
      const apiPort = parseOptionalPort(req.body?.apiPort, useSsl ? 8729 : 8728);
      if (apiPort === null) {
        res.status(400).json({ error: 'API Port 1 থেকে 65535 এর মধ্যে হতে হবে।' });
        return;
      }
      const username = String(req.body?.username ?? '').trim().slice(0, 80);
      const newPassword =
        req.body?.password !== undefined ? String(req.body.password).slice(0, 120) : undefined;
      const routerName = String(req.body?.routerName ?? 'SpeedNet Core MikroTik')
        .trim()
        .slice(0, 80);
      const autoSyncEnabled =
        req.body?.autoSyncEnabled === undefined ? true : Boolean(req.body.autoSyncEnabled);

      const realTimePushEnabled =
        req.body?.realTimePushEnabled === undefined
          ? mode === 'hybrid' || mode === 'push'
          : Boolean(req.body.realTimePushEnabled);
      const triggerPppoeAlert =
        req.body?.triggerPppoeAlert === undefined ? true : Boolean(req.body.triggerPppoeAlert);
      const triggerNetwatchAlert =
        req.body?.triggerNetwatchAlert === undefined ? true : Boolean(req.body.triggerNetwatchAlert);
      const triggerBandwidthTelemetry =
        req.body?.triggerBandwidthTelemetry === undefined
          ? true
          : Boolean(req.body.triggerBandwidthTelemetry);

      const syslogEnabled = Boolean(req.body?.syslogEnabled);
      const syslogHost = String(req.body?.syslogHost ?? '').trim().slice(0, 120);
      const syslogPort = parseOptionalPort(req.body?.syslogPort, 514);
      if (syslogPort === null) {
        res.status(400).json({ error: 'Syslog UDP Port 1 থেকে 65535 এর মধ্যে হতে হবে।' });
        return;
      }
      const syslogTopics = normalizeSyslogTopics(req.body?.syslogTopics);
      const pollingIntervalSec = normalizePollingIntervalSec(req.body?.pollingIntervalSec);

      if ((mode === 'rest' || mode === 'native' || mode === 'hybrid') && apiUrl) {
        const check = await validateMikrotikTargetInput(mode, apiUrl);
        if (!check.ok) {
          res.status(400).json({ error: check.error });
          return;
        }
      }

      const prev = db.mikrotikConfig;
      const ingestSecret =
        prev?.ingestSecret || process.env.MIKROTIK_INGEST_SECRET || generateIngestToken('mk');
      const resolvedPassword =
        newPassword && newPassword.trim() !== ''
          ? newPassword
          : prev?.password || process.env.MIKROTIK_PASSWORD || '';

      db.mikrotikConfig = {
        apiUrl,
        apiPort,
        useSsl,
        username,
        password: resolvedPassword,
        routerName: routerName || 'SpeedNet Core MikroTik',
        mode,
        autoSyncEnabled,
        realTimePushEnabled,
        triggerPppoeAlert,
        triggerNetwatchAlert,
        triggerBandwidthTelemetry,
        syslogEnabled,
        syslogHost,
        syslogPort,
        syslogTopics,
        pollingIntervalSec,
        ingestSecret,
        lastSyncAt: prev?.lastSyncAt,
        lastWebhookAt: prev?.lastWebhookAt,
        lastSyslogAt: prev?.lastSyslogAt,
        lastPingMs: prev?.lastPingMs,
        routerInfo: prev?.routerInfo,
        lastError: undefined,
        isDemoPreview: prev?.isDemoPreview,
        isDisconnected: false,
        paused: false,
      };
      initMikrotikRealtimeRuntime();
      // Immediately run an initial live pull when pull-capable credentials were just saved
      let initialSyncCount: number | null = null;
      if (
        (mode === 'rest' || mode === 'native' || mode === 'hybrid') &&
        apiUrl &&
        username &&
        resolvedPassword
      ) {
        try {
          const initialPull = await pullMikrotikSessionsByConfig({
            ...db.mikrotikConfig,
            password: String(resolvedPassword),
            allowPrivateLan: ALLOW_PRIVATE_LAN,
          });
          if (initialPull.ok) {
            const syncIso = new Date().toISOString();
            const prevSessions = db.mikrotikSessions || [];
            const nextSessions = reconcileMikrotikSessionHistory(
              prevSessions,
              initialPull.sessions,
              syncIso
            );
            db.mikrotikSessions = nextSessions;
            recordServerNetworkTransitions({ prevSessions, nextSessions });
            db.mikrotikConfig.lastSyncAt = syncIso;
            db.mikrotikConfig.lastError = undefined;
            db.mikrotikConfig.isDemoPreview = false;
            if (initialPull.latencyMs !== undefined) {
              db.mikrotikConfig.lastPingMs = initialPull.latencyMs;
            }
            if (initialPull.routerInfo) {
              db.mikrotikConfig.routerInfo = initialPull.routerInfo;
            }
            syncCustomerStatusesFromMikrotik(db.customers, nextSessions, getLocalISODate());
            latestMikrotikTelemetry = buildNonSecretMikrotikTelemetry();
            await persistNeonKvSafe('mikrotik_sessions', compactSessionsForNeon(nextSessions));
            await persistNeonKvSafe('mikrotik_telemetry', latestMikrotikTelemetry);
            initialSyncCount = nextSessions.length;
          } else {
            db.mikrotikConfig.lastError = initialPull.error;
          }
        } catch {
          // Keep config saved even if initial live pull timed out
        }
      }

      const persistRes =
        storageMode === 'device' && IS_SERVERLESS
          ? { ok: true }
          : await persistDatabase(db, { awaitSheets: true });
      const syncSuffix =
        initialSyncCount !== null ? ` (${initialSyncCount}টি লাইভ সেশন সিঙ্ক হয়েছে)` : '';
      const message =
        storageMode === 'device'
          ? `MikroTik API এই ডিভাইসের এনক্রিপ্টেড App Vault-এ নিরাপদে কানেক্ট হয়েছে${syncSuffix}।`
          : persistRes.ok
            ? `MikroTik API কনফিগারেশন নিরাপদে সেভ ও কানেক্ট হয়েছে${syncSuffix}।`
            : `MikroTik কনফিগারেশন local host-এ সেভ হয়েছে, তবে portal data sync ব্যর্থ: ${persistRes.error || 'Sync failed'}`;

      res.json({
        ok: true,
        message,
        snapshot: getCurrentMikrotikSnapshot(),
      });
    }
  );

  // Turn Off (Disconnect/Pause) or Turn On (Resume) MikroTik monitoring without deleting credentials
  app.post(
    '/api/mikrotik/power',
    requireAuth,
    requirePermission('mikrotik'),
    async (req, res) => {
      const enable = Boolean(req.body?.enabled);
      const effective = resolveEffectiveMikrotikConfig(getMikrotikConfigForRuntime());
      if (!effective.apiUrl && !effective.ingestSecret && !db.mikrotikConfig) {
        res.status(400).json({ error: 'কোনো MikroTik API কনফিগারেশন পাওয়া যায়নি।' });
        return;
      }
      db.mikrotikConfig = {
        ...effective,
        paused: !enable,
        isDisconnected: false,
        lastError: undefined,
      };
      initMikrotikRealtimeRuntime();
      latestMikrotikTelemetry = buildNonSecretMikrotikTelemetry();
      await persistNeonKvSafe('mikrotik_telemetry', latestMikrotikTelemetry);
      if (!IS_SERVERLESS) {
        await persistDatabase(db, { awaitSheets: false });
      }
      broadcastNetworkLiveUpdate(enable ? 'mikrotik-resumed' : 'mikrotik-paused');
      res.json({
        ok: true,
        message: enable
          ? 'MikroTik লাইভ কানেকশন পুনরায় চালু (Turn On) করা হয়েছে।'
          : 'MikroTik লাইভ কানেকশন সাময়িকভাবে বন্ধ (Disconnect / Turn Off) করা হয়েছে। ক্রেডেনশিয়াল নিরাপদে সংরক্ষিত আছে।',
        snapshot: getCurrentMikrotikSnapshot(),
      });
    }
  );

  app.delete('/api/mikrotik/config', requireAuth, requirePermission('mikrotik'), async (_req, res) => {
    if (IS_SERVERLESS && hasAnyMikrotikEnvConfig() && !db.mikrotikConfig?.apiUrl) {
      res.status(409).json({
        error:
          'Vercel Environment Variables অ্যাপ থেকে মুছতে পারে না। Vercel Project Settings থেকে সব MIKROTIK_* variables মুছে redeploy করুন।',
      });
      return;
    }

    db.mikrotikConfig = {
      apiUrl: '',
      username: '',
      password: '',
      ingestSecret: '',
      routerName: 'SpeedNet Core MikroTik',
      mode: 'rest',
      autoSyncEnabled: false,
      isDisconnected: true,
      paused: false,
    };
    db.mikrotikSessions = [];
    recentMikrotikLogs = [];
    initMikrotikRealtimeRuntime();
    if (isNeonPostgresConfigured()) {
      latestMikrotikTelemetry = null;
      await persistNeonKvSafe('mikrotik_sessions', []);
      await persistNeonKvSafe('mikrotik_telemetry', null);
    }
    const persistRes = IS_SERVERLESS
      ? { ok: true }
      : await persistDatabase(db, { awaitSheets: true });
    if (!persistRes.ok) {
      res.status(503).json({
        error: `MikroTik Delete locally হয়েছে, তবে portal data sync ব্যর্থ: ${persistRes.error || 'Sync failed'}`,
      });
      return;
    }
    broadcastNetworkLiveUpdate('mikrotik-deleted');
    res.json({
      ok: true,
      message: 'MikroTik API ক্রেডেনশিয়াল ও লাইভ সেশন সম্পূর্ণভাবে ডিলিট করা হয়েছে।',
      snapshot: getCurrentMikrotikSnapshot(),
    });
  });

  app.post(
    '/api/mikrotik/rotate-secret',
    requireAuth,
    requirePermission('mikrotik'),
    async (_req, res) => {
      const secret = generateIngestToken('mk');
      const prev = db.mikrotikConfig;
      db.mikrotikConfig = {
        ...(prev || {}),
        apiUrl: prev?.apiUrl || '',
        username: prev?.username || '',
        password: prev?.password || '',
        routerName: prev?.routerName || 'SpeedNet Core MikroTik',
        mode: prev?.mode || 'hybrid',
        autoSyncEnabled: Boolean(prev?.autoSyncEnabled),
        ingestSecret: secret,
      };
      await persistDatabase(db);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        ingestSecret: secret,
        snapshot: getCurrentMikrotikSnapshot(),
      });
    }
  );

  app.post('/api/mikrotik/test', requireAuth, requirePermission('mikrotik'), async (req, res) => {
    const saved = getMikrotikConfigForRuntime();
    const effective = resolveEffectiveMikrotikConfig(saved);
    const mode = req.body?.mode ? normalizeConnectionMode(req.body.mode) : effective.mode;
    const apiUrl = String(req.body?.apiUrl ?? effective.apiUrl ?? '')
      .trim()
      .slice(0, 500);
    const useSsl = req.body?.useSsl !== undefined ? Boolean(req.body.useSsl) : Boolean(effective.useSsl);
    const parsedPort = parseOptionalPort(
      req.body?.apiPort !== undefined ? req.body.apiPort : effective.apiPort,
      useSsl ? 8729 : 8728
    );
    if (parsedPort === null) {
      res.status(400).json({ error: 'API Port 1 থেকে 65535 এর মধ্যে হতে হবে।' });
      return;
    }
    const username = String(
      req.body?.username ?? effective.username ?? ''
    ).trim();
    const rawPassword =
      req.body?.password !== undefined && String(req.body.password).trim() !== ''
        ? String(req.body.password)
        : effective.password || '';

    if (!apiUrl) {
      res.status(400).json({ error: 'প্রথমে MikroTik Router IP / REST URL লিখুন।' });
      return;
    }

    const check = await validateMikrotikTargetInput(mode, apiUrl);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }

    const testCfg: StoredMikrotikConfig = {
      ...effective,
      apiUrl,
      apiPort: parsedPort,
      useSsl,
      username,
      password: String(rawPassword || ''),
      mode,
    };

    const result = await testMikrotikConnection({
      ...testCfg,
      password: String(testCfg.password || ''),
      allowPrivateLan: ALLOW_PRIVATE_LAN,
    });

    if (!result.ok) {
      if (db.mikrotikConfig) {
        db.mikrotikConfig.lastError = result.error;
        if (result.latencyMs !== undefined) db.mikrotikConfig.lastPingMs = result.latencyMs;
        saveDatabase(db);
      }
      pushMikrotikLog({
        timestamp: new Date().toISOString(),
        topic: 'error',
        level: 'error',
        source: 'api',
        message: `Connection test failed: ${result.error}`,
      });
      res.status(502).json({
        ok: false,
        error: result.error,
        latencyMs: result.latencyMs,
        snapshot: getCurrentMikrotikSnapshot(),
      });
      return;
    }

    if (db.mikrotikConfig) {
      db.mikrotikConfig.lastError = undefined;
      if (result.latencyMs !== undefined) db.mikrotikConfig.lastPingMs = result.latencyMs;
      if (result.routerInfo) db.mikrotikConfig.routerInfo = result.routerInfo;
      saveDatabase(db);
    }
    latestMikrotikTelemetry = {
      ...buildNonSecretMikrotikTelemetry(),
      mode,
      ...(result.latencyMs !== undefined ? { lastPingMs: result.latencyMs } : {}),
      ...(result.routerInfo ? { routerInfo: result.routerInfo } : {}),
    };
    await persistNeonKvSafe('mikrotik_telemetry', latestMikrotikTelemetry);

    const infoParts = [
      result.routerInfo?.version ? `RouterOS ${result.routerInfo.version}` : null,
      result.routerInfo?.boardName || null,
      result.routerInfo?.uptime ? `Uptime ${result.routerInfo.uptime}` : null,
      result.latencyMs !== undefined ? `${result.latencyMs}ms` : null,
    ].filter(Boolean);

    pushMikrotikLog({
      timestamp: new Date().toISOString(),
      topic: 'info',
      level: 'info',
      source: 'api',
      message: `Connection verified (${infoParts.join(' · ') || 'OK'})`,
    });

    res.json({
      ok: true,
      latencyMs: result.latencyMs,
      routerInfo: result.routerInfo,
      message: `MikroTik কানেকশন সফল (${infoParts.join(' · ') || 'Connected'})`,
      snapshot: getCurrentMikrotikSnapshot(),
    });
  });

  app.post('/api/mikrotik/sync', requireAuth, requirePermission('mikrotik'), async (req, res) => {
    // Hydrate previous live byte counters from Neon BEFORE pulling so live Upload/Download speed
    // calculates accurately across every stateless Vercel serverless container!
    if (IS_SERVERLESS) {
      if (db.customers.length === 0 && isSheetsDatabaseConfigured(db.appsScriptUrl)) {
        await ensureHydrated({ pushIfEmpty: false }).catch(() => false);
      } else {
        await hydrateNeonLiveOnly();
      }
    }

    // Allow transient device-vault credentials on stateless Vercel serverless containers
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const bodyApiUrl = String(body.apiUrl ?? '').trim().slice(0, 500);
    if (bodyApiUrl) {
      const bodyMode = normalizeConnectionMode(body.mode ?? db.mikrotikConfig?.mode ?? 'native');
      const bodyUseSsl = Boolean(body.useSsl);
      const bodyPort = parseOptionalPort(body.apiPort, bodyUseSsl ? 8729 : 8728);
      if (bodyPort === null) {
        res.status(400).json({ error: 'API Port 1 থেকে 65535 এর মধ্যে হতে হবে।' });
        return;
      }
      const check = await validateMikrotikTargetInput(bodyMode, bodyApiUrl);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      const prev = db.mikrotikConfig;
      const bodyUsername = String(body.username ?? prev?.username ?? '').trim().slice(0, 80);
      const bodyPassword =
        body.password !== undefined && String(body.password).trim() !== ''
          ? String(body.password).slice(0, 120)
          : prev?.password || process.env.MIKROTIK_PASSWORD || '';
      db.mikrotikConfig = {
        ...(prev || {}),
        apiUrl: bodyApiUrl,
        apiPort: bodyPort,
        useSsl: bodyUseSsl,
        username: bodyUsername,
        password: bodyPassword,
        routerName: String(body.routerName ?? prev?.routerName ?? 'SpeedNet Core MikroTik')
          .trim()
          .slice(0, 80),
        mode: bodyMode,
        autoSyncEnabled:
          body.autoSyncEnabled === undefined
            ? prev?.autoSyncEnabled ?? true
            : Boolean(body.autoSyncEnabled),
        realTimePushEnabled:
          body.realTimePushEnabled === undefined
            ? prev?.realTimePushEnabled ?? true
            : Boolean(body.realTimePushEnabled),
        pollingIntervalSec: normalizePollingIntervalSec(
          body.pollingIntervalSec ?? prev?.pollingIntervalSec
        ),
        ingestSecret:
          prev?.ingestSecret || process.env.MIKROTIK_INGEST_SECRET || generateIngestToken('mk'),
        isDisconnected: false,
        paused: false,
      };
    }

    const effectiveCfg = resolveEffectiveMikrotikConfig(getMikrotikConfigForRuntime());
    const mode = effectiveCfg.mode;
    const apiUrl = effectiveCfg.apiUrl;

    if (!apiUrl || mode === 'push') {
      res.status(400).json({
        error: 'প্রথমে MikroTik REST/Native API Address সেভ করুন অথবা Push Script / Sample Preview ব্যবহার করুন।',
      });
      return;
    }

    const result = await pullMikrotikSessionsByConfig({
      ...effectiveCfg,
      password: String(effectiveCfg.password || ''),
      allowPrivateLan: ALLOW_PRIVATE_LAN,
    });
    const nowIso = new Date().toISOString();
    if (!result.ok) {
      if (db.mikrotikConfig) {
        db.mikrotikConfig.lastError = result.error;
        saveDatabase(db);
      }
      pushMikrotikLog({
        timestamp: nowIso,
        topic: 'error',
        level: 'error',
        source: 'api',
        message: `Live sync failed: ${result.error}`,
      });
      res.status(502).json({
        error: result.error,
        snapshot: getCurrentMikrotikSnapshot(),
      });
      return;
    }

    const prevSessions = db.mikrotikSessions || [];
    const nextSessions = reconcileMikrotikSessionHistory(prevSessions, result.sessions, nowIso);
    db.mikrotikSessions = nextSessions;
    recordServerNetworkTransitions({ prevSessions, nextSessions });
    if (db.mikrotikConfig) {
      db.mikrotikConfig.lastSyncAt = nowIso;
      db.mikrotikConfig.lastError = undefined;
      db.mikrotikConfig.isDemoPreview = false;
      if (result.latencyMs !== undefined) db.mikrotikConfig.lastPingMs = result.latencyMs;
      if (result.routerInfo) db.mikrotikConfig.routerInfo = result.routerInfo;
    }
    latestMikrotikTelemetry = {
      ...buildNonSecretMikrotikTelemetry(),
      lastSyncAt: nowIso,
      mode,
      ...(effectiveCfg.routerName ? { routerName: effectiveCfg.routerName } : {}),
      ...(effectiveCfg.pollingIntervalSec
        ? { pollingIntervalSec: effectiveCfg.pollingIntervalSec }
        : {}),
      autoSyncEnabled: effectiveCfg.autoSyncEnabled !== false,
      ...(result.latencyMs !== undefined ? { lastPingMs: result.latencyMs } : {}),
      ...(result.routerInfo ? { routerInfo: result.routerInfo } : {}),
    };
    const customersChanged = syncCustomerStatusesFromMikrotik(
      db.customers,
      nextSessions,
      getLocalISODate()
    );
    pushMikrotikLog({
      timestamp: nowIso,
      topic: 'info',
      level: 'info',
      source: 'api',
      message: `Synced ${nextSessions.length} PPPoE sessions${result.latencyMs !== undefined ? ` (${result.latencyMs}ms)` : ''}.`,
    });
    // Persist live sessions & ping to Neon FIRST (~40ms). Never block live polling on Google Sheets unless a customer's status changed!
    await persistNeonKvSafe('mikrotik_sessions', compactSessionsForNeon(nextSessions));
    await persistNeonKvSafe('mikrotik_telemetry', latestMikrotikTelemetry);
    if (customersChanged) {
      await persistDatabase(db);
    } else {
      saveDatabase(db);
    }
    broadcastNetworkLiveUpdate('manual-sync');

    res.json({
      ok: true,
      count: nextSessions.length,
      message: `MikroTik থেকে ${nextSessions.length}টি লাইভ PPPoE সেশন সিঙ্ক হয়েছে।`,
      snapshot: getCurrentMikrotikSnapshot(),
    });
  });

  app.post(
    '/api/mikrotik/demo-preview',
    requireAuth,
    requirePermission('mikrotik'),
    async (_req, res) => {
      const sessions = buildDemoMikrotikSessions(db.customers);
      const nowIso = new Date().toISOString();
      const prevSessions = db.mikrotikSessions || [];
      db.mikrotikSessions = sessions;
      recordServerNetworkTransitions({ prevSessions, nextSessions: sessions });
      const prev = db.mikrotikConfig;
      db.mikrotikConfig = {
        ...(prev || {}),
        apiUrl: prev?.apiUrl || '',
        apiPort: prev?.apiPort ?? 8728,
        useSsl: Boolean(prev?.useSsl),
        username: prev?.username || 'api-read',
        password: prev?.password || '',
        routerName: prev?.routerName || 'SpeedNet Core MikroTik',
        mode: prev?.mode || 'hybrid',
        autoSyncEnabled: prev?.autoSyncEnabled ?? true,
        realTimePushEnabled: prev?.realTimePushEnabled ?? true,
        triggerPppoeAlert: prev?.triggerPppoeAlert ?? true,
        triggerNetwatchAlert: prev?.triggerNetwatchAlert ?? true,
        triggerBandwidthTelemetry: prev?.triggerBandwidthTelemetry ?? true,
        syslogEnabled: prev?.syslogEnabled ?? false,
        syslogPort: prev?.syslogPort ?? 514,
        syslogTopics: prev?.syslogTopics || [...DEFAULT_SYSLOG_TOPICS],
        pollingIntervalSec: prev?.pollingIntervalSec || 10,
        ingestSecret:
          prev?.ingestSecret ||
          process.env.MIKROTIK_INGEST_SECRET ||
          generateIngestToken('mk'),
        lastSyncAt: nowIso,
        lastPingMs: 9,
        routerInfo: {
          routerIdentity: prev?.routerName || 'SpeedNet Core MikroTik',
          boardName: 'CCR2004-1G-12S+2XS',
          version: '7.16.2 (stable)',
          cpuLoad: 14,
          uptime: '18d 06:42:11',
          checkedAt: nowIso,
        },
        lastError: undefined,
        isDemoPreview: true,
      };
      pushMikrotikLog({
        timestamp: nowIso,
        topic: 'pppoe',
        level: 'info',
        source: 'webhook',
        message: `Demo Real-Time Stream ready (${sessions.length} active PPPoE sessions loaded).`,
      });
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('demo-preview');
      res.json({
        ok: true,
        message: `${sessions.length} জন কাস্টমারের জন্য MikroTik স্যাম্পল প্রিভিউ লোড হয়েছে।`,
        snapshot: getCurrentMikrotikSnapshot(),
      });
    }
  );

  app.delete(
    '/api/mikrotik/sessions',
    requireAuth,
    requirePermission('mikrotik'),
    async (_req, res) => {
      db.mikrotikSessions = [];
      recentMikrotikLogs = [];
      if (db.mikrotikConfig) {
        db.mikrotikConfig.isDemoPreview = false;
        db.mikrotikConfig.lastError = undefined;
      }
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('sessions-cleared');
      res.json({
        ok: true,
        snapshot: getCurrentMikrotikSnapshot(),
      });
    }
  );

  // Instant RouterOS /tool fetch Webhook receiver (PPPoE on-up/on-down, Netwatch, Bandwidth telemetry)
  const handleMikrotikWebhook = async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try {
      if (IS_SERVERLESS && !hasHydratedFromSheets && isSheetsDatabaseConfigured(db.appsScriptUrl)) {
        await ensureHydrated({ pushIfEmpty: false });
      }
      const providedToken = String(
        req.query?.token ??
          req.get('x-webhook-token') ??
          req.get('x-ingest-secret') ??
          req.body?.token ??
          req.body?.secret ??
          ''
      ).trim();
      const effectiveConfig = resolveEffectiveMikrotikConfig(getMikrotikConfigForRuntime());
      if (effectiveConfig.paused || effectiveConfig.isDisconnected) {
        res.json({
          ok: true,
          ignored: true,
          message: 'MikroTik monitoring is currently disconnected (turned off).',
        });
        return;
      }
      const expectedSecret = effectiveConfig.ingestSecret || '';
      const tokenOk = Boolean(
        providedToken && expectedSecret && verifyConstantTimeSecret(providedToken, expectedSecret)
      );

      if (!tokenOk) {
        const authResult = getAuthenticatedEmployee(req);
        if (!authResult || !authResult.employee.permissions.mikrotik) {
          res.status(401).json({ error: 'Invalid or missing MikroTik webhook token.' });
          return;
        }
        if (authResult.viaCookie && !verifyCsrfForCookieMutation(req)) {
          res.status(403).json({ error: 'CSRF validation failed.' });
          return;
        }
      }

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const rawEvent = String(
        body.event ?? req.query?.event ?? body.type ?? req.query?.type ?? 'up'
      )
        .trim()
        .toLowerCase();
      const user = String(
        body.user ??
          body.username ??
          body.pppoeId ??
          req.query?.user ??
          req.query?.username ??
          ''
      )
        .trim()
        .slice(0, 80);
      const mac = String(
        body.mac ??
          body.callerId ??
          body['caller-id'] ??
          req.query?.mac ??
          req.query?.callerId ??
          ''
      )
        .trim()
        .slice(0, 40);
      const ip = String(
        body.ip ??
          body.address ??
          body['remote-address'] ??
          req.query?.ip ??
          req.query?.address ??
          ''
      )
        .trim()
        .slice(0, 64);
      const uptime = String(body.uptime ?? req.query?.uptime ?? '').trim().slice(0, 48);
      const target = String(
        body.target ?? body.host ?? body.comment ?? req.query?.host ?? req.query?.target ?? ''
      )
        .trim()
        .slice(0, 100);
      const rxBps = Number(body.rxBps ?? body.rxRate ?? req.query?.rxBps ?? 0);
      const txBps = Number(body.txBps ?? body.txRate ?? req.query?.txBps ?? 0);
      const customMessage = String(body.message ?? req.query?.message ?? '').trim().slice(0, 240);

      const nowIso = new Date().toISOString();
      const justInitializedConfig = !db.mikrotikConfig;
      if (!db.mikrotikConfig) {
        db.mikrotikConfig = {
          ...effectiveConfig,
          autoSyncEnabled: effectiveConfig.autoSyncEnabled ?? false,
          realTimePushEnabled: true,
          triggerPppoeAlert: true,
          triggerNetwatchAlert: true,
          triggerBandwidthTelemetry: true,
          ingestSecret: expectedSecret || generateIngestToken('mk'),
        };
      }
      db.mikrotikConfig.lastWebhookAt = nowIso;
      db.mikrotikConfig.lastSyncAt = nowIso;
      db.mikrotikConfig.lastError = undefined;
      db.mikrotikConfig.isDemoPreview = false;

      if (rawEvent === 'netwatch-up' || rawEvent === 'netwatch-down' || rawEvent === 'netwatch') {
        const isDown =
          rawEvent === 'netwatch-down' ||
          String(body.status ?? req.query?.status ?? '').toLowerCase() === 'down';
        const label = target || 'POP / Router Node';
        const logMsg = customMessage || `Netwatch ${label} is ${isDown ? 'DOWN (Host Unreachable)' : 'UP (Recovered)'}`;
        pushMikrotikLog({
          timestamp: nowIso,
          topic: isDown ? 'critical' : 'info',
          level: isDown ? 'error' : 'info',
          source: 'netwatch',
          message: logMsg,
        });
        if (db.mikrotikConfig.triggerNetwatchAlert !== false) {
          const netEv: NetworkNotificationEvent = {
            id: `netwatch-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${isDown ? 'down' : 'up'}-${Math.floor(Date.now() / 5000)}`,
            type: isDown ? 'connection_down' : 'connection_online',
            severity: isDown ? 'critical' : 'success',
            title: isDown ? `⚠️ POP/Router Down: ${label}` : `✅ POP/Router Online: ${label}`,
            body: logMsg,
            customerName: label,
            pppoeUsername: target || undefined,
            statusLabel: isDown ? 'Netwatch Down' : 'Netwatch Up',
            timestamp: nowIso,
          };
          recentNetworkEvents = [netEv, ...recentNetworkEvents].slice(0, 100);
          void dispatchAutoNetworkPushEvents([netEv]).catch(() => {});
        }
        saveDatabase(db);
        broadcastNetworkLiveUpdate('webhook-netwatch');
        res.json({ ok: true, event: isDown ? 'netwatch-down' : 'netwatch-up', snapshot: getCurrentMikrotikSnapshot() });
        return;
      }

      if (rawEvent === 'bandwidth' || rawEvent === 'telemetry') {
        const cpuLoad = Number(body.cpuLoad ?? req.query?.cpuLoad);
        if (Number.isFinite(cpuLoad)) {
          db.mikrotikConfig.routerInfo = {
            ...(db.mikrotikConfig.routerInfo || {}),
            cpuLoad: Math.max(0, Math.min(100, Math.round(cpuLoad))),
            ...(uptime ? { uptime } : {}),
            checkedAt: nowIso,
          };
        }
        if (user && Array.isArray(db.mikrotikSessions)) {
          db.mikrotikSessions = db.mikrotikSessions.map((s) =>
            s.username.toLowerCase() === user.toLowerCase()
              ? {
                  ...s,
                  ...(Number.isFinite(rxBps) && rxBps >= 0 ? { rxBytes: rxBps, downloadBytes: rxBps } : {}),
                  ...(Number.isFinite(txBps) && txBps >= 0 ? { txBytes: txBps, uploadBytes: txBps } : {}),
                  ...(uptime ? { uptime } : {}),
                  lastSeenAt: nowIso,
                }
              : s
          );
        }
        if (db.mikrotikConfig.triggerBandwidthTelemetry !== false) {
          pushMikrotikLog({
            timestamp: nowIso,
            topic: 'info',
            level: 'info',
            source: 'webhook',
            ...(user ? { username: user } : {}),
            message:
              customMessage ||
              `Telemetry update${user ? ` (${user})` : ''}${Number.isFinite(cpuLoad) ? ` · CPU ${Math.round(cpuLoad)}%` : ''}`,
          });
        }
        saveDatabase(db);
        broadcastNetworkLiveUpdate('webhook-telemetry');
        res.json({ ok: true, event: 'telemetry', snapshot: getCurrentMikrotikSnapshot() });
        return;
      }

      // Default: PPPoE on-up / on-down event
      const isDownEvent = rawEvent === 'down' || rawEvent === 'on-down' || rawEvent === 'offline';
      let custUpdated = false;
      if (user) {
        const prevSessions = db.mikrotikSessions || [];
        const hadOnlinePrev = prevSessions.some(
          (s) => s.username.trim().toLowerCase() === user.toLowerCase() && s.online
        );
        const nextSessions = buildSingleWebhookSessionUpdate({
          existingSessions: prevSessions,
          username: user,
          online: !isDownEvent,
          ipAddress: ip || undefined,
          callerId: mac || undefined,
          uptime: uptime || undefined,
          rxBytes: Number.isFinite(rxBps) && rxBps > 0 ? rxBps : undefined,
          txBytes: Number.isFinite(txBps) && txBps > 0 ? txBps : undefined,
        });
        db.mikrotikSessions = nextSessions;
        if (db.mikrotikConfig.triggerPppoeAlert !== false) {
          if (isDownEvent && !hadOnlinePrev) {
            const syntheticPrev = [
              ...prevSessions.filter((s) => s.username.trim().toLowerCase() !== user.toLowerCase()),
              {
                id: `mk-prev-${user.toLowerCase()}`,
                username: user,
                online: true,
                lastSeenAt: nowIso,
              },
            ];
            recordServerNetworkTransitions({ prevSessions: syntheticPrev, nextSessions });
          } else {
            recordServerNetworkTransitions({ prevSessions, nextSessions });
          }
        }
        custUpdated = syncCustomerStatusesFromMikrotik(
          db.customers,
          nextSessions,
          getLocalISODate()
        );
      }

      pushMikrotikLog({
        timestamp: nowIso,
        topic: 'pppoe',
        level: isDownEvent ? 'warning' : 'info',
        source: 'webhook',
        ...(user ? { username: user } : {}),
        message:
          customMessage ||
          `PPPoE ${user || 'session'} ${isDownEvent ? 'disconnected (on-down)' : 'connected (on-up)'}${ip ? ` · ${ip}` : ''}`,
      });

      if (justInitializedConfig || custUpdated || Boolean(user)) {
        await persistDatabase(db);
      } else {
        saveDatabase(db);
      }
      latestMikrotikTelemetry = buildNonSecretMikrotikTelemetry();
      await persistNeonKvSafe('mikrotik_sessions', compactSessionsForNeon(db.mikrotikSessions || []));
      await persistNeonKvSafe('mikrotik_telemetry', latestMikrotikTelemetry);
      broadcastNetworkLiveUpdate('webhook-pppoe');

      res.json({
        ok: true,
        event: isDownEvent ? 'on-down' : 'on-up',
        user,
        snapshot: getCurrentMikrotikSnapshot(),
      });
    } catch (err) {
      next(err);
    }
  };

  app.post('/api/mikrotik/webhook', handleMikrotikWebhook);
  app.get('/api/mikrotik/webhook', handleMikrotikWebhook);

  // Accepts either authenticated portal user (mikrotik perm) OR MikroTik /tool fetch webhook with X-Ingest-Secret
  app.post('/api/mikrotik/ingest', async (req: AuthedRequest, res, next) => {
    try {
      if (IS_SERVERLESS && !hasHydratedFromSheets && isSheetsDatabaseConfigured(db.appsScriptUrl)) {
        await ensureHydrated({ pushIfEmpty: false });
      }
      const providedSecret = String(
        req.get('x-ingest-secret') ?? req.body?.secret ?? ''
      ).trim();
      const effectiveConfig = resolveEffectiveMikrotikConfig(getMikrotikConfigForRuntime());
      if (effectiveConfig.paused || effectiveConfig.isDisconnected) {
        res.json({
          ok: true,
          ignored: true,
          message: 'MikroTik monitoring is currently disconnected (turned off).',
        });
        return;
      }
      const expectedSecret = effectiveConfig.ingestSecret || '';
      const secretOk = Boolean(
        providedSecret && expectedSecret && verifyConstantTimeSecret(providedSecret, expectedSecret)
      );

      if (!secretOk) {
        const authResult = getAuthenticatedEmployee(req);
        if (!authResult || !authResult.employee.permissions.mikrotik) {
          res.status(401).json({ error: 'Unauthorized MikroTik ingest token or session.' });
          return;
        }
        if (authResult.viaCookie && !verifyCsrfForCookieMutation(req)) {
          res.status(403).json({ error: 'Cross-site request rejected.' });
          return;
        }
      }

      const rawPayload = req.body?.sessions ?? req.body?.data ?? req.body;
      const sessions = parseMikrotikSessionsPayload(rawPayload);
      const nowIso = new Date().toISOString();

      const prevSessions = db.mikrotikSessions || [];
      const nextSessions = reconcileMikrotikSessionHistory(prevSessions, sessions, nowIso);
      db.mikrotikSessions = nextSessions;
      recordServerNetworkTransitions({ prevSessions, nextSessions });
      db.mikrotikConfig = {
        ...effectiveConfig,
        mode: db.mikrotikConfig?.mode || effectiveConfig.mode || 'push',
        ingestSecret: expectedSecret || generateIngestToken('mk'),
        lastSyncAt: nowIso,
        lastError: undefined,
        isDemoPreview: false,
      };
      syncCustomerStatusesFromMikrotik(
        db.customers,
        nextSessions,
        getLocalISODate()
      );
      pushMikrotikLog({
        timestamp: nowIso,
        topic: 'pppoe',
        level: 'info',
        source: 'webhook',
        message: `Batch ingest synced ${nextSessions.length} PPPoE sessions.`,
      });
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('ingest');

      res.json({
        ok: true,
        count: nextSessions.length,
        message: `${nextSessions.length}টি MikroTik PPPoE সেশন আপডেট হয়েছে।`,
        snapshot: getCurrentMikrotikSnapshot(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Unified MikroTik / Network Sync & Demo Preview endpoints
  app.post('/api/network/sync-now', requireAuth, async (req: AuthedRequest, res) => {
    const emp = req.employee!;
    if (!emp.permissions.networkDiagram && !emp.permissions.mikrotik) {
      res.status(403).json({ error: 'Permission denied for network sync.' });
      return;
    }

    if (IS_SERVERLESS && isNeonPostgresConfigured()) {
      await hydrateNeonLiveOnly().catch(() => false);
    }
    const syncRes = await runScheduledNetworkSync(true);
    res.json({
      ok: syncRes.errors.length === 0,
      mikrotikSynced: syncRes.mikrotikSynced,
      errors: syncRes.errors,
      message:
        syncRes.mikrotikSynced
          ? 'MikroTik লাইভ স্ট্যাটাস সফলভাবে সিঙ্ক হয়েছে।'
          : syncRes.errors.length > 0
            ? syncRes.errors.join(' | ')
            : 'কোনো Enabled MikroTik কানেকশন পাওয়া যায়নি।',
      customers: db.customers,
      mikrotikSessions: db.mikrotikSessions || [],
      networkEvents: recentNetworkEvents.slice(0, 50),
      networkSummary: getCurrentNetworkSummary(),
    });
  });

  app.post('/api/network/demo-preview', requireAuth, async (req: AuthedRequest, res) => {
    const emp = req.employee!;
    if (!emp.permissions.mikrotik && !emp.permissions.networkDiagram) {
      res.status(403).json({ error: 'Permission denied for network preview.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const sessions = buildDemoMikrotikSessions(db.customers);

    db.mikrotikSessions = sessions;
    db.mikrotikConfig = {
      ...(db.mikrotikConfig || {}),
      apiUrl: db.mikrotikConfig?.apiUrl || '',
      username: db.mikrotikConfig?.username || 'api-read',
      password: db.mikrotikConfig?.password || '',
      routerName: db.mikrotikConfig?.routerName || 'SpeedNet Core MikroTik',
      mode: db.mikrotikConfig?.mode || 'hybrid',
      autoSyncEnabled: db.mikrotikConfig?.autoSyncEnabled ?? true,
      ingestSecret:
        db.mikrotikConfig?.ingestSecret ||
        process.env.MIKROTIK_INGEST_SECRET ||
        generateIngestToken('mk'),
      lastSyncAt: nowIso,
      lastPingMs: 9,
      lastError: undefined,
      isDemoPreview: true,
    };

    await persistDatabase(db);
    broadcastNetworkLiveUpdate('demo-preview');
    res.json({
      ok: true,
      message: `${sessions.length}টি MikroTik PPPoE সেশনের স্যাম্পল প্রিভিউ লোড হয়েছে।`,
      mikrotikSessions: db.mikrotikSessions,
      networkSummary: getCurrentNetworkSummary(),
    });
  });

  // ---------------------------------------------------------------------------
  // Admin Broadcast Push Notifications & PWA Device Subscriptions (Web Push VAPID)
  // ---------------------------------------------------------------------------
  function toPublicPushDevice(sub: StoredPushSubscription): PushDevicePublic {
    let endpointHost = 'push-service';
    try {
      endpointHost = new URL(sub.endpoint).hostname;
    } catch {
      // ignore
    }
    return {
      id: sub.id,
      employeeId: sub.employeeId,
      employeeName: sub.employeeName,
      employeeRole: sub.employeeRole,
      deviceLabel: sub.deviceLabel,
      endpointHost,
      enabled: sub.enabled !== false,
      createdAt: sub.createdAt,
      lastUsedAt: sub.lastUsedAt,
    };
  }

  function getVisibleBroadcastsForEmployee(emp: StoredEmployee): AdminBroadcastRecord[] {
    const all = Array.isArray(db.broadcastNotifications) ? db.broadcastNotifications : [];
    if (emp.role === 'Admin') {
      return all.slice(0, 50);
    }
    const autoCfg = getResolvedAutoPushConfig();
    return all
      .filter((b) => {
        if (
          !isSubscriptionTargetedByBroadcast(
            { employeeId: emp.id, employeeRole: emp.role },
            b.targetMode,
            b.targetValue
          )
        ) {
          return false;
        }
        const kind = resolveBroadcastNotificationKind(b);
        return isNotificationKindAllowedForEmployee(emp, kind, autoCfg);
      })
      .slice(0, 50);
  }

  async function ensureVapidKeysReady(): Promise<StoredVapidKeys> {
    if (IS_SERVERLESS && !hasHydratedFromSheets) {
      await ensureHydrated({ pushIfEmpty: false });
    }
    const { keys, created } = resolveVapidKeys(db.pushVapidKeys);
    if (created || !db.pushVapidKeys || db.pushVapidKeys.publicKey !== keys.publicKey) {
      db.pushVapidKeys = keys;
      await persistDatabase(db);
    }
    return keys;
  }

  app.get('/api/notifications/push-config', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      const vapid = await ensureVapidKeysReady();
      const subs = Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : [];
      const ownSubs = subs.filter((s) => s.employeeId === emp.id);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        publicKey: vapid.publicKey,
        registeredDevicesCount: subs.length,
        isCurrentEmployeeRegistered: ownSubs.length > 0,
        ownDevicesCount: ownSubs.length,
        devices: (emp.role === 'Admin' ? subs : ownSubs).map(toPublicPushDevice),
        broadcasts: getVisibleBroadcastsForEmployee(emp),
        autoPushConfig: getResolvedAutoPushConfig(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/notifications/auto-push-config', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (emp.role !== 'Admin') {
        res.status(403).json({ error: 'Only Admin can update auto-push alert settings.' });
        return;
      }
      const cur = getResolvedAutoPushConfig();
      const body = req.body || {};

      const hasSmsUrlChange =
        typeof body.smsGatewayUrl === 'string' &&
        body.smsGatewayUrl.trim().slice(0, 400) !== (cur.smsGatewayUrl || '');
      let smsGatewayUrl =
        typeof body.smsGatewayUrl === 'string'
          ? body.smsGatewayUrl.trim().slice(0, 400)
          : cur.smsGatewayUrl || '';
      if (smsGatewayUrl && hasSmsUrlChange) {
        const probeTemplateUrl = smsGatewayUrl
          .replace(/\{to\}|\{mobile\}/g, '01700000000')
          .replace(/\{message\}|\{text\}/g, 'test');
        const smsUrlCheck = await validateExternalHardwareUrl(probeTemplateUrl, {
          allowPrivateLan: ALLOW_PRIVATE_LAN,
        });
        if (!smsUrlCheck.ok) {
          res.status(400).json({
            error: smsUrlCheck.error,
          });
          return;
        }
      }

      const linkDownScope: LinkDownAlertScope =
        body.linkDownScope === 'specific' ||
        body.linkDownScope === 'off' ||
        body.linkDownScope === 'all'
          ? body.linkDownScope
          : cur.linkDownScope || 'all';

      const smsAdminMobile =
        typeof body.smsAdminMobile === 'string'
          ? body.smsAdminMobile.trim().slice(0, 32)
          : cur.smsAdminMobile || '';

      const employeeRoutingEnabled =
        typeof body.employeeRoutingEnabled === 'boolean'
          ? body.employeeRoutingEnabled
          : Boolean(cur.employeeRoutingEnabled);
      const employeeAlertRoutes =
        body.employeeAlertRoutes === undefined
          ? cur.employeeAlertRoutes || []
          : parseEmployeeAlertRoutes(body.employeeAlertRoutes);
      if (!employeeAlertRoutes) {
        res.status(400).json({
          error: 'Employee alert routes must contain active non-admin employees with notification permission and delays from 0 to 86400 seconds.',
        });
        return;
      }

      const rawFollowupDelay = body.stillOfflineFollowupDelaySec;
      if (
        rawFollowupDelay !== undefined &&
        (typeof rawFollowupDelay !== 'number' ||
          !Number.isInteger(rawFollowupDelay) ||
          rawFollowupDelay < 0 ||
          rawFollowupDelay > 86_400)
      ) {
        res.status(400).json({ error: 'Follow-up delay must be an integer from 0 to 86400 seconds.' });
        return;
      }
      const stillOfflineFollowupDelaySec =
        rawFollowupDelay !== undefined
          ? rawFollowupDelay
          : cur.stillOfflineFollowupDelaySec || 0;
      if (
        employeeRoutingEnabled &&
        stillOfflineFollowupDelaySec > 0 &&
        employeeAlertRoutes.some((route) => route.delaySec >= stillOfflineFollowupDelaySec)
      ) {
        res.status(400).json({
          error: 'Follow-up delay must be later than every selected employee initial delay.',
        });
        return;
      }

      const nextCfg: AutoPushConfig = {
        enabled: typeof body.enabled === 'boolean' ? body.enabled : cur.enabled,
        notifyConnectionDown:
          typeof body.notifyConnectionDown === 'boolean'
            ? body.notifyConnectionDown
            : cur.notifyConnectionDown,
        notifyConnectionOnline:
          typeof body.notifyConnectionOnline === 'boolean'
            ? body.notifyConnectionOnline
            : cur.notifyConnectionOnline,
        notifyAdminNotice:
          typeof body.notifyAdminNotice === 'boolean'
            ? body.notifyAdminNotice
            : cur.notifyAdminNotice ?? true,
        notifyHighDb:
          typeof body.notifyHighDb === 'boolean' ? body.notifyHighDb : cur.notifyHighDb,
        includeWeakDb:
          typeof body.includeWeakDb === 'boolean' ? body.includeWeakDb : cur.includeWeakDb,
        highLossThresholdDbm:
          typeof body.highLossThresholdDbm === 'number' &&
          body.highLossThresholdDbm <= -20 &&
          body.highLossThresholdDbm >= -35
            ? body.highLossThresholdDbm
            : cur.highLossThresholdDbm,
        linkDownScope,
        offlineNotifyDelaySec:
          body.offlineNotifyDelaySec !== undefined
            ? clampOfflineNotifyDelaySec(body.offlineNotifyDelaySec)
            : clampOfflineNotifyDelaySec(cur.offlineNotifyDelaySec),
        smsGatewayUrl,
        smsAdminMobile,
        smsRelayDiscord:
          typeof body.smsRelayDiscord === 'boolean'
            ? body.smsRelayDiscord
            : Boolean(cur.smsRelayDiscord),
        messageTemplates: normalizeNotificationMessageTemplates(
          body.messageTemplates ?? cur.messageTemplates
        ),
        timePeriods: normalizeTimeOfDayPeriods(body.timePeriods ?? cur.timePeriods),
        inAppPopupsEnabled:
          typeof body.inAppPopupsEnabled === 'boolean'
            ? body.inAppPopupsEnabled
            : cur.inAppPopupsEnabled ?? true,
        employeeRoutingEnabled,
        employeeAlertRoutes,
        stillOfflineFollowupDelaySec,
        roleNotificationRules: normalizeRoleNotificationRules(
          body.roleNotificationRules ?? cur.roleNotificationRules
        ),
        employeeNotificationRules: normalizeEmployeeNotificationRules(
          body.employeeNotificationRules ?? cur.employeeNotificationRules,
          new Set(db.employees.map((e) => e.id))
        ),
      };
      db.autoPushConfig = nextCfg;
      const selectedEmployeeIds = new Set(employeeAlertRoutes.map((route) => route.employeeId));
      db.pendingNetworkAlertDeliveries =
        nextCfg.enabled &&
        nextCfg.notifyConnectionDown &&
        nextCfg.linkDownScope !== 'off' &&
        (employeeRoutingEnabled || stillOfflineFollowupDelaySec > 0)
          ? (db.pendingNetworkAlertDeliveries || []).filter((delivery) => {
              if (delivery.employeeId === GLOBAL_FOLLOWUP_RECIPIENT_ID) {
                return stillOfflineFollowupDelaySec > 0;
              }
              return (
                employeeRoutingEnabled &&
                selectedEmployeeIds.has(delivery.employeeId) &&
                (delivery.phase !== 'followup' || stillOfflineFollowupDelaySec > 0)
              );
            })
          : [];
      await persistDatabase(db);
      await persistNeonKvSafe('auto_push_config', nextCfg);
      await persistNeonKvSafe('pending_network_alerts', db.pendingNetworkAlertDeliveries);
      res.json({ ok: true, autoPushConfig: nextCfg });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/notifications/test-link-down', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (emp.role !== 'Admin') {
        res.status(403).json({ error: 'Only Admin can trigger a test link-down alert.' });
        return;
      }
      const customerId = String(req.body?.customerId ?? '').trim();
      const targetCustomer = customerId
        ? db.customers.find((c) => c.id === customerId)
        : db.customers.find((c) => c.linkDownSmsEnabled && !c.linkDownMuted) ||
          db.customers.find((c) => !c.linkDownMuted) ||
          db.customers[0];

      const nowIso = new Date().toISOString();
      const name = targetCustomer?.name || 'Test Subscriber';
      const pppoe = targetCustomer?.pppoeUsername || targetCustomer?.custId || 'test-pppoe';
      const fiber = resolveCustomerFiberCoreDetails(targetCustomer, db.tjBoxes, db.pons);
      const testEv: NetworkNotificationEvent = {
        id: `test-down-${Date.now()}`,
        type: 'connection_down',
        severity: 'critical',
        title: `Test Link-Down Alert — ${name}`,
        body: `${pppoe} · MikroTik Link Down (Test Message)`,
        customerName: name,
        area: targetCustomer?.area,
        customerId: targetCustomer?.id,
        pppoeUsername: pppoe,
        ponPort: fiber.ponPort,
        tjLabel: fiber.tjLabel || formatTjLabel(targetCustomer?.tjNumber) || undefined,
        tjCoreColor: fiber.tjCoreColor,
        fiberCoreColor: fiber.fiberCoreColor,
        splitterPort: fiber.splitterPort,
        outageStartedAt: nowIso,
        downTime: '0s',
        statusLabel: 'Test Link Down',
        timestamp: nowIso,
      };
      recentNetworkEvents = [testEv, ...recentNetworkEvents].slice(0, 100);
      broadcastNetworkLiveUpdate('test-link-down');
      await dispatchAutoNetworkPushEvents([testEv]);
      res.json({
        ok: true,
        message: `${name} (${pppoe})-এর জন্য টেস্ট Link-Down মেসেজ পাঠানো হয়েছে।`,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/notifications/push-subscribe', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (IS_SERVERLESS && !hasHydratedFromSheets) {
        await ensureHydrated({ pushIfEmpty: false });
      }
      const endpoint = String(req.body?.endpoint ?? '').trim();
      const p256dh = String(req.body?.keys?.p256dh ?? '').trim();
      const auth = String(req.body?.keys?.auth ?? '').trim();
      const deviceLabel = String(req.body?.deviceLabel ?? 'Web Device').trim().slice(0, 80);

      if (!validatePushEndpointSyntax(endpoint)) {
        res.status(400).json({ error: 'Invalid or insecure Web Push endpoint URL.' });
        return;
      }
      try {
        const pubBuf = base64UrlDecode(p256dh);
        const authBuf = base64UrlDecode(auth);
        if (pubBuf.length !== 65 || pubBuf[0] !== 0x04 || authBuf.length !== 16) {
          res.status(400).json({ error: 'Invalid Web Push encryption keys (p256dh/auth).' });
          return;
        }
      } catch {
        res.status(400).json({ error: 'Malformed Web Push subscription keys.' });
        return;
      }

      await ensureVapidKeysReady();
      const nowIso = new Date().toISOString();
      const subs = Array.isArray(db.pushSubscriptions) ? [...db.pushSubscriptions] : [];
      const existingIdx = subs.findIndex((s) => s.endpoint === endpoint);
      const userAgent = String(req.get('user-agent') || '').slice(0, 180);

      let subId: string;
      if (existingIdx !== -1) {
        subId = subs[existingIdx].id;
        subs[existingIdx] = {
          ...subs[existingIdx],
          keys: { p256dh, auth },
          employeeId: emp.id,
          employeeName: emp.name,
          employeeRole: emp.role,
          deviceLabel: deviceLabel || subs[existingIdx].deviceLabel,
          userAgent,
          enabled: subs[existingIdx].enabled !== false,
          lastUsedAt: nowIso,
        };
      } else {
        subId = `push-${crypto.randomUUID().slice(0, 10)}`;
        subs.unshift({
          id: subId,
          endpoint,
          keys: { p256dh, auth },
          employeeId: emp.id,
          employeeName: emp.name,
          employeeRole: emp.role,
          deviceLabel: deviceLabel || 'Web Device',
          userAgent,
          enabled: true,
          createdAt: nowIso,
          lastUsedAt: nowIso,
        });
      }

      db.pushSubscriptions = subs.slice(0, 150);
      await persistDatabase(db);
      await persistNeonKvSafe('push_subscriptions', db.pushSubscriptions);

      res.json({
        ok: true,
        subscriptionId: subId,
        registeredDevicesCount: db.pushSubscriptions.length,
        devices: (emp.role === 'Admin'
          ? db.pushSubscriptions
          : db.pushSubscriptions.filter((s) => s.employeeId === emp.id)
        ).map(toPublicPushDevice),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/notifications/push-unsubscribe', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      const endpoint = String(req.body?.endpoint ?? '').trim();
      if (!endpoint) {
        res.status(400).json({ error: 'Push endpoint is required.' });
        return;
      }
      const prev = Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : [];
      const nextSubs = prev.filter((s) => {
        if (s.endpoint !== endpoint) return true;
        return emp.role !== 'Admin' && s.employeeId !== emp.id;
      });
      if (nextSubs.length !== prev.length) {
        db.pushSubscriptions = nextSubs;
        await persistDatabase(db);
        await persistNeonKvSafe('push_subscriptions', db.pushSubscriptions);
      }
      res.json({ ok: true, registeredDevicesCount: (db.pushSubscriptions || []).length });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/notifications/push-devices/:id', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      const targetId = String(req.params.id || '').trim();
      const subs = Array.isArray(db.pushSubscriptions) ? [...db.pushSubscriptions] : [];
      const idx = subs.findIndex((s) => s.id === targetId);
      if (idx === -1) {
        res.status(404).json({ error: 'Registered notification device not found.' });
        return;
      }
      if (emp.role !== 'Admin' && subs[idx].employeeId !== emp.id) {
        res.status(403).json({ error: 'You can only toggle notifications for your own registered devices.' });
        return;
      }
      const nextEnabled =
        typeof req.body?.enabled === 'boolean'
          ? req.body.enabled
          : subs[idx].enabled === false;
      subs[idx] = {
        ...subs[idx],
        enabled: nextEnabled,
      };
      db.pushSubscriptions = subs;
      await persistDatabase(db);
      await persistNeonKvSafe('push_subscriptions', db.pushSubscriptions);
      res.json({
        ok: true,
        device: toPublicPushDevice(subs[idx]),
        registeredDevicesCount: db.pushSubscriptions.length,
        devices: (emp.role === 'Admin'
          ? db.pushSubscriptions
          : db.pushSubscriptions.filter((s) => s.employeeId === emp.id)
        ).map(toPublicPushDevice),
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/notifications/push-devices/:id', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (emp.role !== 'Admin') {
        res.status(403).json({ error: 'Only Admin can remove registered notification devices.' });
        return;
      }
      const targetId = String(req.params.id || '').trim();
      const prev = Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : [];
      db.pushSubscriptions = prev.filter((s) => s.id !== targetId);
      await persistDatabase(db);
      await persistNeonKvSafe('push_subscriptions', db.pushSubscriptions);
      res.json({
        ok: true,
        registeredDevicesCount: db.pushSubscriptions.length,
        devices: db.pushSubscriptions.map(toPublicPushDevice),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/notifications/broadcasts', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (IS_SERVERLESS && Date.now() - lastHydratedAt > 30_000) {
        await ensureHydrated({ pushIfEmpty: false });
      }
      const subs = Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : [];
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        broadcasts: getVisibleBroadcastsForEmployee(emp),
        registeredDevicesCount: subs.length,
        devices: (emp.role === 'Admin'
          ? subs
          : subs.filter((s) => s.employeeId === emp.id)
        ).map(toPublicPushDevice),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/notifications/broadcast', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (emp.role !== 'Admin') {
        res.status(403).json({ error: 'শুধুমাত্র Admin অ্যাকাউন্ট থেকে ব্রডকাস্ট নোটিফিকেশন পাঠানো যাবে।' });
        return;
      }

      if (IS_SERVERLESS && isSheetsDatabaseConfigured(db.appsScriptUrl)) {
        // Pull latest registered phone subscriptions across serverless instances before sending
        await ensureHydrated({ force: true, pushIfEmpty: false });
      }

      const title = String(req.body?.title ?? '').trim().slice(0, 120);
      const body = String(req.body?.body ?? '').trim().slice(0, 600);
      const rawPriority = String(req.body?.priority ?? 'info').trim();
      const priority: BroadcastPriority =
        rawPriority === 'urgent' || rawPriority === 'warning' ? rawPriority : 'info';
      const rawTargetMode = String(req.body?.targetMode ?? 'all').trim();
      const targetMode: BroadcastTargetMode =
        rawTargetMode === 'role' || rawTargetMode === 'employee' ? rawTargetMode : 'all';
      const targetValue = String(req.body?.targetValue ?? '').trim().slice(0, 80) || undefined;

      if (!title || !body) {
        res.status(400).json({ error: 'নোটিফিকেশনের Title এবং Message দুটিই লিখুন।' });
        return;
      }
      if (targetMode !== 'all' && !targetValue) {
        res.status(400).json({ error: 'টার্গেট রোল অথবা কর্মচারী সিলেক্ট করুন।' });
        return;
      }

      if (getResolvedAutoPushConfig().notifyAdminNotice === false) {
        res.status(400).json({
          error:
            'Admin Notice notification বর্তমানে OFF করা আছে। নোটিশ পাঠাতে চাইলে আগে Admin Notice সুইচ ON করুন।',
        });
        return;
      }

      const vapid = await ensureVapidKeysReady();
      const nowIso = new Date().toISOString();
      const broadcastId = `bc-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;

      const autoCfg = getResolvedAutoPushConfig();
      const allSubs = Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : [];
      const targetSubs = filterEligiblePushSubscriptions(
        allSubs.filter((s) => isSubscriptionTargetedByBroadcast(s, targetMode, targetValue)),
        'admin_notice',
        autoCfg
      );

      const severity: 'critical' | 'warning' | 'success' =
        priority === 'urgent' ? 'critical' : priority === 'warning' ? 'warning' : 'success';

      const pushPayload: WebPushPayload = {
        title,
        body,
        tag: `broadcast-${broadcastId}`,
        severity,
        priority,
        url: '/#dashboard',
        broadcastId,
        sentByName: emp.name,
        timestamp: nowIso,
      };

      const pushStats = await broadcastWebPush(targetSubs, pushPayload, vapid);

      // Prune expired (404 / 410) device subscriptions cleanly
      if (pushStats.expiredIds.length > 0) {
        const expiredSet = new Set(pushStats.expiredIds);
        db.pushSubscriptions = allSubs.filter((s) => !expiredSet.has(s.id));
      }

      const record: StoredBroadcastNotification = {
        id: broadcastId,
        title,
        body,
        priority,
        targetMode,
        ...(targetValue ? { targetValue } : {}),
        sentById: emp.id,
        sentByName: emp.name,
        createdAt: nowIso,
        delivery: {
          targeted: pushStats.targeted,
          pushDelivered: pushStats.pushDelivered,
          pushFailed: pushStats.pushFailed,
          prunedExpired: pushStats.expiredIds.length,
        },
      };

      const prevBroadcasts = Array.isArray(db.broadcastNotifications)
        ? db.broadcastNotifications
        : [];
      db.broadcastNotifications = [record, ...prevBroadcasts].slice(0, 60);
      enqueueMobileNativeAlert({
        id: record.id,
        title: record.title,
        body: record.body,
        severity:
          record.priority === 'urgent'
            ? 'critical'
            : record.priority === 'warning'
              ? 'warning'
              : 'info',
        kind: 'admin_notice',
        timestamp: record.createdAt,
      });
      await persistDatabase(db);

      res.status(201).json({
        ok: true,
        broadcast: record,
        delivery: record.delivery,
        registeredDevicesCount: (db.pushSubscriptions || []).length,
        devices: (db.pushSubscriptions || []).map(toPublicPushDevice),
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/notifications/broadcast/:id', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const emp = req.employee!;
      if (emp.role !== 'Admin') {
        res.status(403).json({ error: 'Only Admin can delete broadcast notifications.' });
        return;
      }
      const targetId = String(req.params.id || '').trim();
      const prev = Array.isArray(db.broadcastNotifications) ? db.broadcastNotifications : [];
      db.broadcastNotifications = prev.filter((b) => b.id !== targetId);
      await persistDatabase(db);
      res.json({ ok: true, broadcasts: getVisibleBroadcastsForEmployee(emp) });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Express JSON error fallback so serverless routes never return opaque blank 500 HTML
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[API Error]', err);
    if (res.headersSent) return;
    const hideInternal = IS_SERVERLESS || process.env.NODE_ENV === 'production';
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({
      error: hideInternal ? 'সার্ভার ত্রুটি হয়েছে। অনুগ্রহ করে পরে আবার চেষ্টা করুন।' : `সার্ভার ত্রুটি: ${message}`,
    });
  });

  return app;
}
