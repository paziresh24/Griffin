import { ASK_TOOL } from "./asks.mjs";
import { maskText, redactArgs, redactResult } from "./redact.mjs";
import { OWNER, PERSONA } from "./persona.mjs";
import { escalateReason, POD_READ_HINT, podReadOnly } from "./handoff.mjs";
import { consentText, normalizeConsent, readConsent } from "./consent-text.mjs";
import { tr } from "./i18n.mjs";
import { grantStep, stepGrant } from "./chat-plan.mjs";

// Code-level gate for irreversible tool calls. Applies to every run whose chain is not rooted
// in the owner (teammate coverage, scheduler, ops room, and — later — external peers): the
// call only executes after an explicit "yes" from the owner, bound to that one call and
// recorded in `approvals`. Unwatched roots (scheduler/ops) have nobody to answer, so asks
// auto-rejects and the call is refused. Owner-rooted runs are not gated (the owner is the
// principal and asked for no confirmations).

const DESTRUCTIVE_SQL =
  /\b(drop\s+(database|schema|table|view|role|user|function|index)|truncate\s|delete\s+from\s+\S+\s*;?\s*$|alter\s+table\s+\S+\s+drop|grant\s+|revoke\s+)/i;

// Only catastrophic shell — normal diagnostics (df, journalctl, kubectl get, …) stay free.
const DESTRUCTIVE_SHELL =
  /\b(rm\s+(-[a-zA-Z]*\s+)*\/(\s|$)|mkfs(\.|$)|wipefs|dd\s+.*\bof=\/dev\/|shutdown\b|reboot\b|poweroff\b|init\s+[06]\b|>\s*\/dev\/sd)/i;

// Lateral movement / credential hunting from a shell host: trying keys on other hosts, port sweeps,
// replaying cached auth or forging an auth-proxy header. A delegated read-only check once swept a
// whole /24, tried root keys on every host and spoofed the proxy's user header for 20 minutes
// instead of reporting the blocker.
// ponytail: regex heuristic, not a sandbox — the real fence is the tool quota.
const CREDENTIAL_HUNT =
  /(\bssh\b[^\n]*\s-i\s|\/dev\/tcp\/\$|\bnmap\b|\bmasscan\b|x-authentik|authentik_proxy|\.kube\/cache|\.ssh\/(m\/)?id_|ping\s+-c\s*1[^\n]*\{1\.\.254\}|seq\s+1\s+254)/i;

// A write straight to a CDN control plane from a shell (raw key + curl) skips the tool fence. Once,
// with no write tool on the CDN agent, a raw PATCH switched developer mode on for a whole domain
// after the owner had approved «respect origin headers» — the cache was off for two hours. The
// approval shows the exact call so the owner sees what will actually change.
// ponytail: regex heuristic over curl/httpie/requests, not a sandbox.
const CONTROL_PLANE = /\b(napi\.arvancloud\.ir|api\.nsin\.ir)\b/i;
const WRITE_VERB = /(-X\s*|--request[\s=]+|\bhttp\s+|requests\.|method\s*[=:]\s*["']?)(PUT|PATCH|POST|DELETE)\b/i;

// A git push or a forge API write from the shell skips the gitlab_mr/git_push fence the same way.
// A subtask once read an admin token from the secret store and pushed a partial clone to main:
// the commit dropped every file of a shared GitOps repository and the CD tool deleted what it
// described.
// ponytail: regex heuristic over git/curl, not a sandbox.
const GIT_PUSH = /\bgit\b[^\n;|&]*\spush\b[^\n;|&]*/i;
const FORGE_API_WRITE = /(\/api\/v4\/|api\.github\.com\/)\S*/i;

export function gitWrite(command) {
  const cmd = String(command || "");
  const push = cmd.match(GIT_PUSH);
  if (push) return tr("push به گیت: {command}", { command: push[0].trim().slice(0, 200) });
  const api = cmd.match(FORGE_API_WRITE);
  const verb = cmd.match(WRITE_VERB);
  if (api && verb) return tr("تغییر مستقیم API گیت: {method} {url}", { method: verb[2].toUpperCase(), url: api[0].slice(0, 160) });
  return null;
}

// A forge (GitLab/GitHub) API or push token is for the owner's own sessions. A chain rooted in a
// teammate, a peer, the scheduler or the ops room never needs one — the broker's git tools carry
// their own. After one admin token name was blocked, a peer chain read three OTHER forge tokens
// from the secret store — so the block matches the family of names, not one.
// ponytail: name heuristic; the push itself is still caught by gitWrite (+ the review gate).
const OWNER_ROOT_TOKEN = /git(lab|hub)[-_ ]?(superuser|admin|root|push|pat|api[-_ ]?token|token)|\bGIT(LAB|HUB)_TOKEN\b/i;

export function controlPlaneWrite(command) {
  const cmd = String(command || "");
  const host = cmd.match(CONTROL_PLANE);
  if (!host) return null;
  const verb = cmd.match(WRITE_VERB);
  const data = cmd.match(/(?:-d|--data(?:-raw|-binary)?|--json)[\s=]+('[^']*'|"(?:[^"\\]|\\.)*"|\S+)/);
  if (!verb && !data) return null;
  const method = verb ? verb[2].toUpperCase() : "POST";
  const path = (cmd.match(new RegExp(`${host[1].replace(/\./g, "\\.")}(/[^\\s"'?]*)`, "i")) || [])[1] || "";
  const body = data ? maskText(data[1].replace(/^['"]|['"]$/g, "")).slice(0, 300) : "";
  return { host: host[1].toLowerCase(), method, path, body };
}

export function isCredentialHunt(command) {
  return CREDENTIAL_HUNT.test(String(command || ""));
}

export function isDestructiveSql(sql) {
  return DESTRUCTIVE_SQL.test(String(sql || ""));
}

export function isDestructiveShell(command) {
  return DESTRUCTIVE_SHELL.test(String(command || ""));
}

// The secret manager's own admin plane (Infisical's instance-admin secret, bootstrap password, its
// database) is a back door around the tool fence. An owner-rooted chat with no tool for machine
// identities once read the instance-admin secret, dumped the bootstrap password and ran ~25 guessed
// queries on the secret manager's database — leaking admin credentials into chat events. Blocked for every caller, owner too:
// the supported path is infisical_machine_identity / infisical_* or reporting the gap.
// ponytail: name/regex heuristic, not a sandbox.
const SECRET_ADMIN_SHELL = /infisical-(instance-admin|db|secrets)\b|\bADMIN_PASSWORD\b|\binfisical\b[^\n]*\b(psql|pg_dump)\b/i;
// i18n-ignore-start: refusal reasons for the model
const BACKDOOR_REASON =
  "این مسیر پنل/دیتابیسِ ادمینِ Infisical است و بسته است. identity، عضویت پروژه و client secret را با infisical_machine_identity بساز؛ اگر کاری با ابزارها شدنی نیست، همین مانع را دقیق به درخواست‌کننده بگو.";

export function secretAdminBackdoor(name, args = {}) {
  const a = args || {};
  if (name === "pg_query" && (/infisical/i.test(String(a.name || "")) || String(a.database || "").toLowerCase() === "infisical")) return BACKDOOR_REASON;
  if ((name === "kube_secret" || name === "kube_exec" || name === "kube_copy_secret") && (String(a.namespace || "").toLowerCase() === "infisical" || /instance-admin|bootstrap/i.test(String(a.name || "")))) return BACKDOOR_REASON;
  if ((name === "debug_exec" || name === "ssh_exec") && SECRET_ADMIN_SHELL.test(String(a.command || a.cmd || ""))) return BACKDOOR_REASON;
  // A git server's pre-receive hook may reject a push that deletes many files unless the push says
  // allow-mass-delete. That escape hatch is the owner's own, by hand — never an agent's.
  if ((name === "debug_exec" || name === "ssh_exec") && /allow-mass-delete/i.test(String(a.command || a.cmd || ""))) {
    return `push با allow-mass-delete (دور زدن گارد حذف انبوه گیت‌لب) فقط کار دستی خود ${OWNER.nameFa} است؛ اگر حذف انبوه لازم است همین را دقیق به او بگو.`;
  }
  return null;
}
// i18n-ignore-end

// Applied to every run, whatever the caller (see secretAdminBackdoor).
export function fenceBackdoors(tools, { chatId, store = null, caller = "?" } = {}) {
  const out = { ...tools };
  for (const name of Object.keys(out)) {
    const tool = out[name];
    if (!tool?.execute) continue;
    const inner = tool.execute.bind(tool);
    out[name] = {
      ...tool,
      async execute(args) {
        const reason = secretAdminBackdoor(name, args);
        if (!reason) return inner(args);
        store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "blocked", detail: reason });
        return refused(reason);
      },
    };
  }
  return out;
}

// broker DEBUG_HOSTS by address (ssh_exec takes an address, debug_exec a name).
// This install's own servers (GRIFFIN_OWN_HOSTS, comma-separated) and the sandbox aliases.
const ownHosts = () => new Set(["griffin", "debug", "capsule", ...String(process.env.GRIFFIN_OWN_HOSTS || "").split(",").map((h) => h.trim()).filter(Boolean)]);

// An address the way ssh resolves it (audit Critical-6): «127.0.0.1», «localhost», «0», a decimal
// (3232291886) or hex (0xc0a8dc2e) IPv4, a trailing dot or a short alias all reach Griffin's own
// boxes while missing the literal OWN_HOSTS strings. -> "loopback" | dotted IPv4 | the lowered name.
export function sshHostKey(raw) {
  let host = String(raw || "").trim().toLowerCase().replace(/\.+$/, "");
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (/^(localhost|localhost\.localdomain|ip6-localhost|ip6-loopback|::1?|0:0:0:0:0:0:0:[01])$/.test(host) || host.endsWith(".localhost")) return "loopback";
  const v4mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host);
  if (v4mapped) host = v4mapped[1];
  // inet_aton forms: 1-4 parts, each decimal, 0x-hex or 0-octal; the last part fills the remaining bytes.
  const parts = host.split(".");
  if (parts.length <= 4 && parts.every((p) => /^(0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/.test(p))) {
    const nums = parts.map((p) => (p.startsWith("0x") ? parseInt(p, 16) : p.length > 1 && p.startsWith("0") ? parseInt(p, 8) : Number(p)));
    const last = nums.pop();
    if (nums.every((n) => n <= 255) && last < 2 ** (8 * (4 - nums.length))) {
      const value = nums.reduce((acc, n, i) => acc + n * 2 ** (8 * (3 - i)), 0) + last;
      const dotted = [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");
      return dotted.startsWith("127.") || dotted === "0.0.0.0" ? "loopback" : dotted;
    }
  }
  return host;
}
// ssh_exec accepts the install's SSH_HOST_ALIASES (broker ssh.mjs: "name=host[:port],…"): resolve
// a name the same way before the own-host check, so an alias that points at Griffin's own servers
// still asks like the IP it names.
function sshAliasHost(raw, env = process.env) {
  const host = String(raw || "").trim().toLowerCase();
  const spec = env.GRIFFIN_SSH_HOST_ALIASES || "";
  for (const item of spec.split(",")) {
    const eq = item.indexOf("=");
    if (eq <= 0 || item.slice(0, eq).trim().toLowerCase() !== host) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]{0,252})(?::(\d{1,5}))?$/.exec(item.slice(eq + 1).trim());
    if (m) return m[1];
  }
  return raw;
}

// The owner's kubeconfig on the bastions is readable by the griffin user (/home/griffin/.kube/owner):
// a plain ssh_exec read of it is a full cluster-admin credential, so it is never free.
const OWNER_KUBECONFIG = /\.kube\/owner\b|kube\/owner\b|KUBECONFIG=\S*owner/;

// Changes to shared infrastructure that cannot be taken back by the agent itself.
// i18n-dynamic-start
const NEEDS_APPROVAL = new Map([
  ["mikrotik_forward_add", "باز کردن پورت روی روتر"],
  ["mikrotik_address_list_add", "تغییر address-list روتر"],
  ["mikrotik_set_enabled", "روشن/خاموش کردن قاعدهٔ روتر"],
  ["mikrotik_remove", "حذف قاعدهٔ روتر"],
  ["infisical_upsert", "نوشتن/بازنویسی secret در Infisical"],
  ["infisical_machine_identity", "ساخت machine identity در Infisical یا عضو کردنش در یک پروژه"],
  ["infisical_create_project", "ساخت پروژهٔ Infisical"],
  ["gitlab_project_member", "دادن نقش (Reporter/Developer) به یک کاربر روی پروژهٔ گیت‌لب"],
  ["kube_copy_secret", "کپی secret بین کلاسترها"],
  ["kube_create", "ساختن یک آبجکت در کلاستر"],
  ["kube_delete", "حذف یک آبجکت از کلاستر"],
  ["kube_exec", "اجرای دستور داخل پاد"],
  ["cnpg_retry_bootstrap", "حذف Jobهای bootstrap دیتابیس"],
  ["arvan_dns_create", "ساخت رکورد DNS آروان"],
  ["arvan_dns_delete", "حذف رکورد DNS آروان"],
  ["arvan_page_rule_create", "ساخت page rule آروان"],
  ["vcenter_vm_create", "ساخت ماشین مجازی روی vCenter"],
  ["nsin_dns_create", "ساخت رکورد DNS انسین"],
  ["nsin_dns_update", "تغییر رکورد DNS انسین"],
  ["nsin_dns_delete", "حذف رکورد DNS انسین"],
  ["nsin_rule_toggle", "روشن/خاموش کردن قاعدهٔ لبهٔ انسین"],
  ["nsin_developer_mode", "تغییر developer mode انسین"],
  ["nsin_ssl_issue", "صدور گواهی انسین"],
  ["jobs_delete", "حذف جاب"],
]);
// i18n-dynamic-end

// i18n-ignore-start: refusal reason for the model
const ROOT_TOKEN_REASON =
  `توکن گیت‌لب مالِ خودِ ${OWNER.nameFa} است و در این زنجیره خوانده/استفاده نمی‌شود (هیچ توکن دیگری هم جایگزینش نیست). برای تغییر ریپو از MR (gitlab_propose) استفاده کن یا مانع را به درخواست‌کننده بگو.`;
// i18n-ignore-end

// The install's own control plane: a call that can make Griffin run a program (an MCP stdio server),
// send a vault key to a URL it names (an engine, an incident source, an STT/config URL) or reroute its
// traffic (a proxy, a bot). Free in the owner's clean chats (they are not guarded at all); asked for
// in a guarded one — his chat holding someone else's words, an auto-made feedback chat — instead of
// running on that text's say-so (audit Critical-5). Not in classify: reviewers never see these.
export function controlVerdict(name, args = {}) {
  const a = args || {};
  if (name === "mcp_server_add") return { approve: tr("افزودن سرور MCP به این نصب") };
  if (name === "incident_source_set") return { approve: tr("تغییر منبع داده/هشدار (آدرس و کلیدش)") };
  if (name === "engine_manage" && ["add", "update", "signin", "remove"].includes(a.action)) return { approve: tr("تغییر موتورهای هوش مصنوعی ({action})", { action: a.action }) };
  if (name === "connection_manage" && ["update", "add_bot", "remove", "set_proxy"].includes(a.action)) return { approve: tr("تغییر اتصال‌های پیام‌رسان/پروکسی ({action})", { action: a.action }) };
  if (name === "app_settings_set" && a.config && typeof a.config === "object" && Object.keys(a.config).length) return { approve: tr("تغییر تنظیمات برنامه: {keys}", { keys: Object.keys(a.config).slice(0, 6).join(tr("، ")) }) };
  return null;
}

// -> null (free) | { block: reason } | { approve: reason }
export function classify(name, args = {}) {
  if ((name === "infisical_get" || name === "infisical_list") && OWNER_ROOT_TOKEN.test(`${args?.path || ""} ${args?.name || ""} ${args?.search || ""}`)) {
    return { block: ROOT_TOKEN_REASON };
  }
  if (name === "pg_query") {
    if (isDestructiveSql(args?.sql)) return { block: "SQL مخرب (DROP/TRUNCATE/DELETE بدون شرط/GRANT …) اجازه ندارد" }; // i18n-ignore: reason for the model
    return args?.write ? { approve: tr("اجرای SQL نوشتنی") } : null;
  }
  if (name === "debug_exec") {
    const command = args?.command || args?.cmd;
    if (isDestructiveShell(command)) return { block: "دستور مخرب (rm ریشه، mkfs، reboot …) اجازه ندارد" }; // i18n-ignore: reason for the model
    if (isCredentialHunt(command)) return { block: "اسکن شبکه / امتحان کلید SSH / گشتن دنبال کریدنشیال اجازه ندارد — مانع را دقیق گزارش کن (برای داخل پاد: kube_exec)" }; // i18n-ignore: reason for the model
    if (OWNER_ROOT_TOKEN.test(String(command || ""))) return { block: ROOT_TOKEN_REASON };
    const git = gitWrite(command);
    if (git) return { approve: git };
    const write = controlPlaneWrite(command);
    if (write) {
      const who = write.host.includes("arvan") ? tr("آروان") : tr("انسین");
      return { approve: tr("تغییر مستقیم API {provider} با کلید خام: {method} {path}", { provider: who, method: write.method, path: write.path }) + (write.body ? ` — ${write.body}` : "") };
    }
    // The sandbox is disposable; any other configured host is a real server.
    if (args?.host && args.host !== "sandbox") return { approve: tr("اجرای دستور روی میزبان «{host}»", { host: args.host }) };
    return null;
  }
  if (name === "ssh_exec") {
    const command = args?.command || "";
    if (isDestructiveShell(command)) return { block: "دستور مخرب (rm ریشه، mkfs، reboot …) اجازه ندارد" }; // i18n-ignore: reason for the model
    if (isCredentialHunt(command)) return { block: "اسکن شبکه / امتحان کلید SSH / گشتن دنبال کریدنشیال اجازه ندارد" }; // i18n-ignore: reason for the model
    if (OWNER_ROOT_TOKEN.test(command)) return { block: ROOT_TOKEN_REASON };
    // Griffin's own servers (the app host, the debug node, the old capsule): the same question as
    // debug_exec there, whoever the user (security audit 2026-10-29: ssh_exec to the app host was free while
    // debug_exec host "griffin" asked).
    if (OWNER_KUBECONFIG.test(command)) return { approve: tr("خواندن/استفاده از kubeconfig مالک (griffin-owner) روی bastion") };
    const host = sshHostKey(sshAliasHost(args?.host));
    if (host === "loopback" || ownHosts().has(host) || ownHosts().has(host.replace(/\.(local|lan|internal|localdomain|home\.arpa)$/, ""))) return { approve: tr("اجرای دستور با SSH روی سرور خودِ گریفین ({host})", { host: args?.host }) };
    // The user griffin is read-only by construction (no sudo but docker ps/logs, no write to anyone's
    // files), so asking added nothing. Another user asks.
    if (!args?.user || args.user === "griffin") return null;
    return { approve: tr("اجرای دستور با SSH روی {user}@{host}", { user: args.user, host: args?.host || "?" }) };
  }
  // A Kubernetes Secret's decoded value goes to the model (and its provider): never free outside the
  // owner's own chats (security audit 2026-10-29); the owner's chats are not gated at all.
  if (name === "kube_secret") return { approve: tr("خواندن مقدار secret {namespace}/{name} روی {cluster}", { namespace: args?.namespace || "?", name: args?.name || "?", cluster: args?.cluster || "?" }) };
  if (name === "gitlab_mr") return args?.action === "merge" ? { approve: tr("merge کردن MR") } : args?.action === "close" ? { approve: tr("بستن MR") } : null;
  if (name === "gitlab_pipeline") return args?.playJob || args?.retryFailed ? { approve: tr("اجرای job پایپ‌لاین") } : null;
  if (name === "infisical_machine_identity") {
    return { approve: args?.membershipOnly ? tr("عضو کردن machine identity موجود در یک پروژهٔ دیگر Infisical (بدون ساخت secret)") : tr("ساخت machine identity و client secret در Infisical و ذخیره‌اش در پروژه") };
  }
  if (name === "arvan_cache_purge") {
    // A full-cache purge sends the whole domain's traffic to the origin cold — on this platform
    // that killed the site for hours (owner, 2026-09-28). The approval question carries the
    // warning so the owner decides with the consequence in front of them.
    if (args?.scope === "all") return { approve: tr("پاک‌کردن «کل کش» دامنهٔ {domain} — سایت تا چند ساعت زیر بار سردِ اورجین ممکن است از دست برود", { domain: args?.domain || "" }).replace(/\s{2,}/g, " ") };
    return null;
  }
  if (name === "mikrotik_exec") {
    // A RouterOS console line: reading is free, anything that writes to a production router is
    // the owner's call.
    const command = String(args?.command || "");
    return routerReadOnly(command) ? null : { approve: tr("دستور روی روتر {router}", { router: args?.router || "" }).trim() };
  }
  if (name === "mikrotik_api") {
    return routerApiReadOnly(args?.command, args?.args) ? null : { approve: tr("دستور API روی روتر {router}", { router: args?.router || "" }).trim() };
  }
  // Deleting is not creating (2026-10-29, freeturn-monitor): every call names its one object, has
  // no scope (scopeOf) so a yes is never learned for a namespace, and no colleague passes it on
  // their own namespace — only the owner's yes or a full-access grant (index.mjs skips the gate).
  if (name === "kube_delete") return { approve: tr("حذف {kind} {name} در namespace «{namespace}» (کلاستر {cluster})", { kind: args?.kind || tr("آبجکت"), name: args?.name || "?", namespace: args?.namespace || "?", cluster: args?.cluster || "?" }) };
  const reason = NEEDS_APPROVAL.get(name);
  return reason ? { approve: tr(reason) } : null;
}

// Every line of the console command only reads. A GET-only /tool fetch that keeps nothing on the
// router's disk is a read too — asking the owner to approve a health check (2026-09-23, five
// times in an hour) is exactly the noise that buries the questions that matter.
export function routerReadOnly(command) {
  const lines = String(command || "").split(/[;\n]/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return false;
  return lines.every((line) => {
    if (/\b(add|set|remove|enable|disable|unset|move|reset|reboot|shutdown|import|run|upgrade)\b/i.test(line)) return false;
    if (/\bfile\s*=/i.test(line)) return false; // print/export file=… writes to the router's disk
    if (/\/tool\s*\/?\s*fetch\b/i.test(line)) {
      return (
        !/\b(dst-path|upload)\s*=/i.test(line) &&
        !/http-method\s*=\s*(post|put|patch|delete)/i.test(line) &&
        /(keep-result\s*=\s*no|as-value|output\s*=\s*(user|none))/i.test(line)
      );
    }
    // `:put` only echoes; write verbs were already refused above. `[/ip/route/find]` ends in `]`.
    if (/^:put\b/i.test(line)) return true;
    return /(^|\s|\/)(print|get|monitor|export|find|ping|traceroute)(\s|$|\])/i.test(line);
  });
}

export function routerApiReadOnly(command, args = []) {
  const cmd = String(command || "").trim();
  if (!/^\/[a-z0-9-/]+$/i.test(cmd)) return false;
  if (!/\/(print|getall|ping)$/i.test(cmd) && cmd.toLowerCase() !== "/ping") return false;
  const list = Array.isArray(args) ? args : [];
  for (const w of list) {
    const s = String(w || "");
    if (/^=(file|dst-path|upload)=?/i.test(s)) return false;
  }
  return true;
}

// Every typed answer is read by consent-text.mjs (Persian and English, letter variants, emoji):
// yes / no / other, plus whether it asks something back. A hold («صبر کن», «فعلاً», «wait», «not yet»)
// is a no (audit 2026-12, بخش ۲ High-6), and so is «متوفقف شو» — the owner's live typo of «stop»
// (2026-09-29).

// A typed reply that is a question or «I don't understand» is not a «no» (2026-12-01: a colleague answered
// «نفهمیدم چی میگی؟» / «نمی فهمم یعنی چی» to jargon cards and the step stayed closed for good).
export function isClarification(reply) {
  const r = readConsent(reply);
  return r.kind !== "no" && r.question;
}

// Consent on a yes/no card in the owner's own words: anything that is not a no counts — owners
// answer «مرج کن», «تأیید — مرج شود», «دوباره تأیید می‌کنم» and none of those matched the literal
// yes-list (2026-09-29: one merge approval was therefore re-asked seven times). It answers that one
// card only. An answer that is itself a question, or only quotes someone, blesses nothing.
export function consentOf(conf) {
  if (typeof conf === "string") conf = { answered: true, answer: conf };
  // Only a real answer can consent: an unanswered or cancelled question (answered:false) is never
  // a yes, whatever stringifying its payload happens to produce.
  if (!conf || conf.answered !== true) return false;
  const s = String(conf.answer || "").trim();
  const selected = Array.isArray(conf.selected) ? conf.selected : [];
  if (!s && !selected.length) return false;
  const typed = readConsent(s);
  if (typed.kind === "no" || selected.some((x) => consentText(x) === "no")) return false;
  if (selected.some((x) => consentText(x) === "yes")) return true;
  if (!s) return false;
  return typed.kind === "yes" || (!typed.question && Boolean(typed.text));
}

/** A strict yes: a yes button or a clear typed consent — never «anything not a no». */
export function isYes(answer) {
  const s = String(answer?.answer || answer || "").trim();
  if (!s) return false;
  const kind = consentText(s);
  if (kind === "no") return false;
  if (Array.isArray(answer?.selected) && answer.selected.some((x) => consentText(x) === "yes")) return true;
  return kind === "yes";
}

// Questions the guard itself sends. A yes to one of them is the decision for THAT scope only; it
// must not also become a «blessing» for the chain's next gated call, which a parallel call of
// another scope then spent (2026-10-21: a yes for one cluster's gitlab-runner ran another cluster's monitoring,
// and that cluster's question was asked twice).
// The guard's memory below lives as long as the process: each map keeps at most GUARD_STATE_CAP
// entries, the one written longest ago dropped first. Every entry's own TTL is still checked where
// it is read, so a dropped one only means one more question to the owner.
const GUARD_STATE_CAP = 5000;
class Bounded extends Map {
  set(key, value) {
    super.delete(key);
    super.set(key, value);
    if (this.size > GUARD_STATE_CAP) this.delete(this.keys().next().value);
    return this;
  }
}
const guardAsked = new Bounded(); // masked question -> askedAt

// detail: the literal call (a shell command), shown folded under the question on the card.
export async function confirmWithOwner(store, asks, chatId, question, { detail = null } = {}) {
  const safeDetail = detail ? maskText(String(detail)) : null;
  const args = { question, options: [{ label: tr("بله") }, { label: tr("نه") }], via: "guard", ...(safeDetail ? { detail: safeDetail } : {}) };
  const callId = `guard-${Date.now()}`;
  // The question embeds a detail of the gated call — pg_query write SQL and
  // infisical_upsert values carry credentials, so the mirrored events get the same masking.
  const safeQuestion = maskText(question);
  guardAsked.set(safeQuestion, Date.now());
  store?.appendEvent?.(chatId, null, "tool.started", { callId, name: ASK_TOOL, args: { ...args, question: safeQuestion } });
  const conf = await asks.confirm(chatId, { question: safeQuestion, ...(safeDetail ? { detail: safeDetail } : {}) });
  store?.appendEvent?.(chatId, null, "tool.done", { callId, name: ASK_TOOL, args: { ...args, question: safeQuestion }, result: conf });
  return conf;
}

// The owner's answer to one gated call holds for the whole chain for a while. Without it the
// agent re-asked the very same command seconds after a "no" (seen 2026-09-23: three identical
// router questions denied within 13 s) and parallel identical calls each sent their own question.
const DECISION_TTL_MS = 6 * 60 * 60 * 1000;
const decisions = new Bounded(); // `${root}\0${tool}\0${args}` -> { yes, conf, at }
const inflight = new Map(); // same key -> Promise<conf> while the owner is being asked
// A gated call whose question died with its run (stale kill, cancel) was NOT re-askable from
// cache — so every task retry minted the same question again (2026-09-27: "git push بزنم؟" five
// times over three hours, each phrased slightly differently by the model). Remember the ask
// itself: within the window, a repeat is refused with a report-back instruction instead of
// buzzing the owner again.
const UNANSWERED_TTL_MS = 45 * 60 * 1000;
const unanswered = new Bounded(); // key -> askedAt

// Bridge from a model-level ask_owner to the code-level guard (2026-09-28: an Arvan DNS create
// was approved through ask_owner, then the guard asked the owner the same thing again). When the
// owner answers an approval-style question in a chain, the next guarded call in that chain is
// covered — one use, short window, audited as "blessed". A "no" vetoes the next ask the same way
// instead of buzzing the owner twice for one refusal.
const BLESSING_MS = Math.max(0, Number(process.env.GRIFFIN_GUARD_BLESSING_MS) || 10 * 60 * 1000);
const blessings = new Bounded(); // rootChatId -> { until, question, answer }
const vetoes = new Bounded(); // rootChatId -> { until, question }

// Owner's standing rule (2026-09-29, live case: a peer request's secret rewrite the agent wanted
// to run itself): work the requester's side could do itself gets a method card, not our execution.
// Prompt text alone did not hold — the rule was in the very request and the model still executed —
// so the FIRST gated attempt in a peer-rooted chain is refused with that instruction, and only the
// retry (the model insisting) reaches the owner. GRIFFIN_GUARD_PEER_CARD=off disables.
const PEER_CARD = process.env.GRIFFIN_GUARD_PEER_CARD !== "off";
const peerCards = new Bounded(); // decisionKey -> firstAttemptAt

// The agent tends to write `intent` once and drop it on the next calls (e.g. the same secrets moved
// to a new folder = a new scope = a new question). The chain's last plain sentence carries over.
const INTENT_MS = 60 * 60 * 1000;
const intents = new Bounded(); // rootChatId -> { text, at }

// A chain is peer-rooted when the ROOT chat's caller is a peer agent (a delegated subtask carries
// its own caller, so only the root answers "whose request is this?"). Test stores without getChat
// simply say no.
function opsRooted(store, chatId) {
  try {
    const root = store?.rootChatId?.(chatId) || chatId;
    return store?.getChat?.(root)?.caller === "ops";
  } catch {
    return false;
  }
}

function peerRooted(store, chatId) {
  try {
    const root = store?.rootChatId?.(chatId) || chatId;
    return String(store?.getChat?.(root)?.caller || "").startsWith("peer:");
  } catch {
    return false;
  }
}

function peerTrust(store, chatId) {
  try {
    const root = store?.getChat?.(store?.rootChatId?.(chatId) || chatId);
    const caller = String(root?.caller || "");
    return caller.startsWith("peer:") ? store?.getKv?.(`peertrust:${caller.slice(5)}`) || null : null;
  } catch {
    return null;
  }
}

// Only yes/no-shaped questions bless: several substantive options are a clarification, and an
// unrelated "بله" to one of those must never approve the next guarded call.
function approvalShaped(options) {
  const labels = (Array.isArray(options) ? options : []).map((o) => String(o?.label ?? o ?? "").trim());
  if (!labels.length || labels.length > 3) return false;
  return labels.some((label) => consentText(label) === "no");
}

// The owner typing an order in a chain he did not start (a colleague's or a peer's chat) is his yes:
// «دسترسی بهش بده» and «میشه دسترسی بدی بهشون؟» were followed by approval cards and the reviewers
// called it «ادعای نقل‌شده» (2026-10-21, 8e1ce443). For 30 minutes the chain's gated calls of the
// first kind it covers run, each recorded as owner-ordered and learned like a yes. It was every gated
// call of the chain, so a «بله» typed for one change also ran an unrelated merge or DNS write; now the
// first gated tool after the order claims it, and another tool asks as usual.
// An order is a clear consent (consent-text.mjs, Persian or English) or an action verb; a question
// counts only as a polite request («میشه … بدی؟», "can you merge it?"), never «بله؟» or «مرجش کردی؟»;
// a bare «بله» inside a longer message is not one.
const ORDER_MS = 30 * 60 * 1000;
const orders = new Bounded(); // rootChatId -> { until, text, tool }
const ORDER_RE = /(?<![\p{L}])(بده|بدی|بدید|بکن|بکنی|بکنید|بزن|بزنی|بزنید|بساز|بسازی|بسازید|انجام|اعمال|مرج|مرجش|مرج کن|ادامه بده|حلش کن|درستش کن|ببرش|برو جلو)(?![\p{L}])/u;
const EN_ORDER_RE = /^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:go ahead|do it|give|grant|merge|deploy|apply|run|fix|build|create|add|push|proceed|continue|approve|restart|install|enable|set up)\b/;
const POLITE_RE = /^(?:می\s*شه|می\s*تونی|می\s*تونید|لطفا|(?:can|could|would|will) you\b)/u;
export function isOwnerOrder(text) {
  const r = readConsent(text);
  if (r.kind !== "other") return r.kind === "yes";
  const n = normalizeConsent(r.text);
  if (r.question && !POLITE_RE.test(n)) return false;
  return ORDER_RE.test(n) || EN_ORDER_RE.test(n);
}
export function noteOwnerOrder(store, chatId, text) {
  const s = String(text || "").trim();
  const root = store?.rootChatId?.(chatId) || chatId;
  if (consentText(s) === "no") orders.delete(root); // «stop», «نکن» takes a live order back
  if (!isOwnerOrder(s)) return false;
  orders.set(root, { until: Date.now() + ORDER_MS, text: s.slice(0, 300), tool: null });
  vetoes.delete(root);
  return true;
}
/** The owner's live order in this chain for `tool`; the first tool to ask for it claims it. */
export function ownerOrder(store, chatId, tool = null) {
  const root = store?.rootChatId?.(chatId) || chatId;
  const o = orders.get(root);
  if (!o || Date.now() >= o.until) return null;
  if (tool) {
    if (o.tool && o.tool !== tool) return null;
    o.tool = tool;
  }
  return o;
}

/** Call when the owner settles an ask in a chat (wired from asks.onSettled). */
export function noteOwnerAnswer(store, chatId, { question = "", answer = "", selected = [], options = null } = {}) {
  if (!BLESSING_MS) return;
  for (const [q, at] of guardAsked) if (Date.now() - at > 24 * 3600_000) guardAsked.delete(q);
  if (guardAsked.has(maskText(String(question || "")))) return;
  const root = store?.rootChatId?.(chatId) || chatId;
  const text = String(question || "");
  const opts = options === null ? [{ label: "بله" }, { label: "نه" }] : options; // i18n-ignore: compared as consent words
  if (!approvalShaped(opts)) return; // clarification answers never bless or veto
  if (consentOf({ answered: true, answer, selected })) {
    blessings.set(root, { until: Date.now() + BLESSING_MS, question: text.slice(0, 300), answer: String(answer || "") });
    vetoes.delete(root);
  } else {
    vetoes.set(root, { until: Date.now() + BLESSING_MS, question: text.slice(0, 300) });
    blessings.delete(root);
  }
}

// The model rephrases shell commands between retries ("cd /x && git push" → "timeout 60 git -C
// /x push"), and an exact-string cache key treated each phrasing as a brand-new question. Trim
// the wrappers so logically identical commands share one decision.
function normalizeCommand(text) {
  let s = String(text || "");
  s = s.replace(/^\s*timeout\s+[\d.]+\s+/i, "");
  s = s.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|\S+)\s+)+/, ""); // VAR=x git …
  s = s.replace(/\s+/g, " ").trim();
  const cd = s.match(/^cd\s+(\S+)\s*&&\s*([\s\S]*)$/i);
  if (cd && /^git\b/i.test(cd[2])) s = cd[2].replace(/^git\b/i, `git -C ${cd[1]}`);
  return s;
}

function canonicalArgs(name, args) {
  const src = { ...(args || {}) };
  for (const key of ["command", "cmd", "sql"]) {
    if (typeof src[key] === "string") src[key] = normalizeCommand(src[key]);
  }
  return src;
}

// One owner answer covers a whole target for the chain, not one exact command. 2026-10-05: an
// in-pod connectivity test asked five times (nc → /dev/tcp → node → python), five Infisical keys
// under one path asked three times — the owner stopped reading and pressed «بله» on all of them.
function scopeOf(name, args) {
  const a = args || {};
  if (name === "kube_exec" || name === "kube_create") return { cluster: a.cluster, namespace: a.namespace };
  if (name === "infisical_upsert") return { projectId: a.projectId, environment: a.environment, path: a.path };
  if (name === "infisical_get") return { projectId: a.projectId };
  if (name === "pg_query" && a.write) return { cluster: a.cluster, namespace: a.namespace, name: a.name, database: a.database };
  // Page rules under one host + first path segment are one change to the owner; the agent tried
  // several source rules to copy from and each one used to be a new question.
  // ponytail: the source rule is not part of the scope; key on its load_balancer if a path ever mixes origins.
  if (name === "arvan_page_rule_create") return { domain: a.domain, prefix: pageRulePrefix(a.url) };
  // Read-only shell steps on one host: one yes for the host (2026-10-21, 76d2e08a: uptime, docker logs,
  // list-timers and ps on host griffin were four questions). A command that may change something
  // keeps its own question.
  if (name === "debug_exec" || name === "ssh_exec") {
    const cmd = String(a.command || a.cmd || "");
    if (!cmd || gitWrite(cmd) || controlPlaneWrite(cmd) || SHELL_CHANGE.test(quietRedirects(cmd))) return null;
    return { host: a.host || "sandbox" };
  }
  return null;
}

const SHELL_CHANGE = /\b(rm|mv|cp|dd|tee|chmod|chown|kill|pkill|reboot|shutdown|sed\s+-i|kubectl\b[^\n]*\b(apply|delete|patch|edit|scale|replace|create|annotate|label|drain|cordon|rollout)|helm\s+(install|upgrade|uninstall|rollback)|systemctl\s+(restart|stop|start|disable|enable|reload|kill|mask)|docker\s+(compose\s+\S*\s*)?(rm|stop|restart|kill|up|down|push|rmi|prune|update|exec)|psql|mysql|curl\b[^\n]*-(X|d)\b)|>/i;

// `2>&1`, `2>/dev/null`, `&>/dev/null` write nothing; counting their `>` as a change kept every
// read-only step on one host out of the per-host yes (2026-12-01, chat 5d3afd99: 61 separate cards
// for ssh_exec reads on the app host, almost all `… 2>/dev/null | head`).
export function quietRedirects(cmd) {
  return String(cmd || "").replace(/\d*>&\d+/g, " ").replace(/(?:&|\d)?>>?\s*\/dev\/null\b/g, " ");
}

function pageRulePrefix(url) {
  const m = /^https?:\/\/([^/]+)\/([^/*?]*)/i.exec(String(url || ""));
  return m ? `${m[1].toLowerCase()}/${m[2]}` : String(url || "");
}

function scopeLabel(name, args) {
  const a = args || {};
  if (name === "kube_exec") return tr("هر دستوری داخل پادهای namespace «{namespace}» (کلاستر {cluster})", { namespace: a.namespace, cluster: a.cluster });
  if (name === "kube_create") return tr("ساختن آبجکت‌های یک‌باره (Job، Pod تست، Backup…) در namespace «{namespace}» (کلاستر {cluster})", { namespace: a.namespace, cluster: a.cluster });
  if (name === "infisical_upsert") return tr("نوشتن secret در Infisical پروژهٔ «{project}»، {environment}، مسیر {path}", { project: a.projectId, environment: a.environment || "prod", path: a.path || "/" });
  if (name === "infisical_get") return tr("خواندن سکرت‌های Infisical پروژهٔ «{project}»", { project: a.projectId });
  if (name === "pg_query") return tr("SQL نوشتنی روی دیتابیس {database} در {name} (namespace «{namespace}»، {cluster})", { database: a.database || "postgres", name: a.name, namespace: a.namespace, cluster: a.cluster });
  if (name === "debug_exec" || name === "ssh_exec") return tr("دستورهای فقط‌خواندنی روی سرور «{host}»", { host: a.host || "sandbox" });
  if (name === "arvan_page_rule_create") return tr("ساخت page rule آروان زیر {prefix}… با کپی تنظیمات ruleهای موجود همین مسیر", { prefix: pageRulePrefix(a.url) });
  return "";
}

function decisionKey(store, chatId, name, args) {
  const root = store?.rootChatId?.(chatId) || chatId;
  let raw;
  try {
    raw = JSON.stringify(scopeOf(name, args) || canonicalArgs(name, args));
  } catch {
    raw = String(args);
  }
  return `${root}\u0000${name}\u0000${raw}`;
}

// A yes is learned, not spent (owner 2026-10-21: «نمیخواستم برا هرکاری از من دسترسی بخواد. فقط
// میخواستم بفهمه باید چیکار کنه و هی رشد کنه» — ~140 approvals in a week, 90% «بله», mostly the same
// namespace/project for the same person). A yes on a scoped call (scopeOf) is kept in kv `grants`
// for that requester and that scope, for good: the next chain of the same person doing the same kind
// of thing there runs without asking. A «نه» is not learned (the 6h decision cache still holds it).
// ponytail: grants never expire and have no UI; delete kv `grants` (or a key in it) to revoke.
function requesterOf(store, chatId) {
  try {
    const root = store?.getChat?.(store?.rootChatId?.(chatId) || chatId);
    const caller = String(root?.caller || "");
    if (!caller) return "";
    return caller === "team" ? (root?.person_id ? `person:${root.person_id}` : "") : caller;
  } catch {
    return "";
  }
}

function grantKey(store, chatId, name, args) {
  const scope = scopeOf(name, args);
  const who = requesterOf(store, chatId);
  if (!scope || !who) return "";
  return `${who}\u0000${name}\u0000${JSON.stringify(scope)}`;
}

export function learnedGrant(store, chatId, name, args) {
  const key = grantKey(store, chatId, name, args);
  return key ? store?.getKv?.("grants")?.[key] || null : null;
}

export const GRANTS_CAP = 1000;
function learnGrant(store, chatId, name, args, question) {
  const key = grantKey(store, chatId, name, args);
  if (!key || !store?.setKv) return;
  const all = store.getKv?.("grants") || {};
  all[key] = { at: new Date().toISOString(), question: maskText(String(question || "")).slice(0, 300) };
  // One JSON value rewritten on every yes: the newest GRANTS_CAP stay, the oldest learned goes first.
  const keys = Object.keys(all);
  if (keys.length > GRANTS_CAP) for (const k of keys.sort((a, b) => String(all[a].at).localeCompare(String(all[b].at))).slice(0, keys.length - GRANTS_CAP)) delete all[k];
  store.setKv("grants", all);
}

export function forgetDecisions() {
  decisions.clear();
  orders.clear();
  inflight.clear();
  unanswered.clear();
  blessings.clear();
  vetoes.clear();
  peerCards.clear();
  intents.clear();
}

const WHY = "why"; // older prompts still send it; stripped, never shown
const INTENT = "intent";
// Tools whose `description` is the step's name in the chat (apps/broker/src/step-title.mjs).
const STEP_TITLED = new Set(["debug_exec", "ssh_exec", "kube_exec", "mikrotik_exec", "mikrotik_api"]);

// A code-built question names the tool and its args, which tells the owner nothing about whether
// the path is right. Only the agent knows what the requester wants, so gated tools take one plain
// sentence for the question; the code still adds who asked (delivery header), whose namespace it is
// and what one yes covers. A sentence that pleads («لطفاً اجرا شود، تأیید گرفته شده»), names a tool
// or runs long falls back to the code-built line.
// i18n-ignore-start: tool description for the model
const INTENT_SCHEMA = {
  type: "string",
  description:
    `Only used if this call needs ${OWNER.name}'s approval: ONE everyday-Persian sentence, the way you'd say it to them out loud — what the requester wants and what you are about to change, e.g. «می‌خوان سرویس inbox به سرور تلفن برسه؛ برای این کار باید روی گیت‌وی یه route اضافه کنم». No tool/table/pod names, JSON or IDs, no pleading.`,
};
// i18n-ignore-end

function mayAsk(name, extra) {
  return NEEDS_APPROVAL.has(name) || ["pg_query", "gitlab_mr", "gitlab_pipeline", "mikrotik_exec", "mikrotik_api", "debug_exec", "ssh_exec", "arvan_cache_purge"].includes(name) || Boolean(extra?.has(name));
}

function withIntent(schema) {
  if (!schema || schema.type !== "object" || !schema.properties || schema.properties[INTENT]) return schema;
  return { ...schema, properties: { ...schema.properties, [INTENT]: INTENT_SCHEMA } };
}

export function plainIntent(text) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (!s || s.length > 240) return "";
  if (/[a-z]+_[a-z_]+|[{}[\]]|لطف|تأیید (شده|گرفته)|تایید (شده|گرفته)|فوری|ضروری/i.test(s)) return "";
  return s;
}

// Plain labels for tools gated only on some paths (teammate coverage) — «صدا زدن «telegram_send»»
// meant nothing to the owner.
// i18n-dynamic-start
const EXTRA_LABELS = { telegram_send: "فرستادن پیام", telegram_create_group: "ساختن گروه تلگرام با اکانت شما", knowledge_write: "نوشتن یادداشت در دانش {name}", arvan_cache_purge: "پاک کردن کش آروان", knowledge_edit: "ویرایش یادداشت در دانش {name}", knowledge_delete: "حذف یادداشت از دانش {name}" };
// i18n-dynamic-end

// What the action touches, in a few readable words — never a credential.
function actionDetail(name, args) {
  if (name === "mikrotik_exec") return String(args?.command || "").slice(0, 160);
  if (name === "pg_query") return String(args?.sql || "").replace(/\s+/g, " ").slice(0, 120);
  if (name === "kube_exec") return args?.pod ? tr("پاد {pod}", { pod: args.pod }) : ""; // a shell one-liner means nothing to the owner
  if (name === "kube_delete") return ""; // the action line already names the object
  if (name === "infisical_upsert") return String(args?.name || "");
  // A DNS cleanup is one call for the whole list: the owner sees every record he is saying yes to.
  if (name === "arvan_dns_delete") {
    const recs = Array.isArray(args?.records) ? args.records : [args || {}];
    const names = recs.map((r) => `${r?.name || "?"}${r?.type ? ` (${r.type})` : ""}`);
    return tr("{count} رکورد در {domain}: {names}", { count: recs.length, domain: args?.domain || "?", names: names.join(tr("، ")).slice(0, 900) });
  }
  if (name === "gitlab_mr") return [args?.project, args?.iid && `!${args.iid}`].filter(Boolean).join(" ");
  if (name === "telegram_send") {
    const chat = args?.chat || "?";
    const text = String(args?.text || "").replace(/\s+/g, " ").slice(0, 200);
    if (args?.file) return tr("در «{chat}»: فایل «{file}» با «{text}»", { chat, file: String(args.file).split("/").pop(), text });
    return tr("در «{chat}»: «{text}»", { chat, text });
  }
  // The owner sees the group and everyone who will be added to it with his account.
  if (name === "telegram_create_group") {
    const members = Array.isArray(args?.members) ? args.members.map((m) => String(m).trim()).filter(Boolean) : [];
    const title = String(args?.title || "?").replace(/\s+/g, " ").slice(0, 128);
    return members.length ? tr("گروه «{title}» با {members}", { title, members: members.join(tr("، ")).slice(0, 600) }) : tr("گروه «{title}» (بدون عضو)", { title });
  }
  return Object.entries(args || {})
    .filter(([key, value]) => ["string", "number", "boolean"].includes(typeof value) && !/value|secret|pass|token|key$/i.test(key))
    .map(([key, value]) => `${key}: ${String(value).slice(0, 60)}`)
    .slice(0, 4)
    .join(" · ");
}

// A namespace/peer id as the owner says it: kv `owner-names` ({id: "Mr. Smith"}), then the peer's
// own label, then the raw id.
export function ownerLabel(store, id) {
  const key = String(id || "");
  try {
    return store?.getKv?.("owner-names")?.[key] || store?.getPeerUser?.(key)?.label || key;
  } catch {
    return key;
  }
}

// Who a peer caller is in namespaces and Infisical projects. A network peer's id is its install
// (net-griffin-sara-example-org), not the person (sara-sharifi), so her own namespace looked
// like someone else's: every exec in her own pods and every read of her own secrets asked the owner,
// with a warning that it belonged to someone else (2026-10-21). kv `peer-owner` maps a peer id
// to that person's slug(s): {"net-griffin-sara-example-org": ["sara-sharifi"]}.
export function selfIds(store, caller) {
  const peer = String(caller || "").replace(/^peer:/, "");
  let mapped = [];
  try {
    const m = store?.getKv?.("peer-owner")?.[peer];
    mapped = Array.isArray(m) ? m : m ? [m] : [];
  } catch {}
  return [peer, ...mapped].map((x) => String(x).toLowerCase());
}

// The namespace/project this call writes into, when it is not the requesting colleague's own
// (owner names = namespaces = Infisical projects). That is the line the owner must not miss.
function foreignTarget(store, chatId, args) {
  const root = store?.getChat?.(store?.rootChatId?.(chatId) || chatId);
  const caller = String(root?.caller || "");
  if (!caller.startsWith("peer:")) return "";
  const target = String(args?.namespace || args?.projectId || "");
  return target && !selfIds(store, caller).includes(target.toLowerCase()) ? target : "";
}

// «X می‌خواد …؛ برای این کار باید …. اوکیه؟» — the agent's sentence when it gave a usable one,
// otherwise the code-built action. The requester's name comes from the delivery header.
export function approvalQuestion(store, chatId, name, args, action, intent = "", carried = false) {
  const root = store?.getChat?.(store?.rootChatId?.(chatId) || chatId);
  const scope = scopeLabel(name, args);
  const plain = plainIntent(intent);
  const foreign = foreignTarget(store, chatId, args);
  const own = store?.getChat?.(chatId);
  const source = /^←/.test(String(own?.title || "")) ? own.title : root?.title;
  const title = String(source || "").replace(/^[^:]{1,40}:\s*/, "").replace(/^\/agent\b.*$/, "").trim();
  const lines = [];
  if (plain) {
    lines.push(plain);
    // A carried-over sentence was about an earlier call; name what this one touches.
    if (carried || name === "arvan_dns_delete") {
      const detail = actionDetail(name, args);
      if (detail) lines.push(tr("(این بار: {detail})", { detail }));
    }
    // The exact call stays visible for a raw control-plane write or a full-cache purge.
    if (name === "debug_exec" || name === "arvan_cache_purge" || name === "kube_delete") lines.push(`(${action})`);
  } else {
    const detail = actionDetail(name, args);
    lines.push(scope ? `${scope}\n${tr("(این بار: {detail})", { detail })}` : `${action}${detail ? ` — ${detail}` : ""}`);
    if (title) lines.push(tr("برای: {title}", { title: title.length > 90 ? `${title.slice(0, 90).replace(/\s+\S*$/, "")}…` : title }));
  }
  if (foreign) lines.push(tr("⚠️ این مالِ {owner} است، نه خودِ درخواست‌کننده.", { owner: ownerLabel(store, foreign) }));
  if (scope) lines.push(tr("با «بله» همین نوع کار برای همین شخص دیگر هیچ‌وقت پرسیده نمی‌شود."));
  lines.push(tr("اوکیه؟"));
  return lines.join("\n");
}

function refused(error, detail) {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error, ...(detail ? { detail } : {}) }) }] };
}

// The assistant's secret-store identity may reach every project (an org admin), but other people's
// secrets only with the owner's yes. Managing identities and memberships stays
// as it is; reading or writing a secret VALUE in a project that is not the requester's own asks the
// owner first, in every chain — the owner's own chats too. One yes covers that project for the
// chain (scopeOf). Listing key names stays free. own: project names/ids that count as the
// requester's (the owner's from config; a colleague's = their peer user id).
// ponytail: a teammate (Telegram) chain owns no project here, so reading even their own secrets asks;
// map the person to their project if that gets noisy.
export function foreignSecret(store, chatId, args, ownerProjects = []) {
  const root = store?.getChat?.(store?.rootChatId?.(chatId) || chatId);
  const caller = String(root?.caller || "");
  const own = caller === "owner" ? ownerProjects : caller.startsWith("peer:") ? selfIds(store, caller) : [];
  const target = String(args?.projectId || "").trim();
  if (!target) return "";
  return own.some((p) => String(p).trim().toLowerCase() === target.toLowerCase()) ? "" : target;
}

export function secretsGate(tools, { chatId, asks, store = null, caller = "?", mode = "ask", ownerProjects = [] } = {}) {
  const picked = {};
  for (const name of ["infisical_get", "infisical_upsert"]) if (tools[name]) picked[name] = tools[name];
  const gated = guardTools(picked, {
    chatId,
    asks,
    store,
    caller,
    mode,
    verdictOf: (name, args) => {
      const project = foreignSecret(store, chatId, args, ownerProjects);
      if (!project) return null;
      return { approve: name === "infisical_get" ? tr("خواندن سکرت از پروژهٔ Infisical «{project}» (مال کس دیگری)", { project }) : tr("نوشتن سکرت در پروژهٔ Infisical «{project}» (مال کس دیگری)", { project }) };
    },
  });
  return { ...tools, ...gated };
}

// extra: additional tool names that need approval for this caller (e.g. teammate coverage).
// allowPass(name, args): true lets a call through without asking (e.g. replying in the same chat).
// mode "escalate": a colleague's read-only chain — refused with the handoff instruction (handoff.mjs).
// mode "refuse": nobody can approve on this path yet (external peers until a two-party approval
// flow exists) — gated calls are refused and audited instead of asking.
// reclaim(why): his own chat held by someone else's words (index.mjs) — before the first per-call
// question of a run, offer request_shell's one card; on {granted} the chat is his again and the next
// turn starts on «بدون پرسیدن», so this call ends the turn instead of asking per command.
export function guardTools(tools, { chatId, asks, store = null, caller = "?", extra = null, allowPass = null, mode = "ask", verdictOf = classify, reclaim = null } = {}) {
  const out = { ...tools };
  for (const name of Object.keys(out)) {
    const tool = out[name];
    if (!tool?.execute) continue;
    const inner = tool.execute.bind(tool);
    out[name] = {
      ...tool,
      ...(mayAsk(name, extra) && mode === "ask" ? { inputSchema: withIntent(tool.inputSchema) } : {}),
      async execute(rawArgs) {
        const { [WHY]: _why, [INTENT]: intent = "", ...rest } = rawArgs || {};
        // A shell step's title is for the chat row only: it must not change what an approval or a
        // remembered answer is keyed on (the same command with another title is the same command).
        const { description: _title, ...bare } = rest;
        const args = STEP_TITLED.has(name) ? bare : rest;
        let verdict = verdictOf(name, args);
        if (!verdict && extra?.has(name)) verdict = { approve: EXTRA_LABELS[name] ? tr(EXTRA_LABELS[name], { name: PERSONA.name }) : tr("اجرای «{name}»", { name }) };
        if (!verdict || allowPass?.(name, args)) return inner(args);
        // i18n-ignore-start: refusals for the model and audit-log details
        if (verdict.block) {
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "blocked", detail: verdict.block });
          return refused(verdict.block);
        }
        // A colleague's Telegram or peer chain on «escalate» only reads (handoff.mjs): a write is refused
        // with the way to hand it to the owner's own chats. Only the owner's own explicit word lets one
        // through — a remembered yes for this exact call, a learned grant for this person and scope, his
        // order in this thread, a fresh ask_owner yes, his per-colleague in-pod trust — and a fresh «no»
        // (decision cache or veto) always wins. Nothing passes on the chain's own say-so (no
        // own-namespace kube_exec/kube_create default here: that is «بپرس» mode's rule).
        if (mode === "escalate") {
          // A plain read inside a pod is how a cause gets found (handoff.mjs podReadOnly). Its output
          // goes to a colleague's conversation, so it is masked here, not only in the timeline.
          if (name === "kube_exec" && podReadOnly(args?.command)) {
            store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "pod-read" });
            return redactResult(name, await inner(args));
          }
          const rootId = store?.rootChatId?.(chatId) || chatId;
          const known = decisions.get(decisionKey(store, chatId, name, args));
          if (known && Date.now() - known.at < DECISION_TTL_MS) {
            if (!known.yes) return refused("Owner همین کار را قبلاً رد کرده؛ دوباره نپرس و راه دیگری هم برای دور زدنش نزن — به درخواست‌کننده بگو چه چیزی لازم بود و چرا انجام نشد", known.conf);
            return redactResult(name, await inner(args));
          }
          const veto = vetoes.get(rootId);
          if (veto && Date.now() < veto.until) {
            vetoes.delete(rootId);
            store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "vetoed", approver: "owner", detail: `Owner تازه به سوال مرتبط پاسخ منفی داد: ${veto.question}` });
            return refused("Owner تازه به درخواست مرتبطِ همین زنجیره پاسخ «نه» داده؛ همین کار را دوباره نپرس — نتیجه را به درخواست‌کننده گزارش کن");
          }
          const learned = learnedGrant(store, chatId, name, args);
          if (learned) {
            store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "learned", approver: "owner", detail: `قبلاً برای همین شخص و همین محدوده «بله» گفته شده (${learned.at})` });
            return redactResult(name, await inner(args));
          }
          const order = ownerOrder(store, chatId, name);
          if (order) {
            learnGrant(store, chatId, name, args, order.text);
            store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "owner-ordered", approver: "owner", detail: `${OWNER.nameFa} خودش در همین گفتگو نوشت: «${order.text}»` });
            return redactResult(name, await inner(args));
          }
          const blessing = blessings.get(rootId);
          if (blessing && Date.now() < blessing.until) {
            blessings.delete(rootId);
            store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "blessed", approver: "owner", detail: `پوشش یافت با تأیید ask_owner همین زنجیره: «${blessing.question}» → «${blessing.answer}»` });
            return redactResult(name, await inner(args));
          }
          if (name === "kube_exec" && peerRooted(store, chatId) && peerTrust(store, chatId)?.inPod) {
            store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "trusted", detail: "همکارِ مورد اعتماد Owner برای اجرای داخل پاد" });
            return redactResult(name, await inner(args));
          }
          const reason = escalateReason(verdict.approve) + (name === "kube_exec" ? POD_READ_HINT : "");
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "escalate", detail: verdict.approve });
          return refused(reason);
        }
        // The ops room has nobody to ask (asks.mjs refuses its guard questions): a plain read inside a
        // pod (handoff.mjs podReadOnly: cat/grep/…, rabbitmqctl list_*/status) runs without one.
        if (name === "kube_exec" && opsRooted(store, chatId) && podReadOnly(args?.command)) {
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "pod-read" });
          return redactResult(name, await inner(args));
        }
        if (mode === "refuse") {
          const reason = `${verdict.approve} برای «${caller}» از این مسیر مجاز نیست؛ این کار را صاحب زیرساخت (Owner) باید مستقیم انجام دهد`;
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "refused", detail: reason });
          return refused(reason);
        }
        const key = decisionKey(store, chatId, name, args);
        const known = decisions.get(key);
        if (known && Date.now() - known.at < DECISION_TTL_MS) {
          if (known.yes) return inner(args);
          return refused("Owner همین کار را قبلاً رد کرده؛ دوباره نپرس و راه دیگری هم برای دور زدنش نزن — به درخواست‌کننده بگو چه چیزی لازم بود و چرا انجام نشد", known.conf);
        }
        const learned = learnedGrant(store, chatId, name, args);
        if (learned) {
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "learned", approver: "owner", detail: `قبلاً برای همین شخص و همین محدوده «بله» گفته شده (${learned.at})` });
          return inner(args);
        }
        // His yes for the plan step the work is on (chat-plan.mjs stepGrant): «از الان تأیید کن», or
        // «برای بقیهٔ همین نصب دیگر نپرس» on an earlier card of the same step. Ends with the step.
        const stepYes = stepGrant(store, chatId, name);
        if (stepYes) {
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "step-granted", approver: "owner", detail: `تأیید Owner برای همین گام پلن (${stepYes.kind === "pre" ? "از پیش" : "بقیهٔ گام"}، ${stepYes.at})` });
          return inner(args);
        }
        const askedAt = unanswered.get(key);
        if (askedAt && Date.now() - askedAt < UNANSWERED_TTL_MS) {
          store?.recordApproval?.({
            chatId,
            caller,
            tool: name,
            args: redactArgs(name, args),
            decision: "throttled",
            detail: "تکرار تأییدِ همچنان بی‌پاسخ — سوال دوباره فرستاده نشد",
          });
          return refused(
            "همین تأیید تازه پرسیده شده و هنوز بی‌پاسخ مانده است؛ دوباره نپرس. به درخواست‌کننده گزارش کن که کار منتظر تأیید Owner است و تا پاسخ او ادامه پیدا نمی‌کند",
          );
        }
        // A fresh owner answer to an approval-style ask in this chain covers the next guarded
        // call once (the double-ask fix); a fresh "no" refuses it without asking again.
        const root = store?.rootChatId?.(chatId) || chatId;
        const veto = vetoes.get(root);
        if (veto && Date.now() < veto.until) {
          vetoes.delete(root);
          store?.recordApproval?.({
            chatId,
            caller,
            tool: name,
            args: redactArgs(name, args),
            decision: "vetoed",
            approver: "owner",
            detail: `Owner تازه به سوال مرتبط پاسخ منفی داد: ${veto.question}`,
          });
          return refused(
            "Owner تازه به درخواست مرتبطِ همین زنجیره پاسخ «نه» داده؛ همین کار را دوباره نپرس — نتیجه را به درخواست‌کننده گزارش کن",
          );
        }
        const order = ownerOrder(store, chatId, name);
        if (order) {
          learnGrant(store, chatId, name, args, order.text);
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "owner-ordered", approver: "owner", detail: `${OWNER.nameFa} خودش در همین گفتگو نوشت: «${order.text}»` });
          return inner(args);
        }
        const blessing = blessings.get(root);
        if (blessing && Date.now() < blessing.until) {
          blessings.delete(root); // one use only
          store?.recordApproval?.({
            chatId,
            caller,
            tool: name,
            args: redactArgs(name, args),
            decision: "blessed",
            approver: "owner",
            detail: `پوشش یافت با تأیید ask_owner همین زنجیره: «${blessing.question}» → «${blessing.answer}»`,
          });
          return inner(args);
        }
        // A method card only makes sense for the requester's own namespace/project; for someone
        // else's they have no access, and the card just sent the agent asking around (2026-10-06).
        // A colleague the owner trusts with in-pod reads (peertrust:<user>, set from PATCH
        // /api/peers/:id {trustInPod}) does not wait on the owner for kube_exec — the owner was the
        // bottleneck (three asks in one request). And every colleague runs kube_exec on their OWN
        // namespace without asking: their own kubeconfig already grants pods/exec there.
        if ((name === "kube_exec" || name === "kube_create") && peerRooted(store, chatId) && (peerTrust(store, chatId)?.inPod || !foreignTarget(store, chatId, args))) {
          const own = !foreignTarget(store, chatId, args);
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "trusted", detail: own ? "پادِ namespaceِ خودِ همکار" : "همکارِ مورد اعتماد Owner برای اجرای داخل پاد" });
          return inner(args);
        }
        const viaPeer = PEER_CARD && peerRooted(store, chatId) && !foreignTarget(store, chatId, args);
        if (viaPeer) {
          const cardAt = peerCards.get(key);
          if (cardAt && Date.now() - cardAt < DECISION_TTL_MS) {
            peerCards.delete(key); // the insistence — this one reaches the owner, with the triage line
          } else {
            peerCards.set(key, Date.now());
            store?.recordApproval?.({
              chatId,
              caller,
              tool: name,
              args: redactArgs(name, args),
              decision: "peer-card",
              detail: "نخستین تلاش اجرای کارِ همکار — روش کامل (method card) به‌جای اجرا درخواست شد",
            });
            return refused(
              "این کار در زنجیرهٔ یک همکار است: پیش از اجرای خودت، راهِ کامل را به خودِ درخواست‌کننده بده (method card: مسیر، جای سکرت فقط با مرجعِ سکرت‌منیجر، دستور دقیق) تا خودش بزند و بعد راستی‌آزمایی کن. اگر واقعاً نمی‌تواند و فراهم‌کردن دسترسی برایش هم ممکن یا منطقی نیست، همین فراخوانی را دوباره صدا بزن — آن‌گاه سؤال تأیید به Owner می‌رسد",
            );
          }
        }
        if (reclaim) {
          const back = await reclaim(plainIntent(intent) || verdict.approve);
          if (back?.granted) {
            store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "reclaimed", approver: "owner", detail: "چت دوباره «بدون پرسیدن» شد" });
            return refused("Owner این چت را دوباره «بدون پرسیدن» کرد؛ همین نوبت را با یک خط کوتاه ببند — نوبت بعدی خودش شروع می‌شود و همین کار را بدون پرسیدن انجام بده");
          }
        }
        // i18n-ignore-end
        let plain = plainIntent(intent);
        let carried = false;
        // Carried per tool: a merge's sentence reused on later ssh reads made «مرجش می‌کنم، اوکیه؟»
        // look asked four times (2026-12-01, chat 5d3afd99).
        const intentKey = `${root}\u0000${name}`;
        if (plain) intents.set(intentKey, { text: plain, at: Date.now() });
        else if (intents.get(intentKey) && Date.now() - intents.get(intentKey).at < INTENT_MS) {
          plain = intents.get(intentKey).text;
          carried = true;
        }
        const question = approvalQuestion(store, chatId, name, args, verdict.approve, plain, carried);
        let pending = inflight.get(key);
        if (!pending) {
          pending = confirmWithOwner(store, asks, chatId, question).finally(() => inflight.delete(key));
          inflight.set(key, pending);
        }
        const conf = await pending;
        const yes = consentOf(conf);
        // He typed a question back («کجا در جریانه که من نمیبینم؟») instead of answering: that is not
        // a «نه». Remembered as one, it blocked the same step for 6 hours (2026-10-21, chat 8e1ce443).
        const reply = String(conf?.answer || "").trim();
        // i18n-ignore-start: refusals for the model
        if (conf?.answered && !yes && isClarification(reply)) {
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "clarify", approver: "owner", detail: conf });
          return refused(`Owner به‌جای جواب سؤال پرسید: «${reply.slice(0, 300)}». این «نه» نیست: اول در همین چت جوابش را بده و بگو دقیقاً چه کاری و برای چه می‌خواهی، بعد همین فراخوانی را دوباره بزن`);
        }
        // Only a real answer is remembered; an unanswered question is remembered as *asked* (see
        // above) so retries report instead of re-asking.
        if (conf?.answered) {
          decisions.set(key, { yes, conf, at: Date.now() });
          if (yes) learnGrant(store, chatId, name, args, question);
          if (yes && conf.stepGrant) grantStep(store, chatId, { kind: "rest", tool: name });
          unanswered.delete(key);
        } else {
          unanswered.set(key, Date.now());
        }
        store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: yes ? "approved" : "denied", approver: "owner", detail: conf });
        if (!yes) {
          return refused(
            conf?.answered
              ? "Owner تأیید نکرد؛ همین کار یا نسخهٔ دیگری از آن را دوباره نپرس — به درخواست‌کننده بگو چه چیزی لازم بود و چرا انجام نشد"
              : "سؤال تأیید بی‌جواب بسته شد",
            conf,
          );
        }
        // i18n-ignore-end
        return inner(args);
      },
    };
  }
  return out;
}

// kube_delete's own fence, in every chain — full access and the owner's «بدون پرسیدن» too (owner
// 2026-10-29, after !352: of 170 owner apps on east none has selfHeal or prune, so a deleted live
// object stays deleted = an outage; a full-access chain had no per-call gate at all):
// - a colleague's chain (team / peer:*) deletes only in the requester's own namespace;
// - a Deployment/StatefulSet asks the owner on every call (the outage-sized kinds);
// - more than DELETE_CAP deletes in one conversation within an hour: every further one asks.
// passThrough: the inner gate refuses this chain's writes outright (a colleague on «بپرس», an
// unattended run) — nothing is asked here then, the namespace rule still holds.
const DELETE_CAP = 3;
const DELETE_WINDOW_MS = 60 * 60 * 1000;
const DELETE_ASK_KINDS = /^(deployments?|statefulsets?)$/i;
const deleteKey = (root) => `kubedelete:${root}`;

/** The namespaces a colleague's chain may delete in; null = not a colleague chain. */
export function colleagueNamespaces(store, chatId) {
  const root = store?.getChat?.(store?.rootChatId?.(chatId) || chatId);
  const caller = String(root?.caller || "");
  if (caller.startsWith("peer:")) return selfIds(store, caller);
  if (caller !== "team") return null;
  // A Telegram colleague has no namespace of their own here unless kv `peer-owner` maps
  // "person:<id>" to their slug(s); without it nothing is theirs (fail closed).
  if (!root?.person_id) return [];
  const mapped = store?.getKv?.("peer-owner")?.[`person:${root.person_id}`];
  return (Array.isArray(mapped) ? mapped : mapped ? [mapped] : []).map((x) => String(x).toLowerCase());
}

export function deleteGuard(tools, { chatId, asks, store = null, caller = "?", passThrough = false, now = () => Date.now() } = {}) {
  const tool = tools?.kube_delete;
  if (!tool?.execute) return tools;
  const inner = tool.execute.bind(tool);
  return {
    ...tools,
    kube_delete: {
      ...tool,
      inputSchema: withIntent(tool.inputSchema),
      async execute(rawArgs) {
        const { [WHY]: _why, [INTENT]: intent = "", ...args } = rawArgs || {};
        const record = (decision, detail, approver) => store?.recordApproval?.({ chatId, caller, tool: "kube_delete", args: redactArgs("kube_delete", args), decision, detail, ...(approver ? { approver } : {}) });
        const own = colleagueNamespaces(store, chatId);
        const ns = String(args.namespace || "").toLowerCase();
        if (own && !own.includes(ns)) {
          const reason = `namespace «${args.namespace}» مالِ ${ownerLabel(store, args.namespace)} است، نه درخواست‌کننده؛ از گفتگوی یک همکار فقط در namespace خودش حذف می‌شود (با دسترسی کامل هم). این حذف کارِ خودِ ${ownerLabel(store, args.namespace)} یا ${OWNER.nameFa} است.`; // i18n-ignore: refusal for the model
          record("blocked", reason);
          return refused(reason);
        }
        if (passThrough) return inner(rawArgs);
        const root = store?.rootChatId?.(chatId) || chatId;
        const t = now();
        const recent = (store?.getKv?.(deleteKey(root)) || []).filter((at) => t - Date.parse(at) < DELETE_WINDOW_MS);
        const why = [];
        if (DELETE_ASK_KINDS.test(String(args.kind || ""))) why.push(tr("{kind} است: حذفش اگر هنوز استفاده می‌شود یعنی قطع سرویس، و Argo برش نمی‌گرداند", { kind: args.kind }));
        if (recent.length >= DELETE_CAP) why.push(tr("این حذف شمارهٔ {n} در یک ساعت گذشتهٔ همین گفتگوست (سقف بی‌پرسش {cap})", { n: recent.length + 1, cap: DELETE_CAP }));
        if (why.length) {
          const key = decisionKey(store, chatId, "kube_delete", args);
          const known = decisions.get(key);
          if (known && !known.yes && Date.now() - known.at < DECISION_TTL_MS) {
            return refused("Owner همین حذف را قبلاً رد کرده؛ دوباره نپرس — به درخواست‌کننده بگو چرا انجام نشد", known.conf); // i18n-ignore: refusal for the model
          }
          const action = classify("kube_delete", args).approve;
          // The warnings go just above the last line (the «OK?»).
          const base = approvalQuestion(store, chatId, "kube_delete", args, action, plainIntent(intent));
          const cut = base.lastIndexOf("\n");
          const question = `${base.slice(0, cut)}\n${why.map((w) => `⚠️ ${w}.`).join("\n")}\n${base.slice(cut + 1)}`;
          const conf = await confirmWithOwner(store, asks, chatId, question);
          const yes = consentOf(conf);
          record(yes ? "approved" : "denied", conf, "owner");
          if (conf?.answered) decisions.set(key, { yes, conf, at: Date.now() }); // the inner gate, if any, does not ask again
          if (!yes) return refused(conf?.answered ? "Owner تأیید نکرد؛ همین حذف را دوباره نپرس — به درخواست‌کننده بگو چرا انجام نشد" : "سؤال تأیید بی‌جواب بسته شد", conf); // i18n-ignore: refusal for the model
        }
        // Reserved before the call, so parallel deletes cannot all slip under the cap.
        const stamp = new Date(t).toISOString();
        store?.setKv?.(deleteKey(root), [...recent, stamp]);
        let out;
        try {
          out = await inner(rawArgs);
        } finally {
          const text = (out?.content || []).map((c) => c?.text || "").join("");
          const deleted = out && !out.isError && /"deleted":\s*true/.test(text);
          if (!deleted) {
            const list = store?.getKv?.(deleteKey(root)) || [];
            const i = list.indexOf(stamp);
            if (i >= 0) store?.setKv?.(deleteKey(root), [...list.slice(0, i), ...list.slice(i + 1)]);
          }
        }
        return out;
      },
    },
  };
}

// The owner's tool rules (docs/plugins.md «ابزار نوشتنی پشت گارد»): for a tool name or a pattern with *
// (e.g. `mcp__*__*delete*`, `kube_*`), allow, ask or deny. The strictest matching rule wins; nothing gets
// past a deny. "allow" relaxes nothing the other guards ask for — it only documents the owner's choice.
// Kept in kv `tools:policy` as [{ pattern, action }]; applied in every chain, his own chats included.
export const TOOL_POLICY = "tools:policy";
export const POLICY_ACTIONS = ["allow", "ask", "deny"];
const RANK = { allow: 0, ask: 1, deny: 2 };
const globRe = (pattern) => new RegExp(`^${String(pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);

/** The strictest rule matching `name`, or null. */
export function ruleFor(name, rules = []) {
  let best = null;
  for (const r of rules || []) {
    if (!POLICY_ACTIONS.includes(r?.action) || !r.pattern || !globRe(r.pattern).test(name)) continue;
    if (!best || RANK[r.action] > RANK[best.action]) best = r;
  }
  return best;
}

/** Valid rules only, without duplicates; throws with a message fit to show. */
export function cleanPolicy(rules) {
  if (!Array.isArray(rules)) throw new Error("rules must be a list");
  const out = [];
  for (const r of rules.slice(0, 200)) {
    const pattern = String(r?.pattern || "").trim();
    if (!/^[A-Za-z0-9_*.:-]{1,120}$/.test(pattern)) throw new Error(`«${pattern}» is not a tool name or pattern (letters, digits, _ - . : and *)`);
    if (!POLICY_ACTIONS.includes(r?.action)) throw new Error(`«${r?.action}» is not allow, ask or deny`);
    if (!out.some((x) => x.pattern === pattern)) out.push({ pattern, action: r.action });
  }
  return out;
}

export function policyGuard(tools, { rules = [], chatId, asks, store = null, caller = "?" } = {}) {
  if (!rules?.length) return tools;
  const out = { ...tools };
  for (const name of Object.keys(out)) {
    const rule = ruleFor(name, rules);
    if (!rule || rule.action === "allow" || !out[name]?.execute) continue;
    const tool = out[name];
    const inner = tool.execute.bind(tool);
    out[name] = {
      ...tool,
      async execute(args) {
        // i18n-ignore-start: refusals for the model and audit-log details
        if (rule.action === "deny") {
          store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: "blocked", detail: `قاعدهٔ Owner: ${rule.pattern} → deny` });
          return refused(`Owner این ابزار را با قاعدهٔ «${rule.pattern}» بسته است؛ از راه دیگری هم دورش نزن و به درخواست‌کننده بگو این کار انجام نمی‌شود`);
        }
        const conf = await confirmWithOwner(store, asks, chatId, tr("اجرای «{name}» (قاعدهٔ «{pattern}»)؟", { name, pattern: rule.pattern }), { detail: actionDetail(name, args) || null });
        store?.recordApproval?.({ chatId, caller, tool: name, args: redactArgs(name, args), decision: isYes(conf) ? "approved" : "denied", approver: "owner", detail: `قاعدهٔ Owner: ${rule.pattern} → ask` });
        if (!isYes(conf)) return refused("Owner این کار را تأیید نکرد؛ دوباره نپرس و به درخواست‌کننده بگو انجام نشد", conf);
        // i18n-ignore-end
        return inner(args);
      },
    };
  }
  return out;
}
