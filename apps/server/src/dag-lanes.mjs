// Bounded waves of parallel subtasks (2026-12-06, phase 4 of the token-efficiency upgrade).
// The orchestrator chat (peers.mjs run_workers) hands a plan of small tasks to workers. This module
// is the pure part: it decides which tasks may run together and turns a finished worker into a
// receipt small enough to read cheaply. No model, no I/O.
//
// A plan is [{ id, request, deps?: [id], writes?: [path] }]. planWaves returns waves of ids:
//   - acyclic: a dependency cycle, an unknown dep, a self dep or a duplicate id is refused;
//   - a task runs only after every task it depends on is in an EARLIER wave;
//   - two tasks of one wave never write overlapping paths (the later one waits a wave);
//   - a wave holds at most `maxParallel` tasks;
//   - with serialWrites, a wave holds at most ONE task that writes (lanes share the chat's worktree and
//     its git index: two writers at once race even on different paths).
// peers.mjs run_workers starts the next wave by itself once a wave's receipts are in (2026-12-18),
// feeding each task the receipts of the tasks it depends on; the orchestrator is woken when it ends.

import { estimateTextTokens, fitPrefix } from "./token-estimate.mjs";

export const MAX_TASKS = 12;
export const DEFAULT_PARALLEL = 3;
export const RECEIPT_TOKENS = 400;

const clean = (path) => String(path ?? "").trim().replace(/\/+/g, "/").replace(/\/$/, "");

/** Do two path scopes overlap (one is the other, or inside it)? "" and "/" mean everything. */
export function scopesOverlap(a, b) {
  const x = clean(a);
  const y = clean(b);
  if (!x || !y) return true;
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

/** Do two lists of write paths touch the same place? */
export const writesConflict = (a = [], b = []) => a.some((p) => b.some((q) => scopesOverlap(p, q)));

/**
 * { ok: true, waves: [[id…], …] } or { ok: false, error }. Input order decides ties, so the same
 * plan always gives the same waves.
 */
export function planWaves(tasks, { maxParallel = DEFAULT_PARALLEL, serialWrites = false } = {}) {
  if (!Array.isArray(tasks) || !tasks.length) return { ok: false, error: "tasks must be a non-empty list" };
  if (tasks.length > MAX_TASKS) return { ok: false, error: `at most ${MAX_TASKS} tasks in one plan` };
  const limit = Math.max(1, Math.floor(Number(maxParallel)) || DEFAULT_PARALLEL);
  const byId = new Map();
  for (const task of tasks) {
    const id = String(task?.id ?? "").trim();
    if (!id) return { ok: false, error: "every task needs an id" };
    if (byId.has(id)) return { ok: false, error: `duplicate task id: ${id}` };
    byId.set(id, { id, deps: [...new Set((task.deps || []).map((d) => String(d).trim()).filter(Boolean))], writes: (task.writes || []).map(clean) });
  }
  for (const task of byId.values()) {
    for (const dep of task.deps) {
      if (dep === task.id) return { ok: false, error: `task ${task.id} depends on itself` };
      if (!byId.has(dep)) return { ok: false, error: `task ${task.id} depends on an unknown task: ${dep}` };
    }
  }
  // Longest-path level of each task; a cycle never resolves and is refused.
  const level = new Map();
  const visiting = new Set();
  const levelOf = (id) => {
    if (level.has(id)) return level.get(id);
    if (visiting.has(id)) return -1;
    visiting.add(id);
    let best = 0;
    for (const dep of byId.get(id).deps) {
      const l = levelOf(dep);
      if (l < 0) return -1;
      best = Math.max(best, l + 1);
    }
    visiting.delete(id);
    level.set(id, best);
    return best;
  };
  for (const id of byId.keys()) if (levelOf(id) < 0) return { ok: false, error: "the plan has a dependency cycle" };

  const waves = [];
  const placed = new Map(); // id -> wave index
  // By level (stable: input order breaks ties), so every dependency is placed before the task needing it.
  for (const id of [...byId.keys()].sort((a, b) => level.get(a) - level.get(b))) {
    const task = byId.get(id);
    // Not before the wave after its latest dependency, nor before its own level.
    let index = Math.max(level.get(id), ...task.deps.map((dep) => placed.get(dep) + 1), 0);
    for (;; index += 1) {
      const wave = waves[index] || [];
      const crowded = wave.length >= limit;
      const clash = wave.some((other) => writesConflict(task.writes, byId.get(other).writes) || (serialWrites && task.writes.length > 0 && byId.get(other).writes.length > 0));
      if (!crowded && !clash) break;
    }
    (waves[index] ||= []).push(id);
    placed.set(id, index);
  }
  return { ok: true, waves: waves.filter((w) => w?.length) };
}

const clipTokens = (text, tokens) => {
  const value = String(text ?? "").replace(/\s+\n/g, "\n").trim();
  return estimateTextTokens(value) <= tokens ? value : `${fitPrefix(value, Math.max(1, tokens - 4)).trimEnd()}…`;
};

/**
 * The receipt a worker leaves for its orchestrator, under `maxTokens` (estimated). The evidence
 * fields (tools used, failures) come from the run's own events, never from what the worker says it did.
 *   { id, status, summary, tools: [name], failures: [string], unknowns: [string] }
 */
export function compactReceipt({ id, status, summary = "", tools = [], failures = [], unknowns = [] }, { maxTokens = RECEIPT_TOKENS } = {}) {
  const used = [...new Set(tools)].slice(0, 12);
  // i18n-ignore-start: receipt for the model
  const head = `[رسید کارگر ${id} — ${status}]`;
  const meta = [
    used.length ? `ابزارهای اجراشده (از رویدادهای اجرا): ${used.join(", ")}` : "هیچ ابزاری اجرا نشد",
    failures.length ? `خطای ابزار (${failures.length}): ${failures.slice(-3).map((f) => clipTokens(f, 30)).join(" | ")}` : "",
    unknowns.length ? `نامعلوم: ${unknowns.slice(0, 2).map((u) => clipTokens(u, 30)).join(" · ")}` : "",
  ].filter(Boolean);
  const fixed = `${head}\n${meta.join("\n")}\n`;
  const room = Math.max(40, maxTokens - estimateTextTokens(fixed));
  const text = `${fixed}${clipTokens(summary || "(بدون متن)", room)}`;
  // i18n-ignore-end
  return { text, tokens: estimateTextTokens(text) };
}
