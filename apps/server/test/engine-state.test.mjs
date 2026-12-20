import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AUTH_RETRY_MS, CREDIT_RETRY_MS, engineState, isCreditError, isFinalAuthError, probeVerdict, rankByState, sameModelNames } from "../src/engine-state.mjs";
import { autoMovesOn, claudeLimitCode } from "../src/plan-fallback.mjs";
import { probeOutcome } from "../src/providers/claude.mjs";
import { classifyEngineError } from "../src/doctor.mjs";
import { createFeedback, feedbackMessage, feedbackReport } from "../src/feedback.mjs";

const NOW = Date.parse("2026-10-18T12:00:00Z");

test("out of credit is told apart from a plan limit", () => {
  assert.ok(isCreditError("Credit balance is too low to access the Anthropic API"));
  assert.ok(isCreditError('{"error":{"code":"insufficient_quota"}}'));
  assert.ok(isCreditError("Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing"));
  assert.ok(!isCreditError("You've hit your weekly limit · resets 3pm"));
  assert.ok(!isCreditError("Error in foo.js:402"));
  // A run that hits it moves on instead of failing in place.
  assert.equal(claudeLimitCode("Credit balance is too low"), "plan_limit");
  assert.ok(autoMovesOn("Credit balance is too low"));
});

test("an account's state: off, no key, credit (retried after a while), limited until its reset, ok", () => {
  assert.equal(engineState({ enabled: false, keyed: true }).state, "off");
  assert.equal(engineState({ enabled: true, keyed: false }).state, "no_key");
  assert.equal(engineState({ enabled: true, keyed: true, creditAt: NOW - 1000, now: NOW }).state, "credit");
  assert.equal(engineState({ enabled: true, keyed: true, creditAt: NOW - CREDIT_RETRY_MS - 1, now: NOW }).state, "ok");
  assert.deepEqual(engineState({ enabled: true, keyed: true, limitedUntil: NOW + 5000, now: NOW }), { state: "limited", until: NOW + 5000 });
  assert.equal(engineState({ enabled: true, keyed: true, limitedUntil: NOW - 1, now: NOW }).state, "ok");
});

test("candidates rank usable first in their own order, limited by soonest reset, credit last", () => {
  const states = {
    a: { state: "credit" },
    b: { state: "limited", until: NOW + 3 * 3600_000 },
    c: { state: "ok" },
    d: { state: "limited", until: NOW + 600_000 },
    e: { state: "ok" },
    f: { state: "off" },
  };
  const list = ["a", "b", "c", "d", "e", "f"].map((provider) => ({ provider }));
  assert.deepEqual(rankByState(list, (id) => states[id]).map((c) => c.provider), ["c", "e", "d", "b", "a", "f"]);
});

test("a probe turn: credit, a closed limit with its reset, a full window, or usable", () => {
  assert.equal(probeOutcome({ failure: "Credit balance is too low", now: NOW }).state, "credit");
  const closed = probeOutcome({ failure: "You've hit your limit", closed: { status: "rejected", resetsAt: NOW / 1000 + 3600 }, now: NOW });
  assert.deepEqual([closed.state, closed.until], ["limited", NOW + 3600_000]);
  const full = probeOutcome({ windows: { seven_day: { utilization: 1, resetsAt: NOW / 1000 + 7200 }, five_hour: { utilization: 0.2, resetsAt: NOW / 1000 + 60 } }, now: NOW });
  assert.deepEqual([full.ok, full.state, full.until], [false, "limited", NOW + 7200_000]);
  assert.deepEqual(probeOutcome({ windows: { five_hour: { utilization: 0.5 } }, now: NOW }), { ok: true });
  assert.equal(probeOutcome({ failure: "timeout", now: NOW }).ok, false);
  assert.equal(probeVerdict({ ok: true, busy: true }), null);
  assert.equal(probeVerdict({ ok: true, passive: true }), null);
  assert.equal(probeVerdict({ ok: false, state: "credit" }), "credit");
  assert.equal(probeVerdict({ ok: true }), "ok");
  assert.equal(classifyEngineError({ status: 402, text: "" }), "quota");
  // Z.ai's spent weekly plan is a 429 too (code 1310); read as «busy» it kept the engines page green.
  assert.equal(classifyEngineError({ status: 429, text: '{"type":"error","error":{"type":"rate_limit_error","code":"1310","message":"[1310][Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-04 17:13:04]"}}' }), "quota");
  assert.equal(classifyEngineError({ status: 429, text: '{"code":"1308","message":"Usage limit reached for 5 hour. Your limit will reset at 2026-12-02 21:00:00"}' }), "quota");
  // A plain rate limit stays «busy»: the key works, the engine is just busy right now.
  assert.equal(classifyEngineError({ status: 429, text: '{"code":"1302","message":"Rate limit reached for requests"}' }), "busy");
  // The rest of Z.ai's table (docs.z.ai/api-reference/api-code, 2026-12-03): an expired plan is credit
  // (waiting never renews it), a Fair Usage window and the extra-usage windows are quota, a model the
  // plan lacks is «model» (never a green «busy»), and another product's key is «bad_key».
  assert.ok(isCreditError("Your GLM Coding Plan package has expired and is temporarily unavailable. You can resume using it after renewing the subscription on the official website."));
  assert.equal(classifyEngineError({ status: 429, text: '{"error":{"code":"1309","message":"Your GLM Coding Plan package has expired and is temporarily unavailable."}}' }), "quota");
  assert.equal(classifyEngineError({ status: 429, text: '{"error":{"code":"1313","message":"Your account\'s current usage pattern does not comply with the Fair Usage Policy, and your request frequency has been limited."}}' }), "quota");
  assert.equal(classifyEngineError({ status: 429, text: '{"error":{"code":"1316","message":"Usage limit reached for the past 5 hours. Insufficient balance for extra usage. Resets at 2026-12-05 03:00:00."}}' }), "quota");
  assert.equal(classifyEngineError({ status: 429, text: '{"error":{"code":"1311","message":"Your current subscription plan does not yet include access to glm-5.4"}}' }), "model");
  assert.equal(classifyEngineError({ status: 429, text: '{"error":{"code":"1315","message":"This API Key is limited to enterprise coding package scenarios."}}' }), "bad_key");
});

test("the default engine keeps the agent's model only where the name means the same", () => {
  const kindOf = (id) => id.split("-")[0];
  const isEndpoint = (id) => id === "claude-zai";
  assert.ok(sameModelNames("claude-2", "claude", { kindOf, isEndpoint }));
  assert.ok(!sameModelNames("claude-zai", "claude", { kindOf, isEndpoint }));
  assert.ok(!sameModelNames("openai-2", "openai", { kindOf, isEndpoint }));
  assert.ok(sameModelNames("openai", "openai", { kindOf, isEndpoint }));
});

test("feedback is kept with its details, masked, and sent to the maintainer's agent when connected", async () => {
  assert.equal(feedbackReport({ text: "  " }), null);
  const r = feedbackReport(
    { text: "دکمه کار نمی‌کند sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", kind: "support", browser: "Firefox", page: "#/c/abc", chatId: "abc", errors: ["TypeError: x"] },
    { commit: "1234567890ab", owner: "کاربر دو", install: "griffin-mahla.example.com", serverErrors: [{ at: "t", line: "boom", count: 2 }] },
  );
  assert.equal(r.kind, "support");
  assert.ok(!r.text.includes("AAAAAAAAAAAAAAAA"), "a pasted key never leaves masked-less");
  const msg = feedbackMessage(r);
  for (const part of ["درخواست پشتیبانی", "کاربر دو", "1234567890ab", "Firefox", "abc", "TypeError: x", "boom ×2"]) assert.ok(msg.includes(part), part);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feedback-"));
  const posted = [];
  const network = { list: () => [{ id: "hub", url: "https://hub.example.com", connected: true }], post: async (id, route, body) => (posted.push({ id, route, body }), { ok: true, told: false }) };
  const pixel = `data:image/jpeg;base64,${Buffer.from("fake-jpeg").toString("base64")}`;
  const fb = createFeedback({ dataDir: dir, network, supportHost: () => "hub.example.com", selfHost: () => "node-2.example.com", context: () => ({ owner: "کاربر دو" }) });
  assert.deepEqual(await fb.submit({ text: "سلام", screenshot: pixel }), { ok: true, sent: true, told: false });
  assert.deepEqual([posted[0].id, posted[0].route, posted[0].body.screenshot], ["hub", "/api/public/network/feedback", pixel]);
  assert.equal(posted[0].body.report.owner, "کاربر دو");
  // Not connected to the maintainer: kept here only.
  assert.equal((await createFeedback({ dataDir: dir, network: null, supportHost: () => "x" }).submit({ text: "دوم", screenshot: "javascript:alert(1)" })).sent, false);
  assert.equal(fs.readFileSync(path.join(dir, "feedback.jsonl"), "utf8").trim().split("\n").length, 2);
  fs.rmSync(dir, { recursive: true });
});

test("the maintainer's inbox: a network member's report with its picture; support also reaches the owner's Telegram, marked for the assistant to ignore", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-"));
  const told = [];
  const fb = createFeedback({ dataDir: dir, notifyOwner: async (text, shot) => told.push({ text, shot }), log: { error() {} } });
  const pixel = `data:image/png;base64,${Buffer.from("png").toString("base64")}`;
  const report = feedbackReport({ text: "کمک", kind: "support", page: "#/c/x" }, { owner: "کاربر یک", install: "node-3.example.com" });
  const r = await fb.receive(report, pixel, "یارا (کاربر یک)");
  assert.deepEqual([r.ok, r.told], [true, true]);
  assert.match(told[0].text, /^🤖 درخواست پشتیبانی از کاربر یک \(node-3\.example\.com\)/);
  assert.match(told[0].text, /فرستاده از: یارا \(کاربر یک\)/);
  assert.equal(told[0].shot.toString(), "png");
  // A plain feedback is only kept; a forged picture is dropped.
  await fb.receive({ ...report, kind: "feedback", text: "خوب است" }, "data:text/html;base64,PHNjcmlwdD4=", "x");
  const items = fb.inbox();
  assert.deepEqual(items.map((i) => [i.kind, Boolean(i.shot)]), [["feedback", false], ["support", true]]);
  assert.equal(fb.shotFile(items[1].id).type, "image/png");
  assert.equal(fb.shotFile("../../etc/passwd"), null);
  assert.equal(told.length, 1);
  assert.equal((await fb.receive({ text: "" }, null, "x")).ok, false);

  // The public route takes only a member of the agents' network.
  const { Hono } = await import("hono");
  const app = new Hono();
  const peerAuth = { authenticate: (h) => (h === "Bearer net" ? { userId: "net-node-3", label: "یارا" } : h === "Bearer colleague" ? { userId: "sadr", label: "x" } : { error: "invalid token", status: 401 }) };
  fb.routes(app, peerAuth);
  const call = (auth) => app.request("/api/public/network/feedback", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify({ report: { ...report, kind: "feedback" } }) });
  assert.equal((await call("Bearer nope")).status, 401);
  assert.equal((await call("Bearer colleague")).status, 403);
  assert.equal((await call("Bearer net")).status, 200);
  assert.equal(fb.inbox()[0].from, "یارا");
  fs.rmSync(dir, { recursive: true });
});

test("a refused login leaves routing until a new sign-in, a passing test or AUTH_RETRY_MS", () => {
  assert.equal(engineState({ enabled: true, keyed: true, authAt: NOW - 1000, now: NOW }).state, "auth");
  assert.equal(engineState({ enabled: true, keyed: true, authAt: NOW - AUTH_RETRY_MS - 1, now: NOW }).state, "ok");
  const states = { a: { state: "auth" }, b: { state: "limited", until: NOW + 1000 }, c: { state: "ok" }, d: { state: "credit" } };
  assert.deepEqual(rankByState([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], (id) => states[id], (x) => x.id).map((x) => x.id), ["c", "b", "a", "d"]);
  assert.equal(probeVerdict({ ok: false, cause: "bad_key" }), "auth");
});

test("a login that can never be renewed stays out of routing past AUTH_RETRY_MS (a colleague, 2026-11-19)", () => {
  const msg = "ورود یا کلید Claude پذیرفته نشد (Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login`)";
  assert.equal(isFinalAuthError(msg), true);
  assert.equal(isFinalAuthError("Invalid API key"), false);
  const later = { enabled: true, keyed: true, authAt: NOW - 3 * AUTH_RETRY_MS, now: NOW };
  assert.equal(engineState({ ...later, authFinal: true }).state, "auth");
  assert.equal(engineState(later).state, "ok");
  assert.equal(engineState({ ...later, authAt: 0, authFinal: true }).state, "ok");
});

test("a blocked or unverified account stays out of routing instead of retrying every 30 minutes", () => {
  assert.equal(isFinalAuthError("This service has been disabled in this account for violation of Terms of Service."), true);
  assert.equal(isFinalAuthError("Verify your account to continue."), true);
  assert.equal(isFinalAuthError("Invalid API key"), false);
  const later = { enabled: true, keyed: true, authAt: NOW - 3 * AUTH_RETRY_MS, now: NOW, authFinal: true };
  assert.equal(engineState(later).state, "auth");
});
