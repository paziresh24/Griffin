import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createStoreApp } from "../../store/src/server.mjs";
import { openStore } from "../../store/src/store.mjs";
import { createStoreClient } from "../src/extensions/store-client.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "griffin-store-client-"));
const SHA = "b".repeat(40);

// The real store app in-process; its git fetch copies a local folder.
function storeServer() {
  const repo = tmp();
  fs.mkdirSync(path.join(repo, ".claude-plugin"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "kit", version: "2.0.0" }));
  fs.mkdirSync(path.join(repo, "commands"));
  fs.writeFileSync(path.join(repo, "commands", "go.md"), "Go.\n");
  const db = openStore({ dbPath: path.join(tmp(), "s.sqlite"), fetch: ({ into }) => fs.cpSync(repo, into, { recursive: true }) });
  const app = createStoreApp(db, { adminToken: "the-admin-token-0123" });
  const fetchImpl = (url, init) => app.request(new URL(url).pathname + new URL(url).search, init);
  return { db, fetchImpl };
}
const memorySecrets = () => {
  const m = new Map();
  return { get: (k) => m.get(k) || null, has: (k) => m.has(k), set: (k, v) => m.set(k, v), delete: (k) => m.delete(k), _map: m };
};

test("an install signs up once, submits, the owner-as-admin reviews, and it installs the approved commit", async () => {
  const { fetchImpl } = storeServer();
  const secrets = memorySecrets();
  const installs = [];
  const client = createStoreClient({ url: () => "https://store.example/", secrets, extensions: { install: (args) => (installs.push(args), { id: "kit", ...args }) }, fetchImpl });

  assert.deepEqual(client.status(), { url: "https://store.example", connected: false, admin: false });
  const v = await client.submit({ url: "https://git.example/kit.git", sha: SHA, visibility: "public" });
  assert.equal(v.status, "pending");
  assert.equal(client.status().connected, true, "signed up on first use; the key is in the secret store");
  const key = secrets.get("store/install-key");
  await client.mine();
  assert.equal(secrets.get("store/install-key"), key, "and only once");

  await assert.rejects(client.queue(), /no store admin token/);
  client.setAdminToken("the-admin-token-0123");
  const { versions } = await client.queue();
  await client.review(versions[0].id, "approve");

  assert.deepEqual((await client.catalog()).extensions.map((e) => e.id), ["kit"]);
  await client.install("kit");
  assert.deepEqual(installs, [{ url: "https://git.example/kit.git", sha: SHA, subdir: "", replace: true, origin: { store: "https://store.example", id: "kit", version: "2.0.0" } }]);
});

test("a key the store no longer knows is replaced once; no store set is a clear 503", async () => {
  const { fetchImpl } = storeServer();
  const secrets = memorySecrets();
  secrets.set("store/install-key", "gst_forgotten");
  const client = createStoreClient({ url: () => "https://store.example", secrets, extensions: {}, fetchImpl });
  await client.mine();
  assert.notEqual(secrets.get("store/install-key"), "gst_forgotten");

  const none = createStoreClient({ url: () => "", secrets: memorySecrets(), extensions: {}, fetchImpl });
  await assert.rejects(none.catalog(), (e) => e.status === 503);
});
