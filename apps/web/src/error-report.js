// Route kinds and first-party bundle locations are safe to send to the server.
import { countRow } from "./clicks.js";

const TYPES = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "AggregateError"]);
const ROUTES = new Map([
  ["c", "chat"], ["settings", "settings"], ["m", "module"],
  ["s", "share"], ["p", "share"], ["peer-status", "share"],
]);
const BUNDLE_FRAME = /(?:^|[(@\s])(?:(https?:\/\/[^/\s)]+))?\/assets\/([a-z0-9_-]+-[a-z0-9_-]{8}\.js):(\d+):(\d+)\)?$/i;

export function routeKind(hash) {
  const section = /^#\/([^/?]+)/.exec(hash)?.[1];
  return section ? ROUTES.get(section) || "other" : "home";
}

export function clientErrorPayload(reason, hash = "", origin = "") {
  const err = reason instanceof Error ? reason : null;
  const frames = String(err?.stack || "").split("\n").slice(1, 21)
    .map((line) => BUNDLE_FRAME.exec(line))
    .filter((match) => match && (!match[1] || match[1] === origin))
    .map((match) => ({ file: match[2], line: Number(match[3]), col: Number(match[4]) }));
  return { type: TYPES.has(err?.name) ? err.name : "Error", frames, route: routeKind(hash) };
}

export function watchClientErrors(win = globalThis.window, send = (body) => fetch("/api/client-error", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {})) {
  if (!win || win.__griffinClientErrors) return win?.__griffinClientErrors;
  const seen = new Set();
  let started = 0;
  const reported = new WeakMap();
  const counts = new Map();
  const submit = (body) => {
    const source = body.source || "exception";
    const now = Date.now();
    if (now - started >= 60_000) {
      started = now;
      counts.clear();
      seen.clear();
    }
    const key = JSON.stringify(body);
    const count = counts.get(source) || 0;
    if (seen.has(key) || count >= 5) return false;
    seen.add(key);
    counts.set(source, count + 1);
    try {
      Promise.resolve(send(body)).catch(() => {});
    } catch {
      // A reporting failure must not change the original fetch or console call.
    }
    return true;
  };
  const report = (reason, source = "exception") => {
    if (reason instanceof Error) {
      const now = Date.now();
      if (now - (reported.get(reason) ?? -Infinity) < 60_000) return;
      reported.set(reason, now);
    }
    const body = clientErrorPayload(reason, win.location?.hash, win.location?.origin);
    if (source === "console") body.source = source;
    if (!submit(body)) return;
    countRow({ route: body.route, area: "page", kind: "jserr", key: body.type });
  };
  report.api = (method, path, status) => {
    const group = path.split("/")[2];
    const endpoint = /^(chats|jobs|auth|providers|engines|uploads|settings|groups|stream|modules|inbox|usage|tools|agents|models|update)$/.test(group) ? group : "other";
    const verb = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method) ? method : "OTHER";
    submit({ source: "api", method: verb, endpoint, status, route: routeKind(win.location?.hash) });
  };
  if (win.console?.error) {
    const original = win.console.error.bind(win.console);
    win.console.error = (...args) => {
      original(...args);
      report(args.find((arg) => arg instanceof Error) || new Error(), "console");
    };
  }
  win.__griffinClientErrors = report;
  win.addEventListener?.("error", (e) => {
    if (e.error || e.message) report(e.error);
  });
  win.addEventListener?.("unhandledrejection", (e) => report(e.reason));
  return report;
}
