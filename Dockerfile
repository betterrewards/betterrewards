# One image for both processes:
#   app:    node app/server/index.mjs   (default)
#   worker: node worker/index.mjs
# Both are self-contained bundles, so the runtime stage carries no node_modules.

FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /repo

# Manifests first so dependency installation is cached independently of source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/app/package.json apps/app/
COPY apps/worker/package.json apps/worker/
COPY packages/core/package.json packages/core/
COPY packages/sdk/package.json packages/sdk/
COPY packages/protocol/package.json packages/protocol/
COPY plugins/clients/web/package.json plugins/clients/web/
COPY plugins/clients/expo/package.json plugins/clients/expo/
COPY plugins/billing/stripe/package.json plugins/billing/stripe/
COPY plugins/billing/apple-iap/package.json plugins/billing/apple-iap/
COPY plugins/billing/google-play/package.json plugins/billing/google-play/
COPY plugins/billing/revenuecat/package.json plugins/billing/revenuecat/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /srv
COPY --from=build --chown=node:node /repo/apps/app/.output ./app
COPY --from=build --chown=node:node /repo/apps/worker/dist ./worker
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1
CMD ["node", "app/server/index.mjs"]
