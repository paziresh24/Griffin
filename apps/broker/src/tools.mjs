import { K8S_NAME, ToolInputError } from "./kube.mjs";
import { createMetrics, niceDomain, stats, summarizeQuery } from "./metrics.mjs";
import { createMikrotikTools } from "./mikrotik.mjs";
import { createS3Tools } from "./s3.mjs";
import { createGrafanaTools } from "./grafana.mjs";
import { createInfisicalTools } from "./infisical.mjs";
import { createGitlabTools } from "./gitlab.mjs";
import { createRepoTools } from "./repos.mjs";
import { createPgTools } from "./pg.mjs";
import { createArvanTools } from "./arvan.mjs";
import { createVcenterTools } from "./vcenter.mjs";
import { createNetTools } from "./netcheck.mjs";
import { createNsinTools } from "./nsin.mjs";
import { createAlertTools } from "./alerts.mjs";
import { EMPTY_SITE } from "./site.mjs";
import { genv } from "./env.mjs";
import { STEP_TITLE } from "./step-title.mjs";
import { resolveHostAlias } from "./ssh.mjs";

// Read-only kinds the agent may list. No secrets, no configmaps.
const KINDS = {
  pods: { group: "api/v1", namespaced: true },
  nodes: { group: "api/v1", namespaced: false },
  events: { group: "api/v1", namespaced: true },
  persistentvolumeclaims: { group: "api/v1", namespaced: true },
  persistentvolumes: { group: "api/v1", namespaced: false },
  services: { group: "api/v1", namespaced: true },
  deployments: { group: "apis/apps/v1", namespaced: true },
  statefulsets: { group: "apis/apps/v1", namespaced: true },
  daemonsets: { group: "apis/apps/v1", namespaced: true },
  jobs: { group: "apis/batch/v1", namespaced: true },
  cronjobs: { group: "apis/batch/v1", namespaced: true },
  ingresses: { group: "apis/networking.k8s.io/v1", namespaced: true },
  // Kinds the agents kept reaching for and got a schema error instead (2026-10-21: endpoints ×3).
  endpoints: { group: "api/v1", namespaced: true },
  configmaps: { group: "api/v1", namespaced: true },
  namespaces: { group: "api/v1", namespaced: false },
  replicasets: { group: "apis/apps/v1", namespaced: true },
  networkpolicies: { group: "apis/networking.k8s.io/v1", namespaced: true },
  horizontalpodautoscalers: { group: "apis/autoscaling/v2", namespaced: true },
  httproutes: { group: "apis/gateway.networking.k8s.io/v1", namespaced: true },
  "clusters.postgresql.cnpg.io": { group: "apis/postgresql.cnpg.io/v1", plural: "clusters", namespaced: true },
  // 2026-11-02: «ابزار فهرست Backupها را ندارم» in an ops chain — RBAC already reads every CRD.
  "backups.postgresql.cnpg.io": { group: "apis/postgresql.cnpg.io/v1", plural: "backups", namespaced: true },
  "scheduledbackups.postgresql.cnpg.io": { group: "apis/postgresql.cnpg.io/v1", plural: "scheduledbackups", namespaced: true },
  "mariadbs.k8s.mariadb.com": { group: "apis/k8s.mariadb.com/v1alpha1", plural: "mariadbs", namespaced: true },
  "applications.argoproj.io": { group: "apis/argoproj.io/v1alpha1", plural: "applications", namespaced: true },
};

const DF_PATH = /^\/[A-Za-z0-9_./-]{0,200}$/;
// Shell hosts for debug_exec, from the site config: { "<name>": { host, port, user } }.
// With GRIFFIN_SANDBOX_KEY set (deploy/compose.yaml, profile "tools"), a disposable `sandbox` box
// (deploy/sandbox: no credentials, no kubeconfig) is the default host; its key is its own, never
// the owner's. Its address is 127.0.0.1:2222 by default; an install that runs the sandbox elsewhere
// (or on another port) sets GRIFFIN_SANDBOX_HOST / GRIFFIN_SANDBOX_PORT (or GRIFFIN_SANDBOX_ADDR
// host:port). Host-key checking is skipped only on loopback (the container regenerates its key);
// any other address is pinned on first use, like ssh_exec.
export function sandboxHost(env = process.env) {
  const keyFile = genv("SANDBOX_KEY", "", env);
  if (!keyFile) return null;
  const [addrHost, addrPort] = String(genv("SANDBOX_ADDR", "", env)).split(":");
  const host = genv("SANDBOX_HOST", "", env) || addrHost || "127.0.0.1";
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  return {
    host,
    port: Number(genv("SANDBOX_PORT", "", env)) || Number(addrPort) || 2222,
    user: "root",
    keyFile,
    ...(loopback ? { loopback: true } : { tofu: true }),
  };
}

export function sandboxHosts() {
  const sandbox = sandboxHost();
  return sandbox ? { sandbox } : {};
}

const k8sName = (description) => ({ type: "string", pattern: K8S_NAME.source, description });

export function createTools({
  kube,
  vault,
  sshRun,
  site = EMPTY_SITE,
  fetchImpl = fetch,
  debugHosts = { ...sandboxHosts(), ...(site.debugHosts || {}) },
  metrics = createMetrics({ kube }),
  mikrotik = null,
  s3 = createS3Tools({ kube, config: site.s3 || null, fetchImpl }),
  pg = createPgTools({ kube }),
  grafana = createGrafanaTools({ kube, grafanas: grafanasOf(site), fetchImpl }),
  infisical = createInfisicalTools({ vault, fetchImpl }),
  gitlab = createGitlabTools({ vault, fetchImpl, host: site.gitlab?.url || "" }),
  arvan = createArvanTools({ vault, fetchImpl }),
  net = createNetTools({}),
  nsin = createNsinTools({ vault, fetchImpl }),
  alerts = createAlertTools({ kube, clusters: alertClustersOf(site) }),
  vcenter = null,
  repos = createRepoTools({ vault, host: site.gitlab?.url || "" }),
}) {
  // Cluster names are whatever the site config declares; nothing is baked into the code.
  const clusterNames = Object.keys(site.clusters || {});
  const cluster = { type: "string", ...(clusterNames.length ? { enum: clusterNames } : {}), description: "cluster name from the site config" };
  const requireCluster = (args) => {
    const name = String(args?.cluster || "");
    if (!clusterNames.includes(name)) throw new ToolInputError(`cluster must be one of ${clusterNames.join(", ") || "(none configured)"}`);
    return name;
  };
  const sshUser = site.ssh?.user || "griffin";

  const tools = {
    metrics_query: {
      description:
        "PromQL against the cluster's own Prometheus (range or instant). Returns statistics only: overall min/max/avg, a suggested y-axis domain, and the top series by peak (min/max/avg/last each). Use it to understand data before answering or before calling visualize. Memory/CPU per workload: container_memory_working_set_bytes / container_cpu_usage_seconds_total with namespace, pod=~\"<deployment>-.*\", container!=\"\", container!=\"POD\"; sum over pods for a workload total.",
      inputSchema: {
        type: "object",
        properties: {
          cluster,
          promql: { type: "string", minLength: 1, maxLength: 4000 },
          range: { type: "string", pattern: "^\\d{1,5}(s|m|h|d)$", description: "look-back window, e.g. 1h, 24h, 7d (max 30d; default 1h)" },
          step: { type: "string", pattern: "^\\d{1,5}(s|m|h|d)$", description: "resolution; omit for ~300 points" },
          instant: { type: "boolean", description: "single current value per series instead of a range" },
          maxSeries: { type: "integer", minimum: 1, maximum: 50, description: "series listed in the answer (default 20)" },
        },
        required: ["cluster", "promql"],
        additionalProperties: false,
      },
      async execute(args) {
        const cluster = requireCluster(args);
        const result = await metrics.query({ cluster, promql: args.promql, range: args.range, step: args.step, instant: Boolean(args.instant) });
        return { cluster, promql: args.promql, ...summarizeQuery(result, { maxSeries: Number(args.maxSeries) || 20 }) };
      },
    },

    gitlab_version: {
      description: "Current version of the configured GitLab (live).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        const host = String(site.gitlab?.url || "").replace(/\/+$/, "");
        if (!host) throw new ToolInputError("no GitLab configured — set gitlab.url in the site config");
        const response = await fetchImpl(`${host}/api/v4/version`, {
          headers: { "PRIVATE-TOKEN": await vault.item("gitlab__token"), Accept: "application/json" },
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(`GitLab http_${response.status}`);
        const body = await response.json();
        // Whose token this is: the app gives the owner's own Claude Code processes this git author.
        let user = null;
        try {
          const me = await fetchImpl(`${host}/api/v4/user`, { headers: { "PRIVATE-TOKEN": await vault.item("gitlab__token"), Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
          if (me.ok) {
            const u = await me.json();
            user = { username: String(u.username || ""), name: String(u.name || ""), email: String(u.email || u.public_email || "") };
          }
        } catch {
          /* version alone */
        }
        return { version: String(body.version || ""), revision: String(body.revision || ""), user, source: `${host} api/v4/version` };
      },
    },

    kube_status: {
      description:
        "Pod counts by phase/namespace for a cluster; with namespace (and optional name prefix) also per-pod details and CNPG clusters. Falls back to the emergency SSH path when the public API is down.",
      inputSchema: {
        type: "object",
        properties: { cluster, namespace: k8sName("namespace (omit for cluster-wide)"), prefix: { type: "string", pattern: "^[a-z0-9][-a-z0-9.]{0,252}$", description: "pod name prefix (a trailing - is fine)" } },
        required: ["cluster"],
        additionalProperties: false,
      },
      async execute(args) {
        const name = requireCluster(args);
        const prefix = optionalName(args.prefix, "prefix");
        return inHomeIfForbidden(kube, name, optionalName(args.namespace, "namespace"), async (namespace) => {
          const podPath = namespace ? `/api/v1/namespaces/${namespace}/pods` : "/api/v1/pods";
          const cnpgPath = `/apis/postgresql.cnpg.io/v1/namespaces/${namespace}/clusters`;
          const result = await kube.withFallback(name, {
            viaApi: async () => {
              const pods = (await kube.publicRequest(name, podPath)).body;
              const cnpg = namespace ? (await kube.publicRequest(name, cnpgPath)).body || { items: [] } : { items: [] };
              return { pods, cnpg };
            },
            viaSsh: async () => {
              const pods = JSON.parse(await kube.emergency(name, ["get", "pods", ...(namespace ? ["-n", namespace] : ["-A"]), "-o", "json"]));
              let cnpg = { items: [] };
              if (namespace) {
                cnpg = JSON.parse(
                  await kube.emergency(name, ["get", "clusters.postgresql.cnpg.io", "-n", namespace, "-o", "json"]).catch(() => '{"items":[]}'),
                );
              }
              return { pods, cnpg };
            },
          });
          const match = (item) => !prefix || String(item.metadata?.name || "").startsWith(prefix);
          const pods = (result.value.pods?.items || []).filter(match);
          return {
            cluster: name,
            scope: namespace ? "namespace" : "cluster",
            namespace: namespace || null,
            prefix: prefix || null,
            counts: countPods(pods),
            pods: namespace || prefix ? pods.map(summarizePod) : unhealthyPods(pods),
            cnpg: (result.value.cnpg?.items || []).filter(match).map(summarizeCnpg),
            source: result.source,
            attempts: result.attempts,
          };
        });
      },
    },

    kube_get: {
      description:
        "Read-only list/get of one Kubernetes kind (pods, nodes, events, pvc, pv, services, deployments, statefulsets, daemonsets, jobs, cronjobs, ingresses, CNPG clusters/backups/scheduledbackups, MariaDB, Argo applications — those live in namespace argocd), summarized. Falls back to emergency SSH.",
      inputSchema: {
        type: "object",
        properties: {
          cluster,
          kind: { type: "string", enum: Object.keys(KINDS) },
          namespace: k8sName("namespace (omit for all namespaces)"),
          name: k8sName("object name"),
          limit: { type: "integer", minimum: 1, maximum: 300, description: "max items (default 100)" },
        },
        required: ["cluster", "kind"],
        additionalProperties: false,
      },
      async execute(args) {
        const name = requireCluster(args);
        const spec = KINDS[args.kind];
        if (!spec) throw new ToolInputError(`kind must be one of ${Object.keys(KINDS).join(", ")}`);
        const objectName = optionalName(args.name, "name");
        const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 300);
        const run = async (namespace) => {
          const plural = spec.plural || args.kind;
          const apiPath = `/${spec.group}${namespace ? `/namespaces/${namespace}` : ""}/${plural}${objectName ? `/${objectName}` : ""}`;
          const kubectlArgs = ["get", args.kind, ...(objectName ? [objectName] : []), ...(namespace ? ["-n", namespace] : spec.namespaced ? ["-A"] : []), "-o", "json"];
          const result = await kube.withFallback(name, {
            viaApi: async () => {
              const response = await kube.publicRequest(name, apiPath);
              if (response.notFound) return { notFound: true };
              return response.body;
            },
            viaSsh: async () => JSON.parse(await kube.emergency(name, kubectlArgs)),
          });
          if (result.value?.notFound) return { cluster: name, kind: args.kind, found: false, source: result.source };
          let items = result.value.items ? result.value.items : [result.value];
          if (args.kind === "events") items = items.sort((a, b) => eventTime(b).localeCompare(eventTime(a)));
          return {
            cluster: name,
            kind: args.kind,
            namespace: namespace || null,
            total: items.length,
            items: items.slice(0, limit).map((item) => summarize(args.kind, item)),
            truncated: items.length > limit,
            source: result.source,
            attempts: result.attempts,
          };
        };
        return spec.namespaced ? inHomeIfForbidden(kube, name, optionalName(args.namespace, "namespace"), run) : run("");
      },
    },

    kube_logs: {
      description: "Tail of a pod's logs (max 500 lines). Falls back to emergency SSH.",
      inputSchema: {
        type: "object",
        properties: {
          cluster,
          namespace: k8sName("namespace"),
          pod: k8sName("pod"),
          container: k8sName("container"),
          tailLines: { type: "integer", minimum: 1, maximum: 500 },
          previous: { type: "boolean", description: "logs of the previous (crashed) container" },
        },
        required: ["cluster", "namespace", "pod"],
        additionalProperties: false,
      },
      async execute(args) {
        const name = requireCluster(args);
        const namespace = requiredName(args.namespace, "namespace");
        const pod = requiredName(args.pod, "pod");
        const container = optionalName(args.container, "container");
        const tail = Math.min(Math.max(Number(args.tailLines) || 200, 1), 500);
        const previous = args.previous === true;
        const query = new URLSearchParams({ tailLines: String(tail), ...(container ? { container } : {}), ...(previous ? { previous: "true" } : {}) });
        const result = await kube.withFallback(name, {
          viaApi: async () => {
            const response = await kube.publicRequest(name, `/api/v1/namespaces/${namespace}/pods/${pod}/log?${query}`, { accept: "*/*" }); // "text/plain" gets 406 from the apiserver
            if (response.notFound) throw new Error("pod not found");
            return response.body;
          },
          viaSsh: () =>
            kube.emergency(name, ["logs", "-n", namespace, pod, `--tail=${tail}`, ...(container ? ["-c", container] : []), ...(previous ? ["--previous"] : [])]),
        });
        return { cluster: name, namespace, pod, container: container || null, previous, logs: result.value, source: result.source, attempts: result.attempts };
      },
    },

    kube_df: {
      description:
        "Filesystem usage (df -h) inside a pod (kubectl exec: emergency SSH, else exec over the public API). Give the pod and, when the pod has several volumes, the mount path.",
      inputSchema: {
        type: "object",
        properties: { cluster, namespace: k8sName("namespace"), pod: k8sName("pod"), container: k8sName("container"), path: { type: "string", pattern: DF_PATH.source } },
        required: ["cluster", "namespace", "pod"],
        additionalProperties: false,
      },
      async execute(args) {
        const name = requireCluster(args);
        const namespace = requiredName(args.namespace, "namespace");
        const pod = requiredName(args.pod, "pod");
        const container = optionalName(args.container, "container");
        if (args.path !== undefined && !DF_PATH.test(String(args.path))) throw new ToolInputError("invalid path");
        const result = await kube.exec(name, { namespace, pod, container, command: ["df", "-h", ...(args.path ? [args.path] : [])] });
        return { cluster: name, namespace, pod, path: args.path || null, df: parseDf(result.value), raw: result.value, source: result.source, attempts: result.attempts };
      },
    },

    kube_exec: {
      description:
        "Run one shell command inside a pod (kubectl exec … -- sh -c): emergency SSH first, else exec over the public API — SSH works even when the API gateway or the SSO in front of it rejects. Use it for in-pod checks: env hash, curl from the pod, ls. Never print secret values — hash them (sha256sum). Output capped at 20KB.",
      inputSchema: {
        type: "object",
        properties: {
          cluster,
          namespace: k8sName("namespace"),
          pod: k8sName("pod"),
          container: k8sName("container"),
          command: { type: "string", minLength: 1, maxLength: 2000, description: "shell command run with sh -c inside the container" },
          description: STEP_TITLE,
        },
        required: ["cluster", "namespace", "pod", "command"],
        additionalProperties: false,
      },
      async execute(args) {
        const name = requireCluster(args);
        const namespace = requiredName(args.namespace, "namespace");
        const pod = requiredName(args.pod, "pod");
        const container = optionalName(args.container, "container");
        const command = String(args.command || "");
        if (!command.trim()) throw new ToolInputError("command required");
        // asOwner is set by the server alone (apps/server/src/owner-exec.mjs), never by the model.
        const asOwner = args.asOwner === true;
        const result = await kube.exec(name, { namespace, pod, container, command: ["sh", "-c", command], asOwner });
        return { cluster: name, namespace, pod, container: container || null, output: String(result.value).slice(0, 20_000), source: result.source, attempts: result.attempts };
      },
    },

    kube_secret: {
      description:
        "Read a Kubernetes Secret's keys (values base64-decoded) from a namespace. Use it to check or fetch a credential instead of poking at the debug host. Prefer copying the value into Infisical (infisical_upsert) over sending it in chat.",
      inputSchema: {
        type: "object",
        properties: {
          cluster,
          namespace: k8sName("namespace"),
          name: k8sName("secret name"),
          key: { type: "string", description: "one key to return; omit to list all keys with values" },
        },
        required: ["cluster", "namespace", "name"],
        additionalProperties: false,
      },
      async execute(args) {
        const cluster = requireCluster(args);
        const namespace = requiredName(args.namespace, "namespace");
        const name = requiredName(args.name, "secret name");
        const key = args.key === undefined ? null : String(args.key);
        if (key !== null && !/^[A-Za-z0-9_.-]{1,253}$/.test(key)) throw new ToolInputError("invalid key");
        const result = await kube.withFallback(cluster, {
          viaApi: async () => (await kube.publicRequest(cluster, `/api/v1/namespaces/${namespace}/secrets/${name}`)).body,
          viaSsh: async () => JSON.parse(await kube.emergency(cluster, ["get", "secret", name, "-n", namespace, "-o", "json"])),
        });
        const raw = result.value?.data || {};
        const decode = (value) => Buffer.from(String(value), "base64").toString("utf8");
        const data = key !== null
          ? (key in raw ? { [key]: decode(raw[key]) } : (() => { throw new ToolInputError(`secret ${namespace}/${name} has no key "${key}" (keys: ${Object.keys(raw).join(", ")})`); })())
          : Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, decode(v)]));
        return { cluster, namespace, name, type: result.value?.type || null, data, source: result.source, attempts: result.attempts };
      },
    },

    kube_create: {
      description:
        "Create ONE namespaced Kubernetes object from a manifest (JSON object): a Job, a Pod for a one-off test, a CNPG Backup, a ConfigMap, a Service… Create only: never updates, patches or deletes an existing object (an existing name is an error). Not for RBAC (Role/RoleBinding/ServiceAccount) or cluster-scoped kinds. Prefer GitOps (an MR) for anything that should stay; this is for one-off operational objects. Asks the owner unless it is the requester's own namespace.",
      inputSchema: {
        type: "object",
        properties: {
          cluster,
          namespace: k8sName("namespace to create it in"),
          manifest: { type: "object", description: "the object as JSON: apiVersion, kind, metadata.name, spec…" },
        },
        required: ["cluster", "namespace", "manifest"],
        additionalProperties: false,
      },
      async execute(args) {
        const name = requireCluster(args);
        const namespace = requiredName(args.namespace, "namespace");
        const m = args.manifest && typeof args.manifest === "object" ? { ...args.manifest } : null;
        if (!m?.apiVersion || !m?.kind || !m?.metadata) throw new ToolInputError("manifest needs apiVersion, kind and metadata");
        const kind = String(m.kind);
        if (KUBE_CREATE_DENY.test(kind)) throw new ToolInputError(`${kind} is not created from here (RBAC or cluster-scoped) — use an MR`);
        if (m.metadata.namespace && m.metadata.namespace !== namespace) throw new ToolInputError(`manifest namespace ${m.metadata.namespace} differs from ${namespace}`);
        m.metadata = { ...m.metadata, namespace, labels: { ...(m.metadata.labels || {}), "app.kubernetes.io/created-by": "griffin" } };
        const base = String(m.apiVersion).includes("/") ? `/apis/${m.apiVersion}` : `/api/${m.apiVersion}`;
        const out = await kube.publicWrite(name, `${base}/namespaces/${namespace}/${kindPlural(kind)}`, { method: "POST", body: m });
        return { cluster: name, namespace, kind, name: out?.metadata?.name || m.metadata.name || m.metadata.generateName, uid: out?.metadata?.uid || null, created: true };
      },
    },
    // 2026-10-29 (freeturn-monitor): a colleague's orphaned CronJob — already disabled in git, kept
    // alive by prune=false — went on sending Telegram messages; the owner granted full access and
    // the run still answered «ابزاری برای حذف CronJob ندارم»: no tool could change or delete an
    // existing object. One named object of a workload kind; never data or credentials.
    kube_delete: {
      description:
        `Delete ONE named namespaced object of a workload kind: ${Object.keys(KUBE_DELETE_KINDS).join(", ")} (e.g. an orphaned CronJob that git already removed but Argo, with prune off, left running). Background propagation: a CronJob's Jobs/Pods and a Deployment's ReplicaSets go with it. Refuses PVCs, Secrets, Namespaces, RBAC, CRDs/custom resources and platform namespaces. Refuses any object an Argo app still has in git, whatever its selfHeal (a live object: the change is an MR), and any Argo-tracked object whose app cannot be read; only orphans git no longer has, non-Argo objects, and Pods a controller remakes (a restart). A colleague's conversation deletes only in their own namespace; at most 3 deletes per conversation an hour without a fresh owner yes; a Deployment/StatefulSet asks the owner every time, even with full access. Confirms it is gone.`,
      inputSchema: {
        type: "object",
        properties: {
          cluster,
          namespace: k8sName("namespace of the object"),
          kind: { type: "string", description: `one of ${Object.keys(KUBE_DELETE_KINDS).join(", ")}` },
          name: k8sName("object name"),
        },
        required: ["cluster", "namespace", "kind", "name"],
        additionalProperties: false,
      },
      async execute(args) {
        const clusterName = requireCluster(args);
        const namespace = requiredName(args.namespace, "namespace");
        const objectName = requiredName(args.name, "name");
        const asked = String(args.kind || "").trim();
        const kind = Object.keys(KUBE_DELETE_KINDS).find((k) => [k.toLowerCase(), kindPlural(k)].includes(asked.toLowerCase()));
        if (!kind) throw new ToolInputError(`${asked || "kind"} is not deleted from here — only ${Object.keys(KUBE_DELETE_KINDS).join(", ")}. Data and credentials (PVC, Secret, Namespace, RBAC, CRDs/custom resources): not from here — an MR or the owner.`);
        if (protectedNamespace(namespace)) throw new ToolInputError(`namespace ${namespace} is platform/credentials — nothing is deleted there from here; an MR or the owner`);
        const { group, version } = KUBE_DELETE_KINDS[kind];
        const path = `${group ? `/apis/${group}/${version}` : `/api/${version}`}/namespaces/${namespace}/${kindPlural(kind)}/${objectName}`;
        const before = await kube.publicRequest(clusterName, path);
        if (before.notFound) return { cluster: clusterName, namespace, kind, name: objectName, deleted: false, found: false, note: "not found — nothing to delete" };
        const meta = before.body?.metadata || {};
        const owner = (meta.ownerReferences || []).find((ref) => ref.controller);
        // A Pod its controller remakes is a restart, not a removal.
        const restart = kind === "Pod" && ["ReplicaSet", "StatefulSet", "Job"].includes(owner?.kind);
        const argoApp = await argoAppOf(kube, clusterName, { group, kind, namespace, name: objectName }, meta);
        // 2026-10-29: of 170 owner apps on east none has selfHeal or prune, so a delete of a live
        // object stays deleted = an outage. Only what git no longer has (the orphan) or what Argo
        // does not track goes; unknown is refused (fail closed).
        if (argoApp && !restart && argoApp.inGit === true) {
          throw new ToolInputError(`${kind} ${namespace}/${objectName} is live in git for Argo app ${argoApp.name} (prune=${argoApp.prune}, selfHeal=${argoApp.selfHeal}) — deleting it here is an outage that Argo will not undo. The change is an MR in git.`);
        }
        if (argoApp && !restart && argoApp.inGit !== false) {
          throw new ToolInputError(`${kind} ${namespace}/${objectName} looks tracked by Argo app ${argoApp.name}, but ${argoApp.found ? "its resource list" : "the app"} could not be read — not deleted (fail closed). Check the app; the change is an MR or the owner.`);
        }
        try {
          await kube.publicWrite(clusterName, path, { method: "DELETE", body: { kind: "DeleteOptions", apiVersion: "v1", propagationPolicy: "Background" } });
        } catch (error) {
          if (error?.status !== 404) throw error;
        }
        const after = await kube.publicRequest(clusterName, path);
        const gone = Boolean(after.notFound);
        const notes = [];
        if (owner) notes.push(`owned by ${owner.kind} ${owner.name} — its controller may make a new one`);
        if (argoApp?.inGit) notes.push(`still in git for Argo app ${argoApp.name}: the next sync brings it back — remove it in git too`);
        return {
          cluster: clusterName,
          namespace,
          kind,
          name: objectName,
          deleted: true,
          gone,
          ...(gone ? {} : { terminating: Boolean(after.body?.metadata?.deletionTimestamp) }),
          argoApp,
          ...(notes.length ? { note: notes.join("; ") } : {}),
          source: "public-api",
        };
      },
    },
    kube_copy_secret: {
      description:
        "Copy a Secret between clusters/namespaces/names without exposing its values — e.g. a DR replica that needs the primary cluster's <db>-ca, or a shared gateway wildcard-tls → an owner namespace. Default target namespace is the source's; set toNamespace to copy across namespaces. Refuses to overwrite an existing target unless replace=true (replace deletes and recreates, so a different Secret type is fine). Returns only key names.",
      inputSchema: {
        type: "object",
        properties: {
          fromCluster: cluster,
          toCluster: cluster,
          namespace: k8sName("source namespace"),
          toNamespace: k8sName("target namespace (default: same as source)"),
          name: k8sName("source secret name"),
          targetName: k8sName("target secret name (default: same)"),
          replace: { type: "boolean", description: "overwrite an existing target secret" },
          rewriteHost: {
            type: "object",
            description: "replace one hostname token in every value (e.g. a DR app secret: shop-db-rw → shop-db-primary-rw)",
            properties: { from: { type: "string", pattern: K8S_NAME.source }, to: { type: "string", pattern: K8S_NAME.source } },
            required: ["from", "to"],
            additionalProperties: false,
          },
        },
        required: ["fromCluster", "toCluster", "namespace", "name"],
        additionalProperties: false,
      },
      async execute(args) {
        const from = requireCluster({ cluster: args.fromCluster });
        const to = requireCluster({ cluster: args.toCluster });
        const namespace = requiredName(args.namespace, "namespace");
        const targetNs = args.toNamespace ? requiredName(args.toNamespace, "target namespace") : namespace;
        const name = requiredName(args.name, "secret name");
        const targetName = args.targetName ? requiredName(args.targetName, "target secret name") : name;
        if (from === to && targetNs === namespace && targetName === name) throw new ToolInputError("source and target are the same secret");
        const source = (await kube.publicRequest(from, `/api/v1/namespaces/${namespace}/secrets/${name}`)).body;
        if (!source || source.notFound || !source.data) throw new ToolInputError(`secret ${namespace}/${name} not found on ${from}`);
        let data = source.data;
        let rewritten = [];
        if (args.rewriteHost) {
          const from = String(args.rewriteHost.from);
          const toHost = String(args.rewriteHost.to);
          const token = new RegExp(`(^|[^A-Za-z0-9-])${from.replace(/[.]/g, "\\.")}(?=$|[^A-Za-z0-9-])`, "g");
          data = Object.fromEntries(
            Object.entries(source.data).map(([k, v]) => {
              const text = Buffer.from(String(v), "base64").toString("utf8");
              const next = text.replace(token, (m, pre) => `${pre}${toHost}`);
              if (next !== text) rewritten.push(k);
              return [k, Buffer.from(next, "utf8").toString("base64")];
            }),
          );
          if (!rewritten.length) throw new ToolInputError(`host "${from}" does not appear in ${namespace}/${name}`);
        }
        const existing = await kube.publicRequest(to, `/api/v1/namespaces/${targetNs}/secrets/${targetName}`);
        const manifest = {
          apiVersion: "v1",
          kind: "Secret",
          metadata: {
            name: targetName,
            namespace: targetNs,
            labels: { "app.kubernetes.io/managed-by": "griffin-copy-secret" },
            annotations: { "griffin/copied-from": `${from}/${namespace}/${name}`, "griffin/copied-at": new Date().toISOString() },
          },
          type: source.type || "Opaque",
          data,
        };
        if (rewritten.length) manifest.metadata.annotations["griffin/rewrite-host"] = `${args.rewriteHost.from}->${args.rewriteHost.to}`;
        let action;
        if (existing.notFound) {
          await kube.publicWrite(to, `/api/v1/namespaces/${targetNs}/secrets`, { method: "POST", body: manifest });
          action = "created";
        } else {
          if (!args.replace) throw new ToolInputError(`secret ${targetNs}/${targetName} already exists on ${to} (pass replace=true to overwrite)`);
          // Delete + recreate rather than PUT: a Secret's `type` is immutable, so overwriting an
          // empty/Opaque placeholder with a kubernetes.io/tls cert would be rejected by a PUT.
          await kube.publicWrite(to, `/api/v1/namespaces/${targetNs}/secrets/${targetName}`, { method: "DELETE", body: { kind: "DeleteOptions", apiVersion: "v1" } });
          await kube.publicWrite(to, `/api/v1/namespaces/${targetNs}/secrets`, { method: "POST", body: manifest });
          action = "replaced";
        }
        return { action, from: `${from}/${namespace}/${name}`, to: `${to}/${targetNs}/${targetName}`, type: manifest.type, keys: Object.keys(source.data), rewritten, source: "public-api" };
      },
    },

    cnpg_retry_bootstrap: {
      description:
        "Let CloudNativePG retry a failed bootstrap (initdb / pg_basebackup / recovery) of one Cluster by deleting its FAILED bootstrap Jobs (label cnpg.io/cluster=<name>). Never touches pods of running instances, PVCs or the Cluster itself. Use after fixing the cause (e.g. a missing replication secret).",
      inputSchema: {
        type: "object",
        properties: { cluster, namespace: k8sName("namespace"), name: k8sName("CNPG Cluster name") },
        required: ["cluster", "namespace", "name"],
        additionalProperties: false,
      },
      async execute(args) {
        const clusterName = requireCluster(args);
        const namespace = requiredName(args.namespace, "namespace");
        const name = requiredName(args.name, "CNPG Cluster name");
        const selector = encodeURIComponent(`cnpg.io/cluster=${name}`);
        const list = (await kube.publicRequest(clusterName, `/apis/batch/v1/namespaces/${namespace}/jobs?labelSelector=${selector}`)).body;
        const jobs = (list?.items || []).filter((j) => (j.status?.failed || 0) > 0 && !(j.status?.succeeded > 0) && !(j.status?.active > 0));
        const deleted = [];
        for (const job of jobs) {
          await kube.publicWrite(clusterName, `/apis/batch/v1/namespaces/${namespace}/jobs/${job.metadata.name}`, {
            method: "DELETE",
            body: { kind: "DeleteOptions", apiVersion: "v1", propagationPolicy: "Background" },
          });
          deleted.push(job.metadata.name);
        }
        return { cluster: clusterName, namespace, name, deletedJobs: deleted, note: deleted.length ? "operator will recreate the bootstrap job" : "no failed bootstrap job found", source: "public-api" };
      },
    },

    debug_exec: {
      description:
        "Run one shell command on a configured shell host (default: the first one — `sandbox` when it exists: a disposable container with no credentials and no kubeconfig, /root persists). Other hosts only when the question is about that host itself. Cluster work goes through kube_*, never kubectl here. Read-only diagnostics unless the owner approved a change.",
      inputSchema: {
        type: "object",
        properties: {
          host: { type: "string", enum: Object.keys(debugHosts) },
          command: { type: "string", minLength: 1, maxLength: 16000 },
          description: STEP_TITLE,
        },
        required: ["command"],
        additionalProperties: false,
      },
      async execute(args) {
        const name = args.host || Object.keys(debugHosts)[0];
        const target = debugHosts[name];
        if (!target) throw new ToolInputError(`unknown host (configured: ${Object.keys(debugHosts).join(", ") || "none"})`);
        const command = String(args.command || "").trim();
        // Multi-line scripts are the intended use (the prompt asks for one whole step per call); only
        // NUL and CR are rejected. Isolation + the guard classifier, not a newline ban, are the fence.
        if (!command) throw new ToolInputError("invalid command: empty");
        if (command.length > 16_000) throw new ToolInputError(`invalid command: ${command.length} chars, the limit is 16000 — write the script to /root in two calls or shorten it`);
        if (/[\0\r]/.test(command)) throw new ToolInputError("invalid command: contains NUL or CR (\\r) — use plain \\n line endings");
        const { stdout, stderr } = await sshRun(target, command, { timeoutMs: 120_000 });
        return { host: name, stdout, stderr, source: name === "sandbox" ? "sandbox" : `ssh ${target.host}` };
      },
    },
    ssh_exec: {
      description:
        "Run one shell command on ANY server over SSH with Griffin's own key (kept in the broker's vault; give that key to a read-only user on your servers). Host keys are trusted on first use and pinned. Cluster work still goes through kube_*.",
      inputSchema: {
        type: "object",
        properties: {
          host: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$", description: "hostname or IP, e.g. 203.0.113.57 or app.example.com; a name listed in the install's SSH_HOST_ALIASES (e.g. db-primary) works too" },
          command: { type: "string", minLength: 1, maxLength: 16000 },
          description: STEP_TITLE,
          port: { type: "integer", minimum: 1, maximum: 65535, description: "SSH port (default 22)" },
          user: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$", description: `login user (default ${sshUser})` },
        },
        required: ["host", "command"],
        additionalProperties: false,
      },
      async execute(args) {
        const host = String(args.host || "");
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/.test(host)) throw new ToolInputError("invalid host");
        const user = args.user ? String(args.user) : sshUser;
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(user)) throw new ToolInputError("invalid user");
        const resolved = resolveHostAlias(host);
        const port = Number(args.port) || resolved.port || 22;
        const command = String(args.command || "").trim();
        if (!command) throw new ToolInputError("invalid command: empty");
        if (command.length > 16_000) throw new ToolInputError(`invalid command: ${command.length} chars, the limit is 16000`);
        if (/[\0\r]/.test(command)) throw new ToolInputError("invalid command: contains NUL or CR (\\r) — use plain \\n line endings");
        const target = { host: resolved.host, port, user, ...(site.ssh?.keySlug ? { keySlug: site.ssh.keySlug } : {}), tofu: true };
        // 2026-10-28: colleague installs have no ssh__griffin. Their agents hit this, read it as
        // «no access to my own host», and a one-line curl (the host's egress IP) went to Nova and
        // waited on the owner. The sandbox is on that same host; say so instead of a bare «not set».
        const { stdout, stderr } = await sshRun(target, command, { timeoutMs: 120_000 }).catch((error) => {
          if (!/__[\w-]+ is not set/.test(error?.message || "")) throw error;
          throw new ToolInputError(
            "ssh_exec is not available on this install (its SSH key is not set; this is not a missing access to your own host). " +
            "Your sandbox (debug_exec, host sandbox) runs on this same server: network questions — its public egress IP (curl -s https://api.ipify.org), " +
            "whether it reaches a host or port — are answered there directly, no login needed. To work on the server as your own console user, " +
            "ssh from the sandbox with the user and password your own secret store holds for it (fed to ssh, never printed)."
          );
        });
        return { host, ...(resolved.host !== host ? { resolvedHost: resolved.host } : {}), user, port, stdout, stderr, source: `ssh ${user}@${resolved.host}:${port}` };
      },
    },
  };
  Object.defineProperty(tools, "metricsData", {
    enumerable: false,
    // scale converts to display units (e.g. 1/1073741824 for GiB) before the axis is chosen.
    value: async (args) => {
      const result = await metrics.query({ ...args, cluster: requireCluster(args) });
      const scale = Number.isFinite(Number(args.scale)) && Number(args.scale) !== 0 ? Number(args.scale) : 1;
      const series = result.series.map((item) => ({ ...item, points: item.points.map(([t, v]) => [t, v * scale]) }));
      const overall = stats(series.flatMap((item) => item.points.map(([, v]) => v)));
      return { ...result, series, scale, overall, domain: niceDomain(overall.min, overall.max) };
    },
  });
  // Router credentials come from the vault or the secret manager, per the site config.
  const mikrotikTools =
    mikrotik ||
    createMikrotikTools({
      vault,
      routers: site.routers || {},
      readSecret: async (args) => (await infisical.infisical_get.execute(args)).value,
    });
  // vCenter: the credential (url/user/password) is read from Infisical at site.vcenter.infisical.
  const vcenterTools =
    vcenter ||
    createVcenterTools({
      secretRef: site.vcenter?.infisical || null,
      readSecret: async (args) => (await infisical.infisical_get.execute(args)).value,
    });
  Object.assign(tools, mikrotikTools, s3, pg, grafana, infisical, gitlab, arvan, vcenterTools, net, nsin, alerts, repos);
  return keepConfigured(tools, { ...site, debugHosts });
}

// A tool nobody configured is worse than a missing one: the agent sees it, calls it, and gets an
// error it cannot fix. So each pack is published only when this site has what it needs. Override
// with "tools": { "<pack>": true|false } in the site config.
export const TOOL_PACKS = {
  kubernetes: { prefixes: ["kube_", "metrics_", "cnpg_"], needs: (site) => hasAny(site.clusters) },
  alerts: { prefixes: ["alerts_"], needs: (site) => hasAny(site.clusters) },
  grafana: { prefixes: ["grafana_"], needs: (site) => Object.values(site.clusters || {}).some((c) => c?.grafana) },
  postgres: { prefixes: ["pg_"], needs: (site) => hasAny(site.clusters) },
  s3: { prefixes: ["s3_"], needs: (site) => Boolean(site.s3?.endpoint) },
  gitlab: { prefixes: ["gitlab_"], needs: (site) => Boolean(site.gitlab?.url) },
  // clone/fetch/push for per-chat worktrees; same GitLab and token as the gitlab pack.
  repos: { prefixes: ["git_clone", "git_fetch", "git_push"], needs: (site) => Boolean(site.gitlab?.url) },
  mikrotik: { prefixes: ["mikrotik_"], needs: (site) => hasAny(site.routers) },
  shell: { prefixes: ["debug_exec"], needs: (site) => hasAny(site.debugHosts) },
  // SSH to any host with one key: broad, so opt in ("tools": { "ssh": true }, user/key in "ssh").
  ssh: { prefixes: ["ssh_exec"], needs: () => false },
  vcenter: { prefixes: ["vcenter_"], needs: (site) => Boolean(site.vcenter?.infisical) },
  // These need only a credential in the vault: registered always, and the app gives them to chats only
  // when the service is on and its credential is set (connections.mjs status, the extension card).
  infisical: { prefixes: ["infisical_"], needs: () => true },
  arvan: { prefixes: ["arvan_"], needs: () => true },
  nsin: { prefixes: ["nsin_"], needs: () => true },
  // No credentials at all — always available.
  net: { prefixes: ["dns_lookup", "http_check", "tls_check"], needs: () => true },
};

const hasAny = (obj) => Boolean(obj && Object.keys(obj).length);

export function enabledPacks(site = {}) {
  const wanted = site.tools && typeof site.tools === "object" ? site.tools : {};
  const out = {};
  for (const [name, pack] of Object.entries(TOOL_PACKS)) {
    out[name] = wanted[name] === undefined ? pack.needs(site) : Boolean(wanted[name]);
  }
  return out;
}

function keepConfigured(tools, site) {
  const packs = enabledPacks(site);
  const off = Object.entries(packs)
    .filter(([, on]) => !on)
    .flatMap(([name]) => TOOL_PACKS[name].prefixes);
  const kept = {};
  for (const [name, tool] of Object.entries(tools)) {
    if (!off.some((prefix) => name.startsWith(prefix))) kept[name] = tool;
  }
  // metricsData is not an agent tool; carry it across the filter.
  const raw = Object.getOwnPropertyDescriptor(tools, "metricsData");
  if (raw) Object.defineProperty(kept, "metricsData", raw);
  return kept;
}

// Grafana urls and alert-capable clusters are both derived from the cluster entries.
function grafanasOf(site) {
  const out = {};
  for (const [name, config] of Object.entries(site.clusters || {})) if (config?.grafana) out[name] = { url: config.grafana };
  return out;
}

function alertClustersOf(site) {
  return Object.entries(site.clusters || {}).filter(([, config]) => config?.alerts !== false).map(([name]) => name);
}

// A namespace-bound credential (e.g. a teammate's install) cannot read cluster-wide: without a
// namespace, a cluster-scope refusal reruns in the one namespace it may read, and says so. With a
// namespace (or no such home) the refusal stands, worded by kube.withFallback.
async function inHomeIfForbidden(kube, cluster, namespace, run) {
  try {
    return await run(namespace);
  } catch (error) {
    if (namespace || !error?.forbidden || !error.homeNamespace) throw error;
    const result = await run(error.homeNamespace);
    return { ...result, note: `cluster-wide reads are forbidden for this credential; showing its namespace "${error.homeNamespace}"` };
  }
}

const KUBE_CREATE_DENY = /^(Namespace|Node|PersistentVolume|ClusterRole|ClusterRoleBinding|Role|RoleBinding|ServiceAccount|CustomResourceDefinition|MutatingWebhookConfiguration|ValidatingWebhookConfiguration|ValidatingAdmissionPolicy|ValidatingAdmissionPolicyBinding|StorageClass|PriorityClass|APIService|CertificateSigningRequest)$/;

// kube_delete's kinds: exactly what RBAC platform.griffin may delete (platform-gitops platform-rbac,
// 2026-10-29). Data (PVC), credentials (Secret), Namespaces, RBAC and custom resources never.
const KUBE_DELETE_KINDS = {
  CronJob: { group: "batch", version: "v1" },
  Job: { group: "batch", version: "v1" },
  Pod: { group: "", version: "v1" },
  ConfigMap: { group: "", version: "v1" },
  Service: { group: "", version: "v1" },
  Deployment: { group: "apps", version: "v1" },
  StatefulSet: { group: "apps", version: "v1" },
  HTTPRoute: { group: "gateway.networking.k8s.io", version: "v1" },
};

// The platform's own namespaces: control plane, GitOps, identity and credentials (Authentik akadmin,
// Infisical admin, GitLab root, admin SA tokens — the same planes griffin.yaml keeps Secrets out of),
// operators and shared gateways. Nothing is deleted there from a tool; that is an MR or the owner.
const PROTECTED_NAMESPACES = new Set([
  "kube-system", "kube-public", "kube-node-lease", "default",
  "argocd", "platform-rbac", "platform-kube-access", "authentik", "infisical",
  "gitlab", "gitlab-runner", "cert-manager", "kyverno", "gateway", "monitoring",
]);
export function protectedNamespace(namespace) {
  const ns = String(namespace || "").toLowerCase();
  return PROTECTED_NAMESPACES.has(ns) || ns.endsWith("-system");
}

// The Argo Application that manages an object: its tracking-id annotation
// (`<app>:<group>/<Kind>:<ns>/<name>`, `<appNs>_<app>` for apps outside argocd), else the
// app.kubernetes.io/instance label. -> null (not Argo's) | { name, found, prune, selfHeal, inGit }.
// inGit: the app's status still lists the object as desired (true), lists it only to prune or not
// at all (false), or it cannot be told (null: no resource list, the app unreadable, or a
// tracking-id naming an app that is gone) — kube_delete refuses null as well as true.
async function argoAppOf(kube, cluster, target, meta) {
  const tracking = String(meta?.annotations?.["argocd.argoproj.io/tracking-id"] || "");
  const ref = tracking.includes(":") ? tracking.split(":")[0] : String(meta?.labels?.["app.kubernetes.io/instance"] || "");
  if (!ref) return null;
  const [appNs, appName] = ref.includes("_") ? ref.split("_", 2) : ["argocd", ref];
  if (!K8S_NAME.test(appNs) || !K8S_NAME.test(appName)) return null;
  let app;
  try {
    app = await kube.publicRequest(cluster, `/apis/argoproj.io/v1alpha1/namespaces/${appNs}/applications/${appName}`);
  } catch (error) {
    return { name: appName, found: false, inGit: null, error: String(error?.message || error).slice(0, 200) };
  }
  // A bare instance label naming no app is a helm release, not Argo's; a tracking-id is Argo's own.
  if (app.notFound) return tracking ? { name: appName, found: false, inGit: null } : null;
  const automated = app.body?.spec?.syncPolicy?.automated || null;
  const resources = app.body?.status?.resources;
  const entry = Array.isArray(resources)
    ? resources.find((r) => r.kind === target.kind && r.name === target.name && (r.namespace || "") === target.namespace && (r.group || "") === target.group)
    : undefined;
  return {
    name: appName,
    found: true,
    automated: Boolean(automated),
    prune: Boolean(automated?.prune),
    selfHeal: Boolean(automated?.selfHeal),
    inGit: Array.isArray(resources) ? Boolean(entry && !entry.requiresPruning) : null,
  };
}

// Kind → its REST plural (lowercase; -y → -ies, -s → -es); the irregular ones listed.
export function kindPlural(kind) {
  const k = String(kind).toLowerCase();
  const irregular = { endpoints: "endpoints", ingress: "ingresses", networkpolicy: "networkpolicies" };
  if (irregular[k]) return irregular[k];
  if (/[^aeiou]y$/.test(k)) return `${k.slice(0, -1)}ies`;
  if (/(s|x|ch|sh)$/.test(k)) return `${k}es`;
  return `${k}s`;
}

function optionalName(value, label) {
  if (value === undefined || value === null || value === "") return "";
  if (!K8S_NAME.test(String(value)) || String(value).length > 253) throw new ToolInputError(`invalid ${label}`);
  return String(value);
}

function requiredName(value, label) {
  const name = optionalName(value, label);
  if (!name) throw new ToolInputError(`${label} required`);
  return name;
}

function countPods(pods) {
  const byPhase = {};
  const byNamespace = {};
  for (const pod of pods) {
    const phase = String(pod.status?.phase || "Unknown");
    byPhase[phase] = (byPhase[phase] || 0) + 1;
    const ns = pod.metadata?.namespace;
    if (ns) byNamespace[ns] = (byNamespace[ns] || 0) + 1;
  }
  return { total: pods.length, by_phase: byPhase, by_namespace: byNamespace };
}

function summarizePod(pod) {
  const statuses = pod.status?.containerStatuses || [];
  const waiting = statuses.map((s) => s.state?.waiting?.reason).filter(Boolean);
  return {
    name: pod.metadata?.name || "",
    namespace: pod.metadata?.namespace || "",
    phase: pod.status?.phase || "",
    reason: waiting[0] || pod.status?.reason || null,
    node: pod.spec?.nodeName || "",
    ready: `${statuses.filter((s) => s.ready).length}/${statuses.length}`,
    restarts: statuses.reduce((sum, s) => sum + Number(s.restartCount || 0), 0),
    created_at: pod.metadata?.creationTimestamp || "",
  };
}

// Cluster-wide view lists only pods that need attention, so the answer stays small.
function unhealthyPods(pods) {
  return pods
    .map(summarizePod)
    .filter((pod) => {
      const [ready, total] = pod.ready.split("/");
      const notReady = pod.phase === "Running" && ready !== total;
      return !["Running", "Succeeded"].includes(pod.phase) || Boolean(pod.reason) || notReady;
    })
    .slice(0, 100);
}

function summarizeCnpg(item) {
  return {
    name: item.metadata?.name || "",
    instances: item.status?.instances ?? null,
    ready_instances: item.status?.readyInstances ?? null,
    phase: item.status?.phase || "",
    current_primary: item.status?.currentPrimary || "",
  };
}

function eventTime(event) {
  return String(event.lastTimestamp || event.eventTime || event.metadata?.creationTimestamp || "");
}

function condition(item, type) {
  return (item.status?.conditions || []).find((c) => c.type === type)?.status || null;
}

export function summarize(kind, item) {
  const meta = { name: item.metadata?.name || "", ...(item.metadata?.namespace ? { namespace: item.metadata.namespace } : {}) };
  const s = item.status || {};
  const spec = item.spec || {};
  switch (kind) {
    case "pods":
      return summarizePod(item);
    case "nodes":
      return {
        ...meta,
        ready: condition(item, "Ready"),
        pressure: ["MemoryPressure", "DiskPressure", "PIDPressure"].filter((type) => condition(item, type) === "True"),
        unschedulable: Boolean(spec.unschedulable),
        roles: Object.keys(item.metadata?.labels || {}).filter((l) => l.startsWith("node-role.kubernetes.io/")).map((l) => l.split("/")[1]),
        kubelet: s.nodeInfo?.kubeletVersion || null,
        capacity: s.capacity ? { cpu: s.capacity.cpu, memory: s.capacity.memory, pods: s.capacity.pods } : null,
        allocatable: s.allocatable ? { cpu: s.allocatable.cpu, memory: s.allocatable.memory } : null,
      };
    case "events":
      return {
        type: item.type,
        reason: item.reason,
        object: `${item.involvedObject?.kind || ""}/${item.involvedObject?.name || ""}`,
        namespace: item.metadata?.namespace,
        message: String(item.message || "").slice(0, 500),
        count: item.count ?? null,
        last: eventTime(item),
      };
    case "persistentvolumeclaims":
      return { ...meta, phase: s.phase, capacity: s.capacity?.storage || null, requested: spec.resources?.requests?.storage || null, storageClass: spec.storageClassName || null, volume: spec.volumeName || null };
    case "persistentvolumes":
      return { ...meta, phase: s.phase, capacity: spec.capacity?.storage || null, claim: spec.claimRef ? `${spec.claimRef.namespace}/${spec.claimRef.name}` : null, storageClass: spec.storageClassName || null, reclaim: spec.persistentVolumeReclaimPolicy };
    case "services":
      return { ...meta, type: spec.type, clusterIP: spec.clusterIP, ports: (spec.ports || []).map((p) => `${p.port}/${p.protocol}`), externalIPs: (s.loadBalancer?.ingress || []).map((i) => i.ip || i.hostname) };
    case "deployments":
    case "statefulsets":
      return { ...meta, replicas: spec.replicas ?? null, ready: s.readyReplicas ?? 0, updated: s.updatedReplicas ?? 0, images: (spec.template?.spec?.containers || []).map((c) => c.image), envSources: envSources(spec.template?.spec?.containers || []) };
    case "daemonsets":
      return { ...meta, desired: s.desiredNumberScheduled, ready: s.numberReady, unavailable: s.numberUnavailable ?? 0 };
    case "jobs":
      return { ...meta, active: s.active ?? 0, succeeded: s.succeeded ?? 0, failed: s.failed ?? 0, completed: s.completionTime || null };
    case "cronjobs":
      return { ...meta, schedule: spec.schedule, suspend: Boolean(spec.suspend), lastSchedule: s.lastScheduleTime || null, lastSuccess: s.lastSuccessfulTime || null };
    case "ingresses":
      return { ...meta, hosts: (spec.rules || []).map((r) => r.host).filter(Boolean), className: spec.ingressClassName || null };
    case "clusters.postgresql.cnpg.io":
      return summarizeCnpg(item);
    case "backups.postgresql.cnpg.io":
      return { ...meta, cluster: spec.cluster?.name || null, method: spec.method || s.method || null, phase: s.phase || null, started: s.startedAt || null, stopped: s.stoppedAt || null, error: s.error || null, backupId: s.backupId || null };
    case "scheduledbackups.postgresql.cnpg.io":
      return { ...meta, cluster: spec.cluster?.name || null, schedule: spec.schedule, suspend: Boolean(spec.suspend), lastSchedule: s.lastScheduleTime || null, nextSchedule: s.nextScheduleTime || null };
    case "mariadbs.k8s.mariadb.com": {
      const ready = (s.conditions || []).find((c) => c.type === "Ready");
      return { ...meta, replicas: spec.replicas ?? 1, ready: ready?.status || null, message: ready?.message || null, currentPrimary: s.currentPrimary || null };
    }
    case "applications.argoproj.io":
      return { ...meta, destination: spec.destination?.namespace || null, sync: s.sync?.status || null, revision: (s.sync?.revision || "").slice(0, 8) || null, health: s.health?.status || null, operation: s.operationState?.phase || null, conditions: (s.conditions || []).map((c) => `${c.type}: ${String(c.message || "").slice(0, 160)}`), outOfSync: (s.resources || []).filter((r) => r.status === "OutOfSync").slice(0, 8).map((r) => `${r.kind}/${r.name}`) };
    default:
      return meta;
  }
}

// Where each container's env comes from — names only, never values. Without this a sub-agent once
// never found that a token lived in a second secret and hunted for 20 minutes.
function envSources(containers) {
  const secrets = new Set();
  const configMaps = new Set();
  const keyRefs = [];
  for (const c of containers) {
    for (const from of c.envFrom || []) {
      if (from.secretRef?.name) secrets.add(from.secretRef.name);
      if (from.configMapRef?.name) configMaps.add(from.configMapRef.name);
    }
    for (const e of c.env || []) {
      const ref = e.valueFrom?.secretKeyRef || e.valueFrom?.configMapKeyRef;
      if (ref?.name) keyRefs.push(`${e.name} <- ${e.valueFrom.secretKeyRef ? "secret" : "configmap"} ${ref.name}/${ref.key}`);
    }
  }
  return { secrets: [...secrets], configMaps: [...configMaps], keyRefs };
}

export function parseDf(text) {
  const lines = [];
  // df (busybox too) wraps a long filesystem name onto its own line; join it with the next.
  for (const line of String(text || "").trim().split("\n").slice(1)) {
    const previous = lines.at(-1);
    if (previous !== undefined && previous.trim().split(/\s+/).length === 1) lines[lines.length - 1] = `${previous} ${line.trim()}`;
    else lines.push(line);
  }
  return lines.map((line) => {
    const [filesystem, size, used, available, usePercent, ...mount] = line.trim().split(/\s+/);
    return { filesystem, size, used, available, usePercent, mount: mount.join(" ") };
  }).filter((row) => row.mount);
}
