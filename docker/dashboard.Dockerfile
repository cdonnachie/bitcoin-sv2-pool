FROM node:22-alpine

WORKDIR /app
# node:sqlite works but is labelled experimental; hide its warning from logs and commands.
ENV NODE_OPTIONS="--disable-warning=ExperimentalWarning"
# Dependencies first, so code changes reuse the cached install. The lockfile pins versions.
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY dashboard/server.js dashboard/history.js dashboard/sharelog.js dashboard/pool-api.js dashboard/payout.js dashboard/auth.js dashboard/reset-password.js dashboard/preflight.js ./
COPY dashboard/public ./public
# The Grafana dashboard is served to the browser so nobody needs the repository to
# import it. Copied from packaging/ rather than duplicated, so there is one copy.
COPY packaging/grafana/sv2-pool.json ./public/grafana/sv2-pool.json

EXPOSE 8080
CMD ["node", "server.js"]
