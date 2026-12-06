import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const COMPONENTS = path.join(ROOT, "apps/web/src/components");

// A component-local `const [fresh, setFresh] = useState(...)` shadowed the module-level `fresh`
// helper that the same file calls in JSX: the Accounting page threw «fresh is not a function»
// and only the page body died (the shell, the sidebar and /api/accounting stayed fine), so it
// looked like «this page does not open» for days (2026-12-05).
//
// The rule kept here: a file-level helper (`const name = (…) => …`) must not be re-declared
// inside the same file — neither as useState's pair nor as a plain const.
const shadowing = (code) => {
  const helpers = new Map();
  for (const [, name] of code.matchAll(/^const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm)) {
    helpers.set(name, true);
  }
  const hits = [];
  for (const [name] of helpers) {
    // `const [name, setName] = useState(…)` anywhere, or a nested `const name = …`.
    const asState = new RegExp(`const\\s*\\[\\s*${name}\\s*,`, "g");
    const asConst = new RegExp(`^\\s{2,}const\\s+${name}\\s*=`, "gm");
    const stateHit = code.match(asState);
    const constHits = code.match(asConst) || [];
    if (stateHit) hits.push(`${name} (useState pair)`);
    else if (constHits.length) hits.push(`${name} (local const)`);
  }
  return hits;
};

test("no web component shadows a file-level helper with local state", () => {
  const bad = [];
  for (const file of fs.readdirSync(COMPONENTS)) {
    if (!/\.jsx?$/.test(file)) continue;
    const full = path.join(COMPONENTS, file);
    const code = fs.readFileSync(full, "utf8");
    for (const name of shadowing(code)) bad.push(`${file}: ${name}`);
  }
  assert.deepEqual(bad, [], `a local name hides the helper the file calls:\n${bad.join("\n")}`);
});

test("the detector catches the Accounting regression it was written for", () => {
  const code = [
    "const fresh = (p) => Number(p?.total || 0) - Number(p?.cacheRead || 0);",
    "export function Section() {",
    "  const [fresh, setFresh] = useState(null);",
    "  return fresh(totals);",
    "}",
  ].join("\n");
  assert.deepEqual(shadowing(code), ["fresh (useState pair)"]);
});
