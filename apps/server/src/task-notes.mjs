import fs from "node:fs";
import { maskText } from "./redact.mjs";

// The live background tasks, each with `detail`: the masked command / prompt of the tool call that
// started it (its tool_use_id), found among the chat's newest tool.started events (events_chat index).
export function withStartingCall(store, chatId, tasks) {
  const wanted = new Set(tasks.map((t) => t.toolUseId).filter(Boolean));
  const found = new Map();
  if (wanted.size) {
    try {
      const rows = store.db.prepare("SELECT id, data FROM chat_events WHERE chat_id = ? AND type = 'tool.started' ORDER BY id DESC LIMIT 200").all(chatId);
      for (const row of rows) {
        let data = null;
        try {
          data = JSON.parse(row.data);
        } catch {
          continue;
        }
        if (!wanted.has(String(data?.callId))) continue;
        const args = data.args || {};
        const text = [args.command, args.prompt, args.description].find((v) => typeof v === "string" && v.trim());
        if (text) found.set(String(data.callId), maskText(text).slice(0, 1200));
        if (found.size === wanted.size) break;
      }
    } catch {
      /* no detail: the row still shows its kind and time */
    }
  }
  return tasks.map((t) => (t.toolUseId && found.has(t.toolUseId) ? { ...t, detail: found.get(t.toolUseId) } : t));
}

const READ_TAIL = 16 * 1024;
const SHOWN_TAIL = 4_000;

// The end of a background shell's log, masked. Masked before it is cut, so a cut never hides a secret's head
// from the mask; the first, partial line of a longer file is dropped for the same reason.
export function outputTail(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, "r");
    const { size } = fs.fstatSync(fd);
    const buffer = Buffer.alloc(Math.min(size, READ_TAIL));
    fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    let text = buffer.toString("utf8");
    if (size > READ_TAIL) text = text.includes("\n") ? text.slice(text.indexOf("\n") + 1) : "";
    text = maskText(text).trimEnd();
    return text.length > SHOWN_TAIL ? { output: text.slice(-SHOWN_TAIL), cut: true } : { output: text, ...(size > READ_TAIL ? { cut: true } : {}) };
  } catch {
    return {}; // Claude Code removed it already
  }
}

// «Background command "…" failed with exit code 3»: Claude Code's own line, which the note already says.
const OWN_LINE = /^Background command [\s\S]*?(?:exit code (\d+)\)?)?\.?$/;

/** What a chat keeps of a background task that ended (the note's `task`): shown folded by the page (task-notes.js). */
export function endedTask(store, chat, { task, status, summary = "", outputFile = null }) {
  const own = OWN_LINE.exec(summary);
  const exitCode = own?.[1] ? Number(own[1]) : null;
  const command = withStartingCall(store, chat.id, [task])[0]?.detail;
  // Like GET /tasks/:id/output: a shell's log only, and only in the owner's own chats.
  const log = outputFile && task.type === "local_bash" && (chat.caller || "owner") === "owner" ? outputTail(outputFile) : {};
  return {
    id: task.id,
    name: task.description || "",
    ...(task.type ? { type: task.type } : {}),
    status: status || "completed",
    ...(exitCode ? { exitCode } : {}),
    ...(command ? { command } : {}),
    ...(summary && !own ? { summary } : {}),
    ...log,
  };
}
