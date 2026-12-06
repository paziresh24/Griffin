import assert from "node:assert/strict";
import test from "node:test";
import { engineIconSrc, engineLogoId } from "../src/engine-logos.js";

test("a custom endpoint is shown the icon of its own site, which the app finds and serves", () => {
  const subq = { id: "openai-subq", kind: "openai", preset: "openai", baseUrl: "https://api.subq.ai/v1" };
  assert.equal(engineLogoId(subq), null);
  assert.equal(engineIconSrc(subq), "/api/engines/openai-subq/icon");
  assert.equal(engineIconSrc({ id: "openai-2", kind: "openai", baseUrl: "https://api.hyperapi.cloud/v1" }), "/api/engines/openai-2/icon");
});

test("an account with a brand mark, or without an endpoint, asks for no icon", () => {
  for (const p of [
    { id: "openai", kind: "openai", preset: "openai", baseUrl: "https://api.openai.com/v1" },
    { id: "openai-zai", kind: "openai", preset: "zai", baseUrl: "https://api.z.ai/api/coding/paas/v4" },
    { id: "openai-codex", kind: "openai", preset: "openai", plan: "codex" },
    { id: "openai-ollama", kind: "openai", preset: "ollama", baseUrl: "http://host.docker.internal:11434/v1" },
    { id: "claude-synthetic", kind: "claude", baseUrl: "https://api.synthetic.new/anthropic" },
    { id: "openai-x", kind: "openai" },
    { kind: "openai", baseUrl: "https://api.example.test/v1" },
    null,
  ]) {
    assert.equal(engineIconSrc(p), null, JSON.stringify(p));
  }
});
