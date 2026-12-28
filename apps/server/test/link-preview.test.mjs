import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { createLinkPreviews, insideRoots, parseRepoLink, registerLinkRoutes, textWindow } from "../src/link-preview.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "link-preview-"));
const root = path.join(tmp, "workspace");
fs.mkdirSync(path.join(root, "repos", "app", "src"), { recursive: true });
fs.writeFileSync(path.join(root, "repos", "app", "src", "main.rs"), Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n"));
fs.writeFileSync(path.join(root, "shot.png"), Buffer.from([137, 80, 78, 71]));
fs.writeFileSync(path.join(root, "evil.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
fs.writeFileSync(path.join(tmp, "secret.txt"), "outside");
fs.symlinkSync(path.join(tmp, "secret.txt"), path.join(root, "link-out.txt"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("a path is served only from inside the allowed folders, symlinks resolved", () => {
  assert.ok(insideRoots(path.join(root, "repos/app/src/main.rs"), [root]));
  assert.equal(insideRoots(path.join(root, "../secret.txt"), [root]), null, "no climbing out");
  assert.equal(insideRoots(path.join(root, "link-out.txt"), [root]), null, "a symlink pointing out is refused");
  assert.equal(insideRoots("relative/path", [root]), null);
  assert.equal(insideRoots(path.join(root, "missing.rs"), [root]), null);
});

test("a text file shows the lines around the asked line, or its head", () => {
  const text = Array.from({ length: 200 }, (_, i) => `l${i + 1}`).join("\n");
  const at = textWindow(text, 100);
  assert.equal(at.start, 70);
  assert.equal(at.lines[0], "l70");
  assert.equal(at.lines.at(-1), "l130");
  assert.equal(at.line, 100);
  assert.equal(textWindow(text).lines.length, 60);
  assert.equal(textWindow(text).total, 200);
});

test("only GitLab merge requests/pipelines and GitHub pull requests/issues are read", () => {
  assert.deepEqual(parseRepoLink("https://gitlab.example.com/root/griffin-private/-/merge_requests/954"), { host: "gitlab", kind: "mr", project: "root/griffin-private", ref: 954, origin: "https://gitlab.example.com" });
  assert.equal(parseRepoLink("https://gitlab.example.com/g/p/-/pipelines/12").kind, "pipeline");
  assert.equal(parseRepoLink("https://github.com/o/r/pull/98").kind, "pr");
  assert.equal(parseRepoLink("https://github.com/o/r/issues/3").kind, "issue");
  assert.equal(parseRepoLink("https://example.com/a/b/-/merge_requests/1").host, "gitlab", "any host: the broker decides, by its own configured GitLab");
  assert.equal(parseRepoLink("http://169.254.169.254/latest"), null);
  assert.equal(parseRepoLink("javascript:alert(1)"), null);
});

test("a merge request card comes from the broker, and a link to another GitLab gets none", async () => {
  const calls = [];
  const preview = createLinkPreviews({
    callTool: async (name, args) => {
      calls.push([name, args]);
      return { title: "Fix it", state: "opened", draft: false, sourceBranch: "fix", targetBranch: "main", pipeline: { status: "success" }, webUrl: "https://gitlab.example.com/g/p/-/merge_requests/7" };
    },
  });
  const card = await preview("https://gitlab.example.com/g/p/-/merge_requests/7");
  assert.deepEqual(card, { kind: "mr", title: "Fix it", state: "opened", source: "fix", target: "main", pipeline: "success", url: "https://gitlab.example.com/g/p/-/merge_requests/7" });
  assert.deepEqual(calls[0], ["gitlab_mr", { project: "g/p", iid: 7, action: "view" }]);
  assert.equal(await preview("https://other-gitlab.example.org/g/p/-/merge_requests/7"), null);
  await preview("https://gitlab.example.com/g/p/-/merge_requests/7");
  assert.equal(calls.length, 2, "a second look within a minute is cached");
});

test("a GitHub pull request card reads the public API; a private one has no card", async () => {
  const preview = createLinkPreviews({
    callTool: async () => null,
    fetchImpl: async (url) => (url.includes("/pulls/98")
      ? new Response(JSON.stringify({ title: "Codex: browser sign-in", state: "closed", merged_at: "2026-12-27T00:00:00Z", user: { login: "pllusin" }, head: { ref: "a" }, base: { ref: "main" }, html_url: "https://github.com/o/r/pull/98" }))
      : new Response("{}", { status: 404 })),
  });
  assert.equal((await preview("https://github.com/o/r/pull/98")).state, "merged");
  assert.equal(await preview("https://github.com/o/r/pull/99"), null);
});

test("routes: owner only; text, media and raw files with a sandboxing CSP", async () => {
  const app = new Hono();
  app.use("*", async (c, next) => {
    if (c.req.header("x-member")) c.set("authUser", { id: "u1" });
    await next();
  });
  const store = { getChat: (id) => (id === "c1" ? { id } : null) };
  registerLinkRoutes(app, { store, preview: async () => ({ kind: "mr" }), rootsOf: () => [root] });
  const get = (url, headers = {}) => app.request(url, { headers });
  const q = (p, extra = "") => `/api/chats/c1/workspace-file?path=${encodeURIComponent(p)}${extra}`;

  assert.equal((await get(q(path.join(root, "repos/app/src/main.rs")), { "x-member": "1" })).status, 403);
  assert.equal((await get("/api/link-preview?url=x", { "x-member": "1" })).status, 403);

  const text = await (await get(q(path.join(root, "repos/app/src/main.rs"), "&line=50"))).json();
  assert.equal(text.file.kind, "text");
  assert.equal(text.file.lines[0], "line 20");

  const img = await (await get(q(path.join(root, "shot.png")))).json();
  assert.deepEqual([img.file.kind, img.file.mime], ["image", "image/png"]);

  const raw = await get(q(path.join(root, "evil.svg"), "&raw=1"));
  assert.equal(raw.headers.get("content-type"), "image/svg+xml");
  assert.match(raw.headers.get("content-security-policy"), /sandbox/);
  assert.equal(raw.headers.get("x-content-type-options"), "nosniff");

  assert.equal((await get(q(path.join(root, "link-out.txt")))).status, 404);
  assert.equal((await get(q(path.join(tmp, "secret.txt")))).status, 404);
  assert.equal((await get(`/api/chats/nope/workspace-file?path=${encodeURIComponent(path.join(root, "shot.png"))}`)).status, 404);
});
