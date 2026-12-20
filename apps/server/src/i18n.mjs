// The server's words in the reader's language. Persian is the source text (the key, as in the web's
// i18n.js); English comes from src/i18n/en/*.json, one file per area. A missing entry falls back to the
// Persian, never to a blank.
//
// Whose language: a request's (the web's «griffin.lang» cookie, set when someone picks a language),
// else the install's default (LANGUAGE, decided at first setup: decideInstallLanguage below). Code that
// answers a request just calls tr(); the request's language rides along in AsyncLocalStorage, so no
// signature had to change. Work outside a request (a Telegram reply, a background job) runs in the
// install default, or in a recipient's language with withLang().
//
// Not for: prompts sent to a model, and patterns that parse what people type — those stay as they are.

import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { genv } from "./env.mjs";

export const LANGS = ["fa", "en"];
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "i18n", "en");

function loadEn() {
  let files = [];
  try {
    files = fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return {};
  }
  return Object.assign({}, ...files.map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"))));
}
const EN = loadEn();

const current = new AsyncLocalStorage();
const valid = (lang) => (LANGS.includes(lang) ? lang : null);

/** The install's default language: LANGUAGE (config or GRIFFIN_LANGUAGE), else Persian as before. */
export function installLang() {
  return valid(genv("LANGUAGE", "")) || "fa";
}

/** The language of the work being done now: the request's or recipient's, else the install's. */
export function currentLang() {
  return current.getStore() || installLang();
}

/** Run fn in a language (a recipient's chat, a request). Unknown values mean the install default. */
export function withLang(lang, fn) {
  return current.run(valid(lang) || installLang(), fn);
}

/**
 * Translate a Persian text. `{name}` placeholders are filled from `vars`; a word with two English
 * meanings takes `vars.ctx` (its entry is "<fa>|<ctx>"), as in the web.
 */
export function tr(fa, vars, lang = currentLang()) {
  let text = (lang === "en" && EN[vars?.ctx ? `${fa}|${vars.ctx}` : fa]) || fa;
  if (vars) text = text.replace(/\{(\w+)\}/g, (match, key) => (key in vars ? String(vars[key]) : match));
  return text;
}

/** A number in the current language's digits (Persian digits in Persian). */
export function num(value, options, lang = currentLang()) {
  return Number(value).toLocaleString(lang === "fa" ? "fa-IR" : "en-US", options);
}

/** «fa» or «en» from an Accept-Language header (or Telegram's language_code); null when neither is asked for. */
export function preferredLang(header) {
  const tags = String(header || "")
    .split(",")
    .map((part, i) => {
      const [tag, ...params] = part.trim().toLowerCase().split(";");
      const q = Number(params.find((p) => p.trim().startsWith("q="))?.split("=")[1] ?? 1);
      return { lang: tag.split("-")[0], q: Number.isFinite(q) ? q : 0, i };
    })
    .filter((x) => x.lang && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  return tags.map((x) => valid(x.lang)).find(Boolean) || null;
}

const COOKIE = /(?:^|;\s*)griffin\.lang=(fa|en)\b/;
/** A web request's language: the person's own pick (cookie), else the install's. */
export function requestLang(c) {
  return COOKIE.exec(c.req.header("cookie") || "")?.[1] || installLang();
}

/** Hono middleware: everything a request does runs in its language. */
export function langMiddleware(c, next) {
  return current.run(requestLang(c), next);
}

const IRAN_TZ = /^(Asia\/Tehran|Iran)$/i;
/** The install's time zone: GRIFFIN_TZ (the owner's clock), TZ, else what the system says. */
export function serverTimeZone(env = process.env) {
  return env.GRIFFIN_TZ || env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || "";
}

/**
 * The install default, decided once at first setup and saved (LANGUAGE): a server on Tehran time is
 * Persian; otherwise the first browser that opens the page says (its Accept-Language), and English
 * when it asks for neither. An install that was set up before this existed stays Persian, as it was.
 * Nothing is looked up outside the box. Returns the language it saved, or null when it is still open.
 */
export function decideInstallLanguage({ config, setupDone = false, acceptLanguage = null, tz = serverTimeZone() }) {
  if (valid(genv("LANGUAGE", ""))) return null;
  let lang = null;
  if (IRAN_TZ.test(tz) || setupDone) lang = "fa";
  else if (acceptLanguage !== null) lang = preferredLang(acceptLanguage) || "en";
  if (lang) config.set({ LANGUAGE: lang });
  return lang;
}
