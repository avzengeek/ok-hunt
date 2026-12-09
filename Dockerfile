# One image runs the whole app: the Node API server, which also serves the
# built React web app. Built in two stages so the final image doesn't carry
# build tools (Vite, TypeScript) it doesn't need.

# ---------- Stage 1: build the web app ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
# Copy only package files first: Docker caches this layer, so `npm ci` reruns
# only when dependencies change, not on every code edit.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build -w apps/web

# ---------- Stage 2: the runtime image ----------
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
# Only the server's (and shared package's) runtime dependencies.
RUN npm ci --omit=dev --no-audit --no-fund -w apps/server -w packages/shared
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/server/src apps/server/src
COPY apps/server/migrations apps/server/migrations
COPY apps/server/tsconfig.json apps/server/
COPY --from=build /app/apps/web/dist apps/web/dist

# Folders for the Docker volumes; owned by the unprivileged "node" user.
RUN mkdir -p /data/tiles /data/photos && chown -R node:node /data
USER node

ENV HOST=0.0.0.0 \
    PORT=3000 \
    TILE_CACHE_DIR=/data/tiles \
    PHOTOS_DIR=/data/photos \
    WEB_DIST_DIR=/app/apps/web/dist
EXPOSE 3000

# tsx runs our TypeScript directly (no separate compile step to forget).
WORKDIR /app/apps/server
CMD ["node", "--import", "tsx", "src/index.ts"]
