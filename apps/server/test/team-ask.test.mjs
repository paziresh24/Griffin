// The assistants of one centralized install ask each other (owner's plan 2026-12-06, step 4).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createAsks } from "../src/asks.mjs";
import { createPeerAuth } from "../src/peer-auth.mjs";
import { createPeerTasks } from "../src/peer-tasks.mjs";
import { createTeamAsk, TEAM_TOOL_NAMES } from "../src/team-ask.mjs";
import { resolveEnabledTools } from "../src/agents/profiles.mjs";
import { networkMemberFor } from "../src/member-space.mjs";

function setup({ central = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-team-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const asks = createAsks({ store });
  const active = new Set();
  const runner = {
    isActive: (id) => active.has(id),
    async send(chatId, { text }) {
      store.appendEvent(chatId, null, "user", { text });
      const runId = store.startRun(chatId);
      const chat = store.getChat(chatId);
      store.appendEvent(chatId, runId, "text", { text: `پاسخ برای ${chat.user_id || "main"}` });
      store.appendEvent(chatId, runId, "run.finished", { status: "finished" });
      store.finishRun(chatId, runId, "finished");
      return { runId, delivered: "run" };
    },
    async cancel() {
      return { status: "cancelling" };
    },
  };
  const peerAuth = createPeerAuth({ store });
  const peerTasks = createPeerTasks({ store, runner, asks, memberFor: (id) => networkMemberFor(store, id) });
  const state = { central };
  const team = createTeamAsk({ store, peerAuth, peerTasks, isCentral: () => state.central, mainName: () => "گریفین", ownerName: () => "سارا", waitSec: 1 });
  const make = (username, visible) => {
    const row = store.createAppUser({ username, displayName: username, tokenHash: `h-${username}`, role: "member" });
    return visible ? store.updateAppUser(row.id, { networkVisible: true }) : row;
  };
  const maryam = make("maryam", true);
  const sara = make("sara", true);
  const nader = make("nader", false);
  const cleanup = () => (store.close(), fs.rmSync(dir, { recursive: true, force: true }));
  return { store, team, state, maryam, sara, nader, cleanup };
}

test("a member's assistant asks a colleague's assistant and the main one; never a hidden one or itself", async () => {
  const { store, team, maryam, sara, nader, cleanup } = setup();
  try {
    const tools = team.tools("chat-m", { row: maryam });
    const listed = (await tools.team_agents.execute()).agents.map((a) => a.id);
    assert.deepEqual(listed, ["main", "u-sara"], "the main assistant and visible colleagues, not herself or a hidden one");

    const r = await tools.team_ask.execute({ assistant: "u-sara", message: "گزارش هفته؟" });
    assert.equal(r.state, "completed", JSON.stringify(r));
    assert.match(r.answer, new RegExp(sara.id));
    const chat = store.listChats({ archived: false, userId: sara.id })[0];
    assert.equal(chat.caller, "peer:team-maryam", "asked as a read-only peer, not as Maryam or the owner");

    const main = await tools.team_ask.execute({ assistant: "main", message: "سلام" });
    assert.match(main.answer, /main/);

    assert.match((await tools.team_ask.execute({ assistant: "u-nader", message: "x" })).error, /unknown assistant/);
    assert.match((await tools.team_ask.execute({ assistant: "u-maryam", message: "x" })).error, /unknown assistant|your own/);
    void nader;
  } finally {
    cleanup();
  }
});

test("the owner's chat asks members' assistants, not itself; a personal install has no team tools", async () => {
  const { team, state, cleanup } = setup();
  try {
    const owner = team.tools("chat-o", {});
    assert.deepEqual((await owner.team_agents.execute()).agents.map((a) => a.id), ["u-maryam", "u-sara"]);
    assert.match((await owner.team_ask.execute({ assistant: "main", message: "x" })).error, /main assistant's own chat/);
    state.central = false;
    assert.deepEqual(team.tools("chat-o", {}), {});
  } finally {
    cleanup();
  }
});

test("team tools: a member's chat has them, a peer's chain (another install, or a team request) never", () => {
  const profile = { id: "griffin", tools: [], meta: { allTools: true } };
  const catalog = ["knowledge_list", ...TEAM_TOOL_NAMES];
  assert.ok(resolveEnabledTools(profile, { caller: "user:abc", catalogNames: catalog }).includes("team_ask"));
  assert.ok(!resolveEnabledTools(profile, { caller: "peer:team-maryam", catalogNames: catalog }).includes("team_ask"));
});
