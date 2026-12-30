import { test } from "node:test";
import assert from "node:assert/strict";
import { holdsSecret, secretWriteRefusal } from "../src/providers/secret-write-guard.mjs";
import { redactResult } from "../src/redact.mjs";

const TOKEN = "glpat-abcdefghijklmnopqrst";

test("no key into a skill, note or instruction file; other files and key-free text pass", () => {
  assert.match(secretWriteRefusal("Write", { file_path: "/home/u/.claude/skills/deploy/SKILL.md", content: `curl -H "PRIVATE-TOKEN: ${TOKEN}"` }), /Settings → Extensions/);
  assert.ok(secretWriteRefusal("Edit", { file_path: "CLAUDE.md", old_string: "x", new_string: `token ${TOKEN}` }));
  assert.ok(secretWriteRefusal("MultiEdit", { file_path: "/w/knowledge/a.md", edits: [{ new_string: "fine" }, { new_string: TOKEN }] }));
  assert.equal(secretWriteRefusal("Write", { file_path: "/home/u/.claude/skills/deploy/SKILL.md", content: "Use the gitlab__token key through gitlab_mr." }), null);
  assert.equal(secretWriteRefusal("Write", { file_path: "/w/src/app.js", content: TOKEN }), null, "only files later chats read as knowledge");
  assert.equal(secretWriteRefusal("Bash", { command: `echo ${TOKEN} > skills/x.md` }), null);
});

test("a key seen once in a tool result counts, whatever its shape", () => {
  const plain = "Zq8vK2mPx9LwR4tY";
  assert.equal(holdsSecret(`password is ${plain}`), false);
  redactResult("infisical_get", { name: "APP_KEY", value: plain });
  assert.equal(holdsSecret(`the key is ${plain}`), true);
  assert.ok(secretWriteRefusal("Write", { file_path: "/w/memory/notes.md", content: `the key is ${plain}` }));
});
