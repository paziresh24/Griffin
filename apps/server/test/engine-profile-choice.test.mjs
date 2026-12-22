// End to end on the real server (demo mode, temp data dir): the owner picks معتمد / ایزوله for every engine
// (owner 2026-12-22: «اجرا در پروفایل امنیتی ایزوله — چرا یه سری پروایدرا رو این حالتن و نمیشه تغییرشون داد ؟»).
// Free/anonymous engines still start isolated, and the card learns that default so it can ask before lifting one.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { freePort } from "./host-update-rig.mjs";

const SRC = new URL("../src/index.mjs", import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("every engine kind takes the owner's trusted/isolated choice; free ones default isolated", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-profile-"));
  const seed = openStore(path.join(dir, "griffin.sqlite"));
  const engines = {
    "openai-groq": { preset: "groq", securityProfile: "isolated" },
    "openai-mimo": { plan: "mimo" },
    "openai-anon": { baseUrl: "https://free.example/v1", allowAnonymous: true },
    opencode: { model: "big-pickle", opencodeMode: "cli", securityProfile: "isolated" },
    "claude-2": {},
    "cursor-2": {},
  };
  seed.setKv("engines", JSON.stringify(Object.keys(engines).map((id) => ({ id, kind: id.split("-")[0], enabled: true }))));
  for (const [id, cfg] of Object.entries(engines)) seed.setKv(`provider:${id}`, JSON.stringify(cfg));
  seed.close();

  const port = await freePort();
  const log = fs.openSync(path.join(dir, "server.log"), "w");
  const env = { ...process.env, GRIFFIN_DEMO: "1", GRIFFIN_DATA: dir, GRIFFIN_WORKSPACE: path.join(dir, "ws"), GRIFFIN_BROKER_SOCKET: path.join(dir, "broker.sock"), GRIFFIN_CLAUDE_CODE: "off", PORT: String(port), HOST: "127.0.0.1", GRIFFIN_HOST: "127.0.0.1", GRIFFIN_AUTH: "off", HOME: dir, TZ: "UTC" };
  const child = spawn(process.execPath, [SRC], { env, stdio: ["ignore", log, log] });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      const hard = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(hard);
    }
    fs.closeSync(log);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {}
    if (i > 250 || child.exitCode !== null) throw new Error(`server did not start:\n${fs.readFileSync(path.join(dir, "server.log"), "utf8").slice(-2000)}`);
    await sleep(100);
  }
  const cards = async () => Object.fromEntries((await (await fetch(`${base}/api/providers`)).json()).providers.map((p) => [p.id, p]));
  const patch = (id, body) => fetch(`${base}/api/providers/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  let byId = await cards();
  for (const id of ["openai-groq", "openai-mimo", "openai-anon", "opencode"]) {
    assert.equal(byId[id].securityProfile, "isolated", id);
    assert.equal(byId[id].securityDefault, "isolated", id);
  }
  for (const id of ["claude-2", "cursor-2"]) {
    assert.equal(byId[id].securityProfile, "trusted", id);
    assert.equal(byId[id].securityDefault, "trusted", id);
  }

  // Flip every one of them, then back: the choice sticks, the default does not move.
  for (const id of Object.keys(engines)) {
    const next = byId[id].securityProfile === "isolated" ? "trusted" : "isolated";
    const res = await patch(id, { securityProfile: next });
    assert.equal(res.status, 200, `${id}: ${await res.text()}`);
  }
  byId = await cards();
  for (const id of ["openai-groq", "openai-mimo", "openai-anon", "opencode"]) {
    assert.equal(byId[id].securityProfile, "trusted", id);
    assert.equal(byId[id].securityDefault, "isolated", `${id} still starts isolated`);
  }
  for (const id of ["claude-2", "cursor-2"]) assert.equal(byId[id].securityProfile, "isolated", id);

  assert.equal((await patch("claude-2", { securityProfile: "root" })).status, 400);
});
