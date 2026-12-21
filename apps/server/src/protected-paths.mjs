// The access fences, apart from tool-builder.mjs so CI can load them without the app's packages
// (deploy/ci/auto-merge.mjs runs in a scheduled pipeline with no npm ci).

// The files that decide who may do what. A tool built on request never changes them.
export const PROTECTED = [
  /^apps\/server\/src\/guard\.mjs$/,
  /^apps\/server\/src\/review\.mjs$/,
  /^apps\/server\/src\/tool-builder\.mjs$/,
  /^apps\/server\/src\/protected-paths\.mjs$/,
  /^apps\/server\/src\/prompt\.mjs$/,
  /^apps\/server\/src\/auth\.mjs$/,
  /^apps\/server\/src\/peer-auth\.mjs$/,
  /^apps\/server\/src\/redact\.mjs$/,
  /^apps\/server\/src\/sim\.mjs$/,
  /^apps\/server\/src\/agents\/profiles\.mjs$/,
  // Where the fences are wired and enforced (audit 2026-12, High-6): the run's tool filtering and
  // gating (index.mjs), the non-Claude shell/file tools and their guards, who counts as the owner.
  /^apps\/server\/src\/index\.mjs$/,
  /^apps\/server\/src\/(knowledge-trust|owner-exec|handoff|colleague-access|asks|media|repo-tools|secrets|listen)\.mjs$/,
  /^apps\/server\/src\/providers\/(file-scope|host-spawn|local-tools|state-guard|acp-core)\.mjs$/,
  /^apps\/broker\/src\/(vault|secretbox|server)\.mjs$/,
  /^deploy\//,
  /^Dockerfile/,
  /^\.gitlab-ci/,
];
// The quota lists: a new tool name may be added, nothing removed or widened.
const ADD_ONLY = /^apps\/server\/src\/agents\/registry\.mjs$/;
// What an added registry line may be: tool-name string items of a list, nothing else (audit High-6:
// «only additions» let an agent add `tools: "*"`, a new caller row, or code). A shell, secret, write
// or install-control tool is never added this way, even as a plain name — that widens a quota.
const ADDED_NAME_LINE = /^\+\s*("[a-z][a-z0-9_]{0,63}",\s*)+$/;
const NEVER_ADDED = /"(debug_exec|ssh_exec|kube_(exec|secret|copy_secret|create|delete)|infisical_[a-z_]+|pg_query|git_push|gitlab_(propose|mr|pipeline|project_member)|mikrotik_[a-z_]+|mcp_server_[a-z_]+|engine_manage|connection_manage|app_settings_set|telegram_[a-z_]+|agent_[a-z_]+|self_fix|jobs_[a-z_]+|chrome_[a-z_]+|arvan_[a-z_]+|nsin_[a-z_]+|vcenter_[a-z_]+|cnpg_[a-z_]+|incident_source_set)"/;

// i18n-ignore-start: reasons go into a model tool result
/** Why a diff (gitlab_mr_changes files) may not be merged by an agent, or null. */
export function protectedTouch(files = []) {
  const hit = files.filter((f) => [f.path, f.oldPath].some((p) => p && PROTECTED.some((re) => re.test(p))));
  if (hit.length) return `به فایل‌های مرز دسترسی دست می‌زند: ${hit.map((f) => (f.oldPath && f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path)).join("، ")}`;
  for (const f of files) {
    if (![f.path, f.oldPath].some((p) => p && ADD_ONLY.test(p))) continue;
    if (f.oldPath && f.oldPath !== f.path) return `${f.oldPath} جابه‌جا شده`;
    if (f.deletedFile || f.newFile) return `${f.path} ساخته یا حذف شده`;
    if (f.diffOmitted || f.tooLargeForGitlab) return `دیف ${f.path} کامل دیده نشد`;
    if (f.removed > 0 || /^-(?!--)/m.test(f.diff || "")) return `در ${f.path} سطری حذف یا عوض شده (فقط افزودن نام ابزار مجاز است)`;
    const added = String(f.diff || "").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
    const bad = added.find((l) => !ADDED_NAME_LINE.test(l) || NEVER_ADDED.test(l));
    if (bad) return `در ${f.path} سطر افزوده‌شده فقط نام ابزار تازه نیست یا ابزار حساسی را به سهمیه‌ها می‌افزاید: ${bad.slice(0, 120)}`;
  }
  return null;
}
// i18n-ignore-end
