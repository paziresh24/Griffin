<p align="center">
  <a href="https://griffin.paziresh24.com/"><img src="docs/media/griffin-mark.svg" width="84" alt="Griffin logo"></a>
</p>

<h1 align="center">Griffin</h1>

<p align="center"><b>Your own team of AI agents, on your own server.</b><br>
A self-hosted platform for a small team of AI agents: bring the model you already pay for, talk to them
from the web, Telegram, Bale or Claude Code, and keep the final say on risky actions with one-tap approvals.</p>

<p align="center">
  <a href="https://github.com/paziresh24/Griffin/actions/workflows/ci.yml"><img src="https://github.com/paziresh24/Griffin/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Elastic%202.0-f0913f" alt="License: Elastic License 2.0"></a>
  <a href="https://github.com/paziresh24/Griffin/pkgs/container/griffin"><img src="https://img.shields.io/badge/image-ghcr.io%2Fpaziresh24%2Fgriffin%3Alatest-2dd4bf?logo=docker&logoColor=white" alt="Container image: ghcr.io/paziresh24/griffin:latest"></a>
  <a href="https://github.com/paziresh24/Griffin/releases"><img src="https://img.shields.io/github/v/release/paziresh24/Griffin?color=34d399" alt="Latest release"></a>
  <a href="https://github.com/paziresh24/Griffin/stargazers"><img src="https://img.shields.io/github/stars/paziresh24/Griffin?style=flat&color=f0913f" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="https://griffin.paziresh24.com/">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="https://griffin.paziresh24.com/guides/">Guides</a> ·
  <a href="https://griffin.paziresh24.com/fa/">فارسی</a>
</p>

<p align="center">
  <img src="docs/media/shots/en-chat.webp" width="900" alt="Griffin's web panel: the assistant answers with a table of what it can do, after checking its saved notes and scheduled jobs">
  <br><sub>The real UI, running in demo mode (<code>GRIFFIN_DEMO=1</code>) with sample data.</sub>
</p>

## What Griffin is

Griffin runs a small team of AI agents on a machine you control. You decide what each agent is, which
tools it may touch and who may ask it; the agents answer from typed tools instead of from the model's
memory. Use it as a personal assistant on Telegram, a research or writing helper, an assistant your
colleagues can message, an MCP backend for Claude Code, or an operations agent wired to your own systems.

- **Any engine.** Claude (subscription sign-in or API key), ChatGPT/Codex, Cursor, Antigravity,
  OpenRouter, a local Ollama or any OpenAI-compatible API. Add several accounts and work moves on when
  one hits its limit.
- **Meets you where you are.** Web panel (installable on a phone), Telegram and Bale bots, an assistant
  on your own Telegram account, MCP for Claude Code and Cursor, a terminal client and an HTTP API.
- **You stay in charge.** Irreversible actions in runs you did not start stop and ask, with buttons in the
  panel or Telegram. Credentials live in a separate broker process, never in the model's prompt.
- **Yours to run.** `Node 24` · `SQLite` · Docker volumes on your server · no SaaS control plane · free to
  self-host under the [Elastic License 2.0](#license).

<!-- The Quick start section is maintained together with the installer (docs/install.sh). -->
## Quick start

**On a Linux server**, one command, nothing else to type afterwards:

```bash
curl -fsSL https://griffin.paziresh24.com/install.sh | sh
```

It asks how people will open Griffin (your own domain, no domain yet with a free
`https://<your-ip>.sslip.io` name, a domain behind a CDN such as Cloudflare, ArvanCloud or NSIN, or
only this computer), installs Docker if it is missing, puts Griffin behind HTTPS with a free Let's
Encrypt certificate that renews itself, and ends with the address and a **one-click sign-in link**.
Run the same line again to update: your answers are kept, the database is copied aside first, and a
version that does not come up healthy is rolled back together with its database. Nightly updates are
offered and only run while nobody is using Griffin. `… | sh -s -- --uninstall` removes Griffin and
keeps your data. Every option and access mode is in
[Install and update](docs/configuration.md#install-and-update).

**With Docker you already have:**

```bash
docker run -d --name griffin --restart unless-stopped -p 3100:3100 \
  -v griffin-data:/data -v griffin-workspace:/workspace ghcr.io/paziresh24/griffin:latest
docker exec griffin griffin login-link      # a one-time sign-in link (or: docker exec griffin cat /data/owner.token)
```

**From source:**

```bash
git clone https://github.com/paziresh24/Griffin.git griffin && cd griffin
npm ci && npm run build
mkdir -p data workspace
GRIFFIN_DATA=./data GRIFFIN_WORKSPACE=./workspace PORT=3100 node apps/server/src/index.mjs
```

Open the link (from source: `http://127.0.0.1:3100` with the token in `data/owner.token`), and the **setup wizard**
walks you through the rest: connect an engine (each one is tested with a real call, and a failure says
why in plain words), name your assistant, choose personal or team mode, and optionally connect Telegram
or Bale. Behind a firewall or in a blocked region, set an outgoing proxy in the wizard or with
`--proxy http://host:port` on the installer.

**No key yet?** `GRIFFIN_DEMO=1 GRIFFIN_AUTH=off …` replaces the model with a scripted stand-in so you
can look around. Every screenshot in this README comes from that demo.

## Features

| | |
|---|---|
| **Agents that delegate** | Agents are rows in a table, not code: an id, a job, instructions, an engine and a list of tools. `delegate` hands a subtask to another agent and reports back when it lands, so your chat stays free. |
| **Permissions per caller** | Decide who may call each agent and which of its tools they get: you, another agent, a scheduled job, a colleague on a messenger, or an MCP client. Enforced where tools are handed to the model, not in prompt text. |
| **One-tap approvals** | Destructive SQL or shell, a `git push`, a CDN change: in a run you did not start, these stop and ask you. Unattended runs refuse instead of guessing. Every answer is recorded. |
| **Secrets out of the prompt** | A separate broker process holds credentials (AES-256-GCM at rest, or OpenBao/Infisical) and exposes typed tools over a unix socket. The model process has no shell and no infrastructure credentials. |
| **Telegram and Bale** | Bots, plus an assistant on your own Telegram account that opens a thread only for real work. An inbox mode sends nothing without you. |
| **Scheduled jobs** | A prompt plus a trigger (schedule, button or webhook) plus a delivery target. Each run gets its own chat, so a misbehaving job leaves the same trace a person's chat would. |
| **Charts, tables and files** | Vega-Lite charts drawn from real rows; images, video, PDF, Markdown and CSV inline. The same chart goes to a messenger as an image. |
| **MCP both ways** | Griffin is an MCP server for Claude Code, Cursor and others, and an MCP client for your own servers. |
| **Team accounts** | Team mode adds members with personal tokens, passkeys and two-step sign-in. Each member gets their own assistant name, notes and messenger bot. |
| **Checks and repairs itself** | The health page gives every engine a real call and checks agents, stuck runs, messengers and disk, each with a one-click fix. Every 15 minutes it repairs what is safe (`GRIFFIN_SELF_HEAL=off` to stop); `node bin/griffin.mjs doctor` prints the same report. |

Also included: a sandboxed browser with saved logins, web search for every engine, voice input, token
usage per chat, scheduled backups, and a simulation mode that runs a whole delegation tree while
recording side effects instead of executing them.

<table>
  <tr>
    <td width="50%"><img src="docs/media/shots/en-approve.webp" alt="A question card in a chat: who should the weekly summary go to, with two suggested answers"></td>
    <td width="50%"><img src="docs/media/shots/en-chart.webp" alt="A line chart of activity over 24 hours drawn by the agent inside the chat, labelled as demo data"></td>
  </tr>
  <tr>
    <td><sub>It asks before it acts. The same card arrives as buttons in Telegram.</sub></td>
    <td><sub>Charts come from the actual rows, with a table view and a download.</sub></td>
  </tr>
</table>

## Make an agent

**Agents → New agent**: an id, a name, one line about its job, and its instructions. Switch on the tools
it may use, and say who may call it and which of its tools each caller gets. Nothing about agents
requires a deploy. [`docs/agents.md`](docs/agents.md) explains the model;
[`examples/agents/`](examples/agents) has profiles to import (a personal assistant, a writer, a
read-only researcher, and, if you run servers, a platform agent and two CDN agents).

## Use it as an MCP server

Claude Code, Claude Desktop, Cursor or any other MCP client can hand Griffin a task and follow it to the
end (`griffin_send`, `griffin_wait`, `griffin_reply`, `griffin_cancel`, `griffin_tasks`,
`griffin_limits`). Each client gets its own scoped token from **#/peers**.

```bash
claude mcp add --transport http griffin https://griffin.example.com/mcp --header "Authorization: Bearer grf_…"
```

For stdio-only clients, `bin/griffin-mcp.mjs` bridges stdio to the same endpoint with no `npm install`:

```json
{ "mcpServers": { "griffin": { "command": "node", "args": ["/path/to/griffin/bin/griffin-mcp.mjs"],
  "env": { "GRIFFIN_URL": "https://griffin.example.com", "GRIFFIN_TOKEN": "grf_…" } } } }
```

Prefer the terminal? `node bin/griffin.mjs "summarise what I asked you this week"` streams an answer;
see [docs/interfaces.md](docs/interfaces.md) for the CLI, the HTTP API and headless mode.

## How it fits together

```
browser · Telegram · Bale · MCP client · CLI
            │
     ┌──────▼─────────────────────────┐
     │ app     chats, agents, jobs,   │  holds the model key
     │         charts, files, MCP     │  no infrastructure credentials, no shell
     └──────┬─────────────────────────┘
            │ unix socket · typed JSON tools     (optional)
     ┌──────▼─────────────────────────┐
     │ broker  kube · metrics · pg    │  holds every credential
     │         s3 · gitlab · routers  │  guards enforced in code
     └────────────────────────────────┘
```

The process running the model holds no credential and has no shell; the process that holds them exposes
only named tools with schemas. More in [docs/architecture.md](docs/architecture.md).

**Connecting your own systems is optional.** Describe them in `config/site.json` (shape in
[`config/site.example.json`](config/site.example.json)), put the credentials in a vault
([docs/configuration.md](docs/configuration.md) lists the item names), re-run the installer, and switch
the new tools on for the agent that should have them. Tool packs that ship today cover Kubernetes,
Prometheus and Grafana, PostgreSQL, S3, GitLab, MikroTik routers, two CDNs and DNS/HTTP/TLS probes; each
appears only once it is configured. This repository ships no environment: no hosts, clusters, tokens or
organisation knowledge.

## Security

- The agent process has no shell tool and no infrastructure credential. Tools that *use* a credential
  never hand it to the model. The two tools whose job is to *read* a secret (`infisical_get`,
  `kube_secret`) do return the value; their results are masked in stored events and logs. Remove them
  from a caller's quota if that caller should never see a secret.
- Tool access is filtered per caller before the tools reach the model; a caller with no quota row gets
  nothing. Write tools are narrow by construction (S3 is read-only, `gitlab_propose` opens a draft MR and
  never merges, router changes only touch items Griffin created).
- Irreversible actions ask and wait; in an unattended chain they are refused. Every approval is recorded.
- Sign-in is local: the owner token (as a signed cookie or a `Bearer` header), member tokens, passkeys
  and two-step codes. It keeps working when your SSO is down. Put Griffin behind TLS you control; it is
  not built to face the open internet unauthenticated.

Found a vulnerability? Please report it privately, see [SECURITY.md](SECURITY.md).

## Documentation

| Doc | What it covers |
|---|---|
| [Architecture](docs/architecture.md) | the app, the broker and the socket between them |
| [Agents](docs/agents.md) | what an agent is made of, callers and quotas |
| [Configuration](docs/configuration.md) | environment variables, engines, the broker, your own systems |
| [Interfaces](docs/interfaces.md) | web, CLI, HTTP API, MCP, messengers, jobs, headless |
| [Guides](https://griffin.paziresh24.com/guides/) | Telegram assistant, local LLMs, tool permissions, MCP delegation |
| [`docs/install.sh`](docs/install.sh) | every installer option |

### Repository layout

| Path | What |
|---|---|
| `apps/server/` | Hono + SQLite + SSE: agent runtime, providers, auth, jobs, incidents, messengers, MCP |
| `apps/broker/` | every credential, typed tools over a unix socket, guards in code |
| `apps/web/` | the UI (assistant-ui + streamdown, English and Persian/RTL, PWA) |
| `packages/timeline/` | folds stored events into messages (shared by server and UI) |
| `examples/agents/` | importable agent profiles |
| `deploy/` | compose file, environment example, egress proxy notes, backup script |
| `bin/` | the terminal client (`griffin.mjs`) and the MCP stdio bridge (`griffin-mcp.mjs`) |
| `docs/` | documentation and the website ([griffin.paziresh24.com](https://griffin.paziresh24.com/)) |
| `site/` | the landing page source, built into `docs/` |

## Contributing

Bug reports, docs fixes, new example agents and new tool packs are all welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md); questions and ideas go to
[Discussions](https://github.com/paziresh24/Griffin/discussions). Please follow the
[code of conduct](CODE_OF_CONDUCT.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

Griffin is **source-available** under the [Elastic License 2.0](LICENSE). In plain words:

- You **may** use it, read and change the code, and run it for yourself or your own organization, for free.
- You **may not** offer Griffin to third parties as a hosted or managed service, or remove the licensing notices.

Because of that limit, Griffin is not "open source" by the OSI definition. Versions released before
2026-12-06 were MIT and stay MIT for those who received them.
