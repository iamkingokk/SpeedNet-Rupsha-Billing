import type {
  Customer,
  LinkDownAlertScope,
  MikrotikSession,
  NotificationMessageTemplates,
  VsolOnuRecord,
} from '../types/portal';
import {
  findMatchingCustomerForOnu,
  findMatchingCustomerForSession,
  formatDbm,
  formatDowntimeDuration,
  normalizeMacAddress,
  parseRouterOsTimestampIso,
} from './network.js';
import { formatTjLabel } from './pon.js';

export type NetworkNotificationType =
  | 'connection_down'
  | 'connection_online'
  | 'db_high'
  | 'admin_broadcast';

export interface NetworkNotificationPrefs {
  enabled: boolean;
  notifyConnectionDown: boolean;
  linkDownScope?: LinkDownAlertScope;
  /** Minimum continuous offline duration in seconds before notifying (0 = immediate) */
  offlineNotifyDelaySec?: number;
  notifyConnectionOnline: boolean;
  notifyHighDb: boolean;
  includeWeakDb: boolean;
  /** Attenuation threshold in dBm (e.g. -28 means <= -28 dBm triggers High dB / Critical alert) */
  highLossThresholdDbm: number;
  soundEnabled: boolean;
}

export const DEFAULT_NETWORK_NOTIFICATION_PREFS: NetworkNotificationPrefs = {
  enabled: false,
  notifyConnectionDown: true,
  linkDownScope: 'all',
  offlineNotifyDelaySec: 0,
  notifyConnectionOnline: true,
  notifyHighDb: false,
  includeWeakDb: false,
  highLossThresholdDbm: -28,
  soundEnabled: true,
};

export function clampOfflineNotifyDelaySec(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(86_400, Math.round(n));
}

export function formatOfflineDelayLabel(seconds?: number): string {
  const clean = clampOfflineNotifyDelaySec(seconds);
  if (clean <= 0) return 'Instant (0s)';
  if (clean < 60) return `${clean}s`;
  const mins = Math.floor(clean / 60);
  const remSec = clean % 60;
  if (remSec === 0) return `${mins}m`;
  return `${mins}m ${remSec}s`;
}

export function isCustomerNotificationEnabled(
  scope: LinkDownAlertScope | undefined,
  customer?: Pick<Customer, 'linkDownSmsEnabled' | 'linkDownMuted'>
): boolean {
  if (scope === 'off') return false;
  if (!customer) return false;
  if (scope === 'specific') return Boolean(customer.linkDownSmsEnabled);
  return !customer.linkDownMuted;
}

export function shouldEmitLinkDown(
  scope: LinkDownAlertScope | undefined,
  customer?: Pick<Customer, 'linkDownSmsEnabled' | 'linkDownMuted'>
): boolean {
  if (scope === 'off') return false;
  if (scope === 'specific') return Boolean(customer?.linkDownSmsEnabled);
  if (customer?.linkDownMuted) return false;
  return true;
}

export interface NetworkNotificationEvent {
  id: string;
  type: NetworkNotificationType;
  severity: 'critical' | 'warning' | 'success';
  title: string;
  body: string;
  customerName: string;
  area?: string;
  customerId?: string;
  pppoeUsername?: string;
  ponPort?: string;
  tjLabel?: string;
  outageStartedAt?: string;
  downTime?: string;
  onuRxDbm?: number | null;
  statusLabel: string;
  timestamp: string;
  outageKey?: string;
  messageTemplate?: 'connection_still_offline';
}

export const DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES: NotificationMessageTemplates = {
  connection_down: {
    title: '🚨 Link Down — {customerName}',
    body: 'Username: {pppoeUsername}\nStatus: {status}\nDown since: {downSince}\nDown time: {downTime}\nTJ: {tj}\nArea: {area}\nPON: {ponPort}',
  },
  connection_online: {
    title: 'Back Online — {customerName}',
    body: 'বন্ধ হওয়ার {downTimeBn} পর অনলাইনে ফিরেছে\nবন্ধ হয়েছিলো {downSince}, {tj} · {area}',
  },
  connection_still_offline: {
    title: '⚠️ Still Offline — {customerName}',
    body: '{customerName} এখনো অনলাইনে আসেনি · {downTimeBn} ধরে বন্ধ\nবন্ধ হয়েছিলো {downSince}, {tj} · {area}',
  },
};

const LEGACY_DEFAULT_ONLINE_TITLES = new Set([
  '✅ Back Online — {customerName}',
]);

const LEGACY_DEFAULT_ONLINE_BODIES = new Set([
  'Username: {pppoeUsername}\nStatus: {status}\nDown time: {downTime}\nTJ: {tj}\nArea: {area}\nPON: {ponPort}',
  'Username: {pppoeUsername}\nStatus: {status}\nDown since: {downSince}\nDown time: {downTime}\nBack online at: {timestamp}\nTJ: {tj}\nArea: {area}\nPON: {ponPort}',
  'বন্ধ হওয়ার {downTime} পর অনলাইনে ফিরেছে · বন্ধ হয়েছিল {downSince}\n{tj} · {area}',
]);

export function normalizeNotificationMessageTemplates(
  input: unknown
): NotificationMessageTemplates {
  const source = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const normalizeTemplate = (
    key: keyof NotificationMessageTemplates
  ): NotificationMessageTemplates[typeof key] => {
    const raw = source[key] && typeof source[key] === 'object'
      ? (source[key] as Record<string, unknown>)
      : {};
    const fallback = DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES[key];
    const storedTitle =
      key === 'connection_online' &&
      typeof raw.title === 'string' &&
      LEGACY_DEFAULT_ONLINE_TITLES.has(raw.title)
        ? fallback.title
        : raw.title;
    const title = typeof storedTitle === 'string' ? storedTitle.trim().slice(0, 240) : '';
    const storedBody =
      key === 'connection_online' &&
      typeof raw.body === 'string' &&
      LEGACY_DEFAULT_ONLINE_BODIES.has(raw.body)
        ? fallback.body
        : raw.body;
    const body = typeof storedBody === 'string' ? storedBody.trim().slice(0, 1800) : '';
    return {
      title: title || fallback.title,
      body: body || fallback.body,
    };
  };

  return {
    connection_down: normalizeTemplate('connection_down'),
    connection_online: normalizeTemplate('connection_online'),
    connection_still_offline: normalizeTemplate('connection_still_offline'),
  };
}

function formatDhakaDateTime(value?: string): string {
  if (!value) return '—';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(timestamp);
  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value || '';
  const hour24 = Number(getPart('hour'));
  const hour12 = hour24 % 12 || 12;
  const meridiem = hour24 < 12 ? 'am' : 'pm';
  const bengaliDayPart = hour24 < 12 ? 'সকাল' : 'সন্ধ্যা';
  return `${getPart('day')}-${getPart('month')}-${getPart('year')}, ${hour12}.${getPart('minute')}${meridiem} ${bengaliDayPart}`;
}

export function formatNetworkNotificationEvent(
  event: NetworkNotificationEvent,
  templates?: NotificationMessageTemplates,
  nowMs = Date.now()
): NetworkNotificationEvent {
  if (event.type === 'admin_broadcast' || event.type === 'db_high') return event;
  const resolvedTemplates = normalizeNotificationMessageTemplates(templates);
  const template = resolvedTemplates[event.messageTemplate || event.type];
  const outageStartedAt =
    event.outageStartedAt ||
    (event.type === 'connection_down' ? event.timestamp : undefined);
  const downTime =
    event.downTime ||
    (outageStartedAt
      ? formatDowntimeDuration(outageStartedAt, undefined, nowMs)
      : undefined);
  const compactDownTime = downTime
    ?.replace(/(\d+)d 0h$/, '$1d')
    .replace(/(\d+)h 0m$/, '$1h');
  const bengaliDownTime = compactDownTime
    ?.replace(/(\d+)d(?:\s+(\d+)h)?/, (_, days: string, hours?: string) =>
      `${days} দিন${hours && Number(hours) > 0 ? ` ${hours} ঘণ্টা` : ''}`
    )
    .replace(/(\d+)h(?:\s+(\d+)m)?/, (_, hours: string, minutes?: string) =>
      `${hours} ঘণ্টা${minutes && Number(minutes) > 0 ? ` ${minutes} মিনিট` : ''}`
    )
    .replace(/(\d+)m(?:\s+(\d+)s)?/, (_, minutes: string) => `${minutes} মিনিট`)
    .replace(/(\d+)s/, (_, seconds: string) => `${seconds} সেকেন্ড`);
  const values: Record<string, string> = {
    customerName: event.customerName || '—',
    customerId: event.customerId || '—',
    pppoeUsername: event.pppoeUsername || '—',
    ponPort: event.ponPort || '—',
    tj: event.tjLabel || '—',
    area: event.area || '—',
    status: event.statusLabel || '—',
    downSince: formatDhakaDateTime(outageStartedAt),
    downTime: compactDownTime || '—',
    downTimeBn: bengaliDownTime || '—',
    timestamp: formatDhakaDateTime(event.timestamp),
  };
  const applyTemplate = (value: string) =>
    value.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (placeholder, key: string) =>
      Object.prototype.hasOwnProperty.call(values, key) ? values[key] : placeholder
    );

  return {
    ...event,
    title: applyTemplate(template.title),
    body: applyTemplate(template.body),
    ...(outageStartedAt ? { outageStartedAt } : {}),
    ...(compactDownTime ? { downTime: compactDownTime } : {}),
  };
}

type DbAlertBand = 'normal' | 'weak_loss' | 'critical_loss' | 'high_power';

export function classifyDbForNotification(
  rxDbm: number | null | undefined,
  highLossThresholdDbm = -28,
  includeWeakDb = false
): DbAlertBand {
  if (rxDbm === null || rxDbm === undefined || !Number.isFinite(rxDbm)) {
    return 'normal';
  }
  if (rxDbm > -8) return 'high_power';
  if (rxDbm <= highLossThresholdDbm) return 'critical_loss';
  if (includeWeakDb && rxDbm <= -25) return 'weak_loss';
  return 'normal';
}

function getOnuIdentityKey(onu: VsolOnuRecord): string {
  const mac = normalizeMacAddress(onu.macOrSn);
  if (mac && !mac.startsWith('ONU-')) return `mac::${mac}`;
  return `port::${onu.ponPort.trim().toLowerCase()}::${onu.onuId.trim().toLowerCase()}`;
}

function formatPowerReason(onu: VsolOnuRecord): string {
  if (onu.status === 'LOS') return 'LOS / Fiber Down';
  if (onu.status === 'DyingGasp') return 'Power Off (DyingGasp)';
  if (onu.status === 'Offline') return 'ONU Offline';
  return 'ONU Online';
}

export function buildSessionOutageKey(
  username: string,
  offlineSince?: string,
  fallbackStamp?: string
): string {
  const uKey = username.trim().toLowerCase();
  const stamp = offlineSince || fallbackStamp || 'offline';
  return `${uKey}::${stamp}`;
}

export function getSessionOfflineDurationMs(
  session: Pick<MikrotikSession, 'online' | 'offlineSince' | 'lastLog'>,
  nowMs: number,
  customerLastLogout?: string
): number | null {
  if (session.online) return 0;
  const iso =
    (session.offlineSince && Number.isFinite(Date.parse(session.offlineSince))
      ? session.offlineSince
      : undefined) ||
    parseRouterOsTimestampIso(session.lastLog || customerLastLogout, nowMs);
  if (!iso) return null;
  const startedMs = Date.parse(iso);
  if (!Number.isFinite(startedMs)) return null;
  return Math.max(0, nowMs - startedMs);
}

/**
 * Compares previous vs next MikroTik PPPoE (and optional legacy ONU) snapshots to emit
 * deduplicated real-time notification events strictly for portal customers:
 *  - Connection Down (respecting linkDownScope, per-customer toggle/mute, and offlineNotifyDelaySec)
 *  - Back Online (PPPoE Connected)
 */
export function detectNetworkTransitionEvents(params: {
  prevOnus: VsolOnuRecord[];
  nextOnus: VsolOnuRecord[];
  prevSessions: MikrotikSession[];
  nextSessions: MikrotikSession[];
  customers: Customer[];
  prefs?: Partial<NetworkNotificationPrefs>;
  nowIso?: string;
  nowMs?: number;
  alreadyNotifiedOutageKeys?: ReadonlySet<string>;
  onlyPortalCustomers?: boolean;
}): NetworkNotificationEvent[] {
  const {
    prevOnus,
    nextOnus,
    prevSessions,
    nextSessions,
    customers,
    nowIso = new Date().toISOString(),
    alreadyNotifiedOutageKeys,
    onlyPortalCustomers = true,
  } = params;

  const resolvedNowMs =
    typeof params.nowMs === 'number' && Number.isFinite(params.nowMs)
      ? params.nowMs
      : Date.parse(nowIso) || Date.now();

  const prefs: NetworkNotificationPrefs = {
    ...DEFAULT_NETWORK_NOTIFICATION_PREFS,
    ...(params.prefs || {}),
  };
  const delaySec = clampOfflineNotifyDelaySec(prefs.offlineNotifyDelaySec);
  const delayMs = delaySec * 1000;

  const events: NetworkNotificationEvent[] = [];
  const notifiedUserKeys = new Set<string>();

  // 1. Optional legacy ONU transitions (only compare when a previous baseline exists)
  if (prevOnus.length > 0 && nextOnus.length > 0 && delayMs === 0) {
    const prevByKey = new Map<string, VsolOnuRecord>();
    for (const o of prevOnus) {
      prevByKey.set(getOnuIdentityKey(o), o);
    }

    for (const next of nextOnus) {
      const key = getOnuIdentityKey(next);
      const prev = prevByKey.get(key);
      if (!prev) continue;

      const matchedCustomer = findMatchingCustomerForOnu(next, customers);
      if (onlyPortalCustomers && !matchedCustomer) continue;
      if (matchedCustomer && !isCustomerNotificationEnabled(prefs.linkDownScope === 'off' ? 'all' : prefs.linkDownScope, matchedCustomer)) {
        continue;
      }

      const customerName =
        matchedCustomer?.name || next.onuName || next.description || `ONU #${next.onuId}`;
      const pppoeUsername =
        matchedCustomer?.pppoeUsername || next.pppoeUsername || matchedCustomer?.custId;
      const tjLabel = formatTjLabel(matchedCustomer?.tjNumber || next.tjNumber) || undefined;
      const locText = [next.ponPort, tjLabel].filter(Boolean).join(' · ');
      const dbmText =
        next.onuRxDbm !== null && Number.isFinite(next.onuRxDbm)
          ? ` · ${formatDbm(next.onuRxDbm)}`
          : '';
      const pppoePrefix = pppoeUsername ? `${pppoeUsername} · ` : '';

      const wasOnline = prev.status === 'Online';
      const isOnline = next.status === 'Online';

      // A) Connection Down
      if (
        prefs.notifyConnectionDown &&
        wasOnline &&
        !isOnline &&
        shouldEmitLinkDown(prefs.linkDownScope, matchedCustomer)
      ) {
        const reason = formatPowerReason(next);
        events.push({
          id: `down::onu::${key}::${next.status}::${nowIso.slice(0, 16)}`,
          type: 'connection_down',
          severity: 'critical',
          title: `Connection Down — ${customerName}`,
          body: `${pppoePrefix}${locText} · ${reason}${dbmText}`,
          customerName,
          area: matchedCustomer?.area,
          customerId: matchedCustomer?.id,
          pppoeUsername,
          ponPort: next.ponPort,
          tjLabel,
          outageStartedAt: next.lastUpdatedAt || nowIso,
          downTime: '0s',
          onuRxDbm: next.onuRxDbm,
          statusLabel: reason,
          timestamp: nowIso,
        });
        if (pppoeUsername) notifiedUserKeys.add(`down::${pppoeUsername.toLowerCase()}`);
      }

      // B) Back Online
      if (prefs.notifyConnectionOnline && !wasOnline && isOnline) {
        const outageStartedAt = prev.lastUpdatedAt || undefined;
        events.push({
          id: `online::onu::${key}::${nowIso.slice(0, 16)}`,
          type: 'connection_online',
          severity: 'success',
          title: `Back Online — ${customerName}`,
          body: `${pppoePrefix}${locText} · Online${dbmText}`,
          customerName,
          area: matchedCustomer?.area,
          customerId: matchedCustomer?.id,
          pppoeUsername,
          ponPort: next.ponPort,
          tjLabel,
          outageStartedAt,
          downTime: outageStartedAt
            ? formatDowntimeDuration(outageStartedAt, undefined, resolvedNowMs)
            : undefined,
          onuRxDbm: next.onuRxDbm,
          statusLabel: 'Online',
          timestamp: nowIso,
        });
        if (pppoeUsername) notifiedUserKeys.add(`online::${pppoeUsername.toLowerCase()}`);
      }

      // C) High / Critical dB transition
      if (prefs.notifyHighDb && next.onuRxDbm !== null && Number.isFinite(next.onuRxDbm)) {
        const prevBand = classifyDbForNotification(
          prev.onuRxDbm,
          prefs.highLossThresholdDbm,
          prefs.includeWeakDb
        );
        const nextBand = classifyDbForNotification(
          next.onuRxDbm,
          prefs.highLossThresholdDbm,
          prefs.includeWeakDb
        );

        const worsenedSignificantly =
          (nextBand === 'critical_loss' || nextBand === 'high_power') &&
          prev.onuRxDbm !== null &&
          Number.isFinite(prev.onuRxDbm) &&
          Math.abs(next.onuRxDbm - prev.onuRxDbm) >= 2.0;

        const crossedIntoAlert =
          nextBand !== 'normal' &&
          (prevBand === 'normal' ||
            (prevBand === 'weak_loss' && nextBand === 'critical_loss') ||
            worsenedSignificantly);

        if (crossedIntoAlert) {
          const isHighPower = nextBand === 'high_power';
          const isWeak = nextBand === 'weak_loss';
          const bandLabel = isHighPower
            ? 'High Optical Power (> -8 dBm)'
            : isWeak
              ? 'Weak / Rising dB'
              : `High dB Loss (<= ${prefs.highLossThresholdDbm} dBm)`;

          events.push({
            id: `db::onu::${key}::${nextBand}::${Math.round(next.onuRxDbm * 10)}::${nowIso.slice(0, 16)}`,
            type: 'db_high',
            severity: isWeak ? 'warning' : 'critical',
            title: isHighPower
              ? `High Laser dB — ${customerName}`
              : `High dB Alert — ${customerName}`,
            body: `${pppoePrefix}${locText} · Power: ${formatDbm(next.onuRxDbm)} (${bandLabel})`,
            customerName,
            area: matchedCustomer?.area,
            customerId: matchedCustomer?.id,
            pppoeUsername,
            ponPort: next.ponPort,
            tjLabel,
            onuRxDbm: next.onuRxDbm,
            statusLabel: `${formatDbm(next.onuRxDbm)}`,
            timestamp: nowIso,
          });
        }
      }
    }
  }

  // 2. MikroTik PPPoE session transitions (strictly matched portal customers when onlyPortalCustomers is true)
  if (prevSessions.length > 0 && nextSessions.length > 0) {
    const prevByUser = new Map<string, MikrotikSession>();
    for (const s of prevSessions) {
      prevByUser.set(s.username.trim().toLowerCase(), s);
    }
    const nextByUser = new Map<string, MikrotikSession>();
    for (const s of nextSessions) {
      nextByUser.set(s.username.trim().toLowerCase(), s);
    }

    // Check sessions that went offline / crossed offline threshold
    if (prefs.notifyConnectionDown && prefs.linkDownScope !== 'off') {
      if (delayMs === 0) {
        for (const [uKey, prev] of prevByUser.entries()) {
          if (!prev.online) continue;
          const next = nextByUser.get(uKey);
          if (next && next.online) continue;
          if (notifiedUserKeys.has(`down::${uKey}`)) continue;

          const matchedCustomer = findMatchingCustomerForSession(next || prev, customers);
          if (onlyPortalCustomers && !matchedCustomer) continue;
          if (!shouldEmitLinkDown(prefs.linkDownScope, matchedCustomer)) continue;

          const customerName = matchedCustomer?.name || prev.username;
          const tjLabel = formatTjLabel(matchedCustomer?.tjNumber) || undefined;
          const lastLog = next?.lastLog ? ` · ${next.lastLog}` : '';
          const outageKey = buildSessionOutageKey(
            prev.username,
            next?.offlineSince,
            nowIso.slice(0, 16)
          );
          if (alreadyNotifiedOutageKeys?.has(outageKey)) continue;
          const outageStartedAt =
            next?.offlineSince ||
            parseRouterOsTimestampIso(next?.lastLog || matchedCustomer?.lastLogout, resolvedNowMs) ||
            nowIso;

          events.push({
            id: `down::pppoe::${uKey}::${nowIso.slice(0, 16)}`,
            type: 'connection_down',
            severity: 'critical',
            title: `Connection Off — ${customerName}`,
            body: `${prev.username}${tjLabel ? ` · ${tjLabel}` : ''} · PPPoE Disconnected${lastLog}`,
            customerName,
            area: matchedCustomer?.area,
            customerId: matchedCustomer?.id,
            pppoeUsername: prev.username,
            tjLabel,
            outageStartedAt,
            downTime: formatDowntimeDuration(outageStartedAt, undefined, resolvedNowMs) || '0s',
            statusLabel: 'PPPoE Offline',
            timestamp: nowIso,
            outageKey,
          });
        }
      } else {
        // Delayed Link-Down Mode: emit ONLY once continuous offline duration >= delayMs
        for (const [uKey, next] of nextByUser.entries()) {
          if (next.online) continue;
          if (notifiedUserKeys.has(`down::${uKey}`)) continue;

          const matchedCustomer = findMatchingCustomerForSession(next, customers);
          if (onlyPortalCustomers && !matchedCustomer) continue;
          if (!shouldEmitLinkDown(prefs.linkDownScope, matchedCustomer)) continue;

          const offlineMs = getSessionOfflineDurationMs(
            next,
            resolvedNowMs,
            matchedCustomer?.lastLogout
          );
          if (offlineMs === null || offlineMs < delayMs) continue;

          const outageKey = buildSessionOutageKey(next.username, next.offlineSince);
          if (alreadyNotifiedOutageKeys?.has(outageKey)) continue;

          const customerName = matchedCustomer?.name || next.username;
          const tjLabel = formatTjLabel(matchedCustomer?.tjNumber) || undefined;
          const downtimeStr =
            formatDowntimeDuration(
              next.offlineSince,
              next.lastLog || matchedCustomer?.lastLogout,
              resolvedNowMs
            ) || formatOfflineDelayLabel(Math.round(offlineMs / 1000));
          const outageStartedAt =
            next.offlineSince ||
            parseRouterOsTimestampIso(
              next.lastLog || matchedCustomer?.lastLogout,
              resolvedNowMs
            );

          events.push({
            id: `down::delay::${uKey}::${next.offlineSince || nowIso.slice(0, 16)}`,
            type: 'connection_down',
            severity: 'critical',
            title: `Connection Off (${downtimeStr}) — ${customerName}`,
            body: `${next.username}${tjLabel ? ` · ${tjLabel}` : ''} · ${downtimeStr} ধরে অফলাইন`,
            customerName,
            area: matchedCustomer?.area,
            customerId: matchedCustomer?.id,
            pppoeUsername: next.username,
            tjLabel,
            outageStartedAt,
            downTime: downtimeStr,
            statusLabel: `Down ${downtimeStr}`,
            timestamp: nowIso,
            outageKey,
          });
        }
      }
    }

    // Check sessions that came back online
    if (prefs.notifyConnectionOnline) {
      for (const [uKey, next] of nextByUser.entries()) {
        if (!next.online) continue;
        const prev = prevByUser.get(uKey);
        if (!prev || prev.online) continue;
        if (notifiedUserKeys.has(`online::${uKey}`)) continue;

        const matchedCustomer = findMatchingCustomerForSession(next, customers);
        if (onlyPortalCustomers && !matchedCustomer) continue;
        if (
          matchedCustomer &&
          !isCustomerNotificationEnabled(
            prefs.linkDownScope === 'off' ? 'all' : prefs.linkDownScope,
            matchedCustomer
          )
        ) {
          continue;
        }

        // If an offline delay threshold is active, suppress "Back Online" noise for micro-flaps
        // that never lasted long enough to trigger a Link-Down alert
        if (delayMs > 0) {
          const prevOutageKey = buildSessionOutageKey(prev.username, prev.offlineSince);
          const prevOfflineMs = getSessionOfflineDurationMs(
            prev,
            resolvedNowMs,
            matchedCustomer?.lastLogout
          );
          const wasNotified = alreadyNotifiedOutageKeys
            ? alreadyNotifiedOutageKeys.has(prevOutageKey)
            : prevOfflineMs !== null && prevOfflineMs >= delayMs;
          if (!wasNotified) continue;
        }

        const customerName = matchedCustomer?.name || next.username;
        const tjLabel = formatTjLabel(matchedCustomer?.tjNumber) || undefined;
        const ipPart = next.ipAddress ? ` · IP ${next.ipAddress}` : '';
        const outageStartedAt =
          prev.offlineSince ||
          parseRouterOsTimestampIso(
            prev.lastLog || matchedCustomer?.lastLogout,
            resolvedNowMs
          );

        events.push({
          id: `online::pppoe::${uKey}::${nowIso.slice(0, 16)}`,
          type: 'connection_online',
          severity: 'success',
          title: `User Online — ${customerName}`,
          body: `${next.username}${tjLabel ? ` · ${tjLabel}` : ''} · PPPoE Connected${ipPart}`,
          customerName,
          area: matchedCustomer?.area,
          customerId: matchedCustomer?.id,
          pppoeUsername: next.username,
          tjLabel,
          outageStartedAt,
          downTime: outageStartedAt
            ? formatDowntimeDuration(outageStartedAt, undefined, resolvedNowMs)
            : undefined,
          statusLabel: 'PPPoE Online',
          timestamp: nowIso,
        });
      }
    }
  }

  return events;
}

/**
 * Builds snapshot summary events strictly for currently offline portal customers
 * (ignoring any external/unmatched MikroTik router sessions).
 */
export function buildActiveNetworkAlertsList(params: {
  oltOnus?: VsolOnuRecord[];
  mikrotikSessions?: MikrotikSession[];
  customers: Customer[];
  highLossThresholdDbm?: number;
  includeWeakDb?: boolean;
  onlyPortalCustomers?: boolean;
}): NetworkNotificationEvent[] {
  const {
    oltOnus = [],
    mikrotikSessions = [],
    customers,
    highLossThresholdDbm = -28,
    includeWeakDb = false,
    onlyPortalCustomers = true,
  } = params;
  const list: NetworkNotificationEvent[] = [];
  const coveredUsers = new Set<string>();

  for (const onu of oltOnus) {
    const matchedCustomer = findMatchingCustomerForOnu(onu, customers);
    if (onlyPortalCustomers && !matchedCustomer) continue;

    const customerName =
      matchedCustomer?.name || onu.onuName || onu.description || `ONU #${onu.onuId}`;
    const pppoeUsername =
      matchedCustomer?.pppoeUsername || onu.pppoeUsername || matchedCustomer?.custId;
    if (pppoeUsername) coveredUsers.add(pppoeUsername.trim().toLowerCase());
    if (matchedCustomer?.id) coveredUsers.add(`cust::${matchedCustomer.id}`);

    const tjLabel = formatTjLabel(matchedCustomer?.tjNumber || onu.tjNumber) || undefined;
    const locText = [onu.ponPort, tjLabel].filter(Boolean).join(' · ');
    const pppoePrefix = pppoeUsername ? `${pppoeUsername} · ` : '';

    if (onu.status !== 'Online') {
      const reason = formatPowerReason(onu);
      list.push({
        id: `active::down::${onu.id}`,
        type: 'connection_down',
        severity: 'critical',
        title: `Connection Down — ${customerName}`,
        body: `${pppoePrefix}${locText} · ${reason}`,
        customerName,
        area: matchedCustomer?.area,
        customerId: matchedCustomer?.id,
        pppoeUsername,
        ponPort: onu.ponPort,
        tjLabel,
        outageStartedAt: onu.lastUpdatedAt || undefined,
        downTime: onu.lastUpdatedAt
          ? formatDowntimeDuration(onu.lastUpdatedAt)
          : undefined,
        onuRxDbm: onu.onuRxDbm,
        statusLabel: reason,
        timestamp: onu.lastUpdatedAt || new Date().toISOString(),
      });
      continue;
    }

    const dbBand = classifyDbForNotification(
      onu.onuRxDbm,
      highLossThresholdDbm,
      includeWeakDb
    );
    if (dbBand !== 'normal' && onu.onuRxDbm !== null) {
      const isWeak = dbBand === 'weak_loss';
      list.push({
        id: `active::db::${onu.id}`,
        type: 'db_high',
        severity: isWeak ? 'warning' : 'critical',
        title:
          dbBand === 'high_power'
            ? `High Laser dB — ${customerName}`
            : `High dB Alert — ${customerName}`,
        body: `${pppoePrefix}${locText} · Power: ${formatDbm(onu.onuRxDbm)}`,
        customerName,
        area: matchedCustomer?.area,
        customerId: matchedCustomer?.id,
        pppoeUsername,
        ponPort: onu.ponPort,
        tjLabel,
        onuRxDbm: onu.onuRxDbm,
        statusLabel: formatDbm(onu.onuRxDbm),
        timestamp: onu.lastUpdatedAt || new Date().toISOString(),
      });
    }
  }

  for (const session of mikrotikSessions) {
    if (session.online) continue;
    const userKey = session.username.trim().toLowerCase();
    const matchedCustomer = findMatchingCustomerForSession(session, customers);
    if (onlyPortalCustomers && !matchedCustomer) continue;
    if (coveredUsers.has(userKey)) continue;
    if (matchedCustomer && coveredUsers.has(`cust::${matchedCustomer.id}`)) continue;

    coveredUsers.add(userKey);
    if (matchedCustomer) coveredUsers.add(`cust::${matchedCustomer.id}`);

    const customerName = matchedCustomer?.name || session.username;
    const tjLabel = formatTjLabel(matchedCustomer?.tjNumber) || undefined;
    const downtimeText =
      session.downtime ||
      formatDowntimeDuration(session.offlineSince, session.lastLog || matchedCustomer?.lastLogout);
    const statusLabel = downtimeText ? `Down ${downtimeText}` : 'PPPoE Offline';
    const ipPart = session.ipAddress ? ` · IP ${session.ipAddress}` : '';
    const outageStartedAt =
      session.offlineSince ||
      parseRouterOsTimestampIso(
        session.lastLog || matchedCustomer?.lastLogout
      );

    list.push({
      id: `active::mk::${session.id || userKey}`,
      type: 'connection_down',
      severity: 'critical',
      title: `Connection Down — ${customerName}`,
      body: `${session.username}${tjLabel ? ` · ${tjLabel}` : ''}${ipPart} · ${statusLabel}`,
      customerName,
      area: matchedCustomer?.area,
      customerId: matchedCustomer?.id,
      pppoeUsername: session.username,
      tjLabel,
      outageStartedAt,
      downTime: downtimeText,
      statusLabel,
      timestamp: session.offlineSince || session.lastSeenAt || new Date().toISOString(),
    });
  }

  return list;
}

