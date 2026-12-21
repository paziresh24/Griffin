// The notices are the server's (apps/server/test/notices.test.mjs): the page fetches the list and only
// says each one in its language. Nothing here may decide which notices exist again.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as notices from "../src/notices.js";

const NOW = Date.parse("2026-12-21T09:00:00Z");

test("notices.js no longer builds, filters or closes notices: only their words", () => {
  assert.deepEqual(Object.keys(notices).sort(), ["LEGACY_ANNOUNCEMENT_KEY", "NOTICES_EVENT", "TWO_STEP_EVENT", "noticeText"]);
  const store = fs.readFileSync(new URL("../src/components/Notices.jsx", import.meta.url), "utf8");
  assert.match(store, /api\(`\/api\/notices/);
  assert.doesNotMatch(store, /\/api\/(engines\/alerts|host|integrations|announcement|update|settings\/nudge|auth\/2fa)\b/, "the bell reads no source of its own");
});

test("each kind the server sends reads as a short title, one line and its action", () => {
  const said = (n) => notices.noticeText(n);
  assert.equal(said({ kind: "setup" }).label, "وصل کردن مدل");
  const limit = said({ kind: "engine", data: { id: "c", name: "C", state: "limited", until: NOW + 3600_000, meanwhile: "B" } });
  assert.equal(limit.title, "یک حساب به سقف مصرف رسید");
  assert.match(limit.body, /^C · ساعت .* دوباره کار می‌کند$/);
  assert.equal(said({ kind: "engine", data: { none: true } }).title, "هیچ موتوری آماده نیست");
  assert.equal(said({ kind: "host", data: { key: "disk", percent: 91 } }).title, "دیسک سرور دارد پر می‌شود");
  assert.equal(said({ kind: "integration", data: { kind: "telegram_bot", name: "پشتیبانی" } }).title, "ربات تلگرام وصل نیست");
  assert.deepEqual(said({ kind: "announcement", data: { text: "سرور امشب\nده دقیقه قطع است" } }), { title: "سرور امشب", body: "ده دقیقه قطع است", label: "" });
  assert.equal(said({ kind: "update", data: { changes: 3 } }).body, "۳ تغییر");
  for (const kind of ["setup", "engine", "host", "integration", "update", "tip", "2fa", "push"]) {
    const w = said({ kind, data: kind === "engine" ? { none: true } : kind === "tip" ? { title: "x" } : {} });
    assert.ok(w.title.split(/\s+/).length <= 6, `short title: ${w.title}`);
  }
  assert.equal(said({ kind: "something-newer" }), null, "an unknown kind from a newer server is skipped");
});
