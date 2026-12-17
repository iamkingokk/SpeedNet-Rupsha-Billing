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
import { LiveAlertPopupStack, type LiveAlertPopupItem } from './components/LiveAlertPopupStack';
import { LoginPage } from './components/LoginPage';
import { MikrotikView } from './components/MikrotikView';
import { MobileBottomNav } from './components/MobileBottomNav';
import { NetworkDiagramView } from './components/NetworkDiagramView';
import { NotificationCenter } from './components/NotificationCenter';
import { OfflineIndicator } from './components/OfflineIndicator';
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
  MikrotikStatusSnapshot,
  NavSection,
  NetworkConnectionSummary,
  NetworkDiagramConfig,
  PaymentReceipt,
  PonArea,
  PonGroup,
  PonTjBox,
  PushDevicePublic,
  UploadPreviewRow,
} from './types/portal';
import { getDaysUntilExpiry, getLocalISODate, UPCOMING_EXPIRY_ALERT_DAYS } from './utils/billing';
import { loadMikrotikVaultCredentials } from './utils/deviceVault';
import { findMatchingCustomerForSession } from './utils/network';
import {
  buildSessionOutageKey,
  clampOfflineNotifyDelaySec,
  DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
  DEFAULT_NETWORK_NOTIFICATION_PREFS,
  DEFAULT_ROLE_NOTIFICATION_RULES,
  DEFAULT_TIME_OF_DAY_PERIODS,
  detectNetworkTransitionEvents,
  formatNetworkNotificationEvent,
  isCustomerNotificationEnabled,
  isNotificationKindAllowedForEmployee,
  resolveBroadcastNotificationKind,
  resolveCustomerFiberCoreDetails,
  resolveNetworkEventNotificationKind,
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
  const [mikrotikSnapshot, setMikrotikSnapshot] = useState<MikrotikStatusSnapshot | null>(null);
  const [mikrotikLiveActive, setMikrotikLiveActive] = useState(false);
  const [networkSummary, setNetworkSummary] = useState<NetworkConnectionSummary | undefined>(
    undefined
  );
  const [liveStreamConnected, setLiveStreamConnected] = useState(false);
  const [referenceDate, setReferenceDate] = useState<string>(getLocalISODate());
  const [refreshing, setRefreshing] = useState(false);

  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const activeSectionRef = useRef<NavSection>(activeSection);
  activeSectionRef.current = activeSection;
  const networkSummaryRef = useRef<NetworkConnectionSummary | undefined>(networkSummary);
  networkSummaryRef.current = networkSummary;
  const mikrotikSnapshotRef = useRef<MikrotikStatusSnapshot | null>(mikrotikSnapshot);
  mikrotikSnapshotRef.current = mikrotikSnapshot;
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
  const [livePopups, setLivePopups] = useState<LiveAlertPopupItem[]>([]);
  const [inAppPopupsPaused, setInAppPopupsPaused] = useState(false);
  const [diagramLocateTarget, setDiagramLocateTarget] = useState<{
    query: string;
    nonce: number;
  } | null>(null);
  const [autoPushConfig, setAutoPushConfig] = useState<AutoPushConfig>({
    enabled: true,
    notifyConnectionDown: true,
    notifyConnectionOnline: true,
    notifyAdminNotice: true,
    notifyHighDb: true,
    includeWeakDb: false,
    highLossThresholdDbm: -28,
    linkDownScope: 'all',
    offlineNotifyDelaySec: 0,
    smsGatewayUrl: '',
    smsAdminMobile: '',
    smsRelayDiscord: false,
    messageTemplates: DEFAULT_NOTIFICATION_MESSAGE_TEMPLATES,
    timePeriods: DEFAULT_TIME_OF_DAY_PERIODS,
    inAppPopupsEnabled: true,
    employeeRoutingEnabled: false,
    employeeAlertRoutes: [],
    stillOfflineFollowupDelaySec: 0,
    roleNotificationRules: DEFAULT_ROLE_NOTIFICATION_RULES,
    employeeNotificationRules: {},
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
    seenEventIds: Set<string>;
    notifiedOutageKeys: Set<string>;
  }>({
    initialized: false,
    sessions: [],
    seenEventIds: new Set(notifEvents.map((e) => e.id)),
    notifiedOutageKeys: new Set<string>(),
  });

  const handleUpdateNotifPrefs = useCallback((next: NetworkNotificationPrefs) => {
    const normalized: NetworkNotificationPrefs = {
      ...next,
      offlineNotifyDelaySec: clampOfflineNotifyDelaySec(next.offlineNotifyDelaySec),
    };
    setNotifPrefs(normalized);
    if (normalized.notifyAdminNotice === false) {
      setLivePopups((prev) => prev.filter((item) => item.event.type !== 'admin_broadcast'));
    }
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
  const timePeriodsRef = useRef(autoPushConfig.timePeriods);
  timePeriodsRef.current = autoPushConfig.timePeriods;
  const inAppPopupsAllowedRef = useRef(
    autoPushConfig.inAppPopupsEnabled !== false && !inAppPopupsPaused
  );
  inAppPopupsAllowedRef.current =
    autoPushConfig.inAppPopupsEnabled !== false && !inAppPopupsPaused;

  const currentEmployeeRef = useRef<EmployeePublic | null>(employee);
  currentEmployeeRef.current = employee;
  const latestTjBoxesRef = useRef<PonTjBox[]>(tjBoxes);
  latestTjBoxesRef.current = tjBoxes;
  const latestPonsRef = useRef<PonGroup[]>(pons);
  latestPonsRef.current = pons;

  const enqueueLivePopups = useCallback((eventsToPopup: NetworkNotificationEvent[]) => {
    if (!inAppPopupsAllowedRef.current || eventsToPopup.length === 0) return;
    const emp = currentEmployeeRef.current;
    const cfg = autoPushConfigRef.current;
    const filteredEvents = eventsToPopup.filter((ev) => {
      if (ev.type === 'admin_broadcast' && notifPrefsRef.current.notifyAdminNotice === false) {
        return false;
      }
      const kind = resolveNetworkEventNotificationKind(ev);
      return isNotificationKindAllowedForEmployee(emp, kind, cfg);
    });
    if (filteredEvents.length === 0) return;
    const now = Date.now();
    const freshItems: LiveAlertPopupItem[] = filteredEvents.slice(0, 4).map((ev, idx) => ({
      id: `${ev.id}::${now}::${idx}`,
      event: ev,
      createdAtMs: now,
      durationMs:
        ev.type === 'connection_down' || ev.messageTemplate === 'connection_still_offline'
          ? 12_000
          : 8_500,
    }));
    setLivePopups((prev) => [...freshItems, ...prev].slice(0, 6));
  }, []);

  const dismissLivePopup = useCallback((id: string) => {
    setLivePopups((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const dismissAllLivePopups = useCallback(() => {
    setLivePopups([]);
  }, []);

  const processNetworkTelemetryUpdate = useCallback(
    (params: {
      nextSessions: MikrotikSession[];
      nextCustomers: Customer[];
      serverEvents?: NetworkNotificationEvent[];
    }) => {
      const { nextSessions, nextCustomers, serverEvents = [] } = params;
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
                  formatNetworkNotificationEvent(
                    event,
                    messageTemplatesRef.current,
                    Date.now(),
                    timePeriodsRef.current
                  )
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
        prevSessions: state.sessions,
        nextSessions,
        customers: nextCustomers,
        tjBoxes: latestTjBoxesRef.current,
        pons: latestPonsRef.current,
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

      const emp = currentEmployeeRef.current;
      const cfg = autoPushConfigRef.current;
      const filteredServerEvents = portalServerEvents.filter((ev) => {
        if (ev.type === 'connection_down') {
          if (!prefs.notifyConnectionDown || activeScope === 'off') return false;
          return isNotificationKindAllowedForEmployee(
            emp,
            resolveNetworkEventNotificationKind(ev),
            cfg
          );
        }
        if (ev.type === 'connection_online') {
          if (!prefs.notifyConnectionOnline) return false;
          return isNotificationKindAllowedForEmployee(emp, 'online', cfg);
        }
        if (ev.type === 'admin_broadcast') {
          if (prefs.notifyAdminNotice === false) return false;
          return isNotificationKindAllowedForEmployee(emp, 'admin_notice', cfg);
        }
        if (ev.type === 'db_high' && !prefs.notifyHighDb) return false;
        return true;
      });

      const allowedLocalDetected = localDetected.filter((ev) =>
        isNotificationKindAllowedForEmployee(emp, resolveNetworkEventNotificationKind(ev), cfg)
      );

      const combinedFresh: NetworkNotificationEvent[] = [];
      for (const ev of [...allowedLocalDetected, ...filteredServerEvents]) {
        if (state.seenEventIds.has(ev.id)) continue;
        state.seenEventIds.add(ev.id);
        combinedFresh.push(
          formatNetworkNotificationEvent(
            ev,
            messageTemplatesRef.current,
            Date.now(),
            timePeriodsRef.current
          )
        );
      }

      if (combinedFresh.length === 0) return;

      setNotifEvents((prev) => {
        const nextList = [...combinedFresh, ...prev].slice(0, 60);
        persistNotifEvents(nextList);
        return nextList;
      });
      setUnreadNotifIds((prev) => [...combinedFresh.map((e) => e.id), ...prev].slice(0, 60));

      // Pop up live right-side notification cards inside the software & Network Diagram
      enqueueLivePopups(combinedFresh);

      if (prefs.soundEnabled) {
        const topSeverity = combinedFresh.some((e) => e.severity === 'critical')
          ? 'critical'
          : combinedFresh.some((e) => e.severity === 'warning')
            ? 'warning'
            : 'success';
        playAlertChime(topSeverity);
      }

      if (prefs.enabled || getOsNotificationSupport().permission === 'granted') {
        // Dispatch native Windows & Mobile OS notifications (capped at 5 per tick to avoid flood)
        const toDispatch = combinedFresh.slice(0, 5);
        for (const ev of toDispatch) {
          void showOsNotification(ev);
        }
      }
    },
    [enqueueLivePopups, persistNotifEvents]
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
        setNetworkSummary(data.networkSummary);
        setReferenceDate(data.referenceDate || getLocalISODate());
        if (Array.isArray(data.broadcasts)) {
          ingestIncomingBroadcastsRef.current(data.broadcasts, true);
        }
        processNetworkTelemetryUpdate({
          nextSessions: data.mikrotikSessions || [],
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
    setNotifDrawerOpen(false);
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
  }, []);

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
      setNotifDrawerOpen(false);
      setActiveSection(nextSection);
      void loadPortalData();
    },
    [loadPortalData]
  );

  const loadAuthStatus = useCallback(async () => {
    setAuthLoading(true);
    try {
      let status: Awaited<ReturnType<typeof api.getAuthStatus>> | null = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          status = await api.getAuthStatus();
          break;
        } catch {
          if (attempt === 0) {
            await new Promise((r) => window.setTimeout(r, 450));
          }
        }
      }
      if (!status) {
        setNeedsSetup(false);
        return;
      }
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
      setMikrotikSnapshot(null);
      setMikrotikLiveActive(false);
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
    setMikrotikSnapshot(null);
    setMikrotikLiveActive(false);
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

  // Alert count for sidebar badge (expired + expiring within 3 days)
  const alertCount = useMemo(() => {
    return customers.filter(
      (c) =>
        c.status !== 'Disabled' &&
        getDaysUntilExpiry(c.expDate, referenceDate) <= UPCOMING_EXPIRY_ALERT_DAYS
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
        setNetworkDiagram((prev) => {
          if (!prev.positions?.[key]) return prev;
          const nextPositions = { ...prev.positions };
          delete nextPositions[key];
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
        ...(optimistic.notifyAdminNotice !== undefined
          ? { notifyAdminNotice: optimistic.notifyAdminNotice }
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
          ...(res.autoPushConfig.notifyAdminNotice !== undefined
            ? { notifyAdminNotice: res.autoPushConfig.notifyAdminNotice }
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
            notifyAdminNotice: previous.notifyAdminNotice,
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
  const handleNotificationDrawerOpenChange = useCallback((open: boolean) => {
    setNotifDrawerOpen(open);
  }, []);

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

      const prefs = notifPrefsRef.current;
      const emp = currentEmployeeRef.current;
      const cfg = autoPushConfigRef.current;
      const allowedFresh = fresh.filter((bc) => {
        const kind = resolveBroadcastNotificationKind(bc);
        if (kind === 'admin_notice' && prefs.notifyAdminNotice === false) return false;
        return isNotificationKindAllowedForEmployee(emp, kind, cfg);
      });

      if (allowedFresh.length === 0) {
        if (
          prefs.notifyAdminNotice === false ||
          !isNotificationKindAllowedForEmployee(emp, 'admin_notice', cfg)
        ) {
          setLivePopups((prev) => prev.filter((item) => item.event.type !== 'admin_broadcast'));
        }
        return;
      }

      const freshEvents = allowedFresh.map(broadcastToEvent);

      setNotifEvents((prev) => {
        const existing = new Set(prev.map((e) => e.id));
        const nextList = [...freshEvents.filter((e) => !existing.has(e.id)), ...prev].slice(0, 60);
        persistNotifEvents(nextList);
        return nextList;
      });
      setUnreadNotifIds((prev) => [...freshEvents.map((e) => e.id), ...prev].slice(0, 60));

      if (!triggerAlerts) return;

      enqueueLivePopups(freshEvents);
      const latest = allowedFresh[0];
      showToast(`📢 ${latest.title}: ${latest.body}`);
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
        const syntheticRecord: AdminBroadcastRecord = {
          id: p.broadcastId,
          title: p.title || 'SpeedNet Rupsha Alert',
          body: p.body || '',
          priority: p.priority || 'info',
          targetMode: 'all',
          sentById: String(p.broadcastId).startsWith('auto-') ? 'system-auto' : 'admin',
          sentByName: p.sentByName || 'Admin',
          createdAt: p.timestamp || new Date().toISOString(),
        };
        const pushKind = resolveBroadcastNotificationKind(syntheticRecord);
        const allowPush =
          !(pushKind === 'admin_notice' && notifPrefsRef.current.notifyAdminNotice === false) &&
          isNotificationKindAllowedForEmployee(
            currentEmployeeRef.current,
            pushKind,
            autoPushConfigRef.current
          );
        if (allowPush) {
          const ev = broadcastToEvent(syntheticRecord);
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
      employee.permissions.mikrotik;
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
            const isEmptyColdInit =
              snap.reason === 'init' &&
              nextSessions.length === 0 &&
              !snap.networkSummary?.mikrotikConfigured &&
              !snap.networkSummary?.mikrotikPaused;
            if (!isEmptyColdInit) {
              setMikrotikSessions((prev) =>
                nextSessions.length === 0 && snap.reason === 'init' && prev.length > 0
                  ? prev
                  : nextSessions
              );
              if (snap.networkSummary) {
                setNetworkSummary((prev) => {
                  if (
                    snap.reason === 'init' &&
                    prev?.mikrotikConfigured &&
                    !snap.networkSummary?.mikrotikConfigured &&
                    !snap.networkSummary?.mikrotikPaused
                  ) {
                    return prev;
                  }
                  return snap.networkSummary;
                });
              }
              processNetworkTelemetryUpdate({
                nextSessions,
                nextCustomers: latestCustomersRef.current,
                serverEvents: snap.networkEvents || [],
              });
            }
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

  const applyMikrotikSnapshot = useCallback(
    (incoming: MikrotikStatusSnapshot, allowEmptyReset = false) => {
      const prev = mikrotikSnapshotRef.current;
      let merged: MikrotikStatusSnapshot = incoming;
      if (!allowEmptyReset && prev && !incoming.paused) {
        const isColdDowngrade =
          !incoming.configured &&
          incoming.sessions.length === 0 &&
          (prev.configured || prev.sessions.length > 0);
        const missingMetadata =
          (!incoming.lastSyncAt && Boolean(prev.lastSyncAt)) ||
          (incoming.sessions.length === 0 && prev.sessions.length > 0);
        const isOlderTimestamp =
          Boolean(prev.lastSyncAt) &&
          Boolean(incoming.lastSyncAt) &&
          Date.parse(incoming.lastSyncAt!) < Date.parse(prev.lastSyncAt!);
        if (isColdDowngrade || missingMetadata || isOlderTimestamp) {
          merged = {
            ...incoming,
            configured: incoming.configured || prev.configured,
            apiUrl: incoming.apiUrl || prev.apiUrl,
            apiPort: incoming.apiUrl ? incoming.apiPort : prev.apiPort ?? incoming.apiPort,
            useSsl: incoming.apiUrl ? incoming.useSsl : prev.useSsl,
            username: incoming.username || prev.username,
            routerName: incoming.routerName || prev.routerName,
            mode: incoming.apiUrl ? incoming.mode : prev.mode || incoming.mode,
            autoSyncEnabled: incoming.apiUrl ? incoming.autoSyncEnabled : prev.autoSyncEnabled,
            pollingIntervalSec: incoming.apiUrl
              ? incoming.pollingIntervalSec
              : prev.pollingIntervalSec,
            lastSyncAt: isOlderTimestamp ? prev.lastSyncAt : incoming.lastSyncAt || prev.lastSyncAt,
            lastWebhookAt: incoming.lastWebhookAt || prev.lastWebhookAt,
            lastPingMs: isOlderTimestamp ? prev.lastPingMs : incoming.lastPingMs ?? prev.lastPingMs,
            routerInfo: incoming.routerInfo || prev.routerInfo,
            recentLogs:
              incoming.recentLogs && incoming.recentLogs.length > 0
                ? incoming.recentLogs
                : prev.recentLogs,
            sessions:
              isOlderTimestamp && prev.sessions.length > 0
                ? prev.sessions
                : incoming.sessions.length > 0
                  ? incoming.sessions
                  : prev.sessions,
          };
        }
      }
      mikrotikSnapshotRef.current = merged;
      setMikrotikSnapshot(merged);

      if (allowEmptyReset || merged.sessions.length > 0) {
        setMikrotikSessions(merged.sessions);
      }
      setMikrotikLiveActive(Boolean(!merged.paused && merged.lastSyncAt && !merged.lastError));
      setNetworkSummary((prev) => {
        if (!prev) {
          return {
            mikrotikConfigured: Boolean(merged.configured),
            mikrotikPaused: Boolean(merged.paused),
            mikrotikRouterName: merged.routerName || 'SpeedNet Core MikroTik',
            mikrotikMode: merged.mode,
            mikrotikStreamStatus: merged.streamStatus,
            mikrotikPollingSec: merged.pollingIntervalSec,
            mikrotikAutoSync: merged.autoSyncEnabled,
            mikrotikLastSyncAt: merged.lastSyncAt ?? null,
            mikrotikLastPingMs: merged.lastPingMs ?? null,
            mikrotikLastError: merged.lastError ?? null,
            mikrotikDemo: Boolean(merged.isDemoPreview),
            neonConfigured: merged.neonConfigured,
          };
        }
        return {
          ...prev,
          mikrotikConfigured: allowEmptyReset
            ? Boolean(merged.configured)
            : Boolean(merged.configured || prev.mikrotikConfigured),
          mikrotikPaused: Boolean(merged.paused),
          mikrotikRouterName: merged.routerName || prev.mikrotikRouterName,
          mikrotikMode: merged.mode || prev.mikrotikMode,
          mikrotikStreamStatus: merged.streamStatus || prev.mikrotikStreamStatus,
          mikrotikPollingSec: merged.pollingIntervalSec || prev.mikrotikPollingSec,
          mikrotikAutoSync: merged.autoSyncEnabled,
          mikrotikLastSyncAt: allowEmptyReset
            ? merged.lastSyncAt ?? null
            : merged.lastSyncAt || prev.mikrotikLastSyncAt,
          mikrotikLastPingMs: allowEmptyReset
            ? merged.lastPingMs ?? null
            : merged.lastPingMs ?? prev.mikrotikLastPingMs,
          mikrotikLastError: merged.lastError ?? null,
          mikrotikDemo: Boolean(merged.isDemoPreview),
          neonConfigured: merged.neonConfigured ?? prev.neonConfigured,
        };
      });

      if (merged.sessions.length > 0) {
        processNetworkTelemetryUpdate({
          nextSessions: merged.sessions,
          nextCustomers: latestCustomersRef.current,
          serverEvents: [],
        });
      }
    },
    [processNetworkTelemetryUpdate]
  );

  // Continuous, page-independent Live MikroTik Sync Loop (never resets when switching pages!)
  // Keeps Last Sync & Ping, Live Network Speed, and 0s Network Diagram fresh across localhost & Vercel.
  useEffect(() => {
    if (!employee) return;
    let cancelled = false;
    let timerId: number | null = null;
    let tickInFlight = false;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        void runTick();
      }, delayMs);
    };

    const computeNextDelayMs = (): number => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return 20_000;
      }
      const snap = mikrotikSnapshotRef.current;
      const summary = networkSummaryRef.current;
      const sec = activeSectionRef.current;
      const isLivePage = sec === 'mikrotik' || sec === 'customers' || sec === 'networkDiagram';
      // If we just completed Poll #1 and don't have live speed yet, fire Poll #2 in 2.5s so speed appears immediately
      const hasOnline = Boolean(snap?.sessions?.some((s) => s.online));
      const hasSpeed = Boolean(
        snap?.sessions?.some(
          (s) => s.online && (s.downloadRateBps !== undefined || s.uploadRateBps !== undefined)
        )
      );
      if (hasOnline && !hasSpeed && !snap?.paused) {
        return 2_500;
      }
      const cfgSec = snap?.pollingIntervalSec || summary?.mikrotikPollingSec || 5;
      if (isLivePage) {
        return Math.max(3_000, Math.min(10_000, cfgSec * 1000));
      }
      return Math.max(8_000, Math.min(15_000, cfgSec * 1000));
    };

    const runTick = async () => {
      if (cancelled || tickInFlight) return;
      tickInFlight = true;
      try {
        const paused = Boolean(
          mikrotikSnapshotRef.current?.paused || networkSummaryRef.current?.mikrotikPaused
        );
        if (!paused && employee.permissions.mikrotik) {
          const vaultCreds = await loadMikrotikVaultCredentials().catch(() => null);
          if (cancelled) return;
          if (
            vaultCreds &&
            vaultCreds.apiUrl &&
            vaultCreds.mode !== 'push' &&
            vaultCreds.autoSyncEnabled !== false
          ) {
            const synced = await api
              .syncMikrotikNow({
                mode: vaultCreds.mode,
                apiUrl: vaultCreds.apiUrl,
                apiPort: vaultCreds.apiPort,
                useSsl: vaultCreds.useSsl,
                username: vaultCreds.username,
                password: vaultCreds.password,
                routerName: vaultCreds.routerName,
                autoSyncEnabled: vaultCreds.autoSyncEnabled,
                realTimePushEnabled: vaultCreds.realTimePushEnabled,
                pollingIntervalSec: vaultCreds.pollingIntervalSec,
              })
              .catch(() => null);
            if (!cancelled && synced?.snapshot) {
              applyMikrotikSnapshot(synced.snapshot, false);
              return;
            }
          }

          const snap = mikrotikSnapshotRef.current;
          const summary = networkSummaryRef.current;
          const serverConfigured = Boolean(snap?.configured || summary?.mikrotikConfigured);
          const serverMode = snap?.mode || summary?.mikrotikMode;
          const serverAuto =
            snap ? snap.autoSyncEnabled !== false : summary?.mikrotikAutoSync !== false;
          if (serverConfigured && serverMode !== 'push' && serverAuto) {
            const synced = await api.syncMikrotikNow().catch(() => null);
            if (!cancelled && synced?.snapshot) {
              applyMikrotikSnapshot(synced.snapshot, false);
              return;
            }
          }
        }

        if (employee.permissions.mikrotik) {
          const fresh = await api.getMikrotikStatus().catch(() => null);
          if (!cancelled && fresh) {
            applyMikrotikSnapshot(fresh, false);
          }
        }
      } finally {
        tickInFlight = false;
        scheduleNext(computeNextDelayMs());
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !cancelled && !tickInFlight) {
        scheduleNext(300);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    scheduleNext(350);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [employee, applyMikrotikSnapshot]);

  // Background refresh for billing, customer updates, broadcasts & non-mikrotik staff live state
  useEffect(() => {
    if (!employee) return;
    const hasPullApi =
      (networkSummary?.mikrotikConfigured &&
        (networkSummary.mikrotikMode === 'rest' ||
          networkSummary.mikrotikMode === 'native' ||
          networkSummary.mikrotikMode === 'hybrid'));
    const shouldPoll =
      Boolean(notifPrefs.enabled) ||
      Boolean(autoPushConfig.employeeRoutingEnabled) ||
      Boolean(networkSummary?.mikrotikConfigured) ||
      !employee.permissions.mikrotik;
    if (!shouldPoll) return;

    const intervalMs = !employee.permissions.mikrotik
      ? 12_000
      : autoPushConfig.employeeRoutingEnabled
        ? 20_000
        : 25_000;

    let cancelled = false;
    let inFlight = false;

    const runBackgroundRefresh = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const shouldRefreshNetwork =
          Boolean(hasPullApi) &&
          !employee.permissions.mikrotik &&
          (!liveStreamConnected || Boolean(autoPushConfig.employeeRoutingEnabled));
        const data = await api.getPortalData(shouldRefreshNetwork);
        if (cancelled) return;
        setCustomers(data.customers);
        if (data.mikrotikSessions && data.mikrotikSessions.length > 0) {
          setMikrotikSessions((prev) => {
            // Never overwrite newer live-speed sessions from the continuous poller with speedless Neon copies
            const prevHasSpeed = prev.some(
              (s) => s.online && (s.downloadRateBps !== undefined || s.uploadRateBps !== undefined)
            );
            const nextHasSpeed = data.mikrotikSessions!.some(
              (s) => s.online && (s.downloadRateBps !== undefined || s.uploadRateBps !== undefined)
            );
            if (prevHasSpeed && !nextHasSpeed && mikrotikSnapshotRef.current?.lastSyncAt) {
              return prev;
            }
            return data.mikrotikSessions!;
          });
        }
        if (data.networkSummary) {
          setNetworkSummary((prev) => {
            const incoming = data.networkSummary!;
            if (prev && !incoming.mikrotikPaused && !incoming.mikrotikLastSyncAt && prev.mikrotikLastSyncAt) {
              return {
                ...incoming,
                mikrotikConfigured: incoming.mikrotikConfigured || prev.mikrotikConfigured,
                mikrotikLastSyncAt: prev.mikrotikLastSyncAt,
                mikrotikMode: incoming.mikrotikMode || prev.mikrotikMode,
              };
            }
            return incoming;
          });
        }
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
          nextSessions:
            data.mikrotikSessions && data.mikrotikSessions.length > 0
              ? data.mikrotikSessions
              : mikrotikSnapshotRef.current?.sessions || [],
          nextCustomers: data.customers,
          serverEvents: data.networkEvents || [],
        });
      } catch {
        // Silent background refresh
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      void runBackgroundRefresh();
    }, intervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    employee,
    liveStreamConnected,
    networkSummary?.mikrotikConfigured,
    networkSummary?.mikrotikMode,
    notifPrefs.enabled,
    autoPushConfig.employeeRoutingEnabled,
    processNetworkTelemetryUpdate,
  ]);

  const handleSyncNetworkDashboard = useCallback(async () => {
    try {
      let vaultSyncedSessions: MikrotikSession[] | null = null;
      let vaultSyncMessage = '';
      if (employee?.permissions.mikrotik && !networkSummary?.mikrotikPaused) {
        const vaultCreds = await loadMikrotikVaultCredentials().catch(() => null);
        if (vaultCreds && vaultCreds.apiUrl && vaultCreds.mode !== 'push') {
          const synced = await api
            .syncMikrotikNow({
              mode: vaultCreds.mode,
              apiUrl: vaultCreds.apiUrl,
              apiPort: vaultCreds.apiPort,
              useSsl: vaultCreds.useSsl,
              username: vaultCreds.username,
              password: vaultCreds.password,
              routerName: vaultCreds.routerName,
              autoSyncEnabled: vaultCreds.autoSyncEnabled,
              realTimePushEnabled: vaultCreds.realTimePushEnabled,
              pollingIntervalSec: vaultCreds.pollingIntervalSec,
            })
            .catch(() => null);
          if (synced?.snapshot && Array.isArray(synced.snapshot.sessions)) {
            vaultSyncedSessions = synced.snapshot.sessions;
            vaultSyncMessage = synced.message || 'MikroTik লাইভ স্ট্যাটাস সফলভাবে সিঙ্ক হয়েছে।';
            applyMikrotikSnapshot(synced.snapshot, false);
          }
        }
      }
      const res = await api.syncNetworkDashboardNow();
      setCustomers(res.customers);
      const nextSessions =
        vaultSyncedSessions && vaultSyncedSessions.length > 0
          ? vaultSyncedSessions
          : res.mikrotikSessions;
      setMikrotikSessions(nextSessions);
      setNetworkSummary(res.networkSummary);
      processNetworkTelemetryUpdate({
        nextSessions,
        nextCustomers: res.customers,
        serverEvents: res.networkEvents || [],
      });
      showToast(vaultSyncMessage || res.message);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to sync network status.');
    }
  }, [employee?.permissions.mikrotik, networkSummary?.mikrotikPaused, processNetworkTelemetryUpdate, showToast]);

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
          onOnlineDbConnected={loadAuthStatus}
        />
        <OfflineIndicator />
      </>
    );
  }

  const canAccessActive = employee.permissions[activeSection];

  const sharedNotificationProps = {
    employee,
    employees,
    prefs: notifPrefs,
    onUpdatePrefs: handleUpdateNotifPrefs,
    autoPushConfig,
    onUpdateAutoPushConfig: handleUpdateAutoPushConfig,
    events: notifEvents,
    unreadCount: unreadNotifIds.length,
    onMarkAllRead: () => setUnreadNotifIds([]),
    onClearEvents: () => {
      setNotifEvents([]);
      setUnreadNotifIds([]);
      persistNotifEvents([]);
    },
    onAddLocalEvent: (ev: NetworkNotificationEvent) => {
      const formatted = formatNetworkNotificationEvent(
        ev,
        messageTemplatesRef.current,
        Date.now(),
        timePeriodsRef.current
      );
      prevTelemetryRef.current.seenEventIds.add(formatted.id);
      setNotifEvents((prev) => {
        const next = [formatted, ...prev].slice(0, 60);
        persistNotifEvents(next);
        return next;
      });
      enqueueLivePopups([formatted]);
    },
    mikrotikSessions,
    customers,
    tjBoxes,
    pons,
    onToggleCustomerLinkDownAlert: handleToggleCustomerLinkDownAlert,
    broadcasts,
    pushDevices,
    registeredDevicesCount,
    pushVapidKey,
    pushDeviceRegistered,
    onPushDevicesChanged: (
      nextDevices: PushDevicePublic[],
      count: number,
      isReg?: boolean
    ) => {
      setPushDevices(nextDevices);
      setRegisteredDevicesCount(count);
      if (typeof isReg === 'boolean') {
        setPushDeviceRegistered(isReg);
      }
    },
    onBroadcastSent: (
      record: AdminBroadcastRecord,
      nextDevices: PushDevicePublic[],
      count: number
    ) => {
      seenBroadcastIdsRef.current.add(record.id);
      persistSeenBroadcastIds();
      setBroadcasts((prev) =>
        [record, ...prev.filter((b) => b.id !== record.id)].slice(0, 60)
      );
      setPushDevices(nextDevices);
      setRegisteredDevicesCount(count);
      const ev = broadcastToEvent(record);
      setNotifEvents((prev) => {
        const next = [ev, ...prev.filter((e) => e.id !== ev.id)].slice(0, 60);
        persistNotifEvents(next);
        return next;
      });
      showToast(
        `📢 ব্রডকাস্ট পাঠানো হয়েছে (${record.delivery?.pushDelivered ?? 0}টি ডিভাইসে Push)`
      );
    },
    onDeleteBroadcast: async (id: string) => {
      const res = await api.deleteBroadcastNotification(id);
      setBroadcasts(res.broadcasts);
    },
    onOpenMikrotik: employee.permissions.mikrotik
      ? () => selectSection('mikrotik')
      : undefined,
    onOpenDiagram: employee.permissions.networkDiagram
      ? () => selectSection('networkDiagram')
      : undefined,
  };

  return (
    <div className="portal-canvas min-h-screen flex text-slate-900 dark:text-slate-100">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={selectSection}
        employee={employee}
        alertCount={alertCount}
        notifBadgeCount={unreadNotifIds.length}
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
              {...sharedNotificationProps}
              mode="drawer"
              onOpenFullPage={
                employee.permissions.notifications && activeSection !== 'notifications'
                  ? () => selectSection('notifications')
                  : undefined
              }
              externalOpen={notifDrawerOpen}
              onExternalOpenChange={handleNotificationDrawerOpenChange}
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
                  referenceDate={referenceDate}
                  onOpenWhatsApp={setWhatsAppPayload}
                  onNavigateDueBucket={(bucket) => {
                    if (employee.permissions.dueAlert) {
                      setDueBucketFilter(bucket);
                      setActiveSection('dueAlert');
                    }
                  }}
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

              {activeSection === 'notifications' && (
                <NotificationCenter {...sharedNotificationProps} mode="page" />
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
                  networkDiagram={networkDiagram}
                  networkSummary={networkSummary}
                  liveStreamConnected={liveStreamConnected || mikrotikLiveActive}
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
                  locateTarget={diagramLocateTarget}
                  livePopupsEnabled={autoPushConfig.inAppPopupsEnabled !== false && !inAppPopupsPaused}
                  onToggleLivePopups={() => setInAppPopupsPaused((v) => !v)}
                  onPreviewLivePopup={() => {
                    const sampleCust = customers[0];
                    const fiber = resolveCustomerFiberCoreDetails(sampleCust, tjBoxes, pons);
                    const nowIso = new Date().toISOString();
                    const startedIso = new Date(Date.now() - 12 * 60 * 1000).toISOString();
                    const sample = formatNetworkNotificationEvent(
                      {
                        id: `preview-popup-${Date.now()}`,
                        type: 'connection_down',
                        severity: 'critical',
                        title: '',
                        body: '',
                        customerId: sampleCust?.id,
                        customerName: sampleCust?.name || 'Sample Customer',
                        pppoeUsername: sampleCust?.pppoeUsername || sampleCust?.custId || 'user@sp',
                        area: sampleCust?.area || 'Rupsha',
                        ponPort: fiber.ponPort || 'PON-1',
                        tjLabel: fiber.tjLabel || sampleCust?.tjNumber || 'TJ-01',
                        tjCoreColor: fiber.tjCoreColor || 'C1 · Blue',
                        fiberCoreColor: fiber.fiberCoreColor || 'C3 · Green',
                        splitterPort: fiber.splitterPort || 2,
                        outageStartedAt: startedIso,
                        downTime: '12m',
                        statusLabel: 'PPPoE Offline',
                        timestamp: nowIso,
                      },
                      autoPushConfig.messageTemplates,
                      Date.now(),
                      autoPushConfig.timePeriods
                    );
                    enqueueLivePopups([sample]);
                    void showOsNotification(sample);
                    if (notifPrefs.soundEnabled) playAlertChime('critical');
                  }}
                />
              )}

              {activeSection === 'mikrotik' && (
                <MikrotikView
                  customers={customers}
                  cachedSnapshot={mikrotikSnapshot}
                  onSnapshotChange={applyMikrotikSnapshot}
                  onToggleCustomerLinkDownAlert={handleToggleCustomerLinkDownAlert}
                  onSessionsChange={setMikrotikSessions}
                  onNetworkUpdated={() => void loadPortalData(false)}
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
                <DiscordView
                  customers={customers}
                  referenceDate={referenceDate}
                  autoPushConfig={autoPushConfig}
                />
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

      {/* Right-Side In-App Live Notification Popups (Software & Network Diagram) */}
      <LiveAlertPopupStack
        popups={livePopups}
        onDismiss={dismissLivePopup}
        onDismissAll={dismissAllLivePopups}
        onLocateCustomer={
          employee.permissions.networkDiagram
            ? (ev) => {
                const query = ev.pppoeUsername || ev.customerName || '';
                if (query) {
                  setDiagramLocateTarget({ query, nonce: Date.now() });
                  selectSection('networkDiagram');
                }
              }
            : undefined
        }
      />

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
