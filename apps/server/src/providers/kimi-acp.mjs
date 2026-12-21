import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promptUsage } from "./acp-core.mjs";
import { kimiWindows } from "./plan-transports.mjs";

// Kimi Code (kimi acp) answers a failed turn with `end_turn` and no error; its main agent's wire.jsonl records
// the real outcome as a `turn.ended` line. This is T3 Code's makeKimiPromptOutcomeWatch (provider-acp-registry
// kimiAcp.ts) in Griffin's terms: remember how long the log is before the prompt, and after it read what the
// prompt appended.

const NATIVE_SESSION_ID = /^[\w-]+$/;
const POLLS = 40;
const POLL_MS = 50;

/** «provider.rate_limit» is the plan's limit; a connection error is the network; the rest is the agent's. */
export function kimiTurnFailure(ended) {
  if (!ended || ended.reason !== "failed") return undefined;
  const code = ended.error?.code;
  return {
    message: ended.error?.message || "Kimi stopped this turn because of an error.",
    ...(code === "provider.rate_limit" ? { code: "plan_limit" } : code === "provider.connection_error" ? { code: "engine_unavailable" } : code ? { code } : {}),
    ...(ended.error?.retryable != null ? { retryable: Boolean(ended.error.retryable) } : {}),
  };
}

/** The last main-agent `turn.ended` among the complete lines of `text`, or null. */
export function lastTurnEnded(text) {
  let ended = null;
  for (const line of String(text).split("\n")) {
    if (!line.includes('"turn.ended"')) continue;
    try {
      const r = JSON.parse(line);
      if (r?.type === "turn.ended" && r.agentId === "main" && typeof r.reason === "string") ended = r;
    } catch {
      /* a partial or foreign line */
    }
  }
  return ended;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * flavor.watchPromptOutcome for Kimi: called before the prompt ({sessionId, env}), returns the check the core
 * runs after it (result -> failure | undefined).
 */
export async function kimiPromptOutcomeWatch({ sessionId, env = process.env, sleepImpl = sleep } = {}) {
  const noOutcome = async () => undefined;
  if (!NATIVE_SESSION_ID.test(String(sessionId || ""))) return noOutcome;
  const sessions = path.join(env.KIMI_CODE_HOME || path.join(env.HOME || os.homedir(), ".kimi-code"), "sessions");
  const findWire = () => {
    try {
      for (const workspace of fs.readdirSync(sessions)) {
        const p = path.join(sessions, workspace, sessionId, "agents", "main", "wire.jsonl");
        if (fs.existsSync(p)) return p;
      }
    } catch {
      /* no sessions folder yet */
    }
    return null;
  };
  const before = findWire();
  let offset = 0;
  try {
    offset = before ? fs.statSync(before).size : 0;
  } catch {
    offset = 0;
  }
  return async (result) => {
    if (result?.stopReason !== "end_turn") return undefined;
    const wire = before || findWire(); // a new session's log can first appear with its first prompt
    if (!wire) return undefined;
    for (let i = 0; i < POLLS; i++) {
      let buf;
      try {
        buf = fs.readFileSync(wire).subarray(offset);
      } catch {
        return undefined;
      }
      const complete = buf.lastIndexOf(0x0a) + 1;
      const ended = lastTurnEnded(buf.subarray(0, complete).toString("utf8"));
      if (ended) return kimiTurnFailure(ended);
      await sleepImpl(POLL_MS); // Kimi writes turn.ended on a microtask after it answers the prompt
    }
    return undefined; // the log has no outcome for this turn: take the answer as it came
  };
}

/**
 * Kimi's usage: its PromptResponse has no token counts, only the ACP `usage_update`
 * ({ used, size, cost: { amount, currency } }) — `used` is the context the last request carried, a floor
 * for what the turn read. 46/46 Kimi runs were stored with 0 tokens because only inputTokens was read.
 */
export function kimiUsage(u) {
  const counted = promptUsage(u);
  if (counted) return counted;
  if (!u || typeof u !== "object") return null;
  const used = Number(u.used);
  if (!Number.isFinite(used) || used <= 0) return null;
  const size = Number(u.size);
  const amount = Number(u.cost?.amount);
  return {
    input: used,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    contextTokens: used,
    ...(Number.isFinite(size) && size > 0 ? { contextWindow: size } : {}),
    ...(Number.isFinite(amount) && amount > 0 ? { reportedCost: { amount, currency: String(u.cost.currency || "USD") } } : {}),
  };
}

// Only Kimi's own hosts get the account's token, whatever the agent's config says.
const KIMI_USAGE_BASE = /^https:\/\/api\.kimi\.(?:com|ai)\/coding\/v1\/?$/;
/**
 * Kimi Code's plan windows for the account whose HOME is `home`: its own sign-in (.kimi-code/credentials/kimi-code.json)
 * asks <base>/usages, as `kimi`'s /usage does. Its ACP /usage shows only the session's tokens, so this is the one way in.
 * The access token lives 15 minutes and only Kimi refreshes it (a refresh here would rotate the grant under the running
 * agent), so an expired one is said as such: the reading after the account's next turn fills in.
 */
export async function readKimiUsage({ home, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const dir = path.join(String(home || ""), ".kimi-code");
  let cred = null;
  try {
    cred = JSON.parse(fs.readFileSync(path.join(dir, "credentials", "kimi-code.json"), "utf8"));
  } catch {
    /* not signed in */
  }
  if (!cred?.access_token) return { error: "not signed in" };
  if (Number(cred.expires_at) * 1000 < now + 30_000) return { error: "token_expired" };
  let base = "https://api.kimi.com/coding/v1";
  try {
    const set = /\[providers\."managed:kimi-code"\][^[]*?base_url\s*=\s*"([^"]+)"/.exec(fs.readFileSync(path.join(dir, "config.toml"), "utf8"))?.[1];
    if (set && KIMI_USAGE_BASE.test(set)) base = set;
  } catch {
    /* the default host */
  }
  try {
    const res = await fetchImpl(`${base.replace(/\/+$/, "")}/usages`, { headers: { Authorization: `Bearer ${cred.access_token}`, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { error: `http ${res.status}` };
    return { windows: kimiWindows(await res.json()) };
  } catch (error) {
    return { error: String(error?.message || error).slice(0, 200) };
  }
}

/** What Kimi does differently from a plain ACP agent. */
export const KIMI_QUIRKS = {
  watchPromptOutcome: kimiPromptOutcomeWatch,
  readUsage: readKimiUsage,
  usage: kimiUsage,
  // Kimi's MCP client ends a tool call after 60 s: ask_owner is answered before that (mcp-bridge.mjs).
  mcpCallTimeoutMs: 60_000,
  // Kimi may retain its original MCP argv. Account-wide argv cannot be safely resumed.
  restartLegacyMcp: true,
};
