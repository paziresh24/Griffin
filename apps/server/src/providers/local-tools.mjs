import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileGuard } from "./file-scope.mjs";
import { tr } from "../i18n.mjs";
import { gitIdentityRefusal } from "./git-identity-guard.mjs";
import { planModeRefusal } from "./plan-mode-guard.mjs";
import { secretWriteRefusal } from "./secret-write-guard.mjs";
import { instructionGuardOptions, stateGuard } from "./state-guard.mjs";
import { engineEnv } from "./isolation.mjs";

// The app's own environment carries engine keys, bot tokens and broker/infisical credentials. A
// non-Claude engine's Bash gets only the machine's part of it (audit 2026-12, Medium: process.env
// leak): the allowlist every engine process shares (isolation.mjs engineEnv).
export const shellEnv = (env = process.env) => engineEnv(env);

function gitAuthorEnv(author) {
  if (!author?.name || !author?.email) return {};
  return {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
}

function permissionQuestion(name, input = {}) {
  const what = typeof input.description === "string" ? input.description.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  const target = typeof input.file_path === "string" ? path.basename(input.file_path) : typeof input.command === "string" ? input.command.replace(/\s+/g, " ").trim().slice(0, 140) : "";
  if (name === "Bash") return tr("اجازه می‌دهید این دستور اجرا شود؟ {command}", { command: what || target || tr("دستور شل") });
  if (name === "Write" || name === "Edit") return tr("اجازه می‌دهید فایل {file} تغییر داده شود؟", { file: target || tr("مورد نظر") });
  return tr("اجازه می‌دهید ابزار {tool} اجرا شود؟", { tool: name });
}

function permissionDetail(name, input = {}) {
  if (name === "Bash") {
    const desc = typeof input.description === "string" ? input.description.trim() : "";
    const cmd = typeof input.command === "string" ? input.command : "";
    return [desc, cmd].filter(Boolean).join("\n\n").slice(0, 3500) || null;
  }
  const file = typeof input.file_path === "string" ? input.file_path : "";
  const preview = typeof input.new_string === "string" ? input.new_string : typeof input.content === "string" ? input.content : "";
  return [file, preview].filter(Boolean).join("\n\n").slice(0, 3500) || null;
}

const MAX_BASH_OUTPUT = 32_000;
const DEFAULT_BASH_TIMEOUT = 120_000;
const MAX_BASH_TIMEOUT = 600_000;
// The output redirect matters: a background job that keeps the pipes open holds the call until its timeout.
export const BASH_BACKGROUND_HINT = "narrow the command, or start it in the background (nohup … > /tmp/job.log 2>&1 &) and read the log in a later call.";

// Waiting in the foreground for CI, a deploy or a rollout (`sleep 120`, `until …; do sleep 30; done`) holds the
// whole chat: the person sees nothing for half an hour (a DeepSeek run slept 36 minutes in 24 calls while
// Griffin's own rules said not to, owner 2026-12-28). A short pause is fine; a long one or a wait loop is refused
// with the way to do it instead.
export const LONG_WAIT_SECONDS = 60;
const SLEEP_ARG = /\bsleep\s+((?:\d+(?:\.\d+)?[smhd]?\s*)+)/g;
const secondsOf = (arg) => arg.trim().split(/\s+/).reduce((sum, part) => {
  const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(part);
  return m ? sum + Number(m[1]) * ({ "": 1, s: 1, m: 60, h: 3600, d: 86400 })[m[2]] : sum;
}, 0);
export function longWait(command) {
  const text = String(command || "");
  const loop = /\b(?:while|until|for)\b[\s\S]*\bdo\b[\s\S]*\bsleep\b/.test(text) || /\bwatch\s+(?:-n\s*\d+\s+)?\S/.test(text);
  let total = 0;
  for (const m of text.matchAll(SLEEP_ARG)) total += secondsOf(m[1]);
  return loop || total >= LONG_WAIT_SECONDS ? { loop, seconds: Math.round(total) } : null;
}
export const LONG_WAIT_REFUSAL =
  "Not run: this waits in the foreground and holds the whole chat (the person sees nothing meanwhile). Do not sleep or poll for CI, a pipeline, a deploy or a rollout. Tell the person now what you did and where it stands, set the `later` tool (for example in: \"10m\", text: what to check then) and end your turn: it wakes this chat at that time. A pause under 60 seconds is fine; for a long job, start it in the background (nohup … > /tmp/job.log 2>&1 &) and read its log in a later call.";
const MAX_READ_LINES = 500;
const MAX_READ_CHARS = 40_000;
const MAX_GLOB_RESULTS = 200;
const MAX_GREP_RESULTS = 200;
const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;
const SKIP_DIRS = new Set([".git", "node_modules"]);

const ok = (text) => ({ content: [{ type: "text", text }] });
const err = (text) => ({ isError: true, content: [{ type: "text", text }] });

function resolveInputPath(cwd, raw) {
  const s = String(raw || "").trim();
  if (!s) return cwd;
  if (s === "~" || s.startsWith("~/")) return path.join(os.homedir(), s.slice(1));
  return path.isAbsolute(s) ? s : path.resolve(cwd, s);
}

function clipText(text, max = MAX_BASH_OUTPUT) {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return `${text.slice(0, head)}\n…[خروجی طولانی بریده شد: ${text.length - max} کاراکتر حذف شد]…\n${text.slice(-tail)}`; // i18n-ignore: tool result for the model
}

function expandBraces(pattern) {
  const m = /\{([^{}]+)\}/.exec(pattern);
  if (!m) return [pattern];
  const prefix = pattern.slice(0, m.index);
  const suffix = pattern.slice(m.index + m[0].length);
  const out = [];
  for (const part of m[1].split(",")) {
    for (const rest of expandBraces(prefix + part + suffix)) out.push(rest);
  }
  return out;
}

function globToRegex(pattern) {
  const alts = expandBraces(String(pattern || "*").replace(/\\/g, "/"));
  const parts = alts.map((alt) => {
    let p = alt.replace(/^\.\//, "");
    let rx = "^";
    for (let i = 0; i < p.length; i += 1) {
      const c = p[i];
      if (c === "*" && p[i + 1] === "*") {
        if (p[i + 2] === "/") {
          rx += "(?:.*/)?";
          i += 2;
        } else {
          rx += ".*";
          i += 1;
        }
      } else if (c === "*") {
        rx += "[^/]*";
      } else if (c === "?") {
        rx += "[^/]";
      } else if ("^$.|+()[]{}".includes(c)) {
        rx += `\\${c}`;
      } else {
        rx += c;
      }
    }
    return `${rx}$`;
  });
  return new RegExp(parts.join("|"));
}

async function walkFiles(root, { includeSkipped = false, maxFiles = 20_000 } = {}) {
  const files = [];
  const queue = [root];
  while (queue.length && files.length < maxFiles) {
    const dir = queue.shift();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!includeSkipped && SKIP_DIRS.has(entry.name)) continue;
        queue.push(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        files.push(path.join(dir, entry.name));
        if (files.length >= maxFiles) break;
      }
    }
  }
  return files;
}

function runShellCommand({ command, cwd, env, timeoutMs, signal }) {
  return new Promise((resolve) => {
    const shellBin = fs.existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
    const child = spawn(shellBin, ["-c", command], {
      cwd,
      env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    let totalBytes = 0;
    const capBytes = MAX_BASH_OUTPUT * 4;
    const pushChunk = (buf) => {
      if (totalBytes >= capBytes) return;
      const slice = totalBytes + buf.length > capBytes ? buf.subarray(0, capBytes - totalBytes) : buf;
      chunks.push(slice);
      totalBytes += slice.length;
    };
    child.stdout.on("data", pushChunk);
    child.stderr.on("data", pushChunk);

    let settled = false;
    let timedOut = false;
    let aborted = false;

    const killTree = () => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGTERM");
        else child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
      setTimeout(() => {
        try {
          if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }, 500).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);
    timer.unref();

    const onAbort = () => {
      aborted = true;
      killTree();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    const done = (code, errorMsg = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      const output = Buffer.concat(chunks).toString("utf8");
      resolve({ code, output, timedOut, aborted, errorMsg });
    };

    child.on("error", (e) => done(1, e?.message || String(e)));
    child.on("close", (code) => done(code ?? 1));
  });
}

/**
 * Local file and shell tools (`Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`) for non-Claude
 * engines so they match Claude Code's capabilities while keeping every safety guard and mode gate.
 */
export function createLocalTools({
  cwd = process.cwd(),
  fileAccess = null,
  stateGuard: stateGuardOpts = null,
  readGuard: readGuardOpts = null,
  instructionPaths = null,
  gitAuthor = null,
  mode = "agent",
  approve = null,
  readOnly = false,
} = {}) {
  const workCwd = fs.existsSync(cwd) ? cwd : process.cwd();
  // The guards expand $VARS as the Bash below will (shellEnv).
  const baseEnv = { ...shellEnv(process.env), ...gitAuthorEnv(gitAuthor) };

  const fGuard = fileAccess && !fileAccess.unrestricted ? fileGuard({ cwd: workCwd, ...fileAccess }) : null;
  const sGuard = stateGuardOpts?.protect?.length ? stateGuard({ ...stateGuardOpts, cwd: workCwd, env: baseEnv }) : null;
  const rGuard = readGuardOpts?.protect?.length ? stateGuard({ ...readGuardOpts, cwd: workCwd, env: baseEnv }) : null;
  const iGuard = instructionPaths?.length ? stateGuard({ ...instructionGuardOptions(instructionPaths), cwd: workCwd, env: baseEnv }) : null;
  const pathGuards = [sGuard, rGuard, iGuard].filter(Boolean);

  async function guardCall(name, input, ctx) {
    const liveMode = ctx?.mode || mode || "agent";
    if (liveMode === "plan") {
      const refused = planModeRefusal(name, input);
      if (refused) return refused;
    }
    const gitRefusal = gitIdentityRefusal(name, input);
    if (gitRefusal) return gitRefusal;
    const secretRefusal = secretWriteRefusal(name, input);
    if (secretRefusal) return secretRefusal;
    if (fGuard) {
      const fileRefusal = fGuard(name, input);
      if (fileRefusal) return fileRefusal;
    }
    for (const guardFn of pathGuards) {
      const out = guardFn(name, input);
      if (typeof out === "string" && out) return out;
      const reason = out?.hookSpecificOutput?.permissionDecisionReason;
      if (out?.hookSpecificOutput?.permissionDecision === "deny" && reason) return reason;
    }
    const needsAsk =
      (liveMode === "ask" && (name === "Bash" || name === "Write" || name === "Edit")) ||
      (liveMode === "edits" && name === "Bash");
    if (needsAsk) {
      if (typeof approve !== "function") return "This needs the owner's own approval and cannot run from here.";
      const yes = await approve(permissionQuestion(name, input), { detail: permissionDetail(name, input) }).catch(() => "unanswered");
      if (yes === "unanswered") {
        return "The owner's approval card closed without an answer (restart or cancel); he did NOT refuse. Ask again if the step is still needed, and never tell him he rejected it.";
      }
      if (yes !== true) return "The owner did not allow this step. Do not retry it; say what you would need.";
    }
    return null;
  }

  const tools = {
    Read: {
      description: "Read a file from the local workspace or host filesystem with line numbers.",
      inputSchema: {
        type: "object",
        properties: {
          file_path: { type: "string", description: "Path to the file to read (absolute or relative to cwd)" },
          offset: { type: "integer", description: "1-based line number to start from" },
          limit: { type: "integer", description: "Maximum number of lines to read (default 500)" },
        },
        required: ["file_path"],
      },
      async execute(args, ctx) {
        const denied = await guardCall("Read", args, ctx);
        if (denied) return err(denied);
        const target = resolveInputPath(workCwd, args?.file_path);
        try {
          const stat = await fsp.stat(target);
          if (stat.isDirectory()) return err(`EISDIR: ${target} is a directory; use Glob or Bash ls.`);
          const buf = await fsp.readFile(target);
          if (buf.subarray(0, 8192).includes(0)) return err(`Binary file (${buf.length} bytes): ${target}`);
          const lines = buf.toString("utf8").split("\n");
          const start = Math.max(1, Number(args?.offset) || 1);
          const count = Math.min(Math.max(1, Number(args?.limit) || MAX_READ_LINES), 2000);
          const slice = lines.slice(start - 1, start - 1 + count);
          let body = slice.map((line, i) => `${String(start + i).padStart(6, " ")}\t${line}`).join("\n");
          if (body.length > MAX_READ_CHARS) body = `${body.slice(0, MAX_READ_CHARS)}\n…[خروجی در ${MAX_READ_CHARS} کاراکتر بریده شد]`; // i18n-ignore: tool result for the model
          const end = start - 1 + slice.length;
          const tail = end < lines.length ? `\n…[${lines.length - end} خط باقی مانده؛ از offset=${end + 1} ادامه بده]` : ""; // i18n-ignore: tool result for the model
          return ok(`${body}${tail}`);
        } catch (e) {
          return err(e?.message || String(e));
        }
      },
    },
    Glob: {
      description: "Find files matching a glob pattern (e.g. '**/*.mjs') sorted newest first.",
      inputSchema: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Glob pattern to match against relative paths" },
          path: { type: "string", description: "Directory to search in (default: current working directory)" },
        },
        required: ["pattern"],
      },
      async execute(args, ctx) {
        const denied = await guardCall("Glob", args, ctx);
        if (denied) return err(denied);
        const base = resolveInputPath(workCwd, args?.path);
        const pattern = String(args?.pattern || "*");
        const includeSkipped = pattern.includes(".git") || pattern.includes("node_modules");
        const rx = globToRegex(pattern);
        try {
          const stat = await fsp.stat(base);
          if (!stat.isDirectory()) return err(`Not a directory: ${base}`);
          const all = await walkFiles(base, { includeSkipped });
          const matched = [];
          for (const abs of all) {
            const rel = path.relative(base, abs).replace(/\\/g, "/");
            if (rx.test(rel) || (!pattern.includes("/") && rx.test(path.basename(rel)))) {
              let mtimeMs = 0;
              try {
                mtimeMs = (await fsp.stat(abs)).mtimeMs;
              } catch {
                /* ignore */
              }
              matched.push({ abs, mtimeMs });
            }
          }
          matched.sort((a, b) => b.mtimeMs - a.mtimeMs);
          const list = matched.slice(0, MAX_GLOB_RESULTS).map((x) => x.abs);
          const note = matched.length > MAX_GLOB_RESULTS ? `\n…[${matched.length - MAX_GLOB_RESULTS} فایل دیگر]` : ""; // i18n-ignore: tool result for the model
          return ok(list.length ? `${list.join("\n")}${note}` : "No files matched.");
        } catch (e) {
          return err(e?.message || String(e));
        }
      },
    },
    Grep: {
      description: "Search file contents using a regular expression pattern.",
      inputSchema: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Regular expression to search for" },
          path: { type: "string", description: "File or directory to search in (default: cwd)" },
          glob: { type: "string", description: "Optional glob filter for filenames (e.g. '*.js')" },
          output_mode: { type: "string", enum: ["files_with_matches", "content", "count"] },
          "-i": { type: "boolean", description: "Case-insensitive search" },
          "-n": { type: "boolean", description: "Include line numbers (default true)" },
          "-C": { type: "integer", description: "Context lines around each match" },
          head_limit: { type: "integer", description: "Maximum number of lines/entries to return" },
        },
        required: ["pattern"],
      },
      async execute(args, ctx) {
        const denied = await guardCall("Grep", args, ctx);
        if (denied) return err(denied);
        const target = resolveInputPath(workCwd, args?.path);
        const modeOut = args?.output_mode || "files_with_matches";
        const flags = args?.["-i"] ? "i" : "";
        let rx;
        try {
          rx = new RegExp(String(args?.pattern || ""), flags);
        } catch (e) {
          return err(`Invalid regex: ${e?.message || String(e)}`);
        }
        const globRx = args?.glob ? globToRegex(String(args.glob)) : null;
        const limit = Math.min(Math.max(1, Number(args?.head_limit) || MAX_GREP_RESULTS), 1000);
        const context = Math.min(Math.max(0, Number(args?.["-C"]) || 0), 10);
        const showLineNums = args?.["-n"] !== false;

        try {
          const stat = await fsp.stat(target);
          const files = stat.isDirectory() ? await walkFiles(target) : [target];
          const out = [];
          for (const file of files) {
            if (out.length >= limit) break;
            if (globRx) {
              const rel = stat.isDirectory() ? path.relative(target, file).replace(/\\/g, "/") : path.basename(file);
              if (!globRx.test(rel) && !globRx.test(path.basename(file))) continue;
            }
            let fstat;
            try {
              fstat = await fsp.stat(file);
              if (fstat.size > MAX_GREP_FILE_BYTES) continue;
            } catch {
              continue;
            }
            let buf;
            try {
              buf = await fsp.readFile(file);
            } catch {
              continue;
            }
            if (buf.subarray(0, 8192).includes(0)) continue;
            const lines = buf.toString("utf8").split("\n");
            let count = 0;
            const pickedLines = new Set();
            for (let i = 0; i < lines.length; i += 1) {
              if (rx.test(lines[i])) {
                count += 1;
                if (modeOut === "files_with_matches") {
                  out.push(file);
                  break;
                }
                if (modeOut === "content") {
                  for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j += 1) {
                    pickedLines.add(j);
                  }
                }
              }
            }
            if (modeOut === "count" && count > 0) out.push(`${file}:${count}`);
            else if (modeOut === "content" && pickedLines.size > 0) {
              const sorted = [...pickedLines].sort((a, b) => a - b);
              for (const idx of sorted) {
                if (out.length >= limit) break;
                out.push(showLineNums ? `${file}:${idx + 1}:${lines[idx]}` : `${file}:${lines[idx]}`);
              }
            }
          }
          const text = out.join("\n");
          return ok(text ? clipText(text, MAX_READ_CHARS) : "No matches found.");
        } catch (e) {
          return err(e?.message || String(e));
        }
      },
    },
  };

  if (readOnly) return tools;

  tools.Write = {
    description: "Write or overwrite a file in the workspace or host filesystem.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Path to write (absolute or relative to cwd)" },
        content: { type: "string", description: "Full file content to write" },
      },
      required: ["file_path", "content"],
    },
    async execute(args, ctx) {
      const denied = await guardCall("Write", args, ctx);
      if (denied) return err(denied);
      const target = resolveInputPath(workCwd, args?.file_path);
      const content = String(args?.content ?? "");
      try {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.writeFile(target, content, "utf8");
        return ok(`Wrote ${Buffer.byteLength(content, "utf8")} bytes to ${target}`);
      } catch (e) {
        return err(e?.message || String(e));
      }
    },
  };

  tools.Edit = {
    description: "Replace exact text inside a file.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Path to the file to edit" },
        old_string: { type: "string", description: "Exact text to replace" },
        new_string: { type: "string", description: "Replacement text" },
        replace_all: { type: "boolean", description: "Replace all occurrences instead of requiring a unique match" },
      },
      required: ["file_path", "old_string", "new_string"],
    },
    async execute(args, ctx) {
      const denied = await guardCall("Edit", args, ctx);
      if (denied) return err(denied);
      const target = resolveInputPath(workCwd, args?.file_path);
      const oldStr = String(args?.old_string ?? "");
      const newStr = String(args?.new_string ?? "");
      if (!oldStr) return err("old_string must not be empty.");
      if (oldStr === newStr) return err("new_string must differ from old_string.");
      try {
        const current = await fsp.readFile(target, "utf8");
        const parts = current.split(oldStr);
        const matches = parts.length - 1;
        if (matches === 0) return err(`old_string not found in ${target}`);
        if (matches > 1 && !args?.replace_all) {
          return err(`old_string matched ${matches} times in ${target}; set replace_all: true or include more surrounding lines.`);
        }
        const updated = args?.replace_all ? parts.join(newStr) : current.replace(oldStr, newStr);
        await fsp.writeFile(target, updated, "utf8");
        return ok(`Edited ${target} (${args?.replace_all ? matches : 1} replacement${matches > 1 && args?.replace_all ? "s" : ""}).`);
      } catch (e) {
        return err(e?.message || String(e));
      }
    },
  };

  tools.Bash = {
    description: "Execute a shell command in the working directory with full workspace/runtime access.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command to run" },
        description: { type: "string", description: "Short description of what the command does" },
        timeout: { type: "integer", description: "Timeout in milliseconds (default 120000, max 600000)" },
      },
      required: ["command"],
    },
    async execute(args, ctx) {
      const denied = await guardCall("Bash", args, ctx);
      if (denied) return err(denied);
      const command = String(args?.command || "").trim();
      if (!command) return err("command is required.");
      if (longWait(command)) return err(LONG_WAIT_REFUSAL);
      const timeoutMs = Math.min(Math.max(Number(args?.timeout) || DEFAULT_BASH_TIMEOUT, 1_000), MAX_BASH_TIMEOUT);
      const res = await runShellCommand({
        command,
        cwd: workCwd,
        env: { ...shellEnv(process.env), ...gitAuthorEnv(gitAuthor) },
        timeoutMs,
        signal: ctx?.signal,
      });
      const clipped = clipText(res.output || "");
      if (res.aborted) return err(`Command aborted.\n${clipped}`.trim());
      if (res.timedOut) return err(`Command timed out after ${timeoutMs}ms: ${BASH_BACKGROUND_HINT}\n${clipped}`.trim());
      if (res.errorMsg) return err(`${res.errorMsg}\n${clipped}`.trim());
      if (res.code !== 0) return err(`Exit code ${res.code}${clipped ? `\n${clipped}` : ""}`);
      return ok(clipped || "(no output)");
    },
  };

  return tools;
}
