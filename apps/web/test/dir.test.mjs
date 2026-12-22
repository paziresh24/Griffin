import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { cleanMarkdownText, isRtlText, normalizeRtlWrappers, textDir } from "../src/dir.js";

test("any Persian forces rtl even when the line starts with Latin", () => {
  assert.equal(textDir("GitLab پروداکشن الان حدود ۱۵ گیگ مموری می‌خورد"), "rtl");
  assert.equal(textDir("## مصرف منابع\n\nالان عادی است."), "rtl");
  assert.equal(textDir("Failed: اتصال برقرار نشد"), "rtl");
  assert.equal(isRtlText("مموری (GiB)"), true);
});

test("pure English stays ltr", () => {
  assert.equal(textDir("Failed to connect to api.cursor.com"), "ltr");
  assert.equal(textDir("namespace/gitlab pod restart"), "ltr");
});

test("empty / digits alone stay auto", () => {
  assert.equal(textDir(""), "auto");
  assert.equal(textDir("42"), "auto");
});

test("an English sentence that quotes Persian stays ltr; Persian full of English names stays rtl", () => {
  assert.equal(textDir("The narration panel («روایت») is still English, so I'll fix Work.jsx."), "ltr");
  assert.equal(textDir('The user wants "فارسی" text right-aligned.'), "ltr");
  assert.equal(textDir("Checking the روایت panel and the alignment in Work.jsx now"), "ltr");
  assert.equal(textDir("namespace profile-app روی east هنوز pod های crashloop داره"), "rtl");
  assert.equal(textDir("`kubectl get pods -n profile-app --context east` را زدم"), "rtl");
  assert.equal(textDir("GitLab MR !54 merge شد"), "rtl");
  assert.equal(textDir("«روایت»"), "rtl");
  assert.equal(textDir("See [سند](https://example.com/docs) for details on the setup"), "ltr");
});

test("cleanMarkdownText collapses runaway exact message repeats without touching normal prose, and textDir stays fast on huge text", () => {
  const block = "<div dir=\"rtl\">\n\n**مستقر شد و همه چیز سالم است.**\n\n- نسخهٔ زنده روی `prod` با وضعیت `ok: true` بالا آمده است و همهٔ تست‌های سلامت سبز هستند.\n\n</div>";
  assert.ok(block.length >= 120);
  const repeated = block.repeat(822);
  const t0 = performance.now();
  assert.equal(cleanMarkdownText(repeated), block);
  assert.ok(performance.now() - t0 < 50, "690 KB exact repeat collapses in milliseconds");

  const normal = `${block}\n\nبخش دوم با توضیح متفاوت که نباید حذف شود.`;
  assert.equal(cleanMarkdownText(normal), normal);
  assert.equal(cleanMarkdownText("سلام ".repeat(10)), "سلام ".repeat(10), "short repeats stay untouched");

  const huge = `گزارش وضعیت سیستم:\n${"code_line = 12345;\n".repeat(15_000)}`;
  const t1 = performance.now();
  assert.equal(textDir(huge), "ltr");
  assert.ok(performance.now() - t1 < 50, "textDir bounds its regex sample on huge text");
});

test("normalizeRtlWrappers separates <div dir=\"rtl\"> from markdown so CommonMark parses the first line", () => {
  const broken = '<div dir="rtl">**طرح تازه روی [org.example.com](https://org.example.com) منتشر شد.**\n\n- مورد اول\n- مورد دوم</div>';
  const fixed = normalizeRtlWrappers(broken);
  assert.equal(
    fixed,
    '<div dir="rtl">\n\n**طرح تازه روی [org.example.com](https://org.example.com) منتشر شد.**\n\n- مورد اول\n- مورد دوم\n\n</div>'
  );
  assert.equal(normalizeRtlWrappers(fixed), fixed, "idempotent");
  assert.equal(cleanMarkdownText(broken), fixed, "cleanMarkdownText applies wrapper fix");

  const singleLine = '<div dir="rtl">**سلام**</div>';
  assert.equal(normalizeRtlWrappers(singleLine), '<div dir="rtl">\n\n**سلام**\n\n</div>');

  const streaming = '<div dir="rtl">**در حال نوشتن';
  assert.equal(normalizeRtlWrappers(streaming), '<div dir="rtl">\n\n**در حال نوشتن');

  const fenced = '```html\n<div dir="rtl">**not md**</div>\n```';
  assert.equal(normalizeRtlWrappers(fenced), fenced, "fenced code stays untouched");

  const inline = 'مثال: `<div dir="rtl">**x**</div>` تمام.';
  assert.equal(normalizeRtlWrappers(inline), inline, "inline code stays untouched");

  const nested = '<div dir="rtl">**بیرونی**\n\n<div class="box">متن داخلی</div>\n\nادامه</div>';
  assert.equal(
    normalizeRtlWrappers(nested),
    '<div dir="rtl">\n\n**بیرونی**\n\n<div class="box">متن داخلی</div>\n\nادامه\n\n</div>',
    "non-RTL inner </div> does not get treated as RTL wrapper close"
  );
});

test("normalizeRtlWrappers leaves a wrapper inside a list item or a quote alone", () => {
  for (const md of [
    '- آیتم\n  <div dir="rtl">x</div>\n- دوم',
    '- <div dir="rtl">**x**</div>\n- دوم',
    '1. <div dir="rtl">\n   متن\n   </div>\n2. دوم',
    '> <div dir="rtl">\n> نقل\n> </div>',
    '> <div dir="rtl">نقل</div>\n> ادامه',
    'متن <div dir="rtl">وسط خط</div> ادامه',
  ]) assert.equal(normalizeRtlWrappers(md), md, md);
});

test("normalizeRtlWrappers closes a top-level wrapper that ends a list item or a quote", () => {
  assert.equal(normalizeRtlWrappers('<div dir="rtl">\n\n- اول\n- دوم</div>'), '<div dir="rtl">\n\n- اول\n- دوم\n\n</div>');
  assert.equal(normalizeRtlWrappers('<div dir="rtl">\n\n> نقل</div>\nبعد'), '<div dir="rtl">\n\n> نقل\n\n</div>\n\nبعد');
});

test("normalizeRtlWrappers leaves a fence that is still streaming alone", () => {
  const streaming = 'نمونه:\n\n```html\n<div dir="rtl">\n**x**';
  assert.equal(normalizeRtlWrappers(streaming), streaming);
  const indented = 'نمونه:\n\n  ~~~\n<div dir="rtl">\n  ~~~\n';
  assert.equal(normalizeRtlWrappers(indented), indented);
});

test("no CSS selector list mixes :dir() with another selector (an old browser would drop them all)", () => {
  const css = fs.readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const mixed = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((selector) => !selector.startsWith("@") && selector.includes(":dir(") && /,(?![^()]*\))/.test(selector));
  assert.deepEqual(mixed, []);
});
