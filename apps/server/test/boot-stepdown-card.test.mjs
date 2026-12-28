import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { KINDS } from "../src/providers/ids.mjs";
import { STEPDOWN_OFFERS_KEY } from "../src/plan-fallback.mjs";
import { freePort } from "./host-update-rig.mjs";

// A restart with a step-down card still open: the runner's boot pass asks stepDownFor about that chat while
// index.mjs is still loading. It read the model cache before its declaration and every restart crashed
// (ReferenceError: Cannot access 'modelCache' before initialization; an install stayed down until patched by hand, 2026-12-28).
const SRC = new URL("../src/index.mjs", import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("the server starts while a step-down card is open", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-boot-stepdown-"));
  fs.mkdirSync(path.join(dir, "workspace"), { recursive: true });
  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("engines", JSON.stringify([...KINDS.map((id) => ({ id, enabled: false, removed: true })), { id: "openai-codex", kind: "openai", label: "C", enabled: true }]));
  // A plan account: its model list comes from the model cache, the read that crashed.
  store.setKv("provider:openai-codex", JSON.stringify({ plan: "codex", model: "gpt-5.5" }));
  // Unpinned: its candidates go through the plan account's model list (a pinned one skips that read).
  const chat = store.createChat({ title: "stepdown", mode: "agent", model: null });
  store.setKv(STEPDOWN_OFFERS_KEY, { [chat.id]: { fromModel: "claude-opus", toModel: "deepseek-flash", at: Date.now() } });
  store.close?.();

  const port = await freePort();
  const child = spawn(process.execPath, [SRC], {
    env: {
      ...process.env, GRIFFIN_DEMO: "", GRIFFIN_DATA: dir, GRIFFIN_WORKSPACE: path.join(dir, "workspace"),
      GRIFFIN_BROKER_SOCKET: path.join(dir, "broker.sock"), GRIFFIN_NETWORK: "off", GRIFFIN_ACCOUNTING: "off",
      GRIFFIN_TELEGRAM: "off", PORT: String(port), HOST: "127.0.0.1", GRIFFIN_HOST: "127.0.0.1", GRIFFIN_AUTH: "off", HOME: dir, TZ: "UTC",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d.toString()));
  t.after(async () => {
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let ok = false;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      ok = (await fetch(`http://127.0.0.1:${port}/healthz`)).ok;
      if (ok) break;
    } catch {}
    await sleep(80);
  }
  assert.ok(ok, `server did not start: ${stderr.split("\n").filter((l) => /Error|at /.test(l)).slice(0, 4).join(" | ")}`);
});
