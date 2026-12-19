import test from "node:test";
import assert from "node:assert/strict";
import { runAction, actionError } from "../src/action.js";

const spy = () => {
  const calls = { ok: [], err: [] };
  return { calls, notify: { success: (m) => calls.ok.push(m), error: (m, o) => calls.err.push([m, o]) } };
};

test("runAction: success resolves ok and says okText", async () => {
  const { calls, notify } = spy();
  const r = await runAction(async (a) => a + 1, [1], { okText: "انجام شد", notify });
  assert.deepEqual(r, { ok: true, value: 2 });
  assert.deepEqual(calls.ok, ["انجام شد"]);
  assert.equal(calls.err.length, 0);
});

test("runAction: failure is never silent and offers a retry that runs the same action", async () => {
  const { calls, notify } = spy();
  let n = 0;
  const r = await runAction(async () => {
    n += 1;
    if (n === 1) throw Object.assign(new Error("boom"), { status: 500 });
    return "second";
  }, [], { failText: "ذخیره نشد", notify });
  assert.equal(r.ok, false);
  assert.equal(calls.err.length, 1);
  assert.match(calls.err[0][0], /ذخیره نشد — boom/);
  const again = await calls.err[0][1].action.onClick();
  assert.deepEqual(again, { ok: true, value: "second" });
});

test("runAction: quiet and aborted failures don't toast", async () => {
  const { calls, notify } = spy();
  await runAction(async () => { throw new Error("x"); }, [], { quiet: true, notify });
  await runAction(async () => { throw Object.assign(new Error("a"), { name: "AbortError" }); }, [], { notify });
  assert.equal(calls.err.length, 0);
});

test("actionError: network failure reads as a connection problem", () => {
  assert.match(actionError(new TypeError("Failed to fetch")), /ارتباط/);
  assert.equal(actionError(Object.assign(new Error("نه"), { status: 400 })), "نه");
});
