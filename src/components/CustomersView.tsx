import {
  Activity,
  AlertCircle,
  Bell,
  BellOff,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  MessageCircle,
  Phone,
  Plus,
  Router,
  Search,
  SlidersHorizontal,
  Trash2,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AutoPushConfig,
  Customer,
  CustomerStatus,
  LinkDownAlertScope,
  MikrotikSession,
  PonArea,
  PonGroup,
  PonTjBox,
  RouterWebProtocol,
} from '../types/portal';
import {
  addDaysToISO,
  buildCustomerReminderMessage,
  DEFAULT_NEW_CONNECTION_DAYS,
  formatLongDate,
  formatTaka,
  getCustomerDueAmount,
  getCustomerPaymentAgoLabel,
  getDaysUntilExpiry,
  getNewConnectionRemainingDays,
  isCustomerPaid,
  isNewConnectionCustomer,
  NEW_CONNECTION_TAG_LABEL,
  sanitizePhoneForTel,
  sortCustomersByExpiryAsc,
  toBengaliDigits,
} from '../utils/billing';
import {
  buildCustomerRouterWebLink,
  classifyOpticalSignal,
  createMikrotikSessionIndex,
  findMatchingSessionForCustomer,
  formatCombinedBpsRate,
  formatDbm,
  getCustomerLiveAccountStatus,
  getCustomerLiveLinkState,
  getCustomerNetworkTelemetry,
  parseRouterWebEndpointInput,
  sanitizeRouterWebIp,
  sanitizeRouterWebPort,
  summarizeCustomerOnlineStats,
  type CustomerNetworkTelemetry,
} from '../utils/network';
import {
  clampOfflineNotifyDelaySec,
  formatOfflineDelayLabel,
  isCustomerNotificationEnabled,
  type NetworkNotificationPrefs,
} from '../utils/networkNotifications';
import {
  FIBER_CORE_COLORS,
  parseSplitterPortCount,
  resolveCoreColorInfo,
} from '../utils/networkTopology';
import {
  collectUniqueAreaOptions,
  collectUniqueTjOptions,
  formatTjLabel,
  getAreasForPon,
  getCustomerLocationTagParts,
  getTjsForPon,
  resolveCustomerPonId,
} from '../utils/pon';
import { RouterLoginModal } from './RouterLoginModal';
import type { WhatsAppModalPayload } from './WhatsAppModal';

interface CustomersViewProps {
  customers: Customer[];
  pons?: PonGroup[];
  areas?: PonArea[];
  tjBoxes?: PonTjBox[];
  mikrotikSessions?: MikrotikSession[];
  referenceDate: string;
  autoPushConfig?: AutoPushConfig;
  notifPrefs?: NetworkNotificationPrefs;
  isAdmin?: boolean;
  onUpdateAutoPushConfig?: (patch: Partial<AutoPushConfig>) => Promise<void>;
  onUpdateNotifPrefs?: (next: NetworkNotificationPrefs) => void;
  onOpenNotificationDrawer?: () => void;
  onCreateCustomer: (payload: {
    custId: string;
    name: string;
    mobile: string;
    packageName: string;
    netBill: number;
    balance: number;
    expDate: string;
    status: CustomerStatus;
    ponId?: string;
    area?: string;
    tjNumber?: string;
    splitterPort?: number | null;
    tjDistanceMeters?: number;
    manualPowerDbm?: number | null;
    fiberCoreColor?: string;
    linkDownSmsEnabled?: boolean;
    linkDownMuted?: boolean;
    pppoeUsername?: string;
    onuMac?: string;
    routerWebIp?: string | null;
    routerWebPort?: number | null;
    routerWebProtocol?: RouterWebProtocol | null;
    routerWebPassword?: string | null;
    lastPaymentDate?: string;
    isNewConnection?: boolean;
  }) => Promise<void>;
  onUpdateCustomer: (
    id: string,
    payload: {
      custId: string;
      name: string;
      mobile: string;
      packageName: string;
      netBill: number;
      balance: number;
      expDate: string;
      status: CustomerStatus;
      ponId?: string;
      area?: string;
      tjNumber?: string;
      splitterPort?: number | null;
      tjDistanceMeters?: number;
      manualPowerDbm?: number | null;
      fiberCoreColor?: string | null;
      linkDownSmsEnabled?: boolean;
      linkDownMuted?: boolean;
      pppoeUsername?: string;
      onuMac?: string;
      routerWebIp?: string | null;
      routerWebPort?: number | null;
      routerWebProtocol?: RouterWebProtocol | null;
      routerWebPassword?: string | null;
      lastPaymentDate?: string;
      isNewConnection?: boolean;
    }
  ) => Promise<void>;
  onToggleLinkDownAlert?: (
    id: string,
    payload: boolean | { enabled?: boolean; muted?: boolean }
  ) => Promise<void>;
  onDeleteCustomer: (id: string) => Promise<void>;
  onOpenWhatsApp: (payload: WhatsAppModalPayload) => void;
}

type StatusFilter =
  | 'all'
  | 'Online'
  | 'Offline'
  | 'New Connection'
  | 'Active'
  | 'Expiring Soon'
  | 'Expired'
  | 'Due'
  | 'LinkDownAlert';

const DELAY_PRESET_SECONDS: Array<{ sec: number; label: string }> = [
  { sec: 0, label: 'Instant' },
  { sec: 60, label: '1m' },
  { sec: 120, label: '2m' },
  { sec: 300, label: '5m' },
  { sec: 600, label: '10m' },
  { sec: 900, label: '15m' },
];

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function formatCompactDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return formatLongDate(isoDate);
  const year = m[1];
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (monthIdx < 0 || monthIdx > 11 || !Number.isInteger(day)) return formatLongDate(isoDate);
  return `${day} ${SHORT_MONTHS[monthIdx]} ${year}`;
}

function getStatusBadgeClass(effective: CustomerStatus | 'Expiring Soon'): string {
  if (effective === 'Expired') {
    return 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300';
  }
  if (effective === 'Expiring Soon') {
    return 'border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-300';
  }
  if (effective === 'Disabled') {
    return 'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400';
  }
  return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
}

function LoginRouterButton({
  customer,
  liveIp,
  onClick,
  compact = false,
}: {
  customer: Customer;
  liveIp?: string | null;
  onClick: (c: Customer) => void;
  compact?: boolean;
}) {
  const link = buildCustomerRouterWebLink({
    liveIp,
    customIp: customer.routerWebIp,
    port: customer.routerWebPort,
    protocol: customer.routerWebProtocol,
  });
  const isReady = Boolean(link);
  const isConfigured = Boolean(
    customer.routerWebPort !== undefined ||
      customer.routerWebPassword?.trim() ||
      customer.routerWebIp
  );

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick(customer);
      }}
      title={
        link
          ? `Login Router (${link.url}) — ক্লিক করে ওপেন বা সেটআপ করুন`
          : 'Login Router — Port ও Password সেটআপ করুন (IP অটো MikroTik থেকে আসবে)'
      }
      className={`inline-flex items-center whitespace-nowrap transition-all shrink-0 ${
        compact
          ? 'gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold'
          : 'gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold'
      } ${
        isReady
          ? 'border-sky-500/35 bg-sky-500/10 text-sky-800 dark:text-sky-200 hover:bg-sky-500/20 hover:border-sky-500/50 shadow-2xs'
          : 'border-slate-200/90 dark:border-slate-700 bg-white/80 dark:bg-slate-800/75 text-slate-600 dark:text-slate-300 hover:border-sky-400/60 hover:text-sky-700 dark:hover:text-sky-300'
      }`}
    >
      <Router
        className={`${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} shrink-0 ${
          isReady ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400'
        }`}
      />
      <span>Login Router</span>
      {isConfigured && (
        <span
          className={`h-1.5 w-1.5 rounded-full shrink-0 ${
            isReady ? 'bg-emerald-500' : 'bg-amber-500'
          }`}
          title="Router setup saved"
        />
      )}
    </button>
  );
}

interface StaticCustomerMeta {
  resolvedPonId: string | null;
  ponName: string | null;
  areaName: string | null;
  areaNorm: string;
  tjLabel: string | null;
  tjNorm: string;
  paid: boolean;
  paymentAgo: ReturnType<typeof getCustomerPaymentAgoLabel>;
  newConnDays: number | null;
  newConn: boolean;
  dueAmount: number;
  expDateFormatted: string;
  netBillFormatted: string;
  balanceAbsFormatted: string;
  balanceFormatted: string;
  newConnUntilFormatted: string;
  searchHaystack: string;
}

interface CustomerRowMeta extends StaticCustomerMeta {
  effective: CustomerStatus | 'Expiring Soon';
  live: ReturnType<typeof getCustomerLiveLinkState>;
  telemetry: CustomerNetworkTelemetry;
}

function useIsDesktopViewport(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 768px)').matches
      : true
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return isDesktop;
}

function getBellTitle(activeScope: LinkDownAlertScope, alertActive: boolean): string {
  if (activeScope === 'off') return 'গ্লোবাল অ্যালার্ট বন্ধ (উপর থেকে চালু করুন)';
  if (activeScope === 'specific') {
    return alertActive
      ? 'Link-Down Alert ON (ক্লিক করে বন্ধ করুন)'
      : 'Link-Down Alert OFF (ক্লিক করে চালু করুন)';
  }
  return alertActive
    ? 'নোটিফিকেশন ON (ক্লিক করে Mute করুন)'
    : 'নোটিফিকেশন Muted (ক্লিক করে চালু করুন)';
}

interface CustomerRowItemProps {
  customer: Customer;
  meta: CustomerRowMeta;
  activeScope: LinkDownAlertScope;
  alertActive: boolean;
  isConfirmDelete: boolean;
  hasToggleAlert: boolean;
  onToggleAlert: (c: Customer) => void;
  onWhatsApp: (c: Customer) => void;
  onEdit: (c: Customer) => void;
  onEditRouter: (c: Customer) => void;
  onRequestDelete: (id: string) => void;
  onConfirmDelete: (id: string) => Promise<void>;
}

const CustomerMobileCard = memo(function CustomerMobileCard({
  customer: c,
  meta,
  activeScope,
  alertActive,
  isConfirmDelete,
  hasToggleAlert,
  onToggleAlert,
  onWhatsApp,
  onEdit,
  onEditRouter,
  onRequestDelete,
  onConfirmDelete,
}: CustomerRowItemProps) {
  const {
    effective,
    live,
    telemetry,
    ponName,
    areaName,
    tjLabel,
    paid,
    paymentAgo,
    newConnDays,
    expDateFormatted,
    netBillFormatted,
    balanceAbsFormatted,
    newConnUntilFormatted,
  } = meta;
  const totalSpeed = formatCombinedBpsRate(telemetry.uploadRateBps, telemetry.downloadRateBps);
  const manualPowerDbm =
    c.manualPowerDbm !== undefined && c.manualPowerDbm !== null && Number.isFinite(c.manualPowerDbm)
      ? c.manualPowerDbm
      : null;
  const signal = classifyOpticalSignal(manualPowerDbm);
  const coreInfo = resolveCoreColorInfo(c.fiberCoreColor);

  return (
    <div className="p-4 space-y-3 hover:bg-slate-50/50 dark:hover:bg-white/[0.015] transition-colors">
      {/* Header: Live Dot + Name + ID + Billing Status Pill */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              title={live.state === 'online' ? 'Online' : 'Offline'}
              className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                live.state === 'online'
                  ? 'bg-emerald-500 ring-4 ring-emerald-500/20'
                  : live.state === 'offline'
                    ? 'bg-rose-500 ring-4 ring-rose-500/15'
                    : 'bg-slate-400'
              }`}
            />
            <p className="font-extrabold text-[14px] text-slate-900 dark:text-white truncate">
              {c.name}
            </p>
            <span className="rounded-md border border-slate-200/90 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/80 px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-slate-600 dark:text-slate-300 shrink-0">
              #{c.custId}
            </span>
            {newConnDays !== null && (
              <span
                title={`${NEW_CONNECTION_TAG_LABEL} · আরও ${toBengaliDigits(newConnDays)} দিন (${newConnUntilFormatted} পর্যন্ত)`}
                className="inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300 shrink-0 whitespace-nowrap"
              >
                {NEW_CONNECTION_TAG_LABEL}
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            {(telemetry.pppoeUsername || c.pppoeUsername) && (
              <span className="font-mono-num font-bold text-emerald-700 dark:text-emerald-400">
                {telemetry.pppoeUsername || c.pppoeUsername}
              </span>
            )}
            <span className="font-mono-num text-slate-500 dark:text-slate-400">{c.mobile}</span>
          </div>
        </div>

        <span
          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold shrink-0 whitespace-nowrap ${getStatusBadgeClass(
            effective
          )}`}
        >
          {effective}
        </span>
      </div>

      {/* Single-Line Live Status + Speed + Login Router */}
      <div className="flex items-center justify-between gap-1.5 text-[11px] overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-bold whitespace-nowrap shrink-0 ${
              live.state === 'online'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : live.state === 'offline'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800 text-slate-500'
            }`}
          >
            {live.state === 'online' ? (
              <Wifi className="h-3 w-3 shrink-0" />
            ) : (
              <WifiOff className="h-3 w-3 shrink-0" />
            )}
            {live.state === 'online'
              ? telemetry.uptime
                ? `Online · ${telemetry.uptime}`
                : 'Online'
              : telemetry.downtime
                ? `Offline · ${telemetry.downtime}`
                : 'Offline'}
          </span>

          {totalSpeed && live.state === 'online' && (
            <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/25 bg-sky-500/10 px-2 py-0.5 font-mono-num font-bold text-sky-700 dark:text-sky-300 whitespace-nowrap shrink-0">
              <Activity className="h-3 w-3 shrink-0" />
              {totalSpeed}
            </span>
          )}
        </div>

        <LoginRouterButton
          customer={c}
          liveIp={telemetry.ipAddress}
          onClick={onEditRouter}
          compact
        />
      </div>

      {/* Optional Fiber Power & PON/Area/TJ Tags */}
      {(manualPowerDbm !== null || ponName || areaName || tjLabel || coreInfo) && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {manualPowerDbm !== null && (
            <span
              className={`rounded-full border px-2 py-0.5 font-mono-num font-bold ${
                signal.level === 'good'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : signal.level === 'weak'
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              }`}
            >
              {formatDbm(manualPowerDbm)}
            </span>
          )}

          {(ponName || areaName || tjLabel || coreInfo) && (
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200/80 dark:border-slate-700 bg-white/70 dark:bg-slate-900/60 px-2 py-0.5 text-slate-600 dark:text-slate-300">
              {coreInfo && (
                <span
                  className="h-2 w-2 rounded-full border border-slate-400/50"
                  style={{ backgroundColor: coreInfo.hex }}
                />
              )}
              {[ponName, areaName, tjLabel].filter(Boolean).join(' · ') || coreInfo?.shortLabel}
            </span>
          )}
        </div>
      )}

      {/* Compact 3-Column Financial & Expiry Summary Strip */}
      <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-200/75 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/50 px-3 py-2">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-slate-500">
            Package
          </p>
          <p className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate mt-0.5">
            {c.packageName}
          </p>
        </div>
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-slate-500">
            Bill / Due
          </p>
          <p className="font-mono-num text-xs font-extrabold text-slate-900 dark:text-white mt-0.5 truncate">
            {netBillFormatted}{' '}
            <span
              className={
                c.balance < 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : paid
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-400'
              }
            >
              {c.balance < 0 ? `· Due ${balanceAbsFormatted}` : paid ? '· Paid' : ''}
            </span>
          </p>
        </div>
        <div className="min-w-0 text-right">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-slate-500">
            Expiry
          </p>
          <p className="font-mono-num text-xs font-bold text-slate-800 dark:text-slate-200 mt-0.5 truncate">
            {expDateFormatted}
          </p>
          {paymentAgo && (
            <p className="text-[10px] font-semibold text-teal-700 dark:text-teal-400 truncate">
              {paymentAgo.bengali}
            </p>
          )}
        </div>
      </div>

      {/* Uniform Action Footer */}
      <div className="flex items-center gap-2">
        {hasToggleAlert && (
          <button
            type="button"
            onClick={() => onToggleAlert(c)}
            aria-label={`Notification Alert ${c.name}`}
            title={getBellTitle(activeScope, alertActive)}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition-colors ${
              alertActive
                ? 'border-amber-400/80 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                : 'border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 text-slate-400'
            }`}
          >
            {alertActive ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
          </button>
        )}
        <a
          href={`tel:${sanitizePhoneForTel(c.mobile)}`}
          aria-label={`Call ${c.name}`}
          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-slate-300"
        >
          <Phone className="h-3.5 w-3.5" />
          Call
        </a>
        <button
          type="button"
          onClick={() => onWhatsApp(c)}
          aria-label={`WhatsApp ${c.name}`}
          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/12 py-2 text-xs font-bold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-500/20"
        >
          <MessageCircle className="h-3.5 w-3.5" />
          WhatsApp
        </button>
        <button
          type="button"
          onClick={() => onEdit(c)}
          aria-label={`Edit ${c.name}`}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:border-sky-400 hover:text-sky-700"
        >
          <Edit3 className="h-3.5 w-3.5" />
        </button>
        {isConfirmDelete ? (
          <button
            type="button"
            onClick={() => void onConfirmDelete(c.id)}
            className="rounded-xl bg-rose-600 hover:bg-rose-700 px-3 py-2 text-xs font-bold text-white shrink-0"
          >
            Confirm
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onRequestDelete(c.id)}
            aria-label={`Delete ${c.name}`}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rose-200/90 dark:border-rose-900/60 bg-rose-500/[0.06] text-rose-600 dark:text-rose-400 hover:bg-rose-500/15"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
});

const CustomerDesktopRow = memo(function CustomerDesktopRow({
  customer: c,
  meta,
  activeScope,
  alertActive,
  isConfirmDelete,
  hasToggleAlert,
  onToggleAlert,
  onWhatsApp,
  onEdit,
  onEditRouter,
  onRequestDelete,
  onConfirmDelete,
}: CustomerRowItemProps) {
  const {
    effective,
    live,
    telemetry,
    ponName,
    areaName,
    tjLabel,
    paid,
    paymentAgo,
    newConnDays,
    expDateFormatted,
    netBillFormatted,
    balanceAbsFormatted,
    balanceFormatted,
    newConnUntilFormatted,
  } = meta;

  const totalSpeed = formatCombinedBpsRate(telemetry.uploadRateBps, telemetry.downloadRateBps);
  const manualPowerDbm =
    c.manualPowerDbm !== undefined && c.manualPowerDbm !== null && Number.isFinite(c.manualPowerDbm)
      ? c.manualPowerDbm
      : null;
  const signal = classifyOpticalSignal(manualPowerDbm);
  const coreInfo = resolveCoreColorInfo(c.fiberCoreColor);
  const showProfileSub =
    Boolean(telemetry.profile) &&
    telemetry.profile?.trim().toLowerCase() !== c.packageName.trim().toLowerCase();

  return (
    <tr className="group hover:bg-emerald-500/[0.035] dark:hover:bg-white/[0.025] transition-colors align-middle">
      {/* 1. Customer Identity (Name, ID, PPPoE, Mobile, Location) */}
      <td className="py-3.5 pl-4 pr-3 min-w-[235px] max-w-[290px]">
        <div className="flex items-center gap-2 min-w-0">
          <span
            title={
              live.state === 'online'
                ? 'Online on MikroTik'
                : live.state === 'offline'
                  ? 'Offline on MikroTik'
                  : 'MikroTik sync pending'
            }
            className={`h-2.5 w-2.5 rounded-full shrink-0 ${
              live.state === 'online'
                ? 'bg-emerald-500 ring-4 ring-emerald-500/20'
                : live.state === 'offline'
                  ? 'bg-rose-500/90 ring-4 ring-rose-500/15'
                  : 'bg-slate-400'
            }`}
          />
          <p className="font-bold text-[13.5px] text-slate-900 dark:text-white truncate">
            {c.name}
          </p>
          <span className="rounded-md border border-slate-200/90 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/80 px-1.5 py-0.5 font-mono-num text-[10.5px] font-bold text-slate-600 dark:text-slate-300 shrink-0">
            #{c.custId}
          </span>
          {newConnDays !== null && (
            <span
              title={`${NEW_CONNECTION_TAG_LABEL} · আরও ${toBengaliDigits(newConnDays)} দিন (${newConnUntilFormatted} পর্যন্ত)`}
              className="inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300 whitespace-nowrap shrink-0"
            >
              {NEW_CONNECTION_TAG_LABEL}
            </span>
          )}
        </div>

        <div className="mt-1 pl-[18px] flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] leading-snug">
          {(telemetry.pppoeUsername || c.pppoeUsername) && (
            <span className="font-mono-num font-bold text-emerald-700 dark:text-emerald-400 truncate max-w-[140px]">
              {telemetry.pppoeUsername || c.pppoeUsername}
            </span>
          )}
          <span className="font-mono-num text-slate-500 dark:text-slate-400">{c.mobile}</span>
        </div>

        {(ponName || areaName || tjLabel || manualPowerDbm !== null || coreInfo) && (
          <div className="mt-1 pl-[18px] flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
            {ponName && (
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                {ponName}
              </span>
            )}
            {ponName && areaName ? <span>·</span> : null}
            {areaName && <span>{areaName}</span>}
            {(ponName || areaName) && tjLabel ? <span>·</span> : null}
            {tjLabel && (
              <span className="font-mono-num font-bold text-sky-700 dark:text-sky-400">
                {tjLabel}
              </span>
            )}
            {manualPowerDbm !== null && (
              <span
                className={`font-mono-num font-bold ${
                  signal.level === 'good'
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : signal.level === 'weak'
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {ponName || areaName || tjLabel ? '· ' : ''}
                {formatDbm(manualPowerDbm)}
              </span>
            )}
            {coreInfo && (
              <span className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
                <span
                  className="inline-block h-2 w-2 rounded-full border border-slate-400/60"
                  style={{ backgroundColor: coreInfo.hex }}
                />
                {coreInfo.shortLabel}
              </span>
            )}
          </div>
        )}
      </td>

      {/* 2. Live Status, Uptime/Downtime & Speed */}
      <td className="py-3.5 px-3 text-center whitespace-nowrap">
        <div className="flex flex-col items-center justify-center gap-1">
          {live.state === 'online' ? (
            <span
              aria-label="Online"
              title="Online on MikroTik"
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300"
            >
              <Wifi className="h-3 w-3 shrink-0" />
              Online
            </span>
          ) : live.state === 'offline' ? (
            <span
              aria-label="Offline"
              title="Offline on MikroTik"
              className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-bold text-rose-700 dark:text-rose-300"
            >
              <WifiOff className="h-3 w-3 shrink-0" />
              Offline
            </span>
          ) : (
            <span
              aria-label="Offline"
              title="MikroTik সিঙ্ক অপেক্ষমান"
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400"
            >
              <WifiOff className="h-3 w-3 shrink-0 opacity-75" />
              Pending
            </span>
          )}

          {live.state === 'online' && (telemetry.uptime || totalSpeed) ? (
            <div className="flex flex-col items-center text-[11px] font-mono-num leading-tight">
              {telemetry.uptime && (
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Up {telemetry.uptime}
                </span>
              )}
              {totalSpeed && (
                <span className="font-bold text-sky-700 dark:text-sky-300">{totalSpeed}</span>
              )}
            </div>
          ) : live.state === 'offline' && telemetry.downtime ? (
            <span className="text-[11px] font-mono-num font-semibold text-rose-600/90 dark:text-rose-400">
              Down {telemetry.downtime}
            </span>
          ) : null}
        </div>
      </td>

      {/* 3. Clean Single Login Router Sign */}
      <td className="py-3.5 px-3 text-center whitespace-nowrap">
        <div className="flex items-center justify-center">
          <LoginRouterButton
            customer={c}
            liveIp={telemetry.ipAddress}
            onClick={onEditRouter}
          />
        </div>
      </td>

      {/* 4. Package */}
      <td className="py-3.5 px-3 text-center max-w-[160px]">
        <p className="text-xs font-bold text-slate-800 dark:text-slate-200 leading-snug truncate">
          {c.packageName}
        </p>
        {showProfileSub && (
          <p className="text-[11px] font-medium text-indigo-600 dark:text-indigo-300 truncate mt-0.5">
            {telemetry.profile}
          </p>
        )}
      </td>

      {/* 5. Billing (Net Bill + Balance Pill) */}
      <td className="py-3.5 px-3 text-center whitespace-nowrap">
        <p className="font-mono-num text-[13px] font-extrabold text-slate-900 dark:text-white">
          {netBillFormatted}
        </p>
        <div className="mt-1 flex justify-center">
          {c.balance < 0 ? (
            <span className="inline-flex items-center rounded-md border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 font-mono-num text-[10.5px] font-bold text-rose-700 dark:text-rose-300">
              Due {balanceAbsFormatted}
            </span>
          ) : paid ? (
            <span className="inline-flex items-center rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 font-mono-num text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300">
              {c.balance > 0 ? `+${balanceFormatted} · Paid` : 'Paid · ৳ 0'}
            </span>
          ) : (
            <span className="font-mono-num text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              {balanceFormatted}
            </span>
          )}
        </div>
      </td>

      {/* 6. Expiry Date & Account Status Badge */}
      <td className="py-3.5 px-3 text-center whitespace-nowrap">
        <p className="font-mono-num text-xs font-bold text-slate-800 dark:text-slate-200">
          {expDateFormatted}
        </p>
        <div className="mt-1 flex items-center justify-center gap-1.5">
          <span
            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${getStatusBadgeClass(
              effective
            )}`}
          >
            {effective}
          </span>
        </div>
        {paymentAgo && (
          <p
            title={`Payment Date: ${paymentAgo.dateFormatted}`}
            className="text-[10.5px] font-semibold text-teal-700 dark:text-teal-400 mt-0.5"
          >
            {paymentAgo.bengali}
          </p>
        )}
      </td>

      {/* 7. Uniform Action Bar */}
      <td className="py-3.5 pl-3 pr-4 whitespace-nowrap">
        <div className="flex items-center justify-end gap-1.5">
          {hasToggleAlert && (
            <button
              type="button"
              onClick={() => onToggleAlert(c)}
              aria-label={`Notification Alert ${c.name}`}
              title={getBellTitle(activeScope, alertActive)}
              className={`flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                alertActive
                  ? 'border-amber-400/75 bg-amber-500/12 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
                  : 'border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/75 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {alertActive ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
            </button>
          )}
          <a
            href={`tel:${sanitizePhoneForTel(c.mobile)}`}
            aria-label={`Call ${c.name}`}
            title={`Call ${c.mobile}`}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/75 text-slate-600 dark:text-slate-300 hover:border-sky-400 hover:text-sky-700 dark:hover:text-sky-300 transition-colors"
          >
            <Phone className="h-3.5 w-3.5" />
          </a>
          <button
            type="button"
            onClick={() => onWhatsApp(c)}
            aria-label={`WhatsApp ${c.name}`}
            title={`WhatsApp ${c.name}`}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 transition-colors"
          >
            <MessageCircle className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onEdit(c)}
            aria-label={`Edit ${c.name}`}
            title={`Edit ${c.name}`}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/75 text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors"
          >
            <Edit3 className="h-3.5 w-3.5" />
          </button>
          {isConfirmDelete ? (
            <button
              type="button"
              onClick={() => void onConfirmDelete(c.id)}
              className="h-8 rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 text-[11px] font-bold text-white shadow-xs"
            >
              Confirm
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onRequestDelete(c.id)}
              aria-label={`Delete ${c.name}`}
              title={`Delete ${c.name}`}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200/90 dark:border-rose-900/60 bg-rose-500/[0.06] text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </td>
    </tr>
  );
});

export function CustomersView({
  customers,
  pons = [],
  areas = [],
  tjBoxes = [],
  mikrotikSessions = [],
  referenceDate,
  autoPushConfig,
  notifPrefs,
  isAdmin = false,
  onUpdateAutoPushConfig,
  onUpdateNotifPrefs,
  onOpenNotificationDrawer,
  onCreateCustomer,
  onUpdateCustomer,
  onToggleLinkDownAlert,
  onDeleteCustomer,
  onOpenWhatsApp,
}: CustomersViewProps) {
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [ponFilter, setPonFilter] = useState<string>('all');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [tjFilter, setTjFilter] = useState<string>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [routerModalCustId, setRouterModalCustId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [alertRulesOpen, setAlertRulesOpen] = useState(false);

  // Notification bar controls
  const activeScope: LinkDownAlertScope =
    autoPushConfig?.linkDownScope || notifPrefs?.linkDownScope || 'all';
  const activeDelaySec = clampOfflineNotifyDelaySec(
    autoPushConfig?.offlineNotifyDelaySec ?? notifPrefs?.offlineNotifyDelaySec ?? 0
  );
  const isDesktop = useIsDesktopViewport();
  const [customDelayMin, setCustomDelayMin] = useState(() =>
    String(Math.round(activeDelaySec / 60))
  );

  useEffect(() => {
    setCustomDelayMin(String(Math.round(activeDelaySec / 60)));
  }, [activeDelaySec]);

  // Form state
  const [custId, setCustId] = useState('');
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [packageName, setPackageName] = useState('50 Mbps');
  const [netBill, setNetBill] = useState('525');
  const [balance, setBalance] = useState('-525');
  const [expDate, setExpDate] = useState(referenceDate);
  const [status, setStatus] = useState<CustomerStatus>('Active');
  const [ponId, setPonId] = useState('');
  const [area, setArea] = useState('');
  const [tjNumber, setTjNumber] = useState('');
  const [splitterPort, setSplitterPort] = useState('');
  const [pppoeUsername, setPppoeUsername] = useState('');
  const [onuMac, setOnuMac] = useState('');
  const [routerWebIp, setRouterWebIp] = useState('');
  const [routerWebPort, setRouterWebPort] = useState('');
  const [routerWebProtocol, setRouterWebProtocol] = useState<RouterWebProtocol>('http');
  const [routerWebPassword, setRouterWebPassword] = useState('');
  const [showRouterPass, setShowRouterPass] = useState(false);
  const [manualPowerDbm, setManualPowerDbm] = useState('');
  const [fiberCoreColor, setFiberCoreColor] = useState('');
  const [linkDownSmsEnabled, setLinkDownSmsEnabled] = useState(false);
  const [linkDownMuted, setLinkDownMuted] = useState(false);
  const [isNewConnection, setIsNewConnection] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const routerSectionRef = useRef<HTMLDivElement | null>(null);
  const routerPortInputRef = useRef<HTMLInputElement | null>(null);

  const selectedModalPon = useMemo(
    () => pons.find((p) => p.id === ponId) || null,
    [pons, ponId]
  );

  const modalAreasByPon = useMemo(() => {
    return pons.map((p) => {
      const seen = new Map<string, string>();
      for (const a of getAreasForPon(areas, p.id)) {
        const clean = a.name.trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.set(clean.toLowerCase(), clean);
        }
      }
      for (const t of getTjsForPon(tjBoxes, p.id)) {
        const clean = String(t.area || '').trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.set(clean.toLowerCase(), clean);
        }
      }
      return {
        pon: p,
        areas: Array.from(seen.values()).sort((a, b) => a.localeCompare(b)),
      };
    });
  }, [areas, pons, tjBoxes]);

  const modalPonAreaNames = useMemo(() => {
    if (!ponId) return [];
    return modalAreasByPon.find((g) => g.pon.id === ponId)?.areas || [];
  }, [modalAreasByPon, ponId]);

  const modalPonTjs = useMemo(
    () => (ponId ? getTjsForPon(tjBoxes, ponId) : []),
    [tjBoxes, ponId]
  );

  const modalTjsByPon = useMemo(() => {
    return pons
      .map((p) => ({
        pon: p,
        tjs: getTjsForPon(tjBoxes, p.id),
      }))
      .filter((g) => g.tjs.length > 0);
  }, [pons, tjBoxes]);

  const selectedModalTjObj = useMemo(() => {
    const normTj = (formatTjLabel(tjNumber) || tjNumber).trim().toLowerCase();
    if (!normTj) return null;
    const pool = ponId ? modalPonTjs : tjBoxes;
    return (
      pool.find((t) => (formatTjLabel(t.name) || t.name).trim().toLowerCase() === normTj) || null
    );
  }, [modalPonTjs, ponId, tjBoxes, tjNumber]);

  const areaOptions = useMemo(
    () => collectUniqueAreaOptions({ areas, tjBoxes, customers, pons, ponId: ponFilter }),
    [areas, customers, ponFilter, pons, tjBoxes]
  );

  const tjOptions = useMemo(
    () => collectUniqueTjOptions({ tjBoxes, customers, areas, pons, ponId: ponFilter }),
    [areas, customers, ponFilter, pons, tjBoxes]
  );

  const sessionIndex = useMemo(
    () => createMikrotikSessionIndex(mikrotikSessions),
    [mikrotikSessions]
  );

  const onlineStats = useMemo(
    () => summarizeCustomerOnlineStats(customers, mikrotikSessions, sessionIndex),
    [customers, mikrotikSessions, sessionIndex]
  );

  // Pre-sort customers once when customer list changes (avoids sorting on every filter/keystroke)
  const sortedCustomers = useMemo(() => sortCustomersByExpiryAsc(customers), [customers]);

  // Static metadata (date/currency formatting, PON/Area/TJ tags, pre-built search haystack)
  // Decoupled from mikrotikSessions so live SSE ticks never redo expensive date/currency formatting!
  const staticCustomerMetaMap = useMemo(() => {
    const map = new Map<string, StaticCustomerMeta>();
    for (const c of sortedCustomers) {
      const resolvedPonId = resolveCustomerPonId(c, pons, areas, tjBoxes);
      const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(c, pons, areas);
      const paid = isCustomerPaid(c, referenceDate);
      const paymentAgo = paid ? getCustomerPaymentAgoLabel(c, referenceDate) : null;
      const newConnDays = getNewConnectionRemainingDays(c, referenceDate);
      const areaNorm = String(c.area || '').trim().toLowerCase();
      const tjNorm = (tjLabel || formatTjLabel(c.tjNumber) || '').toLowerCase();
      const searchHaystack = [
        c.custId,
        c.pppoeUsername || '',
        c.onuMac || '',
        c.name,
        c.mobile,
        c.packageName,
        c.area || '',
        ponName || '',
        c.tjNumber || '',
        tjLabel || '',
        c.routerWebIp || '',
        c.routerWebPort ? String(c.routerWebPort) : '',
      ]
        .join('\n')
        .toLowerCase();

      map.set(c.id, {
        resolvedPonId,
        ponName,
        areaName,
        areaNorm,
        tjLabel,
        tjNorm,
        paid,
        paymentAgo,
        newConnDays,
        newConn: newConnDays !== null,
        dueAmount: getCustomerDueAmount(c),
        expDateFormatted: formatCompactDate(c.expDate),
        netBillFormatted: formatTaka(c.netBill),
        balanceAbsFormatted: formatTaka(Math.abs(c.balance)),
        balanceFormatted: formatTaka(c.balance),
        newConnUntilFormatted:
          newConnDays !== null ? formatLongDate(c.newConnectionUntil || '') : '',
        searchHaystack,
      });
    }
    return map;
  }, [areas, pons, referenceDate, sortedCustomers, tjBoxes]);

  const { newConnectionCount, dueCount } = useMemo(() => {
    let newConn = 0;
    let due = 0;
    for (const meta of staticCustomerMetaMap.values()) {
      if (meta.newConn) newConn += 1;
      if (meta.dueAmount > 0) due += 1;
    }
    return { newConnectionCount: newConn, dueCount: due };
  }, [staticCustomerMetaMap]);

  const alertEnabledCount = useMemo(
    () => customers.filter((c) => isCustomerNotificationEnabled(activeScope, c)).length,
    [activeScope, customers]
  );

  function applyOfflineDelayChange(delaySec: number) {
    const clean = clampOfflineNotifyDelaySec(delaySec);
    if (isAdmin && onUpdateAutoPushConfig) {
      void onUpdateAutoPushConfig({ offlineNotifyDelaySec: clean }).catch(() => {});
    } else if (onUpdateNotifPrefs && notifPrefs) {
      onUpdateNotifPrefs({ ...notifPrefs, offlineNotifyDelaySec: clean });
    }
  }

  function applyScopeChange(scope: LinkDownAlertScope) {
    if (!isAdmin || !onUpdateAutoPushConfig) return;
    void onUpdateAutoPushConfig({
      linkDownScope: scope,
      notifyConnectionDown: scope !== 'off',
    }).catch(() => {});
  }

  const handleToggleSingleCustomerNotification = useCallback(
    (c: Customer) => {
      if (!onToggleLinkDownAlert) return;
      if (activeScope === 'specific') {
        void onToggleLinkDownAlert(c.id, {
          enabled: !Boolean(c.linkDownSmsEnabled),
        });
      } else {
        void onToggleLinkDownAlert(c.id, {
          muted: !Boolean(c.linkDownMuted),
        });
      }
    },
    [activeScope, onToggleLinkDownAlert]
  );

  const linkDownScopeForFilter = statusFilter === 'LinkDownAlert' ? activeScope : 'all';

  const filteredCustomers = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const areaFilterNorm = areaFilter.trim().toLowerCase();
    const tjFilterNorm = tjFilter.trim().toLowerCase();
    const needsLiveState = statusFilter === 'Online' || statusFilter === 'Offline';
    const needsEffectiveStatus =
      statusFilter !== 'all' &&
      statusFilter !== 'Online' &&
      statusFilter !== 'Offline' &&
      statusFilter !== 'Due' &&
      statusFilter !== 'LinkDownAlert' &&
      statusFilter !== 'New Connection';

    return sortedCustomers.filter((c) => {
      const meta = staticCustomerMetaMap.get(c.id);
      if (!meta) return false;
      if (statusFilter === 'Due' && meta.dueAmount <= 0) return false;
      if (
        statusFilter === 'LinkDownAlert' &&
        !isCustomerNotificationEnabled(linkDownScopeForFilter, c)
      ) {
        return false;
      }
      if (statusFilter === 'New Connection' && !meta.newConn) return false;
      if (ponFilter !== 'all') {
        if (ponFilter === 'unassigned') {
          if (meta.resolvedPonId !== null) return false;
        } else if (meta.resolvedPonId !== ponFilter) {
          return false;
        }
      }
      if (areaFilter !== 'all') {
        if (areaFilter === '__none__') {
          if (meta.areaNorm) return false;
        } else if (meta.areaNorm !== areaFilterNorm) {
          return false;
        }
      }
      if (tjFilter !== 'all') {
        if (tjFilter === '__none__') {
          if (meta.tjNorm) return false;
        } else if (meta.tjNorm !== tjFilterNorm) {
          return false;
        }
      }
      if (q && !meta.searchHaystack.includes(q)) return false;

      if (needsLiveState) {
        const live = getCustomerLiveLinkState(c, mikrotikSessions, sessionIndex);
        if (statusFilter === 'Online' && live.state !== 'online') return false;
        if (statusFilter === 'Offline' && live.state === 'online') return false;
      }
      if (needsEffectiveStatus) {
        const effective = getCustomerLiveAccountStatus(
          c,
          mikrotikSessions,
          referenceDate,
          sessionIndex
        );
        if (effective !== statusFilter) return false;
      }
      return true;
    });
  }, [
    areaFilter,
    deferredSearch,
    linkDownScopeForFilter,
    mikrotikSessions,
    ponFilter,
    referenceDate,
    sessionIndex,
    sortedCustomers,
    staticCustomerMetaMap,
    statusFilter,
    tjFilter,
  ]);

  // Reset pagination to page 1 when filters/search change
  useEffect(() => {
    setPage(1);
  }, [deferredSearch, statusFilter, ponFilter, areaFilter, tjFilter, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredCustomers.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageStartIdx = (safePage - 1) * pageSize;
  const visibleCustomers = useMemo(
    () => filteredCustomers.slice(pageStartIdx, pageStartIdx + pageSize),
    [filteredCustomers, pageSize, pageStartIdx]
  );

  // Compute live telemetry ONLY for currently visible page rows (~50 rows instead of entire database!)
  const visibleRowMetaMap = useMemo(() => {
    const map = new Map<string, CustomerRowMeta>();
    for (const c of visibleCustomers) {
      const base = staticCustomerMetaMap.get(c.id);
      if (!base) continue;
      map.set(c.id, {
        ...base,
        effective: getCustomerLiveAccountStatus(c, mikrotikSessions, referenceDate, sessionIndex),
        live: getCustomerLiveLinkState(c, mikrotikSessions, sessionIndex),
        telemetry: getCustomerNetworkTelemetry(c, mikrotikSessions, sessionIndex),
      });
    }
    return map;
  }, [mikrotikSessions, referenceDate, sessionIndex, staticCustomerMetaMap, visibleCustomers]);

  function openAddModal() {
    setEditing(null);
    setCustId('');
    setName('');
    setMobile('');
    setPackageName('50 Mbps');
    setNetBill('525');
    setBalance('-525');
    setExpDate(referenceDate);
    setStatus('Active');
    setPonId('');
    setArea('');
    setTjNumber('');
    setSplitterPort('');
    setPppoeUsername('');
    setOnuMac('');
    setRouterWebIp('');
    setRouterWebPort('');
    setRouterWebProtocol('http');
    setRouterWebPassword('');
    setShowRouterPass(false);
    setManualPowerDbm('');
    setFiberCoreColor('');
    setLinkDownSmsEnabled(false);
    setLinkDownMuted(false);
    setIsNewConnection(true);
    setFormError(null);
    setModalOpen(true);
  }

  const openEditModal = useCallback(
    (c: Customer) => {
      const resolvedPon = resolveCustomerPonId(c, pons, areas, tjBoxes) || '';
      const curArea = c.area || '';
      const curTj = formatTjLabel(c.tjNumber) || c.tjNumber || '';

      setEditing(c);
      setCustId(c.custId);
      setName(c.name);
      setMobile(c.mobile);
      setPackageName(c.packageName);
      setNetBill(String(c.netBill));
      setBalance(String(c.balance));
      setExpDate(c.expDate);
      setStatus(c.status);
      setPonId(resolvedPon);
      setArea(curArea);
      setTjNumber(curTj);
      setSplitterPort(
        c.splitterPort !== undefined && c.splitterPort !== null && Number.isInteger(c.splitterPort)
          ? String(c.splitterPort)
          : ''
      );
      setPppoeUsername(c.pppoeUsername || '');
      setOnuMac(c.onuMac || '');
      setRouterWebIp(c.routerWebIp || '');
      setRouterWebPort(
        c.routerWebPort !== undefined && c.routerWebPort !== null && Number.isInteger(c.routerWebPort)
          ? String(c.routerWebPort)
          : ''
      );
      setRouterWebProtocol(c.routerWebProtocol || 'http');
      setRouterWebPassword(c.routerWebPassword || '');
      setShowRouterPass(false);
      setManualPowerDbm(
        c.manualPowerDbm !== undefined && c.manualPowerDbm !== null && Number.isFinite(c.manualPowerDbm)
          ? String(c.manualPowerDbm)
          : ''
      );
      setFiberCoreColor(c.fiberCoreColor || '');
      setLinkDownSmsEnabled(Boolean(c.linkDownSmsEnabled));
      setLinkDownMuted(Boolean(c.linkDownMuted));
      setIsNewConnection(isNewConnectionCustomer(c, referenceDate));
      setFormError(null);
      setModalOpen(true);
    },
    [areas, pons, referenceDate, tjBoxes]
  );

  const openEditRouterModal = useCallback((c: Customer) => {
    setRouterModalCustId(c.id);
  }, []);

  const routerModalCustomer = useMemo(
    () => (routerModalCustId ? customers.find((c) => c.id === routerModalCustId) || null : null),
    [customers, routerModalCustId]
  );

  const routerModalSession = useMemo(
    () =>
      routerModalCustomer
        ? findMatchingSessionForCustomer(routerModalCustomer, mikrotikSessions, sessionIndex)
        : undefined,
    [mikrotikSessions, routerModalCustomer, sessionIndex]
  );

  const handleSaveRouterSetup = useCallback(
    async (
      c: Customer,
      patch: {
        routerWebIp: string | null;
        routerWebPort: number | null;
        routerWebProtocol: RouterWebProtocol | null;
        routerWebPassword: string | null;
      }
    ) => {
      await onUpdateCustomer(c.id, {
        custId: c.custId,
        name: c.name,
        mobile: c.mobile,
        packageName: c.packageName,
        netBill: c.netBill,
        balance: c.balance,
        expDate: c.expDate,
        status: c.status,
        ponId: c.ponId,
        area: c.area,
        tjNumber: c.tjNumber,
        splitterPort: c.splitterPort ?? null,
        manualPowerDbm: c.manualPowerDbm ?? null,
        fiberCoreColor: c.fiberCoreColor ?? null,
        linkDownSmsEnabled: c.linkDownSmsEnabled,
        linkDownMuted: c.linkDownMuted,
        pppoeUsername: c.pppoeUsername,
        onuMac: c.onuMac,
        routerWebIp: patch.routerWebIp,
        routerWebPort: patch.routerWebPort,
        routerWebProtocol: patch.routerWebProtocol,
        routerWebPassword: patch.routerWebPassword,
      });
    },
    [onUpdateCustomer]
  );

  const editingLiveIp = useMemo(() => {
    if (!editing) return undefined;
    return findMatchingSessionForCustomer(editing, mikrotikSessions, sessionIndex)?.ipAddress;
  }, [editing, mikrotikSessions, sessionIndex]);

  const modalRouterPreview = useMemo(
    () =>
      buildCustomerRouterWebLink({
        liveIp: editingLiveIp,
        customIp: routerWebIp,
        port: sanitizeRouterWebPort(routerWebPort),
        protocol: routerWebProtocol,
      }),
    [editingLiveIp, routerWebIp, routerWebPort, routerWebProtocol]
  );

  async function handleSaveCustomer(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const trimmedPower = manualPowerDbm.trim();
      const parsedPower = trimmedPower !== '' ? Number(trimmedPower) : null;
      const validPower = parsedPower !== null && Number.isFinite(parsedPower) ? parsedPower : null;
      const cleanCoreColor = fiberCoreColor.trim() || null;
      const parsedPort = splitterPort.trim() ? Number(splitterPort.trim()) : null;
      const validSplitterPort =
        parsedPort !== null && Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 32
          ? parsedPort
          : null;
      const cleanRouterWebIp = sanitizeRouterWebIp(routerWebIp) || null;
      const cleanRouterWebPort = sanitizeRouterWebPort(routerWebPort) ?? null;
      const cleanRouterWebPassword = routerWebPassword.trim().slice(0, 120) || null;
      const cleanRouterWebProtocol: RouterWebProtocol | null =
        routerWebProtocol === 'https' ||
        cleanRouterWebIp !== null ||
        cleanRouterWebPort !== null ||
        cleanRouterWebPassword !== null
          ? routerWebProtocol
          : null;

      if (editing) {
        const editPayload = {
          custId: custId.trim(),
          name: name.trim(),
          mobile: mobile.trim(),
          packageName: packageName.trim(),
          netBill: editing.netBill,
          balance: editing.balance,
          expDate: editing.expDate,
          status: editing.status,
          ponId: ponId.trim(),
          area: area.trim(),
          tjNumber: tjNumber.trim(),
          splitterPort: validSplitterPort,
          manualPowerDbm: validPower,
          fiberCoreColor: cleanCoreColor,
          linkDownSmsEnabled,
          linkDownMuted,
          pppoeUsername: pppoeUsername.trim(),
          onuMac: onuMac.trim(),
          routerWebIp: cleanRouterWebIp,
          routerWebPort: cleanRouterWebPort,
          routerWebProtocol: cleanRouterWebProtocol,
          routerWebPassword: cleanRouterWebPassword,
          isNewConnection,
        };
        await onUpdateCustomer(editing.id, editPayload);
      } else {
        const createPayload = {
          custId: custId.trim(),
          name: name.trim(),
          mobile: mobile.trim(),
          packageName: packageName.trim(),
          netBill: Number(netBill) || 0,
          balance: Number(balance) || 0,
          expDate,
          status,
          ponId: ponId.trim(),
          area: area.trim(),
          tjNumber: tjNumber.trim(),
          ...(validSplitterPort !== null ? { splitterPort: validSplitterPort } : {}),
          ...(validPower !== null ? { manualPowerDbm: validPower } : {}),
          ...(cleanCoreColor ? { fiberCoreColor: cleanCoreColor } : {}),
          ...(linkDownSmsEnabled ? { linkDownSmsEnabled } : {}),
          ...(linkDownMuted ? { linkDownMuted } : {}),
          ...(pppoeUsername.trim() ? { pppoeUsername: pppoeUsername.trim() } : {}),
          ...(onuMac.trim() ? { onuMac: onuMac.trim() } : {}),
          ...(cleanRouterWebIp ? { routerWebIp: cleanRouterWebIp } : {}),
          ...(cleanRouterWebPort !== null ? { routerWebPort: cleanRouterWebPort } : {}),
          ...(cleanRouterWebProtocol ? { routerWebProtocol: cleanRouterWebProtocol } : {}),
          ...(cleanRouterWebPassword ? { routerWebPassword: cleanRouterWebPassword } : {}),
          isNewConnection,
        };
        await onCreateCustomer(createPayload);
      }
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save customer.');
    } finally {
      setSaving(false);
    }
  }

  const handleWhatsApp = useCallback(
    (c: Customer) => {
      const isExpired = getDaysUntilExpiry(c.expDate, referenceDate) < 0;
      onOpenWhatsApp({
        title: isExpired ? `Expired Notice — ${c.name}` : `Due Reminder — ${c.name}`,
        subtitle: `ID: ${c.custId} · Mobile: ${c.mobile}`,
        recipientMobile: c.mobile,
        message: buildCustomerReminderMessage(c, referenceDate),
      });
    },
    [onOpenWhatsApp, referenceDate]
  );

  const handleRequestDelete = useCallback((id: string) => {
    setConfirmDeleteId(id);
  }, []);

  const handleConfirmDelete = useCallback(
    async (id: string) => {
      await onDeleteCustomer(id);
      setConfirmDeleteId(null);
    },
    [onDeleteCustomer]
  );

  const hasToggleAlert = Boolean(onToggleLinkDownAlert);
  const onlinePct =
    onlineStats.total > 0 ? Math.round((onlineStats.onlineCount / onlineStats.total) * 100) : 0;

  return (
    <div className="space-y-4">
      {/* Executive KPI Summary Strip (4 Clickable Metric Cards) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`glass-panel rounded-2xl p-3.5 text-left transition-all hover:shadow-md ${
            statusFilter === 'all'
              ? 'ring-2 ring-emerald-500/45 border-emerald-500/40'
              : 'hover:border-slate-300/80 dark:hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Customers
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900/[0.05] dark:bg-white/[0.06] text-slate-600 dark:text-slate-300">
              <Users className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="font-mono-num text-2xl font-extrabold text-slate-900 dark:text-white">
              {onlineStats.total}
            </span>
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
              Alert ON: {alertEnabledCount}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter((prev) => (prev === 'Online' ? 'all' : 'Online'))}
          className={`glass-panel rounded-2xl p-3.5 text-left transition-all hover:shadow-md ${
            statusFilter === 'Online'
              ? 'ring-2 ring-emerald-500 border-emerald-500/50 bg-emerald-500/[0.06]'
              : 'hover:border-emerald-400/50'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
              Online Now
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <Wifi className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="font-mono-num text-2xl font-extrabold text-emerald-700 dark:text-emerald-300">
              {onlineStats.onlineCount}
            </span>
            <span className="font-mono-num text-[11px] font-bold text-emerald-600/90 dark:text-emerald-400">
              {onlineStats.hasRouterData ? `${onlinePct}% live` : 'Syncing...'}
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-emerald-500/15 overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${onlineStats.hasRouterData ? onlinePct : 0}%` }}
            />
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter((prev) => (prev === 'Offline' ? 'all' : 'Offline'))}
          className={`glass-panel rounded-2xl p-3.5 text-left transition-all hover:shadow-md ${
            statusFilter === 'Offline'
              ? 'ring-2 ring-rose-500 border-rose-500/50 bg-rose-500/[0.06]'
              : 'hover:border-rose-400/50'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300">
              Offline
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-500/12 text-rose-600 dark:text-rose-400">
              <WifiOff className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="font-mono-num text-2xl font-extrabold text-rose-600 dark:text-rose-400">
              {onlineStats.offlineCount}
            </span>
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
              {onlineStats.hasRouterData ? 'Disconnected' : 'Waiting sync'}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter((prev) => (prev === 'Due' ? 'all' : 'Due'))}
          className={`glass-panel rounded-2xl p-3.5 text-left transition-all hover:shadow-md ${
            statusFilter === 'Due'
              ? 'ring-2 ring-amber-500 border-amber-500/50 bg-amber-500/[0.06]'
              : 'hover:border-amber-400/50'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
              Due Customers
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
              <AlertCircle className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="font-mono-num text-2xl font-extrabold text-amber-700 dark:text-amber-300">
              {dueCount}
            </span>
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
              New Conn: {newConnectionCount}
            </span>
          </div>
        </button>
      </section>

      {/* Unified Search, Filter & Collapsible Alert Rules Toolbar */}
      <section className="glass-panel rounded-2xl p-3.5 sm:p-4 space-y-3">
        {/* Primary Row: Search + PON/Area/TJ Filters + Alert Rules Toggle + Add Customer CTA */}
        <div className="flex flex-col lg:flex-row lg:items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="search"
              aria-label="Search customers"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, PPPoE, Name, Mobile, IP..."
              className="glass-input h-10 w-full rounded-xl pl-10 pr-9 text-sm text-slate-900 dark:text-white"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
            <select
              aria-label="Filter by PON group"
              value={ponFilter}
              onChange={(e) => {
                setPonFilter(e.target.value);
                setAreaFilter('all');
                setTjFilter('all');
              }}
              className="glass-input h-10 rounded-xl px-3 text-xs font-bold text-slate-800 dark:text-slate-200 shrink-0"
            >
              <option value="all">All PONs ({pons.length})</option>
              {pons.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="unassigned">Unassigned PON</option>
            </select>

            <select
              aria-label="Filter by Area"
              value={areaFilter}
              onChange={(e) => setAreaFilter(e.target.value)}
              className="glass-input h-10 rounded-xl px-3 text-xs font-bold text-slate-800 dark:text-slate-200 shrink-0"
            >
              <option value="all">All Areas ({areaOptions.length})</option>
              {areaOptions.map((ar) => (
                <option key={ar} value={ar}>
                  {ar}
                </option>
              ))}
              <option value="__none__">No Area Tagged</option>
            </select>

            {tjOptions.length > 0 && (
              <select
                aria-label="Filter by TJ"
                value={tjFilter}
                onChange={(e) => setTjFilter(e.target.value)}
                className="glass-input h-10 rounded-xl px-3 text-xs font-bold text-slate-800 dark:text-slate-200 shrink-0"
              >
                <option value="all">All TJs ({tjOptions.length})</option>
                {tjOptions.map((tj) => (
                  <option key={tj} value={tj}>
                    {tj}
                  </option>
                ))}
                <option value="__none__">No TJ Tagged</option>
              </select>
            )}

            <button
              type="button"
              onClick={() => setAlertRulesOpen((v) => !v)}
              aria-expanded={alertRulesOpen}
              title="Link-Down অ্যালার্ট স্কোপ এবং অফলাইন ডিলে সেট করুন"
              className={`h-10 inline-flex items-center gap-1.5 rounded-xl border px-3 text-xs font-bold whitespace-nowrap shrink-0 transition-colors ${
                alertRulesOpen
                  ? 'border-amber-500/50 bg-amber-500/12 text-amber-800 dark:text-amber-200'
                  : 'border-slate-200/90 dark:border-slate-700 bg-white/80 dark:bg-slate-900/60 text-slate-700 dark:text-slate-200 hover:border-amber-400/60'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                Alert:{' '}
                <strong className="font-extrabold">
                  {activeScope === 'all' ? 'All' : activeScope === 'specific' ? 'Specific' : 'Off'}
                </strong>
                {' · '}
                {activeDelaySec === 0 ? 'Instant' : `${Math.round(activeDelaySec / 60)}m`}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${alertRulesOpen ? 'rotate-180' : ''}`}
              />
            </button>

            <button
              type="button"
              onClick={openAddModal}
              className="h-10 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 text-xs sm:text-sm font-bold text-white shadow-sm whitespace-nowrap shrink-0 transition-colors"
            >
              <Plus className="h-4 w-4" />
              Add Customer
            </button>
          </div>
        </div>

        {/* Collapsible Alert Rules Drawer (Cleanly hidden unless opened) */}
        {alertRulesOpen && (
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.04] dark:bg-slate-900/65 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                  Link-Down Alert Scope:
                </span>
                {isAdmin && onUpdateAutoPushConfig ? (
                  <div
                    role="group"
                    aria-label="Notification target scope"
                    className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white/90 dark:bg-slate-800/80 p-0.5"
                  >
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'specific', label: 'Specific' },
                        { id: 'off', label: 'Off' },
                      ] as Array<{ id: LinkDownAlertScope; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => applyScopeChange(opt.id)}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold transition-colors ${
                          activeScope === opt.id
                            ? opt.id === 'off'
                              ? 'bg-slate-700 text-white'
                              : 'bg-amber-600 text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                    {activeScope === 'all' ? 'All' : activeScope === 'specific' ? 'Specific' : 'Off'}
                  </span>
                )}
              </div>

              {onOpenNotificationDrawer && (
                <button
                  type="button"
                  onClick={onOpenNotificationDrawer}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-emerald-500/50"
                >
                  <Bell className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  Full Alert Settings
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-300">
                <Clock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>অফ থাকলে নোটিফিকেশন:</span>
                <span className="font-mono-num font-extrabold text-emerald-700 dark:text-emerald-300">
                  {formatOfflineDelayLabel(activeDelaySec)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {DELAY_PRESET_SECONDS.map((opt) => {
                  const isSelected = activeDelaySec === opt.sec;
                  return (
                    <button
                      key={opt.sec}
                      type="button"
                      onClick={() => applyOfflineDelayChange(opt.sec)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                        isSelected
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white/90 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-emerald-400'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}

                <div className="flex items-center gap-1 ml-1">
                  <input
                    type="number"
                    min={0}
                    max={1440}
                    aria-label="Custom offline minutes"
                    value={customDelayMin}
                    onChange={(e) => setCustomDelayMin(e.target.value)}
                    className="glass-input w-14 rounded-lg px-2 py-1 text-[11px] font-mono-num text-center"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const mins = Math.max(0, Math.min(1440, Math.round(Number(customDelayMin) || 0)));
                      applyOfflineDelayChange(mins * 60);
                    }}
                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/12 hover:bg-emerald-500/20 px-2.5 py-1 text-[11px] font-bold text-emerald-800 dark:text-emerald-300 whitespace-nowrap"
                  >
                    মিনিট সেট
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Secondary Row: Clean Segmented Status Filter Pills */}
        <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-slate-200/70 dark:border-slate-800/80">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap">
            {(
              [
                'all',
                'Online',
                'Offline',
                'Due',
                'Active',
                'Expiring Soon',
                'Expired',
                'New Connection',
                'LinkDownAlert',
              ] as StatusFilter[]
            ).map((sf) => (
              <button
                key={sf}
                type="button"
                onClick={() => setStatusFilter(sf)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  statusFilter === sf
                    ? sf === 'Offline'
                      ? 'bg-rose-600 text-white shadow-xs'
                      : sf === 'New Connection'
                        ? 'bg-sky-600 text-white shadow-xs'
                        : sf === 'Due' || sf === 'LinkDownAlert'
                          ? 'bg-amber-600 text-white shadow-xs'
                          : 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-slate-900/[0.03] dark:bg-white/[0.04] text-slate-600 dark:text-slate-300 hover:bg-slate-900/[0.07] dark:hover:bg-white/[0.08]'
                }`}
              >
                {sf === 'Online' && <Wifi className="h-3 w-3" />}
                {sf === 'Offline' && <WifiOff className="h-3 w-3" />}
                {sf === 'all'
                  ? `All (${customers.length})`
                  : sf === 'Online'
                    ? `Online (${onlineStats.onlineCount})`
                    : sf === 'Offline'
                      ? `Offline (${onlineStats.offlineCount})`
                      : sf === 'Due'
                        ? `Due (${dueCount})`
                        : sf === 'New Connection'
                          ? `${NEW_CONNECTION_TAG_LABEL} (${newConnectionCount})`
                          : sf === 'LinkDownAlert'
                            ? `Alert ON (${alertEnabledCount})`
                            : sf}
              </button>
            ))}
          </div>

          <span className="hidden xl:inline-block text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 font-mono-num">
            {filteredCustomers.length} matching
          </span>
        </div>
      </section>

      {/* Customer Directory Cards (Mobile) & Organized 7-Column Table (Desktop) */}
      <section className="glass-panel rounded-2xl overflow-hidden">
        {!isDesktop ? (
          <div className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
            {filteredCustomers.length === 0 ? (
              <p className="py-10 px-4 text-center text-sm text-slate-500 dark:text-slate-400">
                No customers match your current filter.
              </p>
            ) : (
              visibleCustomers.map((c) => {
                const meta = visibleRowMetaMap.get(c.id);
                if (!meta) return null;
                return (
                  <CustomerMobileCard
                    key={c.id}
                    customer={c}
                    meta={meta}
                    activeScope={activeScope}
                    alertActive={isCustomerNotificationEnabled(activeScope, c)}
                    isConfirmDelete={confirmDeleteId === c.id}
                    hasToggleAlert={hasToggleAlert}
                    onToggleAlert={handleToggleSingleCustomerNotification}
                    onWhatsApp={handleWhatsApp}
                    onEdit={openEditModal}
                    onEditRouter={openEditRouterModal}
                    onRequestDelete={handleRequestDelete}
                    onConfirmDelete={handleConfirmDelete}
                  />
                );
              })
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-900/[0.025] dark:bg-white/[0.025]">
                  <th className="py-3 pl-4 pr-3 text-left">Customer</th>
                  <th className="py-3 px-3 text-center">Live &amp; Speed</th>
                  <th className="py-3 px-3 text-center">Router</th>
                  <th className="py-3 px-3 text-center">Package</th>
                  <th className="py-3 px-3 text-center">Billing</th>
                  <th className="py-3 px-3 text-center">Expiry &amp; Status</th>
                  <th className="py-3 pl-3 pr-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/65 dark:divide-slate-800/80 text-sm">
                {filteredCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-500 dark:text-slate-400">
                      No customers match your current filter.
                    </td>
                  </tr>
                ) : (
                  visibleCustomers.map((c) => {
                    const meta = visibleRowMetaMap.get(c.id);
                    if (!meta) return null;
                    return (
                      <CustomerDesktopRow
                        key={c.id}
                        customer={c}
                        meta={meta}
                        activeScope={activeScope}
                        alertActive={isCustomerNotificationEnabled(activeScope, c)}
                        isConfirmDelete={confirmDeleteId === c.id}
                        hasToggleAlert={hasToggleAlert}
                        onToggleAlert={handleToggleSingleCustomerNotification}
                        onWhatsApp={handleWhatsApp}
                        onEdit={openEditModal}
                        onEditRouter={openEditRouterModal}
                        onRequestDelete={handleRequestDelete}
                        onConfirmDelete={handleConfirmDelete}
                      />
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Fast Pagination Footer */}
        {filteredCustomers.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-xs">
            <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300 font-semibold">
              <span>
                Showing{' '}
                <strong className="font-mono-num text-slate-900 dark:text-white">
                  {pageStartIdx + 1}–{Math.min(pageStartIdx + pageSize, filteredCustomers.length)}
                </strong>{' '}
                of{' '}
                <strong className="font-mono-num text-slate-900 dark:text-white">
                  {filteredCustomers.length}
                </strong>
              </span>
              <select
                aria-label="Rows per page"
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value) || 50)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs font-bold text-slate-800 dark:text-slate-100"
              >
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
                <option value={200}>200 / page</option>
              </select>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 px-2.5 py-1.5 font-bold text-slate-700 dark:text-slate-200"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </button>
                <span className="font-mono-num px-2 font-extrabold text-slate-700 dark:text-slate-200">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 px-2.5 py-1.5 font-bold text-slate-700 dark:text-slate-200"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Add / Edit Customer Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="customer-form-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="glass-panel w-full max-w-xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 shrink-0">
              <h2
                id="customer-form-title"
                className="text-base font-extrabold text-slate-900 dark:text-white"
              >
                {editing ? `Edit Customer — ${editing.name}` : 'Add New Customer'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close customer form"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCustomer} className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label
                    htmlFor="cust-id-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Cust ID
                  </label>
                  <input
                    id="cust-id-input"
                    type="text"
                    value={custId}
                    onChange={(e) => setCustId(e.target.value)}
                    required
                    placeholder="15050"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cust-name-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Customer Name
                  </label>
                  <input
                    id="cust-name-input"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    placeholder="Customer Full Name"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cust-mobile-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Mobile
                  </label>
                  <input
                    id="cust-mobile-input"
                    type="tel"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    required
                    placeholder="017XXXXXXXX"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cust-pkg-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Package
                  </label>
                  <input
                    id="cust-pkg-input"
                    type="text"
                    value={packageName}
                    onChange={(e) => setPackageName(e.target.value)}
                    required
                    placeholder="50 Mbps"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                  />
                </div>
                {!editing && (
                  <>
                    <div>
                      <label
                        htmlFor="cust-bill-input"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Net Bill (৳)
                      </label>
                      <input
                        id="cust-bill-input"
                        type="number"
                        min={0}
                        value={netBill}
                        onChange={(e) => setNetBill(e.target.value)}
                        required
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="cust-bal-input"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Balance (negative = due, e.g. -525)
                      </label>
                      <input
                        id="cust-bal-input"
                        type="number"
                        value={balance}
                        onChange={(e) => setBalance(e.target.value)}
                        required
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="cust-exp-input"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Exp Date
                      </label>
                      <input
                        id="cust-exp-input"
                        type="date"
                        value={expDate}
                        onChange={(e) => setExpDate(e.target.value)}
                        required
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="cust-status-input"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Status
                      </label>
                      <select
                        id="cust-status-input"
                        value={status}
                        onChange={(e) => setStatus(e.target.value as CustomerStatus)}
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                      >
                        <option value="Active">Active</option>
                        <option value="Expired">Expired</option>
                        <option value="Disabled">Disabled</option>
                      </select>
                    </div>
                  </>
                )}

                <div>
                  <label
                    htmlFor="cust-pppoe-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    PPPoE Username (e.g. bakkar15000@sp · Optional)
                  </label>
                  <input
                    id="cust-pppoe-input"
                    type="text"
                    value={pppoeUsername}
                    onChange={(e) => setPppoeUsername(e.target.value)}
                    placeholder="bakkar15000@sp বা 15000"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cust-mac-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    ONU MAC (Auto via MikroTik MAC · Optional)
                  </label>
                  <input
                    id="cust-mac-input"
                    type="text"
                    value={onuMac}
                    onChange={(e) => setOnuMac(e.target.value)}
                    placeholder="AA:BB:CC:DD:EE:FF"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                  />
                </div>
                <div className="sm:col-span-2 rounded-lg bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-800/60 px-3 py-1.5 text-[11px] text-sky-900 dark:text-sky-200">
                  <strong>Auto Sync:</strong> Customer ID (যেমন <code>15000</code>) বা PPPoE ID (যেমন <code>bakkar15000@sp</code>) দিয়ে MikroTik থেকে Online/Offline, Uptime/Downtime, Remote Address এবং combined Network Speed অটো-সিঙ্ক হয়।
                </div>
              </div>

              <div
                ref={routerSectionRef}
                className="rounded-xl border border-sky-500/30 bg-sky-500/[0.05] p-3.5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Globe className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                    <p className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                      Router Web Login (Port · HTTP/HTTPS · Password)
                    </p>
                  </div>
                  {editingLiveIp && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono-num text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300">
                      Live IP: {editingLiveIp}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Protocol (HTTP / HTTPS)
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(['http', 'https'] as const).map((proto) => (
                        <button
                          key={proto}
                          type="button"
                          onClick={() => setRouterWebProtocol(proto)}
                          className={`rounded-xl border px-2.5 py-2 text-xs font-extrabold uppercase transition-colors ${
                            routerWebProtocol === proto
                              ? proto === 'https'
                                ? 'border-emerald-500 bg-emerald-600 text-white shadow-sm'
                                : 'border-sky-500 bg-sky-600 text-white shadow-sm'
                              : 'border-slate-300 dark:border-slate-700 bg-white/70 dark:bg-slate-900/60 text-slate-700 dark:text-slate-300 hover:border-sky-400'
                          }`}
                        >
                          {proto}://
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="cust-router-port-input"
                      className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Login Port (e.g. 2020)
                    </label>
                    <input
                      ref={routerPortInputRef}
                      id="cust-router-port-input"
                      type="text"
                      inputMode="numeric"
                      value={routerWebPort}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw.includes('://') || raw.includes('.')) {
                          const parsed = parseRouterWebEndpointInput(raw);
                          if (parsed.protocol) setRouterWebProtocol(parsed.protocol);
                          if (parsed.port !== undefined) setRouterWebPort(String(parsed.port));
                          if (parsed.ip && parsed.ip !== editingLiveIp) setRouterWebIp(parsed.ip);
                          return;
                        }
                        setRouterWebPort(raw.replace(/[^\d]/g, '').slice(0, 5));
                      }}
                      placeholder="2020 বা 8080"
                      className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="cust-router-pass-input"
                      className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Router Web Password
                    </label>
                    <div className="relative">
                      <input
                        id="cust-router-pass-input"
                        type={showRouterPass ? 'text' : 'password'}
                        value={routerWebPassword}
                        onChange={(e) => setRouterWebPassword(e.target.value)}
                        placeholder="e.g. S1234567"
                        autoComplete="off"
                        className="glass-input w-full rounded-xl pl-3 pr-9 py-2 text-sm font-mono-num"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRouterPass((v) => !v)}
                        aria-label={showRouterPass ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                      >
                        {showRouterPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
                    Quick Port:
                  </span>
                  {[
                    { p: '80', proto: 'http' as const },
                    { p: '443', proto: 'https' as const },
                    { p: '2020', proto: null },
                    { p: '8080', proto: 'http' as const },
                    { p: '8443', proto: 'https' as const },
                  ].map((preset) => (
                    <button
                      key={preset.p}
                      type="button"
                      onClick={() => {
                        setRouterWebPort(preset.p);
                        if (preset.proto) setRouterWebProtocol(preset.proto);
                      }}
                      className={`rounded-lg border px-2 py-0.5 font-mono-num text-[10.5px] font-bold transition-colors ${
                        routerWebPort === preset.p
                          ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                          : 'border-slate-300/80 dark:border-slate-700 bg-white/60 dark:bg-slate-900/50 text-slate-600 dark:text-slate-300 hover:border-sky-400'
                      }`}
                    >
                      :{preset.p}
                    </button>
                  ))}
                  {routerWebPort && (
                    <button
                      type="button"
                      onClick={() => setRouterWebPort('')}
                      className="rounded-lg border border-slate-300/80 dark:border-slate-700 px-2 py-0.5 text-[10.5px] font-bold text-slate-500 hover:text-rose-600"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="cust-router-ip-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Custom / Static Router IP (Optional — খালি রাখলে অটো MikroTik Live IP নিবে)
                  </label>
                  <input
                    id="cust-router-ip-input"
                    type="text"
                    value={routerWebIp}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw.includes('://') || /:\d{1,5}\/?$/.test(raw.trim())) {
                        const parsed = parseRouterWebEndpointInput(raw);
                        if (parsed.protocol) setRouterWebProtocol(parsed.protocol);
                        if (parsed.port !== undefined) setRouterWebPort(String(parsed.port));
                        if (parsed.ip) {
                          setRouterWebIp(parsed.ip);
                          return;
                        }
                      }
                      setRouterWebIp(raw);
                    }}
                    placeholder={
                      editingLiveIp
                        ? `Auto Live IP: ${editingLiveIp} (অথবা 172.19.112.194:2020 পেস্ট করুন)`
                        : 'e.g. 172.19.112.194 বা https://172.19.112.194:2020'
                    }
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                  />
                </div>

                {modalRouterPreview ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-white/80 dark:bg-slate-900/70 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <p className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                        Router Login Route ({modalRouterPreview.source === 'custom' ? 'Custom IP' : 'Live MikroTik IP'}):
                      </p>
                      <p className="font-mono-num font-extrabold text-sky-700 dark:text-sky-300 truncate">
                        {modalRouterPreview.url}
                      </p>
                      {routerWebPassword.trim() && (
                        <p className="inline-flex items-center gap-1 font-mono-num text-[11px] font-semibold text-amber-700 dark:text-amber-300 mt-0.5">
                          <KeyRound className="h-3 w-3" />
                          Pass: {showRouterPass ? routerWebPassword.trim() : '••••••••'}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <a
                        href={modalRouterPreview.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-600 hover:bg-sky-700 px-2.5 py-1.5 text-[11px] font-bold text-white"
                      >
                        Open Router
                        <ExternalLink className="h-3 w-3" />
                      </a>
                      <a
                        href={modalRouterPreview.alternateUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1.5 text-[11px] font-bold uppercase text-slate-700 dark:text-slate-200 hover:border-emerald-500"
                      >
                        {modalRouterPreview.alternateProtocol}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Port (যেমন <code>2020</code>) ও Password (যেমন <code>S1234567</code>) সেভ করে রাখলে MikroTik থেকে Live IP আসার সাথে সাথেই কাস্টমার লিস্টে ক্লিক করে সরাসরি রাউটারে ঢুকতে পারবেন।
                  </p>
                )}
              </div>

              {editing && (
                <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-900/50 px-3.5 py-2.5 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-700 dark:text-slate-300">
                      PPPoE Username (Excel):
                    </span>
                    <span className="font-mono-num font-bold text-emerald-700 dark:text-emerald-400">
                      {editing.pppoeUsername || 'এখনো নেই — Excel আপলোড করলে অটো আসবে'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono-num text-slate-600 dark:text-slate-400">
                    <span>
                      Bill: <strong className="text-slate-900 dark:text-white">{formatTaka(editing.netBill)}</strong>
                    </span>
                    <span>
                      Balance:{' '}
                      <strong
                        className={
                          editing.balance < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }
                      >
                        {formatTaka(editing.balance)}
                      </strong>
                    </span>
                    <span>
                      Exp: <strong className="text-slate-800 dark:text-slate-200">{formatLongDate(editing.expDate)}</strong>
                    </span>
                    <span>
                      Status: <strong className="text-slate-800 dark:text-slate-200">{editing.status}</strong>
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    বিল, মেয়াদ ও PPPoE Username আপনার Excel শিট (Username কলাম) থেকে অটো-আপডেট হয়।
                  </p>
                </div>
              )}

              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.04] p-3.5 space-y-3">
                <p className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                  PON · Area · TJ Box Assignment
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="cust-pon-select"
                      className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      PON Group
                    </label>
                    <select
                      id="cust-pon-select"
                      value={ponId}
                      onChange={(e) => {
                        const nextPon = e.target.value;
                        setPonId(nextPon);
                        if (nextPon) {
                          const nextAreas =
                            modalAreasByPon.find((g) => g.pon.id === nextPon)?.areas || [];
                          if (
                            area &&
                            !nextAreas.some(
                              (a) => a.trim().toLowerCase() === area.trim().toLowerCase()
                            )
                          ) {
                            setArea('');
                          }
                          const nextTjs = getTjsForPon(tjBoxes, nextPon);
                          const normTj = (formatTjLabel(tjNumber) || tjNumber).trim().toLowerCase();
                          if (
                            normTj &&
                            !nextTjs.some(
                              (t) =>
                                (formatTjLabel(t.name) || t.name).trim().toLowerCase() === normTj
                            )
                          ) {
                            setTjNumber('');
                          }
                        } else {
                          setArea('');
                          setTjNumber('');
                        }
                      }}
                      className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                    >
                      <option value="">-- Select PON --</option>
                      {pons.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="cust-area-select"
                      className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Area (inside PON)
                    </label>
                    {ponId ? (
                      <select
                        id="cust-area-select"
                        value={area}
                        onChange={(e) => {
                          const nextArea = e.target.value;
                          setArea(nextArea);
                          if (nextArea && selectedModalTjObj?.area) {
                            if (
                              selectedModalTjObj.area.trim().toLowerCase() !==
                              nextArea.trim().toLowerCase()
                            ) {
                              setTjNumber('');
                            }
                          }
                        }}
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                      >
                        <option value="">
                          {modalPonAreaNames.length > 0
                            ? `-- Select Area (${selectedModalPon?.name || 'PON'}) --`
                            : `-- No Area in ${selectedModalPon?.name || 'PON'} yet --`}
                        </option>
                        {modalPonAreaNames.map((aName) => (
                          <option key={aName} value={aName}>
                            {aName}
                          </option>
                        ))}
                        {area &&
                          !modalPonAreaNames.some(
                            (aName) => aName.trim().toLowerCase() === area.trim().toLowerCase()
                          ) && (
                            <option value={area}>{area} (Saved)</option>
                          )}
                      </select>
                    ) : (
                      <select
                        id="cust-area-select"
                        value={area ? `__saved__:::${area}` : ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (!val) {
                            setArea('');
                            return;
                          }
                          const sepIdx = val.indexOf(':::');
                          if (sepIdx !== -1) {
                            const pickedPon = val.slice(0, sepIdx);
                            const pickedArea = val.slice(sepIdx + 3);
                            if (pickedPon !== '__saved__') {
                              setPonId(pickedPon);
                            }
                            setArea(pickedArea);
                            setTjNumber('');
                          }
                        }}
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                      >
                        <option value="">
                          {modalAreasByPon.some((g) => g.areas.length > 0)
                            ? '-- Select PON or Area --'
                            : '-- প্রথমে PON পেজে Area যোগ করুন --'}
                        </option>
                        {modalAreasByPon
                          .filter((g) => g.areas.length > 0)
                          .map((g) => (
                            <optgroup key={g.pon.id} label={g.pon.name}>
                              {g.areas.map((aName) => (
                                <option key={`${g.pon.id}-${aName}`} value={`${g.pon.id}:::${aName}`}>
                                  {aName} ({g.pon.name})
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        {area && (
                          <option value={`__saved__:::${area}`}>{area} (Saved)</option>
                        )}
                      </select>
                    )}
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="cust-tj-select"
                      className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      TJ Box (inside PON)
                    </label>
                    <select
                      id="cust-tj-select"
                      value={
                        selectedModalTjObj
                          ? selectedModalTjObj.id
                          : tjNumber.trim()
                            ? `__legacy__:${tjNumber.trim()}`
                            : ''
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        if (!val) {
                          setTjNumber('');
                          return;
                        }
                        if (val.startsWith('__legacy__:')) {
                          setTjNumber(val.slice('__legacy__:'.length));
                          return;
                        }
                        const chosen = tjBoxes.find((t) => t.id === val);
                        if (chosen) {
                          setPonId(chosen.ponId);
                          setTjNumber(chosen.name);
                          if (chosen.area) {
                            setArea(chosen.area);
                          }
                        }
                      }}
                      className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                    >
                      <option value="">
                        {ponId
                          ? modalPonTjs.length > 0
                            ? `-- Select TJ (${selectedModalPon?.name || 'PON'}) --`
                            : `-- No TJ in ${selectedModalPon?.name || 'PON'} yet --`
                          : modalTjsByPon.length > 0
                            ? '-- Select TJ (by PON) --'
                            : '-- প্রথমে PON পেজে TJ যোগ করুন --'}
                      </option>

                      {ponId
                        ? (() => {
                            const areaNorm = area.trim().toLowerCase();
                            const matchingAreaTjs = areaNorm
                              ? modalPonTjs.filter(
                                  (t) => String(t.area || '').trim().toLowerCase() === areaNorm
                                )
                              : [];
                            const otherPonTjs = areaNorm
                              ? modalPonTjs.filter(
                                  (t) => String(t.area || '').trim().toLowerCase() !== areaNorm
                                )
                              : modalPonTjs;

                            if (matchingAreaTjs.length > 0 && otherPonTjs.length > 0) {
                              return (
                                <>
                                  <optgroup label={`TJs in ${area}`}>
                                    {matchingAreaTjs.map((t) => (
                                      <option key={t.id} value={t.id}>
                                        {t.name}
                                        {t.splitterRatio ? ` (${t.splitterRatio})` : ''}
                                      </option>
                                    ))}
                                  </optgroup>
                                  <optgroup label={`Other TJs in ${selectedModalPon?.name || 'PON'}`}>
                                    {otherPonTjs.map((t) => (
                                      <option key={t.id} value={t.id}>
                                        {t.name}
                                        {t.area ? ` · ${t.area}` : ''}
                                        {t.splitterRatio ? ` (${t.splitterRatio})` : ''}
                                      </option>
                                    ))}
                                  </optgroup>
                                </>
                              );
                            }

                            const list = matchingAreaTjs.length > 0 ? matchingAreaTjs : modalPonTjs;
                            return list.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                                {t.area ? ` · ${t.area}` : ''}
                                {t.splitterRatio ? ` (${t.splitterRatio})` : ''}
                              </option>
                            ));
                          })()
                        : modalTjsByPon.map((g) => (
                            <optgroup key={g.pon.id} label={g.pon.name}>
                              {g.tjs.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name}
                                  {t.area ? ` · ${t.area}` : ''}
                                  {t.splitterRatio ? ` (${t.splitterRatio})` : ''}
                                </option>
                              ))}
                            </optgroup>
                          ))}

                      {!selectedModalTjObj && tjNumber.trim() && (
                        <option value={`__legacy__:${tjNumber.trim()}`}>
                          {formatTjLabel(tjNumber) || tjNumber} (Saved)
                        </option>
                      )}
                    </select>
                  </div>

                  {(() => {
                    const modalRatio =
                      selectedModalTjObj?.splitterRatio ||
                      (!tjNumber.trim() ? selectedModalPon?.splitterRatio : undefined);
                    const modalPorts = parseSplitterPortCount(modalRatio);
                    if (!modalPorts) return null;
                    return (
                      <div className="sm:col-span-2">
                        <label
                          htmlFor="cust-splitter-port-select"
                          className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Splitter Output Port ({modalRatio})
                        </label>
                        <select
                          id="cust-splitter-port-select"
                          value={splitterPort}
                          onChange={(e) => setSplitterPort(e.target.value)}
                          className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                        >
                          <option value="">Auto Next Free Port</option>
                          {Array.from({ length: modalPorts }, (_, idx) => idx + 1).map((pNum) => (
                            <option key={pNum} value={String(pNum)}>
                              Port {pNum}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })()}
                </div>
              </div>

              <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/[0.04] p-3.5 space-y-3">
                <p className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                  Fiber Power, Core Color &amp; Link-Down Alert
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="cust-power-input"
                      className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Manual Optical Power (dBm)
                    </label>
                    <input
                      id="cust-power-input"
                      type="number"
                      step="0.01"
                      value={manualPowerDbm}
                      onChange={(e) => setManualPowerDbm(e.target.value)}
                      placeholder="e.g. -19.50"
                      className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cust-core-select"
                      className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Fiber Core Color
                    </label>
                    <div className="flex items-center gap-2">
                      <span
                        className="h-5 w-5 shrink-0 rounded-full border border-slate-300 dark:border-slate-600"
                        style={{
                          backgroundColor:
                            resolveCoreColorInfo(fiberCoreColor)?.hex || '#94a3b8',
                        }}
                      />
                      <select
                        id="cust-core-select"
                        value={fiberCoreColor}
                        onChange={(e) => setFiberCoreColor(e.target.value)}
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                      >
                        <option value="">-- Select Core Color --</option>
                        {FIBER_CORE_COLORS.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.shortLabel} · {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <label
                  htmlFor="cust-link-down-sms-checkbox"
                  className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] px-3 py-2.5 cursor-pointer"
                >
                  <input
                    id="cust-link-down-sms-checkbox"
                    type="checkbox"
                    checked={
                      activeScope === 'specific'
                        ? linkDownSmsEnabled
                        : !linkDownMuted
                    }
                    onChange={(e) => {
                      const nextOn = e.target.checked;
                      if (activeScope === 'specific') {
                        setLinkDownSmsEnabled(nextOn);
                        if (nextOn) setLinkDownMuted(false);
                      } else {
                        setLinkDownMuted(!nextOn);
                        if (nextOn) setLinkDownSmsEnabled(true);
                      }
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                  />
                  <div>
                    <span className="block text-xs font-bold text-slate-900 dark:text-white">
                      Individual Link-Down Notification &amp; SMS ON
                    </span>
                    <span className="block text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                      এই কাস্টমারের লাইন অফ হলে নোটিফিকেশন/SMS আসবে (আনচেক করলে শুধু এই কাস্টমারের অ্যালার্ট বন্ধ থাকবে)।
                    </span>
                  </div>
                </label>
              </div>

              <div className="rounded-xl border border-sky-500/30 bg-sky-500/[0.07] px-3.5 py-2.5">
                <label
                  htmlFor="cust-new-conn-checkbox"
                  className="flex items-start gap-2.5 cursor-pointer"
                >
                  <input
                    id="cust-new-conn-checkbox"
                    type="checkbox"
                    checked={isNewConnection}
                    onChange={(e) => setIsNewConnection(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <div>
                    <span className="block text-xs font-bold text-slate-900 dark:text-white">
                      {NEW_CONNECTION_TAG_LABEL} ট্যাগ (New Connection Tag — অটো {toBengaliDigits(DEFAULT_NEW_CONNECTION_DAYS)} দিন)
                    </span>
                    <span className="block text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                      {isNewConnection
                        ? `ট্যাগ সক্রিয় থাকবে ${formatLongDate(
                            editing?.newConnectionUntil && editing.newConnectionUntil >= referenceDate
                              ? editing.newConnectionUntil
                              : addDaysToISO(referenceDate, DEFAULT_NEW_CONNECTION_DAYS)
                          )} পর্যন্ত।`
                        : 'ট্যাগ বন্ধ রয়েছে।'}
                    </span>
                  </div>
                </label>
              </div>

              {formError && (
                <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {formError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-5 py-2 text-sm font-bold text-white"
                >
                  {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <RouterLoginModal
        customer={routerModalCustomer}
        liveIp={routerModalSession?.ipAddress}
        isOnline={Boolean(routerModalSession?.online)}
        onClose={() => setRouterModalCustId(null)}
        onSave={handleSaveRouterSetup}
      />
    </div>
  );
}
