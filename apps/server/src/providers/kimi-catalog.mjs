import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const MANAGED = "managed:kimi-code";
const BASE = /^https:\/\/api\.kimi\.(?:com|ai)\/coding\/v1\/?$/;
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,100}$/i;
const managedSection = /^\s*\[\s*providers\s*\.\s*["']managed:kimi-code["']\s*\][^\S\n]*$/m;

function configBase(text) {
  const match = managedSection.exec(text);
  const section = match && text.slice(match.index + match[0].length).split(/^\s*\[/m, 1)[0];
  if (!section) return null;
  const base = /^\s*base_url\s*=\s*["']([^"']+)["']/m.exec(section)?.[1];
  return base !== undefined && BASE.test(base) ? base.replace(/\/$/, "") : null;
}

function catalogRows(data) {
  const rows = new Map();
  for (const model of Array.isArray(data) ? data.slice(0, 500) : []) {
    if (typeof model?.id !== "string" || !MODEL_ID.test(model.id)) continue;
    const contextWindow = model.limit?.context;
    if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) continue;
    const reasoning = model.reasoning || {};
    const availableEfforts = reasoning.effort?.valid ?? reasoning.effort?.valid_efforts;
    const preferredEffort = reasoning.effort?.default ?? reasoning.effort?.default_effort;
    const efforts = reasoning.effort?.support !== false && Array.isArray(availableEfforts)
      ? availableEfforts.filter((x) => typeof x === "string" && /^[a-z][a-z_-]{0,24}$/.test(x)) : [];
    const capabilities = [
      ...(reasoning.type === "only" ? ["thinking", "always_thinking"] : reasoning.type === "both" ? ["thinking"] : []),
      ...(model.modalities?.input?.includes?.("image") ? ["image_in"] : []),
      ...(model.modalities?.input?.includes?.("video") ? ["video_in"] : []),
      ...(model.supports_tool_use !== false ? ["tool_use"] : []),
      ...(model.tools?.dynamic_load === true ? ["dynamically_loaded_tools"] : []),
    ];
    rows.set(model.id, {
      id: `kimi-code/${model.id}`, model: model.id, contextWindow, capabilities, efforts,
      name: typeof model.display_name === "string" ? model.display_name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120) || model.id : model.id,
      ...(efforts.includes(preferredEffort) ? { defaultEffort: preferredEffort } : {}),
    });
  }
  return [...rows.values()];
}

const quote = (v) => JSON.stringify(v);
function appendMissing(text, rows) {
  const titles = new Set([...text.matchAll(/^\s*\[\s*models\s*\.\s*["']([^"'\n]+)["']\s*\]/gm)].map((m) => m[1]));
  const blocks = rows.filter((m) => !titles.has(m.id)).map((m) => [
    `[models.${quote(m.id)}]`,
    `provider = ${quote(MANAGED)}`,
    `model = ${quote(m.model)}`,
    `max_context_size = ${m.contextWindow}`,
    `display_name = ${quote(m.name)}`,
    `capabilities = ${quote(m.capabilities)}`,
    ...(m.efforts.length ? [`support_efforts = ${quote(m.efforts)}`] : []),
    ...(m.defaultEffort ? [`default_effort = ${quote(m.defaultEffort)}`] : []),
  ].join("\n"));
  return blocks.length ? `${text.trimEnd()}\n\n${blocks.join("\n\n")}\n` : text;
}

async function applyCatalog(file, base, models) {
  const previous = await fs.readFile(file, "utf8");
  if (configBase(previous) !== base) return false;
  const next = appendMissing(previous, models);
  if (next === previous) return true;
  const temp = `${file}.griffin-${randomUUID()}`;
  try {
    await fs.writeFile(temp, next, { flag: "wx", mode: 0o600 });
    // The CLI can save its configuration at any moment. Don't overwrite a newer copy.
    if (await fs.readFile(file, "utf8") !== previous) return false;
    await fs.rename(temp, file);
    return true;
  } finally {
    await fs.rm(temp, { force: true });
  }
}

/** Read one managed Kimi plan catalog; share it only across logins on the same managed endpoint. */
export async function refreshKimiCatalog(accounts, { fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const candidates = (await Promise.all(accounts.map(async ({ id, home }) => {
    const dir = path.join(home, ".kimi-code");
    try {
      const file = path.join(dir, "config.toml");
      const base = configBase(await fs.readFile(file, "utf8"));
      const auth = JSON.parse(await fs.readFile(path.join(dir, "credentials", "kimi-code.json"), "utf8"));
      return base && auth.access_token ? { id, file, base, auth } : null;
    } catch {
      return null;
    }
  }))).filter(Boolean);
  const desired = candidates.find(({ id }) => id === accounts[0]?.id)?.base;
  const source = candidates.find(({ base, auth }) => base === desired && Number(auth.expires_at) * 1000 > now + 30_000);
  if (!source) throw new Error("No current managed Kimi grant. Run Kimi again or sign in.");
  const response = await fetchImpl(`${source.base}/models`, {
    headers: { Authorization: `Bearer ${source.auth.access_token}`, Accept: "application/json" },
    redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Kimi model catalog HTTP ${response.status}`);
  const models = catalogRows((await response.json()).data);
  if (!models.length) throw new Error("Kimi returned no usable models");
  const synced = [];
  for (const { id, base, file } of candidates) {
    if (base === source.base && await applyCatalog(file, base, models).catch(() => false)) synced.push(id);
  }
  return { synced, models: models.map(({ id, name, contextWindow, efforts, defaultEffort }) => ({ id, name, contextWindow, efforts, defaultEffort })) };
}
