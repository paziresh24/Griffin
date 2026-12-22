import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveModel } from "../src/providers/claude.mjs";
import { readFileSync } from "node:fs";

// The aliases come from claude-catalog.json, which the daily SDK bump rewrites: tests read it rather
// than naming today's ids, and hold a floor (Opus and Sonnet are 5.6 or newer).
const CATALOG = JSON.parse(readFileSync(new URL("../src/providers/claude-catalog.json", import.meta.url), "utf8"));
// The family rows of a menu (its pinned previous models are full ids, tested below).
const families = (list) => list.filter((m) => !m.id.startsWith("claude-"));
const atLeast = (id, major, minor) => {
  const [, a, b = "0"] = /-(\d+)(?:-(\d+))?$/.exec(id) || [];
  return Number(a) > major || (Number(a) === major && Number(b) >= minor);
};

// 2026-10-10: the Anthropic API stopped resolving bare aliases ("model: opus" → 404) and every
// colleague thread died with "Unknown Model". The provider must map the short names to a full id.
test("claude model aliases map to current full ids; full ids pass through", () => {
  assert.equal(resolveModel("opus"), CATALOG.aliases.opus);
  assert.equal(resolveModel("Sonnet"), CATALOG.aliases.sonnet);
  assert.equal(resolveModel("haiku"), CATALOG.aliases.haiku);
  assert.ok(atLeast(resolveModel("opus"), 5, 6) && resolveModel("opus").startsWith("claude-opus-"), resolveModel("opus"));
  assert.ok(atLeast(resolveModel("sonnet"), 5, 6) && resolveModel("sonnet").startsWith("claude-sonnet-"), resolveModel("sonnet"));
  assert.equal(resolveModel("claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(resolveModel(""), "");
});

// The menu reads ۱ Opus 5.6 / ۲ Fable 5.2 / ۳ Sonnet 5.6 / ۴ Haiku 5.5. Fable is an
// alias like the others (bare "fable" 404s like bare "opus" did), and is listed only where the
// install says its plan has it (GRIFFIN_CLAUDE_FABLE), so other installs' menus are unchanged.
test("fable resolves to a full id; the menu lists it after Opus only with GRIFFIN_CLAUDE_FABLE", async () => {
  const { claudeModelList, versionLabel } = await import("../src/providers/claude.mjs");
  assert.equal(resolveModel("fable"), CATALOG.aliases.fable);
  assert.ok(atLeast(resolveModel("fable"), 5, 2));
  assert.deepEqual(families(claudeModelList({})).map((m) => m.id), ["opus", "sonnet", "haiku"]);
  assert.deepEqual(families(claudeModelList({ GRIFFIN_CLAUDE_FABLE: "1" })).map((m) => m.id), ["opus", "fable", "sonnet", "haiku"]);
  const label = (id) => id.replace(/^claude-([a-z])([a-z]+)-(\d+)(?:-(\d+))?$/, (_, f, rest, a, b) => `${f.toUpperCase()}${rest} ${a}${b ? `.${b}` : ""}`);
  assert.deepEqual(families(claudeModelList({ GRIFFIN_CLAUDE_FABLE: "1" })).map((m) => m.label), ["opus", "fable", "sonnet", "haiku"].map((f) => label(CATALOG.aliases[f])));
  assert.match(claudeModelList({}).find((m) => m.id === "opus").label, /^Opus \d+\.\d+$/);
  const opus = claudeModelList({}).find((m) => m.id === "opus");
  assert.equal(opus.defaultEffort, CATALOG.models[CATALOG.aliases.opus].defaultEffort, "default effort from the catalog");
  assert.equal(opus.contextWindow, CATALOG.models[CATALOG.aliases.opus].contextWindow, "context window from the catalog");
  assert.equal(families(claudeModelList({ GRIFFIN_CLAUDE_FABLE: "0" })).length, 3);
  assert.equal(claudeModelList({}).find((m) => m.id === "opus").name, "Claude Opus");
  assert.equal(versionLabel("claude-opus-4-8"), "Opus 4.8");
  assert.equal(versionLabel("claude-opus-5"), "Opus 5");
  assert.equal(versionLabel("gpt-5"), null);
});

// GRIFFIN_CLAUDE_FABLE used to be read once at start: the Settings key did nothing until a restart.
test("CLAUDE_FABLE is a live Settings key: the provider's model list follows it without a restart", async () => {
  const { createClaudeProvider } = await import("../src/providers/claude.mjs");
  const { setConfigOverrides } = await import("../src/env.mjs");
  const { CONFIG_SCHEMA } = await import("../src/config.mjs");
  const key = CONFIG_SCHEMA.find((k) => k.key === "CLAUDE_FABLE");
  assert.ok(key?.live, "a live Settings key");
  assert.equal(key.options[0], "off", "off first (the default)");
  const provider = createClaudeProvider({ apiKey: "sk-ant-api-test" });
  let settings = {};
  setConfigOverrides(() => settings);
  try {
    assert.deepEqual(families(await provider.listModels()).map((m) => m.id), ["opus", "sonnet", "haiku"]);
    settings = { CLAUDE_FABLE: "on" };
    assert.deepEqual(families(await provider.listModels()).map((m) => m.id), ["opus", "fable", "sonnet", "haiku"]);
    settings = { CLAUDE_FABLE: "off" };
    assert.equal(families(await provider.listModels()).length, 3);
  } finally {
    setConfigOverrides(null);
  }
});

// The catalog (claude-catalog.json) is what the INSTALLED SDK's own CLI says: a stale one would send
// an alias to a model older than the CLI's, or (after a downgrade) one the CLI rejects.
test("claude-catalog.json matches what scripts/claude-catalog.mjs reads from the installed SDK", async () => {
  const { buildCatalog, readCatalog, formatCatalog } = await import("../../../scripts/claude-catalog.mjs");
  const committed = readCatalog();
  assert.equal(formatCatalog(await buildCatalog({ previous: committed })), formatCatalog(committed), "run: node scripts/claude-catalog.mjs");
  for (const family of ["opus", "fable", "sonnet", "haiku"]) {
    const id = committed.aliases[family];
    assert.ok(committed.models[id]?.defaultEffort && committed.models[id]?.efforts?.length && committed.models[id]?.contextWindow > 0, `${family}: ${id} is fully read`);
  }
});

test("catalog extraction: family rows give the alias, efforts, default effort and window; a missing family keeps its value", async () => {
  const { buildCatalog } = await import("../../../scripts/claude-catalog.mjs");
  const query = ({ options }) => ({
    supportedModels: async () => [
      { value: "default", resolvedModel: "claude-opus-5-7" },
      { value: "opus", resolvedModel: "claude-opus-5-7", supportedEffortLevels: ["low", "high"] },
      { value: "opus[1m]", resolvedModel: "claude-opus-5-7" },
      { value: "sonnet", resolvedModel: "claude-haiku-9" },
    ],
    getSettings: async () => ({ applied: { effort: options.model === "claude-opus-5-7" ? "high" : null } }),
    getContextUsage: async () => ({ rawMaxTokens: 2_000_000 }),
  });
  const previous = { sdk: "1", aliases: { opus: "claude-opus-5-6", haiku: "claude-haiku-5-5" }, models: { "claude-opus-5-6": { defaultEffort: "medium" } } };
  const out = await buildCatalog({ previous, query, version: "2" });
  assert.equal(out.sdk, "2");
  assert.deepEqual(out.aliases, { haiku: "claude-haiku-5-5", opus: "claude-opus-5-7" }, "sonnet's row names another family: ignored");
  assert.deepEqual(out.models["claude-opus-5-7"], { contextWindow: 2_000_000, defaultEffort: "high", efforts: ["low", "high"] });
  assert.deepEqual(out.models["claude-opus-5-6"], { defaultEffort: "medium" }, "models seen before stay");
  const empty = await buildCatalog({ previous, query: () => ({ supportedModels: async () => [] }), version: "3" });
  assert.deepEqual(empty.aliases, previous.aliases, "never an empty catalog");
});

// A login's own CLI may run a newer model for an alias than the catalog knows (CLAUDE_BIN, or Anthropic
// moving the alias): its menu label and that login's runs follow it.
test("a login's CLI naming a newer id for a family wins for that login's label and runs", async () => {
  const { withCliModels, claudeModelList, cliAliases, createClaudeProvider } = await import("../src/providers/claude.mjs");
  const list = [
    { value: "opus", resolvedModel: "claude-opus-9-7", displayName: "Opus" },
    { value: "sonnet", resolvedModel: "claude-sonnet-9-6" },
    { value: "claude-fable-9-3[1m]", displayName: "Fable" },
  ];
  assert.deepEqual(cliAliases(list), { opus: "claude-opus-9-7", sonnet: "claude-sonnet-9-6", fable: "claude-fable-9-3" });
  const menu = withCliModels(claudeModelList({}), list);
  const haiku = claudeModelList({}).find((m) => m.id === "haiku").label;
  assert.deepEqual(families(menu).map((m) => `${m.id}=${m.label}`), ["opus=Opus 9.7", "fable=Fable 9.3", "sonnet=Sonnet 9.6", `haiku=${haiku}`]);

  const sent = [];
  const queryImpl = ({ options }) => {
    if (options.model) sent.push(options.model);
    return Object.assign((async function* () {})(), { supportedModels: async () => list, interrupt: async () => {}, close: () => {} });
  };
  const provider = createClaudeProvider({ apiKey: "sk-ant-oat01-test", queryImpl });
  await provider.listModels({ waitMs: 2_000 });
  const agent = await provider.create({ model: { id: "opus" } });
  await agent.send?.({ text: "hi" }).then((run) => run?.wait?.()).catch(() => {});
  assert.ok(sent.includes("claude-opus-9-7"), `runs use the login's model: ${sent}`);
});

// Owner 2026-12-22: the SDK bump moved every «sonnet»/«opus» chat to 5.6. The alias stays the default and
// follows the SDK; the model a family ran before stays in the menu as a pinned full id.
test("catalog: when a family's alias moves, the model it ran before is kept in `previous`, fully read", async () => {
  const { buildCatalog } = await import("../../../scripts/claude-catalog.mjs");
  const query = ({ options }) => ({
    supportedModels: async () => [
      { value: "opus", resolvedModel: "claude-opus-5-7", supportedEffortLevels: ["low", "high"] },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-6", supportedEffortLevels: ["low", "high"] },
      ...(options.model && !/5-7|sonnet-5-6/.test(options.model) ? [{ value: options.model, resolvedModel: options.model, supportedEffortLevels: ["medium"] }] : []),
    ],
    getSettings: async () => ({ applied: { effort: "medium" } }),
    getContextUsage: async () => ({ rawMaxTokens: 1_000_000 }),
  });
  const previous = { sdk: "1", aliases: { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6" }, previous: { opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5" }, models: {} };
  const out = await buildCatalog({ previous, query, version: "2" });
  assert.deepEqual(out.previous, { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-5" }, "opus moved: 5.6 is pinned now; sonnet did not move: its pin stays");
  assert.deepEqual(out.models["claude-opus-5-6"], { contextWindow: 1_000_000, defaultEffort: "medium", efforts: ["medium"] });
  assert.deepEqual(out.models["claude-sonnet-5-5"], { contextWindow: 1_000_000, defaultEffort: "medium", efforts: ["medium"] });
  // A pin the CLI no longer lists can not run: it leaves. An alias that runs its pin again drops it.
  const gone = await buildCatalog({ previous, query: (o) => ({ ...query(o), supportedModels: async () => [{ value: "opus", resolvedModel: "claude-opus-5-5" }] }), version: "3" });
  assert.equal(gone.previous, undefined, `${JSON.stringify(gone.previous)}`);
});

test("the menu lists the pinned previous models after the families, labelled with their version", async () => {
  const { claudeModelList, withCliModels } = await import("../src/providers/claude.mjs");
  const pinned = ["opus", "sonnet"].filter((f) => CATALOG.previous?.[f]).map((f) => CATALOG.previous[f]);
  assert.ok(pinned.length, "the catalog has previous models");
  const menu = claudeModelList({});
  assert.deepEqual(menu.map((m) => m.id), ["opus", "sonnet", "haiku", ...pinned]);
  const row = menu.find((m) => m.id === CATALOG.previous.sonnet);
  assert.match(row.label, /^Sonnet \d+\.\d+$/);
  assert.notEqual(row.label, menu.find((m) => m.id === "sonnet").label);
  assert.equal(row.name, `Claude ${row.label}`);
  assert.equal(row.contextWindow, CATALOG.models[row.id].contextWindow);
  assert.ok(!row.more, "in the main list, not under «older»");
  // A login's CLI: families first, then the pins, then its dated extras; the pin is not listed twice.
  const cli = withCliModels(menu, [{ value: "opus", resolvedModel: CATALOG.aliases.opus }, { value: CATALOG.previous.sonnet, displayName: "Sonnet 5.5" }, { value: "claude-fable-9-3[1m]" }, { value: "claude-old-1", displayName: "Old" }]);
  assert.deepEqual(cli.map((m) => m.id), ["opus", "fable", "sonnet", "haiku", ...pinned, "claude-old-1"]);
  // An older CLI that still runs the pin for its alias: one row, the alias.
  const older = withCliModels(menu, [{ value: "sonnet", resolvedModel: CATALOG.previous.sonnet }]);
  assert.deepEqual(older.map((m) => m.id).filter((id) => id === CATALOG.previous.sonnet), []);
});

test("a chat on a pinned full id runs, prices and sizes its window as itself; an alias chat still runs the latest", async () => {
  const { createClaudeProvider, defaultEffortOf } = await import("../src/providers/claude.mjs");
  const { priceOf } = await import("../src/pricing.mjs");
  const { modelContextWindow } = await import("../src/model-window.mjs");
  const id = CATALOG.previous.sonnet;
  assert.equal(resolveModel(id), id);
  assert.equal(priceOf(id).label, "Sonnet 5.5");
  assert.notEqual(priceOf("sonnet").label, priceOf(id).label);
  assert.equal(modelContextWindow({ model: id }), 1_000_000);
  assert.equal(defaultEffortOf(id), CATALOG.models[id].defaultEffort);

  // A login whose own CLI names models for the aliases: the alias follows it, the full id never does.
  const list = [{ value: "sonnet", resolvedModel: "claude-sonnet-9-6" }];
  const sent = [];
  const queryImpl = ({ options }) => {
    if (options.model) sent.push(options.model);
    return Object.assign((async function* () {})(), { supportedModels: async () => list, interrupt: async () => {}, close: () => {} });
  };
  const provider = createClaudeProvider({ apiKey: "sk-ant-oat01-test", queryImpl });
  await provider.listModels({ waitMs: 2_000 });
  for (const model of [id, "sonnet"]) {
    const agent = await provider.create({ model: { id: model } });
    await agent.send?.({ text: "hi" }).then((run) => run?.wait?.()).catch(() => {});
  }
  assert.ok(sent.includes(id), `the pinned chat runs its own model: ${sent}`);
  assert.ok(sent.includes("claude-sonnet-9-6"), `the alias chat runs what the login's CLI says: ${sent}`);
  assert.ok(!sent.some((m) => m === "sonnet"), sent);
});
