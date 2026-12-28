import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalTools, longWait, LONG_WAIT_REFUSAL } from "../src/providers/local-tools.mjs";

test("long foreground waits and wait loops are caught; short pauses are not", () => {
  for (const cmd of ["sleep 120; echo ok", "sleep 2m", "sleep 45; echo a; sleep 30", "until curl -s x; do sleep 5; done", "while true; do kubectl get pods; sleep 10; done", "watch -n 5 kubectl get pods", "for i in $(seq 1 24); do curl -s x; sleep 20; done", "sleep 1h"]) {
    assert.ok(longWait(cmd), cmd);
  }
  for (const cmd of ["sleep 5 && kubectl get pods", "sleep 30; curl -s localhost:3000/healthz", "ls -la", "git log --oneline -3", "echo sleepy"]) {
    assert.equal(longWait(cmd), null, cmd);
  }
});

test("the Bash tool refuses a long sleep with the way to wait instead, and runs a short one", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-longwait-"));
  const tools = createLocalTools({ cwd: dir });
  const refused = await tools.Bash.execute({ command: "sleep 120; echo done" }, {});
  assert.ok(refused.isError);
  assert.match(JSON.stringify(refused), /later/);
  assert.ok(LONG_WAIT_REFUSAL.includes("end your turn"));
  const ran = await tools.Bash.execute({ command: "sleep 0.1; echo hi" }, {});
  assert.ok(!ran.isError, JSON.stringify(ran));
  assert.match(JSON.stringify(ran), /hi/);
  fs.rmSync(dir, { recursive: true, force: true });
});
