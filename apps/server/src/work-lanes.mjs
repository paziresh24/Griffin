// Work lanes: how much thinking a step is given, decided without asking a model (2026-12-05, phase 1
// of the token-efficiency upgrade). A lane is an effort, nothing more: the model a chat runs on is
// still chosen by the routing pipeline and the owner's locks (model-policy.mjs: Sonnet + medium by
// default, a heavier model or effort behind a second confirmation), and accounts still fail over
// within their own kind. A lane only ever lowers an effort, never raises one.
//
// Two lanes change anything today:
//   auxiliary — a helper's one question (a chat's title, a settings suggestion, a reviewer): low.
//   standard  — every chat turn: whatever the routing resolved (medium unless the owner chose more).
// The quick lane (a read-only status probe on low) exists but is OFF unless WORK_LANES_QUICK=on: a
// Persian sentence cannot be read reliably for "will this change anything", and a wrong guess would
// thin the thinking of a real question. The owner switches it on per install when he wants it.
//
// Settings (env, read through genv: GRIFFIN_WORK_LANES_* or the legacy SOKAN_BAN_* prefix), all optional:
//   GRIFFIN_WORK_LANES_AUX_EFFORT   low|medium  effort for the auxiliary lane (default low)
//   GRIFFIN_WORK_LANES_QUICK        on|off      quick lane for read-only turns (default off)

import { genv } from "./env.mjs";

export const LANES = Object.freeze(["auxiliary", "quick", "standard", "heavy"]);

const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const RANK = Object.freeze({ low: 1, medium: 2, high: 3, xhigh: 4, max: 4 });

/** One of low|medium|high|xhigh|max, or "" when nothing was said. */
export const cleanEffort = (value) => {
  const effort = String(value ?? "").trim().toLowerCase();
  return EFFORTS.has(effort) ? effort : "";
};

/** Is `effort` at or below `cap`? (xhigh and max count as one step.) */
export const effortAtMost = (effort, cap) => (RANK[effort] ?? RANK.medium) <= (RANK[cap] ?? RANK.medium);

/** quick lane: off unless WORK_LANES_QUICK=on. */
export function quickLaneOn() {
  return String(genv("WORK_LANES_QUICK", "") ?? "").trim().toLowerCase() === "on";
}

/** auxiliary lane effort: low unless GRIFFIN_WORK_LANES_AUX_EFFORT=medium. */
export function auxEffort() {
  return cleanEffort(genv("WORK_LANES_AUX_EFFORT", "")) === "medium" ? "medium" : "low";
}

/**
 * The effort a step runs with. `resolved` is what routing gave ({ model, effort }); an explicit
 * lane only lowers it, so the owner's picker and the model-policy clamp always win:
 *   - auxiliary: at most auxEffort() — but a step that was handed an effort on purpose keeps it.
 *   - quick: at most low, and only when quickLaneOn().
 *   - standard / heavy / none: unchanged.
 */
export function laneEffort(lane, resolved = {}) {
  const current = cleanEffort(resolved?.effort) || "medium";
  const name = LANES.includes(lane) ? lane : "standard";
  const cap = name === "auxiliary" ? auxEffort() : name === "quick" && quickLaneOn() ? "low" : null;
  if (!cap) return current;
  // A step that was handed an effort on purpose keeps it (the caller knows its own step).
  if (cleanEffort(resolved?.explicit)) return current;
  return effortAtMost(current, cap) ? current : cap;
}

/** The lane of a step: an explicit lane wins, else by its origin (`aux` = a helper's one question). */
// A null step (the new-chat page asks routing with no chat yet, /api/commands) is the default lane.
export function laneOf(step) {
  const { lane = null, aux = false } = step || {};
  if (LANES.includes(lane)) return { lane, reason: "explicit" };
  return aux ? { lane: "auxiliary", reason: "helper" } : { lane: "standard", reason: "default" };
}
