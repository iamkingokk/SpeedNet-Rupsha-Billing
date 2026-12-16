import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectUniqueAreaOptions,
  collectUniqueTjOptions,
  createDefaultPonGroups,
  filterCustomersByPonAndArea,
  formatCustomerLocationTag,
  formatTjLabel,
  getAreasForPon,
  getTjsForPon,
  resolveCustomerPonId,
  summarizePonGroups,
  summarizePonTjs,
} from './pon';
import type { Customer, PonArea, PonTjBox } from '../types/portal';

const REF_DATE = '2026-12-08';

const CUSTOMERS: Customer[] = [
  {
    id: 'c1',
    custId: '15011',
    name: 'Jakir Munsi',
    mobile: '01711223344',
    packageName: '50 Mbps',
    netBill: 525,
    balance: -525,
    expDate: '2026-12-10',
    status: 'Active',
    ponId: 'pon-1',
    area: 'Rupsha East',
    tjNumber: '12',
    updatedAt: '2026-12-01T00:00:00Z',
  },
  {
    id: 'c2',
    custId: '15012',
    name: 'Sohel Rana',
    mobile: '01811223344',
    packageName: '30 Mbps',
    netBill: 400,
    balance: 0,
    expDate: '2026-12-20',
    status: 'Active',
    // No explicit ponId, but area matches unique Area in pon-2
    area: 'Naihati',
    tjNumber: 'tj-08',
    updatedAt: '2026-12-01T00:00:00Z',
  },
  {
    id: 'c3',
    custId: '15013',
    name: 'Kamrul Islam',
    mobile: '01911223344',
    packageName: '100 Mbps',
    netBill: 1000,
    balance: -1000,
    expDate: '2026-12-01',
    status: 'Expired',
    updatedAt: '2026-12-01T00:00:00Z',
  },
];

const AREAS: PonArea[] = [
  { id: 'area-1', ponId: 'pon-1', name: 'Rupsha East', createdAt: '2026-12-01T00:00:00Z' },
  { id: 'area-2', ponId: 'pon-2', name: 'Naihati', createdAt: '2026-12-01T00:00:00Z' },
];

test('createDefaultPonGroups creates 4 default PON groups (PON-1 to PON-4)', () => {
  const pons = createDefaultPonGroups('2026-12-08T00:00:00Z');
  assert.equal(pons.length, 4);
  assert.deepEqual(
    pons.map((p) => p.name),
    ['PON-1', 'PON-2', 'PON-3', 'PON-4']
  );
});

test('resolveCustomerPonId resolves explicit ponId and unique area fallback', () => {
  const pons = createDefaultPonGroups();
  assert.equal(resolveCustomerPonId(CUSTOMERS[0], pons, AREAS), 'pon-1');
  assert.equal(resolveCustomerPonId(CUSTOMERS[1], pons, AREAS), 'pon-2');
  assert.equal(resolveCustomerPonId(CUSTOMERS[2], pons, AREAS), null);
});

test('formatTjLabel and formatCustomerLocationTag format PON, Area, and TJ cleanly', () => {
  const pons = createDefaultPonGroups();
  assert.equal(formatTjLabel('12'), 'TJ-12');
  assert.equal(formatTjLabel('tj-08'), 'TJ-08');
  assert.equal(formatTjLabel('TJ 5A'), 'TJ-5A');
  assert.equal(formatTjLabel('   '), null);

  assert.equal(
    formatCustomerLocationTag(CUSTOMERS[0], pons, AREAS),
    'PON-1 · Rupsha East · TJ-12'
  );
  assert.equal(
    formatCustomerLocationTag(CUSTOMERS[1], pons, AREAS),
    'PON-2 · Naihati · TJ-08'
  );
  assert.equal(formatCustomerLocationTag(CUSTOMERS[2], pons, AREAS), null);
});

test('summarizePonGroups computes per-PON, per-Area, and unassigned totals accurately', () => {
  const pons = createDefaultPonGroups();
  const summary = summarizePonGroups(pons, AREAS, CUSTOMERS, REF_DATE);

  assert.equal(summary.totalAssignedCount, 2);
  assert.equal(summary.unassignedCount, 1);
  assert.equal(summary.unassignedDue, 1000);
  assert.equal(summary.totalAreasCount, 2);

  const pon1 = summary.ponSummaries.find((p) => p.pon.id === 'pon-1')!;
  assert.equal(pon1.customerCount, 1);
  assert.equal(pon1.dueCount, 1);
  assert.equal(pon1.totalBill, 525);
  assert.equal(pon1.totalDue, 525);
  assert.equal(pon1.areas.length, 1);
  assert.equal(pon1.areas[0].area.name, 'Rupsha East');
  assert.equal(pon1.areas[0].customerCount, 1);

  const pon2 = summary.ponSummaries.find((p) => p.pon.id === 'pon-2')!;
  assert.equal(pon2.customerCount, 1);
  assert.equal(pon2.activeCount, 1);
  assert.equal(pon2.dueCount, 0);
});

test('filterCustomersByPonAndArea filters by PON, Area, Unassigned, and TJ/PON search queries', () => {
  const pons = createDefaultPonGroups();
  assert.equal(getAreasForPon(AREAS, 'pon-1').length, 1);

  const pon1Only = filterCustomersByPonAndArea({
    customers: CUSTOMERS,
    pons,
    areas: AREAS,
    selectedPonId: 'pon-1',
    selectedAreaName: 'all',
  });
  assert.deepEqual(
    pon1Only.map((c) => c.custId),
    ['15011']
  );

  const unassignedOnly = filterCustomersByPonAndArea({
    customers: CUSTOMERS,
    pons,
    areas: AREAS,
    selectedPonId: 'unassigned',
    selectedAreaName: 'all',
  });
  assert.deepEqual(
    unassignedOnly.map((c) => c.custId),
    ['15013']
  );

  const areaFiltered = filterCustomersByPonAndArea({
    customers: CUSTOMERS,
    pons,
    areas: AREAS,
    selectedPonId: 'all',
    selectedAreaName: 'Naihati',
  });
  assert.deepEqual(
    areaFiltered.map((c) => c.custId),
    ['15012']
  );

  const tjFiltered = filterCustomersByPonAndArea({
    customers: CUSTOMERS,
    pons,
    areas: AREAS,
    selectedPonId: 'all',
    selectedAreaName: 'all',
    searchQuery: 'TJ-12',
  });
  assert.deepEqual(
    tjFiltered.map((c) => c.custId),
    ['15011']
  );

  const tjNumFiltered = filterCustomersByPonAndArea({
    customers: CUSTOMERS,
    pons,
    areas: AREAS,
    selectedPonId: 'all',
    selectedAreaName: 'all',
    searchQuery: '08',
  });
  assert.deepEqual(
    tjNumFiltered.map((c) => c.custId),
    ['15012']
  );
});

test('getTjsForPon, summarizePonTjs, and filterCustomersByPonAndArea organize TJs inside each PON', () => {
  const pons = createDefaultPonGroups();
  const tjBoxes: PonTjBox[] = [
    {
      id: 'tj-1',
      ponId: 'pon-1',
      name: 'TJ-01',
      area: 'Rupsha Bazar',
      createdAt: '2026-12-08T00:00:00Z',
    },
    {
      id: 'tj-2',
      ponId: 'pon-2',
      name: 'TJ-08',
      area: 'Naihati',
      createdAt: '2026-12-08T00:00:00Z',
    },
  ];

  assert.equal(getTjsForPon(tjBoxes, 'pon-1').length, 1);
  assert.equal(getTjsForPon(tjBoxes, 'pon-1')[0].name, 'TJ-01');

  // Empty PON-3 TJs vs PON-1 TJs + customer-derived TJ-12 inside PON-1
  const summary = summarizePonTjs({
    pons,
    areas: AREAS,
    tjBoxes,
    customers: CUSTOMERS,
    referenceDate: REF_DATE,
    ponId: 'pon-1',
  });
  assert.equal(summary.length, 2); // TJ-01 (saved) and TJ-12 (derived from CUSTOMERS[0])
  assert.equal(summary[0].name, 'TJ-01');
  assert.equal(summary[1].name, 'TJ-12');
  assert.equal(summary[1].customerCount, 1);

  const byTjOnly = filterCustomersByPonAndArea({
    customers: CUSTOMERS,
    pons,
    areas: AREAS,
    tjBoxes,
    selectedPonId: 'pon-2',
    selectedAreaName: 'all',
    selectedTjLabel: 'TJ-08',
  });
  assert.deepEqual(
    byTjOnly.map((c) => c.custId),
    ['15012']
  );

  const areaOptionsAll = collectUniqueAreaOptions({
    areas: AREAS,
    tjBoxes,
    customers: CUSTOMERS,
    pons,
    ponId: 'all',
  });
  assert.deepEqual(areaOptionsAll, ['Naihati', 'Rupsha Bazar', 'Rupsha East']);

  const areaOptionsPon1 = collectUniqueAreaOptions({
    areas: AREAS,
    tjBoxes,
    customers: CUSTOMERS,
    pons,
    ponId: 'pon-1',
  });
  assert.deepEqual(areaOptionsPon1, ['Rupsha Bazar', 'Rupsha East']);

  const tjOptionsPon2 = collectUniqueTjOptions({
    tjBoxes,
    customers: CUSTOMERS,
    areas: AREAS,
    pons,
    ponId: 'pon-2',
  });
  assert.deepEqual(tjOptionsPon2, ['TJ-08']);

  const noAreaOnly = filterCustomersByPonAndArea({
    customers: CUSTOMERS,
    pons,
    areas: AREAS,
    tjBoxes,
    selectedPonId: 'all',
    selectedAreaName: '__none__',
  });
  assert.deepEqual(
    noAreaOnly.map((c) => c.custId),
    ['15013']
  );
});
