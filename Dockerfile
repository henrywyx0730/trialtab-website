FROM node:24.21.0-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS dependencies
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS litestream
ARG TARGETARCH
ARG LITESTREAM_VERSION=0.5.17
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates curl \
    && case "$TARGETARCH" in \
         amd64) LITESTREAM_ARCH=x86_64; LITESTREAM_SHA256=cfb371176d164437ae869f8351cfde49bd1804ae71c61923f75c9cba9c9c006d ;; \
         arm64) LITESTREAM_ARCH=arm64; LITESTREAM_SHA256=f8ca4a050095c1efbda2c4365172e61bf9d955ea0d9ac42f448b52e51819baa5 ;; \
         *) echo "Unsupported deployment architecture" >&2; exit 1 ;; \
       esac \
    && curl --fail --location --silent --show-error \
         "https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-${LITESTREAM_VERSION}-linux-${LITESTREAM_ARCH}.tar.gz" \
         --output /tmp/litestream.tar.gz \
    && echo "${LITESTREAM_SHA256}  /tmp/litestream.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/litestream.tar.gz -C /tmp \
    && install -m 0755 /tmp/litestream /usr/local/bin/litestream \
    && rm -rf /var/lib/apt/lists/* /tmp/litestream /tmp/litestream.tar.gz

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
    TRIALTAB_SQLITE_VOLUME_ROOT=/data \
    TRIALTAB_LITESTREAM_BINARY=/usr/local/bin/litestream \
    TRIALTAB_LITESTREAM_CONFIG=/etc/litestream.yml

# node:24.21.0-bookworm-slim already provides node:node as UID/GID 1000.
# The entrypoint remains root for mounted-volume initialization, then starts
# Litestream and Next.js as that existing unprivileged identity.
RUN mkdir -p /data \
    && chown node:node /data

COPY --chown=node:node --from=builder /app/.next/standalone ./
COPY --chown=node:node --from=builder /app/.next/static ./.next/static
COPY --chown=node:node --from=builder /app/public ./public
COPY --chown=node:node --from=builder /app/app/generated/prisma ./app/generated/prisma
COPY --chown=node:node --from=builder /app/prisma ./prisma
COPY --chown=node:node --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --chown=node:node --from=builder /app/scripts/deployment ./scripts/deployment
COPY --chown=node:node --from=builder /app/lib/deployment ./lib/deployment
COPY --chown=node:node --from=production-dependencies /app/node_modules ./node_modules
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY litestream.yml /etc/litestream.yml

EXPOSE 3000
ENTRYPOINT ["node", "scripts/deployment/start.mjs"]
