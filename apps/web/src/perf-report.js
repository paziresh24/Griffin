// What is slow or failing in the page, counted into the click map's tally (clicks.js → /api/clicks →
// the hub), by route and endpoint — never a body, an address with ids, or a header. A request is
// timed until its answer starts (a stream is not waited for). Rows: kind "apislow" (area = how slow),
// "apierr" (area = status class, "net" = no answer), "vital" (key = "LCP good|ni|poor" …) and
// "longtask" (a main-thread block over 200 ms).
import { countRow, routeOf } from "./clicks.js";

export const SLOW_MS = 1500;

/** "/api/chats/<uuid>/timeline?x=1" → "/api/chats/:id/timeline"; numbers and long tokens too. */
export function normalizePath(url) {
  let path = "";
  try {
    path = new URL(String(url), "http://x").pathname;
  } catch {
    return "";
  }
  return path
    .split("/")
    .map((seg) => (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg) || /^\d+$/.test(seg) || (seg.length > 24 && /^[\w-]+$/.test(seg)) ? ":id" : seg))
    .join("/")
    .slice(0, 60);
}

export const slowBucket = (ms) => (ms >= 8000 ? ">8s" : ms >= 3000 ? "3-8s" : ms >= SLOW_MS ? "1.5-3s" : "");
export const statusClass = (status) => (status >= 500 ? "5xx" : status === 429 ? "429" : status === 408 ? "408" : "");

const LIMITS = { LCP: [2500, 4000], INP: [200, 500], CLS: [0.1, 0.25], FCP: [1800, 3000] };
export const rate = (name, value) => {
  const [good, poor] = LIMITS[name] || [Infinity, Infinity];
  return value <= good ? "good" : value <= poor ? "ni" : "poor";
};

const STREAMS = /(\/stream|\/events|\/watch|\/sse)\b/;

/** window.fetch, timed. Counts only same-origin /api/ calls. Returns a restore function. */
export function timeFetches(win = globalThis.window, hash = () => win.location?.hash || "", now = () => performance.now()) {
  if (!win?.fetch || win.__griffinFetchTimed) return () => {};
  win.__griffinFetchTimed = true;
  const original = win.fetch.bind(win);
  win.fetch = async (input, init) => {
    let url;
    try {
      url = new URL(input?.url ?? input, win.document?.baseURI || win.location?.href || "http://localhost/");
    } catch {
      return original(input, init);
    }
    if (url.origin !== (win.location?.origin || "http://localhost") || !url.pathname.startsWith("/api/") ||
        /^\/api\/(clicks|client-error)(?:\/|$)/.test(url.pathname)) return original(input, init);
    const path = normalizePath(url);
    const stream = STREAMS.test(path);
    const method = String(init?.method || input?.method || "GET").toUpperCase();
    const route = routeOf(hash());
    const started = now();
    try {
      const res = await original(input, init);
      if (res.status >= 400 && res.status <= 599) win.__griffinClientErrors?.api?.(method, path, res.status);
      if (stream) return res;
      const ms = now() - started;
      const bucket = slowBucket(ms);
      if (bucket) countRow({ route, area: bucket, kind: "apislow", key: `${method} ${path}` });
      const cls = statusClass(res.status);
      if (cls) countRow({ route, area: cls, kind: "apierr", key: `${method} ${path}` });
      return res;
    } catch (error) {
      if (error?.name !== "AbortError" && !(init?.signal ?? input?.signal)?.aborted) {
        win.__griffinClientErrors?.api?.(method, path, "network");
        if (!stream) countRow({ route, area: "net", kind: "apierr", key: `${method} ${path}` });
      }
      throw error;
    }
  };
  return () => {
    win.fetch = original;
    win.__griffinFetchTimed = false;
  };
}

/** Page speed, once per page view (LCP, INP, CLS) when the tab is hidden, and long tasks as they come. */
export function watchVitals(win = globalThis.window, doc = globalThis.document) {
  if (!win?.PerformanceObserver || win.__griffinVitals) return;
  win.__griffinVitals = true;
  const v = { LCP: 0, INP: 0, CLS: 0 };
  const observe = (type, onEntry, extra = {}) => {
    try {
      const po = new win.PerformanceObserver((list) => list.getEntries().forEach(onEntry));
      po.observe({ type, buffered: true, ...extra });
    } catch {
      // the browser does not know this entry type
    }
  };
  observe("largest-contentful-paint", (e) => {
    v.LCP = e.startTime;
  });
  observe("layout-shift", (e) => {
    if (!e.hadRecentInput) v.CLS += e.value;
  });
  observe("event", (e) => {
    if (e.interactionId && e.duration > v.INP) v.INP = e.duration;
  }, { durationThreshold: 40 });
  observe("longtask", (e) => {
    if (e.duration >= 200) countRow({ route: routeOf(win.location?.hash || ""), area: "page", kind: "longtask", key: e.duration >= 1000 ? ">1s" : "200ms-1s" });
  });
  let sent = false;
  const flush = () => {
    if (sent || doc.visibilityState !== "hidden") return;
    sent = true;
    const route = routeOf(win.location?.hash || "");
    for (const [name, value] of Object.entries(v)) if (value > 0) countRow({ route, area: "page", kind: "vital", key: `${name} ${rate(name, value)}` });
  };
  doc.addEventListener("visibilitychange", flush);
}
