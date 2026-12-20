// Where an engine account stands for routing, the engines page and the sidebar alerts (owner
// 2026-10-18: «تست سلامت فقط وصل بودن رو چک می‌کنه… ترتیب خودکار باشه»): usable first; at a plan
// limit (5-hour / weekly) next, the soonest reset first; out of credit last, since waiting does not
// bring credit back.

// An account with no money left: Anthropic's «Credit balance is too low», OpenAI-style
// insufficient_quota, Payment Required (a 402 status is checked apart), a Claude subscription whose
// payment is past due («Claude Code can't use your Claude subscription», 2026-11-07: it did not move on). Not a plan window: there is no reset to wait for.
// A plan that expired is like credit: no window resets it, only a renewal (Z.ai 1309 «Your GLM Coding
// Plan package has expired…», 1314 enterprise package), so it rests out of routing and is tried again later.
const CREDIT = /credit balance is too low|insufficient[ _-]?(credits?|balance|funds|quota)|out of (usage )?credits|payment required|can(?:'|’)t use your claude subscription|payment is past due|subscription[^.]{0,40}past due|(?:coding plan|enterprise) package has expired/i;
export const AGY_LICENSE_TEXT = /#3501\b|do not have a valid license of this product/i;
export const AGY_ACCESS_BLOCKED = /violation of terms|service has been disabled in this account|account (?:has been )?(?:suspended|disabled|banned)|appeal to continue/i;

export const AGY_VERIFY_TEXT = /verification required|verify (?:your )?(?:account|identity)|complete (?:the )?verification/i;

export const isCreditError = (text) => CREDIT.test(String(text || ""));

// A credit mark is tried again after this long (someone may have topped up); a run that hits it
// again marks it again. A passing test clears it at once.
export const CREDIT_RETRY_MS = 6 * 60 * 60_000;

// A login or key the engine refused (an expired OAuth login that could not be renewed, a revoked key):
// out of routing until someone signs in again, a test passes, or this long has gone by (a colleague,
// 2026-10-29: claude-5's login had expired and six runs of one chat went to it while 4/6/7 were fine).
export const AUTH_RETRY_MS = 30 * 60_000;

// A login Anthropic says can never be renewed («this login reached its time limit and cannot be renewed»)
// does not come back with time: it stays out of routing until a sign-in, a new key or a passing test
// clears it. Retrying it every 30 minutes only failed the first turn of every hourly job (a colleague's
// install, 2026-11-19: one Claude account refused the :00 run of each job, every hour).
const AUTH_FINAL = new RegExp(`cannot be renewed|reached its time limit|${AGY_ACCESS_BLOCKED.source}|${AGY_VERIFY_TEXT.source}`, "i");
export const isFinalAuthError = (text) => AUTH_FINAL.test(String(text || ""));

/** { state: "ok"|"limited"|"auth"|"credit"|"no_key"|"off", until? } */
export function engineState({ enabled, keyed, limitedUntil = 0, creditAt = 0, authAt = 0, authFinal = false, now = Date.now() }) {
  if (!enabled) return { state: "off" };
  if (!keyed) return { state: "no_key" };
  if (authAt && (authFinal || now - authAt < AUTH_RETRY_MS)) return { state: "auth", since: authAt };
  if (creditAt && now - creditAt < CREDIT_RETRY_MS) return { state: "credit", since: creditAt };
  if (limitedUntil > now) return { state: "limited", until: limitedUntil };
  return { state: "ok" };
}

const TIER = { ok: 0, limited: 1, auth: 2, credit: 3, no_key: 4, off: 5 };
/** Stable sort by usability: items keep their own order inside a tier; limited by reset time.
 *  idOf(item) -> account id; stateOf(id) -> engineState(). */
export function rankByState(list, stateOf, idOf = (item) => item.provider ?? item.id) {
  return list
    .map((item, index) => ({ item, index, s: stateOf(idOf(item), item) }))
    .sort((a, b) => (TIER[a.s.state] ?? 9) - (TIER[b.s.state] ?? 9) || (a.s.state === "limited" ? a.s.until - b.s.until : 0) || a.index - b.index)
    .map((x) => x.item);
}

/** A probe's verdict (doctor.mjs probeEngine) -> the state to store: "credit" | "limited" | "auth" | "ok" | null. */
export function probeVerdict(result) {
  if (!result) return null;
  // A passive reading (the live probe was off, only the stored login state was read) proves nothing
  // about spending or access: it never sets — or clears — a mark.
  if (result.passive) return null;
  if (["bad_key", "license", "blocked"].includes(result.cause)) return "auth";
  if (result.state === "credit" || result.state === "limited") return result.state;
  if (result.ok && !result.busy) return "ok";
  return null;
}

/** Whether a model name the agent asked of account b means the same on account a: the same account,
 *  or two plain Claude logins (an endpoint account or another OpenAI-kind vendor names other models). */
export const sameModelNames = (a, b, { kindOf, isEndpoint = () => false }) =>
  a === b || (kindOf(a) === "claude" && kindOf(b) === "claude" && !isEndpoint(a) && !isEndpoint(b));
