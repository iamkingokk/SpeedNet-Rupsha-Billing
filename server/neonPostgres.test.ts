import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  getResolvedNeonConfig,
  loadNeonLiveState,
  maskNeonConnectionUrl,
  parseNeonConnectionUrl,
  recordNeonNetworkEvents,
  resetNeonSchemaCacheForTest,
  saveNeonLiveKv,
  testNeonConnection,
} from './neonPostgres.js';

test('parseNeonConnectionUrl validates postgres URLs and masks credentials cleanly', () => {
  const parsed = parseNeonConnectionUrl(
    'postgresql://speednet:supersecret@ep-bold-river-123456-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require'
  );
  assert.ok(parsed);
  assert.equal(parsed.host, 'ep-bold-river-123456-pooler.ap-southeast-1.aws.neon.tech');
  assert.equal(parsed.database, 'neondb');
  assert.equal(
    parsed.sqlEndpoint,
    'https://ep-bold-river-123456-pooler.ap-southeast-1.aws.neon.tech/sql'
  );
  assert.equal(
    parsed.fallbackSqlEndpoint,
    'https://ep-bold-river-123456.ap-southeast-1.aws.neon.tech/sql'
  );
  assert.equal(parsed.connectionString.includes('channel_binding'), false);
  assert.equal(parsed.connectionString.includes('sslmode=require'), true);
  assert.equal(
    maskNeonConnectionUrl(parsed.connectionString),
    'postgresql://••••••@ep-bold-river-123456-pooler.ap-southeast-1.aws.neon.tech/neondb'
  );
  assert.equal(parseNeonConnectionUrl('postgresql://u:p@127.0.0.1/db'), null);
  assert.equal(parseNeonConnectionUrl('https://not-postgres.example.com/db'), null);
});

test('Neon HTTP SQL store creates schema, saves KV/events, and reloads live state', async () => {
  resetNeonSchemaCacheForTest();
  const kvStore = new Map<string, unknown>();
  const eventRows: Array<{ payload: unknown }> = [];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      assert.equal(req.headers['neon-connection-string'] ? true : false, true);
      const parsed = JSON.parse(body) as { query: string; params: unknown[] };
      const q = parsed.query.trim().toUpperCase();
      res.setHeader('Content-Type', 'application/json');
      if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX') || q.startsWith('SELECT 1')) {
        res.end(JSON.stringify({ rows: [{ ok: 1 }], rowCount: 1 }));
        return;
      }
      if (q.startsWith('INSERT INTO SPEEDNET_LIVE_KV')) {
        kvStore.set(String(parsed.params[0]), JSON.parse(String(parsed.params[1])));
        res.end(JSON.stringify({ rows: [], rowCount: 1 }));
        return;
      }
      if (q.startsWith('INSERT INTO SPEEDNET_NETWORK_EVENTS')) {
        eventRows.unshift({ payload: JSON.parse(String(parsed.params[8])) });
        res.end(JSON.stringify({ rows: [], rowCount: 1 }));
        return;
      }
      if (q.startsWith('SELECT KEY, PAYLOAD FROM SPEEDNET_LIVE_KV')) {
        const rows = Array.from(kvStore.entries()).map(([key, payload]) => ({ key, payload }));
        res.end(JSON.stringify({ rows, rowCount: rows.length }));
        return;
      }
      if (q.startsWith('SELECT PAYLOAD FROM SPEEDNET_NETWORK_EVENTS')) {
        res.end(JSON.stringify({ rows: eventRows, rowCount: eventRows.length }));
        return;
      }
      res.statusCode = 400;
      res.end(JSON.stringify({ error: `Unexpected SQL: ${parsed.query}` }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const cfg = parseNeonConnectionUrl(
    'postgresql://speednet:pw@ep-test-123.ap-southeast-1.aws.neon.tech/neondb',
    {
      sqlEndpointOverride: `http://127.0.0.1:${addr.port}/sql`,
      allowLocalEndpoint: true,
    }
  );
  assert.ok(cfg);

  try {
    const ping = await testNeonConnection(cfg);
    assert.equal(ping.ok, true);

    const savedSessions = await saveNeonLiveKv(
      'mikrotik_sessions',
      [{ id: 's1', username: 'rahim@sp', online: false }],
      cfg
    );
    assert.equal(savedSessions, true);

    const savedEvents = await recordNeonNetworkEvents(
      [
        {
          id: 'ev-1',
          type: 'connection_down',
          severity: 'critical',
          title: 'Link Down — Rahim',
          body: 'Offline at দুপুর',
          customerName: 'Rahim',
          pppoeUsername: 'rahim@sp',
          statusLabel: 'PPPoE Offline',
          timestamp: '2026-12-16T07:15:00.000Z',
        },
      ],
      cfg
    );
    assert.equal(savedEvents, true);

    const savedSubs = await saveNeonLiveKv(
      'push_subscriptions',
      [
        {
          id: 'push-1',
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
          keys: { p256dh: 'k1', auth: 'a1' },
          employeeId: 'emp-1',
          employeeName: 'Abu Bakkar',
          employeeRole: 'Admin',
          deviceLabel: 'Chrome Android',
          enabled: false,
          createdAt: '2026-12-16T07:00:00.000Z',
          lastUsedAt: '2026-12-16T07:05:00.000Z',
        },
      ],
      cfg
    );
    assert.equal(savedSubs, true);

    const savedTelemetry = await saveNeonLiveKv(
      'mikrotik_telemetry',
      {
        lastSyncAt: '2026-12-17T03:37:00.000Z',
        lastPingMs: 380,
        routerName: 'Access-3',
        mode: 'native',
      },
      cfg
    );
    assert.equal(savedTelemetry, true);

    const loaded = await loadNeonLiveState(cfg);
    assert.ok(loaded);
    assert.equal(loaded.mikrotikSessions?.length, 1);
    assert.equal(loaded.mikrotikSessions?.[0].username, 'rahim@sp');
    assert.equal(loaded.mikrotikTelemetry?.lastSyncAt, '2026-12-17T03:37:00.000Z');
    assert.equal(loaded.mikrotikTelemetry?.lastPingMs, 380);
    assert.equal(loaded.pushSubscriptions?.length, 1);
    assert.equal(loaded.pushSubscriptions?.[0].enabled, false);
    assert.equal(loaded.networkEvents?.length, 1);
    assert.equal(loaded.networkEvents?.[0].id, 'ev-1');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('getResolvedNeonConfig auto-detects Vercel Neon POSTGRES_URL and DATABASE_URL env aliases', () => {
  const prevNeon = process.env.NEON_DATABASE_URL;
  const prevDb = process.env.DATABASE_URL;
  const prevPg = process.env.POSTGRES_URL;
  const prevEnabled = process.env.NEON_ENABLED;
  try {
    delete process.env.NEON_DATABASE_URL;
    delete process.env.DATABASE_URL;
    delete process.env.NEON_ENABLED;
    process.env.POSTGRES_URL =
      'postgresql://neondb_owner:secret@ep-vercel-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
    const resolved = getResolvedNeonConfig();
    assert.ok(resolved);
    assert.equal(resolved.host, 'ep-vercel-pooler.ap-southeast-1.aws.neon.tech');
    assert.equal(resolved.sqlEndpoint, 'https://ep-vercel-pooler.ap-southeast-1.aws.neon.tech/sql');
  } finally {
    if (prevNeon !== undefined) process.env.NEON_DATABASE_URL = prevNeon;
    else delete process.env.NEON_DATABASE_URL;
    if (prevDb !== undefined) process.env.DATABASE_URL = prevDb;
    else delete process.env.DATABASE_URL;
    if (prevPg !== undefined) process.env.POSTGRES_URL = prevPg;
    else delete process.env.POSTGRES_URL;
    if (prevEnabled !== undefined) process.env.NEON_ENABLED = prevEnabled;
    else delete process.env.NEON_ENABLED;
  }
});
