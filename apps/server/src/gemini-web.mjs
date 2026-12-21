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
import { fileURLToPath } from "node:url";
import { tr } from "./i18n.mjs";

export const GEMINI_WEB_PRESET = "gemini-web";
// The second program (github.com/Sophomoresty/gemini-web2api, MIT, one Python file): chat and tools through
// gemini.google.com with NO cookie needed (anonymous), or with one for the account's own models. It has no
// cookie rotation of its own, which is what ended every cookie session of the first program within the hour.
export const GEMINI_WEB2API_PRESET = "gemini-web2api";
export const GEMINI_WEB3_PRESET = "gemini-web3";
export const isGeminiWebPreset = (id) => id === GEMINI_WEB_PRESET || id === GEMINI_WEB2API_PRESET || id === GEMINI_WEB3_PRESET;
export const GEMINI_WEB_FIRST_PORT = 4990;
const PORT_RANGE = 40;
const BIN_NAME = "gemini-web-to-api";

/** The Cookie header must carry both session cookies Gemini Web needs (the program refuses it otherwise). */
export function cookieProblem(cookie) {
  const text = String(cookie || "");
  if (!text.trim()) return tr("کوکی خالی است");
  if (/[\r\n]/.test(text)) return tr("کوکی باید یک خط باشد");
  if (!/(?:^|;\s*)__Secure-1PSID=/.test(text)) return tr("کوکی __Secure-1PSID ندارد");
  if (!/(?:^|;\s*)__Secure-1PSIDTS=/.test(text)) return tr("کوکی __Secure-1PSIDTS ندارد");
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

export const geminiWebBaseUrl = (port, preset = GEMINI_WEB_PRESET) => `http://127.0.0.1:${port}${preset === GEMINI_WEB2API_PRESET || preset === GEMINI_WEB3_PRESET ? "/v1" : "/openai/v1"}`;

/** The system Chromium the browser engine drives: CHROMIUM_PATH, or the Debian package's name. Null when none is installed. */
export function findChromium({ env = process.env } = {}) {
  return (
    [env.CHROMIUM_PATH, "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean).find((p) => {
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }) || null
  );
}

/** The sidecar program of the browser engine (same folder as this file). */
export const browserSidecarScript = () => path.join(path.dirname(fileURLToPath(import.meta.url)), "gemini-browser.mjs");

/** Where the Python program is: GEMINI_WEB2API_DIR, the image's /opt copy, or <data>/gemini-web2api. Null when none exists. */
export function findWeb2apiDir({ dataDir, env = process.env } = {}) {
  const candidates = [env.GEMINI_WEB2API_DIR, "/opt/gemini-web2api", dataDir ? path.join(dataDir, "gemini-web2api") : null].filter(Boolean);
  return candidates.find((d) => fs.existsSync(path.join(d, "gemini_web2api.py"))) || null;
}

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

/**
 * One request at a time with a random 1.5–4 s gap: the program's own README suggests exactly this for a session
 * Gemini Web starts treating as bot traffic, and an agent that loops over tools sends bursts (every session of
 * 2026-12-06/07 ended not long after image attempts). GRIFFIN_GEMINI_WEB_MAX_CONCURRENT, _MIN_GAP_MS and
 * _MAX_GAP_MS change it; 0 turns a limit off.
 */
export function pacingEnv(env = process.env) {
  const num = (name, fallback) => {
    const n = Number(env[name]);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  };
  const min = num("GRIFFIN_GEMINI_WEB_MIN_GAP_MS", 1500);
  return {
    GEMINI_MAX_CONCURRENT: String(num("GRIFFIN_GEMINI_WEB_MAX_CONCURRENT", 1)),
    GEMINI_MIN_GAP_MS: String(min),
    GEMINI_MAX_GAP_MS: String(Math.max(min, num("GRIFFIN_GEMINI_WEB_MAX_GAP_MS", 4000))),
  };
}

/**
 * Minutes between the program's own cookie rotations. Its default is 24 h; a session that was never rotated
 * stopped being accepted for a NEW start within about three hours (2026-12-06: the header pasted at 14:10 worked
 * for three starts until 14:26 and was refused at 17:10, even with the session the program had saved), so the
 * default here is 60. GRIFFIN_GEMINI_WEB_REFRESH_MIN changes it (never below 10: the program's own floor).
 */
export function refreshMinutes(env = process.env) {
  const n = Number(env.GRIFFIN_GEMINI_WEB_REFRESH_MIN);
  return Number.isFinite(n) && n > 0 ? Math.max(10, Math.floor(n)) : 60;
}

/**
 * A proxy only for this account's copy of the program ("" = none set: the copy inherits the machine's own
 * HTTPS_PROXY, as before; "direct" = no proxy at all). The program is a separate process, so the proxy reaches
 * nothing else: Claude and the rest of the app keep the machine's exit (owner 2026-12-07).
 */
export function proxyProblem(value) {
  const v = String(value ?? "").trim();
  if (!v || v === "direct") return null;
  try {
    const u = new URL(v);
    if (!["http:", "https:", "socks5:", "socks5h:"].includes(u.protocol)) return tr("پراکسی باید http، https یا socks5 باشد");
    if (!u.hostname) return tr("آدرس پراکسی میزبان ندارد");
    return null;
  } catch {
    return tr("آدرس پراکسی درست نیست");
  }
}

/** The proxy URL with its password hidden, safe to show or log. */
export function proxyLabel(value) {
  const v = String(value ?? "").trim();
  if (!v) return "";
  if (v === "direct") return "direct";
  try {
    const u = new URL(v);
    return `${u.protocol}//${u.username ? "***@" : ""}${u.host}`;
  } catch {
    return "";
  }
}

const fingerprint = (cookie, user, proxy = "") => crypto.createHash("sha256").update(`${user}\n${proxy}\n${cookie}`).digest("hex").slice(0, 16);

/**
 * accounts(): [{ id, port, cookie, authUser, proxy }] — the accounts that should have a copy running.
 * spawnImpl is for tests. The returned object's sync() is cheap and safe to call after every account change.
 */
export function createGeminiWebSidecars({ accounts, bin, web2apiDir = null, chromium = null, dataDir, log = console, spawnImpl = spawn, env = process.env } = {}) {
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

  function start({ id, port, cookie, authUser, proxy, impl, timezone }) {
    const home = path.join(dataDir, "gemini-web", id);
    fs.mkdirSync(path.join(home, ".cookies"), { recursive: true, mode: 0o700 });
    // The program's own log (it never prints a cookie) goes to a file next to its session so a refused rotation
    // or a lost session can be read afterwards; cut at 2 MB on each start.
    const logPath = path.join(home, "gemini-web.log");
    try {
      if (fs.statSync(logPath).size > 2_000_000) fs.truncateSync(logPath, 0);
    } catch {
      /* no log yet */
    }
    let logFd = null;
    try {
      logFd = fs.openSync(logPath, "a", 0o600);
    } catch {
      /* the pipes below still keep the last lines */
    }
    const py = impl === "py";
    let command = bin;
    let args = [];
    if (py) {
      // The Python program reads a JSON config and (for the account's own models) a cookie file: both live in the
      // account's own folder, 0600; the cookie file is removed when the account has no cookie.
      const cookieFile = path.join(home, "cookie.txt");
      if (cookie) fs.writeFileSync(cookieFile, `${cookie}\n`, { mode: 0o600 });
      else fs.rmSync(cookieFile, { force: true });
      const configPath = path.join(home, "config.json");
      fs.writeFileSync(
        configPath,
        JSON.stringify({ port, host: "127.0.0.1", api_keys: [], cookie_file: cookie ? cookieFile : null, auth_user: authUser || null, proxy: proxy && proxy !== "direct" ? proxy : null, temporary_chats: true, log_requests: false }),
        { mode: 0o600 },
      );
      command = "python3";
      args = [path.join(web2apiDir, "gemini_web2api.py"), "--config", configPath];
    } else if (impl === "browser") {
      // The browser engine: a Node program driving the system Chromium (gemini-browser.mjs). Same files as the Python one.
      const cookieFile = path.join(home, "cookie.txt");
      fs.writeFileSync(cookieFile, `${cookie}\n`, { mode: 0o600 });
      const configPath = path.join(home, "config.json");
      fs.writeFileSync(
        configPath,
        JSON.stringify({ port, host: "127.0.0.1", cookie_file: cookieFile, profile_dir: path.join(home, "profile"), auth_user: authUser || null, proxy: proxy || "direct", timezone: timezone || null }),
        { mode: 0o600 },
      );
      command = process.execPath;
      args = [browserSidecarScript(), "--config", configPath];
    }
    const child = spawnImpl(command, args, {
      cwd: home,
      stdio: ["ignore", logFd ?? "pipe", logFd ?? "pipe"],
      env: {
        PATH: env.PATH || "/usr/bin:/bin",
        HOME: home,
        // Only what the program needs; the rest of this process's secrets stay out.
        ...(proxy === "direct" || impl === "browser"
          ? {}
          : proxy
            ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy }
            : { ...(env.HTTPS_PROXY ? { HTTPS_PROXY: env.HTTPS_PROXY } : {}), ...(env.HTTP_PROXY ? { HTTP_PROXY: env.HTTP_PROXY } : {}) }),
        NO_PROXY: "127.0.0.1,localhost",
        PORT: String(port),
        // Loopback only (audit 2026-12): a sidecar that reads HOST must not listen on every interface.
        HOST: "127.0.0.1",
        APP_ENV: "production",
        ...(impl === "browser" ? { CHROMIUM_PATH: chromium || "" } : {}),
        ...(py || impl === "browser"
          ? {}
          : {
              GEMINI_COOKIES: cookie,
              GEMINI_AUTH_USER: authUser || "",
              GEMINI_REFRESH_INTERVAL: String(refreshMinutes(env)),
              GEMINI_MAX_RETRIES: "3",
              ...pacingEnv(env),
              RATE_LIMIT_ENABLED: "false",
            }),
      },
    });
    const entry = { child, port, fp: fingerprint(cookie, authUser, `${proxy}\n${impl || ""}\n${timezone || ""}`), stopping: false };
    running.set(id, entry);
    const tail = [];
    const keep = (buf) => {
      for (const line of String(buf).split("\n")) if (line.trim()) tail.push(line.slice(0, 300));
      while (tail.length > 20) tail.shift();
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("exit", (code, signal) => {
      if (logFd !== null) {
        try {
          fs.closeSync(logFd);
        } catch {
          /* closed */
        }
      }
      if (running.get(id) === entry) running.delete(id);
      if (!entry.stopping) {
        if (!tail.length) {
          try {
            tail.push(...fs.readFileSync(logPath, "utf8").trim().split("\n").slice(-3).map((l) => l.slice(0, 300)));
          } catch {
            /* no file */
          }
        }
        log.warn?.(`[gemini-web] ${id} exited (${signal || code}); last: ${tail.slice(-3).join(" | ").replace(/__Secure-\w+=[^;\s]+/g, "[cookie]")}`);
      }
    });
    child.on("error", (error) => log.warn?.(`[gemini-web] ${id}: ${error.message}`));
  }

  return {
    /** Bring the running copies in line with accounts(). Returns { started, stopped, missingBinary }. */
    sync() {
      const wanted = new Map();
      for (const a of accounts() || []) {
        if (!a?.id || !a.port || proxyProblem(a.proxy)) continue;
        // The Python program also runs without a cookie (anonymous); the Go one cannot.
        if (a.impl === "py" ? a.cookie && cookieProblem(a.cookie) : cookieProblem(a.cookie)) continue;
        wanted.set(a.id, a);
      }
      const result = { started: [], stopped: [], missingBinary: false };
      for (const id of [...running.keys()]) {
        const w = wanted.get(id);
        if (!w || running.get(id).port !== w.port || running.get(id).fp !== fingerprint(w.cookie, w.authUser, `${w.proxy}\n${w.impl || ""}\n${w.timezone || ""}`)) {
          stop(id);
          result.stopped.push(id);
        }
      }
      for (const [id, a] of wanted) {
        if (running.has(id)) continue;
        if (a.impl === "py" ? !web2apiDir : a.impl === "browser" ? !chromium : !bin) {
          result.missingBinary = true;
          continue;
        }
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
