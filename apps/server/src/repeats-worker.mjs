// repeats.mjs on its own thread and connection. index.mjs asks for one step at a time and paces them; each
// answer is { more, ms, total, error }. A step is sized to ~TARGET_MS of transaction, like archive-worker.mjs.
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { attachArchive } from "./archive-db.mjs";
import { dropOldSnap, REPEATS_DONE, repeatsSchemas, repeatsStep } from "./repeats.mjs";

const TARGET_MS = 40;
const [MIN, MAX] = [500, 4000];
const db = new DatabaseSync(workerData.file);
db.exec("PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
const left = repeatsSchemas(attachArchive(db, workerData.file, { create: false }));
let limit = MIN;
let total = 0;
parentPort.on("message", () => {
  try {
    if (dropOldSnap(db, workerData.fold)) return void parentPort.postMessage({ more: true, ms: 0 });
    const step = repeatsStep(db, { schema: left[0], limit });
    limit = Math.max(MIN, Math.min(MAX, Math.round((limit * TARGET_MS) / Math.max(1, step.ms))));
    if (!step.more) {
      total += step.total;
      left.shift();
      if (!left.length) db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(REPEATS_DONE, JSON.stringify(total));
    }
    parentPort.postMessage({ more: left.length > 0, ms: step.ms, total });
  } catch (error) {
    parentPort.postMessage({ more: false, ms: 0, error: error.message });
  }
});
