import type {
  MikrotikConnectionMode,
  MikrotikPollingIntervalSec,
  MikrotikSyslogTopic,
} from '../types/portal';

/**
 * Encrypted On-Device Secret Vault (IndexedDB + Non-Extractable WebCrypto AES-256-GCM + Persistent Storage)
 *
 * Security & Lifecycle Guarantees:
 * 1. Credentials are encrypted using a non-extractable AES-256-GCM CryptoKey stored only in this app's IndexedDB.
 *    Plaintext passwords are NEVER written to localStorage, sessionStorage, cookies, or backup files.
 * 2. Requests `navigator.storage.persist()` so clearing browser HTTP/image caches ("Cached images and files")
 *    does NOT delete the saved credentials.
 * 3. Uninstalling the PWA/app or uninstalling the browser completely destroys the app's IndexedDB origin
 *    and non-extractable CryptoKey — permanently removing all saved MikroTik credentials.
 */

const VAULT_DB_NAME = 'speednet_secure_device_vault_v1';
const VAULT_DB_VERSION = 1;
const KEY_STORE = 'keys';
const RECORD_STORE = 'secrets';
const MASTER_KEY_ID = 'mikrotik_aes_gcm_non_extractable';
const MIKROTIK_RECORD_ID = 'mikrotik_credentials';

export interface DeviceVaultMikrotikCredentials {
  mode: MikrotikConnectionMode;
  routerName: string;
  apiUrl: string;
  apiPort: number;
  useSsl: boolean;
  username: string;
  password: string;
  autoSyncEnabled: boolean;
  realTimePushEnabled: boolean;
  triggerPppoeAlert: boolean;
  triggerNetwatchAlert: boolean;
  triggerBandwidthTelemetry: boolean;
  syslogEnabled: boolean;
  syslogHost: string;
  syslogPort: number;
  syslogTopics: MikrotikSyslogTopic[];
  pollingIntervalSec: MikrotikPollingIntervalSec;
  updatedAt: string;
}

export interface DeviceVaultStatus {
  supported: boolean;
  hasCredentials: boolean;
  storagePersisted: boolean;
  routerName: string;
  apiUrlPreview: string;
  updatedAt: string | null;
}

interface EncryptedVaultRow {
  id: string;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  routerName: string;
  apiUrlPreview: string;
  updatedAt: string;
}

export function isDeviceVaultSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof indexedDB !== 'undefined' &&
    typeof crypto !== 'undefined' &&
    Boolean(crypto.subtle)
  );
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KEY_STORE)) {
        db.createObjectStore(KEY_STORE);
      }
      if (!db.objectStoreNames.contains(RECORD_STORE)) {
        db.createObjectStore(RECORD_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open device vault.'));
  });
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error || new Error('Failed to read from device vault.'));
  });
}

function idbPut(
  db: IDBDatabase,
  storeName: string,
  value: unknown,
  key?: IDBValidKey
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    if (key !== undefined) {
      store.put(value, key);
    } else {
      store.put(value);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to write to device vault.'));
  });
}

function idbDelete(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to delete from device vault.'));
  });
}

async function getOrCreateVaultKey(db: IDBDatabase): Promise<CryptoKey> {
  const existing = await idbGet<CryptoKey>(db, KEY_STORE, MASTER_KEY_ID);
  if (existing) return existing;
  const freshKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false, // Non-extractable: key bytes cannot be exported even by JavaScript
    ['encrypt', 'decrypt']
  );
  await idbPut(db, KEY_STORE, freshKey, MASTER_KEY_ID);
  return freshKey;
}

async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage?.persisted) {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    if (navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore storage persistence rejections on restricted contexts
  }
  return false;
}

function maskApiUrlPreview(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (clean.length <= 6) return '••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export async function saveMikrotikVaultCredentials(
  creds: Omit<DeviceVaultMikrotikCredentials, 'updatedAt'>
): Promise<DeviceVaultStatus> {
  if (!isDeviceVaultSupported()) {
    throw new Error('এই ব্রাউজারে Encrypted Device Vault (IndexedDB + WebCrypto) সাপোর্টেড নয়।');
  }
  const persisted = await requestPersistentStorage();
  const db = await openVaultDb();
  try {
    const key = await getOrCreateVaultKey(db);
    const updatedAt = new Date().toISOString();
    const payload: DeviceVaultMikrotikCredentials = { ...creds, updatedAt };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(payload));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
    const row: EncryptedVaultRow = {
      id: MIKROTIK_RECORD_ID,
      iv,
      ciphertext,
      routerName: payload.routerName || 'SpeedNet Core MikroTik',
      apiUrlPreview: maskApiUrlPreview(payload.apiUrl),
      updatedAt,
    };
    await idbPut(db, RECORD_STORE, row);
    return {
      supported: true,
      hasCredentials: true,
      storagePersisted: persisted,
      routerName: row.routerName,
      apiUrlPreview: row.apiUrlPreview,
      updatedAt,
    };
  } finally {
    db.close();
  }
}

export async function loadMikrotikVaultCredentials(): Promise<DeviceVaultMikrotikCredentials | null> {
  if (!isDeviceVaultSupported()) return null;
  const db = await openVaultDb();
  try {
    const key = await idbGet<CryptoKey>(db, KEY_STORE, MASTER_KEY_ID);
    const row = await idbGet<EncryptedVaultRow>(db, RECORD_STORE, MIKROTIK_RECORD_ID);
    if (!key || !row) return null;
    const ivBytes = row.iv instanceof Uint8Array ? row.iv : new Uint8Array(row.iv);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(ivBytes) },
      key,
      row.ciphertext
    );
    const text = new TextDecoder().decode(plainBuf);
    const parsed = JSON.parse(text) as DeviceVaultMikrotikCredentials;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function getMikrotikVaultStatus(): Promise<DeviceVaultStatus> {
  if (!isDeviceVaultSupported()) {
    return {
      supported: false,
      hasCredentials: false,
      storagePersisted: false,
      routerName: '',
      apiUrlPreview: '',
      updatedAt: null,
    };
  }
  const storagePersisted = await (async () => {
    try {
      return Boolean(await navigator.storage?.persisted?.());
    } catch {
      return false;
    }
  })();
  const db = await openVaultDb();
  try {
    const row = await idbGet<EncryptedVaultRow>(db, RECORD_STORE, MIKROTIK_RECORD_ID);
    if (!row) {
      return {
        supported: true,
        hasCredentials: false,
        storagePersisted,
        routerName: '',
        apiUrlPreview: '',
        updatedAt: null,
      };
    }
    return {
      supported: true,
      hasCredentials: true,
      storagePersisted,
      routerName: row.routerName || 'SpeedNet Core MikroTik',
      apiUrlPreview: row.apiUrlPreview || '',
      updatedAt: row.updatedAt || null,
    };
  } catch {
    return {
      supported: true,
      hasCredentials: false,
      storagePersisted,
      routerName: '',
      apiUrlPreview: '',
      updatedAt: null,
    };
  } finally {
    db.close();
  }
}

export async function clearMikrotikVaultCredentials(): Promise<void> {
  if (!isDeviceVaultSupported()) return;
  const db = await openVaultDb();
  try {
    await idbDelete(db, RECORD_STORE, MIKROTIK_RECORD_ID);
    await idbDelete(db, KEY_STORE, MASTER_KEY_ID);
  } finally {
    db.close();
  }
}
