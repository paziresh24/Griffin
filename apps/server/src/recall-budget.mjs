// A token budget for the knowledge that rides in the prompt (2026-12-06, phase 3 of the
// token-efficiency upgrade). knowledge.mjs already capped recall by characters (24 000), which is
// ~8 000 tokens of English but ~14 000 of Persian, and it dropped a refused or overflowing note
// without a trace. Here the cap is in estimated tokens (token-estimate.mjs) and every note gets a
// reason the owner can read back:
//   kept     — its body (or a cut of it, `cut: true`) is in the prompt
//   deferred — trusted, but over the budget or the count: it is in the index and readable with
//              knowledge_list {file}
//   refused  — not injectable at all (not reviewed and not trusted, expired, or empty)
// Trust itself is decided by knowledge.mjs / knowledge-trust.mjs; this module never widens it.
//
// GRIFFIN_RECALL_MAX_TOKENS sets the budget (default 12000, never below 500).

import { genv } from "./env.mjs";
import { estimateTextTokens, fitPrefix } from "./token-estimate.mjs";

export const recallBudgetTokens = () => Math.max(500, Number(genv("RECALL_MAX_TOKENS", 12000)) || 12000);

const MIN_ROOM = 120; // fewer tokens than this left: a cut would only be a stub, defer instead

/**
 * Walk `notes` (already in priority order: { file, title, body, trust }) and split them into what
 * the prompt carries and what is deferred. Both limits apply: tokens and characters.
 *  - maxTokens / maxChars: the budgets; max: the most bodies.
 *  - cutMark(note): the text added after a cut body ("" for none).
 * Returns { full, deferred, audit } — `audit` has one entry per note: { file, trust, reason, tokens, cut? }.
 */
export function takeWithinBudget(notes, { maxTokens = recallBudgetTokens(), maxChars = Infinity, max = Infinity, cutMark = () => "" } = {}) {
  const full = [];
  const deferred = [];
  const audit = [];
  let tokensLeft = maxTokens;
  let charsLeft = maxChars;
  for (const note of notes) {
    const title = String(note.title || "");
    const body = String(note.body || "");
    const own = estimateTextTokens(title) + estimateTextTokens(body);
    const roomOk = full.length < max && charsLeft > 0 && tokensLeft >= MIN_ROOM;
    if (!roomOk) {
      deferred.push(note);
      audit.push({ file: note.file, trust: note.trust ?? null, reason: "deferred", tokens: own, why: full.length >= max ? "count" : "budget" });
      continue;
    }
    let chunk = body;
    let cut = false;
    if (own > tokensLeft || body.length > charsLeft) {
      chunk = fitPrefix(body.slice(0, Math.max(0, charsLeft)), Math.max(0, tokensLeft - estimateTextTokens(title)));
      cut = chunk.length < body.length;
    }
    const text = cut ? `${chunk}${cutMark(note)}` : chunk;
    const spent = estimateTextTokens(title) + estimateTextTokens(chunk);
    full.push({ ...note, body: text });
    audit.push({ file: note.file, trust: note.trust ?? null, reason: "kept", tokens: spent, ...(cut ? { cut: true } : {}) });
    tokensLeft -= spent;
    charsLeft -= chunk.length + title.length;
  }
  return { full, deferred, audit };
}

/** One line of counts for logs and the stored audit: {kept, deferred, refused, tokens}. */
export function auditSummary(audit = []) {
  const out = { kept: 0, deferred: 0, refused: 0, tokens: 0 };
  for (const entry of audit) {
    if (entry.reason in out) out[entry.reason] += 1;
    if (entry.reason === "kept") out.tokens += entry.tokens || 0;
  }
  return out;
}
