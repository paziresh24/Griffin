import "./tz-pin.mjs";
import { DEFAULT_TZ } from "../src/jobs/cron.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { aggregateFleet, buildReport, carryWindows, cleanReport, companyRoster, coverageAlerts, createAccounting, fleetAlerts, fleetCoverage, expireWindows, formatCompanyCompact, formatCompanyDigest, formatHourlyDigest, historyBuckets, installCoverage, keyFingerprint, KV_COMPANY, modelShort, rosterCandidates } from "../src/accounting.mjs";
import { companyChecks } from "../src/doctor.mjs";
import { createUsageHistory } from "../src/usage-history.mjs";
import { DatabaseSync } from "node:sqlite";

const NOW = new Date("2026-10-19T12:00:00Z");
const ago = (h) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const turn = (h, provider, input, output = 0, cacheRead = 0) => ({ at: ago(h), provider, model: "opus", usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead } });
const weekReset = "2026-10-22T08:00:00.000Z";

function report(install, owner, { fp, rows, reset = weekReset, weekly = 40, limit = null, broken = null }) {
  return cleanReport(
    buildReport({
      rows,
      accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: fp, windows: [{ label: "هفتگی", percentage: weekly, resetAt: Date.parse(reset) }, { label: "۵ ساعته", percentage: 10, resetAt: Date.parse("2026-10-19T14:00:00Z") }], windowsAt: ago(0.2), limit, broken }],
      install,
      owner,
      now: NOW,
    }),
    NOW,
  );
}

test("a restarted install keeps its last windows until they reset", () => {
  const before = report("a.example.com", "a", { fp: "aaaaaaaaaaaa", rows: [] });
  const slot = before.accounts[0];
  const after = { ...before, accounts: [{ ...slot, windows: null, windowsAt: null }] };
  const [kept] = carryWindows(after, before);
  assert.equal(kept.windows.seven_day.percent, 40);
  assert.equal(kept.windowsAt, slot.windowsAt);
  // The 5-hour window has reset by then, the weekly one has not.
  assert.deepEqual(Object.keys(carryWindows({ ...after, at: "2026-10-20T00:00:00.000Z" }, before)[0].windows), ["seven_day"]);
  assert.equal(carryWindows({ ...after, at: "2026-10-23T00:00:00.000Z" }, before)[0].windows, null);
  // Another login in the same slot takes nothing over.
  assert.equal(carryWindows({ ...after, accounts: [{ ...after.accounts[0], fingerprint: "bbbbbbbbbbbb" }] }, before)[0].windows, null);
  assert.equal(carryWindows(after, null)[0].windows, null);
});

test("the key never leaves: only a 12-hex fingerprint", () => {
  const fp = keyFingerprint("sk-ant-oat01-secret");
  assert.match(fp, /^[0-9a-f]{12}$/);
  assert.equal(keyFingerprint(""), null);
  const r = buildReport({ accounts: [{ id: "claude", kind: "claude", fingerprint: fp }], install: "a.example.com", now: NOW });
  assert.ok(!JSON.stringify(r).includes("secret"));
});

test("a report counts 24h and 7 days per account and model", () => {
  const r = buildReport({ rows: [turn(1, "claude", 100, 50, 1000), turn(30, "claude", 10), turn(200, "openai", 999), turn(2, "openai", 7)], install: "A.example.com", now: NOW });
  assert.equal(r.install, "a.example.com");
  assert.equal(r.usage.last24h.total, 1157);
  assert.equal(r.usage.last7d.total, 1167);
  assert.equal(r.usage.byAccount.claude.last24h.cacheRead, 1000);
  assert.equal(r.usage.byAccount.openai.last7d.total, 7);
  assert.equal(r.usage.days.length, 14);
});

test("logins with different tokens but the same weekly reset are one account; a name joins them too", () => {
  const reports = [
    report("a.example.com", "الف", { fp: "aaaaaaaaaaaa", rows: [turn(1, "claude", 1000)] }),
    report("b.example.com", "ب", { fp: "bbbbbbbbbbbb", rows: [turn(1, "claude", 3000)], reset: "2026-10-22T08:01:00Z" }),
    report("c.example.com", "ج", { fp: "cccccccccccc", rows: [turn(1, "claude", 10)], reset: "2026-10-24T08:00:00Z" }),
    report("d.example.com", "د", { fp: "dddddddddddd", rows: [], reset: "2026-10-25T00:00:00Z" }),
  ];
  let fleet = aggregateFleet(reports, { now: NOW });
  assert.equal(fleet.accounts.length, 3);
  assert.deepEqual(fleet.accounts[0].fingerprints, ["aaaaaaaaaaaa", "bbbbbbbbbbbb"]);
  assert.equal(fleet.accounts[0].installs[0].install, "b.example.com");
  fleet = aggregateFleet(reports, { now: NOW, labels: { cccccccccccc: "اکانت ۲", dddddddddddd: "اکانت ۲" } });
  assert.equal(fleet.accounts.length, 2);
  assert.ok(fleet.accounts.some((a) => a.title === "اکانت ۲" && a.installs.length === 2));
  assert.equal(fleet.installs[0].install, "b.example.com");
});

test("alerts: weekly window, a limit hit, a spike, one install eating a shared account, a quiet install", () => {
  const spikeRows = [turn(1, "claude", 20e6), ...[2, 3, 4, 5, 6, 7].map((d) => turn(d * 24 + 1, "claude", 1e6))];
  const reports = [
    report("a.example.com", "الف", { fp: "aaaaaaaaaaaa", rows: spikeRows, weekly: 96, limit: { at: ago(0.5), until: new Date(NOW.getTime() + 3600_000).toISOString() } }),
    report("b.example.com", "ب", { fp: "aaaaaaaaaaaa", rows: [turn(1, "claude", 1e6)] }),
  ];
  reports.push({ ...report("c.example.com", "ج", { fp: "cccccccccccc", rows: [], reset: "2026-10-25T00:00:00Z" }), at: ago(5) });
  const alerts = fleetAlerts(aggregateFleet(reports, { now: NOW }), { now: NOW });
  const kinds = alerts.map((a) => a.key.split(":")[0]).sort();
  assert.deepEqual(kinds, ["forecast", "limit", "share", "spike", "stale", "weekly"]); // forecast: account c used 40% of its week in 1.5 days
  assert.equal(alerts.find((a) => a.key.startsWith("weekly")).level, "critical");
});

function memStore() {
  const kv = new Map();
  return { getKv: (k) => (kv.has(k) ? structuredClone(kv.get(k)) : null), setKv: (k, v) => kv.set(k, structuredClone(v)), deleteKv: (k) => kv.delete(k) };
}
function fakeApp() {
  const routes = {};
  const reg = (m) => (path, h) => (routes[`${m} ${path}`] = h);
  return { routes, get: reg("GET"), post: reg("POST"), put: reg("PUT"), delete: reg("DELETE") };
}
const ctx = (body, auth = "Bearer x") => {
  let out;
  return { req: { header: (h) => (h === "authorization" ? auth : null), json: async () => body }, json: (b, status = 200) => (out = { b, status }), get out() { return out; } };
};

test("only the hub keeps reports and shows the page; a member reports for itself only, alerts once", async () => {
  const store = memStore();
  const sent = [];
  let self = "hub.example.com";
  const acc = createAccounting({ store, supportHost: () => "hub.example.com", selfHost: () => self, collect: async () => null, notify: async (t) => sent.push(t), now: () => NOW });
  const app = fakeApp();
  acc.routes(app, { authenticate: () => ({ userId: "net-a-example-com", label: "الف" }) });
  acc.ownerRoutes(app);
  const r = buildReport({ rows: [turn(1, "claude", 30e6)], install: "a.example.com", owner: "الف", now: NOW });
  let c = ctx({ report: { ...r, install: "b.example.com" } });
  await app.routes["POST /api/public/network/usage"](c);
  assert.equal(c.out.status, 403);
  c = ctx({ report: r });
  await app.routes["POST /api/public/network/usage"](c);
  assert.equal(c.out.status, 200);
  await acc.check();
  await acc.check();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /الف/);
  c = ctx();
  await app.routes["GET /api/accounting"](c);
  assert.equal(c.out.b.installs[0].install, "a.example.com");
  self = "node-x.example.com";
  c = ctx();
  await app.routes["GET /api/accounting"](c);
  assert.equal(c.out.status, 404);
  c = ctx({ report: r });
  await app.routes["POST /api/public/network/usage"](c);
  assert.equal(c.out.status, 404);
});

test("the account id groups logins exactly: one id joins, two ids never join even with the same reset; a name sticks to the id", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const withOrg = (r, org) => ({ ...r, accounts: r.accounts.map((a) => ({ ...a, org })) });
  const reports = [
    withOrg(report("a.example.com", "الف", { fp: "aaaaaaaaaaaa", rows: [turn(1, "claude", 1000)], reset: "2026-10-22T08:00:00Z" }), A),
    withOrg(report("b.example.com", "ب", { fp: "bbbbbbbbbbbb", rows: [turn(1, "claude", 10)], reset: "2026-10-25T00:00:00Z" }), A),
    withOrg(report("c.example.com", "ج", { fp: "cccccccccccc", rows: [], reset: "2026-10-22T08:00:00Z" }), B),
  ];
  const fleet = aggregateFleet(reports, { now: NOW, labels: { [A]: "x@example.com" } });
  assert.equal(fleet.accounts.length, 2);
  const a = fleet.accounts.find((g) => g.key === A);
  assert.equal(a.title, "x@example.com");
  assert.equal(a.installs.length, 2);
  assert.equal(a.inferred, false);
  assert.ok(cleanReport(reports[0], NOW).accounts[0].org === A);
});

test("a fingerprint shared by logins of different accounts joins nothing; the email and the id name the account", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const as = (r, patch) => ({ ...r, accounts: r.accounts.map((a) => ({ ...a, ...patch })) });
  // An older install's folder-login marker: the same fingerprint everywhere, whoever is signed in.
  const fp = "f0f0f0f0f0f0";
  const reports = [
    as(report("a.example.com", "الف", { fp, rows: [turn(1, "claude", 1000)], reset: "2026-10-22T08:00:00Z" }), { email: "one@x.com" }),
    as(report("b.example.com", "ب", { fp, rows: [turn(1, "claude", 2000)], reset: "2026-10-23T08:00:00Z" }), { email: "two@x.com" }),
    as(report("c.example.com", "ج", { fp, rows: [turn(1, "claude", 10)], reset: "2026-10-25T08:00:00Z" }), {}),
    // A token login of account one: its id, no email; the same weekly reset says it is one@x.com.
    as(report("d.example.com", "د", { fp: "dddddddddddd", rows: [turn(1, "claude", 500)], reset: "2026-10-22T08:02:00Z" }), { org: A }),
    // Account two signed in on another install: the email joins it.
    as(report("e.example.com", "ه", { fp: "eeeeeeeeeeee", rows: [turn(1, "claude", 700)], reset: "2026-10-23T08:00:00Z" }), { email: "TWO@x.com" }),
  ];
  const fleet = aggregateFleet(reports, { now: NOW });
  const of = (install) => fleet.accounts.find((g) => g.installs.some((m) => m.install === install));
  assert.equal(fleet.accounts.length, 3);
  assert.equal(of("a.example.com").title, "one@x.com");
  assert.equal(of("d.example.com"), of("a.example.com"));
  assert.equal(of("a.example.com").inferred, true);
  assert.equal(of("e.example.com"), of("b.example.com"));
  assert.equal(of("b.example.com").inferred, false);
  assert.notEqual(of("c.example.com"), of("a.example.com"));
  assert.notEqual(of("c.example.com"), of("b.example.com"));
});

test("a full account is one message naming its installs, in Tehran time; an old report raises no spike and counts in no total", () => {
  const until = "2026-10-20T01:00:00.000Z"; // 04:30 Tehran, the next day
  const full = (install, owner) => report(install, owner, { fp: "aaaaaaaaaaaa", rows: [turn(1, "claude", 1e6)], weekly: 100, reset: until, limit: { at: ago(0.5), until } });
  const spikeRows = [turn(1, "claude", 20e6), ...[2, 3, 4, 5, 6, 7].map((d) => turn(d * 24 + 1, "claude", 1e6))];
  const old = { ...report("z.example.com", "ز", { fp: "zzzzzzzzzzzz", rows: spikeRows }), at: ago(30) };
  const reports = [full("a.example.com", "الف"), full("b.example.com", "ب"), full("c.example.com", "ج"), old];
  const fleet = aggregateFleet(reports, { now: NOW });
  const alerts = fleetAlerts(fleet, { now: NOW });
  const limits = alerts.filter((a) => a.key.startsWith("limit"));
  assert.equal(limits.length, 1);
  assert.match(limits[0].text, /سقف هفتگی/);
  const hm = new Intl.DateTimeFormat("fa-IR", { timeZone: DEFAULT_TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(until));
  assert.ok(limits[0].text.includes(`فردا ساعت ${hm}`), limits[0].text);
  assert.match(limits[0].text, /الف، ب، ج/);
  assert.ok(!alerts.some((a) => /\d{4}-\d\d-\d\dT/.test(a.text)), "no UTC timestamps");
  assert.ok(!alerts.some((a) => a.key.startsWith("weekly")), "the full week is already the limit message");
  assert.ok(!alerts.some((a) => a.key.startsWith("spike")), "no spike from a day-old report");
  assert.equal(fleet.totals.last24h.input, 3e6);
  // The day-old install is listed on its own account as stale, and its numbers stay out of that account's.
  const zAccount = fleet.accounts.find((g) => g.installs.some((m) => m.install === "z.example.com"));
  assert.ok(zAccount.installs.find((m) => m.install === "z.example.com").stale);
  assert.equal(zAccount.staleOnly, true);
  assert.equal(fleet.accounts.find((g) => g.key.includes("aaaaaaaaaaaa")).last24h.input, 3e6);
  assert.equal(fleet.installs.find((i) => i.install === "z.example.com").stale, true);
});

test("usage under a slot nobody lists any more is shown on its own, so the person's rows add up", () => {
  const rows = [turn(1, "claude", 5000), turn(2, "claude-8", 700), turn(3, "openai-zai", 300), turn(1, "claude-synthetic", 40)];
  const r = cleanReport(
    buildReport({ rows, accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaaaaaaaaaa", email: "x@y.z" }], install: "a.example.com", owner: "الف", now: NOW }),
    NOW,
  );
  const fleet = aggregateFleet([r], { now: NOW });
  const inst = fleet.installs[0];
  // every account row of the install, listed or not, adds up to the install's own total
  assert.equal(inst.accounts.reduce((s, a) => s + a.last7d.total, 0), inst.last7d.total);
  const orphans = fleet.accounts.filter((a) => a.orphan);
  assert.deepEqual(orphans.map((a) => a.type).sort(), ["claude", "synthetic", "zai"]);
  assert.ok(orphans.every((a) => a.key.startsWith("orphan:") && !a.isLegacy));
  assert.ok(inst.accounts.find((a) => a.id === "claude-8").orphan);
  // a stray slot is never taken for a paid plan, nor alerted on
  assert.equal(fleet.plan.accounts, 1);
  assert.equal(fleetAlerts(fleet, { now: NOW }).filter((a) => a.account && orphans.some((o) => o.title === a.account)).length, 0);
});

test("a deleted slot that kept its identity joins its account; a switched-off one with usage still shows", () => {
  const acct = { id: "claude", kind: "claude", enabled: true, fingerprint: "aaaaaaaaaaaa", org: "de9262e8-bb65-4770-a253-30bcc3a3ff92", email: "dara@x.tech" };
  const gone = { id: "claude-9", kind: "claude", enabled: false, removed: true, fingerprint: "bbbbbbbbbbbb", org: acct.org, email: "dara@x.tech", reassignedAt: ago(5) };
  const off = { id: "claude-4", kind: "claude", enabled: false, fingerprint: "cccccccccccc", org: acct.org, email: "other@x.tech" };
  const r = cleanReport(
    buildReport({ rows: [turn(1, "claude", 100), turn(2, "claude-9", 50), turn(3, "claude-4", 20)], accounts: [acct, gone, off], install: "a.example.com", owner: "الف", now: NOW }),
    NOW,
  );
  const fleet = aggregateFleet([r], { now: NOW });
  const dara = fleet.accounts.find((a) => a.email === "dara@x.tech");
  assert.equal(dara.last7d.total, 150, "the deleted slot's usage is on the same seat");
  assert.equal(dara.installs.find((m) => m.accountId === "claude-9").removed, true);
  assert.ok(dara.installs.find((m) => m.accountId === "claude-9").reassignedAt);
  const other = fleet.accounts.find((a) => a.email === "other@x.tech");
  assert.equal(other.last7d.total, 20, "a seat in the same org stays its own account");
  assert.equal(fleet.accounts.filter((a) => a.orphan).length, 0);
});

test("one engine login named two ways is one account; two different logins stay two", () => {
  const ag = (install, label, email, fp) =>
    cleanReport(
      buildReport({ rows: [turn(1, "openai-antigravity", 1000)], accounts: [{ id: "openai-antigravity", kind: "openai", plan: "antigravity", enabled: true, fingerprint: fp, label, email }], install, owner: install, now: NOW }),
      NOW,
    );
  const fleet = aggregateFleet(
    [ag("a.example.com", "alice", null, "aaaaaaaaaaaa"), ag("b.example.com", "alice Antigravity", "alice@gmail.com", "bbbbbbbbbbbb"), ag("c.example.com", "DEV", null, "cccccccccccc"), ag("d.example.com", "Expensive", "other@gmail.com", "dddddddddddd")],
    { now: NOW },
  );
  assert.equal(fleet.accounts.length, 3);
  const merged = fleet.accounts.find((a) => a.installs.length === 2);
  assert.equal(merged.email, "alice@gmail.com");
  assert.equal(merged.inferred, true);
  assert.equal(merged.last7d.total, 2000);
});

test("a report carries what each account spent on each model and per day, and the page gets it back per person", () => {
  const rows = [
    { at: ago(1), provider: "claude", model: "opus", usage: { input_tokens: 100, output_tokens: 10 } },
    { at: ago(2), provider: "claude", model: "sonnet", usage: { input_tokens: 40 } },
    { at: ago(30), provider: "claude", model: "opus", usage: { input_tokens: 5 } },
  ];
  const built = buildReport({ rows, accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaaaaaaaaaa", email: "x@y.z" }], install: "a.example.com", owner: "الف", now: NOW });
  assert.equal(built.usage.byAccount.claude.models.opus.last7d.total, 115);
  assert.equal(built.usage.byAccount.claude.models.sonnet.last24h.total, 40);
  assert.equal(built.usage.byAccount.claude.days.reduce((s, d) => s + d.total, 0), 155);
  const clean = cleanReport(JSON.parse(JSON.stringify(built)), NOW);
  assert.equal(clean.usage.byAccount.claude.models.opus.last7d.total, 115);
  const row = aggregateFleet([clean], { now: NOW }).installs[0].accounts[0];
  assert.deepEqual(row.models.map((m) => m.model), ["opus", "sonnet"]);
  assert.equal(row.models[0].priced, true);
  assert.equal(row.days.length, 2);
  // an older install sends neither: the row still stands
  const old = JSON.parse(JSON.stringify(built));
  delete old.usage.byAccount.claude.models;
  delete old.usage.byAccount.claude.days;
  assert.deepEqual(aggregateFleet([cleanReport(old, NOW)], { now: NOW }).installs[0].accounts[0].models, []);
});

test("pricing: model aliases and list prices; cache reads are priced, not ignored", async () => {
  const { priceOf, costOf } = await import("../src/pricing.mjs");
  // A bare alias is priced and named as the model it runs today (claude-catalog.json, which the
  // daily SDK bump moves: «Opus 5.6» today).
  const { resolveModel, versionLabel } = await import("../src/providers/claude.mjs");
  assert.equal(priceOf("opus").label, versionLabel("opus"));
  assert.equal(priceOf("sonnet").label, versionLabel("sonnet"));
  assert.equal(priceOf("opus").input, priceOf(resolveModel("opus")).input);
  assert.equal(priceOf("claude-opus-5-5").label, "Opus 5.5");
  assert.equal(priceOf("claude-opus-5-5").input, 4);
  assert.equal(priceOf("claude-opus-5-6").input, 4);
  assert.equal(priceOf("claude-sonnet-5-6").output, 10);
  assert.equal(priceOf("claude-sonnet-5").label, "Sonnet 5");
  assert.equal(priceOf("claude-haiku-5-5").output, 0.5);
  assert.equal(priceOf("claude-sonnet-4-6").input, 3);
  assert.equal(priceOf("opus[1m]").label, versionLabel("opus"));
  assert.equal(priceOf("glm-4.6"), null);
  assert.equal(priceOf("opus").weight, 2);
  // 1M of each part on Opus 5.5+: 4 + 20 + 5 (write = 1.25x input) + 0.2
  assert.equal(costOf({ input: 1e6, output: 1e6, cacheWrite: 1e6, cacheRead: 1e6 }, "opus"), 29.2);
  assert.equal(costOf({ input: 1e6 }, "glm-4.6"), 0);
});

test("the report and the fleet carry cost per model, account and install, and a plan to read it against", () => {
  const now = new Date("2026-11-01T12:00:00Z");
  const at = "2026-11-01T10:00:00Z";
  const rows = [
    { at, provider: "claude-1", model: "opus", usage: { input_tokens: 0, output_tokens: 1e6, cache_read_input_tokens: 10e6, cache_creation_input_tokens: 1e6 } },
    { at, provider: "claude-1", model: "sonnet", usage: { input_tokens: 1e6, output_tokens: 0 } },
  ];
  const acc = [{ id: "claude-1", kind: "claude", label: "x", fingerprint: "a".repeat(12), org: "00000000-0000-4000-8000-000000000001" }];
  const report = buildReport({ rows, accounts: acc, install: "a.example", now });
  // opus: 20 + 5 + 2 = 27; sonnet: 2
  assert.equal(report.usage.byModel.opus.cost.last24h, 27);
  assert.equal(report.usage.cost.last7d, 29);
  assert.equal(report.usage.byAccount["claude-1"].cost.last24h, 29);
  const fleet = aggregateFleet([cleanReport(report, now)], { now });
  assert.equal(fleet.totals.cost.last24h, 29);
  assert.equal(fleet.models[0].model, "opus");
  assert.equal(fleet.models[0].weight, 2);
  assert.equal(fleet.accounts[0].cost.last24h, 29);
  assert.equal(fleet.installs[0].cost.last24h, 29);
  assert.equal(fleet.plan.weeklyUsd, 0); // the test account has no name or email: not a paid plan
  // an install of an older version reports no cost: the hub prices its parts
  const old = cleanReport(report, now);
  delete old.usage.cost;
  for (const v of Object.values(old.usage.byModel)) v.cost = null;
  for (const v of Object.values(old.usage.byAccount)) v.cost = null;
  const f2 = aggregateFleet([old], { now });
  assert.equal(f2.installs[0].cost.last24h, 29);
  assert.equal(Math.round(f2.accounts[0].cost.last24h), 29);
});

test("an account stopped by payment or an expired login is one early alert naming its installs", () => {
  const broken = { state: "credit", since: ago(1) };
  const mk = (install, owner, b) => report(install, owner, { fp: "bbbbbbbbbbbb", rows: [turn(1, "claude", 1e6)], broken: b });
  const fleet = aggregateFleet([mk("a.example.com", "الف", broken), mk("b.example.com", "ب", broken), mk("c.example.com", "ج", null)], { now: NOW });
  const alerts = fleetAlerts(fleet, { now: NOW }).filter((a) => a.key.startsWith("broken:"));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].level, "critical");
  assert.match(alerts[0].text, /روی 2 نصب خراب است/);
  assert.ok(!/ج/.test(alerts[0].text.split("(").pop()));
  const auth = aggregateFleet([mk("a.example.com", "الف", { state: "auth", since: ago(1) })], { now: NOW });
  assert.match(fleetAlerts(auth, { now: NOW }).find((a) => a.key.startsWith("broken:")).text, /نشست ورودش منقضی/);
  // an old mark (older than two days) is not news
  const stale = aggregateFleet([mk("a.example.com", "الف", { state: "credit", since: ago(60) })], { now: NOW });
  assert.equal(fleetAlerts(stale, { now: NOW }).filter((a) => a.key.startsWith("broken:")).length, 0);
});

test("forecast: the week will fill before its reset at the current pace, said once, below the 80% line", () => {
  // 3.5 of 7 days gone, 60% used -> ~120% at reset
  const reset = new Date(NOW.getTime() + 3.5 * 86_400_000).toISOString();
  const r = (weekly, rs = reset) => report("a.example.com", "الف", { fp: "cccccccccccc", rows: [turn(1, "claude", 1e6)], weekly, reset: rs });
  const hit = fleetAlerts(aggregateFleet([r(60)], { now: NOW }), { now: NOW }).filter((a) => a.key.startsWith("forecast:"));
  assert.equal(hit.length, 1);
  assert.match(hit[0].text, /پیش از ریست/);
  // slow pace: no forecast; first day: no forecast; already past 80%: the normal alert speaks
  assert.equal(fleetAlerts(aggregateFleet([r(40)], { now: NOW }), { now: NOW }).filter((a) => a.key.startsWith("forecast:")).length, 0);
  const day1 = new Date(NOW.getTime() + 6.9 * 86_400_000).toISOString();
  assert.equal(fleetAlerts(aggregateFleet([r(35, day1)], { now: NOW }), { now: NOW }).filter((a) => a.key.startsWith("forecast:")).length, 0);
  assert.equal(fleetAlerts(aggregateFleet([r(85)], { now: NOW }), { now: NOW }).filter((a) => a.key.startsWith("forecast:")).length, 0);
});

// The company's accounts (owner 2026-11-23): an account with an email on three installs is one the
// company handed out; each install is measured against them and told about itself.
const ORGS = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const slot = (id, org, extra = {}) => ({ id, kind: "claude", enabled: true, fingerprint: org ? org.slice(0, 12).replace(/-/g, "a") : "abcdefabcdef", org, ...extra });
const fleetOf = (installs) => installs.map(([install, accounts]) => cleanReport(buildReport({ accounts, install, owner: install.split(".")[0], now: NOW }), NOW));

test("roster: an account with an email on three installs is the company's; a personal one is not, unless pinned", () => {
  const reports = fleetOf([
    ["a.example.com", [slot("claude", ORGS[0], { email: "One@x.com" }), slot("claude-2", ORGS[1], { email: "two@x.com" }), slot("claude-3", ORGS[2], { email: "mine@x.com" })]],
    ["b.example.com", [slot("claude", ORGS[0]), slot("claude-2", ORGS[1])]],
    ["c.example.com", [slot("claude-5", ORGS[0]), slot("claude-6", ORGS[1], { email: "two@x.com" }), slot("claude-7", ORGS[2])]],
  ]);
  const roster = companyRoster(reports, { now: NOW });
  assert.deepEqual(roster.map((r) => r.email), ["one@x.com", "two@x.com"]);
  // ORGS[2] is on two installs only: a candidate the owner may pin.
  assert.deepEqual(rosterCandidates(reports, roster, { now: NOW }).map((c) => c.org), [ORGS[2]]);
  assert.equal(companyRoster(reports, { overrides: { add: [ORGS[2]] }, now: NOW }).length, 3);
  assert.equal(companyRoster(reports, { overrides: { drop: [ORGS[0]] }, now: NOW }).length, 1);
  // A day-old report says nothing about now.
  const old = reports.map((r) => ({ ...r, at: ago(30) }));
  assert.equal(companyRoster(old, { now: NOW }).length, 0);
});

test("coverage: each company account is ok, broken or missing; other slots are named for what they are", () => {
  const roster = [{ org: ORGS[0], email: "one@x.com", name: "one@x.com" }, { org: ORGS[1], email: "two@x.com", name: "two@x.com" }, { org: ORGS[2], email: "three@x.com", name: "three@x.com" }];
  const [r] = fleetOf([[
    "a.example.com",
    [
      slot("claude", ORGS[0]),
      slot("claude-2", null, { email: "two@x.com", broken: { state: "auth", since: ago(1) } }),
      slot("claude-3", "44444444-4444-4444-8444-444444444444", { email: "me@y.com" }),
      slot("claude-4", null),
      { id: "claude-5", kind: "claude", enabled: true, fingerprint: null },
      { id: "openai", kind: "openai", enabled: true },
    ],
  ]]);
  const c = installCoverage(r, roster);
  assert.equal(c.have, 1);
  assert.equal(c.total, 3);
  assert.deepEqual(c.accounts.map((a) => a.state), ["ok", "broken", "missing"]);
  assert.equal(c.accounts[1].broken, "auth");
  assert.deepEqual(c.extras.map((e) => [e.id, e.why]), [["claude-3", "other"], ["claude-4", "noid"], ["claude-5", "empty"]]);
});

test("coverage alerts: one message a day for the gaps; an account broken on every install is the account's fault", () => {
  const roster = [{ org: ORGS[0], email: "one@x.com", name: "one@x.com" }, { org: ORGS[1], email: "two@x.com", name: "two@x.com" }];
  const reports = fleetOf([
    ["a.example.com", [slot("claude", ORGS[0]), slot("claude-2", ORGS[1], { broken: { state: "auth", since: ago(1) } })]],
    ["b.example.com", [slot("claude", ORGS[0]), slot("claude-2", ORGS[1], { broken: { state: "auth", since: ago(2) } })]],
    ["c.example.com", [slot("claude", ORGS[0])]],
  ]);
  const cov = fleetCoverage(reports, roster, { now: NOW });
  const alerts = coverageAlerts(cov, roster, { now: NOW });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].level, "critical");
  assert.match(alerts[0].text, /two@x\.com.*همهٔ نصب‌ها/);
  // One install missing the healthy one: the daily gap message names it.
  const more = fleetOf([["d.example.com", [slot("claude-2", ORGS[1])]]]);
  const cov2 = fleetCoverage([...reports, ...more], roster, { now: NOW });
  const a2 = coverageAlerts(cov2, roster, { now: NOW });
  const gap = a2.find((a) => a.key.startsWith("coverage:"));
  assert.match(gap.text, /^\d+ نصب/);
  assert.match(gap.text, /d: 1 از 2 \(one\)/);
  assert.equal(gap.cooldownMs, 86_400_000);
});

test("the hub answers each member with its own coverage; the member keeps it for its status page", async () => {
  const store = memStore();
  const acc = createAccounting({ store, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => null, now: () => NOW });
  const app = fakeApp();
  acc.routes(app, { authenticate: () => ({ userId: "net-d-example-com", label: "د" }) });
  acc.ownerRoutes(app);
  for (const r of fleetOf([["a.example.com", [slot("claude", ORGS[0], { email: "one@x.com" })]], ["b.example.com", [slot("claude", ORGS[0])]], ["c.example.com", [slot("claude", ORGS[0])]]])) acc.keep(r);
  const [mine] = fleetOf([["d.example.com", [slot("claude-4", null)]]]);
  const c = ctx({ report: mine });
  await app.routes["POST /api/public/network/usage"](c);
  assert.equal(c.out.status, 200);
  const company = c.out.b.company;
  assert.equal(company.have, 0);
  assert.equal(company.total, 1);
  assert.equal(company.roster[0].email, "one@x.com");
  // On the member: the doctor reads what the hub said.
  const { checks, names } = companyChecks(company, NOW.getTime());
  assert.equal(checks[0].level, "warn");
  assert.equal(checks[0].fix.id, "wizard");
  assert.match(checks[0].detail, /one@x\.com: وارد نشده/);
  assert.equal(checks[1].id, "company-accounts:unknown");
  assert.equal(names["claude-4"], undefined, "an unknown account names nothing (no «(اکانتش معلوم نیست)» on the engine)");
  // A stale answer (two days old) shows nothing rather than an old picture.
  assert.equal(companyChecks({ ...company, at: ago(60) }, NOW.getTime()).checks.length, 0);
  // The owner pins and drops on the hub.
  const g = ctx();
  await app.routes["GET /api/accounting"](g);
  assert.equal(g.out.b.roster.length, 1);
  assert.equal(g.out.b.coverage.find((x) => x.install === "d.example.com").have, 0);
  const p = ctx({ org: ORGS[0], include: false });
  await app.routes["PUT /api/accounting/roster"](p);
  assert.equal(p.out.b.roster.length, 0);
  assert.equal(typeof KV_COMPANY, "string");
});

// The maintainer's announcement (2026-11-24): set on the hub, carried on every usage answer, pushed to
// connected members, accepted by a member only from the hub, gone once it expires.
test("announcement: the hub sets it, members get it from the hub only, it expires", async () => {
  const { cleanAnnouncement, KV_ANNOUNCEMENT } = await import("../src/accounting.mjs");
  const pushed = [];
  const hubStore = memStore();
  const network = { list: () => [{ id: "net-a", connected: true }, { id: "net-b", connected: false }], post: async (id, path, body) => (pushed.push({ id, path, body }), { ok: true }) };
  const hub = createAccounting({ store: hubStore, network, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => null, now: () => NOW });
  const app = fakeApp();
  hub.routes(app, { authenticate: () => ({ userId: "net-a-example-com", label: "الف" }) });
  hub.ownerRoutes(app);
  let c = ctx({ text: "  اکانت acct1 فعلاً خاموش است  ", level: "warn", hours: 24 });
  await app.routes["PUT /api/announcement"](c);
  assert.equal(c.out.status, 200);
  assert.equal(c.out.b.announcement.text, "اکانت acct1 فعلاً خاموش است");
  assert.equal(c.out.b.sent, 1);
  assert.equal(pushed[0].path, "/api/public/network/announcement");
  c = ctx();
  await app.routes["GET /api/announcement"](c);
  assert.equal(c.out.b.canEdit, true);
  assert.equal(c.out.b.announcement.level, "warn");
  // A member's usage report is answered with it.
  const r = buildReport({ rows: [], install: "a.example.com", owner: "الف", now: NOW });
  c = ctx({ report: r });
  await app.routes["POST /api/public/network/usage"](c);
  assert.equal(c.out.b.announcement.id, hubStore.getKv(KV_ANNOUNCEMENT).id);
  // On a member: only the hub may set it.
  const memberStore = memStore();
  const member = createAccounting({ store: memberStore, supportHost: () => "hub.example.com", selfHost: () => "a.example.com", collect: async () => null, now: () => NOW });
  let who = { userId: "net-x-example-com" };
  const mApp = fakeApp();
  member.routes(mApp, { authenticate: () => who });
  member.ownerRoutes(mApp);
  c = ctx({ announcement: pushed[0].body.announcement });
  await mApp.routes["POST /api/public/network/announcement"](c);
  assert.equal(c.out.status, 403);
  who = { userId: "net-hub-example-com" };
  c = ctx({ announcement: pushed[0].body.announcement });
  await mApp.routes["POST /api/public/network/announcement"](c);
  assert.equal(c.out.status, 200);
  c = ctx();
  await mApp.routes["GET /api/announcement"](c);
  assert.equal(c.out.b.canEdit, false);
  assert.equal(c.out.b.announcement.text, "اکانت acct1 فعلاً خاموش است");
  c = ctx({ text: "x" });
  await mApp.routes["PUT /api/announcement"](c);
  assert.equal(c.out.status, 404);
  // Expired, or junk: nothing.
  assert.equal(cleanAnnouncement({ id: "abcd1234", text: "x", until: ago(1) }, NOW), null);
  assert.equal(cleanAnnouncement({ id: "../x", text: "x" }, NOW), null);
  // Taken back on the hub: members are told null.
  c = ctx();
  await app.routes["DELETE /api/announcement"](c);
  assert.equal(c.out.b.announcement, null);
  assert.equal(pushed.at(-1).body.announcement, null);
});

test("aggregateFleet flags brokenAll and legacy unnamed accounts cleanly", () => {
  const uuid = "11111111-1111-1111-1111-111111111111";
  const rOk = cleanReport(
    buildReport({
      rows: [turn(1, "claude", 1e5)],
      accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaa1111bbbb", org: uuid, email: "live@example.com", label: "Live", windows: [{ label: "هفتگی", percentage: 20, resetAt: Date.parse(weekReset) }] }],
      install: "live.example.com",
      owner: "سالم",
      now: NOW,
    }),
    NOW,
  );
  const rDead = report("dead.example.com", "قدیمی", {
    fp: "dddd4444eeee",
    rows: [],
    reset: "2026-10-25T00:00:00Z",
    broken: { state: "auth", since: ago(2) },
  });
  const fleet = aggregateFleet([rOk, rDead], { now: NOW });
  const liveAcc = fleet.accounts.find((a) => a.org === uuid);
  const deadAcc = fleet.accounts.find((a) => a.fingerprints.includes("dddd4444eeee"));
  assert.equal(liveAcc.brokenAll, false);
  assert.equal(liveAcc.isLegacy, false);
  assert.equal(deadAcc.brokenAll, true);
  assert.equal(deadAcc.isLegacy, true);
});

test("buildReport splits Tehran-today usage and formatHourlyDigest ranks top users cleanly", async () => {
  // 2026-11-30T06:30:00Z = 10:00 Tehran; 00:00 Tehran was 2026-11-29T20:30:00Z.
  const tNow = new Date("2026-11-30T06:30:00Z");
  const uuid = "22222222-2222-2222-2222-222222222222";
  const rA = cleanReport(
    buildReport({
      rows: [
        { at: "2026-11-30T05:00:00Z", provider: "claude", model: "claude-sonnet-4-5", usage: { input_tokens: 200_000, output_tokens: 100_000 } },
        // Before Tehran midnight (19:00Z = 22:30 Tehran previous night): counted in 24h, NOT in today.
        { at: "2026-11-29T19:00:00Z", provider: "claude", model: "claude-sonnet-4-5", usage: { input_tokens: 500_000, output_tokens: 200_000 } },
      ],
      accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaa1111bbbb", org: uuid, email: "team@example.com", label: "TeamA", windowsAt: tNow.toISOString(), windows: { five_hour: { percent: 42, resetsAt: "2026-11-30T08:30:00Z" }, seven_day: { percent: 60, resetsAt: "2026-12-03T00:00:00Z" } } }],
      install: "a.example.com",
      owner: "آیدا تهرانی",
      now: tNow,
    }),
    tNow,
  );
  const rB = cleanReport(
    buildReport({
      rows: [{ at: "2026-11-30T04:00:00Z", provider: "claude", model: "claude-sonnet-4-5", usage: { input_tokens: 50_000, output_tokens: 10_000 } }],
      accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaa1111bbbb", org: uuid, email: "team@example.com", label: "TeamA", windows: { five_hour: { percent: 42, resetsAt: "2026-11-30T08:30:00Z" } } }],
      install: "b.example.com",
      owner: "علیرضا نیک",
      now: tNow,
    }),
    tNow,
  );
  assert.equal(rA.usage.today.input, 200_000);
  assert.equal(rA.usage.last24h.input, 700_000);

  const fleet = aggregateFleet([rA, rB], { now: tNow });
  const digest = formatHourlyDigest(fleet, { now: tNow });
  assert.match(digest, /10:00/);
  assert.match(digest, /team@example\.com/);
  assert.match(digest, /۵س: 42٪/);
  assert.match(digest, /۷ر: 60٪/);
  assert.match(digest, /🥇 آیدا تهرانی/);
  assert.match(digest, /🥈 علیرضا نیک/);
  assert.ok(digest.indexOf("آیدا تهرانی") < digest.indexOf("علیرضا نیک"));

  // sendHourly deduplicates within the same Tehran hour.
  const sent = [];
  const kv = new Map();
  const acc = createAccounting({
    store: { getKv: (k) => kv.get(k), setKv: (k, v) => kv.set(k, v) },
    supportHost: () => "hub.example.com",
    selfHost: () => "hub.example.com",
    collect: async () => rA,
    notify: async (txt) => sent.push(txt),
    now: () => tNow,
  });
  acc.keep(rA);
  const first = await acc.sendHourly();
  const second = await acc.sendHourly();
  assert.equal(first.ok, true);
  assert.equal(second.skipped, "already_sent");
  assert.equal(sent.length, 1);

  // The bot is where the owner reads it, with bullets (its HTML has no tables); the owner's own account (Premium emoji, a
  // rich table) sends only when there is no bot.
  const viaPremium = [];
  const bot = [];
  const mk = ({ notify, premium }) => {
    const k = new Map();
    const a = createAccounting({ store: { getKv: (key) => k.get(key), setKv: (key, v) => k.set(key, v) }, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => rA, notify, notifyPremium: premium, log: { error() {} }, now: () => tNow });
    a.keep(rA);
    return a;
  };
  const viaBot = await mk({ notify: async (txt) => bot.push(txt), premium: async (txt) => (viaPremium.push(txt), true) }).sendHourly();
  assert.equal(viaBot.via, "bot");
  assert.equal(viaPremium.length, 0, "the account does not send when the bot can");
  assert.ok(/^## /.test(bot[0]) && !/^\| نفر/m.test(bot[0]), "bot text: a heading and no people table");
  // A group named in the state gets it through the bot, not the owner's chat.
  const groupSent = [];
  const kg = new Map([["accounting:hourly", { enabled: true, chatId: "-1005741289428" }]]);
  const ag = createAccounting({ store: { getKv: (key) => kg.get(key), setKv: (key, v) => kg.set(key, v) }, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => rA, notify: async (txt) => bot.push(txt), notifyChat: async (chat, txt, opts) => groupSent.push([chat, txt, opts]), log: { error() {} }, now: () => tNow });
  ag.keep(rA);
  const toGroup = await ag.sendHourly();
  assert.equal(toGroup.via, "group");
  assert.equal(groupSent[0][0], "-1005741289428");
  assert.equal(groupSent[0][2], undefined, "no topic: the group itself");
  kg.set("accounting:hourly", { enabled: true, chatId: "-1005741289428", topicId: 77 });
  const agt = createAccounting({ store: { getKv: (key) => kg.get(key), setKv: (key, v) => kg.set(key, v) }, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => rA, notify: async () => {}, notifyChat: async (chat, txt, opts) => groupSent.push([chat, txt, opts]), log: { error() {} }, now: () => tNow });
  agt.keep(rA);
  await agt.sendHourly();
  assert.deepEqual(groupSent.at(-1)[2], { threadId: 77 }, "a topic: the message goes into its thread");
  kg.set("accounting:hourly", { enabled: true, chatId: "-1005741289428" });
  assert.equal(bot.length, 1, "nothing more to the owner's bot chat");
  // every 3 hours: Tehran 10:00 is not a send hour for everyHours = 3 (a forced send still goes)
  kg.set("accounting:hourly", { enabled: true, chatId: "-1005741289428", everyHours: 3 });
  const ag3 = createAccounting({ store: { getKv: (key) => kg.get(key), setKv: (key, v) => kg.set(key, v) }, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => rA, notify: async () => {}, notifyChat: async (chat, txt) => groupSent.push([chat, txt]), log: { error() {} }, now: () => tNow });
  ag3.keep(rA);
  assert.equal((await ag3.sendHourly()).skipped, "not_this_hour");
  assert.equal((await ag3.sendHourly({ force: true })).via, "group");
  const viaAccount = await mk({ notify: null, premium: async (txt) => (viaPremium.push(txt), true) }).sendHourly();
  assert.equal(viaAccount.via, "premium");
  assert.match(viaPremium[0], /^### \S+ گروه [۱۲۳۴۵۶۷۸۹]/m, "the account sends the same rich text (groups as headings)");
  assert.equal((await mk({ notify: null, premium: async () => false }).sendHourly()).ok, false);
  // Private recipients (2026-12-09): each gets the full message from the owner's account; nothing goes to the group or the bot.
  const priv = [];
  const kp = new Map([["accounting:hourly", { enabled: true, chatId: "-1005741289428", recipients: ["me", "35131033"] }]]);
  const toGroupToo = [];
  const ap = createAccounting({ store: { getKv: (key) => kp.get(key), setKv: (key, v) => kp.set(key, v) }, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => rA, notify: async (txt) => toGroupToo.push(txt), notifyChat: async (chat, txt) => toGroupToo.push([chat, txt]), notifyPremium: async (txt, chat) => (priv.push(chat), true), log: { error() {} }, now: () => tNow });
  ap.keep(rA);
  const toPeople = await ap.sendHourly();
  assert.equal(toPeople.via, "private");
  assert.deepEqual(priv, ["me", "35131033"]);
  assert.equal(toGroupToo.length, 0, "recipients replace the group and the bot");
  // One recipient failing does not stop the other.
  const flaky = [];
  kp.set("accounting:hourly", { enabled: true, recipients: ["111111", "222222"] });
  const af = createAccounting({ store: { getKv: (key) => kp.get(key), setKv: (key, v) => kp.set(key, v) }, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => rA, notifyPremium: async (txt, chat) => { if (chat === "111111") throw new Error("peer not found"); flaky.push(chat); return true; }, log: { error() {} }, now: () => tNow });
  af.keep(rA);
  assert.deepEqual((await af.sendHourly()).sentTo, ["222222"]);
  // Each colleague gets his own group(s) from the bot; one who never pressed Start is asked by the owner's account, once a day.
  const botTo = [];
  const asked = [];
  const km = new Map([["accounting:hourly", { enabled: true, members: { "a.example.com": { id: "41026785", user: "@someone" }, "x.example.com": { id: "555555", user: null }, "nogroup.example.com": { id: "777777", user: null } } }]]);
  const am = createAccounting({ botLink: () => "https://t.me/ExampleBot", store: { getKv: (key) => km.get(key), setKv: (key, v) => km.set(key, v) }, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => rA, notifyChat: async (chat, txt) => { if (chat === "41026785") { botTo.push(txt); return true; } throw new Error("Forbidden: bot can't initiate conversation with a user"); }, notifyPremium: async (txt, chat) => (asked.push([chat, txt]), true), log: { error() {} }, now: () => tNow });
  am.keep(rA);
  const firstMembers = await am.sendMemberDigests();
  assert.deepEqual(firstMembers.sent, ["a.example.com"]);
  assert.match(botTo[0], /^### \S+ گروه [۱۲۳۴۵۶۷۸۹]/m, "his group heading");
  assert.equal(asked.length, 0, "no group for x and nogroup: nobody to invite about nothing");
  km.set("accounting:hourly", { ...km.get("accounting:hourly"), members: { "a.example.com": { id: "555555", user: "@later" } } });
  const secondMembers = await am.sendMemberDigests();
  assert.deepEqual(secondMembers.invited, ["a.example.com"]);
  assert.equal(asked[0][0], "@later");
  assert.match(asked[0][1], /t\.me\/ExampleBot/);
  assert.deepEqual((await am.sendMemberDigests()).invited, [], "not again the same day");
  const stNow = km.get("accounting:hourly");
  km.set("accounting:hourly", { ...stNow, invited: { 555555: { at: new Date(tNow.getTime() - 25 * 3600_000).toISOString(), n: 1 } } });
  assert.deepEqual((await am.sendMemberDigests()).invited, ["a.example.com"], "again the next day");
  // Two callers at once (the hourly tick and a manual send) ask each person once, not twice.
  const askedTwice = [];
  const kc = new Map([["accounting:hourly", { enabled: true, members: { "a.example.com": { id: "999999", user: null } } }]]);
  const ac = createAccounting({ botLink: () => "https://t.me/ExampleBot", store: { getKv: (key) => kc.get(key), setKv: (key, v) => kc.set(key, v) }, supportHost: () => "hub.example.com", selfHost: () => "hub.example.com", collect: async () => rA, notifyChat: async () => { throw new Error("Forbidden: bot can't initiate conversation with a user"); }, notifyPremium: async (txt, chat) => { await new Promise((r) => setTimeout(r, 20)); askedTwice.push(chat); return true; }, log: { error() {} }, now: () => tNow });
  ac.keep(rA);
  await Promise.all([ac.sendMemberDigests(), ac.sendMemberDigests()]);
  assert.equal(askedTwice.length, 1, "one invitation, however many callers");
});

test("aggregateFleet keeps Team seats with different emails separate and includes Antigravity/ZCode in hourly digest", () => {
  const tNow = new Date("2026-11-30T07:00:00Z"); // 10:30 Tehran
  const teamOrg = "33333333-3333-3333-3333-333333333333";
  const rSeat1 = cleanReport(
    buildReport({
      rows: [{ at: "2026-11-30T05:30:00Z", provider: "claude", model: "claude-sonnet-4-5", usage: { input_tokens: 100_000, output_tokens: 50_000 } }],
      accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "1111aaaa2222", org: teamOrg, email: "seat1@silverliffey.com", windowsAt: tNow.toISOString(), windows: { five_hour: { percent: 15, resetsAt: "2026-11-30T10:00:00Z" } } }],
      install: "seat1.example.com",
      owner: "نیک",
      now: tNow,
    }),
    tNow,
  );
  const rSeat2 = cleanReport(
    buildReport({
      rows: [{ at: "2026-11-30T06:00:00Z", provider: "claude", model: "claude-sonnet-4-5", usage: { input_tokens: 120_000, output_tokens: 60_000 } }],
      accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "3333bbbb4444", org: teamOrg, email: "seat2@silverliffey.com", windowsAt: tNow.toISOString(), windows: { five_hour: { percent: 45, resetsAt: "2026-11-30T10:00:00Z" } } }],
      install: "seat2.example.com",
      owner: "خواجوی",
      now: tNow,
    }),
    tNow,
  );
  const rAnti = cleanReport(
    buildReport({
      rows: [{ at: "2026-11-30T06:10:00Z", provider: "openai-antigravity", model: "gemini-4-hydrogen", usage: { input_tokens: 2_000_000, output_tokens: 500_000 } }],
      accounts: [{ id: "openai-antigravity", kind: "openai", plan: "antigravity", label: "dana-ag", enabled: true, fingerprint: "5555cccc6666", email: "dana@gmail.com" }],
      install: "dana.example.com",
      owner: "دانایی",
      now: tNow,
    }),
    tNow,
  );
  const fleet = aggregateFleet([rSeat1, rSeat2, rAnti], { now: tNow });
  const claudes = fleet.accounts.filter((a) => a.type === "claude");
  assert.equal(claudes.length, 2, "two distinct emails in the same Team org stay separate");
  assert.ok(fleet.accounts.some((a) => a.type === "antigravity"));
  const digest = formatHourlyDigest(fleet, { now: tNow });
  assert.match(digest, /seat1@silverliffey\.com/);
  assert.match(digest, /seat2@silverliffey\.com/);
  assert.match(digest, /\[Antigravity\]/);
  // Danaei used 2.5M fresh tokens on Antigravity (zero USD) and should still rank #1 by fresh tokens.
  assert.match(digest, /🥇 دانایی/);
});

// PULL (2026-12-06): the hub reads every connected install itself. Seven installs had gone silent for six days
// because their own token to the hub was refused; the hub still held a working token to each of them.
test("pull: the hub reads each connected install; an old version or a refusal is listed, not fatal; a pulled member stays quiet", async () => {
  const hubStore = memStore();
  const members = {};
  const member = (host, { old = false, refuse = false } = {}) => {
    const store = memStore();
    const acc = createAccounting({
      store,
      supportHost: () => "main.example.com",
      selfHost: () => host,
      collect: async () => buildReport({ rows: [turn(1, "claude", 1000)], accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaaaaaaaaaa", email: "x@y.z" }], install: host, owner: host.split(".")[0], now: NOW }),
      network: { memberIs: async (userId, h) => userId === `net-${h.replace(/\W/g, "-")}` },
      now: () => NOW,
    });
    const app = fakeApp();
    acc.routes(app, { authenticate: () => (refuse ? { error: "invalid token", status: 401 } : { userId: "net-main-example-com", label: "main" }) });
    members[host] = { acc, app, store, old };
    return members[host];
  };
  const a = member("a.example.com");
  const b = member("b.example.com", { old: true });
  const c = member("c.example.com", { refuse: true });
  const wrong = member("w.example.com");
  const posts = [];
  const network = {
    list: () => [
      ...["a", "b", "c", "w"].map((h) => ({ id: `${h}-example-com`, url: `https://${h}.example.com`, product: "Griffin", owner: h, connected: true })),
      { id: "off-example-com", url: "https://off.example.com", product: "Griffin", connected: false },
      { id: "main-example-com", url: "https://main.example.com", product: "Griffin", connected: true },
    ],
    post: async (id, path, body) => {
      posts.push({ id, path, body });
      const m = members[`${id.replace("-example-com", "")}.example.com`];
      if (m.old) throw new Error("http 404");
      const x = ctx(body);
      x.req.header = (h) => (h === "authorization" ? "Bearer t" : null);
      await m.app.routes["POST /api/public/network/usage-pull"](x);
      if (x.out.status !== 200) throw new Error(`http ${x.out.status}`);
      // «w» answers with a report that names somebody else.
      return id.startsWith("w-") ? { ...x.out.b, report: { ...x.out.b.report, install: "someone-else.example.com" } } : x.out.b;
    },
  };
  const sent = [];
  const hub = createAccounting({ store: hubStore, network, supportHost: () => "main.example.com", selfHost: () => "main.example.com", collect: async () => null, notify: async (t) => sent.push(t), now: () => NOW });
  const app = fakeApp();
  hub.ownerRoutes(app);
  // Another member's report is already here (a push): the pulled install's company answer is built from it.
  hub.keep(fleetOf([["a.example.com", [slot("claude", ORGS[0], { email: "one@x.com" })]]])[0]);

  const r = await hub.pullAll();
  assert.equal(r.total, 4, "the hub itself and a member with no token are not pulled");
  assert.equal(r.pulled, 1);
  assert.deepEqual(r.failed.map((f) => [f.install, Boolean(f.old)]).sort(), [["b.example.com", true], ["c.example.com", false], ["w.example.com", false]]);
  assert.match(r.failed.find((f) => f.install === "w.example.com").error, /names someone-else/);
  assert.equal(hub.reports().find((x) => x.install === "a.example.com").from, "pull a-example-com");
  assert.ok(!hub.reports().some((x) => x.install === "someone-else.example.com"), "a report for another install is refused");
  // The pull carried the hub's side too: the company answer, the announcement slot.
  const first = posts.find((p) => p.id === "a-example-com");
  assert.equal(first.path, "/api/public/network/usage-pull");
  assert.ok("announcement" in first.body && "company" in first.body);
  assert.equal(first.body.company.install, "a.example.com");
  assert.equal(members["a.example.com"].store.getKv(KV_COMPANY).install, "a.example.com");
  // The page shows how each install was last read.
  const g = ctx();
  await app.routes["GET /api/accounting"](g);
  const row = (host) => g.out.b.installs.find((i) => i.install === host);
  assert.equal(row("a.example.com").pull.ok, true);
  assert.equal(row("b.example.com"), undefined, "an install never heard from is not invented");
  const state = hubStore.getKv("accounting:pull");
  assert.equal(state["b.example.com"].ok, false);
  assert.equal(state["b.example.com"].old, true);
  // «تازه کردن» reads everyone and says how it went.
  const refresh = ctx();
  await app.routes["POST /api/accounting/refresh"](refresh);
  assert.equal(refresh.out.b.pulled, 1);
  assert.equal(refresh.out.b.failed.length, 3);
  // The pulled member stays quiet (no push to the hub); the others, not pulled, still would.
  let pushed = 0;
  const quiet = createAccounting({ store: members["a.example.com"].store, supportHost: () => "main.example.com", selfHost: () => "a.example.com", collect: async () => buildReport({ install: "a.example.com", now: NOW }), network: { list: () => [{ id: "main", connected: true, url: "https://main.example.com" }], post: async () => (pushed++, { ok: true }) }, now: () => NOW });
  assert.deepEqual(await quiet.pushOnce(), { ok: true, via: "pull" });
  assert.equal(pushed, 0);
  const loud = createAccounting({ store: members["b.example.com"].store, supportHost: () => "main.example.com", selfHost: () => "b.example.com", collect: async () => buildReport({ install: "b.example.com", now: NOW }), network: { list: () => [{ id: "main", connected: true, url: "https://main.example.com" }], post: async () => (pushed++, { ok: true }) }, now: () => NOW });
  assert.equal((await loud.pushOnce()).ok, true);
  assert.equal(pushed, 1);
  // Two days without a pull and the member pushes again (the hub cannot reach it).
  const later = createAccounting({ store: members["a.example.com"].store, supportHost: () => "main.example.com", selfHost: () => "a.example.com", collect: async () => buildReport({ install: "a.example.com", now: NOW }), network: { list: () => [{ id: "main", connected: true, url: "https://main.example.com" }], post: async () => (pushed++, { ok: true }) }, now: () => new Date(NOW.getTime() + 2 * 86_400_000) });
  assert.equal((await later.pushOnce()).via, undefined);
  assert.equal(pushed, 2);
});

test("pull: only the hub may pull a member; the hub itself is not pulled", async () => {
  const mk = (self, who) => {
    const acc = createAccounting({ store: memStore(), supportHost: () => "main.example.com", selfHost: () => self, collect: async () => buildReport({ install: self, now: NOW }), network: { memberIs: async (u, h) => u === "net-main-example-com" && h === "main.example.com" }, now: () => NOW });
    const app = fakeApp();
    acc.routes(app, { authenticate: () => who });
    return app;
  };
  const call = async (app, body = {}) => {
    const c = ctx(body);
    await app.routes["POST /api/public/network/usage-pull"](c);
    return c.out;
  };
  assert.equal((await call(mk("a.example.com", { userId: "net-main-example-com" }))).status, 200);
  assert.equal((await call(mk("a.example.com", { userId: "net-b-example-com" }))).status, 403, "another member is not the hub");
  assert.equal((await call(mk("a.example.com", { error: "invalid token", status: 401 }))).status, 401);
  assert.equal((await call(mk("main.example.com", { userId: "net-main-example-com" }))).status, 404);
});

// ---- permanent history + the company's hourly message (2026-12-06) ----
const memHistory = () => createUsageHistory(new DatabaseSync(":memory:"));

test("historyBuckets: hours and per-model days per slot; a bucket only grows when a shorter copy comes later", () => {
  const rows = [turn(1, "claude", 100, 10), turn(1.2, "claude", 50), { ...turn(30, "claude", 7), model: "sonnet" }, turn(400, "claude", 999)];
  const b = historyBuckets(rows, { hoursFrom: NOW.getTime() - 8 * 86_400_000, daysFrom: NOW.getTime() - 14 * 86_400_000 });
  assert.equal(b.claude.hours.reduce((s, x) => s + x.total, 0), 167, "400 hours old is outside the 8 days");
  assert.ok(b.claude.hours.every((x) => /^\d{4}-\d\d-\d\dT\d\d$/.test(x.h)));
  assert.deepEqual(Object.keys(b.claude.modelDays).sort(), ["opus", "sonnet"]);
  const h = memHistory();
  h.ingest("a.example.com", b, () => ({ type: "claude", email: "x@y.z", fp: "aaaaaaaaaaaa" }), NOW);
  const rowsBefore = h.daily({ install: "a.example.com" }).reduce((s, r) => s + r.total, 0);
  // the same hour, cut short by a later report's window: must not shrink the record
  const shorter = JSON.parse(JSON.stringify(b));
  shorter.claude.hours[shorter.claude.hours.length - 1].total = 1;
  h.ingest("a.example.com", shorter, () => ({ type: "claude", email: "x@y.z" }), NOW);
  assert.equal(h.daily({ install: "a.example.com" }).reduce((s, r) => s + r.total, 0), rowsBefore);
  assert.equal(h.coverage().hourRows, b.claude.hours.length);
  assert.ok(h.models({ install: "a.example.com" }).length >= 2);
});

test("boundaryShare: of the day a window opens in, only the hours from the reset on count for the model mix", () => {
  const h = memHistory();
  const hour = (hh, usd) => ({ h: `2026-12-08T${hh}`, input: 1, output: 1, cacheWrite: 0, cacheRead: 0, total: 2, turns: 1, usd });
  h.ingest("b.example.com", { claude: { hours: [hour("10", 60), hour("22", 20), hour("23", 20)], modelDays: { opus: [{ date: "2026-12-08", input: 1, output: 1, total: 2, turns: 1, usd: 50 }] } } }, () => ({ type: "claude", email: "x@y.z" }), NOW);
  const edge = h.boundaryShare({ emails: ["x@y.z"] }, "2026-12-08T23:00:00.000Z");
  assert.equal(edge.day, "2026-12-08");
  assert.equal(edge.share.get("b.example.com"), 0.2, "20 of 100 dollars of that day fall from 23:00 on");
  assert.equal(h.boundaryShare({ emails: ["x@y.z"] }, "2026-12-08T22:00:00.000Z").share.get("b.example.com"), 0.4);
  assert.equal(h.boundaryShare({ emails: ["nobody@y.z"] }, "2026-12-08T23:00:00.000Z").share.size, 0);
});

test("the hub keeps every report's buckets for good, and the history API answers from them", async () => {
  const hist = memHistory();
  const hub = createAccounting({ store: memStore(), usageHistory: hist, supportHost: () => "main.example.com", selfHost: () => "main.example.com", collect: async () => null, now: () => NOW });
  const app = fakeApp();
  hub.ownerRoutes(app);
  const rep = (rows) => cleanReport(buildReport({ rows, accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaaaaaaaaaa", email: "One@X.com" }], install: "a.example.com", owner: "الف", now: NOW }), NOW);
  hub.keep(rep([turn(2, "claude", 1000), turn(3, "claude", 500)]));
  // a month later the first rows are out of every report; the record keeps them
  const later = new Date(NOW.getTime() + 20 * 86_400_000);
  const r2 = cleanReport(buildReport({ rows: [{ ...turn(1, "claude", 40), at: new Date(later.getTime() - 3600_000).toISOString() }], accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaaaaaaaaaa", email: "one@x.com" }], install: "a.example.com", owner: "الف", now: later }), later);
  hub.keep(r2);
  const g = ctx();
  g.req.query = (k) => ({ models: "1" })[k];
  await app.routes["GET /api/accounting/history"](g);
  assert.equal(g.out.status, 200);
  assert.equal(g.out.b.daily.reduce((s, r) => s + r.total, 0), 1540, "all three turns, 20 days apart");
  assert.equal(new Set(g.out.b.daily.map((r) => r.day)).size, 2);
  assert.equal(g.out.b.daily[0].email, "one@x.com", "the identity the slot had is kept, lower-cased");
  assert.ok(g.out.b.coverage.first < g.out.b.coverage.last);
  // not on a member: the page is not there
  const member = createAccounting({ store: memStore(), usageHistory: hist, supportHost: () => "main.example.com", selfHost: () => "b.example.com", collect: async () => null, now: () => NOW });
  const mapp = fakeApp();
  member.ownerRoutes(mapp);
  const m = ctx();
  await mapp.routes["GET /api/accounting/history"](m);
  assert.equal(m.out.status, 404);
});

test("the hourly message: each company account, what it spent since its weekly reset and who spent the most", () => {
  const reset = "2026-10-22T08:00:00.000Z"; // the window began 2026-10-15T08:00Z
  const mk = (install, owner, rows, email = "dara@x.tech", fp = "aaaaaaaaaaaa") =>
    cleanReport(
      buildReport({
        rows,
        accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: fp, email, windows: [{ label: "هفتگی", percentage: 19, resetAt: Date.parse(reset) }, { label: "۵ ساعته", percentage: 34, resetAt: Date.parse("2026-10-19T14:00:00Z") }], windowsAt: ago(0.2) }],
        install,
        owner,
        now: NOW,
      }),
      NOW,
    );
  const day = (d, h) => new Date(Date.parse("2026-10-15T00:00:00Z") + d * 86_400_000 + h * 3600_000).toISOString();
  const rows = (install, list) => list.map(([d, h, input]) => ({ at: day(d, h), provider: "claude", model: "opus", usage: { input_tokens: input } }));
  const reports = [
    mk("a.example.com", "نادری", [...rows("a", [[0, 9, 7e6], [1, 3, 5e6], [4, 5, 11e6], [3, 20, 1e6]]), turn(1, "claude", 2e6)]),
    mk("b.example.com", "حمیدی", rows("b", [[2, 4, 3e6], [4, 22, 1e6]])),
    mk("c.example.com", "جدا", [turn(2, "claude", 9e6)], "other@x.tech", "bbbbbbbbbbbb"),
  ];
  const hist = memHistory();
  const hub = createAccounting({ store: memStore(), usageHistory: hist, supportHost: () => "main.example.com", selfHost: () => "main.example.com", collect: async () => null, now: () => NOW });
  for (const r of reports) hub.keep(r);
  // an install whose rows are older than the window start: not in «since the reset»
  hist.ingest("a.example.com", { claude: { hours: [{ h: "2026-10-10T05", input: 5e7, output: 0, cacheWrite: 0, cacheRead: 0, total: 5e7, turns: 1, usd: 99 }], modelDays: {} } }, () => ({ type: "claude", email: "dara@x.tech" }), NOW);
  const text = formatCompanyDigest(aggregateFleet(reports, { now: NOW }), hist, { now: NOW });
  assert.match(text, /مصرف اکانت‌های شرکت/);
  assert.match(text, /dara/);
  assert.match(text, /هفتگی ۱۹٪/);
  // a: 7+5+1+11+2 = 26M, b: 3M (its 22:00 turn is in the future); the 50M hour before the window start is left out
  assert.match(text, /از ریست هفتگی: ۲۹٫۰ میلیون توکن/);
  // each person's share of the account, the share of the weekly 19% it makes, and the model
  assert.match(text, /👤 نادری · ۹۰٪ \(۱۷٪ از هفتگی\)\n\u200F\s+Opus/);
  assert.match(text, /👤 حمیدی · ۱۰٪ \(۲٪ از هفتگی\)\n\u200F\s+Opus/);
  assert.ok(!/(^|[^\d.])(5\d|79)\.\dM/.test(text), "the hour before the window is not counted");
  // the other seat is its own account line, with its own top user
  assert.match(text, /other/);
  assert.match(text, /👤 جدا · ۱۰۰٪/);
  assert.ok(!/پرمصرف:/.test(text));
  // detail adds tokens per person
  const detailed = formatCompanyDigest(aggregateFleet(reports, { now: NOW }), hist, { now: NOW, detail: true });
  assert.match(detailed, /👤 نادری · ۹۰٪ \(۱۷٪ از هفتگی\) · ۲۶٫۰ میلیون توکن/);
  assert.ok(!/\d{4}-\d\d-\d\dT/.test(text), "no UTC timestamps");
  // the short message the hub really sends: one line per account, one per person, nothing else
  const short = formatCompanyCompact(aggregateFleet(reports, { now: NOW }), hist, { now: NOW });
  assert.match(short, /### ✅ گروه [۱۲] · ۵ ساعته ۳۴٪ · هفتگی ۱۹٪/, "the summary table numbers the groups, no account name");
  assert.ok(!/dara/.test(short), "the account name is not shown");
    assert.match(short, /\| نادری \| \*\*۹۰٪\*\* \| Opus \|/);
  assert.match(short, /\| حمیدی \| \*\*۱۰٪\*\* \| Opus \|/);
  assert.ok(!/میلیون|دلار|ریست|🔄/.test(short), "no tokens, dollars or reset times");
  assert.ok(short.split("\n").length <= 24, "short");
  // no history yet (or no window): it says so, never a made-up number
  const empty = formatCompanyDigest(aggregateFleet(reports, { now: NOW }), memHistory(), { now: NOW });
  assert.match(empty, /از ریست هفتگی: مصرفی ثبت نشده/);
});

test("modelShort and the per-person model split", () => {
  assert.equal(modelShort("claude-opus-4-5-20251101"), "Opus 4.5");
  assert.equal(modelShort("claude-sonnet-4-5"), "Sonnet 4.5");
  assert.equal(modelShort("claude-3-5-haiku-latest"), "Haiku 3.5");
  assert.equal(modelShort("opus"), "Opus");
  const hist = memHistory();
  const day = (d) => `2026-10-${String(d).padStart(2, "0")}`;
  hist.ingest(
    "a.example.com",
    { claude: { hours: [], modelDays: { "claude-opus-4-5": [{ date: day(20), input: 700, output: 0, cacheWrite: 0, cacheRead: 5000, total: 5700, turns: 3, usd: 1 }], "claude-sonnet-4-5": [{ date: day(20), input: 300, output: 0, cacheWrite: 0, cacheRead: 0, total: 300, turns: 1, usd: 0.1 }, { date: day(5), input: 9e6, output: 0, cacheWrite: 0, cacheRead: 0, total: 9e6, turns: 9, usd: 9 }] } } },
    () => ({ type: "claude", email: "x@y.z" }),
    NOW,
  );
  const rows = hist.modelsSince({ emails: ["x@y.z"] }, day(15));
  assert.deepEqual(rows.map((r) => r.model).sort(), ["claude-opus-4-5", "claude-sonnet-4-5"]);
  assert.equal(rows.find((r) => r.model === "claude-sonnet-4-5").total, 300, "the day before the reset is left out");
});

test("backfill: the hub reads an install's older usage a week at a time into the permanent record, skipping the empty weeks", async () => {
  // This install's own database: usage on three days in October, long before any report window.
  const own = [
    { at: "2026-10-03T10:15:00.000Z", provider: "claude", model: "opus", usage: { input_tokens: 1000 } },
    { at: "2026-10-03T10:45:00.000Z", provider: "claude", model: "opus", usage: { input_tokens: 500 } },
    { at: "2026-10-12T23:59:00.000Z", provider: "claude-2", model: "sonnet", usage: { input_tokens: 70 } },
    { at: "2026-10-13T00:01:00.000Z", provider: "claude-2", model: "sonnet", usage: { input_tokens: 30 } },
  ];
  const asked = [];
  const memberStore = memStore();
  const member = createAccounting({
    store: memberStore,
    supportHost: () => "main.example.com",
    selfHost: () => "a.example.com",
    collect: async () => null,
    usageRows: (from, to) => (asked.push([from.slice(0, 10), to.slice(0, 10)]), own.filter((r) => r.at >= from && r.at < to)),
    firstUsageAt: () => own[0].at,
    network: { memberIs: async (u, h) => u === "net-main-example-com" && h === "main.example.com" },
    now: () => NOW,
  });
  const mapp = fakeApp();
  member.routes(mapp, { authenticate: () => ({ userId: "net-main-example-com" }) });
  const call = async (body) => {
    const c = ctx(body);
    await mapp.routes["POST /api/public/network/usage-pull"](c);
    return c.out;
  };
  assert.equal((await call({ backfill: { from: "2026-10-05", to: "2026-10-01" } })).status, 400, "an upside-down window");
  assert.equal((await call({ backfill: { from: "2026-01-01", to: "2026-10-01" } })).status, 400, "more than 15 days at once");
  assert.equal((await call({ backfill: { from: "nope", to: "2026-10-01" } })).status, 400);
  const probe = await call({ backfill: { from: "2026-10-01", to: "2026-10-08" } });
  assert.equal(probe.status, 200);
  assert.equal(probe.b.rows, 2);
  assert.equal(probe.b.history.claude.hours.length, 1, "two turns in one hour are one bucket");
  assert.equal(probe.b.history.claude.hours[0].total, 1500);
  asked.length = 0;

  const hist = memHistory();
  const hubStore = memStore();
  const hub = createAccounting({
    store: hubStore,
    usageHistory: hist,
    supportHost: () => "main.example.com",
    selfHost: () => "main.example.com",
    collect: async () => null,
    network: {
      list: () => [{ id: "a-example-com", url: "https://a.example.com", product: "Griffin", owner: "الف", connected: true }, { id: "old-example-com", url: "https://old.example.com", product: "Griffin", connected: true }],
      post: async (id, path, body) => {
        if (id.startsWith("old-")) throw new Error("http 404");
        const x = ctx(body);
        await mapp.routes["POST /api/public/network/usage-pull"](x);
        if (x.out.status !== 200) throw new Error(`http ${x.out.status}`);
        return x.out.b;
      },
    },
    now: () => NOW,
  });
  // The hub already knows who the slots are, from this install's last report.
  hub.keep(cleanReport(buildReport({ rows: [], accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaaaaaaaaaa", email: "dara@x.tech" }, { id: "claude-2", kind: "claude", enabled: true, fingerprint: "bbbbbbbbbbbb", email: "two@x.tech" }], install: "a.example.com", owner: "الف", now: NOW }), NOW));
  const status = await hub.backfill({ from: "2026-08-01", to: "2026-10-20" });
  assert.equal(status.state, "done");
  assert.equal(status.installs["a.example.com"].state, "done");
  assert.equal(status.installs["a.example.com"].first, "2026-10-03");
  assert.equal(status.installs["old.example.com"].state, "failed");
  assert.equal(status.installs["old.example.com"].old, true, "an install of an older version is named as such");
  // August and September are empty: after the first answer the hub jumped to the first record instead of walking nine empty weeks
  assert.ok(asked.length <= 6, `asked ${asked.length} windows: ${JSON.stringify(asked)}`);
  const days = hist.daily({ install: "a.example.com" });
  assert.deepEqual(days.map((d) => [d.day, d.account, d.total]), [["2026-10-03", "claude", 1500], ["2026-10-12", "claude-2", 70], ["2026-10-13", "claude-2", 30]]);
  assert.equal(days[0].email, "dara@x.tech", "each slot's identity comes from the install's report");
  assert.equal(hist.models({ install: "a.example.com" }).length, 3);
  // Reading it again changes nothing (buckets are replaced, not added)
  await hub.backfill({ from: "2026-08-01", to: "2026-10-20" });
  assert.equal(hist.daily({ install: "a.example.com" }).reduce((s, d) => s + d.total, 0), 1600);
  // the owner's routes: start and status
  const app = fakeApp();
  hub.ownerRoutes(app);
  const g = ctx();
  await app.routes["GET /api/accounting/backfill"](g);
  assert.equal(g.out.b.status.state, "done");
  assert.equal(g.out.b.coverage.first, "2026-10-03");
});

test("backfill: an install that answers with a report only is an older version; a slow install is asked again with narrower windows", async () => {
  const hist = memHistory();
  const asks = [];
  let slowLeft = 2;
  const day = { hours: [{ h: "2026-10-03T10", input: 5, output: 0, cacheWrite: 0, cacheRead: 0, total: 5, turns: 1, usd: 0 }] };
  const hub = createAccounting({
    store: memStore(),
    usageHistory: hist,
    supportHost: () => "main.example.com",
    selfHost: () => "main.example.com",
    collect: async () => null,
    network: {
      list: () => [
        { id: "mid-example-com", url: "https://mid.example.com", product: "Griffin", connected: true },
        { id: "slow-example-com", url: "https://slow.example.com", product: "Griffin", connected: true },
        { id: "dead-example-com", url: "https://dead.example.com", product: "Griffin", connected: true },
      ],
      post: async (id, path, body) => {
        if (id.startsWith("mid-")) return { ok: true, report: { install: "mid.example.com" } }; // pull without backfill
        if (id.startsWith("dead-")) throw new Error("The operation was aborted due to timeout");
        asks.push([body.backfill.from, body.backfill.to]);
        if (slowLeft > 0) {
          slowLeft -= 1;
          throw new Error("The operation was aborted due to timeout");
        }
        return { ok: true, first: "2026-10-03T10:00:00.000Z", rows: 1, history: { claude: day } };
      },
    },
    now: () => NOW,
  });
  const status = await hub.backfill({ from: "2026-10-01", to: "2026-10-15" });
  assert.equal(status.installs["mid.example.com"].state, "failed");
  assert.equal(status.installs["mid.example.com"].old, true, "a report with no history is an older version, not a fault");
  assert.equal(status.installs["slow.example.com"].state, "done", "two timeouts, then it answered");
  assert.ok(asks.length >= 3 && asks[0][0] === asks[1][0] && asks[2][1] > asks[2][0]);
  const widths = asks.map(([a, b]) => (Date.parse(b) - Date.parse(a)) / 86400000);
  assert.ok(widths[1] < widths[0] && widths[2] <= widths[1], `windows narrow after a timeout: ${widths}`);
  assert.equal(status.installs["dead.example.com"].state, "failed", "an install that never answers fails after a bounded number of tries");
  assert.equal(status.state, "done");
});

test("the real store: usageRows reads a window of the past, firstUsageAt says when the record starts", async (t) => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { openStore } = await import("../src/db.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-usage-window-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(path.join(dir, "griffin.sqlite"));
  const chat = store.createChat({ title: "x" });
  assert.equal(store.firstUsageAt(), null, "nothing recorded yet");
  const add = (at, tokens) => store.db.prepare("INSERT INTO events (chat_id, run_id, type, data, at) VALUES (?, NULL, 'usage', ?, ?)").run(chat.id, JSON.stringify({ input_tokens: tokens }), at);
  add("2026-10-03T10:00:00.000Z", 1);
  add("2026-10-10T10:00:00.000Z", 20);
  add("2026-10-20T10:00:00.000Z", 300);
  assert.equal(store.firstUsageAt(), "2026-10-03T10:00:00.000Z");
  assert.deepEqual(store.usageRows("2026-10-01T00:00:00.000Z").map((r) => r.usage.input_tokens), [1, 20, 300], "no upper bound: as before");
  assert.deepEqual(store.usageRows("2026-10-05T00:00:00.000Z", "2026-10-15T00:00:00.000Z").map((r) => r.usage.input_tokens), [20], "a window: the end is exclusive");
  assert.deepEqual(store.usageRows("2026-10-10T10:00:00.000Z", "2026-10-20T10:00:00.000Z").map((r) => r.usage.input_tokens), [20]);
});

test("a plan window whose reset time has passed is over: 0% and expired, not the old 100%", () => {
  const w = { five_hour: { percent: 100, resetsAt: "2026-12-06T11:10:00.000Z" }, seven_day: { percent: 48, resetsAt: "2026-12-08T23:00:00.000Z" } };
  const out = expireWindows(w, new Date("2026-12-06T11:20:00.000Z"));
  assert.equal(out.five_hour.percent, 0);
  assert.equal(out.five_hour.expired, true);
  assert.equal(out.five_hour.was, 100);
  assert.equal(out.seven_day.percent, 48, "the weekly one is still running");
  assert.equal(expireWindows(null), null);
  // through the fleet: the account reads 0% on the 5-hour window, and the short message does not call it full
  const NOWX = new Date("2026-12-06T11:20:00.000Z");
  const r = cleanReport(
    buildReport({
      rows: [turn(0.01, "claude", 1000)],
      accounts: [{ id: "claude", kind: "claude", enabled: true, fingerprint: "aaaaaaaaaaaa", email: "x@y.tech", windows: [{ label: "۵ ساعته", percentage: 100, resetAt: Date.parse("2026-12-06T11:10:00Z") }, { label: "هفتگی", percentage: 48, resetAt: Date.parse("2026-12-08T23:00:00Z") }], windowsAt: new Date(NOWX - 1000).toISOString() }],
      install: "a.example.com",
      owner: "نادری",
      now: NOWX,
    }),
    NOWX,
  );
  const fleet = aggregateFleet([r], { now: NOWX });
  const acc = fleet.accounts.find((a) => a.email === "x@y.tech");
  assert.equal(acc.windows.five_hour.percent, 0);
  assert.equal(acc.windows.five_hour.expired, true);
  const msg = formatCompanyCompact(fleet, memHistory(), { now: NOWX });
  assert.ok(!/‼️/.test(msg) && !/۵ ساعته ۱۰۰٪/.test(msg), "an over window is not shown as full");
});
