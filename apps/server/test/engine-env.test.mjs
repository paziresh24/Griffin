import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { engineEnv } from "../src/providers/isolation.mjs";
import { claudeAuthEnv } from "../src/providers/claude.mjs";
import { endpointEnv, endpointOf } from "../src/providers/claude-endpoint.mjs";
import { codexEnv } from "../src/providers/codex-cli.mjs";
import { acpEnv } from "../src/providers/acp-core.mjs";
import { qoderDaemonEnv } from "../src/providers/qoder.mjs";
import { shellEnv } from "../src/providers/local-tools.mjs";

// What the server's own environment may hold: none of it may reach an agent's shell.
const SERVER = {
  GRIFFIN_SESSION_SECRET: "s",
  GRIFFIN_OWNER_TOKEN: "o",
  GRIFFIN_DB: "/data/griffin.sqlite",
  GRIFFIN_BROKER_SOCKET: "/run/griffin/broker.sock",
  TELEGRAM_BOT_TOKEN: "t",
  OPENAI_API_KEY: "k1",
  CURSOR_API_KEY: "k2",
  ANTHROPIC_API_KEY: "sk-ant-server",
  ANTHROPIC_AUTH_TOKEN: "server-bearer",
  CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-server",
  QODER_PERSONAL_ACCESS_TOKEN: "q",
  DATABASE_URL: "postgres://u:p@db/x",
  INFISICAL_TOKEN: "i",
  API_TIMEOUT_MS: "1", // a developer's shell: not the run's switch
};
const MACHINE = { PATH: "/usr/bin", HOME: "/home/u", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: "UTC", TERM: "xterm", HTTPS_PROXY: "http://p:1", NO_PROXY: "localhost", NODE_EXTRA_CA_CERTS: "/ca.pem", CLAUDE_CONFIG_DIR: "/home/u/.claude", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "64000", DISABLE_AUTOUPDATER: "1" };
const BASE = { ...SERVER, ...MACHINE };

const leaked = (env) => Object.keys(env).filter((k) => k in SERVER && env[k] === SERVER[k]);

test("engineEnv keeps the machine and Claude Code's switches, drops every server secret", () => {
  const env = engineEnv(BASE);
  assert.deepEqual(leaked(env), []);
  for (const [k, v] of Object.entries(MACHINE)) assert.equal(env[k], v, k);
  assert.ok(!Object.keys(env).some((k) => /^(GRIFFIN_|TELEGRAM_)/.test(k)));
  assert.equal(engineEnv(BASE, { ANTHROPIC_API_KEY: "mine" }).ANTHROPIC_API_KEY, "mine", "what the caller sets on purpose stays");
});

test("every engine's process env: its own login only, no server secret", () => {
  const prev = process.env;
  process.env = { ...BASE };
  try {
    const key = claudeAuthEnv("sk-ant-api03-acct");
    assert.deepEqual(leaked(key), []);
    assert.equal(key.ANTHROPIC_API_KEY, "sk-ant-api03-acct");
    assert.equal(key.CLAUDE_CONFIG_DIR, "/home/u/.claude");
    const oauth = claudeAuthEnv("sk-ant-oat01-acct");
    assert.equal(oauth.CLAUDE_CODE_OAUTH_TOKEN, "sk-ant-oat01-acct");
    assert.deepEqual(leaked(oauth), []);
  } finally {
    process.env = prev;
  }

  const zai = endpointEnv(endpointOf({ endpoint: "zai" }), "ZKEY", "glm-5", BASE);
  assert.equal(zai.ANTHROPIC_AUTH_TOKEN, "ZKEY");
  assert.equal(zai.API_TIMEOUT_MS, "3000000", "Z.ai's own timeout, not the shell's");
  assert.deepEqual(leaked(zai), []);

  const data = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-engine-env-"));
  try {
    const withData = { ...BASE, GRIFFIN_DATA: data };
    const codex = codexEnv("codex-1", null, withData, "ck");
    assert.equal(codex.CODEX_HOME, path.join(data, "codex-accounts", "codex-1"));
    assert.equal(codex.GRIFFIN_CODEX_PROVIDER_KEY, "ck");
    assert.deepEqual(leaked(codex), []);
    assert.equal(codex.GRIFFIN_DATA, undefined);

    const flavor = { stateDir: "acp-x", env: { X_AGENT_KEY: "account-key" } };
    const acp = acpEnv(flavor, "a1", { proxyUrl: "http://127.0.0.1:9", timezone: "Asia/Tehran" }, withData);
    assert.equal(acp.HOME, path.join(data, "acp-x", "a1", "home"));
    assert.equal(acp.X_AGENT_KEY, "account-key", "the account's own names ride on the flavor");
    assert.equal(acp.HTTPS_PROXY, "http://127.0.0.1:9");
    assert.deepEqual(leaked(acp), []);

    const qoder = qoderDaemonEnv("q1", null, withData);
    assert.equal(qoder.QODER_CONFIG_DIR, path.join(data, "qoder-accounts", "q1"));
    assert.deepEqual(leaked(qoder), []);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }

  assert.deepEqual(leaked(shellEnv(BASE)), []);
  assert.equal(shellEnv(BASE).PATH, "/usr/bin");
});
