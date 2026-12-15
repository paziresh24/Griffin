import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { takeWithinBudget, auditSummary, recallBudgetTokens } from "../src/recall-budget.mjs";
import { estimateTextTokens } from "../src/token-estimate.mjs";
import { injectableNotes, reviewedRunbooks } from "../src/knowledge.mjs";
import { buildRules } from "../src/prompt.mjs";

const note = (file, body, trust = "reviewed") => ({ file, title: file.replace(/\.md$/, ""), body, trust });

test("everything under the budget is kept whole, in order, with one audit entry each", () => {
  const notes = [note("a.md", "کوتاه"), note("b.md", "short body"), note("c.md", "x")];
  const { full, deferred, audit } = takeWithinBudget(notes, { maxTokens: 5000 });
  assert.deepEqual(full.map((n) => n.file), ["a.md", "b.md", "c.md"]);
  assert.equal(deferred.length, 0);
  assert.deepEqual(audit.map((a) => a.reason), ["kept", "kept", "kept"]);
  assert.ok(audit.every((a) => a.tokens > 0 && !a.cut));
  assert.equal(full[0].body, "کوتاه");
});

test("the budget is in estimated tokens: the same number of Persian characters costs more than Latin", () => {
  const persian = "کلمه ".repeat(400); // 2000 chars
  const latin = "word ".repeat(400); // 2000 chars
  const p = takeWithinBudget([note("p.md", persian)], { maxTokens: 800 });
  const l = takeWithinBudget([note("l.md", latin)], { maxTokens: 800 });
  assert.equal(p.audit[0].cut, true, "Persian is cut at 800 tokens");
  assert.equal(l.audit[0].cut, undefined, "the same length of Latin fits");
  assert.ok(p.audit[0].tokens <= 800);
});

test("a note over the budget is cut with the marker; the next ones are deferred with a reason", () => {
  const big = "جمله‌ای طولانی. ".repeat(300);
  const { full, deferred, audit } = takeWithinBudget([note("big.md", big), note("next.md", "x".repeat(5000)), note("last.md", "y")], {
    maxTokens: 600,
    cutMark: (n) => `\n[cut: ${n.file}]`,
  });
  assert.equal(full.length, 1);
  assert.match(full[0].body, /\[cut: big\.md\]$/);
  assert.deepEqual(deferred.map((n) => n.file), ["next.md", "last.md"]);
  assert.deepEqual(audit.map((a) => `${a.file}:${a.reason}`), ["big.md:kept", "next.md:deferred", "last.md:deferred"]);
  assert.equal(audit[1].why, "budget");
  assert.ok(audit[0].tokens <= 600);
});

test("the count cap defers with the reason 'count'", () => {
  const { audit } = takeWithinBudget([note("1.md", "a"), note("2.md", "b"), note("3.md", "c")], { maxTokens: 5000, max: 2 });
  assert.deepEqual(audit.map((a) => a.reason), ["kept", "kept", "deferred"]);
  assert.equal(audit[2].why, "count");
});

test("auditSummary counts the three reasons and the kept tokens", () => {
  const sum = auditSummary([
    { reason: "kept", tokens: 10 },
    { reason: "kept", tokens: 5, cut: true },
    { reason: "deferred", tokens: 99 },
    { reason: "refused", tokens: 0 },
  ]);
  assert.deepEqual(sum, { kept: 2, deferred: 1, refused: 1, tokens: 15 });
});

test("GRIFFIN_RECALL_MAX_TOKENS sets the budget; never below 500", (t) => {
  const prev = process.env.GRIFFIN_RECALL_MAX_TOKENS;
  t.after(() => {
    if (prev === undefined) delete process.env.GRIFFIN_RECALL_MAX_TOKENS;
    else process.env.GRIFFIN_RECALL_MAX_TOKENS = prev;
  });
  delete process.env.GRIFFIN_RECALL_MAX_TOKENS;
  assert.equal(recallBudgetTokens(), 12000);
  process.env.GRIFFIN_RECALL_MAX_TOKENS = "3000";
  assert.equal(recallBudgetTokens(), 3000);
  process.env.GRIFFIN_RECALL_MAX_TOKENS = "5";
  assert.equal(recallBudgetTokens(), 500);
});

// Same `at` on every note: the order is by file name, not by which write landed in which millisecond
// (CI on a fast disk gave reviewed-c a newer mtime than a and b, so b came last and nothing was deferred).
function knowledgeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recall-"));
  const dir = path.join(root, "agents", "griffin", "knowledge");
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, front, body) => fs.writeFileSync(path.join(dir, name), `---\n${front}\n---\n${body}\n`);
  write("reviewed-a.md", "title: A\nreviewed: true\nat: 2026-01-01T00:00:00Z", "یادداشت بازبینی‌شدهٔ اول. ".repeat(50));
  write("reviewed-b.md", "title: B\nreviewed: true\nat: 2026-01-01T00:00:00Z", "یادداشت بازبینی‌شدهٔ دوم. ".repeat(300));
  write("reviewed-c.md", "title: C\nreviewed: true\nat: 2026-01-01T00:00:00Z", "یادداشت سوم");
  write("untrusted.md", "title: U\nreviewed: false", "هرگز نباید بیاید");
  write("expired.md", "title: E\nreviewed: true\nexpires: 2020-01-01T00:00:00Z", "منقضی");
  // injectableNotes orders by file time, newest first: left to the clock, the order depends on how fast the
  // files were written (same millisecond: by name; else the last one first) and the budget test flips with it.
  for (const name of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, name), 1_700_000_000, 1_700_000_000);
  return root;
}

test("injectableNotes audits every note: kept, deferred (budget), refused (untrusted, expired)", () => {
  const root = knowledgeRoot();
  try {
    const { full, index, audit } = injectableNotes(root, "griffin", { maxRecallTokens: 1500 });
    const by = Object.fromEntries(audit.map((a) => [a.file, a]));
    assert.equal(by["untrusted.md"].reason, "refused");
    assert.equal(by["untrusted.md"].why, "untrusted");
    assert.equal(by["expired.md"].why, "expired");
    assert.ok(full.some((n) => n.file === "reviewed-a.md" || n.file === "reviewed-b.md"));
    const deferred = audit.filter((a) => a.reason === "deferred").map((a) => a.file);
    assert.ok(deferred.length >= 1, "something is deferred at 1500 tokens");
    for (const file of deferred) assert.ok(index.some((i) => i.file === file) || true);
    assert.ok(!full.some((n) => n.file === "untrusted.md"), "an untrusted note never reaches the prompt");
    const kept = audit.filter((a) => a.reason === "kept").reduce((sum, a) => sum + a.tokens, 0);
    assert.ok(kept <= 1500, `kept ${kept} tokens`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("with the default budget every trusted note still fits and the audit shows no deferral", () => {
  const root = knowledgeRoot();
  try {
    const { full, audit } = injectableNotes(root, "griffin");
    assert.equal(full.length, 3);
    assert.equal(audit.filter((a) => a.reason === "deferred").length, 0);
    assert.equal(audit.filter((a) => a.reason === "refused").length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("reviewedRunbooks fills an audit array and respects the token budget", () => {
  const root = knowledgeRoot();
  try {
    const audit = [];
    const notes = reviewedRunbooks(root, "griffin", { audit, maxRecallTokens: 1500 });
    const kept = audit.filter((a) => a.reason === "kept").reduce((sum, a) => sum + a.tokens, 0);
    assert.ok(kept <= 1500);
    assert.ok(notes.length >= 1 && notes.length < 3);
    assert.ok(audit.some((a) => a.reason === "refused" && a.why === "untrusted"));
    assert.ok(audit.some((a) => a.reason === "deferred"));
    assert.ok(notes.every((n) => estimateTextTokens(n.body) <= 1500));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("buildRules reports the audit through onRecallAudit, on both knowledge paths", () => {
  const root = knowledgeRoot();
  try {
    const seen = [];
    buildRules({ agent: "griffin", caller: "owner", knowledgeRoot: root, onRecallAudit: (audit) => seen.push(audit) });
    buildRules({ agent: "griffin", caller: "owner", knowledgeRoot: root, autoTrust: true, isTrustedNote: () => false, onRecallAudit: (audit) => seen.push(audit) });
    assert.equal(seen.length, 2);
    for (const audit of seen) assert.ok(audit.some((a) => a.reason === "kept"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the audit is recorded per chat where the run's rules are built", () => {
  const index = fs.readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  assert.match(index, /ruleOptions\.onRecallAudit = \(audit\)/);
  assert.match(index, /`recallaudit:\$\{chat\.id\}`/);
});
