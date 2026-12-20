// One-time sign-in link: minted only from this machine with the owner token, kept hashed with an
// expiry (one-time-codes.mjs, survives a restart), spent once to open an owner session.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.mjs";
import { createAuth } from "../src/auth.mjs";
import { openStore } from "../src/db.mjs";
import { createRunner } from "../src/runner.mjs";

const origin = "http://localhost";
const shell = () => ({ incoming: { socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1" } } });
const remote = () => ({ incoming: { socket: { remoteAddress: "203.0.113.7", localAddress: "192.168.1.2" } } });

function setup(dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-link-"))) {
  const store = openStore(path.join(dir, "db.sqlite"));
  const runner = createRunner({ store, sdk: {}, agentOptions: () => ({}), log: {} });
  const app = createApp({ store, runner, auth: createAuth({ dataDir: dir, store, publicUrl: "https://griffin.example.com" }) });
  const token = fs.readFileSync(path.join(dir, "owner.token"), "utf8").trim();
  return { dir, app, store, token };
}
const mint = (app, token, env, body = {}) =>
  app.request(`${origin}/api/auth/login-link`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }, env);
const use = (app, code) =>
  app.request(`${origin}/api/auth/login-link/use`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ code }) }, remote());
const codeOf = (url) => new URL(url).hash.replace(/^#login=/, "");

test("a login link is minted only from this machine with the owner token", async () => {
  const { dir, app, store, token } = setup();
  try {
    assert.equal((await mint(app, token, remote())).status, 403, "not from the network, even with the token");
    assert.equal((await mint(app, "wrong", shell())).status, 403);
    const res = await mint(app, token, shell());
    assert.equal(res.status, 200);
    const { url, expiresAt } = await res.json();
    assert.match(url, /^https:\/\/griffin\.example\.com\/#login=[A-Za-z0-9_-]{32}$/, "built on PUBLIC_URL");
    assert.ok(Date.parse(expiresAt) > Date.now() + 59 * 60_000);
    const rows = JSON.stringify(store.db.prepare("SELECT * FROM one_time_codes WHERE purpose = 'owner-login'").all());
    assert.ok(rows.length > 2 && !rows.includes(codeOf(url)), "only the hash is kept");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the link opens an owner session once, survives a restart, and a new one replaces it", async () => {
  let { dir, app, store, token } = setup();
  try {
    const first = codeOf((await (await mint(app, token, shell())).json()).url);
    const second = codeOf((await (await mint(app, token, shell())).json()).url);
    assert.equal((await use(app, first)).status, 401, "minting again voids the older link");
    store.close();
    ({ app, store } = setup(dir)); // a restart: same data folder
    const ok = await use(app, second);
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get("set-cookie").split(";")[0];
    assert.equal((await app.request(`${origin}/api/chats`, { headers: { cookie } })).status, 200, "an owner session");
    assert.equal((await use(app, second)).status, 401, "single use");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an expired link does nothing; minutes are capped at a day", async () => {
  const { dir, app, store, token } = setup();
  try {
    const { expiresAt } = await (await mint(app, token, shell(), { minutes: 10 * 24 * 60 })).json();
    assert.ok(Date.parse(expiresAt) <= Date.now() + 24 * 3_600_000 + 1000);
    const code = codeOf((await (await mint(app, token, shell(), { minutes: 5 })).json()).url);
    store.db.prepare("UPDATE one_time_codes SET expires_at = ? WHERE purpose = 'owner-login' AND used_at IS NULL").run(new Date(Date.now() - 1000).toISOString());
    assert.equal((await use(app, code)).status, 401);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
