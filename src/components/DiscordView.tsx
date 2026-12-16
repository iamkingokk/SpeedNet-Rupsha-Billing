import {
  AlertTriangle,
  BellRing,
  CalendarClock,
  CheckCircle2,
  Clock,
  FlaskConical,
  Link2,
  MessageSquareText,
  RefreshCw,
  Send,
  ShieldCheck,
  Unlink,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import type {
  AutoPushConfig,
  Customer,
  DiscordNetworkWebhookPublicStatus,
  NeonPostgresStatusSnapshot,
} from '../types/portal';
import {
  formatNetworkNotificationEvent,
  formatOfflineDelayLabel,
} from '../utils/networkNotifications';
import { formatTjLabel } from '../utils/pon';
import {
  addDaysToISO,
  formatLongDate,
  formatTaka,
  getCustomerDueAmount,
  getDaysUntilExpiry,
  getReminderBillAmount,
  toBengaliDigits,
} from '../utils/billing';

interface DiscordViewProps {
  customers: Customer[];
  referenceDate: string;
  autoPushConfig?: AutoPushConfig;
}

const SETUP_STEPS = [
  {
    step: '01',
    title: 'Open Channel Settings',
    bengali: 'ডিসকর্ড চ্যানেল সেটিংস খুলুন',
    desc: 'Open your Discord server, hover over the channel you want alerts in, and click Edit Channel (Gear icon).',
  },
  {
    step: '02',
    title: 'Create New Webhook',
    bengali: 'Integrations -> Webhooks -> New Webhook',
    desc: 'Go to Integrations -> Webhooks -> New Webhook. Create one for 1-Day Reminder and another for Expired List.',
  },
  {
    step: '03',
    title: 'Copy Webhook URL',
    bengali: 'Copy Webhook URL বাটনে ক্লিক করুন',
    desc: 'Click "Copy Webhook URL" on each webhook. It starts with https://discord.com/api/webhooks/ followed by ID and token.',
  },
  {
    step: '04',
    title: 'Paste Above & Test',
    bengali: 'উপরে পেস্ট করে Save & Send Test দিন',
    desc: 'Paste each URL into its own card above, click Save & Connect, then click Send Test to verify delivery.',
  },
];

export function DiscordView({ customers, referenceDate, autoPushConfig }: DiscordViewProps) {
  const [loading, setLoading] = useState(true);

  // Channel 1: 1-Day-Before Expiring Reminder (Daily 10:00 AM BD Time)
  const [configured, setConfigured] = useState(false);
  const [maskedUrl, setMaskedUrl] = useState('');
  const [source, setSource] = useState<'portal' | 'env' | 'none'>('none');
  const [enabled, setEnabled] = useState(true);
  const [sendTime, setSendTime] = useState('10:00');
  const [lastSentDate, setLastSentDate] = useState<string | null>(null);
  const [lastSentAt, setLastSentAt] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [webhookInput, setWebhookInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [sendingMode, setSendingMode] = useState<'test' | 'live' | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Channel 2: Dedicated Expired / Off-Line Users List (Every 3 Days, 10:00 AM BD Time)
  const [expConfigured, setExpConfigured] = useState(false);
  const [expMaskedUrl, setExpMaskedUrl] = useState('');
  const [expSource, setExpSource] = useState<'portal' | 'env' | 'none'>('none');
  const [expEnabled, setExpEnabled] = useState(true);
  const [expSendTime, setExpSendTime] = useState('10:00');
  const [expIntervalDays, setExpIntervalDays] = useState<number>(3);
  const [expLastSentDate, setExpLastSentDate] = useState<string | null>(null);
  const [expLastSentAt, setExpLastSentAt] = useState<string | null>(null);
  const [expNextSendDate, setExpNextSendDate] = useState<string>(referenceDate);
  const [expLastError, setExpLastError] = useState<string | null>(null);
  const [expWebhookInput, setExpWebhookInput] = useState('');
  const [expSaving, setExpSaving] = useState(false);
  const [expSendingMode, setExpSendingMode] = useState<'test' | 'live' | null>(null);
  const [expDisconnecting, setExpDisconnecting] = useState(false);
  const [expFeedback, setExpFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const [alreadySentCount, setAlreadySentCount] = useState(0);
  const [alreadySentCustIds, setAlreadySentCustIds] = useState<string[]>([]);
  const [expAlreadySentCount, setExpAlreadySentCount] = useState(0);
  const [expAlreadySentCustIds, setExpAlreadySentCustIds] = useState<string[]>([]);

  // Channel 3: Dedicated Live Network Alerts Webhook (User Offline / Still Offline 2nd Reminder / Back Online)
  const [netStatus, setNetStatus] = useState<DiscordNetworkWebhookPublicStatus | null>(null);
  const [neonStatus, setNeonStatus] = useState<NeonPostgresStatusSnapshot | null>(null);
  const [netWebhookInput, setNetWebhookInput] = useState('');
  const [netEnabled, setNetEnabled] = useState(true);
  const [netNotifyOffline, setNetNotifyOffline] = useState(true);
  const [netNotifyStillOffline, setNetNotifyStillOffline] = useState(true);
  const [netNotifyOnline, setNetNotifyOnline] = useState(true);
  const [netSaving, setNetSaving] = useState(false);
  const [netTesting, setNetTesting] = useState<string | null>(null);
  const [netFeedback, setNetFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [netPreviewTab, setNetPreviewTab] = useState<'offline' | 'still_offline' | 'online'>(
    'offline'
  );

  // Live Discord Preview tab switcher
  const [previewChannel, setPreviewChannel] = useState<'network' | 'upcoming' | 'expired'>(
    'network'
  );

  async function applyStatusFromServer() {
    const status = await api.getDiscordStatus();

    // Channel 1
    setConfigured(status.configured);
    setMaskedUrl(status.maskedUrl);
    setSource(status.source);
    setEnabled(status.enabled);
    setSendTime(status.sendTime || '10:00');
    setLastSentDate(status.lastSentDate);
    setLastSentAt(status.lastSentAt);
    setLastError(status.lastError);
    setAlreadySentCount(status.counts?.alreadySentCount || 0);
    setAlreadySentCustIds(status.counts?.alreadySentCustIds || []);

    // Channel 2
    if (status.expiredChannel) {
      setExpConfigured(status.expiredChannel.configured);
      setExpMaskedUrl(status.expiredChannel.maskedUrl);
      setExpSource(status.expiredChannel.source);
      setExpEnabled(status.expiredChannel.enabled);
      setExpSendTime(status.expiredChannel.sendTime || '10:00');
      setExpIntervalDays(status.expiredChannel.intervalDays || 3);
      setExpLastSentDate(status.expiredChannel.lastSentDate);
      setExpLastSentAt(status.expiredChannel.lastSentAt);
      setExpNextSendDate(status.expiredChannel.nextSendDate || referenceDate);
      setExpLastError(status.expiredChannel.lastError);
      setExpAlreadySentCount(status.expiredChannel.alreadySentCount || 0);
      setExpAlreadySentCustIds(status.expiredChannel.alreadySentCustIds || []);
    }

    // Channel 3: Live Network Alerts
    if (status.networkChannel) {
      setNetStatus(status.networkChannel);
      setNetEnabled(status.networkChannel.enabled);
      setNetNotifyOffline(status.networkChannel.notifyOffline);
      setNetNotifyStillOffline(status.networkChannel.notifyStillOffline);
      setNetNotifyOnline(status.networkChannel.notifyOnline);
    }
    if (status.neonStatus) {
      setNeonStatus(status.neonStatus);
    }
  }

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        await applyStatusFromServer();
      } catch (err) {
        if (!active) return;
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : 'Unable to load Discord webhook status.',
        });
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [referenceDate]);

  const summary = useMemo(() => {
    const upcomingSentSet = new Set(alreadySentCustIds.map((id) => id.trim().toLowerCase()));
    const expiredSentSet = new Set(expAlreadySentCustIds.map((id) => id.trim().toLowerCase()));

    const dedupeList = (list: Customer[], sentSet: Set<string>) => {
      const seenIds = new Set<string>();
      const seenNames = new Set<string>();
      const out: Customer[] = [];
      for (const c of list) {
        const cid = c.custId.trim().toLowerCase();
        const cname = c.name.trim().toLowerCase().replace(/\s+/g, ' ');
        if (sentSet.has(cid)) continue;
        if ((cid && seenIds.has(cid)) || (cname && seenNames.has(cname))) continue;
        if (cid) seenIds.add(cid);
        if (cname) seenNames.add(cname);
        out.push(c);
      }
      return out;
    };

    const tomorrowCandidates = customers
      .filter((c) => c.status !== 'Disabled' && getDaysUntilExpiry(c.expDate, referenceDate) === 1)
      .sort((a, b) => a.name.localeCompare(b.name));
    const tomorrowExpiring = dedupeList(tomorrowCandidates, upcomingSentSet);

    const expiredCandidates = customers
      .filter((c) => c.status !== 'Disabled' && getDaysUntilExpiry(c.expDate, referenceDate) < 0)
      .sort(
        (a, b) =>
          getDaysUntilExpiry(b.expDate, referenceDate) -
          getDaysUntilExpiry(a.expDate, referenceDate)
      );
    const expiredUsers = dedupeList(expiredCandidates, expiredSentSet);

    const expiredTotalAmount = expiredUsers.reduce((sum, c) => sum + getReminderBillAmount(c), 0);

    return {
      tomorrowExpiring,
      tomorrowDate: addDaysToISO(referenceDate, 1),
      expiredUsers,
      expiredTotalAmount,
    };
  }, [customers, referenceDate, alreadySentCustIds, expAlreadySentCustIds]);

  // Live Discord Network Alert Preview (Offline / 2nd Still-Offline Reminder / Back Online)
  const networkDiscordPreviews = useMemo(() => {
    const sampleCust =
      customers.find((c) => Boolean(c.pppoeUsername)) || customers[0] || null;
    const followupSec = autoPushConfig?.stillOfflineFollowupDelaySec || 900;
    const followupLabel = formatOfflineDelayLabel(followupSec);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const startedMs = nowMs - followupSec * 1000;
    const startedIso = new Date(startedMs).toISOString();
    const base = {
      customerName: sampleCust?.name || 'Rahim Uddin',
      area: sampleCust?.area || 'Rupsha East',
      pppoeUsername: sampleCust?.pppoeUsername || sampleCust?.custId || 'rahim15000@sp',
      ponPort: 'PON-1',
      tjLabel: formatTjLabel(sampleCust?.tjNumber) || 'TJ-01',
    };

    const offline = formatNetworkNotificationEvent(
      {
        id: 'preview-discord-offline',
        type: 'connection_down',
        severity: 'critical',
        title: '',
        body: '',
        ...base,
        outageStartedAt: nowIso,
        downTime: '0s',
        statusLabel: 'PPPoE Offline',
        timestamp: nowIso,
      },
      autoPushConfig?.messageTemplates,
      nowMs,
      autoPushConfig?.timePeriods
    );

    const stillOffline = formatNetworkNotificationEvent(
      {
        id: 'preview-discord-still-offline',
        type: 'connection_down',
        messageTemplate: 'connection_still_offline',
        severity: 'warning',
        title: '',
        body: '',
        ...base,
        outageStartedAt: startedIso,
        downTime: followupLabel,
        statusLabel: `Still Offline (${followupLabel})`,
        timestamp: nowIso,
      },
      autoPushConfig?.messageTemplates,
      nowMs,
      autoPushConfig?.timePeriods
    );

    const online = formatNetworkNotificationEvent(
      {
        id: 'preview-discord-online',
        type: 'connection_online',
        severity: 'success',
        title: '',
        body: '',
        ...base,
        outageStartedAt: startedIso,
        downTime: followupLabel,
        statusLabel: 'PPPoE Online',
        timestamp: nowIso,
      },
      autoPushConfig?.messageTemplates,
      nowMs,
      autoPushConfig?.timePeriods
    );

    return {
      offline,
      stillOffline,
      online,
      followupSec: autoPushConfig?.stillOfflineFollowupDelaySec || 0,
      followupLabel,
      location: [base.ponPort, base.tjLabel, base.area].filter(Boolean).join(' · '),
    };
  }, [
    autoPushConfig?.messageTemplates,
    autoPushConfig?.stillOfflineFollowupDelaySec,
    autoPushConfig?.timePeriods,
    customers,
  ]);

  // Channel 1 Handlers
  async function handleSaveUpcoming(e: React.FormEvent) {
    e.preventDefault();
    const cleanedUrl = webhookInput.trim();
    if (!configured && !cleanedUrl) {
      setFeedback({
        type: 'error',
        text: 'অনুগ্রহ করে আপনার Discord Webhook URL পেস্ট করুন (https://discord.com/api/webhooks/...)।',
      });
      return;
    }

    const [hourStr, minuteStr] = sendTime.split(':');
    const sendHour = Number(hourStr);
    const sendMinute = Number(minuteStr);

    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.saveDiscordConfig({
        webhookUrl: cleanedUrl || undefined,
        enabled,
        sendHour: Number.isFinite(sendHour) ? sendHour : 10,
        sendMinute: Number.isFinite(sendMinute) ? sendMinute : 0,
      });
      setConfigured(res.configured);
      setMaskedUrl(res.maskedUrl);
      setSource(res.source);
      setEnabled(res.enabled);
      setSendTime(res.sendTime);
      setLastError(null);
      setWebhookInput('');
      setFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Discord Webhook সেভ করা যায়নি।',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSendUpcoming(isTest: boolean) {
    setSendingMode(isTest ? 'test' : 'live');
    setFeedback(null);
    try {
      const res = await api.sendDiscordReminderNow(isTest);
      if (res.sentMessages > 0) setLastSentAt(res.sentAt);
      setLastError(null);
      if (!isTest) {
        await applyStatusFromServer().catch(() => {});
      }
      setFeedback({
        type: 'success',
        text: isTest
          ? `টেস্ট মেসেজ (১ দিন আগে চ্যানেল) Discord-এ সফলভাবে পাঠানো হয়েছে! (${res.sentMessages}টি মেসেজ)`
          : res.message,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Discord-এ মেসেজ পাঠানো যায়নি।';
      setLastError(msg);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSendingMode(null);
    }
  }

  async function handleDisconnectUpcoming() {
    setDisconnecting(true);
    setFeedback(null);
    try {
      const res = await api.clearDiscordConfig();
      setConfigured(res.configured);
      setMaskedUrl(res.maskedUrl);
      setSource(res.source);
      setWebhookInput('');
      setLastError(null);
      setFeedback({
        type: 'success',
        text: '১ দিন আগে রিমাইন্ডার Webhook সংযোগ বিচ্ছিন্ন করা হয়েছে।',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Webhook ডিসকানেক্ট করা যায়নি।',
      });
    } finally {
      setDisconnecting(false);
    }
  }

  // Channel 2 (Expired List — Every 3 Days) Handlers
  async function handleSaveExpired(e: React.FormEvent) {
    e.preventDefault();
    const cleanedUrl = expWebhookInput.trim();
    if (!expConfigured && !cleanedUrl) {
      setExpFeedback({
        type: 'error',
        text: 'অনুগ্রহ করে Expired List চ্যানেলের Discord Webhook URL পেস্ট করুন।',
      });
      return;
    }

    const [hourStr, minuteStr] = expSendTime.split(':');
    const sendHour = Number(hourStr);
    const sendMinute = Number(minuteStr);
    const safeInterval = Math.max(1, Math.min(30, Math.round(expIntervalDays || 3)));

    setExpSaving(true);
    setExpFeedback(null);
    try {
      const res = await api.saveDiscordExpiredConfig({
        webhookUrl: cleanedUrl || undefined,
        enabled: expEnabled,
        sendHour: Number.isFinite(sendHour) ? sendHour : 10,
        sendMinute: Number.isFinite(sendMinute) ? sendMinute : 0,
        intervalDays: safeInterval,
      });
      setExpConfigured(res.configured);
      setExpMaskedUrl(res.maskedUrl);
      setExpSource(res.source);
      setExpEnabled(res.enabled);
      setExpSendTime(res.sendTime);
      setExpIntervalDays(res.intervalDays);
      setExpNextSendDate(res.nextSendDate);
      setExpLastError(null);
      setExpWebhookInput('');
      setExpFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setExpFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Expired List Webhook সেভ করা যায়নি।',
      });
    } finally {
      setExpSaving(false);
    }
  }

  async function handleSendExpired(isTest: boolean) {
    setExpSendingMode(isTest ? 'test' : 'live');
    setExpFeedback(null);
    try {
      const res = await api.sendDiscordExpiredNow(isTest);
      if (res.sentMessages > 0) setExpLastSentAt(res.sentAt);
      if (res.lastSentDate) setExpLastSentDate(res.lastSentDate);
      if (res.nextSendDate) setExpNextSendDate(res.nextSendDate);
      setExpLastError(null);
      if (!isTest) {
        await applyStatusFromServer().catch(() => {});
      }
      setExpFeedback({
        type: 'success',
        text: isTest
          ? `টেস্ট মেসেজ (Expired List চ্যানেল) Discord-এ সফলভাবে পাঠানো হয়েছে! (${res.sentMessages}টি মেসেজ)`
          : res.message,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Expired List Discord-এ পাঠানো যায়নি।';
      setExpLastError(msg);
      setExpFeedback({ type: 'error', text: msg });
    } finally {
      setExpSendingMode(null);
    }
  }

  async function handleDisconnectExpired() {
    setExpDisconnecting(true);
    setExpFeedback(null);
    try {
      const res = await api.clearDiscordExpiredConfig();
      setExpConfigured(res.configured);
      setExpMaskedUrl(res.maskedUrl);
      setExpSource(res.source);
      setExpWebhookInput('');
      setExpLastError(null);
      setExpFeedback({
        type: 'success',
        text: 'Expired List Webhook সংযোগ বিচ্ছিন্ন করা হয়েছে।',
      });
    } catch (err) {
      setExpFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Expired List Webhook ডিসকানেক্ট করা যায়নি।',
      });
    } finally {
      setExpDisconnecting(false);
    }
  }

  async function handleSaveNetworkChannel(e: React.FormEvent) {
    e.preventDefault();
    setNetSaving(true);
    setNetFeedback(null);
    try {
      const res = await api.saveDiscordNetworkConfig({
        webhookUrl: netWebhookInput.trim() || undefined,
        enabled: netEnabled,
        notifyOffline: netNotifyOffline,
        notifyStillOffline: netNotifyStillOffline,
        notifyOnline: netNotifyOnline,
      });
      setNetStatus(res.networkChannel);
      setNetWebhookInput('');
      setNetFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setNetFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Live Network Webhook সেভ করা যায়নি।',
      });
    } finally {
      setNetSaving(false);
    }
  }

  async function handleDisconnectNetworkChannel() {
    setNetSaving(true);
    setNetFeedback(null);
    try {
      const res = await api.clearDiscordNetworkConfig();
      setNetStatus(res.networkChannel);
      setNetWebhookInput('');
      setNetFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setNetFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'ডিসকানেক্ট করা যায়নি।',
      });
    } finally {
      setNetSaving(false);
    }
  }

  async function handleTestNetworkChannel(kind: 'offline' | 'still_offline' | 'online') {
    setNetTesting(kind);
    setNetFeedback(null);
    try {
      const res = await api.testDiscordNetworkWebhook(kind);
      setNetFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setNetFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'টেস্ট মেসেজ পাঠানো যায়নি।',
      });
    } finally {
      setNetTesting(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* CHANNEL 3: Live User Offline / Still-Offline (2nd Reminder) / Back-Online Alerts */}
      <section className="glass-panel rounded-3xl p-5 sm:p-7 space-y-4 border-emerald-500/25">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-lg shadow-emerald-500/25">
              <WifiOff className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  Live Network Channel · Offline / 2nd Still-Offline / Online
                </p>
                {neonStatus?.configured && (
                  <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-extrabold text-indigo-700 dark:text-indigo-300">
                    Neon PostgreSQL Synced
                  </span>
                )}
              </div>
              <h2 className="text-base sm:text-xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-0.5">
                ইউজার Offline, Still Offline (২য় রিমাইন্ডার) এবং Online এলার্ট
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1 max-w-2xl leading-relaxed">
                গ্রাহক অফলাইন হলে, নির্ধারিত সময়েও ব্যাক না করলে ২য় বার (কতক্ষণ ধরে অফ আছে তা সহ) এবং পুনরায় অনলাইন হলে সরাসরি এই Discord চ্যানেলে অটো মেসেজ যাবে। এনভায়রনমেন্ট ভ্যারিয়েবল: <code className="font-mono text-xs">DISCORD_NETWORK_WEBHOOK_URL</code>
              </p>
              <p className="text-xs font-semibold mt-2 text-slate-600 dark:text-slate-400">
                Status:{' '}
                <span
                  className={
                    netStatus?.configured && netEnabled
                      ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                      : 'text-slate-600 dark:text-slate-400 font-bold'
                  }
                >
                  {netStatus?.configured
                    ? `${netEnabled ? 'Connected & Active' : 'Paused'} (${netStatus.source}) · ${netStatus.maskedUrl}`
                    : 'Not Connected — Paste Live Network Discord Webhook URL below'}
                </span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!netStatus?.configured || netTesting !== null}
              onClick={() => void handleTestNetworkChannel('offline')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-50 px-3 py-2 text-xs font-extrabold text-rose-700 dark:text-rose-300"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              {netTesting === 'offline' ? 'Sending...' : 'Test Offline'}
            </button>
            <button
              type="button"
              disabled={!netStatus?.configured || netTesting !== null}
              onClick={() => void handleTestNetworkChannel('still_offline')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-50 px-3 py-2 text-xs font-extrabold text-amber-800 dark:text-amber-300"
            >
              <Clock className="h-3.5 w-3.5" />
              {netTesting === 'still_offline' ? 'Sending...' : 'Test 2nd Alert'}
            </button>
            <button
              type="button"
              disabled={!netStatus?.configured || netTesting !== null}
              onClick={() => void handleTestNetworkChannel('online')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-50 px-3 py-2 text-xs font-extrabold text-emerald-700 dark:text-emerald-300"
            >
              <Send className="h-3.5 w-3.5" />
              {netTesting === 'online' ? 'Sending...' : 'Test Online'}
            </button>
          </div>
        </div>

        <form onSubmit={(e) => void handleSaveNetworkChannel(e)} className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="url"
              value={netWebhookInput}
              onChange={(e) => setNetWebhookInput(e.target.value)}
              placeholder={
                netStatus?.configured
                  ? 'নতুন Webhook URL দিলে রিপ্লেস হবে (খালি রাখলে আগেরটি থাকবে)'
                  : 'https://discord.com/api/webhooks/...'
              }
              className="flex-1 glass-input rounded-xl px-3.5 py-2.5 text-xs sm:text-sm font-mono outline-none"
            />
            <button
              type="submit"
              disabled={netSaving}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:brightness-105 disabled:opacity-60 px-4 py-2.5 text-xs sm:text-sm font-extrabold text-white shadow-sm whitespace-nowrap"
            >
              <Link2 className="h-4 w-4" />
              {netSaving ? 'Saving...' : 'Save Live Webhook'}
            </button>
            {netStatus?.configured && netStatus.source === 'portal' && (
              <button
                type="button"
                disabled={netSaving}
                onClick={() => void handleDisconnectNetworkChannel()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs font-bold text-rose-700 dark:text-rose-300"
              >
                <Unlink className="h-4 w-4" />
                Disconnect
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-slate-700 dark:text-slate-200">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={netEnabled}
                onChange={(e) => setNetEnabled(e.target.checked)}
                className="h-4 w-4 accent-emerald-600 rounded"
              />
              Enable Channel
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={netNotifyOffline}
                onChange={(e) => setNetNotifyOffline(e.target.checked)}
                className="h-4 w-4 accent-rose-600 rounded"
              />
              🔴 User Offline
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={netNotifyStillOffline}
                onChange={(e) => setNetNotifyStillOffline(e.target.checked)}
                className="h-4 w-4 accent-amber-600 rounded"
              />
              🟠 Still Offline (2nd Reminder)
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={netNotifyOnline}
                onChange={(e) => setNetNotifyOnline(e.target.checked)}
                className="h-4 w-4 accent-emerald-600 rounded"
              />
              🟢 User Back Online
            </label>
          </div>

          <p className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>
              <strong>অটো ক্যানসেল গ্যারান্টি:</strong> ২য় রিমাইন্ডার (
              {networkDiscordPreviews.followupSec > 0
                ? formatOfflineDelayLabel(networkDiscordPreviews.followupSec)
                : 'Notifications → Auto-Push & Rules থেকে সেট করুন'}
              ) পাঠানোর আগে ইউজার পুনরায় অনলাইন হয়ে গেলে ২য় নোটিফিকেশন স্বয়ংক্রিয়ভাবে বাতিল হয়ে যাবে।
            </span>
          </p>

          {netFeedback && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                netFeedback.type === 'success'
                  ? 'border-emerald-300 bg-emerald-50/90 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : 'border-rose-300 bg-rose-50/90 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
              }`}
            >
              {netFeedback.text}
            </div>
          )}
        </form>

        {/* Instant Inline Discord Preview for Offline / Still Offline (2nd Reminder) / Online */}
        {(() => {
          const activeEvent =
            netPreviewTab === 'offline'
              ? networkDiscordPreviews.offline
              : netPreviewTab === 'still_offline'
                ? networkDiscordPreviews.stillOffline
                : networkDiscordPreviews.online;
          const accentBorder =
            netPreviewTab === 'offline'
              ? 'border-rose-500'
              : netPreviewTab === 'still_offline'
                ? 'border-amber-500'
                : 'border-emerald-500';
          const headerLine =
            netPreviewTab === 'offline'
              ? '🔴 User Offline Alert (1)'
              : netPreviewTab === 'still_offline'
                ? '🟠 Still Offline — 2nd Reminder (1)'
                : '🟢 User Back Online (1)';
          return (
            <div className="rounded-2xl bg-[#2b2d31] text-[#dbdee1] p-4 space-y-3 border border-slate-700/80 shadow-inner">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-600 text-[10px] font-extrabold text-white">
                    SN
                  </span>
                  <span className="text-xs font-bold text-white">SpeedNet Rupsha Live Alerts</span>
                  <span className="rounded bg-[#5865f2] px-1.5 py-0.5 text-[9.5px] font-extrabold text-white">
                    APP
                  </span>
                  <span className="text-[10.5px] text-[#949ba4]">Live Discord Preview</span>
                </div>
                <div className="inline-flex rounded-lg bg-[#1e1f22] p-1 gap-1">
                  {(
                    [
                      { id: 'offline', label: '🔴 Offline', activeCls: 'bg-rose-600 text-white' },
                      {
                        id: 'still_offline',
                        label: '🟠 Still Offline (২য়)',
                        activeCls: 'bg-amber-600 text-white',
                      },
                      { id: 'online', label: '🟢 Online', activeCls: 'bg-emerald-600 text-white' },
                    ] as const
                  ).map((sub) => (
                    <button
                      key={`inline-${sub.id}`}
                      type="button"
                      onClick={() => setNetPreviewTab(sub.id)}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                        netPreviewTab === sub.id
                          ? sub.activeCls
                          : 'text-[#b5bac1] hover:text-white hover:bg-[#313338]'
                      }`}
                    >
                      {sub.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pl-0 sm:pl-9 space-y-2 max-w-2xl">
                <p className="text-xs font-bold text-white">{headerLine}</p>
                <div className={`rounded-lg bg-[#313338] border-l-4 ${accentBorder} p-3.5 space-y-2.5`}>
                  <p className="text-xs sm:text-sm font-extrabold text-white">{activeEvent.title}</p>
                  <p className="text-xs text-[#dbdee1] whitespace-pre-line leading-relaxed">
                    {activeEvent.body}
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-[#4e5058] text-xs">
                    <div>
                      <p className="text-[10px] font-bold text-[#949ba4]">Customer</p>
                      <p className="font-semibold text-white truncate">{activeEvent.customerName}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold text-[#949ba4]">PPPoE ID</p>
                      <p className="font-mono-num text-[#dbdee1] bg-[#1e1f22] inline-block px-1.5 py-0.5 rounded text-[11px]">
                        {activeEvent.pppoeUsername}
                      </p>
                    </div>
                    {activeEvent.downTime && (
                      <div>
                        <p className="text-[10px] font-bold text-[#949ba4]">Offline Duration</p>
                        <p className="font-mono-num font-semibold text-white">
                          {activeEvent.downTime}
                        </p>
                      </div>
                    )}
                  </div>
                  <p className="text-[10px] text-[#949ba4]">
                    SpeedNet Rupsha · Live Network Monitor · {networkDiscordPreviews.location}
                  </p>
                </div>
              </div>
            </div>
          );
        })()}
      </section>

      {/* CHANNEL 1: 1-Day-Before Expiring Reminder (Daily 10:00 AM BD Time) */}
      <section className="glass-panel rounded-3xl p-5 sm:p-7 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500 to-indigo-600 text-white shadow-lg shadow-sky-500/25">
              <BellRing className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-sky-700 dark:text-sky-400 truncate">
                <span className="sm:hidden">Channel 01 · Daily Reminder</span>
                <span className="hidden sm:inline">Channel 01 · Daily 1-Day-Before Reminder</span>
              </p>
              <h2 className="text-base sm:text-xl font-extrabold text-slate-900 dark:text-white tracking-tight truncate">
                <span className="sm:hidden">১ দিন আগে রিমাইন্ডার ({sendTime})</span>
                <span className="hidden sm:inline">আসন্ন মেয়াদ শেষ হবে ১ দিন পরে (প্রতিদিন সকাল {sendTime})</span>
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1 max-w-2xl leading-relaxed">
                প্রতিদিন সকাল <strong className="text-indigo-700 dark:text-indigo-300">{sendTime}</strong>{' '}
                (Bangladesh Time)-এ শুধুমাত্র{' '}
                <strong className="text-slate-900 dark:text-white">
                  আগামীকাল ({formatLongDate(summary.tomorrowDate)}) মেয়াদ শেষ হতে যাওয়া
                </strong>{' '}
                গ্রাহকদের ({toBengaliDigits(summary.tomorrowExpiring.length)} জন) তালিকা অটো এই চ্যানেলে যাবে।
              </p>
              <p className="text-xs font-semibold mt-2 text-slate-600 dark:text-slate-400">
                Status:{' '}
                <span
                  className={
                    configured && enabled
                      ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                      : configured
                        ? 'text-amber-700 dark:text-amber-400 font-bold'
                        : 'text-slate-600 dark:text-slate-400 font-bold'
                  }
                >
                  {loading
                    ? 'Checking connection...'
                    : configured && enabled
                      ? `Connected · Daily ${sendTime} (Asia/Dhaka)`
                      : configured
                        ? 'Connected (Auto-Send Paused)'
                        : 'Not Connected — Paste 1-Day Reminder Webhook URL below'}
                </span>
                {alreadySentCount > 0 && (
                  <span className="ml-2 text-emerald-700 dark:text-emerald-400 font-bold">
                    · ইতিমধ্যে পাঠানো হয়েছে ({toBengaliDigits(alreadySentCount)} জন — ২য় বার যাবে না)
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!configured || sendingMode !== null}
              onClick={() => void handleSendUpcoming(true)}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/12 hover:bg-indigo-500/20 disabled:opacity-50 px-4 py-2.5 text-xs sm:text-sm font-bold text-indigo-800 dark:text-indigo-200 transition-all active:scale-95 whitespace-nowrap"
            >
              {sendingMode === 'test' ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <FlaskConical className="h-4 w-4" />
              )}
              {sendingMode === 'test' ? 'Sending Test...' : 'Send Test Message'}
            </button>
            <button
              type="button"
              disabled={!configured || sendingMode !== null}
              onClick={() => void handleSendUpcoming(false)}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-700 hover:to-indigo-700 disabled:opacity-50 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-md shadow-sky-600/25 transition-all active:scale-95 whitespace-nowrap"
            >
              {sendingMode === 'live' ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              {sendingMode === 'live'
                ? 'Sending...'
                : `Send 1-Day List (${summary.tomorrowExpiring.length})`}
            </button>
          </div>
        </div>

        {/* Saved Masked URL Indicator — Channel 1 */}
        {configured && maskedUrl && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl bg-emerald-500/[0.08] dark:bg-emerald-500/[0.12] border border-emerald-500/30 px-4 py-3 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Link2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="font-bold text-slate-700 dark:text-slate-200 shrink-0">
                Connected Webhook:
              </span>
              <code className="font-mono-num text-[11px] font-bold text-slate-900 dark:text-white truncate">
                {maskedUrl}
              </code>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {lastSentAt && (
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Last sent: {new Date(lastSentAt).toLocaleString()}
                  {lastSentDate ? ` (${lastSentDate})` : ''}
                </span>
              )}
              {source === 'portal' && (
                <button
                  type="button"
                  onClick={() => void handleDisconnectUpcoming()}
                  disabled={disconnecting}
                  aria-label="Disconnect 1-Day Discord Webhook"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 dark:border-rose-800/70 bg-rose-50/90 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 px-3 py-1.5 text-xs font-bold text-rose-700 dark:text-rose-300 transition-colors whitespace-nowrap"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  {disconnecting ? 'Removing...' : 'Disconnect'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Form — Channel 1 */}
        <form
          onSubmit={handleSaveUpcoming}
          className="rounded-2xl border border-sky-500/30 bg-white/60 dark:bg-slate-900/55 p-4 sm:p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="discord-webhook-url-input"
              className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5 sm:gap-2 min-w-0 truncate"
            >
              <Link2 className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span className="sm:hidden truncate">1-Day Webhook URL</span>
              <span className="hidden sm:inline">
                1-Day Before Webhook URL{' '}
                <span className="font-semibold text-slate-500 dark:text-slate-400">
                  {configured ? '(বদলাতে চাইলে নতুন URL দিন)' : '(এখানে পেস্ট করুন)'}
                </span>
              </span>
            </label>
            <span className="hidden sm:inline font-mono-num text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              Daily · Only Tomorrow Expiring
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-6">
              <input
                id="discord-webhook-url-input"
                type="url"
                value={webhookInput}
                onChange={(e) => setWebhookInput(e.target.value)}
                placeholder={
                  configured
                    ? 'Saved securely — paste new URL only if replacing'
                    : 'https://discord.com/api/webhooks/1234567890/...'
                }
                className="glass-input w-full rounded-xl px-4 py-2.5 text-xs sm:text-sm font-mono-num text-slate-900 dark:text-white"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="discord-send-time"
                className="flex items-center gap-1 text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1"
              >
                <Clock className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                Time (BD)
              </label>
              <input
                id="discord-send-time"
                type="time"
                value={sendTime}
                onChange={(e) => setSendTime(e.target.value || '10:00')}
                className="glass-input w-full rounded-xl px-3 py-2.5 text-xs sm:text-sm font-mono-num text-slate-900 dark:text-white"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="discord-auto-send"
                className="flex items-center gap-2 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-white/75 dark:bg-slate-800/75 px-3 py-2.5 cursor-pointer select-none"
              >
                <input
                  id="discord-auto-send"
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="h-4 w-4 rounded accent-sky-600"
                />
                <span className="text-xs font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                  Auto-Send
                </span>
              </label>
            </div>

            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={saving}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-60 px-4 py-2.5 text-xs sm:text-sm font-extrabold text-white shadow-md shadow-emerald-600/20 transition-all active:scale-95 whitespace-nowrap"
              >
                {saving ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                {saving ? 'Saving...' : 'Save & Connect'}
              </button>
            </div>
          </div>
        </form>

        {(feedback || lastError) && (
          <div
            role={feedback?.type === 'error' || (!feedback && lastError) ? 'alert' : 'status'}
            className={`rounded-2xl px-4 py-3 flex items-center gap-2.5 text-xs sm:text-sm font-semibold border ${
              feedback?.type === 'success'
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-800 dark:text-emerald-300'
                : 'bg-rose-500/12 border-rose-500/35 text-rose-700 dark:text-rose-300'
            }`}
          >
            {feedback?.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback?.text || lastError}</span>
          </div>
        )}
      </section>

      {/* CHANNEL 2: Dedicated Expired / Off-Line Users List (Every 3 Days, 10:00 AM BD Time) */}
      <section className="glass-panel rounded-3xl p-5 sm:p-7 space-y-5 border-rose-500/25">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-rose-500 to-orange-600 text-white shadow-lg shadow-rose-500/25">
              <WifiOff className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-rose-600 dark:text-rose-400 truncate">
                <span className="sm:hidden">Channel 02 · Expired List ({expIntervalDays}d)</span>
                <span className="hidden sm:inline">
                  Channel 02 · All Expired / Off-Line List (Every {expIntervalDays} Days)
                </span>
              </p>
              <h2 className="text-base sm:text-xl font-extrabold text-slate-900 dark:text-white tracking-tight truncate">
                <span className="sm:hidden">মেয়াদোত্তীর্ণ তালিকা ({toBengaliDigits(expIntervalDays)} দিন পর)</span>
                <span className="hidden sm:inline">
                  সকল মেয়াদোত্তীর্ণ / অফ লাইন তালিকা (প্রতি {toBengaliDigits(expIntervalDays)} দিন পর পর)
                </span>
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1 max-w-2xl leading-relaxed">
                যাদের লাইন ইতিমধ্যে অফ হয়ে গেছে (মোট{' '}
                <strong className="text-rose-700 dark:text-rose-300">
                  {toBengaliDigits(summary.expiredUsers.length)} জন
                </strong>
                ), তাদের সম্পূর্ণ লিস্ট আলাদা এই Webhook চ্যানেলে আজ এবং এরপর থেকে প্রতি{' '}
                <strong className="text-slate-900 dark:text-white">
                  {toBengaliDigits(expIntervalDays)} দিন পর পর
                </strong>{' '}
                সকাল {expSendTime} (Bangladesh Time)-এ অটো যাবে।
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold mt-2 text-slate-600 dark:text-slate-400">
                <span>
                  Status:{' '}
                  <span
                    className={
                      expConfigured && expEnabled
                        ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                        : expConfigured
                          ? 'text-amber-700 dark:text-amber-400 font-bold'
                          : 'text-slate-600 dark:text-slate-400 font-bold'
                    }
                  >
                    {loading
                      ? 'Checking...'
                      : expConfigured && expEnabled
                        ? `Connected · Every ${expIntervalDays} Days at ${expSendTime} (BD Time)`
                        : expConfigured
                          ? 'Connected (Auto-Send Paused)'
                          : 'Not Connected — Paste Expired List Webhook URL below'}
                  </span>
                </span>
                {expConfigured && expEnabled && (
                  <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-300 font-bold">
                    <CalendarClock className="h-3.5 w-3.5" />
                    Next Auto-Send: {formatLongDate(expNextSendDate)}
                  </span>
                )}
                {expAlreadySentCount > 0 && (
                  <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                    · ইতিমধ্যে পাঠানো হয়েছে ({toBengaliDigits(expAlreadySentCount)} জন — ২য় বার যাবে না)
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!expConfigured || expSendingMode !== null}
              onClick={() => void handleSendExpired(true)}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-50 px-4 py-2.5 text-xs sm:text-sm font-bold text-rose-800 dark:text-rose-200 transition-all active:scale-95 whitespace-nowrap"
            >
              {expSendingMode === 'test' ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <FlaskConical className="h-4 w-4" />
              )}
              {expSendingMode === 'test' ? 'Sending Test...' : 'Send Expired Test'}
            </button>
            <button
              type="button"
              disabled={!expConfigured || expSendingMode !== null}
              onClick={() => void handleSendExpired(false)}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 to-orange-600 hover:from-rose-700 hover:to-orange-700 disabled:opacity-50 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-md shadow-rose-600/25 transition-all active:scale-95 whitespace-nowrap"
            >
              {expSendingMode === 'live' ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              {expSendingMode === 'live'
                ? 'Sending...'
                : `Send Expired List (${summary.expiredUsers.length})`}
            </button>
          </div>
        </div>

        {/* Saved Masked URL Indicator — Channel 2 */}
        {expConfigured && expMaskedUrl && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl bg-rose-500/[0.08] dark:bg-rose-500/[0.12] border border-rose-500/30 px-4 py-3 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Link2 className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span className="font-bold text-slate-700 dark:text-slate-200 shrink-0">
                Expired Webhook:
              </span>
              <code className="font-mono-num text-[11px] font-bold text-slate-900 dark:text-white truncate">
                {expMaskedUrl}
              </code>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {expLastSentAt && (
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Last sent: {new Date(expLastSentAt).toLocaleString()}
                  {expLastSentDate ? ` (${expLastSentDate})` : ''}
                </span>
              )}
              {expSource === 'portal' && (
                <button
                  type="button"
                  onClick={() => void handleDisconnectExpired()}
                  disabled={expDisconnecting}
                  aria-label="Disconnect Expired List Discord Webhook"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 dark:border-rose-800/70 bg-rose-50/90 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 px-3 py-1.5 text-xs font-bold text-rose-700 dark:text-rose-300 transition-colors whitespace-nowrap"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  {expDisconnecting ? 'Removing...' : 'Disconnect'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Form — Channel 2 */}
        <form
          onSubmit={handleSaveExpired}
          className="rounded-2xl border border-rose-500/30 bg-white/60 dark:bg-slate-900/55 p-4 sm:p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="discord-expired-webhook-url-input"
              className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5 sm:gap-2 min-w-0 truncate"
            >
              <Link2 className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span className="sm:hidden truncate">Expired Webhook URL</span>
              <span className="hidden sm:inline">
                Expired List Webhook URL{' '}
                <span className="font-semibold text-slate-500 dark:text-slate-400">
                  {expConfigured ? '(বদলাতে চাইলে নতুন URL দিন)' : '(আলাদা চ্যানেলের URL এখানে দিন)'}
                </span>
              </span>
            </label>
            <span className="hidden sm:inline font-mono-num text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              All Off-Line Users · Every {expIntervalDays} Days
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-2 lg:col-span-4">
              <input
                id="discord-expired-webhook-url-input"
                type="url"
                value={expWebhookInput}
                onChange={(e) => setExpWebhookInput(e.target.value)}
                placeholder={
                  expConfigured
                    ? 'Saved securely — paste new URL only if replacing'
                    : 'https://discord.com/api/webhooks/1234567890/...'
                }
                className="glass-input w-full rounded-xl px-4 py-2.5 text-xs sm:text-sm font-mono-num text-slate-900 dark:text-white"
              />
            </div>

            <div className="lg:col-span-2">
              <label
                htmlFor="discord-expired-interval"
                className="flex items-center gap-1 text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1"
              >
                <CalendarClock className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
                Every (Days)
              </label>
              <select
                id="discord-expired-interval"
                value={expIntervalDays}
                onChange={(e) => setExpIntervalDays(Number(e.target.value) || 3)}
                className="glass-input w-full rounded-xl px-3 py-2.5 text-xs sm:text-sm font-bold text-slate-900 dark:text-white"
              >
                <option value={1}>প্রতি ১ দিন পর</option>
                <option value={2}>প্রতি ২ দিন পর</option>
                <option value={3}>প্রতি ৩ দিন পর</option>
                <option value={5}>প্রতি ৫ দিন পর</option>
                <option value={7}>প্রতি ৭ দিন পর</option>
              </select>
            </div>

            <div className="lg:col-span-2">
              <label
                htmlFor="discord-expired-send-time"
                className="flex items-center gap-1 text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1"
              >
                <Clock className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
                Time (BD)
              </label>
              <input
                id="discord-expired-send-time"
                type="time"
                value={expSendTime}
                onChange={(e) => setExpSendTime(e.target.value || '10:00')}
                className="glass-input w-full rounded-xl px-3 py-2.5 text-xs sm:text-sm font-mono-num text-slate-900 dark:text-white"
              />
            </div>

            <div className="lg:col-span-2">
              <label
                htmlFor="discord-expired-auto-send"
                className="flex items-center gap-2 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-white/75 dark:bg-slate-800/75 px-3 py-2.5 cursor-pointer select-none"
              >
                <input
                  id="discord-expired-auto-send"
                  type="checkbox"
                  checked={expEnabled}
                  onChange={(e) => setExpEnabled(e.target.checked)}
                  className="h-4 w-4 rounded accent-rose-600"
                />
                <span className="text-xs font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                  Auto-Send
                </span>
              </label>
            </div>

            <div className="lg:col-span-2">
              <button
                type="submit"
                disabled={expSaving}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-rose-600 to-orange-600 hover:from-rose-700 hover:to-orange-700 disabled:opacity-60 px-4 py-2.5 text-xs sm:text-sm font-extrabold text-white shadow-md shadow-rose-600/20 transition-all active:scale-95 whitespace-nowrap"
              >
                {expSaving ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                {expSaving ? 'Saving...' : 'Save Expired URL'}
              </button>
            </div>
          </div>

          <p className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>
              ডুপ্লিকেট প্রোটেকশন চালু আছে — যে গ্রাহকের নাম একবার Discord-এ চলে গেছে (একই মেয়াদের জন্য), তার নাম ২য় বার আর পাঠানো হবে না।
            </span>
          </p>
        </form>

        {(expFeedback || expLastError) && (
          <div
            role={expFeedback?.type === 'error' || (!expFeedback && expLastError) ? 'alert' : 'status'}
            className={`rounded-2xl px-4 py-3 flex items-center gap-2.5 text-xs sm:text-sm font-semibold border ${
              expFeedback?.type === 'success'
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-800 dark:text-emerald-300'
                : 'bg-rose-500/12 border-rose-500/35 text-rose-700 dark:text-rose-300'
            }`}
          >
            {expFeedback?.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{expFeedback?.text || expLastError}</span>
          </div>
        )}
      </section>

      {/* Dual-Channel Summary KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="glass-panel rounded-2xl p-3.5 sm:p-5 flex flex-col justify-between min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap truncate">
            <span className="sm:hidden">Tomorrow (১ দিন আগে)</span>
            <span className="hidden sm:inline">Tomorrow Expiring (১ দিন আগে)</span>
          </p>
          <p className="font-mono-num text-xl sm:text-2xl lg:text-3xl font-extrabold tracking-tight whitespace-nowrap text-sky-600 dark:text-sky-400 mt-1">
            {summary.tomorrowExpiring.length}
          </p>
          <p className="text-[11px] text-sky-700/80 dark:text-sky-300/80 font-medium mt-0.5 whitespace-nowrap truncate">
            Channel 01 · Daily {sendTime}
          </p>
        </div>
        <div className="glass-panel rounded-2xl p-3.5 sm:p-5 flex flex-col justify-between min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap truncate">
            <span className="sm:hidden">Expired / Off</span>
            <span className="hidden sm:inline">All Expired / Off (মেয়াদোত্তীর্ণ)</span>
          </p>
          <p className="font-mono-num text-xl sm:text-2xl lg:text-3xl font-extrabold tracking-tight whitespace-nowrap text-rose-600 dark:text-rose-400 mt-1">
            {summary.expiredUsers.length}
          </p>
          <p className="text-[11px] text-rose-700/80 dark:text-rose-300/80 font-medium mt-0.5 whitespace-nowrap truncate">
            Channel 02 · Every {expIntervalDays} Days
          </p>
        </div>
        <div className="glass-panel rounded-2xl p-3.5 sm:p-5 flex flex-col justify-between min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap truncate">
            <span className="sm:hidden">Expired Due</span>
            <span className="hidden sm:inline">Expired Total Due (বকেয়া / বিল)</span>
          </p>
          <p className="font-mono-num text-xl sm:text-2xl lg:text-3xl font-extrabold tracking-tight whitespace-nowrap text-slate-900 dark:text-white mt-1">
            {formatTaka(summary.expiredTotalAmount)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium mt-0.5 whitespace-nowrap truncate">
            Across {summary.expiredUsers.length} off-line users
          </p>
        </div>
        <div className="glass-panel rounded-2xl p-3.5 sm:p-5 flex flex-col justify-between min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap truncate">
            <span className="sm:hidden">Next Auto-Send</span>
            <span className="hidden sm:inline">Next Expired Auto-Send</span>
          </p>
          <p className="text-base sm:text-xl font-extrabold tracking-tight whitespace-nowrap text-indigo-600 dark:text-indigo-400 mt-1.5">
            {formatLongDate(expNextSendDate)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium mt-0.5 whitespace-nowrap truncate">
            {expSendTime} BD Time · Every {expIntervalDays}d
          </p>
        </div>
      </section>

      {/* Live Discord Message Preview (Switchable between Channel 1 & Channel 2) */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <MessageSquareText className="h-5 w-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
                <span className="sm:hidden">Live Discord Preview</span>
                <span className="hidden sm:inline">Live Discord Message Preview (ডিসকর্ডে যেভাবে মেসেজ যাবে)</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                <span className="sm:hidden">Preview both 1-Day and Expired channels</span>
                <span className="hidden sm:inline">
                  Switch tabs to preview both your 1-Day-Before channel and your Every-{expIntervalDays}-Days Expired List channel.
                </span>
              </p>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Discord preview channel"
            className="inline-flex flex-wrap rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-white/70 dark:bg-slate-800/70 p-1 gap-1 shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={previewChannel === 'network'}
              onClick={() => setPreviewChannel('network')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all whitespace-nowrap ${
                previewChannel === 'network'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60'
              }`}
            >
              Live Offline / 2nd / Online
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={previewChannel === 'upcoming'}
              onClick={() => setPreviewChannel('upcoming')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all whitespace-nowrap ${
                previewChannel === 'upcoming'
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60'
              }`}
            >
              1-Day Before ({summary.tomorrowExpiring.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={previewChannel === 'expired'}
              onClick={() => setPreviewChannel('expired')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all whitespace-nowrap ${
                previewChannel === 'expired'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60'
              }`}
            >
              Expired List ({summary.expiredUsers.length})
            </button>
          </div>
        </div>

        {/* Discord Channel Simulation Container */}
        <div className="rounded-2xl bg-[#2b2d31] text-[#dbdee1] p-4 sm:p-5 space-y-3 border border-slate-700/80 shadow-inner">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white font-extrabold text-xs ${
                  previewChannel === 'network'
                    ? 'bg-emerald-600'
                    : previewChannel === 'expired'
                      ? 'bg-rose-600'
                      : 'bg-indigo-500'
                }`}
              >
                SN
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-sm font-bold text-white">
                  {previewChannel === 'network'
                    ? 'SpeedNet Rupsha Live Alerts'
                    : previewChannel === 'expired'
                      ? 'SpeedNet Rupsha Expired Alert'
                      : 'SpeedNet Rupsha Reminder'}
                </span>
                <span className="rounded bg-[#5865f2] px-1.5 py-0.5 text-[10px] font-extrabold text-white tracking-wide">
                  APP
                </span>
                <span className="text-[11px] text-[#949ba4] ml-1">
                  {previewChannel === 'network'
                    ? 'Real-Time Webhook'
                    : `Today at ${previewChannel === 'expired' ? expSendTime : sendTime}`}
                </span>
              </div>
            </div>

            {previewChannel === 'network' && (
              <div className="inline-flex rounded-lg bg-[#1e1f22] p-1 gap-1">
                {(
                  [
                    { id: 'offline', label: '🔴 Offline', activeCls: 'bg-rose-600 text-white' },
                    {
                      id: 'still_offline',
                      label: '🟠 Still Offline (২য়)',
                      activeCls: 'bg-amber-600 text-white',
                    },
                    { id: 'online', label: '🟢 Online', activeCls: 'bg-emerald-600 text-white' },
                  ] as const
                ).map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => setNetPreviewTab(sub.id)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      netPreviewTab === sub.id
                        ? sub.activeCls
                        : 'text-[#b5bac1] hover:text-white hover:bg-[#313338]'
                    }`}
                  >
                    {sub.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="pl-0 sm:pl-11">
            {previewChannel === 'network' ? (
              (() => {
                const activeEvent =
                  netPreviewTab === 'offline'
                    ? networkDiscordPreviews.offline
                    : netPreviewTab === 'still_offline'
                      ? networkDiscordPreviews.stillOffline
                      : networkDiscordPreviews.online;
                const accentBorder =
                  netPreviewTab === 'offline'
                    ? 'border-rose-500'
                    : netPreviewTab === 'still_offline'
                      ? 'border-amber-500'
                      : 'border-emerald-500';
                const headerLine =
                  netPreviewTab === 'offline'
                    ? '🔴 User Offline Alert (1)'
                    : netPreviewTab === 'still_offline'
                      ? '🟠 Still Offline — 2nd Reminder (1)'
                      : '🟢 User Back Online (1)';

                return (
                  <div className="space-y-2.5 max-w-xl">
                    <p className="text-xs sm:text-sm font-bold text-white">{headerLine}</p>
                    <div
                      className={`rounded-lg bg-[#313338] border-l-4 ${accentBorder} p-4 space-y-3`}
                    >
                      <p className="text-xs sm:text-sm font-extrabold text-white">
                        {activeEvent.title}
                      </p>
                      <p className="text-xs text-[#dbdee1] whitespace-pre-line leading-relaxed">
                        {activeEvent.body}
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-2 border-t border-[#4e5058] text-xs">
                        <div>
                          <p className="text-[10.5px] font-bold text-[#949ba4]">Customer</p>
                          <p className="font-semibold text-white truncate">
                            {activeEvent.customerName}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10.5px] font-bold text-[#949ba4]">PPPoE ID</p>
                          <p className="font-mono-num text-[#dbdee1] bg-[#1e1f22] inline-block px-1.5 py-0.5 rounded text-[11px] mt-0.5">
                            {activeEvent.pppoeUsername}
                          </p>
                        </div>
                        {activeEvent.downTime && (
                          <div>
                            <p className="text-[10.5px] font-bold text-[#949ba4]">
                              Offline Duration
                            </p>
                            <p className="font-mono-num font-semibold text-white">
                              {activeEvent.downTime}
                            </p>
                          </div>
                        )}
                        <div className="col-span-2 sm:col-span-3">
                          <p className="text-[10.5px] font-bold text-[#949ba4]">Location</p>
                          <p className="text-[#dbdee1]">{networkDiscordPreviews.location}</p>
                        </div>
                      </div>
                      <p className="text-[10.5px] text-[#949ba4] pt-1">
                        SpeedNet Rupsha · Live Network Monitor ·{' '}
                        {netPreviewTab === 'still_offline'
                          ? 'ইউজার অনলাইন হয়ে গেলে এই ২য় রিমাইন্ডার অটো বাতিল হবে'
                          : 'Custom Bengali Time Period Active'}
                      </p>
                    </div>
                  </div>
                );
              })()
            ) : previewChannel === 'upcoming' ? (
              <div className="max-w-lg rounded-lg bg-[#313338] border-l-4 border-sky-500 p-4 space-y-3">
                <p className="text-xs sm:text-sm font-extrabold text-white">
                  ⏰ স্পিডনেট রূপসা — আসন্ন মেয়াদ শেষ হবে ১ দিন পরে
                </p>

                <div className="text-xs text-[#dbdee1] space-y-0.5 pb-2.5 border-b border-[#4e5058]">
                  <p>
                    📅 আজকের তারিখ: <strong className="text-white">{formatLongDate(referenceDate)}</strong>
                  </p>
                  <p>
                    📅 মেয়াদ শেষ হবে:{' '}
                    <strong className="text-white">{formatLongDate(summary.tomorrowDate)}</strong> (আগামীকাল)
                  </p>
                  <p>
                    👥 মোট গ্রাহক:{' '}
                    <strong className="text-white">
                      {toBengaliDigits(summary.tomorrowExpiring.length)} জন
                    </strong>
                  </p>
                </div>

                {summary.tomorrowExpiring.length === 0 ? (
                  <p className="text-xs text-emerald-300 font-medium">
                    🎉 আগামীকাল মেয়াদ শেষ হওয়ার মতো কোনো গ্রাহক নেই।
                  </p>
                ) : (
                  <div className="space-y-3 text-xs text-[#dbdee1]">
                    {summary.tomorrowExpiring.slice(0, 6).map((c, idx) => {
                      const due = getCustomerDueAmount(c);
                      return (
                        <div key={c.id} className="space-y-0.5">
                          <p className="font-bold text-white">
                            {toBengaliDigits(idx + 1)}. {c.name}{' '}
                            <span className="font-mono-num font-normal text-[#b5bac1]">
                              (ID: {c.custId})
                            </span>
                          </p>
                          <div className="border-l-2 border-[#4e5058] pl-3 space-y-0.5 leading-snug">
                            <p>
                              📱 মোবাইল: <span className="font-mono-num text-white">{c.mobile}</span>
                            </p>
                            <p>
                              📦 প্যাকেজ: <span className="text-white">{c.packageName || 'Internet'}</span>
                            </p>
                            <p>
                              💰 {due > 0 ? 'বকেয়া' : 'বিল'}:{' '}
                              <strong className="text-white">
                                {formatTaka(due > 0 ? due : c.netBill)}/-
                              </strong>
                            </p>
                            <p className="font-bold text-sky-300">
                              ⏰ আসন্ন মেয়াদ শেষ হবে ১ দিন পরে
                            </p>
                          </div>
                        </div>
                      );
                    })}
                    {summary.tomorrowExpiring.length > 6 && (
                      <p className="text-[#949ba4] italic">
                        + আরও {toBengaliDigits(summary.tomorrowExpiring.length - 6)} জন গ্রাহক...
                      </p>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="max-w-lg rounded-lg bg-[#313338] border-l-4 border-rose-500 p-4 space-y-3">
                <p className="text-xs sm:text-sm font-extrabold text-white">
                  🚫 স্পিডনেট রূপসা — সকল মেয়াদোত্তীর্ণ / অফ লাইন গ্রাহক তালিকা
                </p>

                <div className="text-xs text-[#dbdee1] space-y-0.5 pb-2.5 border-b border-[#4e5058]">
                  <p>
                    📅 আজকের তারিখ: <strong className="text-white">{formatLongDate(referenceDate)}</strong>
                  </p>
                  <p>
                    🔁 শিডিউল: প্রতি{' '}
                    <strong className="text-white">{toBengaliDigits(expIntervalDays)} দিন পর পর</strong> সকাল{' '}
                    <strong className="text-white">{expSendTime}</strong> (BD Time)
                  </p>
                  <p>
                    🚫 মোট অফ / মেয়াদোত্তীর্ণ গ্রাহক:{' '}
                    <strong className="text-white">
                      {toBengaliDigits(summary.expiredUsers.length)} জন
                    </strong>
                  </p>
                  <p>
                    💰 মোট বকেয়া / বিল:{' '}
                    <strong className="text-white">{formatTaka(summary.expiredTotalAmount)}/-</strong>
                  </p>
                </div>

                {summary.expiredUsers.length === 0 ? (
                  <p className="text-xs text-emerald-300 font-medium">
                    🎉 বর্তমানে কোনো মেয়াদোত্তীর্ণ বা অফ লাইন গ্রাহক নেই।
                  </p>
                ) : (
                  <div className="space-y-3 text-xs text-[#dbdee1]">
                    {summary.expiredUsers.slice(0, 6).map((c, idx) => {
                      const due = getCustomerDueAmount(c);
                      const overdueDays = Math.max(
                        1,
                        Math.abs(getDaysUntilExpiry(c.expDate, referenceDate))
                      );
                      return (
                        <div key={c.id} className="space-y-0.5">
                          <p className="font-bold text-white">
                            {toBengaliDigits(idx + 1)}. {c.name}{' '}
                            <span className="font-mono-num font-normal text-[#b5bac1]">
                              (ID: {c.custId})
                            </span>
                          </p>
                          <div className="border-l-2 border-[#4e5058] pl-3 space-y-0.5 leading-snug">
                            <p>
                              📱 মোবাইল: <span className="font-mono-num text-white">{c.mobile}</span>
                            </p>
                            <p>
                              📦 প্যাকেজ: <span className="text-white">{c.packageName || 'Internet'}</span>
                            </p>
                            <p>
                              💰 {due > 0 ? 'বকেয়া' : 'বিল'}:{' '}
                              <strong className="text-white">
                                {formatTaka(due > 0 ? due : c.netBill)}/-
                              </strong>
                            </p>
                            <p>
                              📅 মেয়াদ শেষ:{' '}
                              <span className="text-white">{formatLongDate(c.expDate)}</span>
                            </p>
                            <p className="font-bold text-rose-300">
                              🚫 মেয়াদ শেষ হয়েছে ({toBengaliDigits(overdueDays)} দিন আগে)
                            </p>
                          </div>
                        </div>
                      );
                    })}
                    {summary.expiredUsers.length > 6 && (
                      <p className="text-[#949ba4] italic">
                        + আরও {toBengaliDigits(summary.expiredUsers.length - 6)} জন গ্রাহক...
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 4-Step Setup Guide */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <AlertTriangle className="h-5 w-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
              <span className="sm:hidden">Discord Setup Guide</span>
              <span className="hidden sm:inline">Step-by-Step Setup Guide (কিভাবে দুটি আলাদা Discord Webhook যুক্ত করবেন)</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Create two Discord channel webhooks — one for 1-Day reminders and one for Expired List.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {SETUP_STEPS.map((item) => (
            <div
              key={item.step}
              className="rounded-2xl border border-slate-200/80 dark:border-slate-700/70 bg-white/60 dark:bg-slate-900/45 p-4 space-y-1.5"
            >
              <span className="font-mono-num text-xs font-extrabold text-indigo-700 dark:text-indigo-400">
                STEP {item.step}
              </span>
              <h4 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                {item.title}
              </h4>
              <p className="text-[11px] font-semibold text-indigo-700/90 dark:text-indigo-300/90">
                {item.bengali}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed pt-1">
                {item.desc}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
