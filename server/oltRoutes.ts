import crypto from 'crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import type { PortalDatabase, StoredEmployee } from './seedData.js';
import type {
  NavSection,
  NetworkConnectionSummary,
  OltConnectionMode,
  VsolOltStatusSnapshot,
  VsolOnuRecord,
} from '../src/types/portal';
import {
  buildDemoVsolOnus,
  correlateOltOnusWithMikrotikAndCustomers,
  generateIngestToken,
  mergeIncomingVsolOnus,
  parseOltPonPortCount,
  pollStoredOltDevice,
  resolveStoredOlts,
  verifyConstantTimeSecret,
  type StoredOltDevice,
} from './networkApi.js';
import {
  normalizeOltVendor,
  sanitizeOltHostInput,
  testOltSnmpConnection,
  validateOltHostTarget,
} from './oltSnmp.js';
import { normalizeOltWebProtocol } from './oltWebTelnet.js';
import { parseVsolOltOnuPayload } from '../src/utils/network.js';

interface AuthedRequest extends Request {
  employee?: StoredEmployee;
}

export interface RegisterOltRoutesContext {
  getDb: () => PortalDatabase;
  allowPrivateLan: boolean;
  requireAuth: (req: AuthedRequest, res: Response, next: NextFunction) => void;
  requirePermission: (section: NavSection) => (req: AuthedRequest, res: Response, next: NextFunction) => void;
  getAuthenticatedEmployee: (req: Request) => { employee: StoredEmployee; viaCookie: boolean } | null;
  verifyCsrfForCookieMutation: (req: Request) => boolean;
  persistDatabase: (db: PortalDatabase, options?: { awaitSheets?: boolean }) => Promise<{ ok: boolean; error?: string }>;
  saveDatabase: (db: PortalDatabase) => void;
  getCurrentOltSnapshot: () => VsolOltStatusSnapshot;
  getCurrentNetworkSummary: () => NetworkConnectionSummary;
  broadcastNetworkLiveUpdate: (reason: string) => void;
  recordServerNetworkTransitions: (params: {
    prevSessions?: PortalDatabase['mikrotikSessions'];
    nextSessions?: PortalDatabase['mikrotikSessions'];
    prevOnus?: VsolOnuRecord[];
    nextOnus?: VsolOnuRecord[];
  }) => void;
  syncSingleStoredOlt: (device: StoredOltDevice) => Promise<{
    ok: boolean;
    count: number;
    matchedPppoeCount: number;
    customersChanged: boolean;
    error?: string;
  }>;
}

export function registerOltRoutes(app: Express, ctx: RegisterOltRoutesContext): void {
  const {
    getDb,
    allowPrivateLan,
    requireAuth,
    requirePermission,
    getAuthenticatedEmployee,
    verifyCsrfForCookieMutation,
    persistDatabase,
    saveDatabase,
    getCurrentOltSnapshot,
    broadcastNetworkLiveUpdate,
    recordServerNetworkTransitions,
    syncSingleStoredOlt,
  } = ctx;

  app.get('/api/olt/status', requireAuth, async (req: AuthedRequest, res) => {
    const emp = req.employee!;
    if (!emp.permissions.olt && !emp.permissions.networkDiagram && !emp.permissions.mikrotik) {
      res.status(403).json({ error: 'Permission denied for OLT management.' });
      return;
    }
    res.json(getCurrentOltSnapshot());
  });

  app.post('/api/olt/devices', requireAuth, requirePermission('olt'), async (req, res, next) => {
    try {
      const db = getDb();
      const body = (req.body || {}) as Record<string, unknown>;
      const id = String(body.id ?? '').trim().slice(0, 64);
      const clientOwner = String(body.clientOwner ?? '').trim().slice(0, 80);
      const name = String(body.name ?? '').trim().slice(0, 80);
      const rawHost = sanitizeOltHostInput(body.ipHost ?? '');
      const vendor = normalizeOltVendor(body.vendor);
      const snmpCommunity = String(body.snmpCommunity ?? '').trim().slice(0, 80);
      const rawSnmpPort = Number(body.snmpPort ?? 161);
      const snmpPort =
        Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535 ? rawSnmpPort : 161;
      const snmpProfile = String(body.snmpProfile ?? 'v2c').trim().slice(0, 60) || 'v2c';
      const webTelnetUser = String(body.webTelnetUser ?? '').trim().slice(0, 80);
      const rawWebPassword = body.webPassword !== undefined ? String(body.webPassword) : undefined;
      const webProtocol = normalizeOltWebProtocol(body.webProtocol);
      const rawHttpPort = Number(body.httpPort ?? 80);
      const httpPort =
        Number.isInteger(rawHttpPort) && rawHttpPort >= 1 && rawHttpPort <= 65535 ? rawHttpPort : 80;
      const rawHttpsPort =
        body.httpsPort !== undefined && body.httpsPort !== null && String(body.httpsPort).trim() !== ''
          ? Number(body.httpsPort)
          : undefined;
      const httpsPort =
        rawHttpsPort !== undefined && Number.isInteger(rawHttpsPort) && rawHttpsPort >= 1 && rawHttpsPort <= 65535
          ? rawHttpsPort
          : undefined;
      const rawTelnetPort =
        body.telnetPort !== undefined && body.telnetPort !== null && String(body.telnetPort).trim() !== ''
          ? Number(body.telnetPort)
          : 23;
      const telnetPort =
        Number.isInteger(rawTelnetPort) && rawTelnetPort >= 1 && rawTelnetPort <= 65535 ? rawTelnetPort : 23;
      const ponPortCount = parseOltPonPortCount(body.ponPortCount);
      const rawMode = String(body.mode ?? 'snmp').trim().toLowerCase();
      const mode: OltConnectionMode =
        rawMode === 'api' || rawMode === 'push' ? rawMode : 'snmp';
      const opticalEndpointPath =
        String(body.opticalEndpointPath ?? '/api/olt/onus').trim().slice(0, 200) || '/api/olt/onus';
      const enabled = body.enabled !== false;

      if (!name) {
        res.status(400).json({ error: 'OLT Name আবশ্যক।' });
        return;
      }
      if (!rawHost && mode !== 'push') {
        res.status(400).json({ error: 'OLT IP / Host আবশ্যক।' });
        return;
      }
      if (rawHost) {
        const hostCheck = await validateOltHostTarget(rawHost, {
          allowPrivateLan,
        });
        if (!hostCheck.ok) {
          res.status(400).json({ error: hostCheck.error });
          return;
        }
      }

      const currentOlts = [...resolveStoredOlts(db.oltConfig, db.olts)];
      const nowIso = new Date().toISOString();
      const existingIdx = id ? currentOlts.findIndex((o) => o.id === id) : -1;

      if (existingIdx !== -1) {
        const prev = currentOlts[existingIdx];
        const nextPassword =
          rawWebPassword !== undefined
            ? rawWebPassword.trim()
              ? rawWebPassword.trim().slice(0, 120)
              : prev.webPassword
            : prev.webPassword;
        currentOlts[existingIdx] = {
          ...prev,
          clientOwner,
          name,
          ipHost: rawHost,
          vendor,
          snmpCommunity: snmpCommunity || prev.snmpCommunity || 'public',
          snmpPort,
          snmpProfile,
          webTelnetUser,
          webPassword: nextPassword,
          webProtocol,
          httpPort,
          ...(httpsPort !== undefined ? { httpsPort } : { httpsPort: undefined }),
          telnetPort,
          ponPortCount,
          mode,
          opticalEndpointPath,
          enabled,
          isDemoPreview: false,
          updatedAt: nowIso,
        };
      } else {
        const newDevice: StoredOltDevice = {
          id: `olt-${crypto.randomBytes(5).toString('hex')}`,
          clientOwner,
          name,
          ipHost: rawHost,
          vendor,
          snmpCommunity: snmpCommunity || 'public',
          snmpPort,
          snmpProfile,
          webTelnetUser,
          webPassword: rawWebPassword ? rawWebPassword.trim().slice(0, 120) : '',
          webProtocol,
          httpPort,
          ...(httpsPort !== undefined ? { httpsPort } : {}),
          telnetPort,
          ponPortCount,
          mode,
          opticalEndpointPath,
          enabled,
          ingestSecret: generateIngestToken('olt'),
          isDemoPreview: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        currentOlts.push(newDevice);
      }

      db.olts = currentOlts;
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('olt-config-saved');

      res.json({
        ok: true,
        message: existingIdx !== -1 ? `${name} আপডেট হয়েছে।` : `${name} সফলভাবে যুক্ত হয়েছে।`,
        snapshot: getCurrentOltSnapshot(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/olt/devices/:id/toggle', requireAuth, requirePermission('olt'), async (req, res, next) => {
    try {
      const db = getDb();
      const id = String(req.params.id || '').trim();
      const currentOlts = [...resolveStoredOlts(db.oltConfig, db.olts)];
      const target = currentOlts.find((d) => d.id === id);
      if (!target) {
        res.status(404).json({ error: 'OLT ডিভাইস পাওয়া যায়নি।' });
        return;
      }
      target.enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !target.enabled;
      target.updatedAt = new Date().toISOString();
      db.olts = currentOlts;
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('olt-toggled');
      res.json({
        ok: true,
        message: target.enabled
          ? `${target.name} OLT Sync চালু হয়েছে।`
          : `${target.name} OLT Sync বন্ধ করা হয়েছে।`,
        snapshot: getCurrentOltSnapshot(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/olt/devices/:id', requireAuth, requirePermission('olt'), async (req, res, next) => {
    try {
      const db = getDb();
      const id = String(req.params.id || '').trim();
      const currentOlts = [...resolveStoredOlts(db.oltConfig, db.olts)];
      const target = currentOlts.find((d) => d.id === id);
      if (!target) {
        res.status(404).json({ error: 'OLT ডিভাইস পাওয়া যায়নি।' });
        return;
      }
      const remaining = currentOlts.filter((d) => d.id !== id);
      db.olts = remaining;
      db.oltConfig = undefined;
      db.oltOnus = (db.oltOnus || []).filter((o) => {
        if (o.oltId) return o.oltId !== id;
        return remaining.length > 0;
      });
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('olt-deleted');
      res.json({
        ok: true,
        message: `${target.name} ডিলিট করা হয়েছে।`,
        snapshot: getCurrentOltSnapshot(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/olt/test', requireAuth, requirePermission('olt'), async (req, res, next) => {
    try {
      const db = getDb();
      const body = (req.body || {}) as Record<string, unknown>;
      const id = String(body.id ?? '').trim();
      const existing = id
        ? resolveStoredOlts(db.oltConfig, db.olts).find((d) => d.id === id)
        : undefined;
      const ipHost = sanitizeOltHostInput(body.ipHost ?? existing?.ipHost ?? '');
      const vendor = normalizeOltVendor(body.vendor ?? existing?.vendor);
      const snmpCommunity =
        String(body.snmpCommunity ?? existing?.snmpCommunity ?? 'public').trim() || 'public';
      const rawSnmpPort = Number(body.snmpPort ?? existing?.snmpPort ?? 161);
      const snmpPort =
        Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535 ? rawSnmpPort : 161;
      const snmpProfile = String(body.snmpProfile ?? existing?.snmpProfile ?? 'v2c').trim() || 'v2c';

      if (!ipHost) {
        res.status(400).json({ error: 'টেস্ট করার জন্য OLT IP / Host দিন।' });
        return;
      }

      const snmpRes = await testOltSnmpConnection(
        {
          id: existing?.id || 'olt-test',
          name: String(body.name ?? existing?.name ?? 'Test OLT').trim() || 'Test OLT',
          clientOwner: String(body.clientOwner ?? existing?.clientOwner ?? '').trim(),
          ipHost,
          vendor,
          snmpCommunity,
          snmpPort,
          snmpProfile,
        },
        { allowPrivateLan }
      );

      if (snmpRes.ok) {
        res.json({
          ok: true,
          sysName: snmpRes.sysName,
          sysDescr: snmpRes.sysDescr,
          message: `SNMP কানেকশন সফল (${snmpRes.sysName || ipHost})!`,
          snapshot: getCurrentOltSnapshot(),
        });
        return;
      }

      const testDevice: StoredOltDevice = {
        id: existing?.id || 'olt-test',
        clientOwner: String(body.clientOwner ?? existing?.clientOwner ?? '').trim(),
        name: String(body.name ?? existing?.name ?? 'Test OLT').trim() || 'Test OLT',
        ipHost,
        vendor,
        snmpCommunity,
        snmpPort,
        snmpProfile,
        webTelnetUser: String(body.webTelnetUser ?? existing?.webTelnetUser ?? '').trim(),
        webPassword:
          body.webPassword && String(body.webPassword).trim()
            ? String(body.webPassword).trim()
            : existing?.webPassword || '',
        webProtocol: normalizeOltWebProtocol(body.webProtocol ?? existing?.webProtocol),
        httpPort: Number(body.httpPort ?? existing?.httpPort ?? 80) || 80,
        httpsPort:
          body.httpsPort !== undefined && body.httpsPort !== null && String(body.httpsPort).trim() !== ''
            ? Number(body.httpsPort)
            : existing?.httpsPort,
        telnetPort: Number(body.telnetPort ?? existing?.telnetPort ?? 23) || 23,
        enabled: true,
        mode: (String(body.mode ?? existing?.mode ?? 'snmp') === 'api' ? 'api' : 'snmp') as OltConnectionMode,
        opticalEndpointPath: String(body.opticalEndpointPath ?? existing?.opticalEndpointPath ?? '/api/olt/onus'),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const fullTest = await pollStoredOltDevice(testDevice, { allowPrivateLan });
      if (fullTest.ok) {
        res.json({
          ok: true,
          sysName: fullTest.sysName,
          sysDescr: fullTest.sysDescr,
          onuCount: fullTest.onus.length,
          message: `OLT কানেকশন সফল — ${fullTest.onus.length}টি ONU পাওয়া গেছে (${fullTest.sysDescr || vendor})!`,
          snapshot: getCurrentOltSnapshot(),
        });
        return;
      }

      res.status(400).json({
        ok: false,
        error: fullTest.error || snmpRes.error,
        snapshot: getCurrentOltSnapshot(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/olt/devices/:id/sync', requireAuth, requirePermission('olt'), async (req, res, next) => {
    try {
      const db = getDb();
      const id = String(req.params.id || '').trim();
      const currentOlts = [...resolveStoredOlts(db.oltConfig, db.olts)];
      const device = currentOlts.find((d) => d.id === id);
      if (!device) {
        res.status(404).json({ error: 'OLT ডিভাইস পাওয়া যায়নি।' });
        return;
      }
      db.olts = currentOlts;
      const result = await syncSingleStoredOlt(device);
      if (result.customersChanged) {
        await persistDatabase(db);
      } else {
        saveDatabase(db);
      }
      broadcastNetworkLiveUpdate('olt-manual-sync');
      if (!result.ok) {
        res.status(400).json({
          ok: false,
          error: result.error || `${device.name} সিঙ্ক ব্যর্থ হয়েছে।`,
          snapshot: getCurrentOltSnapshot(),
        });
        return;
      }
      res.json({
        ok: true,
        count: result.count,
        matchedCount: result.matchedPppoeCount,
        message: `${device.name} থেকে ${result.count}টি ONU সিঙ্ক হয়েছে (${result.matchedPppoeCount}টি কাস্টমারের সাথে ম্যাচ হয়েছে)।`,
        snapshot: getCurrentOltSnapshot(),
        customers: db.customers,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/olt/sync', requireAuth, requirePermission('olt'), async (_req, res, next) => {
    try {
      const db = getDb();
      const currentOlts = [...resolveStoredOlts(db.oltConfig, db.olts)];
      const activeOlts = currentOlts.filter(
        (d) => d.enabled && d.ipHost.trim() && (d.mode === 'snmp' || d.mode === 'api')
      );
      if (activeOlts.length === 0) {
        res.status(400).json({
          ok: false,
          error: 'কোনো Enabled OLT পাওয়া যায়নি। আগে OLT যোগ করে Enable OLT Sync চালু করুন।',
          snapshot: getCurrentOltSnapshot(),
        });
        return;
      }
      db.olts = currentOlts;
      let totalOnus = 0;
      let anyChanged = false;
      const syncErrors: string[] = [];
      for (const device of activeOlts) {
        const r = await syncSingleStoredOlt(device);
        if (r.ok) {
          totalOnus += r.count;
          if (r.customersChanged) anyChanged = true;
        } else if (r.error) {
          syncErrors.push(`${device.name}: ${r.error}`);
        }
      }
      if (anyChanged) {
        await persistDatabase(db);
      } else {
        saveDatabase(db);
      }
      broadcastNetworkLiveUpdate('olt-sync-all');
      res.json({
        ok: syncErrors.length === 0,
        count: totalOnus,
        errors: syncErrors,
        message:
          syncErrors.length === 0
            ? `${activeOlts.length}টি OLT থেকে মোট ${totalOnus}টি ONU সিঙ্ক হয়েছে।`
            : syncErrors.join(' | '),
        snapshot: getCurrentOltSnapshot(),
        customers: db.customers,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/olt/demo-preview', requireAuth, requirePermission('olt'), async (_req, res, next) => {
    try {
      const db = getDb();
      const nowIso = new Date().toISOString();
      const existingOlts = [...resolveStoredOlts(db.oltConfig, db.olts)];
      let targetOlt = existingOlts[0];
      if (!targetOlt) {
        targetOlt = {
          id: 'olt-demo-1',
          clientOwner: 'SpeedNet Rupsha',
          name: 'Main POP OLT',
          ipHost: '192.168.88.2',
          vendor: 'VSOL',
          snmpCommunity: 'public',
          snmpPort: 161,
          snmpProfile: 'VSOL EPON',
          webTelnetUser: 'admin',
          webPassword: '',
          httpPort: 80,
          ponPortCount: 4,
          enabled: true,
          mode: 'snmp',
          ingestSecret: generateIngestToken('olt'),
          lastSyncAt: nowIso,
          isDemoPreview: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        existingOlts.push(targetOlt);
      } else {
        targetOlt.lastSyncAt = nowIso;
        targetOlt.lastError = undefined;
        targetOlt.isDemoPreview = true;
        targetOlt.updatedAt = nowIso;
      }

      const rawDemoOnus = buildDemoVsolOnus(db.customers).map((onu) => ({
        ...onu,
        oltId: targetOlt.id,
        oltName: targetOlt.name,
        vendor: targetOlt.vendor,
        clientOwner: targetOlt.clientOwner,
      }));
      const corr = correlateOltOnusWithMikrotikAndCustomers({
        onus: rawDemoOnus,
        mikrotikSessions: db.mikrotikSessions || [],
        customers: db.customers,
      });

      db.olts = existingOlts;
      db.oltOnus = corr.onus;
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('olt-demo-preview');

      res.json({
        ok: true,
        count: corr.onus.length,
        message: `${corr.onus.length}টি স্যাম্পল ONU অপটিক্যাল ডাটা (dBm ও Distance সহ) লোড হয়েছে।`,
        snapshot: getCurrentOltSnapshot(),
        customers: db.customers,
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/olt/onus', requireAuth, requirePermission('olt'), async (_req, res, next) => {
    try {
      const db = getDb();
      db.oltOnus = [];
      await persistDatabase(db);
      broadcastNetworkLiveUpdate('olt-onus-cleared');
      res.json({
        ok: true,
        message: 'OLT ONU ক্যাশ মুছে ফেলা হয়েছে।',
        snapshot: getCurrentOltSnapshot(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/olt/ingest', async (req: AuthedRequest, res, next) => {
    try {
      const db = getDb();
      const providedSecret = String(
        req.get('x-olt-secret') || req.get('x-ingest-secret') || req.body?.secret || ''
      ).trim();
      const storedOlts = [...resolveStoredOlts(db.oltConfig, db.olts)];
      const requestedOltId = String(req.body?.oltId ?? '').trim();
      const matchedOltBySecret = providedSecret
        ? storedOlts.find((d) => verifyConstantTimeSecret(providedSecret, d.ingestSecret)) ||
          (verifyConstantTimeSecret(providedSecret, process.env.VSOL_OLT_INGEST_SECRET)
            ? storedOlts.find((d) => d.id === requestedOltId) || storedOlts[0]
            : undefined)
        : undefined;

      if (!matchedOltBySecret) {
        const auth = getAuthenticatedEmployee(req);
        if (!auth || !auth.employee.permissions.olt) {
          res.status(401).json({ error: 'Unauthorized OLT ingest request.' });
          return;
        }
        if (auth.viaCookie && !verifyCsrfForCookieMutation(req)) {
          res.status(403).json({ error: 'CSRF check failed.' });
          return;
        }
      }

      const rawPayload = req.body?.onus ?? req.body?.data ?? req.body;
      const parsed = parseVsolOltOnuPayload(rawPayload);
      if (parsed.length === 0) {
        res.status(400).json({ error: 'কোনো বৈধ ONU ডাটা পাওয়া যায়নি।' });
        return;
      }

      const targetOlt =
        matchedOltBySecret ||
        storedOlts.find((d) => d.id === requestedOltId) ||
        storedOlts[0];
      const stamped = parsed.map((o) => ({
        ...o,
        ...(targetOlt
          ? {
              oltId: targetOlt.id,
              oltName: targetOlt.name,
              vendor: targetOlt.vendor,
              ...(targetOlt.clientOwner ? { clientOwner: targetOlt.clientOwner } : {}),
            }
          : {}),
      }));

      const prevOnus = db.oltOnus || [];
      const merged = mergeIncomingVsolOnus(prevOnus, stamped, targetOlt?.id);
      const correlated = correlateOltOnusWithMikrotikAndCustomers({
        onus: merged,
        mikrotikSessions: db.mikrotikSessions || [],
        customers: db.customers,
      });

      const nowIso = new Date().toISOString();
      db.oltOnus = correlated.onus;
      if (targetOlt) {
        targetOlt.lastSyncAt = nowIso;
        targetOlt.lastError = undefined;
        targetOlt.isDemoPreview = false;
        targetOlt.updatedAt = nowIso;
        db.olts = storedOlts;
      }

      recordServerNetworkTransitions({
        prevOnus,
        nextOnus: correlated.onus,
        prevSessions: db.mikrotikSessions || [],
        nextSessions: db.mikrotikSessions || [],
      });

      if (correlated.customersChanged) {
        await persistDatabase(db);
      } else {
        saveDatabase(db);
      }
      broadcastNetworkLiveUpdate('olt-ingest');

      res.json({
        ok: true,
        count: stamped.length,
        matchedCount: correlated.matchedPppoeCount,
        message: `${stamped.length}টি ONU ডাটা ইনজেস্ট হয়েছে।`,
        snapshot: getCurrentOltSnapshot(),
      });
    } catch (err) {
      next(err);
    }
  });
}
