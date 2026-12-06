// slash-commands.mjs: the engine-neutral «/» list — a repo's command files read from disk, so the
// composer's «/» menu and a sent «/command» work on every engine, not just the Claude one.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoCommands, publicCommands, expandSlash } from "../src/slash-commands.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slash-"));
const write = (rel, text) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

test("repo commands: front-matter read, .griffin folder works, one alphabetical list", () => {
  write(".claude/commands/sync-memory.md", "---\ndescription: Sync the vault\nargument-hint: [note]\n---\nPlease sync the vault. $ARGUMENTS");
  write(".claude/commands/setup.md", "Run the setup steps.");
  write(".griffin/commands/deploy.md", "---\ndescription: Deploy the app\n---\nShip it: $1");
  write(".claude/skills/lint/SKILL.md", "---\ndescription: Lint everything\n---\nLint the repo.");
  write(".claude/commands/ignored.txt", "not a command");
  const list = repoCommands(dir);
  assert.deepEqual(list.map((c) => c.name), ["deploy", "lint", "setup", "sync-memory"]);
  assert.equal(list[3].description, "Sync the vault");
  assert.equal(list[3].argumentHint, "[note]");
  assert.equal(list[0].body, "Ship it: $1");
  assert.deepEqual(publicCommands(list), [
    { name: "deploy", description: "Deploy the app", argumentHint: "" },
    { name: "lint", description: "Lint everything", argumentHint: "" },
    { name: "setup", description: "", argumentHint: "" },
    { name: "sync-memory", description: "Sync the vault", argumentHint: "[note]" },
  ]);
});

test("expandSlash: $ARGUMENTS and positional args; unknown or bare text passes through", () => {
  const out = expandSlash("/sync-memory note about p24core", dir);
  assert.ok(out.includes("Please sync the vault. note about p24core"));
  const pos = expandSlash("/deploy staging", dir);
  assert.ok(pos.includes("Ship it: staging"));
  // a command with no placeholder: args appended
  const plain = expandSlash("/setup now", dir);
  assert.ok(plain.includes("Run the setup steps.") && plain.includes("now"));
  assert.equal(expandSlash("/nope x", dir), null);
  assert.equal(expandSlash("hello there", dir), null);
  assert.equal(expandSlash("/sync-memory", null), null);
});

test("repoCommands of a folder without commands is empty; case-insensitive name match", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "slash-empty-"));
  assert.deepEqual(repoCommands(empty), []);
  assert.equal(expandSlash("/SYNC-MEMORY hi", dir).includes("hi"), true);
});
