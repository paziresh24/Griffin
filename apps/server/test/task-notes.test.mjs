import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { endedTask, outputTail } from "../src/task-notes.mjs";

const store = { db: { prepare: () => ({ all: () => [{ data: JSON.stringify({ callId: "toolu_1", args: { command: "npm test" } }) }] }) } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-notes-"));
const file = (text) => {
  const at = path.join(dir, `${Math.random()}.output`);
  fs.writeFileSync(at, text);
  return at;
};
const task = { id: "b1", description: "tests", type: "local_bash", toolUseId: "toolu_1" };

test("a failed shell keeps its command, exit code and output", () => {
  const end = { task, status: "failed", summary: 'Background command "tests" failed with exit code 3', outputFile: file("one\ntwo\n") };
  assert.deepEqual(endedTask(store, { id: "c1" }, end), { id: "b1", name: "tests", type: "local_bash", status: "failed", exitCode: 3, command: "npm test", output: "one\ntwo" });
  assert.equal(endedTask(store, { id: "c1", caller: "peer" }, end).output, undefined, "only in the owner's own chats");
  assert.equal(endedTask(store, { id: "c1" }, { ...end, status: "completed", summary: 'Background command "tests" completed (exit code 0)' }).exitCode, undefined);
});

test("an agent's end keeps what it said, not its transcript", () => {
  const out = endedTask(store, { id: "c1" }, { task: { ...task, type: "local_agent" }, status: "completed", summary: "found two bugs", outputFile: file("{}") });
  assert.equal(out.summary, "found two bugs");
  assert.equal(out.output, undefined);
});

test("a long log keeps its end; a missing file is no error", () => {
  const out = outputTail(file(`${"line of the log\n".repeat(3_000)}last`));
  assert.ok(out.cut && out.output.endsWith("last") && out.output.length <= 4_000);
  assert.deepEqual(outputTail("/nowhere/x.output"), {});
});
