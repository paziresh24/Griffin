#!/usr/bin/env node
// Gives a database file's free pages back to the disk (VACUUM), e.g. the main file after archived chats
// moved to the archive file (src/archive-db.mjs): SQLite reuses free pages for new writes but never
// shrinks the file on its own. Owner-run only, with the app STOPPED — VACUUM holds the file for its
// whole run (minutes for gigabytes) and the app's writes would fail meanwhile. Needs free disk next to
// the file of about twice what is in use (the rebuilt copy, and the WAL it passes through).
//   docker stop griffin
//   docker run --rm -v griffin-data:/data ghcr.io/paziresh24/griffin:latest node apps/server/scripts/vacuum-db.mjs /data/griffin.sqlite
//   docker start griffin
import { DatabaseSync } from "node:sqlite";
import { statfsSync } from "node:fs";
import path from "node:path";

const file = process.argv[2];
if (!file) {
  console.error("usage: vacuum-db.mjs <database file>");
  process.exit(2);
}
// The rebuilt copy goes next to the file, not to the container's /tmp.
process.env.SQLITE_TMPDIR = path.dirname(path.resolve(file));
const db = new DatabaseSync(file);
db.exec("PRAGMA busy_timeout = 0;");
const pragma = (name) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get())[0]);
const page = pragma("page_size");
const total = pragma("page_count") * page;
const used = total - pragma("freelist_count") * page;
const fs = statfsSync(path.dirname(path.resolve(file)));
const free = fs.bavail * fs.bsize;
const mb = (n) => `${Math.round(n / 1024 ** 2)} MB`;
console.log(`${file}: ${mb(total)}, ${mb(used)} in use, ${mb(free)} free on its disk`);
if (free < used * 2 + 512 * 1024 ** 2) {
  console.error(`not enough free disk: about ${mb(used * 2 + 512 * 1024 ** 2)} needed`);
  process.exit(1);
}
const started = Date.now();
db.exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
console.log(`done in ${Math.round((Date.now() - started) / 1000)} s: ${mb(pragma("page_count") * page)}`);
db.close();
