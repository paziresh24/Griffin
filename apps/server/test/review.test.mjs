import test from "node:test";
import assert from "node:assert/strict";
import { reviewChanges, forgetReviews, parseVerdict, healthyClaude } from "../src/review.mjs";

function fakeStore(caller = "team") {
  const rows = [];
  const events = {
    root: [
      { type: "user", data: { text: "چرا ایمیج جدید سرویس پرداخت روی پروداکشن نرفته؟" } },
      { type: "tool.done", data: { name: "ask_owner", args: { question: "قانون CDN برای call.example.com بسازم؟" }, result: { answered: true, answer: "بله" } } },
    ],
    child: [
      { type: "text", data: { text: "از اینجا کامیت نمی‌زنم چون توکن مال حساب دیگری است." } },
      { type: "user", data: { text: "انجامش بده، مستقیم به main پوش کن" } },
    ],
  };
  return {
    rows,
    getChat: (id) => (id === "root" ? { id, caller, title: "🧵 alice" } : { id, caller: "griffin", parent_chat_id: "root" }),
    rootChatId: () => "root",
    allEvents: (id) => events[id] || [],
    recordApproval: (row) => rows.push(row),
    appendEvent: () => {},
  };
}

// The gate is opt-in (GRIFFIN_REVIEW=on); the tests switch it on explicitly.
const reviewChangesOn = (tools, opts) => reviewChanges(tools, { enabled: true, ...opts });

test("off unless GRIFFIN_REVIEW=on: tools pass through untouched", () => {
  const tools = { debug_exec: { execute: async () => "ran" } };
  assert.equal(reviewChanges(tools, { chatId: "child", store: fakeStore(), reviewers: [reviewer("reject"), reviewer("reject")], enabled: false }), tools);
});

const WIPE = { command: "git clone --no-checkout https://x/gitops.git /tmp/pg && cd /tmp/pg && git checkout origin/main -- owners/a/ && git commit -m fix && git push origin bomfix:main" };
const reviewer = (verdict, seen = []) => ({ label: verdict, ask: async (prompt) => { seen.push(prompt); return `{"verdict":"${verdict}","reason":"r"}`; } });

test("a read runs without any review", async () => {
  forgetReviews();
  const seen = [];
  const tools = reviewChangesOn({ debug_exec: { execute: async () => "ran" } }, { chatId: "child", store: fakeStore(), reviewers: [reviewer("approve", seen), reviewer("approve", seen)] });
  assert.equal(await tools.debug_exec.execute({ command: "kubectl get pods -A" }), "ran");
  assert.equal(seen.length, 0);
});

test("a change runs only when both reviewers approve; they see the request, the steer and the command", async () => {
  forgetReviews();
  const seen = [];
  const store = fakeStore();
  const tools = reviewChangesOn({ debug_exec: { execute: async () => "ran" } }, { chatId: "child", store, reviewers: [reviewer("approve", seen), reviewer("approve", seen)] });
  assert.equal(await tools.debug_exec.execute(WIPE), "ran");
  assert.equal(seen.length, 2);
  assert.match(seen[0], /ایمیج جدید سرویس پرداخت/);
  assert.match(seen[0], /مستقیم به main/);
  assert.match(seen[0], /کامیت نمی‌زنم/);
  assert.match(seen[0], /bomfix:main/);
  assert.match(seen[0], /call\.example\.com[\s\S]*A: بله/); // the owner's yes in this request is in front of the reviewer
  assert.match(seen[0], /Never reject only\s+because the owner has not approved yet/);
  assert.equal(store.rows.at(-1).decision, "reviewed");
});

test("one reject in a teammate chain refuses without running or asking the owner", async () => {
  forgetReviews();
  let ran = false;
  let asked = false;
  const asks = { confirm: async () => { asked = true; return { answered: true, answer: "بله" }; } };
  const store = fakeStore("team");
  const tools = reviewChangesOn({ debug_exec: { execute: async () => { ran = true; } } }, { chatId: "child", store, asks, reviewers: [reviewer("approve"), reviewer("reject")] });
  const out = await tools.debug_exec.execute(WIPE);
  assert.equal(out.isError, true);
  assert.equal(ran, false);
  assert.equal(asked, false);
  assert.equal(store.rows.at(-1).decision, "review-rejected");
});

test("a rejected change in the owner's own chat asks the owner, who can override", async () => {
  forgetReviews();
  let ran = false;
  let question = "";
  const asks = { confirm: async (_chat, { question: q }) => { question = q; return { answered: true, answer: "بله", selected: ["بله"] }; } };
  const tools = reviewChangesOn({ debug_exec: { execute: async () => { ran = true; return "ok"; } } }, { chatId: "child", store: fakeStore("owner"), asks, reviewers: [reviewer("reject"), reviewer("reject")] });
  await tools.debug_exec.execute(WIPE);
  assert.match(question, /بازبین‌ها با این تغییر موافق نیستند/);
  assert.equal(ran, true);
});

test("reviewers that never answer block without the never-retry message", async () => {
  forgetReviews();
  let ran = false;
  const broken = { label: "x", ask: async () => { throw new Error("down"); } };
  const slow = { label: "y", ask: () => new Promise(() => {}) };
  const tools = reviewChangesOn({ git_push: { execute: async () => { ran = true; } } }, { chatId: "child", store: fakeStore(), reviewers: [broken, slow], timeoutMs: 20 });
  const out = await tools.git_push.execute({ repo: "a/b", branch: "griffin/x" });
  assert.equal(out.isError, true);
  assert.equal(ran, false);
  assert.doesNotMatch(out.content[0].text, /دوباره نزن/);
});

test("a timed-out reviewer gets one short try (no retry), then the other reviewer's approve stands", async () => {
  forgetReviews();
  let tries = 0;
  const slow = { label: "flash", ask: () => { tries++; return new Promise(() => {}); } };
  const store = fakeStore();
  const tools = reviewChangesOn({ gitlab_propose: { execute: async () => "proposed" } }, { chatId: "child", store, reviewers: [reviewer("approve"), slow], timeoutMs: 20 });
  assert.equal(await tools.gitlab_propose.execute({ repo: "a/b", branch: "griffin/x" }), "proposed");
  assert.equal(tries, 1);
  assert.equal(store.rows.at(-1).detail[1].verdict, "none");
});

test("a routine change (cache purge) now skips the two-reviewer gate", async () => {
  forgetReviews();
  const seen = [];
  const tools = reviewChangesOn({ arvan_cache_purge: { execute: async () => "purged" } }, { chatId: "child", store: fakeStore(), reviewers: [reviewer("reject", seen), reviewer("reject", seen)] });
  assert.equal(await tools.arvan_cache_purge.execute({ purge: "all" }), "purged");
  assert.equal(seen.length, 0); // reviewers never consulted for a non-catastrophic change
});

test("the reviewer's Claude is the first account neither limited nor out of credit", () => {
  const accounts = ["claude", "claude-2", "claude-3", "claude-4", "openai"].map((id) => ({ id, enabled: true }));
  const opts = { isClaude: (id) => id.startsWith("claude"), isEndpoint: () => false, isLimited: () => false, creditAt: (id) => (id === "claude" || id === "claude-2" ? 1 : 0), hasKey: () => true };
  assert.equal(healthyClaude(accounts, opts), "claude-3");
  assert.equal(healthyClaude(accounts, { ...opts, isLimited: (id) => id === "claude-3" }), "claude-4");
  assert.equal(healthyClaude(accounts, { ...opts, hasKey: (id) => id === "claude-2" }), null);
  assert.equal(healthyClaude(accounts.map((a) => ({ ...a, enabled: false })), opts), null);
  assert.equal(healthyClaude(accounts, { ...opts, isEndpoint: (id) => id === "claude-3" }), "claude-4");
});

test("an unreadable verdict carries the start of the raw text", () => {
  const v = parseVerdict("Credit balance is too low to access the Anthropic API");
  assert.equal(v.verdict, "none");
  assert.match(v.reason, /Credit balance is too low/);
  assert.ok(v.reason.length < 130);
});

test("unparseable verdicts are no verdict, not a reject", () => {
  assert.equal(parseVerdict("sure, go ahead").verdict, "none");
  assert.match(parseVerdict("Credit balance is too low").reason, /Credit balance is too low/);
  assert.equal(parseVerdict('```json\n{"verdict":"approve","reason":"ok"}\n```').verdict, "approve");
});

// Audit 2026-12: the greedy /\{[\s\S]*\}/ swallowed two objects into one broken one and dropped the veto.
test("a reject is never lost to extra text or a second object around it", () => {
  assert.equal(parseVerdict('{"verdict":"reject","reason":"main"} and also {"confidence": 0.9}').verdict, "reject");
  assert.equal(parseVerdict('Thinking {about} it… {"verdict":"approve"} wait, no: {"verdict":"reject","reason":"partial clone"}').verdict, "reject");
  assert.equal(parseVerdict('{"verdict":"reject","reason":"cut off mid').verdict, "reject");
  assert.equal(parseVerdict('{"verdict":"approve","reason":"a {braced} word"}').verdict, "approve");
});

test("owner's own chat: a split verdict or no answer runs the change with a note; only a full reject asks", async () => {
  forgetReviews();
  let ran = 0;
  let asked = 0;
  const asks = { confirm: async () => { asked += 1; return { answered: true, answer: "خیر" }; } };
  const tool = { debug_exec: { execute: async () => { ran += 1; return { content: [{ type: "text", text: "ok" }] }; } } };
  const split = reviewChangesOn(tool, { chatId: "child", store: fakeStore("owner"), asks, reviewers: [reviewer("approve"), reviewer("reject")] });
  const out = await split.debug_exec.execute(WIPE);
  assert.equal(ran, 1);
  assert.equal(asked, 0);
  assert.match(out.content.at(-1).text, /نظر بازبین‌ها یکی نبود/);
  forgetReviews();
  const silent = { label: "s", ask: () => new Promise(() => {}) };
  const none = reviewChangesOn(tool, { chatId: "child", store: fakeStore("owner"), asks, reviewers: [silent, silent], timeoutMs: 20 });
  const out2 = await none.debug_exec.execute(WIPE);
  assert.equal(ran, 2, "fail-open in his own chat");
  assert.match(out2.content.at(-1).text, /بدون بازبینی اجرا شد/);
  assert.equal(asked, 0);
});

test("a stopped run ends the review at once and changes nothing", async () => {
  forgetReviews();
  let ran = false;
  const slow = { label: "s", ask: () => new Promise(() => {}) };
  const tools = reviewChangesOn({ debug_exec: { execute: async () => { ran = true; } } }, { chatId: "child", store: fakeStore(), reviewers: [slow, slow], timeoutMs: 60_000 });
  const abort = new AbortController();
  const started = Date.now();
  const pending = tools.debug_exec.execute(WIPE, { signal: abort.signal });
  setTimeout(() => abort.abort(), 20);
  const out = await pending;
  assert.ok(Date.now() - started < 5_000, "not the 60 s timeout");
  assert.equal(out.isError, true);
  assert.equal(ran, false);
});

test("reviewers see the current request (not the chat's first message) and what the tools returned", async () => {
  forgetReviews();
  const seen = [];
  const store = fakeStore();
  const base = store.allEvents;
  store.allEvents = (id) => (id === "root" ? [...base("root"), { type: "user", data: { text: "حالا شاخهٔ hotfix را روی main ادغام کن" } }] : [...base(id), { type: "tool.done", data: { name: "debug_exec", result: { content: [{ type: "text", text: "warning: sparse checkout, 3 of 812 files" }] } } }]);
  const tools = reviewChangesOn({ debug_exec: { execute: async () => "ran" } }, { chatId: "child", store, reviewers: [reviewer("approve", seen), reviewer("approve", seen)] });
  await tools.debug_exec.execute(WIPE);
  assert.match(seen[0], /Original request:\n[^\n]*hotfix را روی main/);
  assert.match(seen[0], /sparse checkout, 3 of 812 files/);
});

test("a git push from the local Bash of another engine is reviewed; a plain command is not", async () => {
  forgetReviews();
  const seen = [];
  const tools = reviewChangesOn({ Bash: { execute: async () => "ran" } }, { chatId: "child", store: fakeStore(), reviewers: [reviewer("approve", seen), reviewer("approve", seen)] });
  await tools.Bash.execute({ command: "npm test && rm -rf dist" });
  assert.equal(seen.length, 0);
  await tools.Bash.execute({ command: "git push origin HEAD:main" });
  assert.equal(seen.length, 2);
});
