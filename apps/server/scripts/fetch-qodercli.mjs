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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await fetchQodercli({ root: sdkRoot(), tries: Number(process.argv[2]) || 3, proxy: process.env.EGRESS_PROXY || "" });
  if (!result.ok) process.exit(1);
}
