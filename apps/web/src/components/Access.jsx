import { useCallback, useEffect, useState } from "react";
import { Boxes, CheckCircle2, CircleHelp, KeyRound, Loader2, Plug, Server, XCircle } from "lucide-react";
import { api } from "../api.js";
import { locale, t } from "../i18n.js";
import { Button } from "./form.jsx";
import { Group, Item } from "./SettingsParts.jsx";

// Settings → «دسترسی‌ها»: every cluster, server and service the assistant reaches, from the broker
// (GET /api/connections). One row each: what it is, where it points, which secret item it reads (the
// name and where it lives — never the value), its state, and «بررسی» to prove it works now.

const GROUPS = [
  { kind: "kubernetes", title: t("کلاسترهای Kubernetes"), icon: Boxes },
  { kind: "ssh", title: t("سرورها (SSH)"), icon: Server },
  { kind: "api", title: t("سرویس‌ها"), icon: Plug },
  { kind: "secrets", title: t("مدیر رمز"), icon: KeyRound },
];
const SOURCE = { broker: t("گاوصندوق کارگزار"), openbao: "OpenBao", infisical: "Infisical" };
const STATE = {
  ready: { label: t("آماده"), tone: "bg-ok/10 text-ok", tint: "bg-primary/12 text-primary" },
  missing: { label: t("سکرت تنظیم نشده"), tone: "bg-warn/10 text-warn", tint: "bg-warn/10 text-warn" },
  error: { label: t("خطا"), tone: "bg-bad/10 text-bad", tint: "bg-bad/10 text-bad" },
};

export function AccessSection() {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [checks, setChecks] = useState({}); // id -> { busy } | result
  const load = useCallback(() => api("/api/connections").then((r) => { setList(r.connections || []); setError(null); }, (e) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);
  async function check(id) {
    setChecks((c) => ({ ...c, [id]: { busy: true } }));
    try {
      const { result } = await api(`/api/connections/${encodeURIComponent(id)}/check`, { method: "POST" });
      setChecks((c) => ({ ...c, [id]: result }));
    } catch (e) {
      setChecks((c) => ({ ...c, [id]: { ok: false, detail: e.message } }));
    }
  }

  if (error) {
    return (
      <div className="rounded-xl border border-bad/40 bg-bad/5 p-4 text-sm">
        <p className="text-bad">{t("کارگزار ابزارها جواب نداد: {error}", { error })}</p>
        <Button size="sm" className="mt-3" onClick={load}>{t("دوباره")}</Button>
      </div>
    );
  }
  if (!list) return <div className="flex justify-center py-10 text-muted-foreground"><Loader2 className="size-5 animate-spin" /></div>;
  if (!list.length) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center">
        <Plug className="size-6 text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium">{t("هنوز اتصالی نیست")}</p>
        <p className="max-w-sm text-xs leading-5 text-muted-foreground">{t("کلاسترها و سرورها از پیکربندی سایت کارگزار، و سرویس‌ها از سکرت‌های ابزارها (مثل arvan__api-key) می‌آیند.")}</p>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {GROUPS.map((g) => {
        const rows = list.filter((c) => c.kind === g.kind);
        if (!rows.length) return null;
        return (
          <Group key={g.kind} title={g.title}>
            {rows.map((c) => <ConnectionRow key={c.id} conn={c} icon={g.icon} check={checks[c.id]} onCheck={() => check(c.id)} />)}
          </Group>
        );
      })}
    </div>
  );
}

function ConnectionRow({ conn, icon, check, onCheck }) {
  const state = STATE[conn.status] || STATE.ready;
  const cred = conn.credential;
  // A Persian sentence first (so the line reads right to left); the target gets its own LTR line below.
  const secret = !cred?.item ? t("بدون سکرت") : cred.source ? t("سکرت {item} در {where}", { item: cred.item, where: SOURCE[cred.source] || cred.source }) : t("سکرت {item} (تنظیم نشده)", { item: cred.item });
  const subtitle = [secret, conn.tools?.length ? t("{n} ابزار", { n: conn.tools.length.toLocaleString(locale) }) : ""].filter(Boolean).join(" · ");
  return (
    <Item
      icon={icon}
      tint={state.tint}
      title={conn.label}
      subtitle={subtitle}
      trailing={
        <span className="flex items-center gap-2">
          <span className={`rounded-full px-2 py-0.5 text-[11px] ${state.tone} ${conn.status === "ready" ? "hidden sm:inline" : ""}`}>{state.label}</span>
          {conn.status === "missing" ? (
            <a href="#/settings/secrets" className="press rounded-lg border px-2 py-1 text-xs hover:bg-muted">{t("تنظیم سکرت")}</a>
          ) : (
            <Button size="sm" busy={Boolean(check?.busy)} onClick={onCheck}>{t("بررسی")}</Button>
          )}
        </span>
      }
    >
      {conn.target || conn.error || conn.fallback || (check && !check.busy) ? (
        <div className="-mt-1.5 space-y-1 px-4 pb-3 sm:ps-15">
          {conn.target ? <p className="truncate text-start text-[11px] text-muted-foreground" dir="ltr">{conn.target}</p> : null}
          {conn.error ? <p className="text-xs leading-5 text-bad" dir="auto">{conn.error}</p> : null}
          {conn.fallback ? <p className="text-[11px] text-muted-foreground">{t("مسیر اضطراری")}: <span dir="ltr">{conn.fallback}</span></p> : null}
          {check && !check.busy ? <CheckLine check={check} /> : null}
        </div>
      ) : null}
    </Item>
  );
}

// What «بررسی» found. A kind with no read-only call yet is not shown as verified: only that its secret is set.
function CheckLine({ check }) {
  if (check.ok && check.checked === false) {
    return <p className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground"><CircleHelp className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("سکرتش هست؛ برای این نوع هنوز بررسی خودکار نداریم.")}</p>;
  }
  return (
    <p className={`flex items-start gap-1.5 text-xs leading-5 ${check.ok ? "text-ok" : "text-bad"}`}>
      {check.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <XCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
      <span>
        {check.ok ? t("کار می‌کند") : t("کار نکرد")}: <span dir="ltr">{check.detail}</span>
        {check.ms != null ? <span className="text-muted-foreground"> · {t("{n} میلی‌ثانیه", { n: check.ms.toLocaleString(locale) })}</span> : null}
      </span>
    </p>
  );
}
