import { holdsSecret } from "./providers/secret-write-guard.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { AGENTS, DEFAULT_AGENT } from "./agents/registry.mjs";
import { agentSlug } from "./persona.mjs";
import { genv } from "./env.mjs";
import { tr } from "./i18n.mjs";
import { recallBudgetTokens, takeWithinBudget } from "./recall-budget.mjs";

// Local knowledge tree under the workspace. Authoritative on this server; GitLab push is
// best-effort and out of scope here. Nothing unreviewed is injected into the prompt —
// these tools only write/list files the owner can read later.

export const KNOWLEDGE_WRITE = "knowledge_write";
export const KNOWLEDGE_LIST = "knowledge_list";
export const KNOWLEDGE_EDIT = "knowledge_edit";
export const KNOWLEDGE_DELETE = "knowledge_delete";

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_BODY = 32_000;
const LIST_PAGE = 200;
// Every character a regex with the m flag treats as a line end, plus other control characters:
// none may sit in a title, or the title could forge a frontmatter line (`reviewed:`, `chat:`).
const LINE_BREAKS = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/g;
const SECRET_RE =
  /(?:-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)|(?:\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)|(?:\b(?:sk|pk|api)[_-]?[a-z0-9]{20,}\b)|(?:\b(?:ghp|gho|ghs|github_pat|glpat|xox[baprs])[_-][A-Za-z0-9_-]{20,}\b)|(?:\bAKIA[0-9A-Z]{16}\b)/i;

// ---- One read per changed file ------------------------------------------------------------------
// A run read every note file four times (auto-approve sweep, the rules, the manifest, knowledge_list —
// 550+ files on a busy install, audit 2026-12). The text of a note is kept by its mtime/ctime/size: a folder is
// listed and stat'ed, and only a file that changed is read again.
const noteCache = new Map(); // dir -> Map(name -> { key, text, front })
const statKey = (st) => `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;

/** [{ name, text, front, mtimeMs }] of the *.md notes in dir, sorted by name; [] when there is none. */
export function loadNotes(dir) {
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".md")).sort();
  } catch {
    return [];
  }
  const cached = noteCache.get(dir) || new Map();
  const next = new Map();
  const out = [];
  for (const name of names) {
    let st;
    try {
      st = fs.statSync(path.join(dir, name));
    } catch {
      continue;
    }
    const key = statKey(st);
    let row = cached.get(name);
    if (!row || row.key !== key) {
      let text;
      try {
        text = fs.readFileSync(path.join(dir, name), "utf8");
      } catch {
        continue;
      }
      row = { key, text, front: frontmatter(text), mtimeMs: st.mtimeMs };
    }
    next.set(name, row);
    out.push({ name, text: row.text, front: row.front, mtimeMs: row.mtimeMs });
  }
  noteCache.set(dir, next);
  return out;
}

/** The same without blocking the event loop (knowledge_list): files read in parallel batches. */
export async function loadNotesAsync(dir) {
  let names;
  try {
    names = (await fs.promises.readdir(dir)).filter((n) => n.endsWith(".md")).sort();
  } catch {
    return [];
  }
  const cached = noteCache.get(dir) || new Map();
  const next = new Map();
  const rows = new Array(names.length);
  for (let i = 0; i < names.length; i += 32) {
    await Promise.all(names.slice(i, i + 32).map(async (name, j) => {
      try {
        const st = await fs.promises.stat(path.join(dir, name));
        const key = statKey(st);
        let row = cached.get(name);
        if (!row || row.key !== key) {
          const text = await fs.promises.readFile(path.join(dir, name), "utf8");
          row = { key, text, front: frontmatter(text), mtimeMs: st.mtimeMs };
        }
        next.set(name, row);
        rows[i + j] = { name, text: row.text, front: row.front, mtimeMs: row.mtimeMs };
      } catch {
        /* gone meanwhile */
      }
    }));
  }
  noteCache.set(dir, next);
  return rows.filter(Boolean);
}

// ---- Relevance to what is asked now -------------------------------------------------------------
// Persian and English folded the same way: ي/ى→ی, ك→ک, half-space → space, lower case.
const fold = (s) => String(s || "").toLowerCase().replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[‌‏]/g, " ");
const STOP = new Set(("و در به از که را این آن با برای است هم یا تا می چه چی رو هست بود شد کن کنید کنم بکن من ما شما او یک های ها اینو اون نه " +
  "the a an to of and in is are for on with it this that be at by or as from not do does can you your me my we our").split(" "));
/** The words of a query worth matching (2+ letters, no stop words), folded. */
export function queryWords(query) {
  return [...new Set(fold(query).split(/[^\p{L}\p{N}_-]+/u).filter((w) => w.length >= 2 && !STOP.has(w)))].slice(0, 40);
}
/** How well a note matches the words: a title hit weighs 3, a file-name hit 2, a body hit 1. */
export function scoreNote({ file = "", title = "", body = "" }, words) {
  if (!words.length) return 0;
  const t = fold(title);
  const f = fold(file).replace(/[-_.]/g, " ");
  const b = fold(body);
  let score = 0;
  for (const w of words) score += t.includes(w) ? 3 : f.includes(w) ? 2 : b.includes(w) ? 1 : 0;
  return score;
}

const writeSchema = {
  type: "object",
  properties: {
    title: { type: "string", description: "Short Persian title for the note" },
    body: { type: "string", description: "Markdown body. No secrets, tokens, or passwords." },
    ttlHours: {
      type: "number",
      description: "Optional TTL for live numbers (hours). Omit for durable notes.",
    },
    replaces: {
      type: "string",
      description: "File name of an older note this one corrects or replaces (from knowledge_list). The old one stops reaching prompts. Prefer knowledge_edit on the old note when you can.",
    },
  },
  required: ["title", "body"],
  additionalProperties: false,
};

const listSchema = {
  type: "object",
  properties: {
    agent: { type: "string", description: "Agent id whose knowledge to list (default: this chat's agent)" },
    file: { type: "string", description: "Read one note in full: a file name from the list or from the Playbook index in your rules" },
    query: { type: "string", description: "Optional search keywords (Persian or English) to filter notes by title, filename, or body" },
    offset: { type: "integer", minimum: 0, description: "Skip this many notes (the list comes 200 at a time, newest first; best match first with query)" },
  },
  additionalProperties: false,
};

const editSchema = {
  type: "object",
  properties: {
    file: { type: "string", description: "File name of one of this agent's own notes, from knowledge_list" },
    title: { type: "string", description: "New title (omit to keep)" },
    body: { type: "string", description: "New full Markdown body (omit to keep). No secrets, tokens, or passwords." },
  },
  required: ["file"],
  additionalProperties: false,
};

const deleteSchema = {
  type: "object",
  properties: { file: { type: "string", description: "File name of one of this agent's own notes, from knowledge_list" } },
  required: ["file"],
  additionalProperties: false,
};

// Owner 2026-11-01 & 2026-11-28: «بخش دانش رو کلا خودکار کن. فقط بتونیم حذف کنیم». On by default
// across installs (Settings → Configuration, KNOWLEDGE_AUTO_APPROVE=on|off): every knowledge_write
// is saved as reviewed from any chat, an agent's edit keeps the note approved, notes still pending
// are approved in one sweep (approvePendingNotes), and the owner's page only deletes.
export function knowledgeAutoApprove() {
  return genv("KNOWLEDGE_AUTO_APPROVE", "on") !== "off";
}

// autoTrust (GRIFFIN_KNOWLEDGE_AUTO_TRUST=1) / trust (knowledge-trust.mjs createChatTrust:
// recordNote, isTrustedNote). Notes are recorded whenever trust is given, so turning the flag on
// later trusts notes written while it was off too.
export function createKnowledge({
  store,
  root,
  git = true,
  autoTrust = false,
  trust = null,
  autoApprove = knowledgeAutoApprove,
  bypass = null,
  confirm = null,
} = {}) {
  if (!root) throw new Error("knowledge root required");
  const approving = () => (typeof autoApprove === "function" ? Boolean(autoApprove()) : Boolean(autoApprove));
  fs.mkdirSync(root, { recursive: true });
  ensureGit(root, git, store);

  function resolveAgentMeta(agentId) {
    const profile = store?.getAgentProfile?.(agentId);
    if (profile) return { id: profile.id, label: profile.label, domain: profile.domain };
    const fallback = AGENTS[agentId];
    if (fallback) return { id: agentId, label: fallback.label, domain: fallback.domain };
    return null;
  }

  function agentDir(agentId) {
    const meta = resolveAgentMeta(agentId);
    if (!meta) throw new Error(`unknown agent: ${agentId}`);
    const dir = path.join(root, "agents", agentId, "knowledge");
    fs.mkdirSync(dir, { recursive: true });
    const agentMd = path.join(root, "agents", agentId, "AGENT.md");
    if (!fs.existsSync(agentMd)) {
      fs.writeFileSync(agentMd, `# ${meta.label}\n\n${meta.domain}\n`, "utf8");
    }
    return dir;
  }

  function scan(body) {
    // Also a key already seen in a tool result (redact.mjs), whatever its shape: access lives in a connection.
    if (SECRET_RE.test(body) || holdsSecret(body)) {
      return "body looks like it contains a secret/token/JWT — refused. Access lives in a connection: keep the key on its service (Settings → Extensions) and write only its name in the note.";
    }
    return null;
  }

  // i18n-ignore-start: transliteration table
  const FA_TRANSLIT = {
    ا: "a", آ: "a", أ: "a", إ: "e", ب: "b", پ: "p", ت: "t", ث: "s", ج: "j", چ: "ch",
    ح: "h", خ: "kh", د: "d", ذ: "z", ر: "r", ز: "z", ژ: "zh", س: "s", ش: "sh", ص: "s",
    ض: "z", ط: "t", ظ: "z", ع: "a", غ: "gh", ف: "f", ق: "q", ک: "k", ك: "k", گ: "g",
    ل: "l", م: "m", ن: "n", و: "v", ه: "h", ة: "h", ی: "y", ي: "y", ئ: "y", ء: "",
    "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  };
  // i18n-ignore-end
  function slugify(title) {
    const raw = String(title || "").toLowerCase();
    const ascii = raw.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    // Keep clean ASCII slugs when meaningful (>= 4 chars); otherwise transliterate Persian so notes never collapse to note-92.md.
    let base = ascii.length >= 4 && !/^\d+$/.test(ascii) ? ascii : "";
    if (!base) {
      let trans = "";
      for (const ch of raw) trans += FA_TRANSLIT[ch] ?? ch;
      base = trans.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    }
    base = (base || "note").slice(0, 48).replace(/-+$/g, "") || "note";
    return SLUG.test(base) ? base : `note-${Date.now().toString(36)}`;
  }

  const fail = (text) => ({ isError: true, content: [{ type: "text", text }] });

  // Who is calling: the agent is always the chat's own (no cross-agent edits through the tools).
  // ownerChat = the owner's own conversation chain (not a job, a colleague's, a sim, Telegram-linked).
  function actorOf(chatId) {
    const chat = store.getChat(chatId);
    const agentId = chat?.agent || DEFAULT_AGENT;
    const caller = chat?.caller || "owner";
    const ownerChat = Boolean(chat) && (trust
      ? trust.ownerRooted(chatId)
      : caller === "owner" && !chat.job_id && !chat.person_id && !chat.sim);
    return { chatId, agentId, ownerChat, by: { kind: "agent", agent: agentId, chat: String(chatId), caller } };
  }

  // null when the caller may change this note, else why not. A note that is live (owner-reviewed, or
  // auto-trusted so it already reaches prompts) is the owner's: only his own chat may touch it — EXCEPT
  // the exact chat/root chain that created the note may always fix or remove its own mistake immediately.
  async function mayTouch(ctx, file, action = "edit") {
    const text = readAgentNote(root, ctx.agentId, file);
    if (text == null) return `no such note: ${file}`;
    const fm = frontmatter(text);
    const reviewed = fm.get("reviewed") === "true";
    // The chain that wrote a note may fix or remove its own mistake — but not once the owner reviewed
    // it: from then on it is his, and a chain that has since read third-party content must not be
    // able to delete or rewrite it (audit 2026-12; the reviewed path below asks or refuses).
    const noteChat = fm.get("chat") || "";
    const rootOf = (id) => store?.rootChatId?.(id) || id;
    if (!reviewed && noteChat && (noteChat === String(ctx.chatId) || rootOf(noteChat) === rootOf(String(ctx.chatId)))) {
      return null;
    }
    const live = reviewed || Boolean(autoTrust && trust?.isTrustedNote(ctx.agentId, file, text));
    if (!live) return null;
    if (!ctx.ownerChat) return `note ${file} is reviewed by the owner (or already reaches prompts): only the owner's own chat may change it; ask the owner`;
    if (reviewed && trust && !trust.isCleanChat(ctx.chatId)) {
      if (bypass?.(ctx.chatId)) return null;
      if (confirm && (await confirm(ctx, action, file))) return null;
      return `note ${file} is reviewed by the owner and this chat read third-party content: change it from a fresh owner chat or in Settings → دانش`; // i18n-ignore: tool result for the model
    }
    return null;
  }

  return {
    tool(chatId) {
      return {
        [KNOWLEDGE_WRITE]: {
          description: approving()
            ? "Save a durable note into this agent's local knowledge git (under knowledge/agents/<id>/knowledge/). Do not put secrets. On this install knowledge is automatic: the note is approved at once and reaches later chats; the owner only deletes wrong ones."
            : autoTrust
            ? "Save a durable note into this agent's local knowledge git (under knowledge/agents/<id>/knowledge/). Do not put secrets. A note written in the owner's own chat that read no third-party content (a colleague, Telegram, the web, another chat) reaches later chats automatically; others wait for the owner's review."
            : "Save a durable note into this agent's local knowledge git (under knowledge/agents/<id>/knowledge/). Do not put secrets. Notes are NOT auto-injected into future prompts until the owner reviews them.",
          inputSchema: writeSchema,
          async execute(args) {
            const chat = store.getChat(chatId);
            const agentId = chat?.agent || DEFAULT_AGENT;
            const title = String(args?.title || "").replace(LINE_BREAKS, " ").trim().slice(0, 120);
            const body = String(args?.body || "");
            if (!title) return { isError: true, content: [{ type: "text", text: "title required" }] };
            if (!body.trim()) return { isError: true, content: [{ type: "text", text: "body required" }] };
            if (body.length > MAX_BODY) return { isError: true, content: [{ type: "text", text: "body too long" }] };
            const bad = scan(body) || scan(title);
            if (bad) return { isError: true, content: [{ type: "text", text: bad }] };

            const dir = agentDir(agentId);
            let slug = slugify(title);
            let file = path.join(dir, `${slug}.md`);
            let n = 2;
            while (fs.existsSync(file)) {
              slug = `${slugify(title)}-${n}`;
              file = path.join(dir, `${slug}.md`);
              n += 1;
            }

            const ttlHours = Number(args?.ttlHours);
            const ttl = Number.isFinite(ttlHours) && ttlHours > 0
              ? new Date(Date.now() + ttlHours * 3600_000).toISOString()
              : null;
            const at = new Date().toISOString();
            const approved = approving();
            const front = [
              "---",
              `title: ${JSON.stringify(title)}`,
              `agent: ${agentId}`,
              `chat: ${chatId}`,
              `at: ${at}`,
              `reviewed: ${approved ? "true" : "false"}`,
              ...(approved ? ["approved_by: auto"] : []),
              ...(ttl ? [`expires: ${ttl}`] : []),
              "---",
              "",
              body.trim(),
              "",
            ].join("\n");
            fs.writeFileSync(file, front, "utf8");
            trust?.recordNote(agentId, path.basename(file), chatId, front);
            // «جایگزین X»: the older note it corrects leaves the prompts (superseded_by), when this chat
            // may change it at all (mayTouch, as for a delete). 84 such pairs sat side by side (audit 2026-12).
            const old = String(args?.replaces || "").trim() || replacedFile(`${title}\n${body}`);
            let superseded = null;
            if (old && old !== path.basename(file)) {
              const denied = await mayTouch(actorOf(chatId), old, "delete");
              superseded = denied ? { file: old, refused: denied } : markSuperseded(root, agentId, old, path.basename(file)) ? { file: old } : { file: old, refused: `no such note: ${old}` };
            }
            writeDirectory(root);
            const committed = commit(root, git, `knowledge: ${agentId}/${slug}`);
            const rel = path.relative(root, file);
            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  path: rel,
                  agent: agentId,
                  reviewed: approved,
                  committed,
                  ...(superseded ? { superseded } : {}),
                  note: approved
                    ? "saved and approved automatically; it reaches later chats"
                    : autoTrust
                    ? "saved locally; reaches later chats automatically if this chat read no third-party content, otherwise after the owner's review"
                    : "saved locally; not injected into prompts until reviewed",
                }),
              }],
            };
          },
        },
        [KNOWLEDGE_LIST]: {
          description:
            "List local knowledge notes for an agent (filenames + titles), or read one note in full with {file} — including Playbook notes.",
          inputSchema: listSchema,
          async execute(args) {
            const chat = store.getChat(chatId);
            const agentId = String(args?.agent || chat?.agent || DEFAULT_AGENT);
            if (!resolveAgentMeta(agentId)) {
              return { isError: true, content: [{ type: "text", text: `unknown agent: ${agentId}` }] };
            }
            // With auto-trust on, a note's title and body are content: only notes the prompt may
            // carry (reviewed or auto-trusted) and the playbook are named or served, so listing
            // never brings an untrusted chat's words into this one.
            const trusted = (name, text) => {
              const front = frontmatter(text);
              if (front.get("expires") && Date.parse(front.get("expires")) <= Date.now()) return false;
              return front.get("reviewed") === "true" || Boolean(trust?.isTrustedNote(agentId, name, text));
            };
            if (args?.file) {
              const own = readAgentNote(root, agentId, String(args.file));
              if (autoTrust && own != null && !trusted(String(args.file), own)) {
                return { isError: true, content: [{ type: "text", text: `note ${args.file} waits for the owner's review (written in a chat that read third-party content)` }] };
              }
              const text = readNote(root, agentId, String(args.file));
              if (text == null) return { isError: true, content: [{ type: "text", text: `no such note: ${args.file}` }] };
              return { content: [{ type: "text", text }] };
            }
            const dir = agentDir(agentId);
            const qWords = queryWords(args?.query || "");
            // Read without blocking, and only what changed since the last read (loadNotesAsync).
            // A note another one replaced (superseded_by) is not listed; its file is still readable.
            let notes = (await loadNotesAsync(dir))
              .filter(({ front }) => !front.get("superseded_by"))
              .map(({ name, text, front }) => {
                const title = noteTitle(front, name);
                const at = Date.parse(front.get("at") || "") || 0;
                const score = qWords.length ? scoreNote({ file: name, title, body: noteBody(text) }, qWords) : 1;
                return {
                  file: name,
                  title,
                  reviewed: front.get("reviewed") === "true",
                  expires: front.get("expires") || null,
                  at,
                  score,
                  text,
                };
              })
              .filter((n) => !qWords.length || n.score > 0)
              .sort((a, b) => b.score - a.score || b.at - a.at);
            let unlisted = 0;
            if (autoTrust) {
              const listed = notes.filter((n) => trusted(n.file, n.text));
              unlisted = notes.length - listed.length;
              notes = listed;
            }
            const totalMatched = notes.length;
            const from = Math.max(0, Math.floor(Number(args?.offset)) || 0);
            notes = notes.slice(from, from + LIST_PAGE).map(({ text: _text, at: _at, score: _score, ...note }) => note);
            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  agent: agentId,
                  notes,
                  total: totalMatched,
                  ...(from + notes.length < totalMatched ? { next: from + notes.length } : {}),
                  ...(qWords.length ? { query: args.query } : {}),
                  ...(autoTrust ? { unlisted, unlistedWhy: "notes from chats that read third-party content, waiting for the owner's review" } : {}),
                  source: "local-knowledge",
                }),
              }],
            };
          },
        },
        [KNOWLEDGE_EDIT]: {
          description:
            "Edit the title and/or body of one of this agent's own notes (file from knowledge_list). An edit by an agent puts the note back to «waiting for the owner's review» (in the owner's own clean chat it reaches later chats like a fresh knowledge_write). Notes the owner approved, or that already reach prompts, can only be edited from the owner's own chat; jobs and colleague chats may edit only this agent's unreviewed notes. No secrets. Every edit is logged.",
          inputSchema: editSchema,
          async execute(args) {
            const ctx = actorOf(chatId);
            const file = String(args?.file || "");
            const denied = await mayTouch(ctx, file, "edit");
            if (denied) return fail(denied);
            const out = editNote(root, ctx.agentId, file, { title: args?.title, body: args?.body }, { by: ctx.by, git, keepReview: approving() });
            if (out.error) return fail(out.error);
            trust?.recordNote(ctx.agentId, file, chatId, out.text);
            const live = out.reviewed || Boolean(autoTrust && trust?.isTrustedNote(ctx.agentId, file, out.text));
            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  path: path.join("agents", ctx.agentId, "knowledge", file),
                  agent: ctx.agentId,
                  reviewed: out.reviewed,
                  wasReviewed: out.wasReviewed,
                  committed: out.committed,
                  note: live
                    ? "edited; it reaches later chats (owner-reviewed or from a clean owner chat)"
                    : "edited; it waits for the owner's review before it reaches later chats",
                }),
              }],
            };
          },
        },
        [KNOWLEDGE_DELETE]: {
          description:
            "Delete one of this agent's own notes (file from knowledge_list). The note moves to the knowledge trash, so the owner can restore it from Settings → دانش. Notes the owner approved, or that already reach prompts, can only be deleted from the owner's own chat; jobs and colleague chats may delete only this agent's unreviewed notes. Every deletion is logged.", // i18n-ignore: tool description
          inputSchema: deleteSchema,
          async execute(args) {
            const ctx = actorOf(chatId);
            const file = String(args?.file || "");
            const denied = await mayTouch(ctx, file, "delete");
            if (denied) return fail(denied);
            const out = deleteNote(root, ctx.agentId, file, { by: ctx.by, git });
            if (out.error) return fail(out.error);
            trust?.forgetNote?.(ctx.agentId, file);
            return {
              content: [{
                type: "text",
                text: JSON.stringify({ deleted: file, agent: ctx.agentId, trashId: out.trashId, committed: out.committed, note: "moved to the knowledge trash; the owner can restore it" }),
              }],
            };
          },
        },
      };
    },
  };
}

function ensureGit(root, enabled, store = null) {
  if (!enabled) return;
  if (fs.existsSync(path.join(root, ".git"))) return;
  spawnSync("git", ["init"], { cwd: root, stdio: "ignore" });
  spawnSync("git", ["config", "user.email", `${agentSlug()}@local`], { cwd: root, stdio: "ignore" });
  spawnSync("git", ["config", "user.name", agentSlug()], { cwd: root, stdio: "ignore" });
  const readme = path.join(root, "README.md");
  if (!fs.existsSync(readme)) {
    fs.writeFileSync(
      readme,
      "# Agent knowledge\n\nLocal source of truth on this server. `rules/` and `AGENT.md` need owner review before they change behaviour. `knowledge/` may auto-commit but is never auto-injected into prompts.\n",
      "utf8",
    );
  }
  writeDirectory(root, store);
  commit(root, true, "knowledge: init");
}

function writeDirectory(root, store = null) {
  const agentsDir = path.join(root, "agents");
  fs.mkdirSync(agentsDir, { recursive: true });
  const lines = ["# Agent directory\n", "Generated from the local knowledge tree.\n"];
  const profiles = store?.listAgentProfiles?.() || null;
  const entries = profiles?.length
    ? profiles.map((p) => ({ id: p.id, label: p.label, domain: p.domain }))
    : Object.keys(AGENTS).map((id) => ({ id, label: AGENTS[id].label, domain: AGENTS[id].domain }));
  for (const entry of entries) {
    lines.push(`- \`${entry.id}\` — ${entry.label}: ${entry.domain}`);
  }
  lines.push("");
  fs.writeFileSync(path.join(root, "agents", "directory.md"), lines.join("\n"), "utf8");
}

// The knowledge git commits in the background, one after another per tree: spawnSync held the event
// loop for every knowledge_write/edit/delete and every owner review (audit 2026-12). Returns true when
// a commit was queued; GRIFFIN tests and callers that must see it can await whenCommitted(root).
const commitQueues = new Map(); // root -> Promise
function runGit(root, args) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("git", args, { cwd: root, stdio: "ignore" });
    } catch {
      resolve(1);
      return;
    }
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}
// Changes made before the queued commit runs go into that one commit, all their messages in it (the
// files are read when git runs, so one commit per change could not hold the in-between state anyway;
// a deleted note's text stays in the trash folder, which is committed too). --allow-empty: a change an
// earlier commit already swept in still leaves its own line in the log.
const commitPending = new Map(); // root -> [message]
function commit(root, enabled, message) {
  if (!enabled) return false;
  if (!fs.existsSync(path.join(root, ".git"))) return false;
  const waiting = commitPending.get(root);
  if (waiting) {
    waiting.push(message);
    return true;
  }
  const messages = [message];
  commitPending.set(root, messages);
  const prev = commitQueues.get(root) || Promise.resolve();
  const next = prev
    .then(() => {
      commitPending.delete(root);
      const [subject, ...rest] = messages;
      const text = rest.length ? `${subject} (+${rest.length})\n\n${messages.join("\n")}` : subject;
      return runGit(root, ["add", "-A"]).then(() => runGit(root, ["commit", "-q", "--allow-empty", "-m", text]));
    })
    .catch(() => 1);
  commitQueues.set(root, next);
  next.finally(() => {
    if (commitQueues.get(root) === next) commitQueues.delete(root);
  });
  return true;
}
/** Resolves when every queued knowledge commit of this tree has run. */
export const whenCommitted = (root) => commitQueues.get(root) || Promise.resolve();

// A note that names the one it replaces: «جایگزین old-note.md», «replaces: old-note.md».
const REPLACES = /(?:جایگزین(?:\s+(?:یادداشت|فایل))?|replaces?|supersedes?)\s*[:：]?\s*[«"'`(]?([a-z0-9][a-z0-9._-]{0,120}\.md)\b/i;
export const replacedFile = (text) => REPLACES.exec(String(text || ""))?.[1] || null;
/** Mark `file` as replaced by `by` (it leaves the prompts and the list; the owner can still see it). */
export function markSuperseded(root, agentId, file, by, { git = true } = {}) {
  if (!noteFileOk(file)) return false;
  const full = path.join(root, "agents", agentId, "knowledge", file);
  let text;
  try {
    text = fs.readFileSync(full, "utf8");
  } catch {
    return false;
  }
  if (frontmatter(text).get("superseded_by") === by) return true;
  fs.writeFileSync(full, setFront(text, { superseded_by: by, superseded_at: new Date().toISOString() }), "utf8");
  appendAudit(root, { action: "supersede", agent: agentId, file, by: { kind: "agent", replacedBy: by } });
  commit(root, git, `knowledge: ${agentId}/${file} superseded by ${by}`);
  return true;
}

// Why a note cannot ride in a prompt at all (null = it may): expired, replaced, empty.
function refusal(front, body, now) {
  const expires = front.get("expires");
  if (expires && Date.parse(expires) <= now) return "expired";
  if (front.get("superseded_by")) return "superseded";
  if (!body) return "empty";
  return null;
}
const noteTime = (front, mtimeMs) => {
  const at = Date.parse(front.get("at") || "");
  return Number.isFinite(at) ? at : mtimeMs || 0;
};

// Reviewed, unexpired notes for an agent — the ONLY knowledge injected into prompts. The owner
// flips `reviewed: true` (reviewedRunbookSet); the agent can only write reviewed:false, so a note
// the model invented never becomes trusted on its own (guards against knowledge poisoning).
// The bodies the prompt carries, as injectableNotes picks them with no auto-trusted note.
export function reviewedRunbooks(root, agentId, { max = 24, maxChars = 24000, maxRecallTokens = recallBudgetTokens(), audit = null, now = Date.now() } = {}) {
  const out = injectableNotes(root, agentId, { max, maxChars, maxRecallTokens, now });
  audit?.push(...out.audit);
  return out.full.map(({ file, title, body }) => ({ file, title, body }));
}

// The playbook: the owner's own verified notes, dropped as Markdown files with a `description:`
// front-matter line into <knowledge>/playbook/ (for example synced from their own coding-assistant
// memory). Only the one-line index goes into the prompt; the
// model reads a note in full with knowledge_list {file}. A note that looks like it holds a secret
// is never listed or served.
const NOTE_FILE = /^[a-z0-9][a-z0-9._-]{0,120}\.md$/i;

export function playbookIndex(root, { max = 250 } = {}) {
  const out = [];
  // One cached read (loadNotes); a note that looks like it holds a secret is never listed.
  for (const { name: file, text } of loadNotes(path.join(root, "playbook")).filter((n) => NOTE_FILE.test(n.name) && n.name !== "MEMORY.md").slice(0, max)) {
    if (!text || SECRET_RE.test(text)) continue;
    const description = /^description:\s*(.+)$/m.exec(text)?.[1]?.trim();
    if (description) out.push({ file, description: description.slice(0, 240) });
  }
  return out;
}

// One of the agent's own notes, raw (null when it is not there or the name is not a note file).
function readAgentNote(root, agentId, file) {
  if (!NOTE_FILE.test(file)) return null;
  try {
    return fs.readFileSync(path.join(root, "agents", agentId, "knowledge", file), "utf8");
  } catch {
    return null;
  }
}

function readNote(root, agentId, file) {
  if (!NOTE_FILE.test(file)) return null;
  const dirs = [agentId && path.join(root, "agents", agentId, "knowledge"), path.join(root, "playbook")].filter(Boolean);
  for (const dir of dirs) {
    try {
      const text = fs.readFileSync(path.join(dir, file), "utf8");
      return SECRET_RE.test(text) ? null : text;
    } catch {}
  }
  return null;
}

// Owner review gate: list notes (with body) and flip the reviewed flag. Returns null if missing.
export function listAgentNotes(root, agentId) {
  return loadNotes(path.join(root, "agents", agentId, "knowledge")).map(({ name, text, front }) => ({
    file: name,
    title: noteTitle(front, name),
    reviewed: front.get("reviewed") === "true",
    expires: front.get("expires") || null,
    at: front.get("at") || null,
    ...(front.get("superseded_by") ? { supersededBy: front.get("superseded_by") } : {}),
    body: noteBody(text),
  }));
}

export function setNoteReviewed(root, agentId, file, reviewed, { git = true, by = null } = {}) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}\.md$/.test(String(file || ""))) return false;
  const full = path.join(root, "agents", agentId, "knowledge", file);
  if (!fs.existsSync(full)) return false;
  let text = fs.readFileSync(full, "utf8");
  const flag = `reviewed: ${reviewed ? "true" : "false"}`;
  const lines = text.split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  if (end < 0) {
    text = `---\n${flag}\n---\n${text}`;
  } else {
    const at = lines.slice(1, end).findIndex((line) => /^reviewed:/.test(line));
    if (at >= 0) lines[at + 1] = flag;
    else lines.splice(1, 0, flag);
    text = lines.join("\n");
  }
  fs.writeFileSync(full, text, "utf8");
  if (by) appendAudit(root, { action: reviewed ? "review" : "unreview", agent: agentId, file, by });
  commit(root, git, `knowledge: ${reviewed ? "review" : "unreview"} ${agentId}/${file}`);
  return true;
}

// Knowledge on auto-approve: every note still waiting for review is approved in one go (one commit,
// one audit line per note, by {kind:"auto"}). Cheap when nothing waits — a directory scan, no write.
export function approvePendingNotes(root, { git = true } = {}) {
  let agents;
  try {
    agents = fs.readdirSync(path.join(root, "agents"));
  } catch {
    return 0;
  }
  let approved = 0;
  for (const agentId of agents) {
    const dir = path.join(root, "agents", agentId, "knowledge");
    // One cached read (loadNotes): this runs before every run's prompt.
    const notes = loadNotes(dir).filter(({ name }) => NOTE_FILE.test(name));
    const byName = new Map(notes.map((n) => [n.name, n]));
    for (const { name: file, text, front } of notes) {
      // A newer note that says it replaces an older one («جایگزین x.md»): the older one leaves the prompts.
      const old = front.get("superseded_by") ? null : replacedFile(`${front.get("title") || ""}\n${noteBody(text).slice(0, 400)}`);
      const target = old && old !== file ? byName.get(old) : null;
      if (target && !target.front.get("superseded_by") && noteTime(target.front, target.mtimeMs) <= noteTime(front, 0)) markSuperseded(root, agentId, old, file, { git });
      if (front.get("reviewed") === "true") continue;
      fs.writeFileSync(path.join(dir, file), setFront(text, { reviewed: "true", approved_by: "auto" }), "utf8");
      appendAudit(root, { action: "review", agent: agentId, file, by: { kind: "auto" } });
      approved += 1;
    }
  }
  if (approved) commit(root, git, `knowledge: auto-approve ${approved} pending note(s)`);
  return approved;
}

// ---- Edit / delete / restore -------------------------------------------------------------------
// Decision (owner 2026-10-19): an edit by the OWNER keeps the review state (he is the reviewer; his
// edit of an approved note stays approved, a pending one stays pending). An edit by an AGENT always
// sets `reviewed: false`: what the owner approved is no longer what is written, so it leaves the
// prompts until he approves again (an owner-clean chat may still auto-trust it, like a new write).
// A delete never destroys: the file moves to <root>/trash/<agent>/<stamp>__<file> (and git keeps
// history), so the owner can restore it. Every change appends a line to <root>/audit/knowledge.jsonl.
// `by` = { kind: "owner" } or { kind: "agent", agent, chat, caller }.

const TRASH_ID = /^\d{8}T\d{9}Z__[a-z0-9][a-z0-9._-]{0,120}\.md$/i;
const auditFile = (root) => path.join(root, "audit", "knowledge.jsonl");

export function appendAudit(root, entry) {
  try {
    fs.mkdirSync(path.join(root, "audit"), { recursive: true });
    fs.appendFileSync(auditFile(root), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, "utf8");
  } catch {}
}

export function readAudit(root, { limit = 100 } = {}) {
  let lines;
  try {
    lines = fs.readFileSync(auditFile(root), "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
  return lines.slice(-limit).reverse().map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}

// Set (or with null, drop) keys in a note's frontmatter, creating the block when there is none.
function setFront(text, updates) {
  const lines = String(text).split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const head = end < 0 ? [] : lines.slice(1, end);
  const rest = end < 0 ? lines : lines.slice(end + 1);
  for (const [key, value] of Object.entries(updates)) {
    const at = head.findIndex((line) => line.startsWith(`${key}:`));
    if (value == null) {
      if (at >= 0) head.splice(at, 1);
    } else if (at >= 0) {
      head[at] = `${key}: ${value}`;
    } else {
      head.push(`${key}: ${value}`);
    }
  }
  return ["---", ...head, "---", ...rest].join("\n");
}

const whoLabel = (by) => (by?.kind === "agent" ? `agent:${by.agent || ""}${by.chat ? `@${by.chat}` : ""}` : "owner");
const noteFileOk = (file) => NOTE_FILE.test(String(file || "")) && !String(file).startsWith(".");

export function editNote(root, agentId, file, { title, body } = {}, { by = { kind: "owner" }, git = true, keepReview = false } = {}) {
  if (!noteFileOk(file)) return { error: `bad note file name: ${file}` };
  const full = path.join(root, "agents", agentId, "knowledge", file);
  let text;
  try {
    text = fs.readFileSync(full, "utf8");
  } catch {
    return { error: `no such note: ${file}` };
  }
  const wantTitle = title == null ? null : String(title).replace(LINE_BREAKS, " ").trim().slice(0, 120);
  const wantBody = body == null ? null : String(body).trim();
  if (wantTitle == null && wantBody == null) return { error: "title or body required" };
  if (wantTitle === "") return { error: "title can not be empty" };
  if (wantBody === "") return { error: "body can not be empty" };
  if (wantBody != null && wantBody.length > MAX_BODY) return { error: "body too long" };
  if (SECRET_RE.test(wantBody || "") || SECRET_RE.test(wantTitle || "")) return { error: "text looks like it contains a secret/token/JWT — refused" };

  const wasReviewed = frontmatter(text).get("reviewed") === "true";
  const updates = { edited_at: new Date().toISOString(), edited_by: whoLabel(by).replace(LINE_BREAKS, " ") };
  if (wantTitle != null) updates.title = JSON.stringify(wantTitle);
  if (by?.kind === "agent" && !keepReview) updates.reviewed = "false";
  let next = setFront(text, updates);
  if (wantBody != null) next = next.replace(/^(---\n[\s\S]*?\n---\n)[\s\S]*$/, (_, head) => `${head}\n${wantBody}\n`);
  fs.writeFileSync(full, next, "utf8");
  const reviewed = frontmatter(next).get("reviewed") === "true";
  appendAudit(root, { action: "edit", agent: agentId, file, by, wasReviewed, reviewed, title: wantTitle != null, body: wantBody != null });
  const committed = commit(root, git, `knowledge: edit ${agentId}/${file} (${whoLabel(by)})`);
  return { ok: true, text: next, wasReviewed, reviewed, committed };
}

// The owner writes a new note (POST /api/knowledge/:agent/note): same checks as knowledge_write, a
// name of his choosing (or one from the title), never over an existing note (PUT edits those).
export function createNote(root, agentId, { file, title, body, reviewed = false } = {}, { by = { kind: "owner" }, git = true } = {}) {
  const wantTitle = String(title ?? "").replace(LINE_BREAKS, " ").trim().slice(0, 120);
  const wantBody = String(body ?? "").trim();
  if (!wantTitle) return { error: "title required" };
  if (!wantBody) return { error: "body required" };
  if (wantBody.length > MAX_BODY) return { error: "body too long" };
  if (SECRET_RE.test(wantBody) || SECRET_RE.test(wantTitle)) return { error: "text looks like it contains a secret/token/JWT — refused" };
  const name = file ? String(file) : `${wantTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || `note-${Date.now().toString(36)}`}.md`;
  // setNoteReviewed's own pattern: a note the owner cannot review later is no use.
  if (!/^[a-z0-9][a-z0-9-]{0,63}\.md$/.test(name)) return { error: `bad note file name: ${name} (lowercase letters, digits, dashes, .md)` };
  const dir = path.join(root, "agents", agentId, "knowledge");
  const full = path.join(dir, name);
  if (fs.existsSync(full)) return { error: `note exists: ${name} (PUT edits it)` };
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const front = ["---", `title: ${JSON.stringify(wantTitle)}`, `agent: ${agentId}`, `at: ${at}`, `reviewed: ${reviewed ? "true" : "false"}`, ...(reviewed ? ["approved_by: owner"] : []), "---", "", wantBody, ""];
  fs.writeFileSync(full, front.join("\n"), "utf8");
  appendAudit(root, { action: "create", agent: agentId, file: name, by, reviewed: Boolean(reviewed) });
  writeDirectory(root);
  const committed = commit(root, git, `knowledge: create ${agentId}/${name} (${whoLabel(by)})`);
  return { ok: true, file: name, reviewed: Boolean(reviewed), committed };
}

export function deleteNote(root, agentId, file, { by = { kind: "owner" }, git = true } = {}) {
  if (!noteFileOk(file)) return { error: `bad note file name: ${file}` };
  const full = path.join(root, "agents", agentId, "knowledge", file);
  if (!fs.existsSync(full)) return { error: `no such note: ${file}` };
  const wasReviewed = frontmatter(fs.readFileSync(full, "utf8")).get("reviewed") === "true";
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(".", "");
  const trashId = `${stamp}__${file}`;
  const dir = path.join(root, "trash", agentId);
  fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(full, path.join(dir, trashId));
  appendAudit(root, { action: "delete", agent: agentId, file, by, wasReviewed, trashId });
  const committed = commit(root, git, `knowledge: delete ${agentId}/${file} (${whoLabel(by)})`);
  return { ok: true, trashId, wasReviewed, committed };
}

export function listTrash(root, agentId = null) {
  const base = path.join(root, "trash");
  let agents;
  try {
    agents = agentId ? [agentId] : fs.readdirSync(base);
  } catch {
    return [];
  }
  const out = [];
  for (const id of agents) {
    let names;
    try {
      names = fs.readdirSync(path.join(base, id)).filter((n) => TRASH_ID.test(n));
    } catch {
      continue;
    }
    for (const name of names.sort().reverse()) {
      const text = fs.readFileSync(path.join(base, id, name), "utf8");
      const front = frontmatter(text);
      const [stamp, ...file] = name.split("__");
      const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/.exec(stamp);
      out.push({
        agent: id,
        id: name,
        file: file.join("__"),
        title: noteTitle(front, file.join("__")),
        reviewed: front.get("reviewed") === "true",
        deletedAt: m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z` : null,
        body: noteBody(text),
      });
    }
  }
  return out;
}

// Put a trashed note back exactly as it was (the owner's undo). A name taken since is not
// overwritten: the note returns as <name>-restored[-n].md.
export function restoreNote(root, agentId, trashId, { by = { kind: "owner" }, git = true } = {}) {
  if (!TRASH_ID.test(String(trashId || ""))) return { error: "bad trash id" };
  const from = path.join(root, "trash", agentId, trashId);
  if (!fs.existsSync(from)) return { error: "not in the trash" };
  const original = trashId.split("__").slice(1).join("__");
  const dir = path.join(root, "agents", agentId, "knowledge");
  fs.mkdirSync(dir, { recursive: true });
  let file = original;
  for (let n = 1; fs.existsSync(path.join(dir, file)); n += 1) {
    file = original.replace(/\.md$/i, n === 1 ? "-restored.md" : `-restored-${n}.md`);
  }
  fs.renameSync(from, path.join(dir, file));
  appendAudit(root, { action: "restore", agent: agentId, file, by, trashId });
  const committed = commit(root, git, `knowledge: restore ${agentId}/${file} (${whoLabel(by)})`);
  return { ok: true, file, committed };
}

// Permanent removal of a note already in the trash (owner only; git keeps history).
export function purgeNote(root, agentId, trashId, { by = { kind: "owner" }, git = true } = {}) {
  if (!TRASH_ID.test(String(trashId || ""))) return { error: "bad trash id" };
  const from = path.join(root, "trash", agentId, trashId);
  if (!fs.existsSync(from)) return { error: "not in the trash" };
  fs.rmSync(from);
  appendAudit(root, { action: "purge", agent: agentId, file: trashId.split("__").slice(1).join("__"), by, trashId });
  const committed = commit(root, git, `knowledge: purge ${agentId}/${trashId} (${whoLabel(by)})`);
  return { ok: true, committed };
}

// Notes the prompt may carry when auto-trust is on: reviewed notes, plus notes isTrustedNote vouches
// for (knowledge-trust.mjs: unchanged since knowledge_write saved them in a chat that was clean up
// to then). Trust is decided at read time. Returns
// { full, index, omitted }: `full` — reviewed first, then auto-trusted, each newest first, up to
// `max` bodies / `maxChars`; `index` — every other injectable note as { title, file, trust }.
// Every note that may ride in a prompt, with its trust: [{ file, title, body, trust, at }] plus the
// refused ones' audit entries. One cached read (loadNotes).
function trustedNotes(root, agentId, { isTrustedNote = () => false, now = Date.now() } = {}) {
  const notes = [];
  const refused = [];
  for (const { name, text, front, mtimeMs } of loadNotes(path.join(root, "agents", agentId, "knowledge"))) {
    const body = noteBody(text);
    const why = refusal(front, body, now);
    if (why === "expired" || why === "superseded") {
      refused.push({ file: name, trust: null, reason: "refused", tokens: 0, why });
      continue;
    }
    const trust = front.get("reviewed") === "true" ? "reviewed" : isTrustedNote(agentId, name, text) ? "auto" : null;
    if (!trust || why) {
      refused.push({ file: name, trust: null, reason: "refused", tokens: 0, why: trust ? why : "untrusted" });
      continue;
    }
    notes.push({ file: name, title: noteTitle(front, name), body, trust, at: noteTime(front, mtimeMs) });
  }
  return { notes, refused };
}

// Notes the prompt may carry when auto-trust is on: reviewed notes, plus notes isTrustedNote vouches
// for (knowledge-trust.mjs: unchanged since knowledge_write saved them in a chat that was clean up
// to then). Trust is decided at read time. Returns
// { full, index, omitted }: `full` — reviewed first, then auto-trusted; which ones is decided newest
// first, up to `max` bodies / the budget, and they are LISTED oldest first, so a new note joins the end
// and the prompt before it stays the same bytes (prompt caching, audit 2026-12); `index` — every other
// injectable note as { title, file, trust }, by file name. relevantNotes brings the ones a message is
// about in full.
export function injectableNotes(root, agentId, { isTrustedNote = () => false, max = 24, maxChars = 24000, maxRecallTokens = recallBudgetTokens(), indexChars = 2500, now = Date.now() } = {}) {
  const { notes, refused } = trustedNotes(root, agentId, { isTrustedNote, now });
  notes.sort((a, b) => (a.trust === b.trust ? b.at - a.at || a.file.localeCompare(b.file) : a.trust === "reviewed" ? -1 : 1));
  // Both caps apply, characters and estimated tokens (recall-budget.mjs); what does not fit is
  // deferred to the index, and every note — refused ones too — leaves an audit entry with its reason.
  const taken = takeWithinBudget(notes, {
    maxTokens: maxRecallTokens,
    maxChars,
    max,
    cutMark: (note) => `\n… (cut here; the rest: knowledge_list {file: "${note.file}"})`,
  });
  const stable = (a, b) => (a.trust === b.trust ? a.at - b.at || a.file.localeCompare(b.file) : a.trust === "reviewed" ? -1 : 1);
  const full = [...taken.full].sort(stable).map(({ file, title, body, trust }) => ({ file, title, body, trust }));
  const index = [];
  let indexBudget = indexChars;
  let omitted = 0;
  for (const note of taken.deferred) {
    const cost = note.title.length + note.file.length + 6;
    if (cost > indexBudget) {
      omitted += 1;
      continue;
    }
    index.push({ title: note.title, file: note.file, trust: note.trust });
    indexBudget -= cost;
  }
  index.sort((a, b) => a.file.localeCompare(b.file));
  return { full, index, omitted, audit: [...refused, ...taken.audit] };
}

/**
 * The notes a message is about, in full, that the prompt's own block does not already carry: the
 * index lists ~500 notes by title only, and 93% of them never reached a model (audit 2026-12). Ranked by
 * the message's words (title > file name > body), the same trust as the prompt (isTrustedNote), at most
 * `max` notes and `maxChars` characters; a weak match (below minScore) is no match.
 */
export function relevantNotes(root, agentId, query, { isTrustedNote = () => false, exclude = new Set(), max = 3, maxChars = 6000, minScore = 3, now = Date.now() } = {}) {
  const words = queryWords(query);
  if (!words.length) return [];
  const need = Math.min(minScore, words.length * 3);
  const { notes } = trustedNotes(root, agentId, { isTrustedNote, now });
  const ranked = notes
    .filter((n) => !exclude.has(n.file))
    .map((n) => ({ ...n, score: scoreNote(n, words) }))
    .filter((n) => n.score >= need)
    .sort((a, b) => b.score - a.score || b.at - a.at || a.file.localeCompare(b.file))
    .slice(0, max);
  const out = [];
  let left = maxChars;
  for (const note of ranked) {
    if (left < 200) break;
    const body = note.body.length > left ? `${note.body.slice(0, left)}\n… (the rest: knowledge_list {file: "${note.file}"})` : note.body;
    out.push({ file: note.file, title: note.title, body, trust: note.trust, score: note.score });
    left -= Math.min(note.body.length, left) + note.title.length;
  }
  return out;
}
export function findSecrets(text) {
  return SECRET_RE.test(String(text || ""));
}

// The frontmatter of a note as key -> value, split on "\n" only (never U+2028/U+2029/\r, which a
// title could carry): only the first block between "---" lines at the very top counts, so a body
// line like `reviewed: true` can never pass the owner's review gate.
export function frontmatter(text) {
  const out = new Map();
  const lines = String(text || "").split("\n");
  if (lines[0] !== "---") return out;
  for (let i = 1; i < lines.length && lines[i] !== "---"; i += 1) {
    const match = /^([a-z_]+):[ \t]*(.*)$/.exec(lines[i]);
    if (match && !out.has(match[1])) out.set(match[1], match[2].trim());
  }
  return out;
}

function noteTitle(front, fallback) {
  const raw = front.get("title");
  if (!raw) return fallback;
  let title = raw;
  if (raw.startsWith('"')) {
    try { title = JSON.parse(raw); } catch { title = raw.replace(/^"|"$/g, ""); }
  }
  return String(title).replace(LINE_BREAKS, " ").trim() || fallback;
}

function noteBody(text) {
  return String(text).replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

/**
 * Owner-chat bypass and one-per-chain confirmation for editing/deleting reviewed notes from an
 * owner chat that is not clean (e.g. used Bash/jobs_list/WebFetch, or holds someone else's words).
 * In «بدون پرسیدن» (`mode === "agent"` and `!heldOthersWords`), the owner's own chat bypasses without
 * asking (matching Bash/guardTools); in «بپرس» or when someone else's words are held, it asks once
 * per (rootChat, agent, heldState) and deduplicates parallel calls.
 */
export function createKnowledgeTouchGate({ store, trust, confirm, consentOf } = {}) {
  const YES_TTL_MS = 6 * 60 * 60 * 1000;
  const NO_TTL_MS = 60 * 1000;
  const decisions = new Map();
  const inflight = new Map();

  function bypass(chatId) {
    const chat = store?.getChat?.(chatId);
    if (!chat) return false;
    const rootId = store?.rootChatId?.(chatId) || chatId;
    const root = store?.getChat?.(rootId) || chat;
    const rootCaller = root?.caller || chat.caller || "owner";
    const unattended = ["scheduler", "ops"].includes(rootCaller) || Boolean(root?.job_id);
    return rootCaller === "owner" && !unattended && (root?.mode || "agent") === "agent" && !trust?.heldOthersWords?.(chatId);
  }

  async function ask(ctx, action, file) {
    if (!confirm) return false;
    const rootId = store?.rootChatId?.(ctx.chatId) || ctx.chatId;
    const held = Boolean(trust?.heldOthersWords?.(ctx.chatId));
    const key = `${rootId}\u0000${ctx.agentId}\u0000${held ? "held" : "own"}`;
    const cached = decisions.get(key);
    if (cached && Date.now() - cached.at < (cached.yes ? YES_TTL_MS : NO_TTL_MS)) return cached.yes;
    if (inflight.has(key)) return inflight.get(key);
    const label = store?.getAgentProfile?.(ctx.agentId)?.label || ctx.agentId;
    const verb = action === "delete" ? tr("حذف", { ctx: "verb" }) : tr("ویرایش", { ctx: "verb" });
    const question = held
      ? tr("این گفتگو حرف دیگران را هم دارد؛ اجازه می‌دهید یادداشت‌های دانش «{agent}» را در همین گفتگو تغییر یا حذف کنم؟ (مثلاً {verb} {file})", { agent: label, verb, file })
      : tr("اجازه می‌دهید یادداشت‌های دانش «{agent}» را در همین گفتگو ویرایش یا حذف کنم؟ (مثلاً {verb} {file})", { agent: label, verb, file });
    const pending = Promise.resolve(confirm(ctx.chatId, question))
      .then((conf) => {
        const yes = consentOf ? Boolean(consentOf(conf)) : Boolean(conf?.answered);
        if (conf?.answered === true) decisions.set(key, { yes, at: Date.now() });
        return yes;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, pending);
    return pending;
  }

  return { bypass, confirm: ask };
}
