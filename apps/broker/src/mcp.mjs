import { spawn } from "node:child_process";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { ToolInputError } from "./kube.mjs";
import { genv } from "./env.mjs";

// Extensions' MCP servers (docs/plugins.md), run by the broker so a key an extension needs never
// leaves this container: an http/sse server is called from here with its headers filled in; a stdio
// one runs in a box over ssh, under a user of its own (uid per extension), with its env sent on its
// stdin (never on a command line another process could list). The isolated «mcp» box (deploy/compose.yaml)
// is reachable only by the broker; without it, a server that needs no key runs in the shared sandbox,
// and one that needs a key does not run at all (an agent's debug_exec is root there and would read it).

const PV = "2025-06-18";
const EXT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const HASH = /^[a-f0-9]{12,64}$/;
const VAR = /\$\{([A-Za-z_][A-Za-z0-9_.]*)(?::-([^}]*))?\}/g;
const MAX_OUT = 4 * 1024 * 1024;

export class NeedFiles extends Error {}

/** The isolated box (GRIFFIN_MCP_KEY / GRIFFIN_MCP_ADDR) and the shared sandbox, as ssh targets. */
export function mcpBoxes(env = process.env, shared = null) {
  const keyFile = genv("MCP_KEY", "", env);
  const [host, port] = String(genv("MCP_ADDR", "127.0.0.1:2223", env)).split(":");
  const target = { host: host || "127.0.0.1", port: Number(port) || 2223, user: "root", keyFile };
  return {
    // Checked on each call: the box makes its key when it first starts, which may be after the broker.
    get secure() {
      return keyFile && fs.existsSync(keyFile) ? target : null;
    },
    shared,
  };
}

// A user of its own per extension: its data folder is 0700 to it, so one extension does not read another's.
export const extUid = (id) => 20000 + (createHash("sha256").update(id).digest().readUInt32BE(0) % 40000);
const boxPaths = (id, hash) => ({ root: `/srv/ext/${id}/${hash}`, data: `/srv/data/${id}` });

/**
 * ${…} in a server's config: CLAUDE_PLUGIN_ROOT/DATA are the box paths; ${user_config.KEY} or a bare
 * ${NAME} (a Claude Code plugin's env reference) is the extension's key ext__<id>__<KEY> from the vault,
 * else its :-default. The app fills non-secret settings before it calls; what is left here is a key.
 */
export async function fillVars(value, { id, vault, paths, used }) {
  if (typeof value === "string") {
    let out = "";
    let last = 0;
    for (const m of value.matchAll(VAR)) {
      out += value.slice(last, m.index);
      last = m.index + m[0].length;
      const name = m[1];
      if (name === "CLAUDE_PLUGIN_ROOT") out += paths.root;
      else if (name === "CLAUDE_PLUGIN_DATA") out += paths.data;
      else {
        const key = name.replace(/^user_config\./, "");
        if (!KEY.test(key)) throw new ToolInputError(`bad variable ${name}`);
        const got = await vault.item(`ext__${id}__${key}`).catch(() => null);
        if (got) {
          used.add(key);
          out += got;
        } else if (m[2] !== undefined) out += m[2];
        else throw new ToolInputError(`«${key}» is not set: Settings → Extensions → ${id}`);
      }
    }
    return out + value.slice(last);
  }
  if (Array.isArray(value)) return Promise.all(value.map((v) => fillVars(v, { id, vault, paths, used })));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = await fillVars(v, { id, vault, paths, used });
    return out;
  }
  return value;
}

const sshArgs = (t) => [
  "-i", t.keyFile, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes",
  // ponytail: loopback boxes regenerate their host key (same as debug_exec's sandbox target).
  "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR",
  "-o", "ConnectTimeout=10", "-p", String(t.port), "--", `${t.user}@${t.host}`,
];

// Runs in the box as root: reads one JSON line (command, env, uid) from stdin, then becomes the
// server under the extension's uid and hands it the rest of stdin. No secret on any command line.
const WRAPPER = `const {spawn}=require("child_process"),fs=require("fs");let buf=Buffer.alloc(0),child=null;
process.stdin.on("data",d=>{if(child){child.stdin.write(d);return}buf=Buffer.concat([buf,d]);const i=buf.indexOf(10);if(i<0)return;
const o=JSON.parse(buf.subarray(0,i).toString()),rest=buf.subarray(i+1);
if(!fs.existsSync(o.root)){process.stdout.write(JSON.stringify({griffin:"need_files"})+"\\n");process.exit(3)}
fs.mkdirSync(o.data,{recursive:true,mode:0o700});fs.chownSync(o.data,o.uid,o.uid);fs.chmodSync(o.data,0o700);
child=spawn(o.command,o.args,{cwd:o.root,env:{PATH:"/usr/local/bin:/usr/bin:/bin",HOME:o.data,...o.env},uid:o.uid,gid:o.uid,stdio:["pipe","inherit","inherit"]});
child.on("exit",c=>process.exit(c??1));child.on("error",e=>{process.stderr.write(String(e.message));process.exit(127)});
if(rest.length)child.stdin.write(rest)});process.stdin.on("end",()=>child?child.stdin.end():process.exit(0));`;
// A box built from an older sandbox image has no Node: it is added once (like the browser's packages).
export const wrapperCmd = `command -v node >/dev/null || apk add -q --no-cache nodejs npm >/dev/null 2>&1; node -e "eval(Buffer.from('${Buffer.from(WRAPPER).toString("base64")}','base64').toString())"`;

// JSON-RPC over newline-delimited JSON (MCP stdio), with ping answered and other server requests refused.
function stdioTransport(box, launch, spawnImpl = spawn) {
  const child = spawnImpl("ssh", [...sshArgs(box), wrapperCmd], { stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map();
  let stderr = "";
  let out = "";
  let size = 0;
  let dead = null;
  const fail = (error) => {
    dead = error;
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };
  const write = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  child.stdout.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_OUT) return child.kill("SIGKILL");
    out += chunk;
    let i;
    while ((i = out.indexOf("\n")) >= 0) {
      const line = out.slice(0, i).trim();
      out = out.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // a server that logs to stdout
      }
      if (msg?.griffin === "need_files") return fail(new NeedFiles("files not staged"));
      if (msg.id !== undefined && msg.method) write(msg.method === "ping" ? { jsonrpc: "2.0", id: msg.id, result: {} } : { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not supported by Griffin" } });
      else if (msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || "MCP error"));
        else p.resolve(msg.result);
      }
    }
  });
  child.stderr.on("data", (c) => {
    if (stderr.length < 4000) stderr += c;
  });
  child.on("error", fail);
  child.on("close", (code) => fail(dead || new Error(`server exited (${code})${stderr.trim() ? `: ${stderr.trim().slice(-600)}` : ""}`)));
  child.stdin.on("error", () => {});
  child.stdin.write(`${JSON.stringify(launch)}\n`);
  let next = 1;
  return {
    request(method, params) {
      if (dead) return Promise.reject(dead);
      const id = next++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        write({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
      });
    },
    notify(method, params) {
      if (!dead) write({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
    },
    close() {
      child.stdin.end();
      setTimeout(() => child.kill("SIGKILL"), 2000).unref?.();
    },
  };
}

// Server-sent events from a fetch body: calls onEvent({event, data}) for each one until it returns true.
async function readEvents(body, onEvent) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return false;
    buf += dec.decode(value, { stream: true });
    let m;
    while ((m = buf.match(/\r?\n\r?\n/))) {
      const raw = buf.slice(0, m.index);
      buf = buf.slice(m.index + m[0].length);
      let event = "message";
      const data = [];
      for (const line of raw.split(/\r?\n/)) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (await onEvent({ event, data: data.join("\n") })) {
        reader.cancel().catch(() => {});
        return true;
      }
    }
  }
}

// MCP streamable HTTP: one POST per message; the answer is JSON or an event stream.
function httpTransport({ url, headers }, fetchImpl, signal) {
  let session = null;
  let next = 1;
  const post = async (msg) => {
    const r = await fetchImpl(url, {
      method: "POST",
      signal,
      headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": PV, ...(session ? { "mcp-session-id": session } : {}) },
      body: JSON.stringify(msg),
    });
    session = r.headers.get("mcp-session-id") || session;
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}: ${(await r.text().catch(() => "")).slice(0, 300)}`), { status: r.status });
    if (msg.id === undefined) return null;
    const pick = (m) => (m?.id === msg.id ? m : null);
    if ((r.headers.get("content-type") || "").includes("text/event-stream")) {
      let found = null;
      await readEvents(r.body, ({ data }) => {
        try {
          found = pick(JSON.parse(data));
        } catch {}
        return Boolean(found);
      });
      if (!found) throw new Error("no answer in the event stream");
      return found;
    }
    const j = await r.json();
    return Array.isArray(j) ? j.map(pick).find(Boolean) : pick(j) || j;
  };
  return {
    async request(method, params) {
      const m = await post({ jsonrpc: "2.0", id: next++, method, ...(params ? { params } : {}) });
      if (m?.error) throw new Error(m.error.message || "MCP error");
      return m?.result;
    },
    notify: (method, params) => post({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }).catch(() => {}),
    close() {
      if (session) fetchImpl(url, { method: "DELETE", headers: { ...headers, "mcp-session-id": session } }).catch(() => {});
    },
  };
}

// The older HTTP+SSE transport: a GET stream that names a POST endpoint and carries the answers.
async function sseTransport({ url, headers }, fetchImpl, signal) {
  const ctrl = new AbortController();
  signal?.addEventListener("abort", () => ctrl.abort());
  const r = await fetchImpl(url, { headers: { ...headers, accept: "text/event-stream" }, signal: ctrl.signal });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const pending = new Map();
  let endpoint;
  const ready = new Promise((resolve, reject) => {
    readEvents(r.body, ({ event, data }) => {
      if (event === "endpoint") {
        endpoint = new URL(data, url).href;
        resolve();
      } else {
        try {
          const m = JSON.parse(data);
          const p = pending.get(m.id);
          if (p) {
            pending.delete(m.id);
            m.error ? p.reject(new Error(m.error.message || "MCP error")) : p.resolve(m.result);
          }
        } catch {}
      }
      return false;
    }).catch(reject);
  });
  await ready;
  const post = (msg) => fetchImpl(endpoint, { method: "POST", signal: ctrl.signal, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(msg) }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  });
  let next = 1;
  return {
    request(method, params) {
      const id = next++;
      const p = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      return post({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }).then(() => p);
    },
    notify: (method, params) => post({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }).catch(() => {}),
    close: () => ctrl.abort(),
  };
}

const withTimeout = (p, ms, what) => {
  let t;
  return Promise.race([p, new Promise((_, reject) => (t = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms)))]).finally(() => clearTimeout(t));
};

/**
 * run({ ext, hash, server: {name, type, command, args, env, url, headers}, action: "list"|"call", tool, args })
 * stage({ ext, hash, tar }) — the extension's files (gzip tar, base64) into the box, once per hash.
 */
export function createMcpRunner({ vault, boxes, fetchImpl = fetch, spawnImpl = spawn, listMs = 90_000, callMs = 120_000 }) {
  const box = () => boxes.secure || boxes.shared;

  async function open({ ext, hash, server }, signal) {
    const type = server?.type === "http" || server?.type === "sse" ? server.type : server?.url && !server?.command ? "http" : "stdio";
    const used = new Set();
    if (type !== "stdio") {
      const paths = { root: "", data: "" };
      const filled = await fillVars({ url: String(server.url || ""), headers: server.headers || {} }, { id: ext, vault, paths, used });
      if (!/^https?:\/\//i.test(filled.url)) throw new ToolInputError("url must be http(s)://");
      return type === "sse" ? sseTransport(filled, fetchImpl, signal) : httpTransport(filled, fetchImpl, signal);
    }
    if (!HASH.test(String(hash || ""))) throw new ToolInputError("bad hash");
    const target = box();
    if (!target) throw new ToolInputError("this install has no sandbox to run the server in");
    const paths = boxPaths(ext, hash);
    const filled = await fillVars({ command: String(server.command || ""), args: (server.args || []).map(String), env: server.env || {} }, { id: ext, vault, paths, used });
    if (!filled.command) throw new ToolInputError("stdio server has no command");
    if (used.size && !boxes.secure) throw new ToolInputError("this server needs a key, and keys run only in the isolated «mcp» box, which this install does not have yet (deploy/compose.yaml)");
    return stdioTransport(target, { ...filled, ...paths, uid: extUid(ext) }, spawnImpl);
  }

  async function session(req, ms, fn) {
    const ctrl = new AbortController();
    let t;
    return withTimeout((async () => {
      t = await open(req, ctrl.signal);
      await t.request("initialize", { protocolVersion: PV, capabilities: {}, clientInfo: { name: "griffin", version: "1" } });
      await t.notify("notifications/initialized");
      return fn(t);
    })(), ms, `MCP ${req.server?.name}`).finally(() => {
      t?.close();
      ctrl.abort();
    });
  }

  return {
    async run(req) {
      if (!EXT_ID.test(String(req?.ext || ""))) throw new ToolInputError("bad extension id");
      if (!req.server?.name) throw new ToolInputError("no server");
      if (req.action === "list") {
        return session(req, listMs, async (t) => {
          const tools = [];
          let cursor;
          for (let page = 0; page < 10; page++) {
            const res = await t.request("tools/list", cursor ? { cursor } : undefined);
            tools.push(...(res?.tools || []).filter((x) => x?.name).map((x) => ({ name: String(x.name), description: String(x.description || ""), inputSchema: x.inputSchema || { type: "object" }, ...(x.annotations ? { annotations: x.annotations } : {}) })));
            cursor = res?.nextCursor;
            if (!cursor) break;
          }
          return { tools };
        });
      }
      if (req.action === "call") {
        if (!req.tool) throw new ToolInputError("no tool");
        return session(req, callMs, (t) => t.request("tools/call", { name: String(req.tool), arguments: req.args && typeof req.args === "object" ? req.args : {} }));
      }
      throw new ToolInputError("action is list or call");
    },

    async stage({ ext, hash, tar }) {
      if (!EXT_ID.test(String(ext || "")) || !HASH.test(String(hash || ""))) throw new ToolInputError("bad extension id or hash");
      const target = box();
      if (!target) throw new ToolInputError("this install has no sandbox to run the server in");
      const { root } = boxPaths(ext, hash);
      const dir = `/srv/ext/${ext}`;
      // Read-only to the extension's user; older versions of the same extension removed.
      const cmd = `set -e; test -d ${root} && exit 0; mkdir -p ${root}.tmp; tar xzf - -C ${root}.tmp; chown -R 0:0 ${root}.tmp; chmod -R go-w,a+rX ${root}.tmp; find ${dir} -mindepth 1 -maxdepth 1 ! -name ${hash}.tmp -exec rm -rf {} +; mv ${root}.tmp ${root}`;
      await new Promise((resolve, reject) => {
        const child = spawnImpl("ssh", [...sshArgs(target), cmd], { stdio: ["pipe", "ignore", "pipe"] });
        let err = "";
        child.stderr.on("data", (c) => (err += c));
        child.on("error", reject);
        child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`staging failed (${code}): ${err.trim().slice(-400)}`))));
        child.stdin.end(Buffer.from(String(tar || ""), "base64"));
      });
      return { staged: true };
    },
  };
}
