// Image build: download the opencode binary (github.com/anomalyco/opencode, MIT) into <out>/bin.
//   node fetch-opencode.mjs <out>
// Best effort — a failed download leaves /out empty and the app image still builds offline.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VERSION = process.env.OPENCODE_VERSION || "1.19.6";
const SUMS = {
  "1.19.6": {
    x64: ["opencode-linux-x64.tar.gz", "47734e08968b30cc22a0bffb6d9feeed76ad4aa743213a12122040392d09a057"],
    arm64: ["opencode-linux-arm64.tar.gz", "5b68c1f4c5e75b4134e664cc8f36d634d64208d4fcfe5bcf3b48bab699c2dbac"],
  },
};
const base = (process.env.OPENCODE_BASE || "https://github.com/anomalyco/opencode/releases/download").replace(/\/$/, "");

async function main(out) {
  const pin = SUMS[VERSION]?.[process.arch];
  if (!pin) throw new Error(`no pinned checksum for opencode ${VERSION} on ${process.arch}`);
  const [file, sha256] = pin;
  const res = await fetch(`${base}/v${VERSION}/${file}`, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`download ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const got = createHash("sha256").update(body).digest("hex");
  if (got !== sha256) throw new Error(`checksum mismatch (${got})`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-"));
  fs.writeFileSync(path.join(work, file), body);
  execFileSync("tar", ["-xzf", path.join(work, file), "-C", work]);
  fs.mkdirSync(path.join(out, "bin"), { recursive: true });
  fs.copyFileSync(path.join(work, "opencode"), path.join(out, "bin", "opencode"));
  fs.chmodSync(path.join(out, "bin", "opencode"), 0o755);
  console.log(`opencode ${VERSION} installed in ${out}/bin`);
}

main(process.argv[2] || "/out").catch((error) => console.log(`opencode not installed (${error.message}); the image is built without it`));
