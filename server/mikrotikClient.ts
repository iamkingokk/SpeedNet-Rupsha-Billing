import crypto from 'crypto';
import net from 'net';
import tls from 'tls';
import type {
  CustomerStatus,
  MikrotikConnectionMode,
  MikrotikRouterInfo,
  MikrotikSession,
} from '../src/types/portal';
import {
  formatDowntimeDuration,
  normalizeMacAddress,
  parseMikrotikSessionsPayload,
  parseNullableNumber,
  parseRouterOsTimestampIso,
  stripPppoeRealm,
} from '../src/utils/network.js';
import { sanitizeHostInput, validateHostTarget } from './networkApi.js';

export function encodeRouterOsLength(len: number): Buffer {
  if (len < 0x80) {
    return Buffer.from([len]);
  }
  if (len < 0x4000) {
    const v = len | 0x8000;
    return Buffer.from([(v >> 8) & 0xff, v & 0xff]);
  }
  if (len < 0x200000) {
    const v = len | 0xc00000;
    return Buffer.from([(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  }
  if (len < 0x10000000) {
    const v = len | 0xe0000000;
    return Buffer.from([(v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  }
  return Buffer.from([0xf0, (len >>> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
}

export function encodeRouterOsWord(word: string): Buffer {
  const payload = Buffer.from(word, 'utf-8');
  return Buffer.concat([encodeRouterOsLength(payload.length), payload]);
}

export function encodeRouterOsSentence(words: string[]): Buffer {
  const parts = words.map(encodeRouterOsWord);
  parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
}

export function decodeRouterOsLength(
  buf: Buffer,
  offset: number
): { length: number; bytesRead: number } | null {
  if (offset >= buf.length) return null;
  const b0 = buf[offset];
  if ((b0 & 0x80) === 0) {
    return { length: b0, bytesRead: 1 };
  }
  if ((b0 & 0xc0) === 0x80) {
    if (offset + 1 >= buf.length) return null;
    return { length: ((b0 & 0x3f) << 8) | buf[offset + 1], bytesRead: 2 };
  }
  if ((b0 & 0xe0) === 0xc0) {
    if (offset + 2 >= buf.length) return null;
    return {
      length: ((b0 & 0x1f) << 16) | (buf[offset + 1] << 8) | buf[offset + 2],
      bytesRead: 3,
    };
  }
  if ((b0 & 0xf0) === 0xe0) {
    if (offset + 3 >= buf.length) return null;
    return {
      length:
        ((b0 & 0x0f) << 24) |
        (buf[offset + 1] << 16) |
        (buf[offset + 2] << 8) |
        buf[offset + 3],
      bytesRead: 4,
    };
  }
  if (offset + 4 >= buf.length) return null;
  return {
    length:
      ((buf[offset + 1] << 24) >>> 0) +
      (buf[offset + 2] << 16) +
      (buf[offset + 3] << 8) +
      buf[offset + 4],
    bytesRead: 5,
  };
}

export function extractRouterOsSentences(buffer: Buffer): {
  sentences: string[][];
  remaining: Buffer;
} {
  const sentences: string[][] = [];
  let cursor = 0;
  let currentSentence: string[] = [];
  let sentenceStart = 0;

  while (cursor < buffer.length) {
    const lenInfo = decodeRouterOsLength(buffer, cursor);
    if (!lenInfo) break;
    const wordStart = cursor + lenInfo.bytesRead;
    const wordEnd = wordStart + lenInfo.length;
    if (wordEnd > buffer.length) break;

    if (lenInfo.length === 0) {
      if (currentSentence.length > 0) {
        sentences.push(currentSentence);
        currentSentence = [];
      }
      cursor = wordEnd;
      sentenceStart = cursor;
    } else {
      currentSentence.push(buffer.subarray(wordStart, wordEnd).toString('utf-8'));
      cursor = wordEnd;
    }
  }

  return {
    sentences,
    remaining: buffer.subarray(sentenceStart),
  };
}

export function parseRouterOsSentenceReply(words: string[]): {
  type: '!done' | '!re' | '!trap' | '!fatal' | 'unknown';
  data: Record<string, string>;
} {
  const tag = words[0];
  const type =
    tag === '!done' || tag === '!re' || tag === '!trap' || tag === '!fatal' ? tag : 'unknown';
  const data: Record<string, string> = {};
  for (let i = 1; i < words.length; i += 1) {
    const w = words[i];
    if (w.startsWith('=')) {
      const eqIdx = w.indexOf('=', 1);
      if (eqIdx > 1) {
        data[w.slice(1, eqIdx)] = w.slice(eqIdx + 1);
      } else {
        data[w.slice(1)] = '';
      }
    }
  }
  return { type, data };
}

async function runNativeRouterOsCommands(params: {
  host: string;
  port: number;
  useSsl: boolean;
  username: string;
  password: string;
  commands: string[][];
  timeoutMs?: number;
}): Promise<{ ok: true; results: Array<Array<Record<string, string>>>; latencyMs: number } | { ok: false; error: string; latencyMs: number }> {
  const startMs = Date.now();
  const timeoutMs = params.timeoutMs ?? 6000;

  return new Promise((resolve) => {
    let settled = false;
    let buffer: Buffer = Buffer.alloc(0);
    let step: 'login' | 'login_challenge' | 'commands' = 'login';
    let cmdIdx = 0;
    const results: Array<Array<Record<string, string>>> = params.commands.map(() => []);

    const socket: net.Socket = params.useSsl
      ? tls.connect({
          host: params.host,
          port: params.port,
          rejectUnauthorized: false,
          servername: net.isIP(params.host) ? undefined : params.host,
        })
      : net.connect({ host: params.host, port: params.port });

    const finish = (
      outcome:
        | { ok: true; results: Array<Array<Record<string, string>>> }
        | { ok: false; error: string }
    ) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve({ ...outcome, latencyMs: Math.max(1, Date.now() - startMs) });
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        error: `MikroTik Native API (${params.host}:${params.port}) টাইমআউট হয়েছে। ফায়ারওয়াল বা API সার্ভিস পোর্ট যাচাই করুন।`,
      });
    }, timeoutMs);

    const clearAndFinish = (
      outcome:
        | { ok: true; results: Array<Array<Record<string, string>>> }
        | { ok: false; error: string }
    ) => {
      clearTimeout(timer);
      finish(outcome);
    };

    socket.on('error', (err) => {
      clearAndFinish({
        ok: false,
        error: `MikroTik Native API সংযোগ ব্যর্থ (${params.host}:${params.port}): ${err.message}`,
      });
    });

    const sendLogin = () => {
      socket.write(
        encodeRouterOsSentence([
          '/login',
          `=name=${params.username}`,
          `=password=${params.password}`,
        ])
      );
    };

    const sendNextCommand = () => {
      if (cmdIdx >= params.commands.length) {
        clearAndFinish({ ok: true, results });
        return;
      }
      socket.write(encodeRouterOsSentence(params.commands[cmdIdx]));
    };

    if (params.useSsl) {
      socket.on('secureConnect', sendLogin);
    } else {
      socket.on('connect', sendLogin);
    }

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const extracted = extractRouterOsSentences(buffer);
      buffer = Buffer.from(extracted.remaining);

      for (const words of extracted.sentences) {
        const reply = parseRouterOsSentenceReply(words);
        if (reply.type === '!trap' || reply.type === '!fatal') {
          clearAndFinish({
            ok: false,
            error: `MikroTik API ত্রুটি: ${reply.data.message || 'Authentication or command failed'}`,
          });
          return;
        }

        if (step === 'login') {
          if (reply.type === '!done') {
            if (reply.data.ret) {
              // Legacy RouterOS (< 6.43) challenge-response login
              step = 'login_challenge';
              const challengeBytes = Buffer.from(reply.data.ret, 'hex');
              const md5 = crypto
                .createHash('md5')
                .update(Buffer.concat([Buffer.from([0x00]), Buffer.from(params.password, 'utf-8'), challengeBytes]))
                .digest('hex');
              socket.write(
                encodeRouterOsSentence(['/login', `=name=${params.username}`, `=response=00${md5}`])
              );
            } else {
              step = 'commands';
              sendNextCommand();
            }
          }
          continue;
        }

        if (step === 'login_challenge') {
          if (reply.type === '!done') {
            step = 'commands';
            sendNextCommand();
          }
          continue;
        }

        if (step === 'commands') {
          if (reply.type === '!re') {
            results[cmdIdx].push(reply.data);
          } else if (reply.type === '!done') {
            cmdIdx += 1;
            sendNextCommand();
          }
        }
      }
    });
  });
}

export function buildRestRootUrl(rawApiUrl: string): string {
  const baseUrl = rawApiUrl.replace(/\/+$/, '');
  if (baseUrl.endsWith('/rest/ppp/active')) {
    return baseUrl.slice(0, -'/ppp/active'.length);
  }
  if (baseUrl.endsWith('/rest/ppp/secret')) {
    return baseUrl.slice(0, -'/ppp/secret'.length);
  }
  if (baseUrl.endsWith('/rest')) {
    return baseUrl;
  }
  return `${baseUrl}/rest`;
}

export async function pullMikrotikNativeSessions(config: {
  apiUrl: string;
  username: string;
  password: string;
  apiPort?: number;
  useSsl?: boolean;
  allowPrivateLan?: boolean;
}): Promise<
  | { ok: true; sessions: MikrotikSession[]; latencyMs: number; routerInfo?: MikrotikRouterInfo }
  | { ok: false; error: string }
> {
  const hostCheck = await validateHostTarget(sanitizeHostInput(config.apiUrl), {
    allowPrivateLan: config.allowPrivateLan,
  });
  if (!hostCheck.ok) {
    return { ok: false, error: hostCheck.error };
  }

  const useSsl = Boolean(config.useSsl);
  const port = Number(config.apiPort) || (useSsl ? 8729 : 8728);

  const res = await runNativeRouterOsCommands({
    host: hostCheck.host,
    port,
    useSsl,
    username: config.username,
    password: config.password,
    commands: [
      ['/system/resource/print'],
      ['/system/identity/print'],
      ['/ppp/active/print'],
      ['/ppp/secret/print'],
      ['/interface/print', '?type=pppoe-in'],
    ],
  });

  if (!res.ok) {
    return { ok: false, error: res.error };
  }

  const [resourceRows, identityRows, activeRows, secretRows, ifaceRows] = res.results;
  const sysRes = resourceRows[0] || {};
  const sysId = identityRows[0] || {};
  const nowIso = new Date().toISOString();

  const routerInfo: MikrotikRouterInfo = {
    version: sysRes.version || undefined,
    boardName: sysRes['board-name'] || sysRes.platform || undefined,
    cpuLoad: parseNullableNumber(sysRes['cpu-load']),
    uptime: sysRes.uptime || undefined,
    routerIdentity: sysId.name || undefined,
    checkedAt: nowIso,
  };

  // Map PPPoE interface bytes (<pppoe-username>)
  const bytesByUser = new Map<string, { rx: number | null; tx: number | null }>();
  for (const iface of ifaceRows) {
    const rawName = String(iface.name || '').trim();
    const match = /^<pppoe-(.+)>$/i.exec(rawName);
    const uname = (match ? match[1] : rawName).trim().toLowerCase();
    if (!uname) continue;
    const entry = {
      rx: parseNullableNumber(iface['rx-byte']),
      tx: parseNullableNumber(iface['tx-byte']),
    };
    bytesByUser.set(uname, entry);
    const base = stripPppoeRealm(uname);
    if (base && base !== uname && !bytesByUser.has(base)) {
      bytesByUser.set(base, entry);
    }
  }

  const sessions: MikrotikSession[] = [];
  const byUser = new Map<string, MikrotikSession>();

  for (let i = 0; i < activeRows.length; i += 1) {
    const row = activeRows[i];
    const uname = String(row.name || '').trim();
    if (!uname) continue;
    const key = uname.toLowerCase();
    const callerRaw = String(row['caller-id'] || '').trim();
    const callerId = callerRaw ? normalizeMacAddress(callerRaw) : undefined;
    const counters = bytesByUser.get(key) || bytesByUser.get(stripPppoeRealm(key));
    const rxBytes = counters?.rx ?? parseNullableNumber(row['rx-byte']);
    const txBytes = counters?.tx ?? parseNullableNumber(row['tx-byte']);

    const session: MikrotikSession = {
      id: String(row['.id'] || `mk-nat-${i + 1}-${uname}`),
      username: uname,
      online: true,
      ...(row.address ? { ipAddress: row.address.trim() } : {}),
      ...(callerId ? { callerId } : {}),
      ...(row.uptime ? { uptime: row.uptime.trim() } : {}),
      service: row.service || 'pppoe',
      ...(rxBytes !== null ? { rxBytes, downloadBytes: rxBytes } : {}),
      ...(txBytes !== null ? { txBytes, uploadBytes: txBytes } : {}),
      accountStatus: 'Active',
      lastLog: row.uptime ? `Connected · ${row.uptime}` : 'Connected (Native API)',
      lastSeenAt: nowIso,
    };
    sessions.push(session);
    byUser.set(key, session);
  }

  for (let i = 0; i < secretRows.length; i += 1) {
    const sec = secretRows[i];
    const uname = String(sec.name || '').trim();
    if (!uname) continue;
    const key = uname.toLowerCase();
    const profile = String(sec.profile || '').trim() || undefined;
    const isDisabled = String(sec.disabled || '').trim().toLowerCase() === 'true';
    const lastLoggedOut = String(sec['last-logged-out'] || '').trim() || undefined;
    const callerRaw = String(sec['last-caller-id'] || sec['caller-id'] || '').trim();
    const callerId = callerRaw ? normalizeMacAddress(callerRaw) : undefined;
    const accountStatus: CustomerStatus =
      isDisabled || /expire/i.test(profile || '')
        ? 'Expired'
        : /disable|block|suspend/i.test(profile || '')
          ? 'Disabled'
          : 'Active';

    const existing = byUser.get(key);
    if (existing) {
      if (!existing.profile && profile) existing.profile = profile;
      if (isDisabled || accountStatus !== 'Active') {
        existing.disabled = isDisabled;
        existing.accountStatus = accountStatus;
      }
    } else {
      const offlineSince = parseRouterOsTimestampIso(lastLoggedOut);
      const downtime = formatDowntimeDuration(offlineSince, lastLoggedOut);
      const offlineSession: MikrotikSession = {
        id: String(sec['.id'] || `mk-sec-${i + 1}-${uname}`),
        username: uname,
        online: false,
        ...(callerId ? { callerId } : {}),
        ...(profile ? { profile } : {}),
        service: sec.service || 'pppoe',
        accountStatus,
        ...(isDisabled ? { disabled: true } : {}),
        ...(offlineSince ? { offlineSince } : {}),
        ...(downtime ? { downtime } : {}),
        ...(lastLoggedOut ? { lastLog: lastLoggedOut } : {}),
        lastSeenAt: nowIso,
      };
      sessions.push(offlineSession);
      byUser.set(key, offlineSession);
    }
  }

  return { ok: true, sessions, latencyMs: res.latencyMs, routerInfo };
}

export async function testMikrotikConnection(config: {
  apiUrl: string;
  username: string;
  password: string;
  mode: MikrotikConnectionMode;
  apiPort?: number;
  useSsl?: boolean;
  allowPrivateLan?: boolean;
}): Promise<
  | { ok: true; latencyMs: number; routerInfo: MikrotikRouterInfo; transport: 'rest' | 'native' }
  | { ok: false; error: string; latencyMs?: number }
> {
  const mode = config.mode || 'rest';
  const tryNative = mode === 'native' || (mode === 'hybrid' && !/^https?:\/\//i.test(config.apiUrl));

  if (tryNative) {
    const hostCheck = await validateHostTarget(sanitizeHostInput(config.apiUrl), {
      allowPrivateLan: config.allowPrivateLan,
    });
    if (!hostCheck.ok) {
      return { ok: false, error: hostCheck.error };
    }
    const useSsl = Boolean(config.useSsl);
    const port = Number(config.apiPort) || (useSsl ? 8729 : 8728);
    const nativeRes = await runNativeRouterOsCommands({
      host: hostCheck.host,
      port,
      useSsl,
      username: config.username,
      password: config.password,
      commands: [['/system/resource/print'], ['/system/identity/print']],
    });
    if (nativeRes.ok) {
      const sysRes = nativeRes.results[0]?.[0] || {};
      const sysId = nativeRes.results[1]?.[0] || {};
      return {
        ok: true,
        transport: 'native',
        latencyMs: nativeRes.latencyMs,
        routerInfo: {
          version: sysRes.version || undefined,
          boardName: sysRes['board-name'] || sysRes.platform || undefined,
          cpuLoad: parseNullableNumber(sysRes['cpu-load']),
          uptime: sysRes.uptime || undefined,
          routerIdentity: sysId.name || undefined,
          checkedAt: new Date().toISOString(),
        },
      };
    }
    if (mode === 'native' || !/^https?:\/\//i.test(config.apiUrl)) {
      return { ok: false, error: nativeRes.error, latencyMs: nativeRes.latencyMs };
    }
  }

  // REST check
  const rawUrl = String(config.apiUrl || '').trim();
  const normalizedUrl = /^https?:\/\//i.test(rawUrl)
    ? rawUrl
    : `${config.useSsl ? 'https' : 'http'}://${sanitizeHostInput(rawUrl)}`;
  const startMs = Date.now();
  const restRoot = buildRestRootUrl(normalizedUrl);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (config.username || config.password) {
    headers.Authorization = `Basic ${Buffer.from(`${config.username}:${config.password}`).toString('base64')}`;
  }

  try {
    const [resRes, idRes] = await Promise.all([
      fetch(`${restRoot}/system/resource`, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
      }),
      fetch(`${restRoot}/system/identity`, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
      }).catch(() => null),
    ]);
    const latencyMs = Math.max(1, Date.now() - startMs);
    if (!resRes.ok) {
      // Fallback to native API in hybrid mode if REST HTTP failed
      if (mode === 'hybrid') {
        return testMikrotikConnection({ ...config, mode: 'native' });
      }
      return {
        ok: false,
        latencyMs,
        error: `MikroTik REST API HTTP ${resRes.status} — ইউজারনেম, পাসওয়ার্ড বা /rest সার্ভিস যাচাই করুন।`,
      };
    }
    const sysRes = (await resRes.json().catch(() => ({}))) as Record<string, unknown>;
    const sysId = idRes && idRes.ok
      ? ((await idRes.json().catch(() => ({}))) as Record<string, unknown>)
      : {};
    return {
      ok: true,
      transport: 'rest',
      latencyMs,
      routerInfo: {
        version: String(sysRes.version || '').trim() || undefined,
        boardName: String(sysRes['board-name'] || sysRes.platform || '').trim() || undefined,
        cpuLoad: parseNullableNumber(sysRes['cpu-load']),
        uptime: String(sysRes.uptime || '').trim() || undefined,
        routerIdentity: String(sysId.name || '').trim() || undefined,
        checkedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    if (mode === 'hybrid') {
      return testMikrotikConnection({ ...config, mode: 'native' });
    }
    return {
      ok: false,
      latencyMs: Math.max(1, Date.now() - startMs),
      error:
        err instanceof Error
          ? `MikroTik কানেকশন টেস্ট ব্যর্থ: ${err.message}`
          : 'MikroTik রাউটারে কানেক্ট করা যায়নি।',
    };
  }
}

export function buildSingleWebhookSessionUpdate(params: {
  existingSessions: MikrotikSession[];
  username: string;
  online: boolean;
  ipAddress?: string;
  callerId?: string;
  uptime?: string;
  profile?: string;
  rxBytes?: number | null;
  txBytes?: number | null;
  lastLog?: string;
}): MikrotikSession[] {
  const uname = params.username.trim();
  if (!uname) return params.existingSessions;
  const key = uname.toLowerCase();
  const nowIso = new Date().toISOString();
  const normCaller = params.callerId ? normalizeMacAddress(params.callerId) : undefined;

  let found = false;
  const nowMs = Date.now();
  const next = params.existingSessions.map((s) => {
    if (s.username.trim().toLowerCase() !== key) return s;
    found = true;

    const nextOfflineSince = params.online
      ? undefined
      : s.online || !s.offlineSince
        ? nowIso
        : s.offlineSince;
    const nextDowntime = params.online
      ? undefined
      : formatDowntimeDuration(nextOfflineSince, params.lastLog || s.lastLog, nowMs) || '0s';

    return {
      ...s,
      online: params.online,
      ...(params.ipAddress ? { ipAddress: params.ipAddress } : params.online ? {} : { ipAddress: undefined }),
      ...(normCaller ? { callerId: normCaller } : {}),
      ...(params.uptime ? { uptime: params.uptime } : params.online ? {} : { uptime: undefined }),
      offlineSince: nextOfflineSince,
      downtime: nextDowntime,
      ...(params.profile ? { profile: params.profile } : {}),
      ...(params.rxBytes !== undefined && params.rxBytes !== null
        ? { rxBytes: params.rxBytes, downloadBytes: params.rxBytes }
        : {}),
      ...(params.txBytes !== undefined && params.txBytes !== null
        ? { txBytes: params.txBytes, uploadBytes: params.txBytes }
        : {}),
      lastLog:
        params.lastLog ||
        (params.online
          ? `Online via Webhook · ${new Date().toLocaleTimeString()}`
          : `Offline via Webhook · ${new Date().toLocaleTimeString()}`),
      lastSeenAt: nowIso,
    };
  });

  if (!found) {
    const created = parseMikrotikSessionsPayload([
      {
        username: uname,
        online: params.online,
        ipAddress: params.ipAddress,
        callerId: normCaller,
        uptime: params.uptime,
        profile: params.profile,
        rxBytes: params.rxBytes,
        txBytes: params.txBytes,
        lastLog:
          params.lastLog ||
          (params.online ? 'Online via Webhook' : 'Offline via Webhook'),
      },
    ]);
    if (!params.online && created[0]) {
      created[0].offlineSince = nowIso;
      created[0].downtime = '0s';
    }
    return [...created, ...next];
  }

  return next;
}
