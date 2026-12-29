# Griffin extension store (docs/plugins.md). Build from the repo root:
#   docker build -f apps/store/Dockerfile -t griffin-store .
FROM node:24-alpine
# git: a submission is fetched at its commit to be read and scanned.
RUN apk add --no-cache git
WORKDIR /app
COPY apps/store/package.json apps/store/
RUN cd apps/store && npm install --omit=dev --no-audit --no-fund
COPY apps/store/src apps/store/src
# The store reads an extension exactly as an install does.
COPY apps/server/src/extensions apps/server/src/extensions
RUN mkdir -p /data && chown node:node /data
USER node
ENV PORT=3400 STORE_DATA=/data
EXPOSE 3400
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3400/healthz || exit 1
CMD ["node", "apps/store/src/index.mjs"]
