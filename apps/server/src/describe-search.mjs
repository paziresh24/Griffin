// «جستجوی توصیفی» (Ghane 2026-12-12): the person describes a chat in words — «همان چتی که دربارهٔ
// QuestDB بود و آیدا پیام داده بود» — and a cheap model picks it out of the list. The model sees only a
// digest of each chat (title, when, the opening of its first message), never whole conversations, so a
// search costs a few thousand tokens on the lightest model (helper-engine.mjs «title»).

export const DIGEST_CHATS = 250; // newest chats offered to the model
export const DIGEST_LINE = 110; // characters of a chat's first message
export const MAX_PICKS = 8;

const oneLine = (text, max) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const day = (value) => {
  const s = String(value || "");
  const t = Date.parse(/^\d{4}-\d\d-\d\d \d/.test(s) ? `${s.replace(" ", "T")}Z` : s);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "";
};

/** One chat as a numbered line: «12 | 2026-12-11 | title | first message». Numbers, not ids: shorter and unforgeable. */
export function digestLines(chats) {
  return chats.map((c, i) => `${i + 1} | ${day(c.updated_at || c.updatedAt)} | ${oneLine(c.title, 80) || "—"} | ${oneLine(c.first, DIGEST_LINE)}`);
}

export function buildPrompt(description, chats) {
  return [
    "You find one of the user's chats from a description. Below is a numbered list of chats: number | date | title | start of the first message.",
    `Pick up to ${MAX_PICKS} chats that best match the description, best first. Answer ONLY with a JSON array like [{"n": 12, "why": "<five to ten words in Persian>"}] and nothing else. If none fit, answer [].`,
    "",
    `Description: ${oneLine(description, 300)}`,
    "",
    ...digestLines(chats),
  ].join("\n");
}

/** The model's answer as [{ id, reason }] — only numbers that exist, each chat once, at most MAX_PICKS. */
export function parseAnswer(text, chats) {
  const raw = String(text ?? "");
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let list;
  try {
    list = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const n = Number(item?.n);
    const chat = Number.isInteger(n) ? chats[n - 1] : null;
    if (!chat || seen.has(chat.id)) continue;
    seen.add(chat.id);
    out.push({ id: chat.id, reason: oneLine(item?.why, 120) });
    if (out.length >= MAX_PICKS) break;
  }
  return out;
}

const fold = (text) => String(text ?? "").toLowerCase().replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[\u200c\u064b-\u0652]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * When the model cannot answer (every engine busy or refused, or an answer with no usable pick): the chats
 * sharing the most words with the description, so the button still gives something. [{ id, reason }]
 */
export function wordFallback(description, chats) {
  const words = [...new Set(fold(description).split(" ").filter((w) => [...w].length >= 2))];
  if (!words.length) return [];
  const scored = chats.map((c, i) => {
    const hay = ` ${fold(`${c.title} ${c.first}`)} `;
    const hit = words.filter((w) => hay.includes(w));
    return { id: c.id, i, score: hit.length, hit };
  }).filter((r) => r.score > 0);
  return scored
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, MAX_PICKS)
    .map((r) => ({ id: r.id, reason: `کلمه‌های مشترک: ${r.hit.slice(0, 4).join("، ")}` }));
}
