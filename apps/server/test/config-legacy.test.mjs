// A value older installs stored under a since-renamed option still reads and saves under today's name.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createConfig } from "../src/config.mjs";

test("TELEGRAM_DM_MODE: the old assistant-mode name reads and saves as assistant", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-config-legacy-"));
  const store = openStore(path.join(dir, "app.db"));
  try {
    const old = "ir" + "is";
    store.setKv("config", JSON.stringify({ TELEGRAM_DM_MODE: old }));
    const config = createConfig({ store });
    assert.equal(config.view().find((c) => c.key === "TELEGRAM_DM_MODE").value, "assistant");
    assert.doesNotThrow(() => config.set({ TELEGRAM_DM_MODE: old }));
    assert.equal(JSON.parse(store.getKv("config")).TELEGRAM_DM_MODE, "assistant");
    config.set({ TELEGRAM_DM_MODE: "inbox" });
    assert.equal(config.view().find((c) => c.key === "TELEGRAM_DM_MODE").value, "inbox");
    assert.throws(() => config.set({ TELEGRAM_DM_MODE: "other" }), /must be one of assistant, inbox/);
  } finally {
    store.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
