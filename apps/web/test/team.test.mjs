// Team management on the page: invite links route to their own page; an admin has «تیم» in Settings.
import test from "node:test";
import assert from "node:assert/strict";
import { inviteCode } from "../src/guest.js";
import { pagesFor } from "../src/settings-map.js";

test("an invite link is its own page; anything else is not", () => {
  assert.equal(inviteCode("#/invite/abcdefghijklmnopqrstuvwxyz012345"), "abcdefghijklmnopqrstuvwxyz012345");
  assert.equal(inviteCode("#/invite/short"), null);
  assert.equal(inviteCode("#/invite/abcdefghijklmnopqrstuvwxyz012345/x"), null);
  assert.equal(inviteCode("#/c/abcdefghijklmnopqrstuvwxyz012345"), null);
});

test("settings: the owner and admins have «تیم»; a member and a viewer do not", () => {
  const ids = (...args) => pagesFor(...args).flatMap((p) => p.sections.map((s) => s.id));
  assert.ok(ids(false).includes("users"));
  assert.ok(ids(false, true, true).includes("users"));
  assert.equal(ids(false, true, false).includes("users"), false);
  for (const id of ["team-usage", "team-log", "team-defaults"]) {
    assert.ok(ids(false, true, true).includes(id), `an admin has ${id}`);
    assert.equal(ids(false, true, false).includes(id), false, `a member does not have ${id}`);
  }
  assert.equal(ids(false, true, true).includes("secrets"), false, "an admin never sees the owner's secrets page");
  for (const id of ["providers", "tokens", "config", "features"]) assert.ok(ids(false, true, true).includes(id), `an admin runs ${id}`);
  for (const id of ["connections", "mcp", "agents", "knowledge"]) assert.equal(ids(false, true, true).includes(id), false, `${id} stays the owner's`);
  assert.equal(ids(false, true, false).includes("providers"), false, "a member does not");
});

test("a team number field takes either digit set", async () => {
  const { latinDigits } = await import("../src/i18n.js");
  assert.equal(latinDigits("۱٬۵۰۰٬۰۰۰"), "1500000");
  assert.equal(latinDigits("١٥٠"), "150");
  assert.equal(latinDigits("2,000,000"), "2000000");
  assert.equal(latinDigits(""), "");
});
