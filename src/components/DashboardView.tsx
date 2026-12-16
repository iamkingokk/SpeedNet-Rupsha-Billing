import {
  AlertCircle,
  ArrowRight,
  BellOff,
  Clock,
  Megaphone,
  MessageCircle,
  Phone,
  Search,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  Customer,
  DashboardKpiFilter,
  ExpiryCategory,
  PaymentReceipt,
  PonArea,
  PonGroup,
} from '../types/portal';
import {
  buildCustomerReminderMessage,
  buildNoticeTickerItems,
  calculateDashboardMetrics,
  formatLongDate,
  formatMonthYear,
  formatTaka,
  getCustomerDueAmount,
  getCustomerPaymentAgoLabel,
  getDaysUntilExpiry,
  getExpiryCategory,
  getExpiryRemainingLabel,
  getNewConnectionRemainingDays,
  getRunningMonthPaidBreakdown,
  isCustomerPaid,
  NEW_CONNECTION_TAG_LABEL,
  sanitizePhoneForTel,
  sortCustomersByExpiryAsc,
  toBengaliDigits,
  UPCOMING_EXPIRY_ALERT_DAYS,
} from '../utils/billing';
import { getCustomerLocationTagParts } from '../utils/pon';
import type { WhatsAppModalPayload } from './WhatsAppModal';

interface DashboardViewProps {
  customers: Customer[];
  receipts: PaymentReceipt[];
  pons?: PonGroup[];
  areas?: PonArea[];
  referenceDate: string;
  onOpenWhatsApp: (payload: WhatsAppModalPayload) => void;
  onNavigateDueBucket: (bucket: ExpiryCategory | 'all') => void;
}

export function DashboardView({
  customers,
  receipts,
  pons = [],
  areas = [],
  referenceDate,
  onOpenWhatsApp,
  onNavigateDueBucket,
}: DashboardViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [kpiFilter, setKpiFilter] = useState<DashboardKpiFilter | null>(null);
  const [noticeBarHidden, setNoticeBarHidden] = useState<boolean>(() => {
    try {
      return localStorage.getItem('speednet_dashboard_notice_bar_hidden_v1') === '1';
    } catch {
      return false;
    }
  });

  function toggleNoticeBar(nextHidden: boolean) {
    setNoticeBarHidden(nextHidden);
    try {
      localStorage.setItem('speednet_dashboard_notice_bar_hidden_v1', nextHidden ? '1' : '0');
    } catch {
      // ignore storage restrictions
    }
  }

  const metrics = useMemo(
    () => calculateDashboardMetrics(customers, receipts, referenceDate),
    [customers, receipts, referenceDate]
  );

  const runningMonthLabel = useMemo(() => formatMonthYear(referenceDate), [referenceDate]);

  const runningMonthBreakdown = useMemo(
    () => getRunningMonthPaidBreakdown(customers, receipts, referenceDate),
    [customers, receipts, referenceDate]
  );

  // Upcoming List: All overdue + expiring within 3 days ordered serially by expDate ascending
  const upcomingExpiryCustomers = useMemo(() => {
    const matched = customers.filter((c) => {
      if (c.status === 'Disabled') return false;
      const days = getDaysUntilExpiry(c.expDate, referenceDate);
      return days <= UPCOMING_EXPIRY_ALERT_DAYS;
    });
    return sortCustomersByExpiryAsc(matched);
  }, [customers, referenceDate]);

  const noticeItems = useMemo(
    () => buildNoticeTickerItems(customers, referenceDate),
    [customers, referenceDate]
  );

  const tickerSpeedClass =
    noticeItems.length <= 4
      ? 'ticker-speed-fast'
      : noticeItems.length <= 12
        ? 'ticker-speed-medium'
        : 'ticker-speed-slow';

  // Quick search lookup results (sorted serially by expDate ascending)
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const matched = customers.filter((c) => {
      const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(c, pons, areas);
      return (
        c.custId.toLowerCase().includes(q) ||
        (c.pppoeUsername || '').toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.mobile.toLowerCase().includes(q) ||
        c.packageName.toLowerCase().includes(q) ||
        (ponName || '').toLowerCase().includes(q) ||
        (areaName || '').toLowerCase().includes(q) ||
        (c.tjNumber || '').toLowerCase().includes(q) ||
        (tjLabel || '').toLowerCase().includes(q)
      );
    });
    return sortCustomersByExpiryAsc(matched).slice(0, 10);
  }, [areas, customers, pons, searchQuery]);

  // Hyperlink KPI filtered customer list (sorted serially by expDate ascending)
  const kpiFilteredCustomers = useMemo(() => {
    if (!kpiFilter) return [];
    if (kpiFilter === 'received') {
      return sortCustomersByExpiryAsc(
        customers.filter((c) =>
          runningMonthBreakdown.paidCustKeys.has(c.custId.trim().toLowerCase())
        )
      );
    }
    if (kpiFilter === 'due') {
      return sortCustomersByExpiryAsc(
        customers.filter((c) => getCustomerDueAmount(c) > 0)
      );
    }
    if (kpiFilter === 'expiring') {
      return upcomingExpiryCustomers;
    }
    return sortCustomersByExpiryAsc(customers);
  }, [customers, kpiFilter, runningMonthBreakdown.paidCustKeys, upcomingExpiryCustomers]);

  function openReminderForCustomer(customer: Customer) {
    const days = getDaysUntilExpiry(customer.expDate, referenceDate);
    const isExpired = days < 0;
    const message = buildCustomerReminderMessage(customer, referenceDate);

    onOpenWhatsApp({
      title: isExpired
        ? `Expired Notice — ${customer.name}`
        : `Due Reminder — ${customer.name}`,
      subtitle: `ID: ${customer.custId} · Mobile: ${customer.mobile} · Exp: ${formatLongDate(customer.expDate)}`,
      recipientMobile: customer.mobile,
      message,
    });
  }

  const filterTitleMap: Record<DashboardKpiFilter, string> = {
    all: `All Billed Customers (${customers.length})`,
    received: `My Revenue — ${runningMonthLabel} Paid (${metrics.receivedCustomerCount})`,
    due: `Due Customers List — Full Due (${metrics.dueCustomerCount})`,
    expiring: `Upcoming (${upcomingExpiryCustomers.length})`,
  };

  return (
    <div className="space-y-5">
      {/* Top Single-Line Auto-Scrolling Notice Bar (Expired & Due Customers) */}
      {noticeBarHidden ? (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/60 dark:bg-slate-900/45 px-3.5 py-1.5 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-500 dark:text-slate-400">
            <BellOff className="h-3.5 w-3.5" />
            Notice Bar বন্ধ রাখা হয়েছে ({noticeItems.length} টি নোটিশ)
          </span>
          <button
            type="button"
            onClick={() => toggleNoticeBar(false)}
            className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300"
          >
            Turn ON
          </button>
        </div>
      ) : (
      <section
        aria-label="Live expired and due notice ticker"
        className="glass-panel rounded-2xl px-3 py-2 sm:px-4 sm:py-2.5 flex items-center gap-2.5 sm:gap-3 overflow-hidden border-rose-500/25 dark:border-rose-400/20"
      >
        <div
          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11px] font-extrabold tracking-wide shrink-0 ${
            noticeItems.length > 0
              ? 'bg-rose-600 text-white shadow-xs'
              : 'bg-emerald-600 text-white shadow-xs'
          }`}
        >
          <Megaphone className="h-3.5 w-3.5 shrink-0" />
          <span>NOTICE</span>
          {noticeItems.length > 0 && (
            <span className="font-mono-num rounded-md bg-white/20 px-1.5 py-0.2">
              {noticeItems.length}
            </span>
          )}
        </div>

        <div className="notice-ticker-wrapper relative flex-1 min-w-0 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_16px,black_calc(100%-16px),transparent)]">
          {noticeItems.length === 0 ? (
            <div className="notice-ticker-track ticker-speed-fast items-center">
              <div className="min-w-full shrink-0 flex items-center gap-8 pr-8 whitespace-nowrap text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                <span>
                  ✅ সকল গ্রাহকের বিল আপডেট আছে — কোনো মেয়াদোত্তীর্ণ বা বকেয়া গ্রাহক নেই।
                </span>
              </div>
              <div
                aria-hidden="true"
                className="min-w-full shrink-0 flex items-center gap-8 pr-8 whitespace-nowrap text-xs font-semibold text-emerald-700 dark:text-emerald-300"
              >
                <span>
                  ✅ সকল গ্রাহকের বিল আপডেট আছে — কোনো মেয়াদোত্তীর্ণ বা বকেয়া গ্রাহক নেই।
                </span>
              </div>
            </div>
          ) : (
            <div className={`notice-ticker-track ${tickerSpeedClass} items-center`}>
              {[0, 1].map((copyIdx) => (
                <div
                  key={copyIdx}
                  aria-hidden={copyIdx === 1}
                  className="min-w-full shrink-0 flex items-center gap-5 pr-5 whitespace-nowrap"
                >
                  {noticeItems.map((item) => (
                    <button
                      key={`${copyIdx}-${item.id}`}
                      type="button"
                      tabIndex={copyIdx === 1 ? -1 : 0}
                      onClick={() => setSearchQuery(item.custId)}
                      title="Click to inspect customer in Quick Lookup"
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors whitespace-nowrap"
                    >
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          item.isExpired ? 'bg-rose-500' : 'bg-amber-500'
                        }`}
                      />
                      <span className="font-bold">{item.name}</span>
                      <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                        ({item.custId})
                      </span>
                      <span
                        className={`font-bold ${
                          item.isExpired
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        — {item.statusText}
                      </span>
                      <span className="text-slate-300 dark:text-slate-600 pl-3 select-none">
                        •
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => toggleNoticeBar(true)}
          title="Notice Bar বন্ধ করুন (Turn Off)"
          aria-label="Turn off Notice Bar"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200/90 dark:border-slate-700 bg-white/75 dark:bg-slate-900/70 px-2 py-1 text-[10.5px] font-bold text-slate-500 dark:text-slate-400 hover:border-rose-400 hover:text-rose-600 dark:hover:text-rose-400 shrink-0 transition-colors"
        >
          <BellOff className="h-3 w-3" />
          <span className="hidden sm:inline">Off</span>
        </button>
      </section>
      )}

      {/* Quick Customer Lookup Search Bar */}
      <section className="glass-panel rounded-2xl p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-3 mb-3">
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                Quick Customer Lookup<span className="hidden sm:inline"> · দ্রুত গ্রাহক খুঁজুন</span>
              </h2>
              <p className="sm:hidden text-[11px] text-slate-500 dark:text-slate-400 font-mono-num shrink-0 whitespace-nowrap">
                {formatLongDate(referenceDate)}
              </p>
            </div>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              <span className="sm:hidden">Search by ID, Name, Mobile, or Package</span>
              <span className="hidden sm:inline">Search by Internet ID, Customer Name, Mobile Number, or Package</span>
            </p>
          </div>
          <p className="hidden sm:block text-xs text-slate-500 dark:text-slate-400 font-mono-num shrink-0 whitespace-nowrap">
            Date: {formatLongDate(referenceDate)}
          </p>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4.5 w-4.5 text-slate-400" />
          <input
            type="search"
            aria-label="Quick customer lookup"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Type Cust ID (e.g. 15011), Name (Jakir Munsi), or Mobile..."
            className="glass-input w-full rounded-xl pl-10 pr-10 py-3 text-sm text-slate-900 dark:text-white"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear customer search"
              className="absolute right-3 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {searchQuery.trim() && (
          <div className="mt-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/70 divide-y divide-slate-200/70 dark:divide-slate-800">
            {searchResults.length === 0 ? (
              <p className="p-4 text-sm text-slate-500 dark:text-slate-400 text-center">
                No customers matched &ldquo;{searchQuery}&rdquo;.
              </p>
            ) : (
              searchResults.map((c) => {
                const due = getCustomerDueAmount(c);
                const rem = getExpiryRemainingLabel(c.expDate, referenceDate);
                const paid = isCustomerPaid(c, referenceDate);
                const paymentAgo = paid
                  ? getCustomerPaymentAgoLabel(c, referenceDate, receipts)
                  : null;
                const newConnDays = getNewConnectionRemainingDays(c, referenceDate);
                const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(c, pons, areas);
                return (
                  <div
                    key={c.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.02]"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-sm text-slate-900 dark:text-white">
                          {c.name}
                        </span>
                        {newConnDays !== null && (
                          <span
                            title={`${NEW_CONNECTION_TAG_LABEL} · আরও ${toBengaliDigits(newConnDays)} দিন`}
                            className="inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300 whitespace-nowrap"
                          >
                            {NEW_CONNECTION_TAG_LABEL}
                          </span>
                        )}
                      </div>
                      {c.pppoeUsername && (
                        <p className="font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                          {c.pppoeUsername}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span className="font-mono-num text-xs font-semibold text-slate-500 dark:text-slate-400">
                          ID: {c.custId}
                        </span>
                        <span className="text-xs text-slate-400">·</span>
                        <span className="font-mono-num text-xs text-slate-600 dark:text-slate-300">
                          {c.mobile}
                        </span>
                        <span className="text-xs text-slate-400">·</span>
                        <span className="text-xs text-slate-600 dark:text-slate-300">
                          {c.packageName}
                        </span>
                      </div>
                      {(ponName || areaName || tjLabel) && (
                        <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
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
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Exp: <span className="font-medium">{formatLongDate(c.expDate)}</span> (
                        <span
                          className={
                            rem.isExpired
                              ? 'text-rose-600 dark:text-rose-400 font-semibold'
                              : 'text-slate-700 dark:text-slate-300'
                          }
                        >
                          {rem.short}
                        </span>
                        ) ·{' '}
                        {due > 0 ? (
                          <span className="font-mono-num font-bold text-rose-600 dark:text-rose-400">
                            Due {formatTaka(due)}
                          </span>
                        ) : paid ? (
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            Paid ({formatTaka(c.netBill)})
                            {paymentAgo ? ` · ${paymentAgo.bengali}` : ''}
                          </span>
                        ) : (
                          <span className="font-semibold text-rose-600 dark:text-rose-400">
                            Expired
                          </span>
                        )}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={`tel:${sanitizePhoneForTel(c.mobile)}`}
                        aria-label={`Call ${c.name}`}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Call
                      </a>
                      <button
                        type="button"
                        onClick={() => openReminderForCustomer(c)}
                        aria-label={`WhatsApp ${c.name}`}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-800 dark:text-emerald-300 px-3 py-1.5 text-xs font-semibold"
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
        )}
      </section>

      {/* Clickable Hyperlink KPI Strip — 2x2 native app grid on mobile, 4-column strip on desktop */}
      <section
        aria-label="Financial summary filters"
        className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4"
      >
        <button
          type="button"
          onClick={() => setKpiFilter(kpiFilter === 'all' ? null : 'all')}
          aria-pressed={kpiFilter === 'all'}
          className={`glass-panel kpi-glass-sky rounded-3xl p-3.5 sm:p-5 text-left transition-all duration-150 active:scale-[0.98] hover:-translate-y-0.5 flex flex-col justify-between min-w-0 ${
            kpiFilter === 'all' ? 'ring-2 ring-sky-500/90' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-bold text-slate-600 dark:text-slate-300 truncate whitespace-nowrap">
              Total Net Bill<span className="hidden sm:inline"> · মোট বিল</span>
            </span>
            <span className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-blue-600 text-white shadow-md shadow-sky-500/30 shrink-0">
              <Wallet className="h-4 w-4" />
            </span>
          </div>
          <p className="font-mono-num text-lg sm:text-2xl xl:text-[28px] font-extrabold text-slate-900 dark:text-white mt-2.5 tracking-tight whitespace-nowrap">
            {formatTaka(metrics.totalNetBill)}
          </p>
          <p className="text-[11px] sm:text-xs text-sky-700 dark:text-sky-300 font-semibold mt-1.5 flex items-center gap-1 whitespace-nowrap min-w-0">
            <span className="truncate">
              <span className="sm:hidden">50%: {formatTaka(metrics.myRevenue)}</span>
              <span className="hidden sm:inline">50% Target: {formatTaka(metrics.myRevenue)}</span>
            </span>
            <ArrowRight className="h-3 w-3 shrink-0" />
          </p>
        </button>

        <button
          type="button"
          onClick={() => setKpiFilter(kpiFilter === 'received' ? null : 'received')}
          aria-pressed={kpiFilter === 'received'}
          className={`glass-panel kpi-glass-emerald rounded-3xl p-3.5 sm:p-5 text-left transition-all duration-150 active:scale-[0.98] hover:-translate-y-0.5 flex flex-col justify-between min-w-0 ${
            kpiFilter === 'received' ? 'ring-2 ring-emerald-500/90' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-bold text-slate-600 dark:text-slate-300 truncate whitespace-nowrap">
              <span className="sm:hidden">My Revenue</span>
              <span className="hidden sm:inline">My Revenue (50%) · প্রাপ্ত</span>
            </span>
            <span className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-500/30 shrink-0">
              <TrendingUp className="h-4 w-4" />
            </span>
          </div>
          <p className="font-mono-num text-lg sm:text-2xl xl:text-[28px] font-extrabold text-emerald-700 dark:text-emerald-300 mt-2.5 tracking-tight whitespace-nowrap">
            {formatTaka(metrics.receivedMoney)}
          </p>
          <p className="text-[11px] sm:text-xs text-emerald-800 dark:text-emerald-300 font-semibold mt-1.5 flex items-center gap-1 whitespace-nowrap min-w-0">
            <span className="truncate">
              <span className="sm:hidden">
                {formatTaka(metrics.receivedGrossMoney)} · {metrics.receivedCustomerCount} paid
              </span>
              <span className="hidden sm:inline">
                {runningMonthLabel}: {formatTaka(metrics.receivedGrossMoney)} · {metrics.receivedCustomerCount} paid
              </span>
            </span>
            <ArrowRight className="h-3 w-3 shrink-0" />
          </p>
        </button>

        <button
          type="button"
          onClick={() => setKpiFilter(kpiFilter === 'due' ? null : 'due')}
          aria-pressed={kpiFilter === 'due'}
          className={`glass-panel kpi-glass-rose rounded-3xl p-3.5 sm:p-5 text-left transition-all duration-150 active:scale-[0.98] hover:-translate-y-0.5 flex flex-col justify-between min-w-0 ${
            kpiFilter === 'due' ? 'ring-2 ring-rose-500/90' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-bold text-slate-600 dark:text-slate-300 truncate whitespace-nowrap">
              <span className="sm:hidden">Total Due</span>
              <span className="hidden sm:inline">Total Due (Full) · বকেয়া</span>
            </span>
            <span className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500 to-pink-600 text-white shadow-md shadow-rose-500/30 shrink-0">
              <AlertCircle className="h-4 w-4" />
            </span>
          </div>
          <p className="font-mono-num text-lg sm:text-2xl xl:text-[28px] font-extrabold text-rose-600 dark:text-rose-300 mt-2.5 tracking-tight whitespace-nowrap">
            {formatTaka(metrics.totalDue)}
          </p>
          <p className="text-[11px] sm:text-xs text-rose-700 dark:text-rose-300 font-semibold mt-1.5 flex items-center gap-1 whitespace-nowrap min-w-0">
            <span className="truncate">
              <span className="sm:hidden">{metrics.dueCustomerCount} due · Filter</span>
              <span className="hidden sm:inline">{metrics.dueCustomerCount} due · Click to filter</span>
            </span>
            <ArrowRight className="h-3 w-3 shrink-0" />
          </p>
        </button>

        <button
          type="button"
          onClick={() => setKpiFilter(kpiFilter === 'expiring' ? null : 'expiring')}
          aria-pressed={kpiFilter === 'expiring'}
          className={`glass-panel kpi-glass-amber rounded-3xl p-3.5 sm:p-5 text-left transition-all duration-150 active:scale-[0.98] hover:-translate-y-0.5 flex flex-col justify-between min-w-0 ${
            kpiFilter === 'expiring' ? 'ring-2 ring-amber-500/90' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-bold text-slate-600 dark:text-slate-300 truncate whitespace-nowrap">
              Upcoming<span className="hidden sm:inline"> · আসন্ন মেয়াদ</span>
            </span>
            <span className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 text-white shadow-md shadow-amber-500/30 shrink-0">
              <Clock className="h-4 w-4" />
            </span>
          </div>
          <p className="font-mono-num text-lg sm:text-2xl xl:text-[28px] font-extrabold text-amber-700 dark:text-amber-300 mt-2.5 tracking-tight whitespace-nowrap">
            {upcomingExpiryCustomers.length}
          </p>
          <p className="text-[11px] sm:text-xs text-slate-700 dark:text-slate-300 font-semibold mt-1.5 flex items-center gap-1 whitespace-nowrap min-w-0">
            <span className="truncate">
              <span className="sm:hidden">Expired &amp; 3d</span>
              <span className="hidden sm:inline">Expired + Next 3 Days · Click to filter</span>
            </span>
            <ArrowRight className="h-3 w-3 shrink-0" />
          </p>
        </button>
      </section>

      {/* Active Hyperlink Filter Panel (shown when user clicks Received Money / Total Due / Net Bill) */}
      {kpiFilter && (
        <section
          aria-label="Filtered customer results"
          className="glass-panel rounded-2xl overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-200/70 dark:border-slate-800">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {filterTitleMap[kpiFilter]}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {kpiFilter === 'received'
                  ? `${runningMonthLabel} Total Paid: ${formatTaka(metrics.receivedGrossMoney)} · My Revenue (50%): ${formatTaka(metrics.receivedMoney)}`
                  : 'Filtered directly from Dashboard KPI card'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setKpiFilter(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/80 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-3.5 w-3.5" />
              Close Filter View
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/70 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400 bg-slate-900/[0.02] dark:bg-white/[0.02]">
                  <th className="py-3 px-4">Cust ID & Name</th>
                  <th className="py-3 px-4">Mobile</th>
                  <th className="py-3 px-4">Package</th>
                  <th className="py-3 px-4 text-right">
                    {kpiFilter === 'received' ? 'Paid Amount' : 'Net Bill'}
                  </th>
                  <th className="py-3 px-4 text-right">Due / Balance</th>
                  <th className="py-3 px-4">Exp Date</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/80 text-sm">
                {kpiFilteredCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500 dark:text-slate-400">
                      No customers in this filter category.
                    </td>
                  </tr>
                ) : (
                  kpiFilteredCustomers.map((c) => {
                    const due = getCustomerDueAmount(c);
                    const rem = getExpiryRemainingLabel(c.expDate, referenceDate);
                    const paid = isCustomerPaid(c, referenceDate);
                    const paymentAgo = paid
                      ? getCustomerPaymentAgoLabel(c, referenceDate, receipts)
                      : null;
                    const rowPaidAmount =
                      kpiFilter === 'received'
                        ? runningMonthBreakdown.customerAmounts.get(c.custId.trim().toLowerCase()) ??
                          c.netBill
                        : c.netBill;
                    const newConnDays = getNewConnectionRemainingDays(c, referenceDate);
                    const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(
                      c,
                      pons,
                      areas
                    );
                    return (
                      <tr
                        key={c.id}
                        className="hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.02]"
                      >
                        <td className="py-3 px-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="font-semibold text-slate-900 dark:text-white">{c.name}</p>
                            {newConnDays !== null && (
                              <span
                                title={`${NEW_CONNECTION_TAG_LABEL} · আরও ${toBengaliDigits(newConnDays)} দিন`}
                                className="inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300 whitespace-nowrap"
                              >
                                {NEW_CONNECTION_TAG_LABEL}
                              </span>
                            )}
                          </div>
                          {c.pppoeUsername && (
                            <p className="font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                              {c.pppoeUsername}
                            </p>
                          )}
                          <p className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                            ID: {c.custId}
                          </p>
                          {(ponName || areaName || tjLabel) && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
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
                        <td className="py-3 px-4 font-mono-num text-slate-700 dark:text-slate-300">
                          {c.mobile}
                        </td>
                        <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                          {c.packageName}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num font-semibold text-slate-900 dark:text-white">
                          {formatTaka(rowPaidAmount)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num font-bold">
                          {due > 0 ? (
                            <span className="text-rose-600 dark:text-rose-400">
                              -{formatTaka(due)}
                            </span>
                          ) : paid ? (
                            <div>
                              <span className="text-emerald-700 dark:text-emerald-400">Paid</span>
                              {paymentAgo && (
                                <p className="text-[11px] font-semibold text-teal-700 dark:text-teal-400 font-sans">
                                  {paymentAgo.bengali}
                                </p>
                              )}
                            </div>
                          ) : (
                            <span className="text-rose-600 dark:text-rose-400">Expired</span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                            {formatLongDate(c.expDate)}
                          </p>
                          <p
                            className={`text-[11px] font-semibold ${
                              rem.isExpired
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {rem.short}
                          </p>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center justify-end gap-1.5">
                            <a
                              href={`tel:${sanitizePhoneForTel(c.mobile)}`}
                              aria-label={`Call ${c.name}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Phone className="h-3.5 w-3.5" />
                            </a>
                            <button
                              type="button"
                              onClick={() => openReminderForCustomer(c)}
                              aria-label={`WhatsApp ${c.name}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25"
                            >
                              <MessageCircle className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              {kpiFilter === 'received' && kpiFilteredCustomers.length > 0 && (
                <tfoot>
                  <tr className="border-t border-emerald-500/30 bg-emerald-500/[0.08] text-xs font-extrabold text-slate-900 dark:text-white">
                    <td colSpan={3} className="py-3 px-4">
                      Total ({kpiFilteredCustomers.length} Paid in {runningMonthLabel})
                    </td>
                    <td className="py-3 px-4 text-right font-mono-num text-emerald-700 dark:text-emerald-300">
                      {formatTaka(metrics.receivedGrossMoney)}
                    </td>
                    <td colSpan={3} className="py-3 px-4 text-right font-mono-num text-emerald-700 dark:text-emerald-300">
                      My Revenue (50%): {formatTaka(metrics.receivedMoney)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </section>
      )}

      {/* Upcoming List (সকল আপকামিং মেয়াদ ও বকেয়া গ্রাহক) */}
      <section className="glass-panel rounded-2xl overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 sm:px-5 py-4 border-b border-slate-200/70 dark:border-slate-800">
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                Upcoming — 3 Days ({upcomingExpiryCustomers.length})
              </h2>
              <button
                type="button"
                onClick={() => onNavigateDueBucket('all')}
                className="sm:hidden inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0"
              >
                Due Alert
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              <span className="sm:hidden">মেয়াদোত্তীর্ণ ও আগামী ৩ দিনের গ্রাহক</span>
              <span className="hidden sm:inline">মেয়াদোত্তীর্ণ ও আগামী ৩ দিনের আপকামিং গ্রাহক · Direct Call &amp; WhatsApp</span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateDueBucket('all')}
            className="hidden sm:inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0"
          >
            Open Due Alert & Bulk Messages
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Native Mobile App Cards (< md) */}
        <div className="md:hidden divide-y divide-slate-200/70 dark:divide-slate-800/80">
          {upcomingExpiryCustomers.length === 0 ? (
            <p className="py-10 px-4 text-center text-sm text-slate-500 dark:text-slate-400">
              All customers are up to date — no upcoming expiries.
            </p>
          ) : (
            upcomingExpiryCustomers.map((c) => {
              const cat = getExpiryCategory(c.expDate, referenceDate);
              const rem = getExpiryRemainingLabel(c.expDate, referenceDate);
              const due = getCustomerDueAmount(c);
              const isExpired = cat === 'expired';
              const newConnDays = getNewConnectionRemainingDays(c, referenceDate);
              const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(c, pons, areas);
              return (
                <div
                  key={c.id}
                  className={`p-4 space-y-3 ${
                    isExpired ? 'bg-rose-500/[0.08] dark:bg-rose-500/[0.12]' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <p
                          className={`font-extrabold text-sm truncate ${
                            isExpired
                              ? 'text-rose-700 dark:text-rose-300'
                              : 'text-slate-900 dark:text-white'
                          }`}
                        >
                          {c.name}
                        </p>
                        {newConnDays !== null && (
                          <span
                            title={`${NEW_CONNECTION_TAG_LABEL} · আরও ${toBengaliDigits(newConnDays)} দিন`}
                            className="inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300 shrink-0 whitespace-nowrap"
                          >
                            {NEW_CONNECTION_TAG_LABEL}
                          </span>
                        )}
                      </div>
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
                      <p className="font-mono-num text-sm font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                        {formatTaka(due > 0 ? due : c.netBill)}
                      </p>
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {due > 0 ? 'Due' : 'Net Bill'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs">
                    <span className="text-slate-600 dark:text-slate-300 font-medium whitespace-nowrap shrink-0">
                      Exp: {formatLongDate(c.expDate)}
                    </span>
                    <span
                      className={`font-bold truncate ${
                        isExpired
                          ? 'text-rose-600 dark:text-rose-400'
                          : cat === 'today'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-sky-700 dark:text-sky-400'
                      }`}
                    >
                      {rem.short} · {rem.bengali}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-0.5">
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
                      onClick={() => openReminderForCustomer(c)}
                      aria-label={`Send WhatsApp reminder to ${c.name}`}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600/15 text-emerald-800 dark:text-emerald-300 py-2 text-xs font-bold active:scale-95 transition-transform"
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

        {/* Desktop Table (>= md) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200/70 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400 bg-slate-900/[0.02] dark:bg-white/[0.02]">
                <th className="py-3 px-4">Customer</th>
                <th className="py-3 px-4">Mobile & Package</th>
                <th className="py-3 px-4 text-right">Bill / Due</th>
                <th className="py-3 px-4">Expiry & Remaining</th>
                <th className="py-3 px-4 text-right">Direct Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/80 text-sm">
              {upcomingExpiryCustomers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    All customers are up to date — no upcoming expiries.
                  </td>
                </tr>
              ) : (
                upcomingExpiryCustomers.map((c) => {
                  const cat = getExpiryCategory(c.expDate, referenceDate);
                  const rem = getExpiryRemainingLabel(c.expDate, referenceDate);
                  const due = getCustomerDueAmount(c);
                  const isExpired = cat === 'expired';
                  const newConnDays = getNewConnectionRemainingDays(c, referenceDate);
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
                          ? 'bg-rose-500/[0.07] dark:bg-rose-500/[0.11] hover:bg-rose-500/[0.11]'
                          : 'hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.02]'
                      }
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p
                            className={`font-bold ${
                              isExpired
                                ? 'text-rose-700 dark:text-rose-300'
                                : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {c.name}
                          </p>
                          {newConnDays !== null && (
                            <span
                              title={`${NEW_CONNECTION_TAG_LABEL} · আরও ${toBengaliDigits(newConnDays)} দিন`}
                              className="inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300 whitespace-nowrap"
                            >
                              {NEW_CONNECTION_TAG_LABEL}
                            </span>
                          )}
                        </div>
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
                        <p className="font-mono-num font-bold text-slate-900 dark:text-white">
                          {formatTaka(due > 0 ? due : c.netBill)}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {due > 0 ? 'Due' : 'Net Bill'}
                        </p>
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          {formatLongDate(c.expDate)}
                        </p>
                        <p
                          className={`text-xs font-bold mt-0.5 ${
                            isExpired
                              ? 'text-rose-600 dark:text-rose-400'
                              : cat === 'today'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-sky-700 dark:text-sky-400'
                          }`}
                        >
                          {rem.short} · {rem.bengali}
                        </p>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <a
                            href={`tel:${sanitizePhoneForTel(c.mobile)}`}
                            aria-label={`Call ${c.name}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap"
                          >
                            <Phone className="h-3.5 w-3.5" />
                            Call
                          </a>
                          <button
                            type="button"
                            onClick={() => openReminderForCustomer(c)}
                            aria-label={`Send WhatsApp reminder to ${c.name}`}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-800 dark:text-emerald-300 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap"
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
