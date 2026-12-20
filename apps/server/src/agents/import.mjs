import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AGENT_ID, CORE_TOOLS, MAX_INSTRUCTIONS, specialistsOff } from "./registry.mjs";
import { SELF_MGMT_TOOLS, unique } from "./profiles.mjs";
import { normalizeProvider } from "../providers/ids.mjs";

// One shape for "here is an agent": the UI form, POST /api/agents, and the ready-made profiles in
// examples/agents/*.json all go through this. An agent is data — id, what it is, what it may use,
// and who may call it — so adding one never means editing code.

export class AgentInputError extends Error {}

const str = (value, max) => String(value ?? "").slice(0, max);

/** Normalize a profile description into the row the store stores. Throws on a bad id. */
export function agentPayload(raw = {}, { builtIn = false } = {}) {
  const id = str(raw.id, 64).trim().toLowerCase();
  if (!AGENT_ID.test(id)) {
    throw new AgentInputError("id must be lowercase letters, digits and dashes (max 40 characters)");
  }
  const callers = normalizeCallers(raw.callers);
  const allTools = Boolean(raw.allTools);
  const tools = Array.isArray(raw.tools) && raw.tools.length ? raw.tools.map(String) : allTools ? [] : [...CORE_TOOLS];
  return {
    id,
    label: str(raw.label, 120).trim() || id,
    domain: str(raw.domain, 500),
    blurb: str(raw.blurb, 500),
    instructions: str(raw.instructions, MAX_INSTRUCTIONS),
    provider: normalizeProvider(raw.provider),
    model: raw.model ? str(raw.model, 120) : null,
    tools: unique([...tools, ...SELF_MGMT_TOOLS]),
    meta: { callers, ...(allTools ? { allTools: true } : {}) },
    builtIn,
  };
}

/** Who may call this agent, and with which tools. Owner always may. */
export function normalizeCallers(raw) {
  const out = {};
  if (raw && typeof raw === "object") {
    for (const [caller, quota] of Object.entries(raw)) {
      if (!caller || typeof caller !== "string") continue;
      const tools = quota?.tools;
      if (tools === "*") out[caller] = { tools: "*" };
      else if (Array.isArray(tools)) out[caller] = { tools: unique(tools.map(String)) };
    }
  }
  if (!out.owner) out.owner = { tools: "*" };
  return out;
}

export function importAgent(store, raw, options) {
  return store.upsertAgentProfile(agentPayload(raw, options));
}

// Ready-made specialists that join by themselves once their broker tool pack is on (site config
// "tools": {"arvan": true} …): the CDN agents from examples/agents/. Each is imported once; one the
// owner deletes stays deleted (kv pack-agent:<id>). GRIFFIN_SPECIALISTS=off (a colleague's install) adds none.
export const PACK_AGENTS = [
  { id: "arvan-ban", prefix: "arvan_", file: "cdn-arvan.json" },
  { id: "nsin-ban", prefix: "nsin_", file: "cdn-nsin.json" },
];
const EXAMPLES_DIR = path.resolve(import.meta.dirname, "../../../../examples/agents");

export function seedPackAgents(store, toolNames, { dir = EXAMPLES_DIR, off = specialistsOff() } = {}) {
  if (off || !Array.isArray(toolNames)) return [];
  const added = [];
  for (const pack of PACK_AGENTS) {
    if (store.getKv(`pack-agent:${pack.id}`) || store.getAgentProfile(pack.id)) continue;
    if (!toolNames.some((name) => String(name).startsWith(pack.prefix))) continue;
    const file = path.join(dir, pack.file);
    if (!existsSync(file)) continue;
    importAgent(store, JSON.parse(readFileSync(file, "utf8")));
    store.setKv(`pack-agent:${pack.id}`, "1");
    added.push(pack.id);
  }
  return added;
}
