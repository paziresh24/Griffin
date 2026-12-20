import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// Shared rig for host-update-*.test.mjs (split in four so CI shards run them side by side):
// deploy/host/griffin-update, run for real against a throwaway git repo, a stand-in systemctl and a
// tiny server that answers /healthz from whichever tree `current` points at.

export const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../deploy/host/griffin-update");

// The "Griffin" each commit ships: answers /healthz with its version and the activeRuns the test sets.
export const GOOD = `import http from "node:http"; import fs from "node:fs";
fs.appendFileSync(process.env.GRIFFIN_DATA + "/griffin.sqlite", "boot " + process.env.GRIFFIN_VERSION + "\\n");
http.createServer((q, s) => { let n = 0; try { n = Number(fs.readFileSync(process.env.ACTIVE_FILE, "utf8")) || 0; } catch {}
  s.setHeader("content-type", "application/json");
  s.end(JSON.stringify({ ok: true, version: process.env.GRIFFIN_VERSION, activeRuns: n, workingRuns: n })); })
  .listen(Number(process.env.PORT), process.env.HOST);
`;
// A broken release: it migrates (writes) the database, then crashes.
export const BAD = `import fs from "node:fs";
fs.writeFileSync(process.env.GRIFFIN_DATA + "/griffin.sqlite", "migrated by a broken release\\n");
fs.writeFileSync(process.env.GRIFFIN_DATA + "/griffin.sqlite-wal", "frames of the broken release\\n");
process.exit(1);
`;

export const FAKE_SYSTEMCTL = `#!/bin/bash
# Stand-in for systemctl: one "unit" whose WorkingDirectory is $FAKE_WD.
pidf=$FAKE_STATE/pid
pid() { [ -f "$pidf" ] && kill -0 "$(cat "$pidf")" 2>/dev/null && cat "$pidf" || echo 0; }
case "$1" in
  show)
    case "$3" in MainPID) pid;; WorkingDirectory) echo "$FAKE_WD";; esac;;
  start)
    [ "$(pid)" != 0 ] && exit 0
    ( cd "\${FAKE_START_DIR:-$FAKE_WD}" || exit 1
      set -a; . "$GRIFFIN_ENV"; [ -f "$GRIFFIN_HOME_DIR/version.env" ] && . "$GRIFFIN_HOME_DIR/version.env"; set +a
      exec node apps/server/src/index.mjs >>"$FAKE_STATE/server.log" 2>&1 ) &
    echo $! >"$pidf";;
  stop)
    [ -f "$FAKE_STATE/stop-hang" ] && { rm -f "$FAKE_STATE/stop-hang"; sleep 3; }
    p=$(pid); [ "$p" = 0 ] && exit 0
    kill "$p"; for _ in $(seq 50); do kill -0 "$p" 2>/dev/null || break; sleep 0.1; done; rm -f "$pidf";;
esac
`;

export const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

export async function rig() {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-update-"));
  const d = (...p) => path.join(t, ...p);
  for (const x of ["src", "home", "data", "state", "bin"]) fs.mkdirSync(d(x));
  const port = await freePort();
  fs.writeFileSync(d("home", "griffin.env"), `HOST=127.0.0.1\nPORT=${port}\nGRIFFIN_DATA=${d("data")}\nACTIVE_FILE=${d("state", "active")}\n`);
  fs.writeFileSync(d("bin", "systemctl"), FAKE_SYSTEMCTL, { mode: 0o755 });
  const git = (...a) => execFileSync("git", ["-C", d("src"), ...a], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  const commit = (body, msg) => {
    fs.mkdirSync(d("src", "apps/server/src"), { recursive: true });
    fs.writeFileSync(d("src", "apps/server/src/index.mjs"), body);
    fs.writeFileSync(d("src", "release.txt"), msg);
    git("add", "-A");
    git("commit", "-q", "-m", msg);
    return git("rev-parse", "HEAD");
  };
  const env = {
    ...process.env,
    GRIFFIN_ROOT: d("root"),
    GRIFFIN_HOME_DIR: d("home"),
    GRIFFIN_ENV: d("home", "griffin.env"),
    GRIFFIN_UPDATE_REMOTE: d("src"),
    GRIFFIN_UPDATE_BRANCH: "main",
    GRIFFIN_UNIT: "griffin-test",
    GRIFFIN_SYSTEMCTL: d("bin", "systemctl"),
    GRIFFIN_UPDATE_BUILD: "echo built > built.txt",
    GRIFFIN_UPDATE_HEALTH_WAIT: "8",
    GRIFFIN_UPDATE_POLL: "1",
    GRIFFIN_UPDATE_SETTLE: "0",
    GRIFFIN_UPDATE_WAIT_IDLE: "60",
    FAKE_WD: d("root", "current"),
    FAKE_STATE: d("state"),
  };
  delete env.GRIFFIN_AUTO_UPDATE;
  const run = (args = [], extra = {}) => {
    const r = spawnSync("bash", [SCRIPT, ...args], { env: { ...env, ...extra }, encoding: "utf8", timeout: 60_000 });
    return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
  };
  const health = async () => (await fetch(`http://127.0.0.1:${port}/healthz`)).json();
  const current = () => fs.readlinkSync(d("root", "current"));
  const versions = () => fs.readdirSync(d("root", "versions")).filter((v) => !v.startsWith("."));
  const status = () => JSON.parse(fs.readFileSync(d("root", "update-status.json"), "utf8"));
  const stop = () => spawnSync(d("bin", "systemctl"), ["stop", "griffin-test"], { env });
  return { t, d, commit, run, health, current, versions, status, stop, env };
}

