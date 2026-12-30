import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BUNDLED_MARK, installBundledSkills, listSkills, parseFrontmatter, readSkill, skillTool, skillsPromptBlock } from "../src/skills.mjs";

// Skills for every engine (owner 2026-12-21): Claude Code reads them natively, every other engine through `skill`.
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "griffin-skills-"));
const skill = (root, name, description, extra = {}) => {
  fs.mkdirSync(path.join(root, name, "references"), { recursive: true });
  fs.writeFileSync(path.join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\nbody of ${description}\n`);
  for (const [file, text] of Object.entries(extra)) fs.writeFileSync(path.join(root, name, file), text);
};
const parse = (out) => JSON.parse(out.content[0].text);

test("parseFrontmatter: single-line, quoted and folded values", () => {
  assert.deepEqual(parseFrontmatter("---\nname: a\ndescription: \"Use it: always\"\n---\nbody"), { name: "a", description: "Use it: always" });
  assert.equal(parseFrontmatter("---\nname: b\ndescription: >\n  first line\n  second line\nlicense: x\n---\n").description, "first line second line");
  assert.deepEqual(parseFrontmatter("no front matter"), {});
});

test("listSkills: the person's skill of the same name wins over the bundled one", () => {
  const user = tmp();
  const bundled = tmp();
  skill(user, "ux-qa-gate", "mine");
  skill(bundled, "ux-qa-gate", "bundled");
  skill(bundled, "banner-creator", "banners");
  fs.mkdirSync(path.join(bundled, "not-a-skill"));
  const list = listSkills({ userDir: user, bundledDir: bundled });
  assert.deepEqual(list.map((s) => [s.name, s.description, s.source]), [["ux-qa-gate", "mine", "user"], ["banner-creator", "banners", "bundled"]]);
  // No user folder (a colleague's chain): bundled only.
  assert.deepEqual(listSkills({ userDir: null, bundledDir: bundled }).map((s) => s.description), ["banners", "bundled"]);
});

test("readSkill: SKILL.md with its file list, a reference file, and no way out of the folder", () => {
  const user = tmp();
  const bundled = tmp();
  skill(bundled, "design", "process", { "references/tokens.md": "TOKENS" });
  fs.writeFileSync(path.join(bundled, "secret.txt"), "SECRET");
  fs.symlinkSync(path.join(bundled, "secret.txt"), path.join(bundled, "design", "link.txt"));
  const main = readSkill({ userDir: user, bundledDir: bundled, name: "design" });
  assert.match(main.text, /body of process/);
  assert.deepEqual(main.files.sort(), ["link.txt", "references/tokens.md"]);
  assert.equal(readSkill({ userDir: user, bundledDir: bundled, name: "design", file: "references/tokens.md" }).text, "TOKENS");
  for (const file of ["../secret.txt", "/etc/passwd", "references/../../secret.txt", "link.txt"]) {
    assert.throws(() => readSkill({ userDir: user, bundledDir: bundled, name: "design", file }), /inside the skill folder/, file);
  }
  assert.throws(() => readSkill({ userDir: user, bundledDir: bundled, name: "../x" }), /invalid skill name/);
  assert.throws(() => readSkill({ userDir: user, bundledDir: bundled, name: "nope" }), /no skill named/);
});

test("readSkill: a long file is cut, not refused", () => {
  const bundled = tmp();
  skill(bundled, "big", "big", { "references/long.md": "x".repeat(200_000) });
  const out = readSkill({ userDir: null, bundledDir: bundled, name: "big", file: "references/long.md" });
  assert.ok(out.text.length < 130_000);
  assert.match(out.text, /truncated/);
});

test("installBundledSkills: copies where absent, refreshes its own copies, keeps the person's, removes stale ones", () => {
  const user = path.join(tmp(), "skills");
  const bundled = tmp();
  skill(bundled, "a", "v1");
  skill(bundled, "b", "bundled b");
  fs.mkdirSync(user, { recursive: true });
  skill(user, "b", "my own b");
  let done = installBundledSkills({ userDir: user, bundledDir: bundled });
  assert.deepEqual(done.installed, ["a"]);
  assert.deepEqual(done.kept, ["b"]);
  assert.ok(fs.existsSync(path.join(user, "a", BUNDLED_MARK)));
  assert.match(fs.readFileSync(path.join(user, "b", "SKILL.md"), "utf8"), /my own b/);
  // A new image: a changes, a skill disappears.
  skill(bundled, "a", "v2");
  skill(bundled, "c", "c");
  done = installBundledSkills({ userDir: user, bundledDir: bundled });
  assert.match(fs.readFileSync(path.join(user, "a", "SKILL.md"), "utf8"), /v2/);
  fs.rmSync(path.join(bundled, "c"), { recursive: true });
  done = installBundledSkills({ userDir: user, bundledDir: bundled });
  assert.deepEqual(done.removed, ["c"]);
  assert.ok(fs.existsSync(path.join(user, "b")), "the person's own skill stays");
  assert.equal(listSkills({ userDir: user, bundledDir: bundled }).find((s) => s.name === "a").source, "bundled");
});

test("skill tool: lists and reads; errors come back as tool errors", async () => {
  const bundled = tmp();
  skill(bundled, "design", "the design process");
  const tool = skillTool({ userDir: null, bundledDir: bundled });
  assert.deepEqual(parse(await tool.execute({})).skills, [{ name: "design", description: "the design process", source: "bundled" }]);
  assert.match(parse(await tool.execute({ name: "design" })).text, /# design/);
  const bad = await tool.execute({ name: "design", file: "../../etc/passwd" });
  assert.equal(bad.isError, true);
});

test("skillsPromptBlock: names and one line each, capped", () => {
  const list = Array.from({ length: 35 }, (_, i) => ({ name: `s${i}`, description: `does ${i}` }));
  const block = skillsPromptBlock(list, 30);
  assert.match(block, /- s0 — does 0/);
  assert.doesNotMatch(block, /- s31/);
  assert.match(block, /and 5 more/);
  assert.equal(skillsPromptBlock([]), "");
});

test("a bundled skill turned off leaves every list and the Claude folder; the person's own of that name stays", () => {
  const user = tmp();
  const bundled = tmp();
  skill(bundled, "design", "bundled design");
  skill(bundled, "qa", "bundled qa");
  skill(user, "mine", "the person's own");
  installBundledSkills({ userDir: user, bundledDir: bundled });
  const off = new Set(["design"]);
  const done = installBundledSkills({ userDir: user, bundledDir: bundled, off });
  assert.deepEqual(done.removed, ["design"]);
  assert.equal(fs.existsSync(path.join(user, "design")), false);
  assert.deepEqual(listSkills({ userDir: user, bundledDir: bundled, off }).map((s) => s.name).sort(), ["mine", "qa"]);
  assert.throws(() => readSkill({ userDir: user, bundledDir: bundled, off, name: "design" }));
  // On again: the copy comes back.
  installBundledSkills({ userDir: user, bundledDir: bundled, off: new Set() });
  assert.equal(fs.existsSync(path.join(user, "design", "SKILL.md")), true);
  // A person's own skill named like a bundled one is never removed by the switch.
  skill(user, "qa2", "own");
  assert.equal(listSkills({ userDir: user, bundledDir: bundled, off: new Set(["qa2"]) }).some((s) => s.name === "qa2"), true);
});
