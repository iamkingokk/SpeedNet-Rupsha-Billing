import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE_NAME = 'speednet_session';

interface SessionPayload {
  sub: string;
  exp: number;
  jti: string;
}

const IS_SERVERLESS_RUNTIME = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY
);

let cachedFallbackKey: Buffer | null = null;

function getOrCreateLocalPersistentKey(): Buffer {
  if (cachedFallbackKey) return cachedFallbackKey;
  if (!IS_SERVERLESS_RUNTIME) {
    try {
      const dataDir = process.env.SPEEDNET_DATA_DIR
        ? path.resolve(process.env.SPEEDNET_DATA_DIR)
        : path.resolve(process.cwd(), 'data');
      const keyFile = path.resolve(dataDir, '.session-secret');
      if (keyFile.startsWith(dataDir + path.sep)) {
        if (fs.existsSync(keyFile)) {
          const existing = fs.readFileSync(keyFile, 'utf-8').trim();
          if (existing.length >= 32) {
            cachedFallbackKey = crypto
              .createHash('sha256')
              .update(`speednet-local-session-v1:${existing}`)
              .digest();
            return cachedFallbackKey;
          }
        }
        if (!fs.existsSync(dataDir)) {
          fs.mkdirSync(dataDir, { recursive: true });
        }
        const freshSecret = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(keyFile, freshSecret, { encoding: 'utf-8', mode: 0o600 });
        cachedFallbackKey = crypto
          .createHash('sha256')
          .update(`speednet-local-session-v1:${freshSecret}`)
          .digest();
        return cachedFallbackKey;
      }
    } catch {
      // Fall through to in-memory key if disk is read-only
    }
  }
  cachedFallbackKey = crypto.randomBytes(32);
  return cachedFallbackKey;
}

// Tracks explicitly logged-out token IDs (jti -> exp) in this runtime instance
const revokedTokens = new Map<string, number>();

function pruneRevoked(nowMs: number): void {
  if (revokedTokens.size === 0) return;
  for (const [jti, exp] of revokedTokens.entries()) {
    if (exp <= nowMs) {
      revokedTokens.delete(jti);
    }
  }
}

/**
 * Resolves the HMAC-SHA256 signing key for stateless Bearer session tokens.
 * - Uses SESSION_SECRET if configured.
 * - Otherwise derives a consistent key across serverless instances from configured
 *   server-side secrets (GOOGLE_APPS_SCRIPT_SECRET / ADMIN_PIN / GOOGLE_APPS_SCRIPT_URL).
 * - Falls back to an in-memory crypto.randomBytes(32) key for local dev without env vars.
 */
export function hasStableSessionKey(): boolean {
  const explicit = (process.env.SESSION_SECRET || '').trim();
  if (explicit.length >= 16) return true;
  if (
    Boolean(
      (process.env.GOOGLE_APPS_SCRIPT_SECRET || '').trim() ||
        (process.env.ADMIN_PIN || '').trim() ||
        (process.env.GOOGLE_APPS_SCRIPT_URL || '').trim() ||
        (process.env.DATABASE_URL || '').trim() ||
        (process.env.NEON_DATABASE_URL || '').trim() ||
        (process.env.POSTGRES_URL || '').trim()
    )
  ) {
    return true;
  }
  return !IS_SERVERLESS_RUNTIME;
}

function getSigningKey(): Buffer {
  const explicit = (process.env.SESSION_SECRET || '').trim();
  if (explicit.length >= 16) {
    return crypto.createHash('sha256').update(`speednet-session-explicit:${explicit}`).digest();
  }

  const envSeeds = [
    (process.env.GOOGLE_APPS_SCRIPT_SECRET || '').trim(),
    (process.env.ADMIN_PIN || '').trim(),
    (process.env.GOOGLE_APPS_SCRIPT_URL || '').trim(),
    (process.env.DATABASE_URL || '').trim(),
    (process.env.NEON_DATABASE_URL || '').trim(),
    (process.env.POSTGRES_URL || '').trim(),
  ].filter(Boolean);

  if (envSeeds.length > 0) {
    return crypto
      .createHash('sha256')
      .update(`speednet-session-v1:${envSeeds.join('|')}`)
      .digest();
  }

  return getOrCreateLocalPersistentKey();
}

/**
 * Derives a dedicated 32-byte AES-256-GCM wrapping key for stateless transport session tickets
 * so encrypted API sessions survive Vercel multi-lambda routing and local server restarts.
 */
export function getTransportTicketKey(): Buffer {
  return crypto
    .createHmac('sha256', getSigningKey())
    .update('speednet-transport-ticket-v1')
    .digest();
}

function signEncodedPayload(encodedPayload: string): string {
  return crypto
    .createHmac('sha256', getSigningKey())
    .update(encodedPayload)
    .digest('base64url');
}

export function createSessionToken(employeeId: string, nowMs: number = Date.now()): string {
  const payload: SessionPayload = {
    sub: employeeId,
    exp: nowMs + SESSION_TTL_MS,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const signature = signEncodedPayload(encodedPayload);
  return `${encodedPayload}.${signature}`;
}

export function verifySessionToken(
  token: string,
  nowMs: number = Date.now()
): { employeeId: string; jti: string; exp: number } | null {
  const trimmed = String(token || '').trim();
  if (!trimmed || trimmed.length > 1024) return null;

  const parts = trimmed.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = signEncodedPayload(encodedPayload);
  const providedBuf = Buffer.from(providedSig, 'utf-8');
  const expectedBuf = Buffer.from(expectedSig, 'utf-8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const rawJson = Buffer.from(encodedPayload, 'base64url').toString('utf-8');
    const parsed = JSON.parse(rawJson) as Partial<SessionPayload>;
    if (
      typeof parsed.sub !== 'string' ||
      !parsed.sub ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      typeof parsed.jti !== 'string' ||
      !parsed.jti
    ) {
      return null;
    }
    if (parsed.exp <= nowMs) return null;

    pruneRevoked(nowMs);
    if (revokedTokens.has(parsed.jti)) return null;

    return {
      employeeId: parsed.sub,
      jti: parsed.jti,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string, nowMs: number = Date.now()): void {
  const verified = verifySessionToken(token, nowMs);
  if (verified) {
    revokedTokens.set(verified.jti, verified.exp);
    pruneRevoked(nowMs);
  }
}

export function parseSessionCookie(cookieHeader?: string): string | null {
  if (!cookieHeader || typeof cookieHeader !== 'string') return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = pair.slice(0, eqIndex).trim();
    if (key !== SESSION_COOKIE_NAME) continue;
    const rawVal = pair.slice(eqIndex + 1).trim();
    if (!rawVal) return null;
    try {
      return decodeURIComponent(rawVal).trim() || null;
    } catch {
      return rawVal || null;
    }
  }
  return null;
}
