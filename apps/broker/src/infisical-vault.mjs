// Resolves missing broker vault secrets from the user's own Infisical project when
// `infisical__universal-auth` is stored in the broker's local secret store (and no OpenBao is mounted).
// Values stay inside the broker process and are cached in memory for ttlMs; listResolved() returns only
// matched vault slug names and their Infisical key names, never values.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const INFISICAL_ALIASES = {
  "gitlab__token": ["gitlab__token", "GITLAB_TOKEN", "GITLAB_PAT", "GITLAB_PRIVATE_TOKEN"],
  "gitlab__write-token": ["gitlab__write-token", "GITLAB_WRITE_TOKEN"],
  "kube__token": ["kube__token", "KUBE_TOKEN", "KUBE_TOKEN"],
  "ssh__griffin": ["ssh__griffin", "SSH_GRIFFIN_KEY", "GRIFFIN_SSH_KEY"],
  "arvan__api-key": ["arvan__api-key", "ARVAN_API_KEY", "ARVAN_TOKEN"],
  "nsin__api-key": ["nsin__api-key", "NSIN_API_KEY", "NSIN_TOKEN"],
};

function candidatesFor(slug) {
  const known = INFISICAL_ALIASES[slug] || [];
  const upper = slug.toUpperCase().replace(/__/g, "_").replace(/-/g, "_");
  return [...new Set([slug, ...known, upper])];
}

export function createInfisicalVault({ local, ttlMs = 5 * 60_000, fetchImpl = fetch } = {}) {
  let token = null; // { value, expires, host, clientId }
  let snapshot = null; // { at, clientId, projectId, projectName, byLower: Map<string, { key, value }>, error }
  let inflight = null;

  function readConfig() {
    const raw = local?.get("infisical__universal-auth");
    if (!raw) return null;
    try {
      const cfg = JSON.parse(raw);
      if (!cfg?.clientId || !cfg?.clientSecret) return { invalid: "infisical__universal-auth needs clientId and clientSecret" };
      return {
        host: String(cfg.host || "https://app.infisical.com").replace(/\/$/, ""),
        clientId: String(cfg.clientId),
        clientSecret: String(cfg.clientSecret),
        projectId: cfg.projectId ? String(cfg.projectId).trim() : "",
        environment: String(cfg.environment || "prod").trim() || "prod",
        secretPath: String(cfg.secretPath || "/").trim() || "/",
      };
    } catch {
      return { invalid: "infisical__universal-auth is not valid JSON" };
    }
  }

  async function login(cfg) {
    if (token && token.host === cfg.host && token.clientId === cfg.clientId && Date.now() < token.expires) {
      return token.value;
    }
    const response = await fetchImpl(`${cfg.host}/api/v1/auth/universal-auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ clientId: cfg.clientId, clientSecret: cfg.clientSecret }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.accessToken) {
      throw new Error(`Infisical login failed http_${response.status}${body.message ? `: ${body.message}` : ""}`);
    }
    token = {
      value: body.accessToken,
      host: cfg.host,
      clientId: cfg.clientId,
      expires: Date.now() + Math.max(60, (body.expiresIn || 3600) - 60) * 1000,
    };
    return token.value;
  }

  async function getJson(cfg, apiPath, query) {
    const url = new URL(`${cfg.host}${apiPath}`);
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${await login(cfg)}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    const body = text ? JSON.parse(text) : {};
    if (!response.ok) {
      throw new Error(`Infisical ${apiPath} http_${response.status}${body.message ? `: ${body.message}` : ""}`);
    }
    return body;
  }

  async function resolveWorkspace(cfg) {
    if (cfg.projectId && UUID.test(cfg.projectId)) return { id: cfg.projectId, name: null };
    const body = await getJson(cfg, "/api/v1/workspace");
    const list = body.workspaces || [];
    if (cfg.projectId) {
      const needle = cfg.projectId.toLowerCase();
      const found = list.find((w) => String(w.name || "").toLowerCase() === needle || String(w.id || w._id || "").toLowerCase() === needle);
      if (!found) throw new Error(`Infisical project "${cfg.projectId}" not found`);
      return { id: found.id || found._id, name: found.name || null };
    }
    if (list.length === 1) return { id: list[0].id || list[0]._id, name: list[0].name || null };
    if (list.length === 0) throw new Error("Infisical identity has access to no projects");
    throw new Error("multiple Infisical projects visible; set projectId in infisical__universal-auth");
  }

  async function load(cfg) {
    if (snapshot && snapshot.clientId === cfg.clientId && Date.now() - snapshot.at < ttlMs) return snapshot;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const ws = await resolveWorkspace(cfg);
        const body = await getJson(cfg, "/api/v3/secrets/raw", {
          workspaceId: ws.id,
          environment: cfg.environment,
          secretPath: cfg.secretPath,
        });
        const byLower = new Map();
        for (const s of body.secrets || []) {
          if (typeof s?.secretKey === "string" && typeof s?.secretValue === "string" && s.secretValue) {
            byLower.set(s.secretKey.toLowerCase(), { key: s.secretKey, value: s.secretValue });
          }
        }
        snapshot = { at: Date.now(), clientId: cfg.clientId, projectId: ws.id, projectName: ws.name, byLower, error: null };
        return snapshot;
      } catch (error) {
        // Cache failures briefly (30s) so a broken Infisical doesn't stall every tool call.
        snapshot = { at: Date.now() - Math.max(0, ttlMs - 30_000), clientId: cfg.clientId, projectId: cfg.projectId || null, projectName: null, byLower: new Map(), error: error.message };
        return snapshot;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  function matchFrom(byLower, slug) {
    for (const cand of candidatesFor(slug)) {
      const hit = byLower.get(cand.toLowerCase());
      if (hit) return hit;
    }
    return null;
  }

  return {
    configured: () => Boolean(local?.get("infisical__universal-auth")),

    clear() {
      token = null;
      snapshot = null;
    },

    async get(slug) {
      if (slug === "infisical__universal-auth") return null;
      const cfg = readConfig();
      if (!cfg || cfg.invalid) return null;
      const snap = await load(cfg);
      if (snap.error) return null;
      return matchFrom(snap.byLower, slug)?.value ?? null;
    },

    async listResolved(skipNames = new Set()) {
      const cfg = readConfig();
      if (!cfg) return { configured: false, connected: false, projectId: null, projectName: null, items: [], error: null };
      if (cfg.invalid) return { configured: true, connected: false, projectId: null, projectName: null, items: [], error: cfg.invalid };
      const snap = await load(cfg);
      if (snap.error) {
        return { configured: true, connected: false, projectId: snap.projectId, projectName: snap.projectName, items: [], error: snap.error };
      }
      const items = [];
      const seen = new Set(skipNames);
      for (const slug of Object.keys(INFISICAL_ALIASES)) {
        if (seen.has(slug)) continue;
        const hit = matchFrom(snap.byLower, slug);
        if (hit) {
          seen.add(slug);
          items.push({ name: slug, source: "infisical", infisicalKey: hit.key });
        }
      }
      // Also surface exact `service__item` keys stored directly in Infisical.
      for (const { key } of snap.byLower.values()) {
        if (/^[a-z0-9_-]+__[a-z0-9_-]+$/.test(key) && !seen.has(key) && key !== "infisical__universal-auth") {
          seen.add(key);
          items.push({ name: key, source: "infisical", infisicalKey: key });
        }
      }
      return {
        configured: true,
        connected: true,
        projectId: snap.projectId,
        projectName: snap.projectName,
        items,
        error: null,
      };
    },
  };
}
