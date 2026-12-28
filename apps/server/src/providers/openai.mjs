import { createHash, randomUUID } from "node:crypto";
import { goUsageFetch, parseGoUsage } from "../opencode-usage.mjs";
import fs from "node:fs";
import path from "node:path";
import { modelContextWindow } from "../model-window.mjs";
import { parseSyntheticQuota, syntheticQuotaFetch } from "../synthetic-usage.mjs";
import { PROVIDER_OPENAI, SECURITY_ISOLATED, SECURITY_TRUSTED } from "./ids.mjs";
import { maskText } from "../redact.mjs";
import { stripProductSignature } from "../identity.mjs";
import { resetFromText } from "../plan-fallback.mjs";
import { SIGNATURE_RE } from "../persona.mjs";
import { planModeRefusal } from "./plan-mode-guard.mjs";
import { PLAN_TRANSPORTS } from "./plan-transports.mjs";
import { createAdaptiveLimiter, sleepAbortable } from "./adaptive-limiter.mjs";
import { sortedToolEntries } from "../tool-order.mjs";
import { estimateFamily, estimateTextTokens } from "../token-estimate.mjs";
import { buildCheckpoint } from "../checkpoint.mjs";
import { laneEffort } from "../work-lanes.mjs";
import { createEgressFetch } from "../account-egress.mjs";
import { AGY_ACCESS_BLOCKED, AGY_VERIFY_TEXT } from "../engine-state.mjs";
import { tr } from "../i18n.mjs";

export { PROVIDER_OPENAI };

// OpenAI-compatible chat-completions provider (any /v1 endpoint: OpenAI, LiteLLM, vLLM…).
// Same agent contract as cursor.mjs/claude.mjs: create/resume return an agent whose send()
// emits Cursor-shaped InteractionUpdates through onDelta and settles a run promise.

// Not a ration (owner 2026-09-25: a cap hides the real problem — fix the cause): a model that
// needs 300 tool rounds in one send is in a loop, and the run fails loudly so it gets looked at.
// A model stuck in a degenerate loop repeats one sentence for hundreds of thousands of tokens (Gemini 4
// Hydrogen, 2026-12-18: 1.3M characters). Checked every ~1000 new characters: the last 80 characters
// turning up 12+ times inside the last 8000 means the stream is cut.
export function isTextRepeatLoop(text) {
  if (!text || text.length < 3000) return false;
  const window = text.slice(-8000);
  const probe = text.slice(-80);
  let count = 0;
  for (let at = window.indexOf(probe); at >= 0; at = window.indexOf(probe, at + probe.length)) count += 1;
  return count >= 12;
}
const RUNAWAY_ROUNDS = Math.max(2, Number(process.env.GRIFFIN_OPENAI_MAX_ROUNDS) || 300);

// Context management (dsh compaction-seam pattern, adapted): sessions grow without bound and one
// long working chat crossed the endpoint's 1,048,576-token cap on 2026-09-27 — every later run in
// that chat then failed with the same "maximum context length" error. Two triggers now: proactive
// compaction at a pressure threshold, and an aggressive compact-and-retry when the endpoint still
// reports overflow. The session file keeps the compacted form only; the events table already holds
// the lossless transcript.
const COMPACT_AT_TOKENS = Math.max(10_000, Number(process.env.GRIFFIN_OPENAI_COMPACT_AT) || 600_000);
const COMPACT_KEEP_RECENT = Math.max(4, Number(process.env.GRIFFIN_OPENAI_KEEP_RECENT) || 12);
const TOOL_MAX_CHARS = Math.max(2_000, Number(process.env.GRIFFIN_OPENAI_TOOL_MAX) || 20_000);
const CONTEXT_OVERFLOW =
  /maximum context length|context_length_exceeded|reduce the length of the messages|prompt is too long|too many tokens/i;

// Stuck detection (OpenHands/Gemini-CLI pattern): identical tool rounds in a row mean a loop.
// First offence gets an in-band nudge the model must answer; repeating after it fails loudly.
const STUCK_AFTER = Math.max(2, Number(process.env.GRIFFIN_OPENAI_STUCK_AFTER) || 3);
// i18n-ignore-start: nudges for the model
const STUCK_NUDGE =
  "[تذکر سیستمی] همین فراخوانی ابزار را با آرگومان‌های یکسان چند بار پشت‌سرهم زدی و نتیجه همان بود. " +
  "از حلقه خارج شو: یا نتیجه را بپذیر و کار را ادامه بده، یا روش دیگری امتحان کن. همان فراخوانی را دوباره تکرار نکن.";
const PLAN_TOOL_PREFIX = "griffin__";
const NEAR_STUCK_NUDGE =
  "[تذکر سیستمی] چند دور پشت‌سرهم همان ابزار را با آرگومان‌های تقریباً یکسان (فقط زمان یا شماره عوض شده) صدا زدی. " +
  "این حلقه پیشرفتی نمی‌سازد: نتیجهٔ فعلی را جمع‌بندی کن و جواب بده، یا روش دیگری امتحان کن. اگر باید بعداً دوباره سر بزنی، از یادآور استفاده کن نه از تکرار.";

// Pace detection: a long streak of one-short-terminal-command rounds, or many tool rounds with no
// text for the owner, means the run is crawling and looks silent. One in-band nudge each per send.
const SMALL_CMD_AFTER = Math.max(3, Number(process.env.GRIFFIN_OPENAI_SMALL_CMD_AFTER) || 6);
const SILENT_AFTER = Math.max(4, Number(process.env.GRIFFIN_OPENAI_SILENT_AFTER) || 10);
const SMALL_CMD_NUDGE =
  "[تذکر سیستمی] چند فراخوانی پشت‌سرهمِ debug_exec با یک دستور کوچک زدی. از این بعد در هر فراخوانی یک اسکریپت کامل بده: " +
  "همهٔ دستورهای آن مرحله پشت‌هم، با echo برای جداکردن بخش‌ها؛ دستورِ تکی در هر دور ممنوع است — زمان اونر تلف می‌شود.";
const SILENT_NUDGE =
  "[تذکر سیستمی] بیش از ده فراخوانی ابزار بدون هیچ متنی گذشته است. همین حالا یک خط پیشرفت کوتاه فارسی برای اونر بنویس " +
  "(تا اینجا چه پیدا شد، بعدش چه می‌کنی)، بعد کار را ادامه بده.";
// i18n-ignore-end

// A round is "small-terminal" when it is exactly one debug_exec carrying a single short command —
// no newlines, no chaining. That is the breadcrumb pattern the nudge is there to break.
// Tool-result clearing (Anthropic "context editing", the lightest compaction): once a session
// passes CLEAR_AT tokens, tool results older than the last CLEAR_KEEP are replaced by a short stub
// (head preview + "re-run if needed"). Lossless where it matters — the events table keeps every
// result — and done in batches of at least CLEAR_MIN so the cached prompt prefix breaks rarely.
// 2026-10-08 evidence: 7d of glm-5.3-flash = 7,039 rounds at ~50k prompt tokens each, peaks 222k,
// almost all of it stale tool output re-read every round.
const CLEAR_AT_TOKENS = Math.max(20_000, Number(process.env.GRIFFIN_OPENAI_CLEAR_AT) || 80_000);
const CLEAR_KEEP = Math.max(2, Number(process.env.GRIFFIN_OPENAI_CLEAR_KEEP) || 8);
const CLEAR_MIN = 6;
const CLEARED_MARK = "[نتیجهٔ قدیمی ابزار"; // i18n-ignore: marker for the model

// Error streak (Fowler's "sensor whose message says how to self-correct"): consecutive failing
// tool calls with different args slip past the identical-round stuck detector — the model keeps
// guessing paths/domains. One in-band nudge per send.
const ERROR_STREAK = Math.max(2, Number(process.env.GRIFFIN_OPENAI_ERROR_STREAK) || 3);
// i18n-ignore-start: nudges for the model
const ERROR_NUDGE =
  "[تذکر سیستمی] چند فراخوانی پشت‌سرهم خطا داد. حدس نزن و همان را با تغییر جزئی تکرار نکن: پیام خطا و hint آن را بخوان؛ " +
  "اگر مسیر واقعاً بسته است (دسترسی/سرویس پایین)، همان را مانعِ کار گزارش کن، وگرنه با ابزار درست مقدار واقعی را پیدا کن (مسیر، دامنه، نام).";

// Premature stop (the "every 'continue' is a harness failure" rule): a final answer that promises
// work («چک می‌کنم، خبر می‌دم») while no delegated subtask is running ends the run with nobody left
// to wake it — 2026-10-08 evidence: dozens of runs ended exactly so. One continuation per send.
const PROMISE_TAIL =
  // The Persian verb must close its sentence: «وقتی لاگ را نگاه می‌کنم می‌بینم که …» describes, it promises nothing.
  /(?:(?:(?:چک|بررسی|نگاه|پیدا|درست|اجرا|امتحان|تست|اعمال|اضافه|تکمیل|ادامه|جمع‌?\s?بندی)\s*(?:رو\s*|را\s*)?(?:می[‌\s]?)(?:کنم|کنیم|دم|دهم|زنم|گیرم|گیریم)|(?:خبر|اطلاع|گزارش|نتیجه\S*)\s*(?:را\s*|رو\s*)?(?:می[‌\s]?)(?:دم|دهم|گم|گویم))(?=\s*(?:[.!،؛:؟?\n)]|$|و\s))|\blet me\b(?!\s+(?:know|hear))|\bI(?:'ll| will) (?:now )?(?:check|look|run|fix|try|verify|report))/i;
const CONTINUE_NUDGE =
  "[تذکر سیستمی] پیام آخرت قول کاری را داد که هنوز انجام نشده، و هیچ زیرکاری هم در جریان نیست — بعد از این پیام کسی بیدارت نمی‌کند. " +
  "همین حالا همان کار را با ابزار انجام بده و جواب نهایی را بنویس؛ اگر واقعاً نمی‌شود، مانع را دقیق بگو.";
const EMPTY_TURN_NUDGE =
  "[تذکر سیستمی] نوبت قبلی بدون متن یا فراخوانی ابزار تمام شد (احتمالاً فقط فکر یا توقف خالی). کار را ادامه بده یا نتیجهٔ نهایی را کوتاه به فارسی بنویس.";
const MALFORMED_TOOL_NUDGE =
  "[تذکر سیستمی] فراخوانی ابزار در نوبت قبلی نامعتبر بود و اجرا نشد. دوباره با آرگومان معتبر ابزار را صدا بزن یا نتیجهٔ نهایی را به فارسی بنویس.";

const SIGNATURE_TAIL = new RegExp(`\\s*—\\s*${SIGNATURE_RE}\\s*$`, "u");

// 2026-11-25 evidence (bakhtnama): GLM sometimes replaces a real answer with its own internal
// compression artifact — <entity type="SECTION_HEADER">…<entity type="PLAINTEXT_SNIPPET">… half
// sentences and "برای درک کامل، به محیط عملیاتی مراجعه کنید" — a summary of the model's own
// context, not an answer to the user. A final turn that looks like that must never be shown as
// the answer: retry in-band (up to 2), then fail loudly instead of the leak.
const LEAK_MARKERS = [
  /<entity\s+type\s*=\s*["']section_header["'][^>]*>/i,
  /<entity\s+type\s*=\s*["']plaintext_snippet["'][^>]*>/i,
  /<entity\s+type\s*=\s*["'](?!(?:section_header|plaintext_snippet)["'])[a-z_]+["'][^>]*>/i,
  /برای\s*درک\s*کامل[،,]?\s*(?:به\s*)?محیط\s*عملیاتی/i,
];
export function looksLikeLeakedContext(text) {
  const value = String(text || "").trim();
  if (value.length < 40) return false;
  let hits = 0;
  for (const marker of LEAK_MARKERS) if (marker.test(value)) hits += 1;
  return hits >= 2;
}
const LEAKED_ANSWER_NUDGE =
  "[تذکر سیستمی] پاسخ قبلی‌ات به‌جای جوابِ کاربر، قطعهٔ داخلی فشرده‌سازی/کانتکست خودت بود (تگ‌های entity یا «برای درک کامل…»). " +
  "همین سؤال را با جواب واقعی و کامل به فارسی پاسخ بده؛ هیچ تگ یا placeholder داخلی در متن جواب نگذار.";
// i18n-ignore-end

/** A user turn: joined to the user turn right before it (no two user turns in a row), else pushed. */
export function pushUser(session, content) {
  const last = session.messages.at(-1);
  if (last?.role !== "user") {
    session.messages.push({ role: "user", content });
    return;
  }
  const parts = (value) => (Array.isArray(value) ? value : [{ type: "text", text: String(value ?? "") }]);
  last.content = typeof last.content === "string" && typeof content === "string" ? `${last.content}\n\n${content}` : [...parts(last.content), ...parts(content)];
}

export function promisesWork(text) {
  const clean = stripProductSignature(String(text || "").replace(SIGNATURE_TAIL, "")).trim();
  if (!clean) return false;
  // Only the closing sentence counts: an offer («اگر خواستید اعمال می‌کنم») or a question is fine.
  const last = clean.split(/(?<=[.!؟?\n])\s+/u).filter(Boolean).slice(-2).join(" ").slice(-220);
  // An offer, a question, or a decision left to a human («بگویید و اجرا می‌کنم», «با تأیید سارا») is fine.
  if (/[؟?]\s*$/.test(last) || /(^|\s)(اگر|اگه|در صورت|if you|بگویید|بگید|با شماست|تأیید|تایید)(\s|$)/i.test(last)) return false;
  return PROMISE_TAIL.test(last);
}

// Read-only calls the model issued in one round run concurrently (it already declared them
// independent by batching them). Anything that can change state or ask a human stays sequential,
// so a cancel mid-batch still stops the rest (2026-10-06). ask_agent: each ask blocks up to 3 minutes
// and asks to different agents are meant to run side by side (peers.mjs); a cancel stops every one
// of them (index.mjs onCancel → cancelChildren).
const PARALLEL_SAFE =
  /^(ask_agent|Read|Glob|Grep|kube_(get|status|logs|df)|gitlab_(file|search|projects|commits)|infisical_(list|get|projects|access)|http_check|dns_lookup|tls_check|web_search|web_fetch|metrics_query|grafana_(search|dashboard|panel_query|query)|alerts_active|s3_list|knowledge_list|incidents_list|incident_history|list_agents|mikrotik_print|mikrotik_ping|nsin_edge_ranges|arvan_(domains|dns_records|dns_export|dnssec|cache_settings|purge_tags))$/;
export function parallelSafe(call) {
  const args = call?.args || {};
  if (call?.name === "debug_exec") return !args.host || args.host === "sandbox";
  if (call?.name === "pg_query") return !args.write;
  return PARALLEL_SAFE.test(String(call?.name || ""));
}

// Head AND tail: a script's last section and an error trailer live at the end of the output.
export function clipToolText(value, max) {
  if (value.length <= max) return value;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  return `${value.slice(0, head)}\n… [خروجی ${value.length} کاراکتری کوتاه شد: ${value.length - max} کاراکتر از وسط حذف شد] …\n${value.slice(-tail)}`; // i18n-ignore: tool result for the model
}

function isSmallTerminalRound(toolCalls) {
  if (toolCalls.length !== 1) return false;
  const [call] = toolCalls;
  if (call.name !== "debug_exec") return false;
  const command = call.args && typeof call.args.command === "string" ? call.args.command : "";
  return command.length > 0 && command.length <= 160 && !/[\n;]|&&/.test(command);
}
const SUMMARY_RULES =
  "You summarize the middle of an operations agent's conversation for its own continuing use. " +
  "Keep every decision, key finding, identifier (paths, hosts, ids, branches), command that was run and its " +
  "outcome, open questions, and unfinished steps. Drop chit-chat and raw bulk output. Persian, max ~600 words, " +
  "plain text only — no preamble.";

const SESSION_DIR = ".griffin-openai-sessions";
const FALLBACK_SYSTEM =
  "You are an operations agent. Facts come from your tools, never from memory. " +
  "Talk Persian, short, result first.";

export function parseApiKeys(raw) {
  if (Array.isArray(raw)) {
    const out = [];
    for (const item of raw) {
      for (const part of parseApiKeys(item)) if (!out.includes(part)) out.push(part);
    }
    return out;
  }
  const text = String(raw || "").trim();
  if (!text) return [];
  const out = [];
  for (const part of text.split(/[\r\n,]+/)) {
    const clean = part.trim();
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

export function createOpenAIProvider({
  apiKey,
  apiKeys = null,
  baseUrl,
  defaultModel = "gpt-4o-mini",
  // low|medium|high|xhigh, sent as reasoning_effort when set (Z.ai GLM honours it: 1/21/148 reasoning
  // tokens for the same prompt, 2026-09-24). Unset = the endpoint's own default.
  reasoningEffort = "",
  allowAnonymous = false,
  allowXhigh = false,
  curatedModels = [],
  freeOnlyModels = false,
  fallbackPool = [],
  egress = null,
  fetchImpl = null,
  idleMs = 90_000,
  runawayRounds = RUNAWAY_ROUNDS,
  compactAtTokens = COMPACT_AT_TOKENS,
  compactKeepRecent = COMPACT_KEEP_RECENT,
  toolMaxChars = TOOL_MAX_CHARS,
  stuckAfter = STUCK_AFTER,
  smallCmdAfter = SMALL_CMD_AFTER,
  silentAfter = SILENT_AFTER,
  clearAtTokens = CLEAR_AT_TOKENS,
  clearKeep = CLEAR_KEEP,
  errorStreak = ERROR_STREAK,
  // A subscription engine (subscription-auth.mjs): plan = "codex" | "antigravity", credentials({force})
  // resolves the signed-in grant with a fresh access token. Same tool loop, the plan's own wire.
  plan = null,
  credentials = null,
  securityProfile = SECURITY_TRUSTED,
  rateLimiter = null,
  // Vendor rules for third-party clients (OpenCode Go): our own User-Agent in `headers`, and the chat's id in the
  // header named by `sessionHeader`, so the vendor can route and cache per conversation.
  headers: extraHeaders = null,
  sessionHeader = "",
  // The account's window for a model (index.mjs windowOf: the owner's number, else what the engine
  // reported or listed), the same one the context gauge shows. null: this provider's own /models list.
  windowOf = null,
  log = console,
} = {}) {
  const fetchFn = fetchImpl || createEgressFetch(egress);
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const transport = plan ? PLAN_TRANSPORTS[plan] || null : null;
  const limiter = rateLimiter || createAdaptiveLimiter();
  const sessions = new Map(); // agentId -> { messages: [] } (OpenAI messages; system rebuilt per send)
  const keys = Array.isArray(apiKeys) ? parseApiKeys(apiKeys) : parseApiKeys(apiKey);
  // Each model's window as the endpoint's own /models lists it (OpenRouter: context_length; OpenCode Zen:
  // limit.context), so a DeepSeek V4.1 Flash reads 1M instead of the family table's 128k. windowOf still wins.
  const listedWindows = new Map();
  // Where a run compacts on a window of this size (the pressure trigger below); the context gauge shows it.
  const compactAtOf = (window) => Math.min(compactAtTokens, Math.max(40_000, Math.floor(window * 0.65)));
  const poolEntries = Array.isArray(fallbackPool)
    ? fallbackPool
        .map((entry) => {
          const entryRoot = String(entry?.baseUrl || "").replace(/\/+$/, "");
          const entryKeys = parseApiKeys(entry?.apiKeys ?? entry?.apiKey);
          const entryAnon = Boolean(entry?.allowAnonymous);
          if (!entryRoot || (!entryKeys.length && !entryAnon)) return null;
          return {
            baseUrl: entryRoot,
            keys: entryKeys,
            allowAnonymous: entryAnon,
            model: String(entry?.model || "").trim() || null,
          };
        })
        .filter(Boolean)
    : [];
  const cooldowns = new Map(); // slotId -> until (epoch ms)
  let poolCursor = 0;

  // A request outside a chat (the health check, a model list) still carries a session id when the vendor
  // insists on one (OpenCode Go answers MissingSessionID otherwise): one id for the provider's own probes.
  const probeSession = sessionHeader ? `griffin-probe-${randomUUID().slice(0, 8)}` : "";
  const authHeaders = (key = keys[0] || "", sessionId = "") => ({
    ...(key ? { authorization: `Bearer ${key}` } : {}),
    ...(extraHeaders || {}),
    ...(sessionHeader && (sessionId || probeSession) ? { [sessionHeader]: String(sessionId || probeSession) } : {}),
    "content-type": "application/json",
  });

  function allSlots() {
    const primary = keys.length
      ? keys.map((key, i) => ({ slotId: `primary:${i}`, baseUrl: root, key, modelOverride: null }))
      : allowAnonymous && root
        ? [{ slotId: "primary:anon", baseUrl: root, key: "", modelOverride: null }]
        : [];
    const extras = [];
    poolEntries.forEach((entry, ei) => {
      if (entry.keys.length) {
        entry.keys.forEach((key, ki) => {
          extras.push({ slotId: `pool:${ei}:${ki}`, baseUrl: entry.baseUrl, key, modelOverride: entry.model });
        });
      } else if (entry.allowAnonymous) {
        extras.push({ slotId: `pool:${ei}:anon`, baseUrl: entry.baseUrl, key: "", modelOverride: entry.model });
      }
    });
    return { primary, extras };
  }

  function slotList() {
    const { primary, extras } = allSlots();
    if (primary.length <= 1 && extras.length === 0) return primary;
    const start = primary.length ? poolCursor % primary.length : 0;
    const rotated = primary.length ? [...primary.slice(start), ...primary.slice(0, start)] : [];
    const ordered = [...rotated, ...extras];
    const now = Date.now();
    const ready = ordered.filter((s) => (cooldowns.get(s.slotId) || 0) <= now);
    const cooled = ordered
      .filter((s) => (cooldowns.get(s.slotId) || 0) > now)
      .sort((a, b) => (cooldowns.get(a.slotId) || 0) - (cooldowns.get(b.slotId) || 0));
    return [...ready, ...cooled];
  }

  function markSlotCooldown(slotId, status, retryAfterMs) {
    const ms =
      status === 429
        ? Math.max(5_000, retryAfterMs || 60_000)
        : status === 401 || status === 403
          ? 15 * 60_000
          : 15_000;
    cooldowns.set(slotId, Date.now() + ms);
    const { primary } = allSlots();
    if (primary.length > 1 && slotId.startsWith("primary:")) {
      const idx = Number(slotId.split(":")[1]);
      if (Number.isFinite(idx)) poolCursor = (idx + 1) % primary.length;
    }
  }

  function hasAnyKeyOrAnon() {
    return keys.length > 0 || allowAnonymous || poolEntries.length > 0;
  }

  function sessionFile(cwd, agentId) {
    return cwd ? path.join(cwd, SESSION_DIR, `${agentId}.json`) : null;
  }

  function loadSession(agentId, cwd, isResume) {
    const known = sessions.get(agentId);
    if (known) return known;
    const file = sessionFile(cwd, agentId);
    if (file && fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        if (Array.isArray(parsed?.messages)) {
          const session = { messages: parsed.messages, promptTokens: 0 };
          sessions.set(agentId, session);
          return session;
        }
      } catch (error) {
        log.error?.(`[openai] session ${agentId} unreadable: ${error?.message || error}`);
      }
    }
    if (isResume) {
      throw Object.assign(new Error(`openai session not found: ${agentId}`), {
        code: "agent_not_found",
        name: "AgentNotFoundError",
      });
    }
    const session = { messages: [], promptTokens: 0 };
    sessions.set(agentId, session);
    return session;
  }

  function persistSession(agentId, session, cwd) {
    const file = sessionFile(cwd, agentId);
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ agentId, messages: session.messages, updatedAt: new Date().toISOString() }));
    } catch (error) {
      log.error?.(`[openai] session ${agentId} persist failed: ${error?.message || error}`);
    }
  }

  // ---- context management -------------------------------------------------------------
  // Exact while available (the endpoint reports it with every completion), estimate otherwise:
  // mixed Persian/ASCII averages ~3 chars per token — close enough for a threshold trigger.
  function contentText(content) {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return String(content ?? "");
    return content
      .map((p) => {
        if (p?.type === "text") return p.text || "";
        if (p?.type === "image_url") return "[image]";
        if (p?.type === "file") return `[file: ${p.file?.filename || "pdf"}]`;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }

  function stripUnsupportedMedia(messages, { images = false, files = false } = {}) {
    if (!images && !files) return messages;
    let changed = false;
    const out = messages.map((m) => {
      if (!Array.isArray(m?.content)) return m;
      let droppedImages = 0;
      const droppedFiles = [];
      const kept = [];
      for (const p of m.content) {
        if (images && p?.type === "image_url") {
          droppedImages += 1;
          changed = true;
        } else if (files && p?.type === "file") {
          droppedFiles.push(p.file?.filename || "document.pdf");
          changed = true;
        } else {
          kept.push(p);
        }
      }
      if (!droppedImages && !droppedFiles.length) return m;
      const notes = [];
      if (droppedImages) notes.push(`[${droppedImages} image(s) omitted]`);
      for (const name of droppedFiles) notes.push(`[PDF attached: «${name}» — this model does not accept inline PDF files]`);
      if (kept.some((p) => p?.type !== "text")) {
        return { ...m, content: [...kept, { type: "text", text: notes.join("\n") }] };
      }
      const text = [...kept.map((p) => p?.text || "").filter(Boolean), ...notes].join("\n\n");
      return { ...m, content: text };
    });
    return changed ? out : messages;
  }

  // Script-aware (token-estimate.mjs): Latin text keeps the old chars/3, Persian counts more per letter.
  // Only used until the endpoint reports real usage (session.promptTokens).
  function estimateTokens(messages, family = "default") {
    let tokens = 0;
    let flat = 0; // characters at the flat rate: framing, images, files
    for (const message of messages) {
      flat += 8;
      if (typeof message?.content === "string") tokens += estimateTextTokens(message.content, family);
      else if (Array.isArray(message?.content)) {
        for (const p of message.content) {
          if (p?.type === "text") tokens += estimateTextTokens(p.text || "", family);
          else if (p?.type === "image_url") flat += 1_200;
          else if (p?.type === "file") flat += 3_600;
        }
      }
      for (const call of message?.tool_calls || []) {
        tokens += estimateTextTokens(call?.function?.arguments || "", family);
        flat += 16;
      }
    }
    return Math.ceil(tokens + flat / 3);
  }

  function contextTokens(session, modelId = "") {
    return session.promptTokens > 0 ? session.promptTokens : estimateTokens(session.messages, estimateFamily(modelId));
  }

  // Returns how many results were stubbed. Only fires when enough stale results piled up, so the
  // prompt prefix (and the endpoint's cache of it) changes in rare batches, not every round.
  function clearStaleResults(session) {
    const toolIdx = [];
    session.messages.forEach((m, i) => {
      if (m.role === "tool") toolIdx.push(i);
    });
    const stale = toolIdx
      .slice(0, Math.max(0, toolIdx.length - clearKeep))
      .filter((i) => {
        const content = String(session.messages[i].content || "");
        return content.length > 600 && !content.startsWith(CLEARED_MARK);
      });
    if (stale.length < CLEAR_MIN) return 0;
    for (const i of stale) {
      const content = String(session.messages[i].content);
      session.messages[i] = {
        ...session.messages[i],
        content: `${CLEARED_MARK} (${content.length} کاراکتر) برای سبک‌کردن کانتکست پاک شد. ابتدایش: «${content.slice(0, 300)}…» — اگر دوباره لازمش داری، ابزار را دوباره بزن.]`, // i18n-ignore: stub for the model
      };
    }
    session.promptTokens = 0;
    return stale.length;
  }

  // Lossless-first stage before paying the summarizer: identical (call, result) pairs — the
  // steady diet of a monitoring/looping run, the same probe round after round — are emitted once
  // with a repeat count and dropped afterwards. Nothing the summary needs is lost, and the
  // summarizer input can shrink several-fold for free ("lossless before lossy" in the compaction
  // funnel). A tool result is paired with its call through tool_call_id, so repeats anywhere in
  // the middle collapse, not just adjacent ones.
  function pruneMiddle(messages) {
    const callOf = new Map(); // tool_call_id -> name(args) key of the round that issued it
    const items = []; // { message, key } — key set for tool results only
    const counts = new Map(); // key -> occurrences
    for (const message of messages) {
      if (message.role === "assistant" && Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
          callOf.set(call?.id, `${call?.function?.name}(${String(call?.function?.arguments || "").slice(0, 400)})`);
        }
        items.push({ message });
        continue;
      }
      if (message.role === "tool") {
        const key = `${callOf.get(message.tool_call_id) || "?"}\u0000${String(message.content || "")}`;
        counts.set(key, (counts.get(key) || 0) + 1);
        items.push({ message, key });
        continue;
      }
      items.push({ message });
    }
    const emitted = new Set();
    const out = [];
    for (const item of items) {
      if (!item.key) {
        out.push(item.message);
        continue;
      }
      const first = !emitted.has(item.key);
      if (!first) continue; // a later identical (call, result) — already represented
      emitted.add(item.key);
      out.push(item.message);
      const total = counts.get(item.key) || 1;
      if (total > 1) out.push({ role: "tool", content: `[همان نتیجهٔ فوق — در این بخش ${total} بار تکرار شد]` }); // i18n-ignore: for the model
    }
    return out;
  }

  // i18n-ignore-start: compaction text for the model
  function renderForSummary(messages) {
    const lines = [];
    for (const message of pruneMiddle(messages)) {
      if (message.role === "user") lines.push(`کاربر: ${contentText(message.content).slice(0, 2_000)}`);
      else if (message.role === "assistant") {
        const calls = (message.tool_calls || [])
          .map((call) => `${call?.function?.name}(${String(call?.function?.arguments || "").slice(0, 300)})`)
          .join("; ");
        lines.push(`دستیار${calls ? ` [ابزار: ${calls}]` : ""}: ${contentText(message.content).slice(0, 1_500)}`);
      } else if (message.role === "tool") lines.push(`نتیجهٔ ابزار: ${contentText(message.content).slice(0, 1_000)}`);
    }
    // Most recent work matters most; if the middle is huge, keep its head and tail.
    let text = lines.join("\n");
    if (text.length > 150_000) text = `${text.slice(0, 75_000)}\n…[بخش میانی حذف شد]…\n${text.slice(-75_000)}`;
    return text;
  }

  async function summarizeMiddle(middle, modelId) {
    const body = renderForSummary(middle);
    // The checkpoint (checkpoint.mjs) is built by code and goes first, with or without a model summary:
    // ids, paths, MR numbers and unanswered questions to a person survive whatever the summarizer drops.
    const lead = buildCheckpoint(middle).text;
    const prefix = lead ? `${lead}\n\n` : "";
    // The summary is the auxiliary lane (work-lanes.mjs): low effort, and only where this engine
    // already sends an effort at all (an engine that ignores reasoning_effort is not given one).
    const effort = reasoningEffort ? laneEffort("auxiliary", { effort: reasoningEffort }) : "";
    try {
      const completion = await requestCompletion(
        { model: modelId, messages: [{ role: "system", content: SUMMARY_RULES }, { role: "user", content: body }], ...(effort ? { reasoning_effort: effort } : {}) },
        { signal: null, emit: async () => {} },
      );
      if (completion?.text && completion.text.trim()) return `${prefix}${completion.text.trim()}`;
    } catch (error) {
      log.error?.(`[openai] compaction summarize failed (${error?.message || error}) — keeping a raw digest`);
    }
    // Never block compaction on a failed summary: a clipped digest still shrinks the session.
    return `${prefix}${body.slice(0, 4_000)}\n…[خلاصهٔ خودکار در دسترس نبود؛ گزیدهٔ خام]`;
  }

  // dsh-style replace: the first user message (the original task) stays verbatim, the middle
  // collapses into one summary message, the tail stays verbatim. Never splits a tool round (compactCut).
  async function compactSession(session, { modelId, keep, reason }) {
    const cut = compactCut(session.messages, keep);
    if (cut <= 1) return false;
    const head = session.messages[0];
    const middle = session.messages.slice(1, cut);
    const kept = session.messages.slice(cut);
    const digest = await summarizeMiddle(middle, modelId);
    session.messages = [
      head,
      {
        role: "user",
        content:
          `[خلاصهٔ فشردهٔ بخش میانی گفتگو — ${reason}. قبل از پیام‌های اخیر:${middle.length} پیام خلاصه شد]\n` +
          `${digest}\n\n(پیام‌های پس از این خلاصه عیناً حفظ شده‌اند؛ کار را از همان‌جا ادامه بده.)`,
      },
      ...kept,
    ];
    // i18n-ignore-end
    session.promptTokens = 0; // re-measured on the next completion
    log.error?.(`[openai] session compacted (${reason}): ${middle.length} messages summarized, ${kept.length} kept`);
    return true;
  }

  function roundSignature(toolCalls) {
    if (!toolCalls?.length) return null;
    const hash = createHash("sha256");
    for (const call of toolCalls) hash.update(`${call.name}\\u0000${stableStringify(call.args)}\\u0000`);
    return hash.digest("hex");
  }

  // One model round-trip: posts stream:true, emits live updates (text/thinking/tool fragments)
  // and resolves the normalized completion. Endpoints that ignore streaming and answer with a
  // plain JSON body are handled by the content-type branch.
  // A stream that goes silent (2026-09-24: 5+ minutes mid-thought, only the 15-minute stale sweep
  // would have ended it) is aborted after idleMs and the round retried once — only when no answer
  // text went out yet, so a retry never duplicates what the user already saw.
  async function requestCompletion(payload, { signal, emit, sessionId, unsupportedMedia = null }) {
    for (let attempt = 0; ; attempt += 1) {
      const slot = await limiter.acquire(signal);
      let released = false;
      const done = () => {
        if (released) return;
        released = true;
        slot.release();
      };
      try {
        const sendPayload = unsupportedMedia && (unsupportedMedia.images || unsupportedMedia.files)
          ? { ...payload, messages: stripUnsupportedMedia(payload.messages, unsupportedMedia) }
          : payload;
        const result = await requestOnce(sendPayload, { signal, emit, sessionId });
        limiter.onSuccess(slot.used);
        done();
        return result;
      } catch (error) {
        if (signal?.aborted) {
          done();
          throw error;
        }
        // If a text-only endpoint/model rejects image_url or file parts with HTTP 400/422,
        // remember that capability limit for this run, strip only the unsupported part, and retry immediately.
        if (unsupportedMedia && (error?.status === 400 || error?.status === 422) && !error?.partialText) {
          const msg = String(error?.message || "");
          const hasImages = payload.messages?.some((m) => Array.isArray(m?.content) && m.content.some((p) => p?.type === "image_url"));
          const hasFiles = payload.messages?.some((m) => Array.isArray(m?.content) && m.content.some((p) => p?.type === "file"));
          if (hasImages && !unsupportedMedia.images && /(image_url|input_image|inlineData|vision|multimodal|image|picture)/i.test(msg)) {
            unsupportedMedia.images = true;
            done();
            continue;
          }
          if (hasFiles && !unsupportedMedia.files && /(file_data|input_file|application\/pdf|\bpdf\b|file.*not.*support|unsupported.*type)/i.test(msg)) {
            unsupportedMedia.files = true;
            done();
            continue;
          }
        }
        const text = String(error?.message);
        if ((AGY_ACCESS_BLOCKED.test(text) || AGY_VERIFY_TEXT.test(text)) && !error?.partialText) {
          error.code = "auth_failed";
          error.autoFallback = true;
          done();
          throw error;
        }
        const hasResetHint = error?.status === 429 && /(?:resets?\s+in|reset\s+after)\s+\d+/i.test(text);
        const hasQuotaText =
          hasResetHint ||
          /usage limit|quota|credit balance|insufficient (balance|quota)|issue with the selected model|may not have access|resource has been exhausted|model_capacity_exhausted|no capacity available|capacity reached|rate_limit_exceeded/i.test(text);
        const autoFallback =
          hasQuotaText ||
          /\b13(08|10)\b|verify your account|permission_denied/i.test(text);
        const spent = ["1308", "1310"].includes(String(error?.apiCode ?? "")) || hasQuotaText;
        if (spent || autoFallback) {
          error.code = spent ? "plan_limit" : "engine_unavailable";
          error.autoFallback = autoFallback;
          if (spent && !error.resetsAt) {
            const parsedReset = resetFromText(text);
            if (parsedReset) error.resetsAt = parsedReset;
          }
          if (autoFallback) {
            done();
            throw error;
          }
        }
        if (error?.poolExhausted && securityProfile === SECURITY_ISOLATED && [403, 429].includes(error?.status)) {
          error.code = "plan_limit";
          error.autoFallback = true;
          done();
          throw error;
        }
        // A 403 on a subscription/proxy endpoint (e.g. Antigravity edge/region block) gets one quick
        // retry in case the egress rotated, then triggers clean autoFallback instead of stalling the chat.
        if (error?.status === 403 && !error?.partialText) {
          if (attempt < 1) {
            done();
            await sleepAbortable(1_500, signal);
            continue;
          }
          error.code = "engine_unavailable";
          error.autoFallback = true;
          done();
          throw error;
        }
        const limited = error?.status === 429 || /rate limit|too many requests/i.test(String(error?.message));
        const maxRateRetries = plan ? 2 : 6;
        // A dropped connection or a gateway 5xx is the network, not the model: retry the same round.
        // «fetch failed» ended a 12-minute run and threw its work away (2026-09-26).
        const transient =
          [500, 502, 503, 504].includes(error?.status) ||
          /fetch failed|terminated|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|other side closed|UND_ERR/i.test(
            `${error?.message} ${error?.cause?.code || ""} ${error?.cause?.message || ""}`,
          );
        if ((limited ? attempt < maxRateRetries : transient && attempt < 6) && !error?.partialText) {
          let wait;
          if (limited) {
            // Shrink concurrency and arm the shared cooldown BEFORE releasing this slot so queued
            // chats do not burst onto the upstream API in the instant between catch and release.
            wait = limiter.onRateLimit(error.retryAfterMs);
            done();
            const snap = limiter.snapshot();
            log.error?.(`[openai] rate limited — retry in ${Math.round(wait / 1000)}s (window=${snap.limit}, pace=${snap.paceMs}ms, queued=${snap.queued})`);
          } else {
            done();
            wait = Math.min(error.retryAfterMs || 2_000 * 2 ** attempt, 60_000);
            log.error?.(`[openai] transient error (${error?.message}) — retry in ${Math.round(wait / 1000)}s`);
          }
          await emit?.({ type: "api-retry", attempt: attempt + 1, maxRetries: limited ? maxRateRetries : 6, delayMs: wait, status: error?.status ?? (limited ? 429 : null) });
          if (!limited) await sleepAbortable(wait, signal);
          continue;
        }
        if (limited && !error?.partialText) {
          error.code = error.code || "plan_limit";
          error.autoFallback = true;
          if (!error.resetsAt) error.resetsAt = resetFromText(text) || (error.retryAfterMs ? Date.now() + error.retryAfterMs : null);
        }
        done();
        if (!error?.stalled || error.partialText || attempt >= 1) throw error;
        log.error?.(`[openai] stream idle ${Math.round(idleMs / 1000)}s — retrying the round`);
      }
    }
  }

  async function requestOnce(payload, { signal, emit, sessionId }) {
    const idle = new AbortController();
    const onOuter = () => idle.abort();
    signal?.addEventListener?.("abort", onOuter, { once: true });
    const state = { text: false };
    let timer = null;
    const poke = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(Object.assign(new Error("openai stream stalled"), { stalled: true })), idleMs);
    };
    poke();
    try {
      return await requestStream(payload, { signal: idle.signal, emit, poke, state, sessionId });
    } catch (error) {
      if (idle.signal.aborted && !signal?.aborted) {
        throw Object.assign(new Error(`openai stream stalled (${Math.round(idleMs / 1000)}s without data)`), { stalled: true, partialText: state.text });
      }
      // Whatever broke, remember whether answer text already went out: a retry must not repeat it.
      if (error && typeof error === "object" && error.partialText === undefined) error.partialText = state.text;
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onOuter);
    }
  }

  // This account's own model list (Antigravity: which families and effort variants it runs), kept ten
  // minutes; a request names the variant the account really has (transport.resolve).
  let catalogCache = null;
  async function planCatalog(grant, { fresh = false } = {}) {
    if (!fresh && catalogCache && Date.now() - catalogCache.at < 10 * 60_000) return catalogCache.value;
    const value = await transport.catalog(grant, { baseUrl: root, fetchImpl: fetchFn });
    catalogCache = { at: Date.now(), value };
    return value;
  }

  // A grant can be revoked before its expiry (a sign-in or a password change elsewhere). The run path
  // renews it on a 401 (planResponse below); the model list, the health check and the usage read did not,
  // so the Engines page called a working account «not connected» while its chats ran. Same rule here.
  async function withPlanGrant(fn) {
    try {
      return await fn(await credentials());
    } catch (error) {
      if (error?.status !== 401) throw error;
      return fn(await credentials({ force: true }));
    }
  }

  // One request on a subscription engine; a 401 gets one forced token refresh and a second try.
  async function planResponse(payload, { signal, sessionId }) {
    for (let attempt = 0; ; attempt += 1) {
      const grant = await credentials({ force: attempt > 0 });
      let nextPayload = payload;
      if (transport.resolve) {
        const catalog = await planCatalog(grant).catch(() => null);
        nextPayload = { ...payload, model: transport.resolve(payload.model, payload.reasoning_effort, catalog) };
      }
      const req = transport.request(nextPayload, grant, { baseUrl: root, sessionId });
      const response = await fetchFn(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body), signal });
      if (response.status !== 401 || attempt > 0) return { response, grant, payload: nextPayload };
      await response.body?.cancel?.().catch(() => {});
    }
  }

  // Synthetic.new serves open models under «hf:org/name» (or a «syn:» alias) and rejects a bare id
  // with «Your model name should start with an hf: prefix»: add the prefix so a plain id works.
  const isSynthetic = (base) => /(^|\.)synthetic\.new(\/|$)/i.test(String(base || "").replace(/^https?:\/\//, ""));
  const needsHfPrefix = isSynthetic(root);
  const wireModel = (model, base = root) => (isSynthetic(base) && typeof model === "string" && model && !/^(hf|syn):/i.test(model) ? `hf:${model}` : model);

  async function requestStream(payload, { signal, emit, poke, state, sessionId }) {
    if (transport) {
      const { response, grant, payload: sentPayload } = await planResponse(payload, { signal, sessionId });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        const retryAfter = Number(response.headers.get("retry-after"));
        throw Object.assign(new Error(errorText(parsed) || `openai http ${response.status}`), {
          status: response.status,
          apiCode: parsed?.error?.code ?? null,
          retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null,
        });
      }
      if (transport.consume) return withLiveFlags(await transport.consume(response.body, emit, { poke, state, payload: sentPayload, grant, fetchImpl: fetchFn }), true);
      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("event-stream")) {
        const json = await response.json();
        return withLiveFlags(fromCompleteResponse(json), false);
      }
      return consumeSse(response.body, emit, { poke, state });
    }

    const slots = slotList();
    if (!slots.length) throw new Error("OpenAI API key missing");
    let lastError = null;
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      const hasNext = i < slots.length - 1;
      const bodyPayload = slot.modelOverride ? { ...payload, model: slot.modelOverride, stream: true } : { ...payload, stream: true };
      let response;
      try {
        response = await fetchFn(`${slot.baseUrl}/chat/completions`, {
          method: "POST",
          headers: authHeaders(slot.key, sessionId),
          body: JSON.stringify({ ...bodyPayload, model: wireModel(bodyPayload.model, slot.baseUrl) }),
          signal,
        });
      } catch (networkErr) {
        if (signal?.aborted || !hasNext) throw networkErr;
        markSlotCooldown(slot.slotId, 503, 15_000);
        log.error?.(`[openai] slot ${slot.slotId} failed (${networkErr?.message || networkErr}) — trying next slot`);
        lastError = networkErr;
        continue;
      }

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        const item = Array.isArray(parsed) ? parsed[0] : parsed;
        const retryAfter = Number(response.headers.get("retry-after"));
        const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null;
        const msg = errorText(parsed, text) || `openai http ${response.status}`;
        const err = Object.assign(new Error(msg), {
          status: response.status,
          apiCode: item?.error?.code ?? item?.code ?? null,
          retryAfterMs,
          poolExhausted: !hasNext && slots.length > 1,
        });
        const rotatable =
          response.status === 429 ||
          response.status === 403 ||
          response.status === 401 ||
          [500, 502, 503, 504].includes(response.status) ||
          /RESOURCE_EXHAUSTED|rate limit|quota/i.test(msg);
        if (rotatable) {
          // Cooldown every failed slot, including the last one: otherwise the tail of the pool is hit
          // again on the very next request with no pause.
          markSlotCooldown(slot.slotId, response.status, retryAfterMs);
          if (hasNext) {
            log.error?.(`[openai] slot ${slot.slotId} hit http ${response.status} — rotating to next slot`);
            lastError = err;
            continue;
          }
        }
        throw err;
      }

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("event-stream")) {
        const json = await response.json();
        return withLiveFlags(fromCompleteResponse(json), false);
      }
      return consumeSse(response.body, emit, { poke, state });
    }
    throw lastError || new Error("all OpenAI pool slots exhausted");
  }

  function withLiveFlags(completion, live) {
    return { ...completion, liveText: live, liveReasoning: live };
  }

  async function consumeSse(body, emit, { poke = () => {}, state = {} } = {}) {
    const out = { text: "", reasoning: "", toolCalls: [], usage: null, finishReason: null };
    const acc = new Map(); // sse tool_call index -> { id, name, argsStr, emittedStarted }
    let thinkingStartedAt = null;
    let prefixHeld = true;
    let heldText = "";
    let suppressedStream = false;
    let buffer = "";
    const decoder = new TextDecoder();

    const endThinking = async () => {
      if (thinkingStartedAt == null) return;
      await emit({ type: "thinking-completed", thinkingDurationMs: Date.now() - thinkingStartedAt });
      thinkingStartedAt = null;
    };

    let loopCheckedAt = 0;
    let repeatLoop = false;
    for await (const chunk of body) {
      poke();
      buffer += decoder.decode(chunk, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0 && !repeatLoop) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          continue;
        }
        if (event.usage) out.usage = event.usage;
        if (event.error) throw Object.assign(new Error(errorText(event) || "openai stream error"), { apiCode: event.error?.code ?? null });
        const choice = event.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) out.finishReason = choice.finish_reason;
        const delta = choice.delta || {};
        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === "string" && reasoning) {
          if (thinkingStartedAt == null) thinkingStartedAt = Date.now();
          out.reasoning += reasoning;
          await emit({ type: "thinking-delta", text: reasoning });
        }
        if (typeof delta.content === "string" && delta.content) {
          await endThinking();
          out.text += delta.content;
          if (out.text.length - loopCheckedAt >= 1000) {
            loopCheckedAt = out.text.length;
            if (isTextRepeatLoop(out.text)) {
              repeatLoop = true;
              out.finishReason = "repetition_loop";
              const note = `\n\n${tr("⚠️ خروجی مدل در حلقهٔ تکرار افتاد و قطع شد؛ دوباره بفرستید یا مدل را عوض کنید.")}`;
              out.text += note;
              state.text = true;
              await emit({ type: "text-delta", text: (prefixHeld ? heldText : "") + note });
              prefixHeld = false;
              heldText = "";
              continue;
            }
          }
          if (suppressedStream) {
            // Suppress streaming when the opening starts with `<entity` so leaked summaries never hit the UI.
          } else if (prefixHeld) {
            heldText += delta.content;
            const trimmed = heldText.trimStart();
            if (!trimmed) {
              // Wait for the first non-whitespace token.
            } else if (/^<entity\b/i.test(trimmed)) {
              prefixHeld = false;
              suppressedStream = true;
            } else if (trimmed.length < 8 && "<entity".startsWith(trimmed.toLowerCase())) {
              // Could still become `<entity`; hold briefly.
            } else {
              prefixHeld = false;
              state.text = true;
              await emit({ type: "text-delta", text: heldText });
              heldText = "";
            }
          } else {
            state.text = true;
            await emit({ type: "text-delta", text: delta.content });
          }
        }
        for (const fragment of delta.tool_calls || []) {
          const index = fragment.index ?? 0;
          const slot = acc.get(index) || { id: "", name: "", argsStr: "", emittedStarted: false };
          if (fragment.id) slot.id = fragment.id;
          if (fragment.function?.name) slot.name = fragment.function.name;
          if (fragment.function?.arguments) slot.argsStr += fragment.function.arguments;
          acc.set(index, slot);
          if (!slot.emittedStarted && (slot.id || slot.name)) {
            slot.emittedStarted = true;
            await emit({ type: "tool-call-started", callId: slot.id, toolCall: mcpToolCall(slot.name, {}) });
          }
          const parsed = tryParse(slot.argsStr);
          if (parsed) await emit({ type: "partial-tool-call", callId: slot.id, toolCall: mcpToolCall(slot.name, parsed) });
        }
      }
      if (repeatLoop) break;
    }
    await endThinking();
    if (prefixHeld && heldText) {
      state.text = true;
      await emit({ type: "text-delta", text: heldText });
      heldText = "";
    }
    for (const [index, slot] of [...acc.entries()].sort((a, b) => a[0] - b[0])) {
      out.toolCalls.push({
        id: slot.id || `call-${index}`,
        name: slot.name,
        argsStr: slot.argsStr || "{}",
        args: tryParse(slot.argsStr) ?? {},
        emittedStarted: slot.emittedStarted,
      });
    }
    return { ...out, liveText: !suppressedStream, liveReasoning: true };
  }

  function makeAgent(sessionId, options = {}) {
    const isResume = Boolean(sessionId);
    const agentId = sessionId || randomUUID();
    const session = loadSession(agentId, options?.stateDir || options?.cwd, isResume);
    // Fresh session after a rewind/switch: seed the conversation it should still remember.
    if (!isResume && session.messages.length === 0 && Array.isArray(options?.seedMessages) && options.seedMessages.length) {
      session.messages = options.seedMessages
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content)
        .map((m) => ({ role: m.role, content: m.content }));
    }

    return {
      get agentId() {
        return agentId;
      },
      async send(message, sendOptions = {}) {
        const abort = new AbortController();
        let settle;
        let settled = false;
        const done = new Promise((resolve) => {
          settle = resolve;
        });
        const finish = (result) => {
          if (settled) return;
          settled = true;
          settle(result);
        };
        const emit = async (update) => {
          await sendOptions.onDelta?.({ update });
        };

        const run = {
          id: randomUUID(),
          supports: (cap) => cap === "cancel" || cap === "nudge" || cap === "steer",
          async cancel() {
            abort.abort();
          },
          // sweepStale() calls this before killing a silent run: break the stuck round, drop a
          // note into the session, and let the loop continue instead of losing the work.
          // { soft: true }: the note joins at the next round boundary; the request in flight finishes.
          async nudge(text, { soft = false } = {}) {
            if (abort.signal.aborted || settled) return;
            if (soft) {
              softNotes.push(String(text || STUCK_NUDGE));
              return;
            }
            nudgeText = String(text || STUCK_NUDGE);
            flow.abort(Object.assign(new Error("nudged"), { nudged: true }));
          },
          // A message the owner sends mid-run joins this run at the next round boundary (after the
          // tools in flight, or instead of finishing) — real steering, not a queued next turn.
          async steer(next) {
            if (settled || abort.signal.aborted) return "revert_to_followup";
            steered.push(next);
            return "complete_delivered";
          },
          wait: () => done,
        };

        let nudgeText = null;
        const softNotes = [];
        const steered = [];
        let flow = new AbortController();
        const flowSignal = () =>
          AbortSignal.any ? AbortSignal.any([abort.signal, flow.signal]) : abort.signal;

        (async () => {
          // History is committed per round: the user message and every fully-completed round
          // survive a failure; only the in-flight round (assistant/tool_calls without all its
          // tool results) is rolled back, so the transcript never goes malformed.
          let committed = null;
          // Steered messages enter the history as user turns; true when there were any.
          const takeSteered = () => {
            if (!steered.length) return false;
            for (const next of steered.splice(0)) pushUser(session, toUserContent(next));
            committed = session.messages.length;
            return true;
          };
          // A system nudge: one user turn (joined to a user turn right before it, never a second one in a
          // row — Gemini/Antigravity glue or refuse those), and a timeline event so the chat shows that the
          // engine was nudged and why (audit 2026-12: nine hidden nudges reached the session unlogged).
          const nudge = async (text, kind) => {
            pushUser(session, text);
            await emit({ type: "nudge", kind, text });
          };
          // Soft notes (run.nudge(text, {soft:true}), e.g. the peer-task checkpoint) wait for the round
          // boundary instead of aborting the request in flight mid-sentence.
          const takeNotes = async () => {
            if (!softNotes.length) return false;
            for (const text of softNotes.splice(0)) await nudge(text, "note");
            committed = session.messages.length;
            return true;
          };
          let pressureCompacted = false;
          let overflowCompactions = 0;
          let stuckSignature = null;
          let stuckRounds = 0;
          let stuckNudged = false;
          let nearShape = null;
          let nearRounds = 0;
          let nearNudged = false;
          let smallCmdRounds = 0;
          let smallCmdNudged = false;
          let silentRounds = 0;
          let silentNudged = false;
          let errorRun = 0;
          let errorNudged = false;
          let continueNudged = false;
          let emptyRetries = 0;
          let leakRetries = 0;
          const unsupportedMedia = { images: false, files: false };
          try {
            if (!hasAnyKeyOrAnon()) throw new Error("OpenAI API key missing");
            if (!root && !poolEntries.length) throw new Error("OpenAI base url missing");
            const modelId = sendOptions.model?.id || options?.model?.id || defaultModel;
            const windowTokens = modelContextWindow({ model: modelId, configWindow: windowOf?.(modelId) || listedWindows.get(modelId), envWindow: process.env.GRIFFIN_CONTEXT_WINDOW });
            const effectiveClearAt = Math.min(clearAtTokens, Math.max(20_000, Math.floor(windowTokens * 0.35)));
            const effectiveCompactAt = compactAtOf(windowTokens);
            // xhigh/max are Claude levels; an OpenAI-style endpoint gets its own top level unless allowXhigh is enabled (e.g. Gemini 4 Hydrogen).
            // Antigravity has its own xhigh variants (transport.resolve picks them): the level goes as is.
            // Only an engine the owner marked (allowXhigh, e.g. the Gemini 4 Hydrogen preset) may send xhigh:
            // guessing it from the baseUrl broke trusted engines whose endpoint accepts only low/medium/high.
            const xhighOk = Boolean(allowXhigh);
            const effort = (transport?.resolve || xhighOk ? null : { xhigh: "high", max: "high" }[sendOptions.effort || reasoningEffort]) || sendOptions.effort || reasoningEffort;
            const system = systemPrompt(options, sendOptions.mode);
            session.messages.push({ role: "user", content: toUserContent(message) });
            committed = session.messages.length;
            const tools = toOpenAITools(options.customTools || {}, log);

            for (let round = 0; ; round += 1) {
              if (round >= runawayRounds) throw new Error(`runaway: ${runawayRounds} tool rounds in one send — looks like a loop`);
              if (contextTokens(session, modelId) > effectiveClearAt) {
                const cleared = clearStaleResults(session);
                if (cleared) {
                  log.error?.(`[openai] cleared ${cleared} stale tool results (context over ${effectiveClearAt} tokens)`);
                  persistSession(agentId, session, options?.stateDir || options?.cwd);
                }
              }
              // Pressure trigger: compact before the endpoint ever has to refuse us.
              if (!pressureCompacted && contextTokens(session, modelId) > effectiveCompactAt) {
                pressureCompacted = true;
                await emit({ type: "summary-started" });
                const done0 = await compactSession(session, { modelId, keep: compactKeepRecent, reason: "فشار کانتکست" }); // i18n-ignore: for the model
                if (done0) persistSession(agentId, session, options?.stateDir || options?.cwd);
              }
              let completion;
              try {
                completion = await requestCompletion(
                  {
                    model: modelId,
                    ...(effort ? { reasoning_effort: effort } : {}),
                    messages: [
                      { role: "system", content: system },
                      ...session.messages,
                    ],
                    ...(tools.length ? { tools } : {}),
                  },
                  { signal: flowSignal(), emit, sessionId: agentId, unsupportedMedia },
                );
              } catch (error) {
                // A nudge aborts the in-flight request; the loop continues with the note in-band.
                if (flow.signal.aborted && !abort.signal.aborted) {
                  await nudge(nudgeText || STUCK_NUDGE, "stale");
                  nudgeText = null;
                  committed = session.messages.length;
                  flow = new AbortController();
                  continue;
                }
                // Overflow trigger: compact harder and retry the same round (2026-09-27: without
                // this, a chat over the limit failed identically 13 times in a row).
                if (overflowCompactions < 2 && CONTEXT_OVERFLOW.test(String(error?.message || error))) {
                  overflowCompactions += 1;
                  await emit({ type: "summary-started" });
                  // second attempt is more aggressive: keep less, summarize more
                  const shrunk = await compactSession(session, {
                    modelId,
                    keep: overflowCompactions === 1 ? compactKeepRecent : 2,
                    reason: `سرریز کانتکست (تلاش ${overflowCompactions})`, // i18n-ignore: for the model
                  });
                  if (shrunk) {
                    persistSession(agentId, session, options?.stateDir || options?.cwd);
                    continue;
                  }
                }
                throw error;
              }
              if (completion.usage?.prompt_tokens) {
                session.promptTokens = (completion.usage.prompt_tokens || 0) + (completion.usage.completion_tokens || 0);
              }
              if (completion.usage) await emit({ type: "turn-ended", usage: completion.usage });
              if (completion.reasoning && completion.liveReasoning === false) {
                await emit({ type: "thinking-delta", text: completion.reasoning });
                await emit({ type: "thinking-completed", thinkingDurationMs: 0 });
              }
              if (!completion.toolCalls.length) {
                const hasText = Boolean(String(completion.text || "").trim());
                const badFinish = /malformed|unexpected_tool/i.test(String(completion.finishReason || ""));
                // A "full" answer that is really the model's own compression/context leak (entity
                // tags, half sentences, "برای درک کامل…") is worse than empty. Opening `<entity`
                // streams are held back in consumeSse so nothing hits the UI before the check; if
                // a leak happened mid-answer, retry in-band (up to 2), then fail loudly (bogus_answer).
                const leaked = hasText && looksLikeLeakedContext(completion.text);
                if (leaked && leakRetries < 2) {
                  leakRetries += 1;
                  log.error?.(`[openai] answer looks like a leaked context summary (${leakRetries}/2) — retrying with a nudge`);
                  await nudge(LEAKED_ANSWER_NUDGE, "leaked");
                  if (completion.liveText !== false) await emit({ type: "text-delta", text: "\n\n" });
                  continue;
                }
                if (leaked) {
                  if (committed != null && session.messages.length > committed) session.messages.length = committed;
                  throw Object.assign(new Error("answer replaced by model-internal summary (context leak)"), { code: "bogus_answer" });
                }
                if (abort.signal.aborted) {
                  if (hasText) {
                    if (completion.liveText === false) await emit({ type: "text-delta", text: completion.text });
                    session.messages.push({ role: "assistant", content: completion.text });
                    persistSession(agentId, session, options?.stateDir || options?.cwd);
                  } else if (committed != null && session.messages.length > committed) {
                    session.messages.length = committed;
                  }
                  finish({ status: "cancelled" });
                  return;
                }
                if (!hasText) {
                  if (!completion.text && !completion.usage && !completion.reasoning) {
                    throw Object.assign(new Error("empty completion from openai endpoint"), { code: "no_answer" });
                  }
                  if (takeSteered()) {
                    await emit({ type: "user-message-appended" });
                    continue;
                  }
                  // Gemini / Antigravity can end a turn with thinking-only, usageMetadata only, or
                  // MALFORMED_FUNCTION_CALL (no visible text, no tool calls). Never save an empty
                  // assistant turn (geminiRequest drops it and glues adjacent user turns) and never
                  // finish silently as "finished": nudge in-band up to 2 times, else surface no_answer.
                  if (emptyRetries < 2) {
                    emptyRetries += 1;
                    log.error?.(
                      `[openai] empty assistant turn (finishReason=${completion.finishReason || "none"}, reasoning=${completion.reasoning ? completion.reasoning.length : 0}) — retrying (${emptyRetries}/2)`,
                    );
                    await nudge(badFinish ? MALFORMED_TOOL_NUDGE : EMPTY_TURN_NUDGE, badFinish ? "malformed" : "empty");
                    continue;
                  }
                  throw Object.assign(
                    new Error(`empty completion from openai endpoint (${completion.finishReason || "no text"})`),
                    { code: "no_answer" },
                  );
                }
                if (completion.liveText === false) await emit({ type: "text-delta", text: completion.text });
                session.messages.push({ role: "assistant", content: completion.text });
                if (takeSteered()) {
                  await emit({ type: "user-message-appended" });
                  await emit({ type: "text-delta", text: "\n\n" });
                  continue;
                }
                if (badFinish && emptyRetries < 2) {
                  emptyRetries += 1;
                  log.error?.(`[openai] malformed tool call after text (finishReason=${completion.finishReason}) — continuing (${emptyRetries}/2)`);
                  await nudge(MALFORMED_TOOL_NUDGE, "malformed");
                  committed = session.messages.length;
                  await emit({ type: "text-delta", text: "\n\n" });
                  continue;
                }
                if (!continueNudged && promisesWork(completion.text) && !(Number(options?.pendingWork?.()) > 0)) {
                  continueNudged = true;
                  log.error?.("[openai] final answer promises unfinished work with nothing pending — continuing the run");
                  await nudge(CONTINUE_NUDGE, "continue");
                  committed = session.messages.length;
                  await emit({ type: "text-delta", text: "\n\n" });
                  continue;
                }
                persistSession(agentId, session, options?.stateDir || options?.cwd);
                finish({ status: "finished" });
                return;
              }
              if (completion.text && completion.liveText === false) {
                await emit({ type: "text-delta", text: completion.text });
              }
              session.messages.push({
                role: "assistant",
                content: completion.text || null,
                tool_calls: completion.toolCalls.map((call) => ({
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: call.argsStr || "{}" },
                  // Gemini 3's thoughtSignature (plan-transports.mjs): sent back with the call next round.
                  ...(call.signature ? { signature: call.signature } : {}),
                })),
              });
              let outcomes;
              // The chat's mode comes per send (runner sdkMode → sendOptions.mode); create-time options never
              // carry it, so reading options.mode alone left the plan-mode refusal dead.
              const toolCtx = { ...options, mode: sendOptions.mode ?? options?.mode, signal: abort.signal };
              if (completion.toolCalls.length > 1 && completion.toolCalls.every(parallelSafe)) {
                outcomes = await Promise.all(completion.toolCalls.map((call) => runToolCall(call, { options: toolCtx, emit, log })));
              } else {
                outcomes = [];
                for (const call of completion.toolCalls) {
                  // A cancel mid-round must not run the rest of the batch: a stopped run still fired
                  // ask_owner and pinged the owner's Telegram (2026-10-06). The catch rolls back the round.
                  if (abort.signal.aborted) throw new Error("cancelled");
                  outcomes.push(await runToolCall(call, { options: toolCtx, emit, log }));
                }
              }
              const toolImages = [];
              for (const outcome of outcomes) {
                session.messages.push(outcome.message);
                if (outcome.images?.length) toolImages.push(...outcome.images);
                errorRun = outcome.ok ? 0 : errorRun + 1;
              }
              if (toolImages.length && !unsupportedMedia.images) {
                session.messages.push({
                  role: "user",
                  content: [
                    { type: "text", text: "[تصویر/های خروجی ابزار بالا]" }, // i18n-ignore: for the model
                    ...toolImages.map((img) => ({
                      type: "image_url",
                      image_url: { url: `data:${img.mimeType || "image/png"};base64,${img.data}` },
                    })),
                  ],
                });
              }
              if (abort.signal.aborted) throw new Error("cancelled");
              committed = session.messages.length;
              await takeNotes();
              if (takeSteered()) {
                await emit({ type: "user-message-appended" });
                continue;
              }
              if (!errorNudged && errorRun >= errorStreak) {
                errorNudged = true;
                errorRun = 0;
                log.error?.("[openai] streak of failing tool calls — asking the model to read the errors");
                await nudge(ERROR_NUDGE, "errors");
                committed = session.messages.length;
                continue;
              }
              // Pace: long streaks of one-short-command rounds or of owner-silence each get one
              // in-band nudge per send (2026-09-28: a pod investigation ran ~120 one-second
              // commands and stayed silent for ten minutes).
              silentRounds = completion.text ? 0 : silentRounds + 1;
              if (!silentNudged && silentRounds > silentAfter) {
                silentNudged = true;
                silentRounds = 0;
                log.error?.("[openai] silent for too many tool rounds — asking for a progress line");
                await nudge(SILENT_NUDGE, "silent");
                committed = session.messages.length;
                continue;
              }
              smallCmdRounds = isSmallTerminalRound(completion.toolCalls) ? smallCmdRounds + 1 : 0;
              if (!smallCmdNudged && smallCmdRounds >= smallCmdAfter) {
                smallCmdNudged = true;
                smallCmdRounds = 0;
                log.error?.("[openai] streak of one-command terminal rounds — asking for batched scripts");
                await nudge(SMALL_CMD_NUDGE, "small-commands");
                committed = session.messages.length;
                continue;
              }
              // Stuck detection: the same calls with the same args, round after round.
              const signature = roundSignature(completion.toolCalls);
              if (signature !== null && signature === stuckSignature) stuckRounds += 1;
              else {
                stuckSignature = signature;
                stuckRounds = signature !== null ? 1 : 0;
              }
              if (stuckRounds >= stuckAfter) {
                if (!stuckNudged) {
                  stuckNudged = true;
                  log.error?.(`[openai] ${stuckRounds} identical tool rounds — nudging the model`);
                  await nudge(STUCK_NUDGE, "stuck");
                  committed = session.messages.length;
                  continue;
                }
                throw new Error(
                  `stuck: ${stuckRounds} identical tool rounds in a row even after the nudge — stopping the loop`,
                );
              }
              // Near-identical loop: the same tools with args that differ only in a timestamp, a counter or
              // whitespace (2026-12: 300-round runs of 35–49M tokens slipped past the exact signature).
              // Looser match, so it needs twice the streak before the nudge, and again before the stop.
              const shape = roundShape(completion.toolCalls);
              if (shape !== null && shape === nearShape) nearRounds += 1;
              else {
                nearShape = shape;
                nearRounds = shape !== null ? 1 : 0;
              }
              if (nearRounds >= stuckAfter * 2) {
                if (!nearNudged) {
                  nearNudged = true;
                  nearRounds = 0;
                  log.error?.(`[openai] ${stuckAfter * 2} near-identical tool rounds — nudging the model`);
                  session.messages.push({ role: "user", content: NEAR_STUCK_NUDGE });
                  committed = session.messages.length;
                  continue;
                }
                throw new Error(
                  `stuck: ${stuckAfter * 2} near-identical tool rounds in a row even after the nudge — ${tr("حلقه متوقف شد: مدل پشت‌سرهم همان ابزار را با آرگومان‌های تقریباً یکسان صدا زد")}`,
                );
              }
            }
          } catch (error) {
            if (committed != null && session.messages.length > committed) {
              session.messages.length = committed;
            }
            finish({
              status: abort.signal.aborted ? "cancelled" : "error",
              error: {
                message: String(error?.message || error),
                ...(error?.code === "plan_limit" || error?.code === "engine_unavailable" || error?.code === "auth_failed" || error?.code === "no_answer" || error?.code === "bogus_answer"
                  ? {
                      code: error.code,
                      ...(typeof error.autoFallback === "boolean" ? { autoFallback: error.autoFallback } : {}),
                      ...(Number.isFinite(error.resetsAt) ? { resetsAt: error.resetsAt } : {}),
                    }
                  : {}),
              },
            });
          }
        })();

        return run;
      },
    };
  }

  async function runToolCall(call, { options, emit, log }) {
    if (!call.emittedStarted) {
      await emit({ type: "tool-call-started", callId: call.id, toolCall: mcpToolCall(call.name, call.args) });
    }
    const def = (options.customTools || {})[call.name];
    let ok = true;
    let result;
    if (!def || typeof def.execute !== "function") {
      ok = false;
      result = { error: `unknown tool: ${call.name}` };
    } else {
      try {
        if (options?.mode === "plan") {
          // Local built-ins (Bash, Read, Write…: capitalised) are judged as such; the app's own tools carry bare
          // snake_case names, so classify them as the app's (reads pass, writes and shells are refused) —
          // unprefixed, every one of them, reads too, counted as an unknown tool and was refused.
          const name = String(call.name || "");
          const refused = /^[A-Z]/.test(name)
            ? planModeRefusal(name, call.args || {})
            : planModeRefusal(`${PLAN_TOOL_PREFIX}${name}`, call.args || {}, PLAN_TOOL_PREFIX);
          if (refused) throw new Error(refused);
        }
        result = await def.execute(call.args || {}, { signal: options?.signal, mode: options?.mode });
        if (result && typeof result === "object" && result.isError) ok = false;
      } catch (error) {
        ok = false;
        result = { error: String(error?.message || error) };
      }
    }
    const { text: value, images } = resultMedia(result);
    await emit({
      type: "tool-call-completed",
      callId: call.id,
      // Cursor-SDK parity: the whole UI/delivery stack (result.js, format.mjs firstJson) reads
      // MCP-shaped results — value.content[0].text. Emitting the bare string broke every chart
      // card and Telegram delivery after the 2026-09-24 provider switch (charts rendered as an
      // empty box: chartId was never parsed out).
      toolCall: {
        ...mcpToolCall(call.name, call.args),
        result: { status: ok ? "success" : "error", value: { content: [{ type: "text", text: value }] } },
      },
    });
    // The timeline keeps the full (redacted) result; the model's context keeps a capped copy —
    // one 40 KB dump repeated over rounds is what starves long sessions.
    if (!ok) log.error?.(`[openai] tool ${call.name} failed: ${String(result?.error ?? value).slice(0, 300)}`);
    const modelValue = securityProfile === SECURITY_ISOLATED ? maskText(value) : value;
    return { ok, message: { role: "tool", tool_call_id: call.id, content: clipToolText(modelValue, toolMaxChars) }, images };
  }

  return {
    id: PROVIDER_OPENAI,
    securityProfile,
    defaultModel,
    compactAt: compactAtOf,
    // A subscription engine: its secret is the sign-in grant, not a key (doctor.mjs probes it with health()).
    plan: transport ? plan : null,
    async listModels() {
      if (transport) {
        if (transport.catalog) return withPlanGrant(async (grant) => (await planCatalog(grant, { fresh: true })).models.map((m) => ({ ...m, provider: PROVIDER_OPENAI })));
        return withPlanGrant(async (grant) => (await transport.models(grant, { baseUrl: root, fetchImpl: fetchFn })).map((m) => ({ ...m, provider: PROVIDER_OPENAI })));
      }
      const curated = (Array.isArray(curatedModels) ? curatedModels : []).map((m) =>
        typeof m === "string" ? { id: m, name: m, provider: PROVIDER_OPENAI } : { id: String(m.id), name: String(m.name || m.id), provider: PROVIDER_OPENAI },
      );
      if ((!keys.length && !allowAnonymous) || !root) return curated;
      const slots = slotList().filter((s) => s.slotId.startsWith("primary:"));
      const tryKeys = slots.length ? slots.map((s) => s.key) : [""];
      // Legacy GLM (< 5, e.g. glm-4.5/4.6/4.7) are retired from pickers; keep series 5+ and tuck flash/air behind «قدیمی‌تر».
      const glmVer = (id) => {
        const m = String(id).match(/(?:^|\/)glm-(\d+)(?:\.(\d+))?/i);
        return m ? Number(m[1]) * 100 + Number(m[2] || 0) : -1;
      };
      const sortModels = (rows) =>
        rows.sort((a, b) => {
          const va = glmVer(a.id);
          const vb = glmVer(b.id);
          if (va < 0 || vb < 0) return 0;
          const dm = Number(Boolean(a.more)) - Number(Boolean(b.more));
          if (dm) return dm;
          if (vb !== va) return vb - va;
          return a.id.length - b.id.length;
        });
      let lastStatus = 0;
      for (const k of tryKeys) {
        try {
          const response = await fetchFn(`${root}/models`, {
            method: "GET",
            headers: authHeaders(k),
            signal: AbortSignal.timeout(20_000),
          });
          lastStatus = response.status;
          if (!response.ok) continue;
          const payload = await response.json();
          const rawList = (Array.isArray(payload?.data) ? payload.data : [])
            .filter((m) => m?.available !== false)
            .filter((m) => !/(?:^|\/)(?:chat)?glm-[0-4](?:[.-]|$)/i.test(String(m?.id || "")));
          const filtered = freeOnlyModels
            ? rawList.filter((m) => /:free$/i.test(String(m.id || "")) || String(m.id || "").includes("free"))
            : rawList;
          const remote = sortModels(
            // On a free-only engine an empty filter must stay empty — falling back to rawList offered
            // paid models in the picker.
            (freeOnlyModels ? filtered : rawList).map((m) => {
              const id = String(m.id);
              const more = /(?:^|\/)glm-.*(?:flash|air|lite)/i.test(id);
              const size = Math.floor(Number(m.context_length || m.top_provider?.context_length || m.context_window || m.limit?.context || 0));
              if (size > 0) listedWindows.set(id, size);
              return { id, name: String(m.name || m.id), provider: PROVIDER_OPENAI, ...(more ? { more: true } : {}), ...(size > 0 ? { contextWindow: size } : {}) };
            }),
          );
          if (!curated.length) return remote;
          const seen = new Set(curated.map((m) => m.id));
          // A curated row keeps the window /models listed for it (the gauge reads the row, the run the map).
          return [...curated.map((m) => (listedWindows.has(m.id) ? { ...m, contextWindow: listedWindows.get(m.id) } : m)), ...remote.filter((m) => !seen.has(m.id))];
        } catch {
          /* fall through to next key or curated */
        }
      }
      if (curated.length) return curated;
      throw new Error(`openai models http ${lastStatus || "unreachable"}`);
    },
    async health() {
      const started = Date.now();
      if (!hasAnyKeyOrAnon()) return { ok: false, error: "no openai api key" };
      if (!root && !poolEntries.length) return { ok: false, error: "no openai base url" };
      // A subscription engine: the sign-in still renews and the plan's backend answers with its models.
      if (transport) {
        try {
          const list = await withPlanGrant((grant) => transport.models(grant, { baseUrl: root, fetchImpl: fetchFn }));
          return { ok: true, status: 200, ms: Date.now() - started, models: list.length };
        } catch (error) {
          return { ok: false, status: error?.status ?? null, error: error?.code === "auth" ? "http_401" : error?.status ? `http_${error.status}` : String(error?.cause?.code || error?.message || error), ms: Date.now() - started };
        }
      }
      const slots = slotList();
      let lastRes = { ok: false, status: null, error: "unreachable" };
      for (const slot of slots) {
        try {
          const response = await fetchFn(`${slot.baseUrl}/models`, {
            method: "GET",
            headers: authHeaders(slot.key),
            signal: AbortSignal.timeout(8_000),
          });
          if (response.ok) return { ok: true, status: response.status, ms: Date.now() - started };
          lastRes = { ok: false, status: response.status, error: `http_${response.status}` };
          if (![401, 403, 429].includes(response.status)) break;
        } catch (error) {
          lastRes = {
            ok: false,
            error: error?.name === "TimeoutError" ? "timeout" : String(error?.cause?.code || error?.message),
          };
        }
      }
      return { ...lastRes, ms: Date.now() - started };
    },
    // A real, tiny turn on a subscription engine (Codex / Antigravity): the only way to see a dead
    // account — the model list answers 200 while generation is refused («Requested entity was not
    // found», a disabled project, a spent plan). 2026-12-03: all eight Antigravity accounts read «سالم»
    // from health() (models list) while a real message failed on most of them.
    // -> { ok, status?, state?, until?, detail? } | null for a non-subscription account.
    async probe({ timeoutMs = 45_000 } = {}) {
      if (!transport) return null;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      timer.unref?.();
      try {
        const grant = await credentials();
        // Name a model this account really has (a stale default answered «مدل … روی این حساب نیست»).
        let model = defaultModel;
        if (transport.catalog) {
          const catalog = await planCatalog(grant).catch(() => null);
          const first = catalog?.models?.find((m) => m?.id)?.id;
          if (first) model = first;
        }
        const payload = { model, messages: [{ role: "user", content: "Reply with: ok" }], max_tokens: 16, stream: true };
        // planResponse answers { response, grant, payload }, not the Response itself: reading it as one
        // made every probe of a plan transport fail as «http undefined».
        const { response, grant: sentGrant, payload: sentPayload } = await planResponse(payload, { signal: abort.signal, sessionId: "griffin-probe" });
        const text = response.ok ? "" : await response.text().catch(() => "");
        if (!response.ok) {
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            /* not JSON */
          }
          const detail = errorText(parsed) || text.slice(0, 300) || `http ${response.status}`;
          return { ok: false, status: response.status, detail, model };
        }
        // Consume the stream so a broken generation (error event in an SSE 200) is caught too.
        const body = response.body;
        let seen = 0;
        if (body && transport.consume) {
          // The plan's own wire (Responses API / Gemini events): its consumer throws on a failed event.
          try {
            await transport.consume(body, async () => {}, { poke: () => { seen += 1; }, state: {}, payload: sentPayload, grant: sentGrant, fetchImpl: fetchFn });
          } catch (error) {
            if (!abort.signal.aborted) return { ok: false, status: 200, detail: String(error?.message || error), model };
          }
        } else if (body) {
          try {
            for await (const chunk of body) seen += chunk?.length || 0;
          } catch (error) {
            if (!abort.signal.aborted) return { ok: false, status: 200, detail: String(error?.message || error), model };
          }
        }
        return { ok: true, status: response.status || 200, model, bytes: seen };
      } catch (error) {
        const message = abort.signal.aborted ? "timeout" : String(error?.message || error);
        return { ok: false, status: error?.status || 0, detail: message, cause: error?.code || null };
      } finally {
        clearTimeout(timer);
      }
    },
    // Plan quota (5-hour + weekly windows). Z.ai exposes it on the account host, not the coding
    // path — derive the origin from baseUrl. Returns null for any other OpenAI-compatible endpoint.
    async usage() {
      // A subscription engine: the plan's own windows (Codex wham/usage, Antigravity's per-model quota).
      if (transport?.usage) {
        try {
          return { provider: PROVIDER_OPENAI, windows: await withPlanGrant((grant) => transport.usage(grant, { baseUrl: root, fetchImpl: fetchFn })) };
        } catch (error) {
          return { error: error?.status ? `http ${error.status}` : String(error?.message || error) };
        }
      }
      // Synthetic: one weekly window that regenerates 2% every 202 minutes (no fixed reset time).
      if (apiKey && needsHfPrefix) {
        try {
          const quota = parseSyntheticQuota(await syntheticQuotaFetch({ key: apiKey, fetchImpl: fetchFn }));
          if (!quota.available) return { error: quota.reason };
          return {
            provider: PROVIDER_OPENAI,
            windows: quota.rows.map((r) => ({ label: tr("هفتگی (برمی‌گردد: هر ۲۰۲ دقیقه ۲٪)"), used: r.used, limit: r.total, remaining: r.remaining, percentage: r.percent, resetAt: r.regen.fullAt })),
          };
        } catch (error) {
          return { error: error?.name === "TimeoutError" ? "timeout" : String(error?.message || error) };
        }
      }
      // OpenCode Go: its own rolling / weekly / monthly windows (percent used), read with the same key + client headers.
      if (apiKey && sessionHeader === "x-opencode-session" && /\/inference\/go(?:\/|$)/.test(root)) {
        try {
          const parsed = parseGoUsage(await goUsageFetch({ baseUrl: root, key: keys[0] || apiKey, headers: authHeaders("", ""), fetchImpl: fetchFn }));
          if (!parsed) return { error: "no usage" };
          return {
            provider: PROVIDER_OPENAI,
            windows: parsed.rows.map((r) => ({ label: r.label, used: r.percent, limit: 100, remaining: 100 - r.percent, percentage: r.percent, resetAt: r.resetsAt || null })),
          };
        } catch (error) {
          return { error: error?.name === "TimeoutError" ? "timeout" : error?.status ? `http ${error.status}` : String(error?.message || error) };
        }
      }
      if (!apiKey || !/\bz\.ai\b/.test(root)) return null;
      const origin = root.replace(/\/api\/.*$/, "");
      try {
        const response = await fetchFn(`${origin}/api/monitor/usage/quota/limit`, {
          method: "GET",
          headers: authHeaders(),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return { error: `http ${response.status}` };
        const limits = (await response.json())?.data?.limits || [];
        // Observed 2026-10-05 (pro plan): unit 3 + number 5 = the 5-hour window, unit 6 + number 1 = weekly.
        const label = (l) => (l.unit === 3 ? `${l.number} ساعته` : l.unit === 6 ? (l.number === 1 ? "هفتگی" : `${l.number} هفته`) : l.unit === 5 ? "روزانه" : `${l.number}×${l.unit}`); // i18n-ignore: window labels matched by accounting.mjs (web translates)
        const windows = limits.map((l) => ({
          label: label(l),
          used: l.currentValue ?? 0,
          limit: l.usage ?? null,
          remaining: l.remaining ?? null,
          percentage: l.percentage ?? null,
          resetAt: l.nextResetTime || null,
        }));
        return { provider: PROVIDER_OPENAI, windows };
      } catch (error) {
        return { error: error?.name === "TimeoutError" ? "timeout" : String(error?.message || error) };
      }
    },
    create(options) {
      return makeAgent(null, options);
    },
    resume(agentId, options) {
      return makeAgent(agentId, options);
    },
  };
}

function fromCompleteResponse(json) {
  if (json?.error) throw Object.assign(new Error(errorText(json) || "openai request failed"), { apiCode: json.error?.code ?? null });
  const message = json?.choices?.[0]?.message || {};
  const toolCalls = (message.tool_calls || []).map((call, index) => ({
    id: call.id || `call-${index}`,
    name: call.function?.name || "",
    argsStr: call.function?.arguments || "{}",
    args: tryParse(call.function?.arguments) ?? {},
    emittedStarted: false,
  }));
  return {
    text: typeof message.content === "string" ? message.content : "",
    reasoning: message.reasoning_content ?? message.reasoning ?? "",
    toolCalls,
    usage: json?.usage || null,
    finishReason: json?.choices?.[0]?.finish_reason || null,
  };
}

function toOpenAITools(customTools, log) {
  const out = [];
  // Sorted by name: the tool list is part of the cached prefix, and the object's insertion order moves
  // when an MCP server connects late (tool-order.mjs).
  for (const [name, def] of sortedToolEntries(customTools)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
      log.warn?.(`[openai] tool name not expressible, skipped: ${name}`);
      continue;
    }
    out.push({
      type: "function",
      function: {
        name,
        description: def?.description || name,
        parameters: def?.inputSchema || { type: "object", properties: {} },
      },
    });
  }
  return out;
}

// The persona/rules live in the agent workspace (installRules writes CLAUDE.md there for the
// Claude provider); read them back so every provider speaks with the same voice.
function systemPrompt(options, mode) {
  let text = FALLBACK_SYSTEM;
  // Per-run rules from agentOptions: the shared CLAUDE.md in cwd can belong to a concurrent run of
  // the same agent for another caller (owner vs a colleague's thread).
  if (options?.rules) {
    text = String(options.rules).trim();
  } else if (options?.cwd) {
    try {
      const file = path.join(options.cwd, "CLAUDE.md");
      if (fs.existsSync(file)) {
        const rules = fs.readFileSync(file, "utf8").trim();
        if (rules) text = rules;
      }
    } catch {
      /* fall back to the minimal system prompt */
    }
  }
  if (mode === "plan") {
    text += "\n\nPlan mode: investigate with read-only tools and propose a plan; do not perform changes.";
  }
  return text;
}

function toUserContent(message) {
  if (typeof message === "string") return message;
  const text = message?.text || "";
  const images = (message?.images || []).filter((img) => img?.data);
  const files = (message?.files || []).filter((file) => file?.data);
  if (!images.length && !files.length) return text;
  const parts = [];
  if (text) parts.push({ type: "text", text });
  for (const img of images) {
    const mime = img.mimeType || img.mediaType || "image/png";
    parts.push({ type: "image_url", image_url: { url: `data:${mime};base64,${img.data}` } });
  }
  for (const file of files) {
    const mime = file.mimeType || "application/pdf";
    parts.push({
      type: "file",
      file: {
        filename: file.name || "document.pdf",
        file_data: `data:${mime};base64,${file.data}`,
      },
    });
  }
  return parts;
}

function mcpToolCall(name, args) {
  return {
    type: "mcp",
    args: {
      providerIdentifier: "custom-user-tools",
      toolName: name,
      args: args && typeof args === "object" ? args : {},
    },
  };
}

function resultMedia(result) {
  if (!result || typeof result !== "object") return { text: String(result ?? ""), images: [] };
  if (Array.isArray(result.content)) {
    const texts = [];
    const images = [];
    for (const part of result.content) {
      if (part?.type === "text" && part.text != null) texts.push(String(part.text));
      else if (part?.type === "image" && part.data) {
        images.push({ data: part.data, mimeType: part.mimeType || part.mediaType || "image/png" });
      }
    }
    let text = texts.join("\n");
    if (!text && images.length) text = `[${images.length} image(s) attached]`;
    if (text) return { text, images };
  }
  if (result.error !== undefined && Object.keys(result).length === 1) return { text: String(result.error), images: [] };
  try {
    return { text: JSON.stringify(result), images: [] };
  } catch {
    return { text: String(result), images: [] };
  }
}

function resultValue(result) {
  return resultMedia(result).text;
}

function tryParse(text) {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

// Key order must not turn "the same call" into a different one for the stuck detector.
function stableStringify(value) {
  if (value == null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

// Keys whose value changes every round of a polling loop without changing what the call does.
const VOLATILE_ARG = /^(ts|timestamp|time|now|date|since|until|after|before|nonce|seed|cursor|request_?id|trace_?id|wait|sleep|timeout(_?ms)?|delay(_?ms)?)$/i;

function shapeOf(value) {
  if (value == null) return null;
  if (typeof value === "number") return "#";
  if (typeof value === "string") {
    return value
      .toLowerCase()
      .replace(/[0-9a-f]{8,}/g, "h") // ids, hashes
      .replace(/\d+/g, "#") // counters, timestamps, line numbers
      .replace(/\s+/g, " ")
      .trim();
  }
  if (Array.isArray(value)) return value.map(shapeOf);
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) if (!VOLATILE_ARG.test(key)) out[key] = shapeOf(value[key]);
    return out;
  }
  return value;
}

/** A round's loose signature: tool names + args with volatile keys dropped and digits/whitespace folded. */
export function roundShape(toolCalls) {
  if (!toolCalls?.length) return null;
  return toolCalls
    .map((call) => `${call.name}\u0000${stableStringify(shapeOf(call.args ?? {}))}`)
    .sort()
    .join("\u0001");
}

/**
 * Where compaction splits the session: [1, cut) is summarized, [cut, end) stays verbatim. Never starts the kept
 * tail on a tool result (walks back to the assistant turn that called it) and never leaves a tool_calls turn
 * in the summary while its results stay; returns ≤1 when no clean cut exists. The old forward walk skipped a
 * trailing open round entirely and left kept=[] — the newest tool results vanished into the digest.
 */
export function compactCut(messages, keep) {
  const list = Array.isArray(messages) ? messages : [];
  let cut = Math.max(1, list.length - Math.max(2, Number(keep) || 0));
  for (;;) {
    const before = cut;
    while (cut > 1 && list[cut]?.role === "tool") cut -= 1;
    while (cut > 1 && list[cut - 1]?.tool_calls?.length) cut -= 1;
    if (cut === before) break;
  }
  return cut >= list.length ? 0 : cut;
}

function errorText(body, rawText = "") {
  const item = Array.isArray(body) ? body[0] : body;
  const message = item?.error?.message || item?.error || item?.message || (typeof item?.detail === "string" ? item.detail : item?.detail?.message);
  if (message) {
    const hint = item?.error?.hint ? ` (${item.error.hint})` : "";
    // Google (Antigravity) asks the account holder to verify the account — «Verify your account to continue.»
    // with the link only in details; without it the person cannot act (2026-11-22).
    const verify = (Array.isArray(item?.error?.details) ? item.error.details : []).map((d) => d?.metadata?.validation_url).find((u) => typeof u === "string" && /^https:\/\/accounts\.google\.com\//.test(u));
    const link = verify ? tr(" — حساب گوگل باید یک بار تأیید شود: این لینک را با همان حساب باز کنید: {link}", { link: verify }) : "";
    return `${String(message)}${hint}${link}`;
  }
  const raw = String(rawText || "").trim();
  if (!raw) return "";
  const titleMatch = raw.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch?.[1]) return titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 240);
  return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
}
