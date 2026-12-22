// When the server does not answer for a while, or an update has been installing for minutes, the page
// says so calmly and links to the status page (apps/status, a separate container that is up when the
// app is not; owner 2026-12-22: «وضعیت و چرایی قطع بودن رو بگه»). That page comes back here by itself.

export const DOWN_AFTER_MS = 20_000;
export const INSTALLING_AFTER_MS = 2 * 60_000;

/** "down" | "updating" | null: which banner shows now. */
export function bannerState({ statusUrl, downSince = null, installingSince = null, now = Date.now() }) {
  if (!statusUrl) return null;
  if (downSince != null && now - downSince >= DOWN_AFTER_MS) return "down";
  if (installingSince != null && now - installingSince >= INSTALLING_AFTER_MS) return "updating";
  return null;
}

/** The status page's address with a way back here: a path when it is on this origin, the full address otherwise. */
export function statusHref(statusUrl, loc = globalThis.location) {
  if (!statusUrl) return null;
  const sameOrigin = statusUrl.startsWith("/");
  const back = sameOrigin ? `${loc.pathname}${loc.search}${loc.hash}` : loc.href;
  return `${statusUrl}${statusUrl.includes("?") ? "&" : "?"}return=${encodeURIComponent(back)}`;
}

// An update the sidebar saw installing (UpdateNotice.jsx tells; the banner listens).
let installingSince = null;
const listeners = new Set();
export function setInstalling(at) {
  const next = at == null ? null : Number.isFinite(at) ? at : Date.parse(at) || Date.now();
  if (next === installingSince) return;
  installingSince = next;
  for (const fn of listeners) fn();
}
export const getInstalling = () => installingSince;
export function onInstalling(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
