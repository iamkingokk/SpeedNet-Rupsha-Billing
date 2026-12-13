import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSanitizedPortableDatabase,
  readAppsScriptTemplate,
  sanitizeAndNormalizeDatabase,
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
      { id: 'pon-1', name: 'PON-1', createdAt: '2026-12-01T00:00:00Z' },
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
        linkDownSmsEnabled: true,
        networkNotificationsEnabled: false,
        onuMac: 'e0-67-b3-11-22-33',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ],
    receipts: [],
    employees: [],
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
  // Customer normalized
  assert.equal(clean.customers[0].expDate, '2026-12-20');
  assert.equal(clean.customers[0].ponId, undefined);
  assert.equal(clean.customers[0].tjNumber, 'TJ-1');
  assert.equal(clean.customers[0].onuMac, 'E0:67:B3:11:22:33');
  assert.equal(clean.customers[0].manualPowerDbm, -19.46);
  assert.equal(clean.customers[0].fiberCoreColor, 'blue');
  assert.equal(clean.customers[0].linkDownSmsEnabled, true);
  assert.equal(clean.customers[0].networkNotificationsEnabled, false);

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
    'Parent TJ ID',
    'Splitter Ratio',
    'Measured Power (dBm)',
  ]) {
    assert.ok(code.includes(col), `Code.gs missing column ${col}`);
  }
  assert.ok(!code.includes('var SHEET_OLT_ONUS'), 'Code.gs still writes the OLT_ONUs tab');
  assert.ok(!code.includes('c.oltToTjMeters'), 'Code.gs still writes customer OLT-to-TJ distance');
  assert.ok(!code.includes('t.oltToTjMeters'), 'Code.gs still writes TJ OLT-to-TJ distance');
});
