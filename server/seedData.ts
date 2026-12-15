import type {
  AutoPushConfig,
  Customer,
  EmployeeRole,
  MikrotikSession,
  NetworkNotificationEventItem,
  NetworkDiagramConfig,
  PaymentReceipt,
  PonArea,
  PonGroup,
  PonTjBox,
  SectionPermissions,
  VsolOnuRecord,
} from '../src/types/portal';
import type { StoredMikrotikConfig, StoredOltConfig, StoredOltDevice } from './networkApi';
import type {
  StoredBroadcastNotification,
  StoredPushSubscription,
  StoredVapidKeys,
} from './webPush';

export interface StoredEmployee {
  id: string;
  name: string;
  mobile: string;
  role: EmployeeRole;
  active: boolean;
  permissions: SectionPermissions;
  pinSalt: string;
  pinHash: string;
  createdAt: string;
}

export interface DiscordWebhookConfig {
  webhookUrl: string;
  enabled: boolean;
  sendHour: number;
  sendMinute: number;
  timezone: string;
  /** Used by expired-list channel (default 3 = every 3 days) */
  intervalDays?: number;
  lastSentDate?: string;
  lastSentAt?: string;
  lastError?: string;
  /** Persisted map of already-sent customer fingerprints -> ISO timestamp so no customer is ever sent twice for the same expiry */
  sentKeys?: Record<string, string>;
}

export interface PendingNetworkAlertDelivery {
  id: string;
  employeeId: string;
  phase: 'initial' | 'followup';
  dueAt: string;
  usernameKey: string;
  event: NetworkNotificationEventItem;
}

export interface PortalDatabase {
  adminClaimed: boolean;
  appsScriptUrl?: string;
  discordWebhook?: DiscordWebhookConfig;
  discordExpiredWebhook?: DiscordWebhookConfig;
  mikrotikConfig?: StoredMikrotikConfig;
  oltConfig?: StoredOltConfig;
  olts?: StoredOltDevice[];
  mikrotikSessions?: MikrotikSession[];
  oltOnus?: VsolOnuRecord[];
  customers: Customer[];
  receipts: PaymentReceipt[];
  employees: StoredEmployee[];
  pons?: PonGroup[];
  areas?: PonArea[];
  tjBoxes?: PonTjBox[];
  networkDiagram?: NetworkDiagramConfig;
  pushVapidKeys?: StoredVapidKeys;
  pushSubscriptions?: StoredPushSubscription[];
  broadcastNotifications?: StoredBroadcastNotification[];
  pendingNetworkAlertDeliveries?: PendingNetworkAlertDelivery[];
  autoPushConfig?: AutoPushConfig;
}

export const ROLE_PERMISSION_PRESETS: Record<Exclude<EmployeeRole, 'Custom'>, SectionPermissions> = {
  Admin: {
    dashboard: true,
    dueAlert: true,
    notifications: true,
    accounts: true,
    paidCustomers: true,
    customers: true,
    pon: true,
    networkDiagram: true,
    mikrotik: true,
    olt: true,
    dataUpload: true,
    appsScript: true,
    discord: true,
    employees: true,
  },
  Accounts: {
    dashboard: true,
    dueAlert: true,
    notifications: true,
    accounts: true,
    paidCustomers: true,
    customers: true,
    pon: true,
    networkDiagram: true,
    mikrotik: false,
    olt: false,
    dataUpload: false,
    appsScript: false,
    discord: false,
    employees: false,
  },
  Collector: {
    dashboard: true,
    dueAlert: true,
    notifications: true,
    accounts: true,
    paidCustomers: false,
    customers: true,
    pon: true,
    networkDiagram: true,
    mikrotik: false,
    olt: false,
    dataUpload: false,
    appsScript: false,
    discord: false,
    employees: false,
  },
  Support: {
    dashboard: true,
    dueAlert: true,
    notifications: true,
    accounts: false,
    paidCustomers: false,
    customers: true,
    pon: true,
    networkDiagram: true,
    mikrotik: true,
    olt: true,
    dataUpload: false,
    appsScript: false,
    discord: false,
    employees: false,
  },
};

export function createSeedData(): {
  customers: Customer[];
  receipts: PaymentReceipt[];
} {
  return { customers: [], receipts: [] };
}
