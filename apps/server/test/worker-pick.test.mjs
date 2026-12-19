import test from "node:test";
import assert from "node:assert/strict";
import { modelTier, parseWorkerList, pickWorker, orchestratorOn, tierOf, workerList } from "../src/worker-pick.mjs";
import { HELPER_MODELS } from "../src/helper-engine.mjs";

const claude = (id) => ({ id, family: "claude" });
const zai = (id) => ({ id, family: "zai" });
const deepseek = (id) => ({ id, family: "deepseek" });

test("a Claude orchestrator gets Haiku on low effort, on its own account", () => {
  const pick = pickWorker({ parent: { provider: "claude-2", model: "sonnet" }, engines: [claude("claude-2"), claude("claude-3")] });
  assert.deepEqual(pick, { provider: "claude-2", model: "haiku", effort: "low", via: "same-family-light" });
  assert.equal(HELPER_MODELS.claude.worker, "haiku");
});

test("when its own account cannot answer, another account of the same family takes the worker", () => {
  const pick = pickWorker({ parent: { provider: "claude-2", model: "sonnet" }, engines: [claude("claude-3")] });
  assert.equal(pick.via, "same-model-low", "its own account is not in the usable list, so its family is unknown: falls through");
  const known = pickWorker({ parent: { provider: "claude-2", model: "sonnet" }, engines: [claude("claude-2")] });
  assert.equal(known.provider, "claude-2");
});

test("a GLM (Z.ai) orchestrator gets glm-5.3-flash", () => {
  const pick = pickWorker({ parent: { provider: "claude-zai2", model: "glm-5.4" }, engines: [zai("claude-zai2")] });
  assert.deepEqual(pick, { provider: "claude-zai2", model: "glm-5.3-flash", effort: "low", via: "same-family-light" });
});

test("a family with no light model uses the owner's list, only where that account works now", () => {
  const list = parseWorkerList("openai-2:deepseek-v4.1-flash-1017, openai-9:other");
  const pick = pickWorker({ parent: { provider: "openai-xingchi", model: "gpt-6.1-sol" }, engines: [{ id: "openai-xingchi", family: "openai" }, deepseek("openai-2")], list });
  assert.deepEqual(pick, { provider: "openai-2", model: "deepseek-v4.1-flash-1017", effort: "low", via: "owner-list" });
  const down = pickWorker({ parent: { provider: "openai-xingchi", model: "gpt-6.1-sol" }, engines: [{ id: "openai-xingchi", family: "openai" }], list });
  assert.equal(down.via, "same-model-low", "the listed account is not usable: no silent move");
});

test("with no light model and no list the orchestrator's own model runs on low effort", () => {
  const pick = pickWorker({ parent: { provider: "openai-xingchi", model: "gpt-6.1-sol" }, engines: [{ id: "openai-xingchi", family: "openai" }] });
  assert.deepEqual(pick, { provider: "openai-xingchi", model: "gpt-6.1-sol", effort: "low", via: "same-model-low" });
});

test("a worker is never a heavy model: an Opus orchestrator's worker takes Haiku, or the account default", () => {
  const light = pickWorker({ parent: { provider: "claude-2", model: "opus" }, engines: [claude("claude-2")] });
  assert.equal(light.model, "haiku");
  const none = pickWorker({ parent: { provider: "x", model: "opus" }, engines: [] });
  assert.equal(none.model, null, "no light model, heavy parent: not copied");
  assert.equal(none.effort, "low");
  const heavyList = pickWorker({ parent: { provider: "x", model: "gpt" }, engines: [{ id: "y", family: "q" }], list: [{ provider: "y", model: "claude-opus-5" }] });
  assert.equal(heavyList.via, "same-model-low", "a heavy model in the owner's list is skipped");
});

test("an orchestrator already on the light model does not 'change' to it", () => {
  const pick = pickWorker({ parent: { provider: "claude-2", model: "haiku" }, engines: [claude("claude-2")] });
  assert.equal(pick.via, "same-model-low");
  assert.equal(pick.model, "haiku");
});

test("parseWorkerList reads account:model entries and ignores the rest", () => {
  assert.deepEqual(parseWorkerList("a:b,c:d:free\n e:f "), [{ provider: "a", model: "b" }, { provider: "c", model: "d:free" }, { provider: "e", model: "f" }]);
  assert.deepEqual(parseWorkerList("nocolon, :x, y:"), []);
  assert.deepEqual(parseWorkerList(""), []);
  assert.deepEqual(parseWorkerList(undefined), []);
});

test("orchestrator mode and the worker list come from GRIFFIN_ORCHESTRATOR and GRIFFIN_WORKER_MODELS, on by default", (t) => {
  const prev = { o: process.env.GRIFFIN_ORCHESTRATOR, w: process.env.GRIFFIN_WORKER_MODELS };
  t.after(() => {
    for (const [k, v] of [["GRIFFIN_ORCHESTRATOR", prev.o], ["GRIFFIN_WORKER_MODELS", prev.w]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  delete process.env.GRIFFIN_ORCHESTRATOR;
  delete process.env.GRIFFIN_WORKER_MODELS;
  assert.equal(orchestratorOn(), true);
  assert.deepEqual(workerList(), []);
  process.env.GRIFFIN_ORCHESTRATOR = "off";
  assert.equal(orchestratorOn(), false);
  process.env.GRIFFIN_ORCHESTRATOR = "on";
  process.env.GRIFFIN_WORKER_MODELS = "openai-2:deepseek-v4.1-flash-1017";
  assert.equal(orchestratorOn(), true);
  assert.equal(workerList().length, 1);
});

test("modelTier reads cheap/strong/mid from the name; MiniMax is not a 'mini'", () => {
  for (const m of ["haiku", "gemini-3-flash", "gpt-5-mini", "glm-5.3-flash", "o4-mini", "codex-mini-latest", "openai-codex:gpt-5.1-codex-mini", "llama-3-8b"]) assert.equal(modelTier(m), "cheap", m);
  for (const m of ["sonnet", "opus", "gemini-3-pro", "gpt-5.1-codex", "kimi-k2", "glm-5.4"]) assert.equal(modelTier(m), "strong", m);
  for (const m of ["MiniMax-M2", "big-pickle", "", "auto"]) assert.notEqual(modelTier(m), "cheap", m);
  assert.equal(tierOf("STRONG"), "strong");
  assert.equal(tierOf("whatever"), "auto");
});

test("a plan account (Codex, Gemini) gives a cheap worker its own flash/mini model; isolated or auto:false accounts are never picked", () => {
  const codex = { id: "openai-codex", family: "codex", models: ["gpt-5.1-codex", "gpt-5.1-codex-mini"] };
  const agy = { id: "openai-agy", family: "antigravity", models: ["gemini-3-pro", "gemini-3-flash"] };
  const own = pickWorker({ parent: { provider: "openai-codex", model: "gpt-5.1-codex" }, engines: [codex, agy] });
  assert.deepEqual(own, { provider: "openai-codex", model: "gpt-5.1-codex-mini", effort: "low", via: "same-account-cheap" });
  const other = pickWorker({ parent: { provider: "openai-x", model: "gpt-6.1-sol" }, engines: [{ id: "openai-x", family: "openai" }, agy] });
  assert.deepEqual(other, { provider: "openai-agy", model: "gemini-3-flash", effort: "low", via: "cheap-other" });
  const free = { id: "openai-kilo", family: "openai", models: ["free-flash"], isolated: true };
  const manual = { ...agy, id: "openai-agy2", auto: false };
  const none = pickWorker({ parent: { provider: "openai-x", model: "gpt-6.1-sol" }, engines: [{ id: "openai-x", family: "openai" }, free, manual] });
  assert.equal(none.via, "same-model-low", "the owner's data never goes to a free gateway or an account he took out of the switch");
});

test("tier strong keeps a non-cheap parent model (medium effort) or finds a strong non-heavy one; never a heavy model", () => {
  const claude2 = { id: "claude-2", family: "claude", models: ["haiku", "sonnet", "opus"] };
  assert.deepEqual(pickWorker({ parent: { provider: "claude-2", model: "sonnet" }, engines: [claude2], tier: "strong" }), { provider: "claude-2", model: "sonnet", effort: "medium", via: "strong-parent" });
  const fromHaiku = pickWorker({ parent: { provider: "claude-2", model: "haiku" }, engines: [claude2], tier: "strong" });
  assert.equal(fromHaiku.model, "sonnet");
  assert.equal(fromHaiku.via, "strong-same-account");
  const opusParent = pickWorker({ parent: { provider: "claude-2", model: "opus" }, engines: [claude2], tier: "strong" });
  assert.equal(opusParent.model, "sonnet", "opus is not copied to a worker");
});

test("an asked model is used exactly where it runs; one that runs nowhere is an error, a heavy one too", () => {
  const codex = { id: "openai-codex", family: "codex", models: ["gpt-5.1-codex-mini"] };
  const claude2 = { id: "claude-2", family: "claude", models: ["haiku", "sonnet"] };
  assert.deepEqual(pickWorker({ parent: { provider: "claude-2", model: "sonnet" }, engines: [claude2, codex], model: "gpt-5.1-codex-mini" }), { provider: "openai-codex", model: "gpt-5.1-codex-mini", effort: "low", via: "asked-model" });
  assert.equal(pickWorker({ parent: { provider: "claude-2", model: "sonnet" }, engines: [claude2, codex], model: "claude-2:haiku" }).model, "haiku");
  assert.match(pickWorker({ parent: { provider: "claude-2", model: "sonnet" }, engines: [claude2], model: "nope-1" }).error, /nope-1/);
  assert.match(pickWorker({ parent: { provider: "claude-2", model: "sonnet" }, engines: [claude2], model: "claude-2:opus" }).error, /heavy/);
});
