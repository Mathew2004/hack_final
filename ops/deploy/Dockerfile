FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /app
RUN chown node:node /app
USER node

FROM base AS source
ADD --chown=node:node source.tar ./

FROM base AS deps
COPY --from=source /app/package*.json ./
COPY --from=source /app/web/package.json web/
COPY --from=source /app/server/package.json server/
RUN npm ci --ignore-scripts --no-fund --no-audit

FROM deps AS checked
COPY --from=source --chown=node:node /app/ ./
RUN --network=none npm run check

FROM deps AS runtime-deps
RUN --network=none npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM base
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
COPY --from=runtime-deps /app/ ./
COPY --from=source /app/server/migrations server/migrations
COPY --from=checked /app/server/src server/src
COPY --from=checked /app/web/dist web/dist
COPY --from=source /app/ops/postgres/ca.crt ops/postgres/
HEALTHCHECK --interval=10s --timeout=4s --start-period=10s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:3000/health/ready').then(r=>process.exit(r.ok?0:1))"]
CMD ["node","server/src/web.js"]
