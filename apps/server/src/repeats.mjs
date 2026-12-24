// For seven hours on 2026-12-18 every streamed piece was stored up to ~2100 times (a held piece was written
// again by its own write event; fixed the same day in db.mjs writePending). The fold hides the copies, but
// they stayed: 8.5 of 19 million rows on a busy install, and opening one such chat read a million of them.
// Dropped here in short steps on a worker thread (repeats-worker.mjs), by the fold's own rule
// (@griffin/timeline STREAM_DEDUP), so what a chat shows is unchanged.
import { ARCHIVE_SCHEMA } from "./archive-db.mjs";

// From the change that brought it to a day after the fix: an install that updated late had it longer.
export const REPEATS_FROM = "2026-12-18T00:00:00.000Z";
export const REPEATS_TO = "2026-12-20T00:00:00.000Z";
export const REPEATS_DONE = "repeats:done";
const cursorKey = (schema) => `repeats:${schema}`;

// The first event id at or after `at` (ids follow time closely): a binary search, never a scan of the log.
function firstIdAt(db, schema, at) {
  const next = db.prepare(`SELECT id, at FROM ${schema}.events WHERE id >= ? ORDER BY id LIMIT 1`);
  let lo = 0;
  let hi = (db.prepare(`SELECT id FROM ${schema}.events ORDER BY id DESC LIMIT 1`).get()?.id ?? 0) + 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const row = next.get(mid);
    if (!row || row.at >= at) hi = mid;
    else lo = row.id + 1;
  }
  return lo;
}

const textOf = (row) => {
  try {
    const { text } = JSON.parse(row.data);
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
};
const streamed = (row) => row.run_id && (row.type === "text" || row.type === "thinking");
const sameRow = (a, b) => a.chat_id === b.chat_id && a.run_id === b.run_id && a.type === b.type && a.at === b.at && a.data === b.data;

/**
 * One step on one file: the next `limit` events of the window; copies that follow each other keep their first
 * (the fold's rule: five or more, or two or more of a piece of 8+ characters). ONE short transaction, only when
 * there is something to drop. { more, dropped, ms }: ms = the transaction, which the server's writes wait for.
 */
export function repeatsStep(db, { schema = "main", from = REPEATS_FROM, to = REPEATS_TO, limit = 2000 } = {}) {
  const read = db.prepare("SELECT value FROM main.kv WHERE key = ?").get(cursorKey(schema))?.value;
  const at = read ? JSON.parse(read) : { cursor: firstIdAt(db, schema, from) - 1, end: firstIdAt(db, schema, to) - 1, dropped: 0 };
  const save = () => db.prepare("INSERT INTO main.kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(cursorKey(schema), JSON.stringify(at));
  const rows = at.cursor < at.end ? db.prepare(`SELECT id, chat_id, run_id, type, at, data FROM ${schema}.events WHERE id > ? AND id <= ? ORDER BY id LIMIT ?`).all(at.cursor, at.end, limit) : [];
  const bursts = [];
  for (let i = 0, j; i < rows.length; i = j) {
    for (j = i + 1; j < rows.length && streamed(rows[i]) && sameRow(rows[i], rows[j]); ) j += 1;
    const count = j - i;
    if (count >= 5 || (count >= 2 && (textOf(rows[i])?.length ?? 0) >= 8)) bursts.push([rows[i], rows[j - 1].id]);
    // The last burst may go on in the next step: that one starts at its first row again.
    at.cursor = j < rows.length ? rows[j - 1].id : rows[i].id - 1;
  }
  if (rows.length < limit) at.cursor = at.end;
  const started = performance.now();
  let dropped = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    const drop = db.prepare(`DELETE FROM ${schema}.events WHERE id > ? AND id <= ? AND chat_id = ? AND run_id = ? AND type = ? AND at = ? AND data = ?`);
    for (const [first, last] of bursts) dropped += Number(drop.run(first.id, last, first.chat_id, first.run_id, first.type, first.at, first.data).changes);
    at.dropped += dropped;
    save();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { more: at.cursor < at.end, dropped, total: at.dropped, ms: performance.now() - started };
}

/** One snapshot made by older folding code: never read again (timeline-cache.mjs loadSnap). True while some remain. */
export function dropOldSnap(db, fold) {
  if (!fold) return false;
  return db.prepare("DELETE FROM main.timeline_snaps WHERE chat_id = (SELECT chat_id FROM main.timeline_snaps WHERE fold != ? LIMIT 1)").run(fold).changes > 0;
}

export const repeatsSchemas = (archived) => (archived ? ["main", ARCHIVE_SCHEMA] : ["main"]);

/**
 * The wait after a step that took `took` ms. Every commit of another connection also empties the server's kv
 * cache (db.mjs syncKvVersion: 14 MB read again by the next chat list on a busy install), so by day at most one
 * step every five seconds and a tenth of the disk's time; at night (00-07) half of it.
 */
export const repeatsPause = (took, hour) => (hour < 7 ? Math.max(500, took) : Math.max(5000, took * 9));
