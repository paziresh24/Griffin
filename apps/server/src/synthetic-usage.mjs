// Synthetic.new weekly credits (https://synthetic.new/rate-limits, read 2026-12-01): ONLY a weekly
// limit, no 5-hour or monthly one, and it does not reset on a timer — every 202 minutes the account
// gets 2% of its weekly total back, so an empty account is full again after one week and burst
// use costs nothing extra. GET {origin}/v2/quotas does not count against the limit.
//
// Shape of a live answer (measured 2026-12-01 with a real key):
//   { subscription: { limit: 500, requests: 0, renewsAt },                  <- per-202-min requests, NOT the plan
//     search: { hourly: { limit, requests, renewsAt } },
//     planWeeklyLimit: { percentRemaining: 88.82, nextRegenAt, nextRegenPercent: 2 } }
// The weekly plan is planWeeklyLimit and it is a PERCENTAGE, not a total: `subscription` is a
// per-window request counter that renews four times an hour, so reading it as «the weekly quota»
// made a spent account look empty and let it run forever (found 2026-12-01 — usage returned null
// against the real key because only a percent was offered). percentRemaining is read first;
// the older { limit, requests, used } shapes still parse when a total is all we get.

export const REGEN_PERCENT = 2;
export const REGEN_MINUTES = 202;

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Minutes until a quota that is `percentUsed`% spent is fully back (2% per 202 minutes). */
export function minutesToFull(percentUsed) {
  const p = Math.min(100, Math.max(0, percentUsed));
  return Math.ceil(p / REGEN_PERCENT) * REGEN_MINUTES;
}

export function parseSyntheticQuota(raw, now = Date.now()) {
  const obj = raw && typeof raw === "object" ? raw : null;
  // The weekly plan, as a percentage: { percentRemaining, nextRegenAt, nextRegenPercent }.
  const weekly = obj?.planWeeklyLimit ?? obj?.plan_weekly_limit ?? null;
  const remainPct = num(weekly?.percentRemaining ?? weekly?.percent_remaining);
  if (remainPct != null) {
    const usedPct = Math.min(100, Math.max(0, 100 - remainPct));
    const step = num(weekly?.nextRegenPercent ?? weekly?.next_regen_percent) || REGEN_PERCENT;
    const nextAt = weekly?.nextRegenAt ?? weekly?.next_regen_at;
    const nextMs = nextAt ? Date.parse(nextAt) : NaN;
    // A percentage total is 100 «units» so the rows still carry used/total/remaining for routing.
    return {
      available: true,
      percentBased: true,
      rows: [
        {
          id: "weekly",
          label: "weekly",
          // Used is rounded up and remaining down, so an account only counts as «back to 0%» at
          // exactly 0 and only counts as spent at a full 100.
          used: Math.ceil(usedPct),
          total: 100,
          remaining: Math.floor(remainPct),
          percent: Math.round(usedPct),
          // No fixed weekly reset: a percentage comes back in `step`-sized ticks. nextRegenAt is
          // the next tick, fullAt the moment it is completely back.
          resetsAt: null,
          regen: {
            percent: step,
            everyMinutes: REGEN_MINUTES,
            nextTickAt: Number.isFinite(nextMs) ? new Date(nextMs).toISOString() : usedPct > 0 ? new Date(now + REGEN_MINUTES * 60_000).toISOString() : null,
            fullAt: usedPct > 0 ? new Date(now + minutesToFull(usedPct) * 60_000).toISOString() : null,
          },
        },
      ],
    };
  }
  // An older/counted shape: a real total with a used count. `subscription` is the per-window
  // request counter, so it is only used when nothing percentage-based came back.
  const sub = obj?.subscription ?? obj?.weekly ?? null;
  const total = num(sub?.limit);
  const used = num(sub?.requests ?? sub?.used);
  if (!total || total <= 0 || used == null) return { available: false, reason: "Synthetic returned no usable quota" };
  const percent = Math.min(100, Math.max(0, Math.round((used / total) * 100)));
  const next = Math.ceil(percent / REGEN_PERCENT) > 0 ? new Date(now + REGEN_MINUTES * 60_000).toISOString() : null;
  return {
    available: true,
    rows: [
      {
        id: "weekly",
        label: "weekly",
        used,
        total,
        remaining: Math.max(0, total - used),
        percent,
        // No fixed reset: «regenerating» — the next +2% tick is at most 202 minutes away and the
        // account is completely full again after minutesToFull(percent).
        resetsAt: null,
        regen: { percent: REGEN_PERCENT, everyMinutes: REGEN_MINUTES, nextTickAt: percent > 0 ? next : null, fullAt: percent > 0 ? new Date(now + minutesToFull(percent) * 60_000).toISOString() : null },
      },
    ],
  };
}

export async function syntheticQuotaFetch({ key, base = "https://api.synthetic.new", fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  if (!key) throw new Error("no Synthetic key set");
  const res = await fetchImpl(`${base}/v2/quotas`, { headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new Error("response was not JSON");
  }
}

/**
 * The weekly lock (owner 2026-12-01: «وقتی پر شد تا 0 درصد نشده امکان استفاده نده»): once the weekly
 * credits are spent the account is out of routing until they are back to zero use — not merely until
 * the first +2% tick — so it does not flap at the ceiling. Returns what to do with the stored lock:
 *   { action: "lock", until } spent now (or the stored lock is gone) → lock for a full regeneration;
 *   { action: "release" }     a lock is stored but usage is already back to 0 → open early;
 *   { action: "keep" }        nothing to change.
 * `lockUntil` is the stored lock (ms epoch, 0 = none); an elapsed lock counts as none.
 */
export function lockDecision(quota, { lockUntil = 0, now = Date.now() } = {}) {
  if (!quota?.available) return { action: "keep" };
  const row = quota.rows[0];
  const locked = lockUntil > now;
  if (!locked && row.used >= row.total) return { action: "lock", until: now + minutesToFull(100) * 60_000 };
  if (locked && row.used <= 0) return { action: "release" };
  return { action: "keep" };
}
