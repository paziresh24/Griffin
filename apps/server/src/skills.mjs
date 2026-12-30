import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Skills for every engine (owner 2026-12-21: «انجین‌های غیر Claude باید همان توانایی‌های Claude را داشته باشند»).
// Claude Code reads <config>/skills/<name>/SKILL.md by itself; the other engines read the same folders
// through the `skill` tool. The app ships its own skills in apps/server/skills/<name>/ (Dockerfile copies
// them); at start they are copied into the Claude config folder where no skill of that name exists — a
// skill the person installed under that name wins, always.

export const BUNDLED_SKILLS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills");
// The mark of a copy the app made (and may refresh or remove); a folder without it is the person's own.
export const BUNDLED_MARK = ".griffin-bundled";
export const SKILL_TOOL = "skill";
// <extension>:<skill> for a skill an extension brings (extensions/registry.mjs).
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(:[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/;
const READ_MAX = 120_000;
const DESCRIPTION_MAX = 400;

/** name and description from a SKILL.md's YAML front matter (single-line, quoted or folded `>`/`|` values). */
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ""));
  if (!m) return {};
  const out = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || !lines[i + 1].trim())) block.push(lines[(i += 1)].trim());
      value = block.join(value.startsWith(">") ? " " : "\n").trim();
    } else value = value.replace(/^(["'])([\s\S]*)\1$/, "$2");
    out[kv[1]] = value;
  }
  return out;
}

const isSkillDir = (dir) => {
  try {
    return fs.statSync(path.join(dir, "SKILL.md")).isFile();
  } catch {
    return false;
  }
};
const entries = (root) => {
  try {
    return fs.readdirSync(root).filter((name) => NAME.test(name) && isSkillDir(path.join(root, name))).sort();
  } catch {
    return [];
  }
};

/**
 * Every skill: the person's Claude skills folder first, then the bundled ones it does not shadow.
 * `allow(name)`: which of the owner's own installed skills a member sees (sharing.mjs); bundled ones always,
 * except those the owner turned off (`off`, «افزونه‌های من»).
 */
export function listSkills({ userDir, bundledDir = BUNDLED_SKILLS_DIR, allow = null, extra = [], off = null }) {
  const seen = new Map();
  for (const [root, source] of [[userDir, "user"], [bundledDir, "bundled"]]) {
    if (!root) continue;
    for (const name of entries(root)) {
      if (seen.has(name)) continue;
      const dir = path.join(root, name);
      const kind = source === "user" && fs.existsSync(path.join(dir, BUNDLED_MARK)) ? "bundled" : source;
      if (kind === "user" && allow && !allow(name)) continue;
      if (kind === "bundled" && off?.has(name)) continue;
      const meta = parseFrontmatter(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8").slice(0, 8000));
      const description = String(meta.description || "").replace(/\s+/g, " ").trim().slice(0, DESCRIPTION_MAX);
      seen.set(name, { name, description, source: kind, dir });
    }
  }
  // Skills of the enabled extensions ([{name: "<id>:<skill>", dir}]): their names carry the extension id,
  // so they never shadow a skill above or each other.
  for (const { name, dir, vars } of extra) {
    if (seen.has(name) || !NAME.test(name)) continue;
    try {
      const meta = parseFrontmatter(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8").slice(0, 8000));
      seen.set(name, { name, description: String(meta.description || "").replace(/\s+/g, " ").trim().slice(0, DESCRIPTION_MAX), source: "extension", dir, ...(vars ? { vars } : {}) });
    } catch {
      /* removed while listing */
    }
  }
  return [...seen.values()];
}

/** A skill's SKILL.md or one file under its folder; never a path outside that folder. */
export function readSkill({ userDir, bundledDir = BUNDLED_SKILLS_DIR, allow = null, extra = [], off = null, name, file = "SKILL.md" }) {
  if (!NAME.test(String(name || ""))) throw new Error("invalid skill name");
  const skill = listSkills({ userDir, bundledDir, allow, extra, off }).find((s) => s.name === name);
  if (!skill) throw new Error(`no skill named "${name}"`);
  const rel = String(file || "SKILL.md").replace(/\\/g, "/");
  if (path.isAbsolute(rel) || rel.split("/").includes("..")) throw new Error("file must be a relative path inside the skill folder");
  const root = fs.realpathSync(skill.dir);
  let target;
  try {
    target = fs.realpathSync(path.join(root, rel));
  } catch {
    throw new Error(`no file "${rel}" in skill "${name}"`);
  }
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error("file must be a relative path inside the skill folder");
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error(`"${rel}" is not a file`);
  // Only the first READ_MAX bytes are read, however big the file is.
  const buf = Buffer.alloc(Math.min(stat.size, READ_MAX));
  const fd = fs.openSync(target, "r");
  try {
    fs.readSync(fd, buf, 0, buf.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  let text = stat.size > READ_MAX ? `${buf.toString("utf8")}\n… [truncated: ${stat.size - READ_MAX} more bytes]` : buf.toString("utf8");
  // An extension's ${CLAUDE_PLUGIN_ROOT}, ${user_config.KEY}, … (registry.mjs skillRoots); others stay as written.
  if (skill.vars) text = text.replace(/\$\{(CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|user_config\.[A-Za-z_][A-Za-z0-9_]*)\}/g, (all, key) => (key in skill.vars ? skill.vars[key] : all));
  return { name, file: rel, source: skill.source, text, ...(rel === "SKILL.md" ? { files: filesOf(root) } : {}) };
}

// The other files of a skill (references/*.md, scripts), so the model knows what it can open next.
function filesOf(root, sub = "", out = []) {
  for (const entry of fs.readdirSync(path.join(root, sub), { withFileTypes: true })) {
    if (out.length >= 60 || entry.name.startsWith(".")) continue;
    const rel = sub ? `${sub}/${entry.name}` : entry.name;
    if (entry.isDirectory()) filesOf(root, rel, out);
    else if (rel !== "SKILL.md") out.push(rel);
  }
  return out;
}

/**
 * Copies each bundled skill into the Claude skills folder where none of that name exists, and refreshes
 * or removes the copies it made before (BUNDLED_MARK). Never touches a folder without the mark.
 */
export function installBundledSkills({ userDir, bundledDir = BUNDLED_SKILLS_DIR, off = null }) {
  const done = { installed: [], kept: [], removed: [] };
  // A bundled skill the owner turned off leaves the Claude folder too, so Claude Code stops reading it.
  const bundled = entries(bundledDir).filter((name) => !off?.has(name));
  try {
    fs.mkdirSync(userDir, { recursive: true });
  } catch {
    return done;
  }
  for (const name of bundled) {
    const target = path.join(userDir, name);
    const ours = fs.existsSync(path.join(target, BUNDLED_MARK));
    if (fs.existsSync(target) && !ours) {
      done.kept.push(name);
      continue;
    }
    try {
      fs.rmSync(target, { recursive: true, force: true });
      fs.cpSync(path.join(bundledDir, name), target, { recursive: true });
      fs.writeFileSync(path.join(target, BUNDLED_MARK), "Copied by Griffin from its bundled skills; refreshed on every start. Delete this file to keep your own edits.\n");
      done.installed.push(name);
    } catch {
      // a read-only folder: the `skill` tool still reads the bundled copy
    }
  }
  for (const name of entries(userDir)) {
    if (bundled.includes(name) || !fs.existsSync(path.join(userDir, name, BUNDLED_MARK))) continue;
    fs.rmSync(path.join(userDir, name), { recursive: true, force: true });
    done.removed.push(name);
  }
  return done;
}

/** The lines a non-Claude engine's rules carry so it knows to call `skill` (Claude Code lists its own). */
export function skillsPromptBlock(list, max = 30) {
  if (!list.length) return "";
  const lines = list.slice(0, max).map((s) => `- ${s.name} — ${s.description.slice(0, 160) || "(no description)"}`);
  const more = list.length > max ? `\n… and ${list.length - max} more (skill {action:"list"}).` : "";
  return `\n\nSkills — written procedures for recurring kinds of work. When a task matches one, read it first with skill {name} (and the files it points to with skill {name, file}) and follow it:\n${lines.join("\n")}${more}\n`;
}

/** The `skill` tool: list the skills or read one. Read-only. */
export function skillTool({ userDir, bundledDir = BUNDLED_SKILLS_DIR, allow = null, extra = [], off = null }) {
  const ok = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
  const fail = (error) => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: String(error?.message || error) }) }] });
  return {
    description:
      "Skills: written procedures for recurring kinds of work (design process, QA gates, banners, 3D…). {} or {action:\"list\"} lists them (name + description); {name} reads that skill's SKILL.md (with the list of its other files); {name, file} reads one of those files (e.g. references/x.md). Read a matching skill before you start such work and follow it.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "read"] },
        name: { type: "string", description: "skill name from the list" },
        file: { type: "string", description: "a file inside the skill folder, relative (default SKILL.md)" },
      },
      additionalProperties: false,
    },
    async execute(args) {
      try {
        if (!args?.name || args.action === "list") return ok({ skills: listSkills({ userDir, bundledDir, allow, extra, off }).map(({ dir, vars, ...s }) => s) });
        return ok(readSkill({ userDir, bundledDir, allow, extra, off, name: args.name, file: args.file }));
      } catch (error) {
        return fail(error);
      }
    },
  };
}
