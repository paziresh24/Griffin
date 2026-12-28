import assert from "node:assert/strict";
import test from "node:test";
import { createTurnGate, gateAgent, maxTurnsFromEnv } from "../src/providers/turn-gate.mjs";

const fakeAgent = () => {
  const runs = [];
  return {
    runs,
    agentId: "a",
    async send() {
      let end;
      const done = new Promise((r) => (end = r));
      runs.push(end);
      return { id: String(runs.length), wait: () => done };
    },
  };
};
const tick = () => new Promise((r) => setTimeout(r, 5));

test("turn gate: the third turn of a two-turn account waits until one ends", async () => {
  const agent = gateAgent(fakeAgent(), createTurnGate(2));
  assert.equal(agent.agentId, "a");
  await agent.send("1");
  await agent.send("2");
  let third = false;
  agent.send("3").then(() => (third = true));
  await tick();
  assert.equal(third, false);
});

test("turn gate: ending a run frees the place; 0 means no cap; env parsing", async () => {
  const base = fakeAgent();
  const gate = createTurnGate(1);
  const agent = gateAgent(base, gate);
  await agent.send("1");
  let second = false;
  const p = agent.send("2").then(() => (second = true));
  await tick();
  assert.equal(gate.waiting, 1);
  assert.equal(second, false);
  base.runs[0]({ status: "finished" });
  await p;
  assert.equal(second, true);
  const open = createTurnGate(0);
  for (let i = 0; i < 5; i++) await open.acquire();
  assert.equal(open.active, 5);
  assert.equal(maxTurnsFromEnv({}), 0, "no cap unless an install asks for one");
  assert.equal(maxTurnsFromEnv({ GRIFFIN_SUBSCRIPTION_MAX_TURNS: "2" }), 2);
  assert.equal(maxTurnsFromEnv({ GRIFFIN_SUBSCRIPTION_MAX_TURNS: "0" }), 0);
  assert.equal(maxTurnsFromEnv({ GRIFFIN_SUBSCRIPTION_MAX_TURNS: "x" }), 0);
});

test("turn gate: a send that throws gives the place back", async () => {
  const gate = createTurnGate(1);
  const agent = gateAgent({ send: async () => { throw new Error("boom"); } }, gate);
  await assert.rejects(agent.send("1"), /boom/);
  assert.equal(gate.active, 0);
});
