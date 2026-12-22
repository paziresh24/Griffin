// The status sidecar's hands inside the app (apps/status; owner 2026-12-22: «حواسش باشه به پراسس ها،
// اگر چت درحال کاری بعد از ری استارت به کارش ادامه نداده، ادامه بده… اگر فرصت مناسب برای آپدیت در طی
// روز پیدا کرد آپدیت کنه»). The sidecar runs in its own container and sees none of this itself: runs a
// restart cut that never continued, processes the app left behind, whether anyone has a page open.
// It asks here; the app decides and acts, and only on what is its own.
//
// The shared status folder (<data>/status, mounted into the sidecar) gets two files from here:
//   owner.sha256   the owner token's hash: the status page's sign-in works while the app is down
//   watchdog.key   the sidecar's bearer for /api/internal/watchdog* (never in a URL or a log line)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const statusDirOf = (dataDir, env = process.env) => env.GRIFFIN_STATUS_DIR || path.join(dataDir, "status");

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const writeIfChanged = (file, body, mode) => {
  try {
    if (fs.readFileSync(file, "utf8") === body) return;
  } catch {
    /* new */
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, body, { mode });
  fs.renameSync(tmp, file);
};

/**
 * Writes owner.sha256 (now, and whenever the owner token file changes) and watchdog.key (once).
 * Returns { key(), stop() }. A folder that cannot be written (read-only setups) leaves the watchdog off.
 */
export function startStatusFiles({ dir, tokenFile, log = console, watchMs = 30_000 }) {
  let key = null;
  const syncHash = () => {
    try {
      const token = fs.readFileSync(tokenFile, "utf8").trim();
      if (token) writeIfChanged(path.join(dir, "owner.sha256"), `${sha256(token)}\n`, 0o644);
    } catch (error) {
      if (error?.code !== "ENOENT") log.warn?.(`[watchdog] owner.sha256: ${error?.message || error}`);
    }
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const keyFile = path.join(dir, "watchdog.key");
    if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, `${crypto.randomBytes(32).toString("base64url")}\n`, { mode: 0o600 });
    key = fs.readFileSync(keyFile, "utf8").trim() || null;
    syncHash();
    fs.watchFile(tokenFile, { interval: watchMs, persistent: false }, syncHash);
  } catch (error) {
    log.warn?.(`[watchdog] status folder ${dir}: ${error?.message || error} — the status sidecar's watchdog stays off`);
  }
  return { key: () => key, stop: () => fs.unwatchFile(tokenFile, syncHash) };
}

/** Browser activity: the last API request from a signed-in page and how many pages hold the live stream open. */
export function createActivity(now = Date.now) {
  let lastAt = null;
  let open = 0;
  return {
    middleware: async (c, next) => {
      const p = c.req.path;
      // A browser carries the login cookie; MCP, Telegram, the CLI and this watchdog do not.
      const browser = /(?:^|;\s*)griffin_session=/.test(c.req.header("cookie") || "") && !p.startsWith("/api/internal/");
      if (browser) {
        lastAt = now();
        if (p === "/api/stream") {
          open += 1;
          let closed = false;
          const close = () => {
            if (closed) return;
            closed = true;
            open = Math.max(0, open - 1);
            lastAt = now();
          };
          c.env?.outgoing?.once?.("close", close);
          c.req.raw.signal?.addEventListener?.("abort", close, { once: true });
        }
      }
      return next();
    },
    state: () => ({ lastAt, openPages: open }),
  };
}

// --- processes --------------------------------------------------------------------------------

/** Every process under a /proc folder: { pid, ppid, state, comm, cmd, ageSec, rssKb }. */
export function scanProcs(procDir = "/proc") {
  const uptime = Number(fs.readFileSync(path.join(procDir, "uptime"), "utf8").split(/\s+/)[0]) || 0;
  const hz = 100; // USER_HZ on every Linux we run on
  const out = [];
  for (const name of fs.readdirSync(procDir)) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(path.join(procDir, name, "stat"), "utf8");
      const close = stat.lastIndexOf(")");
      const comm = stat.slice(stat.indexOf("(") + 1, close);
      const f = stat.slice(close + 2).split(" ");
      const rss = /^VmRSS:\s+(\d+)/m.exec(fs.readFileSync(path.join(procDir, name, "status"), "utf8"));
      let cmd = "";
      try {
        cmd = fs.readFileSync(path.join(procDir, name, "cmdline"), "utf8").replace(/\0+/g, " ").trim().slice(0, 200);
      } catch {
        /* gone */
      }
      out.push({ pid: Number(name), ppid: Number(f[1]), state: f[0], comm, cmd: cmd || comm, ageSec: Math.max(0, Math.round(uptime - Number(f[19]) / hz)), rssKb: rss ? Number(rss[1]) : 0 });
    } catch {
      /* exited while we read it */
    }
  }
  return out;
}

/** Whether this process runs as a container's main program (PID 1 is an init like tini, not systemd). */
export function inContainer(procDir = "/proc") {
  try {
    return ["tini", "docker-init", "dumb-init", "catatonit"].includes(fs.readFileSync(path.join(procDir, "1", "comm"), "utf8").trim());
  } catch {
    return false;
  }
}

/**
 * What is left over: zombies, and orphans — in the app's container every process but PID 1 descends
 * from the app, so one whose parent is PID 1 lost its parent (a run's engine CLI, a browser or a tool
 * it started, after the run that owned it ended or crashed). `docker exec` sessions have parent 0 and
 * are never counted. Outside a container (host install) PID 1 is systemd and owns everything: nothing
 * is called an orphan there.
 */
export function leftovers(procs, { selfPid = process.pid, container = false, minAgeSec = 600 } = {}) {
  const zombies = procs.filter((p) => p.state === "Z");
  const orphans = container ? procs.filter((p) => p.ppid === 1 && p.pid !== 1 && p.pid !== selfPid && p.state !== "Z" && p.ageSec >= minAgeSec) : [];
  const mine = procs.filter((p) => p.pid !== 1 && p.pid !== selfPid);
  return { count: mine.length, rssKb: mine.reduce((a, p) => a + p.rssKb, 0), zombies, orphans };
}

/** SIGTERM each orphan, SIGKILL what is still there after `graceMs`. { killed, rssKb }. Re-checked right before each signal. */
export async function reap(procDir, opts, { kill = process.kill.bind(process), graceMs = 5000 } = {}) {
  const targets = leftovers(scanProcs(procDir), opts).orphans;
  for (const p of targets) {
    try {
      kill(p.pid, "SIGTERM");
    } catch {
      /* gone */
    }
  }
  if (targets.length && graceMs) await new Promise((r) => setTimeout(r, graceMs));
  const still = new Set(leftovers(scanProcs(procDir), { ...opts, minAgeSec: 0 }).orphans.map((p) => p.pid));
  for (const p of targets) {
    if (!still.has(p.pid)) continue;
    try {
      kill(p.pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
  return { killed: targets.length, rssKb: targets.reduce((a, p) => a + p.rssKb, 0), pids: targets.map((p) => ({ pid: p.pid, comm: p.comm, ageSec: p.ageSec })) };
}

const sameKey = (given, key) => {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(String(key || ""));
  return Boolean(key) && a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * GET  /api/internal/watchdog          what the sidecar shows and decides on
 * POST /api/internal/watchdog/resume   continue chats a restart cut that are still waiting after minAgeSec
 * POST /api/internal/watchdog/reap     end orphans older than minAgeSec
 * Registered before the login middleware; the bearer is watchdog.key.
 */
export function registerWatchdog(app, { key, runner, store, activity, updates = null, procDir = "/proc", container = inContainer(procDir), log = console }) {
  const guard = async (c, next) => {
    const header = c.req.header("authorization") || "";
    if (!header.startsWith("Bearer ") || !sameKey(header.slice(7).trim(), key())) return c.json({ error: "unauthorized" }, 401);
    return next();
  };
  app.use("/api/internal/watchdog", guard);
  app.use("/api/internal/watchdog/*", guard);

  app.get("/api/internal/watchdog", (c) => {
    const now = Date.now();
    let procs = { count: 0, rssKb: 0, zombies: [], orphans: [] };
    try {
      procs = leftovers(scanProcs(procDir), { container, minAgeSec: 0 });
    } catch (error) {
      log.warn?.(`[watchdog] /proc: ${error?.message || error}`);
    }
    const active = new Set(runner.activeChatIds?.() || []);
    const staleRuns = (store.runningRuns?.() || []).filter((r) => !active.has(r.chat_id)).length;
    const u = updates?.state?.() || null;
    return c.json({
      at: now,
      workingRuns: runner.workingCount?.() ?? runner.activeCount(),
      activeRuns: runner.activeCount(),
      web: activity.state(),
      interrupted: (runner.interrupted?.() || []).map((i) => ({ chatId: i.chatId, cont: i.cont, ageSec: Math.round((now - i.since) / 1000), title: String(store.getChat(i.chatId)?.title || "").slice(0, 80) })),
      staleRuns,
      container,
      procs: {
        count: procs.count,
        rssKb: procs.rssKb,
        zombies: procs.zombies.map(({ pid, ppid, comm, ageSec }) => ({ pid, ppid, comm, ageSec })),
        orphans: procs.orphans.map(({ pid, comm, ageSec, rssKb }) => ({ pid, comm, ageSec, rssKb })),
      },
      update: u ? { available: u.available?.commit || null, requested: u.requested || null, manual: Boolean(u.manual) } : null,
    });
  });

  app.post("/api/internal/watchdog/resume", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const minAgeMs = Math.max(60, Number(body?.minAgeSec) || 600) * 1000;
    const out = typeof runner.resumeStale === "function" ? await runner.resumeStale(minAgeMs) : [];
    if (out.length) log.info?.(`[watchdog] resumed ${out.filter((x) => x.resumed).length} of ${out.length} chat(s) a restart left waiting`);
    return c.json({ resumed: out.filter((x) => x.resumed).map((x) => x.chatId), skipped: out.filter((x) => !x.resumed).map((x) => x.chatId) });
  });

  app.post("/api/internal/watchdog/reap", async (c) => {
    if (!container) return c.json({ killed: 0, rssKb: 0, pids: [], note: "not in a container: nothing is called an orphan" });
    const body = await c.req.json().catch(() => ({}));
    const out = await reap(procDir, { container, minAgeSec: Math.max(60, Number(body?.minAgeSec) || 600) });
    if (out.killed) log.info?.(`[watchdog] ended ${out.killed} orphan process(es), ${Math.round(out.rssKb / 1024)} MB: ${out.pids.map((p) => p.comm).join(", ")}`);
    return c.json(out);
  });
}
