// Entry for `prisma db seed` / `pnpm db:seed`; the implementation lives in src so it is also compiled
// into the production image (`node dist/seed/run.js`).
import '../src/seed/run.js';
