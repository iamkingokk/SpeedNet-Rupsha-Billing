import crypto from 'crypto';
import { getTransportTicketKey } from './session.js';

export const TRANSPORT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_TRANSPORT_SESSIONS = 3000;
const HKDF_INFO = Buffer.from('speednet-transport-v1', 'utf-8');
const TICKET_PREFIX = 'st1.';

interface TransportSessionEntry {
  key: Buffer;
  exp: number;
}

const transportSessions = new Map<string, TransportSessionEntry>();

export function clearTransportSessionCacheForTest(): void {
  transportSessions.clear();
}

function sealTransportSessionTicket(key: Buffer, exp: number): string {
  const wrapKey = getTransportTicketKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', wrapKey, iv);
  const expBuf = Buffer.allocUnsafe(8);
  expBuf.writeDoubleBE(exp, 0);
  const plaintext = Buffer.concat([key, expBuf]);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const combined = Buffer.concat([encrypted, tag]);
  return `${TICKET_PREFIX}${iv.toString('base64url')}.${combined.toString('base64url')}`;
}

function unsealTransportSessionTicket(
  sid: string,
  nowMs: number
): TransportSessionEntry | null {
  if (!sid.startsWith(TICKET_PREFIX)) return null;
  const rest = sid.slice(TICKET_PREFIX.length);
  const parts = rest.split('.');
  if (parts.length !== 2) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const combined = Buffer.from(parts[1], 'base64url');
    // Plaintext is 32-byte AES key + 8-byte exp timestamp = 40 bytes, plus 16-byte GCM tag = 56 bytes
    if (iv.length !== 12 || combined.length !== 56) return null;
    const ciphertext = combined.subarray(0, 40);
    const tag = combined.subarray(40);
    const decipher = crypto.createDecipheriv('aes-256-gcm', getTransportTicketKey(), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (plain.length !== 40) return null;
    const key = Buffer.from(plain.subarray(0, 32));
    const exp = plain.readDoubleBE(32);
    if (!Number.isFinite(exp) || exp <= nowMs) return null;
    return { key, exp };
  } catch {
    return null;
  }
}

function pruneExpiredSessions(nowMs: number): void {
  if (transportSessions.size === 0) return;
  for (const [sid, entry] of transportSessions.entries()) {
    if (entry.exp <= nowMs) {
      transportSessions.delete(sid);
    }
  }
  // Evict oldest entries if cap exceeded
  while (transportSessions.size > MAX_TRANSPORT_SESSIONS) {
    const oldestKey = transportSessions.keys().next().value;
    if (!oldestKey) break;
    transportSessions.delete(oldestKey);
  }
}

export function createTransportHandshake(
  clientPublicKeyB64: string,
  nowMs: number = Date.now()
): { sid: string; serverPublicKey: string; salt: string } | null {
  try {
    const clientPubBuf = Buffer.from(String(clientPublicKeyB64 || '').trim(), 'base64');
    // Uncompressed P-256 point is 65 bytes starting with 0x04
    if (clientPubBuf.length !== 65 || clientPubBuf[0] !== 0x04) {
      return null;
    }

    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    const sharedSecret = ecdh.computeSecret(clientPubBuf);
    const salt = crypto.randomBytes(16);
    const derivedKey = Buffer.from(
      crypto.hkdfSync('sha256', sharedSecret, salt, HKDF_INFO, 32)
    );

    pruneExpiredSessions(nowMs);
    const exp = nowMs + TRANSPORT_SESSION_TTL_MS;
    // Stateless authenticated session ticket (RFC 5077 style) so any serverless container
    // or restarted local server can immediately recover the ECDH session key without 428 resets.
    const sid = sealTransportSessionTicket(derivedKey, exp);
    transportSessions.set(sid, {
      key: derivedKey,
      exp,
    });

    return {
      sid,
      serverPublicKey: ecdh.getPublicKey().toString('base64'),
      salt: salt.toString('base64'),
    };
  } catch {
    return null;
  }
}

export function getTransportSessionKey(
  sid: string,
  nowMs: number = Date.now()
): Buffer | null {
  const cleaned = String(sid || '').trim();
  if (!cleaned) return null;
  const entry = transportSessions.get(cleaned);
  if (entry) {
    if (entry.exp <= nowMs) {
      transportSessions.delete(cleaned);
      return null;
    }
    return entry.key;
  }
  const unsealed = unsealTransportSessionTicket(cleaned, nowMs);
  if (!unsealed) return null;
  pruneExpiredSessions(nowMs);
  transportSessions.set(cleaned, unsealed);
  return unsealed.key;
}

export function encryptTransportPayload(key: Buffer, payload: unknown): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf-8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const combined = Buffer.concat([encrypted, tag]);
  return `${iv.toString('base64')}.${combined.toString('base64')}`;
}

export function decryptTransportPayload(key: Buffer, token: string): unknown {
  const trimmed = String(token || '').trim();
  const parts = trimmed.split('.');
  if (parts.length !== 2) {
    throw new Error('Malformed encrypted payload envelope');
  }
  const iv = Buffer.from(parts[0], 'base64');
  const combined = Buffer.from(parts[1], 'base64');
  if (iv.length !== 12 || combined.length < 16) {
    throw new Error('Invalid AES-GCM envelope parameters');
  }
  const ciphertext = combined.subarray(0, combined.length - 16);
  const tag = combined.subarray(combined.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf-8')) as unknown;
}
