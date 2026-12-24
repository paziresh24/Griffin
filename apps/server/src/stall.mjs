// Where the server's one thread goes when it stops answering (owner 2026-11-07: a chat opened after
// 1–6 s on a busy install while a 1 KB answer of the same moment waited as long — the loop was busy, not the
// network). Every stall over STALL_MS is logged with the requests in flight, and the owner can take
// a short CPU profile of the live process: GET /api/doctor/profile?ms= (index.mjs).
import { Session as SyncSession } from "node:inspector";
import { Session } from "node:inspector/promises";
import { DatabaseSync, StatementSync } from "node:sqlite";

const TICK_MS = 100;
const STALL_MS = 300;
const KEPT = 50;
const IDLE = new Set(["(idle)", "(program)", "(garbage collector)", "(root)"]);

const inflight = new Map();
let finished = []; // answered since the last tick: the one that held the loop is done before the tick can see it
const stalls = [];
let seq = 0;
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  const lag = Math.round(now - last - TICK_MS);
  last = now;
  const done = finished;
  finished = [];
  if (lag < STALL_MS) return;
  const busy = [...inflight.values(), ...new Set(done.map((label) => `${label} (done)`))].slice(0, 12);
  stalls.push({ at: new Date().toISOString(), ms: lag, inflight: busy });
  if (stalls.length > KEPT) stalls.shift();
  console.error(`[stall] ${lag}ms; in flight: ${busy.join(", ") || "-"}`);
}, TICK_MS).unref();

export async function stallMiddleware(c, next) {
  const id = (seq += 1);
  inflight.set(id, `${c.req.method} ${c.req.path}`);
  try {
    await next();
  } finally {
    finished.push(inflight.get(id));
    inflight.delete(id);
  }
}

// A statement that held this thread, by name: the requests in flight only say who was waiting for it, and
// «the last answered one» was blamed for a read it did not make (2026-12-24). The SQL text, never its values.
export const SLOW_SQL_MS = 500;
export function logSlowSql({ overMs = SLOW_SQL_MS, log = console } = {}) {
  const wrap = (proto, name, sqlOf) => {
    const run = proto[name];
    proto[name] = function timed(...args) {
      const from = performance.now();
      try {
        return run.apply(this, args);
      } finally {
        const ms = Math.round(performance.now() - from);
        if (ms >= overMs) {
          const at = (new Error().stack || "").split("\n").find((l) => /\/src\//.test(l) && !l.includes("stall.mjs")) || "";
          log.error(`[slow-sql] ${ms}ms ${String(sqlOf(this, args)).replace(/\s+/g, " ").trim().slice(0, 160)} (${at.trim().replace(/^at /, "").replace(/\S*\/src\//, "src/").replace(/\)$/, "")})`);
        }
      }
    };
    return () => void (proto[name] = run);
  };
  const undo = [...["get", "all", "run"].map((name) => wrap(StatementSync.prototype, name, (statement) => statement.sourceSQL)), wrap(DatabaseSync.prototype, "exec", (_db, [sql]) => sql)];
  return () => undo.forEach((back) => back());
}

export const recentStalls = () => [...stalls];

const frame = (node) => {
  const { functionName, url, lineNumber } = node.callFrame;
  return `${functionName || "(anonymous)"} ${url ? `${url.split("/").slice(-2).join("/")}:${lineNumber + 1}` : ""}`.trim();
};

/** Time per stack in a profile: the leaf frames and the nearest frame of our own code above them. */
export function summarize(profile, top = 40) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const child of n.children || []) parent.set(child, n.id);
  const self = new Map();
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) || 0) + (profile.timeDeltas[i] || 0)));
  const total = new Map();
  for (const [id, us] of self) {
    const leaf = byId.get(id);
    let key = leaf.callFrame.functionName;
    if (!IDLE.has(key)) {
      const chain = [];
      let own = "";
      for (let cur = id; cur != null && !own; cur = parent.get(cur)) {
        const node = byId.get(cur);
        if (node.callFrame.functionName === "timed" && node.callFrame.url.endsWith("/stall.mjs")) continue; // logSlowSql's wrapper hid who read (2026-12-24)
        if (chain.length < 3) chain.push(frame(node));
        if (/\/(apps|packages|modules)\//.test(node.callFrame.url) && !/node_modules/.test(node.callFrame.url)) own = frame(node);
      }
      key = `${chain.join(" < ")}${own && !chain.includes(own) ? ` … ${own}` : ""}`;
    }
    total.set(key, (total.get(key) || 0) + us);
  }
  return [...total].sort((a, b) => b[1] - a[1]).slice(0, top).map(([stack, us]) => ({ ms: Math.round(us / 1000), stack }));
}

// Before the port opens nobody can ask for a profile, and a large install spent 14–16 s there with no single slow statement
// (2026-12-24): the start is sampled from here until the returned function is called, and a start over `overMs`
// logs where it went. The callback API answers in place, so a loop that never turns is sampled all the same.
export function bootProfile({ overMs = 5000, log = console, top = 12 } = {}) {
  const from = performance.now();
  const session = new SyncSession();
  try {
    session.connect();
    session.post("Profiler.enable");
    session.post("Profiler.setSamplingInterval", { interval: 5000 });
    session.post("Profiler.start");
  } catch {
    return () => {};
  }
  return () => {
    const ms = Math.round(performance.now() - from);
    session.post("Profiler.stop", (error, out) => {
      if (!error && ms >= overMs) log.error(`[boot] ${ms}ms before listening:\n${summarize(out.profile, top).map((x) => `  ${x.ms}ms ${x.stack}`).join("\n")}`);
    });
    session.disconnect();
  };
}

let profiling = null;
export async function cpuProfile(ms) {
  if (profiling) throw new Error("a profile is already running");
  const session = new Session();
  session.connect();
  profiling = session;
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 1000 });
    await session.post("Profiler.start");
    await new Promise((resolve) => setTimeout(resolve, ms));
    const { profile } = await session.post("Profiler.stop");
    return summarize(profile);
  } finally {
    session.disconnect();
    profiling = null;
  }
}
