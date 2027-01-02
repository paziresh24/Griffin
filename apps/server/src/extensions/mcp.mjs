import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { formatCallResult, mcpToolName } from "../mcp-client-tools.mjs";

// The enabled extensions' MCP servers as Griffin tools, on every engine (docs/plugins.md). Nothing runs
// here: the broker calls each server (http from itself, stdio in a sandbox box under the extension's own
// user) and fills in the keys from its vault, so a key never reaches this process, a model or a log.
// Here: the non-secret settings are filled in, tool lists are cached, and a stdio server's files are
// sent to the box once per version (the broker answers need_files until they are there).

const run = promisify(execFile);
const LIST_TTL_MS = 5 * 60_000;
const FAIL_TTL_MS = 30_000;
const VAR = /\$\{(?:user_config\.)?([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}/g;

/** Fills each non-secret ${user_config.KEY} / ${KEY}; keys and CLAUDE_PLUGIN_* stay for the broker. */
export function fillPlain(value, plain) {
  if (typeof value === "string") return value.replace(VAR, (m, key) => (key in plain ? plain[key] : m));
  if (Array.isArray(value)) return value.map((v) => fillPlain(v, plain));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillPlain(v, plain)]));
  return value;
}

/** Content hash of a folder (paths, modes, bytes), the version a box keeps its copy under. */
export function dirHash(dir) {
  const h = createHash("sha256");
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        h.update(`${path.relative(dir, p)}\0${fs.statSync(p).mode & 0o111 ? "x" : "-"}\0`);
        h.update(fs.readFileSync(p));
      }
    }
  };
  walk(dir);
  return h.digest("hex").slice(0, 24);
}

/** A tool an MCP server marks read-only (annotations.readOnlyHint) is «read»; any other one is «write». */
export const toolRisk = (t) => (t?.annotations?.readOnlyHint === true ? "read" : "write");

export function createExtensionMcp({ extensions, broker, log = console }) {
  const lists = new Map(); // `${id}/${server}` -> { key, at, tools|error }
  const hashes = new Map(); // dir -> { stamp, hash }

  const hashOf = (dir) => {
    const stamp = fs.statSync(dir).mtimeMs;
    const hit = hashes.get(dir);
    if (hit && hit.stamp === stamp) return hit.hash;
    const hash = dirHash(dir);
    hashes.set(dir, { stamp, hash });
    return hash;
  };

  const plainOf = (ext) => {
    const plain = {};
    for (const c of ext.userConfig || []) if (!c.sensitive) plain[c.key] = ext.config?.[c.key] ?? c.default ?? "";
    return plain;
  };

  // One broker call; a 409 need_files sends the extension's files (gzip tar) and asks again.
  async function call(ext, server, body) {
    const req = { ext: ext.id, hash: server.type === "stdio" ? hashOf(ext.dir) : undefined, server: fillPlain(server, plainOf(ext)), ...body };
    let r = await broker("/mcp", req, 150_000);
    if (r.status === 409 && r.body?.need_files) {
      const { stdout } = await run("tar", ["-czf", "-", "--exclude=.git", "-C", ext.dir, "."], { encoding: "buffer", maxBuffer: 32 * 1024 * 1024 });
      const s = await broker("/mcp/stage", { ext: ext.id, hash: req.hash, tar: stdout.toString("base64") }, 120_000);
      if (s.status !== 200) throw new Error(s.body?.error || `staging failed (http ${s.status})`);
      r = await broker("/mcp", req, 150_000);
    }
    if (r.status !== 200 || !r.body?.ok) throw new Error(r.body?.error || `broker http ${r.status}`);
    return r.body.result;
  }

  async function list(ext, server, { fresh = false } = {}) {
    const key = `${ext.id}/${server.name}`;
    const stamp = JSON.stringify([ext.version, ext.config, server]);
    const hit = lists.get(key);
    if (!fresh && hit && hit.stamp === stamp && Date.now() - hit.at < (hit.error ? FAIL_TTL_MS : LIST_TTL_MS)) return hit;
    try {
      const { tools } = await call(ext, server, { action: "list" });
      const entry = { stamp, at: Date.now(), tools };
      lists.set(key, entry);
      return entry;
    } catch (error) {
      log.warn?.(`[ext-mcp] ${key}: ${error.message}`);
      const entry = { stamp, at: Date.now(), error: error.message, tools: hit?.stamp === stamp ? hit.tools || [] : [] };
      lists.set(key, entry);
      return entry;
    }
  }

  return {
    /** Each enabled extension's servers with their state: { id, servers: [{ name, type, tools, error }] }. */
    async status(id, { fresh = true } = {}) {
      const ext = extensions.enabled().find((e) => e.id === id);
      if (!ext) return null;
      const servers = await Promise.all((ext.mcpServers || []).map(async (s) => {
        const l = await list(ext, s, { fresh });
        return { name: s.name, type: s.type, tools: (l.tools || []).map((t) => ({ name: t.name, risk: toolRisk(t) })), ...(l.error ? { error: l.error } : {}) };
      }));
      return { id, servers };
    },

    /** mcp__<id>_<server>__<tool> for every tool of every enabled extension's servers. */
    async toolsFor({ maxName = 64 } = {}) {
      const out = {};
      const used = new Set();
      const all = extensions.enabled().flatMap((ext) => (ext.mcpServers || []).map((server) => ({ ext, server })));
      const listed = await Promise.all(all.map(async ({ ext, server }) => ({ ext, server, l: await list(ext, server) })));
      for (const { ext, server, l } of listed) {
        for (const t of l.tools || []) {
          const name = mcpToolName(`${ext.id}_${server.name}`, t.name, used, maxName);
          out[name] = {
            description: `[${ext.name} · ${server.name}] ${t.description || t.name}`.slice(0, 2000),
            inputSchema: t.inputSchema,
            annotations: { readOnlyHint: toolRisk(t) === "read" },
            async execute(args) {
              try {
                return formatCallResult(await call(ext, server, { action: "call", tool: t.name, args }));
              } catch (error) {
                return { content: [{ type: "text", text: String(error.message || error) }], isError: true };
              }
            },
          };
        }
      }
      return out;
    },
  };
}
