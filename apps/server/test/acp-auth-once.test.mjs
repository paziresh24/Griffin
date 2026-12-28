import test from "node:test";
import assert from "node:assert/strict";
import { authenticateOnce } from "../src/providers/acp-core.mjs";

// A fake agent that, like agy, cancels an authenticate still running when a second one arrives.
function fakeAgent() {
  let pending = null;
  const conn = {
    calls: 0,
    request(method) {
      assert.equal(method, "authenticate");
      conn.calls += 1;
      if (pending) pending.reject(Object.assign(new Error("Sign-in was cancelled."), { rpc: { code: -32800 } }));
      return new Promise((resolve, reject) => {
        pending = { reject };
        setTimeout(() => {
          pending = null;
          resolve({});
        }, 20);
      });
    },
  };
  return conn;
}

test("a sign-in check and a chat signing in at once share one authenticate, so agy cancels neither", async () => {
  const conn = fakeAgent();
  await Promise.all([authenticateOnce(conn, "oauth-personal"), authenticateOnce(conn, "oauth-personal")]);
  assert.equal(conn.calls, 1);
  await authenticateOnce(conn, "oauth-personal");
  assert.equal(conn.calls, 2, "a later sign-in asks again");
});

test("an authenticate the agent cancelled is asked once more; other errors stay errors", async () => {
  let n = 0;
  const cancelledOnce = { request: async () => (++n === 1 ? Promise.reject(Object.assign(new Error("Sign-in was cancelled."), { rpc: { code: -32800 } })) : {}) };
  assert.deepEqual(await authenticateOnce(cancelledOnce, "m"), {});
  assert.equal(n, 2);
  const refused = { request: async () => Promise.reject(Object.assign(new Error("Authentication required"), { rpc: { code: -32000 } })) };
  await assert.rejects(authenticateOnce(refused, "m"), /Authentication required/);
});
