FROM node:20-alpine
WORKDIR /app
RUN npm install -g pnpm@9.15.9

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/ packages/
COPY apps/dashboard/ apps/dashboard/

RUN pnpm install --filter dashboard... --frozen-lockfile && \
    pnpm --filter dashboard... run build

WORKDIR /app/apps/dashboard
ENV PORT=3001
EXPOSE 3001
CMD ["pnpm", "start"]
