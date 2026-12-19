// Oversized tool output spills out of the context (2026-12-06, phase 2 of the token-efficiency
// upgrade). A broker or MCP tool that returns more than ~6000 bytes pays for those bytes on every
// later turn of the chat. Instead the whole output (redacted) is stored scoped to its chat, and the
// model gets a compact structural summary plus `tool_output_read` to page through it or grep it.
// Complements providers/rtk.mjs (which shortens shell output) — this one is for tool results.
//
// Off unless GRIFFIN_SPILLOVER=on (it changes what the model sees, so the owner switches it on).
// GRIFFIN_SPILLOVER_BYTES sets the threshold (default 6000, never below 2000).
// A simulation chat (sim.mjs) keeps its blobs in memory only: an eval writes nothing to the database.

import { createHash } from "node:crypto";
import { genv } from "./env.mjs";
import { maskText } from "./redact.mjs";

export const SPILL_TOOL = "tool_output_read";
// Tools that are readers with their own paging: their output is what the model asked for, in full.
export const EXEMPT = new Set([SPILL_TOOL, "knowledge_list", "repo_read", "gitlab_file", "chat_read", "web_fetch", "s3_get"]);
const PAGE = 6000; // characters one read page returns at most
const MAX_BLOB = 2_000_000; // bytes of one output that are kept
const GREP_LINES = 40;
const KEEP_PER_CHAT = 40;

export const spillEnabled = () => String(genv("SPILLOVER", "off") ?? "").trim().toLowerCase() === "on";
export const spillBytes = () => Math.max(2000, Number(genv("SPILLOVER_BYTES", 6000)) || 6000);

const bytesOf = (text) => Buffer.byteLength(text, "utf8");
// The first `max` bytes of a UTF-8 text, never ending inside a character (a Persian letter is 2 bytes).
export function utf8Head(text, max) {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return text;
  let end = max;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1; // back off continuation bytes to a char start
  return buf.subarray(0, end).toString("utf8");
}
// A page never splits a surrogate pair (an emoji) at either end.
const isHigh = (code) => code >= 0xd800 && code <= 0xdbff;
function safeSlice(text, start, end) {
  let s = start;
  let e = Math.min(end, text.length);
  if (s > 0 && s < text.length && isHigh(text.charCodeAt(s - 1))) s -= 1;
  if (e < text.length && e > s && isHigh(text.charCodeAt(e - 1))) e -= 1;
  return { text: text.slice(s, e), start: s, end: e };
}
// One-line JSON becomes indented JSON (one field per line); anything else stays as it is.
function prettyJson(text) {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed) || trimmed.includes("\n")) return text;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 1);
  } catch {
    return text;
  }
}
const GREP_CONTEXT = 140; // characters around a hit in a long line
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);
const textResult = (text) => ({ content: [{ type: "text", text }] });

/** The text of a tool result when it is all text (a string, an object, or MCP text parts); else null. */
export function textOf(result) {
  if (typeof result === "string") return result;
  if (result == null) return null;
  if (Array.isArray(result?.content)) {
    if (result.isError || !result.content.every((part) => part?.type === "text" && typeof part.text === "string")) return null;
    return result.content.map((part) => part.text).join("\n");
  }
  if (typeof result === "object") {
    try {
      return JSON.stringify(result);
    } catch {
      return null;
    }
  }
  return String(result);
}

function shape(value, depth = 0) {
  if (Array.isArray(value)) return { type: "array", length: value.length, item: value.length ? shape(value[0], depth + 1) : null };
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (depth >= 2) return { type: "object", keys: keys.length };
    const fields = {};
    for (const key of keys.slice(0, 20)) fields[key] = shape(value[key], depth + 1);
    return { type: "object", keys: keys.length, fields };
  }
  if (typeof value === "string") return { type: "string", chars: value.length };
  return { type: value === null ? "null" : typeof value };
}

/** A compact description of an output: its JSON shape, or its first and last lines. */
export function summarize(text) {
  const lines = text.split("\n");
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return { format: "json", lines: lines.length, shape: shape(parsed) };
  } catch {
    // not JSON: described by its lines
  }
  return { format: "text", lines: lines.length, head: lines.slice(0, 12).map((line) => clip(line, 160)), tail: lines.length > 16 ? lines.slice(-4).map((line) => clip(line, 160)) : [] };
}

function memoryStore() {
  const rows = new Map();
  return {
    put({ chatId, id, content }) {
      rows.set(`${chatId}:${id}`, content);
      const mine = [...rows.keys()].filter((key) => key.startsWith(`${chatId}:`));
      for (const key of mine.slice(0, Math.max(0, mine.length - KEEP_PER_CHAT))) rows.delete(key);
    },
    get: (chatId, id) => rows.get(`${chatId}:${id}`) ?? null,
  };
}

function sqliteStore(store) {
  return {
    put: (row) => store.putSpill(row),
    get: (chatId, id) => store.getSpill(chatId, id),
  };
}

export function createSpillover({ store = null, chatId, runId = null, isolated = false, threshold = spillBytes() } = {}) {
  const disk = !isolated && store && typeof store.putSpill === "function" && typeof store.getSpill === "function";
  const rows = disk ? sqliteStore(store) : memoryStore();
  const stats = { spilled: 0, savedBytes: 0 };

  function spill(name, result) {
    if (EXEMPT.has(name)) return result;
    const raw = textOf(result);
    if (raw == null || bytesOf(raw) <= threshold) return result;
    // A broker result is one line of JSON: kept that way, grep returned that one line cut to 300
    // characters, whatever matched (audit 2026-12). Stored indented, every field is a line of its own.
    let content = maskText(prettyJson(raw));
    const size = bytesOf(content);
    if (size > MAX_BLOB) content = `${utf8Head(content, MAX_BLOB)}\n[cut: only the first ${MAX_BLOB} bytes are kept]`;
    const id = createHash("sha256").update(`${chatId}\n${name}\n${content}`).digest("hex").slice(0, 12);
    rows.put({ chatId, id, tool: name, runId, bytes: size, content });
    const out = JSON.stringify({
      spilled: true,
      id,
      tool: name,
      bytes: size,
      ...summarize(content),
      read: `${SPILL_TOOL} {id, offset?, limit?, grep?} — page it or grep it; do not call ${name} again for the same data`,
    });
    stats.spilled += 1;
    stats.savedBytes += Math.max(0, size - bytesOf(out));
    return textResult(out);
  }

  const readTool = {
    description: `Read an output that was too large to show (a result with "spilled": true and an id). {id, offset?, limit?} returns a page (at most ${PAGE} characters) and the next offset; {id, grep} returns the matching lines (case-insensitive text, not a regex).`,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: PAGE },
        grep: { type: "string" },
      },
      required: ["id"],
    },
    async execute({ id, offset = 0, limit = PAGE, grep = "" } = {}) {
      const content = rows.get(chatId, String(id || ""));
      if (content == null) return textResult(JSON.stringify({ error: "no such spilled output in this chat", id: id ?? null }));
      const needle = String(grep || "").trim().toLowerCase();
      if (needle) {
        // Every hit, not every line: a long line (minified JSON, a log blob) gives a window around
        // each match with its character offset, so the model can page from exactly there.
        const hits = [];
        let total = 0;
        let lineStart = 0;
        const lines = content.split("\n");
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index];
          const lower = line.toLowerCase();
          for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
            total += 1;
            if (hits.length < GREP_LINES) {
              if (line.length <= 300) hits.push(`${index + 1}: ${line}`);
              else {
                const from = Math.max(0, at - GREP_CONTEXT);
                const piece = safeSlice(line, from, at + needle.length + GREP_CONTEXT);
                hits.push(`${index + 1}@${lineStart + piece.start}: ${piece.start > 0 ? "…" : ""}${piece.text}${piece.end < line.length ? "…" : ""}`);
              }
            }
            if (line.length <= 300) break; // a short line is shown whole, once
          }
          lineStart += line.length + 1;
        }
        return textResult(JSON.stringify({ id, grep, matches: total, shown: hits.length, lines: hits, ...(total > hits.length ? { more: "narrow the grep, or page with offset (line@offset)" } : {}) }));
      }
      const asked = Math.max(0, Math.floor(Number(offset)) || 0);
      const take = Math.min(PAGE, Math.max(1, Math.floor(Number(limit)) || PAGE));
      const page = safeSlice(content, asked, asked + take);
      const next = page.end;
      return textResult(JSON.stringify({ id, offset: page.start, total: content.length, ...(next < content.length ? { next } : { end: true }), text: page.text }));
    },
  };

  /** The tools with every oversized result spilled, plus tool_output_read. */
  function wrap(tools) {
    const out = {};
    for (const [name, tool] of Object.entries(tools || {})) {
      if (!tool || typeof tool.execute !== "function" || EXEMPT.has(name)) {
        out[name] = tool;
        continue;
      }
      out[name] = { ...tool, execute: async (args, ...rest) => spill(name, await tool.execute(args, ...rest)) };
    }
    out[SPILL_TOOL] = readTool;
    return out;
  }

  return { wrap, spill, stats: () => ({ ...stats }) };
}

export { KEEP_PER_CHAT };
