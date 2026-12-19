// Live model scores from Artificial Analysis (owner 2026-12-12: the tiers must not be a static list).
// GET /api/v2/language/models/free (x-api-key; the legacy /api/v2/data/* endpoints are gone since
// 2026-11-04) -> the Intelligence Index per model. The table lives in kv `model-scores` so a restart
// keeps it; without a key or a reading, model-tier.mjs falls back to its name patterns.
export const SCORES_URL = "https://artificialanalysis.ai/api/v2/language/models/free";
export const SCORES_KEY = "model-scores";
export const SCORES_TTL_MS = 24 * 60 * 60_000;

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

// The API's rows -> [{ slug, name, creator, score, released }], rows without an index dropped.
export function parseScores(body) {
  const rows = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  const out = [];
  for (const r of rows) {
    const score = num(r?.evaluations?.artificial_analysis_intelligence_index) ?? num(r?.intelligence_index);
    if (score === null || !r?.slug) continue;
    out.push({ slug: String(r.slug).toLowerCase(), name: String(r.name || r.slug), creator: String(r.model_creator?.name || r.model_creator?.slug || ""), score, released: String(r.release_date || r.released || "") });
  }
  return out;
}

// Every page (the free tier is 200 models per page, ?page=N, pagination.has_more).
export async function fetchScores({ key, fetchImpl = globalThis.fetch, url = SCORES_URL, timeoutMs = 20_000, maxPages = 10 }) {
  if (!key) throw new Error("no Artificial Analysis key");
  const rows = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await fetchImpl(`${url}?page=${page}`, { headers: { "x-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Artificial Analysis answered ${res.status}`);
    const body = await res.json();
    rows.push(...parseScores(body));
    if (!body?.pagination?.has_more) break;
  }
  if (!rows.length) throw new Error("Artificial Analysis returned no scored models");
  return rows;
}

// The same table from another Griffin's public API (GET /api/public/model-scores): the installs without their own key
// read the owner's install, so one Artificial Analysis key serves every Griffin and no key is ever copied.
export const SHARED_SCORES_URL = "https://iris.p24cloud.ir/api/public/model-scores";
export async function fetchSharedScores({ url = SHARED_SCORES_URL, fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`shared model scores answered ${res.status}`);
  const body = await res.json();
  const rows = (Array.isArray(body?.rows) ? body.rows : [])
    .filter((r) => r && typeof r.slug === "string" && typeof r.score === "number" && Number.isFinite(r.score))
    .slice(0, 5000)
    .map((r) => ({ slug: r.slug.toLowerCase(), name: String(r.name || r.slug), creator: String(r.creator || ""), score: r.score, released: String(r.released || "") }));
  if (!rows.length) throw new Error("shared model scores had no rows");
  return rows;
}

// One refresh step: reads the kv table, refetches when older than the TTL (or forced). Returns the
// rows now in use ([] when there never was a reading). A failed fetch keeps the old table.
export async function refreshScores({ store, key, sharedUrl = null, now = Date.now(), force = false, fetchImpl, onError = () => {} }) {
  const kept = store.getKv(SCORES_KEY);
  if (!force && kept?.at && now - kept.at < SCORES_TTL_MS && kept.rows?.length) return kept.rows;
  if (!key && !sharedUrl) return kept?.rows || [];
  try {
    const rows = key ? await fetchScores({ key, fetchImpl }) : await fetchSharedScores({ url: sharedUrl, fetchImpl });
    store.setKv(SCORES_KEY, { at: now, rows, from: key ? "artificial-analysis" : "shared" });
    return rows;
  } catch (error) {
    onError(error);
    return kept?.rows || [];
  }
}
