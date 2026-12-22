// The icon a custom engine's site declares for itself: what the web shows in place of the vendor
// marks (EngineLogo) for an endpoint that has none. The page's own <link rel="icon"> is read first,
// then the usual places; /favicon.ico alone left three of the owner's engines blank (2026-12-05:
// api.subq.ai answers 401 to every path, hyperapi keeps its icon at /favicon-32.png, xingchi answers
// its app shell to /favicon.ico). Only public hosts are asked (fetchPublic): a LAN endpoint gets none.
import { fetchPublic } from "./media.mjs";

export const MAX_ICON_BYTES = 256 * 1024;
const PAGE_BYTES = 128 * 1024;
const GUESSES = ["/favicon.ico", "/favicon.svg", "/favicon-32x32.png", "/favicon-32.png", "/favicon.png", "/apple-touch-icon.png", "/icon-192.png", "/logo.svg"];

/** href of the first icon a page declares (rel icon, shortcut icon or apple-touch-icon). */
export function declaredIcon(html) {
  for (const [tag] of String(html || "").matchAll(/<link\b[^>]*>/gi)) {
    const rel = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const words = String(rel?.[1] ?? rel?.[2] ?? "").toLowerCase().split(/\s+/);
    if (!words.some((w) => w === "icon" || w === "apple-touch-icon")) continue;
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const value = String(href?.[1] ?? href?.[2] ?? "").trim();
    if (value && !/^data:/i.test(value)) return value;
  }
  return null;
}

/** The origins to ask: the endpoint's own, then its site's (llm.example.com, api.example.com → example.com). */
export function iconOrigins(baseUrl) {
  let url;
  try {
    url = new URL(String(baseUrl || ""));
  } catch {
    return [];
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return [];
  const labels = url.hostname.split(".");
  const ip = /^\d+(\.\d+){3}$/.test(url.hostname) || url.hostname.includes(":");
  const sites = [];
  if (!ip && labels[0] === "api" && labels.length >= 3) sites.push(labels.slice(1).join("."));
  // ponytail: the last two labels as the registrable domain; a public-suffix list if a co.uk-style host needs it.
  if (!ip && labels.length >= 3) sites.push(labels.slice(-2).join("."));
  return [...new Set([url.origin, ...sites.map((host) => `${url.protocol}//${host}`)])];
}

export function createEngineIcon({ store, fetchImpl = fetch, lookup, timeoutMs = 5000, budgetMs = 12_000, now = () => Date.now(), ttlMs = 6 * 3600_000, missTtlMs = 10 * 60_000 } = {}) {
  const cache = new Map(); // origins joined → { at, hit (undefined while asking), pending }
  const discard = (response) => response?.body?.cancel?.().catch?.(() => {});
  const get = async (url, init, deadline) => {
    const left = deadline - now();
    if (left <= 0) return null;
    try {
      return (await fetchPublic(url, { fetchImpl, lookup, init, timeoutMs: Math.min(timeoutMs, left) })).response;
    } catch {
      return null;
    }
  };
  const image = async (url, deadline) => {
    const response = await get(url, { headers: { accept: "image/*" } }, deadline);
    if (!response) return null;
    const type = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!response.ok || !type.startsWith("image/") || Number(response.headers.get("content-length") || 0) > MAX_ICON_BYTES) {
      await discard(response);
      return null;
    }
    try {
      const data = new Uint8Array(await response.arrayBuffer());
      return data.length <= MAX_ICON_BYTES ? { data, type } : null;
    } catch {
      return null;
    }
  };
  const page = async (origin, deadline) => {
    const response = await get(`${origin}/`, { headers: { accept: "text/html" } }, deadline);
    if (!response) return "";
    if (!response.ok || Number(response.headers.get("content-length") || 0) > PAGE_BYTES) {
      await discard(response);
      return "";
    }
    try {
      return (await response.text()).slice(0, PAGE_BYTES);
    } catch {
      return "";
    }
  };
  async function find(baseUrl) {
    const deadline = now() + budgetMs;
    for (const origin of iconOrigins(baseUrl)) {
      const href = declaredIcon(await page(origin, deadline));
      let target = null;
      try {
        target = href ? new URL(href, `${origin}/`) : null;
      } catch {
        target = null;
      }
      if (target && /^https?:$/.test(target.protocol)) {
        const hit = await image(target.href, deadline);
        if (hit) return hit;
      }
      const found = await Promise.all(GUESSES.map((path) => image(`${origin}${path}`, deadline)));
      const hit = found.find(Boolean);
      if (hit) return hit;
    }
    return null;
  }
  return {
    /** Drops the remembered icon (or miss) of an endpoint's site: the next of() asks again. */
    forget(baseUrl) {
      const key = iconOrigins(baseUrl).join(" ");
      cache.delete(key);
      store?.deleteKv?.(`engine-icon:${key}`);
    },
    async of(baseUrl) {
      const key = iconOrigins(baseUrl).join(" ");
      if (!key) return null;
      const cached = cache.get(key);
      if (cached && (cached.hit === undefined || now() - cached.at < (cached.hit ? ttlMs : missTtlMs))) return cached.pending;
      const storeKey = `engine-icon:${key}`;
      const saved = store?.getKv(storeKey);
      const hit = saved ? { data: Buffer.from(saved.data, "base64"), type: saved.type } : undefined;
      const entry = { at: now(), hit, pending: null };
      entry.pending = hit ? Promise.resolve(hit) : find(baseUrl).catch(() => null).then((found) => {
        entry.at = now();
        entry.hit = found;
        if (found) store?.setKv(storeKey, { data: Buffer.from(found.data).toString("base64"), type: found.type });
        return found;
      });
      cache.set(key, entry);
      return entry.pending;
    },
  };
}
