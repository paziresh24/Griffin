import { useEffect, useRef, useState } from "react";
import { KeyRound, Loader2, Plus, Trash2, Wrench } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { Group, Item } from "./SettingsParts.jsx";
import { BRAND } from "../brand.js";
import { locale, t } from "../i18n.js";
import { askConfirm } from "../dialog.jsx";

// Settings → Secrets: Griffin's own encrypted store ("app": engine keys and anything the app uses)
// and the tools broker's vault ("tools": GitLab, Kubernetes, SSH …). A value goes in and never comes
// back: the list shows names, the last four characters and when it changed.
export function SecretsSection() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const load = () => api("/api/secrets").then(setData).catch((e) => toast.error(e.message));
  useEffect(() => { load(); }, []);

  const remove = async (scope, name) => {
    if (!(await askConfirm(t("«{name}» پاک شود؟ ابزار یا موتوری که از آن استفاده می‌کند از کار می‌افتد.", { name })))) return;
    try {
      await api(`/api/secrets?scope=${scope}&name=${encodeURIComponent(name)}`, { method: "DELETE" });
      load();
    } catch (e) {
      toast.error(e.message);
    }
  };

  if (!data) return <div className="flex justify-center py-10 text-muted-foreground"><Loader2 className="size-5 animate-spin" /></div>;
  const toolNames = new Set(data.tools.items.map((i) => i.name));
  const missing = data.catalog.filter((c) => !toolNames.has(c.name));

  return (
    <div className="space-y-6">
      {/* Keyed: another row's «تنظیم» opens that secret, not the one already in the form. */}
      {form ? <SecretForm key={`${form.scope}:${form.name}:${form.at}`} initial={form} onDone={() => { setForm(null); load(); }} /> : null}

      <Group
        title={t("سکرت‌های ابزارها (کارگزار)")}
        action={<button type="button" onClick={() => setForm({ scope: "tools", name: "", at: Date.now() })} className="press inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted"><Plus className="size-3.5" /> {t("افزودن")}</button>}
      >
        {data.tools.error ? <Item icon={Wrench} title={t("کارگزار ابزارها در دسترس نیست")} subtitle={data.tools.error} /> : null}
        {data.tools.infisical ? (
          <Item
            icon={KeyRound}
            title={data.tools.infisical.connected ? t("اتصال خودکار به Infisical فعال است") : t("اتصال خودکار به Infisical خطا داد")}
            subtitle={
              data.tools.infisical.connected
                ? t("پروژه: {project} · {n} کلید ابزار به‌طور خودکار خوانده شد.", {
                    project: data.tools.infisical.projectName || data.tools.infisical.projectId || "—",
                    n: data.tools.infisical.resolvedCount || 0,
                  })
                : data.tools.infisical.error
            }
          />
        ) : data.tools.backend === "broker" && !toolNames.has("infisical__universal-auth") ? (
          <Item
            icon={KeyRound}
            title={t("راه‌اندازی سریع با یک کلید (Infisical)")}
            subtitle={t("با تنظیم infisical__universal-auth کلیدهای گیت‌لب، کلاستر و بقیه از پروژهٔ Infisical شما خودکار خوانده می‌شوند.")}
            trailing={<button type="button" onClick={() => setForm({ scope: "tools", name: "infisical__universal-auth", fixed: true, at: Date.now() })} className="press rounded-lg border px-2 py-1 text-xs">{t("اتصال")}</button>}
          />
        ) : null}
        {data.tools.items.map((i) => {
          const fromInfisical = i.source === "infisical";
          const sourceLabel = i.source === "openbao"
            ? t("در OpenBao")
            : fromInfisical
              ? t("از Infisical{key}", { key: i.infisicalKey ? ` (${i.infisicalKey})` : "" })
              : t("در گاوصندوق کارگزار");
          return (
            <Item
              key={i.name}
              icon={KeyRound}
              title={i.name}
              subtitle={[sourceLabel, i.last4 ? `…${i.last4}` : "", i.updatedAt ? new Date(i.updatedAt).toLocaleString(locale) : ""].filter(Boolean).join(" · ")}
              trailing={
                <>
                  <button type="button" onClick={() => setForm({ scope: "tools", name: i.name, fixed: true, at: Date.now() })} className="press rounded-lg border px-2 py-1 text-xs">
                    {fromInfisical ? t("جایگزینی محلی") : t("عوض کردن")}
                  </button>
                  {!fromInfisical ? (
                    <button type="button" onClick={() => remove("tools", i.name)} className="press rounded-lg p-1.5 text-muted-foreground hover:bg-bad/10 hover:text-bad" aria-label={t("حذف")}><Trash2 className="size-4" /></button>
                  ) : null}
                </>
              }
            />
          );
        })}
        {missing.map((c) => (
          <Item
            key={c.name}
            title={c.name}
            subtitle={t("تنظیم نشده — {note}", { note: t(c.note) })}
            trailing={<button type="button" onClick={() => setForm({ scope: "tools", name: c.name, fixed: true, at: Date.now() })} className="press rounded-lg border px-2 py-1 text-xs">{t("تنظیم")}</button>}
          />
        ))}
      </Group>

      <Group
        title={t("سکرت‌های خود {name}", { name: BRAND.name })}
        action={<button type="button" onClick={() => setForm({ scope: "app", name: "", at: Date.now() })} className="press inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted"><Plus className="size-3.5" /> {t("افزودن")}</button>}
      >
        {data.app.length ? data.app.map((i) => (
          <Item
            key={i.name}
            icon={KeyRound}
            title={i.name}
            subtitle={[i.note, i.last4 ? `…${i.last4}` : "", i.updatedAt ? new Date(i.updatedAt).toLocaleString(locale) : ""].filter(Boolean).join(" · ")}
            trailing={
              <>
                <button type="button" onClick={() => setForm({ scope: "app", name: i.name, fixed: true, at: Date.now() })} className="press rounded-lg border px-2 py-1 text-xs">{t("عوض کردن")}</button>
                <button type="button" onClick={() => remove("app", i.name)} className="press rounded-lg p-1.5 text-muted-foreground hover:bg-bad/10 hover:text-bad" aria-label={t("حذف")}><Trash2 className="size-4" /></button>
              </>
            }
          />
        )) : <Item title={t("هنوز سکرتی نیست")} subtitle={t("کلید موتورها از صفحهٔ «موتورها» هم همین‌جا ذخیره می‌شود.")} />}
      </Group>
      <p className="px-1 text-xs leading-6 text-muted-foreground">
        {t("همه رمزنگاری‌شده (AES-256-GCM) روی همین سرور می‌مانند. هیچ ایجنتی مقدارها را نمی‌بیند؛ فقط ابزاری که لازمشان دارد هنگام کار می‌خواند. از ترمینال:")} <span dir="ltr">griffin secrets set NAME</span>.
      </p>
    </div>
  );
}

function SecretForm({ initial, onDone }) {
  const [name, setName] = useState(initial.name || "");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [rawJson, setRawJson] = useState(false);
  const [infHost, setInfHost] = useState("https://app.infisical.com");
  const [infClientId, setInfClientId] = useState("");
  const [infClientSecret, setInfClientSecret] = useState("");
  const [infProject, setInfProject] = useState("");
  const isInfisical = initial.scope === "tools" && name.trim() === "infisical__universal-auth" && !rawJson;
  const field = "w-full rounded-lg border bg-background px-3 py-2 text-sm";
  const resolvedValue = isInfisical
    ? JSON.stringify({
        host: infHost.trim() || "https://app.infisical.com",
        clientId: infClientId.trim(),
        clientSecret: infClientSecret.trim(),
        ...(infProject.trim() ? { projectId: infProject.trim() } : {}),
      })
    : value;
  const canSave = isInfisical
    ? Boolean(infClientId.trim() && infClientSecret.trim())
    : Boolean(name.trim() && value.trim());
  const save = async () => {
    setBusy(true);
    try {
      await api("/api/secrets", { method: "PUT", body: { scope: initial.scope, name: name.trim(), value: resolvedValue, note } });
      toast.success(t("ذخیره شد"));
      onDone();
    } catch (e) {
      toast.error(e.message);
      setBusy(false);
    }
  };
  // The form sits at the top of the page and the buttons that open it run far below: bring it to the eye.
  const box = useRef(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    box.current?.querySelector(initial.fixed ? (isInfisical ? "input:not(:disabled)" : "textarea") : "input")?.focus({ preventScroll: true });
  }, [initial.fixed, isInfisical]);
  return (
    <div ref={box} className="space-y-3 rounded-2xl border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{initial.scope === "tools" ? t("سکرت ابزار") : t("سکرت {name}", { name: BRAND.name })}</p>
        {initial.scope === "tools" && name.trim() === "infisical__universal-auth" ? (
          <button type="button" onClick={() => setRawJson((v) => !v)} className="text-xs text-muted-foreground hover:text-foreground">
            {rawJson ? t("فرم ساده") : t("ورود JSON دستی")}
          </button>
        ) : null}
      </div>
      <input className={field} dir="ltr" value={name} disabled={initial.fixed} onChange={(e) => setName(e.target.value)} placeholder="name (e.g. gitlab__token)" />
      {isInfisical ? (
        <div className="space-y-2">
          <input className={`${field} font-mono`} dir="ltr" value={infClientId} onChange={(e) => setInfClientId(e.target.value)} placeholder="Client ID (Universal Auth)" autoComplete="off" spellCheck={false} />
          <input className={`${field} font-mono`} dir="ltr" type="password" value={infClientSecret} onChange={(e) => setInfClientSecret(e.target.value)} placeholder="Client Secret" autoComplete="off" spellCheck={false} />
          <input className={field} dir="ltr" value={infProject} onChange={(e) => setInfProject(e.target.value)} placeholder={t("نام یا شناسهٔ پروژه (اختیاری؛ اگر فقط یک پروژه دارید خالی بگذارید)")} autoComplete="off" spellCheck={false} />
          <input className={`${field} font-mono text-xs text-muted-foreground`} dir="ltr" value={infHost} onChange={(e) => setInfHost(e.target.value)} placeholder="https://app.infisical.com" autoComplete="off" spellCheck={false} />
        </div>
      ) : (
        <textarea className={`${field} min-h-24 font-mono`} dir="ltr" value={value} onChange={(e) => setValue(e.target.value)} placeholder="value" autoComplete="off" spellCheck={false} />
      )}
      {initial.scope === "app" ? <input className={field} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("توضیح (اختیاری)")} /> : null}
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={busy || !canSave} className="press inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60">
          {busy ? <Loader2 className="size-4 animate-spin" /> : null} {t("ذخیره")}
        </button>
        <button type="button" onClick={onDone} className="press rounded-lg border px-3 py-2 text-sm">{t("انصراف")}</button>
      </div>
    </div>
  );
}
