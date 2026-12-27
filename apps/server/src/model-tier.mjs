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
// Stepping down this many Intelligence Index points (or dropping to light tier when scores are absent)
// restricts permissions until the owner approves the weaker model or the own model returns.
export const BIG_DROP_SCORE = 15;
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
  latestCache.clear();
}
// The table as the public API serves it (rows without the lookup keys).
export const scoreRows = () => table.map(({ slug, name, creator, score, released }) => ({ slug, name, creator, score, released }));

// The index score of one of OUR model ids (gemini-4-hydrogen, sonnet, glm-5.1, openai/gpt-4o-mini):
// the slug or name that equals it, else the newest row whose slug contains it («sonnet» = the newest
// Claude Sonnet). null when the table does not know the model.
// `effort` (low|medium|high|xhigh|max): exact variant when present; when a model lacks a requested high
// effort (e.g. max on a model that tops at xhigh or high), falls back to that model's highest available
// effort; below its minimum falls back to its lowest; in between steps down to the nearest available.
const EFFORT_LIST = ["low", "medium", "high", "xhigh", "max"];
const EFFORT_RANK = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
const EFFORTS = new Set(EFFORT_LIST);

function headlineEffortOf(name) {
  const m = String(name || "").match(/\((low|medium|high|xhigh|max)\b/i);
  return m ? m[1].toLowerCase() : null;
}

const latestCache = new Map();
function latestRows(name) {
  const k = alnum(name);
  if (!k || k === "auto") return [];
  if (latestCache.has(k)) return latestCache.get(k);
  const exact = table.filter((r) => r.key === k || r.nameKey === k);
  const hits = exact.length ? exact : table.filter((r) => r.key.includes(k) || r.nameKey.includes(k));
  let out = [];
  if (hits.length) {
    const newest = hits.reduce((m, r) => (String(r.released) > m ? String(r.released) : m), "");
    out = hits.filter((r) => String(r.released) === newest).sort((a, b) => a.slug.length - b.slug.length || b.score - a.score);
  }
  latestCache.set(k, out);
  return out;
}

function scoresMapOf(latest) {
  if (!latest.length) return null;
  const headline = latest[0];
  const byEffort = {};
  let hasVariant = false;
  for (const ef of EFFORT_LIST) {
    const hit = latest.find((r) => r.slug.endsWith(`-${ef}`));
    if (hit) {
      byEffort[ef] = hit.score;
      hasVariant = true;
    }
  }
  if (!hasVariant) return { fixed: headline.score };
  // Headline row (no effort suffix) carries the model's top score (e.g. «Claude Sonnet 5.5 (Max, Default Fallback)» or «Gemini 4 Neon (Xhigh)»).
  const headEf = headlineEffortOf(headline.name);
  if (headEf && byEffort[headEf] == null) {
    byEffort[headEf] = headline.score;
  } else if (!Object.values(byEffort).includes(headline.score)) {
    const topKey = EFFORT_LIST.slice().reverse().find((ef) => byEffort[ef] == null) || "max";
    byEffort[topKey] = headline.score;
  }
  return byEffort;
}

export function resolveScore(id, effort = null) {
  if (!table.length) return { score: null, resolvedEffort: null, cappedAtMax: false, scores: null };
  for (const name of [bare(id), ...labelNames(id)]) {
    const latest = latestRows(name);
    if (!latest.length) continue;
    const headline = latest[0];
    const scores = scoresMapOf(latest);
    if (!effort || !EFFORTS.has(effort)) {
      return { score: headline.score, resolvedEffort: scores?.fixed != null ? "fixed" : headlineEffortOf(headline.name) || "max", cappedAtMax: false, scores };
    }
    if (scores?.fixed != null) {
      return { score: scores.fixed, resolvedEffort: "fixed", cappedAtMax: false, scores };
    }
    if (scores && scores[effort] != null) {
      return { score: scores[effort], resolvedEffort: effort, cappedAtMax: false, scores };
    }
    const avail = EFFORT_LIST.filter((ef) => scores && scores[ef] != null);
    if (!avail.length) return { score: headline.score, resolvedEffort: null, cappedAtMax: false, scores };
    const want = EFFORT_RANK[effort];
    const highest = avail[avail.length - 1];
    if (want >= EFFORT_RANK[highest]) {
      return { score: scores[highest], resolvedEffort: highest, cappedAtMax: want > EFFORT_RANK[highest], scores };
    }
    const lowest = avail[0];
    if (want <= EFFORT_RANK[lowest]) {
      return { score: scores[lowest], resolvedEffort: lowest, cappedAtMax: false, scores };
    }
    let best = lowest;
    for (const ef of avail) {
      if (EFFORT_RANK[ef] <= want) best = ef;
    }
    return { score: scores[best], resolvedEffort: best, cappedAtMax: false, scores };
  }
  return { score: null, resolvedEffort: null, cappedAtMax: false, scores: null };
}

export function scoreOf(id, effort = null) {
  return resolveScore(id, effort).score;
}

export function scoreCeiling() {
  if (!table.length) return 65;
  let max = 0;
  for (const r of table) {
    if (typeof r.score === "number" && r.score > max) max = r.score;
  }
  return max > 0 ? max : 65;
}

// `pinned` is the model the chat chose, `cand` the one it could move to. Both known by score: cand is
// within [pinned - SCORE_BELOW, pinned + SCORE_ABOVE]; else by name-pattern tier (equal).
export function equivalentModel(pinned, cand, effort = null) {
  // Never a heavier model than the chat asked for (Opus/Fable need the owner's confirmation).
  if (isHeavyModel(cand) && !isHeavyModel(pinned)) return false;
  const rp = resolveScore(pinned, effort);
  const rc = resolveScore(cand, effort);
  // Models without per-effort rows in Artificial Analysis («fixed», e.g. Kimi K3.1 Pro = 47) carry only
  // their headline/max score: comparing that fixed 47 against Opus's medium-effort 48 matched Kimi K3.1 Pro
  // as an Opus twin (headline 59). Compare both at headline whenever either side is fixed.
  const fixedSide = Boolean(effort) && (rp.resolvedEffort === "fixed" || rc.resolvedEffort === "fixed");
  const sp = fixedSide ? scoreOf(pinned, null) : rp.score;
  const sc = fixedSide ? scoreOf(cand, null) : rc.score;
  if (sp !== null && sc !== null) return sc >= sp - SCORE_BELOW && sc <= sp + SCORE_ABOVE;
  const tp = modelTier(pinned);
  return tp !== null && tp === modelTier(cand);
}

// For every account that does not already carry a model of `home`'s tier, a twin running the first
// model of that tier its own catalog lists, placed right behind the chosen model's own copies and
// before the accounts' (possibly weaker) defaults. lists(id) -> [{ id }] (the vendor's catalog);
// allowed(id, model) -> false for a model switched off. Never replaces a candidate: only adds.
export function equivalentTwins(list, { lists = () => [], allowed = () => true, active = () => true, effort = null } = {}) {
  const homeIdx = list.findIndex((c) => active(c.provider) && c.model && c.model !== "auto");
  const home = list[homeIdx >= 0 ? homeIdx : 0];
  if (!home || (scoreOf(home.model) === null && modelTier(home.model) === null)) return list;
  const twins = [];
  const seen = new Set();
  for (const c of list) {
    if (seen.has(c.provider)) continue;
    seen.add(c.provider);
    if (equivalentModel(home.model, c.model, effort)) continue;
    // Another candidate of the same account already carries a model of the tier.
    if (list.some((o) => o.provider === c.provider && equivalentModel(home.model, o.model, effort))) continue;
    // The closest score first (an unscored match by tier comes after every scored one).
    const gap = (m) => (scoreOf(m, effort) !== null && scoreOf(home.model, effort) !== null ? Math.abs(scoreOf(m, effort) - scoreOf(home.model, effort)) : SCORE_ABOVE + 1);
    const pick = (lists(c.provider) || []).map((m) => (typeof m === "string" ? m : m?.id)).filter((m) => m && equivalentModel(home.model, m, effort) && allowed(c.provider, m)).sort((x, y) => gap(x) - gap(y))[0];
    if (pick) twins.push({ ...c, model: pick, effort: c.effort || home.effort });
  }
  if (!twins.length) return list;
  // After the last candidate that already carries the chosen model or an equivalent one.
  let at = 0;
  list.forEach((c, i) => {
    if (equivalentModel(home.model, c.model, effort) || c === home) at = i + 1;
  });
  return [...list.slice(0, at), ...twins, ...list.slice(at)];
}

// Compare scores consistently: when one model lacks the requested effort (e.g. a headline-only model vs
// one with per-effort rows), compare headline scores so an effort mismatch never invents a fake gap.
function comparableScores(a, b, effort = null) {
  const ra = resolveScore(a, effort);
  const rb = resolveScore(b, effort);
  if (ra.score === null || rb.score === null) return { sp: null, sc: null };
  if (ra.resolvedEffort === "fixed" || rb.resolvedEffort === "fixed" || (effort && ra.resolvedEffort !== rb.resolvedEffort)) {
    return { sp: scoreOf(a, null), sc: scoreOf(b, null) };
  }
  return { sp: ra.score, sc: rb.score };
}

export function modelDistance(fromModel, toModel, effort = null) {
  const heavy = isHeavyModel(toModel) && !isHeavyModel(fromModel) ? 1 : 0;
  const eq = equivalentModel(fromModel, toModel, effort) ? 0 : 1;
  const { sp, sc } = comparableScores(fromModel, toModel, effort);
  if (sp !== null && sc !== null) return { heavy, eq, kind: 0, gap: Math.abs(sc - sp), weaker: sc < sp ? 1 : 0 };
  const tp = modelTier(fromModel);
  const tc = modelTier(toModel);
  if (tp !== null && tc !== null) return { heavy, eq, kind: 1, gap: Math.abs(tc - tp), weaker: tc < tp ? 1 : 0 };
  return { heavy, eq: 1, kind: 2, gap: Infinity, weaker: 1 };
}

export const compareModelDistance = (a, b) =>
  (a.heavy - b.heavy) || (a.eq - b.eq) || (a.kind - b.kind) || (a.gap - b.gap) || (a.weaker - b.weaker);

export function isBigStepDown(fromModel, toModel, effort = null) {
  if (!fromModel || !toModel || fromModel === "auto" || toModel === "auto") return false;
  if (bare(fromModel) === bare(toModel)) return false;
  if (equivalentModel(fromModel, toModel, effort)) return false;
  const { sp, sc } = comparableScores(fromModel, toModel, effort);
  if (sp !== null && sc !== null) return sp - sc >= BIG_DROP_SCORE;
  const tp = modelTier(fromModel);
  const tc = modelTier(toModel);
  if (tp !== null && tc !== null) return tp - tc >= 2 || (tp >= 2 && tc === 1);
  return false;
}

// For every account that carries neither `home`'s model nor an equivalent one, offer its nearest
// catalog model right before its default so a fallback never drops to a weak default when a stronger
// model sits on the same account.
export function nearestTwins(list, { lists = () => [], allowed = () => true, active = () => true, effort = null } = {}) {
  const homeIdx = list.findIndex((c) => active(c.provider) && c.model && c.model !== "auto");
  const home = list[homeIdx >= 0 ? homeIdx : 0];
  if (!home || !home.model || home.model === "auto" || (scoreOf(home.model) === null && modelTier(home.model) === null)) return list;
  const out = [];
  const seen = new Set();
  for (const c of list) {
    if (!seen.has(c.provider) && c.provider !== home.provider && !equivalentModel(home.model, c.model, effort)) {
      seen.add(c.provider);
      const hasBetter = list.some((o) => o.provider === c.provider && (o.model === home.model || equivalentModel(home.model, o.model, effort)));
      if (!hasBetter) {
        const curDist = modelDistance(home.model, c.model, effort);
        const picks = (lists(c.provider) || [])
          .map((m) => (typeof m === "string" ? m : m?.id))
          .filter((m) => m && m !== c.model && allowed(c.provider, m) && (!isHeavyModel(m) || isHeavyModel(home.model)))
          .map((m) => ({ m, d: modelDistance(home.model, m, effort) }))
          .filter(({ d }) => compareModelDistance(d, curDist) < 0)
          .sort((a, b) => compareModelDistance(a.d, b.d));
        if (picks[0]) out.push({ ...c, model: picks[0].m, effort: c.effort || home.effort });
      }
    }
    out.push(c);
  }
  return out;
}
