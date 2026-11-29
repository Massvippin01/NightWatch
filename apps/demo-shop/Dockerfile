FROM node:20-alpine
WORKDIR /app
RUN npm install -g pnpm@9.15.9

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/ packages/
COPY apps/demo-shop/ apps/demo-shop/

RUN pnpm install --filter @parachute-dev/demo-shop... --frozen-lockfile && \
    pnpm --filter @parachute-dev/demo-shop... run build

WORKDIR /app/apps/demo-shop
ENV PORT=3000
EXPOSE 3000
CMD ["pnpm", "start"]
