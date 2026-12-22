// ask_owner: lets the agent stop and ask the owner a question mid-run. The Cursor SDK has no
// ask mode, so this is a custom tool whose execute() waits for the answer posted from the UI.
// If the tool call is gone by the time the owner answers (run finished, cancelled, restart),
// the caller sends the answer as a normal follow-up message instead.
//
// Peer children (ask_agent): the question is routed to the root chat so the owner sees and
// answers it there. If the root is a scheduler/job chat, nobody is watching — auto-reject.
//
// Audience: who is allowed to answer. Anything that needs permission is for the owner — even in a
// chain a peer agent started, because the peer must never approve its own request. Only a plain
// clarification ("which cluster did you mean?") goes back to the requester, and only when the
// agent says so with audience:"requester". The owner may answer either kind.
//
// onSettled(rootChatId) fires the moment a question stops being open — answered from any
// surface (UI or Telegram), held early, or the run ended — so a caller (integrations manager)
// can delete the mirrored Telegram question and keep only genuinely open ones visible there.

import { randomBytes } from "node:crypto";
import { maskText } from "./redact.mjs";
import { consentText } from "./consent-text.mjs";
import { motherInfo } from "./integrations/mother.mjs";
import { tr } from "./i18n.mjs";
import { stepContext } from "./chat-plan.mjs";

export const ASK_TOOL = "ask_owner";

export const ASK_REQUESTER_TOOL = "ask_requester";

export const OWNER = "owner";
export const REQUESTER = "requester";

// The owner's last «yes» on a conversation (root chat id), kept across restarts: a chain that cannot
// do the approved work itself hands it to his main chat, and that chat starts at once instead of
// waiting for a second click (handoff.mjs; owner 2026-10-28: «بهش دسترسی میدم میگه تو دادی ولی من
// نمیکنم … هی خودم مجبورم … روی دکمه چت جدید بزنم»).
export const OWNER_YES_KEY = (rootChatId) => `owneryes:${rootChatId}`;

/** The owner's answer reads as a yes (consent-text.mjs, Persian or English): a clear consent, or
 *  exactly the first (recommended) option unless it is a no. */
export function ownerSaidYes(answer, options = null) {
  const text = String(answer || "").trim();
  const kind = consentText(text);
  if (kind !== "other") return kind === "yes";
  const first = Array.isArray(options) && options.length ? options[0] : null;
  const label = String(first && typeof first === "object" ? (first.label ?? "") : (first ?? "")).trim();
  return Boolean(label) && label === text && consentText(label) !== "no";
}

/** Who should answer this question. Used both here and by the Telegram bridge, which sees only
 *  the tool.started event (the SDK calls execute() a while later). */
export function audienceFor(chat, args = {}) {
  if (args?.audience === REQUESTER && chat && chat.caller && chat.caller !== OWNER) return REQUESTER;
  return OWNER;
}

/** Whether an open question ({ audience, rootChatId }) is the owner's to answer. audienceFor sees
 *  only the asking chat, and a delegated child's caller is always its parent agent, so a
 *  requester question can sit in a chain where nobody but the owner is there to answer it: his
 *  own chat or the ops room, a Telegram mother chat (it never speaks to the colleague by itself;
 *  manager.onEvent sends its threads' questions to the owner), a team chat with no link left.
 *  The colleague answers only over /mcp (peer:*, peer-tasks) or a linked team chat. The board
 *  and the chat list's «منتظر پاسخ شما» both read this. */
export function ownerAnswers(store, item) {
  if (item?.audience !== REQUESTER) return true;
  const root = store?.getChat?.(item.rootChatId);
  if (!root) return false;
  if (root.caller === OWNER || root.caller === "ops") return true;
  if (root.caller === "team") return Boolean(motherInfo(store, root.id)) || !store.linksForChat?.(root.id)?.length;
  return false;
}

const inputSchema = {
  type: "object",
  properties: {
    question: {
      type: "string",
      description:
        "One short question in everyday Persian, the way you would ask a colleague out loud: who wants what, what you would do, OK? — e.g. «خانم تهرانی می‌خوان … ؛ برای این کار باید روی گیت‌وی cilium یه route اضافه کنم. اوکیه؟». No table/column/pod/tool names, IDs or JSON; the detail goes in `detail` or lives in the chat link.", // i18n-ignore: tool description for model
    },
    detail: {
      type: "string",
      description: "What the owner must see before deciding, in full: the draft, table or data that would go out. Only the owner sees it (up to 4000 characters).",
    },
    options: {
      type: "array",
      maxItems: 6,
      description: "2-6 concrete choices; put the recommended one first. Omit for a free-text answer.",
      items: {
        type: "object",
        properties: {
          label: { type: "string", description: "short choice label" },
          description: { type: "string", description: "what choosing it means" },
        },
        required: ["label"],
        additionalProperties: false,
      },
    },
    multiSelect: { type: "boolean", description: "owner may pick several options" },
    audience: {
      type: "string",
      enum: [OWNER, REQUESTER],
      description:
        "Who answers. Default \"owner\": anything that needs permission, approval, or a decision about access — the requester may never approve their own request. Use \"requester\" only for a plain clarification about what they meant.",
    },
  },
  required: ["question"],
  additionalProperties: false,
};

const requesterSchema = {
  ...inputSchema,
  properties: Object.fromEntries(Object.entries(inputSchema.properties).filter(([key]) => key !== "audience" && key !== "detail")),
};

// «با kube_secret بخوانم یا kube_exec؟» is the agent's call, never a person's. 2026-10-06: a
// sub-agent sent exactly that to a colleague's agent mid-task. A tool name (lowercase snake_case
// with a known prefix) in the question or options means the agent is outsourcing a tool choice.
// A secret key name is not one: «gitlab__token» (double underscore) stopped a real question to Ms.
// Mahla on 2026-10-30.
const TOOL_NAME_RE = /\b(?:kube|infisical|debug|pg|gitlab|arvan|nsin|mikrotik|s3|grafana|dns|http|tls|telegram|knowledge|jobs)_[a-z][a-z_]*\b/;
export function toolChoiceQuestion(args) {
  const text = [args?.question, ...(Array.isArray(args?.options) ? args.options.map((o) => o?.label ?? o) : [])].join("\n");
  return TOOL_NAME_RE.test(String(text));
}
const TOOL_CHOICE_REFUSAL = {
  isError: true,
  content: [{ type: "text", text: "انتخاب ابزار یا مسیر کار با خودت است، نه با آدم‌ها — بهترین گزینه را بزن و ادامه بده؛ اگر واقعاً مانعی هست، همان مانع را در جواب نهایی بگو." }], // i18n-ignore: tool result for model
};

// Told at the moment it matters: 2026-11-05 the owner answered «first show me», and the agent wrote the
// payslip as its text, which went to the requester while the owner heard nothing.
const PEER_ASK_NOTE =
  "Your text reaches the requester as soon as your turn ends, and the owner is not told about it. Text from before this question does not reach them, so write the answer in full. " +
  "If the owner wants to see something first, do not write it: ask_owner again with it in `detail`, and write it only after they agree.";

const OPS_ASK_MS = 30 * 60_000;

// Typed plan approval (config PLAN_APPROVAL): free text on a plan is often a
// change request, so only these exact words approve.
const PLAN_APPROVAL_WORDS = new Set(["برو", "تأیید", "مرج کن", "go", "approve"]); // i18n-ignore: words that parse answers
export function isPlanApprovalText(text) {
  return PLAN_APPROVAL_WORDS.has(String(text || "").trim().toLowerCase());
}

// ownerJobApprovals(rootChatId): true for a job chain the owner wrote himself, run with his tools
// (jobs/owner-jobs.mjs, a job in an asking mode). Its guard approvals reach him like the ops
// room's critical question — with the same timeout, never answered for him; every other question
// of a job chain is still refused.
export function createAsks({ store = null, onSettled = () => {}, log = console, ownerJobApprovals = () => false, ownerJobAskMs = OPS_ASK_MS } = {}) {
  const pending = new Map(); // targetChatId -> [{ id, question, audience, resolve, sourceChatId, mirrorIds, … }]
  // Answers that arrived while the question card was visible but the SDK had not called execute() yet
  // (seen up to 12 minutes on 2026-09-15). The next question of that run takes it immediately.
  const early = new Map(); // targetChatId -> answer
  const listeners = new Map(); // targetChatId -> Set<() => void>, woken when a question starts waiting
  // The last settled owner question per chat, for the nag guard: re-asking something just answered
  // gets the previous answer back instead of buzzing the owner again (2026-09-29: a merge approval
  // was re-asked seven times over four hours, each in fresh wording).
  const NAG_MS = Math.max(0, Number(process.env.GRIFFIN_ASK_NAG_MS) || 5 * 60 * 1000);
  const settled = new Map(); // targetChatId -> { question, answer, at }

  // Token overlap between two questions: Persian digits normalized, words ≥ 3 chars plus numbers,
  // common filler dropped. The re-asked variants of one approval share its identifiers
  // (MR, 966, finmodel, مرج …) while a genuinely different question does not; and when both
  // questions carry numbers, different numbers mean different changes — never a nag match.
  const STOP = new Set(["شود", "است", "بود", "میشود", "میکنید", "دوباره", "هنوز", "باز", "برای", "را", "از", "با", "که", "این", "آن", "همان", "بشه", "کن", "کنید", "what", "the"]); // i18n-ignore: stopwords for matching
  function tokens(text) {
    const norm = String(text || "")
      .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
      .replace(/[؟?!.،؛:«»"']/g, " ")
      .toLowerCase();
    const out = new Set(
      (norm.match(/[a-z0-9_\u0600-\u06FF]+/g) || []).filter((t) => (t.length >= 3 || /^\d+$/.test(t)) && !STOP.has(t)),
    );
    return [...out];
  }
  function similar(a, b) {
    const A = tokens(a);
    const B = tokens(b);
    if (!A.length || !B.length) return false;
    const numsOf = (ts) => new Set(ts.filter((t) => /^\d+$/.test(t)));
    const na = numsOf(A);
    const nb = numsOf(B);
    if (na.size && nb.size) {
      for (const n of na) if (!nb.has(n)) return false;
    }
    let hit = 0;
    for (const t of A) if (B.includes(t)) hit += 1;
    return hit / Math.min(A.length, B.length) >= 0.5;
  }

  function targetOf(chatId) {
    if (!store?.rootChatId) return chatId;
    return store.rootChatId(chatId);
  }

  // The owner's main page lists open questions; every change of that list wakes it.
  const changed = (target) => store?.bus?.emit?.("chats", { type: "ask", chatId: target });

  function rootIsUnwatched(rootId) {
    const root = store?.getChat?.(rootId);
    if (!root) return false;
    // The ops room is unattended too, but in "critical" mode its question is the one thing that must
    // reach the owner (2026-10-08: «S3 آسیا ظرف ۲۴ ساعت پر می‌شود» died here). It asks, with a timeout.
    return root.caller === "scheduler" || Boolean(root.job_id);
  }

  function enqueue(chatId, question, args = {}) {
    const target = targetOf(chatId);
    const rootRow = store?.getChat?.(target);
    const isMemberChat = String(rootRow?.caller || "").startsWith("user:");
    if (isMemberChat && args.via === "guard") {
      return Promise.resolve({
        answered: false,
        reason: "این عملیات فقط با مجوز مدیر نصب (Owner) مجاز است و برای حساب کاربر عضو غیرفعال است.", // i18n-ignore: reason for the model
      });
    }
    const audience = isMemberChat || args.audience === REQUESTER ? REQUESTER : OWNER;
    const ownerJobApproval = args.via === "guard" && rootIsUnwatched(target) && Boolean(ownerJobApprovals(target));
    if ((rootIsUnwatched(target) && !ownerJobApproval) || (args.via === "guard" && rootRow?.caller === "ops")) {
      return Promise.resolve({
        answered: false,
        reason: "nobody is watching this chain (scheduler/job/ops root) — decide yourself or refuse",
      });
    }
    // An answer held for another question is never a plan approval.
    if (early.has(target) && args.via !== "plan") {
      const answer = early.get(target);
      early.delete(target);
      return Promise.resolve(answer);
    }

    // Everything from here reaches chat timelines and Telegram (ask.pending is what the messenger
    // bridge delivers from): mask at the source. 2026-09-27: a GitLab glpat- travelled to the
    // owner's Telegram inside a model-written approval question.
    question = maskText(String(question || ""));

    // Nag guard: an owner-audience question that matches one just answered is refused with the
    // previous answer in hand — never auto-accepted (a similar-looking different change must never
    // inherit a yes), the model applies the owner's real answer through the guarded call or asks a
    // genuinely different question.
    const prior = settled.get(target);
    if (NAG_MS && audience === OWNER && args.via !== "guard" && args.via !== "plan" && args.via !== "elicit" && !args.detail && prior && Date.now() - prior.at < NAG_MS && similar(question, prior.question)) {
      const mins = Math.max(1, Math.round((Date.now() - prior.at) / 60_000));
      log?.log?.(`[ask] ${target.slice(0, 8)} nag guard: similar question answered ${mins}m ago — refusing the duplicate`);
      return Promise.resolve({
        answered: false,
        duplicate: true,
        reason: `این سؤال ${mins} دقیقه پیش جواب گرفته: «${String(prior.answer?.answer || "").slice(0, 160)}». همان جواب معتبر است و دوباره پرسیدن ممنوع — اگر منظورت همان کار قبلی است، ابزارش را صدا بزن (تأییدش را خود سیستم می‌پوشاند)؛ اگر واقعاً سؤال/تغییر دیگری است، جزئیات متمایزش را واضح بنویس و یک‌بار بپرس.`, // i18n-ignore: reason for the model
      });
    }
    const options = Array.isArray(args.options)
      ? args.options.map((option) =>
          option && typeof option === "object"
            ? { ...option, label: maskText(String(option.label ?? "")), ...(option.description ? { description: maskText(String(option.description)) } : {}) }
            : option,
        )
      : args.options;
    const detail = args.detail ? maskText(String(args.detail)).slice(0, 4000) : null;
    args = { ...args, options };

    // Every open question has its own id: the main page, the in-chat card and a Telegram button
    // each settle exactly that one, never "whatever is first in the queue". 8 hex also fits the
    // Telegram callback id (6–16 hex), so the bridge reuses it.
    const mirrorIds = [];
    const item = {
      id: randomBytes(4).toString("hex"),
      at: Date.now(),
      via: args.via || null,
      // Decided now, not when it is answered: the live setting may change in between (index.mjs
      // onSettled skips the chain blessing for these).
      ownerJobApproval,
      multiSelect: Boolean(args.multiSelect),
      question,
      audience,
      sourceChatId: chatId,
      mirrorIds,
      by: null,
      options: Array.isArray(options) ? options : null,
      detail,
      // An approval asked while a plan runs names its step («گام ۴ · …»; chat-plan.mjs stepContext).
      step: args.via === "guard" ? stepContext(store, target) : null,
    };

    // Mirror the question onto the root chat so AskCard appears where the owner is looking.
    // started and done share one callId, so the mirrored card closes when it is answered. An MCP
    // server's question (via "elicit") has no tool call of its own: its card is made the same way, and
    // so is one a tool asks inside its own call (ownCard: request_full_access showed only its spinner,
    // the buttons were on the main page alone; a colleague's owner sat waiting, 2026-11-05).
    const link = args.via === "elicit" && typeof args.link === "string" && /^https?:\/\//i.test(args.link) ? args.link : null;
    if (store && (target !== chatId || args.via === "elicit" || args.ownCard)) {
      const started = store.appendEvent(target, null, "tool.started", {
        callId: `peer-ask-${item.id}`,
        name: ASK_TOOL,
        args: { question, options: args.options, multiSelect: args.multiSelect, audience, askId: item.id, ...(args.via ? { via: args.via } : {}), ...(detail ? { detail } : {}), ...(link ? { link } : {}), ...(args.header ? { header: String(args.header).slice(0, 40) } : {}), ...(item.step ? { step: item.step } : {}) },
        fromChatId: chatId,
      });
      mirrorIds.push(started.id);
    }

    return new Promise((resolve) => {
      if (!pending.has(target)) pending.set(target, []);
      Object.assign(item, {
        resolve: (answer) => {
          if (store && mirrorIds.length) {
            store.appendEvent(target, null, "tool.done", {
              callId: `peer-ask-${item.id}`,
              name: ASK_TOOL,
              args: { question, options: args.options, multiSelect: args.multiSelect, askId: item.id },
              result: answer,
              answeredBy: item.by || null,
              fromChatId: chatId,
            });
          }
          resolve(answer);
        },
      });
      pending.get(target).push(item);
      // The messenger bridge delivers from this, not from tool.started: providers that stream
      // tool arguments (openai/Z.ai) log tool.started with empty args, so no question ever reached
      // Telegram after 2026-09-24's engine switch. This carries the real text and audience.
      store?.appendEvent?.(target, null, "ask.pending", {
        question, options: args.options, multiSelect: args.multiSelect, audience, fromChatId: chatId, askId: item.id, via: item.via, ...(detail ? { detail } : {}), ...(item.step ? { step: item.step } : {}),
      });
      changed(target);
      for (const wake of listeners.get(target) || []) wake();
      // An ops-room question must not park the room forever: no answer in OPS_ASK_MS → the run goes
      // on and records the decision as waiting for the owner.
      if (ownerJobApproval) {
        setTimeout(() => {
          const queue = pending.get(target);
          const at = queue?.indexOf(item) ?? -1;
          if (at < 0) return;
          queue.splice(at, 1);
          if (!queue.length) pending.delete(target);
          item.resolve({ answered: false, reason: `no answer from the owner in ${Math.round(ownerJobAskMs / 60_000)} minutes — not approved` });
          // Close the mirrored Telegram question too: it can no longer be answered.
          onSettled(target, { cancelled: true, askId: item.id, by: null, question: item.question, options: item.options });
          changed(target);
        }, ownerJobAskMs).unref?.();
      } else if (store?.getChat?.(target)?.caller === "ops") {
        setTimeout(() => {
          const queue = pending.get(target);
          const at = queue?.indexOf(item) ?? -1;
          if (at < 0) return;
          queue.splice(at, 1);
          if (!queue.length) pending.delete(target);
          item.resolve({ answered: false, reason: "no answer from the owner in 30 minutes — record it in triage as waiting for him and go on" });
          changed(target);
        }, OPS_ASK_MS).unref?.();
      }
    });
  }

  // Which open question an answer is for: by id when the surface knows it, else by its text, and
  // the oldest only when neither came with the answer. A stale id or a text that matches nothing
  // settles nothing — that question was answered elsewhere or its run ended, and the answer must
  // never land on another open question (a guard approval would read it as a yes).
  function settle(chatId, text, { by = OWNER, askId = null, question = null } = {}) {
    const target = targetOf(chatId);
    const queue = pending.get(target);
    if (!queue?.length) return false;
    let index = 0;
    const asked = question ? maskText(String(question)).trim() : "";
    if (askId) {
      index = queue.findIndex((item) => item.id === askId);
      if (index < 0) return false;
    } else if (asked) {
      index = queue.findIndex((item) => item.question.trim() === asked);
      if (index < 0) return false;
    }
    const next = queue[index];
    // A question for the owner can only be settled by the owner: the peer agent that asked for
    // the work must not be able to approve it by answering its own task's question.
    if (next.audience === OWNER && by !== OWNER) return false;
    queue.splice(index, 1);
    if (!queue.length) pending.delete(target);
    next.by = by;
    next.resolve(text);
    if (text?.answered) {
      // Who answered an approval matters after the fact; without this the log cannot say whether
      // the owner tapped it or the requester replied.
      log?.log?.(`[ask] ${target.slice(0, 8)} ${next.audience} question answered by ${by}: ${String(text.answer || "").slice(0, 80)}`);
    }
    // by/question/options let a caller (the guard's owner-answer bridge) tell an approval apart
    // from a clarification without re-reading the event log.
    if (text?.answered) settled.set(target, { question: next.question, answer: text, at: Date.now() });
    if (text?.answered && next.audience === OWNER && by === OWNER && ownerSaidYes(text.answer, next.options)) {
      store?.setKv?.(OWNER_YES_KEY(target), { question: next.question, answer: String(text.answer || "").slice(0, 300), at: new Date().toISOString() });
    }
    onSettled(target, {
      answer: text?.answered ? text.answer : null,
      cancelled: !text?.answered,
      by,
      ownerJobApproval: Boolean(next.ownerJobApproval),
      askId: next.id,
      question: next.question,
      options: next.options,
    }); // no longer open — e.g. close the mirrored Telegram message
    changed(target);
    return true;
  }

  return {
    tool(chatId) {
      return {
        description:
          "Ask the owner a question and wait for the answer. Use it when the request is ambiguous, when several reasonable paths exist, or before a risky/irreversible action. Do not use it for things you can find out with other tools.",
        inputSchema,
        async execute(args) {
          const question = String(args?.question || "").trim();
          if (!question) return { isError: true, content: [{ type: "text", text: "question is required" }] };
          if (toolChoiceQuestion(args)) return TOOL_CHOICE_REFUSAL;
          const audience = audienceFor(store?.getChat?.(chatId), args || {});
          const answer = await enqueue(chatId, question, { ...(args || {}), audience });
          const toPeer = audience === OWNER && answer?.answered && String(store?.getChat?.(chatId)?.caller).startsWith("peer:");
          return { content: [{ type: "text", text: JSON.stringify(toPeer ? { ...answer, note: PEER_ASK_NOTE } : answer) }] };
        },
      };
    },

    // Talking to whoever asked (a colleague's agent over /mcp, a teammate in a coverage chat)
    // instead of the owner. Real work often needs a word with them — which namespace, which
    // repo, is this the app you meant — and that is not the owner's question. In the owner's own
    // chats there is nobody else to ask, so it is the same as ask_owner.
    requesterTool(chatId) {
      return {
        description:
          "Ask the person or agent who sent this request a question and wait for their answer. Use it for anything only they can answer: what they meant, which system/app/branch, what they already tried. Never use it to get permission — approval and access decisions go to the owner with ask_owner.",
        // Built without the audience key at all: the SDK serializes the schema through protobuf,
        // where a present-but-undefined property is a decode error, not an omission.
        inputSchema: requesterSchema,
        async execute(args) {
          const question = String(args?.question || "").trim();
          if (!question) return { isError: true, content: [{ type: "text", text: "question is required" }] };
          if (toolChoiceQuestion(args)) return TOOL_CHOICE_REFUSAL;
          const audience = audienceFor(store?.getChat?.(chatId), { audience: REQUESTER });
          const answer = await enqueue(chatId, question, { ...(args || {}), audience });
          return { content: [{ type: "text", text: JSON.stringify(answer) }] };
        },
      };
    },

    // Same waiting mechanism for tools that need the owner's go-ahead (e.g. telegram_send); resolves with
    // { answered, answer, selected } or { answered: false, reason }.
    // The options travel with the question: a delegated child's confirm is delivered from its
    // mirror on the root chat, and without them it reached Telegram with no buttons.
    // detail: the literal call (a shell command) the card shows folded under the question.
    confirm(chatId, { question, options = [{ label: tr("بله") }, { label: tr("نه") }], detail = null }) {
      // via:"guard" — the guard's own approval flow manages its own repeats (decision cache +
      // unanswered map), so the nag guard must not swallow its questions.
      return enqueue(chatId, String(question || ""), { audience: OWNER, options, via: "guard", detail });
    },

    // Claude Code's plan approval (ExitPlanMode in plan mode; config PLAN_APPROVAL, providers/claude.mjs).
    // via:"plan" — a revised plan shown again after «Keep planning» must reach the owner, so the nag
    // guard leaves it alone; approvePlanByText finds it by this mark.
    // An MCP server asks the owner (Claude Code elicitation): a sign-in link (link) or
    // a form field. Its own card in the chat; resolves like confirm.
    elicit(chatId, { question, options, link = null, header = null }) {
      return enqueue(chatId, String(question || ""), { audience: OWNER, options, link, header, via: "elicit" });
    },

    plan(chatId, { question, options }) {
      return enqueue(chatId, String(question || ""), { audience: OWNER, options, via: "plan" });
    },

    // The owner typed an exact approval word (isPlanApprovalText) while a plan card is open — callers
    // check the sender is the owner. Only a plan card of the SAME chat the word was typed in, and only
    // when exactly one is open there; never a child's plan mirrored into the chain.
    approvePlanByText(chatId, text) {
      if (!isPlanApprovalText(text)) return false;
      const plans = (pending.get(targetOf(chatId)) || []).filter((item) => item.via === "plan" && item.sourceChatId === chatId);
      if (plans.length !== 1) return false;
      const [card] = plans;
      const label = card.options?.[0]?.label || String(text).trim();
      return settle(chatId, { answered: true, answer: label, selected: [label] }, { by: OWNER, askId: card.id });
    },

    // «رد» on a draft plan (chat-plan.mjs): every plan card open in this chat gets the no, with his note.
    keepPlanning(chatId, note) {
      const cards = (pending.get(targetOf(chatId)) || []).filter((item) => item.via === "plan" && item.sourceChatId === chatId);
      return cards.map((card) => settle(chatId, { answered: true, answer: String(note), selected: [] }, { by: OWNER, askId: card.id })).some(Boolean);
    },

    // Returns true when a waiting tool call received the answer. `by` says who answered: the
    // owner (UI or their Telegram) or the requester (a peer agent replying to its own task).
    // stepGrant: «برای بقیهٔ همین نصب دیگر نپرس» was ticked on an approval card (guard.mjs grants the step).
    answer(chatId, { answer, selected = [], by = OWNER, askId = null, question = null, stepGrant = false }) {
      return settle(chatId, { answered: true, answer: String(answer || ""), selected, ...(stepGrant ? { stepGrant: true } : {}) }, { by, askId, question });
    },

    // Every open question of every chain, oldest first (the owner's main page reads this).
    list() {
      const out = [];
      for (const [rootChatId, queue] of pending) {
        for (const item of queue) {
          out.push({
            id: item.id,
            rootChatId,
            sourceChatId: item.sourceChatId,
            question: item.question,
            options: item.options,
            multiSelect: item.multiSelect,
            ...(item.detail ? { detail: item.detail } : {}),
            ...(item.step ? { step: item.step } : {}),
            audience: item.audience,
            via: item.via,
            at: item.at,
          });
        }
      }
      return out.sort((a, b) => a.at - b.at);
    },

    // Any question only the owner answers is open on this chain — not just the queue head: a
    // colleague's clarification ahead of it must not hide an approval waiting for him.
    ownerWaiting(chatId) {
      // The chat list asks this for every row; with nothing open no row needs its root looked up.
      if (!pending.size) return false;
      const target = targetOf(chatId);
      return Boolean(pending.get(target)?.some((item) => ownerAnswers(store, { audience: item.audience, rootChatId: target })));
    },

    // Who may answer the question currently open on this chain (null when none is open).
    audienceOf(chatId) {
      if (!pending.size) return null;
      return pending.get(targetOf(chatId))?.[0]?.audience || null;
    },

    // Keep an answer for the question that is about to start waiting in this run.
    holdEarly(chatId, { answer, selected = [] }) {
      const target = targetOf(chatId);
      early.set(target, { answered: true, answer: String(answer || ""), selected });
      onSettled(target, { answer: String(answer || "") }); // answered already, even though the tool hasn't picked it up yet
    },

    // Called when a run ends: releases waiting questions and returns an early answer nobody took.
    cancel(chatId) {
      const target = targetOf(chatId);
      // Only questions this chat itself raised. A parent ending its turn (delegate hands the work
      // to a child and returns) must not cancel the question its child is still waiting on —
      // seen live 2026-09-21: an approval that had just reached the owner's Telegram was killed
      // two minutes later because the parent finished its turn.
      const queue = pending.get(target) || [];
      const keep = [];
      let cancelled = false;
      const released = [];
      for (const item of queue) {
        if (item.sourceChatId === chatId) {
          item.resolve({ answered: false, reason: "the question closed without an answer (the run was stopped or the server restarted) — this is NOT a refusal; if the step is still needed, ask again once with ask_owner" });
          cancelled = true;
          released.push(item);
        } else keep.push(item);
      }
      if (keep.length) pending.set(target, keep);
      else pending.delete(target);
      // Others of the chain stay open: close only these, each by its id.
      if (keep.length) {
        for (const item of released) onSettled(target, { cancelled: true, askId: item.id, by: null, question: item.question, options: item.options });
      }
      if (cancelled) changed(target);
      const leftover = early.get(target) || null;
      if (chatId === target || cancelled) early.delete(target);
      // Only tell the bridge the chain is quiet when nothing of it is open any more.
      if (!keep.length) onSettled(target, { cancelled });
      return leftover;
    },

    // The UI shows the question as soon as the model starts the tool call, but the SDK runs
    // execute() only after its MCP round trip (about a minute on the capsule). An answer in that
    // gap waits here for the question instead of becoming a duplicate follow-up run.
    // question: wait for exactly that one (a card's own question while another of the chain is open).
    waitForQuestion(chatId, { timeoutMs = 120_000, stillActive = () => true, pollMs = 1_000, question = null } = {}) {
      const target = targetOf(chatId);
      const asked = question ? maskText(String(question)).trim() : "";
      const ready = () => (pending.get(target) || []).some((item) => !asked || item.question.trim() === asked);
      if (ready()) return Promise.resolve(true);
      return new Promise((resolve) => {
        const set = listeners.get(target) || new Set();
        listeners.set(target, set);
        let timer;
        let poll;
        const done = (value) => {
          clearTimeout(timer);
          clearInterval(poll);
          set.delete(wake);
          if (!set.size) listeners.delete(target);
          resolve(value);
        };
        const wake = () => {
          if (ready()) done(true);
        };
        set.add(wake);
        timer = setTimeout(() => done(false), timeoutMs);
        poll = setInterval(() => {
          if (!stillActive()) done(false);
        }, pollMs);
      });
    },

    isWaiting(chatId) {
      return Boolean(pending.get(targetOf(chatId))?.length);
    },
  };
}
