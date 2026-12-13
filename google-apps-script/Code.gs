/**
 * SpeedNet Rupsha — Google Sheets Database API (Google Apps Script) — Schema v2.2
 *
 * Manages 7 structured Google Sheet tabs automatically:
 *   1. Customers         (20 cols: billing, PON, Area, TJ, TJ->User distance, PPPoE, ONU MAC, Last Logout)
 *   2. Payments_Invoices (15 cols: full payment receipt & PDF invoice log)
 *   3. Employees         (9 cols: staff login hashes & role/section permissions)
 *   4. PON_Groups        (4 cols: PON-1..PON-N definitions)
 *   5. PON_Areas         (4 cols: Area groups inside each PON)
 *   6. TJ_Splitters      (8 cols: TJ boxes, cascaded parentTjId, splitterRatio 1:4/1:8, measured power dBm)
 *   7. Portal_Meta       (key/value metadata: adminClaimed, schemaVersion, networkDiagramJson, mikrotikConfigJson, mikrotikSessionsJson)
 *
 * SETUP INSTRUCTIONS:
 * 1. Open your Google Sheet -> Extensions -> Apps Script.
 * 2. Paste this entire file into Code.gs and Save, then select and run setup() once.
 * 3. (Recommended) Go to Project Settings -> Script Properties -> Add Script Property:
 *      Property: API_SECRET
 *      Value:    <your chosen secret passphrase>
 * 4. Click Deploy -> New deployment -> Select type: Web app (for later updates, deploy a New version)
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 5. Copy the Web App URL (https://script.google.com/macros/s/.../exec) and paste it in the
 *    Apps Script page of SpeedNet Rupsha Billing Portal (or set GOOGLE_APPS_SCRIPT_URL env var).
 */

var SCHEMA_VERSION = '2.2';
var SPREADSHEET_ID_PROPERTY = 'SPREADSHEET_ID';

var SHEET_CUSTOMERS = 'Customers';
var SHEET_RECEIPTS = 'Payments_Invoices';
var SHEET_EMPLOYEES = 'Employees';
var SHEET_PONS = 'PON_Groups';
var SHEET_AREAS = 'PON_Areas';
var SHEET_TJS = 'TJ_Splitters';
var LEGACY_SHEET_OLT_ONUS = 'OLT_ONUs';
var SHEET_META = 'Portal_Meta';

var CUSTOMER_HEADERS = [
  'ID',
  'Cust ID',
  'Name',
  'Mobile',
  'Package',
  'Net Bill',
  'Balance',
  'Exp Date',
  'Status',
  'Area',
  'Last Payment Date',
  'Last Invoice No',
  'Updated At',
  'New Connection Until',
  'PON ID',
  'TJ Number',
  'PPPoE Username',
  'ONU MAC',
  'TJ Distance (m)',
  'Last Logout',
];

var RECEIPT_HEADERS = [
  'ID',
  'Invoice No',
  'Payment Date',
  'Cust ID',
  'Customer Name',
  'Mobile',
  'Package',
  'Amount',
  'Method',
  'Extend Days',
  'Previous Exp',
  'New Exp',
  'Received By',
  'Received By ID',
  'Created At',
];

var EMPLOYEE_HEADERS = [
  'ID',
  'Name',
  'Mobile',
  'Role',
  'Active',
  'Permissions JSON',
  'Pin Salt',
  'Pin Hash',
  'Created At',
];

var PON_HEADERS = ['ID', 'Name', 'Description', 'Created At'];

var AREA_HEADERS = ['ID', 'PON ID', 'Name', 'Created At'];

var TJ_HEADERS = [
  'ID',
  'PON ID',
  'Name',
  'Area',
  'Parent TJ ID',
  'Splitter Ratio',
  'Measured Power (dBm)',
  'Created At',
];

var META_HEADERS = ['Key', 'Value'];

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function getExpectedSecret() {
  return (PropertiesService.getScriptProperties().getProperty('API_SECRET') || '').trim();
}

function isAuthorized(providedSecret) {
  var expected = getExpectedSecret();
  if (!expected) return true;
  return String(providedSecret || '').trim() === expected;
}

function ensureSheet(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getMaxColumns() < headers.length) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), headers.length - sheet.getMaxColumns());
  }
  var needsHeaderWrite = sheet.getLastRow() < 1 || sheet.getLastColumn() < headers.length;
  if (!needsHeaderWrite) {
    var existingHeaders = sheet.getRange(1, 1, 1, headers.length).getDisplayValues()[0];
    for (var i = 0; i < headers.length; i++) {
      if (String(existingHeaders[i] || '').trim() !== headers[i]) {
        needsHeaderWrite = true;
        break;
      }
    }
  }
  if (needsHeaderWrite) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function removeColumnByHeader(ss, sheetName, headerName) {
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return;
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) return;
  var headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  for (var i = headers.length - 1; i >= 0; i--) {
    if (String(headers[i]).trim() === headerName) {
      sheet.deleteColumn(i + 1);
    }
  }
}

function stripOltDistanceFromTjBoxes(records) {
  if (!Array.isArray(records)) return records;
  return records.map(function (tj) {
    if (!tj || typeof tj !== 'object') return tj;
    var cleanTj = {};
    Object.keys(tj).forEach(function (key) {
      if (key !== 'oltToTjMeters') cleanTj[key] = tj[key];
    });
    return cleanTj;
  });
}

function removeOltDistanceFromMetadata(ss) {
  var metaSheet = ss.getSheetByName(SHEET_META);
  if (!metaSheet) return;
  var lastRow = metaSheet.getLastRow();
  if (lastRow < 2) return;
  var rows = metaSheet.getRange(2, 1, lastRow - 1, 2).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) !== 'tjBoxesJson' || !rows[i][1]) continue;
    var tjs = JSON.parse(String(rows[i][1]));
    metaSheet.getRange(i + 2, 2).setValue(JSON.stringify(stripOltDistanceFromTjBoxes(tjs)));
  }
}

function removeLegacyOltData(ss) {
  if (!ss.getSheetByName(SHEET_CUSTOMERS)) {
    ss.insertSheet(SHEET_CUSTOMERS);
  }
  removeColumnByHeader(ss, SHEET_CUSTOMERS, 'OLT To TJ (m)');
  removeColumnByHeader(ss, SHEET_TJS, 'OLT To TJ (m)');
  removeOltDistanceFromMetadata(ss);
  var legacyOnuSheet = ss.getSheetByName(LEGACY_SHEET_OLT_ONUS);
  if (legacyOnuSheet && ss.getSheets().length > 1) {
    ss.deleteSheet(legacyOnuSheet);
  }
}

function getDatabaseSpreadsheet() {
  var properties = PropertiesService.getScriptProperties();
  var spreadsheetId = properties.getProperty(SPREADSHEET_ID_PROPERTY);
  if (spreadsheetId) {
    try {
      return SpreadsheetApp.openById(spreadsheetId);
    } catch (err) {
      throw new Error('Cannot open the configured Google Sheet. Run setup() again from its Apps Script project: ' + err);
    }
  }

  var activeSpreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!activeSpreadsheet) {
    throw new Error('No Google Sheet is linked. Open Apps Script from the target Sheet and run setup() once.');
  }
  properties.setProperty(SPREADSHEET_ID_PROPERTY, activeSpreadsheet.getId());
  return activeSpreadsheet;
}

function initializeSheets(ss) {
  removeLegacyOltData(ss);
  return {
    customers: ensureSheet(ss, SHEET_CUSTOMERS, CUSTOMER_HEADERS),
    receipts: ensureSheet(ss, SHEET_RECEIPTS, RECEIPT_HEADERS),
    employees: ensureSheet(ss, SHEET_EMPLOYEES, EMPLOYEE_HEADERS),
    pons: ensureSheet(ss, SHEET_PONS, PON_HEADERS),
    areas: ensureSheet(ss, SHEET_AREAS, AREA_HEADERS),
    tjs: ensureSheet(ss, SHEET_TJS, TJ_HEADERS),
    meta: ensureSheet(ss, SHEET_META, META_HEADERS),
  };
}

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Open this Apps Script project from the target Google Sheet, then run setup() again.');
  }
  PropertiesService.getScriptProperties().setProperty(SPREADSHEET_ID_PROPERTY, ss.getId());
  initializeSheets(ss);
  return 'Initialized 7 SpeedNet database tabs in ' + ss.getName();
}

function parseOptionalNumber(val) {
  if (val === null || val === undefined || val === '') return undefined;
  var n = Number(val);
  return isNaN(n) || !isFinite(n) ? undefined : n;
}

function parseNullableNumber(val) {
  var n = parseOptionalNumber(val);
  return n === undefined ? null : n;
}

function formatDateCell(val) {
  if (!val) return '';
  if (
    val instanceof Date ||
    Object.prototype.toString.call(val) === '[object Date]' ||
    (typeof val === 'object' && typeof val.getTime === 'function')
  ) {
    if (!isNaN(val.getTime())) {
      return Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd');
    }
  }
  var str = String(val).trim().replace(/^'+/, '');
  var jsMatch = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})\b/i.exec(str);
  if (jsMatch) {
    var months = {
      jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
      jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
    };
    var mm = months[jsMatch[1].toLowerCase()];
    if (mm) {
      var dd = ('0' + jsMatch[2]).slice(-2);
      return jsMatch[3] + '-' + mm + '-' + dd;
    }
  }
  return str;
}

function readSheetDataRows(sheet, headerCount, minCols) {
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  var rowCount = lastRow - 1;
  if (rowCount < 1) return [];
  var lastCol = sheet.getLastColumn();
  var colCount = minCols ? Math.min(headerCount, Math.max(minCols, lastCol)) : headerCount;
  if (colCount < 1) return [];
  return sheet.getRange(2, 1, rowCount, colCount).getValues();
}

function readAllData() {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var ss = getDatabaseSpreadsheet();
    var sheets = initializeSheets(ss);
    var custSheet = sheets.customers;
    var rcptSheet = sheets.receipts;
    var empSheet = sheets.employees;
    var ponSheet = sheets.pons;
    var areaSheet = sheets.areas;
    var tjSheet = sheets.tjs;
    var metaSheet = sheets.meta;

    var customers = [];
    var cRows = readSheetDataRows(custSheet, CUSTOMER_HEADERS.length, 14);
    for (var i = 0; i < cRows.length; i++) {
      var r = cRows[i];
      if (!r[1] && !r[2]) continue;
      var tjDist = r.length > 18 ? parseOptionalNumber(r[18]) : undefined;
      var lastLogout = r.length > 19 ? String(r[19] || '').trim() || undefined : undefined;
      var cObj = {
        id: String(r[0] || 'cust-' + (i + 1)),
        custId: String(r[1] || ''),
        name: String(r[2] || ''),
        mobile: String(r[3] || '').replace(/^'+/, ''),
        packageName: String(r[4] || 'Standard'),
        netBill: Number(r[5]) || 0,
        balance: Number(r[6]) || 0,
        expDate: formatDateCell(r[7]),
        status: String(r[8] || 'Active'),
        area: String(r[9] || ''),
        lastPaymentDate: formatDateCell(r[10]) || undefined,
        lastInvoiceNo: String(r[11] || '') || undefined,
        updatedAt: String(r[12] || new Date().toISOString()),
        newConnectionUntil: formatDateCell(r[13]) || undefined,
        ponId: r.length > 14 ? String(r[14] || '').trim() || undefined : undefined,
        tjNumber: r.length > 15 ? String(r[15] || '').trim() || undefined : undefined,
        pppoeUsername:
          r.length > 16 ? String(r[16] || '').replace(/^'+/, '').trim() || undefined : undefined,
        onuMac: r.length > 17 ? String(r[17] || '').trim() || undefined : undefined,
      };
      if (tjDist !== undefined) cObj.tjDistanceMeters = Math.round(tjDist);
      if (lastLogout) cObj.lastLogout = lastLogout;
      customers.push(cObj);
    }

    var receipts = [];
    var rRows = readSheetDataRows(rcptSheet, RECEIPT_HEADERS.length);
    for (var j = 0; j < rRows.length; j++) {
      var rr = rRows[j];
      if (!rr[1]) continue;
      receipts.push({
        id: String(rr[0] || 'rcpt-' + (j + 1)),
        invoiceNo: String(rr[1] || ''),
        paymentDate: formatDateCell(rr[2]),
        custId: String(rr[3] || ''),
        customerName: String(rr[4] || ''),
        customerMobile: String(rr[5] || '').replace(/^'+/, ''),
        packageName: String(rr[6] || ''),
        amount: Number(rr[7]) || 0,
        method: String(rr[8] || 'Cash'),
        extendDays: Number(rr[9]) || 30,
        previousExpDate: formatDateCell(rr[10]),
        newExpDate: formatDateCell(rr[11]),
        receivedBy: String(rr[12] || ''),
        receivedById: String(rr[13] || ''),
        createdAt: String(rr[14] || new Date().toISOString()),
      });
    }

    var employees = [];
    var eRows = readSheetDataRows(empSheet, EMPLOYEE_HEADERS.length);
    for (var k = 0; k < eRows.length; k++) {
      var er = eRows[k];
      if (!er[0] && !er[2]) continue;
      var perms = {};
      try {
        perms = JSON.parse(String(er[5] || '{}'));
      } catch (err) {
        perms = {};
      }
      employees.push({
        id: String(er[0] || 'emp-' + (k + 1)),
        name: String(er[1] || ''),
        mobile: String(er[2] || '').replace(/^'+/, ''),
        role: String(er[3] || 'Collector'),
        active: er[4] === true || String(er[4]).toLowerCase() === 'true',
        permissions: perms,
        pinSalt: String(er[6] || ''),
        pinHash: String(er[7] || ''),
        createdAt: String(er[8] || new Date().toISOString()),
      });
    }

    // Structured PON_Groups tab
    var pons = [];
    var pRows = readSheetDataRows(ponSheet, PON_HEADERS.length);
    for (var p = 0; p < pRows.length; p++) {
      var pr = pRows[p];
      if (!pr[0] && !pr[1]) continue;
      var pObj = {
        id: String(pr[0] || 'pon-' + (p + 1)),
        name: String(pr[1] || ''),
        createdAt: String(pr[3] || new Date().toISOString()),
      };
      if (pr[2]) pObj.description = String(pr[2]);
      pons.push(pObj);
    }

    // Structured PON_Areas tab
    var areas = [];
    var aRows = readSheetDataRows(areaSheet, AREA_HEADERS.length);
    for (var a = 0; a < aRows.length; a++) {
      var ar = aRows[a];
      if (!ar[0] && !ar[2]) continue;
      areas.push({
        id: String(ar[0] || 'area-' + (a + 1)),
        ponId: String(ar[1] || ''),
        name: String(ar[2] || ''),
        createdAt: String(ar[3] || new Date().toISOString()),
      });
    }

    // Structured TJ_Splitters tab
    var tjBoxes = [];
    var tRows = readSheetDataRows(tjSheet, TJ_HEADERS.length);
    for (var t = 0; t < tRows.length; t++) {
      var tr = tRows[t];
      if (!tr[0] && !tr[2]) continue;
      var tObj = {
        id: String(tr[0] || 'tj-' + (t + 1)),
        ponId: String(tr[1] || ''),
        name: String(tr[2] || ''),
        createdAt: String(tr[7] || new Date().toISOString()),
      };
      if (tr[3]) tObj.area = String(tr[3]);
      if (tr[4]) tObj.parentTjId = String(tr[4]);
      if (tr[5]) tObj.splitterRatio = String(tr[5]);
      var tPower = parseOptionalNumber(tr[6]);
      if (tPower !== undefined) tObj.measuredPowerDbm = Number(tPower.toFixed(2));
      tjBoxes.push(tObj);
    }

    // Read Portal_Meta + backward-compatible fallback for legacy ponsJson / areasJson / tjBoxesJson
    var adminClaimed = false;
    var metaPons = undefined;
    var metaAreas = undefined;
    var metaTjs = undefined;
    var metaVapidKeys = undefined;
    var metaPushSubs = [];
    var metaBroadcasts = [];
    var metaAutoPushConfig = undefined;
    var metaNetworkDiagram = undefined;
    var metaMikrotikConfig = undefined;
    var metaMikrotikSessions = [];
    var mRows = readSheetDataRows(metaSheet, 2);
    for (var m = 0; m < mRows.length; m++) {
      var mKey = String(mRows[m][0]);
      var mVal = String(mRows[m][1] || '');
      if (mKey === 'adminClaimed') {
        adminClaimed = mVal.toLowerCase() === 'true';
      } else if (mKey === 'ponsJson' && mVal) {
        try {
          metaPons = JSON.parse(mVal);
        } catch (err) {}
      } else if (mKey === 'areasJson' && mVal) {
        try {
          metaAreas = JSON.parse(mVal);
        } catch (err) {}
      } else if (mKey === 'tjBoxesJson' && mVal) {
        try {
          metaTjs = JSON.parse(mVal);
        } catch (err) {}
      } else if (mKey === 'pushVapidKeysJson' && mVal) {
        try {
          metaVapidKeys = JSON.parse(mVal);
        } catch (err) {}
      } else if (mKey === 'pushSubscriptionsJson' && mVal) {
        try {
          var parsedSubs = JSON.parse(mVal);
          if (Array.isArray(parsedSubs)) metaPushSubs = parsedSubs;
        } catch (err) {}
      } else if (mKey === 'broadcastNotificationsJson' && mVal) {
        try {
          var parsedBc = JSON.parse(mVal);
          if (Array.isArray(parsedBc)) metaBroadcasts = parsedBc;
        } catch (err) {}
      } else if (mKey === 'autoPushConfigJson' && mVal) {
        try {
          metaAutoPushConfig = JSON.parse(mVal);
        } catch (err) {}
      } else if (mKey === 'networkDiagramJson' && mVal) {
        try {
          metaNetworkDiagram = JSON.parse(mVal);
        } catch (err) {}
      } else if (mKey === 'mikrotikConfigJson' && mVal) {
        try {
          metaMikrotikConfig = JSON.parse(mVal);
        } catch (err) {}
      } else if (mKey === 'mikrotikSessionsJson' && mVal) {
        try {
          var parsedMkSess = JSON.parse(mVal);
          if (Array.isArray(parsedMkSess)) metaMikrotikSessions = parsedMkSess;
        } catch (err) {}
      }
    }

    var resolvedPons = pons.length > 0 ? pons : metaPons;
    var resolvedAreas = areas.length > 0 ? areas : metaAreas;
    var resolvedTjs = stripOltDistanceFromTjBoxes(tjBoxes.length > 0 ? tjBoxes : metaTjs);

    return {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      empty:
        customers.length === 0 &&
        receipts.length === 0 &&
        employees.length === 0 &&
        !(resolvedPons || []).length &&
        !(resolvedAreas || []).length &&
        !(resolvedTjs || []).length &&
        !metaNetworkDiagram &&
        !metaMikrotikConfig,
      database: {
        adminClaimed: adminClaimed,
        customers: customers,
        receipts: receipts,
        employees: employees,
        pons: resolvedPons,
        areas: resolvedAreas,
        tjBoxes: resolvedTjs,
        pushVapidKeys: metaVapidKeys,
        pushSubscriptions: metaPushSubs,
        broadcastNotifications: metaBroadcasts,
        autoPushConfig: metaAutoPushConfig,
        networkDiagram: metaNetworkDiagram,
        mikrotikConfig: metaMikrotikConfig,
        mikrotikSessions: metaMikrotikSessions,
      },
    };
  } finally {
    lock.releaseLock();
  }
}

function replaceSheetRows(sheet, headers, rows) {
  sheet.clearContents();
  if (sheet.getMaxColumns() < headers.length) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), headers.length - sheet.getMaxColumns());
  }
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  sheet.setFrozenRows(1);
  if (rows.length > 0) {
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
  }
}

function writeAllData(db) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var ss = getDatabaseSpreadsheet();
    var sheets = initializeSheets(ss);
    var custSheet = sheets.customers;
    var rcptSheet = sheets.receipts;
    var empSheet = sheets.employees;
    var ponSheet = sheets.pons;
    var areaSheet = sheets.areas;
    var tjSheet = sheets.tjs;
    var metaSheet = sheets.meta;

    var custRows = (db.customers || []).map(function (c) {
      return [
        c.id || '',
        c.custId || '',
        c.name || '',
        "'" + String(c.mobile || ''),
        c.packageName || '',
        Number(c.netBill) || 0,
        Number(c.balance) || 0,
        c.expDate ? "'" + String(c.expDate) : '',
        c.status || 'Active',
        c.area || '',
        c.lastPaymentDate ? "'" + String(c.lastPaymentDate) : '',
        c.lastInvoiceNo || '',
        c.updatedAt || new Date().toISOString(),
        c.newConnectionUntil ? "'" + String(c.newConnectionUntil) : '',
        c.ponId || '',
        c.tjNumber || '',
        c.pppoeUsername ? "'" + String(c.pppoeUsername) : '',
        c.onuMac || '',
        c.tjDistanceMeters !== undefined && c.tjDistanceMeters !== null ? Number(c.tjDistanceMeters) : '',
        c.lastLogout || '',
      ];
    });
    replaceSheetRows(custSheet, CUSTOMER_HEADERS, custRows);

    var rcptRows = (db.receipts || []).map(function (r) {
      return [
        r.id || '',
        r.invoiceNo || '',
        r.paymentDate ? "'" + String(r.paymentDate) : '',
        r.custId || '',
        r.customerName || '',
        "'" + String(r.customerMobile || ''),
        r.packageName || '',
        Number(r.amount) || 0,
        r.method || 'Cash',
        Number(r.extendDays) || 30,
        r.previousExpDate ? "'" + String(r.previousExpDate) : '',
        r.newExpDate ? "'" + String(r.newExpDate) : '',
        r.receivedBy || '',
        r.receivedById || '',
        r.createdAt || new Date().toISOString(),
      ];
    });
    replaceSheetRows(rcptSheet, RECEIPT_HEADERS, rcptRows);

    var empRows = (db.employees || []).map(function (e) {
      return [
        e.id || '',
        e.name || '',
        "'" + String(e.mobile || ''),
        e.role || 'Collector',
        Boolean(e.active),
        JSON.stringify(e.permissions || {}),
        e.pinSalt || '',
        e.pinHash || '',
        e.createdAt || new Date().toISOString(),
      ];
    });
    replaceSheetRows(empSheet, EMPLOYEE_HEADERS, empRows);

    var ponRows = (db.pons || []).map(function (p) {
      return [
        p.id || '',
        p.name || '',
        p.description || '',
        p.createdAt || new Date().toISOString(),
      ];
    });
    replaceSheetRows(ponSheet, PON_HEADERS, ponRows);

    var areaRows = (db.areas || []).map(function (a) {
      return [
        a.id || '',
        a.ponId || '',
        a.name || '',
        a.createdAt || new Date().toISOString(),
      ];
    });
    replaceSheetRows(areaSheet, AREA_HEADERS, areaRows);

    var tjRows = (db.tjBoxes || []).map(function (t) {
      return [
        t.id || '',
        t.ponId || '',
        t.name || '',
        t.area || '',
        t.parentTjId || '',
        t.splitterRatio || '',
        t.measuredPowerDbm !== undefined && t.measuredPowerDbm !== null ? Number(t.measuredPowerDbm) : '',
        t.createdAt || new Date().toISOString(),
      ];
    });
    replaceSheetRows(tjSheet, TJ_HEADERS, tjRows);

    var metaRows = [
      ['schemaVersion', SCHEMA_VERSION],
      ['adminClaimed', String(Boolean(db.adminClaimed))],
      ['lastSyncedAt', new Date().toISOString()],
    ];
    // Keep small JSON mirror in Portal_Meta only when safely under Google Sheets 50k cell limit
    var ponsStr = JSON.stringify(db.pons || []);
    if (ponsStr.length <= 40000) metaRows.push(['ponsJson', ponsStr]);
    var areasStr = JSON.stringify(db.areas || []);
    if (areasStr.length <= 40000) metaRows.push(['areasJson', areasStr]);
    var tjsStr = JSON.stringify(db.tjBoxes || []);
    if (tjsStr.length <= 40000) metaRows.push(['tjBoxesJson', tjsStr]);
    if (db.pushVapidKeys && db.pushVapidKeys.publicKey && db.pushVapidKeys.privateKey) {
      var vapidStr = JSON.stringify(db.pushVapidKeys);
      if (vapidStr.length <= 40000) metaRows.push(['pushVapidKeysJson', vapidStr]);
    }
    var subsStr = JSON.stringify((db.pushSubscriptions || []).slice(0, 150));
    if (subsStr.length <= 45000) metaRows.push(['pushSubscriptionsJson', subsStr]);
    var bcStr = JSON.stringify((db.broadcastNotifications || []).slice(0, 50));
    if (bcStr.length <= 45000) metaRows.push(['broadcastNotificationsJson', bcStr]);
    if (db.autoPushConfig) {
      metaRows.push(['autoPushConfigJson', JSON.stringify(db.autoPushConfig)]);
    }
    if (db.networkDiagram) {
      var networkDiagramStr = JSON.stringify(db.networkDiagram);
      if (networkDiagramStr.length > 40000) {
        throw new Error('Network diagram data is too large to safely store in Google Sheets.');
      }
      metaRows.push(['networkDiagramJson', networkDiagramStr]);
    }
    if (db.mikrotikConfig) {
      var mkCfgStr = JSON.stringify(db.mikrotikConfig);
      if (mkCfgStr.length <= 45000) metaRows.push(['mikrotikConfigJson', mkCfgStr]);
    }
    if (Array.isArray(db.mikrotikSessions) && db.mikrotikSessions.length > 0) {
      var mkSessStr = JSON.stringify(db.mikrotikSessions.slice(0, 250));
      if (mkSessStr.length > 45000) {
        mkSessStr = JSON.stringify(db.mikrotikSessions.slice(0, 100));
      }
      if (mkSessStr.length <= 45000) metaRows.push(['mikrotikSessionsJson', mkSessStr]);
    }

    replaceSheetRows(metaSheet, META_HEADERS, metaRows);

    return { ok: true, schemaVersion: SCHEMA_VERSION, syncedAt: new Date().toISOString() };
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  try {
    var secret = e && e.parameter ? e.parameter.secret : '';
    if (!isAuthorized(secret)) {
      return jsonResponse({ ok: false, error: 'Unauthorized secret token.' });
    }
    return jsonResponse(readAllData());
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var body = JSON.parse(raw);
    if (!isAuthorized(body.secret)) {
      return jsonResponse({ ok: false, error: 'Unauthorized secret token.' });
    }
    var action = String(body.action || 'syncAll');
    if (action === 'readAll') {
      return jsonResponse(readAllData());
    }
    if (action === 'syncAll' && body.database) {
      return jsonResponse(writeAllData(body.database));
    }
    return jsonResponse({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}
