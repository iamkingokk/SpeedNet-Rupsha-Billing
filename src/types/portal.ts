export type NavSection =
  | 'dashboard'
  | 'dueAlert'
  | 'accounts'
  | 'paidCustomers'
  | 'customers'
  | 'pon'
  | 'networkDiagram'
  | 'mikrotik'
  | 'olt'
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
  olt: boolean;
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
  /** Distance from OLT / PON port to this TJ box in meters */
  oltToTjMeters?: number;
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
  /** Distance from OLT/PON port to the TJ Box in meters */
  oltToTjMeters?: number;
  /** Distance from TJ Box to customer ONU in meters */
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
  persistedVia?: 'sheets' | 'env' | 'local';
  isServerless?: boolean;
  hasEnvConfig?: boolean;
  sessions: MikrotikSession[];
}

export type OnuLinkStatus = 'Online' | 'Offline' | 'LOS' | 'DyingGasp';
export type OltVendor = 'C-Data' | 'HSGQ' | 'VSOL' | 'BDCOM';
export type OltConnectionMode = 'snmp' | 'api' | 'push';
export type OltWebProtocol = 'both' | 'http' | 'https';

export interface OltDevicePublic {
  id: string;
  clientOwner: string;
  name: string;
  ipHost: string;
  vendor: OltVendor;
  snmpCommunity: string;
  snmpCommunityPreview?: string;
  hasSnmpCommunity: boolean;
  snmpPort: number;
  snmpProfile: string;
  webTelnetUser: string;
  hasWebPassword: boolean;
  webProtocol?: OltWebProtocol;
  httpPort: number;
  httpsPort?: number | null;
  telnetPort?: number;
  enabled: boolean;
  mode: OltConnectionMode;
  opticalEndpointPath: string;
  ingestSecretPreview: string;
  ingestEndpoint: string;
  lastSyncAt: string | null;
  lastError: string | null;
  sysName?: string | null;
  sysDescr?: string | null;
  ponPortCount?: number;
  ponPorts?: string[];
  onuCount: number;
  isDemoPreview?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VsolOnuRecord {
  id: string;
  oltId?: string;
  oltName?: string;
  vendor?: OltVendor;
  clientOwner?: string;
  ponPort: string;
  onuId: string;
  onuName?: string;
  macOrSn: string;
  /** Optional learned UNI / bridge client MAC addresses observed behind this ONU */
  clientMacs?: string[];
  status: OnuLinkStatus;
  /** ONU Optical Rx power (dBm) — "ONU er dB" */
  onuRxDbm: number | null;
  /** Last valid ONU Optical Rx power observed before an outage/LOS event */
  lastKnownOnuRxDbm?: number | null;
  /** OLT Optical Rx / Laser power (dBm) — "Laser koto pacche" */
  oltRxDbm: number | null;
  /** Optional ONU Tx bias/laser power (dBm) */
  txPowerDbm?: number | null;
  /** Ranging distance from OLT in meters — "OLT theke koto meter dure" */
  distanceMeters: number | null;
  /** Optional TJ box label, OLT->TJ distance, and drop distance from TJ box to customer ONU */
  tjNumber?: string;
  oltToTjMeters?: number | null;
  tjDistanceMeters?: number | null;
  temperatureC?: number | null;
  description?: string;
  custId?: string;
  pppoeUsername?: string;
  powerStatus?: string;
  uptime?: string;
  lastLog?: string;
  uploadBytes?: number | null;
  downloadBytes?: number | null;
  lastUpdatedAt?: string;
}

export type OltOnuRecord = VsolOnuRecord;

export interface VsolOltStatusSnapshot {
  configured: boolean;
  apiUrl: string;
  oltModel: string;
  username: string;
  hasPassword: boolean;
  opticalEndpointPath: string;
  mode: OltConnectionMode;
  autoSyncEnabled: boolean;
  ingestSecretPreview: string;
  ingestEndpoint: string;
  lastSyncAt: string | null;
  lastError: string | null;
  isDemoPreview?: boolean;
  olts: OltDevicePublic[];
  allowPrivateLan: boolean;
  onus: VsolOnuRecord[];
}

export type OltStatusSnapshot = VsolOltStatusSnapshot;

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
  | '4d'
  | '5d'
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
  oltConfigured: boolean;
  oltModel: string;
  oltName?: string;
  oltVendor?: OltVendor;
  oltCount?: number;
  oltEnabledCount?: number;
  oltPonPortCount?: number;
  oltPonPorts?: string[];
  oltMode: OltConnectionMode;
  oltAutoSync: boolean;
  oltLastSyncAt: string | null;
  oltLastError: string | null;
  oltDemo: boolean;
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
  createdAt: string;
  lastUsedAt: string;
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

export interface AutoPushConfig {
  enabled: boolean;
  notifyConnectionDown: boolean;
  linkDownScope: LinkDownAlertScope;
  /** Minimum continuous offline duration (seconds) before emitting Link-Down alerts (0 = immediate) */
  offlineNotifyDelaySec?: number;
  notifyConnectionOnline: boolean;
  notifyHighDb: boolean;
  includeWeakDb: boolean;
  highLossThresholdDbm: number;
  smsGatewayUrl?: string;
  smsAdminMobile?: string;
  smsRelayDiscord?: boolean;
  messageTemplates?: NotificationMessageTemplates;
  employeeRoutingEnabled?: boolean;
  employeeAlertRoutes?: EmployeeNetworkAlertRoute[];
  stillOfflineFollowupDelaySec?: number;
}

export interface DiagramNodePosition {
  x: number;
  y: number;
}

export interface NetworkDiagramConfig {
  oltLabel?: string;
  oltPowerDbm?: number | null;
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
  customerName: string;
  area?: string;
  pppoeUsername?: string;
  ponPort?: string;
  tjLabel?: string;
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
  oltOnus?: VsolOnuRecord[];
  networkEvents?: NetworkNotificationEventItem[];
  broadcasts?: AdminBroadcastRecord[];
  autoPushConfig?: AutoPushConfig;
  networkDiagram?: NetworkDiagramConfig;
  networkSummary?: NetworkConnectionSummary;
  referenceDate: string;
}
