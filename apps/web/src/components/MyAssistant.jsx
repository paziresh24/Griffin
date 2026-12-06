import { useEffect, useRef, useState } from "react";
import { BookOpen, ImagePlus, Network, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { applyAssistant } from "../brand.js";
import { t } from "../i18n.js";

// A member's own assistant on a centralized install (owner's plan 2026-12-06): its name, Latin name and
// logo, and the notes it has kept for this member. Nobody else's assistant or notes appear here.
const MAX_LOGO = 200 * 1024;
const field = "g-input w-full rounded-xl border bg-background px-3 py-2 text-sm";

export function MyAssistantSection() {
  const [assistant, setAssistant] = useState(null);
  const [name, setName] = useState("");
  const [latin, setLatin] = useState("");
  const [logo, setLogo] = useState(null);
  const [notes, setNotes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [central, setCentral] = useState(false);
  const file = useRef(null);

  useEffect(() => {
    api("/api/me/assistant").then((r) => {
      setAssistant(r.assistant);
      setName(r.assistant?.custom ? r.assistant.name : "");
      setLatin(r.assistant?.custom ? r.assistant.latin : "");
      setLogo(r.assistant?.logo || null);
      setVisible(Boolean(r.networkVisible));
      setCentral(Boolean(r.central));
    }, (e) => toast.error(e.message));
    api("/api/me/knowledge").then((r) => setNotes(r.notes || []), () => setNotes([]));
  }, []);

  const pick = (event) => {
    const chosen = event.target.files?.[0];
    event.target.value = "";
    if (!chosen) return;
    if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(chosen.type)) return toast.error(t("فقط تصویر PNG، JPEG، WebP یا SVG"));
    if (chosen.size > MAX_LOGO) return toast.error(t("لوگو باید کمتر از ۲۰۰ کیلوبایت باشد"));
    const reader = new FileReader();
    reader.onload = () => setLogo(String(reader.result || ""));
    reader.readAsDataURL(chosen);
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      const r = await api("/api/me/assistant", { method: "PUT", body: { assistantName: name.trim(), assistantLatin: latin.trim(), assistantLogo: logo || "" } });
      setAssistant(r.assistant);
      applyAssistant(r.assistant);
      toast.success(t("ذخیره شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  // «Seen on the network» (network.mjs card): other installs' agents can then ask this assistant directly.
  const toggleNetwork = async () => {
    const next = !visible;
    setVisible(next);
    try {
      const r = await api("/api/me/assistant", { method: "PUT", body: { networkVisible: next } });
      setVisible(Boolean(r.networkVisible));
    } catch (e) {
      setVisible(!next);
      toast.error(e.message);
    }
  };

  const forget = async (note) => {
    try {
      await api(`/api/me/knowledge/${encodeURIComponent(note.file)}?agent=${encodeURIComponent(note.agent || "griffin")}`, { method: "DELETE" });
      setNotes((list) => list.filter((n) => n !== note));
    } catch (e) {
      toast.error(e.message);
    }
  };

  if (!assistant) return null;
  return (
    <>
      <section>
        <h3 className="mb-2 px-1 text-xs font-medium text-muted-foreground">{t("دستیار من")}</h3>
        <form onSubmit={save} className="space-y-3 rounded-2xl border bg-card p-4 shadow-sm">
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => file.current?.click()} className="press relative flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border bg-muted" aria-label={t("لوگوی دستیار")}>
              {logo ? <img src={logo} alt="" className="size-full object-cover" /> : <ImagePlus className="size-5 text-muted-foreground" />}
            </button>
            <div className="min-w-0 flex-1 text-xs leading-6 text-muted-foreground">
              {t("این دستیار فقط مال شماست: اسم و لوگوی خودش را دارد، یادداشت‌هایش جداست و فقط در ریپوهایی کار می‌کند که مدیر نصب به شما داده.")}
            </div>
            {logo ? <button type="button" onClick={() => setLogo(null)} className="press rounded-lg p-1.5 text-muted-foreground hover:bg-muted" aria-label={t("برداشتن لوگو")}><X className="size-4" /></button> : null}
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="hidden" onChange={pick} />
          </div>
          <input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder={assistant.custom ? t("نام دستیار") : assistant.name} aria-label={t("نام دستیار")} />
          <input className={field} dir="ltr" value={latin} onChange={(e) => setLatin(e.target.value)} placeholder="Latin, e.g. Ava" aria-label={t("نام لاتین دستیار")} />
          {central ? (
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border bg-background px-3 py-2.5">
              <input type="checkbox" checked={visible} onChange={toggleNetwork} className="mt-1 size-4 accent-[var(--primary)]" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-sm font-medium"><Network className="size-4 text-muted-foreground" /> {t("در شبکهٔ ایجنت‌ها دیده شود")}</span>
                <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{t("ایجنت‌های همکاران روی نصب‌های دیگر می‌توانند مستقیم از این دستیار بپرسند. یادداشت‌هایش را فقط می‌خوانند و در آن چیزی نمی‌نویسند.")}</span>
              </span>
            </label>
          ) : null}
          <button type="submit" disabled={busy} className="g-btn g-btn-primary press rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60">{t("ذخیره")}</button>
        </form>
      </section>
      <section>
        <h3 className="mb-2 px-1 text-xs font-medium text-muted-foreground">{t("یادداشت‌های دستیار من")}</h3>
        <div className="rounded-2xl border bg-card shadow-sm">
          {notes === null ? <p className="p-4 text-sm text-muted-foreground">{t("در حال بارگذاری…")}</p> : notes.length === 0 ? (
            <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><BookOpen className="size-4" /> {t("هنوز یادداشتی نیست. دستیار هر چیزی را که ارزش ماندن دارد خودش این‌جا نگه می‌دارد.")}</p>
          ) : (
            <ul className="divide-y">
              {notes.map((note) => (
                <li key={`${note.agent}/${note.file}`} className="flex items-start gap-3 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium" dir="auto">{note.title}</span>
                    <span className="mt-0.5 line-clamp-2 block text-xs leading-5 text-muted-foreground" dir="auto">{note.body}</span>
                  </span>
                  <button type="button" onClick={() => forget(note)} className="press rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-bad" aria-label={t("حذف یادداشت")}><Trash2 className="size-4" /></button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}
