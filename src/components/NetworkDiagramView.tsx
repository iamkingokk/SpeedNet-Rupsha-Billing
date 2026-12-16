import {
  ArrowDown,
  ArrowUp,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  GitBranch,
  Globe,
  KeyRound,
  Layers,
  MapPin,
  Maximize2,
  MessageCircle,
  Minimize2,
  Minus,
  Move,
  Network,
  Palette,
  Phone,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Router,
  Save,
  Search,
  Server,
  SlidersHorizontal,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  Customer,
  CustomerStatus,
  DiagramNodePosition,
  MikrotikSession,
  NetworkConnectionSummary,
  NetworkDiagramConfig,
  PonArea,
  PonGroup,
  PonTjBox,
  RouterWebProtocol,
} from '../types/portal';
import {
  buildCustomerReminderMessage,
  formatLongDate,
  formatTaka,
  getCustomerDueAmount,
  getDaysUntilExpiry,
  sanitizePhoneForTel,
} from '../utils/billing';
import {
  buildCustomerRouterWebLink,
  classifyOpticalSignal,
  createMikrotikSessionIndex,
  findMatchingSessionForCustomer,
  formatBytesCompact,
  formatDbm,
  formatDistanceMeters,
  parseRouterWebEndpointInput,
  sanitizeRouterWebIp,
  sanitizeRouterWebPort,
} from '../utils/network';
import { copyRouterPasswordText } from './CustomerTelemetryInline';
import {
  buildNetworkTopologyGraph,
  FIBER_CORE_COLORS,
  parseSplitterPortCount,
  resolveCoreColorInfo,
  type TopologyNode,
  type TopologyStatusFilter,
  type TopologyVisualStatus,
} from '../utils/networkTopology';
import { collectUniqueAreaOptions, formatTjLabel, getTjsForPon } from '../utils/pon';
import type { WhatsAppModalPayload } from './WhatsAppModal';

interface NetworkDiagramViewProps {
  customers: Customer[];
  pons?: PonGroup[];
  areas?: PonArea[];
  tjBoxes?: PonTjBox[];
  mikrotikSessions: MikrotikSession[];
  networkDiagram?: NetworkDiagramConfig;
  networkSummary?: NetworkConnectionSummary;
  liveStreamConnected?: boolean;
  referenceDate: string;
  onSyncNow?: () => Promise<void>;
  onSaveDiagramConfig?: (
    patch: Partial<NetworkDiagramConfig>,
    successMsg?: string
  ) => Promise<void>;
  onCreatePon?: (payload: {
    name: string;
    description?: string;
    splitterRatio?: string;
    measuredPowerDbm?: number;
    coreColor?: string;
  }) => Promise<void>;
  onUpdatePon?: (
    id: string,
    payload: {
      name: string;
      description?: string;
      splitterRatio?: string | null;
      measuredPowerDbm?: number | null;
      coreColor?: string | null;
    }
  ) => Promise<void>;
  onCreateTjBox?: (payload: {
    ponId: string;
    name: string;
    area?: string;
    parentTjId?: string;
    parentSplitterPort?: number;
    splitterRatio?: string;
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
      measuredPowerDbm?: number | null;
      coreColor?: string | null;
    }
  ) => Promise<void>;
  onDeleteTjBox?: (id: string) => Promise<void>;
  onUpdateCustomer?: (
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
      tjDistanceMeters?: number | null;
      pppoeUsername?: string;
      onuMac?: string;
      routerWebIp?: string | null;
      routerWebPort?: number | null;
      routerWebProtocol?: RouterWebProtocol | null;
      routerWebPassword?: string | null;
      manualPowerDbm?: number | null;
      fiberCoreColor?: string | null;
      linkDownSmsEnabled?: boolean;
      lastPaymentDate?: string;
      isNewConnection?: boolean;
    }
  ) => Promise<void>;
  onDeleteCustomer?: (id: string) => Promise<void>;
  onAssignCustomers?: (payload: {
    customerIds: string[];
    ponId: string;
    unassign?: boolean;
    area?: string;
    tjNumber?: string;
    splitterPort?: number | null;
    tjDistanceMeters?: number;
    manualPowerDbm?: number | null;
    fiberCoreColor?: string | null;
  }) => Promise<void>;
  onOpenPonView?: () => void;
  onOpenWhatsApp: (payload: WhatsAppModalPayload) => void;
  locateTarget?: { query: string; nonce: number } | null;
  livePopupsEnabled?: boolean;
  onToggleLivePopups?: () => void;
  onPreviewLivePopup?: () => void;
}

const SPLITTER_RATIOS = ['', '1:2', '1:4', '1:8', '1:16', '1:32', '1:64'];

function getStatusDotClass(status: TopologyVisualStatus): string {
  switch (status) {
    case 'online':
      return 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]';
    case 'warning':
      return 'bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.75)]';
    case 'critical':
      return 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.8)]';
    default:
      return 'bg-slate-400';
  }
}

function getEdgeStrokeColor(status: TopologyVisualStatus, isHighlighted: boolean): string {
  if (isHighlighted) {
    if (status === 'critical') return '#e11d48';
    if (status === 'warning') return '#d97706';
    return '#1d4ed8';
  }
  switch (status) {
    case 'critical':
      return '#f43f5e';
    case 'warning':
      return '#f59e0b';
    case 'neutral':
      return '#94a3b8';
    default:
      return '#2563eb';
  }
}

function getSignalBadgeClass(level: string): string {
  if (level === 'good') {
    return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
  }
  if (level === 'weak') {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
  }
  if (level === 'critical' || level === 'high') {
    return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
  }
  return 'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-400/30';
}

export function NetworkDiagramView({
  customers,
  pons = [],
  areas = [],
  tjBoxes = [],
  mikrotikSessions,
  networkDiagram,
  networkSummary,
  liveStreamConnected = false,
  referenceDate,
  onSyncNow,
  onSaveDiagramConfig,
  onCreatePon,
  onUpdatePon,
  onCreateTjBox,
  onUpdateTjBox,
  onDeleteTjBox,
  onUpdateCustomer,
  onDeleteCustomer,
  onAssignCustomers,
  onOpenPonView,
  onOpenWhatsApp,
  locateTarget,
  livePopupsEnabled = true,
  onToggleLivePopups,
  onPreviewLivePopup,
}: NetworkDiagramViewProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const minimapRef = useRef<HTMLDivElement | null>(null);

  // Filters & view state
  const [ponFilter, setPonFilter] = useState<string>('all');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<TopologyStatusFilter>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCursor, setSearchCursor] = useState(0);
  const [showPonLayer, setShowPonLayer] = useState(true);
  const [showCableLabels, setShowCableLabels] = useState(true);
  const [showAllOnus, setShowAllOnus] = useState(true);
  const [collapsedNodeIds, setCollapsedNodeIds] = useState<string[]>([]);
  const [expandedOverflowBranchIds, setExpandedOverflowBranchIds] = useState<string[]>([]);
  const [syncing, setSyncing] = useState(false);

  // Manual Arrange / Drag-and-Drop layout state (enabled by default for immediate free arrangement)
  const [arrangeMode, setArrangeMode] = useState(true);
  const [draftPositions, setDraftPositions] = useState<Record<string, DiagramNodePosition>>({});
  const draftPositionsRef = useRef<Record<string, DiagramNodePosition>>({});
  const draftSeqRef = useRef<Record<string, number>>({});
  const saveSeqCounterRef = useRef(0);
  const [savingLayout, setSavingLayout] = useState(false);
  const [coreLegendOpen, setCoreLegendOpen] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);

  // Camera pan/zoom state
  const [zoom, setZoom] = useState<number>(0.88);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 32, y: 36 });
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [isPanning, setIsPanning] = useState(false);
  const [hasAutoFit, setHasAutoFit] = useState(false);
  const autoFitNodeCountRef = useRef(0);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const pendingFullScreenFitRef = useRef(false);

  // Interaction state
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  // Add/Edit TJ/Splitter modal state
  const [tjModalOpen, setTjModalOpen] = useState(false);
  const [editingTjBox, setEditingTjBox] = useState<PonTjBox | null>(null);
  const [tjPonId, setTjPonId] = useState('');
  const [tjName, setTjName] = useState('');
  const [tjArea, setTjArea] = useState('');
  const [tjParentId, setTjParentId] = useState('');
  const [tjParentPort, setTjParentPort] = useState('');
  const [tjRatio, setTjRatio] = useState('1:8');
  const [tjMeasuredPower, setTjMeasuredPower] = useState('');
  const [tjCoreColor, setTjCoreColor] = useState('');
  const [tjSaving, setTjSaving] = useState(false);
  const [tjError, setTjError] = useState<string | null>(null);
  const [confirmDeleteTjId, setConfirmDeleteTjId] = useState<string | null>(null);
  const [deletingTj, setDeletingTj] = useState(false);
  const [deleteTjError, setDeleteTjError] = useState<string | null>(null);

  // Main Hub Root manual power & label edit state
  const [rootEditOpen, setRootEditOpen] = useState(false);
  const [rootLabelInput, setRootLabelInput] = useState(networkDiagram?.rootLabel || 'Core Hub');
  const [rootPowerInput, setRootPowerInput] = useState(
    networkDiagram?.rootPowerDbm !== undefined && networkDiagram?.rootPowerDbm !== null
      ? String(networkDiagram.rootPowerDbm)
      : ''
  );
  const [rootEditSaving, setRootEditSaving] = useState(false);

  // PON manual power, splitter ratio & core color edit state
  const [ponEditOpen, setPonEditOpen] = useState(false);
  const [ponNameEdit, setPonNameEdit] = useState('');
  const [ponDescEdit, setPonDescEdit] = useState('');
  const [ponSplitterEdit, setPonSplitterEdit] = useState('');
  const [ponPowerInput, setPonPowerInput] = useState('');
  const [ponCoreColorInput, setPonCoreColorInput] = useState('');
  const [ponEditSaving, setPonEditSaving] = useState(false);

  // Quick customer fiber / power / core color / alert edit state inside Inspector
  const [onuEditOpen, setOnuEditOpen] = useState(false);
  const [editPonId, setEditPonId] = useState('');
  const [editArea, setEditArea] = useState('');
  const [editTjNumber, setEditTjNumber] = useState('');
  const [editSplitterPort, setEditSplitterPort] = useState('');
  const [editManualPowerDbm, setEditManualPowerDbm] = useState('');
  const [editFiberCoreColor, setEditFiberCoreColor] = useState('');
  const [editLinkDownSms, setEditLinkDownSms] = useState(false);
  const [editRouterWebIp, setEditRouterWebIp] = useState('');
  const [editRouterWebPort, setEditRouterWebPort] = useState('');
  const [editRouterWebProtocol, setEditRouterWebProtocol] = useState<RouterWebProtocol>('http');
  const [editRouterWebPassword, setEditRouterWebPassword] = useState('');
  const [showEditRouterPass, setShowEditRouterPass] = useState(false);
  const [inspectorShowRouterPass, setInspectorShowRouterPass] = useState(false);
  const [inspectorCopiedRouterPass, setInspectorCopiedRouterPass] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [removingFromPon, setRemovingFromPon] = useState(false);
  const [confirmDeleteCustomerId, setConfirmDeleteCustomerId] = useState<string | null>(null);
  const [deletingCustomer, setDeletingCustomer] = useState(false);
  const [deleteCustomerError, setDeleteCustomerError] = useState<string | null>(null);

  // Add PON modal state
  const [ponModalOpen, setPonModalOpen] = useState(false);
  const [ponNameInput, setPonNameInput] = useState('');
  const [ponDescInput, setPonDescInput] = useState('');
  const [ponSplitterInput, setPonSplitterInput] = useState('');
  const [ponSaving, setPonSaving] = useState(false);
  const [ponError, setPonError] = useState<string | null>(null);

  // Assign Customers to PON / TJ modal state
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [assignPonId, setAssignPonId] = useState('');
  const [assignTjName, setAssignTjName] = useState('');
  const [assignSplitterPort, setAssignSplitterPort] = useState('');
  const [assignCustomTjMode, setAssignCustomTjMode] = useState(false);
  const [assignAreaName, setAssignAreaName] = useState('');
  const [assignPowerDbm, setAssignPowerDbm] = useState('');
  const [assignCoreColor, setAssignCoreColor] = useState('');
  const [assignSearch, setAssignSearch] = useState('');
  const [assignSelectedIds, setAssignSelectedIds] = useState<Set<string>>(new Set());
  const [assignSaving, setAssignSaving] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [tjUserSearch, setTjUserSearch] = useState('');
  const [ponUserSearch, setPonUserSearch] = useState('');

  const sessionIndex = useMemo(
    () => createMikrotikSessionIndex(mikrotikSessions),
    [mikrotikSessions]
  );

  const effectivePositions = useMemo(
    () => ({
      ...(networkDiagram?.positions || {}),
      ...draftPositions,
    }),
    [draftPositions, networkDiagram?.positions]
  );

  const effectivePositionsRef = useRef<Record<string, DiagramNodePosition>>(effectivePositions);
  effectivePositionsRef.current = effectivePositions;

  const areaOptions = useMemo(
    () => collectUniqueAreaOptions({ customers, areas, tjBoxes, pons }),
    [areas, customers, pons, tjBoxes]
  );

  const graph = useMemo(
    () =>
      buildNetworkTopologyGraph({
        customers,
        pons,
        areas,
        tjBoxes,
        mikrotikSessions,
        networkDiagram: {
          rootLabel: networkDiagram?.rootLabel,
          rootPowerDbm: networkDiagram?.rootPowerDbm,
          positions: effectivePositions,
        },
        networkSummary,
        referenceDate,
        ponFilter,
        areaFilter,
        statusFilter,
        searchQuery,
        collapsedNodeIds,
        expandedOverflowBranchIds,
        showAllOnus,
        showPonLayer,
        maxOnusPerBranch: 6,
      }),
    [
      areaFilter,
      areas,
      collapsedNodeIds,
      customers,
      effectivePositions,
      expandedOverflowBranchIds,
      mikrotikSessions,
      networkDiagram?.rootLabel,
      networkDiagram?.rootPowerDbm,
      networkSummary,
      ponFilter,
      pons,
      referenceDate,
      searchQuery,
      showAllOnus,
      showPonLayer,
      statusFilter,
      tjBoxes,
    ]
  );

  const statusPillStats = useMemo(() => {
    if (statusFilter === 'all') {
      return {
        onlineCount: graph.stats.onlineCount,
        offlineCount: graph.stats.offlineCount,
      };
    }
    const baseGraph = buildNetworkTopologyGraph({
      customers,
      pons,
      areas,
      tjBoxes,
      mikrotikSessions,
      networkDiagram: {
        rootLabel: networkDiagram?.rootLabel,
        rootPowerDbm: networkDiagram?.rootPowerDbm,
        positions: effectivePositions,
      },
      networkSummary,
      referenceDate,
      ponFilter,
      areaFilter,
      statusFilter: 'all',
      searchQuery,
      collapsedNodeIds,
      expandedOverflowBranchIds,
      showAllOnus,
      showPonLayer,
      maxOnusPerBranch: 6,
    });
    return {
      onlineCount: baseGraph.stats.onlineCount,
      offlineCount: baseGraph.stats.offlineCount,
    };
  }, [
    areaFilter,
    areas,
    collapsedNodeIds,
    customers,
    effectivePositions,
    expandedOverflowBranchIds,
    graph.stats.offlineCount,
    graph.stats.onlineCount,
    mikrotikSessions,
    networkDiagram?.rootLabel,
    networkDiagram?.rootPowerDbm,
    networkSummary,
    ponFilter,
    pons,
    referenceDate,
    searchQuery,
    showAllOnus,
    showPonLayer,
    statusFilter,
    tjBoxes,
  ]);

  const nodeMap = useMemo(() => {
    const map = new Map<string, TopologyNode>();
    for (const n of graph.nodes) map.set(n.id, n);
    return map;
  }, [graph.nodes]);

  const selectedNode = selectedNodeId ? nodeMap.get(selectedNodeId) || null : null;
  const activeFocusId = hoveredNodeId || selectedNodeId;
  const activeFocusNode = activeFocusId ? nodeMap.get(activeFocusId) || null : null;

  const highlightedNodeIdSet = useMemo(() => {
    const set = new Set<string>();
    if (!activeFocusNode) return set;
    set.add(activeFocusNode.id);
    for (const anc of activeFocusNode.ancestorIds) set.add(anc);
    for (const n of graph.nodes) {
      if (n.ancestorIds.includes(activeFocusNode.id)) set.add(n.id);
    }
    return set;
  }, [activeFocusNode, graph.nodes]);

  // Measure viewport size for Fit & Minimap
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isFullScreen]);

  const fitView = useCallback(
    (targetWidth = viewportSize.width, targetHeight = viewportSize.height) => {
      if (graph.bounds.width <= 0 || graph.bounds.height <= 0 || targetWidth <= 0 || targetHeight <= 0) return;
      const pad = isFullScreen ? 20 : 28;
      const scaleX = (targetWidth - pad * 2) / graph.bounds.width;
      const scaleY = (targetHeight - pad * 2) / graph.bounds.height;
      const minZoom = isFullScreen ? 0.14 : 0.28;
      const maxZoom = isFullScreen ? 1.25 : 1.08;
      const nextZoom = Math.max(minZoom, Math.min(maxZoom, Math.min(scaleX, scaleY)));
      const contentW = graph.bounds.width * nextZoom;
      const contentH = graph.bounds.height * nextZoom;
      const nextX = (targetWidth - contentW) / 2 - graph.bounds.minX * nextZoom;
      const nextY = (targetHeight - contentH) / 2 - graph.bounds.minY * nextZoom;
      setZoom(Number(nextZoom.toFixed(3)));
      setPan({ x: Math.round(nextX), y: Math.round(nextY) });
    },
    [
      graph.bounds.height,
      graph.bounds.minX,
      graph.bounds.minY,
      graph.bounds.width,
      isFullScreen,
      viewportSize.height,
      viewportSize.width,
    ]
  );

  const enterFullScreenFit = useCallback(() => {
    setSelectedNodeId(null);
    setOnuEditOpen(false);
    setRootEditOpen(false);
    setPonEditOpen(false);
    setCoreLegendOpen(false);
    pendingFullScreenFitRef.current = true;
    setIsFullScreen(true);
    try {
      const docEl = document.documentElement;
      if (docEl?.requestFullscreen && !document.fullscreenElement) {
        void docEl.requestFullscreen().catch(() => {});
      }
    } catch {
      // Fallback to fixed full-viewport portal overlay
    }
  }, []);

  const exitFullScreen = useCallback(() => {
    pendingFullScreenFitRef.current = true;
    setIsFullScreen(false);
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {});
      }
    } catch {
      // Ignore exit fullscreen errors
    }
  }, []);

  useEffect(() => {
    if (!isFullScreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        exitFullScreen();
      }
    };
    const handleFsChange = () => {
      if (!document.fullscreenElement) {
        pendingFullScreenFitRef.current = true;
        setIsFullScreen(false);
      } else {
        pendingFullScreenFitRef.current = true;
        const el = viewportRef.current;
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            setViewportSize({ width: rect.width, height: rect.height });
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('fullscreenchange', handleFsChange);
    };
  }, [exitFullScreen, isFullScreen]);

  // Auto-fit once viewport is measured, or right after toggling full screen
  useEffect(() => {
    if (viewportSize.width <= 100 || graph.nodes.length === 0) return;
    if (pendingFullScreenFitRef.current) {
      pendingFullScreenFitRef.current = false;
      fitView(viewportSize.width, viewportSize.height);
      return;
    }
    const hasLoadedData =
      pons.length > 0 || customers.length > 0 || tjBoxes.length > 0;
    if (
      !hasAutoFit ||
      (hasLoadedData && autoFitNodeCountRef.current <= 1 && graph.nodes.length > 1)
    ) {
      fitView(viewportSize.width, viewportSize.height);
      setHasAutoFit(true);
      autoFitNodeCountRef.current = graph.nodes.length;
    }
  }, [
    customers.length,
    fitView,
    graph.nodes.length,
    hasAutoFit,
    isFullScreen,
    pons.length,
    tjBoxes.length,
    viewportSize.height,
    viewportSize.width,
  ]);

  const centerOnNode = useCallback(
    (node: TopologyNode, minZoomLevel = 0.85) => {
      const nextZoom = Math.max(zoom, minZoomLevel);
      const centerX = node.x + node.width / 2;
      const centerY = node.y + node.height / 2;
      setZoom(nextZoom);
      setPan({
        x: Math.round(viewportSize.width / 2 - centerX * nextZoom),
        y: Math.round(viewportSize.height / 2 - centerY * nextZoom),
      });
    },
    [viewportSize.height, viewportSize.width, zoom]
  );

  // Locate & center directly on a customer node when triggered from a right-side live alert popup
  useEffect(() => {
    if (!locateTarget?.query) return;
    const q = locateTarget.query.trim().toLowerCase();
    if (!q) return;
    setPonFilter('all');
    setAreaFilter('all');
    setStatusFilter('all');
    const matched = graph.nodes.find((n) => {
      if (n.kind !== 'onu' && n.kind !== 'port') return false;
      const haystack = [
        n.title,
        n.subtitle,
        n.onuData?.customer?.name,
        n.onuData?.customer?.pppoeUsername,
        n.onuData?.customer?.custId,
        n.portData?.customer?.name,
        n.portData?.customer?.pppoeUsername,
        n.portData?.customer?.custId,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
    if (matched) {
      setSelectedNodeId(matched.id);
      centerOnNode(matched, 0.94);
    } else {
      setSearchOpen(true);
      setSearchQuery(locateTarget.query);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locateTarget?.nonce]);

  function zoomAroundCenter(deltaFactor: number) {
    const nextZoom = Math.max(0.28, Math.min(2.2, Number((zoom * deltaFactor).toFixed(3))));
    const ratio = nextZoom / zoom;
    const cx = viewportSize.width / 2;
    const cy = viewportSize.height / 2;
    setZoom(nextZoom);
    setPan({
      x: Math.round(cx - (cx - pan.x) * ratio),
      y: Math.round(cy - (cy - pan.y) * ratio),
    });
  }

  // Panning pointer state
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, origPanX: 0, origPanY: 0 });

  function handleCanvasPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    // Ignore drags starting on interactive buttons/inputs inside floating chrome
    if ((e.target as HTMLElement).closest('[data-diagram-control="true"]')) return;
    if ((e.target as HTMLElement).closest('[data-diagram-node="true"]')) return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    };
    setIsPanning(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleCanvasPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragRef.current.moved = true;
    }
    setPan({
      x: Math.round(dragRef.current.origPanX + dx),
      y: Math.round(dragRef.current.origPanY + dy),
    });
  }

  function handleCanvasPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current.active) return;
    const moved = dragRef.current.moved;
    dragRef.current.active = false;
    setIsPanning(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!moved) {
      setSelectedNodeId(null);
      setOnuEditOpen(false);
    }
  }

  function handleCanvasWheel(e: React.WheelEvent<HTMLDivElement>) {
    const el = viewportRef.current;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const pointerX = e.clientX - rect.left;
    const pointerY = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextZoom = Math.max(0.28, Math.min(2.2, Number((zoom * factor).toFixed(3))));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: Math.round(pointerX - (pointerX - pan.x) * ratio),
      y: Math.round(pointerY - (pointerY - pan.y) * ratio),
    });
  }

  function toggleCollapseBranch(nodeId: string) {
    setCollapsedNodeIds((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId]
    );
  }

  function toggleOverflowBranch(branchId: string) {
    setExpandedOverflowBranchIds((prev) =>
      prev.includes(branchId) ? prev.filter((id) => id !== branchId) : [...prev, branchId]
    );
  }

  function handleJumpToNextSearchMatch() {
    if (graph.matchingNodeIds.length === 0) return;
    const idx = searchCursor % graph.matchingNodeIds.length;
    const node = nodeMap.get(graph.matchingNodeIds[idx]);
    if (node) {
      setSelectedNodeId(node.id);
      centerOnNode(node, 0.92);
    }
    setSearchCursor((idx + 1) % graph.matchingNodeIds.length);
  }

  // Node drag-to-arrange pointer state
  const nodeDragRef = useRef<{
    active: boolean;
    moved: boolean;
    nodeId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({
    active: false,
    moved: false,
    nodeId: '',
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  function handleNodePointerDown(e: React.PointerEvent<HTMLDivElement>, node: TopologyNode) {
    if (!arrangeMode || node.kind === 'more') return;
    if ((e.target as HTMLElement).closest('[data-diagram-control="true"]')) return;
    e.stopPropagation();
    nodeDragRef.current = {
      active: true,
      moved: false,
      nodeId: node.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: node.x,
      origY: node.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleNodePointerMove(e: React.PointerEvent<HTMLDivElement>, node: TopologyNode) {
    if (!arrangeMode || !nodeDragRef.current.active || nodeDragRef.current.nodeId !== node.id) {
      return;
    }
    e.stopPropagation();
    const rawDx = e.clientX - nodeDragRef.current.startX;
    const rawDy = e.clientY - nodeDragRef.current.startY;
    if (!nodeDragRef.current.moved && Math.hypot(rawDx, rawDy) >= 7) {
      nodeDragRef.current.moved = true;
    }
    if (!nodeDragRef.current.moved) return;
    const nextX = Math.round(nodeDragRef.current.origX + rawDx / zoom);
    const nextY = Math.round(nodeDragRef.current.origY + rawDy / zoom);
    const nextPos = { x: nextX, y: nextY };
    draftPositionsRef.current = {
      ...draftPositionsRef.current,
      [node.id]: nextPos,
    };
    setDraftPositions((prev) => ({
      ...prev,
      [node.id]: nextPos,
    }));
  }

  function handleNodePointerUp(e: React.PointerEvent<HTMLDivElement>, node: TopologyNode) {
    if (!nodeDragRef.current.active || nodeDragRef.current.nodeId !== node.id) return;
    e.stopPropagation();
    const { moved, startX, startY, origX, origY } = nodeDragRef.current;
    nodeDragRef.current.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!moved) {
      handleSelectNode(node);
      return;
    }
    const nextX = Math.round(origX + (e.clientX - startX) / zoom);
    const nextY = Math.round(origY + (e.clientY - startY) / zoom);
    const nextPos = { x: nextX, y: nextY };
    saveSeqCounterRef.current += 1;
    const seq = saveSeqCounterRef.current;
    draftSeqRef.current[node.id] = seq;
    draftPositionsRef.current = {
      ...draftPositionsRef.current,
      [node.id]: nextPos,
    };
    setDraftPositions((prev) => ({
      ...prev,
      [node.id]: nextPos,
    }));

    if (onSaveDiagramConfig) {
      const mergedPositions: Record<string, DiagramNodePosition> = {
        ...effectivePositionsRef.current,
        ...draftPositionsRef.current,
        [node.id]: nextPos,
      };
      setSavingLayout(true);
      void onSaveDiagramConfig({
        positions: mergedPositions,
      })
        .then(() => {
          const nextDraft = { ...draftPositionsRef.current };
          for (const key of Object.keys(nextDraft)) {
            if ((draftSeqRef.current[key] ?? 0) <= seq) {
              delete nextDraft[key];
            }
          }
          draftPositionsRef.current = nextDraft;
          setDraftPositions(nextDraft);
        })
        .finally(() => setSavingLayout(false));
    }
  }

  async function handleResetLayout() {
    if (!onSaveDiagramConfig) return;
    setSavingLayout(true);
    draftPositionsRef.current = {};
    draftSeqRef.current = {};
    setDraftPositions({});
    try {
      await onSaveDiagramConfig({ positions: {} }, 'Diagram layout reset to automatic tree.');
      setHasAutoFit(false);
    } finally {
      setSavingLayout(false);
    }
  }

  function handleSelectNode(node: TopologyNode) {
    if (node.kind === 'more' && node.moreData) {
      toggleOverflowBranch(node.moreData.branchId);
      return;
    }
    if (isFullScreen) {
      return;
    }
    setSelectedNodeId(node.id);
    setConfirmDeleteTjId(null);
    setDeleteTjError(null);
    setConfirmDeleteCustomerId(null);
    setDeleteCustomerError(null);
    setOnuEditOpen(false);
    setRootEditOpen(false);
    setPonEditOpen(false);
    setEditError(null);
    setTjUserSearch('');
    setPonUserSearch('');
    if (node.kind === 'root' && node.rootData) {
      setRootLabelInput(node.rootData.label || networkDiagram?.rootLabel || 'Core Hub');
      setRootPowerInput(
        node.rootData.rootPowerDbm !== null && node.rootData.rootPowerDbm !== undefined
          ? String(node.rootData.rootPowerDbm)
          : ''
      );
    }
    if (node.kind === 'pon' && node.ponData) {
      setPonNameEdit(node.ponData.ponName || '');
      setPonDescEdit(node.ponData.description || '');
      setPonSplitterEdit(node.ponData.splitterRatio || '');
      setPonPowerInput(
        node.ponData.measuredPowerDbm !== null && node.ponData.measuredPowerDbm !== undefined
          ? String(node.ponData.measuredPowerDbm)
          : ''
      );
      setPonCoreColorInput(node.ponData.coreColor || '');
    }
    if (node.kind === 'onu' && node.onuData) {
      const o = node.onuData;
      setEditPonId(o.ponId || '');
      setEditArea(o.area || '');
      setEditTjNumber(o.tjLabel || '');
      setEditSplitterPort(
        o.customer?.splitterPort !== undefined &&
          o.customer?.splitterPort !== null &&
          Number.isInteger(o.customer.splitterPort)
          ? String(o.customer.splitterPort)
          : ''
      );
      setEditManualPowerDbm(
        o.manualPowerDbm !== null && o.manualPowerDbm !== undefined
          ? String(o.manualPowerDbm)
          : o.onuRxDbm !== null && o.onuRxDbm !== undefined
            ? String(o.onuRxDbm)
            : ''
      );
      setEditFiberCoreColor(o.fiberCoreColor || '');
      setEditLinkDownSms(Boolean(o.customer?.linkDownSmsEnabled));
      setEditRouterWebIp(o.customer?.routerWebIp || '');
      setEditRouterWebPort(
        o.customer?.routerWebPort !== undefined &&
          o.customer?.routerWebPort !== null &&
          Number.isInteger(o.customer.routerWebPort)
          ? String(o.customer.routerWebPort)
          : ''
      );
      setEditRouterWebProtocol(o.customer?.routerWebProtocol || 'http');
      setEditRouterWebPassword(o.customer?.routerWebPassword || '');
      setShowEditRouterPass(false);
      setInspectorShowRouterPass(false);
      setInspectorCopiedRouterPass(false);
    }
  }

  function openAddTjModal(
    presetPonId?: string,
    presetParentTjId?: string,
    presetArea?: string,
    presetParentPort?: number,
    presetRatio?: string,
    presetName?: string
  ) {
    setEditingTjBox(null);
    setConfirmDeleteTjId(null);
    setDeleteTjError(null);
    const chosenPonId =
      presetPonId ||
      (ponFilter !== 'all'
        ? graph.ponOptions.find((p) => p.id === ponFilter || p.portalPonId === ponFilter)?.portalPonId ||
          pons[0]?.id ||
          ''
        : pons[0]?.id || '');
    setTjPonId(chosenPonId);
    setTjName(presetName || '');
    setTjArea(presetArea || (areaFilter !== 'all' && areaFilter !== '__none__' ? areaFilter : ''));
    setTjParentId(presetParentTjId || '');
    setTjParentPort(
      presetParentPort !== undefined &&
        Number.isInteger(presetParentPort) &&
        presetParentPort >= 1 &&
        presetParentPort <= 32
        ? String(presetParentPort)
        : ''
    );
    setTjRatio(presetRatio !== undefined ? presetRatio : '1:8');
    setTjMeasuredPower('');
    setTjCoreColor('');
    setTjError(null);
    setTjModalOpen(true);
  }

  function openEditTjModal(tj: PonTjBox) {
    setEditingTjBox(tj);
    setConfirmDeleteTjId(null);
    setDeleteTjError(null);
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
    setTjRatio(tj.splitterRatio || '');
    setTjMeasuredPower(
      tj.measuredPowerDbm !== undefined && tj.measuredPowerDbm !== null
        ? String(tj.measuredPowerDbm)
        : ''
    );
    setTjCoreColor(tj.coreColor || '');
    setTjError(null);
    setTjModalOpen(true);
  }

  async function handleConfirmDeleteTj(tjBoxId: string) {
    if (!onDeleteTjBox) return;
    setDeletingTj(true);
    setDeleteTjError(null);
    try {
      await onDeleteTjBox(tjBoxId);
      setConfirmDeleteTjId(null);
      if (editingTjBox?.id === tjBoxId) {
        setTjModalOpen(false);
        setEditingTjBox(null);
      }
      setSelectedNodeId(null);
    } catch (err) {
      setDeleteTjError(err instanceof Error ? err.message : 'Failed to delete TJ Box.');
    } finally {
      setDeletingTj(false);
    }
  }

  async function handleSaveTjModal(e: React.FormEvent) {
    e.preventDefault();
    setTjError(null);
    if (!tjPonId) {
      setTjError('Please select a PON first.');
      return;
    }
    const formatted = formatTjLabel(tjName);
    if (!formatted) {
      setTjError('TJ / Splitter name is required (e.g. TJ-01).');
      return;
    }
    const parsedPower = tjMeasuredPower.trim() ? Number(tjMeasuredPower.trim()) : Number.NaN;
    const validPower =
      Number.isFinite(parsedPower) && parsedPower >= -60 && parsedPower <= 15
        ? Number(parsedPower.toFixed(2))
        : undefined;
    const parsedParentPort = tjParentPort.trim() ? Number(tjParentPort.trim()) : Number.NaN;
    const validParentPort =
      Number.isInteger(parsedParentPort) && parsedParentPort >= 1 && parsedParentPort <= 32
        ? parsedParentPort
        : undefined;

    setTjSaving(true);
    try {
      if (editingTjBox && onUpdateTjBox) {
        await onUpdateTjBox(editingTjBox.id, {
          ponId: tjPonId,
          name: formatted,
          area: tjArea.trim() || '',
          parentTjId: tjParentId.trim() || null,
          parentSplitterPort: validParentPort !== undefined ? validParentPort : null,
          splitterRatio: tjRatio.trim() || null,
          measuredPowerDbm: validPower !== undefined ? validPower : null,
          coreColor: tjCoreColor.trim() || null,
        });
      } else if (onCreateTjBox) {
        await onCreateTjBox({
          ponId: tjPonId,
          name: formatted,
          ...(tjArea.trim() ? { area: tjArea.trim() } : {}),
          ...(tjParentId.trim() ? { parentTjId: tjParentId.trim() } : {}),
          ...(validParentPort !== undefined ? { parentSplitterPort: validParentPort } : {}),
          ...(tjRatio.trim() ? { splitterRatio: tjRatio.trim() } : {}),
          ...(validPower !== undefined ? { measuredPowerDbm: validPower } : {}),
          ...(tjCoreColor.trim() ? { coreColor: tjCoreColor.trim() } : {}),
        });
      }
      setTjModalOpen(false);
    } catch (err) {
      setTjError(err instanceof Error ? err.message : 'Failed to save TJ / Splitter.');
    } finally {
      setTjSaving(false);
    }
  }

  async function handleSaveRootManual(e: React.FormEvent) {
    e.preventDefault();
    if (!onSaveDiagramConfig) return;
    const parsedPower = rootPowerInput.trim() ? Number(rootPowerInput.trim()) : Number.NaN;
    const validPower =
      Number.isFinite(parsedPower) && parsedPower >= -60 && parsedPower <= 20
        ? Number(parsedPower.toFixed(2))
        : null;
    setRootEditSaving(true);
    try {
      await onSaveDiagramConfig(
        {
          rootLabel: rootLabelInput.trim() || 'Core Hub',
          rootPowerDbm: validPower,
        },
        'Core Hub name & manual power saved.'
      );
      setRootEditOpen(false);
    } finally {
      setRootEditSaving(false);
    }
  }

  async function handleSavePonManual(e: React.FormEvent) {
    e.preventDefault();
    if (!onUpdatePon || !selectedNode?.ponData?.portalPonId) return;
    const parsedPower = ponPowerInput.trim() ? Number(ponPowerInput.trim()) : Number.NaN;
    const validPower =
      Number.isFinite(parsedPower) && parsedPower >= -60 && parsedPower <= 20
        ? Number(parsedPower.toFixed(2))
        : null;
    setPonEditSaving(true);
    try {
      await onUpdatePon(selectedNode.ponData.portalPonId, {
        name: ponNameEdit.trim() || selectedNode.ponData.ponName,
        description: ponDescEdit.trim(),
        splitterRatio: ponSplitterEdit.trim() || null,
        measuredPowerDbm: validPower,
        coreColor: ponCoreColorInput.trim() || null,
      });
      setPonEditOpen(false);
    } finally {
      setPonEditSaving(false);
    }
  }

  async function handleSaveCustomerFiber(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedNode || selectedNode.kind !== 'onu' || !selectedNode.onuData?.customer) return;
    if (!onUpdateCustomer && !onAssignCustomers) return;

    const c = selectedNode.onuData.customer;
    const isUnassigning = !editPonId.trim();
    const parsedPower = editManualPowerDbm.trim() ? Number(editManualPowerDbm.trim()) : null;
    const validPower =
      parsedPower !== null && Number.isFinite(parsedPower) && parsedPower >= -60 && parsedPower <= 20
        ? Number(parsedPower.toFixed(2))
        : null;
    const parsedPort = editSplitterPort.trim() ? Number(editSplitterPort.trim()) : null;
    const validPort =
      parsedPort !== null && Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 32
        ? parsedPort
        : null;
    const cleanRouterWebIp = sanitizeRouterWebIp(editRouterWebIp) || null;
    const cleanRouterWebPort = sanitizeRouterWebPort(editRouterWebPort) ?? null;
    const cleanRouterWebPassword = editRouterWebPassword.trim().slice(0, 120) || null;
    const cleanRouterWebProtocol: RouterWebProtocol | null =
      editRouterWebProtocol === 'https' ||
      cleanRouterWebIp !== null ||
      cleanRouterWebPort !== null ||
      cleanRouterWebPassword !== null
        ? editRouterWebProtocol
        : null;

    setEditSaving(true);
    setEditError(null);
    try {
      if (onUpdateCustomer) {
        await onUpdateCustomer(c.id, {
          custId: c.custId,
          name: c.name,
          mobile: c.mobile,
          packageName: c.packageName,
          netBill: c.netBill,
          balance: c.balance,
          expDate: c.expDate,
          status: c.status,
          ponId: isUnassigning ? '' : editPonId.trim(),
          area: isUnassigning ? '' : editArea.trim() || '',
          tjNumber: isUnassigning ? '' : formatTjLabel(editTjNumber) || '',
          splitterPort: isUnassigning ? null : validPort,
          pppoeUsername: c.pppoeUsername,
          onuMac: c.onuMac,
          routerWebIp: cleanRouterWebIp,
          routerWebPort: cleanRouterWebPort,
          routerWebProtocol: cleanRouterWebProtocol,
          routerWebPassword: cleanRouterWebPassword,
          manualPowerDbm: validPower,
          fiberCoreColor: editFiberCoreColor.trim() || null,
          linkDownSmsEnabled: editLinkDownSms,
        });
      } else if (onAssignCustomers) {
        await onAssignCustomers({
          customerIds: [c.id],
          ponId: isUnassigning ? '' : editPonId.trim(),
          unassign: isUnassigning,
          area: isUnassigning ? '' : editArea.trim() || '',
          tjNumber: isUnassigning ? '' : formatTjLabel(editTjNumber) || '',
          splitterPort: isUnassigning ? null : validPort,
          manualPowerDbm: validPower,
          fiberCoreColor: editFiberCoreColor.trim() || null,
        });
      }
      setOnuEditOpen(false);
      if (isUnassigning) {
        setSelectedNodeId(null);
      }
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to update customer fiber details.');
    } finally {
      setEditSaving(false);
    }
  }

  async function handleRemoveCustomerFromPon(customer: Customer) {
    if (!onAssignCustomers && !onUpdateCustomer) return;
    setRemovingFromPon(true);
    setDeleteCustomerError(null);
    setEditError(null);
    try {
      if (onAssignCustomers) {
        await onAssignCustomers({
          customerIds: [customer.id],
          ponId: '',
          unassign: true,
          area: '',
          tjNumber: '',
          splitterPort: null,
        });
      } else if (onUpdateCustomer) {
        await onUpdateCustomer(customer.id, {
          custId: customer.custId,
          name: customer.name,
          mobile: customer.mobile,
          packageName: customer.packageName,
          netBill: customer.netBill,
          balance: customer.balance,
          expDate: customer.expDate,
          status: customer.status,
          ponId: '',
          area: '',
          tjNumber: '',
          splitterPort: null,
          pppoeUsername: customer.pppoeUsername,
          onuMac: customer.onuMac,
          manualPowerDbm: customer.manualPowerDbm ?? null,
          fiberCoreColor: customer.fiberCoreColor || null,
          linkDownSmsEnabled: customer.linkDownSmsEnabled,
        });
      }
      setOnuEditOpen(false);
      setConfirmDeleteCustomerId(null);
      setSelectedNodeId(null);
    } catch (err) {
      setDeleteCustomerError(
        err instanceof Error ? err.message : 'Failed to remove user from PON.'
      );
    } finally {
      setRemovingFromPon(false);
    }
  }

  async function handleConfirmDeleteCustomer(customerId: string) {
    if (!onDeleteCustomer) return;
    setDeletingCustomer(true);
    setDeleteCustomerError(null);
    try {
      await onDeleteCustomer(customerId);
      setConfirmDeleteCustomerId(null);
      setOnuEditOpen(false);
      setSelectedNodeId(null);
    } catch (err) {
      setDeleteCustomerError(err instanceof Error ? err.message : 'Failed to delete customer.');
    } finally {
      setDeletingCustomer(false);
    }
  }

  function openAddPonModal() {
    const nextNum = pons.length + 1;
    setPonNameInput(`PON-${nextNum}`);
    setPonDescInput(`Feeder Port ${nextNum}`);
    setPonSplitterInput('');
    setPonError(null);
    setPonModalOpen(true);
  }

  async function handleSavePonModal(e: React.FormEvent) {
    e.preventDefault();
    if (!onCreatePon) return;
    const trimmed = ponNameInput.trim();
    if (!trimmed) {
      setPonError('PON name is required (e.g. PON-5).');
      return;
    }
    setPonSaving(true);
    setPonError(null);
    try {
      await onCreatePon({
        name: trimmed,
        ...(ponDescInput.trim() ? { description: ponDescInput.trim() } : {}),
        ...(ponSplitterInput.trim() ? { splitterRatio: ponSplitterInput.trim() } : {}),
      });
      setPonModalOpen(false);
    } catch (err) {
      setPonError(err instanceof Error ? err.message : 'Failed to create PON.');
    } finally {
      setPonSaving(false);
    }
  }

  function openAssignToPonOrTjModal(params?: {
    ponId?: string | null;
    tjName?: string;
    area?: string;
    splitterPort?: number | null;
  }) {
    const resolvedPon =
      (params?.ponId && pons.some((p) => p.id === params.ponId) ? params.ponId : '') ||
      (ponFilter !== 'all'
        ? graph.ponOptions.find((p) => p.id === ponFilter || p.portalPonId === ponFilter)
            ?.portalPonId || ''
        : '') ||
      pons[0]?.id ||
      '';
    const ponTjs = resolvedPon ? getTjsForPon(tjBoxes, resolvedPon) : [];
    const presetTj = params?.tjName?.trim() || '';
    const matchedSavedTj = presetTj
      ? ponTjs.find((t) => t.name.toLowerCase() === presetTj.toLowerCase())
      : undefined;
    setAssignPonId(resolvedPon);
    setAssignTjName(matchedSavedTj ? matchedSavedTj.name : presetTj);
    setAssignSplitterPort(
      params?.splitterPort !== undefined &&
        params?.splitterPort !== null &&
        Number.isInteger(params.splitterPort)
        ? String(params.splitterPort)
        : ''
    );
    setAssignCustomTjMode(Boolean(presetTj) && ponTjs.length > 0 && !matchedSavedTj);
    setAssignAreaName(params?.area || matchedSavedTj?.area || '');
    setAssignPowerDbm('');
    setAssignCoreColor('');
    setAssignSearch('');
    setAssignSelectedIds(new Set());
    setAssignError(null);
    setAssignModalOpen(true);
  }

  async function handleSaveAssignToTjModal(e: React.FormEvent) {
    e.preventDefault();
    if (!onAssignCustomers) return;
    if (!assignPonId) {
      setAssignError('Please select a PON first.');
      return;
    }
    if (assignSelectedIds.size === 0) {
      setAssignError('Select at least 1 customer to assign to this PON.');
      return;
    }
    const parsedPower = assignPowerDbm.trim() ? Number(assignPowerDbm.trim()) : Number.NaN;
    const validPower =
      Number.isFinite(parsedPower) && parsedPower >= -60 && parsedPower <= 20
        ? Number(parsedPower.toFixed(2))
        : undefined;
    const parsedAssignPort = assignSplitterPort.trim() ? Number(assignSplitterPort.trim()) : null;
    const validAssignPort =
      parsedAssignPort !== null &&
      Number.isInteger(parsedAssignPort) &&
      parsedAssignPort >= 1 &&
      parsedAssignPort <= 32
        ? parsedAssignPort
        : undefined;
    setAssignSaving(true);
    setAssignError(null);
    try {
      await onAssignCustomers({
        customerIds: Array.from(assignSelectedIds),
        ponId: assignPonId,
        area: assignAreaName.trim(),
        tjNumber: assignTjName.trim() ? formatTjLabel(assignTjName) || assignTjName.trim() : '',
        splitterPort: validAssignPort !== undefined ? validAssignPort : null,
        ...(validPower !== undefined ? { manualPowerDbm: validPower } : {}),
        ...(assignCoreColor.trim() ? { fiberCoreColor: assignCoreColor.trim() } : {}),
      });
      setAssignModalOpen(false);
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Failed to assign customers.');
    } finally {
      setAssignSaving(false);
    }
  }

  function handleMinimapJump(e: React.MouseEvent<HTMLDivElement>) {
    const el = minimapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    const worldX = graph.bounds.minX + relX * graph.bounds.width;
    const worldY = graph.bounds.minY + relY * graph.bounds.height;
    setPan({
      x: Math.round(viewportSize.width / 2 - worldX * zoom),
      y: Math.round(viewportSize.height / 2 - worldY * zoom),
    });
  }

  // Minimap viewport lens coordinates
  const miniLens = useMemo(() => {
    const worldLeft = -pan.x / zoom;
    const worldTop = -pan.y / zoom;
    const worldW = viewportSize.width / zoom;
    const worldH = viewportSize.height / zoom;
    const w = Math.max(1, graph.bounds.width);
    const h = Math.max(1, graph.bounds.height);
    return {
      leftPct: Math.max(-5, Math.min(95, ((worldLeft - graph.bounds.minX) / w) * 100)),
      topPct: Math.max(-5, Math.min(95, ((worldTop - graph.bounds.minY) / h) * 100)),
      widthPct: Math.max(8, Math.min(100, (worldW / w) * 100)),
      heightPct: Math.max(8, Math.min(100, (worldH / h) * 100)),
    };
  }, [
    graph.bounds.height,
    graph.bounds.minX,
    graph.bounds.minY,
    graph.bounds.width,
    pan.x,
    pan.y,
    viewportSize.height,
    viewportSize.width,
    zoom,
  ]);

  const parentTjChoices = useMemo(() => {
    if (!tjPonId) return [];
    return getTjsForPon(tjBoxes, tjPonId).filter((t) => t.id !== editingTjBox?.id);
  }, [editingTjBox?.id, tjBoxes, tjPonId]);

  const upstreamSplitterInfo = useMemo(() => {
    if (!tjPonId) {
      return { label: '', ratio: '', portCount: 0, usedByPort: new Map<number, string>() };
    }
    const parentTj = tjParentId
      ? parentTjChoices.find((t) => t.id === tjParentId)
      : undefined;
    const selectedPon = pons.find((p) => p.id === tjPonId);
    const ratio = parentTj ? parentTj.splitterRatio || '' : selectedPon?.splitterRatio || '';
    const portCount = parseSplitterPortCount(ratio) || 0;
    const label = parentTj ? parentTj.name : selectedPon?.name || 'PON';
    const usedByPort = new Map<number, string>();

    if (portCount > 0) {
      for (const sibling of tjBoxes) {
        if (sibling.ponId !== tjPonId || sibling.id === editingTjBox?.id) continue;
        const siblingParent = sibling.parentTjId || '';
        if (siblingParent !== (tjParentId || '')) continue;
        const graphTjNode = graph.nodes.find(
          (n) => n.kind === 'tj' && n.tjData?.tjBoxId === sibling.id
        );
        const port = sibling.parentSplitterPort ?? graphTjNode?.tjData?.parentPortNumber;
        if (port && port >= 1 && port <= portCount) {
          usedByPort.set(port, `${sibling.name}${sibling.splitterRatio ? ` (${sibling.splitterRatio})` : ''}`);
        }
      }
      for (const cust of customers) {
        if (cust.ponId !== tjPonId) continue;
        const custTj = formatTjLabel(cust.tjNumber);
        if (parentTj) {
          if (!custTj || custTj.toLowerCase() !== parentTj.name.toLowerCase()) continue;
        } else if (custTj) {
          continue;
        }
        if (
          typeof cust.splitterPort === 'number' &&
          Number.isInteger(cust.splitterPort) &&
          cust.splitterPort >= 1 &&
          cust.splitterPort <= portCount &&
          !usedByPort.has(cust.splitterPort)
        ) {
          usedByPort.set(cust.splitterPort, cust.name);
        }
      }
    }

    return { label, ratio, portCount, usedByPort };
  }, [customers, editingTjBox?.id, graph.nodes, parentTjChoices, pons, tjBoxes, tjParentId, tjPonId]);

  const onuEditTjs = useMemo(() => (editPonId ? getTjsForPon(tjBoxes, editPonId) : []), [
    editPonId,
    tjBoxes,
  ]);

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="glass-panel rounded-2xl p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500/20 to-teal-500/20 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300">
              <Network className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-white leading-none">
                  Network Topology
                </h2>
                <span
                  title={
                    networkSummary?.mikrotikPaused
                      ? 'MikroTik monitoring is turned off (paused)'
                      : liveStreamConnected
                        ? '0s Real-Time SSE Streaming Active'
                        : 'Reconnecting live monitoring stream...'
                  }
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-extrabold whitespace-nowrap ${
                    networkSummary?.mikrotikPaused
                      ? 'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-500'
                      : liveStreamConnected
                        ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  <span className="relative flex h-1.5 w-1.5 shrink-0">
                    {liveStreamConnected && !networkSummary?.mikrotikPaused && (
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    )}
                    <span
                      className={`relative inline-flex h-1.5 w-1.5 rounded-full ${
                        networkSummary?.mikrotikPaused
                          ? 'bg-slate-400'
                          : liveStreamConnected
                            ? 'bg-emerald-500'
                            : 'bg-amber-500'
                      }`}
                    />
                  </span>
                  {networkSummary?.mikrotikPaused
                    ? 'Paused'
                    : liveStreamConnected
                      ? '0s Live'
                      : 'Connecting...'}
                </span>
              </div>
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-0.5 font-mono-num">
                {graph.stats.ponCount} PON · {graph.stats.tjCount} TJ · {graph.stats.onuCount} Users
                {graph.stats.portCount > 0 ? ` · ${graph.stats.portCount} Ports` : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onToggleLivePopups && (
              <button
                type="button"
                onClick={onToggleLivePopups}
                title={
                  livePopupsEnabled
                    ? 'In-App Right-Side Live Popups ON (click to pause)'
                    : 'In-App Live Popups Paused (click to enable)'
                }
                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-bold transition-colors ${
                  livePopupsEnabled
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400'
                }`}
              >
                {livePopupsEnabled ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
                <span className="hidden md:inline">
                  {livePopupsEnabled ? 'Popups ON' : 'Popups Off'}
                </span>
              </button>
            )}

            {onPreviewLivePopup && (
              <button
                type="button"
                onClick={onPreviewLivePopup}
                title="Preview right-side live alert popup"
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 px-2.5 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-emerald-400 transition-colors"
              >
                <Zap className="h-3.5 w-3.5 text-amber-500" />
                <span className="hidden lg:inline">Test Popup</span>
              </button>
            )}

            {onSyncNow && (
              <button
                type="button"
                disabled={syncing}
                onClick={async () => {
                  setSyncing(true);
                  try {
                    await onSyncNow();
                  } finally {
                    setSyncing(false);
                  }
                }}
                title="Live Sync"
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/85 dark:bg-slate-800/85 border border-slate-200/90 dark:border-slate-700/80 px-2.5 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 transition-colors disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                <span className="hidden xl:inline">Sync</span>
              </button>
            )}

            <button
              type="button"
              onClick={enterFullScreenFit}
              title="Fit Diagram to Full Screen (Only Diagram)"
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/85 dark:bg-slate-800/85 border border-slate-200/90 dark:border-slate-700/80 px-2.5 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-emerald-500 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors"
            >
              <Maximize2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span className="hidden sm:inline">Fit Full</span>
            </button>

            <div className="h-5 w-px bg-slate-200 dark:bg-slate-700/80 mx-0.5 hidden sm:block" />

            {onAssignCustomers && pons.length > 0 && (
              <button
                type="button"
                onClick={() => openAssignToPonOrTjModal()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-emerald-500 hover:text-emerald-700 dark:hover:text-emerald-300 px-2.5 sm:px-3 py-1.5 text-xs font-bold text-slate-800 dark:text-slate-100 transition-colors"
              >
                <UserPlus className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Assign</span>
              </button>
            )}

            {onCreatePon && (
              <button
                type="button"
                onClick={openAddPonModal}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-indigo-500 hover:text-indigo-700 dark:hover:text-indigo-300 px-2.5 sm:px-3 py-1.5 text-xs font-bold text-slate-800 dark:text-slate-100 transition-colors"
              >
                <Plus className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>PON</span>
              </button>
            )}

            {onCreateTjBox && pons.length > 0 && (
              <button
                type="button"
                onClick={() => openAddTjModal()}
                className="inline-flex items-center gap-1 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:brightness-105 px-3 py-1.5 text-xs font-extrabold text-white shadow-sm shadow-emerald-600/20 transition-all"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>TJ / Splitter</span>
              </button>
            )}
          </div>
        </div>

        {/* Organized Compact Filter & View Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/60 dark:border-slate-700/50">
          {/* PON & Area Selects */}
          <select
            aria-label="Filter diagram by PON"
            value={ponFilter}
            onChange={(e) => {
              setPonFilter(e.target.value);
              setHasAutoFit(false);
            }}
            className="rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white/90 dark:bg-slate-900/90 px-2.5 py-1.5 text-xs font-bold text-slate-800 dark:text-slate-100 outline-none focus:border-emerald-500"
          >
            <option value="all">All PONs ({graph.ponOptions.length})</option>
            {graph.ponOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter diagram by Area"
            value={areaFilter}
            onChange={(e) => {
              setAreaFilter(e.target.value);
              setHasAutoFit(false);
            }}
            className="rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white/90 dark:bg-slate-900/90 px-2.5 py-1.5 text-xs font-bold text-slate-800 dark:text-slate-100 outline-none focus:border-emerald-500"
          >
            <option value="all">All Areas ({areaOptions.length})</option>
            <option value="__none__">No Area Tagged</option>
            {areaOptions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>

          {/* Segmented Online / Offline Switcher */}
          <div className="inline-flex items-center rounded-xl bg-slate-200/70 dark:bg-slate-800/90 p-0.5 border border-slate-200/60 dark:border-slate-700/70">
            {(
              [
                { id: 'all', label: 'All', cls: 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' },
                { id: 'online', label: `Online (${statusPillStats.onlineCount})`, cls: 'bg-emerald-600 text-white shadow-xs' },
                { id: 'offline', label: `Offline (${statusPillStats.offlineCount})`, cls: 'bg-rose-600 text-white shadow-xs' },
              ] as const
            ).map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setStatusFilter(pill.id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-all ${
                    active ? pill.cls : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex items-center gap-1.5 relative">
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              title="Search Node"
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
                searchOpen || searchQuery.trim()
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white/85 dark:bg-slate-800/85 border-slate-200/90 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white'
              }`}
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search</span>
            </button>

            <button
              type="button"
              onClick={() => setArrangeMode((v) => !v)}
              title="Toggle free drag-and-drop node arrangement"
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
                arrangeMode
                  ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'border-slate-200/90 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Move className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {arrangeMode ? (savingLayout ? 'Saving...' : 'Move ON') : 'Locked'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setViewMenuOpen((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
                viewMenuOpen
                  ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-200'
                  : 'border-slate-200/90 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 text-slate-700 dark:text-slate-200 hover:bg-white'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>View</span>
            </button>

            {viewMenuOpen && (
              <div className="absolute right-0 top-10 z-40 w-56 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl shadow-2xl p-2 space-y-1">
                <button
                  type="button"
                  onClick={() => setShowPonLayer((v) => !v)}
                  className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <span className="inline-flex items-center gap-2">
                    <Layers className="h-3.5 w-3.5 text-indigo-500" />
                    PON Column
                  </span>
                  <span className="text-[10.5px] font-extrabold text-emerald-600 dark:text-emerald-400">
                    {showPonLayer ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowCableLabels((v) => !v)}
                  className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <span className="inline-flex items-center gap-2">
                    <Palette className="h-3.5 w-3.5 text-sky-500" />
                    Fiber Core Labels
                  </span>
                  <span className="text-[10.5px] font-extrabold text-emerald-600 dark:text-emerald-400">
                    {showCableLabels ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAllOnus((v) => !v);
                    setCollapsedNodeIds([]);
                  }}
                  className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <span className="inline-flex items-center gap-2">
                    <Users className="h-3.5 w-3.5 text-violet-500" />
                    Show All Users
                  </span>
                  <span className="text-[10.5px] font-extrabold text-emerald-600 dark:text-emerald-400">
                    {showAllOnus ? 'ALL' : 'AUTO'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    fitView();
                    setViewMenuOpen(false);
                  }}
                  className="w-full flex items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Crosshair className="h-3.5 w-3.5 text-emerald-500" />
                  Center &amp; Refit View
                </button>
                {Object.keys(effectivePositions).length > 0 && onSaveDiagramConfig && (
                  <button
                    type="button"
                    disabled={savingLayout}
                    onClick={() => {
                      setViewMenuOpen(false);
                      void handleResetLayout();
                    }}
                    className="w-full flex items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 border-t border-slate-100 dark:border-slate-800 mt-1 pt-2"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset Manual Positions
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Search Drawer */}
        {searchOpen && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/60 dark:border-slate-700/50">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchCursor(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleJumpToNextSearchMatch();
                }}
                placeholder="Search customer, PPPoE ID, MAC, TJ-01, Area, PON..."
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 py-1.5 text-xs font-medium text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
              />
            </div>
            {searchQuery.trim() && (
              <>
                <span className="font-mono-num text-xs font-bold text-blue-700 dark:text-blue-300">
                  {graph.matchingNodeIds.length} match
                  {graph.matchingNodeIds.length === 1 ? '' : 'es'}
                </span>
                {graph.matchingNodeIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleJumpToNextSearchMatch}
                    className="rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
                  >
                    Locate Next
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="rounded-xl bg-slate-200 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Clear
                </button>
              </>
            )}
          </div>
        )}

        {/* PON Branches Overview Strip */}
        {(() => {
          const ponPortNodes = graph.nodes.filter((n) => n.kind === 'pon' && n.ponData);
          if (ponPortNodes.length === 0) return null;
          const activeCount = ponPortNodes.filter(
            (n) => (n.ponData?.onlineOnus ?? 0) > 0 || (n.ponData?.totalOnus ?? 0) > 0
          ).length;
          return (
            <div className="flex items-center gap-1.5 pt-2 border-t border-slate-200/60 dark:border-slate-700/50 overflow-x-auto flex-nowrap pb-0.5">
              <span className="text-[10.5px] font-extrabold uppercase tracking-wide text-slate-500 dark:text-slate-400 mr-1 shrink-0">
                PONs ({activeCount}/{ponPortNodes.length}):
              </span>
              {ponPortNodes.map((pon) => {
                const pd = pon.ponData!;
                const isOnline = pd.onlineOnus > 0;
                const hasAnyOnu = pd.totalOnus > 0;
                const isFocused = ponFilter === pd.branchId || selectedNodeId === pon.id;
                const ponColor = resolveCoreColorInfo(pd.coreColor);
                return (
                  <button
                    key={`strip-${pon.id}`}
                    type="button"
                    onClick={() => {
                      setSelectedNodeId(pon.id);
                      const cx = viewportSize.width / 2;
                      const cy = viewportSize.height / 2;
                      setPan({
                        x: Math.round(cx - (pon.x + pon.width / 2) * zoom),
                        y: Math.round(cy - (pon.y + pon.height / 2) * zoom),
                      });
                    }}
                    title={
                      hasAnyOnu
                        ? `${pon.title}: ${pd.totalOnus} Users Connected (${pd.onlineOnus} Online)`
                        : `${pon.title}: 0 Users Connected`
                    }
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition-all ${
                      isFocused
                        ? 'ring-2 ring-blue-500/40 border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-200'
                        : isOnline
                          ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-500/20'
                          : hasAnyOnu
                            ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20'
                            : 'border-slate-200/90 dark:border-slate-700 bg-white/70 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 hover:border-slate-400'
                    }`}
                  >
                    {ponColor ? (
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0 border border-white/80 dark:border-slate-900"
                        style={{ backgroundColor: ponColor.hex }}
                      />
                    ) : isOnline ? (
                      <span className="relative flex h-2 w-2 shrink-0">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                      </span>
                    ) : (
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          hasAnyOnu ? 'bg-amber-500' : 'bg-slate-400/70'
                        }`}
                      />
                    )}
                    <span className="font-mono-num">{pd.ponPort || pd.ponName}</span>
                    <span className="font-mono-num opacity-85">
                      · {pd.totalOnus} Users
                    </span>
                  </button>
                );
              })}
            </div>
          );
        })()}
      </div>

      {/* Main Canvas + Inspector Layout */}
      <div className="relative flex flex-col xl:flex-row gap-4">
        {/* Interactive Pan/Zoom Graph-Paper Diagram Canvas */}
        {(() => {
          const canvasElement = (
            <div
              ref={viewportRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onWheel={handleCanvasWheel}
              className={`${
                isFullScreen
                  ? 'fixed inset-0 z-[200] w-screen h-screen rounded-none border-0'
                  : 'relative flex-1 rounded-3xl border border-slate-200/90 dark:border-slate-700/80 shadow-xl h-[calc(100dvh-20.5rem)] min-h-[430px] lg:h-[69vh] lg:min-h-[540px]'
              } overflow-hidden select-none touch-none ${
                isPanning ? 'cursor-grabbing' : 'cursor-grab'
              } bg-[#f4f7fc] dark:bg-[#070d19]`}
              style={{
                backgroundImage:
                  'radial-gradient(circle, rgba(100, 116, 139, 0.24) 1.15px, transparent 1.15px)',
                backgroundSize: `${Math.max(14, Math.round(24 * zoom))}px ${Math.max(14, Math.round(24 * zoom))}px`,
                backgroundPosition: `${pan.x}px ${pan.y}px`,
              }}
            >
              {/* Minimal Exit Button in Pure Full-Screen Mode */}
              {isFullScreen && (
                <button
                  type="button"
                  data-diagram-control="true"
                  onClick={exitFullScreen}
                  title="Exit Full Screen (Esc)"
                  aria-label="Exit Full Screen"
                  className="fixed top-3.5 right-3.5 z-[210] flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200/70 dark:border-slate-700/70 bg-white/75 dark:bg-slate-900/75 text-slate-600 dark:text-slate-300 opacity-50 hover:opacity-100 hover:bg-white dark:hover:bg-slate-900 shadow-sm backdrop-blur-sm transition-all"
                >
                  <Minimize2 className="h-4 w-4" />
                </button>
              )}

              {/* Empty State if active filters hide everything below Core Hub */}
              {!isFullScreen && graph.nodes.length <= 1 && (
                <div className="absolute inset-x-0 top-6 z-10 flex justify-center px-4 pointer-events-none">
                  <div className="pointer-events-auto rounded-2xl bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 px-4 py-3 text-center shadow-lg max-w-md">
                    <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      No PON / TJ / Customer branches match your current filters.
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Reset PON/Area/Status filters or add a TJ Box / assign customers to see branches.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setPonFilter('all');
                        setAreaFilter('all');
                        setStatusFilter('all');
                      }}
                      className="mt-2 rounded-lg bg-blue-600 px-3 py-1 text-[11px] font-bold text-white"
                    >
                      Reset Filters
                    </button>
                  </div>
                </div>
              )}

              {/* Clean canvas — no intrusive floating orange banner */}

          {/* Transformed Diagram World */}
          <div
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              transformOrigin: '0 0',
              width: graph.bounds.width,
              height: graph.bounds.height,
            }}
            className="relative"
          >
            {/* SVG Fiber Link Layer */}
            <svg
              width={graph.bounds.width}
              height={graph.bounds.height}
              className="absolute inset-0 overflow-visible pointer-events-none"
            >
              {graph.edges.map((edge) => {
                const hasHighlight = highlightedNodeIdSet.size > 0;
                const isEdgeHighlighted =
                  highlightedNodeIdSet.has(edge.fromId) && highlightedNodeIdSet.has(edge.toId);
                const strokeColor =
                  edge.coreColor || getEdgeStrokeColor(edge.status, isEdgeHighlighted);
                const isPortTargetEdge =
                  /::port::\d+$/.test(edge.toId) || /^P\d+$/.test(edge.label || '');
                const t = isPortTargetEdge ? 0.72 : 0.5;
                const mt = 1 - t;
                const deltaX = Math.max(28, (edge.x2 - edge.x1) * 0.52);
                const cx1 = edge.x1 + deltaX;
                const cx2 = edge.x2 - deltaX;
                const midX =
                  mt * mt * mt * edge.x1 +
                  3 * mt * mt * t * cx1 +
                  3 * mt * t * t * cx2 +
                  t * t * t * edge.x2;
                const midY =
                  mt * mt * mt * edge.y1 +
                  3 * mt * mt * t * edge.y1 +
                  3 * mt * t * t * edge.y2 +
                  t * t * t * edge.y2;
                const edgeBadgeText =
                  edge.label && edge.coreLabel && edge.label.startsWith(edge.coreLabel)
                    ? edge.label
                    : [edge.coreLabel, edge.label].filter(Boolean).join(' · ');

                return (
                  <g
                    key={edge.id}
                    opacity={hasHighlight && !isEdgeHighlighted ? 0.28 : 1}
                    className="transition-opacity duration-150"
                  >
                    <path
                      d={edge.pathD}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={isEdgeHighlighted ? 3.5 : edge.coreColor ? 2.6 : 2}
                      strokeDasharray={edge.status === 'neutral' ? '5 4' : undefined}
                      strokeLinecap="round"
                    />
                    {showCableLabels && edgeBadgeText && (
                      <g transform={`translate(${Math.round(midX)}, ${Math.round(midY)})`}>
                        <rect
                          x={-Math.max(24, edgeBadgeText.length * 3.6 + 8)}
                          y={-9}
                          width={Math.max(48, edgeBadgeText.length * 7.2 + 16)}
                          height={18}
                          rx={6}
                          fill="#ffffff"
                          fillOpacity={0.94}
                          stroke={strokeColor}
                          strokeOpacity={0.55}
                          strokeWidth={1.2}
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize={10}
                          fontWeight={700}
                          fill="#334155"
                        >
                          {edgeBadgeText}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* HTML Node Cards Layer */}
            {graph.nodes.map((node) => {
              const hasHighlight = highlightedNodeIdSet.size > 0;
              const isHighlighted = highlightedNodeIdSet.has(node.id);
              const isSelected = selectedNodeId === node.id;
              const isDimmed = hasHighlight && !isHighlighted && !node.matchesSearch;

              if (node.kind === 'more' && node.moreData) {
                return (
                  <button
                    key={node.id}
                    type="button"
                    data-diagram-node="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSelectNode(node);
                    }}
                    style={{
                      left: node.x,
                      top: node.y,
                      width: node.width,
                      height: node.height,
                    }}
                    className="absolute flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white/95 dark:bg-slate-800/95 px-2.5 text-xs font-extrabold text-slate-700 dark:text-slate-200 shadow-sm hover:border-blue-500 hover:text-blue-600 transition-all"
                  >
                    <span>{node.title}</span>
                  </button>
                );
              }

              const isIdlePort = node.kind === 'port' && !node.portData?.assigned;
              const isAssignedPort = node.kind === 'port' && Boolean(node.portData?.assigned);

              const cardBorderClass = isSelected
                ? 'border-blue-600 ring-2 ring-blue-500/35 shadow-lg'
                : node.matchesSearch
                  ? 'border-amber-500 ring-2 ring-amber-400/50 shadow-lg'
                  : node.kind === 'root'
                    ? 'border-sky-400/80 dark:border-sky-500/60 shadow-md'
                    : node.kind === 'pon'
                      ? 'border-indigo-300 dark:border-indigo-500/50 shadow-sm'
                      : node.kind === 'tj'
                        ? 'border-violet-300 dark:border-violet-500/50 shadow-sm'
                        : isIdlePort
                          ? 'border-dashed border-slate-300 dark:border-slate-600 shadow-xs'
                          : isAssignedPort
                            ? node.status === 'online'
                              ? 'border-emerald-300 dark:border-emerald-600/60 shadow-xs'
                              : 'border-rose-300 dark:border-rose-600/60 shadow-xs'
                            : node.status === 'critical'
                              ? 'border-rose-300 dark:border-rose-600/70 shadow-sm'
                              : node.status === 'warning'
                                ? 'border-amber-300 dark:border-amber-600/70 shadow-sm'
                                : 'border-slate-200 dark:border-slate-700 shadow-xs';

              const nodeCoreColor = resolveCoreColorInfo(
                node.ponData?.coreColor ||
                  node.tjData?.coreColor ||
                  node.portData?.coreColor ||
                  node.onuData?.fiberCoreColor
              );

              return (
                <div
                  key={node.id}
                  data-diagram-node="true"
                  data-node-id={node.id}
                  role="button"
                  tabIndex={0}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                  onPointerDown={(e) => handleNodePointerDown(e, node)}
                  onPointerMove={(e) => handleNodePointerMove(e, node)}
                  onPointerUp={(e) => handleNodePointerUp(e, node)}
                  onPointerCancel={(e) => handleNodePointerUp(e, node)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!arrangeMode) {
                      handleSelectNode(node);
                    }
                  }}
                  onDoubleClick={(e) => {
                    if (!isFullScreen && node.kind === 'port' && node.portData && onAssignCustomers) {
                      e.stopPropagation();
                      openAssignToPonOrTjModal({
                        ponId: node.portData.ponId || pons[0]?.id || '',
                        tjName: node.portData.tjName || '',
                        area: node.portData.area || '',
                        splitterPort: node.portData.portNumber,
                      });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleSelectNode(node);
                    }
                  }}
                  style={{
                    left: node.x,
                    top: node.y,
                    width: node.width,
                    height: node.height,
                  }}
                  className={`absolute flex items-center gap-2 rounded-2xl border ${
                    isIdlePort
                      ? 'bg-slate-50/90 dark:bg-slate-900/75'
                      : 'bg-white/95 dark:bg-slate-900/95'
                  } ${node.kind === 'port' ? 'px-2 py-1.5' : 'px-2.5 py-2'} text-left transition-shadow ${
                    arrangeMode ? 'cursor-move' : 'cursor-pointer'
                  } hover:border-blue-500 ${cardBorderClass} ${
                    isDimmed ? 'opacity-40' : 'opacity-100'
                  }`}
                >
                  {/* Node Left Icon Pill */}
                  <div
                    className={`flex ${
                      node.kind === 'port' ? 'h-7 w-7 rounded-lg' : 'h-9 w-9 rounded-xl'
                    } shrink-0 items-center justify-center font-mono-num text-[11px] font-extrabold ${
                      node.kind === 'root'
                        ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                        : node.kind === 'pon'
                          ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300'
                          : node.kind === 'tj'
                            ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300'
                            : isIdlePort
                              ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                              : node.status === 'online'
                                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                                : 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                    }`}
                  >
                    {node.kind === 'root' && <Server className="h-4.5 w-4.5" />}
                    {node.kind === 'pon' && <Network className="h-4.5 w-4.5" />}
                    {node.kind === 'tj' && <GitBranch className="h-4.5 w-4.5" />}
                    {node.kind === 'port' && node.portData && (
                      <span>P{node.portData.portNumber}</span>
                    )}
                    {node.kind === 'onu' && <Router className="h-4 w-4" />}
                  </div>

                  {/* Node Title & Subline */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {nodeCoreColor && (
                        <span
                          title={`Core: ${nodeCoreColor.shortLabel} ${nodeCoreColor.name}`}
                          className="h-2.5 w-2.5 rounded-full shrink-0 border border-slate-300 dark:border-slate-700"
                          style={{ backgroundColor: nodeCoreColor.hex }}
                        />
                      )}
                      <p className="text-xs font-extrabold text-slate-900 dark:text-white truncate leading-tight">
                        {node.title}
                      </p>
                      {node.badge && (
                        <span
                          className={`inline-flex items-center gap-1 shrink-0 rounded px-1.5 py-0.5 text-[9px] font-extrabold ${
                            node.kind === 'pon' && node.badge.startsWith('ACTIVE')
                              ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300'
                              : (node.kind === 'pon' || node.kind === 'port') && node.badge === 'IDLE'
                                ? 'bg-slate-500/10 border border-slate-300/60 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                                : node.kind === 'pon' && node.badge.includes('DOWN')
                                  ? 'bg-rose-500/15 border border-rose-500/35 text-rose-700 dark:text-rose-300'
                                  : (node.kind === 'onu' && node.badge === 'Online') ||
                                      (node.kind === 'port' && node.badge === 'ON')
                                    ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-rose-500/15 border border-rose-500/35 text-rose-600 dark:text-rose-300'
                          }`}
                        >
                          {(node.kind === 'pon' && node.badge.startsWith('ACTIVE')) ||
                          (node.kind === 'onu' && node.badge === 'Online') ||
                          (node.kind === 'port' && node.badge === 'ON') ? (
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          ) : null}
                          {node.badge}
                        </span>
                      )}
                    </div>
                    <p
                      className={`font-mono-num text-[10.5px] truncate mt-0.5 leading-tight ${
                        node.kind === 'onu' || isAssignedPort
                          ? node.status === 'online'
                            ? 'font-bold text-emerald-700 dark:text-emerald-400'
                            : 'font-bold text-rose-600 dark:text-rose-400'
                          : node.kind === 'pon' && (node.ponData?.onlineOnus ?? 0) > 0
                            ? 'font-bold text-emerald-700 dark:text-emerald-400'
                            : 'font-semibold text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {node.subtitle}
                    </p>
                    {node.meta && (
                      <p className="font-mono-num text-[9.5px] font-semibold text-slate-400 dark:text-slate-500 truncate mt-0.5 leading-tight">
                        {node.meta}
                      </p>
                    )}
                  </div>

                  {/* Right Status Dot + Optional Port Quick-Assign or Branch Collapse Toggle */}
                  <div className="flex flex-col items-end justify-center gap-1 shrink-0">
                    {!isFullScreen &&
                    isIdlePort &&
                    node.portData &&
                    (onAssignCustomers || onCreateTjBox) ? (
                      <div className="flex items-center gap-1">
                        {onAssignCustomers && (
                          <button
                            type="button"
                            data-diagram-control="true"
                            onClick={(e) => {
                              e.stopPropagation();
                              openAssignToPonOrTjModal({
                                ponId: node.portData!.ponId || pons[0]?.id || '',
                                tjName: node.portData!.tjName || '',
                                area: node.portData!.area || '',
                                splitterPort: node.portData!.portNumber,
                              });
                            }}
                            title={`Assign customer to Port ${node.portData.portNumber}`}
                            aria-label={`Assign customer to Port ${node.portData.portNumber}`}
                            className="flex h-6 w-6 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-600 hover:text-white transition-colors"
                          >
                            <UserPlus className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {onCreateTjBox && (
                          <button
                            type="button"
                            data-diagram-control="true"
                            onClick={(e) => {
                              e.stopPropagation();
                              const port = node.portData!;
                              openAddTjModal(
                                port.ponId || pons[0]?.id || '',
                                port.ownerKind === 'tj' ? port.tjBoxId : undefined,
                                port.area || '',
                                port.portNumber,
                                '1:2'
                              );
                            }}
                            title={`Add TJ / splitter on Port ${node.portData.portNumber}`}
                            aria-label={`Add TJ / splitter on Port ${node.portData.portNumber}`}
                            className="flex h-6 w-6 items-center justify-center rounded-lg border border-violet-500/40 bg-violet-500/12 text-violet-700 dark:text-violet-300 hover:bg-violet-600 hover:text-white transition-colors"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ) : node.kind === 'pon' && (node.ponData?.onlineOnus ?? 0) > 0 ? (
                      <span
                        className="relative flex h-2.5 w-2.5"
                        title={`Active PON: ${node.ponData?.totalOnus ?? 0} ONUs connected (${node.ponData?.onlineOnus ?? 0} Online)`}
                      >
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                        <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${getStatusDotClass(node.status)}`} />
                      </span>
                    ) : (
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${getStatusDotClass(node.status)}`}
                        title={`Status: ${node.status}`}
                      />
                    )}
                    {(node.kind === 'pon' || node.kind === 'tj') && node.hasCollapsibleChildren && (
                      <button
                        type="button"
                        data-diagram-control="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleCollapseBranch(node.id);
                        }}
                        title={node.isCollapsed ? 'Expand branch' : 'Collapse branch'}
                        className="flex h-4.5 w-4.5 items-center justify-center rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-blue-600 hover:text-white transition-colors"
                      >
                        {node.isCollapsed ? (
                          <ChevronRight className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Floating Bottom-Left Zoom Controls & Live Minimap (hidden in pure Full-Screen mode) */}
          {!isFullScreen && (
            <div
              data-diagram-control="true"
              className="absolute bottom-3.5 left-3.5 z-20 flex flex-col items-start gap-2.5"
            >
              {/* Vertical Fit / + / - Control Capsule */}
              <div className="flex flex-col items-center rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 shadow-lg overflow-hidden">
                <button
                  type="button"
                  onClick={enterFullScreenFit}
                  title="Fit Diagram to Full Screen View"
                  className="flex h-9 w-10 items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 border-b border-slate-200/80 dark:border-slate-700/70"
                >
                  <Maximize2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => zoomAroundCenter(1.18)}
                  title="Zoom In"
                  className="flex h-9 w-10 items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 border-b border-slate-200/80 dark:border-slate-700/70"
                >
                  <Plus className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => zoomAroundCenter(0.84)}
                  title="Zoom Out"
                  className="flex h-9 w-10 items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Minus className="h-4 w-4" />
                </button>
              </div>

              {/* Interactive Schematic Minimap Thumbnail */}
              <div
                ref={minimapRef}
                onClick={handleMinimapJump}
                title="Click on minimap to pan"
                className="hidden sm:block relative w-40 h-26 rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 shadow-lg overflow-hidden cursor-crosshair"
              >
                <svg
                  viewBox={`${graph.bounds.minX} ${graph.bounds.minY} ${graph.bounds.width} ${graph.bounds.height}`}
                  preserveAspectRatio="xMidYMid meet"
                  className="w-full h-full p-1.5"
                >
                  {graph.edges.map((edge) => (
                    <path
                      key={`mini-${edge.id}`}
                      d={edge.pathD}
                      fill="none"
                      stroke={edge.coreColor || getEdgeStrokeColor(edge.status, false)}
                      strokeWidth={Math.max(4, graph.bounds.width / 180)}
                      strokeOpacity={0.78}
                    />
                  ))}
                  {graph.nodes.map((node) => (
                    <rect
                      key={`mini-${node.id}`}
                      x={node.x}
                      y={node.y}
                      width={node.width}
                      height={node.height}
                      rx={12}
                      fill={
                        node.kind === 'root'
                          ? '#0284c7'
                          : node.kind === 'pon'
                            ? '#4f46e5'
                            : node.kind === 'tj'
                              ? '#7c3aed'
                              : node.kind === 'port' && !node.portData?.assigned
                                ? '#94a3b8'
                                : node.status === 'online'
                                  ? '#10b981'
                                  : '#e11d48'
                      }
                    />
                  ))}
                </svg>
                {/* Viewport Indicator Lens */}
                <div
                  style={{
                    left: `${miniLens.leftPct}%`,
                    top: `${miniLens.topPct}%`,
                    width: `${miniLens.widthPct}%`,
                    height: `${miniLens.heightPct}%`,
                  }}
                  className="absolute rounded border-2 border-blue-600 bg-blue-500/12 pointer-events-none"
                />
              </div>
            </div>
          )}

          {/* Floating Bottom-Right Legend & Core Color Guide + Zoom Readout (hidden in pure Full-Screen mode) */}
          {!isFullScreen && (
            <div
              data-diagram-control="true"
              className="absolute bottom-3.5 right-3.5 z-20 flex flex-col items-end gap-2"
            >
              {coreLegendOpen && (
                <div className="rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 p-2.5 shadow-xl grid grid-cols-3 gap-1.5 text-[10px] font-bold text-slate-700 dark:text-slate-200">
                  {FIBER_CORE_COLORS.map((c) => (
                    <span key={c.id} className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 rounded-full border border-slate-300 dark:border-slate-600 shrink-0"
                        style={{ backgroundColor: c.hex }}
                      />
                      <span>
                        {c.shortLabel} {c.name}
                      </span>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2.5 rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 px-3 py-1.5 shadow-lg text-[10.5px] font-bold text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  Online
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                  Offline
                </span>
                <button
                  type="button"
                  onClick={() => setCoreLegendOpen((v) => !v)}
                  className="inline-flex items-center gap-1 pl-1.5 border-l border-slate-200 dark:border-slate-700 text-indigo-700 dark:text-indigo-300 hover:underline"
                >
                  <Palette className="h-3 w-3" />
                  Cores
                </button>
                <span className="font-mono-num pl-1.5 border-l border-slate-200 dark:border-slate-700 text-slate-500">
                  {Math.round(zoom * 100)}%
                </span>
              </div>
            </div>
          )}
            </div>
          );

          if (isFullScreen && typeof document !== 'undefined') {
            return (
              <>
                <div className="flex-1 h-[68vh] min-h-[540px]" />
                {createPortal(canvasElement, document.body)}
              </>
            );
          }

          return canvasElement;
        })()}

        {/* Selected Node Inspector Panel (Desktop right drawer + Mobile slide-up bottom sheet) */}
        {!isFullScreen && selectedNode && (
          <>
            <div
              onClick={() => {
                setSelectedNodeId(null);
                setOnuEditOpen(false);
              }}
              className="fixed inset-0 z-[140] bg-slate-950/45 backdrop-blur-[2px] xl:hidden"
              aria-hidden="true"
            />
            <aside className="fixed inset-x-0 bottom-0 z-[150] max-h-[80dvh] rounded-t-3xl xl:static xl:z-auto xl:w-[376px] xl:max-h-[69vh] xl:rounded-3xl shrink-0 border border-slate-200/90 dark:border-slate-700/80 bg-white/98 dark:bg-slate-900/98 backdrop-blur-xl p-4 sm:p-5 pb-8 xl:pb-5 shadow-2xl space-y-4 overflow-y-auto">
            <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="min-w-0">
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/12 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                  {selectedNode.kind === 'root'
                    ? 'Core Hub'
                    : selectedNode.kind === 'pon'
                      ? 'PON Port'
                      : selectedNode.kind === 'tj'
                        ? 'TJ / Optical Splitter'
                        : selectedNode.kind === 'port'
                          ? 'Splitter Output Port'
                          : 'ONU / Subscriber'}
                </span>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white mt-1 truncate">
                  {selectedNode.title}
                </h3>
                <p
                  className={`text-xs font-mono-num truncate ${
                    selectedNode.kind === 'onu'
                      ? 'font-bold text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {selectedNode.subtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedNodeId(null);
                  setOnuEditOpen(false);
                }}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Core Hub Inspector */}
            {selectedNode.kind === 'root' && selectedNode.rootData && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 p-3 border border-slate-200/80 dark:border-slate-700/70">
                    <p className="text-[11px] font-semibold text-slate-500">Total Users</p>
                    <p className="font-mono-num text-lg font-extrabold text-slate-900 dark:text-white">
                      {selectedNode.rootData.totalOnus}
                    </p>
                  </div>
                  <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 p-3 border border-emerald-200/80 dark:border-emerald-800/50">
                    <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      Online Users
                    </p>
                    <p className="font-mono-num text-lg font-extrabold text-emerald-700 dark:text-emerald-300">
                      {selectedNode.rootData.onlineOnus}
                    </p>
                  </div>
                  <div className="rounded-xl bg-rose-50 dark:bg-rose-950/30 p-3 border border-rose-200/80 dark:border-rose-800/50">
                    <p className="text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                      Offline
                    </p>
                    <p className="font-mono-num text-lg font-extrabold text-rose-700 dark:text-rose-300">
                      {selectedNode.rootData.offlineOrLos}
                    </p>
                  </div>
                  <div className="rounded-xl bg-sky-50 dark:bg-sky-950/30 p-3 border border-sky-200/80 dark:border-sky-800/50">
                    <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                      Main Fiber Power
                    </p>
                    <p className="font-mono-num text-sm font-extrabold text-sky-700 dark:text-sky-300 mt-0.5">
                      {selectedNode.rootData.rootPowerDbm !== null &&
                      selectedNode.rootData.rootPowerDbm !== undefined
                        ? formatDbm(selectedNode.rootData.rootPowerDbm)
                        : 'Not Set'}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {onAssignCustomers && pons.length > 0 && (
                    <button
                      type="button"
                      onClick={() => openAssignToPonOrTjModal()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3 py-2.5 text-xs font-bold text-white shadow-xs transition-colors"
                    >
                      <UserPlus className="h-3.5 w-3.5 shrink-0" />
                      <span>Assign Users</span>
                    </button>
                  )}
                  {onCreatePon && (
                    <button
                      type="button"
                      onClick={openAddPonModal}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/90 dark:bg-indigo-950/40 hover:bg-indigo-100 px-3 py-2.5 text-xs font-bold text-indigo-700 dark:text-indigo-200 transition-colors"
                    >
                      <Plus className="h-3.5 w-3.5 shrink-0" />
                      <span>Add PON</span>
                    </button>
                  )}
                  {onSaveDiagramConfig && (
                    <button
                      type="button"
                      onClick={() => setRootEditOpen((v) => !v)}
                      className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 px-3 py-2.5 text-xs font-bold text-slate-800 dark:text-slate-100 transition-colors"
                    >
                      <Edit3 className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                      <span>Edit Main Hub &amp; Power</span>
                    </button>
                  )}
                </div>
                {rootEditOpen && onSaveDiagramConfig && (
                  <form
                    onSubmit={handleSaveRootManual}
                    className="rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-3 space-y-2.5 text-xs"
                  >
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                          Core Hub Label
                        </label>
                        <input
                          type="text"
                          value={rootLabelInput}
                          onChange={(e) => setRootLabelInput(e.target.value)}
                          placeholder="Core Hub"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                          Manual Power (dBm)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min={-60}
                          max={20}
                          value={rootPowerInput}
                          onChange={(e) => setRootPowerInput(e.target.value)}
                          placeholder="+4.50"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono-num"
                        />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setRootEditOpen(false)}
                        className="flex-1 rounded-lg border border-slate-300 dark:border-slate-600 px-2.5 py-1.5 text-xs font-bold"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={rootEditSaving}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white"
                      >
                        <Save className="h-3 w-3" />
                        {rootEditSaving ? 'Saving...' : 'Save Hub'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* PON Inspector */}
            {selectedNode.kind === 'pon' && selectedNode.ponData && (
              <div className="space-y-3">
                <div
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-bold ${
                    selectedNode.ponData.onlineOnus > 0
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                      : selectedNode.ponData.totalOnus > 0
                        ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        selectedNode.ponData.onlineOnus > 0
                          ? 'bg-emerald-500 animate-pulse'
                          : selectedNode.ponData.totalOnus > 0
                            ? 'bg-amber-500'
                            : 'bg-slate-400'
                      }`}
                    />
                    {selectedNode.ponData.onlineOnus > 0
                      ? 'PON Port Active'
                      : selectedNode.ponData.totalOnus > 0
                        ? 'PON Offline'
                        : 'PON Port Ready'}
                  </span>
                  <span className="font-mono-num">
                    {selectedNode.ponData.totalOnus} User{selectedNode.ponData.totalOnus === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 p-3 border border-slate-200/80 dark:border-slate-700/70">
                    <p className="text-[11px] font-semibold text-slate-500">Online / Offline</p>
                    <p className="font-mono-num text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {selectedNode.ponData.onlineOnus} Online
                      </span>
                      {' · '}
                      <span className="text-rose-600 dark:text-rose-400">
                        {selectedNode.ponData.offlineOrLos} Offline
                      </span>
                    </p>
                  </div>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 p-3 border border-slate-200/80 dark:border-slate-700/70">
                    <p className="text-[11px] font-semibold text-slate-500">PON Power / Core</p>
                    <p className="font-mono-num text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5 mt-0.5">
                      {resolveCoreColorInfo(selectedNode.ponData.coreColor) && (
                        <span
                          className="h-3 w-3 rounded-full shrink-0 border border-slate-300"
                          style={{
                            backgroundColor: resolveCoreColorInfo(selectedNode.ponData.coreColor)!.hex,
                          }}
                        />
                      )}
                      <span>
                        {selectedNode.ponData.measuredPowerDbm !== null &&
                        selectedNode.ponData.measuredPowerDbm !== undefined
                          ? formatDbm(selectedNode.ponData.measuredPowerDbm)
                          : formatDbm(selectedNode.ponData.avgOnuRxDbm)}
                      </span>
                    </p>
                  </div>
                </div>
                {selectedNode.ponData.areas.length > 0 && (
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 p-3 border border-slate-200/80 dark:border-slate-700/70">
                    <p className="text-[11px] font-bold text-slate-500 mb-1.5">Covered Areas</p>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedNode.ponData.areas.map((a) => (
                        <button
                          key={a}
                          type="button"
                          onClick={() => setAreaFilter(a)}
                          className="inline-flex items-center gap-1 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-0.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:border-blue-500"
                        >
                          <MapPin className="h-3 w-3 text-emerald-600" />
                          {a}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  {onAssignCustomers && (selectedNode.ponData.portalPonId || pons.length > 0) && (
                    <button
                      type="button"
                      onClick={() =>
                        openAssignToPonOrTjModal({
                          ponId: selectedNode.ponData!.portalPonId || pons[0]?.id || '',
                        })
                      }
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3 py-2.5 text-xs font-bold text-white shadow-xs transition-colors"
                    >
                      <UserPlus className="h-3.5 w-3.5 shrink-0" />
                      <span>Assign Users</span>
                    </button>
                  )}
                  {onCreateTjBox && selectedNode.ponData.portalPonId && (
                    <button
                      type="button"
                      onClick={() => openAddTjModal(selectedNode.ponData!.portalPonId!)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/90 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 px-3 py-2.5 text-xs font-bold text-indigo-700 dark:text-indigo-200 transition-colors"
                    >
                      <Plus className="h-3.5 w-3.5 shrink-0" />
                      <span>Add TJ Box</span>
                    </button>
                  )}
                  {onUpdatePon && selectedNode.ponData.portalPonId && (
                    <button
                      type="button"
                      onClick={() => setPonEditOpen((v) => !v)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 px-3 py-2.5 text-xs font-bold text-slate-800 dark:text-slate-100 transition-colors"
                    >
                      <Edit3 className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                      <span>Power &amp; Core</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setPonFilter((prev) =>
                        prev === selectedNode.ponData!.branchId
                          ? 'all'
                          : selectedNode.ponData!.branchId
                      )
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-emerald-500 px-3 py-2.5 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors"
                  >
                    <Crosshair className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span>
                      {ponFilter === selectedNode.ponData.branchId ? 'Show All' : 'Focus PON'}
                    </span>
                  </button>
                </div>

                {/* Users inside this PON */}
                {(() => {
                  const ponUsers = graph.nodes.filter(
                    (n) =>
                      n.kind === 'onu' &&
                      n.onuData &&
                      (selectedNode.ponData?.portalPonId
                        ? n.onuData.ponId === selectedNode.ponData.portalPonId
                        : n.onuData.ponName === selectedNode.ponData?.ponName)
                  );
                  const filteredPonUsers = ponUsers.filter((n) => {
                    const q = ponUserSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      n.title.toLowerCase().includes(q) ||
                      n.subtitle.toLowerCase().includes(q) ||
                      (n.onuData?.tjLabel || '').toLowerCase().includes(q)
                    );
                  });
                  return (
                    <div className="rounded-2xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                          <Users className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                          Users in {selectedNode.ponData!.ponName} ({ponUsers.length})
                        </span>
                        {onOpenPonView && (
                          <button
                            type="button"
                            onClick={onOpenPonView}
                            className="text-[10.5px] font-bold text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            Open PON Page →
                          </button>
                        )}
                      </div>
                      {ponUsers.length > 4 && (
                        <input
                          type="text"
                          value={ponUserSearch}
                          onChange={(e) => setPonUserSearch(e.target.value)}
                          placeholder="Filter users in this PON..."
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] outline-none focus:border-blue-500"
                        />
                      )}
                      {filteredPonUsers.length === 0 ? (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 py-2 text-center">
                          No users assigned to {selectedNode.ponData!.ponName} yet.
                        </p>
                      ) : (
                        <div className="max-h-44 overflow-y-auto space-y-1.5 pr-0.5">
                          {filteredPonUsers.map((n) => {
                            const isOnline = n.status === 'online';
                            return (
                              <button
                                key={`pon-u-${n.id}`}
                                type="button"
                                onClick={() => {
                                  handleSelectNode(n);
                                  centerOnNode(n, 0.9);
                                }}
                                className="w-full flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-left hover:border-blue-500 transition-colors"
                              >
                                <div className="min-w-0">
                                  <p className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                                    {n.title}
                                  </p>
                                  <p className="font-mono-num text-[10px] text-slate-500 truncate">
                                    {n.subtitle}
                                    {n.onuData?.tjLabel ? ` · ${n.onuData.tjLabel}` : ''}
                                  </p>
                                </div>
                                <span
                                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                                    isOnline
                                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                  }`}
                                >
                                  {isOnline ? 'Online' : 'Offline'}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {ponEditOpen && onUpdatePon && selectedNode.ponData.portalPonId && (
                  <form
                    onSubmit={handleSavePonManual}
                    className="rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-3 space-y-2.5 text-xs"
                  >
                    <div className="grid grid-cols-1 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                          Splitter Ratio on {selectedNode.ponData.ponName} (Creates Port Nodes)
                        </label>
                        <select
                          value={ponSplitterEdit}
                          onChange={(e) => setPonSplitterEdit(e.target.value)}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-bold"
                        >
                          {SPLITTER_RATIOS.map((r) => (
                            <option key={r || 'none'} value={r}>
                              {r ? `Splitter ${r} (${r.split(':')[1]} Ports)` : 'No Splitter on PON'}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                          PON Power (dBm)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min={-60}
                          max={20}
                          value={ponPowerInput}
                          onChange={(e) => setPonPowerInput(e.target.value)}
                          placeholder="+3.20"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                          Feeder Core Color
                        </label>
                        <select
                          value={ponCoreColorInput}
                          onChange={(e) => setPonCoreColorInput(e.target.value)}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-bold"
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
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setPonEditOpen(false)}
                        className="flex-1 rounded-lg border border-slate-300 dark:border-slate-600 px-2.5 py-1.5 text-xs font-bold"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={ponEditSaving}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white"
                      >
                        <Save className="h-3 w-3" />
                        {ponEditSaving ? 'Saving...' : 'Save PON'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* TJ / Splitter Inspector */}
            {selectedNode.kind === 'tj' && selectedNode.tjData && (
              <div className="space-y-3">
                <div className="rounded-xl bg-violet-50/70 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800/50 p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-violet-800 dark:text-violet-300">
                      Optical Power &amp; Core Color
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-extrabold ${getSignalBadgeClass(
                        selectedNode.tjData.signalLevel
                      )}`}
                    >
                      {selectedNode.tjData.signalLabel}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <p className="text-[10.5px] text-slate-500">Users Status</p>
                      <p className="font-mono-num font-extrabold text-slate-900 dark:text-white">
                        <span className="text-emerald-600 dark:text-emerald-400">
                          {selectedNode.tjData.onlineOnus} Online
                        </span>
                        {' · '}
                        <span className="text-rose-600 dark:text-rose-400">
                          {selectedNode.tjData.offlineOrLos} Offline
                        </span>
                      </p>
                    </div>
                    <div>
                      <p className="text-[10.5px] text-slate-500">Manual TJ Power</p>
                      <p className="font-mono-num font-extrabold text-slate-900 dark:text-white">
                        {formatDbm(
                          selectedNode.tjData.measuredPowerDbm ?? selectedNode.tjData.bestOnuRxDbm
                        )}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10.5px] text-slate-500">PON · Area</p>
                      <p className="font-bold text-slate-800 dark:text-slate-100">
                        {selectedNode.tjData.ponName}
                        {selectedNode.tjData.area ? ` · ${selectedNode.tjData.area}` : ''}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10.5px] text-slate-500">Splitter · Core</p>
                      <p className="font-mono-num font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                        {resolveCoreColorInfo(selectedNode.tjData.coreColor) && (
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0 border border-slate-300"
                            style={{
                              backgroundColor: resolveCoreColorInfo(selectedNode.tjData.coreColor)!.hex,
                            }}
                          />
                        )}
                        <span>
                          {selectedNode.tjData.splitterRatio || 'Standard'}
                          {selectedNode.tjData.parentPortNumber
                            ? ` · Core P${selectedNode.tjData.parentPortNumber}`
                            : ''}
                          {resolveCoreColorInfo(selectedNode.tjData.coreColor)
                            ? ` · ${resolveCoreColorInfo(selectedNode.tjData.coreColor)!.name}`
                            : ''}
                        </span>
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {selectedNode.tjData.tjBox && onUpdateTjBox ? (
                    <button
                      type="button"
                      onClick={() => openEditTjModal(selectedNode.tjData!.tjBox!)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-3 py-2 text-xs font-bold"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit TJ / Splitter
                    </button>
                  ) : (
                    !selectedNode.tjData.tjBox &&
                    onCreateTjBox &&
                    selectedNode.tjData.ponId && (
                      <button
                        type="button"
                        onClick={() =>
                          openAddTjModal(
                            selectedNode.tjData!.ponId || '',
                            undefined,
                            selectedNode.tjData!.area,
                            undefined,
                            '1:4',
                            selectedNode.tjData!.name
                          )
                        }
                        className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-3 py-2 text-xs font-bold"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Set TJ / Splitter
                      </button>
                    )
                  )}
                  {selectedNode.tjData.tjBox && onCreateTjBox && (
                    <button
                      type="button"
                      onClick={() =>
                        openAddTjModal(
                          selectedNode.tjData!.ponId || '',
                          selectedNode.tjData!.tjBox!.id,
                          selectedNode.tjData!.area
                        )
                      }
                      className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-violet-600 text-white px-3 py-2 text-xs font-bold hover:bg-violet-700"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Sub-Splitter
                    </button>
                  )}
                  {selectedNode.tjData.tjBox && onDeleteTjBox && (
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = selectedNode.tjData!.tjBox!.id;
                        setDeleteTjError(null);
                        setConfirmDeleteTjId((prev) => (prev === targetId ? null : targetId));
                      }}
                      aria-label={`Delete ${selectedNode.tjData.name}`}
                      title={`Delete ${selectedNode.tjData.name}`}
                      className="inline-flex items-center justify-center rounded-xl border border-rose-300 dark:border-rose-700 px-2.5 py-2 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {selectedNode.tjData.tjBox &&
                  confirmDeleteTjId === selectedNode.tjData.tjBox.id &&
                  onDeleteTjBox && (
                    <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 space-y-2 text-xs">
                      <p className="font-bold text-rose-700 dark:text-rose-300">
                        Delete {selectedNode.tjData.name} from {selectedNode.tjData.ponName}?
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300">
                        এর অধীনে থাকা সাব-স্প্লিটার ও কাস্টমাররা PON-এ অক্ষত থাকবে।
                      </p>
                      {deleteTjError && (
                        <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                          {deleteTjError}
                        </p>
                      )}
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={deletingTj}
                          onClick={() => setConfirmDeleteTjId(null)}
                          className="flex-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={deletingTj}
                          onClick={() =>
                            void handleConfirmDeleteTj(selectedNode.tjData!.tjBox!.id)
                          }
                          className="flex-1 rounded-lg bg-rose-600 hover:bg-rose-700 py-1.5 text-xs font-bold text-white disabled:opacity-60"
                        >
                          {deletingTj ? 'Deleting...' : 'Confirm Delete'}
                        </button>
                      </div>
                    </div>
                  )}

                {/* Full Clickable User List Inside This TJ */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                      <Users className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      Users in {selectedNode.tjData.name} ({selectedNode.tjData.users.length})
                    </span>
                    {onAssignCustomers && (selectedNode.tjData.ponId || pons.length > 0) && (
                      <button
                        type="button"
                        onClick={() =>
                          openAssignToPonOrTjModal({
                            ponId: selectedNode.tjData!.ponId || pons[0]?.id || '',
                            tjName: selectedNode.tjData!.name,
                            area: selectedNode.tjData!.area,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[10.5px] font-bold text-white hover:bg-emerald-700"
                      >
                        <UserPlus className="h-3 w-3" />
                        Assign Users
                      </button>
                    )}
                  </div>

                  {selectedNode.tjData.users.length > 4 && (
                    <input
                      type="text"
                      value={tjUserSearch}
                      onChange={(e) => setTjUserSearch(e.target.value)}
                      placeholder="Filter users in this TJ..."
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] outline-none focus:border-blue-500"
                    />
                  )}

                  {selectedNode.tjData.users.length === 0 ? (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 py-2 text-center">
                      No users connected to {selectedNode.tjData.name} yet.
                    </p>
                  ) : (
                    <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5">
                      {selectedNode.tjData.users
                        .filter((u) => {
                          const q = tjUserSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            (u.customer?.name || '').toLowerCase().includes(q) ||
                            (u.customer?.custId || '').toLowerCase().includes(q) ||
                            (u.pppoeUsername || '').toLowerCase().includes(q) ||
                            (u.macOrSn || '').toLowerCase().includes(q)
                          );
                        })
                        .map((u) => {
                          const isOnline = u.linkStatus === 'Online' || u.pppoeOnline === true;
                          const displayName =
                            u.customer?.name || u.pppoeUsername || u.macOrSn || 'Subscriber';

                          return (
                            <button
                              key={u.key}
                              type="button"
                              onClick={() => {
                                const targetNode = nodeMap.get(u.key);
                                if (targetNode) {
                                  handleSelectNode(targetNode);
                                  centerOnNode(targetNode, 0.9);
                                }
                              }}
                              className="w-full flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white dark:bg-slate-900 px-2.5 py-2 text-left hover:border-blue-500 transition-colors"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`h-2 w-2 rounded-full shrink-0 ${
                                      isOnline ? 'bg-emerald-500' : 'bg-rose-500'
                                    }`}
                                  />
                                  <p className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                                    {displayName}
                                  </p>
                                </div>
                                <p className="font-mono-num text-[10.5px] font-bold text-emerald-700 dark:text-emerald-400 truncate mt-0.5">
                                  {u.pppoeUsername || u.customer?.custId || u.macOrSn || u.statusLabel}
                                </p>
                              </div>
                              <div className="text-right shrink-0 font-mono-num">
                                <span
                                  className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                                    isOnline
                                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                  }`}
                                >
                                  {isOnline ? 'Online' : 'Offline'}
                                </span>
                                {u.onuRxDbm !== null && (
                                  <p className="text-[10px] text-slate-500 mt-0.5">
                                    {formatDbm(u.onuRxDbm)}
                                  </p>
                                )}
                              </div>
                            </button>
                          );
                        })}
                    </div>
                  )}
                </div>

                {onOpenPonView && !selectedNode.tjData.tjBox && (
                  <button
                    type="button"
                    onClick={onOpenPonView}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    Create Official TJ Record in PON View
                  </button>
                )}
              </div>
            )}

            {/* Splitter Output Port Inspector */}
            {selectedNode.kind === 'port' && selectedNode.portData && (() => {
              const pd = selectedNode.portData;
              return (
                <div className="space-y-3 text-xs">
                  <div
                    className={`rounded-2xl border p-3 space-y-2 ${
                      !pd.assigned
                        ? 'border-dashed border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800/60'
                        : selectedNode.status === 'online'
                          ? 'border-emerald-500/35 bg-emerald-500/10'
                          : 'border-rose-500/35 bg-rose-500/10'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-extrabold text-slate-900 dark:text-white font-mono-num">
                        Port {pd.portNumber} of {pd.totalPorts} ({pd.splitterRatio})
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                          !pd.assigned
                            ? 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                            : selectedNode.status === 'online'
                              ? 'bg-emerald-600 text-white'
                              : 'bg-rose-600 text-white'
                        }`}
                      >
                        {pd.assigned ? pd.statusLabel : 'Idle · ফাঁকা'}
                      </span>
                    </div>
                    <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      {pd.ponName}
                      {pd.tjName ? ` → ${pd.tjName}` : ''}
                      {pd.area ? ` · ${pd.area}` : ''}
                    </p>
                  </div>

                  {pd.assigned && pd.customer ? (
                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-2">
                      <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                        Connected User
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          const targetCust = nodeMap.get(`cust::${pd.customer!.id}`);
                          if (targetCust) {
                            handleSelectNode(targetCust);
                            centerOnNode(targetCust, 0.92);
                          }
                        }}
                        className="w-full flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-left hover:border-blue-500"
                      >
                        <div className="min-w-0">
                          <p className="font-extrabold text-slate-900 dark:text-white truncate">
                            {pd.customer.name}
                          </p>
                          <p className="font-mono-num text-[10.5px] text-emerald-700 dark:text-emerald-400 truncate">
                            {pd.customer.pppoeUsername || pd.customer.custId}
                          </p>
                        </div>
                        <span className="text-[11px] font-bold text-blue-600 dark:text-blue-400 shrink-0">
                          Open →
                        </span>
                      </button>
                      {(onAssignCustomers || onUpdateCustomer) && (
                        <button
                          type="button"
                          disabled={removingFromPon}
                          onClick={() => void handleRemoveCustomerFromPon(pd.customer!)}
                          className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-60"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                          {removingFromPon ? 'Removing...' : 'Remove User from PON'}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3 text-[11px] text-slate-600 dark:text-slate-300">
                      এই পোর্টটি বর্তমানে ফাঁকা আছে — ভবিষ্যতের নতুন বা বর্তমান যেকোনো ইউজারকে এই পোর্টে সরাসরি কানেক্ট করতে পারবেন।
                    </div>
                  )}

                  {onAssignCustomers && (pd.ponId || pons.length > 0) && (
                    <button
                      type="button"
                      onClick={() =>
                        openAssignToPonOrTjModal({
                          ponId: pd.ponId || pons[0]?.id || '',
                          tjName: pd.tjName || '',
                          area: pd.area || '',
                          splitterPort: pd.portNumber,
                        })
                      }
                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3 py-2.5 text-xs font-bold text-white shadow-sm"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      {pd.assigned
                        ? `Reassign User to Port ${pd.portNumber}`
                        : `Assign User to Port ${pd.portNumber}`}
                    </button>
                  )}

                  {!pd.assigned && onCreateTjBox && (pd.ponId || pons.length > 0) && (
                    <button
                      type="button"
                      onClick={() =>
                        openAddTjModal(
                          pd.ponId || pons[0]?.id || '',
                          pd.ownerKind === 'tj' ? pd.tjBoxId : undefined,
                          pd.area || '',
                          pd.portNumber,
                          '1:2'
                        )
                      }
                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-violet-600 hover:bg-violet-700 px-3 py-2.5 text-xs font-bold text-white shadow-sm"
                    >
                      <GitBranch className="h-3.5 w-3.5" />
                      Add TJ / Splitter on Core P{pd.portNumber}
                    </button>
                  )}

                  {pd.ownerKind === 'tj' &&
                    pd.tjBoxId &&
                    onUpdateTjBox &&
                    (() => {
                      const parentTjBox = tjBoxes.find((t) => t.id === pd.tjBoxId);
                      if (!parentTjBox) return null;
                      return (
                        <button
                          type="button"
                          onClick={() => openEditTjModal(parentTjBox)}
                          className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 hover:border-blue-500"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit {parentTjBox.name} Splitter ({parentTjBox.splitterRatio || 'Standard'})
                        </button>
                      );
                    })()}

                  {pd.ownerKind === 'pon' &&
                    pd.ponId &&
                    onUpdatePon &&
                    (() => {
                      const ponNode = nodeMap.get(`pon::${pd.ponId}`);
                      if (!ponNode) return null;
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            handleSelectNode(ponNode);
                            setPonEditOpen(true);
                          }}
                          className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 hover:border-blue-500"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit {pd.ponName} Splitter ({pd.splitterRatio})
                        </button>
                      );
                    })()}
                </div>
              );
            })()}

            {/* ONU / Subscriber Inspector */}
            {selectedNode.kind === 'onu' && selectedNode.onuData && (
              <div className="space-y-3 text-xs">
                {/* Connection Path & Live Online/Offline Status */}
                <div className="rounded-2xl bg-sky-50/80 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/50 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-sky-900 dark:text-sky-200">
                      PON &amp; Connection Status
                    </span>
                    <span
                      className={`font-mono-num rounded-full px-2.5 py-0.5 text-[11px] font-extrabold text-white ${
                        selectedNode.status === 'online' ? 'bg-emerald-600' : 'bg-rose-600'
                      }`}
                    >
                      {selectedNode.status === 'online' ? 'Online' : 'Offline'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    <span className="rounded-md bg-white dark:bg-slate-900 px-2 py-0.5 border border-slate-200 dark:border-slate-700">
                      {selectedNode.onuData.ponPort || selectedNode.onuData.ponName}
                    </span>
                    <span>→</span>
                    <span className="rounded-md bg-white dark:bg-slate-900 px-2 py-0.5 border border-slate-200 dark:border-slate-700">
                      {selectedNode.onuData.tjLabel || 'Direct'}
                    </span>
                  </div>
                  {selectedNode.onuData.area && (
                    <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                      Area: {selectedNode.onuData.area}
                    </p>
                  )}
                </div>

                {/* Optical & Session Telemetry */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 p-2.5 border border-slate-200/80 dark:border-slate-700/70">
                    {(() => {
                      const d = selectedNode.onuData!;
                      const effectiveDbm = d.manualPowerDbm ?? d.onuRxDbm;
                      const sig = classifyOpticalSignal(effectiveDbm);
                      const badgeTone =
                        effectiveDbm !== null && effectiveDbm !== undefined
                          ? sig.level === 'good'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                            : sig.level === 'weak'
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                              : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                          : selectedNode.status === 'online'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
                      return (
                        <>
                          <p className="text-[10.5px] font-semibold text-slate-500">
                            Manual Power (dBm)
                          </p>
                          <p className="font-mono-num text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">
                            {formatDbm(effectiveDbm)}
                          </p>
                          <span
                            className={`mt-1 inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${badgeTone}`}
                          >
                            {effectiveDbm !== null && effectiveDbm !== undefined
                              ? sig.label
                              : selectedNode.status === 'online'
                                ? 'Online'
                                : 'Offline'}
                          </span>
                        </>
                      );
                    })()}
                  </div>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 p-2.5 border border-slate-200/80 dark:border-slate-700/70">
                    {selectedNode.onuData.tjDistanceMeters !== null &&
                      selectedNode.onuData.tjDistanceMeters !== undefined && (
                        <div className="mb-1.5 pb-1.5 border-b border-slate-200/70 dark:border-slate-700/70">
                          <p className="text-[10px] font-semibold text-slate-500">TJ Drop Distance</p>
                          <p className="font-mono-num text-xs font-extrabold text-teal-700 dark:text-teal-300">
                            {formatDistanceMeters(selectedNode.onuData.tjDistanceMeters)}
                          </p>
                        </div>
                      )}
                    <p className="text-[10.5px] font-semibold text-slate-500">Fiber Core Color</p>
                    {(() => {
                      const coreInfo = resolveCoreColorInfo(selectedNode.onuData.fiberCoreColor);
                      return (
                        <div className="mt-1 flex items-center gap-1.5">
                          <span
                            className="h-3.5 w-3.5 rounded-full border border-slate-300 dark:border-slate-600 shrink-0"
                            style={{ backgroundColor: coreInfo ? coreInfo.hex : '#94a3b8' }}
                          />
                          <span className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                            {coreInfo ? `${coreInfo.shortLabel} · ${coreInfo.name}` : 'Auto / Default'}
                          </span>
                        </div>
                      );
                    })()}
                    {selectedNode.onuData.customer && onUpdateCustomer && (
                      <button
                        type="button"
                        onClick={() => {
                          const c = selectedNode.onuData!.customer!;
                          const nextVal = !c.linkDownSmsEnabled;
                          setEditLinkDownSms(nextVal);
                          void onUpdateCustomer(c.id, {
                            custId: c.custId,
                            name: c.name,
                            mobile: c.mobile,
                            packageName: c.packageName,
                            netBill: c.netBill,
                            balance: c.balance,
                            expDate: c.expDate,
                            status: c.status,
                            linkDownSmsEnabled: nextVal,
                          });
                        }}
                        className={`mt-1.5 inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border ${
                          selectedNode.onuData.customer.linkDownSmsEnabled
                            ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-700 dark:text-emerald-300'
                            : 'bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-500'
                        }`}
                      >
                        {selectedNode.onuData.customer.linkDownSmsEnabled ? (
                          <Bell className="h-3 w-3" />
                        ) : (
                          <BellOff className="h-3 w-3" />
                        )}
                        {selectedNode.onuData.customer.linkDownSmsEnabled
                          ? 'Link-Down Alert ON'
                          : 'Link-Down Alert OFF'}
                      </button>
                    )}
                  </div>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 p-2.5 border border-slate-200/80 dark:border-slate-700/70">
                    <p className="text-[10.5px] font-semibold text-slate-500">MikroTik Status &amp; Time</p>
                    <p className="font-mono-num text-[11px] font-bold text-slate-900 dark:text-white mt-0.5 flex items-center gap-1">
                      <Wifi className="h-3 w-3 text-emerald-500" />
                      {selectedNode.onuData.pppoeOnline === true
                        ? 'Online'
                        : selectedNode.onuData.pppoeOnline === false
                          ? 'Offline'
                          : 'Unlinked'}
                    </p>
                    <p className="font-mono-num text-[10px] text-slate-500 mt-0.5">
                      {selectedNode.onuData.pppoeOnline === false
                        ? `Down: ${selectedNode.onuData.lastLog || '—'}`
                        : `Up: ${selectedNode.onuData.uptime || '—'}`}
                    </p>
                  </div>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 p-2.5 border border-slate-200/80 dark:border-slate-700/70">
                    <p className="text-[10.5px] font-semibold text-slate-500">Upload / Download</p>
                    <p className="font-mono-num text-[11px] font-bold text-sky-600 dark:text-sky-300 mt-0.5 flex items-center gap-1">
                      <ArrowUp className="h-3 w-3" />
                      {formatBytesCompact(selectedNode.onuData.uploadBytes)}
                    </p>
                    <p className="font-mono-num text-[11px] font-bold text-indigo-600 dark:text-indigo-300 flex items-center gap-1">
                      <ArrowDown className="h-3 w-3" />
                      {formatBytesCompact(selectedNode.onuData.downloadBytes)}
                    </p>
                  </div>
                </div>

                {/* Router Web Login Access */}
                {(() => {
                  const cust = selectedNode.onuData?.customer;
                  const routerLink = buildCustomerRouterWebLink({
                    liveIp: selectedNode.onuData?.ipAddress,
                    customIp: cust?.routerWebIp,
                    port: cust?.routerWebPort,
                    protocol: cust?.routerWebProtocol,
                  });
                  const savedPass = cust?.routerWebPassword?.trim() || '';
                  if (!routerLink && !cust?.routerWebPort && !savedPass && !cust) return null;
                  return (
                    <div className="rounded-xl bg-sky-50/75 dark:bg-sky-950/30 p-3 border border-sky-200/80 dark:border-sky-800/60 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-sky-900 dark:text-sky-200">
                          <Globe className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                          Router Web Login
                        </span>
                        {cust && onUpdateCustomer && !onuEditOpen && (
                          <button
                            type="button"
                            onClick={() => setOnuEditOpen(true)}
                            className="text-[10.5px] font-bold text-sky-700 dark:text-sky-300 hover:underline"
                          >
                            {cust.routerWebPort || savedPass ? 'Edit Port/Pass' : '+ Add Port/Pass'}
                          </button>
                        )}
                      </div>

                      {routerLink ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <a
                            href={routerLink.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`flex-1 min-w-[155px] inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 font-mono-num text-[11px] font-extrabold text-white shadow-sm transition-colors ${
                              routerLink.protocol === 'https'
                                ? 'bg-emerald-600 hover:bg-emerald-700'
                                : 'bg-sky-600 hover:bg-sky-700'
                            }`}
                          >
                            <span className="uppercase">{routerLink.protocol}://</span>
                            <span className="truncate">{routerLink.displayAddress}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                          <a
                            href={routerLink.alternateUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`Open via ${routerLink.alternateProtocol.toUpperCase()}: ${routerLink.alternateUrl}`}
                            className="inline-flex items-center gap-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[10.5px] font-extrabold uppercase text-slate-700 dark:text-slate-200 hover:border-emerald-500"
                          >
                            {routerLink.alternateProtocol}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {cust?.routerWebPort
                            ? `Saved Port :${cust.routerWebPort} (${(cust.routerWebProtocol || 'http').toUpperCase()}) · Live IP অপেক্ষায়`
                            : 'Live IP পাওয়া যায়নি (অনলাইন হলে অটো IP আসবে বা Edit-এ Custom IP দিন)।'}
                        </p>
                      )}

                      {savedPass && (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5">
                          <span className="inline-flex items-center gap-1.5 font-mono-num text-[11px] font-bold text-amber-900 dark:text-amber-200 truncate">
                            <KeyRound className="h-3 w-3 shrink-0" />
                            <span>{inspectorShowRouterPass ? savedPass : '••••••••'}</span>
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => setInspectorShowRouterPass((v) => !v)}
                              className="rounded-md p-1 text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                              title={inspectorShowRouterPass ? 'Hide password' : 'Show password'}
                            >
                              {inspectorShowRouterPass ? (
                                <EyeOff className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await copyRouterPasswordText(savedPass);
                                if (ok) {
                                  setInspectorCopiedRouterPass(true);
                                  window.setTimeout(() => setInspectorCopiedRouterPass(false), 1800);
                                }
                              }}
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-extrabold ${
                                inspectorCopiedRouterPass
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-amber-500/25 hover:bg-amber-500/35 text-amber-900 dark:text-amber-100'
                              }`}
                            >
                              {inspectorCopiedRouterPass ? (
                                <Check className="h-3 w-3" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              {inspectorCopiedRouterPass ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Linked Billing Customer Details + Call / WhatsApp */}
                {selectedNode.onuData.customer && (
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 p-3 border border-slate-200/80 dark:border-slate-700/70 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="font-extrabold text-slate-900 dark:text-white">
                          {selectedNode.onuData.customer.name}
                        </p>
                        <p className="font-mono-num text-[11px] text-slate-500">
                          ID: {selectedNode.onuData.customer.custId} ·{' '}
                          {selectedNode.onuData.customer.packageName} · Due:{' '}
                          {formatTaka(getCustomerDueAmount(selectedNode.onuData.customer))}
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                          selectedNode.onuData.userAccountStatus === 'Expired'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        }`}
                      >
                        {selectedNode.onuData.userAccountStatus ||
                          selectedNode.onuData.customer.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Expiry: {formatLongDate(selectedNode.onuData.customer.expDate)} (
                      {getDaysUntilExpiry(
                        selectedNode.onuData.customer.expDate,
                        referenceDate
                      )}{' '}
                      days)
                    </p>
                    <div className="flex gap-2">
                      <a
                        href={`tel:${sanitizePhoneForTel(selectedNode.onuData.customer.mobile)}`}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Call
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          const cust = selectedNode.onuData!.customer!;
                          const isExpired = getDaysUntilExpiry(cust.expDate, referenceDate) < 0;
                          onOpenWhatsApp({
                            title: isExpired
                              ? `Expired Notice — ${cust.name}`
                              : `Due Reminder — ${cust.name}`,
                            subtitle: `ID: ${cust.custId} · Mobile: ${cust.mobile} · Exp: ${formatLongDate(cust.expDate)}`,
                            recipientMobile: cust.mobile,
                            message: buildCustomerReminderMessage(cust, referenceDate),
                          });
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-xl bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        WhatsApp
                      </button>
                    </div>
                  </div>
                )}

                {/* Move / Remove from PON / Edit Fiber / Delete Customer */}
                {selectedNode.onuData.customer &&
                  (onUpdateCustomer || onAssignCustomers || onDeleteCustomer) && (() => {
                    const inspCust = selectedNode.onuData!.customer!;
                    const hasPonTag = Boolean(
                      selectedNode.onuData!.ponId ||
                        inspCust.ponId ||
                        selectedNode.onuData!.tjLabel ||
                        inspCust.tjNumber ||
                        selectedNode.onuData!.area ||
                        inspCust.area
                    );
                    return (
                      <div className="pt-1 space-y-2">
                        {!onuEditOpen ? (
                          <div className="flex flex-wrap gap-2">
                            {(onUpdateCustomer || onAssignCustomers) && (
                              <button
                                type="button"
                                onClick={() => setOnuEditOpen(true)}
                                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-3 py-2 text-xs font-bold"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                                Move / Edit PON &amp; Fiber
                              </button>
                            )}
                            {(onAssignCustomers || onUpdateCustomer) && hasPonTag && (
                              <button
                                type="button"
                                disabled={removingFromPon || deletingCustomer}
                                onClick={() => void handleRemoveCustomerFromPon(inspCust)}
                                className="inline-flex items-center justify-center gap-1 rounded-xl border border-amber-300 dark:border-amber-700 px-2.5 py-2 text-xs font-bold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-60"
                              >
                                <UserMinus className="h-3.5 w-3.5" />
                                {removingFromPon ? '...' : 'Remove from PON'}
                              </button>
                            )}
                            {onDeleteCustomer && (
                              <button
                                type="button"
                                disabled={deletingCustomer || removingFromPon}
                                onClick={() => {
                                  setDeleteCustomerError(null);
                                  setConfirmDeleteCustomerId((prev) =>
                                    prev === inspCust.id ? null : inspCust.id
                                  );
                                }}
                                aria-label={`Delete ${inspCust.name}`}
                                title={`Delete ${inspCust.name}`}
                                className="inline-flex items-center justify-center gap-1 rounded-xl border border-rose-300 dark:border-rose-700 px-2.5 py-2 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-60"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Delete
                              </button>
                            )}
                          </div>
                        ) : (
                          <form
                            onSubmit={handleSaveCustomerFiber}
                            className="rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-3 space-y-2.5"
                          >
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                                  PON Group
                                </label>
                                <select
                                  aria-label="Move customer PON"
                                  value={editPonId}
                                  onChange={(e) => {
                                    setEditPonId(e.target.value);
                                    setEditTjNumber('');
                                    setEditArea('');
                                    setEditSplitterPort('');
                                  }}
                                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-semibold"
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
                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                              TJ Box
                            </label>
                            {onuEditTjs.length > 0 ? (
                              <select
                                value={editTjNumber}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setEditTjNumber(val);
                                  const match = onuEditTjs.find(
                                    (t) => t.name.toLowerCase() === val.toLowerCase()
                                  );
                                  if (match?.area && !editArea.trim()) setEditArea(match.area);
                                }}
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-semibold"
                              >
                                <option value="">-- Select TJ --</option>
                                {onuEditTjs.map((t) => (
                                  <option key={t.id} value={t.name}>
                                    {t.name}
                                    {t.area ? ` (${t.area})` : ''}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={editTjNumber}
                                onChange={(e) => setEditTjNumber(e.target.value)}
                                placeholder="TJ-01"
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-semibold"
                              />
                            )}
                          </div>
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                            Area
                          </label>
                          <input
                            type="text"
                            value={editArea}
                            onChange={(e) => setEditArea(e.target.value)}
                            placeholder="e.g. Rupsha East"
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-semibold"
                          />
                        </div>
                        {(() => {
                          const matchedTj = onuEditTjs.find(
                            (t) =>
                              t.name.toLowerCase() ===
                              (formatTjLabel(editTjNumber) || editTjNumber).trim().toLowerCase()
                          );
                          const matchedPon = pons.find((p) => p.id === editPonId);
                          const ratio =
                            matchedTj?.splitterRatio ||
                            (!editTjNumber.trim() ? matchedPon?.splitterRatio : undefined);
                          const portCount = parseSplitterPortCount(ratio);
                          if (!portCount) return null;
                          return (
                            <div>
                              <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                                Splitter Port ({ratio})
                              </label>
                              <select
                                value={editSplitterPort}
                                onChange={(e) => setEditSplitterPort(e.target.value)}
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono-num font-bold"
                              >
                                <option value="">Auto Next Free Port</option>
                                {Array.from({ length: portCount }, (_, idx) => idx + 1).map((pNum) => (
                                  <option key={pNum} value={String(pNum)}>
                                    Port {pNum}
                                  </option>
                                ))}
                              </select>
                            </div>
                          );
                        })()}
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                              Manual Power (dBm)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min={-60}
                              max={20}
                              value={editManualPowerDbm}
                              onChange={(e) => setEditManualPowerDbm(e.target.value)}
                              placeholder="-19.50"
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-mono-num"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                              Fiber Core Color
                            </label>
                            <select
                              value={editFiberCoreColor}
                              onChange={(e) => setEditFiberCoreColor(e.target.value)}
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold"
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
                        <div className="rounded-xl border border-sky-500/25 bg-sky-500/[0.06] p-2.5 space-y-2">
                          <p className="text-[10.5px] font-extrabold text-sky-900 dark:text-sky-200 flex items-center gap-1">
                            <Globe className="h-3 w-3" />
                            Router Web Login (Port · HTTPS · Password)
                          </p>
                          <div className="grid grid-cols-3 gap-1.5">
                            <div>
                              <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                                Protocol
                              </label>
                              <select
                                value={editRouterWebProtocol}
                                onChange={(e) =>
                                  setEditRouterWebProtocol(
                                    e.target.value === 'https' ? 'https' : 'http'
                                  )
                                }
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-xs font-bold uppercase"
                              >
                                <option value="http">http://</option>
                                <option value="https">https://</option>
                              </select>
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                                Login Port
                              </label>
                              <input
                                type="text"
                                inputMode="numeric"
                                value={editRouterWebPort}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  if (raw.includes('://') || raw.includes('.')) {
                                    const parsed = parseRouterWebEndpointInput(raw);
                                    if (parsed.protocol) setEditRouterWebProtocol(parsed.protocol);
                                    if (parsed.port !== undefined) {
                                      setEditRouterWebPort(String(parsed.port));
                                    }
                                    if (parsed.ip) setEditRouterWebIp(parsed.ip);
                                    return;
                                  }
                                  setEditRouterWebPort(raw.replace(/[^\d]/g, '').slice(0, 5));
                                }}
                                placeholder="2020"
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-mono-num"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                                Web Pass
                              </label>
                              <div className="relative">
                                <input
                                  type={showEditRouterPass ? 'text' : 'password'}
                                  value={editRouterWebPassword}
                                  onChange={(e) => setEditRouterWebPassword(e.target.value)}
                                  placeholder="S1234567"
                                  autoComplete="off"
                                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-2 pr-6 py-1 text-xs font-mono-num"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowEditRouterPass((v) => !v)}
                                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500"
                                >
                                  {showEditRouterPass ? (
                                    <EyeOff className="h-3 w-3" />
                                  ) : (
                                    <Eye className="h-3 w-3" />
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                              Custom IP (Optional — blank = Live IP)
                            </label>
                            <input
                              type="text"
                              value={editRouterWebIp}
                              onChange={(e) => {
                                const raw = e.target.value;
                                if (raw.includes('://') || /:\d{1,5}\/?$/.test(raw.trim())) {
                                  const parsed = parseRouterWebEndpointInput(raw);
                                  if (parsed.protocol) setEditRouterWebProtocol(parsed.protocol);
                                  if (parsed.port !== undefined) {
                                    setEditRouterWebPort(String(parsed.port));
                                  }
                                  if (parsed.ip) {
                                    setEditRouterWebIp(parsed.ip);
                                    return;
                                  }
                                }
                                setEditRouterWebIp(raw);
                              }}
                              placeholder={selectedNode.onuData?.ipAddress || '172.19.112.194'}
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-mono-num"
                            />
                          </div>
                        </div>
                        <label className="flex items-center gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-bold text-slate-800 dark:text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editLinkDownSms}
                            onChange={(e) => setEditLinkDownSms(e.target.checked)}
                            className="h-3.5 w-3.5 accent-emerald-600 rounded"
                          />
                          Link-Down SMS/Alert for this customer
                        </label>
                        {editError && (
                          <p className="text-[11px] font-bold text-rose-600">{editError}</p>
                        )}
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setOnuEditOpen(false)}
                            className="flex-1 rounded-lg border border-slate-300 dark:border-slate-600 px-2.5 py-1.5 text-xs font-bold"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={editSaving}
                            className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white"
                          >
                            <Save className="h-3 w-3" />
                            {editSaving ? 'Saving...' : 'Save'}
                          </button>
                        </div>
                      </form>
                    )}

                    {deleteCustomerError && (
                      <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                        {deleteCustomerError}
                      </p>
                    )}

                    {confirmDeleteCustomerId === inspCust.id && onDeleteCustomer && (
                      <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 space-y-2 text-xs">
                        <p className="font-bold text-rose-700 dark:text-rose-300">
                          Permanently delete {inspCust.name} ({inspCust.custId})?
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={deletingCustomer}
                            onClick={() => setConfirmDeleteCustomerId(null)}
                            className="flex-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={deletingCustomer}
                            onClick={() => void handleConfirmDeleteCustomer(inspCust.id)}
                            className="flex-1 rounded-lg bg-rose-600 hover:bg-rose-700 py-1.5 text-xs font-bold text-white disabled:opacity-60"
                          >
                            {deletingCustomer ? 'Deleting...' : 'Confirm Delete'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
                })()}
              </div>
            )}
          </aside>
          </>
        )}
      </div>

      {/* Add / Edit TJ or Cascaded Sub-Splitter Modal */}
      {tjModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm p-4"
          onClick={() => setTjModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 sm:p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-300">
                  <Radio className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    {editingTjBox ? `Edit ${editingTjBox.name}` : 'Add TJ / Optical Splitter'}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Connect TJ box to PON or chain under a parent Splitter (1:4 → 1:8)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTjModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveTjModal} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    PON Port / Group *
                  </label>
                  <select
                    value={tjPonId}
                    onChange={(e) => {
                      setTjPonId(e.target.value);
                      setTjParentId('');
                      setTjParentPort('');
                    }}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-bold"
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
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Splitter Ratio
                  </label>
                  <select
                    value={tjRatio}
                    onChange={(e) => setTjRatio(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-bold"
                  >
                    {SPLITTER_RATIOS.map((r) => (
                      <option key={r || 'none'} value={r}>
                        {r ? `Splitter ${r}` : 'No Splitter (Plain TJ)'}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    TJ / Splitter Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={tjName}
                    onChange={(e) => setTjName(e.target.value)}
                    placeholder="e.g. TJ-01"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Area Name
                  </label>
                  <input
                    type="text"
                    value={tjArea}
                    onChange={(e) => setTjArea(e.target.value)}
                    placeholder="e.g. Rupsha East"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-bold"
                  />
                </div>
              </div>

              <div className={upstreamSplitterInfo.portCount > 0 ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : ''}>
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Parent TJ / Upstream Splitter (Optional)
                  </label>
                  <select
                    value={tjParentId}
                    onChange={(e) => {
                      setTjParentId(e.target.value);
                      setTjParentPort('');
                    }}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold"
                  >
                    <option value="">Direct under PON port</option>
                    {parentTjChoices.map((pt) => (
                      <option key={pt.id} value={pt.id}>
                        Under {pt.name}
                        {pt.splitterRatio ? ` (${pt.splitterRatio})` : ''}
                        {pt.area ? ` · ${pt.area}` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                {upstreamSplitterInfo.portCount > 0 && (
                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Parent Core / Port ({upstreamSplitterInfo.ratio})
                    </label>
                    <select
                      value={tjParentPort}
                      onChange={(e) => setTjParentPort(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num font-bold"
                    >
                      <option value="">Auto (Next Free Core)</option>
                      {Array.from(
                        { length: Math.max(upstreamSplitterInfo.portCount, Number(tjParentPort) || 0) },
                        (_, idx) => idx + 1
                      ).map((pNum) => {
                        const usedBy = upstreamSplitterInfo.usedByPort.get(pNum);
                        return (
                          <option key={pNum} value={String(pNum)}>
                            Core P{pNum}
                            {usedBy ? ` · Used by ${usedBy}` : ' · Free'}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}
              </div>

              {upstreamSplitterInfo.portCount > 0 && (
                <p className="rounded-xl bg-violet-500/10 border border-violet-500/25 px-3 py-2 text-[11px] font-semibold text-violet-700 dark:text-violet-300">
                  1 core of {upstreamSplitterInfo.label} ({upstreamSplitterInfo.ratio}) feeds this splitter —{' '}
                  {Math.max(0, upstreamSplitterInfo.portCount - 1)} direct cores stay on{' '}
                  {upstreamSplitterInfo.label}.
                </p>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  TJ Power Meter (dBm)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min={-60}
                  max={15}
                  value={tjMeasuredPower}
                  onChange={(e) => setTjMeasuredPower(e.target.value)}
                  placeholder="-18.50"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                  Fiber Core Color (TIA-598)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTjCoreColor('')}
                    className={`rounded-lg border px-2 py-1 text-[11px] font-bold ${
                      !tjCoreColor
                        ? 'border-blue-500 bg-blue-500/15 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    Auto
                  </button>
                  {FIBER_CORE_COLORS.map((c) => {
                    const active = tjCoreColor.toLowerCase() === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setTjCoreColor(c.id)}
                        title={`${c.shortLabel} ${c.name}`}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-bold ${
                          active
                            ? 'border-blue-600 ring-2 ring-blue-500/35 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        <span
                          className="h-2.5 w-2.5 rounded-full border border-slate-300 dark:border-slate-600"
                          style={{ backgroundColor: c.hex }}
                        />
                        {c.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>

              {(tjError || deleteTjError) && (
                <p className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs font-bold text-rose-600 dark:text-rose-400">
                  {tjError || deleteTjError}
                </p>
              )}

              {editingTjBox && onDeleteTjBox && confirmDeleteTjId === editingTjBox.id && (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-rose-700 dark:text-rose-300">
                    Confirm delete {editingTjBox.name}?
                  </span>
                  <div className="flex gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={deletingTj}
                      onClick={() => setConfirmDeleteTjId(null)}
                      className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-bold"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={deletingTj}
                      onClick={() => void handleConfirmDeleteTj(editingTjBox.id)}
                      className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-[11px] font-bold text-white"
                    >
                      {deletingTj ? 'Deleting...' : 'Delete'}
                    </button>
                  </div>
                </div>
              )}

              <div className="flex gap-2.5 pt-2">
                {editingTjBox && onDeleteTjBox && confirmDeleteTjId !== editingTjBox.id && (
                  <button
                    type="button"
                    disabled={tjSaving || deletingTj}
                    onClick={() => {
                      setDeleteTjError(null);
                      setConfirmDeleteTjId(editingTjBox.id);
                    }}
                    aria-label={`Delete ${editingTjBox.name} inside modal`}
                    className="inline-flex items-center justify-center rounded-xl border border-rose-300 dark:border-rose-700 px-3 py-2.5 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setTjModalOpen(false)}
                  className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 py-2.5 text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={tjSaving || deletingTj}
                  className="flex-1 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 py-2.5 text-xs font-bold text-white shadow-md shadow-indigo-600/25 disabled:opacity-60"
                >
                  {tjSaving ? 'Saving...' : editingTjBox ? 'Save Changes' : 'Create TJ / Splitter'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create New PON Modal */}
      {ponModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm p-4"
          onClick={() => setPonModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                  <Network className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Add New PON Port
                  </h3>
                  <p className="text-[11px] text-slate-500">Connects under Core Hub on diagram</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPonModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSavePonModal} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  PON Name *
                </label>
                <input
                  type="text"
                  required
                  value={ponNameInput}
                  onChange={(e) => setPonNameInput(e.target.value)}
                  placeholder="e.g. PON-5 or EPON0/5"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-bold"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Description / Port Note
                </label>
                <input
                  type="text"
                  value={ponDescInput}
                  onChange={(e) => setPonDescInput(e.target.value)}
                  placeholder="e.g. Feeder Port 5"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Splitter Ratio (Optional)
                </label>
                <select
                  value={ponSplitterInput}
                  onChange={(e) => setPonSplitterInput(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-bold"
                >
                  {SPLITTER_RATIOS.map((r) => (
                    <option key={r || 'none'} value={r}>
                      {r ? `Splitter ${r} (${r.split(':')[1]} Ports)` : 'No Splitter on PON'}
                    </option>
                  ))}
                </select>
              </div>
              {ponError && (
                <p className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs font-bold text-rose-600">
                  {ponError}
                </p>
              )}
              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setPonModalOpen(false)}
                  className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 py-2 text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={ponSaving}
                  className="flex-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 py-2 text-xs font-bold text-white disabled:opacity-60"
                >
                  {ponSaving ? 'Creating...' : 'Create PON'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Customers Directly To PON / TJ Modal */}
      {assignModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm p-4"
          onClick={() => setAssignModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Assign Users to {pons.find((p) => p.id === assignPonId)?.name || 'PON'}
                  {assignTjName ? ` · ${assignTjName}` : ''}
                  {assignSplitterPort ? ` · Port ${assignSplitterPort}` : ''}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Selected users are automatically added to this PON and appear on the diagram.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAssignModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAssignToTjModal} className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Target PON *
                  </label>
                  <select
                    required
                    value={assignPonId}
                    onChange={(e) => {
                      const nextPonId = e.target.value;
                      setAssignPonId(nextPonId);
                      setAssignTjName('');
                      setAssignCustomTjMode(false);
                    }}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-xs font-bold"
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
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    TJ / Splitter (Optional)
                  </label>
                  {(() => {
                    const ponTjs = assignPonId ? getTjsForPon(tjBoxes, assignPonId) : [];
                    if (ponTjs.length > 0 && !assignCustomTjMode) {
                      return (
                        <select
                          value={assignTjName}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '__custom__') {
                              setAssignCustomTjMode(true);
                              setAssignTjName('');
                              return;
                            }
                            setAssignTjName(val);
                            const match = ponTjs.find((t) => t.name === val);
                            if (match?.area && !assignAreaName.trim()) {
                              setAssignAreaName(match.area);
                            }
                          }}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-xs font-bold"
                        >
                          <option value="">Direct under PON (No TJ)</option>
                          {ponTjs.map((t) => (
                            <option key={t.id} value={t.name}>
                              {t.name}
                              {t.area ? ` (${t.area})` : ''}
                            </option>
                          ))}
                          <option value="__custom__">+ Type TJ Name...</option>
                        </select>
                      );
                    }
                    return (
                      <div className="flex gap-1">
                        <input
                          type="text"
                          value={assignTjName}
                          onChange={(e) => setAssignTjName(e.target.value)}
                          placeholder="Direct or TJ-01"
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-xs font-bold"
                        />
                        {ponTjs.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setAssignCustomTjMode(false)}
                            className="rounded-xl border border-slate-200 dark:border-slate-700 px-2 text-[10px] font-bold"
                          >
                            List
                          </button>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <label className="block text-[10.5px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Area (Optional)
                  </label>
                  <input
                    type="text"
                    value={assignAreaName}
                    onChange={(e) => setAssignAreaName(e.target.value)}
                    placeholder="e.g. Bazar Road"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Splitter Port
                  </label>
                  {(() => {
                    const ponTjs = assignPonId ? getTjsForPon(tjBoxes, assignPonId) : [];
                    const matchedTj = ponTjs.find(
                      (t) =>
                        t.name.toLowerCase() ===
                        (formatTjLabel(assignTjName) || assignTjName).trim().toLowerCase()
                    );
                    const matchedPon = pons.find((p) => p.id === assignPonId);
                    const ratio =
                      matchedTj?.splitterRatio ||
                      (!assignTjName.trim() ? matchedPon?.splitterRatio : undefined);
                    const portCount = parseSplitterPortCount(ratio) || 0;
                    if (portCount <= 0 && !assignSplitterPort) {
                      return (
                        <input
                          type="number"
                          min={1}
                          max={32}
                          value={assignSplitterPort}
                          onChange={(e) => setAssignSplitterPort(e.target.value)}
                          placeholder="Auto"
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono-num"
                        />
                      );
                    }
                    const maxPorts = Math.max(portCount, Number(assignSplitterPort) || 0);
                    const tjPortFeeders = new Map<number, string>();
                    for (const gNode of graph.nodes) {
                      if (gNode.kind !== 'tj' || !gNode.tjData?.parentPortNumber) continue;
                      if (gNode.tjData.ponId !== assignPonId) continue;
                      if (matchedTj) {
                        if (gNode.tjData.tjBox?.parentTjId === matchedTj.id) {
                          tjPortFeeders.set(gNode.tjData.parentPortNumber, gNode.tjData.name);
                        }
                      } else if (!assignTjName.trim() && !gNode.tjData.tjBox?.parentTjId) {
                        tjPortFeeders.set(gNode.tjData.parentPortNumber, gNode.tjData.name);
                      }
                    }
                    return (
                      <select
                        value={assignSplitterPort}
                        onChange={(e) => setAssignSplitterPort(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-xs font-mono-num font-bold"
                      >
                        <option value="">Auto</option>
                        {Array.from({ length: maxPorts }, (_, idx) => idx + 1).map((pNum) => {
                          const childTjName = tjPortFeeders.get(pNum);
                          return (
                            <option key={pNum} value={String(pNum)} disabled={Boolean(childTjName)}>
                              Port {pNum}
                              {childTjName ? ` (Feeds ${childTjName})` : ''}
                            </option>
                          );
                        })}
                      </select>
                    );
                  })()}
                </div>
                <div>
                  <label className="block text-[10.5px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Power (dBm)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min={-60}
                    max={20}
                    value={assignPowerDbm}
                    onChange={(e) => setAssignPowerDbm(e.target.value)}
                    placeholder="-19.50"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Core Color
                  </label>
                  <select
                    value={assignCoreColor}
                    onChange={(e) => setAssignCoreColor(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-xs font-semibold"
                  >
                    <option value="">Auto</option>
                    {FIBER_CORE_COLORS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.shortLabel} · {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <input
                  type="search"
                  value={assignSearch}
                  onChange={(e) => setAssignSearch(e.target.value)}
                  placeholder="Search customer by Name, ID, PPPoE, Mobile..."
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold"
                />
              </div>

              <div className="max-h-52 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-700">
                {customers
                  .filter((c) => {
                    const q = assignSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      c.name.toLowerCase().includes(q) ||
                      c.custId.toLowerCase().includes(q) ||
                      c.mobile.toLowerCase().includes(q) ||
                      (c.pppoeUsername || '').toLowerCase().includes(q)
                    );
                  })
                  .slice(0, 150)
                  .map((c) => {
                    const checked = assignSelectedIds.has(c.id);
                    const matchedSession = findMatchingSessionForCustomer(
                      c,
                      mikrotikSessions,
                      sessionIndex
                    );
                    const isOnline = Boolean(matchedSession?.online);
                    const currentPonName = c.ponId
                      ? pons.find((p) => p.id === c.ponId)?.name
                      : null;
                    return (
                      <label
                        key={c.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 cursor-pointer hover:bg-emerald-500/[0.06] text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setAssignSelectedIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(c.id)) next.delete(c.id);
                                else next.add(c.id);
                                return next;
                              })
                            }
                            className="h-3.5 w-3.5 rounded accent-emerald-600"
                          />
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900 dark:text-white truncate">
                              {c.name}
                            </p>
                            <p className="font-mono-num text-[10.5px] font-bold text-emerald-700 dark:text-emerald-400 truncate">
                              {c.pppoeUsername || c.custId}
                            </p>
                            <p className="font-mono-num text-[10px] text-slate-500 truncate">
                              ID: {c.custId} · {c.mobile}
                              {currentPonName ? ` · ${currentPonName}` : ' · Unassigned'}
                              {c.tjNumber ? ` · ${c.tjNumber}` : ''}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                            isOnline
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {isOnline ? 'Online' : 'Offline'}
                        </span>
                      </label>
                    );
                  })}
                {customers.length === 0 && (
                  <p className="p-4 text-center text-xs text-slate-500">No billing customers yet.</p>
                )}
              </div>

              {assignError && (
                <p className="text-xs font-bold text-rose-600">{assignError}</p>
              )}

              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setAssignModalOpen(false)}
                  className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 py-2 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={assignSaving}
                  className="flex-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 py-2 text-xs font-bold text-white disabled:opacity-60"
                >
                  {assignSaving ? 'Assigning...' : `Assign (${assignSelectedIds.size})`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
