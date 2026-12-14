import type { EmployeeNetworkAlertRoute, NetworkNotificationEventItem } from '../src/types/portal';
import type { NetworkNotificationEvent } from '../src/utils/networkNotifications';
import type { PendingNetworkAlertDelivery } from './seedData';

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
  nowMs: number
): {
  due: PendingNetworkAlertDelivery[];
  remaining: PendingNetworkAlertDelivery[];
} {
  const routeIds = new Set(routes.map((route) => route.employeeId));
  const due: PendingNetworkAlertDelivery[] = [];
  const remaining: PendingNetworkAlertDelivery[] = [];

  for (const delivery of pending) {
    if (!routeIds.has(delivery.employeeId) || (delivery.phase === 'followup' && !followupEnabled)) {
      continue;
    }
    const isOnline = sessionOnlineByUsername.get(delivery.usernameKey);
    if (isOnline === true) continue;
    if (isOnline === undefined || Date.parse(delivery.dueAt) > nowMs) {
      remaining.push(delivery);
      continue;
    }
    due.push(delivery);
  }
  return { due, remaining };
}
