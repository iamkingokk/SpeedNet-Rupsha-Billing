import type {
  Customer,
  DiscordNetworkWebhookConfig,
  NetworkNotificationEventItem,
} from '../src/types/portal';
import {
  addDaysToISO,
  BRAND_NAME,
  formatLongDate,
  getCustomerDueAmount,
  getDaysUntilExpiry,
  getReminderBillAmount,
  HELPLINE_NUMBER,
  MERCHANT_NUMBER,
  toBengaliDigits,
} from '../src/utils/billing.js';
import type { DiscordWebhookConfig } from './seedData';

const ALLOWED_DISCORD_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'ptb.discord.com',
  'canary.discord.com',
]);

const DISCORD_WEBHOOK_PATH_RE = /^\/api\/webhooks\/\d{17,22}\/[A-Za-z0-9_-]{30,120}\/?$/;

export const DEFAULT_DISCORD_TIMEZONE = 'Asia/Dhaka';
export const DEFAULT_DISCORD_SEND_HOUR = 10;
export const DEFAULT_DISCORD_SEND_MINUTE = 0;
export const DEFAULT_EXPIRED_INTERVAL_DAYS = 3;

/**
 * Strictly validates a Discord Webhook URL to prevent SSRF, open redirects,
 * credential smuggling, or non-Discord hosts.
 */
export function validateDiscordWebhookUrl(raw: string): URL | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.length > 320) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port) return null;
    if (!ALLOWED_DISCORD_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    if (!DISCORD_WEBHOOK_PATH_RE.test(parsed.pathname)) return null;
    // Canonicalize without arbitrary query parameters or fragments
    return new URL(`https://${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/$/, '')}`);
  } catch {
    return null;
  }
}

/**
 * Masks the secret token segment of a Discord Webhook URL before sending to the browser UI.
 */
export function maskDiscordWebhookUrl(raw: string): string {
  const parsed = validateDiscordWebhookUrl(raw);
  if (!parsed) return '';
  const parts = parsed.pathname.split('/').filter(Boolean); // ['api', 'webhooks', id, token]
  if (parts.length < 4) return '';
  const webhookId = parts[2];
  const token = parts[3];
  const tail = token.slice(-4);
  return `https://${parsed.hostname}/api/webhooks/${webhookId}/••••••••••••${tail}`;
}

export function getResolvedDiscordWebhook(
  config?: DiscordWebhookConfig
): { url: URL | null; source: 'portal' | 'env' | 'none'; rawUrl: string } {
  if (config?.webhookUrl) {
    const validPortal = validateDiscordWebhookUrl(config.webhookUrl);
    if (validPortal) {
      return { url: validPortal, source: 'portal', rawUrl: validPortal.toString() };
    }
  }
  const envRaw = (process.env.DISCORD_WEBHOOK_URL || '').trim();
  if (envRaw) {
    const validEnv = validateDiscordWebhookUrl(envRaw);
    if (validEnv) {
      return { url: validEnv, source: 'env', rawUrl: validEnv.toString() };
    }
  }
  return { url: null, source: 'none', rawUrl: '' };
}

export function getResolvedExpiredDiscordWebhook(
  config?: DiscordWebhookConfig
): { url: URL | null; source: 'portal' | 'env' | 'none'; rawUrl: string } {
  if (config?.webhookUrl) {
    const validPortal = validateDiscordWebhookUrl(config.webhookUrl);
    if (validPortal) {
      return { url: validPortal, source: 'portal', rawUrl: validPortal.toString() };
    }
  }
  const envRaw = (process.env.DISCORD_EXPIRED_WEBHOOK_URL || '').trim();
  if (envRaw) {
    const validEnv = validateDiscordWebhookUrl(envRaw);
    if (validEnv) {
      return { url: validEnv, source: 'env', rawUrl: validEnv.toString() };
    }
  }
  return { url: null, source: 'none', rawUrl: '' };
}

export function getResolvedNetworkDiscordWebhook(
  config?: DiscordNetworkWebhookConfig,
  fallbackConfig?: DiscordWebhookConfig,
  allowFallback = false
): { url: URL | null; source: 'portal' | 'env' | 'fallback' | 'none'; rawUrl: string } {
  if (config?.webhookUrl) {
    const validPortal = validateDiscordWebhookUrl(config.webhookUrl);
    if (validPortal) {
      return { url: validPortal, source: 'portal', rawUrl: validPortal.toString() };
    }
  }
  const envRaw = (process.env.DISCORD_NETWORK_WEBHOOK_URL || '').trim();
  if (envRaw) {
    const validEnv = validateDiscordWebhookUrl(envRaw);
    if (validEnv) {
      return { url: validEnv, source: 'env', rawUrl: validEnv.toString() };
    }
  }
  if (allowFallback) {
    const fb = getResolvedDiscordWebhook(fallbackConfig);
    if (fb.url) {
      return { url: fb.url, source: 'fallback', rawUrl: fb.rawUrl };
    }
  }
  return { url: null, source: 'none', rawUrl: '' };
}

export function buildNetworkAlertDiscordPayload(
  events: NetworkNotificationEventItem[],
  kind: 'offline' | 'still_offline' | 'online'
): {
  username: string;
  content: string;
  embeds: Array<{
    title: string;
    description: string;
    color: number;
    fields: Array<{ name: string; value: string; inline?: boolean }>;
    footer: { text: string };
    timestamp: string;
  }>;
} {
  const color =
    kind === 'offline' ? 0xef4444 : kind === 'still_offline' ? 0xf59e0b : 0x10b981;
  const header =
    kind === 'offline'
      ? `🔴 **User Offline Alert (${events.length})**`
      : kind === 'still_offline'
        ? `🟠 **Still Offline — 2nd Reminder (${events.length})**`
        : `🟢 **User Back Online (${events.length})**`;

  const embeds = events.slice(0, 8).map((ev) => ({
    title: ev.title.slice(0, 240),
    description: ev.body.slice(0, 1800),
    color,
    fields: [
      { name: 'Customer', value: ev.customerName || '—', inline: true },
      { name: 'PPPoE ID', value: ev.pppoeUsername ? `\`${ev.pppoeUsername}\`` : '—', inline: true },
      ...(ev.downTime ? [{ name: 'Offline Duration', value: ev.downTime, inline: true }] : []),
      ...(ev.tjLabel || ev.area || ev.ponPort
        ? [
            {
              name: 'Location',
              value: [ev.ponPort, ev.tjLabel, ev.area].filter(Boolean).join(' · ') || '—',
              inline: true,
            },
          ]
        : []),
      ...(ev.tjCoreColor || ev.fiberCoreColor || ev.splitterPort
        ? [
            {
              name: 'Fiber Core',
              value:
                [
                  ev.tjCoreColor ? `TJ Core: ${ev.tjCoreColor}` : null,
                  ev.fiberCoreColor
                    ? `Drop: ${ev.fiberCoreColor}${ev.splitterPort ? ` (P${ev.splitterPort})` : ''}`
                    : ev.splitterPort
                      ? `Port ${ev.splitterPort}`
                      : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || '—',
              inline: true,
            },
          ]
        : []),
    ],
    footer: { text: `${BRAND_NAME} · Live Network Monitor` },
    timestamp: Number.isFinite(Date.parse(ev.timestamp))
      ? new Date(ev.timestamp).toISOString()
      : new Date().toISOString(),
  }));

  return {
    username: `${BRAND_NAME} Live Alerts`,
    content: header,
    embeds,
  };
}

export function getZonedClockParts(
  now: Date = new Date(),
  timeZone: string = DEFAULT_DISCORD_TIMEZONE
): { isoDate: string; hour: number; minute: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(now);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const hourNum = Number(map.hour ?? 0) % 24;
  const minuteNum = Number(map.minute ?? 0);
  return {
    isoDate: `${map.year}-${map.month}-${map.day}`,
    hour: Number.isFinite(hourNum) ? hourNum : 0,
    minute: Number.isFinite(minuteNum) ? minuteNum : 0,
  };
}

export function formatSendTimeLabel(hour: number, minute: number): string {
  const safeHour = Math.max(0, Math.min(23, Math.floor(hour)));
  const safeMinute = Math.max(0, Math.min(59, Math.floor(minute)));
  const hh = String(safeHour).padStart(2, '0');
  const mm = String(safeMinute).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Pure schedule check: triggers once per day starting at sendHour:sendMinute (default 10:00 AM BD Time).
 */
export function shouldRunScheduledDiscordReminder(
  config: DiscordWebhookConfig | undefined,
  now: Date,
  resolvedUrl: URL | null
): boolean {
  if (!resolvedUrl) return false;
  const enabled = config ? config.enabled : true;
  if (!enabled) return false;

  const tz = config?.timezone || DEFAULT_DISCORD_TIMEZONE;
  const sendHour = typeof config?.sendHour === 'number' ? config.sendHour : DEFAULT_DISCORD_SEND_HOUR;
  const sendMinute =
    typeof config?.sendMinute === 'number' ? config.sendMinute : DEFAULT_DISCORD_SEND_MINUTE;

  const clock = getZonedClockParts(now, tz);
  if (config?.lastSentDate === clock.isoDate) {
    return false;
  }
  return clock.hour > sendHour || (clock.hour === sendHour && clock.minute >= sendMinute);
}

/**
 * Computes the next scheduled ISO date for an every-N-days channel (e.g. every 3 days).
 * If never sent yet, next send date is today.
 */
export function getNextIntervalSendDate(
  lastSentDate: string | undefined | null,
  intervalDays: number,
  todayIso: string
): string {
  const safeInterval = Math.max(1, Math.min(30, Math.floor(intervalDays || DEFAULT_EXPIRED_INTERVAL_DAYS)));
  if (!lastSentDate) return todayIso;
  const nextDate = addDaysToISO(lastSentDate, safeInterval);
  return nextDate < todayIso ? todayIso : nextDate;
}

/**
 * Pure schedule check for the Expired List channel:
 * Fires today if never sent yet, then every `intervalDays` (default 3 days) at sendHour:sendMinute BD Time.
 */
export function shouldRunScheduledExpiredDiscordReminder(
  config: DiscordWebhookConfig | undefined,
  now: Date,
  resolvedUrl: URL | null
): boolean {
  if (!resolvedUrl) return false;
  const enabled = config ? config.enabled : true;
  if (!enabled) return false;

  const tz = config?.timezone || DEFAULT_DISCORD_TIMEZONE;
  const sendHour = typeof config?.sendHour === 'number' ? config.sendHour : DEFAULT_DISCORD_SEND_HOUR;
  const sendMinute =
    typeof config?.sendMinute === 'number' ? config.sendMinute : DEFAULT_DISCORD_SEND_MINUTE;
  const intervalDays = Math.max(
    1,
    Math.min(30, Math.floor(config?.intervalDays ?? DEFAULT_EXPIRED_INTERVAL_DAYS))
  );

  const clock = getZonedClockParts(now, tz);
  const reachedTime = clock.hour > sendHour || (clock.hour === sendHour && clock.minute >= sendMinute);
  if (!reachedTime) return false;

  if (!config?.lastSentDate) {
    return true;
  }

  // Exact calendar days elapsed since lastSentDate (positive when clock.isoDate > lastSentDate)
  const daysElapsed = getDaysUntilExpiry(clock.isoDate, config.lastSentDate);
  return daysElapsed >= intervalDays;
}

export interface DiscordEmbed {
  title?: string;
  description?: string;
  color?: number;
  fields?: { name: string; value: string; inline?: boolean }[];
  footer?: { text: string };
  timestamp?: string;
}

export interface DiscordWebhookPayload {
  username: string;
  content?: string;
  embeds: DiscordEmbed[];
}

function chunkBlocksForEmbed(blocks: string[], maxChars = 3400): string[] {
  if (blocks.length === 0) return [];
  const chunks: string[] = [];
  let current = '';
  for (const block of blocks) {
    const next = current ? `${current}\n\n${block}` : block;
    if (next.length > maxChars && current) {
      chunks.push(current);
      current = block;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function formatCustomerDiscordBlock(c: Customer, idx: number): string {
  const serial = toBengaliDigits(idx + 1);
  const due = getCustomerDueAmount(c);
  const billAmount = getReminderBillAmount(c);
  const amountLine =
    due > 0
      ? `> 💰 বকেয়া: **৳ ${Math.round(due).toLocaleString('en-US')}/-**`
      : `> 💰 বিল: **৳ ${Math.round(billAmount).toLocaleString('en-US')}/-**`;

  return [
    `**${serial}. ${c.name.trim()}** (ID: \`${c.custId}\`)`,
    `> 📱 মোবাইল: \`${c.mobile}\``,
    `> 📦 প্যাকেজ: \`${c.packageName || 'Internet'}\``,
    amountLine,
    `> ⏰ **আসন্ন মেয়াদ শেষ হবে ১ দিন পরে**`,
  ].join('\n');
}

export function normalizeDiscordCustomerName(name: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Generates deterministic deduplication keys for a customer's current expiry cycle.
 * Matches BOTH Cust ID + Exp Date and normalized Name + Exp Date so the same person
 * (e.g. "Mehedi Hasan") is never sent a second time for the same expiry cycle.
 */
export function getDiscordCustomerSentKeys(c: Customer): string[] {
  const keys: string[] = [];
  const exp = String(c.expDate || '').trim();
  const custKey = String(c.custId || '')
    .trim()
    .toLowerCase();
  const nameKey = normalizeDiscordCustomerName(c.name);
  if (custKey) keys.push(`id:${custKey}|exp:${exp}`);
  if (nameKey) keys.push(`name:${nameKey}|exp:${exp}`);
  return keys;
}

export function hasCustomerBeenSentToDiscord(
  c: Customer,
  sentKeys?: Record<string, string>
): boolean {
  if (!sentKeys) return false;
  return getDiscordCustomerSentKeys(c).some((k) => Boolean(sentKeys[k]));
}

/**
 * Records sent customers in the channel's persistent ledger and gently prunes entries older than 180 days.
 */
export function recordCustomersSentToDiscord(
  existingSentKeys: Record<string, string> | undefined,
  customers: Customer[],
  sentAtIso: string = new Date().toISOString()
): Record<string, string> {
  const next: Record<string, string> = {};
  const cutoffMs = Date.now() - 180 * 86_400_000;

  if (existingSentKeys) {
    for (const [key, ts] of Object.entries(existingSentKeys)) {
      const parsedMs = Date.parse(ts);
      if (!Number.isFinite(parsedMs) || parsedMs >= cutoffMs) {
        next[key] = ts;
      }
    }
  }

  for (const c of customers) {
    for (const key of getDiscordCustomerSentKeys(c)) {
      next[key] = sentAtIso;
    }
  }

  return next;
}

function deduplicateDiscordTargets(
  candidates: Customer[],
  sentKeys?: Record<string, string>
): {
  eligible: Customer[];
  alreadySentCustomers: Customer[];
  alreadySentCount: number;
} {
  const eligible: Customer[] = [];
  const alreadySentCustomers: Customer[] = [];
  const seenCustIds = new Set<string>();
  const seenNames = new Set<string>();

  for (const c of candidates) {
    const custKey = String(c.custId || '')
      .trim()
      .toLowerCase();
    const nameKey = normalizeDiscordCustomerName(c.name);

    // Intra-batch deduplication: never include the same Cust ID or Name twice in one Discord send
    if ((custKey && seenCustIds.has(custKey)) || (nameKey && seenNames.has(nameKey))) {
      continue;
    }
    if (custKey) seenCustIds.add(custKey);
    if (nameKey) seenNames.add(nameKey);

    // Historical deduplication: never re-send a customer who was already sent for this expiry cycle
    if (hasCustomerBeenSentToDiscord(c, sentKeys)) {
      alreadySentCustomers.push(c);
      continue;
    }

    eligible.push(c);
  }

  return {
    eligible,
    alreadySentCustomers,
    alreadySentCount: alreadySentCustomers.length,
  };
}

/**
 * Selects ONLY active customers whose connection expires tomorrow (exactly 1 day left),
 * skipping anyone already sent to Discord for this expiry cycle and deduplicating within the batch.
 */
export function getDiscordReminderTargets(
  customers: Customer[],
  referenceDate: string,
  sentKeys?: Record<string, string>
): {
  tomorrowExpiring: Customer[];
  tomorrowDate: string;
  totalTargets: number;
  alreadySentCount: number;
  alreadySentCustIds: string[];
} {
  const candidates = customers
    .filter(
      (c) => c.status !== 'Disabled' && getDaysUntilExpiry(c.expDate, referenceDate) === 1
    )
    .sort((a, b) =>
      normalizeDiscordCustomerName(a.name).localeCompare(normalizeDiscordCustomerName(b.name))
    );

  const { eligible, alreadySentCustomers, alreadySentCount } = deduplicateDiscordTargets(
    candidates,
    sentKeys
  );

  return {
    tomorrowExpiring: eligible,
    tomorrowDate: addDaysToISO(referenceDate, 1),
    totalTargets: eligible.length,
    alreadySentCount,
    alreadySentCustIds: alreadySentCustomers.map((c) => c.custId),
  };
}

/**
 * Builds a single clean, vertically aligned Discord Embed listing ONLY unsent customers
 * whose connection will turn off tomorrow (1 day before expiry).
 */
export function buildDiscordReminderPayloads(
  customers: Customer[],
  referenceDate: string,
  options?: { isTest?: boolean; sendTimeLabel?: string; sentKeys?: Record<string, string> }
): {
  payloads: DiscordWebhookPayload[];
  totalTargets: number;
  sentCustomers: Customer[];
  alreadySentCount: number;
} {
  const targets = getDiscordReminderTargets(
    customers,
    referenceDate,
    options?.isTest ? undefined : options?.sentKeys
  );
  const dateDisplay = formatLongDate(referenceDate);
  const tomorrowDisplay = formatLongDate(targets.tomorrowDate);
  const timeLabel = options?.sendTimeLabel || '10:00';
  const footerText = `${BRAND_NAME} Billing · Daily ${timeLabel} BD · Helpline: ${HELPLINE_NUMBER} · Merchant: ${MERCHANT_NUMBER}`;
  const nowIso = new Date().toISOString();

  const headerLines = [
    `📅 আজকের তারিখ: **${dateDisplay}**`,
    `📅 মেয়াদ শেষ হবে: **${tomorrowDisplay}** (আগামীকাল)`,
    `👥 মোট গ্রাহক: **${toBengaliDigits(targets.totalTargets)} জন**`,
    '────────────────────────',
  ];

  const baseTitle = options?.isTest
    ? '✅ স্পিডনেট রূপসা — টেস্ট রিমাইন্ডার (আসন্ন মেয়াদ শেষ হবে ১ দিন পরে)'
    : '⏰ স্পিডনেট রূপসা — আসন্ন মেয়াদ শেষ হবে ১ দিন পরে';

  const embeds: DiscordEmbed[] = [];

  if (targets.tomorrowExpiring.length === 0) {
    embeds.push({
      title: baseTitle,
      description: [
        ...headerLines,
        '🎉 আগামীকাল মেয়াদ শেষ হওয়ার মতো কোনো নতুন গ্রাহক নেই।',
      ].join('\n'),
      color: 0x059669,
      footer: { text: footerText },
      timestamp: nowIso,
    });
  } else {
    const blocks = targets.tomorrowExpiring.map((c, idx) => formatCustomerDiscordBlock(c, idx));
    const chunks = chunkBlocksForEmbed(blocks, 3000);
    chunks.forEach((chunk, idx) => {
      const description = idx === 0 ? `${headerLines.join('\n')}\n\n${chunk}` : chunk;
      embeds.push({
        title: chunks.length > 1 ? `${baseTitle} (${idx + 1}/${chunks.length})` : baseTitle,
        description,
        color: 0x0284c7,
        footer: { text: footerText },
        timestamp: idx === 0 ? nowIso : undefined,
      });
    });
  }

  // Group embeds safely respecting Discord's max 10 embeds & 6000 total characters per webhook POST
  const payloads: DiscordWebhookPayload[] = [];
  let currentBatch: DiscordEmbed[] = [];
  let currentChars = 0;

  for (const embed of embeds) {
    const embedSize =
      (embed.title?.length || 0) +
      (embed.description?.length || 0) +
      (embed.footer?.text.length || 0);

    if (
      currentBatch.length > 0 &&
      (currentBatch.length >= 4 || currentChars + embedSize > 5200)
    ) {
      payloads.push({
        username: `${BRAND_NAME} Reminder`,
        embeds: currentBatch,
      });
      currentBatch = [];
      currentChars = 0;
    }
    currentBatch.push(embed);
    currentChars += embedSize;
  }

  if (currentBatch.length > 0) {
    payloads.push({
      username: `${BRAND_NAME} Reminder`,
      embeds: currentBatch,
    });
  }

  return {
    payloads,
    totalTargets: targets.totalTargets,
    sentCustomers: targets.tomorrowExpiring,
    alreadySentCount: targets.alreadySentCount,
  };
}

async function postSingleDiscordPayload(
  webhookUrl: URL,
  payload: DiscordWebhookPayload,
  timeoutMs = 12000
): Promise<{ ok: boolean; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(webhookUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: controller.signal,
    });

    if (res.status === 429) {
      const retryData = (await res.json().catch(() => ({}))) as { retry_after?: number };
      const waitMs = Math.min(4000, Math.max(500, Math.ceil((retryData.retry_after || 1) * 1000)));
      await new Promise((r) => setTimeout(r, waitMs));
      const retryRes = await fetch(webhookUrl.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: controller.signal,
      });
      if (!retryRes.ok) {
        return { ok: false, error: `Discord rate-limited request (HTTP ${retryRes.status}).` };
      }
      return { ok: true };
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 404) {
        return {
          ok: false,
          error: 'Discord Webhook URL-টি সঠিক নয় বা ডিলিট করা হয়েছে (HTTP ' + res.status + ')।',
        };
      }
      return { ok: false, error: `Discord Webhook HTTP ${res.status} ত্রুটি দিয়েছে।` };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Discord-এ সংযোগ করা যায়নি।',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Dispatches the SpeedNet Rupsha 1-day-before-expiry reminder to Discord Webhook,
 * strictly skipping customers who were already sent for the same expiry date.
 */
export async function sendDiscordReminderDigest(
  webhookUrl: URL,
  customers: Customer[],
  referenceDate: string,
  options?: {
    isTest?: boolean;
    sendTimeLabel?: string;
    skipIfEmpty?: boolean;
    sentKeys?: Record<string, string>;
  }
): Promise<{
  ok: boolean;
  sentMessages: number;
  customerCount: number;
  sentCustomers: Customer[];
  alreadySentCount: number;
  error?: string;
}> {
  const { payloads, totalTargets, sentCustomers, alreadySentCount } = buildDiscordReminderPayloads(
    customers,
    referenceDate,
    options
  );

  // Never send duplicate/empty messages on live sends when all eligible customers were already sent or none exist
  if (!options?.isTest && totalTargets === 0 && (options?.skipIfEmpty || alreadySentCount > 0)) {
    return {
      ok: true,
      sentMessages: 0,
      customerCount: 0,
      sentCustomers: [],
      alreadySentCount,
    };
  }

  let sentMessages = 0;
  for (const payload of payloads) {
    const res = await postSingleDiscordPayload(webhookUrl, payload);
    if (!res.ok) {
      return {
        ok: false,
        sentMessages,
        customerCount: totalTargets,
        sentCustomers: [],
        alreadySentCount,
        error: res.error,
      };
    }
    sentMessages += 1;
    if (payloads.length > 1) {
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  return {
    ok: true,
    sentMessages,
    customerCount: totalTargets,
    sentCustomers,
    alreadySentCount,
  };
}

function formatExpiredCustomerDiscordBlock(c: Customer, referenceDate: string, idx: number): string {
  const serial = toBengaliDigits(idx + 1);
  const overdueDays = Math.max(1, Math.abs(getDaysUntilExpiry(c.expDate, referenceDate)));
  const due = getCustomerDueAmount(c);
  const billAmount = getReminderBillAmount(c);
  const amountLine =
    due > 0
      ? `> 💰 বকেয়া: **৳ ${Math.round(due).toLocaleString('en-US')}/-**`
      : `> 💰 বিল: **৳ ${Math.round(billAmount).toLocaleString('en-US')}/-**`;

  return [
    `**${serial}. ${c.name.trim()}** (ID: \`${c.custId}\`)`,
    `> 📱 মোবাইল: \`${c.mobile}\``,
    `> 📦 প্যাকেজ: \`${c.packageName || 'Internet'}\``,
    amountLine,
    `> 📅 মেয়াদ শেষ: \`${formatLongDate(c.expDate)}\``,
    `> 🚫 **মেয়াদ শেষ হয়েছে (${toBengaliDigits(overdueDays)} দিন আগে)**`,
  ].join('\n');
}

/**
 * Selects non-disabled customers whose connection is currently expired (off / expDate < referenceDate),
 * skipping anyone already sent to Discord for this expiry cycle so the same customer is never sent twice.
 */
export function getExpiredDiscordTargets(
  customers: Customer[],
  referenceDate: string,
  sentKeys?: Record<string, string>
): {
  expiredUsers: Customer[];
  totalTargets: number;
  totalDueAmount: number;
  alreadySentCount: number;
  alreadySentCustIds: string[];
} {
  const candidates = customers
    .filter((c) => c.status !== 'Disabled' && getDaysUntilExpiry(c.expDate, referenceDate) < 0)
    .sort(
      (a, b) =>
        getDaysUntilExpiry(b.expDate, referenceDate) - getDaysUntilExpiry(a.expDate, referenceDate)
    );

  const { eligible, alreadySentCustomers, alreadySentCount } = deduplicateDiscordTargets(
    candidates,
    sentKeys
  );

  const totalDueAmount = eligible.reduce((sum, c) => sum + getReminderBillAmount(c), 0);

  return {
    expiredUsers: eligible,
    totalTargets: eligible.length,
    totalDueAmount,
    alreadySentCount,
    alreadySentCustIds: alreadySentCustomers.map((c) => c.custId),
  };
}

/**
 * Builds clean, vertically aligned red Discord Embeds listing unsent Expired (off-line) customers.
 * Scheduled every 3 days (configurable) at 10:00 AM Bangladesh Time, with strict duplicate prevention.
 */
export function buildExpiredDiscordReminderPayloads(
  customers: Customer[],
  referenceDate: string,
  options?: {
    isTest?: boolean;
    sendTimeLabel?: string;
    intervalDays?: number;
    sentKeys?: Record<string, string>;
  }
): {
  payloads: DiscordWebhookPayload[];
  totalTargets: number;
  sentCustomers: Customer[];
  alreadySentCount: number;
} {
  const targets = getExpiredDiscordTargets(
    customers,
    referenceDate,
    options?.isTest ? undefined : options?.sentKeys
  );
  const dateDisplay = formatLongDate(referenceDate);
  const timeLabel = options?.sendTimeLabel || '10:00';
  const intervalDays = Math.max(
    1,
    Math.min(30, Math.floor(options?.intervalDays ?? DEFAULT_EXPIRED_INTERVAL_DAYS))
  );
  const footerText = `${BRAND_NAME} Billing · Every ${intervalDays} Days (${timeLabel} BD) · Helpline: ${HELPLINE_NUMBER}`;
  const nowIso = new Date().toISOString();

  const headerLines = [
    `📅 আজকের তারিখ: **${dateDisplay}**`,
    `🔁 শিডিউল: প্রতি **${toBengaliDigits(intervalDays)} দিন পর পর** সকাল **${timeLabel}** (BD Time)`,
    `🚫 মোট নতুন অফ / মেয়াদোত্তীর্ণ গ্রাহক: **${toBengaliDigits(targets.totalTargets)} জন**`,
    `💰 মোট বকেয়া / বিল: **৳ ${Math.round(targets.totalDueAmount).toLocaleString('en-US')}/-**`,
    '────────────────────────',
  ];

  const baseTitle = options?.isTest
    ? '✅ স্পিডনেট রূপসা — টেস্ট (সকল মেয়াদোত্তীর্ণ / অফ লাইন তালিকা)'
    : '🚫 স্পিডনেট রূপসা — সকল মেয়াদোত্তীর্ণ / অফ লাইন গ্রাহক তালিকা';

  const embeds: DiscordEmbed[] = [];

  if (targets.expiredUsers.length === 0) {
    embeds.push({
      title: baseTitle,
      description: [
        ...headerLines,
        '🎉 বর্তমানে নতুন কোনো মেয়াদোত্তীর্ণ বা অফ লাইন গ্রাহক নেই।',
      ].join('\n'),
      color: 0x059669,
      footer: { text: footerText },
      timestamp: nowIso,
    });
  } else {
    const blocks = targets.expiredUsers.map((c, idx) =>
      formatExpiredCustomerDiscordBlock(c, referenceDate, idx)
    );
    const chunks = chunkBlocksForEmbed(blocks, 2900);
    chunks.forEach((chunk, idx) => {
      const description = idx === 0 ? `${headerLines.join('\n')}\n\n${chunk}` : chunk;
      embeds.push({
        title: chunks.length > 1 ? `${baseTitle} (${idx + 1}/${chunks.length})` : baseTitle,
        description,
        color: 0xe11d48,
        footer: { text: footerText },
        timestamp: idx === 0 ? nowIso : undefined,
      });
    });
  }

  const payloads: DiscordWebhookPayload[] = [];
  let currentBatch: DiscordEmbed[] = [];
  let currentChars = 0;

  for (const embed of embeds) {
    const embedSize =
      (embed.title?.length || 0) +
      (embed.description?.length || 0) +
      (embed.footer?.text.length || 0);

    if (
      currentBatch.length > 0 &&
      (currentBatch.length >= 4 || currentChars + embedSize > 5200)
    ) {
      payloads.push({
        username: `${BRAND_NAME} Expired Alert`,
        embeds: currentBatch,
      });
      currentBatch = [];
      currentChars = 0;
    }
    currentBatch.push(embed);
    currentChars += embedSize;
  }

  if (currentBatch.length > 0) {
    payloads.push({
      username: `${BRAND_NAME} Expired Alert`,
      embeds: currentBatch,
    });
  }

  return {
    payloads,
    totalTargets: targets.totalTargets,
    sentCustomers: targets.expiredUsers,
    alreadySentCount: targets.alreadySentCount,
  };
}

/**
 * Dispatches unsent Expired / Off-line customers to the dedicated Expired Discord Webhook,
 * strictly skipping customers who were already sent for the same expiry date.
 */
export async function sendExpiredDiscordReminderDigest(
  webhookUrl: URL,
  customers: Customer[],
  referenceDate: string,
  options?: {
    isTest?: boolean;
    sendTimeLabel?: string;
    intervalDays?: number;
    skipIfEmpty?: boolean;
    sentKeys?: Record<string, string>;
  }
): Promise<{
  ok: boolean;
  sentMessages: number;
  customerCount: number;
  sentCustomers: Customer[];
  alreadySentCount: number;
  error?: string;
}> {
  const { payloads, totalTargets, sentCustomers, alreadySentCount } =
    buildExpiredDiscordReminderPayloads(customers, referenceDate, options);

  // Never re-send duplicate or empty messages on live sends when all expired users were already sent
  if (!options?.isTest && totalTargets === 0 && (options?.skipIfEmpty || alreadySentCount > 0)) {
    return {
      ok: true,
      sentMessages: 0,
      customerCount: 0,
      sentCustomers: [],
      alreadySentCount,
    };
  }

  let sentMessages = 0;
  for (const payload of payloads) {
    const res = await postSingleDiscordPayload(webhookUrl, payload);
    if (!res.ok) {
      return {
        ok: false,
        sentMessages,
        customerCount: totalTargets,
        sentCustomers: [],
        alreadySentCount,
        error: res.error,
      };
    }
    sentMessages += 1;
    if (payloads.length > 1) {
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  return {
    ok: true,
    sentMessages,
    customerCount: totalTargets,
    sentCustomers,
    alreadySentCount,
  };
}
