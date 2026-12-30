import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createBrokerServer } from "../src/server.mjs";
import { createAudit, createUsage } from "../src/usage.mjs";

const vaultOf = (items) => ({ async item(slug) { if (!(slug in items)) throw new Error(`secret ${slug} is not set`); return items[slug]; } });

test("a value the vault served never leaves in a result or an error, even when the client cached it", async () => {
  const usage = createUsage();
  const vault = usage.watch(vaultOf({ gitlab__token: "glpat-verysecret-123", kube__token: JSON.stringify({ type: "authentik-basic", username: "bot", app_password: "hunter2hunter2" }) }));
  const first = await usage.track(async () => `curl -H 'PRIVATE-TOKEN: ${await vault.item("gitlab__token")}' -> 401`);
  assert.deepEqual(first.items, ["gitlab__token"]);
  assert.equal(usage.scrub(first.result), "curl -H 'PRIVATE-TOKEN: ***' -> 401");
  await vault.item("kube__token");
  // A later call that read nothing (a cached client) still has the values masked, nested too.
  const later = await usage.track(async () => ({ out: ["user bot pass hunter2hunter2", { t: "glpat-verysecret-123" }] }));
  assert.deepEqual(later.items, []);
  assert.deepEqual(usage.scrub(later.result), { out: ["user bot pass ***", { t: "***" }] });
  const failed = await usage.track(async () => { throw new Error(`refused for ${await vault.item("gitlab__token")}`); });
  assert.equal(usage.scrub(failed.error.message), "refused for ***");
  assert.equal(usage.scrub("bot"), "bot", "short and non-secret JSON fields stay");
});

test("broker: every tool call is audited with the items it read, and its result is masked", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  const usage = createUsage();
  const vault = usage.watch(vaultOf({ "nsin__api-key": "nsin_abcdefghijk" }));
  const tools = {
    nsin_echo: { description: "", inputSchema: {}, execute: async () => ({ key: await vault.item("nsin__api-key"), ok: true }) },
    plain: { description: "", inputSchema: {}, execute: async () => ({ ok: true }) },
  };
  const audit = createAudit({ dir });
  const socketPath = path.join(dir, "b.sock");
  const server = createBrokerServer({ tools, usage, audit, log: {} });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  const call = (method, url, body) => new Promise((resolve, reject) => {
    const req = http.request({ socketPath, method, path: url, headers: { "content-type": "application/json" } }, (res) => {
      let s = "";
      res.on("data", (d) => (s += d)).on("end", () => resolve(JSON.parse(s)));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  try {
    assert.deepEqual((await call("POST", "/tools/nsin_echo", {})).result, { key: "***", ok: true });
    await call("POST", "/tools/plain", {});
    const { calls } = await call("GET", "/audit");
    assert.deepEqual(calls.map((c) => [c.tool, c.items, c.ok]), [["plain", [], true], ["nsin_echo", ["nsin__api-key"], true]]);
    assert.deepEqual((await call("GET", "/audit?item=nsin__api-key")).calls.map((c) => c.tool), ["nsin_echo"]);
    assert.ok(!fs.readFileSync(path.join(dir, "audit.jsonl"), "utf8").includes("nsin_abcdefghijk"), "no value in the audit file");
  } finally {
    server.close();
  }
});
