// Config CLAUDE_HOST: the owner's full Claude Code runs on the host machine as his own user (his ssh
// keys, kubectl, gh, git credentials, skills, CLAUDE.md, memory), not in the app container. Only the
// Claude Code process moves: Griffin's tools, hooks (state/file guards) and approvals still come back
// over its stdio through the SDK's control channel (spawnClaudeCodeProcess).
//
// The process starts with `ssh <target>`; the host key's authorized_keys entry forces
// deploy/capsule/host-claude/griffin-claude-host, which reads one JSON line {cwd, args, env} from stdin
// and execs Claude Code there with the rest of stdin. The key, target and known_hosts are deploy-time
// env (GRIFFIN_CLAUDE_HOST_TARGET / _KEY / _KNOWN_HOSTS / _PORT), never config: who may run on the
// host is the deploy's call, which sections do is the owner's (config CLAUDE_HOST).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { genv } from "../env.mjs";

// What the host process needs from Griffin's env: the Claude login and Claude Code's own switches,
// the proxy, rtk's storage switches (RTK_TEE=0 …, config RTK_HOST). Not HOME, PATH or CLAUDE_CONFIG_DIR: the host has its own.
const FORWARD = /^(ANTHROPIC_|CLAUDE_|MCP_|DISABLE_|ENABLE_|MAX_|BASH_|RTK_|https?_proxy$|HTTPS?_PROXY$|no_proxy$|NO_PROXY$)/;
export const forwardEnv = (env = {}) =>
  Object.fromEntries(Object.entries(env).filter(([key, value]) => FORWARD.test(key) && key !== "CLAUDE_CONFIG_DIR" && value != null));

export function hostTarget(env = process.env) {
  const target = genv("CLAUDE_HOST_TARGET", "", env);
  const key = genv("CLAUDE_HOST_KEY", "", env);
  if (!target || !key || !fs.existsSync(key)) return null;
  return { target, key, port: genv("CLAUDE_HOST_PORT", "22", env), knownHosts: genv("CLAUDE_HOST_KNOWN_HOSTS", "", env) };
}

// A folder login (claude-account-dir.mjs) lives under the app's data folder; the host sees the same
// folder at GRIFFIN_CLAUDE_HOST_DATA. Null when the host path is unknown or the folder is elsewhere.
export function hostConfigDir(dir, { data = genv("DATA", "/data"), hostData = genv("CLAUDE_HOST_DATA", "") } = {}) {
  if (!dir || !hostData || !data) return null;
  const rel = path.relative(path.resolve(data), path.resolve(dir));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return path.join(hostData, rel);
}

// Which runs go to the host: config CLAUDE_HOST off | owner (his chats) | owner+jobs (and his jobs),
// unless the chat itself says host or container (chats.runs_on, its menu). A chat of his in «بدون
// پرسیدن» (bypass) always runs as his own user, like Claude Desktop (owner 2026-10-18), when this
// install has a host to run on. Only runs with full Claude Code: nothing else has a terminal to move.
export function runsOnHost({ claudeCode, ownerJob = false, mode = "off", chosen = null, bypass = false }) {
  if (!claudeCode) return false;
  if (bypass && !ownerJob) return true;
  if (chosen === "host" || chosen === "container") return chosen === "host";
  return mode === "owner+jobs" || (mode === "owner" && !ownerJob);
}

// The composer owns placement for interactive chats. Jobs keep their deployment policy.
export function ownerHost({ mode, rootCaller, unattended, held, readOnly, isolated, desk, inbox, simulation, shell, target }) {
  return Boolean(target && shell && rootCaller === "owner" && !unattended && !held && !readOnly &&
    !isolated && !desk && !inbox && !simulation && ["agent", "auto"].includes(mode || "agent"));
}

export function hostSpawner({ target, key, port = "22", knownHosts = "", configDir = "" }, spawnImpl = spawn) {
  return ({ args, cwd, env, signal }) => {
    const child = spawnImpl(
      "ssh",
      ["-T", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=30", ...(knownHosts ? ["-o", `UserKnownHostsFile=${knownHosts}`, "-o", "StrictHostKeyChecking=yes"] : []), "-i", key, "-p", String(port), target],
      { stdio: ["pipe", "pipe", "inherit"], signal },
    );
    child.stdin.write(`${JSON.stringify({ cwd, args, env: forwardEnv(env), ...(configDir ? { config_dir: configDir } : {}) })}\n`);
    return child;
  };
}
