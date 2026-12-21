// The model picker reads an Antigravity model's limit from its own quota pool (owner 2026-12-21: three
// limited accounts showed as free and could be picked). Behavioural: the helper is lifted from Controls.jsx.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const controls = fs.readFileSync(new URL("../src/components/Controls.jsx", import.meta.url), "utf8");
const src = controls.match(/const limitUntil = \(info, m = null\) => \{[\s\S]*?\n\};/)?.[0];
const limitUntil = new Function(`${src}; return limitUntil;`)();

test("a spent pool closes only that pool's models, and an account-wide limit closes all of them", () => {
  const soon = Date.now() + 3_600_000;
  const later = Date.now() + 7_200_000;
  const info = { limitedUntil: null, limitedPools: { claude: soon } };
  assert.equal(limitUntil(info, { id: "claude-sonnet-5-5", pool: "claude" }), soon);
  assert.equal(limitUntil(info, { id: "gemini-4-neon", pool: "gemini" }), 0, "the Gemini models of the same account stay free");
  assert.equal(limitUntil(info, null), 0, "the account itself is not out");
  assert.equal(limitUntil({ limitedUntil: later, limitedPools: { claude: soon } }, { pool: "claude" }), later, "the later of the two holds");
  assert.equal(limitUntil({ limitedPools: { claude: Date.now() - 1 } }, { pool: "claude" }), 0, "a past reset is open");
});

test("model rows use it: limited rows get no target and say until when", () => {
  assert.match(controls, /usable\(sel, e\.m\) \? sel : e\.has\.find\(\(id\) => usable\(id, e\.m\)\)/);
  assert.match(controls, /limitUntil\(infoOf\(id\), e\.m\)/);
});
