import { agentSlug } from "../persona.mjs";
// Maps Claude Agent SDK messages (incl. Anthropic stream_event) to the same InteractionUpdate
// shapes Cursor emits, so eventsFromUpdate / the timeline stay provider-agnostic.

// The app's own MCP server is named after the assistant (claude.mjs mcpName); chats from before
// 2026-10-17 carry mcp__griffin__ in their history.
const ownMcp = () => new RegExp(`^mcp__(?:${agentSlug()}|griffin)__`);

// reportWindow: the turn's usage carries the SDK's modelUsage window (Qoder). Claude Code's own runs read
// the exact getContextUsage instead: its modelUsage may name the compaction cap or echo an endpoint's env.
export function createClaudeEventBridge({ reportWindow = false } = {}) {
  const blocks = new Map(); // index -> { kind, callId, name, partial }
  // callId -> { name, args }: a tool_result carries neither, and a completion named "tool" hid
  // end_agent from finalText — text written after it reached the colleague (2026-10-08).
  const calls = new Map();
  const remember = (callId, name, args, rawName) => {
    calls.set(callId, { name, args, rawName: rawName ?? calls.get(callId)?.rawName });
  };
  let thinkingStartedAt = null;
  // The newest conversation entry (assistant/user message uuid): where a fork of this turn ends.
  let lastChainUuid = null;
  // A local slash command (/cost, /context…) answers without the model: its text comes as a
  // local_command_output message and/or the result's `result`. Shown once.
  let localOutputShown = false;
  // Tool calls already announced: with includePartialMessages a tool_use comes once as a stream block
  // and again in the completed assistant message — one tool.started per call (audit 2026-12).
  const started = new Set();
  // Text shown in this turn, and the API messages whose text streamed as deltas: an assistant
  // message whose text never streamed (no partial frames for it) is shown whole instead of dropped.
  let turnText = false;
  let streamId = null;
  const streamedText = new Set();

  // Synthetic (and other OpenAI-style → Anthropic adapters) can put the first content token BEFORE
  // the last reasoning delta of the same chunk: thinking ✓, text «و», thinking «.», text «\n\nضعیت…»
  // (94 such cuts in one chat, 2026-12-21). Each kind switch is a new row, so words were cut in two.
  // A thinking block's end is therefore held until the next block shows what follows: a tiny text
  // block then a thinking block is that misorder — the late thinking joins the one before it and the
  // tiny text goes after it; anything else releases the held pieces in their original order.
  let heldDone = null; // { durationMs } of a thinking block whose end is not yet announced
  let lateText = null; // a tiny text block that came right after it (held back too)
  let stripLeading = 0; // leading newlines (up to \n\n) to drop from the text block after a repair
  const TINY_TEXT = 16; // characters (trimmed) a misplaced first token can have

  function releaseHeld() {
    const out = [];
    if (heldDone) out.push({ type: "thinking-completed", thinkingDurationMs: heldDone.durationMs });
    if (lateText) {
      turnText = true;
      streamedText.add(streamId);
      out.push({ type: "text-delta", text: lateText });
    }
    for (const state of blocks.values()) {
      if (state.kind !== "text" || !state.hold) continue;
      state.hold = false;
      if (state.buf) {
        turnText = true;
        streamedText.add(streamId);
        out.push({ type: "text-delta", text: state.buf });
        state.buf = "";
      }
    }
    heldDone = null;
    lateText = null;
    stripLeading = 0;
    return out;
  }

  function flushThinkingDone() {
    if (thinkingStartedAt == null) return [];
    const durationMs = Date.now() - thinkingStartedAt;
    thinkingStartedAt = null;
    heldDone = { durationMs };
    return [];
  }

  function onStreamEvent(event) {
    if (!event || typeof event !== "object") return [];
    switch (event.type) {
      case "message_start": {
        const out = releaseHeld();
        streamId = event.message?.id || null;
        return out;
      }
      case "message_stop":
        return releaseHeld();
      case "content_block_start":
        return onBlockStart(event.index, event.content_block);
      case "content_block_delta":
        return onBlockDelta(event.index, event.delta);
      case "content_block_stop":
        return onBlockStop(event.index);
      // One model request's usage: the context it filled, not a cost — the turn's cost comes once,
      // from its result (onResult), which holds every request's sum.
      case "message_delta":
        return [...releaseHeld(), ...(event.usage ? [{ type: "request-usage", usage: event.usage }] : [])];
      default:
        return [];
    }
  }

  function onBlockStart(index, block) {
    if (!block) return [];
    if (block.type === "thinking" || block.type === "redacted_thinking") {
      // Late reasoning after a tiny text: it continues the thinking before it (see releaseHeld).
      if (heldDone && lateText !== null) {
        blocks.set(index, { kind: "thinking", merge: true });
        return [];
      }
      const out = releaseHeld();
      thinkingStartedAt = Date.now();
      blocks.set(index, { kind: "thinking" });
      return out;
    }
    if (block.type === "text") {
      if (heldDone && lateText === null) {
        blocks.set(index, { kind: "text", hold: true, buf: "" });
        return [];
      }
      const strip = stripLeading;
      const out = releaseHeld();
      blocks.set(index, { kind: "text", strip });
      return out;
    }
    if (block.type === "tool_use") {
      const held = releaseHeld();
      const callId = block.id || `tool-${index}`;
      const name = shortToolName(block.name);
      blocks.set(index, { kind: "tool", callId, name, partial: "" });
      remember(callId, name, block.input && typeof block.input === "object" ? block.input : {}, block.name);
      if (started.has(callId)) return held;
      started.add(callId);
      return [...held, {
        type: "tool-call-started",
        callId,
        toolCall: mcpToolCall(name, block.input && typeof block.input === "object" ? block.input : {}),
      }];
    }
    return releaseHeld();
  }

  function onBlockDelta(index, delta) {
    if (!delta) return [];
    const state = blocks.get(index);
    if (delta.type === "text_delta" && delta.text) {
      let text = delta.text;
      if (state?.hold) {
        state.buf += text;
        if (state.buf.trim().length <= TINY_TEXT) return []; // maybe a misplaced first token
        text = state.buf;
        state.hold = false;
        state.buf = "";
        const out = releaseHeld();
        turnText = true;
        streamedText.add(streamId);
        return [...out, { type: "text-delta", text }];
      }
      if (state?.strip) {
        while (state.strip > 0 && (text.startsWith("\n") || text.startsWith("\r\n"))) {
          text = text.startsWith("\r\n") ? text.slice(2) : text.slice(1);
          state.strip -= 1;
        }
        if (!text) return [];
        state.strip = 0;
      }
      turnText = true;
      streamedText.add(streamId);
      return [{ type: "text-delta", text }];
    }
    if ((delta.type === "thinking_delta" || delta.type === "thinking") && (delta.thinking || delta.text)) {
      return [{ type: "thinking-delta", text: delta.thinking || delta.text }];
    }
    if (delta.type === "input_json_delta" && state?.kind === "tool") {
      state.partial = `${state.partial || ""}${delta.partial_json || ""}`;
      const args = tryParsePartial(state.partial);
      if (!args) return [];
      remember(state.callId, state.name, args);
      return [{
        type: "partial-tool-call",
        callId: state.callId,
        toolCall: mcpToolCall(state.name, args),
      }];
    }
    return [];
  }

  function onBlockStop(index) {
    const state = blocks.get(index);
    blocks.delete(index);
    if (state?.kind === "thinking" && state.merge) {
      // The repaired order: thinking (joined), its end, then the tiny text that came too early.
      const text = lateText;
      const done = heldDone;
      heldDone = null;
      lateText = null;
      stripLeading = 2;
      turnText = true;
      streamedText.add(streamId);
      return [{ type: "thinking-completed", thinkingDurationMs: done.durationMs }, { type: "text-delta", text }];
    }
    if (state?.kind === "thinking") return flushThinkingDone();
    if (state?.kind === "text" && state.hold) {
      if (state.buf) lateText = state.buf;
      else lateText = null;
      state.hold = false;
    }
    return [];
  }

  // parent: the Agent tool_use a subagent's message belongs to (parent_tool_use_id). Its tool calls are
  // kept, tagged with that id (parentCallId); its text is the subagent's, never the answer.
  function onAssistantMessage(message, parent = null) {
    const out = [];
    const id = message?.id || null;
    for (const block of message?.content || []) {
      if (block.type === "text" && block.text) {
        // Prefer stream deltas; the complete text only when this message's text never streamed
        // (22 Claude runs finished with nothing shown, audit 2026-12).
        if (parent || streamedText.has(id) || (!id && turnText)) continue;
        turnText = true;
        out.push({ type: "text-delta", text: block.text });
        continue;
      }
      if (block.type === "tool_use") {
        const name = shortToolName(block.name);
        const args = block.input || {};
        const known = calls.get(block.id);
        remember(block.id, name, args, block.name);
        if (started.has(block.id)) {
          // Already announced from the stream: only its final arguments, when they differ.
          if (JSON.stringify(known?.args ?? null) !== JSON.stringify(args)) out.push({ type: "partial-tool-call", callId: block.id, toolCall: mcpToolCall(name, args) });
          continue;
        }
        started.add(block.id);
        out.push({
          type: "tool-call-started",
          callId: block.id,
          toolCall: mcpToolCall(name, args),
          ...(parent ? { parentCallId: parent } : {}),
        });
      }
    }
    return out;
  }

  function onUserMessage(message, parent = null) {
    const out = [];
    for (const block of message?.content || []) {
      if (block.type !== "tool_result") continue;
      const callId = block.tool_use_id || block.toolUseId;
      const call = calls.get(callId);
      out.push({
        type: "tool-call-completed",
        callId,
        ...(parent ? { parentCallId: parent } : {}),
        toolCall: {
          type: "mcp",
          args: {
            providerIdentifier: "custom-user-tools",
            toolName: call?.name || "tool",
            args: call?.args ?? null,
          },
          result: normalizeToolResult(block, ownMcp().test(String(call?.rawName || ""))),
        },
      });
    }
    return out;
  }

  function onResult(message) {
    const out = [];
    const text = typeof message.result === "string" ? message.result : "";
    if (message.local_command && text.trim() && !localOutputShown) out.push({ type: "text-delta", text });
    // A successful turn that showed no text at all but whose result carries one: the answer came
    // un-streamed. Never on an error result — its text is the failure, not a reply.
    else if (!message.local_command && !turnText && text.trim() && message.subtype === "success" && !message.is_error) out.push({ type: "text-delta", text });
    localOutputShown = false;
    turnText = false;
    streamedText.clear();
    // The SDK's own window for the turn's model (modelUsage[*].contextWindow; Qoder's SDK has it too).
    // ponytail: the largest one, a side model (Haiku 200k) next to the main one is the smaller.
    const ctxWindow = !reportWindow ? 0 : Math.max(0, ...Object.values(message.modelUsage || {}).map((m) => Number(m?.contextWindow) || 0));
    if (message.usage) out.push({ type: "turn-ended", usage: ctxWindow > 0 ? { ...message.usage, contextWindow: ctxWindow } : message.usage });
    // «ادامه در گفتگوی تازه از اینجا» forks the session up to this entry (SDK forkSession).
    if (lastChainUuid) out.push({ type: "checkpoint", lastMessageId: lastChainUuid, sessionId: message.session_id || null });
    // Fast mode as Claude Code reports it at every result ("on", "off", "cooldown").
    if (typeof message.fast_mode_state === "string") {
      out.push({ type: "fast-mode", state: message.fast_mode_state, reason: message.fast_mode_disabled_reason || null });
    }
    return out;
  }

  function consumeNow(message) {
    if (!message) return [];
    if ((message.type === "assistant" || message.type === "user") && message.uuid && !message.parent_tool_use_id) lastChainUuid = message.uuid;
    const parent = message.parent_tool_use_id || null;
    // A subagent's partial frames share block indexes with the main stream's: its completed
    // assistant/user messages carry what is kept of it.
    if (message.type === "stream_event") return parent ? [] : onStreamEvent(message.event);
    if (message.type === "assistant") return onAssistantMessage(message.message || message, parent);
    if (message.type === "user") return onUserMessage(message.message || message, parent);
    if (message.type === "result") return onResult(message);
    // Claude Code retries a refused or dropped API request: the run's phase says so.
    if (message.type === "system" && message.subtype === "api_retry") {
      return [{ type: "api-retry", attempt: Number(message.attempt) || 1, maxRetries: Number(message.max_retries) || null, delayMs: Number(message.retry_delay_ms) || 0, status: message.error_status ?? null }];
    }
    // Claude Code compacting the context (SDKStatusMessage): «خلاصه‌سازی…» instead of a silent pause.
    if (message.type === "system" && message.subtype === "status" && message.status === "compacting") return [{ type: "summary-started" }];
    // Output of a local slash command (/usage…) on CLIs that send it this way.
    if (message.type === "system" && message.subtype === "local_command_output" && message.content) {
      localOutputShown = true;
      turnText = true;
      return [{ type: "text-delta", text: String(message.content) }];
    }
    // A closed plan window: shown as the phase until the run ends or moves to another engine.
    if (message.type === "rate_limit_event" && limitClosed(message.rate_limit_info)) {
      const info = message.rate_limit_info;
      return [{ type: "rate-limit", status: "rejected", resetsAt: info.resetsAt ? info.resetsAt * 1000 : null, limitType: info.rateLimitType ?? null }];
    }
    return [];
  }

  return {
    consume(message) {
      if (!message) return [];
      // A held thinking end / tiny text is released before any whole message (assistant, user, result…).
      if (message.type !== "stream_event" && (heldDone || lateText)) return [...releaseHeld(), ...consumeNow(message)];
      return consumeNow(message);
    },
  };
}

// "rejected" while extra usage carries the request is not a closed limit: the turn goes on.
// The SDK has said it as overageInUse, isUsingOverage and overageStatus.
export function limitClosed(info) {
  if (info?.status !== "rejected") return false;
  return !(info.overageInUse === true || info.isUsingOverage === true || info.overageStatus === "allowed" || info.overageStatus === "allowed_warning");
}

function shortToolName(name) {
  const raw = String(name || "tool");
  return raw.replace(ownMcp(), "") || raw;
}

export function mcpToolCall(name, args) {
  return {
    type: "mcp",
    args: {
      providerIdentifier: "custom-user-tools",
      toolName: name,
      args: args && typeof args === "object" ? args : {},
    },
  };
}

function tryParsePartial(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// app: one of Griffin's own tools. Its first text part is the JSON summary the web card and the
// Telegram sender read (result.js unwrapResult, format.mjs firstJson); joined with the parts meant
// for the model (a text file show_media returns) it was no JSON at all. Kept as MCP content, the
// shape the openai provider emits; only text parts (image bytes stay out of the log).
function normalizeToolResult(block, app = false) {
  if (block.is_error || block.isError) {
    return { status: "error", value: contentText(block.content) };
  }
  if (app && Array.isArray(block.content)) {
    const content = block.content.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => ({ type: "text", text: p.text }));
    return { status: "success", value: { content, isError: false } };
  }
  return { status: "success", value: contentText(block.content) };
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content ?? null;
  const texts = content.filter((p) => p?.type === "text").map((p) => p.text);
  if (texts.length) return texts.join("\n");
  return content;
}
