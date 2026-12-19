import { genv } from "./env.mjs";
import { costOf } from "./pricing.mjs";

// Token consumption over time for Settings → «مصرف توکن» (GET /api/usage/tokens): every
// recorded turn (a `usage` event) bucketed by day, by model and by chat. Pure — the store hands in rows.

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// The four parts of one turn, each counted once. The engines report differently: OpenAI-compatible
// (GLM) puts the cached part inside prompt_tokens; Anthropic and Cursor report cache reads/writes
// apart from fresh input.
export function usageParts(usage) {
  const u = usage && typeof usage === "object" ? usage : {};
  let input;
  let cacheRead;
  if (u.prompt_tokens != null) {
    cacheRead = num(u.prompt_tokens_details?.cached_tokens);
    input = Math.max(0, num(u.prompt_tokens) - cacheRead);
  } else {
    cacheRead = num(u.cache_read_input_tokens ?? u.cacheReadTokens ?? u.cacheRead);
    input = num(u.input_tokens ?? u.inputTokens ?? u.input);
  }
  const output = num(u.completion_tokens ?? u.output_tokens ?? u.outputTokens ?? u.output);
  const cacheWrite = num(u.cache_creation_input_tokens ?? u.cacheWriteTokens ?? u.cacheWrite);
  return { input, output, cacheWrite, cacheRead, total: input + output + cacheWrite + cacheRead };
}

const empty = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 });
const add = (into, p) => {
  for (const key of Object.keys(p)) into[key] += p[key];
};

// The owner's day boundary: GRIFFIN_TZ, else the server's own zone.
export const ownerTimeZone = () => genv("TZ", "") || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

// Calendar day in a zone, as YYYY-MM-DD (en-CA formats exactly that).
// One formatter per zone: building one per row cost ~4 s for 22k rows (the app is blocked meanwhile).
const dayFormats = new Map();
function dayKey(date, timeZone) {
  if (!dayFormats.has(timeZone)) dayFormats.set(timeZone, new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }));
  return dayFormats.get(timeZone).format(date);
}

export const TOKEN_USAGE_MAX_DAYS = 90;

// First instant worth reading for a `days`-day window: one day earlier than needed, so no zone offset
// can cut the first day short. Rows outside the window are dropped by the aggregation.
export function tokenUsageSince({ days, now = new Date() }) {
  return new Date(now.getTime() - (days + 1) * 86_400_000).toISOString();
}

/**
 * rows: [{ at, chatId, title, model, usage }] -> { days, totals, byModel, byChat, chatCount }.
 * `days` are the last N calendar days ending today, oldest first, empty days included.
 */
export function aggregateTokenUsage(rows, { days = 30, now = new Date(), timeZone = "UTC", chatLimit = 50 } = {}) {
  const keys = [];
  for (let i = days - 1; i >= 0; i -= 1) keys.push(dayKey(new Date(now.getTime() - i * 86_400_000), timeZone));
  const freshOf = (p) => p.input + p.output + p.cacheWrite;
  const byDay = new Map(keys.map((date) => [date, { date, ...empty(), fresh: 0, turns: 0, cost: 0, byModel: {}, freshByModel: {}, turnsByModel: {} }]));
  const models = new Map();
  const chats = new Map();
  const totals = { ...empty(), fresh: 0, turns: 0, cost: 0 };
  for (const row of rows) {
    const at = new Date(row.at);
    if (Number.isNaN(at.getTime())) continue;
    const day = byDay.get(dayKey(at, timeZone));
    if (!day) continue;
    const p = usageParts(row.usage);
    if (!p.total) continue;
    const model = row.model || "unknown";
    const fresh = freshOf(p);
    const cost = costOf(p, model);
    add(day, p);
    day.fresh += fresh;
    day.turns += 1;
    day.cost += cost;
    day.byModel[model] = (day.byModel[model] || 0) + p.total;
    day.freshByModel[model] = (day.freshByModel[model] || 0) + fresh;
    day.turnsByModel[model] = (day.turnsByModel[model] || 0) + 1;
    add(totals, p);
    totals.fresh += fresh;
    totals.turns += 1;
    totals.cost += cost;
    if (!models.has(model)) models.set(model, { model, ...empty(), fresh: 0, cost: 0, turns: 0 });
    const m = models.get(model);
    add(m, p);
    m.fresh += fresh;
    m.cost += cost;
    m.turns += 1;
    if (!chats.has(row.chatId)) chats.set(row.chatId, { chatId: row.chatId, title: row.title || "", ...empty(), fresh: 0, cost: 0, turns: 0, models: [] });
    const c = chats.get(row.chatId);
    add(c, p);
    c.fresh += fresh;
    c.cost += cost;
    c.turns += 1;
    if (!c.models.includes(model)) c.models.push(model);
  }
  const desc = (a, b) => b.total - a.total;
  return {
    days: [...byDay.values()],
    totals,
    byModel: [...models.values()].sort(desc),
    byChat: [...chats.values()].sort(desc).slice(0, chatLimit),
    chatCount: chats.size,
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real calendar date written YYYY-MM-DD. */
export const isDateKey = (s) => {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};

/**
 * UTC window [since, until) that surely holds the whole owner's calendar day `date`, whatever the zone
 * (±1 day around the date's UTC midnight). The exact day is cut afterwards by chatsByDay with dayKey,
 * so the first hours after local midnight (Tehran 00:00–03:30 = the previous UTC day) are never lost.
 */
export function dayWindowUtc(date) {
  const start = Date.parse(`${date}T00:00:00Z`);
  return { since: new Date(start - 86_400_000).toISOString(), until: new Date(start + 2 * 86_400_000).toISOString() };
}

/**
 * One owner's calendar day, per chat. rows: store.usageRows() ({ at, chatId, title, model, usage }).
 * -> { date, totals, chats } — totals and chats are built in the same loop, so Σ chats === totals.
 * sharePct (0–100) is the chat's share of the day by cost (the quota a token burns is price-weighted);
 * with no priced model it falls back to fresh, then total, and is 0 on an empty day (never NaN).
 * chats: biggest first by cost, then fresh, then total.
 */
export function chatsByDay(rows, { date, timeZone = "UTC" } = {}) {
  const zero = () => ({ ...empty(), fresh: 0, cost: 0, turns: 0 });
  const totals = zero();
  const chats = new Map();
  for (const row of rows || []) {
    const at = new Date(row.at);
    if (Number.isNaN(at.getTime()) || dayKey(at, timeZone) !== date) continue;
    const p = usageParts(row.usage);
    if (!p.total) continue;
    const model = row.model || "unknown";
    const fresh = p.input + p.output + p.cacheWrite;
    const cost = costOf(p, model);
    if (!chats.has(row.chatId)) chats.set(row.chatId, { chatId: row.chatId, title: row.title || "", ...zero(), models: [], lastAt: null });
    const c = chats.get(row.chatId);
    for (const target of [totals, c]) {
      add(target, p);
      target.fresh += fresh;
      target.cost += cost;
      target.turns += 1;
    }
    if (!c.models.includes(model)) c.models.push(model);
    if (!c.lastAt || at.toISOString() > c.lastAt) c.lastAt = at.toISOString();
  }
  const basis = totals.cost > 0 ? "cost" : totals.fresh > 0 ? "fresh" : "total";
  const list = [...chats.values()].map((c) => ({ ...c, sharePct: totals[basis] > 0 ? (c[basis] / totals[basis]) * 100 : 0 }));
  list.sort((a, b) => b.cost - a.cost || b.fresh - a.fresh || b.total - a.total);
  return { date, totals, chats: list };
}
