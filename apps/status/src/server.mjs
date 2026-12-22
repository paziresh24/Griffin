// Griffin's status sidecar: a separate small process (its own container) that is up when Griffin is
// not. It asks the app's /healthz every few seconds, reads the host's numbers and the update files,
// and serves one page: the state and its reason for everyone, the details for the owner.
// It also writes hung.json when the app has not answered for STATUS_HUNG_MIN minutes, so the host's
// watcher can restart it (docs/install.sh --watch). Node's standard library only.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addEvent, addToHistory, bars, derive, hungFile, summary, trackIncidents, updateWindow } from "./state.mjs";
import { parseDisks, readHost, readJson, readUpdate, tailLog } from "./sources.mjs";
import { COOKIE, cookieValue, createAuth } from "./auth.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

export function configFrom(env = process.env) {
  const data = env.STATUS_DATA || "/data";
  return {
    port: Number(env.STATUS_PORT) || 3199,
    host: env.STATUS_HOST || "0.0.0.0",
    appUrl: (env.STATUS_APP_URL || "http://127.0.0.1:3100").replace(/\/$/, ""),
    appPublicUrl: env.STATUS_APP_PUBLIC_URL || "/",
    data,
    updateDir: env.STATUS_UPDATE_DIR || "",
    updaterLog: env.STATUS_UPDATER_LOG || path.join(data, "updater.log"),
    procDir: env.STATUS_PROC || "/proc",
    disks: parseDisks(env.STATUS_DISKS || `system=/,data=${data}`),
    tokenFile: env.STATUS_OWNER_TOKEN_FILE || null,
    hungMin: Number(env.STATUS_HUNG_MIN) || 5,
    capSec: (Number(env.STATUS_WAIT_CAP_HOURS) || 2) * 3600,
    probeMs: (Number(env.STATUS_PROBE_SEC) || 10) * 1000,
    probeTimeoutMs: Number(env.STATUS_PROBE_TIMEOUT_MS) || 5000,
    name: env.STATUS_NAME || "گریفین",
    nameLatin: env.STATUS_NAME_LATIN || "Griffin",
    accent: env.STATUS_ACCENT || "",
    // The install's own brand.css (<data>/brand/brand.css, mounted read-only), the app's colours.
    brandCss: env.STATUS_BRAND_CSS || "",
    // The app's watchdog door (apps/server/src/watchdog.mjs): continue chats a restart left waiting,
    // end orphaned processes, and the daytime update window. 0 turns each one off.
    watchdogMs: (Number(env.STATUS_WATCHDOG_SEC) || 30) * 1000,
    resumeAfterMin: env.STATUS_RESUME_AFTER_MIN === "0" ? 0 : Number(env.STATUS_RESUME_AFTER_MIN) || 10,
    reapAfterMin: env.STATUS_REAP_AFTER_MIN === "0" ? 0 : Number(env.STATUS_REAP_AFTER_MIN) || 10,
    window: env.STATUS_WINDOW !== "off",
    windowIdleMin: Number(env.STATUS_WINDOW_IDLE_MIN) || 10,
    windowMaxLoad: env.STATUS_WINDOW_MAX_LOAD === "0" ? 0 : Number(env.STATUS_WINDOW_MAX_LOAD) || 1,
  };
}

const writeAtomic = (file, body) => {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, body);
  fs.renameSync(tmp, file);
};

/** One /healthz probe: { at, ok, ms, error?, health? }. */
export async function probe(appUrl, timeoutMs, now = Date.now) {
  const at = now();
  const t0 = performance.now();
  try {
    const res = await fetch(`${appUrl}/healthz`, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "griffin-status" } });
    const ms = Math.round(performance.now() - t0);
    const body = await res.json().catch(() => null);
    if (!res.ok || body?.ok !== true) return { at, ok: false, ms, error: `http ${res.status}` };
    const pick = (k) => (body[k] == null ? {} : { [k]: body[k] });
    return { at, ok: true, ms, health: { ...pick("version"), ...pick("commit"), ...pick("activeRuns"), ...pick("workingRuns"), ...pick("quietSec") } };
  } catch (error) {
    const name = error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : error?.cause?.code || error?.code || "unreachable";
    return { at, ok: false, ms: null, error: String(name).toLowerCase() };
  }
}

const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|::ffff:(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i;
/** The client's address: the last X-Forwarded-For hop when a proxy on a private address sent it. */
export function clientIp(req) {
  const peer = req.socket?.remoteAddress || "";
  const xff = req.headers["x-forwarded-for"];
  if (xff && PRIVATE.test(peer)) return String(xff).split(",").at(-1).trim() || peer;
  return peer;
}

/** A return address the page may go back to: a path on this origin, or one under the app's public URL. */
export function safeReturn(value, appPublicUrl) {
  const v = String(value || "");
  if (!v || v.length > 2000 || /[\\\s]/.test(v)) return null;
  if (v.startsWith("/") && !v.startsWith("//")) return v;
  try {
    const app = new URL(appPublicUrl);
    const to = new URL(v);
    return to.origin === app.origin ? to.href : null;
  } catch {
    return null;
  }
}

export function createStatus(cfg, { now = Date.now, fetchProbe = probe, hostReader = readHost, fetchImpl = fetch, log = console } = {}) {
  const auth = createAuth({ hashFile: path.join(cfg.data, "owner.sha256"), tokenFile: cfg.tokenFile, now });
  const historyFile = path.join(cfg.data, "history.json");
  const saved = readJson(historyFile) || {};
  let buckets = Array.isArray(saved.buckets) ? saved.buckets : [];
  let incidents = Array.isArray(saved.incidents) ? saved.incidents : [];
  let probes = [];
  let host = null;
  let prevCpu = null;
  let snapshot = null;
  let lastSave = 0;
  let timer = null;
  let wd = null; // the app's last watchdog answer
  let wdAt = 0;
  let windowState = null;
  try {
    fs.mkdirSync(cfg.data, { recursive: true });
  } catch (error) {
    log.warn?.(`[status] data folder ${cfg.data}: ${error.message}`);
  }

  function refresh() {
    const t = now();
    host = hostReader(cfg.procDir, cfg.disks, prevCpu);
    prevCpu = host.cpuTimes;
    const update = readUpdate(cfg.updateDir, cfg.data);
    const containers = readJson(path.join(cfg.data, "host.json"));
    const d = derive({ now: t, probes, host, update, containers, capSec: cfg.capSec, hungMin: cfg.hungMin });
    if (probes.length) incidents = trackIncidents(incidents, d, t);
    const fresh = wd && t - wdAt < 3 * cfg.watchdogMs ? wd : null;
    windowState = updateWindow({ wd: fresh, host, derived: d, now: t, idleMin: cfg.windowIdleMin, maxLoad: cfg.windowMaxLoad, enabled: cfg.window, prevSince: windowState?.since ?? null });
    try {
      writeAtomic(path.join(cfg.data, "window.json"), JSON.stringify({ ...windowState, since: windowState.since && new Date(windowState.since).toISOString(), at: new Date(t).toISOString() }));
    } catch (error) {
      log.warn?.(`[status] window.json: ${error.message}`);
    }
    snapshot = { at: t, derived: d, host, update, containers, bars: bars(buckets, t), wd: fresh, window: windowState };
    const h = hungFile(d, t);
    const hungPath = path.join(cfg.data, "hung.json");
    try {
      if (h.write) writeAtomic(hungPath, JSON.stringify(h.write));
      else if (fs.existsSync(hungPath)) fs.rmSync(hungPath, { force: true });
    } catch (error) {
      log.warn?.(`[status] hung.json: ${error.message}`);
    }
    if (t - lastSave >= 60_000) {
      lastSave = t;
      try {
        writeAtomic(historyFile, JSON.stringify({ buckets, incidents, savedAt: new Date(t).toISOString() }));
      } catch (error) {
        log.warn?.(`[status] history: ${error.message}`);
      }
    }
    return snapshot;
  }

  const watchdogKey = () => {
    try {
      return fs.readFileSync(path.join(cfg.data, "watchdog.key"), "utf8").trim() || null;
    } catch {
      return null;
    }
  };
  async function askApp(method, p, body) {
    const key = watchdogKey();
    if (!key) return null;
    try {
      const res = await fetchImpl(`${cfg.appUrl}/api/internal/watchdog${p}`, {
        method,
        headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(method === "GET" ? 5000 : 30_000),
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  // Every watchdogMs while the app answers: read what only it sees, and ask it to act.
  async function watch(t) {
    if (!cfg.watchdogMs || t - wdAt < cfg.watchdogMs) return;
    const got = await askApp("GET", "");
    if (!got) return;
    wd = got;
    wdAt = t;
    const old = (min) => (x) => min && x.ageSec >= min * 60;
    if (wd.interrupted?.some(old(cfg.resumeAfterMin))) {
      const out = await askApp("POST", "/resume", { minAgeSec: cfg.resumeAfterMin * 60 });
      if (out?.resumed?.length || out?.skipped?.length) incidents = addEvent(incidents, { kind: "resumed", start: t, end: t, count: out.resumed.length, skipped: out.skipped.length });
    }
    if (wd.procs?.orphans?.some(old(cfg.reapAfterMin))) {
      const out = await askApp("POST", "/reap", { minAgeSec: cfg.reapAfterMin * 60 });
      if (out?.killed) incidents = addEvent(incidents, { kind: "reaped", start: t, end: t, count: out.killed, rssKb: out.rssKb, names: (out.pids || []).map((x) => x.comm).slice(0, 5) });
    }
  }

  async function tick() {
    const p = await fetchProbe(cfg.appUrl, cfg.probeTimeoutMs, now);
    probes = [...probes.filter((x) => p.at - x.at < 15 * 60_000), p];
    buckets = addToHistory(buckets, p);
    if (p.ok) await watch(p.at);
    return refresh();
  }

  function start() {
    const loop = async () => {
      try {
        await tick();
      } catch (error) {
        log.error?.(`[status] ${error?.stack || error}`);
      }
      timer = setTimeout(loop, cfg.probeMs);
    };
    loop();
  }
  const stop = () => clearTimeout(timer);

  const publicView = () => ({ ...summary((snapshot || refresh()).derived, incidents), bars: snapshot.bars.map(({ t, up }) => ({ t, up })) });

  function detailsView() {
    const s = snapshot || refresh();
    const { cpuTimes: _skip, ...hostOut } = s.host || {};
    return {
      ...publicView(),
      derived: s.derived,
      app: { health: s.derived.health, latencyMs: s.derived.latencyMs, probes: probes.slice(-60).map(({ at, ok, ms, error }) => ({ at, ok, ms, error })) },
      host: hostOut,
      containers: s.containers,
      update: { ...s.update, current: s.derived.health?.commit || null, wait: s.derived.wait, capSec: cfg.capSec, window: s.window },
      watchdog: s.wd ? { at: s.wd.at, interrupted: s.wd.interrupted, staleRuns: s.wd.staleRuns, procs: s.wd.procs, web: s.wd.web, container: s.wd.container, resumeAfterMin: cfg.resumeAfterMin, reapAfterMin: cfg.reapAfterMin } : null,
      log: tailLog(cfg.updaterLog, 40),
      bars: s.bars,
      incidents,
    };
  }

  // --- HTTP -------------------------------------------------------------------------------------
  const template = fs.readFileSync(path.join(here, "page.html"), "utf8");
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      ...headers,
    });
    res.end(body);
  };
  const json = (res, status, body, headers) => send(res, status, JSON.stringify(body), { "content-type": "application/json; charset=utf-8", ...headers });

  // Owner-written CSS: kept inside its <style> (no "<"), and small.
  function brandCss() {
    if (!cfg.brandCss) return "";
    try { return fs.readFileSync(cfg.brandCss, "utf8").slice(0, 8192).replace(/</g, ""); } catch { return ""; }
  }

  function page(req, res, url, base) {
    const nonce = crypto.randomBytes(16).toString("base64");
    const lang = cookieValue(req.headers.cookie, "griffin.lang") === "en" ? "en" : "fa";
    const boot = {
      base,
      fallback: url.searchParams.get("fallback") === "1",
      returnTo: safeReturn(url.searchParams.get("return"), cfg.appPublicUrl),
      appUrl: cfg.appPublicUrl,
      name: cfg.name,
      nameLatin: cfg.nameLatin,
      lang,
      authed: auth.valid(cookieValue(req.headers.cookie, COOKIE)),
      summary: publicView(),
    };
    const html = template
      .replaceAll("__NONCE__", nonce)
      .replace("__LANG__", lang)
      .replace("__DIR__", lang === "en" ? "ltr" : "rtl")
      .replace("/*__ACCENT__*/", `${brandCss()}${/^[\w\s().,%#-]{1,60}$/.test(cfg.accent) ? `:root,.dark{--primary:${cfg.accent}}` : ""}`)
      .replace("__BOOT__", JSON.stringify(boot).replace(/</g, "\\u003c"));
    send(res, 200, html, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    });
  }

  function readBody(req, limit = 4096) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > limit) {
          reject(new Error("too large"));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://status.local");
    let p = url.pathname;
    let base = "/";
    // Behind the app's proxy the page lives under /_status/ (and is the proxy's answer when the app is down).
    if (p === "/_status" || p.startsWith("/_status/")) {
      base = "/_status/";
      p = p.slice("/_status".length) || "/";
    }
    const cookiePath = base === "/" ? "/" : "/_status";
    const secure = req.headers["x-forwarded-proto"] === "https" || req.socket.encrypted ? "; Secure" : "";
    if (req.method === "GET" && p === "/healthz") return json(res, 200, { ok: true });
    if (req.method === "GET" && p === "/api/summary") return json(res, 200, publicView());
    if (req.method === "GET" && p === "/api/details") {
      if (!auth.valid(cookieValue(req.headers.cookie, COOKIE))) return json(res, 401, { error: "unauthorized" });
      return json(res, 200, detailsView());
    }
    if (req.method === "POST" && p === "/api/login") {
      // JSON only: a cross-site form cannot send it without a preflight this server never answers.
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) return json(res, 415, { error: "json" });
      let token = "";
      try {
        token = JSON.parse(await readBody(req))?.token || "";
      } catch {
        return json(res, 400, { error: "bad" });
      }
      const out = auth.login(token, clientIp(req));
      if (out.error) return json(res, out.status, { error: out.error, ...(out.retryAfter ? { retryAfter: out.retryAfter } : {}) }, out.retryAfter ? { "retry-after": String(out.retryAfter) } : {});
      return json(res, 200, { ok: true }, { "set-cookie": `${COOKIE}=${out.cookie}; Path=${cookiePath}; Max-Age=${out.maxAge}; HttpOnly; SameSite=Strict${secure}` });
    }
    if (req.method === "POST" && p === "/api/logout") {
      return json(res, 200, { ok: true }, { "set-cookie": `${COOKIE}=; Path=${cookiePath}; Max-Age=0; HttpOnly; SameSite=Strict${secure}` });
    }
    if ((req.method === "GET" || req.method === "HEAD") && (p === "/" || p === "/index.html")) return page(req, res, url, base);
    // The proxy's fallback for any page of the app (fallback=1): the same page, whatever the path was.
    if (req.method === "GET" && url.searchParams.get("fallback") === "1") return page(req, res, url, base);
    return json(res, 404, { error: "not found" });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      log.error?.(`[status] ${req.method} ${req.url}: ${error?.message || error}`);
      if (!res.headersSent) json(res, 500, { error: "internal" });
      else res.end();
    });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;

  return { server, start, stop, tick, refresh, publicView, detailsView, auth };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const cfg = configFrom();
  const s = createStatus(cfg);
  s.start();
  s.server.listen(cfg.port, cfg.host, () => console.log(`[status] listening on ${cfg.host}:${cfg.port}, watching ${cfg.appUrl}`));
  const bye = () => {
    s.stop();
    s.server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGTERM", bye);
  process.on("SIGINT", bye);
}
