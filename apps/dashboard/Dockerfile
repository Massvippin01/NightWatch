FROM node:20-alpine
WORKDIR /app
RUN npm install -g pnpm@9.15.9

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/ packages/
COPY apps/dashboard/ apps/dashboard/

ARG NEXT_PUBLIC_PARACHUTE_HOSTED=false
ENV NEXT_PUBLIC_PARACHUTE_HOSTED=$NEXT_PUBLIC_PARACHUTE_HOSTED
RUN pnpm install --filter @parachute-dev/dashboard... --frozen-lockfile && \
    pnpm --filter @parachute-dev/dashboard... run build

WORKDIR /app/apps/dashboard
ENV PORT=3001
EXPOSE 3001
CMD ["pnpm", "start"]
