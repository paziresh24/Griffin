import test from "node:test";
import assert from "node:assert/strict";
import { createKube } from "../src/kube.mjs";

// A command that ran in the pod and exited non-zero is its own error: no second path runs it again, and the
// error is not «all paths failed» (which sent the agent to report the cluster unreachable).
const vault = { item: async () => "token-x" };
const clusters = { prod: { api: "https://k8s.test", emergency: { host: "203.0.113.10", port: 22, user: "griffin", kubectl: "kubectl" } } };
const call = { namespace: "app", pod: "app-1", command: ["sh", "-c", "python3 job.py"] };

test("an in-pod non-zero exit over SSH ends there with the command's own error", async () => {
  let apiCalls = 0;
  const sshRun = async () => ({ stdout: Buffer.alloc(0), stderr: "Traceback …\nValueError: boom\ncommand terminated with exit code 1\n" });
  const kube = createKube({ vault, clusters, sshRun, fetchImpl: async () => (apiCalls++, new Response("{}", { status: 500 })) });
  await assert.rejects(kube.exec("prod", call), (error) => {
    assert.match(error.message, /ValueError: boom/);
    assert.doesNotMatch(error.message, /all paths failed/);
    assert.deepEqual(error.attempts.map((a) => a.path), ["emergency-ssh"]);
    return true;
  });
  assert.equal(apiCalls, 0, "the API exec path did not run the command a second time");
});

test("a broken SSH path still falls through and reports every attempt", async () => {
  const sshRun = async () => ({ stdout: Buffer.alloc(0), stderr: "ssh: connect to host 203.0.113.10 port 22: Operation timed out" });
  const kube = createKube({ vault, clusters, sshRun, fetchImpl: async () => new Response("{}", { status: 500 }) });
  await assert.rejects(kube.exec("prod", call), (error) => {
    assert.match(error.message, /all paths failed for prod/);
    assert.deepEqual(error.attempts.map((a) => a.path), ["emergency-ssh", "public-api-exec"]);
    return true;
  });
});
