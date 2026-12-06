import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { cookieProblem, authUserOf, portOfBaseUrl, nextPort, geminiWebBaseUrl, createGeminiWebSidecars, findBinary } from "../src/gemini-web.mjs";

const COOKIE = "SID=a; __Secure-1PSID=b; __Secure-1PSIDTS=c";

test("a cookie needs both session cookies and one line", () => {
  assert.equal(cookieProblem(COOKIE), null);
  assert.match(cookieProblem(""), /خالی/);
  assert.match(cookieProblem("SID=a; __Secure-1PSID=b"), /1PSIDTS/);
  assert.match(cookieProblem("SID=a; __Secure-1PSIDTS=c"), /1PSID\b/);
  assert.match(cookieProblem(`${COOKIE}\nx=y`), /یک خط/);
});

test("the account slot is read from a number or a /u/N/ path, empty for the default account", () => {
  assert.equal(authUserOf("2"), "2");
  assert.equal(authUserOf("https://gemini.google.com/u/3/app"), "3");
  assert.equal(authUserOf(""), "");
  assert.equal(authUserOf(undefined), "");
  assert.equal(authUserOf("abc"), "");
});

test("ports: only a local port in the range names a copy, and the next free one is chosen", () => {
  assert.equal(portOfBaseUrl(geminiWebBaseUrl(4991)), 4991);
  assert.equal(portOfBaseUrl("https://api.openai.com/v1"), null);
  assert.equal(portOfBaseUrl("http://127.0.0.1:11434/v1"), null);
  assert.equal(nextPort([]), 4990);
  assert.equal(nextPort([4990, 4991]), 4992);
  assert.equal(nextPort(Array.from({ length: 40 }, (_, i) => 4990 + i)), null);
});

function fakeSpawn() {
  const calls = [];
  const impl = (bin, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      setImmediate(() => child.emit("exit", null, "SIGTERM"));
    };
    calls.push({ bin, opts, child });
    return child;
  };
  return { impl, calls };
}

test("sync starts a copy per account with the cookie in its environment only, restarts on a new cookie and stops a removed account", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  let list = [{ id: "openai-a", port: 4990, cookie: COOKIE, authUser: "2" }];
  const sc = createGeminiWebSidecars({ accounts: () => list, bin: "/bin/fake", dataDir, log: { warn() {} }, spawnImpl: impl, env: { PATH: "/usr/bin", HTTPS_PROXY: "http://p:1", SECRET_TOKEN: "no" } });
  assert.deepEqual(sc.sync().started, ["openai-a"]);
  assert.equal(calls[0].opts.env.GEMINI_COOKIES, COOKIE);
  assert.equal(calls[0].opts.env.GEMINI_AUTH_USER, "2");
  assert.equal(calls[0].opts.env.PORT, "4990");
  assert.equal(calls[0].opts.env.SECRET_TOKEN, undefined);
  assert.equal(calls[0].opts.env.NO_PROXY, "127.0.0.1,localhost");
  assert.deepEqual(sc.sync().started, [], "nothing changed: no second copy");
  list = [{ ...list[0], cookie: `${COOKIE}; x=1` }];
  const r = sc.sync();
  assert.deepEqual(r.stopped, ["openai-a"]);
  assert.deepEqual(r.started, ["openai-a"]);
  assert.equal(calls[0].child.killed, true);
  list = [];
  assert.deepEqual(sc.sync().stopped, ["openai-a"]);
  assert.deepEqual(sc.ids(), []);
});

test("an account with a bad cookie is not started, and a missing binary is reported", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  const bad = createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: "nope" }], bin: "/bin/fake", dataDir, spawnImpl: impl });
  assert.deepEqual(bad.sync().started, []);
  const none = createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: COOKIE }], bin: null, dataDir, spawnImpl: impl });
  assert.equal(none.sync().missingBinary, true);
  assert.equal(calls.length, 0);
});

test("a copy that dies is started again by the next sync, and its log line hides the cookie", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  const lines = [];
  const sc = createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: COOKIE }], bin: "/bin/fake", dataDir, log: { warn: (l) => lines.push(l) }, spawnImpl: impl });
  sc.sync();
  calls[0].child.stderr.emit("data", "auth failed __Secure-1PSID=abcdef\n");
  calls[0].child.emit("exit", 1, null);
  assert.ok(lines[0].includes("[cookie]") && !lines[0].includes("abcdef"));
  assert.deepEqual(sc.sync().started, ["openai-a"]);
});

test("findBinary prefers GEMINI_WEB_BIN and returns null when nothing is executable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const bin = path.join(dir, "x");
  fs.writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(findBinary({ dataDir: dir, env: { GEMINI_WEB_BIN: bin } }), bin);
  assert.equal(findBinary({ dataDir: dir, env: {} }), null);
});
