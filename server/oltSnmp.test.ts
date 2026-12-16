import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  buildOnusFromSnmpWalk,
  decodeOpticalDbmValue,
  decodeSnmpMacValue,
  extractPonPortsFromSnmpWalk,
  normalizeOltVendor,
  sanitizeOltHostInput,
  validateOltHostTarget,
} from './oltSnmp.js';
import {
  buildOltWebOriginCandidates,
  parseTelnetOnuOutput,
  pollOltViaTelnetFallback,
  pollOltViaWebHttpFallback,
  stripTelnetIacBytes,
} from './oltWebTelnet.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

test('normalizeOltVendor normalizes C-Data, HSGQ, VSOL, and BDCOM', () => {
  assert.equal(normalizeOltVendor('c-data'), 'C-Data');
  assert.equal(normalizeOltVendor('CDATA'), 'C-Data');
  assert.equal(normalizeOltVendor('hsgq'), 'HSGQ');
  assert.equal(normalizeOltVendor('bdcom'), 'BDCOM');
  assert.equal(normalizeOltVendor('vsol'), 'VSOL');
});

test('validateOltHostTarget allows LAN IPs locally while blocking metadata and cloud-side LAN', async () => {
  assert.equal(sanitizeOltHostInput('http://192.168.10.2:8080/login'), '192.168.10.2');
  assert.equal((await validateOltHostTarget('192.168.10.2', { allowPrivateLan: true })).ok, true);
  assert.equal((await validateOltHostTarget('10.10.0.5', { allowPrivateLan: true })).ok, true);
  assert.equal((await validateOltHostTarget('192.168.10.2', { allowPrivateLan: false })).ok, false);
  assert.equal((await validateOltHostTarget('169.254.169.254', { allowPrivateLan: true })).ok, false);
  assert.equal(
    (await validateOltHostTarget('metadata.google.internal', { allowPrivateLan: true })).ok,
    false
  );
});

test('decodeSnmpMacValue and decodeOpticalDbmValue handle vendor formats and sentinels', () => {
  assert.equal(
    decodeSnmpMacValue(Buffer.from([0xa4, 0x2b, 0xb0, 0x15, 0x01, 0x09])),
    'A4:2B:B0:15:01:09'
  );
  assert.equal(decodeSnmpMacValue(Buffer.from([0, 0, 0, 0, 0, 0])), null);
  assert.equal(decodeSnmpMacValue('e067.b311.2233'), 'E0:67:B3:11:22:33');
  assert.equal(decodeOpticalDbmValue(-219), -21.9);
  assert.equal(decodeOpticalDbmValue(-2150), -21.5);
  assert.equal(decodeOpticalDbmValue(-19450), -19.45);
  assert.equal(decodeOpticalDbmValue(-65535), null);
  assert.equal(decodeOpticalDbmValue(-32768), null);
});

test('buildOnusFromSnmpWalk parses BDCOM/CTC OIDs and attaches BRIDGE-MIB clientMacs', () => {
  const onus = buildOnusFromSnmpWalk({
    target: {
      id: 'olt-bdcom-1',
      name: 'BDCOM Core',
      clientOwner: 'SpeedNet Rupsha',
      ipHost: '192.168.10.5',
      vendor: 'BDCOM',
      snmpCommunity: 'public',
      snmpPort: 161,
      snmpProfile: 'BDCOM EPON',
    },
    entries: [
      { oid: '1.3.6.1.2.1.2.2.1.2.113', value: Buffer.from('EPON0/1:3') },
      { oid: '1.3.6.1.2.1.17.1.4.1.2.50', value: 113 },
      { oid: '1.3.6.1.2.1.17.4.3.1.2.224.103.179.17.34.51', value: 50 },
      {
        oid: '1.3.6.1.4.1.3320.101.10.1.1.3.113',
        value: Buffer.from([0xa4, 0x2b, 0xb0, 0x01, 0x02, 0x03]),
      },
      { oid: '1.3.6.1.4.1.3320.101.10.5.1.5.113', value: -204 },
      { oid: '1.3.6.1.4.1.3320.101.108.1.3.113', value: -225 },
      { oid: '1.3.6.1.4.1.3320.101.11.1.1.7.113', value: 640 },
      { oid: '1.3.6.1.4.1.3320.101.10.1.1.26.113', value: 1 },
    ],
  });

  assert.equal(onus.length, 1);
  assert.equal(onus[0].oltId, 'olt-bdcom-1');
  assert.equal(onus[0].vendor, 'BDCOM');
  assert.equal(onus[0].ponPort, 'EPON0/1');
  assert.equal(onus[0].onuId, '3');
  assert.equal(onus[0].macOrSn, 'A4:2B:B0:01:02:03');
  assert.deepEqual(onus[0].clientMacs, ['E0:67:B3:11:22:33']);
  assert.equal(onus[0].onuRxDbm, -20.4);
  assert.equal(onus[0].oltRxDbm, -22.5);
  assert.equal(onus[0].distanceMeters, 640);
  assert.equal(onus[0].status, 'Online');
});

test('buildOnusFromSnmpWalk parses C-Data, VSOL GPON, and HSGQ SNMP tables', () => {
  const cdata = buildOnusFromSnmpWalk({
    target: {
      id: 'olt-cdata-1',
      name: 'C-Data Node',
      ipHost: '10.10.10.2',
      vendor: 'C-Data',
      snmpCommunity: 'public',
      snmpPort: 161,
      snmpProfile: 'C-Data EPON',
    },
    entries: [
      {
        oid: '1.3.6.1.4.1.34592.1.3.4.1.1.7.0.2.5',
        value: Buffer.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]),
      },
      { oid: '1.3.6.1.4.1.34592.1.3.4.1.1.10.0.2.5', value: 1 },
      { oid: '1.3.6.1.4.1.34592.1.3.4.1.1.12.0.2.5', value: 920 },
      { oid: '1.3.6.1.4.1.34592.1.3.4.1.1.35.0.2.5', value: -2310 },
    ],
  });
  assert.equal(cdata.length, 1);
  assert.equal(cdata[0].ponPort, 'EPON0/2');
  assert.equal(cdata[0].onuId, '5');
  assert.equal(cdata[0].macOrSn, '11:22:33:44:55:66');
  assert.equal(cdata[0].onuRxDbm, -23.1);
  assert.equal(cdata[0].distanceMeters, 920);

  const vsolGpon = buildOnusFromSnmpWalk({
    target: {
      id: 'olt-vsol-1',
      name: 'VSOL GPON',
      ipHost: '10.10.10.3',
      vendor: 'VSOL',
      snmpCommunity: 'public',
      snmpPort: 161,
      snmpProfile: 'VSOL GPON',
    },
    entries: [
      { oid: '1.3.6.1.4.1.6296.101.23.3.1.1.2.1.4', value: 1 },
      { oid: '1.3.6.1.4.1.6296.101.23.3.1.1.4.1.4', value: Buffer.from('VSOL12345678') },
      { oid: '1.3.6.1.4.1.6296.101.23.3.1.1.10.1.4', value: 1350 },
      { oid: '1.3.6.1.4.1.6296.101.23.3.1.1.16.1.4', value: -245 },
    ],
  });
  assert.equal(vsolGpon.length, 1);
  assert.equal(vsolGpon[0].ponPort, 'GPON0/1');
  assert.equal(vsolGpon[0].macOrSn, 'VSOL12345678');
  assert.equal(vsolGpon[0].onuRxDbm, -24.5);
  assert.equal(vsolGpon[0].distanceMeters, 1350);

  const hsgq = buildOnusFromSnmpWalk({
    target: {
      id: 'olt-hsgq-1',
      name: 'HSGQ OLT',
      ipHost: '10.10.10.4',
      vendor: 'HSGQ',
      snmpCommunity: 'public',
      snmpPort: 161,
      snmpProfile: 'HSGQ EPON',
    },
    entries: [
      { oid: '1.3.6.1.4.1.50224.3.3.2.1.3.1.7', value: 'aa:bb:cc:dd:ee:ff' },
      { oid: '1.3.6.1.4.1.50224.3.3.2.1.5.1.7', value: -189 },
      { oid: '1.3.6.1.4.1.50224.3.3.2.1.6.1.7', value: 1 },
      { oid: '1.3.6.1.4.1.50224.3.3.2.1.27.1.7', value: 510 },
    ],
  });
  assert.equal(hsgq.length, 1);
  assert.equal(hsgq[0].macOrSn, 'AA:BB:CC:DD:EE:FF');
  assert.equal(hsgq[0].onuRxDbm, -18.9);
  assert.equal(hsgq[0].distanceMeters, 510);
});

test('buildOnusFromSnmpWalk parses VSOL EPON status, ONU identity, and optical diagnostics tables', () => {
  const onus = buildOnusFromSnmpWalk({
    target: {
      id: 'olt-vsol-epon',
      name: 'VSOL EPON',
      ipHost: '192.168.10.6',
      vendor: 'VSOL',
      snmpCommunity: 'public',
      snmpPort: 161,
      snmpProfile: 'v2c',
    },
    entries: [
      { oid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.2.1', value: 3 },
      { oid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.3.1', value: 7 },
      { oid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.5.1', value: 1 },
      {
        oid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.6.1',
        value: Buffer.from([0xe0, 0x67, 0xb3, 0x11, 0x22, 0x33]),
      },
      { oid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.10.1', value: 'Customer ONU' },
      { oid: '1.3.6.1.4.1.37950.1.1.5.12.2.1.13.1.7.3.7', value: -2045 },
      { oid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.2.2', value: 3 },
      { oid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.3.2', value: 8 },
      { oid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.5.2', value: 2 },
      {
        oid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.6.2',
        value: Buffer.from([0xe0, 0x67, 0xb3, 0x11, 0x22, 0x34]),
      },
      { oid: '1.3.6.1.2.1.2.2.1.2.103', value: Buffer.from('EPON0/3') },
    ],
  });

  assert.equal(onus.length, 2);
  assert.equal(onus[0].ponPort, 'EPON0/3');
  assert.equal(onus[0].onuId, '7');
  assert.equal(onus[0].macOrSn, 'E0:67:B3:11:22:33');
  assert.equal(onus[0].onuName, 'Customer ONU');
  assert.equal(onus[0].status, 'Online');
  assert.equal(onus[0].onuRxDbm, -20.45);
  assert.equal(onus[1].ponPort, 'EPON0/3');
  assert.equal(onus[1].onuId, '8');
  assert.equal(onus[1].status, 'Offline');
});

test('parseTelnetOnuOutput parses BDCOM/VSOL CLI ONU tables and merges separate opm-diag lines', () => {
  const cliText = `
    EPON0/1:1   e067.b311.2233   online   -19.45 dBm   420m
    EPON0/1:2   b4a5.ac44.5566   los      -32.10 dBm   1.2km
    EPON0/2:3   4c:5e:0c:77:88:99   dying-gasp   -26.00 dBm   310m
    EPON0/3:1   aa:bb:cc:dd:ee:11   online
    EPON0/3:1   -20.80   -22.40   615m
  `;
  const onus = parseTelnetOnuOutput(cliText, 'VSOL');
  assert.equal(onus.length, 4);
  assert.equal(onus[0].ponPort, 'EPON0/1');
  assert.equal(onus[0].onuId, '1');
  assert.equal(onus[0].macOrSn, 'E0:67:B3:11:22:33');
  assert.equal(onus[0].status, 'Online');
  assert.equal(onus[0].onuRxDbm, -19.45);
  assert.equal(onus[0].distanceMeters, 420);

  assert.equal(onus[1].status, 'LOS');
  assert.equal(onus[1].distanceMeters, 1200);
  assert.equal(onus[2].status, 'DyingGasp');
  assert.equal(onus[3].ponPort, 'EPON0/3');
  assert.equal(onus[3].onuRxDbm, -20.8);
  assert.equal(onus[3].oltRxDbm, -22.4);
  assert.equal(onus[3].distanceMeters, 615);
});

test('buildOltWebOriginCandidates handles http, https, and both modes cleanly', () => {
  assert.deepEqual(
    buildOltWebOriginCandidates({
      host: '103.122.91.17',
      webProtocol: 'both',
      httpPort: 8080,
      httpsPort: 8443,
    }).map((c) => c.origin),
    ['https://103.122.91.17:8443', 'http://103.122.91.17:8080']
  );

  assert.deepEqual(
    buildOltWebOriginCandidates({
      host: '103.122.91.17',
      webProtocol: 'both',
      httpPort: 6363,
      httpsPort: null,
    }).map((c) => c.origin),
    ['http://103.122.91.17:6363', 'https://103.122.91.17:6363']
  );

  assert.deepEqual(
    buildOltWebOriginCandidates({
      host: '103.122.91.17',
      webProtocol: 'https',
      httpPort: 80,
      httpsPort: 9443,
    }).map((c) => c.origin),
    ['https://103.122.91.17:9443']
  );

  assert.deepEqual(
    buildOltWebOriginCandidates({
      host: '103.122.91.17',
      webProtocol: 'http',
      httpPort: 8088,
      httpsPort: 443,
    }).map((c) => c.origin),
    ['http://103.122.91.17:8088']
  );
});

test('pollOltViaWebHttpFallback extracts vendor HTML/JSON ONUs over HTTP and self-signed HTTPS', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/action/onuinfo.html') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`
        <table>
          <tr><th>Port</th><th>ONU</th><th>MAC</th><th>Status</th><th>Rx Power</th><th>Dist</th></tr>
          <tr><td>EPON0/1</td><td>4</td><td>AA:BB:CC:11:22:33</td><td>Online</td><td>-20.15 dBm</td><td>550 m</td></tr>
        </table>
      `);
      return;
    }
    res.statusCode = 404;
    res.end('Not found');
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address() as AddressInfo;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-tls-test-'));
  const keyPath = path.join(tmpDir, 'key.pem');
  const certPath = path.join(tmpDir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
    ],
    { stdio: 'ignore' }
  );
  const keyPem = fs.readFileSync(keyPath, 'utf8');
  const certPem = fs.readFileSync(certPath, 'utf8');
  const httpsSrv = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    if (req.url === '/action/onuinfo.html') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify([
          {
            ponPort: 'EPON0/2',
            onuId: '9',
            macOrSn: 'DD:EE:FF:11:22:33',
            status: 'Online',
            onuRxDbm: -21.4,
            distanceMeters: 740,
          },
        ])
      );
      return;
    }
    res.statusCode = 404;
    res.end('Not found');
  });
  await new Promise<void>((resolve) => httpsSrv.listen(0, '127.0.0.1', resolve));
  const httpsPort = (httpsSrv.address() as AddressInfo).port;

  try {
    const resHttp = await pollOltViaWebHttpFallback({
      host: '127.0.0.1',
      webProtocol: 'http',
      httpPort: port,
      vendor: 'VSOL',
      username: 'admin',
      password: 'pw',
    });
    assert.equal(resHttp.ok, true);
    if (resHttp.ok) {
      assert.ok(resHttp.matchedUrl.endsWith('/action/onuinfo.html'));
      assert.equal(resHttp.onus.length, 1);
      assert.equal(resHttp.onus[0].macOrSn, 'AA:BB:CC:11:22:33');
    }

    // Both mode with unreachable HTTP port falls over cleanly to self-signed HTTPS port
    const resBoth = await pollOltViaWebHttpFallback({
      host: '127.0.0.1',
      webProtocol: 'both',
      httpPort: 1,
      httpsPort,
      vendor: 'VSOL',
      username: 'admin',
      password: 'pw',
    });
    assert.equal(resBoth.ok, true);
    if (resBoth.ok) {
      assert.ok(resBoth.matchedUrl.startsWith(`https://127.0.0.1:${httpsPort}`));
      assert.equal(resBoth.onus[0].macOrSn, 'DD:EE:FF:11:22:33');
      assert.equal(resBoth.onus[0].onuRxDbm, -21.4);
    }
  } finally {
    srv.closeAllConnections?.();
    httpsSrv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    await new Promise<void>((resolve) => httpsSrv.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stripTelnetIacBytes strips raw IAC bytes cleanly and Telnet banner auto-detection triggers VSOL CLI polling', async () => {
  const replies: Buffer[] = [];
  const rawBanner = Buffer.concat([
    Buffer.from([0xff, 0xfb, 0x01, 0xff, 0xfb, 0x03, 0xff, 0xfd, 0x22]),
    Buffer.from('User Access Verification\r\nLogin: ', 'utf8'),
  ]);
  const cleanBanner = stripTelnetIacBytes(rawBanner, (r) => replies.push(r));
  assert.equal(cleanBanner, 'User Access Verification\r\nLogin: ');
  assert.equal(replies.length, 1);

  const openSockets = new Set<net.Socket>();
  // Mock VSOL EPON Telnet server on an arbitrary custom port (like :6363)
  const telSrv = net.createServer((sock) => {
    openSockets.add(sock);
    sock.on('error', () => {
      // Ignore client ECONNRESET during probe/banner peek teardown
    });
    sock.on('close', () => {
      openSockets.delete(sock);
    });
    let stage: 'user' | 'pass' | 'cli' = 'user';
    let lineBuf = '';
    sock.write(
      Buffer.concat([
        Buffer.from('\r\nHello, this is epon olt platform (version 1.00).\r\nUser Access Verification\r\n'),
        Buffer.from([0xff, 0xfb, 0x01, 0xff, 0xfb, 0x03]),
        Buffer.from('Login: '),
      ])
    );
    sock.on('data', (chunk) => {
      const text = stripTelnetIacBytes(chunk);
      lineBuf += text;
      if (!lineBuf.includes('\n')) return;
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() || '';
      for (const cmd of lines) {
        const cleanCmd = cmd.trim();
        if (stage === 'user') {
          stage = 'pass';
          sock.write('Password: ');
        } else if (stage === 'pass') {
          stage = 'cli';
          sock.write('\r\nepon-olt>');
        } else {
          if (cleanCmd === 'enable') {
            sock.write('\r\nepon-olt#');
          } else if (cleanCmd.startsWith('show onu auth-info')) {
            sock.write('\r\nEPON0/1:1  A4:2B:B0:99:88:77  online\r\nepon-olt#');
          } else if (cleanCmd.startsWith('show onu opm-diag')) {
            sock.write('\r\nEPON0/1:1  -19.20 dBm  450m\r\nepon-olt#');
          } else {
            sock.write('\r\nepon-olt#');
          }
        }
      }
    });
  });

  await new Promise<void>((resolve) => telSrv.listen(0, '127.0.0.1', resolve));
  const telPort = (telSrv.address() as AddressInfo).port;

  try {
    const httpProbe = await pollOltViaWebHttpFallback({
      host: '127.0.0.1',
      webProtocol: 'both',
      httpPort: telPort,
      vendor: 'VSOL',
      username: 'support',
      password: 'pw',
    });
    assert.equal(httpProbe.ok, false);
    if (!httpProbe.ok) {
      assert.equal(httpProbe.detectedTelnetPort, telPort);
    }

    const telRes = await pollOltViaTelnetFallback({
      host: '127.0.0.1',
      port: telPort,
      vendor: 'VSOL',
      username: 'support',
      password: 'pw',
    });
    assert.equal(telRes.ok, true);
    if (telRes.ok) {
      assert.equal(telRes.portUsed, telPort);
      assert.equal(telRes.onus.length, 1);
      assert.equal(telRes.onus[0].macOrSn, 'A4:2B:B0:99:88:77');
      assert.equal(telRes.onus[0].onuRxDbm, -19.2);
      assert.equal(telRes.onus[0].distanceMeters, 450);
    }
  } finally {
    for (const s of openSockets) {
      s.destroy();
    }
    await new Promise<void>((resolve) => telSrv.close(() => resolve()));
  }
});

test('extractPonPortsFromSnmpWalk discovers all physical PON ports and excludes uplinks/VLANs', () => {
  const ports = extractPonPortsFromSnmpWalk(
    [
      { oid: '1.3.6.1.2.1.2.2.1.2.1', value: Buffer.from('Loopback0') },
      { oid: '1.3.6.1.2.1.2.2.1.2.2', value: Buffer.from('vlan100') },
      { oid: '1.3.6.1.2.1.2.2.1.2.3', value: Buffer.from('GE0/1') },
      { oid: '1.3.6.1.2.1.2.2.1.2.4', value: Buffer.from('XGE0/1') },
      { oid: '1.3.6.1.2.1.2.2.1.2.5', value: Buffer.from('GigabitEthernet0/2') },
      { oid: '1.3.6.1.2.1.2.2.1.2.10', value: Buffer.from('EPON0/1') },
      { oid: '1.3.6.1.2.1.2.2.1.2.11', value: Buffer.from('EPON0/2') },
      { oid: '1.3.6.1.2.1.2.2.1.2.12', value: Buffer.from('EPON0/3') },
      { oid: '1.3.6.1.2.1.2.2.1.2.13', value: Buffer.from('EPON0/4') },
      { oid: '1.3.6.1.2.1.2.2.1.2.14', value: Buffer.from('epon-olt_0/5') },
      { oid: '1.3.6.1.2.1.2.2.1.2.15', value: Buffer.from('PON 0/6') },
      { oid: '1.3.6.1.2.1.2.2.1.2.201', value: Buffer.from('EPON0/2:14') },
    ],
    'VSOL EPON'
  );
  assert.deepEqual(ports, [
    'EPON0/1',
    'EPON0/2',
    'EPON0/3',
    'EPON0/4',
    'EPON0/5',
    'EPON0/6',
  ]);
});
