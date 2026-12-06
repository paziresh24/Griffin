// غیرمتمرکز / متمرکز (owner's plan 2026-12-06): one setting, personal by default, changeable from the UI,
// and it never turns the agents' network or a tool off.
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG_SCHEMA, INSTALL_MODES, createConfig, installMode } from "../src/config.mjs";

function memStore() {
  const kv = new Map();
  return { getKv: (k) => kv.get(k) ?? null, setKv: (k, v) => kv.set(k, v) };
}

test("install mode: personal unless set to central, from the UI or the env", () => {
  const before = process.env.GRIFFIN_INSTALL_MODE;
  delete process.env.GRIFFIN_INSTALL_MODE;
  try {
    const config = createConfig({ store: memStore() });
    assert.equal(installMode(), "personal");
    config.set({ INSTALL_MODE: "central" });
    assert.equal(installMode(), "central");
    config.set({ INSTALL_MODE: "" });
    assert.equal(installMode(), "personal");
    process.env.GRIFFIN_INSTALL_MODE = "central";
    assert.equal(installMode(), "central");
    process.env.GRIFFIN_INSTALL_MODE = "something-else";
    assert.equal(installMode(), "personal");
    assert.throws(() => config.set({ INSTALL_MODE: "cloud" }), /one of personal, central/);
  } finally {
    if (before === undefined) delete process.env.GRIFFIN_INSTALL_MODE;
    else process.env.GRIFFIN_INSTALL_MODE = before;
  }
});

test("install mode: a live setting that names both modes and limits nothing", () => {
  const spec = CONFIG_SCHEMA.find((c) => c.key === "INSTALL_MODE");
  assert.ok(spec, "INSTALL_MODE is in CONFIG_SCHEMA");
  assert.deepEqual(spec.options, INSTALL_MODES);
  assert.equal(spec.live, true);
  assert.match(spec.label, /خاموش نمی‌کند/);
});
