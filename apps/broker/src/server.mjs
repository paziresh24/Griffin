import { createConnections, deriveServices } from "./connections.mjs";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createKube, ToolInputError } from "./kube.mjs";
import { createProbe } from "./probe.mjs";
import { createSsh } from "./ssh.mjs";
import { createTools, sandboxHosts } from "./tools.mjs";
import { createVault } from "./vault.mjs";
import { withRefs } from "./refs.mjs";
import { createAudit, createUsage } from "./usage.mjs";
import { loadSite } from "./site.mjs";
import { createMcpRunner, mcpBoxes, NeedFiles } from "./mcp.mjs";
import { brokerCapabilities } from "./capabilities.mjs";

// Tiny JSON API on a unix socket. Only the app container shares the socket directory;
// secrets (vault token, age identity, SSH key) never leave this container.
//   GET  /tools         -> [{ name, description, inputSchema }]
//   POST /tools/:name   -> { ok: true, result } | { ok: false, error, attempts? }
//   GET  /probe         -> every cluster path, API checked with a real authenticated read
//   POST /data/metrics  -> full Prometheus series for charts (not exposed to the agent)
//   GET  /audit?limit=&item=&tool= -> recent tool calls with the vault items each read, newest first
//   POST /mcp           -> an extension's MCP server: { action: list|call, ext, hash, server, tool, args } (409 need_files)
//   POST /mcp/stage     -> { ext, hash, tar }: its files into the box that runs its stdio servers
// BROKER_TOOLS=<name,name>: this broker serves only those tools. A host install that moved into Docker
// gets the broker for the sandbox (debug_exec: previews, the browser) without a list of platform tools
// it has no credentials for — its chats saw none before (a colleague, 2026-10-29). Empty = all.
export function onlyTools(tools, list) {
  const names = String(list || "").split(",").map((name) => name.trim()).filter(Boolean);
  if (!names.length) return tools;
  return Object.fromEntries(Object.entries(tools).filter(([name]) => names.includes(name)));
}

export function createBrokerServer({ tools, probe, vault = null, brokerTools = "", allToolNames = null, connections = null, usage = null, audit = null, mcp = null, log = console }) {
  return http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === "GET" && req.url === "/healthz") return send(200, { ok: true, vault: vault?.state?.() ?? null });
      if (req.method === "GET" && req.url === "/capabilities") return send(200, { ok: true, ...(await brokerCapabilities({ tools, vault, brokerTools })) });
      if (req.method === "GET" && req.url === "/probe" && probe) return send(200, await probe());
      // Services (names, targets, states — never a credential), for the app's extension cards.
      if (connections && req.method === "GET" && req.url === "/connections") return send(200, { ok: true, services: await connections.list() });
      if (connections && req.method === "POST" && req.url === "/connections/check") {
        try {
          return send(200, { ok: true, result: await connections.check((await readJson(req)).id) });
        } catch (error) {
          return send(400, { ok: false, error: error.message });
        }
      }
      // Tool credentials, managed from the app's Settings → Secrets. Names out, values only in.
      if (req.url === "/secrets" && vault?.list) {
        if (req.method === "GET") return send(200, { ok: true, ...(await vault.list()) });
        const body = await readJson(req);
        const name = String(body.name || "");
        if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,100}$/.test(name)) return send(400, { ok: false, error: "invalid secret name" });
        try {
          if (req.method === "PUT") {
            await vault.put(name, String(body.value ?? "").trim());
            return send(200, { ok: true });
          }
          if (req.method === "DELETE") return send(200, { ok: true, removed: await vault.remove(name) });
        } catch (error) {
          return send(400, { ok: false, error: error.message });
        }
      }
      if (audit && req.method === "GET" && req.url.startsWith("/audit")) {
        const q = new URL(req.url, "http://x").searchParams;
        return send(200, { ok: true, calls: audit.recent({ limit: Math.min(Number(q.get("limit")) || 200, 1000), item: q.get("item") || "", tool: q.get("tool") || "" }) });
      }
      if (req.method === "GET" && req.url === "/tools") {
        return send(200, Object.entries(tools).map(([name, tool]) => ({ name, description: tool.description, inputSchema: tool.inputSchema })));
      }
      // Full series for the app's chart renderer; deliberately not listed as an agent tool.
      if (req.method === "POST" && req.url === "/data/metrics" && tools.metricsData) {
        try {
          return send(200, { ok: true, result: await tools.metricsData(await readJson(req)) });
        } catch (error) {
          return send(error instanceof ToolInputError ? 400 : 502, { ok: false, error: error.message, ...(error.attempts ? { attempts: error.attempts } : {}) });
        }
      }
      if (mcp && req.method === "POST" && req.url === "/mcp/stage") {
        try {
          return send(200, { ok: true, ...(await mcp.stage(await readJson(req, 48_000_000))) });
        } catch (error) {
          return send(error instanceof ToolInputError ? 400 : 502, { ok: false, error: error.message });
        }
      }
      if (mcp && req.method === "POST" && req.url === "/mcp") {
        const body = await readJson(req);
        const name = `mcp:${body.ext}/${body.server?.name || ""}${body.tool ? `/${body.tool}` : ""}`;
        const { result, error, items } = usage
          ? await usage.track(() => mcp.run(body))
          : await mcp.run(body).then((r) => ({ result: r, items: [] }), (e) => ({ error: e, items: [] }));
        const clean = usage ? usage.scrub : (v) => v;
        if (error instanceof NeedFiles) return send(409, { ok: false, need_files: true });
        if (body.action === "call") audit?.record({ tool: name, items, ok: !error, error: error ? clean(error.message) : "" });
        if (!error) return send(200, { ok: true, result: clean(result) });
        log.info?.(`[broker] ${name} failed: ${clean(error.message)}`);
        return send(error instanceof ToolInputError ? 400 : 502, { ok: false, error: clean(error.message) });
      }
      const match = req.method === "POST" && req.url.match(/^\/tools\/([a-z0-9_]+)$/);
      if (!match) return send(404, { ok: false, error: "not found" });
      const tool = tools[match[1]];
      if (!tool) {
        if (allToolNames?.has(match[1])) {
          const enabled = Object.keys(tools).filter((k) => tools[k] && typeof tools[k].execute === "function").join(", ") || "none";
          return send(404, { ok: false, error: `tool ${match[1]} is disabled by BROKER_TOOLS on this install (enabled: ${enabled})` });
        }
        return send(404, { ok: false, error: `unknown tool ${match[1]}` });
      }
      const args = await readJson(req);
      const started = Date.now();
      // Every call is audited with the vault items it read, and no value the vault served leaves in
      // a result or an error (a tool that echoes its own request, a curl -v, an API that returns the key).
      const { result, error, items } = usage
        ? await usage.track(() => tool.execute(args))
        : await tool.execute(args).then((r) => ({ result: r, items: [] }), (e) => ({ error: e, items: [] }));
      const clean = usage ? usage.scrub : (v) => v;
      audit?.record({ tool: match[1], items, ok: !error, error: error ? clean(error.message) : "" });
      if (!error) {
        log.info?.(`[broker] ${match[1]} ok ${Date.now() - started}ms ${result?.source || ""}`);
        return send(200, { ok: true, result: clean(result) });
      }
      const status = error instanceof ToolInputError ? 400 : 502;
      log.info?.(`[broker] ${match[1]} failed ${Date.now() - started}ms: ${clean(error.message)}`);
      return send(status, { ok: false, error: clean(error.message), ...(error.attempts ? { attempts: clean(error.attempts) } : {}) });
    } catch (error) {
      log.error?.("[broker]", error);
      return send(500, { ok: false, error: "internal error" });
    }
  });
}

function readJson(req, max = 256_000) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > max) reject(new ToolInputError("body too large"));
    });
    req.on("end", () => {
      try {
        const value = body ? JSON.parse(body) : {};
        resolve(value && typeof value === "object" ? value : {});
      } catch {
        reject(new ToolInputError("invalid JSON"));
      }
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { genv } = await import("./env.mjs");
  const env = process.env;
  const socketPath = genv("BROKER_SOCKET", "/run/griffin/broker.sock");
  const { createSecretStore } = await import("./secretbox.mjs");
  // The box needs a writable dir (compose mounts one); without it the broker still runs on OpenBao.
  let local = null;
  try {
    local = createSecretStore({ dataDir: genv("BROKER_DATA", "/broker-data") });
  } catch (error) {
    console.error(`[broker] no local secret store: ${error.message}`);
  }
  // An item may be a reference to the owner's own secret manager (refs.mjs): read through on use.
  // Infisical references go through the broker's own Infisical client (bound late: the tools take the vault).
  const usage = createUsage();
  const vault = usage.watch(withRefs(createVault({
    local,
    url: genv("BAO_URL"),
    tokenAge: genv("BAO_TOKEN_AGE"),
    identity: genv("AGE_IDENTITY"),
  }), {
    infisicalGet: async (q) => {
      if (!allTools.infisical_get) throw new Error("Infisical is not connected on this server");
      return (await allTools.infisical_get.execute(q))?.value;
    },
  }));
  // Keep the periodic machine token alive; a token that cannot renew (or shrinks under a week)
  // will soon refuse every vault read, so it is said loudly in the log.
  const renew = () =>
    vault
      .renew()
      .then((ttl) => (ttl === null ? null : ttl < 7 * 86_400 ? console.error(`[broker] vault token expires in ${Math.round(ttl / 3600)}h and is not periodic`) : console.log(`[broker] vault token renewed (${Math.round(ttl / 3600)}h)`)))
      .catch((error) => console.error(`[broker] vault token renew failed: ${error.message}`));
  renew();
  setInterval(renew, 12 * 3_600_000).unref();
  const site = loadSite();
  // GRIFFIN_GRAFANA=off hides the Grafana tools (e.g. an install whose credential cannot read the
  // platform's Grafana token), the same as "tools": { "grafana": false } in the site config.
  if (genv("GRAFANA") === "off") site.tools = { ...(site.tools || {}), grafana: false };
  const sshRun = createSsh({ vault, knownHosts: genv("SSH_KNOWN_HOSTS", site.sshKnownHosts || "/config/ssh_known_hosts") });
  const clusters = genv("CLUSTERS") ? JSON.parse(genv("CLUSTERS")) : site.clusters;
  const kube = createKube({ vault, sshRun, clusters });
  // An install whose credential cannot read the platform's Grafana token hides those tools.
  const grafanaOff = genv("GRAFANA") === "off" ? { grafana: {} } : {};
  const brokerTools = genv("BROKER_TOOLS");
  // The site config decides which tool packs are on (kube, gitlab, shell, …); without it only the
  // credential-free network tools were exposed.
  const allTools = createTools({ kube, vault, sshRun, site: { ...site, clusters }, ...grafanaOff });
  // Services (built-in extensions): derived on each read from the tools, the site config and the
  // vault's item names, so a secret set in the app shows at once. Their three read-only tools join the others.
  const debugHosts = { ...sandboxHosts(), ...(site.debugHosts || {}) };
  const connections = createConnections({
    kube,
    tools: allTools,
    site: { ...site, clusters },
    list: async () => {
      const listed = await vault.list().catch((error) => ({ items: [], error: error.message }));
      return deriveServices({ site: { ...site, clusters }, items: listed.items || [], infisical: listed.infisical || null, toolNames: Object.keys(onlyTools(allTools, brokerTools)), debugHosts, listError: listed.error || null });
    },
  });
  Object.assign(allTools, connections.tools);
  const server = createBrokerServer({
    tools: onlyTools(allTools, brokerTools),
    probe: createProbe({ clusters, kube }),
    vault,
    brokerTools,
    allToolNames: new Set(Object.keys(allTools)),
    connections,
    usage,
    audit: createAudit({ dir: local ? genv("BROKER_DATA", "/broker-data") : null }),
    mcp: createMcpRunner({ vault, boxes: mcpBoxes(env, sandboxHosts().sandbox || null) }),
  });
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  fs.rmSync(socketPath, { force: true });
  server.listen(socketPath, () => {
    fs.chmodSync(socketPath, 0o660);
    console.log(`[broker] listening on ${socketPath}`);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
}
