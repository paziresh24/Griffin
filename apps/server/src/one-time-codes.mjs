// Single-use codes behind a link: a team invite today (team.mjs), the owner's first-login link later.
// Only the SHA-256 of a code is stored; a code works once, before it expires, for the purpose it was
// minted for. Consuming is one UPDATE, so two clicks racing on the same link cannot both win.
import crypto from "node:crypto";

const ready = new WeakSet();
function table(store) {
  if (ready.has(store)) return store.db;
  store.db.exec(`CREATE TABLE IF NOT EXISTS one_time_codes (
    hash TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    subject TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  )`);
  store.db.exec("CREATE INDEX IF NOT EXISTS one_time_codes_subject ON one_time_codes(purpose, subject)");
  ready.add(store);
  return store.db;
}

const hashOf = (code) => crypto.createHash("sha256").update(String(code || "").trim()).digest("hex");

/** A fresh code for `purpose` (and its `subject`, e.g. a user id): { code, expiresAt }. The raw code is never stored. */
export function mintCode(store, { purpose, subject = null, ttlMs = 72 * 3600_000, by = null, now = Date.now() }) {
  const db = table(store);
  const code = crypto.randomBytes(24).toString("base64url");
  const expiresAt = new Date(now + ttlMs).toISOString();
  db.prepare("INSERT INTO one_time_codes (hash, purpose, subject, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(hashOf(code), String(purpose), subject == null ? null : String(subject), by, new Date(now).toISOString(), expiresAt);
  return { code, expiresAt };
}

/** Uses up a code: its { subject, createdBy } when it was valid for `purpose`, else null (unknown, used, expired). */
export function consumeCode(store, { purpose, code, now = Date.now() }) {
  if (!code || typeof code !== "string" || code.length > 200) return null;
  const db = table(store);
  const at = new Date(now).toISOString();
  const hash = hashOf(code);
  const won = db.prepare("UPDATE one_time_codes SET used_at = ? WHERE hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?").run(at, hash, String(purpose), at).changes;
  if (!won) return null;
  const row = db.prepare("SELECT subject, created_by FROM one_time_codes WHERE hash = ?").get(hash);
  return { subject: row.subject, createdBy: row.created_by };
}

/** Every unused code of this purpose and subject stops working (a re-issued invite, a deleted user). */
export function revokeCodes(store, { purpose, subject }) {
  const db = table(store);
  db.prepare("UPDATE one_time_codes SET used_at = ? WHERE purpose = ? AND subject = ? AND used_at IS NULL").run(new Date().toISOString(), String(purpose), String(subject));
}

/** The newest still-open code's expiry for this purpose and subject (an invite not taken yet), or null. */
export function pendingCode(store, { purpose, subject, now = Date.now() }) {
  const db = table(store);
  return db.prepare("SELECT expires_at AS expiresAt FROM one_time_codes WHERE purpose = ? AND subject = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1").get(String(purpose), String(subject), new Date(now).toISOString()) || null;
}
