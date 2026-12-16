import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  buildDemoVsolOnus,
  buildMikrotikPublicSnapshot,
  buildNetworkConnectionSummary,
  buildVsolOltPublicSnapshot,
  correlateOltOnusWithMikrotikAndCustomers,
  hasAnyMikrotikEnvConfig,
  isPrivateOrReservedIp,
  maskSecretPreview,
  mergeIncomingVsolOnus,
  pullMikrotikRestSessions,
  reconcileMikrotikSessionHistory,
  resolveEffectiveMikrotikConfig,
  resolveOltPonPorts,
  resolveStoredOlts,
  syncCustomerStatusesFromMikrotik,
  validateHardwareApiUrlSyntax,
  verifyConstantTimeSecret,
} from './networkApi.js';
import {
  findMatchingCustomerForSession,
  formatDowntimeDuration,
  getCustomerNetworkTelemetry,
  parseRouterOsTimestampIso,
} from '../src/utils/network.js';
import type { Customer, MikrotikSession, VsolOnuRecord } from '../src/types/portal';

test('isPrivateOrReservedIp identifies loopback, RFC1918, CGNAT, and metadata IPs', () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.88.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('172.16.5.1'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('100.64.0.5'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('103.145.10.22'), false);
});

test('validateHardwareApiUrlSyntax blocks private/loopback URLs and allows public HTTPS/HTTP endpoints', () => {
  assert.equal(validateHardwareApiUrlSyntax('http://192.168.88.1/rest').ok, false);
  assert.equal(validateHardwareApiUrlSyntax('http://127.0.0.1:8080').ok, false);
  assert.equal(validateHardwareApiUrlSyntax('https://user:pass@router.example.com').ok, false);
  assert.equal(validateHardwareApiUrlSyntax('ftp://router.example.com').ok, false);
  assert.equal(validateHardwareApiUrlSyntax('https://router.speednet.example.com:8443/rest').ok, true);
});

test('maskSecretPreview and verifyConstantTimeSecret protect secrets properly', () => {
  assert.equal(maskSecretPreview('mk_1234567890abcdef'), 'mk_1••••cdef');
  assert.equal(verifyConstantTimeSecret('mk_secret_token', 'mk_secret_token'), true);
  assert.equal(verifyConstantTimeSecret('wrong', 'mk_secret_token'), false);
  assert.equal(verifyConstantTimeSecret('', ''), false);
});

test('syncCustomerStatusesFromMikrotik auto-updates customer Active/Expired status and PPPoE ID', () => {
  const customers: Customer[] = [
    {
      id: 'c1',
      custId: '15011',
      name: 'Jakir',
      mobile: '01711000011',
      packageName: '50 Mbps',
      netBill: 525,
      balance: 0,
      expDate: '2026-12-20',
      status: 'Expired',
      pppoeUsername: 'jakir_15011',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'c2',
      custId: '15012',
      name: 'Karim',
      mobile: '01811000012',
      packageName: '30 Mbps',
      netBill: 400,
      balance: -400,
      expDate: '2026-12-10',
      status: 'Active',
      pppoeUsername: 'karim_15012',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  const sessions: MikrotikSession[] = [
    {
      id: 'mk-1',
      username: 'jakir_15011',
      online: true,
      accountStatus: 'Active',
    },
    {
      id: 'mk-2',
      username: 'karim_15012',
      online: false,
      disabled: true,
      accountStatus: 'Expired',
      lastLog: '2026-12-09 18:00',
    },
  ];

  const changed = syncCustomerStatusesFromMikrotik(customers, sessions, '2026-12-09');
  assert.equal(changed, true);
  assert.equal(customers[0].status, 'Active');
  assert.equal(customers[1].status, 'Expired');
  assert.equal(customers[1].lastLogout, '2026-12-09 18:00');

  const summary = buildNetworkConnectionSummary(
    {
      apiUrl: 'https://mk.example.com',
      username: 'api',
      routerName: 'Core CCR',
      mode: 'rest',
      autoSyncEnabled: true,
    },
    undefined
  );
  assert.equal(summary.mikrotikConfigured, true);
  assert.equal(summary.mikrotikAutoSync, true);
  assert.equal(summary.oltConfigured, false);
});

test('buildDemoVsolOnus includes consistent OLT->TJ and TJ->User fiber distances', () => {
  const demoOnus = buildDemoVsolOnus([]);
  assert.equal(demoOnus.length, 6);
  const tj3Onus = demoOnus.filter((o) => o.tjNumber === 'TJ-03');
  assert.equal(tj3Onus.length, 2);
  assert.equal(tj3Onus[0].oltToTjMeters, 795);
  assert.equal(tj3Onus[0].tjDistanceMeters, 95);
  assert.equal(tj3Onus[0].distanceMeters, 890);
  assert.equal(tj3Onus[1].oltToTjMeters, 795);
  assert.equal(tj3Onus[1].tjDistanceMeters, 70);
  assert.equal(tj3Onus[1].distanceMeters, 865);
});

test('mergeIncomingVsolOnus preserves saved TJ box, distances, and PPPoE links during live OLT refresh', () => {
  const existing = [
    {
      id: 'onu-saved-1',
      ponPort: 'EPON0/1',
      onuId: '1',
      onuName: 'Jakir-15011',
      macOrSn: 'E0:67:B3:11:22:33',
      status: 'Online' as const,
      onuRxDbm: -19.5,
      oltRxDbm: -21.2,
      distanceMeters: 420,
      tjNumber: 'TJ-01',
      oltToTjMeters: 365,
      tjDistanceMeters: 55,
      custId: '15011',
      pppoeUsername: 'jakir_15011',
    },
  ];

  // Fresh live OLT poll only sends optical signal & updated distance (no TJ or PPPoE fields)
  const incoming = [
    {
      id: 'vsol-live-99',
      ponPort: 'EPON0/1',
      onuId: '1',
      macOrSn: 'e0:67:b3:11:22:33',
      status: 'LOS' as const,
      onuRxDbm: -32.1,
      oltRxDbm: null,
      distanceMeters: 422,
    },
  ];

  const merged = mergeIncomingVsolOnus(existing, incoming);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'onu-saved-1');
  assert.equal(merged[0].status, 'LOS');
  assert.equal(merged[0].onuRxDbm, -32.1);
  assert.equal(merged[0].distanceMeters, 422);
  assert.equal(merged[0].tjNumber, 'TJ-01');
  assert.equal(merged[0].oltToTjMeters, 365);
  assert.equal(merged[0].tjDistanceMeters, 55);
  assert.equal(merged[0].custId, '15011');
  assert.equal(merged[0].pppoeUsername, 'jakir_15011');
});

test('correlateOltOnusWithMikrotikAndCustomers binds OLT ONU MAC via MikroTik callerId to PPPoE ID and Customer', () => {
  const customers: Customer[] = [
    {
      id: 'c-10',
      custId: '15099',
      name: 'Rahim Mia',
      mobile: '01711999999',
      packageName: '40 Mbps',
      netBill: 500,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      pppoeUsername: 'rahim_15099',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];
  const sessions: MikrotikSession[] = [
    {
      id: 'mk-10',
      username: 'rahim_15099',
      online: true,
      callerId: 'AA:BB:CC:11:22:33',
      ipAddress: '10.20.5.99',
    },
    {
      id: 'mk-11',
      username: 'unlisted_pppoe_user',
      online: true,
      callerId: 'DD:EE:FF:44:55:66',
      ipAddress: '10.20.5.100',
    },
  ];
  const onus = [
    {
      id: 'onu-cdata-1',
      oltId: 'olt-1',
      oltName: 'C-Data Main',
      vendor: 'C-Data' as const,
      ponPort: 'EPON0/1',
      onuId: '5',
      macOrSn: 'aa:bb:cc:11:22:33',
      status: 'Online' as const,
      onuRxDbm: -20.2,
      oltRxDbm: -22.0,
      distanceMeters: 540,
    },
    {
      id: 'onu-bdcom-2',
      oltId: 'olt-2',
      oltName: 'BDCOM Branch',
      vendor: 'BDCOM' as const,
      ponPort: 'EPON0/2',
      onuId: '8',
      macOrSn: '00:11:22:33:44:55',
      clientMacs: ['DD:EE:FF:44:55:66'],
      status: 'Online' as const,
      onuRxDbm: -22.5,
      oltRxDbm: -24.1,
      distanceMeters: 780,
    },
  ];

  const corr = correlateOltOnusWithMikrotikAndCustomers({
    onus,
    mikrotikSessions: sessions,
    customers,
  });

  assert.equal(corr.matchedPppoeCount, 2);
  assert.equal(corr.customersChanged, true);
  assert.equal(corr.onus[0].pppoeUsername, 'rahim_15099');
  assert.equal(corr.onus[0].custId, '15099');
  assert.equal(customers[0].onuMac, 'AA:BB:CC:11:22:33');
  // Second ONU matched via learned clientMac -> MikroTik callerId even without billing customer
  assert.equal(corr.onus[1].pppoeUsername, 'unlisted_pppoe_user');
});

test('multi-OLT snapshot & mergeIncomingVsolOnus isolate per-OLT ONUs and mask webPassword', () => {
  const existing = [
    {
      id: 'onu-olt1-1',
      oltId: 'olt-1',
      ponPort: 'EPON0/1',
      onuId: '1',
      macOrSn: 'AA:AA:AA:00:00:01',
      status: 'Online' as const,
      onuRxDbm: -19,
      oltRxDbm: -21,
      distanceMeters: 300,
    },
    {
      id: 'onu-olt2-1',
      oltId: 'olt-2',
      ponPort: 'EPON0/1',
      onuId: '1',
      macOrSn: 'BB:BB:BB:00:00:02',
      status: 'Online' as const,
      onuRxDbm: -21,
      oltRxDbm: -23,
      distanceMeters: 600,
    },
  ];
  const merged = mergeIncomingVsolOnus(
    existing,
    [
      {
        id: 'new-olt1-1',
        oltId: 'olt-1',
        ponPort: 'EPON0/1',
        onuId: '1',
        macOrSn: 'AA:AA:AA:00:00:01',
        status: 'LOS' as const,
        onuRxDbm: -31,
        oltRxDbm: null,
        distanceMeters: 305,
      },
    ],
    'olt-1'
  );
  assert.equal(merged.length, 2);
  assert.ok(merged.some((o) => o.oltId === 'olt-2' && o.macOrSn === 'BB:BB:BB:00:00:02'));
  assert.ok(merged.some((o) => o.oltId === 'olt-1' && o.status === 'LOS'));

  const snap = buildVsolOltPublicSnapshot(undefined, merged, [
    {
      id: 'olt-1',
      clientOwner: 'SpeedNet Rupsha',
      name: 'Main HSGQ',
      ipHost: '192.168.10.2',
      vendor: 'HSGQ',
      snmpCommunity: 'public',
      snmpPort: 161,
      snmpProfile: 'HSGQ EPON',
      webTelnetUser: 'admin',
      webPassword: 'super-secret-password',
      httpPort: 80,
      enabled: true,
      mode: 'snmp',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ]);
  assert.equal(snap.olts.length, 1);
  assert.equal(snap.olts[0].hasWebPassword, true);
  assert.equal(snap.olts[0].hasSnmpCommunity, true);
  assert.equal(snap.olts[0].snmpCommunity, 'public');
  assert.equal(snap.olts[0].onuCount, 1);
  assert.equal((snap.olts[0] as unknown as Record<string, unknown>).webPassword, undefined);
});

test('Customer ID (15000) or PPPoE (bakkar15000@sp) matches MikroTik, carries MAC to OLT ONU ledger, and updates full telemetry', () => {
  const customers: Customer[] = [
    {
      id: 'c-other',
      custId: '5000',
      name: 'Other User',
      mobile: '01700000001',
      packageName: '20 Mbps',
      netBill: 500,
      balance: 0,
      expDate: '2026-12-30',
      status: 'Active',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'c-bakkar',
      custId: '15000',
      name: 'Abu Bakkar',
      mobile: '01700015000',
      packageName: '50 Mbps',
      netBill: 1000,
      balance: 0,
      expDate: '2026-12-30',
      status: 'Active',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  const sessions: MikrotikSession[] = [
    {
      id: 'mk-bakkar',
      username: 'bakkar15000@sp',
      online: true,
      ipAddress: '10.10.15.2',
      callerId: 'EC:41:18:AA:BB:CC',
      uptime: '3d 04:12:00',
      uploadBytes: 524_288_000,
      downloadBytes: 2_147_483_648,
      accountStatus: 'Active',
    },
  ];

  // 1) Smart suffix boundary avoids collision ("5000" must NOT match "bakkar15000@sp")
  const matchedCust = findMatchingCustomerForSession(sessions[0], customers);
  assert.equal(matchedCust?.id, 'c-bakkar');

  // 2) MikroTik callerId MAC matches OLT ONU and binds customer + PPPoE ID + OLT optical telemetry
  const onus: VsolOnuRecord[] = [
    {
      id: 'olt-onu-15000',
      ponPort: 'EPON0/2',
      onuId: '7',
      macOrSn: 'ec41.18aa.bbcc',
      status: 'Online',
      onuRxDbm: -19.8,
      oltRxDbm: -22.1,
      distanceMeters: 640,
    },
  ];

  syncCustomerStatusesFromMikrotik(customers, sessions, '2026-12-10');
  const corr = correlateOltOnusWithMikrotikAndCustomers({
    onus,
    mikrotikSessions: sessions,
    customers,
  });

  assert.equal(corr.onus[0].pppoeUsername, 'bakkar15000@sp');
  assert.equal(corr.onus[0].custId, '15000');
  assert.equal(customers[1].pppoeUsername, 'bakkar15000@sp');
  assert.equal(customers[1].onuMac, 'EC:41:18:AA:BB:CC');

  const tel = getCustomerNetworkTelemetry(customers[1], sessions, corr.onus);
  assert.equal(tel.online, true);
  assert.equal(tel.uptime, '3d 04:12:00');
  assert.equal(tel.uploadBytes, 524_288_000);
  assert.equal(tel.downloadBytes, 2_147_483_648);
  assert.equal(tel.onuRxDbm, -19.8);
  assert.equal(tel.ponPort, 'EPON0/2');
  assert.equal(tel.totalOltDistanceMeters, 640);
});

test('reconcileMikrotikSessionHistory computes live throughput rates, retains MAC on disconnect, and tracks Downtime', () => {
  const t1 = '2026-12-10T09:00:00.000Z';
  const t2 = '2026-12-10T09:00:10.000Z';
  const t3 = '2026-12-10T09:05:10.000Z';

  const poll1: MikrotikSession[] = [
    {
      id: 's-1',
      username: 'bakkar15000@sp',
      online: true,
      callerId: 'AA:BB:CC:DD:EE:01',
      uptime: '1h',
      rxBytes: 1_000_000,
      downloadBytes: 1_000_000,
      txBytes: 500_000,
      uploadBytes: 500_000,
      lastSeenAt: t1,
    },
  ];

  // After 10 seconds online (+1,250,000 bytes DL => 1 Mbps, +250,000 bytes UL => 200 Kbps)
  const poll2 = reconcileMikrotikSessionHistory(
    poll1,
    [
      {
        id: 's-1',
        username: 'bakkar15000@sp',
        online: true,
        callerId: 'AA:BB:CC:DD:EE:01',
        uptime: '1h10s',
        rxBytes: 2_250_000,
        downloadBytes: 2_250_000,
        txBytes: 750_000,
        uploadBytes: 750_000,
      },
    ],
    t2
  );
  assert.equal(poll2[0].downloadRateBps, 1_000_000);
  assert.equal(poll2[0].uploadRateBps, 200_000);

  // User drops out of /ppp/active (active-only pull returns empty): retains MAC & marks Offline with offlineSince = t3
  const poll3 = reconcileMikrotikSessionHistory(poll2, [], t3);
  assert.equal(poll3.length, 1);
  assert.equal(poll3[0].online, false);
  assert.equal(poll3[0].callerId, 'AA:BB:CC:DD:EE:01');
  assert.equal(poll3[0].offlineSince, t3);

  const down = formatDowntimeDuration(
    parseRouterOsTimestampIso('dec/10/2026 09:00:00', Date.parse(t3)),
    undefined,
    Date.parse(t3)
  );
  assert.ok(down);
});

test('pullMikrotikRestSessions reads /rest/ppp/active, /rest/ppp/secret, and /rest/interface Upload/Download bytes', async () => {
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url?.startsWith('/rest/ppp/active')) {
      res.end(
        JSON.stringify([
          {
            '.id': '*1',
            name: 'bakkar15000@sp',
            address: '10.10.2.25',
            'caller-id': 'AA:11:22:33:44:55',
            uptime: '45m10s',
            service: 'pppoe',
          },
        ])
      );
      return;
    }
    if (req.url?.startsWith('/rest/interface')) {
      res.end(
        JSON.stringify([
          {
            name: '<pppoe-bakkar15000@sp>',
            'rx-byte': '987654321',
            'tx-byte': '123456789',
          },
        ])
      );
      return;
    }
    if (req.url?.startsWith('/rest/ppp/secret')) {
      res.end(
        JSON.stringify([
          { '.id': '*1', name: 'bakkar15000@sp', profile: '50Mbps', disabled: 'false' },
          {
            '.id': '*2',
            name: 'offline_15001@sp',
            profile: '20Mbps',
            'last-caller-id': 'BB:11:22:33:44:66',
            'last-logged-out': 'dec/10/2026 12:00:00',
          },
        ])
      );
      return;
    }
    res.statusCode = 404;
    res.end('[]');
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address() as AddressInfo;

  try {
    const res = await pullMikrotikRestSessions({
      apiUrl: `http://127.0.0.1:${port}`,
      username: 'api',
      password: 'pw',
      allowPrivateLan: true,
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.sessions.length, 2);
      const active = res.sessions.find((s) => s.username === 'bakkar15000@sp');
      assert.ok(active);
      assert.equal(active.online, true);
      assert.equal(active.downloadBytes, 987_654_321);
      assert.equal(active.uploadBytes, 123_456_789);
      assert.equal(active.profile, '50Mbps');

      const offline = res.sessions.find((s) => s.username === 'offline_15001@sp');
      assert.ok(offline);
      assert.equal(offline.online, false);
      assert.equal(offline.callerId, 'BB:11:22:33:44:66');
      assert.ok(offline.offlineSince);
    }
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test('resolveStoredOlts respects empty deleted olts array and strips repeated vendor prefixes', () => {
  const legacy = {
    apiUrl: 'http://192.168.10.2',
    oltModel: 'VSOL · VSOL · Rupsha Demo OLT',
    username: 'admin',
    password: '',
    opticalEndpointPath: '/api/olt/onus',
    mode: 'api' as const,
    autoSyncEnabled: true,
    isDemoPreview: true,
  };
  // After explicit deletion (olts === []), must NOT resurrect legacy/demo OLT
  assert.deepEqual(resolveStoredOlts(legacy, []), []);

  // Legacy migration when olts === undefined cleans repeated "VSOL · VSOL · " prefix
  const migrated = resolveStoredOlts(legacy, undefined);
  assert.equal(migrated.length, 1);
  assert.equal(migrated[0].name, 'Rupsha Demo OLT');
});

test('resolveOltPonPorts & buildNetworkConnectionSummary use detected OLT ports, not a configured port-count guess', () => {
  const ports = resolveOltPonPorts(
    { snmpProfile: 'VSOL EPON', ponPortCount: 8, ponPorts: ['EPON0/1', 'EPON0/3'] },
    [
      {
        id: 'onu-1',
        ponPort: 'EPON0/1',
        onuId: '1',
        macOrSn: 'AA:BB:CC:00:00:01',
        status: 'Online',
        onuRxDbm: -19.5,
        oltRxDbm: -22.0,
        distanceMeters: 400,
      },
    ]
  );
  assert.deepEqual(ports, ['EPON0/1', 'EPON0/3']);
  assert.deepEqual(
    resolveOltPonPorts({ snmpProfile: 'VSOL EPON', ponPortCount: 16, ponPorts: [] }, [
      {
        id: 'onu-live',
        ponPort: 'EPON0/5',
        onuId: '4',
        macOrSn: 'AA:BB:CC:DD:EE:FF',
        status: 'Online',
        onuRxDbm: -19.8,
        oltRxDbm: null,
        distanceMeters: null,
      },
    ]),
    ['EPON0/5']
  );

  const summary = buildNetworkConnectionSummary(undefined, undefined, [
    {
      id: 'olt-1',
      clientOwner: 'SpeedNet Rupsha',
      name: 'Main OLT',
      ipHost: '192.168.10.2',
      vendor: 'VSOL',
      snmpCommunity: 'public',
      snmpPort: 161,
      snmpProfile: 'VSOL EPON',
      webTelnetUser: 'admin',
      httpPort: 80,
      enabled: true,
      mode: 'snmp',
      ponPortCount: 8,
      ponPorts: ['EPON0/1', 'EPON0/3'],
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    },
  ]);
  assert.equal(summary.oltPonPortCount, 2);
  assert.deepEqual(summary.oltPonPorts, ['EPON0/1', 'EPON0/3']);
});

test('resolveEffectiveMikrotikConfig and buildMikrotikPublicSnapshot persist config via MIKROTIK_* env vars', () => {
  const keys = [
    'MIKROTIK_API_URL',
    'MIKROTIK_MODE',
    'MIKROTIK_ROUTER_NAME',
    'MIKROTIK_API_PORT',
    'MIKROTIK_USE_SSL',
    'MIKROTIK_USERNAME',
    'MIKROTIK_PASSWORD',
    'MIKROTIK_INGEST_SECRET',
    'MIKROTIK_AUTO_SYNC',
    'MIKROTIK_POLLING_INTERVAL_SEC',
  ] as const;
  const backup: Record<string, string | undefined> = {};
  for (const k of keys) backup[k] = process.env[k];

  try {
    process.env.MIKROTIK_API_URL = 'https://core.speednet.example.com';
    process.env.MIKROTIK_MODE = 'hybrid';
    process.env.MIKROTIK_ROUTER_NAME = 'Vercel Core CCR';
    process.env.MIKROTIK_API_PORT = '8729';
    process.env.MIKROTIK_USE_SSL = 'true';
    process.env.MIKROTIK_USERNAME = 'mk-api';
    process.env.MIKROTIK_PASSWORD = 'mk-env-password';
    process.env.MIKROTIK_INGEST_SECRET = 'mk_env_secret_12345';
    process.env.MIKROTIK_AUTO_SYNC = 'true';
    process.env.MIKROTIK_POLLING_INTERVAL_SEC = '5';

    assert.equal(hasAnyMikrotikEnvConfig(), true);

    const resolved = resolveEffectiveMikrotikConfig(undefined);
    assert.equal(resolved.apiUrl, 'https://core.speednet.example.com');
    assert.equal(resolved.mode, 'hybrid');
    assert.equal(resolved.routerName, 'Vercel Core CCR');
    assert.equal(resolved.apiPort, 8729);
    assert.equal(resolved.useSsl, true);
    assert.equal(resolved.username, 'mk-api');
    assert.equal(resolved.password, 'mk-env-password');
    assert.equal(resolved.ingestSecret, 'mk_env_secret_12345');
    assert.equal(resolved.autoSyncEnabled, true);
    assert.equal(resolved.pollingIntervalSec, 5);

    const disconnected = resolveEffectiveMikrotikConfig({
      apiUrl: '',
      username: '',
      routerName: 'SpeedNet Core MikroTik',
      mode: 'rest',
      autoSyncEnabled: false,
      isDisconnected: true,
    });
    assert.equal(disconnected.apiUrl, '');
    assert.equal(disconnected.password, '');
    assert.equal(disconnected.ingestSecret, '');
    assert.equal(disconnected.autoSyncEnabled, false);
    assert.equal(disconnected.realTimePushEnabled, false);

    const disconnectedSnapshot = buildMikrotikPublicSnapshot(
      { ...disconnected },
      [],
      { hasEnvConfig: true }
    );
    assert.equal(disconnectedSnapshot.configured, false);
    assert.equal(disconnectedSnapshot.autoSyncEnabled, false);
    assert.equal(disconnectedSnapshot.hasEnvConfig, true);

    const snap = buildMikrotikPublicSnapshot(undefined, [], {
      persistedVia: 'env',
      isServerless: true,
    });
    assert.equal(snap.configured, true);
    assert.equal(snap.hasPassword, true);
    assert.equal(snap.persistedVia, 'env');
    assert.equal(snap.isServerless, true);
    assert.equal(snap.routerName, 'Vercel Core CCR');
    assert.equal(snap.mode, 'hybrid');
    assert.equal(snap.apiPort, 8729);
    assert.equal(snap.useSsl, true);
    assert.equal(snap.pollingIntervalSec, 5);

    const summary = buildNetworkConnectionSummary(undefined, undefined);
    assert.equal(summary.mikrotikConfigured, true);
    assert.equal(summary.mikrotikRouterName, 'Vercel Core CCR');
    assert.equal(summary.mikrotikMode, 'hybrid');
    assert.equal(summary.mikrotikAutoSync, true);
    assert.equal(summary.mikrotikPollingSec, 5);
  } finally {
    for (const k of keys) {
      if (backup[k] === undefined) delete process.env[k];
      else process.env[k] = backup[k];
    }
  }
});

test('correlateOltOnusWithMikrotikAndCustomers matches Google Sheet customer.onuMac directly and mergeIncomingVsolOnus preserves lastKnownOnuRxDbm', () => {
  const sheetCustomers: Customer[] = [
    {
      id: 'sheet-c1',
      custId: '15077',
      name: 'Rupsha Fiber User',
      mobile: '01711007777',
      packageName: '40 Mbps',
      netBill: 600,
      balance: 0,
      expDate: '2026-12-30',
      status: 'Active',
      pppoeUsername: 'rupsha15077',
      onuMac: 'C4:70:0B:12:34:56',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  // MikroTik router has a DIFFERENT WAN MAC on callerId, so Google Sheet onuMac must match directly
  const mkSessions: MikrotikSession[] = [
    {
      id: 'mk-77',
      username: 'rupsha15077',
      online: true,
      callerId: '99:88:77:66:55:44',
      ipAddress: '10.10.77.2',
    },
  ];

  const poll1Onus: VsolOnuRecord[] = [
    {
      id: 'onu-77',
      oltId: 'olt-main',
      ponPort: 'EPON0/1',
      onuId: '4',
      macOrSn: 'c470.0b12.3456',
      status: 'Online',
      onuRxDbm: -29.3,
      oltRxDbm: -30.1,
      distanceMeters: 845,
    },
  ];

  const corr = correlateOltOnusWithMikrotikAndCustomers({
    onus: poll1Onus,
    mikrotikSessions: mkSessions,
    customers: sheetCustomers,
  });
  assert.equal(corr.onus[0].custId, '15077');
  assert.equal(corr.onus[0].pppoeUsername, 'rupsha15077');
  assert.equal(corr.matchedPppoeCount, 1);

  const mergedPoll1 = mergeIncomingVsolOnus([], corr.onus, 'olt-main');
  assert.equal(mergedPoll1[0].lastKnownOnuRxDbm, -29.3);

  // Next poll: ONU goes Offline with null live onuRxDbm -> lastKnownOnuRxDbm (-29.3) MUST be preserved
  const poll2Onus: VsolOnuRecord[] = [
    {
      id: 'onu-77',
      oltId: 'olt-main',
      ponPort: 'EPON0/1',
      onuId: '4',
      macOrSn: 'C4:70:0B:12:34:56',
      status: 'Offline',
      onuRxDbm: null,
      oltRxDbm: null,
      distanceMeters: null,
    },
  ];

  const mergedPoll2 = mergeIncomingVsolOnus(mergedPoll1, poll2Onus, 'olt-main');
  assert.equal(mergedPoll2[0].onuRxDbm, null);
  assert.equal(mergedPoll2[0].lastKnownOnuRxDbm, -29.3);
  assert.equal(mergedPoll2[0].distanceMeters, 845);
});

