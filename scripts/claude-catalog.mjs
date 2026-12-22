#!/usr/bin/env node
// Claude's model catalog, read from the INSTALLED claude-agent-sdk's own bundled CLI, so a new Claude
// model needs no hand edit: `node scripts/claude-catalog.mjs` writes
// apps/server/src/providers/claude-catalog.json, which providers/claude.mjs reads.
// The CLI answers all of it offline, with no login and no model call: supportedModels() names the id
// each family alias runs (resolvedModel) and its efforts; a session on that id reports its default
// effort (getSettings().applied.effort) and its context window (getContextUsage().rawMaxTokens).
// A family the CLI does not list keeps its previous value, and models seen before stay: the catalog
// only grows, it is never empty. When a family's alias moves to a new model, the one it ran before is
// kept in `previous` ({ sonnet: "claude-sonnet-5-5" }) and read like the others: the model menu offers
// it below the families, so a chat or job that picks it stays on it. It leaves once the CLI no longer
// lists it, or the alias runs it again. `--check` exits 1 when the committed file is not what this SDK says.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CATALOG_FILE = path.join(root, "apps/server/src/providers/claude-catalog.json");

function installedSdk() {
  const main = createRequire(path.join(root, "apps/server/package.json")).resolve("@anthropic-ai/claude-agent-sdk");
  const { version } = JSON.parse(fs.readFileSync(path.join(path.dirname(main), "package.json"), "utf8"));
  return { main, version };
}

// A throwaway CLI process with an empty home: no login, no settings, no network beyond the essentials.
function openSession(query, home, model) {
  const abort = new AbortController();
  const q = query({
    prompt: (async function* () {
      await new Promise((resolve) => abort.signal.addEventListener("abort", resolve));
    })(),
    options: {
      ...(model ? { model } : {}),
      abortController: abort,
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    },
  });
  return { q, close: () => abort.abort() };
}

const sortKeys = (obj) => Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));

export async function buildCatalog({ previous = null, query, version } = {}) {
  if (!query) {
    const sdk = installedSdk();
    ({ query } = await import(pathToFileURL(sdk.main).href));
    version ??= sdk.version;
  }
  const home = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || process.env.TMPDIR || "/tmp", "claude-catalog-"));
  try {
    const aliases = {};
    const models = {};
    const first = openSession(query, home);
    let rows = [];
    try {
      rows = (await first.q.supportedModels()) || [];
    } finally {
      first.close();
    }
    for (const row of rows) {
      const family = String(row?.value || "");
      const id = String(row?.resolvedModel || "");
      // A family row («opus» → claude-opus-5-6); «default», «best», «opus[1m]» … are not families.
      if (!/^[a-z]+$/.test(family) || !id.startsWith(`claude-${family}-`)) continue;
      aliases[family] = id;
      models[id] = { ...(row.supportedEffortLevels?.length ? { efforts: [...row.supportedEffortLevels] } : {}) };
    }
    const allAliases = { ...(previous?.aliases || {}), ...aliases };
    const pinned = { ...(previous?.previous || {}) };
    for (const [family, id] of Object.entries(aliases)) {
      const was = previous?.aliases?.[family];
      if (was && was !== id) pinned[family] = was;
    }
    for (const [family, id] of Object.entries(pinned)) if (allAliases[family] === id) delete pinned[family];
    for (const id of [...Object.values(aliases), ...Object.values(pinned)]) {
      const s = openSession(query, home, id);
      try {
        if (!models[id]) {
          // A pinned id is listed only by a session that runs it («Sonnet 5.5 · Newer version available»);
          // one the CLI no longer lists can not run, so it leaves the menu.
          const own = ((await s.q.supportedModels()) || []).find((r) => r?.value === id);
          if (!own && rows.length) {
            for (const f of Object.keys(pinned)) if (pinned[f] === id) delete pinned[f];
            continue;
          }
          models[id] = own?.supportedEffortLevels?.length ? { efforts: [...own.supportedEffortLevels] } : {};
        }
        const effort = (await s.q.getSettings())?.applied?.effort;
        const window = Number((await s.q.getContextUsage())?.rawMaxTokens);
        if (typeof effort === "string" && effort) models[id].defaultEffort = effort;
        if (window > 0) models[id].contextWindow = window;
      } finally {
        s.close();
      }
    }
    return {
      sdk: version || previous?.sdk || null,
      aliases: sortKeys(allAliases),
      ...(Object.keys(pinned).length ? { previous: sortKeys(pinned) } : {}),
      models: sortKeys({ ...(previous?.models || {}), ...Object.fromEntries(Object.entries(models).map(([id, m]) => [id, sortKeys({ ...(previous?.models?.[id] || {}), ...m })])) }),
    };
  } finally {
    // The CLI may still be writing into its empty HOME as it exits (ENOTEMPTY under a busy test run).
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export const readCatalog = () => JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"));
export const formatCatalog = (catalog) => `${JSON.stringify(catalog, null, 2)}\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const previous = fs.existsSync(CATALOG_FILE) ? readCatalog() : null;
  const next = formatCatalog(await buildCatalog({ previous }));
  if (process.argv.includes("--check")) {
    if (next !== formatCatalog(previous)) {
      process.stdout.write(next);
      console.error("claude-catalog.json is not what the installed SDK says: run node scripts/claude-catalog.mjs");
      process.exit(1);
    }
  } else {
    fs.writeFileSync(CATALOG_FILE, next);
    console.log(next);
  }
}
