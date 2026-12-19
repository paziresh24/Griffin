import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { SPILL_TOOL, EXEMPT, createSpillover, spillEnabled, spillBytes, summarize, textOf } from "../src/tool-spillover.mjs";

const big = (rows) => JSON.stringify({ items: Array.from({ length: rows }, (_, i) => ({ id: i, name: `row-${i}`, note: "x".repeat(40) })), total: rows });
const mcp = (text) => ({ content: [{ type: "text", text }] });
const parse = (result) => JSON.parse(result.content[0].text);
const toolOf = (text) => ({ description: "t", inputSchema: { type: "object", properties: {} }, execute: async () => mcp(text) });

test("off by default; GRIFFIN_SPILLOVER=on switches it on; the threshold never goes below 2000 bytes", (t) => {
  const prev = { on: process.env.GRIFFIN_SPILLOVER, bytes: process.env.GRIFFIN_SPILLOVER_BYTES };
  t.after(() => {
    for (const [key, value] of [["GRIFFIN_SPILLOVER", prev.on], ["GRIFFIN_SPILLOVER_BYTES", prev.bytes]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  delete process.env.GRIFFIN_SPILLOVER;
  delete process.env.GRIFFIN_SPILLOVER_BYTES;
  assert.equal(spillEnabled(), false);
  assert.equal(spillBytes(), 6000);
  process.env.GRIFFIN_SPILLOVER = "on";
  assert.equal(spillEnabled(), true);
  process.env.GRIFFIN_SPILLOVER_BYTES = "10";
  assert.equal(spillBytes(), 2000);
});

test("a small result passes through untouched; an oversized one becomes a summary with an id", async () => {
  const spill = createSpillover({ chatId: "c1", threshold: 6000 });
  const tools = spill.wrap({ small: toolOf("hello"), large: toolOf(big(200)) });
  assert.equal((await tools.small.execute({})).content[0].text, "hello");
  const out = parse(await tools.large.execute({}));
  assert.equal(out.spilled, true);
  assert.equal(out.tool, "large");
  assert.equal(out.format, "json");
  assert.equal(out.shape.fields.items.type, "array");
  assert.equal(out.shape.fields.items.length, 200);
  assert.match(out.id, /^[0-9a-f]{12}$/);
  assert.match(out.read, new RegExp(SPILL_TOOL));
  assert.ok(Buffer.byteLength(JSON.stringify(out)) < 1800, "the summary stays compact");
  assert.ok(spill.stats().savedBytes > 5000);
  assert.equal(spill.stats().spilled, 1);
});

test("the size test is in UTF-8 bytes: Persian text of 3000 characters is over 6000 bytes", async () => {
  const spill = createSpillover({ chatId: "c1", threshold: 6000 });
  const persian = "سلام ".repeat(1000); // 5000 characters, ~9000 bytes
  assert.ok(persian.length < 6000 && Buffer.byteLength(persian) > 6000);
  const out = parse(await spill.wrap({ t: toolOf(persian) }).t.execute({}));
  assert.equal(out.spilled, true);
  assert.equal(out.format, "text");
});

test("tool_output_read pages through the whole output and ends", async () => {
  const text = big(300);
  const tools = createSpillover({ chatId: "c1", threshold: 6000 }).wrap({ large: toolOf(text) });
  const { id } = parse(await tools.large.execute({}));
  let offset = 0;
  let rebuilt = "";
  for (let i = 0; i < 100; i += 1) {
    const page = parse(await tools[SPILL_TOOL].execute({ id, offset }));
    assert.ok(page.text.length <= 6000);
    rebuilt += page.text;
    if (page.end) break;
    offset = page.next;
  }
  assert.equal(rebuilt, JSON.stringify(JSON.parse(text), null, 1), "one-line JSON is kept indented, one field per line");
});

test("tool_output_read greps case-insensitively, capped, with line numbers", async () => {
  const lines = Array.from({ length: 800 }, (_, i) => (i % 2 ? `Alpha line ${i}` : `beta line ${i}`)).join("\n");
  const tools = createSpillover({ chatId: "c1", threshold: 3000 }).wrap({ large: toolOf(lines) });
  const { id } = parse(await tools.large.execute({}));
  const found = parse(await tools[SPILL_TOOL].execute({ id, grep: "ALPHA" }));
  assert.equal(found.matches, 400);
  assert.equal(found.shown, 40);
  assert.match(found.lines[0], /^2: Alpha line 1$/);
  assert.equal(parse(await tools[SPILL_TOOL].execute({ id, grep: "no-such-text" })).matches, 0);
});

test("grep on a broker's one-line JSON finds the field, not the first 300 characters of the line", async () => {
  const items = Array.from({ length: 400 }, (_, i) => ({ name: `pod-${i}`, status: i === 377 ? "CrashLoopBackOff" : "Running" }));
  const tools = createSpillover({ chatId: "c1", threshold: 3000 }).wrap({ kube_get: toolOf(JSON.stringify({ items })) });
  const { id } = parse(await tools.kube_get.execute({}));
  const found = parse(await tools[SPILL_TOOL].execute({ id, grep: "crashloop" }));
  assert.equal(found.matches, 1);
  assert.match(found.lines[0], /CrashLoopBackOff/);
});

test("grep in a long non-JSON line returns a window around every hit, with its offset to page from", async () => {
  const line = `${"a".repeat(5000)}NEEDLE${"b".repeat(5000)}NEEDLE${"c".repeat(100)}`;
  const tools = createSpillover({ chatId: "c1", threshold: 3000 }).wrap({ large: toolOf(line) });
  const { id } = parse(await tools.large.execute({}));
  const found = parse(await tools[SPILL_TOOL].execute({ id, grep: "needle" }));
  assert.equal(found.matches, 2);
  assert.match(found.lines[0], /^1@4860: …a+NEEDLEb+…$/);
  assert.ok(found.lines[1].includes("NEEDLE"));
});

test("UTF-8 safe: the byte cap and the pages never split a character", async () => {
  const { utf8Head } = await import("../src/tool-spillover.mjs");
  assert.equal(utf8Head("سلام", 3), "س", "2-byte letters: 3 bytes keep one whole letter");
  assert.ok(!utf8Head("😀😀", 5).includes("�"));
  const text = "😀".repeat(5000);
  const tools = createSpillover({ chatId: "c1", threshold: 3000 }).wrap({ large: toolOf(text) });
  const { id } = parse(await tools.large.execute({}));
  const page = parse(await tools[SPILL_TOOL].execute({ id, offset: 1, limit: 7 }));
  assert.ok(!/[\uD800-\uDBFF]$/.test(page.text) && !/^[\uDC00-\uDFFF]/.test(page.text), "no lone surrogate at either end");
});

test("a secret in the output is masked before it is stored", async () => {
  const text = `${"line\n".repeat(2000)}Authorization: Bearer sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n`;
  const tools = createSpillover({ chatId: "c1", threshold: 3000 }).wrap({ large: toolOf(text) });
  const { id } = parse(await tools.large.execute({}));
  const found = parse(await tools[SPILL_TOOL].execute({ id, grep: "authorization" }));
  assert.ok(!JSON.stringify(found).includes("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), "the key must not be readable back");
});

test("readers with their own paging and non-text results are left alone; errors pass through", async () => {
  const spill = createSpillover({ chatId: "c1", threshold: 3000 });
  const image = { content: [{ type: "image", data: "x".repeat(20000), mimeType: "image/png" }] };
  const failing = { isError: true, content: [{ type: "text", text: "e".repeat(20000) }] };
  const tools = spill.wrap({ knowledge_list: toolOf(big(300)), img: { execute: async () => image }, boom: { execute: async () => failing } });
  assert.equal((await tools.knowledge_list.execute({})).content[0].text, big(300));
  assert.equal(await tools.img.execute({}), image);
  assert.equal(await tools.boom.execute({}), failing);
  assert.ok(EXEMPT.has("knowledge_list") && EXEMPT.has(SPILL_TOOL));
});

test("an output belongs to its chat: another chat cannot read it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spill-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  try {
    const a = createSpillover({ store, chatId: "chat-a", threshold: 3000 }).wrap({ large: toolOf(big(200)) });
    const b = createSpillover({ store, chatId: "chat-b", threshold: 3000 }).wrap({});
    const { id } = parse(await a.large.execute({}));
    assert.ok(parse(await a[SPILL_TOOL].execute({ id })).text.length > 0);
    assert.match(parse(await b[SPILL_TOOL].execute({ id })).error, /no such spilled output/);
  } finally {
    store.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the database keeps the newest 40 outputs per chat", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spill-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  try {
    for (let i = 0; i < 45; i += 1) store.putSpill({ chatId: "c", id: `id${i}`, tool: "t", bytes: 5, content: `body${i}` });
    store.putSpill({ chatId: "other", id: "keep", tool: "t", bytes: 5, content: "kept" });
    assert.equal(store.getSpill("c", "id0"), null);
    assert.equal(store.getSpill("c", "id4"), null);
    assert.equal(store.getSpill("c", "id5"), "body5");
    assert.equal(store.getSpill("c", "id44"), "body44");
    assert.equal(store.getSpill("other", "keep"), "kept");
  } finally {
    store.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a simulation chat keeps outputs in memory: the database gets nothing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spill-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  try {
    const sim = createSpillover({ store, chatId: "sim-chat", isolated: true, threshold: 3000 }).wrap({ large: toolOf(big(200)) });
    const { id } = parse(await sim.large.execute({}));
    assert.ok(parse(await sim[SPILL_TOOL].execute({ id })).text.length > 0, "readable inside the run");
    assert.equal(store.getSpill("sim-chat", id), null, "never written to the database");
  } finally {
    store.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the same output in the same chat has the same id; textOf and summarize read the shapes", () => {
  const spill = createSpillover({ chatId: "c1", threshold: 3000 });
  const a = parse(spill.spill("t", mcp(big(200))));
  const b = parse(spill.spill("t", mcp(big(200))));
  assert.equal(a.id, b.id);
  assert.equal(textOf("plain"), "plain");
  assert.equal(textOf(null), null);
  assert.equal(textOf({ a: 1 }), '{"a":1}');
  assert.equal(summarize("a\nb\nc").format, "text");
  assert.equal(summarize('{"a":[1,2]}').shape.fields.a.length, 2);
});

test("the spillover is wired into the tool pipeline behind its switch", () => {
  const index = fs.readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  assert.match(index, /import \{ createSpillover, spillEnabled \} from "\.\/tool-spillover\.mjs"/);
  assert.match(index, /const spiller = spillEnabled\(\) \? createSpillover\(/);
  assert.match(index, /if \(spiller\) filtered = spiller.wrap\(filtered\)/);
});
