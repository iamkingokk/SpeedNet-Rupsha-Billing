import type { Customer, PonArea, PonGroup, PonTjBox } from '../types/portal';
import {
  getCustomerDueAmount,
  getEffectiveCustomerStatus,
  sortCustomersByExpiryAsc,
} from './billing.js';

export const DEFAULT_PON_SEEDS: Array<{ id: string; name: string; description: string }> = [
  { id: 'pon-1', name: 'PON-1', description: 'Feeder Port 1' },
  { id: 'pon-2', name: 'PON-2', description: 'Feeder Port 2' },
  { id: 'pon-3', name: 'PON-3', description: 'Feeder Port 3' },
  { id: 'pon-4', name: 'PON-4', description: 'Feeder Port 4' },
];

export function createDefaultPonGroups(createdAt: string = new Date().toISOString()): PonGroup[] {
  return DEFAULT_PON_SEEDS.map((seed) => ({
    id: seed.id,
    name: seed.name,
    description: seed.description,
    createdAt,
  }));
}

export function getAreasForPon(areas: PonArea[], ponId: string): PonArea[] {
  return areas.filter((a) => a.ponId === ponId);
}

export function getTjsForPon(tjBoxes: PonTjBox[], ponId: string): PonTjBox[] {
  return tjBoxes
    .filter((t) => t.ponId === ponId)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/**
 * Resolves a customer's effective PON ID:
 * 1. Direct customer.ponId if it matches an existing PON.
 * 2. Fallback: if the customer's area string uniquely matches an Area belonging to a PON.
 * 3. Fallback: if the customer's tjNumber uniquely matches a saved PonTjBox belonging to a PON.
 */
export function resolveCustomerPonId(
  customer: Pick<Customer, 'ponId' | 'area' | 'tjNumber'>,
  pons: PonGroup[],
  areas: PonArea[],
  tjBoxes: PonTjBox[] = []
): string | null {
  const ponSet = new Set(pons.map((p) => p.id));
  if (customer.ponId && ponSet.has(customer.ponId)) {
    return customer.ponId;
  }
  const areaNorm = String(customer.area || '').trim().toLowerCase();
  if (areaNorm) {
    const matchingAreas = areas.filter(
      (a) => a.name.trim().toLowerCase() === areaNorm && ponSet.has(a.ponId)
    );
    if (matchingAreas.length === 1) {
      return matchingAreas[0].ponId;
    }
  }
  const tjNorm = (formatTjLabel(customer.tjNumber) || '').toLowerCase();
  if (tjNorm && tjBoxes.length > 0) {
    const matchingTjs = tjBoxes.filter(
      (t) =>
        (formatTjLabel(t.name) || t.name.trim()).toLowerCase() === tjNorm &&
        ponSet.has(t.ponId)
    );
    if (matchingTjs.length === 1) {
      return matchingTjs[0].ponId;
    }
  }
  return null;
}

export interface AreaSummary {
  area: PonArea;
  customerCount: number;
  activeCount: number;
  dueCount: number;
  expiredCount: number;
  totalBill: number;
  totalDue: number;
}

export interface PonSummary {
  pon: PonGroup;
  areas: AreaSummary[];
  customerCount: number;
  activeCount: number;
  dueCount: number;
  expiredCount: number;
  totalBill: number;
  totalDue: number;
}

export interface PonOverviewSummary {
  ponSummaries: PonSummary[];
  unassignedCount: number;
  unassignedDue: number;
  totalAssignedCount: number;
  totalAreasCount: number;
}

export function summarizePonGroups(
  pons: PonGroup[],
  areas: PonArea[],
  customers: Customer[],
  referenceDate: string
): PonOverviewSummary {
  const areaStatsMap = new Map<
    string,
    {
      customerCount: number;
      activeCount: number;
      dueCount: number;
      expiredCount: number;
      totalBill: number;
      totalDue: number;
    }
  >();

  const ponStatsMap = new Map<
    string,
    {
      customerCount: number;
      activeCount: number;
      dueCount: number;
      expiredCount: number;
      totalBill: number;
      totalDue: number;
    }
  >();

  for (const pon of pons) {
    ponStatsMap.set(pon.id, {
      customerCount: 0,
      activeCount: 0,
      dueCount: 0,
      expiredCount: 0,
      totalBill: 0,
      totalDue: 0,
    });
  }

  for (const area of areas) {
    areaStatsMap.set(area.id, {
      customerCount: 0,
      activeCount: 0,
      dueCount: 0,
      expiredCount: 0,
      totalBill: 0,
      totalDue: 0,
    });
  }

  let unassignedCount = 0;
  let unassignedDue = 0;
  let totalAssignedCount = 0;

  for (const c of customers) {
    const resolvedPonId = resolveCustomerPonId(c, pons, areas);
    const due = getCustomerDueAmount(c);
    const bill = Math.max(0, Math.round(c.netBill || 0));
    const effectiveStatus = getEffectiveCustomerStatus(c, referenceDate);
    const isExpired = effectiveStatus === 'Expired';
    const isActive = effectiveStatus === 'Active' || effectiveStatus === 'Expiring Soon';

    if (!resolvedPonId) {
      unassignedCount += 1;
      unassignedDue += due;
      continue;
    }

    totalAssignedCount += 1;
    const pStat = ponStatsMap.get(resolvedPonId);
    if (pStat) {
      pStat.customerCount += 1;
      if (isActive) pStat.activeCount += 1;
      if (due > 0) pStat.dueCount += 1;
      if (isExpired) pStat.expiredCount += 1;
      pStat.totalBill += bill;
      pStat.totalDue += due;
    }

    const areaNorm = String(c.area || '').trim().toLowerCase();
    if (areaNorm) {
      const matchedArea = areas.find(
        (a) => a.ponId === resolvedPonId && a.name.trim().toLowerCase() === areaNorm
      );
      if (matchedArea) {
        const aStat = areaStatsMap.get(matchedArea.id);
        if (aStat) {
          aStat.customerCount += 1;
          if (isActive) aStat.activeCount += 1;
          if (due > 0) aStat.dueCount += 1;
          if (isExpired) aStat.expiredCount += 1;
          aStat.totalBill += bill;
          aStat.totalDue += due;
        }
      }
    }
  }

  const ponSummaries: PonSummary[] = pons.map((pon) => {
    const pStat = ponStatsMap.get(pon.id)!;
    const ponAreas = getAreasForPon(areas, pon.id).map((area) => {
      const aStat = areaStatsMap.get(area.id)!;
      return {
        area,
        ...aStat,
      };
    });
    return {
      pon,
      areas: ponAreas,
      ...pStat,
    };
  });

  return {
    ponSummaries,
    unassignedCount,
    unassignedDue,
    totalAssignedCount,
    totalAreasCount: areas.length,
  };
}

export type PonSelection = 'all' | 'unassigned' | string;

export function formatTjLabel(raw?: string | null): string | null {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return null;
  const match = /^tj[\s\-:#]*(.+)$/i.exec(cleaned);
  if (match) {
    const suffix = match[1].trim();
    return suffix ? `TJ-${suffix}` : 'TJ';
  }
  return `TJ-${cleaned}`;
}

export interface CustomerLocationTagParts {
  ponId: string | null;
  ponName: string | null;
  areaName: string | null;
  tjLabel: string | null;
}

export function getCustomerLocationTagParts(
  customer: Pick<Customer, 'ponId' | 'area' | 'tjNumber'>,
  pons: PonGroup[] = [],
  areas: PonArea[] = []
): CustomerLocationTagParts {
  const ponId = resolveCustomerPonId(customer, pons, areas);
  const ponName = ponId ? pons.find((p) => p.id === ponId)?.name || null : null;
  const areaName = String(customer.area || '').trim() || null;
  const tjLabel = formatTjLabel(customer.tjNumber);
  return { ponId, ponName, areaName, tjLabel };
}

export function formatCustomerLocationTag(
  customer: Pick<Customer, 'ponId' | 'area' | 'tjNumber'>,
  pons: PonGroup[] = [],
  areas: PonArea[] = []
): string | null {
  const { ponName, areaName, tjLabel } = getCustomerLocationTagParts(customer, pons, areas);
  const parts = [ponName, areaName, tjLabel].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export interface TjBoxSummary {
  id: string;
  ponId: string;
  ponName: string;
  name: string;
  area?: string;
  savedRecord?: PonTjBox;
  customerCount: number;
  activeCount: number;
  dueCount: number;
  expiredCount: number;
  totalBill: number;
  totalDue: number;
}

/**
 * Summarizes TJ Boxes grouped inside PONs. Includes both explicitly saved PonTjBox records
 * and any customer-tagged TJs under that PON so PON -> TJ division is always complete.
 */
export function summarizePonTjs(params: {
  pons: PonGroup[];
  areas: PonArea[];
  tjBoxes: PonTjBox[];
  customers: Customer[];
  referenceDate: string;
  ponId?: string;
}): TjBoxSummary[] {
  const { pons, areas, tjBoxes, customers, referenceDate, ponId } = params;
  const ponNameById = new Map<string, string>();
  for (const p of pons) ponNameById.set(p.id, p.name);

  const map = new Map<string, TjBoxSummary>();
  for (const tj of tjBoxes) {
    if (ponId && tj.ponId !== ponId) continue;
    const ponName = ponNameById.get(tj.ponId);
    if (!ponName) continue;
    const normName = formatTjLabel(tj.name) || tj.name.trim();
    const key = `${tj.ponId}::${normName.toLowerCase()}`;
    map.set(key, {
      id: tj.id,
      ponId: tj.ponId,
      ponName,
      name: normName,
      area: tj.area,
      savedRecord: tj,
      customerCount: 0,
      activeCount: 0,
      dueCount: 0,
      expiredCount: 0,
      totalBill: 0,
      totalDue: 0,
    });
  }

  for (const c of customers) {
    const resolvedPonId = resolveCustomerPonId(c, pons, areas, tjBoxes);
    if (!resolvedPonId) continue;
    if (ponId && resolvedPonId !== ponId) continue;
    const tjLabel = formatTjLabel(c.tjNumber);
    if (!tjLabel) continue;
    const ponName = ponNameById.get(resolvedPonId) || '';
    const key = `${resolvedPonId}::${tjLabel.toLowerCase()}`;
    const existing = map.get(key) || {
      id: `derived-${key}`,
      ponId: resolvedPonId,
      ponName,
      name: tjLabel,
      area: c.area?.trim() || undefined,
      customerCount: 0,
      activeCount: 0,
      dueCount: 0,
      expiredCount: 0,
      totalBill: 0,
      totalDue: 0,
    };

    const due = getCustomerDueAmount(c);
    const bill = Math.max(0, Math.round(c.netBill || 0));
    const st = getEffectiveCustomerStatus(c, referenceDate);
    existing.customerCount += 1;
    if (st === 'Active' || st === 'Expiring Soon') existing.activeCount += 1;
    if (due > 0) existing.dueCount += 1;
    if (st === 'Expired') existing.expiredCount += 1;
    existing.totalBill += bill;
    existing.totalDue += due;
    if (!existing.area && c.area?.trim()) existing.area = c.area.trim();
    map.set(key, existing);
  }

  return Array.from(map.values()).sort((a, b) => {
    const pCmp = a.ponName.localeCompare(b.ponName, undefined, { numeric: true });
    if (pCmp !== 0) return pCmp;
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
}

/**
 * Collects unique, case-insensitive deduplicated Area names across PonArea[], PonTjBox[],
 * and Customer[], optionally scoped to a single PON.
 */
export function collectUniqueAreaOptions(params: {
  areas?: PonArea[];
  tjBoxes?: PonTjBox[];
  customers?: Customer[];
  pons?: PonGroup[];
  ponId?: string;
}): string[] {
  const { areas = [], tjBoxes = [], customers = [], pons = [], ponId } = params;
  const scopedPon = ponId && ponId !== 'all' && ponId !== 'unassigned' ? ponId : null;
  const map = new Map<string, string>();
  const add = (raw?: string | null) => {
    const cleaned = String(raw || '').trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (!map.has(key)) map.set(key, cleaned);
  };

  for (const a of areas) {
    if (scopedPon && a.ponId !== scopedPon) continue;
    add(a.name);
  }
  for (const tb of tjBoxes) {
    if (scopedPon && tb.ponId !== scopedPon) continue;
    add(tb.area);
  }
  for (const c of customers) {
    if (scopedPon || ponId === 'unassigned') {
      const resolved = resolveCustomerPonId(c, pons, areas, tjBoxes);
      if (ponId === 'unassigned' && resolved !== null) continue;
      if (scopedPon && resolved !== scopedPon) continue;
    }
    add(c.area);
  }

  return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
}

/**
 * Collects unique canonical TJ Box labels across PonTjBox[] and Customer[], optionally scoped to a PON.
 */
export function collectUniqueTjOptions(params: {
  tjBoxes?: PonTjBox[];
  customers?: Customer[];
  areas?: PonArea[];
  pons?: PonGroup[];
  ponId?: string;
}): string[] {
  const { tjBoxes = [], customers = [], areas = [], pons = [], ponId } = params;
  const scopedPon = ponId && ponId !== 'all' && ponId !== 'unassigned' ? ponId : null;
  const map = new Map<string, string>();
  const add = (raw?: string | null) => {
    const formatted = formatTjLabel(raw);
    if (!formatted) return;
    const key = formatted.toLowerCase();
    if (!map.has(key)) map.set(key, formatted);
  };

  for (const tb of tjBoxes) {
    if (scopedPon && tb.ponId !== scopedPon) continue;
    add(tb.name);
  }
  for (const c of customers) {
    if (scopedPon || ponId === 'unassigned') {
      const resolved = resolveCustomerPonId(c, pons, areas, tjBoxes);
      if (ponId === 'unassigned' && resolved !== null) continue;
      if (scopedPon && resolved !== scopedPon) continue;
    }
    add(c.tjNumber);
  }

  return Array.from(map.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })
  );
}

export function filterCustomersByPonAndArea(params: {
  customers: Customer[];
  pons: PonGroup[];
  areas: PonArea[];
  tjBoxes?: PonTjBox[];
  selectedPonId: PonSelection;
  selectedAreaName: string;
  selectedTjLabel?: string;
  searchQuery?: string;
}): Customer[] {
  const {
    customers,
    pons,
    areas,
    tjBoxes = [],
    selectedPonId,
    selectedAreaName,
    selectedTjLabel = 'all',
    searchQuery = '',
  } = params;
  const q = searchQuery.trim().toLowerCase();
  const areaFilterNorm = selectedAreaName.trim().toLowerCase();
  const tjFilterNorm =
    selectedTjLabel === '__none__'
      ? '__none__'
      : (
          selectedTjLabel && selectedTjLabel !== 'all'
            ? formatTjLabel(selectedTjLabel) || selectedTjLabel.trim()
            : ''
        ).toLowerCase();
  const ponNameById = new Map<string, string>();
  for (const p of pons) {
    ponNameById.set(p.id, p.name);
  }

  const filtered = customers.filter((c) => {
    const resolvedPon = resolveCustomerPonId(c, pons, areas, tjBoxes);
    if (selectedPonId === 'unassigned') {
      if (resolvedPon !== null) return false;
    } else if (selectedPonId !== 'all') {
      if (resolvedPon !== selectedPonId) return false;
    }

    if (areaFilterNorm && areaFilterNorm !== 'all') {
      const custAreaNorm = String(c.area || '').trim().toLowerCase();
      if (areaFilterNorm === '__none__') {
        if (custAreaNorm) return false;
      } else if (custAreaNorm !== areaFilterNorm) {
        return false;
      }
    }

    if (tjFilterNorm) {
      const custTjNorm = (formatTjLabel(c.tjNumber) || '').toLowerCase();
      if (tjFilterNorm === '__none__') {
        if (custTjNorm) return false;
      } else if (custTjNorm !== tjFilterNorm) {
        return false;
      }
    }

    if (q) {
      const resolvedPonName = resolvedPon ? ponNameById.get(resolvedPon) || '' : '';
      const rawTj = String(c.tjNumber || '').toLowerCase();
      const formattedTj = (formatTjLabel(c.tjNumber) || '').toLowerCase();
      const matchesQuery =
        c.custId.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.mobile.toLowerCase().includes(q) ||
        c.packageName.toLowerCase().includes(q) ||
        String(c.area || '').toLowerCase().includes(q) ||
        resolvedPonName.toLowerCase().includes(q) ||
        rawTj.includes(q) ||
        formattedTj.includes(q);
      if (!matchesQuery) return false;
    }

    return true;
  });

  return sortCustomersByExpiryAsc(filtered);
}
