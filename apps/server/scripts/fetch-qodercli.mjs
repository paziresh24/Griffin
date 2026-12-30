// Image build: run the Qoder SDK's own postinstall (it downloads qodercli from download.qoder.com, 60s per
// try) until it succeeds.   EGRESS_PROXY=http://… node fetch-qodercli.mjs [tries]
// npm ci runs with QODER_SKIP_DOWNLOAD=1 (Dockerfile): from the CI runner that host stalls for hours at a
// time (2026-12-05: every test job and the app build of an evening), and one missed download must not take
// the whole install down with it. Unlike rtk/codex this one is not best effort — the Qoder engine has
// nothing to run without its program — so the build fails after the last try.
// With EGRESS_PROXY the first tries go through the cluster's egress proxy (Node 24 routes http(s).request
// through HTTPS_PROXY under NODE_USE_ENV_PROXY); the last one goes direct, for a runner whose own egress
// is fine and the proxy is not.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The SDK is a dependency of apps/server; hoisted or nested, this finds its folder. */
export function sdkRoot(cwd = process.cwd(), resolve = createRequire(path.join(cwd, "apps/server/package.json")).resolve) {
  let dir = path.dirname(resolve("@qoder-ai/qoder-agent-sdk"));
  for (;;) {
    if (fs.existsSync(path.join(dir, "scripts", "postinstall.cjs"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) throw new Error("cannot find @qoder-ai/qoder-agent-sdk scripts/postinstall.cjs");
    dir = up;
  }
}

/** What the postinstall sees on try `attempt` of `tries`: through the proxy while it is given, direct last. */
export function attemptEnv(base, { attempt, tries, proxy }) {
  const env = { ...base, QODER_SKIP_DOWNLOAD: "", NODE_USE_ENV_PROXY: "", HTTPS_PROXY: "", HTTP_PROXY: "", NO_PROXY: "" };
  if (proxy && attempt < tries) {
    Object.assign(env, { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: "localhost,127.0.0.1,.svc,.local,.internal" });
  }
  return env;
}

export async function fetchQodercli({ root, tries = 3, proxy = "", env = process.env, spawn = spawnSync, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log = console.log }) {
  const script = path.join(root, "scripts", "postinstall.cjs");
  for (let attempt = 1; ; attempt++) {
    const viaProxy = Boolean(proxy) && attempt < tries;
    const run = spawn(process.execPath, [script], { cwd: root, stdio: "inherit", env: attemptEnv(env, { attempt, tries, proxy }) });
    if (run.status === 0) return { ok: true, attempts: attempt };
    if (attempt >= tries) {
      log(`qodercli not installed: the Qoder SDK's postinstall failed ${tries} times (last exit ${run.status})`);
      return { ok: false, attempts: attempt };
    }
    log(`qodercli: the Qoder SDK's postinstall failed (exit ${run.status}, ${viaProxy ? "through the egress proxy" : "direct"}); try ${attempt + 1} of ${tries} in 15s`);
    await pause(15_000);
  }
}

// The SDK's downloaded runtime: dist/_worker (qodercli) and dist/_bundled when there is one.
const RUNTIME_DIRS = ["_worker", "_bundled"];
const versionOf = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version || null;
  } catch {
    return null;
  }
};

/**
 * When download.qoder.com cannot be reached from the build host, the runtime the previous app image
 * already has is the same bytes for the same SDK version (2026-12-30: that host was unreachable from
 * the CI runner for hours and every app build failed, so no install could update). `previous` is that
 * image's root, bind-mounted into the build step; only an identical SDK version is reused.
 */
export function reusePrevious({ root, previous, log = (line) => console.error(line) }) {
  if (!previous) return false;
  const prevRoot = ["app", "src"].map((dir) => path.join(previous, dir, "node_modules/@qoder-ai/qoder-agent-sdk")).find((dir) => fs.existsSync(dir));
  const want = versionOf(root);
  const have = prevRoot ? versionOf(prevRoot) : null;
  if (!prevRoot || !want || have !== want) {
    log(`qodercli: the previous image has no Qoder SDK ${want || "?"} to reuse (found ${have || "none"})`);
    return false;
  }
  if (!fs.existsSync(path.join(prevRoot, "dist", "_worker", "runtime-info.json"))) {
    log("qodercli: the previous image has the SDK but no downloaded runtime to reuse");
    return false;
  }
  for (const dir of RUNTIME_DIRS) {
    const from = path.join(prevRoot, "dist", dir);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(root, "dist", dir), { recursive: true, force: true });
  }
  log(`qodercli: download.qoder.com unreachable; reused the runtime of Qoder SDK ${want} from the previous app image`);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = sdkRoot();
  const result = await fetchQodercli({ root, tries: Number(process.argv[2]) || 3, proxy: process.env.EGRESS_PROXY || "" });
  if (!result.ok && !reusePrevious({ root, previous: process.env.QODER_PREVIOUS || "" })) process.exit(1);
}
