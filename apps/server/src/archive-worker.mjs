// Moves archived chats' events into the archive file and back (archive-db.mjs moveStep), on its own
// thread and connection so the disk reads and writes never hold the server's event loop. index.mjs
// asks for one batch at a time and paces them; each answer is { more, to, moved, ms, error }.
// synchronous=FULL on both files: a batch's copy is on disk before its source rows are deleted.
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { attachArchive, healMove, moveStep } from "./archive-db.mjs";

const db = new DatabaseSync(workerData.file);
db.exec("PRAGMA busy_timeout = 5000;");
attachArchive(db, workerData.file, { create: false });
db.exec("PRAGMA main.synchronous = FULL; PRAGMA archive.synchronous = FULL;");
healMove(db);
parentPort.on("message", ({ enabled = true, toArchive = false } = {}) => {
  const started = Date.now();
  try {
    parentPort.postMessage({ ...moveStep(db, { enabled, toArchive }), ms: Date.now() - started });
  } catch (error) {
    parentPort.postMessage({ more: false, error: error.message, ms: Date.now() - started });
  }
});
