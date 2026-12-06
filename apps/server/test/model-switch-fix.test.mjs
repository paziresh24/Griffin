import test from "node:test";
import assert from "node:assert/strict";
import { dropMissingModels, keepPinnedModel } from "../src/model-policy.mjs";
import { PLANS } from "../src/subscription-auth.mjs";

test("PLANS.antigravity defaults to the frontier Gemini 4 model, not Gemini 3", () => {
  assert.equal(PLANS.antigravity.model, "gemini-4-hydrogen");
});

test("dropMissingModels prefers frontier (!more) models over legacy more models when re-pointing", () => {
  const out = dropMissingModels(
    [{ provider: "antigravity", model: "gemini-3.1-pro", inherited: true }],
    {
      lists: () => [
        { id: "gemini-3-flash", more: true },
        { id: "gemini-4-hydrogen" },
      ],
      inherited: (c) => c.inherited === true,
    },
  );
  assert.deepEqual(out, [{ provider: "antigravity", model: "gemini-4-hydrogen", inherited: true }]);
});

test("dropMissingModels skips switched-off models when re-pointing a retired default", () => {
  const inh = (c) => c.inherited === true;
  const out = dropMissingModels(
    [{ provider: "antigravity", model: "gemini-3.1-pro", inherited: true }],
    {
      lists: () => ["gemini-3-flash", "gemini-4-hydrogen"],
      inherited: inh,
      isOff: (_id, m) => m === "gemini-3-flash",
    },
  );
  assert.deepEqual(out, [{ provider: "antigravity", model: "gemini-4-hydrogen", inherited: true }]);
});

test("keepPinnedModel skips a disabled first pin and keeps the active pool's model across siblings", () => {
  const out = keepPinnedModel(
    [
      { provider: "claude-5", model: "opus" },
      { provider: "antigravity3", model: "gemini-4-hydrogen" },
      { provider: "antigravity6", model: "gemini-3-flash" },
    ],
    {
      kind: (id) => (id.startsWith("claude") ? "claude" : "plan-antigravity"),
      samePool: (a, b) => a.startsWith("antigravity") && b.startsWith("antigravity"),
      active: (id) => id !== "claude-5",
    },
  );
  assert.deepEqual(
    out.map((c) => `${c.provider}:${c.model}`),
    [
      "claude-5:opus",
      "antigravity3:gemini-4-hydrogen",
      "antigravity6:gemini-4-hydrogen",
      "antigravity6:gemini-3-flash",
    ],
  );
});
