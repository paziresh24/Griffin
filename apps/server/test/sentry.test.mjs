import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSentry, frames, parseDsn } from "../src/sentry.mjs";

const DSN = "https://abc123@sentry.example.ir/7";

describe("sentry", () => {
  it("parses the DSN into the envelope endpoint", () => {
    assert.deepEqual(parseDsn(DSN), { key: "abc123", endpoint: "https://sentry.example.ir/api/7/envelope/", host: "sentry.example.ir" });
    assert.equal(parseDsn("nope"), null);
    assert.equal(parseDsn(""), null);
  });

  it("is off without a DSN and sends nothing", async () => {
    let calls = 0;
    const s = createSentry({ dsn: "", fetchImpl: async () => { calls += 1; return { ok: true }; } });
    assert.equal(s.enabled, false);
    assert.equal(await s.captureException(new Error("x")), false);
    assert.equal(calls, 0);
  });

  it("posts an envelope with the release, omits raw diagnostics and throttles repeats", async () => {
    const posts = [];
    let t = 0;
    const s = createSentry({ dsn: DSN, release: "abc", install: "h", now: () => t, fetchImpl: async (url, init) => { posts.push({ url, init }); return { ok: true }; } });
    assert.equal(await s.captureException(new Error("boom sk-abcdefghijklmnop1234")), true);
    assert.equal(await s.captureException(new Error("boom sk-abcdefghijklmnop1234")), false, "same error inside a minute");
    t += 61_000;
    assert.equal(await s.captureException(new Error("boom sk-abcdefghijklmnop1234")), true);
    assert.equal(posts.length, 2);
    assert.equal(posts[0].url, "https://sentry.example.ir/api/7/envelope/");
    assert.match(posts[0].init.headers["x-sentry-auth"], /sentry_key=abc123/);
    const lines = posts[0].init.body.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines[2].release, "abc");
    assert.equal(lines[2].server_name, "h");
    assert.ok(!JSON.stringify(lines[2]).includes("sk-abcdefghijklmnop1234"));
    assert.ok(!JSON.stringify(lines[2]).includes("boom"));
    assert.equal(await s.captureRunFailure("private chat text followed by ETIMEDOUT"), true);
    assert.ok(!posts[2].init.body.includes("private chat text"));
    assert.match(posts[2].init.body, /Griffin run failed \(timeout\)/);
    assert.equal(s.stats().sent, 3);
  });

  it("counts a failed post and never throws", async () => {
    const s = createSentry({ dsn: DSN, fetchImpl: async () => { throw new Error("net"); } });
    assert.equal(await s.captureRunFailure("run failed: x"), false);
    assert.equal(s.stats().failed, 1);
  });

  it("turns a stack into frames, oldest first", () => {
    const f = frames("Error: x\n    at foo (/a/apps/server/src/b.mjs:10:5)\n    at /a/apps/server/src/c.mjs:3:1\n    at /private/customer.mjs:9:1");
    assert.deepEqual(f.map((x) => x.lineno), [3, 10]);
  });

  it("sends a browser error in a fixed shape, bundle frames only, and throttles repeats", async () => {
    const posts = [];
    let t = 0;
    const s = createSentry({ dsn: DSN, release: "abc", install: "h", now: () => t, fetchImpl: async (url, init) => { posts.push(JSON.parse(init.body.split("\n")[2])); return { ok: true }; } });
    const err = { type: "TypeError", message: "x is undefined", frames: [{ file: "index-abc12345.js", line: 10, col: 5 }, { file: "vendor-xyz12345.js", line: 2, col: 1 }], route: "chat" };
    assert.equal(await s.captureClient(err), true);
    assert.equal(await s.captureClient(err), false, "same error inside a minute");
    const ev = posts[0];
    assert.equal(ev.tags.kind, "frontend");
    assert.equal(ev.tags.route, "chat");
    assert.equal(ev.exception.values[0].type, "TypeError");
    assert.deepEqual(ev.exception.values[0].stacktrace.frames.map((f) => f.filename), ["vendor-xyz12345.js", "index-abc12345.js"]);
    assert.equal(await s.captureClient({ type: "Weird", message: "m".repeat(500), frames: [], route: "home" }), true);
    assert.equal(posts[1].exception.values[0].type, "Error", "an unknown type is the generic one");
    assert.equal(ev.platform, "javascript");
    assert.equal(posts[1].exception.values[0].value, undefined);
    assert.ok(!JSON.stringify(ev).includes("x is undefined"));
    await s.captureClient({ route: "private-page", frames: [{ file: "private-data.js", line: 1, col: 1 }] });
    assert.equal(posts[2].tags.route, "other");
    assert.deepEqual(posts[2].exception.values[0].stacktrace.frames, []);
  });
});

it("validates browser failure metadata and separates API and console events", async () => {
  const events = [];
  const s = createSentry({ dsn: DSN, fetchImpl: async (_, init) => {
    events.push(JSON.parse(init.body.split("\n")[2]));
    return { ok: true };
  } });
  const api = { source: "api", endpoint: "chats", method: "POST", status: 503, message: "private" };
  assert.equal(await s.captureClient(api), true);
  assert.equal(await s.captureClient(api), false);
  assert.equal(await s.captureClient({ ...api, status: 200 }), false);
  assert.equal(await s.captureClient({ ...api, endpoint: "private", method: "private", status: "network" }), true);
  assert.equal(await s.captureClient({ source: "console", type: "Error", message: "private" }), true);
  assert.equal(events[0].message.formatted, "API POST /api/chats (503)");
  assert.equal(events[1].tags.endpoint, "other");
  assert.equal(events[2].tags.source, "console");
  assert.doesNotMatch(JSON.stringify(events), /private/);
});
