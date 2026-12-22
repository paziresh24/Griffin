import { useEffect, useState } from "react";
import { ArrowLeftRight, ChevronDown, Eye, GitFork, Loader2, Users, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { askConfirm } from "../dialog.jsx";
import { t } from "../i18n.js";
import { teamLine } from "../share-lines.js";
import { Help } from "./SettingsParts.jsx";

const ACCESS = { read: () => t("فقط خواندن"), continue: () => t("خواندن و ادامه در گفتگوی خودش") };

// A person's initials on a tint of their own (the hue follows the name, styles.css .g-team-avatar).
// Here, not in TeamAdmin.jsx, because a chat's share panel is on the first load and the team page is not.
const hueOf = (name = "") => [...name].reduce((h, ch) => (h * 31 + ch.codePointAt(0)) % 360, 7);
const initialsOf = (name = "") => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (/[\u0600-\u06FF]/.test(words[0]?.[0] || "")) return words[0][0]; // Persian letters join: one reads cleaner
  return ((words[0]?.[0] || "?") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
};
export function Avatar({ name, size = "size-10", text = "text-sm", dim = false, live = false }) {
  return (
    <span className={`relative inline-flex shrink-0 ${size}`}>
      <span aria-hidden style={{ "--h": hueOf(name) }} className={`g-team-avatar flex size-full items-center justify-center rounded-full font-semibold ${text} ${dim ? "opacity-45 grayscale" : ""}`}>
        {initialsOf(name)}
      </span>
      {live ? <span className="absolute -bottom-0.5 -end-0.5 size-3 rounded-full border-2 border-card bg-ok" title={t("در حال کار")} /> : null}
    </span>
  );
}

// Sharing one chat with people of this install (server team.mjs), and handing it over. Shown only on
// a chat of one's own: the server answers 404 for anyone else's, and then nothing shows.
export function TeamSharePanel({ chatId, onState = null }) {
  const [shares, setShares] = useState(undefined);
  const [people, setPeople] = useState(null); // null: still reading
  const [grantee, setGrantee] = useState("*");
  const [access, setAccess] = useState("read");
  const [to, setTo] = useState("");
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    api(`/api/team/chats/${chatId}/shares`).then((d) => alive && setShares(d.shares || []), () => alive && setShares(null));
    api("/api/team/people").then((d) => alive && setPeople(d.people || []), () => alive && setPeople([]));
    return () => {
      alive = false;
    };
  }, [chatId]);
  const nameOf = (id) => (id === "*" ? t("همهٔ تیم") : id === "owner" ? t("مالک نصب") : people?.find((p) => p.id === id)?.displayName || id);
  const others = (people || []).filter((p) => p.id !== "owner");
  // The row in the share menu (Share.jsx): hidden on a chat not one's own (404) and on an install with
  // nobody but the owner (owner 2026-12-22: «تیم (در صورتی که یوزری به غیر از یوزر اصلی وجود داره)»).
  const line = teamLine(shares, people, nameOf, (a) => ACCESS[a]?.() || "");
  const lineKey = line === undefined ? undefined : JSON.stringify(line);
  useEffect(() => {
    if (lineKey !== undefined) onState?.(JSON.parse(lineKey));
  }, [lineKey, onState]);
  if (!line) return null;
  const act = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };
  const share = () => act(async () => setShares((await api(`/api/team/chats/${chatId}/shares`, { method: "POST", body: { grantee, access } })).shares));
  const unshare = (id) => act(async () => setShares((await api(`/api/team/chats/${chatId}/shares/${encodeURIComponent(id)}`, { method: "DELETE" })).shares));
  const transfer = () => act(async () => {
    if (!to || !(await askConfirm(t("این گفتگو به «{name}» منتقل شود؟ دیگر در فهرست شما نیست و فایل‌هایش همان‌جا می‌ماند.", { name: nameOf(to) })))) return;
    await api(`/api/team/chats/${chatId}/transfer`, { method: "POST", body: { to } });
    toast.success(t("گفتگو منتقل شد"));
    window.location.hash = "/";
  });
  const select = "h-9 min-w-0 rounded-lg border bg-background px-2 text-xs";
  return (
    <div className="space-y-3">
      {shares.length ? (
        <ul className="space-y-0.5">
          {shares.map((s) => (
            <li key={s.grantee} className="flex items-center gap-2.5 rounded-lg py-1 ps-0.5">
              {s.grantee === "*" ? <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Users className="size-3.5" /></span> : <Avatar name={nameOf(s.grantee)} size="size-7" text="text-[10px]" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium"><bdi>{nameOf(s.grantee)}</bdi></span>
                <span className="block truncate text-[11px] text-muted-foreground">{ACCESS[s.access]?.()}</span>
              </span>
              <button type="button" disabled={busy} onClick={() => unshare(s.grantee)} aria-label={t("برداشتن اشتراک")} title={t("برداشتن اشتراک")} className="press flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-bad/10 hover:text-bad">
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="space-y-1.5 rounded-xl bg-muted/40 p-2">
        <select value={grantee} onChange={(e) => setGrantee(e.target.value)} aria-label={t("با چه کسی")} className={`${select} w-full`}>
          <option value="*">{t("همهٔ تیم")}</option>
          {others.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
        </select>
        <div className="flex items-center gap-1.5">
          <select value={access} onChange={(e) => setAccess(e.target.value)} aria-label={t("دسترسی")} className={`${select} flex-1`}>
            <option value="read">{ACCESS.read()}</option>
            <option value="continue">{ACCESS.continue()}</option>
          </select>
          <Help title={t("اشتراک با تیم")}><p>{t("کسی که می‌بیند در این گفتگو پیامی نمی‌فرستد؛ «ادامه» یک گفتگوی تازهٔ خودش با همین متن می‌سازد و به پوشه و فایل‌های شما دست نمی‌زند.")}</p></Help>
          <button type="button" disabled={busy} onClick={share} className="press inline-flex h-9 shrink-0 items-center rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : t("اشتراک", { ctx: "share" })}
          </button>
        </div>
      </div>
      <div>
        <button type="button" onClick={() => setMoving(!moving)} aria-expanded={moving} className="press flex h-9 w-full items-center gap-1.5 rounded-lg text-xs text-muted-foreground hover:text-foreground">
          <ArrowLeftRight className="size-3.5" />
          <span className="flex-1 text-start">{t("انتقال به…")}</span>
          <ChevronDown className={`size-3.5 transition-transform motion-reduce:transition-none ${moving ? "rotate-180" : ""}`} />
        </button>
        {moving ? (
          <div className="flex items-center gap-1.5">
            <select value={to} onChange={(e) => setTo(e.target.value)} aria-label={t("انتقال به")} className={`${select} flex-1`}>
              <option value="">{t("انتقال به…")}</option>
              {people.filter((p) => p.role !== "viewer").map((p) => <option key={p.id} value={p.id}>{nameOf(p.id)}</option>)}
            </select>
            <button type="button" disabled={busy || !to} onClick={transfer} className="press h-9 shrink-0 rounded-lg border px-3 text-xs hover:bg-muted disabled:opacity-50">{t("انتقال")}</button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// Above a chat someone shared with this person: whose it is, and «ادامه» when the share allows it.
export function SharedBanner({ chat, canRun = true }) {
  const [busy, setBusy] = useState(false);
  const proceed = async () => {
    setBusy(true);
    try {
      const { chat: mine } = await api(`/api/team/chats/${chat.id}/continue`, { method: "POST" });
      window.location.hash = `/c/${mine.id}`;
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="g-banner-in mx-3 mt-2 flex items-center gap-2.5 rounded-xl border bg-card px-3 py-2 text-xs shadow-xs">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Eye className="size-3.5" /></span>
      <span className="min-w-0 flex-1 leading-5">{t("این گفتگو با شما به اشتراک گذاشته شده؛ فقط می‌خوانید.")}</span>
      {chat.shared?.access === "continue" && canRun ? (
        <button type="button" disabled={busy} onClick={proceed} className="press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 font-medium text-primary-foreground disabled:opacity-50">
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <GitFork className="size-3.5" />}
          {t("ادامه در گفتگوی خودم")}
        </button>
      ) : null}
    </div>
  );
}
