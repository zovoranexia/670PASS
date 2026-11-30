# 670PASS

On-premise, white-label **ID Card Management System** for enterprises and government: personnel/member master data, CR80 card design, maker-checker approval, PVC printing through a local Windows Print Agent, cryptographic QR verification, automatic revocation and an immutable audit trail.

- Languages: **English (default)**, Tetum (`tet`), Portuguese (`pt`), Indonesian (`id`)
- Timezone: **Asia/Dili** (UTC+09:00) · Currency: **USD**
- Card: ISO/IEC 7810 ID-1 (CR80) **85.60 × 53.98 mm @ 300 DPI = 1011 × 638 px**

## Repository layout

```
apps/
  web/            Next.js backoffice, designer, capture studio, verifier      (Phase 4)
  api/            NestJS REST + WebSocket API, Prisma, BullMQ                 (Phase 2 done, 3 next)
  print-agent/    .NET 8 Windows service + tray app                           (Phase 5)
packages/
  shared/         @670pass/shared — Zod schemas, enums, RBAC matrix, CR80 geometry, QR payloads
  i18n/           @670pass/i18n   — 4-language dictionaries, Asia/Dili date/number helpers
tools/
  license-keygen/ vendor CLI: Ed25519 keys + hardware-bound .lic files
deploy/           Docker, Nginx, backup/restore, Ubuntu 26.04 guide           (Phase 6)
```

## Getting started

Requires Node ≥ 22 and pnpm ≥ 10.

```powershell
pnpm install
pnpm build        # builds packages in dependency order (Turborepo)
pnpm typecheck
pnpm lint
pnpm test
pnpm format       # Prettier
```

## Status

| Phase | Scope                                                               | State   |
| ----- | ------------------------------------------------------------------- | ------- |
| 1     | Monorepo, `@670pass/shared`, `@670pass/i18n`, `Asia/Dili` utilities | ✅ done |
| 2     | Prisma schema, auth, RBAC guards, audit hash chain, licensing       | ✅ done |
| 3     | API modules and integration connectors                              | ⏳      |
| 4     | Web backoffice, capture studio, card designer                       | ⏳      |
| 5     | .NET 8 print agent                                                  | ⏳      |
| 6     | Ubuntu 26.04 deployment, hardening, docs                            | ⏳      |

## Conventions worth knowing

- **Validation messages are i18n keys** (`validation.required`, …). Zod schemas in `@670pass/shared` emit keys; the API filter and web forms resolve them with `@670pass/i18n`. A test fails if a schema references a key missing from any language.
- **Dictionaries use `{name}` placeholders only** (no ICU plural/select), so the same JSON works with `next-intl` and `nestjs-i18n`. A test enforces identical keys and placeholders across all four languages.
- **Dates**: instants are UTC (`TIMESTAMPTZ`) and displayed in `Asia/Dili`. Calendar dates (card expiry/issue) are `YYYY-MM-DD` strings; a card is valid _through the end of its expiry day in Dili_.
- **Card status transitions** live in `@670pass/shared` (`CARD_TRANSITIONS`) and are the single source of truth for API, UI and print agent.
- **QR payloads never contain employee/member numbers.** Offline QR = `670P1.<payload>.<Ed25519 signature>`; signing inputs are domain-separated (QR, CRL, licence).

## Branding

Official logo files live in `../logo` (`logo.svg`, `logo-reversed.svg`, `logo-icon.svg`, `logo-icon-reversed.svg`). Brand colours are exposed as `BRAND` in `@670pass/shared` (primary `#0B4F5C`, accent `#E6511A`) and are the defaults for white-label settings. The files are copied into `apps/web/public` in Phase 4.
