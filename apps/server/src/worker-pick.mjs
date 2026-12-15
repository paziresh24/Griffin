// Which model a worker runs on (2026-12-06, phase 4 of the token-efficiency upgrade). Decided by code,
// never by asking a model, and never heavier than what the orchestrator itself runs:
//   1. the light model of the orchestrator's OWN vendor family (helper-engine.mjs HELPER_MODELS.worker:
//      Haiku on a Claude account, glm-5.3-flash on a Z.ai one), on an account of that family that works now;
//   2. else the first usable entry of the owner's list (GRIFFIN_WORKER_MODELS="account:model,…") — the
//      only way a worker leaves the vendor, and only where the owner wrote it down;
//   3. else the orchestrator's own model with effort low (the lane that costs least when no lighter
//      model exists or can answer).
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
export const orchestratorOn = () => String(genv("ORCHESTRATOR", "off") ?? "").trim().toLowerCase() === "on";

/**
 * { provider, model, effort, via } for one worker.
 *  - parent: { provider, model } the orchestrator chat runs on (provider = account id, model = bare model id)
 *  - engines: the accounts that can answer now, [{ id, family }] best first (index.mjs helperEngineList)
 *  - list: the owner's [{ provider, model }] (workerList())
 */
export function pickWorker({ parent, engines = [], list = [] }) {
  const usable = new Map(engines.filter((e) => e?.id).map((e) => [e.id, e]));
  const own = usable.get(parent?.provider);
  const family = own?.family || null;
  const keep = (pick) => (pick.model && !isHeavyModel(pick.model) ? pick : null);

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
  // A heavy parent model is not copied: the worker takes the account's default and the heavy-model gate
  // (model-policy.mjs) stays with the orchestrator chat.
  return { provider: parent?.provider ?? null, model: parent?.model && !isHeavyModel(parent.model) ? parent.model : null, effort: "low", via: "same-model-low" };
}
