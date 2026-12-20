import { useEffect, useState } from "react";
import { ArrowLeftRight, Eye, GitFork, Loader2, Users, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { askConfirm } from "../dialog.jsx";
import { t } from "../i18n.js";

const ACCESS = { read: () => t("فقط خواندن"), continue: () => t("خواندن و ادامه در گفتگوی خودش") };

// Sharing one chat with people of this install (server team.mjs), and handing it over. Shown only on
// a chat of one's own: the server answers 404 for anyone else's, and then nothing shows.
export function TeamSharePanel({ chatId }) {
  const [shares, setShares] = useState(undefined);
  const [people, setPeople] = useState([]);
  const [grantee, setGrantee] = useState("*");
  const [access, setAccess] = useState("read");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    api(`/api/team/chats/${chatId}/shares`).then((d) => alive && setShares(d.shares || []), () => alive && setShares(null));
    api("/api/team/people").then((d) => alive && setPeople(d.people || []), () => {});
    return () => {
      alive = false;
    };
  }, [chatId]);
  if (!shares) return null;
  const nameOf = (id) => (id === "*" ? t("همهٔ تیم") : id === "owner" ? t("مالک نصب") : people.find((p) => p.id === id)?.displayName || id);
  const others = people.filter((p) => p.id !== "owner");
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
  const select = "min-w-0 rounded-lg border bg-background px-2 py-1.5 text-xs";
  return (
    <div className="mb-4 space-y-2 border-b pb-4">
      <p className="flex items-center gap-1.5 font-medium"><Users className="size-4 text-muted-foreground" />{t("اشتراک با تیم")}</p>
      {shares.length ? (
        <ul className="space-y-1">
          {shares.map((s) => (
            <li key={s.grantee} className="flex items-center gap-2 rounded-lg bg-muted/50 px-2 py-1 text-xs">
              <Eye className="size-3.5 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{nameOf(s.grantee)} · {ACCESS[s.access]?.()}</span>
              <button type="button" disabled={busy} onClick={() => unshare(s.grantee)} aria-label={t("برداشتن اشتراک")} className="press rounded p-0.5 text-muted-foreground hover:text-bad">
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <select value={grantee} onChange={(e) => setGrantee(e.target.value)} aria-label={t("با چه کسی")} className={select}>
          <option value="*">{t("همهٔ تیم")}</option>
          {others.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
        </select>
        <select value={access} onChange={(e) => setAccess(e.target.value)} aria-label={t("دسترسی")} className={select}>
          <option value="read">{ACCESS.read()}</option>
          <option value="continue">{ACCESS.continue()}</option>
        </select>
        <button type="button" disabled={busy} onClick={share} className="press rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : t("اشتراک")}
        </button>
      </div>
      <p className="text-[11px] leading-5 text-muted-foreground">{t("کسی که می‌بیند در این گفتگو پیامی نمی‌فرستد؛ «ادامه» یک گفتگوی تازهٔ خودش با همین متن می‌سازد و به پوشه و فایل‌های شما دست نمی‌زند.")}</p>
      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <ArrowLeftRight className="size-3.5 text-muted-foreground" />
        <select value={to} onChange={(e) => setTo(e.target.value)} aria-label={t("انتقال به")} className={select}>
          <option value="">{t("انتقال به…")}</option>
          {people.filter((p) => p.role !== "viewer").map((p) => <option key={p.id} value={p.id}>{nameOf(p.id)}</option>)}
        </select>
        <button type="button" disabled={busy || !to} onClick={transfer} className="press rounded-lg border px-2.5 py-1.5 text-xs hover:bg-muted disabled:opacity-50">{t("انتقال")}</button>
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
    <div className="mx-3 mt-2 flex items-center gap-2 rounded-xl border bg-muted/40 px-3 py-2 text-xs">
      <Eye className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">{t("این گفتگو با شما به اشتراک گذاشته شده؛ فقط می‌خوانید.")}</span>
      {chat.shared?.access === "continue" && canRun ? (
        <button type="button" disabled={busy} onClick={proceed} className="press inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 font-medium text-primary-foreground disabled:opacity-50">
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <GitFork className="size-3.5" />}
          {t("ادامه در گفتگوی خودم")}
        </button>
      ) : null}
    </div>
  );
}
