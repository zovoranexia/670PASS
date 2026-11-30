# @670pass/api

NestJS 12 (ESM) + Prisma 7 + PostgreSQL 16 + Redis 7 + encrypted object storage (files on disk, or any S3-compatible server such as MinIO). The whole backend: authentication, RBAC,
tamper-evident audit log, offline licensing (Phase 2) and the business modules — persons, cards,
verification, consumables, imports, integrations and scheduled jobs (Phase 3).

The print bridge (agents, jobs, Socket.IO gateways, 300 DPI renderer; Phase 5) and the production image / Compose stack (Phase 6, `deploy/`) are described in the repository README and `docs/`.

## Setup

```powershell
copy .env.example .env          # fill in MASTER_KEY, JWT_ACCESS_SECRET, MINIO_* (see comments inside)
pnpm --filter @670pass/api db:migrate      # prisma migrate deploy
pnpm --filter @670pass/api db:seed         # idempotent; prints the generated admin password once
pnpm --filter @670pass/api dev             # http://localhost:4000, Swagger at /api/docs
```

The seeded `admin` is flagged `mustChangePassword`: until it calls `POST /api/v1/auth/change-password`
every other endpoint answers `403 PASSWORD_CHANGE_REQUIRED`. Before QR codes can be generated set
`verificationBaseUrl` (LAN mode) in `PATCH /settings`.

## Modules

| Module                | What it does                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `auth`                | Argon2id, 15-min JWT, rotating refresh cookie with reuse detection, Redis lockout, TOTP                                                |
| `audit`               | SHA-256 hash chain, atomic with the change it records; `GET /audit/verify`                                                             |
| `licensing`           | Ed25519 `.lic` bound to the server fingerprint; graceful enforcement                                                                   |
| `settings`            | White-label settings (PATCH, secret-free audit), logo/favicon upload, public `/branding`                                               |
| `departments`         | Tree with localised names, cycle protection, delete guards                                                                             |
| `templates`           | CR80 designs validated against the shared schema, versioning, one default per category, asset upload                                   |
| `persons`             | CRUD, encrypted national ID, photo/signature pipeline, status changes with **auto-revocation**, shared upsert for CSV/LDAP/webhook     |
| `cards`               | Maker-checker lifecycle, reprint governance, RFID, handover, e-ID, automatic expiry, print-state domain service (consumable deduction) |
| `verification`        | LAN / offline Ed25519 / hybrid QR content, scan endpoint, signed CRL, public keys, hybrid push                                         |
| `consumables`         | Stock, ledger, row-locked adjustments, low-stock alerts                                                                                |
| `notifications`       | Per-user in-app notifications (fan-out by permission, deduplicated)                                                                    |
| `imports`             | CSV / Excel dry-run + commit, localised template, ZIP photo matcher                                                                    |
| `integrations`        | API keys, HMAC-signed HRIS/CRM webhook, LDAP / Active Directory sync                                                                   |
| `jobs` / `mail`       | BullMQ workers: 00:05 expiry, 08:00 alerts + e-mail digest, LDAP cron, hybrid pushes (all Asia/Dili)                                   |
| `dashboard`/`reports` | KPI summary + Backup Health; audited CSV exports                                                                                       |

## Behaviour worth knowing

- **Auto-revocation:** a person moving to `SUSPENDED`, `RESIGNED`, `RETIRED` or `EXPIRED` — by UI, CSV, LDAP, webhook or the nightly contract-end job — revokes every live card in the same transaction.
- **Reprint:** `LOST`/`DAMAGED` revoke the old card immediately; `ROLE_CHANGE`/`DATA_CORRECTION`/`EXPIRED` keep it valid until the replacement is handed over, then swap atomically. A card can be replaced once.
- **Print operators** only ever see approved/printing cards; unapproved cards cannot be queued.
- **Files are encrypted by the API** (AES-256-GCM, object key as AAD) before they reach MinIO — the bucket holds ciphertext only, independent of any MinIO KMS setup. Uploads are decoded and re-encoded (EXIF/GPS stripped; SVG refused).
- **Webhook security:** `X-API-Key` + `X-Timestamp` (±300 s) + `X-Signature = hex(HMAC-SHA256(signingSecret, "<timestamp>.<raw body>"))`; every signature is accepted once; keys carry scopes and can be revoked instantly.
- **Hybrid mode** transmits only `token, cardSerialNo, fullName, department, status, expiryDate`, signed, as retried background jobs.
- **LDAP:** the bind password is write-only; people missing from the directory are ignored unless `missingPolicy: SUSPEND`, and a run that would suspend more than 20 % aborts.
- **Licence:** only _creating new active profiles beyond the limit_ is ever blocked (CSV and LDAP imports respect the remaining budget).

## Tests

`pnpm --filter @670pass/api test` — unit tests need nothing. Integration suites need a disposable
PostgreSQL whose role may `CREATE DATABASE`; **every suite gets its own freshly migrated database**:

```powershell
docker run -d --name pass670-pg-test -e POSTGRES_USER=pass670 -e POSTGRES_PASSWORD=test -p 127.0.0.1:55440:5432 postgres:16-alpine
$env:TEST_ADMIN_DATABASE_URL = "postgresql://pass670:test@127.0.0.1:55440/postgres"
pnpm --filter @670pass/api test
```

Optional real-infrastructure checks (skipped when unset): `TEST_REDIS_URL` (BullMQ, schedules in
Asia/Dili), `TEST_MINIO_ENDPOINT/PORT/ACCESS_KEY/SECRET_KEY` (encrypted storage), and
`TEST_LDAP_HOST/PORT/BIND_DN/BIND_PASSWORD/BASE_DN` (OpenLDAP, e.g. `osixia/openldap:1.5.0`).

Known upstream noise: Prisma 7 + `pg` 8 print one `DeprecationWarning` about concurrent queries on a
single connection; it is harmless until `pg` 9.

## Vendor licence tool

`tools/license-keygen` (`670pass-license keygen | fingerprint | issue | verify`). Put the public key
into `LICENSE_PUBLIC_KEYS` on the appliance; keep the private key offline.
