import test from "node:test";
import assert from "node:assert/strict";
import { createClaudeEventBridge } from "../src/providers/claude-events.mjs";

// 2026-12-21 (chat e54a2827, claude-synthetic): the adapter put the first content token before the
// last reasoning delta — thinking, text «و», thinking «.», text «\n\nضعیت…» — and every kind switch
// became a new row, cutting words in two (94 cuts in one chat).

const ev = (event) => ({ type: "stream_event", event });
const start = (index, type) => ev({ type: "content_block_start", index, content_block: { type } });
const delta = (index, d) => ev({ type: "content_block_delta", index, delta: d });
const stop = (index) => ev({ type: "content_block_stop", index });
const think = (index, text) => delta(index, { type: "thinking_delta", thinking: text });
const say = (index, text) => delta(index, { type: "text_delta", text });
const run = (frames) => {
  const b = createClaudeEventBridge();
  return frames.flatMap((f) => b.consume(f));
};
const shape = (updates) => updates.map((u) => (u.type === "text-delta" ? `T:${u.text}` : u.type === "thinking-delta" ? `K:${u.text}` : u.type));

test("late reasoning after a tiny text rejoins the thinking and the separator is dropped", () => {
  const out = run([
    ev({ type: "message_start", message: { id: "m1" } }),
    start(0, "thinking"), think(0, "Let's inspect"), stop(0),
    start(1, "text"), say(1, "و"), stop(1),
    start(2, "thinking"), think(2, "."), stop(2),
    start(3, "text"), say(3, "\n\nضعیت MR 835"), say(3, " را می‌خوانم."), stop(3),
    ev({ type: "message_delta", usage: { output_tokens: 5 } }),
    ev({ type: "message_stop" }),
  ]);
  assert.deepEqual(shape(out), [
    "K:Let's inspect", "K:.", "thinking-completed", "T:و", "T:ضعیت MR 835", "T: را می‌خوانم.", "request-usage",
  ]);
});

test("a tiny first token «**» followed by late reasoning keeps its place", () => {
  const out = run([
    start(0, "thinking"), think(0, "check the"), stop(0),
    start(1, "text"), say(1, "**"), stop(1),
    start(2, "thinking"), think(2, " short."), stop(2),
    start(3, "text"), say(3, "نصب شد.**"), stop(3),
  ]);
  assert.deepEqual(shape(out), ["K:check the", "K: short.", "thinking-completed", "T:**", "T:نصب شد.**"]);
});

test("normal order is unchanged: the thinking end comes before the first text, which streams at once", () => {
  const out = run([
    start(0, "thinking"), think(0, "hmm"), stop(0),
    start(1, "text"), say(1, "سلام، این یک جواب کامل است"), stop(1),
  ]);
  assert.deepEqual(shape(out), ["K:hmm", "thinking-completed", "T:سلام، این یک جواب کامل است"]);
});

test("a short real text before a tool call is shown, in order", () => {
  const out = run([
    start(0, "thinking"), think(0, "x"), stop(0),
    start(1, "text"), say(1, "OK"), stop(1),
    start(2, "tool_use"),
  ]);
  const types = shape(out);
  assert.equal(types[0], "K:x");
  assert.deepEqual(types.slice(1, 3), ["thinking-completed", "T:OK"]);
  assert.equal(types[3], "tool-call-started");
});

test("a held tiny text is released before the whole assistant message and the result", () => {
  const b = createClaudeEventBridge();
  const frames = [
    ev({ type: "message_start", message: { id: "m9" } }),
    start(0, "thinking"), think(0, "a"), stop(0),
    start(1, "text"), say(1, "ب"), stop(1),
  ].flatMap((f) => b.consume(f));
  const rest = b.consume({ type: "assistant", message: { id: "m9", content: [{ type: "text", text: "ب" }] } });
  assert.deepEqual(shape([...frames, ...rest]), ["K:a", "thinking-completed", "T:ب"]); // not doubled
});

test("an intermediate assistant message before content_block_stop flushes held text without doubling it", () => {
  const out = run([
    ev({ type: "message_start", message: { id: "m10" } }),
    start(0, "thinking"), think(0, "hmm"), stop(0),
    start(1, "text"), say(1, "دار"),
    { type: "assistant", message: { id: "m10", content: [{ type: "text", text: "دار" }] } },
    say(1, "د"), stop(1),
    { type: "assistant", message: { id: "m10", content: [{ type: "text", text: "دارد" }] } },
  ]);
  assert.deepEqual(shape(out), ["K:hmm", "thinking-completed", "T:دار", "T:د"]);
});

test("a misplaced first token longer than 4 chars (e.g. «نتیجهٔ») still holds and merges late reasoning", () => {
  const out = run([
    ev({ type: "message_start", message: { id: "m11" } }),
    start(0, "thinking"), think(0, "check"), stop(0),
    start(1, "text"), say(1, "نتیجهٔ"), stop(1),
    start(2, "thinking"), think(2, "."), stop(2),
    start(3, "text"), say(3, "\n\nاین است"), stop(3),
  ]);
  assert.deepEqual(shape(out), ["K:check", "K:.", "thinking-completed", "T:نتیجهٔ", "T:این است"]);
});

test("stripLeading drops only initial \\n\\n and keeps real spaces after the repair", () => {
  const spaceOnly = run([
    start(0, "thinking"), think(0, "x"), stop(0),
    start(1, "text"), say(1, "در"), stop(1),
    start(2, "thinking"), think(2, "."), stop(2),
    start(3, "text"), say(3, " اینجا"), stop(3),
  ]);
  assert.deepEqual(shape(spaceOnly), ["K:x", "K:.", "thinking-completed", "T:در", "T: اینجا"]);

  const newlineThenSpace = run([
    start(0, "thinking"), think(0, "x"), stop(0),
    start(1, "text"), say(1, "در"), stop(1),
    start(2, "thinking"), think(2, "."), stop(2),
    start(3, "text"), say(3, "\n"), say(3, "\n اینجا"), stop(3),
  ]);
  assert.deepEqual(shape(newlineThenSpace), ["K:x", "K:.", "thinking-completed", "T:در", "T: اینجا"]);

  const trailingSpaceThenNewlines = run([
    start(0, "thinking"), think(0, "x"), stop(0),
    start(1, "text"), say(1, "در "), stop(1),
    start(2, "thinking"), think(2, "."), stop(2),
    start(3, "text"), say(3, "\n\nاینجا"), stop(3),
  ]);
  assert.deepEqual(shape(trailingSpaceThenNewlines), ["K:x", "K:.", "thinking-completed", "T:در ", "T:اینجا"]);
});
