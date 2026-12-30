import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { describe, it } from "node:test";
import { openMcpTurn } from "../src/providers/mcp-bridge.mjs";
import { redactResult } from "../src/redact.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-bridge-"));
  const turns = [];
  const children = [];
  t.after(async () => {
    children.forEach((child) => child.kill());
    await Promise.all(turns.map((turn) => turn.close()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    async open(options) {
      const turn = await openMcpTurn({ root, ...options });
      turns.push(turn);
      return turn;
    },
    client(command) {
      const child = spawn(command[0], command.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
      children.push(child);
      return (method, params = {}) => new Promise((resolve, reject) => {
        let buffer = "";
        const onData = (chunk) => {
          buffer += chunk;
          const newline = buffer.indexOf("\n");
          if (newline < 0) return;
          child.stdout.off("data", onData);
          clearTimeout(timer);
          resolve(JSON.parse(buffer.slice(0, newline)));
        };
        const timer = setTimeout(() => {
          child.stdout.off("data", onData);
          reject(new Error("bridge answered nothing"));
        }, 8000);
        child.stdout.on("data", onData);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
      });
    },
  };
}

const tool = (result) => ({ inputSchema: { type: "object" }, execute: async () => result });
const names = (answer) => answer.result.tools.map((entry) => entry.name);

describe("session-bound MCP bridge", () => {
  // 2026-12-29: on Gemini/agy infisical_get answered «***» while Claude got the value, so no non-Claude
  // chat could use a secret. A trusted engine now gets what Claude gets; an isolated one keeps the mask.
  it("masks secrets for an isolated engine only", async (t) => {
    const f = fixture(t);
    const secret = { name: "SUBQ_API_KEY", value: "s3cr3t-value-0123456789abcdef", note: "token=abcdef0123456789xyz" };
    redactResult("infisical_get", secret); // the run's event log masks the value field and remembers it, as in a real turn
    const call = async (redact, chatId) => {
      const turn = await f.open({ chatId, tools: { infisical_get: tool(secret) }, ...(redact === undefined ? {} : { redact }) });
      return JSON.parse((await f.client(turn.command)("tools/call", { name: "infisical_get" })).result.content[0].text);
    };
    assert.equal((await call(false, "trusted")).value, secret.value, "trusted: the value, as Claude gets it");
    const masked = await call(true, "isolated");
    assert.notEqual(masked.value, secret.value);
    assert.doesNotMatch(JSON.stringify(masked), /abcdef0123456789xyz/);
    assert.notEqual((await call(undefined, "default")).value, secret.value, "masked unless a caller says trusted");
  });


  it("keeps the original command on resume and uses the new turn's tool grants", async (t) => {
    const f = fixture(t);
    const first = await f.open({ chatId: "chat", tools: { first: tool("first") } });
    first.remember("native-session");
    const rpc = f.client(first.command);
    assert.equal((await rpc("initialize")).result.serverInfo.name, "griffin");
    assert.deepEqual(names(await rpc("tools/list")), ["first"]);
    assert.equal((await rpc("tools/call", { name: "first" })).result.content[0].text, "first");
    await first.close();
    assert.equal(fs.existsSync(first.command[2]), false);
    assert.match((await rpc("tools/list")).error.message, /state unreadable/);

    const resumed = await f.open({ chatId: "chat", sessionId: "native-session", tools: { second: tool("second") } });
    assert.deepEqual(resumed.command, first.command);
    assert.deepEqual(names(await rpc("tools/list")), ["second"]);
    assert.equal((await rpc("tools/call", { name: "first" })).result.isError, true);
    await resumed.close();

    const withoutTools = await f.open({ chatId: "chat", sessionId: "native-session", tools: {} });
    assert.equal(withoutTools.command, null);
    assert.match((await rpc("tools/list")).error.message, /state unreadable/);
  });

  it("keeps restricted Telegram and peer tool manifests separate from an overlapping owner turn", async (t) => {
    const f = fixture(t);
    let writes = 0;
    const ownerOnly = { execute: async () => { writes++; return "owner"; } };
    const owner = await f.open({ chatId: "owner", sessionId: "owner-native", tools: { repo_write: ownerOnly } });
    const telegram = await f.open({ chatId: "telegram", sessionId: "telegram-native", tools: { repo_read: tool("telegram") } });
    const peer = await f.open({ chatId: "peer", sessionId: "peer-native", tools: { repo_read: tool("peer") }, proxy: {} });
    assert.notEqual(owner.command[2], telegram.command[2]);
    assert.notEqual(peer.command[2], telegram.command[2]);
    const ownerRpc = f.client(owner.command);
    const telegramRpc = f.client(telegram.command);
    const peerRpc = f.client(peer.command);
    assert.deepEqual(names(await ownerRpc("tools/list")), ["repo_write"]);
    assert.deepEqual(names(await telegramRpc("tools/list")), ["repo_read"]);
    assert.deepEqual(names(await peerRpc("tools/list")), ["repo_read", "tool_search", "tool_call"]);
    assert.equal((await telegramRpc("tools/call", { name: "repo_write" })).result.isError, true);
    assert.equal((await peerRpc("tools/call", { name: "tool_call", arguments: { name: "repo_write" } })).result.isError, true);
    assert.equal(writes, 0);

    await telegram.close();
    assert.match((await telegramRpc("tools/list")).error.message, /state unreadable/);
    assert.deepEqual(names(await ownerRpc("tools/list")), ["repo_write"]);
    assert.equal((await peerRpc("tools/call", { name: "repo_read" })).result.content[0].text, "peer");
  });

  it("rejects a second active turn or another chat resuming the same native session", async (t) => {
    const f = fixture(t);
    const open = (chatId) => f.open({ chatId, sessionId: "native-session", tools: { read: tool("ok") } });
    const first = await open("owner");
    await assert.rejects(open("owner"), /active turn/);
    await assert.rejects(open("restricted"), /belongs to another chat/);
    await first.close();
    await assert.rejects(open("restricted"), /belongs to another chat/);
    assert.deepEqual((await open("owner")).command, first.command);
  });

  it("closes legacy account-wide argv and gives resumed sessions separate leases", async (t) => {
    const f = fixture(t);
    const legacy = path.join(f.root, "mcp-bridge.json");
    fs.writeFileSync(legacy, JSON.stringify({ port: 1, token: "obsolete" }));
    const first = await f.open({ chatId: "one", sessionId: "old-one", tools: { one: tool("one") } });
    const second = await f.open({ chatId: "two", sessionId: "old-two", tools: { two: tool("two") } });
    assert.equal(fs.existsSync(legacy), false);
    assert.notEqual(first.command[2], second.command[2]);
    assert.deepEqual(names(await f.client(first.command)("tools/list")), ["one"]);
    assert.deepEqual(names(await f.client(second.command)("tools/list")), ["two"]);
    const [node, bridge] = first.command;
    for (const command of [[node, bridge, legacy], [node, bridge, "12345", "old-token"]]) {
      assert.match((await f.client(command)("tools/list")).error.message, /must be rebound/);
    }
  });

  it("does not mark an unbound legacy session as migrated until the replacement exists", async (t) => {
    const f = fixture(t);
    const migration = { chatId: "chat", sessionId: "old-kimi", tools: { read: tool("ok") }, restartLegacy: true };
    const failed = await f.open(migration);
    assert.equal(failed.newSession, true);
    await failed.close();
    const replacement = await f.open(migration);
    assert.equal(replacement.newSession, true);
    replacement.remember("new-kimi");
    await replacement.close();
    const resumed = await f.open({ ...migration, sessionId: "new-kimi" });
    assert.equal(resumed.newSession, false);
    assert.deepEqual(resumed.command, replacement.command);
  });
});
