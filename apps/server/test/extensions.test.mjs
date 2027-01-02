import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compatible, createExtensions, parseExtension } from "../src/extensions/registry.mjs";
import { listSkills, readSkill } from "../src/skills.mjs";
import { expandExtensionSlash, extensionCommands } from "../src/slash-commands.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "griffin-ext-"));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

// A Claude Code plugin as it is published: manifest, a skill, a command file, a manifest command,
// an agent (listed for later), an MCP server (run through the broker), an LSP server (not taken).
function plugin(root, { name = "review-kit", engines = "" } = {}) {
  write(
    path.join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name,
      version: "1.2.0",
      description: "Review   helpers",
      author: { name: "Someone" },
      commands: { quick: { content: "Quick look at $ARGUMENTS", description: "quick" } },
      lspServers: "./.lsp.json",
    }),
  );
  write(path.join(root, "skills", "code-review", "SKILL.md"), "---\nname: code-review\ndescription: Review a diff carefully\n---\nRead the diff, then …\n");
  write(path.join(root, "commands", "review.md"), "---\ndescription: Review the branch\nargument-hint: <branch>\n---\nReview branch $1 against main.\n");
  write(path.join(root, "agents", "reviewer.md"), "---\nname: reviewer\n---\nYou review.\n");
  write(path.join(root, ".mcp.json"), JSON.stringify({ mcpServers: { gh: { command: "gh-mcp" } } }));
  if (engines) write(path.join(root, "griffin", "extension.json"), JSON.stringify({ engines: { griffin: engines } }));
  return root;
}

test("parseExtension reads a Claude Code plugin as it is: what Griffin takes, runs later, or does not take", async () => {
  const ext = parseExtension(plugin(tmp()));
  assert.equal(ext.id, "review-kit");
  assert.equal(ext.version, "1.2.0");
  assert.equal(ext.description, "Review helpers");
  assert.deepEqual(ext.skills.map((s) => s.name), ["code-review"]);
  assert.deepEqual(ext.commands.map((c) => c.name).sort(), ["quick", "review"]);
  assert.deepEqual(ext.later, ["agents"]);
  assert.deepEqual(ext.mcpServers, [{ name: "gh", type: "stdio", command: "gh-mcp", args: [], env: {} }]);
  assert.deepEqual(ext.unsupported, ["lspServers"]);
});

test("parseExtension refuses a name that could escape its folder or clash", async () => {
  const dir = tmp();
  write(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "../evil" }));
  assert.throws(() => parseExtension(dir), { code: "invalid" });
  const bad = tmp();
  write(path.join(bad, ".claude-plugin", "plugin.json"), "{ not json");
  assert.throws(() => parseExtension(bad), { code: "invalid" });
});

test("compatible: >=x.y.z, an exact version, or nothing", async () => {
  assert.equal(compatible("", "0.4.0"), true);
  assert.equal(compatible(">=0.4.0", "0.4.0"), true);
  assert.equal(compatible(">=0.4.0", "0.10.1"), true);
  assert.equal(compatible(">=0.5.0", "0.4.9"), false);
  assert.equal(compatible("0.4.0", "0.4.1"), false);
  assert.equal(compatible(">=0.4.0", "dev"), false);
});

test("an install keeps extensions apart: install, enable, list with built-ins, names carry the id, remove", async () => {
  const data = tmp();
  const exts = createExtensions({ dataDir: data, version: "0.4.0", builtins: () => [{ id: "jobs", name: "Jobs", kind: "module" }] });
  const src = plugin(tmp());
  const ext = await exts.install({ path: src });
  assert.equal(ext.enabled, true);
  assert.deepEqual(ext.source, { path: src, dev: true });
  assert.deepEqual(exts.list().map((e) => [e.id, Boolean(e.builtin)]), [["jobs", true], ["review-kit", false]]);
  assert.deepEqual(exts.skillRoots().map((s) => s.name), ["review-kit:code-review"]);
  assert.deepEqual(exts.commandFiles().map((c) => c.name).sort(), ["review-kit:quick", "review-kit:review"]);

  await assert.rejects(exts.install({ path: src }), { code: "exists" });
  assert.equal((await exts.install({ path: src, replace: true })).id, "review-kit");

  exts.setEnabled("review-kit", false);
  assert.deepEqual(exts.skillRoots(), [], "a switched-off extension brings nothing");
  assert.equal(exts.setEnabled("nope", true), null);
  exts.setEnabled("review-kit", true);

  assert.equal(exts.remove("review-kit"), true);
  assert.deepEqual(exts.installed(), []);
  assert.equal(exts.remove("../x"), false);
});

test("an extension this core cannot run is never installed", async () => {
  const exts = createExtensions({ dataDir: tmp(), version: "0.4.0" });
  await assert.rejects(exts.install({ path: plugin(tmp(), { engines: ">=0.9.0" }) }), /needs Griffin >=0.9.0/);
  assert.equal((await exts.install({ path: plugin(tmp(), { engines: ">=0.4.0" }) })).compatible, true);
});

test("a git install takes an https address and a full commit id only (no moving branch)", async () => {
  const exts = createExtensions({ dataDir: tmp(), version: "0.4.0" });
  await assert.rejects(exts.install({ url: "git@github.com:a/b.git", sha: "a".repeat(40) }), /https/);
  await assert.rejects(exts.install({ url: "https://github.com/a/b.git", sha: "main" }), /40-character/);
});

test("extension skills reach the skill tool as <id>:<skill> and never shadow a skill of the same short name", async () => {
  const data = tmp();
  const exts = createExtensions({ dataDir: data, version: "0.4.0" });
  await exts.install({ path: plugin(tmp()) });
  const bundled = tmp();
  write(path.join(bundled, "code-review", "SKILL.md"), "---\ndescription: the bundled one\n---\nx\n");
  const list = listSkills({ userDir: null, bundledDir: bundled, extra: exts.skillRoots() });
  assert.deepEqual(list.map((s) => [s.name, s.source]), [["code-review", "bundled"], ["review-kit:code-review", "extension"]]);
  const read = readSkill({ userDir: null, bundledDir: bundled, extra: exts.skillRoots(), name: "review-kit:code-review" });
  assert.match(read.text, /Read the diff/);
});

test("extension commands expand on any engine, from a file or from the manifest", async () => {
  const exts = createExtensions({ dataDir: tmp(), version: "0.4.0" });
  await exts.install({ path: plugin(tmp()) });
  const list = exts.commandFiles();
  assert.deepEqual(extensionCommands(list).find((c) => c.name === "review-kit:review").argumentHint, "<branch>");
  assert.match(expandExtensionSlash("/review-kit:review feat-x", list), /Review branch feat-x against main/);
  assert.match(expandExtensionSlash("/review-kit:quick the login page", list), /Quick look at the login page/);
  assert.equal(expandExtensionSlash("/review feat-x", list), null, "a bare name is not an extension command");
  assert.equal(expandExtensionSlash("hello", list), null);
});

test("a plugin in a folder of a repo installs from that folder (a marketplace's git-subdir entry)", async () => {
  const exts = createExtensions({ dataDir: tmp(), version: "0.4.0" });
  const repo = tmp();
  plugin(path.join(repo, "plugins", "review-kit"));
  const ext = await exts.install({ path: repo, subdir: "./plugins/review-kit" });
  assert.equal(ext.id, "review-kit");
  assert.deepEqual(ext.skills.map((s) => s.name), ["code-review"]);
  await assert.rejects(exts.install({ path: repo, subdir: "../../etc" }), /no folder/);
  await assert.rejects(exts.install({ path: repo, subdir: "plugins/none" }), /no folder/);
});

test("what an extension asks of the install: settings and keys, permissions, the servers it connects to", async () => {
  const root = tmp();
  write(path.join(root, ".claude-plugin", "plugin.json"), JSON.stringify({
    name: "tickets",
    userConfig: {
      TEAM: { type: "string", title: "Team", description: "Which team", default: "ops" },
      API_TOKEN: { type: "string", title: "API token", sensitive: true, required: true, default: "never-shown" },
      "bad key": { type: "string" },
    },
    mcpServers: { gitlab: { url: "https://gitlab.example.com/mcp" }, local: { command: "/usr/bin/tickets-mcp" } },
  }));
  write(path.join(root, "skills", "triage", "SKILL.md"), "---\ndescription: triage\n---\nTeam ${user_config.TEAM}, token ${user_config.API_TOKEN}, files in ${CLAUDE_PLUGIN_ROOT}/x, ${OTHER}.\n");
  write(path.join(root, "griffin", "extension.json"), JSON.stringify({ permissions: { tools: ["gitlab_mr"], hosts: "api.example.com", ai: true } }));
  const ext = parseExtension(root);
  assert.deepEqual(ext.userConfig.map((c) => [c.key, c.sensitive, c.default]), [["TEAM", false, "ops"], ["API_TOKEN", true, undefined]]);
  assert.deepEqual(ext.permissions, { tools: ["gitlab_mr"], hosts: ["api.example.com"], pages: [], ai: true, jobs: false });
  assert.deepEqual(ext.connects, [{ name: "gitlab", url: "https://gitlab.example.com/mcp" }, { name: "local", command: "tickets-mcp" }]);

  const exts = createExtensions({ dataDir: tmp(), version: "0.4.0" });
  const installed = await exts.install({ path: root });
  // A secret setting never lands in the extension's state; a plain one does.
  assert.throws(() => exts.setConfig("tickets", { API_TOKEN: "x" }), /not a setting/);
  assert.equal(exts.setConfig("tickets", { TEAM: "billing" }).config.TEAM, "billing");
  const read = readSkill({ userDir: null, bundledDir: tmp(), extra: exts.skillRoots(), name: "tickets:triage" });
  assert.equal(read.text.trim().split("\n").pop(), `Team billing, token \${user_config.API_TOKEN}, files in ${path.join(path.dirname(installed.dir), "tickets")}/x, \${OTHER}.`);
  // Back to its default when cleared.
  exts.setConfig("tickets", { TEAM: "" });
  assert.match(readSkill({ userDir: null, bundledDir: tmp(), extra: exts.skillRoots(), name: "tickets:triage" }).text, /Team ops,/);
});

test("MCP servers: plugin.json paths or .mcp.json; a ${NAME} key not in userConfig becomes a secret setting", () => {
  const dir = tmp();
  write(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "gh-kit", mcpServers: "./servers.json", userConfig: { owner: { title: "Owner" } } }));
  write(path.join(dir, "servers.json"), JSON.stringify({ mcpServers: {
    github: { type: "http", url: "https://api.example.com/mcp/", headers: { Authorization: "Bearer ${GITHUB_PAT}", "X-Owner": "${user_config.owner}" } },
    local: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/s.js"], env: { REGION: "${REGION:-eu}" } },
    broken: { args: ["no command"] },
  } }));
  const ext = parseExtension(dir);
  assert.deepEqual(ext.mcpServers.map((s) => [s.name, s.type]), [["github", "http"], ["local", "stdio"]]);
  assert.deepEqual(ext.userConfig.map((c) => [c.key, c.sensitive, Boolean(c.implied)]), [["owner", false, false], ["GITHUB_PAT", true, true], ["REGION", true, true]]);
  assert.deepEqual(ext.connects, [{ name: "github", url: "https://api.example.com/mcp/" }, { name: "local", command: "node" }]);
});
