// «ادامه در گفتگوی تازه از اینجا»: a new chat holding a chat's conversation up to the end of one of
// its runs, in the same working folder. The turns are copied in (shown, and the seed of an
// OpenAI-engine session); a Claude run's session is forked too (SDK forkSession) so Claude keeps its
// full context. Used by POST /api/chats/:id/fork and by a colleague's chat_send into a chat the owner
// is working in (related.mjs).
import { tr } from "./i18n.mjs";
import { DEFAULT_AGENT } from "./agents/registry.mjs";
import { pdfKey } from "./attachments.mjs";
import { isOwnersMessage } from "./owner-chat-tools.mjs";
import { normalizeProvider } from "./providers/ids.mjs";

// A finished turn added outside a run: the owner's text (when given) and a short answer.
export function addTurn(store, chatId, userText, answer, { clientId = null } = {}) {
  // The composer's clientId: the message it already shows is this one. Without it the sent «/compact» never
  // confirmed and the chat looked as if nothing had happened (owner 2026-12-28).
  if (userText) store.appendEvent(chatId, null, "user", { text: userText, images: 0, ...(clientId ? { clientId } : {}) });
  const runId = store.startRun(chatId);
  store.appendEvent(chatId, runId, "run.started", {});
  store.appendEvent(chatId, runId, "text", { text: answer });
  store.appendEvent(chatId, runId, "run.finished", { status: "finished" });
  store.finishRun(chatId, runId, "finished");
}

// «/compact» typed (or the context bar's «فشرده کن») on an engine without its own compaction.
export const COMPACT_COMMAND = /^\s*\/compact\s*$/;
const RECAP_CHARS = 24_000; // the whole recap, about 6–8k tokens
const RECAP_TURN_CHARS = 2_000; // one long answer is cut to its start

// The seed of a session that starts after «/compact»: what came before it as ONE short recap (newest
// turns first into the budget, each long turn cut), then the turns after it as they are. Before, the
// fresh session got the last 40 turns whole, so a long chat came back nearly as big as it was.
export function compactedTurns(turns) {
  const at = turns.findLastIndex((t) => t.role === "user" && COMPACT_COMMAND.test(t.content));
  if (at < 0) return turns;
  const lines = [];
  let room = RECAP_CHARS;
  for (let i = at - 1; i >= 0 && room > 0; i -= 1) {
    const text = turns[i].content.length > RECAP_TURN_CHARS ? `${turns[i].content.slice(0, RECAP_TURN_CHARS)} …[cut]` : turns[i].content;
    const line = `${turns[i].role === "user" ? "User" : "You"}: ${text}`;
    if (line.length > room) break;
    lines.unshift(line);
    room -= line.length;
  }
  const recap = lines.length
    ? `[Earlier conversation, compacted: its text only, long messages cut, oldest dropped first; tool calls and their results are gone.]\n${lines.join("\n\n")}\n[End of the compacted part.]` // i18n-ignore: prompt for the model
    : "[The conversation was compacted.]"; // i18n-ignore: prompt for the model
  // The recap takes the place of «/compact», so the turns still alternate (its answer follows).
  return [{ role: "user", content: recap }, ...turns.slice(at + 1)];
}

// runId: the run to fork after; null = the last finished one (none yet: an empty chat in the same
// folder). Returns the new chat, or { error, status } for an unknown or unfinished run.
export async function forkChat({ store, runner, parent, runId = null, title = null }) {
  if (runId === null) {
    for (const event of store.allEvents(parent.id)) if (event.type === "run.finished" && event.runId) runId = event.runId;
  }
  let endId = 0;
  let finished = false;
  let mark = null;
  if (runId !== null) {
    for (const event of store.allEvents(parent.id)) {
      if (event.runId !== runId) continue;
      endId = event.id;
      if (event.type === "run.finished") finished = true;
      if (event.type === "checkpoint") mark = event.data;
    }
    if (!endId) return { error: "unknown reply", status: 404 };
    if (!finished) return { error: "busy", status: 409 };
  }
  const chat = store.createChat({
    title: (title || tr("انشعاب: {title}", { title: parent.title || "" })).slice(0, 120),
    model: parent.model || null,
    mode: parent.mode || "auto",
    agent: parent.agent || DEFAULT_AGENT,
    provider: normalizeProvider(parent.provider),
    caller: parent.caller || "owner",
    userId: parent.user_id || null,
  });
  // Same folder (index.mjs agentOptions): Claude Code keeps the forked session by working folder.
  store.setKv(`fork-of:${chat.id}`, parent.id);
  store.updateChat(chat.id, {
    ...(parent.effort ? { effort: parent.effort } : {}),
    ...(parent.repo ? { repo: parent.repo, worktreePath: parent.worktree_path || null } : {}),
  });
  if (!endId) return store.getChat(chat.id);
  for (const turn of store.priorTurns(parent.id, { throughId: endId, withData: true })) {
    // Who wrote it is copied too (owner-chat-tools.mjs: the fork's title and hop read it).
    if (turn.role === "user") store.appendEvent(chat.id, null, "user", { text: turn.content, images: 0, ...(isOwnersMessage(store, turn.event) ? { ownerText: true } : {}), ...(turn.event?.data?.from ? { from: turn.event.data.from } : {}) });
    else addTurn(store, chat.id, null, turn.content);
  }
  if (mark?.lastMessageId) {
    try {
      const sessionId = await runner.forkSession?.(store.getChat(chat.id), { sessionId: mark.sessionId || parent.agent_id, upToMessageId: mark.lastMessageId });
      if (sessionId) {
        store.setAgentId(chat.id, sessionId);
        // The forked session carries the parent's PDFs: so does its budget.
        const pdfs = store.getKv(pdfKey(parent.id));
        if (pdfs) store.setKv(pdfKey(chat.id), pdfs);
      }
    } catch (error) {
      // The copied turns still seed a fresh session.
      console.error(`[fork] ${parent.id} → ${chat.id}: ${error?.message || error}`);
    }
  }
  return store.getChat(chat.id);
}
