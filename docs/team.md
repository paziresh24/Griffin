# Team: people, roles and limits in one install

One Griffin install can serve a small team. The **owner** (whoever holds the install's owner token)
adds people. Each person signs in with their own personal token and gets their own chats, folders,
notes, jobs, assistant and messenger bots. Everyone runs on the engines the install has connected.

Everything here lives in **Settings → Team** (owner and admins only), one tab each for People
(`#/settings/users`), Usage (`#/settings/team-usage`), Change log (`#/settings/team-log`) and
Defaults (`#/settings/team-defaults`). Older links (`#/settings/team`, `#/settings/users`) still land on People.

### The screens

- **People** — everyone on the install in one list: initials, role, where they stand (last sign-in,
  invite pending, disabled) and their 7-day tokens against their cap. Search by name or username and
  filter by role, pending invites or disabled. **Invite** is the one primary action. The **⋯** on a
  row holds the quick actions: new invite link, reset token, sign out everywhere, reset two-step
  sign-in, disable or enable.
- **Invite** — a dialog: name and role first; username, assistant name, repos and engines under
  **More options**. Creating the person shows the single-use link to copy.
- **A person's sheet** — tap a row. It opens from the side (a bottom sheet on a phone) with four tabs:
  **Overview** (profile, role, sign-in, then the irreversible actions together at the end: sign out
  everywhere, reset two-step sign-in, transfer chats, remove), **Usage & limits** (24-hour and 7-day
  meters, subscription window shares, top models, lift limits for 24 hours, the caps),
  **Access** (sections, tools, effort ceiling, engines, repos) and **Activity** (the change log for
  that person only).
- **Usage** — install totals for 24 hours, 7 days and 30 days, then each person's share of the week.
- **Change log** — a timeline grouped by day; a change repeated back to back shows once with «×n».
- **Defaults** — the access and limits every new person starts with, and the install's
  Telegram app.

## Roles

| | Owner | Admin | Member | Viewer |
|---|---|---|---|---|
| Who | the install's owner token / login | an app user | an app user | an app user |
| Own chats, runs, jobs, notes, bots | yes | yes | yes | reads own chats only, starts nothing |
| Create people, invite links, enable / disable, delete | everyone | members and viewers | — | — |
| Make or change an admin | yes | — | — | — |
| Set someone's access and limits | everyone | members and viewers | — | — |
| See everyone's usage and the change log | yes | yes | own usage only | own usage only |
| Read another person's chat | any chat | only if shared with them | only if shared with them | only if shared with them |
| Engine accounts and sign-ins, usage and quota, advanced configuration | yes | yes, never a secret's value | — | — |
| The owner's own switches (who may sign in, 2FA rule, guards, network) | yes | — | — | — |
| Secrets vault, the owner's Telegram, MCP, agents, knowledge, peers, incidents, workbench | yes | — | — | — |
| Sign a person out everywhere, reset their 2FA | everyone | members and viewers | — | — |
| Their own Telegram account | yes (the install's) | their own | their own | — |

The owner is not a row in the users table, so nobody can demote or delete the owner. An admin cannot
create, change or remove another admin, and cannot change their own role.

### Where it is enforced

- **HTTP:** `apps/server/src/users.mjs` `memberApiGuard` checks every `/api/*` call from an app user
  against an allowlist for their role. Anything not listed is denied, so a new route stays owner-only
  until someone adds it on purpose. Each handler checks again which person or chat it touches.
- **Chats:** `apps/server/src/app.mjs` `enforceChatOwner` lets a person reach only their own chats.
  A shared chat opens on a fixed set of read-only views: timeline, events, stream, media, charts,
  sub-agents, side chats and in-chat search. It never shows the chat's folder, MCP settings or share
  links, and never accepts a write.
- **Runs:** `apps/server/src/team.mjs` `gateRunner` wraps `runner.send`. Every message to a person's
  chat passes their limits first: from the web, their own bots, their jobs and their scheduled notes alike.
- **Tools:** a person's assistant gets only the member tool set (`agents/profiles.mjs`
  `MEMBER_TOOL_NAMES`). Shell, SSH, secrets, databases, Kubernetes and deploy tools never reach a
  non-owner chain. Tool classes turned off for a person come off on top of that (`index.mjs`, `narrowTools`).

## Per-person access

Turn these off for one person on the **Access** tab of their sheet:

- **Sections:** jobs, «later» notes, their own messenger bots, their assistant's knowledge, sharing chats.
  Turning a section off closes its routes too, not just the menu.
- **Tool classes:** web search/fetch, browser, asking teammates' assistants, sub-agents and delegation,
  knowledge, business documents.
- **Engines and models:** the engine chips. An entry can be a whole account (`claude`) or one model
  on it (`claude:sonnet`). The automatic engine switch never leaves this list.
- **Repos:** the repos they may work in.
- **Highest effort:** a chat set above it is lowered to it when a message is sent.

## Usage and limits

Usage is counted per person from the runs Griffin records: tokens, runs, engine and model. Each run
is stamped with the person its chain belongs to (`runs.user_id`). Sub-agents and side chats count for
the person who owns the main chat. Runs from before this feature are filled in once, the first time
the server starts on the new version.

A Claude subscription has no dollar price. The **Usage** tab therefore shows tokens, and each person's
share of the install's tokens over the last 7 days. It also shows each person's part of every
subscription window (5-hour and weekly): the window's use, multiplied by their share of this install's
tokens on that account since the window opened. An account that other installs also use therefore
shows a higher share than it really is.

Limits per person (empty = no limit):

| Limit | Meaning |
|---|---|
| Token limit, 24 hours | tokens over the last 24 hours (a rolling window) |
| Token limit, 7 days | tokens over the last 7 days (a rolling window) |
| Max concurrent runs | how many of their main chats may run at the same time |
| Highest effort | the effort ceiling |

When a person is over a limit, sending a message answers `429` and
`{ error, errorEn, cap: "daily" | "weekly" | "concurrent" | "viewer" | "disabled" }`. The page shows
the message in the person's language. **Lift limits for 24 hours** on the sheet's **Usage & limits** tab takes effect at once
(`policy.liftedUntil`).

Limits are checked when a message is sent. One run that was already allowed may finish past a limit.

**Defaults** (Team → Defaults) sets the access and limits every new person starts with.
It does not change existing people.

## Inviting people

Creating a person gives you a **single-use invite link** (`/#/invite/<code>`), valid for 72 hours.
Send it to them. The code sits after the `#`, so it never reaches a server log or a link preview. It
is used only when they press the button.

Using the link gives them a fresh personal token, shown once, and signs them in. Any older token of
theirs stops working. If their two-step sign-in is on, the link returns only the token, and they sign
in with it and their code. **New invite link** (the row's **⋯**, or the sheet) replaces an unused link.

The codes come from a generic module, `apps/server/src/one-time-codes.mjs`
(`mintCode` / `consumeCode` / `revokeCodes`, by `purpose`). Only the SHA-256 of a code is stored. A
code works once, until it expires, for its own purpose only. Using a code is a single `UPDATE`, so two
clicks on the same link cannot both win. Other one-time links (for example a first-login link for the
owner) can use the same module with their own `purpose`.

## Sharing a chat

The share button on your own chat has **Share with the team**:

- **with one person or the whole team**;
- **read only**: they see the conversation and its files, charts and sub-agents, live. They cannot
  send messages, change settings or see the chat's folder;
- **read and continue**: as well, **Continue in my own chat** makes a *new* chat of theirs, seeded
  with the conversation's text. It runs under their own account, limits and folder, and never in the
  sharer's worktree or engine session. Your chat stays as it was.

Continuing *inside* the sharer's chat was left out on purpose. Their messages would run with the
sharer's files, repos and limits, and would mix two people's instructions in one agent session.

Shared chats show up in the recipient's chat list with a banner. Remove a share from the same panel;
it closes at once. Viewers see only what is shared with them.

The older **private share** (`private-share.mjs`) is a different feature. It shows one chat to an
outside person through a code sent to their Telegram.

## Transferring a chat

**Transfer to…** in the share panel moves a chat to another person:

- the chat's owner can transfer it; so can an admin (unless it is the owner's chat or another admin's),
  and so can the owner (any chat);
- it cannot go to a viewer. Only the owner can move a chat into the owner's own chats, because the
  owner's chain runs with full tools;
- it cannot move while it is running;
- a person's files are kept per person (`WORKSPACE/users/<id>`), not per chat, so nothing on disk is
  moved. A chat on a repo keeps its worktree, and the new owner's runs can reach it;
- ownership moves, together with its side chats. The worktree and files stay where they are. Its
  folder group and its shares are dropped, so the new owner decides those. Past runs still count for
  whoever ran them;
- a note is added to the chat, both people get a notice on their next page load, and the change log
  records it.

When you delete a person you can first move all their chats to someone else (**Transfer chats** on the
sheet's Overview, or `DELETE /api/users/:id?transferTo=<id>|owner`). Without that, their chats
are kept but appear in nobody's list. `?deleteChats=1` deletes them.

## What an admin runs, and never sees

An admin opens **Engines** (accounts, sign-ins, models), **Usage & quota**, **Advanced configuration**
and **Features**. Every answer an admin gets on those routes goes through `scrubSecrets`
(`users.mjs`): key, token, password and cookie fields are removed, and a URL keeps its host but loses
the user and password in it. An admin can *replace* a key (`PUT /api/providers/:id/key`), but never
read one. An admin can point an account at another address or proxy only together with a new key, so
a stored key is never sent to an address the admin chose.

These configuration keys stay the owner's own and are hidden from an admin, who cannot change them:
`SETUP_ACCESS`, `INSTALL_MODE`, `REQUIRE_2FA`, `PUBLIC_URL`, `OWNER_INFISICAL_PROJECTS`,
`OWNER_CHAT_TOOLS`, `PLAN_APPROVAL`, the `NETWORK*` keys, `PEER_SELF_SERVE`, `KNOWLEDGE_AUTO_APPROVE`,
`TELEGRAM_DM_MODE`, `MODULES`, and every `*_GUARD`. The secrets vault, other admins, the owner's
account and the owner's Telegram stay with the owner. Messengers, MCP, agents, knowledge and the
health page are the owner's too (an MCP server can be shared for use, below, never shown).

## Sharing an MCP server or a skill with the team

MCP servers are the owner's (Settings → MCP servers). Each one has a **Who may use it** switch:
*Only me* (the default), *Admins* or *All members*. Viewers never get one. The setting lives in
Griffin's own store, not in `~/.claude.json`, and goes away when the server is removed or renamed.

A shared server reaches the members' and admins' own chats on every engine, Claude included, as
Griffin tools. Griffin's own process makes each call with the owner's stored headers or env, so the
key never goes to the member's engine, a sandbox or a file, and a value the server echoes back is
masked. An isolated run gets none. Members still cannot open the server list or read its values
(`/api/mcp-servers` is owner-only), and each call stays in the member's chat with its arguments.

Sharing means trust: members act on that service **with the owner's account and permissions**. Share
read-only credentials where the service has them (a read-only database user, a read-only API key),
and keep a server with write access to *Only me* or *Admins*.

The skills the owner installed in the Claude skills folder (not Griffin's bundled ones, which everyone
has) are listed under **Installed skills** on the same page, with the same switch. A shared skill is
offered to that role's chats through the `skill` tool, on every engine; an unshared one stays out of
their list and cannot be read. A skill that explains how to use a shared server safely is worth
sharing along with it.

## Messengers are separate per person

- A person's own Telegram or Bale **bot** (Settings → My messengers) reaches only that person's
  assistant and chats. The owner's questions, notices and job reports never go through it. Other
  people cannot list, change or remove it.
- The owner's **Telegram account** integration, its people and contacts, the Telegram module and its
  inbox are owner-only. No app user role reaches `/api/integrations` (an admin only its write-only Telegram app setting), `/api/telegram/*` or the
  Telegram module's pages, and the modules list only ever shows a person their own jobs.
- Each person can connect their own Telegram **user account** (Settings → Account → My Telegram
  account): phone, code, and their two-step password if they have one. It runs the same account
  channel as the owner's account (`telegram-account.mjs`), with a bridge of its own
  (`integrations/member-account.mjs`):
  - **Session:** its own session, stored in its own integration row the same way as the owner's,
    marked with the person's id (`owner_user_id`). The owner's integrations page does not list it, and
    the owner's routes can neither change it nor remove it. One Telegram account belongs to one person
    on an install: connecting an account that someone else already uses answers 409.
  - **People:** the people who write to it are stored under their own source, `telegram:u:<userId>`,
    so the owner's people list, desk, watchers and inbox never see them, and nor does any teammate.
  - **Saved Messages:** a message that starts with `/ask` or `.` goes to their own assistant, in their
    own chat. The reply comes back to Saved Messages.
  - **Answer for me:** off for everyone by default. For a person it is turned on for, their messages go
    into one chat of the member's (`تلگرام: <name>`). The assistant's final answer is sent from the
    member's account, and status lines and questions are never sent. When the member writes in that
    conversation themselves, the assistant stops.
  - **Runs** are the member's: they count toward the member's limits, and a run over a limit sends
    nothing. Turning off the person's *messengers* section closes these routes, and the account then
    answers nobody.
  - The `api_id`/`api_hash` app comes from the install: the owner or an admin sets it once under
    Team → Defaults (`PUT /api/integrations/telegram-account/app`, write-only). A person can also
    enter their own.
  - Disconnecting ends the session and removes their Telegram people. Their chats stay theirs.

## Change log

Team → **Change log** records: people created, changed, enabled or disabled, deleted, their role and
access changes, invites made and used, reset tokens, default changes, and chat shares, transfers and
continues. Each entry shows who did it, to whom and when. Names are kept as they were at that time.

## API summary

| Route | Who |
|---|---|
| `GET/POST /api/users`, `PATCH/DELETE /api/users/:id` | owner, admin (not on admins) |
| `POST /api/users/:id/invite`, `/reset-token`, `/transfer-chats` | owner, admin (not on admins) |
| `GET/PUT /api/team/defaults`, `GET /api/team/usage`, `GET /api/team/audit` | owner, admin |
| `GET /api/team/me`, `/api/team/people`, `/api/team/notices` | everyone |
| `GET/POST /api/team/chats/:id/shares`, `DELETE …/shares/:grantee` | the chat's owner |
| `POST /api/team/chats/:id/transfer` `{ to }` | the chat's owner, admin, owner |
| `POST /api/team/chats/:id/continue` | someone it is shared with as "continue" (not a viewer) |
| `POST /api/auth/invite` `{ code }` | anyone holding a valid invite (rate-limited) |
| `POST /api/users/:id/sign-out`, `POST /api/users/:id/2fa/reset` | owner, admin (not on admins or themselves) |
| `/api/providers*`, `/api/config`, `/api/usage*`, `PUT /api/engine-switch`, `POST /api/admin/restart` | owner, admin (answers scrubbed) |
| `GET/PUT /api/integrations/telegram-account/app` | owner, admin |
| `/api/me/telegram-account*` (login, PATCH, DELETE, people) | that person only |
| `GET/PUT/DELETE /api/mcp-servers*`, `PUT /api/mcp-servers/:name/share`, `GET /api/skills`, `PUT /api/skills/:name/share` `{ share: owner\|admins\|members }` | owner |
