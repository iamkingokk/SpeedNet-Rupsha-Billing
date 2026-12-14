import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSanitizedPortableDatabase,
  isTransientAppsScriptError,
  readAppsScriptTemplate,
  sanitizeAndNormalizeDatabase,
  sealMikrotikConfigForSheets,
  unsealMikrotikConfigFromSheets,
  validateAppsScriptRedirectUrl,
  validateAppsScriptUrl,
} from './sheetsStorage';
import type { PortalDatabase } from './seedData';

test('validateAppsScriptUrl accepts valid Google Apps Script Web App /exec URLs only', () => {
  const valid = validateAppsScriptUrl(
    'https://script.google.com/macros/s/AKfycbx1234567890abcdef/exec'
  );
  assert.ok(valid !== null);
  assert.equal(valid.hostname, 'script.google.com');

  const workspaceValid = validateAppsScriptUrl(
    'https://script.google.com/a/macros/speednet.net/s/AKfycbx123/exec'
  );
  assert.ok(workspaceValid !== null);

  assert.equal(
    validateAppsScriptUrl('http://script.google.com/macros/s/AKfycbx123/exec'),
    null
  );
  assert.equal(validateAppsScriptUrl('https://127.0.0.1/macros/s/abc/exec'), null);
  assert.equal(validateAppsScriptUrl('https://169.254.169.254/latest/meta-data'), null);
  assert.equal(validateAppsScriptUrl('https://example.com/macros/s/abc/exec'), null);
  assert.equal(validateAppsScriptUrl('https://script.google.com/home'), null);
  assert.equal(
    validateAppsScriptUrl('https://script.google.com/macros/s/AKfycbx123/dev'),
    null
  );
  assert.equal(validateAppsScriptUrl(''), null);
});

test('validateAppsScriptRedirectUrl allows script.googleusercontent.com and blocks external hosts', () => {
  const base = new URL('https://script.google.com/macros/s/AKfycbx123/exec');
  const validEcho = validateAppsScriptRedirectUrl(
    'https://script.googleusercontent.com/macros/echo?user_content_key=abc',
    base
  );
  assert.ok(validEcho !== null);
  assert.equal(validEcho.hostname, 'script.googleusercontent.com');

  assert.equal(
    validateAppsScriptRedirectUrl('https://accounts.google.com/ServiceLogin', base),
    null
  );
  assert.equal(
    validateAppsScriptRedirectUrl('http://script.googleusercontent.com/macros/echo', base),
    null
  );
  assert.equal(
    validateAppsScriptRedirectUrl('https://169.254.169.254/latest/meta-data', base),
    null
  );
});

test('sanitizeAndNormalizeDatabase repairs orphaned refs, cyclic TJ parents, dates & preserves valid records', () => {
  const dirtyDb: PortalDatabase = {
    adminClaimed: true,
    appsScriptUrl: 'https://script.google.com/macros/s/secret-url/exec',
    pons: [
      { id: 'pon-1', name: 'PON-1', splitterRatio: '1:4', createdAt: '2026-12-01T00:00:00Z' },
    ],
    areas: [
      { id: 'area-1', ponId: 'pon-1', name: 'Rupsha East', createdAt: '2026-12-01T00:00:00Z' },
      { id: 'area-orphan', ponId: 'pon-missing', name: 'Ghost Area', createdAt: '2026-12-01T00:00:00Z' },
    ],
    tjBoxes: [
      {
        id: 'tj-1',
        ponId: 'pon-1',
        name: '1',
        area: 'Rupsha East',
        parentTjId: 'tj-2', // cycle with tj-2!
        splitterRatio: '1:4',
        oltToTjMeters: 365.4,
        measuredPowerDbm: -18.256,
        createdAt: '2026-12-01T00:00:00Z',
      },
      {
        id: 'tj-2',
        ponId: 'pon-1',
        name: 'tj 2',
        parentTjId: 'tj-1',
        parentSplitterPort: 2,
        splitterRatio: '1:8',
        createdAt: '2026-12-01T00:00:00Z',
      },
    ],
    customers: [
      {
        id: 'cust-1',
        custId: '15011',
        name: 'Jakir',
        mobile: '01711000011',
        packageName: '30M',
        netBill: 600,
        balance: 0,
        expDate: '20-12-2026',
        status: 'Active',
        ponId: 'pon-missing',
        tjNumber: '1',
        pppoeUsername: 'jakir_15011',
        oltToTjMeters: 365,
        tjDistanceMeters: 55,
        manualPowerDbm: -19.456,
        fiberCoreColor: 'blue',
        splitterPort: 2,
        linkDownSmsEnabled: true,
        networkNotificationsEnabled: false,
        onuMac: 'e0-67-b3-11-22-33',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ],
    receipts: [],
    employees: [],
    pendingNetworkAlertDeliveries: [
      {
        id: 'down::cust-1::tech-1::initial',
        employeeId: 'tech-1',
        phase: 'initial',
        dueAt: '2026-12-01T00:10:00.000Z',
        usernameKey: 'jakir_15011',
        event: {
          id: 'down::cust-1',
          type: 'connection_down',
          severity: 'critical',
          title: 'Link Down',
          body: 'Offline',
          customerName: 'Jakir',
          pppoeUsername: 'jakir_15011',
          statusLabel: 'PPPoE Offline',
          timestamp: '2026-12-01T00:00:00.000Z',
        },
      },
    ],
    networkDiagram: {
      oltLabel: 'Main OLT-01',
      oltPowerDbm: 4.5,
      positions: { 'pon::pon-1': { x: 420, y: 120 } },
    },
    oltOnus: [
      {
        id: 'onu-1',
        ponPort: 'EPON0/1',
        onuId: '1',
        macOrSn: 'e0:67:b3:11:22:33',
        status: 'Online',
        onuRxDbm: -19.5,
        oltRxDbm: -21.2,
        distanceMeters: 420.2,
        tjNumber: '1',
        pppoeUsername: 'jakir_15011',
      },
    ],
  };

  const { database: clean, report } = sanitizeAndNormalizeDatabase(dirtyDb);
  assert.equal(report.healthy, false);
  assert.equal(clean.areas?.length, 1);
  assert.equal(clean.tjBoxes?.[0].name, 'TJ-1');
  assert.equal(clean.tjBoxes?.[0].oltToTjMeters, 365);
  assert.equal(clean.tjBoxes?.[0].measuredPowerDbm, -18.26);
  // Cycle must be broken
  assert.equal(clean.tjBoxes?.[0].parentTjId, undefined);
  assert.equal(clean.tjBoxes?.[1].parentSplitterPort, 2);
  assert.equal(clean.pendingNetworkAlertDeliveries?.length, 1);
  assert.equal(buildSanitizedPortableDatabase(dirtyDb).pendingNetworkAlertDeliveries?.length, 1);
  // Customer normalized
  assert.equal(clean.customers[0].expDate, '2026-12-20');
  assert.equal(clean.customers[0].ponId, undefined);
  assert.equal(clean.customers[0].tjNumber, 'TJ-1');
  assert.equal(clean.customers[0].onuMac, 'E0:67:B3:11:22:33');
  assert.equal(clean.customers[0].manualPowerDbm, -19.46);
  assert.equal(clean.customers[0].fiberCoreColor, 'blue');
  assert.equal(clean.customers[0].splitterPort, 2);
  assert.equal(clean.customers[0].linkDownSmsEnabled, true);
  assert.equal(clean.customers[0].networkNotificationsEnabled, false);
  assert.equal(clean.pons?.[0].splitterRatio, '1:4');

  // Portable backups strip removed OLT fields and secret connection configs.
  const portable = buildSanitizedPortableDatabase(dirtyDb);
  assert.equal(portable.appsScriptUrl, undefined);
  assert.equal(portable.mikrotikConfig, undefined);
  assert.equal(portable.oltConfig, undefined);
  assert.equal(portable.tjBoxes?.length, 2);
  assert.equal(portable.oltOnus, undefined);
  assert.equal(portable.customers[0].pppoeUsername, 'jakir_15011');
  assert.equal(portable.customers[0].networkNotificationsEnabled, false);
  assert.equal(portable.customers[0].oltToTjMeters, undefined);
  assert.equal(portable.tjBoxes?.[0].oltToTjMeters, undefined);
  assert.equal(portable.tjBoxes?.[1].parentSplitterPort, 2);
  assert.equal(portable.networkDiagram?.oltLabel, 'Main OLT-01');
  assert.equal(portable.networkDiagram?.positions['pon::pon-1']?.x, 420);
});

test('google-apps-script/Code.gs v2.3 template removes legacy OLT columns and persists customer notification preferences', () => {
  const code = readAppsScriptTemplate();
  assert.ok(code.includes("var SCHEMA_VERSION = '2.3';"));
  assert.ok(code.includes('function setup()'));
  assert.ok(code.includes('function initializeSheets(ss)'));
  assert.ok(code.includes('function removeLegacyOltData(ss)'));
  assert.ok(code.includes('customerNetworkNotificationsJson'));
  assert.ok(code.includes('networkDiagramJson'));
  assert.ok(code.includes('mikrotikConfigJson'));
  assert.ok(code.includes('mikrotikSessionsJson'));
  for (const sheet of [
    'Customers',
    'Payments_Invoices',
    'Employees',
    'PON_Groups',
    'PON_Areas',
    'TJ_Splitters',
    'Portal_Meta',
  ]) {
    assert.ok(code.includes(`'${sheet}'`), `Code.gs missing sheet tab ${sheet}`);
  }
  for (const col of [
    'TJ Distance (m)',
    'Last Logout',
    'Manual Power (dBm)',
    'Fiber Core Color',
    'Splitter Port',
    'Link Down SMS',
    'Link Down Muted',
    'Core Color',
    'Parent TJ ID',
    'Splitter Ratio',
    'Measured Power (dBm)',
    'Parent Port',
  ]) {
    assert.ok(code.includes(col), `Code.gs missing column ${col}`);
  }
  assert.ok(!code.includes('var SHEET_OLT_ONUS'), 'Code.gs still writes the OLT_ONUs tab');
  assert.ok(!code.includes('c.oltToTjMeters'), 'Code.gs still writes customer OLT-to-TJ distance');
  assert.ok(!code.includes('t.oltToTjMeters'), 'Code.gs still writes TJ OLT-to-TJ distance');
});

test('Sheets persistence seals MikroTik secrets when key is set and keeps portable backups stripped', () => {
  const prevKey = process.env.MIKROTIK_CONFIG_KEY;
  process.env.MIKROTIK_CONFIG_KEY = 'unit-test-sheets-seal-key-32';
  try {
    const dbWithMikrotik: PortalDatabase = {
      adminClaimed: true,
      customers: [],
      receipts: [],
      employees: [],
      mikrotikConfig: {
        apiUrl: 'https://mk.speednet.example.com',
        apiPort: 8729,
        useSsl: true,
        username: 'speednet-api',
        password: 'super-secret-router-pass',
        routerName: 'Rupsha Core CCR',
        mode: 'hybrid',
        autoSyncEnabled: true,
        ingestSecret: 'mk_test_ingest_secret_1234',
        pollingIntervalSec: 5,
      },
      mikrotikSessions: [
        {
          id: 'mk-1',
          username: 'jakir_15011',
          online: true,
          ipAddress: '10.20.1.11',
          uptime: '1d 2h',
        },
      ],
    };

    // Portable JSON download strips mikrotikConfig & mikrotikSessions by default
    const portableBackup = buildSanitizedPortableDatabase(dbWithMikrotik, {
      includePushRuntime: false,
    });
    assert.equal(portableBackup.mikrotikConfig, undefined);
    assert.equal(portableBackup.mikrotikSessions, undefined);

    const sharedSheetsPayload = buildSanitizedPortableDatabase(dbWithMikrotik, {
      includePushRuntime: true,
    });
    assert.equal(sharedSheetsPayload.mikrotikConfig, undefined);
    assert.equal(sharedSheetsPayload.mikrotikSessions, undefined);

    // Explicit config export still seals MikroTik secrets and compacts session data.
    const sheetsPayload = buildSanitizedPortableDatabase(dbWithMikrotik, {
      includePushRuntime: true,
      includeMikrotikConfig: true,
    });
    assert.ok(sheetsPayload.mikrotikConfig);
    assert.equal(sheetsPayload.mikrotikConfig?.routerName, 'Rupsha Core CCR');
    assert.equal(sheetsPayload.mikrotikConfig?.apiPort, 8729);
    assert.ok(sheetsPayload.mikrotikConfig?.password?.startsWith('enc:v1:'));
    assert.ok(!sheetsPayload.mikrotikConfig?.password?.includes('super-secret-router-pass'));
    assert.ok(sheetsPayload.mikrotikConfig?.ingestSecret?.startsWith('enc:v1:'));
    assert.equal(sheetsPayload.mikrotikSessions?.length, 1);

    // Hydrating back via sanitizeAndNormalizeDatabase unseals secrets transparently
    const { database: restored } = sanitizeAndNormalizeDatabase(sheetsPayload);
    assert.equal(restored.mikrotikConfig?.password, 'super-secret-router-pass');
    assert.equal(restored.mikrotikConfig?.ingestSecret, 'mk_test_ingest_secret_1234');
    assert.equal(restored.mikrotikConfig?.mode, 'hybrid');

    const disconnectedPayload = buildSanitizedPortableDatabase(
      {
        ...dbWithMikrotik,
        mikrotikConfig: {
          apiUrl: '',
          username: '',
          routerName: 'SpeedNet Core MikroTik',
          mode: 'rest',
          autoSyncEnabled: false,
          isDisconnected: true,
        },
      },
      { includePushRuntime: true, includeMikrotikConfig: true }
    );
    const { database: disconnectedRestored } =
      sanitizeAndNormalizeDatabase(disconnectedPayload);
    assert.equal(disconnectedRestored.mikrotikConfig?.isDisconnected, true);
    assert.equal(disconnectedRestored.mikrotikConfig?.apiUrl, '');

    // Direct seal/unseal round-trip check
    const sealed = sealMikrotikConfigForSheets(dbWithMikrotik.mikrotikConfig);
    const unsealed = unsealMikrotikConfigFromSheets(sealed);
    assert.equal(unsealed?.password, 'super-secret-router-pass');
  } finally {
    if (prevKey === undefined) {
      delete process.env.MIKROTIK_CONFIG_KEY;
    } else {
      process.env.MIKROTIK_CONFIG_KEY = prevKey;
    }
  }
});

test('Code.gs protects readAllData with LockService and safe row-count range guards', () => {
  const code = readAppsScriptTemplate();
  assert.ok(code.includes('function readSheetDataRows('));
  assert.ok(code.includes('if (rowCount < 1) return [];'));
  // Ensure both readAllData and writeAllData acquire LockService
  const lockMatches = code.match(/LockService\.getScriptLock\(\)/g) || [];
  assert.equal(lockMatches.length, 2);
  // No unsafe uncached sheet.getLastRow() - 1 pattern inside getRange
  assert.equal(/getRange\(2,\s*1,\s*[a-zA-Z0-9_]+\.getLastRow\(\)\s*-\s*1/.test(code), false);
});

test('isTransientAppsScriptError identifies localized getRange row-count race and lock timeouts', () => {
  assert.equal(
    isTransientAppsScriptError('Exception: 範囲の行数には 1 以上を指定してください。'),
    true
  );
  assert.equal(
    isTransientAppsScriptError('Exception: The number of rows in the range must be at least 1.'),
    true
  );
  assert.equal(
    isTransientAppsScriptError('Exception: Could not acquire lock within 15000 ms'),
    true
  );
  assert.equal(isTransientAppsScriptError('Unauthorized secret token.'), false);
  assert.equal(isTransientAppsScriptError(''), false);
});

