// The design gate (owner 2026-12-21: «طراحی‌ها بی‌دقت و بی‌اصول‌اند» — and a rule in the prompt is a hint, the
// code is the control). A turn that edited UI files is not done until a design_check after the last edit came
// back with no FAIL and a design_critique ran after it too; otherwise the runner sends the chat on with a
// nudge, at most DESIGN_GATE_ROUNDS times per message of the owner, then once more to report what is still open.
// Pure: the runner feeds it the turn's tool.done events (runner.mjs trackTail) and keeps the state per chat.

export const DESIGN_GATE_ROUNDS = 3;
const UI_FILE = /\.(jsx|tsx|vue|svelte|css|scss|html?)$/i;
const TAILWIND_CONFIG = /(^|[\\/])tailwind\.config\.[cm]?[jt]s$/i;
// The file-writing tools of every engine: Claude Code's, Griffin's own (local-tools, repo-tools) and the CLI
// agents' (opencode, Codex apply_patch, ACP edit/write).
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "repo_write", "repo_edit", "edit", "write", "apply_patch", "patch", "create_file", "str_replace_editor"]);
// The first lines design_check / design_critique write (design-check.mjs reportMarkdown, design-critique.mjs critiqueReport).
const CHECK_LINE = /design_check: (\d+|unavailable)\b(?: FAIL)?/;
const CRITIQUE_LINE = /design_critique: (?:\d+ blocking|unavailable)/;

export const isUiPath = (file) => UI_FILE.test(String(file || "")) || TAILWIND_CONFIG.test(String(file || ""));

/** The paths a file-writing tool call touched, from its arguments. */
// ponytail: a file written from Bash (sed, a heredoc, a generator) is invisible here; the gate sees only
// the file tools. Parsing shell commands for redirects is the upgrade if Bash edits turn out common.
export function touchedPaths(name, args) {
  if (!WRITE_TOOLS.has(name) || !args || typeof args !== "object") return [];
  // Codex's fileChange: { changes: [{ path, kind, diff }] } (providers/codex-cli.mjs).
  const changes = Array.isArray(args.changes) ? args.changes.map((c) => c?.path) : [];
  const out = [args.file_path, args.path, args.filePath, args.notebook_path, ...changes].filter((p) => typeof p === "string");
  for (const value of Object.values(args)) {
    if (typeof value !== "string") continue;
    for (const m of value.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)) out.push(m[1].trim());
  }
  return out;
}

export const newDesignState = () => ({ edit: 0, pass: 0, critique: 0, files: [] });

/** Folds one tool.done event (seq: a counter that only grows, across runs) into the state. */
export function observeDesign(state, event, seq) {
  if (event?.type !== "tool.done") return state;
  const name = String(event.data?.name || "").replace(/^mcp:/, "").split("__").pop();
  const ui = touchedPaths(name, event.data?.args).filter(isUiPath);
  if (ui.length) {
    state.edit = seq;
    state.files = [...new Set([...state.files, ...ui])].slice(-20);
  } else if (name === "design_check") {
    const m = CHECK_LINE.exec(JSON.stringify(event.data?.result ?? ""));
    if (m && (m[1] === "0" || m[1] === "unavailable")) state.pass = seq;
  } else if (name === "design_critique" && CRITIQUE_LINE.test(JSON.stringify(event.data?.result ?? ""))) state.critique = seq;
  return state;
}

/** Two observations of one chat (a turn's and the earlier rounds') as one. */
export function mergeDesign(a, b) {
  if (!a) return b || newDesignState();
  if (!b) return a;
  return { edit: Math.max(a.edit, b.edit), pass: Math.max(a.pass, b.pass), critique: Math.max(a.critique, b.critique), files: [...new Set([...a.files, ...b.files])].slice(-20) };
}

/** True while UI changed and no passing check plus critique came after the last change. */
export const designOpen = (state) => Boolean(state?.edit) && !(state.pass > state.edit && state.critique > state.edit);

/** The next nudge for a chat that already had `rounds` of them: { round, last } or null when it is over. */
export function nextDesignRound(state, rounds = 0) {
  if (!designOpen(state) || rounds > DESIGN_GATE_ROUNDS) return null;
  return { round: rounds + 1, last: rounds === DESIGN_GATE_ROUNDS };
}

// i18n-ignore-start: prompt for the model
export function designGateNudge({ round, last, files = [] }) {
  const head = "[تذکر سیستمی — این پیام را سیستم فرستاده، نه Owner] ";
  if (last) {
    return head + `${DESIGN_GATE_ROUNDS} دور بررسی طراحی تمام شد و هنوز پاس نشده. دیگر چیزی را عوض نکن. در جواب نهایی‌ات صادقانه و فهرست‌وار بگو کدام FAILهای design_check و کدام یافته‌های design_critique هنوز باز مانده‌اند (یا کدام اجرا نشد و چرا)؛ کار را تمام‌شده جلوه نده.`;
  }
  const list = files.length ? ` (${files.slice(-6).join("، ")})` : "";
  return (
    head +
    `در این کار فایل‌های رابط کاربری عوض شد${list} ولی بعد از آخرین تغییر، بررسی طراحی پاس نشده است. پیش از جواب نهایی: ` +
    "۱) design_check را روی صفحه‌ای که ساختی اجرا کن — target: آدرس http(s) صفحه (سرور توسعه یا پیش‌نمایش) یا مسیر مطلق فایل html؛ files: همین فایل‌های تغییرکرده برای lint؛ اگر فایل توکن یا بریف هست tokens را هم بده و برای صفحهٔ فارسی dir: \"rtl\". " +
    "۲) همهٔ FAILها را درست کن و design_check را دوباره بزن تا FAIL صفر شود. " +
    "۳) بعد design_critique را اجرا کن (بازبین مستقل فقط اسکرین‌شات‌ها، بریف و متن کار Owner را می‌بیند؛ خلاصهٔ خودت را به او نده)، هر یافتهٔ عینیِ blocking/major را درست کن و هر دو را دوباره اجرا کن. " +
    `این دور ${round} از ${DESIGN_GATE_ROUNDS} است. جواب قبلی‌ات را تکرار نکن؛ فقط کار و نتیجه را بنویس.`
  );
}
// i18n-ignore-end
