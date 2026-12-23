// A chat's events lie scattered over the whole database file. Once they are out of the system's page
// cache, reading 2000 of them waits for ~2000 disk reads: 2-4 s on the server's one thread, and after a
// restart every open chat needs that (a 13 GB file: 1 GB read and minutes of stalls, 2026-12-23). A
// worker thread reads the same rows first (read-ahead-worker.mjs) while the server goes on serving.
// Best effort: no worker, or no answer in `waitMs`, and the caller just reads.
import { Worker } from "node:worker_threads";

const IDLE_MS = 120_000;

export function createReadAhead({ file, waitMs = 15_000, idleMs = IDLE_MS, log = console }) {
  let worker = null;
  let idle = null;
  let off = 0; // no new worker before this (ms), after one failed
  let last = 0;
  const waiting = new Map(); // request number -> done
  function stop() {
    clearTimeout(idle);
    const gone = worker;
    worker = null;
    gone?.removeAllListeners();
    gone?.terminate().catch(() => {});
    for (const done of [...waiting.values()]) done();
  }
  function start() {
    worker = new Worker(new URL("./read-ahead-worker.mjs", import.meta.url), { workerData: { file } });
    worker.unref();
    worker.on("message", (n) => waiting.get(n)?.());
    const lost = (why) => {
      log.error?.(`[read-ahead] worker: ${why}`);
      off = Date.now() + 60_000;
      stop();
    };
    worker.on("error", (error) => lost(error.message));
    worker.on("exit", (code) => lost(`exited ${code}`));
  }
  function ask(request) {
    if (!worker) {
      if (Date.now() < off) return Promise.resolve();
      start();
    }
    clearTimeout(idle);
    idle = setTimeout(stop, idleMs);
    idle.unref?.();
    const n = (last += 1);
    return new Promise((resolve) => {
      const timer = setTimeout(() => done(), waitMs);
      const done = () => {
        clearTimeout(timer);
        waiting.delete(n);
        resolve();
      };
      waiting.set(n, done);
      worker.postMessage({ n, ...request });
    });
  }
  return {
    events: (chatId, afterId, limit) => ask({ chatId, afterId: Number(afterId) || 0, limit }),
    snap: (chatId) => ask({ chatId }),
    stop,
  };
}
