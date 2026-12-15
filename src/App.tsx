import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, setAuthToken, setOnUnauthorized } from './api/client';
import { AppsScriptView } from './components/AppsScriptView';
import { CustomersView } from './components/CustomersView';
import { DashboardView } from './components/DashboardView';
import { DataUploadView } from './components/DataUploadView';
import { DiscordView } from './components/DiscordView';
import { DueAlertView } from './components/DueAlertView';
import { EmployeesView } from './components/EmployeesView';
import { HeaderBar } from './components/HeaderBar';
import { InvoiceModal } from './components/InvoiceModal';
import { LoginPage } from './components/LoginPage';
import { MikrotikView } from './components/MikrotikView';
import { MobileBottomNav } from './components/MobileBottomNav';
import { NetworkDiagramView } from './components/NetworkDiagramView';
import { NotificationCenter } from './components/NotificationCenter';
import { OfflineIndicator } from './components/OfflineIndicator';
import { OltView } from './components/OltView';
import { PaidCustomersView } from './components/PaidCustomersView';
import { PonView } from './components/PonView';
import { NAV_ITEMS, Sidebar } from './components/Sidebar';
import { WhatsAppModal, type WhatsAppModalPayload } from './components/WhatsAppModal';
import type {
  AdminBroadcastRecord,
  AutoPushConfig,
  Customer,
  EmployeePublic,
  ExpiryCategory,
  MikrotikSession,
  NavSection,
  NetworkConnectionSummary,
  NetworkDiagramConfig,
  PaymentReceipt,
  PonArea,
  PonGroup,
  PonTjBox,
  PushDevicePublic,
  UploadPreviewRow,
  VsolOnuRecord,
} from './types/portal';
import { getDaysUntilExpiry, getLocalISODate } from './utils/billing';
import { findMatchingCustomerForSession } from './utils/network';
import {
  buildSessionOutageKey,
  clampOfflineNotifyDelaySec,
  DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
  DEFAULT_NETWORK_NOTIFICATION_PREFS,
  detectNetworkTransitionEvents,
  formatNetworkNotificationEvent,
  isCustomerNotificationEnabled,
  type NetworkNotificationEvent,
  type NetworkNotificationPrefs,
} from './utils/networkNotifications';
import {
  getOsNotificationSupport,
  isWebPushSupported,
  playAlertChime,
  showOsNotification,
  subscribeBrowserToWebPush,
} from './utils/osNotifications';
import { clearSensitiveLocalCaches } from './utils/securityGuard';

function sameAutoPushConfig(a: AutoPushConfig, b: AutoPushConfig): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('speednet_theme') === 'dark';
    } catch {
      return false;
    }
  });

  const [authLoading, setAuthLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [sheetsWarning, setSheetsWarning] = useState<string | null>(null);
  const [employee, setEmployee] = useState<EmployeePublic | null>(null);

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [receipts, setReceipts] = useState<PaymentReceipt[]>([]);
  const [employees, setEmployees] = useState<EmployeePublic[]>([]);
  const [pons, setPons] = useState<PonGroup[]>([]);
  const [areas, setAreas] = useState<PonArea[]>([]);
  const [tjBoxes, setTjBoxes] = useState<PonTjBox[]>([]);
  const [networkDiagram, setNetworkDiagram] = useState<NetworkDiagramConfig>({ positions: {} });
  const [mikrotikSessions, setMikrotikSessions] = useState<MikrotikSession[]>([]);
  const [oltOnus, setOltOnus] = useState<VsolOnuRecord[]>([]);
  const latestOltOnusRef = useRef<VsolOnuRecord[]>([]);
  latestOltOnusRef.current = oltOnus;
  const [networkSummary, setNetworkSummary] = useState<NetworkConnectionSummary | undefined>(
    undefined
  );
  const [liveStreamConnected, setLiveStreamConnected] = useState(false);
  const [referenceDate, setReferenceDate] = useState<string>(getLocalISODate());
  const [refreshing, setRefreshing] = useState(false);

  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const previousSectionBeforeNotifications = useRef<NavSection>('dashboard');
  const [dueBucketFilter, setDueBucketFilter] = useState<ExpiryCategory | 'all'>('all');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Modals
  const [whatsAppPayload, setWhatsAppPayload] = useState<WhatsAppModalPayload | null>(null);
  const [activeInvoice, setActiveInvoice] = useState<PaymentReceipt | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Live Windows & Mobile OS Notification Preferences + Event History
  const [notifPrefs, setNotifPrefs] = useState<NetworkNotificationPrefs>(() => {
    try {
      const raw = localStorage.getItem('speednet_network_notif_prefs');
      if (raw) {
        return { ...DEFAULT_NETWORK_NOTIFICATION_PREFS, ...JSON.parse(raw) };
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_NETWORK_NOTIFICATION_PREFS;
  });
  const [notifEvents, setNotifEvents] = useState<NetworkNotificationEvent[]>(() => {
    try {
      const raw = localStorage.getItem('speednet_network_notif_events');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.slice(0, 60);
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [unreadNotifIds, setUnreadNotifIds] = useState<string[]>([]);
  const [broadcasts, setBroadcasts] = useState<AdminBroadcastRecord[]>([]);
  const [pushDevices, setPushDevices] = useState<PushDevicePublic[]>([]);
  const [registeredDevicesCount, setRegisteredDevicesCount] = useState(0);
  const [pushVapidKey, setPushVapidKey] = useState<string | null>(null);
  const [pushDeviceRegistered, setPushDeviceRegistered] = useState(false);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [autoPushConfig, setAutoPushConfig] = useState<AutoPushConfig>({
    enabled: true,
    notifyConnectionDown: true,
    notifyConnectionOnline: true,
    notifyHighDb: true,
    includeWeakDb: false,
    highLossThresholdDbm: -28,
    linkDownScope: 'all',
    offlineNotifyDelaySec: 0,
    smsGatewayUrl: '',
    smsAdminMobile: '',
    smsRelayDiscord: false,
    messageTemplates: DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
    employeeRoutingEnabled: false,
    employeeAlertRoutes: [],
    stillOfflineFollowupDelaySec: 0,
  });

  const seenBroadcastIdsRef = useRef<Set<string>>(
    (() => {
      try {
        const raw = localStorage.getItem('speednet_seen_broadcast_ids_v1');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return new Set(parsed.map(String));
        }
      } catch {
        // ignore
      }
      return new Set<string>();
    })()
  );
  const broadcastsInitializedRef = useRef(false);
  const ingestIncomingBroadcastsRef = useRef<
    (incoming: AdminBroadcastRecord[], triggerAlerts: boolean) => void
  >(() => {});

  const persistSeenBroadcastIds = useCallback(() => {
    try {
      const list = Array.from(seenBroadcastIdsRef.current).slice(-120);
      localStorage.setItem('speednet_seen_broadcast_ids_v1', JSON.stringify(list));
    } catch {
      // ignore
    }
  }, []);

  const broadcastToEvent = useCallback((bc: AdminBroadcastRecord): NetworkNotificationEvent => {
    const severity: 'critical' | 'warning' | 'success' =
      bc.priority === 'urgent' ? 'critical' : bc.priority === 'warning' ? 'warning' : 'success';
    return {
      id: `broadcast-${bc.id}`,
      type: 'admin_broadcast',
      severity,
      title: bc.title,
      body: bc.sentByName ? `${bc.body} — ${bc.sentByName}` : bc.body,
      customerName: bc.sentByName || 'Admin',
      statusLabel: bc.priority === 'urgent' ? 'Urgent Notice' : 'Admin Notice',
      timestamp: bc.createdAt,
    };
  }, []);

  const notifPrefsRef = useRef<NetworkNotificationPrefs>(notifPrefs);
  notifPrefsRef.current = notifPrefs;

  const prevTelemetryRef = useRef<{
    initialized: boolean;
    sessions: MikrotikSession[];
    onus: VsolOnuRecord[];
    seenEventIds: Set<string>;
    notifiedOutageKeys: Set<string>;
  }>({
    initialized: false,
    sessions: [],
    onus: [],
    seenEventIds: new Set(notifEvents.map((e) => e.id)),
    notifiedOutageKeys: new Set<string>(),
  });

  const handleUpdateNotifPrefs = useCallback((next: NetworkNotificationPrefs) => {
    const normalized: NetworkNotificationPrefs = {
      ...next,
      offlineNotifyDelaySec: clampOfflineNotifyDelaySec(next.offlineNotifyDelaySec),
    };
    setNotifPrefs(normalized);
    try {
      localStorage.setItem('speednet_network_notif_prefs', JSON.stringify(normalized));
    } catch {
      // ignore storage restrictions
    }
  }, []);

  const persistNotifEvents = useCallback((list: NetworkNotificationEvent[]) => {
    try {
      localStorage.setItem('speednet_network_notif_events', JSON.stringify(list.slice(0, 60)));
    } catch {
      // ignore
    }
  }, []);

  const linkDownScopeRef = useRef(autoPushConfig.linkDownScope || 'all');
  linkDownScopeRef.current = autoPushConfig.linkDownScope || 'all';

  const offlineDelaySecRef = useRef<number>(
    clampOfflineNotifyDelaySec(
      autoPushConfig.offlineNotifyDelaySec ?? notifPrefs.offlineNotifyDelaySec ?? 0
    )
  );
  offlineDelaySecRef.current = clampOfflineNotifyDelaySec(
    autoPushConfig.offlineNotifyDelaySec ?? notifPrefs.offlineNotifyDelaySec ?? 0
  );
  const messageTemplatesRef = useRef(autoPushConfig.messageTemplates);
  messageTemplatesRef.current = autoPushConfig.messageTemplates;

  const processNetworkTelemetryUpdate = useCallback(
    (params: {
      nextSessions: MikrotikSession[];
      nextOnus?: VsolOnuRecord[];
      nextCustomers: Customer[];
      serverEvents?: NetworkNotificationEvent[];
    }) => {
      const { nextSessions, nextOnus = latestOltOnusRef.current, nextCustomers, serverEvents = [] } =
        params;
      const state = prevTelemetryRef.current;
      const prefs = notifPrefsRef.current;
      const employeeRoutingEnabled = Boolean(
        autoPushConfigRef.current.employeeRoutingEnabled
      );
      const activeScope = linkDownScopeRef.current;
      const activeDelaySec = offlineDelaySecRef.current;

      const belongsToPortalCustomer = (ev: NetworkNotificationEvent): boolean => {
        if (ev.type === 'admin_broadcast') return true;
        if (ev.customerId) {
          const cust = nextCustomers.find((c) => c.id === ev.customerId);
          return cust ? isCustomerNotificationEnabled(activeScope, cust) : false;
        }
        if (ev.pppoeUsername) {
          const cust = findMatchingCustomerForSession(
            { id: '', username: ev.pppoeUsername, online: false },
            nextCustomers
          );
          return cust ? isCustomerNotificationEnabled(activeScope, cust) : false;
        }
        return false;
      };

      const portalServerEvents = serverEvents
        .filter(belongsToPortalCustomer)
        .filter(
          (event) =>
            !employeeRoutingEnabled ||
            (event.type !== 'connection_down' && event.type !== 'connection_online')
        );

      if (!state.initialized) {
        state.initialized = true;
        state.sessions = nextSessions;
        state.onus = nextOnus;
        for (const s of nextSessions) {
          if (!s.online && s.offlineSince) {
            state.notifiedOutageKeys.add(buildSessionOutageKey(s.username, s.offlineSince));
          }
        }
        for (const se of portalServerEvents) state.seenEventIds.add(se.id);
        if (portalServerEvents.length > 0) {
          setNotifEvents((prev) => {
            const existing = new Set(prev.map((p) => p.id));
            const merged = [
              ...portalServerEvents
                .filter((s) => !existing.has(s.id))
                .map((event) =>
                  formatNetworkNotificationEvent(event, messageTemplatesRef.current)
                ),
              ...prev,
            ].slice(0, 60);
            persistNotifEvents(merged);
            return merged;
          });
        }
        return;
      }

      for (const s of nextSessions) {
        if (s.online) {
          const uKey = String(s.username || '').trim().toLowerCase();
          if (uKey) {
            for (const k of Array.from(state.notifiedOutageKeys)) {
              if (k.startsWith(`${uKey}::`)) {
                state.notifiedOutageKeys.delete(k);
              }
            }
          }
        }
      }

      const localDetected = detectNetworkTransitionEvents({
        prevOnus: state.onus,
        nextOnus,
        prevSessions: state.sessions,
        nextSessions,
        customers: nextCustomers,
        alreadyNotifiedOutageKeys: state.notifiedOutageKeys,
        onlyPortalCustomers: true,
        prefs: {
          ...prefs,
          ...(employeeRoutingEnabled
            ? { notifyConnectionDown: false, notifyConnectionOnline: false }
            : {}),
          linkDownScope: activeScope,
          offlineNotifyDelaySec: activeDelaySec,
        },
      });

      for (const ev of localDetected) {
        if (ev.type === 'connection_down' && ev.outageKey) {
          state.notifiedOutageKeys.add(ev.outageKey);
        }
      }

      state.sessions = nextSessions;
      state.onus = nextOnus;

      const filteredServerEvents = portalServerEvents.filter((ev) => {
        if (ev.type === 'connection_down') {
          if (!prefs.notifyConnectionDown || activeScope === 'off') return false;
          return true;
        }
        if (ev.type === 'connection_online' && !prefs.notifyConnectionOnline) return false;
        if (ev.type === 'db_high' && !prefs.notifyHighDb) return false;
        return true;
      });

      const combinedFresh: NetworkNotificationEvent[] = [];
      for (const ev of [...localDetected, ...filteredServerEvents]) {
        if (state.seenEventIds.has(ev.id)) continue;
        state.seenEventIds.add(ev.id);
        combinedFresh.push(formatNetworkNotificationEvent(ev, messageTemplatesRef.current));
      }

      if (combinedFresh.length === 0) return;

      setNotifEvents((prev) => {
        const nextList = [...combinedFresh, ...prev].slice(0, 60);
        persistNotifEvents(nextList);
        return nextList;
      });
      setUnreadNotifIds((prev) => [...combinedFresh.map((e) => e.id), ...prev].slice(0, 60));

      if (prefs.enabled) {
        // Dispatch native Windows & Mobile OS notifications (capped at 5 per tick to avoid flood)
        const toDispatch = combinedFresh.slice(0, 5);
        for (const ev of toDispatch) {
          void showOsNotification(ev);
        }
        if (prefs.soundEnabled) {
          const topSeverity = toDispatch.some((e) => e.severity === 'critical')
            ? 'critical'
            : toDispatch.some((e) => e.severity === 'warning')
              ? 'warning'
              : 'success';
          playAlertChime(topSeverity);
        }
      }
    },
    [persistNotifEvents]
  );

  // Sync Tailwind v4 .dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('speednet_theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage restrictions
    }
  }, [darkMode]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

  const loadPortalData = useCallback(
    async (refreshFromSheets = false) => {
      setRefreshing(true);
      try {
        const data = await api.getPortalData(refreshFromSheets);
        setCustomers(data.customers);
        setReceipts(data.receipts);
        setEmployees(data.employees);
        setPons(data.pons || []);
        setAreas(data.areas || []);
        setTjBoxes(data.tjBoxes || []);
        if (data.networkDiagram) {
          setNetworkDiagram(data.networkDiagram);
        }
        if (data.autoPushConfig) {
          if (!sameAutoPushConfig(autoPushConfigRef.current, data.autoPushConfig)) {
            autoPushConfigRef.current = data.autoPushConfig;
            messageTemplatesRef.current = data.autoPushConfig.messageTemplates;
            setAutoPushConfig(data.autoPushConfig);
          }
        }
        setMikrotikSessions(data.mikrotikSessions || []);
        setOltOnus(data.oltOnus || []);
        setNetworkSummary(data.networkSummary);
        setReferenceDate(data.referenceDate || getLocalISODate());
        if (Array.isArray(data.broadcasts)) {
          ingestIncomingBroadcastsRef.current(data.broadcasts, true);
        }
        processNetworkTelemetryUpdate({
          nextSessions: data.mikrotikSessions || [],
          nextOnus: data.oltOnus || [],
          nextCustomers: data.customers,
          serverEvents: data.networkEvents || [],
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to refresh portal data');
      } finally {
        setRefreshing(false);
      }
    },
    [processNetworkTelemetryUpdate, showToast]
  );

  const selectSection = useCallback((sec: NavSection) => {
    if (sec === 'notifications') {
      previousSectionBeforeNotifications.current =
        activeSection === 'notifications' ? 'dashboard' : activeSection;
      setNotifDrawerOpen(true);
    } else {
      setNotifDrawerOpen(false);
    }
    setActiveSection(sec);
    if (sec === 'dueAlert') setDueBucketFilter('all');
    try {
      const targetHash = `#${sec}`;
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, '', targetHash);
      }
    } catch {
      // ignore history restrictions
    }
  }, [activeSection]);

  const handleAuthSuccess = useCallback(
    (emp: EmployeePublic) => {
      setEmployee(emp);
      setNeedsSetup(false);
      // Restore URL hash section if permitted; otherwise select first permitted section
      const rawHash =
        typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : '';
      const hashItem = NAV_ITEMS.find(
        (item) => item.id === rawHash && emp.permissions[item.id]
      );
      const firstPermitted = NAV_ITEMS.find((item) => emp.permissions[item.id]);
      const nextSection = hashItem ? hashItem.id : firstPermitted ? firstPermitted.id : 'dashboard';
      if (nextSection === 'notifications') {
        previousSectionBeforeNotifications.current =
          NAV_ITEMS.find((item) => item.id !== 'notifications' && emp.permissions[item.id])?.id ||
          'dashboard';
        setNotifDrawerOpen(true);
      } else {
        setNotifDrawerOpen(false);
      }
      setActiveSection(nextSection);
      void loadPortalData();
    },
    [loadPortalData]
  );

  const loadAuthStatus = useCallback(async () => {
    setAuthLoading(true);
    try {
      const status = await api.getAuthStatus();
      setNeedsSetup(status.needsSetup);
      setSheetsWarning(status.sheetsWarning || null);
      if (status.employee) {
        handleAuthSuccess(status.employee);
      }
    } catch {
      setNeedsSetup(false);
    } finally {
      setAuthLoading(false);
    }
  }, [handleAuthSuccess]);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    setOnUnauthorized(() => {
      setEmployee(null);
      setCustomers([]);
      setReceipts([]);
      setEmployees([]);
      setPons([]);
      setAreas([]);
      setTjBoxes([]);
      setMikrotikSessions([]);
      setOltOnus([]);
      setNetworkSummary(undefined);
      clearSensitiveLocalCaches();
      void loadAuthStatus();
    });
    return () => setOnUnauthorized(null);
  }, [loadAuthStatus]);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthToken(null);
    setEmployee(null);
    setCustomers([]);
    setReceipts([]);
    setEmployees([]);
    setPons([]);
    setAreas([]);
    setMikrotikSessions([]);
    setOltOnus([]);
    setNetworkSummary(undefined);
    clearSensitiveLocalCaches();
    try {
      if (window.location.hash) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    } catch {
      // ignore
    }
    void loadAuthStatus();
  }, [loadAuthStatus]);

  // Alert count for sidebar badge (expired + expiring within 5 days)
  const alertCount = useMemo(() => {
    return customers.filter(
      (c) => c.status !== 'Disabled' && getDaysUntilExpiry(c.expDate, referenceDate) <= 5
    ).length;
  }, [customers, referenceDate]);

  // Customer CRUD handlers
  const handleCreateCustomer = useCallback(
    async (payload: Parameters<typeof api.createCustomer>[0]) => {
      const res = await api.createCustomer(payload);
      setCustomers((prev) => [res.customer, ...prev]);
      showToast(`Customer ${res.customer.name} added.`);
    },
    [showToast]
  );

  const handleUpdateCustomer = useCallback(
    async (id: string, payload: Parameters<typeof api.updateCustomer>[1]) => {
      const prevCust = latestCustomersRef.current.find((c) => c.id === id);
      const res = await api.updateCustomer(id, payload);
      setCustomers((prev) => prev.map((c) => (c.id === res.customer.id ? res.customer : c)));
      if (
        prevCust &&
        (prevCust.ponId !== res.customer.ponId || prevCust.tjNumber !== res.customer.tjNumber)
      ) {
        const key = `cust::${res.customer.id}`;
        const matchedOnuIds = latestOltOnusRef.current
          .filter(
            (o) =>
              (o.custId &&
                res.customer.custId &&
                o.custId.trim().toLowerCase() === res.customer.custId.trim().toLowerCase()) ||
              (o.pppoeUsername &&
                res.customer.pppoeUsername &&
                o.pppoeUsername.trim().toLowerCase() ===
                  res.customer.pppoeUsername.trim().toLowerCase())
          )
          .map((o) => `onu::${o.id}`);
        setNetworkDiagram((prev) => {
          const keysToClear = [key, ...matchedOnuIds].filter((k) => Boolean(prev.positions?.[k]));
          if (keysToClear.length === 0) return prev;
          const nextPositions = { ...prev.positions };
          for (const k of keysToClear) delete nextPositions[k];
          return { ...prev, positions: nextPositions };
        });
      }
      showToast(`Customer ${res.customer.name} updated.`);
    },
    [showToast]
  );

  const handleToggleCustomerLinkDownAlert = useCallback(
    async (id: string, payload: boolean | { enabled?: boolean; muted?: boolean }) => {
      const normalized = typeof payload === 'boolean' ? { enabled: payload } : payload;
      let previousCustomer: Customer | undefined;
      let optimisticCustomer: Customer | undefined;

      setCustomers((prev) =>
        prev.map((c) => {
          if (c.id !== id) return c;
          previousCustomer = c;
          const nextCustomer: Customer = {
            ...c,
            ...(typeof normalized.enabled === 'boolean'
              ? {
                  linkDownSmsEnabled: normalized.enabled,
                  ...(normalized.enabled ? { linkDownMuted: false } : {}),
                }
              : {}),
            ...(typeof normalized.muted === 'boolean'
              ? {
                  linkDownMuted: normalized.muted,
                }
              : {}),
          };
          optimisticCustomer = nextCustomer;
          return nextCustomer;
        })
      );

      if (optimisticCustomer) {
        const activeForCustomer = isCustomerNotificationEnabled(
          linkDownScopeRef.current,
          optimisticCustomer
        );
        showToast(
          activeForCustomer
            ? `${optimisticCustomer.name}-এর নোটিফিকেশন ও অ্যালার্ট চালু হয়েছে।`
            : `${optimisticCustomer.name}-এর নোটিফিকেশন বন্ধ করা হয়েছে।`
        );
      }

      try {
        const res = await api.updateCustomerLinkDownAlert(id, normalized);
        setCustomers((prev) => prev.map((c) => (c.id === res.customer.id ? res.customer : c)));
      } catch (err) {
        if (previousCustomer) {
          const rollback = previousCustomer;
          setCustomers((prev) => prev.map((c) => (c.id === rollback.id ? rollback : c)));
        }
        showToast(err instanceof Error ? err.message : 'Failed to update alert setting.');
      }
    },
    [showToast]
  );

  const autoPushConfigRef = useRef(autoPushConfig);
  autoPushConfigRef.current = autoPushConfig;
  const autoPushSeqRef = useRef(0);

  const handleUpdateAutoPushConfig = useCallback(
    async (patch: Partial<AutoPushConfig>) => {
      const seq = ++autoPushSeqRef.current;
      const previous = autoPushConfigRef.current;
      const optimistic: AutoPushConfig = {
        ...previous,
        ...patch,
        ...(patch.offlineNotifyDelaySec !== undefined
          ? { offlineNotifyDelaySec: clampOfflineNotifyDelaySec(patch.offlineNotifyDelaySec) }
          : {}),
      };

      autoPushConfigRef.current = optimistic;
      messageTemplatesRef.current = optimistic.messageTemplates;
      setAutoPushConfig(optimistic);
      handleUpdateNotifPrefs({
        ...notifPrefsRef.current,
        ...(optimistic.notifyConnectionDown !== undefined
          ? { notifyConnectionDown: optimistic.notifyConnectionDown }
          : {}),
        ...(optimistic.notifyConnectionOnline !== undefined
          ? { notifyConnectionOnline: optimistic.notifyConnectionOnline }
          : {}),
        ...(optimistic.linkDownScope !== undefined
          ? { linkDownScope: optimistic.linkDownScope }
          : {}),
        ...(optimistic.offlineNotifyDelaySec !== undefined
          ? { offlineNotifyDelaySec: optimistic.offlineNotifyDelaySec }
          : {}),
      });

      try {
        const res = await api.updateAutoPushConfig(patch);
        if (seq !== autoPushSeqRef.current) return;
        autoPushConfigRef.current = res.autoPushConfig;
        messageTemplatesRef.current = res.autoPushConfig.messageTemplates;
        setAutoPushConfig(res.autoPushConfig);
        handleUpdateNotifPrefs({
          ...notifPrefsRef.current,
          ...(res.autoPushConfig.notifyConnectionDown !== undefined
            ? { notifyConnectionDown: res.autoPushConfig.notifyConnectionDown }
            : {}),
          ...(res.autoPushConfig.notifyConnectionOnline !== undefined
            ? { notifyConnectionOnline: res.autoPushConfig.notifyConnectionOnline }
            : {}),
          ...(res.autoPushConfig.linkDownScope !== undefined
            ? { linkDownScope: res.autoPushConfig.linkDownScope }
            : {}),
          ...(res.autoPushConfig.offlineNotifyDelaySec !== undefined
            ? { offlineNotifyDelaySec: res.autoPushConfig.offlineNotifyDelaySec }
            : {}),
        });
        showToast('নোটিফিকেশন ও সময়সীমা সেটিংস সেভ হয়েছে।');
      } catch (err) {
        if (seq === autoPushSeqRef.current) {
          autoPushConfigRef.current = previous;
          messageTemplatesRef.current = previous.messageTemplates;
          setAutoPushConfig(previous);
          handleUpdateNotifPrefs({
            ...notifPrefsRef.current,
            notifyConnectionDown: previous.notifyConnectionDown,
            notifyConnectionOnline: previous.notifyConnectionOnline,
            linkDownScope: previous.linkDownScope,
            offlineNotifyDelaySec: previous.offlineNotifyDelaySec,
          });
          showToast(err instanceof Error ? err.message : 'Failed to save notification settings.');
        }
        throw err;
      }
    },
    [handleUpdateNotifPrefs, showToast]
  );

  const handleDeleteCustomer = useCallback(
    async (id: string) => {
      const res = await api.deleteCustomer(id);
      setCustomers((prev) => prev.filter((c) => c.id !== id));
      if (res.networkDiagram) {
        setNetworkDiagram(res.networkDiagram);
      } else {
        const key = `cust::${id}`;
        setNetworkDiagram((prev) => {
          if (!prev.positions?.[key]) return prev;
          const nextPositions = { ...prev.positions };
          delete nextPositions[key];
          return { ...prev, positions: nextPositions };
        });
      }
      showToast('Customer removed.');
    },
    [showToast]
  );

  // Upload sync handler
  const handleSyncRows = useCallback(
    async (rows: UploadPreviewRow[]) => {
      const res = await api.syncUploadRows(rows);
      setCustomers(res.customers);
      const paymentsDetected = res.paymentsDetected ?? 0;
      showToast(
        `Synced ${res.added} new and ${res.updated} updated customers${
          paymentsDetected > 0 ? ` (${paymentsDetected} payment detected)` : ''
        }${res.unchanged > 0 ? ` · ${res.unchanged} unchanged skipped` : ''}.`
      );
      return {
        added: res.added,
        updated: res.updated,
        unchanged: res.unchanged ?? 0,
        skipped: res.skipped,
        paymentsDetected,
        sheetsSaved: res.sheetsSaved,
        sheetsWarning: res.sheetsWarning,
      };
    },
    [showToast]
  );

  // Employee CRUD handlers
  const handleCreateEmployee = useCallback(
    async (payload: Parameters<typeof api.createEmployee>[0]) => {
      const res = await api.createEmployee(payload);
      setEmployees((prev) => [...prev, res.employee]);
      showToast(`Employee ${res.employee.name} created.`);
    },
    [showToast]
  );

  const handleUpdateEmployee = useCallback(
    async (id: string, payload: Parameters<typeof api.updateEmployee>[1]) => {
      const res = await api.updateEmployee(id, payload);
      setEmployees((prev) => prev.map((e) => (e.id === res.employee.id ? res.employee : e)));
      if (employee && res.employee.id === employee.id) {
        setEmployee(res.employee);
      }
      showToast(`Permissions updated for ${res.employee.name}.`);
    },
    [employee, showToast]
  );

  const handleDeleteEmployee = useCallback(
    async (id: string) => {
      await api.deleteEmployee(id);
      setEmployees((prev) => prev.filter((e) => e.id !== id));
      showToast('Employee removed.');
    },
    [showToast]
  );

  // PON & Area handlers
  const handleCreatePon = useCallback(
    async (payload: {
      name: string;
      description?: string;
      splitterRatio?: string;
      measuredPowerDbm?: number;
      coreColor?: string;
    }) => {
      const res = await api.createPon(payload);
      setPons((prev) => [...prev, res.pon]);
      showToast(`PON "${res.pon.name}" created.`);
    },
    [showToast]
  );

  const handleUpdatePon = useCallback(
    async (
      id: string,
      payload: {
        name: string;
        description?: string;
        splitterRatio?: string | null;
        measuredPowerDbm?: number | null;
        coreColor?: string | null;
      }
    ) => {
      const res = await api.updatePon(id, payload);
      setPons((prev) => prev.map((p) => (p.id === res.pon.id ? res.pon : p)));
      showToast(`PON "${res.pon.name}" updated.`);
    },
    [showToast]
  );

  const handleDeletePon = useCallback(
    async (id: string) => {
      const res = await api.deletePon(id);
      setPons((prev) => prev.filter((p) => p.id !== id));
      setAreas(res.areas);
      setTjBoxes(res.tjBoxes || []);
      setCustomers(res.customers);
      showToast('PON deleted.');
    },
    [showToast]
  );

  const handleCreateArea = useCallback(
    async (payload: { ponId: string; name: string }) => {
      const res = await api.createArea(payload);
      setAreas((prev) => [...prev, res.area]);
      showToast(`Area "${res.area.name}" created.`);
    },
    [showToast]
  );

  const handleUpdateArea = useCallback(
    async (id: string, payload: { ponId: string; name: string }) => {
      const res = await api.updateArea(id, payload);
      setAreas((prev) => prev.map((a) => (a.id === res.area.id ? res.area : a)));
      if (res.customers) {
        setCustomers(res.customers);
      }
      showToast(`Area "${res.area.name}" updated.`);
    },
    [showToast]
  );

  const handleDeleteArea = useCallback(
    async (id: string) => {
      const res = await api.deleteArea(id);
      setAreas((prev) => prev.filter((a) => a.id !== id));
      setCustomers(res.customers);
      showToast('Area removed.');
    },
    [showToast]
  );

  const handleCreateTjBox = useCallback(
    async (payload: {
      ponId: string;
      name: string;
      area?: string;
      parentTjId?: string;
      parentSplitterPort?: number;
      splitterRatio?: string;
      oltToTjMeters?: number;
      measuredPowerDbm?: number;
      coreColor?: string;
    }) => {
      const res = await api.createTjBox(payload);
      setTjBoxes((prev) => [...prev, res.tjBox]);
      showToast(`TJ "${res.tjBox.name}" added inside PON.`);
    },
    [showToast]
  );

  const handleUpdateTjBox = useCallback(
    async (
      id: string,
      payload: {
        ponId: string;
        name: string;
        area?: string;
        parentTjId?: string | null;
        parentSplitterPort?: number | null;
        splitterRatio?: string | null;
        oltToTjMeters?: number | null;
        measuredPowerDbm?: number | null;
        coreColor?: string | null;
      }
    ) => {
      const res = await api.updateTjBox(id, payload);
      setTjBoxes((prev) => prev.map((t) => (t.id === res.tjBox.id ? res.tjBox : t)));
      if (res.customers) {
        setCustomers(res.customers);
      }
      showToast(`TJ "${res.tjBox.name}" updated.`);
    },
    [showToast]
  );

  const handleDeleteTjBox = useCallback(
    async (id: string) => {
      const res = await api.deleteTjBox(id);
      if (Array.isArray(res.tjBoxes)) {
        setTjBoxes(res.tjBoxes);
      } else {
        setTjBoxes((prev) =>
          prev
            .filter((t) => t.id !== id)
            .map((t) =>
              t.parentTjId === id
                ? { ...t, parentTjId: undefined, parentSplitterPort: undefined }
                : t
            )
        );
      }
      setCustomers(res.customers);
      showToast('TJ Box removed.');
    },
    [showToast]
  );

  const handleAssignCustomersToPon = useCallback(
    async (payload: {
      customerIds: string[];
      ponId: string;
      unassign?: boolean;
      area?: string;
      tjNumber?: string;
      oltToTjMeters?: number;
      tjDistanceMeters?: number;
      manualPowerDbm?: number | null;
      fiberCoreColor?: string | null;
      splitterPort?: number | null;
    }) => {
      const res = await api.assignCustomersToPon(payload);
      setCustomers(res.customers);
      if (res.networkDiagram) {
        setNetworkDiagram(res.networkDiagram);
      }
      showToast(
        payload.unassign || !payload.ponId
          ? `Removed ${res.updatedCount} customer(s) from PON.`
          : `Updated PON/Area/TJ tag for ${res.updatedCount} customer(s).`
      );
    },
    [showToast]
  );

  const handleOpenNotificationDrawer = useCallback(() => setNotifDrawerOpen(true), []);
  const handleNotificationDrawerOpenChange = useCallback(
    (open: boolean) => {
      setNotifDrawerOpen(open);
      if (!open && activeSection === 'notifications') {
        selectSection(previousSectionBeforeNotifications.current);
      }
    },
    [activeSection, selectSection]
  );

  const handleSaveDiagramConfig = useCallback(
    async (patch: Partial<NetworkDiagramConfig>, successMsg?: string) => {
      const res = await api.saveDiagramConfig(patch);
      setNetworkDiagram(res.networkDiagram);
      if (successMsg) showToast(successMsg);
    },
    [showToast]
  );

  // Sync incoming Admin Broadcast notifications -> live OS Notification + Bell Log + Toast
  const ingestIncomingBroadcasts = useCallback(
    (incoming: AdminBroadcastRecord[], triggerAlerts: boolean) => {
      setBroadcasts(incoming);
      if (!broadcastsInitializedRef.current) {
        broadcastsInitializedRef.current = true;
        for (const bc of incoming) seenBroadcastIdsRef.current.add(bc.id);
        persistSeenBroadcastIds();
        return;
      }

      const fresh: AdminBroadcastRecord[] = [];
      for (const bc of incoming) {
        if (seenBroadcastIdsRef.current.has(bc.id)) continue;
        seenBroadcastIdsRef.current.add(bc.id);
        fresh.push(bc);
      }
      if (fresh.length === 0) return;
      persistSeenBroadcastIds();

      const freshEvents = fresh.map(broadcastToEvent);
      setNotifEvents((prev) => {
        const existing = new Set(prev.map((e) => e.id));
        const nextList = [...freshEvents.filter((e) => !existing.has(e.id)), ...prev].slice(0, 60);
        persistNotifEvents(nextList);
        return nextList;
      });
      setUnreadNotifIds((prev) => [...freshEvents.map((e) => e.id), ...prev].slice(0, 60));

      if (!triggerAlerts) return;

      const latest = fresh[0];
      showToast(`📢 ${latest.title}: ${latest.body}`);
      const prefs = notifPrefsRef.current;
      if (getOsNotificationSupport().permission === 'granted') {
        for (const ev of freshEvents.slice(0, 3)) {
          void showOsNotification(ev);
        }
      }
      if (prefs.soundEnabled) {
        const topSeverity = freshEvents.some((e) => e.severity === 'critical')
          ? 'critical'
          : freshEvents.some((e) => e.severity === 'warning')
            ? 'warning'
            : 'success';
        playAlertChime(topSeverity);
      }
    },
    [broadcastToEvent, persistNotifEvents, persistSeenBroadcastIds, showToast]
  );
  ingestIncomingBroadcastsRef.current = ingestIncomingBroadcasts;

  // Load Push VAPID config + auto-register phone/PC for background Web Push if permission granted
  useEffect(() => {
    if (!employee) {
      setBroadcasts([]);
      setPushDevices([]);
      setRegisteredDevicesCount(0);
      setPushDeviceRegistered(false);
      broadcastsInitializedRef.current = false;
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const cfg = await api.getPushConfig();
        if (cancelled) return;
        setPushVapidKey(cfg.publicKey);
        setPushDevices(cfg.devices);
        setRegisteredDevicesCount(cfg.registeredDevicesCount);
        setPushDeviceRegistered(cfg.isCurrentEmployeeRegistered);
        if (cfg.autoPushConfig) {
          if (!sameAutoPushConfig(autoPushConfigRef.current, cfg.autoPushConfig)) {
            autoPushConfigRef.current = cfg.autoPushConfig;
            messageTemplatesRef.current = cfg.autoPushConfig.messageTemplates;
            setAutoPushConfig(cfg.autoPushConfig);
          }
        }
        ingestIncomingBroadcasts(cfg.broadcasts || [], false);

        // Automatically bind this saved phone/PC to Web Push whenever notification permission is already granted
        if (
          isWebPushSupported() &&
          getOsNotificationSupport().permission === 'granted' &&
          cfg.publicKey
        ) {
          const subRes = await subscribeBrowserToWebPush(cfg.publicKey);
          if (!cancelled && subRes.ok) {
            const saved = await api.subscribePushDevice(subRes.subscription).catch(() => null);
            if (!cancelled && saved) {
              setPushDevices(saved.devices);
              setRegisteredDevicesCount(saved.registeredDevicesCount);
              setPushDeviceRegistered(true);
            }
          }
        }
      } catch {
        // Silent fallback if push config unavailable
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [employee, ingestIncomingBroadcasts]);

  // Listen for Service Worker push messages while app is open (deduplicates OS popups & updates live bell)
  useEffect(() => {
    if (!employee || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      const msg = event.data as
        | { type?: string; payload?: { broadcastId?: string; title?: string; body?: string; priority?: 'info' | 'warning' | 'urgent'; sentByName?: string; timestamp?: string } }
        | undefined;
      if (!msg || msg.type !== 'SPEEDNET_PUSH_RECEIVED' || !msg.payload) return;
      const p = msg.payload;
      if (p.broadcastId) {
        seenBroadcastIdsRef.current.add(p.broadcastId);
        persistSeenBroadcastIds();
        const ev = broadcastToEvent({
          id: p.broadcastId,
          title: p.title || 'SpeedNet Rupsha Alert',
          body: p.body || '',
          priority: p.priority || 'info',
          targetMode: 'all',
          sentById: 'admin',
          sentByName: p.sentByName || 'Admin',
          createdAt: p.timestamp || new Date().toISOString(),
        });
        setNotifEvents((prev) => {
          if (prev.some((x) => x.id === ev.id)) return prev;
          const next = [ev, ...prev].slice(0, 60);
          persistNotifEvents(next);
          return next;
        });
        setUnreadNotifIds((prev) => (prev.includes(ev.id) ? prev : [ev.id, ...prev].slice(0, 60)));
        showToast(`📢 ${ev.title}`);
        if (notifPrefsRef.current.soundEnabled) {
          playAlertChime(ev.severity);
        }
      }
      void api
        .getBroadcastNotifications()
        .then((res) => {
          setBroadcasts(res.broadcasts);
          setPushDevices(res.devices);
          setRegisteredDevicesCount(res.registeredDevicesCount);
        })
        .catch(() => {});
    };

    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [broadcastToEvent, employee, persistNotifEvents, persistSeenBroadcastIds, showToast]);

  // Poll for new Admin Broadcasts every 20s while any staff/admin has the portal open
  useEffect(() => {
    if (!employee) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await api.getBroadcastNotifications();
        setPushDevices(res.devices);
        setRegisteredDevicesCount(res.registeredDevicesCount);
        ingestIncomingBroadcasts(res.broadcasts || [], true);
      } catch {
        // Silent background check
      }
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [employee, ingestIncomingBroadcasts]);

  const latestCustomersRef = useRef<Customer[]>(customers);
  latestCustomersRef.current = customers;

  // Real-time 0s Server-Sent Events stream for instant MikroTik live status updates (diagram & customer list)
  useEffect(() => {
    if (!employee) {
      setLiveStreamConnected(false);
      return;
    }
    const canSeeTelemetry =
      employee.permissions.dashboard ||
      employee.permissions.customers ||
      employee.permissions.pon ||
      employee.permissions.networkDiagram ||
      employee.permissions.mikrotik ||
      employee.permissions.olt;
    if (!canSeeTelemetry) return;

    let cancelled = false;
    let activeController: AbortController | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (cancelled) return;
      activeController = new AbortController();
      void api
        .subscribeNetworkStream({
          signal: activeController.signal,
          onConnected: () => {
            if (!cancelled) setLiveStreamConnected(true);
          },
          onSnapshot: (snap) => {
            if (cancelled) return;
            setLiveStreamConnected(true);
            const nextSessions = Array.isArray(snap.mikrotikSessions)
              ? snap.mikrotikSessions
              : [];
            const nextOnus = Array.isArray(snap.oltOnus)
              ? snap.oltOnus
              : latestOltOnusRef.current;
            setMikrotikSessions(nextSessions);
            if (Array.isArray(snap.oltOnus)) {
              setOltOnus(snap.oltOnus);
            }
            if (snap.networkSummary) {
              setNetworkSummary(snap.networkSummary);
            }
            processNetworkTelemetryUpdate({
              nextSessions,
              nextOnus,
              nextCustomers: latestCustomersRef.current,
              serverEvents: snap.networkEvents || [],
            });
          },
          onError: () => {
            if (!cancelled) setLiveStreamConnected(false);
          },
        })
        .finally(() => {
          if (!cancelled) {
            setLiveStreamConnected(false);
            reconnectTimer = window.setTimeout(connect, 2_500);
          }
        });
    };

    connect();

    return () => {
      cancelled = true;
      setLiveStreamConnected(false);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      activeController?.abort();
    };
  }, [employee, processNetworkTelemetryUpdate]);

  // Auto-fetch live status periodically when MikroTik / OLT API is connected or Live Notifications are ON
  useEffect(() => {
    if (!employee) return;
    const hasPullApi =
      (networkSummary?.mikrotikConfigured &&
        (networkSummary.mikrotikMode === 'rest' ||
          networkSummary.mikrotikMode === 'native' ||
          networkSummary.mikrotikMode === 'hybrid')) ||
      Boolean(networkSummary?.oltConfigured);
    const shouldPoll =
      Boolean(notifPrefs.enabled) ||
      Boolean(autoPushConfig.employeeRoutingEnabled) ||
      Boolean(networkSummary?.mikrotikConfigured) ||
      Boolean(networkSummary?.oltConfigured) ||
      activeSection === 'networkDiagram' ||
      activeSection === 'mikrotik' ||
      activeSection === 'olt';
    if (!shouldPoll) return;

    const baseIntervalMs =
      notifPrefs.enabled || autoPushConfig.employeeRoutingEnabled ? 20_000 : 30_000;
    const mkPollMs =
      networkSummary?.mikrotikConfigured && networkSummary.mikrotikPollingSec
        ? Math.max(3_000, networkSummary.mikrotikPollingSec * 1000)
        : null;
    // When SSE is active, fallback poll stays gentle so Customer clicks stay snappy
    const intervalMs = autoPushConfig.employeeRoutingEnabled
      ? Math.max(20_000, mkPollMs || 0, liveStreamConnected ? 25_000 : 0)
      : liveStreamConnected
        ? 25_000
        : mkPollMs &&
            (activeSection === 'mikrotik' ||
              activeSection === 'networkDiagram' ||
              activeSection === 'olt')
          ? Math.min(baseIntervalMs, mkPollMs)
          : baseIntervalMs;
    const timer = window.setInterval(async () => {
      try {
        const shouldRefreshNetwork =
          Boolean(hasPullApi) &&
          (!liveStreamConnected || Boolean(autoPushConfig.employeeRoutingEnabled));
        const data = await api.getPortalData(shouldRefreshNetwork);
        setCustomers(data.customers);
        setMikrotikSessions(data.mikrotikSessions || []);
        setOltOnus(data.oltOnus || []);
        setNetworkSummary(data.networkSummary);
        if (data.autoPushConfig) {
          if (!sameAutoPushConfig(autoPushConfigRef.current, data.autoPushConfig)) {
            autoPushConfigRef.current = data.autoPushConfig;
            messageTemplatesRef.current = data.autoPushConfig.messageTemplates;
            setAutoPushConfig(data.autoPushConfig);
          }
        }
        if (Array.isArray(data.broadcasts)) {
          ingestIncomingBroadcastsRef.current(data.broadcasts, true);
        }
        processNetworkTelemetryUpdate({
          nextSessions: data.mikrotikSessions || [],
          nextOnus: data.oltOnus || [],
          nextCustomers: data.customers,
          serverEvents: data.networkEvents || [],
        });
      } catch {
        // Silent background refresh
      }
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [
    activeSection,
    employee,
    liveStreamConnected,
    networkSummary?.mikrotikConfigured,
    networkSummary?.mikrotikMode,
    networkSummary?.mikrotikPollingSec,
    networkSummary?.oltConfigured,
    notifPrefs.enabled,
    autoPushConfig.employeeRoutingEnabled,
    processNetworkTelemetryUpdate,
  ]);

  const handleSyncNetworkDashboard = useCallback(async () => {
    try {
      const res = await api.syncNetworkDashboardNow();
      setCustomers(res.customers);
      setMikrotikSessions(res.mikrotikSessions);
      if (Array.isArray(res.oltOnus)) {
        setOltOnus(res.oltOnus);
      }
      setNetworkSummary(res.networkSummary);
      processNetworkTelemetryUpdate({
        nextSessions: res.mikrotikSessions,
        nextOnus: Array.isArray(res.oltOnus) ? res.oltOnus : latestOltOnusRef.current,
        nextCustomers: res.customers,
        serverEvents: res.networkEvents || [],
      });
      showToast(res.message);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to sync network status.');
    }
  }, [processNetworkTelemetryUpdate, showToast]);

  if (authLoading) {
    return (
      <div className="portal-canvas min-h-screen flex items-center justify-center p-6">
        <div className="glass-panel rounded-2xl px-8 py-6 text-sm font-semibold text-slate-700 dark:text-slate-300">
          Loading SpeedNet Rupsha Billing Portal...
        </div>
      </div>
    );
  }

  if (!employee) {
    return (
      <>
        <LoginPage
          needsSetup={needsSetup}
          sheetsWarning={sheetsWarning}
          darkMode={darkMode}
          onToggleTheme={() => setDarkMode((d) => !d)}
          onAuthSuccess={handleAuthSuccess}
        />
        <OfflineIndicator />
      </>
    );
  }

  const canAccessActive = employee.permissions[activeSection];

  return (
    <div className="portal-canvas min-h-screen flex text-slate-900 dark:text-slate-100">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={selectSection}
        employee={employee}
        alertCount={alertCount}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <HeaderBar
          activeSection={activeSection}
          employee={employee}
          darkMode={darkMode}
          refreshing={refreshing}
          notificationSlot={
            <NotificationCenter
              employee={employee}
              employees={employees}
              prefs={notifPrefs}
              onUpdatePrefs={handleUpdateNotifPrefs}
              autoPushConfig={autoPushConfig}
              onUpdateAutoPushConfig={handleUpdateAutoPushConfig}
              events={notifEvents}
              unreadCount={unreadNotifIds.length}
              onMarkAllRead={() => setUnreadNotifIds([])}
              onClearEvents={() => {
                setNotifEvents([]);
                setUnreadNotifIds([]);
                persistNotifEvents([]);
              }}
              onAddLocalEvent={(ev) => {
                prevTelemetryRef.current.seenEventIds.add(ev.id);
                setNotifEvents((prev) => {
                  const next = [ev, ...prev].slice(0, 60);
                  persistNotifEvents(next);
                  return next;
                });
              }}
              oltOnus={oltOnus}
              mikrotikSessions={mikrotikSessions}
              customers={customers}
              onToggleCustomerLinkDownAlert={handleToggleCustomerLinkDownAlert}
              broadcasts={broadcasts}
              pushDevices={pushDevices}
              registeredDevicesCount={registeredDevicesCount}
              pushVapidKey={pushVapidKey}
              pushDeviceRegistered={pushDeviceRegistered}
              onPushDevicesChanged={(nextDevices, count, isReg) => {
                setPushDevices(nextDevices);
                setRegisteredDevicesCount(count);
                if (typeof isReg === 'boolean') {
                  setPushDeviceRegistered(isReg);
                }
              }}
              onBroadcastSent={(record, nextDevices, count) => {
                seenBroadcastIdsRef.current.add(record.id);
                persistSeenBroadcastIds();
                setBroadcasts((prev) => [record, ...prev.filter((b) => b.id !== record.id)].slice(0, 60));
                setPushDevices(nextDevices);
                setRegisteredDevicesCount(count);
                const ev = broadcastToEvent(record);
                setNotifEvents((prev) => {
                  const next = [ev, ...prev.filter((e) => e.id !== ev.id)].slice(0, 60);
                  persistNotifEvents(next);
                  return next;
                });
                showToast(`📢 ব্রডকাস্ট পাঠানো হয়েছে (${record.delivery?.pushDelivered ?? 0}টি ডিভাইসে Push)`);
              }}
              onDeleteBroadcast={async (id) => {
                const res = await api.deleteBroadcastNotification(id);
                setBroadcasts(res.broadcasts);
              }}
              onOpenMikrotik={
                employee.permissions.mikrotik ? () => selectSection('mikrotik') : undefined
              }
              onOpenDiagram={
                employee.permissions.networkDiagram
                  ? () => selectSection('networkDiagram')
                  : undefined
              }
              externalOpen={notifDrawerOpen}
              onExternalOpenChange={handleNotificationDrawerOpenChange}
              focusTemplates={activeSection === 'notifications'}
            />
          }
          onToggleTheme={() => setDarkMode((d) => !d)}
          onRefresh={() => void loadPortalData(true)}
          onLogout={() => void handleLogout()}
          onOpenMobileMenu={() => setMobileNavOpen(true)}
        />

        <main className="flex-1 px-3.5 py-4 pb-28 sm:p-6 sm:pb-28 lg:px-6 lg:py-5 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {!canAccessActive ? (
            <div className="glass-panel rounded-2xl p-10 text-center">
              <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
                Access Restricted
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                Your employee role does not have permission to view this section. Contact Admin.
              </p>
            </div>
          ) : (
            <>
              {activeSection === 'dashboard' && (
                <DashboardView
                  customers={customers}
                  receipts={receipts}
                  pons={pons}
                  areas={areas}
                  mikrotikSessions={mikrotikSessions}
                  networkSummary={networkSummary}
                  referenceDate={referenceDate}
                  onOpenWhatsApp={setWhatsAppPayload}
                  onNavigateDueBucket={(bucket) => {
                    if (employee.permissions.dueAlert) {
                      setDueBucketFilter(bucket);
                      setActiveSection('dueAlert');
                    }
                  }}
                  onOpenMikrotik={
                    employee.permissions.mikrotik ? () => selectSection('mikrotik') : undefined
                  }
                  onOpenDiagram={
                    employee.permissions.networkDiagram
                      ? () => selectSection('networkDiagram')
                      : undefined
                  }
                />
              )}

              {activeSection === 'dueAlert' && (
                <DueAlertView
                  key={dueBucketFilter}
                  customers={customers}
                  pons={pons}
                  areas={areas}
                  tjBoxes={tjBoxes}
                  referenceDate={referenceDate}
                  initialBucket={dueBucketFilter}
                  onOpenWhatsApp={setWhatsAppPayload}
                  onOpenDiscord={
                    employee.permissions.discord
                      ? () => setActiveSection('discord')
                      : undefined
                  }
                />
              )}

              {activeSection === 'paidCustomers' && (
                <PaidCustomersView
                  customers={customers}
                  receipts={receipts}
                  pons={pons}
                  areas={areas}
                  tjBoxes={tjBoxes}
                  referenceDate={referenceDate}
                  onRefresh={() => void loadPortalData(true)}
                  onOpenInvoice={setActiveInvoice}
                  onOpenWhatsApp={setWhatsAppPayload}
                />
              )}

              {activeSection === 'customers' && (
                <CustomersView
                  customers={customers}
                  pons={pons}
                  areas={areas}
                  tjBoxes={tjBoxes}
                  mikrotikSessions={mikrotikSessions}
                  oltOnus={oltOnus}
                  referenceDate={referenceDate}
                  autoPushConfig={autoPushConfig}
                  notifPrefs={notifPrefs}
                  isAdmin={employee.role === 'Admin'}
                  onUpdateAutoPushConfig={handleUpdateAutoPushConfig}
                  onUpdateNotifPrefs={handleUpdateNotifPrefs}
                  onOpenNotificationDrawer={handleOpenNotificationDrawer}
                  onCreateCustomer={handleCreateCustomer}
                  onUpdateCustomer={handleUpdateCustomer}
                  onToggleLinkDownAlert={handleToggleCustomerLinkDownAlert}
                  onDeleteCustomer={handleDeleteCustomer}
                  onOpenWhatsApp={setWhatsAppPayload}
                />
              )}

              {activeSection === 'pon' && (
                <PonView
                  pons={pons}
                  areas={areas}
                  tjBoxes={tjBoxes}
                  customers={customers}
                  mikrotikSessions={mikrotikSessions}
                  referenceDate={referenceDate}
                  loading={refreshing}
                  onCreatePon={handleCreatePon}
                  onUpdatePon={handleUpdatePon}
                  onDeletePon={handleDeletePon}
                  onCreateArea={handleCreateArea}
                  onUpdateArea={handleUpdateArea}
                  onDeleteArea={handleDeleteArea}
                  onCreateTjBox={handleCreateTjBox}
                  onUpdateTjBox={handleUpdateTjBox}
                  onDeleteTjBox={handleDeleteTjBox}
                  onOpenDiagram={
                    employee.permissions.networkDiagram
                      ? () => selectSection('networkDiagram')
                      : undefined
                  }
                  onAssignCustomers={handleAssignCustomersToPon}
                  onDeleteCustomer={
                    employee.permissions.customers ? handleDeleteCustomer : undefined
                  }
                  onOpenWhatsApp={setWhatsAppPayload}
                />
              )}

              {activeSection === 'networkDiagram' && (
                <NetworkDiagramView
                  customers={customers}
                  pons={pons}
                  areas={areas}
                  tjBoxes={tjBoxes}
                  mikrotikSessions={mikrotikSessions}
                  oltOnus={oltOnus}
                  networkDiagram={networkDiagram}
                  networkSummary={networkSummary}
                  liveStreamConnected={liveStreamConnected}
                  referenceDate={referenceDate}
                  onSyncNow={handleSyncNetworkDashboard}
                  onSaveDiagramConfig={handleSaveDiagramConfig}
                  onCreatePon={
                    employee.permissions.pon || employee.permissions.networkDiagram
                      ? handleCreatePon
                      : undefined
                  }
                  onUpdatePon={
                    employee.permissions.pon || employee.permissions.networkDiagram
                      ? handleUpdatePon
                      : undefined
                  }
                  onCreateTjBox={
                    employee.permissions.pon || employee.permissions.networkDiagram
                      ? handleCreateTjBox
                      : undefined
                  }
                  onUpdateTjBox={
                    employee.permissions.pon || employee.permissions.networkDiagram
                      ? handleUpdateTjBox
                      : undefined
                  }
                  onDeleteTjBox={
                    employee.permissions.pon || employee.permissions.networkDiagram
                      ? handleDeleteTjBox
                      : undefined
                  }
                  onUpdateCustomer={
                    employee.permissions.customers ? handleUpdateCustomer : undefined
                  }
                  onDeleteCustomer={
                    employee.permissions.customers ? handleDeleteCustomer : undefined
                  }
                  onAssignCustomers={
                    employee.permissions.pon || employee.permissions.networkDiagram
                      ? handleAssignCustomersToPon
                      : undefined
                  }
                  onOpenPonView={
                    employee.permissions.pon ? () => selectSection('pon') : undefined
                  }
                  onOpenWhatsApp={setWhatsAppPayload}
                />
              )}

              {activeSection === 'mikrotik' && (
                <MikrotikView
                  customers={customers}
                  onToggleCustomerLinkDownAlert={handleToggleCustomerLinkDownAlert}
                  onSessionsChange={setMikrotikSessions}
                  onNetworkUpdated={() => void loadPortalData(false)}
                />
              )}

              {activeSection === 'olt' && (
                <OltView
                  customers={customers}
                  mikrotikSessions={mikrotikSessions}
                  oltOnus={oltOnus}
                  onDataUpdated={(patch) => {
                    if (patch.customers) setCustomers(patch.customers);
                    if (patch.oltOnus) setOltOnus(patch.oltOnus);
                    if (patch.networkSummary) setNetworkSummary(patch.networkSummary);
                  }}
                  onOpenNetworkDiagram={
                    employee.permissions.networkDiagram
                      ? () => selectSection('networkDiagram')
                      : undefined
                  }
                />
              )}

              {activeSection === 'dataUpload' && (
                <DataUploadView
                  customers={customers}
                  referenceDate={referenceDate}
                  onSyncRows={handleSyncRows}
                  onOpenAppsScript={
                    employee.permissions.appsScript
                      ? () => setActiveSection('appsScript')
                      : undefined
                  }
                />
              )}

              {activeSection === 'appsScript' && (
                <AppsScriptView
                  customerCount={customers.length}
                  receiptCount={receipts.length}
                  employeeCount={employees.length}
                  onDataSynced={() => loadPortalData(true)}
                />
              )}

              {activeSection === 'discord' && (
                <DiscordView customers={customers} referenceDate={referenceDate} />
              )}

              {activeSection === 'employees' && (
                <EmployeesView
                  employees={employees}
                  currentEmployeeId={employee.id}
                  onCreateEmployee={handleCreateEmployee}
                  onUpdateEmployee={handleUpdateEmployee}
                  onDeleteEmployee={handleDeleteEmployee}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Shared Modals */}
      <WhatsAppModal payload={whatsAppPayload} onClose={() => setWhatsAppPayload(null)} />
      <InvoiceModal
        receipt={activeInvoice}
        onClose={() => setActiveInvoice(null)}
        onOpenWhatsApp={setWhatsAppPayload}
      />

      {/* Mobile App Bottom Navigation */}
      <MobileBottomNav
        activeSection={activeSection}
        employee={employee}
        alertCount={alertCount}
        notifBadgeCount={unreadNotifIds.length}
        onSelectSection={selectSection}
        onOpenAlerts={() => setNotifDrawerOpen(true)}
        onOpenDrawer={() => setMobileNavOpen(true)}
      />

      <OfflineIndicator />

      {/* Toast Feedback */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-24 lg:bottom-5 left-4 right-4 sm:left-auto sm:right-5 z-50 glass-panel rounded-xl px-4 py-3 text-xs sm:text-sm font-bold text-emerald-800 dark:text-emerald-300 shadow-xl border-emerald-500/40 no-print"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
