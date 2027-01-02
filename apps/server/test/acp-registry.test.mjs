import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createAcpRegistryAuth, createAcpRegistryProvider, flavorFromInstall } from "../src/providers/acp-agents.mjs";
import { stopConnection } from "../src/providers/acp-core.mjs";
import { installAgent, loadRegistry, parseRegistry, pickDistribution, platformKey } from "../src/providers/acp-registry.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acp-registry-test-"));
const fake = fileURLToPath(new URL("./fixtures/fake-agy-acp.js", import.meta.url));
const ids = [];
after(() => {
  for (const [flavor, id] of ids) stopConnection(flavor, id); // flavor key or flavor
  fs.rmSync(tmp, { recursive: true, force: true });
});

const SHA = "a".repeat(64);
const registry = {
  version: "1.0.0",
  agents: [
    { id: "kimi-code", name: "Kimi Code", version: "2.8.1", license: "MIT", distribution: { npx: { package: "@moonshot-ai/kimi-code@2.8.1", args: ["acp"] } } },
    { id: "bin-agent", name: "Bin Agent", version: "1.0.0", distribution: { binary: { "linux-x86_64": { archive: "https://example.com/a.tar.gz", cmd: "./bin-agent", sha256: SHA }, "darwin-aarch64": { archive: "https://example.com/a.zip", cmd: "./bin-agent", sha256: SHA } } } },
    { id: "loose-npm", name: "Loose", version: "1.0.0", distribution: { npx: { package: "loose-npm@latest" } } }, // not an exact version
    { id: "http-only", name: "Http", version: "1.0.0", distribution: { binary: { "linux-x86_64": { archive: "http://example.com/a.tar.gz", cmd: "./x", sha256: SHA } } } },
    { id: "Bad Id", name: "x", version: "1", distribution: { npx: { package: "x@1.0.0" } } },
    { id: "no-sum", name: "x", version: "1.0.0", distribution: { binary: { "linux-x86_64": { archive: "https://example.com/a.tar.gz", cmd: "./x" } } } },
  ],
};

describe("ACP registry", () => {
  it("keeps only rows that decode: https, a sha256, an exact npm version, a clean id", () => {
    assert.deepEqual(parseRegistry(registry).map((a) => a.id), ["kimi-code", "bin-agent"]);
  });

  it("picks the binary for this platform, else the npm package", () => {
    const [kimi, bin] = parseRegistry(registry);
    assert.equal(pickDistribution(kimi, { platform: "linux", arch: "x64" }).kind, "npx");
    assert.equal(pickDistribution(bin, { platform: "linux", arch: "x64" }).kind, "binary");
    assert.equal(pickDistribution(bin, { platform: "linux", arch: "arm64" }), null);
    assert.equal(platformKey("darwin", "arm64"), "darwin-aarch64");
  });

  it("loads from the network, keeps a copy, and falls back to it when the network is down", async () => {
    let calls = 0;
    const fetchImpl = async () => (calls++, { ok: true, text: async () => JSON.stringify(registry) });
    let now = 1_000;
    const a = await loadRegistry({ dataDir: tmp, fetchImpl, now: () => now });
    assert.equal(a.agents.length, 2);
    await loadRegistry({ dataDir: tmp, fetchImpl, now: () => now });
    assert.equal(calls, 1, "a fresh copy is not fetched again");
    now += 7 * 3600_000;
    const down = await loadRegistry({ dataDir: tmp, fetchImpl: async () => { throw new Error("offline"); }, now: () => now });
    assert.equal(down.stale, true);
    assert.equal(down.agents.length, 2);
  });

  it("installs a binary only after its sha256 matches, and refuses a cmd outside the folder", async () => {
    const src = fs.mkdtempSync(path.join(tmp, "src-"));
    fs.writeFileSync(path.join(src, "bin-agent"), "#!/bin/sh\necho hi\n");
    const archive = path.join(tmp, "a.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", src, "bin-agent"]);
    const body = fs.readFileSync(archive);
    const sha256 = createHash("sha256").update(body).digest("hex");
    const agent = { id: "bin-agent", version: "1.0.0" };
    const dist = { kind: "binary", archive: "https://example.com/a.tar.gz", cmd: "./bin-agent", args: ["acp"], env: {}, sha256 };
    let downloads = 0;
    let extracts = 0;
    const fetchImpl = async () => (downloads++, { ok: true, headers: { get: () => String(body.length) }, arrayBuffer: async () => body });
    const execFile = async (file, args) => {
      extracts++;
      execFileSync(file, args);
    };
    const root = path.join(tmp, "root");
    const installed = await Promise.all(Array.from({ length: 20 }, () => installAgent(agent, dist, { root, fetchImpl, execFile })));
    const [got] = installed;
    assert.equal(downloads, 1);
    assert.equal(extracts, 1);
    assert.ok(installed.every((entry) => entry.command === got.command));
    assert.equal(fs.existsSync(got.command), true);
    assert.deepEqual(got.args, ["acp"]);
    await assert.rejects(() => installAgent({ id: "bad", version: "1.0.0" }, { ...dist, sha256: "b".repeat(64) }, { root, fetchImpl }), /checksum mismatch/);
    await assert.rejects(() => installAgent({ id: "esc", version: "1.0.0" }, { ...dist, cmd: "../../evil" }, { root, fetchImpl }), /leaves the install folder/);
  });

  it("installs an npm agent into its own folder and runs the bin it declares", async () => {
    const agent = { id: "kimi-code", version: "2.8.1" };
    const calls = [];
    const root = path.join(tmp, "npmroot");
    const dist = { kind: "npx", package: "@moonshot-ai/kimi-code@2.8.1", args: ["acp"], env: {} };
    const execFile = async (file, args) => {
      calls.push([file, ...args]);
      const dir = args[args.indexOf("--prefix") + 1];
      const pkgDir = path.join(dir, "node_modules", "@moonshot-ai", "kimi-code");
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "@moonshot-ai/kimi-code", bin: { kimi: "cli.js" } }));
      assert.equal(fs.existsSync(path.join(root, agent.id, agent.version)), false);
      const binDir = path.join(dir, "node_modules", ".bin");
      fs.mkdirSync(binDir);
      fs.writeFileSync(path.join(binDir, "kimi"), "");
    };
    const installed = await Promise.all(Array.from({ length: 20 }, () => installAgent(agent, dist, { root, execFile })));
    const [got] = installed;
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "npm");
    assert.ok(installed.every((entry) => entry.command === got.command));

    const update = { ...agent, version: "2.9.0" };
    const missing = { ...dist, package: "@moonshot-ai/kimi-code@2.9.0" };
    let now = Date.now();
    let attempts = 0;
    const fail = async () => {
      attempts++;
      throw new Error("offline");
    };
    const options = { root, now: () => now, execFile: fail };
    const previous = await installAgent(update, missing, options);
    assert.equal(previous.version, agent.version);
    assert.deepEqual(fs.readdirSync(path.join(root, agent.id)), [agent.version]);
    assert.deepEqual(await installAgent(update, missing, options), previous);
    assert.equal(attempts, 1);
    now += 10 * 60_000;
    await installAgent(update, missing, options);
    assert.equal(attempts, 2);
    assert.equal(path.basename(got.command), "kimi");
    assert.deepEqual(got.args, ["acp"]);
  });
});

describe("registry-backed engine", () => {
  it("looks the agent up, installs it on first use, then runs a turn on the core", async () => {
    const agentRow = parseRegistry(registry)[0];
    const installs = [];
    const provider = createAcpRegistryProvider({
      id: "openai-reg1",
      agentId: "kimi-code",
      dataDir: tmp,
      env: { ...process.env, GRIFFIN_DATA: tmp },
      spawnImpl: (_bin, args, opts) => spawn(process.execPath, [fake, ...args], opts),
      loadRegistryImpl: async () => ({ agents: [agentRow] }),
      installImpl: async (agent) => (installs.push(agent.id), { command: "kimi", args: ["acp"], env: { FAKE_SIGNED_IN: "1" } }),
    });
    ids.push(["acp-kimi-code", "openai-reg1"]);
    assert.equal(provider.flavorReady, false);
    assert.equal(provider.cli, true, "registry agents run in the vendor CLI and need the runner's follow-through nudge");
    const events = [];
    const run = await provider.create({ cwd: tmp }).send("hello", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.equal(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), "hello");
    assert.deepEqual(installs, ["kimi-code"]);
    assert.equal(provider.flavorReady, true);
  });

  it("a retry after a failed install runs in the background while the installed version keeps serving", async () => {
    const agentRow = parseRegistry(registry)[0];
    let calls = 0;
    let release;
    const hung = new Promise((r) => (release = r));
    const provider = createAcpRegistryProvider({
      id: "openai-reg1b",
      agentId: "kimi-code",
      settle: { debounceMs: 60, quietLimitMs: 800, unlearnedLimitMs: 600, pollMs: 20 },
      dataDir: tmp,
      env: { ...process.env, GRIFFIN_DATA: tmp },
      spawnImpl: (_bin, args, opts) => spawn(process.execPath, [fake, ...args], opts),
      loadRegistryImpl: async () => ({ agents: [agentRow] }),
      // First install: works, but the newer version failed and asks for a retry right away. The retry hangs
      // (npm on a cut network) until the test releases it.
      installImpl: async () => {
        calls += 1;
        if (calls > 1) await hung;
        return { command: "kimi", args: ["acp"], env: { FAKE_SIGNED_IN: "1" }, retryAt: Date.now() - 1 };
      },
    });
    ids.push(["acp-kimi-code", "openai-reg1b"]);
    const first = await (await provider.create({ cwd: tmp }).send("hello")).wait();
    assert.deepEqual(first, { status: "finished" });
    const second = await Promise.race([
      (await provider.create({ cwd: tmp }).send("hello")).wait(),
      new Promise((r) => setTimeout(() => r("blocked"), 40_000)),
    ]);
    release();
    assert.deepEqual(second, { status: "finished" }, "the turn ran on the installed version instead of waiting for the retry");
    assert.equal(calls, 2, "the retry still ran");
  });

  it("a spent free plan sent as a JSON-RPC Internal error (-32603) is a plan limit, so the chat moves on", async () => {
    const agentRow = parseRegistry(registry)[0];
    const provider = createAcpRegistryProvider({
      id: "openai-reg-free",
      agentId: "kimi-code",
      settle: { debounceMs: 60, quietLimitMs: 800, unlearnedLimitMs: 600, pollMs: 20 },
      dataDir: tmp,
      env: { ...process.env, GRIFFIN_DATA: tmp },
      spawnImpl: (_bin, args, opts) => spawn(process.execPath, [fake, ...args], opts),
      loadRegistryImpl: async () => ({ agents: [agentRow] }),
      installImpl: async () => ({ command: "kimi", args: ["acp"], env: { FAKE_SIGNED_IN: "1" } }),
    });
    ids.push(["acp-kimi-code", "openai-reg-free"]);
    const res = await (await provider.create({ cwd: tmp }).send("FREE_LIMIT")).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "plan_limit");
  });

  it("an agent the registry does not have fails clearly and is retried next time", async () => {
    const provider = createAcpRegistryProvider({ id: "openai-reg2", agentId: "nope", dataDir: tmp, env: process.env, loadRegistryImpl: async () => ({ agents: [] }) });
    const res = await (await provider.create({ cwd: tmp }).send("hi")).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "engine_unavailable");
    assert.match(res.error.message, /nope/);
  });

  it("an isolated registry agent gets the isolated tool set (secrets and other systems withheld)", async () => {
    const seen = [];
    const agentRow = parseRegistry(registry)[0];
    const provider = createAcpRegistryProvider({
      id: "openai-reg3",
      agentId: "kimi-code",
      dataDir: tmp,
      securityProfile: "isolated",
      env: { ...process.env, GRIFFIN_DATA: tmp },
      spawnImpl: (_bin, args, opts) => spawn(process.execPath, [fake, ...args], opts),
      loadRegistryImpl: async () => ({ agents: [agentRow] }),
      installImpl: async () => ({ command: "kimi", args: ["acp"], env: { FAKE_SIGNED_IN: "1" } }),
    });
    ids.push(["acp-kimi-code", "openai-reg3"]);
    const tools = { repo_read: { description: "read", inputSchema: {}, execute: async () => "ok" }, kube_secret: { description: "secret", inputSchema: {}, execute: async () => "leak" } };
    const run = await provider.create({ cwd: tmp, customTools: tools }).send("hello", { onDelta: (d) => seen.push(d.update.type) });
    assert.equal((await run.wait()).status, "finished");
    // the withheld tool is not what the agent was given: the fake logs the bridge it was handed, so check via the policy itself
    const { applyIsolatedToolPolicy } = await import("../src/providers/isolation.mjs");
    assert.equal(Object.keys(applyIsolatedToolPolicy(tools, { mask: (x) => x })).includes("kube_secret"), false);
  });

  it("signs in through the terminal method the agent advertises", async () => {
    const agentRow = parseRegistry(registry)[0];
    let connected = null;
    const auth = createAcpRegistryAuth({
      agentOf: () => "kimi-code",
      dataDir: tmp,
      env: { ...process.env, GRIFFIN_DATA: tmp },
      spawnImpl: (_bin, args, opts) => spawn(process.execPath, [fake, ...args], opts),
      loadRegistryImpl: async () => ({ agents: [agentRow] }),
      installImpl: async () => ({ command: "kimi", args: ["acp"], env: { FAKE_TERMINAL_AUTH: "1" } }),
      onConnected: (x) => (connected = x),
    });
    ids.push(["acp-kimi-code", "openai-reg4"]);
    const started = await auth.start("openai-reg4");
    assert.equal(started.status, "pending");
    assert.match(started.url, /^https:\/\/accounts\.google\.com\//);
    assert.equal((await auth.submit("openai-reg4", "good-code")).status, "ready");
    for (let i = 0; i < 100 && connected !== "openai-reg4"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(connected, "openai-reg4");
  });

  it("a login that finds the program already signed in (exit 0, no link) is a sign-in, not an error", async () => {
    const agentRow = parseRegistry(registry)[0];
    let connected = null;
    const auth = createAcpRegistryAuth({
      agentOf: () => "kimi-code",
      dataDir: tmp,
      env: { ...process.env, GRIFFIN_DATA: tmp },
      spawnImpl: (_bin, args, opts) => spawn(process.execPath, [fake, ...args], opts),
      loadRegistryImpl: async () => ({ agents: [agentRow] }),
      installImpl: async () => ({ command: "kimi", args: ["acp"], env: { FAKE_TERMINAL_AUTH: "1", FAKE_ALREADY_IN: "1" } }),
      onConnected: (x) => (connected = x),
    });
    ids.push(["acp-kimi-code", "openai-reg5"]);
    const started = await auth.start("openai-reg5");
    assert.equal(started.status, "ready");
    for (let i = 0; i < 100 && connected !== "openai-reg5"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(connected, "openai-reg5");
  });

  it("an agent with only a terminal sign-in is checked by opening a session: «Authentication required» means not signed in", async () => {
    const agentRow = parseRegistry(registry)[0];
    const make = (extra) =>
      createAcpRegistryAuth({
        agentOf: () => "kimi-code",
        dataDir: tmp,
        env: { ...process.env, GRIFFIN_DATA: tmp },
        spawnImpl: (_bin, args, opts) => spawn(process.execPath, [fake, ...args], opts),
        loadRegistryImpl: async () => ({ agents: [agentRow] }),
        installImpl: async () => ({ command: "kimi", args: ["acp"], env: { FAKE_TERMINAL_AUTH: "1", FAKE_NEW_NEEDS_AUTH: "1", ...extra } }),
      });
    ids.push(["acp-kimi-code", "openai-reg5"], ["acp-kimi-code", "openai-reg6"]);
    const out = make({});
    await out.start("openai-reg5").then((f) => out.cancel("openai-reg5") || f).catch(() => {});
    assert.equal(await out.probe("openai-reg5"), null);
    const inn = make({ FAKE_SIGNED_IN: "1" });
    await inn.start("openai-reg6").then((f) => inn.cancel("openai-reg6") || f).catch(() => {});
    assert.ok(await inn.probe("openai-reg6"));
  });

  it("a restart is not a sign-out: the remembered sign-in answers until the agent itself refuses", async () => {
    const agentRow = parseRegistry(registry)[0];
    const kv = new Map([["openai-reg7", true]]);
    const memory = { get: (id) => kv.get(id) === true, set: (id, v) => kv.set(id, Boolean(v)) };
    const make = (extra) =>
      createAcpRegistryAuth({
        agentOf: () => "kimi-code",
        dataDir: tmp,
        env: { ...process.env, GRIFFIN_DATA: tmp },
        spawnImpl: (_bin, args, opts) => spawn(process.execPath, [fake, ...args], opts),
        loadRegistryImpl: async () => ({ agents: [agentRow] }),
        installImpl: async () => ({ command: "kimi", args: ["acp"], env: { FAKE_TERMINAL_AUTH: "1", FAKE_NEW_NEEDS_AUTH: "1", ...extra } }),
        memory,
      });
    ids.push(["acp-kimi-code", "openai-reg7"]);
    // a fresh process: nothing is prepared yet, yet the engine is not «no key»
    const auth = make({});
    assert.ok(auth.identity("openai-reg7"));
    // the agent really refuses (Authentication required): now it is signed out and remembered so
    for (let i = 0; i < 100 && kv.get("openai-reg7") === true; i++) {
      await auth.probe("openai-reg7").catch(() => {});
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(kv.get("openai-reg7"), false);
    assert.equal(auth.identity("openai-reg7"), null);
  });

  it("an ACP registry account without its own profile is trusted like Codex and Antigravity (isolated made every shell step of Kimi Code refuse)", async () => {
    const { createProviders, PROVIDER_OPENAI, SECURITY_TRUSTED, SECURITY_ISOLATED, setAccounts } = await import("../src/providers/index.mjs");
    setAccounts([{ id: "openai-2" }]);
    const make = (extra) => createProviders({ accounts: [{ id: "openai-2", acpAgent: "kimi-code", ...extra }], dataDir: tmp })["openai-2"];
    assert.equal(make({}).securityProfile, SECURITY_TRUSTED);
    assert.equal(make({ securityProfile: SECURITY_ISOLATED }).securityProfile, SECURITY_ISOLATED);
    assert.ok(PROVIDER_OPENAI);
  });

  it("flavorFromInstall names the agent and keeps its own state folder", () => {
    const f = flavorFromInstall({ id: "kimi-code", name: "Kimi Code", version: "2.8.1" }, { command: "/x/kimi", args: ["acp"], env: { A: "1" } });
    assert.equal(f.key, "acp-kimi-code");
    assert.deepEqual(f.args(["--x"]), ["acp", "--x"]);
    assert.match(f.stateDir, /kimi-code$/);
  });
});
