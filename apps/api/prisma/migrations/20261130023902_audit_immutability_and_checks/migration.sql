-- Hand-written integrity rules that Prisma cannot express.

-- ── 1. AuditLog is append-only ─────────────────────────────────────────────
-- Any UPDATE, DELETE or TRUNCATE is rejected, even for the table owner. Combined with the
-- SHA-256 hash chain this makes tampering both difficult and detectable.
CREATE OR REPLACE FUNCTION audit_log_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_mutation();

CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_block_mutation();

-- ── 2. Domain checks ───────────────────────────────────────────────────────
-- SystemSettings is a singleton row.
ALTER TABLE "SystemSettings"
  ADD CONSTRAINT "SystemSettings_singleton_check" CHECK ("id" = 1);

-- Stock can never go negative.
ALTER TABLE "ConsumableStock"
  ADD CONSTRAINT "ConsumableStock_quantity_check" CHECK ("quantity" >= 0);

-- Audit hashes are 64 lowercase hex characters; sequence numbers start at 1.
ALTER TABLE "AuditLog"
  ADD CONSTRAINT "AuditLog_hash_format_check"
  CHECK ("prevHash" ~ '^[0-9a-f]{64}$' AND "recordHash" ~ '^[0-9a-f]{64}$' AND "sequenceNo" >= 1);

-- A card cannot expire before it was issued.
ALTER TABLE "IdCard"
  ADD CONSTRAINT "IdCard_dates_check"
  CHECK ("issueDate" IS NULL OR "expiryDate" IS NULL OR "expiryDate" >= "issueDate");

-- At most one *live* card per previous-card link is already enforced by the unique index on
-- previousCardId; additionally a card may not point at itself.
ALTER TABLE "IdCard"
  ADD CONSTRAINT "IdCard_not_self_previous_check" CHECK ("previousCardId" IS NULL OR "previousCardId" <> "id");

-- Only one default template per category, and only one global default (NULL category).
CREATE UNIQUE INDEX "CardTemplate_one_default_per_category"
  ON "CardTemplate" ("category")
  WHERE "isDefault" = true AND "isActive" = true AND "category" IS NOT NULL;

CREATE UNIQUE INDEX "CardTemplate_one_global_default"
  ON "CardTemplate" ((true))
  WHERE "isDefault" = true AND "isActive" = true AND "category" IS NULL;

-- Only one current licence row.
CREATE UNIQUE INDEX "LicenseRecord_one_current"
  ON "LicenseRecord" ("isCurrent")
  WHERE "isCurrent" = true;

-- Only one active signing key.
CREATE UNIQUE INDEX "SigningKey_one_active"
  ON "SigningKey" ("isActive")
  WHERE "isActive" = true;
