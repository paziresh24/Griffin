// Every notice the app raises, composed here for each person from what the server knows (owner
// 2026-12-21: «این نوتیفیکیشن ها رو سرور سایدشون کن، انگار یه دمویی هست برای هر 19 تا نصب همه نوتیفای
// یکسان اومده… تو یه تب میبندیم تو یه تب دیگه بازه»). The web only draws the list (web notices.js has
// the words); closing one here goes out on /api/stream («notices») to every tab and device at once.
//
// A notice: { id, v, kind, severity: "blocking" | "action" | "info", tone, icon, href | run, later (ms
// «بعداً» puts it off, or 0), transient, data }. Ids and versions are the ones the web used before, so
// what a person closed stays closed. Stored per person (kv notices:<ui-prefs key>): { [id]: { v?, until?, t? } }.
//
// Not demo-like: nothing is said only because it could be. Trouble (a limit, a spent credit, a full
// disk, a messenger down) shows while it is true and goes by itself; its ✕ holds until it changes or
// comes back after a real gap. The generic nudges each wait for a reason: 2FA only on an install the
// internet reaches and an account a few days old; push only after a long run finished while every one
// of the owner's tabs was hidden; a tip only when usage triggered one (settings-nudges.mjs: one a week).
// Members get only their own; install-wide items (engines, the host, updates) go to the owner and admins.
import { roleOf } from "./team.mjs";
import { tr } from "./i18n.mjs";

const MIN = 60_000;
const DAY = 86_400_000;
export const TRANSIENT_GRACE_MS = 30 * MIN;
export const CPU_SUSTAIN = 3; // readings in a row at 90٪ before the CPU is worth a line
export const TWO_STEP_AFTER_MS = 3 * DAY;
export const LONG_RUN_MS = 2 * MIN;
export const ANNOUNCEMENT_MAX_MS = 14 * DAY;
// The release's ✕ and «بعداً» put it off for two hours, then it may show again if still waiting (owner
// 2026-12-22: «وقتی هم میزنن رو بستن تا 2 ساعت نمایش داده نشه»).
export const UPDATE_LATER_MS = 2 * 60 * MIN;
const PRESENCE_TTL_MS = 6 * MIN; // a visible tab says so every 5 minutes
const RANK = { blocking: 0, action: 1, info: 2 };
const DOWN = new Set(["error", "unavailable", "stopped"]);
const NOTICE_ID = /^[\w:.@-]{1,160}$/;
const NOTICE_MAX = 100;
const PUSH_MISSED = "notices:push-missed";
// An expired login or a blocked account stays so until a person acts: a blip is not «over».
const graceOf = (v) => (/:(auth|blocked|license)$/.test(v || "") ? DAY : TRANSIENT_GRACE_MS);

/** Whether this address is one the internet reaches (not localhost, a LAN or a VPN range, not .local). */
export function internetFacing(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (!host || host === "localhost" || /\.(localhost|local|lan|internal|home|test)$/.test(host)) return false;
  if (!host.includes(".") && !host.includes(":")) return false; // a bare LAN name
  if (/^(127|10|0)\./.test(host) || /^(192\.168|169\.254)\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return false;
  if (host.includes(":") && (host === "::1" || /^(f[cd]|fe80)/.test(host))) return false;
  return true;
}

/** The host's readings worth a notice: [{ key, sig, level, percent }]. Memory and disk at once, CPU only sustained. */
export function hostAlerts(host, cpuStreak = 0) {
  if (!host) return [];
  if (host.available === false) return [{ key: "down", sig: "down", level: "warn" }];
  const out = [];
  const level = (p) => (p >= 97 ? "danger" : "warn");
  const cpu = Number(host.cpu?.percent);
  if (cpu >= 90 && cpuStreak >= CPU_SUSTAIN) out.push({ key: "cpu", sig: "cpu", level: "warn", percent: cpu });
  const mem = Number(host.memory?.percent);
  if (mem >= 90) out.push({ key: "memory", sig: `memory:${level(mem)}`, level: level(mem), percent: mem });
  const disk = Number(host.disk?.percent);
  // From 85٪: a disk fills up quietly, and a full one stops the database.
  if (disk >= 85) out.push({ key: "disk", sig: `disk:${level(disk)}`, level: level(disk), percent: disk });
  return out;
}

/** The release waiting for the owner's «اعمال», or null (it is drawn apart, bottom of the sidebar). */
export function updateNotice(u) {
  if (!u?.available?.commit || u.requested || u.status?.state === "installing") return null;
  return { id: "update", v: String(u.available.commit), kind: "update", later: UPDATE_LATER_MS, data: { failed: u.status?.state === "failed", changes: (u.available.changes || []).length } };
}

/**
 * The install's own notices (for the owner and admins), from what the server read: setup, engines
 * (GET /api/engines/alerts' answer), host (+ cpuStreak), integrations, announcement, nudge. Pure.
 */
export function installNotices(s = {}, now = Date.now()) {
  const out = [];
  const needsEngine = Boolean(s.setup?.needsEngine);
  if (needsEngine) out.push({ id: "engine", v: "1", kind: "setup", severity: "blocking", icon: "engine", href: "#/setup/engine" });
  const engines = s.engines || {};
  // «هیچ موتوری آماده نیست» is the blocking step above when nothing is connected at all.
  if (engines.usable === false && !needsEngine) out.push({ id: "engine:engines:none", v: "engines:none", kind: "engine", severity: "action", tone: "danger", icon: "engine", href: "#/settings/providers", transient: true, data: { none: true } });
  for (const e of engines.engines || []) {
    if (!["limited", "credit", "auth"].includes(e.state)) continue;
    const sub = e.state === "auth" ? (e.licenseRequired ? "license" : e.blocked ? "blocked" : "auth") : e.state;
    out.push({ id: `engine:engine:${e.id}`, v: `engine:${e.id}:${sub}`, kind: "engine", severity: "action", tone: "warn", icon: "engine", href: "#/settings/providers", transient: true, data: { ...e, meanwhile: engines.meanwhile || null } });
  }
  for (const a of hostAlerts(s.host, s.cpuStreak || 0)) {
    out.push({ id: `host:${a.key}`, v: a.sig, kind: "host", severity: "action", tone: a.level, icon: "host", href: "#/settings/health", transient: true, data: { key: a.key, percent: a.percent ?? null } });
  }
  for (const i of s.integrations || []) {
    if (!i.enabled || !DOWN.has(i.status?.state)) continue;
    out.push({ id: `integration:${i.id}`, v: "down", kind: "integration", severity: "action", tone: "warn", icon: "link", href: "#/settings/connections", later: DAY, transient: true, data: { kind: i.kind, name: i.name || "" } });
  }
  // The maintainer's announcement: until its own end, and never longer than two weeks (one without an
  // end stayed on every install for good).
  const a = s.announcement;
  const ends = a ? Math.min(a.until ? Date.parse(a.until) : Infinity, (Date.parse(a.at) || now) + ANNOUNCEMENT_MAX_MS) : 0;
  if (a?.id && a.text && ends > now) {
    out.push({ id: "announcement", v: String(a.id), kind: "announcement", severity: a.level === "critical" ? "action" : "info", tone: a.level === "critical" ? "danger" : a.level === "warn" ? "warn" : "info", icon: "megaphone", data: { text: String(a.text) } });
  }
  return out;
}

/** The person's own nudges, each only with a reason. */
export function personalNotices({ role, twoStep, internet, since, pushMissed, devicePush, tip }, now = Date.now()) {
  const out = [];
  if (role === "owner" && tip?.rule) {
    out.push({ id: `tip:${tip.rule}`, v: "1", kind: "tip", severity: "info", icon: "tip", href: `#/settings/${tip.section}${tip.focus ? `/${tip.focus}` : ""}`, data: { title: tip.title || "", value: tip.valueLabel || "" } });
  }
  // Offered, never forced (an install that requires it asks at sign-in): only where a stolen token matters.
  if ((role === "owner" || role === "admin") && twoStep === false && internet && since && now - since >= TWO_STEP_AFTER_MS) {
    out.push({ id: "2fa", v: "1", kind: "2fa", severity: "info", icon: "shield", href: "#/settings/account" });
  }
  if (role === "owner" && pushMissed && devicePush) out.push({ id: "push", v: "1", kind: "push", severity: "info", icon: "bell", run: "push" });
  return out;
}

/** Hidden for this person: closed for this version (a transient one: until it came back after a gap) or put off. */
export function hiddenBy(n, entry, resetAt = 0, now = Date.now()) {
  if (!entry || n.severity === "blocking") return false;
  if (entry.until && entry.until > now) return true;
  return entry.v != null && entry.v === n.v && !(n.transient && resetAt > (entry.t || 0));
}

const order = (list) => {
  // On a first run (nothing connected) only the blocking step and real trouble: no nudges stacked on it.
  const blocked = list.some((n) => n.severity === "blocking");
  return list.filter((n) => !blocked || n.severity !== "info").sort((a, b) => RANK[a.severity] - RANK[b.severity] || (b.tone === "danger") - (a.tone === "danger"));
};

/**
 * sources: { setup(), engines(), host() (async), integrations(), announcement(), update(), nudge(),
 *   twoStep(user) → true | false | null (null: no sign-in here), publicUrl(), since(user) → ms | null,
 *   closeTip(rule), extra(user, role) → more notices (a private build's own) }.
 */
export function createNotices({ store, sources, now = () => Date.now(), pollMs = 60_000 }) {
  const bus = store.bus;
  const emit = (user) => bus?.emit?.("notices", user === undefined ? {} : { user });
  let host = null;
  let cpuStreak = 0;
  let lastSig = null;
  const active = new Map(); // transient id -> v, at the last poll
  const clearedAt = new Map(); // transient id -> { at, v } since it stopped
  const resetAt = new Map(); // transient id -> when it came back after a real gap
  const presence = new Map(); // person -> Map(tab -> { visible, at })

  const call = (fn, ...args) => {
    try {
      return fn ? fn(...args) : null;
    } catch {
      return null;
    }
  };
  const install = () =>
    installNotices({ setup: call(sources.setup), engines: call(sources.engines), host, cpuStreak, integrations: call(sources.integrations), announcement: call(sources.announcement) }, now());

  /** Read the host, follow what started and stopped, and tell every page when the install's list changed. */
  async function poll() {
    try {
      const h = await sources.host?.();
      cpuStreak = Number(h?.cpu?.percent) >= 90 ? cpuStreak + 1 : 0;
      host = h || null;
    } catch {
      host = null;
    }
    const t = now();
    const list = install();
    const nowActive = new Map(list.filter((n) => n.transient).map((n) => [n.id, n.v]));
    for (const [id, v] of active) if (!nowActive.has(id) && !clearedAt.has(id)) clearedAt.set(id, { at: t, v });
    for (const id of nowActive.keys()) {
      const gap = clearedAt.get(id);
      if (gap && t - gap.at > graceOf(gap.v)) resetAt.set(id, t);
      clearedAt.delete(id);
    }
    active.clear();
    for (const [id, v] of nowActive) active.set(id, v);
    const u = updateNotice(call(sources.update));
    const tip = call(sources.nudge);
    const sig = JSON.stringify([list.map((n) => `${n.id}=${n.v}`), u?.v || null, tip?.rule || null]);
    if (lastSig !== null && sig !== lastSig) emit();
    lastSig = sig;
  }

  const userKey = (user) => (user ? `notices:ui-prefs:user:${user.id}` : "notices:ui-prefs");
  const read = (user) => store.getKv(userKey(user)) || {};
  const write = (user, all) => {
    store.setKv(userKey(user), Object.fromEntries(Object.entries(all).slice(-NOTICE_MAX)));
    emit(user ? user.id : null);
  };
  const anyVisible = (who) => [...(presence.get(who)?.values() || [])].some((p) => p.visible && now() - p.at < PRESENCE_TTL_MS);

  /** This person's list now: { items, update }. device: what only the browser knows ({ push }). */
  function forUser(user, device = {}) {
    const role = roleOf(user);
    const manager = role === "owner" || role === "admin";
    const items = [
      ...(manager ? install() : []),
      ...personalNotices({
        role,
        twoStep: call(sources.twoStep, user),
        internet: internetFacing(call(sources.publicUrl) || ""),
        since: call(sources.since, user),
        pushMissed: role === "owner" && Boolean(store.getKv(PUSH_MISSED)),
        devicePush: Boolean(device.push),
        tip: role === "owner" ? call(sources.nudge) : null,
      }, now()),
      ...(call(sources.extra, user, role) || []),
    ];
    const dismissed = read(user);
    const t = now();
    const visible = order(items).filter((n) => !hiddenBy(n, dismissed[n.id], resetAt.get(n.id) || 0, t));
    const u = manager ? updateNotice(call(sources.update)) : null;
    return { items: visible, update: u && !hiddenBy(u, dismissed.update, 0, t) ? u : null };
  }

  function find(user, id) {
    if (id === "update") return roleOf(user) === "owner" || roleOf(user) === "admin" ? updateNotice(call(sources.update)) : null;
    // A closed one is no longer listed: look in everything this person could be shown.
    return forUser(user, { push: true }).items.find((n) => n.id === id) || null;
  }

  function routes(app) {
    app.get("/api/notices", (c) => {
      const user = c.get?.("authUser") || null;
      return c.json({ ...forUser(user, { push: c.req.query("push") === "1" }), dismissed: read(user) });
    });
    // ✕ (closed for this version; a transient one while it lasts) and «بعداً» (put off for its own time).
    app.post("/api/notices/:id/:how{dismiss|later}", (c) => {
      const user = c.get?.("authUser") || null;
      const id = c.req.param("id");
      if (!NOTICE_ID.test(id)) return c.json({ error: tr("شناسهٔ اعلان نامعتبر است.") }, 400);
      const n = find(user, id);
      if (!n) return c.json({ ...forUser(user), dismissed: read(user), ok: false });
      if (n.severity === "blocking") return c.json({ error: tr("این اعلان بسته نمی‌شود.") }, 400);
      // The release has no «closed for good»: its ✕ is the same two-hour «بعداً».
      const later = c.req.param("how") === "later" || n.kind === "update";
      if (later && !n.later) return c.json({ error: tr("این اعلان «بعداً» ندارد.") }, 400);
      const all = { ...read(user) };
      delete all[id];
      all[id] = later ? { until: now() + n.later } : n.transient ? { v: n.v, t: now() } : { v: n.v };
      if (n.kind === "tip") call(sources.closeTip, id.slice(4));
      write(user, all);
      return c.json({ ...forUser(user), dismissed: all, ok: true });
    });
    // Whether a tab is on screen: push is offered only after a long run ended with every tab hidden.
    app.post("/api/notices/presence", async (c) => {
      const body = await c.req.json().catch(() => ({}));
      const tab = String(body?.tab || "").slice(0, 40);
      if (!tab) return c.json({ error: "tab required" }, 400);
      const who = c.get?.("authUser")?.id || "owner";
      const tabs = presence.get(who) || new Map();
      for (const [k, p] of tabs) if (now() - p.at > PRESENCE_TTL_MS) tabs.delete(k);
      tabs.set(tab, { visible: body.visible === true, at: now() });
      presence.set(who, tabs);
      return c.json({ ok: true });
    });
  }

  // The owner's long runs (their own chats, like push.mjs): one that ended while no tab of theirs was
  // on screen is the moment a phone notification would have helped — from then on push is offered.
  function attach() {
    const started = new Map();
    const onEvent = (chatId, event) => {
      if (event.type !== "run.started" && event.type !== "run.finished") return;
      const runId = event.runId ?? event.run_id ?? chatId;
      if (event.type === "run.started") {
        started.set(runId, now());
        if (started.size > 500) started.delete(started.keys().next().value);
        return;
      }
      const at = started.get(runId);
      started.delete(runId);
      if (at == null || now() - at < LONG_RUN_MS || event.data?.status === "cancelled" || store.getKv(PUSH_MISSED)) return;
      const chat = store.getChat(chatId);
      if (!chat || chat.sim || chat.parent_chat_id || chat.parentChatId || (chat.caller || "owner") !== "owner") return;
      if (anyVisible("owner")) return;
      store.setKv(PUSH_MISSED, new Date(now()).toISOString());
      emit(null);
    };
    // A setting changed (an engine connected, a messenger added): look again now, not in a minute.
    let soon = null;
    const onChats = (evt) => {
      if (evt?.type !== "config" || soon) return;
      soon = setTimeout(() => {
        soon = null;
        poll();
      }, 1_000);
      soon.unref?.();
    };
    bus.on("event", onEvent);
    bus.on("chats", onChats);
    poll();
    const timer = setInterval(poll, pollMs);
    timer.unref?.();
    return () => {
      bus.off("event", onEvent);
      bus.off("chats", onChats);
      clearInterval(timer);
      clearTimeout(soon);
    };
  }

  return { forUser, poll, routes, attach, anyVisible };
}
