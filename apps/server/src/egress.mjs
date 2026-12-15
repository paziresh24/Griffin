import net from "node:net";
import { Duplex } from "node:stream";
import tls from "node:tls";

// Cursor and Anthropic block or degrade Iranian IPs. fetch honours HTTPS_PROXY
// (NODE_USE_ENV_PROXY), but agent streams open their own TLS connections that ignore
// proxy settings. This routes only TLS to those domains through an HTTP CONNECT proxy
// (Xray); everything else is untouched.

const TUNNEL_HOST = /(^|\.)(cursor\.sh|cursor\.com|cursorapi\.com|anthropic\.com|claude\.ai|claude\.com)$/i;

export function isCursorHost(host) {
  return TUNNEL_HOST.test(String(host || ""));
}

export function isAgentHost(host) {
  return isCursorHost(host);
}

// A Duplex that is usable immediately: writes are buffered until the proxy answers CONNECT
// (HTTP CONNECT or SOCKS5 RFC 1928/1929), so tls.connect / http.request can start immediately on top of it.
export function connectTunnel(proxy, host, port) {
  const isSocks5 = /^socks5h?:$/i.test(String(proxy.protocol || ""));
  const defaultPort = isSocks5 ? 1080 : proxy.protocol === "https:" ? 443 : 80;
  const raw = net.connect(Number(proxy.port) || defaultPort, proxy.hostname);
  let ready = false;
  let pending = [];
  let head = Buffer.alloc(0);

  const duplex = new Duplex({
    write(chunk, encoding, callback) {
      if (ready) raw.write(chunk, callback);
      else pending.push([chunk, callback]);
    },
    read() {
      if (ready) raw.resume();
    },
    final(callback) {
      raw.end();
      callback();
    },
    destroy(error, callback) {
      raw.destroy();
      for (const [, cb] of pending) cb(error || new Error("tunnel closed"));
      pending = [];
      callback(error);
    },
  });

  const finishReady = (rest) => {
    ready = true;
    raw.off("data", onHead);
    if (rest?.length) duplex.push(rest);
    raw.on("data", (data) => {
      if (!duplex.push(data)) raw.pause();
    });
    for (const [data, cb] of pending) raw.write(data, cb);
    pending = [];
  };

  let socksStage = isSocks5 ? "greeting" : "http";
  const socksSendConnect = () => {
    const hBuf = Buffer.from(String(host || ""), "utf8");
    if (!hBuf.length || hBuf.length > 255) {
      duplex.destroy(new Error(`invalid SOCKS5 target host: ${host}`));
      return;
    }
    const pNum = Number(port) || 443;
    raw.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hBuf.length]), hBuf, Buffer.from([(pNum >> 8) & 0xff, pNum & 0xff])]));
    socksStage = "connect";
  };

  const onHead = (chunk) => {
    head = Buffer.concat([head, chunk]);
    if (!isSocks5) {
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.length > 16_384) duplex.destroy(new Error("proxy CONNECT response too large"));
        return;
      }
      const status = head.subarray(0, head.indexOf("\r\n")).toString("latin1");
      if (!/^HTTP\/1\.[01] 200\b/.test(status)) {
        duplex.destroy(new Error(`proxy CONNECT ${host}:${port} failed: ${status}`));
        return;
      }
      finishReady(head.subarray(end + 4));
      return;
    }

    // Consume SOCKS5 handshake state machine synchronously across arbitrarily split chunks.
    while (true) {
      if (socksStage === "greeting") {
        if (head.length < 2) return;
        const ver = head[0];
        const method = head[1];
        head = head.subarray(2);
        if (ver !== 0x05 || method === 0xff) {
          duplex.destroy(new Error(`SOCKS5 greeting rejected (${ver}:${method})`));
          return;
        }
        if (method === 0x02) {
          const u = Buffer.from(decodeURIComponent(proxy.username || ""), "utf8").subarray(0, 255);
          const p = Buffer.from(decodeURIComponent(proxy.password || ""), "utf8").subarray(0, 255);
          raw.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
          socksStage = "auth";
          continue;
        }
        if (method === 0x00) {
          socksSendConnect();
          continue;
        }
        duplex.destroy(new Error(`SOCKS5 unsupported auth method: ${method}`));
        return;
      }
      if (socksStage === "auth") {
        if (head.length < 2) return;
        const status = head[1];
        head = head.subarray(2);
        if (status !== 0x00) {
          duplex.destroy(new Error(`SOCKS5 auth failed (${status})`));
          return;
        }
        socksSendConnect();
        continue;
      }
      if (socksStage === "connect") {
        if (head.length < 4) return;
        const rep = head[1];
        const atyp = head[3];
        const addrLen = atyp === 1 ? 4 : atyp === 4 ? 16 : atyp === 3 ? (head.length >= 5 ? 1 + head[4] : -1) : -2;
        if (addrLen === -2) {
          duplex.destroy(new Error(`SOCKS5 invalid address type: ${atyp}`));
          return;
        }
        if (addrLen < 0 || head.length < 4 + addrLen + 2) return;
        const rest = head.subarray(4 + addrLen + 2);
        head = Buffer.alloc(0);
        if (rep !== 0x00) {
          duplex.destroy(new Error(`SOCKS5 CONNECT ${host}:${port} failed (rep=${rep})`));
          return;
        }
        finishReady(rest);
        return;
      }
      return;
    }
  };

  raw.on("connect", () => {
    if (isSocks5) {
      const methods = proxy.username ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]);
      raw.write(methods);
      return;
    }
    // http://user:pass@host:port: the same credentials fetch sends (setGlobalProxyFromEnv).
    const auth = proxy.username
      ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}\r\n`
      : "";
    raw.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`);
  });
  raw.on("data", onHead);
  raw.on("end", () => duplex.push(null));
  raw.on("error", (error) => duplex.destroy(error));
  raw.on("close", () => {
    if (!duplex.destroyed) duplex.destroy();
  });
  return duplex;
}

function normalizeArgs(args) {
  // tls.connect(options[, cb]) | tls.connect(port[, host][, options][, cb])
  let options = {};
  let callback;
  let port;
  let host;
  for (const arg of args) {
    if (typeof arg === "function") callback = arg;
    else if (typeof arg === "number" || (typeof arg === "string" && /^\d+$/.test(arg) && port === undefined)) port = Number(arg);
    else if (typeof arg === "string") host = arg;
    else if (arg && typeof arg === "object") options = arg;
  }
  return {
    options,
    callback,
    host: options.host ?? host ?? options.servername,
    port: Number(options.port ?? port ?? 443),
  };
}

export function installCursorEgress(proxyUrl, { log = console } = {}) {
  if (!proxyUrl) return false;
  const proxy = new URL(proxyUrl);
  // Installed already: only the proxy changes (the setup wizard sets it at runtime).
  if (tls.connect.__griffinEgress) {
    tls.connect.__proxy = proxy;
    log.info?.(`[egress] Cursor/Anthropic TLS via ${proxy.host}`);
    return true;
  }
  const original = tls.connect;
  const patched = function connect(...args) {
    const { options, callback, host, port } = normalizeArgs(args);
    if (options.socket || !patched.__proxy || !isAgentHost(host)) return original.apply(this, args);
    const socket = connectTunnel(patched.__proxy, host, port);
    return original.call(this, { ...options, host, port, servername: options.servername || host, socket }, callback);
  };
  patched.__griffinEgress = true;
  patched.__proxy = proxy;
  tls.connect = patched;
  log.info?.(`[egress] Cursor/Anthropic TLS via ${proxy.host}`);
  return true;
}

/** The setup wizard cleared the proxy: agent streams go direct again, without a restart. */
export function removeCursorEgress() {
  if (tls.connect.__griffinEgress) tls.connect.__proxy = null;
}

// An engine whose health probe got no HTTP answer at all (timeout, DNS, refused, a dead Xray in
// front) is unreachable from here. Any HTTP status means the path works, and a missing key or URL
// ("no … api key") is a setup gap, not egress — neither should hold scheduled work.
export function egressDown(health) {
  return !health?.ok && health?.status == null && !/^no /.test(String(health?.error || ""));
}
