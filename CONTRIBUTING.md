# Contributing to Griffin

Thanks for helping. Griffin is small on purpose; the best contributions keep it that way.

By contributing you agree that your contribution is licensed under the project's
[Elastic License 2.0](LICENSE).

## Ways to help

- **Report a bug** with the [bug report form](https://github.com/paziresh24/Griffin/issues/new?template=bug_report.yml).
  Steps to reproduce and the version or commit make it fixable.
- **Ask a question or share an idea** in [Discussions](https://github.com/paziresh24/Griffin/discussions).
- **Improve the docs.** Anything that confused you while setting Griffin up is worth a fix.
- **Add an example agent** in `examples/agents/` (a JSON profile; see [docs/agents.md](docs/agents.md)).
- **Add a tool pack** in `apps/broker/src/`: one module with schemas, guards in code, and a test.
- Look for issues labelled [`good first issue`](https://github.com/paziresh24/Griffin/labels/good%20first%20issue)
  or [`help wanted`](https://github.com/paziresh24/Griffin/labels/help%20wanted).

## Run it locally

You need Node 24 or newer.

```bash
npm ci
npm test            # all workspaces
npm run build       # the web UI
GRIFFIN_DEMO=1 GRIFFIN_AUTH=off GRIFFIN_DATA=./data GRIFFIN_WORKSPACE=./workspace \
  PORT=3100 node apps/server/src/index.mjs
```

`GRIFFIN_DEMO=1` replaces the model with a scripted stand-in, so you can work on the UI and the runtime
without an API key. Open `http://127.0.0.1:3100`.

## Where things live

| Path | What |
|---|---|
| `apps/server/` | agent runtime, providers, chats, jobs, messengers, MCP, auth |
| `apps/broker/` | credentials and typed tools, one module per tool pack |
| `apps/web/` | the UI (English and Persian; Persian strings are the source, English lives in `apps/web/src/i18n/en/`) |
| `packages/timeline/` | folds stored events into messages (server and UI) |
| `examples/agents/` | importable agent profiles |
| `docs/` | documentation; also the website served by GitHub Pages |
| `site/` | the landing page source (`site/src/content.mjs` holds every word, in both languages) |

## Working on the website

The landing page is static HTML generated from one template:

```bash
cd site
npm ci
npm run build      # writes docs/index.html, docs/fa/index.html, docs/site.css, docs/media/shots/
npm run check      # every local link in docs/ resolves
```

Screenshots must come from the real UI. `npm run shots` captures them from a server running in demo
mode; the steps are at the top of [`site/scripts/shots.mjs`](site/scripts/shots.mjs). Every claim on
the page must be true of the code, and Griffin is "source-available", never "open source".

## Pull requests

- One change per PR, with a test when it touches behaviour (`node --test`, no extra frameworks).
- Keep secrets, hostnames and organisation data out of code, tests, docs and fixtures; build
  token-shaped fixtures at runtime.
- Enforce tool and permission changes in code, not only in a prompt.
- `npm test` and `npm run build` must pass. CI runs both, a lint for undefined names and a quick-start
  smoke test.
- Describe user-visible changes so they can go into [CHANGELOG.md](CHANGELOG.md).

## Reporting security issues

Please don't open a public issue. See [SECURITY.md](SECURITY.md).
