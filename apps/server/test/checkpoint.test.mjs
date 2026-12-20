import test from "node:test";
import assert from "node:assert/strict";
import { buildCheckpoint } from "../src/checkpoint.mjs";

const user = (text) => ({ role: "user", content: text });
const call = (id, name, args) => ({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const result = (id, content) => ({ role: "tool", tool_call_id: id, content });

test("an empty or chatter-only middle gives an empty checkpoint", () => {
  assert.equal(buildCheckpoint([]).text, "");
  assert.equal(buildCheckpoint(undefined).text, "");
  assert.equal(buildCheckpoint([{ role: "assistant", content: "باشه" }]).text, "");
});

test("the goal is the last thing a person asked inside the compacted part", () => {
  const { text } = buildCheckpoint([user("اول این را بکن"), { role: "assistant", content: "انجام شد" }, user("حالا دیپلوی را چک کن")]);
  assert.match(text, /هدف فعلی/);
  assert.match(text, /دیپلوی را چک کن/);
  assert.doesNotMatch(text, /اول این را بکن/);
});

test("a system nudge is never the goal, alone or joined to the person's message", () => {
  const { text } = buildCheckpoint([
    user("دیپلوی سرویس پرداخت را چک کن"),
    { role: "assistant", content: "" },
    user("[تذکر سیستمی] بیش از ده فراخوانی ابزار بدون هیچ متنی گذشته است."),
  ]);
  assert.match(text, /دیپلوی سرویس پرداخت/);
  assert.doesNotMatch(text, /تذکر سیستمی/);
  const joined = buildCheckpoint([user("لاگ‌های nginx را بخوان\n\n[تذکر سیستمی] نوبت قبلی بدون متن تمام شد.")]).text;
  assert.match(joined, /لاگ‌های nginx/);
  assert.doesNotMatch(joined, /تذکر سیستمی/);
});

test("urls, paths, MR numbers, branches and commit ids are kept, once each", () => {
  const messages = [
    user("MR !681 و !681 را ببین: https://gitlab.example.com/acme/app/-/merge_requests/681"),
    call("c1", "gitlab_file", { path: "apps/server/src/index.mjs", ref: "feat/f83a7b67" }),
    result("c1", "commit ecf0979ee36c در /srv/griffin/data/db.sqlite"),
  ];
  const { text, stats } = buildCheckpoint(messages);
  const resources = text.split("\n").find((line) => line.startsWith("شناسه‌ها")) || "";
  assert.match(resources, /!681/);
  assert.equal((resources.match(/!681/g) || []).length, 1);
  assert.match(text, /https:\/\/gitlab\.example\.com\/acme\/app/);
  assert.match(text, /feat\/f83a7b67/);
  assert.match(text, /ecf0979ee36c/);
  assert.match(text, /\/srv\/griffin\/data\/db\.sqlite/);
  assert.ok(stats.resources >= 5);
});

test("a plain word that only looks like hex is not taken for a commit id", () => {
  const { text } = buildCheckpoint([user("deadbeef is a word but facade and decade are too; 12345678 is just digits")]);
  const resources = text.split("\n").find((line) => line.startsWith("شناسه‌ها")) || "";
  assert.equal(resources, "", "no id-like token was found");
});

test("a question to a person with no answer in this part is listed as open; an answered one is not", () => {
  const open = buildCheckpoint([call("a1", "ask_owner", { question: "مرج کنم؟" })]);
  assert.match(open.text, /پرسش‌های بی‌پاسخ/);
  assert.match(open.text, /ask_owner/);
  assert.equal(open.stats.openAsks, 1);
  const closed = buildCheckpoint([call("a1", "ask_owner", { question: "مرج کنم؟" }), result("a1", '{"answered":true,"answer":"بله"}')]);
  assert.equal(closed.stats.openAsks, 0);
  assert.doesNotMatch(closed.text, /پرسش‌های بی‌پاسخ/);
});

test("tool errors are listed as failures, successful calls as confirmed — never the other way round", () => {
  const messages = [
    call("e1", "kube_get", { name: "pods" }),
    result("e1", '{"error":"forbidden"}'),
    call("s1", "http_check", { url: "https://example.com" }),
    result("s1", '{"status":200}'),
  ];
  const { text, stats } = buildCheckpoint(messages);
  assert.equal(stats.failures, 1);
  assert.equal(stats.confirmed, 1);
  assert.match(text, /آخرین خطاهای ابزار: kube_get/);
  assert.match(text, /بدون خطا[^\n]*http_check/);
  assert.doesNotMatch(text.split("\n").find((l) => l.includes("بدون خطا")) || "", /kube_get/);
});

test("the block is bounded however long the middle is", () => {
  const messages = [];
  for (let i = 0; i < 400; i += 1) {
    messages.push(call(`c${i}`, "gitlab_file", { path: `/srv/app/file-${i}.mjs` }));
    messages.push(result(`c${i}`, `ok /srv/app/file-${i}.mjs https://example.com/page/${i}`));
  }
  const { text } = buildCheckpoint(messages);
  assert.ok(text.length < 9000, `bounded (${text.length})`);
});

test("a branch under this install's own prefix (GIT_BRANCH_PREFIX) is kept too", () => {
  const before = process.env.GRIFFIN_GIT_BRANCH_PREFIX;
  process.env.GRIFFIN_GIT_BRANCH_PREFIX = "nila";
  try {
    const { text } = buildCheckpoint([user("شاخهٔ nila/ab12cd34 و other/ab12cd34 را ببین")]);
    const resources = text.split("\n").find((line) => line.startsWith("شناسه‌ها")) || "";
    assert.match(resources, /nila\/ab12cd34/);
    assert.doesNotMatch(resources, /other\/ab12cd34/);
  } finally {
    if (before === undefined) delete process.env.GRIFFIN_GIT_BRANCH_PREFIX;
    else process.env.GRIFFIN_GIT_BRANCH_PREFIX = before;
  }
});
