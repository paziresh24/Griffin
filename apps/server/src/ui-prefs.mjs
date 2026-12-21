// The owner's UI personalisation (apps/web/src/ui-prefs.js): the look and the feature flags, kept on
// the server so every device shows the same. Stored as given after a shape check (the web knows the
// flags; an unknown key from an older or newer page is kept harmlessly). `{}` after «برگرداندن به
// پیش‌فرض نصب»: stored, so no browser migrates again, and the install's preset applies.
import { tr } from "./i18n.mjs";
import { LOOK_IDS as LOOKS } from "../../web/src/ui-flags.js";

const KEY = "ui-prefs";
const FLAG = /^[a-zA-Z][a-zA-Z0-9]{0,40}$/;
// A sidebar section: a core one (telegram) or a module page (m:<module>:<page>, web ui-prefs.js).
const NOTICE_ID = /^[\w:.@-]{1,160}$/;
const NOTICE_MAX = 100;
const NAV = /^(?:[a-z]{1,30}|m:[a-z0-9-]{2,32}:[a-z0-9-]{1,40})$/;

export function cleanUiPrefs(body) {
  const out = {};
  if (LOOKS.includes(body?.look)) out.look = body.look;
  const flags = {};
  for (const [key, value] of Object.entries(body?.flags && typeof body.flags === "object" ? body.flags : {}).slice(0, 80)) {
    if (!FLAG.test(key)) continue;
    if (typeof value === "boolean") flags[key] = value;
    // A choice among a few named ones (navStyle: «جای بخش‌ها»).
    else if (key === "navStyle" && typeof value === "string" && /^[a-z]{1,20}$/.test(value)) flags[key] = value;
    else if (Array.isArray(value) && value.length <= 40 && value.every((v) => typeof v === "string" && NAV.test(v))) flags[key] = [...new Set(value)];
  }
  out.flags = flags;
  // The page's prefs revision (ui-prefs.js PREFS_REV): which preset changes this copy already saw.
  if (Number.isInteger(body?.rev) && body.rev >= 0 && body.rev < 1000) out.rev = body.rev;
  if (body?.migrated === true) out.migrated = true;
  return out;
}

export function uiPrefsRoutes(app, { store }) {
  const keyOf = (c) => (c.get?.("authUser") ? `${KEY}:user:${c.get("authUser").id}` : KEY);
  app.get("/api/ui-prefs", (c) => c.json({ stored: store.getKv(keyOf(c)) || null }));
  app.put("/api/ui-prefs", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object") return c.json({ error: tr("بدنهٔ JSON لازم است.") }, 400);
    const key = keyOf(c);
    const prev = store.getKv(key) || {};
    const next = cleanUiPrefs(body);
    if (next.migrated && store.getKv(key)) return c.json({ stored: prev });
    const merged = { ...prev, ...next, flags: { ...(prev.flags || {}), ...next.flags }, at: new Date().toISOString() };
    if (!next.migrated) delete merged.migrated;
    store.setKv(key, merged);
    if (!c.get?.("authUser")) store.bus?.emit?.("prefs", { kind: "ui" });
    return c.json({ stored: merged });
  });
  // The notices a person closed or put off (web notices.js), on every device: { [id]: { v?, until?, t? } }.
  // v: closed for this version · until: put off until then (ms) · t: closed while the condition lasts,
  // last seen active then (ms). A body { id, forget: true } drops one. At most NOTICE_MAX are kept.
  const noticeKey = (c) => `notices:${keyOf(c)}`;
  app.get("/api/notices", (c) => c.json({ dismissed: store.getKv(noticeKey(c)) || {} }));
  app.put("/api/notices", async (c) => {
    const body = await c.req.json().catch(() => null);
    const id = String(body?.id || "");
    if (!NOTICE_ID.test(id)) return c.json({ error: tr("شناسهٔ اعلان نامعتبر است.") }, 400);
    const all = { ...(store.getKv(noticeKey(c)) || {}) };
    delete all[id];
    if (!body.forget) {
      const entry = {};
      if (typeof body.v === "string" && body.v.length <= 200) entry.v = body.v;
      for (const k of ["until", "t"]) if (Number.isFinite(body[k])) entry[k] = body[k];
      if (!Object.keys(entry).length) return c.json({ error: tr("v، until یا t لازم است.") }, 400);
      all[id] = entry;
    }
    const kept = Object.fromEntries(Object.entries(all).slice(-NOTICE_MAX));
    store.setKv(noticeKey(c), kept);
    return c.json({ dismissed: kept });
  });
  app.delete("/api/ui-prefs", (c) => {
    store.setKv(keyOf(c), {});
    if (!c.get?.("authUser")) store.bus?.emit?.("prefs", { kind: "ui" });
    return c.json({ stored: {} });
  });
}
