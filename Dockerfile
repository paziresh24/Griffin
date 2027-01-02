# Two images from one tree: `app` (UI + agent runtime) and `broker` (credentials + typed tools).
# Packages come from the npm registry. A host that cannot reach it can ship a prepared
# .build/npm-cache next to the source (see deploy/README.md); it is used offline when present.

# Base images: Docker Hub by default; a build can pass mirrors (--build-arg NODE_SLIM=...).
ARG NODE_SLIM=node:24-bookworm-slim
ARG NODE_ALPINE=node:24-alpine
ARG GOLANG_IMAGE=golang:1.25-bookworm
# The previous app image, for the Qoder runtime when its host cannot be reached (fetch-qodercli.mjs).
# Default: an image without it, so the reuse is a no-op.
ARG PREV_APP=node:24-bookworm-slim
FROM ${PREV_APP} AS prev-app

# The Cursor SDK ships glibc native modules, so the app side uses Debian.
FROM ${NODE_SLIM} AS deps
WORKDIR /src
# .build* matches nothing on a normal checkout; package.json keeps the COPY valid either way.
COPY package.json package-lock.json .build* ./
COPY packages/timeline/package.json packages/timeline/
COPY apps/server/package.json apps/server/
COPY apps/broker/package.json apps/broker/
COPY apps/web/package.json apps/web/
COPY apps/status/package.json apps/status/
# The Qoder SDK's postinstall downloads qodercli with a 60s timeout, and from some build hosts that
# download stalls for hours. npm ci runs without it; the download is its own step, retried.
RUN if [ -d npm-cache ]; then QODER_SKIP_DOWNLOAD=1 npm ci --offline --cache npm-cache --no-audit --no-fund; \
    else QODER_SKIP_DOWNLOAD=1 npm ci --no-audit --no-fund; fi
COPY apps/server/scripts/fetch-qodercli.mjs /fetch-qodercli.mjs
# A build may pass an egress proxy here (fetch-qodercli.mjs) when its own line to that host stalls.
ARG EGRESS_PROXY=""
RUN --mount=type=bind,from=prev-app,target=/prev EGRESS_PROXY="$EGRESS_PROXY" QODER_PREVIOUS=/prev node /fetch-qodercli.mjs

FROM deps AS web
COPY packages packages
COPY apps/web apps/web
# A module's own screens (modules/<id>/web/) are part of the web bundle.
COPY modules modules
RUN npm run build --workspace apps/web

# Packages are downloaded once (deps); production modules are pruned without a second download.
FROM deps AS prod-deps
RUN npm prune --omit=dev --offline --no-audit --no-fund

FROM ${NODE_SLIM} AS rtk
ARG RTK_RETRY=
ARG RTK_BASE=
ENV RTK_BASE=$RTK_BASE
COPY apps/server/scripts/fetch-rtk.mjs /fetch-rtk.mjs
ENV NODE_USE_ENV_PROXY=1
RUN : "$RTK_RETRY" && mkdir /out && node /fetch-rtk.mjs /out

FROM ${NODE_SLIM} AS opencode
ARG OPENCODE_RETRY=
ARG OPENCODE_BASE=
ENV OPENCODE_BASE=$OPENCODE_BASE
COPY apps/server/scripts/fetch-opencode.mjs /fetch-opencode.mjs
ENV NODE_USE_ENV_PROXY=1
RUN : "$OPENCODE_RETRY" && mkdir /out && node /fetch-opencode.mjs /out

# The vendors' own programs for the subscription engines with transport "cli" (providers/codex-cli.mjs,
# providers/agy-acp.mjs): Codex's `codex app-server` and Google's `agy acp`. Best effort, pinned by checksum;
# an empty /out leaves the image without them and the engine says how to install the program.
FROM ${NODE_SLIM} AS codex
ARG CODEX_RETRY=
ARG CODEX_BASE=
ENV CODEX_BASE=$CODEX_BASE
COPY apps/server/scripts/fetch-codex.mjs /fetch-codex.mjs
ENV NODE_USE_ENV_PROXY=1
RUN : "$CODEX_RETRY" && mkdir /out && node /fetch-codex.mjs /out

FROM ${NODE_SLIM} AS agy
ARG AGY_RETRY=
ARG AGY_BASE=
ENV AGY_BASE=$AGY_BASE
COPY apps/server/scripts/fetch-agy.mjs /fetch-agy.mjs
ENV NODE_USE_ENV_PROXY=1
# The previous app image (prev-app): its agy is reused when it is the pinned version (fetch-agy.mjs).
RUN --mount=type=bind,from=prev-app,target=/prev : "$AGY_RETRY" && mkdir /out && AGY_PREVIOUS=/prev node /fetch-agy.mjs /out

# Gemini Web engine (apps/server/src/gemini-web.mjs): github.com/ntthanh2603/gemini-web-to-api (MIT), a Go server
# that exposes the signed-in gemini.google.com as OpenAI-shaped chat/image/video/music endpoints. Pinned to one
# commit, built here, best effort like the programs above: a failed build leaves /out empty and the Gemini Web
# engine says the program is missing. Retry one with --build-arg GEMINI_WEB_RETRY=<anything new>.
FROM ${GOLANG_IMAGE} AS geminiweb
ARG GEMINI_WEB_RETRY=
ARG GEMINI_WEB_COMMIT=9f4584c4027eeb057652300bf1f66fe5a896e45e
ARG EGRESS_PROXY=""
# The module download is the fragile part (2026-12-06: proxy.golang.org through the egress proxy died with TLS
# handshake timeouts): git goes through the proxy, the modules first directly over three mirrors, then through it.
ENV GOFLAGS=-mod=mod GOPROXY=https://proxy.golang.org,https://goproxy.cn,https://mirrors.aliyun.com/goproxy,direct
# PR #131 of the program (signed image download chain) is kept in this repo and applied on top of the pinned commit.
COPY apps/server/patches/gemini-web-download-chain.patch /patches/gemini-web-download-chain.patch
RUN : "$GEMINI_WEB_RETRY" && mkdir -p /out/opt/gemini-web-to-api \
  && { HTTPS_PROXY="$EGRESS_PROXY" HTTP_PROXY="$EGRESS_PROXY" git clone https://github.com/ntthanh2603/gemini-web-to-api.git /src \
       && cd /src && git checkout "$GEMINI_WEB_COMMIT" && git apply /patches/gemini-web-download-chain.patch \
       && for try in 1 2 3 4; do \
            if [ $((try % 2)) -eq 1 ]; then P=""; else P="$EGRESS_PROXY"; fi; \
            HTTPS_PROXY="$P" HTTP_PROXY="$P" go mod download && break; \
            [ "$try" = 4 ] && exit 1; sleep 5; \
          done \
       && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /out/opt/gemini-web-to-api/gemini-web-to-api ./cmd/server \
       && cp LICENSE /out/opt/gemini-web-to-api/LICENSE; } \
  || { echo "WARNING: gemini-web-to-api was not built; the Gemini Web engine will be unavailable"; rm -rf /out/opt/gemini-web-to-api; }

FROM ${NODE_SLIM} AS app
# git: per-chat worktrees and the repo_* file/git tools (apps/server/src/worktrees.mjs, repo-tools.mjs).
# openssh-client: config CLAUDE_HOST runs the owner's Claude Code on the host (providers/host-spawn.mjs).
# python3: scripts and tools the chats run in Bash (the node user has no other interpreter).
# ca-certificates: git/curl over HTTPS from the chats (--no-install-recommends drops it; without it "CAfile: none").
# chromium: the "Gemini Web 3" engine drives a real browser (apps/server/src/gemini-browser.mjs), through playwright-core from node_modules.
# adb: the person's phone plugged into their browser (phone-bridge.mjs) is an `adb connect 127.0.0.1:15555` here.
# tini: PID 1 that reaps orphans — node as PID 1 does not, and every `git fetch` leaves a detached
# `git gc/maintenance --auto` behind (2026-10-27: 8,160 zombie git filled the broker's pids limit on
# tabrizi, every spawn EAGAIN; 2-4k on every other install after two days).
# restic: the off-machine copy of each backup to the person's own S3 bucket (backup-offsite.mjs).
# APT_MIRROR: CI's runners crawl to deb.debian.org (2026-11-05: 6 KB/s from a runner, every build timed out when
# this layer missed the cache). Packages are signed, so a mirror cannot alter them; the image keeps the stock sources.
# curl, jq, dnsutils (dig), postgresql-client (psql): standard everyday CLI tools so Bash in the app
# container matches the sandbox basics instead of forcing chats to bounce files between two containers.
ARG APT_MIRROR=
RUN S=/etc/apt/sources.list.d/debian.sources && cp $S /tmp/debian.sources \
  && { [ -z "$APT_MIRROR" ] || sed -i "s#http://deb.debian.org#$APT_MIRROR#" $S; } \
  && apt-get -o Acquire::Retries=3 update \
  && apt-get -o Acquire::Retries=3 install -y --no-install-recommends ca-certificates git openssh-client python3 python3-httpx python3-socksio chromium adb tini restic curl jq dnsutils postgresql-client \
  && mv /tmp/debian.sources $S && rm -rf /var/lib/apt/lists/*
# gemini-web2api (MIT, one Python file; the "Gemini Web 2" engine): pinned commit, run with the python3 + python3-httpx above.
# A failed clone only leaves that engine unavailable, like the Go program's stage.
ARG GEMINI_WEB2API_COMMIT=2bb988bfcbb82a7fab5d2c99aa5560ff40d64f7e
ARG GEMINI_WEB2API_RETRY=
ARG EGRESS_PROXY=""
# Kept in this repo, applied on top of the pinned commit: the page XSRF token (a cookie alone gets HTTP 400) and a
# socks5 proxy that is really used (urllib silently ignored it).
COPY apps/server/patches/gemini-web2api-page-token-proxy.patch /patches/gemini-web2api-page-token-proxy.patch
# On top of that: the account's Gemini 4 models (Hydrogen/Neon/Carbon), selected by routing ids found through RPC otAQ7b.
COPY apps/server/patches/gemini-web2api-gemini4.patch /patches/gemini-web2api-gemini4.patch
RUN : "$GEMINI_WEB2API_RETRY" && { for try in 1 2 3; do \
      rm -rf /opt/gemini-web2api; \
      if [ $((try % 2)) -eq 1 ]; then P=""; else P="$EGRESS_PROXY"; fi; \
      HTTPS_PROXY="$P" HTTP_PROXY="$P" git clone -q https://github.com/Sophomoresty/gemini-web2api.git /opt/gemini-web2api && break; \
      [ "$try" = 3 ] && exit 1; sleep 5; \
    done \
    && cd /opt/gemini-web2api && git checkout -q "$GEMINI_WEB2API_COMMIT" && git apply /patches/gemini-web2api-page-token-proxy.patch && git apply /patches/gemini-web2api-gemini4.patch && rm -rf .git tests cloudflare gemini-cookie-sync-extension logo.png; } \
  || { echo "WARNING: gemini-web2api was not fetched; the Gemini Web 2 engine will be unavailable"; rm -rf /opt/gemini-web2api; }
# /usr/local/bin/rtk (and its licence); the folder is empty when the download failed.
COPY --from=rtk /out/ /usr/local/
COPY --from=opencode /out/ /usr/local/
COPY --from=codex /out/ /usr/local/
COPY --from=agy /out/ /usr/local/
COPY --from=geminiweb /out/ /
WORKDIR /app
COPY --from=prod-deps /src/package.json /src/package-lock.json ./
COPY --from=prod-deps /src/node_modules node_modules
# Workspace deps of apps/server may live under apps/server/node_modules (not hoisted).
COPY --from=prod-deps /src/apps/server/node_modules apps/server/node_modules
COPY packages/timeline/package.json packages/timeline/
# BUILD_COMMIT (optionally stamped at build time) is what /healthz reports; the [T] glob keeps it optional.
COPY apps/server/package.json apps/server/BUILD_COMMI[T] apps/server/CHANGELOG.jso[n] apps/server/
COPY packages/timeline/src packages/timeline/src
COPY apps/server/src apps/server/src
COPY apps/server/assets apps/server/assets
# The app's own skills (skills.mjs): copied into the Claude config's skills/ at start, read by every engine's `skill` tool.
COPY apps/server/skills apps/server/skills
# Scenario evals: docker exec griffin-app-1 node apps/server/scripts/eval.mjs
COPY apps/server/scripts apps/server/scripts
# Modules (modules/<id>/, docs/modules.md): loaded from /app/modules by the module host.
COPY modules modules
# Ready-made agent profiles: the CDN agents join by themselves when their tool pack is on (agents/import.mjs).
COPY examples/agents examples/agents
# modules/*/web/view.js is shared with the server and imports from here: t() (Persian fallback in node)
# and the MCP presets (tickets' setup prompt). test/docker-web-imports.test.mjs checks every such import is copied.
COPY apps/web/src/i18n.js apps/web/src/i18n.js
COPY apps/web/src/mcp.js apps/web/src/mcp.js
COPY apps/web/src/ui-flags.js apps/web/src/ui-flags.js
COPY apps/web/src/settings-catalog.js apps/web/src/settings-catalog.js
COPY apps/web/src/settings-features.js apps/web/src/settings-features.js
COPY apps/web/src/settings-map.js apps/web/src/settings-map.js
COPY --from=web /src/apps/web/dist apps/web/dist
# The terminal CLI (bin/griffin.mjs) as `griffin`: `docker exec griffin griffin login-link` mints a sign-in link.
COPY bin/griffin.mjs bin/griffin.mjs
RUN ln -s /app/bin/griffin.mjs /usr/local/bin/griffin
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3100 \
    HOME=/data/home \
    GRIFFIN_DATA=/data \
    GRIFFIN_WORKSPACE=/workspace \
    GRIFFIN_WEB_DIST=/app/apps/web/dist \
    GRIFFIN_BROKER_SOCKET=/run/griffin/broker.sock
# Named volumes inherit this ownership on first use, so `docker run -v griffin-data:/data` just works.
RUN mkdir -p /run/griffin /data /workspace && chown node:node /run/griffin /data /workspace
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "const h=process.env.HOST;fetch('http://'+(h&&h!=='0.0.0.0'&&h!=='::'?h:'127.0.0.1')+':'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/server/src/index.mjs"]

# The status sidecar (apps/status): a page that is up when the app is not (down, hung, updating).
# Standard library only, so no npm step and nothing in common with the app's layers.
FROM ${NODE_ALPINE} AS status
WORKDIR /app
COPY apps/status/package.json apps/status/package.json
COPY apps/status/src apps/status/src
ENV NODE_ENV=production \
    STATUS_PORT=3199 \
    STATUS_DATA=/data
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3199
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.STATUS_PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/status/src/server.mjs"]

FROM ${NODE_ALPINE} AS broker
# python3 + the two crypto libs are for the vendored Winbox client (apps/broker/vendor/winbox),
# used for routers whose RouterOS API is off: their console is reached over Winbox itself.
# git: clone/fetch/push of the repos chats work on (apps/broker/src/repos.mjs).
# tini: reaps the orphaned git children (see the app stage).
RUN apk add --no-cache age openssh-client python3 py3-pycryptodome py3-ecdsa git tini
WORKDIR /app
COPY apps/broker/src apps/broker/src
COPY apps/broker/vendor apps/broker/vendor
COPY apps/broker/package.json apps/broker/package.json
ENV NODE_ENV=production \
    GRIFFIN_BROKER_SOCKET=/run/griffin/broker.sock \
    GRIFFIN_SITE_CONFIG=/config/site.json \
    GRIFFIN_SSH_KNOWN_HOSTS=/config/ssh_known_hosts
RUN mkdir -p /run/griffin /broker-data && chown node:node /run/griffin /broker-data
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "const p=process.env.GRIFFIN_BROKER_SOCKET;require('http').get({socketPath:p,path:'/healthz'},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "apps/broker/src/server.mjs"]
