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
RUN mkdir -p /data/private-storage uploads && chown -R node:node /app /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server-build/server.cjs"]
