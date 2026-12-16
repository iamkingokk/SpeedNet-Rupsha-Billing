export type NavSection =
  | 'dashboard'
  | 'dueAlert'
  | 'accounts'
  | 'paidCustomers'
  | 'customers'
  | 'pon'
  | 'networkDiagram'
  | 'mikrotik'
  | 'dataUpload'
  | 'appsScript'
  | 'discord'
  | 'notifications'
  | 'employees';

export interface SectionPermissions {
  dashboard: boolean;
  dueAlert: boolean;
  accounts: boolean;
  paidCustomers: boolean;
  customers: boolean;
  pon: boolean;
  networkDiagram: boolean;
  mikrotik: boolean;
  dataUpload: boolean;
  appsScript: boolean;
  discord: boolean;
  notifications: boolean;
  employees: boolean;
}

export interface PonGroup {
  id: string;
  name: string;
  description?: string;
  /** Optional optical splitter ratio label directly on PON output (e.g. 1:2, 1:4, 1:8) */
  splitterRatio?: string;
  /** Optional manual optical power reading (dBm) for this PON feeder */
  measuredPowerDbm?: number;
  /** Fiber core color key (e.g. 'blue', 'orange', '#2563eb') */
  coreColor?: string;
  createdAt: string;
}

export interface PonArea {
  id: string;
  ponId: string;
  name: string;
  createdAt: string;
}

export interface PonTjBox {
  id: string;
  ponId: string;
  /** Canonical TJ label, e.g. TJ-01 */
  name: string;
  /** Optional area/location label covered by this TJ box */
  area?: string;
  /** Optional parent TJ Box ID for cascaded splitters (e.g. Splitter 1:4 -> Splitter 1:8) */
  parentTjId?: string;
  /** Optional 1-based core/port number (1..32) on parent PON/TJ splitter feeding this TJ */
  parentSplitterPort?: number;
  /** Optional optical splitter ratio label (e.g. 1:4, 1:8, 1:16) */
  splitterRatio?: string;
  /** Optional optical power meter reading (dBm) measured at the TJ splitter */
  measuredPowerDbm?: number;
  /** Fiber core color key for trunk feeding this TJ / splitter */
  coreColor?: string;
  createdAt: string;
}

export type EmployeeRole = 'Admin' | 'Accounts' | 'Collector' | 'Support' | 'Custom';

export interface EmployeePublic {
  id: string;
  name: string;
  mobile: string;
  role: EmployeeRole;
  active: boolean;
  permissions: SectionPermissions;
  createdAt: string;
}

export type CustomerStatus = 'Active' | 'Expired' | 'Disabled';

export type RouterWebProtocol = 'http' | 'https';

export interface Customer {
  id: string;
  custId: string;
  name: string;
  mobile: string;
  packageName: string;
  netBill: number;
  /** Negative balance indicates due (e.g. -525 => 525 Taka due). 0 or positive => paid/credit. */
  balance: number;
  /** ISO YYYY-MM-DD expiry date */
  expDate: string;
  status: CustomerStatus;
  ponId?: string;
  area?: string;
  tjNumber?: string;
  /** Distance from TJ Box to customer device in meters */
  tjDistanceMeters?: number;
  /** Manual optical power reading (dBm) entered on the diagram or customer form */
  manualPowerDbm?: number;
  /** Fiber core color key assigned to the customer's drop cable */
  fiberCoreColor?: string;
  /** Optional 1-based output port number (1..32) on the parent PON/TJ splitter */
  splitterPort?: number;
  /** Send Admin SMS/Alert notification whenever this specific customer's link goes down */
  linkDownSmsEnabled?: boolean;
  /** Mute Link-Down/Online notifications for this customer even when global scope is "all" */
  linkDownMuted?: boolean;
  /** Legacy/Apps Script per-customer notification opt-out flag */
  networkNotificationsEnabled?: boolean;
  /** Optional MikroTik PPPoE username (populated from Username column on upload) */
  pppoeUsername?: string;
  /** Optional ONU MAC address or GPON SN */
  onuMac?: string;
  /** Optional static/override router management IP or host (when blank, uses live MikroTik IP) */
  routerWebIp?: string;
  /** Optional remote web login port for customer router (e.g. 2020, 8080, 8443) */
  routerWebPort?: number;
  /** Preferred protocol when routing to customer router web login ('http' or 'https') */
  routerWebProtocol?: RouterWebProtocol;
  /** Saved customer router web admin password (e.g. S1234567) */
  routerWebPassword?: string;
  /** Optional last logout / disconnect timestamp from CSV/MikroTik */
  lastLogout?: string;
  lastPaymentDate?: string;
  lastInvoiceNo?: string;
  /** ISO YYYY-MM-DD expiry of automatic 30-day "নিউ কানেকশন" tag */
  newConnectionUntil?: string;
  updatedAt: string;
}

export interface MikrotikSession {
  id: string;
  username: string;
  online: boolean;
  ipAddress?: string;
  callerId?: string;
  uptime?: string;
  downtime?: string;
  offlineSince?: string;
  service?: string;
  profile?: string;
  rxBytes?: number;
  txBytes?: number;
  uploadBytes?: number;
  downloadBytes?: number;
  uploadRateBps?: number;
  downloadRateBps?: number;
  accountStatus?: CustomerStatus;
  disabled?: boolean;
  lastLog?: string;
  lastSeenAt?: string;
}

export type MikrotikConnectionMode = 'rest' | 'native' | 'hybrid' | 'push';
export type MikrotikSyslogTopic = 'info' | 'error' | 'warning' | 'pppoe' | 'critical';
export type MikrotikPollingIntervalSec = 3 | 5 | 10 | 30;

export interface MikrotikRouterInfo {
  version?: string;
  boardName?: string;
  cpuLoad?: number | null;
  uptime?: string;
  routerIdentity?: string;
  checkedAt?: string;
}

export interface MikrotikLiveLogItem {
  id: string;
  source: 'webhook' | 'syslog' | 'netwatch' | 'api';
  level: 'info' | 'warning' | 'error' | 'critical';
  topic: string;
  message: string;
  username?: string;
  timestamp: string;
}

export interface MikrotikStatusSnapshot {
  configured: boolean;
  /** True when user clicked Turn Off / Disconnect (keeps credentials saved but stops all polling/webhooks/syslog) */
  paused?: boolean;
  apiUrl: string;
  username: string;
  hasPassword: boolean;
  routerName: string;
  mode: MikrotikConnectionMode;
  apiPort: number;
  useSsl: boolean;
  autoSyncEnabled: boolean;
  realTimePushEnabled: boolean;
  triggerPppoeAlert: boolean;
  triggerNetwatchAlert: boolean;
  triggerBandwidthTelemetry: boolean;
  syslogEnabled: boolean;
  syslogHost: string;
  syslogPort: number;
  syslogTopics: MikrotikSyslogTopic[];
  syslogListening: boolean;
  syslogError?: string | null;
  pollingIntervalSec: MikrotikPollingIntervalSec;
  streamStatus: 'listening' | 'inactive';
  ingestSecretPreview: string;
  ingestEndpoint: string;
  webhookEndpoint: string;
  webhookToken: string;
  lastSyncAt: string | null;
  lastWebhookAt?: string | null;
  lastSyslogAt?: string | null;
  lastPingMs?: number | null;
  lastError: string | null;
  routerInfo?: MikrotikRouterInfo | null;
  recentLogs?: MikrotikLiveLogItem[];
  isDemoPreview?: boolean;
  persistedVia?: 'sheets' | 'env' | 'local' | 'neon' | 'device';
  isServerless?: boolean;
  hasEnvConfig?: boolean;
  neonConfigured?: boolean;
  sessions: MikrotikSession[];
}

export type PaymentMethod = 'Online' | 'Cash' | 'bKash' | 'Nagad' | 'Bank';

export interface PaymentReceipt {
  id: string;
  invoiceNo: string;
  custId: string;
  customerName: string;
  customerMobile: string;
  packageName: string;
  amount: number;
  method: PaymentMethod;
  /** ISO YYYY-MM-DD */
  paymentDate: string;
  extendDays: number;
  previousExpDate: string;
  /** ISO YYYY-MM-DD */
  newExpDate: string;
  receivedBy: string;
  receivedById: string;
  createdAt: string;
}

export type ExpiryCategory =
  | 'expired'
  | 'today'
  | '1d'
  | '2d'
  | '3d'
  | 'safe';

export type DashboardKpiFilter = 'all' | 'received' | 'due' | 'expiring';

export interface UploadPreviewRow {
  rowNumber: number;
  custId: string;
  name: string;
  mobile: string;
  packageName: string;
  netBill: number;
  balance: number;
  expDate: string;
  status: CustomerStatus;
  ponId?: string;
  area?: string;
  tjNumber?: string;
  tjDistanceMeters?: number;
  pppoeUsername?: string;
  onuMac?: string;
  lastLogout?: string;
  lastPaymentDate?: string;
  paymentDetected?: boolean;
  action: 'new' | 'update' | 'unchanged' | 'invalid';
  error?: string;
  changes?: string[];
}

export interface NetworkConnectionSummary {
  mikrotikConfigured: boolean;
  mikrotikPaused?: boolean;
  mikrotikRouterName: string;
  mikrotikMode: MikrotikConnectionMode;
  mikrotikAutoSync: boolean;
  mikrotikRealTime?: boolean;
  mikrotikStreamStatus?: 'listening' | 'inactive';
  mikrotikLastSyncAt: string | null;
  mikrotikLastPingMs?: number | null;
  mikrotikPollingSec?: MikrotikPollingIntervalSec;
  mikrotikLastError: string | null;
  mikrotikDemo: boolean;
  neonConfigured?: boolean;
}

export type NetworkNotificationEventKind =
  | 'connection_down'
  | 'connection_online'
  | 'db_high'
  | 'admin_broadcast';

export type BroadcastPriority = 'info' | 'warning' | 'urgent';
export type BroadcastTargetMode = 'all' | 'role' | 'employee';

export interface PushDevicePublic {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeRole: string;
  deviceLabel: string;
  endpointHost: string;
  enabled: boolean;
  createdAt: string;
  lastUsedAt: string;
}

export type NotificationAlertKind =
  | 'offline'
  | 'still_offline'
  | 'online'
  | 'admin_notice';

export interface NotificationChannelPrefs {
  offlineAlert: boolean;
  stillOfflineReminder: boolean;
  onlineAlert: boolean;
  adminNotice: boolean;
}

export type LinkDownAlertScope = 'all' | 'specific' | 'off';

export interface NotificationMessageTemplate {
  title: string;
  body: string;
}

export type NotificationMessageTemplates = Record<
  'connection_down' | 'connection_online' | 'connection_still_offline',
  NotificationMessageTemplate
>;

export interface EmployeeNetworkAlertRoute {
  employeeId: string;
  delaySec: number;
}

export type TimeOfDayPeriodId = 'sokal' | 'dupur' | 'sondha' | 'raat' | 'moddhorat';

export interface TimeOfDayPeriodConfig {
  id: TimeOfDayPeriodId;
  label: string;
  /** Inclusive start hour (0..23) in Bangladesh Time (Asia/Dhaka) */
  startHour: number;
  /** Inclusive end hour (0..23) in Bangladesh Time (matches through :59) */
  endHour: number;
}

export interface DiscordNetworkWebhookConfig {
  webhookUrl: string;
  enabled: boolean;
  notifyOffline: boolean;
  notifyOnline: boolean;
  notifyStillOffline: boolean;
  lastSentAt?: string;
  lastError?: string;
}

export interface DiscordNetworkWebhookPublicStatus {
  configured: boolean;
  maskedUrl: string;
  source: 'portal' | 'env' | 'fallback' | 'none';
  enabled: boolean;
  notifyOffline: boolean;
  notifyOnline: boolean;
  notifyStillOffline: boolean;
  lastSentAt: string | null;
  lastError: string | null;
}

export interface NeonPostgresStatusSnapshot {
  configured: boolean;
  enabled: boolean;
  host: string;
  database: string;
  maskedUrl: string;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface AutoPushConfig {
  enabled: boolean;
  notifyConnectionDown: boolean;
  linkDownScope: LinkDownAlertScope;
  /** Minimum continuous offline duration (seconds) before emitting Link-Down alerts (0 = immediate) */
  offlineNotifyDelaySec?: number;
  notifyConnectionOnline: boolean;
  /** Toggle Admin Notice / broadcast notifications ON or OFF */
  notifyAdminNotice?: boolean;
  notifyHighDb: boolean;
  includeWeakDb: boolean;
  highLossThresholdDbm: number;
  smsGatewayUrl?: string;
  smsAdminMobile?: string;
  smsRelayDiscord?: boolean;
  messageTemplates?: NotificationMessageTemplates;
  timePeriods?: TimeOfDayPeriodConfig[];
  inAppPopupsEnabled?: boolean;
  employeeRoutingEnabled?: boolean;
  employeeAlertRoutes?: EmployeeNetworkAlertRoute[];
  stillOfflineFollowupDelaySec?: number;
  /** Role-wise notification channel rules (e.g. Support/Technician vs Accounts vs Collector) */
  roleNotificationRules?: Partial<Record<EmployeeRole, NotificationChannelPrefs>>;
  /** Per-employee custom overrides (when present, overrides their role default) */
  employeeNotificationRules?: Record<string, NotificationChannelPrefs>;
}

export interface DiagramNodePosition {
  x: number;
  y: number;
}

export interface NetworkDiagramConfig {
  rootLabel?: string;
  rootPowerDbm?: number | null;
  positions: Record<string, DiagramNodePosition>;
  updatedAt?: string;
}

export interface AdminBroadcastRecord {
  id: string;
  title: string;
  body: string;
  priority: BroadcastPriority;
  targetMode: BroadcastTargetMode;
  targetValue?: string;
  sentById: string;
  sentByName: string;
  createdAt: string;
  delivery?: {
    targeted: number;
    pushDelivered: number;
    pushFailed: number;
    prunedExpired: number;
  };
}

export interface NetworkNotificationEventItem {
  id: string;
  type: NetworkNotificationEventKind;
  severity: 'critical' | 'warning' | 'success';
  title: string;
  body: string;
  customerId?: string;
  customerName: string;
  area?: string;
  pppoeUsername?: string;
  ponPort?: string;
  tjLabel?: string;
  /** Customer drop fiber core color (e.g. "C3 · Green") */
  fiberCoreColor?: string;
  /** TJ box feeder fiber core color (e.g. "C1 · Blue") */
  tjCoreColor?: string;
  /** Customer splitter port number inside the TJ box */
  splitterPort?: number;
  outageStartedAt?: string;
  downTime?: string;
  onuRxDbm?: number | null;
  statusLabel: string;
  timestamp: string;
  messageTemplate?: 'connection_still_offline';
}

export interface PortalDataSnapshot {
  customers: Customer[];
  receipts: PaymentReceipt[];
  employees: EmployeePublic[];
  pons: PonGroup[];
  areas: PonArea[];
  tjBoxes?: PonTjBox[];
  mikrotikSessions?: MikrotikSession[];
  networkEvents?: NetworkNotificationEventItem[];
  broadcasts?: AdminBroadcastRecord[];
  autoPushConfig?: AutoPushConfig;
  networkDiagram?: NetworkDiagramConfig;
  networkSummary?: NetworkConnectionSummary;
  referenceDate: string;
}
