FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/package.json
COPY apps/github-app/package.json apps/github-app/package.json
COPY apps/github-action/package.json apps/github-action/package.json

RUN npm ci

COPY packages/core packages/core
COPY apps/github-app apps/github-app

RUN npm run build -w @yearguard/core && npm run build -w @yearguard/github-app
RUN npm prune --omit=dev

FROM node:22-alpine AS runner

ENV NODE_ENV=production
WORKDIR /app

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/core/package.json ./packages/core/package.json
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/apps/github-app/package.json ./apps/github-app/package.json
COPY --from=builder /app/apps/github-app/dist ./apps/github-app/dist

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/github-app/dist/index.js"]
