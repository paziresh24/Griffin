import test from "node:test";
import assert from "node:assert/strict";
import { cleanPolicy, policyGuard, ruleFor } from "../src/guard.mjs";

// The owner's tool rules: the strictest matching rule wins, a deny is never asked, an ask asks him.
const tool = (calls, name) => ({ description: name, execute: async (args) => (calls.push([name, args]), { content: [{ type: "text", text: "ran" }] }) });
const text = (out) => JSON.parse(out.content[0].text);

test("ruleFor: patterns with *, the strictest match wins", () => {
  const rules = [{ pattern: "kube_*", action: "allow" }, { pattern: "kube_delete", action: "ask" }, { pattern: "*delete*", action: "deny" }];
  assert.equal(ruleFor("kube_get", rules).action, "allow");
  assert.equal(ruleFor("kube_delete", rules).action, "deny");
  assert.equal(ruleFor("arvan_dns_list", rules), null);
  assert.equal(ruleFor("gitlab.mr", [{ pattern: "gitlab_*", action: "deny" }]), null, "a dot in a name is literal, not any character");
});

test("cleanPolicy keeps valid rules once each and says what is wrong", () => {
  assert.deepEqual(cleanPolicy([{ pattern: " kube_* ", action: "ask" }, { pattern: "kube_*", action: "deny" }]), [{ pattern: "kube_*", action: "ask" }]);
  assert.throws(() => cleanPolicy([{ pattern: "rm -rf", action: "deny" }]), /not a tool name or pattern/);
  assert.throws(() => cleanPolicy([{ pattern: "x", action: "maybe" }]), /not allow, ask or deny/);
});

test("policyGuard: deny refuses without asking, ask runs only on his yes, allow and unmatched tools pass", async () => {
  const calls = [];
  const asked = [];
  let answer = "بله";
  const asks = { confirm: async (_chat, q) => (asked.push(q.question), { answer }) };
  const approvals = [];
  const store = { recordApproval: (a) => approvals.push(a.decision), appendEvent: () => {} };
  const rules = [{ pattern: "arvan_*", action: "ask" }, { pattern: "kube_delete", action: "deny" }, { pattern: "gitlab_*", action: "allow" }];
  const tools = policyGuard({ arvan_dns_create: tool(calls, "arvan_dns_create"), kube_delete: tool(calls, "kube_delete"), gitlab_mr: tool(calls, "gitlab_mr"), web_fetch: tool(calls, "web_fetch") }, { rules, chatId: "c1", asks, store });
  const denied = await tools.kube_delete.execute({ name: "x" });
  assert.equal(denied.isError, true);
  assert.match(text(denied).error, /kube_delete/);
  assert.equal(asked.length, 0);
  await tools.arvan_dns_create.execute({ domain: "a.ir" });
  assert.equal(asked.length, 1);
  answer = "نه";
  const no = await tools.arvan_dns_create.execute({ domain: "b.ir" });
  assert.equal(no.isError, true);
  await tools.gitlab_mr.execute({});
  await tools.web_fetch.execute({});
  assert.deepEqual(calls.map((c) => c[0]), ["arvan_dns_create", "gitlab_mr", "web_fetch"]);
  assert.deepEqual(approvals, ["blocked", "approved", "denied"]);
  assert.equal(policyGuard(tools, { rules: [] }), tools, "no rules: the tools as they are");
});
