import crypto from "node:crypto";

// Native ByteDance Trae & Trae CN wire transport (adapted from omc-trae-oauth).
// Speaks POST <modelHost>/api/agent/v3/llm_utils_chat (SSE) and POST <modelHost>/api/ide/v1/batch_get_detail_param.

const DEFAULT_CLIENT_VERSION = "0.1.69";
const DEFAULT_CLIENT_CODE = "20260917";
const CHAT_FUNCTIONS = ["chat_v3", "solo_work_lite", "solo_agent", "solo_agent_lite", "solo_coder"];
const TRAE_DOMAINS = ["trae.cn", "trae.ai", "mchost.guru"];
const MODEL_CACHE_TTL_MS = 5 * 60_000;

export const TRAE_FALLBACK_MODELS = [
  { id: "gpt-5.4", name: "GPT-5.4", context: 128_000, images: true, fn: "chat_v3" },
  { id: "gemini-3-flash", name: "Gemini 3 Flash", context: 1_000_000, images: true, fn: "chat_v3" },
  { id: "kimi-k2.5", name: "Kimi K2.5", context: 256_000, images: true, fn: "chat_v3" },
  { id: "minimax-m2", name: "MiniMax M2", context: 128_000, images: false, fn: "chat_v3" },
  { id: "deepseek-v3.2", name: "DeepSeek V3.2", context: 128_000, images: false, fn: "chat_v3" },
];

export const TRAE_CN_FALLBACK_MODELS = [
  { id: "glm-5.2", name: "GLM-5.2", context: 200_000, output: 32_000, images: false, fn: "chat_v3" },
  { id: "glm-5", name: "GLM-5", context: 128_000, images: false, fn: "chat_v3" },
  { id: "kimi-k2.6", name: "Kimi K2.6", context: 256_000, images: true, fn: "chat_v3" },
  { id: "qwen-3.7-plus", name: "Qwen 3.7 Plus", context: 128_000, images: true, fn: "chat_v3" },
  { id: "DeepSeek-V4-Pro", name: "DeepSeek V4 Pro", context: 128_000, images: false, fn: "chat_v3" },
  { id: "DeepSeek-V4-Flash", name: "DeepSeek V4 Flash", context: 128_000, images: false, fn: "chat_v3" },
];

export const TRAE_SITES = {
  trae: {
    id: "trae",
    name: "Trae",
    realm: "Trae",
    webHost: "trae.ai",
    web: "https://www.trae.ai",
    auth: "https://growsg-normal.trae.ai",
    api: "https://coresg-normal.trae.ai",
    us: "https://coreva-normal.trae.ai",
    clientId: "ono9krqynydwx5",
    appId: "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8",
    ideVersion: "3.5.51",
    ideVersionCode: "20260401",
    pluginVersion: "2.3.62834",
    brand: "ASUS TUF Gaming A15 FA507RM_FA507RM",
    deviceExchange: false,
    lapsed: ["1001", "20101", "401"],
    quota: ["4008", "1005", "4011"],
    fallback: TRAE_FALLBACK_MODELS,
  },
  "trae-cn": {
    id: "trae-cn",
    name: "Trae CN",
    realm: "Trae CN",
    webHost: "trae.cn",
    web: "https://www.trae.cn",
    auth: "https://api.trae.cn",
    api: "https://trae-api-cn.mchost.guru",
    us: "",
    clientId: "ono9krqynydwx5",
    appId: "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8",
    ideVersion: "3.3.65",
    ideVersionCode: "20260401",
    pluginVersion: "2.3.24254",
    brand: "ASUS TUF Gaming A15 FA507RM_FA507RM",
    deviceExchange: true,
    lapsed: ["1001", "401"],
    quota: ["4008", "1005", "4011"],
    fallback: TRAE_CN_FALLBACK_MODELS,
  },
};

export const traeSiteOf = (plan) => TRAE_SITES[plan === "trae-cn" ? "trae-cn" : "trae"];

export function traeHost(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash) return "";
    const host = u.hostname.toLowerCase();
    if (!TRAE_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return "";
    return `${u.protocol}//${u.host}${u.pathname}`.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function isTraeCNModelHost(h) {
  try {
    const n = new URL(h).hostname.toLowerCase();
    if (n.endsWith("mchost.guru") || n.startsWith("trae-api-")) return true;
    return n.endsWith(".trae.cn") && n !== "www.trae.cn" && n !== "api.trae.cn" && !n.startsWith("grow");
  } catch {
    return false;
  }
}

function isTraeGlobalModelHost(h) {
  try {
    const n = new URL(h).hostname.toLowerCase();
    return n.endsWith(".trae.ai") && n !== "www.trae.ai" && !n.startsWith("api-") && !n.startsWith("grow");
  } catch {
    return false;
  }
}

function isTraeGlobalUSHost(h) {
  try {
    const n = new URL(String(h || "")).hostname.toLowerCase();
    return n.includes("coreva") || n.startsWith("api-us-");
  } catch {
    return false;
  }
}

function isUSRegion(region) {
  const r = String(region || "").trim().toUpperCase();
  return r === "US" || r.startsWith("US-") || r.startsWith("US_") || r.startsWith("US ");
}

export function traeModelHost(grant, spec = traeSiteOf(grant?.plan)) {
  const h = traeHost(grant?.api);
  if (h) {
    if (spec.id === "trae-cn") return isTraeCNModelHost(h) ? h : spec.api;
    if (isTraeGlobalModelHost(h)) return h;
    if (isTraeGlobalUSHost(h) && spec.us) return spec.us;
  }
  if (spec.id === "trae" && spec.us && (isTraeGlobalUSHost(grant?.api) || isUSRegion(grant?.region))) {
    return spec.us;
  }
  return spec.api;
}

export function traeTokenHost(grant, spec = traeSiteOf(grant?.plan)) {
  const h = traeHost(grant?.authHost);
  if (h) {
    try {
      const n = new URL(h).hostname.toLowerCase();
      if (n === spec.webHost || n.endsWith(`.${spec.webHost}`)) return h;
    } catch {}
  }
  return spec.auth;
}

function randomDigits(len) {
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i += 1) {
    const d = i === 0 ? (bytes[i] % 9) + 1 : bytes[i] % 10;
    out += String(d);
  }
  return out;
}

export function newTraeDevice(spec) {
  const digitsLen = spec?.id === "trae-cn" ? 16 : 19;
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return {
    deviceId: randomDigits(digitsLen),
    machineId: crypto.randomBytes(16).toString("hex"),
    devicePublicKey: publicKey,
    devicePrivateKey: privateKey,
  };
}

export function traeDeviceProof({ path, clientId, refresh, privatePem, timestampSec, nonce }) {
  const text = ["POST", path, clientId, refresh, String(timestampSec), nonce].join("\n");
  const sig = crypto.sign("sha256", Buffer.from(text, "utf8"), privatePem);
  return sig.toString("base64");
}

export function traeIdeHeaders(grant, spec = traeSiteOf(grant?.plan), extra = {}) {
  return {
    "Content-Type": "application/json",
    "User-Agent": `Trae/${spec.ideVersion}`,
    Authorization: `Cloud-IDE-JWT ${grant.access}`,
    "X-Cloudide-Token": grant.access,
    "x-ide-token": grant.access,
    "x-uid": String(grant.uid || grant.accountId || ""),
    "x-app-id": spec.appId,
    "x-device-id": String(grant.deviceId || ""),
    "x-machine-id": String(grant.machineId || ""),
    "x-request-id": crypto.randomUUID(),
    "x-app-version": DEFAULT_CLIENT_VERSION,
    "x-app-version-code": DEFAULT_CLIENT_CODE,
    "x-ide-version": DEFAULT_CLIENT_VERSION,
    "x-ide-version-code": DEFAULT_CLIENT_CODE,
    "x-ide-version-type": "stable",
    "x-device-cpu": "AMD",
    "x-device-brand": spec.brand,
    "x-device-type": "windows",
    "x-os-version": "Windows 10",
    "x-system-type": "Windows",
    ...extra,
  };
}

function uuidFromHash(seed) {
  const b = Buffer.from(crypto.createHash("sha256").update(seed).digest().subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function contentText(content, sees = true) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);
  const out = [];
  for (const p of content) {
    if (!p || typeof p !== "object") continue;
    if ((p.type === "text" || p.type === "input_text") && p.text) out.push(String(p.text));
    else if ((p.type === "image_url" || p.type === "input_image") && !sees) {
      out.push("[an image, which this model can't see]");
    }
  }
  return out.join("\n");
}

function contentImages(content) {
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const p of content) {
    if (!p || (p.type !== "image_url" && p.type !== "input_image")) continue;
    const url = typeof p.image_url === "string" ? p.image_url : p.image_url?.url || p.url || "";
    if (String(url).trim()) out.push({ type: "image_url", image_url: { url: String(url).trim() } });
  }
  return out;
}

function argsText(raw) {
  if (raw == null) return "{}";
  if (typeof raw === "string") return raw.trim() || "{}";
  try {
    return JSON.stringify(raw);
  } catch {
    return "{}";
  }
}

export function buildTraeMessages(messages, { sees = true, native = true } = {}) {
  const names = new Map();
  const dropped = new Set();
  const drafts = [];
  for (const m of messages || []) {
    const role = m.role === "developer" ? "system" : String(m.role || "user");
    const text = contentText(m.content, sees);
    const images = sees ? contentImages(m.content) : [];
    const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
    if (!native && role === "assistant" && calls.length) {
      const blocks = [];
      if (text) blocks.push(text);
      for (const c of calls) {
        const name = String(c?.function?.name || "").trim();
        if (!name) continue;
        if (c.id) names.set(c.id, name);
        blocks.push(`<tool_call>{"name":${JSON.stringify(name)},"arguments":${argsText(c.function?.arguments)}}</tool_call>`);
      }
      drafts.push({ role: "assistant", text: blocks.join("\n"), images: [], calls: [] });
      continue;
    }
    if (role === "assistant" && calls.length) {
      const outCalls = [];
      for (const c of calls) {
        const name = String(c?.function?.name || "").trim();
        if (!name) {
          if (c?.id) dropped.add(c.id);
          continue;
        }
        const id = c.id || `call_${crypto.randomBytes(8).toString("hex")}`;
        names.set(id, name);
        outCalls.push({ id, type: "function", function_call: { name, arguments: argsText(c.function?.arguments) } });
      }
      if (outCalls.length || text || images.length) drafts.push({ role: "assistant", text, images, calls: outCalls });
      continue;
    }
    if (role === "tool") {
      const id = String(m.tool_call_id || "").trim();
      if (dropped.has(id)) continue;
      const name = names.get(id) || String(m.name || "").trim();
      if (!native || !names.has(id)) {
        drafts.push({ role: "user", text: `Result of ${name || "the tool"} (call ${id || "?"}):\n${text}`, images, calls: [] });
        continue;
      }
      const result = text || (images.length ? "(the result's image follows)" : "(no output)");
      drafts.push({ role: "tool", text: result, toolCallId: id, images, calls: [] });
      continue;
    }
    drafts.push({ role: role === "assistant" || role === "system" ? role : "user", text, images, calls: [] });
  }

  const merged = [];
  let pendingImages = [];
  const flushImages = () => {
    if (pendingImages.length) {
      merged.push({ role: "user", text: "", images: pendingImages, calls: [] });
      pendingImages = [];
    }
  };
  for (const m of drafts) {
    if (m.role === "tool") {
      if (m.images.length) pendingImages.push(...m.images);
      merged.push({ role: "tool", text: m.text, toolCallId: m.toolCallId, images: [], calls: [] });
      continue;
    }
    flushImages();
    const last = merged.length && merged[merged.length - 1].role === m.role ? merged[merged.length - 1] : null;
    if (m.role === "assistant") {
      if (last) {
        last.text = last.text && m.text ? `${last.text}\n\n${m.text}` : last.text || m.text;
        last.images.push(...m.images);
        last.calls.push(...m.calls);
        continue;
      }
      if (!m.text && !m.images.length && !m.calls.length) continue;
      merged.push({ ...m, images: [...m.images], calls: [...m.calls] });
      continue;
    }
    if (!m.text && !m.images.length) continue;
    if (last && m.role !== "system") {
      last.text = last.text && m.text ? `${last.text}\n\n${m.text}` : last.text || m.text;
      last.images.push(...m.images);
      continue;
    }
    merged.push({ ...m, images: [...m.images], calls: [] });
  }
  flushImages();

  return merged.map((m) => {
    const content = [];
    if (m.text) content.push({ type: "text", text: m.text });
    content.push(...m.images);
    const out = { role: m.role, content: content.length ? content : null };
    if (m.calls?.length) out.tool_calls = m.calls;
    if (m.toolCallId) out.tool_call_id = m.toolCallId;
    return out;
  });
}

const EFFORT_TO_TRAE = { low: "light", medium: "medium", high: "high", xhigh: "extra_high", max: "max" };
const TRAE_TO_EFFORT = { light: "low", medium: "medium", high: "high", extra_high: "xhigh", max: "max" };

const modelCache = new Map(); // "<site>:<uid>" -> { at, models }

function assembleTraeCatalog(groups, spec) {
  const lists = {};
  for (const g of groups || []) {
    const fn = String(g?.function || "").trim();
    if (!CHAT_FUNCTIONS.includes(fn) || !Array.isArray(g?.config_info_list)) continue;
    lists[fn] = (lists[fn] || []).concat(g.config_info_list);
  }
  const best = new Map();
  const order = [];
  for (const fn of CHAT_FUNCTIONS) {
    for (const entry of lists[fn] || []) {
      const id = String(entry?.config_name || "").trim();
      if (!id || id.toLowerCase().startsWith("custom_model")) continue;
      if (entry.usage && entry.usage !== "chat_completion") continue;
      if (entry.config_switch === false || entry.is_custom_model === true || entry.display_config?.is_custom_model === true) continue;
      if (spec.id === "trae" && entry.is_invisible_to_user === true) continue;
      const dev = (entry.model_detail_list || []).find((d) => String(d?.model_name || "").endsWith("__dev"));
      const score = (dev ? 4 : 0) + (Array.isArray(entry.reasoning_effort_config?.options) && entry.reasoning_effort_config.options.length ? 1 : 0);
      if (!best.has(id)) order.push(id);
      const prev = best.get(id);
      if (!prev || score > prev.score) best.set(id, { entry, fn, score, dev });
    }
  }
  const out = [];
  for (const id of order) {
    const { entry, fn, dev } = best.get(id);
    const name = String(entry.display_config?.display_name || entry.display_name || entry.display_model_name || id).trim();
    const images = typeof entry.multimodal === "boolean" ? entry.multimodal : typeof entry.display_config?.multimodal === "boolean" ? entry.display_config.multimodal : true;
    const efforts = (entry.reasoning_effort_config?.options || []).map((e) => TRAE_TO_EFFORT[String(e).trim()]).filter(Boolean);
    out.push({
      id,
      name,
      fn,
      images,
      efforts,
      devName: dev?.model_name || "",
      devMax: Number(dev?.max_tokens) || 0,
    });
  }
  return out;
}

async function fetchTraeCatalog(grant, { fetchImpl = fetch } = {}) {
  const spec = traeSiteOf(grant?.plan);
  const key = `${spec.id}:${grant?.uid || grant?.accountId || "anon"}`;
  const cached = modelCache.get(key);
  if (cached && Date.now() - cached.at < MODEL_CACHE_TTL_MS) return cached.models;
  try {
    const res = await fetchImpl(`${traeModelHost(grant, spec)}/api/ide/v1/batch_get_detail_param`, {
      method: "POST",
      headers: traeIdeHeaders(grant, spec, { Accept: "application/json" }),
      body: JSON.stringify({
        functions: CHAT_FUNCTIONS,
        agent_type: "",
        current_config_info: { config_name: "", is_custom_model: false },
        mode_type: 0,
        access_type: 0,
        ab_force_vids: "",
        ab_autotest_advanced_mode: 0,
        show_custom_model: true,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      const parsed = await res.json().catch(() => ({}));
      const groups = parsed?.function_configs || parsed?.data?.function_configs || [];
      const models = assembleTraeCatalog(groups, spec);
      if (models.length) {
        modelCache.set(key, { at: Date.now(), models });
        return models;
      }
    }
  } catch {}
  return spec.fallback;
}

function lookupCachedModel(grant, modelId) {
  const spec = traeSiteOf(grant?.plan);
  const key = `${spec.id}:${grant?.uid || grant?.accountId || "anon"}`;
  const list = modelCache.get(key)?.models || spec.fallback;
  const want = String(modelId || "").trim().toLowerCase();
  return (
    list.find((m) => m.id.toLowerCase() === want || m.name.toLowerCase() === want) ||
    spec.fallback.find((m) => m.id.toLowerCase() === want) ||
    { id: String(modelId || spec.fallback[0].id), name: String(modelId || spec.fallback[0].name), fn: "chat_v3", images: true, efforts: [] }
  );
}

function normalizeEventName(s) {
  return String(s || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const ANSWER_EVENTS = new Set(["", "output", "message", "delta", "content", "text", "answer", "chunk", "output_delta", "message_delta"]);
const mcpToolCall = (name, args) => ({ type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: name, args: args && typeof args === "object" ? args : {} } });
const tryParse = (s) => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};

function normalizeToolName(name, tools) {
  const raw = String(name || "").trim();
  if (!raw || !Array.isArray(tools) || !tools.length) return raw;
  const norm = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const t of tools) {
    const fn = t?.function?.name;
    if (fn === raw) return fn;
    if (fn && norm(fn) === norm(raw)) return fn;
  }
  return raw;
}

function extractInlineToolCalls(text, tools) {
  const calls = [];
  const cleaned = String(text || "").replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (_all, inner) => {
    const obj = tryParse(inner.trim());
    const name = normalizeToolName(obj?.name, tools);
    if (!name) return _all;
    const argsObj = typeof obj.arguments === "string" ? tryParse(obj.arguments) ?? {} : obj.arguments && typeof obj.arguments === "object" ? obj.arguments : {};
    calls.push({
      id: `call_${crypto.randomBytes(8).toString("hex")}`,
      name,
      argsStr: JSON.stringify(argsObj),
      args: argsObj,
      emittedStarted: false,
    });
    return "";
  });
  return { text: calls.length ? cleaned : text, calls };
}

function makeTraeTransport(siteId) {
  const spec = TRAE_SITES[siteId];
  return {
    request(payload, grant, { sessionId } = {}) {
      const m = lookupCachedModel(grant, payload.model);
      const tools = Array.isArray(payload.tools) ? payload.tools : [];
      const choiceRaw = payload.tool_choice;
      const nativeOff = typeof choiceRaw === "string" && choiceRaw.trim().toLowerCase() === "none";
      const native = !nativeOff && tools.length > 0;
      const uid = String(grant.uid || grant.accountId || "");
      const session = uuidFromHash(`${sessionId || "griffin"}\0${uid}`);
      const body = {
        messages: buildTraeMessages(payload.messages || [], { sees: m.images !== false, native }),
        function: m.fn || "chat_v3",
        config_name: m.id,
        model: m.id,
        stream: true,
        request_id: crypto.randomUUID(),
        session_id: session,
      };
      if (m.devName) body.model_name = m.devName;
      const eff = payload.reasoning_effort && (!m.efforts?.length || m.efforts.includes(payload.reasoning_effort)) ? EFFORT_TO_TRAE[payload.reasoning_effort] : "";
      if (eff) body.reasoning_effort = eff;
      const maxTok = Number(payload.max_completion_tokens || payload.max_tokens) || 0;
      if (maxTok > 0) body.max_tokens = m.devMax > 0 ? Math.min(maxTok, m.devMax) : maxTok;
      if (typeof payload.temperature === "number") body.temperature = payload.temperature;
      if (native) {
        body.tools = tools.map((t) => ({
          type: "function",
          function: {
            name: t.function.name,
            description: t.function.description || "",
            parameters: typeof t.function.parameters === "string" ? t.function.parameters : JSON.stringify(t.function.parameters || { type: "object", properties: {} }),
          },
        }));
        if (choiceRaw && typeof choiceRaw === "string") body.tool_choice = choiceRaw;
        else if (choiceRaw?.function?.name) body.tool_choice = choiceRaw.function.name;
        body.parallel_tool_calls = payload.parallel_tool_calls ?? true;
      }
      return {
        url: `${traeModelHost(grant, spec)}/api/agent/v3/llm_utils_chat`,
        headers: traeIdeHeaders(grant, spec, { Accept: "text/event-stream" }),
        body,
      };
    },

    async consume(body, emit, { poke = () => {}, state = {}, payload = null } = {}) {
      const tools = payload?.tools || [];
      const out = { text: "", reasoning: "", toolCalls: [], usage: null, finishReason: null };
      const nativeCalls = []; // { id, index, name, argsStr, emittedStarted }
      let thinkingAt = null;
      const endThinking = async () => {
        if (thinkingAt == null) return;
        await emit({ type: "thinking-completed", thinkingDurationMs: Date.now() - thinkingAt });
        thinkingAt = null;
      };

      const pushNativeCall = async (tc) => {
        if (!tc || typeof tc !== "object") return;
        const fn = tc.function || tc.function_call || null;
        const name = String(tc.name || tc.tool_name || fn?.name || "").trim();
        const rawArgs = fn?.arguments ?? fn?.args ?? tc.arguments ?? tc.args ?? "";
        const argsPiece = typeof rawArgs === "string" ? rawArgs : rawArgs ? JSON.stringify(rawArgs) : "";
        const id = String(tc.id || tc.tool_call_id || "").trim();
        const index = Number.isFinite(Number(tc.index)) ? Number(tc.index) : null;
        let slot = nativeCalls.find((c) => (id && c.id === id) || (!id && index != null && c.index === index));
        if (!slot && !id && index == null && name) {
          slot = [...nativeCalls].reverse().find((c) => c.name === name && !tryParse(c.argsStr));
        }
        if (!slot && !name && !id) {
          slot = [...nativeCalls].reverse().find((c) => !tryParse(c.argsStr));
        }
        if (!slot) {
          if (!name) return;
          slot = { id: id || `call_${crypto.randomBytes(8).toString("hex")}`, index, name, argsStr: "", emittedStarted: true };
          nativeCalls.push(slot);
          await endThinking();
          await emit({ type: "tool-call-started", callId: slot.id, toolCall: mcpToolCall(normalizeToolName(slot.name, tools), {}) });
        } else {
          if (!slot.name && name) slot.name = name;
          if (!slot.id && id) slot.id = id;
        }
        if (argsPiece) {
          if (argsPiece.startsWith(slot.argsStr) || tryParse(slot.argsStr)) slot.argsStr = argsPiece;
          else if (!slot.argsStr.startsWith(argsPiece)) slot.argsStr += argsPiece;
          const parsedArgs = tryParse(slot.argsStr);
          if (parsedArgs) {
            await emit({ type: "partial-tool-call", callId: slot.id, toolCall: mcpToolCall(normalizeToolName(slot.name, tools), parsedArgs) });
          }
        }
      };

      const parseUsage = (u) => {
        if (!u || typeof u !== "object") return;
        const prompt = Number(u.prompt_tokens ?? u.input_tokens ?? u.promptTokens ?? u.inputTokens) || 0;
        const completion = Number(u.completion_tokens ?? u.output_tokens ?? u.completionTokens ?? u.outputTokens) || 0;
        if (!prompt && !completion) return;
        const cached = Number(u.cache_read_input_tokens ?? u.cached_tokens ?? u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens) || 0;
        out.usage = {
          prompt_tokens: prompt,
          completion_tokens: completion,
          total_tokens: Number(u.total_tokens ?? u.totalTokens) || prompt + completion,
          ...(cached ? { prompt_tokens_details: { cached_tokens: cached } } : {}),
        };
      };

      const decoder = new TextDecoder();
      let buffer = "";
      let curEvent = "";
      let curData = [];
      let rawTextBuffer = "";
      let holdingTag = false;

      const handleFrame = async (eventHeader, dataStr) => {
        const trimmed = dataStr.trim();
        if (!trimmed || trimmed === "[DONE]") return;
        const parsed = tryParse(trimmed);
        if (!parsed) return;
        const name = normalizeEventName(eventHeader) || normalizeEventName(parsed.event || parsed.type || "");
        if (name === "error" || (name !== "output" && parsed.code != null && parsed.message != null && parsed.response == null && parsed.content == null)) {
          const code = String(parsed.code ?? parsed.error?.code ?? "");
          const msg = String(parsed.message ?? parsed.msg ?? parsed.error?.message ?? "Trae stream error");
          const isAuth = spec.lapsed.includes(code) || /not log|unauthori|token.*expir|登录/i.test(msg);
          const isQuota = spec.quota.includes(code) || /quota|credit|insufficient|exceed|额度|积分/i.test(msg);
          throw Object.assign(new Error(`${spec.realm}: ${msg}`), { status: isAuth ? 401 : isQuota ? 429 : 502, code: isAuth ? "auth" : undefined });
        }
        if (name === "token_usage") {
          parseUsage(parsed.usage || parsed);
          return;
        }
        if (name === "done" || name === "response_done" || name === "stream_done") {
          parseUsage(parsed.usage);
          const fr = String(parsed.finish_reason || parsed.stop_reason || parsed.finishReason || "").toLowerCase();
          if (fr.includes("length") || fr.includes("max_")) out.finishReason = "length";
          return;
        }
        if (!ANSWER_EVENTS.has(name)) return;
        const delta = parsed.delta && typeof parsed.delta === "object" ? parsed.delta : null;
        const reasoning =
          (typeof parsed.reasoning_content === "string" && parsed.reasoning_content) ||
          (typeof parsed.reasoning === "string" && parsed.reasoning) ||
          (typeof delta?.reasoning_content === "string" && delta.reasoning_content) ||
          (typeof delta?.reasoning === "string" && delta.reasoning) ||
          "";
        if (reasoning) {
          if (thinkingAt == null) thinkingAt = Date.now();
          out.reasoning += reasoning;
          await emit({ type: "thinking-delta", text: reasoning });
        }
        const text =
          (typeof parsed.response === "string" ? parsed.response : "") ||
          (typeof parsed.content === "string" ? parsed.content : "") ||
          (typeof delta?.content === "string" ? delta.content : "") ||
          (typeof parsed.delta === "string" ? parsed.delta : "");
        if (text && !text.startsWith("Building prompt:") && !text.startsWith("Completed building prompt")) {
          await endThinking();
          rawTextBuffer += text;
          if (rawTextBuffer.includes("<tool_call")) holdingTag = true;
          if (!holdingTag) {
            out.text += text;
            state.text = true;
            await emit({ type: "text-delta", text });
          }
        }
        for (const tc of Array.isArray(parsed.tool_calls) ? parsed.tool_calls : []) await pushNativeCall(tc);
        for (const tc of Array.isArray(delta?.tool_calls) ? delta.tool_calls : []) await pushNativeCall(tc);
        parseUsage(parsed.usage || delta?.usage);
      };

      const flushFrame = async () => {
        if (!curData.length) {
          curEvent = "";
          return;
        }
        const ev = curEvent;
        const data = curData.join("\n");
        curEvent = "";
        curData = [];
        await handleFrame(ev, data);
      };

      for await (const chunk of body) {
        poke();
        buffer += decoder.decode(chunk, { stream: true });
        let nl = buffer.indexOf("\n");
        while (nl >= 0) {
          const line = buffer.slice(0, nl).replace(/\r$/, "");
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf("\n");
          if (line === "") await flushFrame();
          else if (line.startsWith("event:")) {
            await flushFrame();
            curEvent = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            curData.push(line.slice(5).trim());
          }
        }
      }
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          if (line.startsWith("event:")) curEvent = line.slice(6).trim();
          else if (line.startsWith("data:")) curData.push(line.slice(5).trim());
        }
      }
      await flushFrame();
      await endThinking();

      if (holdingTag) {
        const extracted = extractInlineToolCalls(rawTextBuffer, tools);
        const unsent = extracted.text.slice(out.text.length);
        if (unsent) {
          out.text += unsent;
          state.text = true;
          await emit({ type: "text-delta", text: unsent });
        }
        for (const c of extracted.calls) {
          out.toolCalls.push({ ...c, emittedStarted: true });
          await emit({ type: "tool-call-started", callId: c.id, toolCall: mcpToolCall(c.name, {}) });
          await emit({ type: "partial-tool-call", callId: c.id, toolCall: mcpToolCall(c.name, c.args) });
        }
      }

      for (const c of nativeCalls) {
        const name = normalizeToolName(c.name, tools);
        if (!name) continue;
        const args = tryParse(c.argsStr) ?? {};
        out.toolCalls.push({
          id: c.id,
          name,
          argsStr: tryParse(c.argsStr) ? c.argsStr : "{}",
          args,
          emittedStarted: c.emittedStarted,
        });
      }
      out.finishReason = out.toolCalls.length ? "tool_calls" : out.finishReason || "stop";
      return out;
    },

    async models(grant, { fetchImpl } = {}) {
      const list = await fetchTraeCatalog(grant, { fetchImpl });
      return list.map((m) => ({
        id: m.id,
        name: m.name,
        ...(m.efforts?.length ? { efforts: m.efforts } : {}),
      }));
    },
  };
}

export const traeTransport = makeTraeTransport("trae");
export const traeCnTransport = makeTraeTransport("trae-cn");
