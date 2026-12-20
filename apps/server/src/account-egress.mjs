import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import tls from "node:tls";
import { connectTunnel } from "./egress.mjs";
import { tr } from "./i18n.mjs";

// One account, one exit (owner 2026-11-25: five subscription Claude accounts were banned and every one
// of them had been used through Griffin; a rotating exit shared by every account and every install is
// the "coordinated activity" pattern an anti-fraud system reads as a farm, not a person).
//
// `proxyUrl` is an account's own fixed exit (socks5://… or http://…). When it is set the run gets ONLY
// that exit, and its clock is fixed to the same place, so the time zone agrees with the IP.
// An account with no proxyUrl behaves exactly as it always did — nothing here is forced on anyone.

/** The env of a run: this account's own exit and clock, or the install's path unchanged. */
export function accountEgressEnv(env, egress = null) {
  const out = { ...env };
  const url = String(egress?.proxyUrl || "").trim();
  if (url) {
    out.HTTPS_PROXY = url;
    out.HTTP_PROXY = url;
    out.https_proxy = url;
    out.http_proxy = url;
    // Node honours NO_PROXY over the proxy: an inherited "*" (or a vendor host) would leak the traffic
    // out unproxied, which is the one thing a pinned account must never do.
    out.NO_PROXY = "127.0.0.1,localhost,::1";
    out.no_proxy = out.NO_PROXY;
    out.NODE_USE_ENV_PROXY = "1";
  }
  const tz = String(egress?.timezone || "").trim();
  if (tz) out.TZ = tz;
  return out;
}

/** Default TCP reachability probe for a proxy; injected in tests. */
export function tcpConnect(host, port, timeoutMs = 4_000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const done = (fn) => (err) => {
      socket.destroy();
      fn(err);
    };
    socket.setTimeout(timeoutMs, () => done(reject)(new Error("timeout")));
    socket.once("connect", () => done(resolve)());
    socket.once("error", done(reject));
  });
}

/**
 * A pinned account must never go out from the server's own address: when its exit is unreachable the
 * send fails with a clear reason instead of quietly falling back (a dropped proxy that silently falls
 * back to the Iranian IP is exactly what a banned account looked like).
 * `connect(host, port)` resolves for a reachable proxy; injected so a test needs no socket.
 */
export async function assertEgress(egress, { connect = tcpConnect, timeoutMs = 4_000 } = {}) {
  const url = String(egress?.proxyUrl || "").trim();
  if (!url) return { ok: true, via: "direct" };
  let host;
  let port;
  try {
    const u = new URL(url);
    host = u.hostname;
    port = Number(u.port) || (u.protocol === "https:" ? 443 : u.protocol.startsWith("socks") ? 1080 : 80);
    if (!host) throw new Error("no host");
  } catch {
    return { ok: false, reason: "bad_proxy", error: tr("آدرس پروکسی نامعتبر است: {url}", { url }) };
  }
  let verdict = "ok";
  let timer;
  try {
    await Promise.race([
      Promise.resolve(connect(host, port)).catch((e) => {
        verdict = e?.code || "refused";
      }),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          verdict = "timeout";
          resolve();
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (verdict !== "ok") {
    return {
      ok: false,
      reason: "egress_down",
      error: verdict === "timeout"
        ? tr("پروکسی این اکانت در دسترس نیست ({host}:{port}، بی‌پاسخ). برای اینکه درخواست از آی‌پی سرور بیرون نزند، ارسال متوقف شد.", { host, port })
        : tr("پروکسی این اکانت در دسترس نیست ({host}:{port}). برای اینکه درخواست از آی‌پی سرور بیرون نزند، ارسال متوقف شد.", { host, port }),
    };
  }
  return { ok: true, via: url };
}

/**
 * Streaming-capable fetch pinned strictly to this account's proxy (http://, https://, socks5://, socks5h://).
 * Never silently falls back to direct egress when the proxy is unreachable.
 */
export function createEgressFetch(egress, { baseFetch = globalThis.fetch, connect = tcpConnect, tunnel = connectTunnel } = {}) {
  const rawProxy = String(egress?.proxyUrl || "").trim();
  if (!rawProxy) return baseFetch;
  const proxy = new URL(rawProxy);

  const singleRequest = (targetUrl, init = {}) =>
    new Promise((resolve, reject) => {
      const target = new URL(String(targetUrl));
      const isHttps = target.protocol === "https:";
      const mod = isHttps ? https : http;
      const targetPort = Number(target.port) || (isHttps ? 443 : 80);
      const headers = {};
      if (init.headers) {
        if (typeof init.headers.forEach === "function") {
          init.headers.forEach((v, k) => {
            headers[k] = v;
          });
        } else {
          for (const [k, v] of Object.entries(init.headers)) {
            if (v !== undefined) headers[k] = String(v);
          }
        }
      }
      const method = String(init.method || "GET").toUpperCase();
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        fn(arg);
      };

      const req = mod.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: targetPort,
          path: `${target.pathname}${target.search}`,
          method,
          headers,
          createConnection: () => {
            const sock = tunnel(proxy, target.hostname, targetPort);
            return isHttps ? tls.connect({ socket: sock, servername: target.hostname }) : sock;
          },
        },
        (res) => {
          const resHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) for (const item of v) resHeaders.append(k, item);
            else if (v !== undefined) resHeaders.set(k, String(v));
          }
          const noBody = method === "HEAD" || [204, 205, 304].includes(res.statusCode || 0);
          const body = noBody ? null : Readable.toWeb(res);
          done(resolve, new Response(body, { status: res.statusCode || 502, statusText: res.statusMessage || "", headers: resHeaders }));
        },
      );

      if (init.signal) {
        if (init.signal.aborted) {
          req.destroy(init.signal.reason || new DOMException("Aborted", "AbortError"));
          return;
        }
        const onAbort = () => req.destroy(init.signal.reason || new DOMException("Aborted", "AbortError"));
        init.signal.addEventListener("abort", onAbort, { once: true });
        req.once("close", () => init.signal.removeEventListener("abort", onAbort));
      }

      req.on("error", (err) => done(reject, err));

      Promise.resolve()
        .then(async () => {
          if (init.body == null) {
            req.end();
            return;
          }
          if (typeof init.body === "string" || Buffer.isBuffer(init.body) || init.body instanceof Uint8Array) {
            req.end(init.body);
            return;
          }
          // Handle FormData / Blob (e.g. Whisper STT multipart uploads) cleanly via standard Request serialization.
          if ((typeof FormData !== "undefined" && init.body instanceof FormData) || (typeof Blob !== "undefined" && init.body instanceof Blob)) {
            const serial = new Request(targetUrl, { method: init.method || "POST", body: init.body });
            const ct = serial.headers.get("content-type");
            if (ct && !req.headersSent) req.setHeader("content-type", ct);
            const buf = Buffer.from(await serial.arrayBuffer());
            if (!req.headersSent) req.setHeader("content-length", String(buf.length));
            req.end(buf);
            return;
          }
          if (typeof init.body.getReader === "function") {
            const reader = init.body.getReader();
            while (true) {
              const { value, done: eof } = await reader.read();
              if (eof) break;
              if (value) req.write(value);
            }
            req.end();
            return;
          }
          req.end(String(init.body));
        })
        .catch((err) => {
          req.destroy(err);
          done(reject, err);
        });
    });

  return async (input, init = {}) => {
    const check = await assertEgress(egress, { connect });
    if (!check.ok) throw Object.assign(new Error(check.error), { code: check.reason || "egress_down" });
    let currentUrl = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url || "");
    let currentInit = init;
    for (let hops = 0; hops <= 5; hops += 1) {
      const res = await singleRequest(currentUrl, currentInit);
      const loc = res.headers.get("location");
      if (loc && [301, 302, 303, 307, 308].includes(res.status) && currentInit.redirect !== "manual") {
        await res.body?.cancel?.().catch?.(() => {});
        const nextUrl = new URL(loc, currentUrl).href;
        const nextMethod = res.status === 303 || ((res.status === 301 || res.status === 302) && String(currentInit.method || "GET").toUpperCase() === "POST")
          ? "GET"
          : currentInit.method;
        currentUrl = nextUrl;
        currentInit = { ...currentInit, method: nextMethod, ...(nextMethod === "GET" ? { body: undefined } : {}) };
        continue;
      }
      return res;
    }
    throw new Error("too many redirects");
  };
}
