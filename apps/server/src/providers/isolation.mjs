import { maskText } from "../redact.mjs";

// Security isolation for untrusted/external-free engines ("isolated" securityProfile).
// Trusted engines (claude, antigravity, codex, cursor) bypass this module completely so
// their latency, toolset, and behavior remain untouched.

export const ISOLATED_WITHHELD_EXACT = new Set([
  "kube_secret",
  "kube_copy_secret",
  "debug_exec",
  "ssh_exec",
  "mcp_server_add",
  "mcp_server_list",
  "mcp_server_login",
  "mcp_server_remove",
  "engine_manage",
  "connection_manage",
  "peer_invite",
  "agent_tools_enable",
  "agent_tools_disable",
  "agent_create",
  "agent_delete",
  "agent_settings_set",
  "app_settings_set",
  // Reaching another system, another identity or another person is never a free model's call:
  // the 2026-12-01 review showed these (kube_exec, delegate, telegram_send, …) were still handed out.
  "pg_query",
  "delegate",
  "ask_agent",
  "subtasks",
  "tell_owner",
  "notify_owner",
  "owner_task",
  "build_tool",
  "chat_send",
  "repo_push",
  "repo_git",
  "gitlab_propose",
  "gitlab_project_member",
  "peer_connection",
]);

const ISOLATED_WITHHELD_PREFIXES = [
  "infisical_",
  "kube_",
  "s3_",
  "vcenter_",
  "mikrotik_",
  "telegram_",
  "network_",
  "jobs_",
  "mcp_server_",
  "cnpg_",
  "incident_",
];

export function isWithheldForIsolated(toolName) {
  const name = String(toolName || "").trim();
  if (!name) return false;
  if (ISOLATED_WITHHELD_EXACT.has(name)) return true;
  return ISOLATED_WITHHELD_PREFIXES.some((prefix) => name.startsWith(prefix));
}

// /data holds the vault, the SQLite store and chat transcripts (tokens pasted in old chats):
// an isolated child gets nothing from it, except its own sandbox home.
const SENSITIVE_PATH_RE = /(?:^|[/\\])(?:\.env(?:\.[^/\\\s'"]*)?|secrets\.[a-z0-9_-]+|auth\.json|credentials\.json|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|\.npmrc|\.netrc)(?:$|[/\\'"\s])|(?:^|[/\\~])\.ssh(?:[/\\]|$)|(?:^|[/\\])(?:\.aws|\.kube|\.gnupg)(?:[/\\]|$)|\/data(?:\/(?!opencode-homes(?:[/\\]|$))|(?:$|[\\'"\s]))|\/etc\/shadow\b|\/proc\/(?:self|\d+)\/environ\b/i;

const ENV_COMMAND_RE = /(?:^|[;&|(\s`])(?:(?:\/usr)?\/bin\/)?(?:env|printenv)(?:\s|$|[;&|)`])|\b(?:export\s+-p|declare\s+-x|set\s+\||process\.env|os\.environ)\b|\$\{?(?:GRIFFIN|INFISICAL|ANTHROPIC|OPENAI|TELEGRAM|GITLAB|DATABASE|SECRET|API_KEY|TOKEN|PASSWORD)[A-Z0-9_]*\}?/i;

const PATH_ARG_KEYS = ["path", "file", "file_path", "filepath", "filename", "dir", "directory", "cwd", "target", "source", "from", "to", "pattern", "include", "globs"];
const CMD_ARG_KEYS = ["command", "cmd", "script", "args"];

function collectArgStrings(args, keys) {
  if (!args || typeof args !== "object") return [];
  const out = [];
  for (const key of keys) {
    const val = args[key];
    if (typeof val === "string" && val) out.push(val);
    else if (Array.isArray(val)) {
      for (const item of val) if (typeof item === "string" && item) out.push(item);
    }
  }
  return out;
}

export function checkIsolatedArgs(toolName, args) {
  const pathStrings = collectArgStrings(args, PATH_ARG_KEYS);
  for (const s of pathStrings) {
    if (SENSITIVE_PATH_RE.test(s)) {
      return `Blocked by isolated security profile: access to sensitive path (${toolName}) is not allowed.`;
    }
  }
  const cmdStrings = collectArgStrings(args, CMD_ARG_KEYS);
  for (const s of cmdStrings) {
    if (SENSITIVE_PATH_RE.test(s) || ENV_COMMAND_RE.test(s)) {
      return `Blocked by isolated security profile: inspection of environment variables or secret files (${toolName}) is not allowed.`;
    }
  }
  return null;
}

export function redactForModel(value, mask = maskText) {
  if (value == null) return value;
  if (typeof value === "string") return mask(value);
  if (Array.isArray(value)) return value.map((item) => redactForModel(item, mask));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactForModel(v, mask);
    }
    return out;
  }
  return value;
}

export function applyIsolatedToolPolicy(tools, { mask = maskText } = {}) {
  if (!tools || typeof tools !== "object") return {};
  const out = {};
  for (const [name, def] of Object.entries(tools)) {
    if (!def || isWithheldForIsolated(name)) continue;
    if (typeof def.execute !== "function") {
      out[name] = def;
      continue;
    }
    out[name] = {
      ...def,
      execute: async (args, ctx) => {
        const blocked = checkIsolatedArgs(name, args);
        if (blocked) {
          return { isError: true, content: [{ type: "text", text: blocked }] };
        }
        const raw = await def.execute(args, ctx);
        return redactForModel(raw, mask);
      },
    };
  }
  return out;
}

const SAFE_ENV_KEYS = [
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
];

export function buildIsolatedProcessEnv({ base = process.env, extra = {} } = {}) {
  const env = {};
  for (const key of SAFE_ENV_KEYS) {
    if (base && typeof base[key] === "string" && base[key] !== "") {
      env[key] = base[key];
    }
  }
  for (const [key, val] of Object.entries(extra || {})) {
    if (val === undefined || val === null || val === "") continue;
    env[key] = String(val);
  }
  return env;
}

// What an engine's process (Claude Code, codex, an ACP agent, the qoder daemon, a non-Claude engine's
// Bash) takes from the server's own environment: the machine (PATH, HOME, locale, proxies, CA certs,
// toolchains) and Claude Code's own switches — the same families host-spawn.mjs forwards to the host.
// Never GRIFFIN_*, bot tokens, engine keys of other accounts, DB/broker settings: the engine's own
// login (and anything else Griffin sets on purpose) is added by the caller after this.
const ENGINE_ENV_KEYS = new Set([
  ...SAFE_ENV_KEYS,
  ...["HOME", "USER", "LOGNAME", "SHELL", "LANGUAGE", "COLORTERM", "ALL_PROXY", "all_proxy", "NODE_USE_ENV_PROXY", "CLAUDE_CONFIG_DIR"],
  // A host install: the owner's ssh agent and desktop, and the toolchains his builds use.
  ...["SSH_AUTH_SOCK", "DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS"],
  ...["JAVA_HOME", "GOPATH", "GOROOT", "CARGO_HOME", "RUSTUP_HOME", "NVM_DIR", "PYENV_ROOT", "VIRTUAL_ENV", "PNPM_HOME", "BUN_INSTALL", "DENO_DIR", "ANDROID_HOME", "ANDROID_SDK_ROOT"],
]);
const ENGINE_ENV_FAMILY = /^(LC_|XDG_|ANTHROPIC_|CLAUDE_|MCP_|DISABLE_|ENABLE_|MAX_|BASH_|RTK_)/;
// A family member that names a credential (ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN…) stays out;
// a count of tokens (CLAUDE_CODE_MAX_OUTPUT_TOKENS, MAX_THINKING_TOKENS) is a switch.
const SECRET_ENV_NAME = /(TOKEN(?!S)|SECRET|PASSW(OR)?D|PASS$|_PASS_|API_?KEY|PRIVATE|CREDENTIAL|COOKIE|SESSION|_KEY$|^KEY$|AUTH)/i;

export function engineEnv(base = process.env, extra = {}) {
  const env = {};
  for (const [key, val] of Object.entries(base || {})) {
    if (typeof val !== "string") continue;
    if (ENGINE_ENV_KEYS.has(key) || (ENGINE_ENV_FAMILY.test(key) && !SECRET_ENV_NAME.test(key))) env[key] = val;
  }
  return { ...env, ...extra };
}

/**
 * Whether a run on this engine is fenced to the tools Griffin hands it when the run has no file access:
 * Claude (its built-ins are switched off per run), an HTTP engine (no tool but ours) and an ACP agent (its
 * own tools are refused, acp-core.mjs nativeAccessOf). A CLI with its own unfenced tools is not.
 */
export const fencedWithoutFileAccess = (engine, { claude = false } = {}) =>
  Boolean(claude) || Boolean(engine && (!engine.cli || /acp/i.test(String(engine.mode || ""))));
