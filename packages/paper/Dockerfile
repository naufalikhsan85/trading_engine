# PAPER ONLY. Build from the workspace root:
#   docker build -f packages/paper/Dockerfile -t algo-paper:latest .
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/data-collector/package.json packages/data-collector/
COPY packages/strategy/package.json packages/strategy/
COPY packages/executor/package.json packages/executor/
COPY packages/paper/package.json packages/paper/
RUN npm ci --ignore-scripts
COPY packages/contracts packages/contracts
RUN npm run build -w @algo/contracts

FROM node:22-bookworm-slim
ENV NODE_ENV=production PAPER_DATA_DIR=/data PAPER_CTL_DIR=/ctl
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY package.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY packages/strategy packages/strategy
COPY packages/executor packages/executor
COPY packages/paper packages/paper
# named volumes inherit this directory's owner on first use
RUN mkdir -p /data /ctl && chown node:node /data /ctl
# tsx resolves @algo/* through packages/paper/tsconfig.json paths, so run from the package directory
WORKDIR /app/packages/paper
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=120s --retries=3 \
  CMD node -e "const j=JSON.parse(require('fs').readFileSync('/data/heartbeat.json','utf8'));process.exit(Date.now()-j.at<3600000?0:1)"
CMD ["../../node_modules/.bin/tsx", "src/cli.ts", "daemon"]
