// Moves cold chats' events into the archive file and back (archive-db.mjs moveStep), on its own
// thread and connection so the disk reads and writes never hold the server's event loop. index.mjs
// asks for one batch at a time and paces them; each answer is { more, to, moved, ms, error }.
// synchronous=FULL on both files: a batch's copy is on disk before its source rows are deleted.
// Batches are sized to ~TARGET_MS of transactions: a server write waits for the one in progress (the
// server's busy wait holds its event loop), so none may be long. Never under MIN_BATCH: on a slow disk
// a batch costs its syncs whatever its size (measured: 100 rows 250 ms, 2000 rows 340 ms), so smaller
// ones only made the whole move five times longer.
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { attachArchive, healMove, moveStep, MOVE_BATCH } from "./archive-db.mjs";

const TARGET_MS = 40;
const MIN_BATCH = 500;
const db = new DatabaseSync(workerData.file);
db.exec("PRAGMA busy_timeout = 5000;");
attachArchive(db, workerData.file, { create: false });
db.exec("PRAGMA main.synchronous = FULL; PRAGMA archive.synchronous = FULL;");
healMove(db);
let size = MIN_BATCH;
let keep = null; // the last batch's chat while it has rows left: the next batch goes on with it
parentPort.on("message", ({ enabled = true, toArchive = false, coldDays, warmAsked = false } = {}) => {
  try {
    const step = moveStep(db, { enabled, toArchive, coldDays, warmAsked, batch: size, keep });
    keep = step.more && step.moved > 0 ? { chat: step.chat, to: step.to } : null;
    if (step.moved > 0) size = Math.max(MIN_BATCH, Math.min(MOVE_BATCH, Math.round((size * TARGET_MS) / Math.max(1, step.ms))));
    parentPort.postMessage(step);
  } catch (error) {
    keep = null;
    parentPort.postMessage({ more: false, error: error.message, ms: 0 });
  }
});
