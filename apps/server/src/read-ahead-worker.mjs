// Reads the rows a cold fold is about to need, on its own thread and connection, and throws them away:
// they are then in the operating system's page cache and the server's own read takes tens of
// milliseconds (read-ahead.mjs).
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { attachArchive } from "./archive-db.mjs";

const db = new DatabaseSync(workerData.file, { readOnly: true });
const schemas = attachArchive(db, workerData.file, { create: false }) ? ["main", "archive"] : ["main"];
const events = schemas.map((s) => db.prepare(`SELECT id, run_id, type, data, at FROM ${s}.events INDEXED BY events_chat WHERE chat_id = ? AND id > ? ORDER BY id LIMIT ?`));
const snap = db.prepare("SELECT body FROM timeline_snaps WHERE chat_id = ?");
parentPort.on("message", ({ n, chatId, afterId = null, limit = 0 }) => {
  try {
    if (afterId == null) snap.get(chatId);
    else for (const q of events) for (const row of q.iterate(chatId, afterId, limit)) void row;
  } catch {
    /* the server reads it itself */
  }
  parentPort.postMessage(n);
});
