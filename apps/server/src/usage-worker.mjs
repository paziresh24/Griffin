// The usage reads and the message search, each on a thread and a read-only connection of its own
// (usage-read.mjs and chat-search.mjs say why).
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { attachArchive, inBothFiles } from "./archive-db.mjs";
import { chatHits } from "./chat-search.mjs";
import { usageAnswers, usageReads } from "./usage-read.mjs";

const IDLE_MS = 10 * 60_000;

/**
 * usageAnswers' functions, each a promise. A worker that dies hands its questions to `fallback` (the same
 * functions on the server's own connection); one that is only slow does not — that read would hold the
 * server for as long — so after `waitMs` the question fails.
 */
export function createUsageWorker({ file, fallback, waitMs = 180_000, idleMs = IDLE_MS, log = console, kind = "usage" }) {
  let worker = null;
  let idle = null;
  let off = 0; // no new worker before this (ms), after one failed
  let last = 0;
  const waiting = new Map(); // question number -> { settle, retry }
  function stop() {
    clearTimeout(idle);
    const gone = worker;
    worker = null;
    gone?.removeAllListeners();
    gone?.terminate().catch(() => {});
    for (const { retry } of [...waiting.values()]) retry();
  }
  function start() {
    worker = new Worker(new URL(import.meta.url), { workerData: { usageFile: file, kind } });
    worker.unref();
    worker.on("message", ({ n, value, error }) => waiting.get(n)?.settle(error, value));
    const lost = (why) => {
      log.error?.(`[${kind}] worker: ${why}`);
      off = Date.now() + 60_000;
      stop();
    };
    worker.on("error", (error) => lost(error.message));
    worker.on("exit", (code) => lost(`exited ${code}`));
  }
  const ask = (call) => (...args) => new Promise((resolve, reject) => {
    const here = () => {
      try {
        resolve(fallback[call](...args));
      } catch (error) {
        reject(error);
      }
    };
    if (!worker) {
      if (Date.now() < off) return void here();
      start();
    }
    clearTimeout(idle);
    const n = (last += 1);
    const done = () => {
      clearTimeout(timer);
      waiting.delete(n);
      if (waiting.size) return;
      clearTimeout(idle);
      idle = setTimeout(stop, idleMs);
      idle.unref?.();
    };
    const settle = (error, value) => {
      done();
      if (error) reject(new Error(error));
      else resolve(value);
    };
    const timer = setTimeout(() => settle(`${kind} read: no answer in ${Math.round(waitMs / 1000)} s`), waitMs);
    timer.unref?.();
    waiting.set(n, { settle, retry: () => (done(), here()) });
    worker.postMessage({ n, call, args });
  });
  return { ...Object.fromEntries(Object.keys(fallback).map((call) => [call, ask(call)])), stop };
}

/** { hits(query, options) } of chat-search.mjs. A worker that dies fails its questions: a search never runs on the server's thread. */
export const createSearchWorker = (options) => createUsageWorker({ waitMs: 120_000, ...options, kind: "search", fallback: { hits() { throw new Error("search worker restarting"); } } });

if (!isMainThread && workerData?.usageFile) {
  const db = new DatabaseSync(workerData.usageFile, { readOnly: true });
  const archived = attachArchive(db, workerData.usageFile, { create: false });
  const answers = workerData.kind === "search"
    ? { hits: (query, options) => chatHits(db, query, { ...options, archived }) }
    : usageAnswers(usageReads({ db, both: inBothFiles(archived) }));
  parentPort.on("message", ({ n, call, args }) => {
    try {
      parentPort.postMessage({ n, value: answers[call](...args) });
    } catch (error) {
      parentPort.postMessage({ n, error: error?.message || String(error) });
    }
  });
}
