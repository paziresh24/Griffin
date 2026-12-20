import test from "node:test";
import assert from "node:assert/strict";
import { workCaseView } from "../src/work-case.js";

test("RefChips reads the case from the API's {workCase} shape (chat_id / chat_title / body)", () => {
  const api = {
    workCase: {
      id: "wc_1",
      title: "MR !4497",
      status: "open",
      links: [
        { chat_id: "me", chat_title: "این گفتگو", role: "owner" },
        { chat_id: "c2", chat_title: "ایجنت رضایی", role: "peer" },
      ],
      entries: [{ id: 1, chat_id: "c2", body: "پایپ‌لاین سبز شد", author_label: "ایجنت رضایی" }],
    },
  };
  const view = workCaseView(api, "me");
  assert.equal(view.workCase.title, "MR !4497");
  assert.deepEqual(view.links, [{ chatId: "c2", title: "ایجنت رضایی", role: "peer" }]);
  assert.deepEqual(view.entries, [{ id: 1, text: "پایپ‌لاین سبز شد", by: "ایجنت رضایی" }]);
  assert.deepEqual(workCaseView({ workCase: null }, "me"), { workCase: null, links: [], entries: [] });
  assert.deepEqual(workCaseView(null, "me").links, []);
});
