// Cold chats' events — any chat with no activity (an event, or someone opening it) for a week: COLD
// below — live in a second SQLite file next to the main one (<name>.archive.sqlite), so the file every
// request reads stays small enough for the page cache (a busy install: 13 GB, every read waiting on
// the disk; owner 2026-12-22: «چت های بیشتر از 7 روز به فضای سرد منتقل بشن… وقتی باز شدن، بیان به گرم
// دوباره تا هفت روز، خیلی هم باید سریع باشه»). Nothing is deleted: rows are moved, a batch at a time, by
// a worker thread with its own connection (archive-worker.mjs). A chat opened or written to is warm
// again at once (its reads never waited: they read both files) and its rows come back first.
//
// - Reads: every connection that reads a chat's events ATTACHes the file as `archive`; the temp view
//   chat_events is both files (UNION ALL, forced onto events_chat), for reads constrained by chat_id
//   with bound values only — a join or a correlated subquery through it scans the whole index, so
//   those name both files themselves (db.mjs arms). A chat whose events are split across the files
//   (a batch in flight, a new message into a cold chat) reads the same either way.
// - Where a chat's events are: chats.events_in — NULL (main), 'archive', 'split' (both; a write into
//   a chat whose events are in the archive sets it). The mover finds chats in the wrong file by that column.
// - A batch: across two WAL files one transaction is not atomic, so it is copy, then delete from the
//   source only the rows the target holds. While a batch is in flight its range sits in
//   main.archive_moving (set before or with the copy, cleared with the main file's delete); every
//   read hides the archive's rows in that range (keepArchived), so a reader sees each row once, and
//   a stop between the two steps is undone on open (healMove: the source's copy goes). The mover's
//   connection commits with synchronous=FULL, so the copy is on disk before the source's rows go.
// - The message search: the archive has its own events_fts; a move copies the rows' index entries
//   (the main file's delete trigger drops its own); a move back lets the main file's trigger index them.
import { existsSync } from "node:fs";
import path from "node:path";
import { SEARCH_TYPES } from "./db.mjs";

export const ARCHIVE_SCHEMA = "archive";
// Days without activity after which a chat is cold (config ARCHIVE_COLD_DAYS).
export const DEFAULT_COLD_DAYS = 7;
export const MOVE_BATCH = 2000;
const MOVES_KEY = "archive:batches"; // main kv: batches so far (the blob sweep's "did anything move?")

// The batch in flight (one row at most), in the main file. Made on open by the server (openStore).
export const MOVING_SQL = "CREATE TABLE IF NOT EXISTS main.archive_moving (chat_id TEXT NOT NULL, lo INTEGER NOT NULL, hi INTEGER NOT NULL, dir TEXT NOT NULL)";
/** The condition an archive row `alias` needs to be read: not in the range of the batch in flight. */
export const keepArchived = (alias, id = `${alias}.id`) => `NOT EXISTS (SELECT 1 FROM main.archive_moving m WHERE m.chat_id = ${alias}.chat_id AND ${id} BETWEEN m.lo AND m.hi)`;
/** A SELECT on each file joined: arm(schema prefix, condition for its alias). One file when not `archived`. */
export const inBothFiles = (archived) => (arm) => (archived ? `${arm("main.", () => "1")} UNION ALL ${arm("archive.", keepArchived)}` : arm("main.", () => "1"));

/** The archive file of a main database file: griffin.sqlite → griffin.archive.sqlite (null for :memory:). */
export function archivePathOf(file) {
  if (!file || file === ":memory:" || String(file).startsWith("file:")) return null;
  const { dir, name, ext } = path.parse(String(file));
  return path.join(dir, `${ext === ".sqlite" || ext === ".db" ? name : `${name}${ext}`}.archive.sqlite`);
}

/**
 * ATTACHes the archive file as `archive` (making it, with its tables, when `create`). False when there
 * is none to attach (an in-memory database, or no file and not `create`). A read-only connection
 * opens it read-only too (SQLite gives an attached file the main connection's flags).
 */
export function attachArchive(db, mainFile, { create = true } = {}) {
  const file = archivePathOf(mainFile);
  if (!file || (!create && !existsSync(file))) return false;
  db.prepare(`ATTACH DATABASE ? AS ${ARCHIVE_SCHEMA}`).run(file);
  if (!create) return true;
  db.exec(`PRAGMA archive.journal_mode = WAL; PRAGMA archive.synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS archive.events (id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, run_id TEXT, type TEXT NOT NULL, data TEXT NOT NULL, at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS archive.events_chat ON events(chat_id, id);
    CREATE INDEX IF NOT EXISTS archive.events_usage_at ON events(at) WHERE type = 'usage';
    CREATE INDEX IF NOT EXISTS archive.events_run_started ON events(chat_id, id) WHERE type = 'run.started';
    CREATE INDEX IF NOT EXISTS archive.events_manifest ON events(id) WHERE type = 'manifest';
    ${MOVING_SQL};`);
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS archive.events_fts USING fts5(chat_id UNINDEXED, body, prefix = '2 3');
      CREATE TRIGGER IF NOT EXISTS archive.events_fts_ad AFTER DELETE ON events WHEN OLD.type IN (${SEARCH_TYPES})
      BEGIN DELETE FROM events_fts WHERE rowid = OLD.id; END;`);
  } catch {
    /* a SQLite without FTS5: the archive is not searched, like the main file */
  }
  return true;
}

const hasTable = (db, schema, name) => Boolean(db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE name = ?`).get(name));
const fileOf = (to) => (to === "archive" ? ["main", ARCHIVE_SCHEMA] : [ARCHIVE_SCHEMA, "main"]);

// Deletes from the source the rows of a batch the target already holds (a range in both files).
const dropCopied = (db, src, dst, chat, lo, hi) =>
  db.prepare(`DELETE FROM ${src}.events WHERE chat_id = ? AND id BETWEEN ? AND ? AND id IN (SELECT id FROM ${dst}.events WHERE chat_id = ? AND id BETWEEN ? AND ?)`)
    .run(chat, lo, hi, chat, lo, hi).changes;

// Finishes a batch a stop left in flight: its source's copy goes (idempotent). On open, before reads.
export function healMove(db) {
  let healed = 0;
  for (const mark of db.prepare("SELECT chat_id, lo, hi, dir FROM main.archive_moving").all()) {
    const [src, dst] = fileOf(mark.dir);
    healed += dropCopied(db, src, dst, mark.chat_id, mark.lo, mark.hi);
  }
  db.exec("DELETE FROM main.archive_moving");
  return healed;
}

// Cold: no activity for `coldDays` — archived or not, in the list or not (sub and side chats, job
// runs), pinned too (reads are the same from either file). Activity is chats.active_at (an event or an
// open, written at most every ACTIVE_EVERY_MS: db.mjs) or, for a chat from before it, updated_at.
// Measured on a busy install (2026-12-22, 2000 sampled events): chats idle 7 days held 51% of the
// events, 72% of their bytes (archived ones alone: 10%, 16%).
export const ACTIVITY = "max(COALESCE(c.active_at, ''), c.updated_at)";
const BACK = `FROM main.chats c WHERE c.events_in IS NOT NULL AND NOT ($on AND ${ACTIVITY} < $idle)`;
const OUT = `FROM main.chats c WHERE (c.events_in IS NULL OR c.events_in = 'split') AND ${ACTIVITY} < $idle`;
const when = (now, enabled, coldDays) => ({ on: enabled ? 1 : 0, idle: new Date(now - (Number(coldDays) > 0 ? Number(coldDays) : DEFAULT_COLD_DAYS) * 86_400_000).toISOString() });

/**
 * The chats whose events sit in the wrong file: { back, out } — back: in the archive (or split) but
 * warm again (or the feature is off); out: cold, still in the main file.
 */
export function pendingMoves(db, { enabled = true, coldDays = DEFAULT_COLD_DAYS, now = Date.now() } = {}) {
  const { on, idle } = when(now, enabled, coldDays);
  const back = db.prepare(`SELECT COUNT(*) AS n ${BACK}`).get({ on, idle }).n;
  const out = enabled ? db.prepare(`SELECT COUNT(*) AS n ${OUT}`).get({ idle }).n : 0;
  return { back, out };
}

const IDLE_RUNS = "NOT EXISTS (SELECT 1 FROM main.runs r WHERE r.chat_id = c.id AND r.status = 'running')";

// Back first, the chat touched last first (the one just opened); then out, the oldest first, never a
// chat with a run going. `keep`: the chat of the last batch, { chat, to } — a move back goes on as
// long as nothing else asked; a move out while the chat is still cold, idle and nothing waits to come
// back (each pick reads all of chats; a busy install's backlog is tens of thousands of batches).
function pick(db, { enabled, toArchive, coldDays, now, keep, warmAsked }) {
  const { on, idle } = when(now, enabled, coldDays);
  if (keep?.to === "main" && !warmAsked) return keep;
  const back = db.prepare(`SELECT c.id ${BACK} ORDER BY ${ACTIVITY} DESC LIMIT 1`).get({ on, idle });
  if (back) return { chat: back.id, to: "main" };
  if (!enabled || !toArchive) return null;
  if (keep?.to === "archive" && db.prepare(`SELECT 1 ${OUT} AND c.id = $id AND ${IDLE_RUNS}`).get({ idle, id: keep.chat })) return keep;
  const out = db.prepare(`SELECT c.id ${OUT} AND ${IDLE_RUNS} ORDER BY ${ACTIVITY} LIMIT 1`).get({ idle });
  return out ? { chat: out.id, to: "archive" } : null;
}

const tx = (db, fn) => {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};
const bump = (db) => db.prepare("INSERT INTO main.kv (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1").run(MOVES_KEY);

/** One batch of one chat: up to `batch` rows into its file, or the chat marked done. */
export function moveBatch(db, chat, to, { batch = MOVE_BATCH } = {}) {
  const [src, dst] = fileOf(to);
  const rows = db.prepare(`SELECT id FROM ${src}.events INDEXED BY events_chat WHERE chat_id = ? ORDER BY id LIMIT ?`).all(chat, batch);
  if (!rows.length) {
    // In the same statement as the check: a row the server writes meanwhile is either seen here (the
    // next step moves it) or written after the mark (and marks the chat split).
    db.prepare(`UPDATE main.chats SET events_in = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM ${src}.events WHERE chat_id = ?)`).run(to === "archive" ? "archive" : null, chat, chat);
    return 0;
  }
  const lo = rows[0].id;
  const hi = rows.at(-1).id;
  const range = [chat, lo, hi];
  const mark = () => db.prepare("INSERT INTO main.archive_moving (chat_id, lo, hi, dir) VALUES (?, ?, ?, ?)").run(...range, to);
  const unmark = () => db.exec("DELETE FROM main.archive_moving");
  const copy = () => {
    // The source wins over a stale copy in the archive; into the main file only what is missing (its
    // insert trigger indexes each row, and a replaced row would leave a search entry behind).
    db.prepare(`INSERT OR ${dst === "main" ? "IGNORE" : "REPLACE"} INTO ${dst}.events (id, chat_id, run_id, type, data, at)
      SELECT id, chat_id, run_id, type, data, at FROM ${src}.events WHERE chat_id = ? AND id BETWEEN ? AND ?`).run(...range);
    // Into the archive: the search entries go along (a move back is indexed by the main file's trigger).
    if (to === "archive" && hasTable(db, "main", "events_fts") && hasTable(db, ARCHIVE_SCHEMA, "events_fts")) {
      const drop = db.prepare("DELETE FROM archive.events_fts WHERE rowid = CAST(? AS INTEGER)");
      const read = db.prepare("SELECT chat_id, body FROM main.events_fts WHERE rowid = CAST(? AS INTEGER)");
      const put = db.prepare("INSERT INTO archive.events_fts (rowid, chat_id, body) VALUES (?, ?, ?)");
      for (const { id } of db.prepare(`SELECT id FROM main.events WHERE chat_id = ? AND id BETWEEN ? AND ? AND type IN (${SEARCH_TYPES})`).all(...range)) {
        const entry = read.get(id);
        drop.run(id);
        if (entry) put.run(id, entry.chat_id, entry.body);
      }
    }
  };
  if (to === "archive") {
    // main: the range is hidden in the archive from now on, and the chat is split until its last batch
    // (warm again half way, it comes back: BACK)
    tx(db, () => (unmark(), mark(), db.prepare("UPDATE main.chats SET events_in = 'split' WHERE id = ? AND events_in IS NULL").run(chat)));
    tx(db, copy); // archive
    tx(db, () => (dropCopied(db, src, dst, ...range), unmark(), bump(db))); // main: rows gone and range shown, at once
  } else {
    tx(db, () => (copy(), unmark(), mark(), bump(db))); // main: the rows, and their archive copies hidden
    tx(db, () => dropCopied(db, src, dst, ...range)); // archive
    tx(db, unmark);
  }
  return rows.length;
}

/**
 * One step of the mover (archive-worker.mjs): a batch of the first chat in the wrong file — moves back
 * first (a chat warm again), into the archive only when `toArchive` (the scheduler's quiet time).
 * `keep`: the last batch's { chat, to }, to go on with it without a full pick (pick); `warmAsked`: a
 * chat was opened since, look again. { more, chat, to, moved, ms } — ms: the batch alone (its
 * transactions), for the worker to size the next one.
 */
export function moveStep(db, { enabled = true, toArchive = true, coldDays = DEFAULT_COLD_DAYS, batch = MOVE_BATCH, keep = null, warmAsked = false, now = Date.now() } = {}) {
  const next = pick(db, { enabled, toArchive, coldDays, now, keep, warmAsked });
  if (!next) return { more: false };
  const started = performance.now();
  const moved = moveBatch(db, next.chat, next.to, { batch });
  const ms = performance.now() - started;
  db.exec("PRAGMA main.wal_checkpoint(PASSIVE); PRAGMA archive.wal_checkpoint(PASSIVE);");
  return { more: true, ...next, moved, ms };
}

/** The blob sweep's guard: changes whenever a batch moved rows. */
export const movesSoFar = (db) => Number(db.prepare("SELECT value FROM main.kv WHERE key = ?").get(MOVES_KEY)?.value || 0);
