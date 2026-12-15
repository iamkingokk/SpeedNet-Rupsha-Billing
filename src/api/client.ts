import type {
  AdminBroadcastRecord,
  AutoPushConfig,
  BroadcastPriority,
  BroadcastTargetMode,
  Customer,
  EmployeePublic,
  EmployeeRole,
  MikrotikConnectionMode,
  MikrotikPollingIntervalSec,
  MikrotikRouterInfo,
  MikrotikSession,
  MikrotikStatusSnapshot,
  MikrotikSyslogTopic,
  NetworkConnectionSummary,
  NetworkDiagramConfig,
  NetworkNotificationEventItem,
  OltConnectionMode,
  OltVendor,
  OltWebProtocol,
  PaymentMethod,
  PaymentReceipt,
  PonArea,
  PonGroup,
  PonTjBox,
  PortalDataSnapshot,
  PushDevicePublic,
  SectionPermissions,
  UploadPreviewRow,
  VsolOltStatusSnapshot,
  VsolOnuRecord,
} from '../types/portal';

// In-memory Bearer token fallback alongside HttpOnly session cookie
let authToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

// Ephemeral in-memory ECDH P-256 + AES-256-GCM transport session (never persisted to storage)
interface ActiveTransportSession {
  sid: string;
  aesKey: CryptoKey;
}
let transportSession: ActiveTransportSession | null = null;
let handshakeInFlight: Promise<ActiveTransportSession | null> | null = null;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function canUseWebCryptoTransport(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.isSecureContext) &&
    Boolean(window.crypto?.subtle)
  );
}

async function ensureTransportSession(): Promise<ActiveTransportSession | null> {
  if (!canUseWebCryptoTransport()) return null;
  if (transportSession) return transportSession;
  if (handshakeInFlight) return handshakeInFlight;

  handshakeInFlight = (async () => {
    try {
      const keyPair = await window.crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits']
      );
      const rawClientPub = new Uint8Array(
        await window.crypto.subtle.exportKey('raw', keyPair.publicKey)
      );
      const res = await fetch('/api/sec/handshake', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SpeedNetPortal',
        },
        credentials: 'include',
        body: JSON.stringify({ clientPublicKey: bytesToBase64(rawClientPub) }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        sid?: string;
        serverPublicKey?: string;
        salt?: string;
      };
      if (!data.sid || !data.serverPublicKey || !data.salt) return null;

      const serverPubKey = await window.crypto.subtle.importKey(
        'raw',
        base64ToBytes(data.serverPublicKey),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        []
      );
      const sharedBits = await window.crypto.subtle.deriveBits(
        { name: 'ECDH', public: serverPubKey },
        keyPair.privateKey,
        256
      );
      const hkdfKey = await window.crypto.subtle.importKey(
        'raw',
        sharedBits,
        'HKDF',
        false,
        ['deriveKey']
      );
      const infoBytes = new TextEncoder().encode('speednet-transport-v1');
      const aesKey = await window.crypto.subtle.deriveKey(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: base64ToBytes(data.salt),
          info: infoBytes,
        },
        hkdfKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );

      transportSession = { sid: data.sid, aesKey };
      return transportSession;
    } catch {
      return null;
    } finally {
      handshakeInFlight = null;
    }
  })();

  return handshakeInFlight;
}

async function encryptBodyWithSession(
  aesKey: CryptoKey,
  rawJsonBody: string
): Promise<string> {
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(rawJsonBody);
  const cipherBuf = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    encoded
  );
  return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipherBuf))}`;
}

async function decryptEnvelopeWithSession(
  aesKey: CryptoKey,
  envelopeToken: string
): Promise<unknown> {
  const parts = envelopeToken.split('.');
  if (parts.length !== 2) {
    throw new Error('Malformed encrypted response');
  }
  const iv = base64ToBytes(parts[0]);
  const combined = base64ToBytes(parts[1]);
  const plainBuf = await window.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    combined
  );
  return JSON.parse(new TextDecoder().decode(plainBuf)) as unknown;
}

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setOnUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  attempt = 0
): Promise<T> {
  const activeSec = await ensureTransportSession();
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'SpeedNetPortal');
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  let bodyToSend = options.body;
  if (activeSec) {
    headers.set('X-Sec-Session', activeSec.sid);
    if (typeof options.body === 'string' && options.body.length > 0) {
      try {
        const enc = await encryptBodyWithSession(activeSec.aesKey, options.body);
        bodyToSend = JSON.stringify({ _enc: enc });
        headers.set('Content-Type', 'application/json');
      } catch {
        // Fallback to plain JSON body if WebCrypto encrypt fails
      }
    }
  }

  const res = await fetch(path, {
    ...options,
    body: bodyToSend,
    headers,
    credentials: 'include',
  });

  if (
    (res.status === 428 || res.headers.get('x-sec-rehandshake') === '1') &&
    attempt === 0
  ) {
    transportSession = null;
    return apiFetch<T>(path, options, 1);
  }

  let data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (
    activeSec &&
    data &&
    typeof data === 'object' &&
    typeof data._enc === 'string'
  ) {
    try {
      data = (await decryptEnvelopeWithSession(activeSec.aesKey, data._enc)) as Record<
        string,
        unknown
      >;
    } catch {
      if (attempt === 0) {
        transportSession = null;
        return apiFetch<T>(path, options, 1);
      }
      throw new Error('Secure response verification failed.');
    }
  }

  if (!res.ok) {
    if (
      res.status === 401 &&
      !path.startsWith('/api/auth/login') &&
      !path.startsWith('/api/auth/setup') &&
      !path.startsWith('/api/auth/status')
    ) {
      authToken = null;
      unauthorizedHandler?.();
    }
    const errMsg = typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export interface LiveNetworkStreamSnapshot {
  reason: string;
  updatedAt: string;
  mikrotikSessions: MikrotikSession[];
  oltOnus?: VsolOnuRecord[];
  networkEvents: NetworkNotificationEventItem[];
  networkSummary: NetworkConnectionSummary;
}

export const api = {
  getAuthStatus: () =>
    apiFetch<{
      needsSetup: boolean;
      employee?: EmployeePublic | null;
      sheetsConnected?: boolean;
      sheetsWarning?: string | null;
    }>('/api/auth/status'),

  setupAdmin: (payload: { name: string; mobile: string; pin: string }) =>
    apiFetch<{ token: string; employee: EmployeePublic }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { mobile: string; pin: string }) =>
    apiFetch<{ token: string; employee: EmployeePublic }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getPortalData: (refresh = false) =>
    apiFetch<PortalDataSnapshot>(refresh ? '/api/portal-data?refresh=1' : '/api/portal-data'),

  getAppsScriptTemplate: () =>
    apiFetch<{ code: string; filename: string }>('/api/apps-script-template'),

  getAppsScriptStatus: () =>
    apiFetch<{
      configured: boolean;
      url: string;
      source: 'portal' | 'env' | 'none';
      hasSecret: boolean;
      isServerless?: boolean;
      counts: { customers: number; receipts: number; employees: number };
    }>('/api/apps-script/status'),

  saveAppsScriptConfig: (url: string) =>
    apiFetch<{
      ok: boolean;
      connected: boolean;
      url: string;
      source: 'portal' | 'env' | 'none';
      syncedAt?: string;
      message: string;
      counts: { customers: number; receipts: number; employees: number };
    }>('/api/apps-script/config', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  clearAppsScriptConfig: () =>
    apiFetch<{
      ok: boolean;
      configured: boolean;
      url: string;
      source: 'portal' | 'env' | 'none';
    }>('/api/apps-script/config', {
      method: 'DELETE',
    }),

  syncAppsScript: (direction: 'push' | 'pull' = 'push') =>
    apiFetch<{
      ok: boolean;
      direction: 'push' | 'pull';
      message: string;
      syncedAt: string;
      counts: { customers: number; receipts: number; employees: number };
    }>('/api/apps-script/sync', {
      method: 'POST',
      body: JSON.stringify({ direction }),
    }),

  getDatabaseStatus: () =>
    apiFetch<{
      ok: boolean;
      schemaVersion: string;
      storageMode: 'serverless_sheets' | 'local_json_plus_sheets';
      localFile: {
        exists: boolean;
        sizeBytes: number;
        backupExists: boolean;
        backupSizeBytes: number;
        lastSavedAt: string | null;
        lastWriteError: string | null;
        recoveredFromBackupOnBoot: boolean;
      };
      sheets: {
        configured: boolean;
        source: 'portal' | 'env' | 'none';
        hasSecret: boolean;
        lastHydratedAt: string | null;
        lastReadError: string | null;
        lastWriteError: string | null;
      };
      integrity: {
        healthy: boolean;
        pendingRepairs: string[];
        bootRepairs: string[];
      };
      counts: {
        customers: number;
        receipts: number;
        employees: number;
        pons: number;
        areas: number;
        tjBoxes: number;
        mikrotikSessions: number;
      };
    }>('/api/database/status'),

  downloadDatabaseBackup: async (): Promise<{ filename: string; text: string }> => {
    const headers = new Headers();
    headers.set('X-Requested-With', 'SpeedNetPortal');
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    const res = await fetch('/api/database/backup', {
      method: 'GET',
      credentials: 'include',
      headers,
    });
    if (!res.ok) {
      throw new Error(`Backup export failed (HTTP ${res.status})`);
    }
    const disposition = res.headers.get('content-disposition') || '';
    const match = /filename="([^"]+)"/i.exec(disposition);
    const filename = match ? match[1] : `speednet-rupsha-db-backup.json`;
    const text = await res.text();
    return { filename, text };
  },

  getDiscordStatus: () =>
    apiFetch<{
      configured: boolean;
      maskedUrl: string;
      source: 'portal' | 'env' | 'none';
      enabled: boolean;
      sendHour: number;
      sendMinute: number;
      sendTime: string;
      timezone: string;
      lastSentDate: string | null;
      lastSentAt: string | null;
      lastError: string | null;
      todayDate: string;
      tomorrowDate: string;
      counts: {
        tomorrowExpiring: number;
        totalTargets: number;
        alreadySentCount: number;
        alreadySentCustIds: string[];
      };
      expiredChannel: {
        configured: boolean;
        maskedUrl: string;
        source: 'portal' | 'env' | 'none';
        enabled: boolean;
        sendHour: number;
        sendMinute: number;
        sendTime: string;
        intervalDays: number;
        timezone: string;
        lastSentDate: string | null;
        lastSentAt: string | null;
        lastError: string | null;
        nextSendDate: string;
        expiredCount: number;
        alreadySentCount: number;
        alreadySentCustIds: string[];
      };
    }>('/api/discord/status'),

  saveDiscordConfig: (payload: {
    webhookUrl?: string;
    enabled: boolean;
    sendHour: number;
    sendMinute: number;
  }) =>
    apiFetch<{
      ok: boolean;
      configured: boolean;
      maskedUrl: string;
      source: 'portal' | 'env' | 'none';
      enabled: boolean;
      sendHour: number;
      sendMinute: number;
      sendTime: string;
      timezone: string;
      message: string;
    }>('/api/discord/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  clearDiscordConfig: () =>
    apiFetch<{
      ok: boolean;
      configured: boolean;
      maskedUrl: string;
      source: 'portal' | 'env' | 'none';
    }>('/api/discord/config', {
      method: 'DELETE',
    }),

  sendDiscordReminderNow: (isTest = false) =>
    apiFetch<{
      ok: boolean;
      sentMessages: number;
      customerCount: number;
      skippedAlreadySent?: number;
      sentAt: string;
      message: string;
    }>('/api/discord/send-now', {
      method: 'POST',
      body: JSON.stringify({ isTest }),
    }),

  saveDiscordExpiredConfig: (payload: {
    webhookUrl?: string;
    enabled: boolean;
    sendHour: number;
    sendMinute: number;
    intervalDays: number;
  }) =>
    apiFetch<{
      ok: boolean;
      configured: boolean;
      maskedUrl: string;
      source: 'portal' | 'env' | 'none';
      enabled: boolean;
      sendHour: number;
      sendMinute: number;
      sendTime: string;
      intervalDays: number;
      timezone: string;
      nextSendDate: string;
      message: string;
    }>('/api/discord/expired/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  clearDiscordExpiredConfig: () =>
    apiFetch<{
      ok: boolean;
      configured: boolean;
      maskedUrl: string;
      source: 'portal' | 'env' | 'none';
    }>('/api/discord/expired/config', {
      method: 'DELETE',
    }),

  sendDiscordExpiredNow: (isTest = false) =>
    apiFetch<{
      ok: boolean;
      sentMessages: number;
      customerCount: number;
      skippedAlreadySent?: number;
      sentAt: string;
      lastSentDate: string | null;
      nextSendDate: string;
      message: string;
    }>('/api/discord/expired/send-now', {
      method: 'POST',
      body: JSON.stringify({ isTest }),
    }),

  createCustomer: (payload: {
    custId: string;
    name: string;
    mobile: string;
    packageName: string;
    netBill: number;
    balance: number;
    expDate: string;
    status: string;
    ponId?: string;
    area?: string;
    tjNumber?: string;
    oltToTjMeters?: number;
    tjDistanceMeters?: number;
    manualPowerDbm?: number | null;
    fiberCoreColor?: string;
    splitterPort?: number | null;
    linkDownSmsEnabled?: boolean;
    linkDownMuted?: boolean;
    pppoeUsername?: string;
    onuMac?: string;
    lastPaymentDate?: string;
    isNewConnection?: boolean;
  }) =>
    apiFetch<{ customer: Customer }>('/api/customers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCustomer: (
    id: string,
    payload: {
      custId: string;
      name: string;
      mobile: string;
      packageName: string;
      netBill: number;
      balance: number;
      expDate: string;
      status: string;
      ponId?: string;
      area?: string;
      tjNumber?: string;
      oltToTjMeters?: number | null;
      tjDistanceMeters?: number | null;
      manualPowerDbm?: number | null;
      fiberCoreColor?: string | null;
      splitterPort?: number | null;
      linkDownSmsEnabled?: boolean;
      linkDownMuted?: boolean;
      pppoeUsername?: string;
      onuMac?: string;
      lastPaymentDate?: string;
      isNewConnection?: boolean;
    }
  ) =>
    apiFetch<{ customer: Customer }>(`/api/customers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  updateCustomerLinkDownAlert: (
    id: string,
    payload: boolean | { enabled?: boolean; muted?: boolean }
  ) =>
    apiFetch<{ ok: boolean; customer: Customer }>(
      `/api/customers/${encodeURIComponent(id)}/link-down-alert`,
      {
        method: 'PATCH',
        body: JSON.stringify(
          typeof payload === 'boolean' ? { enabled: payload } : payload
        ),
      }
    ),

  updateCustomerNetworkNotifications: (id: string, enabled: boolean) =>
    apiFetch<{ ok: boolean; customer: Customer }>(
      `/api/customers/${encodeURIComponent(id)}/network-notifications`,
      {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      }
    ),

  deleteCustomer: (id: string) =>
    apiFetch<{ ok: boolean; networkDiagram?: NetworkDiagramConfig }>(
      `/api/customers/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      }
    ),

  createPon: (payload: {
    name: string;
    description?: string;
    splitterRatio?: string;
    measuredPowerDbm?: number;
    coreColor?: string;
  }) =>
    apiFetch<{ pon: PonGroup }>('/api/pons', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePon: (
    id: string,
    payload: {
      name: string;
      description?: string;
      splitterRatio?: string | null;
      measuredPowerDbm?: number | null;
      coreColor?: string | null;
    }
  ) =>
    apiFetch<{ pon: PonGroup }>(`/api/pons/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deletePon: (id: string) =>
    apiFetch<{ ok: boolean; areas: PonArea[]; tjBoxes?: PonTjBox[]; customers: Customer[] }>(
      `/api/pons/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  createTjBox: (payload: {
    ponId: string;
    name: string;
    area?: string;
    parentTjId?: string;
    parentSplitterPort?: number;
    splitterRatio?: string;
    oltToTjMeters?: number;
    measuredPowerDbm?: number;
    coreColor?: string;
  }) =>
    apiFetch<{ tjBox: PonTjBox }>('/api/tjs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTjBox: (
    id: string,
    payload: {
      ponId: string;
      name: string;
      area?: string;
      parentTjId?: string | null;
      parentSplitterPort?: number | null;
      splitterRatio?: string | null;
      oltToTjMeters?: number | null;
      measuredPowerDbm?: number | null;
      coreColor?: string | null;
    }
  ) =>
    apiFetch<{ tjBox: PonTjBox; customers?: Customer[] }>(`/api/tjs/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteTjBox: (id: string) =>
    apiFetch<{ ok: boolean; tjBoxes?: PonTjBox[]; customers: Customer[] }>(
      `/api/tjs/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      }
    ),

  createArea: (payload: { ponId: string; name: string }) =>
    apiFetch<{ area: PonArea }>('/api/areas', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateArea: (id: string, payload: { ponId: string; name: string }) =>
    apiFetch<{ area: PonArea; customers?: Customer[] }>(
      `/api/areas/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  deleteArea: (id: string) =>
    apiFetch<{ ok: boolean; customers: Customer[] }>(`/api/areas/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  assignCustomersToPon: (payload: {
    customerIds: string[];
    ponId: string;
    unassign?: boolean;
    area?: string;
    tjNumber?: string;
    oltToTjMeters?: number;
    tjDistanceMeters?: number;
    manualPowerDbm?: number | null;
    fiberCoreColor?: string | null;
    splitterPort?: number | null;
  }) =>
    apiFetch<{ updatedCount: number; customers: Customer[]; networkDiagram?: NetworkDiagramConfig }>(
      '/api/pon/assign-customers',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  saveDiagramConfig: (payload: Partial<NetworkDiagramConfig>) =>
    apiFetch<{ ok: boolean; networkDiagram: NetworkDiagramConfig }>('/api/diagram/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  receivePayment: (payload: {
    customerId: string;
    custId: string;
    amount: number;
    paymentDate: string;
    extendDays: number;
    method: PaymentMethod;
  }) =>
    apiFetch<{ receipt: PaymentReceipt; customer: Customer }>('/api/payments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncUploadRows: (rows: UploadPreviewRow[]) =>
    apiFetch<{
      added: number;
      updated: number;
      unchanged: number;
      skipped: number;
      paymentsDetected?: number;
      sheetsSaved?: boolean;
      sheetsWarning?: string;
      appsScriptSchemaVersion?: string | null;
      customers: Customer[];
    }>('/api/upload-sync', {
      method: 'POST',
      body: JSON.stringify({ rows }),
    }),

  createEmployee: (payload: {
    name: string;
    mobile: string;
    pin: string;
    role: EmployeeRole;
    active: boolean;
    permissions: SectionPermissions;
  }) =>
    apiFetch<{ employee: EmployeePublic }>('/api/employees', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateEmployee: (
    id: string,
    payload: {
      name: string;
      mobile: string;
      pin?: string;
      role: EmployeeRole;
      active: boolean;
      permissions: SectionPermissions;
    }
  ) =>
    apiFetch<{ employee: EmployeePublic }>(`/api/employees/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteEmployee: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/employees/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getMikrotikStatus: () => apiFetch<MikrotikStatusSnapshot>('/api/mikrotik/status'),

  saveMikrotikConfig: (payload: {
    apiUrl: string;
    apiPort?: number;
    useSsl?: boolean;
    username: string;
    password?: string;
    routerName?: string;
    mode: MikrotikConnectionMode;
    autoSyncEnabled: boolean;
    realTimePushEnabled?: boolean;
    triggerPppoeAlert?: boolean;
    triggerNetwatchAlert?: boolean;
    triggerBandwidthTelemetry?: boolean;
    syslogEnabled?: boolean;
    syslogHost?: string;
    syslogPort?: number;
    syslogTopics?: MikrotikSyslogTopic[];
    pollingIntervalSec?: MikrotikPollingIntervalSec;
  }) =>
    apiFetch<{ ok: boolean; message: string; snapshot: MikrotikStatusSnapshot }>(
      '/api/mikrotik/config',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  testMikrotikConnection: (payload?: {
    mode?: MikrotikConnectionMode;
    apiUrl?: string;
    apiPort?: number;
    useSsl?: boolean;
    username?: string;
    password?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      latencyMs?: number;
      routerInfo?: MikrotikRouterInfo;
      message?: string;
      error?: string;
      snapshot: MikrotikStatusSnapshot;
    }>('/api/mikrotik/test', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  clearMikrotikConfig: () =>
    apiFetch<{ ok: boolean; message: string; snapshot: MikrotikStatusSnapshot }>(
      '/api/mikrotik/config',
      {
        method: 'DELETE',
      }
    ),

  rotateMikrotikSecret: () =>
    apiFetch<{ ok: boolean; ingestSecret: string; snapshot: MikrotikStatusSnapshot }>(
      '/api/mikrotik/rotate-secret',
      { method: 'POST' }
    ),

  syncMikrotikNow: () =>
    apiFetch<{ ok: boolean; count: number; message: string; snapshot: MikrotikStatusSnapshot }>(
      '/api/mikrotik/sync',
      { method: 'POST' }
    ),

  loadMikrotikDemoPreview: () =>
    apiFetch<{ ok: boolean; message: string; snapshot: MikrotikStatusSnapshot }>(
      '/api/mikrotik/demo-preview',
      { method: 'POST' }
    ),

  clearMikrotikSessions: () =>
    apiFetch<{ ok: boolean; snapshot: MikrotikStatusSnapshot }>('/api/mikrotik/sessions', {
      method: 'DELETE',
    }),

  ingestMikrotikPayload: (payload: unknown) =>
    apiFetch<{ ok: boolean; count: number; message: string; snapshot: MikrotikStatusSnapshot }>(
      '/api/mikrotik/ingest',
      {
        method: 'POST',
        body: JSON.stringify({ sessions: payload }),
      }
    ),

  // OLT SNMP / Web / Telnet Management APIs
  getOltStatus: () => apiFetch<VsolOltStatusSnapshot>('/api/olt/status'),

  saveOltDevice: (payload: {
    id?: string;
    clientOwner: string;
    name: string;
    ipHost: string;
    vendor: OltVendor;
    snmpCommunity: string;
    snmpPort: number;
    snmpProfile: string;
    webTelnetUser?: string;
    webPassword?: string;
    webProtocol?: OltWebProtocol;
    httpPort: number;
    httpsPort?: number;
    telnetPort?: number;
    ponPortCount: number;
    enabled: boolean;
    mode?: OltConnectionMode;
    opticalEndpointPath?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      deviceId: string;
      message: string;
      snapshot: VsolOltStatusSnapshot;
    }>('/api/olt/devices', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleOltDevice: (id: string, enabled?: boolean) =>
    apiFetch<{
      ok: boolean;
      enabled: boolean;
      message: string;
      snapshot: VsolOltStatusSnapshot;
    }>(`/api/olt/devices/${encodeURIComponent(id)}/toggle`, {
      method: 'PATCH',
      body: JSON.stringify(enabled === undefined ? {} : { enabled }),
    }),

  deleteOltDevice: (id: string) =>
    apiFetch<{
      ok: boolean;
      message: string;
      snapshot: VsolOltStatusSnapshot;
    }>(`/api/olt/devices/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testOltConnection: (payload: {
    id?: string;
    ipHost?: string;
    vendor?: OltVendor;
    snmpCommunity?: string;
    snmpPort?: number;
    snmpProfile?: string;
    webTelnetUser?: string;
    webPassword?: string;
    webProtocol?: OltWebProtocol;
    httpPort?: number;
    httpsPort?: number;
    telnetPort?: number;
    ponPortCount?: number;
    mode?: OltConnectionMode;
  }) =>
    apiFetch<{
      ok: boolean;
      latencyMs?: number;
      sysDescr?: string;
      sysName?: string;
      count?: number;
      method?: string;
      message: string;
      error?: string;
    }>('/api/olt/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncOltDevice: (id: string) =>
    apiFetch<{
      ok: boolean;
      count: number;
      matchedPppoeCount: number;
      message: string;
      error?: string;
      customers: Customer[];
      oltOnus: VsolOnuRecord[];
      snapshot: VsolOltStatusSnapshot;
      networkSummary: NetworkConnectionSummary;
    }>(`/api/olt/devices/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
    }),

  syncAllOlts: () =>
    apiFetch<{
      ok: boolean;
      syncedCount: number;
      totalOnus: number;
      errors: string[];
      message: string;
      customers: Customer[];
      oltOnus: VsolOnuRecord[];
      snapshot: VsolOltStatusSnapshot;
      networkSummary: NetworkConnectionSummary;
    }>('/api/olt/sync', {
      method: 'POST',
    }),

  loadOltDemoPreview: () =>
    apiFetch<{
      ok: boolean;
      count: number;
      matchedPppoeCount: number;
      message: string;
      customers: Customer[];
      oltOnus: VsolOnuRecord[];
      snapshot: VsolOltStatusSnapshot;
      networkSummary: NetworkConnectionSummary;
    }>('/api/olt/demo-preview', {
      method: 'POST',
    }),

  clearOltOnus: () =>
    apiFetch<{
      ok: boolean;
      message: string;
      oltOnus: VsolOnuRecord[];
      snapshot: VsolOltStatusSnapshot;
      networkSummary: NetworkConnectionSummary;
    }>('/api/olt/onus', {
      method: 'DELETE',
    }),

  ingestOltPayload: (payload: unknown, oltId?: string) =>
    apiFetch<{
      ok: boolean;
      count: number;
      matchedPppoeCount: number;
      message: string;
      oltOnus: VsolOnuRecord[];
      snapshot: VsolOltStatusSnapshot;
      networkSummary: NetworkConnectionSummary;
    }>('/api/olt/ingest', {
      method: 'POST',
      body: JSON.stringify(oltId ? { oltId, onus: payload } : { onus: payload }),
    }),

  syncNetworkDashboardNow: () =>
    apiFetch<{
      ok: boolean;
      mikrotikSynced: boolean;
      oltSynced?: boolean;
      errors: string[];
      message: string;
      customers: Customer[];
      mikrotikSessions: MikrotikSession[];
      oltOnus?: VsolOnuRecord[];
      networkEvents?: NetworkNotificationEventItem[];
      networkSummary: NetworkConnectionSummary;
    }>('/api/network/sync-now', { method: 'POST' }),

  loadNetworkDemoPreview: () =>
    apiFetch<{
      ok: boolean;
      message: string;
      mikrotikSessions: MikrotikSession[];
      oltOnus?: VsolOnuRecord[];
      networkSummary: NetworkConnectionSummary;
    }>('/api/network/demo-preview', { method: 'POST' }),

  sendTestLinkDownAlert: (customerId?: string) =>
    apiFetch<{ ok: boolean; message: string }>('/api/notifications/test-link-down', {
      method: 'POST',
      body: JSON.stringify(customerId ? { customerId } : {}),
    }),

  // Admin Broadcast Push & Device Subscription APIs
  getPushConfig: () =>
    apiFetch<{
      publicKey: string;
      registeredDevicesCount: number;
      isCurrentEmployeeRegistered: boolean;
      ownDevicesCount: number;
      devices: PushDevicePublic[];
      broadcasts: AdminBroadcastRecord[];
      autoPushConfig: AutoPushConfig;
    }>('/api/notifications/push-config'),

  updateAutoPushConfig: (payload: Partial<AutoPushConfig>) =>
    apiFetch<{ ok: boolean; autoPushConfig: AutoPushConfig }>('/api/notifications/auto-push-config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  subscribePushDevice: (payload: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    deviceLabel: string;
  }) =>
    apiFetch<{
      ok: boolean;
      subscriptionId: string;
      registeredDevicesCount: number;
      devices: PushDevicePublic[];
    }>('/api/notifications/push-subscribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  unsubscribePushDevice: (endpoint: string) =>
    apiFetch<{ ok: boolean; registeredDevicesCount: number }>('/api/notifications/push-unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),

  removePushDevice: (deviceId: string) =>
    apiFetch<{
      ok: boolean;
      registeredDevicesCount: number;
      devices: PushDevicePublic[];
    }>(`/api/notifications/push-devices/${encodeURIComponent(deviceId)}`, {
      method: 'DELETE',
    }),

  getBroadcastNotifications: () =>
    apiFetch<{
      broadcasts: AdminBroadcastRecord[];
      registeredDevicesCount: number;
      devices: PushDevicePublic[];
    }>('/api/notifications/broadcasts'),

  sendBroadcastNotification: (payload: {
    title: string;
    body: string;
    priority: BroadcastPriority;
    targetMode: BroadcastTargetMode;
    targetValue?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      broadcast: AdminBroadcastRecord;
      delivery: {
        targeted: number;
        pushDelivered: number;
        pushFailed: number;
        prunedExpired: number;
      };
      registeredDevicesCount: number;
      devices: PushDevicePublic[];
    }>('/api/notifications/broadcast', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteBroadcastNotification: (broadcastId: string) =>
    apiFetch<{ ok: boolean; broadcasts: AdminBroadcastRecord[] }>(
      `/api/notifications/broadcast/${encodeURIComponent(broadcastId)}`,
      { method: 'DELETE' }
    ),

  subscribeNetworkStream: async (params: {
    signal: AbortSignal;
    onConnected?: () => void;
    onSnapshot: (snapshot: LiveNetworkStreamSnapshot) => void;
    onError?: (err: unknown) => void;
  }): Promise<void> => {
    const { signal, onConnected, onSnapshot, onError } = params;
    const headers = new Headers();
    headers.set('Accept', 'text/event-stream');
    headers.set('X-Requested-With', 'SpeedNetPortal');
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    try {
      const res = await fetch('/api/network/stream', {
        method: 'GET',
        credentials: 'include',
        headers,
        signal,
      });
      if (res.status === 401) {
        authToken = null;
        unauthorizedHandler?.();
        return;
      }
      if (!res.ok || !res.body) {
        throw new Error(`Stream connection failed (${res.status})`);
      }
      onConnected?.();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx !== -1) {
          const rawEvent = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          if (rawEvent.trim()) {
            let eventType = 'message';
            const dataLines: string[] = [];
            for (const line of rawEvent.split('\n')) {
              if (line.startsWith(':')) continue;
              if (line.startsWith('event:')) {
                eventType = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
            if (dataLines.length > 0 && (eventType === 'snapshot' || eventType === 'message')) {
              try {
                const parsed = JSON.parse(dataLines.join('\n')) as LiveNetworkStreamSnapshot;
                onSnapshot(parsed);
              } catch {
                // Ignore malformed partial frame
              }
            }
          }
          sepIdx = buffer.indexOf('\n\n');
        }
      }
    } catch (err) {
      if (!signal.aborted) {
        onError?.(err);
      }
    }
  },
};
