// Folded timelines kept in memory, one per chat.
//
// Folding a chat reads its whole event log; on the live data a 456k-event chat took 7.5s per open
// (three quarters of it reading rows), synchronously, with every other request waiting behind it.
// Here the log is read once: later opens read only the events after the cached lastEventId, and a
// cold fold yields to the event loop between pages so running chats keep streaming meanwhile.
//
// applyEvent never mutates a timeline (it returns a new one that shares the untouched parts), so
// an entry handed out stays a fixed snapshot whatever arrives afterwards.
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { emptyTimeline, foldEvents } from "@griffin/timeline";

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

// A page of messages is never cut inside a run that is still going (its later events would find
// nothing to land on), but only that many messages before the cut are looked at for one.
const RUNNING_LOOKBACK = 50;
const TAILS_KEPT = 3;

/** Where the last `limit` messages start; 0 = show all. */
export function tailStart(messages, limit) {
  let cut = Math.max(0, messages.length - limit);
  for (let i = cut - 1; i >= Math.max(0, cut - RUNNING_LOOKBACK); i -= 1) {
    if (messages[i].role === "assistant" && messages[i].status === "running") cut = i;
  }
  return cut;
}

// A page goes out without the big tool results: they were ~90% of a chat's first screen (a page of
// 40 messages weighed 4.8 MB, 2026-10-28) though their cards sit folded in the work log. The card
// fetches its result when it is opened (GET /api/chats/:id/tool-result). Results drawn without a
// click — charts, files, questions, the plan, a subagent's steps — and failures always go out whole.
export const LAZY_RESULT_BYTES = 1024;
const SHOWN_WITHOUT_CLICK = new Set([
  "show_media", "artifact", "browser_screenshot", "s3_get", "visualize", "preview_start", "ask_owner", "ask_requester", "ask_agent",
  "consult", "design_check", "send_to_person", "owner_task", "task", "todo_write", "TodoWrite", "AskUserQuestion", "ExitPlanMode", "settings_suggest",
]);
const leavable = (part) => part.type === "tool" && part.status === "success" && Boolean(part.result) && Boolean(part.callId) && !SHOWN_WITHOUT_CLICK.has(part.name);

// What the folded card's head shows of a result (Tool.jsx SourceBadge) stays beside the stub.
function resultHead(result) {
  const first = result?.value?.content?.find?.((c) => typeof c?.text === "string" || typeof c?.text?.text === "string");
  const raw = typeof first?.text === "string" ? first.text : first?.text?.text;
  if (!raw || raw[0] !== "{") return {};
  try {
    const { source, attempts } = JSON.parse(raw);
    return { ...(typeof source === "string" ? { source } : {}), ...(Array.isArray(attempts) ? { attempts } : {}) };
  } catch {
    return {};
  }
}

/** The messages with each big, folded tool result swapped for a stub that says where to fetch it. */
export function liteMessages(messages, chatId) {
  return messages.map((message) => {
    if (!message.parts?.some(leavable)) return message;
    let changed = false;
    const parts = message.parts.map((part) => {
      if (!leavable(part)) return part;
      const bytes = JSON.stringify(part.result).length;
      if (bytes < LAZY_RESULT_BYTES) return part;
      changed = true;
      return { ...part, result: { value: { lazy: { chat: chatId, bytes }, ...resultHead(part.result) } } };
    });
    return changed ? { ...message, parts } : message;
  });
}

/** One tool call's whole result by its callId, newest message first; null when there is none. */
export function toolResult(timeline, callId) {
  for (let i = timeline.messages.length - 1; i >= 0; i -= 1) {
    const part = timeline.messages[i].parts?.find((p) => p.type === "tool" && p.callId === callId);
    if (part) return { status: part.status, result: part.result ?? null };
  }
  return null;
}

/** The `limit` messages just before the one called `before`; null when there is no such message. */
export function olderPage(timeline, before, limit, chatId = null) {
  const at = timeline.messages.findIndex((m) => m.id === before);
  if (at < 0) return null;
  const from = Math.max(0, at - limit);
  const messages = timeline.messages.slice(from, at);
  return { messages: chatId ? liteMessages(messages, chatId) : messages, earlier: from };
}

// Which folding code made a snapshot: the hash of the timeline package's sources. A release that changes how
// events fold changes this, and the old snapshots are simply not used. Unknown (no sources) = no snapshots.
export function foldVersion() {
  try {
    const dir = dirname(fileURLToPath(import.meta.resolve("@griffin/timeline")));
    const hash = createHash("sha1");
    for (const name of readdirSync(dir).filter((f) => f.endsWith(".mjs")).sort()) hash.update(name).update(readFileSync(join(dir, name)));
    return hash.digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}
// A fold of at least this many events is worth keeping a snapshot of (one page of the store is 2000).
const SNAP_MIN_EVENTS = 3000;
const RAW_BYTES = Symbol.for("griffin.rawEventBytes");

// 2000 events per SQLite read: foldEvents is now linear (~4 ms per 1000 events), and RAW_BYTES avoids
// re-stringifying every event's data, so a 2000-event page takes ~10 ms while yielding 8× less often than 250.
// readAhead (read-ahead.mjs): brings what a cold fold reads into the page cache first, off this thread.
export function createTimelineCache({ store, maxBytes = 256 * 1024 * 1024, pageSize = 2000, snapMinEvents = SNAP_MIN_EVENTS, readAhead = null }) {
  const fold = typeof store.getTimelineSnap === "function" ? foldVersion() : null;
  const snapping = new Set(); // chats whose snapshot is being written
  // A copy the browser kept is only as good as the code that folded it: a restart changes rev.
  const rev = randomBytes(6).toString("hex");
  const entries = new Map(); // chatId -> entry; insertion order is least recently used first
  const pending = new Map(); // chatId -> the refresh in flight
  let bytes = 0;
  // chatId -> how often it was dropped while a fold or a snapshot write was under way, so neither
  // stores what it made of the old log. Cleared once nothing of that chat is in flight.
  const dropped = new Map();
  const settle = (chatId) => {
    if (!pending.has(chatId) && !snapping.has(chatId)) dropped.delete(chatId);
  };

  // The folded object is measured at about twice its JSON on the heap; the JSON itself (only the
  // full-timeline answer makes it) counts once more when it exists. Until then the JSON's size is
  // estimated from the events folded in.
  // The tails' bodies (and their gzip) count too: they were outside the budget (audit 2026-12).
  const size = (entry) => {
    let tails = 0;
    for (const tail of entry.tails?.values() || []) tails += tail.body.length + (tail.packed?.length || 0);
    return (entry.full ? entry.full.length * 3 : entry.approx * 2) + (entry.packed?.length || 0) + tails;
  };

  function forget(chatId) {
    const entry = entries.get(chatId);
    if (!entry) return;
    bytes -= entry.kept;
    entries.delete(chatId);
  }

  function keep(chatId, entry) {
    forget(chatId);
    entry.kept = size(entry);
    entries.set(chatId, entry);
    bytes += entry.kept;
    for (const [oldest] of entries) {
      if (bytes <= maxBytes || oldest === chatId) break;
      forget(oldest);
    }
    // One chat bigger than the whole budget is served but not kept.
    if (bytes > maxBytes) forget(chatId);
  }

  // A chat's last snapshot, when it is still true: the same folding code, and the event it stops at still in
  // this chat's log (a rewind that sent no signal leaves a snapshot pointing at nothing).
  async function loadSnap(chatId) {
    if (!fold) return null;
    try {
      const snap = store.getTimelineSnap(chatId);
      if (!snap || snap.fold !== fold || !store.hasEvent(chatId, snap.last_event_id)) return null;
      const timeline = JSON.parse((await gunzip(snap.body)).toString("utf8"));
      return timeline?.lastEventId === snap.last_event_id ? { timeline, approx: snap.json_bytes } : null;
    } catch (error) {
      console.error(`[timelines] snapshot ${chatId}: ${error.message}`);
      return null;
    }
  }
  function saveSnap(chatId, timeline, startedIn) {
    if (!fold || snapping.has(chatId)) return;
    snapping.add(chatId);
    setImmediate(async () => {
      try {
        const json = Buffer.from(JSON.stringify(timeline));
        const body = await gzip(json, { level: 3 });
        // Dropped (deleted, rewound) while this was being made: it would describe a log that is gone.
        if ((dropped.get(chatId) || 0) === startedIn) store.putTimelineSnap(chatId, { fold, lastEventId: timeline.lastEventId, jsonBytes: json.length, body });
      } catch (error) {
        console.error(`[timelines] snapshot ${chatId}: ${error.message}`);
      } finally {
        snapping.delete(chatId);
        settle(chatId);
      }
    });
  }

  async function refresh(chatId) {
    const startedIn = dropped.get(chatId) || 0;
    const cached = entries.get(chatId);
    let timeline = cached?.timeline || emptyTimeline();
    let approx = cached?.approx || 0;
    // Cold (after a restart, or pushed out of memory): start from the saved fold, not from the first event.
    if (!cached) {
      if (fold) await readAhead?.snap(chatId);
      const snap = await loadSnap(chatId);
      if (snap) ({ timeline, approx } = snap);
    }
    let folded = 0;
    for (;;) {
      if (!cached) await readAhead?.events(chatId, timeline.lastEventId, pageSize);
      const events = store.eventsAfter(chatId, timeline.lastEventId, pageSize);
      for (const event of events) approx += (event[RAW_BYTES] ?? (JSON.stringify(event.data)?.length || 0)) + 64;
      if (events.length) timeline = foldEvents(events, timeline);
      folded += events.length;
      if (events.length < pageSize) break;
      await yieldToLoop();
    }
    if (folded >= snapMinEvents && (dropped.get(chatId) || 0) === startedIn) saveSnap(chatId, timeline, startedIn);
    if (cached && cached.timeline === timeline) {
      keep(chatId, cached);
      return cached;
    }
    // The whole timeline as JSON is made only when something asks for all of it (scripts, guest
    // pages): stringifying a big chat on every new event kept the one thread busy for hundreds of ms
    // each time while every page asks only for its tail (owner 2026-11-07: chats opened after 1–6 s).
    const entry = {
      timeline, rev, approx, full: null, packed: null, packing: null, kept: 0,
      get body() {
        if (!this.full) {
          this.full = Buffer.from(JSON.stringify({ timeline, rev }));
          if (entries.get(chatId) === this) keep(chatId, this);
        }
        return this.full;
      },
    };
    // The gzipped body is made on first use, off the main thread, and kept with the entry.
    // The last `limit` messages (timeline.earlier = how many come before them): what a big chat's
    // first open needs; the rest is fetched page by page (olderPage). Big tool results stay behind
    // (liteMessages), also when the whole chat fits in the page.
    entry.tails = new Map();
    entry.tail = (limit) => {
      const cut = tailStart(timeline.messages, limit);
      let tail = entry.tails.get(limit);
      if (!tail) {
        const body = Buffer.from(JSON.stringify({ timeline: { ...timeline, messages: liteMessages(timeline.messages.slice(cut), chatId), ...(cut ? { earlier: cut } : {}) }, rev }));
        tail = { body, packed: null, packing: null };
        tail.gzip = () => {
          tail.packing ||= gzip(body, { level: 4 }).then((packed) => {
            tail.packed = packed;
            if (entries.get(chatId) === entry) keep(chatId, entry);
            return packed;
          });
          return tail.packing;
        };
        entry.tails.set(limit, tail);
        if (entry.tails.size > TAILS_KEPT) entry.tails.delete(entry.tails.keys().next().value);
        if (entries.get(chatId) === entry) keep(chatId, entry);
      }
      return tail;
    };
    entry.gzip = () => {
      if (entry.packed) return Promise.resolve(entry.packed);
      entry.packing ||= gzip(entry.body, { level: 4 }).then((packed) => {
        entry.packed = packed;
        entry.packing = null;
        if (entries.get(chatId) === entry) keep(chatId, entry);
        return packed;
      });
      return entry.packing;
    };
    // The chat may have been deleted, or its log rewritten, while this fold was yielding.
    if ((dropped.get(chatId) || 0) === startedIn) keep(chatId, entry);
    return entry;
  }

  function get(chatId) {
    let work = pending.get(chatId);
    if (!work) {
      work = refresh(chatId).finally(() => {
        if (pending.get(chatId) === work) pending.delete(chatId);
        settle(chatId);
      });
      pending.set(chatId, work);
    }
    return work;
  }

  function drop(chatId) {
    // Only a fold or a snapshot write under way needs the mark; it is cleared when they end.
    if (pending.has(chatId) || snapping.has(chatId)) dropped.set(chatId, (dropped.get(chatId) || 0) + 1);
    forget(chatId);
    pending.delete(chatId);
    try {
      store.deleteTimelineSnap?.(chatId);
    } catch {
      /* a store without snapshots */
    }
  }

  store.bus.on("chats", (change) => {
    if (change?.type === "deleted") drop(change.chatId);
  });
  // A rewind names its chat; a bulk rewrite does not and drops everything.
  store.bus.on("events.rewritten", (only) => {
    for (const chatId of only ? [only] : [...entries.keys(), ...pending.keys()]) drop(chatId);
    if (!only) store.deleteTimelineSnap?.();
  });

  // After a restart (every release) the memory is empty and the first open of a big chat folded its
  // whole log: 1.3–5.3 s on 2026-10-28. The chats likely to be opened next are folded in the
  // background instead, one at a time, the most recent last so it stays the freshest in memory.
  async function warm(chatIds) {
    for (const chatId of [...chatIds].reverse()) {
      try {
        await get(chatId);
      } catch (error) {
        console.error(`[timelines] warm ${chatId}: ${error.message}`);
      }
      await yieldToLoop();
    }
  }

  return { get, drop, warm, rev, stats: () => ({ entries: entries.size, bytes }) };
}
