// Every badge's number is in the UI language's digits (owner 2026-12-21: «شمارنده بغل نوتیف ها هم عددش
// فارسی نیست»): the bell showed «9+». A badge (class g-badge, or a board count) renders its number through
// badgeText()/num() from i18n.js, never a raw count, String(n) or a Latin «9+» literal.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { badgeText } from "../src/i18n.js";
import { inboxRow } from "../src/shell-parts.js";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.jsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));

test("badgeText: nothing for zero, Persian digits, capped", () => {
  assert.equal(badgeText(0), "");
  assert.equal(badgeText(undefined), "");
  assert.equal(badgeText(3), "۳");
  assert.equal(badgeText(12), "۹+");
  assert.equal(badgeText(42, 99), "۴۲");
  assert.equal(badgeText(250, 99), "۹۹+");
  assert.equal(inboxRow({ mode: "inbox", chatId: "c", pending: 7 }).badge, "۷");
});

test("every badge renders its number through badgeText()/num()", () => {
  const bad = [];
  let badges = 0;
  for (const file of files(src)) {
    const text = fs.readFileSync(file, "utf8");
    const name = path.relative(src, file);
    if (/["'`]9{1,2}\+["'`]/.test(text)) bad.push(`${name}: a Latin «9+» literal`);
    for (const m of text.matchAll(/className=[{"`][^>]*\b(g-badge|g-nova-board-count)\b[^>]*>([\s\S]*?)<\/span>/g)) {
      badges += 1;
      const body = m[2].trim();
      if (!/^\{(badgeText|num|fa)\(/.test(body) && !/^\{row\.badge\}$/.test(body)) bad.push(`${name}: ${body.slice(0, 60)}`);
    }
  }
  assert.deepEqual(bad, []);
  // NoticeBell, NavButton, NavCount, CountBadge, the menu badge, both inbox rows, the board counts.
  assert.ok(badges >= 8, `found only ${badges} badges: did the class change?`);
});
