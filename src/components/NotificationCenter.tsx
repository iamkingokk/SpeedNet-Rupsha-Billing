import {
  Activity,
  Bell,
  BellOff,
  BellRing,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Edit3,
  Megaphone,
  MessageSquare,
  Network,
  Radio,
  Send,
  Smartphone,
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
  EmployeePublic,
  LinkDownAlertScope,
  MikrotikSession,
  NotificationMessageTemplates,
  PushDevicePublic,
  VsolOnuRecord,
} from '../types/portal';
import {
  buildActiveNetworkAlertsList,
  clampOfflineNotifyDelaySec,
  DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
  formatNetworkNotificationEvent,
  formatOfflineDelayLabel,
  isCustomerNotificationEnabled,
  normalizeNotificationMessageTemplates,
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
  oltOnus?: VsolOnuRecord[];
  mikrotikSessions?: MikrotikSession[];
  customers: Customer[];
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
  ponPort: 'EPON0/1',
  tjLabel: 'TJ-02',
  outageStartedAt: '2026-12-14T16:30:00.000Z',
  downTime: '45m 10s',
  statusLabel: 'PPPoE Offline',
  timestamp: '2026-12-14T17:15:10.000Z',
};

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
  oltOnus = [],
  mikrotikSessions = [],
  customers,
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
  externalOpen,
  onExternalOpenChange,
  focusTemplates = false,
}: NotificationCenterProps) {
  const isAdmin = employee.role === 'Admin';
  const [internalOpen, setInternalOpen] = useState(false);
  const open = externalOpen !== undefined ? externalOpen : internalOpen;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onExternalOpenChange?.(next);
  };

  const [activeTab, setActiveTab] = useState<'broadcast' | 'events' | 'active' | 'templates'>(
    isAdmin ? 'broadcast' : 'events'
  );
  const [messageTemplatesDraft, setMessageTemplatesDraft] =
    useState<NotificationMessageTemplates>(() =>
      normalizeNotificationMessageTemplates(autoPushConfig.messageTemplates)
    );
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
  const [testingLinkDown, setTestingLinkDown] = useState(false);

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
    if (open && focusTemplates && isAdmin) {
      setActiveTab('templates');
    }
  }, [focusTemplates, isAdmin, open]);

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
  const [showDevicesList, setShowDevicesList] = useState(false);
  const [showAutoSettings, setShowAutoSettings] = useState(false);

  const support = useMemo(() => getOsNotificationSupport(), [permission, open]);
  const webPushAvailable = useMemo(() => isWebPushSupported(), [open]);

  const activeAlerts = useMemo(
    () =>
      buildActiveNetworkAlertsList({
        oltOnus,
        mikrotikSessions,
        customers,
        highLossThresholdDbm: prefs.highLossThresholdDbm,
        includeWeakDb: prefs.includeWeakDb,
      }),
    [customers, mikrotikSessions, oltOnus, prefs.highLossThresholdDbm, prefs.includeWeakDb]
  );

  const sortedCustomerChoices = useMemo(() => {
    if (!open || !isAdmin || activeTab !== 'broadcast') return [];
    return [...customers].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200);
  }, [activeTab, customers, isAdmin, open]);

  const specificAlertCustomers = useMemo(() => {
    if (!open || !isAdmin || !showAutoSettings) return [];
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
  }, [autoPushConfig.linkDownScope, customers, isAdmin, open, showAutoSettings, smsCustSearch]);

  const smsAlertEnabledCount = useMemo(() => {
    if (!open || !isAdmin || !showAutoSettings) return 0;
    const scope = autoPushConfig.linkDownScope || 'all';
    return customers.filter((c) => isCustomerNotificationEnabled(scope, c)).length;
  }, [autoPushConfig.linkDownScope, customers, isAdmin, open, showAutoSettings]);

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
      });
      setStatusMsg('✅ অটো Link-Down / Online message template সেভ হয়েছে।');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Message template সেভ করা যায়নি।');
    } finally {
      setAutoPushSaving(false);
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
      const locStr = [picked.area, picked.tjNumber].filter(Boolean).join(' · ');
      const dbmPart =
        picked.manualPowerDbm !== undefined &&
        picked.manualPowerDbm !== null &&
        Number.isFinite(picked.manualPowerDbm)
          ? ` · Power: ${picked.manualPowerDbm.toFixed(2)} dBm`
          : '';

      if (tpl.networkKind === 'down') {
        setBcTitle(`Connection Down — ${picked.name}`);
        setBcBody(
          `${picked.name} (${idStr})${locStr ? ` · ${locStr}` : ''}${dbmPart} · লাইন ডাউন / অফলাইন হয়েছে। দ্রুত চেক করুন।`
        );
        setBcPriority('urgent');
        return;
      }
      if (tpl.networkKind === 'online') {
        setBcTitle(`Back Online — ${picked.name}`);
        setBcBody(
          `${picked.name} (${idStr})${locStr ? ` · ${locStr}` : ''}${dbmPart} · কানেকশন আবার অনলাইন হয়েছে।`
        );
        setBcPriority('info');
        return;
      }
      if (tpl.networkKind === 'db') {
        setBcTitle(`Fiber Check — ${picked.name}`);
        setBcBody(
          `${picked.name} (${idStr})${locStr ? ` · ${locStr}` : ''}${dbmPart} · ফাইবার ও TJ চেক করুন।`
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

  async function handleRemoveDevice(deviceId: string) {
    try {
      const res = await api.removePushDevice(deviceId);
      onPushDevicesChanged(res.devices, res.registeredDevicesCount);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'ডিভাইস রিমুভ করা যায়নি।');
    }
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
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close notifications panel"
                  className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white touch-manipulation"
                >
                  <X className="h-4.5 w-4.5" />
                </button>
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
                              </div>
                            </div>
                          )}

                          {showDevicesList && pushDevices.length > 0 && (
                            <div className="space-y-1.5 pt-2 border-t border-indigo-200/70 dark:border-indigo-900/50 max-h-40 overflow-y-auto">
                              {pushDevices.map((dev) => (
                                <div
                                  key={dev.id}
                                  className="flex items-center justify-between gap-2 rounded-xl bg-white/90 dark:bg-slate-900/80 px-2.5 py-1.5 text-[11px]"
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
                                  <button
                                    type="button"
                                    onClick={() => void handleRemoveDevice(dev.id)}
                                    title="Remove device"
                                    className="text-slate-400 hover:text-rose-600 p-1.5 shrink-0 touch-manipulation"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Admin Manual Broadcast & Network Alert Composer (Mobile-Safe 16px Inputs!) */}
                        <form
                          id="admin-broadcast-form"
                          onSubmit={(e) => void handleSendBroadcast(e)}
                          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-800/40 p-3.5 sm:p-4 space-y-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                              <Megaphone className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                              Manual Message / Alert Push
                            </p>
                            <span className="rounded-md bg-indigo-600/12 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                              Admin Only
                            </span>
                          </div>

                          {/* Optional Customer Picker for 1-Tap Manual Network Alert */}
                          {sortedCustomerChoices.length > 0 && (
                            <div>
                              <label
                                htmlFor="bc-customer-select"
                                className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1"
                              >
                                Customer (Optional — Down/Online/dB অটো-ফিল)
                              </label>
                              <select
                                id="bc-customer-select"
                                value={selectedCustomerId}
                                onChange={(e) => setSelectedCustomerId(e.target.value)}
                                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-base sm:text-xs font-semibold text-slate-900 dark:text-white"
                              >
                                <option value="">-- General Notice (No specific user) --</option>
                                {sortedCustomerChoices.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name} ({c.pppoeUsername || c.custId})
                                    {c.tjNumber ? ` · ${c.tjNumber}` : ''}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}

                          {/* Quick Templates (Network Alerts + General Notices) */}
                          <div className="flex flex-wrap gap-1.5">
                            {QUICK_BROADCAST_TEMPLATES.map((tpl) => (
                              <button
                                key={tpl.id}
                                type="button"
                                onClick={() => applyQuickTemplate(tpl)}
                                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:border-indigo-400 active:scale-95 transition-all touch-manipulation"
                              >
                                {tpl.label}
                              </button>
                            ))}
                          </div>

                          <div>
                            <label
                              htmlFor="bc-title-input"
                              className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1"
                            >
                              Notification Title
                            </label>
                            <input
                              id="bc-title-input"
                              type="text"
                              value={bcTitle}
                              onChange={(e) => setBcTitle(e.target.value)}
                              maxLength={120}
                              required
                              placeholder="যেমন: Connection Down / জরুরি নোটিশ"
                              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="bc-body-input"
                              className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1"
                            >
                              Message
                            </label>
                            <textarea
                              id="bc-body-input"
                              rows={3}
                              value={bcBody}
                              onChange={(e) => setBcBody(e.target.value)}
                              maxLength={600}
                              required
                              placeholder="যা কর্মচারীদের ফোনের নোটিফিকেশনে যাবে তা এখানে লিখুন..."
                              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 resize-none"
                            />
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label
                                htmlFor="bc-priority-select"
                                className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1"
                              >
                                Priority
                              </label>
                              <select
                                id="bc-priority-select"
                                value={bcPriority}
                                onChange={(e) =>
                                  setBcPriority(e.target.value as BroadcastPriority)
                                }
                                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white"
                              >
                                <option value="info">Normal (Info)</option>
                                <option value="warning">Warning (Alert)</option>
                                <option value="urgent">Urgent (High Push)</option>
                              </select>
                            </div>

                            <div>
                              <label
                                htmlFor="bc-target-select"
                                className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1"
                              >
                                Send To
                              </label>
                              <select
                                id="bc-target-select"
                                value={bcTargetMode}
                                onChange={(e) => {
                                  setBcTargetMode(e.target.value as BroadcastTargetMode);
                                  setBcTargetValue('');
                                }}
                                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white"
                              >
                                <option value="all">All Devices (সবার ফোনে)</option>
                                <option value="role">Specific Role</option>
                                <option value="employee">Specific Staff</option>
                              </select>
                            </div>
                          </div>

                          {bcTargetMode === 'role' && (
                            <select
                              aria-label="Select target role"
                              value={bcTargetValue}
                              onChange={(e) => setBcTargetValue(e.target.value)}
                              required
                              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white"
                            >
                              <option value="">-- Select Role --</option>
                              <option value="Admin">Admin</option>
                              <option value="Accounts">Accounts</option>
                              <option value="Collector">Collector</option>
                              <option value="Support">Support</option>
                            </select>
                          )}

                          {bcTargetMode === 'employee' && (
                            <select
                              aria-label="Select target staff member"
                              value={bcTargetValue}
                              onChange={(e) => setBcTargetValue(e.target.value)}
                              required
                              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white"
                            >
                              <option value="">-- Select Staff Member --</option>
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
                              className={`rounded-xl border px-3 py-2.5 text-xs font-semibold leading-relaxed ${
                                broadcastFeedback.kind === 'success'
                                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                                  : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                              }`}
                            >
                              {broadcastFeedback.text}
                            </div>
                          )}
                        </form>
                      </>
                    )}

                    {/* Broadcast History List */}
                    <div className="space-y-2 pb-2">
                      <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        {isAdmin
                          ? `Sent & Auto Push History (${broadcasts.length})`
                          : `Admin Notices & Alerts (${broadcasts.length})`}
                      </p>
                      {broadcasts.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 p-5 text-center">
                          <Megaphone className="h-5 w-5 mx-auto text-slate-400 mb-1.5" />
                          <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                            এখনো কোনো ব্রডকাস্ট নোটিফিকেশন পাঠানো হয়নি
                          </p>
                        </div>
                      ) : (
                        broadcasts.map((bc) => (
                          <div
                            key={bc.id}
                            className={`rounded-2xl border p-3 space-y-1.5 ${
                              bc.priority === 'urgent'
                                ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50/55 dark:bg-rose-950/20'
                                : bc.priority === 'warning'
                                  ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/55 dark:bg-amber-950/20'
                                  : 'border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-950/20'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs font-extrabold text-slate-900 dark:text-white leading-snug">
                                  {bc.title}
                                </p>
                                <p className="text-[11px] text-slate-700 dark:text-slate-300 mt-0.5 whitespace-pre-wrap leading-relaxed">
                                  {bc.body}
                                </p>
                              </div>
                              {isAdmin && (
                                <button
                                  type="button"
                                  onClick={() => void onDeleteBroadcast(bc.id)}
                                  title="Delete notice"
                                  className="text-slate-400 hover:text-rose-600 p-1.5 shrink-0 touch-manipulation"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                              <span>
                                By {bc.sentByName} ·{' '}
                                {bc.targetMode === 'all'
                                  ? 'All Devices'
                                  : `${bc.targetMode}: ${bc.targetValue}`}
                              </span>
                              <span className="font-mono-num">
                                {bc.delivery
                                  ? `Push ${bc.delivery.pushDelivered}/${bc.delivery.targeted} · `
                                  : ''}
                                {formatRelativeTime(bc.createdAt)}
                              </span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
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
                        {'{customerName}'} {'{pppoeUsername}'} {'{status}'} {'{downTime}'} {'{downTimeBn}'} {'{downSince}'} {'{tj}'} {'{area}'} {'{ponPort}'} {'{timestamp}'}
                      </p>
                      <p className="text-[10.5px] leading-relaxed text-amber-700 dark:text-amber-300">
                        Optical Signal রাখা হয়নি: MikroTik PPPoE session থেকে ONU optical power পাওয়া যায় না; এই notification flow-তে OLT optical data যুক্ত নেই।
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
                          id="employee-alert-routing"
                          type="checkbox"
                          checked={employeeRoutingEnabledDraft}
                          onChange={(e) => setEmployeeRoutingEnabledDraft(e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-blue-600"
                        />
                        <label htmlFor="employee-alert-routing" className="space-y-1">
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
                    form="admin-broadcast-form"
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
