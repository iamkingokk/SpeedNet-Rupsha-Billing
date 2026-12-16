import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  Database,
  KeyRound,
  Lock,
  Power,
  Radio,
  RefreshCw,
  Router,
  ScrollText,
  Search,
  Server,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api/client';
import {
  clearMikrotikVaultCredentials,
  getMikrotikVaultStatus,
  loadMikrotikVaultCredentials,
  saveMikrotikVaultCredentials,
  type DeviceVaultStatus,
} from '../utils/deviceVault';
import {
  buildPortalMikrotikCustomerRows,
  formatCombinedBpsRate,
  formatDowntimeDuration,
} from '../utils/network';
import { RouterWebAccessChips } from './CustomerTelemetryInline';
import type {
  Customer,
  MikrotikConnectionMode,
  MikrotikPollingIntervalSec,
  MikrotikRouterInfo,
  MikrotikSession,
  MikrotikStatusSnapshot,
  MikrotikSyslogTopic,
  NeonPostgresStatusSnapshot,
} from '../types/portal';

export interface MikrotikViewProps {
  customers?: Customer[];
  cachedSnapshot?: MikrotikStatusSnapshot | null;
  onSnapshotChange?: (snapshot: MikrotikStatusSnapshot, allowEmptyReset?: boolean) => void;
  onToggleCustomerLinkDownAlert?: (
    customerId: string,
    payload: boolean | { enabled?: boolean; muted?: boolean }
  ) => Promise<void>;
  onSessionsChange: (sessions: MikrotikSession[]) => void;
  onNetworkUpdated?: () => void;
}

type ScriptTabKey = 'ppp' | 'netwatch' | 'syslog' | 'api' | 'json';

const ALL_SYSLOG_TOPICS: Array<{ id: MikrotikSyslogTopic; label: string }> = [
  { id: 'info', label: 'info' },
  { id: 'error', label: 'error' },
  { id: 'warning', label: 'warning' },
  { id: 'pppoe', label: 'pppoe' },
  { id: 'critical', label: 'critical' },
];

const POLLING_INTERVAL_OPTIONS: Array<{ value: MikrotikPollingIntervalSec; label: string }> = [
  { value: 3, label: '3s (Ultra-Fast Live)' },
  { value: 5, label: '5s (Fast Real-Time)' },
  { value: 10, label: '10s (Balanced · Recommended)' },
  { value: 30, label: '30s (Low Router CPU)' },
];

function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return 'Never';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Never';
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const MikrotikView: React.FC<MikrotikViewProps> = ({
  customers = [],
  cachedSnapshot = null,
  onSnapshotChange,
  onToggleCustomerLinkDownAlert,
  onSessionsChange,
  onNetworkUpdated,
}) => {
  const [status, setStatus] = useState<MikrotikStatusSnapshot | null>(cachedSnapshot);
  const [loading, setLoading] = useState(!cachedSnapshot);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Main form fields
  const [mode, setMode] = useState<MikrotikConnectionMode>('hybrid');
  const [routerName, setRouterName] = useState('SpeedNet Core MikroTik');
  const [apiUrl, setApiUrl] = useState('');
  const [apiPort, setApiPort] = useState('8728');
  const [useSsl, setUseSsl] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(true);

  // Real-Time Event & Syslog fields
  const [realTimePushEnabled, setRealTimePushEnabled] = useState(true);
  const [triggerPppoeAlert, setTriggerPppoeAlert] = useState(true);
  const [triggerNetwatchAlert, setTriggerNetwatchAlert] = useState(true);
  const [triggerBandwidthTelemetry, setTriggerBandwidthTelemetry] = useState(true);
  const [syslogEnabled, setSyslogEnabled] = useState(false);
  const [syslogHost, setSyslogHost] = useState('');
  const [syslogPort, setSyslogPort] = useState('514');
  const [syslogTopics, setSyslogTopics] = useState<MikrotikSyslogTopic[]>([
    'info',
    'error',
    'warning',
    'pppoe',
    'critical',
  ]);
  const [pollingIntervalSec, setPollingIntervalSec] = useState<MikrotikPollingIntervalSec>(10);

  // Live ping & hardware test badge state
  const [liveTestInfo, setLiveTestInfo] = useState<{
    ok: boolean;
    latencyMs?: number;
    routerInfo?: MikrotikRouterInfo;
    testedAt: string;
    message?: string;
  } | null>(null);

  // One-click RouterOS script modal, Vercel Env export modal & JSON import state
  const [scriptModalOpen, setScriptModalOpen] = useState(false);
  const [vercelEnvModalOpen, setVercelEnvModalOpen] = useState(false);
  const [activeScriptTab, setActiveScriptTab] = useState<ScriptTabKey>('ppp');
  const [netwatchTargetIp, setNetwatchTargetIp] = useState('192.168.10.2');
  const [netwatchLabel, setNetwatchLabel] = useState('POP-1');
  const [jsonInput, setJsonInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [togglingAlertCustId, setTogglingAlertCustId] = useState<string | null>(null);

  // Encrypted Device-Local Secret Vault & Neon PostgreSQL Live Store state
  const [saveToDeviceVault, setSaveToDeviceVault] = useState(true);
  const [vaultStatus, setVaultStatus] = useState<DeviceVaultStatus>({
    supported: false,
    hasCredentials: false,
    storagePersisted: false,
    routerName: '',
    apiUrlPreview: '',
    updatedAt: null,
  });
  const [neonStatus, setNeonStatus] = useState<NeonPostgresStatusSnapshot | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  // Table search
  const [search, setSearch] = useState('');

  const vaultStatusRef = useRef(vaultStatus);
  vaultStatusRef.current = vaultStatus;
  const statusRef = useRef(status);
  statusRef.current = status;

  const hydrateFromSnapshot = useCallback(
    (data: MikrotikStatusSnapshot, syncFormFields = true, allowEmptyReset = false) => {
      const prev = statusRef.current;
      let resolved: MikrotikStatusSnapshot = data;
      // Compute merged snapshot synchronously (React 19 setState updaters are batched asynchronously)
      // so cold serverless responses never erase Last Sync/Ping, mode, Auto Sync, or cached sessions.
      if (!allowEmptyReset && prev && !data.paused) {
        const isColdDowngrade =
          !data.configured &&
          data.sessions.length === 0 &&
          (prev.configured || prev.sessions.length > 0 || vaultStatusRef.current.hasCredentials);
        const missingSyncMetadata =
          (!data.lastSyncAt && Boolean(prev.lastSyncAt)) ||
          (data.sessions.length === 0 && prev.sessions.length > 0);
        const isOlderTimestamp =
          Boolean(prev.lastSyncAt) &&
          Boolean(data.lastSyncAt) &&
          Date.parse(data.lastSyncAt!) < Date.parse(prev.lastSyncAt!);
        if (isColdDowngrade || missingSyncMetadata || isOlderTimestamp) {
          resolved = {
            ...data,
            configured: data.configured || prev.configured || vaultStatusRef.current.hasCredentials,
            apiUrl: data.apiUrl || prev.apiUrl,
            apiPort: data.apiUrl ? data.apiPort : prev.apiPort ?? data.apiPort,
            useSsl: data.apiUrl ? data.useSsl : prev.useSsl,
            username: data.username || prev.username,
            routerName: data.routerName || prev.routerName,
            mode: data.apiUrl ? data.mode : prev.mode || data.mode,
            autoSyncEnabled: data.apiUrl ? data.autoSyncEnabled : prev.autoSyncEnabled,
            pollingIntervalSec: data.apiUrl ? data.pollingIntervalSec : prev.pollingIntervalSec,
            lastSyncAt: isOlderTimestamp ? prev.lastSyncAt : data.lastSyncAt || prev.lastSyncAt,
            lastWebhookAt: data.lastWebhookAt || prev.lastWebhookAt,
            lastPingMs: isOlderTimestamp ? prev.lastPingMs : data.lastPingMs ?? prev.lastPingMs,
            routerInfo: data.routerInfo || prev.routerInfo,
            recentLogs:
              data.recentLogs && data.recentLogs.length > 0 ? data.recentLogs : prev.recentLogs,
            sessions:
              isOlderTimestamp && prev.sessions.length > 0
                ? prev.sessions
                : data.sessions.length > 0
                  ? data.sessions
                  : prev.sessions,
          };
        }
      }
      statusRef.current = resolved;
      setStatus(resolved);
      if (allowEmptyReset || resolved.sessions.length > 0) {
        onSessionsChange(resolved.sessions);
      }
      onSnapshotChange?.(resolved, allowEmptyReset);
      if (syncFormFields) {
        setMode(resolved.mode || 'hybrid');
        setRouterName(resolved.routerName || 'SpeedNet Core MikroTik');
        setApiUrl(resolved.apiUrl || '');
        setApiPort(String(resolved.apiPort ?? (resolved.useSsl ? 8729 : 8728)));
        setUseSsl(Boolean(resolved.useSsl));
        setUsername(resolved.username || '');
        setAutoSyncEnabled(resolved.autoSyncEnabled !== false);
        setRealTimePushEnabled(resolved.realTimePushEnabled !== false);
        setTriggerPppoeAlert(resolved.triggerPppoeAlert !== false);
        setTriggerNetwatchAlert(resolved.triggerNetwatchAlert !== false);
        setTriggerBandwidthTelemetry(resolved.triggerBandwidthTelemetry !== false);
        setSyslogEnabled(Boolean(resolved.syslogEnabled));
        setSyslogHost(resolved.syslogHost || '');
        setSyslogPort(String(resolved.syslogPort ?? 514));
        setSyslogTopics(
          resolved.syslogTopics && resolved.syslogTopics.length > 0
            ? resolved.syslogTopics
            : ['info', 'error', 'warning', 'pppoe', 'critical']
        );
        setPollingIntervalSec(resolved.pollingIntervalSec || 10);
      }
      if (resolved.routerInfo && resolved.lastPingMs !== null && resolved.lastPingMs !== undefined) {
        setLiveTestInfo({
          ok: !resolved.lastError,
          latencyMs: resolved.lastPingMs,
          routerInfo: resolved.routerInfo,
          testedAt:
            resolved.routerInfo.checkedAt || resolved.lastSyncAt || new Date().toISOString(),
        });
      }
    },
    [onSessionsChange, onSnapshotChange]
  );

  // Reflect live updates pushed continuously by App's top-level sync loop (even after navigating back from other pages!)
  useEffect(() => {
    if (!cachedSnapshot) return;
    setLoading(false);
    setStatus((prev) => {
      if (!prev) return cachedSnapshot;
      if (
        !cachedSnapshot.paused &&
        prev.lastSyncAt &&
        (!cachedSnapshot.lastSyncAt ||
          Date.parse(cachedSnapshot.lastSyncAt) < Date.parse(prev.lastSyncAt))
      ) {
        return prev;
      }
      return {
        ...prev,
        ...cachedSnapshot,
        apiUrl: cachedSnapshot.apiUrl || prev.apiUrl,
        username: cachedSnapshot.username || prev.username,
        routerName: cachedSnapshot.routerName || prev.routerName,
        mode: cachedSnapshot.apiUrl ? cachedSnapshot.mode : prev.mode || cachedSnapshot.mode,
        lastSyncAt: cachedSnapshot.lastSyncAt || prev.lastSyncAt,
        lastWebhookAt: cachedSnapshot.lastWebhookAt || prev.lastWebhookAt,
        lastPingMs: cachedSnapshot.lastPingMs ?? prev.lastPingMs,
        routerInfo: cachedSnapshot.routerInfo || prev.routerInfo,
        sessions: cachedSnapshot.sessions.length > 0 ? cachedSnapshot.sessions : prev.sessions,
      };
    });
    if (
      cachedSnapshot.routerInfo &&
      cachedSnapshot.lastPingMs !== null &&
      cachedSnapshot.lastPingMs !== undefined
    ) {
      setLiveTestInfo({
        ok: !cachedSnapshot.lastError,
        latencyMs: cachedSnapshot.lastPingMs,
        routerInfo: cachedSnapshot.routerInfo,
        testedAt:
          cachedSnapshot.routerInfo.checkedAt ||
          cachedSnapshot.lastSyncAt ||
          new Date().toISOString(),
      });
    }
  }, [cachedSnapshot]);

  const loadStatus = useCallback(
    async (syncFormFields = true) => {
      try {
        const [data, vaultCreds] = await Promise.all([
          api.getMikrotikStatus(),
          syncFormFields ? loadMikrotikVaultCredentials().catch(() => null) : Promise.resolve(null),
        ]);
        // On Vercel serverless, merge saved Device-Local Vault fields whenever the stateless container
        // doesn't hold credentials in memory so mode (NATIVE/REST) and Auto Sync never reset!
        const merged: MikrotikStatusSnapshot =
          vaultCreds && vaultCreds.apiUrl && !data.paused && !data.apiUrl
            ? {
                ...data,
                configured: true,
                mode: vaultCreds.mode || data.mode,
                routerName: vaultCreds.routerName || data.routerName,
                apiUrl: vaultCreds.apiUrl,
                apiPort: vaultCreds.apiPort ?? data.apiPort,
                useSsl: Boolean(vaultCreds.useSsl),
                username: vaultCreds.username || data.username,
                autoSyncEnabled: vaultCreds.autoSyncEnabled !== false,
                realTimePushEnabled: vaultCreds.realTimePushEnabled !== false,
                pollingIntervalSec: vaultCreds.pollingIntervalSec || data.pollingIntervalSec,
              }
            : data;
        hydrateFromSnapshot(merged, syncFormFields);
      } catch (err) {
        setFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : 'MikroTik স্ট্যাটাস লোড হয়নি।',
        });
      } finally {
        setLoading(false);
      }
    },
    [hydrateFromSnapshot]
  );

  useEffect(() => {
    void loadStatus(true);
    void getMikrotikVaultStatus().then(setVaultStatus).catch(() => {});
    void api.getNeonStatus().then(setNeonStatus).catch(() => {});
  }, [loadStatus]);

  const liveSyncInFlightRef = useRef(false);
  const initialAutoSyncTriggeredRef = useRef(false);

  const buildVaultSyncPayload = useCallback(async () => {
    try {
      const vaultCreds = await loadMikrotikVaultCredentials();
      if (vaultCreds && vaultCreds.apiUrl && vaultCreds.mode !== 'push') {
        return {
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
        };
      }
    } catch {
      // ignore IndexedDB access errors
    }
    return undefined;
  }, []);

  const runLivePollTick = useCallback(async () => {
    if (liveSyncInFlightRef.current) return;
    liveSyncInFlightRef.current = true;
    try {
      const paused = Boolean(status?.paused);
      if (!paused) {
        // Always check Device-Local Vault FIRST so a cold serverless container with autoSyncEnabled=false
        // can never stall real-time MikroTik pulling or live network speed calculation.
        const vaultPayload = await buildVaultSyncPayload();
        if (vaultPayload && vaultPayload.autoSyncEnabled !== false) {
          const synced = await api.syncMikrotikNow(vaultPayload);
          hydrateFromSnapshot(synced.snapshot, false);
          return;
        }
        const isPullMode = status?.mode !== 'push';
        const autoOn = status?.autoSyncEnabled !== false;
        if (
          status?.configured &&
          isPullMode &&
          autoOn &&
          (Boolean(status?.isServerless) ||
            status?.persistedVia === 'device' ||
            !status?.lastSyncAt)
        ) {
          const synced = await api.syncMikrotikNow();
          hydrateFromSnapshot(synced.snapshot, false);
          return;
        }
      }

      const fresh = await api.getMikrotikStatus();
      hydrateFromSnapshot(fresh, false);
    } catch {
      // keep existing live view on transient hiccup
    } finally {
      liveSyncInFlightRef.current = false;
    }
  }, [
    buildVaultSyncPayload,
    hydrateFromSnapshot,
    status?.autoSyncEnabled,
    status?.configured,
    status?.isServerless,
    status?.lastSyncAt,
    status?.mode,
    status?.paused,
    status?.persistedVia,
  ]);

  // Trigger an immediate first live pull on mount whenever Vault or Serverless pull is active
  useEffect(() => {
    if (loading || busy || initialAutoSyncTriggeredRef.current) return;
    if (status?.paused) return;
    const shouldImmediatePull =
      (vaultStatus.hasCredentials && autoSyncEnabled) ||
      (Boolean(status?.configured) && (!status?.lastSyncAt || Boolean(status?.isServerless)));
    if (shouldImmediatePull) {
      initialAutoSyncTriggeredRef.current = true;
      void runLivePollTick();
    }
  }, [
    autoSyncEnabled,
    busy,
    loading,
    runLivePollTick,
    status?.configured,
    status?.isServerless,
    status?.lastSyncAt,
    status?.paused,
    vaultStatus.hasCredentials,
  ]);

  // Keep live logs, stream state, ping latency, and sessions fresh when rendered standalone (App drives continuous sync globally)
  useEffect(() => {
    if (loading || onSnapshotChange) return;
    const minPollMs = status?.isServerless ? 6000 : 3000;
    const pollMs = Math.max(minPollMs, Math.min(30000, (status?.pollingIntervalSec || 10) * 1000));
    const timer = window.setInterval(() => {
      if (busy) return;
      void runLivePollTick();
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [busy, loading, onSnapshotChange, runLivePollTick, status?.isServerless, status?.pollingIntervalSec]);

  const portalOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const detectedHostIp = typeof window !== 'undefined' ? window.location.hostname : '192.168.88.10';
  const effectiveToken = status?.webhookToken || 'YOUR_WEBHOOK_TOKEN';
  const webhookUrl = `${portalOrigin}${status?.webhookEndpoint || '/api/mikrotik/webhook'}?token=${effectiveToken}`;
  const effectiveSyslogIp = syslogHost.trim() || detectedHostIp;
  const parsedSyslogPort = Number(syslogPort) || 514;
  const parsedApiPort = Number(apiPort) || (useSsl ? 8729 : 8728);
  const showNativePortControls = mode === 'native' || mode === 'hybrid';

  const handleToggleSsl = (nextSsl: boolean) => {
    setUseSsl(nextSsl);
    if (nextSsl && (apiPort.trim() === '' || apiPort.trim() === '8728')) {
      setApiPort('8729');
    } else if (!nextSsl && (apiPort.trim() === '' || apiPort.trim() === '8729')) {
      setApiPort('8728');
    }
  };

  const handleToggleTopic = (topic: MikrotikSyslogTopic) => {
    setSyslogTopics((prev) => {
      if (prev.includes(topic)) {
        return prev.length > 1 ? prev.filter((t) => t !== topic) : prev;
      }
      return [...prev, topic];
    });
  };

  const handleCopyText = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setFeedback({ type: 'ok', text: `${label} ক্লিপবোর্ডে কপি হয়েছে।` });
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 2200);
    } catch {
      setFeedback({ type: 'err', text: 'কপি করা যায়নি — ম্যানুয়ালি সিলেক্ট করে কপি করুন।' });
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save');
    setFeedback(null);
    try {
      let resolvedPassword = password || undefined;
      if (!resolvedPassword && vaultStatus.hasCredentials) {
        const storedVault = await loadMikrotikVaultCredentials();
        if (storedVault?.password) {
          resolvedPassword = storedVault.password;
        }
      }
      const res = await api.saveMikrotikConfig({
        mode,
        routerName: routerName.trim() || 'SpeedNet Core MikroTik',
        apiUrl: apiUrl.trim(),
        apiPort: parsedApiPort,
        useSsl,
        username: username.trim(),
        password: resolvedPassword,
        autoSyncEnabled,
        realTimePushEnabled,
        triggerPppoeAlert,
        triggerNetwatchAlert,
        triggerBandwidthTelemetry,
        syslogEnabled,
        syslogHost: syslogHost.trim(),
        syslogPort: parsedSyslogPort,
        syslogTopics,
        pollingIntervalSec,
        storageMode: saveToDeviceVault ? 'device' : 'local',
      });

      if (saveToDeviceVault && apiUrl.trim()) {
        try {
          const nextVault = await saveMikrotikVaultCredentials({
            mode,
            routerName: routerName.trim() || 'SpeedNet Core MikroTik',
            apiUrl: apiUrl.trim(),
            apiPort: parsedApiPort,
            useSsl,
            username: username.trim(),
            password: resolvedPassword || '',
            autoSyncEnabled,
            realTimePushEnabled,
            triggerPppoeAlert,
            triggerNetwatchAlert,
            triggerBandwidthTelemetry,
            syslogEnabled,
            syslogHost: syslogHost.trim(),
            syslogPort: parsedSyslogPort,
            syslogTopics,
            pollingIntervalSec,
          });
          setVaultStatus(nextVault);
        } catch {
          // Non-fatal if browser blocks IndexedDB
        }
      }

      setPassword('');
      hydrateFromSnapshot(res.snapshot, true);
      setFeedback({ type: 'ok', text: res.message });
      onNetworkUpdated?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'সেভ ব্যর্থ।' });
    } finally {
      setBusy(null);
    }
  };

  const handleTogglePower = async () => {
    if (!status?.configured) return;
    const nextEnabled = Boolean(status.paused);
    setBusy('power');
    setFeedback(null);
    try {
      const res = await api.setMikrotikPower(nextEnabled);
      hydrateFromSnapshot(res.snapshot, false);
      setFeedback({ type: 'ok', text: res.message });
      onNetworkUpdated?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'পাওয়ার স্টেট পরিবর্তন করা যায়নি।',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleReconnectFromVault = async () => {
    setBusy('vault-connect');
    setFeedback(null);
    try {
      const creds = await loadMikrotikVaultCredentials();
      if (!creds) {
        setFeedback({
          type: 'err',
          text: 'এই ডিভাইসের App Vault-এ কোনো সেভ করা MikroTik ক্রেডেনশিয়াল পাওয়া যায়নি।',
        });
        return;
      }
      const res = await api.saveMikrotikConfig({
        ...creds,
        storageMode: 'device',
      });
      hydrateFromSnapshot(res.snapshot, true);
      if (creds.mode !== 'push') {
        const synced = await api.syncMikrotikNow(creds).catch(() => null);
        if (synced?.snapshot) {
          hydrateFromSnapshot(synced.snapshot, false);
        }
      }
      setFeedback({
        type: 'ok',
        text: 'এনক্রিপ্টেড Device Vault থেকে MikroTik API সফলভাবে রিকানেক্ট ও লাইভ সিঙ্ক হয়েছে!',
      });
      onNetworkUpdated?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Device Vault থেকে কানেক্ট ব্যর্থ।',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleTestNeonDb = async () => {
    setBusy('neon-test');
    setFeedback(null);
    try {
      const res = await api.testNeonConnection();
      setNeonStatus(res.snapshot);
      setFeedback({ type: res.ok ? 'ok' : 'err', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Neon PostgreSQL টেস্ট ব্যর্থ।',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleTestConnection = async () => {
    setBusy('test');
    setFeedback(null);
    try {
      const res = await api.testMikrotikConnection({
        mode,
        apiUrl: apiUrl.trim(),
        apiPort: parsedApiPort,
        useSsl,
        username: username.trim(),
        password: password || undefined,
      });
      hydrateFromSnapshot(res.snapshot, false);
      setLiveTestInfo({
        ok: true,
        latencyMs: res.latencyMs,
        routerInfo: res.routerInfo,
        testedAt: new Date().toISOString(),
        message: res.message,
      });
      setFeedback({
        type: 'ok',
        text: res.message || `MikroTik কানেকশন সফল (${res.latencyMs ?? '--'}ms)`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'RouterOS কানেকশন টেস্ট ব্যর্থ।';
      setLiveTestInfo({
        ok: false,
        testedAt: new Date().toISOString(),
        message: msg,
      });
      setFeedback({ type: 'err', text: msg });
    } finally {
      setBusy(null);
    }
  };

  const handleSyncNow = async () => {
    setBusy('sync');
    setFeedback(null);
    try {
      let syncPayload: Parameters<typeof api.syncMikrotikNow>[0] = await buildVaultSyncPayload();
      if (!syncPayload && apiUrl.trim() && mode !== 'push') {
        syncPayload = {
          mode,
          apiUrl: apiUrl.trim(),
          apiPort: parsedApiPort,
          useSsl,
          username: username.trim(),
          password: password || undefined,
          routerName: routerName.trim() || 'SpeedNet Core MikroTik',
          autoSyncEnabled,
          realTimePushEnabled,
          pollingIntervalSec,
        };
      }
      const res = await api.syncMikrotikNow(syncPayload);
      hydrateFromSnapshot(res.snapshot, false);
      setFeedback({ type: 'ok', text: res.message });
      onNetworkUpdated?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'সিঙ্ক ব্যর্থ।' });
      void loadStatus(false);
    } finally {
      setBusy(null);
    }
  };

  const handleDemoPreview = async () => {
    setBusy('demo');
    setFeedback(null);
    try {
      const res = await api.loadMikrotikDemoPreview();
      hydrateFromSnapshot(res.snapshot, true);
      setFeedback({ type: 'ok', text: res.message });
      onNetworkUpdated?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'প্রিভিউ ব্যর্থ।' });
    } finally {
      setBusy(null);
    }
  };

  const handleClearSessions = async () => {
    setBusy('clear-sessions');
    setFeedback(null);
    try {
      const res = await api.clearMikrotikSessions();
      hydrateFromSnapshot(res.snapshot, false, true);
      setFeedback({ type: 'ok', text: 'ক্যাশড MikroTik সেশন এবং লাইভ লগ ক্লিয়ার হয়েছে।' });
      onNetworkUpdated?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'ব্যর্থ।' });
    } finally {
      setBusy(null);
    }
  };

  const handleClearConfig = async () => {
    setBusy('clear-config');
    setFeedback(null);
    setConfirmDeleteOpen(false);
    try {
      await clearMikrotikVaultCredentials().catch(() => {});
      const nextVault = await getMikrotikVaultStatus().catch(() => vaultStatus);
      setVaultStatus(nextVault);
      vaultStatusRef.current = nextVault;
      const res = await api.clearMikrotikConfig();
      hydrateFromSnapshot(res.snapshot, true, true);
      setLiveTestInfo(null);
      setPassword('');
      setFeedback({
        type: 'ok',
        text:
          res.message ||
          'MikroTik API ক্রেডেনশিয়াল, সেশন এবং Device Vault সম্পূর্ণভাবে ডিলিট করা হয়েছে।',
      });
      onNetworkUpdated?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'ডিলিট ব্যর্থ।' });
    } finally {
      setBusy(null);
    }
  };

  const handleRotateSecret = async () => {
    setBusy('rotate');
    setFeedback(null);
    try {
      const res = await api.rotateMikrotikSecret();
      hydrateFromSnapshot(res.snapshot, false);
      setFeedback({
        type: 'ok',
        text: 'নতুন Webhook & Ingest সিক্রেট টোকেন জেনারেট হয়েছে। RouterOS স্ক্রিপ্ট আপডেট করুন।',
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'ব্যর্থ।' });
    } finally {
      setBusy(null);
    }
  };

  const handleJsonIngest = async () => {
    setBusy('ingest');
    setFeedback(null);
    try {
      const parsed = JSON.parse(jsonInput);
      const res = await api.ingestMikrotikPayload(parsed);
      hydrateFromSnapshot(res.snapshot, false);
      setJsonInput('');
      setScriptModalOpen(false);
      setFeedback({ type: 'ok', text: res.message });
      onNetworkUpdated?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'সঠিক JSON অ্যারে পেস্ট করুন।',
      });
    } finally {
      setBusy(null);
    }
  };

  // Pre-filled RouterOS CLI Scripts (Memoized from current settings)
  const routerOsScripts = useMemo(() => {
    const cleanUser = username.trim() || 'speednet-api';
    const cleanHost = netwatchTargetIp.trim() || '192.168.10.2';
    const cleanLabel = (netwatchLabel.trim() || 'POP-1').replace(/"/g, '');
    const topicList = syslogTopics.length > 0 ? syslogTopics.join(',') : 'info,error,warning,pppoe,critical';
    const apiSvcName = useSsl ? 'api-ssl' : 'api';

    const pppScript = `# 1) Paste in MikroTik Terminal -> PPP Profile on-up & on-down (Instant 0-Delay Online/Offline)
/ppp profile set [find name="default"] \\
  on-up=":do { /tool fetch url=\\"${webhookUrl}&event=up&user=\$user&mac=\$"caller-id"&ip=\$"remote-address"\\" keep-result=no; } on-error={}" \\
  on-down=":do { /tool fetch url=\\"${webhookUrl}&event=down&user=\$user&mac=\$"caller-id"&ip=\$"remote-address"\\" keep-result=no; } on-error={}"

# (Optional) Apply to PPPoE custom profiles e.g. 10Mbps / 20Mbps:
# /ppp profile set [find name!="default-encryption"] on-up="..." on-down="..."`;

    const netwatchScript = `# 2) Instant Router / POP Downtime Alert via /tool netwatch (Monitors ${cleanLabel})
/tool netwatch add host=${cleanHost} interval=10s timeout=2s comment="SpeedNet ${cleanLabel}" \\
  up-script=":do { /tool fetch url=\\"${webhookUrl}&event=netwatch-up&host=${cleanHost}&target=${encodeURIComponent(cleanLabel)}\\" keep-result=no; } on-error={}" \\
  down-script=":do { /tool fetch url=\\"${webhookUrl}&event=netwatch-down&host=${cleanHost}&target=${encodeURIComponent(cleanLabel)}\\" keep-result=no; } on-error={}"`;

    const syslogScript = `# 3) Real-Time Remote Syslog Setup (Pushes Router Logs -> Portal UDP ${parsedSyslogPort})
/system logging action add name=speednet-syslog target=remote remote=${effectiveSyslogIp} remote-port=${parsedSyslogPort} src-address=0.0.0.0
/system logging add topics=${topicList} action=speednet-syslog prefix="MikroTik-Live"

# To verify remote syslog action:
# /system logging action print where name=speednet-syslog`;

    const apiUserScript = `# 4) Enable RouterOS API Service & Create Least-Privilege Monitoring User
/ip service set ${apiSvcName} port=${parsedApiPort} disabled=no
/ip service set www-ssl disabled=no
/user group add name=speednet-monitor policy=read,api,rest-api,winbox,!write,!password,!policy
/user add name="${cleanUser}" password="CHANGE_STRONG_PASSWORD" group=speednet-monitor comment="SpeedNet Billing Live Monitor"`;

    return { pppScript, netwatchScript, syslogScript, apiUserScript };
  }, [effectiveSyslogIp, netwatchLabel, netwatchTargetIp, parsedApiPort, parsedSyslogPort, syslogTopics, useSsl, username, webhookUrl]);

  const vercelEnvText = useMemo(() => {
    const cleanUrl = apiUrl.trim() || status?.apiUrl || '';
    const cleanUser = username.trim() || status?.username || '';
    const cleanPass = password.trim() || '<YOUR_MIKROTIK_PASSWORD>';
    const cleanRouter = (routerName.trim() || status?.routerName || 'SpeedNet Core MikroTik').replace(/\r?\n/g, ' ');
    const cleanSecret = status?.webhookToken || '';
    return [
      '# --- MikroTik API Credentials ---',
      `MIKROTIK_API_URL=${cleanUrl}`,
      `MIKROTIK_MODE=${mode}`,
      `MIKROTIK_ROUTER_NAME=${cleanRouter}`,
      `MIKROTIK_API_PORT=${parsedApiPort}`,
      `MIKROTIK_USE_SSL=${String(useSsl)}`,
      `MIKROTIK_USERNAME=${cleanUser}`,
      `MIKROTIK_PASSWORD=${cleanPass}`,
      `MIKROTIK_INGEST_SECRET=${cleanSecret}`,
      `MIKROTIK_AUTO_SYNC=${String(autoSyncEnabled)}`,
      `MIKROTIK_POLLING_INTERVAL_SEC=${pollingIntervalSec}`,
      `MIKROTIK_CONFIG_KEY=<RANDOM_32_CHAR_SECRET_KEY>`,
      '',
      '# --- Neon PostgreSQL Live Data Transfer (Vercel Recommended) ---',
      `NEON_DATABASE_URL=postgresql://<user>:<password>@<ep-host>.neon.tech/neondb?sslmode=require`,
      `NEON_ENABLED=true`,
      '',
      '# --- Discord Live Offline / Still-Offline / Online Webhook ---',
      `DISCORD_NETWORK_WEBHOOK_URL=https://discord.com/api/webhooks/<ID>/<TOKEN>`,
      `DISCORD_NETWORK_WEBHOOK_ENABLED=true`,
    ].join('\n');
  }, [
    apiUrl,
    autoSyncEnabled,
    mode,
    parsedApiPort,
    password,
    pollingIntervalSec,
    routerName,
    status?.apiUrl,
    status?.routerName,
    status?.username,
    status?.webhookToken,
    useSsl,
    username,
  ]);

  const portalCustomerRows = useMemo(
    () =>
      buildPortalMikrotikCustomerRows(
        customers,
        status?.sessions || [],
        Boolean(status?.lastSyncAt && !status.lastError)
      ),
    [customers, status?.lastError, status?.lastSyncAt, status?.sessions]
  );
  const filteredPortalCustomerRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return portalCustomerRows;
    return portalCustomerRows.filter(({ customer, session }) =>
      [
        customer.name,
        customer.custId,
        customer.pppoeUsername,
        customer.mobile,
        session?.username,
        session?.ipAddress,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q))
    );
  }, [portalCustomerRows, search]);

  const onlineCount = portalCustomerRows.filter((row) => row.connectionState === 'online').length;
  const offlineCount = portalCustomerRows.filter((row) => row.connectionState === 'offline').length;
  const notSyncedCount = portalCustomerRows.filter(
    (row) => row.connectionState === 'not-synced'
  ).length;
  const unlinkedCount = portalCustomerRows.filter(
    (row) => row.connectionState === 'unlinked'
  ).length;

  const isPaused = Boolean(status?.paused);
  const hasAnyMikrotikConfig = Boolean(
    status?.configured ||
      vaultStatus.hasCredentials ||
      status?.lastSyncAt ||
      (status?.sessions.length || 0) > 0
  );
  const hasTransientSyncError = Boolean(
    !isPaused && hasAnyMikrotikConfig && status?.lastError && (status?.sessions.length || 0) === 0
  );
  const isApiConnected = Boolean(!isPaused && hasAnyMikrotikConfig && !hasTransientSyncError);
  const isStreamListening = !isPaused && status?.streamStatus === 'listening';
  const activeRouterInfo = liveTestInfo?.routerInfo || status?.routerInfo || null;
  const activeLatencyMs = liveTestInfo?.latencyMs ?? status?.lastPingMs ?? null;

  return (
    <div className="space-y-5">
      {/* 1. Header & Connection Status Bar (Top Card) */}
      <div className="glass-panel rounded-2xl p-5 border border-white/60 dark:border-slate-700/70 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-sky-500/20 border border-emerald-500/25 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0 shadow-inner">
              <Router className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                MikroTik API Configuration · রাউটার কানেকশন সেটআপ
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                RouterOS REST API, Native TCP/TLS API (8728/8729), Webhook এবং Remote Syslog দিয়ে রিয়েল-টাইম PPPoE, আপটাইম ও লগ মনিটরিং। MikroTik config/session local-only; Google Sheets-এ শেয়ার হয় না।
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {hasAnyMikrotikConfig && (
              <button
                type="button"
                onClick={() => void handleTogglePower()}
                disabled={busy !== null}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-extrabold transition-colors shadow-xs ${
                  isPaused
                    ? 'border-emerald-500/40 bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'border-amber-400/60 bg-amber-50/90 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-300'
                }`}
              >
                <Power className="h-3.5 w-3.5" />
                {busy === 'power'
                  ? 'Updating...'
                  : isPaused
                    ? 'Turn On (Connect)'
                    : 'Turn Off (Disconnect)'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setVercelEnvModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/85 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 px-3.5 py-2 text-xs font-semibold text-indigo-700 dark:text-indigo-200 transition-colors"
            >
              <Server className="h-3.5 w-3.5" />
              Vercel + Neon Env
            </button>
            <button
              type="button"
              onClick={() => void handleClearSessions()}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
              Clear Sessions
            </button>
          </div>
        </div>

        {/* Live Status Indicators Strip */}
        <div className="mt-4 pt-4 border-t border-slate-200/70 dark:border-slate-700/70 grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* API Status */}
          <div className="flex items-center justify-between rounded-xl bg-white/70 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 px-3.5 py-2.5">
            <div className="flex items-center gap-2.5">
              {isApiConnected ? (
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
                </span>
              ) : (
                <WifiOff className="h-4 w-4 text-slate-400" />
              )}
              <div>
                <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                  API Status
                </p>
                <p
                  className={`text-xs font-bold ${
                    isPaused
                      ? 'text-amber-700 dark:text-amber-300'
                      : hasTransientSyncError
                        ? 'text-rose-700 dark:text-rose-400'
                        : isApiConnected
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {isPaused
                    ? 'Turned Off (Disconnected)'
                    : hasTransientSyncError
                      ? 'Reconnecting (Sync Retrying...)'
                      : isApiConnected
                        ? status?.isDemoPreview
                          ? 'Connected (Sample Preview)'
                          : 'Connected'
                        : 'Not Configured'}
                </p>
              </div>
            </div>
            <span className="rounded-lg bg-slate-100 dark:bg-slate-700/70 px-2 py-0.5 text-[11px] font-mono font-semibold text-slate-700 dark:text-slate-200 uppercase">
              {status?.mode || mode}
            </span>
          </div>

          {/* Real-Time Stream (Webhook/Syslog) */}
          <div className="flex items-center justify-between rounded-xl bg-white/70 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 px-3.5 py-2.5">
            <div className="flex items-center gap-2.5">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  isStreamListening ? 'bg-sky-500 animate-pulse' : 'bg-amber-400'
                }`}
              />
              <div>
                <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                  Real-Time Stream (Webhook/Syslog)
                </p>
                <p
                  className={`text-xs font-bold ${
                    isStreamListening
                      ? 'text-sky-700 dark:text-sky-400'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {isStreamListening ? 'Listening' : 'Inactive'}
                </p>
              </div>
            </div>
            <div className="text-right text-[11px] text-slate-500 dark:text-slate-400">
              {status?.syslogListening ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 font-semibold">
                  <Radio className="h-3 w-3" /> UDP {status.syslogPort}
                </span>
              ) : (
                <span>Webhook Ready</span>
              )}
            </div>
          </div>

          {/* Last Sync & Live Ping Latency */}
          <div className="flex items-center justify-between rounded-xl bg-white/70 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 px-3.5 py-2.5">
            <div className="flex items-center gap-2.5">
              <Clock className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <div>
                <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                  Last Sync & Ping
                </p>
                <p className="text-xs font-bold font-mono text-slate-800 dark:text-slate-100">
                  {formatDateTimeShort(status?.lastSyncAt)}
                </p>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-mono font-bold ${
                activeLatencyMs !== null
                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                  : 'bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-400'
              }`}
            >
              <Zap className="h-3 w-3" />
              {activeLatencyMs !== null ? `${activeLatencyMs}ms` : '--'}
            </span>
          </div>
        </div>

        {/* Encrypted App Device Vault & Neon PostgreSQL Live Transfer Cards */}
        <div className="mt-3 grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="rounded-xl bg-white/75 dark:bg-slate-800/60 border border-emerald-200/80 dark:border-emerald-800/60 px-3.5 py-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                <Smartphone className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Encrypted Device Secret Vault (App Only)
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                  vaultStatus.hasCredentials
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-slate-200/80 dark:bg-slate-700 text-slate-500 dark:text-slate-300'
                }`}
              >
                {vaultStatus.hasCredentials
                  ? vaultStatus.storagePersisted
                    ? 'AES-256 · Cache-Clear Safe'
                    : 'AES-256 Saved'
                  : 'Empty'}
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              ফোন/ল্যাপটপ/পিসি-র এনক্রিপ্টেড App Vault (IndexedDB AES-256-GCM)-এ সিক্রেট সেভ থাকে। ক্যাশ ক্লিয়ার করলেও থাকবে, কিন্তু অ্যাপ বা ব্রাউজার আনইনস্টল করলে সম্পূর্ণ মুছে যাবে।
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={saveToDeviceVault}
                  onChange={(e) => setSaveToDeviceVault(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-emerald-600"
                />
                Save secrets in this device&apos;s App Vault
              </label>
              <div className="flex items-center gap-1.5">
                {vaultStatus.hasCredentials && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleReconnectFromVault()}
                    className="rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 text-[10.5px] font-bold"
                  >
                    {busy === 'vault-connect' ? 'Connecting...' : 'Reconnect from Vault'}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-white/75 dark:bg-slate-800/60 border border-indigo-200/80 dark:border-indigo-800/60 px-3.5 py-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                <Database className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                Neon PostgreSQL Live Data Transfer
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                  neonStatus?.configured
                    ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                    : 'bg-slate-200/80 dark:bg-slate-700 text-slate-500 dark:text-slate-300'
                }`}
              >
                {neonStatus?.configured ? 'Configured' : 'Env Not Set'}
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              {neonStatus?.configured
                ? `Connected Host: ${neonStatus.host} / ${neonStatus.database} — লাইভ MikroTik সেশন, Webhook ও 2nd Still-Offline রিমাইন্ডার সরাসরি Neon PostgreSQL-এ ট্রান্সফার হচ্ছে।`
                : 'Vercel-এ লাইভ MikroTik ও Discord Webhook ডেটা ট্রান্সফারের জন্য NEON_DATABASE_URL এনভায়রনমেন্ট ভ্যারিয়েবল সেট করুন।'}
            </p>
            {neonStatus?.lastError && (
              <p className="text-[10.5px] font-semibold text-rose-600 dark:text-rose-400 break-all">
                Neon Notice: {neonStatus.lastError}
              </p>
            )}
            {neonStatus?.lastSyncAt && !neonStatus?.lastError && (
              <p className="text-[10.5px] font-mono text-emerald-700 dark:text-emerald-300">
                Neon Live Sync: {formatDateTimeShort(neonStatus.lastSyncAt)}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleTestNeonDb()}
                className="rounded-lg border border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 px-2.5 py-1 text-[10.5px] font-bold text-indigo-700 dark:text-indigo-200"
              >
                {busy === 'neon-test' ? 'Testing...' : 'Test Neon Connection'}
              </button>
              <button
                type="button"
                onClick={() => setVercelEnvModalOpen(true)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[10.5px] font-bold text-slate-700 dark:text-slate-200"
              >
                Copy Env Variables
              </button>
            </div>
          </div>
        </div>

        {/* RouterOS Hardware / Test Result Status Badge */}
        {activeRouterInfo && (
          <div className="mt-3 rounded-xl bg-gradient-to-r from-emerald-50/90 to-sky-50/90 dark:from-emerald-950/30 dark:to-sky-950/30 border border-emerald-200/80 dark:border-emerald-800/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-slate-700 dark:text-slate-200">
              <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-300">
                <Cpu className="h-3.5 w-3.5" />
                {activeRouterInfo.routerIdentity || status?.routerName || 'MikroTik Router'}
              </span>
              {activeRouterInfo.version && (
                <span className="rounded-md bg-white/80 dark:bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] border border-slate-200/70 dark:border-slate-700">
                  RouterOS v{activeRouterInfo.version}
                </span>
              )}
              {activeRouterInfo.boardName && (
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  Board: <strong>{activeRouterInfo.boardName}</strong>
                </span>
              )}
              {activeRouterInfo.cpuLoad !== undefined && activeRouterInfo.cpuLoad !== null && (
                <span className="text-[11px] font-mono font-semibold text-sky-700 dark:text-sky-300">
                  CPU: {activeRouterInfo.cpuLoad}%
                </span>
              )}
              {activeRouterInfo.uptime && (
                <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                  Uptime: {activeRouterInfo.uptime}
                </span>
              )}
            </div>
            {liveTestInfo?.testedAt && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Verified: {formatDateTimeShort(liveTestInfo.testedAt)}
              </span>
            )}
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium shadow-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-300 bg-emerald-50/90 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
              : 'border-rose-300 bg-rose-50/90 text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100"
            aria-label="Close message"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {status?.lastError && (
        <div className="rounded-xl border border-amber-300 bg-amber-50/90 dark:bg-amber-950/40 dark:border-amber-800 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
          <strong>সর্বশেষ কানেকশন সমস্যা:</strong> {status.lastError}
        </div>
      )}

      <form onSubmit={handleSaveConfig} className="space-y-5">
        {/* 2. Connection Mode & Router Credentials Card */}
        <div className="glass-panel rounded-2xl p-5 border border-white/60 dark:border-slate-700/70 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200/70 dark:border-slate-700/70">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Server className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Router Connection & API Credentials · রাউটার ও এপিআই সেটিংস
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                পাবলিক DDNS, Cloudflare Tunnel অথবা লোকাল LAN থেকে সংযোগের মোড সিলেক্ট করুন।
              </p>
            </div>
            <label className="inline-flex items-center gap-2 rounded-xl bg-white/80 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 px-3 py-1.5 cursor-pointer text-xs font-semibold text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={autoSyncEnabled}
                onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                className="h-4 w-4 rounded accent-emerald-600"
              />
              Auto Sync Enabled
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* Connection Mode Selector (3 Primary Options) */}
            <div className="md:col-span-2 lg:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Connection Mode · কানেকশন মোড
              </label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as MikrotikConnectionMode)}
                className="w-full glass-input rounded-xl px-3.5 py-2.5 text-sm font-medium outline-none"
              >
                <option value="rest">
                  REST API Pull (DDNS / HTTPS) — পাবলিক IP / Cloudflare Tunnel পোলিং
                </option>
                <option value="native">
                  Native RouterOS API (TCP 8728 / 8729 - Persistent) — লো-CPU লাইভ কানেকশন
                </option>
                <option value="hybrid">
                  Hybrid Real-Time (API + Webhook + Syslog Push) — Recommended (0-Delay আপডেট)
                </option>
                {mode === 'push' && (
                  <option value="push">LAN Push Script Only (Legacy Webhook Mode)</option>
                )}
              </select>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {mode === 'hybrid'
                  ? 'সেরা পারফরম্যান্স: Instant PPPoE/Netwatch Webhook + Syslog Logs + ব্যাকগ্রাউন্ড API সিঙ্ক একসাথে চলবে।'
                  : mode === 'native'
                    ? 'RouterOS TCP বাইনারি প্রোটোকল (Port 8728/8729) ব্যবহার করে খুব কম CPU লোডে সরাসরি ডেটা আনে।'
                    : mode === 'rest'
                      ? 'RouterOS v7+ HTTPS/DDNS REST API (/rest/ppp/active) পোলিংয়ের জন্য উপযুক্ত।'
                      : 'রাউটার থেকে কেবল /tool fetch পুশ স্ক্রিপ্ট গ্রহণ করবে।'}
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Router Label · রাউটার নাম
              </label>
              <input
                type="text"
                value={routerName}
                onChange={(e) => setRouterName(e.target.value)}
                placeholder="SpeedNet Core MikroTik"
                className="w-full glass-input rounded-xl px-3.5 py-2.5 text-sm outline-none"
              />
            </div>

            {/* Router Host / REST URL */}
            <div className={showNativePortControls ? 'md:col-span-1' : 'md:col-span-2 lg:col-span-1'}>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                {showNativePortControls
                  ? 'Router IP / DDNS Host or REST URL · রাউটার ঠিকানা'
                  : 'RouterOS REST Base URL (HTTPS / DDNS)'}
              </label>
              <input
                type="text"
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                placeholder={
                  showNativePortControls
                    ? '192.168.88.1 বা router.isp.com'
                    : 'https://mikrotik.yourisp.com'
                }
                className="w-full glass-input rounded-xl px-3.5 py-2.5 text-sm font-mono outline-none"
              />
            </div>

            {/* Dynamic API Port & SSL Toggle when Native or Hybrid is selected */}
            {showNativePortControls && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    API Port · এপিআই পোর্ট
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300 cursor-pointer">
                    <Lock className="h-3 w-3" />
                    <input
                      type="checkbox"
                      checked={useSsl}
                      onChange={(e) => handleToggleSsl(e.target.checked)}
                      className="h-3.5 w-3.5 rounded accent-sky-600"
                    />
                    SSL (8729)
                  </label>
                </div>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={apiPort}
                  onChange={(e) => setApiPort(e.target.value)}
                  placeholder={useSsl ? '8729' : '8728'}
                  className="w-full glass-input rounded-xl px-3.5 py-2.5 text-sm font-mono outline-none"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                RouterOS Username · ইউজারনেম
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="speednet-api"
                className="w-full glass-input rounded-xl px-3.5 py-2.5 text-sm outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                RouterOS Password {status?.hasPassword ? ' (Saved · পরিবর্তন না করলে খালি রাখুন)' : ''}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={status?.hasPassword ? '••••••••••••' : 'RouterOS API Password'}
                className="w-full glass-input rounded-xl px-3.5 py-2.5 text-sm outline-none"
              />
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/80 dark:border-sky-800/60 px-3.5 py-2.5 text-xs text-sky-900 dark:text-sky-200">
            <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
            <span>
              <strong>Security &amp; Live Sync:</strong> রাউটার পাসওয়ার্ড ও Webhook টোকেন এনক্রিপ্টেড থাকে। MikroTik থেকে প্রতিটি PPPoE ইউজারের কেবল Online/Offline, Uptime/Downtime, Remote Address এবং Upload/Download লাইভ সিঙ্ক হয়।
            </span>
          </div>
        </div>

        {/* 3. Real-Time Event & Push Configuration Section (Dedicated Card) */}
        <div className="glass-panel rounded-2xl p-5 border border-white/60 dark:border-slate-700/70 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200/70 dark:border-slate-700/70">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                <Activity className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Real-Time Events, Webhooks & Live Logs
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  ইনস্ট্যান্ট PPPoE অনলাইন/অফলাইন Webhook, Netwatch POP ডাউনটাইম এবং রিয়েল-টাইম Syslog সার্ভার কনফিগারেশন।
                </p>
              </div>
            </div>

            {/* Master Toggle Switch */}
            <label className="inline-flex items-center gap-2.5 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3.5 py-2 cursor-pointer select-none">
              <span className="text-xs font-bold text-emerald-800 dark:text-emerald-200">
                Enable Real-Time Push & Live Logs
              </span>
              <input
                type="checkbox"
                checked={realTimePushEnabled}
                onChange={(e) => setRealTimePushEnabled(e.target.checked)}
                className="h-4 w-4 rounded accent-emerald-600"
              />
            </label>
          </div>

          {/* Auto-Generated Webhook Endpoint URL */}
          <div className="rounded-xl bg-white/75 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Auto-Generated Webhook Endpoint URL · ওয়েব হুক রিসিভার URL
              </label>
              <button
                type="button"
                onClick={() => void handleRotateSecret()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200"
              >
                <KeyRound className="h-3 w-3 text-amber-500" />
                Rotate Token
              </button>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                readOnly
                value={webhookUrl}
                aria-label="Webhook Endpoint URL"
                className="flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-900/70 px-3 py-2 text-xs font-mono text-slate-700 dark:text-slate-200 select-all outline-none"
              />
              <button
                type="button"
                onClick={() => void handleCopyText('webhook-url', webhookUrl, 'Webhook Endpoint URL')}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 text-xs font-bold shadow-sm transition-colors shrink-0"
              >
                {copiedId === 'webhook-url' ? (
                  <>
                    <Check className="h-3.5 w-3.5" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" /> Copy URL
                  </>
                )}
              </button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              MikroTik `/ppp profile` (`on-up`/`on-down`) এবং `/tool netwatch` থেকে তাৎক্ষণিক ইভেন্ট পাঠাতে এই সিকিউর URL ব্যবহার হয়।
            </p>
          </div>

          {/* Event Triggers Checkboxes */}
          <div className={!realTimePushEnabled ? 'opacity-60 pointer-events-none' : ''}>
            <p className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2">
              Event Triggers · কোন ইভেন্টগুলো তাৎক্ষণিক প্রসেস হবে
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="flex items-start gap-2.5 rounded-xl bg-white/75 dark:bg-slate-800/65 border border-slate-200/80 dark:border-slate-700 px-3.5 py-2.5 cursor-pointer hover:border-emerald-400 transition-colors">
                <input
                  type="checkbox"
                  checked={triggerPppoeAlert}
                  onChange={(e) => setTriggerPppoeAlert(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-emerald-600"
                />
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                  PPPoE User Online / Offline Instant Alert{' '}
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    (PPP Profile on-up / on-down)
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 rounded-xl bg-white/75 dark:bg-slate-800/65 border border-slate-200/80 dark:border-slate-700 px-3.5 py-2.5 cursor-pointer hover:border-emerald-400 transition-colors">
                <input
                  type="checkbox"
                  checked={triggerNetwatchAlert}
                  onChange={(e) => setTriggerNetwatchAlert(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-emerald-600"
                />
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                  Router / POP Downtime Alert{' '}
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    (Netwatch Up / Down Push)
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 rounded-xl bg-white/75 dark:bg-slate-800/65 border border-slate-200/80 dark:border-slate-700 px-3.5 py-2.5 cursor-pointer hover:border-emerald-400 transition-colors">
                <input
                  type="checkbox"
                  checked={triggerBandwidthTelemetry}
                  onChange={(e) => setTriggerBandwidthTelemetry(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-emerald-600"
                />
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                  Live Bandwidth & Interface Traffic Telemetry
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    (Rx / Tx Rate & CPU Usage)
                  </span>
                </span>
              </label>
            </div>
          </div>

          {/* Remote Syslog Settings + Polling Interval */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Remote Syslog Server Settings */}
            <div className="lg:col-span-8 rounded-xl bg-white/75 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    Remote Syslog Server Settings (For Real-Time Logs) · রিমোট সিসলগ
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    MikroTik `/system logging` থেকে সরাসরি রিয়েল-টাইম লগ ও PPPoE ডিসকানেক্ট/কানেক্ট স্ট্যাটাস পেতে চালু করুন।
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 rounded-lg bg-slate-100 dark:bg-slate-900/70 px-3 py-1.5 cursor-pointer text-xs font-bold text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={syslogEnabled}
                    onChange={(e) => setSyslogEnabled(e.target.checked)}
                    className="h-4 w-4 rounded accent-sky-600"
                  />
                  {syslogEnabled ? 'Enabled' : 'Disabled'}
                </label>
              </div>

              {status?.syslogError && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg px-2.5 py-1.5">
                  {status.syslogError}
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Portal Server IP (Syslog Target IP)
                    </label>
                    <button
                      type="button"
                      onClick={() => setSyslogHost(detectedHostIp)}
                      className="text-[10px] font-semibold text-sky-600 dark:text-sky-400 hover:underline"
                    >
                      Use {detectedHostIp}
                    </button>
                  </div>
                  <input
                    type="text"
                    value={syslogHost}
                    onChange={(e) => setSyslogHost(e.target.value)}
                    placeholder={detectedHostIp}
                    className="w-full glass-input rounded-xl px-3 py-2 text-xs font-mono outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    UDP Port
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={syslogPort}
                    onChange={(e) => setSyslogPort(e.target.value)}
                    placeholder="514"
                    className="w-full glass-input rounded-xl px-3 py-2 text-xs font-mono outline-none"
                  />
                </div>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                  Log Topics Filter · লগ টপিকস সিলেক্ট করুন
                </p>
                <div className="flex flex-wrap gap-2">
                  {ALL_SYSLOG_TOPICS.map((t) => {
                    const checked = syslogTopics.includes(t.id);
                    return (
                      <label
                        key={t.id}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-mono cursor-pointer transition-colors ${
                          checked
                            ? 'border-sky-400 bg-sky-50 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200 dark:border-sky-700'
                            : 'border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-800/70 text-slate-500'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleTopic(t.id)}
                          className="h-3.5 w-3.5 rounded accent-sky-600"
                        />
                        {t.label}
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Polling Interval (Fallback Sync) */}
            <div className="lg:col-span-4 rounded-xl bg-white/75 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 p-3.5 flex flex-col justify-between gap-2">
              <div>
                <label className="block text-xs font-bold text-slate-800 dark:text-slate-100">
                  Polling Interval (Fallback Sync)
                </label>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  ব্যাকগ্রাউন্ড আপটাইম, রিসোর্স ও সেশন রিকনসিলিয়েশন সিঙ্ক কত সেকেন্ড পরপর চলবে।
                </p>
              </div>
              <select
                value={pollingIntervalSec}
                onChange={(e) =>
                  setPollingIntervalSec(Number(e.target.value) as MikrotikPollingIntervalSec)
                }
                aria-label="Polling Interval"
                className="w-full glass-input rounded-xl px-3 py-2.5 text-xs font-semibold outline-none"
              >
                {POLLING_INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Active fallback cycle: <strong className="font-mono">{pollingIntervalSec}s</strong>
              </p>
            </div>
          </div>

          {/* 5. Action Buttons & Live Test */}
          <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/70 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-4 py-2.5 text-xs font-bold shadow-sm transition-colors"
              >
                {busy === 'save' ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                Save Config
              </button>

              <button
                type="button"
                onClick={() => void handleTestConnection()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white px-4 py-2.5 text-xs font-bold shadow-sm transition-colors"
              >
                {busy === 'test' ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Zap className="h-3.5 w-3.5" />
                )}
                Test Connection & Ping
              </button>

              <button
                type="button"
                onClick={() => void handleSyncNow()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2.5 text-xs font-bold shadow-sm transition-colors"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy === 'sync' ? 'animate-spin' : ''}`} />
                Sync Live Now
              </button>

              <button
                type="button"
                onClick={() => setScriptModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-300 dark:border-sky-700 bg-sky-50/80 dark:bg-sky-900/30 hover:bg-sky-100 dark:hover:bg-sky-900/50 px-3.5 py-2.5 text-xs font-bold text-sky-700 dark:text-sky-200 transition-colors"
              >
                <Terminal className="h-3.5 w-3.5" />
                Push Script & JSON Import
              </button>

              <button
                type="button"
                onClick={() => void handleDemoPreview()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 hover:bg-slate-100 px-3 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                <Wifi className="h-3.5 w-3.5 text-amber-500" />
                Sample Preview
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {status?.configured && (
                <button
                  type="button"
                  onClick={() => void handleTogglePower()}
                  disabled={busy !== null}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition-colors ${
                    isPaused
                      ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100'
                      : 'border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100'
                  }`}
                >
                  <Power className="h-3.5 w-3.5" />
                  {isPaused ? 'Turn On (Reconnect)' : 'Turn Off (Disconnect)'}
                </button>
              )}

              {!confirmDeleteOpen ? (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteOpen(true)}
                  disabled={busy !== null || (!status?.configured && !vaultStatus.hasCredentials)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/30 hover:bg-rose-100 disabled:opacity-50 px-3.5 py-2.5 text-xs font-bold text-rose-700 dark:text-rose-300 transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete API Permanently
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400 bg-rose-50 dark:bg-rose-950/60 px-2.5 py-1.5">
                  <span className="text-[11px] font-bold text-rose-700 dark:text-rose-200">
                    সব API ক্রেডেনশিয়াল মুছবেন?
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleClearConfig()}
                    disabled={busy !== null}
                    className="rounded-lg bg-rose-600 hover:bg-rose-700 text-white px-2.5 py-1 text-[11px] font-extrabold"
                  >
                    Yes, Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteOpen(false)}
                    className="rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] font-bold text-slate-700 dark:text-slate-200"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </form>

      {/* Live Syslog & Webhook Logs Feed */}
      <div className="glass-panel rounded-2xl p-5 border border-white/60 dark:border-slate-700/70 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <ScrollText className="h-4 w-4 text-sky-600 dark:text-sky-400" />
              Real-Time Logs & Event Stream · রিয়েল-টাইম লগ স্ট্রিম ({status?.recentLogs?.length || 0})
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Webhook `on-up`/`on-down`, Netwatch এবং Syslog প্যাকেট এলে তাৎক্ষণিক এখানে দেখা যাবে।
            </p>
          </div>
          {status?.lastWebhookAt && (
            <span className="text-[11px] font-mono text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-lg px-2.5 py-1">
              Last Webhook: {formatDateTimeShort(status.lastWebhookAt)}
            </span>
          )}
        </div>

        {(status?.recentLogs || []).length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            এখনো কোনো লাইভ Webhook বা Syslog লগ রিসিভ হয়নি। `Test Connection & Ping`, `Sample Preview` অথবা RouterOS `Push Script` চালিয়ে টেস্ট করুন।
          </div>
        ) : (
          <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
            {(status?.recentLogs || []).map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 rounded-xl bg-white/75 dark:bg-slate-800/65 border border-slate-200/70 dark:border-slate-700/70 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[10px] font-mono font-bold uppercase shrink-0 ${
                      item.source === 'netwatch'
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                        : item.source === 'syslog'
                          ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300'
                          : item.source === 'webhook'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                            : 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300'
                    }`}
                  >
                    {item.source}
                  </span>
                  <span
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      item.level === 'error'
                        ? 'bg-rose-500'
                        : item.level === 'warning'
                          ? 'bg-amber-500'
                          : 'bg-emerald-500'
                    }`}
                  />
                  <span className="truncate text-slate-800 dark:text-slate-100 font-medium">
                    {item.message}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  <span className="rounded bg-slate-100 dark:bg-slate-700/70 px-1.5 py-0.5">
                    {item.topic}
                  </span>
                  <span>{formatDateTimeShort(item.timestamp)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Portal Customers with MikroTik status */}
      <div className="glass-panel rounded-2xl p-5 border border-white/60 dark:border-slate-700/70 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Portal Customers ({filteredPortalCustomerRows.length})
            </h3>
            <p className="flex flex-wrap gap-x-2 text-xs text-slate-500 dark:text-slate-400">
              <span>
                Online: <strong className="text-emerald-600 dark:text-emerald-400">{onlineCount}</strong>
              </span>
              <span>
                Offline: <strong className="text-rose-600 dark:text-rose-400">{offlineCount}</strong>
              </span>
              <span>
                Not synced: <strong className="text-amber-600 dark:text-amber-400">{notSyncedCount}</strong>
              </span>
              <span>
                No PPPoE ID: <strong>{unlinkedCount}</strong>
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search PPPoE user / Customer / IP..."
                className="glass-input rounded-xl pl-8 pr-3 py-1.5 text-xs outline-none w-56"
              />
            </div>
            <button
              type="button"
              onClick={() => void loadStatus(false)}
              className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Refresh
            </button>
          </div>
        </div>

        {loading ? (
          <p className="text-xs text-slate-500 py-8 text-center">Loading MikroTik telemetry...</p>
        ) : filteredPortalCustomerRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            {search.trim()
              ? 'কোনো portal customer মেলেনি।'
              : 'কোনো portal customer পাওয়া যায়নি।'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-700 text-[11px] uppercase text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3">Portal User · PPPoE ID · Customer</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Remote Address</th>
                  <th className="py-2.5 px-3">Network Speed</th>
                  <th className="py-2.5 px-3">Uptime / Downtime</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredPortalCustomerRows.map(
                  ({ customer: matchedCustomer, session: s, connectionState }) => {
                  const totalSpeed =
                    formatCombinedBpsRate(s?.uploadRateBps, s?.downloadRateBps) || '--';
                  const downtimeText =
                    s && !s.online
                      ? s.downtime || formatDowntimeDuration(s.offlineSince, s.lastLog)
                      : undefined;
                  const alertOn = Boolean(matchedCustomer?.linkDownSmsEnabled);
                  const isOnline = connectionState === 'online';
                  const statusLabel =
                    connectionState === 'not-synced'
                      ? 'Not synced'
                      : connectionState === 'unlinked'
                        ? 'No PPPoE ID'
                        : isOnline
                          ? 'Online'
                          : 'Offline';
                  return (
                  <tr
                    key={matchedCustomer.id}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                  >
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2">
                        <div className="min-w-0">
                          <p className="font-mono font-semibold text-slate-900 dark:text-white">
                            {s?.username || matchedCustomer.pppoeUsername || 'PPPoE ID not set'}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {matchedCustomer.name} ({matchedCustomer.custId})
                          </p>
                        </div>
                        {(s || matchedCustomer.pppoeUsername) && onToggleCustomerLinkDownAlert && (
                          <button
                            type="button"
                            disabled={togglingAlertCustId === matchedCustomer.id}
                            onClick={async () => {
                              setTogglingAlertCustId(matchedCustomer.id);
                              try {
                                await onToggleCustomerLinkDownAlert(matchedCustomer.id, !alertOn);
                              } finally {
                                setTogglingAlertCustId(null);
                              }
                            }}
                            title={
                              alertOn
                                ? 'Link-Down Alert ON (Click to turn OFF)'
                                : 'Link-Down Alert OFF (Click to turn ON)'
                            }
                            aria-label={`Toggle Link-Down Alert for ${matchedCustomer.name}`}
                            className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                              alertOn
                                ? 'border-amber-400 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                            }`}
                          >
                            {alertOn ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          isOnline
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                            : connectionState === 'offline'
                              ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                              : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            isOnline
                              ? 'bg-emerald-500'
                              : connectionState === 'offline'
                                ? 'bg-rose-500'
                                : 'bg-amber-500'
                          }`}
                        />
                        {statusLabel}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-200">
                      {s?.ipAddress ||
                      matchedCustomer.routerWebIp ||
                      matchedCustomer.routerWebPort !== undefined ||
                      matchedCustomer.routerWebPassword ? (
                        <RouterWebAccessChips
                          customer={matchedCustomer}
                          liveIp={s?.ipAddress}
                        />
                      ) : (
                        '--'
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold text-slate-700 dark:text-slate-200">
                      {totalSpeed}
                    </td>
                    <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400">
                      {isOnline ? (
                        <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                          {s?.uptime || '--'}
                        </span>
                      ) : (
                        <span className="font-mono font-semibold text-rose-600 dark:text-rose-400">
                          {downtimeText
                            ? `Down ${downtimeText}`
                            : s?.lastLog || (connectionState === 'offline' ? 'Offline' : '--')}
                        </span>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 4. One-Click RouterOS Script Generator Modal */}
      {scriptModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="glass-panel w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/60 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 dark:border-slate-700/80 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center">
                  <Terminal className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    One-Click RouterOS Script Generator · রাউটার সেটআপ স্ক্রিপ্ট
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    আপনার Webhook URL, Syslog IP ({effectiveSyslogIp}:{parsedSyslogPort}) ও API পোর্ট ({parsedApiPort}) অটো-বসানো হয়েছে।
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setScriptModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Close script generator"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 4 Script Tabs + Manual JSON Import */}
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'ppp', label: '1. /ppp profile (on-up / on-down)' },
                  { id: 'netwatch', label: '2. /tool netwatch (POP / Router)' },
                  { id: 'syslog', label: '3. /system logging (Syslog)' },
                  { id: 'api', label: '4. /user & /ip service (API)' },
                  { id: 'json', label: 'JSON Import' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveScriptTab(tab.id)}
                  className={`rounded-xl px-3 py-2 text-xs font-bold transition-colors ${
                    activeScriptTab === tab.id
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {activeScriptTab === 'ppp' && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    কাস্টমার PPPoE কানেক্ট/ডিসকানেক্ট হওয়ার সাথে সাথে 0-delay রিয়েল-টাইম আপডেটের জন্য MikroTik টার্মিনালে পেস্ট করুন:
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCopyText('ppp-script', routerOsScripts.pppScript, 'PPP Profile Script')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white px-3 py-1.5 text-xs font-bold shrink-0"
                  >
                    {copiedId === 'ppp-script' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy Script
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-xl bg-slate-950 p-4 text-[11px] font-mono text-emerald-300 leading-relaxed">
                  {routerOsScripts.pppScript}
                </pre>
              </div>
            )}

            {activeScriptTab === 'netwatch' && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Monitored Router / POP IP
                    </label>
                    <input
                      type="text"
                      value={netwatchTargetIp}
                      onChange={(e) => setNetwatchTargetIp(e.target.value)}
                      placeholder="192.168.10.2"
                      className="w-full glass-input rounded-xl px-3 py-2 text-xs font-mono outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      POP / Router Node Name
                    </label>
                    <input
                      type="text"
                      value={netwatchLabel}
                      onChange={(e) => setNetwatchLabel(e.target.value)}
                      placeholder="POP-1"
                      className="w-full glass-input rounded-xl px-3 py-2 text-xs outline-none"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    যেকোনো POP বা রাউটার আনরিচেবল হলে তাৎক্ষণিক ডাউনটাইম পুশ অ্যালার্ট পাঠাবে:
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyText('netwatch-script', routerOsScripts.netwatchScript, 'Netwatch Script')
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white px-3 py-1.5 text-xs font-bold shrink-0"
                  >
                    {copiedId === 'netwatch-script' ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    Copy Script
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-xl bg-slate-950 p-4 text-[11px] font-mono text-sky-300 leading-relaxed">
                  {routerOsScripts.netwatchScript}
                </pre>
              </div>
            )}

            {activeScriptTab === 'syslog' && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    সিলেক্ট করা টপিকস ({syslogTopics.join(', ')}) সরাসরি পোর্টালের UDP {parsedSyslogPort} পোর্টে ফরওয়ার্ড করবে:
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCopyText('syslog-script', routerOsScripts.syslogScript, 'Syslog Script')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white px-3 py-1.5 text-xs font-bold shrink-0"
                  >
                    {copiedId === 'syslog-script' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy Script
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-xl bg-slate-950 p-4 text-[11px] font-mono text-indigo-300 leading-relaxed">
                  {routerOsScripts.syslogScript}
                </pre>
              </div>
            )}

            {activeScriptTab === 'api' && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    MikroTik-এ নিরাপদ read/api ইউজার তৈরি করতে এবং Native API সার্ভিস চালু করতে এটি চালান:
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCopyText('api-script', routerOsScripts.apiUserScript, 'API User Script')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white px-3 py-1.5 text-xs font-bold shrink-0"
                  >
                    {copiedId === 'api-script' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy Script
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-xl bg-slate-950 p-4 text-[11px] font-mono text-amber-300 leading-relaxed">
                  {routerOsScripts.apiUserScript}
                </pre>
              </div>
            )}

            {activeScriptTab === 'json' && (
              <div className="space-y-3">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  MikroTik WinBox / REST (`/rest/ppp/active`) থেকে পাওয়া JSON অ্যারে সরাসরি নিচে পেস্ট করে ইমপোর্ট করুন:
                </p>
                <textarea
                  rows={6}
                  value={jsonInput}
                  onChange={(e) => setJsonInput(e.target.value)}
                  placeholder='[{"name":"karim_101","address":"10.10.2.15","caller-id":"AA:BB:CC:DD:EE:01","uptime":"2h14m","profile":"10Mbps"}]'
                  className="w-full glass-input rounded-xl p-3 text-xs font-mono outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void handleJsonIngest()}
                    disabled={busy !== null || !jsonInput.trim()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-bold shadow-sm"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Import MikroTik JSON
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 5. Vercel Environment Variables Modal */}
      {vercelEnvModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="glass-panel w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/60 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 dark:border-slate-700/80 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <Server className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    Vercel Environment Variables · আলাদা cloud config
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Local MikroTik config Google Sheets-এ সেভ হয় না। Vercel-এ আলাদা router connection চালাতে হলে শুধু Vercel Environment Variables ব্যবহার করুন।
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setVercelEnvModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Close Vercel Env Vars"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-900 dark:text-emerald-200">
              <span>
                <strong>শেয়ার্ড Sheets থেকে আলাদা:</strong> MikroTik config ও live session আর Google Sheets-এ লেখা বা সেখান থেকে লোড হয় না। Vercel-এ সংযোগ না চাইলে Project Settings থেকে সব <code className="font-mono">MIKROTIK_*</code> variables মুছে <strong>Redeploy</strong> করুন। আলাদা cloud connection চাইলে নিচের Environment Variables ব্যবহার করুন।
              </span>
            </div>

            <pre className="overflow-x-auto rounded-xl bg-slate-950 p-4 text-[11px] font-mono text-emerald-300 leading-relaxed select-all">
              {vercelEnvText}
            </pre>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                নিরাপত্তার জন্য সেভ করা পাসওয়ার্ড এখানে দেখানো হয় না — ফর্মে নতুন পাসওয়ার্ড লিখলে বা ম্যানুয়ালি বসিয়ে নিন।
              </p>
              <button
                type="button"
                onClick={() =>
                  void handleCopyText('vercel-env-vars', vercelEnvText, 'Vercel Env Vars')
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 text-xs font-bold shadow-sm"
              >
                {copiedId === 'vercel-env-vars' ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedId === 'vercel-env-vars' ? 'Copied All!' : 'Copy All Env Vars'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
