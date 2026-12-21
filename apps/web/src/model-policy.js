// Mirror of apps/server/src/model-policy.mjs: Sonnet at «medium» is the default; a stronger model or a
// higher effort is chosen by hand and confirmed a second time.
// The install's MODEL_HOLD (brand info, brand.js): off = no second confirmation, the chosen model runs.
let held = false;
export const setModelHold = (value) => {
  held = Boolean(value);
};
export const modelHeld = () => held;
export const isHeavyModel = (id) => {
  if (!held) return false;
  const name = String(id || "").replace(/^(?:cursor|claude|openai)(?:-[a-z0-9]{1,24})?:/, "").toLowerCase();
  if (!name || name === "auto" || /sonnet|haiku/.test(name)) return false;
  return /opus|fable|^claude/.test(name);
};
export const isHeavyEffort = (effort) => held && ["high", "xhigh", "max"].includes(effort);
export const DEFAULT_EFFORT = "medium";

// The level a model really takes for the one asked (mirror of providers/ids.mjs clampEffort): the highest
// it has at or below it, else its lowest. A chat moved to a model without «max» shows (and runs) its top level.
const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];
export function clampEffort(levels, effort) {
  const have = EFFORT_ORDER.filter((l) => levels?.includes(l));
  const want = EFFORT_ORDER.indexOf(effort);
  if (!have.length || want < 0) return null;
  return have.filter((l) => EFFORT_ORDER.indexOf(l) <= want).at(-1) || have[0];
}
