import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { tr } from "./i18n.mjs";

// Setup wizard → «انتقال از ابزار قبلی». Claude Code / Claude desktop history comes
// in from a folder on this server or an uploaded tar of ~/.claude/projects, through the same importer
// as scripts/from-claude-desktop.mjs: each session becomes a Griffin chat that resumes the same Claude
// session. Owner-only (/api/*). Only counts and titles go back, never transcript text.

const run = promisify(execFile);
const WORKER = new URL("../scripts/import-worker.mjs", import.meta.url);
export const MAX_UPLOAD = 1024 ** 3; // 1 GB compressed
export const MAX_UNPACKED = 4 * 1024 ** 3;
const UPLOAD_ID = /^[a-f0-9]{16}$/;

const inside = (root, p) => p === root || p.startsWith(root + path.sep);

/**
 * The projects folder a typed path points at: the path itself, or its projects/ or .claude/projects/.
 * Only inside `roots` (after symlinks are resolved); anything else is an error, not a guess.
 */
export function resolveSource(input, roots) {
  const raw = String(input || "").trim().replace(/^~(?=$|\/)/, roots[0] || "~");
  if (!raw || !path.isAbsolute(raw)) throw new Error(tr("مسیر باید کامل باشد (با / شروع شود)"));
  let real;
  try {
    real = fs.realpathSync(raw);
  } catch {
    throw new Error(tr("چنین پوشه‌ای روی سرور نیست"));
  }
  const allowed = roots.filter(Boolean).map((r) => {
    try {
      return fs.realpathSync(r);
    } catch {
      return path.resolve(r);
    }
  });
  if (!allowed.some((r) => inside(r, real))) throw new Error(tr("فقط داخل این پوشه‌ها: {folders}", { folders: allowed.join(tr("، ")) }));
  for (const sub of ["projects", path.join(".claude", "projects")]) {
    const p = path.join(real, sub);
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return fs.realpathSync(p);
  }
  if (!fs.statSync(real).isDirectory()) throw new Error(tr("این یک پوشه نیست"));
  return real;
}

// From a `tar -tvf` listing: the symlink / hard-link members whose target is absolute or climbs out
// with «..» (a later member could be written through them while unpacking). -> [target, …]
export function escapingLinks(listing) {
  const out = [];
  for (const line of String(listing || "").split("\n")) {
    const type = line[0];
    const target = type === "l" ? line.split(" -> ").slice(1).join(" -> ") : type === "h" ? line.split(" link to ").slice(1).join(" link to ") : null;
    if (target == null) continue;
    const t = target.trim();
    if (!t || t.startsWith("/") || t.startsWith("~") || t.split("/").includes("..")) out.push(t);
  }
  return out;
}

// listing = `tar -tvf`, names = `tar -tf` (same order). True when a link escaping the folder is
// followed by a member under its own path (that member would be written through the link).
export function linkWrittenThrough(listing, names) {
  const rows = String(listing || "").split("\n");
  const list = String(names || "").split("\n");
  for (let i = 0; i < rows.length; i++) {
    if (!escapingLinks(rows[i]).length) continue;
    const name = String(list[i] || "").replace(/\/+$/, "");
    if (!name) return true;
    if (list.slice(i + 1).some((n) => n.startsWith(name + "/"))) return true;
  }
  return false;
}

// An uploaded archive may hold links to anywhere: none survive unpacking.
function dropLinks(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) fs.rmSync(p, { force: true });
    else if (e.isDirectory()) dropLinks(p);
  }
}

export function summarizeRows(rows) {
  const count = (re) => rows.filter((r) => re.test(r.action || "")).length;
  return {
    sessions: rows.length,
    projects: new Set(rows.map((r) => r.cwd)).size,
    toImport: count(/^(would move|moved)$/),
    imported: count(/^moved$/),
    already: count(/^skipped/),
    missing: count(/missing/),
    titles: rows.filter((r) => /move/.test(r.action || "")).slice(0, 8).map((r) => r.title),
  };
}

function inWorker(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, { workerData: data });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => code && reject(new Error(`import stopped (${code})`)));
  });
}

export function historyImportRoutes(api, { dataDir, roots, dbFile, claudeHome, workspace = "/workspace", onImported = () => {} }) {
  const uploads = path.join(dataDir, "import-upload");
  const source = (body) => {
    if (body.upload) {
      if (!UPLOAD_ID.test(String(body.upload))) throw new Error("bad upload id");
      const dir = path.join(uploads, body.upload, "files");
      if (!fs.existsSync(dir)) throw new Error(tr("فایل بارگذاری‌شده دیگر نیست؛ دوباره بفرست"));
      return resolveSource(dir, [dir]);
    }
    return resolveSource(body.path, roots);
  };

  // Where an import would read by default, and whether anything is there.
  api.get("/api/setup/import", (c) => {
    let found = null;
    try {
      found = resolveSource(claudeHome, roots);
    } catch {
      found = null;
    }
    return c.json({ defaultPath: claudeHome, found: Boolean(found), roots, maxUpload: MAX_UPLOAD });
  });

  api.post("/api/setup/import/upload", async (c) => {
    const size = Number(c.req.header("content-length") || 0);
    if (size > MAX_UPLOAD) return c.json({ error: tr("فایل بزرگ‌تر از ۱ گیگابایت است") }, 413);
    if (!c.req.raw.body) return c.json({ error: tr("فایلی نرسید") }, 400);
    fs.mkdirSync(uploads, { recursive: true });
    for (const old of fs.readdirSync(uploads)) {
      const p = path.join(uploads, old);
      if (Date.now() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { recursive: true, force: true });
    }
    const id = randomBytes(8).toString("hex");
    const dir = path.join(uploads, id);
    const file = path.join(dir, "upload");
    fs.mkdirSync(path.join(dir, "files"), { recursive: true });
    let seen = 0;
    // Our own refusals, kept apart from what tar itself says.
    const own = (message) => Object.assign(new Error(message), { own: true });
    try {
      await pipeline(
        Readable.fromWeb(c.req.raw.body),
        new Transform({
          transform(chunk, _enc, cb) {
            seen += chunk.length;
            cb(seen > MAX_UPLOAD ? own(tr("فایل بزرگ‌تر از ۱ گیگابایت است")) : null, chunk);
          },
        }),
        fs.createWriteStream(file, { mode: 0o600 }),
      );
      const head = Buffer.alloc(2);
      const fd = fs.openSync(file, "r");
      fs.readSync(fd, head, 0, 2, 0);
      fs.closeSync(fd);
      if (head.toString("latin1") === "PK") throw own(tr("فایل zip پشتیبانی نمی‌شود؛ همان پوشه را با tar.gz بفرست (دستورش بالای همین صفحه است)"));
      // The listing first: refuse an archive that would unpack into more than MAX_UNPACKED.
      const { stdout } = await run("tar", ["-tvf", file], { maxBuffer: 256 * 1024 ** 2 });
      const total = stdout.split("\n").reduce((n, line) => n + (Number(line.trim().split(/\s+/)[2]) || 0), 0);
      if (total > MAX_UNPACKED) throw own(tr("محتوای فایل بیش از ۴ گیگابایت است"));
      // A link that points out of the folder is refused before anything is unpacked (audit High-5:
      // dropLinks ran only after tar -xf, so a later member could be written through an earlier link).
      // Only a link that a later member would be written through is dangerous: such an archive is
      // refused; plain links (even absolute ones) are unpacked as links and dropped right after.
      const { stdout: names } = await run("tar", ["-tf", file], { maxBuffer: 256 * 1024 ** 2 });
      if (linkWrittenThrough(stdout, names)) throw own(tr("فایل لینکی به بیرون از پوشهٔ خودش دارد که فایل دیگری از آن عبور می‌کند؛ پوشه را بدون symlink فشرده کن"));
      // GNU tar strips leading «/» and refuses «..» members; the links left (inside the folder) are
      // dropped right after.
      await run("tar", ["-xf", file, "-C", path.join(dir, "files"), "--no-same-owner", "--no-same-permissions"], { maxBuffer: 16 * 1024 ** 2 });
      fs.rmSync(file, { force: true });
      dropLinks(path.join(dir, "files"));
      return c.json({ upload: id });
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      const message = !error.own && /tar/.test(String(error.message)) && !/[؀-ۿ]/.test(error.message) ? tr("این فایل tar یا tar.gz سالم نیست") : error.message;
      return c.json({ error: message }, 400);
    }
  });

  // dryRun: true = what would come in (counts only); false = bring it in.
  api.post("/api/setup/import", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    let projects;
    try {
      projects = source(body);
    } catch (error) {
      return c.json({ error: error.message }, 400);
    }
    const dryRun = body.dryRun !== false;
    try {
      const rows = await inWorker({ projects, db: dbFile, claudeHome, workspace, dryRun });
      if (!dryRun) {
        onImported(rows);
        if (body.upload) fs.rmSync(path.join(uploads, body.upload), { recursive: true, force: true });
      }
      return c.json({ dryRun, ...summarizeRows(rows) });
    } catch (error) {
      return c.json({ error: tr("خواندن تاریخچه نشد: {error}", { error: error.message }) }, 400);
    }
  });
}
