// Reads of the usage events over a window (the token page, the usage badge, spend advice, the accounting
// report). A month of them is a few MB, but each row lies in its own page of the whole event log: with the
// system's page cache cold, 40 000 single disk reads. On the server's one thread that was a 26-45 s outage
// (2026-12-24), so the server asks the usage worker (usage-worker.mjs) and only the worker reads them.
import { chatsByDay, aggregateTokenUsage, dayWindowUtc, tokenUsageSince } from "./token-usage.mjs";
import { spendAdvice } from "./usage-advice.mjs";

/** db: any connection with both files; both: archive-db.mjs inBothFiles; runModels: run id -> { model, provider }. */
export function usageReads({ db, both, runModels = new Map() }) {
  return {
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
  };
}

const ago = (ms) => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;

/** What the server asks for, each a small answer made next to the rows. `reads`: usageReads (or the store). */
export const usageAnswers = (reads) => ({
  rows: (since, until = null, options = {}) => reads.usageRows(since, until, options),
  // GET /api/usage/tokens. date alone (days null): only that day's window is read.
  tokens({ days = null, date = null, timeZone, dayBreakdown = false }) {
    const now = new Date();
    let day;
    if (date) {
      const { since, until } = dayWindowUtc(date);
      day = chatsByDay(reads.usageRows(since, until, { needProvider: false }), { date, timeZone });
      if (!days) return { timeZone, day };
    }
    return { range: days, timeZone, dayBreakdown, ...aggregateTokenUsage(reads.usageRows(tokenUsageSince({ days, now }), null, { needProvider: false }), { days, now, timeZone }), ...(day ? { day } : {}) };
  },
  spend: () => spendAdvice(reads.usageRows(ago(8 * 24 * HOUR), null, { needProvider: false })),
  totals: () => ({ last5h: reads.usageSince(ago(5 * HOUR)), last7d: reads.usageSince(ago(7 * 24 * HOUR)) }),
  byProvider: () => ({ h5: reads.usageByProviderSince(ago(5 * HOUR)), d7: reads.usageByProviderSince(ago(7 * 24 * HOUR)) }),
});
