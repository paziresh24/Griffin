// Gemini Web engine: an account of the openai kind with preset "gemini-web" talks to a local copy of
// github.com/ntthanh2603/gemini-web-to-api (MIT; a Go server that turns the signed-in gemini.google.com into
// OpenAI/Claude/Gemini-shaped endpoints: chat, Canvas, image/video/music generation, Deep Research).
// The account's secret (`engine/<id>`) is the complete Cookie header of a Gemini Web tab; this module runs one
// copy of the program per such account on 127.0.0.1:<port> (the port is in the account's baseUrl) and keeps it in
// step with the account list: started when the account exists, restarted when its cookie changes, stopped when
// the account is gone. The cookie goes to the program's environment only, never to a file or a log line.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const GEMINI_WEB_PRESET = "gemini-web";
export const GEMINI_WEB_FIRST_PORT = 4990;
const PORT_RANGE = 40;
const BIN_NAME = "gemini-web-to-api";

/** The Cookie header must carry both session cookies Gemini Web needs (the program refuses it otherwise). */
export function cookieProblem(cookie) {
  const text = String(cookie || "");
  if (!text.trim()) return "کوکی خالی است";
  if (/[\r\n]/.test(text)) return "کوکی باید یک خط باشد";
  if (!/(?:^|;\s*)__Secure-1PSID=/.test(text)) return "کوکی __Secure-1PSID ندارد";
  if (!/(?:^|;\s*)__Secure-1PSIDTS=/.test(text)) return "کوکی __Secure-1PSIDTS ندارد";
  return null;
}

/** A /u/<n>/ slot typed with the cookie ("2" or "/u/2/app") becomes the GEMINI_AUTH_USER value, or "" for the default account. */
export function authUserOf(value) {
  const m = String(value ?? "").match(/(?:^|\/u\/)(\d{1,2})(?:\/|$)/);
  return m ? m[1] : "";
}

/** The local port an account's baseUrl names, or null when it does not point at this machine. */
export function portOfBaseUrl(baseUrl) {
  try {
    const u = new URL(String(baseUrl || ""));
    if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return null;
    const port = Number(u.port);
    return port >= GEMINI_WEB_FIRST_PORT && port < GEMINI_WEB_FIRST_PORT + PORT_RANGE ? port : null;
  } catch {
    return null;
  }
}

/** The first free port of the range for a new account (taken = ports of the accounts already there). */
export function nextPort(taken) {
  const used = new Set(taken);
  for (let p = GEMINI_WEB_FIRST_PORT; p < GEMINI_WEB_FIRST_PORT + PORT_RANGE; p += 1) if (!used.has(p)) return p;
  return null;
}

export const geminiWebBaseUrl = (port) => `http://127.0.0.1:${port}/openai/v1`;

/** Where the program is: GEMINI_WEB_BIN, the image's /opt copy, or <data>/bin. Null when none exists. */
export function findBinary({ dataDir, env = process.env } = {}) {
  const candidates = [env.GEMINI_WEB_BIN, `/opt/${BIN_NAME}/${BIN_NAME}`, dataDir ? path.join(dataDir, "bin", BIN_NAME) : null].filter(Boolean);
  return candidates.find((p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }) || null;
}

const fingerprint = (cookie, user) => crypto.createHash("sha256").update(`${user}\n${cookie}`).digest("hex").slice(0, 16);

/**
 * accounts(): [{ id, port, cookie, authUser }] — the accounts that should have a copy running.
 * spawnImpl is for tests. The returned object's sync() is cheap and safe to call after every account change.
 */
export function createGeminiWebSidecars({ accounts, bin, dataDir, log = console, spawnImpl = spawn, env = process.env } = {}) {
  const running = new Map(); // id -> { child, port, fp, stopping }

  function stop(id) {
    const entry = running.get(id);
    if (!entry) return;
    entry.stopping = true;
    running.delete(id);
    try {
      entry.child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }

  function start({ id, port, cookie, authUser }) {
    const home = path.join(dataDir, "gemini-web", id);
    fs.mkdirSync(path.join(home, ".cookies"), { recursive: true, mode: 0o700 });
    const child = spawnImpl(bin, [], {
      cwd: home,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: env.PATH || "/usr/bin:/bin",
        HOME: home,
        // Only what the program needs; the rest of this process's secrets stay out.
        ...(env.HTTPS_PROXY ? { HTTPS_PROXY: env.HTTPS_PROXY } : {}),
        ...(env.HTTP_PROXY ? { HTTP_PROXY: env.HTTP_PROXY } : {}),
        NO_PROXY: "127.0.0.1,localhost",
        PORT: String(port),
        APP_ENV: "production",
        GEMINI_COOKIES: cookie,
        GEMINI_AUTH_USER: authUser || "",
        GEMINI_REFRESH_INTERVAL: "1440",
        GEMINI_MAX_RETRIES: "3",
        RATE_LIMIT_ENABLED: "false",
      },
    });
    const entry = { child, port, fp: fingerprint(cookie, authUser), stopping: false };
    running.set(id, entry);
    const tail = [];
    const keep = (buf) => {
      for (const line of String(buf).split("\n")) if (line.trim()) tail.push(line.slice(0, 300));
      while (tail.length > 20) tail.shift();
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("exit", (code, signal) => {
      if (running.get(id) === entry) running.delete(id);
      if (!entry.stopping) log.warn?.(`[gemini-web] ${id} exited (${signal || code}); last: ${tail.slice(-3).join(" | ").replace(/__Secure-\w+=[^;\s]+/g, "[cookie]")}`);
    });
    child.on("error", (error) => log.warn?.(`[gemini-web] ${id}: ${error.message}`));
  }

  return {
    /** Bring the running copies in line with accounts(). Returns { started, stopped, missingBinary }. */
    sync() {
      const wanted = new Map();
      for (const a of accounts() || []) if (a?.id && a.port && !cookieProblem(a.cookie)) wanted.set(a.id, a);
      const result = { started: [], stopped: [], missingBinary: false };
      for (const id of [...running.keys()]) {
        const w = wanted.get(id);
        if (!w || running.get(id).port !== w.port || running.get(id).fp !== fingerprint(w.cookie, w.authUser)) {
          stop(id);
          result.stopped.push(id);
        }
      }
      if (wanted.size && !bin) {
        result.missingBinary = true;
        return result;
      }
      for (const [id, a] of wanted) {
        if (running.has(id)) continue;
        start(a);
        result.started.push(id);
      }
      return result;
    },
    stopAll() {
      for (const id of [...running.keys()]) stop(id);
    },
    ids: () => [...running.keys()],
  };
}
