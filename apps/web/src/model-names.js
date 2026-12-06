// A model's row in the model menu (Controls.jsx ModelPicker). The Karsara skin writes the version
// Claude Code's own menu shows («Opus 5.5», the server's `label`); Griffin's skin keeps `name`.
export const modelName = (m, karsara) => (karsara && m?.label) || m?.name || m?.id || "";

// The menu's search: what the row shows and the id — under the Karsara skin the version label too, so
// «5.5» finds «Sonnet 5.5»; Griffin's skin searches as before.
export const modelMatches = (m, needle, karsara = false) => !needle || `${m?.name || ""} ${karsara ? m?.label || "" : ""} ${m?.id || ""}`.toLowerCase().includes(needle);

// A model's name as a person says it (owner 2026-12-03: «اسم مدل‌ها رو آدمیزادی بنویس و نه کدشون رو»):
// the server's version label or display name when it has one, else the id made readable —
// «glm-5.4» → «GLM 5.4», «claude-sonnet-5-5» → «Claude Sonnet 5.5», «kimi-k3.1-pro» → «Kimi K3.1 Pro».
// Under Antigravity the Gemini 4 codenames go bare: «Gemini 4 Neon» → «Neon».
const BRAND = { glm: "GLM", gpt: "GPT", deepseek: "DeepSeek", subq: "SubQ", qwen: "Qwen", kimi: "Kimi", gemini: "Gemini", claude: "Claude", llama: "Llama", oss: "OSS", ai: "AI", syn: "Synthetic", vl: "VL", mimo: "MiMo", minimax: "MiniMax" };
const PLAIN_WORDS = new Set(["flash", "pro", "lite", "ultra", "nano", "mini", "max", "turbo", "plus"]);
export function humanize(id) {
  const raw = String(id || "").replace(/^hf:/, "").split("/").pop();
  const parts = raw.split(/[-_:\s]+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const prev = out.at(-1);
    // «5-5» is a version, «5.5»; a lone digit after a number joins it.
    if (/^\d$/.test(p) && prev && /^\d+$/.test(prev)) { out[out.length - 1] = `${prev}.${p}`; continue; }
    const low = p.toLowerCase();
    out.push(BRAND[low] || (/^[a-z]\d/.test(low) ? low.toUpperCase() : /^\d/.test(p) ? p : p[0].toUpperCase() + p.slice(1)));
  }
  return out.join(" ") || String(id || "");
}
export function humanModelName(m, family = "") {
  const given = m?.label || m?.name || "";
  // A name that is only the id again (lower case, no space) is no name.
  const named = given && given !== m?.id && /\s|[A-Z]/.test(given) ? given : humanize(m?.id || given);
  if (family === "antigravity") {
    const bare = named.match(/^Gemini\s+\d+(?:\.\d+)?\s+([A-Za-z]+)$/);
    if (bare && !PLAIN_WORDS.has(bare[1].toLowerCase())) return bare[1];
  }
  return named;
}
