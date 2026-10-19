FROM node:24.21.0-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS dependencies
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencies AS builder
ENV NODE_ENV=production \
    DATABASE_URL=file:/tmp/trialtab-build.db
COPY . .
RUN npm run build -- --webpack

FROM dependencies AS production-dependencies
RUN npm prune --omit=dev

FROM base AS runner
ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    TRIALTAB_DEPLOYMENT_RUNTIME=1 \
    TRIALTAB_SQLITE_VOLUME_ROOT=/data

RUN groupadd --system --gid 1000 nodejs \
    && useradd --system --uid 1000 --gid nodejs nextjs \
    && mkdir -p /data \
    && chown nextjs:nodejs /data

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/app/generated/prisma ./app/generated/prisma
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --from=builder /app/scripts/deployment ./scripts/deployment
COPY --from=builder /app/lib/deployment/database-config.mjs ./lib/deployment/database-config.mjs
COPY --from=production-dependencies /app/node_modules ./node_modules

EXPOSE 3000
ENTRYPOINT ["node", "scripts/deployment/start.mjs"]
