// Each member's own two-step sign-in and the «require it» policy (owner's plan 2026-12-06, step 2).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.mjs";
import { createAuth } from "../src/auth.mjs";
import { openStore } from "../src/db.mjs";
import { createRunner } from "../src/runner.mjs";
import { createSecretStore } from "../src/secrets.mjs";
import { stepAt, totpCode } from "../src/totp.mjs";

function setup({ policy = "off" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-m2fa-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const secrets = createSecretStore({ dataDir: dir });
  const runner = createRunner({ store, sdk: {}, agentOptions: () => ({}), log: {} });
  const state = { policy };
  const events = [];
  const auth = createAuth({ dataDir: dir, store, secrets, requireTwoStep: () => state.policy, onEvent: (e) => events.push(e) });
  const app = createApp({ store, runner, auth });
  const token = fs.readFileSync(path.join(dir, "owner.token"), "utf8").trim();
  return { app, store, secrets, token, state, events, cleanup: () => (store.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

const origin = "http://localhost";
const remote = () => ({ incoming: { socket: { remoteAddress: "203.0.113.7", localAddress: "192.168.1.2" } } });
const req = (app, method, url, { body, cookie, bearer } = {}) =>
  app.request(`${origin}${url}`, { method, headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, ...(method === "GET" ? {} : { body: JSON.stringify(body || {}) }) }, remote());
const cookieOf = (res) => (res.headers.getSetCookie().find((c) => c.startsWith("griffin_session=")) || "").split(";")[0];

async function member(app, ownerToken, username = "maryam") {
  const owner = cookieOf(await req(app, "POST", "/api/auth/login", { body: { token: ownerToken } }));
  const made = await (await req(app, "POST", "/api/users", { cookie: owner, body: { displayName: username, username } })).json();
  return { owner, user: made.user, token: made.token };
}

async function memberEnable(app, token) {
  const first = cookieOf(await req(app, "POST", "/api/auth/login", { body: { token } }));
  const setup = await (await req(app, "POST", "/api/auth/2fa/setup", { cookie: first })).json();
  assert.match(setup.uri, /otpauth:\/\/totp\/.*maryam/);
  const on = await req(app, "POST", "/api/auth/2fa/enable", { cookie: first, body: { code: totpCode(setup.secret, stepAt() - 1) } });
  assert.equal(on.status, 200);
  return { secret: setup.secret, recoveryCodes: (await on.json()).recoveryCodes, first, cookie: cookieOf(on) };
}

test("a member turns on their own second step: the token alone stops working, a code or recovery code signs in, the owner is untouched", async () => {
  const { app, token: ownerToken, secrets, store, cleanup } = setup();
  try {
    const { token, user } = await member(app, ownerToken);
    const { secret, recoveryCodes, first, cookie } = await memberEnable(app, token);
    assert.ok(secrets.get(`auth/totp/user/${user.id}`), "their secret is in the secret store under their own name");
    assert.ok(!secrets.get("auth/totp"), "the owner's second step is still off");
    // The other device (the cookie from before) is signed out; this page stays in.
    assert.equal((await req(app, "GET", "/api/chats", { cookie: first })).status, 401);
    assert.equal((await req(app, "GET", "/api/chats", { cookie })).status, 200);
    assert.equal((await (await req(app, "GET", "/api/auth/2fa", { cookie })).json()).enabled, true);

    const bare = await req(app, "POST", "/api/auth/login", { body: { token } });
    assert.equal(bare.status, 401);
    assert.equal((await bare.json()).needCode, true);
    assert.equal((await req(app, "POST", "/api/auth/login", { body: { token, code: "000000" } })).status, 401);
    assert.equal((await req(app, "POST", "/api/auth/login", { body: { token, code: totpCode(secret, stepAt()) } })).status, 200);
    assert.equal((await req(app, "POST", "/api/auth/login", { body: { token, code: recoveryCodes[0] } })).status, 200);
    assert.equal((await req(app, "POST", "/api/auth/login", { body: { token, code: recoveryCodes[0] } })).status, 401, "a recovery code works once");
    // Their token as a Bearer header no longer works from the network.
    assert.equal((await req(app, "GET", "/api/chats", { bearer: token })).status, 401);
    // The owner signs in with his token alone, as before.
    assert.equal((await req(app, "POST", "/api/auth/login", { body: { token: ownerToken } })).status, 200);
    assert.equal(store.getKv("auth_2fa"), null);
  } finally {
    cleanup();
  }
});

test("required for members: until a member sets it up, their page can only set it up; the owner is not held", async () => {
  const { app, token: ownerToken, state, cleanup } = setup({ policy: "members" });
  try {
    const { owner, token } = await member(app, ownerToken);
    assert.equal((await req(app, "GET", "/api/chats", { cookie: owner })).status, 200, "the owner is not required under «members»");
    const login = await req(app, "POST", "/api/auth/login", { body: { token } });
    assert.equal((await login.json()).setupRequired, true);
    const cookie = cookieOf(login);
    const held = await req(app, "GET", "/api/chats", { cookie });
    assert.equal(held.status, 403);
    assert.equal((await held.json()).setupRequired, true);
    assert.equal((await (await req(app, "GET", "/api/auth/me", { cookie })).json()).setupRequired, true);
    // Setting it up is open, and once on everything is.
    const setup2 = await (await req(app, "POST", "/api/auth/2fa/setup", { cookie })).json();
    const on = await req(app, "POST", "/api/auth/2fa/enable", { cookie, body: { code: totpCode(setup2.secret, stepAt() - 1) } });
    assert.equal(on.status, 200);
    const next = cookieOf(on);
    assert.equal((await req(app, "GET", "/api/chats", { cookie: next })).status, 200);
    // Required: the member cannot turn it off themselves.
    assert.equal((await req(app, "POST", "/api/auth/2fa/disable", { cookie: next, body: { code: totpCode(setup2.secret, stepAt() + 1) } })).status, 409);
    // «all» holds the owner too.
    state.policy = "all";
    assert.equal((await req(app, "GET", "/api/chats", { cookie: owner })).status, 403);
  } finally {
    cleanup();
  }
});

test("the owner signs a member out everywhere and resets a lost phone; a member signs out all their own devices only", async () => {
  const { app, token: ownerToken, cleanup } = setup();
  try {
    const { owner, user, token } = await member(app, ownerToken);
    const { secret, cookie } = await memberEnable(app, token);
    const listed = await (await req(app, "GET", "/api/users", { cookie: owner })).json();
    assert.deepEqual(listed.users[0].security, { twoStep: true, passkeys: 0, setupRequired: false });

    // A member cannot use the owner's controls.
    assert.equal((await req(app, "POST", `/api/users/${user.id}/2fa/reset`, { cookie })).status, 403);
    assert.equal((await req(app, "POST", `/api/users/${user.id}/sign-out`, { cookie })).status, 403);

    assert.equal((await req(app, "POST", `/api/users/${user.id}/sign-out`, { cookie: owner })).status, 200);
    assert.equal((await req(app, "GET", "/api/chats", { cookie })).status, 401, "signed out everywhere");
    assert.equal((await req(app, "GET", "/api/chats", { cookie: owner })).status, 200, "the owner stays in");

    assert.equal((await req(app, "POST", `/api/users/${user.id}/2fa/reset`, { cookie: owner })).status, 200);
    const again = await req(app, "POST", "/api/auth/login", { body: { token } });
    assert.equal(again.status, 200, "after the reset their token signs in without a code");
    assert.notEqual(secret, "");

    // A member's «sign out everywhere» ends theirs, not the owner's.
    const mine = cookieOf(again);
    assert.equal((await req(app, "POST", "/api/auth/revoke-all", { cookie: mine })).status, 200);
    assert.equal((await req(app, "GET", "/api/chats", { cookie: mine })).status, 401);
    assert.equal((await req(app, "GET", "/api/chats", { cookie: owner })).status, 200);
  } finally {
    cleanup();
  }
});

test("passkeys: a member lists only their own; adding one needs their own proof", async () => {
  const { app, token: ownerToken, store, cleanup } = setup();
  try {
    const { token, user } = await member(app, ownerToken);
    store.setKv("auth_passkeys", [{ id: "owner-key", publicKey: "x", rpID: "localhost", name: "Owner's laptop", createdAt: "2026-12-06" }]);
    store.setKv(`auth_passkeys:user:${user.id}`, [{ id: "maryam-key", publicKey: "y", rpID: "localhost", name: "Maryam's phone", createdAt: "2026-12-06" }]);
    const cookie = cookieOf(await req(app, "POST", "/api/auth/login", { body: { token } }));
    const mine = await (await req(app, "GET", "/api/auth/passkeys", { cookie })).json();
    assert.deepEqual(mine.passkeys.map((p) => p.id), ["maryam-key"]);
    // The owner's key is not theirs to delete.
    assert.equal((await req(app, "DELETE", "/api/auth/passkeys/owner-key", { cookie })).status, 404);
    assert.equal(store.getKv("auth_passkeys").length, 1);
    // Proof for a new key: their own token, never the owner's.
    const withOwners = await req(app, "POST", "/api/auth/passkeys/options", { cookie, body: { token: ownerToken } });
    assert.equal(withOwners.status, 400);
    // A passkey satisfies «required for members».
    assert.deepEqual((await (await req(app, "GET", "/api/users", { cookie: cookieOf(await req(app, "POST", "/api/auth/login", { body: { token: ownerToken } })) })).json()).users[0].security.passkeys, 1);
    assert.equal((await req(app, "DELETE", "/api/auth/passkeys/maryam-key", { cookie })).status, 200);
    assert.deepEqual(store.getKv(`auth_passkeys:user:${user.id}`), []);
  } finally {
    cleanup();
  }
});
