/** DTOs returned by the 670PASS API (kept in step with apps/api by the integration smoke tests). */
import type {
  CardStatus,
  Language,
  Paginated,
  Permission,
  PersonCategory,
  PersonStatus,
  SyncSource,
  VerificationOutcome,
} from '@670pass/shared';

export type { Paginated };

export interface UserDto {
  id: string;
  username: string;
  email: string;
  fullName: string;
  language: Language;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  roles: string[];
  permissions: Permission[];
}

export interface AuthResponse {
  accessToken: string;
  expiresIn: number;
  user: UserDto;
}

export interface DepartmentRef {
  id: string;
  code: string;
  name: string;
}

export interface PersonDto {
  id: string;
  externalId: string | null;
  employeeOrMemberNo: string;
  fullName: string;
  titleOrRank: string | null;
  department: DepartmentRef;
  category: PersonCategory;
  status: PersonStatus;
  email: string | null;
  phone: string | null;
  bloodType: string | null;
  emergencyContact: string | null;
  joinDate: string | null;
  contractEndDate: string | null;
  hasPhoto: boolean;
  hasSignature: boolean;
  hasNationalId: boolean;
  nationalIdNo?: string | null;
  metadata: unknown;
  syncSource: SyncSource;
  activeCard: {
    id: string;
    cardSerialNo: string;
    status: CardStatus;
    expiryDate: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface CardDto {
  id: string;
  cardSerialNo: string;
  status: CardStatus;
  person: {
    id: string;
    fullName: string;
    employeeOrMemberNo: string;
    category: PersonCategory;
    department: { id: string; name: string };
  };
  template: { id: string; name: string; orientation: 'LANDSCAPE' | 'PORTRAIT' };
  issueDate: string | null;
  expiryDate: string | null;
  reprintReason: string;
  previousCardId: string | null;
  rejectionReason: string | null;
  revocationReason: string | null;
  rfidUid: string | null;
  hasHandoverProof: boolean;
  createdBy: { id: string; fullName: string };
  approvedBy: { id: string; fullName: string } | null;
  printedBy: { id: string; fullName: string } | null;
  issuedBy: { id: string; fullName: string } | null;
  submittedAt: string | null;
  approvedAt: string | null;
  printedAt: string | null;
  issuedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CardHistoryEntry {
  sequenceNo: string;
  action: string;
  actorUsername: string | null;
  at: string;
  details: unknown;
}

export interface QrContent {
  mode: 'LAN_ONLY' | 'OFFLINE_ED25519' | 'HYBRID_PUBLIC';
  content: string;
}

export interface DigitalId {
  organisation: {
    name: string;
    shortName: string;
    primaryColor: string;
    secondaryColor: string;
    logoUrl: string | null;
  };
  card: {
    id: string;
    serial: string;
    status: CardStatus;
    issueDate: string | null;
    expiryDate: string | null;
  };
  holder: {
    fullName: string;
    titleOrRank: string | null;
    department: string;
    category: PersonCategory;
    employeeOrMemberNo: string;
    photoPath: string;
  };
  qr: QrContent;
  daysUntilExpiry: number | null;
}

export interface PrintQueueItem {
  id: string;
  cardSerialNo: string;
  status: CardStatus;
  approvedAt: string | null;
  person: { fullName: string; department: { id: string; name: string } };
  template: { id: string; name: string };
}

export interface TemplateSummary {
  id: string;
  name: string;
  category: PersonCategory | null;
  orientation: 'LANDSCAPE' | 'PORTRAIT';
  widthMm: number;
  heightMm: number;
  dpi: number;
  isDefault: boolean;
  isActive: boolean;
  version: number;
  updatedAt: string;
}

export interface TemplateDto extends TemplateSummary {
  frontDesign: unknown;
  backDesign: unknown;
  uvOverlay: unknown;
}

export interface DepartmentDto {
  id: string;
  code: string;
  name: string;
  names: Record<string, string> | null;
  parentId: string | null;
  personCount?: number;
}

export interface DepartmentNode extends DepartmentDto {
  children: DepartmentNode[];
}

export interface ConsumableDto {
  id: string;
  type: string;
  name: string;
  sku: string | null;
  quantity: number;
  lowStockThreshold: number;
  consumptionPerCard: number;
  unitCostUsd: number | null;
  isActive: boolean;
  isLow: boolean;
}

export interface LedgerEntry {
  id: string;
  stockId: string;
  item: string;
  delta: number;
  balanceAfter: number;
  reason: string;
  note: string | null;
  createdAt: string;
}

export interface NotificationDto {
  id: string;
  type: string;
  titleKey: string;
  bodyKey: string;
  params: Record<string, string | number | null | undefined> | null;
  read: boolean;
  createdAt: string;
}

export interface BackupHealth {
  status: 'ok' | 'failed' | 'unknown';
  lastBackupAt: string | null;
  sizeBytes: number | null;
  integrity: 'verified' | 'unverified' | null;
  stale: boolean;
  message: string | null;
}

export interface DashboardSummary {
  generatedAt: string;
  kpi: {
    activePersons: number;
    activeCards: number;
    pendingApprovals: number;
    printQueue: number;
    expiring30: number;
    lowStock: number;
    agentsOnline: number;
    agentsTotal: number;
  };
  backup: BackupHealth | null;
  license: {
    status: 'VALID' | 'SLA_EXPIRED_GRACE' | 'INVALID';
    evaluationMode: boolean;
    bannerRequired: boolean;
    slaExpiresAt: string | null;
    activeProfiles: number;
    maxActiveProfiles: number;
    nearLimit: boolean;
  } | null;
}

export interface LicenseState {
  status: 'VALID' | 'SLA_EXPIRED_GRACE' | 'INVALID';
  evaluationMode: boolean;
  licensedOrgName: string | null;
  maxActiveProfiles: number;
  activeProfiles: number;
  profileLimitReached: boolean;
  features: string[];
  issuedAt: string | null;
  slaExpiresAt: string | null;
  daysUntilSlaExpiry: number | null;
  bannerRequired: boolean;
  updatesAllowed: boolean;
  hardwareFingerprint: string;
  lastVerifiedAt: string | null;
  failure: string | null;
}

export interface SettingsDto {
  orgName: string;
  orgShortName: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
  idNumberPrefix: string;
  idNumberFormat: string;
  defaultLanguage: Language;
  timezone: string;
  verificationMode: 'LAN_ONLY' | 'OFFLINE_ED25519' | 'HYBRID_PUBLIC';
  verificationBaseUrl: string | null;
  hybridPublicEndpoint: string | null;
  hybridApiKeyConfigured: boolean;
  enforceStrictMakerChecker: boolean;
  updatedAt: string;
}

export interface BrandingDto {
  orgName: string;
  orgShortName: string;
  primaryColor: string;
  secondaryColor: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  defaultLanguage: Language;
  languages: Language[];
}

export interface AuditLogDto {
  id: string;
  sequenceNo: string;
  actorUserId: string | null;
  actorUsername: string | null;
  actorIp: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  beforeJson: unknown;
  afterJson: unknown;
  prevHash: string;
  recordHash: string;
  createdAt: string;
}

export interface ChainVerification {
  valid: boolean;
  count: number;
  lastSequenceNo: string | null;
  lastHash: string;
  brokenAt?: { sequenceNo: string; reason: string };
}

export interface VerificationResult {
  outcome: VerificationOutcome;
  format: 'URL_OR_TOKEN' | 'OFFLINE_SIGNED';
  card: {
    serial: string;
    status: string;
    expiryDate: string | null;
    issuedDate: string | null;
  } | null;
  holder: { fullName: string; department: string; photoPath: string | null } | null;
}

export interface ImportRowResult {
  line: number;
  employeeOrMemberNo: string;
  action: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'SKIP' | 'ERROR';
  errors: Array<{ column: string | null; key: string; params?: Record<string, string | number> }>;
}

export interface ImportSummary {
  dryRun: boolean;
  total: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  duplicatesInFile: number;
  rows: ImportRowResult[];
  rowsTruncated: boolean;
  syncLogId: string | null;
}

export interface PhotoImportResult {
  dryRun: boolean;
  files: number;
  matched: Array<{ file: string; employeeOrMemberNo: string; fullName: string }>;
  unmatched: string[];
  failed: Array<{ file: string; code: string }>;
  applied: number;
}

export interface ApiKeyDto {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface LdapConfig {
  host: string;
  port: number;
  useLdaps: boolean;
  verifyCertificate: boolean;
  baseDn: string;
  bindDn: string;
  bindPasswordConfigured: boolean;
  userFilter: string;
  attributeMapping: Record<string, string>;
  schedule?: string | null;
  enabled: boolean;
  defaultCategory: PersonCategory;
  autoCreateDepartments: boolean;
  missingPolicy: 'IGNORE' | 'SUSPEND';
}

export interface LdapSyncSummary {
  dryRun: boolean;
  fetched: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  suspended: number;
  safetyBrake: boolean;
  errors: Array<{ identifier: string; key: string }>;
  syncLogId: string;
}

export interface SyncLogDto {
  id: string;
  source: string;
  status: string;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string | null;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: unknown;
}

export interface UserAdminDto {
  id: string;
  username: string;
  email: string;
  fullName: string;
  language: Language;
  isActive: boolean;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  roles: Array<{ id: string; name: string; displayName: string }>;
}

export interface RoleDto {
  id: string;
  name: string;
  displayName: string;
  description: string | null;
  isSystem: boolean;
  permissions: Permission[];
  userCount: number;
}

export interface AgentCapabilities {
  duplex: boolean;
  uvPanel: boolean;
  rfidEncoder: boolean;
  driver: string;
}

export interface AgentDto {
  id: string;
  name: string;
  machineName: string | null;
  agentVersion: string | null;
  printerModel: string | null;
  capabilities: AgentCapabilities | null;
  status: 'PENDING_PAIRING' | 'ONLINE' | 'OFFLINE' | 'REVOKED';
  online: boolean;
  lastHeartbeatAt: string | null;
  pairingPending: boolean;
  pairingCodeExpiresAt: string | null;
  runtime: {
    printerReady: boolean;
    printerStatus?: string;
    ribbonRemainingPercent?: number;
    cardsRemaining?: number;
    at: string;
  } | null;
  createdAt: string;
}

export interface PrintJobDto {
  id: string;
  status: 'PENDING' | 'DISPATCHED' | 'PRINTING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  priority: number;
  duplex: boolean;
  applyUv: boolean;
  encodeRfid: boolean;
  retryCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  rfidUid: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  card: { id: string; cardSerialNo: string; personName: string };
  agent: { id: string; name: string };
  createdBy: { id: string; fullName: string };
}
