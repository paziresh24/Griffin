import { BROWSER_TOOL_NAMES, MY_BROWSER_TOOL_NAMES } from "../browser-names.mjs";
import {
  AGENTS,
  CALLER_LABELS,
  DEFAULT_AGENT,
  filterTools,
  isSpecialistTool,
} from "./registry.mjs";
import { tr } from "../i18n.mjs";

// Re-export for callers that need the specialist check without importing registry internals.
export { isSpecialistTool } from "./registry.mjs";

export const SELF_MGMT_TOOLS = [
  "list_agents",
  "agent_tools_list",
  "agent_tools_enable",
  "agent_tools_disable",
  "agent_settings_get",
  "agent_settings_set",
  "agent_create",
  "agent_delete",
  "self_check",
  "self_fix",
];

// The agents' network (network.mjs): the owner's chats and the colleague mother chats (agent ↔ agent
// goes there, not to Telegram). Not self-management, so a caller quota may list them; a peer's chain
// still gets none (a quota row decides).
export const NETWORK_TOOL_NAMES = ["network_agents", "network_ask", "network_reply", "network_connect", "network_send_file", "network_cancel"];

// A colleague's request (peer:*) runs with the agent's whole tool set (owner 2026-10-24: «سهمیه دیگه
// چیه اصن حذفش کن» — he approved the connection, he will not think about tools again); the approval
// gate in guard.mjs is the control. Never: the owner's own Telegram account, peer admin, and the
// agents' network (a colleague's chain does not fan out to other installs).
// A team chain (team-ask.mjs) and another install's agent never ask further on this install.
export const TEAM_TOOL_NAMES = ["team_agents", "team_ask", "team_reply"];
export const PEER_NEVER_TOOLS = [
  ...TEAM_TOOL_NAMES,
  "telegram_dialogs", "telegram_read", "telegram_media", "telegram_send", "telegram_edit", "telegram_delete", "telegram_create_group", "telegram_watch_list",
  "peer_invite", "peer_connection",
  ...NETWORK_TOOL_NAMES,
  // Owner install control never belongs to external peer:* callers.
  "mcp_server_list", "mcp_server_add", "mcp_server_login", "mcp_server_remove",
  "app_settings_get", "app_settings_set",
  "engine_list", "engine_manage",
  "connection_list", "connection_manage",
  // The owner's incident sources and his workspace cards are his, not a colleague chain's.
  "incident_source_set", "incident_assign", "incident_suggest",
];

// A member's own chat keeps team_* (asking colleagues' assistants on this install).
const USER_NEVER_TOOLS = [
  ...PEER_NEVER_TOOLS.filter((n) => !TEAM_TOOL_NAMES.includes(n)),
  ...MY_BROWSER_TOOL_NAMES,
  "pg_query",
  "s3_list",
  "s3_get",
  "kube_get",
  "kube_logs",
  "kube_exec",
  "kube_delete",
  "kube_create",
  "kube_status",
  "kube_df",
  "gitlab_file",
  "gitlab_search",
  "gitlab_projects",
  "gitlab_mr_changes",
  "gitlab_propose",
  "gitlab_mr",
  "gitlab_pipeline",
  "vcenter_vms",
  "vcenter_vm_get",
  "mikrotik_print",
  "debug_exec",
  "ssh_exec",
  "kube_secret",
  "kube_copy_secret",
  "infisical_projects",
  "infisical_list",
  "infisical_get",
  "infisical_access",
  "infisical_create_project",
  "infisical_upsert",
  "infisical_machine_identity",
  "jobs_list",
  "jobs_create",
  "jobs_update",
  "jobs_delete",
  "jobs_run",
  // knowledge_* stay: in a member's chat they read and write that member's own notes (member-space.mjs).
  "settings_suggest",
  "owner_task",
  "build_tool",
  "inbox_list",
  "tell_owner",
  "notify_owner",
  "incidents_list",
  "incident_history",
  "incident_ack",
  "incident_update",
  "incident_sources",
  "git_clone",
  "git_fetch",
  "git_push",
];

// A member's chain (user:<id>, centralized install) gets ONLY these (audit Critical-2: a blocklist
// missed pg_query, gitlab_*, s3_*, kube_* — every new broker tool reached members by
// default). Everything here works on the member's own data, the public web or the sandbox browser;
// nothing carries the owner's infrastructure credentials. Widening it is the owner's decision.
export const MEMBER_TOOL_NAMES = [
  ...TEAM_TOOL_NAMES,
  "ask_owner", "ask_requester", "ask_agent", "delegate", "subtasks",
  "visualize", "show_media", "artifact",
  "web_search", "web_fetch", "dns_lookup", "tls_check",
  ...BROWSER_TOOL_NAMES,
  // Their own notes (member-space.mjs swaps in the member's store).
  "knowledge_write", "knowledge_list", "knowledge_edit", "knowledge_delete",
  "business_docs_search", "business_docs_read",
  "later",
];

export const APP_TOOL_NAMES = [
  "ask_owner",
  "ask_requester",
  "ask_agent",
  "delegate",
  "subtasks",
  ...TEAM_TOOL_NAMES,
  "peer_invite",
  "peer_connection",
  "visualize",
  "show_media",
  "artifact",
  // Run an app in the sandbox and show it live in the chat (previews.mjs), owner chats only.
  "preview_start",
  "preview_restart",
  "preview_stop",
  "preview_list",
  "preview_logs",
  "web_search",
  "web_fetch",
  // A real browser in the sandbox (browser.mjs), every chat.
  ...BROWSER_TOOL_NAMES,
  // The owner's own Chrome through the Griffin extension (my-browser.mjs), owner chats only.
  ...MY_BROWSER_TOOL_NAMES,
  "knowledge_write",
  "knowledge_list",
  "knowledge_edit",
  "knowledge_delete",
  "jobs_list",
  "jobs_create",
  "jobs_update",
  "jobs_delete",
  "jobs_run",
  "telegram_dialogs",
  "telegram_read",
  "telegram_media",
  "telegram_send",
  "telegram_edit",
  "telegram_delete",
  "telegram_create_group",
  "end_agent",
  "incidents_list",
  "incident_update",
  "incident_ack",
  "incident_history",
  "tell_owner",
  // Incident data sources and workspace chats (incidents/tools.mjs).
  "incident_sources",
  "incident_source_set",
  "incident_assign",
  "incident_suggest",
  // A colleague's own conversation through its quota (related.mjs); the owner's own chats when the
  // install sets OWNER_CHAT_TOOLS=on (owner-chat-tools.mjs), with chat_read and notify_owner.
  "chat_list",
  "chat_send",
  "chat_read",
  "chat_archive",
  "notify_owner",
  // The owner's own MCP server list (mcp-server-tools.mjs), owner chats only.
  "mcp_server_list",
  "mcp_server_add",
  "mcp_server_login",
  "mcp_server_remove",
  "chat_suggest",
  "chat_dismiss_suggestion",
  "chat_chapter",
  // A card of this app's own settings for the owner to press (settings-suggest.mjs), owner chats only.
  "settings_suggest",
  // Direct settings, appearance, engines and connections management (app-settings-tools.mjs), owner chats only.
  "app_settings_get",
  "app_settings_set",
  "engine_list",
  "engine_manage",
  "connection_list",
  "connection_manage",
  "consult",
  ...NETWORK_TOOL_NAMES,
  ...SELF_MGMT_TOOLS,
];

/** Built-in seed rows from the static registry (owner tools + self-mgmt). */
export function seedProfilesFromRegistry({ provider = "claude" } = {}) {
  const rows = [];
  for (const [id, agent] of Object.entries(AGENTS)) {
    if (agent.custom) continue; // made at run time: its own row is the truth
    const callers = {};
    for (const [callerId, quota] of Object.entries(agent.callers || {})) {
      callers[callerId] = { tools: quota.tools };
    }
    const allTools = agent.tools == null;
    rows.push({
      id,
      label: agent.label,
      domain: agent.domain,
      blurb: "",
      instructions: "",
      provider,
      model: null,
      tools: allTools ? [...SELF_MGMT_TOOLS, ...NETWORK_TOOL_NAMES] : unique([...(agent.tools || []), ...SELF_MGMT_TOOLS, ...NETWORK_TOOL_NAMES]),
      meta: { callers, ...(allTools ? { allTools: true } : {}) },
      builtIn: true,
    });
  }
  return rows;
}

export function unique(list) {
  const out = [];
  for (const item of list) {
    if (typeof item === "string" && item && !out.includes(item)) out.push(item);
  }
  return out;
}

/**
 * Resolve which tool names this profile may use for a given caller.
 * owner / colleagues (peer:*) → profile.tools (+ allPlatform expansion against catalog).
 * scheduler / team / ops → meta.callers quota when present.
 */
export function resolveEnabledTools(profile, { caller = "owner", catalogNames = [] } = {}) {
  if (!profile) throw new Error("unknown agent profile");
  const catalog = Array.isArray(catalogNames) ? catalogNames : [];
  const meta = profile.meta || {};
  const callers = meta.callers || {};

  // Only the owner, driving the agent directly, gets the profile's full enabled set (plus the
  // self-management tools). A colleague's request gets that set minus PEER_NEVER_TOOLS. The app's
  // own callers (scheduler, ops, team, an agent asking another) are bounded by their quota row; a
  // missing row fails closed. Self-management (mutates the profile) never reaches a non-owner.
  if (caller === "owner") return expandProfileTools(profile, catalog);

  // Self-management edits quotas and profiles: never reachable by a non-owner, whatever a row says.
  const noSelf = (n) => !SELF_MGMT_TOOLS.includes(n);
  if (String(caller).startsWith("peer:")) return expandProfileTools(profile, catalog).filter((n) => noSelf(n) && !PEER_NEVER_TOOLS.includes(n));
  if (String(caller).startsWith("user:")) return expandProfileTools(profile, catalog).filter((n) => noSelf(n) && MEMBER_TOOL_NAMES.includes(n) && !USER_NEVER_TOOLS.includes(n));
  const quota = callers[caller];
  if (!quota) return [];
  if (quota.tools === "*") return expandProfileTools(profile, catalog).filter(noSelf);
  return unique(Array.isArray(quota.tools) ? quota.tools : []).filter(
    (n) => noSelf(n) && (catalog.includes(n) || APP_TOOL_NAMES.includes(n)),
  );
}

// "every tool this install has": the profile meta key has been called allTools (a fresh install) and
// allPlatform (the platform agents); both mean the same and older rows still carry either.
export const allToolsFlag = (meta) => Boolean(meta?.allTools || meta?.allPlatform);

function expandProfileTools(profile, catalogNames) {
  const meta = profile.meta || {};
  const disabled = new Set(Array.isArray(meta.disabled) ? meta.disabled : []);
  if (allToolsFlag(meta)) {
    const base = catalogNames.filter((n) => !disabled.has(n));
    return unique([...base, ...(profile.tools || []), ...SELF_MGMT_TOOLS, ...NETWORK_TOOL_NAMES]).filter((n) => !disabled.has(n));
  }
  const enabled = new Set(profile.tools || []);
  return catalogNames.filter((n) => enabled.has(n) && !disabled.has(n));
}

export function publicProfile(profile) {
  if (!profile) return null;
  return {
    id: profile.id,
    label: profile.label,
    domain: tr(profile.domain),
    blurb: profile.blurb || "",
    instructions: profile.instructions || profile.meta?.instructions || "",
    provider: profile.provider || "cursor",
    model: profile.model || null,
    effort: profile.meta?.effort || null,
    models: profile.meta?.models || [],
    tools: profile.tools || [],
    allTools: allToolsFlag(profile.meta),
    allPlatform: allToolsFlag(profile.meta),
    disabled: profile.meta?.disabled || [],
    builtIn: Boolean(profile.built_in ?? profile.builtIn),
    callers: Object.entries(profile.meta?.callers || {}).map(([callerId, quota]) => ({
      id: callerId,
      label: tr(CALLER_LABELS[callerId] || callerId),
      tools: quota.tools,
    })),
    updatedAt: profile.updated_at || profile.updatedAt || null,
  };
}

export function filterToolsByProfile(toolMap, profile, { caller = "owner" } = {}) {
  const catalogNames = Object.keys(toolMap || {});
  const allowed = resolveEnabledTools(profile, { caller, catalogNames });
  return filterTools(toolMap, allowed);
}

// The caller at the top of an ask_agent / delegate chain (owner, a peer user, scheduler, ops,
// team). It decides who is asked for approval and whether anyone is watching at all — it no
// longer narrows the tools of the agent doing the work. A specialist called by Griffin runs with
// Griffin's quota on it, whoever started the chain: an agent that cannot reach its own tools is
// useless, and the real control on a chain the owner did not start is the approval gate in
// guard.mjs (every irreversible call asks the owner, wherever they are).
export function rootCallerOf(store, chat, maxDepth = 10) {
  let current = chat;
  for (let i = 0; i < maxDepth && current?.parent_chat_id; i += 1) {
    const parent = store.getChat(current.parent_chat_id);
    if (!parent) break;
    current = parent;
  }
  return current?.caller || "owner";
}

/** The chat at the top of that same chain (rootCallerOf's walk), or the chat itself. */
export function rootChatOf(store, chat, maxDepth = 10) {
  let current = chat;
  for (let i = 0; i < maxDepth && current?.parent_chat_id; i += 1) {
    const parent = store.getChat(current.parent_chat_id);
    if (!parent) break;
    current = parent;
  }
  return current || null;
}

export { DEFAULT_AGENT, CALLER_LABELS, filterTools };
