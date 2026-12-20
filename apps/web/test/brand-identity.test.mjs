// The web app names no install's assistant or owner itself: the server says who (brand.js), and a
// fresh browser takes the install's skin.
import test from "node:test";
import assert from "node:assert/strict";
import { AGENT_META, BRAND, loadBrand } from "../src/brand.js";
import { tabTitle } from "../src/tab-title.js";

test("an install shows its own assistant name, the server's blurb and its skin; the tab ends in the assistant", async () => {
  const skins = [];
  const answers = {
    "/api/public/brand/info": { name: "نوا", latin: "Nova", product: "گریفین", productId: "griffin", skin: "nova" },
    "/api/brand": { owner: "رضایی", blurb: "دستیارِ رضایی" },
  };
  const fetchImpl = async (url) => ({ ok: true, json: async () => answers[url] });
  await loadBrand({ fetchImpl, onSkin: (s) => skins.push(s) });
  assert.equal(BRAND.name, "نوا");
  assert.equal(AGENT_META.griffin.label, "نوا");
  assert.equal(AGENT_META.griffin.blurb, "دستیارِ رضایی");
  assert.deepEqual(skins, ["nova"]);
  assert.match(tabTitle({ page: "settings" }), /· نوا$/);
});

test("a Griffin install keeps the assistant's name last in the tab", async () => {
  const fetchImpl = async (url) => ({ ok: url.includes("public"), json: async () => ({ name: "آتنا", latin: "Atena", product: "گریفین", productId: "griffin", skin: "griffin" }) });
  await loadBrand({ fetchImpl, onSkin: () => {} });
  assert.match(tabTitle({ page: "settings" }), /· آتنا$/);
});
