import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createSecretStore } from "../src/secretbox.mjs";
import { createVault } from "../src/vault.mjs";

function mockInfisicalFetch({ workspaces, secrets, loginStatus = 200 }) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || "GET" });
    if (u.endsWith("/api/v1/auth/universal-auth/login")) {
      if (loginStatus !== 200) {
        return new Response(JSON.stringify({ message: "bad credentials" }), { status: loginStatus });
      }
      return new Response(JSON.stringify({ accessToken: "tok-123", expiresIn: 3600 }), { status: 200 });
    }
    if (u.endsWith("/api/v1/workspace")) {
      return new Response(JSON.stringify({ workspaces }), { status: 200 });
    }
    if (u.includes("/api/v3/secrets/raw")) {
      return new Response(JSON.stringify({ secrets }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, calls };
}

test("vault resolves aliased tool secrets automatically from a single-project Infisical identity", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "griffin-inf-vault-"));
  const local = createSecretStore({ dataDir: dir });
  local.set("infisical__universal-auth", JSON.stringify({
    host: "https://secrets.example.test",
    clientId: "cid-1",
    clientSecret: "csec-1",
  }));

  const { fetchImpl, calls } = mockInfisicalFetch({
    workspaces: [{ id: "11111111-1111-1111-1111-111111111111", name: "colleague-proj" }],
    secrets: [
      { secretKey: "GITLAB_TOKEN", secretValue: "glpat-secret-1" },
      { secretKey: "KUBE_TOKEN", secretValue: "kube-secret-2" },
    ],
  });

  const vault = createVault({ local, fetchImpl });

  // Aliases resolve transparently without exposing values in list().
  assert.equal(await vault.item("gitlab__token"), "glpat-secret-1");
  assert.equal(await vault.item("kube__token"), "kube-secret-2");

  const listed = await vault.list();
  assert.equal(listed.backend, "broker");
  assert.equal(listed.infisical.connected, true);
  assert.equal(listed.infisical.projectName, "colleague-proj");
  assert.equal(listed.infisical.resolvedCount, 2);
  const gl = listed.items.find((i) => i.name === "gitlab__token");
  assert.equal(gl.source, "infisical");
  assert.equal(gl.infisicalKey, "GITLAB_TOKEN");
  assert.equal("value" in gl, false);

  // Cached: login + workspace + secrets fetched only once across multiple reads.
  assert.equal(calls.filter((c) => c.url.includes("/secrets/raw")).length, 1);

  // Local override takes precedence over Infisical and clears the cache.
  await vault.put("gitlab__token", "local-override");
  assert.equal(await vault.item("gitlab__token"), "local-override");
  const listedAfter = await vault.list();
  assert.equal(listedAfter.items.find((i) => i.name === "gitlab__token").source, "broker");
});

test("vault refuses to guess when Infisical identity sees multiple projects without projectId", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "griffin-inf-multi-"));
  const local = createSecretStore({ dataDir: dir });
  local.set("infisical__universal-auth", JSON.stringify({
    host: "https://secrets.example.test",
    clientId: "cid-2",
    clientSecret: "csec-2",
  }));

  const { fetchImpl } = mockInfisicalFetch({
    workspaces: [
      { id: "11111111-1111-1111-1111-111111111111", name: "proj-a" },
      { id: "22222222-2222-2222-2222-222222222222", name: "proj-b" },
    ],
    secrets: [{ secretKey: "GITLAB_TOKEN", secretValue: "should-not-read" }],
  });

  const vault = createVault({ local, fetchImpl });
  await assert.rejects(() => vault.item("gitlab__token"), /not set/);
  const listed = await vault.list();
  assert.equal(listed.infisical.connected, false);
  assert.match(listed.infisical.error, /multiple Infisical projects/);
});

test("vault surfaces Infisical auth failure cleanly in list() without crashing", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "griffin-inf-err-"));
  const local = createSecretStore({ dataDir: dir });
  local.set("infisical__universal-auth", JSON.stringify({
    host: "https://secrets.example.test",
    clientId: "bad",
    clientSecret: "bad",
    projectId: "11111111-1111-1111-1111-111111111111",
  }));

  const { fetchImpl } = mockInfisicalFetch({ workspaces: [], secrets: [], loginStatus: 401 });
  const vault = createVault({ local, fetchImpl });
  const listed = await vault.list();
  assert.equal(listed.infisical.connected, false);
  assert.match(listed.infisical.error, /http_401/);
});
