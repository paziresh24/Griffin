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
});
