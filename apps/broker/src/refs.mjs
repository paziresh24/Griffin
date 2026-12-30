import { execFile } from "node:child_process";
import { promisify } from "node:util";

// A vault item may hold a reference instead of a value (docs/plugins.md «رمزها و اتصال»): the value
// then stays in the owner's own secret manager and is read here, inside the broker, when a tool needs
// it. It never leaves the broker: not to the app, the model, the browser or a log.
//
//   griffin-ref:{"kind":"infisical","name":"GITLAB_TOKEN","path":"/","environment":"prod","projectId":"…"}
//   griffin-ref:{"kind":"1password","ref":"op://vault/item/field"}      (op CLI; OP_SERVICE_ACCOUNT_TOKEN from onepassword__service-account-token)
//   griffin-ref:{"kind":"bitwarden","id":"<item id>","field":"password"} (bw CLI; BW_SESSION from bitwarden__session)
//   griffin-ref:{"kind":"command","command":"pass show gitlab"}          (prints the value, or one NAME=VALUE line)

export const REF_PREFIX = "griffin-ref:";
export const REF_KINDS = ["infisical", "1password", "bitwarden", "command"];
const run = promisify(execFile);

export function parseRef(raw) {
  if (typeof raw !== "string" || !raw.startsWith(REF_PREFIX)) return null;
  let ref;
  try {
    ref = JSON.parse(raw.slice(REF_PREFIX.length));
  } catch {
    throw new Error("the stored reference is not valid JSON");
  }
  if (!REF_KINDS.includes(ref?.kind)) throw new Error(`unknown reference kind «${ref?.kind}»`);
  const need = { infisical: "name", "1password": "ref", bitwarden: "id", command: "command" }[ref.kind];
  if (!String(ref[need] || "").trim()) throw new Error(`a ${ref.kind} reference needs «${need}»`);
  return ref;
}

/** What a list may show of a reference: its kind and where it points, never a value. */
export function refLabel(ref) {
  if (ref.kind === "infisical") return `${ref.path || "/"}${ref.path?.endsWith("/") ? "" : "/"}${ref.name}`.replace(/^\/\//, "/");
  if (ref.kind === "1password") return ref.ref;
  if (ref.kind === "bitwarden") return `${ref.id}${ref.field ? ` · ${ref.field}` : ""}`;
  return ref.command.split(/\s+/)[0];
}

const missing = (bin, error) => (error?.code === "ENOENT" ? new Error(`${bin} is not installed on this server; use a helper command or store the value itself`) : null);

/**
 * @param infisicalGet ({name, path, environment, projectId}) => value — the broker's own Infisical client.
 * @param item (slug) => value — a plain vault read, for a CLI's own session token.
 */
export async function resolveRef(ref, { infisicalGet, item = async () => null, exec = run, timeoutMs = 15_000 } = {}) {
  const env = async (name, slug) => {
    const value = await item(slug).catch(() => null);
    return value ? { [name]: value } : {};
  };
  const cli = async (bin, args, extraEnv = {}) => {
    try {
      const { stdout } = await exec(bin, args, { timeout: timeoutMs, maxBuffer: 256 * 1024, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...extraEnv } });
      return String(stdout);
    } catch (error) {
      throw missing(bin, error) || new Error(`${bin} failed: ${String(error.stderr || error.message).trim().split("\n")[0].slice(0, 200)}`);
    }
  };
  let value;
  if (ref.kind === "infisical") {
    if (!infisicalGet) throw new Error("Infisical is not connected on this server");
    value = await infisicalGet({ name: ref.name, path: ref.path || "/", environment: ref.environment || "prod", projectId: ref.projectId || undefined });
  } else if (ref.kind === "1password") {
    value = await cli("op", ["read", "--no-newline", ref.ref], await env("OP_SERVICE_ACCOUNT_TOKEN", "onepassword__service-account-token"));
  } else if (ref.kind === "bitwarden") {
    value = await cli("bw", ["get", ref.field || "password", ref.id], await env("BW_SESSION", "bitwarden__session"));
  } else {
    const out = (await cli("sh", ["-c", ref.command])).trim();
    const line = /^[A-Za-z_][A-Za-z0-9_]*=(.*)$/.exec(out);
    value = line && !out.includes("\n") ? line[1] : out;
  }
  value = typeof value === "string" ? value.replace(/\r?\n$/, "") : value;
  if (typeof value !== "string" || !value) throw new Error(`the ${ref.kind} reference gave no value`);
  return value;
}

/**
 * The vault with references resolved: item() reads through them (cached for ttlMs), put() refuses a
 * reference that does not resolve right now (the owner sees why at once), list() marks references.
 */
export function withRefs(vault, { ttlMs = 5 * 60_000, now = () => Date.now(), ...deps } = {}) {
  const cache = new Map();
  const plain = (slug) => vault.item(slug);
  const opts = { item: plain, ...deps };
  return {
    ...vault,
    async item(slug) {
      const raw = await vault.item(slug);
      const ref = parseRef(raw);
      if (!ref) return raw;
      const hit = cache.get(slug);
      if (hit && hit.raw === raw && now() - hit.at < ttlMs) return hit.value;
      const value = await resolveRef(ref, opts);
      cache.set(slug, { raw, value, at: now() });
      return value;
    },
    async put(slug, value) {
      const ref = parseRef(value);
      if (ref) await resolveRef(ref, opts);
      cache.delete(slug);
      return vault.put(slug, value);
    },
    async remove(slug) {
      cache.delete(slug);
      return vault.remove?.(slug);
    },
    async list() {
      const out = await vault.list();
      const items = await Promise.all((out.items || []).map(async (it) => {
        if (it.source !== "broker") return it;
        const ref = (() => {
          try {
            return parseRef(vault.peek?.(it.name));
          } catch {
            return null;
          }
        })();
        if (!ref) return it;
        const { last4: _l, ...rest } = it;
        return { ...rest, ref: { kind: ref.kind, label: refLabel(ref) } };
      }));
      return { ...out, items };
    },
  };
}
