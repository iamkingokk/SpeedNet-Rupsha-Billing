import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  clearTransportSessionCacheForTest,
  createTransportHandshake,
  decryptTransportPayload,
  encryptTransportPayload,
  getTransportSessionKey,
  TRANSPORT_SESSION_TTL_MS,
} from './transportCrypto';
import { createApiApp } from './app';

test('ECDH P-256 + HKDF-SHA256 + AES-256-GCM interoperates between WebCrypto and Node crypto', async () => {
  const subtle = globalThis.crypto.subtle;
  const clientPair = await subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const rawClientPub = new Uint8Array(await subtle.exportKey('raw', clientPair.publicKey));
  const clientPubB64 = Buffer.from(rawClientPub).toString('base64');

  const hs = createTransportHandshake(clientPubB64);
  assert.ok(hs);
  assert.ok(hs.sid.length >= 16);

  const serverKey = getTransportSessionKey(hs.sid);
  assert.ok(serverKey);

  // Derive identical AES-GCM key on WebCrypto client side
  const serverPubBytes = Buffer.from(hs.serverPublicKey, 'base64');
  const serverPubKey = await subtle.importKey(
    'raw',
    serverPubBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedBits = await subtle.deriveBits(
    { name: 'ECDH', public: serverPubKey },
    clientPair.privateKey,
    256
  );
  const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const aesKey = await subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: Buffer.from(hs.salt, 'base64'),
      info: Buffer.from('speednet-transport-v1', 'utf-8'),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  // Client encrypts -> server decrypts
  const secretPayload = { mobile: '01711000011', pin: '1234', snmpCommunity: 'super-secret' };
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    Buffer.from(JSON.stringify(secretPayload), 'utf-8')
  );
  const clientEnvelope = `${Buffer.from(iv).toString('base64')}.${Buffer.from(cipherBuf).toString('base64')}`;
  const decryptedByServer = decryptTransportPayload(serverKey, clientEnvelope);
  assert.deepEqual(decryptedByServer, secretPayload);

  // Server encrypts -> client decrypts
  const serverResp = { customers: [{ id: 'c1', name: 'Hidden User', balance: -500 }] };
  const serverEnvelope = encryptTransportPayload(serverKey, serverResp);
  assert.equal(serverEnvelope.includes('Hidden User'), false);
  const [respIvB64, respBodyB64] = serverEnvelope.split('.');
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(respIvB64, 'base64') },
    aesKey,
    Buffer.from(respBodyB64, 'base64')
  );
  assert.deepEqual(JSON.parse(Buffer.from(plainBuf).toString('utf-8')), serverResp);

  // Tampered ciphertext must fail authentication
  const tampered = `${respIvB64}.${Buffer.from('tampered-bytes-1234567890').toString('base64')}`;
  assert.throws(() => decryptTransportPayload(serverKey, tampered));
});

test('API enforces auth, hides health internals, adds security headers, rate-limits login, and encrypts wire payloads', async () => {
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Unauthenticated /api/health must not expose counts or sheets errors
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('referrer-policy'), 'no-referrer');
    assert.ok((healthRes.headers.get('cache-control') || '').includes('no-store'));
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.deepEqual(healthJson, { ok: true, status: 'healthy' });

    // 2. Unauthenticated protected endpoints must reject with 401
    for (const p of ['/api/portal-data', '/api/mikrotik/status', '/api/diagram/config']) {
      const r = await fetch(`${baseUrl}${p}`);
      assert.equal(r.status, 401, `Expected 401 for ${p}`);
    }

    // 3. Unknown or removed /api paths must return JSON 404
    for (const p of ['/api/does-not-exist']) {
      const missingRes = await fetch(`${baseUrl}${p}`);
      assert.equal(missingRes.status, 404, `Expected 404 for ${p}`);
    }

    // 4. Handshake + encrypted response verification on /api/auth/status
    const subtle = globalThis.crypto.subtle;
    const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const clientPubB64 = Buffer.from(
      new Uint8Array(await subtle.exportKey('raw', pair.publicKey))
    ).toString('base64');

    const hsRes = await fetch(`${baseUrl}/api/sec/handshake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientPublicKey: clientPubB64 }),
    });
    assert.equal(hsRes.status, 200);
    const hs = (await hsRes.json()) as { sid: string; serverPublicKey: string; salt: string };

    const serverPubKey = await subtle.importKey(
      'raw',
      Buffer.from(hs.serverPublicKey, 'base64'),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
    const sharedBits = await subtle.deriveBits(
      { name: 'ECDH', public: serverPubKey },
      pair.privateKey,
      256
    );
    const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
    const aesKey = await subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: Buffer.from(hs.salt, 'base64'),
        info: Buffer.from('speednet-transport-v1', 'utf-8'),
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    const encStatusRes = await fetch(`${baseUrl}/api/auth/status`, {
      headers: { 'X-Sec-Session': hs.sid },
    });
    assert.equal(encStatusRes.status, 200);
    assert.equal(encStatusRes.headers.get('x-sec-encrypted'), '1');
    const rawWireText = await encStatusRes.text();
    assert.equal(rawWireText.includes('needsSetup'), false);
    const wireObj = JSON.parse(rawWireText) as { _enc: string };
    assert.equal(typeof wireObj._enc, 'string');
    const [ivB64, cipherB64] = wireObj._enc.split('.');
    const decoded = JSON.parse(
      Buffer.from(
        await subtle.decrypt(
          { name: 'AES-GCM', iv: Buffer.from(ivB64, 'base64') },
          aesKey,
          Buffer.from(cipherB64, 'base64')
        )
      ).toString('utf-8')
    ) as { needsSetup: boolean };
    assert.equal(typeof decoded.needsSetup, 'boolean');

    // 5. Brute-force login rate limiter locks after 8 failed attempts
    let lastStatus = 0;
    for (let i = 0; i < 9; i += 1) {
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobile: '01799999999', pin: '0000' }),
      });
      lastStatus = loginRes.status;
    }
    assert.equal(lastStatus, 429);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('stateless transport session tickets survive cold containers/restarts and reject tampered or expired tickets', async () => {
  const subtle = globalThis.crypto.subtle;
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const clientPubB64 = Buffer.from(
    new Uint8Array(await subtle.exportKey('raw', pair.publicKey))
  ).toString('base64');

  const nowMs = Date.now();
  const hs = createTransportHandshake(clientPubB64, nowMs);
  assert.ok(hs);
  assert.ok(hs.sid.startsWith('st1.'));

  const originalKey = getTransportSessionKey(hs.sid, nowMs);
  assert.ok(originalKey);

  // Simulate a completely different Vercel serverless container or restarted server process
  clearTransportSessionCacheForTest();

  const recoveredKey = getTransportSessionKey(hs.sid, nowMs + 60_000);
  assert.ok(recoveredKey);
  assert.deepEqual(recoveredKey, originalKey);

  // Tampered ticket must be rejected
  const tamperedSid = `${hs.sid.slice(0, -2)}AA`;
  assert.equal(getTransportSessionKey(tamperedSid, nowMs), null);

  // Expired ticket must be rejected
  clearTransportSessionCacheForTest();
  assert.equal(getTransportSessionKey(hs.sid, nowMs + TRANSPORT_SESSION_TTL_MS + 1000), null);
});
