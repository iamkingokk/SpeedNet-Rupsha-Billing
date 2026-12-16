import type {
  EmployeeNetworkAlertRoute,
  MikrotikSession,
  NetworkNotificationEventItem,
} from '../src/types/portal';
import { stripPppoeRealm } from '../src/utils/network.js';
import type { NetworkNotificationEvent } from '../src/utils/networkNotifications';
import type { PendingNetworkAlertDelivery } from './seedData';

export const GLOBAL_FOLLOWUP_RECIPIENT_ID = '__global__';

export function isUsernameOnlineInMap(
  usernameKey: string,
  sessionOnlineByUsername: Map<string, boolean>
): boolean | undefined {
  const clean = String(usernameKey || '').trim().toLowerCase();
  if (!clean) return undefined;
  if (sessionOnlineByUsername.has(clean)) {
    return sessionOnlineByUsername.get(clean);
  }
  const base = stripPppoeRealm(clean);
  if (base && sessionOnlineByUsername.has(base)) {
    return sessionOnlineByUsername.get(base);
  }
  for (const [k, online] of sessionOnlineByUsername.entries()) {
    if (stripPppoeRealm(k) === base) {
      return online;
    }
  }
  return undefined;
}

export function buildSessionOnlineLookup(
  sessions: Array<Pick<MikrotikSession, 'username' | 'online'>>
): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const session of sessions) {
    const clean = String(session.username || '').trim().toLowerCase();
    if (!clean) continue;
    // Prefer true (online) if multiple entries map to the same user
    const prev = map.get(clean);
    if (prev !== true) map.set(clean, Boolean(session.online));
    const base = stripPppoeRealm(clean);
    if (base && base !== clean) {
      const prevBase = map.get(base);
      if (prevBase !== true) map.set(base, Boolean(session.online));
    }
  }
  return map;
}

export function pruneOnlinePendingDeliveries(
  pending: PendingNetworkAlertDelivery[],
  sessions: Array<Pick<MikrotikSession, 'username' | 'online'>>
): PendingNetworkAlertDelivery[] {
  if (!Array.isArray(pending) || pending.length === 0) return [];
  const onlineLookup = buildSessionOnlineLookup(sessions);
  return pending.filter(
    (delivery) => isUsernameOnlineInMap(delivery.usernameKey, onlineLookup) !== true
  );
}

export function planGlobalStillOfflineFollowup(
  event: NetworkNotificationEvent,
  followupDelaySec: number
): PendingNetworkAlertDelivery | null {
  if (!Number.isFinite(followupDelaySec) || followupDelaySec <= 0) return null;
  const usernameKey = String(event.pppoeUsername || '').trim().toLowerCase();
  const outageStartMs = Date.parse(event.outageStartedAt || event.timestamp);
  if (!usernameKey || !Number.isFinite(outageStartMs)) return null;

  const eventSnapshot: NetworkNotificationEventItem = event;
  return {
    id: `${event.id}::${GLOBAL_FOLLOWUP_RECIPIENT_ID}::followup`,
    employeeId: GLOBAL_FOLLOWUP_RECIPIENT_ID,
    phase: 'followup',
    dueAt: new Date(outageStartMs + followupDelaySec * 1000).toISOString(),
    usernameKey,
    event: { ...eventSnapshot, messageTemplate: 'connection_still_offline' },
  };
}

export function planPendingNetworkAlertDeliveries(
  event: NetworkNotificationEvent,
  routes: EmployeeNetworkAlertRoute[],
  followupDelaySec: number
): PendingNetworkAlertDelivery[] {
  const usernameKey = String(event.pppoeUsername || '').trim().toLowerCase();
  const outageStartMs = Date.parse(event.outageStartedAt || event.timestamp);
  if (!usernameKey || !Number.isFinite(outageStartMs)) return [];

  const eventSnapshot: NetworkNotificationEventItem = event;
  const pending: PendingNetworkAlertDelivery[] = [];
  for (const route of routes) {
    if (route.delaySec > 0) {
      pending.push({
        id: `${event.id}::${route.employeeId}::initial`,
        employeeId: route.employeeId,
        phase: 'initial',
        dueAt: new Date(outageStartMs + route.delaySec * 1000).toISOString(),
        usernameKey,
        event: eventSnapshot,
      });
    }
    if (followupDelaySec > route.delaySec) {
      pending.push({
        id: `${event.id}::${route.employeeId}::followup`,
        employeeId: route.employeeId,
        phase: 'followup',
        dueAt: new Date(outageStartMs + followupDelaySec * 1000).toISOString(),
        usernameKey,
        event: { ...eventSnapshot, messageTemplate: 'connection_still_offline' },
      });
    }
  }
  return pending;
}

export function partitionDueNetworkAlertDeliveries(
  pending: PendingNetworkAlertDelivery[],
  routes: EmployeeNetworkAlertRoute[],
  sessionOnlineByUsername: Map<string, boolean>,
  followupEnabled: boolean,
  nowMs: number,
  options?: { employeeRoutingEnabled?: boolean }
): {
  due: PendingNetworkAlertDelivery[];
  remaining: PendingNetworkAlertDelivery[];
} {
  const routeIds = new Set(routes.map((route) => route.employeeId));
  const employeeRoutingEnabled = options?.employeeRoutingEnabled ?? true;
  const due: PendingNetworkAlertDelivery[] = [];
  const remaining: PendingNetworkAlertDelivery[] = [];

  for (const delivery of pending) {
    const isGlobal = delivery.employeeId === GLOBAL_FOLLOWUP_RECIPIENT_ID;
    if (delivery.phase === 'followup' && !followupEnabled) {
      continue;
    }
    if (!isGlobal && (!employeeRoutingEnabled || !routeIds.has(delivery.employeeId))) {
      continue;
    }
    const isOnline = isUsernameOnlineInMap(delivery.usernameKey, sessionOnlineByUsername);
    if (isOnline === true) continue;
    if (isOnline === undefined || Date.parse(delivery.dueAt) > nowMs) {
      remaining.push(delivery);
      continue;
    }
    due.push(delivery);
  }
  return { due, remaining };
}
