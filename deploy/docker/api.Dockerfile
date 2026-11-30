# syntax=docker/dockerfile:1.7
# 670PASS API image. Build context: repository root.
#   docker build -f deploy/docker/api.Dockerfile -t 670pass/api:local .
ARG NODE_VERSION=24

# ── build ─────────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS build
ENV CI=true \
    npm_config_store_dir=/pnpm/store \
    npm_config_update_notifier=false
RUN npm install --global --allow-scripts=pnpm pnpm@12.18.0 && pnpm --version
WORKDIR /repo

# Dependencies first: this layer is rebuilt only when the lockfile changes.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch

COPY package.json tsconfig.base.json turbo.json ./
COPY packages ./packages
COPY apps/api ./apps/api
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --offline --frozen-lockfile --filter "@670pass/api..."

# Builds @670pass/shared + @670pass/i18n first (topological order), then the API.
RUN pnpm --filter "@670pass/api..." run build

# A self-contained production tree: only runtime dependencies, only the files listed in package.json.
RUN pnpm --filter @670pass/api deploy --prod --legacy /out

# ── runtime ───────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    TZ=Asia/Dili \
    PORT=4000 \
    NODE_OPTIONS=--enable-source-maps
# tzdata so TZ=Asia/Dili is honoured by every library; no package caches left behind.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /out ./
# Object store of STORAGE_DRIVER=fs. A named volume mounted here inherits this ownership on first use.
RUN mkdir -p /var/lib/670pass/objects && chown -R node:node /var/lib/670pass && chmod 700 /var/lib/670pass/objects
VOLUME ["/var/lib/670pass/objects"]
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/v1/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
