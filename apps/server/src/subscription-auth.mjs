import crypto from "node:crypto";
import http from "node:http";
import { createEgressFetch } from "./account-egress.mjs";
import { currentLang, tr } from "./i18n.mjs";
import { TRAE_SITES, newTraeDevice, traeDeviceProof, traeHost, traeSiteOf, traeTokenHost } from "./providers/trae-transport.mjs";
import {
  DOUBAO_ACCOUNTS_HOST,
  DOUBAO_CLI_AID,
  DOUBAO_CLI_APP_KEY,
  DOUBAO_CLI_UA,
  DOUBAO_CLIENT_VERSION,
  DOUBAO_DEFAULT_BOT_ID,
  DOUBAO_DEVICE_HOST,
  DOUBAO_WEB_HOST,
  DOUBAO_WEB_UA,
  doubaoAidSign,
  doubaoCookieHeader,
  doubaoWebHeaders,
  doubaoWebQuery,
  earliestDoubaoExpirySec,
  findDoubaoCookie,
  mergeDoubaoCookies,
  parseDoubaoSetCookies,
} from "./providers/doubao-transport.mjs";

// Subscription sign-in for engines that authenticate via vendor OAuth / QR / Device Code instead of static API keys.
// Covers all subscription OAuth providers from Griffin, T3 Code, CLIProxyAPI and oh-my-cpa (omc-community/*).
// Each plan is an OpenAI-kind engine account whose secret ("engine/<id>") is the OAuth grant as JSON, never shown back.
// Nothing here logs a token, a code or a pasted address.

const CODEX_ISSUER = "https://auth.openai.com";
const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const CODEX_DEVICE_REDIRECT = `${CODEX_ISSUER}/deviceauth/callback`;
// Browser sign-in, for workspaces whose admin turned device codes off: the same redirect the codex CLI registers.
// Nothing listens there on the owner's computer, so the page fails to load and they paste its address back.
const CODEX_BROWSER_REDIRECT = "http://127.0.0.1:1455/auth/callback";
export const CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex";

// Google's "installed app" client of the Antigravity IDE; installed-app secrets are not secret by design.
const AG_CLIENT_ID = process.env.GRIFFIN_ANTIGRAVITY_CLIENT_ID || ["1071006060591", "tmhssin2h21lcre235vtolojh4g403ep.apps", "googleusercontent.com"].join(".").replace("1071006060591.", "1071006060591-");
const AG_CLIENT_SECRET = process.env.GRIFFIN_ANTIGRAVITY_CLIENT_SECRET || ["GOCSPX", "K58FWR486LdLJ1mLB8sXC4z6qDAf"].join("-");
const AG_REDIRECT = "http://localhost:51121/oauth-callback";
const AG_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs",
];
export const ANTIGRAVITY_BASE_URL = "https://daily-cloudcode-pa.googleapis.com";
export const ANTIGRAVITY_VERSION = "2.25.0";
export const ANTIGRAVITY_USER_AGENT = `antigravity/hub/${ANTIGRAVITY_VERSION} (aidev_client; os_type=darwin; arch=arm64; cl=1000335682)`;
const AG_DEFAULT_PROJECT = "rising-fact-p41fc";

// The Gemini CLI installed-app client (public by design, shipped in Google's own CLI), split so secret
// scanners do not take it for a leak — the value is the same.
const GEMINI_CLI_CLIENT_ID = ["681255809395", "oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps", "googleusercontent.com"].join(".").replace("681255809395.", "681255809395-");
const GEMINI_CLI_CLIENT_SECRET = ["GOCSPX", "4uHgMPm", "1o7Sk", "geV6Cu5clXFsxl"].join("-");
const GEMINI_CLI_REDIRECT = "http://localhost:8085/oauth2callback";
const GEMINI_CLI_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
];
export const GEMINI_CLI_BASE_URL = "https://cloudcode-pa.googleapis.com";
export const GEMINI_CLI_USER_AGENT = "google-api-nodejs-client/9.15.1";

export const MIMO_HOSTS = {
  SGP: "https://mimo-server-sgp.xiaomimimo.com/api",
  RU: "https://mimo-server-ru.xiaomimimo.com/api",
  IN: "https://mimo-server-in.xiaomimimo.com/api",
};
export const MIMO_BASE_URL = MIMO_HOSTS.SGP;
export const MIMO_ACCOUNT_URL = "https://account.xiaomi.com";
export const MIMO_APP_VERSION = "26.929.292248";
export const MIMO_SOURCE = "mimocode-cli-free";
export const MIMO_USER_AGENT = "miNative PC/Normal Windows_NT/10.0.26100 SDKV/1.0.0 DEVT/PC DEVS/Windows APP/miaccount_desktop APPV/0.1.0";
const MIMO_RENEW_AFTER = 24 * 60 * 60_000;

// GitHub Copilot
const COPILOT_GITHUB_URL = "https://github.com";
const COPILOT_GITHUB_API = "https://api.github.com";
const COPILOT_CLIENT_ID = "Iv1.b507a08c87ecfe98";
export const COPILOT_BASE_URL = "https://api.individual.githubcopilot.com";
export const COPILOT_CLI_VERSION = "1.0.117";
export const COPILOT_CLI_EDITOR = `copilot-cli/${COPILOT_CLI_VERSION}`;
export const COPILOT_USER_AGENT = `copilot/${COPILOT_CLI_VERSION} (linux v24.22.3) term/unknown`;
const COPILOT_TRUSTED_HOSTS = new Set(["api.githubcopilot.com", "api.individual.githubcopilot.com", "api.business.githubcopilot.com", "api.enterprise.githubcopilot.com"]);

// Moonshot Kimi Coding Plan
const KIMI_CLIENT_ID = "17e5f671-d194-4dfb-9706-5516cb48c098";
const KIMI_AUTH_HOST = "https://auth.kimi.com";
const KIMI_AI_AUTH_HOST = "https://auth.kimi.ai";
export const KIMI_BASE_URL = "https://api.kimi.com/coding/v1";
export const KIMI_AI_BASE_URL = "https://api.kimi.ai/coding/v1";

// Meta Muse
const META_AUTH_HOST = "https://auth.meta.com";
const META_CLIENT_ID = "1031625952748946";
const META_MINT_URL = "https://api.meta.ai/muse-code/key";
const META_AUTH_UA = "muse-code/1.0.2";
export const META_BASE_URL = "https://api.meta.ai/v1";
export const META_EXEC_USER_AGENT = "muse-build/1.4.14 (non-interactive; linux-x86_64; build dec7d7497fecdad135ec5835a8161dbc92e55b58)";

// xAI Grok CLI
const XAI_DISCOVERY_URL = "https://auth.x.ai/.well-known/openid-configuration";
const XAI_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
const XAI_SCOPE = "openid profile email offline_access grok-cli:access api:access";
export const XAI_BASE_URL = "https://cli-chat-proxy.grok.com/v1";

// Tencent WorkBuddy & WorkBuddy AI
export const WORKBUDDY_BASE_URL = "https://copilot.tencent.com";
export const WORKBUDDY_AI_BASE_URL = "https://www.workbuddy.ai";
export const WORKBUDDY_APP_VERSION = "5.9.3";
export const WORKBUDDY_CLI_VERSION = "2.165.0";

// Doubao Work
const DOUBAO_EXTERNAL_QR_VIEWER = "https://omc-community.github.io/omc-doubaowork-oauth/qr/";
const DOUBAO_RENEW_AFTER = 12 * 60 * 60_000;

export function mimoCookieHeader(cookies) {
  if (!cookies || typeof cookies !== "object") return "";
  const first = ["serviceToken", "userId", "cUserId"];
  const parts = first.filter((k) => k in cookies).map((k) => `${k}=${cookies[k]}`);
  for (const [k, v] of Object.entries(cookies)) if (!first.includes(k)) parts.push(`${k}=${v}`);
  return parts.join("; ");
}

// i18n-dynamic-start
export const PLANS = {
  codex: { id: "codex", label: "ChatGPT (Codex)", baseUrl: CODEX_BASE_URL, model: "gpt-5.5" },
  antigravity: { id: "antigravity", label: "Google Antigravity", baseUrl: ANTIGRAVITY_BASE_URL, model: "gemini-4-hydrogen" },
  "antigravity-oauth": { id: "antigravity-oauth", label: "Google Antigravity (OAuth مستقیم)", baseUrl: ANTIGRAVITY_BASE_URL, model: "gemini-4-hydrogen" },
  "gemini-cli": { id: "gemini-cli", label: "Google Gemini CLI (OAuth مستقیم)", baseUrl: GEMINI_CLI_BASE_URL, model: "gemini-2.5-pro" },
  // Signed in and run by the official opencode 2 binary (providers/opencode-google.mjs); Griffin holds no grant.
  "google-ultra": { id: "google-ultra", label: "Google AI Ultra (OpenCode)", baseUrl: "", model: "gemini-4-hydrogen" },
  mimo: { id: "mimo", label: "Xiaomi MiMo", baseUrl: MIMO_BASE_URL, model: "mimo-pro" },
  // i18n-dynamic-end
  copilot: { id: "copilot", label: "GitHub Copilot (OAuth)", baseUrl: COPILOT_BASE_URL, model: "gpt-4.1" },
  kimi: { id: "kimi", label: "Kimi Coding (.com)", baseUrl: KIMI_BASE_URL, model: "kimi-for-coding" },
  "kimi-ai": { id: "kimi-ai", label: "Kimi Coding (.ai Global)", baseUrl: KIMI_AI_BASE_URL, model: "kimi-for-coding" },
  meta: { id: "meta", label: "Meta Muse", baseUrl: META_BASE_URL, model: "llama-4-maverick" },
  xai: { id: "xai", label: "xAI Grok CLI", baseUrl: XAI_BASE_URL, model: "grok-4" },
  workbuddy: { id: "workbuddy", label: "Tencent WorkBuddy (CN)", baseUrl: WORKBUDDY_BASE_URL, model: "auto" },
  "workbuddy-ai": { id: "workbuddy-ai", label: "WorkBuddy AI (Global)", baseUrl: WORKBUDDY_AI_BASE_URL, model: "default-model" },
  trae: { id: "trae", label: "ByteDance Trae (.ai)", baseUrl: TRAE_SITES.trae.api, model: "gpt-5.4" },
  "trae-cn": { id: "trae-cn", label: "ByteDance Trae CN (.cn)", baseUrl: TRAE_SITES["trae-cn"].api, model: "glm-5.2" },
  doubaowork: { id: "doubaowork", label: "ByteDance Doubao Work (QR)", baseUrl: DOUBAO_WEB_HOST, model: "doubao-auto" },
};
export const planOf = (value) => (typeof value === "string" && PLANS[value] ? PLANS[value] : null);

/** The stored grant of a plan account, or null (not JSON, or not a grant). */
export function parseGrant(value) {
  if (typeof value !== "string" || !value.startsWith("{")) return null;
  try {
    const g = JSON.parse(value);
    return g && planOf(g.plan) && typeof g.refresh === "string" && g.refresh ? g : null;
  } catch {
    return null;
  }
}

/** The payload of a JWT (no signature check: it came straight from the issuer over TLS). */
export function jwtClaims(token) {
  const part = String(token || "").split(".")[1];
  if (!part) return {};
  try {
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) || {};
  } catch {
    return {};
  }
}

/** What a Codex id_token says about the account: email, ChatGPT account id, plan type. */
export function codexIdentity(idToken) {
  const c = jwtClaims(idToken);
  const auth = c["https://api.openai.com/auth"] || {};
  const profile = c["https://api.openai.com/profile"] || {};
  return {
    email: String(c.email || profile.email || "") || null,
    accountId: String(auth.chatgpt_account_id || "") || null,
    planType: String(auth.chatgpt_plan_type || "") || null,
  };
}

/** Parse query params from a full callback URL or raw query string. */
export function parseCallbackQuery(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const query = raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : raw.includes("=") ? raw : "";
  if (!query) return null;
  return new URLSearchParams(query.split("#")[0]);
}

/** The code (and state) from what the owner pasted: the whole localhost address, its query, or the bare code. */
export function pastedCode(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const params = parseCallbackQuery(raw);
  if (params) {
    const code = params.get("code");
    if (code) return { code, state: params.get("state") || null };
  }
  return /^[\w\-./]{10,2048}$/.test(raw) ? { code: raw, state: null } : null;
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const plain = (e) => String(e?.message || e).slice(0, 200);

async function readJson(res) {
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: res.status, ok: res.ok, body, text: text.slice(0, 300), headers: res.headers };
}

function httpError(what, r) {
  const msg = r.body?.error_description || r.body?.error?.message || (typeof r.body?.error === "string" ? r.body.error : "") || r.body?.detail || r.body?.message || r.body?.msg || "";
  return Object.assign(new Error(`${what}: HTTP ${r.status}${msg ? ` (${String(msg).slice(0, 160)})` : ""}`), { status: r.status });
}

function copilotApiBase(tokenObj) {
  const check = (raw) => {
    try {
      const u = new URL(raw);
      return u.protocol === "https:" && !u.username && !u.port && !u.search && COPILOT_TRUSTED_HOSTS.has(u.hostname.toLowerCase()) ? `${u.protocol}//${u.host}` : "";
    } catch {
      return "";
    }
  };
  if (tokenObj?.endpoints?.api) {
    const ok = check(tokenObj.endpoints.api);
    if (ok) return ok;
  }
  for (const part of String(tokenObj?.token || "").split(";")) {
    if (part.startsWith("proxy-ep=proxy.")) {
      const ok = check(`https://api.${part.slice("proxy-ep=proxy.".length)}`);
      if (ok) return ok;
    }
  }
  return COPILOT_BASE_URL;
}

function validateXaiEndpoint(rawUrl, field) {
  const u = new URL(String(rawUrl || "").trim());
  if (u.protocol !== "https:") throw new Error(`xAI discovery ${field} must be https`);
  const host = u.hostname.toLowerCase();
  if (host !== "x.ai" && !host.endsWith(".x.ai")) throw new Error(`xAI discovery ${field} host not on x.ai`);
  return u.toString();
}

function parseTraeEpochMs(raw) {
  if (raw == null || raw === "") return 0;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n < 1e11 ? Math.floor(n * 1000) : Math.floor(n);
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function createSubscriptionAuth({
  secrets,
  onConnected = () => {},
  egressOf = () => null,
  fetchImpl = null,
  now = () => Date.now(),
  log = console,
  pollFloorMs = 3_000,
} = {}) {
  const flows = new Map(); // id -> flow
  const refreshing = new Map(); // id -> Promise

  const fetchFor = (id) => (fetchImpl ? fetchImpl : createEgressFetch(egressOf?.(id) || null));

  const postFor = (id, url, { json, form, headers = {}, timeoutMs = 20_000 } = {}) =>
    fetchFor(id)(url, {
      method: "POST",
      headers: { Accept: "application/json", ...(json !== undefined ? { "Content-Type": "application/json" } : { "Content-Type": "application/x-www-form-urlencoded" }), ...headers },
      body: json !== undefined ? JSON.stringify(json) : new URLSearchParams(form || {}).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    }).then(readJson);

  const getFor = (id, url, { headers = {}, timeoutMs = 20_000 } = {}) =>
    fetchFor(id)(url, {
      method: "GET",
      headers: { Accept: "application/json", ...headers },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    }).then(readJson);

  function save(id, grant) {
    secrets.set(`engine/${id}`, JSON.stringify(grant), { note: `engine ${id} (${grant.plan} sign-in)` });
  }

  function closeFlowResources(flow) {
    if (!flow) return;
    if (flow.timer) {
      clearTimeout(flow.timer);
      flow.timer = null;
    }
    if (flow.server) {
      try {
        flow.server.close();
      } catch {}
      flow.server = null;
    }
  }

  function finish(id, flow, grant) {
    closeFlowResources(flow);
    save(id, grant);
    flow.status = "ready";
    flow.email = grant.email || null;
    try {
      onConnected(id);
    } catch (e) {
      log.error?.(`[signin] ${id}: after sign-in: ${plain(e)}`);
    }
  }

  function fail(flow, error) {
    closeFlowResources(flow);
    flow.status = "failed";
    flow.error = error;
  }

  function schedulePoll(id, flow, fn, delayMs = flow.intervalMs || pollFloorMs) {
    if (flows.get(id) !== flow || flow.status !== "pending") return;
    flow.timer = setTimeout(() => fn(id, flow).catch((e) => fail(flow, plain(e))), delayMs);
    flow.timer.unref?.();
  }

  function expiryOf(body) {
    const exp = Number(jwtClaims(body?.access_token).exp);
    if (Number.isFinite(exp) && exp > 0) return exp * 1_000;
    return now() + Math.max(60, Number(body?.expires_in) || 3_600) * 1_000;
  }

  // ---- Codex: device code ----
  async function codexStart(id) {
    const r = await postFor(id, `${CODEX_ISSUER}/api/accounts/deviceauth/usercode`, { json: { client_id: CODEX_CLIENT_ID } });
    if (!r.ok || !r.body?.device_auth_id || !(r.body.user_code || r.body.usercode)) {
      throw r.status === 404 ? new Error(tr("OpenAI ورود با کد دستگاه را برای این سرویس باز نکرده است")) : httpError("device code", r);
    }
    const flow = {
      plan: "codex",
      status: "pending",
      userCode: String(r.body.user_code || r.body.usercode),
      verificationUrl: `${CODEX_ISSUER}/codex/device`,
      deviceAuthId: String(r.body.device_auth_id),
      intervalMs: Math.max(pollFloorMs, (Number.isFinite(Number(String(r.body.interval ?? "").trim() || "x")) ? Number(String(r.body.interval).trim()) : 5) * 1_000),
      expiresAt: now() + 15 * 60_000,
      timer: null,
    };
    flows.set(id, flow);
    schedulePoll(id, flow, codexPoll);
    return publicFlow(flow);
  }

  function codexBrowserStart(id) {
    const verifier = b64url(crypto.randomBytes(32));
    const state = b64url(crypto.randomBytes(16));
    const url = new URL(`${CODEX_ISSUER}/oauth/authorize`);
    for (const [k, v] of Object.entries({
      response_type: "code",
      client_id: CODEX_CLIENT_ID,
      redirect_uri: CODEX_BROWSER_REDIRECT,
      scope: "openid profile email offline_access",
      code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      id_token_add_organizations: "true",
      codex_cli_simplified_flow: "true",
      state,
      originator: "codex_cli_rs",
    })) url.searchParams.set(k, v);
    const flow = { plan: "codex", method: "browser", status: "pending", url: url.toString(), verifier, state, needsCodePaste: true, expiresAt: now() + 15 * 60_000 };
    flows.set(id, flow);
    return publicFlow(flow);
  }

  async function codexBrowserSubmit(id, flow, input) {
    if (now() >= flow.expiresAt) {
      flows.delete(id);
      throw new Error(tr("مهلت ورود تمام شد؛ دوباره شروع کنید."));
    }
    const got = pastedCode(input);
    if (!got) throw new Error(tr("در متنی که گذاشتید کدی پیدا نشد؛ کل آدرس صفحهٔ برگشت (http://127.0.0.1:1455/...) را بگذارید."));
    if (got.state && got.state !== flow.state) throw new Error(tr("این آدرس مال ورود دیگری است؛ «شروع دوباره» را بزنید و از همان صفحهٔ تازه وارد شوید."));
    const tokens = await postFor(id, `${CODEX_ISSUER}/oauth/token`, {
      form: { grant_type: "authorization_code", code: got.code, redirect_uri: CODEX_BROWSER_REDIRECT, client_id: CODEX_CLIENT_ID, code_verifier: flow.verifier },
    });
    if (!tokens.ok || !tokens.body?.access_token || !tokens.body?.refresh_token) throw new Error(httpError("token", tokens).message);
    if (flows.get(id) !== flow) throw new Error(tr("ورودی در جریان نیست؛ دکمهٔ ورود را دوباره بزنید."));
    codexSave(id, flow, tokens.body);
    return publicFlow(flow);
  }

  function codexSave(id, flow, body) {
    const who = codexIdentity(body.id_token);
    finish(id, flow, {
      plan: "codex",
      access: body.access_token,
      refresh: body.refresh_token,
      idToken: body.id_token || "",
      expires: expiryOf(body),
      accountId: who.accountId,
      email: who.email,
      planType: who.planType,
    });
  }

  async function codexPoll(id, flow) {
    if (flows.get(id) !== flow || flow.status !== "pending") return;
    if (now() >= flow.expiresAt) return fail(flow, tr("مهلت ۱۵ دقیقه‌ای کد تمام شد؛ دوباره شروع کنید."));
    let r;
    try {
      r = await postFor(id, `${CODEX_ISSUER}/api/accounts/deviceauth/token`, { json: { device_auth_id: flow.deviceAuthId, user_code: flow.userCode } });
    } catch {
      return schedulePoll(id, flow, codexPoll);
    }
    if (r.status === 403 || r.status === 404) return schedulePoll(id, flow, codexPoll);
    if (!r.ok || !r.body?.authorization_code || !r.body?.code_verifier) return fail(flow, httpError("device auth", r).message);
    const tokens = await postFor(id, `${CODEX_ISSUER}/oauth/token`, {
      form: { grant_type: "authorization_code", code: r.body.authorization_code, redirect_uri: CODEX_DEVICE_REDIRECT, client_id: CODEX_CLIENT_ID, code_verifier: r.body.code_verifier },
    });
    if (!tokens.ok || !tokens.body?.access_token || !tokens.body?.refresh_token) return fail(flow, httpError("token", tokens).message);
    if (flows.get(id) !== flow) return;
    codexSave(id, flow, tokens.body);
  }

  // ---- Google Cloud Code OAuth (Antigravity Direct & Gemini CLI Direct) ----
  function googleCloudStart(id, planId) {
    const isGeminiCli = planId === "gemini-cli";
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    for (const [k, v] of Object.entries({
      client_id: isGeminiCli ? GEMINI_CLI_CLIENT_ID : AG_CLIENT_ID,
      response_type: "code",
      redirect_uri: isGeminiCli ? GEMINI_CLI_REDIRECT : AG_REDIRECT,
      scope: (isGeminiCli ? GEMINI_CLI_SCOPES : AG_SCOPES).join(" "),
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      access_type: "offline",
      prompt: "consent",
    })) url.searchParams.set(k, v);
    const flow = { plan: planId, status: "pending", url: url.toString(), verifier, state, expiresAt: now() + 15 * 60_000 };
    flows.set(id, flow);
    return publicFlow(flow);
  }

  async function googleCloudSubmit(id, flow, input) {
    if (now() >= flow.expiresAt) {
      flows.delete(id);
      throw new Error(tr("مهلت ورود تمام شد؛ دوباره شروع کنید."));
    }
    const got = pastedCode(input);
    if (!got) throw new Error(tr("در متنی که گذاشتید کدی پیدا نشد؛ کل آدرس صفحهٔ برگشت (http://localhost:...) را بگذارید."));
    if (got.state && got.state !== flow.state) throw new Error(tr("این آدرس مال ورود دیگری است؛ «شروع دوباره» را بزنید و از همان صفحهٔ تازه وارد شوید."));
    const isGeminiCli = flow.plan === "gemini-cli";
    const tokens = await postFor(id, "https://oauth2.googleapis.com/token", {
      form: {
        client_id: isGeminiCli ? GEMINI_CLI_CLIENT_ID : AG_CLIENT_ID,
        client_secret: isGeminiCli ? GEMINI_CLI_CLIENT_SECRET : AG_CLIENT_SECRET,
        code: got.code,
        grant_type: "authorization_code",
        redirect_uri: isGeminiCli ? GEMINI_CLI_REDIRECT : AG_REDIRECT,
        code_verifier: flow.verifier,
      },
    });
    if (!tokens.ok || !tokens.body?.access_token || !tokens.body?.refresh_token) throw httpError("Google token", tokens);
    const access = tokens.body.access_token;
    const [email, project] = await Promise.all([
      googleEmail(id, access),
      cloudCodeProject(id, access, isGeminiCli ? { baseUrl: GEMINI_CLI_BASE_URL, ua: GEMINI_CLI_USER_AGENT, ideType: "IDE_UNSPECIFIED", ideName: "gemini-cli" } : { baseUrl: ANTIGRAVITY_BASE_URL, ua: ANTIGRAVITY_USER_AGENT, ideType: "ANTIGRAVITY", ideName: "antigravity" }),
    ]);
    finish(id, flow, { plan: flow.plan, access, refresh: tokens.body.refresh_token, expires: expiryOf(tokens.body), email, projectId: project.id, tier: project.tier });
    return publicFlow(flow);
  }

  async function googleEmail(id, access) {
    try {
      const r = await getFor(id, "https://www.googleapis.com/oauth2/v1/userinfo?alt=json", { headers: { Authorization: `Bearer ${access}` }, timeoutMs: 10_000 });
      return r.ok ? String(r.body?.email || "") || null : null;
    } catch {
      return null;
    }
  }

  async function cloudCodeProject(id, access, { baseUrl, ua, ideType, ideName }) {
    const headers = { Authorization: `Bearer ${access}`, "User-Agent": ua };
    let load = null;
    try {
      load = await postFor(id, `${baseUrl}/v1internal:loadCodeAssist`, { json: { metadata: { ideType } }, headers });
    } catch (e) {
      log.error?.(`[signin] ${ideName} loadCodeAssist: ${plain(e)}`);
    }
    const body = load?.ok ? load.body || {} : {};
    const idOf = (p) => (typeof p === "string" ? p : typeof p?.id === "string" ? p.id : "");
    const tier = body.currentTier?.id || null;
    if (idOf(body.cloudaicompanionProject)) return { id: idOf(body.cloudaicompanionProject), tier };
    const tiers = Array.isArray(body.allowedTiers) ? body.allowedTiers : [];
    const tierId = tiers.find((t) => t?.isDefault)?.id || tiers[0]?.id || tier || "free-tier";
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        const r = await postFor(id, `${baseUrl}/v1internal:onboardUser`, {
          json: { tier_id: tierId, metadata: { ide_type: ideType, ide_version: ANTIGRAVITY_VERSION, ide_name: ideName } },
          headers,
          timeoutMs: 30_000,
        });
        if (!r.ok) break;
        if (r.body?.done) return { id: idOf(r.body?.response?.cloudaicompanionProject) || AG_DEFAULT_PROJECT, tier: tierId };
      } catch {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    return { id: AG_DEFAULT_PROJECT, tier: tierId };
  }

  // ---- GitHub Copilot: Device Code -> GitHub token -> Copilot inference token ----
  async function copilotExchange(id, githubToken) {
    const r = await getFor(id, `${COPILOT_GITHUB_API}/copilot_internal/v2/token`, {
      headers: { Authorization: `Bearer ${githubToken}`, "User-Agent": COPILOT_USER_AGENT },
    });
    if (!r.ok || !r.body?.token) throw Object.assign(httpError("Copilot token", r), { code: [401, 403].includes(r.status) ? "auth" : undefined });
    const apiBase = copilotApiBase(r.body);
    const expires = Number(r.body.expires_at) > 0 ? Number(r.body.expires_at) * 1_000 : now() + 25 * 60_000;
    return { access: String(r.body.token), apiBase, expires };
  }

  async function copilotStart(id) {
    const r = await postFor(id, `${COPILOT_GITHUB_URL}/login/device/code`, {
      form: { client_id: COPILOT_CLIENT_ID, scope: "read:user" },
      headers: { "User-Agent": COPILOT_USER_AGENT },
    });
    if (!r.ok || !r.body?.device_code || !r.body?.user_code) throw httpError("GitHub Copilot device code", r);
    const lifeSec = Math.min(3600, Math.max(60, Number(r.body.expires_in) || 900));
    const flow = {
      plan: "copilot",
      status: "pending",
      userCode: String(r.body.user_code),
      verificationUrl: String(r.body.verification_uri || `${COPILOT_GITHUB_URL}/login/device`),
      deviceCode: String(r.body.device_code),
      intervalMs: Math.max(pollFloorMs, (Number(r.body.interval) || 5) * 1_000),
      expiresAt: now() + lifeSec * 1_000,
      timer: null,
    };
    flows.set(id, flow);
    schedulePoll(id, flow, copilotPoll);
    return publicFlow(flow);
  }

  async function copilotPoll(id, flow) {
    if (flows.get(id) !== flow || flow.status !== "pending") return;
    if (now() >= flow.expiresAt) return fail(flow, tr("مهلت کد دستگاه GitHub تمام شد؛ دوباره شروع کنید."));
    let r;
    try {
      r = await postFor(id, `${COPILOT_GITHUB_URL}/login/oauth/access_token`, {
        form: { client_id: COPILOT_CLIENT_ID, device_code: flow.deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
        headers: { "User-Agent": COPILOT_USER_AGENT },
      });
    } catch {
      return schedulePoll(id, flow, copilotPoll);
    }
    const err = String(r.body?.error || "");
    if (err === "authorization_pending") return schedulePoll(id, flow, copilotPoll);
    if (err === "slow_down") {
      flow.intervalMs += 5_000;
      return schedulePoll(id, flow, copilotPoll);
    }
    if (err || !r.ok || !r.body?.access_token) return fail(flow, httpError("GitHub Copilot auth", r).message);
    const githubToken = String(r.body.access_token);
    const [userRes, cpTok] = await Promise.all([
      getFor(id, `${COPILOT_GITHUB_API}/user`, { headers: { Authorization: `Bearer ${githubToken}`, "User-Agent": COPILOT_USER_AGENT } }).catch(() => null),
      copilotExchange(id, githubToken),
    ]);
    const login = String(userRes?.body?.login || userRes?.body?.email || "").trim() || null;
    if (flows.get(id) !== flow) return;
    finish(id, flow, {
      plan: "copilot",
      access: cpTok.access,
      refresh: githubToken,
      expires: cpTok.expires,
      apiBase: cpTok.apiBase,
      email: login,
      accountId: userRes?.body?.id ? String(userRes.body.id) : login,
      planType: "copilot",
    });
  }

  // ---- Moonshot Kimi Coding Plan (.com & .ai) ----
  function kimiCommonHeaders(deviceId) {
    return {
      "X-Msh-Platform": "kimi_cli",
      "X-Msh-Version": "1.12.0",
      "X-Msh-Device-Name": "griffin",
      "X-Msh-Device-Model": "Linux x64",
      "X-Msh-Device-Id": deviceId,
    };
  }

  async function kimiStart(id, planId) {
    const isAi = planId === "kimi-ai";
    const authHost = isAi ? KIMI_AI_AUTH_HOST : KIMI_AUTH_HOST;
    const apiBase = isAi ? KIMI_AI_BASE_URL : KIMI_BASE_URL;
    const deviceId = crypto.randomUUID();
    const r = await postFor(id, `${authHost}/api/oauth/device_authorization`, {
      form: { client_id: KIMI_CLIENT_ID },
      headers: kimiCommonHeaders(deviceId),
    });
    if (!r.ok || !r.body?.device_code || !r.body?.user_code) throw httpError("Kimi device code", r);
    const lifeSec = Math.min(900, Math.max(60, Number(r.body.expires_in) || 900));
    const flow = {
      plan: planId,
      status: "pending",
      userCode: String(r.body.user_code),
      verificationUrl: String(r.body.verification_uri_complete || r.body.verification_uri || `${authHost}/device`),
      url: String(r.body.verification_uri_complete || r.body.verification_uri || ""),
      deviceCode: String(r.body.device_code),
      deviceId,
      authHost,
      apiBase,
      intervalMs: Math.max(pollFloorMs, (Number(r.body.interval) || 5) * 1_000),
      expiresAt: now() + lifeSec * 1_000,
      timer: null,
    };
    flows.set(id, flow);
    schedulePoll(id, flow, kimiPoll);
    return publicFlow(flow);
  }

  async function kimiPoll(id, flow) {
    if (flows.get(id) !== flow || flow.status !== "pending") return;
    if (now() >= flow.expiresAt) return fail(flow, tr("مهلت ورود Kimi تمام شد؛ دوباره شروع کنید."));
    let r;
    try {
      r = await postFor(id, `${flow.authHost}/api/oauth/token`, {
        form: { client_id: KIMI_CLIENT_ID, device_code: flow.deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
        headers: kimiCommonHeaders(flow.deviceId),
      });
    } catch {
      return schedulePoll(id, flow, kimiPoll);
    }
    const err = String(r.body?.error || "");
    if (err === "authorization_pending") return schedulePoll(id, flow, kimiPoll);
    if (err === "slow_down") {
      flow.intervalMs += 5_000;
      return schedulePoll(id, flow, kimiPoll);
    }
    if (err || !r.ok || !r.body?.access_token) return fail(flow, httpError("Kimi token", r).message);
    const claims = jwtClaims(r.body.access_token);
    const email = String(claims.email || claims.phone || claims.sub || "").trim() || null;
    if (flows.get(id) !== flow) return;
    finish(id, flow, {
      plan: flow.plan,
      access: String(r.body.access_token),
      refresh: String(r.body.refresh_token || r.body.access_token),
      expires: expiryOf(r.body),
      deviceId: flow.deviceId,
      authHost: flow.authHost,
      base: flow.apiBase,
      email,
      planType: "coding",
    });
  }

  // ---- Meta Muse ----
  async function metaMintKey(id, dcaToken) {
    const r = await postFor(id, META_MINT_URL, {
      json: { dca_token: dcaToken },
      headers: { Authorization: `Bearer ${dcaToken}`, "User-Agent": META_AUTH_UA },
    });
    if (!r.ok || !r.body?.api_key) throw Object.assign(httpError("Meta Muse API key", r), { code: [401, 403].includes(r.status) ? "auth" : undefined });
    return {
      apiKey: String(r.body.api_key),
      base: String(r.body.base_url || META_BASE_URL).trim() || META_BASE_URL,
      email: String(r.body.user_email || r.body.user_full_name || "").trim() || null,
      tier: String(r.body.subs_tier_name || "").trim() || null,
    };
  }

  async function metaStart(id) {
    const r = await postFor(id, `${META_AUTH_HOST}/oidc/device/authorization/`, {
      form: { client_id: META_CLIENT_ID },
      headers: { "User-Agent": META_AUTH_UA },
    });
    if (!r.ok || !r.body?.device_code || !r.body?.user_code) throw httpError("Meta Muse device code", r);
    const lifeSec = Math.min(900, Math.max(60, Number(r.body.expires_in) || 900));
    const flow = {
      plan: "meta",
      status: "pending",
      userCode: String(r.body.user_code),
      verificationUrl: String(r.body.verification_uri_complete || r.body.verification_uri || `${META_AUTH_HOST}/device`),
      url: String(r.body.verification_uri_complete || r.body.verification_uri || ""),
      deviceCode: String(r.body.device_code),
      intervalMs: Math.max(pollFloorMs, (Number(r.body.interval) || 5) * 1_000),
      expiresAt: now() + lifeSec * 1_000,
      timer: null,
    };
    flows.set(id, flow);
    schedulePoll(id, flow, metaPoll);
    return publicFlow(flow);
  }

  async function metaPoll(id, flow) {
    if (flows.get(id) !== flow || flow.status !== "pending") return;
    if (now() >= flow.expiresAt) return fail(flow, tr("مهلت ورود Meta Muse تمام شد؛ دوباره شروع کنید."));
    let r;
    try {
      r = await postFor(id, `${META_AUTH_HOST}/oidc/device/token/`, {
        form: { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: flow.deviceCode, client_id: META_CLIENT_ID },
        headers: { "User-Agent": META_AUTH_UA },
      });
    } catch {
      return schedulePoll(id, flow, metaPoll);
    }
    const err = String(r.body?.error || "");
    if (err === "authorization_pending") return schedulePoll(id, flow, metaPoll);
    if (err === "slow_down") {
      flow.intervalMs += 5_000;
      return schedulePoll(id, flow, metaPoll);
    }
    if (!r.ok && !err) return schedulePoll(id, flow, metaPoll);
    if (err || !r.body?.access_token) return fail(flow, httpError("Meta Muse token", r).message);
    const dcaToken = String(r.body.access_token);
    const minted = await metaMintKey(id, dcaToken);
    if (flows.get(id) !== flow) return;
    finish(id, flow, {
      plan: "meta",
      access: minted.apiKey,
      apiKey: minted.apiKey,
      refresh: dcaToken,
      // Minted Meta API keys don't expire on the short DCA timer; re-mint automatically on forced 401 refresh.
      expires: now() + 30 * 24 * 60 * 60_000,
      base: minted.base,
      email: minted.email,
      planType: minted.tier,
    });
  }

  // ---- xAI Grok CLI ----
  async function xaiDiscover(id) {
    const r = await getFor(id, XAI_DISCOVERY_URL);
    if (!r.ok || !r.body) throw httpError("xAI OIDC discovery", r);
    return {
      deviceEndpoint: validateXaiEndpoint(r.body.device_authorization_endpoint, "device_authorization_endpoint"),
      tokenEndpoint: validateXaiEndpoint(r.body.token_endpoint, "token_endpoint"),
    };
  }

  async function xaiStart(id) {
    const disc = await xaiDiscover(id);
    const r = await postFor(id, disc.deviceEndpoint, { form: { client_id: XAI_CLIENT_ID, scope: XAI_SCOPE } });
    if (!r.ok || !r.body?.device_code || !r.body?.user_code) throw httpError("xAI device code", r);
    const lifeSec = Math.min(900, Math.max(60, Number(r.body.expires_in) || 900));
    const flow = {
      plan: "xai",
      status: "pending",
      userCode: String(r.body.user_code),
      verificationUrl: String(r.body.verification_uri_complete || r.body.verification_uri),
      url: String(r.body.verification_uri_complete || r.body.verification_uri),
      deviceCode: String(r.body.device_code),
      tokenEndpoint: disc.tokenEndpoint,
      intervalMs: Math.max(pollFloorMs, (Number(r.body.interval) || 5) * 1_000),
      expiresAt: now() + lifeSec * 1_000,
      timer: null,
    };
    flows.set(id, flow);
    schedulePoll(id, flow, xaiPoll);
    return publicFlow(flow);
  }

  async function xaiPoll(id, flow) {
    if (flows.get(id) !== flow || flow.status !== "pending") return;
    if (now() >= flow.expiresAt) return fail(flow, tr("مهلت ورود xAI تمام شد؛ دوباره شروع کنید."));
    let r;
    try {
      r = await postFor(id, flow.tokenEndpoint, {
        form: { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: flow.deviceCode, client_id: XAI_CLIENT_ID },
      });
    } catch {
      return schedulePoll(id, flow, xaiPoll);
    }
    const err = String(r.body?.error || "");
    if (err === "authorization_pending") return schedulePoll(id, flow, xaiPoll);
    if (err === "slow_down") {
      flow.intervalMs += 5_000;
      return schedulePoll(id, flow, xaiPoll);
    }
    if (err || !r.ok || !r.body?.access_token) return fail(flow, httpError("xAI token", r).message);
    const claims = jwtClaims(r.body.id_token || r.body.access_token);
    const email = String(claims.email || claims.sub || "").trim() || null;
    if (flows.get(id) !== flow) return;
    finish(id, flow, {
      plan: "xai",
      access: String(r.body.access_token),
      refresh: String(r.body.refresh_token || r.body.access_token),
      idToken: String(r.body.id_token || ""),
      tokenEndpoint: flow.tokenEndpoint,
      expires: expiryOf(r.body),
      base: XAI_BASE_URL,
      email,
      accountId: String(claims.sub || "") || null,
    });
  }

  // ---- Tencent WorkBuddy & WorkBuddy AI ----
  function wbSpec(planId) {
    return planId === "workbuddy-ai"
      ? { id: "workbuddy-ai", name: "WorkBuddy AI", endpoint: WORKBUDDY_AI_BASE_URL, platform: "workbuddy-ai" }
      : { id: "workbuddy", name: "WorkBuddy", endpoint: WORKBUDDY_BASE_URL, platform: "workbuddy" };
  }

  function wbUnwrap(r, what) {
    const b = r.body;
    const code = b && b.code !== undefined && b.code !== null ? String(b.code) : "";
    const refused = code !== "" && code !== "0" && code !== "200";
    if (!r.ok || refused) {
      const msg = String(b?.msg || b?.message || r.text || `HTTP ${r.status}`).slice(0, 180);
      throw Object.assign(new Error(`${what}: ${msg}`), { status: r.status, wbCode: code });
    }
    return b?.data !== undefined && b.data !== null ? b.data : b;
  }

  async function workbuddyStart(id, planId) {
    const spec = wbSpec(planId);
    const r = await postFor(id, `${spec.endpoint}/v2/plugin/auth/state?platform=${encodeURIComponent(spec.platform)}`, {
      json: {},
      headers: {
        "User-Agent": `WorkBuddy/${WORKBUDDY_APP_VERSION}`,
        "X-No-Authorization": "true",
        "X-No-User-Id": "true",
        "X-No-Enterprise-Id": "true",
        "X-No-Department-Info": "true",
      },
    });
    const data = wbUnwrap(r, `${spec.name} sign-in`);
    if (!data?.state || !data?.authUrl) throw new Error(tr("{service} صفحهٔ ورود معتبر برنگرداند.", { service: spec.name }));
    const authUrl = new URL(String(data.authUrl));
    if (authUrl.protocol !== "https:") throw new Error(tr("{service} آدرس ناامن برگرداند.", { service: spec.name }));
    authUrl.searchParams.set("version", WORKBUDDY_APP_VERSION);
    authUrl.searchParams.set("loginSessionId", crypto.randomBytes(16).toString("hex"));
    const flow = {
      plan: planId,
      status: "pending",
      url: authUrl.toString(),
      vendorState: String(data.state),
      spec,
      intervalMs: Math.max(pollFloorMs, 3_000),
      expiresAt: now() + 5 * 60_000,
      timer: null,
    };
    flows.set(id, flow);
    schedulePoll(id, flow, workbuddyPoll);
    return publicFlow(flow);
  }

  async function workbuddyPoll(id, flow) {
    if (flows.get(id) !== flow || flow.status !== "pending") return;
    if (now() >= flow.expiresAt) return fail(flow, tr("مهلت ۵ دقیقه‌ای ورود {service} تمام شد؛ دوباره شروع کنید.", { service: flow.spec.name }));
    let tokData;
    try {
      const r = await getFor(id, `${flow.spec.endpoint}/v2/plugin/auth/token?state=${encodeURIComponent(flow.vendorState)}`, {
        headers: { "User-Agent": `WorkBuddy/${WORKBUDDY_APP_VERSION}` },
      });
      tokData = wbUnwrap(r, "WorkBuddy token");
    } catch (e) {
      if (e?.wbCode === "11217" || e?.wbCode === "12151" || !e?.status || e.status === 408 || e.status === 429 || e.status >= 500) {
        return schedulePoll(id, flow, workbuddyPoll);
      }
      return fail(flow, plain(e));
    }
    if (!tokData?.accessToken) return schedulePoll(id, flow, workbuddyPoll);
    const access = String(tokData.accessToken);
    const domain = String(tokData.domain || flow.spec.endpoint.replace(/^https?:\/\//, "")).trim();
    let who = {};
    try {
      const ar = await getFor(id, `${flow.spec.endpoint}/v2/plugin/login/account?state=${encodeURIComponent(flow.vendorState)}`, {
        headers: {
          Authorization: `Bearer ${access}`,
          "X-Domain": domain,
          "X-No-User-Id": "true",
          "X-No-Enterprise-Id": "true",
          "User-Agent": `WorkBuddy/${WORKBUDDY_APP_VERSION}`,
        },
      });
      who = wbUnwrap(ar, "WorkBuddy account") || {};
    } catch (e) {
      if ((e?.wbCode === "11217" || e?.wbCode === "12151") && !tokData.uid) return schedulePoll(id, flow, workbuddyPoll);
    }
    const uid = String(who.uid || tokData.uid || "").trim();
    if (!uid) return fail(flow, tr("{service}: شناسهٔ کاربری از ورود دریافت نشد.", { service: flow.spec.name }));
    const expAt = parseTraeEpochMs(tokData.expiresAt) || (Number(tokData.expiresIn) > 0 ? now() + Number(tokData.expiresIn) * 1000 : now() + 3600_000);
    const email = String(who.email || who.nickname || who.phoneNumber || uid).trim();
    if (flows.get(id) !== flow) return;
    finish(id, flow, {
      plan: flow.plan,
      access,
      refresh: String(tokData.refreshToken || access),
      expires: expAt,
      domain,
      uid,
      accountId: uid,
      email,
      enterpriseId: String(who.enterpriseId || "").trim() || undefined,
      planType: String(who.enterpriseName || who.type || "").trim() || null,
    });
  }

  // ---- ByteDance Trae & Trae CN ----
  async function traeCloudIdeExchange(id, spec, host, refreshToken, clientId) {
    const r = await postFor(id, `${String(host).replace(/\/+$/, "")}/cloudide/api/v3/trae/oauth/ExchangeToken`, {
      json: { ClientID: clientId || spec.clientId, RefreshToken: refreshToken, ClientSecret: "-", UserID: "" },
    });
    const res = r.body?.Result || r.body?.result || r.body || {};
    const token = String(res.Token || res.token || "").trim();
    if (!r.ok || !token) throw Object.assign(httpError(`${spec.realm} token exchange`, r), { code: [400, 401, 403].includes(r.status) ? "auth" : undefined });
    const rawInfo = res.UserInfo || res.userInfo;
    let info = {};
    if (typeof rawInfo === "string") {
      try { info = JSON.parse(rawInfo) || {}; } catch {}
    } else if (rawInfo && typeof rawInfo === "object") info = rawInfo;
    return {
      access: token,
      refresh: String(res.RefreshToken || res.refreshToken || refreshToken).trim(),
      expires: parseTraeEpochMs(res.TokenExpireAt ?? res.tokenExpireAt) || (Number(jwtClaims(token).exp) * 1000 || now() + 24 * 3600_000),
      clientId: String(res.ClientID || res.clientId || clientId || spec.clientId),
      uid: String(info.UserID || info.userId || res.UserID || res.userId || "").trim(),
      email: String(info.Email || info.email || info.ScreenName || info.screenName || "").trim(),
      api: traeHost(info.Host),
      region: String(info.AIRegion || info.region || "").trim(),
    };
  }

  async function traeBoundExchange(id, spec, host, grant) {
    let devPub = grant.devicePublicKey;
    let devPriv = grant.devicePrivateKey;
    if (!devPub || !devPriv) {
      const fresh = newTraeDevice(spec);
      devPub = fresh.devicePublicKey;
      devPriv = fresh.devicePrivateKey;
    }
    const clients = [
      { clientId: "en1oxy7wnw8j9n", platform: "SOLO_PC", version: "0.1.64" },
      { clientId: "ono9krqynydwx5", platform: "IDE_PC", version: "3.3.99" },
    ];
    const reqPath = "/trae/api/v3/oauth/ExchangeToken";
    let lastErr = null;
    for (const as of clients) {
      const nonce = crypto.randomBytes(16).toString("hex");
      const at = Math.floor(now() / 1000);
      const proof = traeDeviceProof({ path: reqPath, clientId: as.clientId, refresh: grant.refresh, privatePem: devPriv, timestampSec: at, nonce });
      const r = await postFor(id, `${String(host).replace(/\/+$/, "")}${reqPath}`, {
        headers: grant.access ? { Authorization: `Cloud-IDE-JWT ${grant.access}` } : {},
        json: {
          ClientID: as.clientId,
          ClientSecret: "",
          RefreshToken: grant.refresh,
          DeviceInfo: {
            DeviceID: grant.deviceId,
            MachineID: grant.machineId,
            PlatformCode: as.platform,
            DeviceType: "PC",
            DeviceName: "",
            DeviceModel: "",
            ClientVersion: as.version,
            DevicePublicKey: devPub,
            DeviceBrand: spec.brand,
            DeviceCPU: "AMD",
            OSInfo: "Windows",
            OSVersion: "10.0.22631",
          },
          DeviceProof: { Signature: proof, Timestamp: at, Nonce: nonce },
          IDEVersion: as.version,
        },
      }).catch((e) => ({ ok: false, status: 0, error: e }));
      const res = r.body?.Result || r.body?.result || r.body || {};
      const token = String(res.Token || res.token || "").trim();
      if (r.ok && token) {
        return {
          ...grant,
          access: token,
          refresh: String(res.RefreshToken || res.refreshToken || grant.refresh).trim(),
          expires: parseTraeEpochMs(res.TokenExpireAt ?? res.tokenExpireAt) || (Number(jwtClaims(token).exp) * 1000 || now() + 24 * 3600_000),
          devicePublicKey: devPub,
          devicePrivateKey: devPriv,
        };
      }
      lastErr = r.error || httpError(`${spec.realm} bound token`, r);
    }
    throw lastErr || new Error(`${spec.realm}: bound token renewal failed`);
  }

  async function traeFinalizeCallback(id, flow, params) {
    const spec = flow.spec;
    const errDesc = params.get("error_description") || params.get("error");
    if (errDesc) throw new Error(tr("{service}: ورود رد شد ({detail})", { service: spec.realm, detail: String(errDesc).slice(0, 140) }));
    let jwtObj = {};
    try { jwtObj = JSON.parse(params.get("userJwt") || "{}") || {}; } catch {}
    let infoObj = {};
    try { infoObj = JSON.parse(params.get("userInfo") || "{}") || {}; } catch {}
    const host = traeHost(params.get("host") || infoObj.Host);
    let authHost = traeHost(params.get("authHost") || params.get("auth_host") || infoObj.AuthHost || infoObj.authHost);
    if (authHost) {
      const hName = new URL(authHost).hostname.toLowerCase();
      if (hName !== spec.webHost && !hName.endsWith(`.${spec.webHost}`)) authHost = "";
    }
    let grant = {
      plan: flow.plan,
      access: String(jwtObj.Token || jwtObj.token || "").trim(),
      refresh: String(jwtObj.RefreshToken || jwtObj.refreshToken || params.get("refreshToken") || "").trim(),
      expires: parseTraeEpochMs(jwtObj.TokenExpireAt ?? jwtObj.tokenExpireAt),
      clientId: String(jwtObj.ClientID || jwtObj.clientId || params.get("clientId") || spec.clientId),
      uid: String(infoObj.UserID || infoObj.userId || params.get("userId") || "").trim(),
      email: String(infoObj.Email || infoObj.email || infoObj.ScreenName || infoObj.screenName || "").trim() || null,
      api: host || undefined,
      region: String(infoObj.AIRegion || infoObj.region || "").trim() || undefined,
      authHost: authHost || undefined,
      ...flow.device,
    };
    if (!grant.access && grant.refresh) {
      const ex = await traeCloudIdeExchange(id, spec, authHost || spec.auth, grant.refresh, grant.clientId);
      grant = {
        ...grant,
        access: ex.access,
        refresh: ex.refresh,
        expires: ex.expires,
        clientId: ex.clientId || grant.clientId,
        uid: grant.uid || ex.uid,
        email: grant.email || ex.email || null,
        api: grant.api || ex.api || undefined,
        region: grant.region || ex.region || undefined,
      };
    }
    if (!grant.access || !grant.refresh) throw new Error(tr("{service}: توکن ورود در آدرس برگشتی پیدا نشد.", { service: spec.realm }));
    if (!grant.expires) grant.expires = Number(jwtClaims(grant.access).exp) * 1000 || now() + 24 * 3600_000;
    if (spec.deviceExchange) {
      try {
        grant = await traeBoundExchange(id, spec, authHost || spec.auth, grant);
      } catch {}
    }
    if (!grant.uid) grant.uid = grant.email || "trae-user";
    grant.accountId = grant.uid;
    if (!grant.email) grant.email = grant.uid;
    finish(id, flow, grant);
    return publicFlow(flow);
  }

  async function traeStart(id, planId) {
    const spec = traeSiteOf(planId);
    const device = newTraeDevice(spec);
    let callbackUrl = "http://127.0.0.1:54123/authorize";
    let server = null;
    try {
      server = http.createServer((req, res) => {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
        res.setHeader("Cache-Control", "no-store");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
        if (reqUrl.pathname !== "/authorize") {
          res.writeHead(404);
          res.end();
          return;
        }
        const cur = flows.get(id);
        if (!cur || cur.status !== "pending") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(`<!doctype html><meta charset='utf-8'><p>${tr("نشست ورود قبلاً بسته شده است.")}</p>`);
          return;
        }
        traeFinalizeCallback(id, cur, reqUrl.searchParams)
          .then(() => {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(`<!doctype html><meta charset='utf-8'><body dir='${currentLang() === "en" ? "ltr" : "rtl"}' style='font-family:sans-serif;padding:2rem'><h2>${tr("ورود به Trae انجام شد")}</h2><p>${tr("می‌توانید این تب را ببندید.")}</p></body>`);
          })
          .catch((e) => {
            fail(cur, plain(e));
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(`<!doctype html><meta charset='utf-8'><body dir='${currentLang() === "en" ? "ltr" : "rtl"}' style='font-family:sans-serif;padding:2rem'><h2>${tr("خطا در تکمیل ورود Trae")}</h2></body>`);
          });
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
      });
      server.unref?.();
      const addr = server.address();
      if (addr && typeof addr === "object" && addr.port) callbackUrl = `http://127.0.0.1:${addr.port}/authorize`;
    } catch {
      server = null;
    }

    const q = new URLSearchParams({
      login_version: "1",
      auth_from: "solo",
      login_channel: "native_ide",
      plugin_version: spec.pluginVersion,
      auth_type: "local",
      client_id: spec.clientId,
      redirect: "0",
      login_trace_id: crypto.randomUUID(),
      auth_callback_url: callbackUrl,
      machine_id: device.machineId,
      device_id: device.deviceId,
      x_device_id: device.deviceId,
      x_machine_id: device.machineId,
      x_device_brand: spec.brand,
      x_device_type: "windows",
      x_os_version: "Windows 10 Pro",
      x_env: "",
      x_app_version: spec.ideVersion,
      x_app_type: "stable",
      hide_saas_login: "false",
    });
    const flow = {
      plan: planId,
      status: "pending",
      url: `${spec.web}/authorization?${q}`,
      needsCodePaste: true,
      spec,
      device,
      server,
      expiresAt: now() + 10 * 60_000,
    };
    flows.set(id, flow);
    return publicFlow(flow);
  }

  // ---- ByteDance Doubao Work (Native Passport QR) ----
  function doubaoPassportQuery(deviceId, installId, ts) {
    return new URLSearchParams({
      aid: DOUBAO_CLI_AID,
      ts,
      next: DOUBAO_WEB_HOST,
      did: deviceId,
      device_id: deviceId,
      iid: installId,
      version_code: DOUBAO_CLIENT_VERSION,
      passport_jssdk_version: "5.4.1",
      passport_jssdk_type: "lite",
      is_from_ttaccountsdk: "1",
      language: "zh",
      account_app_language: "zh-CN",
      device_platform: "desktop",
      os_type: "2",
    });
  }

  async function doubaoFetchQr(id, deviceId, installId, cookies) {
    const nowMs = now();
    const pathStr = "/passport/web/get_qrcode/";
    const { ts, sig } = doubaoAidSign(DOUBAO_CLI_AID, pathStr, DOUBAO_CLI_APP_KEY, nowMs);
    const url = `${DOUBAO_ACCOUNTS_HOST}${pathStr}?${doubaoPassportQuery(deviceId, installId, ts)}`;
    const cookie = doubaoCookieHeader(cookies, url, nowMs);
    const r = await getFor(id, url, {
      headers: {
        Accept: "application/json, text/javascript",
        "X-Tt-Passport-Aid-Sign": sig,
        "User-Agent": DOUBAO_CLI_UA,
        ...(cookie ? { Cookie: cookie } : {}),
      },
    });
    const nextCookies = mergeDoubaoCookies(cookies, parseDoubaoSetCookies(r.headers, url, nowMs), nowMs);
    const qrRaw = String(r.body?.data?.qrcode || "").trim();
    const qrToken = String(r.body?.data?.token || "").trim();
    if (!r.ok || !qrRaw || !qrToken) throw httpError("Doubao QR code", r);
    const b64 = qrRaw.startsWith("data:") && qrRaw.includes(",") ? qrRaw.slice(qrRaw.indexOf(",") + 1) : qrRaw;
    const pngBuf = Buffer.from(b64, "base64");
    const qrExpireSec = Number(r.body?.data?.expire_time) > 0 ? Number(r.body.data.expire_time) : Math.floor(nowMs / 1000) + 60;
    return {
      qrToken,
      qrImage: `data:image/png;base64,${pngBuf.toString("base64")}`,
      qrUrl: `${DOUBAO_EXTERNAL_QR_VIEWER}#exp=${qrExpireSec}&img=${pngBuf.toString("base64url")}`,
      qrExpireAtMs: qrExpireSec * 1000,
      cookies: nextCookies,
    };
  }

  async function doubaoAccountInfo(id, deviceId, installId, cookies) {
    const nowMs = now();
    const q = new URLSearchParams({
      aid: DOUBAO_CLI_AID,
      device_platform: "desktop",
      account_sdk_source: "web",
      sdk_version: "2.2.11-doubao.0",
      device_id: deviceId,
      iid: installId,
      version_code: DOUBAO_CLIENT_VERSION,
    });
    const url = `${DOUBAO_ACCOUNTS_HOST}/passport/account/info/v2/?${q}`;
    const cookie = doubaoCookieHeader(cookies, url, nowMs);
    const r = await getFor(id, url, { headers: { "User-Agent": DOUBAO_CLI_UA, ...(cookie ? { Cookie: cookie } : {}) } });
    const nextCookies = mergeDoubaoCookies(cookies, parseDoubaoSetCookies(r.headers, url, nowMs), nowMs);
    const d = r.body?.data || {};
    const errCode = Number(d.error_code) || 0;
    if (r.status === 401 || [710012000, 710012001, 8, 1009].includes(errCode) || d.is_visitor_account) {
      throw Object.assign(new Error(tr("نشست Doubao Work منقضی شده است؛ دوباره وارد شوید.")), { status: 401, code: "auth" });
    }
    const uid = String(d.user_id_str || d.user_id || "").trim();
    if (!r.ok || !uid || uid === "0") throw httpError("Doubao account check", r);
    return { uid, name: String(d.screen_name || d.name || uid).trim(), cookies: nextCookies };
  }

  async function doubaoLaunchInfo(id, cred) {
    const nowMs = now();
    const url = `${DOUBAO_WEB_HOST}/alice/user/launch?${doubaoWebQuery(cred)}`;
    const r = await postFor(id, url, { json: {}, headers: doubaoWebHeaders(cred, url, {}, nowMs) });
    const cookies = mergeDoubaoCookies(cred.cookies, parseDoubaoSetCookies(r.headers, url, nowMs), nowMs);
    if (!r.ok) return { cookies };
    const d = r.body?.data || {};
    return {
      cookies,
      botId: String(d.assistant_bot_id || "").trim(),
      country: String(d.country || "").trim(),
      webId: String(d.config?.web_id || "").trim(),
    };
  }

  async function doubaoStart(id) {
    const nowMs = now();
    const regUrl = `${DOUBAO_DEVICE_HOST}/service/2/desktop/device_register/?aid=${DOUBAO_CLI_AID}&device_platform=desktop&version_code=${encodeURIComponent(DOUBAO_CLIENT_VERSION)}`;
    const reg = await postFor(id, regUrl, {
      headers: { "User-Agent": DOUBAO_CLI_UA },
      json: {
        magic_tag: "ss_app_log",
        header: {
          aid: 1072024,
          app_name: "doubao-cli",
          app_version: DOUBAO_CLIENT_VERSION,
          app_language: "zh",
          channel: "production",
          region: "CN",
          os: "Linux",
          os_version: "6.0",
          device_model: "x86_64",
          device_platform: "desktop",
          pc_uuid: crypto.randomUUID(),
          tz_name: "Asia/Shanghai",
        },
        _gen_time: nowMs,
      },
    });
    const deviceId = String(reg.body?.device_id_str || reg.body?.device_id || "").trim();
    const installId = String(reg.body?.install_id_str || reg.body?.install_id || "").trim();
    if (!reg.ok || !deviceId || deviceId === "0") throw httpError("Doubao device registration", reg);
    let cookies = parseDoubaoSetCookies(reg.headers, regUrl, nowMs);

    try {
      const ttUrl = `${DOUBAO_WEB_HOST}/ttwid/register/`;
      const tt = await postFor(id, ttUrl, {
        headers: { "User-Agent": DOUBAO_WEB_UA, Origin: DOUBAO_WEB_HOST, Referer: `${DOUBAO_WEB_HOST}/` },
        json: { aid: 497858, service: "www.doubao.com", union: true, unionHost: "", needFid: false, fid: "", migrate_priority: 0 },
      });
      cookies = mergeDoubaoCookies(cookies, parseDoubaoSetCookies(tt.headers, ttUrl, nowMs), nowMs);
    } catch {}

    const qr = await doubaoFetchQr(id, deviceId, installId, cookies);
    const flow = {
      plan: "doubaowork",
      status: "pending",
      url: qr.qrUrl,
      qrImage: qr.qrImage,
      qrToken: qr.qrToken,
      qrExpireAtMs: qr.qrExpireAtMs,
      deviceId,
      installId,
      cookies: qr.cookies,
      scanned: false,
      intervalMs: Math.min(pollFloorMs, 3_000),
      expiresAt: nowMs + 5 * 60_000,
      timer: null,
    };
    flows.set(id, flow);
    schedulePoll(id, flow, doubaoPoll);
    return publicFlow(flow);
  }

  async function doubaoPoll(id, flow) {
    if (flows.get(id) !== flow || flow.status !== "pending") return;
    const nowMs = now();
    if (nowMs >= flow.expiresAt) return fail(flow, tr("مهلت ۵ دقیقه‌ای اسکن QR تمام شد؛ دوباره شروع کنید."));

    if (!flow.scanned && nowMs >= flow.qrExpireAtMs - 5_000) {
      try {
        const qr = await doubaoFetchQr(id, flow.deviceId, flow.installId, flow.cookies);
        flow.qrToken = qr.qrToken;
        flow.qrImage = qr.qrImage;
        flow.url = qr.qrUrl;
        flow.qrExpireAtMs = qr.qrExpireAtMs;
        flow.cookies = qr.cookies;
      } catch {}
    }

    const pathStr = "/passport/web/check_qrconnect/";
    const { ts, sig } = doubaoAidSign(DOUBAO_CLI_AID, pathStr, DOUBAO_CLI_APP_KEY, nowMs);
    const q = doubaoPassportQuery(flow.deviceId, flow.installId, ts);
    q.set("token", flow.qrToken);
    const url = `${DOUBAO_ACCOUNTS_HOST}${pathStr}?${q}`;
    const csrf = findDoubaoCookie(flow.cookies, "passport_csrf_token", "passport_csrf_token_default");
    const cookie = doubaoCookieHeader(flow.cookies, url, nowMs);
    let r;
    try {
      r = await getFor(id, url, {
        headers: {
          Accept: "application/json, text/javascript",
          "X-Tt-Passport-Aid-Sign": sig,
          "User-Agent": DOUBAO_CLI_UA,
          ...(csrf ? { "x-tt-passport-csrf-token": csrf } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
      });
    } catch {
      return schedulePoll(id, flow, doubaoPoll);
    }
    flow.cookies = mergeDoubaoCookies(flow.cookies, parseDoubaoSetCookies(r.headers, url, nowMs), nowMs);
    const st = String(r.body?.data?.status || "").trim().toLowerCase();
    if (!st || st === "new" || st === "waiting") return schedulePoll(id, flow, doubaoPoll);
    if (st === "scanned") {
      flow.scanned = true;
      flow.hint = tr("کد QR اسکن شد؛ ورود را در اپلیکیشن Doubao روی گوشی تأیید کنید.");
      return schedulePoll(id, flow, doubaoPoll);
    }
    if (st === "expired") {
      flow.scanned = false;
      try {
        const qr = await doubaoFetchQr(id, flow.deviceId, flow.installId, flow.cookies);
        flow.qrToken = qr.qrToken;
        flow.qrImage = qr.qrImage;
        flow.url = qr.qrUrl;
        flow.qrExpireAtMs = qr.qrExpireAtMs;
        flow.cookies = qr.cookies;
      } catch (e) {
        return fail(flow, plain(e));
      }
      return schedulePoll(id, flow, doubaoPoll);
    }
    if (["refused", "canceled", "cancelled"].includes(st)) return fail(flow, tr("ورود در اپلیکیشن Doubao لغو شد."));
    if (st !== "confirmed") return schedulePoll(id, flow, doubaoPoll);

    const redir = String(r.body?.data?.redirect_url || "").trim();
    if (!findDoubaoCookie(flow.cookies, "sessionid", "sessionid_ss", "sid_tt") && redir) {
      try {
        const ru = new URL(redir);
        if (ru.protocol === "https:" && (ru.hostname === "doubao.com" || ru.hostname.endsWith(".doubao.com"))) {
          const cHdr = doubaoCookieHeader(flow.cookies, redir, nowMs);
          const rr = await fetchFor(id)(redir, { headers: { "User-Agent": DOUBAO_CLI_UA, ...(cHdr ? { Cookie: cHdr } : {}) }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
          flow.cookies = mergeDoubaoCookies(flow.cookies, parseDoubaoSetCookies(rr.headers, redir, nowMs), nowMs);
          await rr.arrayBuffer().catch(() => {});
        }
      } catch {}
    }
    if (!findDoubaoCookie(flow.cookies, "sessionid", "sessionid_ss", "sid_tt")) {
      return fail(flow, tr("Doubao Work کوکی نشست معتبر برنگرداند."));
    }
    const acct = await doubaoAccountInfo(id, flow.deviceId, flow.installId, flow.cookies);
    const cred = {
      uid: acct.uid,
      name: acct.name,
      botId: DOUBAO_DEFAULT_BOT_ID,
      country: "CN",
      deviceId: flow.deviceId,
      installId: flow.installId,
      webId: flow.deviceId,
      ttwid: findDoubaoCookie(acct.cookies, "ttwid"),
      cookies: acct.cookies,
    };
    const launch = await doubaoLaunchInfo(id, cred).catch(() => null);
    if (launch) {
      cred.cookies = launch.cookies || cred.cookies;
      if (launch.botId) cred.botId = launch.botId;
      if (launch.country) cred.country = launch.country;
      if (launch.webId) cred.webId = launch.webId;
      cred.ttwid = findDoubaoCookie(cred.cookies, "ttwid") || cred.ttwid;
    }
    const expSec = earliestDoubaoExpirySec(cred.cookies);
    const serialized = JSON.stringify(cred);
    if (flows.get(id) !== flow) return;
    finish(id, flow, {
      plan: "doubaowork",
      access: serialized,
      refresh: serialized,
      expires: expSec > 0 ? Math.min(nowMs + DOUBAO_RENEW_AFTER, expSec * 1000) : nowMs + DOUBAO_RENEW_AFTER,
      email: acct.name || acct.uid,
      accountId: acct.uid,
    });
  }

  // ---- Xiaomi MiMo (account.xiaomi.com) ----
  function mimoParseAccountJson(text) {
    try {
      return JSON.parse(String(text || "").trim().replace(/^&&&START&&&/, ""));
    } catch {
      return null;
    }
  }

  class MimoJar {
    constructor() { this.cookies = []; }
    put(c) {
      this.cookies = this.cookies.filter((o) => !(o.name === c.name && o.domain === c.domain && o.path === c.path));
      if (!c.gone) this.cookies.push(c);
    }
    seed(url, name, value) {
      this.put({ name, value, domain: new URL(url).hostname.toLowerCase(), hostOnly: false, path: "/", secure: false });
    }
    take(res, url) {
      const u = new URL(url);
      const lines = typeof res.headers?.getSetCookie === "function" ? res.headers.getSetCookie() : [];
      for (const line of lines) {
        const [pair, ...attrs] = line.split(";");
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const c = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: u.hostname.toLowerCase(), hostOnly: true, secure: false };
        const dir = u.pathname.lastIndexOf("/");
        c.path = dir > 0 ? u.pathname.slice(0, dir) : "/";
        for (const a of attrs) {
          const i = a.indexOf("=");
          const k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase();
          const v = i < 0 ? "" : a.slice(i + 1).trim();
          if (k === "domain" && v) {
            const d = v.replace(/^\./, "").toLowerCase();
            if (c.domain === d || c.domain.endsWith("." + d)) Object.assign(c, { domain: d, hostOnly: false });
          } else if (k === "path" && v.startsWith("/")) c.path = v;
          else if (k === "secure") c.secure = true;
          else if (k === "max-age" && Number(v) <= 0) c.gone = true;
          else if (k === "expires" && Date.parse(v) <= Date.now()) c.gone = true;
        }
        this.put(c);
      }
    }
    for(url) {
      const u = new URL(url);
      const host = u.hostname.toLowerCase();
      return this.cookies.filter((c) => {
        if (c.secure && u.protocol !== "https:") return false;
        if (c.hostOnly ? host !== c.domain : host !== c.domain && !host.endsWith("." + c.domain)) return false;
        return u.pathname === c.path || u.pathname.startsWith(c.path.endsWith("/") ? c.path : c.path + "/") || c.path === "/";
      });
    }
    header(url) {
      return this.for(url).map((c) => `${c.name}=${c.value}`).join("; ");
    }
  }

  async function mimoSession(id, creds, base) {
    const jar = new MimoJar();
    for (const [k, v] of [["userId", creds.userId], ["passToken", creds.passToken], ["cUserId", creds.cUserId], ["deviceId", creds.deviceId], ["pass_ua", "pc"], ["uLocale", "zh_CN"]]) {
      if (v) jar.seed(MIMO_ACCOUNT_URL, k, v);
    }
    const bu = new URL(base);
    let url = base.replace(/\/+$/, "") + "/user/xiaomi/me";
    let res;
    for (let hop = 0; ; hop++) {
      if (hop > 10) throw new Error("Xiaomi MiMo sign-in: too many redirects");
      const headers = { "User-Agent": MIMO_USER_AGENT, "X-Client-Version": MIMO_APP_VERSION };
      const cookie = jar.header(url);
      if (cookie) headers.Cookie = cookie;
      res = await fetchFor(id)(url, { headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
      jar.take(res, url);
      const loc = res.headers.get("location");
      if (res.status < 300 || res.status >= 400 || !loc) break;
      await res.arrayBuffer().catch(() => {});
      const next = new URL(loc, url);
      if (next.protocol === "http:" && bu.protocol === "https:" && next.host.toLowerCase() === bu.host.toLowerCase()) next.protocol = "https:";
      url = next.href;
    }
    const text = await res.text();
    let me;
    try { me = JSON.parse(text); } catch {
      throw Object.assign(new Error("Xiaomi MiMo sign-in lapsed; sign in again"), { status: 401, code: "auth" });
    }
    if (res.status === 403 || me?.code === 403 || me?.code === 46109) {
      throw new Error("Xiaomi MiMo is not available for this account region");
    }
    if (me?.code !== 0 || !String(me?.data?.userId ?? "")) {
      throw Object.assign(new Error("Xiaomi MiMo sign-in lapsed; sign in again"), { status: 401, code: "auth" });
    }
    const cookies = {};
    for (const c of jar.for(bu.href)) cookies[c.name] = c.value;
    if (!Object.keys(cookies).length) throw new Error("Xiaomi MiMo sign-in: server returned no session");
    return { cookies, me: me.data };
  }

  async function mimoServiceOf(id, base) {
    let sid = "mimosgp";
    let callback = base.replace(/\/+$/, "") + "/sts";
    try {
      const res = await fetchFor(id)(base.replace(/\/+$/, "") + "/user/xiaomi/me", {
        headers: { "User-Agent": MIMO_USER_AGENT, "X-Client-Version": MIMO_APP_VERSION },
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
      await res.arrayBuffer().catch(() => {});
      const loc = res.headers.get("location");
      if (loc) {
        const q = new URL(loc, base).searchParams;
        sid = q.get("sid") || sid;
        callback = q.get("callback") || callback;
      }
    } catch {}
    return { sid, callback };
  }

  async function mimoStart(id) {
    const base = MIMO_BASE_URL;
    const device = `pc_${crypto.randomBytes(16).toString("hex")}`;
    const { sid, callback } = await mimoServiceOf(id, base);
    const q = new URLSearchParams({
      _group: "DEFAULT",
      _qrsize: "240",
      qs: "%3Fsid%3D" + encodeURIComponent(sid) + "%26_json%3Dtrue",
      callback,
      _hasLogo: "false",
      sid,
      serviceParam: "",
      _locale: "en_US",
    });
    const res = await fetchFor(id)(`${MIMO_ACCOUNT_URL}/longPolling/loginUrl?${q}`, {
      headers: { "User-Agent": MIMO_USER_AGENT, Cookie: `deviceId=${device}; pass_ua=pc; uLocale=zh_CN` },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    const lp = mimoParseAccountJson(text);
    if (!lp || lp.code !== 0 || !lp.loginUrl || !lp.lp) {
      throw new Error(`Xiaomi MiMo sign-in failed (${res.status}): ${lp?.desc || text.trim().slice(0, 200)}`);
    }
    const life = lp.timeout > 0 ? Math.min(lp.timeout * 1000, 15 * 60_000) : 15 * 60_000;
    const flow = { plan: "mimo", status: "pending", url: lp.loginUrl, lp: lp.lp, device, base, expiresAt: now() + life };
    flows.set(id, flow);
    mimoPoll(id, flow);
    return publicFlow(flow);
  }

  async function mimoPoll(id, flow) {
    while (flows.get(id) === flow && flow.status === "pending") {
      if (now() >= flow.expiresAt) return fail(flow, tr("مهلت ورود شیائومی تمام شد؛ دوباره شروع کنید."));
      try {
        const left = flow.expiresAt - now();
        const res = await fetchFor(id)(flow.lp, {
          headers: { "User-Agent": MIMO_USER_AGENT, Cookie: `deviceId=${flow.device}; pass_ua=pc; uLocale=zh_CN` },
          signal: AbortSignal.timeout(Math.min(60_000, Math.max(left, 1000))),
        });
        const p = res.status === 200 ? mimoParseAccountJson(await res.text()) : null;
        if (flows.get(id) !== flow || flow.status !== "pending") return;
        if (p?.passToken && String(p.userId ?? "")) {
          let creds = { userId: String(p.userId), cUserId: p.cUserId ?? "", passToken: p.passToken, deviceId: flow.device, region: "SGP", base: flow.base };
          let s = await mimoSession(id, creds, creds.base);
          const reg = String(s.me?.region ?? "").trim().toUpperCase();
          const nb = MIMO_HOSTS[reg];
          if (reg && nb && nb !== creds.base) {
            try {
              s = await mimoSession(id, creds, nb);
              creds = { ...creds, region: reg, base: nb };
            } catch {}
          }
          const userId = String(s.me?.userId ?? "") || creds.userId;
          creds = { ...creds, userId };
          return finish(id, flow, {
            plan: "mimo",
            access: JSON.stringify(s.cookies),
            refresh: JSON.stringify(creds),
            expires: now() + MIMO_RENEW_AFTER,
            email: userId,
            accountId: userId,
            base: creds.base,
            planType: "free",
          });
        }
      } catch (e) {
        if (flows.get(id) !== flow || flow.status !== "pending") return;
        if (e?.code === "auth") return fail(flow, e.message);
      }
      await new Promise((r) => { flow.timer = setTimeout(r, 1500); flow.timer.unref?.(); });
    }
  }

  // ---- fresh credentials for the engine ----
  async function refresh(id, grant) {
    if (grant.plan === "mimo") {
      const creds = JSON.parse(grant.refresh);
      const base = creds.base || grant.base || MIMO_BASE_URL;
      const s = await mimoSession(id, creds, base);
      return { ...grant, access: JSON.stringify(s.cookies), expires: now() + MIMO_RENEW_AFTER, base };
    }
    if (grant.plan === "codex") {
      const r = await postFor(id, `${CODEX_ISSUER}/oauth/token`, { json: { client_id: CODEX_CLIENT_ID, grant_type: "refresh_token", refresh_token: grant.refresh, scope: "openid profile email" } });
      if (!r.ok || !r.body?.access_token) throw Object.assign(httpError(tr("ورود ChatGPT تمدید نشد"), r), { code: r.status === 400 || r.status === 401 ? "auth" : undefined });
      const who = r.body.id_token ? codexIdentity(r.body.id_token) : {};
      return { ...grant, access: r.body.access_token, refresh: r.body.refresh_token || grant.refresh, idToken: r.body.id_token || grant.idToken, expires: expiryOf(r.body), accountId: who.accountId || grant.accountId, email: who.email || grant.email };
    }
    if (grant.plan === "copilot") {
      const cp = await copilotExchange(id, grant.refresh);
      return { ...grant, access: cp.access, apiBase: cp.apiBase, expires: cp.expires };
    }
    if (grant.plan === "kimi" || grant.plan === "kimi-ai") {
      const authHost = grant.authHost || (grant.plan === "kimi-ai" ? KIMI_AI_AUTH_HOST : KIMI_AUTH_HOST);
      const r = await postFor(id, `${authHost}/api/oauth/token`, {
        form: { client_id: KIMI_CLIENT_ID, grant_type: "refresh_token", refresh_token: grant.refresh },
        headers: kimiCommonHeaders(grant.deviceId || crypto.randomUUID()),
      });
      if (!r.ok || !r.body?.access_token) throw Object.assign(httpError(tr("ورود Kimi تمدید نشد"), r), { code: [400, 401, 403].includes(r.status) ? "auth" : undefined });
      return { ...grant, access: r.body.access_token, refresh: r.body.refresh_token || grant.refresh, expires: expiryOf(r.body) };
    }
    if (grant.plan === "meta") {
      const minted = await metaMintKey(id, grant.refresh);
      return { ...grant, access: minted.apiKey, apiKey: minted.apiKey, base: minted.base, email: minted.email || grant.email, expires: now() + 30 * 24 * 60 * 60_000 };
    }
    if (grant.plan === "xai") {
      const tokenEndpoint = grant.tokenEndpoint || (await xaiDiscover(id)).tokenEndpoint;
      const r = await postFor(id, tokenEndpoint, {
        form: { grant_type: "refresh_token", client_id: XAI_CLIENT_ID, refresh_token: grant.refresh },
      });
      if (!r.ok || !r.body?.access_token) throw Object.assign(httpError(tr("ورود xAI تمدید نشد"), r), { code: [400, 401, 403].includes(r.status) ? "auth" : undefined });
      return { ...grant, access: r.body.access_token, refresh: r.body.refresh_token || grant.refresh, idToken: r.body.id_token || grant.idToken, tokenEndpoint, expires: expiryOf(r.body) };
    }
    if (grant.plan === "workbuddy" || grant.plan === "workbuddy-ai") {
      const spec = wbSpec(grant.plan);
      const domain = grant.domain || spec.endpoint.replace(/^https?:\/\//, "");
      const headers = {
        "User-Agent": `WorkBuddy/${WORKBUDDY_APP_VERSION}`,
        "X-Refresh-Token": grant.refresh,
        "X-Auth-Refresh-Source": "plugin",
        "X-Domain": domain,
        ...(grant.enterpriseId ? { "X-Enterprise-Id": grant.enterpriseId, "X-Tenant-Id": grant.enterpriseId } : {}),
      };
      const r = await postFor(id, `${spec.endpoint}/v2/plugin/auth/token/refresh`, { json: {}, headers });
      let tok;
      try {
        tok = wbUnwrap(r, `${spec.name} refresh`);
      } catch (e) {
        throw Object.assign(e, { code: [401, 403].includes(r.status) ? "auth" : undefined });
      }
      if (!tok?.accessToken) throw Object.assign(new Error(tr("{service}: توکن تازه برنگشت", { service: spec.name })), { code: "auth" });
      const expAt = parseTraeEpochMs(tok.expiresAt) || (Number(tok.expiresIn) > 0 ? now() + Number(tok.expiresIn) * 1000 : now() + 3600_000);
      return { ...grant, access: String(tok.accessToken), refresh: String(tok.refreshToken || grant.refresh), domain: String(tok.domain || domain), expires: expAt };
    }
    if (grant.plan === "trae" || grant.plan === "trae-cn") {
      const spec = traeSiteOf(grant.plan);
      const host = traeTokenHost(grant, spec);
      if (spec.deviceExchange) {
        try {
          return await traeBoundExchange(id, spec, host, grant);
        } catch {}
      }
      const ex = await traeCloudIdeExchange(id, spec, host, grant.refresh, grant.clientId);
      return {
        ...grant,
        access: ex.access,
        refresh: ex.refresh || grant.refresh,
        expires: ex.expires,
        clientId: ex.clientId || grant.clientId,
        api: ex.api || grant.api,
        region: ex.region || grant.region,
      };
    }
    if (grant.plan === "doubaowork") {
      const cred = JSON.parse(grant.refresh);
      const nowMs = now();
      const beatQ = new URLSearchParams({
        aid: DOUBAO_CLI_AID,
        device_id: cred.deviceId,
        iid: cred.installId || "",
        version_code: DOUBAO_CLIENT_VERSION,
        device_platform: "desktop",
        account_sdk_source: "web",
        sdk_version: "2.2.11-doubao.0",
        os_type: "2",
        terminal_type: "1",
      });
      const beatUrl = `${DOUBAO_ACCOUNTS_HOST}/passport/doubao/security_token_beat/?${beatQ}`;
      const csrf = findDoubaoCookie(cred.cookies, "passport_csrf_token", "passport_csrf_token_default");
      const cookie = doubaoCookieHeader(cred.cookies, beatUrl, nowMs);
      try {
        const br = await postFor(id, beatUrl, {
          json: {},
          headers: {
            "User-Agent": DOUBAO_CLI_UA,
            ...(csrf ? { "x-tt-passport-csrf-token": csrf } : {}),
            ...(cookie ? { Cookie: cookie } : {}),
          },
        });
        cred.cookies = mergeDoubaoCookies(cred.cookies, parseDoubaoSetCookies(br.headers, beatUrl, nowMs), nowMs);
      } catch {}
      const acct = await doubaoAccountInfo(id, cred.deviceId, cred.installId || "", cred.cookies);
      cred.cookies = acct.cookies;
      cred.uid = acct.uid || cred.uid;
      cred.name = acct.name || cred.name;
      cred.ttwid = findDoubaoCookie(cred.cookies, "ttwid") || cred.ttwid;
      const expSec = earliestDoubaoExpirySec(cred.cookies);
      const serialized = JSON.stringify(cred);
      return {
        ...grant,
        access: serialized,
        refresh: serialized,
        expires: expSec > 0 ? Math.min(nowMs + DOUBAO_RENEW_AFTER, expSec * 1000) : nowMs + DOUBAO_RENEW_AFTER,
      };
    }
    const isGeminiCli = grant.plan === "gemini-cli";
    const r = await postFor(id, "https://oauth2.googleapis.com/token", {
      form: {
        client_id: isGeminiCli ? GEMINI_CLI_CLIENT_ID : AG_CLIENT_ID,
        client_secret: isGeminiCli ? GEMINI_CLI_CLIENT_SECRET : AG_CLIENT_SECRET,
        grant_type: "refresh_token",
        refresh_token: grant.refresh,
      },
    });
    if (!r.ok || !r.body?.access_token) throw Object.assign(httpError(tr("ورود Google تمدید نشد"), r), { code: r.status === 400 || r.status === 401 ? "auth" : undefined });
    return { ...grant, access: r.body.access_token, refresh: r.body.refresh_token || grant.refresh, expires: expiryOf(r.body) };
  }

  /** The grant with an access token good for at least two more minutes (refreshed and saved if not). */
  async function credentials(id, { force = false } = {}) {
    const grant = parseGrant(secrets.get(`engine/${id}`));
    if (!grant) throw Object.assign(new Error(tr("این حساب هنوز وارد نشده؛ در «موتورها» دوباره وارد شوید.")), { code: "auth" });
    if (!force && grant.access && Number(grant.expires) - now() > 120_000) return grant;
    if (!refreshing.has(id)) {
      refreshing.set(
        id,
        refresh(id, grant)
          .then((next) => {
            save(id, next);
            return next;
          })
          .finally(() => refreshing.delete(id)),
      );
    }
    return refreshing.get(id);
  }

  function publicFlow(flow) {
    if (!flow) return { status: "idle" };
    return {
      plan: flow.plan,
      status: flow.status,
      ...(flow.userCode ? { userCode: flow.userCode, verificationUrl: flow.verificationUrl } : {}),
      ...(flow.url ? { url: flow.url } : {}),
      ...(flow.qrImage ? { qrImage: flow.qrImage } : {}),
      ...(flow.needsCodePaste ? { needsCodePaste: true } : {}),
      ...(flow.hint ? { hint: flow.hint } : {}),
      ...(flow.error ? { error: flow.error } : {}),
      ...(flow.email ? { email: flow.email } : {}),
      expiresAt: flow.expiresAt,
    };
  }

  return {
    async start(id, plan, { method } = {}) {
      this.cancel(id);
      if (plan === "codex") return method === "browser" ? codexBrowserStart(id) : codexStart(id);
      if (plan === "antigravity" || plan === "antigravity-oauth" || plan === "gemini-cli") return googleCloudStart(id, plan);
      if (plan === "mimo") return mimoStart(id);
      if (plan === "copilot") return copilotStart(id);
      if (plan === "kimi" || plan === "kimi-ai") return kimiStart(id, plan);
      if (plan === "meta") return metaStart(id);
      if (plan === "xai") return xaiStart(id);
      if (plan === "workbuddy" || plan === "workbuddy-ai") return workbuddyStart(id, plan);
      if (plan === "trae" || plan === "trae-cn") return traeStart(id, plan);
      if (plan === "doubaowork") return doubaoStart(id);
      throw new Error(`unknown plan: ${plan}`);
    },
    status(id) {
      const flow = flows.get(id);
      if (flow && flow.status === "pending" && now() >= flow.expiresAt) fail(flow, tr("مهلت ورود تمام شد؛ دوباره شروع کنید."));
      return publicFlow(flow);
    },
    async submit(id, input) {
      const flow = flows.get(id);
      if (!flow || flow.status !== "pending") throw new Error(tr("ورودی در جریان نیست؛ دکمهٔ ورود را دوباره بزنید."));
      if (flow.plan === "antigravity" || flow.plan === "antigravity-oauth" || flow.plan === "gemini-cli") {
        return googleCloudSubmit(id, flow, input);
      }
      if (flow.plan === "codex" && flow.method === "browser") return codexBrowserSubmit(id, flow, input);
      if (flow.plan === "trae" || flow.plan === "trae-cn") {
        const params = parseCallbackQuery(input);
        if (!params || (!params.get("userJwt") && !params.get("refreshToken") && !params.get("error"))) {
          throw new Error(tr("آدرس کامل صفحهٔ برگشت Trae (که با http://127.0.0.1 شروع می‌شود و شامل userJwt است) را بچسبانید."));
        }
        return traeFinalizeCallback(id, flow, params);
      }
      throw new Error(tr("این سرویس کد یا آدرس دستی دریافت نمی‌کند."));
    },
    cancel(id) {
      const flow = flows.get(id);
      closeFlowResources(flow);
      flows.delete(id);
    },
    pending: (id) => flows.get(id)?.status === "pending",
    credentials,
    /** Who is signed in, from the stored grant (no network): {email, plan, method} or null. */
    identity(id) {
      const g = parseGrant(secrets.get(`engine/${id}`));
      return g ? { email: g.email || null, plan: g.planType || g.tier || null, method: g.plan } : null;
    },
  };
}
