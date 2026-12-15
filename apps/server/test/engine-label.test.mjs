import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { beforeAt, isDefaultEngineLabel, reconcileConnectedLabel, sanitizeEngineLabel } from "../src/engine-label.mjs";

describe("engine-label", () => {
  it("extracts email prefix and rejects default labels", () => {
    assert.equal(beforeAt("erfankhani2585@gmail.com"), "erfankhani2585");
    assert.equal(isDefaultEngineLabel("Google Antigravity"), true);
    assert.equal(sanitizeEngineLabel("Google Antigravity"), "");
    assert.equal(sanitizeEngineLabel("erfankhani2585"), "erfankhani2585");
  });

  it("resets stale label matching previous email on re-login", () => {
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "erfankhani1386",
        email: "erfankhani2585@gmail.com",
        prevEmail: "erfankhani1386@gmail.com",
        plan: "antigravity",
      }),
      { resetLabel: true, nextEmail: "erfankhani2585@gmail.com" },
    );
  });

  it("resets legacy ASCII handle on Antigravity/Codex when switching to another email", () => {
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "ahajiabedi87",
        email: "erfankhani2585@gmail.com",
        prevEmail: "",
        plan: "antigravity",
      }),
      { resetLabel: true, nextEmail: "erfankhani2585@gmail.com" },
    );
  });

  it("preserves deliberate custom non-email labels (Persian or distinct)", () => {
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "حساب شرکت",
        email: "erfankhani2585@gmail.com",
        prevEmail: "erfankhani1386@gmail.com",
        plan: "antigravity",
      }),
      { resetLabel: false, nextEmail: "erfankhani2585@gmail.com" },
    );
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "my-backup",
        email: "erfankhani2585@gmail.com",
        prevEmail: "erfankhani1386@gmail.com",
        plan: "antigravity",
      }),
      { resetLabel: false, nextEmail: "erfankhani2585@gmail.com" },
    );
  });

  it("keeps label when email did not change", () => {
    assert.deepEqual(
      reconcileConnectedLabel({
        label: "erfankhani2585",
        email: "erfankhani2585@gmail.com",
        prevEmail: "erfankhani2585@gmail.com",
        plan: "antigravity",
      }),
      { resetLabel: false, nextEmail: "erfankhani2585@gmail.com" },
    );
  });
});
