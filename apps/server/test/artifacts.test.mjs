// Artifacts (src/artifacts.mjs): versions in the chat, edits, limits, and the page an HTML one is served as.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.mjs";
import { openStore } from "../src/db.mjs";
import { isAllowedRoute } from "../src/users.mjs";
import { applyEdits, artifactTool, listArtifacts, MAX_ARTIFACT_BYTES } from "../src/artifacts.mjs";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-artifact-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const chat = store.createChat({ title: "a" });
  const tool = artifactTool({ store, chatId: chat.id });
  const call = async (args) => {
    const r = await tool.execute(args);
    const text = r.content[0].text;
    return r.isError ? { error: text } : JSON.parse(text).artifact;
  };
  const app = createApp({ store, runner: { send: async () => ({}), isActive: () => false } });
  return { store, chat, call, app, done: () => (store.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

test("create, update with content and with edits: each is a new version of the same artifact", async () => {
  const s = setup();
  try {
    const first = await s.call({ action: "create", title: "گزارش", type: "html", content: "<h1>یک</h1>" });
    assert.match(first.id, /^a-[0-9a-f]{8}$/);
    assert.equal(first.version, 1);
    const second = await s.call({ action: "update", id: first.id, content: "<h1>دو</h1><p>متن</p>" });
    const third = await s.call({ action: "update", id: first.id, edits: [{ find: "دو", replace: "سه" }] });
    assert.deepEqual([second.version, third.version, third.title, third.type], [2, 3, "گزارش", "html"]);
    assert.equal(Buffer.from(s.store.getMedia(third.mediaId).data).toString("utf8"), "<h1>سه</h1><p>متن</p>");
    assert.equal(Object.keys(listArtifacts(s.store, s.chat.id)).length, 1);
  } finally {
    s.done();
  }
});

test("bad calls are errors and save nothing", async () => {
  const s = setup();
  try {
    assert.match((await s.call({ action: "create", title: "x", type: "pdf", content: "y" })).error, /type must be/);
    assert.match((await s.call({ action: "create", type: "html", content: "y" })).error, /title/);
    assert.match((await s.call({ action: "create", title: "x", type: "html" })).error, /content is required/);
    assert.match((await s.call({ action: "create", title: "x", type: "html", content: "a".repeat(MAX_ARTIFACT_BYTES + 1) })).error, /limit/);
    assert.match((await s.call({ action: "update", id: "a-nothere", content: "y" })).error, /no artifact/);
    assert.deepEqual(listArtifacts(s.store, s.chat.id), {});
    assert.match(applyEdits("aa", [{ find: "a", replace: "b" }]).error, /more than once/);
    assert.match(applyEdits("aa", [{ find: "z", replace: "b" }]).error, /not in/);
    assert.equal(applyEdits("a$b", [{ find: "a$b", replace: "$&$1" }]).text, "$&$1", "the replacement is taken as written");
  } finally {
    s.done();
  }
});

test("code is not broken by secret masking; a real token is still masked", async () => {
  const s = setup();
  try {
    const code = '<script>const token = tokens[i]; const apiKey = state.apiKey || ""; go({ password: input.value });</script>';
    const page = await s.call({ action: "create", title: "کد", type: "html", content: `${code} glpat-abcdefghij1234567890` });
    assert.equal(Buffer.from(s.store.getMedia(page.mediaId).data).toString("utf8"), `${code} ***`);
  } finally {
    s.done();
  }
});

test("the page route runs only an artifact's HTML, sandboxed and without network", async () => {
  const s = setup();
  try {
    const page = await s.call({ action: "create", title: "دکمه", type: "html", content: '<button onclick="x()">"&</button>' });
    const res = await s.app.request(`/api/media/${page.mediaId}/page`);
    assert.equal(res.status, 200);
    const csp = res.headers.get("content-security-policy");
    for (const part of ["sandbox allow-scripts", "default-src 'none'", "frame-src 'none'", "form-action 'none'"]) assert.ok(csp.includes(part), part);
    assert.ok(!csp.includes("allow-same-origin") && !csp.includes("connect-src"), "no origin, no connections");
    assert.ok((await res.text()).includes('srcdoc="<button onclick=&quot;x()&quot;>&quot;&amp;</button><script>'));
    // The same bytes on the plain media route stay text; another HTML file never gets a page.
    assert.match((await s.app.request(`/api/media/${page.mediaId}`)).headers.get("content-type"), /^text\/plain/);
    const other = s.store.saveMedia({ chatId: s.chat.id, mimeType: "text/html", data: Buffer.from("<script>1</script>"), meta: { name: "x.html" } });
    assert.equal((await s.app.request(`/api/media/${other}/page`)).status, 404);
    const note = await s.call({ action: "create", title: "سند", type: "markdown", content: "# x" });
    assert.equal((await s.app.request(`/api/media/${note.mediaId}/page`)).status, 404);
  } finally {
    s.done();
  }
});

test("members, viewers and admins may load an artifact's page like any file of a chat they read", () => {
  for (const role of ["member", "viewer", "admin"]) {
    assert.equal(isAllowedRoute(role, "GET", "/api/media/abc/page"), isAllowedRoute(role, "GET", "/api/media/abc"), role);
    assert.equal(isAllowedRoute(role, "GET", "/api/media/abc/page"), true, role);
  }
});
