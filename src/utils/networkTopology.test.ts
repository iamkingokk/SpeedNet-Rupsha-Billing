import assert from 'node:assert/strict';
import test from 'node:test';
import type { Customer, PonGroup, PonTjBox } from '../types/portal';
import { buildNetworkTopologyGraph } from './networkTopology';

function hasVerticalOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
  const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
  return overlapX && overlapY;
}

test('buildNetworkTopologyGraph builds Main Hub -> PON -> TJ/Splitter -> Subscriber tree with zero node overlap', () => {
  const pons: PonGroup[] = [
    { id: 'pon-1', name: 'PON-1', description: 'Main Feeder 1', createdAt: '2026-12-01T00:00:00Z' },
    { id: 'pon-2', name: 'PON-2', description: 'Main Feeder 2', createdAt: '2026-12-01T00:00:00Z' },
  ];

  const tjBoxes: PonTjBox[] = [
    {
      id: 'tj-1',
      ponId: 'pon-1',
      name: 'TJ-01',
      area: 'Rupsha East',
      splitterRatio: '1:4',
      measuredPowerDbm: -17.5,
      createdAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'tj-2',
      ponId: 'pon-1',
      name: 'TJ-02',
      area: 'Bazar Road',
      parentTjId: 'tj-1',
      splitterRatio: '1:8',
      measuredPowerDbm: -20.8,
      createdAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'tj-3',
      ponId: 'pon-2',
      name: 'TJ-03',
      area: 'Station Para',
      splitterRatio: '1:8',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ];

  const customers: Customer[] = [
    {
      id: 'c1',
      custId: '15011',
      name: 'Jakir',
      mobile: '01711000001',
      packageName: '10M',
      netBill: 600,
      balance: 0,
      expDate: '2026-12-20',
      status: 'Active',
      ponId: 'pon-1',
      area: 'Rupsha East',
      tjNumber: 'TJ-01',
      pppoeUsername: 'jakir_15011',
      manualPowerDbm: -19.45,
      tjDistanceMeters: 55,
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'c2',
      custId: '15012',
      name: 'Karim',
      mobile: '01711000002',
      packageName: '10M',
      netBill: 600,
      balance: 0,
      expDate: '2026-12-20',
      status: 'Active',
      ponId: 'pon-1',
      area: 'Bazar Road',
      tjNumber: 'TJ-02',
      pppoeUsername: 'karim_15012',
      manualPowerDbm: -25.85,
      tjDistanceMeters: 140,
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'c3',
      custId: '15013',
      name: 'Salam',
      mobile: '01711000003',
      packageName: '10M',
      netBill: 600,
      balance: 0,
      expDate: '2026-12-20',
      status: 'Active',
      ponId: 'pon-2',
      area: 'Station Para',
      tjNumber: 'TJ-03',
      pppoeUsername: 'salam_15013',
      manualPowerDbm: -31.4,
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  const graph = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions: [
      { id: 'mk-1', username: 'jakir_15011', online: true },
      { id: 'mk-2', username: 'karim_15012', online: true },
      { id: 'mk-3', username: 'salam_15013', online: false },
    ],
    referenceDate: '2026-12-09',
  });

  assert.equal(graph.stats.rootCount, 1);
  assert.equal(graph.stats.ponCount, 2);
  assert.equal(graph.stats.tjCount, 3);
  assert.equal(graph.stats.portCount, 19);
  assert.equal(graph.stats.idlePortCount, 16);
  assert.equal(graph.stats.onuCount, 3);
  assert.equal(graph.stats.totalNodes, 28);

  const tj01 = graph.nodes.find((n) => n.kind === 'tj' && n.tjData?.name === 'TJ-01');
  const tj02 = graph.nodes.find((n) => n.kind === 'tj' && n.tjData?.name === 'TJ-02');
  assert.ok(tj01);
  assert.ok(tj02);
  assert.equal(tj02.parentId, tj01.id);
  assert.equal(tj02.tjData?.parentPortNumber, 2);
  assert.equal(tj01.title, 'TJ-01 (1:4)');
  assert.equal(tj02.title, 'TJ-02 (1:8)');
  assert.equal(tj01.tjData?.users.length, 1);
  assert.equal(tj01.tjData?.users[0]?.customer?.name, 'Jakir');

  const userJakir = graph.nodes.find((n) => n.kind === 'onu' && n.title === 'Jakir');
  assert.ok(userJakir);
  assert.equal(userJakir.subtitle, 'jakir_15011');
  assert.ok(userJakir.meta?.includes('-19.45 dBm'));

  for (let i = 0; i < graph.nodes.length; i += 1) {
    for (let j = i + 1; j < graph.nodes.length; j += 1) {
      assert.equal(
        hasVerticalOverlap(graph.nodes[i], graph.nodes[j]),
        false,
        `Overlap detected between ${graph.nodes[i].id} and ${graph.nodes[j].id}`
      );
    }
  }
});

test('buildNetworkTopologyGraph filters cleanly by PON, Area, Status, and collapses large branches behind ... pill', () => {
  const pons: PonGroup[] = [
    { id: 'pon-1', name: 'PON-1', createdAt: '2026-12-01T00:00:00Z' },
    { id: 'pon-2', name: 'PON-2', createdAt: '2026-12-01T00:00:00Z' },
  ];
  const tjBoxes: PonTjBox[] = [
    { id: 'tj-1', ponId: 'pon-1', name: 'TJ-01', area: 'Rupsha East', createdAt: '2026-12-01T00:00:00Z' },
    { id: 'tj-2', ponId: 'pon-2', name: 'TJ-02', area: 'Bazar Road', createdAt: '2026-12-01T00:00:00Z' },
  ];
  const customers: Customer[] = Array.from({ length: 10 }, (_, idx) => ({
    id: `c-${idx + 1}`,
    custId: `150${idx + 1}`,
    name: `User ${idx + 1}`,
    mobile: '01711000001',
    packageName: '20M',
    netBill: 600,
    balance: 0,
    expDate: '2026-12-25',
    status: 'Active',
    ponId: 'pon-1',
    area: 'Rupsha East',
    tjNumber: 'TJ-01',
    pppoeUsername: `user_${idx + 1}`,
    manualPowerDbm: idx === 0 ? -32 : -19.5,
    updatedAt: '2026-12-01T00:00:00Z',
  }));
  customers.push({
    id: 'c-bazar',
    custId: '15099',
    name: 'Bazar User',
    mobile: '01711000099',
    packageName: '20M',
    netBill: 600,
    balance: 0,
    expDate: '2026-12-25',
    status: 'Active',
    ponId: 'pon-2',
    area: 'Bazar Road',
    tjNumber: 'TJ-02',
    pppoeUsername: 'bazar_99',
    manualPowerDbm: -20.1,
    updatedAt: '2026-12-01T00:00:00Z',
  });
  const mikrotikSessions = [
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: `mk-${idx + 1}`,
      username: `user_${idx + 1}`,
      online: idx !== 0,
    })),
    { id: 'mk-bazar', username: 'bazar_99', online: true },
  ];

  const areaFiltered = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions,
    referenceDate: '2026-12-09',
    areaFilter: 'Bazar Road',
  });
  assert.equal(areaFiltered.stats.ponCount, 1);
  assert.equal(areaFiltered.stats.tjCount, 1);
  assert.equal(areaFiltered.stats.onuCount, 1);

  const criticalFiltered = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions,
    referenceDate: '2026-12-09',
    statusFilter: 'critical',
  });
  assert.equal(criticalFiltered.stats.onuCount, 1);

  const collapsedGraph = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions,
    referenceDate: '2026-12-09',
    ponFilter: 'pon-1',
    maxOnusPerBranch: 6,
  });
  assert.equal(collapsedGraph.stats.onuCount, 6);
  const moreNode = collapsedGraph.nodes.find((n) => n.kind === 'more');
  assert.ok(moreNode);
  assert.equal(moreNode.moreData?.hiddenCount, 4);
  assert.equal(moreNode.title, '... +4 more');
  const tj01Collapsed = collapsedGraph.nodes.find((n) => n.kind === 'tj' && n.tjData?.name === 'TJ-01');
  assert.equal(tj01Collapsed?.tjData?.users.length, 10);
});

test('buildNetworkTopologyGraph builds standalone manual diagram with custom positions, manual dBm power, and fiber core colors', () => {
  const pons: PonGroup[] = [
    {
      id: 'pon-1',
      name: 'PON-1',
      measuredPowerDbm: 2.5,
      coreColor: 'blue',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ];
  const tjBoxes: PonTjBox[] = [
    {
      id: 'tj-1',
      ponId: 'pon-1',
      name: 'TJ-01',
      area: 'Bazar Road',
      splitterRatio: '1:8',
      measuredPowerDbm: -17.2,
      coreColor: 'orange',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ];
  const customers: Customer[] = [
    {
      id: 'c1',
      custId: '15099',
      name: 'Hasan Mia',
      mobile: '01711999999',
      packageName: '30M',
      netBill: 600,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      ponId: 'pon-1',
      area: 'Bazar Road',
      tjNumber: 'TJ-01',
      tjDistanceMeters: 80,
      manualPowerDbm: -20.5,
      fiberCoreColor: 'green',
      pppoeUsername: 'hasan15099',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  const graph = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions: [{ id: 'mk-1', username: 'hasan15099', online: true, uptime: '2h15m' }],
    networkDiagram: {
      rootLabel: 'SpeedNet Core-01',
      rootPowerDbm: 4.2,
      positions: {
        'pon::pon-1': { x: 460, y: 150 },
      },
    },
    referenceDate: '2026-12-10',
  });

  const rootNode = graph.nodes.find((n) => n.kind === 'root');
  assert.ok(rootNode);
  assert.equal(rootNode.title, 'SpeedNet Core-01');
  assert.ok(rootNode.subtitle.includes('4.20 dBm'));

  const ponNode = graph.nodes.find((n) => n.kind === 'pon' && n.ponData?.portalPonId === 'pon-1');
  assert.ok(ponNode);
  assert.equal(ponNode.x, 460);
  assert.equal(ponNode.y, 150);
  assert.equal(ponNode.ponData?.coreColor, 'blue');
  assert.ok(ponNode.meta?.includes('2.50 dBm'));
  assert.ok(ponNode.meta?.includes('C1 Blue'));

  const rootToPonEdge = graph.edges.find((e) => e.fromId === rootNode.id && e.toId === ponNode.id);
  assert.ok(rootToPonEdge);
  assert.equal(rootToPonEdge.coreColor, '#2563eb');
  assert.equal(rootToPonEdge.coreLabel, 'C1');

  const tjNode = graph.nodes.find((n) => n.kind === 'tj' && n.tjData?.tjBoxId === 'tj-1');
  assert.ok(tjNode);
  assert.equal(tjNode.tjData?.coreColor, 'orange');
  assert.ok(tjNode.meta?.includes('C2 Orange'));

  const ponToTjEdge = graph.edges.find((e) => e.fromId === ponNode.id && e.toId === tjNode.id);
  assert.ok(ponToTjEdge);
  assert.equal(ponToTjEdge.coreColor, '#f97316');
  assert.equal(ponToTjEdge.coreLabel, 'C2');

  const port1Node = graph.nodes.find(
    (n) => n.kind === 'port' && n.parentId === tjNode.id && n.portData?.portNumber === 1
  );
  assert.ok(port1Node);
  assert.equal(port1Node.portData?.assigned, true);
  assert.equal(port1Node.portData?.customer?.id, 'c1');

  const custNode = graph.nodes.find((n) => n.kind === 'onu' && n.onuData?.customer?.id === 'c1');
  assert.ok(custNode);
  assert.equal(custNode.parentId, port1Node.id);
  assert.equal(custNode.onuData?.fiberCoreColor, 'green');
  assert.ok(custNode.meta?.includes('-20.50 dBm'));

  const portToCustEdge = graph.edges.find((e) => e.fromId === port1Node.id && e.toId === custNode.id);
  assert.ok(portToCustEdge);
  assert.equal(portToCustEdge.coreColor, '#16a34a');
  assert.equal(portToCustEdge.coreLabel, 'C3');
});

test('buildNetworkTopologyGraph preserves arbitrary user coordinates without shifting siblings, omits distances, and tracks Online/Offline cleanly', () => {
  const pons: PonGroup[] = [
    { id: 'pon-1', name: 'PON-1', createdAt: '2026-12-01T00:00:00Z' },
  ];
  const tjBoxes: PonTjBox[] = [
    {
      id: 'tj-1',
      ponId: 'pon-1',
      name: 'TJ-01',
      area: 'Bazar Road',
      coreColor: 'blue',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ];
  const customers: Customer[] = [
    {
      id: 'c-on',
      custId: '15001',
      name: 'Online User',
      mobile: '01711000001',
      packageName: '20M',
      netBill: 600,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      ponId: 'pon-1',
      tjNumber: 'TJ-01',
      tjDistanceMeters: 80,
      fiberCoreColor: 'green',
      pppoeUsername: 'online_user',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'c-off',
      custId: '15002',
      name: 'Offline User',
      mobile: '01711000002',
      packageName: '20M',
      netBill: 600,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      ponId: 'pon-1',
      tjNumber: 'TJ-01',
      tjDistanceMeters: 120,
      pppoeUsername: 'offline_user',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  const baseGraph = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions: [
      { id: 'mk-1', username: 'online_user', online: true, uptime: '1h' },
      { id: 'mk-2', username: 'offline_user', online: false },
    ],
    referenceDate: '2026-12-10',
    showAllOnus: true,
  });

  const rootBase = baseGraph.nodes.find((n) => n.kind === 'root')!;
  const custOnlineBase = baseGraph.nodes.find((n) => n.id === 'cust::c-on')!;
  assert.ok(custOnlineBase);

  const movedGraph = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions: [
      { id: 'mk-1', username: 'online_user', online: true, uptime: '1h' },
      { id: 'mk-2', username: 'offline_user', online: false },
    ],
    networkDiagram: {
      positions: {
        'cust::c-on': { x: -120, y: -40 },
        'cust::c-off': { x: 1180, y: 640 },
      },
    },
    referenceDate: '2026-12-10',
    showAllOnus: true,
  });

  const rootMoved = movedGraph.nodes.find((n) => n.kind === 'root')!;
  const onNode = movedGraph.nodes.find((n) => n.id === 'cust::c-on')!;
  const offNode = movedGraph.nodes.find((n) => n.id === 'cust::c-off')!;
  assert.equal(onNode.x, -120);
  assert.equal(onNode.y, -40);
  assert.equal(offNode.x, 1180);
  assert.equal(offNode.y, 640);
  assert.equal(rootMoved.x, rootBase.x);
  assert.equal(rootMoved.y, rootBase.y);

  assert.equal(movedGraph.stats.onlineCount, 1);
  assert.equal(movedGraph.stats.offlineCount, 1);
  assert.equal(onNode.badge, 'Online');
  assert.equal(onNode.status, 'online');
  assert.equal(offNode.badge, 'Offline');
  assert.equal(offNode.status, 'critical');

  for (const node of movedGraph.nodes) {
    assert.equal(/\b\d+\s*(m|km)\b/i.test(node.subtitle || ''), false);
    assert.equal(/\b\d+\s*(m|km)\b/i.test(node.meta || ''), false);
  }
  for (const edge of movedGraph.edges) {
    assert.equal(/\b\d+\s*(m|km)\b/i.test(edge.label || ''), false);
  }

  const onlineOnly = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions: [
      { id: 'mk-1', username: 'online_user', online: true },
      { id: 'mk-2', username: 'offline_user', online: false },
    ],
    referenceDate: '2026-12-10',
    statusFilter: 'online',
    showAllOnus: true,
  });
  assert.equal(onlineOnly.stats.onuCount, 1);
  assert.equal(onlineOnly.nodes.find((n) => n.kind === 'onu')?.id, 'cust::c-on');

  const offlineOnly = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions: [
      { id: 'mk-1', username: 'online_user', online: true },
      { id: 'mk-2', username: 'offline_user', online: false },
    ],
    referenceDate: '2026-12-10',
    statusFilter: 'offline',
    showAllOnus: true,
  });
  assert.equal(offlineOnly.stats.onuCount, 1);
  assert.equal(offlineOnly.nodes.find((n) => n.kind === 'onu')?.id, 'cust::c-off');
});

test('buildNetworkTopologyGraph creates explicit splitter port nodes on TJ (1:2) and PON (1:4) and deducts TJ-occupied parent core', () => {
  const pons: PonGroup[] = [
    {
      id: 'pon-1',
      name: 'PON-1',
      splitterRatio: '1:4',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ];
  const tjBoxes: PonTjBox[] = [
    {
      id: 'tj-2way',
      ponId: 'pon-1',
      name: 'TJ-01',
      area: 'Main Road',
      parentSplitterPort: 1,
      splitterRatio: '1:2',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ];
  const customers: Customer[] = [
    {
      id: 'c-tj1',
      custId: '15010',
      name: 'Rahim',
      mobile: '01711000010',
      packageName: '20M',
      netBill: 600,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      ponId: 'pon-1',
      area: 'Main Road',
      tjNumber: 'TJ-01',
      pppoeUsername: 'rahim15010',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'c-pon3',
      custId: '15020',
      name: 'Karim',
      mobile: '01711000020',
      packageName: '30M',
      netBill: 700,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      ponId: 'pon-1',
      splitterPort: 3,
      pppoeUsername: 'karim15020',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  const graph = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions: [
      { id: 'mk-1', username: 'rahim15010', online: true },
      { id: 'mk-2', username: 'karim15020', online: false },
    ],
    networkDiagram: {
      positions: {
        'pon::pon-1::tj::tj-01::port::2': { x: 980, y: 310 },
      },
    },
    referenceDate: '2026-12-10',
    showAllOnus: true,
  });

  assert.equal(graph.stats.portCount, 5);
  assert.equal(graph.stats.idlePortCount, 3);

  const tjNode = graph.nodes.find((n) => n.kind === 'tj' && n.tjData?.tjBoxId === 'tj-2way')!;
  assert.equal(tjNode.tjData?.parentPortNumber, 1);
  const tjPorts = graph.nodes.filter((n) => n.kind === 'port' && n.parentId === tjNode.id);
  assert.equal(tjPorts.length, 2);
  assert.equal(tjPorts[0].title, 'Port 1');
  assert.equal(tjPorts[0].portData?.assigned, true);
  assert.equal(tjPorts[0].portData?.customer?.id, 'c-tj1');
  assert.equal(tjPorts[1].title, 'Port 2');
  assert.equal(tjPorts[1].subtitle, 'Idle · ফাঁকা');
  assert.equal(tjPorts[1].badge, 'IDLE');
  assert.equal(tjPorts[1].portData?.assigned, false);
  assert.equal(tjPorts[1].x, 980);
  assert.equal(tjPorts[1].y, 310);

  const ponNode = graph.nodes.find((n) => n.kind === 'pon' && n.ponData?.portalPonId === 'pon-1')!;
  assert.equal(ponNode.title, 'PON-1 (1:4)');
  const ponDirectPortNodes = graph.nodes.filter(
    (n) => n.kind === 'port' && n.parentId === ponNode.id
  );
  assert.equal(ponDirectPortNodes.length, 3);
  assert.deepEqual(
    ponDirectPortNodes.map((p) => p.portData?.portNumber),
    [2, 3, 4]
  );
  const ponToTjEdge = graph.edges.find(
    (e) => e.fromId === ponNode.id && e.toId === tjNode.id
  );
  assert.equal(ponToTjEdge?.label, 'P1');

  const p2 = ponDirectPortNodes.find((p) => p.portData?.portNumber === 2)!;
  const p3 = ponDirectPortNodes.find((p) => p.portData?.portNumber === 3)!;
  assert.equal(p2.portData?.assigned, false);
  assert.equal(p2.subtitle, 'Idle · ফাঁকা');
  assert.equal(p3.portData?.assigned, true);
  assert.equal(p3.portData?.customer?.id, 'c-pon3');
  assert.equal(p3.badge, 'OFF');

  const onlineFiltered = buildNetworkTopologyGraph({
    customers,
    pons,
    tjBoxes,
    mikrotikSessions: [
      { id: 'mk-1', username: 'rahim15010', online: true },
      { id: 'mk-2', username: 'karim15020', online: false },
    ],
    referenceDate: '2026-12-10',
    statusFilter: 'online',
    showAllOnus: true,
  });
  assert.equal(onlineFiltered.stats.idlePortCount, 0);
  assert.equal(onlineFiltered.stats.portCount, 1);
  assert.equal(onlineFiltered.stats.onuCount, 1);
});

test('buildNetworkTopologyGraph cleanly removes unassigned customers from PONs and reflects PON moves', () => {
  const pons: PonGroup[] = [
    { id: 'pon-1', name: 'PON-1', splitterRatio: '1:4', createdAt: '2026-12-01T00:00:00Z' },
    { id: 'pon-2', name: 'PON-2', splitterRatio: '1:4', createdAt: '2026-12-01T00:00:00Z' },
  ];
  const baseCustomer: Customer = {
    id: 'c-move',
    custId: '15088',
    name: 'Test Mover',
    mobile: '01711000088',
    packageName: '20M',
    netBill: 600,
    balance: 0,
    expDate: '2026-12-25',
    status: 'Active',
    ponId: 'pon-1',
    area: 'Rupsha',
    tjNumber: 'TJ-01',
    splitterPort: 2,
    pppoeUsername: 'mover15088',
    updatedAt: '2026-12-01T00:00:00Z',
  };

  const unassignedGraph = buildNetworkTopologyGraph({
    customers: [{ ...baseCustomer, ponId: '', area: '', tjNumber: '', splitterPort: undefined }],
    pons,
    tjBoxes: [],
    referenceDate: '2026-12-10',
    showAllOnus: true,
  });
  assert.equal(unassignedGraph.stats.onuCount, 0);
  assert.equal(
    unassignedGraph.nodes.some((n) => n.kind === 'onu' && n.onuData?.customer?.id === 'c-move'),
    false
  );

  const movedGraph = buildNetworkTopologyGraph({
    customers: [{ ...baseCustomer, ponId: 'pon-2', area: '', tjNumber: '', splitterPort: 1 }],
    pons,
    tjBoxes: [],
    referenceDate: '2026-12-10',
    showAllOnus: true,
  });
  assert.equal(movedGraph.stats.onuCount, 1);
  const movedNode = movedGraph.nodes.find((n) => n.kind === 'onu' && n.onuData?.customer?.id === 'c-move');
  assert.ok(movedNode);
  assert.equal(movedNode.onuData?.ponId, 'pon-2');
  assert.equal(movedNode.parentId, 'pon::pon-2::port::1');
});
