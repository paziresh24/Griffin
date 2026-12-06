import test from "node:test";
import assert from "node:assert/strict";
import { createEngineIcon, declaredIcon, iconOrigins } from "../src/engine-icon.mjs";

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
const image = (data, type) => new Response(data, { headers: { "content-type": type, "content-length": String(data.length) } });
const png = () => image(PNG, "image/png");
const svg = () => image(SVG, "image/svg+xml; charset=utf-8");
const miss = (status = 404, type = "application/json") => new Response("{}", { status, headers: { "content-type": type } });
const html = (links) => new Response(`<html><head>${links}</head><body></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });

function world(routes, options = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    calls.push(`${u.origin}${u.pathname}`);
    const hit = routes[`${u.origin}${u.pathname}`];
    return typeof hit === "function" ? hit() : hit || miss();
  };
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  return { calls, icon: createEngineIcon({ fetchImpl, lookup, ...options }) };
}

test("the icon a page declares is the one served, without trying the usual places", async () => {
  const { calls, icon } = world({
    "https://api.hyperapi.cloud/": () => html('<link rel="manifest" href="/manifest.webmanifest"/><link rel="icon" href="/favicon-32.png" sizes="32x32"/><link rel="apple-touch-icon" href="/apple-touch-icon.png"/>'),
    "https://api.hyperapi.cloud/favicon-32.png": png,
    "https://api.hyperapi.cloud/favicon.ico": png,
  });
  const hit = await icon.of("https://api.hyperapi.cloud/v1");
  assert.equal(hit?.type, "image/png");
  assert.deepEqual([...hit.data], [...PNG]);
  assert.ok(calls.includes("https://api.hyperapi.cloud/favicon-32.png"));
  assert.ok(!calls.includes("https://api.hyperapi.cloud/favicon.ico"), "the declared icon already answered");
});

test("an api. subdomain that answers nothing public falls back to its site", async () => {
  const { calls, icon } = world({
    "https://api.subq.ai/": () => new Response('{"status":"ok"}', { headers: { "content-type": "application/json" } }),
    "https://subq.ai/": () => html('<meta name="robots" content="noindex"/>'),
    "https://subq.ai/favicon.ico": () => html(""),
    "https://subq.ai/favicon.svg": svg,
  });
  const hit = await icon.of("https://api.subq.ai/v1");
  assert.equal(hit?.type, "image/svg+xml");
  assert.ok(calls.includes("https://subq.ai/favicon.svg"));
  assert.ok(calls.includes("https://api.subq.ai/favicon.ico"), "the endpoint's own origin is asked first");
});

test("a declared icon that is not an image falls through to the usual places", async () => {
  const { icon } = world({
    "https://api.xingchiapi.com/": () => html('<link rel="icon" type="image/svg+xml" href="/logo.svg" />'),
    "https://api.xingchiapi.com/logo.svg": () => miss(500),
    "https://api.xingchiapi.com/favicon.ico": () => miss(200, "text/html; charset=utf-8"),
    "https://api.xingchiapi.com/favicon.svg": svg,
  });
  assert.equal((await icon.of("https://api.xingchiapi.com/v1"))?.type, "image/svg+xml");
});

test("a page with no icon anywhere gives null, and the miss is remembered", async () => {
  const { calls, icon } = world({});
  assert.equal(await icon.of("https://api.example.test/v1"), null);
  const asked = calls.length;
  assert.ok(asked > 1);
  assert.equal(await icon.of("https://api.example.test/v1"), null);
  assert.equal(calls.length, asked, "a second ask within the miss TTL fetches nothing");
});

test("a discovered icon survives cache expiry and restart and is scoped to its origin", async () => {
  const records = new Map();
  const store = { getKv: (key) => records.get(key), setKv: (key, value) => records.set(key, value) };
  let time = 0;
  const first = world({ "https://one.example.test/favicon.ico": png }, { store, now: () => time, ttlMs: 10 });
  const url = "https://one.example.test/v1";
  const original = await first.icon.of(url);
  assert.equal(original?.type, "image/png");
  const requests = first.calls.length;
  time += 20;
  assert.deepEqual([...(await first.icon.of(url)).data], [...PNG]);
  assert.equal(first.calls.length, requests);

  const restarted = world({ "https://two.example.test/favicon.ico": svg }, { store });
  assert.deepEqual([...(await restarted.icon.of("https://one.example.test/v2")).data], [...PNG]);
  assert.deepEqual(restarted.calls, []);
  assert.equal((await restarted.icon.of("https://two.example.test/v1"))?.type, "image/svg+xml");
});

test("a private or LAN endpoint is never fetched", async () => {
  const { calls, icon } = world({});
  assert.equal(await icon.of("http://192.168.1.5:11434/v1"), null);
  assert.equal(await icon.of("http://localhost:11434/v1"), null);
  assert.equal(calls.length, 0);
});

test("the origins asked: the endpoint's own, plus its site for an api. subdomain", () => {
  assert.deepEqual(iconOrigins("https://api.subq.ai/v1"), ["https://api.subq.ai", "https://subq.ai"]);
  assert.deepEqual(iconOrigins("https://api.xingchiapi.com/v1?key=1"), ["https://api.xingchiapi.com", "https://xingchiapi.com"]);
  assert.deepEqual(iconOrigins("http://api.localhost:8080/v1"), ["http://api.localhost:8080"]);
  assert.deepEqual(iconOrigins("https://1.2.3.4/v1"), ["https://1.2.3.4"]);
  for (const bad of [undefined, "", "/v1", "file:///tmp/x", "ftp://api.example.test/v1", "not a url"]) assert.deepEqual(iconOrigins(bad), []);
});

test("the icon a page declares: attribute order, quotes and the icons that are skipped", () => {
  assert.equal(declaredIcon('<link href="/a.png" rel="shortcut icon">'), "/a.png");
  assert.equal(declaredIcon("<LINK REL='icon' HREF='/b.svg'>"), "/b.svg");
  assert.equal(declaredIcon('<link rel="mask-icon" href="/pinned.svg"><link rel="icon" href="/c.ico">'), "/c.ico");
  assert.equal(declaredIcon('<link rel="icon" href="data:image/png;base64,AAAA"><link rel="apple-touch-icon" href="/d.png">'), "/d.png");
  assert.equal(declaredIcon('<link rel="stylesheet" href="/x.css">'), null);
  assert.equal(declaredIcon(""), null);
});
