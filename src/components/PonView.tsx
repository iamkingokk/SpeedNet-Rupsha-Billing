import {
  Check,
  Edit3,
  FolderPlus,
  GitBranch,
  MapPin,
  MessageCircle,
  Network,
  Phone,
  Plus,
  Search,
  Trash2,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  Customer,
  MikrotikSession,
  PonArea,
  PonGroup,
  PonTjBox,
} from '../types/portal';
import {
  buildCustomerReminderMessage,
  formatLongDate,
  formatTaka,
  getCustomerDueAmount,
  getDaysUntilExpiry,
  getEffectiveCustomerStatus,
  isCustomerPaid,
  sanitizePhoneForTel,
} from '../utils/billing';
import { formatDbm, formatDistanceMeters } from '../utils/network';
import {
  FIBER_CORE_COLORS,
  parseSplitterPortCount,
  resolveCoreColorInfo,
} from '../utils/networkTopology';
import {
  collectUniqueAreaOptions,
  collectUniqueTjOptions,
  filterCustomersByPonAndArea,
  formatTjLabel,
  getAreasForPon,
  getCustomerLocationTagParts,
  getTjsForPon,
  resolveCustomerPonId,
  summarizePonGroups,
  summarizePonTjs,
  type PonSelection,
} from '../utils/pon';
import type { WhatsAppModalPayload } from './WhatsAppModal';

interface PonViewProps {
  pons: PonGroup[];
  areas: PonArea[];
  tjBoxes?: PonTjBox[];
  customers: Customer[];
  mikrotikSessions?: MikrotikSession[];
  referenceDate: string;
  loading?: boolean;
  onCreatePon: (payload: {
    name: string;
    description?: string;
    splitterRatio?: string;
    measuredPowerDbm?: number;
    coreColor?: string;
  }) => Promise<void>;
  onUpdatePon: (
    id: string,
    payload: {
      name: string;
      description?: string;
      splitterRatio?: string | null;
      measuredPowerDbm?: number | null;
      coreColor?: string | null;
    }
  ) => Promise<void>;
  onDeletePon: (id: string) => Promise<void>;
  onCreateArea: (payload: { ponId: string; name: string }) => Promise<void>;
  onUpdateArea: (id: string, payload: { ponId: string; name: string }) => Promise<void>;
  onDeleteArea: (id: string) => Promise<void>;
  onCreateTjBox?: (payload: {
    ponId: string;
    name: string;
    area?: string;
    parentTjId?: string;
    parentSplitterPort?: number;
    splitterRatio?: string;
    oltToTjMeters?: number;
    measuredPowerDbm?: number;
    coreColor?: string;
  }) => Promise<void>;
  onUpdateTjBox?: (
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
  ) => Promise<void>;
  onDeleteTjBox?: (id: string) => Promise<void>;
  onOpenDiagram?: () => void;
  onAssignCustomers: (payload: {
    customerIds: string[];
    ponId: string;
    unassign?: boolean;
    area?: string;
    tjNumber?: string;
    splitterPort?: number | null;
    oltToTjMeters?: number;
    tjDistanceMeters?: number;
  }) => Promise<void>;
  onDeleteCustomer?: (id: string) => Promise<void>;
  onOpenWhatsApp: (payload: WhatsAppModalPayload) => void;
}

export function PonView({
  pons,
  areas,
  tjBoxes = [],
  customers,
  referenceDate,
  loading = false,
  onCreatePon,
  onUpdatePon,
  onDeletePon,
  onCreateArea,
  onUpdateArea,
  onDeleteArea,
  onCreateTjBox,
  onUpdateTjBox,
  onDeleteTjBox,
  onOpenDiagram,
  onAssignCustomers,
  onDeleteCustomer,
  onOpenWhatsApp,
}: PonViewProps) {
  const [selectedPonId, setSelectedPonId] = useState<PonSelection>('all');
  const [selectedTjLabel, setSelectedTjLabel] = useState<string>('all');
  const [selectedAreaName, setSelectedAreaName] = useState<string>('all');
  const [search, setSearch] = useState('');

  // Confirm deletes
  const [confirmDeletePonId, setConfirmDeletePonId] = useState<string | null>(null);
  const [confirmDeleteAreaId, setConfirmDeleteAreaId] = useState<string | null>(null);
  const [confirmDeleteTjId, setConfirmDeleteTjId] = useState<string | null>(null);
  const [confirmDeleteCustomerId, setConfirmDeleteCustomerId] = useState<string | null>(null);
  const [deletingCustomerId, setDeletingCustomerId] = useState<string | null>(null);
  const [removingPonCustomerId, setRemovingPonCustomerId] = useState<string | null>(null);

  // Create/Edit PON Modal
  const [ponModalOpen, setPonModalOpen] = useState(false);
  const [editingPon, setEditingPon] = useState<PonGroup | null>(null);
  const [ponName, setPonName] = useState('');
  const [ponDesc, setPonDesc] = useState('');
  const [ponSplitterRatio, setPonSplitterRatio] = useState('');
  const [ponPower, setPonPower] = useState('');
  const [ponCoreColor, setPonCoreColor] = useState('');
  const [ponSaving, setPonSaving] = useState(false);
  const [ponError, setPonError] = useState<string | null>(null);

  // Create/Edit TJ inside PON Modal
  const [tjModalOpen, setTjModalOpen] = useState(false);
  const [editingTj, setEditingTj] = useState<PonTjBox | null>(null);
  const [tjPonId, setTjPonId] = useState('');
  const [tjName, setTjName] = useState('');
  const [tjArea, setTjArea] = useState('');
  const [tjParentId, setTjParentId] = useState('');
  const [tjParentPort, setTjParentPort] = useState('');
  const [tjSplitterRatio, setTjSplitterRatio] = useState('');
  const [tjMeasuredPower, setTjMeasuredPower] = useState('');
  const [tjCoreColor, setTjCoreColor] = useState('');
  const [tjSaving, setTjSaving] = useState(false);
  const [tjDeleting, setTjDeleting] = useState(false);
  const [tjModalConfirmDelete, setTjModalConfirmDelete] = useState(false);
  const [tjError, setTjError] = useState<string | null>(null);

  // Create/Edit Area Modal
  const [areaModalOpen, setAreaModalOpen] = useState(false);
  const [editingArea, setEditingArea] = useState<PonArea | null>(null);
  const [areaPonId, setAreaPonId] = useState('');
  const [areaName, setAreaName] = useState('');
  const [areaSaving, setAreaSaving] = useState(false);
  const [areaError, setAreaError] = useState<string | null>(null);

  // Assign / Tag Customers Modal
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [assignPonId, setAssignPonId] = useState('');
  const [assignAreaName, setAssignAreaName] = useState('');
  const [assignTjNumber, setAssignTjNumber] = useState('');
  const [assignSplitterPort, setAssignSplitterPort] = useState('');
  const [assignCustomTjMode, setAssignCustomTjMode] = useState(false);
  const [assignOltToTj, setAssignOltToTj] = useState('');
  const [assignTjDistance, setAssignTjDistance] = useState('');
  const [assignClearTj, setAssignClearTj] = useState(false);
  const [assignCustomAreaMode, setAssignCustomAreaMode] = useState(false);
  const [assignSearch, setAssignSearch] = useState('');
  const [assignSelectedIds, setAssignSelectedIds] = useState<Set<string>>(new Set());
  const [assignSaving, setAssignSaving] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  const overview = useMemo(
    () => summarizePonGroups(pons, areas, customers, referenceDate),
    [pons, areas, customers, referenceDate]
  );

  const ponById = useMemo(() => {
    const map = new Map<string, PonGroup>();
    for (const p of pons) map.set(p.id, p);
    return map;
  }, [pons]);

  // Keep selection valid if a PON was deleted
  const effectivePonId: PonSelection = useMemo(() => {
    if (selectedPonId === 'all' || selectedPonId === 'unassigned') return selectedPonId;
    return ponById.has(selectedPonId) ? selectedPonId : 'all';
  }, [ponById, selectedPonId]);

  const activePonSummary = useMemo(
    () => overview.ponSummaries.find((s) => s.pon.id === effectivePonId) || null,
    [overview.ponSummaries, effectivePonId]
  );

  const visibleAreas = useMemo(() => {
    if (effectivePonId === 'unassigned') return [];
    if (effectivePonId === 'all') {
      return overview.ponSummaries.flatMap((ps) =>
        ps.areas.map((a) => ({ ...a, ponName: ps.pon.name }))
      );
    }
    return (activePonSummary?.areas || []).map((a) => ({
      ...a,
      ponName: activePonSummary?.pon.name || '',
    }));
  }, [activePonSummary, effectivePonId, overview.ponSummaries]);

  // Compute manual optical signal state from saved power values

  const allTjSummaries = useMemo(
    () =>
      summarizePonTjs({
        pons,
        areas,
        tjBoxes,
        customers,
        referenceDate,
      }),
    [areas, customers, pons, referenceDate, tjBoxes]
  );

  const visibleTjSummaries = useMemo(() => {
    if (effectivePonId === 'unassigned') return [];
    const base =
      effectivePonId === 'all'
        ? allTjSummaries
        : allTjSummaries.filter((t) => t.ponId === effectivePonId);
    if (selectedAreaName === 'all') return base;
    if (selectedAreaName === '__none__') return base.filter((t) => !t.area?.trim());
    const normArea = selectedAreaName.trim().toLowerCase();
    return base.filter((t) => (t.area || '').trim().toLowerCase() === normArea);
  }, [allTjSummaries, effectivePonId, selectedAreaName]);

  const allAreaOptions = useMemo(
    () =>
      collectUniqueAreaOptions({
        areas,
        tjBoxes,
        customers,
        pons,
        ponId: effectivePonId,
      }),
    [areas, customers, effectivePonId, pons, tjBoxes]
  );

  const ponTjDropdownOptions = useMemo(
    () =>
      collectUniqueTjOptions({
        tjBoxes,
        customers,
        areas,
        pons,
        ponId: effectivePonId,
      }),
    [areas, customers, effectivePonId, pons, tjBoxes]
  );

  const tjSummariesByPonId = useMemo(() => {
    const m = new Map<string, typeof allTjSummaries>();
    for (const item of visibleTjSummaries) {
      const list = m.get(item.ponId) || [];
      list.push(item);
      m.set(item.ponId, list);
    }
    return m;
  }, [visibleTjSummaries]);

  function getTjOpticalStats(_ponId: string, _tjName: string, fallbackPower?: number | null) {
    if (fallbackPower !== null && fallbackPower !== undefined && Number.isFinite(fallbackPower)) {
      return {
        dbm: fallbackPower,
        avgDbm: fallbackPower,
        level:
          fallbackPower > -8
            ? ('high' as const)
            : fallbackPower >= -24.9
              ? ('good' as const)
              : fallbackPower >= -27.9
                ? ('weak' as const)
                : ('critical' as const),
        label:
          fallbackPower > -8
            ? 'High'
            : fallbackPower >= -24.9
              ? 'Good'
              : fallbackPower >= -27.9
                ? 'Weak'
                : 'Critical',
        avgDist: null,
      };
    }
    return null;
  }

  const filteredCustomers = useMemo(
    () =>
      filterCustomersByPonAndArea({
        customers,
        pons,
        areas,
        tjBoxes,
        selectedPonId: effectivePonId,
        selectedAreaName,
        selectedTjLabel,
        searchQuery: search,
      }),
    [areas, customers, effectivePonId, pons, search, selectedAreaName, selectedTjLabel, tjBoxes]
  );

  const assignModalAreas = useMemo(
    () => (assignPonId ? getAreasForPon(areas, assignPonId) : []),
    [areas, assignPonId]
  );

  const assignModalTjs = useMemo(
    () => (assignPonId ? getTjsForPon(tjBoxes, assignPonId) : []),
    [assignPonId, tjBoxes]
  );

  const assignCandidateCustomers = useMemo(() => {
    const q = assignSearch.trim().toLowerCase();
    return customers.filter((c) => {
      if (!q) return true;
      const { ponName, tjLabel } = getCustomerLocationTagParts(c, pons, areas);
      return (
        c.custId.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.mobile.toLowerCase().includes(q) ||
        String(c.area || '').toLowerCase().includes(q) ||
        String(ponName || '').toLowerCase().includes(q) ||
        String(c.tjNumber || '').toLowerCase().includes(q) ||
        String(tjLabel || '').toLowerCase().includes(q)
      );
    });
  }, [areas, assignSearch, customers, pons]);

  function selectPon(id: PonSelection) {
    setSelectedPonId(id);
    setSelectedAreaName('all');
    setSelectedTjLabel('all');
  }

  function openCreateTjModal(presetPonId?: string, presetTjName?: string) {
    setEditingTj(null);
    setTjModalConfirmDelete(false);
    const defaultPon =
      presetPonId ||
      (effectivePonId !== 'all' && effectivePonId !== 'unassigned'
        ? effectivePonId
        : pons[0]?.id || '');
    setTjPonId(defaultPon);
    setTjName(presetTjName || '');
    setTjArea(selectedAreaName !== 'all' ? selectedAreaName : '');
    setTjParentId('');
    setTjParentPort('');
    setTjSplitterRatio('');
    setTjMeasuredPower('');
    setTjCoreColor('');
    setTjError(null);
    setTjModalOpen(true);
  }

  function openEditTjModal(tj: PonTjBox) {
    setEditingTj(tj);
    setTjModalConfirmDelete(false);
    setTjPonId(tj.ponId);
    setTjName(tj.name);
    setTjArea(tj.area || '');
    setTjParentId(tj.parentTjId || '');
    setTjParentPort(
      tj.parentSplitterPort !== undefined &&
        tj.parentSplitterPort !== null &&
        Number.isInteger(tj.parentSplitterPort)
        ? String(tj.parentSplitterPort)
        : ''
    );
    setTjSplitterRatio(tj.splitterRatio || '');
    setTjMeasuredPower(
      tj.measuredPowerDbm !== undefined && tj.measuredPowerDbm !== null
        ? String(tj.measuredPowerDbm)
        : ''
    );
    setTjCoreColor(tj.coreColor || '');
    setTjError(null);
    setTjModalOpen(true);
  }

  async function handleSaveTjBox(e: React.FormEvent) {
    e.preventDefault();
    setTjError(null);
    if (!tjPonId) {
      setTjError('Please select which PON this TJ belongs to.');
      return;
    }
    const formatted = formatTjLabel(tjName);
    if (!formatted) {
      setTjError('TJ name/number is required (e.g. TJ-01).');
      return;
    }
    const parsedPower = tjMeasuredPower.trim() ? Number(tjMeasuredPower.trim()) : Number.NaN;
    const validPower =
      Number.isFinite(parsedPower) && parsedPower >= -60 && parsedPower <= 15
        ? Number(parsedPower.toFixed(2))
        : null;
    const parsedParentPort = tjParentPort.trim() ? Number(tjParentPort.trim()) : Number.NaN;
    const validParentPort =
      Number.isInteger(parsedParentPort) && parsedParentPort >= 1 && parsedParentPort <= 32
        ? parsedParentPort
        : null;

    setTjSaving(true);
    try {
      if (editingTj && onUpdateTjBox) {
        await onUpdateTjBox(editingTj.id, {
          ponId: tjPonId,
          name: formatted,
          area: tjArea.trim(),
          parentTjId: tjParentId.trim() || null,
          parentSplitterPort: validParentPort,
          splitterRatio: tjSplitterRatio.trim() || null,
          measuredPowerDbm: validPower,
          coreColor: tjCoreColor.trim() || null,
        });
      } else if (onCreateTjBox) {
        await onCreateTjBox({
          ponId: tjPonId,
          name: formatted,
          area: tjArea.trim(),
          ...(tjParentId.trim() ? { parentTjId: tjParentId.trim() } : {}),
          ...(validParentPort !== null ? { parentSplitterPort: validParentPort } : {}),
          ...(tjSplitterRatio.trim() ? { splitterRatio: tjSplitterRatio.trim() } : {}),
          ...(validPower !== null ? { measuredPowerDbm: validPower } : {}),
          ...(tjCoreColor.trim() ? { coreColor: tjCoreColor.trim() } : {}),
        });
      }
      setTjModalOpen(false);
    } catch (err) {
      setTjError(err instanceof Error ? err.message : 'Failed to save TJ Box.');
    } finally {
      setTjSaving(false);
    }
  }

  function openCreatePonModal() {
    setEditingPon(null);
    const nextNum = pons.length + 1;
    setPonName(`PON-${nextNum}`);
    setPonDesc('');
    setPonSplitterRatio('');
    setPonPower('');
    setPonCoreColor('');
    setPonError(null);
    setPonModalOpen(true);
  }

  function openEditPonModal(pon: PonGroup) {
    setEditingPon(pon);
    setPonName(pon.name);
    setPonDesc(pon.description || '');
    setPonSplitterRatio(pon.splitterRatio || '');
    setPonPower(
      pon.measuredPowerDbm !== undefined && pon.measuredPowerDbm !== null
        ? String(pon.measuredPowerDbm)
        : ''
    );
    setPonCoreColor(pon.coreColor || '');
    setPonError(null);
    setPonModalOpen(true);
  }

  async function handleSavePon(e: React.FormEvent) {
    e.preventDefault();
    setPonError(null);
    const trimmed = ponName.trim();
    if (!trimmed) {
      setPonError('PON name is required.');
      return;
    }
    const parsedPower = ponPower.trim() ? Number(ponPower.trim()) : Number.NaN;
    const validPower =
      Number.isFinite(parsedPower) && parsedPower >= -60 && parsedPower <= 15
        ? Number(parsedPower.toFixed(2))
        : null;
    setPonSaving(true);
    try {
      if (editingPon) {
        await onUpdatePon(editingPon.id, {
          name: trimmed,
          description: ponDesc.trim(),
          splitterRatio: ponSplitterRatio.trim() || null,
          measuredPowerDbm: validPower,
          coreColor: ponCoreColor.trim() || null,
        });
      } else {
        await onCreatePon({
          name: trimmed,
          description: ponDesc.trim(),
          ...(ponSplitterRatio.trim() ? { splitterRatio: ponSplitterRatio.trim() } : {}),
          ...(validPower !== null ? { measuredPowerDbm: validPower } : {}),
          ...(ponCoreColor.trim() ? { coreColor: ponCoreColor.trim() } : {}),
        });
      }
      setPonModalOpen(false);
    } catch (err) {
      setPonError(err instanceof Error ? err.message : 'Failed to save PON.');
    } finally {
      setPonSaving(false);
    }
  }

  function openCreateAreaModal(presetPonId?: string) {
    setEditingArea(null);
    const defaultPon =
      presetPonId ||
      (effectivePonId !== 'all' && effectivePonId !== 'unassigned'
        ? effectivePonId
        : pons[0]?.id || '');
    setAreaPonId(defaultPon);
    setAreaName('');
    setAreaError(null);
    setAreaModalOpen(true);
  }

  function openEditAreaModal(area: PonArea) {
    setEditingArea(area);
    setAreaPonId(area.ponId);
    setAreaName(area.name);
    setAreaError(null);
    setAreaModalOpen(true);
  }

  async function handleSaveArea(e: React.FormEvent) {
    e.preventDefault();
    setAreaError(null);
    if (!areaPonId) {
      setAreaError('Please select a PON first.');
      return;
    }
    const trimmed = areaName.trim();
    if (!trimmed) {
      setAreaError('Area name is required.');
      return;
    }
    setAreaSaving(true);
    try {
      if (editingArea) {
        await onUpdateArea(editingArea.id, {
          ponId: areaPonId,
          name: trimmed,
        });
      } else {
        await onCreateArea({
          ponId: areaPonId,
          name: trimmed,
        });
      }
      setAreaModalOpen(false);
    } catch (err) {
      setAreaError(err instanceof Error ? err.message : 'Failed to save Area.');
    } finally {
      setAreaSaving(false);
    }
  }

  function openAssignModal(presetCustomerIds?: string[]) {
    const singleCustomer =
      presetCustomerIds?.length === 1
        ? customers.find((c) => c.id === presetCustomerIds[0]) || null
        : null;
    const singleResolvedPon = singleCustomer
      ? resolveCustomerPonId(singleCustomer, pons, areas, tjBoxes) || ''
      : '';

    const defaultPon = singleCustomer
      ? singleResolvedPon
      : effectivePonId !== 'all' && effectivePonId !== 'unassigned'
        ? effectivePonId
        : pons[0]?.id || '';
    const ponTjs = defaultPon ? getTjsForPon(tjBoxes, defaultPon) : [];
    const presetTj =
      singleCustomer?.tjNumber ||
      (selectedTjLabel !== 'all' ? selectedTjLabel : '');
    const presetTjNorm = (formatTjLabel(presetTj) || presetTj).toLowerCase();
    const matchedSavedTj = presetTjNorm
      ? ponTjs.find((t) => t.name.toLowerCase() === presetTjNorm)
      : undefined;

    const nextArea = singleCustomer
      ? singleCustomer.area || ''
      : matchedSavedTj?.area || (selectedAreaName !== 'all' ? selectedAreaName : '');
    const ponAreas = defaultPon ? getAreasForPon(areas, defaultPon) : [];
    const matchesKnownArea =
      !nextArea ||
      ponAreas.some((a) => a.name.trim().toLowerCase() === nextArea.trim().toLowerCase());

    setAssignPonId(defaultPon);
    setAssignAreaName(nextArea);
    setAssignTjNumber(matchedSavedTj ? matchedSavedTj.name : presetTj);
    setAssignSplitterPort(
      singleCustomer?.splitterPort !== undefined &&
        singleCustomer?.splitterPort !== null &&
        Number.isInteger(singleCustomer.splitterPort)
        ? String(singleCustomer.splitterPort)
        : ''
    );
    setAssignCustomTjMode(
      Boolean(presetTj) && ponTjs.length > 0 && !matchedSavedTj
    );
    setAssignOltToTj(
      singleCustomer?.oltToTjMeters !== undefined && singleCustomer?.oltToTjMeters !== null
        ? String(singleCustomer.oltToTjMeters)
        : matchedSavedTj?.oltToTjMeters !== undefined && matchedSavedTj?.oltToTjMeters !== null
          ? String(matchedSavedTj.oltToTjMeters)
          : ''
    );
    setAssignTjDistance(
      singleCustomer?.tjDistanceMeters !== undefined && singleCustomer?.tjDistanceMeters !== null
        ? String(singleCustomer.tjDistanceMeters)
        : ''
    );
    setAssignClearTj(false);
    setAssignCustomAreaMode(Boolean(nextArea) && ponAreas.length > 0 && !matchesKnownArea);
    setAssignSearch('');
    setAssignSelectedIds(new Set(presetCustomerIds || []));
    setAssignError(null);
    setAssignModalOpen(true);
  }

  function toggleAssignCustomer(id: string) {
    setAssignSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  async function handleSaveAssign(e: React.FormEvent) {
    e.preventDefault();
    setAssignError(null);
    if (assignSelectedIds.size === 0) {
      setAssignError('Select at least one customer.');
      return;
    }
    const isUnassign = !assignPonId.trim();
    const isSingle = assignSelectedIds.size === 1;
    const trimmedTj = assignTjNumber.trim();
    const shouldIncludeTj = isUnassign || isSingle || Boolean(trimmedTj) || assignClearTj;
    const trimmedOltToTj = assignOltToTj.trim();
    const parsedOltToTj = trimmedOltToTj ? Number(trimmedOltToTj) : Number.NaN;
    const trimmedTjDist = assignTjDistance.trim();
    const parsedTjDist = trimmedTjDist ? Number(trimmedTjDist) : Number.NaN;
    const parsedPort = assignSplitterPort.trim() ? Number(assignSplitterPort.trim()) : Number.NaN;
    const validPort =
      Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 32 ? parsedPort : null;
    setAssignSaving(true);
    try {
      if (isUnassign) {
        await onAssignCustomers({
          customerIds: Array.from(assignSelectedIds),
          ponId: '',
          unassign: true,
          area: '',
          tjNumber: '',
          splitterPort: null,
        });
      } else {
        await onAssignCustomers({
          customerIds: Array.from(assignSelectedIds),
          ponId: assignPonId,
          area: assignAreaName.trim(),
          ...(shouldIncludeTj ? { tjNumber: assignClearTj ? '' : trimmedTj } : {}),
          splitterPort: assignClearTj ? null : validPort,
          ...(Number.isFinite(parsedOltToTj) && parsedOltToTj >= 0
            ? { oltToTjMeters: Math.round(parsedOltToTj) }
            : {}),
          ...(Number.isFinite(parsedTjDist) && parsedTjDist >= 0
            ? { tjDistanceMeters: Math.round(parsedTjDist) }
            : {}),
        });
      }
      setAssignModalOpen(false);
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Failed to assign customers.');
    } finally {
      setAssignSaving(false);
    }
  }

  async function handleRemoveSelectedFromPon() {
    setAssignError(null);
    if (assignSelectedIds.size === 0) {
      setAssignError('Select at least one customer.');
      return;
    }
    setAssignSaving(true);
    try {
      await onAssignCustomers({
        customerIds: Array.from(assignSelectedIds),
        ponId: '',
        unassign: true,
        area: '',
        tjNumber: '',
        splitterPort: null,
      });
      setAssignModalOpen(false);
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Failed to remove customers from PON.');
    } finally {
      setAssignSaving(false);
    }
  }

  async function handleRemoveCustomerFromPon(customerId: string) {
    setRemovingPonCustomerId(customerId);
    try {
      await onAssignCustomers({
        customerIds: [customerId],
        ponId: '',
        unassign: true,
        area: '',
        tjNumber: '',
        splitterPort: null,
      });
    } finally {
      setRemovingPonCustomerId((prev) => (prev === customerId ? null : prev));
    }
  }

  async function handleConfirmDeleteCustomer(customerId: string) {
    if (!onDeleteCustomer) return;
    setDeletingCustomerId(customerId);
    try {
      await onDeleteCustomer(customerId);
      setConfirmDeleteCustomerId(null);
    } finally {
      setDeletingCustomerId((prev) => (prev === customerId ? null : prev));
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

  if (loading && pons.length === 0) {
    return (
      <div className="glass-panel rounded-2xl p-8 text-center text-sm font-semibold text-slate-600 dark:text-slate-300">
        Loading PON & Area groups...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Banner & Primary Actions */}
      <section className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 sm:gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="flex h-10 w-10 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
            <Network className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
              PON &amp; TJ Area Division (কোন PON-এ কোন TJ)
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-0.5">
              <span className="font-mono-num font-bold text-slate-800 dark:text-slate-200">
                {pons.length}
              </span>{' '}
              PONs ·{' '}
              <span className="font-mono-num font-bold text-sky-700 dark:text-sky-400">
                {allTjSummaries.length}
              </span>{' '}
              TJs ·{' '}
              <span className="font-mono-num font-bold text-emerald-700 dark:text-emerald-400">
                {overview.totalAssignedCount}
              </span>{' '}
              Assigned ·{' '}
              <span className="font-mono-num font-bold text-amber-700 dark:text-amber-400">
                {overview.unassignedCount}
              </span>{' '}
              Unassigned
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onOpenDiagram && (
            <button
              type="button"
              onClick={onOpenDiagram}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 px-3.5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm whitespace-nowrap"
            >
              <Network className="h-4 w-4" />
              Visual Diagram
            </button>
          )}

          {onCreateTjBox && (
            <button
              type="button"
              onClick={() => openCreateTjModal()}
              disabled={pons.length === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 px-3.5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm whitespace-nowrap"
            >
              <GitBranch className="h-4 w-4" />
              {activePonSummary ? `Add TJ to ${activePonSummary.pon.name}` : 'Add TJ Box'}
            </button>
          )}

          <button
            type="button"
            onClick={() => openCreateAreaModal()}
            disabled={pons.length === 0}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 px-3.5 py-2.5 text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap"
          >
            <FolderPlus className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            Create Area
          </button>

          <button
            type="button"
            onClick={openCreatePonModal}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            Create PON
          </button>
        </div>
      </section>

      {/* PON Cards Selector Grid */}
      <section aria-label="PON groups" className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2.5 sm:gap-3.5">
        {/* All PONs Card */}
        <button
          type="button"
          onClick={() => selectPon('all')}
          aria-pressed={effectivePonId === 'all'}
          className={`glass-panel rounded-2xl p-3 sm:p-4 text-left transition-all duration-150 flex flex-col justify-between min-w-0 ${
            effectivePonId === 'all'
              ? 'ring-2 ring-emerald-500/90 bg-emerald-500/[0.06]'
              : 'hover:-translate-y-0.5'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white truncate">
                All PONs
              </p>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                সকল PON ও গ্রাহক
              </p>
            </div>
            <span className="font-mono-num text-base sm:text-lg font-extrabold text-emerald-700 dark:text-emerald-400 shrink-0">
              {customers.length}
            </span>
          </div>
          <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 mt-2.5 sm:mt-3 font-mono-num truncate">
            {pons.length} PONs · {allTjSummaries.length} TJs · {overview.totalAreasCount} Areas
          </p>
        </button>

        {/* Individual PON Cards */}
        {overview.ponSummaries.map((summary) => {
          const { pon } = summary;
          const isSelected = effectivePonId === pon.id;
          const ponTjList = tjSummariesByPonId.get(pon.id) || [];
          return (
            <div
              key={pon.id}
              className={`glass-panel rounded-2xl p-3 sm:p-4 transition-all duration-150 flex flex-col justify-between min-w-0 ${
                isSelected ? 'ring-2 ring-emerald-500/90 bg-emerald-500/[0.06]' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => selectPon(pon.id)}
                  aria-label={`Filter by ${pon.name}`}
                  aria-pressed={isSelected}
                  className="min-w-0 text-left flex-1 focus:outline-none"
                >
                  <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white truncate">
                    {pon.name}
                    {pon.splitterRatio ? ` (${pon.splitterRatio})` : ''}
                  </p>
                  <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {pon.description || `${ponTjList.length} TJs`}
                  </p>
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditPonModal(pon)}
                    aria-label={`Edit ${pon.name}`}
                    className="flex h-6 w-6 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-slate-200/80 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Edit3 className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
                  </button>
                  {confirmDeletePonId === pon.id ? (
                    <button
                      type="button"
                      onClick={async () => {
                        await onDeletePon(pon.id);
                        setConfirmDeletePonId(null);
                      }}
                      aria-label={`Confirm delete ${pon.name}`}
                      className="rounded-lg bg-rose-600 hover:bg-rose-700 px-1.5 sm:px-2 py-1 text-[10px] sm:text-[11px] font-bold text-white whitespace-nowrap"
                    >
                      Confirm
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeletePonId(pon.id)}
                      aria-label={`Delete ${pon.name}`}
                      className="flex h-6 w-6 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                    >
                      <Trash2 className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {ponTjList.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {ponTjList.slice(0, 3).map((t) => (
                    <span
                      key={t.id}
                      className="rounded-md bg-sky-500/12 px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-sky-700 dark:text-sky-300"
                    >
                      {t.name}
                    </span>
                  ))}
                  {ponTjList.length > 3 && (
                    <span className="rounded-md bg-slate-500/10 px-1.5 py-0.5 font-mono-num text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                      +{ponTjList.length - 3}
                    </span>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => selectPon(pon.id)}
                className="mt-2.5 sm:mt-3 pt-2 sm:pt-2.5 border-t border-slate-200/60 dark:border-slate-800/80 flex items-center justify-between gap-1.5 text-left w-full"
              >
                <span className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 font-mono-num truncate">
                  {summary.customerCount} Users · {ponTjList.length} TJs
                </span>
                <span
                  className={`font-mono-num text-[11px] sm:text-xs font-bold whitespace-nowrap ${
                    summary.totalDue > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {summary.totalDue > 0
                    ? `Due ${formatTaka(summary.totalDue)}`
                    : formatTaka(summary.totalBill)}
                </span>
              </button>
            </div>
          );
        })}

        {/* Unassigned Customers Card */}
        <button
          type="button"
          onClick={() => selectPon('unassigned')}
          aria-pressed={effectivePonId === 'unassigned'}
          className={`glass-panel rounded-2xl p-3 sm:p-4 text-left transition-all duration-150 flex flex-col justify-between min-w-0 ${
            effectivePonId === 'unassigned'
              ? 'ring-2 ring-amber-500/90 bg-amber-500/[0.06]'
              : 'hover:-translate-y-0.5'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white truncate">
                Unassigned
              </p>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                গ্রুপ ছাড়া গ্রাহক
              </p>
            </div>
            <span className="font-mono-num text-base sm:text-lg font-extrabold text-amber-700 dark:text-amber-400 shrink-0">
              {overview.unassignedCount}
            </span>
          </div>
          <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 mt-2.5 sm:mt-3 font-mono-num truncate">
            Due {formatTaka(overview.unassignedDue)}
          </p>
        </button>
      </section>

      {/* TJs Inside Each PON (Primary Area / Distribution Division) */}
      {effectivePonId !== 'unassigned' && (
        <section className="glass-panel rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <GitBranch className="h-4.5 w-4.5 text-sky-600 dark:text-sky-400 shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  {activePonSummary
                    ? `TJs inside ${activePonSummary.pon.name} (${visibleTjSummaries.length})`
                    : `TJs by PON · কোন PON-এ কোন TJ আছে (${allTjSummaries.length})`}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  প্রতিটি PON-এর ভেতর আপনার TJ বক্সগুলো তৈরি ও এরিয়া ভাগ করুন — TJ ক্লিক করলে গ্রাহক ফিল্টার হবে
                </p>
              </div>
            </div>

            {onCreateTjBox && (
              <button
                type="button"
                onClick={() =>
                  openCreateTjModal(
                    effectivePonId !== 'all' ? effectivePonId : undefined
                  )
                }
                disabled={pons.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 disabled:opacity-50 px-3 py-1.5 text-xs font-bold text-sky-800 dark:text-sky-300 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                {activePonSummary ? `Add TJ to ${activePonSummary.pon.name}` : 'Add TJ Box'}
              </button>
            )}
          </div>

            {allAreaOptions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mr-1">
                  Area Filter:
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedAreaName('all')}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                    selectedAreaName === 'all'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white/75 dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  All Areas ({allAreaOptions.length})
                </button>
                {allAreaOptions.map((ar) => {
                  const active = selectedAreaName.toLowerCase() === ar.toLowerCase();
                  return (
                    <button
                      key={ar}
                      type="button"
                      onClick={() => setSelectedAreaName(active ? 'all' : ar)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                        active
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white/75 dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-emerald-500/40'
                      }`}
                    >
                      {ar}
                    </button>
                  );
                })}
              </div>
            )}

            {visibleTjSummaries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-sky-300/80 dark:border-sky-800/70 p-5 text-center">
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                {activePonSummary
                  ? `${activePonSummary.pon.name}-এর ভেতরে এখনো কোনো TJ বক্স যোগ করা হয়নি।`
                  : 'এখনো কোনো PON-এর ভেতরে TJ বক্স যোগ করা হয়নি।'}
              </p>
              {onCreateTjBox && (
                <button
                  type="button"
                  onClick={() =>
                    openCreateTjModal(
                      effectivePonId !== 'all' ? effectivePonId : undefined
                    )
                  }
                  disabled={pons.length === 0}
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 px-3.5 py-2 text-xs font-bold text-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {activePonSummary ? `Add First TJ to ${activePonSummary.pon.name}` : 'Add First TJ Box'}
                </button>
              )}
            </div>
          ) : effectivePonId === 'all' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {pons.map((pon) => {
                const ponTjs = tjSummariesByPonId.get(pon.id) || [];
                return (
                  <div
                    key={pon.id}
                    className="rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-white/55 dark:bg-slate-900/45 p-3 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => selectPon(pon.id)}
                        className="text-xs font-extrabold text-slate-900 dark:text-white hover:text-emerald-700 dark:hover:text-emerald-300 text-left"
                      >
                        {pon.name}
                        {pon.description ? (
                          <span className="font-normal text-slate-500 dark:text-slate-400 ml-1.5">
                            · {pon.description}
                          </span>
                        ) : null}
                      </button>
                      {onCreateTjBox && (
                        <button
                          type="button"
                          onClick={() => openCreateTjModal(pon.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-500/12 hover:bg-sky-500/20 px-2 py-1 text-[11px] font-bold text-sky-700 dark:text-sky-300 shrink-0"
                        >
                          <Plus className="h-3 w-3" />
                          Add TJ
                        </button>
                      )}
                    </div>

                    {ponTjs.length === 0 ? (
                      <p className="text-[11px] text-slate-400 dark:text-slate-500">
                        No TJs inside {pon.name} yet
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {ponTjs.map((t) => {
                          const pStat = getTjOpticalStats(
                            t.ponId,
                            t.name,
                            t.savedRecord?.measuredPowerDbm
                          );
                          return (
                            <div
                              key={t.id}
                              className="inline-flex items-center rounded-lg border border-sky-500/30 bg-sky-500/[0.08] text-xs"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedPonId(pon.id);
                                  setSelectedTjLabel(t.name);
                                }}
                                className="px-2.5 py-1.5 text-left flex items-center gap-1.5"
                              >
                                <span className="font-mono-num font-extrabold text-sky-800 dark:text-sky-200">
                                  {t.name}
                                  {t.savedRecord?.splitterRatio
                                    ? ` (${t.savedRecord.splitterRatio})`
                                    : ''}
                                </span>
                                {t.area && (
                                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                                    ({t.area})
                                  </span>
                                )}
                                {pStat?.dbm !== null && pStat?.dbm !== undefined && (
                                  <span
                                    className={`font-mono-num text-[10px] font-bold px-1.5 py-0.2 rounded ${
                                      pStat.level === 'good'
                                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                        : pStat.level === 'weak'
                                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                          : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                    }`}
                                  >
                                    {formatDbm(pStat.dbm)}
                                  </span>
                                )}
                                <span className="font-mono-num text-[10px] font-bold text-slate-500 dark:text-slate-400">
                                  [{t.customerCount}]
                                </span>
                              </button>
                              {t.savedRecord && onUpdateTjBox && (
                                <button
                                  type="button"
                                  onClick={() => openEditTjModal(t.savedRecord!)}
                                  aria-label={`Edit ${t.name}`}
                                  className="px-1.5 py-1 text-slate-500 hover:text-slate-800 dark:hover:text-white"
                                >
                                  <Edit3 className="h-3 w-3" />
                                </button>
                              )}
                              {t.savedRecord &&
                                onDeleteTjBox &&
                                (confirmDeleteTjId === t.id ? (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await onDeleteTjBox(t.savedRecord!.id);
                                      setConfirmDeleteTjId(null);
                                    }}
                                    aria-label={`Confirm delete ${t.name}`}
                                    className="mr-1 rounded-md bg-rose-600 hover:bg-rose-700 px-1.5 py-0.5 text-[10px] font-bold text-white"
                                  >
                                    Del
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteTjId(t.id)}
                                    aria-label={`Delete ${t.name}`}
                                    className="px-1.5 py-1 text-rose-500 hover:text-rose-700 dark:text-rose-400"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                ))}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedTjLabel('all')}
                  className={`rounded-xl px-3.5 py-2 text-xs font-bold transition-colors whitespace-nowrap ${
                    selectedTjLabel === 'all'
                      ? 'bg-sky-600 text-white shadow-xs'
                      : 'bg-white/75 dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-sky-500/40'
                  }`}
                >
                  All TJs in {activePonSummary?.pon.name}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {visibleTjSummaries.map((item) => {
                  const isTjActive =
                    selectedTjLabel.toLowerCase() === item.name.trim().toLowerCase();
                  const pStat = getTjOpticalStats(
                    item.ponId,
                    item.name,
                    item.savedRecord?.measuredPowerDbm
                  );
                  const powerBadgeClass =
                    pStat?.level === 'good'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                      : pStat?.level === 'weak'
                        ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35'
                        : pStat?.level === 'critical' || pStat?.level === 'high'
                          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35'
                          : 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-300/60 dark:border-slate-700';
                  const oltDistVal = pStat?.avgDist ?? item.oltToTjMeters;
                  return (
                    <div
                      key={item.id}
                      className={`rounded-xl border p-3 transition-all flex flex-col justify-between gap-2 ${
                        isTjActive
                          ? 'border-sky-600 bg-sky-500/12 ring-2 ring-sky-500/70'
                          : 'border-slate-200/80 dark:border-slate-700 bg-white/75 dark:bg-slate-900/45 hover:border-sky-500/45'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedTjLabel(isTjActive ? 'all' : item.name)}
                          className="text-left min-w-0 flex-1 space-y-1"
                        >
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-mono-num text-sm font-extrabold text-sky-800 dark:text-sky-200">
                              {item.name}
                              {item.savedRecord?.splitterRatio
                                ? ` (${item.savedRecord.splitterRatio})`
                                : ''}
                            </p>
                            {pStat && pStat.dbm !== null && (
                              <span
                                className={`rounded-md border px-1.5 py-0.2 font-mono-num text-[10px] font-extrabold ${powerBadgeClass}`}
                              >
                                {formatDbm(pStat.dbm)} · {pStat.label}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                            {item.area || 'Area not tagged'}
                          </p>
                          <p className="font-mono-num text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                            {oltDistVal !== null
                              ? `OLT → TJ: ${formatDistanceMeters(oltDistVal)}`
                              : 'Distance not set'}
                          </p>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          {item.savedRecord && onUpdateTjBox ? (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditTjModal(item.savedRecord!)}
                                aria-label={`Edit TJ ${item.name}`}
                                className="flex h-6 w-6 items-center justify-center rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400"
                              >
                                <Edit3 className="h-3 w-3" />
                              </button>
                              {onDeleteTjBox &&
                                (confirmDeleteTjId === item.id ? (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await onDeleteTjBox(item.savedRecord!.id);
                                      setConfirmDeleteTjId(null);
                                      if (isTjActive) setSelectedTjLabel('all');
                                    }}
                                    aria-label={`Confirm delete TJ ${item.name}`}
                                    className="rounded-md bg-rose-600 hover:bg-rose-700 px-1.5 py-0.5 text-[10px] font-bold text-white"
                                  >
                                    Del
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteTjId(item.id)}
                                    aria-label={`Delete TJ ${item.name}`}
                                    className="flex h-6 w-6 items-center justify-center rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-500 dark:text-rose-400"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                ))}
                            </>
                          ) : onCreateTjBox ? (
                            <button
                              type="button"
                              onClick={() => openCreateTjModal(item.ponId, item.name)}
                              className="rounded-md bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300"
                            >
                              Save TJ
                            </button>
                          ) : null}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setSelectedTjLabel(isTjActive ? 'all' : item.name)}
                        className="pt-2 border-t border-slate-200/60 dark:border-slate-800/80 flex items-center justify-between text-[11px] font-mono-num"
                      >
                        <span className="font-semibold text-slate-600 dark:text-slate-300">
                          {item.customerCount} Users
                        </span>
                        <span
                          className={
                            item.totalDue > 0
                              ? 'font-bold text-rose-600 dark:text-rose-400'
                              : 'font-bold text-emerald-700 dark:text-emerald-400'
                          }
                        >
                          {item.totalDue > 0 ? `Due ${formatTaka(item.totalDue)}` : 'All Clear'}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Optional Areas Management Panel */}
      {effectivePonId !== 'unassigned' && (
        <section className="glass-panel rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <MapPin className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                {activePonSummary
                  ? `Optional Area Labels in ${activePonSummary.pon.name} (${visibleAreas.length})`
                  : `Optional Area Labels (${visibleAreas.length})`}
              </h3>
            </div>
            <button
              type="button"
              onClick={() =>
                openCreateAreaModal(
                  effectivePonId !== 'all' ? effectivePonId : undefined
                )
              }
              disabled={pons.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-50 px-3 py-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              {activePonSummary ? `Add Area to ${activePonSummary.pon.name}` : 'Add Area'}
            </button>
          </div>

          {visibleAreas.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300/80 dark:border-slate-700/80 p-5 text-center">
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                {activePonSummary
                  ? `${activePonSummary.pon.name}-এ এখনো কোনো Area যোগ করা হয়নি।`
                  : 'এখনো কোনো Area তৈরি করা হয়নি।'}
              </p>
              <button
                type="button"
                onClick={() =>
                  openCreateAreaModal(
                    effectivePonId !== 'all' ? effectivePonId : undefined
                  )
                }
                disabled={pons.length === 0}
                className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                Create First Area
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedAreaName('all')}
                className={`rounded-xl px-3.5 py-2 text-xs font-bold transition-colors whitespace-nowrap ${
                  selectedAreaName === 'all'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-white/75 dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-emerald-500/40'
                }`}
              >
                All Areas
              </button>

              {visibleAreas.map((item) => {
                const isAreaActive =
                  selectedAreaName.toLowerCase() === item.area.name.trim().toLowerCase();
                return (
                  <div
                    key={item.area.id}
                    className={`inline-flex items-center rounded-xl border transition-colors ${
                      isAreaActive
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-slate-200/80 dark:border-slate-700 bg-white/75 dark:bg-slate-800/75 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedAreaName(isAreaActive ? 'all' : item.area.name)
                      }
                      className="px-3 py-2 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <span>{item.area.name}</span>
                      {effectivePonId === 'all' && (
                        <span
                          className={`text-[11px] font-medium ${
                            isAreaActive ? 'text-emerald-100' : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          · {item.ponName}
                        </span>
                      )}
                      <span
                        className={`font-mono-num text-[11px] ${
                          isAreaActive
                            ? 'text-emerald-100'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        ({item.customerCount})
                      </span>
                    </button>

                    <div className="flex items-center pr-1.5 gap-0.5">
                      <button
                        type="button"
                        onClick={() => openEditAreaModal(item.area)}
                        aria-label={`Edit area ${item.area.name}`}
                        className={`flex h-6 w-6 items-center justify-center rounded-lg transition-colors ${
                          isAreaActive
                            ? 'hover:bg-white/20 text-white'
                            : 'hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        <Edit3 className="h-3 w-3" />
                      </button>

                      {confirmDeleteAreaId === item.area.id ? (
                        <button
                          type="button"
                          onClick={async () => {
                            await onDeleteArea(item.area.id);
                            setConfirmDeleteAreaId(null);
                            if (isAreaActive) setSelectedAreaName('all');
                          }}
                          aria-label={`Confirm delete area ${item.area.name}`}
                          className="rounded-md bg-rose-600 hover:bg-rose-700 px-1.5 py-0.5 text-[10px] font-bold text-white"
                        >
                          Del
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteAreaId(item.area.id)}
                          aria-label={`Delete area ${item.area.name}`}
                          className={`flex h-6 w-6 items-center justify-center rounded-lg transition-colors ${
                            isAreaActive
                              ? 'hover:bg-white/20 text-white'
                              : 'hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-500 dark:text-rose-400'
                          }`}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Customers in Selected PON / Area */}
      <section className="glass-panel rounded-2xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-200/70 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
              {effectivePonId === 'all'
                ? 'All Customers'
                : effectivePonId === 'unassigned'
                  ? 'Unassigned Customers'
                  : `${activePonSummary?.pon.name || 'PON'} Customers`}
              {selectedTjLabel !== 'all' ? ` — ${selectedTjLabel}` : ''}
              {selectedAreaName !== 'all' ? ` — ${selectedAreaName}` : ''} (
              <span className="font-mono-num">{filteredCustomers.length}</span>)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              গ্রাহকদের PON, Area ও TJ নম্বর অনুযায়ী তালিকা এবং দ্রুত ট্যাগ পরিবর্তন
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by PON"
              value={effectivePonId}
              onChange={(e) => selectPon(e.target.value)}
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
              aria-label="Filter by Area"
              value={selectedAreaName}
              onChange={(e) => setSelectedAreaName(e.target.value)}
              className="glass-input rounded-xl px-2.5 py-2 text-xs font-bold shrink-0"
            >
              <option value="all">All Areas ({allAreaOptions.length})</option>
              {allAreaOptions.map((ar) => (
                <option key={ar} value={ar}>
                  {ar}
                </option>
              ))}
              <option value="__none__">No Area Tagged</option>
            </select>

            <select
              aria-label="Filter by TJ Box"
              value={selectedTjLabel}
              onChange={(e) => setSelectedTjLabel(e.target.value)}
              className="glass-input rounded-xl px-2.5 py-2 text-xs font-bold shrink-0"
            >
              <option value="all">All TJs ({ponTjDropdownOptions.length})</option>
              {ponTjDropdownOptions.map((tj) => (
                <option key={tj} value={tj}>
                  {tj}
                </option>
              ))}
              <option value="__none__">No TJ Tagged</option>
            </select>

            <div className="relative flex-1 sm:flex-initial">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="search"
                aria-label="Search PON customers"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ID, Name, Mobile, Area, TJ..."
                className="glass-input w-full sm:w-52 rounded-xl pl-9 pr-3 py-2 text-xs sm:text-sm"
              />
            </div>

            <button
              type="button"
              onClick={() => openAssignModal()}
              disabled={customers.length === 0 || pons.length === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 px-3.5 py-2 text-xs font-bold text-white whitespace-nowrap shrink-0"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Tag / Assign
            </button>
          </div>
        </div>

        {/* Mobile Cards */}
        <div className="md:hidden divide-y divide-slate-200/70 dark:divide-slate-800/80">
          {filteredCustomers.length === 0 ? (
            <p className="py-10 px-4 text-center text-sm text-slate-500 dark:text-slate-400">
              No customers found in this PON / Area filter.
            </p>
          ) : (
            filteredCustomers.map((c) => {
              const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(c, pons, areas);
              const effective = getEffectiveCustomerStatus(c, referenceDate);
              const paid = isCustomerPaid(c, referenceDate);
              const due = getCustomerDueAmount(c);
              return (
                <div key={c.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                        {c.name}
                      </p>
                      {c.pppoeUsername && (
                        <p className="font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400 truncate mt-0.5">
                          {c.pppoeUsername}
                        </p>
                      )}
                      <p className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        ID: {c.custId} · {c.mobile} · {c.packageName}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                        <span
                          className={`font-semibold ${
                            ponName
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {ponName || 'Unassigned'}
                        </span>
                        {areaName ? ` · ${areaName}` : ''}
                        {tjLabel && (
                          <span className="font-mono-num font-bold text-sky-700 dark:text-sky-400">
                            {' '}
                            · {tjLabel}
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono-num text-sm font-extrabold text-slate-900 dark:text-white">
                        {formatTaka(c.netBill)}
                      </p>
                      <p
                        className={`font-mono-num text-[11px] font-bold ${
                          due > 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : paid
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {due > 0 ? `Due ${formatTaka(due)}` : effective}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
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
                      onClick={() => openAssignModal([c.id])}
                      aria-label={`Tag PON, Area, and TJ for ${c.name}`}
                      className="inline-flex items-center justify-center rounded-xl border border-slate-300/80 dark:border-slate-700 px-3 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap"
                    >
                      Tag / Move
                    </button>
                    {Boolean(ponName || areaName || tjLabel || c.ponId || c.area || c.tjNumber) && (
                      <button
                        type="button"
                        disabled={removingPonCustomerId === c.id}
                        onClick={() => void handleRemoveCustomerFromPon(c.id)}
                        aria-label={`Remove ${c.name} from PON`}
                        title="Remove from PON"
                        className="inline-flex items-center justify-center gap-1 rounded-xl border border-amber-300 dark:border-amber-700 px-2.5 py-2 text-xs font-bold text-amber-700 dark:text-amber-300 disabled:opacity-50 whitespace-nowrap"
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                        {removingPonCustomerId === c.id ? '...' : 'Remove'}
                      </button>
                    )}
                    {onDeleteCustomer &&
                      (confirmDeleteCustomerId === c.id ? (
                        <button
                          type="button"
                          disabled={deletingCustomerId === c.id}
                          onClick={() => void handleConfirmDeleteCustomer(c.id)}
                          aria-label={`Confirm delete ${c.name}`}
                          className="rounded-xl bg-rose-600 hover:bg-rose-700 px-2.5 py-2 text-xs font-bold text-white shrink-0 disabled:opacity-60"
                        >
                          {deletingCustomerId === c.id ? '...' : 'Confirm'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteCustomerId(c.id)}
                          aria-label={`Delete ${c.name}`}
                          title={`Delete ${c.name}`}
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      ))}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200/70 dark:border-slate-800 text-xs font-bold text-slate-500 dark:text-slate-400 bg-slate-900/[0.02] dark:bg-white/[0.02]">
                <th className="py-3.5 px-3">Cust ID</th>
                <th className="py-3.5 px-3">Customer · PPPoE ID</th>
                <th className="py-3.5 px-3">PON · Area · TJ</th>
                <th className="py-3.5 px-3">Mobile & Package</th>
                <th className="py-3.5 px-3 text-right">Net Bill</th>
                <th className="py-3.5 px-3 text-right">Due / Status</th>
                <th className="py-3.5 px-3">Exp Date</th>
                <th className="py-3.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/80 text-sm">
              {filteredCustomers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-500 dark:text-slate-400">
                    No customers found in this PON / Area filter.
                  </td>
                </tr>
              ) : (
                filteredCustomers.map((c) => {
                  const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(
                    c,
                    pons,
                    areas
                  );
                  const effective = getEffectiveCustomerStatus(c, referenceDate);
                  const paid = isCustomerPaid(c, referenceDate);
                  const due = getCustomerDueAmount(c);
                  return (
                    <tr
                      key={c.id}
                      className="hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.02]"
                    >
                      <td className="py-3.5 px-3 font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                        {c.custId}
                      </td>
                      <td className="py-3.5 px-3 max-w-[240px]">
                        <p className="font-bold text-slate-900 dark:text-white">{c.name}</p>
                        {c.pppoeUsername && (
                          <p className="font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400 mt-0.5 truncate">
                            {c.pppoeUsername}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-xs whitespace-nowrap">
                        <span
                          className={`font-bold ${
                            ponName
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {ponName || 'Unassigned'}
                        </span>
                        {areaName && (
                          <span className="text-slate-600 dark:text-slate-300">
                            {' '}
                            · {areaName}
                          </span>
                        )}
                        {tjLabel && (
                          <span className="font-mono-num font-bold text-sky-700 dark:text-sky-400">
                            {' '}
                            · {tjLabel}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-3">
                        <p className="font-mono-num text-xs text-slate-800 dark:text-slate-200">
                          {c.mobile}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {c.packageName}
                        </p>
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono-num text-xs font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                        {formatTaka(c.netBill)}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono-num text-xs font-bold whitespace-nowrap">
                        {due > 0 ? (
                          <span className="text-rose-600 dark:text-rose-400">
                            Due -{formatTaka(due)}
                          </span>
                        ) : paid ? (
                          <span className="text-emerald-700 dark:text-emerald-400">Paid</span>
                        ) : (
                          <span className="text-rose-600 dark:text-rose-400">{effective}</span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-xs text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {formatLongDate(c.expDate)}
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <a
                            href={`tel:${sanitizePhoneForTel(c.mobile)}`}
                            aria-label={`Call ${c.name}`}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Phone className="h-3.5 w-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => handleWhatsApp(c)}
                            aria-label={`WhatsApp ${c.name}`}
                            className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25"
                          >
                            <MessageCircle className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openAssignModal([c.id])}
                            aria-label={`Tag PON, Area, and TJ for ${c.name}`}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                          >
                            Tag / Move
                          </button>
                          {Boolean(ponName || areaName || tjLabel || c.ponId || c.area || c.tjNumber) && (
                            <button
                              type="button"
                              disabled={removingPonCustomerId === c.id}
                              onClick={() => void handleRemoveCustomerFromPon(c.id)}
                              aria-label={`Remove ${c.name} from PON`}
                              title="Remove from PON"
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-200 dark:border-amber-800/70 px-2 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-50 whitespace-nowrap"
                            >
                              <UserMinus className="h-3.5 w-3.5" />
                              {removingPonCustomerId === c.id ? '...' : 'Remove'}
                            </button>
                          )}
                          {onDeleteCustomer &&
                            (confirmDeleteCustomerId === c.id ? (
                              <button
                                type="button"
                                disabled={deletingCustomerId === c.id}
                                onClick={() => void handleConfirmDeleteCustomer(c.id)}
                                aria-label={`Confirm delete ${c.name}`}
                                className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2 py-1 text-[11px] font-bold text-white disabled:opacity-60"
                              >
                                {deletingCustomerId === c.id ? '...' : 'Confirm'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteCustomerId(c.id)}
                                aria-label={`Delete ${c.name}`}
                                title={`Delete ${c.name}`}
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            ))}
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

      {/* Create / Edit PON Modal */}
      {ponModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pon-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => setPonModalOpen(false)}
        >
          <div
            className="glass-panel w-full max-w-md rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-slate-800">
              <h2 id="pon-modal-title" className="text-base font-extrabold text-slate-900 dark:text-white">
                {editingPon ? `Edit ${editingPon.name}` : 'Create New PON'}
              </h2>
              <button
                type="button"
                onClick={() => setPonModalOpen(false)}
                aria-label="Close PON modal"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSavePon} className="p-5 space-y-4">
              <div>
                <label
                  htmlFor="pon-name-input"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  PON Name
                </label>
                <input
                  id="pon-name-input"
                  type="text"
                  value={ponName}
                  onChange={(e) => setPonName(e.target.value)}
                  required
                  placeholder="e.g. PON-5"
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="pon-desc-input"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Description / Note (Optional)
                </label>
                <input
                  id="pon-desc-input"
                  type="text"
                  value={ponDesc}
                  onChange={(e) => setPonDesc(e.target.value)}
                  placeholder="e.g. OLT Port 5 · Rupsha Bazar Line"
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="pon-splitter-ratio-select"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Splitter Ratio (Optional — creates output port nodes on diagram)
                </label>
                <select
                  id="pon-splitter-ratio-select"
                  value={ponSplitterRatio}
                  onChange={(e) => setPonSplitterRatio(e.target.value)}
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm font-semibold"
                >
                  <option value="">No Splitter on PON</option>
                  {['1:2', '1:4', '1:8', '1:16', '1:32'].map((ratio) => (
                    <option key={ratio} value={ratio}>
                      Splitter {ratio} ({ratio.split(':')[1]} Ports)
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="pon-power-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Manual Power (dBm)
                  </label>
                  <input
                    id="pon-power-input"
                    type="number"
                    step="0.01"
                    min={-60}
                    max={15}
                    value={ponPower}
                    onChange={(e) => setPonPower(e.target.value)}
                    placeholder="e.g. 4.50"
                    className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label
                    htmlFor="pon-core-color-select"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Feeder Core Color
                  </label>
                  <div className="flex items-center gap-2">
                    <span
                      className="h-6 w-6 rounded-md border border-slate-300 dark:border-slate-700 shrink-0"
                      style={{
                        backgroundColor:
                          resolveCoreColorInfo(ponCoreColor)?.hex || 'transparent',
                      }}
                    />
                    <select
                      id="pon-core-color-select"
                      value={ponCoreColor}
                      onChange={(e) => setPonCoreColor(e.target.value)}
                      className="glass-input w-full rounded-xl px-3 py-2.5 text-xs sm:text-sm"
                    >
                      <option value="">Default Auto</option>
                      {FIBER_CORE_COLORS.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.shortLabel} · {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {ponError && (
                <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {ponError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPonModalOpen(false)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={ponSaving}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-5 py-2 text-sm font-bold text-white"
                >
                  {ponSaving ? 'Saving...' : editingPon ? 'Save PON' : 'Create PON'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create / Edit TJ Box inside PON Modal */}
      {tjModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="tj-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => setTjModalOpen(false)}
        >
          <div
            className="glass-panel w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-slate-800">
              <h2 id="tj-modal-title" className="text-base font-extrabold text-slate-900 dark:text-white">
                {editingTj ? `Edit ${editingTj.name}` : 'Add TJ Box inside PON'}
              </h2>
              <button
                type="button"
                onClick={() => setTjModalOpen(false)}
                aria-label="Close TJ modal"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveTjBox} className="p-5 space-y-4">
              <div>
                <label
                  htmlFor="tj-pon-select"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Select PON (এই TJ কোন PON-এর ভেতর থাকবে)
                </label>
                <select
                  id="tj-pon-select"
                  value={tjPonId}
                  onChange={(e) => {
                    setTjPonId(e.target.value);
                    setTjParentId('');
                    setTjParentPort('');
                  }}
                  required
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                >
                  <option value="">-- Choose PON --</option>
                  {pons.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="tj-name-input"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  TJ Number / Box Name
                </label>
                <input
                  id="tj-name-input"
                  type="text"
                  value={tjName}
                  onChange={(e) => setTjName(e.target.value)}
                  required
                  placeholder="e.g. TJ-01 or 12"
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm font-mono-num"
                />
                {tjName.trim() && (
                  <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-400 mt-1 font-mono-num">
                    Saved as: {formatTjLabel(tjName)}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="tj-area-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Area / Location Name (Optional)
                  </label>
                  <input
                    id="tj-area-input"
                    type="text"
                    value={tjArea}
                    onChange={(e) => setTjArea(e.target.value)}
                    placeholder="e.g. Rupsha East, Bazar More"
                    className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                  />
                </div>
                <div>
                  <label
                    htmlFor="tj-splitter-ratio-select"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Splitter Ratio (Optional)
                  </label>
                  <select
                    id="tj-splitter-ratio-select"
                    value={tjSplitterRatio}
                    onChange={(e) => setTjSplitterRatio(e.target.value)}
                    className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm font-semibold"
                  >
                    <option value="">Plain TJ Box (No Splitter)</option>
                    {['1:2', '1:4', '1:8', '1:16', '1:32', '1:64'].map((ratio) => (
                      <option key={ratio} value={ratio}>
                        Splitter {ratio} ({ratio.split(':')[1]} Ports)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {(() => {
                const parentTjs = tjPonId
                  ? getTjsForPon(tjBoxes, tjPonId).filter((t) => t.id !== editingTj?.id)
                  : [];
                const parentTj = tjParentId
                  ? parentTjs.find((t) => t.id === tjParentId)
                  : undefined;
                const selectedPon = pons.find((p) => p.id === tjPonId);
                const upstreamRatio = parentTj
                  ? parentTj.splitterRatio || ''
                  : selectedPon?.splitterRatio || '';
                const upstreamPorts = parseSplitterPortCount(upstreamRatio) || 0;
                return (
                  <div className={upstreamPorts > 0 ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : ''}>
                    <div>
                      <label
                        htmlFor="tj-parent-select"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Parent TJ / Upstream (Optional)
                      </label>
                      <select
                        id="tj-parent-select"
                        value={tjParentId}
                        onChange={(e) => {
                          setTjParentId(e.target.value);
                          setTjParentPort('');
                        }}
                        className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs sm:text-sm"
                      >
                        <option value="">Direct under PON</option>
                        {parentTjs.map((pt) => (
                          <option key={pt.id} value={pt.id}>
                            Under {pt.name}
                            {pt.splitterRatio ? ` (${pt.splitterRatio})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    {upstreamPorts > 0 && (
                      <div>
                        <label
                          htmlFor="tj-parent-port-select"
                          className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Parent Core / Port ({upstreamRatio})
                        </label>
                        <select
                          id="tj-parent-port-select"
                          value={tjParentPort}
                          onChange={(e) => setTjParentPort(e.target.value)}
                          className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs sm:text-sm font-mono-num font-bold"
                        >
                          <option value="">Auto (Next Free Core)</option>
                          {Array.from(
                            { length: Math.max(upstreamPorts, Number(tjParentPort) || 0) },
                            (_, idx) => idx + 1
                          ).map((pNum) => (
                            <option key={pNum} value={String(pNum)}>
                              Core P{pNum}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="tj-olt-power-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Optical Power (dBm)
                  </label>
                  <input
                    id="tj-olt-power-input"
                    type="number"
                    step="0.01"
                    min={-60}
                    max={15}
                    value={tjMeasuredPower}
                    onChange={(e) => setTjMeasuredPower(e.target.value)}
                    placeholder="e.g. -19.50"
                    className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label
                    htmlFor="tj-core-color-select"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Fiber Core Color
                  </label>
                  <div className="flex items-center gap-2">
                    <span
                      className="h-6 w-6 rounded-md border border-slate-300 dark:border-slate-700 shrink-0"
                      style={{
                        backgroundColor:
                          resolveCoreColorInfo(tjCoreColor)?.hex || 'transparent',
                      }}
                    />
                    <select
                      id="tj-core-color-select"
                      value={tjCoreColor}
                      onChange={(e) => setTjCoreColor(e.target.value)}
                      className="glass-input w-full rounded-xl px-3 py-2.5 text-xs sm:text-sm"
                    >
                      <option value="">Default Auto</option>
                      {FIBER_CORE_COLORS.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.shortLabel} · {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Network Diagram পেজ থেকে ড্র্যাগ-অ্যান্ড-ড্রপ ও লাইভ পাওয়ার/কোর কালার এডিট করা যাবে।
              </p>

              {tjError && (
                <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {tjError}
                </p>
              )}

              {editingTj && onDeleteTjBox && tjModalConfirmDelete && (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-rose-700 dark:text-rose-300">
                    Confirm delete {editingTj.name}?
                  </span>
                  <div className="flex gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={tjDeleting}
                      onClick={() => setTjModalConfirmDelete(false)}
                      className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-bold"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={tjDeleting}
                      onClick={async () => {
                        setTjDeleting(true);
                        setTjError(null);
                        try {
                          await onDeleteTjBox(editingTj.id);
                          setTjModalOpen(false);
                          setEditingTj(null);
                          setTjModalConfirmDelete(false);
                        } catch (err) {
                          setTjError(
                            err instanceof Error ? err.message : 'Failed to delete TJ Box.'
                          );
                        } finally {
                          setTjDeleting(false);
                        }
                      }}
                      className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-[11px] font-bold text-white"
                    >
                      {tjDeleting ? 'Deleting...' : 'Delete'}
                    </button>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                {editingTj && onDeleteTjBox && !tjModalConfirmDelete ? (
                  <button
                    type="button"
                    disabled={tjSaving || tjDeleting}
                    onClick={() => setTjModalConfirmDelete(true)}
                    aria-label={`Delete ${editingTj.name}`}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-300 dark:border-rose-700 px-3 py-2 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setTjModalOpen(false)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={tjSaving || tjDeleting}
                    className="rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-60 px-5 py-2 text-sm font-bold text-white"
                  >
                    {tjSaving ? 'Saving...' : editingTj ? 'Save TJ Box' : 'Add TJ Box'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create / Edit Area Modal */}
      {areaModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="area-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => setAreaModalOpen(false)}
        >
          <div
            className="glass-panel w-full max-w-md rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-slate-800">
              <h2 id="area-modal-title" className="text-base font-extrabold text-slate-900 dark:text-white">
                {editingArea ? `Edit Area — ${editingArea.name}` : 'Create New Area'}
              </h2>
              <button
                type="button"
                onClick={() => setAreaModalOpen(false)}
                aria-label="Close Area modal"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveArea} className="p-5 space-y-4">
              <div>
                <label
                  htmlFor="area-pon-select"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Select PON
                </label>
                <select
                  id="area-pon-select"
                  value={areaPonId}
                  onChange={(e) => setAreaPonId(e.target.value)}
                  required
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                >
                  <option value="">-- Choose PON --</option>
                  {pons.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="area-name-input"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Area Name
                </label>
                <input
                  id="area-name-input"
                  type="text"
                  value={areaName}
                  onChange={(e) => setAreaName(e.target.value)}
                  required
                  placeholder="e.g. Rupsha East, Naihati, Samantasena"
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </div>

              {areaError && (
                <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {areaError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setAreaModalOpen(false)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={areaSaving}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-5 py-2 text-sm font-bold text-white"
                >
                  {areaSaving ? 'Saving...' : editingArea ? 'Save Area' : 'Create Area'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Customers to PON & Area Modal */}
      {assignModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="assign-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => setAssignModalOpen(false)}
        >
          <div
            className="glass-panel w-full max-w-xl rounded-2xl overflow-hidden shadow-2xl max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 shrink-0">
              <h2 id="assign-modal-title" className="text-base font-extrabold text-slate-900 dark:text-white">
                Tag / Assign Customers (PON · Area · TJ)
              </h2>
              <button
                type="button"
                onClick={() => setAssignModalOpen(false)}
                aria-label="Close assign modal"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAssign} className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label
                    htmlFor="assign-pon-select"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Target PON
                  </label>
                  <select
                    id="assign-pon-select"
                    value={assignPonId}
                    onChange={(e) => {
                      const nextPon = e.target.value;
                      setAssignPonId(nextPon);
                      setAssignAreaName('');
                      setAssignCustomAreaMode(false);
                      setAssignTjNumber('');
                      setAssignSplitterPort('');
                      setAssignCustomTjMode(false);
                      setAssignOltToTj('');
                    }}
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                  >
                    <option value="">Unassigned (Remove from PON)</option>
                    {pons.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="assign-area-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Target Area
                  </label>
                  {assignModalAreas.length > 0 && !assignCustomAreaMode ? (
                    <select
                      id="assign-area-input"
                      value={assignAreaName}
                      onChange={(e) => {
                        if (e.target.value === '__custom__') {
                          setAssignCustomAreaMode(true);
                          setAssignAreaName('');
                        } else {
                          setAssignAreaName(e.target.value);
                        }
                      }}
                      className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                    >
                      <option value="">-- Optional Area --</option>
                      {assignModalAreas.map((a) => (
                        <option key={a.id} value={a.name}>
                          {a.name}
                        </option>
                      ))}
                      <option value="__custom__">+ Type Custom Area...</option>
                    </select>
                  ) : (
                    <div className="flex gap-1.5">
                      <input
                        id="assign-area-input"
                        type="text"
                        value={assignAreaName}
                        onChange={(e) => setAssignAreaName(e.target.value)}
                        placeholder="Area name (optional)"
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                      />
                      {assignModalAreas.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setAssignCustomAreaMode(false)}
                          className="rounded-xl border border-slate-300 dark:border-slate-700 px-2.5 text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap"
                        >
                          List
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="assign-tj-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    TJ Box (inside Selected PON)
                  </label>
                  {assignModalTjs.length > 0 && !assignCustomTjMode ? (
                    <select
                      id="assign-tj-input"
                      value={assignTjNumber}
                      disabled={assignClearTj}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__custom__') {
                          setAssignCustomTjMode(true);
                          setAssignTjNumber('');
                        } else {
                          setAssignTjNumber(val);
                          const chosen = assignModalTjs.find((t) => t.name === val);
                          if (chosen) {
                            if (chosen.area) setAssignAreaName(chosen.area);
                            if (chosen.oltToTjMeters !== undefined) {
                              setAssignOltToTj(String(chosen.oltToTjMeters));
                            }
                          }
                        }
                      }}
                      className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num disabled:opacity-50"
                    >
                      <option value="">-- Select TJ in PON --</option>
                      {assignModalTjs.map((t) => (
                        <option key={t.id} value={t.name}>
                          {t.name}
                          {t.area ? ` · ${t.area}` : ''}
                          {t.oltToTjMeters !== undefined ? ` (${t.oltToTjMeters} m)` : ''}
                        </option>
                      ))}
                      <option value="__custom__">+ Type Custom TJ...</option>
                    </select>
                  ) : (
                    <div className="flex gap-1.5">
                      <input
                        id="assign-tj-input"
                        type="text"
                        value={assignTjNumber}
                        disabled={assignClearTj}
                        onChange={(e) => setAssignTjNumber(e.target.value)}
                        placeholder="e.g. TJ-12 or 12"
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num disabled:opacity-50"
                      />
                      {assignModalTjs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setAssignCustomTjMode(false)}
                          className="rounded-xl border border-slate-300 dark:border-slate-700 px-2.5 text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap"
                        >
                          List
                        </button>
                      )}
                    </div>
                  )}
                  {assignTjNumber.trim() && !assignClearTj && (
                    <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-400 mt-1 font-mono-num">
                      Tag: {formatTjLabel(assignTjNumber)}
                    </p>
                  )}
                  {assignSelectedIds.size > 1 && (
                    <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={assignClearTj}
                        onChange={(e) => setAssignClearTj(e.target.checked)}
                        className="h-3.5 w-3.5 rounded accent-rose-600"
                      />
                      Clear existing TJ
                    </label>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="assign-olttjdist-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    OLT → TJ (m)
                  </label>
                  <input
                    id="assign-olttjdist-input"
                    type="number"
                    min={0}
                    value={assignOltToTj}
                    disabled={assignClearTj}
                    onChange={(e) => setAssignOltToTj(e.target.value)}
                    placeholder="e.g. 365"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num disabled:opacity-50"
                  />
                </div>

                <div>
                  <label
                    htmlFor="assign-tjdist-input"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    TJ → User (m)
                  </label>
                  <input
                    id="assign-tjdist-input"
                    type="number"
                    min={0}
                    value={assignTjDistance}
                    disabled={assignClearTj}
                    onChange={(e) => setAssignTjDistance(e.target.value)}
                    placeholder="e.g. 55"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num disabled:opacity-50"
                  />
                  {!assignClearTj && assignOltToTj.trim() && (() => {
                    const trunk = Number(assignOltToTj.trim());
                    const drop = assignTjDistance.trim() ? Number(assignTjDistance.trim()) : 0;
                    if (Number.isFinite(trunk) && Number.isFinite(drop) && trunk >= 0 && drop >= 0) {
                      return (
                        <p className="text-[11px] font-bold text-sky-700 dark:text-sky-300 mt-1 font-mono-num">
                          From OLT: {Math.round(trunk + drop).toLocaleString('en-US')} m
                        </p>
                      );
                    }
                    return null;
                  })()}
                </div>

                {(() => {
                  const matchedTj = assignModalTjs.find(
                    (t) =>
                      t.name.toLowerCase() ===
                      (formatTjLabel(assignTjNumber) || assignTjNumber).trim().toLowerCase()
                  );
                  const matchedPon = pons.find((p) => p.id === assignPonId);
                  const ratio =
                    matchedTj?.splitterRatio ||
                    (!assignTjNumber.trim() ? matchedPon?.splitterRatio : undefined);
                  const portCount = parseSplitterPortCount(ratio) || 0;
                  if (!assignPonId || (portCount <= 0 && !assignSplitterPort)) return null;
                  const maxPorts = Math.max(portCount, Number(assignSplitterPort) || 0);
                  return (
                    <div>
                      <label
                        htmlFor="assign-splitter-port-select"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Splitter Port ({ratio || 'Port'})
                      </label>
                      <select
                        id="assign-splitter-port-select"
                        value={assignSplitterPort}
                        disabled={assignClearTj}
                        onChange={(e) => setAssignSplitterPort(e.target.value)}
                        className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num disabled:opacity-50"
                      >
                        <option value="">Auto Next Free Port</option>
                        {Array.from({ length: maxPorts }, (_, idx) => idx + 1).map((pNum) => (
                          <option key={pNum} value={String(pNum)}>
                            Port {pNum}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })()}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Select Customers ({assignSelectedIds.size} selected)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (assignSelectedIds.size === assignCandidateCustomers.length) {
                        setAssignSelectedIds(new Set());
                      } else {
                        setAssignSelectedIds(new Set(assignCandidateCustomers.map((c) => c.id)));
                      }
                    }}
                    className="text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:underline"
                  >
                    {assignSelectedIds.size === assignCandidateCustomers.length
                      ? 'Clear All'
                      : 'Select All Shown'}
                  </button>
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    type="search"
                    aria-label="Filter customers to assign"
                    value={assignSearch}
                    onChange={(e) => setAssignSearch(e.target.value)}
                    placeholder="Filter by ID, Name, Mobile, Area, TJ..."
                    className="glass-input w-full rounded-xl pl-9 pr-3 py-2 text-xs sm:text-sm"
                  />
                </div>

                <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200/80 dark:border-slate-800 divide-y divide-slate-200/60 dark:divide-slate-800/80 bg-white/60 dark:bg-slate-900/50">
                  {assignCandidateCustomers.length === 0 ? (
                    <p className="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                      No matching customers found.
                    </p>
                  ) : (
                    assignCandidateCustomers.map((c) => {
                      const checked = assignSelectedIds.has(c.id);
                      const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(
                        c,
                        pons,
                        areas
                      );
                      return (
                        <label
                          key={c.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-emerald-500/[0.06]"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleAssignCustomer(c.id)}
                              className="h-4 w-4 rounded accent-emerald-600 shrink-0"
                            />
                            <div className="min-w-0">
                              <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                                {c.name}{' '}
                                <span className="font-mono-num text-xs font-semibold text-slate-500">
                                  #{c.custId}
                                </span>
                              </p>
                              {c.pppoeUsername && (
                                <p className="font-mono-num text-[11px] font-bold text-emerald-700 dark:text-emerald-400 truncate">
                                  {c.pppoeUsername}
                                </p>
                              )}
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {c.mobile} · {ponName || 'Unassigned'}
                                {areaName ? ` · ${areaName}` : ''}
                                {tjLabel ? ` · ${tjLabel}` : ''}
                              </p>
                            </div>
                          </div>
                          {checked && (
                            <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          )}
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              {assignError && (
                <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {assignError}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {assignSelectedIds.size > 0 ? (
                  <button
                    type="button"
                    disabled={assignSaving}
                    onClick={() => void handleRemoveSelectedFromPon()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 dark:border-amber-700 px-3 py-2 text-xs font-bold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-60"
                  >
                    <UserMinus className="h-3.5 w-3.5" />
                    Remove from PON
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setAssignModalOpen(false)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={assignSaving}
                    className="rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-5 py-2 text-sm font-bold text-white"
                  >
                    {assignSaving
                      ? 'Saving...'
                      : !assignPonId.trim()
                        ? `Unassign (${assignSelectedIds.size})`
                        : `Assign (${assignSelectedIds.size})`}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
