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

// opencode 1.x on a refused free request: the error goes only to its log (stderr with --print-logs), no json
// error, and the process stays up. The turn ended only when someone stopped it.
it("a spent free allowance seen only on stderr ends the run as a plan limit instead of hanging", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-ocfree-"));
  let args = [];
  let killed = false;
  const spawnImpl = (_bin, a) => {
    args = a;
    const child = fakeChild();
    child.kill = () => {
      killed = true;
      setImmediate(() => {
        child.stdout.end();
        child.emit("close", null);
      });
    };
    setImmediate(() => child.stderr.write('timestamp=x level=ERROR message="stream error" error.error="AI_APICallError: Free usage limit reached. Free models work in OpenCode; subscribe to OpenCode Go to keep going"\n'));
    return child; // never exits by itself
  };
  try {
    const oc = createOpenCodeProvider({ id: "openai-opencode", dataDir: tmp, defaultModel: "opencode/deepseek-v4.1-flash-free", spawnImpl });
    const result = await (await oc.create({}).send("hi")).wait();
    assert.ok(args.includes("--print-logs"), "opencode is asked to print its errors to stderr");
    assert.equal(killed, true, "the stuck process is ended");
    assert.equal(result.status, "error");
    assert.equal(result.error.code, "plan_limit");
    assert.equal(result.error.autoFallback, true);
    assert.match(result.error.message, /Free usage limit reached/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 2026-12-29: a picture sent to an OpenCode chat (Gemini, the free models) never reached the model.
it("the owner's pictures go to opencode as attached files, after the message", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-ocimg-"));
  let args = [];
  let bytes = null;
  const spawnImpl = (_bin, a) => {
    args = a;
    const at = a.indexOf("-f");
    bytes = at >= 0 ? fs.readFileSync(a[at + 1]) : null;
    const child = fakeChild();
    setImmediate(() => {
      child.stdout.write(JSON.stringify({ type: "text", part: { id: "p1", text: "a cat" } }) + "\n");
      child.stdout.end();
      child.exitCode = 0;
      child.emit("close", 0);
    });
    return child;
  };
  try {
    const oc = createOpenCodeProvider({ id: "openai-opencode", dataDir: tmp, defaultModel: "opencode/deepseek-v4.1-flash-free", spawnImpl });
    const result = await (await oc.create({}).send({ text: "what is this?", images: [{ data: Buffer.from("PNGDATA").toString("base64"), mimeType: "image/png" }], files: [{ name: "Q3 report.pdf", mimeType: "application/pdf", data: Buffer.from("%PDF").toString("base64") }] })).wait();
    assert.equal(result.status, "finished");
    const at = args.indexOf("-f");
    assert.ok(at > args.indexOf("what is this?"), "the file comes after the message, so -f cannot take the message");
    assert.match(args[at + 1], /picture-1\.png$/);
    assert.equal(String(bytes), "PNGDATA");
    assert.match(args[args.lastIndexOf("-f") + 1], /1-Q3_report\.pdf$/, "the PDF is attached too, its name kept");
    await new Promise((resolve) => setTimeout(resolve, 50)); // the turn's cleanup runs right after wait() settles
    assert.equal(fs.existsSync(args[at + 1]), false, "removed with the turn");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
