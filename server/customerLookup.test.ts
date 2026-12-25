import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

test('GET /api/public/customer-lookup validates params, enforces CORS, matches User ID/PPPoE + Mobile, and exposes only Name, Package, Expiry Date', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'speednet-lookup-test-'));
  const prevDataDir = process.env.SPEEDNET_DATA_DIR;
  const prevSheetsUrl = process.env.GOOGLE_APPS_SCRIPT_URL;
  process.env.SPEEDNET_DATA_DIR = tmpDir;
  delete process.env.GOOGLE_APPS_SCRIPT_URL;

  const fixtureDb = {
    adminClaimed: true,
    appsScriptUrl: '',
    customers: [
      {
        id: 'cust-1',
        custId: '15012',
        name: 'Rahim Uddin',
        mobile: '01711223344',
        packageName: '50 Mbps (500 TK)',
        netBill: 500,
        balance: -500,
        expDate: '2026-12-28',
        status: 'Active',
        pppoeUsername: 'rahim15012@sp',
        onuMac: 'AA:BB:CC:DD:EE:FF',
        routerWebIp: '172.19.112.10',
        routerWebPassword: 'secret-password',
        area: 'Rupsha East',
        tjNumber: 'TJ-02',
      },
    ],
    receipts: [],
    employees: [],
    pons: [],
    areas: [],
    tjBoxes: [],
  };
  fs.writeFileSync(path.join(tmpDir, 'speednet-db.json'), JSON.stringify(fixtureDb, null, 2));

  const { createApiApp } = await import('./app.js');
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. CORS preflight
    const preflight = await fetch(`${baseUrl}/api/public/customer-lookup`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://speednetrupsha.example.com' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

    // 2. Missing params -> 400
    const missingRes = await fetch(`${baseUrl}/api/public/customer-lookup?userId=15012`);
    assert.equal(missingRes.status, 400);

    // 3. Too short mobile -> 400
    const shortRes = await fetch(
      `${baseUrl}/api/public/customer-lookup?userId=15012&mobile=01711`
    );
    assert.equal(shortRes.status, 400);

    // 4. Mismatched mobile -> 404
    const wrongMobileRes = await fetch(
      `${baseUrl}/api/public/customer-lookup?userId=15012&mobile=01799999999`
    );
    assert.equal(wrongMobileRes.status, 404);

    // 5. Valid User ID + +880 mobile -> 200 with ONLY Name, Package, Expiry Date
    const okRes = await fetch(
      `${baseUrl}/api/public/customer-lookup?userId=15012&mobile=%2B8801711223344`
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('access-control-allow-origin'), '*');
    const okBody = (await okRes.json()) as {
      ok: boolean;
      found: boolean;
      customer: Record<string, unknown>;
    };
    assert.equal(okBody.ok, true);
    assert.equal(okBody.found, true);
    assert.deepEqual(okBody.customer, {
      name: 'Rahim Uddin',
      package: '50 Mbps (500 TK)',
      expiryDate: '2026-12-28',
      expiryDateFormatted: '28 December 2026',
    });

    // Ensure sensitive fields are NOT exposed
    const raw = JSON.stringify(okBody);
    assert.equal(raw.includes('secret-password'), false);
    assert.equal(raw.includes('172.19.112.10'), false);
    assert.equal(raw.includes('AA:BB:CC:DD:EE:FF'), false);
    assert.equal(raw.includes('balance'), false);
    assert.equal(raw.includes('netBill'), false);

    // 6. Matches PPPoE username without realm + Bengali digits mobile
    const pppoeRes = await fetch(
      `${baseUrl}/api/public/customer-lookup?userId=rahim15012&mobile=${encodeURIComponent('০১৭১১২২৩৩৪৪')}`
    );
    assert.equal(pppoeRes.status, 200);
    const pppoeBody = (await pppoeRes.json()) as { found: boolean; customer: { name: string } };
    assert.equal(pppoeBody.found, true);
    assert.equal(pppoeBody.customer.name, 'Rahim Uddin');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDataDir === undefined) delete process.env.SPEEDNET_DATA_DIR;
    else process.env.SPEEDNET_DATA_DIR = prevDataDir;
    if (prevSheetsUrl === undefined) delete process.env.GOOGLE_APPS_SCRIPT_URL;
    else process.env.GOOGLE_APPS_SCRIPT_URL = prevSheetsUrl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
