// The message search: what a query matches (searchMatch) and the chats that hold it (chatHits), on any
// connection with both files. The server asks the search worker (usage-worker.mjs createSearchWorker): with
// the page cache cold, one search of the archive read the disk for 52 s on the server's one thread (2026-12-27).
import { ARCHIVE_SCHEMA, keepArchived } from "./archive-db.mjs";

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

export function chatHits(db, query, { limit = 500, scan = 2000, snippets = 40, userId = null, chatId = null, archived = false } = {}) {
  const built = searchMatch(query);
  if (!built) return [];
  const hits = new Map();
  // Each file's own index (archived chats' messages are in the archive's, archive-db.mjs), newest first across both.
  const files = archived && db.prepare(`SELECT 1 FROM ${ARCHIVE_SCHEMA}.sqlite_master WHERE name = 'events_fts'`).get() ? ["main", ARCHIVE_SCHEMA] : ["main"];
  const reads = files.map((schema) => [schema, db.prepare(`SELECT f.rowid AS id, f.chat_id, c.title, c.updated_at, c.job_id, c.parent_chat_id, c.side_of FROM ${schema}.events_fts f JOIN chats c ON c.id = f.chat_id
    WHERE events_fts MATCH ? AND c.user_id IS ? ${chatId ? "AND f.chat_id = ?" : ""} ${schema === "main" ? "" : `AND ${keepArchived("f", "f.rowid")}`} ORDER BY f.rowid DESC LIMIT ?`)]);
  // The event itself is read only for a row that makes a hit: each is a page of its own in the event log,
  // and a common word matches 2000 rows of far fewer chats.
  const eventOf = Object.fromEntries(files.map((schema) => [schema, db.prepare(`SELECT type, run_id FROM ${schema}.events WHERE id = ?`)]));
  const collect = (match, isLoose) => {
    const args = chatId ? [match, userId == null ? null : String(userId), String(chatId), scan] : [match, userId == null ? null : String(userId), scan];
    const rows = reads.flatMap(([schema, read]) => read.all(...args).map((r) => ({ ...r, schema })));
    if (reads.length > 1) rows.sort((a, b) => b.id - a.id);
    for (const r of rows.slice(0, scan)) {
      if (hits.size >= limit) break;
      const key = chatId ? r.id : r.chat_id;
      if (hits.has(key)) continue;
      const event = eventOf[r.schema].get(r.id);
      if (!event) continue; // the index is ahead of a deleted event
      // The timeline message that shows it (@griffin/timeline ids): u<event>, n<event>, r<run>.
      const message = event.type === "user" ? `u${r.id}` : event.type === "tg.note" ? `n${r.id}` : event.run_id ? `r${event.run_id}` : null;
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
}

/**
 * hits(query, options), but one at a time per person or chat: typing asks again for every pause, and only
 * the newest question matters. One that waited behind a slow search and was overtaken answers null.
 */
export function newestOnly(hits) {
  const lanes = new Map(); // key -> { next }
  return (key, query, options) => new Promise((resolve, reject) => {
    const ask = { query, options, resolve, reject };
    const lane = lanes.get(key);
    if (lane) {
      lane.next?.resolve(null);
      lane.next = ask;
      return;
    }
    const mine = { next: null };
    lanes.set(key, mine);
    const run = async ({ query, options, resolve, reject }) => {
      try {
        resolve(await hits(query, options));
      } catch (error) {
        reject(error);
      }
      const next = mine.next;
      mine.next = null;
      if (next) run(next);
      else lanes.delete(key);
    };
    run(ask);
  });
}
