import test from 'node:test';
import assert from 'node:assert/strict';
import type { Customer } from '../types/portal';
import {
  buildPortalMikrotikCustomerRows,
  buildOltDashboardSummary,
  classifyOltOnuDiagnostic,
  classifyOpticalSignal,
  createMikrotikSessionIndex,
  formatDbm,
  formatCombinedBpsRate,
  formatDistanceMeters,
  getCustomerLiveLinkState,
  getCustomerNetworkTelemetry,
  normalizeMacAddress,
  parseMikrotikSessionsPayload,
  parseVsolOltOnuPayload,
  resolveFiberDistanceBreakdown,
  summarizeCustomerOnlineStats,
  summarizeOltOpticalHealth,
} from './network';

const sampleCustomer: Customer = {
  id: 'cust-1',
  custId: '15011',
  name: 'Jakir Munsi',
  mobile: '01711000011',
  packageName: '50 Mbps',
  netBill: 525,
  balance: 0,
  expDate: '2026-12-20',
  status: 'Active',
  pppoeUsername: 'jakir_15011',
  onuMac: 'e0:67:b3:11:22:33',
  updatedAt: '2026-12-09T00:00:00.000Z',
};

test('classifyOpticalSignal classifies good, weak, critical, high, and unknown dBm', () => {
  assert.equal(classifyOpticalSignal(-19.45).level, 'good');
  assert.equal(classifyOpticalSignal(-25.6).level, 'weak');
  assert.equal(classifyOpticalSignal(-29.2).level, 'critical');
  assert.equal(classifyOpticalSignal(-5.5).level, 'high');
  assert.equal(classifyOpticalSignal(null).level, 'unknown');
});

test('formatDbm and formatDistanceMeters format optical values cleanly', () => {
  assert.equal(formatDbm(-19.4), '-19.40 dBm');
  assert.equal(formatDbm(null), '—');
  assert.equal(formatDistanceMeters(420), '420 m');
  assert.equal(formatDistanceMeters(1280), '1,280 m (1.28 km)');
  assert.equal(formatDistanceMeters(null), '—');
  assert.equal(normalizeMacAddress('e067.b311.2233'), 'E0:67:B3:11:22:33');
});

test('formatCombinedBpsRate adds upload and download rates and handles missing measurements', () => {
  assert.equal(formatCombinedBpsRate(750_000, 250_000), '1.00 Mbps');
  assert.equal(formatCombinedBpsRate(null, 640), '640 bps');
  assert.equal(formatCombinedBpsRate(null, null), '');
});

test('parseMikrotikSessionsPayload parses RouterOS REST API fields', () => {
  const sessions = parseMikrotikSessionsPayload([
    {
      '.id': '*A1',
      name: 'jakir_15011',
      address: '10.10.20.15',
      'caller-id': 'e0:67:b3:11:22:33',
      uptime: '2d14h10m',
      service: 'pppoe',
      'rx-byte': '104857600',
      'tx-byte': '52428800',
    },
  ]);

  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].username, 'jakir_15011');
  assert.equal(sessions[0].online, true);
  assert.equal(sessions[0].ipAddress, '10.10.20.15');
  assert.equal(sessions[0].callerId, 'E0:67:B3:11:22:33');
  assert.equal(sessions[0].rxBytes, 104857600);
});

test('buildPortalMikrotikCustomerRows shows only portal customers with their matched router state', () => {
  const customers = [
    { ...sampleCustomer, id: 'online-customer', pppoeUsername: 'jakir_15011' },
    { ...sampleCustomer, id: 'offline-customer', custId: '15012', pppoeUsername: 'user_15012' },
    { ...sampleCustomer, id: 'unlinked-customer', custId: '15013', pppoeUsername: undefined },
  ];
  const rows = buildPortalMikrotikCustomerRows(
    customers,
    [
      {
        id: 'router-session',
        username: 'jakir_15011',
        online: true,
        lastSeenAt: '2026-12-15T00:00:00.000Z',
      },
      {
        id: 'outside-session',
        username: 'not-in-portal',
        online: true,
        lastSeenAt: '2026-12-15T00:00:00.000Z',
      },
    ],
    true
  );

  assert.equal(rows.length, customers.length);
  assert.equal(rows[0].connectionState, 'online');
  assert.equal(rows[0].session?.username, 'jakir_15011');
  assert.equal(rows[1].connectionState, 'offline');
  assert.equal(rows[2].connectionState, 'unlinked');
  assert.equal(rows.some((row) => row.session?.username === 'not-in-portal'), false);
});

test('parseVsolOltOnuPayload parses VSOL JSON and HTML optical tables', () => {
  const jsonOnus = parseVsolOltOnuPayload({
    data: [
      {
        ponPort: 'EPON0/1',
        onuId: '3',
        mac: 'e0-67-b3-11-22-33',
        status: 'Online',
        rxPower: '-19.45 dBm',
        oltRxPower: '-21.80 dBm',
        distance: '485 m',
        description: '15011-Jakir',
      },
    ],
  });
  assert.equal(jsonOnus.length, 1);
  assert.equal(jsonOnus[0].onuRxDbm, -19.45);
  assert.equal(jsonOnus[0].oltRxDbm, -21.8);
  assert.equal(jsonOnus[0].distanceMeters, 485);
  assert.equal(jsonOnus[0].macOrSn, 'E0:67:B3:11:22:33');

  const htmlOnus = parseVsolOltOnuPayload(
    '<table><tr><td>EPON0/2</td><td>5</td><td>E0:67:B3:44:55:66</td><td>Online</td><td>-22.10 dBm</td><td>-24.00 dBm</td><td>760 m</td><td>Cust 15022</td></tr></table>'
  );
  assert.equal(htmlOnus.length, 1);
  assert.equal(htmlOnus[0].ponPort, 'EPON0/2');
  assert.equal(htmlOnus[0].onuRxDbm, -22.1);
  assert.equal(htmlOnus[0].oltRxDbm, -24);
  assert.equal(htmlOnus[0].distanceMeters, 760);
});

test('getCustomerNetworkTelemetry links MikroTik session and VSOL OLT ONU to customer', () => {
  const sessions = parseMikrotikSessionsPayload([
    {
      name: 'jakir_15011',
      address: '10.10.20.15',
      uptime: '3h15m',
      profile: 'SpeedNet Main PoP',
      'caller-id': 'E0:67:B3:11:22:33',
    },
  ]);
  const onus = parseVsolOltOnuPayload([
    {
      ponPort: 'EPON0/1',
      onuId: '2',
      macOrSn: 'E0:67:B3:11:22:33',
      status: 'Online',
      onuRxDbm: -20.15,
      oltRxDbm: -22.5,
      distanceMeters: 640,
    },
  ]);

  const telemetry = getCustomerNetworkTelemetry(sampleCustomer, sessions, onus);
  assert.equal(telemetry.online, true);
  assert.equal(telemetry.uptime, '3h15m');
  assert.equal(telemetry.profile, 'SpeedNet Main PoP');
  assert.equal(telemetry.onuRxDbm, -20.15);
  assert.equal(telemetry.oltRxDbm, -22.5);
  assert.equal(telemetry.distanceMeters, 640);
  assert.equal(telemetry.signalHealth.level, 'good');
  assert.equal(telemetry.hasMikrotikMatch, true);
  assert.equal(telemetry.hasOltMatch, true);
});

test('buildOltDashboardSummary computes totals, PON breakdown, alerts, dBm buckets, and ONU ledger', () => {
  const customers: Customer[] = [
    sampleCustomer,
    {
      id: 'cust-2',
      custId: '15012',
      name: 'Expired User',
      mobile: '01811000012',
      packageName: '30 Mbps',
      netBill: 400,
      balance: -400,
      expDate: '2026-12-01',
      status: 'Active',
      pppoeUsername: 'exp_15012',
      onuMac: 'B4:A5:AC:44:55:66',
      tjNumber: 'TJ-04',
      tjDistanceMeters: 85,
      lastLogout: '2026-12-08 22:10',
      updatedAt: '2026-12-08T00:00:00Z',
    },
  ];

  const sessions = parseMikrotikSessionsPayload([
    {
      name: 'jakir_15011',
      address: '10.10.20.15',
      uptime: '3d 12h 15m',
      'caller-id': 'E0:67:B3:11:22:33',
      uploadBytes: 2048000,
      downloadBytes: 9048000,
      online: true,
    },
    {
      name: 'exp_15012',
      disabled: 'true',
      profile: 'expired',
      online: false,
      lastLog: '2026-12-08 22:10',
    },
  ]);

  const onus = parseVsolOltOnuPayload([
    {
      ponPort: 'EPON0/1',
      onuId: '1',
      macOrSn: 'E0:67:B3:11:22:33',
      status: 'Online',
      onuRxDbm: -19.5,
      oltRxDbm: -21.2,
      distanceMeters: 420,
      tjNumber: 'TJ-01',
      tjDistanceMeters: 60,
      powerStatus: 'Power On',
      lastLog: 'Online since 3d ago',
    },
    {
      ponPort: 'EPON0/1',
      onuId: '2',
      macOrSn: 'AA:AA:AA:AA:AA:02',
      status: 'Online',
      onuRxDbm: -26.4,
      oltRxDbm: -28.0,
      distanceMeters: 1100,
      uptime: '12h 05m',
      uploadBytes: 1024000,
      downloadBytes: 4096000,
    },
    {
      ponPort: 'EPON0/2',
      onuId: '1',
      macOrSn: 'B4:A5:AC:44:55:66',
      status: 'LOS',
      onuRxDbm: -32.1,
      oltRxDbm: null,
      distanceMeters: 850,
    },
  ]);

  const summary = buildOltDashboardSummary({
    onus,
    mikrotikSessions: sessions,
    customers,
    referenceDate: '2026-12-09',
  });

  assert.equal(summary.totals.totalOnus, 3);
  assert.equal(summary.totals.onlineOnus, 2);
  assert.equal(summary.totals.offlineOrLosTotal, 1);
  assert.equal(summary.totals.losOnus, 1);
  assert.equal(summary.totals.goodDbmCount, 1);
  assert.equal(summary.totals.weakDbmCount, 1);
  assert.equal(summary.totals.criticalDbmCount, 1);
  assert.equal(summary.totals.activeAlerts, 2); // Weak ONU + LOS/Expired ONU
  assert.equal(summary.totals.activeUserCount, 1);
  assert.equal(summary.totals.expiredUserCount, 1);
  assert.equal(summary.ponBreakdown.length, 2);
  assert.equal(summary.ponBreakdown[0].ponPort, 'EPON0/1');
  assert.equal(summary.ponBreakdown[0].total, 2);
  assert.equal(summary.ponBreakdown[0].online, 2);
  assert.equal(summary.ponBreakdown[0].minDistanceMeters, 420);
  assert.equal(summary.ponBreakdown[0].maxDistanceMeters, 1100);
  assert.equal(summary.ponBreakdown[0].avgDistanceMeters, 760);
  assert.deepEqual(summary.ponBreakdown[0].tjBoxes, ['TJ-01']);
  assert.equal(summary.ponBreakdown[1].ponPort, 'EPON0/2');
  assert.equal(summary.ponBreakdown[1].online, 0);
  assert.equal(summary.ponBreakdown[1].losCount, 1);

  assert.equal(summary.tjBreakdown.length, 2);
  assert.equal(summary.tjBreakdown[0].tjLabel, 'TJ-01');
  assert.equal(summary.tjBreakdown[0].avgOltDistanceMeters, 420);
  assert.equal(summary.tjBreakdown[0].avgTjDistanceMeters, 60);
  assert.equal(summary.tjBreakdown[1].tjLabel, 'TJ-04');
  assert.equal(summary.tjBreakdown[1].avgOltDistanceMeters, 850);
  assert.equal(summary.tjBreakdown[1].avgTjDistanceMeters, 85);

  assert.equal(summary.ledgerRows[0].pppoeUsername, 'jakir_15011');
  assert.equal(summary.ledgerRows[0].userAccountStatus, 'Active');
  assert.equal(summary.ledgerRows[0].uploadBytes, 2048000);
  assert.equal(summary.ledgerRows[0].downloadBytes, 9048000);
  assert.equal(summary.ledgerRows[0].uptime, '3d 12h 15m');
  assert.equal(summary.ledgerRows[0].tjLabel, 'TJ-01');
  assert.equal(summary.ledgerRows[0].tjDistanceMeters, 60);
  assert.equal(summary.ledgerRows[2].userAccountStatus, 'Expired');
  assert.equal(summary.ledgerRows[2].tjLabel, 'TJ-04');
  assert.equal(summary.ledgerRows[2].tjDistanceMeters, 85);
  assert.equal(summary.ledgerRows[2].lastLog, '2026-12-08 22:10');
});

test('resolveFiberDistanceBreakdown and buildOltDashboardSummary compute total OLT-to-User distance across PON and TJ', () => {
  const fromOlt = resolveFiberDistanceBreakdown({
    oltOpticalMeters: 420,
    tjToUserMeters: 55,
  });
  assert.equal(fromOlt.totalOltToUserMeters, 420);
  assert.equal(fromOlt.oltToTjMeters, 365);
  assert.equal(fromOlt.source, 'olt');

  const fromManual = resolveFiberDistanceBreakdown({
    oltOpticalMeters: null,
    oltToTjMeters: 365,
    tjToUserMeters: 55,
  });
  assert.equal(fromManual.totalOltToUserMeters, 420);
  assert.equal(fromManual.source, 'calculated');

  const onus = parseVsolOltOnuPayload([
    {
      id: 'onu-salam',
      ponPort: 'EPON0/2',
      onuId: '1',
      macOrSn: '4C:5E:0C:77:88:99',
      status: 'Online',
      onuRxDbm: -20.5,
      oltRxDbm: -22.0,
      distanceMeters: 890,
      tjNumber: 'TJ-03',
      tjDistanceMeters: 95,
    },
    {
      id: 'onu-rahim',
      ponPort: 'EPON0/2',
      onuId: '2',
      macOrSn: 'A4:2B:B0:22:33:44',
      status: 'Online',
      onuRxDbm: -23.5,
      oltRxDbm: -25.0,
      distanceMeters: null,
      tjNumber: 'TJ-03',
      tjDistanceMeters: 70,
    },
  ]);

  const summary = buildOltDashboardSummary({
    onus,
    mikrotikSessions: [],
    customers: [],
    referenceDate: '2026-12-09',
  });

  assert.equal(summary.ledgerRows[0].oltToTjMeters, 795);
  assert.equal(summary.ledgerRows[0].totalOltToUserMeters, 890);
  // Second user on same EPON0/2 + TJ-03 inherits 795m OLT->TJ and totals 795 + 70 = 865m
  assert.equal(summary.ledgerRows[1].oltToTjMeters, 795);
  assert.equal(summary.ledgerRows[1].totalOltToUserMeters, 865);
  assert.equal(summary.tjBreakdown[0].oltToTjMeters, 795);
  assert.equal(summary.tjBreakdown[0].minOltDistanceMeters, 865);
  assert.equal(summary.tjBreakdown[0].maxOltDistanceMeters, 890);
  assert.equal(summary.tjBreakdown[0].bestOnuRxDbm, -20.5);
  assert.equal(summary.tjBreakdown[0].worstOnuRxDbm, -23.5);
  assert.equal(summary.tjBreakdown[0].avgOnuRxDbm, -22);
  assert.equal(summary.tjBreakdown[0].avgOltRxDbm, -23.5);
  assert.equal(summary.tjBreakdown[0].signalHealth.level, 'good');
});

test('getCustomerNetworkTelemetry and buildOltDashboardSummary correlate OLT ONU MAC to PPPoE ID via MikroTik callerId', () => {
  const customerWithoutMac: Customer = {
    id: 'cust-no-mac',
    custId: '15088',
    name: 'Selim Sheikh',
    mobile: '01711888888',
    packageName: '30 Mbps',
    netBill: 450,
    balance: 0,
    expDate: '2026-12-28',
    status: 'Active',
    pppoeUsername: 'selim_15088',
    updatedAt: '2026-12-09T00:00:00.000Z',
  };

  const sessions = parseMikrotikSessionsPayload([
    {
      name: 'selim_15088',
      address: '10.20.9.88',
      'caller-id': '4C:5E:0C:AA:BB:CC',
      uptime: '5h 20m',
    },
  ]);

  // OLT ONU only carries MAC address (no custId, no pppoeUsername, no description)
  const onus = parseVsolOltOnuPayload([
    {
      oltId: 'olt-cdata',
      oltName: 'C-Data Rupsha',
      ponPort: 'EPON0/3',
      onuId: '4',
      macOrSn: '4C:5E:0C:AA:BB:CC',
      status: 'Online',
      onuRxDbm: -21.25,
      oltRxDbm: -23.4,
      distanceMeters: 740,
    },
  ]);

  const tel = getCustomerNetworkTelemetry(customerWithoutMac, sessions, onus);
  assert.equal(tel.hasMikrotikMatch, true);
  assert.equal(tel.hasOltMatch, true);
  assert.equal(tel.pppoeUsername, 'selim_15088');
  assert.equal(tel.onuMac, '4C:5E:0C:AA:BB:CC');
  assert.equal(tel.onuRxDbm, -21.25);
  assert.equal(tel.distanceMeters, 740);
  assert.equal(tel.oltName, 'C-Data Rupsha');

  const dash = buildOltDashboardSummary({
    onus,
    mikrotikSessions: sessions,
    customers: [customerWithoutMac],
    referenceDate: '2026-12-10',
  });
  assert.equal(dash.ledgerRows[0].matchedCustomer?.custId, '15088');
  assert.equal(dash.ledgerRows[0].pppoeUsername, 'selim_15088');
  assert.equal(dash.ledgerRows[0].pppoeOnline, true);
});

test('getCustomerLiveLinkState and summarizeCustomerOnlineStats count only portal customers accurately', () => {
  const cOnline: Customer = {
    ...sampleCustomer,
    id: 'c-online',
    custId: '15011',
    pppoeUsername: 'jakir_15011',
  };
  const cOfflineSession: Customer = {
    ...sampleCustomer,
    id: 'c-offline-sess',
    custId: '15012',
    name: 'Sakib',
    pppoeUsername: 'sakib15012@sp',
  };
  const cUnmatchedWithRouter: Customer = {
    ...sampleCustomer,
    id: 'c-unmatched',
    custId: '15019',
    name: 'Alamin',
    pppoeUsername: 'alamin15019@sp',
  };

  const portalList = [cOnline, cOfflineSession, cUnmatchedWithRouter];

  const sessions = parseMikrotikSessionsPayload([
    { name: 'jakir_15011', online: true, uptime: '4h10m', address: '10.10.1.11' },
    { name: 'sakib15012@sp', online: false, offlineSince: '2026-12-10T01:00:00.000Z' },
    { name: 'external_user@sp', online: true, uptime: '9h' }, // foreign user must NOT affect portal counts
  ]);

  assert.equal(getCustomerLiveLinkState(cOnline, sessions).state, 'online');
  assert.equal(getCustomerLiveLinkState(cOfflineSession, sessions).state, 'offline');
  assert.equal(getCustomerLiveLinkState(cUnmatchedWithRouter, sessions).state, 'offline');
  assert.equal(getCustomerLiveLinkState(cUnmatchedWithRouter, []).state, 'unlinked');

  const stats = summarizeCustomerOnlineStats(portalList, sessions);
  assert.equal(stats.total, 3);
  assert.equal(stats.onlineCount, 1);
  assert.equal(stats.offlineCount, 2);
  assert.equal(stats.hasRouterData, true);

  const noSyncStats = summarizeCustomerOnlineStats(portalList, []);
  assert.equal(noSyncStats.total, 3);
  assert.equal(noSyncStats.onlineCount, 0);
  assert.equal(noSyncStats.offlineCount, 0);
  assert.equal(noSyncStats.hasRouterData, false);
});

test('createMikrotikSessionIndex matches exact/base/suffix/mac precedence in O(1) with zero parity drift', () => {
  const mkSessions = parseMikrotikSessionsPayload([
    { name: 'rahim15001@sp', online: true, uptime: '1h', address: '10.0.0.1' },
    { name: 'karim_15002@isp', online: false, lastLog: 'link down' },
    { name: 'user_suffix_only', callerId: 'AA:BB:CC:DD:EE:11', online: true, uptime: '2h' },
    { name: 'demo15099@sp', online: true, uptime: '5m' },
    // Bulk noise sessions
    ...Array.from({ length: 400 }, (_, i) => ({
      name: `bulkuser_${20000 + i}@sp`,
      online: i % 2 === 0,
      uptime: '10m',
    })),
  ]);

  const idx = createMikrotikSessionIndex(mkSessions);

  const exactCust: Customer = {
    ...sampleCustomer,
    id: 'm1',
    custId: '15001',
    pppoeUsername: 'rahim15001@sp',
  };
  const baseCust: Customer = {
    ...sampleCustomer,
    id: 'm2',
    custId: '15002',
    pppoeUsername: 'karim_15002',
  };
  const macCust: Customer = {
    ...sampleCustomer,
    id: 'm3',
    custId: '99999',
    pppoeUsername: '',
    onuMac: 'aa-bb-cc-dd-ee-11',
  };
  const boundarySuffixCust: Customer = {
    ...sampleCustomer,
    id: 'm4',
    custId: '15099',
    pppoeUsername: '',
  };
  const nonBoundaryCust: Customer = {
    ...sampleCustomer,
    id: 'm5',
    custId: '5099', // must NOT match demo15099@sp because char before 5099 is '1' (digit)
    pppoeUsername: '',
  };

  for (const c of [exactCust, baseCust, macCust, boundarySuffixCust, nonBoundaryCust]) {
    const unindexed = getCustomerNetworkTelemetry(c, mkSessions, []);
    const indexed = getCustomerNetworkTelemetry(c, mkSessions, [], idx);
    assert.deepEqual(indexed, unindexed);
    assert.deepEqual(
      getCustomerLiveLinkState(c, mkSessions, idx),
      getCustomerLiveLinkState(c, mkSessions)
    );
  }

  assert.equal(getCustomerLiveLinkState(exactCust, mkSessions, idx).state, 'online');
  assert.equal(getCustomerLiveLinkState(baseCust, mkSessions, idx).state, 'offline');
  assert.equal(getCustomerLiveLinkState(macCust, mkSessions, idx).state, 'online');
  assert.equal(getCustomerLiveLinkState(boundarySuffixCust, mkSessions, idx).state, 'online');
  assert.equal(getCustomerLiveLinkState(nonBoundaryCust, mkSessions, idx).state, 'offline');

  const statsIndexed = summarizeCustomerOnlineStats(
    [exactCust, baseCust, macCust, boundarySuffixCust, nonBoundaryCust],
    mkSessions,
    idx
  );
  assert.equal(statsIndexed.onlineCount, 3);
  assert.equal(statsIndexed.offlineCount, 2);
});

test('classifyOltOnuDiagnostic and summarizeOltOpticalHealth distinguish Good dB, Weak dB, Loss Signal (High dB), and Normal Off (User Off)', () => {
  const onus = parseVsolOltOnuPayload([
    {
      ponPort: 'EPON0/1',
      onuId: '1',
      macOrSn: 'AA:BB:CC:00:01:01',
      status: 'Online',
      onuRxDbm: -19.4,
      oltRxDbm: -21.0,
      distanceMeters: 410,
    },
    {
      ponPort: 'EPON0/1',
      onuId: '2',
      macOrSn: 'AA:BB:CC:00:01:02',
      status: 'Online',
      onuRxDbm: -26.3,
      oltRxDbm: -27.2,
      distanceMeters: 920,
    },
    {
      ponPort: 'EPON0/1',
      onuId: '3',
      macOrSn: 'AA:BB:CC:00:01:03',
      status: 'Online',
      onuRxDbm: -29.8,
      oltRxDbm: -30.5,
      distanceMeters: 1250,
    },
    {
      ponPort: 'EPON0/2',
      onuId: '1',
      macOrSn: 'AA:BB:CC:00:02:01',
      status: 'LOS',
      onuRxDbm: null,
      oltRxDbm: null,
      distanceMeters: 800,
    },
    {
      ponPort: 'EPON0/2',
      onuId: '2',
      macOrSn: 'AA:BB:CC:00:02:02',
      status: 'DyingGasp',
      onuRxDbm: null,
      oltRxDbm: null,
      distanceMeters: 510,
      powerStatus: 'DyingGasp',
    },
    {
      ponPort: 'EPON0/2',
      onuId: '3',
      macOrSn: 'AA:BB:CC:00:02:03',
      status: 'Offline',
      onuRxDbm: null,
      oltRxDbm: null,
      distanceMeters: 620,
    },
  ]);

  // Attach lastKnownOnuRxDbm to verify High-dB drop vs healthy user-off distinction
  onus[4].lastKnownOnuRxDbm = -18.9;
  onus[5].lastKnownOnuRxDbm = -29.4; // Dropped right after High dB -> must be Loss Signal (High dB)

  assert.equal(classifyOltOnuDiagnostic(onus[0]).bucket, 'good_db');
  assert.equal(classifyOltOnuDiagnostic(onus[1]).bucket, 'weak_db');
  assert.equal(classifyOltOnuDiagnostic(onus[2]).bucket, 'loss_high_db');
  assert.equal(classifyOltOnuDiagnostic(onus[3]).bucket, 'loss_high_db');
  assert.equal(classifyOltOnuDiagnostic(onus[4]).bucket, 'normal_off');
  assert.equal(classifyOltOnuDiagnostic(onus[5]).bucket, 'loss_high_db');

  // Normal offline with healthy lastKnownOnuRxDbm should be Normal Off (User Off)
  const healthyUserOff = classifyOltOnuDiagnostic({
    status: 'Offline',
    onuRxDbm: null,
    lastKnownOnuRxDbm: -20.2,
  });
  assert.equal(healthyUserOff.bucket, 'normal_off');

  const summary = summarizeOltOpticalHealth(onus, -28);
  assert.equal(summary.total, 6);
  assert.equal(summary.goodDbCount, 1);
  assert.equal(summary.weakDbCount, 1);
  assert.equal(summary.lossHighDbCount, 3);
  assert.equal(summary.normalOffCount, 1);
  assert.equal(summary.criticalOnlineHighDbCount, 1);
  assert.equal(summary.lossOfflineHighDbCount, 2);
});

