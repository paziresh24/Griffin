// Read-only classification for tools (MCP bridge annotations, Codex approvals; drop-in for callers
// that want only clearly-read calls). An orchestrator's worker no longer filters by this list: it
// inherits the asking chat's tools and removes only WORKER_WITHHELD (2026-12-20). Pure: no I/O.

export const WORKER_NOTE_KEY = "worker:"; // kv worker:<chatId> -> { parent, task, via, model }

// A worker inherits the asking chat's tools and file access (the same agent on a cheaper model).
// What stays with the orchestrator: starting more agents
// (a loop/cost fence, not a read fence) and blocking on a person.
export const WORKER_WITHHELD = new Set([
  "ask_agent", "delegate", "subtasks", "consult", "run_workers",
  "ask_owner", "ask_requester", "owner_task", "build_tool",
  "network_ask", "network_reply", "network_connect", "network_send_file", "network_cancel",
  "team_ask", "team_reply",
  "chat_send", "related_chat_send", "forward_to_chat",
]);

// Never, whatever the name ends with: writes, sends, questions, secrets, the owner's browser, his Telegram and
// other chats (people's private words), more agents.
const DENY = /(^|_)(create|delete|upsert|write|send|push|set|update|remove|purge|invite|edit|enable|disable|run|exec|copy|manage|forward|propose|member|ack|assign|commit|login|add|toggle|issue|retry|suggest|plan|tell|notify|upload|type|click|press|select|eval|act|hover|drag|git|fix|build|archive|dismiss|chapter|subtasks|delegate|consult|connect|reply)(_|$)/;
const DENY_WORDS = /secret|infisical|password|token|^browser_|^chrome_|^telegram_|^chat_|^ask_|^owner_|^network_(ask|send|reply|connect)$|^agent_|^peer_|^mcp_|^vcenter_vm_create$|^mikrotik_(api|exec)$/;

// Reads that do not end in a read word, or that the word list would miss.
const EXTRA = new Set([
  // pg_query is not here: the same tool runs write SQL with `write: true` (guard.mjs).
  "http_check", "dns_lookup", "tls_check", "metrics_query", "web_fetch", "web_search",
  "list_agents", "knowledge_list", "tool_output_read", "alerts_active", "incidents_list", "network_agents", "inbox_list",
  "show_media", "visualize", "kube_df", "kube_status", "tunnel_route_status",
  // ssh_exec logs in as the read-only user griffin (no sudo, writes nothing); its name ends in
  // _exec only because it runs a command. A worker that reads a server (a hostname, a log) must
  // have it like any other read tool (2026-12-20: run_workers t1 was blocked asking for it).
  "ssh_exec",
]);

// A read word at the end: <system>_get, _list, _read, _search, _query, _status, _logs, _records, …
const READ = /_(get|list|read|search|query|status|logs|records|export|history|show|print|summary|stats|check|lookup|find|inventory|inspect|vms|projects|domains|commits|file|mr|mrs|mr_changes|pipeline|version|ledger|dialogs|df|ping|dashboard|sources|rules|recommendations|top_uris|waf_logs|request_logs|cache_keys|cache_stats|ssl_status|uptime_live|uptime_incidents|edge_ranges|check_nameservers|analytics_query|analytics_summary|page_rules|security_rules|dnssec|reports|customization_specs)$/;

// Reads only while their write switch is off: a worker gets them with the switch forced off
// (readOnlyWorkerTools); everywhere else they are NOT read-only (MCP readOnlyHint, Codex approval).
const READ_UNLESS_WRITE = new Map([["pg_query", "write"]]);

/** Is this tool clearly a read? */
export function isReadOnlyTool(name) {
  const n = String(name ?? "");
  if (!n || DENY_WORDS.test(n) || READ_UNLESS_WRITE.has(n)) return false;
  if (EXTRA.has(n)) return true;
  return READ.test(n) && !DENY.test(n);
}

/**
 * The one read-only answer every engine path uses (MCP bridge annotations, Codex approvals, workers): a
 * definition's own explicit `readOnly` / MCP `annotations.readOnlyHint` wins; otherwise this catalog.
 * Never guessed from a name suffix elsewhere (pg_query ends in _query but takes `write: true`).
 */
export function toolReadOnly(name, def = null) {
  if (def && typeof def.readOnly === "boolean") return def.readOnly;
  if (def && typeof def.annotations?.readOnlyHint === "boolean") return def.annotations.readOnlyHint;
  return isReadOnlyTool(name);
}

/** The tools a worker keeps, in the object's own order. */
export function readOnlyWorkerTools(tools) {
  return Object.fromEntries(Object.entries(tools || {}).flatMap(([name, def]) => {
    if (isReadOnlyTool(name)) return [[name, def]];
    const flag = READ_UNLESS_WRITE.get(name);
    if (!flag || typeof def?.execute !== "function") return [];
    return [[name, { ...def, readOnly: true, execute: (args = {}, ...rest) => def.execute({ ...(args || {}), [flag]: false }, ...rest) }]];
  }));
}

/** Names of the tools left out (for the audit line and tests). */
export const droppedTools = (tools) => Object.keys(tools || {}).filter((name) => !(name in readOnlyWorkerTools({ [name]: tools[name] }))).sort();
