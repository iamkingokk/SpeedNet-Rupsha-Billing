import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMikrotikSessionSnapshotScript } from './mikrotikScripts';

test('buildMikrotikSessionSnapshotScript pushes active sessions immediately and every 30 seconds', () => {
  const script = buildMikrotikSessionSnapshotScript(
    'https://billing.example.com/api/mikrotik/ingest',
    'mk_secret_123'
  );

  assert.match(script, /\/ppp active print as-value/);
  assert.match(script, /:serialize to=json value=\$activeSessions/);
  assert.match(script, /\\"sessions\\":/);
  assert.match(script, /http-method=post/);
  assert.match(script, /interval=30s/);
  assert.match(script, /\/system script run speednet-session-snapshot$/);
  assert.match(script, /https:\/\/billing\.example\.com\/api\/mikrotik\/ingest/);
  assert.match(script, /mk_secret_123/);
});

test('buildMikrotikSessionSnapshotScript escapes configured values for RouterOS strings', () => {
  const script = buildMikrotikSessionSnapshotScript(
    'https://billing.example.com/"ingest',
    'mk_"secret'
  );

  assert.ok(script.includes(String.raw`url="https://billing.example.com/\"ingest"`));
  assert.ok(script.includes(String.raw`:local secret "mk_\"secret"`));
});
