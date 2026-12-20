// A deterministic checkpoint of the middle of a conversation (2026-12-06, phase 3 of the
// token-efficiency upgrade). When providers/openai.mjs compacts a long run, a model writes the
// summary — and a model summary can drop an id, a path, or the fact that a question to the owner
// is still unanswered. This block is built by code from the messages themselves, costs no tokens,
// and goes in FRONT of the model's summary (and stands alone when the summarizer is offline), so
// the things that must survive always do:
//   goal      — the last thing a person asked inside the compacted part
//   resources — URLs, paths, MR numbers, commit-looking ids, branches that were named
//   open asks — a question to a person (ask_owner …) whose answer never came back in this part
//   failures  — the last tool errors
//   confirmed — tool calls that returned without an error (evidence exists; the output is not shown)
// It claims nothing a tool did not return: "confirmed" means "the tool answered", not "it is right".

import { gitPrefix } from "./persona.mjs";

const ASK_TOOLS = new Set(["ask_owner", "ask_requester", "owner_task", "request_full_access", "ask_agent"]);
const MAX_RESOURCES = 40;
const MAX_FAILURES = 6;
const MAX_CONFIRMED = 12;

const URL_RE = /https?:\/\/[^\s"'<>)\]]{4,160}/g;
const PATH_RE = /(?<![\w:/.-])\/(?:[\w.@+-]+\/)+[\w.@+-]+/g;
const MR_RE = /(?<![\w!])![0-9]{1,6}\b/g;
const SHA_RE = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g;
// Branches: this install's chat prefix (persona.mjs gitPrefix: GIT_BRANCH_PREFIX, else the assistant's name) and the usual kinds.
const branchRe = () => new RegExp(`\\b(?:${[...new Set([gitPrefix(), "griffin", "fix", "feat", "feature", "hotfix", "release"])].join("|")})/[\\w.-]{3,60}`, "g");

const textOf = (content) => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => (part?.type === "text" ? part.text || "" : "")).join("\n");
  return "";
};
const clip = (text, max) => {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};
// A turn the harness wrote, not a person: «[تذکر سیستمی] …» nudges (providers/openai.mjs, runner,
// peer checkpoint), the tool-images carrier, an earlier checkpoint. Never the «current goal».
const SYSTEM_TURN = /^\s*\[(?:تذکر|تصویر\/های خروجی ابزار|نقطهٔ بازیابی|راستی‌آزمایی خودکار)/u;
/** The person's own words of a user turn: system nudges joined to it (openai pushUser) are cut off. */
export function personText(body) {
  const text = String(body || "");
  if (SYSTEM_TURN.test(text)) return "";
  const cut = text.search(/\n\n\[(?:تذکر|تصویر\/های خروجی ابزار)/u);
  return cut >= 0 ? text.slice(0, cut) : text;
}
const looksLikeError = (content) => {
  const text = String(content ?? "").trimStart().slice(0, 240);
  return /^error\b|^خطا|"error"\s*:|"isError"\s*:\s*true|^\[?(?:tool )?failed/i.test(text);
};

function addUnique(set, values, limit) {
  for (const value of values) {
    if (set.size >= limit) return;
    set.add(value.slice(0, 160));
  }
}

/** { text, stats } for the messages about to be summarized; text is "" when there is nothing to keep. */
export function buildCheckpoint(messages = []) {
  const resources = new Set();
  const calls = new Map(); // tool_call_id -> { name, args }
  const answered = new Set();
  const failures = [];
  const confirmed = [];
  let goal = "";

  for (const message of messages) {
    const body = textOf(message?.content);
    if (message?.role === "user" && personText(body).trim()) goal = personText(body);
    for (const call of message?.tool_calls || []) {
      calls.set(call?.id, { name: String(call?.function?.name || "?"), args: String(call?.function?.arguments || "") });
    }
    if (message?.role === "tool") answered.add(message.tool_call_id);
    // Resources come from what people and tools said, and from the arguments a call was made with.
    const scan = `${body}\n${(message?.tool_calls || []).map((call) => call?.function?.arguments || "").join("\n")}`.slice(0, 60_000);
    addUnique(resources, scan.match(URL_RE) || [], MAX_RESOURCES);
    addUnique(resources, scan.match(MR_RE) || [], MAX_RESOURCES);
    addUnique(resources, scan.match(branchRe()) || [], MAX_RESOURCES);
    addUnique(resources, scan.match(PATH_RE) || [], MAX_RESOURCES);
    addUnique(resources, scan.match(SHA_RE) || [], MAX_RESOURCES);
    if (message?.role === "tool") {
      const call = calls.get(message.tool_call_id);
      const label = call ? `${call.name}(${clip(call.args, 80)})` : "?";
      if (looksLikeError(body)) failures.push(`${label} → ${clip(body, 120)}`);
      else confirmed.push(label);
    }
  }

  const openAsks = [...calls.entries()]
    .filter(([id, call]) => ASK_TOOLS.has(call.name) && !answered.has(id))
    .map(([, call]) => `${call.name}(${clip(call.args, 160)})`);

  // i18n-ignore-start: checkpoint for the model
  const lines = [];
  if (goal.trim()) lines.push(`هدف فعلی (آخرین درخواست در این بخش): ${clip(goal, 400)}`);
  if (openAsks.length) lines.push(`پرسش‌های بی‌پاسخ (در این بخش جوابی برنگشت — پیش از ادامه وضعیتشان را بسنج): ${openAsks.join("; ")}`);
  if (resources.size) lines.push(`شناسه‌ها و منابع نام‌برده: ${[...resources].join(" ، ")}`);
  if (failures.length) lines.push(`آخرین خطاهای ابزار: ${failures.slice(-MAX_FAILURES).join(" | ")}`);
  if (confirmed.length) lines.push(`فراخوانی‌های بدون خطا (نتیجه‌شان در همان لحظه برگشت؛ خروجی اینجا نیست): ${confirmed.slice(-MAX_CONFIRMED).join("; ")}`);
  return {
    text: lines.length ? `[نقطهٔ بازیابی قطعی — با کد ساخته شد، نه با مدل]\n${lines.join("\n")}` : "",
    stats: { resources: resources.size, openAsks: openAsks.length, failures: failures.length, confirmed: confirmed.length },
  };
  // i18n-ignore-end
}
