// What the chat's rich links show in their popover (web SmartLink.jsx, owner 2026-12-28):
//   GET /api/link-preview?url=…            a GitLab merge request or pipeline (through the broker's
//                                           read-only tools, on the GitLab it is configured for), or a
//                                           public GitHub pull request or issue (api.github.com).
//   GET /api/chats/:id/workspace-file?path=…&line=…[&raw=1]
//                                           a file in the agent's working folder: a few lines around
//                                           the line for text, or the bytes of an image/video/audio/PDF.
// Owner only: a member's chat never reaches the owner's GitLab or the shared folders. Only the hosts
// above are ever fetched (never an arbitrary URL from a message), and a file outside the allowed
// folders, or a symlink pointing out of them, is refused.
import fs from "node:fs";
import path from "node:path";

const TEXT_MAX_BYTES = 512 * 1024;
const RAW_MAX_BYTES = 64 * 1024 * 1024;
const AROUND = 30; // lines shown on each side of the asked line
const HEAD = 60; // lines shown when no line was asked
const CACHE_MS = 60_000;

const MIME = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp",
  svg: "image/svg+xml",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", m4v: "video/mp4", ogv: "video/ogg",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac", aac: "audio/aac",
  pdf: "application/pdf",
};
const kindOfMime = (mime) => (mime ? (mime === "application/pdf" ? "pdf" : mime.split("/")[0]) : "text");

/** The real path of `wanted` when it lies inside one of `roots` (symlinks resolved), else null. */
export function insideRoots(wanted, roots) {
  if (typeof wanted !== "string" || !wanted.startsWith("/") || wanted.includes("\0")) return null;
  let real;
  try {
    real = fs.realpathSync(path.resolve(wanted));
  } catch {
    return null;
  }
  for (const root of roots.filter(Boolean)) {
    let base;
    try {
      base = fs.realpathSync(root);
    } catch {
      continue;
    }
    if (real === base || real.startsWith(base + path.sep)) return real;
  }
  return null;
}

/** A text file's lines around `line` (1-based), or its head: { lines, start, total, truncated }. */
export function textWindow(text, line) {
  const all = text.split("\n");
  const at = Number(line) > 0 ? Math.min(Number(line), all.length) : 0;
  const start = at ? Math.max(1, at - AROUND) : 1;
  const end = at ? Math.min(all.length, at + AROUND) : Math.min(all.length, HEAD);
  return { lines: all.slice(start - 1, end), start, total: all.length, line: at || null };
}

/** { kind, project, ref } from a GitLab/GitHub link, or null for anything the preview does not read. */
export function parseRepoLink(href) {
  let url;
  try {
    url = new URL(String(href || ""));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const parts = url.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
  if (url.hostname === "github.com" && parts.length >= 4) {
    const [owner, repo, section, ref] = parts;
    if ((section === "pull" || section === "issues") && /^\d+$/.test(ref)) return { host: "github", kind: section === "pull" ? "pr" : "issue", project: `${owner}/${repo}`, ref: Number(ref), origin: url.origin };
    return null;
  }
  const dash = parts.indexOf("-");
  if (dash >= 2) {
    const project = parts.slice(0, dash).join("/");
    const section = parts[dash + 1];
    const ref = parts[dash + 2] || "";
    if (section === "merge_requests" && /^\d+$/.test(ref)) return { host: "gitlab", kind: "mr", project, ref: Number(ref), origin: url.origin };
    if (section === "pipelines" && /^\d+$/.test(ref)) return { host: "gitlab", kind: "pipeline", project, ref: Number(ref), origin: url.origin };
  }
  return null;
}

/**
 * The preview reader. callTool(name, args) = the broker's tools; fetchImpl for GitHub's public API.
 * Returns the card's data or null when this link has none (another GitLab, a private repo, a failure).
 */
export function createLinkPreviews({ callTool, fetchImpl = fetch, now = () => Date.now() }) {
  const cache = new Map(); // url -> { at, value }
  async function read(link) {
    if (link.host === "gitlab" && link.kind === "mr") {
      const mr = await callTool("gitlab_mr", { project: link.project, iid: link.ref, action: "view" });
      // The broker reads only the GitLab it is configured for: a link to another one is not this MR.
      if (!mr?.webUrl || new URL(mr.webUrl).origin !== link.origin) return null;
      return { kind: "mr", title: mr.title, state: mr.draft && mr.state === "opened" ? "draft" : mr.state, source: mr.sourceBranch, target: mr.targetBranch, pipeline: mr.pipeline?.status || null, url: mr.webUrl };
    }
    if (link.host === "gitlab" && link.kind === "pipeline") {
      const p = await callTool("gitlab_pipeline", { project: link.project, id: link.ref });
      const web = p?.webUrl || p?.web_url || "";
      if (web && new URL(web).origin !== link.origin) return null;
      return { kind: "pipeline", title: p?.ref ? `${p.ref}` : `#${link.ref}`, state: p?.status || null, jobs: Array.isArray(p?.jobs) ? p.jobs.length : null, failed: Array.isArray(p?.jobs) ? p.jobs.filter((j) => j.status === "failed").length : null };
    }
    if (link.host === "github") {
      const kind = link.kind === "pr" ? "pulls" : "issues";
      const res = await fetchImpl(`https://api.github.com/repos/${link.project}/${kind}/${link.ref}`, {
        headers: { accept: "application/vnd.github+json", "user-agent": "griffin-link-preview" },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      const b = await res.json();
      const state = b.merged_at ? "merged" : b.draft && b.state === "open" ? "draft" : b.state;
      return { kind: link.kind, title: b.title, state, author: b.user?.login || null, source: b.head?.ref || null, target: b.base?.ref || null, url: b.html_url };
    }
    return null;
  }
  return async function preview(href) {
    const link = parseRepoLink(href);
    if (!link) return null;
    const hit = cache.get(href);
    if (hit && now() - hit.at < CACHE_MS) return hit.value;
    let value = null;
    try {
      value = await read(link);
    } catch {
      value = null;
    }
    cache.set(href, { at: now(), value });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  };
}

/** The two routes, on the owner's API (index.mjs). rootsOf(chat) = the folders a chat's files may be in. */
export function registerLinkRoutes(api, { store, preview, rootsOf }) {
  const ownerOnly = (c) => Boolean(c.get?.("authUser"));
  api.get("/api/link-preview", async (c) => {
    if (ownerOnly(c)) return c.json({ error: "owner only" }, 403);
    const value = await preview(String(c.req.query("url") || ""));
    return value ? c.json({ preview: value }) : c.json({ preview: null });
  });
  api.get("/api/chats/:id/workspace-file", async (c) => {
    if (ownerOnly(c)) return c.json({ error: "owner only" }, 403);
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const real = insideRoots(String(c.req.query("path") || ""), rootsOf(chat));
    if (!real) return c.json({ error: "not a file in this chat's folders" }, 404);
    let stat;
    try {
      stat = fs.statSync(real);
    } catch {
      return c.json({ error: "not found" }, 404);
    }
    if (!stat.isFile()) return c.json({ error: "not a file" }, 404);
    const ext = path.extname(real).slice(1).toLowerCase();
    const mime = MIME[ext] || null;
    const name = path.basename(real);
    if (c.req.query("raw") === "1") {
      if (stat.size > RAW_MAX_BYTES) return c.json({ error: "too large" }, 413);
      // Never run in this origin: an SVG or HTML opened directly would otherwise script the app.
      return c.body(fs.readFileSync(real), 200, {
        "content-type": mime || "text/plain; charset=UTF-8",
        "content-security-policy": "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
        "x-content-type-options": "nosniff",
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
        "cache-control": "private, max-age=60",
      });
    }
    if (mime) return c.json({ file: { kind: kindOfMime(mime), name, size: stat.size, mime } });
    if (stat.size > TEXT_MAX_BYTES) return c.json({ file: { kind: "text", name, size: stat.size, tooLarge: true } });
    const buf = fs.readFileSync(real);
    if (buf.includes(0)) return c.json({ file: { kind: "binary", name, size: stat.size } });
    return c.json({ file: { kind: "text", name, size: stat.size, ext, ...textWindow(buf.toString("utf8"), c.req.query("line")) } });
  });
}
