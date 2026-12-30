import assert from "node:assert/strict";
import test from "node:test";
import { createConnections, deriveServices, SSH_KEY_ITEM } from "../src/connections.mjs";

const site = {
  clusters: { prod: { api: "https://k8s.prod.example" }, edge: { api: "https://k8s.edge.example" } },
  gitlab: { url: "https://gitlab.example.com" },
};
const debugHosts = { sandbox: { host: "sandbox", port: 2222, user: "root" } };
const toolNames = ["kube_status", "kube_logs", "metrics_query", "debug_exec", "gitlab_version", "gitlab_file", "git_clone", "infisical_projects", "arvan_domains", "arvan_reports", "nsin_domains", "dns_lookup", "acme_query", "connections_list"];

test("each service is one entry: its tools, the vault items it reads (names only) and whether it is ready", () => {
  const items = [
    { name: "kube__token", source: "openbao" },
    { name: "gitlab__token", source: "infisical" },
    { name: "arvan__api-key", source: "broker" },
  ];
  const services = deriveServices({ site, items, toolNames, debugHosts });
  const byId = Object.fromEntries(services.map((s) => [s.id, s]));
  assert.equal(byId.kubernetes.status, "ready");
  assert.deepEqual(byId.kubernetes.tools, ["kube_logs", "kube_status", "metrics_query"]);
  assert.deepEqual(byId.kubernetes.targets, ["prod https://k8s.prod.example", "edge https://k8s.edge.example"]);
  assert.deepEqual(byId.gitlab.tools, ["git_clone", "gitlab_file", "gitlab_version"], "clone/fetch/push belong to GitLab");
  assert.deepEqual(byId.gitlab.secrets, [{ item: "gitlab__token", source: "infisical" }, { item: "gitlab__write-token", source: null, optional: true }]);
  assert.equal(byId.gitlab.status, "ready", "an optional item never makes it missing");
  assert.equal(byId.arvan.status, "ready");
  assert.equal(byId.nsin.status, "missing", "its tools are there, its key is not");
  assert.equal(byId.infisical.status, "missing");
  assert.equal(byId.shell.status, "ready", "the sandbox needs no vault item");
  assert.equal(byId.network.status, "ready");
  assert.equal(byId.grafana.status, "unconfigured", "no grafana tool registered: nothing on this site for it");
  assert.deepEqual(byId.other.tools, ["acme_query"], "a tool no service claims is still listed");
  assert.ok(!services.some((s) => s.tools.includes("connections_list")));
  assert.ok(!JSON.stringify(services).includes("value"), "no value field anywhere");
});

test("an install's own names for the cluster token and SSH key, and its own services", () => {
  const items = [{ name: "platform__kube-token", source: "openbao" }, { name: "ssh__griffin", source: "broker" }, { name: "acme__dsn", source: "broker" }];
  const extra = [{ id: "acme", name: "Acme DB", prefixes: ["acme_"], secrets: [{ item: "acme__dsn" }], probe: null }];
  const services = deriveServices({ site, items, toolNames: [...toolNames, "ssh_exec"], debugHosts, kubeItem: "platform__kube-token", sshItem: "ssh__griffin", extra });
  const byId = Object.fromEntries(services.map((s) => [s.id, s]));
  assert.equal(byId.kubernetes.status, "ready");
  assert.deepEqual(byId.kubernetes.secrets, [{ item: "platform__kube-token", source: "openbao" }]);
  assert.deepEqual(byId.ssh.secrets, [{ item: "ssh__griffin", source: "broker" }]);
  assert.equal(byId.acme.status, "ready");
  assert.ok(!byId.other, "acme_query is the install's own service now");
  assert.equal(deriveServices({ site, items: [], toolNames: ["ssh_exec"] }).find((s) => s.id === "ssh").secrets[0].item, SSH_KEY_ITEM);
});

test("a vault that cannot list its keys makes a keyed service an error, not missing", () => {
  const svc = (listError) => deriveServices({ site: {}, items: [], toolNames: ["arvan_domains", "dns_lookup"], listError }).find((s) => s.id === "arvan");
  assert.equal(svc(null).status, "missing");
  const failed = svc("http_403");
  assert.equal(failed.status, "error");
  assert.match(failed.error, /http_403/);
  assert.equal(deriveServices({ site: {}, items: [], toolNames: ["dns_lookup"], listError: "x" }).find((s) => s.id === "network").status, "ready", "a keyless service is not touched");
});

test("Infisical's own login state wins over its item: an auth error is an error", () => {
  const items = [{ name: "infisical__universal-auth", source: "broker" }];
  const bad = deriveServices({ site: {}, items, toolNames, infisical: { connected: false, error: "401 invalid client secret" } });
  const inf = bad.find((s) => s.id === "infisical");
  assert.equal(inf.status, "error");
  assert.match(inf.error, /401/);
  assert.equal(deriveServices({ site: {}, items, toolNames, infisical: { connected: true } }).find((s) => s.id === "infisical").status, "ready");
});

function connectionsWith({ tools = {}, kube = null, items = [{ name: "kube__token" }, { name: "gitlab__token" }, { name: "arvan__api-key" }] } = {}) {
  const all = {
    gitlab_version: { execute: async () => ({ version: "17" }) },
    arvan_domains: { execute: async () => ({ domains: [] }) },
    debug_exec: { execute: async ({ command }) => ({ command }) },
    ...tools,
  };
  return createConnections({ list: async () => deriveServices({ site, items, toolNames, debugHosts }), kube, tools: all, site });
}

test("connection_check runs the service's own read-only call, and says why when it cannot", async () => {
  const kube = { publicRequest: async (cluster) => ({ body: { gitVersion: `v1.31-${cluster}` } }) };
  const c = connectionsWith({ kube });
  const k = await c.check("kubernetes");
  assert.equal(k.ok, true);
  assert.equal(k.checked, true);
  assert.match(k.detail, /prod v1\.31-prod, edge v1\.31-edge/);
  assert.match((await c.check("gitlab")).detail, /gitlab_version answered/);
  assert.match((await c.check("arvan")).detail, /arvan_domains answered/, "Arvan is really called, not only «its key is set»");
  assert.equal((await c.check("shell")).ok, true);
  const missing = await c.check("nsin");
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /nsin__api-key is not set/);
  const net = await c.check("network");
  assert.equal(net.checked, false, "no read-only call: not shown as verified");
  await assert.rejects(c.check("nope"), /no service "nope"/);

  const failing = connectionsWith({ kube: { publicRequest: async () => { throw new Error("401 Unauthorized"); } } });
  const broken = await failing.check("kubernetes");
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /401/);
});

test("the agent tools: list, find by host or tool, and never a credential value", async () => {
  const c = connectionsWith();
  const all = await c.tools.connections_list.execute({});
  assert.ok(all.services.some((s) => s.id === "gitlab"));
  assert.equal((await c.tools.connection_find.execute({ query: "prod" })).services[0].id, "kubernetes");
  assert.equal((await c.tools.connection_find.execute({ query: "arvan" })).services[0].id, "arvan");
  assert.ok((await c.tools.connection_find.execute({ query: "kube_logs" })).services.some((s) => s.id === "kubernetes"));
  const none = await c.tools.connection_find.execute({ query: "elastic" });
  assert.deepEqual(none.services, []);
  assert.match(none.hint, /ask the owner/);
});
