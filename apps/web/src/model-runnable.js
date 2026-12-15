// Can a model a chat would be pinned on run right now? The composer's draft remembers the browser's last
// pick (sokan.model); once every account that serves it is at its plan limit, refused or signed out, a new
// chat must not open pinned on it (Ghane 2026-12-12: «چتای جدید با هیدروژن شروع میشن و خطا میخورن»;
// owner: «نباید چت تازه ای بتونه با مدلی که در دسترس نیست شروع بشه»). Mirrors the menu's `usable`.
export const limitedNow = (info, now = Date.now()) => Boolean(info?.limitedUntil && info.limitedUntil > now);
export const brokenInfo = (info) => Boolean(info?.blocked || info?.licenseRequired || info?.state === "auth" || info?.state === "credit");
export const runnableAccount = (info, now = Date.now()) => Boolean(info && info.enabled && info.hasKey && !brokenInfo(info) && !limitedNow(info, now));

/**
 * `model` is "<account>:<model>" (or a bare account); accounts = GET /api/providers; familyOf(info, id) names
 * the service an account belongs to (six Antigravity logins are one service). A model runs when its own account
 * or another account of its service can. Nothing known (list empty, account missing) counts as runnable: the
 * server decides then.
 */
export function modelRunnable(model, accounts, familyOf, now = Date.now()) {
  if (!model) return true;
  const list = Array.isArray(accounts) ? accounts : [];
  if (!list.length) return true;
  const text = String(model);
  const at = text.indexOf(":");
  const id = at > 0 ? text.slice(0, at) : text;
  const info = list.find((a) => a.id === id);
  if (!info) return true;
  const family = familyOf(info, id);
  return list.some((a) => familyOf(a, a.id) === family && runnableAccount(a, now));
}
