import assert from 'node:assert/strict';
import test from 'node:test';
import type { EmployeeNetworkAlertRoute } from '../src/types/portal';
import type { NetworkNotificationEvent } from '../src/utils/networkNotifications';
import {
  buildSessionOnlineLookup,
  GLOBAL_FOLLOWUP_RECIPIENT_ID,
  partitionDueNetworkAlertDeliveries,
  planGlobalStillOfflineFollowup,
  planPendingNetworkAlertDeliveries,
  pruneOnlinePendingDeliveries,
} from './networkAlertRouting';

const downEvent: NetworkNotificationEvent = {
  id: 'down::pppoe::rahim::2026-12-14T16:30',
  type: 'connection_down',
  severity: 'critical',
  title: 'Link down',
  body: 'Offline',
  customerName: 'Rahim Uddin',
  pppoeUsername: 'rahim15000@sp',
  outageStartedAt: '2026-12-14T16:30:00.000Z',
  statusLabel: 'PPPoE Offline',
  timestamp: '2026-12-14T16:30:00.000Z',
};

const routes: EmployeeNetworkAlertRoute[] = [
  { employeeId: 'tech-1', delaySec: 600 },
  { employeeId: 'tech-2', delaySec: 0 },
];

test('plans per-employee first alert and one outage-relative still-offline follow-up', () => {
  const pending = planPendingNetworkAlertDeliveries(downEvent, routes, 1800);

  assert.equal(pending.length, 3);
  assert.equal(pending[0]?.employeeId, 'tech-1');
  assert.equal(pending[0]?.phase, 'initial');
  assert.equal(pending[0]?.dueAt, '2026-12-14T16:40:00.000Z');
  assert.equal(pending[1]?.phase, 'followup');
  assert.equal(pending[1]?.dueAt, '2026-12-14T17:00:00.000Z');
  assert.equal(pending[1]?.event.messageTemplate, 'connection_still_offline');
  assert.equal(pending[2]?.employeeId, 'tech-2');
  assert.equal(pending[2]?.phase, 'followup');
});

test('does not deliver scheduled alerts before due time or after recovery', () => {
  const pending = planPendingNetworkAlertDeliveries(downEvent, routes, 1800);
  const waiting = partitionDueNetworkAlertDeliveries(
    pending,
    routes,
    new Map([['rahim15000@sp', false]]),
    true,
    Date.parse('2026-12-14T16:39:59.000Z')
  );
  assert.equal(waiting.due.length, 0);
  assert.equal(waiting.remaining.length, 3);

  const due = partitionDueNetworkAlertDeliveries(
    pending,
    routes,
    new Map([['rahim15000@sp', false]]),
    true,
    Date.parse('2026-12-14T16:40:00.000Z')
  );
  assert.equal(due.due.length, 1);
  assert.equal(due.due[0]?.phase, 'initial');

  const recovered = partitionDueNetworkAlertDeliveries(
    pending,
    routes,
    new Map([['rahim15000@sp', true]]),
    true,
    Date.parse('2026-12-14T17:30:00.000Z')
  );
  assert.equal(recovered.due.length, 0);
  assert.equal(recovered.remaining.length, 0);
});

test('global still-offline 2nd reminder fires for Web & Discord even when employee routing is off', () => {
  const globalDelivery = planGlobalStillOfflineFollowup(downEvent, 900);
  assert.ok(globalDelivery);
  assert.equal(globalDelivery.employeeId, GLOBAL_FOLLOWUP_RECIPIENT_ID);
  assert.equal(globalDelivery.dueAt, '2026-12-14T16:45:00.000Z');
  assert.equal(globalDelivery.event.messageTemplate, 'connection_still_offline');

  const before = partitionDueNetworkAlertDeliveries(
    [globalDelivery],
    [],
    new Map([['rahim15000@sp', false]]),
    true,
    Date.parse('2026-12-14T16:44:59.000Z'),
    { employeeRoutingEnabled: false }
  );
  assert.equal(before.due.length, 0);
  assert.equal(before.remaining.length, 1);

  const due = partitionDueNetworkAlertDeliveries(
    [globalDelivery],
    [],
    new Map([['rahim15000@sp', false]]),
    true,
    Date.parse('2026-12-14T16:45:00.000Z'),
    { employeeRoutingEnabled: false }
  );
  assert.equal(due.due.length, 1);
  assert.equal(due.due[0]?.employeeId, GLOBAL_FOLLOWUP_RECIPIENT_ID);

  // If user comes back online (even with realm stripped), 2nd reminder is cancelled and NEVER fires
  const onlineLookup = buildSessionOnlineLookup([{ username: 'rahim15000', online: true }]);
  const cancelledAfterRecovery = partitionDueNetworkAlertDeliveries(
    [globalDelivery],
    [],
    onlineLookup,
    true,
    Date.parse('2026-12-14T16:45:00.000Z'),
    { employeeRoutingEnabled: false }
  );
  assert.equal(cancelledAfterRecovery.due.length, 0);
  assert.equal(cancelledAfterRecovery.remaining.length, 0);

  const pruned = pruneOnlinePendingDeliveries(
    [globalDelivery],
    [{ username: 'rahim15000', online: true }]
  );
  assert.equal(pruned.length, 0);
});
