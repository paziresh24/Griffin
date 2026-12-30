import { ToolInputError } from "./kube.mjs";

// Services (docs/plugins.md, «افزونه‌های داخلی»): each service this broker serves is one built-in
// extension — its tools, the vault items it reads (names only, never values), whether this site has
// what it needs, and a read-only call that proves it works. The app lists them as extensions, shows
// each one's connection on its card, and decides per install which are on; the agent reads the same
// list through connections_list / connection_find / connection_check before calling an access missing.
//
// A service is «configured» when its tools are registered: the public broker drops a pack whose site
// config is absent (tools.mjs keepConfigured), and the private one registers what it has built in.

export const SSH_KEY_ITEM = "ssh-bastion__owner-key";

/**
 * The catalogue. prefixes pick the service's tools; secrets are the vault items it reads (`optional`
 * ones never make it «missing»); probe is the read-only call that proves it: a tool with arguments,
 * "kube" (each cluster's /version) or null. An install adds its own services through `extra`.
 */
export const SERVICES = [
  { id: "kubernetes", name: "Kubernetes", prefixes: ["kube_", "metrics_", "cnpg_", "alerts_", "pg_"], secrets: [{ item: "kube__token" }], probe: "kube" },
  { id: "grafana", name: "Grafana", prefixes: ["grafana_"], secrets: [], probe: { tool: "grafana_search", args: {} } },
  { id: "s3", name: "S3", prefixes: ["s3_"], secrets: [], probe: null },
  { id: "gitlab", name: "GitLab", prefixes: ["gitlab_", "git_clone", "git_fetch", "git_push"], secrets: [{ item: "gitlab__token" }, { item: "gitlab__write-token", optional: true }], probe: { tool: "gitlab_version", args: {} } },
  { id: "infisical", name: "Infisical", prefixes: ["infisical_"], secrets: [{ item: "infisical__universal-auth" }], probe: { tool: "infisical_projects", args: {} } },
  { id: "arvan", name: "ArvanCloud", prefixes: ["arvan_"], secrets: [{ item: "arvan__api-key" }], probe: { tool: "arvan_domains", args: {} } },
  { id: "nsin", name: "NSIN", prefixes: ["nsin_"], secrets: [{ item: "nsin__api-key" }], probe: { tool: "nsin_domains", args: {} } },
  { id: "mikrotik", name: "MikroTik", prefixes: ["mikrotik_"], secrets: [], probe: { tool: "mikrotik_print", args: { path: "/system/identity" } } },
  { id: "vcenter", name: "vCenter", prefixes: ["vcenter_"], secrets: [], probe: { tool: "vcenter_inventory", args: {} } },
  { id: "shell", name: "Shell", prefixes: ["debug_exec"], secrets: [], probe: { tool: "debug_exec", args: { command: "true" } } },
  { id: "ssh", name: "SSH", prefixes: ["ssh_exec"], secrets: [{ item: SSH_KEY_ITEM }], probe: null },
  { id: "network", name: "Network checks", prefixes: ["dns_lookup", "http_check", "tls_check"], secrets: [], probe: null },
];

const matches = (prefixes) => (name) => prefixes.some((p) => name.startsWith(p));

/**
 * @param site       the broker's site config (clusters, gitlab, s3, routers, ssh) — targets and the SSH item
 * @param items      vault item names: [{ name, source }] (vault.list().items) — never values
 * @param infisical  vault.list().infisical: { connected, error } when Infisical is configured
 * @param toolNames  the tools this broker exposes
 * @param debugHosts the shell hosts debug_exec reaches (sandbox included)
 * @param kubeItem / sshItem  the install's names for the cluster token and the SSH key
 * @param extra      more catalogue entries (an install's own services)
 * @param listError  why the vault could not list its items: a key not seen then may still be there, so
 *                   the service is "error" (its tools stay) rather than "missing" (its tools are held back)
 */
export function deriveServices({ site = {}, items = [], infisical = null, toolNames = [], debugHosts = {}, kubeItem = "kube__token", sshItem = site.ssh?.keySlug || SSH_KEY_ITEM, extra = [], listError = null }) {
  const rename = { kube__token: kubeItem, [SSH_KEY_ITEM]: sshItem };
  const targets = {
    kubernetes: Object.entries(site.clusters || {}).map(([name, c]) => (c?.api ? `${name} ${c.api}` : name)),
    gitlab: site.gitlab?.url ? [site.gitlab.url] : [],
    s3: site.s3?.endpoint ? [site.s3.endpoint] : [],
    mikrotik: Object.keys(site.routers || {}),
    shell: Object.keys(debugHosts || {}),
  };
  const out = [];
  for (const svc of [...SERVICES, ...extra]) {
    const tools = toolNames.filter(matches(svc.prefixes)).sort();
    const secrets = svc.secrets.map(({ item, optional = false }) => {
      const name = rename[item] || item;
      const hit = items.find((i) => i.name === name);
      return { item: name, source: hit ? hit.source || "broker" : null, ...(hit?.ref ? { ref: hit.ref } : {}), ...(optional ? { optional: true } : {}) };
    });
    let status = !tools.length ? "unconfigured" : secrets.some((s) => !s.optional && !s.source) ? "missing" : "ready";
    let error = null;
    if (status === "missing" && listError) {
      status = "error";
      error = `cannot list the vault's keys: ${String(listError).slice(0, 240)}`;
    }
    if (svc.id === "infisical" && status === "ready" && infisical && !infisical.connected && infisical.error) {
      status = "error";
      error = String(infisical.error).slice(0, 300);
    }
    out.push({ id: svc.id, name: svc.name, status, tools, secrets, targets: targets[svc.id] || [], checkable: Boolean(svc.probe), ...(error ? { error } : {}) });
  }
  // A tool no service claims (an install's own) is listed too, so nothing is hidden.
  const claimed = new Set(out.flatMap((s) => s.tools));
  const rest = toolNames.filter((n) => !claimed.has(n) && !n.startsWith("connection")).sort();
  if (rest.length) out.push({ id: "other", name: "Other tools", status: "ready", tools: rest, secrets: [], targets: [], checkable: false });
  return out;
}

/**
 * The services and the three agent tools that read them.
 * @param list  () => Promise<service[]> (deriveServices over the live site and vault)
 * @param kube  for the "kube" probe (site.clusters names the clusters); tools: every broker tool
 */
export function createConnections({ list, kube = null, tools = {}, site = {}, extra = [] }) {
  const probes = Object.fromEntries([...SERVICES, ...extra].map((s) => [s.id, s.probe]));
  const find = async (id) => (await list()).find((c) => c.id === id) || null;

  // A cheap read that proves the credential works now. Read-only, no arguments a model could steer.
  async function check(id) {
    const svc = await find(String(id || ""));
    if (!svc) throw new ToolInputError(`no service "${id}" (connections_list shows them)`);
    const started = Date.now();
    // checked: false = no read-only call exists for this service, so «ok» only means it is set up.
    const done = (ok, detail, checked = true) => ({ id: svc.id, ok, checked, detail: String(detail || "").slice(0, 300), ms: Date.now() - started, checkedAt: new Date().toISOString() });
    if (svc.status === "unconfigured") return done(false, "not configured on this install (the broker's site config has nothing for it)");
    if (svc.status === "missing") return done(false, `no credential: vault item ${svc.secrets.find((s) => !s.optional && !s.source)?.item} is not set`);
    const probe = probes[svc.id];
    try {
      if (probe === "kube" && kube) {
        const clusters = Object.keys(site.clusters || {});
        if (!clusters.length) return done(true, "set up; no cluster listed to read", false);
        const answers = [];
        for (const cluster of clusters) answers.push(`${cluster} ${(await kube.publicRequest(cluster, "/version")).body?.gitVersion || "answered"}`);
        return done(true, `Kubernetes ${answers.join(", ")}`);
      }
      if (probe?.tool && tools[probe.tool]?.execute) {
        await tools[probe.tool].execute({ ...probe.args });
        return done(true, `${probe.tool} answered`);
      }
      return done(svc.status === "ready", "set up; no read-only check for this service", false);
    } catch (error) {
      return done(false, error.message);
    }
  }

  const agentTools = {
    connections_list: {
      description:
        "This install's services (built-in extensions): each one with its state (ready / missing / unconfigured / error), the vault items it reads (names only — values never leave the broker), what it reaches (clusters, hosts, URLs) and its tools. Read this before saying you have no access: the access may be here under another name.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => ({ services: await list() }),
    },
    connection_find: {
      description: "Which service reaches something: a host, cluster, URL, service or tool name (e.g. «prod», «gitlab.example.com», «arvan», «kube_logs»). Answers the matching services, best first.",
      inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 200 } }, required: ["query"], additionalProperties: false },
      async execute(args = {}) {
        const q = String(args.query || "").toLowerCase().trim();
        const score = (c) =>
          c.id === q || c.name.toLowerCase() === q ? 3 : `${c.id} ${c.name} ${c.targets.join(" ")}`.toLowerCase().includes(q) ? 2 : c.tools.some((t) => t.includes(q)) ? 1 : 0;
        const hits = (await list()).map((c) => [score(c), c]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]).map(([, c]) => c);
        return { query: args.query, services: hits, ...(hits.length ? {} : { hint: "nothing here reaches it; ask the owner for this access (ask_owner) instead of building a tool" }) };
      },
    },
    connection_check: {
      description: "Prove one service works right now with a cheap read-only call (each cluster's /version, a version or list call). Use it when a tool failed with an auth or network error, before you report the access as broken.",
      inputSchema: { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 120 } }, required: ["id"], additionalProperties: false },
      execute: (args = {}) => check(args.id),
    },
  };

  return { list, check, tools: agentTools };
}
