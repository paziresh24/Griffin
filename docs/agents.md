# Agents

An agent in Griffin is a row in a table, not a class in the code. It has an id, a label, a line
about what it does, its own instructions, a model, a list of tools, and a list of who may call it
and with what. You create one from **#/agents → ایجنت جدید**, from the API, or by importing a JSON
profile. Nothing about agents requires a deploy.

A fresh install has exactly one agent (`griffin`) with the tools that exist everywhere — asking,
delegating, charts, files, notes, jobs, messengers. Everything else you add.

## What an agent is made of

| Field | What it decides |
|---|---|
| `id` | the handle other agents use (`delegate {agent: "release-manager"}`), and its workspace directory |
| `label`, `domain` | how it appears in the UI and in `list_agents`, so peers know what it is for |
| `instructions` | the agent's own brief, appended to the shared core rules on every run (at most 20,000 characters) |
| `provider`, `model` | Cursor or Claude, and which model |
| `tools` / `allTools` | what it may use at all: a named list, or everything this install has |
| `callers` | who may call it, and which subset of its tools they get |

The prompt an agent actually receives is assembled per run:

```
core rules (honesty, tools over memory, delegation, asking)   ← shared, in code
its own instructions                                          ← yours, editable
who is calling now + that caller's tool list                  ← when it is not the owner
"a missing tool is not a result"                              ← shared
live peers it can delegate to                                 ← from the other agents
reviewed knowledge notes                                      ← notes the owner approved
```

## Access: authority belongs to the caller

Every run has a caller: the **owner** (you, in the UI), another **agent** (through `delegate` /
`ask_agent`), the **scheduler** (a job), the **ops room**, a person through a **messenger bridge**
(`team`), or an external **peer** connected over MCP (`peer:<user>`).

The agent's `callers` table says what each of them gets. The rules are deliberately blunt:

- The owner gets the agent's full tool list.
- Any other caller gets exactly the tools in its row — and a caller with **no row gets nothing**.
- Self-management tools (`agent_tools_*`, `list_agents`) are never given to a non-owner, whatever a
  row says: an agent that could widen its own quota has no quota.
- Filtering happens where tools are handed to the model, so a tool outside the quota does not exist
  for that run. Prompt text cannot argue its way around it.

On top of that, irreversible calls (merging, writing to a database, DNS, deletes, router writes) go
through the approval gate: with a human at the root of the chain the owner is asked and the run
waits; in an unattended chain (a job, the ops room) it is refused. Every decision lands in the
`approvals` table.

## Create one

From the UI: **#/agents → ایجنت جدید**, then set its tools on the detail page; the page also shows who may
call it. Callers are set from the API (`callers` in `POST` or `PATCH /api/agents/:id`).

From the API:

```bash
curl -sX POST localhost:3100/api/agents -H 'content-type: application/json' -d '{
  "id": "release-manager",
  "label": "Release manager",
  "domain": "prepares and checks releases",
  "instructions": "You prepare releases. You never merge without an explicit approval.",
  "tools": ["ask_owner", "ask_requester", "show_media", "knowledge_list"],
  "callers": { "owner": { "tools": "*" }, "griffin": { "tools": ["show_media"] } }
}'
```

Or import one of the ready-made profiles in [`examples/agents/`](https://github.com/paziresh24/Griffin/tree/main/examples/agents):

```bash
curl -sX POST localhost:3100/api/agents -H 'content-type: application/json' \
  --data-binary @examples/agents/researcher.json
```

| Example | What it shows |
|---|---|
| `assistant.json` | a personal assistant: Telegram messages, notes and scheduled jobs; other agents may read but never send as you |
| `writer.json` | drafts, edits and translates; it has no tool that sends anything |
| `researcher.json` | a pure reading/summarising agent |
| `platform.json` | an infrastructure agent that may hold every tool, with narrow quotas for its callers |
| `cdn-arvan.json`, `cdn-nsin.json` | vendor-scoped agents that hand cluster questions back to the platform agent |

They are examples, not defaults: import them only if they fit your world, and edit the instructions
to match it.

The two CDN agents are the exception: when the broker publishes the `arvan_` or `nsin_` tool pack
(`"tools": { "arvan": true }` / `{ "nsin": true }` in the site config), the matching agent is
imported once by itself. Delete it and it stays deleted; `GRIFFIN_SPECIALISTS=off` turns this off.

## Writing instructions that hold up

The core rules already cover honesty, using tools instead of memory, delegating, and asking before
irreversible actions — do not repeat them. Spend the instructions on what is specific:

- **Who it is and what it owns**, in one or two lines.
- **How it should decide**: what to check first, what proves an answer in this domain.
- **What it must never do**, in the imperative ("never merge without approval", "read-only").
- **Where its facts come from** when that is not obvious from the tool list.

Keep it short. An instruction the model cannot act on is decoration, and a tool it does not have is
not a rule — take the tool away instead.

## Delegation between agents

`delegate {agent, request}` starts a subtask and returns immediately; the result arrives in the
calling chat when it lands. `ask_agent` is the blocking variant for a quick read. `subtasks` lists,
steers or cancels what is running. A child runs with **the calling agent's quota** on the target, so
delegation can never be used to reach a tool the caller was not given.

`list_agents` is how an agent discovers who exists — ids, labels and domains come from the same
table you edit, so a new agent is immediately visible to the others.

## Callers when you change tools

`callers` is optional. Without it, a new agent gets the default rows: the owner and `griffin` use all
of its tools, `team` too, `scheduler` all but the questions only a person can answer. With it, the rows
are exactly yours. A row can only name tools the agent has; a name it does not have is dropped.

When the tool list changes later (`tools`, `enable`, `disable`), default rows follow the new list.
Rows you wrote keep your choice: a tool you enable is not handed to any caller, a tool you disable
leaves every row. Send `callers` again to change them.

A specialist calling another specialist (`ask_agent` from `ui-designer` to `ux-architect`) is a caller
too: without a `ui-designer` row on `ux-architect`, that run gets none of `ux-architect`'s tools. A call
back up the chain (`griffin → ui-designer → griffin`) is refused as a loop.

## What a tool list does not cover

The tool list and the caller rows decide Griffin's own tools. In the owner's own chains (his chat, and
the agents it calls) the engine also brings its file and shell tools — Claude Code's built-ins, or the
same set (`Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`) on other engines — with the reach the root
chat's mode gives them (`agent` mode: the whole machine). A "read-only" tool list is not a read-only agent
there; the chat's mode and the approval gate are the control. A colleague's or a peer's chain gets none.

## Knowledge notes for the agents

`POST /api/knowledge/:agent/note` writes a new note (`{file?, title, body, reviewed?}`; owner only). The
same checks as `knowledge_write` apply (size, secrets); `reviewed: true` puts it in that agent's prompt
from its next run. An existing note is edited with `PUT` on the same path. An agent reads another
agent's notes with `knowledge_list {agent}`.
