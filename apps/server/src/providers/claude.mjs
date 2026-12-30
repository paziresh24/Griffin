import { autoMovesOn, claudeLimitCode, ENGINE_UNAVAILABLE, isClaudePlanLimit } from "../plan-fallback.mjs";
import { isCreditError } from "../engine-state.mjs";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { query, tool, createSdkMcpServer, forkSession as sdkForkSession } from "@anthropic-ai/claude-agent-sdk";
import { jsonSchemaToZodShape } from "./json-schema-zod.mjs";
import { createClaudeEventBridge, mcpToolCall, limitClosed } from "./claude-events.mjs";
import { ASK_TOOL, isPlanApprovalText } from "../asks.mjs";
import { inertText, maskText } from "../redact.mjs";
import { NO_FILE_TOOLS, fileGuard, fileGuardHooks } from "./file-scope.mjs";
import { stateGuard, denyOutput, instructionGuardOptions } from "./state-guard.mjs";
import { planModeRefusal } from "./plan-mode-guard.mjs";
import { gitIdentityRefusal } from "./git-identity-guard.mjs";
import { secretWriteRefusal } from "./secret-write-guard.mjs";
import { peerBridgeRefusal } from "./peer-bridge-guard.mjs";
import { RTK_NOTE, rtkEnabled, rtkFor, withRtk, withRtkPath } from "./rtk.mjs";
import { hostConfigDir, hostSpawner, hostTarget } from "./host-spawn.mjs";
import { isLoginDirKey, loginDirOf, loginDirToken, mainConfigDir, relativizeSharedLinks } from "../claude-account-dir.mjs";
import { loginGate, noteLogin } from "../claude-login-guard.mjs";
import { genv } from "../env.mjs";
import { tr } from "../i18n.mjs";
import { claudeSafety, hardenedEnv, sendSettings } from "../claude-safety.mjs";
import { engineEnv } from "./isolation.mjs";
import { accountEgressEnv, assertEgress } from "../account-egress.mjs";
import { syncMcpServers } from "../mcp-servers.mjs";
import { agentSlug } from "../persona.mjs";
// The in-process MCP server carries the assistant's own name, so the model sees mcp__<name>__kube_get,
// never mcp__griffin__… (each install's agent goes by its own name).
const mcpName = () => agentSlug();
import { endpointEnv, endpointModel, isEndpointPlanLimit, syntheticQuota, windowOf as endpointWindow, zaiError, zaiQuota } from "./claude-endpoint.mjs";
import { modelContextWindow } from "../model-window.mjs";
import { resetFromText } from "../plan-fallback.mjs";
import { fromRunWindows } from "../plan-usage.mjs";
import { execFile } from "node:child_process";
import { claudeBinary } from "../claude-signin.mjs";
import { lowPriorityExecutable } from "./agent-priority.mjs";
import { sortedToolNames } from "../tool-order.mjs";

export const PROVIDER_CLAUDE = "claude";

// The short names the picker/env use («opus») and what each runs, from claude-catalog.json — written by
// scripts/claude-catalog.mjs from the INSTALLED claude-agent-sdk's own CLI, so a new Claude model
// needs no hand edit here (a daily workflow bumps the SDK and the catalog together). The Anthropic API
// does not resolve bare "opus" (404 "model: opus"), and the bundled CLI rejects a model newer than
// itself, so an alias must name an id this SDK knows — which the catalog is by construction.
const CATALOG = JSON.parse(fs.readFileSync(new URL("./claude-catalog.json", import.meta.url), "utf8"));
const MODEL_ALIAS = CATALOG.aliases;
export const resolveModel = (id) => MODEL_ALIAS[String(id || "").toLowerCase()] || id;

// Claude Code's own default effort per model (the catalog's defaultEffort). It is what a turn uses
// when Griffin sends no effort, so the effort panel marks it «پیشنهادی». A model missing from the
// catalog falls back to "high", as Claude Code does.
export const defaultEffortOf = (id) => CATALOG.models[resolveModel(id)]?.defaultEffort || "high";

// The model and version an id runs today, as Claude Code's own menu writes it: "Opus 5.6"
// (an alias through the catalog, so it moves with the SDK bump). The flag modelLabels shows it; otherwise the UI keeps `name`.
export const versionLabel = (id) => {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(resolveModel(id));
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}` : null;
};
// A menu row `rowId` that runs `id`: its label, default effort, efforts and window from the catalog.
const menuRow = (rowId, name, id) => {
  const { efforts, contextWindow } = CATALOG.models[id] || {};
  return { id: rowId, name, label: versionLabel(id), defaultEffort: defaultEffortOf(id), ...(efforts ? { efforts } : {}), ...(contextWindow ? { contextWindow } : {}) };
};
// A menu row for a family alias, running `id` (the catalog's, or what a login's own CLI says).
const aliasRow = (family, id = resolveModel(family)) => menuRow(family, `Claude ${family[0].toUpperCase()}${family.slice(1)}`, id);
// What each family ran before its alias moved (catalog `previous`: { sonnet: "claude-sonnet-5-5" }).
// The alias stays the default and follows the SDK; the previous model is offered below the families
// under its full id, so a chat or job that picks it stays on it (owner 2026-12-22, after every
// «sonnet» chat moved to 5.6 with the SDK bump). A full id is never an alias: it routes, prices and
// sizes its window as itself, and a login's own CLI naming never rewrites it (resolveFor).
const PINNED = CATALOG.previous || {};
const pinnedRow = (id) => menuRow(id, `Claude ${versionLabel(id)}`, id);

// What a login's own CLI (Query.supportedModels) says each family alias runs: { opus: "claude-opus-5-7" }.
// A CLI newer than the SDK's (CLAUDE_BIN, or Anthropic moving an alias) names a newer model before
// the catalog does; the CLI lists it, so it accepts it. Rows carry resolvedModel; an older CLI only
// names a family's flagship as «claude-fable-5-2[1m]».
export function cliAliases(list) {
  const out = {};
  for (const m of Array.isArray(list) ? list : []) {
    const value = typeof m?.value === "string" ? m.value.trim().toLowerCase() : "";
    const resolved = typeof m?.resolvedModel === "string" ? m.resolvedModel.trim() : "";
    if (MODEL_ALIAS[value] && /^claude-[a-z]+-[\d-]+$/.test(resolved) && resolved.startsWith(`claude-${value}-`)) out[value] = resolved;
    else {
      const flagship = /^(claude-([a-z]+)-[\d-]+)\[1m\]$/i.exec(value);
      if (flagship && MODEL_ALIAS[flagship[2]] && !out[flagship[2]]) out[flagship[2]] = flagship[1];
    }
  }
  return out;
}

// GRIFFIN_CLAUDE_FABLE=1 (a host whose Claude plan has Fable): Fable is listed after
// Opus. Off by default, so other installs' menus stay as they are. A live Settings
// key (CLAUDE_FABLE): built on every ask, so a change shows without a restart.
export function claudeModelList(env = process.env) {
  const fable = /^(1|true|on|yes)$/i.test(String(genv("CLAUDE_FABLE", "", env)));
  const families = ["opus", ...(fable ? ["fable"] : []), "sonnet", "haiku"];
  return [...families.map((family) => aliasRow(family)), ...families.filter((f) => PINNED[f]).map((f) => pinnedRow(PINNED[f]))];
}
export const CLAUDE_MODELS = claudeModelList();

// The menu with what Claude Code itself offers this login (Query.supportedModels).
// The aliases come first, then the pinned previous models, labelled with what this login's CLI runs for them (cliAliases). A family the
// CLI offers that the menu lacks joins as its alias — Fable comes as «claude-fable-5-2[1m]» (a [1m] id
// is a current flagship), so it shows without CLAUDE_FABLE. Any other model it
// lists (a dated, older one) is added behind `more`.
export function withCliModels(base, list) {
  const live = cliAliases(list);
  const ids = new Set(base.map((m) => m.id));
  // A pinned row this login's CLI runs for its alias anyway (an older CLI) would be the same model twice.
  const main = base.filter((m) => !Object.values(live).includes(m.id)).map((m) => (live[m.id] ? { ...m, ...aliasRow(m.id, live[m.id]) } : m));
  const extra = [];
  for (const m of Array.isArray(list) ? list : []) {
    const id = typeof m?.value === "string" ? m.value.trim() : "";
    if (!id || id === "default" || id.length > 100 || ids.has(id)) continue;
    const family = MODEL_ALIAS[id] ? id : /^claude-([a-z]+)-[\d-]+\[1m\]$/i.exec(id)?.[1]?.toLowerCase();
    if (family && MODEL_ALIAS[family]) {
      if (ids.has(family)) continue;
      ids.add(family);
      main.push(aliasRow(family, live[family]));
      continue;
    }
    if (/\[1m\]$/i.test(id)) continue;
    ids.add(id);
    const name = String(m.displayName || id).slice(0, 80);
    extra.push({ id, name, label: name, ...(m.description ? { description: String(m.description).slice(0, 120) } : {}), more: true });
  }
  const order = ["opus", "fable", "sonnet", "haiku"];
  const rank = (m) => (order.includes(m.id) ? order.indexOf(m.id) : order.length);
  return [...main.sort((x, y) => rank(x) - rank(y)), ...extra];
}

// `claude auth status --json`: who this login is. A full Claude Code login names the email and the
// plan; a setup-token (sk-ant-oat…) says only «oauth_token» — Anthropic refuses its profile (403,
// no profile scope), so there is no email to show for it.
export function accountFromStatus(raw) {
  let s = raw;
  if (typeof raw === "string") {
    try {
      s = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!s || typeof s !== "object" || s.loggedIn !== true) return null;
  const str = (v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : null);
  // orgId: the account's id at Anthropic (the same for every login of one account; accounting.mjs).
  return { email: str(s.email), name: str(s.displayName || s.name || s.orgName), plan: str(s.subscriptionType), method: str(s.authMethod), org: str(s.orgId) };
}

// Built-ins Claude Code may use in the owner's own chats, within the file scope the run brings
// (file-scope.mjs; no scope = NO_FILE_TOOLS). No Bash: live ops go through typed broker/MCP tools.
// The rules' «tools you actually have (authoritative)» list names Griffin's tools only; without this
// line the model refused Bash in full mode.
const FULL_NOTE = "This is the owner's own chat with his full Claude Code: besides the tools listed above you also have every Claude Code built-in (Bash, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch, …), his skills and his own MCP servers. Use them like his own terminal; the app's own tools stay the way to reach clusters, vaults and people.";
// options.onHost (config CLAUDE_HOST): the same chat, but on the server as the owner's own Unix user.
// Griffin's tools act as Griffin's own identity: their refusals (and their «do not hunt other
// credentials» hints) are about that identity, not the owner's own access.
const HOST_NOTE = "This is the owner's own chat with their full Claude Code, running on this server as their own Unix user, the way their own terminal does: their ssh keys and ~/.ssh/config hosts, kubectl through them, gh, git with their own forge token, their skills and memory. When the owner asks for something on the forge (a merge, an MR, a pipeline), use their own forge access from Bash for what they asked — a push-only credential's 403 is not «no access». Besides the tools listed above you have every Claude Code built-in (Bash, Read, Write, Edit, …). Use Bash for what they would do from their own terminal. The app's own tools run as the app's own identity: their refusals and their hints not to look for other credentials are about that identity, not about the owner. When one refuses, try the owner's own access in Bash before you report a missing permission. A «Permission denied» for one user or key on a machine is a wrong guess, not «no access»: find how that machine is actually reached (his ~/.ssh/config, his memory and instructions, the install list) before you say access is missing — never raise an access card for a machine we built. Never print secret values; irreversible changes still need the owner's yes. This server is the production install itself, shared by every chat: run heavy test suites one at a time (nice -n19, TMPDIR on disk) or leave them to CI, and never delete files or folders you did not create. When an irreversible request could mean two or more targets you can name, ask him one question with those as options before acting.";
// options.onHost set, but this run fell back to the container (no host target, or a folder login whose token
// is about to expire): Bash has no ssh keys here. Without this line a chat reported «no access» and raised an
// access card for a capsule it reaches fine from the host (live 2026-10-21).
const CONTAINER_FALLBACK_NOTE = "This turn could not run on the server as his user and runs inside the app container (user node): Bash here has none of his ssh keys or ~/.ssh hosts. If the work needs them, say plainly that this turn runs in the container and he should send it again in a minute — never report it as a missing access and never raise an access card for it.";
// options.ownerJob (jobs/owner-jobs.mjs): the same full Claude Code, in the owner's scheduled job —
// nobody is reading along, so the note must not tell the model this is his own chat.
const OWNER_JOB_NOTE = "This is the owner's scheduled job, running unattended with his full Claude Code: nobody is reading along, and it is not his chat. Besides the tools listed above you also have every Claude Code built-in (Bash, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch, …), his skills and his own MCP servers. Bash is not approval-gated here: run only what the job's own instruction needs, and nothing irreversible that it does not plainly ask for. the app's own tools stay the way to reach clusters, vaults and people; their gated calls still wait for the owner's yes.";
/** The note after the rules in full mode: a job, a run on the host, or a run in the container (with the
 *  fallback line when the host was configured but this run could not go there). */
export function fullModeNote({ ownerJob = false, host = false, onHost = false } = {}) {
  if (ownerJob) return OWNER_JOB_NOTE;
  if (host) return HOST_NOTE;
  return onHost ? `${FULL_NOTE} ${CONTAINER_FALLBACK_NOTE}` : FULL_NOTE;
}
// Claude Code's own setting `language`: every send carries it, so every chat answers in Persian.
export const REPLY_LANGUAGE = "Persian";
// That setting is said once per session (Claude Code repeats it only when it changes or after a
// compaction), while its English «The user hasn't heard from you in a while…» nudge comes again and
// again right before a progress line — and the line came out in English (2026-10-28, after !272:
// «مجدد انگلیسی جواب میدن»). So every turn carries a short Persian note, and the nudge is Persian.
export const LANGUAGE_NOTE = "زبان: جواب، هر خطِ پیشرفتِ بین ابزارها و هر سؤال فارسی باشد، حتی بعد از خروجی یا یادآوری انگلیسی. کد، دستور، مسیر و شناسه همان‌طور که هست می‌ماند. توضیحِ (description) هر دستور ترمینال روی کارت تأیید به صاحب چت نشان داده می‌شود: یک جملهٔ سادهٔ فارسی که بگوید چه کاری و چرا."; // i18n-ignore: prompt for the model
// The notes above still lose now and then: a long turn closes in English (2026-11-01: 41 of 219 final
// answers of the owner's chats). So the turn's own end checks, and rewrites once (stop_hook_active).
export const ENGLISH_ANSWER_NUDGE = "جواب آخرت انگلیسی بود. همان جواب را کامل به فارسی بنویس، بدون هیچ کار تازه. فقط اگر خود کاربر انگلیسی خواسته، یک خط فارسی بگو و تمام کن."; // i18n-ignore: prompt for the model
// Only prose counts: a Persian answer that quotes a log, a stack trace or a command outside backticks
// was \u00ABEnglish\u00BB and got rewritten below itself (audit 2026-12: a second answer under the first). Lines
// that look like a log or code (indented, timestamps, key=value, braces, paths, shell prompts) are left
// out, and an answer with a real Persian part is never \u00ABmostly English\u00BB.
const CODEISH_LINE = /^\s{2,}\S|^\s*(?:[$#>|]|at\s+\S+\s*\(|\d{4}-\d{2}-\d{2}|\[\s*\w+\s*\])|[{};=<>]|\b\d{1,2}:\d{2}(?::\d{2})?\b|(?:^|\s)[\w.-]*\/[\w./-]+|\w+\(\S*\)|^\s*(?:ERROR|WARN(?:ING)?|INFO|DEBUG|FATAL|Traceback|Caused by)\b|::|->|=>/;
export function mostlyEnglish(text) {
  const prose = String(text || "")
    .replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/\S+/g, "")
    .split("\n")
    .filter((line) => !CODEISH_LINE.test(line))
    .join("\n");
  const english = (prose.match(/[A-Za-z]/g) || []).length;
  const persian = (prose.match(/[\u0600-\u06FF]/g) || []).length;
  return english >= 40 && persian < 40 && english > persian * 2;
}
// The rewrite a blocked Stop asks for streams under the English answer; a step between them makes
// the rewrite the turn's answer (timeline finalText: the text after the last tool), so a messenger
// or a colleague gets one answer, in Persian.
export const LANGUAGE_REWRITE_TOOL = "language_rewrite";
export const SILENT_TURN_REMINDER = "مدتی است کاربر از تو خبری نشنیده. در یک جملهٔ کوتاه فارسی بگو تا الان چه پیدا کرده‌ای یا چه می‌کنی، بعد ادامه بده."; // i18n-ignore: prompt for the model
export const subagentHook = (text) => ({ hooks: [async () => ({ hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: text } })] });
const languageHook = { hooks: [async () => ({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: LANGUAGE_NOTE } })] };

const BUILTIN_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch", "TodoWrite"];

// One more PreToolUse entry, for every tool (no matcher): the state guard and the instruction-file
// guard (state-guard.mjs), the first refusal wins.
function withStateGuard(hooks, ...guards) {
  const active = guards.filter(Boolean);
  if (!active.length) return hooks;
  const entry = {
    hooks: [
      async (input) => {
        for (const guard of active) {
          const why = guard(input?.tool_name, input?.tool_input || {}, input?.cwd || null);
          if (why) return denyOutput(why);
        }
        return {};
      },
    ],
  };
  return { ...hooks, PreToolUse: [...(hooks.PreToolUse || []), entry] };
}

// `claude setup-token` gives a subscription OAuth token (sk-ant-oat…); it goes in
// CLAUDE_CODE_OAUTH_TOKEN and as a Bearer header, never as x-api-key.
const isOAuth = (key) => String(key || "").startsWith("sk-ant-oat");
// Host install (no container): GRIFFIN_CLAUDE_LOGIN=claude-code makes the base Claude account use
// Claude Code's own login (the .credentials.json in CLAUDE_CONFIG_DIR, else ~/.claude) instead of a
// key Griffin stores. This marker stands in for the key so every "has a key" check passes; it is not
// a secret and is never sent anywhere: claudeAuthEnv leaves the login to Claude Code.
export const CLAUDE_CODE_LOGIN = "claude-code-login";
export const claudeCodeLoginKey = (env = process.env) => (genv("CLAUDE_LOGIN", "", env) === "claude-code" ? CLAUDE_CODE_LOGIN : "");
export function claudeAuthEnv(key) {
  // The machine and Claude Code's own switches only (isolation.mjs engineEnv): no server secret, no
  // inherited Anthropic login.
  const env = engineEnv(process.env);
  if (key === CLAUDE_CODE_LOGIN) return env;
  // A full `claude auth login` of its own folder: Claude Code reads the login there, nothing in env.
  if (isLoginDirKey(key)) {
    env.CLAUDE_CONFIG_DIR = loginDirOf(key);
    return env;
  }
  env[isOAuth(key) ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY"] = key;
  return env;
}
// GRIFFIN_CLAUDE_BIN: a host-installed Claude Code instead of the SDK's bundled one (empty = bundled).
// Either one starts below the app (agent-priority.mjs, GRIFFIN_AGENT_NICE) when the wrapper can be made.
export const claudeExecutableOption = (env = process.env, { real = claudeBinary(env), wrap = lowPriorityExecutable } = {}) => {
  const bin = genv("CLAUDE_BIN", "", env);
  const wrapped = wrap(bin || real, { env });
  if (wrapped) return { pathToClaudeCodeExecutable: wrapped };
  return bin ? { pathToClaudeCodeExecutable: bin } : {};
};

const WINDOW_LABELS = { five_hour: "۵ ساعته", seven_day: "هفتگی", seven_day_opus: "هفتگی Opus", seven_day_sonnet: "هفتگی Sonnet" }; // i18n-ignore: label matched by accounting.mjs (web translates)
export function planWindows(windows) {
  return Object.entries(windows || {})
    .filter(([key, w]) => WINDOW_LABELS[key] && w && w.utilization != null)
    .map(([key, w]) => ({ label: WINDOW_LABELS[key], percentage: Math.round(Number(w.utilization) * 100), resetAt: w.resetsAt ? w.resetsAt * 1000 : null }));
}

// Where a Claude session compacts (config CLAUDE_COMPACT_WINDOW, tokens; 0 = only at 80% of the
// model's window). Every request re-reads the whole context, so its size is what a turn costs: with
// nothing set, the 5-5 models' 1M window ran owner chats at a median 400k (p90 700k) and one
// account's 5-hour plan window went in a morning (owner 2026-10-20, a colleague's account). A 200k cap
// compacted too often; the owner keeps the 1M window and compacts at about 600k (2026-10-20).
export const compactWindow = (env = process.env) => {
  const n = Number(genv("CLAUDE_COMPACT_WINDOW", "600000", env));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};
// With CLAUDE_CODE_AUTO_COMPACT_WINDOW set, Claude Code's getContextUsage answers that cap as the
// window (maxTokens = rawMaxTokens = 600k, read from its binary 2026-10-21), so the gauge showed
// 600k and the 80% rule fired at 480k. A reading at exactly the cap is the cap, not the model: put
// the model's window (CLAUDE_MODEL_WINDOW, default 1M) back. A smaller model (200k) is left as is.
export function withModelWindow(usage, env = process.env) {
  const cap = compactWindow(env);
  const raw = Number(usage?.rawMaxTokens || usage?.maxTokens);
  if (!usage || !(cap > 0) || raw !== cap) return usage;
  const model = Number(genv("CLAUDE_MODEL_WINDOW", "1000000", env));
  return Number.isFinite(model) && model > cap ? { ...usage, rawMaxTokens: model, maxTokens: model } : usage;
}
// CLAUDE_CODE_AUTO_COMPACT_WINDOW makes Claude Code compact inside a long turn too (it takes the
// smaller of this and the model's window); one already set on the host wins.
export function withCompactWindow(env, window = compactWindow()) {
  return window && !env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ? { ...env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(window) } : env;
}

// The folder a run reads its MCP servers from is its CLAUDE_CONFIG_DIR: copy the owner's list there first.
function withMcpSync(env, on) {
  if (on && env.CLAUDE_CONFIG_DIR) {
    try {
      syncMcpServers({ to: env.CLAUDE_CONFIG_DIR });
    } catch (error) {
      console.error(`[claude] MCP server list not synced: ${error.message}`);
    }
  }
  return env;
}

// The env of a run: the account's Anthropic login, or (endpoint account) the vendor's endpoint and key.
// GIT_AUTHOR_*/GIT_COMMITTER_* beat any user.name/email config, `git -c` included.
export const gitAuthorEnv = (author) =>
  author?.email ? { GIT_AUTHOR_NAME: author.name || author.email, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name || author.email, GIT_COMMITTER_EMAIL: author.email } : {};
// windowOf (index.mjs): the account's window for the model; on an endpoint it beats the preset's.
const runEnv = (apiKey, endpoint, modelId, windowOf = null) => (endpoint ? endpointEnv(endpoint, apiKey, modelId, process.env, windowOf?.(modelId)) : withCompactWindow(claudeAuthEnv(apiKey)));
// Resolved per send (not at boot) so a change in Settings takes effect on the next message.
const claudeSafetyFlags = () => claudeSafety(genv);

// How a GLM (Z.ai) failure is told to the owner, one line each ahead of Z.ai's own body.
// i18n-dynamic-start
const ZAI_TEXT = {
  expired: "اشتراک GLM Coding Plan (Z.ai) تمام شده و تا تمدید در z.ai/subscribe کار نمی‌کند", // 1309/1314
  model: "این مدل در پلن GLM Coding Plan نیست یا نامش نامعتبر است؛ یکی از GLM-5.4 / GLM-5.3 / GLM-5.3-Flash را انتخاب کنید", // 1211/1311
  restricted: "Z.ai مصرف این حساب را طبق سیاست استفادهٔ منصفانه موقتاً محدود کرده", // 1313
  key: "این کلید Z.ai برای پلن Coding ساخته نشده؛ کلید همان پلن را از z.ai/manage-apikey بگیرید و در تنظیمات ← موتورها بگذارید", // 1315
  auth: "کلید GLM (Z.ai) پذیرفته نشد؛ کلید را در تنظیمات ← موتورها دوباره بگذارید یا با «ورود با Z.ai» جلسه را تازه کنید", // 1000–1005
  blocked: "Z.ai این درخواست را به‌خاطر محتوای حساس رد کرد؛ عبارت یا فایل را تغییر دهید", // 1301
};
// i18n-dynamic-end
// A busy answer (1302/1305/5xx) or a wrong model pin rests the account for two minutes, not an hour:
// the turn goes to the next engine, and the next message is back on GLM (engine_unavailable would
// otherwise bench a whole plan for an hour on a passing blip).
const ZAI_REST_MS = 2 * 60_000;

// What a failed result says to the runner: plan_limit / engine_unavailable (plan-fallback.mjs), else
// a gone session. An endpoint account's spent plan (Z.ai 1308/1310/1316-1321) is a plan limit like
// Claude's, with the reset time Z.ai writes in the text.
function resultError(message, limit, endpoint) {
  if (endpoint?.id === "zai") {
    const kind = zaiError(message);
    const raw = maskText(String(message)).slice(0, 2_000);
    // An expired plan is no window to wait for: the message carries it into isCreditError, so the
    // engine rests out of routing (credit) until a renewal or a passing test.
    if (kind === "expired") return { message: `${tr(ZAI_TEXT.expired)} (${raw})`, code: "plan_limit", autoFallback: true, resetsAt: resetFromText(message) };
    if (kind === "blocked") return { message: `${tr(ZAI_TEXT.blocked)} (${raw})` };
    if (kind === "key") return { message: `${tr(ZAI_TEXT.key)} (${raw})`, code: AUTH_FAILED_CODE };
    // 1000–1005 is a refused key too, read from the body's code — not left to the English wording
    // matching AUTH_RESULT later (a 1003 «Invalid token» matches none of those patterns).
    if (kind === "auth") return { message: `${tr(ZAI_TEXT.auth)} (${raw})`, code: AUTH_FAILED_CODE };
    if (kind === "model") return { message: `${tr(ZAI_TEXT.model)} (${raw})`, code: ENGINE_UNAVAILABLE, autoFallback: true, resetsAt: Date.now() + ZAI_REST_MS };
    if (kind === "busy") return { message, code: ENGINE_UNAVAILABLE, autoFallback: true, resetsAt: Date.now() + ZAI_REST_MS };
    if (kind === "restricted") return { message: tr("{why}؛ کار به موتور بعدی می‌رود ({raw})", { why: tr(ZAI_TEXT.restricted), raw }), code: "plan_limit", autoFallback: true, resetsAt: resetFromText(message) };
    if (kind === "plan_limit" || isEndpointPlanLimit(message)) return { message, code: "plan_limit", autoFallback: true, resetsAt: resetFromText(message) };
  } else if (endpoint && isEndpointPlanLimit(message)) {
    return { message, code: "plan_limit", autoFallback: true, resetsAt: resetFromText(message) };
  }
  const code = claudeLimitCode(message, limit);
  return code ? { message, code, autoFallback: autoMovesOn(message, limit), resetsAt: limit?.resetsAt ? limit.resetsAt * 1000 : resetFromText(message) } : sessionGone(message);
}

// A login or key the endpoint refused, as Claude Code words it in a `result` (an
// expired OAuth login came back as subtype "success" + is_error true + zero tokens).
// Z.ai words a refused key «Authentication Failed» / «Authentication parameter not received in
// Header» / «Authentication Token expired» / «Need Two-Factor Authentication» (1000-1005), and the
// body may arrive without its 401 status: the words count as much as the status.
const AUTH_RESULT = /failed to authenticate|authentication (?:failed|parameter|token|required)|unable to authenticate|need two-factor|api key is limited to|oauth|\b401\b|invalid api key|not logged in/i;
// The account's organization closed Claude Code to its subscription (owner 2026-11-14: «Your
// organization has disabled Claude subscription access for Claude Code» stopped every chat on
// claude-2 and its titles, and nothing moved). No waiting brings it back on its own: like a refused
// login it leaves routing (30 minutes, or until a test passes) and the turn goes to the next account.
export const ACCESS_DISABLED = /organization has disabled|disabled claude subscription access|subscription access (?:is |has been )?disabled|your account has been disabled|account can(?:'|’|no)t receive replies from claude|verification portal/i;
const HELD_FOR_VERIFICATION = /verification portal|receive replies from claude/i;
// Two Claude Code processes renewing one account's expired token at the same moment: the loser says
// so and stops (a colleague's 30-minute job, 2026-10-28 06:00Z; the token was renewed by 06:05). Not a
// refused login — the runner tries the same turn once more after a short wait.
export const OAUTH_REFRESH_BUSY = /refreshing it or exited mid-refresh/i;
export const OAUTH_REFRESH_BUSY_CODE = "oauth_refresh_busy";
// A refused login or key: the runner takes the account out of routing and tries the turn once elsewhere.
export const AUTH_FAILED_CODE = "auth_failed";
// i18n-dynamic-start
export const NO_ANSWER = "موتور جواب خالی برگرداند";
// i18n-dynamic-end
export const NO_ANSWER_CODE = "no_answer";

// «Prompt is too long»: the session no longer fits the model's window. Claude Code compacts on its
// own only between the turns it runs; a resumed session that already overflows is refused at its
// first request and nothing compacts it (a chat at ~880k tokens died with it and only a
// hand-typed /compact recovered it). So the send itself compacts — before, when the last
// reading (getContextUsage) is near the window, and after, when the engine refuses the turn.
// Claude says «Prompt is too long»; Z.ai's own code 1261 answers «Prompt too long» — both compact.
export const PROMPT_TOO_LONG = /prompt (?:is )?too long/i;
// `ratio` of the model's window or `window` (compactWindow) tokens, whichever comes first: a 1M
// model compacts at 600k, a 200k one still at 160k.
export function contextPressure(usage, ratio, window = 0) {
  const total = Number(usage?.totalTokens);
  const raw = Number(usage?.rawMaxTokens || usage?.maxTokens);
  if (!(ratio > 0 && total > 0 && raw > 0)) return false;
  return total / raw >= ratio || (window > 0 && total >= window);
}
// The last reading measured against the model this turn runs on: a chat moved to a smaller window
// (Opus 1M → Haiku 200k, GLM 1M → DeepSeek 128k) compacts before the turn instead of overflowing it.
export function onModelWindow(usage, model, windowOfModel) {
  const raw = Number(usage?.rawMaxTokens || usage?.maxTokens);
  const bare = String(model || "").toLowerCase().replace(/\[1m\]$/, "");
  if (!usage?.model || !bare || bare === "auto" || String(usage.model).toLowerCase().includes(bare)) return usage;
  const next = Number(windowOfModel(model));
  return next > 0 && next < raw ? { ...usage, rawMaxTokens: next, maxTokens: next } : usage;
}
// Updates that are bookkeeping, never something the turn showed the owner.
// A compaction starting (summary-started) or a thinking block closing is no answer either: a turn
// with only those and zero output tokens is the empty answer it is (audit 2026-12).
const NOT_OUTPUT = new Set(["turn-ended", "request-usage", "checkpoint", "fast-mode", "api-retry", "rate-limit", "summary-started", "thinking-completed"]);
export const isOutput = (update) => !NOT_OUTPUT.has(update?.type);

// How a turn's `result` ended (resultOutcome): null = an answer, else the runner's error.
// is_error wins over subtype. `produced`: the turn showed something (text, a tool call). A success
// with nothing at all — no text, no tool, no output token — is never a silent finished run.
export function resultFailure(msg, { produced = false, limit = null, endpoint = null } = {}) {
  if (msg.subtype === "success" && !msg.is_error) {
    const silent = !produced && !msg.local_command && !String(msg.result || "").trim() && msg.usage != null && !(Number(msg.usage.output_tokens) > 0);
    return silent ? { message: tr(NO_ANSWER), code: NO_ANSWER_CODE } : null;
  }
  const raw = msg.result || msg.errors?.join?.("; ") || msg.subtype || "claude run failed";
  const error = resultError(raw, limit, endpoint);
  if (error.code || !(AUTH_RESULT.test(raw) || ACCESS_DISABLED.test(raw))) return error;
  if (OAUTH_REFRESH_BUSY.test(raw)) return { message: tr("توکن ورود Claude همان لحظه در حال تمدید بود ({raw})", { raw: maskText(String(raw)).slice(0, 300) }), code: OAUTH_REFRESH_BUSY_CODE };
  if (!endpoint && HELD_FOR_VERIFICATION.test(raw)) return { ...error, code: AUTH_FAILED_CODE, message: tr("Anthropic این حساب Claude را تا تأیید هویت متوقف کرده است؛ صاحب حساب باید از لینک Verification Portal در همین خطا هویتش را تأیید کند. اگر حساب Claude دیگری روشن باشد، کار به آن رفت ({raw})", { raw: maskText(String(raw)).slice(0, 2_000) }) };
  if (!endpoint && ACCESS_DISABLED.test(raw)) return { ...error, code: AUTH_FAILED_CODE, message: tr("سازمانِ این حساب Claude دسترسی Claude Code را بسته است؛ کار به حساب بعدی رفت. مدیر سازمان باید دوباره بازش کند ({raw})", { raw: maskText(String(raw)).slice(0, 2_000) }) };
  const who = endpoint ? tr("کلید {label} پذیرفته نشد", { label: endpoint.label }) : tr("ورود یا کلید Claude پذیرفته نشد");
  return { ...error, code: AUTH_FAILED_CODE, message: tr("{who}؛ در تنظیمات ← موتورها دوباره وارد شوید یا کلید تازه بگذارید ({raw})", { who, raw: maskText(String(raw)).slice(0, 2_000) }) };
}

// Why Griffin's own tools are not usable in this session, or null. `connected` alone is not enough:
// a server whose tools/list failed is connected with no tools.
export function mcpInitProblem(msg) {
  if (!Array.isArray(msg?.mcp_servers)) return "missing";
  const server = msg.mcp_servers.find((entry) => entry?.name === mcpName());
  if (!server) return "missing";
  if (server.status !== "connected") return String(server.status || "unknown");
  if (Array.isArray(msg.tools) && !msg.tools.some((name) => String(name).startsWith(`mcp__${mcpName()}__`))) return "connected, no tools";
  return null;
}

// The init message is a snapshot: on the host (ssh) Claude Code may say it before Griffin's
// in-process server has finished joining, and a kept process says it again for later turns. A
// problem in it is only final once Claude Code's own live status agrees (chats stopped with «MCP: missing» while a retry a few
// seconds later had every tool).
export async function confirmMcpProblem(q, problem, { waitMs = 8_000, stepMs = 500 } = {}) {
  if (!problem || typeof q?.mcpServerStatus !== "function") return problem;
  const until = Date.now() + waitMs;
  let last = problem;
  for (;;) {
    try {
      const servers = await Promise.race([q.mcpServerStatus(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), stepMs * 4).unref?.())]);
      const server = Array.isArray(servers) ? servers.find((entry) => entry?.name === mcpName()) : null;
      if (server?.status === "connected") return null;
      last = server ? String(server.status || "unknown") : "missing";
      if (server && server.status !== "pending") return last;
    } catch {
      /* keep the init's verdict unless the live status answers */
    }
    if (Date.now() >= until) return last;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

const mcpNames = (msg) => (Array.isArray(msg?.mcp_servers) ? msg.mcp_servers.map((s) => `${s?.name}:${s?.status}`).join(",") : "none");

// What a probe turn says about the account: out of credit, at a plan limit (with its reset), or
// usable. A window at 100٪ is a limit even when the tiny turn itself still got through.
export function probeOutcome({ failure = null, closed = null, windows = null, now = Date.now() }) {
  const detail = failure ? maskText(failure).slice(0, 300) : undefined;
  if (failure && isCreditError(failure)) return { ok: false, state: "credit", detail };
  const full = Object.values(windows || {}).filter((w) => w && Number(w.utilization) >= 1 && Number(w.resetsAt) * 1000 > now);
  const until = closed?.resetsAt ? closed.resetsAt * 1000 : full.length ? Math.min(...full.map((w) => w.resetsAt * 1000)) : null;
  if (closed || (failure && isClaudePlanLimit(failure)) || full.length) return { ok: false, state: "limited", until: until || resetFromText(failure) || null, detail };
  if (failure) return { ok: false, detail };
  return { ok: true };
}

// queryImpl: the SDK's query (a test passes a fake Claude Code process). endpoint
// (claude-endpoint.mjs): run Claude Code against another vendor's Anthropic-compatible endpoint
// with apiKey as that vendor's key; null = Claude itself.
// statusImpl(env): `claude auth status --json` output (a test passes a fake).
const cliStatus = (env, timeoutMs = 15_000) =>
  new Promise((resolve) => {
    const bin = claudeBinary();
    if (!bin) return resolve(null);
    execFile(bin, ["auth", "status", "--json"], { env, timeout: timeoutMs, maxBuffer: 65_536 }, (error, stdout) => resolve(error ? null : stdout));
  });

export function createClaudeProvider({ apiKey, defaultModel = "sonnet", queryImpl = query, endpoint = null, fetchImpl = fetch, statusImpl = cliStatus, egress = null, windowOf = null } = {}) {
  // Last plan windows this account's runs saw (one subscription per account).
  const lastLimits = { windows: null, at: null };
  const zai = Boolean(endpoint && /\bz\.ai\b/.test(endpoint.baseUrl));
  // Claude Code's model list and the login's identity change rarely: asked once an hour / ten minutes.
  const live = { models: null, modelsAt: 0, modelsAsk: null, account: undefined, accountAt: 0 };
  const signedIn = () => Boolean(apiKey) && (isOAuth(apiKey) || apiKey === CLAUDE_CODE_LOGIN || isLoginDirKey(apiKey));
  // An alias runs what this login's own CLI says it runs, once its model list is in (listModels).
  const resolveFor = (id) => cliAliases(live.models)[String(id || "").toLowerCase()] || resolveModel(id);
  // A throwaway Claude Code process that is never sent a prompt (like planUsage): no model call.
  async function cliModels(timeoutMs) {
    const abort = new AbortController();
    try {
      await loginGate(apiKey);
      const q = queryImpl({
        prompt: (async function* () {
          await new Promise((resolve) => abort.signal.addEventListener("abort", resolve));
        })(),
        options: { abortController: abort, env: claudeAuthEnv(apiKey), tools: [], settingSources: [], strictMcpConfig: true, persistSession: false, ...claudeExecutableOption() },
      });
      if (typeof q?.supportedModels !== "function") return null;
      return await Promise.race([q.supportedModels(), new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs).unref?.())]);
    } catch {
      return null;
    } finally {
      abort.abort();
    }
  }
  return {
    id: PROVIDER_CLAUDE,
    defaultModel: endpoint ? endpointModel(endpoint, defaultModel) : defaultModel,
    endpoint,
    // Where Griffin compacts a session on a window of this size (makeAgent: CLAUDE_COMPACT_AT of the window,
    // or compactWindow tokens off an endpoint, whichever is first); null when switched off.
    compactAt(window) {
      const ratio = Number(genv("CLAUDE_COMPACT_AT", "0.8"));
      if (!(ratio > 0) || !(window > 0)) return null;
      const cap = endpoint ? 0 : compactWindow();
      return Math.min(Math.floor(window * ratio), cap > 0 ? cap : Infinity);
    },
    // The folder of this account's full Claude Code login (claude-resets.mjs); none for a setup-token or key.
    loginDir: () => (endpoint ? null : isLoginDirKey(apiKey) ? loginDirOf(apiKey) : apiKey === CLAUDE_CODE_LOGIN ? mainConfigDir() : null),
    async listModels({ waitMs = 6_000, fresh = false } = {}) {
      if (endpoint) return endpoint.models.map(({ id, name, defaultEffort, efforts, contextWindow }) => ({ id, name, provider: PROVIDER_CLAUDE, ...(efforts?.length ? { efforts } : {}), ...(defaultEffort ? { defaultEffort } : {}), ...(contextWindow ? { contextWindow } : {}) }));
      const base = claudeModelList();
      const withProvider = (list) => list.map((m) => ({ ...m, provider: PROVIDER_CLAUDE }));
      // A subscription login's menu depends on its plan; an API key keeps the built-in aliases.
      if (!signedIn()) return withProvider(base);
      if (fresh || !live.models || Date.now() - live.modelsAt > 60 * 60_000) {
        // One ask at a time; a slow CLI does not hold the menu: it shows the aliases and the next open has the rest.
        live.modelsAsk ??= cliModels(20_000).then((list) => {
          if (Array.isArray(list) && list.length) {
            live.models = list;
            live.modelsAt = Date.now();
          }
          live.modelsAsk = null;
        });
        await Promise.race([live.modelsAsk, new Promise((resolve) => setTimeout(resolve, waitMs).unref?.())]);
      }
      return withProvider(live.models ? withCliModels(base, live.models) : base);
    },
    // Who this account is signed in as ({ email, name, plan, method }), or null (an API key, an
    // endpoint, nothing signed in, or the CLI not answering).
    async account() {
      if (endpoint || !signedIn()) return null;
      if (live.account !== undefined && Date.now() - live.accountAt < 10 * 60_000) return live.account;
      const found = accountFromStatus(await statusImpl(claudeAuthEnv(apiKey)));
      live.account = found;
      live.accountAt = Date.now();
      return found;
    },
    async health() {
      if (!apiKey) return { ok: false, error: endpoint ? `no ${endpoint.label} key` : "no anthropic api key" };
      if (endpoint) {
        // Z.ai: its quota page answers with the key (401 = refused). Another endpoint: the first run tells.
        if (!zai) return { ok: true, status: 0, ms: 0 };
        const started = Date.now();
        try {
          const q = await zaiQuota(endpoint.baseUrl, apiKey, fetchImpl);
          return { ok: q.ok, status: q.status, ...(q.ok ? {} : { error: `http_${q.status}` }), ms: Date.now() - started };
        } catch (error) {
          return { ok: false, error: error?.name === "TimeoutError" ? "timeout" : String(error?.cause?.code || error?.message), ms: Date.now() - started };
        }
      }
      // Claude Code's own login: nothing for Griffin to ping with; the first run shows whether it works.
      if (apiKey === CLAUDE_CODE_LOGIN) return { ok: true, status: 0, ms: 0, login: "claude-code" };
      // A folder login: nothing to ping with; `claude auth status` says whether the login still stands
      // (a missing or refused login answers 401 like a rejected token, so nothing routes to it).
      if (isLoginDirKey(apiKey)) {
        const asked = Date.now();
        const found = accountFromStatus(await statusImpl(claudeAuthEnv(apiKey)));
        return found ? { ok: true, status: 200, ms: Date.now() - asked, login: "claude-login" } : { ok: false, status: 401, error: tr("ورود این حساب معتبر نیست"), ms: Date.now() - asked };
      }
      const started = Date.now();
      try {
        const response = await fetch("https://api.anthropic.com/v1/models", {
          method: "GET",
          headers: {
            ...(isOAuth(apiKey)
              ? { authorization: `Bearer ${apiKey}`, "anthropic-beta": "oauth-2025-04-20" }
              : { "x-api-key": apiKey }),
            "anthropic-version": "2023-06-01",
          },
          signal: AbortSignal.timeout(8_000),
        });
        // 401 is a rejected key (a valid setup-token answers 200 here); 429 is a
        // working key that is busy.
        return {
          ok: response.ok || response.status === 429,
          status: response.status,
          ...(response.status === 401 ? { error: tr("کلید رد شد (401)") } : {}),
          ms: Date.now() - started,
        };
      } catch (error) {
        return {
          ok: false,
          error: error?.name === "TimeoutError" ? "timeout" : String(error?.cause?.code || error?.message),
          ms: Date.now() - started,
        };
      }
    },
    // A real, tiny turn (Haiku, no tools) the way every run goes: the only way to see a spent plan or
    // a spent credit — /v1/models answers 200 either way (every engine said «ready»
    // while its limit was hit). -> { ok, state?: "limited"|"credit", until?, detail? }
    async probe({ timeoutMs = 45_000, optIn = false } = {}) {
      if (endpoint || !apiKey) return null;
      if (!optIn && !claudeSafetyFlags().healthProbe) return null;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      timer.unref?.();
      let closed = null;
      let failure = null;
      try {
        await loginGate(apiKey);
        for await (const msg of queryImpl({
          prompt: "Reply with: ok",
          options: { abortController: abort, model: resolveModel("haiku"), maxTurns: 1, tools: [], allowedTools: [], settingSources: [], strictMcpConfig: true, persistSession: false, systemPrompt: "Reply with: ok", env: hardenedEnv(accountEgressEnv(claudeAuthEnv(apiKey), egress), claudeSafetyFlags()), ...claudeExecutableOption() },
        })) {
          const info = msg?.type === "rate_limit_event" ? msg.rate_limit_info : null;
          if (info?.unifiedWindows) Object.assign(lastLimits, { windows: info.unifiedWindows, at: new Date().toISOString() });
          if (limitClosed(info)) closed = info;
          if (msg?.type === "result" && (msg.subtype !== "success" || msg.is_error)) failure = String(msg.result || msg.errors?.join?.("; ") || msg.subtype || "failed");
        }
      } catch (error) {
        failure = abort.signal.aborted ? "timeout" : String(error?.message || error);
      } finally {
        clearTimeout(timer);
      }
      return probeOutcome({ failure, closed, windows: lastLimits.windows });
    },
    // The plan windows this account's last run reported, as they came (routing reads them: account-balance.mjs).
    lastWindows: () => lastLimits.windows,
    // When they were reported (ms), so a newer plan reading (account-load.mjs) can win over them.
    lastWindowsAt: () => (lastLimits.at ? Date.parse(lastLimits.at) : 0),
    // Pro plan windows. A setup-token has no profile scope, so /usage returns no rate_limits;
    // every run's rate_limit_event carries them instead (unifiedWindows, utilization 0-1).
    async usage() {
      if (endpoint) {
        if (!apiKey) return null;
        // Synthetic's endpoint answers no Z.ai quota: its weekly plan comes from /v2/quotas. Without
        // this the panel (and routing's view) said «no windows» for a Synthetic account (2026-12-01).
        const read = endpoint.id === "synthetic" ? (key, impl) => syntheticQuota(key, { fetchImpl: impl }) : (key, impl) => zaiQuota(endpoint.baseUrl, key, impl);
        if (endpoint.id !== "synthetic" && !zai) return null;
        try {
          const q = await read(apiKey, fetchImpl);
          return q.ok ? { provider: PROVIDER_CLAUDE, windows: q.windows } : { error: `http ${q.status}` };
        } catch (error) {
          return { error: error?.name === "TimeoutError" ? "timeout" : String(error?.message || error) };
        }
      }
      // A Claude Code login (host install) is a subscription too: its runs carry the same windows.
      if (!apiKey || !(isOAuth(apiKey) || apiKey === CLAUDE_CODE_LOGIN || isLoginDirKey(apiKey))) return null;
      return { provider: PROVIDER_CLAUDE, windows: planWindows(lastLimits.windows), seenAt: lastLimits.at };
    },
    // Exact plan limits (the data behind `/usage`, plan-usage.mjs), asked of a throwaway Claude Code
    // process that is never sent a prompt: no model call, no tokens.
    // A login without the profile scope (setup-token) answers no rate_limits: the windows this
    // account's last run reported stand in. Endpoint accounts have no Claude plan.
    async planUsage({ timeoutMs = 20_000 } = {}) {
      if (endpoint || !apiKey) return null;
      const fallback = () => fromRunWindows(lastLimits.windows, lastLimits.at);
      const abort = new AbortController();
      let q = null;
      try {
        await loginGate(apiKey);
        q = queryImpl({
          prompt: (async function* () {
            await new Promise((resolve) => abort.signal.addEventListener("abort", resolve));
          })(),
          // Through the account's own exit and with telemetry off, like its runs (it went out bare before).
          options: { abortController: abort, env: hardenedEnv(accountEgressEnv(claudeAuthEnv(apiKey), egress), claudeSafetyFlags()), tools: [], settingSources: [], strictMcpConfig: true, persistSession: false, ...claudeExecutableOption() },
        });
        if (typeof q?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET !== "function") return fallback();
        const raw = await Promise.race([
          q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs).unref?.()),
        ]);
        if (raw?.rate_limits && raw.rate_limits_available !== false) return raw;
        const seen = fallback();
        return seen ? { ...seen, subscription_type: raw?.subscription_type ?? null } : raw;
      } catch (error) {
        const seen = fallback();
        if (seen) return seen;
        throw error;
      } finally {
        abort.abort();
      }
    },
    create(options) {
      return makeAgent(null, options, { apiKey, defaultModel, lastLimits, queryImpl, endpoint, egress, windowOf, resolve: resolveFor });
    },
    resume(sessionId, options) {
      return makeAgent(sessionId, options, { apiKey, defaultModel, lastLimits, queryImpl, endpoint, egress, windowOf, resolve: resolveFor });
    },
    // A copy of a conversation up to one entry (SDK forkSession), written next to the source in
    // Claude Code's projects folder, so the fork must run in the same folder. Returns the new id.
    async forkSession(sessionId, { upToMessageId = null } = {}) {
      const result = await sdkForkSession(sessionId, upToMessageId ? { upToMessageId } : {});
      if (!result?.sessionId) throw new Error("fork returned no session");
      return result.sessionId;
    },
    // Files back to their state before the owner message with this id (Query.rewindFiles; only what
    // the file-editing tools changed). A short process resumes the session in its folder, rewinds and
    // exits; nothing is sent. Once more after 3 s when the last turn's process still holds the session.
    // dryRun: only what would change ({ canRewind, filesChanged, insertions, deletions }).
    async rewindFiles(sessionId, userMessageId, { cwd, dryRun = false, timeoutMs = 30_000 } = {}) {
      for (let tries = 0; ; tries += 1) {
        const abort = new AbortController();
        await loginGate(apiKey);
        const q = queryImpl({
          prompt: (async function* () {
            await new Promise((resolve) => abort.signal.addEventListener("abort", resolve));
          })(),
          options: { abortController: abort, cwd, resume: sessionId, enableFileCheckpointing: true, settingSources: [], env: runEnv(apiKey, endpoint, endpoint ? endpointModel(endpoint, defaultModel) : null), ...claudeExecutableOption() },
        });
        try {
          // A real rewind leaves filesChanged empty (a created file was removed, count
          // 0); the dry run in the same process names the files.
          const rewind = async () => {
            const preview = await q.rewindFiles(userMessageId, { dryRun: true });
            if (!preview?.canRewind || dryRun) return preview;
            const done = await q.rewindFiles(userMessageId);
            return done?.canRewind && !done.filesChanged?.length ? { ...done, filesChanged: preview.filesChanged || [] } : done;
          };
          return await Promise.race([
            rewind(),
            new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs).unref?.()),
          ]);
        } catch (error) {
          if (tries || !/already in use/i.test(String(error?.message || error))) throw error;
          await new Promise((resolve) => setTimeout(resolve, 3_000));
        } finally {
          abort.abort();
        }
      }
    },
  };
}

// Plan approval (config PLAN_APPROVAL): in plan mode Claude Code's
// ExitPlanMode is the owner's call, like the desktop app's "approve plan" dialog. It goes to the
// ask_owner card (and Telegram) and only an explicit approval lets it through. ask(args) is
// asks.plan(chatId, …) and resolves with { answered, answer, selected }.
export const PLAN_APPROVE = "Approve plan";
export const PLAN_KEEP = "Keep planning";
// Claude Code writes the plan to a file (settings.plansDirectory) and puts its text into
// ExitPlanMode's input (plan, planFilePath). The folder is inside the chat's own folder, the only
// place the file guard lets it write. An approved plan's file is removed so it never lands in a
// commit of the chat's worktree; a plan still being worked on stays.
export const PLANS_DIR = ".griffin-plans";
function removePlanFile(input, cwd) {
  if (!cwd || typeof input?.planFilePath !== "string") return;
  const dir = path.resolve(cwd, PLANS_DIR);
  const file = path.resolve(cwd, input.planFilePath);
  if (path.dirname(file) !== dir || !file.endsWith(".md")) return;
  try {
    fs.rmSync(file, { force: true });
    if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
  } catch {
    /* best effort */
  }
}

export async function planDecision(input, ask, { emit = async () => {}, toolUseID = null, cwd = null } = {}) {
  const plan = typeof input?.plan === "string" ? input.plan : ""; // never cut: the owner approves the whole plan
  // Never a blind approval: with no plan to show, the owner is not asked.
  if (!plan.trim()) return { behavior: "deny", message: "There is no plan to approve: write the plan to the plan file first, then call ExitPlanMode again." };
  const args = {
    question: `Approve this plan?\n\n${plan}`,
    options: [
      { label: PLAN_APPROVE, description: "leave plan mode and carry it out" },
      { label: PLAN_KEEP, description: "stay in plan mode and refine it" },
    ],
    multiSelect: false,
  };
  // `<native callId>:ask:plan` — the web hides the raw ExitPlanMode twin behind this card (Work.jsx).
  const callId = `${toolUseID || randomUUID()}:ask:plan`;
  await emit({ type: "tool-call-started", callId, toolCall: mcpToolCall(ASK_TOOL, args) });
  let answer = { answered: false, reason: "no answer" };
  try {
    answer = (await ask(args)) || answer;
  } catch {
    // no answer: the plan stays unapproved
  }
  await emit({ type: "tool-call-completed", callId, toolCall: { ...mcpToolCall(ASK_TOOL, args), result: answer } });
  const approved = Boolean(answer?.answered) && (answer.selected?.includes(PLAN_APPROVE) || answer.answer === PLAN_APPROVE || isPlanApprovalText(answer.answer));
  // Approved: straight to agent mode (bypassPermissions), the mode an agent-mode chat runs in, so
  // nothing is allowed afterwards that an agent-mode turn would not allow.
  if (approved) removePlanFile(input, cwd);
  if (approved) return { behavior: "allow", updatedInput: input, updatedPermissions: [{ type: "setMode", mode: "bypassPermissions", destination: "session" }] };
  const note = answer?.answered && answer.answer && answer.answer !== PLAN_KEEP ? ` Owner's note: ${answer.answer}` : "";
  return { behavior: "deny", message: `The owner did not approve the plan; keep planning.${note}` };
}

// drv (providers/qoder.mjs): another agent SDK of the same shape (Qoder) reuses this machinery.
// Every field defaults to the Claude behaviour, so a Claude run is unchanged.
// Which account a Claude session was opened on (this process's memory: a restart forgets it, and
// a session nobody claimed resumes as before). A session of account A is never resumed under
// account B (`--resume` with another account's session id is a cross-account fingerprint, and in
// isolated config dirs the session is not even there): the send fails as agent_not_found without
// starting Claude Code, and the runner starts a fresh session seeded with the chat (audit 2026-12).
const sessionOwners = new Map();
const MAX_SESSION_OWNERS = 20_000;
export function sessionAccount({ apiKey = null, endpoint = null } = {}) {
  if (endpoint) return `endpoint:${endpoint.label || endpoint.baseUrl || ""}`;
  if (!apiKey) return null;
  return createHash("sha256").update(String(apiKey)).digest("hex").slice(0, 24);
}
export function claimSession(id, account) {
  if (!id || !account) return;
  if (sessionOwners.get(id) === account) return;
  sessionOwners.delete(id);
  sessionOwners.set(id, account);
  if (sessionOwners.size > MAX_SESSION_OWNERS) sessionOwners.delete(sessionOwners.keys().next().value);
}
export function foreignSession(id, account) {
  if (!id || !account) return false;
  const owner = sessionOwners.get(id);
  return Boolean(owner) && owner !== account;
}
// i18n-dynamic-start
export const FOREIGN_SESSION = "گفتگوی Claude این چت روی حساب دیگری باز شده بود؛ روی این حساب گفتگوی تازه با همان تاریخچه شروع می‌شود";
// i18n-dynamic-end

export function makeAgent(sessionId, options, { apiKey, defaultModel, lastLimits = {}, queryImpl = query, endpoint = null, egress = null, drv = null, windowOf = null, resolve = resolveModel, account = drv ? null : sessionAccount({ apiKey, endpoint }) }) {
  // Stable id from the start so runner can persist agent_id before the first stream frame.
  let currentSessionId = sessionId || randomUUID();
  let started = Boolean(sessionId);
  // Opened on another account: nothing of it is resumed here (sessionOwners above).
  const foreign = foreignSession(sessionId, account);
  // A session resumed by a new agent object (after a server restart, or once the runner dropped its
  // cached agent): its first turn may come back empty — success, zero output tokens, in seconds (108
  // runs, every one the first turn after a restart, audit 2026-12). That turn is sent once more on the
  // same session before anyone sees an error.
  let coldResume = Boolean(sessionId) && !foreign;
  // A fresh session for a chat that already talked (its session was lost: busy/gone, rewind, an
  // engine move) gets the conversation so far with its first message. Without it Claude started
  // blank and told the owner «no work reached me» mid-task.
  let seed = sessionId ? "" : seedText(options.seedMessages);
  // The Claude Code process of the previous send. The runner calls the turn done at its «result», but
  // the process lives on (the next-message suggestion comes after it); a queued turn started then got
  // «Session ID … is already in use» (each within a second of the turn before).
  let last = null; // { closed: Promise, done, abort, resultAt }
  // The session's context window as Claude Code itself counts it (getContextUsage, the data behind
  // `/context`), read at each turn's result while the process is still up — never a process of its own.
  let lastContext = null;
  // Config PLAN_APPROVAL (options.planApproval: { ask, onApproved }, index.mjs; absent = no permission
  // handler at all, as before). The mode of the turn in flight and where its timeline goes, read by
  // the handler: an approval moves this session to agent mode at once.
  let liveMode = "agent";
  let emitNow = async () => {};
  const planGate = options.planApproval
    ? async (toolName, toolInput, ctx = {}) => {
        if (liveMode === "plan") {
          if (toolName === "ExitPlanMode") {
            // The same text as a draft tracker beside the chat (chat-plan.mjs draftFromMarkdown); best effort.
            try {
              if (typeof toolInput?.plan === "string" && toolInput.plan.trim()) options.planApproval.onPlan?.(toolInput.plan);
            } catch {
              /* the card below is what he approves */
            }
            const decision = await planDecision(toolInput, options.planApproval.ask, { emit: emitNow, toolUseID: ctx.toolUseID || null, cwd: options.cwd || null });
            if (decision.behavior === "allow") {
              liveMode = "agent";
              // The kept process is in agent mode now: the next send must not switch it again.
              if (proc?.settings) proc.settings = { ...proc.settings, mode: "agent" };
              try {
                await options.planApproval.onApproved?.();
              } catch {
                /* the chat record is best effort; the session already left plan mode */
              }
            }
            return decision;
          }
          // Asking the owner is not a change: Griffin's own question card stays open while planning.
          if (toolName === `mcp__${mcpName()}__${ASK_TOOL}`) return { behavior: "allow", updatedInput: toolInput };
          return { behavior: "deny", message: "Plan mode: make no changes. Present the plan with ExitPlanMode for the owner to approve." };
        }
        // Every other mode keeps main's yes/no card for what still asks (in agent mode: a safety check,
        // an ask rule, a hook's ask); main gives the owner's chats askOwnerTool always.
        if (options.approve) return askOwnerTool(options.approve)(toolName, toolInput, ctx);
        // No owner to ask (a chain nobody started from the web): refused.
        return { behavior: "deny", message: "This needs the owner's own approval and cannot run from here." };
      }
    : null;

  // ---- Config CLAUDE_BACKGROUND_TASKS (options.backgroundTasks; off = everything below is unused) ----
  // The kept Claude Code process: { q, input, abort, me, closeMe, tasks, route, waiting, cliTurn, … }.
  // A one-shot run's process ends at its result and takes its background shells with it; this one is
  // fed by a held-open streaming input, so it stays while a background task runs, and the next send
  // is pushed into it instead of starting another process on the same session.
  let proc = null;
  let backgroundListener = null;
  const IDLE_CLOSE_MS = options.idleCloseMs ?? 3_000; // tasks done, nothing running: close the input
  const CLI_TURN_QUIET_MS = options.cliTurnQuietMs ?? 15_000; // a turn of Claude's own that went silent
  const tellBackground = (event) => bestEffort(() => backgroundListener?.(event));
  const taskList = (p) => [...(p?.tasks.values() || [])].map((task) => ({ ...task }));
  // Wake-ups the session holds (ScheduleWakeup, CronCreate, /loop), as its Stop hook said at the end
  // of the last turn. They live in the Claude Code process: closing it as idle killed every one —
  // 2026-10-19 a «check CI in 4 minutes» wake-up never fired and the owner had to ask. The process
  // is kept for them, at most WAKEUP_KEEP_MS after the chat was last used.
  let sessionCrons = [];
  let lastUsedAt = Date.now();
  const WAKEUP_KEEP_MS = options.wakeupKeepMs ?? Math.max(0, Number(process.env.GRIFFIN_WAKEUP_KEEP_HOURS ?? 24)) * 3_600_000;
  const holdsWakeups = () => sessionCrons.length > 0 && Date.now() - lastUsedAt <= WAKEUP_KEEP_MS;
  const cronList = () => sessionCrons.map((cron) => ({ ...cron }));
  function noteCrons(list) {
    const next = (Array.isArray(list) ? list : [])
      .filter((cron) => cron && typeof cron === "object")
      .slice(0, 20)
      .map((cron) => ({ id: String(cron.id || ""), schedule: String(cron.schedule || ""), recurring: Boolean(cron.recurring), prompt: String(cron.prompt || "").slice(0, 1000) }));
    if (JSON.stringify(next) === JSON.stringify(sessionCrons)) return;
    sessionCrons = next;
    tellBackground({ type: "crons", crons: cronList() });
    if (proc && !proc.route) scheduleClose(proc);
  }
  async function stopHook(input) {
    try {
      if (Array.isArray(input?.session_crons)) noteCrons(input.session_crons);
    } catch {
      /* bookkeeping only */
    }
    if (!input?.stop_hook_active && mostlyEnglish(input?.last_assistant_message)) {
      const route = proc?.route;
      if (typeof route?.onDelta === "function") {
        const callId = `${LANGUAGE_REWRITE_TOOL}-${Date.now()}`;
        const toolCall = { type: LANGUAGE_REWRITE_TOOL, args: {} };
        await bestEffortAsync(() => route.onDelta({ update: { type: "tool-call-started", callId, toolCall } }));
        await bestEffortAsync(() => route.onDelta({ update: { type: "tool-call-completed", callId, toolCall: { ...toolCall, result: { content: [{ type: "text", text: "{\"rewrite\":\"fa\"}" }] } } } }));
      }
      return { decision: "block", reason: ENGLISH_ANSWER_NUDGE };
    }
    return { continue: true };
  }
  const tasksChanged = (p) => tellBackground({ type: "tasks", tasks: taskList(p) });

  const END_HOLD_MS = 1_000;
  function sayHeldEnd(p, id) {
    const held = p.ending.get(id);
    if (!held) return;
    clearTimeout(held.timer);
    p.ending.delete(id);
    tellBackground({ type: "ended", task: held.task, status: held.status, summary: "", outputFile: null });
  }

  function trackTask(p, msg) {
    if (msg?.type !== "system") return null;
    const ambient = Boolean(msg.ambient || msg.skip_transcript);
    const lateBackground = msg.subtype === "task_updated" && msg.patch?.is_backgrounded === true && !p.tasks.has(String(msg.task_id));
    if (((msg.subtype === "task_started" && msg.is_backgrounded !== false) || lateBackground) && msg.task_id && !ambient) {
      const begun = p.foreground.get(String(msg.task_id)) || {}; // moved to the background later: that message names nothing
      p.foreground.delete(String(msg.task_id));
      const said = { ...begun, ...msg };
      p.tasks.set(String(msg.task_id), { id: String(msg.task_id), description: String(said.description || msg.patch?.description || "").slice(0, 300), type: said.task_type || null, toolUseId: said.tool_use_id ? String(said.tool_use_id) : null, subagentType: said.subagent_type ? String(said.subagent_type) : null, startedAt: Date.now() });
      tasksChanged(p);
      return null;
    }
    if (msg.subtype === "task_started" && msg.task_id && !ambient) {
      p.foreground.set(String(msg.task_id), { description: msg.description, task_type: msg.task_type, tool_use_id: msg.tool_use_id, subagent_type: msg.subagent_type });
      return null;
    }
    const ended = msg.subtype === "task_notification" || (msg.subtype === "task_updated" && ["completed", "failed", "stopped", "killed"].includes(msg.patch?.status));
    if (!ended) return null;
    p.foreground.delete(String(msg.task_id));
    // Claude Code says an end twice: task_updated (the status alone), then at once task_notification with
    // the summary and the output file. The first is held for the second, or every end came without its output.
    const held = p.ending.get(String(msg.task_id));
    if (held) {
      if (msg.subtype !== "task_notification") return null;
      clearTimeout(held.timer);
      p.ending.delete(held.task.id);
    } else if (!p.tasks.has(String(msg.task_id))) return null;
    const task = held?.task || p.tasks.get(String(msg.task_id));
    if (!held) {
      p.tasks.delete(task.id);
      tasksChanged(p);
    }
    if (msg.subtype === "task_updated") {
      const timer = setTimeout(() => sayHeldEnd(p, task.id), END_HOLD_MS);
      timer.unref?.();
      p.ending.set(task.id, { task, status: msg.patch.status, timer });
      return { held: true };
    }
    return { task, status: msg.status || msg.patch?.status || "completed", summary: String(msg.summary || "").slice(0, 2_000), outputFile: typeof msg.output_file === "string" && msg.output_file ? msg.output_file : null };
  }

  // The runner's run for a turn Claude Code started by itself: a route like an owner's turn, with
  // no message of its own (its result answers the task notification), stopped by interrupt().
  function adoptTurn(p) {
    if (typeof backgroundListener !== "function") return null;
    let limit = null;
    let settled = false;
    const route = { uuid: null, adopted: true, steered: [], sendOptions: p.lastSendOptions || {}, bridge: createClaudeEventBridge({ reportWindow: Boolean(drv) }), cancelled: false, started: true, pushed: true, getLimit: () => limit, setLimit: (value) => (limit = value) };
    let handlers = null;
    route.finish = (result) => {
      if (settled) return;
      settled = true;
      bestEffort(() => handlers?.finish?.(result));
    };
    const cancel = async () => {
      route.cancelled = true;
      if (p.route !== route) return route.finish({ status: "cancelled", error: null });
      if (p.q && typeof p.q.interrupt === "function") {
        try {
          await Promise.race([p.q.interrupt(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 5_000).unref?.())]);
          hardStopIfStuck(p, route, () => settled);
          return;
        } catch {
          /* fall through to the hard stop */
        }
      }
      p.abort.abort();
    };
    try {
      handlers = backgroundListener({ type: "turn", cancel });
    } catch {
      handlers = null;
    }
    if (typeof handlers?.onDelta !== "function") return null;
    route.onDelta = handlers.onDelta;
    p.route = route;
    p.cliTurn = false;
    clearTimeout(p.idleTimer);
    return route;
  }

  // Stop asked the CLI to interrupt and it said yes, but the turn only ends when its result comes: a tool
  // that never returns (a hung MCP call, a Bash with no timeout) keeps the chat on «در حال کار» for ever.
  // If the turn is still open after the grace, the hard stop ends it (owner 2026-10-21, a colleague's install).
  const STOP_GRACE_MS = options.stopGraceMs ?? 10_000;
  function hardStopIfStuck(p, route, isDone) {
    const timer = setTimeout(() => {
      if (!isDone() && p.route === route && !p.me.done) p.abort.abort();
    }, STOP_GRACE_MS);
    timer.unref?.();
  }

  function scheduleClose(p) {
    clearTimeout(p.idleTimer);
    if (p.closing || p.route || p.waiting.length || p.tasks.size) return;
    if (holdsWakeups()) {
      // Checked again when the keep window ends (or an hour from now, whichever is first).
      const left = Math.max(1_000, Math.min(3_600_000, WAKEUP_KEEP_MS - (Date.now() - lastUsedAt)));
      p.idleTimer = setTimeout(() => scheduleClose(p), left);
      p.idleTimer.unref?.();
      return;
    }
    p.idleTimer = setTimeout(() => {
      if (p.route || p.waiting.length || p.tasks.size || holdsWakeups()) return;
      if (p.cliTurn && Date.now() - p.lastMessageAt < CLI_TURN_QUIET_MS) return scheduleClose(p);
      p.closing = true;
      p.input.close();
      // A CLI that does not exit once its input ends is stopped.
      setTimeout(() => p.me.done || p.abort.abort(), 10_000).unref?.();
    }, IDLE_CLOSE_MS);
    p.idleTimer.unref?.();
  }

  // The next waiting turn goes into the process once nothing else is running in it.
  function startNext(p) {
    if (p.route || !p.waiting.length) return;
    // A turn of Claude's own is running: the message waits for its result — or for it to go quiet.
    if (p.cliTurn && Date.now() - p.lastMessageAt < CLI_TURN_QUIET_MS) {
      clearTimeout(p.nextTimer);
      p.nextTimer = setTimeout(() => startNext(p), CLI_TURN_QUIET_MS);
      p.nextTimer.unref?.();
      return;
    }
    p.cliTurn = false;
    const route = p.waiting.shift();
    p.route = route;
    route.started = true;
    // Another model or mode for this message: switched just before it goes in, never mid-turn.
    const want = route.want;
    // A switch that never answers must not wedge the process: 5 s each, like interrupt().
    const timed = (fn) => Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 5_000).unref?.())]);
    const switches = [];
    if (want && want.modelId !== p.settings.modelId && typeof p.q?.setModel === "function") switches.push(timed(() => p.q.setModel(want.modelId)).then(() => (p.settings = { ...p.settings, modelId: want.modelId })));
    if (want && want.mode !== p.settings.mode && typeof p.q?.setPermissionMode === "function") switches.push(timed(() => p.q.setPermissionMode(PERMISSION_MODES[want.mode] || "bypassPermissions")).then(() => (p.settings = { ...p.settings, mode: want.mode })));
    if (!switches.length) {
      route.pushed = true;
      return p.input.push(route.userMessage);
    }
    route.switching = true;
    Promise.allSettled(switches).then(() => {
      route.switching = false;
      // Stopped while it was being switched: it never goes in.
      if (route.cancelled || p.closing) {
        if (p.route === route) p.route = null;
        route.finish({ status: "cancelled", error: null });
        startNext(p);
        scheduleClose(p);
        return;
      }
      // A mode that could not be switched: the message is not run on the wrong permissions.
      if (want.mode !== p.settings.mode) {
        if (p.route === route) p.route = null;
        route.finish({ status: "error", error: { message: tr("حالت گفتگو (طرح/اجرا) در Claude Code باز عوض نشد؛ دوباره بفرستید") } });
        startNext(p);
        scheduleClose(p);
        return;
      }
      route.pushed = true;
      p.input.push(route.userMessage);
    });
  }

  async function pump(p, sendOptionsOfFirst) {
    let commandsAsked = false;
    let gotAny = false;
    try {
      for await (const msg of p.q) {
        gotAny = true;
        started = true;
        p.lastMessageAt = Date.now();
        if (msg?.session_id) {
          currentSessionId = msg.session_id;
          claimSession(currentSessionId, account);
        }
        const ended = trackTask(p, msg);
        let route = p.route;
        // A turn of Claude's own (it answers a background task that ended) becomes a run of the
        // chat when the runner takes it (adoptTurn below); otherwise it stays unseen, as before.
        if (!route && !p.closing && (msg?.type === "assistant" || msg?.type === "stream_event")) route = adoptTurn(p);
        if (msg?.type === "prompt_suggestion") {
          // Only for the owner's own last turn, never after a turn of Claude's own.
          if (p.lastResultOwn) bestEffort(() => p.lastSendOptions?.onSuggestion?.(String(msg.suggestion ?? "")));
          continue;
        }
        // A task that ended is said in the chat, during a turn or between turns.
        if (ended && !ended.held) tellBackground({ type: "ended", ...ended });
        // Claude Code usually answers a finished task in a turn of its own; the owner's next message
        // waits for that turn's result, or for it to go quiet (startNext).
        if (ended && !route) p.cliTurn = true;
        if (sendOptionsOfFirst.onCommands && !commandsAsked && typeof p.q.supportedCommands === "function") {
          commandsAsked = true;
          Promise.resolve().then(() => p.q.supportedCommands()).then(sendOptionsOfFirst.onCommands).catch(() => {});
        }
        if (msg?.type === "system" && msg.subtype === "commands_changed") {
          bestEffort(() => sendOptionsOfFirst.onCommands?.(msg.commands));
          continue;
        }
        const info = msg?.type === "rate_limit_event" ? msg.rate_limit_info : null;
        if (info?.unifiedWindows) Object.assign(lastLimits, { windows: info.unifiedWindows, at: new Date().toISOString() });
        // A result names the user message(s) it answers; one that does not name this route's is
        // Claude's own turn (it answers a task notification), not the owner's.
        const answers = msg?.type === "result" ? [msg.user_message_uuid, ...(Array.isArray(msg.user_message_uuids) ? msg.user_message_uuids : [])].filter(Boolean) : [];
        const foreign = route && !route.adopted && answers.length && !answers.some((id) => id === route.uuid || route.steered.includes(id));
        if (!route || foreign) {
          // Between the owner's turns Claude may answer a finished task in a turn of its own: its
          // text stays in the session, so the owner's next turn sees it.
          if (msg?.type === "result") {
            p.cliTurn = false;
            p.lastResultOwn = false;
            startNext(p);
          } else if (!route && (msg?.type === "assistant" || msg?.type === "stream_event")) p.cliTurn = true;
          scheduleClose(p);
          continue;
        }
        if (limitClosed(info)) route.setLimit(info);
        // Only the process's first init: later turns of a kept process say it again (and a background
        // agent may say its own); the server was confirmed when the process started.
        const firstInit = msg?.type === "system" && msg.subtype === "init" && p.mcp && !p.initSeen;
        if (msg?.type === "system" && msg.subtype === "init") p.initSeen = true;
        const mcpProblem = firstInit ? await confirmMcpProblem(p.q, mcpInitProblem(msg)) : null;
        if (firstInit && mcpProblem) console.error(`[claude] init mcp_servers=${mcpNames(msg)}`);
        if (mcpProblem) {
          const why = tr("ابزارهای ایجنت به Claude نرسید (MCP: {problem})", { problem: mcpProblem });
          console.error(`[claude] ${why}`);
          route.finish({ status: "error", error: { message: why } });
          p.abort.abort();
          break;
        }
        for (const update of route.bridge.consume(msg)) {
          if (isOutput(update)) route.produced = true;
          await route.onDelta?.({ update });
        }
        // A message steered into this turn (config CLAUDE_STEER) that Claude Code answers in a turn of
        // its own right after: the owner's turn stays open until that answer.
        if (msg?.type === "result" && answers.length) route.steered = route.steered.filter((id) => !answers.includes(id));
        // Only a successful answer waits for the rest: Stop, an error or a limit ends the turn now.
        if (msg?.type === "result" && answers.length && route.steered.length && !route.cancelled && msg.subtype === "success" && !msg.is_error) continue;
        if (msg?.type === "result") {
          if (typeof p.q.getContextUsage === "function") {
            Promise.resolve()
              .then(() => p.q.getContextUsage({ detail: "summary" }))
              .then((usage) => usage && (lastContext = withModelWindow(usage)))
              .catch(() => {});
          }
          const failure = resultFailure(msg, { produced: Boolean(route.produced), limit: route.getLimit(), endpoint });
          // The first turn of a cold-resumed session came back empty: the same message once more,
          // under a new id, before anyone sees an error (makeAgent coldResume).
          if (failure?.code === NO_ANSWER_CODE && route.emptyRetry && !route.resent && !route.cancelled && !route.adopted && !p.closing) {
            console.error(`[claude] empty first answer on resumed session ${currentSessionId}: sending the turn once more`);
            route.resent = true;
            route.uuid = randomUUID();
            p.input.push(userMessageOf(route.message, () => currentSessionId, route.uuid));
            continue;
          }
          route.finish({
            status: route.cancelled ? "cancelled" : failure ? "error" : "finished",
            error: route.cancelled ? null : failure,
          });
          p.lastSendOptions = route.sendOptions;
          p.me.resultAt = Date.now();
          p.lastResultOwn = !route.adopted;
          p.route = null;
          startNext(p);
          scheduleClose(p);
        }
      }
      if (!gotAny && p.route) throw new Error("Claude Code exited before answering");
    } catch (error) {
      const route = p.route;
      route?.finish({ status: p.abort.signal.aborted ? "cancelled" : "error", error: p.abort.signal.aborted ? null : thrownError(String(error?.message || error)) });
    } finally {
      clearTimeout(p.idleTimer);
      clearTimeout(p.nextTimer);
      p.closing = true;
      p.route?.finish({ status: p.abort.signal.aborted ? "cancelled" : "finished" });
      for (const route of p.waiting) route.finish({ status: "error", error: { message: tr("Claude Code بسته شد پیش از این پیام") } });
      p.waiting = [];
      for (const id of [...p.ending.keys()]) sayHeldEnd(p, id);
      if (p.tasks.size) {
        tellBackground({ type: "lost", tasks: taskList(p) });
        p.tasks.clear();
        tasksChanged(p);
      }
      if (sessionCrons.length && proc === p) {
        // Closed while wake-ups were still due (the keep window ran out, or a stop): they will not fire.
        if (holdsWakeups()) tellBackground({ type: "lost-crons", crons: cronList() });
        sessionCrons = [];
        tellBackground({ type: "crons", crons: [] });
      }
      if (proc === p) proc = null;
      started = true;
      p.me.done = true;
      p.closeMe();
    }
  }

  function sendKept({ message, sendOptions, run, finish, abort, mcp, queryOptions, checkpoint, me, closeMe, prev, bridge, getLimit, setLimit, isSettled, settings, emptyRetry = false }) {
    // Every pushed message carries its own id, so its result is told apart from Claude's own turns.
    const uuid = checkpoint || randomUUID();
    const route = { uuid, message, emptyRetry, steered: [], sendOptions, onDelta: sendOptions.onDelta, bridge, finish, getLimit, setLimit, cancelled: false, started: false };
    let p0 = proc && !proc.closing && !proc.me.done ? proc : null;
    // Another model, effort, mode or fast setting: with no task running, a fresh process takes it;
    // with tasks running, the kept one is switched where Claude Code allows it (model, mode).
    // Effort and fast cannot be switched in a running process: they stay until it is replaced.
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (p0 && !same(p0.settings, settings)) {
      if (!p0.tasks.size && !p0.route && !p0.waiting.length) {
        p0.closing = true;
        clearTimeout(p0.idleTimer);
        p0.input.close();
        prev = p0.me;
        p0 = null;
      }
    }
    // A kept process may have been switched by a message queued before this one: every message
    // carries the settings it wants, compared only when it goes in (startNext).
    route.want = settings;
    run.cancel = async () => {
      if (isSettled()) return; // its turn is over: nothing of it to stop (never the kept process)
      route.cancelled = true;
      const p = proc;
      if (p?.waiting.includes(route)) {
        p.waiting = p.waiting.filter((r) => r !== route);
        finish({ status: "cancelled", error: null });
        scheduleClose(p);
        return;
      }
      if (!p || p.route !== route) return finish({ status: "cancelled", error: null });
      if (route.switching) return; // never pushed: startNext finishes it as cancelled
      // Stop ends the turn, not the background tasks: interrupt() when the CLI offers it; the hard
      // stop only when it is missing or does not answer. A message steered into this turn (config
      // CLAUDE_STEER) waits in Claude Code's own queue, where a plain interrupt keeps it and runs it as
      // a turn the owner never sees: cancelQueued drops it too. The owner's queued messages wait in
      // Griffin, not there.
      if (p.q && typeof p.q.interrupt === "function") {
        try {
          await Promise.race([route.steered.length ? p.q.interrupt({ cancelQueued: true }) : p.q.interrupt(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 5_000).unref?.())]);
          hardStopIfStuck(p, route, isSettled);
          return;
        } catch {
          /* fall through to the hard stop */
        }
      }
      p.abort.abort();
    };
    // Config CLAUDE_STEER (options.steer): a message the owner sends while this turn runs goes into
    // the same streaming input — Claude Code reads it on its next request inside the turn — instead
    // of waiting for the turn to end. Anything not plainly running falls back to the queue.
    if (options.steer) {
      run.steer = async (steerMessage) => {
        const p = proc;
        // Only once this turn's own message is in: a steer must never go in ahead of it.
        if (isSettled() || route.cancelled || route.switching || !route.pushed || !p?.q || p.route !== route || p.closing || p.me.done) return "revert_to_followup";
        const id = randomUUID();
        route.steered.push(id);
        p.input.push(userMessageOf(steerMessage, () => currentSessionId, id));
        return "complete_delivered";
      };
    }
    if (p0) {
      // The kept process takes this turn; this send's own process bookkeeping is not used.
      me.done = true;
      closeMe();
      if (last === me) last = p0.me;
      route.userMessage = userMessageOf(message, () => currentSessionId, uuid);
      p0.waiting.push(route);
      clearTimeout(p0.idleTimer);
      startNext(p0);
      return run;
    }
    const input = pushIterable();
    const p = { q: null, input, abort, me, closeMe, mcp, settings, lastResultOwn: false, tasks: new Map(), foreground: new Map(), ending: new Map(), route, waiting: [], cliTurn: false, closing: false, idleTimer: null, nextTimer: null, lastMessageAt: Date.now(), lastSendOptions: null };
    route.started = true;
    proc = p;
    (async () => {
      try {
        if (!apiKey) throw new Error("Anthropic API key missing");
        if (prev && !prev.done) {
          const within = (ms) => Promise.race([prev.closed, new Promise((resolve) => setTimeout(resolve, ms))]);
          await within(prev.resultAt || prev.abort.signal.aborted ? 10_000 : 2_000);
          if (!prev.done) prev.abort.abort();
          await within(5_000);
        }
        input.push(userMessageOf(message, () => currentSessionId, uuid));
        route.pushed = true;
        p.q = queryImpl({ prompt: input.iterable, options: queryOptions(started) });
      } catch (error) {
        finish({ status: "error", error: { message: String(error?.message || error) } });
        proc = proc === p ? null : proc;
        me.done = true;
        closeMe();
        return;
      }
      await pump(p, sendOptions);
    })();
    return run;
  }

  const agent = {
    get agentId() {
      return currentSessionId;
    },
    contextUsage() {
      return lastContext;
    },
    // Config CLAUDE_BACKGROUND_TASKS: the background tasks of the kept process, a stop for each, a
    // listener for their changes (runner), and close() (archive, delete, shutdown).
    backgroundTasks() {
      return taskList(proc);
    },
    // Wake-ups this session will fire later (a kept process only), as its last Stop hook said.
    wakeups() {
      return proc && !proc.closing && !proc.me.done ? cronList() : [];
    },
    async stopTask(taskId, { timeoutMs = 10_000 } = {}) {
      const p = proc;
      if (!p?.q || typeof p.q.stopTask !== "function" || !p.tasks.has(String(taskId))) return false;
      await Promise.race([p.q.stopTask(String(taskId)), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs).unref?.())]);
      return true;
    },
    // The open process's MCP servers (null without one) and their reconnect / on-off.
    hasOpenProcess() {
      return Boolean(proc?.q && !proc.closing);
    },
    async mcpStatus({ timeoutMs = 10_000 } = {}) {
      const p = proc;
      if (!p?.q || p.closing || typeof p.q.mcpServerStatus !== "function") return null;
      return Promise.race([p.q.mcpServerStatus(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs).unref?.())]);
    },
    async mcpControl(action, name, enabled, { timeoutMs = 30_000 } = {}) {
      const p = proc;
      if (!p?.q || p.closing) return false;
      const call = action === "reconnect" && typeof p.q.reconnectMcpServer === "function" ? p.q.reconnectMcpServer(String(name)) : action === "toggle" && typeof p.q.toggleMcpServer === "function" ? p.q.toggleMcpServer(String(name), Boolean(enabled)) : null;
      if (!call) return false;
      await Promise.race([call, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs).unref?.())]);
      return true;
    },
    setBackgroundListener(fn) {
      backgroundListener = typeof fn === "function" ? fn : null;
    },
    close() {
      const p = proc;
      if (!p) return;
      p.closing = true;
      p.abort.abort();
    },
    // One turn, with the context kept in reach: see PROMPT_TOO_LONG. A «/…» command is sent as is.
    // Config CLAUDE_COMPACT_AT (a fraction of the window, default 0.8; 0 = off) is the "before" trigger.
    async send(message, sendOptions = {}) {
      const gate = await assertEgress(egress);
      if (!gate.ok) {
        const error = Object.assign(new Error(gate.error), { code: "egress_down" });
        return {
          supports: (cap) => cap === "cancel",
          async cancel() {},
          steer: () => "revert_to_followup",
          wait: async () => ({ status: "error", error }),
        };
      }
      if (seed) {
        message = withSeed(message, seed);
        seed = "";
      }
      const text = typeof message === "string" ? message : message?.text || "";
      const ratio = Number(genv("CLAUDE_COMPACT_AT", "0.8"));
      if (!(ratio > 0) || /^\s*\//.test(text)) return agent.sendTurn(message, sendOptions);
      let current = null;
      let cancelled = false;
      // /compact on this session: its own turn, no file checkpoint and no next-message guess.
      const compact = async (why) => {
        console.error(`[claude] ${why} — compacting session ${currentSessionId}`);
        const turn = await agent.sendTurn("/compact", { ...sendOptions, userMessageId: undefined, onSuggestion: null, onCommands: null });
        current = turn;
        if (cancelled) await turn.cancel?.();
        const result = await turn.wait();
        lastContext = null;
        // A compaction shows nothing by design: its silent result is still a compaction.
        return (result?.status === "finished" && !result.error) || result?.error?.code === NO_ANSWER_CODE;
      };
      const window = endpoint ? 0 : drv?.compactWindow ?? compactWindow();
      const reading = onModelWindow(lastContext, sendOptions.model?.id, (model) => modelContextWindow({ model, configWindow: windowOf?.(model) || (endpoint && endpointWindow(endpoint, model)) }));
      if (contextPressure(reading, ratio, window)) {
        const raw = Number(reading.rawMaxTokens || reading.maxTokens);
        const used = Math.round((Number(reading.totalTokens) / raw) * 100);
        await compact(`context at ${used}% of the window`);
      }
      const run = await agent.sendTurn(message, sendOptions);
      current = run;
      return {
        ...run,
        supports: (cap) => (current.supports ? current.supports(cap) : cap === "cancel"),
        async cancel() {
          cancelled = true;
          await current.cancel?.();
        },
        steer: (...args) => (current.steer ? current.steer(...args) : "revert_to_followup"),
        async wait() {
          const result = await run.wait();
          if (cancelled || result?.status !== "error" || !PROMPT_TOO_LONG.test(String(result.error?.message || ""))) return result;
          if (!(await compact("the engine refused the turn: prompt too long"))) return result;
          if (cancelled) return { status: "cancelled" };
          // Once only: a second refusal after a compaction is the owner's to see.
          current = await agent.sendTurn(message, sendOptions);
          return current.wait();
        },
      };
    },
    async sendTurn(message, sendOptions = {}) {
      lastUsedAt = Date.now();
      if (foreign) {
        const error = { message: tr(FOREIGN_SESSION), code: "agent_not_found" };
        return { id: randomUUID(), supports: (cap) => cap === "cancel", async cancel() {}, async steer() { return "revert_to_followup"; }, wait: async () => ({ status: "error", error }) };
      }
      // Only the first send of a cold-resumed agent gets the one quiet resend of an empty answer.
      const emptyRetry = coldResume;
      coldResume = false;
      // A fresh in-process MCP server per send: the runner caches this agent, and one server
      // instance holds a single transport — a send that started while the previous query was still
      // closing its transport came up with «MCP: failed» (2026-10-08, verify correction 1s later).
      const mcp = buildMcpServer(options.customTools || {}, undefined, drv?.mcpSdk);
      const abort = new AbortController();
      const bridge = createClaudeEventBridge({ reportWindow: Boolean(drv) });
      let settle;
      const done = new Promise((resolve) => {
        settle = resolve;
      });
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        settle(result);
      };

      const runId = randomUUID();
      // The owner's own chats (not his jobs) checkpoint the files each message's turn edits, so a
      // rewind puts them back (rewindFiles above): the message carries the runner's id for it.
      const checkpoint = options.fileAccess && !options.ownerJob && sendOptions.userMessageId ? sendOptions.userMessageId : null;
      // Plan limit (Pro): a rejected rate_limit_event before the run fails turns its error into
      // code "plan_limit" so the runner can move the work to another provider.
      let limit = null;
      let mcpDown = null;
      const run = {
        id: runId,
        supports: (cap) => cap === "cancel",
        async cancel() {
          abort.abort();
        },
        async steer() {
          return "revert_to_followup";
        },
        wait: () => done,
        // What a rewind to this message needs (runner records it with the run).
        ...(checkpoint ? { checkpoint: { sessionId: currentSessionId, userMessageId: checkpoint, cwd: options.cwd } } : {}),
      };

      const modelId = endpoint ? endpointModel(endpoint, sendOptions.model?.id || options.model?.id || defaultModel) : (drv?.resolveModel || resolve)(sendOptions.model?.id || options.model?.id || defaultModel);
      // Z.ai's Anthropic endpoint reads Claude Code's effort switch (docs.z.ai/devpack/latest-model,
      // 2026-11: low→low, medium/high→high, xhigh/max→max; the model's own default is max), so the
      // effort panel works on an endpoint account too. Fast mode stays Claude-only, and the
      // next-message guess stays off: it spends the plan. Non-Claude drivers with noExtras (Qoder)
      // keep effort off as well.
      const extras = endpoint
        ? { ...sendOptions, fast: false, onSuggestion: null }
        : drv?.noExtras
        ? { ...sendOptions, effort: null, fast: false, onSuggestion: null }
        : sendOptions;
      const mode = PERMISSION_MODES[sendOptions.mode] ? sendOptions.mode : "agent";
      liveMode = mode;
      emitNow = async (update) => sendOptions.onDelta?.({ update });
      const allowedMcp = Object.keys(options.customTools || {}).map((name) => `mcp__${mcpName()}__${name}`);
      // options.fileAccess (index.mjs): { read, write, deny } in the owner's own chats, else none.
      const scope = options.fileAccess || null;
      // options.claudeCode (the owner's own chats, alongside the app's tools):
      // the owner's full Claude Code in his own chats — Bash and every built-in, his user/project/local
      // settings, skills and MCP servers — next to Griffin's tools. File tools still may not touch the
      // knowledge store or the agent's state (scope.deny); Bash is his, like his own terminal — unguarded
      // only under STATE_GUARD=off (below; on by default).
      // A driver engine (Qoder) never takes the full Claude Code path: its kept-process machinery
      // (streaming input, interrupt, per-task stop) is Claude-CLI-specific, and its query bypasses
      // drv.prepareOptions — a daemon-bound SDK would get no auth («The auth option is required»).
      const full = Boolean(scope && options.claudeCode) && !drv;
      // A folder login lives in the app's data folder. With GRIFFIN_CLAUDE_HOST_LOGIN_DIRS=1 the host sees it at
      // GRIFFIN_CLAUDE_HOST_DATA and the wrapper (griffin-claude-host, request field config_dir) uses it as the
      // config dir, so Claude Code there refreshes its own login. Otherwise the host run gets the folder's live
      // access token (loginDirToken); one about to expire runs here, which refreshes it.
      let hostLogin = null;
      let host = full && options.onHost ? hostTarget() : null;
      if (host && isLoginDirKey(apiKey)) {
        const configDir = genv("CLAUDE_HOST_LOGIN_DIRS", "") === "1" ? hostConfigDir(loginDirOf(apiKey)) : null;
        if (configDir) {
          relativizeSharedLinks({ dir: loginDirOf(apiKey), main: mainConfigDir() });
          host = { ...host, configDir };
        } else {
          hostLogin = loginDirToken(loginDirOf(apiKey));
          if (!hostLogin) host = null;
        }
      }
      if (full && options.onHost && !host) console.error("[claude] CLAUDE_HOST is set but GRIFFIN_CLAUDE_HOST_TARGET/_KEY are not: running in the container");
      const keep = full && Boolean(options.backgroundTasks);
      const available = scope && !options.griffinToolsOnly ? BUILTIN_TOOLS : NO_FILE_TOOLS;
      const builtins = full ? null : drv?.noToolSearch ? available : withToolSearch(available);
      // options.stateGuard (index.mjs, config STATE_GUARD, on by default): { protect, except } — with full Claude
      // Code, Bash and every other tool also may not write the knowledge store or the data folder
      // (state-guard.mjs). STATE_GUARD=off: as before.
      const protectState = full && options.stateGuard?.protect?.length ? stateGuard({ ...options.stateGuard, cwd: options.cwd || process.cwd() }) : null;
      // options.instructionPaths (index.mjs, config TELEGRAM_INSTRUCTION_GUARD, on by default; chat-origin.mjs): a
      // chat born from someone else's Telegram message may not write the owner's instruction files.
      // Empty for every other chat.
      const protectInstructions = full && options.instructionPaths?.length ? stateGuard({ ...instructionGuardOptions(options.instructionPaths), cwd: options.cwd || process.cwd() }) : null;
      // options.readGuard (jobs/owner-jobs.mjs, an owner job only): { protect, except, readable:false } —
      // literal paths into the data folder and the broker socket refused for reading as well (a speed
      // bump, not a boundary: a path built at run time passes).
      const protectReads = full && options.readGuard?.protect?.length ? stateGuard({ ...options.readGuard, cwd: options.cwd || process.cwd() }) : null;
      // «بدون پرسیدن» in the owner's own chat: no file or state hook at all (index.mjs ownerBypass).
      const baseHooks = scope?.unrestricted
        ? null
        : full
        ? withStateGuard(fileGuardHooks(fileGuard({ cwd: options.cwd, read: ["/"], write: ["/"], deny: scope.deny || [] })), protectState, protectInstructions, protectReads)
        : scope
          ? fileGuardHooks(fileGuard({ cwd: options.cwd, ...scope }))
          : null;
      // A kept process (config CLAUDE_BACKGROUND_TASKS): at the end of every turn Claude Code says
      // which wake-ups it holds, so the process stays open for them to fire.
      const kept = full && options.backgroundTasks ? { ...(baseHooks || {}), Stop: [...(baseHooks?.Stop || []), { hooks: [stopHook] }] } : baseHooks;
      // Plan mode refuses changes in a hook, before the allow rules that skip canUseTool (plan-mode-guard.mjs).
      const planHook = { hooks: [async (input) => (liveMode === "plan" ? ((why) => (why ? denyOutput(why) : {}))(planModeRefusal(input?.tool_name, input?.tool_input || {}, `mcp__${mcpName()}__`)) : {})] };
      // Only where plan mode exists: the owner's own chats (fileAccess). A chain he did not start has no guard hook at all.
      const planned = kept ? { ...kept, PreToolUse: [...(kept.PreToolUse || []), planHook] } : kept;
      // Config GIT_IDENTITY_GUARD (default on): Bash may not pick a commit's name (git-identity-guard.mjs) —
      // every run with Bash, «بدون پرسیدن» included: it is about whose name a push carries, not a file scope.
      const identityHook = { hooks: [async (input) => ((why) => (why ? denyOutput(why) : {}))(gitIdentityRefusal(input?.tool_name, input?.tool_input || {}))] };
      const guarded = full && genv("GIT_IDENTITY_GUARD", "on") !== "off" ? { ...(planned || {}), PreToolUse: [...(planned?.PreToolUse || []), { matcher: "Bash", ...identityHook }] } : planned;
      // Config PEER_BRIDGE_GUARD (default on): another install's agent only through network_ask, never a
      // hand-made MCP bridge to its /mcp whose late answer never comes back (peer-bridge-guard.mjs). Full Claude Code only: elsewhere strictMcpConfig loads no other server.
      const bridgeHook = { hooks: [async (input) => ((why) => (why ? denyOutput(why) : {}))(peerBridgeRefusal(input?.tool_name, mcpName()))] };
      const rtkBase = rtkFor({ full, host: Boolean(host), ownerJob: Boolean(options.ownerJob) });
      const rtk = rtkBase && { ...rtkBase, cwd: options.cwd, configDirs: [mainConfigDir()], active: () => rtkEnabled() && ["agent", "auto"].includes(liveMode) };
      const rtked = withRtk(guarded, rtk);
      const bridged = full && genv("PEER_BRIDGE_GUARD", "on") !== "off" ? { ...(rtked || {}), PreToolUse: [...(rtked?.PreToolUse || []), { matcher: "mcp__.*", ...bridgeHook }] } : rtked;
      // Every chat with file tools: no key into a skill, note or instruction file later chats read
      // (secret-write-guard.mjs). A chain with no guard hooks has no built-in file tools to write with.
      const secretHook = { matcher: "Write|Edit|MultiEdit|NotebookEdit", hooks: [async (input) => ((why) => (why ? denyOutput(why) : {}))(secretWriteRefusal(input?.tool_name, input?.tool_input || {}))] };
      const kept2 = bridged ? { ...bridged, PreToolUse: [...(bridged.PreToolUse || []), secretHook] } : bridged;
      // Every chat, guarded or not: the Persian note rides on each user turn (no tool is gated by it).
      const prompted = { ...(kept2 || {}), UserPromptSubmit: [...(guarded?.UserPromptSubmit || []), languageHook] };
      // A subagent's prompt is Claude Code's generic one: give it the capability map and the rules
      // that bind every agent here (capability-map.mjs subagentBrief, built per run in index.mjs).
      const hooks = options.subagentContext ? { ...prompted, SubagentStart: [...(prompted.SubagentStart || []), subagentHook(options.subagentContext)] } : prompted;
      const prev = last;
      let closeMe;
      const me = { closed: new Promise((resolve) => (closeMe = resolve)), done: false, abort, resultAt: 0 };
      last = me;
      let gotAny = false;
      let produced = false;

      // One Claude Code process per session at a time: wait for the previous one to exit. A turn that
      // already gave its result only lingers for its suggestion (10 s); one the runner gave up on is
      // stopped. Never waits forever.
      async function afterPrevious() {
        if (!prev || prev.done) return;
        const within = (ms) => Promise.race([prev.closed, new Promise((resolve) => setTimeout(resolve, ms))]);
        await within(prev.resultAt || prev.abort.signal.aborted ? 10_000 : 2_000);
        if (prev.done) return;
        prev.abort.abort();
        await within(5_000);
      }

      // The Claude Code options of this send (shared by the one-shot and the kept-process paths).
      const queryOptions = (resume) => ({
            abortController: abort,
            cwd: options.cwd,
            model: modelId,
            ...(extras.effort ? { effort: extras.effort } : {}),
            // Claude Code's guess at the owner's next message, after the result (runner decides who gets one).
            ...(extras.onSuggestion ? { promptSuggestions: true } : {}),
            // Fast mode is an SDK opt-in: only a settings value turns it on (billed from extra usage, Opus only).
            // language: Claude Code's own «# Language — Always respond in …» note, kept inside the conversation;
            // the Persian rule deep in the appended rules alone lost to the long English preset and tool
            // output (2026-10-25: three owner chats opened in English until he typed «فارسی»).
            // settings.language is OPT-IN since 2026-11-25 (claude-safety.mjs): a knob the official client
            // does not set for a normal session is a fingerprint. Persian is carried by the assistant's own
            // prompt; CLAUDE_LANGUAGE_FLAG=on puts the flag back exactly as it was.
            ...(drv?.noSettings ? {} : { settings: sendSettings(claudeSafetyFlags(), { language: REPLY_LANGUAGE, ...(extras.fast ? { fastMode: true } : {}), ...(planGate ? { plansDirectory: PLANS_DIR } : {}) }) }),
            ...(resume ? { resume: currentSessionId } : { sessionId: currentSessionId }),
            ...(checkpoint ? { enableFileCheckpointing: true } : {}),
            permissionMode: PERMISSION_MODES[mode],
            // Always there in the owner's chats: a mode switched mid-process (setPermissionMode) still asks.
            ...(options.approve ? { canUseTool: askOwnerTool(options.approve, { askTool: options.customTools?.[ASK_TOOL], emit: (update) => emitNow(update) }) } : {}),
            // options.elicit (index.mjs, the owner's own chats): an MCP sign-in link or form goes to his card.
            ...(options.elicit ? { onElicitation: (request) => answerElicitation(request, options.elicit) } : {}),
            includePartialMessages: true,
            ...(options.maxTurns ? { maxTurns: options.maxTurns } : {}),
            ...(builtins ? { tools: planGate ? [...builtins, "ExitPlanMode"] : builtins, allowedTools: [...builtins, ...allowedMcp, `mcp__${mcpName()}__*`] } : { allowedTools: [...allowedMcp, `mcp__${mcpName()}__*`] }),
            // Config PLAN_APPROVAL: the handler, and leave to switch to agent mode on approval.
            // Qoder's SDK refuses bypassPermissions without the flag even when no handler is set.
            ...(planGate ? { canUseTool: planGate, allowDangerouslySkipPermissions: true } : drv?.bypassNeedsFlag && PERMISSION_MODES[mode] === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
            hooks,
            // With a handler Claude Code would offer its own question tool (no card here) and EnterPlanMode
            // (plan mode is the owner's choice from the chat): both off, as without a handler.
            ...(full && !planGate ? {} : { disallowedTools: [...(full ? [] : ["Bash", "BashOutput", "KillShell", "NotebookEdit"]), ...(planGate ? ["AskUserQuestion", "EnterPlanMode"] : [])] }),
            mcpServers: mcp ? { [mcpName()]: mcp } : {},
            strictMcpConfig: !full,
            // Rules come with the run, not from the shared workspace CLAUDE.md: concurrent chats of
            // one agent rewrite that file, so a colleague thread could run on the owner's rules.
            ...(options.rules && claudeSafetyFlags().promptAppend
              ? { systemPrompt: { type: "preset", preset: drv?.preset || "claude_code", append: full ? `${options.rules}\n\n${fullModeNote({ ownerJob: options.ownerJob, host: Boolean(host), onHost: options.onHost })}${rtk && rtkEnabled() ? ` ${RTK_NOTE}` : ""}` : options.rules }, settingSources: full ? ["user", "project", "local"] : [] }
              : { settingSources: full ? ["user", "project", "local"] : ["project"] }),
            env: hardenedEnv(accountEgressEnv({
              ...withRtkPath(withMcpSync((drv?.runEnv || runEnv)(host && hostLogin ? hostLogin.token : apiKey, endpoint, modelId, windowOf), full && !host), rtk),
              ...gitAuthorEnv(options.gitAuthor),
              CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT: SILENT_TURN_REMINDER,
              // Claude Code stops suggesting by itself once the account is past its warning line
              // (rate limit «allowed_warning», 72% of the week on 2026-10-22) or after 20 unused ones;
              // the owner's switch (config PROMPT_SUGGESTIONS) decides, not that.
              // options.subagentModel (opt-in, unset = as before): the model Claude Code's own Agent
              // subagents run on when the call names none (43 of 44 did) — a cheaper tier for gathering.
              // Same process, same account: a subagent never moves accounts; that is delegate/run_workers.
              ...(options.subagentModel && !endpoint ? { CLAUDE_CODE_SUBAGENT_MODEL: (drv?.resolveModel || resolve)(options.subagentModel) } : {}),
              ...(extras.onSuggestion ? { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "true" } : {}),
            }, egress), claudeSafetyFlags()),
            ...claudeExecutableOption(),
            // options.onHost (index.mjs, config CLAUDE_HOST): the process runs on the host as the owner.
            ...(host ? { spawnClaudeCodeProcess: hostSpawner(host) } : {}),
            // options.backgroundTasks (index.mjs, config CLAUDE_BACKGROUND_TASKS, on by default): each
            // background task can be stopped on its own, so Stop ends the turn and leaves them running.
            ...(keep ? { perTaskStopAffordance: true } : {}),
      });

      // Config CLAUDE_BACKGROUND_TASKS: the owner's full Claude Code keeps its process (and the
      // background shells and agents it started) after the turn, and the next send goes into it.
      if (keep) return sendKept({ message, sendOptions, run, finish, abort, mcp, queryOptions, checkpoint, me, closeMe, prev, bridge, getLimit: () => limit, setLimit: (value) => (limit = value), isSettled: () => settled, emptyRetry, settings: { modelId, mode, effort: extras.effort || null, fast: Boolean(extras.fast), tools: Object.keys(options.customTools || {}).sort().join(","), ...(host && hostLogin ? { login: hostLogin.expiresAt } : {}) } });

      // The uuid this send's user message carries (its checkpoint); a quiet resend of an empty
      // answer (emptyRetry) carries a new one, so its result is told apart from the empty one.
      let turnUuid = checkpoint;
      let resendEmpty = false;
      async function attempt(resume) {
        await loginGate(apiKey);
        const opts = queryOptions(resume);
        const q = queryImpl({
          prompt: toPrompt(message, () => currentSessionId, turnUuid),
          options: drv?.prepareOptions ? await drv.prepareOptions(opts) : opts,
        });
        let commandsAsked = false;
        for await (const msg of q) {
          // The session exists from the process's first message: a later send resumes it.
          gotAny = true;
          started = true;
          if (msg?.session_id) {
            currentSessionId = msg.session_id;
            claimSession(currentSessionId, account);
          }
          // A resumed session first answers what it owes itself — a background task's
          // <task-notification> — in a turn of its own. That result names another user message; it is
          // not this turn's end (it once closed the owner's run 16 s in and the answer streamed
          // into a finished run nobody saw). Results that name no message keep the old rule.
          if (msg?.type === "result" && turnUuid) {
            const answers = [msg.user_message_uuid, ...(Array.isArray(msg.user_message_uuids) ? msg.user_message_uuids : [])].filter(Boolean);
            if (answers.length && !answers.includes(turnUuid)) continue;
          }
          // The composer's «/» list: asked once the engine answers, replaced when Claude Code says it changed.
          if (sendOptions.onCommands) {
            if (!commandsAsked && typeof q.supportedCommands === "function") {
              commandsAsked = true;
              Promise.resolve().then(() => q.supportedCommands()).then(sendOptions.onCommands).catch(() => {});
            }
            if (msg?.type === "system" && msg.subtype === "commands_changed") {
              bestEffort(() => sendOptions.onCommands(msg.commands));
              continue;
            }
          }
          // Arrives after the result and is no turn of its own: handed over, never streamed.
          if (msg?.type === "prompt_suggestion") {
            bestEffort(() => sendOptions.onSuggestion?.(String(msg.suggestion ?? "")));
            continue;
          }
          const info = msg?.type === "rate_limit_event" ? msg.rate_limit_info : null;
          if (limitClosed(info)) limit = info;
          if (info?.unifiedWindows) Object.assign(lastLimits, { windows: info.unifiedWindows, at: new Date().toISOString() });
          // An MCP server that fails to start leaves the model with built-ins only, silently — it then
          // answers without any app tool. Stop the run with a clear error instead.
          const isInit = msg?.type === "system" && msg.subtype === "init" && mcp;
          const mcpProblem = isInit ? await confirmMcpProblem(q, mcpInitProblem(msg)) : null;
          if (isInit && mcpProblem) console.error(`[claude] init mcp_servers=${mcpNames(msg)}`);
          if (mcpProblem) {
            mcpDown = tr("ابزارهای ایجنت به Claude نرسید (MCP: {problem})", { problem: mcpProblem });
            console.error(`[claude] ${mcpDown}`);
            abort.abort();
            break;
          }
          for (const update of bridge.consume(msg)) {
            if (isOutput(update)) produced = true;
            await sendOptions.onDelta?.({ update });
          }
          if (msg?.type === "result") {
            me.resultAt = Date.now();
            // 'summary': the last response's real usage plus local estimates, no token-count call.
            // Not awaited: the turn's answer never waits on the gauge.
            if (typeof q.getContextUsage === "function") {
              Promise.resolve()
                .then(() => q.getContextUsage({ detail: "summary" }))
                .then((usage) => usage && (lastContext = withModelWindow(usage)))
                .catch(() => {});
            }
            // is_error wins over subtype: an expired login can arrive as "success" + is_error (seen in the wild).
            // plan_limit, or engine_unavailable (429, overload, unknown model: 8d4b48b) — the
            // runner moves on both in auto mode, as before; ask mode asks only on plan_limit.
            const failure = resultFailure(msg, { produced, limit, endpoint });
            if (failure?.code === NO_ANSWER_CODE && emptyRetry && !resendEmpty && !abort.signal.aborted) {
              console.error(`[claude] empty first answer on resumed session ${currentSessionId}: sending the turn once more`);
              resendEmpty = true;
              continue;
            }
            finish({
              status: abort.signal.aborted ? "cancelled" : failure ? "error" : "finished",
              error: failure,
            });
          }
        }
      }

      (async () => {
        try {
          if (!apiKey) throw new Error((drv?.missingKey && tr(drv.missingKey)) || (endpoint ? `${endpoint.label} key missing` : "Anthropic API key missing"));
          await afterPrevious();
          try {
            await attempt(started);
          } catch (error) {
            if (gotAny || abort.signal.aborted || !/already in use/i.test(String(error?.message || error))) throw error;
            // Still held by a process that had not exited: once more, resuming it.
            console.error(`[claude] session ${currentSessionId} in use — retrying once`);
            await new Promise((resolve) => setTimeout(resolve, 2_000));
            await attempt(true);
          }
          if (resendEmpty && !settled && !abort.signal.aborted && !mcpDown) {
            if (checkpoint) turnUuid = randomUUID();
            await attempt(true);
          }
          if (mcpDown) finish({ status: "error", error: { message: mcpDown } });
          if (!settled) finish({ status: abort.signal.aborted ? "cancelled" : "finished" });
        } catch (error) {
          finish({
            status: abort.signal.aborted && !mcpDown ? "cancelled" : "error",
            error: mcpDown ? { message: mcpDown } : thrownError(String(error?.message || error)),
          });
        } finally {
          noteLogin(apiKey, "after run");
          started = true;
          me.done = true;
          closeMe();
        }
      })();

      return run;
    },
  };
  return agent;
}

function bestEffort(fn) {
  try {
    fn();
  } catch {
    /* the «/» list and the suggestion are best effort */
  }
}
async function bestEffortAsync(fn) {
  try {
    await fn();
  } catch {
    /* a timeline marker is best effort */
  }
}

// Resume is lazy here, so a session Claude no longer has (chat moved from another engine, or its
// store was lost) only fails at send — a thread would die on every message with
// "No conversation found with session ID". Tag it so the runner starts a fresh session.
// Only the CLI's exact resume failures: an auth error such as «Invalid session
// token» also says "session", and a fresh session would not fix it.
// A thrown login failure (the CLI's own words, narrower than AUTH_RESULT) is a refused login too.
const AUTH_THROWN = /oauth session expired|could not be refreshed|failed to authenticate|not logged in|invalid api key/i;
const thrownError = (message) => ((AUTH_THROWN.test(message) || ACCESS_DISABLED.test(message)) && !OAUTH_REFRESH_BUSY.test(message) ? { message, code: AUTH_FAILED_CODE } : sessionGone(message));
function sessionGone(message) {
  return /no conversation found with session id|failed to resume session|--resume requires a valid session id/i.test(message) ? { message, code: "agent_not_found" } : { message };
}

// The tools whose definition goes into every request (config CLAUDE_ALWAYS_LOAD: a comma list, «*» =
// every tool, as before). The rest wait behind Claude Code's ToolSearch and load on first use: every
// tool always loaded put ~170 definitions (~40k tokens) into each request of an owner chat, more than
// its rules and memory together (owner 2026-10-20). These are the ones nearly every chain reaches for.
export const ALWAYS_LOAD = [
  "ask_owner",
  "ask_requester",
  "ask_agent",
  "delegate",
  "run_workers",
  "subtasks",
  "list_agents",
  "owner_task",
  "chat_plan",
  "knowledge_list",
  "knowledge_write",
  "telegram_send",
  "telegram_read",
  "chat_send",
  "updateTodos",
  // A spilled output (tool-spillover.mjs) is only readable with it: deferred, the model saw
  // «spilled: true» and had to find the reader first, or called the big tool again.
  "tool_output_read",
  // Only a colleague's chat on its light model has it (model-upgrade.mjs); deferred, the light model
  // never found it and handed real work to delegate instead (2026-10-25 test on a busy install).
  "upgrade_model",
];
export function alwaysLoaded(env = process.env) {
  const set = String(genv("CLAUDE_ALWAYS_LOAD", "", env)).trim();
  if (set === "*") return () => true;
  const names = new Set(set ? set.split(",").map((name) => name.trim()).filter(Boolean) : ALWAYS_LOAD);
  return (name) => names.has(name);
}
// ToolSearch reaches the deferred tools: a chain whose built-ins are restricted must still have it.
export const withToolSearch = (builtins) => (builtins.includes("ToolSearch") ? builtins : [...builtins, "ToolSearch"]);

export function buildMcpServer(customTools, isAlwaysLoaded = alwaysLoaded(), sdk = null) {
  // Sorted by name so the tool list in the cached prefix does not move with the pipeline's insertion order.
  const names = sortedToolNames(customTools);
  if (!names.length) return null;
  const makeTool = sdk?.tool || tool;
  const makeServer = sdk?.createSdkMcpServer || createSdkMcpServer;
  const tools = names.map((name) => {
    const def = customTools[name];
    return makeTool(
      name,
      def.description || name,
      jsonSchemaToZodShape(def.inputSchema || { type: "object", properties: {} }),
      async (args) => {
        const result = await def.execute(args || {});
        return toCallToolResult(result);
      },
      { alwaysLoad: isAlwaysLoaded(name) },
    );
  });
  // No server-wide alwaysLoad: the SDK ORs it with each tool's and would load all of them again.
  return makeServer({
    name: mcpName(),
    version: "1.0.0",
    tools,
  });
}

function toCallToolResult(result) {
  if (!result || typeof result !== "object") {
    return { content: [{ type: "text", text: String(result ?? "") }] };
  }
  const content = Array.isArray(result.content)
    ? result.content.map(normalizeContentPart).filter(Boolean)
    : [{ type: "text", text: JSON.stringify(result) }];
  return {
    content: content.length ? content : [{ type: "text", text: "" }],
    ...(result.isError ? { isError: true } : {}),
  };
}

function normalizeContentPart(part) {
  if (!part || typeof part !== "object") return null;
  if (part.type === "text") return { type: "text", text: String(part.text ?? "") };
  if (part.type === "image" && part.data) {
    return {
      type: "image",
      data: String(part.data),
      mimeType: part.mimeType || "image/png",
    };
  }
  return { type: "text", text: JSON.stringify(part) };
}

// A held-open streaming input: the process lives while it is open (config CLAUDE_BACKGROUND_TASKS).
function pushIterable() {
  const queue = [];
  let wake = null;
  let closed = false;
  return {
    push(value) {
      if (closed) return;
      queue.push(value);
      wake?.();
    },
    close() {
      closed = true;
      wake?.();
    },
    iterable: (async function* () {
      for (;;) {
        while (queue.length) yield queue.shift();
        if (closed) return;
        await new Promise((resolve) => (wake = resolve));
        wake = null;
      }
    })(),
  };
}

// The one user message toPrompt yields, as a value to push into a streaming input.
function userMessageOf(message, sessionId, uuid) {
  const text = typeof message === "string" ? message : message?.text || "";
  const images = (message?.images || []).filter((image) => image?.data);
  const pdfs = (message?.files || []).filter((file) => file?.data && file.mimeType === "application/pdf");
  const content = [
    ...images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mimeType || "image/png", data: String(image.data) } })),
    ...pdfs.map((file) => ({ type: "document", title: inertText(file.name || "file.pdf"), source: { type: "base64", media_type: "application/pdf", data: String(file.data) } })),
    { type: "text", text: text || (pdfs.length ? "(file)" : images.length ? "(image)" : "") },
  ];
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: sessionId(), ...(uuid ? { uuid } : {}) };
}

// uuid: the message's own id (a file checkpoint), which only streaming input can carry.
// A chat's permission mode (as in Claude Desktop's mode menu): «agent» is the old
// default, no prompts. In «auto», «ask» and «edits» Claude Code asks before a step it needs a permission
// for (canUseTool), and that becomes a yes/no card for the owner; no way to ask = denied.
// «خودکار» runs exactly as «بدون پرسیدن» used to (owner 2026-10-21: «خودکار باید مثل حالت فعلی باشه،
// به مشکل نخورن یهو بچه ها»): Claude Code asks nothing, and the app's guards and reviewers still apply.
// «بدون پرسیدن» is the same plus no guards at all in the owner's own chats (index.mjs ownerBypass).
export const PERMISSION_MODES = { agent: "bypassPermissions", plan: "plan", auto: "bypassPermissions", ask: "default", edits: "acceptEdits" };
// Modes that run like the old default: on the host with his own user, no Claude Code permission card.
export const runsFree = (mode) => ["agent", "auto"].includes(mode || "agent");

// The card is one sentence the owner reads at a glance; the literal command goes under «جزئیات» on
// the card (permissionDetail). Owner 2026-10-28, on a card that was a whole shell script: «:|».
// i18n-dynamic-start
const TOOL_ACTS = { Bash: "اجرای یک دستور در ترمینال", Write: "نوشتن فایل", Edit: "ویرایش فایل", NotebookEdit: "ویرایش notebook", WebFetch: "خواندن یک صفحهٔ وب", WebSearch: "جستجو در وب" };
// i18n-dynamic-end
export function permissionQuestion(name, input = {}) {
  const what = typeof input.description === "string" ? input.description.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  const tool = String(name).replace(/^mcp__[a-z0-9-]+__/, "");
  const file = typeof input.file_path === "string" || typeof input.notebook_path === "string" ? String(input.file_path || input.notebook_path).split("/").pop() : "";
  const act = TOOL_ACTS[tool] ? `${tr(TOOL_ACTS[tool])}${file ? ` ${file}` : ""}` : tr("اجرای ابزار {tool}", { tool });
  return tr("{act}{what}. اجازه می‌دهید؟", { act, what: what ? `: ${what}` : "" });
}
export function permissionDetail(name, input = {}) {
  return String(input.command || input.file_path || input.notebook_path || input.path || input.url || input.query || input.pattern || JSON.stringify(input)).slice(0, 4000);
}

// An MCP server's question to the owner (Claude Code elicitation): a sign-in link
// («وارد شدم» / «لغو») or each field of a form as its own card. ask(args) is asks.elicit(chatId, …)
// and resolves with { answered, answer, selected }. No ask (a chain the owner did not start): declined.
// i18n-dynamic-start
export const ELICIT_DONE = "وارد شدم";
export const ELICIT_CANCEL = "لغو";
const ELICIT_YES = "بله";
const ELICIT_NO = "خیر";
// i18n-dynamic-end
const picked = (answer) => String(answer?.selected?.length ? answer.selected[0] : answer?.answer || "");
export async function answerElicitation(request, ask) {
  if (typeof ask !== "function") return { action: "decline" };
  const once = (args) => Promise.resolve(ask(args)).catch(() => ({ answered: false }));
  const server = String(request?.displayName || request?.serverName || "MCP");
  const message = String(request?.title || request?.message || "").trim();
  const [done, cancel, yes, no] = [ELICIT_DONE, ELICIT_CANCEL, ELICIT_YES, ELICIT_NO].map((label) => tr(label));
  if (request?.mode === "url" && request.url) {
    // The link is on the card (args.link), not in the question text: the text is masked and
    // mirrored to Telegram, where a cut link would be useless.
    const answer = await once({
      question: tr("{server} می‌خواهد وارد شوید{message}. لینک ورود روی کارت همین سؤال در گفتگوست؛ بعد از ورود «{done}» را بزنید.", { server, message: message ? `: ${message}` : "", done }),
      header: tr("ورود MCP"),
      link: String(request.url),
      options: [{ label: done, description: tr("ورود در صفحهٔ باز شده تمام شد") }, { label: cancel, description: tr("بدون ورود ادامه بده") }],
    });
    return answer?.answered && ![cancel, ELICIT_CANCEL].includes(picked(answer)) ? { action: "accept" } : { action: "cancel" };
  }
  const schema = request?.requestedSchema || {};
  const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const content = {};
  for (const [field, spec] of Object.entries(properties)) {
    const title = String(spec?.title || spec?.description || field);
    const choices = Array.isArray(spec?.enum) ? spec.enum.map(String) : spec?.type === "boolean" ? [yes, no] : [];
    const answer = await once({
      question: `${server}${message ? ` — ${message}` : ""}\n\n${title}${required.has(field) ? "" : tr(" (اختیاری)")}`,
      header: tr("درخواست MCP"),
      ...(choices.length ? { options: choices.slice(0, 6).map((label) => ({ label })) } : {}),
    });
    if (!answer?.answered) return { action: "cancel" };
    const raw = picked(answer).trim();
    if (!raw) {
      if (required.has(field)) return { action: "decline" };
      continue;
    }
    // A typed answer to a choice must be one of the choices.
    if (Array.isArray(spec?.enum) && !spec.enum.map(String).includes(raw)) return { action: "decline" };
    if (spec?.type === "boolean") content[field] = raw === yes || raw === ELICIT_YES || /^(true|yes|1)$/i.test(raw);
    else if (spec?.type === "number" || spec?.type === "integer") {
      const value = Number(raw.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))));
      if (!Number.isFinite(value)) return { action: "decline" };
      content[field] = spec.type === "integer" ? Math.trunc(value) : value;
    } else content[field] = raw;
  }
  return { action: "accept", content };
}

// askTool (the chat's ask_owner tool): Claude Code's own AskUserQuestion becomes the owner's question
// card instead of a yes/no «may Claude run AskUserQuestion?» with its answers left empty.
export function askOwnerTool(approve, { askTool = null, emit = async () => {} } = {}) {
  return async (name, input, ctx = {}) => {
    // Plan mode ends with the plan in the answer, as before; approving it is the owner's next message.
    if (name === "ExitPlanMode") return { behavior: "deny", message: "Stay in plan mode: give the plan as your answer and stop." };
    if (name === "AskUserQuestion" && typeof askTool?.execute === "function") return canUseAskUserQuestion(input, askTool, { emit, toolUseID: ctx.toolUseID || null });
    if (typeof approve !== "function") return { behavior: "deny", message: "No one is here to approve this step." };
    const yes = await approve(permissionQuestion(name, input), { detail: permissionDetail(name, input) }).catch(() => "unanswered");
    // A card cut by a restart or a cancel is not a «no» (2026-10-21: «آخرین ابزارم را رد کردید» after
    // an install restarted the server under an open card).
    if (yes === "unanswered") return { behavior: "deny", message: "The owner's approval card closed without an answer (restart or cancel); he did NOT refuse. Ask again if the step is still needed, and never tell him he rejected it." };
    return yes === true ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "The owner did not allow this step. Do not retry it; say what you would need." };
  };
}

// AskUserQuestion has no answer surface under a headless SDK host but canUseTool. Each of
// its 1–4 questions goes through ask_owner (card, Telegram) one at a time, shown as an ask_owner call
// in the timeline (`emit`), and the picks go back in `answers` (question -> answer), the shape
// AskUserQuestion expects; the call is then allowed as already answered.
export async function canUseAskUserQuestion(input, askTool, { emit = async () => {}, toolUseID = null } = {}) {
  const answers = {};
  const base = toolUseID || randomUUID();
  let index = 0;
  for (const q of input?.questions || []) {
    const args = {
      question: q.question,
      options: (q.options || []).map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })),
      multiSelect: Boolean(q.multiSelect),
    };
    const callId = `${base}:ask:${index++}`;
    await emit({ type: "tool-call-started", callId, toolCall: mcpToolCall(ASK_TOOL, args) });
    let answer = { answered: false, reason: "no answer" };
    try {
      const text = (await askTool.execute(args))?.content?.[0]?.text;
      if (text) answer = JSON.parse(text);
    } catch {
      // no answer
    }
    await emit({ type: "tool-call-completed", callId, toolCall: { ...mcpToolCall(ASK_TOOL, args), result: answer } });
    // Nag guard (asks.mjs): answered a few minutes ago — the model gets that answer back.
    if (answer.duplicate) return { behavior: "deny", message: String(answer.reason || "") };
    answers[q.question] = answer.answered ? answer.answer || (answer.selected ?? []).join(", ") : "";
  }
  return { behavior: "allow", updatedInput: { ...input, answers } };
}

const SEED_MAX = 60_000; // ponytail: newest turns up to a fixed size; summarize if long chats need more

export function seedText(turns) {
  if (!Array.isArray(turns) || !turns.length) return "";
  const lines = turns
    .filter((t) => t && (t.role === "user" || t.role === "assistant") && typeof t.content === "string" && t.content.trim())
    .map((t) => `${t.role === "user" ? "User" : "You"}: ${t.content.trim()}`);
  let out = "";
  for (let i = lines.length - 1; i >= 0 && out.length + lines[i].length < SEED_MAX; i -= 1) out = `${lines[i]}\n\n${out}`;
  return out.trim();
}

export function withSeed(message, seed) {
  const note = `[This conversation started earlier; its session was lost, so here is the conversation so far. Continue from it — do not start over or say nothing has been asked.]\n${inertText(seed)}\n[End of earlier conversation. The new message follows.]\n\n`;
  if (typeof message === "string") return note + message;
  return { ...message, text: note + (message?.text || "") };
}

export function toPrompt(message, sessionId = () => "", uuid = null) {
  const text = typeof message === "string" ? message : message?.text || "";
  const images = (message?.images || []).filter((image) => image?.data);
  // A PDF the owner attached (attachments.mjs; text files are already inside the text).
  const pdfs = (message?.files || []).filter((file) => file?.data && file.mimeType === "application/pdf");
  if (!images.length && !pdfs.length && !uuid) return text;
  // Images and PDFs need streaming input: one user message with image and document blocks.
  const content = [
    ...images.map((image) => ({
      type: "image",
      source: { type: "base64", media_type: image.mimeType || "image/png", data: String(image.data) },
    })),
    ...pdfs.map((file) => ({
      type: "document",
      title: inertText(file.name || "file.pdf"),
      source: { type: "base64", media_type: "application/pdf", data: String(file.data) },
    })),
    { type: "text", text: text || (pdfs.length ? "(file)" : "(image)") },
  ];
  return (async function* () {
    yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: sessionId(), ...(uuid ? { uuid } : {}) };
  })();
}

// One question, one answer, no tools — for the change reviewers (review.mjs). The prompt quotes a
// requester's words and an agent's tool arguments, so it goes inert (no live "@path" or "/").
// images: [{ data: base64, mimeType }] for a question about pictures (design_critique).
export async function claudeOneShot({ apiKey, model = "sonnet", prompt, cwd = "/tmp", effort = "", egress = null, timeoutMs = 25_000, images = [] }) {
  if (!apiKey) throw new Error("Anthropic API key missing");
  const abort = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => abort.abort(), timeoutMs) : null;
  timer?.unref?.();
  let text = "";
  try {
    await loginGate(apiKey);
    if (abort.signal.aborted) throw new Error("timeout");
    text = await oneShotText(apiKey, model, prompt, cwd, effort, abort, egress, images);
  } catch (error) {
    if (abort.signal.aborted) throw new Error("timeout");
    throw error?.code ? error : oneShotError(String(error?.message || error));
  } finally {
    if (timer) clearTimeout(timer);
  }
  return text;
}
async function oneShotText(apiKey, model, prompt, cwd, effort = "", abort = null, egress = null, images = []) {
  let text = "";
  const baseEnv = claudeAuthEnv(apiKey);
  const env = hardenedEnv(egress ? accountEgressEnv(baseEnv, egress) : baseEnv, claudeSafetyFlags());
  for await (const msg of query({
    prompt: images.length ? toPrompt({ text: inertText(prompt), images }) : inertText(prompt),
    options: {
      ...(abort ? { abortController: abort } : {}),
      cwd,
      model: resolveModel(model),
      // A helper's effort (the auxiliary lane, work-lanes.mjs): sent only when one was given, so every
      // other caller of claudeOneShot keeps the CLI's own default for the model.
      ...(effort ? { effort } : {}),
      maxTurns: 1,
      tools: [],
      allowedTools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      systemPrompt: "Answer exactly as instructed in the user message.",
      env,
      ...claudeExecutableOption(),
    },
  })) {
    if (msg?.type === "result") {
      if (msg.subtype !== "success" || msg.is_error) throw oneShotError(String(msg.result || msg.subtype));
      text = msg.result || "";
    }
  }
  return text;
}
// A one-shot's failure carries the same code a chat run would: a refused login is auth_failed, so the
// caller can take the account out of routing and ask the next one (a colleague 2026-11-04: «ببر به بک‌لاگ»
// showed «OAuth session expired and could not be refreshed» from a signed-out account, again and again).
export function oneShotError(raw) {
  const message = String(raw).slice(0, 120);
  const code = (AUTH_THROWN.test(raw) || ACCESS_DISABLED.test(raw)) && !OAUTH_REFRESH_BUSY.test(raw) ? AUTH_FAILED_CODE : "";
  return Object.assign(new Error(message), code ? { code } : {});
}
