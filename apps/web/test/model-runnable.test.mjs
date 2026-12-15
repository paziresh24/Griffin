import test from "node:test";
import assert from "node:assert/strict";
import { modelRunnable } from "../src/model-runnable.js";

const NOW = 1_000_000;
const familyOf = (info) => info.plan || info.id;
const agy = (id, extra = {}) => ({ id, plan: "antigravity", enabled: true, hasKey: true, ...extra });

test("a model runs when its account or a sibling of its service can", () => {
  const accounts = [agy("a1", { limitedUntil: NOW + 1000 }), agy("a2")];
  assert.equal(modelRunnable("a1:gemini-4-hydrogen", accounts, familyOf, NOW), true, "sibling a2 serves it");
});

test("every account of the service at its limit, refused or signed out: not runnable", () => {
  const accounts = [agy("a1", { limitedUntil: NOW + 1000 }), agy("a2", { blocked: true }), agy("a3", { state: "auth" }), agy("a4", { hasKey: false }), { id: "claude-2", enabled: true, hasKey: true }];
  assert.equal(modelRunnable("a1:gemini-4-hydrogen", accounts, familyOf, NOW), false);
  assert.equal(modelRunnable("claude-2:sonnet", accounts, familyOf, NOW), true, "another service is untouched");
});

test("a limit that has passed no longer counts; nothing known counts as runnable", () => {
  assert.equal(modelRunnable("a1:m", [agy("a1", { limitedUntil: NOW - 1 })], familyOf, NOW), true);
  assert.equal(modelRunnable("", [agy("a1", { blocked: true })], familyOf, NOW), true, "no pin");
  assert.equal(modelRunnable("a1:m", [], familyOf, NOW), true, "list not loaded yet");
  assert.equal(modelRunnable("zzz:m", [agy("a1")], familyOf, NOW), true, "unknown account: the server decides");
});
