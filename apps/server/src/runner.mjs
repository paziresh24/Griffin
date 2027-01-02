import { randomUUID } from "node:crypto";
import { genv } from "./env.mjs";
import { eventsFromUpdate } from "./updates.mjs";
import { WAKE_TOOLS, followThroughNudge, leavesWorkOpen } from "./follow-through.mjs";
import { DESIGN_GATE_ROUNDS, designGateNudge, mergeDesign, newDesignState, nextDesignRound, observeDesign } from "./design-gate.mjs";
import { inertText, maskText } from "./redact.mjs";
import { fileMeta, forEngine, isInline, keepOnDisk, mergeMessages, toSdkMessage } from "./attachments.mjs";
import { expandExtensionSlash, expandSlash } from "./slash-commands.mjs";
import { ASK_TOOL } from "./asks.mjs";
import { rootCallerOf } from "./agents/profiles.mjs";
import { explainEgress } from "./egress-down.mjs";
import { colleagueCaller, fullAccessLive } from "./colleague-access.mjs";
import { UPGRADE_TOOL, upgradeNote } from "./model-upgrade.mjs";
import { currentLang, num, tr } from "./i18n.mjs";
import { endedTask } from "./task-notes.mjs";
import { rememberWindow } from "./model-window.mjs";
import { accountMoveNote, doneTools, droppedNote, ENGINE_UNAVAILABLE, resetFromText, FALLBACK_KEY, FALLBACK_OFFERS_KEY, fallbackNote, fallbackQuestion, saidStepDownApprove, saidStepDownWait, saidWait, saidYes, STEPDOWN_OFFERS_KEY, stepDownQuestion, storableMessage, withLeadNote } from "./plan-fallback.mjs";

// Kept messages: the owner's message whose run ended in an error before anything
// reached them (no text, no tool) is kept in the store's kv, oldest first, until a retry gets
// through or the owner deletes it. A newer message joins the end of that FIFO, never jumps it.
// After MAX_KEPT_RETRIES failed retries a kept message is no longer retried on its own and stops
// holding newer ones back; «دوباره», «حل شد» and «بستن» still work.
export const MAX_KEPT_RETRIES = 3;
const keptKey = (chatId) => `kept:${chatId}`;
export function keptList(store, chatId) {
  const value = store.getKv?.(keptKey(chatId));
  return Array.isArray(value) ? value : [];
}
// What the thread shows: ids only, oldest first (a delete names one by id, never by position).
export const keptIds = (store, chatId) => keptList(store, chatId).map((k) => k.id);

// Restart resume: what a chat was doing survives the process. runq:<chat> holds the
// turn in flight (its own message text and the «در صف» events it carries) and the messages queued
// behind it; resume:pending lists, oldest first, the chats to pick up after the next boot — the
// ones our own graceful stop cut (a deploy) and the ones a crash left `running`.
const runqKey = (chatId) => `runq:${chatId}`;
const RESUME_KEY = "resume:pending";
const resumesKey = (chatId) => `resumes:${chatId}`;
// Config CLAUDE_BACKGROUND_TASKS: { chatId: [task] } of the background tasks running now.
export const BG_TASKS_KEY = "background-tasks";
// { chatId: { crons, at } } of the wake-ups (ScheduleWakeup, CronCreate, /loop) kept sessions hold:
// a restart ends those processes and their wake-ups with them, so the boot says so and continues.
export const WAKEUPS_KEY = "session-wakeups";
const WAKEUP_RESTORE_MS = Math.max(0, Number(process.env.GRIFFIN_WAKEUP_KEEP_HOURS ?? 24)) * 3_600_000;

// The continue after a restart ended a chat's background tasks: nothing else would wake it, however
// much the turn promised to report them. Not blindly again: a task's work may be half done.
export function lostTasksPrompt(names = []) {
  const lines = names.slice(0, 12).map((name) => `- «${String(name).slice(0, 400)}»`);
  return (
    "[ادامه پس از ری‌استارت سرور — این پیام را سیستم فرستاده، نه Owner]\n" + // i18n-ignore: prompt for the model
    `این کارهای پس‌زمینهٔ این گفتگو با ری‌استارت متوقف شدند و نتیجه‌شان دیگر نمی‌رسد:\n${lines.join("\n")}\n` + // i18n-ignore: prompt for the model
    "اگر هنوز لازم است، اول ببین هر کدام کجا مانده و بعد از همان‌جا ادامه بده یا دوباره راهش بینداز و نتیجه را بگو؛ کور تکرارش نکن. اگر دیگر لازم نیست، یک خط بگو و رهایش کن." // i18n-ignore: prompt for the model
  );
}

// The continue after a restart wiped a chat's wake-ups : re-arm or do them now.
export function lostWakeupsPrompt(crons = []) {
  const lines = (Array.isArray(crons) ? crons : []).slice(0, 12).map((cron) => `- ${cron.schedule ? `«${cron.schedule}» ` : ""}${cron.recurring ? "(تکرارشونده) " : ""}«${String(cron.prompt || "بی‌متن").slice(0, 400)}»`);
  return (
    "[ادامه پس از ری‌استارت سرور — این پیام را سیستم فرستاده، نه Owner]\n" + // i18n-ignore: prompt for the model
    `این بیدارباش‌های زمان‌بندی‌شدهٔ این گفتگو (ScheduleWakeup / CronCreate / /loop) با ری‌استارت پاک شدند و دیگر خودشان اجرا نمی‌شوند:\n${lines.join("\n")}\n` + // i18n-ignore: prompt for the model
    "هر کدام که هنوز لازم است را با همان ابزار و همان متن دوباره زمان‌بندی کن؛ اگر موعدش گذشته، همین حالا انجامش بده و نتیجه را بگو. اگر دیگر لازم نیست، یک خط بگو و رهایش کن." // i18n-ignore: prompt for the model
  );
}
// ponytail: continues per chat per hour, so a turn that kills the process cannot restart-loop it;
// any new message to the chat resets the count.
const MAX_RESUMES = 3;
const RESUME_GAP_MS = 15_000;

// Continue after the plan limit resets (the desktop app's «Auto-continue when limits
// reset»): a run the limit stopped, with no other engine to move to, continues by itself a minute
// after the reset time — at most MAX_LIMIT_RESUMES tries in a row. Kept in the store's kv so a
// restart does not forget the wait; any message of the owner or a Stop ends it.
export const MAX_LIMIT_RESUMES = 3;
export const MAX_LIMIT_HOPS = 64;
const LIMIT_RESUME_SLACK_MS = 60_000;
// A weekly limit is waited for too (owner 2026-12-21: a run the limit stopped is the system's job,
// not a card per chat on his board); a reset further than this is a wrong date, not a wait.
const LIMIT_RESUME_MAX_WAIT_MS = 8 * 24 * 60 * 60_000;
const LIMIT_RESUME_KEY = "limit-resume";
// What a chat's last turn sent ({ tokens, window, provider, model }): read before its next turn (compactDue).
const CTX_KEY = "ctx:";
export const WAKE_REFUSED_TEXT = "(خودکار) نوبتی که بعد از تمام شدن یک کار پس‌زمینه خودت شروع کردی بی‌جواب ماند. ببین کارهای پس‌زمینه کجا مانده‌اند؛ هر کدام با سقف حساب یا خطا ایستاده از همان‌جا ادامه بده و نتیجه را بگو."; // i18n-ignore: prompt for the model
export const LIMIT_RESUME_TEXT = "(خودکار) سقف مصرف باز شد. از همان‌جا که کار ماند ادامه بده."; // i18n-ignore: prompt for the model
const clock = (ms) => new Intl.DateTimeFormat(currentLang() === "fa" ? "fa-IR" : "en-US", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
// A reset more than a day away is said with its weekday («Monday 09:00»), not as a bare hour.
const when = (ms) => (ms - Date.now() > 20 * 60 * 60_000 ? new Intl.DateTimeFormat(currentLang() === "fa" ? "fa-IR" : "en-US", { weekday: "long", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)) : clock(ms));
// Kept messages of a chat nobody types in (a job's run, a colleague's mother chat, a turn the
// assistant started itself) are sent again by themselves after these pauses, one per failure;
// after the last one the chat shows on the owner's board (owner 2026-12-21: «200–300 of these»).
export const KEPT_BACKOFF_MS = [2 * 60_000, 15 * 60_000, 60 * 60_000];
// An older kept message is not retried any more: the board files it under «older» (inbox.mjs).
export const KEPT_RETRY_MAX_AGE_MS = 3 * 24 * 60 * 60_000;

// The composer's «/» list (Claude Code's commands and skills): name, description, argument hint.
export const COMMANDS_KEY = "slash-commands";
export function publicCommands(list) {
  if (!Array.isArray(list)) return null;
  return list
    .filter((c) => c && typeof c.name === "string" && c.name)
    .slice(0, 500)
    .map((c) => ({
      name: c.name.slice(0, 100),
      description: String(c.description || "").replace(/\s+/g, " ").trim().slice(0, 300),
      argumentHint: String(c.argumentHint || "").slice(0, 100),
      ...(Array.isArray(c.aliases) && c.aliases.length ? { aliases: c.aliases.filter((a) => typeof a === "string").slice(0, 10) } : {}),
    }));
}

// The suggested next message shown in the composer (Claude's prompt suggestions): one short line.
export const MAX_SUGGESTION_CHARS = 300;
const FAST_KEY = (chatId) => `fast:${chatId}`;
export const fastWanted = (store, chatId) => store.getKv?.(FAST_KEY(chatId)) === true;
export const setFastWanted = (store, chatId, on) => (on ? store.setKv(FAST_KEY(chatId), true) : store.deleteKv(FAST_KEY(chatId)));

// A chat the owner types into in the app: not a job's, a delegated subtask, a side chat, a
// colleague's thread or a chat linked to a messenger.
export function ownerTyped(store, chat) {
  if (!chat || (chat.caller || "owner") !== "owner" || chat.job_id || chat.parent_chat_id || chat.side_of || chat.person_id) return false;
  // A chat that does not exist yet (GET /api/agents asks which engine a new chat of an agent would
  // run on) has no links; binding an undefined id made the whole agents page answer «internal error».
  if (!chat.id) return true;
  return !store.linksForChat?.(chat.id)?.length;
}

export class BusyError extends Error {
  constructor() {
    super("run already active for this chat");
    this.code = "busy";
  }
}

const RETRYABLE = /network request failed|fetch failed|ECONNRESET|ETIMEDOUT|UND_ERR|socket hang up/i;
const AGENT_BUSY = /already has active run|AgentBusyError|another turn is already in progress/i;
// Claude Code on a vendor's endpoint (Synthetic, Z.ai …) is not Anthropic: its API rejects the `document`
// block of a PDF with a 400 on every send (2026-12-12), so such an engine gets the text notice instead.
const pdfKind = (provider) => (provider?.endpoint ? "claude-endpoint" : provider?.kind);
const AGENT_GONE = /agent_not_found|AgentNotFoundError|not found/i;
// The engine refused the resumed session's own history (a session another provider/account wrote:
// thinking/document/tool blocks this endpoint's schema does not know). A fresh session seeded with
// the conversation's text goes on (owner 2026-12-12: changing the model after a provider error).
export const HISTORY_REJECTED = /Request failed validation|did not match any option in the schema|\.messages\[\d+\]\.content|Invalid [`'"]?signature[`'"]? in [`'"]?thinking|thinking[`'"]? blocks? .{0,40}cannot be modified|unexpected [`'"]?tool_use_id|tool_use. ids? were found without|tool_result.{0,40}(must|without)/i;

// A run producing no event for this long is treated as stuck — most commonly a native SDK
// subagent tool call (e.g. `task`) that gives us zero progress signal for as long as it runs and
// can simply hang. sweepStale() cancels it. If even that gets no reply within FORCE_MS (the SDK
// connection itself is wedged), the run is finalized locally anyway: we cannot un-stick a promise
// we are awaiting, but the rest of the system (healthz activeRuns, the UI, queued messages) must
// not stay blocked on it forever.
const DEFAULT_STALE_MS = 15 * 60_000;
const DEFAULT_FORCE_MS = 3 * 60_000;
// A run held by an open question is never «stale», but not for ever: runs sat 7–23 h on an ask nobody
// answered, holding the chat. Past this the run ends (the question closes as «not a refusal, ask again»).
const DEFAULT_BLOCKED_MS = 12 * 60 * 60_000;
// After the in-band nudge, how long the silent run gets to answer it before it is cancelled. The nudge used
// to reset the silence clock, so a 15-minute stale limit became 30+ (38–44 min seen).
const nudgeGraceOf = (staleMs) => Math.min(5 * 60_000, Math.max(1, Math.floor(staleMs / 3)));

// Runs agents for chats (Cursor or Claude). Every SDK update comes from exactly one source
// (onDelta) and is appended to the store; the UI and the final answer are derived from those events.
export function createRunner({
  store,
  extensionCommands = () => [],
  // How long a turn waits for another process to finish renewing the account's token before its retry.
  // 60 s: long enough for the token keeper (claude-token-keeper.mjs, 45 s) to clear a dead holder's lock.
  oauthRefreshWaitMs = 60_000,
  // providerFor(chat) -> { create, resume, clearStuck? }. Falls back to legacy `sdk`.
  providerFor = null,
  sdk = null,
  agentOptions,
  // dirOfChat(chat) -> the chat's working folder (its worktree or the shared checkout), for the
  // engine-neutral «/» command files of its repo. index.mjs owns the paths.
  dirOfChat = null,
  // runLabel(chat) -> { provider, model } actually used, for the run.started event.
  runLabel = (chat) => ({ provider: chat.provider || "cursor", model: chat.model || "auto" }),
  onCancel = () => {},
  // Where a file past the inline caps is saved for the agent's file tools (attachments.mjs keepOnDisk).
  attachmentsRoot = null,
  // Only for an explicit cancel (user / API), not for every run end.
  onUserCancel = () => {},
  onFinished = () => {},
  // onTurnServed(provider, model) — a run finished on this account: a «limited» mark left over from an older
  // window is stale (index.mjs clears it; a plan account that answered a real turn is not at its cap).
  onTurnServed = () => {},
  // onPlanLimit(chat, error, provider, model) -> true when the chat should be retried once on another provider.
  onPlanLimit = () => false,
  // onAuthFailed(chat, error, provider) -> true when the account's login or key was refused and the
  // chat should be retried once on another account (that account is taken out of routing meanwhile).
  onAuthFailed = () => false,
  // PLAN_FALLBACK=ask (plan-fallback.mjs): askFallback(chat) -> true when a plan limit in this chat
  // asks the owner on a card instead of moving the run; fallbackFor(chat) -> the engine it would go
  // on with ({ provider, model, name, fromName }) or null. Default: never ask (auto-fallback).
  askFallback = () => false,
  fallbackFor = () => null,
  // compactDue(chat, ctx) -> true when the chat's session should restart from a compaction before its
  // next turn; compactChat(chat, ctx) writes it (index.mjs). ctx = what its last turn sent
  // ({ tokens, window, provider, model }), kept per chat (CTX_KEY) so it survives a restart.
  compactDue = () => false,
  compactChat = async () => false,
  // How long a turn waits for its chat's summary before going on without it (agentFor).
  compactWaitMs = 45_000,
  stepDownFor = () => null,
  syncStepDown = () => null,
  approveStepDown = () => {},
  waitStepDown = () => {},
  // accountHop(chat) -> { from, account } when the chat runs on another account of the same model
  // because its own is at the plan limit: automatic even in ask mode (answer quality is the same),
  // but labelled so the owner sees which account answered. null otherwise.
  accountHop = () => null,
  // moveNote(chat) -> the line that says this chat's chosen model is spent and what goes on instead, the
  // first time it is so (index.mjs pinMoveNote), else null.
  moveNote = () => null,
  // limitResetAt(chat, error) -> ms when the chat can run again after a plan limit, or null.
  limitResetAt = (chat, error) => error?.resetsAt || null,
  // Settings switches (config.mjs): continue after the limit resets; next-message suggestions across all engines.
  autoContinue = () => true,
  promptSuggestions = () => true,
  suggestPrompt = null,
  // When true, a plain "send" while busy is downgraded to queue (used while ask_agent blocks).
  isSoftBusy = () => false,
  // When true, the run is deliberately parked (waiting for an answer to an open question), so
  // silence is expected and sweepStale must leave it alone.
  isBlocked = () => false,
  // Pause between two chats resumed after a boot (one at a time, not a burst on the engines).
  resumeGapMs = RESUME_GAP_MS,
  // annotate(chatId) -> a line the model reads before this message (not shown as the message):
  // in a Telegram mother chat, what the assistant already sent that person and is unanswered (desk.mjs).
  annotate = () => null,
  // notResumable(chat) -> true for a chat nobody waits on after a restart (a consult: the call
  // that waited for its answer is gone), so a cut or crashed run there is not continued.
  notResumable = () => false,
  // shellHeld(chat) -> true while the chat holds someone else's words (no Claude Code shell, index.mjs).
  shellHeld = () => false,
  // model-upgrade.mjs createUpgrades(): a colleague's chat on the light model that asked for the
  // stronger one goes on in the same run on it. null = never.
  upgrades = null,
  // followThrough(chat) -> true where a turn that ends on a promise nothing will wake is sent on
  // once (follow-through.mjs); pendingWork(chatId) -> its delegated subtasks still owing a report.
  followThrough = () => false,
  pendingWork = () => 0,
  // designGate(chat) -> true where a turn that edited UI files is sent on until design_check passes and
  // design_critique ran after the last edit (design-gate.mjs; config DESIGN_GATE).
  designGate = () => false,
  // ownerClaimCheck(chat, tail) -> { nudge, note } when the answer a colleague is about to get says
  // the owner was told or decides, and nothing reached him (owner-reach.mjs); null = deliver it.
  ownerClaimCheck = () => null,
  explainEgress: explainEgressImpl = explainEgress,
  log = console,
}) {
  const active = new Map(); // chatId -> { runId, run, cancelRequested, cancelRequestedAt, forcedDone, queue, lastEventAt }
  // Keyed by provider + agentId: a chat whose routing moved engines (GLM → Claude for a colleague
  // thread) kept its old agent_id and got the cached GLM agent — Z.ai then 404'd "opus" (2026-10-11).
  const agents = new Map(); // `${provider.id}:${agentId}` -> SDKAgent
  // The provider instance that made each cached agent. Saving an account's key or settings rebuilds
  // its provider, and an agent made by the old one keeps the old key: a new Claude key went on
  // failing with «Invalid API key» in every chat that had run once (2026-10-13). Such an agent is
  // dropped and the session resumed with the new provider.
  const madeBy = new WeakMap();
  // Config CLAUDE_BACKGROUND_TASKS: chats whose kept Claude Code process runs background tasks. The
  // live list is saved (kv BG_TASKS_KEY), so a restart, which ends those processes, says which ones
  // it stopped.
  const bgAgents = new Map(); // chatId -> agent
  const taskOutputs = new Map(); // chatId -> Map(taskId -> output file of an ended task)
  const usedAt = new Map(); // chatId -> when its agent was last taken (Settings' MCP view)
  const bgSaved = () => store.getKv?.(BG_TASKS_KEY) || {};
  const saveBg = (chatId, tasks) => {
    const all = bgSaved();
    if (tasks.length) all[chatId] = tasks;
    else delete all[chatId];
    if (Object.keys(all).length) store.setKv?.(BG_TASKS_KEY, all);
    else store.deleteKv?.(BG_TASKS_KEY);
  };
  const wakeSaved = () => store.getKv?.(WAKEUPS_KEY) || {};
  const saveWake = (chatId, crons) => {
    const all = wakeSaved();
    if (crons.length) all[chatId] = { crons, at: Date.now() };
    else delete all[chatId];
    if (Object.keys(all).length) store.setKv?.(WAKEUPS_KEY, all);
    else store.deleteKv?.(WAKEUPS_KEY);
  };
  const wakeAgents = new Map(); // chatId -> agent whose kept process holds wake-ups
  // i18n-dynamic-start
  const BG_STATUS = { completed: "تمام شد", failed: "شکست خورد", stopped: "متوقف شد", killed: "متوقف شد" };
  // i18n-dynamic-end
  const taskName = (task) => task.description || task.id;
  function wireBackground(chatId, agent) {
    if (typeof agent?.setBackgroundListener !== "function") return;
    agent.setBackgroundListener((event) => {
      if (event.type === "tasks") {
        if (event.tasks.length) bgAgents.set(chatId, agent);
        else if (bgAgents.get(chatId) === agent) bgAgents.delete(chatId);
        if (!stopping) saveBg(chatId, event.tasks);
        store.bus?.emit?.("chats", { type: "live", chatId });
      } else if (event.type === "ended") {
        const chat = store.getChat(chatId);
        if (!chat) return undefined;
        const ended = endedTask(store, chat, event);
        const summary = ended.summary ? `: ${ended.summary.slice(0, 500)}` : "";
        // Its output file (a background shell's log) stays readable by task id, never by path.
        if (event.outputFile) {
          const files = taskOutputs.get(chatId) || new Map();
          files.set(event.task.id, { file: event.outputFile, description: event.task.description || "", type: event.task.type || null, status: event.status || "completed", endedAt: Date.now() });
          while (files.size > 30) files.delete(files.keys().next().value);
          taskOutputs.set(chatId, files);
        }
        store.appendEvent(chatId, null, "note", { text: tr("کار پس‌زمینه {status} ({task}){summary}", { status: BG_STATUS[event.status] ? tr(BG_STATUS[event.status]) : event.status, task: taskName(event.task), summary }), task: ended });
      } else if (event.type === "lost" && !stopping) {
        store.appendEvent(chatId, null, "note", { text: tr("این کارهای پس‌زمینه با بسته شدن Claude Code متوقف شدند: {tasks}", { tasks: event.tasks.map(taskName).join(tr("، ")) }) });
      } else if (event.type === "crons") {
        if (event.crons.length) wakeAgents.set(chatId, agent);
        else if (wakeAgents.get(chatId) === agent) wakeAgents.delete(chatId);
        if (!stopping) saveWake(chatId, event.crons);
        store.bus?.emit?.("chats", { type: "live", chatId });
      } else if (event.type === "lost-crons" && !stopping) {
        store.appendEvent(chatId, null, "note", { text: tr("این بیدارباش‌ها با بسته شدن Claude Code (بیش از {hours} ساعت بی‌استفاده) از بین رفتند: {wakeups}", { hours: num(Math.round(WAKEUP_RESTORE_MS / 3_600_000)), wakeups: event.crons.map((cron) => String(cron.prompt || cron.schedule).slice(0, 120)).join(tr("، ")) }) });
      } else if (event.type === "turn") {
        return adoptTurn(chatId, event);
      }
      return undefined;
    });
  }

  // A turn Claude Code starts by itself between the owner's turns (it answers a background task
  // that ended — the watcher it left: «sleep 200» before checking CI) becomes a run of the chat:
  // it shows, the chat reads «در حال کار» until it ends, and the owner's next message waits behind
  // it. Before this (2026-10-20, chat «دیزاین ماژولار»): such turns started image builds and were
  // refused a tool where nobody saw, and the chat read «تمام شد» — «نصب شد؟» each time.
  // Null when a run of the chat already holds the process (that turn is its own) or none may start.
  function adoptTurn(chatId, { cancel } = {}) {
    if (stopping || active.has(chatId)) return null;
    const chat = store.getChat(chatId);
    if (!chat || chat.archived) return null;
    const runId = store.startRun(chatId);
    const entry = {
      runId,
      run: { id: null, supports: (cap) => cap === "cancel", cancel: async () => cancel?.() },
      adopted: true,
      cancelRequested: false,
      cancelRequestedAt: null,
      forcedDone: false,
      queue: [],
      lastEventAt: Date.now(),
      keptId: null,
      turn: { text: "ادامهٔ کاری که بعد از تمام شدن یک کار پس‌زمینه خودت شروع کرده بودی", ids: [] }, // i18n-ignore: prompt for the model
      carried: [],
      raw: null,
    };
    active.set(chatId, entry);
    const emit = (type, data) => {
      entry.lastEventAt = Date.now();
      if (type === "usage") rememberWindow(entry.provider, data?.model || entry.model, data?.contextWindow);
      store.appendEvent(chatId, runId, type, data);
    };
    const label = runLabel(chat);
    // The account of the process this turn runs in, which the chat may have been routed off already.
    entry.provider = runAccount.get(chatId) || label.provider;
    entry.model = label.model;
    emit("run.started", { model: label.model, mode: chat.mode, provider: entry.provider, ...(label.effort ? { effort: label.effort } : {}), ...(label.lane && label.lane !== "standard" ? { lane: label.lane } : {}), wake: true });
    return {
      onDelta: ({ update }) => {
        for (const event of eventsFromUpdate(update)) {
          if (!QUIET_EVENTS.has(event.type)) entry.produced = true;
          trackTail(entry, event);
          emit(event.type, event.data);
        }
      },
      finish: (result) => finishAdopted(chatId, entry, result, emit),
    };
  }

  // The text after the turn's last tool call: what it closed on.
  function trackTail(entry, event) {
    if (event.type === "tool.done") observeDesign((entry.design ||= newDesignState()), event, (designSeq += 1));
    if (event.type === "tool.started") {
      entry.tail = "";
      entry.endedOnTool = true;
      if (event.data?.name) (entry.turnTools ||= new Set()).add(String(event.data.name).replace(/^mcp:/, ""));
    }
    else if (event.type === "text") {
      entry.tail = (entry.tail || "") + String(event.data?.text || "");
      if (entry.tail.trim()) entry.endedOnTool = false;
    }
  }
  // A turn that closed on a promise with nothing left to wake it is sent on, once per message of
  // the owner (nudged clears on the next send). The OpenAI-compatible HTTP engine does this in its loop; the vendor-program engines
  // (Codex, Antigravity, Kimi: provider.cli) are kind openai too but have no such loop, so they get it here (owner 2026-12-12:
  // «جی پی تی خیلی متوقف میشه و کار رو تموم نمیکنه»).
  const nudged = new Set();
  const wakeRetried = new Set();
  // The design gate's view of each chat since the owner's last message (design-gate.mjs), and how many
  // times it already sent the chat on. designSeq orders tool calls across the runs of one message.
  const designStates = new Map();
  const designRounds = new Map();
  let designSeq = 0;
  const runAccount = new Map(); // chatId -> the account its latest run started its process on
  // Decided BEFORE the turn's run.finished is written: a turn that goes on says so on that event
  // (continues: true), so messenger and push readers send one answer — the last turn's — instead of
  // the promise and then the result (audit 2026-12: 78 double sends in 12 days). No side effects.
  function shouldFollowUp(chatId, entry, status) {
    if (status !== "finished" || entry.cancelRequested || nudged.has(chatId) || stopping) return false;
    if (entry.queue.length || kept.next(chatId) >= 0) return false;
    const chat = store.getChat(chatId);
    if (!chat || chat.archived || (sdkFor(chat)?.kind === "openai" && !sdkFor(chat)?.cli) || !followThrough(chat)) return false;
    // A turn the engine closed right after a tool call, with no answer after it, stopped mid-work (Antigravity,
    // 2027-01-02: «finished» after a tool call, the chat silent) — sent on like a promise left open.
    const cut = Boolean(entry.endedOnTool);
    if (!cut && !leavesWorkOpen(entry.tail)) return false;
    // The turn itself set up what wakes it (later, a job, a subtask, a Claude wake-up or watcher).
    for (const name of entry.turnTools || []) if (WAKE_TOOLS.has(name)) return false;
    if (Number(pendingWork(chatId)) > 0 || api.backgroundTasks(chatId).length || api.wakeups(chatId).length || isBlocked(chatId)) return false;
    return !openReminder(chatId) && (cut ? "cut" : true);
  }
  // A reminder this chat set earlier (later.mjs) wakes it too.
  function openReminder(chatId) {
    try {
      return (store.listChatNotes?.(chatId) || []).some((row) => row.chat_id === chatId && (row.status === "open" || row.status === "failed") && /"reminder"\s*:\s*true/.test(String(row.options || "")));
    } catch {
      return false;
    }
  }
  // Like shouldFollowUp, decided before run.finished and never on a turn follow-through already sends on.
  // The turn's tool calls join the chat's state first, whatever happens next (a retried or cut run's edits count).
  function shouldDesignGate(chatId, entry, status, follow) {
    const state = mergeDesign(designStates.get(chatId), entry.design);
    designStates.set(chatId, state);
    entry.design = null;
    if (follow || status !== "finished" || entry.cancelRequested || stopping) return null;
    if (entry.queue.length || kept.next(chatId) >= 0 || isBlocked(chatId)) return null;
    const chat = store.getChat(chatId);
    if (!chat || chat.archived || !designGate(chat)) return null;
    return nextDesignRound(state, designRounds.get(chatId) || 0);
  }
  function designFollowUp(chatId, step) {
    if (!step || stopping) return false;
    designRounds.set(chatId, step.round);
    store.appendEvent(chatId, null, "note", {
      text: step.last
        ? tr("بررسی طراحی بعد از {n} دور هنوز پاس نشده؛ از ایجنت خواستم مشکلات باز را صادقانه گزارش کند.", { n: num(DESIGN_GATE_ROUNDS) })
        : tr("فایل‌های رابط کاربری عوض شد ولی بررسی طراحی پاس نشده بود؛ خودکار برای design_check و design_critique برگرداندمش (دور {round} از {n}).", { round: num(step.round), n: num(DESIGN_GATE_ROUNDS) }),
    });
    startRun(chatId, designGateNudge({ ...step, files: designStates.get(chatId)?.files || [] }));
    return true;
  }
  function followUp(chatId, follow) {
    if (!follow || stopping || nudged.has(chatId)) return false;
    nudged.add(chatId);
    const cut = follow === "cut";
    store.appendEvent(chatId, null, "note", { text: cut ? tr("نوبت ایجنت وسط کار و بدون جواب تمام شد؛ خودکار دوباره راهش انداختم تا کار را تمام کند.") : tr("ایجنت گفت ادامه می‌دهد ولی چیزی بیدارش نمی‌کرد؛ خودکار دوباره راهش انداختم تا کار را تمام کند.") });
    startRun(chatId, followThroughNudge({ claude: sdkFor(store.getChat(chatId))?.kind === "claude", cut }));
    return true;
  }

  // A turn of its own that the engine refused (a spent plan, an empty answer) got no answer to the
  // task that woke it, and its later tasks die the same way: nothing else would wake the chat
  // («HA drill», 2026-11-01: seven tasks stopped at the weekly limit, silent until the owner asked).
  // It goes on as a normal run, whose own path moves accounts. An empty one only once per owner message.
  function wakeRefused(chatId, entry, result, status, emit) {
    if (status !== "error" || entry.cancelRequested) return false;
    const chat = store.getChat(chatId);
    if (!chat || chat.archived) return false;
    if (result?.error?.code === "no_answer") {
      if (wakeRetried.has(chatId)) return false;
      wakeRetried.add(chatId);
      return true;
    }
    const moves = result?.error?.autoFallback ?? result?.error?.code === "plan_limit";
    if (result?.error?.code !== "plan_limit" || !moves) return false;
    const moved = onPlanLimit(chat, result.error, entry.provider, entry.model);
    if (moved && (!askFallback(chat) || accountHop(chat))) return true;
    planLimitResume(chatId, result.error, emit, entry.provider);
    return false;
  }

  function finishAdopted(chatId, entry, result, emit) {
    if (active.get(chatId) !== entry || entry.forcedDone) return;
    const status = normalizeStatus(result?.status, entry.cancelRequested);
    const error = status === "error" ? String(result?.error?.message || "run failed") : null;
    onCancel(chatId);
    // Cut by our own stop (a deploy): it continues after the boot, like any cut turn.
    const cont = Boolean(entry.cut) && status === "cancelled";
    runq.save(chatId, cont ? entry.turn : null, entry.queue);
    const follow = shouldFollowUp(chatId, entry, status);
    const design = shouldDesignGate(chatId, entry, status, follow);
    emit("run.finished", { status, ...(error ? { error } : cont ? { error: tr("به‌خاطر ری‌استارت سرور قطع شد — بعد از بالا آمدن ادامه می‌دهد") } : {}), ...(follow || design ? { continues: true } : {}) });
    store.finishRun(chatId, entry.runId, status, error);
    active.delete(chatId);
    if (stopping) {
      if (cont || entry.queue.length) pending.add(chatId, cont);
      return;
    }
    if (status === "finished" && !follow && !design) Promise.resolve().then(() => onFinished(chatId)).catch(() => {});
    // The account that just served a whole turn is alive: its stale «limited» mark goes (2026-12-03 —
    // Antigravity accounts stayed marked limited until a reset hours away while answering fine).
    if (status === "finished") try { onTurnServed(entry.provider, entry.model); } catch {}
    if (followUp(chatId, follow)) return;
    if (designFollowUp(chatId, design)) return;
    const refused = wakeRefused(chatId, entry, result, status, emit);
    if (refused && !entry.queue.length && kept.next(chatId) < 0) {
      emit("note", { text: tr("نوبت خودکار این چت بی‌جواب ماند؛ دوباره راهش انداختم تا کار متوقف نماند.") });
      startRun(chatId, WAKE_REFUSED_TEXT);
      return;
    }
    const queued = entry.queue.splice(0);
    runq.save(chatId, null, []);
    if (kept.next(chatId) >= 0) {
      if (queued.length) kept.push(chatId, mergeQueued(messagesOf(queued)), idsOf(queued));
      if (queued.length && !entry.cancelRequested) startKept(chatId, kept.next(chatId));
      return;
    }
    if (queued.length) startRun(chatId, mergeQueued(messagesOf(queued)), [], { ids: idsOf(queued) });
  }
  // Boot: what the last process stopped is said in its chat, once.
  const stoppedTasks = []; // [chatId, names]: the boot wakes these chats (below)
  for (const [chatId, tasks] of Object.entries(bgSaved())) {
    if (store.getChat(chatId) && Array.isArray(tasks) && tasks.length) {
      store.appendEvent(chatId, null, "note", { text: tr("این کارهای پس‌زمینه با راه‌اندازی دوبارهٔ برنامه متوقف شدند: {tasks}", { tasks: tasks.map(taskName).join(tr("، ")) }) });
      stoppedTasks.push([chatId, tasks.map(taskName)]);
    }
  }
  store.deleteKv?.(BG_TASKS_KEY);
  // An archived or deleted chat's background tasks stop with it.
  store.bus?.on?.("chats", (change) => {
    const agent = bgAgents.get(change?.chatId);
    if (!agent) return;
    if (change.type === "deleted" || (change.type === "updated" && store.getChat(change.chatId)?.archived)) {
      bgAgents.delete(change.chatId);
      saveBg(change.chatId, []);
      try {
        agent.close?.();
      } catch {
        /* already closed */
      }
    }
  });
  let stopping = false; // shutdown() began: nothing new starts, cut turns are recorded for the next boot
  const bootAt = Date.now(); // a chat waiting to continue counts its wait from here (watchdog.mjs)

  // A «در صف» message reached the agent (started) or will never run (dropped): its label follows
  // it, live and after a reload (the timeline folds user.queue onto that message).
  const markQueued = (chatId, ids, state) => {
    for (const userEventId of ids || []) store.appendEvent(chatId, null, "user.queue", { userEventId, state });
  };
  const messagesOf = (items) => items.map((item) => item.message);
  const idsOf = (items) => items.flatMap((item) => [...(item.id ? [item.id] : []), ...(Array.isArray(item.ids) ? item.ids : [])]);

  const runq = {
    get: (chatId) => store.getKv?.(runqKey(chatId)) || { turn: null, queue: [] },
    save: (chatId, turn, queue) => (turn || queue.length ? store.setKv?.(runqKey(chatId), { turn, queue }) : store.deleteKv?.(runqKey(chatId))),
  };
  const persist = (chatId, entry) => runq.save(chatId, entry.turn, entry.queue);
  const pending = {
    list: () => store.getKv?.(RESUME_KEY) || [],
    write: (list) => (list.length ? store.setKv?.(RESUME_KEY, list) : store.deleteKv?.(RESUME_KEY)),
    has: (chatId) => pending.list().some((item) => item.chatId === chatId),
    // cont: the cut turn itself continues (else only its queue is delivered); a later cut keeps it.
    add: (chatId, cont) => {
      const list = pending.list();
      const item = list.find((i) => i.chatId === chatId);
      if (item) item.cont ||= cont;
      else list.push({ chatId, cont, at: Date.now() });
      pending.write(list);
    },
    remove: (chatId) => {
      const list = pending.list();
      const rest = list.filter((item) => item.chatId !== chatId);
      if (rest.length !== list.length) pending.write(rest);
      return rest.length !== list.length;
    },
  };
  // A new message moves a chat on: a continue still waiting after a restart is stale, and the
  // messages that were queued behind the cut turn are handed back to go first, in order.
  const takeWaiting = (chatId) => {
    pending.remove(chatId);
    const { queue } = runq.get(chatId);
    runq.save(chatId, null, []);
    return queue;
  };
  const suggestions = new Map(); // chatId -> Claude's guess at the owner's next message, until the next run
  const fastStates = new Map(); // chatId -> { state, reason }: fast mode as Claude Code last reported it
  const limitTries = new Map(); // chatId -> automatic continues in a row, while one of them runs
  const autoSending = new Set(); // chats whose run in the making is the automatic continue

  const kept = {
    list: (chatId) => keptList(store, chatId),
    save: (chatId, list) => (list.length ? store.setKv(keptKey(chatId), list) : store.deleteKv(keptKey(chatId))),
    // ids: the «در صف» events this message carries, so their labels follow it.
    // raw: the message without a system lead note, when it has one.
    // at: when it last failed (KEPT_BACKOFF_MS counts from it).
    push: (chatId, message, ids = [], raw = null) =>
      kept.save(chatId, [...kept.list(chatId), { id: `k${randomUUID().replace(/-/g, "").slice(0, 12)}`, message, fails: 0, at: Date.now(), ...(ids.length ? { ids } : {}), ...(raw != null ? { raw } : {}) }]),
    // The oldest kept message still retried on its own, or -1.
    next: (chatId) => kept.list(chatId).findIndex((k) => k.fails < MAX_KEPT_RETRIES),
    update: (chatId, id, fn) => kept.save(chatId, kept.list(chatId).flatMap((k) => (k.id === id ? fn(k) : [k]))),
  };
  const startKept = (chatId, index) => {
    const item = kept.list(chatId)[index];
    return item ? startRun(chatId, item.message, [], { keptId: item.id, ids: item.ids || [], raw: item.raw ?? null }) : null;
  };

  const live = (chatId) => store.bus?.emit("chats", { type: "live", chatId });

  // Open «go on with X?» cards (PLAN_FALLBACK=ask). The store is the source of truth, so a card
  // survives a restart and a click on any other card (stale, withdrawn) is refused by the answer
  // route. Only the stopped message's pictures and files live in memory (askId -> message).
  const offers = () => store.getKv?.(FALLBACK_OFFERS_KEY) || {};
  const liveMessages = new Map();
  function forgetOffer(chatId) {
    const all = offers();
    const offer = all[chatId];
    if (!offer) return null;
    delete all[chatId];
    if (Object.keys(all).length) store.setKv(FALLBACK_OFFERS_KEY, all);
    else store.deleteKv(FALLBACK_OFFERS_KEY);
    liveMessages.delete(offer.askId);
    return offer;
  }
  const closeCard = (chatId, offer, result) =>
    store.appendEvent(chatId, offer.runId ?? null, "tool.done", { callId: offer.callId, name: ASK_TOOL, args: { ...offer.args, askId: offer.askId }, result });
  // Anything new in the chat (a message, a continue after the reset, an archive) answers the card:
  // it is closed as withdrawn and is never clickable again.
  function withdrawFallback(chatId) {
    const offer = forgetOffer(chatId);
    if (offer) closeCard(chatId, offer, { answered: false, reason: "withdrawn" });
    return Boolean(offer);
  }

  // Open «big step down» cards (restricted ask mode until approved or own model returns).
  const stepDownOffers = () => store.getKv?.(STEPDOWN_OFFERS_KEY) || {};
  function forgetStepDownOffer(chatId) {
    const all = stepDownOffers();
    const offer = all[chatId];
    if (!offer) return null;
    delete all[chatId];
    if (Object.keys(all).length) store.setKv(STEPDOWN_OFFERS_KEY, all);
    else store.deleteKv(STEPDOWN_OFFERS_KEY);
    return offer;
  }
  function withdrawStepDown(chatId) {
    const offer = forgetStepDownOffer(chatId);
    if (offer) closeCard(chatId, offer, { answered: false, reason: "withdrawn" });
    return Boolean(offer);
  }
  function offerStepDown(chatId, runId, sd) {
    const existing = stepDownOffers()[chatId];
    if (existing && existing.fromModel === sd.fromModel && existing.toProvider === sd.toProvider && existing.toModel === sd.toModel) return;
    withdrawStepDown(chatId);
    const askId = randomUUID().replace(/-/g, "").slice(0, 8);
    const callId = `stepdown-${askId}`;
    const args = { ...stepDownQuestion(sd), askId };
    store.setKv(STEPDOWN_OFFERS_KEY, { ...stepDownOffers(), [chatId]: { askId, callId, runId, fromProvider: sd.fromProvider, fromModel: sd.fromModel, fromName: sd.fromName, toProvider: sd.toProvider, toModel: sd.toModel, toName: sd.toName, resetsAt: sd.resetsAt || 0, args } });
    store.appendEvent(chatId, runId, "tool.started", { callId, name: ASK_TOOL, args });
  }
  function answerStepDown(chatId, askId, selected = []) {
    const offer = stepDownOffers()[chatId];
    if (!offer || !askId || offer.askId !== askId) return false;
    const approve = saidStepDownApprove(selected, offer);
    const wait = saidStepDownWait(selected, offer);
    if (!approve && !wait) return false;
    forgetStepDownOffer(chatId);
    const answer = String(selected[0] || "");
    closeCard(chatId, offer, { answered: true, answer, selected: answer ? [answer] : [] });
    const chat = store.getChat(chatId);
    if (!chat) return true;
    if (approve) {
      approveStepDown(chat, offer);
      live(chatId);
      return true;
    }
    waitStepDown(chat, offer);
    if (active.has(chatId)) void api.cancel(chatId).catch(() => {});
    const resetsAt = Number(offer.resetsAt) || 0;
    if (resetsAt > Date.now() && resumable(chat) && autoContinue()) {
      const at = resetsAt + LIMIT_RESUME_SLACK_MS;
      store.setKv(LIMIT_RESUME_KEY, { ...limitResumes(), [chatId]: { at, tries: 0, engine: offer.fromProvider } });
      store.appendEvent(chatId, null, "note", { text: tr("تا برگشت {model} (حدود ساعت {time}) صبر می‌کند.", { model: offer.fromModel, time: when(at) }) });
    } else {
      store.appendEvent(chatId, null, "note", { text: tr("تا برگشت {model} صبر می‌کند.", { model: offer.fromModel }) });
    }
    live(chatId);
    return true;
  }
  // After a yes, the note the new engine reads before the first message it runs (an older kept
  // message, the stopped one, or the boot queue's): { note, provider }. Kept messages store the
  // owner's text only, so a retry elsewhere (back on the old engine) never carries a stale note.
  const NOTE_KEY = (chatId) => `plan-fallback-note:${chatId}`;
  // The label a run gets while the chat is on the engine the owner moved it to.
  function fallbackLabel(chatId, provider) {
    const moved = store.getKv?.(FALLBACK_KEY(chatId));
    return moved && moved.provider === provider ? { movedFrom: { from: String(moved.from || "") } } : {};
  }

  function offerFallback(chatId, runId, provider, message, resetsAt, keptId) {
    const chat = store.getChat(chatId);
    if (!chat || chat.archived || !askFallback(chat)) return;
    const picked = fallbackFor(chat);
    if (!picked?.provider || picked.provider === provider) return;
    // A second hop back to where the chat came from: its own session waits there.
    const moved = store.getKv(FALLBACK_KEY(chatId));
    const back = Boolean(moved && moved.provider === provider && moved.fromProvider === picked.provider && moved.fromAgentId);
    const to = { ...picked, ...(back ? { back: true } : {}) };
    const done = doneTools(store, runId);
    const askId = randomUUID().replace(/-/g, "").slice(0, 8);
    const callId = `plan-fallback-${askId}`;
    const args = { ...fallbackQuestion(to, resetsAt, Date.now(), done.count), askId, ...(done.list.length ? { done: done.list.slice(0, 10).map((t) => `${t.name} ${t.args}`), doneMore: done.count - Math.min(10, done.list.length) } : {}) };
    withdrawFallback(chatId);
    liveMessages.set(askId, message);
    store.setKv(FALLBACK_OFFERS_KEY, { ...offers(), [chatId]: { askId, callId, runId, message: storableMessage(message), to, done, from: provider, keptId: keptId || null, args } });
    // On the run that hit the limit, so the card shows under its answer.
    store.appendEvent(chatId, runId, "tool.started", { callId, name: ASK_TOOL, args });
  }

  // The owner clicked an option on a plan-limit card. false: not this chat's open card (stale,
  // answered, withdrawn) — the route refuses it, so a stale click never becomes a message.
  function answerFallback(chatId, askId, selected = []) {
    const offer = offers()[chatId];
    if (!offer || !askId || offer.askId !== askId) return false;
    // Only the card's two options answer it; anything else leaves it open (the route says 409).
    if (!saidWait(selected) && !saidYes(selected, offer.to)) return false;
    const message = liveMessages.get(askId);
    forgetOffer(chatId);
    const answer = String(selected[0] || "");
    closeCard(chatId, offer, { answered: true, answer, selected: answer ? [answer] : [] });
    const { to } = offer;
    if (saidWait(selected)) return true;
    const note = (text) => store.appendEvent(chatId, null, "note", { text });
    const now = store.getChat(chatId);
    if (!now) return true;
    if (now.archived) {
      note(tr("گفتگو بایگانی شده بود؛ به {name} نرفت. اگر هنوز لازم است، از بایگانی درش بیاورید و پیام بدهید.", { name: to.name }));
      return true;
    }
    if (active.has(chatId)) {
      note(tr("گفتگو همین حالا مشغول است؛ به {name} نرفت. اگر هنوز لازم است، مدل را از انتخاب‌گر عوض کنید.", { name: to.name }));
      return true;
    }
    clearLimitResume(chatId);
    // The kept copy of the stopped message (nothing had reached the owner) is this rerun now: run
    // as that kept item, so a success delivers it and the messages queued behind it follow.
    const keptId = offer.keptId && kept.list(chatId).some((k) => k.id === offer.keptId) ? offer.keptId : null;
    let text = message ?? offer.message;
    if (message == null && text && typeof text === "object") text = text.dropped ? withLeadNote(text.text, droppedNote(text.dropped)) : text.text;
    const moved = store.getKv(FALLBACK_KEY(chatId));
    if (to.back && moved?.fromAgentId) {
      // Back where it started: that engine's own session resumes, no label any more.
      store.updateChat(chatId, { model: moved.fromModel ?? null, provider: moved.fromProvider });
      store.deleteKv(FALLBACK_KEY(chatId));
      store.setAgentId(chatId, moved.fromAgentId);
    } else {
      // The way back: the first engine, its model and session are kept through any later hop.
      const first = moved && moved.provider === offer.from ? moved : { from: to.fromName || offer.from, fromProvider: offer.from, fromModel: now.model ?? null, fromAgentId: now.agent_id || null };
      store.setKv(FALLBACK_KEY(chatId), { ...first, provider: to.provider, model: to.model });
      store.updateChat(chatId, { model: `${to.provider}:${to.model}`, provider: to.provider });
      store.setAgentId(chatId, null);
    }
    // The model is told what it does not see and what the stopped run did, so it is not redone:
    // on the first message it runs, whichever that is (startRun).
    store.setKv(NOTE_KEY(chatId), { note: fallbackNote(to, offer.done), provider: to.provider });
    const noted = text;
    if (stopping) {
      // Shutting down: nothing starts now. The rerun waits in runq for the next boot (behind the
      // kept FIFO if one is waiting), never as a second copy next to the kept one.
      const ids = keptId ? kept.list(chatId).find((k) => k.id === keptId)?.ids || [] : [];
      if (keptId) kept.update(chatId, keptId, () => []);
      const waiting = runq.get(chatId);
      runq.save(chatId, waiting.turn, [...waiting.queue, { message: noted, id: null, ...(ids.length ? { ids } : {}) }]);
      pending.add(chatId, false);
      return true;
    }
    // The kept FIFO keeps its order: an older kept message goes first, this one in its own place.
    if (keptId) kept.update(chatId, keptId, (k) => [{ ...k, message: text, fails: 0 }]);
    else if (kept.next(chatId) >= 0) kept.push(chatId, text, []);
    if (kept.next(chatId) >= 0) startKept(chatId, kept.next(chatId));
    else startRun(chatId, text, [], { turnText: typeof text === "string" ? text : text?.text || "" });
    return true;
  }

  // Archived by any path (the page, the idle sweep, Telegram's mother/manager): the card closes now.
  store.bus?.on?.("chats", (change) => {
    if (change?.type !== "updated" || !change.chatId) return;
    if (store.getChat(change.chatId)?.archived) {
      if (offers()[change.chatId]) withdrawFallback(change.chatId);
      if (stepDownOffers()[change.chatId]) withdrawStepDown(change.chatId);
    }
  });

  // Boot: a card whose chat is gone, archived or no longer asks is closed; the others stay open.
  for (const [chatId, offer] of Object.entries(offers())) {
    const chat = store.getChat(chatId);
    if (chat && !chat.archived && askFallback(chat)) continue;
    forgetOffer(chatId);
    if (chat) closeCard(chatId, offer, { answered: false, reason: "withdrawn" });
  }
  for (const [chatId, offer] of Object.entries(stepDownOffers())) {
    const chat = store.getChat(chatId);
    if (chat && !chat.archived && stepDownFor(chat)?.restricted) continue;
    forgetStepDownOffer(chatId);
    if (chat) closeCard(chatId, offer, { answered: false, reason: "withdrawn" });
  }
  const limitResumes = () => store.getKv?.(LIMIT_RESUME_KEY) || {};
  function clearLimitResume(chatId) {
    const all = limitResumes();
    if (!(chatId in all)) return;
    delete all[chatId];
    if (Object.keys(all).length) store.setKv(LIMIT_RESUME_KEY, all);
    else store.deleteKv(LIMIT_RESUME_KEY);
    live(chatId);
  }

  // Which chats wait for a reset and go on by themselves: the owner's, a colleague's mother chat or
  // thread, a job's run (owner 2026-12-21: «نمیدونم چرا باید برای هر چت در مورد مدلا نظر بدم») — not
  // a delegated subtask or a side chat, whose parent decides, nor a rehearsal.
  const resumable = (chat) => Boolean(chat && !chat.archived && !chat.parent_chat_id && !chat.side_of && !chat.sim && chat.caller !== "review");

  // A run ended on the plan limit and no other engine took it over: wait for the reset, if known.
  // provider: the engine that hit it, so the board can name it («Claude: 12 wait for 09:00»).
  function planLimitResume(chatId, error, emit, provider = null) {
    const tries = limitTries.get(chatId) || 0;
    limitTries.delete(chatId);
    const chat = store.getChat(chatId);
    if (!resumable(chat) || !autoContinue()) return;
    const rawResetAt = Number(limitResetAt(chat, error)) || 0;
    const resetsAt = Math.max(rawResetAt, Date.now());
    if (!rawResetAt || resetsAt - Date.now() > LIMIT_RESUME_MAX_WAIT_MS) return;
    if (tries >= MAX_LIMIT_RESUMES) {
      emit("note", { text: tr("سقف مصرف {n} بار پشت هم دوباره پر شد؛ دیگر خودکار ادامه نمی‌دهد. هر وقت خواستید پیام بدهید.", { n: MAX_LIMIT_RESUMES }) });
      return;
    }
    const at = resetsAt + LIMIT_RESUME_SLACK_MS;
    const engine = provider || runLabel(chat)?.provider || null;
    store.setKv(LIMIT_RESUME_KEY, { ...limitResumes(), [chatId]: { at, tries, ...(engine ? { engine } : {}) } });
    emit("note", { text: tr("سقف مصرف پر شد. حدود ساعت {time} خودکار ادامه می‌دهد؛ برای لغو، هر پیامی بفرستید.", { time: when(at) }) });
    live(chatId);
  }

  // max: chats started per sweep, so a dozen replies waiting for one reset do not hit the engine at once.
  async function sweepLimitResumes(now = Date.now(), { max = 4 } = {}) {
    const resumed = [];
    for (const [chatId, item] of Object.entries(limitResumes()).sort(([, a], [, b]) => Number(a?.at) - Number(b?.at))) {
      if (resumed.length >= max) break;
      if (!(Number(item?.at) <= now) || active.has(chatId)) continue;
      clearLimitResume(chatId);
      const chat = store.getChat(chatId);
      if (!resumable(chat) || !autoContinue()) continue;
      limitTries.set(chatId, (Number(item.tries) || 0) + 1);
      autoSending.add(chatId);
      try {
        // A message that never reached the agent goes again as itself; otherwise «continue» — in
        // brackets where nobody types (desk.mjs reads a bracketed line as the system's, not the owner's).
        if (kept.next(chatId) >= 0) startKept(chatId, kept.next(chatId));
        else await api.send(chatId, { text: ownerTyped(store, chat) ? LIMIT_RESUME_TEXT : `[${LIMIT_RESUME_TEXT}]` });
        resumed.push(chatId);
        log.info?.(`[runner] chat ${chatId}: continued after the plan limit reset`);
      } catch (error) {
        limitTries.delete(chatId);
        log.error?.(`[runner] chat ${chatId}: continue after limit reset failed: ${error?.message || error}`);
      } finally {
        autoSending.delete(chatId);
      }
    }
    return resumed;
  }

  // A kept message where nobody types («پیام نرسید» of a job's run, a colleague's mother chat, a
  // turn the assistant started itself): sent again after KEPT_BACKOFF_MS, `max` chats per sweep so a
  // backlog does not hit the engines at once. A job's run that a later run of the same job got past
  // is let go instead. The owner's own chats wait for his «ارسال دوباره», as before.
  const fromSomeoneElse = (message) => Boolean(message && typeof message === "object" && message.from && message.from.kind !== "owner_web");
  function sweepKept(now = Date.now(), { max = 2 } = {}) {
    const started = [];
    const waiting = limitResumes();
    for (const [key, list] of store.kvWithPrefix?.("kept:") || []) {
      if (started.length >= max) break;
      const chatId = key.slice(5);
      const index = Array.isArray(list) ? list.findIndex((k) => k.fails < MAX_KEPT_RETRIES) : -1;
      if (index < 0 || active.has(chatId) || chatId in waiting) continue;
      const chat = store.getChat(chatId);
      const item = list[index];
      if (!chat || chat.archived || chat.sim || chat.parent_chat_id || chat.side_of) continue;
      if (ownerTyped(store, chat) && !fromSomeoneElse(item.message)) continue;
      const at = Number(item.at) || Date.parse(chat.updated_at) || 0;
      if (now - at > KEPT_RETRY_MAX_AGE_MS) continue;
      if (chat.job_id && store.listJobRuns?.(chat.job_id, 5).some((r) => r.chatId !== chatId && r.status === "finished" && Date.parse(r.startedAt) > at)) {
        for (const k of list) api.dropKept(chatId, k.id);
        store.appendEvent(chatId, null, "note", { text: tr("اجرای بعدی همین جاب انجام شد؛ این یکی دوباره فرستاده نمی‌شود.") });
        continue;
      }
      if (now < at + KEPT_BACKOFF_MS[Math.min(item.fails, KEPT_BACKOFF_MS.length - 1)]) continue;
      startKept(chatId, index);
      started.push(chatId);
    }
    return started;
  }

  // Kept in memory only (never in the timeline): a guess about the owner, not something anyone said.
  // One that arrives while a run is going belongs to an older turn and is dropped.
  function noteSuggestion(chatId, raw) {
    if (active.has(chatId) || !promptSuggestions()) return;
    const text = maskText(String(raw || "")).replace(/\s+/g, " ").trim();
    if (!text || text.length > MAX_SUGGESTION_CHARS) return;
    suggestions.set(chatId, text);
    live(chatId);
  }

  // Claude-only extras for a chat the owner types into: the «/» list, the suggestion, fast mode.
  function ownerExtras(chat) {
    if (!ownerTyped(store, chat)) return {};
    return {
      // The «/» list follows the repo (project skills differ); the repo-less key is the latest one.
      onCommands: (list) => {
        const next = publicCommands(list);
        if (!next) return;
        for (const key of [`${COMMANDS_KEY}:${chat.repo || ""}`, COMMANDS_KEY]) {
          if (JSON.stringify(next) !== JSON.stringify(store.getKv(key) || null)) store.setKv(key, next);
        }
      },
      ...(promptSuggestions() ? { onSuggestion: (text) => noteSuggestion(chat.id, text) } : {}),
      ...(fastWanted(store, chat.id) ? { fast: true } : {}),
    };
  }

  const sdkFor = (chat) => (providerFor ? providerFor(chat) : sdk);
  // The chat's working folder for the engine-neutral «/» commands. Passed in by index.mjs.
  const dirOf = (chat) => dirOfChat?.(chat) || null;
  const agentKey = (chat, id) => `${sdkFor(chat)?.id || ""}:${id}`;

  for (const run of store.runningRuns()) {
    const chat = store.getChat(run.chat_id);
    store.appendEvent(run.chat_id, run.id, "run.finished", {
      status: "cancelled",
      error: tr("به‌خاطر ری‌استارت سرور قطع شد — در حال ازسرگیری"),
    });
    store.finishRun(run.chat_id, run.id, "cancelled", tr("به‌خاطر ری‌استارت سرور قطع شد — در حال ازسرگیری"));
    // A crash left it running: it continues after this boot like a turn our own stop cut.
    if (chat) pending.add(chat.id, true);
  }

  async function withRetry(fn) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        if (attempt >= 3 || !RETRYABLE.test(String(error?.message || error))) throw error;
        await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
      }
    }
  }

  function errorText(error) {
    return String(error?.message || error?.name || error || "");
  }

  function isAgentBusy(error) {
    return error?.name === "AgentBusyError" || error?.code === "agent_busy" || AGENT_BUSY.test(errorText(error));
  }

  function isAgentGone(error) {
    return error?.name === "AgentNotFoundError" || error?.code === "agent_not_found" || AGENT_GONE.test(errorText(error));
  }

  // A replaced agent's kept process (config CLAUDE_BACKGROUND_TASKS) ends with it, so it never holds
  // the session or tasks nobody can stop any more.
  const placedAs = new WeakMap(); // agent -> placement(chat) when it was made
  // The repo too: a folder switch sets the old tree aside, and an agent made for it would start Claude
  // Code in a folder that no longer exists (2026-10-20: the SDK read the spawn ENOENT as «binary does not
  // match this system's libc»); a new one runs the setup that makes the new repo's tree first.
  // A colleague's conversation shows «بپرس» (or «بدون پرسیدن» while it holds his grant), but its
  // tools carry their own gates (colleague-access.mjs, index.mjs): the engine itself never stops on a
  // permission card nobody there can answer.
  const sdkMode = (chat) => {
    const root = chat?.parent_chat_id ? rootCallerOf(store, chat) : chat?.caller;
    if (colleagueCaller(root)) return "agent";
    if (chat?.mode === "plan") return "plan";
    if (stepDownFor(chat)?.restricted) return "ask";
    return chat?.mode || "agent";
  };
  // A colleague chain's full access (colleague-access.mjs) is part of it: his yes, or its end, makes
  // every chat of that chain (also a sub-chat made before it) start its next turn with new tools.
  const grantLive = (chat) => fullAccessLive(store, chat.parent_chat_id ? store.rootChatId?.(chat.id) || chat.id : chat.id);
  // The mode itself, not «agent or auto»: «خودکار» (auto) runs without asking (ownerBypass in index.mjs), so
  // an agent made under «agent» kept asking after the switch, and one made under «auto» kept not asking.
  const placement = (chat) => `${store.getChat(store.rootChatId?.(chat.id) || chat.id)?.mode || "agent"}|${genv("CLAUDE_HOST", "off")}|${chat.mode || "agent"}|${chat.repo || ""}|${Boolean(shellHeld(chat))}|${Boolean(stepDownFor(chat)?.restricted)}|${grantLive(chat)}`;
  // The account that made a session: a session id must never be resumed under another account or engine
  // (e.g. handing Claude's session UUID to Antigravity ACP or vice versa threw «No conversation found with session ID»).
  const SESSION_OWNER = (chatId) => `session-owner:${chatId}`;
  const sessionOwnerOk = (chat) => {
    const now = runLabel(chat)?.provider || null;
    if (!chat?.agent_id || !now) return true;
    const owner = store.getKv?.(SESSION_OWNER(chat.id));
    if (owner && owner.agentId === chat.agent_id) {
      return !owner.provider || owner.provider === now;
    }
    const last = store.lastRunProvider?.(chat.id) || null;
    return !last || last === now;
  };
  const noteSessionOwner = (chat, agentId) => {
    const provider = runLabel(chat)?.provider || null;
    if (agentId && provider) store.setKv?.(SESSION_OWNER(chat.id), { agentId, provider });
  };
  const liveAgent = (chatId) => {
    const chat = store.getChat(chatId);
    return bgAgents.get(chatId) || (chat?.agent_id ? agents.get(agentKey(chat, chat.agent_id)) : null) || null;
  };
  const evict = (chat, agentId) => {
    const old = agents.get(agentKey(chat, agentId));
    agents.delete(agentKey(chat, agentId));
    try {
      old?.close?.();
    } catch {
      /* already closed */
    }
  };
  // A deleted chat's engine session (and the process keeping its wake-ups) closes with it: the row
  // is gone, so the deleted event carries the chat as it was (db.mjs deleteChat).
  store.bus?.on?.("chats", (change) => {
    if (change?.type !== "deleted" || !change.chat || active.has(change.chatId)) return;
    if (change.chat.agent_id) evict(change.chat, change.chat.agent_id);
    const waker = wakeAgents.get(change.chatId);
    if (!waker) return;
    wakeAgents.delete(change.chatId);
    try {
      waker.close?.();
    } catch {
      /* already closed */
    }
  });

  async function createFresh(chat) {
    if (chat.agent_id) evict(chat, chat.agent_id);
    store.setAgentId(chat.id, null);
    const options = await agentOptions({ ...chat, agent_id: null });
    const provider = sdkFor(chat);
    const agent = await withRetry(() => provider.create(options));
    madeBy.set(agent, provider);
    placedAs.set(agent, placement(chat));
    agents.set(agentKey(chat, agent.agentId), agent);
    wireBackground(chat.id, agent);
    store.setAgentId(chat.id, agent.agentId);
    noteSessionOwner(chat, agent.agentId);
    return agent;
  }

  const compacting = new Map(); // chatId -> the summary being written for its next session (agentFor)
  async function agentFor(chat, { forceFresh = false } = {}) {
    usedAt.set(chat.id, Date.now());
    if (forceFresh) return createFresh(chat);
    // A long session on an engine that resends it all: summarized first, then a fresh session from it.
    const ctx = chat.agent_id ? store.getKv?.(`${CTX_KEY}${chat.id}`) : null;
    if (ctx && compactDue(chat, ctx)) {
      const runId = active.get(chat.id)?.runId;
      let job = compacting.get(chat.id);
      if (!job) {
        job = compactChat(chat, ctx).catch(() => false);
        compacting.set(chat.id, job);
      }
      if (runId) store.appendEvent(chat.id, runId, "run.phase", { phase: "summarizing" });
      // The summary is written by a helper engine that may queue behind the account's other turns: one took
      // 11 minutes on a busy install and the owner's turn sat «connecting» the whole time (2026-12-28). The turn
      // waits a short while; past that it goes on in its session and the summary serves the next turn.
      const done = await Promise.race([job, new Promise((resolve) => setTimeout(() => resolve(undefined), compactWaitMs).unref?.())]);
      if (done !== undefined) {
        compacting.delete(chat.id);
        store.deleteKv?.(`${CTX_KEY}${chat.id}`);
        if (done) return createFresh(store.getChat(chat.id) || chat);
      }
    }
    const cached = chat.agent_id ? agents.get(agentKey(chat, chat.agent_id)) : null;
    // Rebuild cached permissions when the chat or its root changes mode.
    const currentProvider = sdkFor(chat);
    // A resumed MCP bridge must get this turn's grants and tool handlers, even when placement is unchanged.
    if (cached && !currentProvider?.refreshToolsPerTurn && madeBy.get(cached) === currentProvider && placedAs.get(cached) === placement(chat) && sessionOwnerOk(chat)) return cached;
    if (cached) evict(chat, chat.agent_id);
    // The route moved the chat to another account since its session was made: a fresh, seeded session.
    if (chat.agent_id && !sessionOwnerOk(chat)) {
      log.error?.(`[runner] chat ${chat.id}: session ${chat.agent_id} belongs to another account — starting fresh`);
      return createFresh(chat);
    }
    const options = await agentOptions(chat);
    const provider = sdkFor(chat);
    try {
      const agent = chat.agent_id
        ? await withRetry(() => provider.resume(chat.agent_id, options))
        : await withRetry(() => provider.create(options));
      madeBy.set(agent, provider);
      placedAs.set(agent, placement(chat));
      agents.set(agentKey(chat, agent.agentId), agent);
      wireBackground(chat.id, agent);
      if (agent.agentId !== chat.agent_id) store.setAgentId(chat.id, agent.agentId);
      noteSessionOwner(chat, agent.agentId);
      return agent;
    } catch (error) {
      if (chat.agent_id && isAgentGone(error)) {
        log.error?.(`[runner] resume ${chat.agent_id} gone — creating fresh agent`);
        return createFresh(chat);
      }
      throw error;
    }
  }

  // relabel: () => the model options for the engine this run will REALLY use. agentFor can take many seconds
  // (a fresh process warms its sign-in checks meanwhile), and the route can change under it: a label taken before
  // sent «sonnet» to Codex (2026-12-02, chat pinned on openai-codex:gpt-6.2-astra after a restart). The model is
  // therefore read again here, once the agent exists, against the same engine sdkFor picks below.
  async function startSdkRun(chat, message, sendOpts, { relabel = null } = {}) {
    let agent = await agentFor(chat);
    const provider = sdkFor(chat);
    if (relabel) sendOpts = { ...sendOpts, ...relabel() };
    const send = (target) => {
      if (!madeBy.get(target)?.refreshToolsPerTurn) return target.send(message, sendOpts);
      const previousId = target.agentId;
      const key = agentKey(chat, previousId);
      return target.send(message, {
        ...sendOpts,
        // These engines learn their native ID on the first turn. Persist it before a restart
        // or a refresh of the tool policy makes the runner reconstruct the adapter from the DB.
        onSessionId(id) {
          if (id === previousId || agents.get(key) !== target || store.getChat(chat.id)?.agent_id !== previousId) return;
          store.setAgentId(chat.id, id);
          noteSessionOwner(chat, id);
          agents.delete(key);
          agents.set(agentKey(chat, id), target);
        },
      });
    };
    try {
      // A PDF reaches only an engine that reads one; the others are told it is there.
      message = forEngine(message, pdfKind(provider));
      return await withRetry(() => send(agent));
    } catch (error) {
      if (!isAgentBusy(error) && !isAgentGone(error)) throw error;

      // Stuck provider run after a hard kill / restart: cancel then retry once on same agent.
      if (isAgentBusy(error) && chat.agent_id && typeof provider.clearStuck === "function") {
        try {
          await provider.clearStuck(chat.agent_id, await agentOptions(chat));
          agent = await agentFor(store.getChat(chat.id) || chat);
          return await send(agent);
        } catch (retryError) {
          error = retryError;
          if (!isAgentBusy(error) && !isAgentGone(error)) throw error;
        }
      }

      log.error?.(`[runner] agent ${chat.agent_id || "new"} busy/gone — minting fresh (${errorText(error)})`);
      agent = await createFresh(store.getChat(chat.id) || chat);
      return await send(agent);
    }
  }

  // The annotate line goes on when the turn starts (not when a message is queued, kept or resumed):
  // what it says — the assistant's unanswered sends — may change while a message waits behind a turn.
  function withNote(chatId, message) {
    let note = null;
    try {
      // The message text too: relevant knowledge notes are picked by it (index.mjs annotate).
      note = annotate(chatId, typeof message === "string" ? message : String(message?.text || ""));
    } catch (error) {
      log.error?.(`[runner] annotate ${chatId}: ${error.message}`);
    }
    if (!note) return message;
    // The note quotes what the agent sent a colleague, which that colleague may have steered: inert
    // for Claude Code's «@path» / «/command» parser; other engines have none and get it as written.
    const kind = sdkFor(store.getChat(chatId))?.kind;
    if (!kind || kind === "claude") note = inertText(note);
    return typeof message === "string" ? `${note}\n\n${message}` : { ...message, text: `${note}\n\n${message?.text || ""}` };
  }

  async function execute(chatId, entry, message) {
    const { runId } = entry;
    // Only what goes to the engine carries the note: a kept or fallback copy of this message is
    // the plain one, and gets a fresh note when it runs again.
    const sdkMessage = withNote(chatId, message);
    const emit = (type, data) => {
      entry.lastEventAt = Date.now();
      if (type === "usage") {
        rememberWindow(entry.provider, data?.model || entry.model, data?.contextWindow);
        // The context the last request sent: an engine's own `context` (Codex), else OpenAI's prompt_tokens
        // (cache included, one completion each), else input + cache. A turn's total over all its requests
        // (summed: ACP agents, OpenCode) is no context size: 20 requests of 28k read as 555k and compacted every
        // Antigravity turn, the next one waiting for it (2026-12-29). The next turn is compacted first when it is
        // too much (compactDue).
        const tokens = Number(data?.context) || (data?.summed ? 0 : Number(data?.prompt_tokens) || (Number(data?.input) || 0) + (Number(data?.cacheRead) || 0) + (Number(data?.cacheWrite) || 0));
        if (tokens) entry.ctx = { tokens, window: Number(data?.contextWindow) || 0, provider: entry.provider, model: data?.model || entry.model };
      }
      if (type === "run.finished" && entry.ctx) store.setKv?.(`${CTX_KEY}${chatId}`, entry.ctx);
      store.appendEvent(chatId, runId, type, data);
    };
    let status = "error";
    let error = null;
    let cont = false;
    try {
      const chat = store.getChat(chatId);
      emit("run.phase", { phase: "connecting" });
      const label = runLabel(chat);
      // The account this run is on: a plan limit marks this one, not whatever the chat routes to
      // when the error comes back (the owner may have moved the agent meanwhile — 2026-10-18 the
      // API-key account got marked with the subscription's weekly limit and every chat stalled).
      entry.provider = label.provider;
      entry.model = label.model;
      runAccount.set(chatId, label.provider);
      // «Connecting» can take long (a new engine, a fresh session) and has no run to cancel yet: Stop or
      // «فوری» wakes this race so the turn ends now instead of after the engine finally answers.
      const woken = new Promise((resolve) => (entry.wakeConnecting = () => resolve(null)));
      // The pinned model rides along only when the run really goes to its own account: when the account is
      // out (Kimi «not available») and the run moved to Cursor, «openai-kimicode:kimi-code/k3.1-pro» is not a
      // Cursor model and the run died with «Cannot use this model» (a job's chat, 2026-12-08).
      const pinnedFor = (l, c) => {
        const m = /^((?:cursor|claude|openai|qoder|opencode)(?:-[a-z0-9]{1,24})?):/.exec(String(c.model || ""));
        return !m || m[1] === l.provider ? c.model : null;
      };
      const modelOptsOf = (l, c) => ({
        ...(l.model && l.model !== "auto" ? { model: { id: l.model } } : pinnedFor(l, c) ? { model: { id: pinnedFor(l, c) } } : {}),
        ...(l.effort ? { effort: l.effort } : {}),
      });
      const relabel = () => {
        const c = store.getChat(chatId) || chat;
        const l = runLabel(c);
        if (l.provider !== entry.provider) {
          entry.provider = l.provider;
          runAccount.set(chatId, l.provider);
        }
        entry.model = l.model;
        return { model: undefined, effort: undefined, ...modelOptsOf(l, c) };
      };
      const connecting = startSdkRun(chat, sdkMessage, {
        ...modelOptsOf(label, chat),
        // A permission mode (auto/ask/edits) is Claude's; other engines read only «plan».
        mode: sdkMode(chat),
        // Claude & Qoder Agent SDKs: other engines' SDKs get no options they do not know.
        // userMessageId: the turn's file checkpoint, used where Claude keeps one (run.checkpoint).
        ...(sdkFor(chat)?.kind === "claude" || sdkFor(chat)?.kind === "qoder" ? { ...ownerExtras(chat), userMessageId: randomUUID() } : {}),
        onDelta: ({ update }) => {
          if (update?.type === "fast-mode") {
            const before = fastStates.get(chatId);
            fastStates.set(chatId, { state: update.state, reason: update.reason || null });
            if (before?.state !== update.state || before?.reason !== (update.reason || null)) live(chatId);
          }
          for (const event of eventsFromUpdate(update)) {
            // Text the light model wrote after upgrade_model is not the answer (the boundary below).
            if (event.type === "tool.done" && String(event.data?.name || "").endsWith(UPGRADE_TOOL)) entry.upgradeCalled = true;
            else if (event.type === "text" && entry.upgradeCalled && String(event.data?.text || "").trim()) entry.textAfterUpgrade = true;
            if (!QUIET_EVENTS.has(event.type) && !entry.produced) {
              entry.produced = true;
              reached(chatId, entry);
            }
            trackTail(entry, event);
            emit(event.type, event.data);
          }
        },
      }, { relabel });
      connecting.catch(() => {});
      const run = await Promise.race([connecting, woken]);
      if (!run) {
        // Stopped while still connecting: whatever connects later is cancelled at once, never run.
        connecting.then((late) => late && cancelSdkRun(late)).catch(() => {});
        throw new Error("cancelled while connecting");
      }
      entry.run = run;
      store.setSdkRunId(runId, run.id);
      // A rewind to this turn's message puts the files it edits back (rewindFiles below).
      if (run.checkpoint) emit("run.checkpoint", run.checkpoint);
      // The engine has the turn: its «در صف» messages leave the waiting list now, not at the first
      // text — a long think kept them «در صف» above the box while the agent worked on them.
      reached(chatId, entry);
      if (entry.cancelRequested) await cancelSdkRun(run);
      let result = await run.wait();
      // A further leg of the same run, in the same session: one answer for the colleague, one
      // run.finished for its readers.
      const goOn = async (text, modelOpts) => {
        emit("run.phase", { phase: "connecting" });
        entry.tail = "";
        entry.endedOnTool = false;
        const next = await startSdkRun(store.getChat(chatId) || chat, text, {
          ...modelOpts,
          mode: sdkMode(store.getChat(chatId) || chat),
          ...(sdkFor(chat)?.kind === "claude" ? { ...ownerExtras(chat), userMessageId: randomUUID() } : {}),
          onDelta: ({ update }) => {
            for (const event of eventsFromUpdate(update)) {
              trackTail(entry, event);
              // The run row keeps the light model; this leg's usage names the model it really ran on, or a
              // Sonnet leg was priced as Haiku (upgrade_model's cost was ~20x under-counted).
              emit(event.type, event.type === "usage" && modelOpts?.model?.id ? { ...event.data, model: modelOpts.model.id } : event.data);
            }
          },
        });
        entry.run = next;
        if (entry.cancelRequested) await cancelSdkRun(next);
        return next.wait();
      };
      // The light model asked for the stronger one (model-upgrade.mjs): the run goes on on that model.
      const up = normalizeStatus(result.status, entry.cancelRequested) === "finished" ? upgrades?.take(chatId) : null;
      if (up) {
        // The answer is the text after the last tool (timeline finalText): what the light model
        // wrote after asking is cut off by a step of its own.
        if (entry.textAfterUpgrade) {
          const callId = `${UPGRADE_TOOL}-${runId}`;
          emit("tool.started", { callId, name: UPGRADE_TOOL, args: { model: up.model } });
          emit("tool.done", { callId, name: UPGRADE_TOOL, result: { content: [{ type: "text", text: JSON.stringify({ model: up.model }) }] } });
        }
        emit("note", { text: tr("ادامه با مدل قوی‌تر ({model})", { model: up.model }) + (up.reason ? ` — ${up.reason}` : "") });
        result = await goOn(upgradeNote(up.reason), { model: { id: up.model }, ...(up.effort ? { effort: up.effort } : {}) });
      }
      // An answer to a colleague that says the owner was told, or leaves a decision with him, while
      // nothing of this conversation reached him (owner-reach.mjs): it goes on once, to ask him or
      // to drop the line, before the colleague gets it.
      let claim = null;
      try {
        if (normalizeStatus(result.status, entry.cancelRequested) === "finished") claim = ownerClaimCheck(store.getChat(chatId) || chat, entry.tail || "");
      } catch (checkError) {
        log.error?.(`[runner] owner claim check ${chatId}: ${checkError.message}`);
      }
      if (claim?.nudge) {
        // The answer is the text after the last tool (timeline finalText, peers' final text): a step
        // here cuts the refused first answer off, so the colleague gets only the rewritten one —
        // never the wrong claim glued above its correction.
        const callId = `owner_reach_check-${runId}`;
        emit("tool.started", { callId, name: "owner_reach_check", args: {} });
        emit("tool.done", { callId, name: "owner_reach_check", result: { content: [{ type: "text", text: JSON.stringify({ rewrite: true }) }] } });
        emit("note", { text: claim.note, supersedes: true });
        const same = up
          ? { model: { id: up.model }, ...(up.effort ? { effort: up.effort } : {}) }
          : { ...(label.model && label.model !== "auto" ? { model: { id: label.model } } : pinnedFor(label, chat) ? { model: { id: pinnedFor(label, chat) } } : {}), ...(label.effort ? { effort: label.effort } : {}) };
        result = await goOn(claim.nudge, same);
      }
      status = normalizeStatus(result.status, entry.cancelRequested);
      // A dead VPN is worded as a dead VPN, not as a refused login (and its account stays in routing).
      if (status === "error" && result.error && !entry.produced) result = { ...result, error: await explainEgressImpl(result.error, { provider: entry.provider }) };
      if (status === "error") error = result.error?.message || "run failed";
      const limitCode = result.error?.code;
      const asking = status === "error" && askFallback(store.getChat(chatId));
      // Auto mode moves exactly where it did before (autoFallback; engines that do not say: both
      // codes). Ask mode acts only on a spent plan.
      const autoMoves = result.error?.autoFallback ?? (limitCode === "plan_limit" || limitCode === ENGINE_UNAVAILABLE);
      if (status === "error" && (asking ? limitCode === "plan_limit" : autoMoves)) {
        entry.limitMove = true;
        const limitedChat = store.getChat(chatId);
        const limitTried = new Set(entry.limitTried || []);
        const usedProvider = entry.provider || runLabel(limitedChat)?.provider;
        if (usedProvider) limitTried.add(usedProvider);
        const moves = onPlanLimit(limitedChat, result.error, entry.provider, entry.model);
        const nextProvider = runLabel(limitedChat)?.provider;
        // Walk across all accounts in a multi-account pool (e.g. 6 Gemini accounts) until one runs
        // or none are left; fall back to the single-retry guard when runLabel has no provider.
        const canHop = moves && (!entry.retried || (Boolean(nextProvider) && !limitTried.has(nextProvider) && limitTried.size < MAX_LIMIT_HOPS));
        // PLAN_FALLBACK=ask: never moves by itself; the owner is asked once the run has ended.
        if (askFallback(limitedChat)) {
          // Same model on another account: no card, the run moves (labelled); else ask.
          const hop = canHop ? accountHop(limitedChat) : null;
          if (hop) {
            entry.retryOnFallback = true;
            entry.limitHop = true;
            entry.limitTried = limitTried;
            entry.hop = hop;
          }
          else {
            entry.limitError = result.error;
            entry.offerFallback = { provider: entry.provider || runLabel(limitedChat).provider };
          }
        } else if (canHop) {
          entry.retryOnFallback = true;
          entry.limitHop = true;
          entry.limitTried = limitTried;
          // Auto mode too: another account of the same model goes on in the same session (it lost
          // the whole context to a text-only reseed before — a colleague, 2026-10-21).
          entry.hop = accountHop(limitedChat) || null;
        }
        else entry.limitError = result.error;
      }
      // A session the provider only discovers is gone at send time: retry once on a fresh one.
      if (status === "error" && result.error?.code === "agent_not_found" && !entry.retried && !entry.produced && !entry.cancelRequested) {
        entry.retryOnFallback = true;
        entry.goneRetry = true;
      }
      // The same for a 400 that rejects the resumed history: drop the session, reseed from the text.
      if (status === "error" && HISTORY_REJECTED.test(String(result.error?.message || "")) && store.getChat(chatId)?.agent_id && !entry.retried && !entry.produced && !entry.cancelRequested) {
        entry.retryOnFallback = true;
        entry.goneRetry = true;
      }
      // Another Claude Code process was renewing this account's token: wait for it, still holding the
      // chat (what arrives meanwhile queues behind), then the same turn once more on the same session.
      if (status === "error" && result.error?.code === "oauth_refresh_busy" && !entry.retried && !entry.produced && !entry.cancelRequested) {
        await new Promise((resolve) => setTimeout(resolve, oauthRefreshWaitMs));
        if (!entry.cancelRequested) {
          entry.emptyRetry = true;
          entry.retryOnFallback = true;
        }
      }
      // An empty result (success, no text, no tool, no output token) is a transient engine hiccup:
      // send the same message once more on the same session before the owner sees an error.
      if (status === "error" && result.error?.code === "no_answer" && !entry.retried && !entry.produced) {
        entry.emptyRetry = true;
        entry.retryOnFallback = true;
      }
      // Empty again on the retry: the account itself answers nothing (zero tokens in a few seconds —
      // 15 on hub and 10 on a colleague's install in two days, always on the same accounts). It rests
      // 15 minutes like a plan limit and the turn goes to another account, the session kept when it
      // is the same model.
      if (status === "error" && result.error?.code === "no_answer" && entry.afterEmpty && !entry.produced) {
        const chat = store.getChat(chatId);
        if (onPlanLimit(chat, { message: result.error.message, resetsAt: Date.now() + 15 * 60_000 }, entry.provider, entry.model)) {
          entry.retryOnFallback = true;
          entry.hop = accountHop(chat) || null;
        }
      }
      // A refused login (an expired OAuth that could not be renewed, or a blocked Antigravity account):
      // the account leaves routing and the turn walks across the remaining accounts in the pool until one
      // answers, keeping the session when it is the same model.
      const authCode = result.error?.code;
      const isAuthErr = authCode === "license_required" || ["auth_failed", "auth"].includes(authCode);
      if (status === "error" && !entry.cancelRequested && isAuthErr) {
        const chat = store.getChat(chatId);
        const authTried = new Set(entry.authTried || []);
        const usedProvider = entry.provider || runLabel(chat)?.provider;
        if (usedProvider) authTried.add(usedProvider);
        const moved = (authCode === "license_required" || !entry.produced) ? onAuthFailed(chat, result.error, entry.provider) : false;
        const nextProvider = runLabel(chat)?.provider;
        const canHopAuth = moved && !entry.produced && (!entry.retried || entry.afterGone || (Boolean(nextProvider) && !authTried.has(nextProvider) && authTried.size < 8));
        if (canHopAuth) {
          entry.retryOnFallback = true;
          entry.authTried = authTried;
          const hop = accountHop(chat);
          entry.hop = hop ? { ...hop, why: "auth" } : null;
        }
      }
    } catch (caught) {
      status = entry.cancelRequested ? "cancelled" : "error";
      error = status === "error" ? String(caught?.message || caught) : null;
      if (status === "error") log.error?.(`[runner] chat ${chatId}: ${error}`);
    } finally {
      // sweepStale() may already have finalized this run locally (the SDK never confirmed the
      // cancel) — do not double-write run state if the stuck promise eventually settles anyway.
      // The next message starts on the light model again.
      upgrades?.end(chatId);
      if (!entry.forcedDone) {
        onCancel(chatId); // releases a question still waiting when the run ends for any reason
        // Nothing reached the owner: keep the message for «ارسال دوباره» (a fallback retry handles itself).
        const keep = status === "error" && !entry.produced && !entry.retryOnFallback;
        // Cut by our own stop (a deploy), not by the owner: the turn continues after the next boot.
        cont = Boolean(entry.cut) && status === "cancelled";
        if (cont) error = tr("به‌خاطر ری‌استارت سرور قطع شد — بعد از بالا آمدن ادامه می‌دهد");
        // The queued messages this turn carries and the engine never got: a cancel dropped them.
        // Kept, retried elsewhere, or continued later, they are still waiting.
        if (!keep && !cont && !entry.retryOnFallback && !entry.run) markQueued(chatId, entry.turn.ids, "dropped");
        runq.save(chatId, cont ? entry.turn : null, entry.queue);
        // entry.carried, not turn.ids: reached() emptied those when the engine accepted the turn.
        if (keep && !entry.keptId) kept.push(chatId, entry.raw ?? message, entry.carried);
        if (keep && entry.leadNote && !store.getKv(NOTE_KEY(chatId))) store.setKv(NOTE_KEY(chatId), entry.leadNote);
        if (keep && entry.offerFallback) entry.offerFallback.keptId = entry.keptId || kept.list(chatId).at(-1)?.id || null;
        if (keep && entry.keptId) {
          kept.update(chatId, entry.keptId, (k) => [{ ...k, fails: k.fails + 1, at: Date.now() }]);
          if (kept.list(chatId).find((k) => k.id === entry.keptId)?.fails === MAX_KEPT_RETRIES) {
            entry.keptGaveUp = true;
            emit("note", { text: tr("این پیام {n} بار بی‌جواب ماند؛ دیگر خودکار فرستاده نمی‌شود و پیام‌های تازه‌تر منتظرش نمی‌مانند. «دوباره» یا «حل شد» (یا «بستن») را بزنید.", { n: MAX_KEPT_RETRIES }) });
          }
        }
        // A retry that got an answer out: the kept message is delivered.
        if (entry.keptId && !keep) {
          kept.update(chatId, entry.keptId, () => []);
          entry.keptDelivered = true;
        }
        // The chat got through on a message of its own: one given up on (MAX_KEPT_RETRIES) is behind
        // it now — the owner moved on — and leaves the board instead of waiting there for good.
        if (status === "finished" && !entry.keptId) {
          for (const item of kept.list(chatId).filter((k) => k.fails >= MAX_KEPT_RETRIES)) {
            kept.update(chatId, item.id, () => []);
            markQueued(chatId, item.ids, "dropped");
          }
        }
        if (entry.limitError) planLimitResume(chatId, entry.limitError, emit, entry.provider);
        else if (!entry.retryOnFallback) limitTries.delete(chatId);
        // The chat got through: nothing is left to continue.
        if (status === "finished") clearLimitResume(chatId);
        const retrying = Boolean(entry.retryOnFallback && !stopping);
        entry.follow = !retrying && shouldFollowUp(chatId, entry, status);
        entry.designStep = shouldDesignGate(chatId, entry, status, entry.follow || retrying);
        // retrying / continues: another run of the same turn starts right after this one (a fallback/hop/fresh
        // session, or a follow-through turn). Readers that act on a turn's end wait for the final run.finished.
        emit("run.finished", {
          status,
          ...(error ? { error } : {}),
          ...(keep ? { undelivered: true } : {}),
          ...(entry.follow || entry.designStep ? { continues: true } : {}),
          ...(retrying ? { retrying: true } : {}),
        });
        store.finishRun(chatId, runId, status, error);
        active.delete(chatId);
      }
    }
    if (entry.forcedDone) return;
    // Stopping: nothing starts now. A cut turn and what queued behind it wait in runq for the boot.
    if (stopping) {
      if (cont || entry.queue.length) pending.add(chatId, cont);
      return;
    }
    // No card when a queued message is about to start (it would be withdrawn at once) or on a Stop.
    const keptFollows = kept.next(chatId) >= 0 && (entry.keptDelivered || entry.keptGaveUp || entry.drainKept);
    if (entry.offerFallback && status === "error" && !entry.cancelRequested && !entry.queue.length && !keptFollows) {
      // The reset time as the engine said it; never a guess shown as «تا ساعت X».
      const resetsAt = entry.limitError?.resetsAt || resetFromText(entry.limitError?.message);
      offerFallback(chatId, runId, entry.offerFallback.provider, entry.raw ?? message, resetsAt, entry.offerFallback.keptId);
    }
    if (entry.retryOnFallback) {
      // Only a same-account empty-turn retry keeps the Claude session. Moving across Claude accounts
      // (`entry.hop`) starts a fresh session seeded with the chat history so Account B never sends
      // `--resume` with Account A's session UUID (both a cross-account fingerprint and missing across
      // isolated CLAUDE_CONFIG_DIR folders); accountMoveNote + seedMessages carry the context over.
      const keepSession = Boolean(entry.emptyRetry && !entry.hop && store.getChat(chatId)?.agent_id);
      if (entry.hop && !keepSession) {
        const raw = entry.raw ?? message;
        entry.rerunMessage = withLeadNote(raw, accountMoveNote(entry.hop, doneTools(store, runId)));
      }
      // The session handle belongs to the limited provider; the next run starts fresh elsewhere.
      if (!keepSession) store.setAgentId(chatId, null);
      // An automatic continue that moved engines is still that continue (its try count stays).
      const carry = limitTries.has(chatId);
      if (carry) autoSending.add(chatId);
      const retryId = startRun(chatId, entry.rerunMessage ?? message, entry.queue.splice(0), { ids: entry.carried, turnText: entry.turn.text, fallback: !entry.emptyRetry, limitMove: Boolean(entry.limitMove), ...(entry.hop ? { raw: entry.raw ?? message } : {}) });
      if (carry) autoSending.delete(chatId);
      const next = active.get(chatId);
      if (next?.runId === retryId) {
        next.retried = true;
        if (entry.limitTried) next.limitTried = entry.limitTried;
        if (entry.authTried) next.authTried = entry.authTried;
        if (entry.emptyRetry) next.afterEmpty = true;
        if (entry.goneRetry) next.afterGone = true;
      }
      return;
    }
    if (status === "finished" && !entry.follow && !entry.designStep) {
      Promise.resolve().then(() => onFinished(chatId)).catch(() => {});
      // Plain Anthropic Claude emits its own prompt_suggestion frame right after the result; every other
      // engine (OpenAI, Codex, Antigravity/Gemini, OpenCode, GLM, custom endpoints, Qoder, Cursor, ACP)
      // generates its next-prompt suggestion here via suggestPrompt without requiring any Claude account.
      const latestChat = store.getChat(chatId);
      const runSdk = latestChat ? sdkFor(latestChat) : null;
      const nativeClaudeSuggestion = runSdk?.kind === "claude" && !runSdk?.endpoint;
      if (latestChat && suggestPrompt && promptSuggestions() && !nativeClaudeSuggestion && !suggestions.has(chatId) && !entry.queue.length && ownerTyped(store, latestChat)) {
        const rawTurn = entry.raw ?? message;
        const userText = typeof rawTurn === "string" ? rawTurn : String(rawTurn?.text || "");
        const assistantText = String(entry.tail || "").trim();
        if (assistantText) {
          Promise.resolve()
            .then(() => suggestPrompt({ chat: latestChat, userText, assistantText }))
            .then((text) => {
              if (text && !suggestions.has(chatId)) noteSuggestion(chatId, text);
            })
            .catch(() => {});
        }
      }
    }
    // The account that just served a whole turn is alive: its stale «limited» mark goes (2026-12-03 —
    // Antigravity accounts stayed marked limited until a reset hours away while answering fine).
    if (status === "finished") try { onTurnServed(entry.provider, entry.model); } catch {}
    if (followUp(chatId, entry.follow)) return;
    if (designFollowUp(chatId, entry.designStep)) return;
    // Everything that queued up during the run goes in as ONE turn: separate turns answered each
    // stale message on its own (a colleague got three replies in a minute, 2026-09-25).
    const queued = entry.queue.splice(0);
    // While kept messages wait, what queued joins the end of that FIFO instead of jumping it.
    if (kept.next(chatId) >= 0 && queued.length) {
      kept.push(chatId, mergeQueued(messagesOf(queued)), idsOf(queued));
      runq.save(chatId, null, []);
      entry.drainKept = true;
    } else if (queued.length) {
      startRun(chatId, mergeQueued(messagesOf(queued)), [], { ids: idsOf(queued) });
      return;
    }
    // The next kept message goes when this run was a retry that got through (or gave up), or the
    // owner sent something during it; a first failure waits for «ارسال دوباره».
    if (!entry.cancelRequested && kept.next(chatId) >= 0 && (entry.keptDelivered || entry.keptGaveUp || entry.drainKept)) {
      startKept(chatId, kept.next(chatId));
    }
  }

  // Several queued messages as one turn: their texts, pictures and PDFs together (attachments.mjs).
  const mergeQueued = mergeMessages;

  // The turn's queued messages reached the agent: their labels say so now, once.
  function reached(chatId, entry) {
    if (!entry.turn.ids.length) return;
    markQueued(chatId, entry.turn.ids, "started");
    entry.turn.ids = [];
    if (active.get(chatId) === entry) persist(chatId, entry);
  }

  // queue: { message, id } each (id: its «در صف» user event). ids: the «در صف» events this turn
  // carries. turnText: what a continue after a restart quotes (a continue's own message is the
  // resume prompt, not the request it continues).
  // raw: the message without a system lead note (a plan-limit rerun), for a later card or kept copy.
  function startRun(chatId, message, queue = [], { keptId = null, ids = [], turnText = null, fallback = false, raw = null, limitMove = false } = {}) {
    const runId = store.startRun(chatId);
    const chat = store.getChat(chatId);
    const text = turnText ?? (typeof message === "string" ? message : message?.text || "");
    // carried: the «در صف» ids this turn holds, kept after reached() empties turn.ids, so a kept or
    // fallback copy of the turn still carries them.
    const entry = { runId, run: null, cancelRequested: false, cancelRequestedAt: null, forcedDone: false, queue, lastEventAt: Date.now(), keptId, turn: { text, ids }, carried: [...ids], raw };
    active.set(chatId, entry);
    persist(chatId, entry);
    if (suggestions.delete(chatId)) live(chatId);
    if (!autoSending.has(chatId)) limitTries.delete(chatId);
    withdrawFallback(chatId);
    const label = runLabel(chat);
    const lead = store.getKv?.(NOTE_KEY(chatId));
    if (lead) {
      store.deleteKv(NOTE_KEY(chatId));
      // Only on the engine it was written for: back on the old one, the note is stale and dropped.
      if (lead.provider === label.provider) {
        entry.raw = entry.raw ?? message;
        entry.leadNote = lead;
        message = withLeadNote(message, lead.note);
      }
    }
    const moved = store.getKv?.(FALLBACK_KEY(chatId));
    const hopNow = askFallback(chat) ? accountHop(chat) : null;
    if (moved && moved.provider !== label.provider && !hopNow) {
      // Moved off the fallback engine (the picker, a profile change): back on the engine that hit
      // the limit, its own session (with the conversation) resumes.
      if (label.provider === moved.fromProvider && moved.fromAgentId && !store.getChat(chatId)?.agent_id) store.setAgentId(chatId, moved.fromAgentId);
      store.deleteKv(FALLBACK_KEY(chatId));
    }
    let movedLine = null;
    try {
      movedLine = moveNote(chat);
    } catch (noteError) {
      log.error?.(`[runner] move note ${chatId}: ${noteError.message}`);
    }
    if (movedLine) store.appendEvent(chatId, null, "note", { text: movedLine });
    const sd = syncStepDown(store.getChat(chatId) || chat);
    const liveChat = store.getChat(chatId) || chat;
    store.appendEvent(chatId, runId, "run.started", {
      model: label.model,
      mode: liveChat.mode,
      provider: label.provider,
      ...(label.effort ? { effort: label.effort } : {}),
      ...(keptId ? { retry: true } : {}),
      // «چرا؟»: this run is the same message again on another engine after a plan limit.
      ...(fallback ? { fallback: true } : {}),
      // This rerun moved because of a plan limit (not a lost session): read by peers' envelope.
      ...(limitMove ? { limitMove: true } : {}),
      ...(hopNow ? { movedFrom: { from: String(hopNow.from || ""), account: String(hopNow.account || "") } } : fallbackLabel(chatId, label.provider)),
    });
    if (sd?.restricted) offerStepDown(chatId, runId, sd);
    execute(chatId, entry, message);
    return runId;
  }


  // Best effort: a picture that cannot be stored must not stop the message.
  function keepAttachments(chatId, images, files) {
    const keep = (name, mimeType, data) => {
      try {
        return store.saveMedia({ chatId, mimeType, data: Buffer.from(String(data), "base64"), meta: { name, source: "attachment" } });
      } catch {
        return null;
      }
    };
    const imageIds = images.map((image, i) => keep(`image-${i + 1}`, image.mimeType || "image/png", image.data)).filter(Boolean);
    const fileIds = files.map((file) => keep(file.name, file.mimeType, file.data));
    return { imageIds, fileIds };
  }

  const api = {
    // intent: "send" (fails when busy), "queue" (after current run), "steer" (inject into current run)
    // clientId: the page's own id for this message (app.mjs de-duplicates resends by it).
    // from: who wrote it when it is not the owner ({ kind, name, personId }; a colleague's Telegram
    // message in a mother chat) — kept on the user event so the page can say so.
    // ownerText: the owner wrote this text (the composer, a new or side chat, an edit, a note). Any
    // other text — a peer agent, a colleague, a job, chat_send, a suggestion — reaches the agent
    // inert (redact.mjs inertText): no live "@path" and no leading "/" command. The event keeps
    // the text as written.
    // files: PDFs and text files the owner attached (attachments.mjs); a text file goes inside the text.
    // note: for the agent only (the agents tagged with «@»): it rides on the message, the thread shows the text.
    // typed: a person wrote it in the composer (the owner, or a member: ownerText is false for a member).
    async send(chatId, { text, images = [], files = [], intent = "send", clientId = null, from = null, ownerText = false, typed = ownerText, note = "" }) {
      nudged.delete(chatId);
      wakeRetried.delete(chatId);
      // The design gate counts its rounds per message a person typed, not per subtask report or reminder.
      if (typed) {
        designStates.delete(chatId);
        designRounds.delete(chatId);
      }
      const current = active.get(chatId);
      let effective = intent;
      if (current && effective === "send" && isSoftBusy(chatId)) effective = "queue";
      // A kept file is saved before the engine hears of it: the message names it by path.
      files = files.map((file) => (isInline(file) ? file : { ...file, bytes: Buffer.byteLength(String(file.data), "base64"), path: keepOnDisk(attachmentsRoot, chatId, file) }));
      // Engine-neutral repo commands: a «/command args» from the owner becomes the command's prompt
      // on engines that have no command concept of their own (Claude runs its commands natively —
      // expanding there too would double them). The chat still shows the text as typed.
      const sdk = sdkFor(store.getChat(chatId));
      const nonClaude = Boolean(sdk?.kind) && sdk.kind !== "claude";
      const expanded = ownerText ? expandExtensionSlash(text, extensionCommands()) ?? (nonClaude ? expandSlash(text, dirOf(store.getChat(chatId))) : null) : null;
      // inertText() inserts U+200B strictly for Claude CLI's @file / /cmd parser; applying it to non-Claude engines corrupts code, paths & decorators.
      const bodyText = expanded ?? (ownerText || nonClaude ? text : inertText(text));
      const message = toSdkMessage({ text: `${bodyText}${note ? `\n\n${note}` : ""}`, images, files, inert: !nonClaude });
      if (current && stopping) effective = "queue";
      // The pictures and files stay in the chat's media (the event holds only their ids), so the thread
      // can show them later — not just say that the message «has a picture».
      const stored = keepAttachments(chatId, images, files);
      const userData = { text, images: images.length, ...(stored.imageIds.length ? { imageIds: stored.imageIds } : {}), ...(files.length ? { files: fileMeta(files).map((meta, i) => (stored.fileIds[i] ? { ...meta, mediaId: stored.fileIds[i] } : meta)) } : {}), ...(current ? { intent: effective } : {}), ...(clientId ? { clientId } : {}), ...(from ? { from } : {}), ...(ownerText ? { ownerText: true } : typed ? { typed: true } : {}) };
      // tracked: user.queue events settle this «در صف» label (older ones the timeline settles).
      const queueEvent = () => store.appendEvent(chatId, null, "user", { ...userData, intent: "queue", tracked: true }).id;
      store.deleteKv?.(resumesKey(chatId));
      // Stopping with no turn to wait behind: the message waits for the next boot.
      if (stopping && !current) {
        const { turn, queue } = runq.get(chatId);
        runq.save(chatId, turn, [...queue, { message, id: queueEvent() }]);
        pending.add(chatId, false);
        return { runId: null, delivered: "queued" };
      }
      const carried = current ? [] : takeWaiting(chatId);
      // Kept messages wait for a retry: a new one joins the end of that FIFO, delivered after them.
      if (kept.next(chatId) >= 0) {
        if (carried.length) kept.push(chatId, mergeQueued(messagesOf(carried)), idsOf(carried));
        kept.push(chatId, message, [queueEvent()]);
        if (!current) return { runId: startKept(chatId, kept.next(chatId)), delivered: "queued" };
        current.drainKept = true;
        return { runId: current.runId, delivered: "queued" };
      }
      if (!current) {
        store.appendEvent(chatId, null, "user", userData);
        if (!carried.length) return { runId: startRun(chatId, message), delivered: "run" };
        return { runId: startRun(chatId, mergeQueued([...messagesOf(carried), message]), [], { ids: idsOf(carried) }), delivered: "run" };
      }
      if (effective === "send") throw new BusyError();
      // Only «وسط کار» steers. «فوری» never does: a steered message waits for the next round boundary of the
      // turn it should cut (a long tool, a slow round), which is what «فوری» exists to avoid.
      if (effective === "steer" && current.run?.steer) {
        const outcome = await current.run.steer(forEngine(message, pdfKind(sdkFor(store.getChat(chatId))))).catch(() => "revert_to_followup");
        if (outcome === "complete_delivered") {
          store.appendEvent(chatId, current.runId, "user", userData);
          return { runId: current.runId, delivered: "steered" };
        }
      }
      current.queue.push({ message, id: queueEvent() });
      persist(chatId, current);
      // «فوری» (force): the owner wants this message in now: the current turn is interrupted — not the owner's Stop:
      // delegated work and what queued stay — and the queue (this message with it) starts at once
      // as the next turn of the same session.
      if (effective === "force" && !current.cancelRequested) {
        current.forced = true;
        current.cancelRequested = true;
        current.cancelRequestedAt = Date.now();
        current.wakeConnecting?.();
        store.appendEvent(chatId, current.runId, "note", { text: tr("کار قبلی برای پیام فوری قطع شد؛ ایجنت با همین پیام ادامه می‌دهد.") });
        if (current.run) await cancelSdkRun(current.run);
        return { runId: current.runId, delivered: "forced" };
      }
      return { runId: current.runId, delivered: "queued" };
    },

    // user=false is the process shutting down: stop the runs, keep delegated work on record.
    async cancel(chatId, { user = true } = {}) {
      if (user) onUserCancel(chatId); // also when the parent's own turn already ended
      if (user) clearLimitResume(chatId);
      const entry = active.get(chatId);
      if (!entry) {
        // The owner's Stop on a chat still waiting to resume after a restart: nothing of it runs.
        if (user && (pending.has(chatId) || runq.get(chatId).queue.length)) {
          const { turn } = runq.get(chatId);
          markQueued(chatId, [...(turn?.ids || []), ...idsOf(takeWaiting(chatId))], "dropped");
          return { status: "cancelled" };
        }
        return { status: "not-active" };
      }
      // Our own stop cuts the turn to continue after the boot; the owner's Stop — even one during
      // the stop — ends it for good, with what queued behind it.
      if (!user && !entry.cancelRequested) entry.cut = true;
      if (user) {
        entry.cut = false;
        pending.remove(chatId);
        markQueued(chatId, idsOf(entry.queue.splice(0)), "dropped");
        persist(chatId, entry);
      }
      entry.cancelRequested = true;
      entry.cancelRequestedAt = Date.now();
      if (user) entry.wakeConnecting?.(); // a shutdown still waits for the engine to answer, then cuts it
      onCancel(chatId);
      if (entry.run) await cancelSdkRun(entry.run);
      return { status: "cancelling" };
    },

    // Cancels runs that produced no event for staleMs (probably stuck on an opaque native tool
    // call, e.g. `task`), and finalizes locally — without waiting on the SDK — any run whose
    // cancel was requested more than forceMs ago and still has not ended. Call this periodically
    // (index.mjs does, every few minutes); it is cheap and a no-op when nothing is stale.
    async sweepStale({ staleMs = DEFAULT_STALE_MS, forceMs = DEFAULT_FORCE_MS, blockedMs = DEFAULT_BLOCKED_MS } = {}) {
      const now = Date.now();
      const acted = [];
      for (const chatId of await sweepLimitResumes(now)) acted.push({ chatId, action: "continued-after-limit" });
      for (const [chatId, entry] of [...active]) {
        if (entry.cancelRequested) {
          if (entry.forcedDone || now - entry.cancelRequestedAt <= forceMs) continue;
          entry.forcedDone = true;
          const note = tr("لغو درخواست شد ولی SDK جواب نداد — محلی بسته شد");
          store.appendEvent(chatId, entry.runId, "run.finished", { status: "cancelled", error: note });
          store.finishRun(chatId, entry.runId, "cancelled", note);
          // As the normal end does: the engine never took the turn, so what it carries is dropped
          // (a kept retry's messages stay in the kept FIFO, still waiting).
          if (!entry.run && !entry.keptId) markQueued(chatId, entry.turn.ids, "dropped");
          runq.save(chatId, null, entry.queue);
          active.delete(chatId);
          onCancel(chatId);
          log.error?.(`[runner] chat ${chatId}: forced local finalize — cancel unconfirmed for ${Math.round((now - entry.cancelRequestedAt) / 1000)}s`);
          acted.push({ chatId, action: "forced" });
          continue;
        }
        if (now - entry.lastEventAt <= staleMs) {
          entry.blockedSince = null;
          continue;
        }
        // Nudged and nothing since: the nudge gets a short grace, measured from the nudge, not a new full window.
        if (entry.nudgedAt && entry.lastEventAt <= entry.nudgedAt && now - entry.nudgedAt <= nudgeGraceOf(staleMs)) continue;
        // A run waiting on an open question is not stuck: the owner may be asleep, and killing it
        // throws away work they are about to approve (seen live 2026-09-21 — an approval question
        // reached Telegram, the sweeper cancelled the run 15 minutes later). Up to blockedMs.
        if (isBlocked(chatId)) {
          entry.blockedSince ??= now;
          if (now - entry.blockedSince <= blockedMs) continue;
          const hours = Math.round((now - entry.blockedSince) / 3_600_000);
          store.appendEvent(chatId, entry.runId, "run.phase", { phase: "stale", note: tr("{hours} ساعت منتظر جواب سؤال ماند — اجرا بسته شد؛ سؤال را می‌شود دوباره پرسید", { hours }) });
          log.error?.(`[runner] chat ${chatId}: blocked on a question for ${hours}h — cancelling`);
          await this.cancel(chatId).catch((cancelError) => log.error?.(`[runner] blocked cancel ${chatId}: ${cancelError.message}`));
          acted.push({ chatId, action: "cancelled-blocked", hours });
          continue;
        }
        entry.blockedSince = null;
        // Before killing: providers that support it (openai) get one in-band nudge — abort the
        // silent round and inject a "report your state and continue" note. Killing a silent run
        // threw away its whole transcript-in-progress, and the task retried from scratch
        // (2026-09-27: five "stale: no activity" tasks, each retry re-asking the owner).
        if (!entry.nudged && typeof entry.run?.nudge === "function") {
          entry.nudged = true;
          const silentMinutes = Math.round((now - entry.lastEventAt) / 60_000);
          // The silence clock is NOT reset (that doubled the limit): the nudge has its own short grace.
          entry.nudgedAt = now;
          store.appendEvent(chatId, entry.runId, "run.phase", {
            phase: "nudge",
            note: tr("{minutes} دقیقه سکوت — قبل از لغو، تذکر ادامه تزریق شد", { minutes: silentMinutes }),
          });
          log.error?.(`[runner] chat ${chatId}: silent ${silentMinutes}m — nudging before stale-cancel`);
          try {
            entry.run.nudge(
              "[تذکر بعد از سکوت] مدت‌ها هیچ رویدادی ثبت نشده. همین‌جا وضعیت بده: چه کردی، چه چیزی مانده؛ " + // i18n-ignore: prompt for the model
                "همین کار را بدون تکرار مراحل انجام‌شده به پایان برسان و نتیجه را بده.", // i18n-ignore: prompt for the model
            );
          } catch {
            /* fall through to cancel on the next sweep */
          }
          acted.push({ chatId, action: "nudged" });
          continue;
        }
        const minutes = Math.round((now - entry.lastEventAt) / 60_000);
        store.appendEvent(chatId, entry.runId, "run.phase", { phase: "stale", note: tr("{minutes} دقیقه بدون رویداد — گیرکرده فرض و لغو شد", { minutes }) });
        log.error?.(`[runner] chat ${chatId}: no event for ${minutes}m — cancelling as stuck`);
        await this.cancel(chatId).catch((cancelError) => log.error?.(`[runner] stale cancel ${chatId}: ${cancelError.message}`));
        acted.push({ chatId, action: "cancelled", minutes });
      }
      return acted;
    },

    /** Cancel every in-memory run so Cursor does not keep an "active run" after SIGTERM/recreate. */
    async shutdown({ timeoutMs = 8_000 } = {}) {
      stopping = true;
      const ids = [...active.keys()];
      await Promise.all(ids.map((id) => this.cancel(id, { user: false }).catch(() => {})));
      const end = Date.now() + timeoutMs;
      while (active.size && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      for (const agent of agents.values()) {
        try {
          agent.close?.();
        } catch {
          /* ignore */
        }
      }
      agents.clear();
      return { cancelled: ids.length, stillActive: active.size };
    },

    isActive(chatId) {
      return active.has(chatId);
    },

    // Config CLAUDE_BACKGROUND_TASKS: the chat's live background tasks and a stop for each.
    backgroundTasks(chatId) {
      return bgAgents.get(chatId)?.backgroundTasks?.() || [];
    },

    // The wake-ups the chat's kept Claude Code process will fire later ({ id, schedule, recurring, prompt }).
    wakeups(chatId) {
      return wakeAgents.get(chatId)?.wakeups?.() || [];
    },
    async stopTask(chatId, taskId) {
      const agent = bgAgents.get(chatId);
      if (typeof agent?.stopTask !== "function") return false;
      return agent.stopTask(String(taskId));
    },

    // The output file Claude Code named for one of the chat's ended tasks, never a path from outside.
    taskOutputFile(chatId, taskId) {
      return taskOutputs.get(chatId)?.get(String(taskId))?.file || null;
    },
    // The chat's ended tasks that left an output file, newest first (never the path).
    endedTasks(chatId) {
      return [...(taskOutputs.get(chatId)?.entries() || [])].map(([id, t]) => ({ id, description: t.description, type: t.type, status: t.status, endedAt: t.endedAt })).reverse();
    },

    // The open Claude Code process's MCP servers for a chat (null without one) and their controls.
    async mcpStatus(chatId) {
      const agent = liveAgent(chatId);
      return typeof agent?.mcpStatus === "function" ? agent.mcpStatus() : null;
    },
    async mcpControl(chatId, action, name, enabled) {
      const agent = liveAgent(chatId);
      return typeof agent?.mcpControl === "function" ? agent.mcpControl(action, name, enabled) : false;
    },
    // The owner chat whose open process was used last, or null.
    latestSessionChat() {
      const ids = [...usedAt.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
      return ids.find((id) => (store.getChat(id)?.caller || "owner") === "owner" && liveAgent(id)?.hasOpenProcess?.()) || null;
    },

    // The cached agent's own context reading (Claude: SDK getContextUsage at the last result), or
    // null — never creates or resumes an agent to measure.
    contextUsage(chatId) {
      const chat = store.getChat(chatId);
      const agent = chat?.agent_id ? agents.get(agentKey(chat, chat.agent_id)) : null;
      return agent?.contextUsage?.() ?? null;
    },

    runIdOf(chatId) {
      return active.get(chatId)?.runId ?? null;
    },

    // «ارسال دوباره»: the oldest kept message (even one given up on) goes again now.
    retry(chatId) {
      if (active.has(chatId)) throw new BusyError();
      if (!kept.list(chatId).length) return { status: "nothing-kept" };
      // Messages still waiting from before a restart join the end of the kept FIFO.
      const carried = takeWaiting(chatId);
      if (carried.length) kept.push(chatId, mergeQueued(messagesOf(carried)), idsOf(carried));
      return { runId: startKept(chatId, 0), delivered: "retry" };
    },

    // Drops one kept message by id without sending it («حل شد» drops them all).
    // state "removed": the owner took it out of the queue peek (unqueue), so it leaves the thread too.
    dropKept(chatId, id, state = "dropped") {
      const before = kept.list(chatId).length;
      const item = kept.list(chatId).find((k) => k.id === id);
      kept.update(chatId, id, () => []);
      if (item) markQueued(chatId, item.ids, state);
      return kept.list(chatId).length < before;
    },

    // «حذف»/«ویرایش» on a «در صف» message in the queue peek (by its user event id): it leaves the
    // queue it waits in — the run's (and its runq copy), the one waiting for the next boot, or the
    // kept FIFO — and never runs. Marked «removed», not «dropped»: the owner took it back, so the
    // thread does not show it either (a Stop's «dropped» stays visible as «اجرا نشد»). False when
    // it is not waiting: already started, dropped or removed, or carried by the turn in flight.
    // Throws code "merged" for one merged with others into a kept item: it cannot leave alone.
    // onRemoved(message): a message from the live queue that will now never reach the engine (its
    // PDFs leave the budget). Not for a kept message: its run had already handed it to the engine.
    unqueue(chatId, userEventId, onRemoved = null) {
      const id = Number(userEventId);
      const entry = active.get(chatId);
      const waiting = entry ? null : runq.get(chatId);
      const queue = entry ? entry.queue : waiting.queue;
      const at = queue.findIndex((item) => item.id === id);
      if (at >= 0) {
        const [removed] = queue.splice(at, 1);
        onRemoved?.(removed.message);
        if (entry) persist(chatId, entry);
        else runq.save(chatId, waiting.turn, queue);
        markQueued(chatId, [id], "removed");
        return true;
      }
      // ponytail: only a kept item that is this one message and not the retry running now; one
      // merged from several has no parts left to split, and stays (its own «حذف» drops it whole).
      const item = kept.list(chatId).find((k) => k.ids?.includes(id) && k.id !== entry?.keptId);
      if (!item) return false;
      if (item.ids.length > 1) throw Object.assign(new Error("merged with other queued messages into one kept message"), { code: "merged" });
      return api.dropKept(chatId, item.id, "removed");
    },

    // In-band note to a live run (providers that support nudge: the model must answer it before
    // continuing). Used for the peer-task checkpoint. Returns false when there is nothing to note.
    // Soft: the note waits for the engine's next round boundary — it never aborts the request in flight
    // (the 5-minute peer checkpoint cut live answers mid-sentence, audit 2026-12).
    async note(chatId, text) {
      const entry = active.get(chatId);
      if (!entry?.run || typeof entry.run.nudge !== "function") return false;
      try {
        await entry.run.nudge(text, { soft: true });
        return true;
      } catch {
        return false;
      }
    },

    // Runs doing work right now — not the ones parked on a question to a person. A deploy may
    // restart over parked runs (they resume and ask again); waiting hours for an answer blocked
    // every deploy (2026-09-26).
    workingCount() {
      return [...active.keys()].filter((chatId) => !isBlocked(chatId)).length;
    },

    activeCount() {
      return active.size;
    },

    activeChatIds() {
      return [...active.keys()];
    },

    // Chats a restart cut that have not continued yet, for the status sidecar (watchdog.mjs):
    // [{ chatId, cont, since }] — since = when it began waiting in this boot.
    interrupted() {
      return pending.list().map((item) => ({ chatId: item.chatId, cont: Boolean(item.cont), since: Math.max(Number(item.at) || 0, bootAt) }));
    },

    // The sidecar's «continue them» for chats still waiting minAgeMs after the boot's own resume loop
    // should have taken them (it died, or an item got stuck). resumeOne keeps every rule: the owner's
    // Stop already took the chat off the list, MAX_RESUMES gives up, a consult or a task is not resumed.
    async resumeStale(minAgeMs) {
      const out = [];
      for (const item of pending.list()) {
        if (stopping) break;
        if (Date.now() - Math.max(Number(item.at) || 0, bootAt) < minAgeMs || active.has(item.chatId)) continue;
        await resumeOne(item).catch((error) => log.error?.(`[runner] watchdog resume ${item.chatId}: ${error?.message || error}`));
        if (pending.has(item.chatId)) pending.remove(item.chatId); // never offered twice
        out.push({ chatId: item.chatId, resumed: active.has(item.chatId) });
      }
      return out;
    },

    // When the chat will continue by itself after the plan limit resets (ms), or null.
    limitResumeAt(chatId) {
      return Number(limitResumes()[chatId]?.at) || null;
    },
    // The owner's «لغو» or a message of theirs: the chat no longer continues by itself.
    cancelLimitResume(chatId) {
      clearLimitResume(chatId);
      limitTries.delete(chatId);
    },
    sweepLimitResumes,
    sweepKept,
    // The engine a chat waiting for a reset could go on with now, or null (the board's «use another model»).
    fallbackOf(chatId) {
      const chat = store.getChat(chatId);
      const to = chat ? fallbackFor(chat) : null;
      return to?.provider && to.provider !== runLabel(chat)?.provider ? to : null;
    },
    // «Use another model now»: every chat waiting for a reset that has another usable engine moves
    // to it — as a yes on its plan-limit card would — and goes on now. The others keep waiting.
    useFallbackNow() {
      const all = limitResumes();
      const moved = [];
      for (const chatId of Object.keys(all)) {
        const to = active.has(chatId) ? null : api.fallbackOf(chatId);
        if (!to) continue;
        const chat = store.getChat(chatId);
        const from = runLabel(chat)?.provider || null;
        const prior = store.getKv(FALLBACK_KEY(chatId));
        const first = prior || { from: to.fromName || from, fromProvider: from, fromModel: chat.model ?? null, fromAgentId: chat.agent_id || null };
        store.setKv(FALLBACK_KEY(chatId), { ...first, provider: to.provider, model: to.model });
        store.updateChat(chatId, { model: `${to.provider}:${to.model}`, provider: to.provider });
        store.setAgentId(chatId, null);
        store.setKv(NOTE_KEY(chatId), { note: fallbackNote(to), provider: to.provider });
        all[chatId].at = 0;
        moved.push(chatId);
      }
      if (moved.length) store.setKv(LIMIT_RESUME_KEY, all);
      return moved.length ? sweepLimitResumes() : Promise.resolve([]);
    },
    // A plan limit reset was spent (claude-resets.mjs): every chat waiting for the reset goes now.
    resumeLimitedNow() {
      const all = limitResumes();
      for (const item of Object.values(all)) item.at = 0;
      if (Object.keys(all).length) store.setKv(LIMIT_RESUME_KEY, all);
      return sweepLimitResumes();
    },

    // PLAN_FALLBACK=ask: the owner's click on a plan-limit card (true when it was the open one),
    // the open card's id, and withdrawing it (an archive).
    answerFallback,
    openFallbackCard(chatId) {
      return offers()[chatId]?.askId || null;
    },
    withdrawFallback,
    answerStepDown,
    openStepDownCard(chatId) {
      return stepDownOffers()[chatId]?.askId || null;
    },
    withdrawStepDown,

    // The suggested next message for the chat's composer, or null.
    suggestion(chatId) {
      return promptSuggestions() ? suggestions.get(chatId) ?? null : null;
    },

    // Fast mode as Claude Code last reported it for the chat ({ state, reason }), or null.
    fastState(chatId) {
      return fastStates.get(chatId) || null;
    },

    // The engine kind (claude | openai | cursor) the chat's next run goes to.
    engineOf(chat) {
      return sdkFor(chat)?.kind || null;
    },

    // The «/» list for a chat: its repo's, or the latest one known.
    commandsFor(chat) {
      return store.getKv(`${COMMANDS_KEY}:${chat?.repo || ""}`) || store.getKv(COMMANDS_KEY) || [];
    },

    // Rewind: the files Claude edited from this user event on, back as they were before it — from the
    // first checkpointed turn at or after it. null when there is none or the engine cannot (then the
    // rewind only cuts the conversation); { restored } or { error } otherwise. Never throws.
    // ponytail: a turn already running when the event was queued is not rewound (only later turns).
    // dryRun: a preview { canRewind, changed, insertions, deletions } for the rewind dialog.
    async rewindFiles(chat, fromEventId, { dryRun = false } = {}) {
      let mark = null;
      for (const event of store.allEvents(chat.id, Number(fromEventId) - 1)) {
        if (event.type === "run.checkpoint") {
          mark = event.data;
          break;
        }
      }
      const provider = sdkFor(chat);
      if (!mark?.userMessageId || typeof provider?.rewindFiles !== "function") return null;
      try {
        const result = await provider.rewindFiles(mark.sessionId, mark.userMessageId, { cwd: mark.cwd, dryRun });
        if (dryRun) return { canRewind: Boolean(result?.canRewind), changed: result?.filesChanged?.length || 0, insertions: Number(result?.insertions) || 0, deletions: Number(result?.deletions) || 0 };
        return result?.canRewind ? { restored: result.filesChanged?.length || 0 } : { error: result?.error || "checkpoint not found" };
      } catch (error) {
        log.error?.(`[runner] rewind files ${chat.id}: ${error?.message || error}`);
        return { error: String(error?.message || error) };
      }
    },

    // A copy of a Claude session up to one entry, for a fork; null when the chat's engine cannot.
    async forkSession(chat, { sessionId, upToMessageId }) {
      const provider = sdkFor(chat);
      if (typeof provider?.forkSession !== "function") return null;
      return provider.forkSession(sessionId, { upToMessageId });
    },
  };

  // After a boot: each chat our stop or a crash cut continues — one chat every resumeGapMs, oldest
  // first — and what queued behind its turn follows it in order. An item leaves the stored list
  // only as its run starts, so a second restart mid-way loses none. A message to the chat in the
  // meantime made its continue stale (send took the item); the owner's Stop dropped it.
  async function resumeOne({ chatId, cont }) {
    const chat = store.getChat(chatId);
    // Materialized Cursor-task transcripts are read-only; a job run has its own trigger and timeout.
    if (!chat || chat.caller === "task" || notResumable(chat)) return void takeWaiting(chatId);
    let continuing = cont && !chat.job_id;
    const count = store.getKv?.(resumesKey(chatId));
    const fresh = !count || Date.now() - count.at > 60 * 60_000;
    if (continuing && !fresh && count.n >= MAX_RESUMES) {
      continuing = false;
      log.error?.(`[runner] chat ${chatId}: cut ${count.n} times within an hour — not continuing it again`);
    }
    const provider = sdkFor(chat);
    if (continuing && chat.agent_id && typeof provider?.clearStuck === "function") {
      try {
        await provider.clearStuck(chat.agent_id, await agentOptions(chat));
      } catch (error) {
        log.error?.(`[runner] clearStuck ${chat.agent_id}: ${error?.message || error}`);
      }
    }
    if (stopping || active.has(chatId) || !pending.has(chatId)) return;
    // Read after the awaits: the owner may have taken a message back (unqueue) meanwhile.
    const { turn, queue } = runq.get(chatId);
    if (continuing) {
      const text = turn?.text ?? lastUserPrompt(store, chatId); // no runq: cut by an older build
      const prompt = resumePrompt(text);
      store.appendEvent(chatId, null, "user", { text: prompt });
      store.setKv(resumesKey(chatId), { n: (fresh ? 0 : count.n) + 1, at: Date.now() });
      startRun(chatId, prompt, queue, { ids: turn?.ids || [], turnText: text ?? prompt });
      log.info?.(`[runner] resumed chat ${chatId} after restart`);
    } else if (queue.length && kept.next(chatId) < 0) {
      startRun(chatId, mergeQueued(messagesOf(queue)), [], { ids: idsOf(queue) });
    } else if (queue.length) {
      kept.push(chatId, mergeQueued(messagesOf(queue)), idsOf(queue)); // behind the kept FIFO
      runq.save(chatId, null, []);
    } else runq.save(chatId, null, []);
    pending.remove(chatId);
  }

  {
    const lost = Object.entries(wakeSaved())
      .filter(([chatId, item]) => store.getChat(chatId) && !store.getChat(chatId).archived && Array.isArray(item?.crons) && item.crons.length && Date.now() - Number(item.at || 0) <= WAKEUP_RESTORE_MS)
      .map(([chatId, item]) => [chatId, lostWakeupsPrompt(item.crons)]);
    store.deleteKv?.(WAKEUPS_KEY);
    // ponytail: no per-hour cap like MAX_RESUMES; a task that kills the process would loop, add one if it ever does.
    const wakeable = (chat) => chat && !chat.archived && chat.caller !== "task" && !chat.job_id && !notResumable(chat);
    const tasks = stoppedTasks.filter(([chatId]) => wakeable(store.getChat(chatId))).map(([chatId, names]) => [chatId, lostTasksPrompt(names)]);
    [...lost, ...tasks].forEach(([chatId, text], i) => {
      const timer = setTimeout(() => {
        if (stopping) return;
        api.send(chatId, { text, intent: active.has(chatId) ? "queue" : "send" }).catch((error) => log.error?.(`[runner] lost wake-ups ${chatId}: ${error?.message || error}`));
      }, (pending.list().length + i) * resumeGapMs + 5_000);
      timer.unref?.();
    });
  }

  // Boot sweep of stranded runq: entries (audit 2026-12: 7 from the November restarts, counted as
  // «running» by the Telegram desk forever). Nothing is running yet; a chat on the resume list is
  // picked up above. Any other runq: is never resumed: a deleted chat's goes, a live chat's queued
  // messages move to its kept list (the owner sees them and decides), and the cut turn — already in
  // the chat's history — is dropped.
  if (store.kvWithPrefix) {
    const resuming = new Set(pending.list().map((item) => item.chatId));
    for (const [key, value] of store.kvWithPrefix("runq:")) {
      const chatId = key.slice("runq:".length);
      if (resuming.has(chatId) || active.has(chatId)) continue;
      try {
        const queue = Array.isArray(value?.queue) ? value.queue : [];
        if (store.getChat(chatId) && queue.length) kept.push(chatId, mergeQueued(messagesOf(queue)), idsOf(queue));
        store.deleteKv(key);
        log.info?.(`[runner] stranded runq of chat ${chatId} cleared${queue.length ? ` (${queue.length} queued → kept)` : ""}`);
      } catch (error) {
        log.error?.(`[runner] runq sweep ${chatId}: ${error?.message || error}`);
      }
    }
  }

  if (pending.list().length) {
    Promise.resolve()
      .then(async () => {
        for (let first = true; !stopping; first = false) {
          if (!first) await new Promise((resolve) => setTimeout(resolve, resumeGapMs));
          const item = pending.list()[0];
          if (!item || stopping) return;
          await resumeOne(item).catch((error) => log.error?.(`[runner] resume after restart failed ${item.chatId}: ${error?.message || error}`));
          // Never spin on an item that did not leave the list (e.g. its chat is busy right now).
          if (!stopping && pending.list()[0]?.chatId === item.chatId) pending.remove(item.chatId);
        }
      })
      .catch((error) => log.error?.(`[runner] resume-after-restart: ${error?.message || error}`));
  }

  return api;
}

async function cancelSdkRun(run) {
  if (run.supports?.("cancel") === false) return;
  await run.cancel().catch(() => {});
}

// Events that do not mean anything reached the owner (a run that only emitted these failed silently).
// Bookkeeping only: nothing of it reaches the owner, so a run that had only these "produced" nothing.
// checkpoint (the session entry a run ended on) counted as output and kept a token renewal race from
// its retry (a colleague's job, 2026-10-28 11:30Z).
const QUIET_EVENTS = new Set(["run.phase", "usage", "usage.request", "status", "thinking", "thinking.done", "checkpoint"]);

function normalizeStatus(status, cancelRequested) {
  const value = String(status || "").toLowerCase();
  if (cancelRequested || value.includes("cancel")) return "cancelled";
  if (value === "finished" || value === "completed" || value === "success") return "finished";
  return "error";
}

function lastUserPrompt(store, chatId) {
  for (const event of store.userEventsDesc(chatId)) {
    if (!event.data?.text) continue;
    const value = String(event.data.text);
    if (value.startsWith("[ادامه پس از ری‌استارت") || value.startsWith("اجرای قبلی به‌خاطر ری‌استارت")) continue;
    return value;
  }
  return null;
}

// A colleague's message (related.mjs chat_send) is not called the owner's request on a resume.
export function resumePrompt(lastUser) {
  if (lastUser) {
    const who = lastUser.startsWith("📥 ")
      ? "پیام قبلی (از شخص ثالث — نه درخواست Owner) این بود" // i18n-ignore: prompt for the model
      : /^\[(گزارش خودکار|درخواست ایجنتِ همکار|درخواست از|ادامه|پیام «)/.test(lastUser)
        ? "آخرین پیام این گفتگو (نه حرف Owner) این بود" // i18n-ignore: prompt for the model
        : "درخواست قبلی Owner این بود"; // i18n-ignore: prompt for the model
    return (
      `[ادامه پس از ری‌استارت سرور]\n` + // i18n-ignore: prompt for the model
      `${who}:\n«${lastUser.slice(0, 4000)}»\n\n` +
      `از جایی که قطع شدی ادامه بده. مراحل و ابزارهایی که قبلاً درست انجام شده را تکرار نکن؛ بقیه را تمام کن و نتیجه بده. سؤالی که با ری‌استارت بی‌جواب بسته شد «نه» نبود؛ اگر هنوز لازم است یک بار دیگر بپرس (با ابزار ask_owner تا کارت دکمه‌دار برسد، نه با متن ساده)، نه بیشتر.` // i18n-ignore: prompt for the model
    );
  }
  return (
    `[ادامه پس از ری‌استارت سرور]\n` + // i18n-ignore: prompt for the model
    `اجرای قبلی قطع شد. از همان‌جا ادامه بده؛ کار تکراری نکن و نتیجه را بده.` // i18n-ignore: prompt for the model
  );
}
