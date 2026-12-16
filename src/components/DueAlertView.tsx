import {
  AlertTriangle,
  BellRing,
  Check,
  Copy,
  FileText,
  MessageCircle,
  Phone,
  Send,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Customer, ExpiryCategory, PonArea, PonGroup, PonTjBox } from '../types/portal';
import {
  buildCustomerReminderMessage,
  buildDueSummaryListMessage,
  buildWhatsAppUrl,
  formatLongDate,
  formatTaka,
  getCustomerDueAmount,
  getDaysUntilExpiry,
  getExpiryCategory,
  getExpiryRemainingLabel,
  HELPLINE_NUMBER,
  sanitizePhoneForTel,
  sortCustomersByExpiryAsc,
} from '../utils/billing';
import {
  collectUniqueAreaOptions,
  filterCustomersByPonAndArea,
  getCustomerLocationTagParts,
} from '../utils/pon';
import type { WhatsAppModalPayload } from './WhatsAppModal';

interface DueAlertViewProps {
  customers: Customer[];
  pons?: PonGroup[];
  areas?: PonArea[];
  tjBoxes?: PonTjBox[];
  referenceDate: string;
  initialBucket: ExpiryCategory | 'all';
  onOpenWhatsApp: (payload: WhatsAppModalPayload) => void;
  onOpenDiscord?: () => void;
}

const CATEGORY_TABS: Array<{
  id: 'all' | Exclude<ExpiryCategory, 'safe'>;
  label: string;
  bengali: string;
}> = [
  { id: 'all', label: 'All Alerts', bengali: 'সকল' },
  { id: 'expired', label: 'Expired', bengali: 'মেয়াদোত্তীর্ণ' },
  { id: 'today', label: 'Today', bengali: 'আজকে' },
  { id: '1d', label: '1 Day', bengali: '১ দিন' },
  { id: '2d', label: '2 Days', bengali: '২ দিন' },
  { id: '3d', label: '3 Days', bengali: '৩ দিন' },
];

export function DueAlertView({
  customers,
  pons = [],
  areas = [],
  tjBoxes = [],
  referenceDate,
  initialBucket,
  onOpenWhatsApp,
  onOpenDiscord,
}: DueAlertViewProps) {
  const [selectedTab, setSelectedTab] = useState<'all' | Exclude<ExpiryCategory, 'safe'>>(
    initialBucket === 'safe' ? 'all' : initialBucket
  );
  const [ponFilter, setPonFilter] = useState<string>('all');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [bulkQueueOpen, setBulkQueueOpen] = useState(false);
  const [copiedAllBulk, setCopiedAllBulk] = useState(false);

  // Sync if user navigated from Dashboard bucket click (ordered serially by expiry date)
  const alertCustomers = useMemo(() => {
    const matched = customers.filter((c) => {
      if (c.status === 'Disabled') return false;
      const cat = getExpiryCategory(c.expDate, referenceDate);
      return cat !== 'safe' || getCustomerDueAmount(c) > 0;
    });
    return sortCustomersByExpiryAsc(matched);
  }, [customers, referenceDate]);

  const areaOptions = useMemo(
    () =>
      collectUniqueAreaOptions({
        areas,
        tjBoxes,
        customers: alertCustomers,
        pons,
        ponId: ponFilter,
      }),
    [alertCustomers, areas, ponFilter, pons, tjBoxes]
  );

  const ponAndAreaAlertCustomers = useMemo(
    () =>
      filterCustomersByPonAndArea({
        customers: alertCustomers,
        pons,
        areas,
        tjBoxes,
        selectedPonId: ponFilter,
        selectedAreaName: areaFilter,
      }),
    [alertCustomers, areaFilter, areas, ponFilter, pons, tjBoxes]
  );

  const bucketCounts = useMemo(() => {
    const counts: Record<'all' | Exclude<ExpiryCategory, 'safe'>, number> = {
      all: ponAndAreaAlertCustomers.length,
      expired: 0,
      today: 0,
      '1d': 0,
      '2d': 0,
      '3d': 0,
    };
    for (const c of ponAndAreaAlertCustomers) {
      const cat = getExpiryCategory(c.expDate, referenceDate);
      if (cat !== 'safe') {
        counts[cat] += 1;
      }
    }
    return counts;
  }, [ponAndAreaAlertCustomers, referenceDate]);

  const filteredCustomers = useMemo(() => {
    if (selectedTab === 'all') return ponAndAreaAlertCustomers;
    return ponAndAreaAlertCustomers.filter(
      (c) => getExpiryCategory(c.expDate, referenceDate) === selectedTab
    );
  }, [ponAndAreaAlertCustomers, referenceDate, selectedTab]);

  const allDueCustomers = useMemo(
    () => customers.filter((c) => getCustomerDueAmount(c) > 0),
    [customers]
  );

  function getMessageForCustomer(c: Customer): string {
    return buildCustomerReminderMessage(c, referenceDate);
  }

  function handleOpenIndividualWhatsApp(c: Customer) {
    const isExpired = getDaysUntilExpiry(c.expDate, referenceDate) < 0;
    onOpenWhatsApp({
      title: isExpired ? `Expired Reminder — ${c.name}` : `Due Reminder — ${c.name}`,
      subtitle: `ID: ${c.custId} · Mobile: ${c.mobile} · Exp: ${formatLongDate(c.expDate)}`,
      recipientMobile: c.mobile,
      message: getMessageForCustomer(c),
    });
  }

  function handleGenerateOwnerDueSummary() {
    const summaryText = buildDueSummaryListMessage(allDueCustomers);
    onOpenWhatsApp({
      title: 'SpeedNet Rupsha Due Customer List (Owner Summary)',
      subtitle: `${allDueCustomers.length} due customers consolidated with Name, Mobile & Due`,
      recipientMobile: HELPLINE_NUMBER,
      message: summaryText,
    });
  }

  async function handleCopyAllBulkMessages() {
    const combined = filteredCustomers
      .map(
        (c) =>
          `=== ${c.name} (ID: ${c.custId} | ${c.mobile}) ===\n${getMessageForCustomer(c)}`
      )
      .join('\n\n----------------------------------------\n\n');
    try {
      await navigator.clipboard.writeText(combined);
      setCopiedAllBulk(true);
      setTimeout(() => setCopiedAllBulk(false), 2000);
    } catch {
      setCopiedAllBulk(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Top Banner + Bulk Message Controls */}
      <section className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 sm:gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="flex h-10 w-10 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
              <span className="sm:hidden">Due Alert & Expiry</span>
              <span className="hidden sm:inline">Due Alert & Expiry Center (বকেয়া ও মেয়াদ এলার্ট)</span>
            </h2>
            <p className="text-[11px] sm:text-sm text-slate-600 dark:text-slate-400 mt-0.5 truncate sm:whitespace-normal">
              <span className="sm:hidden">মেয়াদোত্তীর্ণ ও বকেয়া গ্রাহকের রিমাইন্ডার পাঠান।</span>
              <span className="hidden sm:inline">
                Track Expired (Red), Today, and 1–3 Days upcoming expiries · Send individual or bulk WhatsApp reminders.
              </span>
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 shrink-0">
          {onOpenDiscord && (
            <button
              type="button"
              onClick={onOpenDiscord}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-500/35 bg-indigo-500/12 hover:bg-indigo-500/20 px-3 sm:px-3.5 py-2 sm:py-2.5 text-xs sm:text-sm font-bold text-indigo-800 dark:text-indigo-200 transition-colors whitespace-nowrap"
            >
              <BellRing className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span className="sm:hidden">Discord</span>
              <span className="hidden sm:inline">Discord Webhook</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleGenerateOwnerDueSummary}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 px-3 sm:px-4 py-2 sm:py-2.5 text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap"
          >
            <FileText className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="sm:hidden">Due Summary ({allDueCustomers.length})</span>
            <span className="hidden sm:inline">Generate Due Summary List ({allDueCustomers.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setBulkQueueOpen((v) => !v)}
            className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm transition-colors whitespace-nowrap"
          >
            <Send className="h-4 w-4 shrink-0" />
            <span className="sm:hidden">Bulk WhatsApp ({filteredCustomers.length})</span>
            <span className="hidden sm:inline">Bulk WhatsApp Messages ({filteredCustomers.length})</span>
          </button>
        </div>
      </section>

      {/* Notification Category Tabs + PON & Area Filter */}
      <section className="glass-panel rounded-2xl p-2.5 sm:p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div
          role="tablist"
          aria-label="Due alert expiry categories"
          className="flex items-center gap-2 overflow-x-auto no-scrollbar sm:flex-wrap"
        >
          {CATEGORY_TABS.map((tab) => {
            const isActive = selectedTab === tab.id;
            const isExpiredTab = tab.id === 'expired';
            const count = bucketCounts[tab.id];
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={isActive}
                onClick={() => setSelectedTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold transition-all whitespace-nowrap ${
                  isActive
                    ? isExpiredTab
                      ? 'bg-rose-600 text-white shadow-sm'
                      : 'bg-emerald-600 text-white shadow-sm'
                    : isExpiredTab
                      ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30 hover:bg-rose-500/20'
                      : 'bg-white/70 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700/80 hover:border-emerald-500/40'
                }`}
              >
                <span>{tab.label}</span>
                <span className="opacity-75 font-medium hidden sm:inline">({tab.bengali})</span>
                <span
                  className={`font-mono-num ${
                    isActive
                      ? 'text-white'
                      : isExpiredTab
                        ? 'text-rose-700 dark:text-rose-300'
                        : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <select
            aria-label="Filter due alerts by PON"
            value={ponFilter}
            onChange={(e) => {
              setPonFilter(e.target.value);
              setAreaFilter('all');
            }}
            className="glass-input rounded-xl px-2.5 py-2 text-xs font-bold shrink-0"
          >
            <option value="all">All PONs ({pons.length})</option>
            {pons.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value="unassigned">Unassigned</option>
          </select>

          <select
            aria-label="Filter due alerts by Area"
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            className="glass-input rounded-xl px-2.5 py-2 text-xs font-bold shrink-0"
          >
            <option value="all">All Areas ({areaOptions.length})</option>
            {areaOptions.map((ar) => (
              <option key={ar} value={ar}>
                {ar}
              </option>
            ))}
            <option value="__none__">No Area Tagged</option>
          </select>
        </div>
      </section>

      {/* Bulk WhatsApp Queue Drawer */}
      {bulkQueueOpen && (
        <section className="glass-panel rounded-2xl p-5 space-y-4 border-emerald-500/40">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Bulk WhatsApp Reminder Queue ({filteredCustomers.length} Customers)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Auto-selects Bengali Expired Notice for expired accounts and Monthly Bill Reminder for upcoming accounts.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyAllBulkMessages}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-800 px-3.5 py-2 text-xs font-bold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
              >
                {copiedAllBulk ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    Copied All
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy All Messages
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setBulkQueueOpen(false)}
                aria-label="Close bulk queue"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {filteredCustomers.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-4 text-center">
              No customers in this category to message.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-96 overflow-y-auto pr-1">
              {filteredCustomers.map((c) => {
                const msg = getMessageForCustomer(c);
                const url = buildWhatsAppUrl(c.mobile, msg);
                const isExpired = getDaysUntilExpiry(c.expDate, referenceDate) < 0;
                return (
                  <div
                    key={c.id}
                    className={`rounded-xl border p-3.5 flex items-center justify-between gap-3 ${
                      isExpired
                        ? 'bg-rose-500/[0.07] border-rose-500/30'
                        : 'bg-white/70 dark:bg-slate-900/60 border-slate-200/80 dark:border-slate-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                        {c.name}{' '}
                        <span className="font-mono-num text-xs text-slate-500">#{c.custId}</span>
                      </p>
                      <p className="text-xs font-mono-num text-slate-600 dark:text-slate-400">
                        {c.mobile} · {isExpired ? 'Expired Notice' : 'Due Reminder'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenIndividualWhatsApp(c)}
                        className="rounded-lg border border-slate-300/80 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        Preview
                      </button>
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        Send
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Responsive Customer Alert Cards (Mobile) & Table (Desktop) */}
      <section className="glass-panel rounded-2xl overflow-hidden">
        <div className="md:hidden divide-y divide-slate-200/70 dark:divide-slate-800/80">
          {filteredCustomers.length === 0 ? (
            <p className="py-12 px-4 text-center text-sm text-slate-500 dark:text-slate-400">
              No customers found in this expiry alert bucket.
            </p>
          ) : (
            filteredCustomers.map((c) => {
              const cat = getExpiryCategory(c.expDate, referenceDate);
              const rem = getExpiryRemainingLabel(c.expDate, referenceDate);
              const due = getCustomerDueAmount(c);
              const isExpired = cat === 'expired';
              const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(c, pons, areas);
              return (
                <div
                  key={c.id}
                  className={`p-4 space-y-3 ${
                    isExpired ? 'bg-rose-600/[0.08] dark:bg-rose-500/[0.14]' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p
                        className={`font-extrabold text-sm truncate ${
                          isExpired
                            ? 'text-rose-700 dark:text-rose-300'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {c.name}
                      </p>
                      {c.pppoeUsername && (
                        <p className="font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400 mt-0.5 truncate">
                          {c.pppoeUsername}
                        </p>
                      )}
                      <p className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        ID: {c.custId} · {c.mobile} · {c.packageName}
                      </p>
                      {(ponName || areaName || tjLabel) && (
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 truncate mt-0.5">
                          {ponName && (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              {ponName}
                            </span>
                          )}
                          {ponName && areaName ? ' · ' : ''}
                          {areaName}
                          {(ponName || areaName) && tjLabel ? ' · ' : ''}
                          {tjLabel && (
                            <span className="font-mono-num font-bold text-sky-700 dark:text-sky-400">
                              {tjLabel}
                            </span>
                          )}
                        </p>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`font-mono-num text-sm font-extrabold whitespace-nowrap ${
                          isExpired || due > 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {formatTaka(due > 0 ? due : c.netBill)}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        Net: {formatTaka(c.netBill)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs">
                    <span className="text-slate-600 dark:text-slate-300 font-medium whitespace-nowrap shrink-0">
                      {formatLongDate(c.expDate)}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 font-extrabold truncate ${
                        isExpired
                          ? 'text-rose-600 dark:text-rose-400'
                          : cat === 'today'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-sky-700 dark:text-sky-400'
                      }`}
                    >
                      {isExpired && <AlertTriangle className="h-3.5 w-3.5 shrink-0" />}
                      <span className="truncate">{rem.short} · {rem.bengali}</span>
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <a
                      href={`tel:${sanitizePhoneForTel(c.mobile)}`}
                      aria-label={`Call ${c.name}`}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 active:scale-95 transition-transform"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      Call
                    </a>
                    <button
                      type="button"
                      onClick={() => handleOpenIndividualWhatsApp(c)}
                      aria-label={`WhatsApp ${c.name}`}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2 text-xs font-bold text-white shadow-xs active:scale-95 transition-transform"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      WhatsApp
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200/70 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400 bg-slate-900/[0.02] dark:bg-white/[0.02]">
                <th className="py-3.5 px-4">Customer & ID</th>
                <th className="py-3.5 px-4">Mobile & Package</th>
                <th className="py-3.5 px-4 text-right">Due / Net Bill</th>
                <th className="py-3.5 px-4">Exp Date</th>
                <th className="py-3.5 px-4">Remaining (অবশিষ্ট সময়)</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/80 text-sm">
              {filteredCustomers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500 dark:text-slate-400">
                    No customers found in this expiry alert bucket.
                  </td>
                </tr>
              ) : (
                filteredCustomers.map((c) => {
                  const cat = getExpiryCategory(c.expDate, referenceDate);
                  const rem = getExpiryRemainingLabel(c.expDate, referenceDate);
                  const due = getCustomerDueAmount(c);
                  const isExpired = cat === 'expired';
                  const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(
                    c,
                    pons,
                    areas
                  );
                  return (
                    <tr
                      key={c.id}
                      className={
                        isExpired
                          ? 'bg-rose-600/[0.08] dark:bg-rose-500/[0.14] hover:bg-rose-600/[0.12]'
                          : 'hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.02]'
                      }
                    >
                      <td className="py-3.5 px-4">
                        <p
                          className={`font-bold ${
                            isExpired
                              ? 'text-rose-700 dark:text-rose-300'
                              : 'text-slate-900 dark:text-white'
                          }`}
                        >
                          {c.name}
                        </p>
                        {c.pppoeUsername && (
                          <p className="font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                            {c.pppoeUsername}
                          </p>
                        )}
                        <p className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                          ID: {c.custId}
                        </p>
                        {(ponName || areaName || tjLabel) && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {ponName && (
                              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                {ponName}
                              </span>
                            )}
                            {ponName && areaName ? ' · ' : ''}
                            {areaName}
                            {(ponName || areaName) && tjLabel ? ' · ' : ''}
                            {tjLabel && (
                              <span className="font-mono-num font-bold text-sky-700 dark:text-sky-400">
                                {tjLabel}
                              </span>
                            )}
                          </p>
                        )}
                      </td>

                      <td className="py-3.5 px-4">
                        <p className="font-mono-num text-slate-800 dark:text-slate-200">
                          {c.mobile}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {c.packageName}
                        </p>
                      </td>

                      <td className="py-3.5 px-4 text-right">
                        <p
                          className={`font-mono-num font-extrabold ${
                            isExpired || due > 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-900 dark:text-white'
                          }`}
                        >
                          {formatTaka(due > 0 ? due : c.netBill)}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Net: {formatTaka(c.netBill)}
                        </p>
                      </td>

                      <td className="py-3.5 px-4 font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {formatLongDate(c.expDate)}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 text-xs font-extrabold ${
                            isExpired
                              ? 'text-rose-600 dark:text-rose-400'
                              : cat === 'today'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-sky-700 dark:text-sky-400'
                          }`}
                        >
                          {isExpired && <AlertTriangle className="h-3.5 w-3.5 shrink-0" />}
                          {rem.short}
                        </span>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {rem.bengali}
                        </p>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <a
                            href={`tel:${sanitizePhoneForTel(c.mobile)}`}
                            aria-label={`Call ${c.name}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                          >
                            <Phone className="h-3.5 w-3.5" />
                            Call
                          </a>
                          <button
                            type="button"
                            onClick={() => handleOpenIndividualWhatsApp(c)}
                            aria-label={`WhatsApp ${c.name}`}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white"
                          >
                            <MessageCircle className="h-3.5 w-3.5" />
                            WhatsApp
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
