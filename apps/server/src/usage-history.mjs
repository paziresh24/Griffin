// Permanent usage history on the accounting hub (owner 2026-12-06: «ریز مصرف از اول نصب‌ها تا امروز»).
//
// A report carries only the last 14 days and the hub kept only the newest one per install, so a month
// later the first weeks were gone. Every report the hub receives now also writes its buckets here:
//   usage_hourly       one row per install, account slot and UTC hour (what «since the weekly reset» is summed from)
//   usage_daily_model  one row per install, account slot, UTC day and model (who spent what, on which model)
// Each row carries the identity the slot had then (type, email, org, key fingerprint, label), because a slot
// can later be deleted or logged into another account.
//
// A bucket only ever grows: the oldest hour or day of a report can be cut short by its window, and a short
// copy must not replace the whole one.

const HOURLY = `
CREATE TABLE IF NOT EXISTS usage_hourly (
  install TEXT NOT NULL,
  account TEXT NOT NULL,
  hour TEXT NOT NULL,
  type TEXT, email TEXT, org TEXT, fp TEXT, label TEXT,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0,
  seen_at TEXT,
  PRIMARY KEY (install, account, hour)
);
CREATE INDEX IF NOT EXISTS usage_hourly_hour ON usage_hourly(hour);
CREATE TABLE IF NOT EXISTS usage_daily_model (
  install TEXT NOT NULL,
  account TEXT NOT NULL,
  day TEXT NOT NULL,
  model TEXT NOT NULL,
  type TEXT, email TEXT, org TEXT, fp TEXT, label TEXT,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0,
  seen_at TEXT,
  PRIMARY KEY (install, account, day, model)
);
CREATE INDEX IF NOT EXISTS usage_daily_model_day ON usage_daily_model(day);
`;

const n = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
const usdOf = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(1e7, Number(v))) : 0);
const text = (v, max) => (v == null || v === "" ? null : String(v).slice(0, max));
const COLS = "input, output, cache_write, cache_read, total, turns, usd";
const SET = "input = excluded.input, output = excluded.output, cache_write = excluded.cache_write, cache_read = excluded.cache_read, total = excluded.total, turns = excluded.turns, usd = excluded.usd, type = excluded.type, email = excluded.email, org = excluded.org, fp = excluded.fp, label = excluded.label, seen_at = excluded.seen_at";

/** @param db a node:sqlite DatabaseSync */
export function createUsageHistory(db) {
  db.exec(HOURLY);
  const putHour = db.prepare(
    `INSERT INTO usage_hourly (install, account, hour, type, email, org, fp, label, ${COLS}, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(install, account, hour) DO UPDATE SET ${SET} WHERE excluded.total >= usage_hourly.total`,
  );
  const putDay = db.prepare(
    `INSERT INTO usage_daily_model (install, account, day, model, type, email, org, fp, label, ${COLS}, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(install, account, day, model) DO UPDATE SET ${SET} WHERE excluded.total >= usage_daily_model.total`,
  );

  /**
   * Write the buckets of one install's usage: by = { account: { hours: [{h, input…usd}], modelDays: { model: [{date, …}] } } },
   * identity = (accountId) → { type, email, org, fp, label }. Returns how many rows were offered.
   */
  function ingest(install, by, identity = () => ({}), now = new Date()) {
    const seen = now.toISOString();
    let rows = 0;
    db.exec("BEGIN");
    try {
      for (const [account, v] of Object.entries(by || {})) {
        const id = identity(account) || {};
        const who = [text(id.type, 24), text(id.email, 120)?.toLowerCase() ?? null, text(id.org, 40), text(id.fp, 20), text(id.label, 80)];
        for (const b of v?.hours || []) {
          if (!/^\d{4}-\d\d-\d\dT\d\d$/.test(String(b?.h))) continue;
          putHour.run(install, account, b.h, ...who, n(b.input), n(b.output), n(b.cacheWrite), n(b.cacheRead), n(b.total), n(b.turns), usdOf(b.usd), seen);
          rows += 1;
        }
        for (const [model, days] of Object.entries(v?.modelDays || {})) {
          for (const d of days || []) {
            if (!/^\d{4}-\d\d-\d\d$/.test(String(d?.date))) continue;
            putDay.run(install, account, d.date, String(model).slice(0, 60), ...who, n(d.input), n(d.output), n(d.cacheWrite), n(d.cacheRead), n(d.total), n(d.turns), usdOf(d.usd), seen);
            rows += 1;
          }
        }
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return rows;
  }

  // Which rows belong to an account: its email (a seat), or one of its key fingerprints (a login with no email).
  function whose({ emails = [], fingerprints = [], type = null } = {}) {
    const parts = [];
    const args = [];
    const mails = emails.map((e) => String(e).toLowerCase()).filter(Boolean);
    if (mails.length) {
      parts.push(`email IN (${mails.map(() => "?").join(",")})`);
      args.push(...mails);
    }
    const fps = fingerprints.filter(Boolean);
    if (fps.length) {
      parts.push(`fp IN (${fps.map(() => "?").join(",")})`);
      args.push(...fps);
    }
    if (!parts.length) return { sql: "0", args: [] };
    return { sql: `(${parts.join(" OR ")})${type ? " AND type = ?" : ""}`, args: type ? [...args, type] : args };
  }

  /** What an account spent since `sinceIso` (rounded down to its hour), per install: [{ install, input…usd }], biggest first. */
  function sinceByInstall(match, sinceIso) {
    const w = whose(match);
    return db
      .prepare(
        `SELECT install, SUM(input) input, SUM(output) output, SUM(cache_write) cacheWrite, SUM(cache_read) cacheRead, SUM(total) total, SUM(turns) turns, SUM(usd) usd
         FROM usage_hourly WHERE hour >= ? AND ${w.sql} GROUP BY install ORDER BY SUM(total) - SUM(cache_read) DESC`,
      )
      .all(String(sinceIso).slice(0, 13), ...w.args)
      .map((r) => ({ ...r }));
  }

  /**
   * Models are kept per UTC day, so the day a window opens in holds hours from before it. The hourly rows know how much of that day
   * (by cost, else by tokens) falls at or after `sinceIso`: { day, share: Map install → 0..1 }. The model rows of that day are scaled by it
   * (assuming the mix of the day is even), so a reset late in the UTC day no longer counts the hours before it
   * (2026-12-13: Mr. Beigi's «Opus ۴۸٪» counted all of the reset day).
   */
  function boundaryShare(match, sinceIso) {
    const w = whose(match);
    const day = String(sinceIso).slice(0, 10);
    const from = String(sinceIso).slice(0, 13);
    const rows = db
      .prepare(
        `SELECT install, SUM(CASE WHEN hour >= ? THEN usd ELSE 0 END) afterUsd, SUM(usd) wholeUsd, SUM(CASE WHEN hour >= ? THEN total ELSE 0 END) afterTotal, SUM(total) wholeTotal
         FROM usage_hourly WHERE substr(hour, 1, 10) = ? AND ${w.sql} GROUP BY install`,
      )
      .all(from, from, day, ...w.args);
    const share = new Map(rows.map((r) => [r.install, r.wholeUsd > 0 ? r.afterUsd / r.wholeUsd : r.wholeTotal > 0 ? r.afterTotal / r.wholeTotal : 1]));
    return { day, share };
  }

  /** What an account spent on each model since the UTC day `sinceDay` (YYYY-MM-DD), per install, day and model: [{ install, day, model, input…usd }]. Models are kept per day, so the first day is whole. */
  function modelsSince(match, sinceDay) {
    const w = whose(match);
    return db
      .prepare(
        `SELECT install, day, model, SUM(input) input, SUM(output) output, SUM(cache_write) cacheWrite, SUM(cache_read) cacheRead, SUM(total) total, SUM(turns) turns, SUM(usd) usd
         FROM usage_daily_model WHERE day >= ? AND ${w.sql} GROUP BY install, day, model ORDER BY install, day, model`,
      )
      .all(String(sinceDay).slice(0, 10), ...w.args)
      .map((r) => ({ ...r }));
  }

  /** Per day and install and account: the permanent record for the page and for exports. */
  function daily({ from = "0000-00-00", to = "9999-99-99", install = null } = {}) {
    return db
      .prepare(
        `SELECT substr(hour, 1, 10) day, install, account, MAX(type) type, MAX(email) email, MAX(label) label,
                SUM(input) input, SUM(output) output, SUM(cache_write) cacheWrite, SUM(cache_read) cacheRead, SUM(total) total, SUM(turns) turns, SUM(usd) usd
         FROM usage_hourly WHERE substr(hour, 1, 10) >= ? AND substr(hour, 1, 10) <= ? ${install ? "AND install = ?" : ""}
         GROUP BY day, install, account ORDER BY day, install, account`,
      )
      .all(from, to, ...(install ? [install] : []))
      .map((r) => ({ ...r }));
  }

  function models({ from = "0000-00-00", to = "9999-99-99", install = null } = {}) {
    return db
      .prepare(
        `SELECT day, install, account, model, type, email, label, input, output, cache_write cacheWrite, cache_read cacheRead, total, turns, usd
         FROM usage_daily_model WHERE day >= ? AND day <= ? ${install ? "AND install = ?" : ""} ORDER BY day, install, account, model`,
      )
      .all(from, to, ...(install ? [install] : []))
      .map((r) => ({ ...r }));
  }

  /** How far back the record goes, and how much it holds. */
  function coverage() {
    const h = db.prepare("SELECT MIN(substr(hour, 1, 10)) first, MAX(substr(hour, 1, 10)) last, COUNT(*) rows FROM usage_hourly").get();
    const perInstall = db.prepare("SELECT install, MIN(substr(hour, 1, 10)) first, MAX(substr(hour, 1, 10)) last FROM usage_hourly GROUP BY install ORDER BY install").all();
    return { first: h.first || null, last: h.last || null, hourRows: Number(h.rows), modelRows: Number(db.prepare("SELECT COUNT(*) c FROM usage_daily_model").get().c), installs: perInstall.map((r) => ({ ...r })) };
  }

  return { ingest, sinceByInstall, modelsSince, boundaryShare, daily, models, coverage };
}
