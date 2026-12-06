import test from "node:test";
import assert from "node:assert/strict";
import { HELPER_MODELS, helperAttempts, helperEngines, helperOrder, reviewerPlan } from "../src/helper-engine.mjs";

test("one engine per vendor: the GLM Claude-endpoint account and a Z.ai OpenAI-compatible account are one family", () => {
  const list = [
    { id: "claude-zai", family: "zai", label: "GLM (Z.ai)" },
    { id: "openai", family: "zai", label: "Z.ai Coding Plan" },
    { id: "claude", family: "claude", label: "Claude" },
  ];
  assert.deepEqual(helperEngines(list).map((e) => e.id), ["claude-zai", "claude"]);
  assert.deepEqual(helperOrder(list, "title").map((e) => [e.id, e.model]), [["claude-zai", "glm-5.3-flash"], ["claude", "haiku"]]);
  assert.deepEqual(helperOrder(list, "ask").map((e) => [e.id, e.model]), [["claude-zai", "glm-5.4"], ["claude", "sonnet"]]);
  // An unknown vendor asks with its own configured model (null = the account's own).
  assert.deepEqual(helperOrder([{ id: "openai-2", family: "openai", label: "OpenRouter" }], "title"), [{ id: "openai-2", family: "openai", label: "OpenRouter", model: null }]);
  assert.deepEqual(helperOrder([], "title"), []);
  assert.equal(HELPER_MODELS.zai.ask, "glm-5.4");
});

test("a refused account moves to the next account of its own vendor before the question leaves the vendor", () => {
  const list = [
    { id: "claude-zai", family: "zai", label: "GLM (Z.ai)" },
    { id: "claude", family: "claude", label: "Claude" },
    { id: "openai", family: "zai", label: "Z.ai Coding Plan" },
  ];
  // Same question set as helperOrder, plus the family's second account right after the first.
  assert.deepEqual(helperAttempts(list, "ask").map((e) => [e.id, e.model]), [
    ["claude-zai", "glm-5.4"],
    ["openai", "glm-5.4"],
    ["claude", "sonnet"],
  ]);
  assert.deepEqual(helperAttempts(list, "title").map((e) => e.model), ["glm-5.3-flash", "glm-5.3-flash", "haiku"]);
  assert.deepEqual(helperAttempts([], "ask"), []);
});

test("reviewers: two vendors when two can answer, two models of the one family left when only it can", () => {
  const both = reviewerPlan([
    { id: "claude-zai", family: "zai", label: "GLM" },
    { id: "claude", family: "claude", label: "Claude" },
  ]);
  assert.deepEqual(both.map((r) => [r.id, r.model]), [["claude-zai", "glm-5.4"], ["claude", "sonnet"]]);
  assert.equal(both[0].fallbackModel, "glm-5.3-flash");

  // Only the GLM plan answers: its two models, never a single reviewer (review.mjs drops the gate
  // below two reviewers — a gate that vanishes protects nothing).
  const glmOnly = reviewerPlan([{ id: "claude-zai", family: "zai", label: "GLM" }]);
  assert.deepEqual(glmOnly.map((r) => [r.id, r.model]), [["claude-zai", "glm-5.4"], ["claude-zai", "glm-5.3-flash"]]);
  assert.equal(glmOnly[0].fallbackModel, "glm-5.3-flash");

  const claudeOnly = reviewerPlan([{ id: "claude", family: "claude", label: "Claude" }]);
  assert.deepEqual(claudeOnly.map((r) => r.model), ["sonnet", "opus"]);

  // A vendor with no known pair uses its own model list; one model only -> the same model twice.
  const own = reviewerPlan([{ id: "openai-2", family: "openai", label: "OR", models: ["a/b", "a/c", "a/d"] }]);
  assert.deepEqual(own.map((r) => r.model), ["a/b", "a/c"]);
  const one = reviewerPlan([{ id: "openai-2", family: "openai", label: "OR", models: ["a/b"] }]);
  assert.deepEqual(one.map((r) => r.model), ["a/b", "a/b"]);
  assert.equal(one[1].label, "OR ۲");
  assert.deepEqual(reviewerPlan([]), []);
});
