// What the status page says, derived only from what was measured: the app's /healthz answers (probes),
// the host's numbers, the update files and the container file the host writes. Pure functions: the
// server feeds them, the tests feed them fixtures.
//
// One headline state, by precedence: updating > restarting > down > disk-full > slow > rebooted > ok.
// Anything else that is true (a full disk while it is down, a reboot a few minutes ago) is a note under it.

export const DOWN_AFTER_MS = 20_000; // a failing run this long (two or three probes) is «not answering»
export const SLOW_MS = 2_000; // median /healthz latency above this is «slow»
export const REBOOT_RECENT_MS = 15 * 60_000;
export const INSTALL_STALE_MS = 30 * 60_000; // an «installing» older than this is not believed
export const HOST_FILE_STALE_MS = 3 * 60_000; // the host rewrites its container file every minute
export const DISK_FULL_PCT = 95;
export const DISK_FULL_FREE = 512 * 1024 ** 2;

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const time = (v) => {
  const t = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** The failing run at the end of the probes: { since, count, last } or null when the last probe answered. */
export function failingRun(probes) {
  let i = probes.length - 1;
  if (i < 0 || probes[i].ok) return null;
  while (i > 0 && !probes[i - 1].ok) i--;
  return { since: probes[i].at, count: probes.length - i, last: probes.at(-1) };
}

/** Answers that come and go: how many times a miss was followed by an answer (one is just «it came back»). */
const flaps = (probes) => probes.filter((p, i) => i > 0 && p.ok && !probes[i - 1].ok).length;

/** Disks that are (nearly) full. */
export const fullDisks = (disks = []) => disks.filter((d) => d.total > 0 && (d.usedPct >= DISK_FULL_PCT || d.free < DISK_FULL_FREE));

/** The app container from the host's file, when the file is fresh. */
function appContainer(containers, now) {
  const at = time(containers?.at);
  if (!at || now - at > HOST_FILE_STALE_MS) return null;
  return (containers.containers || []).find((c) => c.role === "app") || null;
}

/** What an install in progress says: { to, since } or null. Private hosts write update/status.json, the public installer updater.json. */
export function installing(update, now) {
  const s = update?.status;
  if (s?.state === "installing" && time(s.at) && now - time(s.at) < INSTALL_STALE_MS) return { to: s.commit || null, since: time(s.at) };
  const u = update?.updater;
  if (u?.state === "installing" && time(u.since) && now - time(u.since) < INSTALL_STALE_MS) return { to: u.target || null, since: time(u.since) };
  return null;
}

/**
 * Why a release is not installed yet: { since, working, deadline } or null. A press or the nightly run
 * asked for it (request.json / updater.json «waiting») and chats are still working; past the cap it is
 * installed anyway (the host's own rule; capSec here only says when).
 */
export function waiting(update, health, capSec, now) {
  if (installing(update, now)) return null;
  const u = update?.updater;
  if (u?.state === "waiting" && time(u.since)) {
    const cap = Number(u.capSec) || capSec;
    return { since: time(u.since), working: Number.isFinite(u.working) ? u.working : health?.workingRuns ?? null, deadline: time(u.since) + cap * 1000 };
  }
  const r = update?.request;
  if (r && update?.available && time(r.at)) {
    return { since: time(r.at), working: health?.workingRuns ?? null, deadline: time(r.at) + capSec * 1000 };
  }
  return null;
}

/**
 * The page's state. probes: [{ at, ok, ms, error?, health? }] oldest first (the last ~10 minutes is enough).
 * host: { uptimeSec, disks: [{ label, total, free, usedPct }] }. update: { available, request, status, updater }.
 * containers: the host's file { at, containers: [{ role, state, health, restarts }] }.
 */
export function derive({ now, probes = [], host = null, update = null, containers = null, capSec = 7200, hungMin = 5 }) {
  const last = probes.at(-1) || null;
  const health = [...probes].reverse().find((p) => p.ok && p.health)?.health || null;
  const recent = probes.filter((p) => now - p.at <= 2 * 60_000);
  const latencyMs = median(recent.filter((p) => p.ok && Number.isFinite(p.ms)).map((p) => p.ms));
  const run = failingRun(probes);
  const downFor = run ? now - run.since : 0;
  const disksFull = fullDisks(host?.disks);
  const bootAt = host?.uptimeSec != null ? now - host.uptimeSec * 1000 : null;
  const rebooted = bootAt != null && now - bootAt < REBOOT_RECENT_MS;
  const install = installing(update, now);
  const app = appContainer(containers, now);
  const restarting =
    (app && (app.state === "restarting" || (app.health === "starting" && !last?.ok))) ||
    (update?.updater?.state === "restarting" && time(update.updater.since) && now - time(update.updater.since) < 5 * 60_000 && !last?.ok);

  const notes = [];
  if (disksFull.length) notes.push({ key: "disk-full", disks: disksFull.map((d) => d.label) });
  if (rebooted) notes.push({ key: "rebooted", at: bootAt });

  let state;
  let since = null;
  const extra = {};
  if (!last) state = "checking";
  else if (install) {
    state = "updating";
    since = install.since;
    extra.to = install.to;
  } else if (restarting) {
    state = "restarting";
    since = run?.since ?? time(update?.updater?.since) ?? now;
  } else if (run && downFor >= DOWN_AFTER_MS) {
    state = "down";
    since = run.since;
    extra.error = run.last.error || null;
  } else if (disksFull.length) state = "disk-full";
  else if ((latencyMs != null && latencyMs > SLOW_MS) || flaps(recent) >= 2) {
    state = "slow";
    since = recent.find((p) => !p.ok || p.ms > SLOW_MS)?.at ?? null;
  } else if (rebooted) {
    state = "rebooted";
    since = bootAt;
  } else state = "ok";

  // A hang: no answer for hungMin minutes and nothing (an install, a restart) explains it. The host's
  // watcher restarts the app when it sees this (hung.json).
  const hung = state === "down" && downFor >= hungMin * 60_000 ? { since: run.since, error: run.last.error || null } : null;

  return {
    state,
    since,
    ...extra,
    latencyMs,
    checkedAt: last?.at ?? null,
    health,
    bootAt,
    notes,
    wait: waiting(update, health, capSec, now),
    hung,
  };
}

const QUIET = new Set(["ok", "checking", "rebooted"]);

/**
 * The incident list after this state: a state that is not ok opens an incident, a change of state
 * closes it (and may open the next). A reboot is a point event. Newest first, at most `max`.
 */
export function trackIncidents(list, derived, now, max = 50) {
  const out = (list || []).map((x) => ({ ...x }));
  const open = out.find((x) => x.end == null && x.kind !== "reboot");
  const kind = QUIET.has(derived.state) ? null : derived.state;
  if (open && open.kind !== kind) open.end = now;
  if (kind && (!open || open.kind !== kind)) {
    out.unshift({ kind, start: derived.since ?? now, end: null, ...(derived.to ? { to: derived.to } : {}), ...(derived.error ? { error: derived.error } : {}) });
  } else if (kind && open) {
    if (derived.latencyMs != null) open.worstMs = Math.max(open.worstMs || 0, derived.latencyMs);
  }
  // A reboot is known from the host's uptime; recorded once (the boot time wobbles by a second or two).
  if (derived.bootAt != null && !out.some((x) => x.kind === "reboot" && Math.abs(x.start - derived.bootAt) < 5 * 60_000)) {
    const at = Math.round(derived.bootAt / 1000) * 1000;
    out.push({ kind: "reboot", start: at, end: at });
    out.sort((a, b) => b.start - a.start);
  }
  return out.slice(0, max);
}

/** What goes in hung.json now: { write: {...} } while hung, { clear: true } otherwise. */
export function hungFile(derived, now) {
  if (!derived.hung) return { clear: true };
  return { write: { since: new Date(derived.hung.since).toISOString(), at: new Date(now).toISOString(), reason: derived.hung.error || "no answer from /healthz" } };
}

/**
 * Per-minute availability for the last 24 h: buckets [{ t, n, ok, ms }] (t = minute start, ms = mean
 * latency of the answered probes). A ring of `max` minutes.
 */
export function addToHistory(buckets, probe, max = 1440) {
  const t = Math.floor(probe.at / 60_000) * 60_000;
  const out = buckets.length && buckets.at(-1).t === t ? buckets : [...buckets, { t, n: 0, ok: 0, ms: 0 }];
  const b = out.at(-1);
  b.n += 1;
  if (probe.ok) {
    b.ms = Math.round((b.ms * b.ok + (probe.ms || 0)) / (b.ok + 1));
    b.ok += 1;
  }
  const from = t - (max - 1) * 60_000;
  const start = out.findIndex((x) => x.t >= from);
  return start > 0 ? out.slice(start) : out;
}

/** The public part: state, reason and when — no versions, numbers of chats or host figures. */
export function summary(derived, incidents = []) {
  return {
    state: derived.state,
    since: derived.since,
    checkedAt: derived.checkedAt,
    ...(derived.state === "updating" ? { to: derived.to ? String(derived.to).slice(0, 7) : null } : {}),
    ...(derived.state === "slow" ? { latencyMs: derived.latencyMs } : {}),
    notes: derived.notes.map((n) => (n.key === "disk-full" ? { key: n.key } : n)),
    wait: derived.wait ? { since: derived.wait.since, deadline: derived.wait.deadline } : null,
    incidents: incidents.slice(0, 20).map(({ kind, start, end }) => ({ kind, start, end })),
  };
}

/** The 24 h strip: `count` segments of `spanMs`, each { t, up: answered share or null (no probes), ms }. */
export function bars(buckets, now, count = 96, spanMs = 15 * 60_000) {
  const end = Math.floor(now / spanMs) * spanMs + spanMs;
  const out = Array.from({ length: count }, (_, i) => ({ t: end - (count - i) * spanMs, n: 0, ok: 0, msSum: 0 }));
  for (const b of buckets) {
    const i = Math.floor((b.t - (end - count * spanMs)) / spanMs);
    if (i < 0 || i >= count) continue;
    out[i].n += b.n;
    out[i].ok += b.ok;
    out[i].msSum += b.ms * b.ok;
  }
  return out.map(({ t, n, ok, msSum }) => ({ t, up: n ? Math.round((100 * ok) / n) / 100 : null, ms: ok ? Math.round(msSum / ok) : null }));
}

/** A point event (chats resumed, processes ended) at the head of the incident list. */
export const addEvent = (list, event, max = 50) => [event, ...(list || [])].sort((a, b) => b.start - a.start).slice(0, max);

/**
 * The daytime update window (owner 2026-12-22: «اگر فرصت مناسب برای آپدیت در طی روز پیدا کرد… آپدیت کنه»):
 * open when nobody is working with Griffin — no run working (Telegram turns are runs too), no page
 * request from a browser for idleMin minutes — and, with maxLoad, the host's 1-minute load per CPU is
 * under it. The host's updater installs a waiting or available release while window.json says ok.
 * wd: the app's /api/internal/watchdog answer; null when it did not answer (then the window is shut).
 */
export function updateWindow({ wd, host, derived, now, idleMin = 10, maxLoad = 1, enabled = true, prevSince = null }) {
  const webIdleSec = wd ? (wd.web?.lastAt ? Math.max(0, Math.round((now - wd.web.lastAt) / 1000)) : null) : null;
  const loadPerCpu = host?.load && host?.cpus ? Math.round((100 * host.load[0]) / host.cpus) / 100 : null;
  const checks = {
    answering: Boolean(wd) && ["ok", "slow", "rebooted", "disk-full"].includes(derived.state),
    noWork: Boolean(wd) && wd.workingRuns === 0,
    // Never used since this boot (lastAt null) counts as idle.
    webIdle: Boolean(wd) && (webIdleSec == null || webIdleSec >= idleMin * 60),
    lowLoad: !maxLoad || loadPerCpu == null || loadPerCpu < maxLoad,
    // A new release on a full disk would fail half-way (the image, the database copy).
    diskOk: !fullDisks(host?.disks).length,
  };
  const ok = enabled && Object.values(checks).every(Boolean);
  return {
    enabled,
    ok,
    since: ok ? prevSince ?? now : null,
    at: now,
    idleMin,
    maxLoad,
    checks,
    working: wd?.workingRuns ?? null,
    webIdleSec,
    openPages: wd?.web?.openPages ?? null,
    loadPerCpu,
    available: wd?.update?.available || null,
  };
}
