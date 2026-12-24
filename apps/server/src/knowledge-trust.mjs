import crypto from "node:crypto";
import { isGlobalChat, motherInfo } from "./integrations/mother.mjs";
import { thirdPartyKey } from "./related.mjs";
import { telegramOriginKey } from "./db.mjs";
import { telegramOrigin } from "./chat-origin.mjs";
import { tr } from "./i18n.mjs";

// Which chats may auto-trust the notes they wrote (GRIFFIN_KNOWLEDGE_AUTO_TRUST=1, knowledge.mjs
// injectableNotes). The review gate exists against knowledge poisoning: text
// from someone other than the owner (a colleague, a Telegram message, a web page, another chat)
// must not become a standing instruction. So a chat is CLEAN only when nothing visible in it could
// have carried such text into the model's context — decided from the chat row and its stored
// events. Reading files (repo_list, repo_read, repo_search, show_media {path}) taints too: a repo or the
// workspace can hold anyone's words.
//
// A note is judged by what the database recorded when knowledge_write saved it (kv
// knote:<agent>/<file>: its chat, that chat's last event id, and the file's sha256), never by its
// frontmatter: a model with Write/Edit can rewrite a note file, and an edited or hand-made file no
// longer matches its record, so it waits for the owner's review.
//
// Tools are judged by an ALLOWLIST: a tool.started event whose name is not below taints the chat,
// so a new tool, another MCP server's tool or an empty name counts as third-party until someone
// decides otherwise here. Names as stored (claude-events.mjs strips mcp__griffin__).
export const SAFE_TOOLS = Object.freeze([
  // Claude Code built-ins whose result carries no file content. Read / Grep / Glob / Edit are left
  // out: they reach any path, including notes waiting for review and other chats' files; WebSearch /
  // WebFetch bring in the web.
  "Write", "TodoWrite", "ToolSearch",
  // Griffin's own tools whose result is the owner's own data or only an acknowledgement.
  // knowledge_list is safe because, with auto-trust on, it names and serves only trusted notes.
  // Left out on purpose (other people's words, the web, or run output): telegram_*, jobs_list
  // and jobs_update (prompts and run summaries), repo_list / repo_read / repo_search (a repo's
  // file names and files hold anyone's words: others' commits, vendored text), repo_git / repo_push (others' commits, remote answers),
  // related_chat_send, ask_agent, delegate, subtasks, feed_read, team_threads, incidents_*.
  "knowledge_write", "knowledge_list", "knowledge_edit", "knowledge_delete", "ask_owner", "visualize", "show_media", "artifact", "chat_suggest",
  "chat_dismiss_suggestion", "chat_chapter", "settings_suggest", "todo_write", "chat_plan", "owner_task", "jobs_create",
  "jobs_delete", "jobs_run", "agent_tools_list", "agent_tools_enable",
  "agent_tools_disable", "agent_settings_get", "agent_settings_set", "list_agents",
  "repo_edit", "repo_write",
  // The app's own and the owner's skills (skills.mjs). Not design_check nor design_critique: they render a
  // page, and its text is anyone's (the critique transcribes it).
  "skill",
  // Diagnostic reads of system state (audit 2026-12: they tainted every chat, and 0 of 606 notes were
  // auto-trusted). Their results are states, numbers, records and names the systems produce — not
  // someone's prose: cluster/pod/node state, metrics and dashboards' numbers, DNS/TLS answers, CDN and
  // router listings, secret NAMES (never values), this install's own health and settings. Left out
  // still: logs (kube_logs: an app logs what users send), http_check (a page's body/title), anything
  // with files, the web, messages, commits, SQL rows, shells (debug_exec, ssh_exec, kube_exec).
  // ponytail: kube_get of a ConfigMap carries text a teammate wrote in GitOps; listed as a decision.
  "kube_status", "kube_get", "kube_df", "metrics_query", "grafana_query", "grafana_panel_query", "grafana_search",
  "dns_lookup", "tls_check", "nsin_domains", "nsin_dns_records", "nsin_ssl_status", "nsin_uptime_live", "nsin_cache_stats",
  "arvan_domains", "arvan_dns_records", "arvan_ssl_status", "mikrotik_print", "mikrotik_ping", "vcenter_vms", "vcenter_inventory",
  "s3_list", "infisical_list", "infisical_projects", "gitlab_projects", "gitlab_protected_branches", "gitlab_version",
  "self_check", "engine_list", "connection_list", "app_settings_get", "preview_list", "later", "tool_output_read",
]);
// Safe tools that still taint with some arguments: show_media {url} fetches a public URL, and
// show_media {path} hands a workspace file's text to the model, the same as a read.
export const TAINTING_ARGS = Object.freeze([["show_media", "url"], ["show_media", "path"]]);
// A user message that is not the owner's own words: a colleague's chat_send «📥 محتوای شخص ثالث از …»,
// anything marked third-party, or a hand-over from the requester's other conversation.
export const THIRD_PARTY_MARK = "محتوای شخص ثالث"; // i18n-ignore: marker matched in stored text
// His «برگردان» on request_shell (colleague-access.mjs): { upto: last event id at that moment, at }.
export const shellYesKey = (chatId) => `shell-yes:${chatId}`;
export const THIRD_PARTY_USER_PREFIXES = Object.freeze(["📥", "[همان درخواست‌کننده"]); // i18n-ignore: marker matched in stored text
// A hand-off another owner chat sent with chat_send (owner-chat-tools.mjs): that chat's agent wrote
// it, maybe from content this chat never saw, so it taints like a colleague's text.
export const CHAT_SEND_PREFIX = "پیام از چت «"; // i18n-ignore: marker matched in stored text
const TAINT_PREFIXES = Object.freeze([...THIRD_PARTY_USER_PREFIXES, CHAT_SEND_PREFIX]);
// A chat_send from one of the owner's own chats that holds no one else's words (owner-chat-tools.mjs
// sendHead clean): his own work moving between his chats, so it does not hold the receiver's shell
// (2026-12 audit: chat 1 → chat 2 of his locked chat 2). Knowledge auto-trust still counts it, since
// the sender's tool output never passed this chat's checks.
export const OWN_CHAT_SEND_PREFIX = "پیام از چت خودتان «"; // i18n-ignore: marker matched in stored text
const KNOWLEDGE_TAINT_PREFIXES = Object.freeze([...TAINT_PREFIXES, OWN_CHAT_SEND_PREFIX]);
// A user event carrying `from` was written by someone else (runner.send); only owner_web is his.
const OWNER_FROM = ["owner_web"];

const TAINT_SQL = `
  SELECT id FROM chat_events
  WHERE chat_id = ? AND id > ? AND (
    (type = 'user' AND (
      (json_extract(data, '$.from') IS NOT NULL AND COALESCE(json_extract(data, '$.from.kind'), '') NOT IN (${OWNER_FROM.map(() => "?").join(", ")}))
      OR ${KNOWLEDGE_TAINT_PREFIXES.map(() => "COALESCE(json_extract(data, '$.text'), '') LIKE ? || '%'").join(" OR ")}
      OR instr(COALESCE(json_extract(data, '$.text'), ''), ?) > 0))
    OR (type = 'tool.started' AND COALESCE(json_extract(data, '$.name'), '') NOT IN (${SAFE_TOOLS.map(() => "?").join(", ")}))
    OR (type IN ('tool.started', 'tool.updated', 'tool.done') AND (
      ${TAINTING_ARGS.map(() => "(json_extract(data, '$.name') = ? AND COALESCE(json_extract(data, '$.args.' || ?), '') <> '')").join(" OR ")}))
  )
  ORDER BY id
  LIMIT 1`;
const TAINT_PARAMS = [...OWNER_FROM, ...KNOWLEDGE_TAINT_PREFIXES, THIRD_PARTY_MARK, ...SAFE_TOOLS, ...TAINTING_ARGS.flat()];

// Senders whose words count as the owner's own for «بدون پرسیدن» (index.mjs ownerBypass): his web
// composer, a line he wrote at the desk (desk.mjs owner_line) and a reminder his own chat set (later).
// An alert's text (incident) and a work-case wake (case_wake) are NOT his words: an alert carries
// whatever the alerting source put in its labels/annotations, so they keep the chat held (audit R2).
const OWNER_SAID = ["owner_web", "owner_line", "reminder"];
// A user message someone else wrote: a group member through a paired bot, a colleague's routed
// Telegram message, a peer's chat_send, a forward. Tool output is not looked at here.
const OTHERS_SQL = `
  SELECT id FROM chat_events
  WHERE chat_id = ? AND id > ? AND type = 'user' AND (
    (json_extract(data, '$.from') IS NOT NULL AND COALESCE(json_extract(data, '$.from.kind'), '') NOT IN (${OWNER_SAID.map(() => "?").join(", ")}))
    OR ${TAINT_PREFIXES.map(() => "COALESCE(json_extract(data, '$.text'), '') LIKE ? || '%'").join(" OR ")}
  )
  ORDER BY id
  LIMIT 1`;
const OTHERS_PARAMS = [...OWNER_SAID, ...TAINT_PREFIXES];
const othersScanKey = (chatId) => `others-scan:${chatId}`;
const OTHERS_KEEP_EVERY = 20_000; // ids (all chats') between two writes of a chat's scan
// i18n-dynamic-start: tr() in wordsOf
const WHO_WROTE = { peer: "ایجنت یک همکار", colleague: "یک همکار", incident: "یک هشدار خودکار", telegram: "تلگرام" };
// i18n-dynamic-end

/**
 * isCleanChat(chatId): true only for an existing chat the owner started (not a colleague's,
 * a job's, a simulation, the global desk or a Telegram-linked one), whose parent / side-of chain is
 * clean, which — if started from a suggestion — came from a clean chat, and none of whose events
 * (up to the note's record, for isTrustedNote) show third-party content.
 */
export function createChatTrust({ store } = {}) {
  // The chat row is read fresh on every call (it can change); only the event scan is cached: the
  // first tainting event once found is final, a chat without one is re-scanned over new events.
  const taintCache = new Map(); // chatId -> { first: id | null, scanned: id }
  let taintStmt = null;
  let suggestionStmt = null;
  let othersStmt = null;
  const othersCache = new Map(); // chatId -> { after, hit: event id | false, scanned: id }
  const taintQuery = () => (taintStmt ||= store.db.prepare(TAINT_SQL));
  const suggestionOf = (id) =>
    (suggestionStmt ||= store.db.prepare("SELECT from_chat_id FROM suggestions WHERE started_chat_id = ? LIMIT 1")).get(id);

  function chatRowClean(chat) {
    if ((chat.caller || "owner") !== "owner") return false;
    if (chat.job_id || chat.person_id || chat.sim) return false;
    if (isGlobalChat(store, chat.id) || motherInfo(store, chat.id)) return false;
    if (store.getKv?.(thirdPartyKey(chat.id))) return false;
    if ((store.foreignLinksForChat || store.linksForChat)?.(chat.id)?.length || store.getKv?.(telegramOriginKey(chat.id))) return false;
    return true;
  }

  function firstTaint(id) {
    const known = taintCache.get(id);
    if (known && known.first != null) return known.first;
    const lastId = store.lastEventId(id);
    if (known && known.scanned === lastId) return null;
    const hit = taintQuery().get(id, known ? known.scanned : 0, ...TAINT_PARAMS);
    taintCache.set(id, { first: hit ? hit.id : null, scanned: lastId });
    return hit ? hit.id : null;
  }

  // Clean up to event id `bound` (events.id is global, so one bound serves the parent chain too).
  function cleanUntil(chatId, bound, depth = 0) {
    if (!chatId || depth > 10) return false;
    const id = String(chatId);
    const chat = store.getChat(id);
    if (!chat || !chatRowClean(chat)) return false;
    const suggestion = suggestionOf(id);
    if (suggestion && !suggestion.from_chat_id) return false;
    // A fork (app.mjs, kv fork-of:) carries its source's whole model context.
    for (const up of [chat.parent_chat_id, chat.side_of, store.getKv?.(`fork-of:${id}`), suggestion?.from_chat_id]) {
      if (up && !cleanUntil(up, bound, depth + 1)) return false;
    }
    const first = firstTaint(id);
    return first == null || first > bound;
  }

  // The owner's own chat chain by its rows alone (no event scan): who may be shown auto-trusted notes.
  function ownerRooted(chatId, depth = 0) {
    if (!chatId || depth > 10) return false;
    const chat = store.getChat(String(chatId));
    if (!chat || (chat.caller || "owner") !== "owner" || chat.job_id || chat.person_id || chat.sim) return false;
    if (isGlobalChat(store, chat.id) || motherInfo(store, chat.id) || (store.foreignLinksForChat || store.linksForChat)?.(chat.id)?.length || store.getKv?.(telegramOriginKey(chat.id))) return false;
    for (const up of [chat.parent_chat_id, chat.side_of, store.getKv?.(`fork-of:${chat.id}`)]) {
      if (up && !ownerRooted(up, depth + 1)) return false;
    }
    return true;
  }

  // The first message after event `after` that someone other than the owner wrote into this one chat, or
  // false. Once found, final; else only the events since the last look are read. How far it looked is kept
  // in kv: from memory alone every restart read a long chat's whole history again on the server's one
  // thread (2.4-3.3 s for each, 2026-12-24).
  function othersAfter(id, after) {
    const known = othersCache.get(id) || store.getKv?.(othersScanKey(id));
    const lastId = store.lastEventId(id);
    // Good for this question when nothing was found up to `scanned`, from the same start or an earlier one,
    // or what was found lies after `after`.
    const good = known && known.after <= after && known.scanned <= lastId;
    if (good && known.hit > after) return known.hit;
    const from = good && !known.hit ? Math.max(after, known.scanned) : after;
    if (from >= lastId) return false;
    const hit = (othersStmt ||= store.db.prepare(OTHERS_SQL)).get(id, from, ...OTHERS_PARAMS)?.id || false;
    const seen = { after, hit, scanned: lastId };
    othersCache.set(id, seen);
    if (hit || lastId - (good ? known.scanned : 0) > OTHERS_KEEP_EVERY) store.setKv?.(othersScanKey(id), seen);
    return hit;
  }
  // A rewound log can give an old id to a new message: look again from the start.
  store.bus?.on?.("events.rewritten", (only) => {
    if (only) {
      othersCache.delete(only);
      return void store.deleteKv?.(othersScanKey(only));
    }
    othersCache.clear();
    for (const key of store.kvWithPrefix?.(othersScanKey("")).keys() || []) store.deleteKv?.(key);
  });

  function wordsOf(eventId) {
    const row = store.db.prepare("SELECT at, json_extract(data, '$.from.kind') kind, json_extract(data, '$.from.name') name FROM events WHERE id = ?").get(eventId);
    const who = WHO_WROTE[row?.kind] ? tr(WHO_WROTE[row.kind]) : tr("شخص دیگری");
    return tr("پیام {who}{name}، {date}", { who, name: row?.name ? ` (${String(row.name).slice(0, 40)})` : "", date: String(row?.at || "").slice(0, 10) });
  }

  // Whose words hold the chat: { words, title } of the chat that has them, or null. The chat, or a
  // chat it was made out of, holds someone else's message or was born from one. His yes covers this
  // chat only, up to that moment: a chat made from it asks for itself, new words close it again.
  function heldWhy(chatId, depth = 0) {
    if (!chatId || depth > 10) return null;
    const chat = store.getChat(String(chatId));
    if (!chat) return null;
    const mark = store.getKv?.(thirdPartyKey(chat.id));
    const yes = depth === 0 ? store.getKv?.(shellYesKey(chat.id)) : null;
    if (yes) {
      if (mark && String(mark.at || "") > yes.at) return { words: tr("پیام یک همکار"), title: chat.title };
      const fresh = othersAfter(chat.id, yes.upto);
      return fresh ? { words: wordsOf(fresh), title: chat.title } : null;
    }
    if (mark) return { words: tr("پیام یک همکار"), title: chat.title };
    const hit = othersAfter(chat.id, 0);
    if (hit) return { words: wordsOf(hit), title: chat.title };
    if (depth === 0 && telegramOrigin(store, chat)) return { words: tr("پیام تلگرام کس دیگری"), title: chat.title };
    const suggestion = suggestionOf(chat.id);
    for (const up of [chat.parent_chat_id, chat.side_of, store.getKv?.(`fork-of:${chat.id}`), suggestion?.from_chat_id]) {
      const found = up ? heldWhy(up, depth + 1) : null;
      if (found) return found;
    }
    return null;
  }

  return {
    isCleanChat: (chatId) => (chatId ? cleanUntil(chatId, Infinity) : false),
    ownerRooted,
    // «بدون پرسیدن» is for the owner's own words only (index.mjs ownerBypass, audit 2026-10-29): a chat
    // that holds a group member's, a colleague's or a peer's message, or was born from one, runs with
    // the guard, the reviewers and the file scope like «بپرس».
    heldOthersWords: (chatId) => Boolean(heldWhy(chatId)),
    // The same in plain Persian, for the question he answers.
    heldReason(chatId) {
      const found = heldWhy(chatId);
      if (!found) return null;
      const own = store.getChat(String(chatId))?.title === found.title;
      return own ? tr("{words} در همین چت است", { words: found.words }) : tr("این چت از چت «{title}» ساخته شده و {words} در آن است", { title: found.title, words: found.words });
    },
    allowShell: (chatId) => store.setKv(shellYesKey(String(chatId)), { upto: store.lastEventId(String(chatId)), at: new Date().toISOString() }),
    // Called by knowledge_write right after it saved `text` as <agent>/<file> in chat `chatId`.
    recordNote(agentId, file, chatId, text) {
      store.setKv(noteKey(agentId, file), { chat: String(chatId), event: store.lastEventId(chatId), sha: sha256(text) });
    },
    // The note was deleted (knowledge_delete / Settings): drop its record so a restored copy waits for review.
    forgetNote(agentId, file) {
      store.deleteKv?.(noteKey(agentId, file));
    },
    // Auto-trusted: the file is exactly what knowledge_write saved, and its chat was clean up to then.
    isTrustedNote(agentId, file, text) {
      const record = store.getKv(noteKey(agentId, file));
      if (!record?.chat || !Number.isFinite(record.event) || record.sha !== sha256(text)) return false;
      return cleanUntil(record.chat, record.event);
    },
  };
}

const noteKey = (agentId, file) => `knote:${agentId}/${file}`;
const sha256 = (text) => crypto.createHash("sha256").update(String(text)).digest("hex");
