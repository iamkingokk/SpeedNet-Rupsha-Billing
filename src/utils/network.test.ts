import test from 'node:test';
import assert from 'node:assert/strict';
import type { Customer } from '../types/portal';
import {
  buildCustomerRouterWebLink,
  buildPortalMikrotikCustomerRows,
  classifyOpticalSignal,
  createMikrotikSessionIndex,
  formatDbm,
  formatCombinedBpsRate,
  formatDistanceMeters,
  getCustomerLiveLinkState,
  getCustomerNetworkTelemetry,
  normalizeMacAddress,
  parseMikrotikSessionsPayload,
  parseRouterWebEndpointInput,
  sanitizeRouterWebIp,
  sanitizeRouterWebPort,
  summarizeCustomerOnlineStats,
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

test('getCustomerLiveLinkState and summarizeCustomerOnlineStats track portal customer link status', () => {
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
    { name: 'external_user@sp', online: true, uptime: '9h' },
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
    custId: '5099',
    pppoeUsername: '',
  };

  for (const c of [exactCust, baseCust, macCust, boundarySuffixCust, nonBoundaryCust]) {
    const unindexed = getCustomerNetworkTelemetry(c, mkSessions);
    const indexed = getCustomerNetworkTelemetry(c, mkSessions, idx);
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

test('buildCustomerRouterWebLink builds safe HTTP/HTTPS router login URLs with port', () => {
  const httpLink = buildCustomerRouterWebLink({
    liveIp: '172.19.112.194',
    port: 2020,
    protocol: 'http',
  });
  assert.ok(httpLink);
  assert.equal(httpLink.url, 'http://172.19.112.194:2020');
  assert.equal(httpLink.alternateUrl, 'https://172.19.112.194:2020');
  assert.equal(httpLink.displayAddress, '172.19.112.194:2020');
  assert.equal(httpLink.source, 'live');

  const httpsLink = buildCustomerRouterWebLink({
    liveIp: '172.19.112.194',
    port: 2020,
    protocol: 'https',
  });
  assert.ok(httpsLink);
  assert.equal(httpsLink.url, 'https://172.19.112.194:2020');
  assert.equal(httpsLink.alternateUrl, 'http://172.19.112.194:2020');

  // Auto-selects HTTPS for standard TLS ports when protocol not explicitly specified
  const autoTls = buildCustomerRouterWebLink({
    liveIp: '172.19.112.194',
    port: 8443,
  });
  assert.equal(autoTls?.url, 'https://172.19.112.194:8443');

  // Custom IP overrides live IP cleanly
  const customOverride = buildCustomerRouterWebLink({
    liveIp: '10.0.0.10',
    customIp: '172.19.112.194',
    port: 2020,
    protocol: 'https',
  });
  assert.equal(customOverride?.url, 'https://172.19.112.194:2020');
  assert.equal(customOverride?.source, 'custom');

  // Rejects unsafe or malformed inputs
  assert.equal(sanitizeRouterWebIp('javascript:alert(1)'), undefined);
  assert.equal(sanitizeRouterWebIp('172.19.112.999'), undefined);
  assert.equal(sanitizeRouterWebPort('99999'), undefined);
  assert.equal(sanitizeRouterWebPort(':2020'), 2020);

  // Parses pasted endpoints cleanly
  assert.deepEqual(parseRouterWebEndpointInput('https://172.19.112.194:2020/login'), {
    protocol: 'https',
    ip: '172.19.112.194',
    port: 2020,
  });
  assert.deepEqual(parseRouterWebEndpointInput('172.19.112.194:2020'), {
    ip: '172.19.112.194',
    port: 2020,
  });
});
