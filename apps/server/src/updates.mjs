// Maps @cursor/sdk InteractionUpdate (the single onDelta source) to stored events.
// Text is passed through untouched: SDK deltas already carry their own whitespace.
// Tool args/results pass through redactArgs/redactResult: the event log is a chat timeline,
// and secrets must not persist in it (the agent still gets the real result).

import { tr } from "./i18n.mjs";
import { redactArgs, redactResult } from "./redact.mjs";

const MAX_STRING = 32_000;
// i18n-dynamic-start
const NUDGE_NOTES = {
  stale: "بعد از سکوت طولانی، تذکر ادامه به موتور داده شد",
  leaked: "جواب شبیه خلاصهٔ داخلی موتور بود؛ دوباره خواسته شد",
  empty: "نوبت خالی بود؛ ادامه خواسته شد",
  malformed: "فراخوانی ابزار نامعتبر بود؛ دوباره خواسته شد",
  continue: "جواب قول کاری را داد؛ ادامهٔ همان کار خواسته شد",
  errors: "چند خطای پشت‌سرهم؛ خواندن خطاها خواسته شد",
  silent: "مدتی بی‌متن کار کرد؛ یک خط پیشرفت خواسته شد",
  "small-commands": "دستورهای کوچک پشت‌سرهم؛ اسکریپت کامل خواسته شد",
  stuck: "همان فراخوانی تکرار شد؛ تذکر داده شد",
  note: "یادداشت وضعیت به موتور رسید",
};
// i18n-dynamic-end

export function eventsFromUpdate(update) {
  switch (update?.type) {
    case "text-delta":
      return update.text ? [{ type: "text", data: { text: update.text } }] : [];
    case "thinking-delta":
      return update.text ? [{ type: "thinking", data: { text: update.text } }] : [];
    case "thinking-completed":
      return [{ type: "thinking.done", data: { durationMs: update.thinkingDurationMs ?? null } }];
    case "tool-call-started":
      return [{ type: "tool.started", data: toolData(update) }];
    case "partial-tool-call":
      return [{ type: "tool.updated", data: toolData(update) }];
    case "tool-call-completed":
      return [{ type: "tool.done", data: { ...toolData(update), result: redactResult(nameOf(update), clip(update.toolCall?.result ?? null)) } }];
    case "turn-ended":
      return update.usage ? [{ type: "usage", data: clip(update.usage) }] : [];
    // One request of a Claude turn (claude-events.mjs): the context meter's, never added to a total.
    case "request-usage":
      return update.usage ? [{ type: "usage.request", data: clip(update.usage) }] : [];
    // The engine took a steered message into its next request: the thread places it there.
    case "user-message-appended":
      return [{ type: "user.read", data: {} }];
    // A system nudge an engine put into its own session (providers/openai.mjs): shown, never hidden.
    case "nudge":
      return [{ type: "run.phase", data: { phase: "nudge", note: tr(NUDGE_NOTES[update.kind] || "تذکر سیستمی به موتور"), detail: { kind: update.kind || null } } }];
    case "summary-started":
      return [{ type: "run.phase", data: { phase: "summarizing" } }];
    // An engine retrying a refused/dropped request, or a closed plan window (web run-phase.js labels).
    case "api-retry":
      return [{ type: "run.phase", data: { phase: "retrying", detail: { attempt: update.attempt ?? null, max: update.maxRetries ?? null, delayMs: update.delayMs ?? 0, status: update.status ?? null } } }];
    case "rate-limit":
      return update.status === "rejected" ? [{ type: "run.phase", data: { phase: "limited", detail: { resetsAt: update.resetsAt ?? null, limitType: update.limitType ?? null } } }] : [];
    case "checkpoint":
      // Claude: the session entry this run ended on, so a fork can start from this reply.
      return update.lastMessageId ? [{ type: "checkpoint", data: { lastMessageId: update.lastMessageId, sessionId: update.sessionId ?? null } }] : [];
    default:
      // token-delta, step-*, shell-output-delta, tool-call-delta, fast-mode (the runner keeps it):
      // not needed for the timeline.
      return [];
  }
}

export function nameOf(update) {
  const call = update?.toolCall || {};
  if (call.type !== "mcp") return call.type || "tool";
  const args = call.args ?? {};
  return args.providerIdentifier === "custom-user-tools" ? args.toolName : `mcp:${args.toolName}`;
}

function toolData(update) {
  const call = update.toolCall || {};
  let name = call.type || "tool";
  let args = call.args ?? null;
  if (name === "mcp" && args) {
    // Custom tools arrive as MCP calls on the synthetic "custom-user-tools" server.
    name = args.providerIdentifier === "custom-user-tools" ? args.toolName : `mcp:${args.toolName}`;
    args = args.args ?? null;
  }
  // parentCallId: a Claude sub-agent's own call, tagged with its Agent call (claude-events.mjs) — kept so
  // the sub-agent's transcript can be opened as a subchat (tasks.mjs).
  return { callId: update.callId, name, args: redactArgs(name, clip(args)), ...(update.parentCallId ? { parentCallId: String(update.parentCallId) } : {}) };
}

export function clip(value, depth = 0) {
  if (typeof value === "string") {
    return value.length > MAX_STRING
      ? `${value.slice(0, MAX_STRING)}\n… [${value.length - MAX_STRING} chars truncated]`
      : value;
  }
  if (!value || typeof value !== "object" || depth > 8) return value;
  if (Array.isArray(value)) return value.slice(0, 500).map((item) => clip(item, depth + 1));
  if (isBinary(value)) return `[binary omitted: ${binaryLength(value)} bytes]`;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    // Image content (tool results) is kept out of the event log; the text part has its media id.
    // The SDK hands image data back as a byte array ({"0":255,"1":216,…}), not base64.
    out[key] = key === "data" && typeof item === "string" && item.length > 2_000 && ("mimeType" in value || value.type === "image")
      ? `[image omitted: ${item.length} base64 chars]`
      : clip(item, depth + 1);
  }
  return out;
}

// Typed arrays, Buffers, or their JSON form: an object whose keys are exactly 0..n-1 with byte values.
function isBinary(value) {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return true;
  if (value?.type === "Buffer" && Array.isArray(value.data)) return true;
  const keys = Object.keys(value);
  if (keys.length < 64) return false;
  for (let i = 0; i < 64; i += 1) {
    if (keys[i] !== String(i) || typeof value[keys[i]] !== "number") return false;
  }
  return keys[keys.length - 1] === String(keys.length - 1);
}

function binaryLength(value) {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value.byteLength;
  if (value?.type === "Buffer") return value.data.length;
  return Object.keys(value).length;
}
