import test from "node:test";
import assert from "node:assert/strict";
import { isReadOnlyTool, readOnlyWorkerTools, droppedTools, toolReadOnly } from "../src/worker-tools.mjs";

const READS = [
  "kube_get", "kube_logs", "kube_status", "kube_df", "gitlab_file", "gitlab_search", "gitlab_mr_changes", "gitlab_commits", "gitlab_pipeline",
  "grafana_query", "grafana_dashboard", "grafana_panel_query", "metrics_query", "s3_list", "s3_get", "http_check", "dns_lookup",
  "tls_check", "repo_read", "repo_search", "repo_list", "arvan_dns_records", "arvan_reports", "nsin_dns_records", "nsin_analytics_query",
  "mikrotik_print", "mikrotik_ping", "jobs_list", "knowledge_list", "web_fetch", "web_search", "alerts_active", "incidents_list", "list_agents",
  "tool_output_read", "vcenter_vms", "ssh_status", "ssh_exec",
];
const WRITES = [
  "kube_create", "kube_delete", "kube_exec", "kube_copy_secret", "kube_secret", "gitlab_propose", "gitlab_project_member", "repo_write", "repo_edit",
  "repo_git", "repo_push", "git_push", "git_clone", "telegram_send", "telegram_read", "telegram_dialogs", "chat_read", "chat_send", "chat_list",
  "ask_owner", "ask_requester", "ask_agent", "owner_task", "delegate", "subtasks", "run_workers", "consult", "jobs_create", "jobs_run",
  "arvan_dns_create", "arvan_cache_purge", "nsin_cache_purge", "nsin_dns_update", "mikrotik_exec", "mikrotik_api", "mikrotik_set_enabled",
  "infisical_get", "infisical_list", "infisical_upsert", "browser_open", "browser_click", "chrome_eval", "chrome_snapshot", "debug_exec",
  "knowledge_write", "knowledge_edit", "agent_settings_set", "peer_invite", "notify_owner", "tell_owner", "build_tool", "self_fix", "engine_manage",
  "mcp_server_add", "network_ask", "network_send_file", "vcenter_vm_create",
];

test("clear reads are kept", () => {
  for (const name of READS) assert.equal(isReadOnlyTool(name), true, name);
});

test("writes, sends, questions, secrets, the owner's browser, his Telegram and other chats are never kept", () => {
  for (const name of WRITES) assert.equal(isReadOnlyTool(name), false, name);
});

test("an unknown or empty name is left out", () => {
  for (const name of ["", null, undefined, "frobnicate", "do_thing", "x"]) assert.equal(isReadOnlyTool(name), false, String(name));
});

test("readOnlyWorkerTools keeps definitions and order, droppedTools lists the rest sorted", () => {
  const tools = { kube_delete: { id: 1 }, kube_get: { id: 2 }, repo_read: { id: 3 }, delegate: { id: 4 }, ask_owner: { id: 5 } };
  const kept = readOnlyWorkerTools(tools);
  assert.deepEqual(Object.keys(kept), ["kube_get", "repo_read"]);
  assert.equal(kept.kube_get, tools.kube_get);
  assert.deepEqual(droppedTools(tools), ["ask_owner", "delegate", "kube_delete"]);
  assert.deepEqual(readOnlyWorkerTools(null), {});
});

test("a worker has no tool that could start more agents or move a person", () => {
  const kept = Object.keys(readOnlyWorkerTools(Object.fromEntries([...READS, ...WRITES].map((n) => [n, {}]))));
  for (const forbidden of ["delegate", "run_workers", "ask_agent", "ask_owner", "subtasks", "consult", "telegram_send", "chat_send", "owner_task"]) {
    assert.ok(!kept.includes(forbidden), forbidden);
  }
  assert.equal(kept.length, READS.length);
});

test("pg_query is not read-only anywhere but a worker, which gets it with write forced off", async () => {
  assert.equal(isReadOnlyTool("pg_query"), false);
  assert.equal(toolReadOnly("pg_query", { execute() {} }), false);
  assert.equal(toolReadOnly("kube_get"), true);
  assert.equal(toolReadOnly("frobnicate", { annotations: { readOnlyHint: true } }), true, "explicit catalog metadata wins");
  assert.equal(toolReadOnly("kube_get", { readOnly: false }), false);
  let seen = null;
  const kept = readOnlyWorkerTools({ pg_query: { execute: (args) => (seen = args) } });
  assert.equal(kept.pg_query.readOnly, true);
  await kept.pg_query.execute({ sql: "delete from x", write: true });
  assert.equal(seen.write, false);
  assert.deepEqual(droppedTools({ pg_query: { execute() {} }, kube_delete: {} }), ["kube_delete"]);
});

// 2026-12-20: a worker inherits the asking chat's tools; only starting more agents or waiting on a
// person stays with the orchestrator.
test("workers keep every inherited tool except starting agents or asking a person", async () => {
  const { WORKER_WITHHELD } = await import("../src/worker-tools.mjs");
  for (const n of ["ask_agent", "delegate", "subtasks", "consult", "run_workers", "ask_owner", "ask_requester", "owner_task", "build_tool", "network_ask", "team_ask", "chat_send"]) {
    assert.ok(WORKER_WITHHELD.has(n), n);
  }
  for (const n of ["ssh_exec", "debug_exec", "kube_get", "kube_exec", "repo_write", "gitlab_propose", "web_search", "infisical_get", "telegram_send"]) {
    assert.ok(!WORKER_WITHHELD.has(n), n);
  }
});
