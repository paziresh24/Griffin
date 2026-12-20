import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { seedPackAgents } from "../src/agents/import.mjs";

test("a CDN agent joins once its tool pack is on, and a deleted one stays deleted", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-agents-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  try {
    assert.deepEqual(seedPackAgents(store, ["dns_lookup", "http_check"], { off: false }), []);
    assert.deepEqual(seedPackAgents(store, null, { off: false }), []);
    assert.deepEqual(seedPackAgents(store, ["arvan_domains", "dns_lookup"], { off: false }), ["arvan-ban"]);
    const arvan = store.getAgentProfile("arvan-ban");
    assert.ok(arvan.tools.includes("arvan_cache_purge"));
    assert.ok(arvan.meta.callers.griffin.tools.includes("arvan_domains"));
    assert.equal(store.getAgentProfile("nsin-ban"), null);
    assert.deepEqual(seedPackAgents(store, ["arvan_domains", "nsin_domains"], { off: false }), ["nsin-ban"]);
    store.deleteAgentProfile("arvan-ban");
    assert.deepEqual(seedPackAgents(store, ["arvan_domains"], { off: false }), []);
    assert.deepEqual(seedPackAgents(store, ["arvan_domains"], { off: true }), []);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
