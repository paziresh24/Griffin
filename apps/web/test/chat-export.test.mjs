import assert from "node:assert/strict";
import test from "node:test";
import { chatToMarkdown, exportName } from "../src/chat-export.js";

test("chat export: user text, assistant text, no tools", () => {
  const md = chatToMarkdown("بررسی سرچ", [
    { role: "user", text: "سلام", at: "2026-12-09T05:00:00Z", files: [{ name: "a.png" }] },
    { role: "assistant", model: "opus", parts: [{ type: "tool", name: "x" }, { type: "text", text: "جواب" }] },
    { role: "assistant", parts: [{ type: "tool", name: "y" }] },
  ]);
  assert.match(md, /^# بررسی سرچ/);
  assert.match(md, /## کاربر/);
  assert.match(md, /`a\.png`/);
  assert.match(md, /## دستیار \(opus\)\n\nجواب/);
  assert.doesNotMatch(md, /tool/);
  assert.equal(exportName("a/b: c"), "a-b-c.md");
});
