// The share menu's one-line row states (components/Share.jsx, TeamShare.jsx), pure so tests read them.
// undefined: still reading; null: the row is not offered here; else { text, on }.
import { num, t } from "./i18n.js";

/** «تیم» (people null: still reading): not on a chat that is not one's own (shares null), nor on an install with nobody but the owner. */
export function teamLine(shares, people, nameOf = (id) => id, accessOf = (a) => a) {
  if (shares === undefined || (shares && !people)) return undefined;
  if (!shares || !(people.some((p) => p.id !== "owner") || shares.length)) return null;
  if (shares.length === 1) return { text: t("با {name}، {access}", { name: nameOf(shares[0].grantee), access: accessOf(shares[0].access) }), on: true };
  if (shares.length) return { text: t("با {n} نفر یا گروه", { n: num(shares.length) }), on: true };
  return { text: t("با کسی به اشتراک گذاشته نشده") };
}

/** «تلگرام»: only with the PRIVATE_SHARE switch on, or shares left from when it was on. */
export function telegramLine(shares, canInvite, telegram) {
  if (shares === undefined) return undefined;
  if (!canInvite && !shares.length) return null;
  if (shares.length) return { text: t("{n} نفر · فقط می‌خوانند و یادداشت می‌گذارند", { n: num(shares.length) }), on: true };
  return { text: telegram ? t("خصوصی با یک نفر، از تلگرام شما") : t("تلگرام شما هنوز وصل نیست") };
}
