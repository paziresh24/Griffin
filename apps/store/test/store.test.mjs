import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createStoreApp } from "../src/server.mjs";
import { checkSubmission, openStore } from "../src/store.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "griffin-store-test-"));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const SHA = "a".repeat(40);

// Repos by url: a fake fetch copies the folder, so no network is touched.
function fakeRepos() {
  const repos = new Map();
  const add = (url, files) => {
    const dir = tmp();
    for (const [rel, text] of Object.entries(files)) write(path.join(dir, rel), text);
    repos.set(url, dir);
  };
  const fetch = ({ url, into }) => {
    if (!repos.has(url)) throw new Error("no such repo");
    fs.cpSync(repos.get(url), into, { recursive: true });
  };
  return { add, fetch };
}
const plugin = (name, extra = {}) => ({
  "plugins/x/.claude-plugin/plugin.json": JSON.stringify({ name, version: "1.0.0", description: `${name} helpers` }),
  "plugins/x/skills/do-it/SKILL.md": "---\ndescription: does it\n---\nDo it.\n",
  ...extra,
});

function setup() {
  const repos = fakeRepos();
  const store = openStore({ dbPath: path.join(tmp(), "store.sqlite"), fetch: repos.fetch });
  const app = createStoreApp(store, { adminToken: "admin-token-123456789" });
  const call = async (method, url, { token, body } = {}) => {
    const res = await app.request(url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  return { repos, store, call, admin: "admin-token-123456789" };
}

test("a submission is read and scanned; one carrying a credential never reaches review", () => {
  const ok = tmp();
  write(path.join(ok, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "good" }));
  write(path.join(ok, "commands", "go.md"), "Go.\n");
  assert.equal(checkSubmission(ok).ok, true);

  const leaky = tmp();
  write(path.join(leaky, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "leaky" }));
  write(path.join(leaky, "commands", "go.md"), `use ghp_${"x".repeat(36)}\n`);
  const check = checkSubmission(leaky);
  assert.equal(check.ok, false);
  assert.deepEqual(check.problems, ["GitHub token in commands/go.md"], "names where, never the value");

  const empty = tmp();
  write(path.join(empty, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "empty" }));
  assert.match(checkSubmission(empty).problems[0], /adds nothing/);
});

test("submit → admin review → listed by visibility; installs fetch the approved commit", async () => {
  const { repos, call, admin } = setup();
  repos.add("https://git.example/a.git", plugin("review-kit"));
  const a = (await call("POST", "/api/installs", { body: { name: "install A" } })).body;
  const b = (await call("POST", "/api/installs", { body: { name: "install B" } })).body;
  assert.match(a.token, /^gst_/);

  const sub = await call("POST", "/api/submissions", { token: a.token, body: { url: "https://git.example/a.git", sha: SHA, subdir: "plugins/x", visibility: "public" } });
  assert.equal(sub.status, 201);
  assert.equal(sub.body.status, "pending");
  assert.deepEqual(sub.body.manifest.skills, ["do-it"]);

  assert.deepEqual((await call("GET", "/api/catalog")).body.extensions, [], "nothing is listed before approval");
  assert.equal((await call("POST", "/api/extensions/review-kit/install", { token: b.token })).status, 404);

  assert.equal((await call("GET", "/api/admin/queue", { token: a.token })).status, 403, "an install is not the admin");
  const queue = (await call("GET", "/api/admin/queue", { token: admin })).body.versions;
  assert.deepEqual(queue.map((v) => v.extension), ["review-kit"]);
  assert.equal((await call("POST", `/api/admin/versions/${queue[0].id}`, { token: admin, body: { decision: "reject" } })).status, 400, "a rejection needs a reason");
  assert.equal((await call("POST", `/api/admin/versions/${queue[0].id}`, { token: admin, body: { decision: "approve" } })).body.status, "approved");

  const listed = (await call("GET", "/api/catalog")).body.extensions;
  assert.deepEqual(listed.map((e) => [e.id, e.latest.version]), [["review-kit", "1.0.0"]]);
  assert.equal(listed[0].link, undefined, "the link token is the owner's");
  const source = (await call("POST", "/api/extensions/review-kit/install", { token: b.token })).body;
  assert.deepEqual([source.url, source.sha, source.subdir], ["https://git.example/a.git", SHA, "plugins/x"]);
  assert.equal((await call("GET", "/api/extensions/review-kit")).body.installs, 1);
});

test("private, link and org: each seen only by whom it should be", async () => {
  const { repos, store, call, admin } = setup();
  repos.add("https://git.example/p.git", plugin("mine"));
  const a = (await call("POST", "/api/installs", { body: { name: "A" } })).body;
  const b = (await call("POST", "/api/installs", { body: { name: "B" } })).body;
  const approve = async () => {
    const [v] = (await call("GET", "/api/admin/queue", { token: admin })).body.versions;
    await call("POST", `/api/admin/versions/${v.id}`, { token: admin, body: { decision: "approve" } });
  };
  const submit = (visibility) => call("POST", "/api/submissions", { token: a.token, body: { url: "https://git.example/p.git", sha: SHA, subdir: "plugins/x", visibility } });

  await submit("private");
  await approve();
  assert.equal((await call("GET", "/api/extensions/mine", { token: b.token })).status, 404, "private: not for another install");
  assert.equal((await call("GET", "/api/extensions/mine", { token: a.token })).status, 200, "private: the owner sees it");
  assert.deepEqual((await call("GET", "/api/catalog", { token: b.token })).body.extensions, []);

  await submit("link");
  await approve();
  const link = (await call("GET", "/api/mine", { token: a.token })).body.extensions[0].link;
  assert.equal((await call("GET", "/api/extensions/mine", { token: b.token })).status, 404, "link: not without the link");
  assert.equal((await call("GET", `/api/link/${link}`)).body.id, "mine", "link: anyone holding it");
  assert.deepEqual((await call("GET", "/api/catalog")).body.extensions, [], "link: never listed");

  await submit("org");
  await approve();
  assert.deepEqual((await call("GET", "/api/catalog", { token: b.token })).body.extensions, [], "org: not for a non-member");
  const bId = store.installs().find((i) => i.name === "B").id;
  assert.equal((await call("POST", `/api/admin/installs/${bId}`, { token: admin, body: { member: true } })).status, 200);
  assert.deepEqual((await call("GET", "/api/catalog", { token: b.token })).body.extensions.map((e) => e.id), ["mine"], "org: listed for members");
  assert.deepEqual((await call("GET", "/api/catalog")).body.extensions, [], "org: not for anonymous");
});

test("an id belongs to the install that first submitted it; bad input is refused", async () => {
  const { repos, call } = setup();
  repos.add("https://git.example/a.git", plugin("taken"));
  const a = (await call("POST", "/api/installs", { body: { name: "A" } })).body;
  const b = (await call("POST", "/api/installs", { body: { name: "B" } })).body;
  await call("POST", "/api/submissions", { token: a.token, body: { url: "https://git.example/a.git", sha: SHA, subdir: "plugins/x" } });
  const steal = await call("POST", "/api/submissions", { token: b.token, body: { url: "https://git.example/a.git", sha: SHA, subdir: "plugins/x" } });
  assert.equal(steal.status, 403);
  assert.equal((await call("POST", "/api/submissions", { body: { url: "https://git.example/a.git", sha: SHA } })).status, 401, "an install key is required");
  assert.equal((await call("POST", "/api/submissions", { token: a.token, body: { url: "https://git.example/a.git", sha: SHA, subdir: "../x" } })).status, 400);
  assert.equal((await call("POST", "/api/submissions", { token: a.token, body: { url: "https://git.example/a.git", sha: SHA, visibility: "everyone" } })).status, 400);
  assert.equal((await call("POST", "/api/installs", { body: {} })).status, 400);
});
