# Build stage: compile TypeScript (needs devDependencies for tsc).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Runtime stage: production dependencies only.
# glibc base (not alpine) so better-sqlite3's prebuilt native binary installs
# without a toolchain, even though the server itself only needs fastify+cheerio.
FROM node:22-slim

# HOST=0.0.0.0 is required: binding 127.0.0.1 inside a container is
# unreachable from the health check and the proxy. Render overrides PORT at
# runtime; this value is only the local `docker run` fallback.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=build /app/dist ./dist

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.js"]
