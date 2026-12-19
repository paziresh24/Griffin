// Image build: download the opencode binary (github.com/anomalyco/opencode, MIT) into <out>/bin.
//   node fetch-opencode.mjs <out>
// Two pinned versions side by side: <out>/bin/opencode (1.x, the OpenCode free/Zen card) and <out>/bin/opencode-2
// (2.x, the «Google AI Ultra» card: Google's per-user-quota sign-in exists only in 2.6+). Each is best effort — a
// failed download leaves that one out and the app image still builds offline.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VERSION = process.env.OPENCODE_VERSION || "1.19.6";
const VERSION2 = process.env.OPENCODE2_VERSION || "2.6.1";
const SUMS = {
  "1.19.6": {
    x64: ["opencode-linux-x64.tar.gz", "47734e08968b30cc22a0bffb6d9feeed76ad4aa743213a12122040392d09a057"],
    arm64: ["opencode-linux-arm64.tar.gz", "5b68c1f4c5e75b4134e664cc8f36d634d64208d4fcfe5bcf3b48bab699c2dbac"],
  },
  "2.6.1": {
    x64: ["opencode-linux-x64.tar.gz", "90802c57ae6c1aab322744314812c9ca4c9aee5ea994d3f79d55d48036e5ea02"],
    arm64: ["opencode-linux-arm64.tar.gz", "cbd33246b6e4766fc9f0fc6eae5617fbe9dc926aac841d6e6c1090ad4f8925b1"],
  },
};
const base = (process.env.OPENCODE_BASE || "https://github.com/anomalyco/opencode/releases/download").replace(/\/$/, "");

async function install(out, version, name) {
  const pin = SUMS[version]?.[process.arch];
  if (!pin) throw new Error(`no pinned checksum for opencode ${version} on ${process.arch}`);
  const [file, sha256] = pin;
  const res = await fetch(`${base}/v${version}/${file}`, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`download ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const got = createHash("sha256").update(body).digest("hex");
  if (got !== sha256) throw new Error(`checksum mismatch (${got})`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-"));
  fs.writeFileSync(path.join(work, file), body);
  execFileSync("tar", ["-xzf", path.join(work, file), "-C", work]);
  fs.mkdirSync(path.join(out, "bin"), { recursive: true });
  fs.copyFileSync(path.join(work, "opencode"), path.join(out, "bin", name));
  fs.chmodSync(path.join(out, "bin", name), 0o755);
  fs.rmSync(work, { recursive: true, force: true });
  console.log(`opencode ${version} installed as ${out}/bin/${name}`);
}

const out = process.argv[2] || "/out";
for (const [version, name] of [[VERSION, "opencode"], [VERSION2, "opencode-2"]]) {
  await install(out, version, name).catch((error) => console.log(`opencode ${version} not installed (${error.message}); the image is built without ${name}`));
}
