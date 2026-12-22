# Deploying Griffin

One host, one or two containers. Nothing at runtime depends on the infrastructure Griffin looks at —
that is the point.

```bash
docker compose -f deploy/compose.yaml up -d --build                     # the app: chat + agents
COMPOSE_PROFILES=tools docker compose -f deploy/compose.yaml up -d      # + infrastructure tools + sandbox
COMPOSE_PROFILES=tools,infra docker compose -f deploy/compose.yaml up -d # + its own vault and proxy
```

| service | holds | talks to |
|---|---|---|
| `app` | the model API key, SQLite, the owner token | the model provider, and the broker if there is one |
| `broker` (profile `tools`) | the vault token (age-encrypted) and the age identity; every credential is read per call | the vault on loopback, cluster APIs, emergency SSH paths, shell hosts, GitLab (clone/fetch/push of chat repos) |
| `sandbox` (profile `tools`) | nothing: no credentials, no kubeconfig; its own SSH key for the broker | the LAN and the internet through the host's NAT, not the host's loopback |

The app alone is a complete install. The agent has no shell tool; live operations go through the
broker's typed tools, and those only exist once `config/site.json` describes something.

Without Docker: `deploy/host/` runs Griffin under systemd as the owner's own Unix user (full Claude
Code with their ssh, kubectl and repos), with `griffin-update`, a self-updater that builds the new
commit beside the running one, waits for idle chats and rolls back on a failed health check. See
`deploy/host/README.md`.

## Prepare the host

```
/srv/griffin/
  data/         SQLite, cursor.api-key / anthropic.api-key (0600), tls/, owner.token
    status/     shared with the status page (owner.sha256, watchdog.key, hung.json, window.json)
  workspace/    agent workspaces, rules, knowledge git
  # only for the broker (profile "tools"):
  config/       site.json (from config/site.example.json), ssh_known_hosts
  vault/        OpenBao raft + state (state/machine.token.age, state/unseal.b64.age)
  keys/         identity.age  (the age identity that decrypts the vault token)
  sandbox/      keys/ (generated on first start) and root/ (the sandbox's persistent /root)
  xray/         optional egress proxy (see xray/README.md)
```

Only `data/` and `workspace/` are needed for the default install; compose defaults them to `./data`
and `./workspace` next to the compose file. With the `tools` profile, create `workspace/repos/_wt`
first and own it by `GRIFFIN_UID` — otherwise Docker creates the bind-mount paths as root and the
broker cannot clone into them:

```bash
mkdir -p /srv/griffin/workspace/repos/_wt && chown -R 1000:1000 /srv/griffin/workspace
```

## Repos and the sandbox

Each chat can pick a repo under `workspace/repos`; its first run gets its own worktree and branch
(`griffin/<id>`). The app has no git credentials: `git_clone` / `git_fetch` / `git_push` run in the
broker with the vault's `gitlab__token` against `gitlab.url` from the site config, and push only a
chat's own branch, never `--force`. The `sandbox` service is `debug_exec`'s default host — a
throwaway shell for builds, tests and scratch commands that sees the worktrees at the same path.

Copy `deploy/env.example` to `deploy/.env` and set the paths, port and public URL. `.env` is never in
git. Then:

```bash
docker compose -f deploy/compose.yaml up -d --build
```

## Offline npm cache

By default the image installs packages from the npm registry. If the build host cannot reach it
reliably, prepare a cache on a machine that can, with the same npm version as the `node:24` image;
the build uses it offline whenever it is present:

```bash
rm -rf .build && mkdir -p .build/src && cp package.json package-lock.json .build/src/
for w in packages/timeline apps/server apps/broker apps/web apps/status; do mkdir -p .build/src/$w && cp $w/package.json .build/src/$w/; done
(cd .build/src && npx -y npm@11.19.0 ci --cache ../npm-cache --ignore-scripts) && rm -rf .build/src
```

Rebuild the cache whenever `package-lock.json` changes, and ship `.build/npm-cache` with the source.

## Before you recreate the app

A restart marks any active run as failed, so gate on it in the same command:

```bash
curl -s 127.0.0.1:${GRIFFIN_PORT:-3100}/healthz   # activeRuns must be 0
```

## Status page

`apps/status` is a small container of its own (`status` in compose, `griffin-status` from the
installer) that is up when Griffin is not. It asks `/healthz` every 10 s and shows one page: the state
and its reason for everyone (working, updating to version X, restarting, not answering since…, slow,
disk full, just rebooted, the last 24 hours, incidents), and for the owner (owner token) the server's
numbers, versions, the update state and why an install waits, chats a restart left waiting, leftover
processes and the update log (secrets, addresses and identities masked).

- It shares `<data>/status` with the app: the app writes `owner.sha256` (the sign-in works while the app
  is down; resetting the token signs status pages out) and `watchdog.key` (the bearer for the app's
  `/api/internal/watchdog*`, never in a URL). It writes `history.json`, `hung.json` (no answer for
  `STATUS_HUNG_MIN`, default 5 minutes) and `window.json` (the daytime update window) there.
- Through the watchdog it asks the app to continue chats a restart left waiting for 10 minutes
  (`STATUS_RESUME_AFTER_MIN`) and to end orphaned processes older than 10 minutes
  (`STATUS_REAP_AFTER_MIN`; only in a container, only processes whose parent died). The app decides and
  acts; the sidecar has no Docker socket and kills nothing itself.
- Daytime update window: open when no run is working, no browser has used Griffin for
  `STATUS_WINDOW_IDLE_MIN` (10) minutes, the load per CPU is under `STATUS_WINDOW_MAX_LOAD` (1; 0 = no
  check) and no disk is full. `STATUS_WINDOW=off` turns it off.
- `docs/install.sh` runs it behind Caddy at `/_status/`, makes it Caddy's answer to a page load when the
  app is down or gives no answer in 20 s, sets `GRIFFIN_STATUS_URL` (the web links to it after 20 s
  without the server) and adds `griffin-watch.timer`: every minute it restarts a hung app, finishes an
  update that waited for chats (forced after `GRIFFIN_WAIT_IDLE_MAX`, default 2 h) and, with nightly
  updates on, takes a new release in the daytime window. `GRIFFIN_STATUS=off` leaves all of it out.
- With compose, create `data/status` owned by `GRIFFIN_UID` before the first start, and point a proxy
  route `/_status/` at port 3199 if you want it public.

## Login

The owner token is created on first start at `$GRIFFIN_DATA/owner.token`, mode 0600. Read it on the
host; never paste it into a chat. `POST /api/auth/revoke-all` ends every session.

## Backups

`scripts/backup-knowledge.sh` packs the knowledge git and a consistent SQLite copy. The host that runs
Griffin also holds its vault and its knowledge — one failure domain — so copy the archives off it.
