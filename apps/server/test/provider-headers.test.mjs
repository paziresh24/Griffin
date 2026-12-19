import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clientHeadersFor } from "../src/provider-headers.mjs";

describe("clientHeadersFor: the vendor's own client headers on every request", () => {
  it("an OpenCode Go preset gets its User-Agent and a session id (a model list without it is refused)", () => {
    const preset = { headers: { "user-agent": "griffin/1.0" }, sessionHeader: "x-opencode-session" };
    const headers = clientHeadersFor(preset, "https://opencode.ai/inference/go/v1");
    assert.equal(headers["user-agent"], "griffin/1.0");
    assert.match(headers["x-opencode-session"], /^griffin-probe-/);
    assert.equal(clientHeadersFor(preset, "https://opencode.ai/inference/go/v1", "chat-42")["x-opencode-session"], "chat-42");
  });

  it("any opencode.ai endpoint is treated the same, even a card whose preset says nothing", () => {
    const headers = clientHeadersFor({ id: "opencode" }, "https://opencode.ai/zen/v1");
    assert.equal(headers["user-agent"], "griffin/1.0");
    assert.ok(headers["x-opencode-session"]);
  });

  it("another vendor gets nothing extra", () => {
    assert.deepEqual(clientHeadersFor({ id: "zai" }, "https://api.z.ai/api/coding/paas/v4"), {});
    assert.deepEqual(clientHeadersFor(null, ""), {});
  });
});
