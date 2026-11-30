# syntax=docker/dockerfile:1.7
# 670PASS web (Next.js standalone) image. Build context: repository root.
#   docker build -f deploy/docker/web.Dockerfile -t 670pass/web:local .
ARG NODE_VERSION=24

# ── build ─────────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS build
# Next bakes the rewrite targets (/api, /socket.io) into the build. Nginx normally routes those paths
# straight to the API; this is the fallback for deployments that reach the web container directly.
ARG API_INTERNAL_URL=http://api:4000
ENV CI=true \
    npm_config_store_dir=/pnpm/store \
    NEXT_TELEMETRY_DISABLED=1 \
    API_INTERNAL_URL=${API_INTERNAL_URL} \
    npm_config_update_notifier=false
RUN npm install --global --allow-scripts=pnpm pnpm@12.18.0 && pnpm --version
WORKDIR /repo

COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch

COPY package.json tsconfig.base.json turbo.json ./
COPY packages ./packages
COPY apps/web ./apps/web
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --offline --frozen-lockfile --filter "@670pass/web..."
RUN pnpm --filter "@670pass/web..." run build

# ── runtime ───────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    TZ=Asia/Dili \
    HOSTNAME=0.0.0.0 \
    PORT=3000
RUN apt-get update \
    && apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# standalone output keeps the monorepo layout (outputFileTracingRoot = repository root)
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]
