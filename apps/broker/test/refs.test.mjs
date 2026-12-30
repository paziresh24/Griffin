import test from "node:test";
import assert from "node:assert/strict";
import { REF_PREFIX, parseRef, resolveRef, withRefs } from "../src/refs.mjs";

const ref = (o) => REF_PREFIX + JSON.stringify(o);
const fakeVault = (entries) => {
  const box = new Map(Object.entries(entries));
  return {
    peek: (s) => box.get(s) ?? null,
    item: async (s) => {
      if (!box.has(s)) throw new Error(`secret ${s} is not set`);
      return box.get(s);
    },
    put: async (s, v) => box.set(s, v),
    remove: async (s) => box.delete(s),
    list: async () => ({ backend: "broker", items: [...box.keys()].map((name) => ({ name, source: "broker", last4: box.get(name).slice(-4) })) }),
  };
};

test("parseRef: a plain value is not a reference; a broken or incomplete one says why", () => {
  assert.equal(parseRef("glpat-123"), null);
  assert.deepEqual(parseRef(ref({ kind: "command", command: "echo x" })), { kind: "command", command: "echo x" });
  assert.throws(() => parseRef(REF_PREFIX + "{"), /not valid JSON/);
  assert.throws(() => parseRef(ref({ kind: "vaultwarden" })), /unknown reference kind/);
  assert.throws(() => parseRef(ref({ kind: "1password" })), /needs «ref»/);
});

test("resolveRef: each kind reads where it points; a CLI's session token comes from the vault", async () => {
  const calls = [];
  const exec = async (bin, args, opts) => {
    calls.push({ bin, args, env: opts.env });
    if (bin === "op") return { stdout: "op-secret" };
    if (bin === "bw") return { stdout: "bw-secret\n" };
    return { stdout: "TOKEN=from-helper\n" };
  };
  const item = async (slug) => (slug === "onepassword__service-account-token" ? "ops_x" : null);
  const infisicalGet = async (q) => `inf:${q.path}:${q.name}:${q.environment}`;
  assert.equal(await resolveRef({ kind: "infisical", name: "GITLAB_TOKEN", path: "/ci" }, { infisicalGet }), "inf:/ci:GITLAB_TOKEN:prod");
  assert.equal(await resolveRef({ kind: "1password", ref: "op://v/i/f" }, { exec, item }), "op-secret");
  assert.equal(calls[0].env.OP_SERVICE_ACCOUNT_TOKEN, "ops_x");
  assert.equal(await resolveRef({ kind: "bitwarden", id: "abc" }, { exec, item }), "bw-secret");
  assert.deepEqual(calls[1].args, ["get", "password", "abc"]);
  assert.equal(await resolveRef({ kind: "command", command: "pass show x" }, { exec }), "from-helper");
  const notThere = async () => {
    throw Object.assign(new Error("spawn op ENOENT"), { code: "ENOENT" });
  };
  await assert.rejects(resolveRef({ kind: "1password", ref: "op://v/i/f" }, { exec: notThere, item }), /op is not installed on this server/);
  await assert.rejects(resolveRef({ kind: "command", command: "true" }, { exec: async () => ({ stdout: "" }) }), /gave no value/);
});

test("withRefs: reads through a reference (cached), refuses one that does not resolve, and lists it without a value", async () => {
  let runs = 0;
  const exec = async () => {
    runs++;
    return { stdout: "s3cret" };
  };
  const vault = withRefs(fakeVault({ plain: "abcd1234", gitlab__token: ref({ kind: "command", command: "pass gitlab" }) }), { exec });
  assert.equal(await vault.item("plain"), "abcd1234");
  assert.equal(await vault.item("gitlab__token"), "s3cret");
  assert.equal(await vault.item("gitlab__token"), "s3cret");
  assert.equal(runs, 1);
  const listed = (await vault.list()).items;
  assert.equal(listed.find((i) => i.name === "plain").last4, "1234");
  const g = listed.find((i) => i.name === "gitlab__token");
  assert.deepEqual(g.ref, { kind: "command", label: "pass" });
  assert.equal("last4" in g, false);
  const failing = withRefs(fakeVault({}), { exec: async () => ({ stdout: "" }) });
  await assert.rejects(failing.put("x", ref({ kind: "command", command: "nothing" })), /gave no value/);
  await assert.rejects(failing.item("x"), /not set/);
});
