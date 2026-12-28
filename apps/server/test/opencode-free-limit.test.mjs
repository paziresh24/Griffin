import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { it } from "node:test";
import { createOpenCodeProvider } from "../src/providers/opencode.mjs";

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.exitCode = null;
  child.kill = () => setImmediate(() => child.emit("close", null));
  return child;
}

// A free model's spent allowance stopped a chat for good: «Free usage limit reached. Connect a provider or
// subscribe to OpenCode Go to keep going, or switch models.» came as a 429 «rate limit» that never moves on.
it("a spent free allowance is a plan limit that moves the chat", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-ocfree-"));
  let message = "";
  const spawnImpl = () => {
    const child = fakeChild();
    setImmediate(() => {
      child.stdout.write(JSON.stringify({ type: "step_start", sessionID: "ses_1" }) + "\n");
      child.stdout.write(JSON.stringify({ type: "error", error: { name: "APIError", data: { message, statusCode: 429 } } }) + "\n");
      child.stdout.end();
      child.exitCode = 0;
      child.emit("close", 0);
    });
    return child;
  };
  try {
    const oc = createOpenCodeProvider({ id: "openai-opencode", dataDir: tmp, defaultModel: "opencode/deepseek-v4.1-flash-free", spawnImpl });
    message = "Internal error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.";
    const spent = await (await oc.create({}).send("hi")).wait();
    assert.equal(spent.status, "error");
    assert.equal(spent.error.code, "plan_limit");
    assert.equal(spent.error.autoFallback, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
