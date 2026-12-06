// A per-account cap on turns running at once. A subscription's own CLI (Codex, Antigravity, an ACP agent) is
// one person's plan: many chats firing together is what looks like a farm and what vendors throttle (GLM's
// plan serves only 2-4 at a time). The turn that finds the account full waits its place; the cap is
// GRIFFIN_SUBSCRIPTION_MAX_TURNS (default 2), 0 = no cap.

export const DEFAULT_MAX_TURNS = 2;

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
