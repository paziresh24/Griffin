// A per-account cap on turns running at once for a subscription's own CLI (Codex, Antigravity, an ACP agent):
// many chats firing together on one person's plan is what vendors throttle (GLM's plan served only 2-4 at a
// time). Off by default since 2026-12-28 (owner: «کلا صف رو خاموشش کن»): with jobs on the same account, the
// cap of 2 left people's own chats «connecting» behind them for minutes. GRIFFIN_SUBSCRIPTION_MAX_TURNS=N turns
// it back on for an install whose vendor throttles; 0 or unset = no cap.

export const DEFAULT_MAX_TURNS = 0;

export function maxTurnsFromEnv(env = process.env) {
  const raw = env.GRIFFIN_SUBSCRIPTION_MAX_TURNS;
  if (raw == null || raw === "") return DEFAULT_MAX_TURNS;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_TURNS;
}

export function createTurnGate(max = DEFAULT_MAX_TURNS) {
  let active = 0;
  const queue = [];
  const release = () => {
    active -= 1;
    const next = queue.shift();
    if (next) {
      active += 1;
      next();
    }
  };
  return {
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
    /** Resolves with a one-shot release when a place is free. */
    acquire() {
      if (!max || active < max) {
        active += 1;
        return Promise.resolve(once(release));
      }
      return new Promise((resolve) => queue.push(() => resolve(once(release))));
    },
  };
}

const once = (fn) => {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    fn();
  };
};

/**
 * agent.send waits for a place in the gate and gives it back when the run ends (or send throws). A run that
 * is cancelled while it still waits is never started.
 */
export function gateAgent(agent, gate) {
  if (!gate) return agent;
  return new Proxy(agent, {
    get(target, prop) {
      if (prop !== "send") return Reflect.get(target, prop, target);
      return async (message, sendOptions) => {
        const release = await gate.acquire();
        try {
          const run = await target.send(message, sendOptions);
          Promise.resolve(run.wait()).then(release, release);
          return run;
        } catch (error) {
          release();
          throw error;
        }
      };
    },
  });
}
