import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { beforeAt, isDefaultEngineLabel, reconcileConnectedLabel, sanitizeEngineLabel } from "../src/engine-label.mjs";

describe("engine-label", () => {
  it("extracts email prefix and rejects default labels", () => {
    assert.equal(beforeAt("user.one@example.com"), "user.one");
    assert.equal(isDefaultEngineLabel("Google Antigravity"), true);
    assert.equal(sanitizeEngineLabel("Google Antigravity"), "");
    assert.equal(sanitizeEngineLabel("user.one"), "user.one");
  });

  it("resets stale label matching previous email on re-login", () => {
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "user.two",
        email: "user.one@example.com",
        prevEmail: "user.two@example.com",
        plan: "antigravity",
      }),
      { resetLabel: true, nextEmail: "user.one@example.com" },
    );
  });

  it("resets legacy ASCII handle on Antigravity/Codex when switching to another email", () => {
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "ahajiabedi87",
        email: "user.one@example.com",
        prevEmail: "",
        plan: "antigravity",
      }),
      { resetLabel: true, nextEmail: "user.one@example.com" },
    );
  });

  it("preserves deliberate custom non-email labels (Persian or distinct)", () => {
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "حساب شرکت",
        email: "user.one@example.com",
        prevEmail: "user.two@example.com",
        plan: "antigravity",
      }),
      { resetLabel: false, nextEmail: "user.one@example.com" },
    );
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "my-backup",
        email: "user.one@example.com",
        prevEmail: "user.two@example.com",
        plan: "antigravity",
      }),
      { resetLabel: false, nextEmail: "user.one@example.com" },
    );
  });

  it("keeps label when email did not change", () => {
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "user.one",
        email: "user.one@example.com",
        prevEmail: "user.one@example.com",
        plan: "antigravity",
      }),
      { resetLabel: false, nextEmail: "user.one@example.com" },
    );
  });
});
