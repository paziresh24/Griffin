import crypto, { randomUUID } from "node:crypto";
import {
  ANTIGRAVITY_USER_AGENT,
  COPILOT_BASE_URL,
  COPILOT_CLI_EDITOR,
  COPILOT_USER_AGENT,
  GEMINI_CLI_BASE_URL,
  GEMINI_CLI_USER_AGENT,
  KIMI_AI_BASE_URL,
  KIMI_BASE_URL,
  META_BASE_URL,
  META_EXEC_USER_AGENT,
  MIMO_APP_VERSION,
  MIMO_BASE_URL,
  MIMO_SOURCE,
  MIMO_USER_AGENT,
  WORKBUDDY_AI_BASE_URL,
  WORKBUDDY_APP_VERSION,
  WORKBUDDY_BASE_URL,
  WORKBUDDY_CLI_VERSION,
  XAI_BASE_URL,
  mimoCookieHeader,
} from "../subscription-auth.mjs";
import { traeCnTransport, traeTransport } from "./trae-transport.mjs";
import { tr } from "../i18n.mjs";
import { doubaoTransport } from "./doubao-transport.mjs";

// The wire of the subscription engines (subscription-auth.mjs). openai.mjs keeps its session in
// chat-completions shape and its tool loop as it is; for a plan account each round is translated here
// to the plan's own API and its stream back to the same completion object
// ({text, reasoning, toolCalls, usage, finishReason}) consumeSse returns.

const tryParse = (text) => {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};

const mcpToolCall = (name, args) => ({ type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: name, args: args && typeof args === "object" ? args : {} } });

async function* sseEvents(body, poke) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    poke();
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      const event = tryParse(data);
      if (event) yield event;
    }
  }
}

const systemText = (messages) => messages.filter((m) => m.role === "system").map((m) => String(m.content || "")).join("\n\n");
const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p?.text || "").join("") : String(content ?? ""));

// ---------------------------------------------------------------- codex (Responses API)

function parseDataUrl(url, defaultMime = "image/png") {
  const raw = String(url || "");
  const m = raw.match(/^data:([^;]+);base64,(.+)$/s);
  if (m) return { mimeType: m[1] || defaultMime, data: m[2] };
  return null;
}

function codexUserContent(content) {
  if (!Array.isArray(content)) return [{ type: "input_text", text: textOf(content) }];
  const parts = [];
  for (const part of content) {
    if (part?.type === "text" && part.text) parts.push({ type: "input_text", text: part.text });
    else if (part?.type === "image_url" && part.image_url?.url) {
      parts.push({ type: "input_image", image_url: part.image_url.url });
    } else if (part?.type === "file" && part.file?.file_data) {
      parts.push({
        type: "input_file",
        filename: part.file.filename || "document.pdf",
        file_data: part.file.file_data,
      });
    }
  }
  return parts.length ? parts : [{ type: "input_text", text: "" }];
}

export function codexBody(payload, { sessionId } = {}) {
  const input = [];
  for (const m of payload.messages || []) {
    if (m.role === "system") continue;
    if (m.role === "user") input.push({ type: "message", role: "user", content: codexUserContent(m.content) });
    else if (m.role === "assistant") {
      if (textOf(m.content)) input.push({ type: "message", role: "assistant", content: [{ type: "output_text", text: textOf(m.content) }] });
      for (const call of m.tool_calls || []) input.push({ type: "function_call", call_id: call.id, name: call.function?.name || "", arguments: call.function?.arguments || "{}" });
    } else if (m.role === "tool") {
      if (m.tool_call_id) input.push({ type: "function_call_output", call_id: m.tool_call_id, output: textOf(m.content) });
      else input.push({ type: "message", role: "user", content: codexUserContent(m.content) });
    }
  }
  const effort = payload.reasoning_effort;
  return {
    model: payload.model,
    instructions: systemText(payload.messages || []) || "You are a helpful assistant.",
    input,
    tools: (payload.tools || []).map((t) => ({ type: "function", name: t.function.name, description: t.function.description || "", parameters: t.function.parameters || { type: "object", properties: {} }, strict: false })),
    tool_choice: "auto",
    parallel_tool_calls: true,
    reasoning: { effort: effort || "medium", summary: "auto" },
    store: false,
    stream: true,
    include: [],
    ...(sessionId ? { prompt_cache_key: sessionId } : {}),
  };
}

export const codexTransport = {
  request(payload, grant, { baseUrl, sessionId }) {
    return {
      url: `${baseUrl}/responses`,
      headers: {
        authorization: `Bearer ${grant.access}`,
        "content-type": "application/json",
        accept: "text/event-stream",
        ...(grant.accountId ? { "chatgpt-account-id": grant.accountId } : {}),
        "OpenAI-Beta": "responses=experimental",
        originator: "codex_cli_rs",
        ...(sessionId ? { session_id: sessionId } : {}),
      },
      body: codexBody(payload, { sessionId }),
    };
  },
  async consume(body, emit, { poke = () => {}, state = {} } = {}) {
    const out = { text: "", reasoning: "", toolCalls: [], usage: null, finishReason: null };
    const calls = new Map();
    let thinkingAt = null;
    const endThinking = async () => {
      if (thinkingAt == null) return;
      await emit({ type: "thinking-completed", thinkingDurationMs: Date.now() - thinkingAt });
      thinkingAt = null;
    };
    for await (const ev of sseEvents(body, poke)) {
      const type = String(ev.type || "");
      if (type === "response.output_text.delta" && ev.delta) {
        await endThinking();
        out.text += ev.delta;
        state.text = true;
        await emit({ type: "text-delta", text: ev.delta });
      } else if ((type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") && ev.delta) {
        if (thinkingAt == null) thinkingAt = Date.now();
        out.reasoning += ev.delta;
        await emit({ type: "thinking-delta", text: ev.delta });
      } else if (type === "response.output_item.added" && ev.item?.type === "function_call") {
        const slot = { id: ev.item.call_id || ev.item.id, name: ev.item.name || "", argsStr: ev.item.arguments || "", emittedStarted: true, order: calls.size };
        calls.set(ev.item.id || slot.id, slot);
        await emit({ type: "tool-call-started", callId: slot.id, toolCall: mcpToolCall(slot.name, {}) });
      } else if (type === "response.function_call_arguments.delta") {
        const slot = calls.get(ev.item_id);
        if (slot) {
          slot.argsStr += ev.delta || "";
          const parsed = tryParse(slot.argsStr);
          if (parsed) await emit({ type: "partial-tool-call", callId: slot.id, toolCall: mcpToolCall(slot.name, parsed) });
        }
      } else if (type === "response.output_item.done" && ev.item?.type === "function_call") {
        const key = ev.item.id || ev.item.call_id;
        const slot = calls.get(key) || { id: ev.item.call_id, emittedStarted: false, order: calls.size };
        slot.id = ev.item.call_id || slot.id;
        slot.name = ev.item.name || slot.name;
        if (typeof ev.item.arguments === "string") slot.argsStr = ev.item.arguments;
        calls.set(key, slot);
      } else if (type === "response.completed" || type === "response.incomplete") {
        const u = ev.response?.usage;
        if (u) out.usage = { prompt_tokens: u.input_tokens || 0, completion_tokens: u.output_tokens || 0, total_tokens: u.total_tokens || 0, ...(u.input_tokens_details?.cached_tokens ? { prompt_tokens_details: { cached_tokens: u.input_tokens_details.cached_tokens } } : {}) };
        out.finishReason = type === "response.incomplete" ? ev.response?.incomplete_details?.reason || "length" : calls.size ? "tool_calls" : "stop";
      } else if (type === "response.failed" || type === "error") {
        const err = ev.response?.error || ev.error || ev;
        throw Object.assign(new Error(String(err?.message || "codex stream error")), { apiCode: err?.code ?? null });
      }
    }
    await endThinking();
    out.toolCalls = [...calls.values()].sort((a, b) => a.order - b.order).map((s, i) => ({ id: s.id || `call-${i}`, name: s.name, argsStr: s.argsStr || "{}", args: tryParse(s.argsStr) ?? {}, emittedStarted: s.emittedStarted }));
    return out;
  },
  async models(grant, { baseUrl, fetchImpl }) {
    const res = await fetchImpl(`${baseUrl}/models?client_version=0.99.0`, {
      headers: { authorization: `Bearer ${grant.access}`, ...(grant.accountId ? { "chatgpt-account-id": grant.accountId } : {}), originator: "codex_cli_rs" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw Object.assign(new Error(`codex models http ${res.status}`), { status: res.status });
    const body = await res.json().catch(() => ({}));
    const list = Array.isArray(body?.models) ? body.models : Array.isArray(body?.data) ? body.data : [];
    return list
      .filter((m) => (m.visibility ?? "list") === "list" && m.supported_in_api !== false)
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
      .map((m) => {
        const id = String(m.slug || m.id);
        const more = /^gpt-[0-4](?:[.-]|$)|^o[134](?:-|$)/i.test(id);
        return { id, name: String(m.display_name || m.slug || m.id), ...(more ? { more: true } : {}) };
      })
      .sort((a, b) => Number(Boolean(a.more)) - Number(Boolean(b.more)));
  },
  async usage(grant, { baseUrl, fetchImpl }) {
    const origin = String(baseUrl).replace(/\/codex\/?$/, "");
    const res = await fetchImpl(`${origin}/wham/usage`, {
      headers: { authorization: `Bearer ${grant.access}`, ...(grant.accountId ? { "chatgpt-account-id": grant.accountId } : {}), originator: "codex_cli_rs" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw Object.assign(new Error(`codex usage http ${res.status}`), { status: res.status });
    return codexWindows(await res.json().catch(() => ({})));
  },
};

// i18n-ignore-start: plan window labels, matched by accounting.mjs (web translates)
const windowName = (seconds) => {
  const h = Math.round(Number(seconds) / 3600);
  if (!h) return "";
  return h % 168 === 0 ? (h === 168 ? "هفتگی" : `${h / 168} هفته`) : h % 24 === 0 ? (h === 24 ? "روزانه" : `${h / 24} روزه`) : `${h} ساعته`;
};
export function codexWindows(body) {
  const rl = body?.rate_limit || {};
  return [rl.primary_window, rl.secondary_window]
    .filter((w) => w && w.used_percent != null)
    .map((w) => ({
      label: windowName(w.limit_window_seconds) || "سهمیه",
      // i18n-ignore-end
      percentage: Math.round(Number(w.used_percent)),
      resetAt: w.reset_at ? new Date(Number(w.reset_at) * 1000).toISOString() : w.reset_after_seconds != null ? new Date(Date.now() + Number(w.reset_after_seconds) * 1000).toISOString() : null,
    }));
}

/**
 * `codex app-server` account/rateLimits/read (camelCase): one snapshot per metered limit id (`rateLimitsByLimitId`,
 * else the single `rateLimits`), each with a primary and a secondary window. A limit other than «codex» (a model's own
 * bucket) carries `pool`, so a spent one never closes the whole account.
 */
export function codexCliWindows(r) {
  const byId = r?.rateLimitsByLimitId && typeof r.rateLimitsByLimitId === "object" ? Object.values(r.rateLimitsByLimitId) : [];
  const buckets = byId.length ? byId : r?.rateLimits ? [r.rateLimits] : [];
  return buckets.flatMap((b) => {
    const pool = b?.limitId && b.limitId !== "codex" ? String(b.limitId) : null;
    return [b?.primary, b?.secondary]
      .filter((w) => w && Number.isFinite(Number(w.usedPercent)))
      .map((w) => ({
        label: `${pool ? `${b.limitName || pool} · ` : ""}${windowName(Number(w.windowDurationMins) * 60) || "سهمیه"}`, // i18n-ignore: window label (web translates)
        percentage: Math.round(Number(w.usedPercent)),
        resetAt: w.resetsAt ? new Date(Number(w.resetsAt) * 1000).toISOString() : null,
        ...(pool ? { pool } : {}),
      }));
  });
}

// ---------------------------------------------------------------- antigravity & gemini-cli (Gemini over Cloud Code)

const SCHEMA_KEYS = new Set(["type", "description", "properties", "required", "items", "enum", "format", "nullable", "minItems", "maxItems", "minimum", "maximum"]);
export function geminiSchema(schema) {
  if (!schema || typeof schema !== "object") return { type: "OBJECT", properties: {} };
  const out = {};
  let type = schema.type;
  if (Array.isArray(type)) {
    if (type.includes("null")) out.nullable = true;
    type = type.find((t) => t !== "null") || "string";
  }
  if (!type) type = schema.properties ? "object" : schema.items ? "array" : schema.enum ? "string" : schema.anyOf || schema.oneOf ? null : "string";
  if (!type && Array.isArray(schema.anyOf || schema.oneOf)) {
    const first = (schema.anyOf || schema.oneOf).find((s) => s && s.type !== "null") || {};
    return { ...geminiSchema(first), ...(schema.description ? { description: String(schema.description) } : {}) };
  }
  for (const [k, v] of Object.entries(schema)) {
    if (!SCHEMA_KEYS.has(k) || k === "type") continue;
    if (k === "properties" && v && typeof v === "object") out.properties = Object.fromEntries(Object.entries(v).map(([name, s]) => [name, geminiSchema(s)]));
    else if (k === "items") out.items = geminiSchema(Array.isArray(v) ? v[0] : v);
    else if (k === "enum") {
      const values = (Array.isArray(v) ? v : []).filter((x) => x != null && String(x) !== "").map(String);
      if (values.length) out.enum = values;
    } else if (k === "format") {
      if (type === "string" && ["enum", "date-time"].includes(v)) out.format = v;
    } else out[k] = v;
  }
  out.type = String(type).toUpperCase();
  if (out.type === "OBJECT") {
    out.properties ||= {};
    if (Array.isArray(out.required)) out.required = out.required.filter((r) => r in out.properties);
  } else delete out.required;
  if (out.enum && out.type !== "STRING") delete out.enum;
  return out;
}

function geminiUserParts(content) {
  if (!Array.isArray(content)) return [{ text: textOf(content) || " " }];
  const parts = [];
  for (const part of content) {
    if (part?.type === "text" && part.text) parts.push({ text: part.text });
    else if (part?.type === "image_url") {
      const parsed = parseDataUrl(part.image_url?.url, "image/png");
      if (parsed) parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } });
    } else if (part?.type === "file") {
      const parsed = parseDataUrl(part.file?.file_data, "application/pdf");
      if (parsed) parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } });
    }
  }
  return parts.length ? parts : [{ text: " " }];
}

export function geminiRequest(payload) {
  const contents = [];
  const nameOf = new Map();
  const push = (role, part) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(part);
    else contents.push({ role, parts: [part] });
  };
  for (const m of payload.messages || []) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      for (const part of geminiUserParts(m.content)) push("user", part);
    } else if (m.role === "assistant") {
      if (textOf(m.content)) push("model", { text: textOf(m.content) });
      for (const call of m.tool_calls || []) {
        nameOf.set(call.id, call.function?.name || "");
        push("model", { functionCall: { name: call.function?.name || "", args: tryParse(call.function?.arguments) || {} }, ...(call.signature ? { thoughtSignature: call.signature } : {}) });
      }
    } else if (m.role === "tool") {
      const name = nameOf.get(m.tool_call_id);
      if (name) push("user", { functionResponse: { name, response: { output: textOf(m.content) } } });
      else push("user", { text: textOf(m.content) || " " });
    }
  }
  for (const c of contents) {
    if (c.role !== "model") continue;
    for (const part of c.parts) if (part.functionCall && !part.thoughtSignature) part.thoughtSignature = "skip_thought_signature_validator";
  }
  const tools = (payload.tools || []).map((t) => ({ name: t.function.name, description: t.function.description || "", parameters: geminiSchema(t.function.parameters) }));
  const system = systemText(payload.messages || []);
  const effort = payload.reasoning_effort;
  return {
    contents,
    ...(system ? { systemInstruction: { role: "user", parts: [{ text: system }] } } : {}),
    ...(tools.length ? { tools: [{ functionDeclarations: tools }], toolConfig: { functionCallingConfig: { mode: "AUTO" } } } : {}),
    generationConfig: { thinkingConfig: { includeThoughts: true, ...(effort ? { thinkingLevel: effort === "low" ? "low" : effort === "medium" ? "medium" : "high" } : {}) } },
  };
}

export const antigravityTransport = {
  request(payload, grant, { baseUrl, sessionId }) {
    const request = geminiRequest(payload);
    if (sessionId) request.sessionId = sessionId;
    return {
      url: `${baseUrl}/v1internal:streamGenerateContent?alt=sse`,
      headers: { authorization: `Bearer ${grant.access}`, "content-type": "application/json", accept: "text/event-stream", "User-Agent": ANTIGRAVITY_USER_AGENT },
      body: { project: grant.projectId, model: payload.model, request, requestType: "agent", userAgent: "antigravity", requestId: `agent-${randomUUID()}` },
    };
  },
  async consume(body, emit, { poke = () => {}, state = {} } = {}) {
    const out = { text: "", reasoning: "", toolCalls: [], usage: null, finishReason: null };
    let thinkingAt = null;
    const endThinking = async () => {
      if (thinkingAt == null) return;
      await emit({ type: "thinking-completed", thinkingDurationMs: Date.now() - thinkingAt });
      thinkingAt = null;
    };
    for await (const ev of sseEvents(body, poke)) {
      const r = ev.response || ev;
      if (r.error) throw Object.assign(new Error(String(r.error.message || "antigravity stream error")), { apiCode: r.error.status || r.error.code || null });
      const u = r.usageMetadata;
      if (u) out.usage = { prompt_tokens: u.promptTokenCount || 0, completion_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), total_tokens: u.totalTokenCount || 0, ...(u.cachedContentTokenCount ? { prompt_tokens_details: { cached_tokens: u.cachedContentTokenCount } } : {}) };
      const cand = r.candidates?.[0];
      if (!cand) continue;
      if (cand.finishReason) out.finishReason = String(cand.finishReason).toLowerCase();
      for (const part of cand.content?.parts || []) {
        if (part.functionCall) {
          await endThinking();
          const id = part.functionCall.id || `call-${randomUUID().slice(0, 8)}`;
          const args = part.functionCall.args && typeof part.functionCall.args === "object" ? part.functionCall.args : {};
          const sig = part.thoughtSignature || part.thought_signature || null;
          out.toolCalls.push({ id, name: part.functionCall.name || "", argsStr: JSON.stringify(args), args, emittedStarted: true, ...(sig ? { signature: sig } : {}) });
          await emit({ type: "tool-call-started", callId: id, toolCall: mcpToolCall(part.functionCall.name, {}) });
          await emit({ type: "partial-tool-call", callId: id, toolCall: mcpToolCall(part.functionCall.name, args) });
        } else if (typeof part.text === "string" && part.text) {
          if (part.thought) {
            if (thinkingAt == null) thinkingAt = Date.now();
            out.reasoning += part.text;
            await emit({ type: "thinking-delta", text: part.text });
          } else {
            await endThinking();
            out.text += part.text;
            state.text = true;
            await emit({ type: "text-delta", text: part.text });
          }
        }
      }
    }
    await endThinking();
    if (out.toolCalls.length && (!out.finishReason || out.finishReason === "stop")) out.finishReason = "tool_calls";
    return out;
  },
  async catalog(grant, { baseUrl, fetchImpl }) {
    const res = await fetchImpl(`${baseUrl}/v1internal:fetchAvailableModels`, {
      method: "POST",
      headers: { authorization: `Bearer ${grant.access}`, "content-type": "application/json", "User-Agent": ANTIGRAVITY_USER_AGENT },
      body: JSON.stringify({ project: grant.projectId }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw Object.assign(new Error(`antigravity models http ${res.status}`), { status: res.status });
    return antigravityCatalog(await res.json().catch(() => ({})));
  },
  async models(grant, opts) {
    return (await this.catalog(grant, opts)).models;
  },
  async usage(grant, opts = {}) {
    const { baseUrl, fetchImpl = fetch } = opts;
    const summary = await fetchAntigravityQuotaSummary(grant, { baseUrl, fetchImpl }).catch(() => null);
    if (summary && summary.windows.length && summary.hasSharedGemini) return summary.windows;
    const cat = await this.catalog(grant, opts).catch(() => null);
    if (summary && summary.windows.length) {
      if (!cat?.windows?.length) return summary.windows;
      const summaryHasArgon = summary.windows.some((w) => /\bargon\b/i.test(w.label));
      const extra = cat.windows.filter((w) => !(summaryHasArgon && /\bargon\b/i.test(w.label)));
      return [...extra, ...summary.windows];
    }
    return cat?.windows || [];
  },
  resolve(model, effort, catalog) {
    if (!catalog || !catalog.models.length || catalog.ids.has(model)) return model;
    const suffix = String(model).match(/-(low|medium|high|xhigh)$/)?.[1];
    const family = catalog.families.get(model) || (suffix ? catalog.families.get(String(model).slice(0, -suffix.length - 1)) : null);
    if (family) return `${family.id}-${pickLevel(family.levels, effort || suffix)}`;
    throw Object.assign(new Error(tr("مدل {model} روی این حساب آنتی‌گرویتی نیست. مدل‌های این حساب: {models}", { model, models: catalog.models.map((m) => m.id).join(tr("، ")) })), { status: 404, code: "model" });
  },
};

export const geminiCliTransport = {
  request(payload, grant, { baseUrl, sessionId }) {
    const request = geminiRequest(payload);
    if (sessionId) request.sessionId = sessionId;
    const root = String(baseUrl || GEMINI_CLI_BASE_URL).replace(/\/+$/, "");
    return {
      url: `${root}/v1internal:streamGenerateContent?alt=sse`,
      headers: { authorization: `Bearer ${grant.access}`, "content-type": "application/json", accept: "text/event-stream", "User-Agent": GEMINI_CLI_USER_AGENT },
      body: { project: grant.projectId, model: payload.model || "gemini-2.5-pro", request, userAgent: "gemini-cli", requestId: `gemini-cli-${randomUUID()}` },
    };
  },
  consume: antigravityTransport.consume,
  // The daily per-model quota Gemini CLI's /stats shows (v1internal:retrieveUserQuota).
  async usage(grant, { baseUrl, fetchImpl = fetch } = {}) {
    const root = String(baseUrl || GEMINI_CLI_BASE_URL).replace(/\/+$/, "");
    const res = await fetchImpl(`${root}/v1internal:retrieveUserQuota`, {
      method: "POST",
      headers: { authorization: `Bearer ${grant.access}`, "content-type": "application/json", "User-Agent": GEMINI_CLI_USER_AGENT },
      body: JSON.stringify({ project: grant.projectId }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw Object.assign(new Error(`gemini quota http ${res.status}`), { status: res.status });
    return geminiQuotaWindows(await res.json().catch(() => ({})));
  },
  async models(grant, { baseUrl, fetchImpl = fetch } = {}) {
    const root = String(baseUrl || GEMINI_CLI_BASE_URL).replace(/\/+$/, "");
    try {
      const res = await fetchImpl(`${root}/v1internal:fetchAvailableModels`, {
        method: "POST",
        headers: { authorization: `Bearer ${grant.access}`, "content-type": "application/json", "User-Agent": GEMINI_CLI_USER_AGENT },
        body: JSON.stringify({ project: grant.projectId }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) {
        const cat = antigravityCatalog(await res.json().catch(() => ({})));
        if (cat.models.length) return cat.models;
      }
    } catch {}
    return [
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
    ];
  },
};

/** retrieveUserQuota `buckets` (remainingFraction per model and token type) -> one window per model, its fullest bucket. */
export function geminiQuotaWindows(body) {
  const byModel = new Map();
  for (const b of Array.isArray(body?.buckets) ? body.buckets : []) {
    const left = Number(b?.remainingFraction);
    if (!b?.modelId || !Number.isFinite(left)) continue;
    const w = { label: String(b.modelId), percentage: Math.round((1 - left) * 100), resetAt: b.resetTime || null, pool: String(b.modelId) };
    if (!byModel.has(w.label) || w.percentage > byModel.get(w.label).percentage) byModel.set(w.label, w);
  }
  return [...byModel.values()];
}

const LEVELS = ["low", "medium", "high", "xhigh"];
export function pickLevel(levels, effort) {
  const want = LEVELS.indexOf(effort === "max" ? "xhigh" : effort || "high");
  const sorted = [...levels].sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b));
  return sorted.filter((l) => LEVELS.indexOf(l) <= want).at(-1) || sorted[0];
}

export function antigravityCatalog(body) {
  const all = body?.models && typeof body.models === "object" ? body.models : {};
  const offered = [...(body?.agentModelSorts || []).flatMap((s) => (s?.groups || []).flatMap((g) => g?.modelIds || [])), ...(body?.commandModelIds || [])];
  const source = offered.length ? [...new Set(offered)] : Object.keys(all);
  const usable = source.filter((id) => {
    const m = all[id];
    return m && /^gemini-/i.test(id) && m.displayName && !m.disabled && !m.isInternal && !/image|embedding|tts/i.test(id);
  });
  const families = new Map();
  const rows = [];
  for (const id of usable) {
    const name = String(all[id].displayName);
    const level = id.match(/-(low|medium|high|xhigh)$/)?.[1];
    // The catalog's own window for the model (maxTokens): the gauge reads it before the family table.
    const size = Math.floor(Number(all[id].maxTokens) || 0);
    const win = size > 0 ? { contextWindow: size } : {};
    if (!level || !new RegExp(`\\(${level}\\)\\s*$`, "i").test(name)) {
      rows.push({ id, name, ...win });
      continue;
    }
    const base = id.slice(0, -level.length - 1);
    let family = families.get(base);
    if (!family) {
      family = { id: base, name: name.replace(/\s*\([^)]*\)\s*$/, ""), levels: [], ...win };
      families.set(base, family);
      rows.push(family);
    }
    family.levels.push(level);
  }
  const byLevel = (a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b);
  const pools = new Map();
  for (const row of rows) {
    const q = all[row.levels ? `${row.id}-${row.levels[0]}` : row.id]?.quotaInfo;
    if (!q) continue;
    const rawFrac = q.remainingFraction;
    const frac = rawFrac != null && Number.isFinite(Number(rawFrac)) ? Math.max(0, Math.min(1, Number(rawFrac))) : q.resetTime ? 0 : null;
    if (frac == null) continue;
    const key = `${frac}|${q.resetTime || ""}`;
    if (!pools.has(key)) pools.set(key, { names: [], frac, resetAt: q.resetTime || null });
    pools.get(key).names.push(row.name);
  }
  const windows = [...pools.values()].map(({ names, frac, resetAt }) => ({
    label: names.length > 2 ? tr("{first} و {count} مدل دیگر", { first: names[0], count: names.length - 1 }) : names.join(tr(" و ")),
    percentage: Math.max(0, Math.min(100, Math.round((1 - frac) * 100))),
    resetAt,
  }));
  const mapped = rows
    .map((m) => {
      const base = m.levels ? { id: m.id, name: m.name, efforts: [...m.levels].sort(byLevel), ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}) } : m;
      return /^gemini-[0-3](?:\.|-|$)/i.test(base.id) ? { ...base, more: true } : base;
    })
    .sort((a, b) => Number(Boolean(a.more)) - Number(Boolean(b.more)));
  const rawDefault = body?.defaultAgentModelId || null;
  const frontierDefault = mapped.find((m) => !m.more)?.id || null;
  const defaultId = rawDefault && !/^gemini-[0-3](?:\.|-|$)/i.test(rawDefault) ? rawDefault : frontierDefault || rawDefault;
  return {
    windows,
    models: mapped,
    families,
    ids: new Set(usable),
    defaultId,
  };
}

async function fetchAntigravityQuotaSummary(grant, { baseUrl, fetchImpl = fetch }) {
  const res = await fetchImpl(`${baseUrl}/v1internal:retrieveUserQuotaSummary`, {
    method: "POST",
    headers: { authorization: `Bearer ${grant.access}`, "content-type": "application/json", "User-Agent": ANTIGRAVITY_USER_AGENT },
    body: JSON.stringify({ project: grant.projectId }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw Object.assign(new Error(`antigravity quota summary http ${res.status}`), { status: res.status });
  return antigravityQuotaSummary(await res.json());
}

// i18n-ignore-start: plan window labels, matched by accounting.mjs (web translates)
function summaryWindowKind(bucket, resetAt, now) {
  const hint = [bucket?.window, bucket?.windowType, bucket?.window_type, bucket?.displayName, bucket?.display_name, bucket?.bucketId, bucket?.bucket_id].filter(Boolean).join(" ");
  if (/5[-_\s]?h|five[-_\s]?hour/i.test(hint)) return { kind: "5h", text: "۵ ساعته", order: 1 };
  if (/daily|24[-_\s]?h|1[-_\s]?d/i.test(hint)) return { kind: "daily", text: "روزانه", order: 2 };
  if (/week|7[-_\s]?d/i.test(hint)) return { kind: "weekly", text: "هفتگی", order: 3 };
  const ms = resetAt ? Date.parse(resetAt) - now : NaN;
  if (Number.isFinite(ms) && ms > 0) {
    if (ms <= 5.5 * 3600_000) return { kind: "5h", text: "۵ ساعته", order: 1 };
    if (ms <= 25 * 3600_000) return { kind: "daily", text: "روزانه", order: 2 };
    return { kind: "weekly", text: "هفتگی", order: 3 };
  }
  const fallback = String(bucket?.displayName || bucket?.display_name || bucket?.window || "").trim();
  return { kind: fallback.toLowerCase() || "other", text: fallback || "سهمیه", order: 4 };
}
// i18n-ignore-end

export function antigravityQuotaSummary(body, now = Date.now()) {
  const container = body?.quotaSummary || body?.quota_summary || body;
  const groups = container?.groups || container?.quotaGroups || container?.quota_groups;
  const topBuckets = container?.buckets || container?.quotaBuckets || container?.quota_buckets;
  const raw = [];
  if (Array.isArray(groups)) {
    for (let i = 0; i < groups.length; i += 1) {
      const g = groups[i];
      if (!g || typeof g !== "object" || g.disabled) continue;
      const gName = String(g.displayName || g.display_name || g.name || g.groupId || g.group_id || g.id || "").trim();
      const bs = g.buckets || g.quotaBuckets || g.quota_buckets || [];
      if (!Array.isArray(bs)) continue;
      for (const b of bs) raw.push({ b, gName, gIdx: i });
    }
  }
  if (Array.isArray(topBuckets)) {
    for (const b of topBuckets) raw.push({ b, gName: "", gIdx: -1 });
  }
  const dedup = new Map();
  let hasSharedGemini = false;
  for (const { b, gName, gIdx } of raw) {
    if (!b || typeof b !== "object" || b.disabled) continue;
    const combinedName = `${gName} ${b.bucketId || b.bucket_id || ""} ${b.displayName || b.display_name || ""}`.trim();
    const isArgon = /\bargon\b/i.test(combinedName);
    const isGemini = /\bgemini\b/i.test(combinedName);
    const isNonGemini = /\b(claude|gpt|anthropic|openai)\b/i.test(combinedName) && !isGemini && !isArgon;
    if (isNonGemini) continue;
    const q = b.quotaInfo || b.quota_info || b.quota || b;
    const resetAt = q.resetTime || q.reset_time || q.resetAt || null;
    const rawFrac = q.remainingFraction ?? q.remaining_fraction ?? q.fractionRemaining;
    const frac = rawFrac != null && Number.isFinite(Number(rawFrac)) ? Math.max(0, Math.min(1, Number(rawFrac))) : resetAt ? 0 : null;
    if (frac == null) continue;
    const win = summaryWindowKind(b, resetAt, now);
    const groupKey = isArgon ? "argon" : isGemini ? "gemini" : gName.toLowerCase() || `g${gIdx}`;
    const groupOrder = isArgon ? 2 : isGemini ? 1 : 3;
    if (groupKey === "gemini") hasSharedGemini = true;
    const label = groupKey === "gemini" ? win.text : groupKey === "argon" ? `Argon ${win.text}` : gName ? `${gName} ${win.text}` : win.text;
    const key = `${groupKey}:${win.kind}`;
    const prev = dedup.get(key);
    if (!prev || frac < prev.frac) {
      dedup.set(key, {
        groupOrder,
        winOrder: win.order,
        frac,
        window: { label, percentage: Math.max(0, Math.min(100, Math.round((1 - frac) * 100))), resetAt },
      });
    }
  }
  const windows = [...dedup.values()].sort((a, b) => a.groupOrder - b.groupOrder || a.winOrder - b.winOrder).map((x) => x.window);
  return { windows, hasSharedGemini };
}

// ---------------------------------------------------------------- mimo (Xiaomi MiMo)

export const mimoTransport = {
  request(payload, grant, { baseUrl } = {}) {
    let cookies = {};
    try { cookies = JSON.parse(grant.access || "{}") || {}; } catch {}
    const root = String(grant.base || baseUrl || MIMO_BASE_URL).replace(/\/+$/, "");
    const model = !payload.model || payload.model === "auto" ? "mimo-pro" : payload.model;
    return {
      url: `${root}/route/chat/completions`,
      headers: {
        Cookie: mimoCookieHeader(cookies),
        "X-Mimo-Source": MIMO_SOURCE,
        "User-Agent": MIMO_USER_AGENT,
        "X-Client-Version": MIMO_APP_VERSION,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: { ...payload, model, stream: true },
    };
  },
  async models() {
    return [
      { id: "mimo-pro", name: "MiMo Pro (1M)" },
      { id: "mimo-flash", name: "MiMo Flash (1M)" },
    ];
  },
  async usage(grant, { baseUrl, fetchImpl } = {}) {
    let cookies = {};
    try { cookies = JSON.parse(grant.access || "{}") || {}; } catch {}
    const root = String(grant.base || baseUrl || MIMO_BASE_URL).replace(/\/+$/, "");
    const res = await fetchImpl(`${root}/user/usage`, {
      headers: { Cookie: mimoCookieHeader(cookies), "User-Agent": MIMO_USER_AGENT, "X-Client-Version": MIMO_APP_VERSION },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw Object.assign(new Error(`mimo usage http ${res.status}`), { status: res.status });
    const body = await res.json().catch(() => ({}));
    const d = body?.data || {};
    if (typeof d.percent === "number" && typeof d.resetDate === "string") {
      return [{ label: "هفتگی", percentage: Math.max(0, Math.min(100, Math.round(100 - d.percent))), resetAt: d.resetDate }]; // i18n-ignore: window label matched by accounting.mjs
    }
    return [];
  },
};

// ---------------------------------------------------------------- copilot (GitHub Copilot Direct OAuth)

function copilotHeaders(grant) {
  return {
    authorization: `Bearer ${grant.access}`,
    "User-Agent": COPILOT_USER_AGENT,
    "Editor-Version": COPILOT_CLI_EDITOR,
    "Copilot-Integration-Id": "copilot-sdk",
    "X-GitHub-Api-Version": "2026-09-21",
    "Openai-Intent": "conversation-panel",
  };
}

export const copilotTransport = {
  request(payload, grant, { baseUrl } = {}) {
    const root = String(grant.apiBase || baseUrl || COPILOT_BASE_URL).replace(/\/+$/, "");
    return {
      url: `${root}/chat/completions`,
      headers: {
        ...copilotHeaders(grant),
        "content-type": "application/json",
        accept: "text/event-stream",
        // Copilot bills a turn as "user" only when a human message is last; tool-result turns are "agent".
        "X-Initiator": (payload.messages || []).at(-1)?.role === "user" ? "user" : "agent",
      },
      body: { ...payload, model: payload.model || "gpt-4.1", stream: true, stream_options: { include_usage: true } },
    };
  },
  async models(grant, { baseUrl, fetchImpl = fetch } = {}) {
    const root = String(grant.apiBase || baseUrl || COPILOT_BASE_URL).replace(/\/+$/, "");
    try {
      const res = await fetchImpl(`${root}/models`, { headers: { ...copilotHeaders(grant), accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
        const usable = list
          .filter((m) => m?.id && m.capabilities?.type !== "embeddings" && !/embedding/i.test(String(m.id)))
          .map((m) => ({ id: String(m.id), name: String(m.name || m.display_name || m.id) }));
        if (usable.length) return usable;
      }
    } catch {}
    return [
      { id: "gpt-4.1", name: "GPT-4.1" },
      { id: "gpt-5", name: "GPT-5" },
      { id: "claude-sonnet-4", name: "Claude Sonnet 4" },
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
    ];
  },
};

// Copilot's plan: GET api.github.com/copilot_internal/user with the GitHub sign-in (grant.refresh) answers
// quota_snapshots per kind (premium_interactions, chat, completions) and one monthly quota_reset_date.
const COPILOT_QUOTA = { premium_interactions: "Premium", chat: "Chat", completions: "Completions" };
export function copilotWindows(body) {
  const reset = body?.quota_reset_date_utc || body?.quota_reset_date || null;
  const at = reset ? Date.parse(reset) : NaN;
  return Object.entries(body?.quota_snapshots || {})
    .filter(([, q]) => q && !q.unlimited && Number.isFinite(Number(q.percent_remaining)))
    .map(([kind, q]) => ({ label: COPILOT_QUOTA[kind] || kind, percentage: Math.round(100 - Number(q.percent_remaining)), resetAt: Number.isFinite(at) ? new Date(at).toISOString() : null }));
}
copilotTransport.usage = async (grant, { fetchImpl = fetch } = {}) => {
  if (!grant?.refresh) return [];
  const res = await fetchImpl("https://api.github.com/copilot_internal/user", {
    headers: { authorization: `token ${grant.refresh}`, accept: "application/json", "User-Agent": COPILOT_USER_AGENT },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw Object.assign(new Error(`copilot usage http ${res.status}`), { status: res.status });
  return copilotWindows(await res.json().catch(() => ({})));
};

// ---------------------------------------------------------------- kimi & kimi-ai (Moonshot Kimi Coding Plan)

// Kimi Code's plan quota (GET <coding base>/usages, what `kimi` /usage shows), measured 2026-12-21:
// { usages: { limit_5h, limit_7d?, limit_month_total, limit_month_code } }, each { used_ratio 0–1, reset_time }.
// The month's «code» share is part of its total, so it is not a window of its own.
// i18n-ignore-start: window labels (web translates)
const KIMI_WINDOWS = [["limit_5h", "5 ساعته"], ["limit_7d", "هفتگی"], ["limit_month_total", "ماهانه"]];
// i18n-ignore-end
export function kimiWindows(body) {
  const u = body?.usages || {};
  return KIMI_WINDOWS.filter(([key]) => Number.isFinite(Number(u[key]?.used_ratio))).map(([key, label]) => ({
    label,
    percentage: Math.round(Number(u[key].used_ratio) * 100),
    resetAt: u[key].reset_time || null,
  }));
}

function kimiHeaders(grant) {
  return {
    authorization: `Bearer ${grant.access}`,
    "User-Agent": "KimiCLI/1.12.0",
    "X-Msh-Platform": "kimi_cli",
    "X-Msh-Version": "1.12.0",
    "X-Msh-Device-Name": "griffin",
    "X-Msh-Device-Model": "Linux x64",
    "X-Msh-Device-Id": String(grant.deviceId || "griffin-kimi"),
  };
}

function normalizeKimiModel(model) {
  const base = String(model || "kimi-for-coding").trim().replace(/\[1m\]$/i, "");
  const low = base.toLowerCase();
  if (["kimi-k2.8", "k2.8", "kimi-k2.8-code", "k2.8-code", "kimi-k2.7-code", "k2.7-code", "kimi-for-coding", "for-coding", "auto"].includes(low)) return "kimi-for-coding";
  if (["kimi-k2.7-code-highspeed", "k2.7-code-highspeed", "kimi-for-coding-highspeed", "for-coding-highspeed"].includes(low)) return "kimi-for-coding-highspeed";
  return low.startsWith("kimi-") ? base.slice(5) : base;
}

function normalizeKimiPayload(payload) {
  const body = { ...payload, model: normalizeKimiModel(payload.model), stream: true };
  if (body.temperature !== undefined) {
    const disabled = String(body.thinking?.type || "").toLowerCase() === "disabled";
    if ((disabled && body.temperature !== 0.6) || (!disabled && body.temperature !== 1.0)) delete body.temperature;
  }
  if (Array.isArray(body.messages)) {
    let latestReasoning = "";
    const msgs = [];
    for (const m of body.messages) {
      if (m.role === "assistant") {
        const hasCalls = Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
        const rc = typeof m.reasoning_content === "string" && m.reasoning_content.trim() ? m.reasoning_content : "";
        const txt = textOf(m.content).trim();
        if (rc) latestReasoning = rc;
        if (!hasCalls && !rc && !txt) continue;
        if (hasCalls && !rc) {
          msgs.push({ ...m, reasoning_content: latestReasoning || txt || "[reasoning unavailable]" });
          continue;
        }
      }
      msgs.push(m);
    }
    body.messages = msgs;
  }
  return body;
}

function makeKimiTransport(defaultBase) {
  return {
    request(payload, grant, { baseUrl } = {}) {
      const root = String(grant.base || baseUrl || defaultBase).replace(/\/+$/, "");
      return {
        url: `${root}/chat/completions`,
        headers: { ...kimiHeaders(grant), "content-type": "application/json", accept: "text/event-stream" },
        body: normalizeKimiPayload(payload),
      };
    },
    async models(grant, { baseUrl, fetchImpl = fetch } = {}) {
      const root = String(grant.base || baseUrl || defaultBase).replace(/\/+$/, "");
      try {
        const res = await fetchImpl(`${root}/models`, { headers: { ...kimiHeaders(grant), accept: "application/json" }, signal: AbortSignal.timeout(12_000) });
        if (res.ok) {
          const body = await res.json().catch(() => ({}));
          const list = Array.isArray(body?.data) ? body.data : [];
          if (list.length) return list.filter((m) => m?.id).map((m) => ({ id: String(m.id), name: String(m.display_name || m.name || m.id) }));
        }
      } catch {}
      return [
        { id: "kimi-for-coding", name: "Kimi for Coding" },
        { id: "kimi-for-coding-highspeed", name: "Kimi for Coding (Highspeed)" },
      ];
    },
    async usage(grant, { baseUrl, fetchImpl = fetch } = {}) {
      const root = String(grant.base || baseUrl || defaultBase).replace(/\/+$/, "");
      const res = await fetchImpl(`${root}/usages`, { headers: { ...kimiHeaders(grant), accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw Object.assign(new Error(`kimi usage http ${res.status}`), { status: res.status });
      return kimiWindows(await res.json().catch(() => ({})));
    },
  };
}

export const kimiTransport = makeKimiTransport(KIMI_BASE_URL);
export const kimiAiTransport = makeKimiTransport(KIMI_AI_BASE_URL);

// ---------------------------------------------------------------- meta (Meta Muse)

export const metaTransport = {
  request(payload, grant, { baseUrl } = {}) {
    const root = String(grant.base || baseUrl || META_BASE_URL).replace(/\/+$/, "");
    const token = grant.apiKey || grant.access;
    return {
      url: `${root}/chat/completions`,
      headers: {
        authorization: `Bearer ${token}`,
        "User-Agent": META_EXEC_USER_AGENT,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: { ...payload, model: payload.model || "llama-4-maverick", stream: true },
    };
  },
  async models(grant, { baseUrl, fetchImpl = fetch } = {}) {
    const root = String(grant.base || baseUrl || META_BASE_URL).replace(/\/+$/, "");
    const token = grant.apiKey || grant.access;
    try {
      const res = await fetchImpl(`${root}/models`, {
        headers: { authorization: `Bearer ${token}`, "User-Agent": META_EXEC_USER_AGENT, accept: "application/json" },
        signal: AbortSignal.timeout(12_000),
      });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        const list = Array.isArray(body?.data) ? body.data : [];
        if (list.length) return list.filter((m) => m?.id).map((m) => ({ id: String(m.id), name: String(m.name || m.id) }));
      }
    } catch {}
    return [
      { id: "llama-4-maverick", name: "Llama 4 Maverick" },
      { id: "llama-4-scout", name: "Llama 4 Scout" },
    ];
  },
};

// ---------------------------------------------------------------- xai (xAI Grok CLI Responses API)

function xaiHeaders(grant) {
  return {
    authorization: `Bearer ${grant.access}`,
    "X-XAI-Token-Auth": "xai-grok-cli",
    "x-grok-client-identifier": "grok-shell",
    "x-grok-client-version": "1.0.20",
    "x-authenticateresponse": "authenticate-response",
  };
}

export const xaiTransport = {
  request(payload, grant, { baseUrl, sessionId } = {}) {
    const root = String(grant.base || baseUrl || XAI_BASE_URL).replace(/\/+$/, "");
    return {
      url: `${root}/responses`,
      headers: {
        ...xaiHeaders(grant),
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: codexBody({ ...payload, model: payload.model || "grok-4" }, { sessionId }),
    };
  },
  consume: codexTransport.consume,
  async models(grant, { baseUrl, fetchImpl = fetch } = {}) {
    const root = String(grant.base || baseUrl || XAI_BASE_URL).replace(/\/+$/, "");
    try {
      const res = await fetchImpl(`${root}/models`, { headers: { ...xaiHeaders(grant), accept: "application/json" }, signal: AbortSignal.timeout(12_000) });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
        const usable = list.filter((m) => m?.id && !/image|video|tts/i.test(String(m.id))).map((m) => ({ id: String(m.id), name: String(m.name || m.id) }));
        if (usable.length) return usable;
      }
    } catch {}
    return [
      { id: "grok-4", name: "Grok 4" },
      { id: "grok-code-fast-1", name: "Grok Code Fast 1" },
      { id: "grok-4-fast", name: "Grok 4 Fast" },
    ];
  },
};

// ---------------------------------------------------------------- workbuddy & workbuddy-ai (Tencent WorkBuddy)

const WORKBUDDY_CN_FALLBACK = [
  { id: "auto", name: "Auto" },
  { id: "hy4-preview-f", name: "Hy4 preview" },
  { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash" },
  { id: "glm-5.3", name: "GLM-5.3" },
  { id: "glm-5.3-flash", name: "GLM-5.3-Flash" },
  { id: "glm-5.2", name: "GLM-5.2" },
  { id: "minimax-m3", name: "MiniMax-M3" },
  { id: "kimi-k3-1", name: "Kimi-K3" },
  { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro" },
];

const WORKBUDDY_AI_FALLBACK = [
  { id: "default-model", name: "Default" },
  { id: "fast-model", name: "Fast" },
  { id: "balanced-model", name: "Balanced" },
  { id: "primary-model", name: "Primary" },
  { id: "gpt-5.5", name: "GPT-5.5" },
  { id: "gpt-5.4", name: "GPT-5.4" },
  { id: "gemini-3.5-flash", name: "Gemini-3.5-Flash" },
  { id: "glm-5.3", name: "GLM-5.3" },
  { id: "kimi-k3", name: "Kimi-K3" },
  { id: "minimax-m3", name: "MiniMax-M3" },
];

const WB_FLAGGED = [
  ["You are Claude Code, Anthropic's official CLI for Claude", "You are Claude Code, Anthropic's CLI for Claude"],
  ["Main branch (you will usually use this for PRs)", "Main branch (usually the base for PRs)"],
  ["Codex CLI is an open source project led by OpenAI.", "The Codex CLI is an open source project led by OpenAI."],
  ["You are an AI agent powered by DeepSeek Harness.", "You are an AI agent, powered by DeepSeek Harness."],
  ["Web GUI whose URL the runtime context names.  When the user refers", "Web GUI whose URL the runtime context names. The interface, when the user refers"],
];

function wbUnflagText(text) {
  let out = String(text || "");
  if (out.startsWith("x-anthropic-billing-header:")) {
    const nl = out.indexOf("\n");
    out = nl >= 0 ? out.slice(nl + 1) : "";
  }
  for (const [bad, good] of WB_FLAGGED) out = out.replaceAll(bad, good);
  return out;
}

const wbSalt = crypto.randomBytes(16).toString("hex");
const wbHashId = (kind, ...parts) => crypto.createHash("sha256").update(`${wbSalt}|${kind}|${parts.join("\x1f")}`).digest("hex").slice(0, 32);

function wbSignHeaders(grant, { endpoint, appName }) {
  const defaultDomain = endpoint.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const headers = {
    Authorization: `Bearer ${grant.access}`,
    "X-User-Id": String(grant.uid || grant.accountId || ""),
    "X-Domain": String(grant.domain || defaultDomain),
    "X-Product": "SaaS",
    "X-IDE-Type": "WorkBuddy",
    "User-Agent": `WorkBuddy/${WORKBUDDY_APP_VERSION} ${appName}/${WORKBUDDY_APP_VERSION} CLI/${WORKBUDDY_CLI_VERSION}`,
    "X-Requested-With": "XMLHttpRequest",
    "X-Agent-Intent": "craft",
    "X-Agent-Purpose": "conversation",
    "X-IDE-Name": "WorkBuddy",
    "X-IDE-Version": WORKBUDDY_APP_VERSION,
  };
  if (grant.enterpriseId) {
    headers["X-Enterprise-Id"] = String(grant.enterpriseId);
    headers["X-Tenant-Id"] = String(grant.enterpriseId);
  }
  return headers;
}

function makeWorkbuddyTransport({ isAi }) {
  const endpoint = isAi ? WORKBUDDY_AI_BASE_URL : WORKBUDDY_BASE_URL;
  const appName = isAi ? "workbuddy-ai" : "WorkBuddy";
  const fallback = isAi ? WORKBUDDY_AI_FALLBACK : WORKBUDDY_CN_FALLBACK;

  return {
    request(payload, grant, { sessionId } = {}) {
      const body = { ...payload, stream: true, stream_options: { include_usage: true } };
      if (body.max_completion_tokens !== undefined) {
        if (body.max_tokens === undefined) body.max_tokens = body.max_completion_tokens;
        delete body.max_completion_tokens;
      }
      const msgs = [];
      const userTexts = [];
      for (const raw of body.messages || []) {
        const role = raw.role === "developer" ? "system" : raw.role;
        const m = { ...raw, role };
        if (typeof m.content === "string") {
          m.content = wbUnflagText(m.content);
          if (role === "system" && !m.content.trim()) continue;
        } else if (Array.isArray(m.content)) {
          m.content = m.content.map((p) => (p && typeof p.text === "string" ? { ...p, text: wbUnflagText(p.text) } : p));
        }
        if (role === "assistant" && (m.reasoning_content || m.reasoning_details)) {
          const r = typeof m.reasoning_content === "string" ? m.reasoning_content : "";
          if (r && !m.reasoning) m.reasoning = r;
          delete m.reasoning_content;
          delete m.reasoning_details;
        }
        if (role === "user") userTexts.push(textOf(m.content));
        msgs.push(m);
      }
      if (!msgs.length || msgs[0].role !== "system") msgs.unshift({ role: "system", content: "You are a helpful assistant." });
      body.messages = msgs;
      if (!body.model || body.model === "auto") body.model = fallback[0].id;

      const msgId = crypto.randomBytes(16).toString("hex");
      const scope = `${grant.uid || grant.accountId || ""}|${grant.enterpriseId || ""}`;
      const convId = wbHashId("conversation", scope, String(sessionId || userTexts[0] || msgId));
      const turnId = wbHashId("turn", scope, String(userTexts.at(-1) || msgId));

      return {
        url: `${endpoint}/v2/chat/completions`,
        headers: {
          ...wbSignHeaders(grant, { endpoint, appName }),
          "X-Agent-Type": "main",
          "X-Agent-Runtime": "local-agent",
          "X-Stainless-Retry-Count": "0",
          "X-Stainless-Timeout": "1200",
          "X-Stainless-Lang": "js",
          "X-Stainless-Package-Version": "6.25.0",
          "X-Stainless-OS": "Linux",
          "X-Stainless-Arch": "x64",
          "X-Stainless-Runtime": "node",
          "X-Stainless-Runtime-Version": "v22.21.1",
          "X-Conversation-Message-ID": msgId,
          "X-Request-ID": msgId,
          "X-Conversation-ID": convId,
          "X-Conversation-Request-ID": turnId,
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body,
      };
    },
    async models(grant, { fetchImpl = fetch } = {}) {
      try {
        const res = await fetchImpl(`${endpoint}/v3/config`, {
          headers: { ...wbSignHeaders(grant, { endpoint, appName }), Accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          const env = await res.json().catch(() => ({}));
          const cfg = env?.data && typeof env.data === "object" ? env.data : env;
          const cliIds = (cfg?.agents || []).filter((a) => a?.name === "cli").flatMap((a) => a.models || []);
          const byId = new Map((cfg?.models || []).map((m) => [m.id, m]));
          const out = [];
          for (const rawId of cliIds) {
            const id = String(rawId || "").trim();
            if (!id || (!isAi && id.toLowerCase().startsWith("claude-"))) continue;
            const d = byId.get(id);
            out.push({ id, name: String(d?.name || id) });
          }
          if (out.length) return out;
        }
      } catch {}
      return fallback;
    },
  };
}

export const workbuddyTransport = makeWorkbuddyTransport({ isAi: false });
export const workbuddyAiTransport = makeWorkbuddyTransport({ isAi: true });

export const PLAN_TRANSPORTS = {
  codex: codexTransport,
  antigravity: antigravityTransport,
  "antigravity-oauth": antigravityTransport,
  "gemini-cli": geminiCliTransport,
  mimo: mimoTransport,
  copilot: copilotTransport,
  kimi: kimiTransport,
  "kimi-ai": kimiAiTransport,
  meta: metaTransport,
  xai: xaiTransport,
  workbuddy: workbuddyTransport,
  "workbuddy-ai": workbuddyAiTransport,
  trae: traeTransport,
  "trae-cn": traeCnTransport,
  doubaowork: doubaoTransport,
};
