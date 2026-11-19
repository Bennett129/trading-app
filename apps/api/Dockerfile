# Papertrade API. Build from the repository root so the shared package is included:
#   docker build -f apps/api/Dockerfile -t papertrade-api .
# On start it applies pending database migrations, then serves on $PORT (default 4000).
FROM node:22-alpine

RUN corepack enable
WORKDIR /repo
ENV NODE_ENV=production

# Every workspace manifest is needed for a frozen, filtered install; only the API's tree is installed.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --prod --filter "@trading/api..."

COPY packages/shared packages/shared
COPY apps/api apps/api

WORKDIR /repo/apps/api
USER node
EXPOSE 4000
# Exactly one instance: the order engine and alert checks run on timers inside this process.
CMD ["sh", "-c", "node --import tsx src/db/migrate.ts && exec node --import tsx src/index.ts"]
