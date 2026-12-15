import crypto from "node:crypto";

// Native ByteDance Doubao Work wire transport & Passport QR helpers (adapted from omc-doubaowork-oauth).
// Speaks POST https://www.doubao.com/chat/completion?... (Samantha patch-based SSE) and brief_list model discovery.

export const DOUBAO_CLIENT_VERSION = "2.38.4";
export const DOUBAO_RUNTIME_VERSION = "3.46.10";
export const DOUBAO_DEFAULT_BOT_ID = "7338286299411103781";
export const DOUBAO_CLI_AID = "1072024";
export const DOUBAO_WEB_AID = "497858";
export const DOUBAO_CLI_APP_KEY = "2094abfcccefaeaffd24c622475fba10";
export const DOUBAO_ACCOUNTS_HOST = "https://accounts.doubao.com";
export const DOUBAO_DEVICE_HOST = "https://api-normal.doubao.com";
export const DOUBAO_WEB_HOST = "https://www.doubao.com";
export const DOUBAO_WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";
export const DOUBAO_CLI_UA = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 DoubaoCli/${DOUBAO_CLIENT_VERSION}`;

const MAX_PROMPT_BYTES = 100 * 1024;
const MODEL_CACHE_TTL_MS = 5 * 60_000;
const EFFORT_BY_LEVEL = { 3: "low", 4: "medium", 5: "high", 6: "xhigh", 7: "max", 8: "auto" };

const TOOL_INSTRUCTION =
  "工具传输协议：需要调用外部工具时，只输出一个完整 JSON 对象，不加 Markdown、不加解释，格式为" +
  '{"content":"要说的文字或空字符串","tool_calls":[{"name":"工具名","arguments":{}}]}。' +
  "工具名和参数必须严格使用 tools 中给出的名称与 parameters Schema；只能提出调用，不要编造执行结果。" +
  "tool_choice 为 required 或指定了工具名时必须返回对应调用；parallel_tool_calls 为 false 时最多一个。" +
  "tool_choice 为 auto 且无需调用工具时，直接输出答复正文，不要包成 JSON。";

export const DOUBAO_BASELINE_SEEDS = [
  { key: "9", name: "自动 (Auto)", itemId: 9, context: 256_000, levels: [3, 4, 5], defaultLevel: 4 },
  { key: "seed-lite-7b", name: "豆包 2.1 Lite", itemId: 10001, context: 256_000, levels: [3, 4, 5], defaultLevel: 4 },
  { key: "4", name: "豆包 2.1 Turbo", itemId: 4, context: 256_000, levels: [3, 4, 5], defaultLevel: 5 },
  { key: "person-deepseek-v4-1-flash-261017", name: "DeepSeek V4.1 Flash", itemId: 10001, context: 300_000, levels: [3, 4, 5, 6, 7], defaultLevel: 5 },
  { key: "person-glm-5-4", name: "GLM 5.4", itemId: 10001, context: 300_000, levels: [3, 5, 7], defaultLevel: 5 },
  { key: "person-qwen4-max", name: "Qwen 4 Max", itemId: 10001, context: 300_000, levels: [3, 5, 6], defaultLevel: 5 },
  { key: "person-kimi-k3-1-pro-261111", name: "Kimi K3.1 Pro", itemId: 10001, context: 300_000, levels: [3, 4, 5, 6, 7], defaultLevel: 5 },
  { key: "person-kimi-k3-1-pro-highspeed-261111", name: "Kimi K3.1 Pro Highspeed", itemId: 10001, context: 300_000, levels: [3, 4, 5, 6, 7], defaultLevel: 5 },
  { key: "person-kimi-k3-261111", name: "Kimi K3", itemId: 10001, context: 300_000, levels: [3, 4, 5, 6, 7], defaultLevel: 5 },
  { key: "person-glm-5-3-261111", name: "GLM 5.3", itemId: 10001, context: 300_000, levels: [3, 5, 7], defaultLevel: 5 },
  { key: "person-glm-5-3-flash-261111", name: "GLM 5.3 Flash", itemId: 10001, context: 300_000, levels: [3, 5, 7], defaultLevel: 5 },
  { key: "person-deepseek-v4-pro-ga-260813", name: "DeepSeek V4 Pro", itemId: 10001, context: 300_000, levels: [3, 4, 5, 6, 7], defaultLevel: 5 },
  { key: "person-qwen3-8-max", name: "Qwen 3.8 Max", itemId: 10001, context: 300_000, levels: [3, 5, 6], defaultLevel: 5 },
  { key: "person-qwen3-8-flash", name: "Qwen 3.8 Flash", itemId: 10001, context: 300_000, levels: [3, 5, 6], defaultLevel: 5 },
  { key: "person-mimo-v2-6-pro", name: "MiMo V2.6 Pro", itemId: 10001, context: 300_000, levels: [3, 4, 5], defaultLevel: 5 },
  { key: "person-mimo-v2-6-flash", name: "MiMo V2.6 Flash", itemId: 10001, context: 300_000, levels: [3, 4, 5], defaultLevel: 5 },
];

/** ByteDance Passport x-tt-passport-aid-sign HMAC-SHA256 derivation (UTC noon). */
export function doubaoAidSign(aid, pathStr, appKey = DOUBAO_CLI_APP_KEY, nowMs = Date.now()) {
  const d = new Date(nowMs);
  const noonSec = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12, 0, 0) / 1000);
  const ts = String(noonSec);
  const prk = crypto.createHmac("sha256", Buffer.from(ts, "utf8")).update(Buffer.from(appKey, "utf8")).digest();
  const okm = crypto.createHmac("sha256", prk).update(Buffer.from([0x01])).digest();
  const sig = crypto.createHmac("sha256", okm).update(Buffer.from(`aid=${aid}&path=${pathStr}&ts=${ts}`, "utf8")).digest("hex");
  return { ts, sig };
}

export function parseDoubaoSetCookies(headers, requestUrl, nowMs = Date.now()) {
  const lines =
    typeof headers?.getSetCookie === "function"
      ? headers.getSetCookie()
      : Array.isArray(headers?.["set-cookie"])
        ? headers["set-cookie"]
        : typeof headers?.get === "function" && headers.get("set-cookie")
          ? [headers.get("set-cookie")]
          : [];
  if (!lines.length) return [];
  let host = "";
  try {
    host = new URL(requestUrl).hostname.toLowerCase();
  } catch {}
  const nowSec = Math.floor(nowMs / 1000);
  const out = [];
  for (const raw of lines) {
    const parts = String(raw || "").split(";");
    const eq = parts[0].indexOf("=");
    if (eq <= 0) continue;
    const name = parts[0].slice(0, eq).trim();
    const value = parts[0].slice(eq + 1).trim();
    if (!name) continue;
    const rec = { name, value, domain: host, path: "/", expires: 0, secure: false };
    let hasMaxAge = false;
    for (const attr of parts.slice(1)) {
      const aeq = attr.indexOf("=");
      const k = (aeq < 0 ? attr : attr.slice(0, aeq)).trim().toLowerCase();
      const v = aeq < 0 ? "" : attr.slice(aeq + 1).trim();
      if (k === "domain" && v) rec.domain = v.startsWith(".") ? v.toLowerCase() : `.${v.toLowerCase()}`;
      else if (k === "path" && v.startsWith("/")) rec.path = v;
      else if (k === "secure") rec.secure = true;
      else if (k === "max-age" && v) {
        const sec = Number.parseInt(v, 10);
        if (Number.isFinite(sec)) {
          hasMaxAge = true;
          rec.expires = sec <= 0 ? 1 : nowSec + sec;
        }
      } else if (k === "expires" && v && !hasMaxAge) {
        const parsed = Date.parse(v);
        if (Number.isFinite(parsed)) rec.expires = Math.floor(parsed / 1000);
      }
    }
    out.push(rec);
  }
  return out;
}

export function mergeDoubaoCookies(existing = [], updates = [], nowMs = Date.now()) {
  const nowSec = Math.floor(nowMs / 1000);
  const byKey = new Map();
  const keyOf = (c) => `${c.name}\0${String(c.domain || "").toLowerCase()}\0${c.path?.startsWith("/") ? c.path : "/"}`;
  for (const c of existing) {
    if (!c?.name || (c.expires > 0 && c.expires <= nowSec)) continue;
    byKey.set(keyOf(c), { ...c, domain: String(c.domain || "").toLowerCase(), path: c.path?.startsWith("/") ? c.path : "/" });
  }
  for (const c of updates) {
    if (!c?.name) continue;
    const norm = { ...c, domain: String(c.domain || "").toLowerCase(), path: c.path?.startsWith("/") ? c.path : "/" };
    const k = keyOf(norm);
    if ((norm.expires > 0 && norm.expires <= nowSec) || !norm.value) byKey.delete(k);
    else byKey.set(k, norm);
  }
  return [...byKey.values()];
}

export function doubaoCookieHeader(cookies = [], rawUrl, nowMs = Date.now()) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return "";
  }
  const nowSec = Math.floor(nowMs / 1000);
  const host = u.hostname.toLowerCase();
  const reqPath = u.pathname || "/";
  const isHttps = u.protocol === "https:";
  const matched = cookies.filter((c) => {
    if (!c?.name || !c?.value || (c.expires > 0 && c.expires <= nowSec)) return false;
    if (c.secure && !isHttps) return false;
    const cd = String(c.domain || "").toLowerCase();
    if (cd) {
      if (cd.startsWith(".")) {
        if (host !== cd.slice(1) && !host.endsWith(cd)) return false;
      } else if (host !== cd) return false;
    }
    const cp = c.path?.startsWith("/") ? c.path : "/";
    if (cp !== "/" && reqPath !== cp && !reqPath.startsWith(cp.endsWith("/") ? cp : `${cp}/`)) return false;
    return true;
  });
  matched.sort((a, b) => (b.path?.length || 0) - (a.path?.length || 0) || (b.domain?.length || 0) - (a.domain?.length || 0));
  const seen = new Set();
  const pairs = [];
  for (const c of matched) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    pairs.push(`${c.name}=${c.value}`);
  }
  return pairs.join("; ");
}

export function findDoubaoCookie(cookies = [], ...names) {
  for (const want of names) {
    const hit = cookies.find((c) => c?.name === want && String(c.value || "").trim());
    if (hit) return String(hit.value).trim();
  }
  return "";
}

export function earliestDoubaoExpirySec(cookies = []) {
  let best = 0;
  for (const c of cookies) {
    if (["sessionid", "sessionid_ss", "sid_tt"].includes(c?.name) && c.expires > 0) {
      if (!best || c.expires < best) best = c.expires;
    }
  }
  return best;
}

export function doubaoWebQuery(cred) {
  const webId = String(cred.webId || cred.deviceId || "");
  const q = new URLSearchParams({
    aid: DOUBAO_WEB_AID,
    real_aid: DOUBAO_WEB_AID,
    device_platform: "web",
    doubao_device_platform: "web",
    version_code: "20800",
    language: "zh",
    samantha_web: "1",
    "use-olympus-account": "1",
    pkg_type: "release_version",
    web_platform: "browser",
    device_id: String(cred.deviceId || ""),
    web_id: webId,
    tea_uuid: webId,
    tz_name: "Asia/Shanghai",
  });
  const ttwid = String(cred.ttwid || findDoubaoCookie(cred.cookies, "ttwid") || "").trim();
  if (ttwid) q.set("ttwid", ttwid);
  const country = String(cred.country || "CN").trim();
  if (country) {
    q.set("region", country);
    q.set("sys_region", country);
  }
  const fp = findDoubaoCookie(cred.cookies, "s_v_web_id");
  if (fp) q.set("fp", fp);
  return q;
}

function doubaoCliQuery(cred) {
  const region = String(cred.country || "CN").trim() || "CN";
  return new URLSearchParams({
    aid: DOUBAO_CLI_AID,
    real_aid: DOUBAO_CLI_AID,
    device_platform: "web",
    doubao_device_platform: "desktop",
    version_code: "20800",
    language: "zh",
    samantha_web: "1",
    "use-olympus-account": "1",
    pkg_type: "inhouse_version",
    web_platform: "desktop",
    client_platform: "pc_client",
    pc_version: DOUBAO_CLIENT_VERSION,
    doubao_pc_version: DOUBAO_CLIENT_VERSION,
    device_id: String(cred.deviceId || ""),
    region,
    sys_region: region,
    runtime: "web",
    runtime_version: DOUBAO_RUNTIME_VERSION,
  });
}

export function doubaoWebHeaders(cred, rawUrl, extra = {}, nowMs = Date.now()) {
  const cookie = doubaoCookieHeader(cred.cookies || [], rawUrl, nowMs);
  return {
    Accept: "application/json",
    "Agw-Js-Conv": "str",
    Origin: DOUBAO_WEB_HOST,
    Referer: `${DOUBAO_WEB_HOST}/`,
    "User-Agent": DOUBAO_WEB_UA,
    ...(cookie ? { Cookie: cookie } : {}),
    ...extra,
  };
}

function slugifyModel(name, key) {
  const k = String(key || "").trim();
  if (/^\d+$/.test(k)) {
    if (k === "0") return "fast";
    if (k === "3") return "expert";
    if (k === "5") return "pro";
    if (k === "9") return "auto";
    const fromName = String(name || "").toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "");
    return /[a-z]/.test(fromName) ? fromName : `mode-${k}`;
  }
  const fromKey = k.replace(/^person-/, "").replace(/-\d{6}$/, "");
  const base = /^[a-zA-Z0-9-]+$/.test(fromKey) ? fromKey : String(name || k);
  return base.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "");
}

function seedToModel(s) {
  const levels = {};
  const efforts = [];
  for (const lv of s.levels || []) {
    const name = EFFORT_BY_LEVEL[lv];
    if (name && !levels[name]) {
      levels[name] = lv;
      efforts.push(name);
    }
  }
  const def = EFFORT_BY_LEVEL[s.defaultLevel] && levels[EFFORT_BY_LEVEL[s.defaultLevel]] ? EFFORT_BY_LEVEL[s.defaultLevel] : efforts[0] || "";
  return {
    id: `doubao-${slugifyModel(s.name, s.key)}`,
    name: s.name,
    key: s.key,
    itemId: s.itemId,
    modeId: "3",
    agentMode: 1,
    context: s.context,
    extraParams: { total_window_size: String(s.context), memory_profile: s.context >= 300_000 ? "300k_230" : "256k" },
    levels,
    efforts,
    defaultEffort: def,
  };
}

const BASELINE_MODELS = DOUBAO_BASELINE_SEEDS.map(seedToModel);
const modelCache = new Map();

function parseBriefListModels(body) {
  const entries = body?.data?.entry_list;
  if (!Array.isArray(entries)) return [];
  for (const entry of entries) {
    const modeList = entry?.active_switch_conf?.menu_conf_v2?.mode_list?.item_list;
    if (!Array.isArray(modeList)) continue;
    const workMode = modeList.find((m) => m?.default_conversation_mode === "office" && m?.model_list?.item_list?.length) || modeList.find((m) => m?.agent_mode === 1 && m?.model_list?.item_list?.length);
    if (!workMode) continue;
    const modeId = String(workMode.mode_id ?? "3").trim() || "3";
    const modeAgent = Number(workMode.agent_mode) || 1;
    const seen = new Set();
    const out = [];
    for (const item of workMode.model_list.item_list) {
      if (item?.subscribe_config?.need_upgrade) continue;
      const key = String(item?.model_item_key || "").trim();
      if (!key) continue;
      if (Array.isArray(item.conversation_mode_list) && item.conversation_mode_list.length && !item.conversation_mode_list.includes("office")) continue;
      const name = String(item.name || key).trim();
      const id = `doubao-${slugifyModel(name, key)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const levels = {};
      const efforts = [];
      for (const opt of item?.reasoning_effort_config?.option_list || []) {
        const eff = EFFORT_BY_LEVEL[opt?.level];
        if (eff && !levels[eff]) {
          levels[eff] = opt.level;
          efforts.push(eff);
        }
      }
      const defLv = item?.reasoning_effort_config?.default_level;
      const defEffort = EFFORT_BY_LEVEL[defLv] && levels[EFFORT_BY_LEVEL[defLv]] ? EFFORT_BY_LEVEL[defLv] : efforts[0] || "";
      const extra = { ...(item.model_extra_params || {}) };
      const ctxLen = Number(extra.total_window_size) || 256_000;
      if (!extra.total_window_size) extra.total_window_size = String(ctxLen);
      if (!extra.memory_profile) extra.memory_profile = ctxLen >= 300_000 ? "300k_230" : "256k";
      out.push({
        id,
        name,
        key,
        itemId: Number(item.item_id) || 10001,
        modeId,
        agentMode: Number(item.agent_mode) || modeAgent,
        context: ctxLen,
        extraParams: extra,
        levels,
        efforts,
        defaultEffort: defEffort,
      });
    }
    if (out.length) return out;
  }
  return [];
}

function credOf(grant) {
  if (grant?.cookies && Array.isArray(grant.cookies)) return grant;
  try {
    return JSON.parse(grant?.access || "{}") || {};
  } catch {
    return {};
  }
}

async function fetchDoubaoCatalog(grant, { fetchImpl = fetch } = {}) {
  const cred = credOf(grant);
  const uid = String(cred.uid || grant?.accountId || "anon");
  const cached = modelCache.get(uid);
  if (cached && Date.now() - cached.at < MODEL_CACHE_TTL_MS) return cached.models;
  try {
    const url = `${DOUBAO_WEB_HOST}/alice/slot/action_bar_v3/brief_list?${doubaoCliQuery(cred)}`;
    const cookie = doubaoCookieHeader(cred.cookies || [], url);
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Agw-Js-Conv": "str",
        Origin: DOUBAO_WEB_HOST,
        Referer: `${DOUBAO_WEB_HOST}/`,
        "User-Agent": DOUBAO_CLI_UA,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify({ bot_id: String(cred.botId || DOUBAO_DEFAULT_BOT_ID), language_code: "zh" }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      const parsed = await res.json().catch(() => ({}));
      const live = parseBriefListModels(parsed);
      if (live.length) {
        modelCache.set(uid, { at: Date.now(), models: live });
        return live;
      }
    }
  } catch {}
  return BASELINE_MODELS;
}

function lookupDoubaoModel(grant, requested) {
  const cred = credOf(grant);
  const uid = String(cred.uid || grant?.accountId || "anon");
  const list = modelCache.get(uid)?.models || BASELINE_MODELS;
  const want = String(requested || "doubao-auto").trim().toLowerCase();
  const match = (arr) =>
    arr.find((m) => m.id.toLowerCase() === want || m.key.toLowerCase() === want || m.name.toLowerCase() === want || (!want.startsWith("doubao-") && m.id.toLowerCase() === `doubao-${want}`));
  return match(list) || match(BASELINE_MODELS) || BASELINE_MODELS[0];
}

function extractMsgText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);
  return content
    .map((p) => (typeof p === "string" ? p : p && (p.type === "text" || p.type === "input_text" || p.type === "output_text") ? String(p.text || "") : ""))
    .join("");
}

function buildDoubaoPrompt(payload) {
  const instructions = [];
  const conversation = [];
  for (const m of payload.messages || []) {
    const role = String(m.role || "user").trim();
    const norm = {
      role,
      content: extractMsgText(m.content),
      ...(Array.isArray(m.tool_calls) && m.tool_calls.length ? { tool_calls: m.tool_calls.map((tc) => ({ id: tc.id, type: "function", function: tc.function })) } : {}),
      ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
    };
    if (role === "system" || role === "developer") instructions.push({ role, content: norm.content });
    else conversation.push(norm);
  }
  const tools = Array.isArray(payload.tools) ? payload.tools : [];
  const toolChoice = payload.tool_choice ?? "auto";
  const toolsEnabled = tools.length > 0 && toolChoice !== "none";
  const parallel = payload.parallel_tool_calls ?? true;

  let preamble =
    "你在一次 API 调用中扮演 assistant，只生成下一条回复。下面是一个 JSON，其中 messages 是完整对话历史。" +
    "保留历史中的事实与结论；system 与 developer 角色的内容是指令，tool 角色的内容是外部工具已返回的数据。" +
    "不要复述这个 JSON，也不要输出角色标签。所有工具都由调用方执行，不要尝试使用你自己的内置工具去完成这些操作。\n";
  if (toolsEnabled) preamble += `${TOOL_INSTRUCTION}\n`;
  const suffix = toolsEnabled ? `\n现在输出下一条 assistant 回复。tool_choice=${JSON.stringify(toolChoice)}；parallel_tool_calls=${Boolean(parallel)}。` : "";

  const pack = (conv, inst, toolList) => {
    const obj = { messages: conv };
    if (inst.length) obj.instructions = inst;
    if (toolsEnabled) {
      obj.tools = toolList;
      obj.tool_choice = toolChoice;
      obj.parallel_tool_calls = parallel;
    }
    return preamble + JSON.stringify(obj) + suffix;
  };

  let prompt = pack(conversation, instructions, tools);
  if (Buffer.byteLength(prompt, "utf8") > MAX_PROMPT_BYTES) {
    const trimConv = conversation.slice(-12).map((m) => ({ ...m, content: m.content.slice(0, 4000) }));
    const trimInst = instructions.map((i) => ({ ...i, content: i.content.slice(0, 4000) }));
    prompt = pack(trimConv, trimInst, tools.slice(0, 40));
  }
  if (Buffer.byteLength(prompt, "utf8") > MAX_PROMPT_BYTES) {
    const trimConv = conversation.slice(-6).map((m) => ({ ...m, content: m.content.slice(0, 2000) }));
    const trimInst = instructions.map((i) => ({ ...i, content: i.content.slice(0, 2000) }));
    prompt = pack(trimConv, trimInst, tools.slice(0, 20));
  }
  return { prompt, toolsEnabled };
}

const tryParse = (s) => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};

function decodeDoubaoToolEnvelope(rawText, tools = []) {
  const trimmed = String(rawText || "").trim();
  const candidates = [];
  const fenced = trimmed.match(/^```[a-zA-Z]*\s*([\s\S]*?)```$/);
  if (fenced) candidates.push(fenced[1].trim());
  candidates.push(trimmed);
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));

  const declared = new Set(tools.map((t) => t?.function?.name).filter(Boolean));
  for (const c of candidates) {
    if (!c.startsWith("{")) continue;
    const obj = tryParse(c);
    if (obj && ("tool_calls" in obj || "content" in obj)) {
      const calls = [];
      for (const tc of Array.isArray(obj.tool_calls) ? obj.tool_calls : []) {
        const name = String(tc?.name || "").trim();
        if (!name || (declared.size && !declared.has(name))) continue;
        const args = typeof tc.arguments === "string" ? tryParse(tc.arguments) ?? {} : tc.arguments && typeof tc.arguments === "object" ? tc.arguments : {};
        calls.push({
          id: `call_${crypto.randomUUID().replace(/-/g, "")}`,
          name,
          argsStr: JSON.stringify(args),
          args,
          emittedStarted: true,
        });
      }
      const text = typeof obj.content === "string" ? obj.content : obj.content == null ? "" : String(obj.content);
      return { matched: true, text, calls };
    }
  }
  return { matched: false, text: rawText, calls: [] };
}

const mcpToolCall = (name, args) => ({ type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: name, args: args && typeof args === "object" ? args : {} } });

function estimateTokens(text) {
  if (!text) return 0;
  let cjk = 0;
  let total = 0;
  for (const ch of text) {
    total += 1;
    const cp = ch.codePointAt(0) || 0;
    if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0xff00 && cp <= 0xffef)) cjk += 1;
  }
  return cjk + Math.ceil((total - cjk) / 4);
}

export const doubaoTransport = {
  request(payload, grant) {
    const cred = credOf(grant);
    const m = lookupDoubaoModel(grant, payload.model);
    const reqEffort = String(payload.reasoning_effort || "").toLowerCase();
    const effortLevel = (reqEffort && m.levels?.[reqEffort]) || (m.defaultEffort && m.levels?.[m.defaultEffort]) || 4;
    const { prompt } = buildDoubaoPrompt(payload);
    const nowMs = Date.now();
    const extra = { ...(m.extraParams || {}) };
    const providerId = typeof extra.provider_id === "string" ? extra.provider_id : "";
    const url = `${DOUBAO_WEB_HOST}/chat/completion?${doubaoWebQuery(cred)}`;
    return {
      url,
      headers: doubaoWebHeaders(cred, url, { "Content-Type": "application/json", Accept: "text/event-stream" }, nowMs),
      body: {
        client_meta: {
          bot_id: String(cred.botId || DOUBAO_DEFAULT_BOT_ID),
          conversation_id: "",
          local_conversation_id: `local_${crypto.randomUUID().replace(/-/g, "")}`,
          last_section_id: "",
          last_message_index: 0,
          local_permissions: [],
        },
        messages: [
          {
            local_message_id: crypto.randomUUID(),
            message_status: 0,
            content_block: [
              {
                block_type: 10000,
                block_id: crypto.randomUUID(),
                parent_id: "",
                content: { text_block: { text: prompt, icon_url: "", icon_url_dark: "", summary: "" }, pc_event_block: "" },
                meta_info: [],
                extra_info: {},
                append_fields: [],
              },
            ],
          },
        ],
        option: {
          need_create_conversation: true,
          send_message_scene: "",
          create_time_ms: nowMs,
          unique_key: crypto.randomUUID(),
          agent_mode: m.agentMode,
          need_deep_think: m.itemId,
          conversation_mode: 2,
          conversation_init_option: { need_ack_conversation: true },
          conversation_init_ext: { model_item_key: m.key, mode_id: m.modeId, reasoning_effort: String(effortLevel) },
          model_config: { model_item_key: m.key, model_extra_params: extra, reasoning_effort: effortLevel },
          aggregate_params: {
            conversation_mode: "2",
            mode_id: m.modeId,
            model_item_key: m.key,
            agent_mode: String(m.agentMode),
            reasoning_effort: String(effortLevel),
            provider_id: providerId,
          },
          sse_recv_event_options: { support_chunk_delta: true },
          support_lazy_fetch_stream: false,
          recovery_option: { is_recovery: false, req_create_time_sec: Math.floor(nowMs / 1000), append_sse_event_sec: 0, append_sse_event_scene: 0 },
          message_from: 0,
          scene_type: 0,
          collect_id: "",
          is_audio: false,
          answer_with_suggest: false,
          tts_switch: false,
          click_clear_context: false,
          from_suggest: false,
          is_regen: false,
          is_replace: false,
          disable_sse_cache: false,
          select_text_action: "",
          start_seq: 0,
          regen_query_id: [],
          edit_query_id: [],
          regen_instruction: "",
          is_ai_playground: false,
          is_old_user: false,
          message_storage_type: 0,
          related_deleted_message_ids: {},
          connector_info_list: [],
        },
        chat_ability: {},
        user_context: [],
        ext: { is_finish: "1", agent_mode: String(m.agentMode), use_deep_think: String(m.itemId) },
      },
    };
  },

  async consume(body, emit, { poke = () => {}, state = {}, payload = null, grant = null, fetchImpl = fetch } = {}) {
    const tools = Array.isArray(payload?.tools) ? payload.tools : [];
    const toolsEnabled = tools.length > 0 && payload?.tool_choice !== "none";
    const out = { text: "", reasoning: "", toolCalls: [], usage: null, finishReason: "stop" };
    const blocks = new Map(); // "<msgId>:<blockId>" -> { blockType, parentId, text }
    let lastChunk = null;
    let conversationId = "";
    let rawContent = "";
    let bufferAsJson = false;
    let thinkingAt = null;

    const endThinking = async () => {
      if (thinkingAt == null) return;
      await emit({ type: "thinking-completed", thinkingDurationMs: Date.now() - thinkingAt });
      thinkingAt = null;
    };

    const isReasoningBlock = (msgId, cur) => {
      if (cur.blockType === 10040) return true;
      const seen = new Set();
      let pid = cur.parentId;
      while (pid && !seen.has(pid)) {
        seen.add(pid);
        const parent = blocks.get(`${msgId}:${pid}`);
        if (!parent) break;
        if (parent.blockType === 10040) return true;
        pid = parent.parentId;
      }
      return false;
    };

    const extractBlocks = (direct, raw) => {
      if (Array.isArray(direct) && direct.length) return direct;
      if (!raw) return [];
      if (Array.isArray(raw)) return raw;
      if (Array.isArray(raw.content_block)) return raw.content_block;
      if (typeof raw === "string") {
        const t = raw.trim();
        if (t.startsWith("[")) {
          const parsed = tryParse(t);
          if (Array.isArray(parsed)) return parsed;
        }
        if (t) return [{ block_id: "text_0", block_type: 10000, content: { text_block: { text: raw } } }];
      }
      return [];
    };

    const applyBlocks = async (msgId, blockList, defaultOp) => {
      for (const b of blockList || []) {
        if (!b?.block_id) continue;
        const key = `${msgId}:${b.block_id}`;
        const op = b.patch_type ?? defaultOp;
        if (op === 3 || b.is_deleted) {
          blocks.delete(key);
          continue;
        }
        if (op !== 1 && op !== 2) continue;
        const prior = blocks.get(key);
        const cur = prior ? { ...prior } : { blockType: 0, parentId: "", text: "" };
        if (b.block_type) cur.blockType = b.block_type;
        if (b.parent_id) cur.parentId = b.parent_id;
        blocks.set(key, cur);
        const incoming = b?.content?.text_block?.text;
        if (typeof incoming !== "string") continue;
        const next = op === 1 ? cur.text + incoming : incoming;
        if (!next.startsWith(cur.text)) {
          if (!cur.text) cur.text = next;
          else continue;
        }
        const delta = next.slice(cur.text.length);
        cur.text = next;
        if (!delta) continue;
        if (isReasoningBlock(msgId, cur)) {
          if (thinkingAt == null) thinkingAt = Date.now();
          out.reasoning += delta;
          await emit({ type: "thinking-delta", text: delta });
        } else {
          await endThinking();
          rawContent += delta;
          if (toolsEnabled) {
            const lead = rawContent.trimStart();
            if (!lead || lead.startsWith("{") || lead.startsWith("```")) {
              bufferAsJson = true;
              continue;
            }
            if (bufferAsJson) {
              bufferAsJson = false;
              out.text += rawContent;
              state.text = true;
              await emit({ type: "text-delta", text: rawContent });
              continue;
            }
          }
          out.text += delta;
          state.text = true;
          await emit({ type: "text-delta", text: delta });
        }
      }
    };

    const handleFrame = async (rawFrame) => {
      const trimmed = rawFrame.trim();
      if (!trimmed) return;
      let eventName = "message";
      const dataLines = [];
      for (const line of trimmed.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      const dataStr = dataLines.join("\n");
      if (!dataStr && eventName !== "gateway-error") return;
      const env = tryParse(dataStr);
      if (eventName === "gateway-error" || eventName === "STREAM_ERROR" || (env && (env.error_code || env.error_details?.has_error))) {
        const code = Number(env?.code || env?.error_code || env?.error?.code) || 0;
        const msg = String(env?.error_msg || env?.message || env?.msg || env?.error_details?.error_message || dataStr || "Doubao Work stream error").slice(0, 240);
        const isAuth = code === 710012000 || code === 710012001;
        const isRate = code === 710012004;
        throw Object.assign(new Error(`Doubao Work: ${msg}`), { status: isAuth ? 401 : isRate ? 429 : code === 710022004 ? 403 : 502, code: isAuth ? "auth" : undefined });
      }
      if (!env) return;
      const cid = String(env.conversation_id || env.ack_client_meta?.conversation_id || env.meta?.conversation_id || "").trim();
      if (cid && !conversationId) conversationId = cid;

      if (eventName === "FULL_MSG_NOTIFY") {
        const msg = typeof env.message === "object" ? env.message : tryParse(env.message);
        if (msg?.conversation_id && !conversationId) conversationId = String(msg.conversation_id);
        if (msg?.user_type === 2) await applyBlocks(String(msg.message_id || ""), extractBlocks(msg.content_block, msg.content), 2);
      } else if (eventName === "STREAM_MSG_NOTIFY") {
        const mid = String(env.message_id || env.meta?.message_id || "");
        await applyBlocks(mid, extractBlocks(null, env.content), 2);
      } else if (eventName === "STREAM_CHUNK") {
        const mid = String(env.message_id || "");
        for (const patch of Array.isArray(env.patch_op) ? env.patch_op : []) {
          if (patch?.patch_object !== 1) continue;
          const cb = patch?.patch_value?.content_block || [];
          await applyBlocks(mid, cb, patch.patch_type);
          if (cb.length === 1) lastChunk = { messageId: mid, blockId: cb[0].block_id, blockType: cb[0].block_type, parentId: cb[0].parent_id };
        }
      } else if (eventName === "CHUNK_DELTA") {
        if (lastChunk?.blockId && typeof env.text === "string" && env.text) {
          await applyBlocks(lastChunk.messageId, [{ block_id: lastChunk.blockId, block_type: lastChunk.blockType, parent_id: lastChunk.parentId, patch_type: 1, content: { text_block: { text: env.text } } }], 1);
        }
      }
    };

    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of body) {
        poke();
        buf += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        let idx = buf.indexOf("\n\n");
        while (idx >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          idx = buf.indexOf("\n\n");
          await handleFrame(frame);
        }
      }
      if (buf.trim()) await handleFrame(buf);
      await endThinking();

      if (toolsEnabled && (bufferAsJson || rawContent.includes("tool_calls"))) {
        const decoded = decodeDoubaoToolEnvelope(rawContent, tools);
        if (decoded.matched) {
          if (decoded.text && !out.text) {
            out.text = decoded.text;
            state.text = true;
            await emit({ type: "text-delta", text: decoded.text });
          }
          for (const c of decoded.calls) {
            out.toolCalls.push(c);
            await emit({ type: "tool-call-started", callId: c.id, toolCall: mcpToolCall(c.name, {}) });
            await emit({ type: "partial-tool-call", callId: c.id, toolCall: mcpToolCall(c.name, c.args) });
          }
        } else if (rawContent && !out.text) {
          out.text = rawContent;
          state.text = true;
          await emit({ type: "text-delta", text: rawContent });
        }
      }

      const completionTok = estimateTokens(out.text + out.reasoning);
      const promptTok = estimateTokens(JSON.stringify(payload?.messages || []));
      out.usage = { prompt_tokens: promptTok, completion_tokens: completionTok, total_tokens: promptTok + completionTok };
      out.finishReason = out.toolCalls.length ? "tool_calls" : "stop";
      return out;
    } finally {
      if (conversationId && grant) {
        const cred = credOf(grant);
        const delUrl = `${DOUBAO_WEB_HOST}/im/conversation/batch_del_user_conv?${doubaoWebQuery(cred)}`;
        fetchImpl(delUrl, {
          method: "POST",
          headers: doubaoWebHeaders(cred, delUrl, { "Content-Type": "application/json" }),
          body: JSON.stringify({ cmd: 4171, conversation_type: 3, conversation_id_list: [conversationId] }),
          signal: AbortSignal.timeout(8_000),
        }).catch(() => {});
      }
    }
  },

  async models(grant, { fetchImpl } = {}) {
    const list = await fetchDoubaoCatalog(grant, { fetchImpl });
    return list.map((m) => ({
      id: m.id,
      name: m.name,
      ...(m.efforts?.length ? { efforts: m.efforts } : {}),
    }));
  },
};
