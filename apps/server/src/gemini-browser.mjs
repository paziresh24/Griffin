// Gemini Web through a real (headless) Chromium: the engine "Gemini Web 3 (مرورگر)".
//
// Why a browser: the current Gemini Web sends a message over a BrowserChannel to geminiweb-pa.clients6.google.com/v1/processSession,
// with a ~1.1 KB anti-abuse token that the page's own JavaScript builds. The older StreamGenerate path (the Go program and
// gemini-web2api) answers "I encountered an error" on accounts moved to the new web. A browser runs that JavaScript for us.
//
// This file is both the sidecar program (`node gemini-browser.mjs --config <config.json>`, an OpenAI-compatible
// /v1/models + /v1/chat/completions on 127.0.0.1:<port>) and the place of its pure helpers (tested in test/gemini-browser.test.mjs).
//
// Egress: Chromium cannot do SOCKS5 with a user name, and must never go out directly. So a tiny local HTTP CONNECT relay
// forwards every connection through the account's own SOCKS5 proxy; with no proxy configured the program refuses to start a
// page (the caller decides "direct").
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

/** Thrown when Google shows the signed-out page or redirects to accounts.google.com: maps to HTTP 401 (no retries). */
export class AuthError extends Error {
  constructor(message = "Gemini Web session expired (signed out) — please paste a fresh cookie") {
    super(message);
    this.name = "AuthError";
    this.status = 401;
    this.code = "cookie_expired";
  }
}

export const cookieSeedHash = (cookie) => crypto.createHash("sha256").update(String(cookie || "")).digest("hex").slice(0, 16);

/** Remove stale Chromium singleton locks left behind by an unclean container/process kill. */
export function cleanChromiumLocks(profileDir) {
  for (const name of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) {
    try {
      fs.rmSync(path.join(profileDir, name), { force: true });
    } catch {
      /* best effort */
    }
  }
}

export function shouldSeedProfile(profileDir, cookie) {
  const hash = cookieSeedHash(cookie);
  try {
    return fs.readFileSync(path.join(profileDir, ".seed-hash"), "utf8").trim() !== hash;
  } catch {
    return true;
  }
}

export function markProfileSeeded(profileDir, cookie) {
  fs.writeFileSync(path.join(profileDir, ".seed-hash"), `${cookieSeedHash(cookie)}\n`, { mode: 0o600 });
}

// ── model picks ────────────────────────────────────────────────────────────────────────────────────────────────
// The mode picker of Gemini Web lists "4 Hydrogen / Neon / Carbon" (and Auto). Names here are what clients ask for.
export const BROWSER_MODELS = {
  "gemini-auto": { label: "Auto", match: /^auto\b/i, desc: "Auto" },
  "gemini-4-hydrogen": { label: "4 Hydrogen", match: /hydrogen/i, desc: "Gemini 4 Hydrogen (Everyday help)" },
  "gemini-4-neon": { label: "4 Neon", match: /neon/i, desc: "Gemini 4 Neon (Deeper analysis)" },
  "gemini-4-carbon": { label: "4 Carbon", match: /carbon/i, desc: "Gemini 4 Carbon (Code & complex work)" },
};
export const DEFAULT_BROWSER_MODEL = "gemini-auto";

/** "a=1; b=2" -> [{ name, value }] (values may contain "="). Order kept; empty names dropped. */
export function parseCookieHeader(header) {
  const out = [];
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const name = part.slice(0, i).trim();
    if (name) out.push({ name, value: part.slice(i + 1).trim() });
  }
  return out;
}

/** Playwright cookies for google.com from a Cookie header. */
export function cookiesForContext(header) {
  return parseCookieHeader(header).map(({ name, value }) => ({ name, value, domain: ".google.com", path: "/", secure: true, httpOnly: false, sameSite: "None" }));
}

/** OpenAI chat messages -> one prompt text for the web box (system first, then the turns). */
export function messagesToPrompt(messages) {
  const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (typeof p === "string" ? p : p?.type === "text" || typeof p?.text === "string" ? p.text : "")).join("") : "");
  const system = [];
  const turns = [];
  for (const m of messages || []) {
    const t = text(m?.content).trim();
    if (!t) continue;
    if (m.role === "system" || m.role === "developer") system.push(t);
    else turns.push({ role: m.role === "assistant" ? "assistant" : "user", t });
  }
  if (!system.length && turns.length === 1) return turns[0].t;
  const lines = [];
  if (system.length) lines.push(`[Instructions]\n${system.join("\n\n")}`);
  for (const x of turns) lines.push(`${x.role === "assistant" ? "[Assistant]" : "[User]"}\n${x.t}`);
  return lines.join("\n\n");
}

/** Text gone quiet for `quiet` polls in a row, and not "working" -> done. */
export function isStable(history, quiet = 3) {
  if (history.length < quiet) return false;
  const tail = history.slice(-quiet);
  return tail[0].length > 0 && tail.every((t) => t === tail[0]);
}

export function parseProxy(url) {
  if (!url || url === "direct") return null;
  const u = new URL(url);
  if (!/^socks5h?:$/.test(u.protocol)) throw new Error("only socks5 proxies are supported");
  return { host: u.hostname, port: Number(u.port) || 1080, user: decodeURIComponent(u.username || ""), pass: decodeURIComponent(u.password || "") };
}

// ── SOCKS5 client + local CONNECT relay ───────────────────────────────────────────────────────────────────────────
function socksConnect(proxy, host, port) {
  return new Promise((resolve, reject) => {
    const s = net.connect(proxy.port, proxy.host);
    let step = "greet";
    let buf = Buffer.alloc(0);
    const fail = (e) => {
      s.destroy();
      reject(e instanceof Error ? e : new Error(String(e)));
    };
    s.setTimeout(20_000, () => fail(new Error("proxy timeout")));
    s.on("error", fail);
    s.on("connect", () => s.write(Buffer.from(proxy.user ? [5, 2, 0, 2] : [5, 1, 0])));
    s.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (step === "greet") {
        if (buf.length < 2) return;
        const method = buf[1];
        buf = buf.subarray(2);
        if (method === 2) {
          const u = Buffer.from(proxy.user);
          const p = Buffer.from(proxy.pass);
          s.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
          step = "auth";
        } else if (method === 0) {
          sendConnect();
        } else return fail(new Error("proxy refused our login method"));
      }
      if (step === "auth") {
        if (buf.length < 2) return;
        if (buf[1] !== 0) return fail(new Error("proxy login refused"));
        buf = buf.subarray(2);
        sendConnect();
      }
      if (step === "reply") {
        if (buf.length < 4) return;
        if (buf[1] !== 0) return fail(new Error(`proxy connect failed (${buf[1]})`));
        const need = buf[3] === 1 ? 10 : buf[3] === 4 ? 22 : buf[3] === 3 ? 7 + buf[4] : 10;
        if (buf.length < need) return;
        s.setTimeout(0);
        s.removeAllListeners("data");
        s.removeListener("error", fail);
        const rest = buf.subarray(need);
        resolve({ socket: s, rest });
      }
    });
    function sendConnect() {
      const h = Buffer.from(host);
      s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([port >> 8, port & 255])]));
      step = "reply";
    }
  });
}

/** Local HTTP CONNECT proxy on 127.0.0.1:<random>, every tunnel through the SOCKS5 proxy. */
export function startRelay(proxy) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      res.writeHead(405);
      res.end("CONNECT only");
    });
    server.on("connect", async (req, clientSocket, head) => {
      clientSocket.on("error", () => {});
      try {
        const [host, p] = String(req.url).split(/:(?=\d+$)/);
        const { socket, rest } = await socksConnect(proxy, host, Number(p) || 443);
        socket.on("error", () => clientSocket.destroy());
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head?.length) socket.write(head);
        if (rest?.length) clientSocket.write(rest);
        socket.pipe(clientSocket);
        clientSocket.pipe(socket);
        clientSocket.on("close", () => socket.destroy());
        socket.on("close", () => clientSocket.destroy());
      } catch {
        clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ port: server.address().port, close: () => server.close() }));
  });
}

// ── the browser session ───────────────────────────────────────────────────────────────────────────────────────────
export async function loadPlaywright(env = process.env) {
  const candidates = [env.PLAYWRIGHT_CORE_PATH, "playwright-core", "/root/.griffin/browser/node_modules/playwright-core"].filter(Boolean);
  let last;
  for (const c of candidates) {
    try {
      const m = await import(c.startsWith("/") ? pathToFileURL(c.endsWith(".js") || c.endsWith(".mjs") ? c : path.join(c, "index.js")).href : c);
      return m.chromium || m.default?.chromium;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`playwright-core is not installed (${last?.message || "?"})`);
}

export const DEFAULT_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

export function createBrowserSession({ proxyUrl, cookie, authUser, executablePath, profileDir = null, keepaliveMs = 0, userAgent = DEFAULT_USER_AGENT, timezoneId = "Europe/Dublin", log = () => {}, env = process.env, timeoutMs = 180_000 }) {
  let relay = null;
  let browser = null;
  let context = null;
  let queue = Promise.resolve();
  let lastActivityAt = 0;
  let lastSignedIn = null;
  const prefix = authUser ? `/u/${encodeURIComponent(authUser)}` : "";

  function enqueue(fn) {
    const job = queue.then(fn);
    queue = job.catch(() => {});
    return job;
  }

  async function ensure() {
    if (context) return context;
    const direct = proxyUrl === "direct";
    const proxy = direct ? null : parseProxy(proxyUrl);
    if (!proxy && !direct) throw new Error("this engine needs a socks5 proxy (or the explicit value \"direct\")");
    if (proxy) relay = relay || (await startRelay(proxy));
    const chromium = await loadPlaywright(env);
    const launchArgs = ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run", "--disable-blink-features=AutomationControlled", ...(relay ? [`--proxy-server=http://127.0.0.1:${relay.port}`] : [])];
    const contextOpts = {
      locale: "en-US",
      timezoneId,
      userAgent,
      viewport: { width: 1366, height: 800 },
      extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" },
    };
    if (profileDir) {
      // Persistent Chromium profile keeps Google's rotated session cookies (__Secure-1PSIDTS, SIDCC, SOCS) across
      // restarts. Only re-seed from cookie.txt when the user actually provided a new cookie (different hash).
      fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      cleanChromiumLocks(profileDir);
      const needSeed = shouldSeedProfile(profileDir, cookie);
      context = await chromium.launchPersistentContext(profileDir, {
        executablePath,
        headless: true,
        ignoreDefaultArgs: ["--enable-automation"],
        args: launchArgs,
        ...contextOpts,
      });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => undefined });
      });
      if (needSeed) {
        await context.clearCookies().catch(() => {});
        await context.addCookies(cookiesForContext(cookie));
        markProfileSeeded(profileDir, cookie);
      }
      context.on("close", () => {
        context = null;
      });
      return context;
    }
    browser = await chromium.launch({
      executablePath,
      headless: true,
      ignoreDefaultArgs: ["--enable-automation"],
      args: launchArgs,
    });
    context = await browser.newContext(contextOpts);
    // What a real desktop Chrome shows: no webdriver flag.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    });
    await context.addCookies(cookiesForContext(cookie));
    browser.on("disconnected", () => {
      browser = null;
      context = null;
    });
    return context;
  }

  /** EU exits (e.g. Dublin) can show Google's GDPR overlay which makes the background inert and blocks clicks. */
  async function dismissConsent(page) {
    const btn = page
      .locator('[data-test-id="accept-button"]')
      .or(page.getByRole("button", { name: /^accept all$/i }))
      .first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click({ timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(800);
    }
  }

  /** Signed-out Gemini still serves HTTP 200 on /app (anonymous mode); detect it explicitly instead of timing out on mode picker. */
  async function isSignedOut(page) {
    if (/accounts\.google\.com/.test(page.url())) return true;
    const checks = [
      page.locator('[data-test-id="sign-in-button"]').first(),
      page.getByRole("link", { name: /^sign in$/i }).first(),
      page.getByRole("button", { name: /^sign in$/i }).first(),
      page.getByText(/sign in to save activity/i).first(),
    ];
    for (const loc of checks) {
      if (await loc.isVisible().catch(() => false)) return true;
    }
    return false;
  }

  async function openApp(page) {
    await page.goto(`https://gemini.google.com${prefix}/app`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    if (/accounts\.google\.com/.test(page.url())) {
      lastSignedIn = false;
      throw new AuthError();
    }
    await page
      .locator('[role="textbox"], [data-test-id="accept-button"], [data-test-id="sign-in-button"]')
      .first()
      .waitFor({ timeout: 30_000 })
      .catch(() => {});
    await dismissConsent(page);
    if (await isSignedOut(page)) {
      lastSignedIn = false;
      throw new AuthError();
    }
    const box = page.getByRole("textbox", { name: /prompt/i }).first();
    await box.waitFor({ timeout: 30_000 });
    await dismissConsent(page);
    if (await isSignedOut(page)) {
      lastSignedIn = false;
      throw new AuthError();
    }
    lastSignedIn = true;
    lastActivityAt = Date.now();
    return box;
  }

  async function chooseModel(page, model) {
    const pick = BROWSER_MODELS[model];
    if (!pick) throw new Error(`unknown model ${model}`);
    if (model === DEFAULT_BROWSER_MODEL) return;
    const picker = page
      .locator('[data-test-id="bard-mode-menu-button"]')
      .or(page.getByRole("button", { name: /mode picker/i }))
      .first();
    try {
      await picker.waitFor({ state: "visible", timeout: 15_000 });
    } catch (e) {
      await dismissConsent(page);
      if (await isSignedOut(page)) {
        lastSignedIn = false;
        throw new AuthError();
      }
      throw e;
    }
    const current = `${(await picker.getAttribute("aria-label").catch(() => "")) || ""} ${(await picker.innerText().catch(() => "")) || ""}`;
    if (pick.match.test(current)) return;
    await picker.click({ timeout: 20_000 });
    const item = page.getByRole("menuitemradio").or(page.getByRole("menuitem")).or(page.getByRole("option")).filter({ hasText: pick.match }).first();
    await item.waitFor({ state: "visible", timeout: 10_000 });
    const disabled = (await item.getAttribute("aria-disabled").catch(() => null)) === "true" || (await item.isDisabled().catch(() => false));
    if (disabled) {
      if (await isSignedOut(page)) {
        lastSignedIn = false;
        throw new AuthError();
      }
      throw new Error(`model ${model} is unavailable on this Gemini account`);
    }
    await item.click({ timeout: 15_000 });
  }

  async function runSessionCheck() {
    const ctx = await ensure();
    const page = await ctx.newPage();
    try {
      await openApp(page);
      // Give Google's background RotateCookiesPage a moment to refresh __Secure-1PSIDTS into the persistent profile.
      await page.waitForTimeout(3_000);
      if (await isSignedOut(page)) {
        lastSignedIn = false;
        throw new AuthError();
      }
      lastSignedIn = true;
      lastActivityAt = Date.now();
      return { ok: true, signedIn: true };
    } finally {
      await page.close().catch(() => {});
    }
  }

  async function run({ model, prompt }) {
    const ctx = await ensure();
    const page = await ctx.newPage();
    try {
      const box = await openApp(page);
      // Keep the account's history clean: a temporary chat when the page offers one.
      const temp = page.getByRole("button", { name: /turn on temporary chat/i }).first();
      if (await temp.count()) await temp.click({ timeout: 5_000 }).catch(() => {});
      await chooseModel(page, model);
      await box.click();
      await box.fill(prompt);
      await page.keyboard.press("Enter");
      const deadline = Date.now() + timeoutMs;
      const history = [];
      const resp = page.locator("model-response, [data-test-id='model-response'], message-content").last();
      while (Date.now() < deadline) {
        await page.waitForTimeout(1500);
        const working = await page.getByRole("button", { name: /stop (response|generating)/i }).count();
        const text = (await resp.innerText({ timeout: 2_000 }).catch(() => "")).trim();
        history.push(working ? `${text}\u0000working` : text);
        if (!working && isStable(history, 3)) {
          lastActivityAt = Date.now();
          return text;
        }
      }
      throw new Error("timed out waiting for Gemini's answer");
    } finally {
      await page.close().catch(() => {});
    }
  }

  let keepaliveTimer = null;
  if (keepaliveMs > 0) {
    keepaliveTimer = setInterval(() => {
      if (lastSignedIn === false) return;
      if (Date.now() - lastActivityAt < Math.max(60_000, keepaliveMs - 120_000)) return;
      enqueue(() => runSessionCheck()).catch((e) => log(`keepalive failed: ${e.message}`));
    }, keepaliveMs);
    keepaliveTimer.unref?.();
  }

  return {
    /** One at a time per account: the page, the token and the quota are the account's. */
    ask(args) {
      return enqueue(() => run(args));
    },
    checkSession() {
      return enqueue(() => runSessionCheck());
    },
    async close() {
      if (keepaliveTimer) clearInterval(keepaliveTimer);
      await (browser || context)?.close().catch(() => {});
      browser = null;
      context = null;
      relay?.close();
    },
  };
}

// ── the sidecar HTTP server ────────────────────────────────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on("data", (c) => {
      n += c.length;
      if (n > 8_000_000) reject(new Error("body too large"));
      else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createServer({ session, log = () => {} }) {
  const send = (res, status, obj) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      if (req.method === "GET" && (url.pathname === "/v1/models" || url.pathname === "/models")) {
        return send(res, 200, { object: "list", data: Object.entries(BROWSER_MODELS).map(([id, m]) => ({ id, object: "model", created: 1700000000, owned_by: "google", description: m.desc })) });
      }
      if (req.method === "GET" && (url.pathname === "/healthz" || url.pathname === "/")) {
        if (url.searchParams.get("check") === "session" && typeof session.checkSession === "function") {
          try {
            const info = await session.checkSession();
            return send(res, 200, { ok: true, signedIn: true, ...info });
          } catch (e) {
            const isAuth = e?.status === 401 || e?.code === "cookie_expired";
            log(`session check failed: ${e.message}`);
            return send(res, isAuth ? 401 : 502, {
              ok: false,
              ...(isAuth ? { signedIn: false } : {}),
              error: {
                message: String(e?.message || e).slice(0, 300),
                ...(isAuth ? { type: "authentication_error", code: "cookie_expired" } : {}),
              },
            });
          }
        }
        return send(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        const body = JSON.parse((await readBody(req)) || "{}");
        const model = BROWSER_MODELS[body.model] ? body.model : DEFAULT_BROWSER_MODEL;
        const prompt = messagesToPrompt(body.messages);
        if (!prompt) return send(res, 400, { error: { message: "empty prompt" } });
        let text;
        try {
          text = await session.ask({ model, prompt });
        } catch (e) {
          log(`ask failed: ${e.message}`);
          const isAuth = e?.status === 401 || e?.code === "cookie_expired";
          return send(res, isAuth ? 401 : 502, {
            error: {
              message: isAuth ? String(e.message).slice(0, 300) : `upstream error: ${String(e.message).slice(0, 300)}`,
              ...(isAuth ? { type: "authentication_error", code: "cookie_expired" } : {}),
            },
          });
        }
        const id = `chatcmpl-${Math.random().toString(16).slice(2, 14)}`;
        const created = Math.floor(Date.now() / 1000);
        const usage = { prompt_tokens: Math.ceil(prompt.length / 4), completion_tokens: Math.ceil(text.length / 4), total_tokens: Math.ceil((prompt.length + text.length) / 4) };
        if (body.stream) {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
          const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: body.model || model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
          res.write(chunk({ role: "assistant", content: "" }));
          res.write(chunk({ content: text }));
          res.write(chunk({}, "stop"));
          return res.end("data: [DONE]\n\n");
        }
        return send(res, 200, { id, object: "chat.completion", created, model: body.model || model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage });
      }
      return send(res, 404, { error: { message: "not found" } });
    } catch (e) {
      return send(res, 500, { error: { message: String(e.message || e).slice(0, 300) } });
    }
  });
}

// ── entrypoint ─────────────────────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const i = process.argv.indexOf("--config");
  const cfg = JSON.parse(fs.readFileSync(process.argv[i + 1], "utf8"));
  const cookie = cfg.cookie_file && fs.existsSync(cfg.cookie_file) ? fs.readFileSync(cfg.cookie_file, "utf8").trim() : "";
  if (!cookie) throw new Error("this engine needs the account's cookie");
  const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
  const profileDir = cfg.profile_dir || path.join(path.dirname(cfg.cookie_file), "profile");
  const keepaliveMs = Number.isFinite(Number(cfg.keepalive_ms)) ? Number(cfg.keepalive_ms) : 10 * 60_000;
  const session = createBrowserSession({ proxyUrl: cfg.proxy, cookie, authUser: cfg.auth_user, profileDir, keepaliveMs, executablePath: process.env.CHROMIUM_PATH || undefined, ...(cfg.timezone ? { timezoneId: cfg.timezone } : {}), log });
  const server = createServer({ session, log });
  server.listen(cfg.port, cfg.host || "127.0.0.1", () => log(`gemini-browser on ${cfg.host || "127.0.0.1"}:${cfg.port}`));
  const stop = () => session.close().finally(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(String(e.message || e));
    process.exit(1);
  });
}
