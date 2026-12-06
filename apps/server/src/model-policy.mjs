// Owner 2026-11-02: every chat runs on Sonnet with effort «medium» by default, in every mode. A
// stronger model (Opus, Fable …) or a higher effort (high, xhigh, max) is a manual choice that the
// owner confirms a second time; the confirmation is kept per chat (kv heavyok:<chatId>). Nothing else
// moves a chat there: not an agent profile's default, TEAM_/PEER_ routing, nor UPGRADE_MODEL.
export const DEFAULT_MODEL = "sonnet";
// Config MODEL_HOLD: «on» holds every plain Claude chat to the defaults above until the chat's own heavy
// choice is confirmed; «off» (the default) runs the model and effort the engine or the chat chose.
// A cost policy of one owner, not a product default: an install that set Opus on its engine got Sonnet.
export const modelHoldOn = (value) => String(value ?? "off").toLowerCase() === "on";
export const DEFAULT_EFFORT = "medium";

const ACCOUNT = /^(?:cursor|claude|openai)(?:-[a-z0-9]{1,24})?:/;
const bare = (id) => String(id || "").replace(ACCOUNT, "");

// Anything on the Claude side that is not Sonnet or Haiku costs more of the plan than the default.
export function isHeavyModel(id) {
  const name = bare(id).toLowerCase();
  if (!name || name === "auto") return false;
  if (/sonnet|haiku/.test(name)) return false;
  return /opus|fable|^claude/.test(name);
}

export const isHeavyEffort = (effort) => ["high", "xhigh", "max"].includes(effort);

export const heavyKey = (chatId) => `heavyok:${chatId}`;

// What a request asks for that needs the second confirmation: [] when nothing does.
export function needsConfirm({ model, effort }) {
  const what = [];
  if (isHeavyModel(model)) what.push("model");
  if (isHeavyEffort(effort)) what.push("effort");
  return what;
}

// One candidate of a plain Claude login ({ provider, model, effort }) held to the defaults unless the
// chat's own heavy choice was confirmed ({ model: bool, effort: bool }).
export function clampCandidate(candidate, ok = {}) {
  let { model, effort } = candidate;
  if (isHeavyModel(model) && !ok.model) model = DEFAULT_MODEL;
  if (!effort || (isHeavyEffort(effort) && !ok.effort)) effort = DEFAULT_EFFORT;
  return { ...candidate, model, effort };
}

// What a chat's picker shows: the same clamp the run goes through, so the two can never differ (a
// chat pinned on Opus before this policy said Opus while it ran Sonnet, 2026-11-02 to 11-04).
export function shownChoice({ model, effort }, ok = {}) {
  const run = clampCandidate({ model, effort }, ok);
  const account = run.model === model ? "" : String(model || "").match(ACCOUNT)?.[0] || "";
  return { model: run.model ? account + run.model : run.model, effort: run.effort };
}

// The model a person pinned in the chat's picker follows it across a plan limit (owner 2026-11-28:
// «گزارش خیلی داشتیم که با اینکه مدل دیگه‌ای انتخاب شده ولی با یک مدل خیلی ضعیف‌تر کار پیش
// می‌ره»). Routing used to list the pinned account, then every other account with ITS OWN default
// model, so a limit on the pinned account silently ran gemini-3-flash or glm-5.3-flash for a chat
// pinned on gemini-4-hydrogen. The same model on the other accounts of its kind now comes right
// behind its own account, before any account's default; a default model is only reached once every
// account that runs the chosen model is at its limit.
// kind(id) limits which engines can inherit a model. Within that kind, sharing an API protocol
// does not imply a shared catalog: require either a shared model pool or the target's own listing.
// Accounts already carrying the same model (index.mjs repeats a Claude model over its logins)
// are not listed twice. «auto» names no model: nothing to carry, the list as it is.
export function keepPinnedModel(list, {
  kind = (id) => id,
  samePool = () => false,
  lists = () => [],
  allowed = () => true,
  active = () => true,
} = {}) {
  const homeIdx = list.findIndex((c) => active(c.provider) && c.model && c.model !== "auto");
  const idx = homeIdx >= 0 ? homeIdx : 0;
  const home = list[idx];
  if (!home || !home.model || home.model === "auto") return list;
  const homeKind = kind(home.provider);
  const homeModel = String(home.model).toLowerCase();
  // Every other candidate stays, once, where it was: an account already carrying the model is not
  // copied, one carrying another model is — but only when it really runs the chosen model.
  const before = list.slice(0, idx);
  const twins = [];
  const seen = new Set([home.provider]);
  const rest = [];
  for (const c of list.slice(idx + 1)) {
    if (seen.has(c.provider)) continue;
    seen.add(c.provider);
    rest.push(c);
    if (c.model === home.model || kind(c.provider) !== homeKind || !allowed(c.provider, home.model)) continue;
    const sharesModel = samePool(home.provider, c.provider) ||
      lists(c.provider).some((m) => String(m.id).toLowerCase() === homeModel);
    if (sharesModel) twins.push({ ...c, model: home.model, effort: c.effort || home.effort });
  }
  return twins.length ? [...before, home, ...twins, ...rest] : [...before, home, ...rest];
}

// Models switched off on an engine account (Engines page): never routed to, not as a default and not
// as a fallback, and not offered in the picker. A list of model ids: one per line or comma-separated.
export function parseOffModels(value) {
  if (value == null || (typeof value === "object" && !Array.isArray(value))) return [];
  const lines = Array.isArray(value) ? value : [value];
  const out = [];
  for (const line of lines) {
    // One id per line, comma-separated, or both: what the page sends and what a person types.
    for (const part of String(line ?? "").split(/[\r\n,]+/)) {
      const id = part.trim().toLowerCase();
      if (id && id !== "auto" && !out.includes(id)) out.push(id);
    }
  }
  return out;
}

// Is this model switched off on this account? accounts: [{ id, off: [model ids] }]. «auto» is no
// model and stays routable. Case-insensitive on both sides (ids as a page or a person wrote them).
export const modelOff = (id, model, accounts) => {
  const name = String(model ?? "").trim().toLowerCase();
  if (!name || name === "auto") return false;
  const off = accounts.find((a) => a.id === id)?.off || [];
  return off.some((m) => String(m).trim().toLowerCase() === name);
};

// An account's default model that the vendor took off the account (owner 2026-11-28: nine colleagues'
// installs answered «مدل gemini-3.1-pro روی این حساب آنتی‌گریویتی نیست» all day). Such a candidate
// is not a route as it stands: it is dropped from the list before any pick, unless it is the chat's
// own pin. `lists` gives an account's model list AS ITS PROVIDER REPORTS IT; an account that reports
// no list ([]) is never dropped here — nothing says its model is missing. The caller passes lists only
// for accounts whose list is trustworthy (plan accounts: the vendor's own catalog, see index.mjs
// `models()`), never a made-up one like demo mode's [{id:"demo"}].
//
// A candidate that only NAMED the account (the Engines page's default-engine candidate, "account for
// its default model") and inherited the retired default is not dropped but re-pointed: it keeps its
// place with the first model the account serves now. Dropping it would send the chat to another
// engine while its own account is healthy — the person chose that account, the vendor chose the model.
export function dropMissingModels(list, { lists, isPin = () => false, inherited = () => false, isOff = () => false }) {
  const name = (m) => String(m ?? "").trim().toLowerCase();
  const out = [];
  for (const c of list) {
    if (isPin(c)) { out.push(c); continue; }
    const known = lists(c.provider);
    if (!known?.length) { out.push(c); continue; }
    const model = name(c.model);
    if (!model || model === "auto") { out.push(c); continue; }
    const idOf = (m) => name(typeof m === "string" ? m : m?.id);
    if (known.some((m) => idOf(m) === model)) { out.push(c); continue; }
    // Not served any more: a model someone chose by name goes; an inherited default re-points to a live, non-off frontier model first.
    const pick = (wantFrontier) =>
      known.find((m) => {
        const id = idOf(m);
        return id && (!wantFrontier || !m?.more) && !isOff(c.provider, id);
      });
    const first = idOf(pick(true) || pick(false));
    if (inherited(c) && first) out.push({ ...c, model: first });
  }
  return out;
}
