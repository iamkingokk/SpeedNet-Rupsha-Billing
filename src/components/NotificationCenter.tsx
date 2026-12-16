import {
  Activity,
  Bell,
  BellOff,
  BellRing,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  Megaphone,
  MessageSquare,
  Monitor,
  Network,
  Radio,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api/client';
import type {
  AdminBroadcastRecord,
  AutoPushConfig,
  BroadcastPriority,
  BroadcastTargetMode,
  Customer,
  DiscordNetworkWebhookPublicStatus,
  EmployeePublic,
  EmployeeRole,
  LinkDownAlertScope,
  MikrotikSession,
  NotificationChannelPrefs,
  NotificationMessageTemplates,
  PonGroup,
  PonTjBox,
  PushDevicePublic,
  TimeOfDayPeriodConfig,
} from '../types/portal';
import {
  buildActiveNetworkAlertsList,
  clampOfflineNotifyDelaySec,
  DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
  DEFAULT_ROLE_NOTIFICATION_RULES,
  DEFAULT_TIME_OF_DAY_PERIODS,
  formatNetworkNotificationEvent,
  formatOfflineDelayLabel,
  formatTimePeriodRangeDisplay,
  isCustomerNotificationEnabled,
  MANAGED_NOTIFICATION_ROLES,
  normalizeEmployeeNotificationRules,
  normalizeNotificationMessageTemplates,
  normalizeRoleNotificationRules,
  normalizeTimeOfDayPeriods,
  resolveCustomerFiberCoreDetails,
  resolveEmployeeNotificationChannels,
  type NetworkNotificationEvent,
  type NetworkNotificationPrefs,
} from '../utils/networkNotifications';
import {
  getOsNotificationSupport,
  isWebPushSupported,
  playAlertChime,
  requestOsNotificationPermission,
  showOsNotification,
  subscribeBrowserToWebPush,
  unsubscribeBrowserFromWebPush,
  type OsNotificationPermission,
} from '../utils/osNotifications';

interface NotificationCenterProps {
  employee: EmployeePublic;
  employees: EmployeePublic[];
  prefs: NetworkNotificationPrefs;
  onUpdatePrefs: (next: NetworkNotificationPrefs) => void;
  autoPushConfig: AutoPushConfig;
  onUpdateAutoPushConfig: (next: Partial<AutoPushConfig>) => Promise<void>;
  events: NetworkNotificationEvent[];
  unreadCount: number;
  onMarkAllRead: () => void;
  onClearEvents: () => void;
  onAddLocalEvent: (event: NetworkNotificationEvent) => void;
  mikrotikSessions?: MikrotikSession[];
  customers: Customer[];
  tjBoxes?: PonTjBox[];
  pons?: PonGroup[];
  onToggleCustomerLinkDownAlert?: (
    customerId: string,
    payload: boolean | { enabled?: boolean; muted?: boolean }
  ) => Promise<void>;
  broadcasts: AdminBroadcastRecord[];
  pushDevices: PushDevicePublic[];
  registeredDevicesCount: number;
  pushVapidKey: string | null;
  pushDeviceRegistered: boolean;
  onPushDevicesChanged: (
    devices: PushDevicePublic[],
    count: number,
    isThisDeviceRegistered?: boolean
  ) => void;
  onBroadcastSent: (
    record: AdminBroadcastRecord,
    devices: PushDevicePublic[],
    count: number
  ) => void;
  onDeleteBroadcast: (broadcastId: string) => Promise<void>;
  onOpenMikrotik?: () => void;
  onOpenDiagram?: () => void;
  onOpenFullPage?: () => void;
  /** Render as HeaderBar Bell + slide-over drawer ('drawer') or inline full-page module ('page') */
  mode?: 'drawer' | 'page';
  /** Optional external open/close control (e.g. from MobileBottomNav Alerts button) */
  externalOpen?: boolean;
  onExternalOpenChange?: (open: boolean) => void;
  focusTemplates?: boolean;
}

const QUICK_BROADCAST_TEMPLATES: Array<{
  id: string;
  label: string;
  title: string;
  body: string;
  priority: BroadcastPriority;
  networkKind?: 'down' | 'online' | 'db';
}> = [
  {
    id: 'down',
    label: '🔴 Connection Down',
    title: 'Connection Down Alert — Link Offline',
    body: 'একজন গ্রাহকের কানেকশন বন্ধ হয়েছে (Link Down / Offline)। দ্রুত লাইন ও TJ বক্স চেক করুন।',
    priority: 'urgent',
    networkKind: 'down',
  },
  {
    id: 'online',
    label: '🟢 User Back Online',
    title: 'User Back Online — Connection Restored',
    body: 'গ্রাহকের ইন্টারনেট কানেকশন পুনরায় সচল (Online) হয়েছে।',
    priority: 'info',
    networkKind: 'online',
  },
  {
    id: 'db',
    label: '⚠️ Fiber Check Notice',
    title: 'Fiber Maintenance / Signal Check',
    body: 'গ্রাহকের ফাইবার লাইন ও স্প্লিটার চেক করা প্রয়োজন।',
    priority: 'warning',
    networkKind: 'db',
  },
  {
    id: 'maint',
    label: '⚡ লাইন মেইনটেন্যান্স',
    title: 'জরুরি লাইন মেইনটেন্যান্স নোটিশ',
    body: 'আজ মেইন লাইন আপগ্রেডের কাজ চলবে। সব টেকনিশিয়ান ও সাপোর্ট টিম প্রস্তুত থাকুন।',
    priority: 'warning',
  },
  {
    id: 'bill',
    label: '💰 বিল কালেকশন',
    title: 'মাসিক বিল কালেকশন রিমাইন্ডার',
    body: 'সব বকেয়া ও আজ এক্সপায়ার হওয়া গ্রাহকদের বিল কালেকশন দ্রুত শেষ করে আপডেট দিন।',
    priority: 'info',
  },
  {
    id: 'urgent',
    label: '🚨 জরুরি নোটিশ',
    title: 'জরুরি নোটিশ — SpeedNet Rupsha',
    body: 'জরুরি প্রয়োজনে এখনই অফিসে / এডমিনের সাথে যোগাযোগ করুন।',
    priority: 'urgent',
  },
];

const MESSAGE_TEMPLATE_SECTIONS: Array<{
  type: keyof NotificationMessageTemplates;
  label: string;
  description: string;
  statusLabel: string;
}> = [
  {
    type: 'connection_down',
    label: 'Link Down',
    description: 'কানেকশন বন্ধ হলে staff phone, browser alert, SMS ও Discord relay-তে যাবে।',
    statusLabel: 'PPPoE Offline',
  },
  {
    type: 'connection_online',
    label: 'Back Online',
    description: 'কানেকশন আবার চালু হলে পাঠানো হবে।',
    statusLabel: 'PPPoE Online',
  },
  {
    type: 'connection_still_offline',
    label: 'Still Offline Follow-up',
    description: 'নির্ধারিত সময়েও customer online না হলে একবার পাঠানো হবে।',
    statusLabel: 'PPPoE Offline',
  },
];

const MESSAGE_TEMPLATE_PREVIEW_EVENT: NetworkNotificationEvent = {
  id: 'template-preview',
  type: 'connection_down',
  severity: 'critical',
  title: '',
  body: '',
  customerName: 'Rahim Uddin',
  area: 'Rupsha East',
  customerId: 'sample-customer',
  pppoeUsername: 'rahim15000@sp',
  ponPort: 'PON-1',
  tjLabel: 'TJ-02',
  tjCoreColor: 'Blue',
  outageStartedAt: '2026-12-14T16:30:00.000Z',
  downTime: '45m 10s',
  statusLabel: 'PPPoE Offline',
  timestamp: '2026-12-14T17:15:10.000Z',
};

const TEMPLATE_PLACEHOLDER_CHIPS: Array<{ token: string; hint: string }> = [
  { token: '{customerName}', hint: 'Name' },
  { token: '{pppoeUsername}', hint: 'PPPoE' },
  { token: '{tj}', hint: 'TJ Box' },
  { token: '{core}', hint: 'Core Color' },
  { token: '{tjCoreColor}', hint: 'TJ Core' },
  { token: '{coreColor}', hint: 'Drop Core' },
  { token: '{splitterPort}', hint: 'Port' },
  { token: '{ponPort}', hint: 'PON' },
  { token: '{area}', hint: 'Area' },
  { token: '{downTimeBn}', hint: 'সময় (বাংলা)' },
  { token: '{downTime}', hint: 'Duration' },
  { token: '{downSince}', hint: 'Off Since' },
  { token: '{timePeriod}', hint: 'সকাল/রাত' },
  { token: '{status}', hint: 'Status' },
];

function ToggleSwitch({
  checked,
  onChange,
  disabled = false,
  tone = 'emerald',
  ariaLabel,
  size = 'md',
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  tone?: 'emerald' | 'indigo' | 'amber' | 'rose' | 'sky' | 'teal';
  ariaLabel: string;
  size?: 'sm' | 'md';
}) {
  const activeBg =
    tone === 'indigo'
      ? 'bg-indigo-600'
      : tone === 'amber'
        ? 'bg-amber-500'
        : tone === 'rose'
          ? 'bg-rose-600'
          : tone === 'sky'
            ? 'bg-sky-600'
            : tone === 'teal'
              ? 'bg-teal-600'
              : 'bg-emerald-600';
  const trackCls = size === 'sm' ? 'h-5 w-9' : 'h-6 w-11';
  const knobCls = size === 'sm' ? 'h-3.5 w-3.5' : 'h-4.5 w-4.5';
  const shiftCls =
    size === 'sm'
      ? checked
        ? 'translate-x-[18px]'
        : 'translate-x-[3px]'
      : checked
        ? 'translate-x-[22px]'
        : 'translate-x-[3px]';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex ${trackCls} shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed touch-manipulation ${
        checked ? activeBg : 'bg-slate-300 dark:bg-slate-700'
      }`}
    >
      <span
        className={`inline-block ${knobCls} transform rounded-full bg-white shadow-sm transition-transform duration-200 ${shiftCls}`}
      />
    </button>
  );
}

function getInitials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function splitDelaySeconds(seconds: number): { hours: string; minutes: string } {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return {
    hours: String(Math.floor(safeSeconds / 3600)),
    minutes: String(Math.floor((safeSeconds % 3600) / 60)),
  };
}

function parseDelaySeconds(hours: string, minutes: string): number | undefined {
  const parsedHours = Number(hours || 0);
  const parsedMinutes = Number(minutes || 0);
  if (
    !Number.isInteger(parsedHours) ||
    parsedHours < 0 ||
    parsedHours > 24 ||
    !Number.isInteger(parsedMinutes) ||
    parsedMinutes < 0 ||
    parsedMinutes > 59 ||
    (parsedHours === 24 && parsedMinutes > 0)
  ) {
    return undefined;
  }
  return parsedHours * 3600 + parsedMinutes * 60;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

function buildPayloadFromNetworkEvent(
  item: NetworkNotificationEvent,
  templates?: NotificationMessageTemplates
): {
  title: string;
  body: string;
  priority: BroadcastPriority;
} {
  const formatted = formatNetworkNotificationEvent(item, templates);
  const priority: BroadcastPriority =
    item.type === 'connection_down' || item.severity === 'critical'
      ? 'urgent'
      : item.type === 'db_high' || item.severity === 'warning'
        ? 'warning'
        : 'info';

  if (formatted.type === 'admin_broadcast') {
    return {
      title: formatted.title,
      body: formatted.body,
      priority,
    };
  }

  return {
    title: formatted.title,
    body: formatted.body,
    priority,
  };
}

export function NotificationCenter({
  employee,
  employees,
  prefs,
  onUpdatePrefs,
  autoPushConfig,
  onUpdateAutoPushConfig,
  events,
  unreadCount,
  onMarkAllRead,
  onClearEvents,
  onAddLocalEvent,
  mikrotikSessions = [],
  customers,
  tjBoxes = [],
  pons = [],
  onToggleCustomerLinkDownAlert,
  broadcasts,
  pushDevices,
  registeredDevicesCount,
  pushVapidKey,
  pushDeviceRegistered,
  onPushDevicesChanged,
  onBroadcastSent,
  onDeleteBroadcast,
  onOpenMikrotik,
  onOpenDiagram,
  onOpenFullPage,
  mode = 'drawer',
  externalOpen,
  onExternalOpenChange,
  focusTemplates = false,
}: NotificationCenterProps) {
  const isAdmin = employee.role === 'Admin';
  const isPage = mode === 'page';
  const formId = isPage ? 'admin-broadcast-form-page' : 'admin-broadcast-form-drawer';
  const idPrefix = isPage ? 'notif-page' : 'notif-drawer';
  const [internalOpen, setInternalOpen] = useState(false);
  const open = externalOpen !== undefined ? externalOpen : internalOpen;
  const isPanelActive = isPage || open;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onExternalOpenChange?.(next);
  };

  const [activeTab, setActiveTab] = useState<
    'broadcast' | 'rules' | 'devices' | 'events' | 'active' | 'templates'
  >(isAdmin ? 'broadcast' : 'events');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'manual' | 'auto'>('all');
  const [staffRuleSearch, setStaffRuleSearch] = useState('');
  const [staffRoleFilter, setStaffRoleFilter] = useState<'all' | EmployeeRole>('all');
  const [deviceSearch, setDeviceSearch] = useState('');
  const [deviceStatusFilter, setDeviceStatusFilter] = useState<'all' | 'active' | 'paused'>('all');
  const [feedSearch, setFeedSearch] = useState('');
  const [activeTemplateKey, setActiveTemplateKey] =
    useState<keyof NotificationMessageTemplates>('connection_down');
  const [messageTemplatesDraft, setMessageTemplatesDraft] =
    useState<NotificationMessageTemplates>(() =>
      normalizeNotificationMessageTemplates(autoPushConfig.messageTemplates)
    );
  const [timePeriodsDraft, setTimePeriodsDraft] = useState<TimeOfDayPeriodConfig[]>(() =>
    normalizeTimeOfDayPeriods(autoPushConfig.timePeriods)
  );
  const [discordNetStatus, setDiscordNetStatus] =
    useState<DiscordNetworkWebhookPublicStatus | null>(null);
  const [discordNetUrlDraft, setDiscordNetUrlDraft] = useState('');
  const [discordNetBusy, setDiscordNetBusy] = useState<string | null>(null);
  const [employeeRoutingEnabledDraft, setEmployeeRoutingEnabledDraft] = useState(
    Boolean(autoPushConfig.employeeRoutingEnabled)
  );
  const [employeeRouteDrafts, setEmployeeRouteDrafts] = useState<
    Record<string, { hours: string; minutes: string }>
  >(() =>
    Object.fromEntries(
      (autoPushConfig.employeeAlertRoutes || []).map((route) => [
        route.employeeId,
        splitDelaySeconds(route.delaySec),
      ])
    )
  );
  const [followupDelayDraft, setFollowupDelayDraft] = useState(() =>
    splitDelaySeconds(autoPushConfig.stillOfflineFollowupDelaySec || 0)
  );
  const [permission, setPermission] = useState<OsNotificationPermission>(
    () => getOsNotificationSupport().permission
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [autoPushSaving, setAutoPushSaving] = useState(false);
  const [testCounter, setTestCounter] = useState(0);

  // SMS & Link-Down alert configuration draft state
  const [smsGatewayDraft, setSmsGatewayDraft] = useState(autoPushConfig.smsGatewayUrl || '');
  const [smsAdminMobileDraft, setSmsAdminMobileDraft] = useState(
    autoPushConfig.smsAdminMobile || ''
  );
  const [smsCustSearch, setSmsCustSearch] = useState('');
  const [togglingSmsCustId, setTogglingSmsCustId] = useState<string | null>(null);
  const [togglingDeviceId, setTogglingDeviceId] = useState<string | null>(null);
  const [testingLinkDown, setTestingLinkDown] = useState(false);

  const resolvedRoleRules = useMemo(
    () => normalizeRoleNotificationRules(autoPushConfig.roleNotificationRules),
    [autoPushConfig.roleNotificationRules]
  );
  const resolvedEmployeeRules = useMemo(
    () => normalizeEmployeeNotificationRules(autoPushConfig.employeeNotificationRules),
    [autoPushConfig.employeeNotificationRules]
  );
  const activeDevicesCount = useMemo(
    () => pushDevices.filter((d) => d.enabled !== false).length,
    [pushDevices]
  );

  useEffect(() => {
    setSmsGatewayDraft(autoPushConfig.smsGatewayUrl || '');
    setSmsAdminMobileDraft(autoPushConfig.smsAdminMobile || '');
  }, [autoPushConfig.smsAdminMobile, autoPushConfig.smsGatewayUrl]);

  useEffect(() => {
    setMessageTemplatesDraft(
      normalizeNotificationMessageTemplates(autoPushConfig.messageTemplates)
    );
  }, [autoPushConfig.messageTemplates]);

  useEffect(() => {
    setTimePeriodsDraft(normalizeTimeOfDayPeriods(autoPushConfig.timePeriods));
  }, [autoPushConfig.timePeriods]);

  useEffect(() => {
    if (!isPanelActive || !isAdmin) return;
    void api
      .getDiscordNetworkStatus()
      .then((res) => setDiscordNetStatus(res))
      .catch(() => {});
  }, [isAdmin, isPanelActive]);

  useEffect(() => {
    setEmployeeRoutingEnabledDraft(Boolean(autoPushConfig.employeeRoutingEnabled));
    setEmployeeRouteDrafts(
      Object.fromEntries(
        (autoPushConfig.employeeAlertRoutes || []).map((route) => [
          route.employeeId,
          splitDelaySeconds(route.delaySec),
        ])
      )
    );
    setFollowupDelayDraft(
      splitDelaySeconds(autoPushConfig.stillOfflineFollowupDelaySec || 0)
    );
  }, [
    autoPushConfig.employeeAlertRoutes,
    autoPushConfig.employeeRoutingEnabled,
    autoPushConfig.stillOfflineFollowupDelaySec,
  ]);

  useEffect(() => {
    if (isPanelActive && focusTemplates && isAdmin) {
      setActiveTab('templates');
    }
  }, [focusTemplates, isAdmin, isPanelActive]);

  // Admin broadcast composer state
  const [bcTitle, setBcTitle] = useState('');
  const [bcBody, setBcBody] = useState('');
  const [bcPriority, setBcPriority] = useState<BroadcastPriority>('info');
  const [bcTargetMode, setBcTargetMode] = useState<BroadcastTargetMode>('all');
  const [bcTargetValue, setBcTargetValue] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [sendingBroadcast, setSendingBroadcast] = useState(false);
  const [quickSendingId, setQuickSendingId] = useState<string | null>(null);
  const [quickSentIds, setQuickSentIds] = useState<Record<string, boolean>>({});
  const [broadcastFeedback, setBroadcastFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [showDevicesList, setShowDevicesList] = useState(isPage);
  const [showAutoSettings, setShowAutoSettings] = useState(isPage);

  const support = useMemo(() => getOsNotificationSupport(), [permission, isPanelActive]);
  const webPushAvailable = useMemo(() => isWebPushSupported(), [isPanelActive]);

  const activeAlerts = useMemo(
    () =>
      buildActiveNetworkAlertsList({
        mikrotikSessions,
        customers,
        tjBoxes,
        pons,
        highLossThresholdDbm: prefs.highLossThresholdDbm,
        includeWeakDb: prefs.includeWeakDb,
      }),
    [customers, mikrotikSessions, pons, prefs.highLossThresholdDbm, prefs.includeWeakDb, tjBoxes]
  );

  const sortedCustomerChoices = useMemo(() => {
    if (!isPanelActive || !isAdmin || activeTab !== 'broadcast') return [];
    return [...customers].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200);
  }, [activeTab, customers, isAdmin, isPanelActive]);

  const specificAlertCustomers = useMemo(() => {
    if (
      !isPanelActive ||
      !isAdmin ||
      (!showAutoSettings && activeTab !== 'rules' && activeTab !== 'devices')
    ) {
      return [];
    }
    const q = smsCustSearch.trim().toLowerCase();
    const scope = autoPushConfig.linkDownScope || 'all';
    const list = customers.filter((c) => {
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.custId.toLowerCase().includes(q) ||
        (c.pppoeUsername || '').toLowerCase().includes(q) ||
        c.mobile.toLowerCase().includes(q)
      );
    });
    return [...list]
      .sort(
        (a, b) =>
          Number(isCustomerNotificationEnabled(scope, b)) -
          Number(isCustomerNotificationEnabled(scope, a))
      )
      .slice(0, 60);
  }, [
    activeTab,
    autoPushConfig.linkDownScope,
    customers,
    isAdmin,
    isPanelActive,
    showAutoSettings,
    smsCustSearch,
  ]);

  const smsAlertEnabledCount = useMemo(() => {
    if (!isPanelActive || !isAdmin) return 0;
    const scope = autoPushConfig.linkDownScope || 'all';
    return customers.filter((c) => isCustomerNotificationEnabled(scope, c)).length;
  }, [autoPushConfig.linkDownScope, customers, isAdmin, isPanelActive]);

  const isOsActive = prefs.enabled && permission === 'granted';

  async function registerThisDeviceForWebPush(vapidKeyOverride?: string | null): Promise<{
    ok: boolean;
    message?: string;
  }> {
    let keyToUse = vapidKeyOverride || pushVapidKey;
    if (!keyToUse) {
      try {
        const cfg = await api.getPushConfig();
        keyToUse = cfg.publicKey;
        onPushDevicesChanged(cfg.devices, cfg.registeredDevicesCount);
      } catch {
        return { ok: false, message: 'সার্ভার থেকে Push Key পাওয়া যায়নি।' };
      }
    }
    if (!keyToUse) {
      return { ok: false, message: 'VAPID Push Key প্রস্তুত হয়নি।' };
    }
    const subRes = await subscribeBrowserToWebPush(keyToUse);
    if (!subRes.ok) {
      return { ok: false, message: subRes.error };
    }
    try {
      const saved = await api.subscribePushDevice(subRes.subscription);
      onPushDevicesChanged(saved.devices, saved.registeredDevicesCount, true);
      return {
        ok: true,
        message: `এই ডিভাইস (${subRes.subscription.deviceLabel}) ব্যাকগ্রাউন্ড Phone/PC Push-এ রেজিস্টার হয়েছে!`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'ডিভাইস রেজিস্টার করা যায়নি।',
      };
    }
  }

  async function handleToggleMaster() {
    setStatusMsg(null);
    if (prefs.enabled) {
      setPushBusy(true);
      try {
        const removedEndpoint = await unsubscribeBrowserFromWebPush();
        if (removedEndpoint) {
          const res = await api.unsubscribePushDevice(removedEndpoint).catch(() => null);
          if (res) {
            onPushDevicesChanged(
              pushDevices.filter((d) => d.employeeId !== employee.id),
              res.registeredDevicesCount,
              false
            );
          } else {
            onPushDevicesChanged(pushDevices, registeredDevicesCount, false);
          }
        }
      } finally {
        setPushBusy(false);
      }
      onUpdatePrefs({ ...prefs, enabled: false });
      setStatusMsg('লাইভ ও ব্যাকগ্রাউন্ড Push নোটিফিকেশন বন্ধ করা হয়েছে।');
      return;
    }

    const currentSupport = getOsNotificationSupport();
    if (currentSupport.needsInstallForIOS) {
      setStatusMsg(
        'iPhone-এ নোটিফিকেশন চালু করতে প্রথমে Safari → Share → Add to Home Screen দিয়ে অ্যাপ ইনস্টল করে খুলুন।'
      );
      return;
    }
    if (!currentSupport.supported) {
      setStatusMsg('এই ব্রাউজারে OS Notification সাপোর্ট নেই (Chrome/Edge ব্যবহার করুন)।');
      return;
    }

    setPushBusy(true);
    try {
      const res = await requestOsNotificationPermission();
      setPermission(res);

      if (res === 'granted') {
        const nextPrefs = { ...prefs, enabled: true };
        onUpdatePrefs(nextPrefs);

        let pushNote = '';
        if (isWebPushSupported()) {
          const regRes = await registerThisDeviceForWebPush();
          pushNote = regRes.ok
            ? ' অ্যাপ বন্ধ থাকলেও Admin ও MikroTik Link-Down নোটিফিকেশন সরাসরি ফোনে/পিসিতে আসবে!'
            : ` (ব্যাকগ্রাউন্ড Push: ${regRes.message || 'চালু হয়নি'})`;
        }

        setStatusMsg(`Windows ও Mobile নোটিফিকেশন সফলভাবে চালু হয়েছে!${pushNote}`);
        const welcomeEvent: NetworkNotificationEvent = {
          id: `system::enabled::${Date.now()}`,
          type: 'connection_online',
          severity: 'success',
          title: 'SpeedNet Rupsha Alerts Active',
          body: 'এখন থেকে Admin ব্রডকাস্ট ও MikroTik অটো Link-Down এলার্ট সরাসরি আপনার ফোনে/পিসিতে আসবে।',
          customerName: 'SpeedNet Alert System',
          statusLabel: 'Alerts Enabled',
          timestamp: new Date().toISOString(),
        };
        await showOsNotification(welcomeEvent);
        if (nextPrefs.soundEnabled) playAlertChime('success');
      } else if (res === 'denied') {
        setStatusMsg(
          'ব্রাউজারে নোটিফিকেশন ব্লক করা আছে। অ্যাড্রেস বারের Lock/Settings আইকন → Notifications → Allow দিন।'
        );
      } else {
        setStatusMsg('নোটিফিকেশন পারমিশন Allow না করলে Windows/Mobile পপ-আপ আসবে না।');
      }
    } finally {
      setPushBusy(false);
    }
  }

  async function handleEnableDevicePushOnly() {
    setStatusMsg(null);
    setBroadcastFeedback(null);
    const currentSupport = getOsNotificationSupport();
    if (currentSupport.needsInstallForIOS) {
      setStatusMsg(
        'iPhone-এ প্রথমে Safari → Share → Add to Home Screen দিয়ে অ্যাপ সেভ করে ওপেন করুন।'
      );
      return;
    }
    setPushBusy(true);
    try {
      let perm = currentSupport.permission;
      if (perm !== 'granted') {
        perm = await requestOsNotificationPermission();
        setPermission(perm);
      }
      if (perm !== 'granted') {
        setStatusMsg('Notification Permission Allow না করলে এই ফোনে/পিসিতে Push আসবে না।');
        return;
      }
      if (!prefs.enabled) {
        onUpdatePrefs({ ...prefs, enabled: true });
      }
      const regRes = await registerThisDeviceForWebPush();
      setStatusMsg(
        regRes.ok
          ? regRes.message || 'ডিভাইস সফলভাবে যুক্ত হয়েছে!'
          : regRes.message || 'ডিভাইস যুক্ত করা যায়নি।'
      );
    } finally {
      setPushBusy(false);
    }
  }

  function applyLocalPrefsForAutoPush(patch: Partial<AutoPushConfig>) {
    onUpdatePrefs({
      ...prefs,
      ...(patch.notifyConnectionDown !== undefined
        ? { notifyConnectionDown: patch.notifyConnectionDown }
        : {}),
      ...(patch.linkDownScope !== undefined ? { linkDownScope: patch.linkDownScope } : {}),
      ...(patch.offlineNotifyDelaySec !== undefined
        ? { offlineNotifyDelaySec: clampOfflineNotifyDelaySec(patch.offlineNotifyDelaySec) }
        : {}),
      ...(patch.notifyConnectionOnline !== undefined
        ? { notifyConnectionOnline: patch.notifyConnectionOnline }
        : {}),
      ...(patch.notifyHighDb !== undefined ? { notifyHighDb: patch.notifyHighDb } : {}),
      ...(patch.includeWeakDb !== undefined ? { includeWeakDb: patch.includeWeakDb } : {}),
      ...(patch.highLossThresholdDbm !== undefined
        ? { highLossThresholdDbm: patch.highLossThresholdDbm }
        : {}),
    });
  }

  function handleToggleAutoPushPatch(patch: Partial<AutoPushConfig>) {
    applyLocalPrefsForAutoPush(patch);
    void onUpdateAutoPushConfig(patch).catch((err) => {
      setStatusMsg(err instanceof Error ? err.message : 'Auto-push সেটিংস সেভ করা যায়নি।');
    });
  }

  async function handleUpdateServerAutoPush(patch: Partial<AutoPushConfig>) {
    setAutoPushSaving(true);
    try {
      applyLocalPrefsForAutoPush(patch);
      await onUpdateAutoPushConfig(patch);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Auto-push সেটিংস সেভ করা যায়নি।');
    } finally {
      setAutoPushSaving(false);
    }
  }

  async function handleSaveMessageTemplates() {
    setStatusMsg(null);
    setAutoPushSaving(true);
    try {
      await onUpdateAutoPushConfig({
        messageTemplates: normalizeNotificationMessageTemplates(messageTemplatesDraft),
        timePeriods: normalizeTimeOfDayPeriods(timePeriodsDraft),
      });
      setStatusMsg('✅ অটো message template এবং সকাল/দুপুর/সন্ধ্যা/রাত/মধ্যরাত সময় সেভ হয়েছে।');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Message template সেভ করা যায়নি।');
    } finally {
      setAutoPushSaving(false);
    }
  }

  async function handleSaveDiscordNetworkWebhook(patch?: {
    enabled?: boolean;
    notifyOffline?: boolean;
    notifyOnline?: boolean;
    notifyStillOffline?: boolean;
  }) {
    setStatusMsg(null);
    setDiscordNetBusy('save');
    try {
      const res = await api.saveDiscordNetworkConfig({
        webhookUrl: discordNetUrlDraft.trim() || undefined,
        enabled: patch?.enabled ?? discordNetStatus?.enabled ?? true,
        notifyOffline: patch?.notifyOffline ?? discordNetStatus?.notifyOffline ?? true,
        notifyOnline: patch?.notifyOnline ?? discordNetStatus?.notifyOnline ?? true,
        notifyStillOffline: patch?.notifyStillOffline ?? discordNetStatus?.notifyStillOffline ?? true,
      });
      setDiscordNetStatus(res.networkChannel);
      setDiscordNetUrlDraft('');
      setStatusMsg(`✅ ${res.message}`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Discord Webhook সেভ ব্যর্থ।');
    } finally {
      setDiscordNetBusy(null);
    }
  }

  async function handleTestDiscordNetwork(kind: 'offline' | 'still_offline' | 'online') {
    setStatusMsg(null);
    setDiscordNetBusy(`test-${kind}`);
    try {
      const res = await api.testDiscordNetworkWebhook(kind);
      setStatusMsg(`✅ ${res.message}`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Discord টেস্ট ব্যর্থ।');
    } finally {
      setDiscordNetBusy(null);
    }
  }

  async function handleSaveEmployeeRouting() {
    setStatusMsg(null);
    const employeeAlertRoutes = Object.entries(employeeRouteDrafts).map(
      ([employeeId, delay]) => {
        const delaySec = parseDelaySeconds(delay.hours, delay.minutes);
        return { employeeId, delaySec };
      }
    );
    if (employeeAlertRoutes.some((route) => route.delaySec === undefined)) {
      setStatusMsg('প্রতিটি employee-র delay সঠিকভাবে দিন (ঘণ্টা ০–২৪, মিনিট ০–৫৯)।');
      return;
    }

    const stillOfflineFollowupDelaySec = parseDelaySeconds(
      followupDelayDraft.hours,
      followupDelayDraft.minutes
    );
    if (stillOfflineFollowupDelaySec === undefined) {
      setStatusMsg('Follow-up delay সঠিকভাবে দিন (ঘণ্টা ০–২৪, মিনিট ০–৫৯)।');
      return;
    }
    if (
      stillOfflineFollowupDelaySec > 0 &&
      employeeAlertRoutes.some(
        (route) =>
          route.delaySec !== undefined &&
          stillOfflineFollowupDelaySec <= route.delaySec
      )
    ) {
      setStatusMsg('Follow-up সময় প্রতিটি employee-র প্রথম alert delay-এর চেয়ে বেশি হতে হবে।');
      return;
    }

    setAutoPushSaving(true);
    try {
      await onUpdateAutoPushConfig({
        employeeRoutingEnabled: employeeRoutingEnabledDraft,
        employeeAlertRoutes: employeeAlertRoutes.map((route) => ({
          employeeId: route.employeeId,
          delaySec: route.delaySec!,
        })),
        stillOfflineFollowupDelaySec,
      });
      setStatusMsg('✅ Employee alert routing সেভ হয়েছে।');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Employee routing সেভ করা যায়নি।');
    } finally {
      setAutoPushSaving(false);
    }
  }

  async function handleSaveSmsSettings() {
    setStatusMsg(null);
    await handleUpdateServerAutoPush({
      smsGatewayUrl: smsGatewayDraft.trim(),
      smsAdminMobile: smsAdminMobileDraft.trim(),
    });
    setStatusMsg('✅ Link-Down SMS ও Gateway সেটিংস সেভ হয়েছে।');
  }

  async function handleTestLinkDownSmsAlert() {
    setTestingLinkDown(true);
    setStatusMsg(null);
    try {
      const res = await api.sendTestLinkDownAlert(selectedCustomerId || undefined);
      setStatusMsg(`✅ ${res.message}`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Test Link-Down Alert পাঠানো যায়নি।');
    } finally {
      setTestingLinkDown(false);
    }
  }

  function applyQuickTemplate(tpl: (typeof QUICK_BROADCAST_TEMPLATES)[number]) {
    const picked = selectedCustomerId
      ? customers.find((c) => c.id === selectedCustomerId)
      : undefined;

    if (picked && tpl.networkKind) {
      const idStr = picked.pppoeUsername || picked.custId;
      const fiber = resolveCustomerFiberCoreDetails(picked, tjBoxes, pons);
      const locStr = [fiber.ponPort, fiber.tjLabel || picked.tjNumber, picked.area]
        .filter(Boolean)
        .join(' · ');
      const coreStr = [
        fiber.tjCoreColor ? `TJ Core: ${fiber.tjCoreColor}` : null,
        fiber.fiberCoreColor
          ? `Drop: ${fiber.fiberCoreColor}${fiber.splitterPort ? ` (P${fiber.splitterPort})` : ''}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const corePart = coreStr ? ` · ${coreStr}` : '';
      const dbmPart =
        picked.manualPowerDbm !== undefined &&
        picked.manualPowerDbm !== null &&
        Number.isFinite(picked.manualPowerDbm)
          ? ` · Power: ${picked.manualPowerDbm.toFixed(2)} dBm`
          : '';

      if (tpl.networkKind === 'down') {
        setBcTitle(`Connection Down — ${picked.name}`);
        setBcBody(
          `${picked.name} (${idStr})${locStr ? ` · ${locStr}` : ''}${corePart}${dbmPart} · লাইন ডাউন / অফলাইন হয়েছে। দ্রুত চেক করুন।`
        );
        setBcPriority('urgent');
        return;
      }
      if (tpl.networkKind === 'online') {
        setBcTitle(`Back Online — ${picked.name}`);
        setBcBody(
          `${picked.name} (${idStr})${locStr ? ` · ${locStr}` : ''}${corePart}${dbmPart} · কানেকশন আবার অনলাইন হয়েছে।`
        );
        setBcPriority('info');
        return;
      }
      if (tpl.networkKind === 'db') {
        setBcTitle(`Fiber Check — ${picked.name}`);
        setBcBody(
          `${picked.name} (${idStr})${locStr ? ` · ${locStr}` : ''}${corePart}${dbmPart} · ফাইবার ও TJ চেক করুন।`
        );
        setBcPriority('warning');
        return;
      }
    }

    setBcTitle(tpl.title);
    setBcBody(tpl.body);
    setBcPriority(tpl.priority);
  }

  async function dispatchBroadcastPayload(payload: {
    title: string;
    body: string;
    priority: BroadcastPriority;
    targetMode: BroadcastTargetMode;
    targetValue?: string;
  }): Promise<boolean> {
    const res = await api.sendBroadcastNotification(payload);
    onBroadcastSent(res.broadcast, res.devices, res.registeredDevicesCount);
    const d = res.delivery;
    const summaryText =
      d.targeted > 0
        ? `✅ পাঠানো হয়েছে! ${d.pushDelivered}/${d.targeted}টি সেভ করা ফোন/পিসিতে Push ডেলিভার হয়েছে${
            d.prunedExpired > 0 ? ` (${d.prunedExpired}টি পুরোনো ডিভাইস ক্লিন)` : ''
          } এবং সবার অ্যাপে যুক্ত হয়েছে।`
        : '✅ নোটিশ পাঠানো ও সেভ হয়েছে! (সবার ফোনে ব্যাকগ্রাউন্ড Push পেতে যে যার ফোনে অ্যাপ ওপেন করে Alerts → Enable ON দিন।)';
    setBroadcastFeedback({ kind: 'success', text: summaryText });
    if (prefs.soundEnabled) {
      playAlertChime(
        payload.priority === 'urgent'
          ? 'critical'
          : payload.priority === 'warning'
            ? 'warning'
            : 'success'
      );
    }
    return true;
  }

  async function handleSendBroadcast(e: React.FormEvent) {
    e.preventDefault();
    setBroadcastFeedback(null);
    const cleanTitle = bcTitle.trim();
    const cleanBody = bcBody.trim();
    if (!cleanTitle || !cleanBody) {
      setBroadcastFeedback({
        kind: 'error',
        text: 'নোটিফিকেশনের শিরোনাম (Title) ও বার্তা (Message) লিখুন।',
      });
      return;
    }
    if (bcTargetMode !== 'all' && !bcTargetValue.trim()) {
      setBroadcastFeedback({
        kind: 'error',
        text: 'টার্গেট রোল অথবা নির্দিষ্ট কর্মচারী নির্বাচন করুন।',
      });
      return;
    }

    setSendingBroadcast(true);
    try {
      await dispatchBroadcastPayload({
        title: cleanTitle,
        body: cleanBody,
        priority: bcPriority,
        targetMode: bcTargetMode,
        targetValue: bcTargetMode === 'all' ? undefined : bcTargetValue.trim(),
      });
      setBcTitle('');
      setBcBody('');
      setSelectedCustomerId('');
    } catch (err) {
      setBroadcastFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'নোটিফিকেশন পাঠানো যায়নি।',
      });
    } finally {
      setSendingBroadcast(false);
    }
  }

  // 1-Click Instant Push of any Live Log item or Active Issue item to ALL employees
  async function handleQuickSendItem(item: NetworkNotificationEvent) {
    if (!isAdmin) return;
    setQuickSendingId(item.id);
    setStatusMsg(null);
    setBroadcastFeedback(null);
    try {
      const built = buildPayloadFromNetworkEvent(item, autoPushConfig.messageTemplates);
      await dispatchBroadcastPayload({
        title: built.title,
        body: built.body,
        priority: built.priority,
        targetMode: 'all',
      });
      setQuickSentIds((prev) => ({ ...prev, [item.id]: true }));
      setStatusMsg(`✅ "${built.title}" — সব কর্মচারীর ফোনে পাঠানো হয়েছে!`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'পাঠাতে সমস্যা হয়েছে।');
    } finally {
      setQuickSendingId(null);
    }
  }

  // Prefill composer with Live Log / Issue so Admin can edit or target a specific employee
  function handlePrefillFromItem(item: NetworkNotificationEvent) {
    const built = buildPayloadFromNetworkEvent(item, autoPushConfig.messageTemplates);
    setBcTitle(built.title);
    setBcBody(built.body);
    setBcPriority(built.priority);
    setBroadcastFeedback(null);
    setActiveTab('broadcast');
  }

  // 1-Click Send All Active Issues Summary to ALL employees' phones
  async function handleSendAllActiveIssues() {
    if (!isAdmin || activeAlerts.length === 0) return;
    setQuickSendingId('__all_active__');
    setStatusMsg(null);
    setBroadcastFeedback(null);
    try {
      const downCount = activeAlerts.filter((a) => a.type === 'connection_down').length;
      const dbCount = activeAlerts.filter((a) => a.type === 'db_high').length;
      const headerParts = [
        downCount > 0 ? `${downCount} Down/LOS` : null,
        dbCount > 0 ? `${dbCount} High dB` : null,
      ].filter(Boolean);
      const lines = activeAlerts.slice(0, 6).map((alert, idx) => {
        const formatted = formatNetworkNotificationEvent(
          alert,
          autoPushConfig.messageTemplates
        );
        return `${idx + 1}. ${formatted.title}\n${formatted.body}`;
      });
      if (activeAlerts.length > 6) {
        lines.push(`...আরো ${activeAlerts.length - 6}টি ইস্যু MikroTik API পেজে দেখুন।`);
      }

      await dispatchBroadcastPayload({
        title: `🚨 Active Issues (${activeAlerts.length}): ${headerParts.join(' · ') || 'Link Alerts'}`,
        body: lines.join('\n'),
        priority: 'urgent',
        targetMode: 'all',
      });
      setStatusMsg(`✅ মোট ${activeAlerts.length}টি Active Issue সব কর্মচারীর ফোনে পাঠানো হয়েছে!`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Active Issues পাঠানো যায়নি।');
    } finally {
      setQuickSendingId(null);
    }
  }

  // 1-Click Send Recent Live Log Summary to ALL employees' phones
  async function handleSendRecentLiveLogSummary() {
    if (!isAdmin || events.length === 0) return;
    setQuickSendingId('__all_events__');
    setStatusMsg(null);
    setBroadcastFeedback(null);
    try {
      const slice = events.slice(0, 5);
      const lines = slice.map((e, idx) => {
        const label = e.type === 'admin_broadcast' ? e.title : `${e.customerName} — ${e.statusLabel}`;
        const sub = e.pppoeUsername ? ` (${e.pppoeUsername})` : '';
        return `${idx + 1}. ${label}${sub}`;
      });
      await dispatchBroadcastPayload({
        title: `📋 Live Alert Log Update (${slice.length} Recent)`,
        body: lines.join('\n'),
        priority: slice.some((e) => e.severity === 'critical') ? 'urgent' : 'warning',
        targetMode: 'all',
      });
      setStatusMsg(`✅ সর্বশেষ ${slice.length}টি Live Log এলার্ট সব কর্মচারীর ফোনে পাঠানো হয়েছে!`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Live Log পাঠানো যায়নি।');
    } finally {
      setQuickSendingId(null);
    }
  }

  async function handleToggleDeviceEnabled(dev: PushDevicePublic) {
    setTogglingDeviceId(dev.id);
    setStatusMsg(null);
    try {
      const nextEnabled = dev.enabled === false;
      const res = await api.togglePushDevice(dev.id, nextEnabled);
      onPushDevicesChanged(res.devices, res.registeredDevicesCount);
      setStatusMsg(
        nextEnabled
          ? `✅ ${dev.employeeName} (${dev.deviceLabel})-এর নোটিফিকেশন পুনরায় ON করা হয়েছে।`
          : `⏸️ ${dev.employeeName} (${dev.deviceLabel})-এর নোটিফিকেশন সাময়িকভাবে OFF করা হয়েছে (যেকোনো সময় আবার ON করা যাবে)।`
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'ডিভাইস নোটিফিকেশন পরিবর্তন করা যায়নি।');
    } finally {
      setTogglingDeviceId(null);
    }
  }

  async function handleRemoveDevice(deviceId: string) {
    try {
      const res = await api.removePushDevice(deviceId);
      onPushDevicesChanged(res.devices, res.registeredDevicesCount);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'ডিভাইস রিমুভ করা যায়নি।');
    }
  }

  function handleToggleRoleChannel(
    role: EmployeeRole,
    channel: keyof NotificationChannelPrefs
  ) {
    const current = resolvedRoleRules[role] || DEFAULT_ROLE_NOTIFICATION_RULES[role];
    const nextRoleRules: Record<EmployeeRole, NotificationChannelPrefs> = {
      ...resolvedRoleRules,
      [role]: {
        ...current,
        [channel]: !current[channel],
      },
    };
    handleToggleAutoPushPatch({ roleNotificationRules: nextRoleRules });
  }

  function handleApplyRolePreset(preset: 'recommended' | 'all_on') {
    if (preset === 'all_on') {
      handleToggleAutoPushPatch({
        roleNotificationRules: DEFAULT_ROLE_NOTIFICATION_RULES,
      });
      setStatusMsg('✅ সব রোলের সব নোটিফিকেশন চালু করা হয়েছে।');
      return;
    }
    const nextRoleRules: Record<EmployeeRole, NotificationChannelPrefs> = {
      Admin: {
        offlineAlert: true,
        stillOfflineReminder: true,
        onlineAlert: true,
        adminNotice: true,
      },
      Support: {
        offlineAlert: true,
        stillOfflineReminder: true,
        onlineAlert: true,
        adminNotice: false,
      },
      Accounts: {
        offlineAlert: false,
        stillOfflineReminder: false,
        onlineAlert: false,
        adminNotice: true,
      },
      Collector: {
        offlineAlert: false,
        stillOfflineReminder: false,
        onlineAlert: false,
        adminNotice: true,
      },
      Custom: {
        offlineAlert: false,
        stillOfflineReminder: false,
        onlineAlert: false,
        adminNotice: true,
      },
    };
    handleToggleAutoPushPatch({ roleNotificationRules: nextRoleRules });
    setStatusMsg('✅ Recommended Preset সেট হয়েছে (Technician: Fiber Alerts · Accounts/Collector: Notice Only)।');
  }

  function handleToggleEmployeeCustomMode(emp: EmployeePublic, enableCustom: boolean) {
    const nextMap = { ...resolvedEmployeeRules };
    if (enableCustom) {
      nextMap[emp.id] = resolveEmployeeNotificationChannels(emp, {
        roleNotificationRules: resolvedRoleRules,
        employeeNotificationRules: resolvedEmployeeRules,
      });
    } else {
      delete nextMap[emp.id];
    }
    handleToggleAutoPushPatch({ employeeNotificationRules: nextMap });
  }

  function handleToggleEmployeeChannel(
    emp: EmployeePublic,
    channel: keyof NotificationChannelPrefs
  ) {
    const current = resolveEmployeeNotificationChannels(emp, {
      roleNotificationRules: resolvedRoleRules,
      employeeNotificationRules: resolvedEmployeeRules,
    });
    const nextMap: Record<string, NotificationChannelPrefs> = {
      ...resolvedEmployeeRules,
      [emp.id]: {
        ...current,
        [channel]: !current[channel],
      },
    };
    handleToggleAutoPushPatch({ employeeNotificationRules: nextMap });
  }

  async function handleSendTestNotification() {
    setStatusMsg(null);
    let perm = getOsNotificationSupport().permission;
    if (perm === 'default') {
      perm = await requestOsNotificationPermission();
      setPermission(perm);
    }
    if (perm !== 'granted') {
      setStatusMsg(
        perm === 'denied'
          ? 'ব্রাউজারে Notification Blocked আছে — Settings থেকে Allow দিন।'
          : 'আগে Enable ON বাটনে ক্লিক করে Allow দিন।'
      );
      return;
    }

    const nowIso = new Date().toISOString();
    const samples: NetworkNotificationEvent[] = [
      {
        id: `test::down::${Date.now()}`,
        type: 'connection_down',
        severity: 'critical',
        title: 'Connection Down — Abu Bakkar',
        body: 'bakkar15000@sp · TJ-01 · PPPoE Offline',
        customerName: 'Abu Bakkar',
        pppoeUsername: 'bakkar15000@sp',
        tjLabel: 'TJ-01',
        statusLabel: 'PPPoE Offline',
        timestamp: nowIso,
      },
      {
        id: `test::online::${Date.now()}`,
        type: 'connection_online',
        severity: 'success',
        title: 'Back Online — Abu Bakkar',
        body: 'bakkar15000@sp · TJ-01 · IP 10.10.2.15 · PPPoE Online',
        customerName: 'Abu Bakkar',
        pppoeUsername: 'bakkar15000@sp',
        tjLabel: 'TJ-01',
        statusLabel: 'Online',
        timestamp: nowIso,
      },
    ];

    const sample = samples[testCounter % samples.length];
    setTestCounter((c) => c + 1);
    if (!prefs.enabled) {
      onUpdatePrefs({ ...prefs, enabled: true });
    }
    onAddLocalEvent(sample);
    const sent = await showOsNotification(sample);
    if (prefs.soundEnabled) playAlertChime(sample.severity);
    setStatusMsg(
      sent
        ? `টেস্ট নোটিফিকেশন পাঠানো হয়েছে (${sample.title}) — আপনার Windows/Mobile নোটিফিকেশন চেক করুন!`
        : 'নোটিফিকেশন ডেলিভার করা যায়নি — ব্রাউজার/Windows Do Not Disturb (Focus Assist) চেক করুন।'
    );
  }

  const adminNoticeEnabled = isAdmin
    ? autoPushConfig.notifyAdminNotice !== false && prefs.notifyAdminNotice !== false
    : prefs.notifyAdminNotice !== false;

  function handleToggleAdminNotice(nextOn: boolean) {
    onUpdatePrefs({ ...prefs, notifyAdminNotice: nextOn });
    if (isAdmin) {
      handleToggleAutoPushPatch({ notifyAdminNotice: nextOn });
    }
  }

  const filteredBroadcasts = useMemo(() => {
    if (!isPage || !isAdmin || historyFilter === 'all') return broadcasts;
    if (historyFilter === 'manual') {
      return broadcasts.filter((b) => b.sentById !== 'system-auto');
    }
    return broadcasts.filter((b) => b.sentById === 'system-auto');
  }, [broadcasts, historyFilter, isAdmin, isPage]);

  const broadcastComposerForm = isAdmin ? (
    <form
      id={formId}
      onSubmit={(e) => void handleSendBroadcast(e)}
      className={
        isPage
          ? 'space-y-4'
          : 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-800/40 p-3.5 sm:p-4 space-y-3'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200/70 dark:border-slate-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/15 to-teal-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
            <Megaphone className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
              Custom Message &amp; Admin Notice
            </p>
            {isPage && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                সবাইকে, নির্দিষ্ট রোল বা একজন স্টাফকে সরাসরি ফোনে পুশ পাঠান
              </p>
            )}
          </div>
        </div>
        <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white/80 dark:bg-slate-900/75 px-2.5 py-1.5 shrink-0">
          <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
            Notice
          </span>
          <ToggleSwitch
            size="sm"
            tone="emerald"
            checked={adminNoticeEnabled}
            onChange={handleToggleAdminNotice}
            ariaLabel="Toggle Admin Notice"
          />
        </div>
      </div>

      {!adminNoticeEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
          <span>
            Admin Notice বর্তমানে <strong>OFF</strong> — নোটিশ পাঠাতে চাইলে সুইচটি চালু করুন।
          </span>
          <button
            type="button"
            onClick={() => handleToggleAdminNotice(true)}
            className="rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3 py-1 text-[11px] font-extrabold text-white shrink-0"
          >
            Turn ON
          </button>
        </div>
      )}

      {/* Optional Customer Picker + Quick Fill Chips */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/45 p-3 space-y-2.5">
        {sortedCustomerChoices.length > 0 && (
          <div>
            <label
              htmlFor={`${idPrefix}-customer-select`}
              className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1"
            >
              Customer Auto-Fill (Optional — TJ ও Fiber Core সহ অটো বসবে)
            </label>
            <select
              id={`${idPrefix}-customer-select`}
              value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/35"
            >
              <option value="">-- General Notice (No specific customer) --</option>
              {sortedCustomerChoices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.pppoeUsername || c.custId})
                  {c.tjNumber ? ` · ${c.tjNumber}` : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="space-y-1">
          <span className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
            Quick Templates
          </span>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_BROADCAST_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => applyQuickTemplate(tpl)}
                className="rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:border-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 active:scale-95 transition-all touch-manipulation"
              >
                {tpl.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Title & Message */}
      <div className="space-y-3">
        <div>
          <label
            htmlFor={`${idPrefix}-title-input`}
            className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1"
          >
            Notification Title
          </label>
          <input
            id={`${idPrefix}-title-input`}
            type="text"
            value={bcTitle}
            onChange={(e) => setBcTitle(e.target.value)}
            maxLength={120}
            required
            placeholder="যেমন: Connection Down / জরুরি নোটিশ"
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/35"
          />
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label
              htmlFor={`${idPrefix}-body-input`}
              className="text-[11px] font-bold text-slate-700 dark:text-slate-300"
            >
              Message Body
            </label>
            <span className="font-mono-num text-[10px] text-slate-400">
              {bcBody.length}/600
            </span>
          </div>
          <textarea
            id={`${idPrefix}-body-input`}
            rows={isPage ? 4 : 3}
            value={bcBody}
            onChange={(e) => setBcBody(e.target.value)}
            maxLength={600}
            required
            placeholder="যা কর্মচারীদের ফোনের নোটিফিকেশনে যাবে তা এখানে লিখুন..."
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/35 resize-none leading-relaxed"
          />
        </div>
      </div>

      {/* Priority & Audience Pills */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <span className="block text-[11px] font-bold text-slate-700 dark:text-slate-300">
            Priority
          </span>
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-900/70 p-1">
            {(
              [
                { id: 'info', label: 'Normal', cls: 'bg-indigo-600 text-white shadow-xs' },
                { id: 'warning', label: 'Alert', cls: 'bg-amber-500 text-white shadow-xs' },
                { id: 'urgent', label: 'Urgent', cls: 'bg-rose-600 text-white shadow-xs' },
              ] as Array<{ id: BroadcastPriority; label: string; cls: string }>
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setBcPriority(p.id)}
                className={`rounded-lg py-1.5 text-[11px] font-extrabold transition-all touch-manipulation ${
                  bcPriority === p.id
                    ? p.cls
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="block text-[11px] font-bold text-slate-700 dark:text-slate-300">
            Send To
          </span>
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-900/70 p-1">
            {(
              [
                { id: 'all', label: 'All Phones' },
                { id: 'role', label: 'By Role' },
                { id: 'employee', label: 'One Staff' },
              ] as Array<{ id: BroadcastTargetMode; label: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setBcTargetMode(t.id);
                  setBcTargetValue('');
                }}
                className={`rounded-lg py-1.5 text-[11px] font-extrabold transition-all touch-manipulation ${
                  bcTargetMode === t.id
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {bcTargetMode === 'role' && (
        <select
          aria-label="Select target role"
          value={bcTargetValue}
          onChange={(e) => setBcTargetValue(e.target.value)}
          required
          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white"
        >
          <option value="">-- Select Target Role --</option>
          <option value="Admin">Admin</option>
          <option value="Support">Support (Technician)</option>
          <option value="Accounts">Accounts</option>
          <option value="Collector">Collector</option>
        </select>
      )}

      {bcTargetMode === 'employee' && (
        <select
          aria-label="Select target staff member"
          value={bcTargetValue}
          onChange={(e) => setBcTargetValue(e.target.value)}
          required
          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white"
        >
          <option value="">-- Select Target Staff Member --</option>
          {employees.map((emp) => (
            <option key={emp.id} value={emp.id}>
              {emp.name} ({emp.role})
            </option>
          ))}
        </select>
      )}

      {broadcastFeedback && (
        <div
          role="status"
          className={`rounded-2xl border px-3.5 py-2.5 text-xs font-semibold leading-relaxed ${
            broadcastFeedback.kind === 'success'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
          }`}
        >
          {broadcastFeedback.text}
        </div>
      )}

      {isPage && (bcTitle.trim() || bcBody.trim()) && (
        <div className="rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-gradient-to-br from-slate-900 to-slate-800 dark:from-slate-950 dark:to-slate-900 p-3.5 text-white shadow-md space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <span className="flex h-4 w-4 items-center justify-center rounded-md bg-emerald-500 text-white">
                <BellRing className="h-2.5 w-2.5" />
              </span>
              SpeedNet Rupsha · Phone Preview
            </span>
            <span className="rounded-md bg-white/10 px-1.5 py-0.5 uppercase tracking-wider text-[9.5px]">
              {bcPriority} ·{' '}
              {bcTargetMode === 'all'
                ? `${activeDevicesCount} active devices`
                : bcTargetValue || bcTargetMode}
            </span>
          </div>
          <p className="text-xs font-extrabold text-white">
            {bcTitle.trim() || 'Notification Title'}
          </p>
          <p className="text-[11px] text-slate-200 whitespace-pre-wrap leading-relaxed">
            {bcBody.trim() || 'আপনার কাস্টম মেসেজ এখানে দেখাবে...'}
          </p>
        </div>
      )}

      {isPage && (
        <button
          type="submit"
          disabled={sendingBroadcast || !adminNoticeEnabled}
          className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-55 py-3 px-4 text-xs sm:text-sm font-extrabold text-white shadow-sm active:scale-[0.99] transition-all touch-manipulation"
        >
          <Send className="h-4 w-4" />
          {sendingBroadcast
            ? 'Sending Push Notification...'
            : !adminNoticeEnabled
              ? 'Admin Notice OFF — Turn ON to Push'
              : bcTargetMode === 'all'
                ? `Push to Active Staff Phones (${activeDevicesCount})`
                : 'Send Targeted Push'}
        </button>
      )}
    </form>
  ) : null;

  const broadcastHistoryBlock = (
    <div className="space-y-3 pb-1">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200/70 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <p className="text-xs font-extrabold text-slate-900 dark:text-white">
            {isAdmin ? 'Push History' : 'Admin Notices & Alerts'}
          </p>
          <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 font-mono-num text-[10.5px] font-extrabold text-slate-600 dark:text-slate-300">
            {filteredBroadcasts.length}
          </span>
        </div>
        {isPage && isAdmin && (
          <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-900/70 p-0.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'manual', label: 'Manual' },
                { id: 'auto', label: 'Auto' },
              ] as Array<{ id: 'all' | 'manual' | 'auto'; label: string }>
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setHistoryFilter(f.id)}
                className={`rounded-lg px-2.5 py-1 text-[10.5px] font-extrabold transition-colors ${
                  historyFilter === f.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {filteredBroadcasts.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 py-10 px-4 text-center">
          <Megaphone className="h-6 w-6 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
          <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
            এখনো কোনো নোটিফিকেশন হিস্ট্রি নেই
          </p>
        </div>
      ) : (
        <div className={`space-y-2.5 ${isPage ? 'max-h-[590px] overflow-y-auto pr-1' : ''}`}>
          {filteredBroadcasts.map((bc) => {
            const isAuto = bc.sentById === 'system-auto';
            const stripeCls =
              bc.priority === 'urgent'
                ? 'bg-rose-500'
                : bc.priority === 'warning'
                  ? 'bg-amber-500'
                  : 'bg-indigo-500';
            return (
              <div
                key={bc.id}
                className="relative overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/75 pl-4 pr-3 py-3 space-y-1.5 shadow-2xs"
              >
                <span className={`absolute inset-y-0 left-0 w-1 ${stripeCls}`} />
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-wide ${
                          isAuto
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300'
                        }`}
                      >
                        {isAuto ? 'Auto' : 'Manual'}
                      </span>
                      <span className="text-[10px] font-semibold text-slate-400">
                        {formatRelativeTime(bc.createdAt)}
                      </span>
                    </div>
                    <p className="text-xs font-extrabold text-slate-900 dark:text-white leading-snug">
                      {bc.title}
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1 whitespace-pre-wrap leading-relaxed">
                      {bc.body}
                    </p>
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => void onDeleteBroadcast(bc.id)}
                      title="Delete notice"
                      className="rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 p-1.5 shrink-0 transition-colors touch-manipulation"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800/80 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                  <span>
                    {bc.sentByName} ·{' '}
                    {bc.targetMode === 'all'
                      ? 'All Devices'
                      : `${bc.targetMode}: ${bc.targetValue}`}
                  </span>
                  {bc.delivery && (
                    <span className="font-mono-num rounded-md bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                      Push {bc.delivery.pushDelivered}/{bc.delivery.targeted}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  if (isPage) {
    const isFeedTab = activeTab === 'events' || activeTab === 'active';
    const pageTabs: Array<{
      id: 'broadcast' | 'rules' | 'devices' | 'active' | 'templates';
      label: string;
      badge?: number;
      badgeTone?: 'rose' | 'indigo' | 'emerald' | 'slate';
      isSelected: boolean;
      icon: 'send' | 'rules' | 'devices' | 'feed' | 'templates';
    }> = isAdmin
      ? [
          {
            id: 'broadcast',
            label: 'Custom Push',
            badge: broadcasts.length,
            badgeTone: 'indigo',
            isSelected: activeTab === 'broadcast',
            icon: 'send',
          },
          {
            id: 'rules',
            label: 'Role & Staff Rules',
            isSelected: activeTab === 'rules',
            icon: 'rules',
          },
          {
            id: 'devices',
            label: 'Devices & Alerts',
            badge: activeDevicesCount,
            badgeTone: 'emerald',
            isSelected: activeTab === 'devices',
            icon: 'devices',
          },
          {
            id: 'active',
            label: 'Live Feed',
            badge: activeAlerts.length > 0 ? activeAlerts.length : events.length,
            badgeTone: activeAlerts.length > 0 ? 'rose' : 'slate',
            isSelected: isFeedTab,
            icon: 'feed',
          },
          {
            id: 'templates',
            label: 'Templates & Channels',
            isSelected: activeTab === 'templates',
            icon: 'templates',
          },
        ]
      : [
          {
            id: 'broadcast',
            label: 'Admin Notices',
            badge: broadcasts.length,
            badgeTone: 'indigo',
            isSelected: activeTab === 'broadcast',
            icon: 'send',
          },
          {
            id: 'devices',
            label: 'My Alerts & Devices',
            badge: activeDevicesCount,
            badgeTone: 'emerald',
            isSelected: activeTab === 'devices' || activeTab === 'rules',
            icon: 'devices',
          },
          {
            id: 'active',
            label: 'Live Feed',
            badge: activeAlerts.length > 0 ? activeAlerts.length : events.length,
            badgeTone: activeAlerts.length > 0 ? 'rose' : 'slate',
            isSelected: isFeedTab,
            icon: 'feed',
          },
        ];

    const renderTabIcon = (icon: 'send' | 'rules' | 'devices' | 'feed' | 'templates') => {
      if (icon === 'send') return <Send className="h-3.5 w-3.5 shrink-0" />;
      if (icon === 'rules') return <Users className="h-3.5 w-3.5 shrink-0" />;
      if (icon === 'devices') return <Smartphone className="h-3.5 w-3.5 shrink-0" />;
      if (icon === 'feed') return <Activity className="h-3.5 w-3.5 shrink-0" />;
      return <MessageSquare className="h-3.5 w-3.5 shrink-0" />;
    };

    const staffWithNotifPerm = employees.filter(
      (emp) => emp.active && emp.role !== 'Admin' && emp.permissions.notifications
    );
    const staffWithoutNotifPerm = employees.filter(
      (emp) => emp.active && emp.role !== 'Admin' && !emp.permissions.notifications
    );
    const filteredActiveStaff = employees.filter((emp) => {
      if (!emp.active) return false;
      if (staffRoleFilter !== 'all' && emp.role !== staffRoleFilter) return false;
      const q = staffRuleSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        emp.name.toLowerCase().includes(q) ||
        emp.role.toLowerCase().includes(q) ||
        emp.mobile.toLowerCase().includes(q)
      );
    });
    const filteredDevices = pushDevices.filter((dev) => {
      const isOn = dev.enabled !== false;
      if (deviceStatusFilter === 'active' && !isOn) return false;
      if (deviceStatusFilter === 'paused' && isOn) return false;
      const q = deviceSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        dev.employeeName.toLowerCase().includes(q) ||
        dev.employeeRole.toLowerCase().includes(q) ||
        dev.deviceLabel.toLowerCase().includes(q)
      );
    });
    const rawFeedItems = activeTab === 'events' ? events : activeAlerts;
    const filteredFeedItems = rawFeedItems.filter((item) => {
      const q = feedSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        (item.customerName || '').toLowerCase().includes(q) ||
        (item.pppoeUsername || '').toLowerCase().includes(q) ||
        (item.tjLabel || '').toLowerCase().includes(q) ||
        (item.tjCoreColor || '').toLowerCase().includes(q) ||
        (item.fiberCoreColor || '').toLowerCase().includes(q) ||
        (item.title || '').toLowerCase().includes(q) ||
        (item.body || '').toLowerCase().includes(q)
      );
    });
    const activeTemplateSection =
      MESSAGE_TEMPLATE_SECTIONS.find((s) => s.type === activeTemplateKey) ||
      MESSAGE_TEMPLATE_SECTIONS[0];
    const activeTemplate = messageTemplatesDraft[activeTemplateSection.type];
    const activeTemplatePreview = formatNetworkNotificationEvent(
      {
        ...MESSAGE_TEMPLATE_PREVIEW_EVENT,
        type:
          activeTemplateSection.type === 'connection_still_offline'
            ? 'connection_down'
            : activeTemplateSection.type,
        ...(activeTemplateSection.type === 'connection_still_offline'
          ? { messageTemplate: 'connection_still_offline' as const }
          : {}),
        statusLabel: activeTemplateSection.statusLabel,
      },
      messageTemplatesDraft,
      Date.now(),
      timePeriodsDraft
    );

    return (
      <div className="space-y-4">
        {/* Sleek Unified Executive Status & Quick Controls Bar */}
        <div className="glass-panel rounded-3xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            {/* Left: Primary Device Status & Quick Action */}
            <div className="flex flex-wrap items-center gap-3.5 min-w-0">
              <div
                className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border shadow-xs ${
                  isOsActive
                    ? 'bg-gradient-to-br from-emerald-500 to-teal-600 text-white border-emerald-400/50'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {isOsActive ? <BellRing className="h-5 w-5" /> : <BellOff className="h-5 w-5" />}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
                    {isOsActive ? 'This Device Alerts Active' : 'This Device Alerts Paused'}
                  </h2>
                  {pushDeviceRegistered && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 dark:text-emerald-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                      Push Ready
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  ফোন ও পিসিতে লাইভ নেটওয়ার্ক এলার্ট, রোল পারমিশন ও কাস্টম নোটিশ নিয়ন্ত্রণ কেন্দ্র
                </p>
              </div>
            </div>

            {/* Right: Live Mini-KPIs & Primary Enable Button */}
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab('devices')}
                className="flex items-center gap-2 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 px-3 py-2 text-left hover:border-indigo-400 transition-colors"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400">
                  <Smartphone className="h-3.5 w-3.5" />
                </span>
                <div>
                  <p className="font-mono-num text-xs font-extrabold text-slate-900 dark:text-white leading-none">
                    {activeDevicesCount}/{pushDevices.length}
                  </p>
                  <p className="text-[10px] font-semibold text-slate-500 mt-0.5">Devices ON</p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab(activeAlerts.length > 0 ? 'active' : 'events')}
                className="flex items-center gap-2 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 px-3 py-2 text-left hover:border-rose-400 transition-colors"
              >
                <span
                  className={`flex h-7 w-7 items-center justify-center rounded-xl ${
                    activeAlerts.length > 0
                      ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                      : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  <WifiOff className="h-3.5 w-3.5" />
                </span>
                <div>
                  <p className="font-mono-num text-xs font-extrabold text-slate-900 dark:text-white leading-none">
                    {activeAlerts.length}
                  </p>
                  <p className="text-[10px] font-semibold text-slate-500 mt-0.5">Offline Now</p>
                </div>
              </button>

              {isOsActive && !pushDeviceRegistered && webPushAvailable && (
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={() => void handleEnableDevicePushOnly()}
                  className="inline-flex items-center gap-1.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2.5 text-xs font-extrabold shadow-xs transition-all touch-manipulation"
                >
                  <Smartphone className="h-3.5 w-3.5" />
                  Register Device
                </button>
              )}

              <button
                type="button"
                disabled={pushBusy}
                onClick={() => void handleToggleMaster()}
                className={`inline-flex items-center gap-1.5 rounded-2xl px-4 py-2.5 text-xs font-extrabold text-white shadow-sm transition-all active:scale-95 disabled:opacity-60 touch-manipulation ${
                  isOsActive
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700'
                }`}
              >
                {isOsActive ? <BellOff className="h-3.5 w-3.5" /> : <BellRing className="h-3.5 w-3.5" />}
                {pushBusy ? 'Updating...' : isOsActive ? 'Pause This Device' : 'Enable Push ON'}
              </button>
            </div>
          </div>

          {/* Quick Toggle Strip — 1-Tap Instant Controls */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 pt-3 border-t border-slate-200/70 dark:border-slate-800/80">
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/75 dark:border-slate-800 bg-white/75 dark:bg-slate-900/60 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 truncate">
                {prefs.soundEnabled ? (
                  <Volume2 className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                )}
                Sound
              </span>
              <ToggleSwitch
                size="sm"
                tone="sky"
                checked={prefs.soundEnabled}
                onChange={(next) => onUpdatePrefs({ ...prefs, soundEnabled: next })}
                ariaLabel="Toggle notification sound"
              />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/75 dark:border-slate-800 bg-white/75 dark:bg-slate-900/60 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 truncate">
                <Megaphone className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                Admin Notice
              </span>
              <ToggleSwitch
                size="sm"
                tone="amber"
                checked={adminNoticeEnabled}
                onChange={handleToggleAdminNotice}
                ariaLabel="Toggle Admin Notice notifications"
              />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/75 dark:border-slate-800 bg-white/75 dark:bg-slate-900/60 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 truncate">
                <Bell className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                In-App Popup
              </span>
              <ToggleSwitch
                size="sm"
                tone="indigo"
                disabled={!isAdmin}
                checked={autoPushConfig.inAppPopupsEnabled !== false}
                onChange={(next) => handleToggleAutoPushPatch({ inAppPopupsEnabled: next })}
                ariaLabel="Toggle In-App Live Popups"
              />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/75 dark:border-slate-800 bg-white/75 dark:bg-slate-900/60 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 truncate">
                <Zap className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                Auto Push
              </span>
              <ToggleSwitch
                size="sm"
                tone="emerald"
                disabled={!isAdmin}
                checked={autoPushConfig.enabled}
                onChange={(next) => handleToggleAutoPushPatch({ enabled: next })}
                ariaLabel="Toggle Auto Network Push"
              />
            </div>

            <button
              type="button"
              onClick={() => void handleSendTestNotification()}
              className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 rounded-2xl border border-sky-400/40 bg-sky-500/10 hover:bg-sky-500/20 px-3 py-2 text-[11px] font-extrabold text-sky-700 dark:text-sky-300 transition-colors touch-manipulation"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Test Popup
            </button>
          </div>
        </div>

        {/* Status Toast / Feedback Banner */}
        {statusMsg && (
          <div
            role="status"
            className="glass-panel rounded-2xl border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/35 px-4 py-2.5 flex items-center justify-between gap-3 text-xs font-semibold text-emerald-950 dark:text-emerald-100"
          >
            <span>{statusMsg}</span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              aria-label="Dismiss status message"
              className="rounded-lg p-1 text-emerald-700/70 hover:text-emerald-900 dark:text-emerald-300 shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Clean 5-Tab Navigation Bar + Quick Links */}
        <div className="glass-panel rounded-2xl p-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar sm:flex-wrap">
            {pageTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-extrabold transition-all whitespace-nowrap shrink-0 touch-manipulation ${
                  tab.isSelected
                    ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800/80'
                }`}
              >
                {renderTabIcon(tab.icon)}
                <span>{tab.label}</span>
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 font-mono-num text-[10px] font-extrabold ${
                      tab.isSelected
                        ? 'bg-white/22 text-white'
                        : tab.badgeTone === 'rose'
                          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          : tab.badgeTone === 'emerald'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : tab.badgeTone === 'indigo'
                              ? 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300'
                              : 'bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="hidden lg:flex items-center gap-1.5 pr-1 shrink-0">
            {onOpenDiagram && (
              <button
                type="button"
                onClick={onOpenDiagram}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white/85 dark:bg-slate-900/75 px-3 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:border-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors"
              >
                <Network className="h-3.5 w-3.5 text-emerald-600" />
                Diagram
              </button>
            )}
            {onOpenMikrotik && (
              <button
                type="button"
                onClick={onOpenMikrotik}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white/85 dark:bg-slate-900/75 px-3 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:border-sky-400 hover:text-sky-700 dark:hover:text-sky-300 transition-colors"
              >
                <Radio className="h-3.5 w-3.5 text-sky-600" />
                MikroTik
              </button>
            )}
          </div>
        </div>

        {/* TAB 1: CUSTOM PUSH COMPOSER & HISTORY */}
        {activeTab === 'broadcast' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {isAdmin && (
              <div className="lg:col-span-7 glass-panel rounded-3xl p-4 sm:p-5">
                {broadcastComposerForm}
              </div>
            )}
            <div
              className={`${
                isAdmin ? 'lg:col-span-5' : 'lg:col-span-12'
              } glass-panel rounded-3xl p-4 sm:p-5`}
            >
              {broadcastHistoryBlock}
            </div>
          </div>
        )}

        {/* TAB 2: ROLE-WISE & INDIVIDUAL STAFF PERMISSION MATRIX */}
        {activeTab === 'rules' && isAdmin && (
          <div className="space-y-4">
            {/* Full-Width Role-Wise Notification Matrix */}
            <section className="glass-panel rounded-3xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200/70 dark:border-slate-800">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
                    <Users className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
                      Role-Wise Notification Permissions
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Technician, Accounts, Collector বা Admin — কোন রোল কোন কোন মেসেজ ও Admin Notice পাবে তা ১ ক্লিকে সেট করুন
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleApplyRolePreset('recommended')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 px-3 py-1.5 text-[11px] font-extrabold text-indigo-700 dark:text-indigo-300 transition-colors"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Smart Preset
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApplyRolePreset('all_on')}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white/85 dark:bg-slate-800 px-3 py-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:border-emerald-400 transition-colors"
                  >
                    All ON
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[540px]">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 pr-3">Department / Role</th>
                      <th className="py-2.5 px-2 text-center">Offline Alert</th>
                      <th className="py-2.5 px-2 text-center">2nd Reminder</th>
                      <th className="py-2.5 px-2 text-center">Back Online</th>
                      <th className="py-2.5 pl-2 text-center">Admin Notice</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/70">
                    {MANAGED_NOTIFICATION_ROLES.map((role) => {
                      const r = resolvedRoleRules[role];
                      const meta: Record<
                        EmployeeRole,
                        { title: string; subtitle: string; badge: string }
                      > = {
                        Admin: {
                          title: 'Admin',
                          subtitle: 'ম্যানেজমেন্ট ও ফুল কন্ট্রোল',
                          badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
                        },
                        Support: {
                          title: 'Support (Technician)',
                          subtitle: 'ফাইবার, TJ ও লাইন মেইনটেন্যান্স টিম',
                          badge: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
                        },
                        Accounts: {
                          title: 'Accounts',
                          subtitle: 'বিলিং ও অফিস হিসাব বিভাগ',
                          badge: 'bg-violet-500/12 text-violet-700 dark:text-violet-300',
                        },
                        Collector: {
                          title: 'Collector',
                          subtitle: 'ফিল্ড বিল কালেকশন টিম',
                          badge: 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
                        },
                        Custom: {
                          title: 'Custom Role',
                          subtitle: 'অন্যান্য কাস্টম স্টাফ',
                          badge: 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
                        },
                      };
                      const info = meta[role];
                      const channelCols: Array<{
                        key: keyof NotificationChannelPrefs;
                        tone: 'rose' | 'amber' | 'emerald' | 'indigo';
                        label: string;
                      }> = [
                        { key: 'offlineAlert', tone: 'rose', label: `${role} offline alert` },
                        { key: 'stillOfflineReminder', tone: 'amber', label: `${role} 2nd reminder` },
                        { key: 'onlineAlert', tone: 'emerald', label: `${role} back online` },
                        { key: 'adminNotice', tone: 'indigo', label: `${role} admin notice` },
                      ];
                      return (
                        <tr
                          key={role}
                          className="hover:bg-white/60 dark:hover:bg-slate-900/40 transition-colors"
                        >
                          <td className="py-3 pr-3">
                            <div className="flex items-center gap-2.5">
                              <span
                                className={`rounded-xl px-2.5 py-1 text-[11px] font-extrabold whitespace-nowrap ${info.badge}`}
                              >
                                {info.title}
                              </span>
                              <span className="hidden sm:inline text-[11px] text-slate-500 dark:text-slate-400">
                                {info.subtitle}
                              </span>
                            </div>
                          </td>
                          {channelCols.map((ch) => (
                            <td key={ch.key} className="py-3 px-2 text-center">
                              <div className="inline-flex items-center justify-center">
                                <ToggleSwitch
                                  size="sm"
                                  tone={ch.tone}
                                  checked={r[ch.key]}
                                  onChange={() => handleToggleRoleChannel(role, ch.key)}
                                  ariaLabel={ch.label}
                                />
                              </div>
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Bottom 2-Column Grid: Individual Staff Custom Rules + Escalation Routing */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* Individual Staff Custom Notification Rules */}
              <section className="lg:col-span-7 glass-panel rounded-3xl p-4 sm:p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-slate-800">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-teal-500/12 text-teal-600 dark:text-teal-400 border border-teal-500/20">
                      <SlidersHorizontal className="h-4 w-4" />
                    </span>
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
                        Individual Staff Rules ({filteredActiveStaff.length})
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        আলাদা কোনো কর্মচারীর মেসেজ বদলাতে যেকোনো পিল-এ ক্লিক করুন
                      </p>
                    </div>
                  </div>
                </div>

                {/* Search + Role Filter Pills */}
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="search"
                      value={staffRuleSearch}
                      onChange={(e) => setStaffRuleSearch(e.target.value)}
                      placeholder="কর্মচারীর নাম বা মোবাইল খুঁজুন..."
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8.5 pr-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-teal-500/30"
                    />
                  </div>
                  <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                    {(['all', 'Support', 'Accounts', 'Collector', 'Admin'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setStaffRoleFilter(r)}
                        className={`rounded-xl px-2.5 py-1.5 text-[11px] font-extrabold whitespace-nowrap transition-colors ${
                          staffRoleFilter === r
                            ? 'bg-teal-600 text-white shadow-2xs'
                            : 'bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {r === 'all' ? 'All' : r === 'Support' ? 'Tech' : r}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                  {filteredActiveStaff.length === 0 ? (
                    <p className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 py-8 text-center text-xs text-slate-500">
                      এই ফিল্টারে কোনো সক্রিয় কর্মচারী পাওয়া যায়নি।
                    </p>
                  ) : (
                    filteredActiveStaff.map((emp) => {
                      const hasCustom = Boolean(resolvedEmployeeRules[emp.id]);
                      const effective = resolveEmployeeNotificationChannels(emp, {
                        roleNotificationRules: resolvedRoleRules,
                        employeeNotificationRules: resolvedEmployeeRules,
                      });
                      const notifPermOff =
                        emp.role !== 'Admin' && emp.permissions.notifications === false;
                      const channelDefs: Array<{
                        key: keyof NotificationChannelPrefs;
                        label: string;
                        activeCls: string;
                      }> = [
                        { key: 'offlineAlert', label: 'Offline', activeCls: 'bg-rose-600 text-white border-rose-600' },
                        { key: 'stillOfflineReminder', label: '2nd Alert', activeCls: 'bg-amber-500 text-white border-amber-500' },
                        { key: 'onlineAlert', label: 'Online', activeCls: 'bg-emerald-600 text-white border-emerald-600' },
                        { key: 'adminNotice', label: 'Notice', activeCls: 'bg-indigo-600 text-white border-indigo-600' },
                      ];
                      return (
                        <div
                          key={emp.id}
                          className={`rounded-2xl border p-3.5 space-y-2.5 transition-colors ${
                            hasCustom
                              ? 'border-teal-400/55 bg-teal-500/[0.05] dark:bg-teal-950/20'
                              : 'border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/65'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-slate-800 to-slate-700 dark:from-slate-700 dark:to-slate-800 text-[11px] font-extrabold text-white">
                                {getInitials(emp.name)}
                              </span>
                              <div className="min-w-0">
                                <p className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                                  {emp.name}{' '}
                                  <span className="ml-1 rounded-md bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                                    {emp.role === 'Support' ? 'Technician' : emp.role}
                                  </span>
                                </p>
                                {notifPermOff && (
                                  <p className="text-[10px] font-bold text-rose-600 dark:text-rose-400 mt-0.5">
                                    Employees পেজ থেকে Notifications OFF আছে
                                  </p>
                                )}
                              </div>
                            </div>
                            <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800 p-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleToggleEmployeeCustomMode(emp, false)}
                                className={`rounded-lg px-2.5 py-1 text-[10px] font-extrabold transition-colors ${
                                  !hasCustom
                                    ? 'bg-white dark:bg-slate-900 text-slate-800 dark:text-white shadow-2xs'
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                Role Default
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleEmployeeCustomMode(emp, true)}
                                className={`rounded-lg px-2.5 py-1 text-[10px] font-extrabold transition-colors ${
                                  hasCustom
                                    ? 'bg-teal-600 text-white shadow-2xs'
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                Custom
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                            {channelDefs.map((ch) => {
                              const on = effective[ch.key];
                              return (
                                <button
                                  key={ch.key}
                                  type="button"
                                  disabled={notifPermOff}
                                  onClick={() => handleToggleEmployeeChannel(emp, ch.key)}
                                  className={`rounded-xl border px-2 py-1.5 text-[10.5px] font-extrabold transition-all active:scale-95 disabled:opacity-40 touch-manipulation ${
                                    on
                                      ? hasCustom
                                        ? ch.activeCls
                                        : 'border-emerald-500/35 bg-emerald-500/12 text-emerald-800 dark:text-emerald-300'
                                      : 'border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {ch.label} · {on ? 'ON' : 'OFF'}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {/* Delayed Staff Escalation Routing */}
              <section className="lg:col-span-5 glass-panel rounded-3xl p-4 sm:p-5 space-y-3.5">
                <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200/70 dark:border-slate-800">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-sky-500/12 text-sky-600 dark:text-sky-400 border border-sky-500/20">
                      <ShieldCheck className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
                        Delayed Escalation Routing
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                        চালু করলে Admin সাথে সাথে পাবেন এবং সিলেক্ট করা স্টাফরা নির্ধারিত সময় পর এলার্ট পাবেন।
                      </p>
                    </div>
                  </div>
                  <ToggleSwitch
                    tone="sky"
                    checked={employeeRoutingEnabledDraft}
                    onChange={setEmployeeRoutingEnabledDraft}
                    ariaLabel="Toggle employee escalation routing"
                  />
                </div>

                {employeeRoutingEnabledDraft ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">
                        Permitted Staff ({staffWithNotifPerm.length})
                      </span>
                      {staffWithoutNotifPerm.length > 0 && (
                        <span className="text-[10.5px] font-semibold text-slate-400">
                          {staffWithoutNotifPerm.length} disabled in Employees
                        </span>
                      )}
                    </div>

                    {staffWithNotifPerm.length === 0 ? (
                      <p className="rounded-2xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/75 dark:bg-amber-950/20 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                        স্টাফদের রাউট করতে আগে <strong>Employees</strong> পেজ থেকে তাদের <strong>Notifications</strong> পারমিশন ON করুন।
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                        {staffWithNotifPerm.map((emp) => {
                          const delay = employeeRouteDrafts[emp.id];
                          const selected = Boolean(delay);
                          const currentDelay = delay || { hours: '0', minutes: '0' };
                          return (
                            <div
                              key={emp.id}
                              className={`flex flex-wrap items-center gap-2 rounded-2xl border p-2.5 transition-colors ${
                                selected
                                  ? 'border-sky-400/50 bg-sky-500/[0.06] dark:bg-sky-950/25'
                                  : 'border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60'
                              }`}
                            >
                              <ToggleSwitch
                                size="sm"
                                tone="sky"
                                checked={selected}
                                onChange={(next) =>
                                  setEmployeeRouteDrafts((prev) => {
                                    const copy = { ...prev };
                                    if (next) copy[emp.id] = { hours: '0', minutes: '5' };
                                    else delete copy[emp.id];
                                    return copy;
                                  })
                                }
                                ariaLabel={`Route alerts to ${emp.name}`}
                              />
                              <div className="min-w-[100px] flex-1">
                                <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                  {emp.name}
                                </p>
                                <p className="text-[10px] font-semibold text-slate-500">
                                  {emp.role === 'Support' ? 'Technician' : emp.role}
                                </p>
                              </div>
                              <label className="flex items-center gap-1 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                                ঘণ্টা
                                <input
                                  type="number"
                                  min="0"
                                  max="24"
                                  value={currentDelay.hours}
                                  disabled={!selected}
                                  onChange={(e) =>
                                    setEmployeeRouteDrafts((prev) => ({
                                      ...prev,
                                      [emp.id]: { ...currentDelay, hours: e.target.value },
                                    }))
                                  }
                                  className="w-11 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-1 py-1 text-center font-mono-num text-xs font-bold disabled:opacity-40"
                                />
                              </label>
                              <label className="flex items-center gap-1 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                                মিনিট
                                <input
                                  type="number"
                                  min="0"
                                  max="59"
                                  value={currentDelay.minutes}
                                  disabled={!selected}
                                  onChange={(e) =>
                                    setEmployeeRouteDrafts((prev) => ({
                                      ...prev,
                                      [emp.id]: { ...currentDelay, minutes: e.target.value },
                                    }))
                                  }
                                  className="w-11 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-1 py-1 text-center font-mono-num text-xs font-bold disabled:opacity-40"
                                />
                              </label>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/75 dark:bg-amber-950/20 p-3">
                      <span className="flex-1 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                        2nd Still-Offline Follow-up
                      </span>
                      <label className="flex items-center gap-1 text-[10px] font-semibold">
                        ঘণ্টা
                        <input
                          type="number"
                          min="0"
                          max="24"
                          value={followupDelayDraft.hours}
                          onChange={(e) =>
                            setFollowupDelayDraft((prev) => ({ ...prev, hours: e.target.value }))
                          }
                          className="w-11 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-1 py-1 text-center font-mono-num text-xs font-bold"
                        />
                      </label>
                      <label className="flex items-center gap-1 text-[10px] font-semibold">
                        মিনিট
                        <input
                          type="number"
                          min="0"
                          max="59"
                          value={followupDelayDraft.minutes}
                          onChange={(e) =>
                            setFollowupDelayDraft((prev) => ({ ...prev, minutes: e.target.value }))
                          }
                          className="w-11 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-1 py-1 text-center font-mono-num text-xs font-bold"
                        />
                      </label>
                    </div>
                  </div>
                ) : (
                  <p className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 p-4 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    বর্তমানে সব অনুমোদিত স্টাফ সাথে সাথে এলার্ট পাচ্ছেন। আপনি চাইলে উপরের সুইচ চালু করে নির্দিষ্ট স্টাফদের জন্য দেরিতে এলার্ট পাঠানোর নিয়ম সেট করতে পারবেন।
                  </p>
                )}

                <div className="flex items-center justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => void handleSaveEmployeeRouting()}
                    disabled={autoPushSaving}
                    className="rounded-xl bg-sky-600 hover:bg-sky-700 px-4 py-2 text-xs font-extrabold text-white shadow-xs disabled:opacity-50"
                  >
                    {autoPushSaving ? 'Saving…' : 'Save Escalation Rules'}
                  </button>
                </div>
              </section>
            </div>
          </div>
        )}

        {/* TAB 3: DEVICES, AUTO-ALERT TIMING & PER-CUSTOMER CONTROL */}
        {(activeTab === 'devices' || (!isAdmin && activeTab === 'rules')) && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Left: Registered Staff Devices with Pause / Re-enable Switch */}
            <section className="lg:col-span-6 glass-panel rounded-3xl p-4 sm:p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-slate-800">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
                    <Smartphone className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
                      {isAdmin ? 'Registered Staff Devices' : 'My Registered Devices'}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      ডিলিট না করেই যেকোনো ফোন বা পিসির নোটিফিকেশন OFF/ON করুন
                    </p>
                  </div>
                </div>
                <span className="rounded-full bg-emerald-500/12 border border-emerald-500/25 px-2.5 py-1 font-mono-num text-[11px] font-extrabold text-emerald-700 dark:text-emerald-300 shrink-0">
                  {activeDevicesCount}/{pushDevices.length} ON
                </span>
              </div>

              {pushDevices.length > 0 && (
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="search"
                      value={deviceSearch}
                      onChange={(e) => setDeviceSearch(e.target.value)}
                      placeholder="নাম, রোল বা ডিভাইস খুঁজুন..."
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8.5 pr-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                  </div>
                  <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-900/70 p-0.5 shrink-0">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'active', label: 'Active' },
                        { id: 'paused', label: 'Paused' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setDeviceStatusFilter(f.id)}
                        className={`rounded-lg px-2.5 py-1 text-[10.5px] font-extrabold transition-colors ${
                          deviceStatusFilter === f.id
                            ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {pushDevices.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 py-10 px-4 text-center space-y-2">
                  <Smartphone className="h-7 w-7 mx-auto text-slate-300 dark:text-slate-600" />
                  <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                    এখনো কোনো ডিভাইস Push-এ রেজিস্টার হয়নি
                  </p>
                  <p className="text-[11px] text-slate-500">
                    উপরের <strong>Enable Push ON</strong> বাটনে ক্লিক করে এই ফোন/পিসি যুক্ত করুন।
                  </p>
                </div>
              ) : filteredDevices.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 py-8 text-center text-xs text-slate-500">
                  এই ফিল্টারে কোনো ডিভাইস পাওয়া যায়নি।
                </p>
              ) : (
                <div className="space-y-2 max-h-[500px] overflow-y-auto pr-1">
                  {filteredDevices.map((dev) => {
                    const deviceOn = dev.enabled !== false;
                    const isDesktop = /windows|mac|linux|chrome|edge|desktop|pc/i.test(
                      dev.deviceLabel
                    );
                    return (
                      <div
                        key={dev.id}
                        className={`flex items-center justify-between gap-3 rounded-2xl border px-3.5 py-3 transition-colors ${
                          deviceOn
                            ? 'bg-white/90 dark:bg-slate-900/75 border-slate-200/80 dark:border-slate-800'
                            : 'bg-slate-100/80 dark:bg-slate-900/40 border-rose-300/45 dark:border-rose-900/45'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                              deviceOn
                                ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                                : 'bg-rose-500/10 text-rose-500 dark:text-rose-400'
                            }`}
                          >
                            {isDesktop ? (
                              <Monitor className="h-4 w-4" />
                            ) : (
                              <Smartphone className="h-4 w-4" />
                            )}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                                {dev.employeeName}
                              </p>
                              <span className="rounded-md bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                                {dev.employeeRole === 'Support' ? 'Technician' : dev.employeeRole}
                              </span>
                              {!deviceOn && (
                                <span className="rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[9.5px] font-extrabold text-rose-700 dark:text-rose-300">
                                  Paused
                                </span>
                              )}
                            </div>
                            <p className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {dev.deviceLabel} · {formatRelativeTime(dev.lastUsedAt)}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <ToggleSwitch
                            size="sm"
                            tone="emerald"
                            disabled={togglingDeviceId === dev.id}
                            checked={deviceOn}
                            onChange={() => void handleToggleDeviceEnabled(dev)}
                            ariaLabel={`Toggle notifications for ${dev.employeeName} ${dev.deviceLabel}`}
                          />
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveDevice(dev.id)}
                              title="Remove device"
                              className="rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 p-1.5 transition-colors touch-manipulation"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Right: Auto-Alert Timing & Per-Customer Control (Admin) OR Personal Settings (Staff) */}
            <div className="lg:col-span-6 space-y-4">
              {isAdmin ? (
                <>
                  {/* Auto-Push Timing & Event Channels */}
                  <section className="glass-panel rounded-3xl p-4 sm:p-5 space-y-4">
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-slate-800">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                          <Clock className="h-4 w-4" />
                        </span>
                        <div>
                          <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
                            Auto-Alert Scope &amp; Timing
                          </h3>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            কখন প্রথম এলার্ট ও কখন ২য় রিমাইন্ডার যাবে তা সেট করুন
                          </p>
                        </div>
                      </div>
                      <ToggleSwitch
                        tone="emerald"
                        checked={autoPushConfig.enabled}
                        onChange={(next) => handleToggleAutoPushPatch({ enabled: next })}
                        ariaLabel="Toggle Auto-Push"
                      />
                    </div>

                    {/* Global Channel Switches */}
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/70 px-3 py-2.5">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                          <WifiOff className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                          Offline Alert
                        </span>
                        <ToggleSwitch
                          size="sm"
                          tone="rose"
                          disabled={!autoPushConfig.enabled}
                          checked={autoPushConfig.notifyConnectionDown}
                          onChange={(next) =>
                            handleToggleAutoPushPatch({
                              notifyConnectionDown: next,
                              linkDownScope: next
                                ? autoPushConfig.linkDownScope === 'off'
                                  ? 'all'
                                  : autoPushConfig.linkDownScope
                                : 'off',
                            })
                          }
                          ariaLabel="Toggle Offline Alert"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/70 px-3 py-2.5">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                          <Wifi className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                          Back Online
                        </span>
                        <ToggleSwitch
                          size="sm"
                          tone="emerald"
                          disabled={!autoPushConfig.enabled}
                          checked={autoPushConfig.notifyConnectionOnline}
                          onChange={(next) =>
                            handleToggleAutoPushPatch({ notifyConnectionOnline: next })
                          }
                          ariaLabel="Toggle Back Online Alert"
                        />
                      </div>
                    </div>

                    {/* Scope Selector */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-extrabold text-slate-700 dark:text-slate-300">
                          Link-Down Scope
                        </span>
                        <span className="font-mono-num text-[11px] font-bold text-amber-700 dark:text-amber-300">
                          {smsAlertEnabledCount} Customers Active
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/70 p-1">
                        {(
                          [
                            { id: 'all', label: 'All Users' },
                            { id: 'specific', label: 'Specific Only' },
                            { id: 'off', label: 'Off' },
                          ] as Array<{ id: LinkDownAlertScope; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              handleToggleAutoPushPatch({
                                linkDownScope: opt.id,
                                notifyConnectionDown: opt.id !== 'off',
                              })
                            }
                            className={`rounded-xl py-2 text-xs font-extrabold transition-all touch-manipulation ${
                              autoPushConfig.linkDownScope === opt.id
                                ? opt.id === 'off'
                                  ? 'bg-slate-700 text-white shadow-xs'
                                  : 'bg-amber-600 text-white shadow-xs'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 1st Alert Delay & 2nd Still-Offline Reminder */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                            1st Alert Delay
                          </span>
                          <span className="font-mono-num text-[11px] font-extrabold text-emerald-700 dark:text-emerald-300">
                            {formatOfflineDelayLabel(autoPushConfig.offlineNotifyDelaySec)}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {[
                            { sec: 0, label: 'Instant' },
                            { sec: 60, label: '1m' },
                            { sec: 120, label: '2m' },
                            { sec: 300, label: '5m' },
                            { sec: 600, label: '10m' },
                            { sec: 900, label: '15m' },
                          ].map((opt) => {
                            const active =
                              clampOfflineNotifyDelaySec(autoPushConfig.offlineNotifyDelaySec) ===
                              opt.sec;
                            return (
                              <button
                                key={opt.sec}
                                type="button"
                                onClick={() =>
                                  handleToggleAutoPushPatch({ offlineNotifyDelaySec: opt.sec })
                                }
                                className={`rounded-lg px-2 py-1 text-[11px] font-bold transition-colors ${
                                  active
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                            2nd Still-Offline
                          </span>
                          <span className="font-mono-num text-[11px] font-extrabold text-amber-700 dark:text-amber-300">
                            {(autoPushConfig.stillOfflineFollowupDelaySec || 0) > 0
                              ? formatOfflineDelayLabel(autoPushConfig.stillOfflineFollowupDelaySec)
                              : 'Off'}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {[
                            { sec: 0, label: 'Off' },
                            { sec: 300, label: '5m' },
                            { sec: 600, label: '10m' },
                            { sec: 900, label: '15m' },
                            { sec: 1800, label: '30m' },
                            { sec: 3600, label: '1h' },
                            { sec: 7200, label: '2h' },
                          ].map((opt) => {
                            const active =
                              (autoPushConfig.stillOfflineFollowupDelaySec || 0) === opt.sec;
                            return (
                              <button
                                key={opt.sec}
                                type="button"
                                onClick={() =>
                                  handleToggleAutoPushPatch({
                                    stillOfflineFollowupDelaySec: opt.sec,
                                  })
                                }
                                className={`rounded-lg px-2 py-1 text-[11px] font-bold transition-colors ${
                                  active
                                    ? opt.sec === 0
                                      ? 'bg-slate-700 text-white'
                                      : 'bg-amber-500 text-white'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* Per-Customer Mute / Allow */}
                  {(autoPushConfig.linkDownScope === 'specific' ||
                    autoPushConfig.linkDownScope === 'all') && (
                    <section className="glass-panel rounded-3xl p-4 sm:p-5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                          {autoPushConfig.linkDownScope === 'specific'
                            ? 'Specific Customer Alerts'
                            : 'Per-Customer Mute / Allow'}
                        </h3>
                        <span className="rounded-full bg-amber-500/12 px-2.5 py-0.5 font-mono-num text-[11px] font-extrabold text-amber-700 dark:text-amber-300">
                          {smsAlertEnabledCount} ON
                        </span>
                      </div>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                        <input
                          type="search"
                          value={smsCustSearch}
                          onChange={(e) => setSmsCustSearch(e.target.value)}
                          placeholder="কাস্টমার নাম / PPPoE / ID / মোবাইল খুঁজুন..."
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8.5 pr-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-amber-500/30"
                        />
                      </div>
                      <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                        {specificAlertCustomers.map((c) => {
                          const scope = autoPushConfig.linkDownScope || 'all';
                          const isOn = isCustomerNotificationEnabled(scope, c);
                          return (
                            <div
                              key={c.id}
                              className="flex items-center justify-between gap-2 rounded-xl bg-white/85 dark:bg-slate-900/75 border border-slate-200/75 dark:border-slate-800 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-slate-800 dark:text-slate-100 truncate">
                                  {c.name}
                                </p>
                                <p className="font-mono-num text-[10.5px] text-slate-500 truncate">
                                  {c.pppoeUsername || c.custId} · {c.mobile}
                                </p>
                              </div>
                              {onToggleCustomerLinkDownAlert && (
                                <ToggleSwitch
                                  size="sm"
                                  tone="amber"
                                  disabled={togglingSmsCustId === c.id}
                                  checked={isOn}
                                  onChange={async () => {
                                    setTogglingSmsCustId(c.id);
                                    try {
                                      if (scope === 'specific') {
                                        await onToggleCustomerLinkDownAlert(c.id, {
                                          enabled: !Boolean(c.linkDownSmsEnabled),
                                        });
                                      } else {
                                        await onToggleCustomerLinkDownAlert(c.id, {
                                          muted: !Boolean(c.linkDownMuted),
                                        });
                                      }
                                    } finally {
                                      setTogglingSmsCustId(null);
                                    }
                                  }}
                                  ariaLabel={`Toggle alert for ${c.name}`}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              ) : (
                <section className="glass-panel rounded-3xl p-4 sm:p-5 space-y-3">
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    My Alert Preferences
                  </h3>
                  <div className="flex items-center justify-between gap-3 rounded-2xl bg-white/85 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3.5 py-3">
                    <div className="flex items-center gap-2.5">
                      <WifiOff className="h-4 w-4 text-rose-600 shrink-0" />
                      <div>
                        <p className="text-xs font-bold text-slate-900 dark:text-white">
                          Connection Down / Offline
                        </p>
                        <p className="text-[11px] text-slate-500">
                          কার কানেকশন বন্ধ হচ্ছে (লাইভ নোটিফিকেশন)
                        </p>
                      </div>
                    </div>
                    <ToggleSwitch
                      tone="rose"
                      checked={prefs.notifyConnectionDown}
                      onChange={(next) =>
                        onUpdatePrefs({ ...prefs, notifyConnectionDown: next })
                      }
                      ariaLabel="Toggle Connection Down notifications"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-2xl bg-white/85 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3.5 py-3">
                    <div className="flex items-center gap-2.5">
                      <Wifi className="h-4 w-4 text-emerald-600 shrink-0" />
                      <div>
                        <p className="text-xs font-bold text-slate-900 dark:text-white">
                          User Back Online
                        </p>
                        <p className="text-[11px] text-slate-500">
                          কে পুনরায় অনলাইন হচ্ছে (লাইভ নোটিফিকেশন)
                        </p>
                      </div>
                    </div>
                    <ToggleSwitch
                      tone="emerald"
                      checked={prefs.notifyConnectionOnline}
                      onChange={(next) =>
                        onUpdatePrefs({ ...prefs, notifyConnectionOnline: next })
                      }
                      ariaLabel="Toggle Back Online notifications"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-2xl bg-white/85 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3.5 py-3">
                    <div className="flex items-center gap-2.5">
                      <Megaphone className="h-4 w-4 text-amber-600 shrink-0" />
                      <div>
                        <p className="text-xs font-bold text-slate-900 dark:text-white">
                          Admin Notice Notification
                        </p>
                        <p className="text-[11px] text-slate-500">
                          অ্যাডমিন নোটিশ পপআপ ও সাউন্ড
                        </p>
                      </div>
                    </div>
                    <ToggleSwitch
                      tone="amber"
                      checked={prefs.notifyAdminNotice !== false}
                      onChange={(next) =>
                        onUpdatePrefs({ ...prefs, notifyAdminNotice: next })
                      }
                      ariaLabel="Toggle Admin Notice notifications"
                    />
                  </div>
                </section>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: LIVE FEED & ACTIVE OFFLINE ISSUES */}
        {isFeedTab && (
          <div className="glass-panel rounded-3xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200/70 dark:border-slate-800">
              <div className="inline-flex items-center rounded-xl border border-slate-200/90 dark:border-slate-700 bg-slate-100/75 dark:bg-slate-900/65 p-1">
                <button
                  type="button"
                  onClick={() => setActiveTab('active')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold transition-colors ${
                    activeTab === 'active'
                      ? 'bg-rose-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <WifiOff className="h-3.5 w-3.5" />
                  Active Offline ({activeAlerts.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('events')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold transition-colors ${
                    activeTab === 'events'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Bell className="h-3.5 w-3.5" />
                  Live Event Log ({events.length})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial justify-end">
                <div className="relative min-w-[180px] flex-1 sm:w-56 sm:flex-initial">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="search"
                    value={feedSearch}
                    onChange={(e) => setFeedSearch(e.target.value)}
                    placeholder="নাম, PPPoE, TJ বা Core খুঁজুন..."
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8.5 pr-3 py-1.5 text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500/30"
                  />
                </div>
                {isAdmin && activeTab === 'events' && events.length > 0 && (
                  <button
                    type="button"
                    disabled={quickSendingId === '__all_events__'}
                    onClick={() => void handleSendRecentLiveLogSummary()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 px-3 py-1.5 text-xs font-extrabold text-white shadow-xs"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {quickSendingId === '__all_events__' ? 'Sending...' : 'Push Log'}
                  </button>
                )}
                {isAdmin && activeTab === 'active' && activeAlerts.length > 0 && (
                  <button
                    type="button"
                    disabled={quickSendingId === '__all_active__'}
                    onClick={() => void handleSendAllActiveIssues()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-rose-600 to-amber-600 hover:from-rose-700 hover:to-amber-700 disabled:opacity-60 px-3 py-1.5 text-xs font-extrabold text-white shadow-xs"
                  >
                    <Megaphone className="h-3.5 w-3.5" />
                    {quickSendingId === '__all_active__'
                      ? 'Sending...'
                      : `Push All ${activeAlerts.length}`}
                  </button>
                )}
                {activeTab === 'events' && unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={onMarkAllRead}
                    className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    Mark Read
                  </button>
                )}
                {activeTab === 'events' && events.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearEvents}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clear
                  </button>
                )}
              </div>
            </div>

            {filteredFeedItems.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 py-10 px-4 text-center">
                <BellOff className="h-7 w-7 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                  {feedSearch.trim()
                    ? 'সার্চ অনুযায়ী কোনো এলার্ট পাওয়া যায়নি'
                    : activeTab === 'events'
                      ? 'কোনো নতুন লাইভ ইভেন্ট এখনো আসেনি'
                      : 'এই মুহূর্তে কোনো অফলাইন/লিংক-ডাউন ইস্যু নেই'}
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  {activeTab === 'events'
                    ? 'Test Popup বা MikroTik লাইভ সিঙ্ক হলে এখানে এলার্ট দেখাবে।'
                    : 'সব PPPoE কানেকশন স্বাভাবিক রয়েছে।'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {filteredFeedItems.map((item) => {
                  const stripe =
                    item.type === 'admin_broadcast'
                      ? 'bg-indigo-500'
                      : item.type === 'connection_down'
                        ? 'bg-rose-500'
                        : item.type === 'db_high'
                          ? 'bg-amber-500'
                          : 'bg-emerald-500';
                  return (
                    <div
                      key={item.id}
                      className="relative overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/90 dark:bg-slate-900/75 pl-4 pr-3.5 py-3.5 space-y-2.5 shadow-2xs"
                    >
                      <span className={`absolute inset-y-0 left-0 w-1 ${stripe}`} />
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div
                            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                              item.type === 'admin_broadcast'
                                ? 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-400'
                                : item.type === 'connection_down'
                                  ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                                  : item.type === 'db_high'
                                    ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                                    : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                            }`}
                          >
                            {item.type === 'admin_broadcast' ? (
                              <Megaphone className="h-4 w-4" />
                            ) : item.type === 'connection_down' ? (
                              <WifiOff className="h-4 w-4" />
                            ) : item.type === 'db_high' ? (
                              <Activity className="h-4 w-4" />
                            ) : (
                              <Wifi className="h-4 w-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                              {item.type === 'admin_broadcast' ? item.title : item.customerName}
                            </p>
                            {item.type === 'admin_broadcast' ? (
                              <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug whitespace-pre-wrap">
                                {item.body}
                              </p>
                            ) : (
                              <>
                                {item.pppoeUsername && (
                                  <p className="font-mono-num text-[11px] font-bold text-emerald-700 dark:text-emerald-400 truncate">
                                    {item.pppoeUsername}
                                  </p>
                                )}
                                <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
                                  {item.ponPort ? `${item.ponPort}` : ''}
                                  {item.tjLabel ? ` · ${item.tjLabel}` : ''}
                                  {item.ponPort || item.tjLabel ? ' · ' : ''}
                                  <strong>{item.statusLabel}</strong>
                                </p>
                                {(item.tjCoreColor || item.fiberCoreColor) && (
                                  <div className="flex flex-wrap items-center gap-1 mt-1.5">
                                    {item.tjCoreColor && (
                                      <span className="rounded-md bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300">
                                        TJ Core: {item.tjCoreColor}
                                      </span>
                                    )}
                                    {item.fiberCoreColor && (
                                      <span className="rounded-md bg-teal-500/12 px-1.5 py-0.5 text-[10px] font-bold text-teal-700 dark:text-teal-300">
                                        Drop: {item.fiberCoreColor}
                                        {item.splitterPort ? ` · P${item.splitterPort}` : ''}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                        <span className="font-mono-num text-[10px] font-semibold text-slate-400 shrink-0 whitespace-nowrap">
                          {formatRelativeTime(item.timestamp)}
                        </span>
                      </div>

                      {isAdmin && (
                        <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                          <button
                            type="button"
                            disabled={quickSendingId === item.id}
                            onClick={() => void handleQuickSendItem(item)}
                            className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-[11px] font-extrabold transition-all touch-manipulation ${
                              quickSentIds[item.id]
                                ? 'bg-emerald-600 text-white'
                                : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-2xs'
                            }`}
                          >
                            {quickSentIds[item.id] ? (
                              <>
                                <Check className="h-3.5 w-3.5" />
                                Sent to Staff
                              </>
                            ) : (
                              <>
                                <Send className="h-3 w-3" />
                                {quickSendingId === item.id ? 'Sending...' : 'Push to Staff'}
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePrefillFromItem(item)}
                            title="Edit message or choose specific employee"
                            className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:border-indigo-400 touch-manipulation shrink-0"
                          >
                            <Edit3 className="h-3 w-3" />
                            Edit
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 5: MESSAGE TEMPLATE STUDIO, DISCORD WEBHOOK & SMS CHANNELS */}
        {activeTab === 'templates' && isAdmin && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Left: Single Clean Tabbed Template Studio */}
            <section className="lg:col-span-7 glass-panel rounded-3xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-slate-800">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-violet-500/12 text-violet-600 dark:text-violet-400 border border-violet-500/20">
                    <MessageSquare className="h-4 w-4" />
                  </span>
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
                      Alert Message Templates
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Phone Push, Live Popup, Discord ও SMS — সব জায়গায় এই টেমপ্লেট কাজ করবে
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMessageTemplatesDraft(DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES);
                      setTimePeriodsDraft(DEFAULT_TIME_OF_DAY_PERIODS);
                    }}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:border-violet-400"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    disabled={autoPushSaving}
                    onClick={() => void handleSaveMessageTemplates()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 disabled:opacity-60 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-xs"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {autoPushSaving ? 'Saving...' : 'Save Templates'}
                  </button>
                </div>
              </div>

              {/* 3-Tab Template Switcher */}
              <div className="grid grid-cols-3 gap-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/70 p-1">
                {(
                  [
                    {
                      key: 'connection_down',
                      label: '🔴 Link Down',
                      activeCls: 'bg-rose-600 text-white shadow-xs',
                    },
                    {
                      key: 'connection_still_offline',
                      label: '🟠 2nd Reminder',
                      activeCls: 'bg-amber-500 text-white shadow-xs',
                    },
                    {
                      key: 'connection_online',
                      label: '🟢 Back Online',
                      activeCls: 'bg-emerald-600 text-white shadow-xs',
                    },
                  ] as Array<{
                    key: keyof NotificationMessageTemplates;
                    label: string;
                    activeCls: string;
                  }>
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setActiveTemplateKey(item.key)}
                    className={`rounded-xl py-2 px-2 text-xs font-extrabold transition-all touch-manipulation ${
                      activeTemplateKey === item.key
                        ? item.activeCls
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {/* Click-to-Insert Placeholder Chips */}
              <div className="space-y-1.5">
                <p className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                  ক্লিক করে মেসেজে টোকেন যোগ করুন (TJ ও Fiber Core সহ):
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {TEMPLATE_PLACEHOLDER_CHIPS.map((chip) => (
                    <button
                      key={chip.token}
                      type="button"
                      onClick={() =>
                        setMessageTemplatesDraft((prev) => ({
                          ...prev,
                          [activeTemplateSection.type]: {
                            ...prev[activeTemplateSection.type],
                            body: prev[activeTemplateSection.type].body
                              ? `${prev[activeTemplateSection.type].body} ${chip.token}`
                              : chip.token,
                          },
                        }))
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-violet-300/70 dark:border-violet-800/70 bg-violet-50/75 dark:bg-violet-950/30 hover:bg-violet-100 dark:hover:bg-violet-900/40 px-2 py-1 text-[10.5px] font-bold text-violet-800 dark:text-violet-200 transition-colors"
                    >
                      <span className="font-mono-num">{chip.token}</span>
                      <span className="text-[9.5px] opacity-70">· {chip.hint}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Active Template Editor */}
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    {activeTemplateSection.label} — Title
                  </span>
                  <input
                    value={activeTemplate.title}
                    maxLength={240}
                    onChange={(e) =>
                      setMessageTemplatesDraft((prev) => ({
                        ...prev,
                        [activeTemplateSection.type]: {
                          ...prev[activeTemplateSection.type],
                          title: e.target.value,
                        },
                      }))
                    }
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/35"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    {activeTemplateSection.label} — Message Body
                  </span>
                  <textarea
                    value={activeTemplate.body}
                    maxLength={1800}
                    rows={5}
                    onChange={(e) =>
                      setMessageTemplatesDraft((prev) => ({
                        ...prev,
                        [activeTemplateSection.type]: {
                          ...prev[activeTemplateSection.type],
                          body: e.target.value,
                        },
                      }))
                    }
                    className="w-full resize-y rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-xs font-semibold leading-relaxed text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/35"
                  />
                </label>
              </div>

              {/* Dark Phone & Discord Preview Card */}
              <div className="rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-gradient-to-br from-slate-900 to-slate-800 dark:from-slate-950 dark:to-slate-900 p-4 text-white space-y-1.5 shadow-md">
                <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-300">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-emerald-400" />
                    Live Alert Preview ({activeTemplateSection.label})
                  </span>
                  <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-[9.5px]">
                    TJ-02 · Core: Blue
                  </span>
                </div>
                <p className="text-xs font-extrabold text-white">
                  {activeTemplatePreview.title}
                </p>
                <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-200">
                  {activeTemplatePreview.body}
                </p>
              </div>
            </section>

            {/* Right: Discord Live Webhook + Bengali Time Periods + SMS Gateway */}
            <div className="lg:col-span-5 space-y-4">
              {/* Dedicated Discord Live Network Webhook */}
              <section className="glass-panel rounded-3xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200/70 dark:border-slate-800">
                  <div className="min-w-0">
                    <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                      Discord Live Network Webhook
                    </h3>
                    <p className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {discordNetStatus?.configured
                        ? `Connected (${discordNetStatus.source}): ${discordNetStatus.maskedUrl}`
                        : 'Env: DISCORD_NETWORK_WEBHOOK_URL অথবা নিচে পেস্ট করুন'}
                    </p>
                  </div>
                  <ToggleSwitch
                    size="sm"
                    tone="indigo"
                    checked={Boolean(discordNetStatus?.enabled)}
                    onChange={(next) =>
                      void handleSaveDiscordNetworkWebhook({ enabled: next })
                    }
                    ariaLabel="Toggle Discord Live Network Webhook"
                  />
                </div>
                <input
                  type="url"
                  value={discordNetUrlDraft}
                  onChange={(e) => setDiscordNetUrlDraft(e.target.value)}
                  placeholder="https://discord.com/api/webhooks/..."
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      {
                        label: '🔴 Offline',
                        on: discordNetStatus?.notifyOffline ?? true,
                        onClick: () =>
                          void handleSaveDiscordNetworkWebhook({
                            notifyOffline: !(discordNetStatus?.notifyOffline ?? true),
                          }),
                      },
                      {
                        label: '🟠 2nd Alert',
                        on: discordNetStatus?.notifyStillOffline ?? true,
                        onClick: () =>
                          void handleSaveDiscordNetworkWebhook({
                            notifyStillOffline: !(discordNetStatus?.notifyStillOffline ?? true),
                          }),
                      },
                      {
                        label: '🟢 Online',
                        on: discordNetStatus?.notifyOnline ?? true,
                        onClick: () =>
                          void handleSaveDiscordNetworkWebhook({
                            notifyOnline: !(discordNetStatus?.notifyOnline ?? true),
                          }),
                      },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={item.onClick}
                      className={`rounded-xl border py-1.5 px-2 text-[10.5px] font-extrabold transition-colors ${
                        item.on
                          ? 'border-indigo-500/40 bg-indigo-500/12 text-indigo-800 dark:text-indigo-200'
                          : 'border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800 text-slate-500'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={discordNetBusy !== null}
                    onClick={() => void handleSaveDiscordNetworkWebhook()}
                    className="rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 px-3 py-1.5 text-[11px] font-extrabold text-white"
                  >
                    {discordNetBusy === 'save' ? 'Saving...' : 'Save Webhook'}
                  </button>
                  <button
                    type="button"
                    disabled={discordNetBusy !== null || !discordNetStatus?.configured}
                    onClick={() => void handleTestDiscordNetwork('offline')}
                    className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-2.5 py-1.5 text-[10.5px] font-bold text-rose-700 dark:text-rose-300 disabled:opacity-50"
                  >
                    Test Offline
                  </button>
                  <button
                    type="button"
                    disabled={discordNetBusy !== null || !discordNetStatus?.configured}
                    onClick={() => void handleTestDiscordNetwork('still_offline')}
                    className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-1.5 text-[10.5px] font-bold text-amber-800 dark:text-amber-300 disabled:opacity-50"
                  >
                    Test 2nd
                  </button>
                  <button
                    type="button"
                    disabled={discordNetBusy !== null || !discordNetStatus?.configured}
                    onClick={() => void handleTestDiscordNetwork('online')}
                    className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 px-2.5 py-1.5 text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300 disabled:opacity-50"
                  >
                    Test Online
                  </button>
                </div>
              </section>

              {/* Bengali Time-of-Day Periods */}
              <section className="glass-panel rounded-3xl p-4 sm:p-5 space-y-2.5">
                <div>
                  <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                    সময়কাল (সকাল · দুপুর · সন্ধ্যা · রাত · মধ্যরাত)
                  </h3>
                  <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                    পরিবর্তন করে বাম পাশের Save Templates বাটনে ক্লিক করুন
                  </p>
                </div>
                <div className="space-y-1.5">
                  {timePeriodsDraft.map((period) => (
                    <div
                      key={period.id}
                      className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/70 px-2.5 py-2"
                    >
                      <input
                        type="text"
                        value={period.label}
                        maxLength={24}
                        aria-label={`${period.id} label`}
                        onChange={(e) =>
                          setTimePeriodsDraft((prev) =>
                            prev.map((item) =>
                              item.id === period.id ? { ...item, label: e.target.value } : item
                            )
                          )
                        }
                        className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-xs font-extrabold text-slate-900 dark:text-white"
                      />
                      <div className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500">
                        <input
                          type="number"
                          min={0}
                          max={23}
                          aria-label={`${period.id} start hour`}
                          value={period.startHour}
                          onChange={(e) =>
                            setTimePeriodsDraft((prev) =>
                              prev.map((item) =>
                                item.id === period.id
                                  ? {
                                      ...item,
                                      startHour: Math.max(
                                        0,
                                        Math.min(23, Number(e.target.value) || 0)
                                      ),
                                    }
                                  : item
                              )
                            )
                          }
                          className="w-11 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-1 py-1 text-center font-mono-num text-xs font-bold text-slate-900 dark:text-white"
                        />
                        <span>–</span>
                        <input
                          type="number"
                          min={0}
                          max={23}
                          aria-label={`${period.id} end hour`}
                          value={period.endHour}
                          onChange={(e) =>
                            setTimePeriodsDraft((prev) =>
                              prev.map((item) =>
                                item.id === period.id
                                  ? {
                                      ...item,
                                      endHour: Math.max(
                                        0,
                                        Math.min(23, Number(e.target.value) || 0)
                                      ),
                                    }
                                  : item
                              )
                            )
                          }
                          className="w-11 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-1 py-1 text-center font-mono-num text-xs font-bold text-slate-900 dark:text-white"
                        />
                      </div>
                      <span className="ml-auto font-mono-num text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                        {formatTimePeriodRangeDisplay(period.startHour, period.endHour)}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              {/* SMS Gateway & Relay */}
              <section className="glass-panel rounded-3xl p-4 sm:p-5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                    SMS Gateway &amp; Relay
                  </h3>
                  <div className="inline-flex items-center gap-2 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    <span>Discord Relay</span>
                    <ToggleSwitch
                      size="sm"
                      tone="indigo"
                      checked={Boolean(autoPushConfig.smsRelayDiscord)}
                      onChange={(next) =>
                        handleToggleAutoPushPatch({ smsRelayDiscord: next })
                      }
                      ariaLabel="Toggle SMS Discord Relay"
                    />
                  </div>
                </div>
                <input
                  type="tel"
                  value={smsAdminMobileDraft}
                  onChange={(e) => setSmsAdminMobileDraft(e.target.value)}
                  placeholder="Admin SMS Mobile (017...)"
                  aria-label="Admin SMS Mobile"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white outline-none"
                />
                <input
                  type="url"
                  value={smsGatewayDraft}
                  onChange={(e) => setSmsGatewayDraft(e.target.value)}
                  placeholder="SMS Gateway URL (https://sms.example/send?to={mobile}&msg={message})"
                  aria-label="SMS Gateway URL"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white outline-none"
                />
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={autoPushSaving}
                    onClick={() => void handleSaveSmsSettings()}
                    className="rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-3.5 py-1.5 text-xs font-extrabold text-white"
                  >
                    {autoPushSaving ? 'Saving...' : 'Save SMS'}
                  </button>
                  <button
                    type="button"
                    disabled={testingLinkDown}
                    onClick={() => void handleTestLinkDownSmsAlert()}
                    className="rounded-xl border border-amber-400 bg-amber-500/12 hover:bg-amber-500/20 disabled:opacity-60 px-3 py-1.5 text-xs font-extrabold text-amber-800 dark:text-amber-300"
                  >
                    {testingLinkDown ? 'Testing...' : 'Test Alert'}
                  </button>
                </div>
              </section>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      {/* Header Bell Trigger Button */}
      <button
        type="button"
        onClick={() => {
          setPermission(getOsNotificationSupport().permission);
          setOpen(true);
        }}
        aria-label="Live Notifications & Admin Broadcast"
        title={
          isAdmin
            ? 'Live Alerts & Send Push Notification to All Saved Phones'
            : isOsActive
              ? 'Live Windows & Mobile Notifications ON'
              : 'Enable Windows & Mobile Live Notifications'
        }
        className={`relative flex h-9 items-center justify-center gap-1.5 rounded-xl border px-2.5 shadow-xs active:scale-95 transition-all shrink-0 touch-manipulation ${
          isOsActive
            ? 'border-emerald-500/40 bg-emerald-50/90 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
            : 'border-white/80 dark:border-slate-700/80 bg-white/75 dark:bg-slate-800/75 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700'
        }`}
      >
        {isOsActive ? (
          <BellRing className="h-4 w-4 shrink-0" />
        ) : (
          <Bell className="h-4 w-4 shrink-0" />
        )}
        <span className="hidden xl:inline text-xs font-bold whitespace-nowrap">
          {isOsActive ? 'Alerts ON' : 'Alerts'}
        </span>

        {isOsActive && unreadCount === 0 && (
          <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-900" />
        )}

        {(unreadCount > 0 || activeAlerts.length > 0) && (
          <span
            className={`absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full font-mono-num text-[10px] font-extrabold text-white flex items-center justify-center shadow-sm ${
              unreadCount > 0 ? 'bg-rose-600' : 'bg-amber-500'
            }`}
          >
            {unreadCount > 0
              ? unreadCount > 99
                ? '99+'
                : unreadCount
              : activeAlerts.length > 99
                ? '99+'
                : activeAlerts.length}
          </span>
        )}
      </button>

      {/* Slide-Over Notification Center Modal — portaled to document.body with full mobile 100dvh + sticky Send footer */}
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[100] flex justify-end no-print">
            {/* Separate mobile-safe backdrop so scrolling/touching drawer never closes accidentally */}
            <div
              aria-hidden="true"
              onClick={() => setOpen(false)}
              className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px]"
            />

            <div
              role="dialog"
              aria-modal="true"
              aria-label="Live Network Notifications & Admin Broadcast"
              className="relative z-10 w-full sm:max-w-md h-[100dvh] max-h-[100dvh] bg-white dark:bg-slate-900 sm:border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
            >
              {/* Drawer Header */}
              <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0 bg-white dark:bg-slate-900">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                      isOsActive
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {isOsActive ? (
                      <BellRing className="h-4.5 w-4.5" />
                    ) : (
                      <Bell className="h-4.5 w-4.5" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                      Live Alerts &amp; Phone Push
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {isAdmin
                        ? 'অটো ও ম্যানুয়াল Push · Link-Down SMS · Live Log'
                        : 'Admin নোটিশ · কানেকশন বন্ধ · অনলাইন এলার্ট'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {onOpenFullPage && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onOpenFullPage();
                      }}
                      className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-extrabold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 touch-manipulation"
                    >
                      Full View
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close notifications panel"
                    className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white touch-manipulation"
                  >
                    <X className="h-4.5 w-4.5" />
                  </button>
                </div>
              </div>

              {/* Sticky Navigation Tabs Bar (always reachable on mobile without scrolling!) */}
              <div className="px-4 sm:px-5 py-2.5 border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/90 shrink-0">
                <div
                  className={`rounded-xl bg-slate-200/75 dark:bg-slate-800 p-1 w-full gap-1 ${
                    isAdmin ? 'grid grid-cols-4' : 'grid grid-cols-3'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActiveTab('broadcast')}
                    className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-extrabold transition-colors touch-manipulation ${
                      activeTab === 'broadcast'
                        ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <Megaphone className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{isAdmin ? 'Send Push' : `Notices (${broadcasts.length})`}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('events')}
                    className={`flex-1 rounded-lg px-2 py-2 text-xs font-extrabold transition-colors touch-manipulation ${
                      activeTab === 'events'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Live Log ({events.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('active')}
                    className={`flex-1 rounded-lg px-2 py-2 text-xs font-extrabold transition-colors touch-manipulation ${
                      activeTab === 'active'
                        ? 'bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Issues ({activeAlerts.length})
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('templates')}
                      className={`flex-1 rounded-lg px-1.5 py-2 text-[11px] sm:text-xs font-extrabold transition-colors touch-manipulation ${
                        activeTab === 'templates'
                          ? 'bg-white dark:bg-slate-900 text-violet-700 dark:text-violet-300 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Message Setup
                    </button>
                  )}
                </div>
              </div>

              {/* Scrollable Body */}
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
                {/* Master OS + Background Web Push Switch Card */}
                <div
                  className={`rounded-2xl border p-3.5 space-y-2.5 ${
                    isOsActive
                      ? 'border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-950/25'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5 flex-wrap">
                        <Smartphone className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span>This Phone / PC Alerts</span>
                        {pushDeviceRegistered && (
                          <span className="rounded-md bg-emerald-600/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                            Push Ready
                          </span>
                        )}
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                        {isOsActive
                          ? pushDeviceRegistered
                            ? 'চালু ও রেজিস্টার্ড — অ্যাপ বন্ধ থাকলেও নোটিফিকেশন ফোনে আসবে'
                            : 'লাইভ নোটিফিকেশন চালু আছে'
                          : permission === 'denied'
                            ? 'ব্রাউজারে Blocked — Settings → Notifications → Allow দিন'
                            : support.needsInstallForIOS
                              ? 'iPhone-এ প্রথমে Safari → Share → Add to Home Screen দিন'
                              : 'চালু করলে সব Admin ও অটো নেটওয়ার্ক এলার্ট ফোনে আসবে'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={pushBusy}
                      onClick={() => void handleToggleMaster()}
                      className={`shrink-0 rounded-xl px-3.5 py-2 text-xs font-extrabold transition-all shadow-xs disabled:opacity-60 touch-manipulation ${
                        isOsActive
                          ? 'bg-rose-600 hover:bg-rose-700 text-white'
                          : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      }`}
                    >
                      {pushBusy ? '...' : isOsActive ? 'Turn Off' : 'Enable ON'}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isOsActive && !pushDeviceRegistered && webPushAvailable && (
                      <button
                        type="button"
                        disabled={pushBusy}
                        onClick={() => void handleEnableDevicePushOnly()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 text-[11px] font-bold touch-manipulation"
                      >
                        <Smartphone className="h-3 w-3" />
                        Register This Phone
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleSendTestNotification()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 touch-manipulation"
                    >
                      <Send className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                      Test Popup
                    </button>

                    <button
                      type="button"
                      onClick={() => onUpdatePrefs({ ...prefs, soundEnabled: !prefs.soundEnabled })}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-bold touch-manipulation ${
                        prefs.soundEnabled
                          ? 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                          : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500'
                      }`}
                    >
                      {prefs.soundEnabled ? (
                        <Volume2 className="h-3 w-3" />
                      ) : (
                        <VolumeX className="h-3 w-3" />
                      )}
                      Sound {prefs.soundEnabled ? 'ON' : 'OFF'}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggleAdminNotice(!adminNoticeEnabled)}
                      title="Admin Notice নোটিফিকেশন চালু বা বন্ধ করুন"
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-bold touch-manipulation ${
                        adminNoticeEnabled
                          ? 'border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300'
                          : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      <Megaphone className="h-3 w-3" />
                      Admin Notice {adminNoticeEnabled ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  {statusMsg && (
                    <p
                      role="status"
                      className="rounded-xl bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 px-3 py-2 text-[11px] font-semibold text-slate-800 dark:text-slate-100 leading-relaxed"
                    >
                      {statusMsg}
                    </p>
                  )}
                </div>

                {/* TAB 1: ADMIN BROADCAST COMPOSER & AUTO-PUSH CONTROLS */}
                {activeTab === 'broadcast' && (
                  <div className="space-y-4">
                    {isAdmin && (
                      <>
                        {/* Connected Saved Devices + Auto-Push Toggle Header */}
                        <div className="rounded-2xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/25 p-3.5 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                              <div className="min-w-0">
                                <p className="text-xs font-extrabold text-slate-900 dark:text-white">
                                  Saved Staff Phones &amp; PCs:{' '}
                                  <span className="font-mono-num text-indigo-700 dark:text-indigo-300">
                                    {registeredDevicesCount}
                                  </span>
                                </p>
                                <p className="text-[10.5px] text-slate-600 dark:text-slate-400">
                                  অটো ও ম্যানুয়াল — সব মেসেজ এই ডিভাইসগুলোতে যাবে
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => setShowAutoSettings((v) => !v)}
                                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-bold touch-manipulation ${
                                  autoPushConfig.enabled
                                    ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500'
                                }`}
                              >
                                <Zap className="h-3 w-3" />
                                Auto {autoPushConfig.enabled ? 'ON' : 'OFF'}
                              </button>
                              {pushDevices.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setShowDevicesList((v) => !v)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-300/70 dark:border-indigo-800 bg-white/85 dark:bg-slate-900/75 px-2 py-1 text-[10.5px] font-bold text-indigo-700 dark:text-indigo-300 touch-manipulation"
                                >
                                  List
                                  {showDevicesList ? (
                                    <ChevronUp className="h-3 w-3" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3" />
                                  )}
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Server Auto-Push Rules & Link-Down SMS Settings */}
                          {showAutoSettings && (
                            <div className="pt-2.5 border-t border-indigo-200/70 dark:border-indigo-900/50 space-y-2.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-extrabold text-slate-800 dark:text-slate-200">
                                  অটো ফোনে Push ও Link-Down SMS
                                </span>
                                <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={autoPushConfig.enabled}
                                    onChange={(e) =>
                                      handleToggleAutoPushPatch({ enabled: e.target.checked })
                                    }
                                    className="h-4 w-4 accent-emerald-600 rounded"
                                  />
                                  {autoPushConfig.enabled ? 'Enabled' : 'Paused'}
                                </label>
                              </div>

                              {/* Link-Down Alert Scope Selector: All / Specific / Off */}
                              <div className="rounded-xl bg-white/95 dark:bg-slate-900/85 border border-amber-200 dark:border-amber-900/60 p-2.5 space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[11px] font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                                    <MessageSquare className="h-3.5 w-3.5 text-amber-600" />
                                    Link-Down Alert &amp; SMS Scope
                                  </span>
                                  <span className="font-mono-num text-[10px] font-bold text-amber-700 dark:text-amber-300">
                                    {smsAlertEnabledCount} Specific ON
                                  </span>
                                </div>
                                <div className="grid grid-cols-3 gap-1.5">
                                  {(
                                    [
                                      { id: 'all', label: 'All Users Down' },
                                      { id: 'specific', label: 'Specific Users' },
                                      { id: 'off', label: 'Off' },
                                    ] as Array<{ id: LinkDownAlertScope; label: string }>
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() =>
                                        handleToggleAutoPushPatch({
                                          linkDownScope: opt.id,
                                          notifyConnectionDown: opt.id !== 'off',
                                        })
                                      }
                                      className={`rounded-lg px-2 py-1.5 text-[10.5px] font-extrabold transition-colors touch-manipulation ${
                                        autoPushConfig.linkDownScope === opt.id
                                          ? opt.id === 'off'
                                            ? 'bg-slate-700 text-white'
                                            : 'bg-amber-600 text-white shadow-xs'
                                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                                <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                                  {autoPushConfig.linkDownScope === 'all'
                                    ? 'সব পোর্টাল গ্রাহকের লিংক বন্ধ হলেই এলার্ট যাবে (যাদের Mute করা আছে তারা বাদে)।'
                                    : autoPushConfig.linkDownScope === 'specific'
                                      ? 'কেবল নিচের নির্দিষ্ট (ON) গ্রাহকদের লিংক বন্ধ হলেই এলার্ট/SMS আসবে।'
                                      : 'লিংক-ডাউন এলার্ট বন্ধ রয়েছে।'}
                                </p>

                                {/* Offline Time Threshold Selector */}
                                <div className="space-y-1.5 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[10.5px] font-bold text-slate-700 dark:text-slate-300">
                                      অফ থাকলে নোটিফিকেশন দেরি
                                    </span>
                                    <span className="font-mono-num text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                                      {formatOfflineDelayLabel(autoPushConfig.offlineNotifyDelaySec)}
                                    </span>
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {[
                                      { sec: 0, label: 'Instant' },
                                      { sec: 60, label: '1m' },
                                      { sec: 120, label: '2m' },
                                      { sec: 300, label: '5m' },
                                      { sec: 600, label: '10m' },
                                      { sec: 900, label: '15m' },
                                    ].map((opt) => {
                                      const curDelay = clampOfflineNotifyDelaySec(
                                        autoPushConfig.offlineNotifyDelaySec
                                      );
                                      const active = curDelay === opt.sec;
                                      return (
                                        <button
                                          key={opt.sec}
                                          type="button"
                                          onClick={() =>
                                            handleToggleAutoPushPatch({
                                              offlineNotifyDelaySec: opt.sec,
                                            })
                                          }
                                          className={`rounded-md px-2 py-1 text-[10px] font-extrabold transition-colors ${
                                            active
                                              ? 'bg-emerald-600 text-white'
                                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                                          }`}
                                        >
                                          {opt.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>

                                {(autoPushConfig.linkDownScope === 'specific' ||
                                  autoPushConfig.linkDownScope === 'all') && (
                                  <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                                    <input
                                      type="search"
                                      value={smsCustSearch}
                                      onChange={(e) => setSmsCustSearch(e.target.value)}
                                      placeholder="কাস্টমার নাম / PPPoE / ID খুঁজুন..."
                                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-900 dark:text-white outline-none"
                                    />
                                    <div className="max-h-36 overflow-y-auto space-y-1 pr-0.5">
                                      {specificAlertCustomers.map((c) => {
                                        const scope = autoPushConfig.linkDownScope || 'all';
                                        const isOn = isCustomerNotificationEnabled(scope, c);
                                        return (
                                          <div
                                            key={c.id}
                                            className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 dark:bg-slate-800/70 px-2 py-1 text-[11px]"
                                          >
                                            <div className="min-w-0">
                                              <p className="font-bold text-slate-800 dark:text-slate-100 truncate">
                                                {c.name}
                                              </p>
                                              <p className="font-mono-num text-[10px] text-slate-500 truncate">
                                                {c.pppoeUsername || c.custId} · {c.mobile}
                                              </p>
                                            </div>
                                            {onToggleCustomerLinkDownAlert && (
                                              <button
                                                type="button"
                                                disabled={togglingSmsCustId === c.id}
                                                onClick={async () => {
                                                  setTogglingSmsCustId(c.id);
                                                  try {
                                                    if (scope === 'specific') {
                                                      await onToggleCustomerLinkDownAlert(c.id, {
                                                        enabled: !Boolean(c.linkDownSmsEnabled),
                                                      });
                                                    } else {
                                                      await onToggleCustomerLinkDownAlert(c.id, {
                                                        muted: !Boolean(c.linkDownMuted),
                                                      });
                                                    }
                                                  } finally {
                                                    setTogglingSmsCustId(null);
                                                  }
                                                }}
                                                className={`shrink-0 rounded-md px-2 py-1 text-[10px] font-extrabold ${
                                                  isOn
                                                    ? 'bg-amber-600 text-white'
                                                    : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                                                }`}
                                              >
                                                {isOn ? 'ON' : scope === 'all' ? 'Muted' : 'OFF'}
                                              </button>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

                                {/* SMS Gateway & Admin Mobile Settings */}
                                <div className="space-y-1.5 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                    <input
                                      type="tel"
                                      value={smsAdminMobileDraft}
                                      onChange={(e) => setSmsAdminMobileDraft(e.target.value)}
                                      placeholder="Admin SMS Mobile (017...)"
                                      aria-label="Admin SMS Mobile"
                                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-[11px] font-mono-num text-slate-900 dark:text-white outline-none"
                                    />
                                    <label className="inline-flex items-center gap-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1.5 text-[10.5px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={Boolean(autoPushConfig.smsRelayDiscord)}
                                        onChange={(e) =>
                                          handleToggleAutoPushPatch({
                                            smsRelayDiscord: e.target.checked,
                                          })
                                        }
                                        className="h-3.5 w-3.5 accent-indigo-600 rounded"
                                      />
                                      Discord-এও লিংক-ডাউন পাঠাও
                                    </label>
                                  </div>
                                  <input
                                    type="url"
                                    value={smsGatewayDraft}
                                    onChange={(e) => setSmsGatewayDraft(e.target.value)}
                                    placeholder="SMS Gateway URL (e.g. https://sms.example/send?to={mobile}&msg={message})"
                                    aria-label="SMS Gateway URL"
                                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-[11px] font-mono text-slate-900 dark:text-white outline-none"
                                  />
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={autoPushSaving}
                                      onClick={() => void handleSaveSmsSettings()}
                                      className="rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-2.5 py-1.5 text-[10.5px] font-extrabold text-white"
                                    >
                                      Save SMS Settings
                                    </button>
                                    <button
                                      type="button"
                                      disabled={testingLinkDown}
                                      onClick={() => void handleTestLinkDownSmsAlert()}
                                      className="rounded-lg border border-amber-400 bg-amber-500/12 hover:bg-amber-500/20 disabled:opacity-60 px-2.5 py-1.5 text-[10.5px] font-extrabold text-amber-800 dark:text-amber-300"
                                    >
                                      {testingLinkDown ? 'Testing...' : 'Test Link-Down Alert'}
                                    </button>
                                  </div>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 gap-1.5">
                                <label className="flex items-center justify-between gap-2 rounded-xl bg-white/90 dark:bg-slate-900/80 px-2.5 py-2 text-[11px] font-bold text-slate-800 dark:text-slate-100 cursor-pointer">
                                  <span className="flex items-center gap-1.5">
                                    <WifiOff className="h-3.5 w-3.5 text-rose-600" />
                                    Connection Down (Auto Push)
                                  </span>
                                  <input
                                    type="checkbox"
                                    disabled={!autoPushConfig.enabled}
                                    checked={autoPushConfig.notifyConnectionDown}
                                    onChange={(e) =>
                                      handleToggleAutoPushPatch({
                                        notifyConnectionDown: e.target.checked,
                                        linkDownScope: e.target.checked
                                          ? autoPushConfig.linkDownScope === 'off'
                                            ? 'all'
                                            : autoPushConfig.linkDownScope
                                          : 'off',
                                      })
                                    }
                                    className="h-4 w-4 accent-emerald-600 rounded"
                                  />
                                </label>

                                <label className="flex items-center justify-between gap-2 rounded-xl bg-white/90 dark:bg-slate-900/80 px-2.5 py-2 text-[11px] font-bold text-slate-800 dark:text-slate-100 cursor-pointer">
                                  <span className="flex items-center gap-1.5">
                                    <Wifi className="h-3.5 w-3.5 text-emerald-600" />
                                    User Back Online (Auto Push)
                                  </span>
                                  <input
                                    type="checkbox"
                                    disabled={!autoPushConfig.enabled}
                                    checked={autoPushConfig.notifyConnectionOnline}
                                    onChange={(e) =>
                                      handleToggleAutoPushPatch({
                                        notifyConnectionOnline: e.target.checked,
                                      })
                                    }
                                    className="h-4 w-4 accent-emerald-600 rounded"
                                  />
                                </label>

                                <label className="flex items-center justify-between gap-2 rounded-xl bg-white/90 dark:bg-slate-900/80 px-2.5 py-2 text-[11px] font-bold text-slate-800 dark:text-slate-100 cursor-pointer">
                                  <span className="flex items-center gap-1.5">
                                    <Megaphone className="h-3.5 w-3.5 text-amber-600" />
                                    Admin Notice (Broadcast &amp; Popup)
                                  </span>
                                  <input
                                    type="checkbox"
                                    checked={adminNoticeEnabled}
                                    onChange={(e) => handleToggleAdminNotice(e.target.checked)}
                                    className="h-4 w-4 accent-amber-600 rounded"
                                  />
                                </label>
                              </div>
                            </div>
                          )}

                          {showDevicesList && pushDevices.length > 0 && (
                            <div className="space-y-1.5 pt-2 border-t border-indigo-200/70 dark:border-indigo-900/50 max-h-44 overflow-y-auto">
                              {pushDevices.map((dev) => {
                                const deviceOn = dev.enabled !== false;
                                return (
                                  <div
                                    key={dev.id}
                                    className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[11px] ${
                                      deviceOn
                                        ? 'bg-white/90 dark:bg-slate-900/80'
                                        : 'bg-slate-100/80 dark:bg-slate-900/40 opacity-80'
                                    }`}
                                  >
                                    <div className="min-w-0">
                                      <p className="font-bold text-slate-800 dark:text-slate-100 truncate">
                                        {dev.employeeName}{' '}
                                        <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                                          ({dev.employeeRole})
                                        </span>
                                      </p>
                                      <p className="text-[10px] text-slate-500 truncate">
                                        {dev.deviceLabel} · {formatRelativeTime(dev.lastUsedAt)}
                                      </p>
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        disabled={togglingDeviceId === dev.id}
                                        onClick={() => void handleToggleDeviceEnabled(dev)}
                                        className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold transition-colors touch-manipulation ${
                                          deviceOn
                                            ? 'bg-emerald-600 text-white'
                                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                        }`}
                                      >
                                        {deviceOn ? 'ON' : 'OFF'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleRemoveDevice(dev.id)}
                                        title="Remove device"
                                        className="text-slate-400 hover:text-rose-600 p-1.5 shrink-0 touch-manipulation"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {/* Admin Manual Broadcast & Network Alert Composer (Mobile-Safe 16px Inputs!) */}
                        {broadcastComposerForm}
                      </>
                    )}

                    {/* Broadcast History List */}
                    {broadcastHistoryBlock}
                  </div>
                )}

                {activeTab === 'templates' && isAdmin && (
                  <div className="space-y-4 pb-2">
                    <div className="rounded-2xl border border-violet-200 dark:border-violet-900/60 bg-violet-50/70 dark:bg-violet-950/25 p-3.5 space-y-2">
                      <p className="text-xs font-extrabold text-slate-900 dark:text-white">
                        অটো notification message নিজের মতো সাজান
                      </p>
                      <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                        এই template Auto Phone Push, browser alert, Link-Down SMS এবং Discord relay-তে ব্যবহার হবে।
                        নিচের placeholder-গুলো message-এর যেখানে দরকার বসান:
                      </p>
                      <p className="font-mono-num text-[10px] leading-relaxed text-violet-800 dark:text-violet-200 break-words">
                        {'{customerName}'} {'{pppoeUsername}'} {'{status}'} {'{downTime}'} {'{downTimeBn}'} {'{downSince}'} {'{tj}'} {'{tjDetail}'} {'{tjCoreColor}'} {'{coreColor}'} {'{splitterPort}'} {'{area}'} {'{ponPort}'} {'{timestamp}'}
                      </p>
                      <p className="text-[10.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                        MikroTik PPPoE লাইভ স্ট্যাটাস অনুযায়ী এই টেমপ্লেট অটো পূরণ হয়ে ফোনে যাবে।
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          setMessageTemplatesDraft(DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES)
                        }
                        className="text-[11px] font-bold text-violet-700 dark:text-violet-300 underline underline-offset-2"
                      >
                        Restore default messages
                      </button>
                    </div>

                    <section className="rounded-2xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/60 dark:bg-blue-950/20 p-3.5 space-y-3">
                      <div className="flex items-start gap-2">
                        <input
                          id={`${idPrefix}-drawer-employee-alert-routing`}
                          type="checkbox"
                          checked={employeeRoutingEnabledDraft}
                          onChange={(e) => setEmployeeRoutingEnabledDraft(e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-blue-600"
                        />
                        <label htmlFor={`${idPrefix}-drawer-employee-alert-routing`} className="space-y-1">
                          <span className="block text-xs font-extrabold text-slate-900 dark:text-white">
                            Employee-specific outage alerts
                          </span>
                          <span className="block text-[10.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                            চালু হলে Admin-রা সঙ্গে সঙ্গে alert পাবেন। বেছে নেওয়া employee-রা নিচের delay অনুযায়ী পাবেন; customer আগে online হলে বাকি alert বাতিল হবে। Phone Push পেতে employee account দিয়ে phone/browser-এ login করে notification permission দিতে হবে।
                          </span>
                        </label>
                      </div>

                      {employeeRoutingEnabledDraft && (
                        <>
                          <div className="space-y-2">
                            <p className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                              যেসব employee-কে alert পাঠাবেন
                            </p>
                            {employees
                              .filter(
                                (emp) =>
                                  emp.active &&
                                  emp.role !== 'Admin' &&
                                  emp.permissions.notifications
                              )
                              .map((emp) => {
                                const delay = employeeRouteDrafts[emp.id];
                                const selected = Boolean(delay);
                                const currentDelay = delay || { hours: '0', minutes: '0' };
                                return (
                                  <div
                                    key={emp.id}
                                    className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-100 dark:border-blue-900/50 bg-white/80 dark:bg-slate-900/60 p-2"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={selected}
                                      onChange={(e) =>
                                        setEmployeeRouteDrafts((prev) => {
                                          const next = { ...prev };
                                          if (e.target.checked) {
                                            next[emp.id] = { hours: '0', minutes: '0' };
                                          } else {
                                            delete next[emp.id];
                                          }
                                          return next;
                                        })
                                      }
                                      aria-label={`Send alerts to ${emp.name}`}
                                      className="h-4 w-4 accent-blue-600"
                                    />
                                    <span className="min-w-[130px] flex-1 text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                                      {emp.name}
                                      <span className="ml-1 text-[9px] text-slate-500">
                                        {emp.role}
                                      </span>
                                    </span>
                                    <label className="flex items-center gap-1 text-[10px] text-slate-600 dark:text-slate-300">
                                      ঘণ্টা
                                      <input
                                        type="number"
                                        min="0"
                                        max="24"
                                        value={currentDelay.hours}
                                        disabled={!selected}
                                        onChange={(e) =>
                                          setEmployeeRouteDrafts((prev) => ({
                                            ...prev,
                                            [emp.id]: {
                                              ...currentDelay,
                                              hours: e.target.value,
                                            },
                                          }))
                                        }
                                        className="w-14 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-center disabled:opacity-40"
                                      />
                                    </label>
                                    <label className="flex items-center gap-1 text-[10px] text-slate-600 dark:text-slate-300">
                                      মিনিট
                                      <input
                                        type="number"
                                        min="0"
                                        max="59"
                                        value={currentDelay.minutes}
                                        disabled={!selected}
                                        onChange={(e) =>
                                          setEmployeeRouteDrafts((prev) => ({
                                            ...prev,
                                            [emp.id]: {
                                              ...currentDelay,
                                              minutes: e.target.value,
                                            },
                                          }))
                                        }
                                        className="w-14 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-center disabled:opacity-40"
                                      />
                                    </label>
                                  </div>
                                );
                              })}
                            {employees.filter(
                              (emp) =>
                                emp.active &&
                                emp.role !== 'Admin' &&
                                emp.permissions.notifications
                            ).length === 0 && (
                              <p className="text-[10px] text-amber-700 dark:text-amber-300">
                                নির্বাচনের জন্য active non-admin employee-র Notification permission চালু থাকতে হবে।
                              </p>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/80 dark:bg-amber-950/20 p-2.5">
                            <span className="flex-1 text-[10.5px] font-semibold text-slate-700 dark:text-slate-200">
                              Still Offline follow-up (offline হওয়ার সময় থেকে; ০ দিলে বন্ধ)
                            </span>
                            <label className="flex items-center gap-1 text-[10px]">
                              ঘণ্টা
                              <input
                                type="number"
                                min="0"
                                max="24"
                                value={followupDelayDraft.hours}
                                onChange={(e) =>
                                  setFollowupDelayDraft((prev) => ({
                                    ...prev,
                                    hours: e.target.value,
                                  }))
                                }
                                className="w-14 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-center"
                              />
                            </label>
                            <label className="flex items-center gap-1 text-[10px]">
                              মিনিট
                              <input
                                type="number"
                                min="0"
                                max="59"
                                value={followupDelayDraft.minutes}
                                onChange={(e) =>
                                  setFollowupDelayDraft((prev) => ({
                                    ...prev,
                                    minutes: e.target.value,
                                  }))
                                }
                                className="w-14 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-center"
                              />
                            </label>
                          </div>
                          <p className="text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
                            Follow-up একই নির্বাচিত employee-দের একবার যাবে। Follow-up সময় প্রতিটি employee-র প্রথম delay-এর চেয়ে বেশি রাখুন। Existing SMS ও Discord relay আগের global destination-এই থাকবে।
                          </p>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleSaveEmployeeRouting()}
                        disabled={autoPushSaving}
                        className="rounded-xl bg-blue-600 px-3 py-2 text-[10.5px] font-extrabold text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        {autoPushSaving ? 'Saving…' : 'Save Employee Routing'}
                      </button>
                    </section>

                    {MESSAGE_TEMPLATE_SECTIONS.map((section) => {
                      const preview = formatNetworkNotificationEvent(
                        {
                          ...MESSAGE_TEMPLATE_PREVIEW_EVENT,
                          type:
                            section.type === 'connection_still_offline'
                              ? 'connection_down'
                              : section.type,
                          ...(section.type === 'connection_still_offline'
                            ? { messageTemplate: 'connection_still_offline' as const }
                            : {}),
                          statusLabel: section.statusLabel,
                        },
                        messageTemplatesDraft
                      );
                      const template = messageTemplatesDraft[section.type];
                      return (
                        <section
                          key={section.type}
                          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-3"
                        >
                          <div>
                            <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                              {section.label}
                            </h3>
                            <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {section.description}
                            </p>
                          </div>
                          <label className="block space-y-1">
                            <span className="text-[10.5px] font-bold text-slate-600 dark:text-slate-300">
                              Message title
                            </span>
                            <input
                              value={template.title}
                              maxLength={240}
                              onChange={(e) =>
                                setMessageTemplatesDraft((prev) => ({
                                  ...prev,
                                  [section.type]: {
                                    ...prev[section.type],
                                    title: e.target.value,
                                  },
                                }))
                              }
                              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold"
                            />
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[10.5px] font-bold text-slate-600 dark:text-slate-300">
                              Message body
                            </span>
                            <textarea
                              value={template.body}
                              maxLength={1800}
                              rows={5}
                              onChange={(e) =>
                                setMessageTemplatesDraft((prev) => ({
                                  ...prev,
                                  [section.type]: {
                                    ...prev[section.type],
                                    body: e.target.value,
                                  },
                                }))
                              }
                              className="w-full resize-y rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold leading-relaxed"
                            />
                          </label>
                          <div className="rounded-xl border border-violet-200/80 dark:border-violet-900/50 bg-violet-50/55 dark:bg-violet-950/15 p-3 space-y-1">
                            <p className="text-[10px] font-extrabold uppercase tracking-wide text-violet-700 dark:text-violet-300">
                              Preview
                            </p>
                            <p className="text-xs font-bold text-slate-900 dark:text-white">
                              {preview.title}
                            </p>
                            <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                              {preview.body}
                            </p>
                          </div>
                        </section>
                      );
                    })}
                  </div>
                )}

                {/* TAB 2 & 3: LIVE LOG + ACTIVE ISSUES (WITH 1-CLICK SEND TO STAFF!) */}
                {(activeTab === 'events' || activeTab === 'active') && (
                  <div className="space-y-3 pb-2">
                    {/* Admin 1-Click Summary Push Bar for Live Log or Active Issues */}
                    {isAdmin && activeTab === 'events' && events.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/25 p-3">
                        <button
                          type="button"
                          disabled={quickSendingId === '__all_events__'}
                          onClick={() => void handleSendRecentLiveLogSummary()}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 px-3 py-2 text-xs font-extrabold text-white shadow-xs touch-manipulation"
                        >
                          <Send className="h-3.5 w-3.5" />
                          {quickSendingId === '__all_events__'
                            ? 'Sending...'
                            : 'Send Recent Log to Staff'}
                        </button>
                        <div className="flex items-center gap-1">
                          {unreadCount > 0 && (
                            <button
                              type="button"
                              onClick={onMarkAllRead}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 touch-manipulation"
                            >
                              <CheckCheck className="h-3.5 w-3.5" />
                              Read
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={onClearEvents}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-bold text-slate-500 hover:text-rose-600 hover:bg-rose-500/10 touch-manipulation"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    )}

                    {!isAdmin && activeTab === 'events' && events.length > 0 && (
                      <div className="flex items-center justify-end gap-1.5">
                        {unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={onMarkAllRead}
                            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 touch-manipulation"
                          >
                            <CheckCheck className="h-3.5 w-3.5" />
                            Mark Read
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={onClearEvents}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-slate-500 hover:text-rose-600 hover:bg-rose-500/10 touch-manipulation"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Clear
                        </button>
                      </div>
                    )}

                    {/* Individual Auto-Alert Event Toggles (compact collapsible for cleaner mobile view) */}
                    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-2">
                      <button
                        type="button"
                        onClick={() => setShowAutoSettings((v) => !v)}
                        className="w-full flex items-center justify-between gap-2 text-left touch-manipulation"
                      >
                        <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                          <Zap className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                          অটো এলার্ট ও Link-Down Scope
                        </span>
                        {showAutoSettings ? (
                          <ChevronUp className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        )}
                      </button>

                      {showAutoSettings && (
                        <div className="space-y-2 pt-1">
                          <label className="flex items-center justify-between gap-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2 cursor-pointer">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <WifiOff className="h-4 w-4 text-rose-600 shrink-0" />
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-900 dark:text-white">
                                  Connection Down / Offline
                                </p>
                                <p className="text-[10.5px] text-slate-500 truncate">
                                  কার কানেকশন বন্ধ হচ্ছে (অটো ফোনে যাবে)
                                </p>
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              checked={isAdmin ? autoPushConfig.notifyConnectionDown : prefs.notifyConnectionDown}
                              onChange={(e) => {
                                onUpdatePrefs({ ...prefs, notifyConnectionDown: e.target.checked });
                                if (isAdmin) {
                                  void handleUpdateServerAutoPush({
                                    notifyConnectionDown: e.target.checked,
                                    linkDownScope: e.target.checked
                                      ? autoPushConfig.linkDownScope === 'off'
                                        ? 'all'
                                        : autoPushConfig.linkDownScope
                                      : 'off',
                                  });
                                }
                              }}
                              className="h-4 w-4 accent-emerald-600 rounded"
                            />
                          </label>

                          {isAdmin && (
                            <div className="grid grid-cols-3 gap-1.5">
                              {(
                                [
                                  { id: 'all', label: 'All Down' },
                                  { id: 'specific', label: `Specific (${smsAlertEnabledCount})` },
                                  { id: 'off', label: 'Off' },
                                ] as Array<{ id: LinkDownAlertScope; label: string }>
                              ).map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() =>
                                    handleToggleAutoPushPatch({
                                      linkDownScope: opt.id,
                                      notifyConnectionDown: opt.id !== 'off',
                                    })
                                  }
                                  className={`rounded-lg px-2 py-1.5 text-[10.5px] font-extrabold transition-colors ${
                                    autoPushConfig.linkDownScope === opt.id
                                      ? opt.id === 'off'
                                        ? 'bg-slate-700 text-white'
                                        : 'bg-amber-600 text-white'
                                      : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          )}

                          <label className="flex items-center justify-between gap-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2 cursor-pointer">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Wifi className="h-4 w-4 text-emerald-600 shrink-0" />
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-900 dark:text-white">
                                  User Back Online
                                </p>
                                <p className="text-[10.5px] text-slate-500 truncate">
                                  কে অনলাইন হচ্ছে (অটো ফোনে যাবে)
                                </p>
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              checked={isAdmin ? autoPushConfig.notifyConnectionOnline : prefs.notifyConnectionOnline}
                              onChange={(e) => {
                                onUpdatePrefs({
                                  ...prefs,
                                  notifyConnectionOnline: e.target.checked,
                                });
                                if (isAdmin) {
                                  void handleUpdateServerAutoPush({
                                    notifyConnectionOnline: e.target.checked,
                                  });
                                }
                              }}
                              className="h-4 w-4 accent-emerald-600 rounded"
                            />
                          </label>

                          <label className="flex items-center justify-between gap-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2 cursor-pointer">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Megaphone className="h-4 w-4 text-amber-600 shrink-0" />
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-900 dark:text-white">
                                  Admin Notice
                                </p>
                                <p className="text-[10.5px] text-slate-500 truncate">
                                  অ্যাডমিন নোটিশ পপআপ ও পুশ (বন্ধ রাখা যাবে)
                                </p>
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              checked={adminNoticeEnabled}
                              onChange={(e) => handleToggleAdminNotice(e.target.checked)}
                              className="h-4 w-4 accent-amber-600 rounded"
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    {/* Event / Issue Cards — with 1-Click "Send to Staff" & "Edit & Send" for Admin! */}
                    <div className="space-y-2.5">
                      {(activeTab === 'events' ? events : activeAlerts).length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 p-6 text-center">
                          <BellOff className="h-6 w-6 mx-auto text-slate-400 mb-2" />
                          <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                            {activeTab === 'events'
                              ? 'কোনো নতুন লাইভ ইভেন্ট এখনো আসেনি'
                              : 'এই মুহূর্তে কোনো অফলাইন/লিংক-ডাউন ইস্যু নেই'}
                          </p>
                          <p className="text-[11px] text-slate-500 mt-1">
                            {activeTab === 'events'
                              ? 'Test Popup বা MikroTik লাইভ সিঙ্ক হলে এখানে এলার্ট দেখাবে।'
                              : 'সব PPPoE কানেকশন স্বাভাবিক রয়েছে।'}
                          </p>
                        </div>
                      ) : (
                        (activeTab === 'events' ? events : activeAlerts).map((item) => (
                          <div
                            key={item.id}
                            className={`rounded-2xl border p-3 space-y-2.5 transition-colors ${
                              item.type === 'admin_broadcast'
                                ? 'border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/55 dark:bg-indigo-950/20'
                                : item.type === 'connection_down'
                                  ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50/55 dark:bg-rose-950/20'
                                  : item.type === 'db_high'
                                    ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/55 dark:bg-amber-950/20'
                                    : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/55 dark:bg-emerald-950/20'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-start gap-2.5 min-w-0">
                                <div
                                  className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                                    item.type === 'admin_broadcast'
                                      ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                                      : item.type === 'connection_down'
                                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                                        : item.type === 'db_high'
                                          ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                          : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                  }`}
                                >
                                  {item.type === 'admin_broadcast' ? (
                                    <Megaphone className="h-3.5 w-3.5" />
                                  ) : item.type === 'connection_down' ? (
                                    <WifiOff className="h-3.5 w-3.5" />
                                  ) : item.type === 'db_high' ? (
                                    <Activity className="h-3.5 w-3.5" />
                                  ) : (
                                    <Wifi className="h-3.5 w-3.5" />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <p className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                                    {item.type === 'admin_broadcast'
                                      ? item.title
                                      : item.customerName}
                                  </p>
                                  {item.type === 'admin_broadcast' ? (
                                    <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
                                      {item.body}
                                    </p>
                                  ) : (
                                    <>
                                      {item.pppoeUsername && (
                                        <p className="font-mono-num text-[11px] font-bold text-emerald-700 dark:text-emerald-400 truncate">
                                          {item.pppoeUsername}
                                        </p>
                                      )}
                                      <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
                                        {item.ponPort ? `${item.ponPort}` : ''}
                                        {item.tjLabel ? ` · ${item.tjLabel}` : ''}
                                        {item.ponPort || item.tjLabel ? ' · ' : ''}
                                        <strong>{item.statusLabel}</strong>
                                      </p>
                                    </>
                                  )}
                                </div>
                              </div>
                              <span className="font-mono-num text-[10px] font-semibold text-slate-400 shrink-0 whitespace-nowrap">
                                {formatRelativeTime(item.timestamp)}
                              </span>
                            </div>

                            {/* Admin 1-Click Send to Employees Bar */}
                            {isAdmin && (
                              <div className="flex items-center gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/60">
                                <button
                                  type="button"
                                  disabled={quickSendingId === item.id}
                                  onClick={() => void handleQuickSendItem(item)}
                                  className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11px] font-extrabold transition-all touch-manipulation ${
                                    quickSentIds[item.id]
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs'
                                  }`}
                                >
                                  {quickSentIds[item.id] ? (
                                    <>
                                      <Check className="h-3.5 w-3.5" />
                                      Sent to Staff
                                    </>
                                  ) : (
                                    <>
                                      <Send className="h-3 w-3" />
                                      {quickSendingId === item.id
                                        ? 'Sending...'
                                        : 'Send to Staff Phones'}
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handlePrefillFromItem(item)}
                                  title="Edit message or choose specific employee"
                                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:border-indigo-400 touch-manipulation shrink-0"
                                >
                                  <Edit3 className="h-3 w-3" />
                                  Edit
                                </button>
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Sticky Bottom Footer Action Bar — ALWAYS visible & tappable on Mobile Phones! */}
              <div className="px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0 space-y-2">
                {activeTab === 'templates' && isAdmin ? (
                  <button
                    type="button"
                    disabled={autoPushSaving}
                    onClick={() => void handleSaveMessageTemplates()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 disabled:opacity-60 py-3 px-4 text-sm sm:text-xs font-extrabold text-white shadow-md active:scale-[0.99] transition-all touch-manipulation"
                  >
                    <Check className="h-4 w-4" />
                    {autoPushSaving ? 'Saving Message Setup...' : 'Save Message Setup'}
                  </button>
                ) : activeTab === 'broadcast' && isAdmin ? (
                  <button
                    type="submit"
                    form={formId}
                    disabled={sendingBroadcast}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-700 hover:to-emerald-700 disabled:opacity-60 py-3 px-4 text-sm sm:text-xs font-extrabold text-white shadow-md active:scale-[0.99] transition-all touch-manipulation"
                  >
                    <Send className="h-4 w-4" />
                    {sendingBroadcast
                      ? 'Sending Push Notification...'
                      : bcTargetMode === 'all'
                        ? `Send to All Saved Phones (${registeredDevicesCount})`
                        : 'Send Targeted Push Notification'}
                  </button>
                ) : activeTab === 'active' && isAdmin && activeAlerts.length > 0 ? (
                  <button
                    type="button"
                    disabled={quickSendingId === '__all_active__'}
                    onClick={() => void handleSendAllActiveIssues()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 to-amber-600 hover:from-rose-700 hover:to-amber-700 disabled:opacity-60 py-3 px-4 text-sm sm:text-xs font-extrabold text-white shadow-md active:scale-[0.99] transition-all touch-manipulation"
                  >
                    <Megaphone className="h-4 w-4" />
                    {quickSendingId === '__all_active__'
                      ? 'Sending Active Issues...'
                      : `Send All ${activeAlerts.length} Issues to Staff Phones`}
                  </button>
                ) : (onOpenDiagram || onOpenMikrotik) ? (
                  <div className="flex items-center gap-2">
                    {onOpenDiagram && (
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          onOpenDiagram();
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 py-3 text-sm sm:text-xs font-extrabold text-white shadow-sm touch-manipulation"
                      >
                        <Network className="h-4 w-4" />
                        Network Diagram
                      </button>
                    )}
                    {onOpenMikrotik && (
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          onOpenMikrotik();
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-sky-600 hover:bg-sky-700 py-3 text-sm sm:text-xs font-extrabold text-white shadow-sm touch-manipulation"
                      >
                        <Radio className="h-4 w-4" />
                        MikroTik API
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
