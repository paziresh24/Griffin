import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

/** What Kimi does differently from a plain ACP agent. */
export const KIMI_QUIRKS = {
  watchPromptOutcome: kimiPromptOutcomeWatch,
  // Kimi may retain its original MCP argv. Account-wide argv cannot be safely resumed.
  restartLegacyMcp: true,
};
