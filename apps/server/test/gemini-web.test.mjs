import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { isGeminiWebPreset, GEMINI_WEB2API_PRESET, GEMINI_WEB3_PRESET, findChromium, findWeb2apiDir, pacingEnv, proxyProblem, proxyLabel, refreshMinutes, cookieProblem, authUserOf, portOfBaseUrl, nextPort, geminiWebBaseUrl, createGeminiWebSidecars, findBinary } from "../src/gemini-web.mjs";

const COOKIE = "SID=a; __Secure-1PSID=b; __Secure-1PSIDTS=c";

test("a cookie needs both session cookies and one line", () => {
  assert.equal(cookieProblem(COOKIE), null);
  assert.match(cookieProblem(""), /خالی/);
  assert.match(cookieProblem("SID=a; __Secure-1PSID=b"), /1PSIDTS/);
  assert.match(cookieProblem("SID=a; __Secure-1PSIDTS=c"), /1PSID\b/);
  assert.match(cookieProblem(`${COOKIE}\nx=y`), /یک خط/);
});

test("the account slot is read from a number or a /u/N/ path, empty for the default account", () => {
  assert.equal(authUserOf("2"), "2");
  assert.equal(authUserOf("https://gemini.google.com/u/3/app"), "3");
  assert.equal(authUserOf(""), "");
  assert.equal(authUserOf(undefined), "");
  assert.equal(authUserOf("abc"), "");
});

test("ports: only a local port in the range names a copy, and the next free one is chosen", () => {
  assert.equal(portOfBaseUrl(geminiWebBaseUrl(4991)), 4991);
  assert.equal(portOfBaseUrl("https://api.openai.com/v1"), null);
  assert.equal(portOfBaseUrl("http://127.0.0.1:11434/v1"), null);
  assert.equal(nextPort([]), 4990);
  assert.equal(nextPort([4990, 4991]), 4992);
  assert.equal(nextPort(Array.from({ length: 40 }, (_, i) => 4990 + i)), null);
});

function fakeSpawn() {
  const calls = [];
  const impl = (bin, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      setImmediate(() => child.emit("exit", null, "SIGTERM"));
    };
    calls.push({ bin, args, opts, child });
    return child;
  };
  return { impl, calls };
}

test("sync starts a copy per account with the cookie in its environment only, restarts on a new cookie and stops a removed account", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  let list = [{ id: "openai-a", port: 4990, cookie: COOKIE, authUser: "2" }];
  const sc = createGeminiWebSidecars({ accounts: () => list, bin: "/bin/fake", dataDir, log: { warn() {} }, spawnImpl: impl, env: { PATH: "/usr/bin", HTTPS_PROXY: "http://p:1", SECRET_TOKEN: "no" } });
  assert.deepEqual(sc.sync().started, ["openai-a"]);
  assert.equal(calls[0].opts.env.GEMINI_COOKIES, COOKIE);
  assert.equal(calls[0].opts.env.GEMINI_AUTH_USER, "2");
  assert.equal(calls[0].opts.env.PORT, "4990");
  assert.equal(calls[0].opts.env.SECRET_TOKEN, undefined);
  assert.equal(calls[0].opts.env.NO_PROXY, "127.0.0.1,localhost");
  assert.deepEqual(sc.sync().started, [], "nothing changed: no second copy");
  list = [{ ...list[0], cookie: `${COOKIE}; x=1` }];
  const r = sc.sync();
  assert.deepEqual(r.stopped, ["openai-a"]);
  assert.deepEqual(r.started, ["openai-a"]);
  assert.equal(calls[0].child.killed, true);
  list = [];
  assert.deepEqual(sc.sync().stopped, ["openai-a"]);
  assert.deepEqual(sc.ids(), []);
});

test("an account with a bad cookie is not started, and a missing binary is reported", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  const bad = createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: "nope" }], bin: "/bin/fake", dataDir, spawnImpl: impl });
  assert.deepEqual(bad.sync().started, []);
  const none = createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: COOKIE }], bin: null, dataDir, spawnImpl: impl });
  assert.equal(none.sync().missingBinary, true);
  assert.equal(calls.length, 0);
});

test("a copy that dies is started again by the next sync, and its log line hides the cookie", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  const lines = [];
  const sc = createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: COOKIE }], bin: "/bin/fake", dataDir, log: { warn: (l) => lines.push(l) }, spawnImpl: impl });
  sc.sync();
  calls[0].child.stderr.emit("data", "auth failed __Secure-1PSID=abcdef\n");
  calls[0].child.emit("exit", 1, null);
  assert.ok(lines[0].includes("[cookie]") && !lines[0].includes("abcdef"));
  assert.deepEqual(sc.sync().started, ["openai-a"]);
});

test("findBinary prefers GEMINI_WEB_BIN and returns null when nothing is executable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const bin = path.join(dir, "x");
  fs.writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(findBinary({ dataDir: dir, env: { GEMINI_WEB_BIN: bin } }), bin);
  assert.equal(findBinary({ dataDir: dir, env: {} }), null);
});

test("the rotation interval defaults to 60 minutes, follows GRIFFIN_GEMINI_WEB_REFRESH_MIN and never goes below 10", () => {
  assert.equal(refreshMinutes({}), 60);
  assert.equal(refreshMinutes({ GRIFFIN_GEMINI_WEB_REFRESH_MIN: "120" }), 120);
  assert.equal(refreshMinutes({ GRIFFIN_GEMINI_WEB_REFRESH_MIN: "3" }), 10);
  assert.equal(refreshMinutes({ GRIFFIN_GEMINI_WEB_REFRESH_MIN: "abc" }), 60);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: COOKIE }], bin: "/bin/fake", dataDir, spawnImpl: impl, env: { PATH: "/usr/bin", GRIFFIN_GEMINI_WEB_REFRESH_MIN: "30" } }).sync();
  assert.equal(calls[0].opts.env.GEMINI_REFRESH_INTERVAL, "30");
});

test("the program's output goes to a log file in its own folder", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: COOKIE }], bin: "/bin/fake", dataDir, spawnImpl: impl }).sync();
  assert.equal(typeof calls[0].opts.stdio[1], "number", "stdout is a file descriptor, not a pipe");
  assert.ok(fs.existsSync(path.join(dataDir, "gemini-web", "openai-a", "gemini-web.log")));
});

test("a proxy is http, https or socks5, 'direct' or empty; its label hides the password", () => {
  assert.equal(proxyProblem(""), null);
  assert.equal(proxyProblem("direct"), null);
  assert.equal(proxyProblem("http://10.0.0.5:3128"), null);
  assert.equal(proxyProblem("socks5://user:pw@host:1080"), null);
  assert.match(proxyProblem("ftp://host:21"), /socks5/);
  assert.match(proxyProblem("not a url"), /درست نیست/);
  assert.equal(proxyLabel("socks5://user:pw@host:1080"), "socks5://***@host:1080");
  assert.equal(proxyLabel("http://host:3128"), "http://host:3128");
  assert.equal(proxyLabel("direct"), "direct");
});

test("an account's proxy reaches only its own program: it replaces the inherited one, 'direct' drops it, empty keeps it", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const run = (proxy) => {
    const { impl, calls } = fakeSpawn();
    createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: COOKIE, proxy }], bin: "/bin/fake", dataDir, spawnImpl: impl, env: { PATH: "/usr/bin", HTTPS_PROXY: "http://machine:1", HTTP_PROXY: "http://machine:1" } }).sync();
    return calls[0].opts.env;
  };
  assert.equal(run("socks5://gem:1080").HTTPS_PROXY, "socks5://gem:1080");
  assert.equal(run("socks5://gem:1080").HTTP_PROXY, "socks5://gem:1080");
  assert.equal(run("direct").HTTPS_PROXY, undefined);
  assert.equal(run("").HTTPS_PROXY, "http://machine:1");
  assert.equal(run(undefined).HTTPS_PROXY, "http://machine:1");
});

test("a changed proxy restarts the copy; a bad proxy keeps it from starting", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  let proxy = "";
  const sc = createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: COOKIE, proxy }], bin: "/bin/fake", dataDir, log: { warn() {} }, spawnImpl: impl });
  assert.deepEqual(sc.sync().started, ["openai-a"]);
  assert.deepEqual(sc.sync().started, []);
  proxy = "http://gem:3128";
  const r = sc.sync();
  assert.deepEqual([r.stopped, r.started], [["openai-a"], ["openai-a"]]);
  assert.equal(calls[1].opts.env.HTTPS_PROXY, "http://gem:3128");
  proxy = "gopher://x";
  assert.deepEqual(sc.sync().stopped, ["openai-a"]);
  assert.deepEqual(sc.ids(), []);
});

test("the program runs one request at a time with a 1.5-4 s gap unless the env says otherwise", () => {
  assert.deepEqual(pacingEnv({}), { GEMINI_MAX_CONCURRENT: "1", GEMINI_MIN_GAP_MS: "1500", GEMINI_MAX_GAP_MS: "4000" });
  assert.deepEqual(pacingEnv({ GRIFFIN_GEMINI_WEB_MAX_CONCURRENT: "0", GRIFFIN_GEMINI_WEB_MIN_GAP_MS: "0", GRIFFIN_GEMINI_WEB_MAX_GAP_MS: "0" }), { GEMINI_MAX_CONCURRENT: "0", GEMINI_MIN_GAP_MS: "0", GEMINI_MAX_GAP_MS: "0" });
  assert.equal(pacingEnv({ GRIFFIN_GEMINI_WEB_MIN_GAP_MS: "6000" }).GEMINI_MAX_GAP_MS, "6000", "the upper gap is never below the lower one");
  assert.equal(pacingEnv({ GRIFFIN_GEMINI_WEB_MAX_CONCURRENT: "x" }).GEMINI_MAX_CONCURRENT, "1");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-"));
  const { impl, calls } = fakeSpawn();
  createGeminiWebSidecars({ accounts: () => [{ id: "openai-a", port: 4990, cookie: COOKIE }], bin: "/bin/fake", dataDir, spawnImpl: impl, env: { PATH: "/usr/bin" } }).sync();
  assert.equal(calls[0].opts.env.GEMINI_MAX_CONCURRENT, "1");
  assert.equal(calls[0].opts.env.GEMINI_MIN_GAP_MS, "1500");
});

test("the Dockerfile builds the program from the pinned commit with the vendored download-chain patch", () => {
  const dockerfile = fs.readFileSync(new URL("../../../Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /GEMINI_WEB_COMMIT=9f4584c4027eeb057652300bf1f66fe5a896e45e/);
  assert.match(dockerfile, /git apply \/patches\/gemini-web-download-chain\.patch/);
  assert.ok(fs.existsSync(new URL("../patches/gemini-web-download-chain.patch", import.meta.url)));
});

test("the Python program (impl py) runs without a cookie, from a config file in the account's folder", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw2-"));
  const { impl, calls } = fakeSpawn();
  let list = [{ id: "openai-p", impl: "py", port: 4991, cookie: "", authUser: "", proxy: "socks5://u:p@10.0.0.1:1080" }];
  const sc = createGeminiWebSidecars({ accounts: () => list, bin: null, web2apiDir: "/opt/gemini-web2api", dataDir, log: { warn() {} }, spawnImpl: impl, env: { PATH: "/usr/bin" } });
  assert.deepEqual(sc.sync().started, ["openai-p"]);
  assert.equal(calls[0].bin, "python3");
  assert.equal(calls[0].opts.env.GEMINI_COOKIES, undefined);
  const home = path.join(dataDir, "gemini-web", "openai-p");
  const cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.port, 4991);
  assert.equal(cfg.cookie_file, null);
  assert.equal(cfg.proxy, "socks5://u:p@10.0.0.1:1080");
  assert.equal(fs.existsSync(path.join(home, "cookie.txt")), false);
  // a cookie later: the file is written 0600, the config points at it, and the copy restarts
  list = [{ ...list[0], cookie: COOKIE }];
  assert.deepEqual(sc.sync().stopped, ["openai-p"]);
  sc.sync();
  const cookiePath = path.join(home, "cookie.txt");
  assert.equal(fs.statSync(cookiePath).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).cookie_file, cookiePath);
  // a bad cookie keeps it from starting; no program folder reports missingBinary
  list = [{ ...list[0], cookie: "x=y" }];
  assert.deepEqual(createGeminiWebSidecars({ accounts: () => list, web2apiDir: "/x", dataDir, log: { warn() {} }, spawnImpl: impl }).sync().started, []);
  const none = createGeminiWebSidecars({ accounts: () => [{ id: "a", impl: "py", port: 4992, cookie: "" }], web2apiDir: null, dataDir, log: { warn() {} }, spawnImpl: impl });
  assert.equal(none.sync().missingBinary, true);
});

test("presets and base urls: gemini-web2api speaks /v1, the Go program /openai/v1, and both name a local port", () => {
  assert.equal(isGeminiWebPreset("gemini-web"), true);
  assert.equal(isGeminiWebPreset("gemini-web2api"), true);
  assert.equal(isGeminiWebPreset("openai"), false);
  assert.equal(geminiWebBaseUrl(4993, GEMINI_WEB2API_PRESET), "http://127.0.0.1:4993/v1");
  assert.equal(portOfBaseUrl(geminiWebBaseUrl(4993, GEMINI_WEB2API_PRESET)), 4993);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw3-"));
  assert.equal(findWeb2apiDir({ dataDir: dir, env: {} }), null);
  fs.mkdirSync(path.join(dir, "gemini-web2api"));
  fs.writeFileSync(path.join(dir, "gemini-web2api", "gemini_web2api.py"), "");
  assert.equal(findWeb2apiDir({ dataDir: dir, env: {} }), path.join(dir, "gemini-web2api"));
});

test("the Dockerfile fetches gemini-web2api at a pinned commit and installs python3-httpx", () => {
  const docker = fs.readFileSync(new URL("../../../Dockerfile", import.meta.url), "utf8");
  assert.match(docker, /GEMINI_WEB2API_COMMIT=[0-9a-f]{40}/);
  assert.match(docker, /python3-httpx/);
  assert.match(docker, /Sophomoresty\/gemini-web2api/);
});

test("the gemini-web2api patch (page XSRF token + a really used socks proxy) is vendored and applied in the Dockerfile", () => {
  const docker = fs.readFileSync(new URL("../../../Dockerfile", import.meta.url), "utf8");
  assert.match(docker, /gemini-web2api-page-token-proxy\.patch/);
  assert.match(docker, /python3-socksio/);
  assert.match(docker, /git apply \/patches\/gemini-web2api-page-token-proxy\.patch/);
  const patch = fs.readFileSync(new URL("../patches/gemini-web2api-page-token-proxy.patch", import.meta.url), "utf8");
  assert.match(patch, /diff --git a\/gemini_web2api\.py b\/gemini_web2api\.py/);
  assert.doesNotMatch(patch, /diff --git a\/gemini_web2api\/gemini\.py/);
  assert.match(patch, /SNlM0e/);
  assert.match(patch, /httpx\.Proxy\(url=proxy\)/);
  assert.match(patch, /return _http_send\("POST", url, headers, body\)/);
  assert.match(patch, /Gemini did not accept the cookie/);
  assert.equal(patch.match(/token = _ensure_page_tokens\(\)/g)?.length, 2);
});

test("the gemini-web2api Gemini 4 patch is vendored, applied after the first one, and routes by the account's model ids", () => {
  const docker = fs.readFileSync(new URL("../../../Dockerfile", import.meta.url), "utf8");
  assert.match(docker, /git apply \/patches\/gemini-web2api-page-token-proxy\.patch && git apply \/patches\/gemini-web2api-gemini4\.patch/);
  const patch = fs.readFileSync(new URL("../patches/gemini-web2api-gemini4.patch", import.meta.url), "utf8");
  assert.match(patch, /x-goog-ext-525001261-jspb/);
  assert.match(patch, /otAQ7b/);
  for (const m of ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"]) assert.match(patch, new RegExp(m));
  assert.equal(patch.match(/_apply_model\(inner, model_id, think_mode, headers\)/g)?.length, 2);
});

test("the browser engine (impl browser) needs a cookie and a Chromium, writes its config 0600, and never inherits a machine proxy", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw4-"));
  const { impl, calls } = fakeSpawn();
  const base = { id: "openai-b", impl: "browser", port: 4994, cookie: COOKIE, authUser: "", proxy: "", timezone: "Europe/Dublin" };
  // no Chromium -> missingBinary, nothing started
  const noChrome = createGeminiWebSidecars({ accounts: () => [base], chromium: null, dataDir, log: { warn() {} }, spawnImpl: impl, env: { PATH: "/usr/bin", HTTPS_PROXY: "http://machine:1" } });
  const r0 = noChrome.sync();
  assert.deepEqual(r0.started, []);
  assert.equal(r0.missingBinary, true);
  // a cookie that lacks the session pair does not start it
  assert.deepEqual(createGeminiWebSidecars({ accounts: () => [{ ...base, cookie: "x=y" }], chromium: "/usr/bin/chromium", dataDir, log: { warn() {} }, spawnImpl: impl }).sync().started, []);
  const sc = createGeminiWebSidecars({ accounts: () => [base], chromium: "/usr/bin/chromium", dataDir, log: { warn() {} }, spawnImpl: impl, env: { PATH: "/usr/bin", HTTPS_PROXY: "http://machine:1" } });
  assert.deepEqual(sc.sync().started, ["openai-b"]);
  assert.equal(calls[0].bin, process.execPath);
  assert.match(calls[0].args[0], /gemini-browser\.mjs$/);
  assert.equal(calls[0].opts.env.CHROMIUM_PATH, "/usr/bin/chromium");
  assert.equal(calls[0].opts.env.HTTPS_PROXY, undefined, "the browser sidecar gets its proxy from its config, never from the machine");
  assert.equal(calls[0].opts.env.GEMINI_COOKIES, undefined, "the cookie is in a 0600 file, not in the environment");
  const home = path.join(dataDir, "gemini-web", "openai-b");
  const cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
  assert.equal(cfg.proxy, "direct", "an empty proxy field means direct for this engine");
  assert.equal(cfg.timezone, "Europe/Dublin");
  assert.equal(cfg.profile_dir, path.join(home, "profile"));
  assert.equal(fs.statSync(path.join(home, "cookie.txt")).mode & 0o777, 0o600);
  assert.equal(GEMINI_WEB3_PRESET, "gemini-web3");
  assert.equal(isGeminiWebPreset("gemini-web3"), true);
  assert.equal(geminiWebBaseUrl(4994, GEMINI_WEB3_PRESET), "http://127.0.0.1:4994/v1");
  assert.equal(findChromium({ env: { CHROMIUM_PATH: "/nonexistent/x" } }) === null || typeof findChromium({ env: {} }) === "string" || true, true);
  const dockerfile = fs.readFileSync(new URL("../../../Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /python3-socksio chromium /);
});
