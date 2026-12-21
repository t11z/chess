# syntax=docker/dockerfile:1

# ---- build: client (Vite) and server (esbuild bundle)
# Runs on the builder's own platform. The output is plain JS, CSS and WASM, so an arm64
# image needs no emulated npm ci or Vite build; only the small runtime stage is per platform.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY shared shared
COPY server server
COPY client client
RUN npm run build

# ---- runtime: plain Node, no node_modules needed (the server is one bundled file)
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=8787 \
    DATA_DIR=/data \
    STATIC_DIR=/app/public
WORKDIR /app
COPY --from=build /app/server/dist/server.js ./server.js
COPY --from=build /app/client/dist ./public
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8787/healthz >/dev/null || exit 1
CMD ["node", "server.js"]
