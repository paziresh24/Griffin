import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { authOffRefusal, clientAddress, createDualServer, directLocalRequest, isLoopbackHost, loadTls, parseTrustedProxies } from "../src/listen.mjs";

function selfSigned() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-tls-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=griffin.example.com",
    "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem")], { stdio: "ignore" });
  return dir;
}

test("one port answers plain HTTP and TLS, and the app sees the right scheme", async () => {
  const dir = selfSigned();
  const app = new Hono();
  app.get("/scheme", (c) => c.text(new URL(c.req.url).protocol));
  const server = createDualServer(getRequestListener(app.fetch), { tls: loadTls(dir) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    assert.equal(server.tls, true);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/scheme`)).text(), "http:");
    const body = await new Promise((resolve, reject) => {
      https.get({ host: "127.0.0.1", port, path: "/scheme", rejectUnauthorized: false, agent: false }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve(data));
      }).on("error", reject);
    });
    assert.equal(body, "https:");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("without cert files the server is plain HTTP only", () => {
  assert.equal(loadTls(fs.mkdtempSync(path.join(os.tmpdir(), "no-tls-"))), null);
  assert.equal(createDualServer(() => {}).tls, false);
});

test("client address believes X-Forwarded-For only from a trusted proxy", () => {
  const edge = parseTrustedProxies("203.0.113.0/24");
  assert.equal(clientAddress({ headers: { "x-forwarded-for": "198.51.100.9" }, socket: { remoteAddress: "203.0.113.10" } }, edge), "198.51.100.9");
  assert.equal(clientAddress({ headers: { "x-forwarded-for": "198.51.100.9" }, socket: { remoteAddress: "::ffff:203.0.113.10" } }, edge), "198.51.100.9");
  assert.equal(clientAddress({ headers: {}, socket: { remoteAddress: "10.0.0.10" } }), "10.0.0.10");
  // Someone reaching the port directly cannot pick their own address with a forged header.
  assert.equal(clientAddress({ headers: { "x-forwarded-for": "1.2.3.4" }, socket: { remoteAddress: "198.51.100.7" } }, edge), "198.51.100.7");
  assert.equal(clientAddress({ headers: { "x-forwarded-for": "1.2.3.4" }, socket: { remoteAddress: "198.51.100.7" } }), "198.51.100.7");
  assert.equal(clientAddress({ headers: { "x-forwarded-for": "1.2.3.4" }, socket: { remoteAddress: "127.0.0.1" } }), "1.2.3.4", "loopback is trusted by default");
  // The edge appends the real client to whatever the client sent: read from the right.
  assert.equal(clientAddress({ headers: { "x-forwarded-for": "1.2.3.4, 198.51.100.9" }, socket: { remoteAddress: "203.0.113.10" } }, edge), "198.51.100.9");
  assert.equal(clientAddress({ headers: { "x-forwarded-for": "198.51.100.9, 203.0.113.7" }, socket: { remoteAddress: "203.0.113.10" } }, edge), "198.51.100.9", "a trusted hop is skipped");
  assert.equal(clientAddress({ headers: { "x-forwarded-for": "not-an-ip" }, socket: { remoteAddress: "203.0.113.10" } }, edge), "203.0.113.10");
});

test("trusted proxies take addresses and ranges; a bad entry is refused", () => {
  const list = parseTrustedProxies(" 203.0.113.10 , 10.0.0.0/8, ::ffff:192.0.2.1,2001:db8::/32");
  for (const ip of ["203.0.113.10", "10.9.8.7", "192.0.2.1"]) assert.equal(list.check(ip, "ipv4"), true, ip);
  assert.equal(list.check("2001:db8::5", "ipv6"), true);
  assert.equal(list.check("203.0.113.11", "ipv4"), false);
  const loopback = parseTrustedProxies("");
  assert.equal(loopback.check("127.0.0.1", "ipv4"), true);
  assert.equal(loopback.check("::1", "ipv6"), true);
  assert.equal(loopback.check("10.0.0.1", "ipv4"), false);
  assert.throws(() => parseTrustedProxies("edge.example.com"), /not an address or range/);
});

// A socket that never sends a byte and a WebSocket handed to onUpgrade both sit outside the inner
// http servers; close() once waited on such a socket for 23 minutes with the port closed (2026-10-24).
test("close() does not wait on idle raw sockets or upgraded WebSockets", async () => {
  const server = createDualServer(getRequestListener(new Hono().fetch), { onUpgrade: (req, socket) => (socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: upgrade\r\n\r\n"), true) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const idle = net.connect(port, "127.0.0.1");
  const ws = net.connect(port, "127.0.0.1", () => ws.write("GET / HTTP/1.1\r\nhost: x\r\nupgrade: websocket\r\nconnection: upgrade\r\n\r\n"));
  for (const s of [idle, ws]) s.on("error", () => {});
  await new Promise((resolve) => ws.once("data", resolve));
  const closed = await Promise.race([new Promise((resolve) => server.close(() => resolve(true))), new Promise((resolve) => setTimeout(() => resolve(false), 2_000))]);
  idle.destroy();
  ws.destroy();
  assert.equal(closed, true);
});

test("GRIFFIN_AUTH=off: only on a loopback host, never behind a public name or proxy, never a proxied request", () => {
  for (const h of ["127.0.0.1", "::1", "localhost"]) assert.equal(isLoopbackHost(h), true, h);
  for (const h of ["0.0.0.0", "::", "192.168.1.5", ""]) assert.equal(isLoopbackHost(h), false, h);
  assert.equal(authOffRefusal({ publicUrl: "", trustedProxies: "" }), null, "the CI quick start");
  assert.match(authOffRefusal({ publicUrl: "https://g.example.com", trustedProxies: "" }), /PUBLIC_URL/);
  assert.match(authOffRefusal({ publicUrl: "", trustedProxies: "10.0.0.0/8" }), /TRUSTED_PROXIES/);
  assert.equal(directLocalRequest({ headers: {}, socket: { remoteAddress: "127.0.0.1" } }), true);
  assert.equal(directLocalRequest({ headers: {}, socket: { remoteAddress: "::ffff:127.0.0.1" } }), true);
  assert.equal(directLocalRequest({ headers: {}, socket: { remoteAddress: "192.168.1.9" } }), false);
  // A reverse proxy on the same box: loopback peer, but it says it forwarded someone.
  assert.equal(directLocalRequest({ headers: { "x-forwarded-for": "203.0.113.4" }, socket: { remoteAddress: "127.0.0.1" } }), false);
  assert.equal(directLocalRequest({ headers: { "x-real-ip": "203.0.113.4" }, socket: { remoteAddress: "127.0.0.1" } }), false);
});
