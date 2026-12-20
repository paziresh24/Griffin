import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { KNOWLEDGE_LIST, KNOWLEDGE_WRITE, approvePendingNotes, createKnowledge, frontmatter, injectableNotes, loadNotes, relevantNotes, reviewedRunbooks } from "../src/knowledge.mjs";
import { SAFE_TOOLS, createChatTrust } from "../src/knowledge-trust.mjs";
import { buildRules, knowledgeBlock } from "../src/prompt.mjs";

// Audit 2026-12 (KNOWLEDGE_AUTO_APPROVE=on, 550+ notes): the prompt carried the same first notes and a
// 450-character lead of each, 93% of notes never reached a model, a new note re-ordered the whole block
// (no prompt cache), 84 «جایگزین X» notes sat beside the notes they replaced, and every run read every
// note four times.

const AGENT = "griffin";
function tree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-recall-"));
  const dir = path.join(root, "agents", AGENT, "knowledge");
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, title, body, at, extra = "") => fs.writeFileSync(path.join(dir, name), `---\ntitle: ${JSON.stringify(title)}\nreviewed: true\nat: ${at}\n${extra}---\n${body}\n`);
  return { root, dir, write };
}

test("relevantNotes: the notes a message is about, ranked title > file > body, beyond the prompt's own block", () => {
  const { root, write } = tree();
  write("apisix-route.md", "مسیر APISIX برای سرویس پرداخت", "روت پرداخت روی APISIX گیت‌وی یزد است.", "2026-01-01T00:00:00Z");
  write("payment-db.md", "دیتابیس پرداخت", "کلاستر CNPG پرداخت روی prod-1 است.", "2026-01-02T00:00:00Z");
  write("unrelated.md", "تنظیم مانیتورینگ", "گرافانا و پرومتئوس.", "2026-01-03T00:00:00Z");
  const got = relevantNotes(root, AGENT, "روت APISIX سرویس پرداخت کار نمی‌کند");
  assert.equal(got[0].file, "apisix-route.md");
  assert.ok(!got.some((n) => n.file === "unrelated.md"), "a note that does not match is not brought");
  assert.deepEqual(relevantNotes(root, AGENT, "روت APISIX پرداخت", { exclude: new Set(["apisix-route.md"]) }).map((n) => n.file), ["payment-db.md"]);
  assert.deepEqual(relevantNotes(root, AGENT, "سلام"), [], "a greeting brings nothing");
  fs.rmSync(root, { recursive: true, force: true });
});

test("the prompt's notes are listed oldest first: a new note joins the end, the bytes before it stay", () => {
  const { root, write } = tree();
  write("a.md", "A", "اولی", "2026-01-01T00:00:00Z");
  write("b.md", "B", "دومی", "2026-01-02T00:00:00Z");
  const before = knowledgeBlock({ knowledgeRoot: root, agent: AGENT });
  write("c.md", "C", "سومی", "2026-01-03T00:00:00Z");
  const after = knowledgeBlock({ knowledgeRoot: root, agent: AGENT });
  assert.ok(after.startsWith(before.trimEnd()), "the old block is a prefix of the new one");
  assert.deepEqual(injectableNotes(root, AGENT).full.map((n) => n.file), ["a.md", "b.md", "c.md"]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a long reviewed note reaches a colleague's or a subtask's prompt whole, not as a 450-character lead", () => {
  const { root, write } = tree();
  const body = `${"جزئیات مسیر. ".repeat(80)}پایان-یادداشت`;
  write("long.md", "یادداشت بلند", body, "2026-01-01T00:00:00Z");
  const text = buildRules({ agent: AGENT, caller: "team", knowledgeRoot: root });
  assert.match(text, /پایان-یادداشت/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("the knowledge comes after the tool map: a written note does not move the bytes of the rules before it", () => {
  const { root, write } = tree();
  write("a.md", "A", "اولی", "2026-01-01T00:00:00Z");
  const text = buildRules({ agent: AGENT, caller: "owner", knowledgeRoot: root, tools: ["knowledge_list", "ask_owner"] });
  const map = text.indexOf("ask_owner —");
  const note = text.indexOf("### A (a.md)");
  assert.ok(map > 0 && note > map, "the notes follow the capability map");
  fs.rmSync(root, { recursive: true, force: true });
});

test("a note that replaces another («جایگزین x.md» or replaces:) takes it out of the prompts and the list", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-recall-w-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const root = path.join(dir, "knowledge");
  const knowledge = createKnowledge({ store, root, git: false, trust: createChatTrust({ store }), autoApprove: true });
  const chat = store.createChat({ title: "own", agent: AGENT });
  const tools = knowledge.tool(chat.id);
  const first = JSON.parse((await tools[KNOWLEDGE_WRITE].execute({ title: "old route", body: "the old way" })).content[0].text);
  const oldFile = path.basename(first.path);
  const second = JSON.parse((await tools[KNOWLEDGE_WRITE].execute({ title: "new route", body: "the new way", replaces: oldFile })).content[0].text);
  assert.deepEqual(second.superseded, { file: oldFile });
  assert.ok(!reviewedRunbooks(root, AGENT).some((n) => n.file === oldFile), "the replaced note leaves the prompt");
  const listed = JSON.parse((await tools[KNOWLEDGE_LIST].execute({})).content[0].text);
  assert.ok(!listed.notes.some((n) => n.file === oldFile));
  assert.ok(listed.notes.some((n) => n.file === path.basename(second.path)));
  // The sweep: a note written by hand that names the one it replaces.
  const kdir = path.join(root, "agents", AGENT, "knowledge");
  fs.writeFileSync(path.join(kdir, "aaa-old.md"), `---\ntitle: "x"\nreviewed: true\nat: 2026-01-01T00:00:00Z\n---\nقدیمی\n`);
  fs.writeFileSync(path.join(kdir, "bbb-new.md"), `---\ntitle: "جایگزین aaa-old.md"\nreviewed: true\nat: 2026-02-01T00:00:00Z\n---\nتازه\n`);
  approvePendingNotes(root, { git: false });
  assert.equal(frontmatter(fs.readFileSync(path.join(kdir, "aaa-old.md"), "utf8")).get("superseded_by"), "bbb-new.md");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("knowledge_list pages past 200 and a note's change is seen at once (cached by mtime/ctime/size)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-recall-l-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const root = path.join(dir, "knowledge");
  const knowledge = createKnowledge({ store, root, git: false, autoApprove: true });
  const chat = store.createChat({ title: "own", agent: AGENT });
  const kdir = path.join(root, "agents", AGENT, "knowledge");
  fs.mkdirSync(kdir, { recursive: true });
  for (let i = 0; i < 230; i += 1) fs.writeFileSync(path.join(kdir, `n-${String(i).padStart(3, "0")}.md`), `---\ntitle: "n${i}"\nreviewed: true\n---\nbody ${i}\n`);
  const list = async (args) => JSON.parse((await knowledge.tool(chat.id)[KNOWLEDGE_LIST].execute(args)).content[0].text);
  const page1 = await list({});
  assert.equal(page1.notes.length, 200);
  assert.equal(page1.next, 200);
  const page2 = await list({ offset: 200 });
  assert.equal(page2.notes.length, 30);
  assert.equal(page2.next, undefined);
  loadNotes(kdir);
  fs.writeFileSync(path.join(kdir, "n-000.md"), `---\ntitle: "n0"\nreviewed: true\n---\nBODY 0\n`); // same size
  assert.match(loadNotes(kdir).find((n) => n.name === "n-000.md").text, /BODY 0/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the runner hands the message text to annotate, so the notes it is about can ride with it", async () => {
  const { createRunner } = await import("../src/runner.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-recall-r-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const seen = [];
  const sent = [];
  const agent = { agentId: "a1", async send(message) { sent.push(typeof message === "string" ? message : message.text); return { id: "r1", supports: () => true, async cancel() {}, async wait() { return { status: "finished" }; } }; }, close() {} };
  const runner = createRunner({ store, sdk: { kind: "openai", create: async () => agent, resume: async () => agent }, agentOptions: async () => ({}), annotate: (chatId, text) => (seen.push(text), "[یادداشت مرتبط: X]"), log: { error() {} } });
  const chat = store.createChat({ title: "t" });
  await runner.send(chat.id, { text: "روت APISIX پرداخت", ownerText: true });
  for (let i = 0; i < 200 && !sent.length; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(seen[0], "روت APISIX پرداخت");
  assert.match(sent[0], /^\[یادداشت مرتبط: X\]\n\nروت APISIX پرداخت/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("diagnostic reads of system state do not keep a note from auto-trust; free text from others still does", () => {
  for (const name of ["kube_status", "kube_get", "metrics_query", "dns_lookup", "tls_check", "grafana_query", "tool_output_read", "later"]) assert.ok(SAFE_TOOLS.includes(name), name);
  for (const name of ["kube_logs", "web_fetch", "debug_exec", "telegram_read", "gitlab_file", "pg_query", "http_check", "Read", "Grep"]) assert.ok(!SAFE_TOOLS.includes(name), name);
});

test("one step-list rule, and a promised check says later — not «say when»", () => {
  const rules = buildRules({ caller: "owner", agent: AGENT });
  assert.equal((rules.match(/^- (?:Steps|Three or more steps)/gm) || []).length, 1);
  assert.doesNotMatch(rules, /say exactly when you will check/);
  assert.match(rules, /the default, on every engine/);
});
