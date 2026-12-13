import assert from 'node:assert/strict';
import test from 'node:test';
import type { Customer, MikrotikSession, VsolOnuRecord } from '../types/portal';
import {
  buildActiveNetworkAlertsList,
  classifyDbForNotification,
  detectNetworkTransitionEvents,
  shouldEmitLinkDown,
} from './networkNotifications';

const sampleCustomers: Customer[] = [
  {
    id: 'c1',
    custId: '15000',
    name: 'Abu Bakkar',
    mobile: '01914106656',
    packageName: '50 Mbps',
    netBill: 800,
    balance: 0,
    expDate: '2026-12-30',
    status: 'Active',
    tjNumber: 'TJ-01',
    pppoeUsername: 'bakkar15000@sp',
    onuMac: 'E0:67:B3:11:22:33',
    linkDownSmsEnabled: true,
    updatedAt: '2026-12-09T00:00:00Z',
  },
  {
    id: 'c2',
    custId: '15012',
    name: 'Karim Mia',
    mobile: '01711000012',
    packageName: '30 Mbps',
    netBill: 600,
    balance: 0,
    expDate: '2026-12-30',
    status: 'Active',
    tjNumber: 'TJ-02',
    pppoeUsername: 'karim15012@sp',
    onuMac: 'B4:A5:AC:44:55:66',
    linkDownSmsEnabled: false,
    updatedAt: '2026-12-09T00:00:00Z',
  },
];

test('classifyDbForNotification detects high laser (> -8 dBm), high attenuation (<= -28 dBm), and optional weak dB', () => {
  assert.equal(classifyDbForNotification(-19.5, -28, false), 'normal');
  assert.equal(classifyDbForNotification(-6.2, -28, false), 'high_power');
  assert.equal(classifyDbForNotification(-28.5, -28, false), 'critical_loss');
  assert.equal(classifyDbForNotification(-26.0, -28, false), 'normal');
  assert.equal(classifyDbForNotification(-26.0, -28, true), 'weak_loss');
});

test('detectNetworkTransitionEvents emits Connection Down, Back Online, and High dB notifications without duplicate PPPoE spam', () => {
  const prevOnus: VsolOnuRecord[] = [
    {
      id: 'onu-1',
      ponPort: 'EPON0/1',
      onuId: '1',
      macOrSn: 'E0:67:B3:11:22:33',
      status: 'Online',
      onuRxDbm: -19.5,
      oltRxDbm: -21.0,
      distanceMeters: 420,
      tjNumber: 'TJ-01',
      pppoeUsername: 'bakkar15000@sp',
    },
    {
      id: 'onu-2',
      ponPort: 'EPON0/1',
      onuId: '2',
      macOrSn: 'B4:A5:AC:44:55:66',
      status: 'LOS',
      onuRxDbm: -32.0,
      oltRxDbm: null,
      distanceMeters: 680,
      tjNumber: 'TJ-02',
      pppoeUsername: 'karim15012@sp',
    },
    {
      id: 'onu-unmanaged',
      ponPort: 'EPON0/1',
      onuId: '3',
      macOrSn: 'AA:BB:CC:DD:EE:FF',
      status: 'Online',
      onuRxDbm: -19.5,
      oltRxDbm: null,
      distanceMeters: 500,
      pppoeUsername: 'unmanaged-user',
    },
  ];

  const nextOnus: VsolOnuRecord[] = [
    {
      ...prevOnus[0],
      status: 'LOS',
      onuRxDbm: -31.2, // went down AND high attenuation!
    },
    {
      ...prevOnus[1],
      status: 'Online',
      onuRxDbm: -20.4, // came back online!
    },
    {
      ...prevOnus[2],
      status: 'LOS',
      onuRxDbm: -33.0,
    },
  ];

  const prevSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: true },
    { id: 's2', username: 'karim15012@sp', online: false },
    { id: 's3', username: 'salam15013@sp', online: true },
    { id: 's4', username: 'unmanaged-online', online: true },
    { id: 's5', username: 'unmanaged-offline', online: false },
  ];

  const nextSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: false }, // already covered by ONU down!
    { id: 's2', username: 'karim15012@sp', online: true, ipAddress: '10.20.1.12' }, // already covered by ONU online!
    { id: 's3', username: 'salam15013@sp', online: false, lastLog: 'Terminated' },
    { id: 's4', username: 'unmanaged-online', online: false },
    { id: 's5', username: 'unmanaged-offline', online: true },
  ];

  const events = detectNetworkTransitionEvents({
    prevOnus,
    nextOnus,
    prevSessions,
    nextSessions,
    customers: sampleCustomers,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      linkDownScope: 'all',
      notifyConnectionOnline: true,
      notifyHighDb: true,
      highLossThresholdDbm: -28,
    },
    nowIso: '2026-12-10T00:05:00.000Z',
  });

  // Only ONU and PPPoE sessions matched to portal customers should emit notifications.
  assert.equal(events.length, 3);
  const bakkarDown = events.find((e) => e.type === 'connection_down' && e.customerName === 'Abu Bakkar');
  assert.ok(bakkarDown);
  assert.equal(bakkarDown.pppoeUsername, 'bakkar15000@sp');
  assert.ok(bakkarDown.body.includes('bakkar15000@sp'));

  const bakkarDb = events.find((e) => e.type === 'db_high' && e.customerName === 'Abu Bakkar');
  assert.ok(bakkarDb);
  assert.ok(bakkarDb.body.includes('-31.20 dBm'));

  const karimOnline = events.find((e) => e.type === 'connection_online' && e.customerName === 'Karim Mia');
  assert.ok(karimOnline);
  assert.equal(karimOnline.pppoeUsername, 'karim15012@sp');

  assert.equal(events.some((e) => e.pppoeUsername?.startsWith('unmanaged-')), false);
  assert.equal(events.some((e) => e.pppoeUsername === 'salam15013@sp'), false);
});

test('per-customer notification opt-outs suppress online, offline, and active issue alerts', () => {
  const customers = sampleCustomers.map((customer) =>
    customer.id === 'c2' ? { ...customer, networkNotificationsEnabled: false } : customer
  );
  const prevSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: true },
    { id: 's2', username: 'karim15012@sp', online: false },
  ];
  const nextSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: false },
    { id: 's2', username: 'karim15012@sp', online: true },
  ];

  const events = detectNetworkTransitionEvents({
    prevOnus: [],
    nextOnus: [],
    prevSessions,
    nextSessions,
    customers,
    prefs: {
      notifyConnectionDown: true,
      notifyConnectionOnline: true,
      linkDownScope: 'all',
    },
    nowIso: '2026-12-10T02:00:00.000Z',
  });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.customerName, 'Abu Bakkar');
  assert.equal(events[0]?.type, 'connection_down');

  const activeAlerts = buildActiveNetworkAlertsList({
    mikrotikSessions: [
      { id: 's1', username: 'bakkar15000@sp', online: false },
      { id: 's2', username: 'karim15012@sp', online: false },
    ],
    customers,
  });
  assert.equal(activeAlerts.length, 1);
  assert.equal(activeAlerts[0]?.customerName, 'Abu Bakkar');
});

test('detectNetworkTransitionEvents respects linkDownScope (all vs specific vs off) and buildActiveNetworkAlertsList includes offline MikroTik sessions', () => {
  assert.equal(shouldEmitLinkDown('all', { linkDownSmsEnabled: false }), true);
  assert.equal(shouldEmitLinkDown('specific', { linkDownSmsEnabled: false }), false);
  assert.equal(shouldEmitLinkDown('specific', { linkDownSmsEnabled: true }), true);
  assert.equal(shouldEmitLinkDown('off', { linkDownSmsEnabled: true }), false);

  const prevSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: true },
    { id: 's2', username: 'karim15012@sp', online: true },
  ];
  const nextSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: false },
    { id: 's2', username: 'karim15012@sp', online: false },
  ];

  const specificEvents = detectNetworkTransitionEvents({
    prevOnus: [],
    nextOnus: [],
    prevSessions,
    nextSessions,
    customers: sampleCustomers,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      linkDownScope: 'specific',
      notifyConnectionOnline: false,
      notifyHighDb: false,
    },
    nowIso: '2026-12-10T01:00:00.000Z',
  });
  assert.equal(specificEvents.length, 1);
  assert.equal(specificEvents[0]?.customerName, 'Abu Bakkar');

  const offEvents = detectNetworkTransitionEvents({
    prevOnus: [],
    nextOnus: [],
    prevSessions,
    nextSessions,
    customers: sampleCustomers,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      linkDownScope: 'off',
    },
    nowIso: '2026-12-10T01:00:00.000Z',
  });
  assert.equal(offEvents.length, 0);

  const activeAlerts = buildActiveNetworkAlertsList({
    mikrotikSessions: [
      { id: 's1', username: 'bakkar15000@sp', online: false, downtime: '12m 5s', ipAddress: '10.10.2.15' },
      { id: 's2', username: 'karim15012@sp', online: true, uptime: '1h2m' },
      { id: 's3', username: 'unmanaged-offline', online: false },
    ],
    customers: sampleCustomers,
  });
  assert.equal(activeAlerts.length, 1);
  assert.equal(activeAlerts[0]?.customerName, 'Abu Bakkar');
  assert.equal(activeAlerts[0]?.statusLabel, 'Down 12m 5s');
});
