// Owner 2026-12-22: the update in one step, its ✕ for two hours, the archive in reach on every look, and
// the share menu as a short list of sections («تیم» only when the install has someone besides the owner).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { teamLine, telegramLine } from "../src/share-lines.js";

const src = (file) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const owner = { id: "owner" };
const sara = { id: "u1" };

test("update line: «آپدیت» installs at once (the same POST as the details' button); details are a link; ✕ is the server's", () => {
  const s = src("components/UpdateNotice.jsx");
  const line = s.slice(s.indexOf('place === "sidebar" ? ('), s.indexOf("return (\n    <Dialog.Root"));
  assert.match(line, /onClick=\{press\}[^>]*data-update-install/, "the primary button runs press()");
  assert.match(line, /t\("آپدیت"\)/);
  assert.match(line, /t\("در حال نصب…"\)/, "progress while it installs");
  assert.match(line, /<Dialog\.Trigger asChild>\s*<button[^>]*>\{t\("چه تغییر کرده؟"\)\}/, "what changed: the secondary link");
  assert.match(line, /closeNotice\(notices\.update\)/, "✕ goes to the server, so every tab hides it");
  assert.doesNotMatch(line, /t\("ببینید"\)/);
  assert.match(s, /api\("\/api\/update", \{ method: "POST", body: \{ commit: update\.available\.commit \} \}\)/);
  assert.match(s, /setInstalling\(installingAt\)/, "a long install still leads to the status page");
});

test("notices store: something put off comes back by itself in an open tab", () => {
  assert.match(src("components/Notices.jsx"), /wake = setTimeout\(load, /);
});

test("archive: one row at the end of the list on both sidebars, the filter menu item kept", () => {
  for (const [file, count] of [["components/Sidebar.jsx", "archivedHere.length"], ["components/SidebarOneList.jsx", "archived.length"]]) {
    const s = src(file);
    const row = new RegExp(`\\{!showArchived && ${count.replace(".", "\\.")} > 0 \\? \\(\\s*<button type="button" onClick=\\{\\(\\) => setShowArchived\\(true\\)\\}[^>]*data-archive-row`);
    assert.match(s, row, `${file}: «بایگانی (N)» under the list`);
    assert.match(s, /onArchived=\{setShowArchived\}/, `${file}: the filter menu still opens it`);
    assert.match(s, /t\("بایگانی \(\{length\}\)", \{ length: num\(/, `${file}: Persian digits`);
  }
});

test("share menu: team, Telegram, public link, Markdown, in that order", () => {
  const s = src("components/Share.jsx");
  const order = ["team", "telegram", "link", "markdown"].map((id) => s.indexOf(id === "markdown" ? 'data-share-row="markdown"' : `<ShareRow id="${id}"`));
  assert.ok(order.every((i) => i > 0), "every section is there");
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(s, /onClick=\{exportMd\}/);
  assert.match(s, /downloadChatMarkdown\(chat\?\.title, messages\)/, "the existing Markdown export");
  assert.match(s, /hidden=\{line === null\}/, "a section not offered here has no row");
  assert.match(s, /: line \? <span[^>]*>\{line\.text\}<\/span> : null\}/, "…and its hidden row reads nothing from it (a one-person install crashed)");
});

test("share menu: «تیم» only with someone besides the owner, and only on one's own chat", () => {
  assert.equal(teamLine(undefined, []), undefined, "still reading");
  assert.equal(teamLine([], null), undefined, "people still reading");
  assert.equal(teamLine([], [owner]), null, "a one-person install: no team row");
  assert.equal(teamLine(null, [owner, sara]), null, "someone else's chat (404)");
  assert.deepEqual(teamLine([], [owner, sara]), { text: "با کسی به اشتراک گذاشته نشده" });
  const one = teamLine([{ grantee: "*", access: "read" }], [owner, sara], () => "همهٔ تیم", () => "فقط خواندن");
  assert.deepEqual(one, { text: "با همهٔ تیم، فقط خواندن", on: true });
  assert.equal(teamLine([{ grantee: "*" }, { grantee: "u1" }], [owner, sara]).text, "با ۲ نفر یا گروه");
  assert.ok(teamLine([{ grantee: "*", access: "read" }], [owner]), "a share left over still shows, so it can be removed");
});

test("share menu: «تلگرام» with the private-share switch, or shares left from it", () => {
  assert.equal(telegramLine([], false, true), null);
  assert.equal(telegramLine([{}, {}], false, true).text, "۲ نفر · فقط می‌خوانند و یادداشت می‌گذارند");
  assert.equal(telegramLine([], true, false).text, "تلگرام شما هنوز وصل نیست");
  assert.equal(telegramLine([], true, true).on, undefined);
});
