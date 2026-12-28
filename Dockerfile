FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY scripts/build-worker.mjs ./scripts/
COPY worker/ ./worker/
COPY lib/ ./lib/
COPY db/ ./db/
RUN npm run build:worker && npm prune --omit=dev --no-audit --no-fund

# Steel runs Chromium remotely. Keep the Playwright client, skip the browser
# download and its OS packages for request-billed deployments.
FROM node:22-bookworm-slim AS cloud
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    BROWSER_LOCAL_ENABLED=0
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/build/worker ./build/worker
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "build/worker/index.mjs"]

# The default build retains local Playwright support for a host with a display.
FROM cloud AS worker
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    BROWSER_PROFILE_DIRECTORY=/app/.local-browser-profiles
RUN node node_modules/playwright/cli.js install --with-deps chromium \
    && mkdir -p /app/.local-browser-profiles \
    && chown -R node:node /app/.local-browser-profiles /ms-playwright
USER node
