import type {
  AdminBroadcastRecord,
  AutoPushConfig,
  Customer,
  EmployeeRole,
  LinkDownAlertScope,
  MikrotikSession,
  NotificationAlertKind,
  NotificationChannelPrefs,
  NotificationMessageTemplates,
  PonGroup,
  PonTjBox,
  TimeOfDayPeriodConfig,
  TimeOfDayPeriodId,
} from '../types/portal';
import {
  findMatchingCustomerForSession,
  formatDowntimeDuration,
  parseRouterOsTimestampIso,
} from './network.js';
import { resolveCoreColorInfo } from './networkTopology.js';
import { formatTjLabel, resolveCustomerPonId } from './pon.js';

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
  notifyAdminNotice?: boolean;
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
  notifyAdminNotice: true,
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

export const MANAGED_NOTIFICATION_ROLES: readonly EmployeeRole[] = [
  'Admin',
  'Support',
  'Accounts',
  'Collector',
  'Custom',
];

export const DEFAULT_NOTIFICATION_CHANNEL_PREFS: NotificationChannelPrefs = {
  offlineAlert: true,
  stillOfflineReminder: true,
  onlineAlert: true,
  adminNotice: true,
};

export const DEFAULT_ROLE_NOTIFICATION_RULES: Record<EmployeeRole, NotificationChannelPrefs> = {
  Admin: { ...DEFAULT_NOTIFICATION_CHANNEL_PREFS },
  Support: { ...DEFAULT_NOTIFICATION_CHANNEL_PREFS },
  Accounts: { ...DEFAULT_NOTIFICATION_CHANNEL_PREFS },
  Collector: { ...DEFAULT_NOTIFICATION_CHANNEL_PREFS },
  Custom: { ...DEFAULT_NOTIFICATION_CHANNEL_PREFS },
};

export function normalizeNotificationChannelPrefs(
  input: unknown,
  fallback: NotificationChannelPrefs = DEFAULT_NOTIFICATION_CHANNEL_PREFS
): NotificationChannelPrefs {
  const src = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  return {
    offlineAlert:
      typeof src.offlineAlert === 'boolean' ? src.offlineAlert : fallback.offlineAlert,
    stillOfflineReminder:
      typeof src.stillOfflineReminder === 'boolean'
        ? src.stillOfflineReminder
        : fallback.stillOfflineReminder,
    onlineAlert: typeof src.onlineAlert === 'boolean' ? src.onlineAlert : fallback.onlineAlert,
    adminNotice: typeof src.adminNotice === 'boolean' ? src.adminNotice : fallback.adminNotice,
  };
}

export function normalizeRoleNotificationRules(
  input: unknown
): Record<EmployeeRole, NotificationChannelPrefs> {
  const src = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const result = {} as Record<EmployeeRole, NotificationChannelPrefs>;
  for (const role of MANAGED_NOTIFICATION_ROLES) {
    result[role] = normalizeNotificationChannelPrefs(
      src[role],
      DEFAULT_ROLE_NOTIFICATION_RULES[role]
    );
  }
  return result;
}

export function normalizeEmployeeNotificationRules(
  input: unknown,
  allowedEmployeeIds?: ReadonlySet<string>
): Record<string, NotificationChannelPrefs> {
  if (!input || typeof input !== 'object') return {};
  const src = input as Record<string, unknown>;
  const result: Record<string, NotificationChannelPrefs> = {};
  for (const [rawId, rawVal] of Object.entries(src)) {
    const id = String(rawId || '').trim();
    if (!id) continue;
    if (allowedEmployeeIds && !allowedEmployeeIds.has(id)) continue;
    if (!rawVal || typeof rawVal !== 'object') continue;
    result[id] = normalizeNotificationChannelPrefs(rawVal);
  }
  return result;
}

export function resolveEmployeeNotificationChannels(
  employee: { id: string; role: EmployeeRole } | null | undefined,
  config?: Pick<AutoPushConfig, 'roleNotificationRules' | 'employeeNotificationRules'>
): NotificationChannelPrefs {
  if (!employee) return { ...DEFAULT_NOTIFICATION_CHANNEL_PREFS };
  const roleRules = normalizeRoleNotificationRules(config?.roleNotificationRules);
  const roleDefault = roleRules[employee.role] || DEFAULT_NOTIFICATION_CHANNEL_PREFS;
  const customOverride = config?.employeeNotificationRules?.[employee.id];
  if (customOverride && typeof customOverride === 'object') {
    return normalizeNotificationChannelPrefs(customOverride, roleDefault);
  }
  return roleDefault;
}

export function isNotificationKindAllowedForEmployee(
  employee:
    | { id: string; role: EmployeeRole; active?: boolean; permissions?: { notifications?: boolean } }
    | null
    | undefined,
  kind: NotificationAlertKind,
  config?: Pick<
    AutoPushConfig,
    | 'notifyConnectionDown'
    | 'notifyConnectionOnline'
    | 'notifyAdminNotice'
    | 'roleNotificationRules'
    | 'employeeNotificationRules'
  >
): boolean {
  if (!employee) return true;
  if (employee.active === false) return false;
  if (employee.role !== 'Admin' && employee.permissions && employee.permissions.notifications === false) {
    return false;
  }
  if (kind === 'admin_notice' && config?.notifyAdminNotice === false) return false;
  if ((kind === 'offline' || kind === 'still_offline') && config?.notifyConnectionDown === false) {
    return false;
  }
  if (kind === 'online' && config?.notifyConnectionOnline === false) return false;

  const channels = resolveEmployeeNotificationChannels(employee, config);
  if (kind === 'offline') return channels.offlineAlert;
  if (kind === 'still_offline') return channels.stillOfflineReminder;
  if (kind === 'online') return channels.onlineAlert;
  return channels.adminNotice;
}

export function resolveNetworkEventNotificationKind(
  ev: Pick<NetworkNotificationEvent, 'type' | 'messageTemplate'>
): NotificationAlertKind {
  if (ev.type === 'admin_broadcast') return 'admin_notice';
  if (ev.type === 'connection_online') return 'online';
  if (ev.messageTemplate === 'connection_still_offline') return 'still_offline';
  return 'offline';
}

export function resolveBroadcastNotificationKind(
  bc: Pick<AdminBroadcastRecord, 'id' | 'sentById' | 'sentByName' | 'title' | 'priority'>
): NotificationAlertKind {
  if (bc.sentById !== 'system-auto') return 'admin_notice';
  const idLower = String(bc.id || '').toLowerCase();
  const titleLower = String(bc.title || '').toLowerCase();
  const senderLower = String(bc.sentByName || '').toLowerCase();
  if (
    idLower.includes('followup') ||
    senderLower.includes('still offline') ||
    titleLower.includes('still offline')
  ) {
    return 'still_offline';
  }
  if (titleLower.includes('online') && !titleLower.includes('offline')) {
    return 'online';
  }
  return 'offline';
}

export function formatFiberCoreLabel(colorValue?: string | null): string | undefined {
  const raw = String(colorValue || '').trim();
  if (!raw) return undefined;
  const info = resolveCoreColorInfo(raw);
  if (!info) return raw;
  return info.index > 0 ? `${info.shortLabel} · ${info.name}` : info.name;
}

export function resolveCustomerFiberCoreDetails(
  customer: Customer | undefined,
  tjBoxes?: PonTjBox[],
  pons?: PonGroup[]
): {
  ponPort?: string;
  tjLabel?: string;
  fiberCoreColor?: string;
  tjCoreColor?: string;
  splitterPort?: number;
} {
  if (!customer) return {};
  const tjLabel = formatTjLabel(customer.tjNumber) || undefined;
  const resolvedPonId =
    customer.ponId ||
    (pons && pons.length > 0
      ? resolveCustomerPonId(customer, pons, [], tjBoxes || []) || undefined
      : undefined);
  const matchedPon = resolvedPonId && pons ? pons.find((p) => p.id === resolvedPonId) : undefined;
  const ponPort = matchedPon?.name || undefined;

  let matchedTj: PonTjBox | undefined;
  if (tjLabel && Array.isArray(tjBoxes) && tjBoxes.length > 0) {
    const normalizedTarget = tjLabel.toLowerCase();
    matchedTj =
      (resolvedPonId
        ? tjBoxes.find(
            (tj) =>
              tj.ponId === resolvedPonId &&
              (formatTjLabel(tj.name) || tj.name.trim()).toLowerCase() === normalizedTarget
          )
        : undefined) ||
      tjBoxes.find(
        (tj) => (formatTjLabel(tj.name) || tj.name.trim()).toLowerCase() === normalizedTarget
      );
  }

  const tjCoreColor = formatFiberCoreLabel(matchedTj?.coreColor);
  const fiberCoreColor = formatFiberCoreLabel(customer.fiberCoreColor);
  const splitterPort =
    typeof customer.splitterPort === 'number' &&
    Number.isInteger(customer.splitterPort) &&
    customer.splitterPort > 0
      ? customer.splitterPort
      : undefined;

  return {
    ...(ponPort ? { ponPort } : {}),
    ...(tjLabel ? { tjLabel } : {}),
    ...(fiberCoreColor ? { fiberCoreColor } : {}),
    ...(tjCoreColor ? { tjCoreColor } : {}),
    ...(splitterPort ? { splitterPort } : {}),
  };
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
  fiberCoreColor?: string;
  tjCoreColor?: string;
  splitterPort?: number;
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
    body: 'Username: {pppoeUsername}\nStatus: {status}\nDown since: {downSince}\nDown time: {downTime}\nTJ: {tj}\nCore: {core}\nArea: {area}\nPON: {ponPort}',
  },
  connection_online: {
    title: 'Back Online — {customerName}',
    body: 'বন্ধ হওয়ার {downTimeBn} পর অনলাইনে ফিরেছে\nবন্ধ হয়েছিলো {downSince}, {tjDetail} · {area}',
  },
  connection_still_offline: {
    title: '⚠️ Still Offline — {customerName}',
    body: '{customerName} এখনো অনলাইনে আসেনি · {downTimeBn} ধরে বন্ধ\nবন্ধ হয়েছিলো {downSince}, {tjDetail} · {area}',
  },
};

const LEGACY_DEFAULT_DOWN_BODIES = new Set([
  'Username: {pppoeUsername}\nStatus: {status}\nDown since: {downSince}\nDown time: {downTime}\nTJ: {tj}\nArea: {area}\nPON: {ponPort}',
  'Username: {pppoeUsername}\nStatus: {status}\nDown since: {downSince}\nDown time: {downTime}\nTJ: {tjDetail}\nArea: {area}\nPON: {ponPort}',
]);

const LEGACY_DEFAULT_ONLINE_TITLES = new Set([
  '✅ Back Online — {customerName}',
]);

const LEGACY_DEFAULT_ONLINE_BODIES = new Set([
  'Username: {pppoeUsername}\nStatus: {status}\nDown time: {downTime}\nTJ: {tj}\nArea: {area}\nPON: {ponPort}',
  'Username: {pppoeUsername}\nStatus: {status}\nDown since: {downSince}\nDown time: {downTime}\nBack online at: {timestamp}\nTJ: {tj}\nArea: {area}\nPON: {ponPort}',
  'বন্ধ হওয়ার {downTime} পর অনলাইনে ফিরেছে · বন্ধ হয়েছিল {downSince}\n{tj} · {area}',
  'বন্ধ হওয়ার {downTimeBn} পর অনলাইনে ফিরেছে\nবন্ধ হয়েছিলো {downSince}, {tj} · {area}',
]);

const LEGACY_DEFAULT_STILL_OFFLINE_BODIES = new Set([
  '{customerName} এখনো অনলাইনে আসেনি · {downTimeBn} ধরে বন্ধ\nবন্ধ হয়েছিলো {downSince}, {tj} · {area}',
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
    const isLegacyBody =
      typeof raw.body === 'string' &&
      ((key === 'connection_down' && LEGACY_DEFAULT_DOWN_BODIES.has(raw.body)) ||
        (key === 'connection_online' && LEGACY_DEFAULT_ONLINE_BODIES.has(raw.body)) ||
        (key === 'connection_still_offline' && LEGACY_DEFAULT_STILL_OFFLINE_BODIES.has(raw.body)));
    const storedBody = isLegacyBody ? fallback.body : raw.body;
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

export const DEFAULT_TIME_OF_DAY_PERIODS: TimeOfDayPeriodConfig[] = [
  { id: 'sokal', label: 'সকাল', startHour: 4, endHour: 11 },
  { id: 'dupur', label: 'দুপুর', startHour: 12, endHour: 15 },
  { id: 'sondha', label: 'সন্ধ্যা', startHour: 16, endHour: 18 },
  { id: 'raat', label: 'রাত', startHour: 19, endHour: 23 },
  { id: 'moddhorat', label: 'মধ্যরাত', startHour: 0, endHour: 3 },
];

const VALID_PERIOD_IDS = new Set<TimeOfDayPeriodId>([
  'sokal',
  'dupur',
  'sondha',
  'raat',
  'moddhorat',
]);

function clampHour24(raw: unknown, fallback: number): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 23) return fallback;
  return n;
}

export function normalizeTimeOfDayPeriods(input?: unknown): TimeOfDayPeriodConfig[] {
  const incoming = Array.isArray(input) ? input : [];
  const byId = new Map<TimeOfDayPeriodId, TimeOfDayPeriodConfig>();
  for (const item of incoming) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const id = String(raw.id || '').trim() as TimeOfDayPeriodId;
    if (!VALID_PERIOD_IDS.has(id)) continue;
    const fallback = DEFAULT_TIME_OF_DAY_PERIODS.find((p) => p.id === id)!;
    const label = String(raw.label ?? '').trim().slice(0, 32) || fallback.label;
    const startHour = clampHour24(raw.startHour, fallback.startHour);
    const endHour = clampHour24(raw.endHour, fallback.endHour);
    byId.set(id, { id, label, startHour, endHour });
  }
  return DEFAULT_TIME_OF_DAY_PERIODS.map((def) => byId.get(def.id) || { ...def });
}

export function isHourInPeriod(hour24: number, startHour: number, endHour: number): boolean {
  const h = ((Math.floor(hour24) % 24) + 24) % 24;
  if (startHour <= endHour) {
    return h >= startHour && h <= endHour;
  }
  // Wrap-around window (e.g. 22:00 - 03:59)
  return h >= startHour || h <= endHour;
}

export function resolveTimeOfDayLabel(
  hour24: number,
  periods?: TimeOfDayPeriodConfig[]
): string {
  const normalized = normalizeTimeOfDayPeriods(periods);
  for (const p of normalized) {
    if (isHourInPeriod(hour24, p.startHour, p.endHour)) {
      return p.label;
    }
  }
  // Fallback to default schedule if custom hours have a gap
  for (const p of DEFAULT_TIME_OF_DAY_PERIODS) {
    if (isHourInPeriod(hour24, p.startHour, p.endHour)) {
      return p.label;
    }
  }
  return 'সকাল';
}

export function formatTimePeriodRangeDisplay(startHour: number, endHour: number): string {
  const fmt = (h: number, minute: string) => {
    const h12 = h % 12 || 12;
    const mer = h < 12 ? 'AM' : 'PM';
    return `${h12}:${minute} ${mer}`;
  };
  return `${fmt(startHour, '00')} – ${fmt(endHour, '59')}`;
}

export function formatDhakaDateTime(
  value?: string,
  periods?: TimeOfDayPeriodConfig[]
): string {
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
  const hour24 = Number(getPart('hour')) % 24;
  const hour12 = hour24 % 12 || 12;
  const meridiem = hour24 < 12 ? 'am' : 'pm';
  const bengaliDayPart = resolveTimeOfDayLabel(hour24, periods);
  return `${getPart('day')}-${getPart('month')}-${getPart('year')}, ${hour12}.${getPart('minute')}${meridiem} ${bengaliDayPart}`;
}

export function getDhakaTimePeriodLabel(
  value?: string,
  periods?: TimeOfDayPeriodConfig[]
): string {
  if (!value) return '—';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(timestamp);
  const hourStr = parts.find((part) => part.type === 'hour')?.value;
  if (hourStr === undefined) return '—';
  return resolveTimeOfDayLabel(Number(hourStr) % 24, periods);
}

export function formatNetworkNotificationEvent(
  event: NetworkNotificationEvent,
  templates?: NotificationMessageTemplates,
  nowMs = Date.now(),
  timePeriods?: TimeOfDayPeriodConfig[]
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
  const stripCorePrefix = (raw?: string): string => {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    const stripped = clean.replace(/^C\d+\s*[·:\-]\s*/i, '').trim();
    return stripped || clean;
  };
  const dropCoreText = event.fiberCoreColor
    ? `${event.fiberCoreColor}${event.splitterPort ? ` · P${event.splitterPort}` : ''}`
    : '';
  const tjCoreText = event.tjCoreColor || '';
  const tjCoreName = stripCorePrefix(tjCoreText);
  const dropCoreName = stripCorePrefix(event.fiberCoreColor);
  const coreSimple =
    tjCoreName && dropCoreName
      ? tjCoreName.toLowerCase() === dropCoreName.toLowerCase()
        ? tjCoreName
        : `${tjCoreName} (Drop: ${dropCoreName}${event.splitterPort ? ` · P${event.splitterPort}` : ''})`
      : tjCoreName ||
        (dropCoreName
          ? `${dropCoreName}${event.splitterPort ? ` · P${event.splitterPort}` : ''}`
          : '') ||
        '—';
  const coreDetailParts: string[] = [];
  if (tjCoreName) coreDetailParts.push(`Core: ${tjCoreName}`);
  if (dropCoreName && dropCoreName.toLowerCase() !== tjCoreName.toLowerCase()) {
    coreDetailParts.push(
      `Drop: ${dropCoreName}${event.splitterPort ? ` · P${event.splitterPort}` : ''}`
    );
  } else if (!tjCoreName && event.splitterPort) {
    coreDetailParts.push(`Port ${event.splitterPort}`);
  }
  const coreSummary = coreDetailParts.join(' · ');
  const tjDetail =
    event.tjLabel && coreSummary
      ? `${event.tjLabel} (${coreSummary})`
      : event.tjLabel || coreSummary || '—';

  const values: Record<string, string> = {
    customerName: event.customerName || '—',
    customerId: event.customerId || '—',
    pppoeUsername: event.pppoeUsername || '—',
    ponPort: event.ponPort || '—',
    tj: event.tjLabel || '—',
    core: coreSimple,
    tjDetail,
    tjCoreColor: tjCoreText || '—',
    coreColor: dropCoreText || '—',
    tjCoreInfo: coreSummary || '—',
    splitterPort: event.splitterPort ? `Port ${event.splitterPort}` : '—',
    area: event.area || '—',
    status: event.statusLabel || '—',
    downSince: formatDhakaDateTime(outageStartedAt, timePeriods),
    downSincePeriod: getDhakaTimePeriodLabel(outageStartedAt, timePeriods),
    downTime: compactDownTime || '—',
    downTimeBn: bengaliDownTime || '—',
    timestamp: formatDhakaDateTime(event.timestamp, timePeriods),
    timePeriod: getDhakaTimePeriodLabel(event.timestamp, timePeriods),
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
 * Compares previous vs next MikroTik PPPoE snapshots to emit
 * deduplicated real-time notification events strictly for portal customers:
 *  - Connection Down (respecting linkDownScope, per-customer toggle/mute, and offlineNotifyDelaySec)
 *  - Back Online (PPPoE Connected)
 */
export function detectNetworkTransitionEvents(params: {
  prevSessions: MikrotikSession[];
  nextSessions: MikrotikSession[];
  customers: Customer[];
  tjBoxes?: PonTjBox[];
  pons?: PonGroup[];
  prefs?: Partial<NetworkNotificationPrefs>;
  nowIso?: string;
  nowMs?: number;
  alreadyNotifiedOutageKeys?: ReadonlySet<string>;
  onlyPortalCustomers?: boolean;
}): NetworkNotificationEvent[] {
  const {
    prevSessions,
    nextSessions,
    customers,
    tjBoxes,
    pons,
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

  // MikroTik PPPoE session transitions (strictly matched portal customers when onlyPortalCustomers is true)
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
          const fiber = resolveCustomerFiberCoreDetails(matchedCustomer, tjBoxes, pons);
          const tjLabel = fiber.tjLabel;
          const coreHint = [
            fiber.tjCoreColor ? `TJ Core: ${fiber.tjCoreColor}` : null,
            fiber.fiberCoreColor ? `Drop: ${fiber.fiberCoreColor}` : null,
          ]
            .filter(Boolean)
            .join(' · ');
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
            body: `${prev.username}${tjLabel ? ` · ${tjLabel}` : ''}${coreHint ? ` (${coreHint})` : ''} · PPPoE Disconnected${lastLog}`,
            customerName,
            area: matchedCustomer?.area,
            customerId: matchedCustomer?.id,
            pppoeUsername: prev.username,
            ponPort: fiber.ponPort,
            tjLabel,
            fiberCoreColor: fiber.fiberCoreColor,
            tjCoreColor: fiber.tjCoreColor,
            splitterPort: fiber.splitterPort,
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
          const fiber = resolveCustomerFiberCoreDetails(matchedCustomer, tjBoxes, pons);
          const tjLabel = fiber.tjLabel;
          const coreHint = [
            fiber.tjCoreColor ? `TJ Core: ${fiber.tjCoreColor}` : null,
            fiber.fiberCoreColor ? `Drop: ${fiber.fiberCoreColor}` : null,
          ]
            .filter(Boolean)
            .join(' · ');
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
            body: `${next.username}${tjLabel ? ` · ${tjLabel}` : ''}${coreHint ? ` (${coreHint})` : ''} · ${downtimeStr} ধরে অফলাইন`,
            customerName,
            area: matchedCustomer?.area,
            customerId: matchedCustomer?.id,
            pppoeUsername: next.username,
            ponPort: fiber.ponPort,
            tjLabel,
            fiberCoreColor: fiber.fiberCoreColor,
            tjCoreColor: fiber.tjCoreColor,
            splitterPort: fiber.splitterPort,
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
        const fiber = resolveCustomerFiberCoreDetails(matchedCustomer, tjBoxes, pons);
        const tjLabel = fiber.tjLabel;
        const coreHint = [
          fiber.tjCoreColor ? `TJ Core: ${fiber.tjCoreColor}` : null,
          fiber.fiberCoreColor ? `Drop: ${fiber.fiberCoreColor}` : null,
        ]
          .filter(Boolean)
          .join(' · ');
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
          body: `${next.username}${tjLabel ? ` · ${tjLabel}` : ''}${coreHint ? ` (${coreHint})` : ''} · PPPoE Connected${ipPart}`,
          customerName,
          area: matchedCustomer?.area,
          customerId: matchedCustomer?.id,
          pppoeUsername: next.username,
          ponPort: fiber.ponPort,
          tjLabel,
          fiberCoreColor: fiber.fiberCoreColor,
          tjCoreColor: fiber.tjCoreColor,
          splitterPort: fiber.splitterPort,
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
  mikrotikSessions?: MikrotikSession[];
  customers: Customer[];
  tjBoxes?: PonTjBox[];
  pons?: PonGroup[];
  highLossThresholdDbm?: number;
  includeWeakDb?: boolean;
  onlyPortalCustomers?: boolean;
}): NetworkNotificationEvent[] {
  const {
    mikrotikSessions = [],
    customers,
    tjBoxes,
    pons,
    onlyPortalCustomers = true,
  } = params;
  const list: NetworkNotificationEvent[] = [];
  const coveredUsers = new Set<string>();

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
    const fiber = resolveCustomerFiberCoreDetails(matchedCustomer, tjBoxes, pons);
    const tjLabel = fiber.tjLabel;
    const coreHint = [
      fiber.tjCoreColor ? `TJ Core: ${fiber.tjCoreColor}` : null,
      fiber.fiberCoreColor ? `Drop: ${fiber.fiberCoreColor}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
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
      body: `${session.username}${tjLabel ? ` · ${tjLabel}` : ''}${coreHint ? ` (${coreHint})` : ''}${ipPart} · ${statusLabel}`,
      customerName,
      area: matchedCustomer?.area,
      customerId: matchedCustomer?.id,
      pppoeUsername: session.username,
      ponPort: fiber.ponPort,
      tjLabel,
      fiberCoreColor: fiber.fiberCoreColor,
      tjCoreColor: fiber.tjCoreColor,
      splitterPort: fiber.splitterPort,
      outageStartedAt,
      downTime: downtimeText,
      statusLabel,
      timestamp: session.offlineSince || session.lastSeenAt || new Date().toISOString(),
    });
  }

  return list;
}

