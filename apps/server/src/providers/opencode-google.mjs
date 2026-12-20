// «Google AI Ultra» — Google's per-user-quota sign-in («Connect with Gemini») that OpenCode 2.6+ ships as its built-in
// provider `google-ai-plan`. It runs on a Google AI Ultra plan even where Antigravity is closed to the account.
//
// Google allowlisted OpenCode's own OAuth client for this and counts the traffic by OpenCode's User-Agent, so Griffin
// never copies that client into its own code: it runs the official `opencode` 2.x binary (image: /usr/local/bin/opencode-2,
// scripts/fetch-opencode.mjs) and lets it hold the grant. The card is an openai-* account with { plan: "google-ultra" };
// its turns go through opencode.mjs with this file's flavor, always on the isolated security profile (the plan follows
// Google's Unpaid Services Terms: prompts and answers are logged and may be read by people).
//
// Sign-in on a server without a browser: `opencode auth login google-ai-plan` prints Google's link and listens on
// http://127.0.0.1:<port>/oauth2callback. The owner signs in on his own browser, which then fails to open that local
// address; he pastes the address bar here and submit() replays it to the listener on this machine, which finishes the
// code exchange itself (DPoP, nonce and refresh token stay inside opencode).
import { spawn as nodeSpawn, execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { accountEgressEnv } from "../account-egress.mjs";
import { resetFromText } from "../plan-fallback.mjs";
import { tr } from "../i18n.mjs";
import { buildIsolatedProcessEnv } from "./isolation.mjs";

const execFileAsync = promisify(nodeExecFile);

export const GOOGLE_ULTRA_PLAN = "google-ultra";
/** OpenCode's provider id for the plan (`-m google-ai-plan/<model>`). */
export const GOOGLE_ULTRA_PROVIDER = "google-ai-plan";
export const DEFAULT_GOOGLE_ULTRA_MODEL = "gemini-4-hydrogen";
// OpenCode's list (google-ai-plan.ts): the only ids Google's per-user quota endpoint accepts. Hydrogen is Google's default.
export const GOOGLE_ULTRA_MODELS = [
  { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
  { id: "gemini-4-neon", name: "Gemini 4 Neon" },
  { id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
  { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite" },
  { id: "gemini-flash-lite-latest", name: "Gemini Flash-Lite Latest" },
];
const LOGIN_TTL_MS = 15 * 60_000;
// Griffin's effort → the plan's thinking level (opencode `-m provider/model#variant`). Tried on a real Ultra account
// 2026-12-17: low, medium and high are accepted; minimal, max and xhigh answer «Variant unavailable».
const EFFORT_VARIANT = { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };
export const googleUltraVariant = (effort) => EFFORT_VARIANT[String(effort || "").toLowerCase()] || "";

export function resolveOpenCode2Binary({ customBin = "", env = process.env } = {}) {
  if (customBin) return customBin;
  for (const p of [env?.GRIFFIN_OPENCODE2_BIN, "/usr/local/bin/opencode-2", "/usr/bin/opencode-2"].filter(Boolean)) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return "opencode-2";
}

/** The account's own opencode home: the same folder its turns use (opencode.mjs), so the grant in opencode.db is shared. */
export function googleUltraHome(dataDir, id) {
  return path.join(dataDir, "opencode-homes", id);
}

/** The isolated env of an opencode 2 process for this account: its own HOME/XDG dirs and its own fixed exit, nothing else. */
export function googleUltraEnv({ home, configHome = "", egress = null, extra = {}, base = process.env } = {}) {
  const dirs = {
    HOME: home,
    XDG_CONFIG_HOME: configHome || path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
  };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = buildIsolatedProcessEnv({
    base,
    extra: {
      ...dirs,
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      // A login must never try to open a browser on the server.
      BROWSER: "true",
      NO_COLOR: "1",
      ...extra,
    },
  });
  return accountEgressEnv(env, egress);
}

const stripAnsi = (s) => String(s || "").replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");

/**
 * What a failed turn means for Griffin: the plan's allowance (plan_limit, with its reset), a sign-in to redo (auth),
 * or nothing special. The texts are the ones OpenCode's google-ai-plan plugin writes from Google's errors.
 */
export function classifyGoogleUltraError(message, { type = "", now = Date.now() } = {}) {
  const text = String(message || "");
  if (/sign-in expired|sign in again|run \/connect|didn't grant access to your plan/i.test(text)) return { code: "auth" };
  if (/model not found|ProviderModelNotFound|provider .*google-ai-plan.* not found|unknown provider/i.test(`${text} ${type}`)) {
    return { code: "auth", message: tr("حساب Google AI Ultra هنوز وارد نشده؛ در «موتورها» روی همین کارت «ورود» را بزنید.") };
  }
  if (/doesn't have an eligible|Upgrade to Google AI Ultra/i.test(text)) {
    return { code: "auth", message: tr("این حساب گوگل پلن Google AI Ultra ندارد ({detail})", { detail: text.slice(0, 200) }) };
  }
  if (/monthly .*allowance|reached your monthly/i.test(text)) {
    return { code: "plan_limit", autoFallback: true, resetsAt: resetFromText(text, now) };
  }
  // A per-minute burst: OpenCode already waited and retried; the turn can move on.
  if (/limiting requests right now/i.test(text)) return { code: "plan_limit", autoFallback: true };
  return {};
}

/** The email(s) `opencode auth list` shows when the plan is signed in, or [] (the label of a google-ai-plan credential is
 *  its email; this home holds nothing but the plan, so every address in a listing that names the plan is the plan's). */
export function parseAuthList(output) {
  const text = stripAnsi(output);
  if (!/google ai ultra|google-ai-plan/i.test(text)) return [];
  return [...new Set(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [])];
}

/**
 * The sign-in of «Google AI Ultra» accounts, with the same face as codex-cli.mjs's createCodexCliAuth:
 * start / status / submit / identity / logout / cancel. `memory` keeps «signed in» across restarts (get/set per id).
 */
export function createGoogleUltraAuth({ dataDir = "", binary = "", egressOf = () => null, spawnImpl = nodeSpawn, execFileImpl = execFileAsync, fetchImpl = globalThis.fetch, env = process.env, now = () => Date.now(), memory = null, onConnected = () => {} } = {}) {
  const flows = new Map(); // id -> { status, url, redirect, child, error, expiresAt, output }
  const idents = new Map(); // id -> { value, at }
  const bin = () => resolveOpenCode2Binary({ customBin: binary, env });
  const envOf = (id) => googleUltraEnv({ home: googleUltraHome(dataDir, id), egress: egressOf(id), base: env });

  async function refreshIdentity(id) {
    try {
      const { stdout = "", stderr = "" } = await execFileImpl(bin(), ["auth", "list", "--standalone"], { env: envOf(id), cwd: googleUltraHome(dataDir, id), timeout: 30_000 });
      const emails = parseAuthList(`${stdout}\n${stderr}`);
      const listed = /google ai ultra|google-ai-plan/i.test(stripAnsi(`${stdout}\n${stderr}`));
      const signedIn = emails.length > 0 || listed;
      memory?.set?.(id, signedIn);
      const value = signedIn ? { email: emails[0] || null, plan: "Google AI Ultra", method: "opencode-cli" } : null;
      idents.set(id, { value, at: now() });
      return value;
    } catch {
      const value = idents.get(id)?.value || (memory?.get?.(id) ? { email: null, plan: "Google AI Ultra", method: "opencode-cli" } : null);
      idents.set(id, { value, at: now() });
      return value;
    }
  }
  function identity(id) {
    const cur = idents.get(id);
    if (!cur || now() - cur.at > 60_000) {
      idents.set(id, { value: cur?.value || (memory?.get?.(id) ? { email: null, plan: "Google AI Ultra", method: "opencode-cli" } : null), at: now() });
      refreshIdentity(id);
    }
    return idents.get(id)?.value || null;
  }

  const kill = (flow) => {
    try { flow?.child?.kill("SIGTERM"); } catch {}
  };

  return {
    async start(id) {
      this.cancel(id);
      const home = googleUltraHome(dataDir, id);
      const childEnv = envOf(id);
      const child = spawnImpl(bin(), ["auth", "login", GOOGLE_ULTRA_PROVIDER, "--method", "google", "--standalone"], { cwd: home, env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
      const flow = { plan: GOOGLE_ULTRA_PLAN, status: "pending", url: null, redirect: null, child, output: "", error: null, expiresAt: now() + LOGIN_TTL_MS };
      flows.set(id, flow);
      const urlReady = new Promise((resolve, reject) => {
        const onData = (chunk) => {
          flow.output = (flow.output + stripAnsi(chunk)).slice(-16_000);
          if (!flow.url) {
            const m = flow.output.match(/https:\/\/accounts\.google\.com\/o\/oauth2\/[^\s│]+/);
            if (m) {
              flow.url = m[0];
              try { flow.redirect = new URL(flow.url).searchParams.get("redirect_uri"); } catch {}
              resolve();
            }
          }
        };
        child.stdout?.on("data", onData);
        child.stderr?.on("data", onData);
        child.once("error", (error) => {
          const msg = error?.code === "ENOENT" ? tr("باینری opencode-2 در این نصب نیست؛ نصب باید به نسخهٔ تازه به‌روز شود.") : String(error?.message || error);
          Object.assign(flow, { status: "failed", error: msg });
          reject(new Error(msg));
        });
        child.once("close", (code) => {
          if (flows.get(id) !== flow) return;
          const failed = /Google sign-in failed[^\n]*|didn't return[^\n]*|didn't grant[^\n]*|unexpected identity[^\n]*|cancelled[^\n]*/i.exec(flow.output);
          if (code === 0 && !failed) {
            Object.assign(flow, { status: "ready", child: null });
            memory?.set?.(id, true);
            refreshIdentity(id).finally(() => {
              try { onConnected(id); } catch {}
            });
          } else if (flow.status === "pending") {
            Object.assign(flow, { status: "failed", child: null, error: failed ? failed[0].trim() : tr("ورود تمام نشد (کد {code})", { code }) });
          }
          if (!flow.url) reject(new Error(flow.error || tr("opencode لینک ورود نداد")));
        });
      });
      await Promise.race([urlReady, new Promise((_, reject) => setTimeout(() => reject(new Error(tr("opencode در ۳۰ ثانیه لینک ورود نداد"))), 30_000).unref?.())]).catch((error) => {
        kill(flow);
        if (flow.status === "pending") Object.assign(flow, { status: "failed", error: String(error?.message || error) });
        throw error;
      });
      return this.status(id);
    },
    status(id) {
      const flow = flows.get(id);
      if (!flow) return { status: "idle" };
      if (flow.status === "pending" && now() >= flow.expiresAt) {
        kill(flow);
        Object.assign(flow, { status: "failed", error: tr("مهلت ۱۵ دقیقه‌ای ورود تمام شد؛ دوباره شروع کنید.") });
      }
      return {
        plan: GOOGLE_ULTRA_PLAN,
        status: flow.status,
        ...(flow.url ? { verificationUrl: flow.url } : {}),
        needsCodePaste: true,
        hint: tr("بعد از ورود، مرورگر به آدرسی مثل http://127.0.0.1:…/oauth2callback?… می‌رود که باز نمی‌شود؛ همان آدرس کامل نوار مرورگر را اینجا بچسبانید."),
        ...(flow.error ? { error: flow.error } : {}),
        expiresAt: flow.expiresAt,
      };
    },
    identity,
    refreshIdentity,
    /** The pasted address bar of the failed local page: replayed to opencode's listener on this machine. */
    async submit(id, pasted) {
      const flow = flows.get(id);
      if (!flow || flow.status !== "pending" || !flow.redirect) throw new Error(tr("نشست ورودی باز نیست؛ «ورود» را دوباره بزنید."));
      let got;
      try {
        got = new URL(String(pasted || "").trim());
      } catch {
        throw new Error(tr("آدرس کامل نوار مرورگر را بچسبانید (با http://127.0.0.1:…/oauth2callback?code=…)."));
      }
      const want = new URL(flow.redirect);
      if (!got.searchParams.get("code") && !got.searchParams.get("error")) throw new Error(tr("در این آدرس code نیست؛ آدرس کامل نوار مرورگر را بعد از ورود بچسبانید."));
      // Only the query of what was pasted travels; the host and path are always opencode's own local listener.
      const local = new URL(want.toString());
      local.search = got.search;
      const res = await fetchImpl(local.toString(), { signal: AbortSignal.timeout(30_000) }).catch((error) => ({ ok: false, status: 0, error }));
      // The listener answers when the exchange is done; give the process a moment to write the grant and exit.
      const until = now() + 20_000;
      while (flow.status === "pending" && now() < until) await new Promise((r) => setTimeout(r, 250));
      if (flow.status === "pending" && !res.ok) {
        throw new Error(res.status === 400 ? tr("این آدرس به این نشست ورود نمی‌خورد (state فرق دارد یا کد قبلاً استفاده شده)؛ «شروع دوباره» را بزنید.") : tr("پاسخ ورود نیامد ({detail})", { detail: res.status || res.error?.message || "?" }));
      }
      return this.status(id);
    },
    async logout(id) {
      memory?.set?.(id, false);
      idents.set(id, { value: null, at: now() });
      // Removing the grant file is the sure logout: `auth logout` would ask which account in a picker.
      const db = path.join(googleUltraHome(dataDir, id), ".local", "share", "opencode");
      try { fs.rmSync(db, { recursive: true, force: true }); } catch {}
    },
    cancel(id) {
      const flow = flows.get(id);
      flows.delete(id);
      if (flow?.status === "pending") kill(flow);
    },
  };
}

/**
 * The flavor opencode.mjs runs a «Google AI Ultra» card with: opencode 2 with a private server per turn (--standalone,
 * no background service left behind), the plan's models, the account's own exit, and Google's errors read as
 * plan_limit / auth. `signedIn(id)` answers from the sign-in (createGoogleUltraAuth().identity).
 */
export function googleUltraFlavor({ id, binary = "", egress = null, signedIn = () => true, execFileImpl = execFileAsync, env = process.env } = {}) {
  const resolveBinary = () => resolveOpenCode2Binary({ customBin: binary, env });
  return {
    mode: "google-ultra",
    // A subscription card to the rest of Griffin (doctor.mjs probes it through health(), never as an OpenAI key).
    plan: GOOGLE_ULTRA_PLAN,
    defaultModel: DEFAULT_GOOGLE_ULTRA_MODEL,
    modelPrefix: GOOGLE_ULTRA_PROVIDER,
    models: GOOGLE_ULTRA_MODELS,
    args: ["--standalone"],
    // No effort chosen: Google's own default thinking level.
    variant: googleUltraVariant,
    resolveBinary,
    env: (current) => accountEgressEnv(current, egress),
    classifyError: (message, info) => classifyGoogleUltraError(message, info),
    async health() {
      try {
        await execFileImpl(resolveBinary(), ["--version"], { env: buildIsolatedProcessEnv({ base: env }), timeout: 8_000 });
      } catch (error) {
        return { ok: false, mode: "google-ultra", error: error?.code === "ENOENT" ? tr("باینری opencode-2 در این نصب نیست؛ نصب باید به‌روز شود.") : tr("opencode-2 آماده نیست ({detail})", { detail: error?.message || error }) };
      }
      if (!signedIn(id)) return { ok: false, status: 401, mode: "google-ultra", error: "not_signed_in" };
      return { ok: true, status: 200, mode: "google-ultra" };
    },
  };
}
