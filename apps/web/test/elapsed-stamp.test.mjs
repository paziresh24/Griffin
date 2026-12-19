import test from "node:test";
import assert from "node:assert/strict";
import { parseStamp, fullAgo } from "../src/elapsed.js";

test("parseStamp: a SQLite time without a zone is UTC, not the browser's local time", () => {
  assert.equal(parseStamp("2026-12-18 07:30:00").toISOString(), "2026-12-18T07:30:00.000Z");
  assert.equal(parseStamp("2026-12-18T07:30:00").toISOString(), "2026-12-18T07:30:00.000Z");
  assert.equal(parseStamp("2026-12-18T07:30:00+03:30").toISOString(), "2026-12-18T04:00:00.000Z");
  assert.equal(parseStamp("2026-12-18T07:30:00.000Z").toISOString(), "2026-12-18T07:30:00.000Z");
});

test("parseStamp: numbers, bad input", () => {
  assert.equal(parseStamp(1_700_000_000_000).getTime(), 1_700_000_000_000);
  assert.equal(parseStamp(1_700_000_000).getTime(), 1_700_000_000_000);
  assert.equal(parseStamp(""), null);
  assert.equal(parseStamp("nope"), null);
});

test("fullAgo reads a zone-less stamp as UTC", () => {
  const now = new Date("2026-12-18T08:00:00Z");
  assert.match(fullAgo("2026-12-18 07:30:00", now), /۳۰|30/);
});
