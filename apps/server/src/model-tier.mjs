import { isHeavyModel } from "./model-policy.mjs";

// Model tiers: «a model of the same score» for switching a chat across providers (owner 2026-12-12:
// jobs pinned on gemini-4-hydrogen sat for 58h on «Individual quota reached» while a Sonnet-class
// model on another provider was free). A chat never moves to a WEAKER model by itself (owner
// 2026-11-28) and never to a heavier one (model-policy.mjs: heavy needs a confirmation), so the only
// automatic cross-provider move is to the same tier.
//   3 = frontier (Opus, Fable, GPT-5 Pro, Gemini Ultra …)
//   2 = strong, everyday (Sonnet, Gemini Pro / 4.x, GPT-5/4.1/4o, GLM-4/5, Kimi, DeepSeek, Qwen …)
//   1 = light (Haiku, Flash, mini, lite, air …)
// null = unknown: never treated as equivalent to anything (an account's «auto» names no model).
// These name patterns are only the FALLBACK. When live scores are loaded (model-scores.mjs, the
// Artificial Analysis Intelligence Index), two models are equivalent when their scores are within
// SCORE_BAND points of each other, and the patterns are used only for a model the table lacks.
const ACCOUNT = /^(?:cursor|claude|openai)(?:-[a-z0-9]{1,24})?:/;
const bare = (id) => String(id || "").trim().toLowerCase().replace(ACCOUNT, "").replace(/^(?:[a-z0-9._-]+\/)+/, "");

const FRONTIER = /opus|fable|ultra|gpt-?5(?:\.\d+)?-pro|\bo[134]-pro\b|\bo3\b|\bo4\b|grok-?[4-9]-heavy/;
const LIGHT = /haiku|flash|(?<![a-z])mini|nano|lite|\bair\b|-air\b|small|tiny|instant|\b[1-9]b\b|-[1-9]b\b/;
const STRONG = /sonnet|gemini-(?:\d+(?:\.\d+)?-pro|[4-9])|gpt-?(?:4o|4\.1|4-turbo|5)|\bo[134]\b|glm-?[4-9]|kimi|deepseek|qwen|minimax|grok|mistral-(?:large|medium)|llama|codestral|command-r-plus/;

export function modelTier(id) {
  const name = bare(id);
  if (!name || name === "auto") return null;
  if (FRONTIER.test(name)) return 3;
  if (LIGHT.test(name)) return 1;
  if (STRONG.test(name)) return 2;
  return null;
}

// A candidate is equivalent when it is at most SCORE_BELOW points weaker (never a clearly weaker model,
// owner 2026-11-28) and at most SCORE_ABOVE points stronger (cost; heavy models still need the owner's
// confirmation, model-policy.mjs). Hydrogen 54 ~ Sonnet 55; Kimi K3.1 Pro 47 -> Sonnet 55, not Opus 59.
export const SCORE_BELOW = 3;
export const SCORE_ABOVE = 10;
export const SCORE_BAND = SCORE_BELOW;
// An engine's own model alias («syn:large:vision» = «Synthetic large (Kimi K3.1 Pro)») resolves through
// its catalog label to the real model before the table is asked (index.mjs sets the labeler).
let labeler = () => null;
export const setModelLabeler = (fn) => {
  labeler = typeof fn === "function" ? fn : () => null;
};
const labelNames = (id) => {
  const label = String(labeler(id) || "");
  const inner = label.match(/\(([^)]+)\)/)?.[1];
  return [inner, label].filter(Boolean);
};
let table = [];
const alnum = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
export function setScoreTable(rows) {
  table = (rows || []).map((r) => ({ ...r, key: alnum(r.slug), nameKey: alnum(String(r.name).replace(/\(.*?\)/g, "")) }));
}
export const scoreTableSize = () => table.length;

// The index score of one of OUR model ids (gemini-4-hydrogen, sonnet, glm-5.1, openai/gpt-4o-mini):
// the slug or name that equals it, else the newest row whose slug contains it («sonnet» = the newest
// Claude Sonnet). null when the table does not know the model.
export function scoreOf(id) {
  if (!table.length) return null;
  for (const name of [bare(id), ...labelNames(id)]) {
    const score = lookup(name);
    if (score !== null) return score;
  }
  return null;
}
function lookup(name) {
  const k = alnum(name);
  if (!k || k === "auto") return null;
  const exact = table.filter((r) => r.key === k || r.nameKey === k);
  const hits = exact.length ? exact : table.filter((r) => r.key.includes(k) || r.nameKey.includes(k));
  if (!hits.length) return null;
  // The newest release; among its effort variants the headline row (the shortest slug, no -low/-medium/
  // -high suffix: the model's own score), for the same footing on both sides of a comparison.
  const newest = hits.reduce((m, r) => (String(r.released) > m ? String(r.released) : m), "");
  const latest = hits.filter((r) => String(r.released) === newest).sort((a, b) => a.slug.length - b.slug.length || b.score - a.score);
  return latest[0].score;
}

// `pinned` is the model the chat chose, `cand` the one it could move to. Both known by score: cand is
// within [pinned - SCORE_BELOW, pinned + SCORE_ABOVE]; else by name-pattern tier (equal).
export function equivalentModel(pinned, cand) {
  // Never a heavier model than the chat asked for (Opus/Fable need the owner's confirmation).
  if (isHeavyModel(cand) && !isHeavyModel(pinned)) return false;
  const sp = scoreOf(pinned);
  const sc = scoreOf(cand);
  if (sp !== null && sc !== null) return sc >= sp - SCORE_BELOW && sc <= sp + SCORE_ABOVE;
  const tp = modelTier(pinned);
  return tp !== null && tp === modelTier(cand);
}

// For every account that does not already carry a model of `home`'s tier, a twin running the first
// model of that tier its own catalog lists, placed right behind the chosen model's own copies and
// before the accounts' (possibly weaker) defaults. lists(id) -> [{ id }] (the vendor's catalog);
// allowed(id, model) -> false for a model switched off. Never replaces a candidate: only adds.
export function equivalentTwins(list, { lists = () => [], allowed = () => true, active = () => true } = {}) {
  const homeIdx = list.findIndex((c) => active(c.provider) && c.model && c.model !== "auto");
  const home = list[homeIdx >= 0 ? homeIdx : 0];
  if (!home || (scoreOf(home.model) === null && modelTier(home.model) === null)) return list;
  const twins = [];
  const seen = new Set();
  for (const c of list) {
    if (seen.has(c.provider)) continue;
    seen.add(c.provider);
    if (equivalentModel(home.model, c.model)) continue;
    // Another candidate of the same account already carries a model of the tier.
    if (list.some((o) => o.provider === c.provider && equivalentModel(home.model, o.model))) continue;
    // The closest score first (an unscored match by tier comes after every scored one).
    const gap = (m) => (scoreOf(m) !== null && scoreOf(home.model) !== null ? Math.abs(scoreOf(m) - scoreOf(home.model)) : SCORE_ABOVE + 1);
    const pick = (lists(c.provider) || []).map((m) => (typeof m === "string" ? m : m?.id)).filter((m) => m && equivalentModel(home.model, m) && allowed(c.provider, m)).sort((x, y) => gap(x) - gap(y))[0];
    if (pick) twins.push({ ...c, model: pick, effort: c.effort || home.effort });
  }
  if (!twins.length) return list;
  // After the last candidate that already carries the chosen model or an equivalent one.
  let at = 0;
  list.forEach((c, i) => {
    if (equivalentModel(home.model, c.model) || c === home) at = i + 1;
  });
  return [...list.slice(0, at), ...twins, ...list.slice(at)];
}
