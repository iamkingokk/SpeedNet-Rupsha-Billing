import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  buildMikrotikPublicSnapshot,
  buildNetworkConnectionSummary,
  hasAnyMikrotikEnvConfig,
  isPrivateOrReservedIp,
  maskSecretPreview,
  pullMikrotikRestSessions,
  reconcileMikrotikSessionHistory,
  resolveEffectiveMikrotikConfig,
  syncCustomerStatusesFromMikrotik,
  validateHardwareApiUrlSyntax,
  verifyConstantTimeSecret,
} from './networkApi.js';
import {
  formatDowntimeDuration,
  parseRouterOsTimestampIso,
} from '../src/utils/network.js';
import type { Customer, MikrotikSession } from '../src/types/portal';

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

  const summary = buildNetworkConnectionSummary({
    apiUrl: 'https://mk.example.com',
    username: 'api',
    routerName: 'Core CCR',
    mode: 'rest',
    autoSyncEnabled: true,
  });
  assert.equal(summary.mikrotikConfigured, true);
  assert.equal(summary.mikrotikAutoSync, true);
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

    const summary = buildNetworkConnectionSummary(undefined);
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

test('reconcileMikrotikSessionHistory computes live speed across <=300s intervals and preserves speed on <1s rapid ticks', () => {
  const t0 = '2026-12-17T04:00:00.000Z';
  const t1 = '2026-12-17T04:03:00.000Z'; // 180s later (wider than old 120s window)
  const t2 = '2026-12-17T04:03:00.400Z'; // 0.4s rapid back-to-back tick

  const prev: MikrotikSession[] = [
    {
      id: 's1',
      username: 'pop@sp',
      online: true,
      rxBytes: 1_000_000,
      downloadBytes: 1_000_000,
      txBytes: 500_000,
      uploadBytes: 500_000,
      lastSeenAt: t0,
    },
  ];

  const after180s = reconcileMikrotikSessionHistory(
    prev,
    [
      {
        id: 's1',
        username: 'pop@sp',
        online: true,
        rxBytes: 1_000_000 + 180 * 125_000, // 1 Mbps download
        downloadBytes: 1_000_000 + 180 * 125_000,
        txBytes: 500_000 + 180 * 62_500, // 500 Kbps upload
        uploadBytes: 500_000 + 180 * 62_500,
        lastSeenAt: t1,
      },
    ],
    t1
  );

  assert.equal(after180s[0].downloadRateBps, 1_000_000);
  assert.equal(after180s[0].uploadRateBps, 500_000);

  const afterRapidTick = reconcileMikrotikSessionHistory(
    after180s,
    [
      {
        id: 's1',
        username: 'pop@sp',
        online: true,
        rxBytes: after180s[0].rxBytes,
        downloadBytes: after180s[0].downloadBytes,
        txBytes: after180s[0].txBytes,
        uploadBytes: after180s[0].uploadBytes,
        lastSeenAt: t2,
      },
    ],
    t2
  );

  assert.equal(afterRapidTick[0].downloadRateBps, 1_000_000);
  assert.equal(afterRapidTick[0].uploadRateBps, 500_000);
});
