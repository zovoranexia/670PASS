# @670pass/api

NestJS 12 (ESM) + Prisma 7 + PostgreSQL 16 + Redis 7. Phase 2 delivers the database, authentication,
RBAC, tamper-evident audit log and offline licensing. Business modules (persons, cards, printing,
verification, integrations) arrive in Phase 3.

## Setup

```powershell
copy .env.example .env          # then fill in MASTER_KEY and JWT_ACCESS_SECRET (see comments inside)
pnpm --filter @670pass/api db:migrate      # prisma migrate deploy
pnpm --filter @670pass/api db:seed         # idempotent; prints the generated admin password once
pnpm --filter @670pass/api dev             # http://localhost:4000, Swagger at /api/docs
```

The seeded `admin` account is flagged `mustChangePassword`: until it calls
`POST /api/v1/auth/change-password`, every other endpoint answers `403 PASSWORD_CHANGE_REQUIRED`.

## What is in here

| Area      | Notes                                                                                                                                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema    | `prisma/schema.prisma` (all spec entities) + hand-written migration `audit_immutability_and_checks` (append-only triggers, check constraints, partial unique indexes)                                                              |
| Auth      | Argon2id (64 MiB / 3 passes), 15-min HS256 access tokens, opaque rotating refresh tokens in an HttpOnly `SameSite=Strict` cookie with reuse detection, Redis lockout (per account **and** per IP), optional TOTP with replay guard |
| RBAC      | `@RequirePermissions(...)` + global guards; permissions are loaded from the database on every request, so role changes apply immediately                                                                                           |
| Audit     | SHA-256 hash chain written under an advisory lock inside the caller's transaction; `GET /audit/verify` re-walks the chain                                                                                                          |
| Licensing | Ed25519-signed `.lic`, bound to `sha256(machine-id + salt)`; graceful enforcement (see below)                                                                                                                                      |
| i18n      | Errors are `AppException(code, i18nKey)` translated per request: user preference → `NEXT_LOCALE` cookie → `Accept-Language`                                                                                                        |
| Secrets   | AES-256-GCM with AAD per column (`CryptoContext`), keys derived from `MASTER_KEY` with HKDF                                                                                                                                        |

### Licence enforcement

- Only **creating new active profiles beyond `maxActiveProfiles`** is blocked (`403 LICENSE_LIMIT`).
- Without a valid licence the system runs in evaluation mode (`UNLICENSED_PROFILE_CAP`, default 25).
- When `slaExpiresAt` passes: status `SLA_EXPIRED_GRACE`, `bannerRequired: true`, `updatesAllowed: false`.
  Nothing else changes — no lock-out, no read-only mode.
- The stored licence is re-verified on every read, so a tampered row or a cloned server is detected.

## Tests

Unit tests need nothing. Integration tests need a disposable PostgreSQL server whose role may
`CREATE DATABASE`; each run creates a fresh database, applies the real migrations and drops it:

```powershell
docker run -d --name pass670-pg-test -e POSTGRES_USER=pass670 -e POSTGRES_PASSWORD=test -p 127.0.0.1:55440:5432 postgres:16-alpine
$env:TEST_ADMIN_DATABASE_URL = "postgresql://pass670:test@127.0.0.1:55440/postgres"
pnpm --filter @670pass/api test
```

Without `TEST_ADMIN_DATABASE_URL` the database suites are skipped (a warning says so).

## Vendor licence tool

`tools/license-keygen` (`670pass-license keygen | fingerprint | issue | verify`). Put the public key
into `LICENSE_PUBLIC_KEYS` on the appliance; keep the private key offline.
