import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EXT_ID, fetchExtension, insideDir, parseExtension } from "../../server/src/extensions/registry.mjs";

// The extension store (docs/plugins.md): installs register, submit versions of extensions they wrote,
// the store admin approves or rejects each version, and installs see what its visibility lets them.
// Nothing here runs an extension: a submission is fetched at its commit, read and scanned, then dropped.
//
// Visibility: private (only the install that owns it), link (anyone holding its link token), org
// (installs the admin marked as members of this store), public (everyone, listed).

export const VISIBILITY = ["private", "link", "org", "public"];
const MAX_FILE_SCAN = 1024 * 1024;
const MAX_FILES = 2000;
// Credentials an extension must never carry (docs/plugins.md: «هیچ رمزی داخل افزونه نیست»).
export const SECRET_PATTERNS = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["AWS key", /\bAKIA[0-9A-Z]{16}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ["GitLab token", /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ["API key", /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/],
];

export const hashToken = (token) => crypto.createHash("sha256").update(String(token || "")).digest("hex");
const newToken = (prefix) => `${prefix}_${crypto.randomBytes(24).toString("base64url")}`;
const now = () => new Date().toISOString();
const fail = (message, code = "invalid") => Object.assign(new Error(message), { code });

/** Every credential-looking string in a folder: [{file, kind}] (the value itself is never returned). */
export function scanSecrets(dir) {
  const found = [];
  let files = 0;
  const walk = (sub) => {
    for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      if (++files > MAX_FILES) return;
      const rel = path.join(sub, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile() && fs.statSync(path.join(dir, rel)).size <= MAX_FILE_SCAN) {
        const text = fs.readFileSync(path.join(dir, rel), "utf8");
        for (const [kind, re] of SECRET_PATTERNS) if (re.test(text)) found.push({ file: rel, kind });
      }
    }
  };
  walk("");
  return found;
}

/**
 * The automated checks of one submission: read it as an install would, scan it for credentials.
 * @returns {{ok, manifest, problems: string[]}}
 */
export function checkSubmission(dir) {
  const problems = [];
  let manifest = null;
  try {
    const ext = parseExtension(dir);
    manifest = {
      id: ext.id,
      name: ext.name,
      version: ext.version,
      description: ext.description,
      author: ext.author,
      engines: ext.engines,
      skills: ext.skills.map((s) => s.name),
      commands: ext.commands.map((c) => c.name),
      later: ext.later,
      unsupported: ext.unsupported,
    };
    if (!ext.skills.length && !ext.commands.length && !ext.later.length) problems.push("it adds nothing Griffin can load");
  } catch (error) {
    problems.push(error.message);
  }
  for (const { file, kind } of scanSecrets(dir)) problems.push(`${kind} in ${file}`);
  return { ok: !problems.length, manifest, problems };
}

export function openStore({ dbPath, fetch = fetchExtension }) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS installs (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, member INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS extensions (id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES installs(id), visibility TEXT NOT NULL, link_token TEXT NOT NULL UNIQUE, installs INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY AUTOINCREMENT, ext_id TEXT NOT NULL REFERENCES extensions(id), version TEXT, url TEXT NOT NULL, sha TEXT NOT NULL, subdir TEXT NOT NULL DEFAULT '', manifest TEXT, problems TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL, reason TEXT, submitted_at TEXT NOT NULL, reviewed_at TEXT);
    CREATE INDEX IF NOT EXISTS versions_ext ON versions(ext_id, id);
  `);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);

  const versionView = (v) => v && { id: v.id, version: v.version, url: v.url, sha: v.sha, subdir: v.subdir || "", status: v.status, reason: v.reason || null, problems: JSON.parse(v.problems || "[]"), manifest: v.manifest ? JSON.parse(v.manifest) : null, submittedAt: v.submitted_at, reviewedAt: v.reviewed_at };
  const latestApproved = (extId) => versionView(one("SELECT * FROM versions WHERE ext_id = ? AND status = 'approved' ORDER BY id DESC LIMIT 1", extId));

  /** Who is asking: {admin: true} | {install: row} | {} (anonymous). */
  function canSee(ext, caller, linkToken = "") {
    if (caller.admin || ext.owner === caller.install?.id) return true;
    if (ext.visibility === "public") return true;
    if (ext.visibility === "org") return Boolean(caller.install?.member);
    if (ext.visibility === "link") return Boolean(linkToken) && linkToken === ext.link_token;
    return false;
  }
  const listed = (ext, caller) => ext.visibility === "public" || (ext.visibility === "org" && caller.install?.member);

  function card(ext, caller) {
    const v = latestApproved(ext.id);
    const own = caller.admin || ext.owner === caller.install?.id;
    return {
      id: ext.id,
      visibility: ext.visibility,
      installs: ext.installs,
      latest: v && { version: v.version, manifest: v.manifest, reviewedAt: v.reviewedAt },
      ...(own ? { link: ext.link_token, owner: ext.owner } : {}),
    };
  }

  return {
    db,
    /** An install signs up and gets its key once (only its hash is kept). */
    register(name) {
      const label = String(name || "").trim().slice(0, 80);
      if (!label) throw fail("name is required");
      const id = crypto.randomUUID();
      const token = newToken("gst");
      run("INSERT INTO installs (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)", id, label, hashToken(token), now());
      return { id, token };
    },
    installByToken: (token) => (token ? one("SELECT * FROM installs WHERE token_hash = ?", hashToken(token)) || null : null),
    setMember(id, member) {
      return run("UPDATE installs SET member = ? WHERE id = ?", member ? 1 : 0, id).changes > 0;
    },
    installs: () => all("SELECT id, name, member, created_at FROM installs ORDER BY created_at"),

    /**
     * A new version from its owner: fetched at that commit, checked, queued for review. The first
     * version of an id makes the caller its owner; nobody else may submit under that id.
     */
    async submit(install, { url, sha, subdir = "", visibility = "private" }) {
      if (!install) throw fail("an install key is required", "auth");
      if (!VISIBILITY.includes(visibility)) throw fail(`visibility must be one of ${VISIBILITY.join(", ")}`);
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-store-"));
      try {
        await fetch({ url, sha, subdir, into: work });
        const top = subdir ? insideDir(work, subdir) : work;
        if (!top || !fs.existsSync(top) || !fs.statSync(top).isDirectory()) throw fail(`no folder «${subdir}» in that commit`);
        const check = checkSubmission(top);
        const id = check.manifest?.id;
        if (!id || !EXT_ID.test(id)) throw fail(check.problems[0] || "not an extension");
        const ext = one("SELECT * FROM extensions WHERE id = ?", id);
        if (ext && ext.owner !== install.id) throw fail(`«${id}» belongs to another install`, "forbidden");
        if (!ext) run("INSERT INTO extensions (id, owner, visibility, link_token, created_at) VALUES (?, ?, ?, ?, ?)", id, install.id, visibility, newToken("lnk"), now());
        else run("UPDATE extensions SET visibility = ? WHERE id = ?", visibility, id);
        // A version that fails the automated checks never reaches the review queue.
        const status = check.ok ? "pending" : "rejected";
        const reason = check.ok ? null : "automated checks";
        const r = run(
          "INSERT INTO versions (ext_id, version, url, sha, subdir, manifest, problems, status, reason, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          id, check.manifest.version || "", String(url), String(sha), String(subdir || ""), JSON.stringify(check.manifest), JSON.stringify(check.problems), status, reason, now(),
        );
        return versionView(one("SELECT * FROM versions WHERE id = ?", Number(r.lastInsertRowid)));
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
    },

    /** The admin's decision on one pending version. */
    review(versionId, { approve, reason = "" }) {
      const v = one("SELECT * FROM versions WHERE id = ?", Number(versionId));
      if (!v) return null;
      if (v.status !== "pending") throw fail(`version is ${v.status}, not pending`);
      if (!approve && !String(reason).trim()) throw fail("a rejection needs a reason");
      run("UPDATE versions SET status = ?, reason = ?, reviewed_at = ? WHERE id = ?", approve ? "approved" : "rejected", approve ? null : String(reason).trim().slice(0, 2000), now(), v.id);
      return versionView(one("SELECT * FROM versions WHERE id = ?", v.id));
    },
    queue: () => all("SELECT v.*, e.visibility, e.owner FROM versions v JOIN extensions e ON e.id = v.ext_id WHERE v.status = 'pending' ORDER BY v.id").map((v) => ({ ...versionView(v), extension: v.ext_id, visibility: v.visibility, owner: v.owner })),

    /** The listing a caller sees: approved, and public or (for members) org. */
    catalog(caller, { q = "" } = {}) {
      const needle = String(q || "").toLowerCase();
      return all("SELECT * FROM extensions ORDER BY installs DESC, id")
        .filter((e) => listed(e, caller))
        .map((e) => card(e, caller))
        .filter((c) => c.latest && (!needle || `${c.id} ${c.latest.manifest?.name || ""} ${c.latest.manifest?.description || ""}`.toLowerCase().includes(needle)));
    },
    /** One extension, if the caller may see it (its link token for a «link» one). */
    get(id, caller, linkToken = "") {
      const ext = one("SELECT * FROM extensions WHERE id = ?", String(id));
      if (!ext || !canSee(ext, caller, linkToken)) return null;
      const own = caller.admin || ext.owner === caller.install?.id;
      const versions = all("SELECT * FROM versions WHERE ext_id = ? ORDER BY id DESC", ext.id).map(versionView).filter((v) => own || v.status === "approved");
      return { ...card(ext, caller), versions };
    },
    byLink(token, caller) {
      const ext = one("SELECT * FROM extensions WHERE link_token = ?", String(token || ""));
      return ext ? this.get(ext.id, caller, ext.link_token) : null;
    },
    mine: (install) => all("SELECT * FROM extensions WHERE owner = ? ORDER BY id", install.id).map((e) => ({ ...card(e, { install }), versions: all("SELECT * FROM versions WHERE ext_id = ? ORDER BY id DESC", e.id).map(versionView) })),
    /** What an install fetches: the latest approved version (counted as one install). */
    installSource(id, caller, linkToken = "") {
      const ext = one("SELECT * FROM extensions WHERE id = ?", String(id));
      if (!ext || !canSee(ext, caller, linkToken)) return null;
      const v = latestApproved(ext.id);
      if (!v) return null;
      run("UPDATE extensions SET installs = installs + 1 WHERE id = ?", ext.id);
      return { id: ext.id, version: v.version, url: v.url, sha: v.sha, subdir: v.subdir, engines: v.manifest?.engines || {} };
    },
  };
}
