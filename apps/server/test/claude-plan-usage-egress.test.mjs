import test from "node:test";
import assert from "node:assert/strict";
import { createClaudeProvider } from "../src/providers/claude.mjs";

test("planUsage goes out through the account's own exit, telemetry off (it went out bare before)", async () => {
  let seen = null;
  const queryImpl = ({ options }) => {
    seen = options.env;
    return { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({ rate_limits: { five_hour: { utilization: 0.1 } } }), close() {}, [Symbol.asyncIterator]: async function* () {} };
  };
  const p = createClaudeProvider({ apiKey: "sk-ant-oat01-test", queryImpl, egress: { proxyUrl: "socks5://10.0.0.9:1080", timezone: "Europe/Berlin" } });
  await p.planUsage({ timeoutMs: 2000 }).catch(() => null);
  assert.ok(seen, "the plan read ran");
  assert.equal(seen.HTTPS_PROXY, "socks5://10.0.0.9:1080");
  assert.equal(seen.TZ, "Europe/Berlin");
  assert.equal(seen.DISABLE_TELEMETRY, "1");
});
