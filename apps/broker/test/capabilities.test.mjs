import assert from "node:assert/strict";
import test from "node:test";
import { brokerCapabilities } from "../src/capabilities.mjs";
import { createBrokerServer } from "../src/server.mjs";

const stubTools = (...names) => Object.fromEntries(names.map((n) => [n, { execute: async () => ({}) }]));

test("brokerCapabilities clearly distinguishes BROKER_TOOLS restriction from missing secrets", async () => {
  const res = await brokerCapabilities({
    tools: stubTools("debug_exec"),
    brokerTools: "debug_exec",
    vault: { list: async () => ({ backend: "broker", items: [] }) },
  });
  assert.equal(res.restricted, true);
  const byId = Object.fromEntries(res.capabilities.map((c) => [c.id, c]));
  assert.equal(byId.sandbox.status, "ready");
  assert.equal(byId.gitlab.status, "disabled");
  assert.match(byId.gitlab.summary, /BROKER_TOOLS/);
  assert.equal(byId.kube.status, "disabled");
  assert.equal(byId.infisical.status, "disabled");
});

test("brokerCapabilities reports missing secrets when tools are exposed without keys", async () => {
  const res = await brokerCapabilities({
    tools: stubTools("debug_exec", "infisical_list", "gitlab_version", "kube_status", "dns_lookup"),
    vault: { list: async () => ({ backend: "broker", items: [] }) },
  });
  const byId = Object.fromEntries(res.capabilities.map((c) => [c.id, c]));
  assert.equal(byId.sandbox.status, "ready");
  assert.equal(byId.network.status, "ready");
  assert.equal(byId.infisical.status, "missing_secret");
  assert.equal(byId.gitlab.status, "missing_secret");
  assert.equal(byId.gitlab.secret, "gitlab__token");
  assert.equal(byId.kube.status, "missing_secret");
  assert.equal(byId.kube.secret, "kube__token");
});

test("brokerCapabilities marks Infisical-resolved capabilities as ready with source attribution", async () => {
  const res = await brokerCapabilities({
    tools: stubTools("debug_exec", "infisical_list", "gitlab_version", "kube_status", "dns_lookup"),
    vault: {
      list: async () => ({
        backend: "broker",
        infisical: { connected: true, projectName: "my-project", resolvedCount: 2, error: null },
        items: [
          { name: "infisical__universal-auth", source: "broker" },
          { name: "gitlab__token", source: "infisical", infisicalKey: "GITLAB_TOKEN" },
          { name: "kube__token", source: "infisical", infisicalKey: "KUBE_TOKEN" },
        ],
      }),
    },
  });
  const byId = Object.fromEntries(res.capabilities.map((c) => [c.id, c]));
  assert.equal(byId.infisical.status, "ready");
  assert.match(byId.infisical.summary, /my-project/);
  assert.equal(byId.gitlab.status, "ready");
  assert.match(byId.gitlab.summary, /GITLAB_TOKEN/);
  assert.equal(byId.kube.status, "ready");
  assert.match(byId.kube.summary, /KUBE_TOKEN/);
});

test("broker server explains when a tool is disabled by BROKER_TOOLS instead of saying unknown tool", async () => {
  const server = createBrokerServer({
    tools: stubTools("debug_exec"),
    brokerTools: "debug_exec",
    allToolNames: new Set(["debug_exec", "gitlab_projects"]),
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const disabled = await fetch(`http://127.0.0.1:${port}/tools/gitlab_projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) => r.json());
    assert.equal(disabled.ok, false);
    assert.match(disabled.error, /disabled by BROKER_TOOLS/);
    assert.match(disabled.error, /debug_exec/);

    const unknown = await fetch(`http://127.0.0.1:${port}/tools/does_not_exist`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) => r.json());
    assert.equal(unknown.ok, false);
    assert.match(unknown.error, /unknown tool does_not_exist/);
  } finally {
    server.close();
  }
});
