// The assistant's Telegram desk (Telegram v2: what happens in Telegram, made understandable).
// What happens to every colleague message, decided here and recorded — never dropped in silence:
//   - a watched person's message runs their mother chat (mother.mjs), unless the owner was just in
//     that conversation himself (R3), a timed pickup batches it, or the hourly brake holds it;
//   - only send_to_person reaches the colleague, and it holds a draft if the owner wrote to them since
//     the turn's input was handed over (R2), or answers are paused, or their watcher is off;
//   - every outcome is a state per person (tgstate:<personId>), a ring entry (tgfeed) and a note in
//     the global chat;
//   - the assistant manages what it sent itself (no cap — a cap could stop the result; it notices and
//     manages its own messages): every turn starts with its unanswered messages to that person
//     (annotate), and edit_sent / delete_sent change them; nothing is blocked by a count;
//   - a burst of messages becomes one turn (burstMs), and a supervisor (sweep) notes in the global chat
//     what needs the owner's eye: a flood, a stuck conversation, drafts waiting, the same issue twice.
import { randomBytes } from "node:crypto";
import { OWNER_NAME } from "../owner.mjs";
import { OWNER, PERSONA } from "../persona.mjs";
import { currentLang, num, tr } from "../i18n.mjs";
import { finalText, foldEvents, lastRun } from "@griffin/timeline";
import { coverageOwnerNote } from "./coverage.mjs";
import { ensureGlobal, joinThread, joinedNames, motherChatId, motherInfo, openThreads, allMothers, subscribe, watching } from "./mother.mjs";
import { isNoReply } from "./peer-agent.mjs";
import { decideSend } from "../network-first.mjs";
import { markdownToPlain } from "./format.mjs";
import { withoutInertMarks } from "../redact.mjs";
import { keptIds } from "../runner.mjs";
import { isPdf, notePdfs, pdfBudgetProblem } from "../attachments.mjs";
import { isOwnerChat } from "../owner-chat-tools.mjs";
import { ownerClaim, ownerReached, unbackedSendError } from "../owner-reach.mjs";
import { forwardHead, incidentForwardHead, sessionLinePrompt, smallTalk, threadInboundPrompt, threadOwnerPrompt, wantsGriffin } from "./threads.mjs";

const parseJson = (text) => {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};
const OWNER_QUIET_MS = 10 * 60_000; // the owner wrote: his colleague's next messages wait this long
const RUNS_PER_HOUR = 20; // ping-pong brake between two agents, per person
const BRAKE_MS = 15 * 60_000;
const NOTE_EVERY_MS = 60 * 60_000; // an «unwatched» / «paused» note at most once an hour per person
const BURST_CAP = 4; // a burst waits at most this many burst windows after its first message
const SENT_KEEP = 40; // the assistant's sends remembered per person (tgsent:<personId>)
const UNANSWERED_MS = 24 * 3_600_000; // older sends are not «unanswered» any more
const SWEEP_MS = 10 * 60_000; // the supervisor
const FLOOD = { count: 4, ms: 30 * 60_000 }; // this many sends to one person within ms = a flood
const STALE_MS = 20 * 60_000; // working/queued this long with nothing running = stuck
const SAME_ISSUE_MS = 30 * 60_000;
const ASKER_MS = 24 * 3_600_000; // an owner chat that wrote to a person stays one of their threads this long
const ASKER_KEEP = 5;
const CANDIDATE_MS = 3 * 24 * 3_600_000; // his chats worked in this recently are where a colleague's message may belong
const CANDIDATE_MAX = 12;
const MAX_TEXT = 3800; // one Telegram message with the signature
const CATCH_UP_GRACE_MS = 5 * 60_000; // at boot, queued batches wait for the account's catch-up at most this long
const GREETING_MS = 12 * 3_600_000; // a lone «سلام» waits this long for the message it introduces, then lapses unanswered
const LATE_MS = 60_000; // a caught-up message older than this came while Griffin was down
// i18n-dynamic-start
const GREETING_WHY = "فقط سلام و احوال‌پرسی؛ با پیام بعدی‌اش جواب می‌گیرد";
// i18n-dynamic-end
// The gate before a turn (owner 2026-12-30: chatting and trading GIFs with a colleague friend burned
// tokens on every message): every batch used to start a whole turn of the mother chat even
// when the turn's only decision was «nothing to do». Now the install's small model answers one line
// first; SKIP means no turn. Anything else — ACT, an error, no answer in time — runs the turn as before.
export const TRIAGE_PROMPT = (name, transcript) =>
  `A colleague wrote to ${OWNER.name || "the owner"} in Telegram. Decide whether the owner's assistant must act or answer now.\n` +
  "Answer with one line: ACT or SKIP, then at most eight words why (in Persian).\n" +
  "ACT: a question, a request, a problem or error report, a decision or an answer someone is waiting for, anything about work.\n" +
  "SKIP: greetings, thanks, jokes, emoji, a GIF or sticker, small talk between friends, a reply that only closes a topic the owner already answered.\n" +
  "When unsure, ACT.\n\n" +
  `From ${name}:\n${String(transcript || "").slice(-3000)}`;
/** The reason when the small model said SKIP; null = run the turn (ACT, unclear, or no answer). */
export function triageVerdict(answer) {
  const line = String(answer || "").trim().split("\n")[0] || "";
  const m = /^\W*SKIP\b[\s:،,\-–—]*(.*)$/i.exec(line);
  return m ? (m[1].replace(/[*_`]/g, "").trim().slice(0, 120) || "گپ") : null; // i18n-ignore: a fallback reason
}

// Telegram's answer to a change that cannot be made now or ever — not worth keeping a draft for.
const PERMANENT = /MESSAGE_NOT_MODIFIED|EDIT_TIME_EXPIRED|MESSAGE_ID_INVALID|no longer in the chat/i;
const SEEN_MS = 2 * 3_600_000; // one supervisor note per finding in this window
const FEED = "tgfeed";
const FEED_MAX = 300;
const WAITING = "tgwaiting";
const ownerKey = (integrationId, key) => `tgowner:${integrationId}:${key}`;
const PICKUP = (integrationId) => `pickup:${integrationId}`;
// Photos and files of a batch that waits (owner just wrote, pickup window, the brake): kept beside it
// and sent with it (2026-12 audit: a batch carried text only, so they were lost). Capped.
const PICKUP_MEDIA = (integrationId, key) => `tgmedia:${integrationId}:${key}`;
const MEDIA_KEEP = { images: 6, files: 4 };
const fa = (n) => Number(n).toLocaleString("fa-IR");
const clock = (ms) => new Intl.DateTimeFormat(currentLang() === "fa" ? "fa-IR" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
const isGroup = (p) => String(p.external_id).startsWith("-") || ["group", "channel"].includes(p.meta?.chatType);
// Sent as the owner to a colleague: no emoji (his voice), enforced here, not asked for.
// The list separator of a line a person reads.
const sep = () => tr("، ");
const plain = (text) => String(text || "").replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "").replace(/[ \t]+\n/g, "\n").trim();

export function createDesk({ store, runner, channelOf, accountChannel = () => null, motherChat, timelines = null, pendingWork = () => 0, burstMs = 0, network = null, triage = null, log = console, now = Date.now }) {
  const runs = new Map(); // peer key -> run timestamps of the last hour (the brake)
  const turns = new Map(); // mother chatId -> { sent: [texts], changed: [lines], held } for the turn in flight
  let recentIn = []; // watched people's messages of the last SAME_ISSUE_MS (the supervisor's same-issue check)
  // R3 at boot: what the owner answered while the app was down is recorded by the account's
  // catch-up; until it reports (caughtUp), that account's queued batches do not run.
  // Every catch-up (boot or a reconnect): integration id -> when it began.
  const catchingUp = new Map();
  const held = (integrationId) => catchingUp.has(integrationId) && now() - catchingUp.get(integrationId) < CATCH_UP_GRACE_MS;
  const noted = new Map(); // `${kind}:${personId}` -> ms of the last such note
  const iso = () => new Date(now()).toISOString();

  // ---- state, feed, waiting ----
  function setState(personId, state, line) {
    if (personId) store.setKv(`tgstate:${personId}`, { state, line, at: iso() });
  }
  function note(data) {
    const chatId = ensureGlobal(store);
    store.appendEvent(chatId, null, "tg.note", data);
    store.setKv(FEED, [...(store.getKv(FEED) || []), { ...data, at: iso() }].slice(-FEED_MAX));
  }
  function outcome(who, state, line, extra = {}) {
    setState(who.personId, state, line);
    note({ kind: "report", personId: who.personId || null, name: who.name, chatId: who.chatId || null, state, text: line, ...extra });
  }
  const once = (kind, personId) => {
    const at = noted.get(`${kind}:${personId}`) || 0;
    if (now() - at < NOTE_EVERY_MS) return false;
    noted.set(`${kind}:${personId}`, now());
    return true;
  };
  const waitingList = () => store.getKv(WAITING) || [];
  function addWaiting(item) {
    const full = { id: randomBytes(6).toString("hex"), at: iso(), ...item };
    store.setKv(WAITING, [...waitingList(), full].slice(-200));
    return full;
  }
  function takeWaiting(id) {
    const list = waitingList();
    const item = list.find((w) => w.id === id) || null;
    if (item) store.setKv(WAITING, list.filter((w) => w.id !== id));
    return item;
  }
  // A chat's «ارسال نشد» card: one per chat, gone once that chat gets through again.
  const dropFailed = (chatId) => store.setKv(WAITING, waitingList().filter((w) => !(w.kind === "failed" && w.chatId === chatId)));
  const FROM_CHATS = (personId) => `tgfrom:${personId}`;
  const publicWaiting = ({ id, kind, op = null, msgId = null, reason = null, personId, name, chatId, text, at }) => ({ id, kind, op, msgId, reason, personId, name, chatId, text, at });

  const paused = (integrationId) => store.getIntegration(integrationId)?.settings?.autoThreads === false;
  const accountId = () => store.listIntegrations().find((i) => i.kind === "telegram_account")?.id || null;
  function pausedNote(person, name) {
    setState(person.id, "paused", tr("پاسخ خودکار کلاً خاموش است"));
    if (once("paused", person.id)) note({ kind: "paused", personId: person.id, name, chatId: null, text: tr("پاسخ خودکار خاموش است؛ پیامش بی‌جواب ماند") });
    return "paused";
  }

  // ---- owner presence (R2/R3): the owner's own lines in a colleague's chat ----
  // `at`: when he wrote it (a line caught up after a restart is older than now).
  // sent:false — a session's line that did not go to the colleague: claim:true = it took the issue over
  // (session-note: holds the assistant like his own line), else only a mention (the prompt hook: the assistant decides).
  // from: { chatId, title } — the owner chat here whose telegram_send it was (its line in the history
  // names that chat, not «another session»).
  function ownerLine(integrationId, key, { text, by = "owner", person = null, at = now(), sent = true, claim = false, from = null }) {
    // It reached them, whatever it means for presence below: the person's history keeps it.
    const delivered = sent;
    // A bare «سلام» from him is not him taking the conversation over: it held the assistant's real reply as a
    // draft for hours (2026-10-21, a colleague's MR !2276 note).
    if (sent && !claim && smallTalk(text)) sent = false;
    person = person || store.findPerson(key);
    const chatId = motherChatId(store, integrationId, key);
    // The assistant is on it right now (a run or an open thread): it hears it at once, not with the
    // colleague's next message, and decides to step back or keep to a part he is not doing.
    const busy = Boolean(chatId) && (runner.isActive(chatId) || pendingWork(chatId) > 0);
    const current = store.getKv(ownerKey(integrationId, key)) || {};
    const lines = busy ? current.lines || [] : [...(current.lines || []), { text, by, at, ...(sent ? {} : { sent: false }) }].slice(-10);
    // R2/R3 «he is in this conversation»: a line that reached the colleague, or a session's claim.
    store.setKv(ownerKey(integrationId, key), { at: sent || claim ? Math.max(current.at || 0, at) : current.at || 0, lines });
    // A line another session or one of the owner's chats sent is marked ours, so the account never
    // records it; the history should — a «سلام» too, and to someone whose auto-reply is off (a colleague
    // 2026-10-24: his chat wrote to a colleague shown «خاموش», and the colleague's row showed nothing).
    if (by === "session" && delivered && person) {
      const chat = from?.chatId ? { fromChat: String(from.chatId), fromTitle: String(from.title || "").slice(0, 120) } : {};
      store.addPersonMessage({ personId: person.id, direction: "out", text, data: { chatId: key, by: chat.fromChat ? "chat" : by, ...chat } });
      // The owner's chats that wrote to this person: the Telegram list shows them as «from your chats», not off.
      if (chat.fromChat) {
        const known = (store.getKv(FROM_CHATS(person.id)) || []).filter((c) => c.chatId !== chat.fromChat);
        store.setKv(FROM_CHATS(person.id), [...known, { chatId: chat.fromChat, title: chat.fromTitle, at: now() }].slice(-5));
      }
    }
    if (!chatId) return;
    store.appendEvent(chatId, null, "tg.note", { kind: "owner_line", name: by === "owner" ? tr("شما") : tr("جلسهٔ دیگر"), text, by, personId: person?.id || null });
    if (busy) {
      const name = person?.display_name || key;
      const said = by === "owner" ? threadOwnerPrompt({ name, text }) : sessionLinePrompt({ name, text, sent });
      runner.send(chatId, { text: said, from: { kind: "owner_line" }, intent: runner.isActive(chatId) ? "steer" : "queue" })
        .catch((err) => log.error?.(`[desk] owner line to ${chatId}: ${err.message}`));
    }
  }
  // A mother turn's text: the owner's lines since the mother last heard (then cleared; their time
  // stays) and the colleague's messages, in the order they were written.
  function transcript(integrationId, key, name, items, extra = []) {
    const current = store.getKv(ownerKey(integrationId, key));
    const lines = current?.lines || [];
    if (lines.length) store.setKv(ownerKey(integrationId, key), { ...current, lines: [] });
    return [
      ...lines.map((l) => ({ at: l.at, text: l.by === "owner" ? threadOwnerPrompt({ name, text: l.text }) : sessionLinePrompt({ name, text: l.text, sent: l.sent !== false }) })),
      ...items.map((i) => ({ at: i.at ?? now(), text: threadInboundPrompt({ name, text: i.text, id: i.id, edited: Boolean(i.edited), lateMin: i.late ? Math.max(1, Math.round((now() - i.at) / 60_000)) : 0 }) })),
      ...extra,
    ]
      .sort((a, b) => a.at - b.at)
      .map((x) => x.text)
      .join("\n");
  }
  function keepMedia(integrationId, key, { images = [], files = [] } = {}) {
    if (!images.length && !files.length) return;
    const held = store.getKv(PICKUP_MEDIA(integrationId, key)) || { images: [], files: [] };
    store.setKv(PICKUP_MEDIA(integrationId, key), {
      images: [...(held.images || []), ...images].slice(-MEDIA_KEEP.images),
      files: [...(held.files || []), ...files].slice(-MEDIA_KEEP.files),
    });
  }
  function takeMedia(integrationId, key) {
    const held = store.getKv(PICKUP_MEDIA(integrationId, key));
    if (held) store.deleteKv(PICKUP_MEDIA(integrationId, key));
    return { images: held?.images || [], files: held?.files || [] };
  }
  function takeBatch(integrationId, key) {
    const all = store.getKv(PICKUP(integrationId)) || {};
    const batch = all[key] || null;
    if (batch) {
      delete all[key];
      store.setKv(PICKUP(integrationId), all);
    }
    return batch;
  }

  // ---- routing ----
  function brakeOk(key) {
    const recent = (runs.get(key) || []).filter((t) => now() - t < 3_600_000);
    if (recent.length >= RUNS_PER_HOUR) return false;
    runs.set(key, [...recent, now()]);
    return true;
  }

  // media: photos/files of these items, kept beside the batch (keepMedia) and sent with it.
  // greeting: small talk only (smallTalk) — it waits for a real message, and joining a batch that
  // already holds one leaves that batch's time alone; the real message, joining a greeting, sets it.
  function queue(integrationId, key, person, name, items, due, why, { greeting = false, media = null } = {}) {
    if (media) keepMedia(integrationId, key, media);
    const all = store.getKv(PICKUP(integrationId)) || {};
    const batch = all[key] || { due, items: [], opened: now(), ...(greeting ? { greeting: true } : {}) };
    if (batch.greeting && !greeting) {
      Object.assign(batch, { due, opened: now() });
      delete batch.greeting;
    } else if (!greeting) batch.due = Math.max(batch.due || 0, due);
    for (const i of items) {
      const nextItem = { id: i.id ?? null, text: i.text, at: i.at ?? now(), ...(i.edited ? { edited: true } : {}), ...(i.image ? { image: true } : {}), ...(i.late ? { late: true } : {}) };
      const idx = i.edited && nextItem.id != null ? batch.items.findIndex((w) => w.id != null && String(w.id) === String(nextItem.id)) : -1;
      if (idx >= 0) batch.items[idx] = { ...nextItem, at: batch.items[idx].at ?? nextItem.at };
      else batch.items.push(nextItem);
    }
    all[key] = batch;
    store.setKv(PICKUP(integrationId), all);
    if (batch.greeting) setState(person.id, "greeting", tr(GREETING_WHY));
    else if (!greeting) setState(person.id, "queued", tr("{why} — در صف تا {time}", { why, time: clock(batch.due) })); // a greeting joining a real batch changes nothing
    log.info?.(`[desk] queued peer=${key} items=${batch.items.length} due=${new Date(batch.due).toISOString()} (${why})`);
    armWake();
    return "queued";
  }

  /** A watched person's message (or a group mention). byOwner: the owner's /agent, past every gate.
   *  at: when it was written, for a message caught up after a restart (else now). */
  async function colleague(integrationId, key, { person, name, text, images = [], files = [], messageId = null, called = false, byOwner = false, edited = false, at = null }) {
    if (!person) return null;
    name = name || person.display_name || String(key);
    // An owner chat of his wrote to them: their answer reaches the mother to be assigned, past the
    // «he just wrote» hold that his chat's own send set — but never past the pause: «متوقف» means no
    // chat of his answers anyone (2026-10-20: paused, his chat kept answering a colleague through it).
    const asked = hasAskers(integrationId, key);
    if (paused(integrationId) && !byOwner) return pausedNote(person, name);
    // A sticker or GIF carries its preview frame but no caption: its label («[استیکر]») is all it says.
    const bareMedia = /^\[[^\]]+\]$/.test(String(text || "").trim());
    // image: a picture with words (a caption) is content even when the words are a pleasantry.
    // A file (PDF/text) runs now like a photo: a batch carries text only.
    const picture = images.length + files.length > 0;
    // Caught up more than a minute after it was written: it came while we were down (restart, update),
    // so the answer says why it is late (owner 2026-10-24: people thought the assistant was dead).
    const late = at != null && now() - at > LATE_MS;
    const item = { id: messageId, text, at: at ?? now(), ...(edited ? { edited: true } : {}), ...(picture && !bareMedia ? { image: true } : {}), ...(late ? { late: true } : {}) };
    // The supervisor's same-issue check: what reached the desk, with when it was written.
    if (String(text || "").trim().length >= 15 && now() - item.at < SAME_ISSUE_MS) {
      recentIn = recentIn.filter((m) => now() - m.at < SAME_ISSUE_MS);
      recentIn.push({ personId: person.id, name, text: String(text), at: item.at });
    }
    const owner = store.getKv(ownerKey(integrationId, key));
    // Caught up: the owner answered it by hand while the account was down (R3).
    if (!byOwner && !asked && owner?.at > item.at) return answered(integrationId, key, person, name);
    if (!byOwner && smallTalk(text) && (!picture || bareMedia)) return queue(integrationId, key, person, name, [item], item.at + GREETING_MS, GREETING_WHY, { greeting: true });
    if (!byOwner && !wantsGriffin(text)) {
      if (!asked && owner?.at && now() - owner.at < OWNER_QUIET_MS) return queue(integrationId, key, person, name, [item], owner.at + OWNER_QUIET_MS, tr("شما همین الان در گفتگو بودید"), { media: { images, files } });
      const every = Number(person.access?.pickupEvery) || 0;
      if (every > 0 && !called) return queue(integrationId, key, person, name, [item], now() + every * 60_000, tr("برداشت زمان‌بندی‌شده"), { media: { images, files } });
      // A burst («سلام» «یه سوال» «پایپ‌لاین فیل شده») is one turn: wait burstMs after the latest
      // message, but no longer than BURST_CAP windows after the first. A photo runs now (a batch
      // carries text only), taking what waited before it along.
      if (burstMs > 0 && !called && !picture) {
        const waiting = (store.getKv(PICKUP(integrationId)) || {})[key];
        const first = waiting && !waiting.greeting ? waiting.opened : now(); // a held «سلام» is not the burst's start
        return queue(integrationId, key, person, name, [item], Math.min(now() + burstMs, first + BURST_CAP * burstMs), tr("جمع کردن پیام‌های پشت‌سرهم"));
      }
    }
    // Running now (a call word, a mention, a photo, the owner's /agent): what was waiting before it
    // goes in the same turn, in order — not as a later turn, nor twice when /agent picks a waiting one.
    const taken = takeBatch(integrationId, key)?.items || [];
    const same = taken.find((w) => w.id != null && messageId != null && String(w.id) === String(messageId));
    if (same) item.at = same.at; // /agent on a waiting message: it keeps its place in the order
    if (taken.length) store.setKv(WAITING, waitingList().filter((w) => !(w.kind === "brake" && w.personId === person.id)));
    const kept = takeMedia(integrationId, key);
    const all = [...taken.filter((w) => w !== same), item];
    const gate = !byOwner && !called && !asked && !wantsGriffin(text) && !images.length && !files.length && !kept.images.length && !kept.files.length;
    return run(integrationId, key, person, name, all, [...kept.images, ...images], { force: byOwner, files: [...kept.files, ...files], gate });
  }

  async function run(integrationId, key, person, name, items, images = [], { force = false, files = [], gate = false } = {}) {
    if (gate && triage) {
      let why = null;
      try {
        why = triageVerdict(await triage(TRIAGE_PROMPT(name, transcript(integrationId, key, name, items))));
      } catch (error) {
        log.warn?.(`[telegram] triage failed, running the turn: ${error.message}`);
      }
      if (why) {
        outcome({ personId: person.id, name, chatId: motherChatId(store, integrationId, key) }, "no_reply", tr("گپ بود؛ اجرایی لازم نبود ({why})", { why }));
        return "triaged";
      }
    }
    if (!force && !brakeOk(key)) {
      queue(integrationId, key, person, name, items, now() + BRAKE_MS, tr("بیش از ۲۰ بار در ساعت"), { media: { images, files } });
      if (!waitingList().some((w) => w.kind === "brake" && w.personId === person.id)) {
        addWaiting({ kind: "brake", personId: person.id, name, chatId: motherChatId(store, integrationId, key), text: tr("پیام‌های «{name}» به‌خاطر ترمز (۲۰ اجرا در ساعت) صبر می‌کنند", { name }), integrationId, key });
      }
      return "brake";
    }
    const chatId = await motherChat(integrationId, key, { name, person });
    store.linkChat(integrationId, key, chatId); // the pointer: an owner question from it names this person
    let text = transcript(integrationId, key, name, items);
    // PDFs stay in the session and are re-sent every turn: past the chat's budget the file is named, not attached.
    const budget = pdfBudgetProblem(store, chatId, files);
    if (budget) {
      files = files.filter((file) => !isPdf(file.mimeType));
      text += `\n\n[یک PDF هم فرستاده شد ولی ضمیمه نشد: ${budget}]`; // i18n-ignore: model input
    }
    store.setKv(`tglastin:${chatId}`, now()); // his lines written before this are in the transcript
    store.setKv(`tglastturn:${chatId}`, { text, at: now() }); // what forward_to_chat passes on
    // msgId: the message this turn answers — react's default, read back from the turn's own input
    // (a follow-up queued behind a running turn is not that turn's message).
    const last = items.findLast((i) => i.id != null)?.id;
    try {
      await runner.send(chatId, { text, images, files, from: { kind: "colleague", name, personId: person.id, ...(force ? { forced: true } : {}), ...(last != null ? { msgId: last } : {}) }, intent: runner.isActive(chatId) ? "queue" : "send" });
      notePdfs(store, chatId, files);
    } catch (error) {
      outcome({ personId: person.id, name, chatId }, "failed", tr("اجرا نشد: {error}", { error: error.message }));
      return "failed";
    }
    setState(person.id, "working", tr("در حال بررسی"));
    if (last != null) channelOf(integrationId)?.picked?.(key, last);
    return "run";
  }

  /** The owner hands work over in Telegram («<assistant> کمکتون می‌کنه»): his line runs the mother now,
   *  with what the colleague wrote that was waiting behind him. */
  async function handOff(integrationId, key, { person, name, text }) {
    name = name || person.display_name || String(key);
    const chatId = await motherChat(integrationId, key, { name, person });
    store.linkChat(integrationId, key, chatId);
    const waiting = takeBatch(integrationId, key)?.items || [];
    const kept = takeMedia(integrationId, key);
    const lines = transcript(integrationId, key, name, waiting, [{ at: now(), text: threadOwnerPrompt({ name, text }) }]);
    store.setKv(`tglastin:${chatId}`, now());
    const last = waiting.findLast((i) => i.id != null)?.id;
    // The colleague's words and a line that already reached them: not a private note to edit.
    await runner.send(chatId, { text: lines, images: kept.images, files: kept.files, from: { kind: "colleague", name, personId: person.id, forced: true, ...(last != null ? { msgId: last } : {}) }, intent: runner.isActive(chatId) ? "queue" : "send" });
    setState(person.id, "working", tr("شما سپردید"));
  }

  // ---- the owner's own chats that wrote to a person ----
  // One of the owner's own chats wrote to this person with telegram_send. It is one more thread their
  // reply may belong to: their messages reach the mother chat (even with the watcher off, and without
  // the «he just wrote» hold that very send set), and the mother decides per message — answer it, a
  // thread of hers, or forward_to_chat to the owner chat it answers. Nothing is reserved.
  const askedKey = (integrationId, key) => `tgasked:${integrationId}:${key}`;
  function askers(integrationId, key) {
    return (store.getKv(askedKey(integrationId, key)) || []).filter((a) => {
      const chat = store.getChat(String(a.chatId));
      return chat && !chat.archived && now() - (a.at || 0) < ASKER_MS;
    });
  }
  function askedBy(integrationId, key, chatId, text = "", { fwd = false } = {}) {
    if (!integrationId || !key || !chatId) return;
    const title = store.getChat(String(chatId))?.title || "";
    const list = askers(integrationId, key).filter((a) => a.chatId !== chatId);
    store.setKv(askedKey(integrationId, key), [...list, { chatId, title, text: String(text || "").slice(0, 300), at: now(), ...(fwd ? { fwd: true } : {}) }].slice(-ASKER_KEEP));
  }
  const hasAskers = (integrationId, key) => askers(integrationId, key).length > 0;
  // The owner chats a person's message may belong to: those that wrote to them or already got their
  // messages (askers), and his other recent working chats — a setup or an investigation he runs in a
  // chat that never wrote to them is still where their message goes.
  function recentText(chatId, n = 2) {
    return store
      .lastUserEvents(chatId, n)
      .map(({ data: d }) => (d.from && d.from.kind !== "owner_web" ? "" : String(d.text || "").replace(/\s+/g, " ").trim().slice(0, 140)))
      .filter(Boolean)
      .reverse();
  }
  // i18n-ignore-start: the why lines are for the model
  function candidates(integrationId, key, motherChat) {
    const out = new Map();
    for (const a of askers(integrationId, key)) out.set(String(a.chatId), { chatId: String(a.chatId), title: a.title, at: a.at, why: a.fwd ? "پیام‌های ایشان قبلاً به این گفتگو رفته" : "به ایشان پیام داده", said: a.text });
    const since = now() - CANDIDATE_MS;
    const recent = store
      .listChats()
      .filter((c) => c.id !== motherChat && Date.parse(c.updated_at) >= since && isOwnerChat(store, c))
      .sort((x, y) => Date.parse(y.updated_at) - Date.parse(x.updated_at));
    for (const c of recent) {
      if (out.size >= CANDIDATE_MAX) break;
      if (!out.has(c.id)) out.set(c.id, { chatId: c.id, title: c.title, at: Date.parse(c.updated_at), why: c.run_status === "running" ? "گفتگوی اخیر شما، همین الان در حال کار؛ با ایشان کاری نداشته" : "گفتگوی اخیر شما؛ با ایشان کاری نداشته" });
    }
    // Open shared threads (a general issue someone else reported): the same issue from this person joins it.
    for (const t of openThreads(store)) {
      if (!t.shared || t.motherChat === motherChat || out.has(t.thread)) continue;
      out.set(t.thread, { chatId: t.thread, title: t.title, at: now(), why: `رشتهٔ عمومی، از «${t.person}»`, shared: true });
    }
    return [...out.values()];
  }
  // i18n-ignore-end
  // The ops room's open incidents (set once the incident layer is up; index.mjs builds it after the
  // integrations): a colleague reporting what an alert already shows («سایت کنده») is that incident's
  // human evidence — it goes to the room, not to a new thread.
  let ops = null;
  const INCIDENT_MAX = 8;
  function incidentCandidates() {
    if (!ops) return [];
    let rows = [];
    try {
      rows = ops.open();
    } catch {
      return [];
    }
    return rows
      .filter((r) => r.cluster !== "human" && !ops.isAcked(r))
      .map((r) => ({ row: r, triage: parseJson(r.triage_json) }))
      .filter(({ row, triage }) => row.severity === "critical" || (triage && !triage.noise))
      .sort((a, b) => (a.row.severity === "critical" ? 0 : 1) - (b.row.severity === "critical" ? 0 : 1) || Date.parse(b.row.last_seen) - Date.parse(a.row.last_seen))
      .slice(0, INCIDENT_MAX)
      .map(({ row, triage }) => ({
        chatId: `incident:${row.id.slice(0, 8)}`,
        id: row.id,
        title: [row.alertname, row.cluster, row.scope].filter(Boolean).join(" · "),
        severity: row.severity,
        summary: String(row.summary || "").replace(/\s+/g, " ").slice(0, 160),
        cause: triage?.cause ? String(triage.cause).slice(0, 160) : "",
        impact: triage?.impact ? String(triage.impact).slice(0, 160) : "",
      }));
  }
  // i18n-ignore-start: prompt for the model
  function incidentsNote(name) {
    const incs = incidentCandidates();
    if (!incs.length) return null;
    const lines = incs.map((i) => `- ${i.chatId} «${i.title}» (${i.severity})${i.summary ? `: ${i.summary}` : ""}${i.cause ? ` — علت محتمل: ${i.cause}` : ""}${i.impact ? ` — اثر: ${i.impact}` : ""}`).join("\n");
    return `[حادثه‌های باز اتاق عملیات (آلارم‌هایی که الان روشن‌اند):\n${lines}\nاگر «${name}» از همین مشکل خبر می‌دهد (قطعی، کندی یا خطای همان سرویس)، با forward_to_chat {chat: "incident:…"} به اتاق عملیات بده و خودت یک خط کوتاه به ایشان بگو مشکل دیده شده و در حال بررسی است؛ برایش رشتهٔ تازه باز نکن. اگر ربطی ندارد، مثل همیشه.]`;
  }
  function askersNote(chatId) {
    const mother = motherInfo(store, chatId);
    if (!mother?.integrationId) return null;
    const list = candidates(mother.integrationId, mother.key, chatId);
    const incNote = incidentsNote(mother.name);
    if (!list.length) return incNote;
    const lines = list
      .map((a) => {
        const recent = recentText(a.chatId, 3);
        const said = [...(a.said ? [a.said] : []), ...recent.filter((t) => t !== a.said)];
        return `- chat ${a.chatId} «${a.title || "بی‌عنوان"}» (${clock(a.at)}، ${a.why})${said.length ? `: ${said.map((t) => `«${t}»`).join(" ← ")}` : ""}`;
      })
      .join("\n");
    return [`[کارهای خودِ ${OWNER_NAME} که ممکن است پیام «${mother.name}» مال یکی‌شان باشد:\n${lines}\nپیام تازه (و اگر جوابی به خط اخیر «${OWNER_NAME} در تلگرام به ${mother.name}» است، موضوع همان خط) را با موضوع و آخرین پیام‌های این کارها بسنج. وقتی آشکارا دنبالهٔ یکی از این کارهاست — آن گفتگو به ایشان پیام داده، یا ${OWNER_NAME} خروجی/گزارش همان موضوع را در هر دو جا مطرح کرده، یا پیام دقیقاً دربارهٔ همان سیستم و همان مسئلهٔ جاری آن گفتگوست — ابزار forward_to_chat {chat, why} را صدا بزن (اگر ابزارش deferred است اول با ToolSearch لودش کن) و خودت رشتهٔ تکراری باز نکن و به ایشان جواب نده؛ هم‌محصول یا موضوع صرفاً نزدیک کافی نیست و در شک، مثل همیشه خودت رسیدگی کن.]`, incNote].filter(Boolean).join("\n");
  }
  // i18n-ignore-end
  /** forward_to_chat: this turn's colleague messages, to one of the owner chats listed in the turn's note. */
  async function forwardToChat(motherChat, target, note = "", why = "") {
    const mother = motherInfo(store, motherChat);
    if (!mother?.integrationId) return { error: "this is not a colleague's mother chat" };
    if (/^incident:/i.test(String(target))) return forwardToIncident(mother, motherChat, String(target), note);
    const list = candidates(mother.integrationId, mother.key, motherChat);
    const entry = list.find((a) => String(a.chatId) === String(target));
    if (!entry) return { error: `${target} is not one of the owner chats listed for «${mother.name}» (only chats of the last 3 days are). Do not drop it: handle it here yourself, or if it needs ${OWNER.nameFa}, hand it to him with handoff_to_owner and say so in one line.`, chats: list.map((a) => ({ chat: a.chatId, title: a.title })) };
    const turn = store.getKv(`tglastturn:${motherChat}`);
    if (!turn?.text) return { error: "nothing from them in this turn to forward" };
    // Wakes the chat; a chat already at work gets it mid-turn (steer; an engine that cannot steer
    // queues it), with a head saying whose words these are and how they reach them back.
    const running = runner.isActive(entry.chatId);
    const text = [forwardHead({ name: mother.name, key: mother.key, shared: entry.shared, running, why }), turn.text, note ? `(${PERSONA.name}: ${String(note).slice(0, 300)})` : ""].filter(Boolean).join("\n");
    if (entry.shared) subscribe(store, entry.chatId, motherChat); // its result reaches this person too
    try {
      await runner.send(entry.chatId, { text, from: { kind: "colleague", name: mother.name, ...(mother.personId ? { personId: mother.personId } : {}) }, intent: running ? "steer" : "send" });
    } catch (error) {
      return { error: error.message };
    }
    // The chat may say it was not its business; its next finished run tells (bounceBack below).
    store.setKv(`fwdback:${entry.chatId}`, { motherChat, name: mother.name, text: String(turn.text).slice(0, 2000), at: now(), ...(entry.shared ? { shared: true } : {}) });
    // From now on this chat is one of their threads: their next messages reach the mother past the gates.
    askedBy(mother.integrationId, mother.key, entry.chatId, "", { fwd: true });
    store.appendEvent(motherChat, null, "tg.note", { kind: "forwarded", name: mother.name, text: tr("به گفتگوی «{title}» داده شد", { title: entry.title || entry.chatId }), chatId: entry.chatId, personId: mother.personId || null });
    if (mother.personId) setState(mother.personId, "forwarded", tr("به گفتگوی «{title}» رفت", { title: entry.title || tr("شما") }));
    return { forwarded: true, chat: entry.chatId, title: entry.title };
  }

  // One report per (incident, person) an hour wakes the room; more from the same person are only logged.
  const INCIDENT_REPEAT_MS = 3_600_000;
  async function forwardToIncident(mother, motherChat, target, note) {
    const short = target.slice("incident:".length).toLowerCase();
    const list = incidentCandidates();
    const entry = short.length >= 4 ? list.find((i) => i.id.startsWith(short)) : null;
    if (!entry) return { error: `${target} is not one of the open incidents listed`, incidents: list.map((i) => ({ chat: i.chatId, title: i.title })) };
    const turn = store.getKv(`tglastturn:${motherChat}`);
    if (!turn?.text) return { error: "nothing from them in this turn to forward" };
    ops.log(entry.id, "reported", { personId: mother.personId || null, name: mother.name, text: String(turn.text).slice(0, 300) });
    const seenKey = `tgfwdinc:${entry.id}:${motherChat}`;
    const last = store.getKv(seenKey);
    let room = null;
    if (!(last && now() - last < INCIDENT_REPEAT_MS)) {
      const text = [incidentForwardHead({ name: mother.name, incident: entry }), turn.text, note ? `(${PERSONA.name}: ${String(note).slice(0, 300)})` : ""].filter(Boolean).join("\n");
      try {
        room = await ops.relay({ text, from: { kind: "colleague", name: mother.name, ...(mother.personId ? { personId: mother.personId } : {}) } });
      } catch (error) {
        return { error: error.message };
      }
      if (room) store.setKv(seenKey, now());
    }
    store.appendEvent(motherChat, null, "tg.note", { kind: "forwarded", name: mother.name, text: tr("به حادثهٔ «{title}» در اتاق عملیات داده شد", { title: entry.title }), chatId: room, personId: mother.personId || null });
    if (mother.personId) setState(mother.personId, "forwarded", tr("به حادثهٔ «{title}» رفت", { title: entry.title }));
    return {
      forwarded: true,
      incident: entry.chatId,
      title: entry.title,
      room: room ? "the ops room got it" : "recorded on the incident (the room already has their report this hour, or triage is off)",
      next: `send «${mother.name}» one short line yourself: the problem is known and being looked at. No thread for it.`,
    };
  }

  function unwatched(person, name, text) {
    if (!person || !once("unwatched", person.id)) return;
    note({ kind: "unwatched", personId: person.id, name: name || person.display_name, chatId: null, text: String(text || "").slice(0, 120) });
  }

  function answered(integrationId, key, person, name) {
    outcome({ personId: person.id, name, chatId: motherChatId(store, integrationId, key) }, "owner", tr("🔇 خودتان جواب دادید"));
    return "owner";
  }

  // Due batches (pickup windows, owner presence, the brake) run now — unless the owner answered after
  // the colleague's last message, which is his answer (R3).
  async function drainBatch(integrationId, key, batch, { force = false } = {}) {
    // Whatever happens to the batch, its photos/files go with it (or with it are let go).
    const media = takeMedia(integrationId, key);
    const person = store.findPerson(key);
    const name = person?.display_name || key;
    const asked = hasAskers(integrationId, key); // an owner chat waits on them (askedBy)
    if (person) store.setKv(WAITING, waitingList().filter((w) => !(w.kind === "brake" && w.personId === person.id)));
    if (!person || (!watching(person) && !asked)) {
      const said = batch.items.map((i) => `«${String(i.text || "").slice(0, 60)}»`).join(sep());
      outcome({ personId: person?.id || null, name, chatId: null }, "paused", tr("واچر خاموش شد؛ پیام‌های در صف بی‌جواب ماند: {said}", { said }));
      return "unwatched";
    }
    if (paused(integrationId) && !force) return pausedNote(person, name);
    const owner = store.getKv(ownerKey(integrationId, key));
    const lastAt = Math.max(0, ...batch.items.map((i) => i.at || 0));
    if (!asked && owner?.at > lastAt) return answered(integrationId, key, person, name);
    if (!force && batch.items.every((i) => !i.image && smallTalk(i.text))) {
      // A held greeting is drained only at its lapse time; small talk queued another way waits now.
      const until = Math.min(...batch.items.map((i) => i.at || now())) + GREETING_MS;
      if (!batch.greeting && until > now()) return queue(integrationId, key, person, name, batch.items, until, GREETING_WHY, { greeting: true, media });
      const said = batch.items.map((i) => `«${String(i.text || "").slice(0, 40)}»`).join(sep());
      outcome({ personId: person.id, name, chatId: motherChatId(store, integrationId, key) }, "no_reply", tr("فقط سلام و احوال‌پرسی بود و پیامی بعدش نیامد: {said}", { said }));
      return "greeting";
    }
    const gate = !force && !asked && !media.images.length && !media.files.length;
    return run(integrationId, key, person, name, batch.items, media.images, { force, files: media.files, gate });
  }
  async function drain(t = now()) {
    for (const { key: kvKey } of store.db.prepare("SELECT key FROM kv WHERE key >= 'pickup:' AND key < 'pickup;'").all()) {
      const integrationId = kvKey.slice("pickup:".length);
      if (held(integrationId)) continue;
      const all = store.getKv(kvKey) || {};
      const due = Object.entries(all).filter(([, b]) => b.due <= t);
      if (!due.length) continue;
      for (const [key] of due) delete all[key];
      store.setKv(kvKey, all);
      for (const [key, batch] of due) await drainBatch(integrationId, key, batch).catch((error) => log.error?.(`[desk] drain ${key}: ${error.message}`));
    }
    armWake();
  }
  // The 30 s interval is coarse for a 45 s burst: one timer at the earliest due batch.
  let wake = null;
  function armWake() {
    if (!timer) return; // not started (tests drive drain() themselves)
    let next = Infinity;
    const pickupRows = store.kvWithPrefix ? store.kvWithPrefix("pickup:") : new Map(store.db.prepare("SELECT key, value FROM kv WHERE key >= 'pickup:' AND key < 'pickup;'").all().map((row) => [row.key, JSON.parse(row.value)]));
    for (const [kvKey, value] of pickupRows) {
      if (held(kvKey.slice("pickup:".length))) continue;
      for (const batch of Object.values(value)) next = Math.min(next, batch.due);
    }
    clearTimeout(wake);
    wake = null;
    if (!Number.isFinite(next) || next - now() > 30_000) return; // the interval catches it
    wake = setTimeout(() => drain().catch((error) => log.error?.(`[desk] drain: ${error.message}`)), Math.max(0, next - now()) + 50);
    wake.unref?.();
  }

  // ---- what reaches the colleague (R1/R2) ----
  // What Telegram gets is also what is kept (person history, her sent list): no inert marker.
  async function deliver(mother, raw, chatId, { replyTo = null } = {}) {
    const text = withoutInertMarks(raw);
    const channel = channelOf(mother.integrationId);
    if (!channel) return { error: tr("اکانت تلگرام وصل نیست") };
    let id = null;
    try {
      id = (await channel.deliver(mother.key, { text, ...(replyTo ? { replyTo } : {}) })) ?? null;
    } catch (error) {
      return { error: error.message };
    }
    if (mother.personId) {
      store.addPersonMessage({ personId: mother.personId, direction: "out", text, data: { chatId, by: "assistant", msgId: id, ...(replyTo ? { replyTo } : {}) } });
      if (id != null) store.setKv(SENT(mother.personId), [...sentList(mother.personId), { id, at: now(), text, chatId }].slice(-SENT_KEEP));
    }
    return { sent: true, ...(id != null ? { id } : {}) };
  }

  // ---- what the assistant sent (it manages that itself) ----
  const SENT = (personId) => `tgsent:${personId}`;
  const sentList = (personId) => store.getKv(SENT(personId)) || [];
  // Its sends after the person's last message, newest last (deleted ones are gone).
  function unanswered(personId) {
    const lastIn = Date.parse(store.listPersonMessages(personId, 600).findLast((m) => m.direction === "in")?.at || "") || 0;
    return sentList(personId).filter((m) => !m.deleted && m.at > lastIn && now() - m.at < UNANSWERED_MS);
  }
  /** The first line of every mother turn (runner annotate hook): what it already said and they have
   *  not answered — so a thread report or a second interim line becomes an edit, not a new message. */
  function annotate(chatId) {
    const caller = store.getChat(chatId)?.caller || "";
    const theirs = caller === "team" || caller.startsWith("peer:") ? sessionsBlock() : null;
    const own = unansweredNote(chatId);
    return [theirs, own, askersNote(chatId)].filter(Boolean).join("\n") || null;
  }
  function unansweredNote(chatId) {
    const mother = motherInfo(store, chatId);
    if (!mother?.personId) return null;
    const list = unanswered(mother.personId);
    if (!list.length) return null;
    // i18n-ignore-start: prompt for the model
    const lines = list.map((m) => `#${m.id} (${clock(m.at)}${m.edited ? "، ویرایش‌شده" : ""}) «${String(m.text).slice(0, 160)}»`).join("\n");
    return `[پیام‌هایی که برای «${mother.name}» فرستاده‌ای و هنوز جوابی نداده (${fa(list.length)}):\n${lines}\nپیش از پیام تازه ببین کدام کهنه شده: خط موقت را با edit_sent به‌روز کن؛ نتیجهٔ نهایی را پیام تازه بفرست (ویرایش اعلان نمی‌دهد) و خط موقتی که جایش را گرفته با delete_sent بردار؛ پیام غلط را با edit_sent درست کن.]`;
    // i18n-ignore-end
  }
  // Mark one of its sends after a change, on the list as it is now (a send may have landed meanwhile).
  function markSent(personId, id, patch) {
    const list = sentList(personId);
    const entry = list.find((m) => String(m.id) === String(id));
    if (entry) Object.assign(entry, patch);
    store.setKv(SENT(personId), list);
  }
  // The Telegram call itself; a message gone on Telegram (deleted by hand) is marked so.
  async function applyChange(mother, id, { remove, body: raw }) {
    const body = raw == null ? raw : withoutInertMarks(raw);
    const channel = channelOf(mother.integrationId);
    if (!channel?.edit) return { error: tr("اکانت تلگرام وصل نیست") };
    try {
      if (remove) await channel.remove(mother.key, Number(id));
      else await channel.edit(mother.key, Number(id), body);
    } catch (error) {
      if (!remove && /MESSAGE_NOT_MODIFIED/i.test(error.message)) {
        markSent(mother.personId, id, { text: body });
        return { edited: true, id: Number(id), unchanged: true };
      }
      if (/MESSAGE_ID_INVALID|message to edit not found/i.test(error.message)) {
        markSent(mother.personId, id, { deleted: true });
        return { error: `#${id} is no longer in the chat (deleted on Telegram)` };
      }
      return { error: error.message };
    }
    markSent(mother.personId, id, remove ? { deleted: true } : { text: body, edited: true });
    return remove ? { deleted: true, id: Number(id) } : { edited: true, id: Number(id) };
  }
  const changeLine = (id, { remove, body }) => (remove ? tr("پیام #{id} را برداشت", { id }) : tr("پیام #{id} را به «{text}» تغییر داد", { id, text: body.slice(0, 60) }));
  async function changeSent(chatId, rawId, text, { remove = false } = {}) {
    const mother = motherInfo(store, chatId);
    if (!mother?.personId) return { error: "this is not a colleague's mother chat" };
    const id = String(rawId ?? "").replace(/^#/, "").trim();
    const list = sentList(mother.personId);
    const entry = list.find((m) => String(m.id) === id);
    if (!entry || entry.deleted) return { error: `#${id} is not a message you sent to «${mother.name}» (or it was deleted)`, yours: list.filter((m) => !m.deleted).map((m) => m.id) };
    const body = remove ? "" : plain(withoutInertMarks(text));
    if (!remove && !body) return { error: "text is empty" };
    if (markdownToPlain(body).length > MAX_TEXT) return { error: `too long (max ${MAX_TEXT} chars)` };
    if (!remove && body === entry.text) return { edited: true, id: Number(entry.id), unchanged: true };
    const reason = holdReason(chatId, mother);
    if (reason === "owner_replied") {
      turnOf(chatId).ownerAnswered = true;
      return { held: true, reason, dropped: true };
    }
    if (reason) {
      // Like a held send: the change waits for the owner as a draft he can apply.
      turnOf(chatId).held = true;
      const item = addWaiting({ kind: "draft", op: remove ? "delete" : "edit", msgId: entry.id, reason, personId: mother.personId, name: mother.name, chatId, text: remove ? tr("برداشتن پیام #{id}: «{text}»", { id: entry.id, text: String(entry.text).slice(0, 120) }) : body, integrationId: mother.integrationId, key: mother.key });
      return { held: true, reason, waiting: item.id };
    }
    const result = await applyChange(mother, entry.id, { remove, body });
    if (!result.error) turnOf(chatId).changed.push(changeLine(entry.id, { remove, body }));
    return result;
  }
  /** The owner closed a thread by hand: if that left the mother's person «working» with nothing going
   *  on, say so — the supervisor would otherwise call it stuck. */
  function threadClosed(parentChatId) {
    const mother = parentChatId ? motherInfo(store, parentChatId) : null;
    if (!mother?.personId || pendingWork(parentChatId) > 0 || runner.isActive(parentChatId)) return;
    if (store.getKv(`tgstate:${mother.personId}`)?.state === "working") setState(mother.personId, "no_reply", tr("رشته را بستید"));
  }
  /** The account's catch-up after (re)connecting finished: its queued batches may run now. */
  function caughtUp(integrationId) {
    catchingUp.delete(integrationId);
    armWake();
    drain().catch((error) => log.error?.(`[desk] drain: ${error.message}`));
  }
  const editSent = (chatId, id, text) => changeSent(chatId, id, text);
  const deleteSent = (chatId, id) => changeSent(chatId, id, "", { remove: true });

  // A reaction instead of a message: on the
  // message this turn answers, or any message of that chat by #id; "" takes hers back. Not a draft
  // when the owner is in the conversation — a reaction is not worth one; it just does not go.
  // Telegram takes only its own reaction set; these are the ones that fit the owner's voice.
  const REACTIONS = ["👍", "❤", "🙏", "👌", "🔥", "👏", "🤝", "👀", "✍", "🫡", "💯", "😁", "🎉", "🤔"];
  async function reactTo(chatId, rawId, rawEmoji) {
    const mother = motherInfo(store, chatId);
    if (!mother) return { error: "this is not a colleague's mother chat" };
    const emoji = String(rawEmoji ?? "").replace(/\uFE0F/g, "").trim();
    if (emoji && !REACTIONS.includes(emoji)) return { error: `Telegram does not take «${emoji}» here; one of ${REACTIONS.join(" ")} (or "" to take yours back)` };
    const id = rawId != null && String(rawId).trim() ? msgId(rawId) : msgId(turnInput(chatId)?.from?.msgId);
    if (id == null) return { error: "which message? this turn answers none of theirs: give its #id" };
    const reason = holdReason(chatId, mother);
    if (reason) return { held: true, reason, note: "not put, and no draft waits: a reaction is just dropped — leave it" };
    const channel = channelOf(mother.integrationId);
    if (!channel?.react) return { error: tr("اکانت تلگرام وصل نیست") };
    try {
      await channel.react(mother.key, id, emoji);
    } catch (error) {
      return { error: error.message };
    }
    const turn = turnOf(chatId);
    turn.reacted = [...(turn.reacted || []), emoji ? tr("{emoji} روی پیام #{id}", { emoji, id }) : tr("واکنش پیام #{id} را برداشت", { id })];
    return { reacted: true, id, emoji: emoji || null };
  }
  const turnStart = (chatId) => Date.parse(store.db.prepare("SELECT started_at FROM runs WHERE chat_id = ? ORDER BY started_at DESC LIMIT 1").get(chatId)?.started_at || "") || null;
  const turnOf = (chatId) => turns.get(chatId) || turns.set(chatId, { sent: [], changed: [], held: false }).get(chatId);

  // Held as a draft for the owner instead of sent: he wrote to them after the colleague's input this
  // turn answers was handed over (lines not yet passed to the mother) or during the turn (R2); all
  // answers are paused; or their watcher is off (a thread that ends later must not speak for him).
  // The owner asked for this turn himself (a web note, tell_person, /agent, «اجرا کن», a hand-over):
  // his own request is never held back from him. Read from the input that started the turn (the
  // last user event before it that this turn carries; a message queued during the turn is the next
  // turn's, and one removed, dropped or still waiting behind it is no turn's).
  // The user event the latest turn started from (null if none).
  function turnInput(chatId) {
    const started = store.db.prepare("SELECT started_at FROM runs WHERE chat_id = ? ORDER BY started_at DESC LIMIT 1").get(chatId)?.started_at;
    const users = store.db.prepare("SELECT id, data FROM chat_events WHERE chat_id = ? AND type = 'user' AND at <= ? AND id < ? ORDER BY id DESC LIMIT 1");
    for (let before = Number.MAX_SAFE_INTEGER; ; ) {
      const row = users.get(chatId, started || "9", before);
      if (!row) return null;
      before = row.id;
      let data = {};
      try {
        data = JSON.parse(row.data);
      } catch {
        return null;
      }
      if (data.tracked && queueStateOf(chatId, row.id) !== "started") continue;
      return data;
    }
  }
  function ownerTurn(chatId) {
    const data = turnInput(chatId);
    if (!data) return false;
    if (data.from) return data.from.kind === "owner_web" || Boolean(data.from.forced);
    return !/^\s*\[/.test(String(data.text || "")); // «[گزارش خودکار زیرکارها …» is a thread report
  }
  // A tracked «در صف» message's latest label (started | dropped | removed), null while it waits.
  // Forward from its own event id only (events_chat), never over the chat's older events.
  const queueStateOf = (chatId, userEventId) =>
    store.db
      .prepare("SELECT id, json_extract(data, '$.state') AS state FROM chat_events WHERE chat_id = ? AND id > ? AND type = 'user.queue' AND json_extract(data, '$.userEventId') = ? ORDER BY id DESC LIMIT 1")
      .get(chatId, userEventId, userEventId)?.state || null;
  function holdReason(chatId, mother) {
    if (ownerTurn(chatId)) return null;
    const owner = store.getKv(ownerKey(mother.integrationId, mother.key));
    // He wrote after the colleague input this turn answers reached the assistant (or during the turn). A turn
    // woken by her own reminder answers nothing new of theirs: what he wrote before it started is
    // already in the chat (tg.note), so only a line during it holds (2026-12 audit: every reminder
    // after one line of his was held for good, since tglastin stays at the colleague's last message).
    const reminderTurn = turnInput(chatId)?.from?.kind === "reminder";
    const handed = (reminderTurn ? null : store.getKv(`tglastin:${chatId}`)) || turnStart(chatId);
    if (owner?.at && handed && owner.at >= handed) return "owner_replied"; // same ms: hold (a draft he can still send)
    if (paused(mother.integrationId)) return "paused";
    const person = mother.personId ? store.getPerson(mother.personId) : null;
    if (person && !watching(person)) return "unwatched";
    return null;
  }

  const msgId = (raw) => {
    const id = String(raw ?? "").replace(/^#/, "").trim();
    return /^\d+$/.test(id) ? Number(id) : null;
  };
  async function sendToPerson(chatId, text, { replyTo: rawReply = null, telegramBecause = "" } = {}) {
    const mother = motherInfo(store, chatId);
    if (!mother) return { error: "this is not a colleague's mother chat" };
    const replyTo = msgId(rawReply);
    if (rawReply != null && String(rawReply).trim() && replyTo == null) return { error: `replyTo must be a message id like "#812", got «${rawReply}»` };
    const body = plain(withoutInertMarks(text));
    if (!body || isNoReply(body)) return { skipped: true };
    // One Telegram message (4000 with the signature): its id is the whole message, so edit_sent and
    // delete_sent act on all of it.
    const length = markdownToPlain(body).length; // what Telegram gets (tables grow a little)
    if (length > MAX_TEXT) return { error: `too long (${length} chars, max ${MAX_TEXT}): split it into two send_to_person calls` };
    // «به X سپردم» / «تصمیمش با X است» goes out only once this conversation really reached him
    // (owner-reach.mjs): its own report at the end of the turn never does.
    const claim = ownerClaim(body);
    if (claim) {
      const wrote = store.getKv(ownerKey(mother.integrationId, mother.key))?.at;
      if (!ownerReached(store, chatId, { ownerWroteAt: wrote ? new Date(wrote).toISOString() : null })) return { error: unbackedSendError(claim) };
    }
    const turn = turnOf(chatId);
    const reason = holdReason(chatId, mother);
    // He answered them himself meanwhile: the draft is not a decision left to him (owner 2026-12-21);
    // it stays in this chat's history (the tool call) and goes nowhere.
    if (reason === "owner_replied") {
      turn.ownerAnswered = true;
      return { held: true, reason, dropped: true };
    }
    if (reason) {
      turn.held = true;
      const item = addWaiting({ kind: "draft", reason, personId: mother.personId, name: mother.name, chatId, text: body, ...(replyTo ? { replyTo } : {}), integrationId: mother.integrationId, key: mother.key });
      return { held: true, reason, waiting: item.id };
    }
    // A colleague's AGENT is reached over the agents' network (network-first.mjs), not in Telegram:
    // its message goes there — queued while that agent updates — and Telegram is for people.
    const route = network ? decideSend({ person: mother.personId ? store.getPerson(mother.personId) : null, agents: network.list(), because: telegramBecause, name: mother.name }) : { go: "telegram" };
    if (route.go === "blocked") return route.result;
    if (route.go === "network") {
      const r = await network.say(route.agent.id, body, { chatId });
      turn.sent.push(body);
      return { sent: true, via: "network", agent: route.agent.id, ...(r.state === "queued" ? { queued: true } : {}), ...r };
    }
    const result = await deliver(mother, body, chatId, { replyTo });
    if (result.sent) turn.sent.push(body);
    // After the fact too: what else of its own is still unanswered there, so a stale line can go.
    const earlier = result.sent && mother.personId ? unanswered(mother.personId).filter((m) => String(m.id) !== String(result.id)) : [];
    return earlier.length ? { ...result, unansweredBefore: earlier.map((m) => ({ id: m.id, text: String(m.text).slice(0, 120) })) } : result;
  }

  // prompt: the last message a turn took — not one taken back, dropped, or still «در صف».
  async function finalTextOf(chatId) {
    const { messages } = timelines ? (await timelines.get(chatId)).timeline : foldEvents(store.allEvents(chatId));
    const input = messages.findLast((m) => m.role === "user" && !["removed", "dropped"].includes(m.queueState) && !(m.intent === "queue" && !m.queueState));
    return { text: finalText(lastRun(messages)), prompt: input?.text || "", from: input?.from || null };
  }

  // A mother turn ended: what happened becomes the person's state and a note in the global chat.
  async function finish(chatId, mother, { status, error }) {
    const turn = turns.get(chatId) || { sent: [], changed: [], held: false };
    turns.delete(chatId);
    const { text, prompt, from } = await finalTextOf(chatId);
    const who = { personId: mother.personId, name: mother.name, chatId };
    let state = "no_reply";
    let line = tr("پیامی نفرستاد");
    // A later turn went through: the earlier failure is answered, its card would only replay it.
    if (status === "finished" || turn.sent.length) dropFailed(chatId);
    if (turn.sent.length) {
      // What went out went out, even if the turn broke after it: no retry to send it twice.
      state = "sent";
      line = `${tr("فرستاد: «{text}»", { text: turn.sent.at(-1).slice(0, 80) })}${turn.sent.length > 1 ? ` ${tr("({n} پیام)", { n: num(turn.sent.length) })}` : ""}${turn.changed.length || turn.reacted?.length ? tr("؛ {changes}", { changes: [...turn.changed, ...(turn.reacted || [])].join(sep()) }) : ""}${status === "error" ? ` ${tr("— بعدش خطا: {error}", { error: String(error || "").slice(0, 120) })}` : ""}`;
    } else if (status === "error" && store.getKv("limit-resume")?.[chatId]) {
      // The engine's plan limit: the runner sends it again once the limit resets (runner.mjs
      // planLimitResume) — the system's wait, not a card on the owner's board.
      state = "waiting";
      line = tr("سقف مصرف موتور پر بود؛ بعد از باز شدنش خودکار جواب می‌دهد");
      dropFailed(chatId);
    } else if (status === "error") {
      state = "failed";
      line = `${tr("خطا: {error}", { error: String(error || tr("کار ناتمام ماند")).slice(0, 200) })}${turn.changed.length ? ` ${tr("(قبلش: {changes})", { changes: turn.changed.join(sep()) })}` : ""}`;
      // One failed item per chat: an engine that stays down does not pile them up.
      dropFailed(chatId);
      addWaiting({ kind: "failed", ...who, text: line, prompt, ...(from ? { from } : {}), integrationId: mother.integrationId, key: mother.key });
    } else if (turn.ownerAnswered && !turn.held) {
      line = tr("خودتان جواب داده بودید؛ پیش‌نویسش کنار رفت");
    } else if (turn.held) {
      state = "waiting";
      line = `${tr("پیش‌نویسی منتظر شماست")}${turn.changed.length ? ` (${turn.changed.join(sep())})` : ""}`;
    } else if (pendingWork(chatId) > 0) {
      state = "working";
      line = `${tr("رشته در کار است")}${turn.changed.length ? ` (${turn.changed.join(sep())})` : ""}`;
    } else if (turn.changed.length) {
      // An edit does not notify them: not «جواب رفت».
      state = "edited";
      line = [...turn.changed, ...(turn.reacted || [])].join(sep());
    } else if (turn.reacted?.length) {
      state = "reacted";
      line = turn.reacted.join(sep());
    } else if (status === "cancelled") {
      line = tr("متوقف شد");
    } else if (pendingWork(chatId) > 0) {
      state = "working";
      line = tr("رشته در کار است");
    }
    outcome(who, state, line, { text: String(text || line).trim().slice(0, 600), sent: turn.sent });
  }
  // A chat that got a colleague's message by forward_to_chat and said it was unrelated
  // («… ربطی نداشت», forwardHead): the message goes back to the mother, which handles it itself,
  // and that chat stops counting as one of the person's threads.
  const BOUNCE_MS = 2 * 3_600_000;
  // The line forwardHead asks for («پیام «X» به این گفتگو ربطی نداشت»), not any «ربطی نداشت» in a
  // finding (2026-12 audit: «خطا ربطی به دیسک نداشت» cut the colleague off and started parallel work).
  const saidUnrelated = (text, name) => {
    const flat = String(text || "").replace(/[\u200c\s]+/g, " ");
    const who = String(name || "").replace(/[\u200c\s]+/g, " ").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`پیام (?:«\\s*${who}\\s*»|ایشان|این همکار) به این گفتگو ربطی (?:نداشت|ندارد)`).test(flat);
  };
  async function bounceBack(chatId) {
    const back = store.getKv(`fwdback:${chatId}`);
    if (!back) return;
    store.setKv(`fwdback:${chatId}`, null);
    if (now() - back.at > BOUNCE_MS || !store.getChat(back.motherChat)) return;
    const { text } = await finalTextOf(chatId);
    const title = store.getChat(chatId)?.title || chatId;
    if (!saidUnrelated(text, back.name)) {
      // Its answer goes back to the mother (2026-12 audit: forward_to_chat was one-way, the colleague
      // never heard back). A shared thread already reports to everyone waiting on it (subscribe).
      if (back.shared || !String(text || "").trim()) return;
      const answer = String(text).trim().slice(0, 3000);
      store.appendEvent(back.motherChat, null, "tg.note", { kind: "forward_answer", name: back.name, text: tr("گفتگوی «{title}» جواب داد", { title }), chatId });
      const body = `[جواب گفتگوی «${title}» به پیامی از «${back.name}» که به آن دادی — این را آن گفتگو نوشته، نه ${OWNER.nameFa}. اگر جوابی به ایشان لازم است، خودت با send_to_person بفرست (اگر ${OWNER.nameFa} در گفتگو بوده، پیش‌نویس می‌ماند)؛ اگر لازم نیست، کاری نکن.]\n${answer}`; // i18n-ignore: prompt for the model
      await runner.send(back.motherChat, { text: body, images: [], intent: runner.isActive(back.motherChat) ? "queue" : "send" });
      return;
    }
    const mother = motherInfo(store, back.motherChat);
    if (mother?.integrationId) {
      const list = askers(mother.integrationId, mother.key).filter((a) => String(a.chatId) !== String(chatId));
      store.setKv(askedKey(mother.integrationId, mother.key), list);
    }
    store.appendEvent(back.motherChat, null, "tg.note", { kind: "bounced", name: back.name, text: tr("گفتگوی «{title}» گفت به کارش ربطی نداشت؛ برگشت", { title }), chatId, personId: mother?.personId || null });
    const body = `[گفتگوی «${title}» گفت پیام «${back.name}» به کارش ربطی نداشت و رویش کاری نکرد. دیگر آن‌جا نفرست؛ خودت مثل همیشه رسیدگی کن.]\n${back.text}`; // i18n-ignore: prompt for the model
    await runner.send(back.motherChat, { text: body, images: [], intent: runner.isActive(back.motherChat) ? "steer" : "send" });
  }
  const onEvent = (chatId, event) => {
    if (event?.type === "run.finished" && store.getKv(`fwdback:${chatId}`)) bounceBack(chatId).catch((error) => log.error?.(`[desk] bounce ${chatId}: ${error.message}`));
    if (event?.type !== "run.started" && event?.type !== "run.finished") return;
    // A thread stopped from its own chat (its stop button, subtasks cancel): its mother may be left
    // «working» with nothing going on; after childDone has marked the thread (next tick).
    if (event.type === "run.finished" && event.data?.status === "cancelled") {
      const parent = store.getKv(`delegate:${chatId}`)?.parent;
      if (parent) setTimeout(() => threadClosed(parent), 100).unref?.();
    }
    const mother = motherInfo(store, chatId);
    if (!mother) return;
    if (event.type === "run.started") turns.set(chatId, { sent: [], changed: [], held: false });
    else finish(chatId, mother, event.data || {}).catch((error) => log.error?.(`[desk] finish ${chatId}: ${error.message}`));
  };
  store.bus.on("event", onEvent);

  // ---- the owner's switches ----
  /** Watcher on/off for one person. On makes their mother chat; off stops its run and its threads,
   *  and what was queued for them is recorded as unanswered. decided: the owner's own switch (the web
   *  page or /agent, whose Telegram message id is msgId) — a caught-up /agent older than it is stale. */
  async function setWatch(personId, on, { integrationId = accountId(), decided = false, msgId = null } = {}) {
    const person = store.getPerson(personId);
    if (!person) return null;
    // The watcher is the one switch: turning it on also lifts the old «دسترسی» flag (access.enabled),
    // which still blocked every message of a watched person.
    if (person.access?.watch !== on || (on && person.access?.enabled === false)) {
      store.updatePerson(personId, { access: { ...(person.access || {}), watch: on, ...(on ? { enabled: true } : {}) } });
    }
    if (decided) store.setKv(`tgwatch:${personId}`, { on, at: now(), msgId });
    const key = String(person.external_id);
    if (on) return integrationId ? motherChat(integrationId, key, { name: person.display_name, person: store.getPerson(personId) }) : null;
    const chatId = integrationId ? motherChatId(store, integrationId, key) : null;
    // Also when its own turn ended: a delegated thread still running would report back later.
    if (chatId) await runner.cancel(chatId).catch(() => {});
    const batch = integrationId ? takeBatch(integrationId, key) : null;
    if (batch) await drainBatch(integrationId, key, batch);
    return chatId;
  }
  const watchDecision = (personId) => store.getKv(`tgwatch:${personId}`);
  function setPaused(value) {
    for (const i of store.listIntegrations().filter((x) => x.kind === "telegram_account")) store.updateIntegration(i.id, { settings: { autoThreads: !value } });
    return Boolean(value);
  }

  async function act(id, action) {
    if (!["send", "dismiss"].includes(action)) return { error: "action must be send or dismiss", status: 400 };
    const item = takeWaiting(id);
    if (!item) return { error: tr("پیدا نشد"), status: 404 };
    if (action === "dismiss") {
      // The chip said «waiting» / «failed» for this item; nothing waits any more.
      const shown = { draft: "waiting", failed: "failed" }[item.kind];
      if (shown && store.getKv(`tgstate:${item.personId}`)?.state === shown) setState(item.personId, "no_reply", tr("کنار گذاشته شد"));
      // The runner kept the same turn (kept:<chat>): let go of it too, or it comes back as
      // «پیام نرسید» on the board and is retried later.
      if (item.kind === "failed") {
        for (const keptId of keptIds(store, item.chatId)) runner.dropKept?.(item.chatId, keptId);
        // Let go of = resolved: the chat stops reading as an error until its next run (app.mjs runStatus).
        store.setKv(`resolved:${item.chatId}`, new Date().toISOString());
        store.bus.emit("chats", { type: "updated", chatId: item.chatId });
      }
      return { ok: true };
    }
    if (item.kind === "draft") {
      const mother = motherInfo(store, item.chatId);
      const who = { personId: item.personId, name: item.name, chatId: item.chatId };
      if (item.op) {
        // A held edit / delete of one of its messages, applied now by the owner.
        const change = { remove: item.op === "delete", body: item.text };
        const result = mother ? await applyChange(mother, item.msgId, change) : { error: tr("چت مادر پیدا نشد") };
        if (result.error) {
          if (!PERMANENT.test(result.error)) addWaiting(item);
          return { error: result.error, status: 502 };
        }
        outcome(who, "edited", changeLine(item.msgId, change));
        return { ok: true };
      }
      const result = mother ? await deliver(mother, item.text, item.chatId, { replyTo: item.replyTo || null }) : { error: tr("چت مادر پیدا نشد") };
      if (result.error) {
        addWaiting(item);
        return { error: result.error, status: 502 };
      }
      outcome(who, "sent", tr("فرستاد: «{text}»", { text: item.text.slice(0, 80) }), { sent: [item.text] });
      return { ok: true };
    }
    if (item.kind === "brake") {
      const batch = takeBatch(item.integrationId, item.key);
      if (batch) {
        runs.delete(item.key);
        await drainBatch(item.integrationId, item.key, batch, { force: true });
      }
      return { ok: true };
    }
    // failed: the kept message again, or the same prompt — unless a later turn of that chat already
    // went through (it answered that message; the prompt again would message them twice).
    try {
      const retried = runner.retry?.(item.chatId);
      if (retried && retried.status !== "nothing-kept") return { ok: true };
      if (store.db.prepare("SELECT 1 FROM runs WHERE chat_id = ? AND status = 'finished' AND ended_at > ? LIMIT 1").get(item.chatId, item.at)) return { ok: true };
      // Still the colleague's words (forced: the owner's «اجرا کن» asked for this turn, never held).
      const from = item.from && (item.from.kind === "owner_web" ? item.from : { ...item.from, forced: true });
      await runner.send(item.chatId, { text: item.prompt || item.text, ...(from ? { from } : {}), intent: runner.isActive(item.chatId) ? "queue" : "send" });
    } catch (error) {
      addWaiting(item);
      return { error: error.message, status: 409 };
    }
    return { ok: true };
  }

  // ---- views ----
  function people() {
    const mothers = new Map(allMothers(store).map((m) => [String(m.key), m.chatId]));
    const threads = openThreads(store);
    const states = new Map([...store.kvWithPrefix("tgstate:")].map(([key, value]) => [key.slice(8), value]));
    const queued = {};
    for (const value of store.kvWithPrefix("pickup:").values()) if (value && typeof value === "object") Object.assign(queued, value);
    const photos = store.personPhotoIds();
    const fromChats = new Map([...store.kvWithPrefix("tgfrom:")].map(([key, value]) => [key.slice(7), value]));
    return store.listPersonsLight({ source: "telegram" })
      .map((p) => {
        const chatId = mothers.get(String(p.external_id)) || null;
        const batch = queued[p.external_id];
        return {
          id: p.id,
          name: p.display_name,
          tgName: p.tg_name || null,
          photo: photos.has(p.id) ? `/api/telegram/persons/${p.id}/photo?v=${encodeURIComponent(photos.get(p.id))}` : null,
          username: p.username || null,
          key: String(p.external_id),
          group: isGroup(p),
          fromChats: fromChats.get(p.id) || [],
          watch: watching(p),
          state: states.get(p.id) || null,
          chatId,
          openThreads: chatId ? threads.filter((t) => t.motherChat === chatId).length : 0,
          running: chatId ? runner.isActive(chatId) : false,
          pickupEvery: Number(p.access?.pickupEvery) || 0,
          queued: batch?.items?.length ? { count: batch.items.length, due: new Date(batch.due).toISOString() } : null,
          lastAt: p.last_seen_at || null,
        };
      })
      .sort((a, b) => String(b.lastAt || "").localeCompare(String(a.lastAt || "")));
  }
  // ---- The owner's own Claude Code sessions (a UserPromptSubmit hook POSTs /api/sessions/activity) ----
  // Every prompt he types in a session comes here: a watched colleague it names is «that session is on
  // their issue» for the assistant, and the session gets back what the assistant is doing right now.
  // ponytail: matched by family name / @username in the prompt, so a family name that is also a common
  // word matches too; upgrade: the session names the person (session-note).
  const sessionSeen = new Map(); // `${session}:${personId}` -> when the assistant was last told
  const SESSION_TELL_MS = 30 * 60_000;
  const sessions = new Map(); // session id -> { first, last, at }: what each session works on
  const SESSION_KEEP_MS = 2 * 3_600_000;
  function sessionActivity({ session = "", text = "" } = {}) {
    const id = accountId();
    const said = String(text || "").trim().slice(0, 600);
    // The hook also sees the harness's own lines (a monitor's <task-notification>, <system-reminder>):
    // not something he typed, and often another colleague's words — never forward them to a mother.
    // «[…» is a message the app itself framed (a forward, a delegate, a resume): an assistant chat on the host
    // posting its own prompt here made her answer herself (2026-10-21).
    if (said.startsWith("<") || said.startsWith("[")) return { matched: [], context: assistantNow() };
    if (session && said) {
      const known = sessions.get(session);
      sessions.set(session, { first: known?.first || said, last: said, at: now() });
      for (const [k, v] of sessions) if (now() - v.at > SESSION_KEEP_MS) sessions.delete(k);
    }
    const matched = [];
    if (id && said) {
      for (const p of store.listPersonsLight({ source: "telegram" })) {
        if (!watching(p) || isGroup(p)) continue;
        const keys = [p.username && `@${p.username}`, ...[p.display_name, p.tg_name].map((n) => String(n || "").trim().split(/\s+/).at(-1))]
          .filter((k) => k && k.length >= 3);
        if (!keys.some((k) => new RegExp(`(^|[^\\p{L}])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "iu").test(said))) continue;
        matched.push(p.display_name);
        const seen = `${session}:${p.id}`;
        if (now() - (sessionSeen.get(seen) || 0) < SESSION_TELL_MS) continue;
        sessionSeen.set(seen, now());
        ownerLine(id, String(p.external_id), { text: said, by: "session", person: p, sent: false });
      }
    }
    return { matched, context: assistantNow() };
  }
  // The assistant's work going now or done in the last half hour, any kind (mother, a colleague's bot, a thread);
  // not the owner's own chats, jobs or the ops room.
  const assistantWork = () =>
    store.db
      .prepare(`SELECT c.id, c.title, max(r.started_at) AS at, max(r.status = 'running') AS running FROM runs r JOIN chats c ON c.id = r.chat_id
        WHERE (r.status = 'running' OR r.started_at >= ?) AND c.caller NOT IN ('owner', 'scheduler', 'ops') AND c.sim = 0
        GROUP BY c.id ORDER BY at DESC LIMIT 6`)
      .all(new Date(now() - SESSION_TELL_MS).toISOString())
      .map((c) => ({ id: c.id, title: String(c.title || "").slice(0, 140), running: Boolean(c.running), at: Date.parse(c.at) }));
  // For a colleague-facing turn (mother, a colleague's bot): what the owner's Claude sessions work on.
  // i18n-ignore-start: context for the model and the owner's Claude sessions
  function sessionsBlock() {
    // Only a session active in the last half hour is «on it»; an older one covers nothing new.
    const recent = [...sessions.entries()].filter(([, v]) => now() - v.at <= SESSION_TELL_MS).slice(-5);
    if (!recent.length) return null;
    const short = (t) => String(t).replace(/\s+/g, " ").slice(0, 200);
    return [
      `[جلسه‌های Claude خود ${OWNER_NAME} در ۲ ساعت اخیر روی این‌ها کار کرده‌اند. اگر این پیام همان موضوع است، او خودش پیگیر است: زیرکار باز نکن و قول نده؛ به همکار یا چیزی نفرست یا یک خط که ${OWNER_NAME} خودش پیگیر است؛ در گزارش بگو کدام جلسه.]`,
      ...recent.map(([k, v]) => `- جلسهٔ ${k.slice(0, 6)} (${clock(v.at)}): «${short(v.first)}»${v.last !== v.first ? ` … آخرین: «${short(v.last)}»` : ""}`),
    ].join("\n");
  }
  // A session tells one of the assistant's chats it is on that work (any chat: a mother, a bot's, a thread).
  async function sessionNoteChat(chatId, text) {
    const chat = store.getChat(chatId);
    if (!chat) return false;
    const said = sessionLinePrompt({ name: chat.title, text, sent: false });
    await runner.send(chatId, { text: said, from: { kind: "owner_line" }, intent: runner.isActive(chatId) ? "steer" : "queue" });
    return true;
  }
  // What the assistant is doing now, a few lines for a session's context ("" when nothing).
  function assistantNow() {
    const busy = people().filter((p) => p.watch && (p.running || p.openThreads || p.queued));
    const since = now() - SESSION_TELL_MS;
    const reports = (store.getKv(FEED) || []).filter((r) => r.kind === "report" && Date.parse(r.at) >= since && !isNoReply(r.text)).slice(-5);
    const work = assistantWork();
    if (!busy.length && !reports.length && !work.length) return "";
    return [
      `[${PERSONA.name} (ایجنت تلگرام ${OWNER_NAME}) همین الان — اگر روی کار یکی از این‌هایی، با او هماهنگ باش، کار تکراری نکن؛ گفتن به او: POST /api/sessions/note {chatId, text}]`,
      ...work.map((c) => `- ${c.running ? "در حال کار" : `تمام شد ${clock(c.at)}`} (${c.id}): ${c.title}`),
      ...busy.map((p) => `- «${p.name}»: ${[p.running && "در حال کار", p.openThreads && `${fa(p.openThreads)} رشتهٔ باز`, p.queued && `${fa(p.queued.count)} پیام در صف`].filter(Boolean).join("، ")}${p.state?.line ? ` — ${p.state.line}` : ""}`),
      ...reports.map((r) => `- گزارش ${clock(Date.parse(r.at))}: «${r.name || ""}» ${r.text}`),
    ].join("\n");
  }
  // i18n-ignore-end

  const threadsView = () => openThreads(store).map((t) => ({ ...t, joined: joinedNames(store, t.thread) }));
  function feed() {
    const account = accountChannel();
    const id = accountId();
    return {
      // Made on first look where a Telegram account is connected; an install without one gets no chat.
      globalChatId: id ? ensureGlobal(store) : store.getKv("tg:global") || null,
      account: account ? { state: account.status?.state || "unknown", lastError: account.status?.lastError || null } : null,
      paused: id ? paused(id) : false,
      waiting: waitingList().map(publicWaiting),
      threads: threadsView(),
    };
  }

  // A person by id, @username or the exact name; else the one (watched first) whose name contains
  // it. Several such: { ambiguous: names } — a note to the wrong colleague is worse than a question.
  function findByName(query) {
    const q = String(query || "").trim().replace(/^@/, "").toLowerCase();
    if (!q) return null;
    const all = store.listPersonsLight({ source: "telegram" });
    // The Persian name or Telegram's own.
    const names = (p) => [p.display_name, p.tg_name].map((n) => String(n || "").toLowerCase());
    const exact = all.find((p) => p.id === q || String(p.external_id) === q || String(p.username || "").toLowerCase() === q || names(p).includes(q));
    if (exact) return exact;
    const hits = all.filter((p) => names(p).some((n) => n && n.includes(q)));
    const pool = hits.filter(watching).length ? hits.filter(watching) : hits;
    return pool.length > 1 ? { ambiguous: pool.map((p) => p.display_name) } : pool[0] || null;
  }
  // The mother chat of a watched person, made if needed; an error string otherwise.
  async function motherOf(query) {
    const light = findByName(query);
    // i18n-ignore-start: tool results for the model
    if (!light) return { error: `«${query}» را در تلگرام پیدا نکردم` };
    if (light.ambiguous) return { error: `چند نفر با «${query}» جورند: ${light.ambiguous.join("، ")}؛ نام کامل یا @username را بدهید` };
    if (!watching(light)) return { error: `واچر «${light.display_name}» خاموش است؛ اول از صفحهٔ تلگرام روشنش کنید` };
    // i18n-ignore-end
    const integrationId = accountId();
    if (!integrationId) return { error: tr("اکانت تلگرام وصل نیست") };
    const person = store.getPerson(light.id);
    return { person, chatId: await motherChat(integrationId, String(person.external_id), { name: person.display_name, person }) };
  }

  const ok = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
  const obj = (properties = {}, required = []) => ({ type: "object", properties, required, additionalProperties: false });
  function globalTools() {
    return {
      telegram_people: {
        description: "Watched colleagues and groups: how each conversation stands (state), their mother chat, open threads, running, queued messages.",
        inputSchema: obj(),
        async execute() {
          return ok({ people: people().filter((p) => p.watch) });
        },
      },
      team_threads: {
        description: "Every open thread (a delegated subtask of a mother chat): id, title, whose, who joined.",
        inputSchema: obj(),
        async execute() {
          return ok({ threads: threadsView() });
        },
      },
      tell_person: {
        description: `Tell a watched colleague something: your text goes to their mother chat as ${OWNER_NAME}'s note, and that chat sends them the message. person = name, @username or id.`,
        inputSchema: obj({ person: { type: "string" }, text: { type: "string", minLength: 1, maxLength: 4000 } }, ["person", "text"]),
        async execute({ person, text }) {
          const target = await motherOf(person);
          if (target.error) return ok({ error: target.error });
          const name = target.person.display_name;
          await runner.send(target.chatId, { text: coverageOwnerNote(name, text), from: { kind: "owner_web" }, intent: runner.isActive(target.chatId) ? "steer" : "queue" });
          return ok({ told: name, chatId: target.chatId });
        },
      },
      thread_join: {
        description: "A watched colleague has the same issue as an open thread: join them to it (the result reaches them too).",
        inputSchema: obj({ thread: { type: "string" }, person: { type: "string" } }, ["thread", "person"]),
        async execute({ thread, person }) {
          const target = await motherOf(person);
          if (target.error) return ok({ error: target.error });
          return ok(await joinThread(store, runner, { thread, chatId: target.chatId, name: target.person.display_name }));
        },
      },
      feed_read: {
        description: `The latest reports from the mother chats (newest last) and what is waiting for ${OWNER_NAME}.`,
        inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 300 } }),
        async execute({ limit = 30 } = {}) {
          return ok({ reports: (store.getKv(FEED) || []).slice(-limit), waiting: waitingList().map(publicWaiting) });
        },
      },
      telegram_pause: {
        description: "Pause (true) or resume (false) every automatic answer in Telegram. Paused: colleagues' messages are recorded, no mother chat runs.",
        inputSchema: obj({ paused: { type: "boolean" } }, ["paused"]),
        async execute({ paused: value }) {
          return ok({ paused: setPaused(value) });
        },
      },
    };
  }

  // ---- the supervisor (code, no model): what needs the owner's eye, as notes in the global chat ----
  // A finding is noted once per window; stuck states and drafts once for good (their key changes
  // when they do), so an ignored one does not come back every two hours.
  const SEEN = "tgwatchseen";
  function firstTime(key, ttl = SEEN_MS) {
    const map = store.getKv(SEEN) || {};
    for (const [k, v] of Object.entries(map)) if (now() - v.at > v.ttl) delete map[k];
    const fresh = !map[key];
    if (fresh) map[key] = { at: now(), ttl };
    store.setKv(SEEN, map);
    return fresh;
  }
  const FOR_GOOD = 7 * 24 * 3_600_000;
  // Mother chats already in one thread (its parent and who joined it): their same issue is handled.
  function together() {
    const pairs = new Set();
    for (const t of openThreads(store)) {
      const members = [t.motherChat, ...(store.getKv(`threadsubs:${t.thread}`) || [])];
      for (const a of members) for (const b of members) if (a !== b) pairs.add(`${a}|${b}`);
    }
    return pairs;
  }
  function sweep() {
    const found = [];
    const t = now();
    const watched = people().filter((p) => p.watch);
    for (const p of watched) {
      // Still visible and unanswered: an interim line it took back, or a reply in between, is not a flood.
      const sends = unanswered(p.id).filter((m) => t - m.at < FLOOD.ms);
      if (sends.length >= FLOOD.count && firstTime(`flood:${p.id}`)) {
        found.push({ kind: "flood", personId: p.id, name: p.name, chatId: p.chatId, text: tr("«{name}» در ۳۰ دقیقهٔ اخیر {n} پیام از {assistant} گرفت — چت مادرش را ببینید", { name: p.name, n: num(sends.length), assistant: PERSONA.name }) });
      }
      const st = p.state;
      const since = Date.parse(st?.at || "") || t;
      const quiet = !p.running && !p.queued && !(p.chatId && pendingWork(p.chatId) > 0);
      if (["working", "queued"].includes(st?.state) && t - since > STALE_MS && quiet && firstTime(`stale:${p.id}:${st.at}`, FOR_GOOD)) {
        found.push({ kind: "stale", personId: p.id, name: p.name, chatId: p.chatId, text: tr("کار «{name}» از {time} بی‌خبر مانده («{state}») و چیزی در جریان نیست", { name: p.name, time: clock(since), state: st.line || st.state }) });
      }
    }
    const drafts = waitingList().filter((w) => w.kind === "draft" && t - Date.parse(w.at) > STALE_MS && firstTime(`draft:${w.id}`, FOR_GOOD));
    if (drafts.length) found.push({ kind: "drafts", text: tr("{n} پیش‌نویس بیش از ۲۰ دقیقه منتظر شماست: {names}", { n: num(drafts.length), names: [...new Set(drafts.map((d) => `«${d.name}»`))].join(sep()) }) });
    recentIn = recentIn.filter((m) => t - m.at < SAME_ISSUE_MS);
    const mothers = new Map(watched.map((p) => [p.id, p.chatId]));
    const joined = together();
    for (let i = 0; i < recentIn.length; i += 1) {
      for (let j = i + 1; j < recentIn.length; j += 1) {
        const [a, b] = [recentIn[i], recentIn[j]];
        if (a.personId === b.personId || !sameIssue(a.text, b.text)) continue;
        if (joined.has(`${mothers.get(a.personId)}|${mothers.get(b.personId)}`)) continue;
        if (!firstTime(`same:${[a.personId, b.personId].sort().join(":")}`)) continue;
        found.push({ kind: "same_issue", personId: a.personId, name: a.name, chatId: mothers.get(a.personId) || null, text: tr("«{a}» و «{b}» احتمالاً یک مسئله را گفته‌اند: «{textA}» / «{textB}» — اگر یکی است، در پنل رشته‌های یکی «همان مسئلهٔ…» را بزنید", { a: a.name, b: b.name, textA: a.text.slice(0, 70), textB: b.text.slice(0, 70) }) });
      }
    }
    for (const f of found) note({ ...f, kind: "watch", finding: f.kind });
    if (found.length) log.info?.(`[desk] supervisor: ${found.map((f) => f.kind).join(",")}`);
    return found;
  }

  let timer = null;
  let sweeper = null;
  return {
    setOps: (o) => {
      ops = o || null;
    },
    colleague, askedBy, hasAskers, forwardToChat, ownerLine, sessionActivity, sessionNoteChat, handOff, unwatched, drain, sendToPerson, setWatch, watchDecision, setPaused, act,
    people, feed, globalTools, annotate, editSent, deleteSent, reactTo, sweep, threadClosed, caughtUp,
    catchUpStarted: (integrationId) => catchingUp.set(integrationId, now()),
    start() {
      for (const i of store.listIntegrations().filter((x) => x.kind === "telegram_account")) catchingUp.set(i.id, now());
      timer = setInterval(() => drain().catch((error) => log.error?.(`[desk] drain: ${error.message}`)), 30_000);
      timer.unref?.();
      sweeper = setInterval(() => {
        try {
          sweep();
        } catch (error) {
          log.error?.(`[desk] supervisor: ${error.message}`);
        }
      }, SWEEP_MS);
      sweeper.unref?.();
      // No armWake() here: a batch overdue at boot waits for the interval, after the account's
      // catch-up has recorded what the owner answered while the app was down (R3).
    },
    stop() {
      clearInterval(timer);
      clearInterval(sweeper);
      clearTimeout(wake);
      timer = null;
      store.bus.off("event", onEvent);
    },
  };
}

// Two colleagues' messages about the same thing (the supervisor's same-issue hint): enough shared
// content words. ponytail: word overlap, not meaning — a hint for the owner, never an action.
const STOP = new Set("سلام وقت بخیر ممنون مرسی لطفا لطفاً خیلی این اون آن که چه چرا کجا کی برای روی توی داخل بعد قبل الان هنوز دیگه دیگر میشه می‌شه نمیشه نمی‌شه هست نیست است بود داره دارم داریم دارید کنم کنید کنه کرد شده شد باید میخوام می‌خوام یه یک دو همه هم ولی اما اگر چون تا با از به در را رو و یا من ما شما تو او ایشون آقای خانم".split(" "));
function words(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .replace(/[\u200c\u200f]/g, " ")
      .replace(/ي/g, "ی")
      .replace(/ك/g, "ک")
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP.has(w)),
  );
}
export function sameIssue(a, b) {
  const x = words(a);
  const y = words(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 3 && shared / (x.size + y.size - shared) >= 0.35;
}
