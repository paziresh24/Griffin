// What a link in a message points at, so it can be drawn as what it is (SmartLink.jsx) instead of a bare
// address: a file in the agent's working folder (Codex writes them as /workspace/… paths, which a browser
// cannot open), another Griffin chat, or a GitLab/GitHub merge request, pull request, issue, pipeline,
// commit or project (owner 2026-12-28). Anything else stays an ordinary link.

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CHAT = new RegExp(`#/c/(${UUID})`, "i");
// A working-folder path, with an optional line: /workspace/a/b.rs, /workspace/a/b.rs:12, …#L12, file:///workspace/…
// An install whose folder is elsewhere writes other absolute paths: those count when they end in a file
// extension (a bare /etc/passwd or a site path like /docs/page stays a link). The server decides whether
// the file is in the chat's folders at all.
const FILE = /^(?:file:\/\/)?(\/(?:workspace\/[^\s?#:]*[^\s?#/:]|[^\s?#:]*\/[^\s?#:/]+\.[A-Za-z0-9]{1,10}))(?::(\d+)(?::\d+)?)?(?:#L(\d+))?$/;

const MEDIA = {
  image: /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i,
  video: /\.(?:mp4|webm|mov|m4v|ogv)$/i,
  audio: /\.(?:mp3|wav|ogg|oga|m4a|flac|aac)$/i,
  pdf: /\.pdf$/i,
};

export function fileKind(path) {
  for (const [kind, re] of Object.entries(MEDIA)) if (re.test(path)) return kind;
  return "text";
}

function sameOrigin(url, origin) {
  return Boolean(origin) && url.origin === origin;
}

/**
 * { type: "chat", chatId } | { type: "file", path, line, name, kind }
 * | { type: "gitlab" | "github", kind: "mr"|"pr"|"issue"|"pipeline"|"commit"|"project", project, ref, url }
 * | { type: "link" } for everything else. `origin` is this app's own origin (a full link to one of its
 * chats is a chat too).
 */
export function linkKind(href, { origin = "" } = {}) {
  const raw = String(href || "").trim();
  if (!raw) return { type: "link" };
  const file = raw.match(FILE);
  if (file) {
    let path = file[1];
    try {
      path = decodeURI(path);
    } catch {
      /* keep it as written */
    }
    const line = Number(file[2] || file[3]) || null;
    return { type: "file", path, line, name: path.split("/").pop(), kind: fileKind(path) };
  }
  if (raw.startsWith("#")) {
    const chat = raw.match(CHAT);
    return chat ? { type: "chat", chatId: chat[1].toLowerCase() } : { type: "link" };
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { type: "link" };
  }
  if (!/^https?:$/.test(url.protocol)) return { type: "link" };
  const chat = url.hash.match(CHAT);
  if (chat && sameOrigin(url, origin)) return { type: "chat", chatId: chat[1].toLowerCase() };
  const parts = url.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
  if (url.hostname === "github.com" && parts.length >= 2) {
    const project = `${parts[0]}/${parts[1]}`;
    const [, , section, ref] = parts;
    if (section === "pull" && /^\d+$/.test(ref || "")) return { type: "github", kind: "pr", project, ref, url: url.href };
    if (section === "issues" && /^\d+$/.test(ref || "")) return { type: "github", kind: "issue", project, ref, url: url.href };
    if (section === "commit" && /^[0-9a-f]{7,40}$/i.test(ref || "")) return { type: "github", kind: "commit", project, ref: ref.slice(0, 8), url: url.href };
    if (parts.length === 2) return { type: "github", kind: "project", project, ref: "", url: url.href };
    return { type: "link" };
  }
  // GitLab: …/<group>/<project>/-/<section>/<ref>, on a host whose name says gitlab.
  if (/(?:^|\.)gitlab\./i.test(url.hostname) || url.hostname.startsWith("gitlab")) {
    const dash = parts.indexOf("-");
    if (dash >= 2) {
      const project = parts.slice(0, dash).join("/");
      const section = parts[dash + 1];
      const ref = parts[dash + 2] || "";
      if (section === "merge_requests" && /^\d+$/.test(ref)) return { type: "gitlab", kind: "mr", project, ref, url: url.href };
      if (section === "issues" && /^\d+$/.test(ref)) return { type: "gitlab", kind: "issue", project, ref, url: url.href };
      if (section === "pipelines" && /^\d+$/.test(ref)) return { type: "gitlab", kind: "pipeline", project, ref, url: url.href };
      if (section === "commit" && /^[0-9a-f]{7,40}$/i.test(ref)) return { type: "gitlab", kind: "commit", project, ref: ref.slice(0, 8), url: url.href };
      return { type: "link" };
    }
    if (parts.length >= 2 && !url.search) return { type: "gitlab", kind: "project", project: parts.join("/"), ref: "", url: url.href };
  }
  return { type: "link" };
}

// The short reference a chip shows: !954, #98, pipeline 83156, the first 8 of a commit, the project's name.
export function refLabel(link) {
  if (link.kind === "mr") return `!${link.ref}`;
  if (link.kind === "pr" || link.kind === "issue") return `#${link.ref}`;
  if (link.kind === "pipeline") return `#${link.ref}`;
  if (link.kind === "commit") return link.ref;
  return link.project.split("/").pop();
}
