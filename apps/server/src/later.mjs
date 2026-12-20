// «بعداً یادم بنداز» for the agent itself (owner 2026-10-21): a promise to a colleague («تا ۱۲ خبرتان
// می‌کنم») was lost because nothing woke the chat later; a sleep in Bash dies at 2 minutes and a job
// delivers to the owner, not back into the chat. This writes a timed note into the SAME chat (the
// notes table and its 20-second timer already exist); when due, the chat gets the reminder as its
// own note — framed as the agent's reminder, never as the owner's words.
const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const MAX_MS = 30 * UNITS.d;
const MAX_OPEN = 20;
export const REMINDER_MARK = "یادآوری‌ای که خودت گذاشتی"; // i18n-ignore: matched by web telegram.js

export function parseIn(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([mhd])\s*$/i.exec(String(text || ""));
  return m ? Math.round(Number(m[1]) * UNITS[m[2].toLowerCase()]) : NaN;
}

const err = (text) => ({ isError: true, content: [{ type: "text", text }] });
const ok = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

/** The agent's reminders of one chat, newest time first — open ones and failed ones. */
function chatReminders(store, chatId) {
  const rows = store.listChatNotes ? store.listChatNotes(chatId) : (store.listNotes?.({ limit: 500 }) || []);
  return rows.filter((row) => row.chat_id === chatId && isReminder(row) && (row.status === "open" || row.status === "failed"));
}

// The member whose chat this is, or null for the owner's. Only the chat's own row: a member's
// sub-agent has no user_id and app.mjs runNote runs a member's note only in that member's own chat.
function memberOf(store, chatId) {
  return store.getChat?.(chatId)?.user_id || null;
}

export function laterTool({ store, chatId, now = () => Date.now() }) {
  return {
    description:
      "Wake THIS chat later with a reminder you write now (action \"set\", the default): a promise to someone («خبرتان می‌کنم»), a check after CI/a backup/a deploy, a follow-up tomorrow. Survives restarts. Give `in` (\"30m\", \"2h\", \"1d\") or `at` (ISO time); `text` = what to do then, in Persian, with enough context (who, what, where). At that time the chat runs with it as your own reminder. Use this instead of sleeping in Bash or a one-off job. action \"list\" shows this chat's pending reminders (id, runAt, status, text) and action \"cancel\" with the reminder's `id` removes one that is no longer needed.", // i18n-ignore: tool description for model
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["set", "list", "cancel"], description: "set (default): schedule a reminder; list: this chat's pending reminders; cancel: remove one by id" },
        in: { type: "string", description: "delay like 30m, 2h, 1d (max 30d)" },
        at: { type: "string", description: "ISO time instead of in" },
        text: { type: "string", description: "what to do when it fires" },
        id: { type: "string", description: "the reminder to cancel (action cancel)" },
      },
      additionalProperties: false,
    },
    async execute(args) {
      const action = args?.action || "set";
      if (action === "list") {
        const items = chatReminders(store, chatId).map((row) => {
          const { setAt } = noteOptions(row);
          const item = { id: row.id, runAt: row.run_at, status: row.status, setAt: setAt || null, text: row.text };
          if (row.error) item.error = row.error;
          return item;
        });
        // Earliest first; a failed one whose time is past keeps its old time, so it sorts before the rest.
        items.sort((a, b) => String(a.runAt || "").localeCompare(String(b.runAt || "")));
        return ok({ ok: true, count: items.length, reminders: items });
      }
      if (action === "cancel") {
        const id = String(args?.id || "").trim();
        if (!id) return err("give the reminder id to cancel");
        const row = store.getNote(id);
        if (!row || row.chat_id !== chatId || !isReminder(row)) return err("no such reminder in this chat");
        if (row.status === "started") return err("that reminder is running right now and cannot be cancelled");
        if (!store.deleteNote(row.id)) return err("that reminder could not be cancelled");
        return ok({ ok: true, id: row.id, cancelled: true, runAt: row.run_at });
      }
      if (action !== "set") return err("action must be set, list or cancel");
      const text = String(args?.text || "").trim();
      if (!text) return err("text is empty");
      const t = args?.at ? Date.parse(args.at) : now() + parseIn(args?.in);
      if (!Number.isFinite(t) || t <= now() || t - now() > MAX_MS) return err("give in (30m/2h/1d, up to 30d) or a future ISO at");
      const open = chatReminders(store, chatId).filter((n) => n.status === "open").length;
      if (open >= MAX_OPEN) return err(`this chat already has ${open} pending reminders`);
      // A member's chat (or its sub-agent's) keeps its reminder in that member's notes, not the owner's
      // (2026-12 audit: it showed up in the owner's list and its failure reached him).
      const note = store.createNote({ text, chatId, userId: memberOf(store, chatId), options: { reminder: true, setAt: new Date(now()).toISOString() }, runAt: new Date(t).toISOString() });
      return ok({ ok: true, id: note.id, runAt: note.run_at });
    },
  };
}

const noteOptions = (row) => {
  try { return row?.options ? JSON.parse(row.options) : {}; } catch { return {}; }
};

/** The agent's own reminder (laterTool), not a note the person left: it belongs to its chat only. */
export const isReminder = (row) => Boolean(noteOptions(row).reminder);

/** The message a due reminder brings into the chat. */
export function reminderMessage(row) {
  const opts = noteOptions(row);
  if (!opts.reminder) return null;
  // 2026-10-31: a colleague's Splunk request woke every 30-60 min and asked the owner the same question
  // four times; his answer («از آقای رضایی بپرس») was never acted on.
  return `[${REMINDER_MARK} (${opts.setAt || row.created_at}) — حرف Owner نیست؛ حالا وقتش است. اگر از بررسی قبلی چیزی عوض نشده، با جوابی که Owner قبلاً داده پیش برو (اگر گفته از کسی بپرسی، همین حالا از او بپرس) و همان سؤال را دوباره برایش نفرست.]\n${row.text}`; // i18n-ignore: message for the model
}
