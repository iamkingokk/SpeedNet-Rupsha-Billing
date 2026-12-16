import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  buildRestRootUrl,
  buildSingleWebhookSessionUpdate,
  decodeRouterOsLength,
  encodeRouterOsLength,
  encodeRouterOsSentence,
  encodeRouterOsWord,
  extractRouterOsSentences,
  parseRouterOsSentenceReply,
  pullMikrotikNativeSessions,
  testMikrotikConnection,
} from './mikrotikClient.js';
import { parseMikrotikSyslogPacket, syslogMatchesTopics } from './mikrotikSyslog.js';
import { buildMikrotikPublicSnapshot, buildNetworkConnectionSummary } from './networkApi.js';
import type { MikrotikSession } from '../src/types/portal';

test('RouterOS binary length & sentence encode/decode handles multi-byte lengths cleanly', () => {
  for (const len of [0, 1, 127, 128, 16383, 16384]) {
    const encoded = encodeRouterOsLength(len);
    const decoded = decodeRouterOsLength(encoded, 0);
    assert.ok(decoded);
    assert.equal(decoded.length, len);
    assert.equal(decoded.bytesRead, encoded.length);
  }

  const s1 = encodeRouterOsSentence(['!re', '=name=karim_101', '=address=10.10.1.50']);
  const s2 = encodeRouterOsSentence(['!done']);
  const combined = Buffer.concat([s1, s2, encodeRouterOsWord('/partial')]);

  const extracted = extractRouterOsSentences(combined);
  assert.equal(extracted.sentences.length, 2);
  assert.deepEqual(extracted.sentences[0], ['!re', '=name=karim_101', '=address=10.10.1.50']);
  assert.deepEqual(extracted.sentences[1], ['!done']);
  assert.ok(extracted.remaining.length > 0);

  const parsed = parseRouterOsSentenceReply(extracted.sentences[0]);
  assert.equal(parsed.type, '!re');
  assert.equal(parsed.data.name, 'karim_101');
  assert.equal(parsed.data.address, '10.10.1.50');
});

test('buildRestRootUrl normalizes host/port REST URLs cleanly', () => {
  assert.equal(buildRestRootUrl('https://router.example.com'), 'https://router.example.com/rest');
  assert.equal(buildRestRootUrl('https://router.example.com/rest/'), 'https://router.example.com/rest');
  assert.equal(
    buildRestRootUrl('http://192.168.88.1:8080/rest/ppp/active'),
    'http://192.168.88.1:8080/rest'
  );
});

test('pullMikrotikNativeSessions & testMikrotikConnection talk to RouterOS TCP API socket', async () => {
  const server = net.createServer((socket) => {
    let rxBuf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      const { sentences, remaining } = extractRouterOsSentences(rxBuf);
      rxBuf = Buffer.from(remaining);
      for (const words of sentences) {
        const cmd = words[0];
        if (cmd === '/login') {
          socket.write(encodeRouterOsSentence(['!done']));
        } else if (cmd === '/system/resource/print') {
          socket.write(
            encodeRouterOsSentence([
              '!re',
              '=version=7.16.2 (stable)',
              '=board-name=CCR2004-1G-12S+2XS',
              '=cpu-load=12',
              '=uptime=4d12:15:00',
            ])
          );
          socket.write(encodeRouterOsSentence(['!done']));
        } else if (cmd === '/system/identity/print') {
          socket.write(encodeRouterOsSentence(['!re', '=name=Rupsha-Core-GW']));
          socket.write(encodeRouterOsSentence(['!done']));
        } else if (cmd === '/ppp/active/print') {
          socket.write(
            encodeRouterOsSentence([
              '!re',
              '=name=rahim_101',
              '=address=10.10.5.21',
              '=caller-id=aa:bb:cc:dd:ee:01',
              '=uptime=1h25m',
              '=service=pppoe',
            ])
          );
          socket.write(encodeRouterOsSentence(['!done']));
        } else {
          socket.write(encodeRouterOsSentence(['!done']));
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const testRes = await testMikrotikConnection({
      apiUrl: '127.0.0.1',
      apiPort: port,
      useSsl: false,
      username: 'speednet-api',
      password: 'secret',
      mode: 'native',
      allowPrivateLan: true,
    });
    assert.equal(testRes.ok, true);
    assert.equal(testRes.transport, 'native');
    assert.equal(testRes.routerInfo?.version, '7.16.2 (stable)');
    assert.equal(testRes.routerInfo?.boardName, 'CCR2004-1G-12S+2XS');
    assert.equal(testRes.routerInfo?.cpuLoad, 12);
    assert.equal(testRes.routerInfo?.routerIdentity, 'Rupsha-Core-GW');

    const pullRes = await pullMikrotikNativeSessions({
      apiUrl: '127.0.0.1',
      apiPort: port,
      useSsl: false,
      username: 'speednet-api',
      password: 'secret',
      allowPrivateLan: true,
    });
    assert.equal(pullRes.ok, true);
    if (pullRes.ok) {
      assert.equal(pullRes.sessions.length, 1);
      assert.equal(pullRes.sessions[0].username, 'rahim_101');
      assert.equal(pullRes.sessions[0].online, true);
      assert.equal(pullRes.sessions[0].callerId, 'AA:BB:CC:DD:EE:01');
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('buildSingleWebhookSessionUpdate handles instant on-up and on-down transitions', () => {
  const initial: MikrotikSession[] = [
    {
      id: 'sess-1',
      username: 'salma_202',
      online: false,
      lastLog: 'Previous disconnect',
    },
  ];

  const afterUp = buildSingleWebhookSessionUpdate({
    existingSessions: initial,
    username: 'salma_202',
    online: true,
    ipAddress: '10.10.2.88',
    callerId: '11-22-33-44-55-66',
    uptime: '00:00:05',
  });
  assert.equal(afterUp.length, 1);
  assert.equal(afterUp[0].online, true);
  assert.equal(afterUp[0].ipAddress, '10.10.2.88');
  assert.equal(afterUp[0].callerId, '11:22:33:44:55:66');

  const afterDown = buildSingleWebhookSessionUpdate({
    existingSessions: afterUp,
    username: 'salma_202',
    online: false,
  });
  assert.equal(afterDown[0].online, false);
  assert.equal(afterDown[0].ipAddress, undefined);
});

test('parseMikrotikSyslogPacket & syslogMatchesTopics extract PPPoE login/logout events and filter topics', () => {
  const loginEvt = parseMikrotikSyslogPacket(
    '<134>pppoe,info rahim_101 logged in, 10.10.4.12',
    '192.168.88.1'
  );
  assert.equal(loginEvt.pppoeUser, 'rahim_101');
  assert.equal(loginEvt.pppoeOnline, true);
  assert.equal(loginEvt.item.source, 'syslog');
  assert.equal(syslogMatchesTopics(loginEvt.item.topic, ['pppoe', 'error']), true);
  assert.equal(syslogMatchesTopics(loginEvt.item.topic, ['critical']), false);

  const discEvt = parseMikrotikSyslogPacket('<132>pppoe,warning: <pppoe-karim_77>: disconnected');
  assert.equal(discEvt.pppoeUser, 'karim_77');
  assert.equal(discEvt.pppoeOnline, false);
  assert.equal(discEvt.item.level, 'warning');
});

test('buildMikrotikPublicSnapshot & buildNetworkConnectionSummary reflect Hybrid Real-Time & Syslog state cleanly', () => {
  const snap = buildMikrotikPublicSnapshot(
    {
      apiUrl: '192.168.88.1',
      apiPort: 8729,
      useSsl: true,
      username: 'speednet-api',
      password: 'hidden',
      routerName: 'Main CCR',
      mode: 'hybrid',
      autoSyncEnabled: true,
      realTimePushEnabled: true,
      syslogEnabled: true,
      syslogHost: '192.168.88.10',
      syslogPort: 514,
      syslogTopics: ['pppoe', 'critical'],
      pollingIntervalSec: 5,
      ingestSecret: 'mk_test_secret_abcdef',
      lastPingMs: 7,
      lastSyncAt: '2026-12-10T10:00:00.000Z',
    },
    [],
    { syslogListening: true, recentLogs: [] }
  );

  assert.equal(snap.mode, 'hybrid');
  assert.equal(snap.apiPort, 8729);
  assert.equal(snap.useSsl, true);
  assert.equal(snap.streamStatus, 'listening');
  assert.equal(snap.syslogListening, true);
  assert.equal(snap.lastPingMs, 7);
  assert.equal(snap.pollingIntervalSec, 5);
  assert.equal(snap.webhookEndpoint, '/api/mikrotik/webhook');
  assert.equal(snap.webhookToken, 'mk_test_secret_abcdef');
  assert.equal((snap as unknown as Record<string, unknown>).password, undefined);

  const summary = buildNetworkConnectionSummary(
    {
      apiUrl: '192.168.88.1',
      username: 'speednet-api',
      password: 'hidden',
      routerName: 'Main CCR',
      mode: 'hybrid',
      autoSyncEnabled: true,
      realTimePushEnabled: true,
      pollingIntervalSec: 5,
      lastPingMs: 7,
    }
  );
  assert.equal(summary.mikrotikMode, 'hybrid');
  assert.equal(summary.mikrotikRealTime, true);
  assert.equal(summary.mikrotikPollingSec, 5);
  assert.equal(summary.mikrotikLastPingMs, 7);
});

test('POST /api/mikrotik/webhook validates token and processes instant PPPoE on-up, on-down & Netwatch events', async () => {
  const prevCwd = process.cwd();
  const prevSecret = process.env.MIKROTIK_INGEST_SECRET;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-webhook-test-'));
  process.env.MIKROTIK_INGEST_SECRET = 'mk_unit_webhook_secret_987654';
  process.chdir(tmpDir);

  let server: http.Server | null = null;
  try {
    const { createApiApp } = await import('./app.js');
    const app = createApiApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // Unauthorized request must fail
    const badRes = await fetch(`${base}/api/mikrotik/webhook?token=wrong&event=up&user=test_u`);
    assert.equal(badRes.status, 401);

    // PPPoE on-up via GET query
    const upRes = await fetch(
      `${base}/api/mikrotik/webhook?token=mk_unit_webhook_secret_987654&event=up&user=live_user_1&ip=10.20.0.5&mac=AA:BB:CC:11:22:33`
    );
    assert.equal(upRes.status, 200);
    const upJson = (await upRes.json()) as { ok: boolean; event: string; snapshot: { sessions: MikrotikSession[]; recentLogs: Array<{ source: string; message: string }> } };
    assert.equal(upJson.ok, true);
    assert.equal(upJson.event, 'on-up');
    const foundUp = upJson.snapshot.sessions.find((s) => s.username === 'live_user_1');
    assert.ok(foundUp);
    assert.equal(foundUp.online, true);
    assert.equal(foundUp.ipAddress, '10.20.0.5');

    // Netwatch POP down via POST JSON
    const nwRes = await fetch(`${base}/api/mikrotik/webhook?token=mk_unit_webhook_secret_987654`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'netwatch-down', host: '192.168.10.2', target: 'ROUTER-POP-2' }),
    });
    assert.equal(nwRes.status, 200);
    const nwJson = (await nwRes.json()) as { ok: boolean; event: string; snapshot: { recentLogs: Array<{ source: string; message: string }> } };
    assert.equal(nwJson.ok, true);
    assert.equal(nwJson.event, 'netwatch-down');
    assert.equal(nwJson.snapshot.recentLogs[0].source, 'netwatch');

    // PPPoE on-down
    const downRes = await fetch(
      `${base}/api/mikrotik/webhook?token=mk_unit_webhook_secret_987654&event=down&user=live_user_1`
    );
    assert.equal(downRes.status, 200);
    const downJson = (await downRes.json()) as { snapshot: { sessions: MikrotikSession[] } };
    const foundDown = downJson.snapshot.sessions.find((s) => s.username === 'live_user_1');
    assert.ok(foundDown);
    assert.equal(foundDown.online, false);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(prevCwd);
    if (prevSecret === undefined) {
      delete process.env.MIKROTIK_INGEST_SECRET;
    } else {
      process.env.MIKROTIK_INGEST_SECRET = prevSecret;
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Ignore transient Windows temp directory lock on cleanup
    }
  }
});
