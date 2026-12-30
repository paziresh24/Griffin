import { ToolInputError } from "./kube.mjs";

// Connections (the access plan, 2026-12-29): every target this broker can reach — each cluster, each
// SSH host, each API — as one named connection with its kind, target, the vault item that holds its
// credential (the name, never the value), where that item comes from, and which tools use it.
// Step 1 derives them from what the broker already has (site config + vault item names): no tool
// changes how it authenticates. The agent sees names and states only; a credential never leaves the
// broker. Later steps add short-lived credentials, the injecting proxy and access requests.

// Items that belong to a connection kind below, not to a service of their own.
const OWN_PREFIXES = new Set(["kube", "ssh", "ssh-bastion", "gitlab", "infisical"]);
const KUBE_TOOLS = /^(kube_|metrics_|alerts_|pg_|grafana_|s3_|cnpg_)/;

const itemOf = (items, names) => {
  for (const name of names.filter(Boolean)) {
    const hit = items.find((i) => i.name === name);
    if (hit) return hit;
  }
  return null;
};
const credential = (item) => (item ? { item: item.name, source: item.source || "broker" } : null);
// The item a connection reads, set or not: a missing one still says which name to set (source null).
const credentialFor = (items, names) => credential(itemOf(items, names)) || { item: names.filter(Boolean)[0], source: null };
const present = (cred) => Boolean(cred?.source);
const toolsMatching = (toolNames, test) => toolNames.filter((name) => test(name)).sort();

/**
 * @param site      the broker's site config (clusters, ssh, debugHosts, gitlab, …)
 * @param items     vault item names: [{ name, source }] (vault.list().items) — never values
 * @param infisical vault.list().infisical: { connected, error } when Infisical is configured
 * @param toolNames the tools this broker exposes
 * @param debugHosts the shell hosts debug_exec reaches (sandbox included)
 * @param kubeItems  the vault item(s) the clusters authenticate with, in the order kube.mjs reads them
 */
export function deriveConnections({ site = {}, items = [], infisical = null, toolNames = [], debugHosts = {}, kubeItems = ["kube__token"] }) {
  const out = [];
  const state = (cred) => (present(cred) ? "ready" : "missing");

  for (const [name, config] of Object.entries(site.clusters || {})) {
    const cred = credentialFor(items, kubeItems);
    out.push({
      id: `kube:${name}`,
      kind: "kubernetes",
      label: name,
      target: config?.api || null,
      credential: cred,
      status: state(cred),
      fallback: config?.emergency?.host ? `emergency SSH ${config.emergency.host}` : null,
      tools: toolsMatching(toolNames, (t) => KUBE_TOOLS.test(t)),
    });
  }

  for (const [name, host] of Object.entries(debugHosts || {})) {
    const slug = host?.keySlug || (name === "sandbox" ? null : site.ssh?.keySlug || "ssh__griffin");
    const cred = slug ? credentialFor(items, [slug]) : null;
    out.push({
      id: `ssh:${name}`,
      kind: "ssh",
      label: name,
      target: host?.host ? `${host.user || "root"}@${host.host}:${host.port || 22}` : null,
      credential: cred,
      status: slug ? state(cred) : "ready", // the sandbox is reached with the broker's own key file
      tools: toolsMatching(toolNames, (t) => t === "debug_exec"),
    });
  }
  if (toolNames.includes("ssh_exec")) {
    const slug = site.ssh?.keySlug || "ssh__griffin";
    const cred = credentialFor(items, [slug]);
    out.push({ id: "ssh:hosts", kind: "ssh", label: "ssh_exec", target: `${site.ssh?.user || "griffin"}@<known hosts>`, credential: cred, status: state(cred), tools: ["ssh_exec"] });
  }

  if (toolNames.some((t) => t.startsWith("gitlab_") || t.startsWith("git_"))) {
    const cred = credentialFor(items, ["gitlab__token"]);
    out.push({ id: "gitlab", kind: "api", label: "GitLab", target: site.gitlab?.url || null, credential: cred, status: state(cred), tools: toolsMatching(toolNames, (t) => /^(gitlab_|git_|repo_)/.test(t)) });
  }

  if (toolNames.some((t) => t.startsWith("infisical_"))) {
    const cred = credentialFor(items, ["infisical__universal-auth"]);
    const status = infisical?.connected ? "ready" : infisical?.error ? "error" : state(cred);
    out.push({ id: "infisical", kind: "secrets", label: "Infisical", target: null, credential: cred, status, ...(status === "error" ? { error: String(infisical.error).slice(0, 300) } : {}), tools: toolsMatching(toolNames, (t) => t.startsWith("infisical_")) });
  }

  // Every other `<service>__<key>` item (arvan__api-key, nsin__api-key, mikrotik__edge, …) is the
  // credential of a service connection; its tools are the ones named after it.
  // An item a connection above already reads (a cluster token named after its platform) is not a
  // service of its own.
  const used = new Set(out.map((c) => c.credential?.item).filter(Boolean));
  const services = new Map();
  for (const item of items) {
    const prefix = String(item.name).split("__")[0];
    if (!prefix || prefix === item.name || used.has(item.name) || OWN_PREFIXES.has(prefix) || services.has(prefix)) continue;
    services.set(prefix, item);
  }
  for (const [prefix, item] of services) {
    const tools = toolsMatching(toolNames, (t) => t.startsWith(`${prefix.replace(/-/g, "_")}_`));
    out.push({ id: prefix, kind: "api", label: prefix, target: null, credential: credential(item), status: "ready", tools });
  }

  return out;
}

const KINDS = ["kubernetes", "ssh", "api", "secrets"];
const view = ({ fallback, error, ...c }) => ({ ...c, ...(fallback ? { fallback } : {}), ...(error ? { error } : {}) });

/**
 * The connections of this broker and the three agent tools that read them.
 * @param list   () => Promise<connection[]> (deriveConnections over the live site and vault)
 * @param probes { kubernetes(conn), tool(name) } — a cheap read per kind, used by connection_check
 */
export function createConnections({ list, kube = null, tools = {} }) {
  const find = async (id) => (await list()).find((c) => c.id === id) || null;

  // A cheap read that proves the credential works now. Read-only, no arguments a model could steer.
  async function check(id) {
    const conn = await find(String(id || ""));
    if (!conn) throw new ToolInputError(`no connection "${id}" (connections_list shows them)`);
    const started = Date.now();
    // checked: false = no read-only call exists for this kind yet, so «ok» only means the credential is set.
    const done = (ok, detail, checked = true) => ({ id: conn.id, ok, checked, detail: String(detail || "").slice(0, 300), ms: Date.now() - started, checkedAt: new Date().toISOString() });
    if (conn.status === "missing") return done(false, `no credential: vault item ${conn.credential?.item} is not set (Settings → Secrets, or ask the owner)`);
    try {
      if (conn.kind === "kubernetes" && kube) {
        const version = (await kube.publicRequest(conn.label, "/version")).body;
        return done(true, `Kubernetes ${version?.gitVersion || "answered"}`);
      }
      // A tool of this connection that takes no arguments is its probe (gitlab_version, infisical_projects, …).
      const probe = conn.tools.find((name) => {
        const schema = tools[name]?.inputSchema;
        return tools[name]?.execute && !(schema?.required || []).length && /(_version|_projects|_status|_list|_whoami|_account)$/.test(name);
      });
      if (probe) {
        await tools[probe].execute({});
        return done(true, `${probe} answered`);
      }
      if (conn.kind === "ssh" && tools.debug_exec && conn.id.startsWith("ssh:") && conn.id !== "ssh:hosts") {
        await tools.debug_exec.execute({ host: conn.label, command: "true" });
        return done(true, "ssh answered");
      }
      return done(conn.status === "ready", conn.status === "ready" ? "credential present; no read-only check for this kind yet" : conn.status, false);
    } catch (error) {
      return done(false, error.message);
    }
  }

  const agentTools = {
    connections_list: {
      description:
        "This install's connections: every cluster, SSH host and API the broker can reach, with its kind, target, the vault item that holds its credential (name only — values never leave the broker), its state (ready / missing / error) and the tools that use it. Read this before saying you have no access: the access may be here under another name.",
      inputSchema: { type: "object", properties: { kind: { type: "string", enum: KINDS } }, additionalProperties: false },
      async execute(args = {}) {
        const all = (await list()).map(view);
        return { connections: args.kind ? all.filter((c) => c.kind === args.kind) : all };
      },
    },
    connection_find: {
      description: "Which connection reaches something: a host, cluster, URL, service or tool name (e.g. «prod», «gitlab.example.com», «arvan», «kube_logs»). Answers the matching connections, best first.",
      inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 200 } }, required: ["query"], additionalProperties: false },
      async execute(args = {}) {
        const q = String(args.query || "").toLowerCase().trim();
        const score = (c) => (c.id.toLowerCase() === q || c.label.toLowerCase() === q ? 3 : `${c.id} ${c.label} ${c.target || ""}`.toLowerCase().includes(q) ? 2 : c.tools.some((t) => t.includes(q)) ? 1 : 0);
        const hits = (await list()).map((c) => [score(c), c]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]).map(([, c]) => view(c));
        return { query: args.query, connections: hits, ...(hits.length ? {} : { hint: "nothing here reaches it; ask the owner for this access (ask_owner) instead of building a tool" }) };
      },
    },
    connection_check: {
      description: "Prove one connection works right now with a cheap read-only call (a cluster's /version, a tool's version or list call, `true` over SSH). Use it when a tool failed with an auth or network error, before you report the access as broken.",
      inputSchema: { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 120 } }, required: ["id"], additionalProperties: false },
      execute: (args = {}) => check(args.id),
    },
  };

  return { list: async () => (await list()).map(view), check, tools: agentTools };
}
