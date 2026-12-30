import { useCallback, useEffect, useState } from "react";
import { ShieldBan, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { t } from "../i18n.js";
import { Button, IconButton, Select, TextInput } from "./form.jsx";

// Settings → «قواعد ابزارها» (docs/plugins.md, guard.mjs policyGuard): for a tool or a pattern with *,
// allow, ask or deny, in every chat including the owner's own. The strictest matching rule wins.
const ACTIONS = [
  { value: "ask", label: t("بپرس") },
  { value: "deny", label: t("ممنوع") },
  { value: "allow", label: t("مجاز") },
];

export function ToolRulesSection() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState("ask");
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => api("/api/tool-policy").then((r) => { setData(r); setError(null); }, (e) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);
  async function save(rules) {
    setSaving(true);
    try {
      const r = await api("/api/tool-policy", { method: "PUT", body: { rules } });
      setData((d) => ({ ...d, rules: r.rules }));
      return true;
    } catch (e) {
      toast.error(e.message);
      return false;
    } finally {
      setSaving(false);
    }
  }
  async function add(e) {
    e.preventDefault();
    const p = pattern.trim();
    if (!p) return;
    if (await save([...data.rules.filter((r) => r.pattern !== p), { pattern: p, action }])) setPattern("");
  }
  if (error) return <p className="text-sm text-bad">{error}</p>;
  if (!data) return <div className="h-24 animate-pulse rounded-xl bg-muted/50" />;
  return (
    <div className="space-y-4">
      <p className="text-xs leading-5 text-muted-foreground">
        {t("نام یک ابزار یا الگویی با * (مثلاً kube_* یا *delete*). «بپرس» پیش از هر اجرا از شما تأیید می‌گیرد، «ممنوع» هرگز اجرا نمی‌شود. اگر چند قاعده بخورد، سخت‌گیرانه‌ترین برنده است و «مجاز» چیزی را که بقیهٔ گاردها می‌پرسند باز نمی‌کند.")}
      </p>
      <form onSubmit={add} className="flex flex-wrap items-center gap-2">
        <TextInput ltr mono list="tool-rule-names" value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="kube_delete" aria-label={t("ابزار یا الگو")} className="min-w-0 flex-1 sm:max-w-xs" />
        <datalist id="tool-rule-names">{(data.tools || []).map((name) => <option key={name} value={name} />)}</datalist>
        <Select value={action} onChange={setAction} options={ACTIONS} aria-label={t("کار قاعده")} className="w-28" />
        <Button type="submit" variant="primary" busy={saving} disabled={!pattern.trim()}>{t("افزودن قاعده")}</Button>
      </form>
      {data.rules.length ? (
        <ul className="divide-y rounded-xl border bg-card">
          {data.rules.map((r) => (
            <li key={r.pattern} className="flex items-center gap-3 px-3.5 py-2.5">
              <span dir="ltr" className="min-w-0 flex-1 truncate text-start font-mono text-sm">{r.pattern}</span>
              <Select value={r.action} onChange={(v) => save(data.rules.map((x) => (x.pattern === r.pattern ? { ...x, action: v } : x)))} options={ACTIONS} aria-label={t("کار قاعدهٔ {pattern}", { pattern: r.pattern })} className="w-28" />
              <IconButton label={t("حذف قاعدهٔ {pattern}", { pattern: r.pattern })} tone="danger" onClick={() => save(data.rules.filter((x) => x.pattern !== r.pattern))}><Trash2 className="size-4" /></IconButton>
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center">
          <ShieldBan className="size-5 text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium">{t("هنوز قاعده‌ای نیست")}</p>
          <p className="max-w-sm text-xs leading-5 text-muted-foreground">{t("همهٔ ابزارها با همان گاردهای همیشگی اجرا می‌شوند. برای ابزاری که می‌خواهید همیشه بپرسد یا هرگز اجرا نشود، قاعده بگذارید.")}</p>
        </div>
      )}
    </div>
  );
}
