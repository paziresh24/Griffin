import test from "node:test";
import assert from "node:assert/strict";
import { choreCard } from "../src/focus.js";

// A stand-in for the page: the chore cards Tool.jsx draws (data-chore, data-chore-title).
const page = (cards) => {
  const els = cards.map(([chore, choreTitle]) => ({ dataset: { chore, choreTitle } }));
  return { els, querySelectorAll: () => els };
};

test("the board finds the chore's card by id, else the latest card with its title", () => {
  const doc = page([["", "دیسک node2"], ["a1", "توکن"], ["", "دیسک node2"]]);
  assert.equal(choreCard(doc, { choreId: "a1", title: "x" }), doc.els[1]);
  assert.equal(choreCard(doc, { choreId: "zz", title: "دیسک node2" }), doc.els[2], "an older card without id, by title, the latest");
  assert.equal(choreCard(page([]), { choreId: "a1", title: "x" }), null);
});

import { matchOffsets, needlesOf, stepIndex } from "../src/focus.js";

test("in the page, «میشود» finds «می‌شود» (and the other way); offsets are the page's own", () => {
  const text = "این کار انجام می‌شود و ميشود";
  const hits = matchOffsets(text, ["میشود"]);
  assert.equal(hits.length, 2);
  assert.equal(text.slice(...hits[0]), "می‌شود");
  assert.equal(text.slice(...hits[1]), "ميشود", "Arabic yeh too");
  assert.deepEqual(matchOffsets("انجام میشود", ["می‌شود"]).map((r) => "انجام میشود".slice(...r)), ["میشود"]);
  assert.deepEqual(needlesOf("م"), { phrase: [], words: [] });
});

test("in-chat search walks older with Enter, newer with Shift+Enter, and stops at the ends", () => {
  assert.equal(stepIndex(-1, 3, -1), 2, "starts at the newest");
  assert.equal(stepIndex(2, 3, -1), 1);
  assert.equal(stepIndex(0, 3, -1), 0);
  assert.equal(stepIndex(2, 3, +1), 2);
  assert.equal(stepIndex(0, 0, -1), -1);
});
