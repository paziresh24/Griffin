import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attemptEnv, fetchQodercli, sdkRoot } from "../scripts/fetch-qodercli.mjs";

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
