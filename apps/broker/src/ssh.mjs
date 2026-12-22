import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants, mkdtempSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { genv } from "./env.mjs";

// A key pasted into a settings box often arrives with Windows line ends, or with its base64 body
// squashed onto one line or indented; ssh then refuses it ("error in libcrypto"). Rebuild the PEM
// frame with LF ends and the body wrapped at 70 columns. Anything that is not a PEM block is only
// trimmed, so a keyFile in another format still works as before.
export function normalizeKey(raw) {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n").trim();
  const m = /^(-----BEGIN [A-Z0-9 ]+-----)\s*([\s\S]*?)\s*(-----END [A-Z0-9 ]+-----)$/.exec(text);
  // Encrypted legacy PEM carries "Proc-Type:" headers inside the block; leave those alone.
  if (!m || m[2].includes(":")) return `${text}\n`;
  const body = m[2].replace(/\s+/g, "");
  return `${m[1]}\n${(body.match(/.{1,70}/g) ?? []).join("\n")}\n${m[3]}\n`;
}

// Where ssh_exec's trust-on-first-use host keys are pinned. Not /tmp (audit 2026-12): anyone on the
// box can create /tmp/griffin_tofu_known_hosts first and plant a key, which accept-new then trusts.
// The broker's own data dir (persistent, so a later host-key change is still caught), else a private
// 0700 dir made once per process.
let tofuFile = null;
export function tofuKnownHosts(env = process.env) {
  const set = genv("SSH_TOFU_KNOWN_HOSTS", "", env);
  if (set) return set;
  if (tofuFile) return tofuFile;
  const dir = genv("BROKER_DATA", "/broker-data", env);
  try {
    accessSync(dir, fsConstants.W_OK);
    tofuFile = path.join(dir, "ssh_tofu_known_hosts");
  } catch {
    tofuFile = path.join(mkdtempSync(path.join(tmpdir(), "griffin-ssh-tofu-")), "known_hosts");
  }
  return tofuFile;
}

// ssh_exec takes a hostname or IP; ssh resolves real DNS names itself, but local aliases (the
// owner's ssh config: db-primary, edge-router, …) exist only in a ~/.ssh/config that neither the
// broker nor the app container has. SSH_HOST_ALIASES names them for both: comma-separated
// "alias=host[:port]" entries (e.g. "db-primary=10.20.0.69"). Only the address (and an optional
// port) comes from an alias — the login user and the key stay ssh_exec's own read-only ones.
export function parseHostAliases(spec) {
  const map = new Map();
  for (const raw of String(spec || "").split(",")) {
    const item = raw.trim();
    const eq = item.indexOf("=");
    if (eq <= 0) continue;
    const name = item.slice(0, eq).trim().toLowerCase();
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]{0,252})(?::(\d{1,5}))?$/.exec(item.slice(eq + 1).trim());
    if (!/^[a-z0-9][a-z0-9._-]{0,252}$/.test(name) || !m) continue;
    const port = m[2] ? Number(m[2]) : null;
    if (m[2] && !(port >= 1 && port <= 65535)) continue;
    map.set(name, { host: m[1], ...(port ? { port } : {}) });
  }
  return map;
}

export function resolveHostAlias(host, env = process.env) {
  const raw = String(host || "");
  const alias = parseHostAliases(genv("SSH_HOST_ALIASES", "", env)).get(raw.toLowerCase());
  return alias || { host: raw };
}

// Runs one remote command with the owner key from the vault (or the target's own keyFile — the
// sandbox has a dedicated key, never the owner's). The key lives in a 0600 temp file only for the
// duration of the call.
export function createSsh({ vault, knownHosts, keySlug = "ssh-bastion__owner-key", sshBin = "ssh" }) {
  return async function sshRun(target, remoteCommand, { timeoutMs = 60_000, maxBytes = 4 * 1024 * 1024, binary = false } = {}) {
    const work = await mkdtemp(path.join(tmpdir(), "griffin-ssh-"));
    const keyPath = path.join(work, "key");
    try {
      const key = target.keyFile ? await readFile(target.keyFile, "utf8") : await vault.item(target.keySlug || keySlug);
      await writeFile(keyPath, normalizeKey(key), { mode: 0o600 });
      const args = [
        "-i", keyPath,
        "-o", "IdentitiesOnly=yes",
        "-o", "BatchMode=yes",
        // ponytail: the sandbox is our own container on loopback with a host key it regenerates;
        // pin it in known_hosts if it ever leaves 127.0.0.1. `tofu` is for ssh_exec to arbitrary
        // hosts (ssh anywhere with the owner key): trust-on-first-use, pinned in a persistent file
        // so a later host-key change is still caught. The known fixed hosts stay strict.
        ...(target.loopback
          ? ["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR"]
          : target.tofu
            ? ["-o", "StrictHostKeyChecking=accept-new", "-o", `UserKnownHostsFile=${tofuKnownHosts()}`]
            : ["-o", "StrictHostKeyChecking=yes", "-o", `UserKnownHostsFile=${knownHosts}`]),
        "-o", "ConnectTimeout=10",
        "-o", "ServerAliveInterval=10",
        "-p", String(target.port),
        "--",
        `${target.user}@${target.host}`,
        remoteCommand,
      ];
      return await new Promise((resolve, reject) => {
        const child = spawn(sshBin, args, { stdio: ["ignore", "pipe", "pipe"] });
        const chunks = [];
        let stderr = "";
        let size = 0;
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        child.stdout.on("data", (chunk) => {
          size += chunk.length;
          if (size > maxBytes) child.kill("SIGKILL");
          else chunks.push(chunk);
        });
        child.stderr.on("data", (chunk) => {
          if (stderr.length < 16_000) stderr += chunk;
        });
        child.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          const buffer = Buffer.concat(chunks);
          if (code === 0) resolve({ stdout: binary ? buffer : buffer.toString("utf8"), stderr });
          else {
            const reason = signal ? `killed (${size > maxBytes ? "output too large" : "timeout"})` : `exit ${code}`;
            // A script that prints its failure on stdout left only «exit 1: » (debug_exec, 2026-12-21).
            const out = binary ? "" : buffer.toString("utf8").trim().slice(-2000);
            reject(new Error(`ssh ${target.host}: ${reason}: ${stderr.trim().slice(-400)}${out ? `\n--- stdout ---\n${out}` : ""}`));
          }
        });
      });
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  };
}

// Arguments are validated before they get here; quoting is a second line of defence.
export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}
