// One backup on its own thread (backup.mjs): an online copy of the live database with SQLite's backup
// API in ONE step (a read snapshot the server's writes never disturb), checked, then
// gzipped. Nothing here runs on the server's event loop, but it shares the server's disk:
// - not VACUUM INTO: it reads every table in b-tree order (random reads all over a fragmented file) and
//   rebuilds every index into the copy. On a 13 GB database on a virtual disk of a few thousand IOPS it took 40+
//   minutes at the disk's limit (87% busy, 16 MB/s) and every page the server read waited behind it:
//   an hour of multi-second event-loop stalls, then a hang (2026-12-22). A page copy reads the file in
//   order (~200 MB/s on the same disk).
// - one step, not many small ones: between steps a write from another connection restarts the copy, so
//   on a busy server stepping rewrote the same file for half an hour and more (2026-11-04).
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync, backup } from "node:sqlite";
import { createReadStream, createWriteStream, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

// keep: where to leave the checked copy for the off-site run (backup-offsite.mjs); empty = drop it.
// archive: the same four for the archive file (archive-db.mjs), copied after the main one; null = none.
// The caller holds the archive mover while this runs, so the two copies agree on where each row is.
const { src, tmp, dest, keep, archive = null } = workerData;
const dropTmp = (file) => { for (const f of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) rmSync(f, { force: true }); };
const pageCopy = async (from, to) => {
  const live = new DatabaseSync(from, { readOnly: true });
  live.exec("PRAGMA busy_timeout = 5000;");
  await backup(live, to, { rate: 2 ** 31 - 1 }); // every page in one step
  live.close();
};
const gzipTo = (from, to) => pipeline(createReadStream(from), createGzip({ level: 6 }), createWriteStream(to, { mode: 0o600 }));
const leave = (from, to) => {
  if (!to) return;
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  renameSync(from, to);
};
try {
  await pageCopy(src, tmp);

  const copy = new DatabaseSync(tmp);
  // The chats table only: a page copy is exactly what the snapshot held, and a whole-file quick_check
  // reads 13 GB in random 4 KB pages (~20 minutes at the disk's limit, the other half of 2026-12-22).
  const check = copy.prepare("PRAGMA quick_check(chats)").get();
  const verdict = check ? Object.values(check)[0] : "no answer";
  const chats = copy.prepare("SELECT COUNT(*) AS n FROM chats").get().n;
  const events = copy.prepare("SELECT MAX(id) AS n FROM events").get().n || 0;
  copy.close();
  if (verdict !== "ok") throw new Error(`copy failed quick_check: ${verdict}`);

  await gzipTo(tmp, dest);
  const rawBytes = statSync(tmp).size;
  leave(tmp, keep);
  dropTmp(tmp);
  let archived = null;
  if (archive) {
    await pageCopy(archive.src, archive.tmp);
    const copyA = new DatabaseSync(archive.tmp);
    const opens = copyA.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'events'").get().n; // a page copy, like the main one: it opens and has its table
    copyA.close();
    if (opens !== 1) throw new Error("archive copy has no events table");
    await gzipTo(archive.tmp, archive.dest);
    archived = { bytes: statSync(archive.dest).size, rawBytes: statSync(archive.tmp).size };
    leave(archive.tmp, archive.keep);
    dropTmp(archive.tmp);
  }
  parentPort.postMessage({ ok: true, bytes: statSync(dest).size, rawBytes, chats, events, ...(archived ? { archive: archived } : {}) });
} catch (error) {
  dropTmp(tmp);
  rmSync(dest, { force: true });
  if (archive) {
    dropTmp(archive.tmp);
    rmSync(archive.dest, { force: true });
  }
  parentPort.postMessage({ ok: false, error: error.message });
}
