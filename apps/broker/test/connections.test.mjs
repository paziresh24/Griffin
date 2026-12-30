import assert from "node:assert/strict";
import test from "node:test";
import { createConnections, deriveConnections } from "../src/connections.mjs";

const site = {
  clusters: { prod: { api: "https://k8s.prod.example", emergency: { host: "10.0.0.5" } }, edge: { api: "https://k8s.edge.example" } },
  gitlab: { url: "https://gitlab.example.com" },
  ssh: { user: "griffin", keySlug: "ssh__griffin" },
};
const debugHosts = { sandbox: { host: "sandbox", port: 2222, user: "root" }, office: { host: "192.0.2.10", user: "ops", keySlug: "ssh__office" } };
const toolNames = ["kube_status", "kube_logs", "metrics_query", "debug_exec", "ssh_exec", "gitlab_version", "gitlab_file", "infisical_projects", "arvan_reports", "nsin_domains", "connections_list"];

test("connections come from the site config and the vault's item names: one per cluster, host and service", () => {
  const items = [
    { name: "kube__token", source: "openbao" },
    { name: "ssh__griffin", source: "broker" },
    { name: "gitlab__token", source: "infisical" },
    { name: "arvan__api-key", source: "broker" },
    { name: "nsin__api-key", source: "infisical" },
  ];
  const conns = deriveConnections({ site, items, toolNames, debugHosts });
  const byId = Object.fromEntries(conns.map((c) => [c.id, c]));
  assert.deepEqual(Object.keys(byId).sort(), ["arvan", "gitlab", "infisical", "kube:edge", "kube:prod", "nsin", "ssh:hosts", "ssh:office", "ssh:sandbox"]);
  assert.deepEqual(byId["kube:prod"], {
    id: "kube:prod",
    kind: "kubernetes",
    label: "prod",
    target: "https://k8s.prod.example",
    credential: { item: "kube__token", source: "openbao" },
    status: "ready",
    fallback: "emergency SSH 10.0.0.5",
    tools: ["kube_logs", "kube_status", "metrics_query"],
  });
  assert.equal(byId["ssh:office"].status, "missing", "its own key item is not set");
  assert.equal(byId["ssh:office"].target, "ops@192.0.2.10:22");
  assert.equal(byId["ssh:sandbox"].status, "ready", "the sandbox needs no vault item");
  assert.equal(byId.infisical.status, "missing");
  assert.deepEqual(byId.arvan.tools, ["arvan_reports"]);
  assert.deepEqual(byId.gitlab.credential, { item: "gitlab__token", source: "infisical" });
  assert.ok(!JSON.stringify(conns).includes("value"), "no value field anywhere");
});

test("Infisical's own state wins over the item: connected is ready, an auth error is an error", () => {
  const items = [{ name: "infisical__universal-auth", source: "broker" }];
  const ok = deriveConnections({ site: {}, items, toolNames, infisical: { connected: true } });
  assert.equal(ok.find((c) => c.id === "infisical").status, "ready");
  const bad = deriveConnections({ site: {}, items, toolNames, infisical: { connected: false, error: "401 invalid client secret" } });
  const inf = bad.find((c) => c.id === "infisical");
  assert.equal(inf.status, "error");
  assert.match(inf.error, /401/);
});

function connectionsWith(extraTools = {}, kube = null) {
  const items = [{ name: "kube__token" }, { name: "gitlab__token" }, { name: "ssh__griffin" }];
  const tools = {
    gitlab_version: { inputSchema: { type: "object", properties: {} }, execute: async () => ({ version: "17" }) },
    debug_exec: { inputSchema: { required: ["command"] }, execute: async ({ host, command }) => ({ host, command }) },
    ...extraTools,
  };
  return createConnections({ list: async () => deriveConnections({ site, items, toolNames: [...toolNames, ...Object.keys(extraTools)], debugHosts }), kube, tools });
}

test("connection_check proves a connection with a cheap read, and says why when it cannot", async () => {
  const kube = { publicRequest: async (cluster, path) => ({ body: path === "/version" ? { gitVersion: `v1.31-${cluster}` } : null }) };
  const c = connectionsWith({}, kube);
  const k = await c.check("kube:prod");
  assert.equal(k.ok, true);
  assert.match(k.detail, /v1\.31-prod/);
  assert.equal((await c.check("gitlab")).ok, true);
  assert.match((await c.check("gitlab")).detail, /gitlab_version/);
  assert.equal((await c.check("ssh:sandbox")).ok, true);
  const missing = await c.check("ssh:office");
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /ssh__office is not set/);
  await assert.rejects(c.check("nope"), /no connection "nope"/);
  assert.equal(k.checked, true);

  const failing = connectionsWith({}, { publicRequest: async () => { throw new Error("401 Unauthorized"); } });
  const broken = await failing.check("kube:edge");
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /401/);
});

test("the agent tools: list by kind, find by host or tool, and never a credential value", async () => {
  const c = connectionsWith();
  const kube = await c.tools.connections_list.execute({ kind: "kubernetes" });
  assert.deepEqual(kube.connections.map((x) => x.id), ["kube:prod", "kube:edge"]);
  const byHost = await c.tools.connection_find.execute({ query: "prod" });
  assert.equal(byHost.connections[0].id, "kube:prod");
  const byTool = await c.tools.connection_find.execute({ query: "kube_logs" });
  assert.ok(byTool.connections.some((x) => x.id === "kube:edge"));
  const none = await c.tools.connection_find.execute({ query: "elastic" });
  assert.deepEqual(none.connections, []);
  assert.match(none.hint, /ask the owner/);
});

test("a cluster token under another name is read as the clusters' credential, not listed as a service", () => {
  const items = [{ name: "platform__kube-token", source: "openbao" }, { name: "arvan__api-key", source: "broker" }];
  const conns = deriveConnections({ site, items, toolNames, debugHosts, kubeItems: ["platform__kube-token"] });
  const prod = conns.find((c) => c.id === "kube:prod");
  assert.equal(prod.status, "ready");
  assert.deepEqual(prod.credential, { item: "platform__kube-token", source: "openbao" });
  assert.ok(!conns.some((c) => c.id === "platform"), "the cluster token is not a service connection too");
  assert.ok(conns.some((c) => c.id === "arvan"));
});
