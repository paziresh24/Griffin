import test from "node:test";
import assert from "node:assert/strict";
import { HISTORY_REJECTED } from "../src/runner.mjs";

test("a 400 that rejects the resumed history is recognised", () => {
  assert.ok(HISTORY_REJECTED.test('API Error: 400 {"error":"Request failed validation:\\n.messages[0] did not match any option in the schema.'));
  assert.ok(HISTORY_REJECTED.test("messages.1.content.0: Invalid `signature` in `thinking` block"));
});
test("ordinary errors are not", () => {
  assert.ok(!HISTORY_REJECTED.test("Individual quota reached. Resets in 59h"));
  assert.ok(!HISTORY_REJECTED.test("Session not found"));
});

import { forEngine } from "../src/attachments.mjs";
test("a PDF is not sent as a document block to a vendor endpoint engine", () => {
  const message = { text: "hi", files: [{ name: "a.pdf", mimeType: "application/pdf", data: "AAA" }] };
  assert.equal(forEngine(message, "claude"), message);
  assert.match(forEngine(message, "claude-endpoint"), /cannot read PDF/);
});
