// i18n-ignore-file: word lists that parse replies
// What an owner's typed reply means for an approval: "yes", "no" or "other", in Persian and English.
// One reader for every place free text turns into consent (guard.mjs consentOf/isYes/isOwnerOrder,
// asks.mjs ownerSaidYes, the settings tools' delete confirmations). Each used to carry its own
// Persian word list, so an English owner's «yes», «go ahead» or «sure» matched nothing — and «nope»,
// «don't», «not now» read as a yes on the card that takes anything-not-a-no.
//
// yes:   a short clear consent at the start («بله»، «اوکی بزن»، "yes", "go ahead", "lgtm", 👍), also
//        with a short tail that does not hold it back ("yes, but only for mohr", «باشه ولی جدا بساز»).
// no:    a refusal or a hold anywhere ("no", "not yet", "don't", "wait", «نه»، «نکن»، «فعلاً نه»، «صبر کن»).
// other: a question ("yes?", "should I approve?", «بله؟»), confusion («نفهمیدم»), quoted text, or a
//        message that merely contains a yes-word somewhere.
// ponytail: word lists, not a language model — a phrasing outside them reads as "other", which no
// strict caller takes as a yes.

const LETTERS = { "ي": "ی", "ى": "ی", "ئ": "ی", "ك": "ک", "ة": "ه", "ۀ": "ه", "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ؤ": "و", "ہ": "ه", "ھ": "ه" };

/** Lowercase, one spelling per Persian/Arabic letter, ASCII digits, ZWNJ as a space, emoji as words. */
export function normalizeConsent(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "") // harakat, tanwin («فعلاً»), tatweel
    .replace(/[يىئكةۀأإآٱؤہھ]/g, (c) => LETTERS[c])
    .replace(/[۰-۹٠-٩]/g, (d) => String(d.charCodeAt(0) % 16))
    .replace(/[\uFE0F\u{1F3FB}-\u{1F3FF}]/gu, "") // variation selector, skin tones
    .replace(/👍|👌|✅|✔|☑|🆗|💯/gu, " yes ")
    .replace(/👎|❌|✖|🚫|⛔|🛑|✋/gu, " no ")
    .replace(/[\u200B-\u200F\u00A0]/g, " ")
    .replace(/[’‘`´]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Phrases are written as people type them and normalized like the text; a space in a phrase also
// matches none (ZWNJ or not: «می‌کنم», «میکنم», «می کنم»).
const phrases = (list) => list.map((p) => normalizeConsent(p).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s*")).join("|");
const START = (list) => new RegExp(`^(?:${phrases(list)})(?![\\p{L}\\p{N}])`, "u");
const ONLY = (list) => new RegExp(`^(?:${phrases(list)})$`, "u");
const ANYWHERE = (list) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${phrases(list)})(?![\\p{L}\\p{N}])`, "u");

// A clear consent that may start a longer answer.
const YES_START = START([
  "yes", "yeah", "yea", "yep", "yup", "ya", "sure", "ok", "okay", "okey", "okie", "alright", "all right", "of course",
  "certainly", "absolutely", "definitely", "go ahead", "go for it", "do it", "just do it", "please do", "proceed",
  "approve", "approved", "i approve", "confirm", "confirmed", "i confirm", "lgtm", "sounds good", "looks good",
  "fine by me", "ship it", "merge it", "granted", "permission granted", "affirmative", "no problem", "no worries",
  "not a problem", "why not",
  "بله", "بلی", "آره", "آری", "اوهوم", "باشه", "اوکی", "اوکیه", "اوک", "حله", "حتما", "حتمن", "تأیید", "تأییده",
  "تأیید می‌کنم", "تأیید شد", "موافقم", "موافق", "درسته", "بزن", "بزن بره", "برو", "برو جلو", "بفرما", "انجام بده",
  "انجامش بده", "انجام بشه", "انجام شود", "بکن", "بکنش", "بده", "بدش", "بساز", "بسازش", "ادامه بده", "ادامه",
  "اجازه", "اجازه هست", "اجازه داری", "مجاز", "مجازه", "مرج کن", "مرجش کن", "اعمال کن", "اجرا کن", "شروع کن",
  "شروع", "ردیفه", "خوبه", "عالیه", "مشکلی نداره", "مشکل نداره", "اشکال نداره", "اشکالی نداره", "عیبی نداره",
  "مشکلی نیست",
]);
// Too short or loose to lead a sentence; a yes only as the whole answer. «1»: the first option of a
// yes/no card typed as its number.
const YES_ONLY = ONLY(["y", "k", "kk", "go", "fine", "right", "correct", "true", "good", "great", "perfect", "cool", "1"]);
// Openers that carry no meaning of their own: «please do it», «آقا بزن».
const FILLER = /^(?:(?:please|pls|plz|well|oh|ah|so|then|لطفا|خب|اقا|داداش|عزیزم)[\s,،.!]*)+/u;
// «no problem», «مشکلی نداره» say yes with a negative word; they are cut before looking for a no.
const POSITIVE_IDIOM = ANYWHERE(["no problem", "no worries", "not a problem", "no doubt", "why not", "مشکلی نداره", "مشکل نداره", "اشکال نداره", "اشکالی نداره", "عیبی نداره", "مشکلی نیست"]);

// A hold or a refusal at the start: «stop the pod» after a yes is an order, «stop» first is not.
const NO_START_WORDS = START([
  "no", "n", "nope", "nah", "nay", "negative", "stop", "hold", "never", "not",
  "نه", "خیر", "نرو", "نکن", "نزن", "انصراف", "لغو", "کنسل", "صبر", "فعلا", "فعلن", "بعدا", "بعدن", "وایسا", "وایستا",
  "هنوز نه", "الان نه", "منتظر", "رد",
]);
// «نمی‌دونم», «نمیشه», «نمی‌خوام»: a reply that opens on a negative verb.
const NO_START = new RegExp(`${NO_START_WORDS.source}|^نمی`, "u");
// …and anywhere: «باشه ولی فعلاً نه», «yes but not on prod», «مرج نکن», «متوقف شو».
const NO_ANYWHERE = new RegExp(
  [
    ANYWHERE([
      "no", "nope", "nah", "not", "never", "cannot", "cancel", "abort", "deny", "denied", "reject", "rejected", "decline",
      "declined", "nevermind", "never mind", "later", "hold on", "hold off", "hold up", "hang on", "rather not",
      "let me think", "let me check", "let me see", "one sec", "one second", "one minute", "one moment", "not sure",
      "نه", "نکن", "نزن", "نشه", "نمی‌شه", "نمی‌خوام", "نمی‌خواهم", "بی‌خیال", "لازم نیست", "رد شود", "رد کن",
      "نخواستم", "بس کن", "ولش کن", "کافیه", "لغو", "کنسل", "صبر کن", "دست نگه", "فعلا نه", "بعدا", "بعدن", "هنوز نه",
      "الان نه", "نباید", "نده", "نساز", "نرو", "مطمئن نیستم", "بذار فکر کنم", "بزار فکر کنم", "بذار ببینم", "بزار ببینم",
    ]).source,
    String.raw`\bwait\b(?!\s*for\b)`,
    String.raw`\b(?:do|does|did|is|are|was|were|wo|ca|can|could|would|should|have|has|had|must|need|ai)n'?t\b`,
    // Negative verb forms («نکنید», «نزنی», «نداری») and «توقف/متوقف» with the owner's typo «متوفقف».
    String.raw`(?<!\p{L})(?:نکن|نزن|ندار|نشد|نکرد|نسازی|نسازید|ندهید|ندید)\p{L}*`,
    "توقف|متوقف|متوفقف",
  ].join("|"),
  "u",
);

const QUESTION_START = START([
  "why", "what", "how", "when", "where", "which", "who", "whom", "whose", "should", "shall", "is it", "are you",
  "are we", "do you", "did you", "does it", "have you", "has it",
  "چرا", "چی", "چه", "کجا", "کی", "کدوم", "کدام", "آیا", "مگه", "چطور", "چطوری",
]);
// «I don't understand» is a question, not a «don't».
const CONFUSED = new RegExp(
  [
    ANYWHERE(["what do you mean", "what does that mean", "i don't understand", "i dont understand", "i don't get it", "i dont get it", "huh", "what for",
      "یعنی چی", "یعنی چه", "چه نیازی", "برای چی", "چی میگی", "متوجه نشدم", "متوجه نمیشم"]).source,
    "نفهم|نمی\\s*فهم|چرا ",
  ].join("|"),
  "u",
);

// Quoted text is someone else's words: a «> …» line, or a span in «»/""/“”.
function unquote(text) {
  return String(text ?? "")
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .replace(/«[^»]*»|"[^"]*"|“[^”]*”|„[^“”]*[“”]/g, " ");
}

/**
 * Read an owner's typed reply. kind: "yes" | "no" | "other"; question: it asks something back
 * (or says it does not understand); text: what is left once quotes are cut ("" = nothing of his own).
 */
export function readConsent(raw) {
  const body = unquote(raw).trim();
  const n = normalizeConsent(body);
  if (!/[\p{L}\p{N}]/u.test(n)) return { kind: "other", question: false, text: "" };
  const plain = n.replace(POSITIVE_IDIOM, " ").replace(/\s+/g, " ").trim();
  const confused = CONFUSED.test(n);
  const question = confused || /[?؟]/.test(n) || QUESTION_START.test(plain);
  if (confused) return { kind: "other", question, text: body };
  if (plain && (NO_START.test(plain) || NO_ANYWHERE.test(plain))) return { kind: "no", question, text: body };
  if (question) return { kind: "other", question, text: body };
  for (const t of [n, n.replace(FILLER, "")].map((x) => x.replace(/[.!،,…\s]+$/u, ""))) {
    if (YES_ONLY.test(t) || (YES_START.test(t) && t.split(" ").length <= 12)) return { kind: "yes", question, text: body };
  }
  return { kind: "other", question, text: body };
}

/** "yes" | "no" | "other" — see readConsent. */
export const consentText = (text) => readConsent(text).kind;
