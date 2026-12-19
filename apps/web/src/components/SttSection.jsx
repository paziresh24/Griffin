// Settings → «ظاهر و گفتگو» → «صدا و گفتار» (its own tab; it used to sit, unlabelled, at the foot of
// PlanLimits.jsx inside «گفتگو و اعلان»): the composer microphone and Telegram voice-to-text — service
// presets, the key (its own, or the key of an engine already set up: STT_SOURCE engine:<id>), the exit
// proxy, a live test and the Telegram policy. Each row carries the id the Settings search jumps to
// (set-<KEY>, settings-map.js). No value of a key ever comes back.
import { useEffect, useState } from "react";
import { Check, Loader2, Mic, Play, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { t } from "../i18n.js";

const field = "w-full rounded-lg border bg-background px-3 py-2 text-sm";

/** The test's answer as a number of milliseconds (the server says latencyMs; older ones said ms). */
export const testLatency = (r) => Math.round(Number(r?.latencyMs ?? r?.ms) || 0);

/** STT_SOURCE as the picker shows it: "custom" (its own key) or "engine:<id>" of a keyed engine. */
export function sourceOptions(providers) {
  const keyed = (providers || []).filter((p) => p && p.id && p.hasKey && p.enabled !== false);
  return [{ id: "custom", label: t("کلید اختصاصی همین بخش") }, ...keyed.map((p) => ({ id: `engine:${p.id}`, label: t("کلید موتور «{name}»", { name: p.label || p.name || p.id }), baseUrl: p.baseUrl || "" }))];
}

const STT_PRESETS = [
  { id: "groq", label: "Groq Whisper", baseUrl: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", hint: t("سریع و دقیق برای فارسی؛ از ایران نیاز به پراکسی دارد") },
  { id: "openai", label: "OpenAI Transcribe", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe", hint: t("کیفیت عالی فارسی و انگلیسی؛ از ایران نیاز به پراکسی دارد") },
  { id: "openrouter", label: "OpenRouter Gemini", baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-flash", hint: t("پشتیبانی صوتی چندزبانه با کلید OpenRouter") },
];

const TG_VOICE_MODES = [
  { id: "watched", label: t("همکاران زیر نظر"), hint: t("فقط ویس همکاران و گروه‌های فعال") },
  { id: "dms", label: t("همهٔ پی‌وی‌ها"), hint: t("همهٔ پیام‌های صوتی خصوصی") },
  { id: "all", label: t("همه (حتی ویس خودم)"), hint: t("تمام ویس‌های ورودی و ارسالی") },
  { id: "off", label: t("خاموش"), hint: t("تبدیل خودکار ویس تلگرام غیرفعال") },
];

export function SttSection() {
  const [stt, setStt] = useState(null);
  const [engines, setEngines] = useState(() => sourceOptions([]));
  const [form, setForm] = useState(null);
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);

  const load = () => api("/api/stt").then((s) => {
    setStt(s);
    window.dispatchEvent(new Event("griffin:stt"));
    setForm({
      baseUrl: s.baseUrl || "",
      model: s.model || "",
      language: s.language ?? "fa",
      proxyUrl: s.proxyUrl || "",
      source: !s.source || s.source === "dedicated" ? "custom" : s.source,
      telegramVoice: s.telegramVoice || "watched",
      telegramBotVoice: s.telegramBotVoice !== "off",
    });
  }, (e) => toast.error(e.message));

  useEffect(() => {
    load();
    api("/api/providers").then((answer) => setEngines(sourceOptions(answer?.providers)), () => {});
  }, []);

  if (!stt || !form) {
    return (
      <section className="space-y-3 rounded-2xl border bg-card p-4" aria-busy="true">
        <div className="h-4 w-40 animate-pulse rounded bg-muted" />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="h-9 animate-pulse rounded-lg bg-muted" />
          <div className="h-9 animate-pulse rounded-lg bg-muted" />
        </div>
      </section>
    );
  }

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const applyPreset = (p) => {
    setForm((cur) => ({ ...cur, baseUrl: p.baseUrl, model: p.model }));
    setTestResult(null);
  };
  const save = async () => {
    setSaving(true);
    try {
      await api("/api/stt/config", {
        method: "PUT",
        body: {
          baseUrl: form.baseUrl,
          model: form.model,
          language: form.language,
          proxyUrl: form.proxyUrl,
          source: form.source,
          telegramVoice: form.telegramVoice,
          telegramBotVoice: form.telegramBotVoice ? "on" : "off",
        },
      });
      if (key.trim()) await api("/api/stt/key", { method: "PUT", body: { key: key.trim() } });
      setKey("");
      setTestResult(null);
      toast.success(t("تنظیمات صدا به متن ذخیره شد"));
      await load();
    } catch (e) {
      toast.error(e.message);
    }
    setSaving(false);
  };
  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const r = await api("/api/stt/test", { method: "POST" });
      setTestResult(r);
      if (r.ok) toast.success(t("اتصال سرویس تبدیل صدا سالم است ({ms}ms)", { ms: testLatency(r) }));
      else toast.error(r.error || t("تست ناموفق بود"));
      await load();
    } catch (e) {
      setTestResult({ ok: false, error: e.message });
      toast.error(e.message);
    }
    setTesting(false);
  };
  const removeKey = async () => {
    await api("/api/stt/key", { method: "DELETE" }).catch((e) => toast.error(e.message));
    load();
  };
  const activePreset = STT_PRESETS.find((p) => form.baseUrl.startsWith(p.baseUrl));
  return (
    <section className="space-y-4 rounded-2xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex size-8 items-center justify-center rounded-xl bg-primary/10 text-primary"><Mic className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">{t("صدا و تبدیل گفتار به متن (STT)")}</h3>
          <p className="text-xs text-muted-foreground">
            {stt.configured
              ? t("فعال{v} · راست‌کلیک روی آیکون میکروفون برای تغییر سریع", { v: stt.key?.last4 ? ` (…${stt.key.last4})` : "" })
              : t("هنوز تنظیم نشده — با انتخاب یکی از سرویس‌های زیر میکروفون و ویس تلگرام فعال می‌شود")}
          </p>
        </div>
        <button
          type="button"
          onClick={runTest}
          disabled={testing || !stt.configured}
          className="press inline-flex h-8 items-center gap-1.5 rounded-lg border bg-background px-2.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
        >
          {testing ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
          {t("تست اتصال")}
        </button>
      </div>

      {stt.broken ? (
        <p className="rounded-xl border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-5 text-warn">
          {t("آخرین خطا: {error}", { error: stt.broken.error })}
        </p>
      ) : null}
      {testResult ? (
        <p className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs leading-5 ${testResult.ok ? "border-ok/30 bg-ok/10 text-ok" : "border-bad/30 bg-bad/10 text-bad"}`}>
          {testResult.ok ? <ShieldCheck className="size-4 shrink-0" /> : null}
          <span>{testResult.ok ? t("سالم است ({ms} میلی‌ثانیه)", { ms: testLatency(testResult) }) : testResult.error}</span>
        </p>
      ) : null}

      {/* Quick provider presets */}
      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-muted-foreground">{t("سرویس‌های آماده")}</span>
        <div className="grid gap-2 sm:grid-cols-3">
          {STT_PRESETS.map((p) => {
            const on = activePreset?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className={`press rounded-xl border px-3 py-2 text-start transition-colors ${on ? "border-primary bg-primary/8" : "bg-background hover:bg-muted/50"}`}
              >
                <div className="flex items-center justify-between gap-1 text-xs font-medium">
                  <span>{p.label}</span>
                  {on ? <Check className="size-3.5 text-primary" /> : null}
                </div>
                <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{p.hint}</p>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label id="set-STT_BASE_URL" className="space-y-1">
          <span className="text-xs text-muted-foreground">{t("آدرس سرویس (Base URL)")}</span>
          <input className={field} dir="ltr" value={form.baseUrl} onChange={set("baseUrl")} placeholder="https://api.groq.com/openai/v1" />
        </label>
        <label id="set-STT_MODEL" className="space-y-1">
          <span className="text-xs text-muted-foreground">{t("مدل تبدیل صدا")}</span>
          <input className={field} dir="ltr" value={form.model} onChange={set("model")} placeholder="whisper-large-v3-turbo" />
        </label>
        <label id="set-STT_LANGUAGE" className="space-y-1">
          <span className="text-xs text-muted-foreground">{t("زبان پیش‌فرض (fa / en / خالی=خودکار)")}</span>
          <input className={field} dir="ltr" value={form.language} onChange={set("language")} placeholder="fa" />
        </label>
        <label id="set-STT_SOURCE" className="space-y-1">
          <span className="text-xs text-muted-foreground">{t("کلید از کجا بیاید")}</span>
          <select className={field} value={form.source} onChange={set("source")}>
            {engines.some((o) => o.id === form.source) ? null : <option value={form.source}>{form.source}</option>}
            {engines.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>
        {form.source === "custom" ? (
          <label className="space-y-1 sm:col-span-2">
            <span className="text-xs text-muted-foreground">{t("کلید API اختصاصی")}</span>
            <input className={field} dir="ltr" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={stt.key?.set ? t("خالی بگذار تا همان کلید بماند") : t("کلید سرویس (sk-... / gsk_...)")} autoComplete="off" />
          </label>
        ) : (
          <p className="text-[11px] leading-5 text-muted-foreground sm:col-span-2">{t("کلید همان موتور به آدرس سرویس بالا فرستاده می‌شود؛ آدرس باید مال همان سرویس باشد (مثلاً OpenAI یا Groq).")}</p>
        )}
        <label id="set-STT_PROXY_URL" className="space-y-1 sm:col-span-2">
          <span className="text-xs text-muted-foreground">{t("پراکسی خروجی STT (اختیاری — خالی = استفاده از پراکسی عمومی سرور)")}</span>
          <input className={field} dir="ltr" value={form.proxyUrl} onChange={set("proxyUrl")} placeholder="http://127.0.0.1:7890 / socks5://... / direct" />
        </label>
      </div>

      {/* Telegram auto-STT policy */}
      <div id="set-TELEGRAM_VOICE_STT" className="space-y-2 border-t border-border/60 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">{t("تبدیل خودکار ویس‌های تلگرام")}</span>
          <label id="set-TELEGRAM_BOT_VOICE_STT" className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={Boolean(form.telegramBotVoice)}
              onChange={(e) => setForm({ ...form, telegramBotVoice: e.target.checked })}
              className="size-3.5 rounded accent-primary"
            />
            {t("ویس‌های ربات تلگرام/بله هم تبدیل شود")}
          </label>
        </div>
        <div className="grid gap-1.5 sm:grid-cols-4">
          {TG_VOICE_MODES.map((m) => {
            const on = form.telegramVoice === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setForm({ ...form, telegramVoice: m.id })}
                title={m.hint}
                className={`press rounded-xl border px-2.5 py-2 text-start text-xs transition-colors ${on ? "border-primary bg-primary/10 font-medium text-primary" : "bg-background text-muted-foreground hover:bg-muted/50"}`}
              >
                <div>{m.label}</div>
                <div className="mt-0.5 text-[10px] opacity-75">{m.hint}</div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button type="button" onClick={save} disabled={saving} className="press inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60">
          {saving ? <Loader2 className="size-4 animate-spin" /> : null} {t("ذخیره")}
        </button>
        {stt.key?.set ? <button type="button" onClick={removeKey} className="press h-9 rounded-lg border px-3 text-sm text-bad hover:bg-bad/10">{t("حذف کلید")}</button> : null}
      </div>
    </section>
  );
}
