import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import {
  DEFAULT_GOOGLE_ULTRA_MODEL,
  GOOGLE_ULTRA_MODELS,
  classifyGoogleUltraError,
  createGoogleUltraAuth,
  googleUltraFlavor,
  parseAuthList,
} from "../src/providers/opencode-google.mjs";
import { createOpenCodeProvider } from "../src/providers/opencode.mjs";
import { PROVIDER_OPENAI, SECURITY_ISOLATED, SECURITY_TRUSTED, createProviders, securityProfileOf, setAccounts } from "../src/providers/index.mjs";
import { PLANS } from "../src/subscription-auth.mjs";

const GOOGLE_URL = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x.apps.googleusercontent.com&redirect_uri=http%3A%2F%2F127.0.0.1%3A40123%2Foauth2callback&response_type=code&state=STATE1&nonce=n";

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.exitCode = null;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    setImmediate(() => child.emit("close", null));
  };
  return child;
}

describe("Google AI Ultra through opencode 2", () => {
  it("reads Google's errors the way OpenCode's plugin words them", () => {
    const now = Date.parse("2026-12-17T10:00:00Z");
    const monthly = classifyGoogleUltraError("You've reached your monthly Google AI Ultra allowance in third-party apps. It resets in 2d 3h. Switch to a Gemini API key", { now });
    assert.equal(monthly.code, "plan_limit");
    assert.equal(monthly.autoFallback, true);
    assert.equal(monthly.resetsAt, now + (2 * 24 + 3) * 3_600_000);
    assert.equal(classifyGoogleUltraError("Google is limiting requests right now. Retrying shortly.").code, "plan_limit");
    assert.equal(classifyGoogleUltraError("Your Google AI Ultra plan sign-in expired. Run /connect to sign in with Google again.").code, "auth");
    const noPlan = classifyGoogleUltraError("Your Google account doesn't have an eligible Google AI Ultra plan. Upgrade to Google AI Ultra at https://ai.dev/ultra");
    assert.equal(noPlan.code, "auth");
    assert.match(noPlan.message, /Google AI Ultra ندارد/);
    assert.equal(classifyGoogleUltraError("Model not found: google-ai-plan/gemini-4-hydrogen").code, "auth");
    assert.deepEqual(classifyGoogleUltraError("some other failure"), {});
  });

  it("takes the signed-in email from `auth list`", () => {
    assert.deepEqual(parseAuthList("No authenticated integrations"), []);
    assert.deepEqual(parseAuthList("\x1b[1mGoogle AI Ultra plan\x1b[0m\n  google  someone@gmail.com\n"), ["someone@gmail.com"]);
    assert.deepEqual(parseAuthList("other@x.com\n"), []);
  });

  it("is a plan card on opencode with its own flavor, trusted unless the card says isolated", () => {
    assert.equal(PLANS["google-ultra"].model, DEFAULT_GOOGLE_ULTRA_MODEL);
    assert.equal(securityProfileOf({ id: "openai-gu", kind: PROVIDER_OPENAI, config: { plan: "google-ultra" } }), SECURITY_TRUSTED);
    assert.equal(securityProfileOf({ id: "openai-gu", kind: PROVIDER_OPENAI, config: { plan: "google-ultra", securityProfile: SECURITY_ISOLATED } }), SECURITY_ISOLATED);
    setAccounts([{ id: "openai-gu", kind: PROVIDER_OPENAI }, { id: "openai-gi", kind: PROVIDER_OPENAI }]);
    try {
      const providers = createProviders({
        accounts: [
          { id: "openai-gu", plan: "google-ultra", model: "" },
          { id: "openai-gi", plan: "google-ultra", model: "", securityProfile: SECURITY_ISOLATED },
        ],
        dataDir: os.tmpdir(),
      });
      assert.equal(providers["openai-gu"].securityProfile, SECURITY_TRUSTED);
      assert.equal(providers["openai-gi"].securityProfile, SECURITY_ISOLATED);
      assert.equal(providers["openai-gu"].mode, "google-ultra");
      assert.equal(providers["openai-gu"].plan, "google-ultra");
      assert.equal(providers["openai-gu"].defaultModel, DEFAULT_GOOGLE_ULTRA_MODEL);
    } finally {
      setAccounts([]);
    }
    // The free/Zen card cannot be made trusted: only a flavor can.
    assert.equal(createOpenCodeProvider({ id: "opencode", securityProfile: SECURITY_TRUSTED }).securityProfile, SECURITY_ISOLATED);
  });

  it("runs a turn on opencode 2: --standalone, google-ai-plan model, the account's exit, Google errors mapped", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-gu-"));
    try {
      const spawned = [];
      let script = "ok";
      const spawnImpl = (bin, args, opts) => {
        spawned.push({ bin, args, opts });
        const child = fakeChild();
        setImmediate(() => {
          child.stdout.write(JSON.stringify({ type: "step_start", sessionID: `ses_gu_${spawned.length}` }) + "\n");
          if (script === "ok") {
            child.stdout.write(JSON.stringify({ type: "text", part: { text: "OK" } }) + "\n");
            child.stdout.write(JSON.stringify({ type: "step_finish", part: { tokens: { input: 10, output: 2 } } }) + "\n");
          } else {
            child.stdout.write(JSON.stringify({ type: "error", error: { type: "provider.error", message: "You've reached your monthly Google AI Ultra allowance in third-party apps. It resets in 5h 0m." } }) + "\n");
          }
          child.stdout.end();
          child.exitCode = 0;
          child.emit("close", 0);
        });
        return child;
      };
      const flavor = googleUltraFlavor({ id: "openai-gu", binary: "/opt/opencode-2", egress: { proxyUrl: "http://10.0.0.9:3128", timezone: "Europe/Dublin" } });
      const oc = createOpenCodeProvider({ id: "openai-gu", dataDir: tmp, flavor, defaultModel: "", spawnImpl });
      assert.deepEqual(await oc.listModels(), GOOGLE_ULTRA_MODELS);
      const events = [];
      const agent = oc.create({});
      const res = await (await agent.send("hi", { onDelta: ({ update }) => events.push(update) })).wait();
      assert.equal(res.status, "finished");
      assert.ok(events.some((e) => e.type === "text-delta" && e.text === "OK"));
      const { bin, args, opts } = spawned[0];
      assert.equal(bin, "/opt/opencode-2");
      assert.deepEqual(args.slice(0, 2), ["run", "--standalone"]);
      assert.equal(args[args.indexOf("-m") + 1], "google-ai-plan/gemini-4-hydrogen");  // no effort: Google's default level
      assert.equal(opts.env.HTTPS_PROXY, "http://10.0.0.9:3128");
      assert.equal(opts.env.TZ, "Europe/Dublin");
      assert.equal(opts.env.XDG_DATA_HOME, path.join(tmp, "opencode-homes", "openai-gu", ".local", "share"));
      assert.equal(opts.env.GRIFFIN_TOKEN, undefined);

      script = "limit";
      const res2 = await (await oc.create({}).send("hi", { model: { id: "gemini-4-neon" }, effort: "xhigh" })).wait();
      assert.equal(res2.status, "error", JSON.stringify(res2));
      assert.equal(res2.error.code, "plan_limit", JSON.stringify(res2));
      assert.equal(res2.error.autoFallback, true);
      assert.ok(res2.error.resetsAt > Date.now());
      // Griffin's effort becomes the plan's thinking level; xhigh is not one of Google's, so it is «high».
      assert.equal(spawned[1].args[spawned[1].args.indexOf("-m") + 1], "google-ai-plan/gemini-4-neon#high");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("signs in on a server: shows Google's link, replays the pasted address to opencode's local listener", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-gu-auth-"));
    const remembered = new Map();
    const connected = [];
    let child;
    let fetched = null;
    let listed = "No authenticated integrations";
    try {
      const auth = createGoogleUltraAuth({
        dataDir: tmp,
        binary: "/opt/opencode-2",
        spawnImpl: (bin, args, opts) => {
          assert.deepEqual(args, ["auth", "login", "google-ai-plan", "--method", "google", "--standalone"]);
          assert.equal(opts.env.HOME, path.join(tmp, "opencode-homes", "openai-gu"));
          assert.equal(opts.env.BROWSER, "true");
          child = fakeChild();
          setImmediate(() => child.stdout.write(`│\n●  Complete Google sign-in in your browser.\n│\n●  ${GOOGLE_URL}\n│\n◇  Waiting for authorization...\n`));
          return child;
        },
        fetchImpl: async (url) => {
          fetched = url;
          setImmediate(() => {
            listed = "Google AI Ultra plan\n  google  owner@gmail.com";
            child.emit("close", 0);
          });
          return { ok: true, status: 200 };
        },
        execFileImpl: async () => ({ stdout: listed, stderr: "" }),
        memory: { get: (id) => remembered.get(id) === true, set: (id, v) => remembered.set(id, v) },
        onConnected: (id) => connected.push(id),
      });
      const st = await auth.start("openai-gu");
      assert.equal(st.status, "pending");
      assert.equal(st.verificationUrl, GOOGLE_URL);
      assert.equal(st.needsCodePaste, true);

      await assert.rejects(auth.submit("openai-gu", "not a url"), /آدرس کامل/);
      // Whatever host was pasted, only its query goes — to opencode's own listener on this machine.
      const done = await auth.submit("openai-gu", "http://evil.example:40123/oauth2callback?state=STATE1&code=4%2Fabc&scope=x");
      assert.equal(new URL(fetched).host, "127.0.0.1:40123");
      assert.equal(new URL(fetched).pathname, "/oauth2callback");
      assert.equal(new URL(fetched).searchParams.get("code"), "4/abc");
      assert.equal(done.status, "ready");
      assert.equal(remembered.get("openai-gu"), true);
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(connected, ["openai-gu"]);
      assert.equal((await auth.refreshIdentity("openai-gu")).email, "owner@gmail.com");

      await auth.logout("openai-gu");
      assert.equal(remembered.get("openai-gu"), false);
      assert.equal(auth.identity("openai-gu"), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reports a failed exchange instead of hanging", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-gu-fail-"));
    let child;
    try {
      const auth = createGoogleUltraAuth({
        dataDir: tmp,
        spawnImpl: () => {
          child = fakeChild();
          setImmediate(() => child.stdout.write(`●  ${GOOGLE_URL}\n`));
          return child;
        },
        fetchImpl: async () => {
          setImmediate(() => {
            child.stdout.write("■  Google sign-in failed: invalid_grant\n└  Failed\n");
            setImmediate(() => child.emit("close", 1));
          });
          return { ok: false, status: 400 };
        },
        execFileImpl: async () => ({ stdout: "", stderr: "" }),
      });
      await auth.start("openai-gu");
      const st = await auth.submit("openai-gu", "http://127.0.0.1:40123/oauth2callback?state=STATE1&code=bad");
      assert.equal(st.status, "failed");
      assert.match(st.error, /invalid_grant/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
