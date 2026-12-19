// Block direction (owner 2026-10-25: «انگلیسی فورس چپ‌چین، فارسی فورس راست‌چین»): a Persian sentence
// full of English names (GitLab, pod, namespace) stays RTL; an English sentence that only quotes a
// Persian word («روایت», "سلام", `code`) is LTR. Quoted, code and URL spans don't vote; then a block
// is RTL when at least one word in five is Persian. Nothing left to vote: any Persian → RTL.

import { healRepeatedStream } from "@griffin/timeline";

const RTL = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const LTR = /[A-Za-z]/;
const RTL_WORD = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g;
const LTR_WORD = /[A-Za-z]+/g;
const NOT_VOTING = /```[\s\S]*?(```|$)|`[^`\n]*(`|$)|«[^»\n]*(»|$)|"[^"\n]*("|$)|“[^”\n]*(”|$)|\bhttps?:\/\/\S+|\]\([^)\s]*\)?/g;

const DIR_SAMPLE_MAX = 4096;
const MIN_REPEAT_UNIT = 120;

export function textDir(value) {
  const full = String(value || "");
  const text = full.length > DIR_SAMPLE_MAX ? full.slice(0, DIR_SAMPLE_MAX) : full;
  const voting = text.replace(NOT_VOTING, " ");
  const rtl = (voting.match(RTL_WORD) || []).length;
  const ltr = (voting.match(LTR_WORD) || []).length;
  if (rtl || ltr) return rtl && rtl * 4 >= ltr ? "rtl" : "ltr";
  if (RTL.test(text)) return "rtl";
  if (LTR.test(text)) return "ltr";
  return "auto";
}

/**
 * Collapses exact back-to-back whole-message or chunk-by-chunk repeats (e.g. a CLI transport or
 * writePending re-entrancy emitting chunks hundreds of times in one run).
 */
export function cleanMarkdownText(value) {
  return healRepeatedStream(value);
}

// A tool row's short target (Karsara skin): paths, commands, URLs and patterns stay LTR monospace;
// text that opens with a Persian letter (AskUserQuestion's question) reads right to left, in the text
// face. The first strong letter decides, so «/docs/<Persian name>.md» stays a path.
const FIRST_STRONG = /[A-Za-z\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
export function targetLook(value) {
  const first = String(value || "").match(FIRST_STRONG)?.[0] || "";
  return RTL.test(first) ? { dir: "rtl", className: "min-w-0 truncate text-xs" } : { dir: "ltr", className: "ltr min-w-0 truncate font-mono text-xs" };
}

export function isRtlText(value) {
  return textDir(value) === "rtl";
}

/**
 * Streamdown opens a table «تمام‌صفحه» in a portal on <body>, away from the answer's own dir: an
 * English table came out right-to-left (columns reversed) on the Persian page (audit 12-17). The
 * portal gets the direction of its own text.
 */
export function watchFullscreenTables(doc = globalThis.document) {
  if (!doc?.body || typeof MutationObserver === "undefined") return null;
  const fix = (node) => {
    if (node?.nodeType !== 1) return;
    const target = node.matches?.('[data-streamdown="table-fullscreen"]') ? node : node.querySelector?.('[data-streamdown="table-fullscreen"]');
    if (!target || target.hasAttribute("dir")) return;
    const table = target.querySelector("table");
    target.setAttribute("dir", textDir(table?.textContent || ""));
  };
  const watch = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) fix(node);
  });
  watch.observe(doc.body, { childList: true });
  return watch;
}
