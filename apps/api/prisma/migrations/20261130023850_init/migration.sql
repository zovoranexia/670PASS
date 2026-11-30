-- CreateEnum
CREATE TYPE "Language" AS ENUM ('en', 'tet', 'pt', 'id');

-- CreateEnum
CREATE TYPE "VerificationMode" AS ENUM ('LAN_ONLY', 'OFFLINE_ED25519', 'HYBRID_PUBLIC');

-- CreateEnum
CREATE TYPE "LicenseStatus" AS ENUM ('VALID', 'SLA_EXPIRED_GRACE', 'INVALID');

-- CreateEnum
CREATE TYPE "PersonCategory" AS ENUM ('PERMANENT_STAFF', 'CONTRACT', 'MEMBER', 'VIP', 'VISITOR');

-- CreateEnum
CREATE TYPE "PersonStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'RESIGNED', 'RETIRED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "SyncSource" AS ENUM ('MANUAL', 'CSV', 'LDAP', 'API_WEBHOOK');

-- CreateEnum
CREATE TYPE "CardOrientation" AS ENUM ('LANDSCAPE', 'PORTRAIT');

-- CreateEnum
CREATE TYPE "CardStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'QUEUED_PRINT', 'PRINTING', 'PRINTED', 'ISSUED', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ReprintReason" AS ENUM ('NEW_ISSUE', 'LOST', 'DAMAGED', 'ROLE_CHANGE', 'EXPIRED', 'DATA_CORRECTION');

-- CreateEnum
CREATE TYPE "PrintJobStatus" AS ENUM ('PENDING', 'DISPATCHED', 'PRINTING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PrintAgentStatus" AS ENUM ('PENDING_PAIRING', 'ONLINE', 'OFFLINE', 'REVOKED');

-- CreateEnum
CREATE TYPE "ConsumableType" AS ENUM ('BLANK_CARD', 'RIBBON_YMCKO', 'RIBBON_YMCKK', 'RETRANSFER_FILM', 'LANYARD', 'CARD_HOLDER', 'OTHER');

-- CreateEnum
CREATE TYPE "ConsumableLedgerReason" AS ENUM ('STOCK_IN', 'PRINT_JOB', 'ADJUSTMENT', 'WASTE');

-- CreateEnum
CREATE TYPE "IntegrationConnectorType" AS ENUM ('LDAP', 'REST_API', 'WEBHOOK', 'CSV');

-- CreateEnum
CREATE TYPE "SyncRunStatus" AS ENUM ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED', 'DRY_RUN');

-- CreateEnum
CREATE TYPE "AuditAction" AS ENUM ('AUTH_LOGIN', 'AUTH_LOGIN_FAILED', 'AUTH_LOGOUT', 'AUTH_MFA_ENABLED', 'PERSON_CREATED', 'PERSON_UPDATED', 'PERSON_STATUS_CHANGED', 'PERSON_IMPORTED', 'PERSON_SYNCED', 'PERSON_MEDIA_UPDATED', 'CARD_CREATED', 'CARD_SUBMITTED', 'CARD_APPROVED', 'CARD_REJECTED', 'CARD_QUEUED', 'CARD_PRINTED', 'CARD_REPRINTED', 'CARD_ISSUED', 'CARD_REVOKED', 'CARD_EXPIRED', 'TEMPLATE_CREATED', 'TEMPLATE_UPDATED', 'SETTINGS_UPDATED', 'LICENSE_UPLOADED', 'USER_CREATED', 'USER_UPDATED', 'ROLE_UPDATED', 'INTEGRATION_UPDATED', 'PRINT_AGENT_PAIRED', 'PRINT_AGENT_REVOKED', 'CONSUMABLE_ADJUSTED', 'REPORT_EXPORTED');

-- CreateTable
CREATE TABLE "SystemSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "orgName" TEXT NOT NULL,
    "orgShortName" TEXT NOT NULL,
    "logoUrl" TEXT,
    "faviconUrl" TEXT,
    "primaryColor" TEXT NOT NULL DEFAULT '#0B4F5C',
    "secondaryColor" TEXT NOT NULL DEFAULT '#E6511A',
    "idNumberPrefix" TEXT NOT NULL,
    "idNumberFormat" TEXT NOT NULL DEFAULT '{PREFIX}-{YYYY}-{SEQ:6}',
    "defaultLanguage" "Language" NOT NULL DEFAULT 'en',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Dili',
    "verificationMode" "VerificationMode" NOT NULL DEFAULT 'LAN_ONLY',
    "verificationBaseUrl" TEXT,
    "hybridPublicEndpoint" TEXT,
    "hybridApiKeyEncrypted" TEXT,
    "enforceStrictMakerChecker" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "updatedById" UUID,

    CONSTRAINT "SystemSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LicenseRecord" (
    "id" UUID NOT NULL,
    "licensePayloadJson" JSONB NOT NULL,
    "signature" TEXT NOT NULL,
    "hardwareFingerprint" TEXT NOT NULL,
    "licensedOrgName" TEXT NOT NULL,
    "maxActiveProfiles" INTEGER NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL,
    "slaExpiresAt" TIMESTAMPTZ(3) NOT NULL,
    "lastVerifiedAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "LicenseStatus" NOT NULL,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "uploadedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LicenseRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SigningKey" (
    "id" TEXT NOT NULL,
    "publicKeyPem" TEXT NOT NULL,
    "privateKeyEncrypted" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMPTZ(3),

    CONSTRAINT "SigningKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SerialCounter" (
    "scope" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SerialCounter_pkey" PRIMARY KEY ("scope")
);

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "language" "Language" NOT NULL DEFAULT 'en',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "mfaEnabled" BOOLEAN NOT NULL DEFAULT false,
    "mfaSecretEncrypted" TEXT,
    "passwordChangedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastLoginAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Permission" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "group" TEXT NOT NULL,

    CONSTRAINT "Permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "roleId" UUID NOT NULL,
    "permissionId" UUID NOT NULL,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("roleId","permissionId")
);

-- CreateTable
CREATE TABLE "UserRole" (
    "userId" UUID NOT NULL,
    "roleId" UUID NOT NULL,

    CONSTRAINT "UserRole_pkey" PRIMARY KEY ("userId","roleId")
);

-- CreateTable
CREATE TABLE "RefreshSession" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "familyId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userAgent" TEXT,
    "ip" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "replacedById" UUID,

    CONSTRAINT "RefreshSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Department" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "namesJson" JSONB,
    "parentId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Person" (
    "id" UUID NOT NULL,
    "externalId" TEXT,
    "employeeOrMemberNo" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "titleOrRank" TEXT,
    "departmentId" UUID NOT NULL,
    "category" "PersonCategory" NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "nationalIdNoEncrypted" TEXT,
    "nationalIdNoHash" TEXT,
    "bloodType" TEXT,
    "emergencyContact" TEXT,
    "joinDate" DATE,
    "contractEndDate" DATE,
    "status" "PersonStatus" NOT NULL DEFAULT 'ACTIVE',
    "photoObjectKey" TEXT,
    "signatureObjectKey" TEXT,
    "metadataJson" JSONB,
    "syncSource" "SyncSource" NOT NULL DEFAULT 'MANUAL',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Person_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CardTemplate" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" "PersonCategory",
    "orientation" "CardOrientation" NOT NULL DEFAULT 'LANDSCAPE',
    "widthMm" DOUBLE PRECISION NOT NULL DEFAULT 85.6,
    "heightMm" DOUBLE PRECISION NOT NULL DEFAULT 53.98,
    "dpi" INTEGER NOT NULL DEFAULT 300,
    "frontDesignJson" JSONB NOT NULL,
    "backDesignJson" JSONB NOT NULL,
    "uvOverlayJson" JSONB,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CardTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdCard" (
    "id" UUID NOT NULL,
    "cardSerialNo" TEXT NOT NULL,
    "personId" UUID NOT NULL,
    "templateId" UUID NOT NULL,
    "verificationToken" UUID NOT NULL,
    "ed25519Signature" TEXT,
    "signingKeyId" TEXT,
    "rfidUid" TEXT,
    "status" "CardStatus" NOT NULL DEFAULT 'DRAFT',
    "issueDate" DATE,
    "expiryDate" DATE,
    "frontRenderKey" TEXT,
    "backRenderKey" TEXT,
    "rejectionReason" TEXT,
    "reprintReason" "ReprintReason" NOT NULL DEFAULT 'NEW_ISSUE',
    "previousCardId" UUID,
    "createdById" UUID NOT NULL,
    "approvedById" UUID,
    "printedById" UUID,
    "issuedById" UUID,
    "submittedAt" TIMESTAMPTZ(3),
    "approvedAt" TIMESTAMPTZ(3),
    "printedAt" TIMESTAMPTZ(3),
    "issuedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "revocationReason" TEXT,
    "handoverProofKey" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IdCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrintAgent" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "machineName" TEXT,
    "agentVersion" TEXT,
    "pairingCodeHash" TEXT,
    "pairingCodeExpiresAt" TIMESTAMPTZ(3),
    "pairingTokenHash" TEXT,
    "printerModel" TEXT,
    "capabilitiesJson" JSONB,
    "status" "PrintAgentStatus" NOT NULL DEFAULT 'PENDING_PAIRING',
    "lastHeartbeatAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PrintAgent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrintBatch" (
    "id" UUID NOT NULL,
    "name" TEXT,
    "agentId" UUID,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrintBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrintJob" (
    "id" UUID NOT NULL,
    "cardId" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "batchId" UUID,
    "status" "PrintJobStatus" NOT NULL DEFAULT 'PENDING',
    "priority" INTEGER NOT NULL DEFAULT 5,
    "duplex" BOOLEAN NOT NULL DEFAULT true,
    "applyUv" BOOLEAN NOT NULL DEFAULT false,
    "encodeRfid" BOOLEAN NOT NULL DEFAULT false,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "rfidUid" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatchedAt" TIMESTAMPTZ(3),
    "startedAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "PrintJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsumableStock" (
    "id" UUID NOT NULL,
    "type" "ConsumableType" NOT NULL,
    "name" TEXT NOT NULL,
    "sku" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "lowStockThreshold" INTEGER NOT NULL DEFAULT 0,
    "consumptionPerCard" INTEGER NOT NULL DEFAULT 0,
    "unitCostUsd" DECIMAL(10,2),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ConsumableStock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsumableLedger" (
    "id" UUID NOT NULL,
    "stockId" UUID NOT NULL,
    "delta" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "reason" "ConsumableLedgerReason" NOT NULL,
    "printJobId" UUID,
    "note" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsumableLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationConnector" (
    "id" UUID NOT NULL,
    "type" "IntegrationConnectorType" NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "configJson" JSONB NOT NULL,
    "secretEncrypted" TEXT,
    "scheduleCron" TEXT,
    "lastRunAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IntegrationConnector_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "secretEncrypted" TEXT NOT NULL,
    "scopes" TEXT[],
    "createdById" UUID,
    "lastUsedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncLog" (
    "id" UUID NOT NULL,
    "connectorId" UUID,
    "source" "SyncSource" NOT NULL,
    "status" "SyncRunStatus" NOT NULL,
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(3),
    "createdCount" INTEGER NOT NULL DEFAULT 0,
    "updatedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "errorsJson" JSONB,
    "triggeredById" UUID,

    CONSTRAINT "SyncLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "permission" TEXT,
    "type" TEXT NOT NULL,
    "titleKey" TEXT NOT NULL,
    "bodyKey" TEXT NOT NULL,
    "paramsJson" JSONB,
    "dedupeKey" TEXT,
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "sequenceNo" BIGINT NOT NULL,
    "actorUserId" UUID,
    "actorUsername" TEXT,
    "actorIp" TEXT,
    "userAgent" TEXT,
    "action" "AuditAction" NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "beforeJson" JSONB,
    "afterJson" JSONB,
    "prevHash" TEXT NOT NULL,
    "recordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LicenseRecord_isCurrent_idx" ON "LicenseRecord"("isCurrent");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "Role_name_key" ON "Role"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Permission_code_key" ON "Permission"("code");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshSession_tokenHash_key" ON "RefreshSession"("tokenHash");

-- CreateIndex
CREATE INDEX "RefreshSession_userId_idx" ON "RefreshSession"("userId");

-- CreateIndex
CREATE INDEX "RefreshSession_familyId_idx" ON "RefreshSession"("familyId");

-- CreateIndex
CREATE INDEX "RefreshSession_expiresAt_idx" ON "RefreshSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Department_code_key" ON "Department"("code");

-- CreateIndex
CREATE INDEX "Department_parentId_idx" ON "Department"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "Person_externalId_key" ON "Person"("externalId");

-- CreateIndex
CREATE UNIQUE INDEX "Person_employeeOrMemberNo_key" ON "Person"("employeeOrMemberNo");

-- CreateIndex
CREATE UNIQUE INDEX "Person_nationalIdNoHash_key" ON "Person"("nationalIdNoHash");

-- CreateIndex
CREATE INDEX "Person_departmentId_idx" ON "Person"("departmentId");

-- CreateIndex
CREATE INDEX "Person_status_idx" ON "Person"("status");

-- CreateIndex
CREATE INDEX "Person_category_idx" ON "Person"("category");

-- CreateIndex
CREATE INDEX "Person_fullName_idx" ON "Person"("fullName");

-- CreateIndex
CREATE INDEX "CardTemplate_category_isDefault_idx" ON "CardTemplate"("category", "isDefault");

-- CreateIndex
CREATE UNIQUE INDEX "IdCard_cardSerialNo_key" ON "IdCard"("cardSerialNo");

-- CreateIndex
CREATE UNIQUE INDEX "IdCard_verificationToken_key" ON "IdCard"("verificationToken");

-- CreateIndex
CREATE UNIQUE INDEX "IdCard_previousCardId_key" ON "IdCard"("previousCardId");

-- CreateIndex
CREATE INDEX "IdCard_personId_status_idx" ON "IdCard"("personId", "status");

-- CreateIndex
CREATE INDEX "IdCard_status_idx" ON "IdCard"("status");

-- CreateIndex
CREATE INDEX "IdCard_expiryDate_idx" ON "IdCard"("expiryDate");

-- CreateIndex
CREATE INDEX "IdCard_templateId_idx" ON "IdCard"("templateId");

-- CreateIndex
CREATE UNIQUE INDEX "PrintAgent_pairingCodeHash_key" ON "PrintAgent"("pairingCodeHash");

-- CreateIndex
CREATE UNIQUE INDEX "PrintAgent_pairingTokenHash_key" ON "PrintAgent"("pairingTokenHash");

-- CreateIndex
CREATE INDEX "PrintJob_status_priority_createdAt_idx" ON "PrintJob"("status", "priority", "createdAt");

-- CreateIndex
CREATE INDEX "PrintJob_agentId_status_idx" ON "PrintJob"("agentId", "status");

-- CreateIndex
CREATE INDEX "PrintJob_cardId_idx" ON "PrintJob"("cardId");

-- CreateIndex
CREATE UNIQUE INDEX "ConsumableStock_sku_key" ON "ConsumableStock"("sku");

-- CreateIndex
CREATE INDEX "ConsumableStock_type_idx" ON "ConsumableStock"("type");

-- CreateIndex
CREATE INDEX "ConsumableLedger_stockId_createdAt_idx" ON "ConsumableLedger"("stockId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_prefix_key" ON "ApiKey"("prefix");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");

-- CreateIndex
CREATE INDEX "SyncLog_startedAt_idx" ON "SyncLog"("startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");

-- CreateIndex
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuditLog_sequenceNo_key" ON "AuditLog"("sequenceNo");

-- CreateIndex
CREATE UNIQUE INDEX "AuditLog_recordHash_key" ON "AuditLog"("recordHash");

-- CreateIndex
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_actorUserId_idx" ON "AuditLog"("actorUserId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshSession" ADD CONSTRAINT "RefreshSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Person" ADD CONSTRAINT "Person_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdCard" ADD CONSTRAINT "IdCard_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdCard" ADD CONSTRAINT "IdCard_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "CardTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdCard" ADD CONSTRAINT "IdCard_previousCardId_fkey" FOREIGN KEY ("previousCardId") REFERENCES "IdCard"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdCard" ADD CONSTRAINT "IdCard_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdCard" ADD CONSTRAINT "IdCard_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdCard" ADD CONSTRAINT "IdCard_printedById_fkey" FOREIGN KEY ("printedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdCard" ADD CONSTRAINT "IdCard_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrintBatch" ADD CONSTRAINT "PrintBatch_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PrintAgent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrintJob" ADD CONSTRAINT "PrintJob_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "IdCard"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrintJob" ADD CONSTRAINT "PrintJob_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PrintAgent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrintJob" ADD CONSTRAINT "PrintJob_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PrintBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrintJob" ADD CONSTRAINT "PrintJob_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsumableLedger" ADD CONSTRAINT "ConsumableLedger_stockId_fkey" FOREIGN KEY ("stockId") REFERENCES "ConsumableStock"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsumableLedger" ADD CONSTRAINT "ConsumableLedger_printJobId_fkey" FOREIGN KEY ("printJobId") REFERENCES "PrintJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyncLog" ADD CONSTRAINT "SyncLog_connectorId_fkey" FOREIGN KEY ("connectorId") REFERENCES "IntegrationConnector"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
