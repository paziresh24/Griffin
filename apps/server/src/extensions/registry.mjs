import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";

// Extensions (docs/plugins.md): a Claude Code plugin folder, read natively, plus an optional griffin/
// part. This file only reads and keeps them; nothing in an extension runs here. Skills and commands
// are text the engines read (skills.mjs, slash-commands.mjs), so they work on every engine. MCP
// servers run through the broker (extensions/mcp.mjs: http from it, stdio in a sandbox box), never
// in-process; agents and hooks are listed as "later" until that part lands.
//
//   <data>/extensions/installed/<id>/   one folder per installed extension (a checkout at a pinned sha,
//                                       or a copy of a local folder in developer mode)
//   <data>/extensions/state.json        { <id>: { enabled, source: {url, sha} | {path, dev: true}, at } }

export const EXT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CONFIG_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_ITEMS = 200;
// Parts of a Claude Code plugin Griffin reads, runs later, or does not take at all (shown on its page).
export const READ_PARTS = ["skills", "commands"];
const LATER_PARTS = ["agents", "hooks"];
const UNSUPPORTED_KEYS = ["lspServers", "outputStyles", "themes", "monitors", "channels", "workflows"];

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`${path.basename(file)}: ${error.message}`);
  }
};
const dirsIn = (root) => {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && NAME.test(d.name)).map((d) => d.name).sort().slice(0, MAX_ITEMS);
  } catch {
    return [];
  }
};
const mdIn = (root) => {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((f) => f.isFile() && /\.md$/i.test(f.name)).map((f) => f.name).sort().slice(0, MAX_ITEMS);
  } catch {
    return [];
  }
};
// A manifest path ("./x") must stay inside the extension folder.
function inside(dir, rel) {
  const target = path.resolve(dir, String(rel || ""));
  return target === dir || target.startsWith(dir + path.sep) ? target : null;
}
const asList = (value) => (Array.isArray(value) ? value : value ? [value] : []);

/** "1.2.3" → [1,2,3]; anything else → null. */
const semver = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v || "").trim());
  return m ? m.slice(1).map(Number) : null;
};
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
/** Whether this core runs an extension that asks for `range` (">=x.y.z" or "x.y.z"; empty = any). */
export function compatible(range, version) {
  const want = String(range || "").trim();
  if (!want) return true;
  const have = semver(version);
  const need = semver(want.replace(/^>=\s*/, ""));
  if (!have || !need) return false;
  return want.startsWith(">=") ? cmp(have, need) >= 0 : cmp(have, need) === 0;
}

/**
 * Read one extension folder. Throws Error{code:"invalid"} with a message fit to show.
 * @returns {{id, name, version, description, author, engines, skills:[{name, dir}], commands:[{name, file}],
 *           later:string[], unsupported:string[]}}
 */
export function parseExtension(dir, folder = path.basename(dir)) {
  const fail = (message) => Object.assign(new Error(`extension ${folder}: ${message}`), { code: "invalid" });
  let manifest;
  let griffin;
  try {
    manifest = readJson(path.join(dir, ".claude-plugin", "plugin.json")) || {};
    griffin = readJson(path.join(dir, "griffin", "extension.json")) || {};
  } catch (error) {
    throw fail(error.message);
  }
  const id = String(manifest.name || folder).trim();
  if (!EXT_ID.test(id)) throw fail(`name «${id}» is not a-z, 0-9 and dashes`);

  const skillRoots = [path.join(dir, "skills"), ...asList(manifest.skills).map((p) => inside(dir, p))].filter(Boolean);
  const skills = [];
  for (const root of skillRoots) {
    for (const name of dirsIn(root)) {
      if (fs.existsSync(path.join(root, name, "SKILL.md")) && !skills.some((s) => s.name === name)) skills.push({ name, dir: path.join(root, name) });
    }
  }
  // commands: a list of paths replaces the default folder (Claude Code's rule); each path a .md or a folder of them.
  const commandPaths = manifest.commands && typeof manifest.commands !== "object" ? asList(manifest.commands) : Array.isArray(manifest.commands) ? manifest.commands : null;
  const commandFiles = [];
  for (const p of commandPaths ? commandPaths.map((x) => inside(dir, x)).filter(Boolean) : [path.join(dir, "commands")]) {
    if (/\.md$/i.test(p) && fs.existsSync(p)) commandFiles.push(p);
    else for (const f of mdIn(p)) commandFiles.push(path.join(p, f));
  }
  const commands = commandFiles.map((file) => ({ name: path.basename(file).replace(/\.md$/i, "").toLowerCase(), file }));
  // The manifest's object form: { "<name>": { source: "./x.md" } | { content: "…", description } }.
  if (manifest.commands && typeof manifest.commands === "object" && !Array.isArray(manifest.commands)) {
    for (const [name, spec] of Object.entries(manifest.commands).slice(0, MAX_ITEMS)) {
      const file = spec?.source ? inside(dir, spec.source) : null;
      if (file) commands.push({ name: name.toLowerCase(), file });
      else if (typeof spec?.content === "string") commands.push({ name: name.toLowerCase(), content: spec.content, description: String(spec.description || ""), argumentHint: String(spec.argumentHint || "") });
    }
  }
  const okCommands = commands.filter((c) => /^[a-z0-9_-]+$/.test(c.name));

  const later = [];
  if (mdIn(path.join(dir, "agents")).length || manifest.agents) later.push("agents");
  if (manifest.hooks || fs.existsSync(path.join(dir, "hooks", "hooks.json"))) later.push("hooks");
  const unsupported = UNSUPPORTED_KEYS.filter((k) => manifest[k] || (k === "lspServers" && fs.existsSync(path.join(dir, ".lsp.json"))));

  // What it asks of the install, for the install dialog: its settings and keys (Claude Code's userConfig),
  // the permissions its griffin/ part declares, and the servers it would connect to (a duplicate of a
  // service this install already has is shown there).
  const userConfig = Object.entries(manifest.userConfig && typeof manifest.userConfig === "object" ? manifest.userConfig : {})
    .filter(([key]) => CONFIG_KEY.test(key))
    .slice(0, 50)
    .map(([key, c]) => ({
      key,
      title: String(c?.title || key).slice(0, 80),
      description: String(c?.description || "").replace(/\s+/g, " ").trim().slice(0, 300),
      type: ["string", "number", "boolean", "directory", "file"].includes(c?.type) ? c.type : "string",
      sensitive: c?.sensitive === true,
      required: c?.required === true,
      ...(c?.default !== undefined && c?.sensitive !== true ? { default: String(c.default).slice(0, 200) } : {}),
    }));
  const p = griffin.permissions && typeof griffin.permissions === "object" ? griffin.permissions : {};
  const strings = (v, max) => asList(v).map((x) => String(x).slice(0, 120)).filter(Boolean).slice(0, max);
  const permissions = { tools: strings(p.tools, 50), hosts: strings(p.hosts, 50), pages: strings(p.pages, 20), ai: p.ai === true, jobs: p.jobs === true };
  const mcpServers = readServers(dir, manifest);
  const connects = mcpServers.map((c) => ({ name: c.name, ...(c.url ? { url: c.url.slice(0, 200) } : { command: c.command.split(/[\\/]/).pop().slice(0, 64) }) }));
  // A Claude Code plugin names its keys as ${NAME} in .mcp.json (from the user's shell there): each one
  // not declared in userConfig becomes a secret setting of its own, asked for on its card.
  for (const key of new Set(JSON.stringify(mcpServers).match(/\$\{[A-Za-z_][A-Za-z0-9_]*(?=[:}])/g)?.map((m) => m.slice(2)) || [])) {
    if (key.startsWith("CLAUDE_PLUGIN_") || userConfig.some((c) => c.key === key) || !CONFIG_KEY.test(key)) continue;
    userConfig.push({ key, title: key, description: "", type: "string", sensitive: true, required: true, implied: true });
  }

  return {
    id,
    name: String(manifest.displayName || manifest.name || id).slice(0, 80),
    version: String(manifest.version || "").slice(0, 40),
    description: String(manifest.description || "").replace(/\s+/g, " ").trim().slice(0, 400),
    author: String(manifest.author?.name || "").slice(0, 80),
    engines: { griffin: String(griffin.engines?.griffin || "").trim() },
    skills,
    commands: okCommands,
    later: later.filter((p) => LATER_PARTS.includes(p)),
    unsupported,
    userConfig,
    permissions,
    connects,
    mcpServers,
  };
}

// Its MCP servers: plugin.json `mcpServers` (an object, or a path or paths to JSON files) or .mcp.json,
// either a { "<name>": {…} } map or one wrapped in { mcpServers: … }. Only the fields a server needs.
function readServers(dir, manifest) {
  const maps = [];
  const fromFile = (rel) => {
    const file = inside(dir, rel);
    const j = file ? readJson(file) : null;
    if (j) maps.push(j.mcpServers && typeof j.mcpServers === "object" ? j.mcpServers : j);
  };
  try {
    const m = manifest.mcpServers;
    if (m && typeof m === "object" && !Array.isArray(m)) maps.push(m.mcpServers && typeof m.mcpServers === "object" ? m.mcpServers : m);
    else if (m) asList(m).forEach(fromFile);
    else fromFile(".mcp.json");
  } catch {
    return [];
  }
  const strMap = (v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).slice(0, 50).map(([k, x]) => [k, String(x ?? "")])) : {});
  const out = [];
  for (const map of maps) {
    for (const [name, c] of Object.entries(map || {})) {
      if (!NAME.test(name) || !c || typeof c !== "object" || out.some((s) => s.name === name) || out.length >= 20) continue;
      const type = c.type === "http" || c.type === "sse" ? c.type : c.url && !c.command ? "http" : "stdio";
      if (type === "stdio" && !c.command) continue;
      out.push(type === "stdio"
        ? { name, type, command: String(c.command), args: asList(c.args).map(String).slice(0, 50), env: strMap(c.env) }
        : { name, type, url: String(c.url || ""), headers: strMap(c.headers) });
    }
  }
  return out;
}

/**
 * The bytes of an extension at one commit, into an empty folder (no .git left). The store reads
 * submissions the same way an install does. Only an https address and a full commit id.
 */
const execFileAsync = promisify(execFile);
// Async, never execFileSync: a big repo took over a minute and froze the whole process meanwhile —
// the store's pod stopped answering its health probe and was restarted mid-submission (2026-12-30).
// With a subdir only that folder's files are downloaded (blob-less partial fetch + sparse checkout).
export async function fetchExtension({ url, sha, into, subdir = "", git = "git" }) {
  if (!/^https:\/\/[^\s]+$/.test(String(url || ""))) throw Object.assign(new Error("url must be an https git address"), { code: "invalid" });
  if (!SHA.test(String(sha || ""))) throw Object.assign(new Error("sha must be a full 40-character commit id"), { code: "invalid" });
  const run = (args) => execFileAsync(git, args, { cwd: into, timeout: 120_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  const folder = String(subdir || "").replace(/^\.\//, "").replace(/\/+$/, "");
  await run(["init", "-q"]);
  try {
    await run(["fetch", "-q", "--depth", "1", "--filter=blob:none", url, sha]);
    if (folder) await run(["sparse-checkout", "set", "--no-cone", `/${folder}/`]);
  } catch {
    // A server without partial clone: the whole commit, as before.
    await run(["fetch", "-q", "--depth", "1", url, sha]);
  }
  await run(["checkout", "-q", "FETCH_HEAD"]);
  fs.rmSync(path.join(into, ".git"), { recursive: true, force: true });
}

/** A folder inside `dir` named by a relative path, or null when it would leave `dir`. */
export const insideDir = (dir, rel) => inside(dir, String(rel || "").replace(/^\.\//, ""));

/**
 * The installed extensions of one install, plus the built-in parts listed as extensions (modules,
 * bundled skills: their files stay where they are; this only shows them in the same list).
 * @param version this core's version, checked against an extension's engines.griffin
 * @param builtins () => [{id, name, description, builtin: true, ...}]
 */
export function createExtensions({ dataDir, version, builtins = () => [], git = "git" }) {
  const root = path.join(dataDir, "extensions");
  const installedDir = path.join(root, "installed");
  const stateFile = path.join(root, "state.json");
  const readState = () => readJson(stateFile) || {};
  const writeState = (state) => {
    fs.mkdirSync(root, { recursive: true });
    const tmp = `${stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, stateFile);
  };

  function installed() {
    const state = readState();
    return dirsIn(installedDir).map((folder) => {
      const dir = path.join(installedDir, folder);
      const s = state[folder] || {};
      try {
        const ext = parseExtension(dir, folder);
        const fits = compatible(ext.engines.griffin, version);
        return { ...ext, dir, source: s.source || null, enabled: fits && s.enabled !== false, compatible: fits, installedAt: s.at || null, config: s.config || {} };
      } catch (error) {
        return { id: folder, name: folder, dir, error: error.message, enabled: false, compatible: false, source: s.source || null };
      }
    });
  }
  const enabled = () => installed().filter((e) => e.enabled);

  // The bytes come in at a pinned commit, never a moving branch (docs/plugins.md).
  const fetchGit = (url, sha, into, subdir) => fetchExtension({ url, sha, into, subdir, git });

  /**
   * Install from {url, sha} (a git checkout at that commit) or {path} (developer mode: a copy of a
   * folder on this server). An installed id is replaced only with replace: true.
   */
  async function install({ url, sha, subdir = "", path: from, replace = false, origin = null } = {}) {
    fs.mkdirSync(installedDir, { recursive: true });
    const staging = fs.mkdtempSync(path.join(root, ".staging-"));
    try {
      if (from) {
        const src = path.resolve(String(from));
        if (!fs.statSync(src).isDirectory()) throw Object.assign(new Error("path is not a folder"), { code: "invalid" });
        fs.cpSync(src, staging, { recursive: true, filter: (p) => path.basename(p) !== ".git" });
      } else await fetchGit(url, sha, staging, subdir);
      // A plugin in a folder of a repo (a marketplace's git-subdir or "./plugins/x" entry).
      const top = subdir ? inside(staging, String(subdir).replace(/^\.\//, "")) : staging;
      if (!top || !fs.existsSync(top) || !fs.statSync(top).isDirectory()) throw Object.assign(new Error(`no folder «${subdir}» in that commit`), { code: "invalid" });
      const ext = parseExtension(top, path.basename(subdir ? top : String(from || url || "")).replace(/\.git$/, ""));
      if (!compatible(ext.engines.griffin, version)) throw Object.assign(new Error(`needs Griffin ${ext.engines.griffin}; this one is ${version}`), { code: "invalid" });
      const target = path.join(installedDir, ext.id);
      if (fs.existsSync(target)) {
        if (!replace) throw Object.assign(new Error(`«${ext.id}» is already installed`), { code: "exists" });
        fs.rmSync(target, { recursive: true, force: true });
      }
      fs.renameSync(top, target);
      const state = readState();
      state[ext.id] = { enabled: state[ext.id]?.enabled ?? true, source: from ? { path: String(from), dev: true } : { url, sha, ...(subdir ? { subdir: String(subdir) } : {}), ...(origin ? { origin } : {}) }, at: new Date().toISOString() };
      writeState(state);
      return installed().find((e) => e.id === ext.id);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  function setEnabled(id, on) {
    if (!installed().some((e) => e.id === id)) return null;
    const state = readState();
    state[id] = { ...(state[id] || {}), enabled: Boolean(on) };
    writeState(state);
    return installed().find((e) => e.id === id);
  }

  /** Its non-secret settings (userConfig entries that are not sensitive); a secret one never lands here. */
  function setConfig(id, values = {}) {
    const ext = installed().find((e) => e.id === id);
    if (!ext || ext.error) return null;
    const plain = new Map((ext.userConfig || []).filter((c) => !c.sensitive).map((c) => [c.key, c]));
    const state = readState();
    const config = { ...(state[id]?.config || {}) };
    for (const [key, value] of Object.entries(values || {})) {
      if (!plain.has(key)) throw Object.assign(new Error(`«${key}» is not a setting of ${id}`), { code: "invalid" });
      if (value === null || value === "") delete config[key];
      else config[key] = String(value).slice(0, 2000);
    }
    state[id] = { ...(state[id] || {}), config };
    writeState(state);
    return installed().find((e) => e.id === id);
  }

  function remove(id) {
    if (!EXT_ID.test(String(id || "")) || !fs.existsSync(path.join(installedDir, id))) return false;
    fs.rmSync(path.join(installedDir, id), { recursive: true, force: true });
    const state = readState();
    delete state[id];
    writeState(state);
    return true;
  }

  return {
    installed,
    enabled,
    list: () => [...builtins().map((b) => ({ ...b, builtin: true, enabled: b.enabled !== false, compatible: true })), ...installed()],
    install,
    setEnabled,
    setConfig,
    remove,
    /**
     * Skill folders of the enabled extensions, for skills.mjs (named <id>:<skill>), with the variables
     * Claude Code fills in a skill's text: ${CLAUDE_PLUGIN_ROOT}, ${CLAUDE_PLUGIN_DATA} and each
     * non-secret ${user_config.KEY} (a secret one stays a placeholder: its value never reaches a model).
     */
    skillRoots: () => enabled().flatMap((e) => {
      const vars = { CLAUDE_PLUGIN_ROOT: e.dir, CLAUDE_PLUGIN_DATA: path.join(root, "data", e.id) };
      for (const c of e.userConfig || []) if (!c.sensitive) vars[`user_config.${c.key}`] = e.config?.[c.key] ?? c.default ?? "";
      return e.skills.map((s) => ({ name: `${e.id}:${s.name}`, dir: s.dir, vars }));
    }),
    /** Command files of the enabled extensions, for slash-commands.mjs (named <id>:<command>). */
    commandFiles: () => enabled().flatMap((e) => e.commands.map((c) => ({ ...c, name: `${e.id}:${c.name}` }))),
  };
}
