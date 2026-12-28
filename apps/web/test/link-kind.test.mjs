import test from "node:test";
import assert from "node:assert/strict";
import { linkKind, refLabel } from "../src/link-kind.js";

const origin = "https://griffin.example.com";

test("a working-folder path is a file, with its line and kind", () => {
  assert.deepEqual(linkKind("/workspace/repos/_wt/chat-1/build.rs"), { type: "file", path: "/workspace/repos/_wt/chat-1/build.rs", line: null, name: "build.rs", kind: "text" });
  assert.equal(linkKind("/workspace/a/b.rs:42").line, 42);
  assert.equal(linkKind("/workspace/a/b.rs:42:7").line, 42);
  assert.equal(linkKind("/workspace/a/b.rs#L9").line, 9);
  assert.equal(linkKind("file:///workspace/a/shot.png").kind, "image");
  assert.equal(linkKind("/workspace/a/demo.webm").kind, "video");
  assert.equal(linkKind("/workspace/a/voice.m4a").kind, "audio");
  assert.equal(linkKind("/workspace/a/report.pdf").kind, "pdf");
  assert.equal(linkKind("/workspace/a/%D9%81%D8%A7%DB%8C%D9%84.md").name, "فایل.md");
  assert.equal(linkKind("/etc/passwd").type, "link", "an extensionless path outside the working folder stays a link");
  assert.equal(linkKind("/docs/page").type, "link");
  assert.equal(linkKind("/home/u/griffin/workspace/app/main.rs:3").line, 3, "an install's folder elsewhere");
  assert.equal(linkKind("/workspace/").type, "link", "a folder is not a file");
});

test("a Griffin chat link, hash-only or a full link to this app", () => {
  const id = "afea6ce8-d253-490f-9c43-aef40ff07cd0";
  assert.deepEqual(linkKind(`#/c/${id}`), { type: "chat", chatId: id });
  assert.deepEqual(linkKind(`${origin}/#/c/${id}`, { origin }), { type: "chat", chatId: id });
  assert.equal(linkKind(`https://other.example.com/#/c/${id}`, { origin }).type, "link", "another install's chat is just a link");
});

test("GitLab and GitHub references", () => {
  const mr = linkKind("https://gitlab.example.com/root/griffin-private/-/merge_requests/954");
  assert.deepEqual([mr.type, mr.kind, mr.project, refLabel(mr)], ["gitlab", "mr", "root/griffin-private", "!954"]);
  assert.equal(linkKind("https://gitlab.example.com/g/sub/p/-/pipelines/83156").kind, "pipeline");
  assert.equal(linkKind("https://gitlab.example.com/g/p/-/issues/3").kind, "issue");
  assert.equal(refLabel(linkKind("https://gitlab.example.com/g/p/-/commit/0123456789abcdef")), "01234567");
  assert.equal(linkKind("https://gitlab.example.com/g/p").kind, "project");
  const pr = linkKind("https://github.com/paziresh24/Griffin/pull/98");
  assert.deepEqual([pr.type, pr.kind, refLabel(pr)], ["github", "pr", "#98"]);
  assert.equal(linkKind("https://github.com/o/r/issues/1").kind, "issue");
  assert.equal(linkKind("https://github.com/o/r").kind, "project");
  assert.equal(linkKind("https://github.com/o/r/blob/main/x.js").type, "link", "a file view stays a link");
});

test("everything else stays an ordinary link", () => {
  for (const href of ["https://example.com/page", "mailto:a@b.c", "javascript:alert(1)", "", "relative/page", "#top"]) {
    assert.equal(linkKind(href, { origin }).type, "link", href);
  }
});
