import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { kimiPromptOutcomeWatch, kimiTurnFailure, lastTurnEnded } from "../src/providers/kimi-acp.mjs";

const line = (o) => JSON.stringify(o) + "\n";

test("kimi: a failed turn.ended becomes the turn's error; a rate limit is a plan limit", () => {
  assert.equal(kimiTurnFailure({ reason: "completed" }), undefined);
  assert.deepEqual(kimiTurnFailure({ reason: "failed", error: { code: "provider.rate_limit", message: "slow down", retryable: true } }), { message: "slow down", code: "plan_limit", retryable: true });
  assert.equal(kimiTurnFailure({ reason: "failed", error: { code: "provider.connection_error" } }).code, "engine_unavailable");
  assert.match(kimiTurnFailure({ reason: "failed" }).message, /error/);
});

test("kimi: only a main-agent turn.ended counts, the last one wins, a partial line is skipped", () => {
  const text = line({ type: "turn.ended", agentId: "sub", reason: "failed" }) + line({ type: "turn.ended", agentId: "main", reason: "completed" }) + line({ type: "turn.ended", agentId: "main", reason: "failed" }) + '{"type":"turn.en';
  assert.equal(lastTurnEnded(text).reason, "failed");
  assert.equal(lastTurnEnded("{}\n"), null);
});

test("kimi watch: reads only what this prompt appended to the session's wire.jsonl", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kimi-"));
  const dir = path.join(home, "sessions", "ws1", "s-1", "agents", "main");
  fs.mkdirSync(dir, { recursive: true });
  const wire = path.join(dir, "wire.jsonl");
  fs.writeFileSync(wire, line({ type: "turn.ended", agentId: "main", reason: "failed", error: { message: "old" } }));
  const check = await kimiPromptOutcomeWatch({ sessionId: "s-1", env: { KIMI_CODE_HOME: home }, sleepImpl: async () => {} });
  // the old failure is before the prompt: a quiet end is no failure
  assert.equal(await check({ stopReason: "end_turn" }), undefined);
  fs.appendFileSync(wire, line({ type: "turn.ended", agentId: "main", reason: "failed", error: { code: "provider.rate_limit", message: "limit" } }));
  assert.deepEqual(await check({ stopReason: "end_turn" }), { message: "limit", code: "plan_limit" });
  assert.equal(await check({ stopReason: "cancelled" }), undefined);
  assert.equal(await (await kimiPromptOutcomeWatch({ sessionId: "../x", env: { KIMI_CODE_HOME: home } }))({ stopReason: "end_turn" }), undefined);
  fs.rmSync(home, { recursive: true, force: true });
});
