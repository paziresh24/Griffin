import test from "node:test";
import assert from "node:assert/strict";
import { consentText, readConsent } from "../src/consent-text.mjs";
import { consentOf, forgetDecisions, guardTools, isClarification, isOwnerOrder, isYes, noteOwnerOrder } from "../src/guard.mjs";
import { createAsks, ownerSaidYes } from "../src/asks.mjs";

const YES = [
  // English
  "yes", "Yes", "YES!", "yes.", "y", "yeah", "yep", "yup", "sure", "ok", "OK", "okay", "Okay 👍", "k", "alright",
  "go ahead", "Yes, go ahead", "go for it", "do it", "just do it", "please do", "please go ahead", "proceed",
  "approve", "Approved.", "confirm", "confirmed", "lgtm", "LGTM 🚀", "sounds good", "looks good", "ship it",
  "of course", "absolutely", "no problem, go ahead", "no worries", "why not", "yes please", "yes, but only for mohr",
  "👍", "✅", "👍🏽", "1",
  // Persian
  "بله", "بله.", "بلی", "آره", "اره", "باشه", "اوکی", "اوکیه", "حله", "حتماً", "تأیید", "تایید", "تأیید — مرج شود",
  "تأیید می‌کنم", "تاییدمیکنم", "موافقم", "درسته", "بزن", "بزن بره", "برو جلو", "انجام بده", "انجامش بده",
  "ادامه بده", "مرجش کن", "بله، بساز", "باشه ولی جدا بساز", "بله، فقط mohr", "مشکلی نداره، بزن", "اشکال نداره",
  "آقا بزن", "لطفاً انجامش بده", "۱",
  // Arabic letter variants, presentation forms, ZWNJ, mixed
  "بلي", "ﺑﻠﻪ", "بلہ", "تأييد", "اوکي", "ok بزن", "باشه 👍", "yes بزن",
];

const NO = [
  // English
  "no", "No.", "n", "nope", "nah", "not yet", "not now", "don't", "dont", "don't do it", "do not merge", "stop",
  "cancel", "abort", "wait", "hold on", "later", "never", "reject", "denied", "sure, but not now", "yes but not on prod",
  "ok, cancel", "let me think", "let me check first", "I can't approve this", "👎", "❌", "never mind",
  // Persian
  "نه", "نه.", "خیر", "نکن", "نزن", "مرجش نکن", "نه، مرجش نکن", "فعلاً نه", "فعلا نه", "هنوز نه", "الان نه", "صبر کن",
  "صبر", "وایسا", "دست نگه دار", "بعداً", "بعدا انجامش بده", "باشه بعدا", "باشه ولی فعلاً نه", "اوکی، بعداً", "بله صبر کن",
  "لغو", "کنسل", "بی‌خیال", "بیخیال", "ولش کن", "لازم نیست", "متوقف شو", "متوفقف شو", "نمی‌خوام", "نمیخوام",
  "نمی‌دونم", "اجازه نداری", "انجامش ندید", "بذار فکر کنم", "مطمئن نیستم",
];

const OTHER = [
  // questions
  "yes?", "Yes??", "should I approve?", "why?", "what does it do", "is it safe?", "بله؟", "چرا؟", "چی شد ؟", "مرجش کردی؟",
  "کجا در جریانه که من نمیبینم؟",
  // confusion is a question, not a «don't»
  "I don't understand", "what do you mean", "نفهمیدم چی میگی؟", "نمی فهمم یعنی چی", "یعنی چی",
  // quotes are someone else's words
  "\"yes\"", "> yes", "«بله»", "he said \"go ahead\"",
  // merely contains a yes-word, or too long to be a plain consent
  "I said yes to Ali yesterday", "دیروز بهش گفتم بله", "go home", "wait for CI then merge",
  "yes and also look at the logs and the dashboards and tell me what changed in the release since last monday",
  "دوباره تأیید می‌کنم", "فقط برای mohr", "", "   ", "🙂", "yesterday", "okapi",
];

test("consentText: the table (Persian, English, mixes, variants)", () => {
  assert.ok(YES.length + NO.length + OTHER.length >= 60);
  for (const t of YES) assert.equal(consentText(t), "yes", JSON.stringify(t));
  for (const t of NO) assert.equal(consentText(t), "no", JSON.stringify(t));
  for (const t of OTHER) assert.equal(consentText(t), "other", JSON.stringify(t));
});

test("readConsent flags questions and cuts quotes", () => {
  assert.equal(readConsent("should I approve?").question, true);
  assert.equal(readConsent("I don't understand").question, true);
  assert.equal(readConsent("yes").question, false);
  assert.equal(readConsent("> yes").text, "");
  assert.equal(readConsent("«بله»").text, "");
});

test("every reader agrees on English and Persian", () => {
  for (const t of ["yes", "Yes, go ahead", "lgtm", "👍", "بله", "باشه"]) {
    assert.equal(isYes(t), true, t);
    assert.equal(consentOf(t), true, t);
    assert.equal(ownerSaidYes(t), true, t);
  }
  for (const t of ["no", "not yet", "nope", "don't", "wait", "نه", "فعلاً نه"]) {
    assert.equal(isYes(t), false, t);
    assert.equal(consentOf(t), false, t);
    assert.equal(ownerSaidYes(t), false, t);
  }
  // A question back is a clarification on any card, never a yes and never remembered as a no.
  for (const t of ["yes?", "should I approve?", "what do you mean", "بله؟"]) {
    assert.equal(consentOf(t), false, t);
    assert.equal(isClarification(t), true, t);
  }
  // Card answers keep «anything not a no» for the one card they answer; strict readers do not.
  assert.equal(consentOf("دوباره تأیید می‌کنم"), true);
  assert.equal(isYes("دوباره تأیید می‌کنم"), false);
  assert.equal(consentOf("> yes"), false, "a quote alone answers nothing");
  // Buttons: an English «No» label is a no, «Yes» a yes.
  assert.equal(consentOf({ answered: true, answer: "No", selected: ["No"] }), false);
  assert.equal(consentOf({ answered: true, answer: "Yes", selected: ["Yes"] }), true);
});

test("isOwnerOrder: English orders count, a bare yes-word inside a message or a question does not", () => {
  for (const t of ["go ahead and give him access", "give her access to the namespace", "can you merge it?", "please merge it", "yes, do it", "دسترسی بهش بده", "میشه دسترسی بدی بهشون؟"]) {
    assert.equal(isOwnerOrder(t), true, t);
  }
  for (const t of ["did you merge it?", "yes?", "بله؟", "مرجش کردی؟", "don't merge it", "not yet", "دیروز بهش گفتم بله ولی ببین چی شد", "انجام نشد"]) {
    assert.equal(isOwnerOrder(t), false, t);
  }
});

function recorder() {
  const rows = [];
  return { rows, recordApproval: (row) => rows.push(row), appendEvent() {} };
}

async function answerGated(answer) {
  forgetDecisions();
  const asks = createAsks({ log: null });
  const store = recorder();
  let merged = 0;
  const tools = { gitlab_mr: { async execute() { merged += 1; return { content: [] }; } } };
  const guarded = guardTools(tools, { chatId: "c-en", asks, store, caller: "team" });
  const pending = guarded.gitlab_mr.execute({ action: "merge", project: "x", iid: 1 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(asks.isWaiting("c-en"), true);
  assert.equal(asks.answer("c-en", { answer }), true);
  const out = await pending;
  forgetDecisions();
  return { merged, out, decision: store.rows.at(-1)?.decision };
}

test("a typed English «yes, go ahead» approves a pending guard card the same way «بله» does", async () => {
  const fa = await answerGated("بله");
  const en = await answerGated("yes, go ahead");
  assert.deepEqual([fa.merged, fa.decision], [1, "approved"]);
  assert.deepEqual([en.merged, en.decision], [1, "approved"]);
});

test("a typed «no» / «not yet» / «nope» refuses the pending card, and «should I?» is a clarification", async () => {
  for (const answer of ["no", "not yet", "nope", "don't", "فعلاً نه"]) {
    const r = await answerGated(answer);
    assert.equal(r.merged, 0, answer);
    assert.equal(r.decision, "denied", answer);
    assert.equal(r.out.isError, true, answer);
  }
  const q = await answerGated("should I approve?");
  assert.equal(q.merged, 0);
  assert.equal(q.decision, "clarify");
});

test("an English yes to the agent's question is remembered for the handoff like «بله»", async () => {
  const { OWNER_YES_KEY } = await import("../src/asks.mjs");
  for (const [answer, kept] of [["yes, go ahead", true], ["بله", true], ["not yet", false], ["yes?", false]]) {
    const kv = new Map();
    const store = { getKv: (k) => kv.get(k) ?? null, setKv: (k, v) => kv.set(k, v), getChat: () => ({ id: "p", caller: "peer:x" }), appendEvent() {} };
    const asks = createAsks({ store, log: null });
    const asked = asks.tool("p").execute({ question: "push to master for mohr?", options: [{ label: "Yes" }, { label: "No" }] });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(asks.answer("p", { answer }), true);
    await asked;
    assert.equal(Boolean(kv.get(OWNER_YES_KEY("p"))), kept, answer);
  }
});

test("an owner order covers only the first kind of gated call it is used for", async () => {
  forgetDecisions();
  let asked = 0;
  const asks = { confirm: async () => { asked += 1; return { answered: true, answer: "no" }; } };
  const store = recorder();
  const ran = [];
  const tool = (name) => ({ async execute() { ran.push(name); return { content: [] }; } });
  const guarded = guardTools({ gitlab_mr: tool("gitlab_mr"), mikrotik_remove: tool("mikrotik_remove") }, { chatId: "o-en", asks, store, caller: "team" });
  assert.equal(noteOwnerOrder(store, "o-en", "go ahead and merge it"), true);
  await guarded.gitlab_mr.execute({ action: "merge", project: "x", iid: 1 });
  await guarded.gitlab_mr.execute({ action: "merge", project: "x", iid: 2 });
  assert.deepEqual(ran, ["gitlab_mr", "gitlab_mr"]);
  assert.equal(asked, 0);
  assert.equal(store.rows.at(-1).decision, "owner-ordered");
  // An unrelated irreversible call in the same chain still asks.
  const out = await guarded.mikrotik_remove.execute({ id: "*1" });
  assert.equal(asked, 1);
  assert.equal(out.isError, true);
  assert.deepEqual(ran, ["gitlab_mr", "gitlab_mr"]);
  // A typed «stop» takes the live order back.
  assert.equal(noteOwnerOrder(store, "o-en", "stop, don't merge anything else"), false);
  await guarded.gitlab_mr.execute({ action: "merge", project: "x", iid: 3 });
  assert.equal(asked, 2);
  assert.deepEqual(ran, ["gitlab_mr", "gitlab_mr"]);
  forgetDecisions();
});
