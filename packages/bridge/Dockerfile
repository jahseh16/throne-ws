# Build context: repository root (see docker-compose.yml).
# syntax=docker/dockerfile:1

FROM node:22-alpine AS build
RUN npm install -g pnpm@11
WORKDIR /repo

# Manifests first so dependency installation is cached until a package.json changes.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/bridge/package.json packages/bridge/
RUN pnpm install --frozen-lockfile --filter @throne/bridge...

COPY packages/shared packages/shared
COPY packages/bridge packages/bridge
RUN pnpm --filter @throne/shared build && pnpm --filter @throne/bridge build
# Self-contained production tree (bridge + prod deps + copied @throne/shared).
RUN pnpm --filter @throne/bridge deploy --legacy --prod /out

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/ ./
RUN mkdir -p /var/lib/throne && chown -R node:node /var/lib/throne
USER node
EXPOSE 3001
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
