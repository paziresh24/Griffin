import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { callersAfterToolChange, createCustomAgent, customCallers, explicitCallers, MAX_INSTRUCTIONS } from "../src/agents/create.mjs";
import { agentPayload } from "../src/agents/import.mjs";
import { createAgentSettingsTools } from "../src/agents/settings-tools.mjs";
import { publicProfile, resolveEnabledTools } from "../src/agents/profiles.mjs";
import { rulesFor } from "../src/prompt.mjs";
import { createNote, listAgentNotes } from "../src/knowledge.mjs";
import { parallelSafe } from "../src/providers/openai.mjs";

// The multi-agent paths a team uses: specialists made from JSON profiles (read-only tool lists,
// explicit callers), edited later, and called by the main agent.

const READ_ONLY = ["ask_owner", "ask_requester", "ask_agent", "knowledge_list", "visualize", "show_media", "web_search", "web_fetch", "end_agent"];
const CATALOG = [...READ_ONLY, "telegram_send", "dns_lookup"];
const engine = { isEngine: (id) => ["cursor", "claude", "openai"].includes(id), splitModel: () => null };

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-multi-"));
  return { store: openStore(path.join(dir, "t.sqlite")), dir, done: (s) => (s.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

const specialist = {
  id: "ui-designer",
  label: "UI designer",
  domain: "visual design",
  instructions: "You design.",
  tools: READ_ONLY,
  callers: {
    owner: { tools: "*" },
    griffin: { tools: ["ask_requester", "ask_agent", "knowledge_list", "web_fetch", "telegram_send"] },
    team: { tools: ["ask_owner", "knowledge_list"] },
  },
};

test("POST /api/agents callers are kept (a subset of the agent's tools), not derived from the tool list", () => {
  const { store, done } = tempStore();
  const made = createCustomAgent({ store, catalogNames: CATALOG, input: specialist, ...engine });
  assert.deepEqual(made.meta.callers, {
    owner: { tools: "*" },
    // telegram_send is not one of the agent's tools: a row cannot hand it out.
    griffin: { tools: ["ask_requester", "ask_agent", "knowledge_list", "web_fetch"] },
    team: { tools: ["ask_owner", "knowledge_list"] },
  });
  assert.deepEqual(resolveEnabledTools(made, { caller: "griffin", catalogNames: CATALOG }), ["ask_requester", "ask_agent", "knowledge_list", "web_fetch"]);
  assert.deepEqual(resolveEnabledTools(made, { caller: "scheduler", catalogNames: CATALOG }), [], "no row, no tools");
  assert.deepEqual(resolveEnabledTools(made, { caller: "ux-architect", catalogNames: CATALOG }), [], "another specialist without a row gets nothing");
  // Without callers the old default stays.
  const plain = createCustomAgent({ store, catalogNames: CATALOG, input: { id: "plain-one", label: "Plain", domain: "x", tools: ["web_fetch", "ask_owner"] }, ...engine });
  assert.deepEqual(plain.meta.callers, customCallers(["web_fetch", "ask_owner"]));
  done(store);
});

test("a tool change keeps the owner's caller rows and drops only what the agent lost; derived rows follow", () => {
  const rows = explicitCallers(specialist.callers, READ_ONLY);
  assert.deepEqual(callersAfterToolChange(rows, READ_ONLY, [...READ_ONLY, "dns_lookup"]), rows, "enabling a tool gives no caller more");
  const lost = callersAfterToolChange(rows, READ_ONLY, READ_ONLY.filter((n) => n !== "web_fetch"));
  assert.deepEqual(lost.griffin.tools, ["ask_requester", "ask_agent", "knowledge_list"]);
  assert.deepEqual(lost.owner, { tools: "*" });
  const derived = customCallers(["web_fetch"]);
  assert.deepEqual(callersAfterToolChange(derived, ["web_fetch"], ["web_fetch", "dns_lookup"]), customCallers(["web_fetch", "dns_lookup"]));
});

test("edited instructions reach the prompt, whichever copy the editor wrote (PATCH, agent_settings_set, old rows)", async () => {
  const { store, dir, done } = tempStore();
  createCustomAgent({ store, catalogNames: CATALOG, input: specialist, ...engine });
  const promptOf = () => rulesFor({ agent: "ui-designer", caller: "owner", profile: store.getAgentProfile("ui-designer") });
  assert.match(promptOf(), /You design\./);

  // PATCH /api/agents/:id
  store.updateAgentProfile("ui-designer", { instructions: "Answer in one line." });
  assert.match(promptOf(), /Answer in one line\./);
  assert.doesNotMatch(promptOf(), /You design\./);
  assert.equal(publicProfile(store.getAgentProfile("ui-designer")).instructions, "Answer in one line.");

  // agent_settings_set from the owner's own clean chat
  const tools = createAgentSettingsTools({ store, catalogNames: CATALOG, mayRename: () => true, confirm: async () => ({ answered: true, answer: "بله" }), engine });
  store.createChat?.({ id: "c1", title: "t", agent: "griffin", caller: "owner" });
  const out = await tools.agent_settings_set.execute({ agent: "ui-designer", instructions: "Use tokens." }, { chatId: "c1" });
  assert.ok(!out.isError, out.content?.[0]?.text);
  assert.match(promptOf(), /Use tokens\./);
  assert.equal(JSON.parse((await tools.agent_settings_get.execute({ agent: "ui-designer" }, { chatId: "c1" })).content[0].text).instructions, "Use tokens.");

  // A row saved by the old PATCH: column = the original text, meta.instructions = the edit.
  const file = path.join(dir, "t.sqlite");
  store.db.prepare("UPDATE agent_profiles SET instructions = ?, meta_json = json_set(meta_json, '$.instructions', ?) WHERE id = ?").run("old text", "the edit", "ui-designer");
  assert.equal(store.getAgentProfile("ui-designer").instructions, "the edit");
  assert.match(promptOf(), /the edit/);
  // An imported profile (column only) still reads its column.
  store.upsertAgentProfile(agentPayload({ id: "imported", label: "Imported", instructions: "from json", tools: ["web_fetch"] }));
  assert.equal(store.getAgentProfile("imported").meta.instructions, "from json");
  assert.ok(fs.existsSync(file));
  done(store);
});

test("one instructions limit: 20000 characters for the API, imports and the store", () => {
  const { store, done } = tempStore();
  assert.equal(MAX_INSTRUCTIONS, 20_000);
  const long = "x".repeat(15_000);
  const made = createCustomAgent({ store, catalogNames: CATALOG, input: { ...specialist, instructions: long }, ...engine });
  assert.equal(made.instructions.length, 15_000);
  assert.throws(() => createCustomAgent({ store, catalogNames: CATALOG, input: { ...specialist, id: "too-long", instructions: "y".repeat(MAX_INSTRUCTIONS + 1) }, ...engine }), /at most 20000/);
  assert.equal(agentPayload({ id: "big", instructions: "z".repeat(25_000) }).instructions.length, MAX_INSTRUCTIONS);
  store.updateAgentProfile(made.id, { instructions: "w".repeat(25_000) });
  assert.equal(store.getAgentProfile(made.id).instructions.length, MAX_INSTRUCTIONS);
  done(store);
});

test("the owner creates a knowledge note: checks like knowledge_write, never over an existing one", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notes-"));
  const made = createNote(root, "griffin", { file: "gerdo-team.md", title: "Gerdo team", body: "Reza decides business.", reviewed: true }, { git: false });
  assert.deepEqual([made.ok, made.file, made.reviewed], [true, "gerdo-team.md", true]);
  const [note] = listAgentNotes(root, "griffin");
  assert.equal(note.file, "gerdo-team.md");
  assert.equal(note.reviewed, true);
  assert.match(createNote(root, "griffin", { file: "gerdo-team.md", title: "again", body: "x" }, { git: false }).error, /note exists/);
  assert.match(createNote(root, "griffin", { title: "t", body: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789" }, { git: false }).error, /secret/);
  assert.match(createNote(root, "griffin", { file: "../x.md", title: "t", body: "b" }, { git: false }).error, /bad note file name/);
  assert.match(createNote(root, "griffin", { title: "", body: "b" }, { git: false }).error, /title required/);
  assert.match(createNote(root, "griffin", { title: "t", body: "x".repeat(40_000) }, { git: false }).error, /too long/);
  const auto = createNote(root, "griffin", { title: "Release rules", body: "Beta first." }, { git: false });
  assert.equal(auto.file, "release-rules.md");
  assert.equal(listAgentNotes(root, "griffin").find((n) => n.file === "release-rules.md").reviewed, false, "unreviewed unless asked");
  fs.rmSync(root, { recursive: true, force: true });
});

test("asks to different agents in one model step run in parallel on OpenAI-compatible engines", () => {
  assert.equal(parallelSafe({ name: "ask_agent", args: { agent: "ui-designer", request: "a" } }), true);
  assert.equal(parallelSafe({ name: "delegate", args: {} }), false, "delegate returns at once: no need");
});
