import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { lastCheckKey } from "../src/design-check.mjs";
import { critiquePrompt, critiqueReport, designCritiqueTool, knownVision, ownerTask, parseCritique } from "../src/design-critique.mjs";

// design_critique: the reviewer sees the screenshots, the brief and the owner's own words — never the builder's.
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-dcr-")));
const parse = (out) => JSON.parse(out.content[0].text);

test("parseCritique: fenced or bare JSON, severities clamped; prose kept raw", () => {
  const p = parseCritique('Here:\n```json\n{"scores":{"spacing":1},"findings":[{"item":"spacing","severity":"major","objective":true,"where":"1, card","detail":"uneven insets"},{"item":"x","severity":"weird"}],"verdict":"almost"}\n```');
  assert.equal(p.findings.length, 2);
  assert.equal(p.findings[1].severity, "minor");
  assert.match(critiqueReport(p, { reviewer: "GLM (glm)", sameVendor: false }).split("\n")[0], /^design_critique: 0 blocking, 1 major, 1 minor — reviewer: GLM \(glm\) \(another vendor\)$/);
  assert.match(critiqueReport(parseCritique("looks fine"), { reviewer: "Claude", sameVendor: true }), /^design_critique: 0 blocking \(unparsed answer\).*same vendor/);
});

test("critiquePrompt: the checklist and the owner's task, nothing else", () => {
  const prompt = critiquePrompt({ task: "یک صفحهٔ ورود بساز", shots: ["375x812-light.png"] });
  for (const item of ["hierarchy", "primary-action", "rtl-locale", "meta-text", "consistency"]) assert.match(prompt, new RegExp(`- ${item}:`));
  assert.match(prompt, /یک صفحهٔ ورود بساز/);
});

test("design_critique: reviews the last check's screenshots with the owner's own words", async () => {
  const store = openStore(path.join(tmp(), "db.sqlite"));
  const root = tmp();
  const out = tmp();
  const chat = store.createChat({ title: "t" });
  store.appendEvent(chat.id, null, "user", { text: "صفحهٔ قیمت‌ها را بساز", ownerText: true });
  store.appendEvent(chat.id, null, "user", { text: "a colleague's note", from: { kind: "peer" } });
  fs.mkdirSync(path.join(out, chat.id, "1"), { recursive: true });
  const shot = path.join(out, chat.id, "1", "375x812-light.png");
  fs.writeFileSync(shot, Buffer.from("89504e47", "hex"));
  let asked = null;
  const ask = async (prompt, images) => {
    asked = { prompt, images };
    return { text: '{"scores":{},"findings":[],"verdict":"ok"}', reviewer: "GLM (glm)", sameVendor: false };
  };
  const tool = designCritiqueTool({ store, chatId: chat.id, roots: [root], outRoot: out, ask });
  assert.match(parse(await tool.execute({})).report, /^design_critique: unavailable — no screenshots/);
  store.setKv(lastCheckKey(chat.id), { shots: [shot] });
  const result = parse(await tool.execute({ task: "the builder's own version" }));
  assert.match(result.report, /^design_critique: 0 blocking/);
  assert.match(asked.prompt, /صفحهٔ قیمت‌ها را بساز/);
  assert.doesNotMatch(asked.prompt, /builder's own version|colleague/);
  assert.equal(asked.images.length, 1);
  // Images only from the workspace or this chat's own screenshots.
  assert.equal((await tool.execute({ images: ["/etc/hostname"] })).isError, true);
  fs.mkdirSync(path.join(out, "other-chat"), { recursive: true });
  fs.writeFileSync(path.join(out, "other-chat", "x.png"), "x");
  assert.equal((await tool.execute({ images: [path.join(out, "other-chat", "x.png")] })).isError, true);
  // No engine that can look at images: said plainly, the gate does not loop on it.
  const none = designCritiqueTool({ store, chatId: chat.id, roots: [root], outRoot: out, ask: async () => null });
  assert.match(parse(await none.execute({})).report, /^design_critique: unavailable/);
});

test("knownVision and ownerTask: only models that read pictures; a member's own typed words count", () => {
  assert.equal(knownVision("claude", ""), true);
  assert.equal(knownVision("openai", "gpt-5.4"), true);
  assert.equal(knownVision("zai", "glm-5.3"), false);
  assert.equal(knownVision("openai", ""), false);
  const store = openStore(path.join(tmp(), "db.sqlite"));
  const chat = store.createChat({ title: "t" });
  store.appendEvent(chat.id, null, "user", { text: "member's task", typed: true });
  store.appendEvent(chat.id, null, "user", { text: "a subtask report" });
  assert.equal(ownerTask(store, chat.id), "member's task");
});
