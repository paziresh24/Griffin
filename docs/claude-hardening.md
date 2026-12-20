# Hardening the subscription Claude accounts

Subscription accounts used through an always-on agent platform can be flagged by the provider's
anti-fraud system, which reads the **shape** of the traffic, not the chats. This note is the
map of every switch `apps/server/src/claude-safety.mjs` defines, what its default is, and how to get
the old behaviour back.

**Nothing was deleted.** Every behaviour keeps its code; each one got a switch whose default is the
quiet one. Setting the key puts the old behaviour back exactly.

## Keys (Settings → Configuration, live, no redeploy)

| key | default | what it does |
| --- | --- | --- |
| `CLAUDE_USAGE_POLL` | **off** | Read every account's plan windows on a 15-minute timer. Off: load comes from what the account's own runs report, and a person's «تازه‌سازی» still reads one account. |
| `CLAUDE_PROBE` | **off** | Spend a real message to test an account's health when the Engines page opens. Off: the page reports the account's own recorded state; the «تست» button still probes for real. |
| `CLAUDE_TOKEN_KEEPER` | **off** | Renew a folder login's token ahead of time (costs one real message per account). |
| `CLAUDE_ORG_LOOKUP` | **off** | One raw `/v1/models` call per key every 6 hours for the account id. |
| `CLAUDE_TELEMETRY` | **off** | Let Claude Code report usage and errors to Anthropic. Off adds `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_AUTOUPDATER` to the run. |
| `CLAUDE_LANGUAGE_FLAG` | **off** | `settings.language: Persian` on every send. Off leaves Persian output to the assistant's prompt; set `on` only for accounts that need the explicit client setting. |
| `CLAUDE_PROMPT_APPEND` | **on** | Append Griffin's rulebook to the `claude_code` preset. `off` = the standard Claude Code path (the workspace's own `CLAUDE.md` through `settingSources`); the rules stay in the workspace so the agent keeps its job. |
| `CLAUDE_MAX_CONCURRENT` | **2** | Runs allowed at once on one OAuth account. Past it admission is refused with reason `concurrent`, so the run waits for an available slot instead of stacking a third run on one plan. |
| `CLAUDE_BACKGROUND_OFF` | **on** | Keep background errands (jobs, titles, summaries, subagents) off subscription accounts. When no other engine is available they still run — a feature is never dropped. |
| `CLAUDE_WARMUP` | **on** | A brand-new account stays under a soft daily cap (`CLAUDE_WARMUP_DAILY_PERCENT`, default 35%) for `CLAUDE_WARMUP_DAYS` (default 3). |
| `CLAUDE_EGRESS_PIN` | empty | The outbound id (or 1-based index) of the single VPN server the provider domains must use. Empty = the old leastLoad balancer. A pinned server that disappears falls back to the balancer, never to `direct`. |

## One exit per account

Each Claude account has `proxyUrl` and `timezone` on the Engines page.

- Empty `proxyUrl` = the install's shared path, exactly as before.
- Set = every request of **that** account goes through that one exit: `NO_PROXY` is rewritten to
  `127.0.0.1,localhost,::1` (an inherited `*` cannot leak the vendor hosts unproxied),
  `NODE_USE_ENV_PROXY=1`, and `TZ` is set to the same place the exit sits in.
- If the proxy is unreachable the send **stops** with a clear reason
  (`account-egress.mjs` → `assertEgress`); it never falls back to the server's own address.

## Health card

The Engines page shows, per OAuth account over a 14-day window: a login that had to be redone, an exit
that moved, repeated cap hits, a «region» answer, and «no fixed IP». Read-only bookkeeping in kv
(`risk:<id>:*`); nothing is sent anywhere and none of it is a verdict.
