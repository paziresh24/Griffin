// The composer's context bar and the usage ring at the sidebar's foot, as pure functions (ComposerStats.jsx
// draws them). Owner 2026-12-22: a short bar for the chat's context, and a ring filling with the plan usage of
// the engine this chat runs on, that engine's logo in its centre; later «اون دایره هم باید بره پایین سمت راست
// توی سایدبار، مثلا جای دکمه ارسال باگ».
import { ENGINE_LOGOS, engineIconSrc, engineLogoId } from "./engine-logos.js";

/** A plan window's percent used: the engine's own percentage, else used / limit; null when it says neither. */
export const windowPercent = (w) => {
  if (w?.percentage != null && Number.isFinite(Number(w.percentage))) return Math.round(Number(w.percentage));
  if (Number(w?.limit) > 0) return Math.round((Number(w.used) / Number(w.limit)) * 100);
  return null;
};

/** A provider of GET /api/usage needs the person: refused login, blocked or licence, out of credit. */
export const needsSignIn = (p) => Boolean(p?.enabled !== false && (p?.blocked || p?.licenseRequired || p?.state === "auth"));
const troubleOf = (p) => (p?.enabled === false ? null : p?.blocked ? "blocked" : p?.licenseRequired ? "license" : p?.state === "auth" ? "auth" : p?.state === "credit" ? "credit" : null);

/** One engine of GET /api/usage, ready to draw: its windows with percents, the fullest, its logo and trouble. */
export function engineView(p) {
  const windows = (p.windows || []).map((w) => ({ ...w, pct: windowPercent(w) }));
  return {
    id: p.id,
    label: p.label || p.id,
    providerName: p.providerName || "",
    logo: engineLogoId(p) || logoOfId(p.id),
    iconSrc: engineIconSrc(p),
    windows,
    worst: fullest(windows),
    trouble: troubleOf(p),
  };
}

/** The fullest window (the one that stops the engine first); null when none has a percent. */
export const fullest = (windows) => (windows || []).reduce((top, w) => (w.pct != null && (!top || w.pct > top.pct) ? w : top), null);

/** An account id's logo when /api/usage does not list it: «claude-2» → claude. */
export function logoOfId(id) {
  const base = String(id || "").replace(/-\d+$/, "");
  return Object.hasOwn(ENGINE_LOGOS, base) ? base : null;
}

/** The ring's reading for the chat's engine: its view, or a bare one (logo, no windows) when /api/usage has
 *  no row for it. Null with no engine. */
export function chatEngine(usage, provider) {
  if (!provider) return null;
  const p = (usage?.providers || []).find((x) => x.id === provider);
  return p ? engineView(p) : { id: provider, label: provider, providerName: "", logo: logoOfId(provider), iconSrc: null, windows: [], worst: null, trouble: null };
}

/** Every engine for the foot ring's panel: those with a window or a trouble, the fullest of all, and whether any needs sign-in. */
export function allEngines(usage) {
  const list = (usage?.providers || []).map(engineView).filter((e) => e.windows.length || e.trouble);
  const top = list.reduce((best, e) => (e.worst && (!best || e.worst.pct > best.worst.pct) ? e : best), null);
  return { list, top, signIn: (usage?.providers || []).some(needsSignIn) };
}

/** The foot ring: the chat's engine (`provider`), else the fullest of all, else the first listed; its panel's engines
 *  with that one first; whether any needs signing in. engine is null while there is nothing to show. */
export function footRing(usage, provider) {
  const { list, top, signIn } = allEngines(usage);
  const engine = chatEngine(usage, provider) || top || list[0] || null;
  return { engine, shown: engine ? [engine, ...list.filter((e) => e.id !== engine.id)] : list, signIn };
}

/** Ring colour: warn near full, bad at the limit. */
export const ringLevel = (pct) => (pct == null ? "none" : pct >= 100 ? "bad" : pct >= 80 ? "warn" : "ok");

/** The context bar's tone: near once the chat is within 15% of where it compacts (else of the window). */
export function contextNear(ctx) {
  const limit = Number(ctx?.compactAt) > 0 ? Number(ctx.compactAt) : Number(ctx?.window);
  return limit > 0 && Number(ctx?.used) / limit >= 0.85;
}

// The breakdown's rows (direction A): the three big ones, «سایر» with its parts, then the reserve and the free space.
const OTHER = ["system_prompt", "skills", "memory", "agents"];
/** { main: [{key, tokens, parts?}], segments: [{key, tokens}] } from GET /api/chats/:id/context categories. */
export function contextRows(categories = []) {
  const by = Object.fromEntries((categories || []).map((c) => [c.key, Math.max(0, Number(c.tokens) || 0)]));
  const parts = OTHER.map((key) => ({ key, tokens: by[key] || 0 })).filter((p) => p.tokens > 0);
  const other = parts.reduce((n, p) => n + p.tokens, 0);
  const main = [
    { key: "messages", tokens: by.messages || 0 },
    { key: "mcp_tools", tokens: by.mcp_tools || 0 },
    { key: "system_tools", tokens: by.system_tools || 0 },
    { key: "other", tokens: other, parts },
    { key: "autocompact_buffer", tokens: by.autocompact_buffer || 0 },
    { key: "free", tokens: by.free || 0 },
  ].filter((r) => r.tokens > 0 || r.key === "messages" || r.key === "free");
  return { main, segments: main.filter((r) => r.tokens > 0).map(({ key, tokens }) => ({ key, tokens })) };
}
