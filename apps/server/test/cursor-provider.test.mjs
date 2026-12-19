import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cursorCustomTools, cursorModelId, cursorToolResult, toCursorOptions } from "../src/providers/cursor.mjs";

describe("cursor provider", () => {
  it("a model of another account falls back to the account's default; a Cursor «account:model» is stripped", () => {
    assert.equal(cursorModelId({ id: "openai-kimicode:kimi-code/k3.1-pro" }, "auto"), "auto");
    assert.equal(cursorModelId({ id: "openai-antigravity3:gemini-4-hydrogen" }, "cursor:composer-1"), "composer-1");
    assert.equal(cursorModelId("cursor-2:gpt-5"), "gpt-5");
    assert.equal(cursorModelId({ id: "composer-1" }), "composer-1");
    assert.equal(cursorModelId(null, "auto"), "auto");
    assert.equal(toCursorOptions({ model: { id: "claude:sonnet" } }, { apiKey: "k", defaultModel: "auto" }).model.id, "auto");
  });

  it("tool results reach the SDK as text, never «[object Object]»", async () => {
    assert.equal(cursorToolResult({ items: [1, 2] }), JSON.stringify({ items: [1, 2] }, null, 2));
    assert.deepEqual(cursorToolResult({ content: [{ type: "text", text: { a: 1 } }, { type: "image", data: "eA==", mimeType: "image/png" }, { type: "resource", uri: "x" }] }), {
      content: [
        { type: "text", text: JSON.stringify({ a: 1 }, null, 2) },
        { type: "image", data: "eA==", mimeType: "image/png" },
        { type: "text", text: JSON.stringify({ type: "resource", uri: "x" }, null, 2) },
      ],
    });
    assert.equal(cursorToolResult(undefined), "");
    const tools = cursorCustomTools({
      ok: { description: "d", execute: async (args) => ({ got: args }) },
      bad: { description: "d", execute: async () => { throw { error: "not allowed" }; } },
    });
    assert.equal(await tools.ok.execute({ q: "x" }), JSON.stringify({ got: { q: "x" } }, null, 2));
    await assert.rejects(tools.bad.execute({}), { message: "not allowed" });
    assert.equal(tools.ok.description, "d");
  });
});
