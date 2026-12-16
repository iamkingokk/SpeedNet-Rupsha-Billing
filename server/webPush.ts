import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import { isPrivateOrReservedIp } from './networkApi.js';

export interface StoredVapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
  createdAt: string;
}

export interface StoredPushSubscription {
  id: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  employeeId: string;
  employeeName: string;
  employeeRole: string;
  deviceLabel: string;
  userAgent?: string;
  /** When false, push notifications to this specific device are paused without removing it */
  enabled?: boolean;
  createdAt: string;
  lastUsedAt: string;
}

export type BroadcastPriority = 'info' | 'warning' | 'urgent';
export type BroadcastTargetMode = 'all' | 'role' | 'employee';

export interface StoredBroadcastNotification {
  id: string;
  title: string;
  body: string;
  priority: BroadcastPriority;
  targetMode: BroadcastTargetMode;
  targetValue?: string;
  sentById: string;
  sentByName: string;
  createdAt: string;
  delivery?: {
    targeted: number;
    pushDelivered: number;
    pushFailed: number;
    prunedExpired: number;
  };
}

export interface WebPushPayload {
  title: string;
  body: string;
  tag: string;
  severity: 'critical' | 'warning' | 'success';
  priority: BroadcastPriority;
  url: string;
  broadcastId: string;
  sentByName?: string;
  timestamp: string;
}

export function base64UrlEncode(input: Buffer | Uint8Array): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function base64UrlDecode(input: string): Buffer {
  const clean = String(input || '')
    .trim()
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  return Buffer.from(clean + pad, 'base64');
}

/**
 * Generates an RFC 8292 VAPID P-256 EC keypair using Node's native crypto module
 * (zero external npm dependencies).
 * - publicKey: 65-byte uncompressed P-256 point (0x04 || x || y), base64url
 * - privateKey: 32-byte scalar d, base64url
 */
export function generateVapidKeys(
  subject = 'mailto:admin@speednetrupsha.local'
): StoredVapidKeys {
  const { privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const jwk = privateKey.export({ format: 'jwk' }) as {
    x?: string;
    y?: string;
    d?: string;
  };
  if (!jwk.x || !jwk.y || !jwk.d) {
    throw new Error('Failed to export P-256 JWK for VAPID keypair.');
  }
  const xBuf = base64UrlDecode(jwk.x);
  const yBuf = base64UrlDecode(jwk.y);
  const dBuf = base64UrlDecode(jwk.d);
  if (xBuf.length !== 32 || yBuf.length !== 32 || dBuf.length !== 32) {
    throw new Error('Unexpected P-256 key coordinate length.');
  }
  const uncompressedPub = Buffer.concat([Buffer.from([0x04]), xBuf, yBuf]);
  return {
    publicKey: base64UrlEncode(uncompressedPub),
    privateKey: base64UrlEncode(dBuf),
    subject,
    createdAt: new Date().toISOString(),
  };
}

export function isValidVapidKeys(keys: unknown): keys is StoredVapidKeys {
  if (!keys || typeof keys !== 'object') return false;
  const k = keys as Partial<StoredVapidKeys>;
  if (typeof k.publicKey !== 'string' || typeof k.privateKey !== 'string') return false;
  try {
    const pub = base64UrlDecode(k.publicKey);
    const priv = base64UrlDecode(k.privateKey);
    return pub.length === 65 && pub[0] === 0x04 && priv.length === 32;
  } catch {
    return false;
  }
}

export function resolveVapidKeys(stored?: StoredVapidKeys): {
  keys: StoredVapidKeys;
  created: boolean;
} {
  const envPub = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  const envSub = String(process.env.VAPID_SUBJECT || 'mailto:admin@speednetrupsha.local').trim();
  if (envPub && envPriv) {
    const candidate: StoredVapidKeys = {
      publicKey: envPub,
      privateKey: envPriv,
      subject: envSub || 'mailto:admin@speednetrupsha.local',
      createdAt: stored?.createdAt || new Date().toISOString(),
    };
    if (isValidVapidKeys(candidate)) {
      return { keys: candidate, created: false };
    }
  }
  if (isValidVapidKeys(stored)) {
    return { keys: stored, created: false };
  }
  return { keys: generateVapidKeys(envSub), created: true };
}

function createVapidPrivateKeyObject(vapidKeys: StoredVapidKeys): crypto.KeyObject {
  const pubBuf = base64UrlDecode(vapidKeys.publicKey);
  const privBuf = base64UrlDecode(vapidKeys.privateKey);
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04 || privBuf.length !== 32) {
    throw new Error('Invalid VAPID P-256 keypair.');
  }
  const x = base64UrlEncode(pubBuf.subarray(1, 33));
  const y = base64UrlEncode(pubBuf.subarray(33, 65));
  const d = base64UrlEncode(privBuf);
  return crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', x, y, d },
    format: 'jwk',
  });
}

export function createVapidPublicKeyObject(publicKeyBase64Url: string): crypto.KeyObject {
  const pubBuf = base64UrlDecode(publicKeyBase64Url);
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04) {
    throw new Error('Invalid VAPID P-256 public key.');
  }
  const x = base64UrlEncode(pubBuf.subarray(1, 33));
  const y = base64UrlEncode(pubBuf.subarray(33, 65));
  return crypto.createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x, y },
    format: 'jwk',
  });
}

/**
 * Builds an RFC 8292 `Authorization: vapid t=<jwt>, k=<publicKey>` header signed with ES256.
 */
export function buildVapidAuthHeader(
  endpointUrl: string,
  vapidKeys: StoredVapidKeys,
  ttlSeconds = 12 * 3600
): string {
  const parsed = new URL(endpointUrl);
  const aud = `${parsed.protocol}//${parsed.host}`;
  const exp = Math.floor(Date.now() / 1000) + Math.min(24 * 3600, Math.max(60, ttlSeconds));
  const headerB64 = base64UrlEncode(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8'));
  const payloadB64 = base64UrlEncode(
    Buffer.from(
      JSON.stringify({
        aud,
        exp,
        sub: vapidKeys.subject || 'mailto:admin@speednetrupsha.local',
      }),
      'utf8'
    )
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const keyObj = createVapidPrivateKeyObject(vapidKeys);
  const signature = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: keyObj,
    dsaEncoding: 'ieee-p1363',
  });
  const jwt = `${signingInput}.${base64UrlEncode(signature)}`;
  return `vapid t=${jwt}, k=${vapidKeys.publicKey}`;
}

/**
 * Encrypts a Web Push message payload per RFC 8291 (`Content-Encoding: aes128gcm`) and RFC 8188.
 * Compatible with Android FCM, Windows WNS (Edge), Firefox Autopush, and Apple APNs Web Push (iOS 16.4+ PWA).
 */
export function encryptWebPushPayload(
  plaintext: string | Buffer,
  p256dhBase64Url: string,
  authBase64Url: string
): Buffer {
  const uaPublic = base64UrlDecode(p256dhBase64Url);
  const authSecret = base64UrlDecode(authBase64Url);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh key (expected 65-byte uncompressed P-256 point).');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid subscriber auth secret (expected 16 bytes).');
  }

  const salt = crypto.randomBytes(16);
  const asEcdh = crypto.createECDH('prime256v1');
  asEcdh.generateKeys();
  const asPublic = asEcdh.getPublicKey(); // 65 bytes uncompressed
  const ecdhSecret = asEcdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  );

  const plainBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
  const paddedPlaintext = Buffer.concat([plainBuf, Buffer.from([0x02])]);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(paddedPlaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const recordSizeBuf = Buffer.alloc(4);
  recordSizeBuf.writeUInt32BE(4096, 0);
  const keyIdLenBuf = Buffer.from([asPublic.length]); // 65

  return Buffer.concat([salt, recordSizeBuf, keyIdLenBuf, asPublic, encrypted, authTag]);
}

/**
 * Helper for cryptographic round-trip testing of RFC 8291 aes128gcm encryption.
 */
export function decryptWebPushPayloadForTest(
  encryptedBody: Buffer,
  uaEcdh: crypto.ECDH,
  authSecret: Buffer
): string {
  const salt = encryptedBody.subarray(0, 16);
  const idLen = encryptedBody[20];
  const asPublic = encryptedBody.subarray(21, 21 + idLen);
  const ciphertextWithTag = encryptedBody.subarray(21 + idLen);
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);

  const uaPublic = uaEcdh.getPublicKey();
  const ecdhSecret = uaEcdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  );

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  // Strip trailing 0x00 padding and final 0x02 delimiter
  let end = decrypted.length - 1;
  while (end >= 0 && decrypted[end] === 0x00) end -= 1;
  if (end < 0 || decrypted[end] !== 0x02) {
    throw new Error('Missing RFC 8188 final record delimiter (0x02).');
  }
  return decrypted.subarray(0, end).toString('utf8');
}

/**
 * Validates that a browser PushSubscription endpoint is a safe public HTTPS URL (SSRF-safe).
 */
export function validatePushEndpointSyntax(rawEndpoint: string): URL | null {
  const trimmed = String(rawEndpoint || '').trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
      return null;
    }
    if (net.isIP(host) && isPrivateOrReservedIp(host)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function validatePushEndpointSafe(rawEndpoint: string): Promise<URL | null> {
  const parsed = validatePushEndpointSyntax(rawEndpoint);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (net.isIP(host)) {
    return isPrivateOrReservedIp(host) ? null : parsed;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length) return null;
    if (records.some((r) => isPrivateOrReservedIp(r.address))) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isSubscriptionTargetedByBroadcast(
  sub: Pick<StoredPushSubscription, 'employeeId' | 'employeeRole'>,
  targetMode: BroadcastTargetMode,
  targetValue?: string
): boolean {
  if (targetMode === 'all') return true;
  const val = String(targetValue || '').trim().toLowerCase();
  if (!val) return true;
  if (targetMode === 'role') {
    return String(sub.employeeRole || '').trim().toLowerCase() === val;
  }
  if (targetMode === 'employee') {
    return String(sub.employeeId || '').trim().toLowerCase() === val;
  }
  return false;
}

export async function sendWebPushToSubscription(
  sub: StoredPushSubscription,
  payload: WebPushPayload,
  vapidKeys: StoredVapidKeys
): Promise<{ ok: boolean; expired: boolean; status?: number; error?: string }> {
  const safeUrl = await validatePushEndpointSafe(sub.endpoint);
  if (!safeUrl) {
    return { ok: false, expired: false, error: 'Blocked unsafe push endpoint URL.' };
  }

  try {
    const jsonPayload = JSON.stringify(payload);
    const body = encryptWebPushPayload(jsonPayload, sub.keys.p256dh, sub.keys.auth);
    const authHeader = buildVapidAuthHeader(safeUrl.toString(), vapidKeys);

    const response = await fetch(safeUrl.toString(), {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(body.length),
        TTL: '86400',
        Urgency: payload.priority === 'urgent' ? 'high' : 'normal',
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(10000),
    });

    if (response.status >= 200 && response.status < 300) {
      return { ok: true, expired: false, status: response.status };
    }
    if (response.status === 404 || response.status === 410) {
      return { ok: false, expired: true, status: response.status, error: 'Subscription expired' };
    }
    const errText = await response.text().catch(() => '');
    return {
      ok: false,
      expired: false,
      status: response.status,
      error: errText.slice(0, 180) || `Push service HTTP ${response.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      expired: false,
      error: err instanceof Error ? err.message : 'Push delivery failed',
    };
  }
}

export async function broadcastWebPush(
  subscriptions: StoredPushSubscription[],
  payload: WebPushPayload,
  vapidKeys: StoredVapidKeys
): Promise<{
  targeted: number;
  pushDelivered: number;
  pushFailed: number;
  expiredIds: string[];
}> {
  if (subscriptions.length === 0) {
    return { targeted: 0, pushDelivered: 0, pushFailed: 0, expiredIds: [] };
  }
  const results = await Promise.all(
    subscriptions.map(async (sub) => ({
      id: sub.id,
      res: await sendWebPushToSubscription(sub, payload, vapidKeys),
    }))
  );
  let pushDelivered = 0;
  let pushFailed = 0;
  const expiredIds: string[] = [];
  for (const item of results) {
    if (item.res.ok) {
      pushDelivered += 1;
    } else {
      pushFailed += 1;
      if (item.res.expired) {
        expiredIds.push(item.id);
      }
    }
  }
  return {
    targeted: subscriptions.length,
    pushDelivered,
    pushFailed,
    expiredIds,
  };
}
