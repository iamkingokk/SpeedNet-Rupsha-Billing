import type {
  AutoPushConfig,
  DiscordNetworkWebhookConfig,
  MikrotikConnectionMode,
  MikrotikPollingIntervalSec,
  MikrotikRouterInfo,
  MikrotikSession,
  NeonPostgresStatusSnapshot,
  NetworkNotificationEventItem,
} from '../src/types/portal';
import type { PendingNetworkAlertDelivery } from './seedData';
import type { StoredPushSubscription } from './webPush';

/** Non-secret live MikroTik telemetry cached in Neon across serverless instances */
export interface NeonMikrotikTelemetry {
  lastSyncAt?: string;
  lastWebhookAt?: string;
  lastPingMs?: number;
  lastError?: string;
  routerName?: string;
  mode?: MikrotikConnectionMode;
  pollingIntervalSec?: MikrotikPollingIntervalSec;
  autoSyncEnabled?: boolean;
  paused?: boolean;
  routerInfo?: MikrotikRouterInfo;
}

export interface NeonQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface NeonLiveStatePayload {
  mikrotikSessions?: MikrotikSession[];
  mikrotikTelemetry?: NeonMikrotikTelemetry;
  discordNetworkWebhook?: DiscordNetworkWebhookConfig;
  autoPushConfig?: AutoPushConfig;
  pendingNetworkAlertDeliveries?: PendingNetworkAlertDelivery[];
  pushSubscriptions?: StoredPushSubscription[];
  networkEvents?: NetworkNotificationEventItem[];
}

export interface NeonConnectionConfig {
  connectionString: string;
  sqlEndpoint: string;
  fallbackSqlEndpoint?: string;
  fallbackConnectionString?: string;
  host: string;
  database: string;
  source: 'env' | 'none';
}

const BLOCKED_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '169.254.169.254']);

let schemaReadyForEndpoint: string | null = null;
let preferredEndpointOverride: string | null = null;
let lastNeonSyncAt: string | null = null;
let lastNeonError: string | null = null;

function sanitizeHttpConnectionString(parsed: URL, overrideHost?: string): string {
  const clone = new URL(parsed.toString());
  if (overrideHost) {
    clone.hostname = overrideHost;
  }
  // Neon's SQL-over-HTTP proxy authenticates over HTTPS; TCP-only channel_binding=require can fail on /sql
  clone.searchParams.delete('channel_binding');
  return clone.toString();
}

export function parseNeonConnectionUrl(
  rawUrl: string | undefined,
  options?: { sqlEndpointOverride?: string; allowLocalEndpoint?: boolean }
): NeonConnectionConfig | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 1000) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') return null;
  const host = parsed.hostname.toLowerCase();
  if (!host) return null;
  if (!options?.allowLocalEndpoint && BLOCKED_HOSTS.has(host)) return null;

  const database = parsed.pathname.replace(/^\/+/, '').trim() || 'neondb';
  const override = String(options?.sqlEndpointOverride || process.env.NEON_SQL_ENDPOINT || '').trim();
  const sqlEndpoint = override || `https://${host}/sql`;
  const cleanConn = sanitizeHttpConnectionString(parsed);
  const directHost = !override && host.includes('-pooler.') ? host.replace('-pooler.', '.') : '';

  return {
    connectionString: cleanConn,
    sqlEndpoint,
    ...(directHost
      ? {
          fallbackSqlEndpoint: `https://${directHost}/sql`,
          fallbackConnectionString: sanitizeHttpConnectionString(parsed, directHost),
        }
      : {}),
    host,
    database,
    source: 'env',
  };
}

export function maskNeonConnectionUrl(rawUrl: string | undefined): string {
  const parsed = parseNeonConnectionUrl(rawUrl, { allowLocalEndpoint: true });
  if (!parsed) return '';
  return `postgresql://••••••@${parsed.host}/${parsed.database}`;
}

export function getResolvedNeonConfig(): NeonConnectionConfig | null {
  if (String(process.env.NEON_ENABLED || '').trim().toLowerCase() === 'false') {
    return null;
  }
  // Automatically supports Neon manual env + Vercel Neon Marketplace Integration variables
  const raw = (
    process.env.NEON_DATABASE_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    ''
  ).trim();
  if (!raw) return null;
  const allowLocal = Boolean(process.env.NEON_SQL_ENDPOINT);
  return parseNeonConnectionUrl(raw, { allowLocalEndpoint: allowLocal });
}

export function isNeonPostgresConfigured(): boolean {
  return Boolean(getResolvedNeonConfig());
}

export function getNeonStatusSnapshot(): NeonPostgresStatusSnapshot {
  const cfg = getResolvedNeonConfig();
  return {
    configured: Boolean(cfg),
    enabled: Boolean(cfg),
    host: cfg?.host || '',
    database: cfg?.database || '',
    maskedUrl: cfg ? maskNeonConnectionUrl(cfg.connectionString) : '',
    lastSyncAt: lastNeonSyncAt,
    lastError: lastNeonError,
  };
}

async function executeNeonHttpRequest<T>(
  endpoint: string,
  connectionString: string,
  query: string,
  params: unknown[]
): Promise<{ ok: true; rows: T[]; rowCount: number } | { ok: false; status: number; errMsg: string }> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Neon-Connection-String': connectionString,
      // Official @neondatabase/serverless header: avoids Neon proxy JSONB conversion 500s
      'Neon-Raw-Text-Output': 'true',
      'Neon-Array-Mode': 'false',
    },
    body: JSON.stringify({ query, params }),
    signal: AbortSignal.timeout(10_000),
  });

  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        errMsg: `Neon HTTP ${response.status}: ${text.slice(0, 180)}`,
      };
    }
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      errMsg: String(parsed.message || parsed.error || `Neon HTTP ${response.status}`).slice(0, 220),
    };
  }

  const rows = Array.isArray(parsed.rows) ? (parsed.rows as T[]) : [];
  const rowCount =
    typeof parsed.rowCount === 'number' && Number.isFinite(parsed.rowCount)
      ? parsed.rowCount
      : rows.length;
  return { ok: true, rows, rowCount };
}

export async function neonQuery<T = Record<string, unknown>>(
  query: string,
  params: unknown[] = [],
  configOverride?: NeonConnectionConfig | null
): Promise<NeonQueryResult<T>> {
  const cfg = configOverride !== undefined ? configOverride : getResolvedNeonConfig();
  if (!cfg) {
    throw new Error('Neon PostgreSQL is not configured (set NEON_DATABASE_URL or DATABASE_URL).');
  }

  const useFallbackFirst = Boolean(
    preferredEndpointOverride &&
      cfg.fallbackSqlEndpoint &&
      preferredEndpointOverride === cfg.fallbackSqlEndpoint &&
      cfg.fallbackConnectionString
  );
  const firstEndpoint = useFallbackFirst ? cfg.fallbackSqlEndpoint! : cfg.sqlEndpoint;
  const firstConn = useFallbackFirst ? cfg.fallbackConnectionString! : cfg.connectionString;

  let res = await executeNeonHttpRequest<T>(firstEndpoint, firstConn, query, params);
  if (
    !res.ok &&
    !useFallbackFirst &&
    cfg.fallbackSqlEndpoint &&
    cfg.fallbackConnectionString &&
    !/does not exist/i.test(res.errMsg)
  ) {
    const retryRes = await executeNeonHttpRequest<T>(
      cfg.fallbackSqlEndpoint,
      cfg.fallbackConnectionString,
      query,
      params
    );
    if (retryRes.ok) {
      preferredEndpointOverride = cfg.fallbackSqlEndpoint;
      res = retryRes;
    }
  }

  if (!res.ok) {
    lastNeonError = res.errMsg;
    throw new Error(res.errMsg);
  }

  lastNeonError = null;
  lastNeonSyncAt = new Date().toISOString();
  return { rows: res.rows, rowCount: res.rowCount };
}

function isMissingRelationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /42P01|does not exist/i.test(msg);
}

export async function ensureNeonSchema(
  configOverride?: NeonConnectionConfig | null
): Promise<boolean> {
  const cfg = configOverride !== undefined ? configOverride : getResolvedNeonConfig();
  if (!cfg) return false;
  if (schemaReadyForEndpoint === cfg.sqlEndpoint) return true;

  await neonQuery(
    `CREATE TABLE IF NOT EXISTS speednet_live_kv (
      key TEXT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    [],
    cfg
  );
  await neonQuery(
    `CREATE TABLE IF NOT EXISTS speednet_network_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      customer_id TEXT,
      customer_name TEXT NOT NULL DEFAULT '',
      pppoe_username TEXT,
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    [],
    cfg
  );
  await neonQuery(
    `CREATE INDEX IF NOT EXISTS idx_speednet_network_events_created_at
      ON speednet_network_events (created_at DESC)`,
    [],
    cfg
  );
  schemaReadyForEndpoint = cfg.sqlEndpoint;
  return true;
}

export function resetNeonSchemaCacheForTest(): void {
  schemaReadyForEndpoint = null;
  preferredEndpointOverride = null;
  lastNeonSyncAt = null;
  lastNeonError = null;
}

export async function saveNeonLiveKv(
  key: string,
  payload: unknown,
  configOverride?: NeonConnectionConfig | null
): Promise<boolean> {
  const cfg = configOverride !== undefined ? configOverride : getResolvedNeonConfig();
  if (!cfg) return false;
  const runInsert = () =>
    neonQuery(
      `INSERT INTO speednet_live_kv (key, payload, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE
       SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [key, JSON.stringify(payload ?? null)],
      cfg
    );
  try {
    await runInsert();
    schemaReadyForEndpoint = cfg.sqlEndpoint;
    return true;
  } catch (err) {
    if (isMissingRelationError(err)) {
      try {
        await ensureNeonSchema(cfg);
        await runInsert();
        return true;
      } catch (retryErr) {
        lastNeonError = retryErr instanceof Error ? retryErr.message : String(retryErr);
        return false;
      }
    }
    lastNeonError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export async function recordNeonNetworkEvents(
  events: NetworkNotificationEventItem[],
  configOverride?: NeonConnectionConfig | null
): Promise<boolean> {
  const cfg = configOverride !== undefined ? configOverride : getResolvedNeonConfig();
  if (!cfg || !Array.isArray(events) || events.length === 0) return false;
  try {
    await ensureNeonSchema(cfg);
    for (const ev of events.slice(0, 25)) {
      await neonQuery(
        `INSERT INTO speednet_network_events
          (id, event_type, severity, customer_id, customer_name, pppoe_username, title, body, payload, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::timestamptz)
         ON CONFLICT (id) DO NOTHING`,
        [
          ev.id,
          ev.type,
          ev.severity,
          ev.customerId || null,
          ev.customerName || '',
          ev.pppoeUsername || null,
          ev.title || '',
          ev.body || '',
          JSON.stringify(ev),
          ev.timestamp || new Date().toISOString(),
        ],
        cfg
      );
    }
    return true;
  } catch (err) {
    lastNeonError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export async function loadNeonLiveState(
  configOverride?: NeonConnectionConfig | null
): Promise<NeonLiveStatePayload | null> {
  const cfg = configOverride !== undefined ? configOverride : getResolvedNeonConfig();
  if (!cfg) return null;
  try {
    const queryKv = () =>
      neonQuery<{ key: string; payload: unknown }>(
        `SELECT key, payload FROM speednet_live_kv
         WHERE key IN ('mikrotik_sessions', 'mikrotik_telemetry', 'discord_network_webhook', 'auto_push_config', 'pending_network_alerts', 'push_subscriptions')`,
        [],
        cfg
      );
    let kvRes: NeonQueryResult<{ key: string; payload: unknown }>;
    try {
      kvRes = await queryKv();
      schemaReadyForEndpoint = cfg.sqlEndpoint;
    } catch (err) {
      if (isMissingRelationError(err)) {
        await ensureNeonSchema(cfg);
        kvRes = await queryKv();
      } else {
        throw err;
      }
    }
    const out: NeonLiveStatePayload = {};
    for (const row of kvRes.rows) {
      const value =
        typeof row.payload === 'string'
          ? (() => {
              try {
                return JSON.parse(row.payload);
              } catch {
                return null;
              }
            })()
          : row.payload;
      if (row.key === 'mikrotik_sessions' && Array.isArray(value)) {
        out.mikrotikSessions = value as MikrotikSession[];
      } else if (row.key === 'mikrotik_telemetry' && value && typeof value === 'object') {
        out.mikrotikTelemetry = value as NeonMikrotikTelemetry;
      } else if (row.key === 'discord_network_webhook' && value && typeof value === 'object') {
        out.discordNetworkWebhook = value as DiscordNetworkWebhookConfig;
      } else if (row.key === 'auto_push_config' && value && typeof value === 'object') {
        out.autoPushConfig = value as AutoPushConfig;
      } else if (row.key === 'pending_network_alerts' && Array.isArray(value)) {
        out.pendingNetworkAlertDeliveries = value as PendingNetworkAlertDelivery[];
      } else if (row.key === 'push_subscriptions' && Array.isArray(value)) {
        out.pushSubscriptions = value as StoredPushSubscription[];
      }
    }

    const evRes = await neonQuery<{ payload: unknown }>(
      `SELECT payload FROM speednet_network_events ORDER BY created_at DESC LIMIT 60`,
      [],
      cfg
    ).catch(() => ({ rows: [], rowCount: 0 }));
    const events: NetworkNotificationEventItem[] = [];
    for (const row of evRes.rows) {
      const item =
        typeof row.payload === 'string'
          ? (() => {
              try {
                return JSON.parse(row.payload);
              } catch {
                return null;
              }
            })()
          : row.payload;
      if (item && typeof item === 'object' && 'id' in item) {
        events.push(item as NetworkNotificationEventItem);
      }
    }
    if (events.length > 0) {
      out.networkEvents = events;
    }
    return out;
  } catch (err) {
    lastNeonError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

export async function testNeonConnection(
  configOverride?: NeonConnectionConfig | null
): Promise<{ ok: boolean; latencyMs: number; message: string; snapshot: NeonPostgresStatusSnapshot }> {
  const cfg = configOverride !== undefined ? configOverride : getResolvedNeonConfig();
  if (!cfg) {
    return {
      ok: false,
      latencyMs: 0,
      message: 'NEON_DATABASE_URL (বা DATABASE_URL) এনভায়রনমেন্ট ভ্যারিয়েবল সেট করা নেই।',
      snapshot: getNeonStatusSnapshot(),
    };
  }
  const started = Date.now();
  try {
    await ensureNeonSchema(cfg);
    await neonQuery('SELECT 1 AS ok', [], cfg);
    const latencyMs = Math.max(1, Date.now() - started);
    return {
      ok: true,
      latencyMs,
      message: `Neon PostgreSQL (${cfg.host}/${cfg.database}) সফলভাবে কানেক্টেড (${latencyMs}ms)।`,
      snapshot: getNeonStatusSnapshot(),
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - started);
    const msg = err instanceof Error ? err.message : String(err);
    lastNeonError = msg;
    return {
      ok: false,
      latencyMs,
      message: `Neon PostgreSQL কানেক্ট ব্যর্থ: ${msg}`,
      snapshot: getNeonStatusSnapshot(),
    };
  }
}
