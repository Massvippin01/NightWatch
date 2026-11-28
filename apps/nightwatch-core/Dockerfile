FROM node:20-alpine
WORKDIR /app
RUN npm install -g pnpm@9.15.9

# Install official Flagsmith CLI v2.0.0 binary (fail build if unavailable)
RUN apk add --no-cache curl tar ca-certificates && \
    curl -fsSL https://github.com/Flagsmith/flagsmith-cli/releases/download/v2.0.0/flagsmith_2.0.0_linux_amd64.tar.gz \
      | tar -xz -C /usr/local/bin flagsmith && \
    chmod +x /usr/local/bin/flagsmith && \
    flagsmith --version

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/ packages/
COPY apps/nightwatch-core/ apps/nightwatch-core/

RUN pnpm install --filter @parachute-dev/core... --frozen-lockfile && \
    pnpm --filter @parachute-dev/core... run build

ENV FLAGSMITH_CLI_PATH=/usr/local/bin/flagsmith
ENV STATE_FILE_PATH=/data/state.json
WORKDIR /app/apps/nightwatch-core
CMD ["node", "dist/cli.js", "watch"]
