import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createOpenAIProvider } from "../src/providers/openai.mjs";

// A Codex grant revoked before its expiry: chats renewed it on a 401 (planResponse), but the model list,
// the health check and the usage read did not, so Engines showed a working account as «not connected».
const quiet = { info() {}, warn() {}, error() {} };
function revokedThenRenewed() {
  const asked = [];
  let token = "old";
  const credentials = async ({ force = false } = {}) => {
    asked.push(force);
    if (force) token = "new";
    return { access: token, accountId: "acc" };
  };
  const fetchImpl = async (url, init) => {
    const ok = init.headers.authorization === "Bearer new";
    if (!ok) return new Response("{}", { status: 401 });
    if (String(url).includes("/models")) return new Response(JSON.stringify({ models: [{ slug: "gpt-x", display_name: "GPT X", visibility: "list" }] }), { status: 200 });
    return new Response(JSON.stringify({ rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_after_seconds: 60 } } }), { status: 200 });
  };
  const provider = createOpenAIProvider({ baseUrl: "https://plan.example/backend-api/codex", apiKey: "grant", plan: "codex", credentials, fetchImpl, log: quiet });
  return { provider, asked };
}

describe("a revoked plan grant is renewed once on a 401", () => {
  it("health", async () => {
    const { provider, asked } = revokedThenRenewed();
    const out = await provider.health();
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(asked, [false, true]);
  });
  it("model list", async () => {
    const { provider, asked } = revokedThenRenewed();
    const list = await provider.listModels();
    assert.ok(list.length >= 1);
    assert.deepEqual(asked, [false, true]);
  });
  it("usage", async () => {
    const { provider, asked } = revokedThenRenewed();
    const out = await provider.usage();
    assert.ok(!out.error, JSON.stringify(out));
    assert.deepEqual(asked, [false, true]);
  });
  it("a refusal other than 401 is not retried", async () => {
    const asked = [];
    const provider = createOpenAIProvider({
      baseUrl: "https://plan.example/backend-api/codex",
      apiKey: "grant",
      plan: "codex",
      credentials: async ({ force = false } = {}) => (asked.push(force), { access: "t" }),
      fetchImpl: async () => new Response("{}", { status: 429 }),
      log: quiet,
    });
    const out = await provider.health();
    assert.equal(out.ok, false);
    assert.deepEqual(asked, [false]);
  });
});
