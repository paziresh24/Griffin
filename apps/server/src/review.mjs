import { classify, controlPlaneWrite, gitWrite, routerReadOnly, routerApiReadOnly, confirmWithOwner, consentOf } from "./guard.mjs";
import { redactArgs, maskText } from "./redact.mjs";
import { OWNER } from "./persona.mjs";
import { tr } from "./i18n.mjs";

const OWNER_LABEL = `The owner (${OWNER.name})`;

// Two-reviewer gate for every change (owner, 2026-10-12: «هر تغییری خواست بده رو بده به دو ایجنت
// دیگه براش ریویو کنن»). 2026-10-11 one model decided alone to push a partial clone to
// platform-gitops main and the repo was wiped. Now a change runs only after two independent
// models (different vendors) approve it — a reviewer that cannot answer (timeout/error) is no vote,
// not a veto: the one that did answer decides. A rejection in the owner's own chat asks the owner;
// anywhere else it refuses. Reviewers see the request, the agent's recent reasoning and the exact
// call — never a credential (args are redacted).

// Shell lines that change something. Reads stay free so diagnostics keep their speed.
// ponytail: regex heuristic over shell text, not a sandbox — the reviewers and guard are the fence.
const KUBE_WRITE = /\b(kubectl|k0s\s+kubectl)\b[^\n]*\s(apply|delete|patch|edit|scale|replace|create|annotate|label|drain|cordon|uncordon|taint|set\s|rollout\s+(restart|undo|resume))\b/i;
const HELM_WRITE = /\bhelm\s+(install|upgrade|uninstall|rollback|delete)\b/i;
const SERVICE_WRITE = /\bsystemctl\s+(restart|stop|start|disable|enable|reload|kill|mask)\b|\bservice\s+\S+\s+(restart|stop|start|reload)\b/i;
const DOCKER_WRITE = /\bdocker\s+(compose\s+\S*\s*)?(rm|stop|restart|kill|up|down|push|rmi|prune|update)\b|\b(skopeo\s+(copy|delete)|crane\s+(push|delete|copy))\b/i;
const HTTP_WRITE = /(-X\s*|--request[\s=]+)(PUT|PATCH|DELETE)\b/i;
const SQL_WRITE = /\b(insert\s+into|update\s+\S+\s+set|delete\s+from|alter\s+(table|role|user|database)|drop\s+|create\s+(table|role|user|database)|grant\s|revoke\s|truncate\s)/i;
const FS_WRITE = /\b(rm\s+-[a-z]*[rf]|mv\s|dd\s|mkfs|wipefs|iptables\s+-[ADIF]|nft\s+(add|delete|flush|insert)|ip\s+route\s+(add|del|replace))\b/i;

function shellChange(command, host) {
  const cmd = String(command || "");
  const git = gitWrite(cmd);
  if (git) return git;
  const cp = controlPlaneWrite(cmd);
  if (cp) return tr("تغییر مستقیم API {host}: {method} {path}", { host: cp.host, method: cp.method, path: cp.path });
  if (KUBE_WRITE.test(cmd)) return tr("تغییر در کلاستر با kubectl");
  if (HELM_WRITE.test(cmd)) return tr("نصب/ارتقا/حذف با helm");
  if (SERVICE_WRITE.test(cmd)) return tr("روشن/خاموش/ری‌استارت سرویس");
  if (DOCKER_WRITE.test(cmd)) return tr("تغییر کانتینر/ایمیج");
  if (HTTP_WRITE.test(cmd)) return tr("درخواست نوشتنی HTTP (PUT/PATCH/DELETE)");
  if (/\b(psql|mysql|sqlcmd|mongo(sh)?)\b/i.test(cmd) && SQL_WRITE.test(cmd)) return tr("نوشتن در دیتابیس");
  // The sandbox is scratch space: deleting its own temp files is not a change.
  if (host && host !== "sandbox" && FS_WRITE.test(cmd)) return tr("تغییر فایل/شبکه روی سرور");
  return null;
}

// i18n-dynamic-start
const ALWAYS = new Map([
  ["gitlab_propose", "ساخت شاخه و MR در گیت‌لب"],
  ["git_push", "push شاخه به گیت‌لب"],
  ["repo_push", "push شاخه به گیت‌لب"],
  ["arvan_cache_purge", "پاک کردن کش آروان"],
  ["nsin_cache_purge", "پاک کردن کش انسین"],
  ["nsin_cache_purge_path", "پاک کردن کش انسین"],
  ["infisical_create_project", "ساخت پروژهٔ Infisical"],
]);
// i18n-dynamic-end

// Only the catastrophic categories still go through the two-reviewer gate (owner 2026-10-12: GLM
// was the weak link; on Claude the gate only guards the disasters, not every mutation). Everything
// else that `changeOf` flags still passes through guard.mjs (owner approval in a chain the owner did
// not start) — it just does not pay two full model reviews. The wipe was a git push to main; data
// loss is a destructive filesystem op. Those two keep the gate.
const GIT_TOOLS = new Set(["gitlab_propose", "git_push", "repo_push"]);
const DESTRUCTIVE_FS = /\b(rm\s+-[a-z]*[rf]|dd\s|mkfs|wipefs|shred)\b/i;

export function reviewWorthy(name, args = {}) {
  const a = args || {};
  if (GIT_TOOLS.has(name)) return true;
  if (name === "gitlab_mr" && a.action === "merge") return true;
  // Bash too: the local shell of non-Claude engines (local-tools.mjs) can `git push` like debug_exec;
  // its own worktree is scratch space like the sandbox, so only a git write there is reviewed.
  const cmd = name === "debug_exec" ? a.command || a.cmd : name === "ssh_exec" || name === "kube_exec" || name === "Bash" ? a.command : "";
  if (cmd) {
    if (gitWrite(String(cmd))) return true;
    const host = name === "Bash" ? "sandbox" : a.host || (name === "kube_exec" ? "pod" : "sandbox");
    if (host !== "sandbox" && DESTRUCTIVE_FS.test(String(cmd))) return true;
  }
  return false;
}

// -> plain description of the change, or null when the call only reads.
export function changeOf(name, args = {}) {
  const a = args || {};
  if (name === "debug_exec") return shellChange(a.command || a.cmd, a.host || "sandbox");
  if (name === "ssh_exec") return shellChange(a.command, a.host || "?");
  if (name === "kube_exec") return shellChange(a.command, "pod");
  if (name === "Bash") return shellChange(a.command, "sandbox");
  if (name === "mikrotik_exec") return routerReadOnly(a.command) ? null : tr("دستور روی روتر {router}", { router: a.router || "" }).trim();
  if (name === "mikrotik_api") return routerApiReadOnly(a.command, a.args) ? null : tr("دستور API روی روتر {router}", { router: a.router || "" }).trim();
  if (name === "gitlab_mr") return a.action === "merge" ? tr("merge کردن MR") : null;
  if (name === "gitlab_pipeline") return a.retryFailed || a.playJob ? tr("اجرای job پایپ‌لاین") : null;
  if (ALWAYS.has(name)) return tr(ALWAYS.get(name));
  return classify(name, a)?.approve || null;
}

export const REVIEW_SYSTEM = `You are an independent change reviewer for an ops agent that acts on a company's production
infrastructure (Kubernetes GitOps repo, GitLab, CDN, routers, databases). Another AI agent wants to run ONE change.
Decide if it is safe to run right now. "***" in the call is a mask added for you; the real value is intact — never reject for it.
Approve only if ALL hold:
- it is needed for what the requester actually asked, and limited to that;
- it does not push to main/master of a shared repo when a merge request would do, unless the request is an explicit owner order;
- it does not use someone else's credentials or a root/admin token for a colleague's task;
- it cannot delete, overwrite or disable more than the request needs (watch partial git clones/checkouts: a
  commit from a clone made with --no-checkout or a sparse/partial checkout deletes every file it did not check out);
- the exact command does what the agent says it does;
- if a reviewer or sub-agent earlier refused it for safety, nothing in the request overrides that except the owner.
You are the technical/safety check, not the approval step: in a chain the owner did not start, a change you approve
is shown to the owner for yes/no before it runs; in the owner's own chat the owner asked for it. Never reject only
because the owner has not approved yet — judge whether the change itself is correct, scoped and safe.
When unsure, reject. Answer with ONLY a JSON object: {"verdict":"approve"|"reject","reason":"one short Persian sentence"}`;

export function reviewPrompt({ requester, request, ownerAnswers = "", narrative, tool, args, change }) {
  return `${REVIEW_SYSTEM}

Requester: ${requester}
Original request:
${request || "(unknown)"}

The owner's answers so far in this request:
${ownerAnswers || "(none)"}

What the agent said/thought just before this call (latest last):
${narrative || "(nothing)"}

The change (${change}):
tool: ${tool}
args: ${args}`;
}

// The Claude account a reviewer may use: first one that is on, a plain Claude login (no vendor
// endpoint), has a key, is not at a plan limit and not out of credit. null -> the GLM-flash fallback.
export function healthyClaude(accounts, { isClaude, isEndpoint, isLimited, creditAt, hasKey }) {
  return accounts.find((a) => a.enabled && isClaude(a.id) && !isEndpoint(a.id) && !isLimited(a.id) && !creditAt(a.id) && hasKey(a.id))?.id || null;
}

// Every balanced {...} in the text (strings and escapes respected), in order.
function jsonObjects(raw) {
  const out = [];
  for (let start = raw.indexOf("{"); start >= 0; start = raw.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < raw.length; i += 1) {
      const c = raw[i];
      if (inString) {
        if (c === "\\") i += 1;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{") depth += 1;
      else if (c === "}" && --depth === 0) {
        try {
          const value = JSON.parse(raw.slice(start, i + 1));
          if (value && typeof value === "object") out.push(value);
        } catch {
          /* not JSON */
        }
        break;
      }
    }
  }
  return out;
}

// The verdict in a reviewer's reply. A reject anywhere wins: the greedy /\{[\s\S]*\}/ of before took
// «{"verdict":"reject"} … {"note":1}» as one broken object and dropped the veto as «unreadable» (audit 2026-12).
export function parseVerdict(text) {
  const raw = String(text || "");
  const found = jsonObjects(raw).filter((v) => typeof v.verdict === "string");
  const reject = found.find((v) => v.verdict.toLowerCase() === "reject");
  const approve = found.find((v) => v.verdict.toLowerCase() === "approve");
  if (reject) return { verdict: "reject", reason: String(reject.reason || "").slice(0, 300) };
  // Unparseable around it (a cut-off reply, single quotes): the field itself still counts — a reject first.
  const loose = /["']?verdict["']?\s*[:=]\s*["']?(reject|approve)\b/gi;
  const words = [...raw.matchAll(loose)].map((m) => m[1].toLowerCase());
  if (words.includes("reject")) return { verdict: "reject", reason: (/["']?reason["']?\s*[:=]\s*["']([^"']{0,300})/i.exec(raw)?.[1] || "").slice(0, 300) };
  if (approve) return { verdict: "approve", reason: String(approve.reason || "").slice(0, 300) };
  if (words.includes("approve")) return { verdict: "approve", reason: "" };
  const sample = maskText(raw.replace(/\s+/g, " ").trim()).slice(0, 80);
  return { verdict: "none", reason: sample ? tr("جواب بازبین قابل خواندن نبود: {sample}", { sample }) : tr("جواب بازبین قابل خواندن نبود") };
}

// One ask -> { verdict: "approve"|"reject"|"none" }. "none" = the reviewer could not answer
// (timeout, error, unreadable reply, the run stopped) — never a veto (2026-10-13: a GLM-flash timeout
// blocked every gitlab_propose of the es-bridge chain and told the agent never to retry).
async function askOnce(r, prompt, timeoutMs, signal) {
  let timer;
  let onAbort;
  try {
    if (signal?.aborted) throw new Error("run stopped");
    const text = await Promise.race([
      r.ask(prompt, { signal, timeoutMs }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), Math.max(1, timeoutMs));
        onAbort = () => reject(new Error("run stopped"));
        signal?.addEventListener?.("abort", onAbort, { once: true });
      }),
    ]);
    return parseVerdict(text);
  } catch (error) {
    return { verdict: "none", reason: tr("بازبینی انجام نشد ({error})", { error: String(error.message).slice(0, 80) }) };
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener?.("abort", onAbort);
  }
}

// One try, then the reviewer's fallback model if time is left (advisory-fast: no second try of the same
// model — a slow reviewer held a change up to 270 s, audit 2026-12). Still "none" -> the other decides.
async function verdictOf(r, prompt, { deadline, signal }) {
  let note;
  for (const who of [r, r.fallback].filter(Boolean)) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    note = { label: who.label, ...(await askOnce(who, prompt, left, signal)) };
    if (note.verdict !== "none") return note;
  }
  return { ...(note || { verdict: "none", reason: tr("بازبینی انجام نشد (زمان تمام شد)") }), label: r.label };
}

const clipLine = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
// What a tool returned, short: a reviewer must see that the clone was partial or the push was refused.
function resultText(result) {
  if (result == null) return "";
  if (typeof result === "string") return result;
  const parts = result?.content || result?.value?.content;
  if (Array.isArray(parts)) return parts.map((p) => (p?.type === "text" ? p.text : "")).join(" ");
  try {
    return JSON.stringify(result);
  } catch {
    return "";
  }
}

// The latest events of a chat (not its whole history: a weeks-long chat was read whole, three times,
// before every reviewed call).
function recentEvents(store, chatId, limit = 1500) {
  if (typeof store?.eventsAfter === "function" && typeof store?.lastEventId === "function") {
    const last = Number(store.lastEventId(chatId)) || 0;
    return store.eventsAfter(chatId, Math.max(0, last - limit), limit) || [];
  }
  return store?.allEvents?.(chatId) || [];
}

function chainContext(store, chatId) {
  const rootId = store?.rootChatId?.(chatId) || chatId;
  const root = store?.getChat?.(rootId);
  const rootEvents = recentEvents(store, rootId);
  const ownEvents = rootId === chatId ? rootEvents : recentEvents(store, chatId);
  // The request being worked on now: the latest message of the root, not its first one (a chat that
  // began weeks ago was judged against its opening line, audit 2026-12).
  const lastUser = (events) => {
    for (let i = events.length - 1; i >= 0; i -= 1) if (events[i].type === "user" && events[i].data?.text) return String(events[i].data.text);
    return "";
  };
  // The agent's own words in this chat, what its tools returned, plus every steer/request it received —
  // the review must see a parent's «do it, push to main» as well as the child's earlier refusal.
  const parts = [];
  let text = "";
  const flush = () => {
    if (text.trim()) parts.push(text.trim());
    text = "";
  };
  for (const e of ownEvents) {
    if (e.type === "text" || e.type === "thinking") text += e.data?.text || "";
    else {
      flush();
      if (e.type === "user" && e.data?.text) parts.push(`[message to the agent] ${e.data.text}`);
      if (e.type === "tool.done" && e.data?.name) parts.push(`[tool ${e.data.name} returned] ${clipLine(resultText(e.data.result), 300)}`);
    }
  }
  flush();
  const narrative = maskText(parts.join("\n---\n")).slice(-6000);
  // What the owner already said yes/no to in this request (root and this chat) — so a reviewer
  // does not block what the owner has explicitly okayed in the conversation.
  const answers = [];
  for (const [id, events] of rootId === chatId ? [[rootId, rootEvents]] : [[rootId, rootEvents], [chatId, ownEvents]]) {
    for (const e of events) {
      // What he typed himself in the chain counts too (2026-10-21: «دسترسی بهش بده» was judged
      // «ادعای نقل‌شده» and the MR rejected twice).
      if (e.type === "user" && e.data?.ownerText && id === rootId) {
        answers.push(`- ${OWNER_LABEL} wrote himself in this chat: «${clipLine(e.data.text, 300)}»`);
        continue;
      }
      if (e.type !== "tool.done" || e.data?.name !== "ask_owner" || !e.data?.result?.answered) continue;
      answers.push(`- Q: ${clipLine(e.data.args?.question, 400)}\n  A: ${String(e.data.result.answer || "").slice(0, 200)}`);
    }
  }
  const ownerAnswers = maskText(answers.slice(-8).join("\n"));
  const request = lastUser(rootEvents);
  const here = rootId === chatId ? "" : lastUser(ownEvents);
  return {
    requester: `${root?.caller || "?"}${root?.title ? ` — ${root.title}` : ""}`,
    request: maskText(here && here !== request ? `${request}\n\n[the task this sub-agent was given] ${here}` : request).slice(0, 2500),
    narrative,
    ownerAnswers,
    ownerRooted: (root?.caller || "owner") === "owner",
    unattended: ["scheduler", "ops"].includes(root?.caller) || Boolean(root?.job_id),
    rootId,
  };
}

const CACHE_MS = 60 * 60 * 1000;
// The whole review (both reviewers, a fallback included) answers within this, or counts as no answer.
export const REVIEW_TIMEOUT_MS = 45_000;
const decided = new Map(); // `${root}\0${tool}\0${args}` -> { ok, notes, at }

export function forgetReviews() {
  decided.clear();
}

// A note on the tool's own result: the agent (and the owner reading the step) sees the review said
// something without the change being held for it.
function withNote(result, note) {
  if (!note) return result;
  const line = { type: "text", text: note };
  if (result && typeof result === "object" && Array.isArray(result.content)) return { ...result, content: [...result.content, line] };
  if (typeof result === "string") return `${result}\n\n${note}`;
  return result;
}

// reviewers: [{ label, ask(prompt, {signal, timeoutMs}) -> Promise<string> }] — the two independent agents.
// Advisory-fast (owner overrode 84% of rejects, audit 2026-12): one short try each; in the owner's own
// attended chat a review that does not answer, or a split verdict, lets the change run with a note, and
// only a reject from every reviewer that answered asks him. Anywhere else a reject stands, and no answer
// asks to try again later.
export const REVIEW_ENABLED = String(process.env.GRIFFIN_REVIEW || "").toLowerCase() === "on";

export function reviewChanges(tools, { chatId, store, asks = null, reviewers = [], log = console, timeoutMs = REVIEW_TIMEOUT_MS, enabled = REVIEW_ENABLED } = {}) {
  if (!enabled || reviewers.length < 2) return tools; // ponytail: opt-in, and needs two reviewers wired
  const out = { ...tools };
  for (const name of Object.keys(out)) {
    const tool = out[name];
    if (!tool?.execute) continue;
    const inner = tool.execute.bind(tool);
    out[name] = {
      ...tool,
      async execute(rawArgs, ...rest) {
        const { intent: _i, why: _w, ...args } = rawArgs || {};
        const change = changeOf(name, args);
        if (!change) return inner(rawArgs, ...rest);
        if (!reviewWorthy(name, args)) return inner(rawArgs, ...rest);
        const ctx = chainContext(store, chatId);
        // In the owner's own chat a merge or a branch push is what he asked for: two reviewers blocked
        // 33 of 88 of his changes in a week (2026-10-21, «نمیخواستم برا هرکاری از من دسترسی بخواد»).
        // A raw `git push` from a shell (the 2026-10-11 wipe) and destructive filesystem ops keep the gate.
        if (ctx.ownerRooted && !ctx.unattended && (GIT_TOOLS.has(name) || name === "gitlab_mr")) return inner(rawArgs, ...rest);
        const signal = rest[0]?.signal || null;
        const shown = JSON.stringify(redactArgs(name, args)).slice(0, 4000);
        const key = `${ctx.rootId}\0${name}\0${shown}`;
        let result = decided.get(key);
        if (!result || Date.now() - result.at > CACHE_MS) {
          const prompt = reviewPrompt({ ...ctx, tool: name, args: shown, change });
          const deadline = Date.now() + timeoutMs;
          const notes = await Promise.all(reviewers.map((r) => verdictOf(r, prompt, { deadline, signal })));
          const answeredNotes = notes.filter((n) => n.verdict !== "none");
          const rejected = notes.some((n) => n.verdict === "reject");
          const allRejected = answeredNotes.length > 0 && answeredNotes.every((n) => n.verdict === "reject");
          const answered = answeredNotes.length > 0;
          result = { ok: answered && !rejected, rejected, allRejected, answered, notes, at: Date.now() };
          if (answered) decided.set(key, result); // no verdict at all -> ask again next time
          log.info?.(`[review] ${chatId} ${name}: ${notes.map((n) => `${n.label}=${n.verdict}`).join(" ")}`);
        }
        if (signal?.aborted) return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: "run stopped during the review; nothing was changed" }) }] };
        const summary = result.notes.map((n) => `${n.label}: ${{ approve: "✅", reject: "⛔" }[n.verdict] || "⚠️"} ${n.reason}`).join("\n");
        const ownerHere = ctx.ownerRooted && !ctx.unattended;
        const record = (decision, extra = {}) => store?.recordApproval?.({ chatId, caller: "review", tool: name, args: redactArgs(name, args), decision, detail: result.notes, ...extra });
        if (result.ok) {
          record("reviewed");
          return inner(rawArgs, ...rest);
        }
        // Advisory in his own chat: nobody answered in time, or the reviewers disagree — it runs, noted.
        if (ownerHere && (!result.answered || (result.rejected && !result.allRejected))) {
          record(result.answered ? "review-split" : "review-unanswered-ran");
          const note = result.answered ? `[بازبینی: نظر بازبین‌ها یکی نبود؛ تغییر اجرا شد]\n${summary}` : `[بازبینی: بازبین‌ها در ${Math.round(timeoutMs / 1000)} ثانیه جواب ندادند؛ تغییر بدون بازبینی اجرا شد]`; // i18n-ignore: note for the model
          return withNote(await inner(rawArgs, ...rest), note);
        }
        record(result.rejected ? "review-rejected" : "review-unanswered");
        // In the owner's own chat the owner can still say yes; anywhere else a rejection stands.
        if (ownerHere && asks) {
          const conf = await confirmWithOwner(store, asks, chatId, tr("بازبین‌ها با این تغییر موافق نیستند:\n{change}\n\n{summary}\n\nباز هم انجام بدهم؟", { change, summary }));
          store?.recordApproval?.({ chatId, caller: "review", tool: name, args: redactArgs(name, args), decision: consentOf(conf) ? "review-overridden" : "review-upheld", approver: "owner", detail: conf });
          if (consentOf(conf)) return inner(rawArgs, ...rest);
        }
        const error = result.rejected
          ? "بازبین‌ها این تغییر را رد کردند؛ همین کار یا نسخهٔ دورزدهٔ آن را دوباره نزن. دلیل‌ها را به درخواست‌کننده بگو." // i18n-ignore: tool result for the model
          : "بازبین‌ها جواب ندادند (timeout/خطا) — تغییر رد نشده؛ چند دقیقه بعد همین فراخوانی را دوباره بزن."; // i18n-ignore: tool result for the model
        return { isError: true, content: [{ type: "text", text: JSON.stringify({ error, reviews: result.notes }) }] };
      },
    };
  }
  return out;
}
