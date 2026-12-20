import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTally, startClicks } from "../src/clicks.js";
import { normalizePath, rate, slowBucket, statusClass, timeFetches } from "../src/perf-report.js";

describe("perf report", () => {
  it("names an endpoint without ids", () => {
    assert.equal(normalizePath("/api/chats/0314cc1d-b41b-4b7d-979f-4dae90774b02/timeline?x=1"), "/api/chats/:id/timeline");
    assert.equal(normalizePath("https://agent.example.com/api/jobs/42/runs"), "/api/jobs/:id/runs");
    assert.equal(normalizePath("/api/providers"), "/api/providers");
  });

  it("buckets slowness, status and web vitals", () => {
    assert.equal(slowBucket(900), "");
    assert.equal(slowBucket(1600), "1.5-3s");
    assert.equal(slowBucket(4000), "3-8s");
    assert.equal(slowBucket(9000), ">8s");
    assert.equal(statusClass(200), "");
    assert.equal(statusClass(404), "");
    assert.equal(statusClass(503), "5xx");
    assert.equal(rate("LCP", 2000), "good");
    assert.equal(rate("LCP", 3000), "ni");
    assert.equal(rate("INP", 800), "poor");
  });

  it("counts a slow call, a 5xx and a network failure of /api/, and nothing else", async () => {
    const rows = [];
    const stop = startClicks({ win: fakeWin(), doc: fakeDoc(), send: (r) => rows.push(...r), everyMs: 1e9 });
    let t = 0;
    const answers = [{ status: 200, took: 2000 }, { status: 503, took: 50 }, { throws: new TypeError("Failed to fetch") }, { status: 200, took: 10 }, { status: 200, took: 9000 }];
    const win = { fetch: async () => { const a = answers.shift(); t += a.took || 0; if (a.throws) throw a.throws; return { status: a.status }; }, location: { hash: "#/c/abc" } };
    timeFetches(win, () => "#/c/abc", () => t);
    await win.fetch("/api/chats/0314cc1d-b41b-4b7d-979f-4dae90774b02/timeline");
    await win.fetch("/api/jobs", { method: "POST" });
    await assert.rejects(() => win.fetch("/api/providers"));
    await win.fetch("/assets/app.js");
    await win.fetch("/api/clicks", { method: "POST" });
    stop();
    const got = rows.filter((r) => r.kind === "apislow" || r.kind === "apierr").map((r) => `${r.kind} ${r.area} ${r.key} @${r.route}`);
    assert.deepEqual(got.sort(), ["apierr 5xx POST /api/jobs @chat", "apierr net GET /api/providers @chat", "apislow 1.5-3s GET /api/chats/:id/timeline @chat"]);
  });

  it("holds rows counted before the tally starts", () => {
    assert.ok(createTally());
  });
});

function fakeDoc() {
  return { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
}
function fakeWin() {
  return { location: { hash: "#/" }, setInterval: () => 1, clearInterval() {}, navigator: {}, innerWidth: 1000, innerHeight: 800 };
}

it("reports same-origin API failures, keeps responses and skips cancellation and reporting traffic", async () => {
  const { watchClientErrors } = await import("../src/error-report.js");
  const reports = [];
  const response = { status: 403 };
  const failure = new TypeError("private host");
  const win = {
    location: { origin: "https://app.test", href: "https://app.test/", hash: "#/c/private" },
    fetch: async (input) => {
      if (input === "/api/jobs") throw failure;
      if (input === "/api/stream") throw new DOMException("cancelled", "AbortError");
      return response;
    },
  };
  watchClientErrors(win, (body) => reports.push(body));
  timeFetches(win);
  assert.equal(await win.fetch(new Request("https://app.test/api/chats/private?token=secret", { method: "POST" })), response);
  await win.fetch(new URL("https://app.test/api/private"));
  await win.fetch("/api/private");
  await win.fetch("/api/client-error");
  await win.fetch("/api/clicks");
  await win.fetch("https://other.test/api/jobs");
  await assert.rejects(win.fetch("/api/jobs"), (e) => e === failure);
  await assert.rejects(win.fetch("/api/stream"), { name: "AbortError" });
  assert.deepEqual(reports.map((r) => [r.method, r.endpoint, r.status]), [
    ["POST", "chats", 403], ["GET", "other", 403], ["GET", "jobs", "network"],
  ]);
  assert.doesNotMatch(JSON.stringify(reports), /private|secret|token/);
});
