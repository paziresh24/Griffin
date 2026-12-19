import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { parseCookieHeader, cookiesForContext, messagesToPrompt, isStable, parseProxy, startRelay, createServer, BROWSER_MODELS, DEFAULT_BROWSER_MODEL, AuthError, cleanChromiumLocks, shouldSeedProfile, markProfileSeeded } from "../src/gemini-browser.mjs";

test("cookie header -> list; values may contain '='", () => {
  assert.deepEqual(parseCookieHeader("a=1; b=x=y; =bad; c="), [
    { name: "a", value: "1" },
    { name: "b", value: "x=y" },
    { name: "c", value: "" },
  ]);
  const [c] = cookiesForContext("SID=abc");
  assert.equal(c.domain, ".google.com");
  assert.equal(c.secure, true);
});

test("messages become one prompt: a lone user text stays as it is, a conversation is labelled", () => {
  assert.equal(messagesToPrompt([{ role: "user", content: "hi" }]), "hi");
  const p = messagesToPrompt([
    { role: "system", content: "be brief" },
    { role: "user", content: [{ type: "text", text: "q1" }] },
    { role: "assistant", content: "a1" },
    { role: "user", content: "q2" },
  ]);
  assert.match(p, /\[Instructions\]\nbe brief/);
  assert.match(p, /\[User\]\nq1/);
  assert.match(p, /\[Assistant\]\na1/);
  assert.match(p, /\[User\]\nq2$/);
});

test("a reply is done when its text stopped changing for three polls and is not empty", () => {
  assert.equal(isStable(["a", "ab", "ab"]), false);
  assert.equal(isStable(["", "", ""]), false);
  assert.equal(isStable(["ab", "ab", "ab"]), true);
  assert.equal(isStable(["x\u0000working", "x\u0000working", "x\u0000working"]), true, "a polled 'working' text never differs from itself, so the caller must not treat it as final");
});

test("proxy url parsing: socks5 with a login, 'direct' and empty mean none, others are refused", () => {
  assert.deepEqual(parseProxy("socks5://u:p%40ss@10.0.0.1:10808"), { host: "10.0.0.1", port: 10808, user: "u", pass: "p@ss" });
  assert.equal(parseProxy("direct"), null);
  assert.equal(parseProxy(""), null);
  assert.throws(() => parseProxy("http://x:1"), /socks5/);
});

test("the relay tunnels a CONNECT through a SOCKS5 proxy that wants a login", async () => {
  // A tiny SOCKS5 server (user/password) in front of an echo server.
  const echo = net.createServer((s) => s.on("data", (d) => s.write(d)));
  await new Promise((r) => echo.listen(0, "127.0.0.1", r));
  const echoPort = echo.address().port;
  let seen = null;
  const socks = net.createServer((s) => {
    let step = 0;
    s.on("data", (d) => {
      if (step === 0) {
        assert.deepEqual([...d], [5, 2, 0, 2]);
        s.write(Buffer.from([5, 2]));
        step = 1;
      } else if (step === 1) {
        const ul = d[1];
        const user = d.subarray(2, 2 + ul).toString();
        const pl = d[2 + ul];
        const pass = d.subarray(3 + ul, 3 + ul + pl).toString();
        seen = { user, pass };
        s.write(Buffer.from([1, 0]));
        step = 2;
      } else if (step === 2) {
        assert.equal(d[3], 3);
        const hl = d[4];
        const host = d.subarray(5, 5 + hl).toString();
        const port = (d[5 + hl] << 8) | d[6 + hl];
        assert.equal(host, "echo.test");
        assert.equal(port, echoPort);
        const up = net.connect(echoPort, "127.0.0.1", () => {
          s.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          s.pipe(up);
          up.pipe(s);
        });
        step = 3;
      }
    });
  });
  await new Promise((r) => socks.listen(0, "127.0.0.1", r));
  const relay = await startRelay({ host: "127.0.0.1", port: socks.address().port, user: "gemini", pass: "secret" });
  try {
    const got = await new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: relay.port, method: "CONNECT", path: `echo.test:${echoPort}` });
      req.on("connect", (res, socket) => {
        assert.equal(res.statusCode, 200);
        socket.write("ping");
        socket.once("data", (d) => {
          socket.destroy();
          resolve(d.toString());
        });
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(got, "ping");
    assert.deepEqual(seen, { user: "gemini", pass: "secret" });
  } finally {
    relay.close();
    socks.close();
    echo.close();
  }
});

test("the OpenAI-shaped server lists the Gemini 4 picks and answers a chat through the session", async () => {
  const asked = [];
  const session = { ask: async (a) => (asked.push(a), "OK from fake") };
  const server = createServer({ session });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const models = await (await fetch(`${base}/v1/models`)).json();
    assert.deepEqual(models.data.map((m) => m.id), Object.keys(BROWSER_MODELS));
    assert.ok(models.data.some((m) => m.id === "gemini-4-hydrogen"));
    const r = await (await fetch(`${base}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: "gemini-4-neon", messages: [{ role: "user", content: "hi" }] }) })).json();
    assert.equal(r.choices[0].message.content, "OK from fake");
    assert.deepEqual(asked[0], { model: "gemini-4-neon", prompt: "hi" });
    // An unknown model falls back to Auto; an empty prompt is a client error; a failing session is a 502.
    await fetch(`${base}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: "nope", messages: [{ role: "user", content: "x" }] }) });
    assert.equal(asked[1].model, DEFAULT_BROWSER_MODEL);
    assert.equal((await fetch(`${base}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ messages: [] }) })).status, 400);
    const bad = createServer({ session: { ask: async () => { throw new Error("boom"); } } });
    await new Promise((res) => bad.listen(0, "127.0.0.1", res));
    const st = (await fetch(`http://127.0.0.1:${bad.address().port}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }) })).status;
    assert.equal(st, 502);
    bad.close();
    // stream:true answers as server-sent events ending with [DONE].
    const sse = await (await fetch(`${base}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "x" }] }) })).text();
    assert.match(sse, /"content":"OK from fake"/);
    assert.match(sse, /data: \[DONE\]\n\n$/);
  } finally {
    server.close();
  }
});

test("AuthError maps to HTTP 401 (no transient retries) on both chat completions and /healthz?check=session", async () => {
  let signedIn = true;
  const session = {
    ask: async () => {
      if (!signedIn) throw new AuthError("Gemini Web session expired (signed out)");
      return "ok";
    },
    checkSession: async () => {
      if (!signedIn) throw new AuthError("Gemini Web session expired (signed out)");
      return { ok: true, signedIn: true };
    },
  };
  const server = createServer({ session });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const okHealth = await fetch(`${base}/healthz?check=session`);
    assert.equal(okHealth.status, 200);
    assert.equal((await okHealth.json()).signedIn, true);

    signedIn = false;
    const badHealth = await fetch(`${base}/healthz?check=session`);
    assert.equal(badHealth.status, 401);
    const badHealthBody = await badHealth.json();
    assert.equal(badHealthBody.signedIn, false);
    assert.equal(badHealthBody.error.code, "cookie_expired");

    const badChat = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-carbon", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(badChat.status, 401);
    const badChatBody = await badChat.json();
    assert.equal(badChatBody.error.type, "authentication_error");
    assert.match(badChatBody.error.message, /session expired/i);
  } finally {
    server.close();
  }
});

test("persistent profile seeding only re-seeds when the cookie changes, and cleans stale Chromium locks", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-prof-"));
  try {
    fs.writeFileSync(path.join(dir, "SingletonLock"), "x");
    fs.writeFileSync(path.join(dir, "SingletonSocket"), "y");
    cleanChromiumLocks(dir);
    assert.equal(fs.existsSync(path.join(dir, "SingletonLock")), false);
    assert.equal(fs.existsSync(path.join(dir, "SingletonSocket")), false);

    assert.equal(shouldSeedProfile(dir, "SID=1"), true);
    markProfileSeeded(dir, "SID=1");
    assert.equal(shouldSeedProfile(dir, "SID=1"), false, "same cookie across restart keeps rotated browser cookies");
    assert.equal(shouldSeedProfile(dir, "SID=2"), true, "new cookie triggers re-seeding");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
