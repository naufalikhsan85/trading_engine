# Build from the workspace root:
#   docker build -f packages/data-collector/Dockerfile -t algo-collector:latest .
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/data-collector/package.json packages/data-collector/
COPY packages/strategy/package.json packages/strategy/
COPY packages/executor/package.json packages/executor/
RUN npm ci --ignore-scripts
COPY packages/contracts packages/contracts
COPY packages/data-collector packages/data-collector
RUN npm run build -w @algo/contracts && npm run build -w @algo/data-collector

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/data-collector/package.json packages/data-collector/
COPY packages/strategy/package.json packages/strategy/
COPY packages/executor/package.json packages/executor/
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    HEALTH_PORT=8787
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/data-collector/package.json packages/data-collector/
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/packages/data-collector/dist packages/data-collector/dist
COPY packages/data-collector/drizzle packages/data-collector/drizzle
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.HEALTH_PORT).then(r=>r.json()).then(j=>process.exit(j.lastFlushAgeMs===null||j.lastFlushAgeMs<120000?0:1)).catch(()=>process.exit(1))"
CMD ["node", "packages/data-collector/dist/main.js"]
