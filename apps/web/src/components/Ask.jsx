import { useState } from "react";
import { Check, CircleHelp, ExternalLink, ListChecks, Loader2, Send } from "lucide-react";
import { askLink } from "../ask.js";
import { api, useRoute } from "../api.js";
import { holdReload } from "../new-version.js";
import { answerKey, useTouchPrimary } from "../touch.js";
import { isFallbackCard, isStepDownCard } from "../fallback.js";
import { locale, num, t, isRtl } from "../i18n.js";

// Card for the agent's ask_owner tool. While the tool call waits, the owner answers here and the
// run continues. If the run is already over, the same answer is sent as a follow-up message.
// The home-page board passes chatId/askId itself: an answer with an id settles exactly that
// question, and a 409 means it was answered elsewhere (no follow-up message, no duplicate run).
export function AskCard({ args = {}, result, isError, status, chatId: chatIdProp = null, askId: askIdProp = null, onDone = null }) {
  const routeChat = useRoute();
  const chatId = chatIdProp || routeChat;
  const options = Array.isArray(args.options) ? args.options.filter((o) => o?.label) : [];
  const stepDownCard = isStepDownCard(args);
  const stepDownClosed = Boolean(result?.answered || result?.duplicate || (result && !result.cancelled));
  const waiting = stepDownCard ? !stepDownClosed : (status?.type === "running" || result === undefined);
  const askId = askIdProp || (waiting ? args.askId || null : null);
  const answered = result?.answered ? result : null;
  const [selected, setSelected] = useState([]);
  const [text, setText] = useState("");
  const touch = useTouchPrimary();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(null);
  const [error, setError] = useState(null);
  // An approval asked during a plan names its step; a yes may cover the rest of that step (guard.mjs).
  const step = args.via === "guard" && args.step?.n ? args.step : null;
  const [restOfStep, setRestOfStep] = useState(false);

  async function submit(choice) {
    const picks = choice ? [choice] : selected;
    if (!picks.length && !text.trim()) return;
    setSending(true);
    setError(null);
    const releaseReload = holdReload();
    try {
      const response = await api(`/api/chats/${chatId}/answer`, {
        method: "POST",
        // stale: its question is over (stopped, timed out). The answer goes as a new message, never held
        // for the chain's next question, which may be a different one (review, 2026-10-15).
        body: { question: args.question, selected: picks, text: text.trim(), ...(askId ? { askId } : {}), ...(step && restOfStep ? { stepGrant: true } : {}), ...(!waiting && !askIdProp ? { stale: true } : {}) },
      });
      setSent(response.delivered === "tool" ? "tool" : response.delivered === "held" ? "held" : "message");
      onDone?.();
    } catch (caught) {
      if (askId && caught.status === 409) {
        setSent("gone");
        onDone?.();
      } else setError(caught.message);
    } finally {
      releaseReload();
      setSending(false);
    }
  }

  const toggle = (label) =>
    setSelected((current) => (current.includes(label) ? current.filter((l) => l !== label) : [...current, label]));

  // A plan-limit or step-down card: options only, and a closed one is not clickable.
  const planCard = isFallbackCard(args);
  const optionsOnly = planCard || stepDownCard;
  const closed = Boolean(answered) || sent || (optionsOnly && !waiting);
  const done = planCard && Array.isArray(args.done) ? args.done : [];
  return (
    <div className={`g-ask-card g-box my-2 rounded-lg border bg-card ${waiting && !closed ? (step ? "is-waiting border-warn/60" : "is-waiting border-primary/60") : ""}`}>
      {step ? (
        <button type="button" className="flex min-h-8 w-full items-center gap-1.5 rounded-t-lg border-b bg-warn/10 px-3 py-1.5 text-start pointer-coarse:min-h-11 text-xs font-medium text-warn-text hover:bg-warn/15" onClick={() => window.dispatchEvent(new Event("griffin:open-plan"))} title={t("باز کردن پلن")}>
          <ListChecks className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate" dir="auto">{t("گام {n} · {title}", { n: num(step.n), title: step.title })}{step.sub ? ` · ${step.sub}` : ""}</span>
        </button>
      ) : null}
      <div className="flex items-start gap-2 px-3 pt-2.5 text-sm">
        <CircleHelp className="g-ask-icon mt-0.5 size-4 shrink-0 text-primary" />
        <p className="min-w-0 flex-1 font-medium" dir="auto">{args.question}</p>
      </div>
      {typeof args.detail === "string" && args.detail && !args.via ? (
        <pre className="mx-3 mt-1.5 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-sans text-xs" dir="auto">{args.detail}</pre>
      ) : typeof args.detail === "string" && args.detail ? (
        <details className="mx-3 mt-1.5 text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">{t("جزئیات فنی")}</summary>
          <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono" dir="ltr">{args.detail}</pre>
        </details>
      ) : null}
      {askLink(args) && !closed ? (
        <a href={askLink(args)} target="_blank" rel="noopener noreferrer" className="press mx-3 mt-2 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs hover:bg-muted">
          <ExternalLink className="size-3.5" /> {t("باز کردن صفحهٔ ورود")}
        </a>
      ) : null}
      {done.length ? (
        <ul className="mx-3 mt-1.5 list-inside list-disc text-xs text-muted-foreground">
          {done.map((line, i) => (
            <li key={i} className="truncate" dir="ltr">{line}</li>
          ))}
          {args.doneMore > 0 ? <li className="list-none" dir={isRtl ? "rtl" : "ltr"}>{t("و {toLocaleString} کار دیگر", { toLocaleString: Number(args.doneMore).toLocaleString(locale) })}</li> : null}
        </ul>
      ) : null}

      {answered ? (
        <p className="flex items-center gap-2 px-3 pb-2.5 pt-1.5 text-sm text-muted-foreground" dir="auto">
          <Check className="g-ask-done size-4 shrink-0 text-ok" />
          {answered.answer}
        </p>
      ) : optionsOnly && !waiting && !sent ? (
        <p className="px-3 pb-2.5 pt-1.5 text-sm text-muted-foreground">{stepDownCard ? t("مدل اصلی برگشت یا مسیر عوض شد؛ این سؤال بسته شد.") : t("این سؤال بسته شد؛ مدل عوض نشد.")}</p>
      ) : sent ? (
        <p className="px-3 pb-2.5 pt-1.5 text-sm text-muted-foreground">
          {sent === "gone"
            ? t("این سؤال دیگر باز نیست (جای دیگری جواب گرفت).")
            : sent === "tool" ? t("پاسخ رسید؛ ادامه می‌دهد…") : sent === "held" ? t("پاسخ ثبت شد؛ همین که ایجنت به این سؤال برسد، ادامه می‌دهد.") : t("کار قبلاً تمام شده بود؛ پاسخ به‌عنوان پیام جدید فرستاده شد.")}
        </p>
      ) : (
        <div className="space-y-2 px-3 pb-3 pt-2">
          {!waiting ? (
            <p className="text-xs text-muted-foreground">
              {result?.answered === false || isError || result?.cancelled ? t("این سؤال بی‌جواب ماند؛ اگر جواب بدهی، به‌عنوان پیام جدید می‌رود.") : null}
            </p>
          ) : null}
          {step && waiting ? (
            <label className="flex min-h-8 items-center gap-2 text-xs text-muted-foreground pointer-coarse:min-h-11">
              <input type="checkbox" checked={restOfStep} onChange={(e) => setRestOfStep(e.target.checked)} className="size-4 accent-[var(--primary)] dark:[color-scheme:dark]" />
              {t("برای بقیهٔ همین گام دیگر نپرس")}
            </label>
          ) : null}
          {options.length ? (
            <div className="grid gap-1.5">
              {options.map((option) => {
                const active = selected.includes(option.label);
                return (
                  <button
                    key={option.label}
                    type="button"
                    disabled={sending}
                    onClick={() => (args.multiSelect ? toggle(option.label) : submit(option.label))}
                    aria-pressed={args.multiSelect ? active : undefined}
                    className={`min-w-0 rounded-md border px-3 py-2 text-start text-sm transition-colors pointer-coarse:min-h-11 ${
                      active ? "border-primary bg-primary/10 hover:bg-primary/15" : "hover:bg-muted/60"
                    }`}
                  >
                    <span className="flex items-start gap-2 font-medium" dir="auto">
                      {/* Multi-select: a checkbox on every option, so it reads as "pick several" before the first tap. */}
                      {args.multiSelect ? (
                        <span className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border ${active ? "border-primary bg-primary text-primary-foreground" : ""}`}>
                          {active ? <Check className="size-3" /> : null}
                        </span>
                      ) : null}
                      <span className="min-w-0 flex-1">{option.label}</span>
                    </span>
                    {option.description ? (
                      <span className="block text-xs text-muted-foreground" dir="auto">{option.description}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}
          {options.length > 0 && args.multiSelect ? (
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {selected.length
                ? t("{toLocaleString} گزینه انتخاب شد؛ برای فرستادن، دکمهٔ ارسال را بزن.", { toLocaleString: selected.length.toLocaleString(locale) })
                : t("می‌توانی چند گزینه انتخاب کنی؛ بعد دکمهٔ ارسال را بزن.")}
            </p>
          ) : null}
          {optionsOnly ? null : <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <textarea
              rows={1}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                const action = answerKey(touch, event);
                if (action === "send") {
                  event.preventDefault();
                  if (!sending) submit();
                }
              }}
              placeholder={options.length ? t("توضیح یا گزینهٔ دیگر…") : t("پاسخ…")}
              dir="auto"
              className="g-input max-h-40 min-h-9 min-w-0 flex-1 resize-none rounded-md border bg-background px-3 py-2 text-sm outline-none [field-sizing:content] focus:border-primary pointer-coarse:min-h-11"
            />
            <button
              type="submit"
              disabled={sending || (!text.trim() && !selected.length)}
              className="g-btn flex size-9 shrink-0 items-center !p-0 justify-center rounded-md bg-primary text-primary-foreground disabled:opacity-40 pointer-coarse:size-11"
              aria-label={t("ارسال پاسخ")}
            >
              {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4 rtl:-scale-x-100" />}
            </button>
          </form>}
          {error ? <p className="text-xs text-bad">{error}</p> : null}
        </div>
      )}
    </div>
  );
}
