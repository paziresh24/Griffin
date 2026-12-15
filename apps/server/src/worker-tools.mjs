// What a worker may call (2026-12-06, phase 4 of the token-efficiency upgrade). An orchestrator's
// worker (peers.mjs run_workers) only reads, searches and analyses: anything that changes something,
// sends something, asks a person, reaches a secret, drives the owner's browser or starts more agents
// stays with the orchestrator, which holds the approvals. It decides by NAME (tools here are named
// <system>_<action>), on top of the guards the tools already carry; a name that is not clearly a read
// is left out. Pure: no I/O.

export const WORKER_NOTE_KEY = "worker:"; // kv worker:<chatId> -> { parent, task, via, model }

// Never, whatever the name ends with: writes, sends, questions, secrets, the owner's browser, his Telegram and
// other chats (people's private words), more agents.
const DENY = /(^|_)(create|delete|upsert|write|send|push|set|update|remove|purge|invite|edit|enable|disable|run|exec|copy|manage|forward|propose|member|ack|assign|commit|login|add|toggle|issue|retry|suggest|plan|tell|notify|upload|type|click|press|select|eval|act|hover|drag|git|fix|build|archive|dismiss|chapter|subtasks|delegate|consult|connect|reply)(_|$)/;
const DENY_WORDS = /secret|infisical|password|token|^browser_|^chrome_|^telegram_|^chat_|^ask_|^owner_|^network_(ask|send|reply|connect)$|^agent_|^peer_|^mcp_|^vcenter_vm_create$|^mikrotik_(api|exec)$/;

// Reads that do not end in a read word, or that the word list would miss.
const EXTRA = new Set([
  "http_check", "dns_lookup", "tls_check", "metrics_query", "pg_query", "sepidar_query", "web_fetch", "web_search",
  "list_agents", "knowledge_list", "tool_output_read", "alerts_active", "incidents_list", "network_agents", "inbox_list",
  "show_media", "visualize", "kube_df", "kube_status", "tunnel_route_status",
]);

// A read word at the end: <system>_get, _list, _read, _search, _query, _status, _logs, _records, …
const READ = /_(get|list|read|search|query|status|logs|records|export|history|show|print|summary|stats|check|lookup|find|inventory|inspect|vms|projects|domains|commits|file|mr|mrs|mr_changes|pipeline|version|ledger|dialogs|df|ping|dashboard|sources|rules|recommendations|top_uris|waf_logs|request_logs|cache_keys|cache_stats|ssl_status|uptime_live|uptime_incidents|edge_ranges|check_nameservers|analytics_query|analytics_summary|page_rules|security_rules|dnssec|reports|customization_specs)$/;

/** Is this tool clearly a read? */
export function isReadOnlyTool(name) {
  const n = String(name ?? "");
  if (!n || DENY_WORDS.test(n)) return false;
  if (EXTRA.has(n)) return true;
  return READ.test(n) && !DENY.test(n);
}

/** The tools a worker keeps, in the object's own order. */
export function readOnlyWorkerTools(tools) {
  return Object.fromEntries(Object.entries(tools || {}).filter(([name]) => isReadOnlyTool(name)));
}

/** Names of the tools left out (for the audit line and tests). */
export const droppedTools = (tools) => Object.keys(tools || {}).filter((name) => !isReadOnlyTool(name)).sort();
