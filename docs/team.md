# Team: people, roles and limits in one install

One Griffin install can serve a small team. The **owner** (whoever holds the install's owner token)
adds people. Each person signs in with their own personal token and gets their own chats, folders,
notes, jobs, assistant and messenger bots. Everyone runs on the engines the install has connected.

Everything here lives in **Settings → Account & security → Team** (`#/settings/users`).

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
| Install settings, engines, secrets, Telegram account, peers, incidents, workbench | yes | — | — | — |
| Sign a person out everywhere, reset their 2FA | yes | — | — | — |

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

Turn these off for one person in their drawer (the sliders icon on their row):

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
share of the install's tokens over the last 7 days. Plan windows stay on the owner's **Usage & limits** page.

Limits per person (empty = no limit):

| Limit | Meaning |
|---|---|
| Token limit, 24 hours | tokens over the last 24 hours (a rolling window) |
| Token limit, 7 days | tokens over the last 7 days (a rolling window) |
| Max concurrent runs | how many of their main chats may run at the same time |
| Highest effort | the effort ceiling |

When a person is over a limit, sending a message answers `429` and
`{ error, errorEn, cap: "daily" | "weekly" | "concurrent" | "viewer" | "disabled" }`. The page shows
the message in the person's language. **Lift limits for 24 hours** in the drawer takes effect at once
(`policy.liftedUntil`).

Limits are checked when a message is sent. One run that was already allowed may finish past a limit.

**Defaults for new people** (Team → Defaults) sets the access and limits every new person starts with.
It does not change existing people.

## Inviting people

Creating a person gives you a **single-use invite link** (`/#/invite/<code>`), valid for 72 hours.
Send it to them. The code sits after the `#`, so it never reaches a server log or a link preview. It
is used only when they press the button.

Using the link gives them a fresh personal token, shown once, and signs them in. Any older token of
theirs stops working. If their two-step sign-in is on, the link returns only the token, and they sign
in with it and their code. **New invite link** on their row replaces an unused link.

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
- ownership moves, together with its side chats. The worktree and files stay where they are. Its
  folder group and its shares are dropped, so the new owner decides those. Past runs still count for
  whoever ran them;
- a note is added to the chat, both people get a notice on their next page load, and the change log
  records it.

When you delete a person you can first move all their chats to someone else (the drawer's
**Leaving the team**, or `DELETE /api/users/:id?transferTo=<id>|owner`). Without that, their chats
are kept but appear in nobody's list. `?deleteChats=1` deletes them.

## Messengers are separate per person

- A person's own Telegram or Bale **bot** (Settings → My messengers) reaches only that person's
  assistant and chats. The owner's questions, notices and job reports never go through it. Other
  people cannot list, change or remove it.
- The owner's **Telegram account** integration, its people and contacts, the Telegram module and its
  inbox are owner-only. No app user role reaches `/api/integrations`, `/api/telegram/*` or the
  Telegram module's pages, and the modules list only ever shows a person their own jobs.
- People cannot connect a personal Telegram **user account** (a login, not a bot). The install's
  Telegram account has a single session and a single people/inbox/desk model, all tied to the owner.
  Keeping it apart per person would need a separate MTProto session, contact list, desk and watch list
  for each person. Until that exists, a person who wants Telegram uses their own bot.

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
