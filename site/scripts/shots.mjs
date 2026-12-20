// Real UI screenshots for the landing page, from a Griffin running in demo mode. Never fake UI.
//   1. From the repo root: npm ci && npm run build
//      GRIFFIN_ASSISTANT_NAME=Griffin GRIFFIN_DEMO=1 GRIFFIN_AUTH=off GRIFFIN_DATA=$(mktemp -d) \
//        GRIFFIN_WORKSPACE=$(mktemp -d) PORT=3199 node apps/server/src/index.mjs
//   2. In site/: CHROME=/path/to/chrome npm run shots   (writes src/shots/{en,fa}-*.webp), then npm run build
// Each chat is renamed through the API to the title a real engine would have given it (demo titles are fixed).
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OUT = fileURLToPath(new URL("../src/shots/", import.meta.url));
const BASE = process.env.GRIFFIN_URL || "http://127.0.0.1:3199/";
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });

// PNG from Chrome -> WebP through the page's own canvas encoder: no image tooling needed.
async function save(pg, name, clip) {
  const png = await pg.screenshot(clip ? { clip } : {});
  const b64 = await pg.evaluate(async (src) => {
    const img = new Image(); img.src = "data:image/png;base64," + src; await img.decode();
    const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
    c.getContext("2d").drawImage(img, 0, 0); return c.toDataURL("image/webp", 0.86).split(",")[1];
  }, png.toString("base64"));
  writeFileSync(OUT + name + ".webp", Buffer.from(b64, "base64"));
  console.log("saved", name);
}

async function open(lang, phone) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: 2,
    colorScheme: "dark", locale: lang === "fa" ? "fa-IR" : "en-US", isMobile: phone, hasTouch: phone });
  await ctx.addInitScript((l) => localStorage.setItem("griffin.lang", l), lang);
  const pg = await ctx.newPage();
  await pg.goto(BASE, { waitUntil: "domcontentloaded" });
  await pg.waitForTimeout(1500);
  return { ctx, pg };
}

// No engine is connected in demo mode, so the setup wizard opens first: close it ("close for now").
async function closeSetup(pg, lang, phone) {
  const w = phone ? 390 : 1440;
  await pg.mouse.click(lang === "fa" ? 38 : w - 38, 38);
  await pg.waitForTimeout(600);
  await pg.locator("button").filter({ hasText: lang === "fa" ? /ببند/ : /Close for now/ }).first().click({ timeout: 3000 }).catch(() => {});
  await pg.waitForTimeout(800);
}

async function dismissNags(pg) {
  for (const t of ["Turn on notifications", "Turn on two-step sign-in", "اعلان را روشن کنید", "ورود دومرحله‌ای را روشن کنید"])
    await pg.locator(`text=${t}`).first().locator("xpath=ancestor::*[.//button][1]").locator("button").last().click({ timeout: 400 }).catch(() => {});
}

async function ask(pg, text, title, waitMs) {
  await pg.goto(BASE + "#/", { waitUntil: "domcontentloaded" });
  await pg.waitForTimeout(800);
  for (let tries = 0; tries < 3 && !/[0-9a-f-]{36}/.test(pg.url()); tries++) {
    const ta = pg.locator("textarea:visible").first();
    await ta.click(); await ta.fill(text); await pg.keyboard.press("Enter");
    await pg.waitForTimeout(1500);
  }
  await pg.waitForTimeout(waitMs);
  const id = (pg.url().match(/[0-9a-f-]{36}/) || [])[0];
  if (id) await pg.evaluate(({ id, title }) => fetch("/api/chats/" + id, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) }), { id, title });
  await pg.waitForTimeout(700);
  await dismissNags(pg);
  await pg.waitForTimeout(400);
}

const T = {
  en: { cap: ["What can you do for my team?", "What Griffin can do"], chart: ["Draw a chart of yesterday's activity", "Activity chart"], ask: ["Ask me a question before sending the weekly summary", "Weekly summary"] },
  fa: { cap: ["چه کارهایی از دستت برمی‌آید؟", "کارهایی که از دستیار برمی‌آید"], chart: ["نمودار فعالیت دیروز را بکش", "نمودار فعالیت دیروز"], ask: ["قبل از ارسال خلاصه یک سؤال دارم", "خلاصهٔ هفتگی"] },
};

// Each language starts from an empty chat list: earlier chats are archived (not deleted) first.
async function archiveAll() {
  const { chats } = await (await fetch(BASE + "api/chats")).json();
  for (const c of chats) await fetch(BASE + "api/chats/" + c.id, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ archived: true }) });
}

for (const lang of ["en", "fa"]) {
  await archiveAll();
  { const { ctx, pg } = await open(lang, false); await save(pg, `${lang}-setup`); await ctx.close(); }
  const { ctx, pg } = await open(lang, false);
  await closeSetup(pg, lang, false);
  await ask(pg, ...T[lang].cap, 9000); await save(pg, `${lang}-chat`);
  // Spotlights show the conversation pane only (the sidebar is in the hero shot): x 322..1440 in LTR, mirrored in RTL.
  const pane = (height) => ({ x: lang === "fa" ? 0 : 322, y: 0, width: 1118, height });
  await ask(pg, ...T[lang].chart, 9000); await save(pg, `${lang}-chart`, pane(720));
  await ask(pg, ...T[lang].ask, 5000); await save(pg, `${lang}-approve`, pane(520));
  await ctx.close();
  { const { ctx, pg } = await open(lang, true);
    await closeSetup(pg, lang, true);
    await pg.getByText(T[lang].chart[1], { exact: true }).locator("visible=true").first().click();
    await pg.waitForTimeout(2500); await save(pg, `${lang}-phone`); await ctx.close(); }
}
await browser.close();
