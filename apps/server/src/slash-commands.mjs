// The composer's «/» commands of a chat's repo, engine-neutral: read from disk, no Claude session.
// Claude Code pushes its session's commands through onCommands (runner.mjs ownerExtras) — that stays
// the live source for the Claude engine. Every other engine (OpenAI-compatible GLM/Antigravity,
// Cursor) got nothing: the «/» menu showed only clear/compact and a repo command sent to them was
// dead text. This module reads the same repo folders directly, so the list exists on any engine.
//
// Sources, first match wins per name (Claude Code precedence kept, plus Griffin's own folder):
//   .claude/commands/*.md   Claude Code custom slash commands (repo level)
//   .claude/skills/*/SKILL.md   Claude Code project skills (the live Claude list shows these too)
//   .griffin/commands/*.md  Griffin's own, engine-neutral folder: same format, any engine
//
// Format of a command file: Markdown; front-matter keys description, argument-hint, allowed-tools,
// model are parsed; the body is the command's prompt. $ARGUMENTS in the body is replaced by the
// user's arguments (Claude Code's convention), with $1..$9 split on spaces when used.
import fs from "node:fs";
import path from "node:path";

export const COMMAND_DIRS = [".claude/commands", ".griffin/commands"];

const FRONT = /^---\s*\n([\s\S]*?)\n---\s*\n?/;
const MAX_FILES = 200;
const MAX_BODY_CHARS = 20_000;
const NAME_RE = /^[a-zA-Z0-9_-]+$/;

function parseFrontMatter(text) {
  const m = FRONT.exec(text);
  if (!m) return { meta: {}, body: text.trim() };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    meta[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { meta, body: text.slice(m[0].length).trim() };
}

/** One command file → { name, description, argumentHint, body } or null (skip unreadable/odd names). */
function readCommandFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const { meta, body } = parseFrontMatter(text);
  if (!body) return null;
  return {
    name: path.basename(file).replace(/\.(md|markdown)$/i, "").toLowerCase(),
    description: (meta.description || "").replace(/\s+/g, " ").trim().slice(0, 200),
    argumentHint: (meta["argument-hint"] || "").trim(),
    body: body.slice(0, MAX_BODY_CHARS),
  };
}

/** Skills of a repo: .claude/skills/<name>/SKILL.md → a command named after the folder. */
function readSkillDir(skillsRoot) {
  const out = [];
  let dirs;
  try {
    dirs = fs.readdirSync(skillsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return out;
  }
  for (const d of dirs.slice(0, MAX_FILES)) {
    if (!NAME_RE.test(d.name)) continue;
    const cmd = readCommandFile(path.join(skillsRoot, d.name, "SKILL.md"));
    if (cmd) out.push({ ...cmd, name: d.name.toLowerCase() });
  }
  return out;
}

/**
 * All commands of one folder (a repo checkout, or null for none). One alphabetical list; a name
 * from .claude wins over .griffin, and skills never override a command with the same name.
 */
export function repoCommands(dir) {
  if (!dir) return [];
  const byName = new Map();
  for (const sub of COMMAND_DIRS) {
    const root = path.join(dir, sub);
    let files;
    try {
      files = fs.readdirSync(root, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name).sort();
    } catch {
      continue; // no such folder in this repo
    }
    for (const name of files.slice(0, MAX_FILES)) {
      if (!/\.(md|markdown)$/i.test(name)) continue; // Claude Code reads .md only
      const cmd = readCommandFile(path.join(root, name));
      if (cmd && !byName.has(cmd.name)) byName.set(cmd.name, cmd);
    }
  }
  for (const cmd of readSkillDir(path.join(dir, ".claude/skills"))) {
    if (!byName.has(cmd.name)) byName.set(cmd.name, cmd);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The shape the /api/commands endpoint answers (runner.publicCommands format, without the body). */
export function publicCommands(list) {
  return (list || []).map((c) => ({ name: c.name, description: c.description, argumentHint: c.argumentHint }));
}

/**
 * Expand a user's «/command args» into the command's prompt, for engines that have no concept of
 * repo commands (anything but Claude). Claude keeps its native handling: its own session runs
 * commands, and the repo list only fills the menu.
 * Returns null when the text is not a repo command of this dir (the engine gets it as typed).
 */
export function expandSlash(text, dir) {
  return dir ? expandCommand(text, repoCommands(dir), "از ریپوی این گفتگو") : null; // i18n-ignore: prompt for the model
}

/** An extension's commands ([{name: "<id>:<cmd>", file} | {name, content, description, argumentHint}]) as commands. */
export function extensionCommands(list) {
  const one = (c) => {
    if (c.file) {
      const cmd = readCommandFile(c.file);
      return cmd && { ...cmd, name: c.name };
    }
    if (!c.content) return null;
    return { name: c.name, description: String(c.description || "").slice(0, 200), argumentHint: String(c.argumentHint || ""), body: String(c.content).slice(0, MAX_BODY_CHARS) };
  };
  return (list || []).map(one).filter(Boolean);
}

/**
 * An extension's «/id:command args» → its prompt, on every engine: no engine knows these commands by
 * itself (Claude Code's own session does not load Griffin's extensions). null when it is not one.
 */
export function expandExtensionSlash(text, list) {
  return expandCommand(text, extensionCommands(list), "از یک افزونه"); // i18n-ignore: prompt for the model
}

function expandCommand(text, commands, from) {
  const m = /^\s*\/([a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)?)\s*([\s\S]*)$/.exec(String(text || ""));
  if (!m) return null;
  const cmd = commands.find((c) => c.name === m[1].toLowerCase());
  if (!cmd) return null;
  const args = (m[2] || "").trim();
  let body = cmd.body;
  if (args) {
    const parts = args.split(/\s+/).filter(Boolean);
    body = body.replace(/\$ARGUMENTS\b/g, args);
    parts.slice(0, 9).forEach((p, i) => {
      body = body.replace(new RegExp(`\\$${i + 1}\\b`, "g"), p);
    });
    if (!/\$ARGUMENTS|\$[1-9]/.test(cmd.body)) body = `${body}\n\n${args}`; // no placeholder: append
  }
  return `[دستور /${cmd.name} ${from} — به‌جای پیام شما اجرا می‌شود]\n\n${body}`; // i18n-ignore: prompt for the model
}
