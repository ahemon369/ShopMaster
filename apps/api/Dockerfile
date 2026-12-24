# ShopMaster API + worker image (Railway services: shopmaster-api, shopmaster-worker)
# Build context is the REPO ROOT (pnpm workspace):
#   docker build -f apps/api/Dockerfile -t shopmaster-api .
# Worker uses the same image with start command: node apps/worker/dist/main.js
# Debian slim (not Alpine) so Prisma's debian-openssl-3.0.x engine matches.

FROM node:22-slim AS build
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app

# Install with the workspace lockfile first (better layer caching).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/config/package.json packages/config/
RUN pnpm install --frozen-lockfile --filter @shopmaster/api... --filter @shopmaster/worker...

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/config packages/config
COPY packages/db packages/db
COPY apps/api apps/api
COPY apps/worker apps/worker
# Prisma generate needs the URLs present (values are not baked into the image;
# real values come from Railway service variables at runtime).
ARG DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder
ARG DIRECT_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder
ENV DATABASE_URL=$DATABASE_URL DIRECT_URL=$DIRECT_URL
RUN pnpm --filter @shopmaster/shared --filter @shopmaster/config --filter @shopmaster/db build \
  && pnpm --filter @shopmaster/api --filter @shopmaster/worker build

FROM node:22-slim AS runtime
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app /app
# Run as non-root.
USER node
EXPOSE 4000
# Default: API. Worker service overrides with: node apps/worker/dist/main.js
CMD ["node", "apps/api/dist/main.js"]
