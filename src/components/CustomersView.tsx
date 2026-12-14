import {
  Bell,
  BellOff,
  Clock,
  Edit3,
  MessageCircle,
  Phone,
  Plus,
  Search,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type {
  AutoPushConfig,
  Customer,
  CustomerStatus,
  LinkDownAlertScope,
  MikrotikSession,
  PonArea,
  PonGroup,
  PonTjBox,
  VsolOnuRecord,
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
  createMikrotikSessionIndex,
  getCustomerLiveAccountStatus,
  getCustomerLiveLinkState,
  getCustomerNetworkTelemetry,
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
import { CustomerTelemetryInline } from './CustomerTelemetryInline';
import type { WhatsAppModalPayload } from './WhatsAppModal';

interface CustomersViewProps {
  customers: Customer[];
  pons?: PonGroup[];
  areas?: PonArea[];
  tjBoxes?: PonTjBox[];
  mikrotikSessions?: MikrotikSession[];
  oltOnus?: VsolOnuRecord[];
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
    oltToTjMeters?: number;
    tjDistanceMeters?: number;
    manualPowerDbm?: number | null;
    fiberCoreColor?: string;
    linkDownSmsEnabled?: boolean;
    linkDownMuted?: boolean;
    pppoeUsername?: string;
    onuMac?: string;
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
      oltToTjMeters?: number;
      tjDistanceMeters?: number;
      manualPowerDbm?: number | null;
      fiberCoreColor?: string | null;
      linkDownSmsEnabled?: boolean;
      linkDownMuted?: boolean;
      pppoeUsername?: string;
      onuMac?: string;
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

export function CustomersView({
  customers,
  pons = [],
  areas = [],
  tjBoxes = [],
  mikrotikSessions = [],
  oltOnus = [],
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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [ponFilter, setPonFilter] = useState<string>('all');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [tjFilter, setTjFilter] = useState<string>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Notification bar controls
  const activeScope: LinkDownAlertScope =
    autoPushConfig?.linkDownScope || notifPrefs?.linkDownScope || 'all';
  const activeDelaySec = clampOfflineNotifyDelaySec(
    autoPushConfig?.offlineNotifyDelaySec ?? notifPrefs?.offlineNotifyDelaySec ?? 0
  );
  const [customDelayMin, setCustomDelayMin] = useState(() =>
    String(Math.round(activeDelaySec / 60))
  );
  const [savingNotifBar, setSavingNotifBar] = useState(false);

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
  const [manualPowerDbm, setManualPowerDbm] = useState('');
  const [fiberCoreColor, setFiberCoreColor] = useState('');
  const [linkDownSmsEnabled, setLinkDownSmsEnabled] = useState(false);
  const [linkDownMuted, setLinkDownMuted] = useState(false);
  const [isNewConnection, setIsNewConnection] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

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

  const customerRowMetaMap = useMemo(() => {
    const map = new Map<
      string,
      {
        effective: CustomerStatus | 'Expiring Soon';
        live: ReturnType<typeof getCustomerLiveLinkState>;
        telemetry: CustomerNetworkTelemetry;
        resolvedPonId: string | null;
        ponName: string | null;
        areaName: string | null;
        tjLabel: string | null;
        paid: boolean;
        paymentAgo: ReturnType<typeof getCustomerPaymentAgoLabel>;
        newConnDays: number | null;
        newConn: boolean;
        dueAmount: number;
      }
    >();
    for (const c of customers) {
      const effective = getCustomerLiveAccountStatus(
        c,
        mikrotikSessions,
        referenceDate,
        sessionIndex
      );
      const live = getCustomerLiveLinkState(c, mikrotikSessions, sessionIndex);
      const telemetry = getCustomerNetworkTelemetry(
        c,
        mikrotikSessions,
        oltOnus,
        sessionIndex
      );
      const resolvedPonId = resolveCustomerPonId(c, pons, areas, tjBoxes);
      const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(c, pons, areas);
      const paid = isCustomerPaid(c, referenceDate);
      const paymentAgo = paid ? getCustomerPaymentAgoLabel(c, referenceDate) : null;
      const newConnDays = getNewConnectionRemainingDays(c, referenceDate);
      map.set(c.id, {
        effective,
        live,
        telemetry,
        resolvedPonId,
        ponName,
        areaName,
        tjLabel,
        paid,
        paymentAgo,
        newConnDays,
        newConn: newConnDays !== null,
        dueAmount: getCustomerDueAmount(c),
      });
    }
    return map;
  }, [areas, customers, mikrotikSessions, oltOnus, pons, referenceDate, sessionIndex, tjBoxes]);

  const newConnectionCount = useMemo(
    () => customers.filter((c) => isNewConnectionCustomer(c, referenceDate)).length,
    [customers, referenceDate]
  );

  const alertEnabledCount = useMemo(
    () => customers.filter((c) => isCustomerNotificationEnabled(activeScope, c)).length,
    [activeScope, customers]
  );

  async function applyOfflineDelayChange(delaySec: number) {
    const clean = clampOfflineNotifyDelaySec(delaySec);
    if (isAdmin && onUpdateAutoPushConfig) {
      setSavingNotifBar(true);
      try {
        await onUpdateAutoPushConfig({ offlineNotifyDelaySec: clean });
      } finally {
        setSavingNotifBar(false);
      }
    } else if (onUpdateNotifPrefs && notifPrefs) {
      onUpdateNotifPrefs({ ...notifPrefs, offlineNotifyDelaySec: clean });
    }
  }

  async function applyScopeChange(scope: LinkDownAlertScope) {
    if (!isAdmin || !onUpdateAutoPushConfig) return;
    setSavingNotifBar(true);
    try {
      await onUpdateAutoPushConfig({
        linkDownScope: scope,
        notifyConnectionDown: scope !== 'off',
      });
    } finally {
      setSavingNotifBar(false);
    }
  }

  function handleToggleSingleCustomerNotification(c: Customer) {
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
  }

  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const areaFilterNorm = areaFilter.trim().toLowerCase();
    const tjFilterNorm = tjFilter.trim().toLowerCase();
    const matched = customers.filter((c) => {
      const meta = customerRowMetaMap.get(c.id);
      if (!meta) return false;
      const { effective, live, resolvedPonId, ponName, tjLabel, newConn, dueAmount } = meta;
      if (statusFilter === 'Online' && live.state !== 'online') return false;
      if (statusFilter === 'Offline' && live.state === 'online') return false;
      if (statusFilter === 'Due' && dueAmount <= 0) return false;
      if (
        statusFilter === 'LinkDownAlert' &&
        !isCustomerNotificationEnabled(activeScope, c)
      ) {
        return false;
      }
      if (statusFilter === 'New Connection' && !newConn) {
        return false;
      }
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'Online' &&
        statusFilter !== 'Offline' &&
        statusFilter !== 'Due' &&
        statusFilter !== 'LinkDownAlert' &&
        statusFilter !== 'New Connection' &&
        effective !== statusFilter
      ) {
        return false;
      }
      if (ponFilter !== 'all') {
        if (ponFilter === 'unassigned') {
          if (resolvedPonId !== null) return false;
        } else if (resolvedPonId !== ponFilter) {
          return false;
        }
      }
      if (areaFilter !== 'all') {
        const custAreaNorm = String(c.area || '').trim().toLowerCase();
        if (areaFilter === '__none__') {
          if (custAreaNorm) return false;
        } else if (custAreaNorm !== areaFilterNorm) {
          return false;
        }
      }
      if (tjFilter !== 'all') {
        const custTjNorm = (tjLabel || formatTjLabel(c.tjNumber) || '').toLowerCase();
        if (tjFilter === '__none__') {
          if (custTjNorm) return false;
        } else if (custTjNorm !== tjFilterNorm) {
          return false;
        }
      }
      if (!q) return true;
      return (
        c.custId.toLowerCase().includes(q) ||
        (c.pppoeUsername || '').toLowerCase().includes(q) ||
        (c.onuMac || '').toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.mobile.toLowerCase().includes(q) ||
        c.packageName.toLowerCase().includes(q) ||
        (c.area || '').toLowerCase().includes(q) ||
        (ponName || '').toLowerCase().includes(q) ||
        (c.tjNumber || '').toLowerCase().includes(q) ||
        (tjLabel || '').toLowerCase().includes(q)
      );
    });
    return sortCustomersByExpiryAsc(matched);
  }, [
    activeScope,
    areaFilter,
    customerRowMetaMap,
    customers,
    ponFilter,
    search,
    statusFilter,
    tjFilter,
  ]);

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
    setManualPowerDbm('');
    setFiberCoreColor('');
    setLinkDownSmsEnabled(false);
    setLinkDownMuted(false);
    setIsNewConnection(true);
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(c: Customer) {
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
  }

  async function handleSaveCustomer(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const matchedTjOltDist =
        selectedModalTjObj && selectedModalTjObj.oltToTjMeters !== undefined
          ? selectedModalTjObj.oltToTjMeters
          : undefined;

      const trimmedPower = manualPowerDbm.trim();
      const parsedPower = trimmedPower !== '' ? Number(trimmedPower) : null;
      const validPower = parsedPower !== null && Number.isFinite(parsedPower) ? parsedPower : null;
      const cleanCoreColor = fiberCoreColor.trim() || null;
      const parsedPort = splitterPort.trim() ? Number(splitterPort.trim()) : null;
      const validSplitterPort =
        parsedPort !== null && Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 32
          ? parsedPort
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
          ...(matchedTjOltDist !== undefined ? { oltToTjMeters: matchedTjOltDist } : {}),
          manualPowerDbm: validPower,
          fiberCoreColor: cleanCoreColor,
          linkDownSmsEnabled,
          linkDownMuted,
          pppoeUsername: pppoeUsername.trim(),
          onuMac: onuMac.trim(),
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
          ...(matchedTjOltDist !== undefined ? { oltToTjMeters: matchedTjOltDist } : {}),
          ...(validPower !== null ? { manualPowerDbm: validPower } : {}),
          ...(cleanCoreColor ? { fiberCoreColor: cleanCoreColor } : {}),
          ...(linkDownSmsEnabled ? { linkDownSmsEnabled } : {}),
          ...(linkDownMuted ? { linkDownMuted } : {}),
          ...(pppoeUsername.trim() ? { pppoeUsername: pppoeUsername.trim() } : {}),
          ...(onuMac.trim() ? { onuMac: onuMac.trim() } : {}),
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

  function handleWhatsApp(c: Customer) {
    const isExpired = getDaysUntilExpiry(c.expDate, referenceDate) < 0;
    onOpenWhatsApp({
      title: isExpired ? `Expired Notice — ${c.name}` : `Due Reminder — ${c.name}`,
      subtitle: `ID: ${c.custId} · Mobile: ${c.mobile}`,
      recipientMobile: c.mobile,
      message: buildCustomerReminderMessage(c, referenceDate),
    });
  }

  return (
    <div className="space-y-5">
      {/* Live Online/Offline Summary + Notification Control Bar + Search Toolbar */}
      <section className="glass-panel rounded-2xl p-4 sm:p-5 space-y-4">
        {/* Top Row: Live Status Counts (Left) + Global Alert Scope & Settings (Right) */}
        <div className="space-y-3 pb-4 border-b border-slate-200/70 dark:border-slate-800/80">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            {/* Live Online / Offline Counts (strictly Portal Customers) */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mr-1 whitespace-nowrap">
                লাইভ স্ট্যাটাস:
              </span>
              <span className="text-xs font-extrabold text-slate-800 dark:text-slate-200 tabular-nums whitespace-nowrap">
                Total {onlineStats.total}
              </span>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <button
                type="button"
                onClick={() =>
                  setStatusFilter((prev) => (prev === 'Online' ? 'all' : 'Online'))
                }
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-extrabold tabular-nums whitespace-nowrap transition-colors ${
                  statusFilter === 'Online'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300 border border-emerald-500/25 hover:bg-emerald-500/20'
                }`}
              >
                <Wifi className="h-3.5 w-3.5 shrink-0" />
                Online {onlineStats.onlineCount}
              </button>
              <button
                type="button"
                onClick={() =>
                  setStatusFilter((prev) => (prev === 'Offline' ? 'all' : 'Offline'))
                }
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-extrabold tabular-nums whitespace-nowrap transition-colors ${
                  statusFilter === 'Offline'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25 hover:bg-rose-500/20'
                }`}
              >
                <WifiOff className="h-3.5 w-3.5 shrink-0" />
                Offline {onlineStats.offlineCount}
              </button>
              {!onlineStats.hasRouterData && (
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  (MikroTik সিঙ্ক অপেক্ষমান)
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isAdmin && onUpdateAutoPushConfig ? (
                <div
                  role="group"
                  aria-label="Notification target scope"
                  className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/80 p-0.5"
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
                      disabled={savingNotifBar}
                      onClick={() => void applyScopeChange(opt.id)}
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
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  Alert: {activeScope === 'all' ? 'All' : activeScope === 'specific' ? 'Specific' : 'Off'}
                </span>
              )}

              {onOpenNotificationDrawer && (
                <button
                  type="button"
                  onClick={onOpenNotificationDrawer}
                  title="Open Notification & Alert Settings"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/85 dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-emerald-500/40 whitespace-nowrap"
                >
                  <Bell className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  Settings
                </button>
              )}
            </div>
          </div>

          {/* Notification Control Bar: Offline Delay Duration */}
          <div className="rounded-xl border border-slate-200/85 dark:border-slate-700/80 bg-white/60 dark:bg-slate-900/50 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-800 dark:text-slate-200">
              <Clock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>অফ থাকলে নোটিফিকেশন:</span>
              <span className="font-mono-num text-emerald-700 dark:text-emerald-300">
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
                    disabled={savingNotifBar}
                    onClick={() => void applyOfflineDelayChange(opt.sec)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      isSelected
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100/90 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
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
                  disabled={savingNotifBar}
                  onClick={() => {
                    const mins = Math.max(0, Math.min(1440, Math.round(Number(customDelayMin) || 0)));
                    void applyOfflineDelayChange(mins * 60);
                  }}
                  className="rounded-lg border border-emerald-500/40 bg-emerald-500/12 hover:bg-emerald-500/20 px-2.5 py-1 text-[11px] font-bold text-emerald-800 dark:text-emerald-300 whitespace-nowrap"
                >
                  মিনিট সেট
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Row 1: Wide Search + PON / Area / TJ Selects + Primary Add CTA */}
        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="search"
              aria-label="Search customers"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, PPPoE, Name, Mobile..."
              className="glass-input w-full rounded-xl pl-10 pr-9 py-2.5 text-sm text-slate-900 dark:text-white"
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
              className="glass-input rounded-xl px-3 py-2.5 text-xs font-bold text-slate-800 dark:text-slate-200 shrink-0"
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
              className="glass-input rounded-xl px-3 py-2.5 text-xs font-bold text-slate-800 dark:text-slate-200 shrink-0"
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
                className="glass-input rounded-xl px-3 py-2.5 text-xs font-bold text-slate-800 dark:text-slate-200 shrink-0"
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
              onClick={openAddModal}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              Add Customer
            </button>
          </div>
        </div>

        {/* Row 2: Dedicated Filter Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap pt-0.5">
          {(
            [
              'all',
              'Online',
              'Offline',
              'New Connection',
              'Active',
              'Expiring Soon',
              'Expired',
              'Due',
              'LinkDownAlert',
            ] as StatusFilter[]
          ).map((sf) => (
            <button
              key={sf}
              type="button"
              onClick={() => setStatusFilter(sf)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                statusFilter === sf
                  ? sf === 'Offline'
                    ? 'bg-rose-600 text-white'
                    : sf === 'New Connection'
                      ? 'bg-sky-600 text-white'
                      : sf === 'LinkDownAlert'
                        ? 'bg-amber-600 text-white'
                        : 'bg-emerald-600 text-white'
                  : 'bg-white/75 dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-emerald-500/40'
              }`}
            >
              {sf === 'Online' && <Wifi className="h-3.5 w-3.5" />}
              {sf === 'Offline' && <WifiOff className="h-3.5 w-3.5" />}
              {sf === 'all'
                ? `All (${customers.length})`
                : sf === 'Online'
                  ? `Online (${onlineStats.onlineCount})`
                  : sf === 'Offline'
                    ? `Offline (${onlineStats.offlineCount})`
                    : sf === 'New Connection'
                      ? `${NEW_CONNECTION_TAG_LABEL} (${newConnectionCount})`
                      : sf === 'LinkDownAlert'
                        ? `Alert ON (${alertEnabledCount})`
                        : sf}
            </button>
          ))}
        </div>
      </section>

      {/* Customer Directory Cards (Mobile) & Table (Desktop) */}
      <section className="glass-panel rounded-2xl overflow-hidden">
        <div className="md:hidden divide-y divide-slate-200/70 dark:divide-slate-800/80">
          {filteredCustomers.length === 0 ? (
            <p className="py-10 px-4 text-center text-sm text-slate-500 dark:text-slate-400">
              No customers match your current filter.
            </p>
          ) : (
            filteredCustomers.map((c) => {
              const meta = customerRowMetaMap.get(c.id)!;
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
              } = meta;
              const alertActive = isCustomerNotificationEnabled(activeScope, c);
              const isExpired = effective === 'Expired';
              const isExpiringSoon = effective === 'Expiring Soon';
              return (
                <div key={c.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span
                          aria-label={live.state === 'online' ? 'Online' : 'Offline'}
                          className={`inline-flex items-center gap-1 text-[11px] font-extrabold shrink-0 ${
                            live.state === 'online'
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : live.state === 'offline'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {live.state === 'online' ? (
                            <Wifi className="h-3.5 w-3.5" />
                          ) : (
                            <WifiOff className="h-3.5 w-3.5" />
                          )}
                          {live.state === 'online' ? 'Online' : 'Offline'}
                        </span>
                        <p className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                          {c.name}
                        </p>
                        {newConnDays !== null && (
                          <span
                            title={`${NEW_CONNECTION_TAG_LABEL} · আরও ${toBengaliDigits(newConnDays)} দিন (${formatLongDate(c.newConnectionUntil || '')} পর্যন্ত)`}
                            className="inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300 shrink-0 whitespace-nowrap"
                          >
                            {NEW_CONNECTION_TAG_LABEL}
                          </span>
                        )}
                      </div>
                      {c.pppoeUsername && (
                        <p className="font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400 truncate mt-0.5">
                          {c.pppoeUsername}
                        </p>
                      )}
                      <p className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 truncate">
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
                      <CustomerTelemetryInline
                        customer={c}
                        mikrotikSessions={mikrotikSessions}
                        oltOnus={oltOnus}
                        sessionIndex={sessionIndex}
                        precomputedTelemetry={telemetry}
                      />
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono-num text-sm font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                        {formatTaka(c.netBill)}
                      </p>
                      <p
                        className={`font-mono-num text-[11px] font-bold whitespace-nowrap ${
                          c.balance < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : paid
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {c.balance < 0
                          ? `Due ${formatTaka(Math.abs(c.balance))}`
                          : paid
                            ? 'Paid'
                            : 'Expired'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] sm:text-xs gap-2">
                    <span className="text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
                      Exp: {formatLongDate(c.expDate)}
                    </span>
                    <div className="text-right min-w-0">
                      <span
                        className={`font-bold whitespace-nowrap ${
                          isExpired
                            ? 'text-rose-600 dark:text-rose-400'
                            : isExpiringSoon
                              ? 'text-amber-700 dark:text-amber-400'
                              : effective === 'Disabled'
                                ? 'text-slate-500'
                                : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {effective}
                      </span>
                      {paymentAgo && (
                        <p className="text-[11px] font-semibold text-teal-700 dark:text-teal-400 truncate">
                          {paymentAgo.bengali}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pt-0.5">
                    {onToggleLinkDownAlert && (
                      <button
                        type="button"
                        onClick={() => handleToggleSingleCustomerNotification(c)}
                        aria-label={`Notification Alert ${c.name}`}
                        title={
                          activeScope === 'off'
                            ? 'গ্লোবাল অ্যালার্ট বন্ধ (উপর থেকে চালু করুন)'
                            : activeScope === 'specific'
                              ? alertActive
                                ? 'Link-Down Alert ON (ক্লিক করে বন্ধ করুন)'
                                : 'Link-Down Alert OFF (ক্লিক করে চালু করুন)'
                              : alertActive
                                ? 'নোটিফিকেশন ON (ক্লিক করে Mute করুন)'
                                : 'নোটিফিকেশন Muted (ক্লিক করে চালু করুন)'
                        }
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                          alertActive
                            ? 'border-amber-400 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'border-slate-300/80 dark:border-slate-700 text-slate-400'
                        }`}
                      >
                        {alertActive ? (
                          <Bell className="h-3.5 w-3.5" />
                        ) : (
                          <BellOff className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    <a
                      href={`tel:${sanitizePhoneForTel(c.mobile)}`}
                      aria-label={`Call ${c.name}`}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 py-2 text-xs font-bold text-slate-700 dark:text-slate-200"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      Call
                    </a>
                    <button
                      type="button"
                      onClick={() => handleWhatsApp(c)}
                      aria-label={`WhatsApp ${c.name}`}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded-xl bg-emerald-600/15 py-2 text-xs font-bold text-emerald-800 dark:text-emerald-300"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      WhatsApp
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(c)}
                      aria-label={`Edit ${c.name}`}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-300/80 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    {confirmDeleteId === c.id ? (
                      <button
                        type="button"
                        onClick={async () => {
                          await onDeleteCustomer(c.id);
                          setConfirmDeleteId(null);
                        }}
                        className="rounded-xl bg-rose-600 hover:bg-rose-700 px-2.5 py-2 text-xs font-bold text-white shrink-0"
                      >
                        Confirm
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(c.id)}
                        aria-label={`Delete ${c.name}`}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200/70 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-900/[0.02] dark:bg-white/[0.02]">
                <th className="py-3 px-2.5">Cust ID</th>
                <th className="py-3 px-2">Live</th>
                <th className="py-3 px-2.5">Customer · PPPoE ID</th>
                <th className="py-3 px-2">Mobile</th>
                <th className="py-3 px-2">Package</th>
                <th className="py-3 px-2 text-right">Net Bill</th>
                <th className="py-3 px-2 text-right">Balance</th>
                <th className="py-3 px-2">Exp Date</th>
                <th className="py-3 px-2">Status</th>
                <th className="py-3 px-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/80 text-sm">
              {filteredCustomers.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-slate-500 dark:text-slate-400">
                    No customers match your current filter.
                  </td>
                </tr>
              ) : (
                filteredCustomers.map((c) => {
                  const meta = customerRowMetaMap.get(c.id)!;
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
                  } = meta;
                  const alertActive = isCustomerNotificationEnabled(activeScope, c);
                  const isExpired = effective === 'Expired';
                  const isExpiringSoon = effective === 'Expiring Soon';
                  return (
                    <tr
                      key={c.id}
                      className="hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.02]"
                    >
                      <td className="py-3 px-2.5 font-mono-num text-xs font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {c.custId}
                      </td>
                      <td className="py-3 px-2 whitespace-nowrap">
                        {live.state === 'online' ? (
                          <span
                            aria-label="Online"
                            title="Online on MikroTik"
                            className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-300"
                          >
                            <Wifi className="h-3.5 w-3.5 shrink-0" />
                            Online
                          </span>
                        ) : live.state === 'offline' ? (
                          <span
                            aria-label="Offline"
                            title="Offline on MikroTik"
                            className="inline-flex items-center gap-1 text-xs font-bold text-rose-600 dark:text-rose-400"
                          >
                            <WifiOff className="h-3.5 w-3.5 shrink-0" />
                            Offline
                          </span>
                        ) : (
                          <span
                            aria-label="Offline"
                            title="MikroTik সিঙ্ক অপেক্ষমান"
                            className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400"
                          >
                            <WifiOff className="h-3.5 w-3.5 shrink-0 opacity-70" />
                            Offline
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-2.5 max-w-[215px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-bold text-[13px] text-slate-900 dark:text-white leading-snug">{c.name}</p>
                          {newConnDays !== null && (
                            <span
                              title={`${NEW_CONNECTION_TAG_LABEL} · আরও ${toBengaliDigits(newConnDays)} দিন (${formatLongDate(c.newConnectionUntil || '')} পর্যন্ত)`}
                              className="inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300 whitespace-nowrap"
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
                        {(ponName || areaName || tjLabel) && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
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
                        <CustomerTelemetryInline
                          customer={c}
                          mikrotikSessions={mikrotikSessions}
                          oltOnus={oltOnus}
                          sessionIndex={sessionIndex}
                          precomputedTelemetry={telemetry}
                        />
                      </td>
                      <td className="py-3 px-2 font-mono-num text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {c.mobile}
                      </td>
                      <td className="py-3 px-2 text-xs text-slate-700 dark:text-slate-300 max-w-[115px] leading-snug">
                        {c.packageName}
                      </td>
                      <td className="py-3 px-2 text-right font-mono-num text-xs font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                        {formatTaka(c.netBill)}
                      </td>
                      <td
                        className={`py-3 px-2 text-right font-mono-num text-xs font-bold whitespace-nowrap ${
                          c.balance < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : paid
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {c.balance < 0 ? (
                          <span>Due -{formatTaka(Math.abs(c.balance))}</span>
                        ) : paid ? (
                          <span>{formatTaka(c.balance)} · Paid</span>
                        ) : (
                          <span>{formatTaka(c.balance)}</span>
                        )}
                      </td>
                      <td className="py-3 px-2 text-xs text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {formatLongDate(c.expDate)}
                      </td>
                      <td className="py-3 px-2 whitespace-nowrap">
                        <span
                          className={`text-xs font-bold ${
                            isExpired
                              ? 'text-rose-600 dark:text-rose-400'
                              : isExpiringSoon
                                ? 'text-amber-700 dark:text-amber-400'
                                : effective === 'Disabled'
                                  ? 'text-slate-500'
                                  : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {effective}
                        </span>
                        {paymentAgo && (
                          <p
                            title={`Payment Date: ${paymentAgo.dateFormatted}`}
                            className="text-[11px] font-semibold text-teal-700 dark:text-teal-400 mt-0.5"
                          >
                            {paymentAgo.bengali}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-2.5 whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          {onToggleLinkDownAlert && (
                            <button
                              type="button"
                              onClick={() => handleToggleSingleCustomerNotification(c)}
                              aria-label={`Notification Alert ${c.name}`}
                              title={
                                activeScope === 'off'
                                  ? 'গ্লোবাল অ্যালার্ট বন্ধ (উপর থেকে চালু করুন)'
                                  : activeScope === 'specific'
                                    ? alertActive
                                      ? 'Link-Down Alert ON (ক্লিক করে বন্ধ করুন)'
                                      : 'Link-Down Alert OFF (ক্লিক করে চালু করুন)'
                                    : alertActive
                                      ? 'নোটিফিকেশন ON (ক্লিক করে Mute করুন)'
                                      : 'নোটিফিকেশন Muted (ক্লিক করে চালু করুন)'
                              }
                              className={`flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
                                alertActive
                                  ? 'border-amber-400 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              {alertActive ? (
                                <Bell className="h-3.5 w-3.5" />
                              ) : (
                                <BellOff className="h-3.5 w-3.5" />
                              )}
                            </button>
                          )}
                          <a
                            href={`tel:${sanitizePhoneForTel(c.mobile)}`}
                            aria-label={`Call ${c.name}`}
                            className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Phone className="h-3.5 w-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => handleWhatsApp(c)}
                            aria-label={`WhatsApp ${c.name}`}
                            className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25"
                          >
                            <MessageCircle className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(c)}
                            aria-label={`Edit ${c.name}`}
                            className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          {confirmDeleteId === c.id ? (
                            <button
                              type="button"
                              onClick={async () => {
                                await onDeleteCustomer(c.id);
                                setConfirmDeleteId(null);
                              }}
                              className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2 py-1 text-[11px] font-bold text-white"
                            >
                              Confirm
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(c.id)}
                              aria-label={`Delete ${c.name}`}
                              className="flex h-7 w-7 items-center justify-center rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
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
                  <strong>Auto Sync:</strong> Customer ID (যেমন <code>15000</code>) বা PPPoE ID (যেমন <code>bakkar15000@sp</code>) দিয়ে MikroTik থেকে Online/Offline, Uptime/Downtime, Remote Address এবং Upload/Download অটো-সিঙ্ক হয়।
                </div>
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
    </div>
  );
}
