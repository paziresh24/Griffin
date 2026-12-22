// Scans kv and the multi-GB events/blobs tables on a read-only connection in its own worker thread,
// so finding orphan chat kv keys and unreferenced «چرا؟» rule blobs never blocks the server's HTTP
// event loop (on a busy install's 12 GB database, running gcOrphanBlobs on the main thread stalled requests
// for 2-70 s and tripped Docker healthchecks 7 minutes after every restart).
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { findSweepCandidates } from "./db.mjs";
import { attachArchive } from "./archive-db.mjs";

const { file, startedAt, chunk = 10_000, pauseMs = 15 } = workerData || {};
const pause = () => new Promise((resolve) => setTimeout(resolve, pauseMs));

(async () => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA cache_size = -8000;");
    attachArchive(db, file, { create: false }); // archived chats' manifests count too
    const result = await findSweepCandidates(db, { startedAt, chunk, pause });
    parentPort.postMessage(result);
  } finally {
    try { db.close(); } catch {}
  }
})().catch((error) => parentPort.postMessage({ error: String(error?.message || error) }));
