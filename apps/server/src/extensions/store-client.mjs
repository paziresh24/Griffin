// This install's side of the extension store (apps/store, docs/plugins.md). The store address is the
// STORE_URL setting; the install signs up once and keeps its key in the secret store ("store/install-key"),
// never in the browser. The store admin's token, when this install's owner is that admin, is
// "store/admin-token". Nothing from the store runs: an install from it is extensions.install at the
// commit the admin approved.

const KEY = "store/install-key";
const ADMIN = "store/admin-token";

export function createStoreClient({ url, secrets, extensions, installName = () => "Griffin", fetchImpl = fetch }) {
  const base = () => String(url() || "").trim().replace(/\/+$/, "");
  const fail = (message, status = 400) => Object.assign(new Error(message), { status });

  async function request(path, { method = "GET", body, token } = {}) {
    if (!base()) throw fail("no store is set (STORE_URL)", 503);
    const res = await fetchImpl(`${base()}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(method === "POST" && path === "/api/submissions" ? 180_000 : 20_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw fail(data.error || `store answered ${res.status}`, res.status === 404 ? 404 : res.status >= 500 ? 502 : res.status);
    return data;
  }

  // Signs up on first use; a key the store no longer knows is dropped and made again.
  async function key() {
    const kept = secrets.get(KEY);
    if (kept) return kept;
    const { token } = await request("/api/installs", { method: "POST", body: { name: String(installName() || "Griffin").slice(0, 80) } });
    secrets.set(KEY, token, { note: "extension store install key" });
    return token;
  }
  const asInstall = async (path, options = {}) => {
    try {
      return await request(path, { ...options, token: await key() });
    } catch (error) {
      if (error.status !== 401) throw error;
      secrets.delete(KEY); // the store forgot this install (a new store, a reset): sign up again, once
      return request(path, { ...options, token: await key() });
    }
  };
  const asAdmin = async (path, options = {}) => {
    const token = secrets.get(ADMIN);
    if (!token) throw fail("this install holds no store admin token", 403);
    return request(path, { ...options, token });
  };
  const q = (link) => (link ? `?link=${encodeURIComponent(link)}` : "");

  return {
    status: () => ({ url: base() || null, connected: Boolean(base() && secrets.has?.(KEY)), admin: Boolean(secrets.has?.(ADMIN)) }),
    setAdminToken(token) {
      if (token) secrets.set(ADMIN, String(token).trim(), { note: "extension store admin token" });
      else secrets.delete(ADMIN);
    },
    catalog: (query = "") => asInstall(`/api/catalog${query ? `?q=${encodeURIComponent(query)}` : ""}`),
    get: (id, link = "") => asInstall(`/api/extensions/${encodeURIComponent(id)}${q(link)}`),
    byLink: (token) => asInstall(`/api/link/${encodeURIComponent(token)}`),
    mine: () => asInstall("/api/mine"),
    submit: ({ url: repo, sha, subdir = "", visibility = "private" }) => asInstall("/api/submissions", { method: "POST", body: { url: repo, sha, subdir, visibility } }),
    /** Install (or update to) the latest approved version: the commit the store admin approved. */
    async install(id, link = "") {
      const src = await asInstall(`/api/extensions/${encodeURIComponent(id)}/install${q(link)}`, { method: "POST" });
      return extensions.install({ url: src.url, sha: src.sha, subdir: src.subdir, replace: true, origin: { store: base(), id: src.id, version: src.version } });
    },
    queue: () => asAdmin("/api/admin/queue"),
    review: (versionId, decision, reason = "") => asAdmin(`/api/admin/versions/${encodeURIComponent(versionId)}`, { method: "POST", body: { decision, reason } }),
  };
}
