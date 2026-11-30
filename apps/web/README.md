# @670pass/web

Next.js 16 (App Router) + React 19 + Tailwind v4 backoffice for 670PASS: executive dashboard, staff & members, **Live Capture Studio**, ID cards with approval and print queues, the **CR80 card designer**, QR verification (including an installable **offline verifier PWA**), digital e-ID, consumables, integrations, audit trail with hash-chain verification, reports, settings, licence, users, roles and departments.

## Run it locally

You need the API running (see `apps/api/README.md`: Postgres, Redis, `pnpm db:migrate && pnpm db:seed`). Then:

```powershell
# apps/web/.env.local  (see .env.example)
#   API_INTERNAL_URL=http://127.0.0.1:4000
pnpm --filter @670pass/web dev        # http://localhost:3000
```

Other scripts: `build`, `start` (standalone output), `typecheck`, `lint`, `test`.

> Browser camera access (capture studio, QR scanner) needs a **secure context**: `https://…` or `http://localhost`. Over plain HTTP on a LAN the camera is blocked by the browser; the pages say so and offer file upload / manual entry instead.

## How it is put together

| Concern          | Decision                                                                                                                                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API access       | Same-origin: `next.config.ts` rewrites `/api/*` to `API_INTERNAL_URL`, so the `SameSite=Strict` HttpOnly refresh cookie works and no CORS is needed.                                                                                                        |
| Auth             | Access token (15 min) lives **in memory only**; a silent refresh from the cookie restores the session on reload. Refresh is single-flight, serialised across tabs with Web Locks, and retried once on `TOKEN_REUSED` (two tabs racing the rotation).        |
| Permissions      | The UI hides what a user cannot do (`useAuth().can(...)`, `<RequirePermission>`); the API enforces the same permission strings.                                                                                                                             |
| i18n             | `next-intl`, **cookie-based locale (no URL prefix)** using the shared dictionaries. The EN \| TET \| PT \| ID switcher writes `NEXT_LOCALE` and the user's profile, then `router.refresh()`. Validation messages from the shared Zod schemas are i18n keys. |
| White-label      | The organisation's colours are injected server-side as CSS variables (`--brand-primary`, `--brand-accent`, readable foreground computed) — no flash of the default palette. Logo comes from `/api/v1/branding/logo`.                                        |
| Capture studio   | WebRTC camera with a face guide, automatic 3:4 crop (centred on the face when the browser has `FaceDetector`), brightness/contrast, upload fallback; pointer-based signature pad. The API re-encodes everything (strips EXIF, 900×1200 JPEG).               |
| Card designer    | `react-konva`, all geometry in **millimetres** (shared with the future 300 DPI renderer / print agent). Rulers, grid snap, safe zone, bleed, layers, dynamic `{{fields}}`, front/back/UV, undo/redo, exact **1011 × 638 px** PNG export.                    |
| Offline verifier | `/scan` (PWA start page, works signed-out and offline). Verifies `670P1.` Ed25519 codes on the device against cached public keys + the signed revocation list (WebCrypto, pure-JS fallback). Identity from a failed signature is never displayed.           |
| Service worker   | `public/sw.js` caches only the scanner shell and build assets — never API responses, photos or personal data. Registered in production builds only.                                                                                                         |

## Tests

`pnpm --filter @670pass/web test` runs Vitest (jsdom): crop maths, designer model + undo/redo, real Ed25519 offline verification (valid / forged / revoked / expired / unknown key), the API client (single-flight refresh), key components, and two guard tests — every message called with its `{placeholders}`, and no `<`/`>` in dictionaries.
