// Which model a worker runs on (2026-12-06, phase 4 of the token-efficiency upgrade). Decided by code,
// never by asking a model, and never heavier than what the orchestrator itself runs:
//   1. the light model of the orchestrator's OWN vendor family (helper-engine.mjs HELPER_MODELS.worker:
//      Haiku on a Claude account, glm-5.3-flash on a Z.ai one), on an account of that family that works now;
//   2. else the first usable entry of the owner's list (GRIFFIN_WORKER_MODELS="account:model,…");
//   3. else a cheap model (flash/mini/haiku…) a healthy, non-isolated account lists itself — subscription
//      plans count (Codex, Antigravity/Gemini, Kimi …; 2026-12-18: the helper-only account list kept
//      them out, so a worker never left an expensive vendor);
//   4. else the orchestrator's own model with effort low (the lane that costs least when no lighter
//      model exists or can answer).
// tier "strong" asks for a design/decision lane instead; `model` names one exactly.
// The worker is pinned to what this returns for its whole life: a rate limit mid-task ends that task
// (and the orchestrator reads it in the receipt), it never moves a half-done task to another model.

import { genv } from "./env.mjs";
import { HELPER_MODELS } from "./helper-engine.mjs";
import { isHeavyModel } from "./model-policy.mjs";

/** "account:model, account:model" -> [{ provider, model }]; entries without a colon are ignored. */
export function parseWorkerList(value) {
  return String(value ?? "")
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .map((entry) => {
      const at = entry.indexOf(":");
      return at > 0 && at < entry.length - 1 ? { provider: entry.slice(0, at).trim(), model: entry.slice(at + 1).trim() } : null;
    })
    .filter(Boolean);
}

export const workerList = () => parseWorkerList(genv("WORKER_MODELS", ""));
export const orchestratorOn = () => String(genv("ORCHESTRATOR", "on") ?? "").trim().toLowerCase() !== "off";

// Tiers (owner 2026-12-18: multi-agent with tiered models — cheap/flash models gather data, strong ones
// design and decide). Read from the model's name only; a name that says neither is "mid".
export const TIERS = ["cheap", "strong", "auto"];
// "mini" only as a word: MiniMax is not a cheap model.
const CHEAP_RE = /(flash|haiku|(^|[-_/.])mini($|[-_.\d])|nano|lite|(^|[-_/])air($|[-_])|small|instant|(^|[-_])(7|8|9|12|14)b($|[-_]))/i;
const STRONG_RE = /(opus|sonnet|fable|(^|[-_/])pro($|[-_])|gpt-5|gpt-6|(^|[-_/])o[34]($|[-_])|codex|kimi-k2|glm-5\.[4-9]|max|large|ultra|deepseek-(v[4-9]|r[12])|coder|thinking)/i;

/** "cheap" | "strong" | "mid" for a model id (with or without "account:"). */
export function modelTier(model) {
  const name = String(model ?? "").replace(/^(cursor|claude|openai|qoder|opencode)(-[a-z0-9]{1,24})?:/i, "");
  if (!name || name === "auto") return "mid";
  if (CHEAP_RE.test(name)) return "cheap";
  if (isHeavyModel(name) || STRONG_RE.test(name)) return "strong";
  return "mid";
}

/** A tier the caller asked for: "cheap" | "strong" | "auto" (the default; auto = cheap for a worker). */
export const tierOf = (value) => {
  const v = String(value ?? "").trim().toLowerCase();
  return TIERS.includes(v) ? v : "auto";
};

/**
 * { provider, model, effort, via } for one worker, or { error } when an asked model runs nowhere now.
 *  - parent: { provider, model } the orchestrator chat runs on (provider = account id, model = bare model id)
 *  - engines: the accounts that can run a chat now, best first: [{ id, family, models?: [ids], auto?, isolated? }]
 *    (index.mjs workerEngineList — subscription/plan accounts too)
 *  - list: the owner's [{ provider, model }] (workerList())
 *  - tier: "cheap" | "strong" | "auto"
 *  - model: an exact "account:model", or a bare model id one usable account lists
 * Automatically a worker never goes to an isolated account (a keyless/free public gateway) nor one the
 * owner took out of the automatic switch: his data does not reach a vendor he did not pick for it.
 */
export function pickWorker({ parent, engines = [], list = [], tier = "auto", model = null }) {
  const usable = new Map(engines.filter((e) => e?.id).map((e) => [e.id, e]));
  const own = usable.get(parent?.provider);
  const family = own?.family || null;
  const keep = (pick) => (pick.model && !isHeavyModel(pick.model) ? pick : null);
  const want = tierOf(tier);
  const effort = want === "strong" ? "medium" : "low";
  const modelsOf = (e) => (Array.isArray(e?.models) ? e.models.filter(Boolean).map(String) : []);
  const open = engines.filter((e) => e?.id && !e.isolated && e.auto !== false);
  // Its own account first, then its vendor, then the rest in the caller's order.
  const ordered = [...(own ? [own] : []), ...open.filter((e) => e !== own && e.family === family), ...open.filter((e) => e !== own && e.family !== family)];

  const asked = String(model ?? "").trim();
  if (asked) {
    const at = asked.indexOf(":");
    const named = at > 0 && usable.has(asked.slice(0, at)) ? { provider: asked.slice(0, at), model: asked.slice(at + 1) } : null;
    const host = named
      ? usable.get(named.provider)
      : ordered.find((e) => modelsOf(e).includes(asked)) || (own && !modelsOf(own).length ? own : null);
    if (!host) return { error: `no usable engine account runs model "${asked}" now` };
    const id = named ? named.model : asked;
    if (isHeavyModel(id)) return { error: `"${asked}" is a heavy model: workers never run on it (it stays with the orchestrating chat)` };
    return { provider: host.id, model: id, effort, via: "asked-model" };
  }

  if (want === "strong") {
    const parentModel = parent?.model && !isHeavyModel(parent.model) && modelTier(parent.model) !== "cheap" ? parent.model : null;
    if (parentModel && (own || !engines.length)) return { provider: parent.provider, model: parentModel, effort, via: "strong-parent" };
    for (const e of ordered) {
      const strong = modelsOf(e).find((m) => modelTier(m) === "strong" && !isHeavyModel(m));
      if (strong) return { provider: e.id, model: strong, effort, via: e === own ? "strong-same-account" : "strong-other" };
    }
    return { provider: parent?.provider ?? null, model: parentModel, effort, via: "strong-parent" };
  }

  const light = family ? HELPER_MODELS[family]?.worker : null;
  if (light && light !== parent?.model) {
    const account = own || engines.find((e) => e.family === family);
    const pick = account && keep({ provider: account.id, model: light, effort: "low", via: "same-family-light" });
    if (pick) return pick;
  }
  for (const entry of list) {
    if (!usable.has(entry.provider)) continue;
    const pick = keep({ provider: entry.provider, model: entry.model, effort: "low", via: "owner-list" });
    if (pick) return pick;
  }
  if (modelTier(parent?.model) !== "cheap") {
    for (const e of ordered) {
      const cheap = modelsOf(e).find((m) => modelTier(m) === "cheap" && !isHeavyModel(m));
      if (cheap) return { provider: e.id, model: cheap, effort: "low", via: e === own ? "same-account-cheap" : "cheap-other" };
    }
  }
  // A heavy parent model is not copied: the worker takes the account's default and the heavy-model gate
  // (model-policy.mjs) stays with the orchestrator chat.
  return { provider: parent?.provider ?? null, model: parent?.model && !isHeavyModel(parent.model) ? parent.model : null, effort: "low", via: "same-model-low" };
}
