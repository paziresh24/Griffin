// Values typed into the engine forms (components/form.jsx): a context window as «1M» or «400k», a URL
// with the schemes a field allows. Plain JS so node tests can import it.

// The sizes offered first in a context-window field; anything else can be typed.
export const CONTEXT_PRESETS = [128_000, 200_000, 256_000, 400_000, 1_000_000, 2_000_000];

const AUTO = new Set(["", "auto", "خودکار"]); // i18n-ignore (what a person may type for «the engine's own»)

// Persian/Arabic-Indic digits and separators to Latin, keeping the decimal point.
const latin = (text) =>
  String(text ?? "")
    .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)) // i18n-ignore (Persian digits)
    .replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)) // i18n-ignore (Arabic-Indic digits)
    .replace(/[٫]/g, ".") // i18n-ignore (Persian decimal separator)
    .replace(/[,٬_\s]/g, ""); // i18n-ignore (thousands separators)

/**
 * A context window as typed: null = automatic (empty, «auto», «خودکار», or the auto option's label),
 * a whole number of tokens for «128000», «400k», «1.5M», «۲M»; NaN for anything else (zero, negative, words).
 */
export function parseTokenSize(text) {
  const raw = String(text ?? "").trim();
  const low = raw.toLowerCase();
  if (AUTO.has(low) || low.startsWith("auto") || raw.startsWith("خودکار")) return null; // i18n-ignore (the auto option, either language)
  const m = /^(\d+(?:\.\d+)?)([km])?$/i.exec(latin(raw));
  if (!m) return NaN;
  const n = Number(m[1]) * (m[2] ? (m[2].toLowerCase() === "m" ? 1e6 : 1e3) : 1);
  return n >= 1 ? Math.round(n) : NaN;
}

/** Tokens as people say them: 1000000 → «1M», 128000 → «128K», 1500000 → «1.5M»; an uneven count stays a number. */
export function formatTokenSize(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "";
  if (v % 100_000 === 0 && v >= 1e6) return `${v / 1e6}M`;
  if (v % 1000 === 0) return `${v / 1000}K`;
  return String(Math.round(v));
}

/** Roughly, for a hint: 1048576 → «1M», 262144 → «262K». */
export function approxTokenSize(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "";
  if (v >= 1e6) return `${Math.round(v / 1e5) / 10}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(Math.round(v));
}

// What an account's own proxy may be (the server refuses anything else: index.mjs PATCH /api/providers).
export const PROXY_SCHEMES = ["http", "https", "socks5", "socks5h"];

/** A URL a field accepts: empty is fine (optional), else one of `schemes` and a host. */
export function validUrl(text, schemes = ["http", "https"]) {
  const raw = String(text ?? "").trim();
  if (!raw) return true;
  try {
    const u = new URL(raw);
    return schemes.includes(u.protocol.replace(/:$/, "")) && Boolean(u.hostname);
  } catch {
    return false;
  }
}

/** An IANA time zone the browser (and the server, which checks the same way) knows; empty is fine. */
export function validTimeZone(text) {
  const tz = String(text ?? "").trim();
  if (!tz) return true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
