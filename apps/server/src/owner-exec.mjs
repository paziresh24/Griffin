import { ownerChat } from "./jobs/owner-jobs.mjs";
import { OPS_CALLER } from "./incidents/opsroom.mjs";

// Which Kubernetes identity kube_exec runs as (2026-10-29, owner: «این نباید باعث بشه نوا نتونه
// مشکلات رو حل کنه … الان هیچ محیط کاری به غیر از نوا ندارم»). The cluster's griffin-exec-guard
// refuses exec into the namespaces whose pods hold a master credential (infisical, the kube proxy,
// the Authentik portal) for the shared "griffin" identity. The owner's own work runs as
// "griffin-owner" instead (platform-gitops platform-rbac, broker kube.mjs asOwner): his untainted
// chats and the chats under them, any chat or job of his on «بدون پرسیدن» (index.mjs), and the ops
// room's emergency work. Everything else — colleague
// and peer chains, jobs, the desk, a chat that read Telegram, the web or another chat — stays
// "griffin", so text from someone else cannot steer the stronger identity.
//
// The flag travels as a Symbol key: JSON (a model's arguments, a peer's tools/call, the broker
// socket body) can never carry it, and any wrapper that clones the arguments through JSON drops it,
// which falls back to the restricted identity. tools.mjs turns it into the explicit asOwner field.
export const OWNER_EXEC = Symbol("griffin.ownerExec");

// Tools whose result is someone else's words. ponytail: a deny-list for this one decision (the
// knowledge allowlist taints on every platform tool, which would leave no chat trusted at all).
export const OUTSIDE_TEXT_TOOLS = Object.freeze([
  "telegram_read", "telegram_media", "telegram_dialogs", "telegram_watch_list", "telegram_ledger",
  "web_fetch", "web_search", "WebFetch", "WebSearch", "browser_open", "browser_snapshot",
  "chrome_tabs", "chrome_snapshot", "chrome_act", "chrome_eval", "chrome_devtools", "chrome_cdp",
  "network_ask", "network_reply", "chat_read", "inbox_list", "feed_read", "team_threads",
]);
// Text other people wrote that comes back from the platform (audit High-4): pod logs, MR/issue
// bodies and files of any GitLab project, database rows, object-store files. They taint an owner
// chat's griffin-owner exec, not the ops room's (reading logs is how the room finds a cause).
export const PLATFORM_TEXT_TOOLS = Object.freeze([
  "kube_logs", "gitlab_file", "gitlab_mr", "gitlab_mr_changes", "gitlab_search", "gitlab_commits",
  "pg_query", "sepidar_query", "s3_get",
]);
const OWNER_TAINT_TOOLS = Object.freeze([...OUTSIDE_TEXT_TOOLS, ...PLATFORM_TEXT_TOOLS]);

// A user event whose `from` is not one of these was written by someone else. "reminder" is this
// chat's own `later` note (app.mjs), written by its agent: it carries nothing the chat had not seen.
const OWN_FROM = Object.freeze(["owner_web", "reminder"]);
// The ops room is fed by the alert intake (from kind "incident"): its own input, not a stranger's.
const OPS_FROM = Object.freeze([...OWN_FROM, "incident"]);

const taintSql = (ids, tools, from) => `
  SELECT 1 FROM events
  WHERE chat_id IN (${ids.map(() => "?").join(", ")}) AND (
    (type = 'tool.started' AND json_extract(data, '$.name') IN (${tools.map(() => "?").join(", ")}))
    OR (type = 'user' AND json_extract(data, '$.from') IS NOT NULL AND COALESCE(json_extract(data, '$.from.kind'), '') NOT IN (${from.map(() => "?").join(", ")})))
  LIMIT 1`;

/** ownerExecTrust(chatId) → true when kube_exec in this chat may run as griffin-owner, decided
 *  at call time (a chat can read Telegram mid-run). */
export function createOwnerExecTrust({ store, ownerRooted }) {
  const stmts = new Map(); // `${ids}|${ops}` -> prepared statement
  // Every chat whose context this one carries: itself, each parent up to the root (an intermediate
  // delegated chat can read outside text too — audit High-4), a side chat's main chat, a fork's source.
  function chainOf(chatId) {
    const ids = [];
    const queue = [String(chatId)];
    while (queue.length && ids.length < 24) {
      const id = queue.shift();
      if (!id || ids.includes(id)) continue;
      ids.push(id);
      const chat = store.getChat?.(id);
      for (const up of [chat?.parent_chat_id, chat?.side_of, store.getKv?.(`fork-of:${id}`)]) if (up) queue.push(String(up));
    }
    return ids;
  }
  const tainted = (ids, tools, from) => {
    const key = `${ids.length}|${tools.length}|${from.length}`;
    if (!stmts.has(key)) stmts.set(key, store.db.prepare(taintSql(ids, tools, from)));
    return Boolean(stmts.get(key).get(...ids, ...tools, ...from));
  };
  return function ownerExecTrust(chatId) {
    if (!chatId) return false;
    const root = store.rootChatId?.(chatId) || chatId;
    const rootChat = store.getChat?.(root);
    if (!rootChat || rootChat.sim) return false;
    const ids = chainOf(chatId);
    if (!ids.includes(String(root))) ids.push(String(root));
    // The ops room's emergency work runs as owner — unless the room (or a chat under it) read
    // someone else's text; the alert intake's own messages do not count (was: always, audit High-4).
    if (rootChat.caller === OPS_CALLER) return !tainted(ids, OUTSIDE_TEXT_TOOLS, OPS_FROM);
    if (!ownerChat(store, chatId, { ownerRooted })) return false;
    return !tainted(ids, OWNER_TAINT_TOOLS, OWN_FROM);
  };
}

/** Wraps kube_exec so each call carries this chat's verdict (the Symbol flag, see above). */
export function markOwnerExec(tools, { chatId, trust }) {
  const tool = tools?.kube_exec;
  if (!tool?.execute) return tools;
  const inner = tool.execute.bind(tool);
  return {
    ...tools,
    kube_exec: {
      ...tool,
      execute: (args, ...rest) => {
        const plain = { ...(args || {}) };
        delete plain.asOwner;
        return inner(trust(chatId) ? { ...plain, [OWNER_EXEC]: true } : plain, ...rest);
      },
    },
  };
}
