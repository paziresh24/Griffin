import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createAcpProvider, limitErrorWithReset, removeAcpState, stopConnection } from "../src/providers/acp-core.mjs";
import { PROVIDER_OPENAI, SECURITY_TRUSTED } from "../src/providers/ids.mjs";

// The model picker of an ACP agent with no static list (Kimi Code): the agent offers its models in the
// session/new answer as configOptions[category=model], and the core must read them from there.
const fake = fileURLToPath(new URL("./fixtures/fake-acp-models.js", import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-models-test-"));
// The fake's switches ride on the spawn: the engine env keeps only the machine's part (isolation.mjs engineEnv).
const spawnWith = (knobs) => (_bin, args, opts) => spawn(process.execPath, [fake, ...args], { ...opts, env: { ...opts.env, ...knobs } });
const spawnImpl = spawnWith({  });
const env = { ...process.env, GRIFFIN_DATA: dataDir };
const ids = [];
after(() => {
  for (const id of ids) stopConnection("fake", id);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const flavor = (over = {}) => ({
  key: "fake",
  label: "Fake",
  plan: "fake",
  mode: "fake-acp",
  stateDir: "acp-state",
  binary: { env: "FAKE_BIN", name: "fake", fallbacks: [] },
  args: () => [],
  models: [],
  defaultModel: "",
  ...over,
});

describe("acp-core model list", () => {
  it("lists the models on the first ask, before any chat: it opens one session to read them", async () => {
    // The Engines page asks for the list on its own, so an empty answer there means an empty picker in every
    // chat (owner 2026-12-03: Kimi's models never loaded).
    const id = "openai-m1";
    ids.push(id);
    const p = createAcpProvider(flavor(), { id, binary: fake, dataDir, spawnImpl, env, securityProfile: SECURITY_TRUSTED });
    const models = await p.listModels();
    assert.deepEqual(models.map((m) => m.id), ["kimi-k3.1-pro", "kimi-k3"]);
    assert.equal(models[0].name, "Kimi K3.1 Pro");
    assert.equal(models[0].provider, PROVIDER_OPENAI);
  });

  it("removing the account drops its state folder, so a new account with that id is not already signed in", async () => {
    // The folder holds the agent's HOME, sign-in included (owner 2026-12-03: an account made after deleting
    // the old ones came back «signed in» with no login step).
    const id = "openai-m2";
    const p = createAcpProvider(flavor(), { id, binary: fake, dataDir, spawnImpl, env });
    await p.listModels(); // opens a session, which writes the account's state
    const root = path.join(dataDir, "acp-state", id);
    assert.ok(fs.existsSync(root), "the account's state exists after a session");
    removeAcpState(flavor(), id, env);
    assert.equal(fs.existsSync(root), false, "removing the account deletes it");
  });

  it("an agent that needs a sign-in gives an empty list, not an error", async () => {
    const id = "openai-m3";
    ids.push(id);
    const p = createAcpProvider(flavor(), {
      id,
      binary: fake,
      dataDir,
      spawnImpl: spawnWith({ FAKE_ACP_AUTH_REQUIRED: "1" }),
      env,
    });
    assert.deepEqual(await p.listModels(), []);
  });

  it("a flavor's static list still wins over what the agent offers", async () => {
    const id = "openai-m2";
    ids.push(id);
    const p = createAcpProvider(flavor({ models: [{ id: "fixed", name: "Fixed" }] }), { id, binary: fake, dataDir, spawnImpl, env });
    const run = await p.create({ cwd: dataDir }).send("hi");
    await run.wait();
    assert.deepEqual((await p.listModels()).map((m) => m.id), ["fixed"]);
  });
});

describe("ACP plan-limit errors carry their own reset time", () => {
  it("parses a relative reset from the error text", () => {
    const now = Date.now();
    const out = limitErrorWithReset({ code: "plan_limit", message: "rate limited; resets in 25m" });
    assert.ok(out.resetsAt >= now + 24 * 60_000 && out.resetsAt <= now + 26 * 60_000, "25m from now");
  });

  it("keeps an explicit resetsAt and leaves other errors untouched", () => {
    const at = Date.now() + 5 * 60_000;
    assert.equal(limitErrorWithReset({ code: "plan_limit", message: "resets in 2h", resetsAt: at }).resetsAt, at);
    const plain = { code: "auth", message: "resets in 25m" };
    assert.equal(limitErrorWithReset(plain), plain);
  });
});
