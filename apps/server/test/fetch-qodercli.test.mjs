import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attemptEnv, fetchQodercli, reusePrevious, sdkRoot } from "../scripts/fetch-qodercli.mjs";

// A fake SDK folder next to a fake apps/server/package.json, as the deps stage has it.
function tree() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-qodercli-"));
  fs.mkdirSync(path.join(cwd, "apps/server"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "apps/server/package.json"), '{"name":"server"}');
  const root = path.join(cwd, "node_modules/@qoder-ai/qoder-agent-sdk");
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "@qoder-ai/qoder-agent-sdk", main: "index.js" }));
  fs.writeFileSync(path.join(root, "index.js"), "module.exports = {};");
  fs.writeFileSync(path.join(root, "scripts/postinstall.cjs"), "");
  return { cwd, root };
}

test("the SDK folder is found from apps/server's dependencies, hoisted or not", () => {
  const { cwd, root } = tree();
  assert.equal(sdkRoot(cwd), root);
  fs.rmSync(cwd, { recursive: true, force: true });
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-qodercli-"));
  assert.throws(() => sdkRoot(bare), /qoder-agent-sdk/);
  fs.rmSync(bare, { recursive: true, force: true });
});

test("with an egress proxy every try but the last goes through it; the download is never skipped", () => {
  const base = { PATH: "/bin", QODER_SKIP_DOWNLOAD: "1" };
  const first = attemptEnv(base, { attempt: 1, tries: 3, proxy: "http://proxy.example.internal:7890" });
  assert.equal(first.NODE_USE_ENV_PROXY, "1");
  assert.equal(first.HTTPS_PROXY, "http://proxy.example.internal:7890");
  assert.equal(first.QODER_SKIP_DOWNLOAD, "");
  const last = attemptEnv(base, { attempt: 3, tries: 3, proxy: "http://proxy.example.internal:7890" });
  assert.equal(last.NODE_USE_ENV_PROXY, "");
  assert.equal(last.HTTPS_PROXY, "");
  const direct = attemptEnv(base, { attempt: 1, tries: 3, proxy: "" });
  assert.equal(direct.NODE_USE_ENV_PROXY, "");
  assert.equal(direct.HTTPS_PROXY, "");
  assert.equal(base.QODER_SKIP_DOWNLOAD, "1", "the caller's environment is left alone");
});

test("the postinstall is rerun until it succeeds, and the build is failed after the last try", async () => {
  const { cwd, root } = tree();
  const seen = [];
  const spawn = (_node, _args, { env }) => {
    seen.push(env.HTTPS_PROXY ? "proxy" : "direct");
    return { status: seen.length >= 3 ? 0 : 1 };
  };
  const ok = await fetchQodercli({ root, tries: 3, proxy: "http://proxy:1", env: { PATH: "/bin" }, spawn, pause: async () => {}, log: () => {} });
  assert.deepEqual(ok, { ok: true, attempts: 3 });
  assert.deepEqual(seen, ["proxy", "proxy", "direct"]);
  seen.length = 0;
  const failed = await fetchQodercli({ root, tries: 2, proxy: "http://proxy:1", env: { PATH: "/bin" }, spawn: () => ({ status: 1 }), pause: async () => {}, log: () => {} });
  assert.deepEqual(failed, { ok: false, attempts: 2 });
  fs.rmSync(cwd, { recursive: true, force: true });
});

// download.qoder.com unreachable from the build host for hours (2026-12-30): the previous app image's
// runtime is reused, only for the very same SDK version.
test("an unreachable download reuses the previous image's runtime of the same SDK version, and nothing else", () => {
  const sdk = (dir, version, runtime) => {
    fs.mkdirSync(path.join(dir, "dist", "_worker"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "@qoder-ai/qoder-agent-sdk", version }));
    if (runtime) {
      fs.writeFileSync(path.join(dir, "dist", "_worker", "runtime-info.json"), "{}");
      fs.writeFileSync(path.join(dir, "dist", "_worker", "qoder-worker-runtime.obf.mjs"), runtime);
    }
  };
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "qoder-prev-"));
  const root = path.join(base, "build/node_modules/@qoder-ai/qoder-agent-sdk");
  sdk(root, "1.0.61", null);
  const previous = path.join(base, "prev");
  sdk(path.join(previous, "app/node_modules/@qoder-ai/qoder-agent-sdk"), "1.0.61", "the runtime");
  const lines = [];
  assert.equal(reusePrevious({ root, previous, log: (l) => lines.push(l) }), true);
  assert.equal(fs.readFileSync(path.join(root, "dist/_worker/qoder-worker-runtime.obf.mjs"), "utf8"), "the runtime");
  assert.match(lines.at(-1), /reused the runtime of Qoder SDK 1\.0\.61/);

  const other = path.join(base, "other");
  sdk(path.join(other, "app/node_modules/@qoder-ai/qoder-agent-sdk"), "1.0.60", "older runtime");
  assert.equal(reusePrevious({ root, previous: other, log: () => {} }), false, "another SDK version is never reused");
  const empty = path.join(base, "empty");
  sdk(path.join(empty, "app/node_modules/@qoder-ai/qoder-agent-sdk"), "1.0.61", null);
  assert.equal(reusePrevious({ root, previous: empty, log: () => {} }), false, "an SDK without its runtime is not a runtime");
  assert.equal(reusePrevious({ root, previous: path.join(base, "nothing"), log: () => {} }), false);
  assert.equal(reusePrevious({ root, previous: "", log: () => {} }), false);
  fs.rmSync(base, { recursive: true, force: true });
});
