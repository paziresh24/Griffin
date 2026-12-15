// Image build: download OpenAI's Codex CLI into <out>/bin. The official npm artifact contains both
// executables and works on runners whose connection to the GitHub release CDN times out.
//   node fetch-codex.mjs <out>
// providers/codex-cli.mjs runs `codex app-server` for an account with transport "cli".
// The static musl build, pinned by sha256. Best effort — a failed download leaves /out empty and the
// app image still builds offline.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VERSION = process.env.CODEX_VERSION || "0.177.3";
const SUMS = {
  "0.177.3": {
    x64: ["codex-x86_64-unknown-linux-musl.tar.gz", "bd983f2a0525cef736287e86eccc741b51867252eea891ecc2967ad6c83e191a"],
    arm64: ["codex-aarch64-unknown-linux-musl.tar.gz", "88db59695c8cf9637ae9ac9978e037d969d11c1d862f7e26847af44803746080"],
  },
  "0.172.0": {
    x64: ["codex-x86_64-unknown-linux-musl.tar.gz", "a2342a8f7f68f088be30620ccfe9cb84162c93a6b56177855961cda3ed6be392"],
    arm64: ["codex-aarch64-unknown-linux-musl.tar.gz", "0b99526c185a4425fe96a2214fb7b6a6a7f7c1471883b7afbebe97e15e83e79e"],
  },
};
// The helper Codex starts for its «code mode» tool: the only way a model such as gpt-6.x on a key account runs a
// command or calls a tool. It must sit next to `codex`; without it every tool call fails with
// «failed to spawn code-mode host /usr/local/bin/codex-code-mode-host: host executable was not found».
const HOST_SUMS = {
  "0.177.3": {
    x64: ["codex-code-mode-host-x86_64-unknown-linux-musl.tar.gz", "f3a06d6cbb093796a7bb05e4fd5bf49830f4f4f7c1ad1370bf3d6a19132512ce"],
    arm64: ["codex-code-mode-host-aarch64-unknown-linux-musl.tar.gz", "2e90adae0a2d48c4527bb0d66a6cd7cf7d9597ec6c84141777370033cd014dbe"],
  },
  "0.172.0": {
    x64: ["codex-code-mode-host-x86_64-unknown-linux-musl.tar.gz", "20b0a4bcf332415a5997914c943d04af6c3627af0c379fdbf65400550e352bb4"],
    arm64: ["codex-code-mode-host-aarch64-unknown-linux-musl.tar.gz", "b6637ebaa353ea3a934d40e3751289a9a39ed81cf96fe3fa3afea11e3840dc68"],
  },
};
const base = (process.env.CODEX_BASE || "https://github.com/openai/codex/releases/download").replace(/\/$/, "");
const NPM_SUMS = {
  "0.177.3": {
    x64: ["x86_64", "1f073be2c74e5e2377e7e0590ba428b1638f38e22939bc1796f8d9040187c008"],
    arm64: ["aarch64", "b0e25a0111b6302ede307ce9736daa7623c88cfe174dab345d0a94f6840a91dd"],
  },
  "0.172.0": {
    x64: ["x86_64", "48a5ee5dba98c7745a48b8d72af84f91880fec5856269627328fd564f60d41a7"],
    arm64: ["aarch64", "426f39a5b6200ae6706a137a141912c8ebbdbdfc62021999d681c1fd39928a2a"],
  },
};

async function download(url, sha256) {
  const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`download ${url} ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const got = createHash("sha256").update(body).digest("hex");
  if (got !== sha256) throw new Error(`checksum mismatch for ${url} (${got})`);
  return body;
}

function copyBinary(source, out, name) {
  const bin = path.join(out, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(source, path.join(bin, name));
  fs.chmodSync(path.join(bin, name), 0o755);
}

async function installFromNpm([arch, sha256], out) {
  const url = `https://registry.npmjs.org/@openai/codex/-/codex-${VERSION}-linux-${process.arch}.tgz`;
  const body = await download(url, sha256);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "codex-npm-"));
  try {
    const archive = path.join(work, "codex.tgz");
    fs.writeFileSync(archive, body);
    const bin = `package/vendor/${arch}-unknown-linux-musl/bin`;
    const names = ["codex", "codex-code-mode-host"];
    execFileSync("tar", ["-xzf", archive, "-C", work, ...names.map((name) => `${bin}/${name}`)]);
    for (const name of names) copyBinary(path.join(work, bin, name), out, name);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// Download one pinned archive and put its single binary at <out>/bin/<name>.
async function install(pin, out, name) {
  const [file, sha256] = pin;
  const body = await download(`${base}/rust-v${VERSION}/${file}`, sha256);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "codex-"));
  try {
    fs.writeFileSync(path.join(work, file), body);
    execFileSync("tar", ["-xzf", path.join(work, file), "-C", work]);
    copyBinary(path.join(work, file.replace(/\.tar\.gz$/, "")), out, name);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function main(out) {
  const npmPin = NPM_SUMS[VERSION]?.[process.arch];
  if (!process.env.CODEX_BASE && npmPin) {
    try {
      await installFromNpm(npmPin, out);
      console.log(`codex ${VERSION} and codex-code-mode-host installed from npm in ${out}/bin`);
      return;
    } catch (error) {
      console.log(`codex npm download failed (${error.message}); trying GitHub`);
    }
  }
  const pin = SUMS[VERSION]?.[process.arch];
  if (!pin) throw new Error(`no pinned checksum for codex ${VERSION} on ${process.arch}`);
  await install(pin, out, "codex");
  console.log(`codex ${VERSION} installed in ${out}/bin`);
  // Without the helper codex still starts (subscription accounts), only the code-mode tools fail: warn, keep codex.
  try {
    const hostPin = HOST_SUMS[VERSION]?.[process.arch];
    if (!hostPin) throw new Error(`no pinned checksum for codex-code-mode-host ${VERSION} on ${process.arch}`);
    await install(hostPin, out, "codex-code-mode-host");
    console.log(`codex-code-mode-host ${VERSION} installed in ${out}/bin`);
  } catch (error) {
    console.log(`WARNING: codex-code-mode-host not installed (${error.message}); models that use Codex's code mode cannot call tools`);
  }
}

main(process.argv[2] || "/out").catch((error) => console.log(`codex not installed (${error.message}); the image is built without it`));
