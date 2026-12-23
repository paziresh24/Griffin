// Copies the WAL into the database files on its own thread and connection (PASSIVE: it never waits for
// or blocks a reader or writer). SQLite otherwise does it inside whichever commit crosses 1000 pages,
// on the server's one thread: 1000 scattered pages and two syncs took 600 ms (p90 840) on a busy
// install's disk, a stall every few seconds of streaming (2026-12-23). index.mjs keeps a much higher
// automatic limit on its own connection for the case this worker is gone or cannot keep up.
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { ARCHIVE_SCHEMA, attachArchive } from "./archive-db.mjs";

const PASSES = 4;

// One round for one file. What is written during a pass is left for the next: the WAL starts over from
// its beginning only once a writer finds all of it copied, so a server that never stops writing needs
// the short second pass or the file only grows. { frames, copied } of the last pass.
export function checkpointFile(db, schema = "main", passes = PASSES) {
  let last = { frames: 0, copied: 0 };
  for (let i = 0; i < passes; i += 1) {
    const r = db.prepare(`PRAGMA ${schema}.wal_checkpoint(PASSIVE)`).get();
    last = { frames: Math.max(0, Number(r?.log) || 0), copied: Math.max(0, Number(r?.checkpointed) || 0) };
    if (r?.busy || last.copied >= last.frames) break;
  }
  return last;
}

if (parentPort && workerData?.file) {
  const db = new DatabaseSync(workerData.file);
  const archived = attachArchive(db, workerData.file, { create: false });
  const round = () => {
    try {
      checkpointFile(db);
      if (archived) checkpointFile(db, ARCHIVE_SCHEMA);
    } catch (error) {
      parentPort.postMessage({ error: error.message });
    }
  };
  setInterval(round, workerData.everyMs || 5_000);
  parentPort.postMessage({ ready: true });
}
