import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Edit3,
  Eye,
  EyeOff,
  GitBranch,
  Link2,
  Play,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Ruler,
  Search,
  Server,
  ShieldCheck,
  Signal,
  SignalHigh,
  SignalLow,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  Customer,
  MikrotikSession,
  NetworkConnectionSummary,
  OltConnectionMode,
  OltDevicePublic,
  OltVendor,
  OltWebProtocol,
  VsolOltStatusSnapshot,
  VsolOnuRecord,
} from '../types/portal';
import {
  classifyOltOnuDiagnostic,
  formatDistanceMeters,
  normalizeMacAddress,
  summarizeOltOpticalHealth,
  type OltOpticalBucket,
} from '../utils/network';

interface OltViewProps {
  customers: Customer[];
  mikrotikSessions: MikrotikSession[];
  oltOnus: VsolOnuRecord[];
  onDataUpdated: (patch: {
    customers?: Customer[];
    oltOnus?: VsolOnuRecord[];
    networkSummary?: NetworkConnectionSummary;
  }) => void;
  onOpenNetworkDiagram?: () => void;
}

interface OltFormState {
  id: string;
  clientOwner: string;
  name: string;
  ipHost: string;
  vendor: OltVendor;
  snmpCommunity: string;
  snmpPort: string;
  snmpProfile: string;
  webTelnetUser: string;
  webPassword: string;
  webProtocol: OltWebProtocol;
  httpPort: string;
  telnetPort: string;
  ponPortCount: string;
  enabled: boolean;
  mode: OltConnectionMode;
}

const VENDOR_OPTIONS: OltVendor[] = ['C-Data', 'HSGQ', 'VSOL', 'BDCOM'];

const SNMP_PROFILE_OPTIONS = [
  'v2c',
  'v1',
  'C-Data EPON',
  'C-Data GPON',
  'HSGQ EPON',
  'HSGQ GPON',
  'VSOL EPON',
  'VSOL GPON',
  'BDCOM EPON',
  'BDCOM GPON',
];

const PON_PORT_OPTIONS = ['2', '4', '8', '16', '32'];

const DEFAULT_FORM: OltFormState = {
  id: '',
  clientOwner: 'SpeedNet Rupsha',
  name: '',
  ipHost: '',
  vendor: 'C-Data',
  snmpCommunity: 'public',
  snmpPort: '161',
  snmpProfile: 'v2c',
  webTelnetUser: 'admin',
  webPassword: '',
  webProtocol: 'both',
  httpPort: '80',
  telnetPort: '23',
  ponPortCount: '8',
  enabled: true,
  mode: 'snmp',
};

function formatSyncTime(iso: string | null | undefined): string {
  if (!iso) return 'Never synced';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never synced';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDbm(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val.toFixed(2)} dBm`;
}

export const OltView: React.FC<OltViewProps> = ({
  customers,
  oltOnus,
  onDataUpdated,
  onOpenNetworkDiagram,
}) => {
  const [snapshot, setSnapshot] = useState<VsolOltStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [loadingDemo, setLoadingDemo] = useState(false);
  const [clearingOnus, setClearingOnus] = useState(false);
  const [confirmClearOnus, setConfirmClearOnus] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [form, setForm] = useState<OltFormState>(DEFAULT_FORM);
  const [editingHasPassword, setEditingHasPassword] = useState(false);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Optical Dashboard Filters
  const [lossThresholdDbm, setLossThresholdDbm] = useState<number>(-28);
  const [bucketFilter, setBucketFilter] = useState<'all' | OltOpticalBucket>('all');
  const [oltFilter, setOltFilter] = useState<string>('all');
  const [ponFilter, setPonFilter] = useState<string>('all');
  const [matchFilter, setMatchFilter] = useState<'all' | 'matched' | 'unmatched'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const loadStatus = useCallback(async () => {
    try {
      const data = await api.getOltStatus();
      setSnapshot(data);
      if (Array.isArray(data.onus)) {
        onDataUpdated({ oltOnus: data.onus });
      }
      if (!data.olts || data.olts.length === 0) {
        setShowForm(true);
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'OLT স্ট্যাটাস লোড করা যায়নি।',
      });
    } finally {
      setLoading(false);
    }
  }, [onDataUpdated]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Prefer live SSE/state oltOnus if newer, else snapshot.onus
  const activeOnus = useMemo(() => {
    if (oltOnus && oltOnus.length > 0) return oltOnus;
    return snapshot?.onus || [];
  }, [oltOnus, snapshot?.onus]);

  const devices: OltDevicePublic[] = snapshot?.olts || [];

  // Build Google Sheet Customer lookup maps (MAC priority, plus Cust ID & PPPoE)
  const customerLookup = useMemo(() => {
    const byMac = new Map<string, Customer>();
    const byCustId = new Map<string, Customer>();
    const byPppoe = new Map<string, Customer>();
    for (const c of customers) {
      if (c.onuMac?.trim()) {
        byMac.set(normalizeMacAddress(c.onuMac), c);
      }
      if (c.custId?.trim()) {
        byCustId.set(c.custId.trim().toLowerCase(), c);
      }
      if (c.pppoeUsername?.trim()) {
        byPppoe.set(c.pppoeUsername.trim().toLowerCase(), c);
      }
    }
    return { byMac, byCustId, byPppoe };
  }, [customers]);

  // Enrich each ONU with Customer match info & Optical diagnostic
  const enrichedOnus = useMemo(() => {
    return activeOnus.map((onu) => {
      const normalizedOnuMac = normalizeMacAddress(onu.macOrSn || '');
      let matchedCustomer: Customer | undefined;
      let matchSource: 'sheet_mac' | 'pppoe' | 'cust_id' | 'none' = 'none';

      if (normalizedOnuMac && !normalizedOnuMac.startsWith('ONU-')) {
        const directMacCustomer = customerLookup.byMac.get(normalizedOnuMac);
        if (directMacCustomer) {
          matchedCustomer = directMacCustomer;
          matchSource = 'sheet_mac';
        }
      }
      if (!matchedCustomer && Array.isArray(onu.clientMacs)) {
        for (const cm of onu.clientMacs) {
          const norm = normalizeMacAddress(cm);
          const found = customerLookup.byMac.get(norm);
          if (found) {
            matchedCustomer = found;
            matchSource = 'sheet_mac';
            break;
          }
        }
      }
      if (!matchedCustomer && onu.custId?.trim()) {
        const found = customerLookup.byCustId.get(onu.custId.trim().toLowerCase());
        if (found) {
          matchedCustomer = found;
          matchSource = 'cust_id';
        }
      }
      if (!matchedCustomer && onu.pppoeUsername?.trim()) {
        const found = customerLookup.byPppoe.get(onu.pppoeUsername.trim().toLowerCase());
        if (found) {
          matchedCustomer = found;
          matchSource = 'pppoe';
        }
      }

      const diagnostic = classifyOltOnuDiagnostic(onu, lossThresholdDbm);

      return {
        onu,
        matchedCustomer,
        matchSource,
        diagnostic,
      };
    });
  }, [activeOnus, customerLookup, lossThresholdDbm]);

  // Filter by selected OLT first for accurate per-OLT / global dashboard metrics
  const oltScopedOnus = useMemo(() => {
    if (oltFilter === 'all') return enrichedOnus;
    return enrichedOnus.filter((item) => item.onu.oltId === oltFilter);
  }, [enrichedOnus, oltFilter]);

  const opticalSummary = useMemo(
    () =>
      summarizeOltOpticalHealth(
        oltScopedOnus.map((item) => item.onu),
        lossThresholdDbm
      ),
    [oltScopedOnus, lossThresholdDbm]
  );

  const ponHealthList = useMemo(() => {
    const map = new Map<
      string,
      {
        ponPort: string;
        total: number;
        goodDbCount: number;
        weakDbCount: number;
        lossHighDbCount: number;
        normalOffCount: number;
        dbmSum: number;
        dbmCount: number;
      }
    >();
    for (const item of oltScopedOnus) {
      const key = item.onu.ponPort || 'Unknown PON';
      const entry = map.get(key) || {
        ponPort: key,
        total: 0,
        goodDbCount: 0,
        weakDbCount: 0,
        lossHighDbCount: 0,
        normalOffCount: 0,
        dbmSum: 0,
        dbmCount: 0,
      };
      entry.total += 1;
      if (item.diagnostic.bucket === 'good_db') entry.goodDbCount += 1;
      else if (item.diagnostic.bucket === 'weak_db') entry.weakDbCount += 1;
      else if (item.diagnostic.bucket === 'loss_high_db') entry.lossHighDbCount += 1;
      else if (item.diagnostic.bucket === 'normal_off') entry.normalOffCount += 1;
      if (
        item.onu.onuRxDbm !== null &&
        item.onu.onuRxDbm !== undefined &&
        Number.isFinite(item.onu.onuRxDbm)
      ) {
        entry.dbmSum += item.onu.onuRxDbm;
        entry.dbmCount += 1;
      }
      map.set(key, entry);
    }
    return Array.from(map.values())
      .map((e) => ({
        ...e,
        avgOnuRxDbm: e.dbmCount > 0 ? Number((e.dbmSum / e.dbmCount).toFixed(2)) : null,
      }))
      .sort((a, b) => a.ponPort.localeCompare(b.ponPort, undefined, { numeric: true }));
  }, [oltScopedOnus]);

  const matchedSheetCount = useMemo(
    () => oltScopedOnus.filter((item) => Boolean(item.matchedCustomer)).length,
    [oltScopedOnus]
  );

  const ponOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of oltScopedOnus) {
      if (item.onu.ponPort) set.add(item.onu.ponPort);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [oltScopedOnus]);

  const filteredOnus = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return oltScopedOnus.filter((item) => {
      if (bucketFilter !== 'all' && item.diagnostic.bucket !== bucketFilter) {
        return false;
      }
      if (ponFilter !== 'all' && item.onu.ponPort !== ponFilter) {
        return false;
      }
      if (matchFilter === 'matched' && !item.matchedCustomer) {
        return false;
      }
      if (matchFilter === 'unmatched' && item.matchedCustomer) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        item.matchedCustomer?.name,
        item.matchedCustomer?.custId,
        item.matchedCustomer?.pppoeUsername,
        item.matchedCustomer?.mobile,
        item.matchedCustomer?.tjNumber,
        item.matchedCustomer?.area,
        item.onu.macOrSn,
        item.onu.ponPort,
        item.onu.onuId,
        item.onu.onuName,
        item.onu.oltName,
        item.onu.pppoeUsername,
        item.onu.custId,
        item.diagnostic.label,
        item.diagnostic.reason,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [oltScopedOnus, bucketFilter, ponFilter, matchFilter, searchQuery]);

  // Form handlers
  const handleStartAdd = () => {
    setForm(DEFAULT_FORM);
    setEditingHasPassword(false);
    setShowPassword(false);
    setShowForm(true);
    setFeedback(null);
  };

  const handleStartEdit = (device: OltDevicePublic) => {
    setForm({
      id: device.id,
      clientOwner: device.clientOwner || 'SpeedNet Rupsha',
      name: device.name || '',
      ipHost: device.ipHost || '',
      vendor: device.vendor || 'C-Data',
      snmpCommunity: device.snmpCommunity || '',
      snmpPort: String(device.snmpPort || 161),
      snmpProfile: device.snmpProfile || 'v2c',
      webTelnetUser: device.webTelnetUser || '',
      webPassword: '',
      webProtocol: device.webProtocol || 'both',
      httpPort: String(device.httpPort || 80),
      telnetPort: String(device.telnetPort || 23),
      ponPortCount: String(device.ponPortCount || 8),
      enabled: device.enabled !== false,
      mode: device.mode || 'snmp',
    });
    setEditingHasPassword(Boolean(device.hasWebPassword));
    setShowPassword(false);
    setShowForm(true);
    setFeedback(null);
  };

  const buildPayloadFromForm = () => ({
    id: form.id || undefined,
    clientOwner: form.clientOwner.trim() || 'SpeedNet Rupsha',
    name: form.name.trim(),
    ipHost: form.ipHost.trim(),
    vendor: form.vendor,
    snmpCommunity: form.snmpCommunity.trim() || 'public',
    snmpPort: Number(form.snmpPort) || 161,
    snmpProfile: form.snmpProfile.trim() || 'v2c',
    webTelnetUser: form.webTelnetUser.trim(),
    ...(form.webPassword ? { webPassword: form.webPassword } : {}),
    webProtocol: form.webProtocol,
    httpPort: Number(form.httpPort) || 80,
    telnetPort: Number(form.telnetPort) || 23,
    ponPortCount: Number(form.ponPortCount) || 8,
    enabled: form.enabled,
    mode: form.mode,
  });

  const handleSaveOlt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setFeedback({ type: 'error', text: 'OLT Name দিন।' });
      return;
    }
    if (!form.ipHost.trim() && form.mode !== 'push') {
      setFeedback({ type: 'error', text: 'OLT IP / Host দিন।' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.saveOltDevice(buildPayloadFromForm());
      setSnapshot(res.snapshot);
      onDataUpdated({ oltOnus: res.snapshot.onus });
      setFeedback({ type: 'success', text: res.message });
      setShowForm(false);
      setForm(DEFAULT_FORM);
      setEditingHasPassword(false);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'OLT সেভ করা যায়নি।',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestFormConnection = async () => {
    if (!form.ipHost.trim() && !form.id) {
      setFeedback({ type: 'error', text: 'টেস্ট করার আগে OLT IP / Host দিন।' });
      return;
    }
    setTestingId('form');
    setFeedback(null);
    try {
      const res = await api.testOltConnection(buildPayloadFromForm());
      setFeedback({
        type: res.ok ? 'success' : 'error',
        text: res.ok
          ? `${res.message}${res.latencyMs !== undefined ? ` (${res.latencyMs}ms)` : ''}${res.sysName ? ` — ${res.sysName}` : ''}`
          : res.error || res.message,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'OLT কানেকশন টেস্ট ব্যর্থ হয়েছে।',
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleTestSavedDevice = async (device: OltDevicePublic) => {
    setTestingId(device.id);
    setFeedback(null);
    try {
      const res = await api.testOltConnection({ id: device.id });
      setFeedback({
        type: res.ok ? 'success' : 'error',
        text: res.ok
          ? `${device.name}: ${res.message}${res.latencyMs !== undefined ? ` (${res.latencyMs}ms)` : ''}`
          : `${device.name}: ${res.error || res.message}`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : `${device.name} টেস্ট ব্যর্থ হয়েছে।`,
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleToggleDevice = async (device: OltDevicePublic) => {
    setTogglingId(device.id);
    setFeedback(null);
    try {
      const res = await api.toggleOltDevice(device.id, !device.enabled);
      setSnapshot(res.snapshot);
      setFeedback({ type: 'info', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'OLT Sync টগল করা যায়নি।',
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleDeleteDevice = async (id: string) => {
    setDeletingId(id);
    setFeedback(null);
    try {
      const res = await api.deleteOltDevice(id);
      setSnapshot(res.snapshot);
      onDataUpdated({ oltOnus: res.snapshot.onus });
      setConfirmDeleteId(null);
      if (oltFilter === id) setOltFilter('all');
      setFeedback({ type: 'info', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'OLT ডিলিট করা যায়নি।',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleSyncSingleDevice = async (device: OltDevicePublic) => {
    setSyncingId(device.id);
    setFeedback(null);
    try {
      const res = await api.syncOltDevice(device.id);
      setSnapshot(res.snapshot);
      onDataUpdated({
        customers: res.customers,
        oltOnus: res.oltOnus,
        networkSummary: res.networkSummary,
      });
      setFeedback({
        type: res.ok ? 'success' : 'error',
        text: res.ok ? res.message : res.error || res.message,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : `${device.name} সিঙ্ক করা যায়নি।`,
      });
    } finally {
      setSyncingId(null);
    }
  };

  const handleSyncAll = async () => {
    setSyncingAll(true);
    setFeedback(null);
    try {
      const res = await api.syncAllOlts();
      setSnapshot(res.snapshot);
      onDataUpdated({
        customers: res.customers,
        oltOnus: res.oltOnus,
        networkSummary: res.networkSummary,
      });
      setFeedback({
        type: res.ok ? 'success' : res.errors?.length ? 'error' : 'info',
        text: res.message,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'সব OLT সিঙ্ক করা যায়নি।',
      });
    } finally {
      setSyncingAll(false);
    }
  };

  const handleLoadDemoPreview = async () => {
    setLoadingDemo(true);
    setFeedback(null);
    try {
      const res = await api.loadOltDemoPreview();
      setSnapshot(res.snapshot);
      onDataUpdated({
        customers: res.customers,
        oltOnus: res.oltOnus,
        networkSummary: res.networkSummary,
      });
      setFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'স্যাম্পল OLT প্রিভিউ লোড করা যায়নি।',
      });
    } finally {
      setLoadingDemo(false);
    }
  };

  const handleClearOnus = async () => {
    setClearingOnus(true);
    setFeedback(null);
    try {
      const res = await api.clearOltOnus();
      setSnapshot(res.snapshot);
      onDataUpdated({
        oltOnus: res.oltOnus,
        networkSummary: res.networkSummary,
      });
      setConfirmClearOnus(false);
      setFeedback({ type: 'info', text: res.message });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'ONU ক্যাশ পরিষ্কার করা যায়নি।',
      });
    } finally {
      setClearingOnus(false);
    }
  };

  const total = opticalSummary.total;
  const pct = (count: number) => (total > 0 ? Math.round((count / total) * 100) : 0);

  return (
    <div className="space-y-6">
      {/* Header & Top Action Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-teal-600 text-white shadow-sm">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                  OLT Optical Dashboard &amp; SNMP Console
                </h1>
                {snapshot?.isDemoPreview && (
                  <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                    Sample Preview
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                SNMP/Web/Telnet দিয়ে OLT মনিটরিং, Google Sheet ONU MAC ম্যাচিং, ONU End dBm ও দূরত্ব, এবং High-dB Loss বনাম User Off বিশ্লেষণ।
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
              <span>High dB Loss</span>
              <select
                aria-label="High dB Loss Threshold"
                value={lossThresholdDbm}
                onChange={(e) => setLossThresholdDbm(Number(e.target.value))}
                className="bg-transparent font-bold text-rose-600 focus:outline-none dark:text-rose-400"
              >
                <option value={-27}>≤ -27 dBm</option>
                <option value={-28}>≤ -28 dBm</option>
                <option value={-29}>≤ -29 dBm</option>
                <option value={-30}>≤ -30 dBm</option>
              </select>
            </label>

            <button
              type="button"
              onClick={handleSyncAll}
              disabled={syncingAll}
              className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-teal-700 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${syncingAll ? 'animate-spin' : ''}`} />
              Sync All OLTs
            </button>

            <button
              type="button"
              onClick={handleStartAdd}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
            >
              <Plus className="h-4 w-4" />
              Add OLT
            </button>

            <button
              type="button"
              onClick={handleLoadDemoPreview}
              disabled={loadingDemo}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <Play className="h-4 w-4 text-teal-600" />
              {loadingDemo ? 'Loading...' : 'Sample Preview'}
            </button>

            {onOpenNetworkDiagram && (
              <button
                type="button"
                onClick={onOpenNetworkDiagram}
                className="inline-flex items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2 text-sm font-semibold text-teal-700 transition hover:bg-teal-100 dark:border-teal-800 dark:bg-teal-950/50 dark:text-teal-300 dark:hover:bg-teal-900/50"
              >
                <GitBranch className="h-4 w-4" />
                Network Diagram
              </button>
            )}

            {activeOnus.length > 0 && (
              confirmClearOnus ? (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs dark:border-rose-800 dark:bg-rose-950/40">
                  <span className="font-medium text-rose-700 dark:text-rose-300">Clear ONUs?</span>
                  <button
                    type="button"
                    onClick={handleClearOnus}
                    disabled={clearingOnus}
                    className="rounded-lg bg-rose-600 px-2 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
                  >
                    {clearingOnus ? '...' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearOnus(false)}
                    className="rounded-lg px-1.5 py-1 font-medium text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-700"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearOnus(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-rose-600 transition hover:bg-rose-50 dark:border-slate-700 dark:bg-slate-800 dark:text-rose-400 dark:hover:bg-rose-950/30"
                >
                  <Trash2 className="h-4 w-4" />
                  Clear Cache
                </button>
              )
            )}
          </div>
        </div>

        {/* Inline Feedback Banner */}
        {feedback && (
          <div
            className={`mt-4 flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${
              feedback.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                : feedback.type === 'error'
                  ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
                  : 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-300'
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="rounded-lg p-1 opacity-70 hover:opacity-100"
              aria-label="Dismiss message"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* Section 1: OLT Optical Health Dashboard (4 Diagnostic Buckets) */}
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {/* Good dB */}
          <button
            type="button"
            onClick={() => setBucketFilter(bucketFilter === 'good_db' ? 'all' : 'good_db')}
            className={`group rounded-2xl border p-5 text-left transition ${
              bucketFilter === 'good_db'
                ? 'border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-500/20 dark:border-emerald-500 dark:bg-emerald-950/30'
                : 'border-slate-200 bg-white hover:border-emerald-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-emerald-800'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                Good dB
              </span>
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-400">
                <SignalHigh className="h-5 w-5" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-bold tabular-nums text-slate-900 dark:text-white">
                {opticalSummary.goodDbCount}
              </span>
              <span className="text-sm font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
                {pct(opticalSummary.goodDbCount)}%
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              Online healthy signal (-8.00 to -24.99 dBm)
            </p>
          </button>

          {/* Weak dB */}
          <button
            type="button"
            onClick={() => setBucketFilter(bucketFilter === 'weak_db' ? 'all' : 'weak_db')}
            className={`group rounded-2xl border p-5 text-left transition ${
              bucketFilter === 'weak_db'
                ? 'border-amber-500 bg-amber-50/70 ring-2 ring-amber-500/20 dark:border-amber-500 dark:bg-amber-950/30'
                : 'border-slate-200 bg-white hover:border-amber-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-amber-800'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                Weak dB
              </span>
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950/70 dark:text-amber-400">
                <SignalLow className="h-5 w-5" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-bold tabular-nums text-slate-900 dark:text-white">
                {opticalSummary.weakDbCount}
              </span>
              <span className="text-sm font-medium tabular-nums text-amber-600 dark:text-amber-400">
                {pct(opticalSummary.weakDbCount)}%
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              Online weak signal (-25.00 to {lossThresholdDbm + 0.01} dBm)
            </p>
          </button>

          {/* Loss Signal (High dB) */}
          <button
            type="button"
            onClick={() =>
              setBucketFilter(bucketFilter === 'loss_high_db' ? 'all' : 'loss_high_db')
            }
            className={`group rounded-2xl border p-5 text-left transition ${
              bucketFilter === 'loss_high_db'
                ? 'border-rose-500 bg-rose-50/70 ring-2 ring-rose-500/20 dark:border-rose-500 dark:bg-rose-950/30'
                : 'border-slate-200 bg-white hover:border-rose-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-rose-800'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                Loss Signal (High dB)
              </span>
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-bold tabular-nums text-slate-900 dark:text-white">
                {opticalSummary.lossHighDbCount}
              </span>
              <span className="text-sm font-medium tabular-nums text-rose-600 dark:text-rose-400">
                {pct(opticalSummary.lossHighDbCount)}%
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              LOS/Fiber cut:{' '}
              <strong className="text-rose-600 dark:text-rose-400">
                {opticalSummary.lossOfflineHighDbCount}
              </strong>{' '}
              · Online High dB:{' '}
              <strong className="text-rose-600 dark:text-rose-400">
                {opticalSummary.criticalOnlineHighDbCount}
              </strong>
            </p>
          </button>

          {/* Normal Off (User Off) */}
          <button
            type="button"
            onClick={() =>
              setBucketFilter(bucketFilter === 'normal_off' ? 'all' : 'normal_off')
            }
            className={`group rounded-2xl border p-5 text-left transition ${
              bucketFilter === 'normal_off'
                ? 'border-slate-500 bg-slate-100 ring-2 ring-slate-500/20 dark:border-slate-500 dark:bg-slate-800'
                : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Normal Off (User Off)
              </span>
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <Power className="h-5 w-5" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-bold tabular-nums text-slate-900 dark:text-white">
                {opticalSummary.normalOffCount}
              </span>
              <span className="text-sm font-medium tabular-nums text-slate-500 dark:text-slate-400">
                {pct(opticalSummary.normalOffCount)}%
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              DyingGasp / User power off (Healthy fiber before off)
            </p>
          </button>
        </div>

        {/* Segmented Health Distribution Bar & Per-PON Breakdown */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <span className="font-semibold text-slate-900 dark:text-white">
                Optical Health Overview
              </span>
              <span className="tabular-nums text-slate-600 dark:text-slate-300">
                Total ONUs: <strong className="text-slate-900 dark:text-white">{total}</strong>
              </span>
              <span className="tabular-nums text-slate-600 dark:text-slate-300">
                Sheet MAC Matched:{' '}
                <strong className="text-teal-700 dark:text-teal-400">{matchedSheetCount}</strong>
              </span>
              {opticalSummary.avgOnuRxDbm !== null && (
                <span className="tabular-nums text-slate-600 dark:text-slate-300">
                  Avg ONU End dBm:{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {formatDbm(opticalSummary.avgOnuRxDbm)}
                  </strong>
                </span>
              )}
            </div>

            {bucketFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setBucketFilter('all')}
                className="text-xs font-semibold text-teal-600 hover:underline dark:text-teal-400"
              >
                Show All Optical States
              </button>
            )}
          </div>

          {/* Segmented Bar */}
          <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            {total > 0 ? (
              <>
                {opticalSummary.goodDbCount > 0 && (
                  <div
                    style={{ width: `${(opticalSummary.goodDbCount / total) * 100}%` }}
                    className="bg-emerald-500 transition-all"
                    title={`Good dB: ${opticalSummary.goodDbCount}`}
                  />
                )}
                {opticalSummary.weakDbCount > 0 && (
                  <div
                    style={{ width: `${(opticalSummary.weakDbCount / total) * 100}%` }}
                    className="bg-amber-400 transition-all"
                    title={`Weak dB: ${opticalSummary.weakDbCount}`}
                  />
                )}
                {opticalSummary.lossHighDbCount > 0 && (
                  <div
                    style={{ width: `${(opticalSummary.lossHighDbCount / total) * 100}%` }}
                    className="bg-rose-500 transition-all"
                    title={`Loss Signal (High dB): ${opticalSummary.lossHighDbCount}`}
                  />
                )}
                {opticalSummary.normalOffCount > 0 && (
                  <div
                    style={{ width: `${(opticalSummary.normalOffCount / total) * 100}%` }}
                    className="bg-slate-400 transition-all dark:bg-slate-500"
                    title={`Normal Off (User Off): ${opticalSummary.normalOffCount}`}
                  />
                )}
              </>
            ) : (
              <div className="w-full bg-slate-200 dark:bg-slate-800" />
            )}
          </div>

          {/* Per-PON Health Cards */}
          {ponHealthList.length > 0 && (
            <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {ponHealthList.map((pon) => {
                const isSelected = ponFilter === pon.ponPort;
                return (
                  <button
                    key={pon.ponPort}
                    type="button"
                    onClick={() => setPonFilter(isSelected ? 'all' : pon.ponPort)}
                    className={`rounded-xl border px-3.5 py-2.5 text-left transition ${
                      isSelected
                        ? 'border-teal-500 bg-teal-50/70 dark:border-teal-500 dark:bg-teal-950/30'
                        : 'border-slate-200 bg-slate-50/70 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-800/50 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-slate-900 dark:text-white">{pon.ponPort}</span>
                      <span className="tabular-nums text-slate-500 dark:text-slate-400">
                        {pon.total} ONUs · {formatDbm(pon.avgOnuRxDbm)}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-3 text-[11px] font-medium tabular-nums">
                      <span className="text-emerald-600 dark:text-emerald-400">Good {pon.goodDbCount}</span>
                      <span className="text-amber-600 dark:text-amber-400">Weak {pon.weakDbCount}</span>
                      <span className="text-rose-600 dark:text-rose-400">Loss {pon.lossHighDbCount}</span>
                      <span className="text-slate-500 dark:text-slate-400">Off {pon.normalOffCount}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Section 2: Add / Edit OLT Form (All SNMP / Web / Telnet Fields) */}
      {showForm && (
        <form
          onSubmit={handleSaveOlt}
          className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {form.id ? 'Edit OLT Device Configuration' : 'Add OLT Device (SNMP / Web / Telnet)'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                SNMP এবং Web/Telnet তথ্য দিয়ে OLT যুক্ত করুন — ONU End dBm, Distance এবং Google Sheet MAC অটো-ম্যাচ হবে।
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setForm(DEFAULT_FORM);
                setEditingHasPassword(false);
              }}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
              aria-label="Close OLT form"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {/* Client Owner */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Client Owner
              </label>
              <input
                type="text"
                value={form.clientOwner}
                onChange={(e) => setForm((f) => ({ ...f, clientOwner: e.target.value }))}
                placeholder="SpeedNet Rupsha"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>

            {/* OLT Name */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                OLT Name *
              </label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. Rupsha Main C-Data OLT"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>

            {/* IP / Host */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                IP / Host *
              </label>
              <input
                type="text"
                required={form.mode !== 'push'}
                value={form.ipHost}
                onChange={(e) => setForm((f) => ({ ...f, ipHost: e.target.value }))}
                placeholder="e.g. 103.x.x.x or olt.domain.com"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>

            {/* Vendor */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Vendor
              </label>
              <select
                value={form.vendor}
                onChange={(e) => setForm((f) => ({ ...f, vendor: e.target.value as OltVendor }))}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {VENDOR_OPTIONS.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>

            {/* SNMP Community */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                SNMP Community
              </label>
              <input
                type="text"
                value={form.snmpCommunity}
                onChange={(e) => setForm((f) => ({ ...f, snmpCommunity: e.target.value }))}
                placeholder="public"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>

            {/* SNMP Port */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                SNMP Port
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={form.snmpPort}
                onChange={(e) => setForm((f) => ({ ...f, snmpPort: e.target.value }))}
                placeholder="161"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>

            {/* SNMP Profile */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                SNMP Profile
              </label>
              <select
                value={form.snmpProfile}
                onChange={(e) => setForm((f) => ({ ...f, snmpProfile: e.target.value }))}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {SNMP_PROFILE_OPTIONS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            {/* OLT PON Port Count */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                OLT PON Port
              </label>
              <select
                value={form.ponPortCount}
                onChange={(e) => setForm((f) => ({ ...f, ponPortCount: e.target.value }))}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {PON_PORT_OPTIONS.map((cnt) => (
                  <option key={cnt} value={cnt}>
                    {cnt} PON Ports
                  </option>
                ))}
              </select>
            </div>

            {/* Web / Telnet User */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Web / Telnet User
              </label>
              <input
                type="text"
                value={form.webTelnetUser}
                onChange={(e) => setForm((f) => ({ ...f, webTelnetUser: e.target.value }))}
                placeholder="admin"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>

            {/* Web Password */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Web Password
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={form.webPassword}
                  onChange={(e) => setForm((f) => ({ ...f, webPassword: e.target.value }))}
                  placeholder={editingHasPassword ? 'Saved (leave blank to keep)' : 'Enter password'}
                  autoComplete="new-password"
                  className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-3 pr-9 text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {/* HTTP Port */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                HTTP Port
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={form.httpPort}
                onChange={(e) => setForm((f) => ({ ...f, httpPort: e.target.value }))}
                placeholder="80"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>

            {/* Connection Mode & Telnet Port */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Sync Mode
                </label>
                <select
                  value={form.mode}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, mode: e.target.value as OltConnectionMode }))
                  }
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  <option value="snmp">SNMP</option>
                  <option value="api">Web/API</option>
                  <option value="push">Push</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Telnet Port
                </label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={form.telnetPort}
                  onChange={(e) => setForm((f) => ({ ...f, telnetPort: e.target.value }))}
                  placeholder="23"
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 font-mono text-sm text-slate-900 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4 dark:border-slate-800">
            <label className="inline-flex cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
              />
              <span className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                Enable OLT Sync
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                (Auto-poll ONU dBm, Distance &amp; Sheet MAC matching)
              </span>
            </label>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleTestFormConnection}
                disabled={testingId === 'form'}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Radio className={`h-4 w-4 text-teal-600 ${testingId === 'form' ? 'animate-pulse' : ''}`} />
                {testingId === 'form' ? 'Testing...' : 'Test Connection'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-5 py-2 text-sm font-semibold text-white transition hover:bg-teal-700 disabled:opacity-60"
              >
                <ShieldCheck className="h-4 w-4" />
                {saving ? 'Saving...' : form.id ? 'Update OLT' : 'Save OLT'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Section 3: Configured OLT Devices */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Configured OLT Devices ({devices.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              SNMP, Web ও Telnet প্যারামিটারসহ যুক্ত OLT ডিভাইস তালিকা
            </p>
          </div>
          {!showForm && (
            <button
              type="button"
              onClick={handleStartAdd}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 dark:bg-teal-600 dark:hover:bg-teal-700"
            >
              <Plus className="h-3.5 w-3.5" />
              New OLT
            </button>
          )}
        </div>

        {loading ? (
          <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
            Loading OLT configuration...
          </div>
        ) : devices.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center dark:border-slate-700 dark:bg-slate-800/40">
            <Server className="mx-auto h-8 w-8 text-slate-400" />
            <p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
              কোনো OLT যুক্ত করা হয়নি
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              উপরের ফর্মে Client Owner, OLT Name, IP/Host, Vendor, SNMP Community/Port/Profile, Web/Telnet ও PON Port দিয়ে Save করুন অথবা Sample Preview দেখুন।
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {devices.map((device) => (
              <div
                key={device.id}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-800/40"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-block h-2.5 w-2.5 rounded-full ${
                          device.enabled ? 'bg-emerald-500' : 'bg-slate-400'
                        }`}
                      />
                      <h3 className="truncate text-sm font-bold text-slate-900 dark:text-white">
                        {device.name}
                      </h3>
                      <span className="rounded-md bg-slate-200/80 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                        {device.vendor}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Owner: <strong className="text-slate-700 dark:text-slate-200">{device.clientOwner || '—'}</strong> · Host:{' '}
                      <span className="font-mono text-slate-700 dark:text-slate-200">
                        {device.ipHost || 'Push Mode'}
                      </span>
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleToggleDevice(device)}
                    disabled={togglingId === device.id}
                    className={`shrink-0 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      device.enabled
                        ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-slate-200 text-slate-600 hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {device.enabled ? 'Sync Enabled' : 'Sync Paused'}
                  </button>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 border-y border-slate-200/70 py-2.5 text-xs text-slate-600 dark:border-slate-700/70 dark:text-slate-300 sm:grid-cols-4">
                  <div>
                    <span className="text-slate-400">SNMP:</span>{' '}
                    <span className="font-mono font-medium">
                      {device.snmpProfile} :{device.snmpPort}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">HTTP/Telnet:</span>{' '}
                    <span className="font-mono font-medium">
                      {device.httpPort}/{device.telnetPort || 23}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">PON Ports:</span>{' '}
                    <span className="font-semibold tabular-nums">{device.ponPortCount || 8}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">ONUs:</span>{' '}
                    <span className="font-semibold tabular-nums text-teal-700 dark:text-teal-400">
                      {device.onuCount}
                    </span>
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-500 dark:text-slate-400">
                    Last sync: {formatSyncTime(device.lastSyncAt)}
                  </span>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleTestSavedDevice(device)}
                      disabled={testingId === device.id}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      {testingId === device.id ? 'Testing...' : 'Test'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSyncSingleDevice(device)}
                      disabled={syncingId === device.id}
                      className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-2.5 py-1 font-semibold text-white hover:bg-teal-700 disabled:opacity-60"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${syncingId === device.id ? 'animate-spin' : ''}`}
                      />
                      Sync
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStartEdit(device)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <Edit3 className="h-3 w-3" />
                      Edit
                    </button>

                    {confirmDeleteId === device.id ? (
                      <div className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-2 py-0.5 dark:border-rose-800 dark:bg-rose-950/50">
                        <button
                          type="button"
                          onClick={() => handleDeleteDevice(device.id)}
                          disabled={deletingId === device.id}
                          className="font-bold text-rose-600 hover:underline dark:text-rose-400"
                        >
                          {deletingId === device.id ? '...' : 'Confirm Delete'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="text-slate-500 hover:text-slate-800 dark:text-slate-300"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(device.id)}
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-rose-600 hover:bg-rose-50 dark:border-slate-700 dark:bg-slate-800 dark:text-rose-400"
                        aria-label={`Delete ${device.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {device.lastError && (
                  <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                    {device.lastError}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Section 4: Live ONU Optical Table (Google Sheet MAC Matched) */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 p-5 dark:border-slate-800">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Live ONU Optical Telemetry ({filteredOnus.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Google Sheet-এর ONU MAC ম্যাচ করে গ্রাহকের ONU End dBm, OLT Laser ও Distance দেখানো হচ্ছে। Network Diagram-এ সব ONU অটো-শো করবে এবং TJ-এ অ্যাসাইন করা যাবে।
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[210px] flex-1 sm:flex-none">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search Customer, MAC, PON..."
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-9 pr-3 text-sm text-slate-900 focus:border-teal-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>

              {devices.length > 1 && (
                <select
                  aria-label="Filter by OLT"
                  value={oltFilter}
                  onChange={(e) => {
                    setOltFilter(e.target.value);
                    setPonFilter('all');
                  }}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <option value="all">All OLTs</option>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )}

              <select
                aria-label="Filter by PON"
                value={ponFilter}
                onChange={(e) => setPonFilter(e.target.value)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="all">All PONs</option>
                {ponOptions.map((pon) => (
                  <option key={pon} value={pon}>
                    {pon}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by Customer Match"
                value={matchFilter}
                onChange={(e) =>
                  setMatchFilter(e.target.value as 'all' | 'matched' | 'unmatched')
                }
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="all">All ONUs</option>
                <option value="matched">Sheet MAC / User Matched</option>
                <option value="unmatched">Unmatched ONUs</option>
              </select>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          {filteredOnus.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <Activity className="mx-auto h-9 w-9 text-slate-300 dark:text-slate-600" />
              <p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-300">
                কোনো ONU ডাটা পাওয়া যায়নি
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                OLT Sync করুন অথবা Sample Preview ক্লিক করে লাইভ dBm, Distance এবং Optical Health Dashboard দেখুন।
              </p>
            </div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-400">
                  <th className="px-5 py-3">Customer &amp; Sheet MAC Match</th>
                  <th className="px-4 py-3">PON / ONU &amp; MAC</th>
                  <th className="px-4 py-3">ONU End dBm</th>
                  <th className="px-4 py-3">OLT Laser dBm</th>
                  <th className="px-4 py-3">ONU Distance</th>
                  <th className="px-5 py-3">Optical Diagnosis</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredOnus.map(({ onu, matchedCustomer, matchSource, diagnostic }) => {
                  const diagBadgeClass =
                    diagnostic.bucket === 'good_db'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : diagnostic.bucket === 'weak_db'
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                        : diagnostic.bucket === 'loss_high_db'
                          ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                          : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300';

                  const dbmTextClass =
                    diagnostic.bucket === 'good_db'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : diagnostic.bucket === 'weak_db'
                        ? 'text-amber-700 dark:text-amber-400'
                        : diagnostic.bucket === 'loss_high_db'
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-500 dark:text-slate-400';

                  return (
                    <tr
                      key={onu.id}
                      className="transition hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                    >
                      {/* Customer & Match */}
                      <td className="px-5 py-3.5 align-top">
                        {matchedCustomer ? (
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-900 dark:text-white">
                                {matchedCustomer.name}
                              </span>
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 dark:text-teal-400">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                {matchSource === 'sheet_mac' ? 'Sheet MAC' : 'Matched'}
                              </span>
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                              ID: <span className="font-mono">{matchedCustomer.custId}</span>
                              {matchedCustomer.pppoeUsername && (
                                <> · PPPoE: <span className="font-mono">{matchedCustomer.pppoeUsername}</span></>
                              )}
                              {matchedCustomer.tjNumber && (
                                <> · TJ: <strong className="text-slate-700 dark:text-slate-200">{matchedCustomer.tjNumber}</strong></>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <span className="font-medium text-slate-600 dark:text-slate-300">
                              {onu.onuName || onu.pppoeUsername || 'Unassigned ONU'}
                            </span>
                            <div className="mt-0.5 flex items-center gap-1 text-xs text-slate-400">
                              <Link2 className="h-3 w-3" />
                              Not matched to Sheet customer yet
                            </div>
                          </div>
                        )}
                      </td>

                      {/* PON / ONU & MAC */}
                      <td className="px-4 py-3.5 align-top">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          {onu.ponPort} / ONU-{onu.onuId}
                        </div>
                        <div className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                          {onu.macOrSn}
                        </div>
                        {onu.oltName && (
                          <div className="mt-0.5 text-[11px] text-slate-400">{onu.oltName}</div>
                        )}
                      </td>

                      {/* ONU End dBm */}
                      <td className="px-4 py-3.5 align-top tabular-nums">
                        {onu.onuRxDbm !== null && onu.onuRxDbm !== undefined ? (
                          <div className={`font-bold ${dbmTextClass}`}>
                            {formatDbm(onu.onuRxDbm)}
                          </div>
                        ) : (
                          <div className="text-xs font-medium text-slate-400">No Live Rx</div>
                        )}
                        {onu.onuRxDbm === null &&
                          onu.lastKnownOnuRxDbm !== null &&
                          onu.lastKnownOnuRxDbm !== undefined && (
                            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              Last: {formatDbm(onu.lastKnownOnuRxDbm)}
                            </div>
                          )}
                      </td>

                      {/* OLT Laser dBm */}
                      <td className="px-4 py-3.5 align-top tabular-nums text-slate-700 dark:text-slate-300">
                        {formatDbm(onu.oltRxDbm)}
                      </td>

                      {/* ONU Distance */}
                      <td className="px-4 py-3.5 align-top tabular-nums">
                        <div className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                          <Ruler className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                          {formatDistanceMeters(onu.distanceMeters)}
                        </div>
                        {onu.tjNumber && (
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            {onu.tjNumber}
                            {onu.tjDistanceMeters ? ` (+${formatDistanceMeters(onu.tjDistanceMeters)})` : ''}
                          </div>
                        )}
                      </td>

                      {/* Optical Diagnosis */}
                      <td className="px-5 py-3.5 align-top">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold ${diagBadgeClass}`}
                        >
                          {diagnostic.bucket === 'good_db' && <Signal className="h-3.5 w-3.5" />}
                          {diagnostic.bucket === 'weak_db' && <SignalLow className="h-3.5 w-3.5" />}
                          {diagnostic.bucket === 'loss_high_db' && (
                            <AlertTriangle className="h-3.5 w-3.5" />
                          )}
                          {diagnostic.bucket === 'normal_off' && <WifiOff className="h-3.5 w-3.5" />}
                          {diagnostic.label}
                        </span>
                        <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                          {diagnostic.reason}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
