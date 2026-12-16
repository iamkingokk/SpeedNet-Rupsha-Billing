import dns from 'dns/promises';
import net from 'net';
import snmp from 'net-snmp';
import type { OltVendor, OnuLinkStatus, VsolOnuRecord } from '../src/types/portal';
import { normalizeMacAddress } from '../src/utils/network.js';

export const OLT_VENDORS: readonly OltVendor[] = ['C-Data', 'HSGQ', 'VSOL', 'BDCOM'];

export const OLT_SNMP_PROFILES = [
  { value: 'v2c', label: 'SNMP v2c (Standard)' },
  { value: 'v1', label: 'SNMP v1 (Legacy)' },
  { value: 'C-Data EPON', label: 'C-Data EPON (SNMP v2c)' },
  { value: 'C-Data GPON', label: 'C-Data GPON (SNMP v2c)' },
  { value: 'HSGQ EPON', label: 'HSGQ EPON (SNMP v2c)' },
  { value: 'HSGQ GPON', label: 'HSGQ GPON (SNMP v2c)' },
  { value: 'VSOL EPON', label: 'VSOL EPON (SNMP v2c)' },
  { value: 'VSOL GPON', label: 'VSOL GPON (SNMP v2c)' },
  { value: 'BDCOM EPON', label: 'BDCOM EPON (SNMP v2c)' },
  { value: 'BDCOM GPON', label: 'BDCOM GPON (SNMP v2c)' },
] as const;

export interface SnmpWalkEntry {
  oid: string;
  value: unknown;
}

export interface OltSnmpPollTarget {
  id: string;
  name: string;
  clientOwner?: string;
  ipHost: string;
  vendor: OltVendor;
  snmpCommunity: string;
  snmpPort: number;
  snmpProfile: string;
}

const CLOUD_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

const LOOPBACK_OR_METADATA_V4 = (ip: string): boolean => {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  if (a === 0 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a >= 224) return true;
  return false;
};

const PRIVATE_LAN_V4 = (ip: string): boolean => {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
};

export function normalizeOltVendor(raw: unknown): OltVendor {
  const cleaned = String(raw ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (cleaned === 'cdata') return 'C-Data';
  if (cleaned === 'hsgq') return 'HSGQ';
  if (cleaned === 'bdcom') return 'BDCOM';
  return 'VSOL';
}

export function sanitizeOltHostInput(raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).hostname.trim();
    } catch {
      return trimmed;
    }
  }
  // Strip accidental path or trailing slash; keep IPv6 bracketed form if present
  const noPath = trimmed.split('/')[0].trim();
  if (noPath.startsWith('[')) {
    const closeIdx = noPath.indexOf(']');
    return closeIdx > 0 ? noPath.slice(1, closeIdx) : noPath;
  }
  const colonCount = (noPath.match(/:/g) || []).length;
  if (colonCount === 1) {
    return noPath.split(':')[0].trim();
  }
  return noPath;
}

export async function validateOltHostTarget(
  rawHost: string,
  options?: { allowPrivateLan?: boolean }
): Promise<{ ok: true; host: string } | { ok: false; error: string }> {
  const allowPrivateLan = Boolean(options?.allowPrivateLan);
  const host = sanitizeOltHostInput(rawHost);
  if (!host || host.length > 255 || /\s/.test(host)) {
    return {
      ok: false,
      error: 'অনুগ্রহ করে একটি বৈধ OLT IP বা Hostname দিন (যেমন 192.168.10.2 বা olt.isp.com)।',
    };
  }

  const lower = host.toLowerCase();
  if (CLOUD_METADATA_HOSTS.has(lower)) {
    return { ok: false, error: 'উক্ত হোস্টনেম নিরাপত্তা কারণে অনুমোদিত নয়।' };
  }
  if (!allowPrivateLan && (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal'))) {
    return {
      ok: false,
      error:
        'লোকালহোস্ট বা ইন্টারনাল হোস্টনেম ক্লাউড সার্ভার থেকে সরাসরি কানেক্ট করা যায় না। লোকাল সার্ভার ব্যবহার করুন অথবা পাবলিক IP/DDNS দিন।',
    };
  }

  if (net.isIPv4(host)) {
    if (LOOPBACK_OR_METADATA_V4(host) && !(allowPrivateLan && host.startsWith('127.'))) {
      return { ok: false, error: `রিজার্ভড বা মেটাডাটা IP (${host}) অনুমোদিত নয়।` };
    }
    if (!allowPrivateLan && PRIVATE_LAN_V4(host)) {
      return {
        ok: false,
        error:
          'প্রাইভেট LAN IP (যেমন 192.168.x.x / 10.x.x.x) ক্লাউড সার্ভার থেকে সরাসরি কানেক্ট হয় না। লোকাল সার্ভার থেকে রান করুন অথবা পাবলিক IP/Tunnel দিন।',
      };
    }
    return { ok: true, host };
  }

  if (net.isIPv6(host)) {
    const cleanV6 = host.toLowerCase();
    if (cleanV6 === '::' || cleanV6.startsWith('fe80:')) {
      return { ok: false, error: 'অবৈধ বা লিংক-লোকাল IPv6 ঠিকানা।' };
    }
    if (!allowPrivateLan && (cleanV6 === '::1' || cleanV6.startsWith('fc') || cleanV6.startsWith('fd'))) {
      return { ok: false, error: 'প্রাইভেট IPv6 ক্লাউড সার্ভার থেকে অনুমোদিত নয়।' };
    }
    return { ok: true, host };
  }

  // Hostname validation
  if (!/^[a-z0-9.-]+$/i.test(host)) {
    return { ok: false, error: 'OLT Hostname ফরম্যাট সঠিক নয়।' };
  }

  if (!allowPrivateLan) {
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records || records.length === 0) {
        return { ok: false, error: `হোস্টনেম (${host}) DNS-এ খুঁজে পাওয়া যায়নি।` };
      }
      if (records.some((r) => net.isIPv4(r.address) && (LOOPBACK_OR_METADATA_V4(r.address) || PRIVATE_LAN_V4(r.address)))) {
        return {
          ok: false,
          error: 'ডোমেইনটি প্রাইভেট LAN IP-তে পয়েন্ট করছে। লোকাল সার্ভার ব্যবহার করুন অথবা পাবলিক IP দিন।',
        };
      }
    } catch {
      return { ok: false, error: `হোস্টনেম (${host}) রিজলভ করা যায়নি।` };
    }
  }

  return { ok: true, host };
}

export function decodeSnmpMacValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) {
    if (value.length === 6) {
      const hex = Array.from(value, (b) => b.toString(16).padStart(2, '0')).join(':');
      const norm = normalizeMacAddress(hex);
      return norm === '00:00:00:00:00:00' || norm === 'FF:FF:FF:FF:FF:FF' ? null : norm;
    }
    const asText = value.toString('utf8').trim();
    if (/^([0-9a-f]{2}[:\-.]?){5}[0-9a-f]{2}$/i.test(asText) || /^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i.test(asText)) {
      const norm = normalizeMacAddress(asText);
      return norm === '00:00:00:00:00:00' ? null : norm;
    }
    if (/^[A-Za-z0-9_-]{8,16}$/.test(asText)) {
      return asText.toUpperCase();
    }
    if (value.length === 8) {
      // GPON 8-byte serial number: 4 ASCII vendor chars + 4 hex bytes
      const prefix = value.subarray(0, 4).toString('ascii');
      if (/^[A-Za-z0-9]{4}$/.test(prefix)) {
        const tail = Array.from(value.subarray(4), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
        return `${prefix.toUpperCase()}${tail}`;
      }
      return Array.from(value, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    }
    return null;
  }

  const str = String(value).trim();
  if (!str) return null;
  const cleanedHex = str.replace(/[^a-fA-F0-9]/g, '');
  if (cleanedHex.length === 12) {
    const norm = normalizeMacAddress(cleanedHex);
    return norm === '00:00:00:00:00:00' || norm === 'FF:FF:FF:FF:FF:FF' ? null : norm;
  }
  if (/^[A-Z0-9]{8,16}$/i.test(str)) {
    return str.toUpperCase();
  }
  return null;
}

export function decodeOpticalDbmValue(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (Buffer.isBuffer(value)) {
    const str = value.toString('utf8').trim();
    return decodeOpticalDbmValue(str);
  }
  let num: number;
  if (typeof value === 'number') {
    num = value;
  } else {
    const str = String(value).replace(/dBm|dbm/gi, '').trim();
    if (!str || str === '--' || str === 'N/A' || str === '-') return null;
    num = Number(str);
  }
  if (!Number.isFinite(num)) return null;

  // Common OLT SNMP sentinel values for offline / unreadable optical sensors
  if (
    num <= -60000 ||
    num >= 30000 ||
    num === -32768 ||
    num === -65535 ||
    num === 65535 ||
    num === -6553.5 ||
    num === -4000
  ) {
    return null;
  }

  let scaled = num;
  if (Math.abs(num) > 5500) {
    scaled = num / 1000;
  } else if (Math.abs(num) > 550) {
    scaled = num / 100;
  } else if (Math.abs(num) > 55) {
    scaled = num / 10;
  }

  if (scaled < -50 || scaled > 15) return null;
  return Number(scaled.toFixed(2));
}

export function decodeOnuStatusValue(value: unknown): OnuLinkStatus {
  if (typeof value === 'number') {
    if (value === 1 || value === 3) return 'Online';
    if (value === 4) return 'LOS';
    if (value === 5) return 'DyingGasp';
    return 'Offline';
  }
  const s = String(value ?? '').trim().toLowerCase();
  if (!s) return 'Offline';
  if (s === '1' || s === 'online' || s === 'up' || s === 'active' || s === 'registered' || s === 'authenticated') {
    return 'Online';
  }
  if (s.includes('dying') || s.includes('power')) return 'DyingGasp';
  if (s.includes('los') || s === '4') return 'LOS';
  if (s === '0' || s === '2' || s.includes('off') || s.includes('down') || s.includes('dereg')) {
    return 'Offline';
  }
  return 'Online';
}

export function parsePortAndOnuFromIfDescr(descr: string): { ponPort: string; onuId: string } | null {
  const clean = String(descr || '').trim();
  if (!clean) return null;
  // Matches: EPON0/1:1, GPON0/1:12, epon 0/2:5, gpon-onu_1/1/1:4
  const colonMatch = /^(?:(epon|gpon|xpon|pon)[-\s_a-z]*)?(\d+(?:\/\d+)+):(\d+)$/i.exec(clean);
  if (colonMatch) {
    const tech = (colonMatch[1] || 'EPON').toUpperCase();
    const portNum = colonMatch[2];
    const onuId = colonMatch[3];
    return { ponPort: `${tech}${portNum}`, onuId };
  }
  return null;
}

/**
 * Extracts normalized physical OLT PON port names (e.g., EPON0/1..EPON0/8, GPON0/1..GPON0/16)
 * from SNMP IF-MIB ifDescr entries, ignoring GE/XGE uplink, VLAN, Loopback, and Null interfaces.
 */
export function normalizePhysicalPonPortIfDescr(
  descr: string,
  defaultTech: 'EPON' | 'GPON' = 'EPON'
): string | null {
  const parsedOnu = parsePortAndOnuFromIfDescr(descr);
  if (parsedOnu) return parsedOnu.ponPort;

  const clean = String(descr || '').trim();
  if (!clean || clean.includes(':')) return null;

  // Exclude uplink/management interfaces even if named unusually
  if (/\b(?:ge|xge|gigabit|tengig|ether|eth|vlan|loop|null|mgmt|aux|trunk|lag)\b/i.test(clean)) {
    return null;
  }

  // Matches: EPON0/1, GPON 0/2, gpon-olt_1/1/1, epon-olt 0/3, PON0/4, PON-1, XPON1/2
  const portMatch = /^(epon|gpon|xpon|pon)(?:[-\s_]*(?:olt|port))?[-\s_/]*(\d+(?:\/\d+)*)$/i.exec(clean);
  if (!portMatch) return null;

  const rawTech = portMatch[1].toUpperCase();
  const tech = rawTech === 'PON' ? defaultTech : rawTech;
  const slotPath = portMatch[2].includes('/') ? portMatch[2] : `0/${portMatch[2]}`;
  return `${tech}${slotPath}`;
}

export function extractPonPortsFromSnmpWalk(
  entries: SnmpWalkEntry[],
  snmpProfile = ''
): string[] {
  const defaultTech = getSnmpProfileTech(snmpProfile);
  const ports = new Set<string>();
  for (const { oid, value } of entries) {
    if (!oid.startsWith('1.3.6.1.2.1.2.2.1.2.')) continue;
    const descr = normalizeSnmpText(value);
    const normalized = normalizePhysicalPonPortIfDescr(descr, defaultTech);
    if (normalized) ports.add(normalized);
  }
  return Array.from(ports).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function normalizeSnmpText(val: unknown): string {
  if (Buffer.isBuffer(val)) return val.toString('utf8').replace(/\0/g, '').trim();
  return String(val ?? '').replace(/\0/g, '').trim();
}

function getSnmpProfileTech(profile: string): 'EPON' | 'GPON' {
  return /gpon/i.test(profile) ? 'GPON' : 'EPON';
}

function buildBridgeFdbMap(entries: SnmpWalkEntry[]): Map<string, string[]> {
  // Maps ifIndex -> learned MAC addresses via BRIDGE-MIB
  const basePortToIfIndex = new Map<string, string>();
  const fdbMacs: Array<{ mac: string; bridgePort: string }> = [];

  for (const { oid, value } of entries) {
    if (oid.startsWith('1.3.6.1.2.1.17.1.4.1.2.')) {
      const bridgePort = oid.slice('1.3.6.1.2.1.17.1.4.1.2.'.length);
      const ifIdx = String(value ?? '').trim();
      if (bridgePort && ifIdx) basePortToIfIndex.set(bridgePort, ifIdx);
    } else if (oid.startsWith('1.3.6.1.2.1.17.4.3.1.2.')) {
      // OID suffix is 6 decimal octets: a.b.c.d.e.f
      const suffix = oid.slice('1.3.6.1.2.1.17.4.3.1.2.'.length);
      const octets = suffix.split('.').map((n) => Number(n));
      const bridgePort = String(value ?? '').trim();
      if (octets.length === 6 && octets.every((o) => o >= 0 && o <= 255) && bridgePort) {
        const mac = normalizeMacAddress(
          octets.map((o) => o.toString(16).padStart(2, '0')).join(':')
        );
        if (mac !== '00:00:00:00:00:00' && mac !== 'FF:FF:FF:FF:FF:FF') {
          fdbMacs.push({ mac, bridgePort });
        }
      }
    } else if (oid.startsWith('1.3.6.1.2.1.17.7.1.2.2.1.2.')) {
      // Q-BRIDGE-MIB dot1qTpFdbPort.<fdbId>.a.b.c.d.e.f
      const parts = oid.slice('1.3.6.1.2.1.17.7.1.2.2.1.2.'.length).split('.');
      const octets = parts.slice(-6).map((n) => Number(n));
      const bridgePort = String(value ?? '').trim();
      if (octets.length === 6 && octets.every((o) => o >= 0 && o <= 255) && bridgePort) {
        const mac = normalizeMacAddress(
          octets.map((o) => o.toString(16).padStart(2, '0')).join(':')
        );
        if (mac !== '00:00:00:00:00:00' && mac !== 'FF:FF:FF:FF:FF:FF') {
          fdbMacs.push({ mac, bridgePort });
        }
      }
    }
  }

  const byIfIndex = new Map<string, string[]>();
  for (const item of fdbMacs) {
    const ifIdx = basePortToIfIndex.get(item.bridgePort) || item.bridgePort;
    const existing = byIfIndex.get(ifIdx) || [];
    if (!existing.includes(item.mac)) {
      existing.push(item.mac);
      byIfIndex.set(ifIdx, existing);
    }
  }
  return byIfIndex;
}

/**
 * Pure parser converting collected SNMP varbinds for BDCOM, VSOL, C-Data, or HSGQ OLTs
 * into normalized VsolOnuRecord items (including learned clientMacs from BRIDGE-MIB).
 */
export function buildOnusFromSnmpWalk(params: {
  target: OltSnmpPollTarget;
  entries: SnmpWalkEntry[];
}): VsolOnuRecord[] {
  const { target, entries } = params;
  const nowIso = new Date().toISOString();
  const tech = getSnmpProfileTech(target.snmpProfile);
  const ifDescrByIdx = new Map<string, string>();
  const fdbByIfIndex = buildBridgeFdbMap(entries);

  for (const { oid, value } of entries) {
    if (oid.startsWith('1.3.6.1.2.1.2.2.1.2.')) {
      const idx = oid.slice('1.3.6.1.2.1.2.2.1.2.'.length);
      const descr = normalizeSnmpText(value);
      if (idx && descr) ifDescrByIdx.set(idx, descr);
    }
  }

  interface DraftOnu {
    key: string;
    ponPort: string;
    onuId: string;
    ifIndex?: string;
    macOrSn?: string;
    status?: OnuLinkStatus;
    onuRxDbm: number | null;
    oltRxDbm: number | null;
    txPowerDbm: number | null;
    distanceMeters: number | null;
    onuName?: string;
    description?: string;
    clientMacs: string[];
  }

  const drafts = new Map<string, DraftOnu>();
  const ensureDraft = (
    key: string,
    fallbackPort: string,
    fallbackOnuId: string,
    ifIndex?: string
  ): DraftOnu => {
    const existing = drafts.get(key);
    if (existing) return existing;
    const clientMacs = ifIndex ? [...(fdbByIfIndex.get(ifIndex) || [])] : [];
    const created: DraftOnu = {
      key,
      ponPort: fallbackPort,
      onuId: fallbackOnuId,
      ifIndex,
      onuRxDbm: null,
      oltRxDbm: null,
      txPowerDbm: null,
      distanceMeters: null,
      clientMacs,
    };
    drafts.set(key, created);
    return created;
  };

  // VSOL V1600D keeps ONU state and optical readings in separate indexed tables.
  if (target.vendor === 'VSOL') {
    const authPrefix = '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.';
    const diagPrefix = '1.3.6.1.4.1.37950.1.1.5.12.2.1.13.1.';
    const authColumns = new Map<string, Map<string, unknown>>();
    const diagRxByPortOnu = new Map<string, unknown>();

    for (const { oid, value } of entries) {
      if (oid.startsWith(authPrefix)) {
        const [column, ...rowParts] = oid.slice(authPrefix.length).split('.');
        const rowIndex = rowParts.join('.');
        if (!column || !rowIndex) continue;
        const rows = authColumns.get(column) || new Map<string, unknown>();
        rows.set(rowIndex, value);
        authColumns.set(column, rows);
      } else if (oid.startsWith(diagPrefix)) {
        const [column, ...indexParts] = oid.slice(diagPrefix.length).split('.');
        const index = indexParts.join('.');
        if (column === '7' && index) diagRxByPortOnu.set(index, value);
      }
    }

    const statuses = authColumns.get('5');
    const ports = authColumns.get('2');
    const onuIds = authColumns.get('3');
    if (statuses && ports && onuIds) {
      for (const [rowIndex, rawStatus] of statuses) {
        const ponNumber = Number(ports.get(rowIndex));
        const onuNumber = Number(onuIds.get(rowIndex));
        if (
          !Number.isInteger(ponNumber) ||
          ponNumber < 1 ||
          !Number.isInteger(onuNumber) ||
          onuNumber < 1
        ) {
          continue;
        }

        const ponPort = `EPON0/${ponNumber}`;
        const onuId = String(onuNumber);
        const status = decodeOnuStatusValue(rawStatus);
        const draft = ensureDraft(`vsol1600d:${ponPort}:${onuId}`, ponPort, onuId);
        const mac = decodeSnmpMacValue(authColumns.get('6')?.get(rowIndex));
        const name = normalizeSnmpText(authColumns.get('10')?.get(rowIndex));
        const rx = diagRxByPortOnu.get(`${ponNumber}.${onuNumber}`);
        if (mac) draft.macOrSn = mac;
        if (name) draft.onuName = name;
        draft.status = status;
        if (status === 'Online') draft.onuRxDbm = decodeOpticalDbmValue(rx);
      }
    }
  }

  // 1. Parse BDCOM / CTC EPON MIB (1.3.6.1.4.1.3320.101.*)
  for (const { oid, value } of entries) {
    if (!oid.startsWith('1.3.6.1.4.1.3320.101.')) continue;

    const matchPrefix = (prefix: string): string | null =>
      oid.startsWith(prefix) ? oid.slice(prefix.length) : null;

    const macIdx =
      matchPrefix('1.3.6.1.4.1.3320.101.10.1.1.3.') ||
      matchPrefix('1.3.6.1.4.1.3320.101.10.4.1.1.');
    const rxIdx = matchPrefix('1.3.6.1.4.1.3320.101.10.5.1.5.');
    const txIdx = matchPrefix('1.3.6.1.4.1.3320.101.10.5.1.6.');
    const oltRxIdx = matchPrefix('1.3.6.1.4.1.3320.101.108.1.3.');
    const distIdx = matchPrefix('1.3.6.1.4.1.3320.101.11.1.1.7.');
    const statusIdx =
      matchPrefix('1.3.6.1.4.1.3320.101.10.1.1.26.') ||
      matchPrefix('1.3.6.1.4.1.3320.101.11.1.1.6.');
    const descIdx =
      matchPrefix('1.3.6.1.4.1.3320.101.10.1.1.4.') ||
      matchPrefix('1.3.6.1.4.1.3320.101.10.1.1.7.');

    const rawIdx = macIdx || rxIdx || txIdx || oltRxIdx || distIdx || statusIdx || descIdx;
    if (!rawIdx) continue;

    // Extract primary ifIndex (first OID sub-id)
    const idxParts = rawIdx.split('.');
    const ifIndex = idxParts[0];
    const ifDescr = ifDescrByIdx.get(ifIndex) || '';
    const parsedPort = parsePortAndOnuFromIfDescr(ifDescr);
    const ponPort = parsedPort?.ponPort || `${tech}0/1`;
    const onuId = parsedPort?.onuId || idxParts[idxParts.length - 1] || ifIndex;
    const draft = ensureDraft(`3320:${ponPort}:${onuId}`, ponPort, onuId, ifIndex);

    if (macIdx) {
      const mac = decodeSnmpMacValue(value);
      if (mac) draft.macOrSn = mac;
    } else if (rxIdx) {
      draft.onuRxDbm = decodeOpticalDbmValue(value);
    } else if (txIdx) {
      draft.txPowerDbm = decodeOpticalDbmValue(value);
    } else if (oltRxIdx) {
      draft.oltRxDbm = decodeOpticalDbmValue(value);
    } else if (distIdx) {
      const dist = Number(value);
      if (Number.isFinite(dist) && dist >= 0 && dist < 100_000) {
        draft.distanceMeters = Math.round(dist);
      }
    } else if (statusIdx) {
      draft.status = decodeOnuStatusValue(value);
    } else if (descIdx) {
      const text = normalizeSnmpText(value);
      if (text) draft.description = text;
    }
  }

  // 2. Parse C-Data FD-ONU-MIB (1.3.6.1.4.1.34592.1.3.4.1.1.*)
  for (const { oid, value } of entries) {
    const prefix = '1.3.6.1.4.1.34592.1.3.4.1.1.';
    if (!oid.startsWith(prefix)) continue;
    const rest = oid.slice(prefix.length).split('.');
    if (rest.length < 4) continue;
    const col = rest[0];
    const slot = rest[1];
    const pon = rest[2];
    const onuId = rest[3];
    const ponPort = `${tech}${Number(slot) > 0 ? slot : '0'}/${pon}`;
    const draft = ensureDraft(`cdata:${ponPort}:${onuId}`, ponPort, onuId);

    if (col === '7') {
      const mac = decodeSnmpMacValue(value);
      if (mac) draft.macOrSn = mac;
    } else if (col === '10') {
      draft.status = decodeOnuStatusValue(value);
    } else if (col === '12') {
      const dist = Number(value);
      if (Number.isFinite(dist) && dist >= 0 && dist < 100_000) {
        draft.distanceMeters = Math.round(dist);
      }
    } else if (col === '35') {
      draft.onuRxDbm = decodeOpticalDbmValue(value);
    } else if (col === '2' || col === '3' || col === '4') {
      const text = normalizeSnmpText(value);
      if (text && !draft.onuName) draft.onuName = text;
      else if (text && !draft.description) draft.description = text;
    }
  }

  // 3. Parse VSOL GPON / XPON MIB (1.3.6.1.4.1.6296.101.23.3.1.1.*)
  for (const { oid, value } of entries) {
    const prefix = '1.3.6.1.4.1.6296.101.23.3.1.1.';
    if (!oid.startsWith(prefix)) continue;
    const rest = oid.slice(prefix.length).split('.');
    if (rest.length < 3) continue;
    const col = rest[0];
    const portId = rest[1];
    const onuId = rest[2];
    const ponPort = `GPON0/${portId}`;
    const draft = ensureDraft(`6296:${ponPort}:${onuId}`, ponPort, onuId);

    if (col === '2') {
      draft.status = decodeOnuStatusValue(value);
    } else if (col === '4') {
      const mac = decodeSnmpMacValue(value);
      if (mac) draft.macOrSn = mac;
    } else if (col === '10') {
      const dist = Number(value);
      if (Number.isFinite(dist) && dist >= 0 && dist < 100_000) {
        draft.distanceMeters = Math.round(dist);
      }
    } else if (col === '16') {
      draft.onuRxDbm = decodeOpticalDbmValue(value);
    } else if (col === '17' || col === '18') {
      const text = normalizeSnmpText(value);
      if (text) draft.description = text;
    }
  }

  // 4. Parse VSOL 37950 / HSGQ 50224 tables using index-aligned column matching
  const parseGenericIndexedVendor = (
    prefix: string,
    tag: string,
    colMap: { macCols: string[]; statusCols: string[]; rxCols: string[]; distCols: string[]; descCols: string[] }
  ) => {
    for (const { oid, value } of entries) {
      if (!oid.startsWith(prefix)) continue;
      const rest = oid.slice(prefix.length).split('.');
      if (rest.length < 2) continue;
      const col = rest[0];
      const suffix = rest.slice(1);
      const ponIdx = suffix.length >= 2 ? suffix[suffix.length - 2] : '1';
      const onuId = suffix[suffix.length - 1];
      const ponPort = `${tech}0/${ponIdx}`;
      const draft = ensureDraft(`${tag}:${ponPort}:${onuId}`, ponPort, onuId);

      if (colMap.macCols.includes(col)) {
        const mac = decodeSnmpMacValue(value);
        if (mac) draft.macOrSn = mac;
      } else if (colMap.statusCols.includes(col)) {
        draft.status = decodeOnuStatusValue(value);
      } else if (colMap.rxCols.includes(col)) {
        const rx = decodeOpticalDbmValue(value);
        if (rx !== null) draft.onuRxDbm = rx;
      } else if (colMap.distCols.includes(col)) {
        const dist = Number(value);
        if (Number.isFinite(dist) && dist >= 0 && dist < 100_000) {
          draft.distanceMeters = Math.round(dist);
        }
      } else if (colMap.descCols.includes(col)) {
        const text = normalizeSnmpText(value);
        if (text) draft.description = text;
      }
    }
  };

  parseGenericIndexedVendor('1.3.6.1.4.1.37950.1.1.5.12.1.1.', 'vsol37950a', {
    macCols: ['5', '4'],
    statusCols: ['8', '7'],
    rxCols: ['11'],
    distCols: ['10', '9'],
    descCols: ['6', '2'],
  });
  parseGenericIndexedVendor('1.3.6.1.4.1.37950.1.1.5.12.2.1.', 'vsol37950b', {
    macCols: ['3'],
    statusCols: ['4'],
    rxCols: ['5', '6'],
    distCols: ['8'],
    descCols: ['2'],
  });
  parseGenericIndexedVendor('1.3.6.1.4.1.50224.3.3.2.1.', 'hsgqepon', {
    macCols: ['3', '4'],
    statusCols: ['6', '7'],
    rxCols: ['5', '12'],
    distCols: ['27', '15'],
    descCols: ['2', '8'],
  });
  parseGenericIndexedVendor('1.3.6.1.4.1.50224.3.12.8.1.', 'hsgqgpon', {
    macCols: ['3', '4'],
    statusCols: ['6', '7'],
    rxCols: ['5', '16'],
    distCols: ['27', '10'],
    descCols: ['2', '18'],
  });

  // Deduplicate & materialize final ONU records
  const result: VsolOnuRecord[] = [];
  const seenKeys = new Set<string>();
  for (const d of drafts.values()) {
    if (!d.macOrSn && d.onuRxDbm === null && d.distanceMeters === null && d.clientMacs.length === 0) {
      continue;
    }
    const dedupeKey = `${d.ponPort}::${d.onuId}::${d.macOrSn || ''}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const macOrSn = d.macOrSn || d.clientMacs[0] || `ONU-${d.ponPort}-${d.onuId}`;
    const status: OnuLinkStatus =
      d.status || (d.onuRxDbm !== null ? 'Online' : 'Offline');

    result.push({
      id: `olt-${target.id}-${d.ponPort}-${d.onuId}-${macOrSn}`.replace(/[^a-zA-Z0-9_-]/g, '_'),
      oltId: target.id,
      oltName: target.name,
      vendor: target.vendor,
      ...(target.clientOwner ? { clientOwner: target.clientOwner } : {}),
      ponPort: d.ponPort,
      onuId: d.onuId,
      ...(d.onuName ? { onuName: d.onuName } : {}),
      macOrSn,
      ...(d.clientMacs.length > 0 ? { clientMacs: d.clientMacs } : {}),
      status,
      onuRxDbm: d.onuRxDbm,
      oltRxDbm: d.oltRxDbm,
      ...(d.txPowerDbm !== null ? { txPowerDbm: d.txPowerDbm } : {}),
      distanceMeters: d.distanceMeters,
      ...(d.description ? { description: d.description } : {}),
      powerStatus:
        status === 'Online'
          ? 'Power On'
          : status === 'DyingGasp'
            ? 'Power Off (DyingGasp)'
            : status === 'LOS'
              ? 'LOS (No Optical)'
              : 'Offline',
      lastUpdatedAt: nowIso,
    });
  }

  return result;
}

function createSnmpSession(
  target: OltSnmpPollTarget,
  options?: { version?: number; timeoutMs?: number }
): snmp.Session {
  const isV1 = options?.version !== undefined
    ? options.version === snmp.Version1
    : /\bv1\b/i.test(target.snmpProfile);
  return snmp.createSession(target.ipHost, target.snmpCommunity || 'public', {
    port: target.snmpPort || 161,
    version: isV1 ? snmp.Version1 : snmp.Version2c,
    timeout: options?.timeoutMs ?? 3500,
    retries: 1,
  });
}

function isSnmpTimeoutLikeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /timed?\s*out|timeout/i.test(msg);
}

async function connectSnmpSessionWithFallback(target: OltSnmpPollTarget): Promise<{
  session: snmp.Session;
  sysName: string;
  sysDescr: string;
}> {
  const explicitV1 = /\bv1\b/i.test(target.snmpProfile);
  const versionsToTry = explicitV1 ? [snmp.Version1] : [snmp.Version2c, snmp.Version1];
  let lastErr: unknown = null;

  for (let i = 0; i < versionsToTry.length; i += 1) {
    const version = versionsToTry[i];
    const session = createSnmpSession(target, {
      version,
      timeoutMs: i === 0 ? 3500 : 2500,
    });
    try {
      const sysInfo = await snmpGetAsync(session, [
        '1.3.6.1.2.1.1.5.0',
        '1.3.6.1.2.1.1.1.0',
        '1.3.6.1.2.1.1.3.0',
      ]);
      const sysName = normalizeSnmpText(sysInfo['1.3.6.1.2.1.1.5.0']) || target.name;
      const sysDescr = normalizeSnmpText(sysInfo['1.3.6.1.2.1.1.1.0']) || `${target.vendor} OLT`;
      return { session, sysName, sysDescr };
    } catch (err) {
      lastErr = err;
      try {
        session.close();
      } catch {
        // ignore close errors
      }
      if (!isSnmpTimeoutLikeError(err)) {
        break;
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('SNMP request timed out');
}

function snmpGetAsync(session: snmp.Session, oids: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    session.get(oids, (error, varbinds) => {
      if (error) {
        reject(error);
        return;
      }
      const out: Record<string, unknown> = {};
      for (const vb of varbinds || []) {
        if (!snmp.isVarbindError(vb)) {
          out[vb.oid] = vb.value;
        }
      }
      resolve(out);
    });
  });
}

function snmpSubtreeAsync(session: snmp.Session, rootOid: string): Promise<SnmpWalkEntry[]> {
  return new Promise((resolve) => {
    const entries: SnmpWalkEntry[] = [];
    session.subtree(
      rootOid,
      25,
      (varbinds) => {
        for (const vb of varbinds || []) {
          if (!snmp.isVarbindError(vb)) {
            entries.push({ oid: vb.oid, value: vb.value });
          }
        }
      },
      () => {
        // Resolve with whatever varbinds were collected so missing/unsupported branches don't abort other branches
        resolve(entries);
      }
    );
  });
}

function getVendorWalkBranches(vendor: OltVendor): string[] {
  const common = [
    '1.3.6.1.2.1.2.2.1.2', // ifDescr
    '1.3.6.1.2.1.17.1.4.1.2', // dot1dBasePortIfIndex
    '1.3.6.1.2.1.17.4.3.1.2', // dot1dTpFdbPort
  ];
  if (vendor === 'BDCOM') {
    return [...common, '1.3.6.1.4.1.3320.101.10', '1.3.6.1.4.1.3320.101.11', '1.3.6.1.4.1.3320.101.108'];
  }
  if (vendor === 'C-Data') {
    return [...common, '1.3.6.1.4.1.34592.1.3.4.1.1', '1.3.6.1.4.1.3320.101.10', '1.3.6.1.4.1.3320.101.11'];
  }
  if (vendor === 'HSGQ') {
    return [...common, '1.3.6.1.4.1.50224.3.3', '1.3.6.1.4.1.50224.3.12', '1.3.6.1.4.1.3320.101.10'];
  }
  // VSOL
  return [...common, '1.3.6.1.4.1.37950.1.1.5.12', '1.3.6.1.4.1.6296.101.23.3.1.1', '1.3.6.1.4.1.3320.101.10', '1.3.6.1.4.1.3320.101.11'];
}

export async function testOltSnmpConnection(
  target: OltSnmpPollTarget,
  options?: { allowPrivateLan?: boolean }
): Promise<{ ok: true; sysName: string; sysDescr: string } | { ok: false; error: string }> {
  const hostCheck = await validateOltHostTarget(target.ipHost, options);
  if (!hostCheck.ok) return hostCheck;

  let session: snmp.Session | null = null;
  try {
    const conn = await connectSnmpSessionWithFallback({ ...target, ipHost: hostCheck.host });
    session = conn.session;
    return { ok: true, sysName: conn.sysName, sysDescr: conn.sysDescr };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `${target.name} (${target.vendor}) SNMP (v2c/v1 :${Number(target.snmpPort) || 161}) কানেকশন ব্যর্থ: ${err.message}`
          : `${target.name} SNMP কানেকশন ব্যর্থ হয়েছে।`,
    };
  } finally {
    if (session) {
      try {
        session.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

export async function pollOltViaSnmp(
  target: OltSnmpPollTarget,
  options?: { allowPrivateLan?: boolean }
): Promise<
  | { ok: true; sysName: string; sysDescr: string; onus: VsolOnuRecord[]; ponPorts: string[] }
  | { ok: false; error: string }
> {
  const hostCheck = await validateOltHostTarget(target.ipHost, options);
  if (!hostCheck.ok) return hostCheck;

  const cleanTarget: OltSnmpPollTarget = { ...target, ipHost: hostCheck.host };
  let session: snmp.Session | null = null;

  try {
    const conn = await connectSnmpSessionWithFallback(cleanTarget);
    session = conn.session;

    const branches = getVendorWalkBranches(target.vendor);
    const allEntries: SnmpWalkEntry[] = [];
    for (const branch of branches) {
      const part = await snmpSubtreeAsync(session, branch);
      if (part.length > 0) allEntries.push(...part);
    }

    const ponPorts = extractPonPortsFromSnmpWalk(allEntries, target.snmpProfile);
    const onus = buildOnusFromSnmpWalk({ target: cleanTarget, entries: allEntries });
    return { ok: true, sysName: conn.sysName, sysDescr: conn.sysDescr, onus, ponPorts };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `${target.name} (${target.vendor}) SNMP (v2c/v1 :${Number(target.snmpPort) || 161}) পোলিং ব্যর্থ: ${err.message}`
          : `${target.name} থেকে SNMP ডাটা আনা যায়নি।`,
    };
  } finally {
    if (session) {
      try {
        session.close();
      } catch {
        // ignore close errors
      }
    }
  }
}
