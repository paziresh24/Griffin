import { createHash } from "node:crypto";
import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(nodeExecFile);

// The official Agent Client Protocol registry (https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json,
// the same one T3 Code's provider-acp-registry reads): every ACP agent with how to get it — a binary archive per
// platform with its sha256, or an npm / uv package at an exact version. This module reads the list, picks the
// distribution for this machine, and installs it into a folder Griffin owns; acp-agents.mjs turns the result
// into a flavor for acp-core.mjs. Limits and checks follow T3 (HTTPS only, no credentials in URLs, exact
// versions, sha256 on every archive, bounded sizes).

export const ACP_REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const MAX_REGISTRY_BYTES = 1024 * 1024;
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const REGISTRY_TTL_MS = 6 * 60 * 60 * 1000;
const AGENT_ID = /^[a-z0-9][a-z0-9._-]*$/;
const SAFE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const EXACT_NPM = /^(?:@[^/@\s]+\/[^@\s]+|[a-z0-9][a-z0-9._-]*)@v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/i;

const httpsUrl = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password && String(value).length <= 2048;
  } catch {
    return false;
  }
};
const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.length <= 1024).slice(0, 32) : []);
const envMap = (v) => Object.fromEntries(Object.entries(v && typeof v === "object" ? v : {}).filter(([k, x]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof x === "string").slice(0, 32));

/** The registry's agents that decode: a bad row is dropped, never the whole list. */
export function parseRegistry(json) {
  const rows = Array.isArray(json?.agents) ? json.agents : [];
  const agents = [];
  for (const a of rows.slice(0, 200)) {
    if (!a || typeof a.id !== "string" || !AGENT_ID.test(a.id) || a.id.length > 128) continue;
    if (typeof a.name !== "string" || typeof a.version !== "string" || !SAFE_VERSION.test(a.version) || a.version.length > 128) continue;
    const d = a.distribution && typeof a.distribution === "object" ? a.distribution : {};
    const distribution = {};
    if (d.binary && typeof d.binary === "object") {
      const binary = {};
      for (const [target, b] of Object.entries(d.binary)) {
        if (!/^[a-z]+-[a-z0-9_]+$/.test(target) || !b || !httpsUrl(b.archive) || typeof b.cmd !== "string" || !/^[a-f0-9]{64}$/i.test(String(b.sha256 || ""))) continue;
        binary[target] = { archive: b.archive, cmd: b.cmd, args: strList(b.args), env: envMap(b.env), sha256: b.sha256.toLowerCase() };
      }
      if (Object.keys(binary).length) distribution.binary = binary;
    }
    if (d.npx && typeof d.npx.package === "string" && EXACT_NPM.test(d.npx.package) && d.npx.package.length <= 256) distribution.npx = { package: d.npx.package, args: strList(d.npx.args), env: envMap(d.npx.env) };
    if (d.uvx && typeof d.uvx.package === "string" && d.uvx.package.length <= 256) distribution.uvx = { package: d.uvx.package, args: strList(d.uvx.args), env: envMap(d.uvx.env) };
    if (!Object.keys(distribution).length) continue;
    agents.push({
      id: a.id,
      name: String(a.name).slice(0, 160),
      version: a.version,
      description: typeof a.description === "string" ? a.description.slice(0, 1024) : "",
      icon: httpsUrl(a.icon) ? a.icon : "",
      repository: httpsUrl(a.repository) ? a.repository : "",
      license: typeof a.license === "string" ? a.license.slice(0, 64) : "",
      licenseUrl: httpsUrl(a.license_url) ? a.license_url : "",
      website: httpsUrl(a.website) ? a.website : "",
      authors: strList(a.authors).slice(0, 8),
      distribution,
    });
  }
  return agents;
}

/** The list, from the registry when it answers (kept on disk), else from the last copy. */
export async function loadRegistry({ dataDir = "", fetchImpl = (...a) => globalThis.fetch(...a), url = ACP_REGISTRY_URL, now = () => Date.now(), ttlMs = REGISTRY_TTL_MS, force = false } = {}) {
  const file = dataDir ? path.join(dataDir, "acp-registry", "registry.json") : "";
  let cached = null;
  try {
    if (file) cached = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    cached = null;
  }
  if (cached && !force && now() - Number(cached.fetchedAt || 0) < ttlMs) return { agents: parseRegistry(cached.registry), fetchedAt: cached.fetchedAt, stale: false };
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`registry ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_REGISTRY_BYTES) throw new Error("registry too large");
    const registry = JSON.parse(text);
    const agents = parseRegistry(registry);
    if (!agents.length) throw new Error("registry has no usable agent");
    if (file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ fetchedAt: now(), registry }), { mode: 0o600 });
    }
    return { agents, fetchedAt: now(), stale: false };
  } catch (error) {
    if (cached) return { agents: parseRegistry(cached.registry), fetchedAt: cached.fetchedAt, stale: true, error: String(error?.message || error) };
    throw error;
  }
}

/** «linux-x86_64», «darwin-aarch64»… the registry's platform keys. */
export function platformKey(platform = process.platform, arch = process.arch) {
  const os_ = { linux: "linux", darwin: "darwin", win32: "windows" }[platform] || platform;
  const cpu = { x64: "x86_64", arm64: "aarch64" }[arch] || arch;
  return `${os_}-${cpu}`;
}

/** The way to get an agent on this machine: a binary for the platform, else an npm package; uv is not run here. */
export function pickDistribution(agent, { platform, arch, prefer = "auto" } = {}) {
  const d = agent?.distribution || {};
  const binary = d.binary?.[platformKey(platform, arch)];
  const order = prefer === "npx" ? ["npx", "binary"] : prefer === "binary" ? ["binary", "npx"] : ["binary", "npx"];
  for (const kind of order) {
    if (kind === "binary" && binary) return { kind, ...binary };
    if (kind === "npx" && d.npx) return { kind, ...d.npx };
  }
  return null;
}

const insideOf = (dir, rel) => {
  const full = path.resolve(dir, rel);
  return full === dir || full.startsWith(dir + path.sep) ? full : null;
};

/** Where an installed agent lives: <root>/<id>/<version>. */
export const installDirOf = (root, agent) => path.join(root, agent.id, agent.version);

async function download(url, sha256, { fetchImpl }) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(20 * 60_000), redirect: "follow" });
  if (!res.ok) throw new Error(`download ${res.status}`);
  const len = Number(res.headers?.get?.("content-length") || 0);
  if (len > MAX_ARCHIVE_BYTES) throw new Error("archive too large");
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > MAX_ARCHIVE_BYTES) throw new Error("archive too large");
  const got = createHash("sha256").update(body).digest("hex");
  if (got !== sha256) throw new Error(`checksum mismatch (${got.slice(0, 12)})`);
  return body;
}

async function extract(archivePath, url, dir, { execFile }) {
  if (/\.zip(\?|$)/i.test(url)) {
    // python3 is in the image; unzip is not.
    await execFile("python3", ["-I", "-c", "import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", archivePath, dir]);
  } else if (/\.(tar\.gz|tgz)(\?|$)/i.test(url)) {
    await execFile("tar", ["-xzf", archivePath, "-C", dir]);
  } else {
    throw new Error("unknown archive type");
  }
}

/**
 * Install one agent into its own folder and say how to run it: { command, args, env, dir }.
 * binary: download, check sha256, extract, find cmd inside the folder. npx: npm install the exact package
 * into the folder and run the bin it declares.
 */
export async function installAgent(agent, dist, { root, fetchImpl = (...a) => globalThis.fetch(...a), execFile = (f, a, o) => execFileAsync(f, a, { timeout: 20 * 60_000, maxBuffer: 8 * 1024 * 1024, ...o }) } = {}) {
  if (!dist) throw new Error(`${agent.id}: no distribution for this machine`);
  const dir = installDirOf(root, agent);
  if (dist.kind === "binary") {
    const cmdPath = insideOf(dir, dist.cmd);
    if (!cmdPath) throw new Error("cmd leaves the install folder");
    if (!fs.existsSync(cmdPath)) {
      const body = await download(dist.archive, dist.sha256, { fetchImpl });
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acp-archive-"));
      try {
        const archivePath = path.join(tmp, "archive");
        fs.writeFileSync(archivePath, body);
        await extract(archivePath, dist.archive, dir, { execFile });
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      if (!fs.existsSync(cmdPath)) throw new Error(`${dist.cmd} is not in the archive`);
      fs.chmodSync(cmdPath, 0o755);
    }
    return { command: cmdPath, args: dist.args, env: dist.env, dir, version: agent.version };
  }
  if (dist.kind === "npx") {
    const pkg = dist.package;
    const name = pkg.slice(0, pkg.lastIndexOf("@"));
    const manifest = path.join(dir, "node_modules", name, "package.json");
    if (!fs.existsSync(manifest)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      await execFile("npm", ["install", "--prefix", dir, "--no-audit", "--no-fund", "--loglevel=error", pkg]);
    }
    const info = JSON.parse(fs.readFileSync(manifest, "utf8"));
    const bins = typeof info.bin === "string" ? { [name.split("/").pop()]: info.bin } : info.bin || {};
    const binName = Object.keys(bins).find((b) => b === name.split("/").pop()) || Object.keys(bins)[0];
    if (!binName) throw new Error(`${pkg} declares no executable`);
    return { command: path.join(dir, "node_modules", ".bin", binName), args: dist.args, env: dist.env, dir, version: agent.version };
  }
  throw new Error(`${dist.kind} agents are not run by Griffin`);
}
