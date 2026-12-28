import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { refreshKimiCatalog } from "../src/providers/kimi-catalog.mjs";

test("one current Kimi catalog adds the model to both compatible account homes", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kimi-catalog-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const accounts = ["primary", "second", "other"].map((id) => ({ id, home: path.join(root, id) }));
  const config = 'default_model = "kimi-code/old"\n\n[providers."managed:kimi-code"]\nbase_url = "https://api.kimi.com/coding/v1"\n\n[models."kimi-code/old"]\nmodel = "old"\n';
  for (const { id, home } of accounts) {
    const dir = path.join(home, ".kimi-code");
    await fs.mkdir(path.join(dir, "credentials"), { recursive: true });
    await fs.writeFile(path.join(dir, "config.toml"), id === "other" ? config.replace("kimi.com", "kimi.ai") : config);
    await fs.writeFile(path.join(dir, "credentials", "kimi-code.json"), JSON.stringify({ access_token: "fixture", expires_at: 300 }));
  }
  let requests = 0;
  const result = await refreshKimiCatalog(accounts, {
    now: 0,
    fetchImpl: async (url, opts) => {
      requests++;
      assert.equal(url, "https://api.kimi.com/coding/v1/models");
      assert.equal(opts.redirect, "error");
      return Response.json({ data: [{ id: "k3.2-flash", display_name: "K3.2 Flash", limit: { context: 128000 }, reasoning: { type: "only", effort: { valid: ["low", "high", "max"], default: "high" } } }] });
    },
  });
  assert.equal(requests, 1);
  assert.equal(result.models[0].defaultEffort, "high");
  assert.deepEqual(result.synced, ["primary", "second"]);
  assert.deepEqual(result.models.map(({ id }) => id), ["kimi-code/k3.2-flash"]);
  for (const { id, home } of accounts) {
    const text = await fs.readFile(path.join(home, ".kimi-code", "config.toml"), "utf8");
    assert.match(text, /^default_model = "kimi-code\/old"/);
    if (id === "other") assert.doesNotMatch(text, /k3\.2-flash/);
    else assert.match(text, /\[models\."kimi-code\/k3\.2-flash"\][\s\S]*max_context_size = 128000/);
  }
  await assert.rejects(() => refreshKimiCatalog(accounts, { now: 400_000, fetchImpl: () => assert.fail() }), /No current managed Kimi grant/);
});
