// Built-in node:sqlite: no native module to build or download on the capsule.
import { reportRunError } from "./sentry.mjs";
import { DatabaseSync } from "node:sqlite";
import { EventEmitter } from "node:events";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AGENTS, DEFAULT_AGENT, MAX_INSTRUCTIONS, SPECIALIST_AGENTS, registerAgent, specialistsOff, unregisterAgent } from "./agents/registry.mjs";
import { seedProfilesFromRegistry, unique } from "./agents/profiles.mjs";
import { normalizeProvider, splitModel } from "./providers/ids.mjs";
import { nameOf } from "./profile.mjs";
import { healRepeatedStream } from "@griffin/timeline";
import { ARCHIVE_SCHEMA, DEFAULT_COLD_DAYS, MOVING_SQL, attachArchive, healMove, keepArchived, movesSoFar, pendingMoves } from "./archive-db.mjs";

// i18n-ignore-start: Persian in SQL comments
const SCHEMA = `
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  agent_id TEXT,
  model TEXT,
  mode TEXT NOT NULL DEFAULT 'agent',
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id),
  sdk_run_id TEXT,
  status TEXT NOT NULL,
  error TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS runs_chat ON runs(chat_id, started_at);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL REFERENCES chats(id),
  run_id TEXT,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_chat ON events(chat_id, id);
CREATE TABLE IF NOT EXISTS charts (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id),
  title TEXT NOT NULL,
  spec TEXT NOT NULL,
  meta TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS charts_chat ON charts(chat_id, created_at);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id),
  mime_type TEXT NOT NULL,
  data BLOB NOT NULL,
  meta TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS media_chat ON media(chat_id, created_at);
CREATE TABLE IF NOT EXISTS shares (
  token TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id),
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS shares_chat ON shares(chat_id);
CREATE TABLE IF NOT EXISTS integrations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  secret TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS persons (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'telegram',
  external_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  username TEXT,
  category TEXT NOT NULL DEFAULT 'unclassified',
  access_json TEXT NOT NULL DEFAULT '{}',
  boundaries TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  history_json TEXT NOT NULL DEFAULT '[]',
  meta_json TEXT NOT NULL DEFAULT '{}',
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source, external_id)
);
CREATE INDEX IF NOT EXISTS persons_updated ON persons(updated_at);

CREATE TABLE IF NOT EXISTS integration_links (
  integration_id TEXT NOT NULL REFERENCES integrations(id),
  external_chat TEXT NOT NULL,
  chat_id TEXT REFERENCES chats(id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (integration_id, external_chat)
);
-- Who a teammate thread belongs to. integration_links stays the per-person pointer to the thread
-- that got the last message; this table lets one person have several open threads and one thread
-- serve several people (an issue grouped from more than one colleague). Replies go to every member.
CREATE TABLE IF NOT EXISTS thread_links (
  chat_id TEXT NOT NULL,
  integration_id TEXT NOT NULL,
  external_chat TEXT NOT NULL,
  person_id TEXT,
  closed_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, integration_id, external_chat)
);
CREATE INDEX IF NOT EXISTS thread_links_peer ON thread_links(integration_id, external_chat);
-- What a chat is about in another system (a Board task, …): a module that opens a chat for a thing says so.
-- One chat may point at several things and one thing at several chats. kind = «board-app-task», ref = its id there.
CREATE TABLE IF NOT EXISTS chat_refs (
  chat_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS chat_refs_ref ON chat_refs(kind, ref);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- A chat's folded timeline at one event (gzipped JSON), so opening it after a restart or an eviction reads one
-- row and the few newer events, not its whole log (timeline-cache.mjs). "fold" names the folding code it came from.
CREATE TABLE IF NOT EXISTS timeline_snaps (
  chat_id TEXT PRIMARY KEY,
  fold TEXT NOT NULL,
  last_event_id INTEGER NOT NULL,
  json_bytes INTEGER NOT NULL,
  body BLOB NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  model TEXT,
  mode TEXT NOT NULL DEFAULT 'agent',
  agent TEXT NOT NULL DEFAULT 'platform',
  trigger_type TEXT NOT NULL,
  trigger TEXT NOT NULL DEFAULT '{}',
  delivery TEXT NOT NULL DEFAULT '{}',
  options TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  next_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS job_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  chat_id TEXT REFERENCES chats(id),
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  summary TEXT,
  delivery TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS job_runs_job ON job_runs(job_id, started_at);
CREATE TABLE IF NOT EXISTS agent_profiles (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  domain TEXT NOT NULL DEFAULT '',
  blurb TEXT NOT NULL DEFAULT '',
  -- what this agent is, in its own words: appended to the shared core rules on every run
  instructions TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'cursor',
  model TEXT,
  tools_json TEXT NOT NULL DEFAULT '[]',
  meta_json TEXT NOT NULL DEFAULT '{}',
  built_in INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Append-only audit of gated (irreversible) tool calls: who asked, what, and the decision.
CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  chat_id TEXT,
  caller TEXT NOT NULL,
  tool TEXT NOT NULL,
  args_json TEXT NOT NULL,
  decision TEXT NOT NULL,
  approver TEXT,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS approvals_at ON approvals(at);
-- External agents (A2A / MCP). Identity is the person (user); each device/agent is a client with
-- its own revocable token. Only the SHA-256 of a token is stored.
CREATE TABLE IF NOT EXISTS peer_users (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS peer_clients (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS peer_clients_user ON peer_clients(user_id);
-- Every JSON-RPC call an external agent makes over /mcp (bounded ring, no argument values).
-- Without it "Griffin never answered" is undiagnosable: a client that only ever handshakes, a
-- tool name we do not know, or a call that failed before a task row existed leaves no trace.
CREATE TABLE IF NOT EXISTS peer_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_id TEXT NOT NULL,
  client_id TEXT,
  method TEXT NOT NULL,
  tool TEXT,
  arg_keys TEXT,
  outcome TEXT NOT NULL,
  detail TEXT,
  ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS peer_calls_user ON peer_calls(user_id, id);
-- A unit of work an external agent asked for (A2A Task). context = chat; the task's events are
-- the chat events after start_event_id. Terminal state is persisted once observed.
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  client_id TEXT,
  caller TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  message_id TEXT,
  start_event_id INTEGER NOT NULL,
  state TEXT NOT NULL,
  state_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_message ON tasks(user_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_chat ON tasks(chat_id, created_at);
CREATE INDEX IF NOT EXISTS tasks_user ON tasks(user_id, created_at);
-- The owner's notes («بعداً»): a message written now and sent later, by hand or at
-- run_at. chat_id set = goes into that chat; null = starts a new chat with its options (the
-- composer's repo/model/agent/mode/effort). open -> started | failed (retryable) | deleted.
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  chat_id TEXT,
  options TEXT,
  run_at TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  error TEXT,
  started_chat_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_due ON notes(status, run_at);
-- Texts behind a run manifest («چرا؟»: the rules a session read), once per distinct content.
CREATE TABLE IF NOT EXISTS blobs (
  hash TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;
// i18n-ignore-end

const now = () => new Date().toISOString();
// The Persian name (persons.fa_name) wins wherever a person's name is read; Telegram's own stays as tg_name.
const named = ({ fa_name, ...row }) => ({ ...row, tg_name: row.display_name, display_name: fa_name || row.display_name, fa_name: fa_name || null });
// Bounded MCP call log: enough to debug a peer's client, never a growing archive.
const PEER_CALLS_KEEP = 5_000;
// Chat lists are capped per caller: the owner's own chats get room for years, every other caller
// (a peer agent, a colleague, each job) its own smaller share — one busy caller can't push the rest out.
const OWNER_LIST_CAP = 5_000;
const OTHER_LIST_CAP = 800;

// How far back (in event ids, all chats) a resent message is looked for.
const RECENT_EVENTS = 100_000;
// Tokens one `usage` event stands for, whatever the engine reported: OpenAI-style prompt_tokens
// already include the cached part; Anthropic's input_tokens do not, so its cache parts are added.
export function usageTokens(data) {
  const n = (v) => Number(v) || 0;
  const prompt = data?.prompt_tokens ?? data?.inputTokens;
  const input = prompt != null ? n(prompt) : n(data?.input_tokens) + n(data?.cache_read_input_tokens) + n(data?.cache_creation_input_tokens);
  return input + n(data?.completion_tokens ?? data?.outputTokens ?? data?.output_tokens);
}

// kv keys that belong to one chat: <prefix><chatId>. deleteChat drops each; the background sweep
// (sweepOrphanChatKv) drops the ones of chats deleted before a prefix was listed here.
const CHAT_KV_PREFIXES = [
  "manifest:", "jobrunby:", "kept:", "runq:", "todo:", "chatplan:", "artifacts:",
  "third-party:", "mode-auto:", "mode-user:", "shell-yes:", "title-manual:",
  "title-ev:", "peerbg:", "delegate:", "consult:", "worker:", "selfhop:", "sharedthread:",
  "threadsubs:", "handoffchat:", "fwdback:", "tg-origin:", "origin:",
  "fork-of:", "fullaccess:", "recallaudit:",
  "pdfs:", "fast:", "resolved:", "motherof:", "side-edits:", "repomove:", "heavyok:",
  "resumes:", "plan-fallback:", "plan-fallback-note:", "tglastin:", "tglastturn:", "account:",
];
// account:<id> is also used for engine accounts (ids that may be UUIDs): only exact deletes, never swept.
export const CHAT_KV_SWEEP_PREFIXES = CHAT_KV_PREFIXES.filter((prefix) => prefix !== "account:");

/**
 * Read-only pass for the background orphan sweep (sweep-worker.mjs): finds per-chat kv keys whose
 * chat row is gone and «چرا؟» blobs created before `startedAt` that no manifest event up to `top`
 * points at. Runs safely on a secondary read-only connection without holding a write lock, and stops
 * scanning `events` early as soon as every older blob is accounted for.
 */
export async function findSweepCandidates(
  db,
  { startedAt, chunk = 10_000, pause = () => new Promise((resolve) => setTimeout(resolve, 0)) } = {},
) {
  const kvKeys = [];
  const selKv = db.prepare(
    "SELECT key FROM kv WHERE key >= ? AND key < ? AND length(key) = ? AND substr(key, ?) NOT IN (SELECT id FROM chats)",
  );
  for (const prefix of CHAT_KV_SWEEP_PREFIXES) {
    for (const row of selKv.all(prefix, `${prefix}\ufffd`, prefix.length + 36, prefix.length + 1)) {
      kvKeys.push(row.key);
    }
  }
  const candidates = new Set(
    db.prepare("SELECT hash FROM blobs WHERE created_at < ?").all(String(startedAt)).map((r) => r.hash),
  );
  if (!candidates.size) return { kvKeys, blobHashes: [], top: 0 };
  // Archived chats' manifests count too (archive-db.mjs); `moves` lets the apply step drop the result
  // when a batch moved rows meanwhile (a row can move into the part already read).
  const archive = hasArchive(db);
  const moves = archive ? movesSoFar(db) : 0;
  const top = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM events").get().id;
  for (const schema of archive ? ["main", ARCHIVE_SCHEMA] : ["main"]) {
    const end = schema === "main" ? top : db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM ${schema}.events`).get().id;
    const step = db.prepare(
      `SELECT json_extract(data, '$.rules.hash') AS hash FROM ${schema}.events WHERE id > ? AND id <= ? AND type = 'manifest'`,
    );
    for (let from = 0; from < end && candidates.size > 0; from += chunk) {
      for (const row of step.iterate(from, from + chunk)) {
        if (row.hash) candidates.delete(row.hash);
      }
      if (pause) await pause();
    }
  }
  return { kvKeys, blobHashes: [...candidates], top, ...(archive ? { moves } : {}) };
}
const hasArchive = (db) => Boolean(db.prepare("SELECT 1 FROM pragma_database_list WHERE name = ?").get(ARCHIVE_SCHEMA));

// kv: this chat was linked to a Telegram chat at some point (linkChat).
// kv: the last event id from before runner.send stored ownerText on user events (set once).
export const OWNER_TEXT_SINCE = "owner-text-since";
export const telegramOriginKey = (chatId) => `tg-origin:${chatId}`;

/**
 * True when (integration, external chat) is proven to be the owner's own messenger chat: his Saved
 * Messages ("me" on the connected Telegram account), or a Telegram bot's private chat whose id is
 * his own user id as that account reports it (settings.me.id). A Bale bot or a group cannot be
 * proven. chat-origin.mjs isOwnerTelegramSource is this.
 */
export function ownMessengerChat(store, integrationId, externalChat) {
  const integ = store.getIntegration?.(integrationId);
  if (!integ) return false;
  const ext = String(externalChat);
  // A member's bot is never the owner's own chat, even when the owner's Telegram id talks to it.
  if (integ.owner_user_id) return false;
  if (integ.kind === "telegram_account") return ext === "me";
  if (integ.kind !== "telegram_bot") return false;
  const account = (store.listIntegrations?.() || []).find((i) => i?.kind === "telegram_account" && !i.owner_user_id && i?.settings?.me?.id);
  return Boolean(account) && ext === String(account.settings.me.id);
}
// The owner's proven private chat with a Telegram bot — the one link (db linkChat, foreignLinksForChat)
// that does not make a chat a Telegram chat: what reaches it from others is marked per message
// (manager.mjs receive). Saved Messages keeps the old rule (every chat it touched counts as linked).
const ownBotLink = (store, integrationId, externalChat) => store.getIntegration?.(integrationId)?.kind === "telegram_bot" && ownMessengerChat(store, integrationId, externalChat);

// The message search (events_fts) folds Arabic yeh/kaf and ZWNJ (\u200c) into Persian/space,
// so «پيام»/«پیام» and «میشود»/«می‌شود» match cleanly.
export const foldSearch = (text) =>
  String(text ?? "")
    .replace(/\u064A/g, "\u06CC")
    .replace(/\u0643/g, "\u06A9")
    .replace(/\u200c/g, " ");
// The half-space: stored text keeps it as a space («می شود»), but people type the same word whole
// («میشود») or with a space as often. Each word of a query becomes its forms with and without the
// break at the usual half-space places (the prefixes «می»/«نمی», the suffixes «ها»/«های»/«هایی»/«ترین»),
// all ORed, so either spelling finds the other — the index is not rebuilt for it.
const ZW_PREFIXES = ["نمی", "می"]; // i18n-ignore: half-space search forms
const ZW_SUFFIXES = ["هایی", "های", "ها", "ترین"]; // i18n-ignore: half-space search forms
const letters = (w) => [...w].length;
export function searchUnits(term) {
  const words = String(term ?? "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const units = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const next = words[i + 1];
    if (next && (ZW_PREFIXES.includes(w) || ZW_SUFFIXES.includes(next))) {
      units.push([`${w} ${next}`, `${w}${next}`]);
      i += 1;
      continue;
    }
    const forms = [w];
    const pre = ZW_PREFIXES.find((p) => w.startsWith(p) && letters(w) - letters(p) >= 2);
    if (pre) forms.push(`${pre} ${w.slice(pre.length)}`);
    const suf = ZW_SUFFIXES.find((s) => w.endsWith(s) && letters(w) - letters(s) >= 2);
    if (suf) forms.push(`${w.slice(0, -suf.length)} ${suf}`);
    units.push(forms);
  }
  return units;
}
// The FTS5 queries for `query`: { phrase, loose } (loose: every word in one message, any order; null
// for one word), or null when there is nothing to look for (under 2 letters). FTS5 syntax in the text is
// taken literally; the last word is a prefix when it has 2 letters or more.
export function searchMatch(query) {
  const term = foldSearch(query).trim();
  if (letters(term) < 2) return null;
  const units = searchUnits(term);
  if (!units.length) return null;
  const quote = (w) => `"${w.replace(/"/g, '""')}"`;
  const lastWord = (form) => form.split(" ").at(-1);
  const starOf = (form) => (letters(lastWord(form)) >= 2 ? "*" : "");
  const anyOf = (forms, star) => {
    const list = [...new Set(forms)].map((f) => `${quote(f)}${star ? starOf(f) : ""}`);
    return list.length > 1 ? `(${list.join(" OR ")})` : list[0];
  };
  // The phrase as typed, and as each word's other form: «می شود کار» and «میشود کار».
  const phrase = anyOf([units.map((u) => u[0]).join(" "), units.map((u) => u.at(-1)).join(" ")], true);
  const loose = units.length > 1 ? units.map((u, i) => anyOf(u, i === units.length - 1)).join(" AND ") : null;
  return { phrase, loose };
}
const foldSql = (expr) => `replace(replace(replace(${expr}, char(1610), char(1740)), char(1603), char(1705)), char(8204), ' ')`;
// What the search indexes of an event `e` : a user message as it is, a whole
// answer once — the run's streamed text pieces joined under its run.finished: back to back as they
// are (a word can be split between two pieces), with a line break where the same run did anything
// else (a tool call, thinking) between them, so «…می‌خوانم» and «مشکل…» around a tool stay two words;
// events of other runs or the owner's own (a queued or steered message) in between do not count —
// and a background-task summary.
export const searchBody = (e, schema = "") => foldSql(`CASE
  WHEN ${e}.type = 'user' THEN json_extract(${e}.data, '$.text')
  WHEN ${e}.type = 'background.task-completed' THEN json_extract(${e}.data, '$.summary')
  WHEN ${e}.type = 'tool.done' THEN trim(COALESCE(json_extract(${e}.data, '$.name'), '') || ' ' || substr(COALESCE(json_extract(${e}.data, '$.result.content[0].text'), json_extract(${e}.data, '$.result.text'), json_extract(${e}.data, '$.error'), CASE WHEN json_type(${e}.data, '$.result') = 'text' THEN json_extract(${e}.data, '$.result') END, ''), 1, ${TOOL_TEXT}))
  WHEN ${e}.type = 'tg.note' THEN trim(COALESCE(json_extract(${e}.data, '$.name'), '') || ' ' || COALESCE(json_extract(${e}.data, '$.title'), '') || ' ' || COALESCE(json_extract(${e}.data, '$.text'), ''))
  WHEN ${e}.type = 'run.finished' AND ${e}.run_id IS NOT NULL THEN (SELECT group_concat(
      CASE WHEN (SELECT p.type FROM ${schema}events p WHERE p.chat_id = t.chat_id AND p.run_id = t.run_id AND p.id < t.id ORDER BY p.id DESC LIMIT 1) = 'text' THEN '' ELSE char(10) END
        || json_extract(t.data, '$.text'), '' ORDER BY t.id)
    FROM ${schema}events t WHERE t.run_id = ${e}.run_id AND t.type = 'text' AND t.chat_id = ${e}.chat_id)
END`);
// Also what a tool printed (its name and first TOOL_TEXT characters) and Griffin's own notes on
// Telegram moves (tg.note): «همون چتی که kubectl فلان رو نشون داد» is found by the output.
export const TOOL_TEXT = 1000;
const EXTRA_TYPES = "'tool.done', 'tg.note'";
export const SEARCH_TYPES = `'user', 'run.finished', 'background.task-completed', ${EXTRA_TYPES}`;
// Indexes events (lo, hi] that the index lacks (index.mjs backfill). The
// body is worked out once per row (MATERIALIZED: a plain subquery is flattened and evaluates it again
// for each WHERE test).
export const SEARCH_RANGE_SQL = (schema = "") => `WITH x AS MATERIALIZED (SELECT e.id, e.chat_id, ${searchBody("e", schema)} AS body FROM ${schema}events e
    WHERE e.id > ? AND e.id <= ? AND e.type IN (${SEARCH_TYPES}))
  INSERT INTO ${schema}events_fts (rowid, chat_id, body)
  SELECT id, chat_id, body FROM x WHERE body IS NOT NULL AND body != '' AND NOT EXISTS (SELECT 1 FROM ${schema}events_fts f WHERE f.rowid = x.id)`;
// The same for the types added later (tool.done, tg.note) only: an index made before them (trigger
// events_fts_ai2) gets them on its own cursor (search:extra:*), without re-reading every answer.
const SEARCH_EXTRA_SQL = () => `WITH x AS MATERIALIZED (SELECT e.id, e.chat_id, ${searchBody("e")} AS body FROM events e
    WHERE e.id > ? AND e.id <= ? AND e.type IN (${EXTRA_TYPES}))
  INSERT INTO events_fts (rowid, chat_id, body)
  SELECT id, chat_id, body FROM x WHERE body IS NOT NULL AND body != '' AND NOT EXISTS (SELECT 1 FROM events_fts f WHERE f.rowid = x.id)`;
// The index, its triggers and the backfill cursor, made the first time CHAT_SEARCH_MESSAGES is on
// (enableSearchSchema, on the backfill's worker thread) — never on an install that keeps it off.
// Versioned by the insert trigger's name. In the trigger the body sits in a LIMIT 1 subquery, so it is
// worked out once (a trigger takes no WITH).
const SEARCH_TRIGGER = "events_fts_ai3";
const PREVIOUS_TRIGGER = "events_fts_ai2"; // before tool.done / tg.note were indexed
export const hasSearchIndex = (db) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(SEARCH_TRIGGER));
// An index made with events_fts_ai2 keeps every row it has: only its two triggers are swapped (no scan,
// a few ms on open), and the older tool outputs and notes wait for the backfill on their own cursor
// (search:extra:*), which runs only while the search is on, like the first one.
export function upgradeSearch(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(PREVIOUS_TRIGGER)) return false;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`DROP TRIGGER IF EXISTS ${PREVIOUS_TRIGGER}; DROP TRIGGER IF EXISTS events_fts_ad;`);
    db.exec(searchSchemaSql());
    const top = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM events").get().id;
    db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('search:extra:ceiling', ?), ('search:extra:cursor', '0')").run(JSON.stringify(top));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return true;
}
// The earlier shape (events_fts_ai, one row per streamed piece, a delete
// trigger blind to run.finished, no prefix index). Found on open — search on or off — it is removed
// whole: the index, its two triggers and the cursor. Only the search index goes; it is rebuilt from
// the events (which stay) when the search is switched on.
export function dropEarlierSearch(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'events_fts_ai'").get()) return false;
  db.exec(`DROP TRIGGER IF EXISTS events_fts_ai; DROP TRIGGER IF EXISTS events_fts_ad; DROP TABLE IF EXISTS events_fts;
    DELETE FROM kv WHERE key IN ('search:ceiling', 'search:cursor');`);
  return true;
}
// Makes the index (searchSchemaSql) and its cursor, all events so far left to the backfill. Idempotent.
// Building events_run_text scans the events once (about a second at 400k events, holding writes):
// the server runs it on the worker thread, never on its own.
export function enableSearchSchema(db) {
  if (hasSearchIndex(db)) return true;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(searchSchemaSql());
    const top = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM events").get().id;
    db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('search:ceiling', ?), ('search:cursor', '0')").run(JSON.stringify(top));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return true;
}
// The backfill is done (or there is no index): nothing for a worker to do.
export function searchBackfillDone(db) {
  if (!hasSearchIndex(db)) return false;
  const kv = (key) => JSON.parse(db.prepare("SELECT value FROM kv WHERE key = ?").get(key)?.value ?? "0");
  return kv("search:cursor") >= kv("search:ceiling") && kv("search:extra:cursor") >= kv("search:extra:ceiling");
}
export function searchSchemaSql() {
  return `
    CREATE INDEX IF NOT EXISTS events_run_text ON events(run_id, id) WHERE type = 'text';
    CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(chat_id UNINDEXED, body, prefix = '2 3');
    CREATE TRIGGER IF NOT EXISTS ${SEARCH_TRIGGER} AFTER INSERT ON events
    WHEN NEW.type IN (${SEARCH_TYPES})
    BEGIN
      INSERT INTO events_fts (rowid, chat_id, body) SELECT NEW.id, NEW.chat_id, b FROM (SELECT ${searchBody("NEW")} AS b LIMIT 1) WHERE b IS NOT NULL AND b != '';
    END;
    CREATE TRIGGER IF NOT EXISTS events_fts_ad AFTER DELETE ON events
    WHEN OLD.type IN (${SEARCH_TYPES})
    BEGIN
      DELETE FROM events_fts WHERE rowid = OLD.id;
    END;`;
}

// One step of indexing the events older than the search index: ONE short transaction of `chunk`
// events, then a checkpoint of what it wrote; returns true while some remain. The cursor and its
// ceiling are kv. The server runs it on a worker thread with its own connection (search-worker.mjs),
// paced by index.mjs. One transaction per step, because a server write that comes during it waits in
// SQLite's busy handler (sleeps of 1–25 ms) and would miss the short gaps between back-to-back ones;
// the checkpoint here, because a WAL page the worker wrote is otherwise checkpointed by the server's
// own next commit (those two stalled the server during a backfill).
export function indexSearchStep(db, { chunk = 100 } = {}) {
  const kv = (key) => JSON.parse(db.prepare("SELECT value FROM kv WHERE key = ?").get(key)?.value ?? "0");
  // The first backfill, then the one an upgrade left (upgradeSearch): one of them per step.
  const extra = kv("search:cursor") >= kv("search:ceiling");
  const prefix = extra ? "search:extra:" : "search:";
  const ceiling = kv(`${prefix}ceiling`);
  const cursor = kv(`${prefix}cursor`);
  if (cursor >= ceiling) return false;
  const upto = Math.min(ceiling, cursor + chunk);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(extra ? SEARCH_EXTRA_SQL() : SEARCH_RANGE_SQL()).run(cursor, upto);
    db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(`${prefix}cursor`, JSON.stringify(upto));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  db.exec("PRAGMA wal_checkpoint(PASSIVE)");
  return upto < ceiling || (!extra && kv("search:extra:cursor") < kv("search:extra:ceiling"));
}

// One step of joining the streamed pieces stored before appendEvent coalesced them (2026-10-29:
// 6.7M of a busy install's 7.1M rows were text/thinking pieces of a few characters). In events (cursor, cursor +
// chunk], back-to-back text (or thinking) rows of one chat and run — nothing else of that chat
// between them, data only { text } — become the first row with their texts joined; the rest go.
// The fold appends such pieces verbatim and the message search joins a run's text the same way, so
// what every chat shows and finds is unchanged. A run still going is left alone. ONE short
// transaction (1000 ids: the server's own writes wait for it); the cursor and ceiling (the newest
// event when it began) are kv. True while some remain.
export function compactStreamStep(db, { chunk = 1000 } = {}) {
  const kv = (key) => db.prepare("SELECT value FROM kv WHERE key = ?").get(key)?.value;
  const setKv = db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  if (kv("compact:ceiling") == null) setKv.run("compact:ceiling", JSON.stringify(db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM events").get().id));
  const ceiling = JSON.parse(kv("compact:ceiling"));
  const cursor = JSON.parse(kv("compact:cursor") ?? "0");
  if (cursor >= ceiling) return false;
  const upto = Math.min(ceiling, cursor + chunk);
  const running = new Set(db.prepare("SELECT id FROM runs WHERE status = 'running'").all().map((r) => r.id));
  const update = db.prepare("UPDATE events SET data = ? WHERE id = ?");
  const remove = db.prepare("DELETE FROM events WHERE id = ?");
  db.exec("BEGIN IMMEDIATE");
  try {
    const rows = db.prepare("SELECT id, chat_id, run_id, type, data FROM events WHERE id > ? AND id <= ? ORDER BY chat_id, id").all(cursor, upto);
    let group = null; // { chat, run, type, first, texts, extra }
    const close = () => {
      if (group && group.extra.length) {
        update.run(JSON.stringify({ text: healRepeatedStream(group.texts.join("")) }), group.first);
        for (const id of group.extra) remove.run(id);
      }
      group = null;
    };
    for (const row of rows) {
      let text = null;
      if ((row.type === "text" || row.type === "thinking") && row.run_id && !running.has(row.run_id)) {
        try {
          const data = JSON.parse(row.data);
          if (data && typeof data.text === "string" && Object.keys(data).length === 1) text = data.text;
        } catch {}
      }
      if (text == null) {
        close();
        continue;
      }
      if (group && group.chat === row.chat_id && group.run === row.run_id && group.type === row.type) {
        group.texts.push(text);
        group.extra.push(row.id);
      } else {
        close();
        group = { chat: row.chat_id, run: row.run_id, type: row.type, first: row.id, texts: [text], extra: [] };
      }
    }
    close();
    setKv.run("compact:cursor", JSON.stringify(upto));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  db.exec("PRAGMA wal_checkpoint(PASSIVE)");
  return upto < ceiling;
}
// The joining above has nothing left to do (or never needs to start on an empty install).
export function compactStreamDone(db) {
  const value = (key) => db.prepare("SELECT value FROM kv WHERE key = ?").get(key)?.value;
  return value("compact:ceiling") != null && JSON.parse(value("compact:cursor") ?? "0") >= JSON.parse(value("compact:ceiling"));
}

// Longest held text/thinking piece before it is written (see appendEvent).
const COALESCE_MAX_CHARS = 64 * 1024;

// archive: false keeps one file (no archive file is made; one already there is still read).
export function openStore(file, { seedProvider, coalesceMs = Number(process.env.GRIFFIN_EVENT_COALESCE_MS) || 0, archive = true } = {}) {
  const db = new DatabaseSync(file);
  // run id -> {model, provider} of its run.started (a run never changes either); see usageRows.
  // ponytail: process-wide memo capped at 50 000 runs, oldest dropped.
  const runModels = new Map();
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  // Chats a job created: kept out of the sidebar and listed under the job instead.
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "job_id")) {
    db.exec("ALTER TABLE chats ADD COLUMN job_id TEXT");
  }
  // A job run the owner made theirs (wrote in, answered, pinned, brought back from the archive): listed
  // until archived instead of collapsing under the job's newest run, and kept whole by pruneJobRuns.
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "job_kept")) {
    db.exec("ALTER TABLE chats ADD COLUMN job_kept INTEGER NOT NULL DEFAULT 0");
  }
  // The token-usage page and the usage badge read every `usage` event of a window; without this the
  // read is a scan of the whole event log (can be gigabytes). Partial: only usage rows. Building
  // it reads the table once, on the first start after this change.
  db.exec("CREATE INDEX IF NOT EXISTS events_usage_at ON events(at) WHERE type = 'usage'");
  // Routing reads each active chat's last run.started on every pick (lastRunProviders, lastRunProvider).
  // Without this it walks every event of those chats: on a busy install's 10M-event log that was ~6 s per pick
  // and, the server being one thread, the page's requests timed out with 504 (2026-12-17). Partial:
  // only run.started rows, so it is small; building it reads the table once, on the first start.
  db.exec("CREATE INDEX IF NOT EXISTS events_run_started ON events(chat_id, id) WHERE type = 'run.started'");
  // Cold chats' events in a second file (archive-db.mjs); chats.events_in says where a chat's are.
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "events_in")) db.exec("ALTER TABLE chats ADD COLUMN events_in TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS chats_events_in ON chats(events_in) WHERE events_in IS NOT NULL");
  // A chat's last activity, an event or someone opening it (archive-db.mjs ACTIVITY): at most one write
  // per chat every ACTIVE_EVERY_MS (touchActive).
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "active_at")) db.exec("ALTER TABLE chats ADD COLUMN active_at TEXT");
  const archived = attachArchive(db, file, { create: archive });
  if (archived) {
    db.exec(MOVING_SQL);
    const healed = healMove(db);
    if (healed) console.log(`[archive] ${healed} rows a stopped move had left in both files: the extra copy dropped`);
  }
  // The same SELECT on each file: a chat's events wherever they are, for a query a view cannot carry
  // (a join, a correlated subquery, another index). Named parameters only ($x): an arm repeats them.
  // keep(alias) goes into each arm's WHERE: in the archive's, it hides the rows of a batch in flight.
  const both = (arm) => (archived ? `${arm("main.", () => "1")} UNION ALL ${arm("archive.", keepArchived)}` : arm("main.", () => "1"));
  // Reads by chat_id with bound values only (archive-db.mjs). A read with ORDER BY id must also SELECT id:
  // without it SQLite cannot merge the two files in index order and sorts the whole chat first (a
  // 467k-event chat: 3.5 s for its last 600 rows instead of 8 ms, 2026-12-23).
  db.exec(`CREATE TEMP VIEW IF NOT EXISTS chat_events AS ${both((s, keep) => `SELECT id, chat_id, run_id, type, data, at FROM ${s}events e INDEXED BY events_chat WHERE ${keep("e")}`)}`);
  // Per-run model, tokens, turns and whether it showed anything , kept as events
  // arrive so nothing scans the event log for them. Adding nullable columns is O(1); runs from
  // before have NULL (unknown) and are never backfilled — that would read the whole event log.
  const runCols = new Set(db.prepare("PRAGMA table_info(runs)").all().map((c) => c.name));
  for (const [name, type] of [["model", "TEXT"], ["tokens", "INTEGER"], ["turns", "INTEGER"], ["shown", "INTEGER"], ["provider", "TEXT"]]) {
    if (!runCols.has(name)) db.exec(`ALTER TABLE runs ADD COLUMN ${name} ${type}`);
  }
  // The chat list picks each job's last-created run per row; without this it scans every chat.
  db.exec("CREATE INDEX IF NOT EXISTS chats_job_created ON chats(job_id, created_at)");
  // The sidebar's source detection and its child-chat nest: small tables/indexes (chats ~20k rows).
  db.exec("CREATE INDEX IF NOT EXISTS integration_links_chat ON integration_links(chat_id)");
  // Who the agent is talking to (owner / another agent / scheduler) and which agent persona.
  // Distinct from agent_id, which is the Cursor SDK agent handle.
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "person_id")) {
    db.exec("ALTER TABLE chats ADD COLUMN person_id TEXT");
  }
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "caller")) {
    db.exec("ALTER TABLE chats ADD COLUMN caller TEXT NOT NULL DEFAULT 'owner'");
  }
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "agent")) {
    db.exec("ALTER TABLE chats ADD COLUMN agent TEXT NOT NULL DEFAULT 'platform'");
  }
  // Simulation chats (sim.mjs): real runs, side effects recorded instead of executed; not listed.
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "sim")) {
    db.exec("ALTER TABLE chats ADD COLUMN sim INTEGER NOT NULL DEFAULT 0");
  }
  // Peer-call child chats (ask_agent): hidden from the sidebar; ask_owner routes to the root.
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "parent_chat_id")) {
    db.exec("ALTER TABLE chats ADD COLUMN parent_chat_id TEXT");
  }
  db.exec("CREATE INDEX IF NOT EXISTS chats_parent_created ON chats(parent_chat_id, created_at DESC)");
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "call_chain")) {
    db.exec("ALTER TABLE chats ADD COLUMN call_chain TEXT");
  }
  // Agents that have actually run in this root chat (persona + ask_agent peers).
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "agents_worked")) {
    db.exec("ALTER TABLE chats ADD COLUMN agents_worked TEXT");
  }
  // Runtime backend: cursor (@cursor/sdk) or claude (Claude Agent SDK). Immutable after first run
  // unless the owner switches it (clears agent_id like agent switch).
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "provider")) {
    db.exec("ALTER TABLE chats ADD COLUMN provider TEXT NOT NULL DEFAULT 'cursor'");
  }
  // Side chats : an owner's aside next to a chat, seeded with that chat's
  // conversation. Not a child (no ask routing, no cancel cascade) and never in the main list.
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "side_of")) {
    db.exec("ALTER TABLE chats ADD COLUMN side_of TEXT");
  }
  // Per-chat repo : the git clone under the repos root a chat works in, and its own
  // worktree (worktrees.mjs) once the first run made it.
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "repo")) {
    db.exec("ALTER TABLE chats ADD COLUMN repo TEXT");
    db.exec("ALTER TABLE chats ADD COLUMN worktree_path TEXT");
  }
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "effort")) {
    db.exec("ALTER TABLE chats ADD COLUMN effort TEXT");
  }
  // Where the owner's full Claude Code runs for this chat (config CLAUDE_HOST): host | container; NULL = the section's default.
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "runs_on")) {
    db.exec("ALTER TABLE chats ADD COLUMN runs_on TEXT");
  }
  // The owner's own chat groups (like the desktop app's custom groups). A chat sits
  // in at most one; deleting a group leaves its chats ungrouped.
  db.exec(`CREATE TABLE IF NOT EXISTS chat_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`);
  // Private shares: one chat for one named person, reached through a code sent to their Telegram
  // and bound to the device that typed it. A table of its own, never `shares`: an older build looks
  // public tokens up in `shares` without any kind, so a private row there would open with no code.
  db.exec(`CREATE TABLE IF NOT EXISTS private_shares (
    token TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id),
    grantee TEXT NOT NULL,
    grantee_peer TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    code_hash TEXT,
    code_expires_at TEXT,
    code_sent_at TEXT,
    codes_sent INTEGER NOT NULL DEFAULT 0,
    code_attempts INTEGER NOT NULL DEFAULT 0,
    device_hash TEXT,
    claimed_at TEXT,
    last_seen_at TEXT,
    views INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS private_shares_chat ON private_shares(chat_id)");
  // The person's @username, when they have one: someone found through Telegram's own search (no
  // recent chat with the owner) is reachable by a bare id only until the account restarts.
  if (!db.prepare("PRAGMA table_info(private_shares)").all().some((c) => c.name === "grantee_username")) {
    db.exec("ALTER TABLE private_shares ADD COLUMN grantee_username TEXT");
  }
  // Start of the current code-cap window (codes_sent counts since then — a rolling
  // cap, never a lifetime one), and an invite that went pending then failed (removed then, told to
  // the owner once). Each column on its own: a kill between two ALTERs must not leave one missing.
  for (const column of ["codes_window_start", "invite_failed_at", "failure_told_at"]) {
    if (!db.prepare("PRAGMA table_info(private_shares)").all().some((c) => c.name === column)) db.exec(`ALTER TABLE private_shares ADD COLUMN ${column} TEXT`);
  }
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "group_id")) {
    db.exec("ALTER TABLE chats ADD COLUMN group_id TEXT");
  }
  // The module a chat belongs to (modules/<id>): set when a module's page opens it; switching the
  // module off moves these chats into a folder instead of leaving them orphaned (modules/host.mjs).
  if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "module")) {
    db.exec("ALTER TABLE chats ADD COLUMN module TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS chats_module ON chats(module) WHERE module IS NOT NULL");
  }
  // A person's Persian name (fa-names.mjs or the owner) wins over Telegram's own, which keeps
  // refreshing display_name underneath. Profile photos: one small JPEG per Telegram photo id.
  if (!db.prepare("PRAGMA table_info(persons)").all().some((c) => c.name === "fa_name")) db.exec("ALTER TABLE persons ADD COLUMN fa_name TEXT");
  db.exec("CREATE TABLE IF NOT EXISTS person_photos (person_id TEXT PRIMARY KEY, photo_id TEXT NOT NULL, data BLOB, at TEXT NOT NULL)");
  // A colleague's token caps walk its chats and their children on every request (peerUsageSince).
  db.exec("CREATE INDEX IF NOT EXISTS chats_parent ON chats(parent_chat_id)");
  // Which agent persona runs a scheduled job (immutable per run chat; editable on the job).
  if (!db.prepare("PRAGMA table_info(jobs)").all().some((c) => c.name === "agent")) {
    db.exec("ALTER TABLE jobs ADD COLUMN agent TEXT NOT NULL DEFAULT 'platform'");
  }

  // New chats an agent suggested (chat_suggest); nothing runs until the owner starts one.
  // model: Griffin's chat model string ("provider:model", or null for the agent's default).
  db.exec(`CREATE TABLE IF NOT EXISTS suggestions (
    id TEXT PRIMARY KEY,
    from_chat_id TEXT,
    title TEXT NOT NULL,
    tldr TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    repo TEXT,
    model TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    started_chat_id TEXT,
    created_at TEXT NOT NULL
  )`);
  // Send ledger (telegram-ledger.mjs): which chat sent which Telegram message to which
  // peer through telegram_send, so an answer can be traced back to the chat that asked. Written only
  // when the install sets TELEGRAM_LEDGER=on.
  db.exec(`CREATE TABLE IF NOT EXISTS telegram_sends (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    peer_id TEXT NOT NULL,
    chat_id TEXT,
    message_id INTEGER,
    at TEXT NOT NULL
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS telegram_sends_peer ON telegram_sends (peer_id, id)");
  // Oversized tool outputs (tool-spillover.mjs): the redacted whole of a result the model only saw a
  // summary of, scoped to its chat. Bounded: newest 40 per chat, nothing older than a week.
  db.exec(`CREATE TABLE IF NOT EXISTS tool_spill (
    chat_id TEXT NOT NULL,
    id TEXT NOT NULL,
    tool TEXT NOT NULL,
    run_id TEXT,
    bytes INTEGER NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, id)
  )`);
  // Telegram inbox items (telegram-inbox.mjs, config TELEGRAM_DM_MODE=inbox):
  // pending -> delivered (its run is in flight) -> done | failed.
  db.exec(`CREATE TABLE IF NOT EXISTS inbox_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    peer_id TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    delivered_at TEXT,
    done_at TEXT,
    meta TEXT,
    attempts INTEGER NOT NULL DEFAULT 0
  )`);

  // Full-text search over what was said in a chat, not only its title: the
  // topic is usually in the messages, not in the auto title. Each row shares the id (rowid) of the
  // event it came from — a user message, or the run.finished of an answer — so a deleted chat or a
  // rewound turn takes its rows with it. Nothing exists until CHAT_SEARCH_MESSAGES is first on
  // (enableSearch, from index.mjs): an install that keeps it off pays nothing, on open or on write.
  // Then new events are indexed by trigger, and older ones a step at a time on a worker thread
  // (search-worker.mjs). Turned off again, the index stays and keeps up; only searching stops.
  dropEarlierSearch(db);
  try {
    upgradeSearch(db);
  } catch (error) {
    console.error(`[search] upgrading the index triggers: ${error.message}`); // the old trigger stays
  }
  let searchIndex = hasSearchIndex(db);

  // One emitter for everything: "chat:<id>" carries events, "chats" carries list changes.
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  // "inbox": what waits for the owner on his main page changed. One guard here covers every
  // writer of these keys (the Telegram desk, the runner's kept messages, todo lists, chores)
  // without each of them having to remember.
  const inboxChanged = (key) => {
    if (/^(tgwaiting$|ownertasks$|kept:|todo:)/.test(key)) bus.emit("inbox", { key });
  };

  for (const tbl of ["chats", "chat_groups", "notes"]) {
    if (!db.prepare(`PRAGMA table_info(${tbl})`).all().some((c) => c.name === "user_id")) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN user_id TEXT`);
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS chats_user ON chats(user_id, updated_at);
    CREATE TABLE IF NOT EXISTS app_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'member',
      enabled INTEGER NOT NULL DEFAULT 1,
      session_version INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS app_users_token ON app_users(token_hash);
  `);
  // Each member's own assistant on a centralized install (owner's plan 2026-12-06): its name (Persian
  // and Latin), its logo (a small data URL), and the repos the owner gave this member (JSON array).
  const userCols = new Set(db.prepare("PRAGMA table_info(app_users)").all().map((c) => c.name));
  for (const [name, type] of [["assistant_name", "TEXT"], ["assistant_latin", "TEXT"], ["assistant_logo", "TEXT"], ["repos", "TEXT"], ["allowed_engines", "TEXT"], ["network_visible", "INTEGER NOT NULL DEFAULT 0"], ["policy", "TEXT"]]) {
    if (!userCols.has(name)) db.exec(`ALTER TABLE app_users ADD COLUMN ${name} ${type}`);
  }
  // Whose run it was (team.mjs usage and caps): the app user the chat's chain belongs to, NULL for the
  // owner's. Stamped at startRun; on the first start after this change, filled once for older runs by
  // walking each chat up to its root (subtask children and side chats carry no user_id of their own).
  if (!db.prepare("PRAGMA table_info(runs)").all().some((c) => c.name === "user_id")) {
    db.exec("ALTER TABLE runs ADD COLUMN user_id TEXT");
    db.exec(`WITH RECURSIVE own(id, uid) AS (
        SELECT id, user_id FROM chats WHERE parent_chat_id IS NULL AND side_of IS NULL
        UNION ALL SELECT c.id, COALESCE(c.user_id, own.uid) FROM chats c JOIN own ON c.parent_chat_id = own.id OR (c.parent_chat_id IS NULL AND c.side_of = own.id)
      )
      UPDATE runs SET user_id = (SELECT uid FROM own WHERE own.id = runs.chat_id) WHERE chat_id IN (SELECT id FROM own WHERE uid IS NOT NULL)`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS runs_user ON runs(user_id, started_at)");
  // A member's own messenger bot (owner's plan 2026-12-06, step 3): null = the owner's.
  if (!db.prepare("PRAGMA table_info(integrations)").all().some((c) => c.name === "owner_user_id")) {
    db.exec("ALTER TABLE integrations ADD COLUMN owner_user_id TEXT");
  }
  // A member's own jobs: listed and run as that member, never the owner's (member-space.mjs).
  if (!db.prepare("PRAGMA table_info(jobs)").all().some((c) => c.name === "user_id")) {
    db.exec("ALTER TABLE jobs ADD COLUMN user_id TEXT");
  }
  // Unified Work Cases (work-cases.mjs): converges multi-channel threads (Owner web + Telegram Mother + Peer MCP + Ops)
  // on the same real-world work item without injecting untrusted user turns into the Owner's workspace chat.
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_cases (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      summary TEXT NOT NULL DEFAULT '',
      owner_chat_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS work_cases_status ON work_cases(status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS case_keys (
      entity_key TEXT NOT NULL,
      case_id TEXT NOT NULL REFERENCES work_cases(id) ON DELETE CASCADE,
      PRIMARY KEY (entity_key, case_id)
    );
    CREATE TABLE IF NOT EXISTS case_links (
      case_id TEXT NOT NULL REFERENCES work_cases(id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      who TEXT NOT NULL DEFAULT '',
      last_seen_entry_id INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      PRIMARY KEY (case_id, chat_id)
    );
    CREATE INDEX IF NOT EXISTS case_links_chat ON case_links(chat_id);
    CREATE TABLE IF NOT EXISTS case_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id TEXT NOT NULL REFERENCES work_cases(id) ON DELETE CASCADE,
      chat_id TEXT,
      author_kind TEXT NOT NULL,
      author_label TEXT NOT NULL,
      trust TEXT NOT NULL,
      kind TEXT NOT NULL,
      body TEXT NOT NULL,
      meta_json TEXT NOT NULL DEFAULT '{}',
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS case_entries_case ON case_entries(case_id, id);
    CREATE TABLE IF NOT EXISTS actors (
      id TEXT PRIMARY KEY,
      fa_name TEXT NOT NULL DEFAULT '',
      honorific TEXT NOT NULL DEFAULT '',
      title_fa TEXT NOT NULL DEFAULT '',
      division TEXT NOT NULL DEFAULT '',
      seniority TEXT NOT NULL DEFAULT 'engineer',
      trust_tier TEXT NOT NULL DEFAULT 'T2',
      person_ids_json TEXT NOT NULL DEFAULT '[]',
      peer_ids_json TEXT NOT NULL DEFAULT '[]',
      namespaces_json TEXT NOT NULL DEFAULT '[]',
      projects_json TEXT NOT NULL DEFAULT '[]',
      repos_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT '',
      boundaries TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  const q = {
    insertChat: db.prepare(
      "INSERT INTO chats (id, title, model, mode, job_id, caller, agent, parent_chat_id, call_chain, person_id, provider, sim, side_of, user_id, created_at, updated_at) VALUES (@id, @title, @model, @mode, @jobId, @caller, @agent, @parentChatId, @callChain, @personId, @provider, @sim, @sideOf, @userId, @at, @at)",
    ),
    getChat: db.prepare("SELECT * FROM chats WHERE id = ?"),
    // A cap per caller (and per job), never one cap over everything (owner 2026-11-14: his archived
    // chats «vanished» — 10k archived peer chats of one bot, ~1000 a day, filled the one LIMIT and
    // pushed every owner chat older than two days out of the archive and out of chat_list).
    listChats: db.prepare(`
      SELECT c.*, r.status AS run_status, r.started_at AS run_started_at
      FROM chats c
      LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE chat_id = c.id ORDER BY started_at DESC LIMIT 1)
      WHERE c.archived = @archived AND c.user_id IS NULL AND c.job_id IS NULL AND c.parent_chat_id IS NULL AND c.side_of IS NULL AND c.sim = 0 AND (c.caller IS NULL OR c.caller <> 'team')
        AND c.id IN (SELECT id FROM (SELECT id, caller, ROW_NUMBER() OVER (PARTITION BY COALESCE(caller, 'owner') ORDER BY pinned DESC, updated_at DESC) AS rn
          FROM chats WHERE archived = @archived AND user_id IS NULL AND job_id IS NULL AND parent_chat_id IS NULL AND side_of IS NULL AND sim = 0)
          WHERE rn <= CASE WHEN COALESCE(caller, 'owner') = 'owner' THEN ${OWNER_LIST_CAP} ELSE ${OTHER_LIST_CAP} END)
      ORDER BY c.pinned DESC, c.updated_at DESC`),
    // Every top-level chat for the sidebar, tagged with where it came from so each tab lists its
    // own threads (manual chats under «گفتگو», Telegram-born ones under the Telegram tab, …).
    listUserChats: db.prepare(`
      SELECT c.*, r.status AS run_status, r.started_at AS run_started_at, 'manual' AS source
      FROM chats c
      LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE chat_id = c.id ORDER BY started_at DESC LIMIT 1)
      WHERE c.user_id = @userId AND c.archived = @archived AND c.parent_chat_id IS NULL AND c.side_of IS NULL AND c.sim = 0
      ORDER BY c.pinned DESC, c.updated_at DESC
      LIMIT ${OWNER_LIST_CAP}`),
    // i18n-ignore-start: Persian in SQL comments
    listChatsBySource: db.prepare(`
      SELECT c.*, r.status AS run_status, r.started_at AS run_started_at,
        CASE
          WHEN c.job_id IS NOT NULL OR c.caller = 'scheduler' THEN 'job'
          WHEN c.caller = 'ops' THEN 'ops'
          -- The owner's own conversation with his bot (or his Saved Messages) is an ordinary chat of
          -- his: /new there starts one like «+» does, so it lists with them (owner 2026-10-25: «فرقی
          -- نمی‌کنن»). Born there (receive() marks origin via the bot), or linked only to such a chat.
          WHEN COALESCE(c.caller, 'owner') = 'owner' AND (
              EXISTS (SELECT 1 FROM kv o WHERE o.key = 'origin:' || c.id AND json_extract(o.value, '$.via') IN ('telegram_bot', 'bale_bot', 'telegram_account'))
              OR EXISTS (SELECT 1 FROM integration_links l JOIN integrations i ON i.id = l.integration_id WHERE l.chat_id = c.id AND (i.kind IN ('telegram_bot', 'bale_bot') OR l.external_chat = 'me')))
            AND NOT EXISTS (SELECT 1 FROM integration_links l JOIN integrations i ON i.id = l.integration_id WHERE l.chat_id = c.id AND i.kind NOT IN ('telegram_bot', 'bale_bot') AND l.external_chat <> 'me')
            AND NOT EXISTS (SELECT 1 FROM thread_links t WHERE t.chat_id = c.id) THEN 'manual'
          -- Born in Telegram wins over "peer": a colleague's agent writing in Telegram is a Telegram
          -- thread; only /mcp peers (no person, no link) belong to the peers tab.
          WHEN c.caller = 'team' OR c.person_id IS NOT NULL
            OR EXISTS (SELECT 1 FROM integration_links l WHERE l.chat_id = c.id) THEN 'telegram'
          WHEN c.caller LIKE 'peer:%' THEN 'peer'
          ELSE 'manual'
        END AS source,
        COALESCE(c.person_id, CASE WHEN c.caller LIKE 'peer:%' THEN c.caller END) AS owner_key,
        COALESCE(p.fa_name, p.display_name, pu.label, CASE WHEN c.caller LIKE 'peer:%' THEN substr(c.caller, 6) END) AS owner_label
      FROM chats c
      LEFT JOIN persons p ON p.id = c.person_id
      LEFT JOIN peer_users pu ON c.caller = 'peer:' || pu.id
      LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE chat_id = c.id ORDER BY started_at DESC LIMIT 1)
      WHERE c.archived = @archived AND c.user_id IS NULL AND c.side_of IS NULL AND c.sim = 0
        -- A Telegram general issue's thread (integrations/mother.mjs SHARED) is a main-list chat too.
        AND (c.parent_chat_id IS NULL OR EXISTS (SELECT 1 FROM kv WHERE kv.key = 'sharedthread:' || c.id))
        -- One entry per job (an hourly job filled the list): its last-created run, plus
        -- a run the owner pinned or kept and one still running (parked on a question too). Archiving
        -- the newest run clears the job until it runs again; the archive view lists every run.
        AND (@archived = 1 OR c.job_id IS NULL OR c.pinned = 1 OR c.job_kept = 1 OR r.status = 'running'
          OR c.id = (SELECT h.id FROM chats h WHERE h.job_id = c.job_id AND h.parent_chat_id IS NULL
            ORDER BY h.created_at DESC, h.rowid DESC LIMIT 1))
        AND c.id IN (SELECT id FROM (SELECT id, caller, ROW_NUMBER() OVER (PARTITION BY COALESCE(job_id, caller, 'owner') ORDER BY pinned DESC, updated_at DESC) AS rn
          FROM chats WHERE archived = @archived AND user_id IS NULL AND side_of IS NULL AND sim = 0)
          WHERE rn <= CASE WHEN COALESCE(caller, 'owner') = 'owner' THEN ${OWNER_LIST_CAP} ELSE ${OTHER_LIST_CAP} END)
      ORDER BY c.pinned DESC, c.updated_at DESC`),
    // i18n-ignore-end
    listChildChats: db.prepare("SELECT id FROM chats WHERE parent_chat_id = ?"),
    // Peer-call child chats (ask_agent/delegate) with their latest run status, for the sidebar nest.
    childChatsWithStatus: db.prepare(`
      SELECT c.*, r.status AS run_status, r.started_at AS run_started_at
      FROM chats c
      LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE chat_id = c.id ORDER BY started_at DESC LIMIT 1)
      WHERE c.parent_chat_id IS NOT NULL
      ORDER BY c.created_at DESC
      LIMIT 1000`),
    // One chat's own children, as childChatsWithStatus gives them, for that chat's page alone.
    childChatsOf: db.prepare(`
      SELECT c.*, r.status AS run_status, r.started_at AS run_started_at
      FROM chats c
      LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE chat_id = c.id ORDER BY started_at DESC LIMIT 1)
      WHERE c.parent_chat_id = ?
      ORDER BY c.created_at DESC
      LIMIT ?`),
    countChildChats: db.prepare("SELECT count(*) AS n FROM chats WHERE parent_chat_id = ?"),
    touchChat: db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?"),
    setAgent: db.prepare("UPDATE chats SET agent_id = ? WHERE id = ?"),
    setAgentsWorked: db.prepare("UPDATE chats SET agents_worked = ? WHERE id = ?"),
    listChildAgents: db.prepare("SELECT DISTINCT agent FROM chats WHERE parent_chat_id = ? AND agent IS NOT NULL"),
    insertEvent: db.prepare(
      "INSERT INTO events (chat_id, run_id, type, data, at) VALUES (?, ?, ?, ?, ?)",
    ),
    eventsAfter: db.prepare(
      "SELECT id, run_id, type, data, at FROM chat_events WHERE chat_id = ? AND id > ? ORDER BY id LIMIT ?",
    ),
    // A write into a chat whose events are in the archive leaves them in both files (archive-db.mjs).
    markSplit: db.prepare("UPDATE chats SET events_in = 'split' WHERE id = ? AND events_in = 'archive'"),
    touchActive: db.prepare("UPDATE chats SET active_at = ? WHERE id = ?"),
    eventsIn: db.prepare("SELECT events_in FROM chats WHERE id = ?"),
    insertRun: db.prepare(
      "INSERT INTO runs (id, chat_id, status, started_at, tokens, turns, shown) VALUES (?, ?, 'running', ?, 0, 0, 0)",
    ),
    runUsage: db.prepare("UPDATE runs SET tokens = COALESCE(tokens, 0) + ?, turns = COALESCE(turns, 0) + 1 WHERE id = ?"),
    runModel: db.prepare("UPDATE runs SET model = COALESCE(?, model), provider = COALESCE(?, provider) WHERE id = ?"),
    runShown: db.prepare("UPDATE runs SET shown = 1 WHERE id = ? AND shown = 0"),
    setSdkRun: db.prepare("UPDATE runs SET sdk_run_id = ? WHERE id = ?"),
    finishRun: db.prepare("UPDATE runs SET status = ?, error = ?, ended_at = ? WHERE id = ?"),
    runningRuns: db.prepare("SELECT * FROM runs WHERE status = 'running'"),
    getKv: db.prepare("SELECT value FROM kv WHERE key = ?"),
    deleteKv: db.prepare("DELETE FROM kv WHERE key = ?"),
    kvRange: db.prepare("SELECT key, value FROM kv WHERE key >= ? AND key < ?"),
    setKv: db.prepare(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ),
  };

  const tableExists = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  // chats.active_at, at most once per chat every ACTIVE_EVERY_MS (an open or an event; the archive
  // mover needs days, not minutes). ponytail: process-wide memo capped at 50 000 chats, oldest dropped.
  const ACTIVE_EVERY_MS = 10 * 60_000;
  const activeWritten = new Map();
  const touchActive = (chatId) => {
    const t = Date.now();
    if (t - (activeWritten.get(chatId) || 0) < ACTIVE_EVERY_MS) return false;
    activeWritten.delete(chatId);
    activeWritten.set(chatId, t);
    if (activeWritten.size > 50_000) activeWritten.delete(activeWritten.keys().next().value);
    q.touchActive.run(new Date(t).toISOString(), chatId);
    return true;
  };
  const tableExistsIn = (schema, name) => Boolean(db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(name));

  const RAW_BYTES = Symbol.for("griffin.rawEventBytes");
  const rowToEvent = (row) => {
    const ev = {
      id: row.id,
      runId: row.run_id,
      type: row.type,
      data: JSON.parse(row.data),
      at: row.at,
    };
    Object.defineProperty(ev, RAW_BYTES, { value: typeof row.data === "string" ? row.data.length : 0 });
    return ev;
  };

  // The first event id whose time is at or after iso (n+1 when none): a binary search over the
  // primary key, a few dozen point reads however large the table is.
  const firstIdAtOrAfter = (iso) => {
    const bounds = db.prepare("SELECT (SELECT MIN(id) FROM events) AS lo, (SELECT MAX(id) FROM events) AS hi").get(); // both in one SELECT scan the whole index
    if (bounds?.lo == null) return 0;
    const atOf = db.prepare("SELECT id, at FROM events WHERE id >= ? ORDER BY id LIMIT 1");
    let lo = bounds.lo;
    let hi = bounds.hi + 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const row = atOf.get(mid);
      if (!row || row.at >= iso) hi = mid;
      else lo = row.id + 1;
    }
    return lo;
  };

  // In-memory cache of the kv table: point reads and prefix scans sit on almost every request
  // (settings, routing, the chat list's kept: messages, the inbox). Reading and JSON-parsing the
  // 13.5 MB kept: prefix alone cost ~0.4 s per request on a busy install (2026-12-17). Written through on
  // set/delete. Cached values are deep-frozen once when they enter the cache, so kvWithPrefix hands
  // the same objects out on every call (no per-call deep copy of the 13.5 MB kept: prefix); a caller
  // that tries to change one gets a TypeError instead of silently changing the cache. getKv still
  // hands out a private copy: its callers commonly edit the value and write it back.
  const kvValues = new Map(); // key -> parsed, frozen value (null when no row)
  const kvPrefixes = new Map(); // prefix -> Map(key -> parsed, frozen value) for kvWithPrefix
  // Another connection (the search worker, a restore) bumps data_version; this connection's own
  // writes go through the cache. One prepared statement: this runs on every kv read.
  const kvVersionStmt = db.prepare("PRAGMA data_version");
  let kvDataVersion = kvVersionStmt.get().data_version;
  // Asked once per synchronous stretch (one page of the engines list read kv tens of thousands of
  // times: 0.5 s of this PRAGMA alone); the microtask runs before anything else can come in.
  let kvChecked = false;
  const syncKvVersion = () => {
    if (kvChecked) return;
    kvChecked = true;
    queueMicrotask(() => { kvChecked = false; });
    const ver = kvVersionStmt.get().data_version;
    if (ver !== kvDataVersion) {
      kvDataVersion = ver;
      kvValues.clear();
      kvPrefixes.clear();
    }
  };
  const KV_VALUES_MAX = 12_000;
  const KV_PREFIXES_MAX = 64;
  const deepFreeze = (value) => {
    if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
    for (const inner of Object.values(value)) deepFreeze(inner);
    return Object.freeze(value);
  };
  const kvClone = (value) => (value !== null && typeof value === "object" ? structuredClone(value) : value);
  const kvRemember = (key, value) => {
    kvValues.delete(key);
    kvValues.set(key, value);
    if (kvValues.size > KV_VALUES_MAX) kvValues.delete(kvValues.keys().next().value);
  };
  // A row was written behind the cache (raw SQL on this connection): drop what the cache knows of
  // it — the point value and every prefix map that would hold it (read again whole on next use).
  // Not a delete: the row may well exist (linkChat's INSERT OR IGNORE).
  const kvForget = (key) => {
    kvValues.delete(key);
    for (const prefix of [...kvPrefixes.keys()]) if (String(key).startsWith(prefix)) kvPrefixes.delete(prefix);
  };

  const pendingEvents = new Map(); // chatId -> { runId, type, text, at, timer, tries }: see appendEvent
  const insertEvent = (...args) => store._insertEventRow(...args);
  const PENDING_RETRY_MS = 500;
  const PENDING_MAX_TRIES = 20;
  // Writes the held piece of one chat. Removed from pendingEvents BEFORE insertEvent so a re-entrant
  // store read triggered synchronously by bus.emit("event") inside _insertEventRow can never flush the
  // same piece again (which caused 800x duplicate rows until Maximum call stack size exceeded).
  // A failed SQLite write (before the row is inserted) re-queues the piece for retry.
  const writePending = (chatId) => {
    const held = pendingEvents.get(chatId);
    if (!held) return true;
    clearTimeout(held.timer);
    pendingEvents.delete(chatId);
    let inserted = false;
    try {
      insertEvent(chatId, held.runId, held.type, { text: held.text }, held.at, () => { inserted = true; });
    } catch (error) {
      if (inserted) throw error;
      held.tries = (held.tries || 0) + 1;
      if (held.tries >= PENDING_MAX_TRIES) {
        console.error(`[db] dropped a held ${held.type} piece of chat ${chatId} after ${held.tries} failed writes: ${error?.message || error}`);
        return true;
      }
      const newer = pendingEvents.get(chatId);
      if (newer && newer.runId === held.runId && newer.type === held.type) {
        clearTimeout(newer.timer);
        held.text += newer.text;
      }
      held.timer = setTimeout(() => writePending(chatId), PENDING_RETRY_MS);
      held.timer.unref?.();
      pendingEvents.set(chatId, held);
      console.error(`[db] held ${held.type} piece of chat ${chatId} not written yet (try ${held.tries}): ${error?.message || error}`);
      return false;
    }
    return true;
  };
  const HELD_UNWRITTEN = "an earlier streamed piece of this chat could not be written yet";
  // The server says how a chat's model is written (setModelResolver); without one it is kept as given.
  let resolveModel = (model) => model;
  // A model as it is stored on a chat, with the account it moves the chat to when a bare one got its account.
  const modelToWrite = (model, provider) => {
    const written = model ? resolveModel(model, provider) : model;
    const account = written !== model ? splitModel(written)?.provider : null;
    return { model: written, provider: account ? normalizeProvider(account) : null };
  };
  // The turns a run of events holds, oldest first (priorTurns).
  const turnsOf = (events, withData) => {
    const turns = [];
    let current = null;
    for (const event of events) {
      if (event.type === "user") {
        const text = String(event.data?.text || "").trim();
        if (text) turns.push({ role: "user", content: text, eventId: event.id, data: event.data });
        current = null;
      } else if (event.type === "user.queue" && (event.data?.state === "dropped" || event.data?.state === "removed")) {
        // A queued message a Stop dropped, or the owner removed from the queue, never reached the agent.
        const at = turns.findIndex((t) => t.eventId === event.data.userEventId);
        if (at >= 0) turns.splice(at, 1);
      } else if (event.type === "text") {
        const delta = String(event.data?.text || "");
        if (!delta) continue;
        if (!current || current.role !== "assistant" || current.runId !== event.runId) {
          current = { role: "assistant", content: "", runId: event.runId };
          turns.push(current);
        }
        current.content += delta;
      }
    }
    return turns
      .map(({ role, content, eventId, data }) => {
        const clean = (role === "assistant" && content.length >= 120 ? healRepeatedStream(content) : content).trim();
        return withData && role === "user" ? { role, content: clean, event: { id: eventId, data } } : { role, content: clean };
      })
      .filter((t) => t.content);
  };
  const store = {
    db,
    bus,

    setModelResolver(resolve) {
      resolveModel = resolve;
    },
    // A model as the router reads it: «account:model» for a bare one, null when no account serves it.
    chatModel(model, provider = null) {
      return model ? resolveModel(model, provider) : model;
    },

    createChat({
      title,
      model = null,
      mode = "agent",
      jobId = null,
      caller = "owner",
      agent = DEFAULT_AGENT,
      parentChatId = null,
      callChain = null,
      personId = null,
      provider = "cursor",
      sim = false,
      sideOf = null,
      userId = null,
    }) {
      const written = modelToWrite(model, provider);
      const chat = {
        id: randomUUID(),
        title: title.slice(0, 120),
        model: written.model,
        mode,
        jobId,
        caller: caller || "owner",
        agent: agent || DEFAULT_AGENT,
        parentChatId: parentChatId || null,
        callChain: callChain == null ? null : (typeof callChain === "string" ? callChain : JSON.stringify(callChain)),
        personId: personId || null,
        provider: written.provider || normalizeProvider(provider),
        sim: sim ? 1 : 0,
        sideOf: sideOf || null,
        userId: userId || null,
        at: now(),
      };
      q.insertChat.run(chat);
      // Peer children stay out of the sidebar (same idea as job chats).
      if (!chat.parentChatId && !chat.sim && !chat.sideOf) bus.emit("chats", { type: "created", chatId: chat.id, userId: chat.userId });
      return store.getChat(chat.id);
    },

    // The app user a chat belongs to (its own user_id, else its parent's or main chat's, up the
    // chain); null for the owner's chats.
    chatUserId(chatId) {
      const seen = new Set();
      for (let id = chatId; id && !seen.has(id); ) {
        seen.add(id);
        const chat = q.getChat.get(id);
        if (!chat) return null;
        if (chat.user_id) return chat.user_id;
        id = chat.parent_chat_id || chat.side_of || null;
      }
      return null;
    },

    // Walk parent_chat_id to the owner-facing root (for ask_owner routing).
    rootChatId(chatId) {
      let id = chatId;
      const seen = new Set();
      while (id && !seen.has(id)) {
        seen.add(id);
        const chat = q.getChat.get(id);
        if (!chat?.parent_chat_id) return id;
        id = chat.parent_chat_id;
      }
      return chatId;
    },

    // Chats on a repo (worktrees.mjs sweep): id and whether archived.
    listRepoChats() {
      return db.prepare("SELECT id, archived FROM chats WHERE repo IS NOT NULL").all().map((row) => ({ ...row }));
    },

    listChatsWithTree() {
      return db.prepare("SELECT id, repo, worktree_path FROM chats WHERE repo IS NOT NULL AND worktree_path IS NOT NULL").all().map((row) => ({ ...row }));
    },

    // Live owner chats holding a worktree, with their own and their side chats' last activity (the
    // idle-archive sweep, idle-archive.mjs). Pinned chats are never candidates.
    listWorktreeChats() {
      return db
        .prepare(`SELECT c.id, c.updated_at, (SELECT MAX(s.updated_at) FROM chats s WHERE s.side_of = c.id) AS side_updated_at FROM chats c
          WHERE c.archived = 0 AND c.pinned = 0 AND c.worktree_path IS NOT NULL AND c.parent_chat_id IS NULL AND c.side_of IS NULL
            AND c.job_id IS NULL AND c.sim = 0 AND COALESCE(c.caller, 'owner') = 'owner'`)
        .all()
        .map((row) => ({ ...row }));
    },

    // Chats working in this chat's worktree directly: its side chats and its forks (app.mjs kv
    // fork-of:), archived or not (tree-borrowers.mjs).
    listTreeBorrowers(chatId) {
      return db
        .prepare(`SELECT id, archived FROM chats WHERE side_of = ?
          OR id IN (SELECT substr(key, 9) FROM kv WHERE key >= 'fork-of:' AND key < 'fork-of;' AND value = ?)`)
        .all(String(chatId), JSON.stringify(String(chatId)))
        .map((row) => ({ ...row }));
    },

    // Side chats of a chat, newest first, with their latest run status.
    listSideChats(chatId) {
      return db
        .prepare(`SELECT c.*, r.status AS run_status FROM chats c LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE chat_id = c.id ORDER BY started_at DESC LIMIT 1) WHERE c.side_of = ? ORDER BY c.created_at DESC LIMIT 100`)
        .all(String(chatId))
        .map((row) => ({ ...row }));
    },

    // --- suggestions (chat_suggest): a proposed new chat, started or dismissed by the owner ---
    // A change rides the "chats" channel: the sidebar reloads its list and the suggestions with it.

    // --- Telegram send ledger (telegram-ledger.mjs) ---

    recordTelegramSend({ peerId, chatId = null, messageId = null, at = null }) {
      db.prepare("INSERT INTO telegram_sends (peer_id, chat_id, message_id, at) VALUES (?, ?, ?, ?)").run(String(peerId), chatId, messageId == null ? null : Number(messageId), at || now());
    },

    /** Newest first: [{peerId, chatId, title, messageId, at}]; title is null once the chat is gone. */
    listTelegramSends({ peerId, limit = 20 } = {}) {
      return db
        .prepare("SELECT s.peer_id AS peerId, s.chat_id AS chatId, c.title AS title, s.message_id AS messageId, s.at AS at FROM telegram_sends s LEFT JOIN chats c ON c.id = s.chat_id WHERE s.peer_id = ? ORDER BY s.id DESC LIMIT ?")
        .all(String(peerId), Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 500));
    },

    // --- Telegram inbox items (telegram-inbox.mjs) ---

    addInboxItem({ peerId, text, meta = null }) {
      const info = db
        .prepare("INSERT INTO inbox_items (peer_id, text, status, created_at, meta) VALUES (?, ?, 'pending', ?, ?)")
        .run(String(peerId), text, now(), meta ? JSON.stringify(meta) : null);
      return Number(info.lastInsertRowid);
    },

    getInboxItem(id) {
      return db.prepare("SELECT * FROM inbox_items WHERE id = ?").get(Math.trunc(Number(id)) || 0) || null;
    },

    /** The oldest pending item of each peer, oldest first: one row per peer, however long its backlog. */
    pendingInboxHeads() {
      return db
        .prepare("SELECT * FROM inbox_items WHERE id IN (SELECT MIN(id) FROM inbox_items WHERE status = 'pending' GROUP BY peer_id) ORDER BY id ASC")
        .all();
    },

    setInboxItemMeta(id, meta) {
      db.prepare("UPDATE inbox_items SET meta = ? WHERE id = ?").run(JSON.stringify(meta || {}), id);
    },

    listInboxItems({ status = null, limit = 100 } = {}) {
      return db.prepare("SELECT * FROM inbox_items WHERE (@status IS NULL OR status = @status) ORDER BY id ASC LIMIT @limit").all({ status, limit });
    },

    /** One sender's latest items, oldest first, and how many there are in all. */
    peerInboxItems(peerId, { limit = 200 } = {}) {
      const rows = db.prepare("SELECT * FROM inbox_items WHERE peer_id = ? ORDER BY id DESC LIMIT ?").all(String(peerId), limit).reverse();
      const { total } = db.prepare("SELECT COUNT(*) AS total FROM inbox_items WHERE peer_id = ?").get(String(peerId));
      return { rows, total };
    },

    /** Per sender: item count, open (pending / in flight) count and the latest item id; latest first. */
    inboxPeers({ limit = 200 } = {}) {
      return db
        .prepare("SELECT peer_id AS peerId, COUNT(*) AS count, SUM(status IN ('pending', 'delivered')) AS open, MAX(id) AS lastId FROM inbox_items GROUP BY peer_id ORDER BY lastId DESC LIMIT ?")
        .all(limit);
    },

    /** Ids of one chat's suggestions made in [from, to] (ISO times), oldest first. */
    suggestionsFromChatBetween(chatId, from, to) {
      return db
        .prepare("SELECT id FROM suggestions WHERE from_chat_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at, rowid")
        .all(String(chatId || ""), String(from), String(to))
        .map((row) => row.id);
    },

    /** pending (re-queued) | delivered (one more attempt) | done | failed. */
    setInboxItem(id, status, at = null) {
      if (status === "pending") return void db.prepare("UPDATE inbox_items SET status = 'pending' WHERE id = ?").run(id);
      const column = status === "delivered" ? "delivered_at" : "done_at";
      const bump = status === "delivered" ? ", attempts = attempts + 1" : "";
      db.prepare(`UPDATE inbox_items SET status = ?, ${column} = ?${bump} WHERE id = ?`).run(status, at || now(), id);
    },

    createSuggestion({ fromChatId = null, title, tldr = "", prompt, repo = null, model = null }) {
      const id = randomUUID();
      db.prepare(
        "INSERT INTO suggestions (id, from_chat_id, title, tldr, prompt, repo, model, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)",
      ).run(id, fromChatId, title, tldr, prompt, repo || null, model || null, now());
      bus.emit("chats", { type: "suggestions", id });
      return store.getSuggestion(id);
    },

    getSuggestion(id) {
      const row = db
        .prepare("SELECT s.*, c.title AS from_chat_title FROM suggestions s LEFT JOIN chats c ON c.id = s.from_chat_id WHERE s.id = ?")
        .get(String(id || ""));
      return row ? { ...row } : null;
    },

    listSuggestions({ status = null, limit = 200 } = {}) {
      return db
        .prepare(
          "SELECT s.*, c.title AS from_chat_title FROM suggestions s LEFT JOIN chats c ON c.id = s.from_chat_id WHERE (@status IS NULL OR s.status = @status) ORDER BY s.created_at DESC, s.rowid DESC LIMIT @limit",
        )
        .all({ status: status || null, limit })
        .map((row) => ({ ...row }));
    },

    // open -> started | dismissed, once. Returns the updated row, or null when it was not open.
    settleSuggestion(id, status, startedChatId = null) {
      const changes = db
        .prepare("UPDATE suggestions SET status = ?, started_chat_id = ? WHERE id = ? AND status = 'open'")
        .run(status, startedChatId, String(id || "")).changes;
      if (!changes) return null;
      bus.emit("chats", { type: "suggestions", id });
      return store.getSuggestion(id);
    },

    listChildChatIds(parentChatId) {
      return q.listChildChats.all(parentChatId).map((row) => row.id);
    },
    listChatsForPerson(personId, { archived = false } = {}) {
      return db.prepare(`SELECT c.*, r.status AS run_status, r.started_at AS run_started_at FROM chats c LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE chat_id = c.id ORDER BY started_at DESC LIMIT 1) WHERE c.person_id = ? AND c.archived = ? ORDER BY c.updated_at DESC LIMIT 200`).all(String(personId), archived ? 1 : 0).map((row) => ({ ...row }));
    },

    // Everything that hangs off a chat, for job retention and job deletion.
    deleteChat(id) {
      for (const childId of store.listChildChatIds(id)) store.deleteChat(childId);
      for (const side of store.listSideChats(id)) store.deleteChat(side.id);
      for (const sql of [
        "DELETE FROM integration_links WHERE chat_id = ?",
        "DELETE FROM thread_links WHERE chat_id = ?",
        "DELETE FROM chat_refs WHERE chat_id = ?",
        "DELETE FROM shares WHERE chat_id = ?",
        "DELETE FROM private_shares WHERE chat_id = ?",
        "DELETE FROM media WHERE chat_id = ?",
        "DELETE FROM charts WHERE chat_id = ?",
        "DELETE FROM events WHERE chat_id = ?",
        ...(archived ? ["DELETE FROM archive.events WHERE chat_id = ?"] : []),
        "DELETE FROM runs WHERE chat_id = ?",
        "DELETE FROM tool_spill WHERE chat_id = ?",
        "DELETE FROM timeline_snaps WHERE chat_id = ?",
        "UPDATE job_runs SET chat_id = NULL WHERE chat_id = ?",
        "UPDATE suggestions SET from_chat_id = NULL WHERE from_chat_id = ?",
        // A2A tasks are the chat's events seen by a peer: nothing left to show once they are gone.
        "DELETE FROM tasks WHERE chat_id = ?",
        // A «بعداً» note for this chat stays: it is the owner's own text, and running it fails
        // visibly (the inbox shows it) instead of losing it.
        "UPDATE notes SET started_chat_id = NULL WHERE started_chat_id = ?",
      ]) db.prepare(sql).run(id);
      // Tables made by other modules on the same file: pointed elsewhere, kept as history.
      for (const [table, sql] of [
        ["incidents", "UPDATE incidents SET chat_id = NULL WHERE chat_id = ?"],
        ["case_entries", "UPDATE case_entries SET chat_id = NULL WHERE chat_id = ?"],
        ["work_cases", "UPDATE work_cases SET owner_chat_id = NULL WHERE owner_chat_id = ?"],
      ]) {
        if (!tableExists(table)) continue;
        try {
          db.prepare(sql).run(id);
        } catch {
          /* an older shape of that table, without the column */
        }
      }
      for (const prefix of CHAT_KV_PREFIXES) {
        const k = `${prefix}${id}`;
        q.deleteKv.run(k);
        kvRemember(k, null);
        for (const [p, map] of kvPrefixes) if (k.startsWith(p)) map.delete(k);
      }
      const chat = q.getChat.get(id);
      const changes = db.prepare("DELETE FROM chats WHERE id = ?").run(id).changes;
      // The row as it was: the runner closes its engine session, index.mjs drops its attachment folder.
      if (changes) bus.emit("chats", { type: "deleted", chatId: id, chat: chat ? { ...chat } : null });
      return changes;
    },

    /**
     * Background clean-up (never on a request): per-chat kv rows whose chat no longer exists — left
     * by deletes from before deleteChat knew a prefix, or a delete path that bypassed it. Only keys
     * that are exactly <prefix><uuid> of a missing chat; archived chats keep theirs. Returns the count.
     */
    sweepOrphanChatKv() {
      let removed = 0;
      const del = db.prepare(`DELETE FROM kv WHERE key >= ? AND key < ? AND length(key) = ? AND substr(key, ?) NOT IN (SELECT id FROM chats)`);
      for (const prefix of CHAT_KV_SWEEP_PREFIXES) {
        const n = del.run(prefix, `${prefix}￿`, prefix.length + 36, prefix.length + 1).changes;
        if (n) {
          removed += n;
          kvValues.clear();
          kvPrefixes.delete(prefix);
        }
      }
      return removed;
    },

    /**
     * Background clean-up: «چرا؟» rule texts no manifest event points at any more (their chats were
     * deleted). Reads the manifest events in id chunks with a pause between them, and stops early as
     * soon as every blob older than `startedAt` has been seen; only blobs older than the scan's start can go.
     */
    async gcOrphanBlobs({ chunk = 10_000, pause = () => new Promise((resolve) => setTimeout(resolve, 0)) } = {}) {
      const startedAt = now();
      const candidates = new Set(
        db.prepare("SELECT hash FROM blobs WHERE created_at < ?").all(startedAt).map((r) => r.hash),
      );
      if (!candidates.size) return 0;
      const top = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM events").get().id;
      const step = db.prepare("SELECT json_extract(data, '$.rules.hash') AS hash FROM events WHERE id > ? AND id <= ? AND type = 'manifest'");
      for (let from = 0; from < top && candidates.size > 0; from += chunk) {
        for (const row of step.iterate(from, from + chunk)) if (row.hash) candidates.delete(row.hash);
        if (pause) await pause();
      }
      if (!candidates.size) return 0;
      // What was written while it paused, and the archive, read in the same tick as the delete.
      for (const row of step.iterate(top, Number.MAX_SAFE_INTEGER)) if (row.hash) candidates.delete(row.hash);
      if (archived) for (const row of db.prepare("SELECT json_extract(data, '$.rules.hash') AS hash FROM archive.events WHERE type = 'manifest'").iterate()) if (row.hash) candidates.delete(row.hash);
      if (!candidates.size) return 0;
      const del = db.prepare("DELETE FROM blobs WHERE hash = ? AND created_at < ?");
      let removed = 0;
      for (const hash of candidates) removed += del.run(hash, startedAt).changes;
      return removed;
    },

    /**
     * Applies deletions found off-thread by `findSweepCandidates` (sweep-worker.mjs) in <1 ms on the
     * main connection: re-verifies missing chats for kv keys (updating kv caches via deleteKv) and
     * checks only manifest events written after `top` before deleting orphan blobs.
     */
    applySweepCandidates({ kvKeys = [], blobHashes = [], top = 0, startedAt, moves } = {}) {
      let kvRemoved = 0;
      for (const key of kvKeys) {
        if (typeof key !== "string") continue;
        const colon = key.indexOf(":");
        if (colon < 0) continue;
        const prefix = key.slice(0, colon + 1);
        const chatId = key.slice(colon + 1);
        if (!CHAT_KV_SWEEP_PREFIXES.includes(prefix) || chatId.length !== 36) continue;
        if (!q.getChat.get(chatId) && q.getKv.get(key)) {
          store.deleteKv(key);
          kvRemoved += 1;
        }
      }
      let blobsRemoved = 0;
      // A batch moved rows between the files during the scan: its blob list may miss one (next sweep).
      if (blobHashes.length && startedAt && (moves === undefined || (archived && movesSoFar(db) === moves))) {
        const remaining = new Set(blobHashes);
        const tail = db.prepare("SELECT json_extract(data, '$.rules.hash') AS hash FROM events WHERE id > ? AND type = 'manifest'");
        for (const row of tail.iterate(Number(top) || 0)) {
          if (row.hash) remaining.delete(row.hash);
        }
        if (remaining.size) {
          const del = db.prepare("DELETE FROM blobs WHERE hash = ? AND created_at < ?");
          for (const hash of remaining) blobsRemoved += del.run(hash, String(startedAt)).changes;
        }
      }
      return { kv: kvRemoved, blobs: blobsRemoved };
    },

    getChat(id) {
      const row = q.getChat.get(id);
      return row ? { ...row } : null;
    },

    listChats({ archived = false, userId = null } = {}) {
      if (userId) return q.listUserChats.all({ userId: String(userId), archived: archived ? 1 : 0 }).map((row) => ({ ...row }));
      return q.listChats.all({ archived: archived ? 1 : 0 }).map((row) => ({ ...row }));
    },

    archiveStamp({ userId = null } = {}) {
      const row = userId
        ? db.prepare("SELECT COUNT(*) AS n, MAX(updated_at) AS at FROM chats WHERE user_id = ? AND archived = 1 AND side_of IS NULL AND sim = 0").get(String(userId))
        : db.prepare("SELECT COUNT(*) AS n, MAX(updated_at) AS at FROM chats WHERE user_id IS NULL AND archived = 1 AND side_of IS NULL AND sim = 0").get();
      return `${row.n}|${row.at || ""}`;
    },

    listChatsBySource({ archived = false, userId = null } = {}) {
      if (userId) return q.listUserChats.all({ userId: String(userId), archived: archived ? 1 : 0 }).map((row) => ({ ...row }));
      return q.listChatsBySource.all({ archived: archived ? 1 : 0 }).map((row) => ({ ...row }));
    },

    // All peer-call child chats (ask_agent/delegate), newest first, with latest run status.
    listChildChatsAll() {
      return q.childChatsWithStatus.all().map((row) => ({ ...row }));
    },

    // One parent's children (newest first, at most `limit`), with `total` like childChatsByParent's
    // lists: opening a chat no longer reads every child chat of the install (~1000 rows, 50-70 ms).
    listChildChatsOf(parentId, limit = 30) {
      const list = q.childChatsOf.all(String(parentId), limit).map((row) => ({ ...row }));
      return Object.assign(list, { total: q.countChildChats.get(String(parentId)).n });
    },

    /** Point a chat at things elsewhere. Input is cleaned: kind like a module id, ref a plain id, a short title; the same ref twice is one. */
    addChatRefs(chatId, refs) {
      const insert = db.prepare("INSERT OR IGNORE INTO chat_refs (chat_id, kind, ref, title, created_at) VALUES (?, ?, ?, ?, ?)");
      let added = 0;
      for (const r of Array.isArray(refs) ? refs.slice(0, 20) : []) {
        const kind = String(r?.kind || "");
        const ref = String(r?.ref || "");
        if (!/^[a-z][a-z0-9-]{1,31}$/.test(kind) || !/^[\w.-]{1,80}$/.test(ref)) continue;
        added += insert.run(String(chatId), kind, ref, String(r?.title || "").replace(/\s+/g, " ").trim().slice(0, 200), new Date().toISOString()).changes;
      }
      return added;
    },
    /** Take one ref off a chat; the chat and its other refs stay. Returns how many went (0 or 1). */
    removeChatRef(chatId, kind, ref) {
      return db.prepare("DELETE FROM chat_refs WHERE chat_id = ? AND kind = ? AND ref = ?").run(String(chatId), String(kind), String(ref)).changes;
    },
    /** What one chat points at: [{ kind, ref, title }], oldest first. */
    chatRefsOf(chatId) {
      return db.prepare("SELECT kind, ref, title FROM chat_refs WHERE chat_id = ? ORDER BY created_at, rowid").all(String(chatId)).map((r) => ({ ...r }));
    },
    /** For one kind: { ref: [{ id, title, archived, updatedAt }] } — the chats about each thing, newest first. */
    chatsByRefKind(kind) {
      const out = {};
      const rows = db.prepare("SELECT r.ref, r.title AS ref_title, c.id, c.title, c.archived, c.updated_at FROM chat_refs r JOIN chats c ON c.id = r.chat_id WHERE r.kind = ? ORDER BY c.updated_at DESC").all(String(kind));
      for (const r of rows) (out[r.ref] ||= []).push({ id: r.id, title: r.title, archived: r.archived ? 1 : 0, updatedAt: r.updated_at, refTitle: r.ref_title });
      return out;
    },
    /** The chats a module owns (chats.module), archived ones too: id, title, group. */
    listModuleChats(moduleId) {
      return db.prepare("SELECT id, title, group_id, archived FROM chats WHERE module = ?").all(String(moduleId)).map((row) => ({ ...row }));
    },

    listGroups({ userId = null } = {}) {
      if (userId) return db.prepare("SELECT id, name, position, user_id FROM chat_groups WHERE user_id = ? ORDER BY position, created_at").all(String(userId)).map((row) => ({ ...row }));
      return db.prepare("SELECT id, name, position FROM chat_groups WHERE user_id IS NULL ORDER BY position, created_at").all().map((row) => ({ ...row }));
    },
    getGroup(id, { userId = null } = {}) {
      const row = userId
        ? db.prepare("SELECT id, name, position, user_id FROM chat_groups WHERE id = ? AND user_id = ?").get(String(id), String(userId))
        : db.prepare("SELECT id, name, position FROM chat_groups WHERE id = ? AND user_id IS NULL").get(String(id));
      return row ? { ...row } : null;
    },
    createGroup(name, { userId = null } = {}) {
      const id = randomUUID();
      const { next } = userId
        ? db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS next FROM chat_groups WHERE user_id = ?").get(String(userId))
        : db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS next FROM chat_groups WHERE user_id IS NULL").get();
      db.prepare("INSERT INTO chat_groups (id, name, position, user_id, created_at) VALUES (?, ?, ?, ?, ?)").run(id, name, next, userId ? String(userId) : null, now());
      bus.emit("chats", { type: "groups", userId: userId || null });
      return store.getGroup(id, { userId });
    },
    renameGroup(id, name, { userId = null } = {}) {
      const res = userId
        ? db.prepare("UPDATE chat_groups SET name = ? WHERE id = ? AND user_id = ?").run(name, String(id), String(userId))
        : db.prepare("UPDATE chat_groups SET name = ? WHERE id = ? AND user_id IS NULL").run(name, String(id));
      if (!res.changes) return null;
      bus.emit("chats", { type: "groups", userId: userId || null });
      return store.getGroup(id, { userId });
    },
    orderGroups(order, { userId = null } = {}) {
      const ids = store.listGroups({ userId }).map((g) => g.id);
      const list = Array.isArray(order) ? order.map(String) : [];
      const named = list.filter((id) => id !== "none");
      if (new Set(list).size !== list.length || named.length !== ids.length || !named.every((id) => ids.includes(id)) || list.length - named.length > 1) return false;
      const set = userId
        ? db.prepare("UPDATE chat_groups SET position = ? WHERE id = ? AND user_id = ?")
        : db.prepare("UPDATE chat_groups SET position = ? WHERE id = ? AND user_id IS NULL");
      db.exec("BEGIN IMMEDIATE");
      try {
        named.forEach((id, index) => (userId ? set.run(index, id, String(userId)) : set.run(index, id)));
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      const loose = list.indexOf("none");
      const kvKey = userId ? `groups-loose-at:user:${userId}` : "groups-loose-at";
      store.setKv(kvKey, loose < 0 ? null : loose);
      bus.emit("chats", { type: "groups", userId: userId || null });
      return true;
    },
    looseGroupAt({ userId = null } = {}) {
      const kvKey = userId ? `groups-loose-at:user:${userId}` : "groups-loose-at";
      const at = store.getKv(kvKey);
      return Number.isInteger(at) && at >= 0 ? at : null;
    },
    deleteGroup(id, { userId = null } = {}) {
      if (!store.getGroup(id, { userId })) return false;
      db.prepare("UPDATE chats SET group_id = NULL WHERE group_id = ?").run(String(id));
      db.prepare("DELETE FROM chat_groups WHERE id = ?").run(String(id));
      bus.emit("chats", { type: "groups", userId: userId || null });
      return true;
    },

    updateChat(id, patch) {
      const current = store.getChat(id);
      if (!current) return null;
      if (patch.model) {
        const written = modelToWrite(patch.model, patch.provider || current.provider);
        patch = { ...patch, model: written.model, ...(written.provider ? { provider: written.provider } : {}) };
      }
      const allowed = { title: "title", pinned: "pinned", archived: "archived", model: "model", mode: "mode", personId: "person_id", agent: "agent", provider: "provider", effort: "effort", runsOn: "runs_on", repo: "repo", worktreePath: "worktree_path", groupId: "group_id", module: "module" };
      const sets = [];
      const values = [];
      for (const [key, column] of Object.entries(allowed)) {
        if (!(key in patch)) continue;
        sets.push(`${column} = ?`);
        const value = patch[key];
        values.push(typeof value === "boolean" ? Number(value) : value);
      }
      if (!sets.length) return current;
      // Pinning or unarchiving a job run makes it the owner's (unpinning later does not hide it);
      // archiving lets it go again, so the clean-up of old runs can remove it.
      if (current.job_id && (patch.pinned === true || (patch.archived === false && current.archived))) sets.push("job_kept = 1");
      else if (current.job_id && patch.archived === true) sets.push("job_kept = 0");
      const agentChanged = "agent" in patch && patch.agent && patch.agent !== current.agent;
      const providerChanged = "provider" in patch && patch.provider && patch.provider !== current.provider;
      if (agentChanged || providerChanged) {
        // Drop the SDK session handle so the next run creates under the new persona/provider.
        sets.push("agent_id = ?");
        values.push(null);
      }
      db.prepare(`UPDATE chats SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
      // Archiving keeps kept:/runq: (unarchiving brings the held messages back; a running chat's
      // turn survives): the inbox skips archived chats, and sweepOrphanChatKv clears deleted ones.
      bus.emit("chats", { type: "updated", chatId: id });
      return store.getChat(id);
    },

    // The owner wrote in or answered in a job run: it stays in the chat list until archived.
    keepJobChat(id) {
      if (db.prepare("UPDATE chats SET job_kept = 1 WHERE id = ? AND job_id IS NOT NULL AND job_kept = 0").run(id).changes) {
        bus.emit("chats", { type: "updated", chatId: id });
      }
    },

    setAgentId(chatId, agentId) {
      q.setAgent.run(agentId, chatId);
    },

    // Record an agent that performed work in a root chat (for sidebar glyphs).
    noteAgentWork(chatId, agentId) {
      if (!chatId || !agentId) return;
      const rootId = store.rootChatId(chatId);
      const chat = store.getChat(rootId);
      if (!chat || chat.parent_chat_id) return;
      const list = parseAgentsWorked(chat.agents_worked);
      if (list.includes(agentId)) return;
      list.push(agentId);
      q.setAgentsWorked.run(JSON.stringify(list), rootId);
      bus.emit("chats", { type: "updated", chatId: rootId });
    },

    // Agents that worked in this chat: persisted list, else current + peer children.
    agentsWorked(chat) {
      if (!chat) return [];
      const stored = parseAgentsWorked(chat.agents_worked);
      if (stored.length) return stored;
      const ids = [];
      const self = chat.agent || DEFAULT_AGENT;
      if (self) ids.push(self);
      for (const row of q.listChildAgents.all(chat.id)) {
        if (row.agent && !ids.includes(row.agent)) ids.push(row.agent);
      }
      return ids;
    },

    // Rewind: drop this event and everything after it, and detach the model session so the next run
    // starts clean (the openai provider reseeds prior context from the remaining events). The events
    // table is the source of truth, so truncating it is the rewind.
    rewindChat(chatId, fromEventId) {
      const chat = store.getChat(chatId);
      if (!chat) return null;
      db.prepare("DELETE FROM events WHERE chat_id = ? AND id >= ?").run(chatId, Number(fromEventId));
      if (archived) db.prepare("DELETE FROM archive.events WHERE chat_id = ? AND id >= ?").run(chatId, Number(fromEventId));
      db.prepare("UPDATE chats SET agent_id = NULL WHERE id = ?").run(chatId);
      // Anything folded from the dropped rows is stale now (timeline-cache.mjs).
      bus.emit("events.rewritten", chatId);
      bus.emit("chats", { type: "updated", chatId });
      return store.getChat(chatId);
    },

    // Prior conversation as plain role/content turns, for reseeding a fresh session after a rewind
    // or an agent switch. Owner/user messages and the agent's delivered text only — no tool noise.
    // throughId: only events up to that one (a fork from an earlier reply).
    // withData: user turns also carry their event (id, data) — a fork copies who wrote each one.
    // Read back from the end, only as far as `limit` turns need: the whole log of a long chat (467k
    // events, nearly all thinking) held the server for 3.5 s at each fresh session.
    priorTurns(chatId, { limit = 40, throughId = null, withData = false, pageSize = 2000 } = {}) {
      const page = db.prepare("SELECT id, run_id, type, data, at FROM chat_events WHERE chat_id = ? AND id < ? AND type IN ('user', 'user.queue', 'text') ORDER BY id DESC LIMIT ?");
      store.flushPendingEvents();
      let events = [];
      let before = throughId ? Number(throughId) + 1 : Number.MAX_SAFE_INTEGER;
      for (let size = pageSize; ; size *= 2) {
        const rows = page.all(String(chatId), before, size);
        events = [...rows.map(rowToEvent).reverse(), ...events];
        const turns = turnsOf(events, withData);
        // More than `limit`: the oldest one, maybe cut by the page's edge, is never among those returned.
        if (rows.length < size || turns.length > limit) return turns.slice(-limit);
        before = rows.at(-1).id;
      }
    },

    // Streamed text and thinking arrive a few characters per event — 94% of the 7.1M rows on a busy install
    // (2026-10-29), folded one by one on every cold open. With coalesceMs, back-to-back pieces of one
    // chat, run and kind become one row (the fold appends them verbatim either way): written when
    // coalesceMs has passed since the first, before any other event of that chat, and before any
    // read through the store (flushPendingEvents), so order and reads stay as they were. A held
    // piece is returned without an id; only these two kinds are ever held.
    appendEvent(chatId, runId, type, data = {}) {
      if (coalesceMs > 0 && (type === "text" || type === "thinking") && typeof data?.text === "string" && Object.keys(data).length === 1) {
        const held = pendingEvents.get(chatId);
        if (held && held.runId === (runId ?? null) && held.type === type && held.text.length < COALESCE_MAX_CHARS) {
          held.text += data.text;
          return { id: null, runId, type, data, at: held.at };
        }
        if (held && !writePending(chatId)) throw new Error(HELD_UNWRITTEN);
        if (runId && type === "text") q.runShown.run(runId); // the doctor's «showed something», at once
        const at = now();
        const timer = setTimeout(() => writePending(chatId), coalesceMs);
        timer.unref?.();
        pendingEvents.set(chatId, { runId: runId ?? null, type, text: data.text, at, timer });
        return { id: null, runId, type, data, at };
      }
      if (pendingEvents.has(chatId) && !writePending(chatId)) throw new Error(HELD_UNWRITTEN);
      return insertEvent(chatId, runId, type, data, now());
    },

    // Writes every held text/thinking piece now (see appendEvent).
    flushPendingEvents() {
      for (const chatId of [...pendingEvents.keys()]) writePending(chatId);
    },

    _insertEventRow(chatId, runId, type, data = {}, at = now(), onInserted = null) {
      let info;
      try {
        info = q.insertEvent.run(chatId, runId, type, JSON.stringify(data), at);
      } catch (failure) {
        if (failure?.errcode !== 787) throw failure;
        return { id: 0, runId, type, data, at };
      }
      onInserted?.();
      if (archived) {
        touchActive(chatId);
        if (q.markSplit.run(chatId).changes) bus.emit("archive:warm", chatId); // the rest comes back now
      }
      const event = { id: Number(info.lastInsertRowid), runId, type, data, at };
      if (runId) {
        if (type === "usage") q.runUsage.run(usageTotal(data), runId);
        else if (type === "run.started" && (typeof data?.model === "string" && data.model || typeof data?.provider === "string" && data.provider)) {
          q.runModel.run(typeof data?.model === "string" && data.model ? data.model : null, typeof data?.provider === "string" && data.provider ? data.provider : null, runId);
        }
        else if (type === "text" || type === "tool.started") q.runShown.run(runId); // the doctor's «showed something»
      }
      bus.emit(`chat:${chatId}`, event);
      bus.emit("event", chatId, event);
      return event;
    },

    getTimelineSnap(chatId) {
      return db.prepare("SELECT fold, last_event_id, json_bytes, body FROM timeline_snaps WHERE chat_id = ?").get(chatId) || null;
    },
    // The same without the body (a multi-MB blob): what the boot warm-up checks.
    getTimelineSnapMeta(chatId) {
      return db.prepare("SELECT fold, last_event_id, json_bytes FROM timeline_snaps WHERE chat_id = ?").get(chatId) || null;
    },
    putTimelineSnap(chatId, { fold, lastEventId, jsonBytes, body }) {
      // Only while the chat and the event it stops at still exist: a snapshot written late (it is
      // made off the hot path) must not bring back a deleted chat's or a rewound log's fold.
      db.prepare("INSERT OR REPLACE INTO timeline_snaps (chat_id, fold, last_event_id, json_bytes, body, at) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM chat_events WHERE chat_id = ? AND id = ?)")
        .run(chatId, fold, lastEventId, jsonBytes, body, new Date().toISOString(), chatId, Number(lastEventId));
    },
    // One chat's snapshot, or all of them (a bulk rewrite of events names no chat).
    deleteTimelineSnap(chatId = null) {
      if (chatId) db.prepare("DELETE FROM timeline_snaps WHERE chat_id = ?").run(chatId);
      else db.prepare("DELETE FROM timeline_snaps").run();
    },
    hasEvent(chatId, id) {
      return Boolean(db.prepare("SELECT 1 AS x FROM chat_events WHERE chat_id = ? AND id = ?").get(chatId, Number(id)));
    },

    eventsAfter(chatId, afterId = 0, limit = 5000) {
      return q.eventsAfter.all(chatId, afterId, limit).map(rowToEvent);
    },

    // How many events a chat has after `afterId`, counted up to `limit` (bounded: the startup warm
    // asks this before loading a huge chat's snapshot or folding a big backlog, 2026-12-17).
    countEventsAfter(chatId, afterId = 0, limit = 2000) {
      const row = db
        .prepare("SELECT COUNT(*) AS n FROM (SELECT 1 FROM chat_events WHERE chat_id = ? AND id > ? LIMIT ?)")
        .get(String(chatId), Number(afterId) || 0, Number(limit) || 2000);
      return Number(row?.n) || 0;
    },

    // All events of a chat (after an id), in pages.
    *allEvents(chatId, afterId = 0) {
      let after = afterId;
      for (;;) {
        const rows = q.eventsAfter.all(chatId, after, 5000);
        for (const row of rows) yield rowToEvent(row);
        if (rows.length < 5000) return;
        after = rows.at(-1).id;
      }
    },

    // A chat's user events, newest first, read lazily in small pages (owner-chat-tools hopOf: how far
    // back the owner last wrote, without reading the chat's whole history).
    *userEventsDesc(chatId) {
      let before = Number.MAX_SAFE_INTEGER;
      const page = db.prepare("SELECT id, run_id, type, data, at FROM chat_events WHERE chat_id = ? AND id < ? AND type = 'user' ORDER BY id DESC LIMIT 50");
      for (;;) {
        const rows = page.all(String(chatId), before);
        for (const row of rows) yield rowToEvent(row);
        if (rows.length < 50) return;
        before = rows.at(-1).id;
      }
    },

    // The newest `n` user events among a chat's last `within` events, newest first. Types are read one
    // by one until n are found and the text only of those: a tool result's body spills over many pages,
    // and reading 600 bodies from a cold disk held the server up to 2.2 s per chat (2026-12-23).
    lastUserEvents(chatId, n = 2, within = 600) {
      const ids = [];
      for (const row of db.prepare("SELECT id, type FROM chat_events WHERE chat_id = ? ORDER BY id DESC LIMIT ?").iterate(String(chatId), within)) {
        if (row.type === "user" && ids.push(row.id) >= n) break;
      }
      const one = db.prepare("SELECT id, run_id, type, data, at FROM chat_events WHERE chat_id = ? AND id = ?");
      return ids.map((id) => one.get(String(chatId), id)).filter(Boolean).map(rowToEvent);
    },

    // One-time cleanup: rewrite events whose stored JSON is large with a sanitizer (e.g. image bytes
    // that older versions kept inside tool results). Returns how many rows changed.
    // Pass { afterId, uptoId } to scan only a bounded id slice instead of the whole multi-GB events table.
    compactLargeEvents(sanitize, minBytes = 64 * 1024, { afterId = 0, uptoId = null } = {}) {
      const rows = uptoId != null
        ? db.prepare("SELECT id, data FROM events WHERE id > ? AND id <= ? AND length(data) > ?").all(afterId, uptoId, minBytes)
        : afterId > 0
          ? db.prepare("SELECT id, data FROM events WHERE id > ? AND length(data) > ?").all(afterId, minBytes)
          : db.prepare("SELECT id, data FROM events WHERE length(data) > ?").all(minBytes);
      const update = db.prepare("UPDATE events SET data = ? WHERE id = ?");
      let changed = 0;
      for (const row of rows) {
        const next = JSON.stringify(sanitize(JSON.parse(row.data)));
        if (next.length < row.data.length) {
          update.run(next, row.id);
          changed += 1;
        }
      }
      if (changed) bus.emit("events.rewritten");
      return changed;
    },
    maxEventId() {
      return db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM events").get().id;
    },
    maxRunRowid() {
      return db.prepare("SELECT COALESCE(MAX(rowid), 0) AS id FROM runs").get().id;
    },
    /**
     * Bounded post-boot backfill of `runs.model` / `runs.provider` for historical runs recorded
     * before those columns existed (on a busy install, 6,030 runs in the 14-day accounting window had NULL
     * `provider`, causing `usageRows` to execute 6,030 synchronous random-I/O `events` lookups on
     * the main thread after every restart — 7-15 s stall). Processes at most `limit` runs per step.
     */
    backfillRunModelsStep({ afterRowid = 0, uptoRowid, limit = 80 } = {}) {
      const ceiling = uptoRowid ?? store.maxRunRowid();
      if (afterRowid >= ceiling) return { nextCursor: ceiling, updated: 0 };
      const rows = db
        .prepare(
          `SELECT rowid, id, chat_id AS chatId, model, provider
           FROM runs
           WHERE rowid > ? AND rowid <= ? AND (model IS NULL OR provider IS NULL)
           ORDER BY rowid
           LIMIT ?`,
        )
        .all(afterRowid, ceiling, limit);
      if (!rows.length) return { nextCursor: ceiling, updated: 0 };
      const startOf = db.prepare(
        `${both((s, keep) => `SELECT id, json_extract(data, '$.model') AS model, json_extract(data, '$.provider') AS provider
         FROM ${s}events e INDEXED BY events_run_started
         WHERE type = 'run.started' AND chat_id = $chat AND run_id = $run AND ${keep("e")}`)}
         ORDER BY id DESC LIMIT 1`,
      );
      const upd = db.prepare("UPDATE runs SET model = COALESCE(model, ?), provider = COALESCE(provider, ?) WHERE id = ?");
      let updated = 0;
      db.exec("SAVEPOINT backfill_run_models");
      try {
        for (const row of rows) {
          const started = startOf.get({ chat: row.chatId, run: row.id });
          const m = row.model || started?.model || null;
          const p = row.provider || started?.provider || null;
          runModels.set(row.id, { model: m, provider: p });
          if (runModels.size > 50_000) runModels.delete(runModels.keys().next().value);
          if ((row.model == null && m != null) || (row.provider == null && p != null)) {
            updated += upd.run(m, p, row.id).changes;
          }
        }
        db.exec("RELEASE backfill_run_models");
      } catch (error) {
        try { db.exec("ROLLBACK TO backfill_run_models; RELEASE backfill_run_models"); } catch {}
        throw error;
      }
      return {
        nextCursor: rows.length < limit ? ceiling : rows[rows.length - 1].rowid,
        updated,
      };
    },

    startRun(chatId) {
      const id = randomUUID();
      const at = now();
      q.insertRun.run(id, chatId, at);
      const userId = store.chatUserId(chatId);
      if (userId) db.prepare("UPDATE runs SET user_id = ? WHERE id = ?").run(userId, id);
      q.touchChat.run(at, chatId);
      const chat = store.getChat(chatId);
      if (chat?.agent) store.noteAgentWork(chatId, chat.agent);
      bus.emit("chats", { type: "run", chatId, status: "running" });
      return id;
    },

    setSdkRunId(runId, sdkRunId) {
      q.setSdkRun.run(sdkRunId, runId);
    },

    finishRun(chatId, runId, status, error = null) {
      const at = now();
      q.finishRun.run(status, error, at, runId);
      if (status === "error" && error) reportRunError(error);
      q.touchChat.run(at, chatId);
      bus.emit("chats", { type: "run", chatId, status });
    },

    runningRuns() {
      return q.runningRuns.all();
    },

    createPeerUser({ id, label }) {
      db.prepare("INSERT INTO peer_users (id, label, enabled, created_at) VALUES (?, ?, 1, ?)").run(id, label, now());
      return store.getPeerUser(id);
    },

    getPeerUser(id) {
      return db.prepare("SELECT * FROM peer_users WHERE id = ?").get(String(id || "")) || null;
    },

    listPeerUsers() {
      return db.prepare("SELECT * FROM peer_users ORDER BY created_at").all();
    },

    setPeerUserLabel(id, label) {
      db.prepare("UPDATE peer_users SET label = ? WHERE id = ?").run(label, id);
    },

    setPeerUserEnabled(id, enabled) {
      db.prepare("UPDATE peer_users SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, id);
    },

    addPeerClient({ id, userId, label, tokenHash, expiresAt = null }) {
      db.prepare(
        "INSERT INTO peer_clients (id, user_id, label, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(id, userId, label, tokenHash, now(), expiresAt);
    },

    listPeerClients(userId) {
      return db
        .prepare("SELECT id, user_id, label, created_at, expires_at, revoked_at, last_used_at FROM peer_clients WHERE user_id = ? ORDER BY created_at")
        .all(userId);
    },

    peerClientByHash(tokenHash) {
      return db.prepare("SELECT * FROM peer_clients WHERE token_hash = ?").get(tokenHash) || null;
    },

    revokePeerClient(userId, clientId) {
      return db.prepare("UPDATE peer_clients SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL").run(now(), clientId, userId).changes > 0;
    },

    touchPeerClient(clientId) {
      db.prepare("UPDATE peer_clients SET last_used_at = ? WHERE id = ?").run(now(), clientId);
    },

    // Argument *values* are never stored — only which keys a client sent, so a malformed call is
    // recognisable without keeping the peer's request text here.
    recordPeerCall({ userId, clientId = null, method, tool = null, argKeys = null, outcome, detail = null, ms = 0 }) {
      const info = db
        .prepare(
          "INSERT INTO peer_calls (at, user_id, client_id, method, tool, arg_keys, outcome, detail, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(now(), userId, clientId, method, tool, argKeys, outcome, detail ? String(detail).slice(0, 500) : null, Math.round(ms));
      const id = Number(info.lastInsertRowid);
      if (id % 256 === 0) db.prepare("DELETE FROM peer_calls WHERE id < ?").run(id - PEER_CALLS_KEEP);
      return id;
    },

    listPeerCalls(userId, { limit = 50 } = {}) {
      return db
        .prepare("SELECT * FROM peer_calls WHERE user_id = ? ORDER BY id DESC LIMIT ?")
        .all(userId, Math.min(Number(limit) || 50, 500));
    },

    createTask({ id, userId, clientId = null, caller, chatId, messageId = null, startEventId, state = "submitted" }) {
      const at = now();
      db.prepare(
        "INSERT INTO tasks (id, user_id, client_id, caller, chat_id, message_id, start_event_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(id, userId, clientId, caller, chatId, messageId, startEventId, state, at, at);
      return store.getTask(id);
    },

    getTask(id) {
      return db.prepare("SELECT * FROM tasks WHERE id = ?").get(String(id || "")) || null;
    },

    taskByMessage(userId, messageId) {
      return db.prepare("SELECT * FROM tasks WHERE user_id = ? AND message_id = ?").get(userId, String(messageId)) || null;
    },

    setTaskState(id, state, reason = null) {
      db.prepare("UPDATE tasks SET state = ?, state_reason = ?, updated_at = ? WHERE id = ?").run(state, reason, now(), id);
    },

    listTasks(userId, { chatId = null, limit = 50 } = {}) {
      return chatId
        ? db.prepare("SELECT * FROM tasks WHERE user_id = ? AND chat_id = ? ORDER BY created_at DESC LIMIT ?").all(userId, chatId, limit)
        : db.prepare("SELECT * FROM tasks WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").all(userId, limit);
    },

    openTasks() {
      return db.prepare("SELECT * FROM tasks WHERE state NOT IN ('completed', 'failed', 'canceled', 'rejected')").all();
    },

    // The id of the owner's message the page sent under this client id, or null: a resend after a
    // lost answer (a 502 while the server restarts) must not be stored twice. Only this chat's
    // events among the latest RECENT_EVENTS ids (events_chat index range); a resend comes within
    // seconds, and a later one finds its message already in the timeline .
    userEventIdByClientId(chatId, clientId) {
      const floor = Math.max(0, (db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM events").get().id || 0) - RECENT_EVENTS);
      return db
        .prepare("SELECT id FROM events WHERE chat_id = ? AND id > ? AND type = 'user' AND json_extract(data, '$.clientId') = ? LIMIT 1")
        .get(chatId, floor, clientId)?.id ?? null;
    },

    // The engine account the chat's last run was on (its run.started), or null (account-balance.mjs).
    lastRunProvider(chatId) {
      const row = db.prepare("SELECT id, json_extract(data, '$.provider') AS provider FROM chat_events WHERE chat_id = ? AND type = 'run.started' ORDER BY id DESC LIMIT 1").get(chatId);
      return row?.provider || null;
    },

    // Full { runId, provider, model, effort } of the chat's latest run.started (via partial index events_run_started),
    // so GET /api/chats/:id/route reports what an active turn is actually running on.
    lastRunStarted(chatId) {
      const row = db
        .prepare(`${both((s, keep) => `SELECT id, run_id AS runId, data FROM ${s}events e INDEXED BY events_run_started WHERE chat_id = $chat AND type = 'run.started' AND ${keep("e")}`)} ORDER BY id DESC LIMIT 1`)
        .get({ chat: String(chatId) });
      if (!row) return null;
      try {
        const data = JSON.parse(row.data || "{}");
        return {
          runId: row.runId || null,
          provider: typeof data.provider === "string" && data.provider ? data.provider : null,
          model: typeof data.model === "string" && data.model ? data.model : null,
          effort: typeof data.effort === "string" && data.effort ? data.effort : null,
        };
      } catch {
        return null;
      }
    },

    // The same for several chats at once, in one query: routing asks this on every pick (how many runs
    // each subscription account is carrying), and one statement per chat per pick would be a query
    // storm on the hot path (2026-11-25). Only the partial index events_run_started is walked, never
    // the chats' other events (on a busy install that was 6 s a pick and the cause of the page's 504s, 2026-12-17).
    lastRunProviders(chatIds = []) {
      const ids = [...new Set(chatIds.filter(Boolean))];
      if (!ids.length) return new Map();
      // GROUP BY MAX(id) is one index seek per chat (the window function read every run.started of
      // the chats: 8 s for 900 chats on a busy install, 37 ms with this shape).
      const rows = db
        .prepare(
          `SELECT g.chat_id, json_extract(e.data, '$.provider') AS provider
           FROM (SELECT chat_id, MAX(id) AS id FROM events INDEXED BY events_run_started
                 WHERE type = 'run.started' AND chat_id IN (${ids.map(() => "?").join(",")})
                 GROUP BY chat_id) g
           JOIN events e ON e.id = g.id`,
        )
        .all(...ids);
      return new Map(rows.filter((r) => r.provider).map((r) => [r.chat_id, r.provider]));
    },

    lastEventId(chatId) {
      return db.prepare("SELECT id FROM chat_events WHERE chat_id = ? ORDER BY id DESC LIMIT 1").get(chatId)?.id ?? 0;
    },

    recordApproval({ chatId = null, caller, tool, args, decision, approver = null, detail = null }) {
      const clipJson = (value) => {
        const raw = JSON.stringify(value ?? null);
        return raw.length > 4000 ? JSON.stringify({ clipped: raw.slice(0, 4000) }) : raw;
      };
      db.prepare(
        "INSERT INTO approvals (at, chat_id, caller, tool, args_json, decision, approver, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(now(), chatId, String(caller), String(tool), clipJson(args), String(decision), approver, detail == null ? null : clipJson(detail));
    },

    // Token totals of every model request since `since` (ISO), from the usage events.
    usageSince(since) {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS requests,
             COALESCE(SUM(COALESCE(json_extract(data,'$.prompt_tokens'), json_extract(data,'$.inputTokens'), json_extract(data,'$.input_tokens'), 0)), 0) AS input,
             COALESCE(SUM(COALESCE(json_extract(data,'$.completion_tokens'), json_extract(data,'$.outputTokens'), json_extract(data,'$.output_tokens'), 0)), 0) AS output,
             COALESCE(SUM(COALESCE(json_extract(data,'$.prompt_tokens_details.cached_tokens'), json_extract(data,'$.cacheReadTokens'), 0)), 0) AS cached
           FROM (${both((s, keep) => `SELECT data FROM ${s}events e INDEXED BY events_usage_at WHERE type = 'usage' AND at >= $since AND ${keep("e")}`)})`,
        )
        .get({ since: String(since) });
      return { requests: Number(row.requests), input: Number(row.input), output: Number(row.output), cached: Number(row.cached) };
    },

    // Requests and tokens per engine account since `since` (ISO), by the run's account (runs.provider): the estimate an
    // Engines card shows for a plan with no reader of its own.
    usageByProviderSince(since) {
      const rows = db
        .prepare(
          `SELECT r.provider AS provider, COUNT(*) AS requests,
             COALESCE(SUM(COALESCE(json_extract(e.data,'$.prompt_tokens'), json_extract(e.data,'$.inputTokens'), json_extract(e.data,'$.input_tokens'), 0)), 0)
             + COALESCE(SUM(COALESCE(json_extract(e.data,'$.completion_tokens'), json_extract(e.data,'$.outputTokens'), json_extract(e.data,'$.output_tokens'), 0)), 0) AS tokens
           FROM (${both((s, keep) => `SELECT run_id, data FROM ${s}events e INDEXED BY events_usage_at WHERE type = 'usage' AND at >= $since AND ${keep("e")}`)}) e
           CROSS JOIN runs r ON r.id = e.run_id
           WHERE r.provider IS NOT NULL GROUP BY r.provider`,
        )
        .all({ since: String(since) });
      return Object.fromEntries(rows.map((r) => [r.provider, { requests: Number(r.requests), tokens: Number(r.tokens) }]));
    },

    /** When the first usage record of this install was written (null: none). */
    firstUsageAt() {
      return db.prepare(`SELECT MIN(at) AS at FROM (${both((s) => `SELECT MIN(at) AS at FROM ${s}events INDEXED BY events_usage_at WHERE type = 'usage'`)})`).get()?.at || null; // a duplicate cannot move a MIN
    },

    // Every recorded turn since `sinceIso` with its chat and the model its run used — the rows behind
    // the token-usage page. The run's model/provider sit on runs (filled on run.started); older runs
    // lacking them fall back to their run.started event once per run (memo). needProvider: false skips
    // that fallback for callers that do not read provider (the token page and spend advice), so the
    // 30-day answer does no per-run queries for runs recorded since runs.model/provider existed.
    // INDEXED BY + ORDER BY e.at (the index's order): ORDER BY id forced a temp B-tree over all rows.
    // untilIso (optional, exclusive): a window of the past — the accounting hub's backfill reads one week at a time.
    usageRows(sinceIso, untilIso = null, { needProvider = true } = {}) {
      const rows = db
        .prepare(
          `${both((s, keep) => `SELECT e.id AS id, e.at AS at, e.chat_id AS chatId, e.run_id AS runId, c.title, e.data,
                  r.id AS hasRun, r.model AS runModel, r.provider AS runProvider
           FROM ${s}events e INDEXED BY events_usage_at JOIN chats c ON c.id = e.chat_id
           LEFT JOIN runs r ON r.id = e.run_id
           WHERE e.type = 'usage' AND e.at >= $since ${untilIso ? "AND e.at < $until" : ""} AND ${keep("e")}`)} ORDER BY at, id`,
        )
        .all({ since: String(sinceIso), ...(untilIso ? { until: String(untilIso) } : {}) });
      const startOf = db.prepare(
        `${both((s, keep) => `SELECT id, json_extract(data, '$.model') AS model, json_extract(data, '$.provider') AS provider
         FROM ${s}events e INDEXED BY events_run_started
         WHERE type = 'run.started' AND chat_id = $chat AND id < $before AND run_id = $run AND ${keep("e")}`)}
         ORDER BY id DESC LIMIT 1`,
      );
      const backfill = new Map();
      const out = rows.map(({ id, runId, data, hasRun, runModel, runProvider, ...row }) => {
        let model = runModel || null;
        let provider = runProvider || null;
        if (runId && (model == null || (needProvider && provider == null))) {
          const cached = runModels.get(runId);
          if (cached) {
            if (model == null) model = cached.model || null;
            if (needProvider && provider == null) provider = cached.provider || null;
          }
          if (model == null || (needProvider && provider == null)) {
            const started = startOf.get({ chat: row.chatId, before: id, run: runId });
            if (model == null) model = started?.model || null;
            if (needProvider && provider == null) provider = started?.provider || null;
            const entry = { model, provider: provider || cached?.provider || null };
            runModels.set(runId, entry);
            if (runModels.size > 50_000) runModels.delete(runModels.keys().next().value);
            if (hasRun && ((runModel == null && entry.model != null) || (runProvider == null && entry.provider != null))) {
              backfill.set(runId, entry);
            }
          }
        }
        let usage = null;
        try {
          usage = JSON.parse(data);
        } catch {
          // an unreadable record counts as zero
        }
        // provider: the engine account the run was on (run.started), for the accounting report.
        // A leg of the run on another model (upgrade_model's strong leg) names its own model: priced as it.
        if (typeof usage?.model === "string" && usage.model) model = usage.model;
        return { ...row, model, provider, usage };
      });
      if (backfill.size) {
        try {
          const upd = db.prepare("UPDATE runs SET model = COALESCE(model, ?), provider = COALESCE(provider, ?) WHERE id = ?");
          db.exec("SAVEPOINT usage_runs_backfill");
          try {
            for (const [runId, entry] of backfill) upd.run(entry.model, entry.provider, runId);
            db.exec("RELEASE usage_runs_backfill");
          } catch {
            try { db.exec("ROLLBACK TO usage_runs_backfill; RELEASE usage_runs_backfill"); } catch {}
          }
        } catch {
          /* read-only or busy db: the in-memory memo still serves this process */
        }
      }
      return out;
    },

    // Tokens a colleague's agent spent on one agent since `sinceIso`, and when the oldest of that
    // usage landed: every `usage` event in the chats it started with that agent and their children.
    // Only chats touched since then can hold such usage, and their events are read by chat
    // (events_chat) — never a scan of the events table.
    peerUsageSince(caller, agent, sinceIso) {
      const rows = db
        .prepare(
          `WITH RECURSIVE tree(id) AS (
             SELECT id FROM chats WHERE caller = $caller AND COALESCE(agent, 'griffin') = $agent AND parent_chat_id IS NULL
             UNION SELECT c.id FROM chats c JOIN tree t ON c.parent_chat_id = t.id
           )
           ${both((s, keep) => `SELECT e.data, e.at FROM chats c JOIN ${s}events e INDEXED BY events_chat ON e.chat_id = c.id
           WHERE c.id IN (SELECT id FROM tree) AND c.updated_at >= $since AND e.type = 'usage' AND e.at >= $since AND ${keep("e")}`)}`,
        )
        .all({ caller: String(caller), agent: String(agent), since: String(sinceIso) });
      let tokens = 0;
      let oldest = null;
      for (const row of rows) {
        tokens += usageTokens(JSON.parse(row.data));
        if (!oldest || row.at < oldest) oldest = row.at;
      }
      return { tokens, oldest };
    },

    listApprovals({ limit = 100 } = {}) {
      return db.prepare("SELECT * FROM approvals ORDER BY id DESC LIMIT ?").all(limit);
    },

    // Indexes events older than the search index, `chunk` events per transaction, until `budgetMs`
    // has passed (so one call holds the server about that long); returns true while some remain.
    // Indexes events older than the search index (indexSearchStep); returns true while some remain.
    indexSearchBatch(options) {
      return searchIndex ? indexSearchStep(db, options) : false;
    },

    // Makes the message search's index (searchSchemaSql) the first time it is switched on; the events
    // already there are left to the backfill (cursor 0 up to today's last event). A database that ran
    // an earlier shape (events_fts_ai) is emptied and reindexed. False on a SQLite without FTS5: the
    // sidebar keeps its title search.
    enableSearch() {
      if (searchIndex) return true;
      try {
        searchIndex = enableSearchSchema(db);
      } catch {
        searchIndex = false;
      }
      return searchIndex;
    },

    // The worker made the index on its own connection: this one sees it on the next search.
    searchReady() {
      if (!searchIndex) searchIndex = hasSearchIndex(db);
      return searchIndex;
    },

    // The archive file (archive-db.mjs): attached at all, and for the doctor where chats' events are,
    // what waits to move and both files' sizes (pages in use and free pages, which only VACUUM returns).
    archiveAttached() {
      return archived;
    },
    // Someone opened the chat (its page, a share): it is warm for the next cold-days, and when its
    // events are in the archive, "archive:warm" asks the mover to bring them back now (index.mjs).
    // Its reads never wait for that: they read both files.
    chatOpened(chatId) {
      if (!archived || !touchActive(chatId)) return false;
      if (!q.eventsIn.get(chatId)?.events_in) return false;
      bus.emit("archive:warm", chatId);
      return true;
    },
    archiveStatus({ enabled = true, coldDays = DEFAULT_COLD_DAYS } = {}) {
      if (!archived) return null;
      const size = (schema) => {
        const pragma = (name) => Number(Object.values(db.prepare(`PRAGMA ${schema}.${name}`).get())[0]);
        const page = pragma("page_size");
        return { bytes: pragma("page_count") * page, free: pragma("freelist_count") * page };
      };
      const inArchive = db.prepare("SELECT COUNT(*) AS n FROM chats WHERE events_in = 'archive'").get().n;
      return { inArchive, pending: pendingMoves(db, { enabled, coldDays }), main: size("main"), archive: size(ARCHIVE_SCHEMA) };
    },

    // Nothing left for the backfill (index.mjs starts no worker then).
    compactStreamDone() {
      return compactStreamDone(db);
    },
    searchBackfillDone() {
      return searchBackfillDone(db);
    },

    // How many WAL pages this connection lets pile up before one of its own commits checkpoints (0 =
    // never): the workers do it (checkpoint-worker.mjs; indexSearchStep after every step).
    setAutoCheckpoint(pages) {
      db.exec(`PRAGMA wal_autocheckpoint = ${Math.max(0, Number(pages) || 0)}`);
    },

    // Ids of chats whose messages hold `query` (at least 2 letters), its last word as a prefix when it
    // has 2 letters or more: «پرداخ» finds «پرداخت»; a one-letter last word («سرور م») is matched whole,
    // since a one-letter prefix makes SQLite expand it over the whole vocabulary. FTS5 syntax in it is
    // taken literally. Only the newest `scan` matching rows are read, so a common word costs the same on
    // a large DB as on a small one.
    searchChatIds(query, options = {}) {
      return store.searchChatHits(query, { ...options, snippets: 0 }).map((h) => h.id);
    },

    // What the descriptive search shows the model of each chat (chat id -> { first, latest, answer }):
    // the opening of its first message, its last two messages and the end of its latest answer (the
    // newest streamed text, where a summary usually sits). ONE query for the whole list, each part
    // read through events_chat from the chat's own end.
    chatDigests(ids, { first = 220, latest = 160, answer = 200 } = {}) {
      const list = [...new Set((ids || []).map(String))].slice(0, 500);
      if (!list.length) return new Map();
      // Per chat, through chat_events (a correlated subquery through the view would scan it whole).
      const text = (n) => `substr(json_extract(data, '$.text'), ${n})`;
      const firstOf = db.prepare(`SELECT ${text("1, ?")} AS t, id FROM chat_events WHERE chat_id = ? AND type = 'user' ORDER BY id LIMIT 1`);
      const latestOf = db.prepare(`SELECT ${text("1, ?")} AS t, id FROM chat_events WHERE chat_id = ? AND type = 'user' ORDER BY id DESC LIMIT 2`);
      const answerOf = db.prepare(`SELECT ${text("-?")} AS t, id FROM chat_events WHERE chat_id = ? AND type = 'text' ORDER BY id DESC LIMIT 1`);
      const known = db.prepare("SELECT id FROM chats WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(list)).map((r) => r.id);
      return new Map(known.map((id) => [id, {
        first: String(firstOf.get(first, id)?.t || ""),
        latest: latestOf.all(latest, id).map((r) => r.t).filter((t) => t != null).join(" / "),
        answer: String(answerOf.get(answer, id)?.t || ""),
      }]));
    },

    // The chats whose messages hold `query`, newest hit first: the exact phrase first, then chats that
    // hold every word of it in one message (any order). The first `snippets` chats carry the text
    // around their newest hit (FTS5 snippet, the match between \u0002 and \u0003) so the sidebar
    // can show WHY a chat matched; `loose: true` marks the words-only hits.
    // Each hit carries the chat's title and `event` (the id of the newest event that matched), so
    // the list needs no lookup per hit and the chat can open on the page that holds it. The owner's
    // own chats (user_id NULL) or one person's, joined in the same query.
    // «میشود» finds «می‌شود» and the other way round (searchMatch: the half-space forms of a word).
    // `chatId`: inside that one chat only (the in-chat search, every matching message).
    searchChatHits(query, { limit = 500, scan = 2000, snippets = 40, userId = null, chatId = null } = {}) {
      if (!store.searchReady()) return [];
      const built = searchMatch(query);
      if (!built) return [];
      const hits = new Map();
      // Each file's own index (archived chats' messages are in the archive's, archive-db.mjs), newest first across both.
      const files = archived && tableExistsIn(ARCHIVE_SCHEMA, "events_fts") ? ["main", ARCHIVE_SCHEMA] : ["main"];
      const reads = files.map((schema) => [schema, db.prepare(`SELECT f.rowid AS id, f.chat_id, c.title, c.updated_at, c.job_id, c.parent_chat_id, c.side_of, e.type, e.run_id FROM ${schema}.events_fts f JOIN chats c ON c.id = f.chat_id JOIN ${schema}.events e ON e.id = f.rowid
        WHERE events_fts MATCH ? AND c.user_id IS ? ${chatId ? "AND f.chat_id = ?" : ""} ${schema === "main" ? "" : `AND ${keepArchived("e")}`} ORDER BY f.rowid DESC LIMIT ?`)]);
      const collect = (match, isLoose) => {
        const args = chatId ? [match, userId == null ? null : String(userId), String(chatId), scan] : [match, userId == null ? null : String(userId), scan];
        const rows = reads.flatMap(([schema, read]) => read.all(...args).map((r) => ({ ...r, schema })));
        if (reads.length > 1) rows.sort((a, b) => b.id - a.id);
        for (const r of rows.slice(0, scan)) {
          if (hits.size >= limit) break;
          const key = chatId ? r.id : r.chat_id;
          if (hits.has(key)) continue;
          // The timeline message that shows it (@griffin/timeline ids): u<event>, n<event>, r<run>.
          const message = r.type === "user" ? `u${r.id}` : r.type === "tg.note" ? `n${r.id}` : r.run_id ? `r${r.run_id}` : null;
          // A scheduled job's run («job», with its job) or a sub/side chat («sub»): the sidebar groups and
          // labels those apart from the person's own chats.
          const kind = r.job_id ? "job" : r.parent_chat_id || r.side_of ? "sub" : null;
          hits.set(key, { id: r.chat_id, row: r.id, schema: r.schema, title: r.title, updatedAt: r.updated_at, kind, jobId: r.job_id, message, match, loose: isLoose });
        }
      };
      try {
        collect(built.phrase, false);
        if (built.loose) collect(built.loose, true);
      } catch {
        return []; // only punctuation: no word to look for
      }
      // CAST is required on SQLite bundled with Node 24.22: a bare rowid = ? beside MATCH is
      // ignored while scanning FTS (it returns the first matching row, hence the wrong snippet).
      const snips = Object.fromEntries(files.map((schema) => [schema, db.prepare(`SELECT snippet(events_fts, 1, char(2), char(3), '…', 14) AS s FROM ${schema}.events_fts WHERE events_fts MATCH ? AND rowid = CAST(? AS INTEGER)`)]));
      return [...hits.values()].map((h, i) => {
        const out = { id: h.id, event: h.row, title: h.title ?? null, updatedAt: h.updatedAt ?? null, ...(h.kind ? { kind: h.kind } : {}), ...(h.kind === "job" ? { jobId: h.jobId } : {}), ...(h.message ? { message: h.message } : {}), ...(h.loose ? { loose: true } : {}) };
        if (i < snippets) {
          try {
            const s = snips[h.schema].get(h.match, h.row)?.s;
            if (s) out.snippet = String(s).replace(/\s+/g, " ").trim().slice(0, 240);
          } catch {
            /* no snippet: the row still matches */
          }
        }
        return out;
      });
    },

    getKv(key) {
      syncKvVersion();
      if (kvValues.has(key)) return kvClone(kvValues.get(key));
      const row = q.getKv.get(key);
      let value = null;
      if (row) {
        try {
          value = deepFreeze(JSON.parse(row.value));
        } catch {
          value = null;
        }
      }
      kvRemember(key, value);
      return kvClone(value);
    },

    setKv(key, value) {
      if (value === undefined) {
        store.deleteKv(key);
        return;
      }
      const json = JSON.stringify(value);
      if (json === undefined) {
        store.deleteKv(key);
        return;
      }
      q.setKv.run(key, json);
      const stored = deepFreeze(JSON.parse(json));
      kvRemember(key, stored);
      for (const [prefix, map] of kvPrefixes) if (String(key).startsWith(prefix)) map.set(String(key), stored);
      inboxChanged(key);
    },

    deleteKv(key) {
      q.deleteKv.run(key);
      kvRemember(key, null);
      for (const map of kvPrefixes.values()) map.delete(key);
      inboxChanged(key);
    },

    /**
     * Every kv entry whose key starts with `prefix` (full key -> value), read in one query and cached.
     * The Map is the caller's own; its values are the cache's, frozen (structuredClone one to edit it).
     */
    kvWithPrefix(prefix) {
      syncKvVersion();
      if (kvPrefixes.has(prefix)) return new Map(kvPrefixes.get(prefix));
      const values = new Map();
      for (const row of q.kvRange.iterate(prefix, `${prefix}￿`)) {
        try {
          values.set(row.key, deepFreeze(JSON.parse(row.value)));
        } catch {
          /* a corrupt row was never readable through kvWithPrefix either */
        }
      }
      kvPrefixes.set(prefix, values);
      if (kvPrefixes.size > KV_PREFIXES_MAX) kvPrefixes.delete(kvPrefixes.keys().next().value);
      return new Map(values);
    },

    // --- notes («بعداً»): the owner's own message, kept until it is run ---

    createNote({ text, chatId = null, options = null, runAt = null, userId = null }) {
      const id = randomUUID();
      const at = now();
      db.prepare("INSERT INTO notes (id, text, chat_id, options, run_at, status, user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)")
        .run(id, text, chatId || null, options ? JSON.stringify(options) : null, runAt || null, userId ? String(userId) : null, at, at);
      return store.getNote(id);
    },

    getNote(id, { userId = undefined } = {}) {
      const row = db
        .prepare("SELECT n.*, c.title AS chat_title FROM notes n LEFT JOIN chats c ON c.id = n.chat_id WHERE n.id = ? AND n.status != 'deleted'")
        .get(String(id || ""));
      if (!row) return null;
      if (userId !== undefined && (row.user_id || null) !== (userId ? String(userId) : null)) return null;
      return { ...row };
    },

    /** When this chat's next timed note or reminder runs (the sidebar's clock), or null. */
    nextNoteAt(chatId) {
      return db.prepare("SELECT MIN(run_at) AS at FROM notes WHERE status = 'open' AND run_at IS NOT NULL AND chat_id = ?").get(chatId)?.at || null;
    },

    /** nextNoteAt of every chat that has one, in one query: chatId -> run_at. */
    nextNoteAtAll() {
      const rows = db.prepare("SELECT chat_id, MIN(run_at) AS at FROM notes WHERE status = 'open' AND run_at IS NOT NULL AND chat_id IS NOT NULL GROUP BY chat_id").all();
      return new Map(rows.map((row) => [row.chat_id, row.at]));
    },

    /** Open and failed notes: timed ones by run_at, then untimed ones newest first. */
    listNotes({ limit = 200, userId = null } = {}) {
      if (userId) {
        return db
          .prepare("SELECT n.*, c.title AS chat_title FROM notes n LEFT JOIN chats c ON c.id = n.chat_id WHERE n.user_id = ? AND n.status IN ('open', 'failed') ORDER BY n.run_at IS NULL, n.run_at ASC, n.created_at DESC, n.rowid DESC LIMIT ?")
          .all(String(userId), limit)
          .map((row) => ({ ...row }));
      }
      return db
        .prepare("SELECT n.*, c.title AS chat_title FROM notes n LEFT JOIN chats c ON c.id = n.chat_id WHERE n.user_id IS NULL AND n.status IN ('open', 'failed') ORDER BY n.run_at IS NULL, n.run_at ASC, n.created_at DESC, n.rowid DESC LIMIT ?")
        .all(limit)
        .map((row) => ({ ...row }));
    },

    listAppUsers() {
      return db.prepare(`
        SELECT u.*, (SELECT COUNT(*) FROM chats c WHERE c.user_id = u.id AND c.parent_chat_id IS NULL AND c.side_of IS NULL AND c.sim = 0) AS chat_count
        FROM app_users u ORDER BY u.created_at ASC
      `).all().map((row) => ({ ...row }));
    },
    getAppUser(id) {
      const row = db.prepare(`
        SELECT u.*, (SELECT COUNT(*) FROM chats c WHERE c.user_id = u.id AND c.parent_chat_id IS NULL AND c.side_of IS NULL AND c.sim = 0) AS chat_count
        FROM app_users u WHERE u.id = ?
      `).get(String(id || ""));
      return row ? { ...row } : null;
    },
    getAppUserByUsername(username) {
      const row = db.prepare("SELECT * FROM app_users WHERE username = ? COLLATE NOCASE").get(String(username || "").trim());
      return row ? { ...row } : null;
    },
    findAppUserByTokenHash(tokenHash) {
      if (!tokenHash) return null;
      const row = db.prepare("SELECT * FROM app_users WHERE token_hash = ?").get(String(tokenHash));
      return row ? { ...row } : null;
    },
    createAppUser({ id = randomUUID(), username, displayName, tokenHash, role = "member", assistantName = null, assistantLatin = null }) {
      const at = now();
      db.prepare(
        "INSERT INTO app_users (id, username, display_name, token_hash, role, enabled, session_version, created_at, updated_at, assistant_name, assistant_latin) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?)",
      ).run(id, String(username).trim().toLowerCase(), String(displayName).trim(), String(tokenHash), String(role || "member"), at, at, assistantName ? String(assistantName).trim() : null, assistantLatin ? String(assistantLatin).trim() : null);
      return store.getAppUser(id);
    },
    updateAppUser(id, patch = {}) {
      const current = store.getAppUser(id);
      if (!current) return null;
      const sets = [];
      const vals = [];
      if ("username" in patch && patch.username) { sets.push("username = ?"); vals.push(String(patch.username).trim().toLowerCase()); }
      if ("displayName" in patch && patch.displayName) { sets.push("display_name = ?"); vals.push(String(patch.displayName).trim()); }
      if ("tokenHash" in patch && patch.tokenHash) { sets.push("token_hash = ?"); vals.push(String(patch.tokenHash)); }
      if ("enabled" in patch) { sets.push("enabled = ?"); vals.push(patch.enabled ? 1 : 0); }
      if ("lastLoginAt" in patch) { sets.push("last_login_at = ?"); vals.push(patch.lastLoginAt || null); }
      for (const [key, column] of [["assistantName", "assistant_name"], ["assistantLatin", "assistant_latin"], ["assistantLogo", "assistant_logo"]]) {
        if (key in patch) { sets.push(`${column} = ?`); vals.push(patch[key] ? String(patch[key]).trim() : null); }
      }
      if ("repos" in patch) { sets.push("repos = ?"); vals.push(JSON.stringify(Array.isArray(patch.repos) ? patch.repos : [])); }
      if ("allowedEngines" in patch) { sets.push("allowed_engines = ?"); vals.push(JSON.stringify(Array.isArray(patch.allowedEngines) ? patch.allowedEngines : [])); }
      if ("networkVisible" in patch) { sets.push("network_visible = ?"); vals.push(patch.networkVisible ? 1 : 0); }
      if ("role" in patch && patch.role) { sets.push("role = ?"); vals.push(String(patch.role)); }
      if ("policy" in patch) { sets.push("policy = ?"); vals.push(patch.policy ? JSON.stringify(patch.policy) : null); }
      if (patch.bumpSessionVersion) sets.push("session_version = session_version + 1");
      if (!sets.length) return current;
      sets.push("updated_at = ?");
      vals.push(now(), String(id));
      db.prepare(`UPDATE app_users SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
      return store.getAppUser(id);
    },
    deleteAppUser(id, { deleteChats = false } = {}) {
      const current = store.getAppUser(id);
      if (!current) return false;
      if (deleteChats) {
        const chatIds = db.prepare("SELECT id FROM chats WHERE user_id = ?").all(String(id)).map((r) => r.id);
        for (const cid of chatIds) store.deleteChat(cid);
        db.prepare("DELETE FROM chat_groups WHERE user_id = ?").run(String(id));
        db.prepare("DELETE FROM notes WHERE user_id = ?").run(String(id));
      }
      // Their scheduled jobs never run again as nobody: deleted with their chats, else switched off
      // (the runs' chats are kept, as asked).
      for (const row of db.prepare("SELECT id FROM jobs WHERE user_id = ?").all(String(id))) {
        if (deleteChats) store.deleteJob(row.id);
        else store.updateJob(row.id, { enabled: false });
      }
      // Their own messenger bots go with them: nothing of theirs keeps answering under this install.
      for (const row of db.prepare("SELECT id FROM integrations WHERE owner_user_id = ?").all(String(id))) store.deleteIntegration(row.id);
      db.prepare("DELETE FROM app_users WHERE id = ?").run(String(id));
      return true;
    },

    /** Text and/or run_at of a note not yet started. Returns the row, or null when it was started. */
    updateNote(id, patch) {
      const sets = [];
      const args = [];
      if ("text" in patch) {
        sets.push("text = ?");
        args.push(patch.text);
      }
      if ("runAt" in patch) {
        sets.push("run_at = ?");
        args.push(patch.runAt || null);
      } else {
        // A failed note's time already past is dropped on edit, or the next tick would fire it
        // before the owner presses «دوباره اجرا». An open note keeps its time.
        sets.push("run_at = CASE WHEN status = 'failed' AND run_at IS NOT NULL AND run_at <= ? THEN NULL ELSE run_at END");
        args.push(now());
      }
      // A failed note that is edited is open again: its error described the old attempt.
      sets.push("status = 'open'", "error = NULL", "updated_at = ?");
      args.push(now(), String(id || ""));
      const changes = db.prepare(`UPDATE notes SET ${sets.join(", ")} WHERE id = ? AND status IN ('open', 'failed')`).run(...args).changes;
      if (changes) bus.emit("inbox", { type: "note" });
      return changes ? store.getNote(id) : null;
    },

    /** open|failed -> started, once: a double click or a tick racing a click runs it one time. */
    claimNote(id) {
      const claimed = db.prepare("UPDATE notes SET status = 'started', error = NULL, updated_at = ? WHERE id = ? AND status IN ('open', 'failed')").run(now(), String(id || "")).changes > 0;
      if (claimed) bus.emit("inbox", { type: "note" });
      return claimed;
    },

    /** Only the attempt that claimed it: a note deleted meanwhile stays deleted. */
    finishNote(id, { startedChatId = null, error = null } = {}) {
      if (error) db.prepare("UPDATE notes SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'started'").run(String(error).slice(0, 500), now(), id);
      else db.prepare("UPDATE notes SET started_chat_id = ?, updated_at = ? WHERE id = ? AND status = 'started'").run(startedChatId, now(), id);
      bus.emit("inbox", { type: "note" });
      return store.getNote(id);
    },

    /** Open and failed notes of ONE chat — timed ones by run_at, then untimed ones newest first. */
    listChatNotes(chatId, { limit = 200 } = {}) {
      return db
        .prepare("SELECT n.*, c.title AS chat_title FROM notes n LEFT JOIN chats c ON c.id = n.chat_id WHERE n.chat_id = ? AND n.status IN ('open', 'failed') ORDER BY n.run_at IS NULL, n.run_at ASC, n.created_at DESC, n.rowid DESC LIMIT ?")
        .all(String(chatId || ""), limit)
        .map((row) => ({ ...row }));
    },

    deleteNote(id) {
      const deleted = db.prepare("UPDATE notes SET status = 'deleted', updated_at = ? WHERE id = ? AND status != 'deleted'").run(now(), String(id || "")).changes > 0;
      if (deleted) bus.emit("inbox", { type: "note" });
      return deleted;
    },

    /** Open notes whose time has come (run_at <= atIso). */
    dueNotes(atIso) {
      return db.prepare("SELECT id FROM notes WHERE status = 'open' AND run_at IS NOT NULL AND run_at <= ? ORDER BY run_at ASC").all(atIso).map((row) => row.id);
    },

    // --- «چرا؟»: blobs, a run's own events, and the chat's manifest chain ---

    putBlob(content) {
      const text = String(content ?? "");
      const hash = createHash("sha256").update(text).digest("hex");
      db.prepare("INSERT OR IGNORE INTO blobs (hash, content, created_at) VALUES (?, ?, ?)").run(hash, text, now());
      return hash;
    },

    getBlob(hash) {
      return db.prepare("SELECT content FROM blobs WHERE hash = ?").get(String(hash || ""))?.content ?? null;
    },

    // tool-spillover.mjs: an oversized tool output, by chat and id (the same output again is the same row).
    putSpill({ chatId, id, tool, runId = null, bytes, content }) {
      db.prepare("INSERT OR REPLACE INTO tool_spill (chat_id, id, tool, run_id, bytes, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(String(chatId), String(id), String(tool), runId, Number(bytes) || 0, String(content), now());
      db.prepare("DELETE FROM tool_spill WHERE created_at < ?").run(new Date(Date.now() - 7 * 86_400_000).toISOString());
      db.prepare("DELETE FROM tool_spill WHERE chat_id = ? AND rowid NOT IN (SELECT rowid FROM tool_spill WHERE chat_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 40)").run(String(chatId), String(chatId));
    },

    getSpill(chatId, id) {
      return db.prepare("SELECT content FROM tool_spill WHERE chat_id = ? AND id = ?").get(String(chatId), String(id))?.content ?? null;
    },

    getRun(runId) {
      const row = db.prepare("SELECT * FROM runs WHERE id = ?").get(String(runId || ""));
      return row ? { ...row } : null;
    },

    // A run's events without scanning the chat (up to hundreds of thousands of rows): its time
    // window becomes an id window by binary search over the primary key (ids and times both grow),
    // then events_chat(chat_id, id) is read in that range only.
    runEvents(runId, { limit = 20_000 } = {}) {
      const run = store.getRun(runId);
      if (!run) return [];
      const shift = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();
      const from = firstIdAtOrAfter(shift(run.started_at, -2_000));
      // The id window comes from the main file's ids: the end is the next of them (not one past the
      // last before it), or an archived run's rows in a gap of the main file would fall outside.
      const end = run.ended_at ? firstIdAtOrAfter(shift(run.ended_at, 2_000)) : null;
      const to = end == null ? Number.MAX_SAFE_INTEGER : (db.prepare("SELECT id FROM events WHERE id >= ? ORDER BY id LIMIT 1").get(end)?.id ?? Number.MAX_SAFE_INTEGER);
      return db
        .prepare("SELECT id, run_id, type, data, at FROM chat_events WHERE chat_id = ? AND id >= ? AND id < ? AND run_id = ? ORDER BY id LIMIT ?")
        .all(run.chat_id, from, to, runId, limit)
        .map(rowToEvent);
    },

    // Manifests chain (each carries prevId; kv holds the newest), so the one in force before an
    // event is a few primary-key reads, not a scan of the chat.
    latestManifestEvent(chatId, beforeEventId = Number.MAX_SAFE_INTEGER) {
      let id = store.getKv(`manifest:${chatId}`);
      for (let hops = 0; id != null && hops < 500; hops += 1) {
        const row = db.prepare("SELECT id, run_id, type, data, at FROM chat_events WHERE id = ? AND chat_id = ? AND type = 'manifest'").get(id, chatId);
        if (!row) return null;
        const event = rowToEvent(row);
        if (event.id < beforeEventId) return event;
        id = event.data?.prevId ?? null;
      }
      return null;
    },

    /** Review/guard decisions recorded for a chat between two times (approvals_at index). */
    approvalsBetween(chatId, fromIso, toIso, limit = 50) {
      return db.prepare("SELECT * FROM approvals WHERE at >= ? AND at <= ? AND chat_id = ? ORDER BY id LIMIT ?").all(fromIso, toIso, chatId, limit).map((row) => ({ ...row }));
    },

    // Charts keep their data inside the spec (Vega-Lite "datasets"), so a chart renders the
    // same way later even when the clusters or Prometheus are gone.
    saveChart({ chatId, title, spec, meta }) {
      const id = randomUUID();
      db.prepare("INSERT INTO charts (id, chat_id, title, spec, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, chatId, title, JSON.stringify(spec), JSON.stringify(meta), now());
      return id;
    },

    // Images a tool fetched (e.g. s3_get). Stored here so the chat keeps showing them later and the
    // event log stays small (events only carry the media id).
    saveMedia({ chatId, mimeType, data, meta = {} }) {
      const id = randomUUID();
      db.prepare("INSERT INTO media (id, chat_id, mime_type, data, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, chatId, mimeType, data, JSON.stringify(meta), now());
      return id;
    },

    getMedia(id) {
      const row = db.prepare("SELECT * FROM media WHERE id = ?").get(id);
      return row ? { ...row, meta: JSON.parse(row.meta) } : null;
    },

    listMedia(chatId) {
      return db.prepare("SELECT id, mime_type, length(data) AS bytes, meta, created_at FROM media WHERE chat_id = ? ORDER BY created_at")
        .all(chatId)
        .map((row) => ({ ...row, meta: JSON.parse(row.meta) }));
    },

    upsertPerson({ integrationId, externalId, name, username = null, category = null, data = {} }) {
      const source = String(data?.platform || "telegram");
      const current = db.prepare("SELECT * FROM persons WHERE source = ? AND external_id = ?").get(source, String(externalId));
      const id = current?.id || randomUUID();
      const at = now();
      const history = current ? JSON.parse(current.history_json || "[]") : [];
      db.prepare(`INSERT INTO persons (id, source, external_id, display_name, username, category, access_json, boundaries, notes, history_json, meta_json, last_seen_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source, external_id) DO UPDATE SET display_name=excluded.display_name, username=excluded.username, updated_at=excluded.updated_at`)
        .run(id, source, String(externalId), name || current?.display_name || String(externalId), name ? username : (current?.username ?? username), category || current?.category || "unclassified", current?.access_json || "{}", current?.boundaries || "", current?.notes || "", JSON.stringify(history), JSON.stringify(data || {}), at, current?.created_at || at, at);
      return store.getPerson(id);
    },
    getPerson(id) {
      const row = db.prepare("SELECT * FROM persons WHERE id = ?").get(id);
      return row && named({ ...row, access: JSON.parse(row.access_json), history: JSON.parse(row.history_json), meta: JSON.parse(row.meta_json || "{}") });
    },
    listPersons({ source = null, query = "", category = null } = {}) {
      // No source: the owner's people only — a member's own Telegram people (source telegram:u:<id>,
      // integrations/member-account.mjs) are theirs and never listed here.
      const rows = db.prepare(`SELECT * FROM persons WHERE ((? IS NULL AND source NOT LIKE 'telegram:u:%') OR source = ?) AND (? = '' OR display_name LIKE '%' || ? || '%' OR fa_name LIKE '%' || ? || '%' OR username LIKE '%' || ? || '%' OR external_id = ?) AND (? IS NULL OR category = ?) ORDER BY updated_at DESC`).all(source, source, query, query, query, query, query, category, category);
      return rows.map((row) => named({ ...row, access: JSON.parse(row.access_json), history: JSON.parse(row.history_json), meta: JSON.parse(row.meta_json || "{}") }));
    },
    // One person by Telegram id, without scanning (and parsing the history of) everyone.
    findPerson(externalId, source = "telegram") {
      const row = db.prepare("SELECT id FROM persons WHERE source = ? AND external_id = ?").get(source, String(externalId));
      return row ? store.getPerson(row.id) : null;
    },
    // The person list without history_json: that column is up to 600 messages per person, and
    // parsing it for ~100 people is what made the Telegram page slow.
    listPersonsLight({ source = "telegram" } = {}) {
      return db.prepare("SELECT id, source, external_id, display_name, fa_name, username, category, access_json, meta_json, last_seen_at, updated_at FROM persons WHERE source = ? ORDER BY updated_at DESC")
        .all(source)
        .map(({ access_json, meta_json, ...row }) => named({ ...row, access: JSON.parse(access_json || "{}"), meta: JSON.parse(meta_json || "{}") }));
    },
    updatePerson(id, patch = {}) {
      const current = store.getPerson(id); if (!current) return null;
      // Only Telegram writes display_name (upsertPerson); a name from here is the Persian one, and an
      // empty one hands the name back to fa-names.mjs. `current.display_name` already carries fa_name.
      const faName = "name" in patch ? nameOf(patch.name) : current.fa_name;
      const next = { ...current, ...patch, access: patch.access || current.access, history: patch.history || current.history, meta: patch.data || patch.meta || current.meta };
      db.prepare("UPDATE persons SET fa_name=?, username=?, category=?, access_json=?, boundaries=?, notes=?, history_json=?, meta_json=?, updated_at=? WHERE id=?").run(faName || null, next.username || null, next.category || "unclassified", JSON.stringify(next.access), String(next.boundaries || ""), String(next.notes || ""), JSON.stringify(next.history), JSON.stringify(next.meta), now(), id);
      return store.getPerson(id);
    },
    addPersonMessage({ personId, externalMessageId = null, direction, text, data = {}, at = now() }) {
      if (!personId || !text) return null;
      // Appended inside SQLite: the up-to-600-message history is no longer parsed, copied and
      // stringified on the main thread for every Telegram message (audit 2026-12).
      const item = JSON.stringify({ id: externalMessageId || String(Date.now()), direction, text: String(text), data, at });
      db.prepare(`UPDATE persons SET history_json = json_insert(
          CASE WHEN json_array_length(history_json) >= 600 THEN json_remove(history_json, '$[0]') ELSE history_json END,
          '$[#]', json(?)), last_seen_at = ?, updated_at = ? WHERE id = ?`).run(item, at, at, personId);
      bus.emit("person.message", { personId, direction, text: String(text), at });
    },

    listPersonMessages(personId, limit = 200) {
      const p = store.getPerson(personId);
      const hist = p?.history || [];
      return hist.slice(-Math.max(0, Number(limit) || 200));
    },

    // A person's Telegram profile photo; data null = Telegram says there is none (photo_id "").
    setPersonPhoto(personId, photoId, data) {
      db.prepare(`INSERT INTO person_photos (person_id, photo_id, data, at) VALUES (?, ?, ?, ?)
        ON CONFLICT(person_id) DO UPDATE SET photo_id=excluded.photo_id, data=excluded.data, at=excluded.at`)
        .run(String(personId), String(photoId ?? ""), data ?? null, now());
    },
    personPhoto(personId) {
      return db.prepare("SELECT photo_id, data FROM person_photos WHERE person_id = ?").get(String(personId)) || null;
    },
    personPhotoIds() {
      return new Map(db.prepare("SELECT person_id, photo_id FROM person_photos WHERE data IS NOT NULL").all().map((r) => [r.person_id, r.photo_id]));
    },

    // Integrations (Telegram/Bale bots, Telegram account). `secret` (bot token / session) never leaves the
    // server; `settings` holds non-secret state such as paired chats and the pairing code.
    // ownerUserId: a member's own bot (its chats are that member's, never the owner's); null = the owner's.
    createIntegration({ kind, name, secret, settings = {}, ownerUserId = null }) {
      const id = randomUUID();
      db.prepare("INSERT INTO integrations (id, kind, name, secret, settings, created_at, owner_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, kind, name, secret, JSON.stringify(settings), now(), ownerUserId || null);
      return store.getIntegration(id);
    },

    getIntegration(id) {
      const row = db.prepare("SELECT * FROM integrations WHERE id = ?").get(id);
      return row ? { ...row, enabled: Boolean(row.enabled), settings: JSON.parse(row.settings) } : null;
    },

    // userId: only that member's own; null: only the owner's; undefined: all.
    listIntegrations({ userId } = {}) {
      const all = db.prepare("SELECT id FROM integrations ORDER BY created_at").all().map((r) => store.getIntegration(r.id));
      return userId === undefined ? all : all.filter((i) => (i.owner_user_id || null) === (userId || null));
    },

    updateIntegration(id, patch) {
      const current = store.getIntegration(id);
      if (!current) return null;
      const next = { ...current, ...patch, settings: { ...current.settings, ...(patch.settings || {}) } };
      db.prepare("UPDATE integrations SET name = ?, secret = ?, settings = ?, enabled = ? WHERE id = ?")
        .run(next.name, next.secret, JSON.stringify(next.settings), Number(next.enabled), id);
      return store.getIntegration(id);
    },

    deleteIntegration(id) {
      db.prepare("DELETE FROM integration_links WHERE integration_id = ?").run(id);
      return db.prepare("DELETE FROM integrations WHERE id = ?").run(id).changes;
    },

    linkedChat(integrationId, externalChat) {
      return db.prepare("SELECT chat_id FROM integration_links WHERE integration_id = ? AND external_chat = ?").get(integrationId, String(externalChat))?.chat_id || null;
    },

    linkChat(integrationId, externalChat, chatId) {
      // Remembered after the link is gone (owner-chat-tools.mjs): the chat holds that chat's words.
      // Not for the owner's own bot chat (ownBotLink): only he writes there, and what he passes on
      // from others is marked on its own message (manager.mjs receive), so /chats on his bot can move
      // to one of his chats without making it a Telegram chat for good.
      if (chatId && !ownBotLink(store, integrationId, externalChat)) {
        db.prepare("INSERT OR IGNORE INTO kv (key, value) VALUES (?, '1')").run(telegramOriginKey(chatId));
        kvForget(telegramOriginKey(chatId));
      }
      db.prepare(`INSERT INTO integration_links (integration_id, external_chat, chat_id, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(integration_id, external_chat) DO UPDATE SET chat_id = excluded.chat_id, updated_at = excluded.updated_at`)
        .run(integrationId, String(externalChat), chatId, now());
    },

    // The links to someone else's messenger chat: all but the owner's own bot chat (ownBotLink).
    foreignLinksForChat(chatId) {
      return store.linksForChat(chatId).filter((l) => !ownBotLink(store, l.integration_id, l.external_chat));
    },

    linksForChat(chatId) {
      // A closed thread membership delivers nothing (Telegram v2: closed rows used to keep receiving).
      return db.prepare("SELECT integration_id, external_chat FROM integration_links WHERE chat_id = ? UNION SELECT integration_id, external_chat FROM thread_links WHERE chat_id = ? AND closed_at IS NULL").all(chatId, chatId);
    },

    // Every legacy (pre-v2) thread a person is or was in, with its members; not their mother chat.
    threadsForPerson(personId) {
      const rows = db.prepare(`SELECT DISTINCT c.id, c.title, c.updated_at, c.archived, r.status AS run_status,
          (SELECT MIN(CASE WHEN t2.closed_at IS NULL THEN 0 ELSE 1 END) FROM thread_links t2 WHERE t2.chat_id = c.id) AS closed
        FROM chats c LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE chat_id = c.id ORDER BY started_at DESC LIMIT 1)
        WHERE (c.id IN (SELECT chat_id FROM thread_links WHERE person_id = ?) OR (c.person_id = ? AND c.caller = 'team'))
          AND NOT EXISTS (SELECT 1 FROM kv WHERE kv.key = 'motherof:' || c.id)
        ORDER BY c.updated_at DESC LIMIT 200`).all(String(personId), String(personId));
      return rows.map((row) => ({ ...row, closed: row.closed !== 0 || Boolean(row.archived), members: store.threadMembers(row.id) }));
    },

    threadMembers(chatId) {
      return db.prepare(`SELECT t.integration_id, t.external_chat, t.person_id, t.closed_at, COALESCE(p.fa_name, p.display_name) AS display_name FROM thread_links t
        LEFT JOIN persons p ON p.id = t.person_id WHERE t.chat_id = ?`).all(chatId).map((row) => ({ ...row }));
    },

    // A legacy (pre-v2) thread is done: every member's row closes.
    closeThread(chatId) {
      return db.prepare("UPDATE thread_links SET closed_at = ? WHERE chat_id = ? AND closed_at IS NULL").run(now(), chatId).changes;
    },

    // Public read-only links. One active link per chat; revoking kills it for good.
    shareChat(chatId) {
      const active = db.prepare("SELECT token, created_at FROM shares WHERE chat_id = ? AND revoked_at IS NULL").get(chatId);
      if (active) return active;
      const token = randomBytes(24).toString("base64url");
      const created_at = now();
      db.prepare("INSERT INTO shares (token, chat_id, created_at) VALUES (?, ?, ?)").run(token, chatId, created_at);
      return { token, created_at };
    },

    getShareForChat(chatId) {
      return db.prepare("SELECT token, created_at FROM shares WHERE chat_id = ? AND revoked_at IS NULL").get(chatId) || null;
    },

    revokeShare(chatId) {
      return db.prepare("UPDATE shares SET revoked_at = ? WHERE chat_id = ? AND revoked_at IS NULL").run(now(), chatId).changes;
    },

    chatForShare(token) {
      const row = db.prepare("SELECT chat_id FROM shares WHERE token = ? AND revoked_at IS NULL").get(String(token));
      return row ? store.getChat(row.chat_id) : null;
    },

    // Private shares (see the table above). Rows are returned raw; the routes decide what leaves.
    createPrivateShare(chatId, { grantee, peerId, username = null }) {
      const token = randomBytes(24).toString("base64url");
      db.prepare("INSERT INTO private_shares (token, chat_id, grantee, grantee_peer, grantee_username, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(token, chatId, String(grantee), String(peerId), username ? String(username) : null, now());
      return store.getPrivateShare(token);
    },
    getPrivateShare(token) {
      return db.prepare("SELECT * FROM private_shares WHERE token = ? AND revoked_at IS NULL").get(String(token)) || null;
    },
    listPrivateShares(chatId) {
      return db.prepare("SELECT * FROM private_shares WHERE chat_id = ? AND revoked_at IS NULL ORDER BY created_at").all(chatId);
    },
    revokePrivateShare(chatId, token) {
      return db.prepare("UPDATE private_shares SET revoked_at = ? WHERE chat_id = ? AND token = ? AND revoked_at IS NULL").run(now(), chatId, String(token)).changes;
    },
    // A new code (saved only after it reached the person) replaces the previous one and its tries.
    // sentAt: the reservation it belongs to — a slow send that lands after a newer one is dropped.
    setShareCode(token, { codeHash, expiresAt, sentAt }) {
      db.prepare("UPDATE private_shares SET code_hash = ?, code_expires_at = ?, code_attempts = 0 WHERE token = ? AND revoked_at IS NULL AND code_sent_at = ?").run(codeHash, expiresAt, String(token), sentAt);
    },
    // Reserves a code send: the cooldown and the per-share cap are checked and taken in one
    // statement, so two requests at once cannot both send. False: too soon or no codes left.
    // Returns the reservation time, or null when too soon or no codes are left.
    // windowStart: a window that began at or before it is over, and the count starts again.
    reserveShareCode(token, { notBefore, maxCodes, windowStart = "" }) {
      const at = now();
      const ok =
        db
          .prepare(
            `UPDATE private_shares SET code_sent_at = @at,
               codes_sent = CASE WHEN codes_window_start IS NULL OR codes_window_start <= @windowStart THEN 1 ELSE codes_sent + 1 END,
               codes_window_start = CASE WHEN codes_window_start IS NULL OR codes_window_start <= @windowStart THEN @at ELSE codes_window_start END
             WHERE token = @token AND revoked_at IS NULL
               AND (codes_window_start IS NULL OR codes_window_start <= @windowStart OR codes_sent < @maxCodes)
               AND (code_sent_at IS NULL OR code_sent_at <= @notBefore)`,
          )
          .run({ at, token: String(token), maxCodes, notBefore, windowStart }).changes > 0;
      return ok ? at : null;
    },
    failPrivateShareInvite(chatId, token) {
      const at = now();
      return db.prepare("UPDATE private_shares SET revoked_at = ?, invite_failed_at = ? WHERE chat_id = ? AND token = ? AND revoked_at IS NULL").run(at, at, chatId, String(token)).changes;
    },
    takeFailedInvites(chatId) {
      const rows = db.prepare("SELECT * FROM private_shares WHERE chat_id = ? AND invite_failed_at IS NOT NULL AND failure_told_at IS NULL ORDER BY invite_failed_at").all(chatId);
      if (rows.length) db.prepare("UPDATE private_shares SET failure_told_at = ? WHERE chat_id = ? AND invite_failed_at IS NOT NULL AND failure_told_at IS NULL").run(now(), chatId);
      return rows;
    },
    // A send that failed outright gives back its count; the cooldown stays, so failures cannot be hammered.
    refundShareCode(token) {
      db.prepare("UPDATE private_shares SET codes_sent = MAX(codes_sent - 1, 0) WHERE token = ?").run(String(token));
    },
    // Spends one try of the current code before it is checked, in one statement, so guesses sent
    // together cannot all see the same count. False: no live code, or its tries are used up.
    takeShareCodeAttempt(token, maxAttempts) {
      return db.prepare("UPDATE private_shares SET code_attempts = code_attempts + 1 WHERE token = ? AND revoked_at IS NULL AND code_hash IS NOT NULL AND code_attempts < ?").run(String(token), maxAttempts).changes > 0;
    },
    // Binds the share to this device with the code that was just checked; the code is spent, so of
    // two claims with it exactly one wins. A later code (sent to the same person) moves it to a
    // new device and the old one is out.
    claimPrivateShare(token, codeHash, deviceHash) {
      return db.prepare("UPDATE private_shares SET device_hash = ?, claimed_at = ?, code_hash = NULL, code_expires_at = NULL WHERE token = ? AND revoked_at IS NULL AND code_hash = ?").run(deviceHash, now(), String(token), codeHash).changes > 0;
    },
    // A visit counts once per half hour of reading (the guest page polls); the last-seen time always moves.
    touchPrivateShare(token) {
      const at = now();
      const since = new Date(Date.parse(at) - 30 * 60_000).toISOString();
      db.prepare("UPDATE private_shares SET views = views + (CASE WHEN last_seen_at IS NULL OR last_seen_at < ? THEN 1 ELSE 0 END), last_seen_at = ? WHERE token = ?").run(since, at, String(token));
    },

    getChart(id) {
      const row = db.prepare("SELECT * FROM charts WHERE id = ?").get(id);
      return row ? { ...row, spec: JSON.parse(row.spec), meta: JSON.parse(row.meta) } : null;
    },

    // Rendered-PNG cache for a chart (keyed in kv), so a chart is rasterized once for messengers.
    getChartMedia(chartId) {
      const id = store.getKv(`chartpng:${chartId}`);
      if (!id) return null;
      const media = store.getMedia(id);
      return media || null;
    },
    setChartMedia(chartId, mediaId) {
      store.setKv(`chartpng:${chartId}`, mediaId);
    },

    listCharts(chatId) {
      return db.prepare("SELECT id, title, meta, created_at FROM charts WHERE chat_id = ? ORDER BY created_at")
        .all(chatId)
        .map((row) => ({ ...row, meta: JSON.parse(row.meta) }));
    },

    // Jobs: a saved prompt plus a trigger (schedule today, more later) and where to deliver the answer.
    createJob({ name, prompt, model = null, mode = "agent", agent = "platform", triggerType, trigger = {}, delivery = {}, options = {}, enabled = true, nextAt = null, userId = null }) {
      const id = randomUUID();
      const at = now();
      db.prepare(`INSERT INTO jobs (id, name, prompt, model, mode, agent, trigger_type, trigger, delivery, options, enabled, next_at, created_at, updated_at, user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, name, prompt, model, mode, agent || "platform", triggerType, JSON.stringify(trigger), JSON.stringify(delivery), JSON.stringify(options), Number(enabled), nextAt, at, at, userId || null);
      bus.emit("jobs", { type: "created", jobId: id });
      return store.getJob(id);
    },

    getJob(id) {
      const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
      return row ? jobFromRow(row) : null;
    },

    // userId: one member's jobs only; undefined = every job (the owner and the scheduler).
    listJobs({ userId } = {}) {
      if (userId !== undefined) return db.prepare("SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at").all(String(userId)).map(jobFromRow);
      return db.prepare("SELECT * FROM jobs ORDER BY created_at").all().map(jobFromRow);
    },

    updateJob(id, patch) {
      const current = store.getJob(id);
      if (!current) return null;
      const next = {
        name: patch.name ?? current.name,
        prompt: patch.prompt ?? current.prompt,
        model: patch.model === undefined ? current.model : patch.model,
        mode: patch.mode ?? current.mode,
        agent: patch.agent === undefined ? current.agent : patch.agent,
        triggerType: patch.triggerType ?? current.triggerType,
        trigger: patch.trigger ?? current.trigger,
        delivery: patch.delivery ?? current.delivery,
        options: patch.options ?? current.options,
        enabled: patch.enabled === undefined ? current.enabled : Boolean(patch.enabled),
        nextAt: patch.nextAt === undefined ? current.nextAt : patch.nextAt,
      };
      db.prepare(`UPDATE jobs SET name = ?, prompt = ?, model = ?, mode = ?, agent = ?, trigger_type = ?, trigger = ?, delivery = ?, options = ?, enabled = ?, next_at = ?, updated_at = ?
        WHERE id = ?`)
        .run(next.name, next.prompt, next.model, next.mode, next.agent || "platform", next.triggerType, JSON.stringify(next.trigger), JSON.stringify(next.delivery), JSON.stringify(next.options), Number(next.enabled), next.nextAt, now(), id);
      bus.emit("jobs", { type: "updated", jobId: id });
      return store.getJob(id);
    },

    deleteJob(id) {
      for (const row of db.prepare("SELECT chat_id FROM job_runs WHERE job_id = ? AND chat_id IS NOT NULL").all(id)) {
        store.deleteChat(row.chat_id);
      }
      db.prepare("DELETE FROM job_runs WHERE job_id = ?").run(id);
      const changes = db.prepare("DELETE FROM jobs WHERE id = ?").run(id).changes;
      if (changes) bus.emit("jobs", { type: "deleted", jobId: id });
      return changes;
    },

    startJobRun({ jobId, chatId, trigger }) {
      const id = randomUUID();
      db.prepare("INSERT INTO job_runs (id, job_id, chat_id, trigger, status, started_at) VALUES (?, ?, ?, ?, 'running', ?)")
        .run(id, jobId, chatId, trigger, now());
      bus.emit("jobs", { type: "run", jobId });
      return id;
    },

    finishJobRun(id, { status, error = null, summary = null, delivery = null }) {
      db.prepare("UPDATE job_runs SET status = ?, error = ?, summary = ?, delivery = ?, ended_at = ? WHERE id = ?")
        .run(status, error, summary, delivery ? JSON.stringify(delivery) : null, now(), id);
      const row = db.prepare("SELECT job_id FROM job_runs WHERE id = ?").get(id);
      if (row) bus.emit("jobs", { type: "run", jobId: row.job_id });
    },

    listJobRuns(jobId, limit = 20) {
      return db.prepare("SELECT * FROM job_runs WHERE job_id = ? ORDER BY started_at DESC LIMIT ?").all(jobId, limit).map(jobRunFromRow);
    },

    lastJobRun(jobId) {
      const row = db.prepare("SELECT * FROM job_runs WHERE job_id = ? ORDER BY started_at DESC LIMIT 1").get(jobId);
      return row ? jobRunFromRow(row) : null;
    },

    // A job that fires every half hour would grow forever; keep only the newest runs and their chats.
    pruneJobRuns(jobId, keep = 20) {
      const stale = db.prepare("SELECT id, chat_id FROM job_runs WHERE job_id = ? ORDER BY started_at DESC LIMIT -1 OFFSET ?").all(jobId, keep);
      for (const row of stale) {
        // A run the owner pinned or kept is theirs: it stays whole, run record included, until they
        // let it go (unpin + archive); a later clean-up removes it then.
        const chat = row.chat_id ? store.getChat(row.chat_id) : null;
        if (chat && (chat.pinned || chat.job_kept)) continue;
        if (chat) store.deleteChat(row.chat_id);
        db.prepare("DELETE FROM job_runs WHERE id = ?").run(row.id);
      }
      return stale.length;
    },

    // --- agent profiles (provider + enabled tools; source of truth after seed) ---

    seedAgentProfiles({ provider } = {}) {
      let inserted = 0;
      if (specialistsOff()) for (const id of SPECIALIST_AGENTS) db.prepare("DELETE FROM agent_profiles WHERE id = ?").run(id);
      for (const row of seedProfilesFromRegistry({ provider })) {
        const existing = store.getAgentProfile(row.id);
        const snapshot = Object.fromEntries(Object.entries(row.meta.callers || {}).map(([id, q]) => [id, q?.tools ?? null]));
        if (existing) {
          // New caller rows from the registry are added; anything the owner edited stays.
          const callers = { ...(existing.meta?.callers || {}) };
          const missing = Object.keys(row.meta.callers || {}).filter((id) => !callers[id]);
          for (const id of missing) callers[id] = row.meta.callers[id];
          // A tool the registry newly gives a caller reaches the stored row once. kv seed:callers
          // remembers what the registry gave last boot, so a tool the owner took away stays away.
          // Without it every new tool needed a one-time migration, and the forgotten ones left
          // agents without tools the registry had given them.
          const before = store.getKv(`seed:callers:${row.id}`) || {};
          let added = false;
          for (const [id, quota] of Object.entries(row.meta.callers || {})) {
            if (missing.includes(id) || !Array.isArray(quota?.tools) || !Array.isArray(callers[id]?.tools)) continue;
            const fresh = quota.tools.filter((t) => !(before[id] || []).includes(t) && !callers[id].tools.includes(t));
            if (fresh.length) {
              callers[id] = { ...callers[id], tools: [...callers[id].tools, ...fresh] };
              added = true;
            }
          }
          if (missing.length || added) store.updateAgentProfile(row.id, { meta: { ...(existing.meta || {}), callers } });
          store.setKv(`seed:callers:${row.id}`, snapshot);
          continue;
        }
        store.upsertAgentProfile(row);
        store.setKv(`seed:callers:${row.id}`, snapshot);
        inserted += 1;
      }
      // One-time: a colleague's conversation may tell an owner chat something (chat_list +
      // chat_send, related.mjs). Added to every listed peer quota on griffin; an owner who later
      // takes them away keeps them away.
      if (!store.getKv("migr:peer-chat-send")) {
        const griffin = store.getAgentProfile("griffin");
        if (griffin) {
          const callers = { ...(griffin.meta?.callers || {}) };
          for (const [id, quota] of Object.entries(callers)) {
            if (id.startsWith("peer:") && Array.isArray(quota?.tools)) callers[id] = { ...quota, tools: unique([...quota.tools, "chat_list", "chat_send"]) };
          }
          if (JSON.stringify(callers) !== JSON.stringify(griffin.meta?.callers || {})) store.updateAgentProfile("griffin", { meta: { ...griffin.meta, callers } });
        }
        store.setKv("migr:peer-chat-send", "1");
      }
      // One-time: the chat tools (chat_suggest, chat_chapter) go to every agent the
      // owner talks to directly (ask_owner in its own tool list). allPlatform agents get them from
      // the catalog already; caller quotas stay without them (index.mjs offers them to owner chains only).
      if (!store.getKv("migr:chat-tools")) {
        const chatTools = ["chat_suggest", "chat_dismiss_suggestion", "chat_chapter"];
        for (const profile of store.listAgentProfiles()) {
          if ((profile.meta?.allTools || profile.meta?.allPlatform) || !Array.isArray(profile.tools) || !profile.tools.includes("ask_owner")) continue;
          if (chatTools.every((name) => profile.tools.includes(name))) continue;
          store.updateAgentProfile(profile.id, { tools: [...new Set([...profile.tools, ...chatTools])] });
        }
        store.setKv("migr:chat-tools", "1");
      }
      // One-time: settings_suggest goes to the agents that have the chat tools.
      if (!store.getKv("migr:settings-suggest")) {
        for (const profile of store.listAgentProfiles()) {
          if (profile.meta?.allTools || !Array.isArray(profile.tools) || !profile.tools.includes("chat_suggest") || profile.tools.includes("settings_suggest")) continue;
          store.updateAgentProfile(profile.id, { tools: [...profile.tools, "settings_suggest"] });
        }
        store.setKv("migr:settings-suggest", "1");
      }
      // One-time: consult goes to the same agents as the chat tools above.
      if (!store.getKv("migr:consult")) {
        for (const profile of store.listAgentProfiles()) {
          if ((profile.meta?.allTools || profile.meta?.allPlatform) || !Array.isArray(profile.tools) || !profile.tools.includes("chat_suggest") || profile.tools.includes("consult")) continue;
          store.updateAgentProfile(profile.id, { tools: [...profile.tools, "consult"] });
        }
        store.setKv("migr:consult", "1");
      }
      // One-time: built-in agents written as «every platform tool» (registry tools: null — the
      // main agent, the platform agent) that a tools-only patch had turned into a frozen list get it back. The old
      // updateAgentProfile dropped allPlatform on any tools patch (migr:mikrotik-api did exactly
      // that to griffin), so every tool added later (chrome_*, browser_*, preview_*, kube_*…) never
      // reached the main agent. The tools it had stay on as extras.
      if (!store.getKv("migr:restore-all-platform")) {
        for (const [id, def] of Object.entries(AGENTS)) {
          if (def.custom || def.tools !== null) continue;
          const profile = store.getAgentProfile(id);
          if (!profile || profile.meta?.allTools || profile.meta?.allPlatform) continue;
          store.updateAgentProfile(id, { allPlatform: true, disabled: [] });
        }
        store.setKv("migr:restore-all-platform", "1");
      }
      return inserted;
    },

    getAgentProfile(id) {
      const row = db.prepare("SELECT * FROM agent_profiles WHERE id = ?").get(String(id || ""));
      return row ? profileFromRow(row) : null;
    },

    listAgentProfiles() {
      return db.prepare("SELECT * FROM agent_profiles ORDER BY built_in DESC, label ASC").all().map(profileFromRow);
    },

    upsertAgentProfile({
      id,
      label,
      domain = "",
      blurb = "",
      instructions = "",
      provider = "cursor",
      model = null,
      tools = [],
      meta = {},
      builtIn = false,
    }) {
      if (!id) throw new Error("agent profile id required");
      const at = now();
      const existing = store.getAgentProfile(id);
      const toolsJson = JSON.stringify(unique(Array.isArray(tools) ? tools : []));
      // The instructions live in the column and in meta.instructions (the agents page, agent_settings_*
      // and modules wrote only meta, the prompt read the column first: an edit never reached a run).
      // Both are written the same; meta wins when a caller gave it.
      const metaObj = meta && typeof meta === "object" ? meta : {};
      instructions = String(typeof metaObj.instructions === "string" ? metaObj.instructions : instructions || "").slice(0, MAX_INSTRUCTIONS);
      const metaJson = JSON.stringify({ ...metaObj, instructions });
      // An extra account (claude-zai, claude-custom …) is only known once setAccounts ran, which is
      // after openStore seeds the profiles: a seed that only adds tools must not turn the stored
      // account into cursor (an install once lost its engine on an update).
      const prov = existing && provider === existing.provider ? existing.provider : normalizeProvider(provider);
      if (existing) {
        db.prepare(
          `UPDATE agent_profiles SET label = ?, domain = ?, blurb = ?, instructions = ?, provider = ?, model = ?, tools_json = ?, meta_json = ?, built_in = ?, updated_at = ? WHERE id = ?`,
        ).run(label, domain, blurb || "", instructions || "", prov, model || null, toolsJson, metaJson, Number(builtIn), at, id);
      } else {
        db.prepare(
          `INSERT INTO agent_profiles (id, label, domain, blurb, instructions, provider, model, tools_json, meta_json, built_in, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, label, domain, blurb || "", instructions || "", prov, model || null, toolsJson, metaJson, Number(builtIn), at, at);
      }
      bus.emit("agents", { type: existing ? "updated" : "created", agentId: id });
      const saved = store.getAgentProfile(id);
      registerAgent(saved);
      return saved;
    },

    // Only an agent made at run time can be deleted; the built-in ones are seeded again on every boot.
    deleteAgentProfile(id) {
      const existing = store.getAgentProfile(id);
      if (!existing) return false;
      if (existing.built_in) throw new Error("a built-in agent cannot be deleted");
      db.prepare("DELETE FROM agent_profiles WHERE id = ?").run(id);
      unregisterAgent(id);
      bus.emit("agents", { type: "deleted", agentId: id });
      return true;
    },

    updateAgentProfile(id, patch = {}) {
      const current = store.getAgentProfile(id);
      if (!current) return null;
      const meta = { ...(current.meta || {}) };
      if (patch.meta !== undefined && patch.meta && typeof patch.meta === "object") {
        Object.assign(meta, patch.meta);
      }
      if (patch.allTools !== undefined || patch.allPlatform !== undefined) {
        const every = patch.allTools !== undefined ? patch.allTools : patch.allPlatform;
        meta.allTools = Boolean(every);
        meta.allPlatform = Boolean(every);
      }
      if (Array.isArray(patch.disabled)) meta.disabled = unique(patch.disabled);

      // An instructions patch reaches both copies (upsertAgentProfile keeps them equal).
      if (patch.instructions !== undefined) meta.instructions = String(patch.instructions);
      let tools = patch.tools !== undefined ? unique(patch.tools) : current.tools;
      // An explicit tool list means leaving "every tool" mode.
      if (patch.tools !== undefined && patch.allTools === undefined && patch.allPlatform === undefined) {
        meta.allTools = false;
        meta.allPlatform = false;
        meta.disabled = [];
      }

      return store.upsertAgentProfile({
        id: current.id,
        label: patch.label !== undefined ? String(patch.label).slice(0, 120) : current.label,
        domain: patch.domain !== undefined ? String(patch.domain).slice(0, 500) : current.domain,
        blurb: patch.blurb !== undefined ? String(patch.blurb).slice(0, 500) : current.blurb,
        instructions: meta.instructions,
        provider: patch.provider !== undefined ? patch.provider : current.provider,
        model: patch.model !== undefined ? (patch.model || null) : current.model,
        tools,
        meta,
        builtIn: current.built_in,
      });
    },

    /** Remove a custom agent. Chats that used it keep their history and fall back to the default. */
    enableAgentTools(id, names) {
      const profile = store.getAgentProfile(id);
      if (!profile) return null;
      const add = unique((Array.isArray(names) ? names : [names]).map(String));
      if (profile.meta?.allTools || profile.meta?.allPlatform) {
        const disabled = (profile.meta.disabled || []).filter((n) => !add.includes(n));
        return store.updateAgentProfile(id, { disabled, meta: { ...profile.meta, disabled } });
      }
      return store.updateAgentProfile(id, { tools: unique([...(profile.tools || []), ...add]) });
    },

    disableAgentTools(id, names) {
      const profile = store.getAgentProfile(id);
      if (!profile) return null;
      const remove = unique((Array.isArray(names) ? names : [names]).map(String));
      if (profile.meta?.allTools || profile.meta?.allPlatform) {
        const disabled = unique([...(profile.meta.disabled || []), ...remove]);
        return store.updateAgentProfile(id, { meta: { ...profile.meta, disabled } });
      }
      const tools = (profile.tools || []).filter((n) => !remove.includes(n));
      return store.updateAgentProfile(id, { tools });
    },

    close() {
      store.flushPendingEvents();
      db.close();
    },
  };
  // Every read and write through the store first writes the held pieces, so nothing it sees or
  // changes (a rewind, a chat's delete) misses them. Cheap: one Map size test when nothing is held.
  for (const [name, fn] of Object.entries(store)) {
    if (typeof fn !== "function" || name === "appendEvent" || name === "flushPendingEvents" || name === "_insertEventRow") continue;
    store[name] = function (...args) {
      if (pendingEvents.size) store.flushPendingEvents();
      return fn.apply(this, args);
    };
  }

  store.seedAgentProfiles({ provider: seedProvider });
  for (const profile of store.listAgentProfiles()) registerAgent(profile);
  db.prepare("INSERT OR IGNORE INTO kv (key, value) SELECT ?, CAST(COALESCE(MAX(id), 0) AS TEXT) FROM events").run(OWNER_TEXT_SINCE);
  // Every chat linked to Telegram before telegramOriginKey existed is recorded too (idempotent).
  db.prepare("INSERT OR IGNORE INTO kv (key, value) SELECT 'tg-origin:' || chat_id, '1' FROM (SELECT chat_id FROM integration_links UNION SELECT chat_id FROM thread_links) WHERE chat_id IS NOT NULL").run();
  return store;
}

function profileFromRow(row) {
  let tools = [];
  let meta = {};
  try {
    tools = JSON.parse(row.tools_json || "[]");
  } catch {
    tools = [];
  }
  try {
    meta = JSON.parse(row.meta_json || "{}");
  } catch {
    meta = {};
  }
  meta = meta && typeof meta === "object" ? meta : {};
  // A row saved before the two copies were kept equal: meta.instructions is the newer one (only edits wrote it).
  const instructions = typeof meta.instructions === "string" ? meta.instructions : row.instructions || "";
  return {
    id: row.id,
    label: row.label,
    domain: row.domain || "",
    blurb: row.blurb || "",
    instructions,
    provider: row.provider || "cursor",
    model: row.model || null,
    tools: Array.isArray(tools) ? tools : [],
    meta: { ...meta, instructions },
    built_in: Boolean(row.built_in),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseAgentsWorked(raw) {
  if (!raw) return [];
  try {
    const list = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const id of list) {
      if (typeof id === "string" && id && !out.includes(id)) out.push(id);
    }
    return out;
  } catch {
    return [];
  }
}

function jobFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    model: row.model,
    mode: row.mode,
    agent: row.agent || "platform",
    triggerType: row.trigger_type,
    trigger: JSON.parse(row.trigger),
    delivery: JSON.parse(row.delivery),
    options: JSON.parse(row.options),
    enabled: Boolean(row.enabled),
    nextAt: row.next_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    userId: row.user_id || null,
  };
}

function jobRunFromRow(row) {
  return {
    id: row.id,
    jobId: row.job_id,
    chatId: row.chat_id,
    trigger: row.trigger,
    status: row.status,
    error: row.error,
    summary: row.summary,
    delivery: row.delivery ? JSON.parse(row.delivery) : null,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

// One usage event's tokens, whatever the engine's field names (token-usage.mjs usageParts).
function usageTotal(u) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (!u || typeof u !== "object") return 0;
  if (u.prompt_tokens != null) return n(u.prompt_tokens) + n(u.completion_tokens) + n(u.cache_creation_input_tokens);
  return (
    n(u.input_tokens ?? u.inputTokens ?? u.input) +
    n(u.output_tokens ?? u.outputTokens ?? u.output) +
    n(u.cache_read_input_tokens ?? u.cacheReadTokens ?? u.cacheRead) +
    n(u.cache_creation_input_tokens ?? u.cacheWriteTokens ?? u.cacheWrite)
  );
}
