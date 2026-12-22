import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { interactiveProfile, securityProfileOf, ACCOUNT_KINDS } from "../src/providers/ids.mjs";
import { ownerHost } from "../src/providers/host-spawn.mjs";
import { createLocalTools } from "../src/providers/local-tools.mjs";
import { guardPlanTools } from "../src/providers/plan-mode-guard.mjs";
import { nativeAccessOf } from "../src/providers/acp-core.mjs";
import { toCursorOptions } from "../src/providers/cursor.mjs";

const owner = { rootCaller: "owner", shell: true, target: {}, mode: "auto" };
// ownerHost's `isolated` is the run's profile OR the account's own (index.mjs accountIsolated).
const hostFor = (base, opts) => ownerHost({ ...owner, ...opts, isolated: base === "isolated" || interactiveProfile(base, { ...owner, ...opts }) === "isolated" });

test("trusted accounts of every kind follow the composer mode in attended owner chats", () => {
  for (const kind of ACCOUNT_KINDS) {
    const base = securityProfileOf({ kind, config: { securityProfile: "trusted" } });
    for (const mode of ["agent", "auto", "ask", "edits", "plan"]) {
      assert.equal(interactiveProfile(base, { ...owner, mode }), "trusted");
      assert.equal(hostFor(base, { mode }), ["agent", "auto"].includes(mode), `${kind} ${mode}`);
    }
  }
});
test("the owner's explicit profile wins over every default; unset keeps the defaults", () => {
  // Defaults: anonymous, MiMo, OpenCode and the free presets start isolated.
  const defaults = [
    { kind: "openai", config: { allowAnonymous: true } },
    { kind: "openai", config: { plan: "mimo" } },
    { kind: "opencode", config: {} },
    { kind: "openai", config: { preset: "groq" } },
    { id: "openai-openrouter-free", kind: "openai", config: {} },
  ];
  for (const d of defaults) {
    assert.equal(securityProfileOf(d), "isolated", JSON.stringify(d));
    assert.equal(securityProfileOf({ ...d, config: { ...d.config, securityProfile: "trusted" } }), "trusted", JSON.stringify(d));
    assert.equal(securityProfileOf({ ...d, config: { ...d.config, securityProfile: "nonsense" } }), "isolated", JSON.stringify(d));
  }
  for (const kind of ACCOUNT_KINDS) {
    assert.equal(securityProfileOf({ kind, config: { securityProfile: "isolated" } }), "isolated", kind);
    assert.equal(securityProfileOf({ kind, config: { securityProfile: "trusted" } }), "trusted", kind);
  }
  assert.equal(securityProfileOf({ kind: "claude", config: {} }), "trusted");
});
test("an isolated account is lifted only on «بدون پرسیدن» when the owner pinned it, and never gets the host", () => {
  for (const kind of ACCOUNT_KINDS) {
    const base = securityProfileOf({ kind, config: { securityProfile: "isolated" } });
    assert.equal(base, "isolated");
    for (const mode of ["auto", "ask", "edits", "plan"]) assert.equal(interactiveProfile(base, { ...owner, mode }), "isolated", `${kind} ${mode}`);
    assert.equal(interactiveProfile(base, { ...owner, mode: "agent" }), "trusted");
    // A reroute to an account he did not pick (his pin hit its limit) is not lifted.
    assert.equal(interactiveProfile(base, { ...owner, mode: "agent", picked: false }), "isolated");
    for (const mode of ["agent", "auto"]) assert.equal(hostFor(base, { mode }), false, `${kind} ${mode} host`);
  }
});
test("anonymous, MiMo and fallback-pool accounts stay isolated even in the owner's own chat", () => {
  for (const config of [{ allowAnonymous: true }, { plan: "mimo" }, { securityProfile: "isolated", fallbackEndpoints: [{ allowAnonymous: true }] }]) {
    const base = securityProfileOf({ kind: "openai", config });
    assert.equal(base, "isolated");
    for (const mode of ["auto", "agent", "ask", "edits", "plan"]) {
      assert.equal(interactiveProfile(base, { ...owner, mode, shared: true }), "isolated");
      assert.equal(hostFor(base, { mode, shared: true }), false);
    }
  }
});
test("Telegram, Bale, web visitors, colleagues, members, peers, jobs and held chats never get the owner's profile or host", () => {
  const others = [{ rootCaller: "team" }, { rootCaller: "user:42" }, { rootCaller: "telegram:123" }, { rootCaller: "bale:9" }, { rootCaller: "web" }, { rootCaller: "peer:x" }, { rootCaller: "scheduler" }, { rootCaller: "ops" }];
  for (const base of ["trusted", "isolated"]) {
    for (const mode of ["agent", "auto"]) {
      for (const who of [...others, { unattended: true }, { held: true }]) {
        assert.equal(interactiveProfile(base, { ...owner, mode, ...who }), base, JSON.stringify(who));
        assert.equal(ownerHost({ ...owner, mode, ...who }), false, JSON.stringify(who));
      }
    }
  }
  for (const override of [{ target: null }, { shell: false }, ...["unattended", "held", "readOnly", "desk", "inbox", "simulation", "isolated"].map((key) => ({ [key]: true }))]) {
    assert.equal(ownerHost({ ...owner, ...override }), false, JSON.stringify(override));
  }
});
test("native adapters cannot override the guarded tools", () => {
  const options = { griffinToolsOnly: true, fileAccess: { unrestricted: true } };
  assert.equal(nativeAccessOf(options), false);
  assert.deepEqual(toCursorOptions(options, { builtinTools: ["edit", "delete", "mcp"] }).tools, ["mcp"]);
});
test("MCP plan guard rejects writes before dispatch and preserves reads", async () => {
  const tool = { execute: async () => "ran" };
  const tools = guardPlanTools({ Bash: tool, Write: tool, Edit: tool, Read: tool, jobs_create: tool, pg_query: tool, telegram_send: tool, mcp__gitlab__create_mr: tool });
  for (const name of ["Bash", "Write", "Edit", "jobs_create", "pg_query", "telegram_send", "mcp__gitlab__create_mr"]) assert.equal((await tools[name].execute({ write: true })).isError, true, name);
  assert.equal(await tools.Read.execute({}), "ran");
  assert.equal(await tools.pg_query.execute({}), "ran");
});
test("asking modes check approval before Griffin's Bash runs", async () => {
  for (const mode of ["ask", "edits"]) {
    let asked = 0;
    const tools = createLocalTools({ mode, approve: async () => { asked++; return false; } });
    assert.equal((await tools.Bash.execute({ command: "pwd" })).isError, true);
    assert.equal(asked, 1);
  }
});
test("plan mode refuses Bash, Write and Edit before they run", async () => {
  const tools = guardPlanTools(createLocalTools({ mode: "plan", approve: async () => true }));
  for (const [name, args] of [["Bash", { command: "touch /tmp/x" }], ["Write", { file_path: "/tmp/x", content: "x" }], ["Edit", { file_path: "/tmp/x", old_string: "a", new_string: "b" }]]) {
    const res = await tools[name].execute(args);
    assert.equal(res.isError, true, name);
    assert.match(JSON.stringify(res), /Plan mode/);
  }
});
test("non-Claude engines are fenced to Griffin's tools in every chain (codex, ACP, cursor)", () => {
  // index.mjs: sharedTools is true for every non-native-Claude run, so a colleague's or member's chat on Codex,
  // Antigravity, Kimi or Cursor never reaches the engine's own shell or file tools.
  const index = fs.readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  assert.match(index, /griffinToolsOnly: sharedTools,/);
  assert.match(index, /isolated: isIsolatedRun \|\| accountIsolated\(runRoute\.provider\)/);
  // Public ships no host Bash transport: only native Claude moves to the host, every other engine's Bash stays in the container.
  assert.match(index, /const onHost = nativeClaude\n\s+\? runsOnHost[^\n]*\n[^\n]*\n\s+: false;/);
  for (const fileAccess of [null, { read: ["/w"], write: ["/w"] }, { unrestricted: true }]) {
    assert.equal(nativeAccessOf({ griffinToolsOnly: true, fileAccess }), false);
  }
  assert.deepEqual(toCursorOptions({ griffinToolsOnly: true }, { builtinTools: ["shell", "edit", "mcp"] }).tools, ["mcp"]);
});
test("Claude keeps its own Claude Code in every composer mode; only other engines are fenced to Griffin's tools", () => {
  const index = fs.readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  assert.match(index, /const sharedTools = !nativeClaude;/);
  assert.match(index, /const usingClaudeCode = !sharedTools && Boolean\(claudeCode\.claudeCode\);/);
  // CLAUDE_HOST still places his Claude chats as on main, behind the same owner gates.
  assert.match(index, /runsOnHost\(\{ claudeCode: shell, ownerJob, mode: genv\("CLAUDE_HOST", "off"\), bypass: hostShell \}\) &&/);
});
test("a member writes in their own folder on every engine, and reaches nothing else", async () => {
  const os = await import("node:os");
  const path = await import("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "member-"));
  const mine = path.join(root, "users", "42");
  const other = path.join(root, "users", "7");
  fs.mkdirSync(mine, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, "secret.txt"), "theirs");
  fs.symlinkSync(other, path.join(mine, "link"));
  const index = fs.readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  assert.match(index, /const MEMBER_FILE_TOOLS = \["Read", "Write", "Edit", "Glob", "Grep"\];/, "no Bash for members");
  const files = createLocalTools({ cwd: mine, fileAccess: { read: [mine], write: [mine], deny: [] }, mode: "agent" });
  assert.equal((await files.Write.execute({ file_path: path.join(mine, "note.md"), content: "hi" })).isError, undefined);
  assert.equal(fs.readFileSync(path.join(mine, "note.md"), "utf8"), "hi");
  assert.equal((await files.Edit.execute({ file_path: "note.md", old_string: "hi", new_string: "hello" })).isError, undefined);
  for (const p of [path.join(other, "x.md"), "../7/x.md", path.join(mine, "link", "x.md"), "/data/owner.token", "/etc/x"]) {
    assert.equal((await files.Write.execute({ file_path: p, content: "x" })).isError, true, p);
  }
  for (const p of [path.join(other, "secret.txt"), path.join(mine, "link", "secret.txt"), "/etc/hostname"]) {
    assert.equal((await files.Read.execute({ file_path: p })).isError, true, p);
  }
  const plan = createLocalTools({ cwd: mine, fileAccess: { read: [mine], write: [mine], deny: [] }, mode: "plan" });
  assert.equal((await plan.Write.execute({ file_path: path.join(mine, "p.md"), content: "x" })).isError, true);
  fs.rmSync(root, { recursive: true, force: true });
});
