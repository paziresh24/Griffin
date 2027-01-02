import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { install } from "../scripts/fetch-agy.mjs";

// A fake previous image root whose agy prints `version`.
function prevImage(version) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-agy-prev-"));
  fs.mkdirSync(path.join(root, "usr/local/bin"), { recursive: true });
  const bin = path.join(root, "usr/local/bin/agy");
  fs.writeFileSync(bin, `#!/bin/sh\necho ${version}\n`);
  fs.chmodSync(bin, 0o755);
  return root;
}
const outDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "fetch-agy-out-"));
const fail = async () => { throw new Error("timeout"); };
const quiet = () => {};

test("agy: the previous image's agy of the pinned version is reused without a download", async () => {
  const out = outDir();
  let fetched = false;
  const got = await install({ out, previous: prevImage("1.5.21"), fetchIt: async () => { fetched = true; }, log: quiet });
  assert.equal(got, "reused");
  assert.equal(fetched, false);
  assert.ok(fs.existsSync(path.join(out, "bin/agy")));
});

test("agy: an older previous agy is kept when the download of the new one fails", async () => {
  const out = outDir();
  assert.equal(await install({ out, previous: prevImage("1.5.1"), fetchIt: fail, log: quiet }), "kept");
  assert.ok(fs.existsSync(path.join(out, "bin/agy")));
});

test("agy: an older previous agy does not stop the download of the pinned one", async () => {
  let fetched = false;
  assert.equal(await install({ out: outDir(), previous: prevImage("1.5.1"), fetchIt: async () => { fetched = true; }, log: quiet }), "downloaded");
  assert.equal(fetched, true);
});

test("agy: no previous agy and a failed download leaves the image without it, the build still passes", async () => {
  const out = outDir();
  assert.equal(await install({ out, previous: "", fetchIt: fail, log: quiet }), "none");
  assert.equal(fs.existsSync(path.join(out, "bin/agy")), false);
});
