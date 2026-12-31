import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

// What a tool call did with the vault: which items it read (for the audit) and every value the vault
// ever served (for masking). A value read once stays masked even when a client caches it (kube keeps
// its token), so the set is process-wide, not per call.
// ponytail: values only from vault.item(); a tool that reads its own secret manager (infisical_get) is
// masked by the app's field rules (redact.mjs SECRET_FIELDS).
const MIN = 8;
const SECRETISH_KEY = /pass|secret|token|key|credential/i;

export function createUsage() {
  const served = new Set();
  const calls = new AsyncLocalStorage();

  function remember(value) {
    const text = String(value ?? "").trim();
    if (text.length < MIN) return;
    served.add(text);
    // A JSON credential (kube, Infisical, routers): its secret fields can appear on their own.
    if (text.startsWith("{")) {
      try {
        for (const [k, v] of Object.entries(JSON.parse(text))) if (SECRETISH_KEY.test(k) && typeof v === "string" && v.length >= MIN) served.add(v);
      } catch {
        /* not JSON */
      }
    }
    if (served.size > 5000) served.delete(served.values().next().value);
  }

  /** The vault, with every item read remembered for this call and for masking. */
  function watch(vault) {
    return {
      ...vault,
      async item(slug) {
        const value = await vault.item(slug);
        calls.getStore()?.add(slug);
        remember(value);
        return value;
      },
    };
  }

  /** Runs fn as one tool call -> { result | error, items }. */
  async function track(fn) {
    const items = new Set();
    try {
      return { result: await calls.run(items, fn), items: [...items] };
    } catch (error) {
      return { error, items: [...items] };
    }
  }

  function scrub(value, depth = 0) {
    if (typeof value === "string") {
      let out = value;
      for (const secret of served) if (out.includes(secret)) out = out.split(secret).join("***");
      return out;
    }
    if (!value || typeof value !== "object" || depth > 12) return value;
    if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, depth + 1)]));
  }

  return { watch, track, scrub, remember };
}

// One line per tool call in <dir>/audit.jsonl: when, which tool, which vault items, ok or not.
// ponytail: whole file read for a query, trimmed to the last `max` lines past 2×max; a DB if it grows.
export function createAudit({ dir, max = 5000, now = () => new Date() } = {}) {
  const file = dir ? path.join(dir, "audit.jsonl") : null;
  let lines = null;
  const load = () => {
    if (lines) return lines;
    try {
      lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    } catch {
      lines = [];
    }
    return lines;
  };
  return {
    record({ tool, items = [], ok, error = "" }) {
      if (!file) return;
      const line = JSON.stringify({ at: now().toISOString(), tool, items, ok, ...(error ? { error: String(error).slice(0, 200) } : {}) });
      load().push(line);
      try {
        if (lines.length > 2 * max) {
          lines = lines.slice(-max);
          fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
        } else fs.appendFileSync(file, line + "\n", { mode: 0o600 });
      } catch {
        /* a read-only data dir: the audit is best effort, the call is not refused for it */
      }
    },
    /** Newest first; item and tool filter. */
    recent({ limit = 200, item = "", tool = "" } = {}) {
      const out = [];
      const all = load();
      for (let i = all.length - 1; i >= 0 && out.length < limit; i--) {
        let e;
        try {
          e = JSON.parse(all[i]);
        } catch {
          continue;
        }
        if (item && !e.items?.includes(item)) continue;
        if (tool && e.tool !== tool) continue;
        out.push(e);
      }
      return out;
    },
  };
}
