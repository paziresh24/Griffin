import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// Kimi already signed in: the start call answers «ready» with no link and nothing pending to poll.
// The wizard must finish on that answer (toast + onDone), or it sits on «waiting for approval» forever.
const src = fs.readFileSync(new URL("../src/components/Providers.jsx", import.meta.url), "utf8");
const from = src.indexOf("export function PlanSignin(");
const start = src.slice(src.indexOf("const start = async () => {", from), src.indexOf("const submit = async () => {", from));

test("PlanSignin.start finishes at once when the agent answers ready", () => {
  assert.match(start, /r\?\.status === "ready"[\s\S]*onDone\(account\)/);
  assert.match(start, /r\?\.status === "failed"[\s\S]*setProblem/);
});
