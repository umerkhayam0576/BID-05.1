# Refay Management web app: the built website and the server in one image.
# Build:  docker build -t refay-management .
# (docker-compose.yml builds and runs it together with the database and HTTPS; see docs/DEPLOY_WEBAPP.md)
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
# The PostgreSQL client tools (same major version as the database) so the app can make and check its own backups, and tar for the files.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl gnupg tar  && install -d /usr/share/keyrings  && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /usr/share/keyrings/pgdg.gpg  && echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] http://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list  && apt-get update && apt-get install -y --no-install-recommends postgresql-client-16  && rm -rf /var/lib/apt/lists/*
# The whole dependency set is kept on purpose: the operator commands (npm run db:verify, npm run platform:grant) run from this image.
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/server-build ./server-build
COPY server ./server
COPY scripts ./scripts
COPY database ./database
COPY tsconfig.json drizzle.config.ts ./
# Files people upload live on volumes (see docker-compose.yml), never in the image.
RUN mkdir -p /data/private-storage /data/exports /backups uploads && chown -R node:node /app /data /backups
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server-build/server.cjs"]
