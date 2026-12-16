import assert from 'node:assert/strict';
import test from 'node:test';
import type { Customer, MikrotikSession, PonGroup, PonTjBox } from '../types/portal';
import {
  buildActiveNetworkAlertsList,
  buildSessionOutageKey,
  clampOfflineNotifyDelaySec,
  classifyDbForNotification,
  DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
  DEFAULT_TIME_OF_DAY_PERIODS,
  detectNetworkTransitionEvents,
  formatDhakaDateTime,
  formatNetworkNotificationEvent,
  isCustomerNotificationEnabled,
  isNotificationKindAllowedForEmployee,
  resolveBroadcastNotificationKind,
  resolveTimeOfDayLabel,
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
    area: 'Rupsha East',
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
  {
    id: 'c3',
    custId: '15013',
    name: 'Salam Hossain',
    mobile: '01711000013',
    packageName: '40 Mbps',
    netBill: 700,
    balance: 0,
    expDate: '2026-12-30',
    status: 'Active',
    pppoeUsername: 'salam15013@sp',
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

test('detectNetworkTransitionEvents emits Connection Down and Back Online notifications for portal customers', () => {
  const prevSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: true },
    { id: 's2', username: 'karim15012@sp', online: false },
    { id: 's3', username: 'salam15013@sp', online: true },
  ];

  const nextSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: false, lastLog: 'Disconnected' },
    { id: 's2', username: 'karim15012@sp', online: true, ipAddress: '10.20.1.12' },
    { id: 's3', username: 'salam15013@sp', online: false, lastLog: 'Terminated' },
  ];

  const events = detectNetworkTransitionEvents({
    prevSessions,
    nextSessions,
    customers: sampleCustomers,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      linkDownScope: 'all',
      notifyConnectionOnline: true,
      notifyHighDb: false,
      highLossThresholdDbm: -28,
    },
    nowIso: '2026-12-10T00:05:00.000Z',
  });

  assert.equal(events.length, 3);
  const bakkarDown = events.find((e) => e.type === 'connection_down' && e.customerName === 'Abu Bakkar');
  assert.ok(bakkarDown);
  assert.equal(bakkarDown.pppoeUsername, 'bakkar15000@sp');
  assert.equal(bakkarDown.area, 'Rupsha East');
  assert.equal(bakkarDown.outageStartedAt, '2026-12-10T00:05:00.000Z');
  assert.ok(bakkarDown.body.includes('bakkar15000@sp'));

  const karimOnline = events.find((e) => e.type === 'connection_online' && e.customerName === 'Karim Mia');
  assert.ok(karimOnline);
  assert.equal(karimOnline.pppoeUsername, 'karim15012@sp');

  const salamDown = events.find((e) => e.type === 'connection_down' && e.pppoeUsername === 'salam15013@sp');
  assert.ok(salamDown);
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
      { id: 's-foreign', username: 'foreign_router_user@sp', online: false, downtime: '5m' },
    ],
    customers: sampleCustomers,
  });
  assert.equal(activeAlerts.length, 1);
  assert.equal(activeAlerts[0]?.customerName, 'Abu Bakkar');
  assert.equal(activeAlerts[0]?.statusLabel, 'Down 12m 5s');
});

test('Portal-user-only filter ignores unmatched PPPoE sessions and respects individual linkDownMuted', () => {
  const mutedCustomer: Customer = {
    ...sampleCustomers[1],
    linkDownMuted: true,
  };
  const customers = [sampleCustomers[0], mutedCustomer];

  assert.equal(shouldEmitLinkDown('all', { linkDownMuted: true }), false);
  assert.equal(isCustomerNotificationEnabled('all', mutedCustomer), false);
  assert.equal(isCustomerNotificationEnabled('all', sampleCustomers[0]), true);

  const prevSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: true },
    { id: 's2', username: 'karim15012@sp', online: true },
    { id: 's-ext', username: 'external_unknown@sp', online: true },
  ];
  const nextSessions: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: false },
    { id: 's2', username: 'karim15012@sp', online: false }, // muted!
    { id: 's-ext', username: 'external_unknown@sp', online: false }, // not a portal user!
  ];

  const events = detectNetworkTransitionEvents({
    prevSessions,
    nextSessions,
    customers,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      linkDownScope: 'all',
      notifyConnectionOnline: true,
      notifyHighDb: false,
    },
    nowIso: '2026-12-10T02:00:00.000Z',
  });

  assert.equal(events.length, 1);
  assert.equal(events[0]?.customerId, 'c1');
  assert.equal(events[0]?.pppoeUsername, 'bakkar15000@sp');
});

test('offlineNotifyDelaySec waits until duration elapses, deduplicates outages, and suppresses micro-flaps', () => {
  assert.equal(clampOfflineNotifyDelaySec(-10), 0);
  assert.equal(clampOfflineNotifyDelaySec(180), 180);

  const notified = new Set<string>();
  const offlineStart = '2026-12-10T03:00:00.000Z';

  // Tick 1: user just went offline (0s elapsed) with 5m (300s) delay -> 0 events
  const tick1Prev: MikrotikSession[] = [{ id: 's1', username: 'bakkar15000@sp', online: true }];
  const tick1Next: MikrotikSession[] = [
    { id: 's1', username: 'bakkar15000@sp', online: false, offlineSince: offlineStart },
  ];
  const ev1 = detectNetworkTransitionEvents({
    prevSessions: tick1Prev,
    nextSessions: tick1Next,
    customers: sampleCustomers,
    alreadyNotifiedOutageKeys: notified,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      notifyConnectionOnline: true,
      linkDownScope: 'all',
      offlineNotifyDelaySec: 300,
    },
    nowIso: '2026-12-10T03:01:00.000Z', // 60s offline < 300s
  });
  assert.equal(ev1.length, 0);

  // Tick 2: micro-flap — user came back online after only 90s offline -> suppressed (no Back Online spam)
  const evFlap = detectNetworkTransitionEvents({
    prevSessions: tick1Next,
    nextSessions: [{ id: 's1', username: 'bakkar15000@sp', online: true }],
    customers: sampleCustomers,
    alreadyNotifiedOutageKeys: notified,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      notifyConnectionOnline: true,
      linkDownScope: 'all',
      offlineNotifyDelaySec: 300,
    },
    nowIso: '2026-12-10T03:01:30.000Z',
  });
  assert.equal(evFlap.length, 0);

  // Tick 3: sustained outage crosses 300s (at 310s) -> emits 1 connection_down event
  const ev3 = detectNetworkTransitionEvents({
    prevSessions: tick1Next,
    nextSessions: tick1Next,
    customers: sampleCustomers,
    alreadyNotifiedOutageKeys: notified,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      notifyConnectionOnline: true,
      linkDownScope: 'all',
      offlineNotifyDelaySec: 300,
    },
    nowIso: '2026-12-10T03:05:10.000Z', // 310s >= 300s
  });
  assert.equal(ev3.length, 1);
  assert.equal(ev3[0]?.type, 'connection_down');
  assert.equal(ev3[0]?.outageKey, buildSessionOutageKey('bakkar15000@sp', offlineStart));
  if (ev3[0]?.outageKey) notified.add(ev3[0].outageKey);

  // Tick 4: still offline at 360s -> already in notified set -> 0 duplicates
  const ev4 = detectNetworkTransitionEvents({
    prevSessions: tick1Next,
    nextSessions: tick1Next,
    customers: sampleCustomers,
    alreadyNotifiedOutageKeys: notified,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      notifyConnectionOnline: true,
      linkDownScope: 'all',
      offlineNotifyDelaySec: 300,
    },
    nowIso: '2026-12-10T03:06:00.000Z',
  });
  assert.equal(ev4.length, 0);

  // Tick 5: confirmed outage recovers online -> emits connection_online
  const ev5 = detectNetworkTransitionEvents({
    prevSessions: tick1Next,
    nextSessions: [{ id: 's1', username: 'bakkar15000@sp', online: true }],
    customers: sampleCustomers,
    alreadyNotifiedOutageKeys: notified,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      notifyConnectionOnline: true,
      linkDownScope: 'all',
      offlineNotifyDelaySec: 300,
    },
    nowIso: '2026-12-10T03:07:00.000Z',
  });
  assert.equal(ev5.length, 1);
  assert.equal(ev5[0]?.type, 'connection_online');
});

test('formatNetworkNotificationEvent expands customizable link-down placeholders', () => {
  const formatted = formatNetworkNotificationEvent(
    {
      id: 'template-test',
      type: 'connection_down',
      severity: 'critical',
      title: 'Default title',
      body: 'Default body',
      customerName: 'Abu Bakkar',
      area: 'Rupsha East',
      pppoeUsername: 'bakkar15000@sp',
      ponPort: 'EPON0/1',
      tjLabel: 'TJ-01',
      outageStartedAt: '2026-12-10T00:00:00.000Z',
      downTime: '5m 0s',
      statusLabel: 'PPPoE Offline',
      timestamp: '2026-12-10T00:05:00.000Z',
    },
    {
      ...DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
      connection_down: {
        title: 'Down: {customerName} ({area})',
        body: '{status} · {downTime} · {downSince} · {tj} · {ponPort} · {pppoeUsername}',
      },
    },
    Date.parse('2026-12-10T00:05:00.000Z')
  );

  assert.equal(formatted.title, 'Down: Abu Bakkar (Rupsha East)');
  assert.equal(
    formatted.body,
    'PPPoE Offline · 5m 0s · 10-12-2026, 6.00am সকাল · TJ-01 · EPON0/1 · bakkar15000@sp'
  );
});

test('default Back Online message includes outage start, duration, and recovery time in Bangladesh format', () => {
  const formatted = formatNetworkNotificationEvent(
    {
      id: 'template-online-test',
      type: 'connection_online',
      severity: 'success',
      title: 'Default title',
      body: 'Default body',
      customerName: 'Rahim Uddin',
      area: 'Rupsha East',
      pppoeUsername: 'rahim15000@sp',
      ponPort: 'EPON0/1',
      tjLabel: 'TJ-02',
      outageStartedAt: '2026-12-14T16:30:00.000Z',
      downTime: '1h 30m',
      statusLabel: 'PPPoE Online',
      timestamp: '2026-12-14T17:15:10.000Z',
    },
    DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
    Date.parse('2026-12-14T17:15:10.000Z')
  );

  assert.equal(formatted.title, 'Back Online — Rahim Uddin');
  assert.equal(
    formatted.body,
    'বন্ধ হওয়ার 1 ঘণ্টা 30 মিনিট পর অনলাইনে ফিরেছে\nবন্ধ হয়েছিলো 14-12-2026, 10.30pm রাত, TJ-02 · Rupsha East'
  );
});

test('still-offline follow-up uses its own template and Bengali downtime', () => {
  const formatted = formatNetworkNotificationEvent(
    {
      id: 'template-still-offline-test',
      type: 'connection_down',
      messageTemplate: 'connection_still_offline',
      severity: 'critical',
      title: 'Default title',
      body: 'Default body',
      customerName: 'Rahim Uddin',
      area: 'Rupsha East',
      pppoeUsername: 'rahim15000@sp',
      tjLabel: 'TJ-02',
      outageStartedAt: '2026-12-14T16:30:00.000Z',
      downTime: '1h 30m',
      statusLabel: 'PPPoE Offline',
      timestamp: '2026-12-14T18:00:00.000Z',
    },
    DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
    Date.parse('2026-12-14T18:00:00.000Z')
  );

  assert.equal(formatted.title, '⚠️ Still Offline — Rahim Uddin');
  assert.equal(
    formatted.body,
    'Rahim Uddin এখনো অনলাইনে আসেনি · 1 ঘণ্টা 30 মিনিট ধরে বন্ধ\nবন্ধ হয়েছিলো 14-12-2026, 10.30pm রাত, TJ-02 · Rupsha East'
  );
});

test('Bengali time-of-day periods classify sokal, dupur, sondha, raat, moddhorat and support custom overrides', () => {
  assert.equal(resolveTimeOfDayLabel(4), 'সকাল');
  assert.equal(resolveTimeOfDayLabel(11), 'সকাল');
  assert.equal(resolveTimeOfDayLabel(12), 'দুপুর');
  assert.equal(resolveTimeOfDayLabel(15), 'দুপুর');
  assert.equal(resolveTimeOfDayLabel(16), 'সন্ধ্যা');
  assert.equal(resolveTimeOfDayLabel(18), 'সন্ধ্যা');
  assert.equal(resolveTimeOfDayLabel(19), 'রাত');
  assert.equal(resolveTimeOfDayLabel(23), 'রাত');
  assert.equal(resolveTimeOfDayLabel(0), 'মধ্যরাত');
  assert.equal(resolveTimeOfDayLabel(3), 'মধ্যরাত');

  assert.match(formatDhakaDateTime('2026-12-16T01:30:00.000Z'), /7\.30am সকাল$/);
  assert.match(formatDhakaDateTime('2026-12-16T07:15:00.000Z'), /1\.15pm দুপুর$/);
  assert.match(formatDhakaDateTime('2026-12-16T11:45:00.000Z'), /5\.45pm সন্ধ্যা$/);
  assert.match(formatDhakaDateTime('2026-12-16T15:10:00.000Z'), /9\.10pm রাত$/);
  assert.match(formatDhakaDateTime('2026-12-15T20:05:00.000Z'), /2\.05am মধ্যরাত$/);

  const customPeriods = DEFAULT_TIME_OF_DAY_PERIODS.map((p) =>
    p.id === 'sondha' ? { ...p, label: 'বিকাল/সন্ধ্যা', startHour: 15, endHour: 18 } : p
  );
  assert.equal(resolveTimeOfDayLabel(15, customPeriods), 'দুপুর');
  assert.equal(resolveTimeOfDayLabel(17, customPeriods), 'বিকাল/সন্ধ্যা');
});

test('detectNetworkTransitionEvents and templates include TJ box feeder core color, drop core color, and splitter port', () => {
  const pons: PonGroup[] = [{ id: 'pon-1', name: 'PON-1', createdAt: '2026-12-01T00:00:00Z' }];
  const tjBoxes: PonTjBox[] = [
    {
      id: 'tj-1',
      ponId: 'pon-1',
      name: 'TJ-01',
      coreColor: 'blue',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ];
  const customersWithCore: Customer[] = [
    {
      ...sampleCustomers[0],
      ponId: 'pon-1',
      tjNumber: 'TJ-01',
      fiberCoreColor: 'green',
      splitterPort: 2,
    },
  ];

  const events = detectNetworkTransitionEvents({
    prevSessions: [{ id: 's1', username: 'bakkar15000@sp', online: true }],
    nextSessions: [{ id: 's1', username: 'bakkar15000@sp', online: false }],
    customers: customersWithCore,
    tjBoxes,
    pons,
    prefs: {
      enabled: true,
      notifyConnectionDown: true,
      linkDownScope: 'all',
    },
    nowIso: '2026-12-16T06:00:00.000Z',
  });

  assert.equal(events.length, 1);
  assert.equal(events[0]?.ponPort, 'PON-1');
  assert.equal(events[0]?.tjCoreColor, 'C1 · Blue');
  assert.equal(events[0]?.fiberCoreColor, 'C3 · Green');
  assert.equal(events[0]?.splitterPort, 2);

  const formattedDown = formatNetworkNotificationEvent(
    events[0]!,
    DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
    Date.parse('2026-12-16T06:00:00.000Z')
  );
  assert.ok(formattedDown.body.includes('TJ: TJ-01\nCore: Blue (Drop: Green · P2)'));

  const formattedTjCoreOnly = formatNetworkNotificationEvent(
    {
      ...events[0]!,
      fiberCoreColor: undefined,
      splitterPort: undefined,
    },
    DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
    Date.parse('2026-12-16T06:00:00.000Z')
  );
  assert.ok(formattedTjCoreOnly.body.includes('TJ: TJ-01\nCore: Blue\nArea: Rupsha East\nPON: PON-1'));

  const active = buildActiveNetworkAlertsList({
    mikrotikSessions: [{ id: 's1', username: 'bakkar15000@sp', online: false }],
    customers: customersWithCore,
    tjBoxes,
    pons,
  });
  assert.equal(active[0]?.tjCoreColor, 'C1 · Blue');
  assert.equal(active[0]?.fiberCoreColor, 'C3 · Green');
});

test('role-wise and individual employee notification rules enforce channel permissions cleanly', () => {
  const config = {
    notifyConnectionDown: true,
    notifyConnectionOnline: true,
    notifyAdminNotice: true,
    roleNotificationRules: {
      Support: {
        offlineAlert: true,
        stillOfflineReminder: true,
        onlineAlert: true,
        adminNotice: false,
      },
      Accounts: {
        offlineAlert: false,
        stillOfflineReminder: false,
        onlineAlert: false,
        adminNotice: true,
      },
    },
    employeeNotificationRules: {
      'emp-tech-2': {
        offlineAlert: true,
        stillOfflineReminder: true,
        onlineAlert: false,
        adminNotice: true,
      },
    },
  };

  const tech1 = { id: 'emp-tech-1', role: 'Support' as const, active: true, permissions: { notifications: true } };
  const tech2 = { id: 'emp-tech-2', role: 'Support' as const, active: true, permissions: { notifications: true } };
  const accounts1 = { id: 'emp-acc-1', role: 'Accounts' as const, active: true, permissions: { notifications: true } };

  // Tech 1 inherits Support role: gets fiber alerts, NO admin notice
  assert.equal(isNotificationKindAllowedForEmployee(tech1, 'offline', config), true);
  assert.equal(isNotificationKindAllowedForEmployee(tech1, 'still_offline', config), true);
  assert.equal(isNotificationKindAllowedForEmployee(tech1, 'online', config), true);
  assert.equal(isNotificationKindAllowedForEmployee(tech1, 'admin_notice', config), false);

  // Tech 2 has custom override: NO online noise, YES admin notice
  assert.equal(isNotificationKindAllowedForEmployee(tech2, 'offline', config), true);
  assert.equal(isNotificationKindAllowedForEmployee(tech2, 'online', config), false);
  assert.equal(isNotificationKindAllowedForEmployee(tech2, 'admin_notice', config), true);

  // Accounts inherits Accounts role: ONLY admin notice, NO fiber alerts
  assert.equal(isNotificationKindAllowedForEmployee(accounts1, 'offline', config), false);
  assert.equal(isNotificationKindAllowedForEmployee(accounts1, 'still_offline', config), false);
  assert.equal(isNotificationKindAllowedForEmployee(accounts1, 'online', config), false);
  assert.equal(isNotificationKindAllowedForEmployee(accounts1, 'admin_notice', config), true);

  // Broadcast kind classification separates manual notices vs auto alerts
  assert.equal(
    resolveBroadcastNotificationKind({
      id: 'bc-123',
      sentById: 'admin-1',
      sentByName: 'Abu Bakkar',
      title: 'Office Notice',
      priority: 'info',
    }),
    'admin_notice'
  );
  assert.equal(
    resolveBroadcastNotificationKind({
      id: 'auto-followup-123',
      sentById: 'system-auto',
      sentByName: 'Still Offline 2nd Reminder',
      title: '⚠️ Still Offline — Rahim',
      priority: 'urgent',
    }),
    'still_offline'
  );
});
