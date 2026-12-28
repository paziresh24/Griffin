import test from "node:test";
import assert from "node:assert/strict";
import { compactDue, SUMMARY_PROMPT, summarizeTurns, summarySeed, transcriptOf } from "../src/compaction.mjs";

const turns = (n, filler = "x") =>
  Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `turn ${i} ${filler.repeat(50)}` }));

test("the summarizer reads every turn, the earliest rule included, and returns the model's structured text", async () => {
  const seen = [];
  const all = [{ role: "user", content: "قانون: هیچ‌وقت روی دیتابیس پروداکشن ننویس" }, ...turns(20)];
  const summary = await summarizeTurns(all, {
    generate: async (prompt) => {
      seen.push(prompt);
      return "## Owner's messages\n- قانون: هیچ‌وقت روی دیتابیس پروداکشن ننویس";
    },
  });
  assert.equal(seen.length, 1);
  assert.ok(seen[0].startsWith(SUMMARY_PROMPT));
  assert.match(seen[0], /هیچ‌وقت روی دیتابیس پروداکشن ننویس/, "the first message reaches the model, it is not trimmed away");
  assert.match(seen[0], /turn 19/);
  assert.match(summary, /دیتابیس پروداکشن/);
});

test("a long transcript is folded chunk by chunk, each step carrying the summary so far", async () => {
  const prompts = [];
  let n = 0;
  const summary = await summarizeTurns(turns(400, "long text "), {
    chunkChars: 20_000,
    generate: async (prompt) => {
      prompts.push(prompt);
      n += 1;
      return `summary ${n}`;
    },
  });
  assert.ok(prompts.length > 1);
  assert.doesNotMatch(prompts[0], /<summary>/);
  assert.match(prompts[1], /<summary>\nsummary 1\n<\/summary>/);
  assert.equal(summary, `summary ${prompts.length}`);
});

test("a previous compaction's summary is continued, and no answer means no summary (the caller keeps the old recap)", async () => {
  let prompt = "";
  await summarizeTurns(turns(2), { previous: "earlier summary", generate: async (p) => ((prompt = p), "next") });
  assert.match(prompt, /<summary>\nearlier summary\n<\/summary>/);
  assert.equal(await summarizeTurns(turns(2), { generate: async () => "" }), "");
});

test("a very long turn is cut in its middle, keeping its start and end", () => {
  const text = transcriptOf([{ role: "user", content: `START ${"m".repeat(20_000)} END` }]);
  assert.match(text, /^Owner: START/);
  assert.match(text, /END$/);
  assert.match(text, /…\[cut\]…/);
});

test("the seed is the summary, then the kept turns verbatim, then what came after", () => {
  const seed = summarySeed({ summary: "SUMMARY", tail: [{ role: "user", content: "last q" }, { role: "assistant", content: "last a" }], after: [{ role: "user", content: "new" }] });
  assert.equal(seed[0].role, "user");
  assert.match(seed[0].content, /SUMMARY/);
  assert.match(seed[0].content, /chat_read/, "the agent is told how to find an older passage");
  assert.deepEqual(seed.slice(1).map((t) => t.content), ["last q", "last a", "new"]);
});

test("when a compaction is due: near the window by default, earlier on a plan account, never for a short chat", () => {
  assert.equal(compactDue({ tokens: 790_000, window: 1_000_000 }), false);
  assert.equal(compactDue({ tokens: 810_000, window: 1_000_000 }), true);
  assert.equal(compactDue({ tokens: 310_000, window: 1_000_000 }), false, "an API-key account waits for the window");
  assert.equal(compactDue({ tokens: 310_000, window: 1_000_000, plan: true }), true, "a plan account compacts at 300k");
  assert.equal(compactDue({ tokens: 310_000, window: 1_000_000, plan: true, planTokens: 0 }), false, "0 turns the plan threshold off");
  assert.equal(compactDue({ tokens: 50_000, window: 60_000 }), false, "never below the floor");
  assert.equal(compactDue({ tokens: 120_000, window: 0, plan: false }), false, "no window known: only the plan rule applies");
});
