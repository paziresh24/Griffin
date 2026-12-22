import fs from "node:fs";
import { CLAUDE_CODE_LOGIN } from "./providers/claude.mjs";
import { GEMINI_WEB3_PRESET } from "./gemini-web.mjs";
import { parseApiKeys } from "./providers/openai.mjs";
import { AGY_ACCESS_BLOCKED, AGY_LICENSE_TEXT, isCreditError } from "./engine-state.mjs";
import { resetFromText } from "./plan-fallback.mjs";
import { maskText } from "./redact.mjs";
import { normalizeProvider } from "./providers/ids.mjs";
import { tr } from "./i18n.mjs";
import { mcpSharing } from "./sharing.mjs";

// Self-check and self-repair (owner 2026-10-12: «اصلاح خودش توسط خودش»; a colleague's fresh
// install «درست کار نمیکنه»: a Claude subscription token went in as an API key, health said ok,
// and every run finished empty). The doctor probes each engine for real, reads the last runs, and
// knows a few safe fixes; heal() applies the ones that cannot make things worse on its own.
// Every pass also tells the owner (owner 2026-11-05: «توانایی اعلام و در صورت امکان رفع خطاها»): what
// broke and stayed broken for two passes, what it fixed by itself, and what came back.
//
// Titles are fixed Persian strings with {vars} (the web UI translates them); `detail` is raw text.

// The company's Claude accounts on this install, as the accounting hub last told it (accounting.mjs
// KV_COMPANY; owner 2026-11-23: «همه گریفین ها همه اکانت های کلاد که شرکت ارائه میده رو داشته باشن»):
// one check «N از M», one line per account that is missing or whose login broke, and each Claude
// engine named by its account so «claude-7» says whose it is.
const COMPANY_FRESH_MS = 2 * 86_400_000;
export function companyChecks(company, now = Date.now()) {
  const out = { checks: [], names: {} };
  if (!company || !Array.isArray(company.accounts) || !company.accounts.length) return out;
  if (!Number.isFinite(Date.parse(company.at)) || now - Date.parse(company.at) > COMPANY_FRESH_MS) return out;
  const who = (a) => a.email || a.name || String(a.org || "").slice(0, 8);
  for (const a of company.accounts) for (const id of a.ids || []) out.names[id] = tr("{who}، اکانت شرکت", { who: who(a) });
  for (const e of company.extras || []) {
    // «noid» (no account known) names nothing: «claude-custom (اکانتش معلوم نیست)» told the owner nothing (2026-12-21).
    if (e.why === "other") out.names[e.id] = tr("{who}، بیرون از اکانت‌های شرکت", { who: e.email || String(e.org || "").slice(0, 8) });
  }
  const lack = company.accounts.filter((a) => a.state !== "ok");
  const have = company.accounts.length - lack.length;
  const line = (a) => `${who(a)}: ${a.state === "broken" ? (a.broken === "credit" ? tr("پرداخت یا اعتبارش تمام شده") : tr("ورودش منقضی شده؛ یک بار دیگر وارد شوید")) : tr("وارد نشده")}`;
  out.checks.push({
    id: "company-accounts",
    level: lack.length ? "warn" : "ok",
    title: lack.length ? tr("اکانت‌های Claude شرکت: {have} از {total} وصل است") : tr("هر {total} اکانت Claude شرکت وصل است"),
    vars: { have, total: company.accounts.length },
    detail: lack.length
      ? `${lack.map(line).join("\n")}\n${tr("با همهٔ اکانت‌ها، کارها بین آن‌ها پخش می‌شود و وقتی یکی پر شد کار نمی‌ماند. از «افزودن موتور» با همان ایمیل وارد شوید.")}`
      : null,
    ...(lack.length ? { fix: { id: "wizard", title: tr("افزودن اکانت Claude"), manual: true } } : {}),
  });
  // A login that never said whose account it is (an old token): signing in again names it.
  const unknown = (company.extras || []).filter((e) => e.why === "noid" && e.enabled && !e.broken);
  if (unknown.length) {
    out.checks.push({
      id: "company-accounts:unknown",
      level: "warn",
      title: tr("معلوم نیست موتور {engines} با کدام اکانت Claude وصل است"),
      vars: { engines: unknown.map((e) => e.id).join(tr("، ")) },
      detail: tr("ورود قدیمی با توکن است و شناسهٔ اکانت را نمی‌دهد. اگر یکی از اکانت‌های شرکت است، یک بار حذف و با «افزودن موتور» دوباره وارد شوید تا شناخته شود؛ اگر اکانت شخصی شماست، همین‌طور بماند."),
    });
  }
  return out;
}

const RECENT_ERRORS = [];
let consoleHooked = false;
// The last distinct console.error lines — what an operator would grep the logs for.
export function hookConsoleErrors(max = 60) {
  if (consoleHooked) return;
  consoleHooked = true;
  const original = console.error.bind(console);
  console.error = (...args) => {
    const line = args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" ").slice(0, 400);
    const last = RECENT_ERRORS[RECENT_ERRORS.length - 1];
    if (last?.line === line) last.count += 1;
    else RECENT_ERRORS.push({ at: new Date().toISOString(), line, count: 1 });
    if (RECENT_ERRORS.length > max) RECENT_ERRORS.shift();
    original(...args);
  };
}
export const recentErrors = () => RECENT_ERRORS.slice();

// A banned account in the other vendors' words (Anthropic «This organization has been disabled», a usage-policy
// violation, Google's «Terms of Service»): no wait fixes it, so it is «blocked» (persistent), not a plain 403
// that is probed again every pass (antigravity5: 1,188 passes in rotation).
const BANNED_TEXT = /organization has been disabled|organi[sz]ation (?:is )?(?:suspended|banned)|violat(?:ed|ion of|ing) (?:our |the )?(?:terms|usage polic|acceptable use)|terms of service|tos[_ -]?(?:violation|banned)|account (?:is )?(?:suspended|banned|deactivated)/i;

// Why an engine call failed, from its status and text. Order matters: a 403 that names a region
// is a region block, not a bad key.
export function classifyEngineError({ status = 0, text = "", network = false } = {}) {
  const t = String(text);
  if (AGY_LICENSE_TEXT.test(t)) return "license";
  if (AGY_ACCESS_BLOCKED.test(t) || BANNED_TEXT.test(t)) return "blocked";
  if (network || /timeout|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|fetch failed|socket hang up|certificate/i.test(t)) return "network";
  if (/region|country|territor|not available in your|unsupported_country|sanction/i.test(t)) return "region";
  // Z.ai's spent plan can also arrive as a 429: «Usage limit reached for 5 hour» (1308) or
  // «Weekly/Monthly Limit Exhausted» (1310). The generic 429 → «busy» below read the weekly one as
  // healthy, so the engines page stayed green on an exhausted plan (live probe, 2026-12-02).
  // Z.ai's other plan answers (docs.z.ai/api-reference/api-code, 2026-12-03): an expired plan (1309/1314)
  // and a Fair Usage restriction (1313) are a spent plan too, and 1316-1321 are the extra-usage windows;
  // without them the page showed «busy»/green on an account that cannot answer.
  if (status === 402 || /quota|credit|insufficient|balance|usage limit|hit your limit|limit exhausted|"code"\s*:\s*"?(?:130[89]|131[0346-9]|132[01])\b|(?:coding plan|enterprise) package has expired|fair usage policy/i.test(t)) return "quota";
  // A model this plan/route does not have (Z.ai 1211 as a 400, 1311 as a 429): before «busy», which
  // would otherwise read that 429 as a healthy engine.
  if (status === 404 || /model.*(not found|does not exist|unknown)|unknown model|"code"\s*:\s*"?1211\b|does not (?:yet )?include access to/i.test(t)) return "model";
  // A refused key stays a key problem even inside Z.ai's 429 envelope (1000-1005, 1315).
  if (/"code"\s*:\s*"?(?:100[0-5]|1315)\b|api key is limited to/i.test(t)) return "bad_key";
  // Too many requests right now: the key works, the engine is just busy.
  if (status === 429 || /rate limit|too many requests|concurren/i.test(t)) return "busy";
  if (status === 401 || /invalid[ _-]?(api[ _-]?)?key|unauthori[sz]ed|authentication|invalid x-api-key|invalid bearer|organization has disabled|subscription access (?:is |has been )?disabled|disabled claude subscription access|can(?:'|’|no)t receive replies from claude|verification portal|"code"\s*:\s*"?(?:100[0-5]|1315)\b|api key is limited to/i.test(t)) return "bad_key";
  if (status === 403) return "forbidden";
  return "other";
}

// i18n-dynamic-start
export const CAUSE_ADVICE = {
  no_key: "کلیدی برای این موتور نیست",
  bad_key: "کلید رد شد (نامعتبر یا منقضی)",
  blocked: "دسترسی این حساب به‌دلیل نقض شرایط استفاده مسدود شده است",
  license: "سرویس مجوز استفادهٔ این حساب را تأیید نکرد (#3501)",
  region: "سرویس از این کشور/IP جواب نمی‌دهد — یک پراکسی خروجی لازم است",
  network: "سرور به این موتور نمی‌رسد (شبکه/DNS/فیلتر) — پراکسی خروجی را چک کن",
  quota: "سهمیه یا اعتبار این موتور تمام شده",
  limited: "به سقف مصرف پلن (۵ ساعته یا هفتگی) خورده؛ تا باز شدن سقف کار به موتور بعدی می‌رود",
  credit: "اعتبار (Credit) این حساب تمام شده؛ حساب را شارژ کنید یا کلید دیگری بگذارید",
  model: "این مدل یا آدرس پایه پیدا نشد",
  forbidden: "دسترسی رد شد (۴۰۳)",
  other: "خطای ناشناخته",
};
// i18n-dynamic-end
// Causes that do not go away by waiting: an agent on such an engine is moved without asking.
const PERSISTENT = new Set(["no_key", "bad_key", "blocked", "license", "region", "model"]);

const isOAuth = (key) => String(key || "").startsWith("sk-ant-oat");

// Not a message: a long run may be waiting on him (the sweep handles a really stuck one), and a limit
// mark clears itself with the next good probe.
const QUIET_CHECK = /^(stuck$|limit:|mcp:)/;
const fillTitle = (title, vars = {}) => String(title).replace(/\{(\w+)\}/g, (all, key) => vars[key] ?? all);

export function checkLine(check) {
  const lines = [`${check.level === "error" ? "❌" : "⚠️"} ${fillTitle(check.title, check.vars)}`];
  if (check.detail) lines.push(`   ${String(check.detail).slice(0, 200)}`);
  if (check.fix && !check.fix.auto) lines.push(`   ${tr("راه: {fix}", { fix: fillTitle(check.fix.title, check.fix.vars) })}`);
  return lines.join("\n");
}

/**
 * Two engines of one family: the same kind, the same subscription plan (or both none) and the same
 * endpoint — an agent's model id means the same thing on both. `info(id)` -> { kind, plan, endpoint }.
 */
export function engineFamily(info, a, b) {
  const x = info(a) || {};
  const y = info(b) || {};
  return Boolean(x.kind) && x.kind === y.kind && (x.plan || "") === (y.plan || "") && (x.endpoint || "") === (y.endpoint || "");
}
/** The engine a broken agent goes to: a working one of its own family first, else the first working one. */
export function healTarget(info, from, working) {
  const others = working.filter((id) => id !== from);
  return others.find((id) => engineFamily(info, from, id)) || others[0] || null;
}

export function createDoctor({ store, runner, providers, providerKey, providerConfig, openaiBaseUrl = () => "", engineIds, dataDir, integrations = null, backups = null, archiveEnabled = () => true, archiveColdDays = () => 7, mcpServers = null, getCapabilities = null, engineConnected = () => false, fetchImpl = globalThis.fetch, now = () => Date.now(), onProbe = () => {}, notify = null }) {
  const engineInfo = (id) => {
    const p = providers[id];
    return p ? { kind: p.kind || id, plan: p.plan || "", endpoint: p.endpoint?.id || p.endpoint?.baseUrl || "" } : null;
  };
  const sameEngineFamily = (a, b) => engineFamily(engineInfo, a, b);
  const pickHealTarget = (from, working) => healTarget(engineInfo, from, working);
  async function call(url, init, timeoutMs = 15_000) {
    try {
      const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const text = response.ok ? "" : (await response.text().catch(() => "")).slice(0, 400);
      return { status: response.status, ok: response.ok, text };
    } catch (error) {
      return { status: 0, ok: false, text: error?.name === "TimeoutError" ? "timeout" : String(error?.cause?.code || error?.message || error), network: true };
    }
  }

  // A real call per engine — reachability alone said «ok» for a rejected key (2026-10-12).
  // Every probe's verdict also goes to onProbe: index.mjs stores a spent plan or credit for routing.
  // `optIn` is set by whoever asks for a real spend (index.mjs testEngine with fresh=1); without it a
  // Claude account only probes if the install turned CLAUDE_PROBE on (claude-safety.mjs).
  async function probeEngine(id, { optIn = false } = {}) {
    const result = await probeOnce(id, { optIn });
    try {
      onProbe(id, result);
    } catch {}
    return result;
  }
  async function probeOnce(id, { optIn = false } = {}) {
    const started = now();
    const key = providerKey(id);
    const keys = parseApiKeys(key);
    const firstKey = keys[0] || "";
    const config = providerConfig(id) || {};
    const allowAnon = Boolean(config.allowAnonymous) || String(config.baseUrl || "").includes("api.kilo.ai/api/gateway");
    // An ACP registry agent keeps its sign-in in its own HOME, not in a key of ours: probing it as «no key»
    // said the Kimi account was not connected while it was signed in (owner 2026-12-03).
    // The same for «Google AI Ultra»: the opencode 2 binary holds the Google grant in the account's own home (opencode-google.mjs).
    const vendorSignin = Boolean(config.acpAgent) || providers[id]?.mode === "agy-acp" || providers[id]?.mode === "google-ultra";
    const done = (fields) => ({ id, hasKey: Boolean(key) || allowAnon, ms: now() - started, ...fields });
    if (!firstKey && !allowAnon && !vendorSignin) return done({ ok: false, cause: "no_key" });
    let r;
    // Several accounts share a kind (claude, claude-2 …): branch on the kind, keep the account's own key.
    const kind = providers[id]?.kind || id;
    if (kind === "opencode") {
      const h = await providers[id].health().catch((error) => ({ ok: false, error: String(error?.message || error) }));
      if (h?.ok) return done({ ok: true, status: h.status || 200 });
      const status = Number(h?.status) || Number(String(h?.error || "").match(/^http_(\d+)$/)?.[1]) || 0;
      r = { ok: false, status, text: String(h?.error || "no answer") };
    } else if (kind === "openai" && providers[id]?.plan) {
      // A subscription engine (Codex / Antigravity / an ACP agent): the stored secret is the sign-in grant,
      // never a key for api.openai.com — sending it there read «Incorrect API key» and marked the sign-in
      // expired (2026-11-22). A real tiny turn when the account can run one (optIn from the «تست» button): the
      // model list answers 200 for a dead account too (2026-12-03: eight Antigravity accounts read
      // «سالم» while generation was refused). health() stays the cheap passive signal otherwise.
      const planProbe = optIn && typeof providers[id].probe === "function" ? await providers[id].probe().catch((error) => ({ ok: false, status: 0, detail: String(error?.message || error) })) : null;
      if (planProbe) {
        if (planProbe.ok) {
          // A real turn just answered: a «limited» mark left over from an earlier window is stale, and
          // the caller clears it from onProbe's verdict (index.mjs, real turn only — 2026-11-28).
          return done({ ok: true, status: planProbe.status || 200, plan: providers[id].plan, real: true, detail: tr("تولید واقعی جواب داد ({model})", { model: planProbe.model || "—" }) });
        }
        r = { ok: false, status: planProbe.status || 0, text: String(planProbe.detail || "no answer") };
      } else {
        const h = await providers[id].health().catch((error) => ({ ok: false, error: String(error?.message || error) }));
        if (h?.ok) {
          if (providers[id].mode === "agy-acp") {
            if (store.getKv(`agy-license:${id}`) === "1") return done({ ok: false, passive: true, status: 401, cause: "license", detail: tr(CAUSE_ADVICE.license) });
            if (store.getKv(`authfinal:${id}`) === "1") return done({ ok: false, passive: true, status: 401, cause: "blocked", detail: tr(CAUSE_ADVICE.blocked) });
          }
          return done({ ok: true, status: h.status || 200, plan: providers[id].plan, ...(providers[id].mode === "agy-acp" ? { passive: true } : {}) });
        }
        const status = Number(h?.status) || (h?.error === "http_401" ? 401 : Number(String(h?.error || "").match(/^http_(\d+)$/)?.[1]) || 0);
        r = { ok: false, status, text: String(h?.error || "no answer") };
      }
    } else if (kind === "openai") {
      const base = String(config.baseUrl || openaiBaseUrl() || "https://api.openai.com/v1").replace(/\/+$/, "");
      const model = config.model || providers[id]?.defaultModel;
      if (!model) return done({ ok: false, cause: "model", detail: "no default model" });
      if (config.preset === GEMINI_WEB3_PRESET && !optIn) {
        // Check the browser session without burning Ultra quota or timing out at 30 s; also rotates cookies.
        r = await call(`${base.replace(/\/v1$/, "")}/healthz?check=session`, { method: "GET" }, 35_000);
      } else {
        r = await call(`${base}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(firstKey ? { authorization: `Bearer ${firstKey}` } : {}) },
          body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false }),
        }, config.preset === GEMINI_WEB3_PRESET ? 90_000 : 30_000);
      }
    } else if (kind === "claude" && providers[id]?.endpoint) {
      // Claude Code on another vendor's Anthropic-compatible endpoint: one real message, as Claude Code sends it.
      const endpoint = providers[id].endpoint;
      const probeModel = String(providers[id].defaultModel || endpoint.defaultModel || "").replace(/\[1m\]$/i, "");
      r = await call(`${endpoint.baseUrl.replace(/\/+$/, "")}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: probeModel, max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
      }, 30_000);
    } else if (kind === "claude" && typeof providers[id]?.probe === "function") {
      // A real tiny turn (claude.mjs probe): a spent plan or credit shows only there.
      const p = await providers[id].probe({ optIn });
      if (p == null) {
        // The probe refused to spend a message (CLAUDE_PROBE is off and nobody pressed «تست»). Its
        // silence is not a failed engine: a login-dir account still answers its local login status,
        // which is read and reported as passive — never marked, never «خطای ناشناخته: no answer»
        // (owner 2026-12-03: every self_check on a Claude account showed an unknown error).
        const h = await providers[id].health?.().catch((error) => ({ ok: false, error: String(error?.message || error) }));
        if (h?.ok) return done({ ok: true, passive: true, status: h.status || 0, login: h.login });
        r = { ok: false, status: Number(h?.status) || 0, text: String(h?.error || "login not readable") };
        if (/timeout|ENOTFOUND|ECONN|EAI_AGAIN|fetch failed/i.test(r.text)) r.network = true;
      } else if (p.ok) return done({ ok: true, status: 200, ...(key === CLAUDE_CODE_LOGIN ? { login: "claude-code" } : {}) });
      else {
        if (p?.state) return done({ ok: false, cause: p.state, state: p.state, until: p.until || null, detail: p.detail });
        r = { ok: false, status: 0, text: p?.detail || "no answer", network: p?.detail === "timeout" };
      }
    } else if (kind === "claude" && key === CLAUDE_CODE_LOGIN) {
      // Host install: Claude Code uses its own login folder; the marker is no key to send anywhere.
      return done({ ok: true, login: "claude-code" });
    } else if (kind === "claude") {
      r = await call("https://api.anthropic.com/v1/models", {
        headers: {
          ...(isOAuth(key) ? { authorization: `Bearer ${key}`, "anthropic-beta": "oauth-2025-04-20" } : { "x-api-key": key }),
          "anthropic-version": "2023-06-01",
        },
      });
    } else if (kind === "qoder") {
      // Qoder subscription PAT: health() lands the token on the account's own daemon and says whether
      // it stands. listModels would answer from the static tier list even with a bad token, so it is
      // no health signal here.
      const h = await providers[id].health().catch((error) => ({ ok: false, error: String(error?.message || error) }));
      if (h?.ok) return done({ ok: true, status: h.status || 200 });
      r = { ok: false, status: Number(h?.status) || 0, text: String(h?.error || "no answer") };
    } else {
      try {
        const list = await providers[id].listModels();
        r = list?.length ? { ok: true, status: 200 } : { ok: false, status: 0, text: "no models returned" };
      } catch (error) {
        r = { ok: false, status: Number(error?.status) || 0, text: String(error?.message || error) };
      }
    }
    if (r.ok) return done({ ok: true, status: r.status });
    const cause = classifyEngineError(r);
    if (cause === "busy") return done({ ok: true, busy: true, status: r.status, detail: r.text });
    // A spent quota is either no money left or a plan window with a reset (engine-state.mjs).
    if (cause === "quota") {
      const state = r.status === 402 || isCreditError(r.text) ? "credit" : "limited";
      return done({ ok: false, status: r.status, cause: state, state, until: state === "limited" ? resetFromText(r.text) : null, detail: r.text });
    }
    return done({ ok: false, status: r.status, cause, detail: r.text });
  }

  async function probeEngines() {
    return Promise.all(engineIds.map((id) => probeEngine(id).catch((error) => ({ id, ok: false, cause: "other", detail: String(error?.message || error) }))));
  }

  // Runs whose root is a person or a job, newest first: errors and «finished with nothing».
  function recentRuns(limit = 30) {
    // node:sqlite is synchronous: a scan of the events table froze a 1.2 GB production app for
    // minutes (2026-10-12). Runs come from the runs index; output is probed per run through the
    // chat index with LIMIT 1.
    const rows = store.db.prepare(
      `SELECT r.id, r.chat_id, r.status, r.error, r.started_at, r.shown
         FROM runs r JOIN chats c ON c.id = r.chat_id
        WHERE r.status != 'running' AND c.parent_chat_id IS NULL
        ORDER BY r.started_at DESC LIMIT ?`,
    ).all(limit);
    const output = store.db.prepare("SELECT 1 FROM chat_events WHERE chat_id = ? AND run_id = ? AND type IN ('text','tool.started') LIMIT 1");
    // runs.shown (set as events arrive) answers without the probe; NULL = a run from before it.
    return rows.map(({ shown, ...row }) => ({ ...row, empty: row.status === "finished" && (shown == null ? !output.get(row.chat_id, row.id) : !shown) }));
  }

  function stuckRuns(maxMs = 45 * 60_000) {
    const cutoff = new Date(now() - maxMs).toISOString();
    return store.db.prepare("SELECT id, chat_id, started_at FROM runs WHERE status = 'running' AND started_at < ?").all(cutoff);
  }

  function diskFree() {
    try {
      const s = fs.statfsSync(dataDir);
      return s.bavail * s.bsize;
    } catch {
      return null;
    }
  }

  async function report() {
    const engines = await probeEngines();
    const working = engines.filter((e) => e.ok).map((e) => e.id);
    const checks = [];
    const add = (check) => checks.push({ level: "ok", ...check });

    // A sign-in held by a vendor CLI probes as «no key» here but runs fine (engineConnected, index.mjs).
    if (!working.length && !engineConnected()) {
      add({ id: "engines", level: "error", title: tr("هیچ موتوری کار نمی‌کند — ایجنت‌ها نمی‌توانند جواب بدهند"), fix: { id: "wizard", title: tr("راه‌اندازی موتور"), manual: true } });
    }
    let company = null;
    try {
      const raw = store.getKv("company-accounts");
      company = companyChecks(typeof raw === "string" ? JSON.parse(raw) : raw, now());
    } catch {
      company = companyChecks(null);
    }
    // «claude-7 (x@y، اکانت شرکت)»: the slot named by its account.
    const engineName = (id) => (company.names[id] ? `${id} (${company.names[id]})` : id);
    for (const e of engines) {
      if (e.ok && e.passive) add({ id: `engine:${e.id}`, title: tr("موتور {engine}: ورود سالم است؛ بررسی زنده خاموش است (با «تست» یک پیام واقعی می‌رود)"), vars: { engine: engineName(e.id) } });
      else if (e.ok) add({ id: `engine:${e.id}`, title: tr("موتور {engine} سالم است"), vars: { engine: engineName(e.id) } });
      else if (e.cause !== "no_key") add({ id: `engine:${e.id}`, level: "error", title: tr("موتور {engine}: {why}"), vars: { engine: engineName(e.id), why: CAUSE_ADVICE[e.cause] ? tr(CAUSE_ADVICE[e.cause]) : e.cause }, detail: e.detail, cause: e.cause });
    }
    for (const c of company.checks) add(c);

    // Agents on an engine that does not answer.
    for (const profile of store.listAgentProfiles()) {
      const engine = engines.find((e) => e.id === profile.provider);
      const moved = store.getKv(`doctor:moved:${profile.id}`);
      if (moved && moved !== profile.provider && engines.find((e) => e.id === moved)?.ok) {
        add({ id: `agent:${profile.id}`, level: "warn", title: tr("ایجنت {agent} موقتاً روی {engine} است؛ موتور اصلی‌اش ({original}) دوباره سالم است"), vars: { agent: profile.label || profile.id, engine: profile.provider, original: moved }, fix: { id: `restore:${profile.id}`, title: tr("برگرداندن به {original}"), vars: { original: moved }, auto: true } });
        continue;
      }
      if (!engine || engine.ok) continue;
      // Each agent to a working engine of its own family, never all of them to the first engine that answered
      // (2026-12: heal moved all six agents to cursor and blanked their models). Only a same-family move, where
      // the agent's model still means the same thing, is done by itself; another family is offered by hand.
      const target = pickHealTarget(profile.provider, engines.filter((e) => e.ok && !e.busy).map((e) => e.id));
      const sameFamily = target && sameEngineFamily(profile.provider, target);
      add({
        id: `agent:${profile.id}`,
        level: "error",
        title: tr("ایجنت {agent} روی {engine} است که کار نمی‌کند"),
        vars: { agent: profile.label || profile.id, engine: profile.provider },
        ...(target ? { fix: { id: `switch:${profile.id}:${target}`, title: tr("انتقال به {target}"), vars: { target }, auto: PERSISTENT.has(engine.cause) && sameFamily } } : {}),
      });
    }

    // Plan-limit marks on engines that answer now.
    for (const e of engines) {
      const until = Number(store.getKv(`limited:${e.id}`) || 0);
      if (e.ok && !e.passive && until > now()) add({ id: `limit:${e.id}`, level: "warn", title: tr("موتور {engine} «سقف پر» علامت خورده ولی الان جواب می‌دهد"), vars: { engine: e.id }, fix: { id: `clear_limit:${e.id}`, title: tr("برداشتن علامت سقف") } });
    }

    const runs = recentRuns();
    const failed = runs.filter((r) => r.status === "error" || r.empty);
    // Half the recent runs failed, or the very last one did (a fresh install has one run).
    if (failed.length && (failed.length / runs.length >= 0.5 || failed[0] === runs[0])) {
      const sample = failed.find((r) => r.error)?.error;
      add({ id: "runs", level: failed.length / runs.length >= 0.5 ? "error" : "warn", title: tr("{failed} از {total} ران اخیر خطا دادند یا خالی تمام شدند"), vars: { failed: failed.length, total: runs.length }, detail: sample ? String(sample).slice(0, 400) : "runs finished with no output" });
    } else if (runs.length) add({ id: "runs", title: tr("ران‌های اخیر سالم‌اند") });

    const stuck = stuckRuns();
    if (stuck.length) add({ id: "stuck", level: "warn", title: tr("{count} ران بیش از ۴۵ دقیقه است در جریان است"), vars: { count: stuck.length }, fix: { id: "cancel_stuck", title: tr("متوقف کردن ران‌های گیرکرده") } });

    for (const i of integrations?.list?.() || []) {
      if (!i.enabled) continue;
      const state = i.status?.state;
      if (state === "error" || state === "unavailable" || state === "stopped") {
        const relogin = i.kind === "telegram_account" && /AUTH_KEY|SESSION|login/i.test(String(i.status?.error || ""));
        add({ id: `integration:${i.id}`, level: "warn", title: tr("اتصال {name} وصل نیست ({state})"), vars: { name: i.name, state }, detail: i.status?.error || null, fix: relogin ? { id: "relogin", title: tr("ورود دوباره در تنظیمات → اتصال‌ها"), manual: true } : { id: `restart:${i.id}`, title: tr("وصل کردن دوباره"), auto: true } });
      }
    }

    const free = diskFree();
    if (free != null && free < 1024 ** 3) add({ id: "disk", level: free < 200 * 1024 ** 2 ? "error" : "warn", title: tr("فضای دیسک داده کم است: {mb} مگابایت"), vars: { mb: Math.round(free / 1024 ** 2) } });

    const backup = backups?.health?.();
    if (backup) add({ id: "backup", ...backup, fix: { id: "backup", title: tr("بکاپ همین حالا") } });
    const offsite = backups?.offsiteHealth?.();
    if (offsite) add({ id: "backup-offsite", ...offsite, ...(offsite.level === "error" ? { fix: { id: "backup", title: tr("بکاپ همین حالا") } } : {}) });

    // Where cold chats' events are (archive-db.mjs): a status line; free pages in the main file only
    // go back to the disk by a VACUUM with the app stopped (docs/configuration.md).
    const archive = store.archiveStatus?.({ enabled: archiveEnabled(), coldDays: archiveColdDays() });
    if (archive) {
      const mb = (bytes) => Math.round(bytes / 1024 ** 2);
      const pending = archive.pending.out + archive.pending.back;
      add({
        id: "archive-db",
        title: tr("گفتگوهای سرد (بی‌فعالیت بیش از {days} روز) در فایل جدا: {moved} گفتگو، {pending} در صف انتقال؛ فایل اصلی {main} مگابایت ({free} مگابایت آزاد)، فایل بایگانی {archive} مگابایت"),
        vars: { days: archiveColdDays(), moved: archive.inArchive, pending, main: mb(archive.main.bytes), free: mb(archive.main.free), archive: mb(archive.archive.bytes) },
        ...(archive.main.free > 1024 ** 3 && !pending ? { detail: "Free pages are reused by new writes; to give them back to the disk, stop the app and run node apps/server/scripts/vacuum-db.mjs <database file>." } : {}),
      });
    }

    const capabilities = getCapabilities ? await getCapabilities(engines).catch(() => null) : null;
    for (const issue of capabilities?.mcpIssues || []) {
      add({
        id: `mcp:${issue.name}`,
        level: "warn",
        title: tr("سرور MCP «{name}» مشکل دارد یا تکراری است"),
        vars: { name: issue.name },
        detail: issue.message,
        fix: mcpServers?.remove ? { id: `remove_mcp:${issue.name}`, title: tr("حذف MCP «{name}»"), vars: { name: issue.name } } : null,
      });
    }

    const level = checks.some((c) => c.level === "error") ? "error" : checks.some((c) => c.level === "warn") ? "warn" : "ok";
    const result = { at: new Date(now()).toISOString(), level, engines, checks, capabilities, errors: recentErrors().slice(-15) };
    store.setKv("doctor:last", JSON.stringify({ at: result.at, level }));
    return result;
  }

  async function fix(fixId) {
    const [kind, a, b] = String(fixId).split(":");
    if (kind === "switch" && a && b) {
      const profile = store.getAgentProfile(a);
      if (!profile) throw new Error(`unknown agent ${a}`);
      if (!engineIds.includes(b)) throw new Error(`unknown engine ${b}`);
      // The profile store turns an id it does not know into «cursor»: a move must land where it says.
      if (normalizeProvider(b) !== b) throw new Error(`engine ${b} is not a registered account`);
      if (!store.getKv(`doctor:moved:${a}`)) {
        store.setKv(`doctor:moved:${a}`, profile.provider);
        if (profile.model) store.setKv(`doctor:moved-model:${a}`, profile.model);
      }
      // The model is kept within a family; across families it maps to the target's own default, never null.
      const model = sameEngineFamily(profile.provider, b) ? profile.model : providers[b]?.defaultModel || profile.model;
      store.updateAgentProfile(a, { provider: b, ...(model ? { model } : {}) });
      return { ok: true, done: `agent ${a}: ${profile.provider} → ${b}` };
    }
    if (kind === "restore" && a) {
      const original = store.getKv(`doctor:moved:${a}`);
      if (!original) throw new Error("nothing to restore");
      const model = store.getKv(`doctor:moved-model:${a}`);
      // Back to exactly what it had: its own model, or none if it had none.
      store.updateAgentProfile(a, { provider: original, model: model || null });
      store.deleteKv(`doctor:moved:${a}`);
      store.deleteKv(`doctor:moved-model:${a}`);
      return { ok: true, done: `agent ${a} back on ${original}` };
    }
    if (kind === "clear_limit" && a) {
      store.deleteKv(`limited:${a}`);
      return { ok: true, done: `limit mark cleared on ${a}` };
    }
    if (kind === "cancel_stuck") {
      // Age alone is not stuck: a run waiting on the owner or still working is left alone, and only
      // the sweep decides. Cancelling by age cut 15 runs in 3 days with «continues after the restart»
      // although no restart followed, so a colleague's task just ended unanswered (2026-11-05).
      const acted = (await runner.sweepStale?.().catch(() => [])) || [];
      return { ok: true, done: `${acted.filter((a) => a.action === "cancelled").length} stuck run(s) cancelled` };
    }
    if (kind === "restart" && a && integrations) {
      integrations.update(a, { enabled: false });
      integrations.update(a, { enabled: true });
      return { ok: true, done: `integration ${a} restarted` };
    }
    if (kind === "backup" && backups) {
      const r = await backups.run("doctor");
      if (!r.ok) throw new Error(r.error);
      return { ok: true, done: `backup ${r.file}` };
    }
    if (kind === "remove_mcp" && a && mcpServers?.remove) {
      if (!mcpServers.remove(a)) throw new Error(`MCP server "${a}" not found`);
      if (store?.getKv) mcpSharing(store).drop(a);
      return { ok: true, done: tr("سرور MCP «{name}» حذف شد", { name: a }) };
    }
    throw new Error(`unknown fix: ${fixId}`);
  }

  // Tell him once: a problem after two passes (a probe or the VPN blips), «no engine at all» at once,
  // and again only if it gets worse. A message that did not go out is tried on the next pass.
  // ponytail: no reminder for what stays broken; add one if he misses a long-open problem.
  async function announce(r, fixed) {
    if (!notify) return;
    const was = JSON.parse(store.getKv("doctor:open") || "{}");
    const open = {};
    const news = [];
    for (const check of r.checks) {
      if (check.level === "ok" || QUIET_CHECK.test(check.id)) continue;
      const old = was[check.id]?.level === check.level ? was[check.id] : null;
      const row = { level: check.level, line: checkLine(check), passes: (old?.passes || 0) + 1, told: Boolean(old?.told) };
      open[check.id] = row;
      if (!row.told && (row.passes >= 2 || check.id === "engines")) news.push(row);
    }
    const back = Object.entries(was).filter(([id, row]) => row.told && !open[id]).map(([, row]) => row);
    const text = [
      ...news.map((row) => row.line),
      // A fix that did not take is no news: a connection still down is told as the problem it is.
      ...fixed.filter(({ id }) => !open[id]).map(({ done }) => tr("🔧 خودکار انجام شد: {done}", { done })),
      ...back.map((row) => tr("✅ درست شد: {line}", { line: row.line.split("\n")[0].replace(/^\S+ /, "") })),
    ].join("\n");
    let sent = !text;
    if (text) {
      try {
        await notify(maskText(`${tr("🩺 سلامت گریفین")}\n${text}`));
        sent = true;
      } catch (error) {
        console.error(`[doctor] announce: ${error?.message || error}`);
      }
    }
    if (sent) for (const row of news) row.told = true;
    // Unsent: what came back stays on the list, so it is said next time.
    if (!sent) for (const [id, row] of Object.entries(was)) if (row.told && !open[id]) open[id] = row;
    store.setKv("doctor:open", JSON.stringify(open));
  }

  // The fixes marked auto: an agent off a dead engine and back once it heals, a dropped connection.
  async function heal() {
    const r = await report();
    const applied = [];
    const fixed = [];
    for (const check of r.checks) {
      if (!check.fix?.auto) continue;
      try {
        const { done } = await fix(check.fix.id);
        applied.push(done);
        fixed.push({ id: check.id, done });
      } catch (error) {
        console.error(`[doctor] ${check.fix.id}: ${error.message}`);
      }
    }
    if (applied.length) {
      console.log(`[doctor] healed: ${applied.join("; ")}`);
      const log = JSON.parse(store.getKv("doctor:healed") || "[]");
      store.setKv("doctor:healed", JSON.stringify([...log, ...applied.map((done) => ({ at: r.at, done }))].slice(-50)));
    }
    const final = applied.length ? await report() : r;
    await announce(final, fixed);
    return { ...final, applied };
  }

  // Agent-facing: the owner's agent can look at its own health and repair it.
  const tools = {
    self_check: {
      description:
        "Check this app's own health and capabilities for real: each engine (live call; why it fails — bad key, region block, network, quota), agents on a dead engine, recent failed/empty runs, stuck runs, messenger connections, disk, capability checklist (which tools/secrets are ready, missing or disabled by BROKER_TOOLS, plus duplicate/broken MCP servers), and the last server errors. Use when something «does not work», before guessing.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        const r = await report();
        return { content: [{ type: "text", text: JSON.stringify(r) }] };
      },
    },
    self_fix: {
      description:
        "Apply one fix that self_check offered (its fix.id, e.g. switch:<agent>:<engine>, restore:<agent>, clear_limit:<engine>, cancel_stuck, restart:<integration>, remove_mcp:<name>). Manual fixes (wizard, relogin) need the owner in the UI.",
      inputSchema: { type: "object", properties: { fix: { type: "string" } }, required: ["fix"], additionalProperties: false },
      async execute({ fix: id }) {
        try {
          return { content: [{ type: "text", text: JSON.stringify(await fix(id)) }] };
        } catch (error) {
          return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: error.message }) }], isError: true };
        }
      },
    },
  };

  return { report, fix, heal, probeEngine, tools };
}
