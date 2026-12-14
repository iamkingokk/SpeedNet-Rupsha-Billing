import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FileCode2,
  Link2,
  RefreshCw,
  Table2,
  Unlink,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api/client';

interface AppsScriptViewProps {
  customerCount: number;
  receiptCount: number;
  employeeCount: number;
  onDataSynced: () => Promise<void>;
}

const SHEET_TABS = [
  {
    name: 'Customers',
    bengali: 'সকল গ্রাহক তালিকা (২৫ কলাম)',
    columns:
      'id, custId, name, mobile, packageName, netBill, balance, expDate, status, area, lastPaymentDate, lastInvoiceNo, updatedAt, newConnectionUntil, ponId, tjNumber, pppoeUsername, onuMac, tjDistanceMeters, lastLogout, manualPowerDbm, fiberCoreColor, splitterPort, linkDownSmsEnabled, linkDownMuted',
  },
  {
    name: 'Payments_Invoices',
    bengali: 'পেমেন্ট ও পিডিএফ ইনভয়েস লগ',
    columns:
      'id, invoiceNo, paymentDate, custId, customerName, mobile, packageName, amount, method, extendDays, previousExpDate, newExpDate, receivedBy, receivedById, createdAt',
  },
  {
    name: 'Employees',
    bengali: 'কর্মচারী ও পারমিশন',
    columns: 'id, name, mobile, role, active, permissionsJson, pinSalt, pinHash, createdAt',
  },
  {
    name: 'PON_Groups',
    bengali: 'PON ও স্প্লিটার গ্রুপ',
    columns: 'id, name, description, createdAt, splitterRatio, measuredPowerDbm, coreColor',
  },
  {
    name: 'PON_Areas',
    bengali: 'PON এরিয়া তালিকা',
    columns: 'id, ponId, name, createdAt',
  },
  {
    name: 'TJ_Splitters',
    bengali: 'TJ বক্স ও স্প্লিটার (1:4 / 1:8)',
    columns:
      'id, ponId, name, area, parentTjId, splitterRatio, measuredPowerDbm, coreColor, parentSplitterPort, createdAt',
  },
  {
    name: 'Portal_Meta',
    bengali: 'সিস্টেম কনফিগারেশন',
    columns:
      'schemaVersion (2.3), adminClaimed, lastSyncedAt, networkDiagramJson, mikrotikConfigJson, mikrotikSessionsJson, customerNetworkNotificationsJson',
  },
];

const SETUP_STEPS = [
  {
    step: '01',
    title: 'Create a Google Sheet',
    bengali: 'নতুন Google Sheet খুলুন',
    desc: 'Open Google Sheets and create a blank spreadsheet named "SpeedNet Rupsha Billing DB", then open Apps Script from that sheet.',
  },
  {
    step: '02',
    title: 'Paste Code.gs in Apps Script',
    bengali: 'Extensions -> Apps Script-এ কোড পেস্ট করুন',
    desc: 'Go to Extensions -> Apps Script, replace the starter code with the latest Code.gs, save, select setup() and click Run. Approve permissions; this creates/repairs all 7 tabs and headers and removes obsolete OLT sheet fields.',
  },
  {
    step: '03',
    title: 'Deploy as Web App',
    bengali: 'Deploy -> Web App (Access: Anyone)',
    desc: 'Click Deploy -> New deployment -> Web app. Choose Execute as: Me and Who has access: Anyone, then copy the /exec URL. For updates, use Deploy -> Manage deployments -> Edit -> New version.',
  },
  {
    step: '04',
    title: 'Submit URL Above & Connect',
    bengali: 'উপরের বক্সে URL সাবমিট করে কানেক্ট করুন',
    desc: 'Paste your https://script.google.com/macros/s/.../exec URL above and click Save & Connect. Live auto-sync starts immediately.',
  },
];

export function AppsScriptView({
  customerCount,
  receiptCount,
  employeeCount,
  onDataSynced,
}: AppsScriptViewProps) {
  const [code, setCode] = useState<string>('');
  const [loadingCode, setLoadingCode] = useState(true);
  const [configured, setConfigured] = useState<boolean>(false);
  const [source, setSource] = useState<'portal' | 'env' | 'none'>('none');
  const [isServerless, setIsServerless] = useState<boolean>(false);
  const [urlInput, setUrlInput] = useState<string>('');
  const [savedUrl, setSavedUrl] = useState<string>('');
  const [savingUrl, setSavingUrl] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [syncingDir, setSyncingDir] = useState<'push' | 'pull' | null>(null);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [dbStatus, setDbStatus] = useState<Awaited<ReturnType<typeof api.getDatabaseStatus>> | null>(
    null
  );
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoadingCode(true);
      try {
        const [tpl, status, dbHealth] = await Promise.all([
          api.getAppsScriptTemplate(),
          api.getAppsScriptStatus(),
          api.getDatabaseStatus().catch(() => null),
        ]);
        if (!active) return;
        setCode(tpl.code);
        setConfigured(status.configured);
        setSource(status.source);
        setIsServerless(Boolean(status.isServerless));
        setSavedUrl(status.url || '');
        setUrlInput('');
        if (dbHealth) setDbStatus(dbHealth);
      } catch (err) {
        if (!active) return;
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : 'Unable to load Apps Script configuration.',
        });
      } finally {
        if (active) setLoadingCode(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmitUrl(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = urlInput.trim();
    if (!cleaned) {
      setFeedback({
        type: 'error',
        text: 'অনুগ্রহ করে আপনার Google Apps Script Web App URL (/exec) পেস্ট করুন।',
      });
      return;
    }

    setSavingUrl(true);
    setFeedback(null);
    try {
      const res = await api.saveAppsScriptConfig(cleaned);
      setConfigured(true);
      setSource(res.source);
      setSavedUrl(res.url);
      setUrlInput('');
      setFeedback({
        type: res.connected ? 'success' : 'warning',
        text: res.message,
      });
      if (res.connected) {
        await onDataSynced();
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save Apps Script URL.',
      });
    } finally {
      setSavingUrl(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    setFeedback(null);
    try {
      const res = await api.clearAppsScriptConfig();
      setConfigured(res.configured);
      setSource(res.source);
      setSavedUrl(res.url || '');
      setUrlInput(res.url || '');
      setFeedback({
        type: 'success',
        text: 'সেভ করা Apps Script URL রিমুভ করা হয়েছে।',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to clear Apps Script URL.',
      });
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleCopyCode() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setFeedback({
        type: 'error',
        text: 'Clipboard permission denied. Use Download Code.gs instead.',
      });
    }
  }

  function handleDownloadCode() {
    if (!code) return;
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Code.gs';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function handleDownloadBackup() {
    setDownloadingBackup(true);
    setFeedback(null);
    try {
      const { filename, text } = await api.downloadDatabaseBackup();
      const blob = new Blob([text], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setFeedback({
        type: 'success',
        text: `সম্পূর্ণ ডাটাবেজ ব্যাকআপ (${filename}) ডাউনলোড হয়েছে।`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Database backup export failed.',
      });
    } finally {
      setDownloadingBackup(false);
    }
  }

  async function handleSync(direction: 'push' | 'pull') {
    setSyncingDir(direction);
    setFeedback(null);
    try {
      const res = await api.syncAppsScript(direction);
      setFeedback({ type: 'success', text: res.message });
      if (direction === 'pull') {
        await onDataSynced();
      }
      const nextStatus = await api.getDatabaseStatus().catch(() => null);
      if (nextStatus) setDbStatus(nextStatus);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Google Sheets sync failed.',
      });
    } finally {
      setSyncingDir(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Top Hero + Direct Web App URL Submission Form */}
      <section className="glass-panel rounded-3xl p-5 sm:p-7 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-lg shadow-emerald-500/25">
              <FileCode2 className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-xl font-extrabold text-slate-900 dark:text-white tracking-tight truncate">
                <span className="sm:hidden">Google Apps Script API</span>
                <span className="hidden sm:inline">Google Apps Script API (গুগল শিট ডাটাবেজ কানেকশন)</span>
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1 max-w-2xl leading-relaxed">
                <span className="sm:hidden">
                  আপনার Google Sheet Web App URL সাবমিট করলে সব ডাটা লাইভ সিঙ্ক থাকবে।
                </span>
                <span className="hidden sm:inline">
                  আপনার Google Sheet-এর deployed Web App URL এখানেই সাবমিট করুন। সাবমিট করার সাথে সাথেই কানেকশন ভেরিফাই হয়ে সব গ্রাহক, পেমেন্ট ইনভয়েস ও কর্মচারী ডাটা সবসময় Google Sheet-এ লাইভ সিঙ্ক থাকবে।
                </span>
              </p>
              <p className="text-xs font-semibold mt-2 text-slate-600 dark:text-slate-400">
                Status:{' '}
                <span
                  className={
                    configured
                      ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                      : 'text-amber-700 dark:text-amber-400 font-bold'
                  }
                >
                  {configured
                    ? source === 'portal'
                      ? 'Connected (Saved Web App URL Active · Auto-Sync On)'
                      : 'Connected via Server Environment (Auto-Sync On)'
                    : 'Not Connected — Paste your Web App URL below'}
                </span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={downloadingBackup}
              onClick={() => void handleDownloadBackup()}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-sky-400/50 bg-sky-500/12 hover:bg-sky-500/20 disabled:opacity-50 px-3.5 py-2.5 text-xs sm:text-sm font-bold text-sky-800 dark:text-sky-300 transition-all active:scale-95 whitespace-nowrap"
            >
              <Download className="h-4 w-4" />
              {downloadingBackup ? 'Exporting...' : 'JSON Backup'}
            </button>
            <button
              type="button"
              disabled={!configured || syncingDir !== null}
              onClick={() => void handleSync('push')}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-50 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-md shadow-emerald-600/20 transition-all active:scale-95 whitespace-nowrap"
            >
              {syncingDir === 'push' ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowUpFromLine className="h-4 w-4" />
              )}
              Push to Sheet
            </button>
            <button
              type="button"
              disabled={!configured || syncingDir !== null}
              onClick={() => void handleSync('pull')}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300/90 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 hover:bg-white dark:hover:bg-slate-700 disabled:opacity-50 px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 transition-all active:scale-95 whitespace-nowrap"
            >
              {syncingDir === 'pull' ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowDownToLine className="h-4 w-4" />
              )}
              Pull from Sheet
            </button>
          </div>
        </div>

        {isServerless && source !== 'env' && (
          <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3.5 text-xs sm:text-sm text-amber-900 dark:text-amber-200 flex items-start gap-2.5 leading-relaxed">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div>
              <p className="font-bold">Vercel Serverless-এ স্থায়ী Google Sheet কানেকশনের জন্য:</p>
              <p className="mt-0.5">
                পোর্টালের ভেতর URL পেস্ট করলে serverless সার্ভার রিস্টার্ট হলে সেটি মুছে যায় এবং সেশন বিচ্ছিন্ন হতে পারে। স্থায়ী কানেকশনের জন্য{' '}
                <strong>Vercel Dashboard → Project Settings → Environment Variables</strong>-এ{' '}
                <code className="font-mono-num px-1.5 py-0.5 rounded bg-amber-500/20 font-bold">
                  GOOGLE_APPS_SCRIPT_URL
                </code>{' '}
                বসিয়ে <strong>Redeploy</strong> করুন।
              </p>
            </div>
          </div>
        )}

        {/* Direct Apps Script Web App URL Submit Form */}
        <form
          onSubmit={handleSubmitUrl}
          className="rounded-2xl border border-emerald-500/30 bg-white/60 dark:bg-slate-900/55 p-4 sm:p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="apps-script-url-input"
              className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5 sm:gap-2 min-w-0 truncate"
            >
              <Link2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="sm:hidden truncate">Apps Script Web App URL (/exec)</span>
              <span className="hidden sm:inline">Google Apps Script Web App URL (এখানে আপনার /exec URL দিন)</span>
            </label>
            <span className="hidden sm:inline font-mono-num text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              Allowed host: script.google.com/macros/.../exec
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              id="apps-script-url-input"
              type="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder={
                savedUrl
                  ? `Connected (${savedUrl}) — paste new URL to replace`
                  : 'https://script.google.com/macros/s/AKfycb.../exec'
              }
              required={!savedUrl}
              className="glass-input flex-1 rounded-xl px-4 py-2.5 text-xs sm:text-sm font-mono-num text-slate-900 dark:text-white"
            />
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="submit"
                disabled={savingUrl}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-700 hover:to-indigo-700 disabled:opacity-60 px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-md shadow-sky-600/25 transition-all active:scale-95 whitespace-nowrap"
              >
                {savingUrl ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Connecting...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    Save & Connect URL
                  </>
                )}
              </button>
              {source === 'portal' && configured && (
                <button
                  type="button"
                  disabled={disconnecting}
                  onClick={() => void handleDisconnect()}
                  aria-label="Disconnect Apps Script URL"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-300 dark:border-rose-800/70 bg-rose-50/90 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 px-3.5 py-2.5 text-xs font-bold text-rose-700 dark:text-rose-300 transition-colors whitespace-nowrap"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  Disconnect
                </button>
              )}
            </div>
          </div>

          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            নিরাপত্তার জন্য শুধুমাত্র <span className="font-mono-num font-semibold">https://script.google.com/macros/.../exec</span> URL গ্রহণ করা হয়। আপনি চাইলে অতিরিক্ত সুরক্ষার জন্য Script Properties-এ <span className="font-mono-num font-semibold">API_SECRET</span> এবং পোর্টাল Secrets-এ <span className="font-mono-num font-semibold">GOOGLE_APPS_SCRIPT_SECRET</span> যুক্ত করতে পারেন।
          </p>
        </form>
      </section>

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`glass-panel rounded-2xl px-4 py-3.5 flex items-center gap-2.5 text-xs sm:text-sm font-semibold ${
            feedback.type === 'success'
              ? 'border-emerald-500/40 text-emerald-800 dark:text-emerald-300'
              : feedback.type === 'warning'
                ? 'border-amber-500/45 text-amber-800 dark:text-amber-300'
                : 'border-rose-500/40 text-rose-700 dark:text-rose-300'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="h-4.5 w-4.5 shrink-0" />
          ) : (
            <AlertTriangle className="h-4.5 w-4.5 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Synced Dataset Summary & Local Database Health */}
      <section className="glass-panel rounded-3xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
              Database Health &amp; Storage Status (Schema v{dbStatus?.schemaVersion || '2.3'})
            </h3>
          </div>
          {dbStatus && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
              <span
                className={`rounded-full px-2.5 py-0.5 border ${
                  dbStatus.integrity.healthy
                    ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-500/15 border-amber-500/35 text-amber-800 dark:text-amber-300'
                }`}
              >
                {dbStatus.integrity.healthy ? 'Integrity OK' : 'Auto-Repaired'}
              </span>
              <span className="rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-0.5 text-slate-700 dark:text-slate-200 font-mono-num">
                Local DB: {Math.max(1, Math.round(dbStatus.localFile.sizeBytes / 1024))} KB
                {dbStatus.localFile.backupExists ? ' · Rolling Backup Ready' : ''}
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
          {[
            { label: 'Customers', val: dbStatus?.counts.customers ?? customerCount, cls: 'text-slate-900 dark:text-white' },
            { label: 'Invoices', val: dbStatus?.counts.receipts ?? receiptCount, cls: 'text-sky-700 dark:text-sky-400' },
            { label: 'Employees', val: dbStatus?.counts.employees ?? employeeCount, cls: 'text-violet-700 dark:text-violet-400' },
            { label: 'PONs', val: dbStatus?.counts.pons ?? 0, cls: 'text-indigo-700 dark:text-indigo-400' },
            { label: 'Areas', val: dbStatus?.counts.areas ?? 0, cls: 'text-emerald-700 dark:text-emerald-400' },
            { label: 'TJ / Splitters', val: dbStatus?.counts.tjBoxes ?? 0, cls: 'text-fuchsia-700 dark:text-fuchsia-400' },
            { label: 'MikroTik Sessions', val: dbStatus?.counts.mikrotikSessions ?? 0, cls: 'text-amber-700 dark:text-amber-400' },
          ].map((stat) => (
            <div
              key={stat.label}
              className="rounded-2xl border border-slate-200/80 dark:border-slate-700/70 bg-white/65 dark:bg-slate-900/50 p-3 min-w-0"
            >
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                {stat.label}
              </p>
              <p className={`font-mono-num text-xl font-extrabold mt-0.5 ${stat.cls}`}>
                {stat.val}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Setup Steps */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <Database className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
              <span className="sm:hidden">Deployment Guide</span>
              <span className="hidden sm:inline">Step-by-Step Deployment Guide (কিভাবে গুগল শিট কানেক্ট করবেন)</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Deploy Code.gs once and submit your Web App URL above.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {SETUP_STEPS.map((item) => (
            <div
              key={item.step}
              className="rounded-2xl border border-slate-200/80 dark:border-slate-700/70 bg-white/60 dark:bg-slate-900/45 p-4 space-y-1.5"
            >
              <span className="font-mono-num text-xs font-extrabold text-emerald-700 dark:text-emerald-400">
                STEP {item.step}
              </span>
              <h4 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                {item.title}
              </h4>
              <p className="text-[11px] font-semibold text-emerald-700/90 dark:text-emerald-300/90">
                {item.bengali}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed pt-1">
                {item.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Sheet Tabs Schema */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <Table2 className="h-5 w-5 text-sky-600 dark:text-sky-400 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
              <span className="sm:hidden">Google Sheet Tabs Structure</span>
              <span className="hidden sm:inline">Auto-Created Google Sheet Tabs (স্বয়ংক্রিয় শিট স্ট্রাকচার)</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Code.gs v2.3 creates/repairs these 7 structured tabs when setup() runs or data syncs.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {SHEET_TABS.map((tab) => (
            <div
              key={tab.name}
              className="rounded-2xl border border-slate-200/80 dark:border-slate-700/70 bg-white/55 dark:bg-slate-900/45 p-4"
            >
              <div className="flex items-baseline justify-between gap-2 min-w-0">
                <p className="font-mono-num text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  {tab.name}
                </p>
                <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap shrink-0">
                  {tab.bengali}
                </span>
              </div>
              <p className="font-mono-num text-[11px] text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
                {tab.columns}
              </p>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-slate-600 dark:text-slate-400">
          Customer PPPoE/PON mapping, TJ records, network diagram layout, and MikroTik API config/sessions (sealed at rest when a server secret is configured) are synced to Portal_Meta. Portable JSON backups omit API secrets.
        </p>
      </section>

      {/* Ready-to-Deploy Code.gs Script Viewer */}
      <section className="glass-panel rounded-3xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200/70 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
              <span className="sm:hidden">Code.gs — Apps Script Source</span>
              <span className="hidden sm:inline">Code.gs — Google Apps Script Web App Source</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Copy or download this file into your Google Sheet Apps Script editor.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!code}
              onClick={() => void handleCopyCode()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300/90 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 hover:bg-white dark:hover:bg-slate-700 px-3.5 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  Copied!
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Code.gs
                </>
              )}
            </button>
            <button
              type="button"
              disabled={!code}
              onClick={handleDownloadCode}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-bold text-white shadow-sm transition-colors whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Download Code.gs
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5 bg-slate-950/92 text-emerald-100 overflow-x-auto max-h-[440px]">
          {loadingCode ? (
            <p className="font-mono-num text-xs text-slate-400">Loading Code.gs template...</p>
          ) : (
            <pre className="font-mono-num text-xs leading-relaxed whitespace-pre">
              <code>{code}</code>
            </pre>
          )}
        </div>
      </section>
    </div>
  );
}
