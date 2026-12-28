// Which engine answers the small helper questions — a chat's title, «بپرس»/settings suggestions and
// the two change reviewers. They used to call the fixed account id "openai" (index.mjs), so an
// install whose plan lives on the Claude endpoint (GLM) had a working chat engine while these three
// sat dead or fell back to a Claude account that was itself at its limit (owner 2026-12-03: «به یک
// موتور وابسته نباشه؛ هر موتوری که فعال بود از اون استفاده کنه»).
//
// The caller passes the engine accounts that can answer now, best first:
//   [{ id, family, label, models? }]
// A family is the vendor. Two accounts of one vendor (the GLM Claude-endpoint account and a Z.ai
// OpenAI-compatible account) are ONE family: asking both is not the cross-vendor review the change
// gate promises.

/** The models each family runs for a task. A family not listed asks the account's own configured model. */
import { tr } from "./i18n.mjs";

export const HELPER_MODELS = Object.freeze({
  // `worker`: the light model of an orchestrator's read-only worker (worker-pick.mjs).
  // `compact`: the summary a long chat restarts from (compaction.mjs) — a strong model, never the light one.
  claude: Object.freeze({ title: "haiku", suggest: "haiku", ask: "sonnet", compact: "sonnet", worker: "haiku", review: Object.freeze(["sonnet", "opus"]) }),
  zai: Object.freeze({ title: "glm-5.3-flash", suggest: "glm-5.3-flash", ask: "glm-5.4", compact: "glm-5.4", worker: "glm-5.3-flash", review: Object.freeze(["glm-5.4", "glm-5.3-flash"]) }),
});

/** One engine per family, keeping the caller's order (its first account of that vendor wins). */
export function helperEngines(list) {
  const seen = new Set();
  const out = [];
  for (const e of list || []) {
    if (!e?.id || !e.family || seen.has(e.family)) continue;
    seen.add(e.family);
    out.push(e);
  }
  return out;
}

/** Where one small task is asked, in order: [{ id, family, label, model }] — model null = that account's own. */
export function helperOrder(list, task) {
  return helperEngines(list).map((e) => ({ ...e, model: HELPER_MODELS[e.family]?.[task] ?? null }));
}

/**
 * Every usable account, in asking order, one model per family. Unlike helperOrder this keeps a
 * family's other accounts: a refused login moves to the next account of the same vendor before the
 * question leaves the vendor (index.mjs used to walk Claude accounts that way).
 */
export function helperAttempts(list, task) {
  const out = [];
  for (const { family } of helperEngines(list)) {
    for (const e of list || []) if (e?.id && e.family === family) out.push({ ...e, model: HELPER_MODELS[family]?.[task] ?? null });
  }
  return out;
}

/**
 * The two reviewers. Two vendors when two families can answer — the gate's whole point — and two
 * models of the one family left when only one can: a gate that turns every change away the moment a
 * vendor is down protects nothing but the outage (owner 2026-12-03, choosing this over a strict veto).
 * [] = nothing can answer; the caller then keeps the gate shut with its own words.
 */
export function reviewerPlan(list) {
  const fams = helperEngines(list);
  if (!fams.length) return [];
  const modelAt = (e, idx) => {
    const known = HELPER_MODELS[e.family]?.review;
    if (known) return known[idx] ?? known[known.length - 1] ?? null;
    const own = Array.isArray(e.models) ? e.models.filter(Boolean) : [];
    return own[idx] ?? own[0] ?? null;
  };
  const entry = (e, idx) => {
    const model = modelAt(e, idx);
    const second = modelAt(e, 1);
    return {
      id: e.id,
      family: e.family,
      label: idx > 0 ? `${e.label || e.family} (${model || tr("دوم", { ctx: "reviewer" })})` : e.label || e.family,
      model,
      // A reviewer that times out twice falls back to its own second model, as before.
      fallbackModel: model !== second ? second : null,
    };
  };
  if (fams.length === 1) {
    const [first, second] = [entry(fams[0], 0), entry(fams[0], 1)];
    // A family with no second model: the same model twice. Weaker than two models, but the gate
    // stays armed — review.mjs drops the gate entirely below two reviewers.
    if (second.model === first.model) second.label = tr("{name} ۲", { name: fams[0].label || fams[0].family });
    else second.fallbackModel = null;
    return [first, second];
  }
  return [entry(fams[0], 0), entry(fams[1], 0)];
}
