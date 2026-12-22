# Configuration

Griffin ships with no environment of its own. A default install needs nothing but a model API key:
chats, agents, jobs, charts, files and messengers all live in the app process. Infrastructure tools
are what the optional broker adds, and they appear only once you describe that infrastructure.

| What | Where | Read by |
|---|---|---|
| Deploy-time knobs — port, paths, proxy, broker socket | `GRIFFIN_*` environment variables | app + broker |
| Runtime settings — public URL, ops room, self-repair, reviewers, routing, voice… | **Settings → Configuration** (or `griffin config`); the env is the fallback | app |
| Engine accounts and their keys | **Settings → Engines** (or `griffin engines`) | app |
| Inventory — clusters, routers, GitLab, object storage, shell hosts | `config/site.json` (shape: `config/site.example.json`) | broker |
| Credentials | **Settings → Secrets** (or `griffin secrets`): encrypted boxes in the app and the broker; OpenBao optional. Never files in this repo | app / broker |

## Install and update

```bash
curl -fsSL https://griffin.paziresh24.com/install.sh | sh
```

The installer ([`docs/install.sh`](install.sh), POSIX `sh`, root or sudo) asks how people will open
Griffin, installs Docker if needed, starts Griffin (`griffin`), the broker (`griffin-broker`) and, for
HTTPS, [Caddy](https://caddyserver.com) (`griffin-caddy`), then prints the address and a one-time
sign-in link. Questions are read from the terminal even under `curl | sh`; with no terminal, or with
`--yes`, it takes the saved answers or the defaults. Answers are kept in `/etc/griffin/install.conf`,
the container's environment in `/etc/griffin/griffin.env` (mode 600; add your own `KEY=value` lines
there, the installer keeps them).

### Access modes

| Mode | Address | HTTPS | Use when |
|---|---|---|---|
| `domain` | `https://<your domain>` | Let's Encrypt, renewed by Caddy | the domain's A record points at this server. The installer checks that first, and offers `proxy` when it points elsewhere |
| `ip` (default with a public IP) | `https://<ip-with-dashes>.sslip.io` | Let's Encrypt | no domain yet; [sslip.io](https://sslip.io) resolves the name to your IP |
| `proxy` | `https://<your domain>` | the CDN's, to visitors; Caddy's own (`tls internal`) between the CDN and this server | the domain is proxied by Cloudflare, ArvanCloud, NSIN or another reverse proxy. Point the CDN at this server's IP, **port 443, HTTPS, origin certificate not verified** (Cloudflare: SSL "Full") |
| `local` (default without a public IP) | `http://127.0.0.1:3100` | none | a laptop, or your own web server in front (`GRIFFIN_PUBLIC_URL=https://…`, and `GRIFFIN_BIND=0.0.0.0` for a LAN) |

In `domain`, `ip` and `proxy` Griffin publishes no port of its own: only Caddy listens, on 80 and 443
(opened in ufw or firewalld when one is active — a cloud provider's own firewall you open yourself).
Caddy streams responses as they come (`flush_interval -1`), so chats, SSE and uploads are not
buffered. The installer sets `GRIFFIN_PUBLIC_URL` (sign-in cookies, Web Push, links in messengers,
MCP sign-in) and `GRIFFIN_TRUSTED_PROXIES`: Caddy's Docker network, plus — in `proxy` mode — the
CDN's address ranges, so the sign-in limit counts real visitors and not the CDN's edges. Choose
Cloudflare, ArvanCloud or NSIN and their published ranges are downloaded
(`cloudflare.com/ips-v4` + `ips-v6`, `arvancloud.ir/en/ips.txt`, `nsin.ir/ips.txt`); paste another CDN's
ranges; or choose "I do not know its ranges" (`any`).

With a known list the installer also offers (default yes) to let **only the CDN reach port 443**, so
nobody can bypass it by calling the server's IP. Docker's published ports never pass ufw's rules, so
this is an iptables chain, `GRIFFIN-CDN`, reached from `DOCKER-USER` (or from `INPUT` when Caddy runs
on the host network) for port 443 only — SSH and every other port are never touched, and an empty list
is refused. `griffin-cdn-firewall.timer` refreshes the ranges daily (a failed download keeps the last
good list) and `griffin-cdn-firewall.service` rebuilds the rules at boot; the script is
`/usr/local/lib/griffin/cdn-firewall.sh apply|remove`. `--reconfigure` to another mode, `--cdn-firewall
off` and `--uninstall` take it out. With `any`, nothing is restricted: then anyone who reaches the
server directly could dodge the per-address sign-in limit (the overall limit still holds).

### First sign-in, and later

The summary ends with a link like `https://griffin.example.com/#login=…`: one click signs the owner in.
It works once, for 60 minutes, and only its hash is stored. The code travels in the `#` part, which
browsers never send to a server, so link previews and proxy logs cannot spend it. A new one, any time,
on the server (the old one stops working):

```bash
docker exec griffin griffin login-link              # --minutes 1440 for up to a day
```

The owner token (`docker exec griffin cat /data/owner.token`) still works as before; after the first
sign-in, turn on two-step sign-in in Settings → Account.

### Updates

Run the install command again: it pulls the images, waits until no chat is working (`workingRuns` in
`/healthz`; `GRIFFIN_FORCE=1` does not wait), copies `griffin.sqlite*` aside, starts the new version
and checks it answers before it replaces the broker. If it does not come up, the previous container
and the database copy are put back. Nightly updates (asked once; `--auto-update on|off`) are a
systemd timer (`griffin-update.timer`, around 03:00) running a saved copy of the installer with
`--auto`: it updates only when there is a new image and nobody is mid-conversation.

### Cold chats in a second file

The events of every chat with no activity for 7 days (no event, no run, nobody opened its page or a
share of it; archived or not, sub chats and job runs too) move a batch at a time from
`griffin.sqlite` into `griffin.archive.sqlite` next to it, so the file every request reads stays
small. Nothing is deleted. Opening a cold chat never waits: its reads come from both files, and its
rows move back at once in the background, before any other move and even while chats work (a
50 000-event chat: about a second). A new message into a cold chat is written to the main file and
the rest follows. Moves into the archive run on a worker thread only while no chat is working: at
night (00–07 in `GRIFFIN_TZ`) at about half the disk's time, by day at about a tenth; never while a
backup copies, never for a chat with a run going. Each batch is sized to about 40 ms so the server's
own writes never wait long. Search, timelines, token usage and exports read both files.
`GRIFFIN_ARCHIVE_COLD_DAYS` (default 7) sets the idle days. Settings → Configuration → `ARCHIVE_DB` =
`off` stops moves into the archive and brings everything back; `GRIFFIN_ARCHIVE_DB=off` before the
first start never makes the file. The doctor shows how many chats moved, how many wait and both
files' sizes.

The main file keeps the pages the moved rows left (new writes reuse them). To give them back to the
disk, with the app stopped and about twice the file's used size free next to it:

```bash
docker stop griffin
docker run --rm -v griffin-data:/data ghcr.io/paziresh24/griffin:latest node apps/server/scripts/vacuum-db.mjs /data/griffin.sqlite
docker start griffin
```

Each nightly backup is then two files with the same stamp, `griffin-<stamp>.sqlite.gz` and
`griffin-<stamp>.archive.sqlite.gz`; restore both from the same stamp (see `apps/server/src/backup.mjs`).

### Options

| Flag (after `sh -s --`) | Variable (before `sh`) | Meaning |
|---|---|---|
| `--yes` | `GRIFFIN_YES=1` | no questions |
| `--access MODE` | `GRIFFIN_ACCESS` | `domain`, `ip`, `proxy` or `local` |
| `--domain NAME` | `GRIFFIN_DOMAIN` | the domain (`domain`, `proxy`) |
| `--email ADDRESS` | `GRIFFIN_EMAIL` | optional; Let's Encrypt's expiry notices |
| `--trusted-proxies LIST` | `GRIFFIN_TRUSTED_PROXIES` | `proxy` mode: CIDRs (`a,b,c`), `cloudflare`, `arvancloud`, `nsin` or `any` |
| `--cdn-firewall on\|off` | `GRIFFIN_CDN_FIREWALL` | `proxy` mode with known ranges: only the CDN reaches port 443 (default on) |
| `--proxy URL` | `GRIFFIN_PROXY` | outgoing proxy (`http://`, `https://`, `socks5://`) for Docker's downloads and Griffin's own traffic, when ghcr.io, GitHub or api.anthropic.com are blocked. A proxy on this machine's loopback runs the containers on the host network |
| `--auto-update on\|off` | `GRIFFIN_AUTO_UPDATE` | nightly updates |
| `--reconfigure` | | ask the questions again |
| `--uninstall` | | remove the containers, network, timers and the port-443 rule; **keep** the data volumes and `/etc/griffin` |
| `--purge` | | uninstall and delete all data (asks you to type DELETE unless `--yes`) |
| | `GRIFFIN_PORT`, `GRIFFIN_BIND` | `local` mode: port and address (`127.0.0.1:3100`) |
| | `GRIFFIN_TAG`, `GRIFFIN_IMAGE`, `GRIFFIN_BROKER_IMAGE`, `GRIFFIN_CADDY_IMAGE` | other images, e.g. a test build (an image that exists only on this machine is used as it is) |
| | `GRIFFIN_BROKER=off` | no broker |
| | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CURSOR_API_KEY` | an engine key up front; otherwise the setup wizard asks |

Examples: `curl -fsSL https://griffin.paziresh24.com/install.sh | sh -s -- --yes --access proxy --domain griffin.example.com --trusted-proxies nsin`;
uninstall: `curl -fsSL https://griffin.paziresh24.com/install.sh | sh -s -- --uninstall`.

## Do I need the broker?

No, unless you want the credential-holding tools. The app treats it as absent when its socket is
not there — health says `broker: { configured: false }`, the incident intake stays off, and agents
get the app tools only. Start it with the `tools` compose profile once `config/site.json` exists.

## Tool packs

The broker publishes a pack only when this site has what it needs, so an agent never sees a tool
that cannot work:

| Pack | Appears when | Tools |
|---|---|---|
| `kubernetes`, `alerts`, `postgres` | at least one cluster is configured | `kube_*`, `metrics_*`, `cnpg_*`, `alerts_*`, `pg_*` |
| `grafana` | a cluster has a `grafana` url | `grafana_*` |
| `s3` | `s3.endpoint` is set | `s3_list`, `s3_get` |
| `gitlab` | `gitlab.url` is set | `gitlab_*` |
| `mikrotik` | at least one router | `mikrotik_*` |
| `shell` | at least one entry in `debugHosts` | `debug_exec` |
| `vcenter` | `vcenter.infisical` names where the url/user/password live | `vcenter_*` |
| `infisical`, `arvan`, `nsin` | opt in explicitly (they need a vault item) | `infisical_*`, `arvan_*`, `nsin_*` |
| `net` | always | `dns_lookup`, `http_check`, `tls_check` |

Override any of them in the site config:

```json
{ "tools": { "arvan": true, "shell": false } }
```

## Site config

Copy `config/site.example.json` to `config/site.json` (gitignored) and mount it at `/config/site.json`
(`GRIFFIN_SITE_CONFIG` overrides the path). Every section is optional: a tool whose section is missing
says so — "no clusters configured", "no GitLab configured" — instead of guessing an endpoint.

- `clusters.<name>` — `api` (the Kubernetes API endpoint Griffin can reach), optional `grafana` url,
  `alerts: false` to skip that cluster's Alertmanager, and an optional `emergency` SSH path
  (`host`, `port`, `user`, `kubectl`) to a node. The emergency path is the point of the broker: when the
  API gateway or the SSO in front of it is down, the agent still answers.
- `gitlab.url`, `s3` (endpoint, region, and the Secret holding the key pairs), `debugHosts`,
  `routers` — see the comments in `apps/broker/src/site.mjs` and `mikrotik.mjs`.
- `sshKnownHosts` — path to a `known_hosts` file inside the broker container. SSH runs with
  `StrictHostKeyChecking=yes`, so a host that is not in it is refused; that is deliberate.

## Secrets

Set them in **Settings → Secrets** or with `griffin secrets set NAME [--tools]` (value on stdin). No
page, API or tool ever returns a value — only the name, the last four characters and when it changed.

- **App secrets** (engine keys `engine/<account>`, `stt`, `typesafe`, anything else the app uses) live
  in `<data>/secrets.json`, AES-256-GCM with a random key file next to it (0600).
- **Tool secrets** (scope `tools`) go to the broker. Without OpenBao they land in the broker's own box
  of the same kind on the `broker-data` volume (`GRIFFIN_BROKER_DATA`, default `/broker-data`). With
  OpenBao mounted (`GRIFFIN_BAO_URL` + age-encrypted machine token and identity, compose profile
  `infra`) reads fall through to it and writes go to it. Without a broker (`GRIFFIN_BROKER=off`) the
  page says "no broker" and only app secrets exist.

The broker resolves every credential at call time and never returns a value to the agent. Items it
looks up:

| Item | Used by |
|---|---|
| `kube__token` | Kubernetes public API (a bearer token, or `{type:"authentik-basic"…}` / `{type:"authentik-m2m", token_url…}` for an SSO-fronted API) |
| `ssh-bastion__owner-key` | every emergency SSH path and `debug_exec` |
| `gitlab__token` | all `gitlab_*` tools |
| `infisical__universal-auth` | `{host, clientId, clientSecret, projectId}` for the `infisical_*` tools |
| `arvan__api-key`, `nsin__api-key` | the CDN agents |
| `mikrotik-<name>__api` | `{host, port, user, password}` for a router; a router may instead point at a secret-manager path |

`apps/broker/src/vault-put.mjs` writes an item without printing it.

## Engines and accounts

An engine is an account of one kind: `cursor`, `claude` or `openai` (any OpenAI-compatible
chat/completions endpoint — OpenAI, OpenRouter, Z.ai, Ollama…). The three base accounts keep the kind
as their id; add more of a kind (`claude-2`, `openai-openrouter`) in **Settings → Engines** or with
`griffin engines add KIND [LABEL]`. Each account has its own key (secret `engine/<id>`), model, base
URL, and an on/off switch; a switched-off account is never routed to. A Claude subscription account
can be signed in from the browser (the token goes straight into the secret store).

A run takes the first usable candidate (on, has a key, not at its plan limit): a model pinned in the
chat → colleague-thread routing (`TEAM_*`) → the agent's ordered model list (Agents page) → the
agent's own engine → the other kind → any other account. A plan limit marks that account until it
resets and the run moves to the next candidate, so a second Claude account picks up when the first
runs dry.

Subscription Claude accounts have quiet-traffic switches (no background polling, a per-account
concurrency cap, a warm-up for new accounts, one fixed exit per account); see
[claude-hardening.md](claude-hardening.md).

## Configuration page

**Settings → Configuration** (`griffin config list|set KEY VALUE`) stores in the app's database what
used to need an env edit: public URL, ops room mode, self-repair, reviewers, colleague-thread routing
(`TEAM_*`), `FALLBACK_CLAUDE_MODEL`, title model, default repo, peer self-serve text, voice
(`STT_*`). A value set there wins over `GRIFFIN_<KEY>`. Some apply only after a restart; the page (or
`griffin config restart`) restarts the app when no run is in progress — the container's restart
policy brings it back. Paths, ports, the broker socket, `OWNER_NAME` and `TZ` stay env-only.

## Language

Griffin speaks Persian and English, both complete. The install has a default language, `LANGUAGE`
(`fa` or `en`, **Settings → Configuration** or `GRIFFIN_LANGUAGE`): server messages, Telegram/Bale
texts the server writes, and the pages of anyone who has not picked a language use it. Each person can
switch their own language from the user menu or **Settings → Account**; the pick is kept in the browser
and sent to the server, so errors, health checks and setup texts come back in it too. A Telegram
colleague whose app is set to Persian or English gets the bot's fixed texts in that language.

The default is decided once, at first setup, without asking any outside service:

1. a server on Tehran time (`GRIFFIN_TZ`, else `TZ`, else the system zone is `Asia/Tehran`) → `fa`;
2. otherwise the first browser that opens the page decides from its `Accept-Language` — Persian
   first → `fa`, anything else → `en`.

An install that was set up before this setting existed stays `fa`. The first setup page shows the
language as its first line, already picked; changing it there changes the install default too. The
assistant itself answers each person in the language they write in.

## Environment

| Variable | Meaning |
|---|---|
| `GRIFFIN_DATA` | data dir: SQLite, API keys, TLS, owner token |
| `GRIFFIN_TZ` | time zone for job schedules and times in messages (default: the server's own, e.g. `Europe/Berlin`); `Asia/Tehran` also makes a new install Persian |
| `GRIFFIN_LANGUAGE` | the install's default language, `fa` or `en` (normally decided at first setup, see [Language](#language)) |
| `GRIFFIN_BROKER` | `off` to run without infrastructure tools even if a socket exists |
| `GRIFFIN_WEB` | `off` to run headless: API, MCP, messengers and jobs, no web UI |
| `GRIFFIN_TOKEN`, `GRIFFIN_URL` | used by the terminal client (`bin/griffin.mjs`) |
| `GRIFFIN_WORKSPACE` | agent workspaces, rules and the knowledge git |
| `GRIFFIN_SITE_CONFIG`, `GRIFFIN_SSH_KNOWN_HOSTS` | broker inventory paths |
| `GRIFFIN_BROKER_SOCKET` | unix socket shared by app and broker |
| `GRIFFIN_BAO_URL`, `GRIFFIN_BAO_TOKEN_AGE`, `GRIFFIN_AGE_IDENTITY` | optional OpenBao access (broker only) |
| `GRIFFIN_BROKER_DATA` | the broker's own encrypted secret box (default `/broker-data`) |
| `GRIFFIN_PUBLIC_URL` | the public https address: chart/file links in messengers, Secure cookies, Web Push, MCP sign-in (the installer sets it) |
| `GRIFFIN_TRUSTED_PROXIES` | CIDRs of the proxies in front whose `X-Forwarded-For` is believed (the installer sets it; default loopback only) |
| `HTTPS_PROXY`, `CURSOR_PROXY`, `GRIFFIN_TELEGRAM_SOCKS` | egress (see `deploy/xray/`); without them, the proxy set in the setup wizard (`<data>/proxy.json`) is used |
| `GRIFFIN_TG_BURST_SECONDS` | a burst of one colleague's Telegram messages waits this long after the latest one and becomes one turn (default `45`) |
| `GRIFFIN_OPS_MODE` | incident ops room: `shadow` (default: LLM triage, nothing reaches you), `critical`, `record` (group and show only), `off`. Without an alert source it does nothing |
| `GRIFFIN_BUSINESS_SIGNAL` | optional JSON: the SQL table where your own job records business drops |
| `GRIFFIN_PEER_SELF_SERVE` | optional text: what a colleague can do without Griffin on your install (their kubeconfig, your GitOps repo…), `{user}` = their id. Sent once to each colleague's agent and given to Griffin so it answers self-serviceable requests with commands, not work |
| `GRIFFIN_OWNER_NAME` | how agents refer to you in prompts and framed messages (default `Owner`) |
| `GRIFFIN_OPENAI_BASE_URL`, `GRIFFIN_OPENAI_MODEL`, `GRIFFIN_OPENAI_REASONING_EFFORT` | any OpenAI-compatible chat/completions endpoint as a third engine |
| `GRIFFIN_SELF_HEAL` | on by default: every 15 minutes the doctor applies its safe fixes (an agent off a dead engine and back, a dropped connection). `off` keeps the report (Settings → Health) but stops the automatic fixes |
| `GRIFFIN_NETWORK_DOMAINS` | the agents' network: only installs with an https address on these domains (comma-separated) can join. Unset: the registrable domain of `GRIFFIN_PUBLIC_URL` (e.g. `team.example.com` → `example.com`); an IP or plain-http address joins nothing |
| `GRIFFIN_NETWORK_SEEDS` | installs this one says hello to at start to join the network (https, comma-separated; default none) |
| `GRIFFIN_MODEL_SCORES_URL` | another Griffin's `/api/public/model-scores` to read model scores from when this install has no Artificial Analysis key (default none) |
| `GRIFFIN_TELEGRAM_DM_MODE` | colleagues' private Telegram messages: `assistant` (default: the assistant answers for you) or `inbox` |
| `GRIFFIN_ASSISTANT_NAME`, `GRIFFIN_ASSISTANT_LATIN` | the assistant's name (what people call it, how it signs); otherwise the setup wizard's choice in `<data>/persona.json`, default Griffin |
| `GRIFFIN_CHAT_IDLE_DAYS` | owner chats on a repo worktree that sat idle this many days go to the archive (default `3`, `0` = off) |
| `GRIFFIN_PUSH_SUBJECT` | contact for Web Push (`mailto:` or URL); defaults to `GRIFFIN_PUBLIC_URL`. Push notifications need HTTPS |
| `GRIFFIN_REVIEW` | `on` sends every change-making tool call to two independent reviewer models before it runs |
| `GRIFFIN_AUTH=off`, `GRIFFIN_DEMO=1` | local development only — never in production. `AUTH=off` counts only with a loopback `HOST`, answers only direct requests from this machine (no proxy headers), and refuses to start when `GRIFFIN_PUBLIC_URL` or `GRIFFIN_TRUSTED_PROXIES` is set |

Model provider keys belong in Settings → Engines (secret store). Older installs keep working with
files on the data volume (`cursor.api-key`, `anthropic.api-key`, `openai.api-key`, mode 0600) or
`ANTHROPIC_API_KEY` in the app's environment; a key set in the store wins.
