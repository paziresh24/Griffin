// What the sidecar reads, all of it read-only: the host's numbers from /proc (uptime, load, memory and
// CPU are host-wide even inside a container), free space of the paths it can see, the update files the
// app and its host share, the host's container file and the updater's log.
import fs from "node:fs";
import path from "node:path";

const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
export const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** CPU busy share between two /proc/stat readings (0–100), or null. */
export function cpuPercent(prev, next) {
  if (!prev || !next) return null;
  const total = next.total - prev.total;
  const idle = next.idle - prev.idle;
  return total > 0 ? Math.round((100 * (total - idle)) / total) : null;
}

function cpuTimes(stat) {
  const line = stat?.split("\n").find((l) => l.startsWith("cpu "));
  if (!line) return null;
  const n = line.trim().split(/\s+/).slice(1).map(Number);
  const idle = (n[3] || 0) + (n[4] || 0); // idle + iowait
  return { total: n.reduce((a, b) => a + (b || 0), 0), idle };
}

/** Host figures from a /proc folder. */
export function readHost(procDir = "/proc", disks = [], prevCpu = null) {
  const uptime = Number(readText(path.join(procDir, "uptime"))?.split(/\s+/)[0]);
  const load = readText(path.join(procDir, "loadavg"))?.split(/\s+/).slice(0, 3).map(Number) || null;
  const meminfo = readText(path.join(procDir, "meminfo")) || "";
  const kb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(meminfo)?.[1]) || null;
  const stat = readText(path.join(procDir, "stat"));
  const cpus = stat ? stat.split("\n").filter((l) => /^cpu\d+\s/.test(l)).length || null : null;
  const cpu = cpuTimes(stat);
  const total = kb("MemTotal");
  const avail = kb("MemAvailable");
  return {
    uptimeSec: Number.isFinite(uptime) ? Math.floor(uptime) : null,
    load,
    cpus,
    cpuPct: cpuPercent(prevCpu, cpu),
    cpuTimes: cpu,
    mem: total ? { total: total * 1024, available: (avail ?? 0) * 1024, usedPct: Math.round((100 * (total - (avail ?? 0))) / total) } : null,
    swap: kb("SwapTotal") ? { total: kb("SwapTotal") * 1024, free: (kb("SwapFree") ?? 0) * 1024 } : null,
    disks: disks.map(readDisk).filter(Boolean),
  };
}

/** { label, path } → free space, or null when the path is not there. */
export function readDisk({ label, path: p }) {
  try {
    const s = fs.statfsSync(p);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { label, total, free, usedPct: total ? Math.round((100 * (total - free)) / total) : 0 };
  } catch {
    return null;
  }
}

/** "label=/path,label2=/path2" → [{ label, path }]. */
export const parseDisks = (spec) =>
  String(spec || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const i = x.indexOf("=");
      return i > 0 ? { label: x.slice(0, i), path: x.slice(i + 1) } : { label: x, path: x };
    });

const SHA = /^[0-9a-f]{7,40}$/;
const clean = (o, keys) => (o && typeof o === "object" ? Object.fromEntries(keys.filter((k) => o[k] != null).map((k) => [k, o[k]])) : null);

/**
 * The update state: the app's update folder (private hosts: available/request/status/policy.json) and
 * the public installer's updater.json in the sidecar's own folder.
 */
export function readUpdate(updateDir, dataDir) {
  const f = (name) => (updateDir ? readJson(path.join(updateDir, name)) : null);
  const available = f("available.json");
  const request = f("request.json");
  return {
    available: available && SHA.test(String(available.commit || "")) ? { commit: available.commit, at: available.at || null, changes: Array.isArray(available.changes) ? available.changes.length : 0 } : null,
    request: request && SHA.test(String(request.commit || "")) ? { commit: request.commit, at: request.at || null } : null,
    status: clean(f("status.json"), ["state", "commit", "at"]),
    policy: clean(f("policy.json"), ["auto", "quietSec", "gapLeftSec", "autoFailed"]),
    updater: dataDir ? clean(readJson(path.join(dataDir, "updater.json")), ["state", "since", "at", "target", "working", "capSec", "reason", "last"]) : null,
  };
}

// --- log lines, without secrets or people ---------------------------------------------------------

const RULES = [
  // credentials in URLs, headers and key=value pairs
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, "$1***@"],
  [/\b(bearer|basic)\s+[^\s"',;]+/gi, "$1 ***"],
  [/\b(authorization|token|secret|password|passwd|api[-_]?key|cookie|session)\b(["']?\s*[:=]\s*|\s+)(["']?)[^\s"',;)]+/gi, "$1$2$3***"],
  [/\b(sk|ghp|gho|ghs|glpat|xox[abp]|AKIA)[-_A-Za-z0-9]{8,}/g, "***"],
  // long opaque strings (keys, tokens); commit hashes (7–12 or 40 hex) stay
  [/\b(?![0-9a-f]{40}\b)[A-Za-z0-9_\-+/=]{32,}/g, "***"],
  // addresses and identities: e-mails, IPv4/IPv6, phone and account numbers
  [/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, "***@***"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "x.x.x.x"],
  [/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi, "x:x::x"],
  [/(?<![\w-])\+?\d[\d -]{8,}\d\b/g, "***"],
];

/** A log line with secrets, addresses and identities masked. */
export function redact(line) {
  let s = String(line);
  for (const [re, to] of RULES) s = s.replace(re, to);
  return s.slice(0, 400);
}

/** The last `n` lines of a log file (reads at most its last 64 KB), redacted. */
export function tailLog(file, n = 40) {
  if (!file) return [];
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n").filter((l) => l.trim());
    if (size > len) lines.shift(); // the first one is cut
    return lines.slice(-n).map(redact);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
