// Image build: download Google's Antigravity CLI (`agy`) into <out>/bin.
//   node fetch-agy.mjs <out>
// providers/agy-acp.mjs runs `agy acp` for an account with transport "cli" (1.5.1 or newer).
// The URL and sha512 are the ones Google's own installer reads from its release manifest
// (https://antigravity.google/cli/install.sh), pinned to one version. Best effort — a failed download
// leaves /out empty and the app image still builds offline.
// The archive is ~100 MB, and on a slow build line the download outlasted its timeout and the image
// shipped without agy (2027-01-02). So the previous app image's agy (AGY_PREVIOUS, its root bind-mounted
// into the build step) is reused when it is this version, and kept when the download fails.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const VERSION = "1.5.21";
const STORAGE = "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800";
const PINS = {
  x64: [`${STORAGE}/linux-x64/cli_linux_x64.tar.gz`, "bc704c0539f15dcf6f9b0661a68a2a5c18d63ef5e87061b677200e0c2f44cb93ab8920fd3db609cd54b061559620734955112fdc64900ddaa7c48ad621dc06ae"],
  arm64: [`${STORAGE}/linux-arm/cli_linux_arm64.tar.gz`, "1a8bba2c2a1397b614be1df2101c5dad3f238a56332831ff464079ddafa1e893f6b5a68fb05a0f316e50ae4b5297acba93c1ddef230bcfe1192d23c14c49623d"],
};
// AGY_BASE swaps the storage prefix for a mirror that serves the same paths (CI runners reach few hosts).
const mirror = (url) => (process.env.AGY_BASE ? url.replace("https://storage.googleapis.com/antigravity-public/antigravity-cli", process.env.AGY_BASE.replace(/\/$/, "")) : url);

async function download(out) {
  const pin = PINS[process.arch];
  if (!pin) throw new Error(`no pinned checksum for agy ${VERSION} on ${process.arch}`);
  const [url, sha512] = pin;
  const res = await fetch(mirror(url), { signal: AbortSignal.timeout(900_000) });
  if (!res.ok) throw new Error(`download ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const got = createHash("sha512").update(body).digest("hex");
  if (got !== sha512) throw new Error(`checksum mismatch (${got.slice(0, 16)})`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "agy-"));
  fs.writeFileSync(path.join(work, "agy.tar.gz"), body);
  execFileSync("tar", ["-xzf", path.join(work, "agy.tar.gz"), "-C", work, "antigravity"]);
  fs.mkdirSync(path.join(out, "bin"), { recursive: true });
  fs.copyFileSync(path.join(work, "antigravity"), path.join(out, "bin", "agy"));
  fs.chmodSync(path.join(out, "bin", "agy"), 0o755);
  console.log(`agy ${VERSION} installed in ${out}/bin`);
}

const versionOf = (bin) => {
  try {
    return execFileSync(bin, ["--version"], { timeout: 30_000 }).toString().trim().split(/\s+/).pop();
  } catch {
    return null;
  }
};

function copyIn(bin, out) {
  fs.mkdirSync(path.join(out, "bin"), { recursive: true });
  fs.copyFileSync(bin, path.join(out, "bin", "agy"));
  fs.chmodSync(path.join(out, "bin", "agy"), 0o755);
}

/** `previous`: the previous app image's root, or "". Returns what happened, for the build log and the tests. */
export async function install({ out, previous = "", fetchIt = download, log = console.log }) {
  const prev = previous ? path.join(previous, "usr/local/bin/agy") : "";
  const have = prev && fs.existsSync(prev) ? versionOf(prev) : null;
  if (have === VERSION) {
    copyIn(prev, out);
    log(`agy ${VERSION} reused from the previous app image`);
    return "reused";
  }
  try {
    await fetchIt(out);
    return "downloaded";
  } catch (error) {
    if (have) {
      copyIn(prev, out);
      log(`agy ${VERSION} not downloaded (${error.message}); kept agy ${have} from the previous app image`);
      return "kept";
    }
    log(`agy not installed (${error.message}); the image is built without it`);
    return "none";
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await install({ out: process.argv[2] || "/out", previous: process.env.AGY_PREVIOUS || "" });
}
