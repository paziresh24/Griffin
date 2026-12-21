import { test } from "node:test";
import assert from "node:assert/strict";
import { engineAlerts } from "../src/host-health.js";
import { chatIdOf, feedbackPayload, recentErrors, recordError } from "../src/feedback.js";
import { groupChats } from "../src/chat-list.js";
import { layoutChats } from "../src/one-list.js";

const NOW = Date.parse("2026-10-18T12:00:00Z");

test("the engine notices say which engine is at its limit (and until when), out of credit, or that none is usable", () => {
  assert.deepEqual(engineAlerts(null), []);
  assert.deepEqual(engineAlerts({ engines: [], usable: true }), []);
  const lines = engineAlerts({ usable: false, engines: [{ id: "claude", name: "Claude", state: "limited", until: NOW + 3600_000 }, { id: "claude-2", name: "Claude · 2", state: "credit" }] }, NOW);
  // Orange for a limit or a spent credit, red only when nothing works; the headline names no account.
  assert.deepEqual(lines.map((a) => [a.key, a.level]), [["engines:none", "danger"], ["engine:claude", "warn"], ["engine:claude-2", "warn"]]);
  assert.equal(lines[1].text, "یک حساب به سقف مصرف رسید");
  assert.match(lines[1].detail, /حساب Claude به سقف مصرف ۵ ساعته رسیده/);
  assert.match(lines[2].detail, /اعتبار \(Credit\) حساب Claude · 2 تمام شده/);
  const blockedLines = engineAlerts({ usable: true, meanwhile: "ekhani1331", engines: [{ id: "openai-antigravity3", name: "pllusin404", state: "auth", blocked: true }] }, NOW);
  assert.equal(blockedLines[0].sig, "engine:openai-antigravity3:blocked");
  assert.equal(blockedLines[0].text, "یک حساب مسدود شد");
  assert.match(blockedLines[0].detail, /pllusin404/);
});

test("a feedback report carries the page, the open chat, the browser and this page's last errors", () => {
  const first = new Error("first");
  recordError(first);
  recordError(first); // the same line twice in a row is kept once
  recordError("second");
  assert.equal(recentErrors().length, 2);
  const win = { location: { hash: "#/c/abc123" }, innerWidth: 390, innerHeight: 800 };
  const body = feedbackPayload({ text: " کند است ", kind: "support", version: "index-x.js", win, nav: { userAgent: "UA" } });
  assert.deepEqual({ ...body, errors: body.errors.length }, { text: "کند است", kind: "support", version: "index-x.js", browser: "UA", viewport: "390x800", page: "#/c/abc123", chatId: "abc123", errors: 2 });
  assert.equal(chatIdOf("#/settings"), "");
});

test("grouped by repository, each repo section names its repo (for its «+»); the no-repo one does not", () => {
  const chats = [{ id: "1", repo: "griffin" }, { id: "2", repo: "" }];
  for (const sections of [groupChats(chats, "repo"), layoutChats(chats, "repo", { isUnread: () => false })]) {
    const repo = sections.find((s) => s.key === "repo:griffin");
    assert.equal(repo.repo, "griffin");
    assert.equal(sections.find((s) => s.key === "repo:").repo, undefined);
  }
});
