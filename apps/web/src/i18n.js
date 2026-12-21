// UI language. The Persian string is the key: code reads the same as before, and English comes
// from src/i18n/en/*.json (one file per module, merged at build time). A missing entry falls back
// to the Persian text, so a forgotten translation shows up as Persian, never as a blank.

const STORAGE_KEY = "griffin.lang";

// The server reads the same pick from a cookie (apps/server/src/i18n.mjs), so what it says — errors,
// health, setup checks — comes in the page's language. No pick: no cookie, and both follow the
// install's default.
function writeCookie(value) {
  try {
    document.cookie = value ? `griffin.lang=${value}; path=/; max-age=31536000; samesite=lax` : "griffin.lang=; path=/; max-age=0; samesite=lax";
  } catch {
    // no cookies (a sandboxed frame): the server falls back to the install default
  }
}

function initialLang() {
  if (typeof document === "undefined") return "fa"; // node tests: Persian keys, no Vite glob
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "fa" || saved === "en") {
      writeCookie(saved);
      return saved;
    }
  } catch {
    // storage unavailable: fall through to the install's language
  }
  writeCookie("");
  // The server writes the install's language (decided at first setup) on <html lang>.
  const served = document.documentElement.lang;
  if (served === "fa" || served === "en") return served;
  const langs = typeof navigator !== "undefined" ? navigator.languages || [navigator.language] : [];
  return langs.some((l) => String(l).toLowerCase().startsWith("fa")) ? "fa" : "en";
}

export const lang = initialLang();
export const isRtl = lang === "fa";
export const locale = lang === "fa" ? "fa-IR" : "en-US";

// English only for those who chose it: its ~570 KB of strings were in every visitor's main bundle.
// The await holds every module that imports this one, so a translation used at import time (a
// module-level t()) is already there.
const EN = lang === "en" ? (await import("./i18n-en.js")).default : {};

/** Translate a Persian UI string. `{name}` placeholders are filled from `vars`. One Persian word with two
 *  English meanings («روشن»: On / Light) takes `vars.ctx`: its entry is keyed "روشن|theme". */
export function t(fa, vars) {
  let text = (lang === "en" && EN[vars?.ctx ? `${fa}|${vars.ctx}` : fa]) || fa;
  if (vars) text = text.replace(/\{(\w+)\}/g, (match, key) => (key in vars ? String(vars[key]) : match));
  return text;
}

/** A usage window's name as the server stores it («۵ ساعته», «۲ هفته», «هفتگی Opus»): Persian there because
 *  accounting parses it, so it is translated here. */
export function tWindow(label) {
  const text = String(label ?? "");
  const m = /^([\d۰-۹]+) (ساعته|هفته|روزه)$/.exec(text); // i18n-ignore (the server's window names)
  if (lang !== "en" || !m) return t(text);
  const n = Number(m[1].replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))); // i18n-ignore (digits)
  return m[2] === "ساعته" ? `${n}-hour` : m[2] === "هفته" ? `${n}-week` : `${n}-day`; // i18n-ignore (the server's window names)
}

/** What was typed into a number field, in either digit set («۱۵۰۰۰۰۰», «١٥٠», «1,500»), as Latin digits only. */
export function latinDigits(text) {
  return String(text ?? "")
    .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)) // i18n-ignore (Persian digits)
    .replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)) // i18n-ignore (Arabic-Indic digits)
    .replace(/\D/g, "");
}

/** A number in the UI language's digits. */
export function num(value, options) {
  return Number(value).toLocaleString(locale, options);
}

/** A badge's count (the bell, a section, the inbox): nothing for zero, the UI's digits, capped «۹+». Every
 *  badge goes through here, so none shows Latin digits on the Persian page (test/badge-digits). */
export function badgeText(count, max = 9) {
  const n = Number(count) || 0;
  if (n < 1) return "";
  return n > max ? `${num(max)}+` : num(n);
}

export function setLang(next) {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // storage unavailable: the choice lasts for this page only
  }
  writeCookie(next);
  window.location.reload();
}

export function applyDocumentLang() {
  document.documentElement.lang = lang;
  document.documentElement.dir = isRtl ? "rtl" : "ltr";
  document.title = lang === "fa" ? "گریفین" : "Griffin";
}
