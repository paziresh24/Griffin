import { useCallback, useEffect, useRef, useState } from "react";
import { Gauge, Loader2, LogIn, LogOut, RefreshCw, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { locale, num, t } from "../i18n.js";
import { formatTokens } from "../tokens-format.js";

// Account and plan pieces: exact Claude plan limits (GET /api/usage/limits), the Z.ai coding-plan
// quota with its reset cards and the one-time "sign in with Z.ai" (GET /api/usage/zai, /api/auth/zai).
// No value of a key ever comes back. (Speech to text: SttSection.jsx. A custom Anthropic-compatible
// endpoint is added from «افزودن موتور» → پیشرفته and edited in its own engine card.)

const button = "press inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs hover:bg-muted disabled:opacity-50";

const CLAUDE_RESET_ERRORS = {
  not_limited: t("این ریست فقط وقتی به سقف رسیده‌ای کار می‌کند؛ چیزی خرج نشد."),
  already_used: t("این ریست قبلاً استفاده شده."),
  cooldown: t("یک ریست تازه انجام شده؛ کمی بعد دوباره امتحان کن."),
  rate_limited: t("کمی بعد دوباره امتحان کن."),
  auth_error: t("ورود Claude این حساب تازه نیست؛ یک پیام در چت بفرست تا Claude Code آن را تازه کند، بعد دوباره بزن."),
};
const shortDate = (iso) => (iso ? new Date(iso).toLocaleDateString(locale, { month: "long", day: "numeric" }) : "");

// Spending a reset card is deliberate: the first click arms it, a second within 4 s fires.
function ResetButton({ label, count, resetType, onFire, busy }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const timer = setTimeout(() => setArmed(false), 4_000);
    return () => clearTimeout(timer);
  }, [armed]);
  const usable = count > 0;
  return (
    <button
      type="button"
      className={`${button} ${armed ? "border-warn text-warn" : ""}`}
      disabled={!usable || busy}
      title={usable ? (armed ? t("دوباره بزن تا ریست شود") : t("{n} فرصت ریست", { n: num(count) })) : t("فرصت ریستی برای این پنجره نداری")}
      onClick={async () => {
        if (!armed) return setArmed(true);
        setArmed(false);
        await onFire(resetType);
      }}
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
      {armed ? t("تأیید ریست؟") : label} <span className="text-muted-foreground">{num(count)}</span>
    </button>
  );
}

/**
 * «ادامه با ریست» in a chat waiting for a Claude limit (LIMIT_RESET_OFFER): that account's free reset,
 * spent with two clicks; the server resumes the waiting chats. Nothing shows when there is none.
 */
export function LimitResetButton({ chat }) {
  const [grant, setGrant] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setGrant(null);
    if (!chat?.id || !chat.limitResumeAt) return;
    api(`/api/chats/${chat.id}/limit-reset`).then((r) => setGrant(r.offer ? r.grant : null), () => {});
  }, [chat?.id, chat?.limitResumeAt]);
  if (!grant) return null;
  const fire = async () => {
    setBusy(true);
    try {
      await api(`/api/chats/${chat.id}/limit-reset`, { method: "POST", body: { grantId: grant.id } });
      toast.success(t("سقف Claude ریست شد؛ چت‌هایی که منتظر بودند ادامه می‌دهند."));
      setGrant(null);
    } catch (e) {
      const code = e.body?.result || e.body?.error;
      toast.error(CLAUDE_RESET_ERRORS[code] || t("ریست انجام نشد ({reason})؛ کمی بعد دوباره امتحان کن.", { reason: e.body?.reason || e.message }));
    }
    setBusy(false);
  };
  return (
    <span title={grant.endsAt ? `${grant.label} · ${t("تا {date}", { date: shortDate(grant.endsAt) })}` : grant.label}>
      <ResetButton label={t("ادامه با ریست")} count={grant.left} resetType={grant.id} onFire={fire} busy={busy} />
    </span>
  );
}

const resetName = (g) => (/fable/i.test(g.label) ? t("ریست Fable") : g.clears.includes("seven_day") ? t("ریست کامل سقف") : t("ریست سقف ۵ ساعته"));

/**
 * A Claude account's free limit resets (claude.ai Settings → Usage «Reset for free», Claude Code
 * /limit-reset) on its engine card, spent with two clicks. Nothing shows when it has none.
 */
export function ClaudeResets({ account, onReset }) {
  const [resets, setResets] = useState(null);
  const [busy, setBusy] = useState(null);
  const load = useCallback(() => api(`/api/usage/resets?account=${encodeURIComponent(account)}`).then(setResets, () => setResets(null)), [account]);
  useEffect(() => {
    load();
  }, [load]);
  if (!resets?.available || !resets.grants.length) return null;
  const fire = async (grantId) => {
    setBusy(grantId);
    try {
      await api("/api/usage/resets/claim", { method: "POST", body: { grantId, account } });
      toast.success(t("سقف Claude ریست شد؛ چت‌هایی که منتظر بودند ادامه می‌دهند."));
      await Promise.all([load(), onReset?.()]);
    } catch (e) {
      const code = e.body?.result || e.body?.error;
      toast.error(CLAUDE_RESET_ERRORS[code] || t("ریست انجام نشد ({reason})؛ کمی بعد دوباره امتحان کن.", { reason: e.body?.reason || e.message }));
      load();
    }
    setBusy(null);
  };
  return (
    <div className="space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {resets.grants.map((g) => (
          <span key={g.id} className="inline-flex items-center gap-1.5" title={g.label}>
            <ResetButton label={resetName(g)} count={g.usableNow ? g.left : 0} resetType={g.id} onFire={fire} busy={busy === g.id} />
            {g.endsAt ? <span className="text-muted-foreground">{t("تا {date}", { date: shortDate(g.endsAt) })}</span> : null}
          </span>
        ))}
      </div>
      {resets.grants.filter((g) => !g.usableNow && g.blocking.includes("seven_day")).map((g) => <div key={g.id} className="text-muted-foreground">{t("{name} تا وقتی سقف هفتگی پر است کار نمی‌کند.", { name: resetName(g) })}</div>)}
    </div>
  );
}

const RESET_ERRORS = { not_connected: () => t("برای ریست اول «ورود با Z.ai» را بزن."), no_reset_available: () => t("فرصت ریستی برای این پنجره نداری.") };

/**
 * Z.ai coding-plan credit, its reset cards and the account sign-in, inside the Z.ai engine's card.
 * `UsageRow` is the Claude card's own bar (Providers.jsx), so both engines read the same way.
 */
export function ZaiQuota({ UsageRow }) {
  const [zai, setZai] = useState(null);
  const [busy, setBusy] = useState(null); // "FIVE_HOUR" | "WEEK" | "signin" | null
  const poll = useRef(null);
  const load = useCallback(() => api("/api/usage/zai").then(setZai, () => setZai({ available: false, resets: { connected: false } })), []);
  const stop = useCallback(() => {
    clearInterval(poll.current);
    poll.current = null;
    setBusy((b) => (b === "signin" ? null : b));
  }, []);
  useEffect(() => {
    load();
    return () => clearInterval(poll.current);
  }, [load]);

  const signIn = async () => {
    if (poll.current) return;
    try {
      const { authorizeUrl } = await api("/api/auth/zai/start", { method: "POST" });
      window.open(authorizeUrl, "_blank", "noopener");
      setBusy("signin");
      poll.current = setInterval(async () => {
        const r = await api("/api/auth/zai/poll").catch(() => ({ status: "pending" }));
        if (r.status === "ready") {
          stop();
          toast.success(r.name ? t("وارد Z.ai شدی: {name}", { name: r.name }) : t("وارد Z.ai شدی"));
          load();
        } else if (r.status === "failed" || r.status === "idle") {
          stop();
          toast.error(t("ورود انجام نشد ({error})؛ دوباره «ورود با Z.ai» را بزن.", { error: r.error || t("نامعلوم") }));
        }
      }, 3_000);
    } catch (e) {
      toast.error(e.message);
    }
  };
  const signOut = async () => {
    stop();
    await api("/api/auth/zai", { method: "DELETE" }).catch((e) => toast.error(e.message));
    load();
  };
  const fire = async (resetType) => {
    setBusy(resetType);
    try {
      await api("/api/usage/zai/reset", { method: "POST", body: { resetType } });
      toast.success(t("ریست انجام شد"));
      await load();
    } catch (e) {
      toast.error(RESET_ERRORS[e.message]?.() || t("ریست انجام نشد ({error})؛ کمی بعد دوباره امتحان کن.", { error: e.message }));
    }
    setBusy(null);
  };

  const refresh = async () => {
    setBusy("refresh");
    await load();
    setBusy(null);
  };

  const resets = zai?.resets || { connected: false };
  return (
    <div className="space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <Gauge className="size-3.5" />
          {t("مصرف سهمیهٔ اشتراک")}
          {zai?.level ? <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium capitalize text-primary" dir="ltr">{zai.level}</span> : null}
        </span>
        <button
          type="button"
          onClick={refresh}
          disabled={!zai || busy === "refresh"}
          title={t("به‌روزرسانی سهمیه")}
          aria-label={t("به‌روزرسانی سهمیه")}
          className="press inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className={`size-3.5 ${!zai || busy === "refresh" ? "animate-spin" : ""}`} />
        </button>
      </div>
      {!zai ? null : zai.available ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {zai.rows.map((row) => (
            <div key={row.id} title={`${formatTokens(row.used)} / ${formatTokens(row.total)}`}>
              <UsageRow row={row} />
            </div>
          ))}
        </div>
      ) : (
        <div className="text-muted-foreground">
          {t("سهمیه از Z.ai خوانده نشد.")} {zai.reason ? <bdi dir="ltr">({zai.reason})</bdi> : null}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-2.5">
        {resets.connected ? (
          <>
            <ResetButton label={t("ریست ۵ ساعته")} count={resets.fiveHour ?? 0} resetType="FIVE_HOUR" onFire={fire} busy={busy === "FIVE_HOUR"} />
            <ResetButton label={t("ریست هفتگی")} count={resets.week ?? 0} resetType="WEEK" onFire={fire} busy={busy === "WEEK"} />
            <button type="button" className={`${button} ms-auto`} onClick={signOut}><LogOut className="size-3.5" /> {t("خروج از Z.ai")}</button>
          </>
        ) : busy === "signin" ? (
          <>
            <span className="text-muted-foreground">{t("منتظر تأیید در صفحهٔ Z.ai…")}</span>
            <button type="button" className={button} onClick={stop}>{t("انصراف")}</button>
          </>
        ) : (
          <>
            <span className="text-muted-foreground">{t("برای ریست سهمیه یک‌بار وارد حساب Z.ai شو.")}</span>
            <button type="button" className={button} onClick={signIn}><LogIn className="size-3.5" /> {t("ورود با Z.ai")}</button>
          </>
        )}
      </div>
      {resets.connected && resets.error ? <div className="mt-1 text-muted-foreground">{t("شمارش فرصت‌ها خوانده نشد ({error})؛ کمی بعد دوباره باز کن.", { error: resets.error })}</div> : null}
    </div>
  );
}
