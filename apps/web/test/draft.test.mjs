import test from "node:test";
import assert from "node:assert/strict";
import { MAX_DRAFT_CHARS, loadDraft, saveDraft } from "../src/draft.js";

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

test("saveDraft: a text too long to keep never erases the last saved copy, and says so", () => {
  const s = memoryStorage();
  assert.equal(saveDraft(s, "c1", "hello"), "saved");
  assert.equal(saveDraft(s, "c1", "x".repeat(MAX_DRAFT_CHARS + 1)), "too-big");
  assert.equal(loadDraft(s, "c1"), "hello");
});

test("saveDraft: a 60k paste is kept (the old 50k cap dropped it)", () => {
  const s = memoryStorage();
  const long = "y".repeat(60_000);
  assert.equal(saveDraft(s, "c2", long), "saved");
  assert.equal(loadDraft(s, "c2"), long);
});

test("saveDraft: an emptied box forgets; a blocked storage reports failed", () => {
  const s = memoryStorage();
  saveDraft(s, "c3", "a");
  assert.equal(saveDraft(s, "c3", "  "), "cleared");
  assert.equal(loadDraft(s, "c3"), "");
  const blocked = { setItem() { throw new Error("quota"); }, removeItem() {}, getItem: () => null };
  assert.equal(saveDraft(blocked, "c4", "text"), "failed");
});
