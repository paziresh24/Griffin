import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createLocalTools } from "../src/providers/local-tools.mjs";
import { createOpenAIProvider } from "../src/providers/openai.mjs";

async function withTmpDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "griffin-local-tools-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("createLocalTools: Bash, Read, Write, Edit, Glob, Grep work end-to-end", async () => {
  await withTmpDir(async (dir) => {
    const tools = createLocalTools({
      cwd: dir,
      fileAccess: { read: ["/"], write: ["/"], deny: [], unrestricted: true },
      gitAuthor: { name: "Ana", email: "ana@example.com" },
    });
    assert.deepEqual(Object.keys(tools).sort(), ["Bash", "Edit", "Glob", "Grep", "Read", "Write"]);

    const w = await tools.Write.execute({ file_path: "sub/hello.txt", content: "alpha\nbeta\ngamma\n" });
    assert.equal(Boolean(w.isError), false);

    const r = await tools.Read.execute({ file_path: "sub/hello.txt", offset: 2, limit: 2 });
    assert.match(r.content[0].text, /2\tbeta/);
    assert.match(r.content[0].text, /3\tgamma/);

    const e = await tools.Edit.execute({ file_path: "sub/hello.txt", old_string: "beta", new_string: "BETA" });
    assert.equal(Boolean(e.isError), false);

    const g = await tools.Glob.execute({ pattern: "**/*.txt" });
    assert.match(g.content[0].text, /sub\/hello\.txt/);

    const gr = await tools.Grep.execute({ pattern: "BETA", output_mode: "content" });
    assert.match(gr.content[0].text, /sub\/hello\.txt:2:BETA/);

    const sh = await tools.Bash.execute({ command: "cat sub/hello.txt && echo author=$GIT_AUTHOR_NAME" });
    assert.equal(Boolean(sh.isError), false);
    assert.match(sh.content[0].text, /BETA/);
    assert.match(sh.content[0].text, /author=Ana/);

    const fail = await tools.Bash.execute({ command: "echo boom >&2; exit 7" });
    assert.equal(fail.isError, true);
    assert.match(fail.content[0].text, /Exit code 7/);
    assert.match(fail.content[0].text, /boom/);
  });
});

test("createLocalTools: readOnly exposes only Read, Glob, Grep", async () => {
  await withTmpDir(async (dir) => {
    const tools = createLocalTools({ cwd: dir, readOnly: true });
    assert.deepEqual(Object.keys(tools).sort(), ["Glob", "Grep", "Read"]);
  });
});

test("createLocalTools: plan mode blocks Bash/Write/Edit but allows Read/Glob/Grep", async () => {
  await withTmpDir(async (dir) => {
    await fs.writeFile(path.join(dir, "a.txt"), "hello\n", "utf8");
    const tools = createLocalTools({
      cwd: dir,
      fileAccess: { read: ["/"], write: ["/"], deny: [], unrestricted: true },
      mode: "plan",
    });

    const b = await tools.Bash.execute({ command: "echo hi" });
    assert.equal(b.isError, true);

    const w = await tools.Write.execute({ file_path: "b.txt", content: "x" });
    assert.equal(w.isError, true);

    const r = await tools.Read.execute({ file_path: "a.txt" });
    assert.equal(Boolean(r.isError), false);
    assert.match(r.content[0].text, /hello/);
  });
});

test("createLocalTools: stateGuard, instructionPaths, fileGuard, gitIdentityRefusal and approve modes are enforced", async () => {
  await withTmpDir(async (dir) => {
    const dataDir = path.join(dir, "data");
    const workDir = path.join(dir, "work");
    const instrFile = path.join(workDir, "CLAUDE.md");
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(workDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, "secrets.key"), "topsecret", "utf8");
    await fs.writeFile(instrFile, "rules", "utf8");

    let asked = 0;
    const tools = createLocalTools({
      cwd: workDir,
      fileAccess: { read: [workDir], write: [workDir], deny: [instrFile], unrestricted: false },
      stateGuard: { protect: [dataDir], readable: false },
      instructionPaths: [instrFile],
      mode: "edits",
      approve: async () => {
        asked += 1;
        return false;
      },
    });

    const denyDataRead = await tools.Read.execute({ file_path: path.join(dataDir, "secrets.key") });
    assert.equal(denyDataRead.isError, true);

    const denyInstrWrite = await tools.Write.execute({ file_path: instrFile, content: "pwn" });
    assert.equal(denyInstrWrite.isError, true);

    const denyGitId = await tools.Bash.execute({ command: "git config user.name evil" });
    assert.equal(denyGitId.isError, true);

    const denyAsk = await tools.Bash.execute({ command: "echo should-ask" });
    assert.equal(asked, 1);
    assert.equal(denyAsk.isError, true);
    assert.match(denyAsk.content[0].text, /did not allow/);

    const okWrite = await tools.Write.execute({ file_path: path.join(workDir, "ok.txt"), content: "good" });
    assert.equal(Boolean(okWrite.isError), false);
  });
});

test("createLocalTools: Bash aborts cleanly via AbortSignal", async () => {
  await withTmpDir(async (dir) => {
    const tools = createLocalTools({
      cwd: dir,
      fileAccess: { read: ["/"], write: ["/"], deny: [], unrestricted: true },
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const res = await tools.Bash.execute({ command: "sleep 10" }, { signal: ac.signal });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /aborted/i);
  });
});

test("createLocalTools: a Bash timeout says how to run it in the background, and that way returns at once", async () => {
  await withTmpDir(async (dir) => {
    const tools = createLocalTools({
      cwd: dir,
      fileAccess: { read: ["/"], write: ["/"], deny: [], unrestricted: true },
    });
    const slow = await tools.Bash.execute({ command: "echo started; sleep 5", timeout: 1000 });
    assert.equal(slow.isError, true);
    assert.match(slow.content[0].text, /^Command timed out after 1000ms: .*nohup … > \/tmp\/job\.log 2>&1 &.*\nstarted/s);
    const t0 = Date.now();
    const bg = await tools.Bash.execute({ command: `nohup sleep 5 > ${dir}/job.log 2>&1 &`, timeout: 3000 });
    assert.equal(Boolean(bg.isError), false);
    assert.ok(Date.now() - t0 < 2500, "the redirected background job does not hold the call");
  });
});

test("openai provider runs local Bash tool and enforces plan mode", async () => {
  await withTmpDir(async (dir) => {
    const customTools = createLocalTools({
      cwd: dir,
      fileAccess: { read: ["/"], write: ["/"], deny: [], unrestricted: true },
    });
    let round = 0;
    const fetchImpl = async (_url, init) => {
      round += 1;
      const body = JSON.parse(init.body);
      const toolNames = (body.tools || []).map((t) => t.function.name);
      assert.ok(toolNames.includes("Bash"));
      assert.ok(toolNames.includes("Read"));
      if (round === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    { id: "c1", type: "function", function: { name: "Bash", arguments: JSON.stringify({ command: "echo parity-ok" }) } },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const toolMsg = body.messages.find((m) => m.role === "tool");
      assert.match(toolMsg.content, /parity-ok/);
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "انجام شد" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const provider = createOpenAIProvider({ apiKey: "test", baseUrl: "https://example.invalid/v1", defaultModel: "gpt-test", fetchImpl, log: { error() {}, warn() {} } });
    const events = [];
    const agent = provider.create({ agentId: "agent-a", systemPrompt: "sys", cwd: dir, customTools, mode: "agent" });
    const run = await agent.send("test", {
      cwd: dir,
      mode: "agent",
      onDelta: ({ update }) => events.push(update),
    });
    const out = await run.wait();
    assert.equal(out.status, "finished");
    const fullText = events.filter((e) => e.type === "text-delta").map((e) => e.text).join("");
    assert.match(fullText, /انجام شد/);
    assert.ok(events.some((e) => e.type === "tool-call-completed" && /parity-ok/.test(JSON.stringify(e.toolCall?.result))));
  });
});

test("openai provider blocks Bash in plan mode before execution", async () => {
  await withTmpDir(async (dir) => {
    let executed = false;
    const customTools = {
      Bash: {
        description: "shell",
        inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
        async execute() {
          executed = true;
          return { content: [{ type: "text", text: "should-not-run" }] };
        },
      },
    };
    let round = 0;
    const fetchImpl = async (_url, init) => {
      round += 1;
      const body = JSON.parse(init.body);
      if (round === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    { id: "c1", type: "function", function: { name: "Bash", arguments: JSON.stringify({ command: "rm -rf /" }) } },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const toolMsg = body.messages.find((m) => m.role === "tool");
      assert.match(toolMsg.content, /حالت نقشه|plan mode|فقط خواندن/i);
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "در حالت نقشه مجاز نیست" } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const provider = createOpenAIProvider({ apiKey: "test", baseUrl: "https://example.invalid/v1", defaultModel: "gpt-test", fetchImpl, log: { error() {}, warn() {} } });
    const agent = provider.create({ agentId: "agent-a", systemPrompt: "sys", cwd: dir, customTools, mode: "plan" });
    const run = await agent.send("test", { cwd: dir, mode: "plan" });
    const out = await run.wait();
    assert.equal(out.status, "finished");
    assert.equal(executed, false);
  });
});
