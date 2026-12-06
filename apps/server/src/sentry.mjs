// Errors of this install go to the org's Sentry (sentry.example.com, project «griffin»). No SDK: the
// envelope endpoint takes one POST, and an SDK would hook every http call of a process that holds
// owners' tokens. Off unless GRIFFIN_SENTRY_DSN is set. Send fixed error categories
// and app stack locations, along with the release and install host.
import os from "node:os";
import { randomUUID } from "node:crypto";

const ERROR_TYPES = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "AggregateError"]);
const RUN_ERROR_CATEGORIES = {
  authentication: /\b(?:401|unauthorized|authentication failed)\b/i,
  rate_limit: /\b(?:429|rate limit|quota exceeded)\b/i,
  timeout: /\b(?:ETIMEDOUT|timed? out|timeout|deadline exceeded)\b/i,
  network: /\b(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\b/i,
};

export function parseDsn(dsn) {
  try {
    const u = new URL(String(dsn));
    const project = u.pathname.replace(/^\/+/, "");
    if (u.protocol !== "https:" || !u.username || u.password || !/^\d+$/.test(project) || u.search || u.hash) return null;
    return { key: u.username, endpoint: `${u.protocol}//${u.host}/api/${project}/envelope/`, host: u.host };
  } catch {
    return null;
  }
}

export function frames(stack) {
  return String(stack || "").split("\n").slice(1, 40).map((line) => {
    const m = /^\s*at (?:(.*?) \()?(.*?):(\d+):(\d+)\)?$/.exec(line);
    const source = m?.[2].match(/(?:^|\/)apps\/server\/src\/([a-z0-9_./-]+\.mjs)$/i);
    return source ? { filename: `apps/server/src/${source[1]}`, lineno: Number(m[3]), colno: Number(m[4]) } : null;
  }).filter(Boolean).reverse();
}

export function createSentry({ dsn = "", release = null, environment = "production", install = os.hostname(), fetchImpl = globalThis.fetch, minGapMs = 60_000, now = () => Date.now() } = {}) {
  const parsed = parseDsn(dsn);
  const seen = new Map();
  let sent = 0;
  let failed = 0;
  async function send(event) {
    if (!parsed) return false;
    const id = randomUUID().replace(/-/g, "");
    const ev = { event_id: id, timestamp: now() / 1000, platform: "node", release: release || undefined, environment, server_name: install, ...event };
    const body = `${JSON.stringify({ event_id: id, sent_at: new Date(now()).toISOString(), dsn })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(ev)}\n`;
    try {
      const res = await fetchImpl(parsed.endpoint, { method: "POST", redirect: "error", headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${parsed.key}, sentry_client=griffin/1` }, body, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`sentry ${res.status}`);
      sent += 1;
      return true;
    } catch {
      failed += 1;
      return false;
    }
  }
  // The same message at most once a minute, so a loop of one failure is one event, not thousands.
  function throttled(key) {
    const t = now();
    const last = seen.get(key);
    if (last !== undefined && t - last < minGapMs) return true;
    seen.set(key, t);
    if (seen.size > 200) for (const [k, v] of seen) if (t - v > minGapMs) seen.delete(k);
    return false;
  }
  return {
    enabled: Boolean(parsed),
    stats: () => ({ enabled: Boolean(parsed), sent, failed }),
    captureException(error, { tags = {}, level = "error" } = {}) {
      if (!parsed) return Promise.resolve(false);
      const type = ERROR_TYPES.has(error?.name) ? error.name : "Error";
      const stack = frames(error?.stack);
      const key = JSON.stringify([tags.kind, type, stack]);
      if (throttled(key)) return Promise.resolve(false);
      return send({ level, tags, exception: { values: [{ type, stacktrace: { frames: stack } }] } });
    },
    captureRunFailure(error) {
      if (!parsed) return Promise.resolve(false);
      const category = Object.entries(RUN_ERROR_CATEGORIES).find(([, pattern]) => pattern.test(error))?.[0] || "other";
      if (throttled(`run:${category}`)) return Promise.resolve(false);
      return send({ level: "error", tags: { kind: "run", category }, message: { formatted: `Griffin run failed (${category})` } });
    },
  };
}

let current = createSentry({});
export function initSentry(opts) {
  current = createSentry(opts);
  return current;
}
export const sentry = () => current;
export function reportRunError(error) {
  return current.captureRunFailure(error);
}
export function installSentryHandlers(s = current, proc = process) {
  proc.on("unhandledRejection", (r) => { s.captureException(r instanceof Error ? r : undefined, { tags: { kind: "unhandledRejection" } }); });
  proc.on("uncaughtExceptionMonitor", (e) => { s.captureException(e, { tags: { kind: "uncaughtException" }, level: "fatal" }); });
}
