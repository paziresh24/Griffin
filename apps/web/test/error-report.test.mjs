import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clientErrorPayload, routeKind, watchClientErrors } from "../src/error-report.js";

describe("browser error report", () => {
  it("names the kind of page, never the address", () => {
    assert.equal(routeKind("#/c/0314cc1d-b41b-4b7d-979f-4dae90774b02"), "chat");
    assert.equal(routeKind("#/settings/providers"), "settings");
    assert.equal(routeKind(""), "home");
    assert.equal(routeKind("#/private-route"), "other");
  });

  it("keeps the type and first-party bundle frames without the error message", () => {
    const e = new TypeError("boom");
    e.stack = "TypeError: boom\n    at f (https://agent.example.com/assets/index-abc12345.js:10:5)\n    at https://agent.example.com/assets/vendor-xyz12345.js:2:1\n    at https://other.example.ir/assets/index-abc12345.js:3:4";
    const p = clientErrorPayload(e, "#/c/abc", "https://agent.example.com");
    assert.equal(p.type, "TypeError");
    assert.ok(!JSON.stringify(p).includes("boom"));
    assert.deepEqual(p.frames, [{ file: "index-abc12345.js", line: 10, col: 5 }, { file: "vendor-xyz12345.js", line: 2, col: 1 }]);
    assert.equal(p.route, "chat");
    assert.ok(!JSON.stringify(p).includes("agent.example.com"));
  });

  it("sends each error once and at most five a minute", () => {
    const listeners = {};
    const win = { addEventListener: (n, f) => { listeners[n] = f; }, location: { hash: "#/" } };
    const sent = [];
    watchClientErrors(win, (b) => sent.push(b));
    const errors = Array.from({ length: 8 }, (_, i) => {
      const error = new Error(`private text ${i}`);
      error.stack = `Error: private text\n    at /assets/index-abc12345.js:${i + 1}:1`;
      return error;
    });
    listeners.error({ error: errors[0] });
    listeners.unhandledrejection({ reason: errors[0] });
    for (const error of errors) listeners.error({ error });
    assert.equal(sent.length, 5);
    watchClientErrors(win, () => assert.fail("watching twice must not add listeners"));
  });
});

it("reports console failures without argument text and preserves the original console", () => {
  const calls = [];
  const sent = [];
  const win = { console: { error: (...args) => calls.push(args) }, location: { hash: "#/c/private" } };
  const report = watchClientErrors(win, (body) => sent.push(body));
  const error = new TypeError("private message");
  win.console.error("private title", error, { secret: true });
  report(error);
  win.console.error("plain text");
  assert.deepEqual(calls, [["private title", error, { secret: true }], ["plain text"]]);
  assert.deepEqual(sent.map((e) => [e.source, e.type]), [["console", "TypeError"], ["console", "Error"]]);
  assert.doesNotMatch(JSON.stringify(sent), /private|secret|plain text/);
});
