import test from "node:test";
import assert from "node:assert/strict";
import { freeShell } from "../src/jobs/owner-jobs.mjs";

const base = { provider: "claude", unattended: false, desk: false, inboxChat: false, rootCaller: "owner", rootMode: "agent", fullGrant: null };

test("freeShell: owner attended chats in «بدون پرسیدن» get full shell on every engine", () => {
  assert.equal(freeShell(base), true);
  assert.equal(freeShell({ ...base, rootMode: undefined }), true);
  assert.equal(freeShell({ ...base, provider: "openai" }), true);
  assert.equal(freeShell({ ...base, provider: "cursor" }), true);
  assert.equal(freeShell({ ...base, rootMode: "ask" }), false);
  assert.equal(freeShell({ ...base, rootMode: "plan" }), false);
  assert.equal(freeShell({ ...base, rootMode: "auto" }), false);
  assert.equal(freeShell({ ...base, rootMode: "edits" }), false);
});

test("freeShell: colleague thread granted full access also keeps the shell on every engine", () => {
  assert.equal(freeShell({ ...base, rootCaller: "telegram:123", rootMode: "ask", fullGrant: { at: "x" } }), true);
  assert.equal(freeShell({ ...base, provider: "openai", rootCaller: "telegram:123", rootMode: "ask", fullGrant: { at: "x" } }), true);
  assert.equal(freeShell({ ...base, rootCaller: "telegram:123", rootMode: "agent", fullGrant: null }), false);
});

test("freeShell: unattended, desk and inbox stay out across all engines", () => {
  assert.equal(freeShell({ ...base, unattended: true }), false);
  assert.equal(freeShell({ ...base, provider: "openai", unattended: true }), false);
  assert.equal(freeShell({ ...base, desk: true }), false);
  assert.equal(freeShell({ ...base, inboxChat: true }), false);
});
