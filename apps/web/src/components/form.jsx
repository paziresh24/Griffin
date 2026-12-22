// The one set of form controls (owner 2026-12-22: «هر فیلدی با یکی دیگه متفاوته اندازه و شکلش»): every
// field is a label, one control and at most one short line under it; every control has the same height
// (44 px on touch, 36 px from sm up), radius, padding, type size, focus ring, disabled and error look.
// Behaviour comes from the platform (input, select, datalist) or Radix; nothing here is a hand-made popup.
import { createContext, useContext, useId, useRef, useState } from "react";
import { ToggleGroup } from "radix-ui";
import { ChevronDown, Eye, EyeOff, KeyRound, Loader2, Plus, X } from "lucide-react";
import { Switch } from "./Switch.jsx";
import { Help } from "./SettingsParts.jsx";
import { isRtl, t } from "../i18n.js";
import { CONTEXT_PRESETS, formatTokenSize } from "../form-values.js";

const CONTROL =
  "g-field h-11 w-full min-w-0 rounded-lg border border-border bg-background px-3 text-sm text-foreground transition-colors placeholder:text-muted-foreground hover:border-foreground/25 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-bad aria-[invalid=true]:focus-visible:ring-bad/25 sm:h-9";

const FieldContext = createContext(null);

// An always-LTR field (URL, key, model id) turns right-to-left only while it is empty and its placeholder is
// Persian, so the hint reads joined and from the right instead of as broken letters from the left.
const RTL_TEXT = /[\u0590-\u08ff]/;
const ltrDir = (value, placeholder) => (value || !RTL_TEXT.test(String(placeholder || "")) ? "ltr" : "rtl");
const MONO = "font-mono text-[13px] placeholder:font-sans placeholder:text-sm";

/** Label, control, one short hint (or the error in its place). `help` = a «؟» beside the label for the long story. */
export function Field({ label, hint, error, help, action, group = false, className = "", children }) {
  const id = useId();
  const note = error || hint;
  const Label = group ? "span" : "label";
  return (
    <FieldContext.Provider value={{ id: group ? undefined : id, describedBy: note ? `${id}-note` : undefined, invalid: Boolean(error) }}>
      <div className={`min-w-0 space-y-1.5 ${className}`} {...(group ? { role: "group", "aria-labelledby": `${id}-label` } : {})}>
        {label || action ? (
          <div className="flex min-h-6 items-center gap-1">
            {label ? <Label id={`${id}-label`} {...(group ? {} : { htmlFor: id })} className="text-xs font-medium text-foreground/80">{label}</Label> : null}
            {help ? <Help title={label}>{help}</Help> : null}
            {action ? <span className="ms-auto">{action}</span> : null}
          </div>
        ) : null}
        {children}
        {note ? (
          <p id={`${id}-note`} role={error ? "alert" : undefined} className={`text-xs leading-5 ${error ? "text-bad" : "text-muted-foreground"}`}>{note}</p>
        ) : null}
      </div>
    </FieldContext.Provider>
  );
}

// The id/aria wiring a control takes from its Field (none outside one).
function useField(props) {
  const f = useContext(FieldContext);
  return {
    id: props.id || f?.id,
    "aria-describedby": props["aria-describedby"] || f?.describedBy,
    "aria-invalid": props["aria-invalid"] ?? (f?.invalid || undefined),
  };
}

/** Text in a field. `ltr`: a URL, a key, a model id — typed left to right in either language. */
export function TextInput({ ltr = false, mono = false, className = "", ...props }) {
  const wiring = useField(props);
  return <input type="text" dir={ltr ? ltrDir(props.value, props.placeholder) : props.value ? "auto" : undefined} spellCheck={ltr ? false : undefined} autoComplete="off" {...props} {...wiring} className={`${CONTROL} ${mono ? MONO : ""} ${className}`} />;
}

/** A secret: masked with an eye to check it, or — once one is stored — «saved» and a «replace» that opens the input. */
export function SecretInput({ value, onChange, saved = false, savedLabel, placeholder, className = "", ...props }) {
  const wiring = useField(props);
  const [show, setShow] = useState(false);
  const [replacing, setReplacing] = useState(false);
  if (saved && !replacing && !value) return <SavedSecret label={savedLabel} onReplace={() => setReplacing(true)} className={className} />;
  return (
    // The wrapper is always LTR (a key reads left to right) while the input flips for a Persian placeholder,
    // so the icons' room is physical (right), not logical.
    <div dir="ltr" className={`relative min-w-0 ${className}`}>
      <input
        type={show ? "text" : "password"}
        dir={ltrDir(value, placeholder ?? t("کلید را اینجا بچسبانید"))}
        autoComplete="off"
        spellCheck={false}
        autoFocus={replacing}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? t("کلید را اینجا بچسبانید")}
        {...props}
        {...wiring}
        className={`${CONTROL} ${MONO} ${saved ? "pr-20" : "pr-10"}`}
      />
      <span className="absolute inset-y-0 right-1 flex items-center gap-0.5">
        <IconButton label={show ? t("پنهان کردن") : t("نمایش")} onClick={() => setShow((v) => !v)}>
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </IconButton>
        {saved ? (
          <IconButton label={t("نگه داشتن کلید فعلی")} onClick={() => { onChange(""); setReplacing(false); }}>
            <X className="size-4" />
          </IconButton>
        ) : null}
      </span>
    </div>
  );
}

// A stored secret, never sent back to the page: that it exists, and a way to replace it.
function SavedSecret({ label, onReplace, className = "" }) {
  return (
    <div className={`flex h-11 min-w-0 items-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 ps-3 pe-1 text-sm sm:h-9 ${className}`}>
      <KeyRound className="size-4 shrink-0 text-ok" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-foreground/90">{label || t("ذخیره‌شده", { ctx: "secret" })}</span>
      <span className="font-mono text-xs tracking-widest text-muted-foreground" dir="ltr" aria-hidden>••••••</span>
      <Button size="sm" variant="ghost" onClick={onReplace}>{t("عوض کردن")}</Button>
    </div>
  );
}

/** Pick one of a known list. Native, so the keyboard, screen readers and phones get their own picker. */
export function Select({ value, onChange, options, ltr = false, className = "", ...props }) {
  const wiring = useField(props);
  return (
    <div dir={ltr ? "ltr" : undefined} className={`relative min-w-0 ${className}`}>
      <select value={value} onChange={(e) => onChange(e.target.value)} {...props} {...wiring} className={`${CONTROL} cursor-pointer appearance-none pe-9 ${ltr ? MONO : ""}`}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label ?? o.value}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
    </div>
  );
}

/**
 * Suggestions plus a value of your own: a text input with the platform's suggestion list and a chevron that
 * opens it. ponytail: native <datalist> (filters by what is typed, browser-drawn list); a cmdk + Popover
 * combobox when someone needs grouped or rich options.
 */
export function Combobox({ value, onChange, options, ltr = false, mono = false, className = "", ...props }) {
  const wiring = useField(props);
  const listId = `${useId()}-list`;
  const ref = useRef(null);
  const open = () => {
    try { ref.current?.focus(); ref.current?.showPicker?.(); } catch {}
  };
  return (
    <div dir={ltr ? "ltr" : undefined} className={`relative min-w-0 ${className}`}>
      <input ref={ref} type="text" list={listId} dir={ltr ? ltrDir(value, props.placeholder) : undefined} autoComplete="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} {...props} {...wiring} className={`${CONTROL} ${ltr ? "pr-9" : "pe-9"} ${mono ? MONO : ""} [&::-webkit-calendar-picker-indicator]:opacity-0`} />
      <button type="button" tabIndex={-1} onClick={open} disabled={props.disabled} aria-hidden className="absolute inset-y-0 end-0 flex w-9 items-center justify-center text-muted-foreground hover:text-foreground">
        <ChevronDown className="size-4" />
      </button>
      <datalist id={listId}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label && o.label !== o.value ? o.label : null}</option>)}
      </datalist>
    </div>
  );
}

/** Two to five short choices side by side (effort, region, harness). `full`: as wide as the field (true), or
 *  only on phones ("mobile") where five choices would not fit at their natural width. */
export function Segmented({ value, onChange, options, label, full = false, disabled = false }) {
  return (
    <ToggleGroup.Root
      type="single"
      dir={isRtl ? "rtl" : "ltr"}
      value={value}
      onValueChange={(v) => v && onChange(v)}
      aria-label={label}
      disabled={disabled}
      className={`${full === "mobile" ? "grid w-full sm:inline-flex sm:w-auto" : full ? "grid w-full" : "inline-flex max-w-full"} gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5`}
      style={full ? { gridTemplateColumns: `repeat(${options.length}, minmax(max-content, 1fr))` } : undefined}
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          title={o.title}
          className="press h-9.5 whitespace-nowrap rounded-md px-2 text-xs sm:px-3 font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs sm:h-7.5 sm:px-3"
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

/** An on/off setting as a row: what it does on one side, the switch on the other. */
export function SwitchRow({ label, hint, help, checked, onChange, disabled = false, busy = false }) {
  return (
    <div className="flex min-h-11 items-center gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <span className="text-sm text-foreground/90">{label}</span>
          {help ? <Help title={label}>{help}</Help> : null}
        </div>
        {hint ? <p className="text-xs leading-5 text-muted-foreground">{hint}</p> : null}
      </div>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} busy={busy} label={label} size="md" />
    </div>
  );
}

/** Rows of the same thing (keys, fallback endpoints, environment variables): each with a remove, one add under them. */
export function ListEditor({ items, onChange, render, blank, addLabel, removeLabel = t("حذف"), max = 50 }) {
  const patch = (i) => (next) => onChange(items.map((it, j) => (j === i ? { ...it, ...next } : it)));
  return (
    <div className="space-y-2">
      {items.map((item, i) => (
        <div key={i} className="flex items-start gap-2">
          <div className="min-w-0 flex-1">{render(item, patch(i), i)}</div>
          <IconButton label={removeLabel} tone="danger" onClick={() => onChange(items.filter((_, j) => j !== i))}>
            <X className="size-4" />
          </IconButton>
        </div>
      ))}
      {items.length < max ? (
        <Button size="sm" variant="ghost" icon={Plus} onClick={() => onChange([...items, typeof blank === "function" ? blank() : { ...blank }])}>
          {addLabel}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * API keys: one field, or (`multi`) a list that rotates on 429. With a stored key and nothing typed, a «saved»
 * row; «replace» opens the list, and whatever is typed replaces every stored key on save.
 */
export function KeyList({ keys, onChange, multi = false, saved = false, savedCount = 0, placeholder, label }) {
  const field = useContext(FieldContext);
  const [open, setOpen] = useState(false);
  if (saved && !open && !keys.some((k) => k.trim())) {
    const n = savedCount.toLocaleString(isRtl ? "fa-IR" : "en-US");
    return <SavedSecret label={savedCount > 1 ? t("{n} کلید ذخیره‌شده", { n }) : t("کلید ذخیره‌شده")} onReplace={() => { onChange([""]); setOpen(true); }} />;
  }
  const rows = keys.length ? keys : [""];
  const set = (i, v) => onChange(rows.map((k, j) => (j === i ? v : k)));
  const drop = (i) => {
    const next = rows.filter((_, j) => j !== i);
    onChange(next);
    if (!next.length) setOpen(false);
  };
  return (
    <div className="space-y-2">
      {rows.map((k, i) => (
        <div key={i} className="flex items-center gap-2">
          <SecretInput id={i && field?.id ? `${field.id}-${i}` : undefined} value={k} onChange={(v) => set(i, v)} placeholder={placeholder} aria-label={label} className="flex-1" autoFocus={open && i === rows.length - 1 && !k} />
          {rows.length > 1 || saved ? (
            <IconButton label={rows.length > 1 ? t("حذف") : t("نگه داشتن کلید فعلی")} tone="danger" onClick={() => drop(i)}>
              <X className="size-4" />
            </IconButton>
          ) : null}
        </div>
      ))}
      {multi ? (
        <Button size="sm" variant="ghost" icon={Plus} onClick={() => onChange([...rows, ""])}>
          {t("کلید دیگر (چرخش هنگام سقف)")}
        </Button>
      ) : null}
    </div>
  );
}

/** Environment variables an ACP agent signs in with: NAME and a secret value per row. */
export function EnvList({ rows, onChange, suggestions = [] }) {
  const missing = suggestions.filter((k) => !rows.some((r) => r.key === k));
  return (
    <div className="space-y-2">
      <ListEditor
        items={rows}
        onChange={onChange}
        blank={{ key: "", value: "" }}
        addLabel={t("متغیر دیگر")}
        render={(row, patch) => (
          <div className="grid gap-2 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
            <TextInput ltr mono value={row.key} onChange={(e) => patch({ key: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "") })} placeholder="OPENAI_API_KEY" aria-label={t("نام متغیر")} />
            <SecretInput value={row.value} onChange={(v) => patch({ value: v })} placeholder={t("مقدار")} aria-label={t("مقدار {name}", { name: row.key || t("متغیر") })} />
          </div>
        )}
      />
      {missing.length ? (
        <div className="flex flex-wrap gap-1.5">
          {missing.map((k) => (
            <button key={k} type="button" onClick={() => onChange([...rows, { key: k, value: "" }])} dir="ltr" className="press h-8 rounded-md border border-border bg-muted/40 px-2 font-mono text-[11px] text-muted-foreground hover:border-primary/40 hover:text-foreground">
              + {k}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const BUTTON = {
  primary: "bg-primary text-primary-foreground shadow-xs hover:opacity-95",
  secondary: "border border-border bg-background text-foreground hover:bg-muted",
  ghost: "text-foreground/80 hover:bg-muted hover:text-foreground",
  danger: "text-muted-foreground hover:bg-bad/10 hover:text-bad",
};
const SIZE = { md: "h-11 px-4 text-sm sm:h-9", sm: "h-11 px-3 text-xs sm:h-8 sm:px-2.5" };

/** The button's look, for a link that acts as one (an «open the sign-in page» anchor). */
export const buttonClass = (variant = "secondary", size = "md") =>
  `press inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50 ${BUTTON[variant]} ${SIZE[size]}`;

/** The button. One `primary` per region; `busy` swaps the icon for a spinner and blocks a second press. */
export function Button({ variant = "secondary", size = "md", icon: Icon, busy = false, className = "", children, ...props }) {
  return (
    <button type="button" {...props} disabled={props.disabled || busy} className={`${buttonClass(variant, size)} ${className}`}>
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : Icon ? <Icon className="size-4" aria-hidden /> : null}
      {children}
    </button>
  );
}

/** A square icon-only button with its name for screen readers. */
export function IconButton({ label, tone = "muted", className = "", children, ...props }) {
  return (
    <button type="button" aria-label={label} title={label} {...props} className={`press inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-50 sm:size-8 ${tone === "danger" ? "hover:bg-bad/10 hover:text-bad" : "hover:bg-muted hover:text-foreground"} ${className}`}>
      {children}
    </button>
  );
}

/** A titled block of fields. `collapsible`: folded under its title (native details), `open` by default when asked. */
export function Section({ title, aside, collapsible = false, open = false, children }) {
  const body = <div className="grid gap-4 sm:grid-cols-2">{children}</div>;
  if (collapsible) {
    return (
      <details open={open} className="group/sec rounded-xl border border-border/70 bg-card">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
          <ChevronDown className="size-4 text-muted-foreground transition-transform group-not-open/sec:-rotate-90 rtl:group-not-open/sec:rotate-90" aria-hidden />
          {title}
          {aside ? <span className="ms-auto text-xs font-normal text-muted-foreground">{aside}</span> : null}
        </summary>
        <div className="border-t border-border/60 p-4">{body}</div>
      </details>
    );
  }
  return (
    <section className="rounded-xl border border-border/70 bg-card">
      <h4 className="flex min-h-11 items-center gap-2 border-b border-border/60 px-4 text-sm font-semibold">
        {title}
        {aside ? <span className="ms-auto text-xs font-normal text-muted-foreground">{aside}</span> : null}
      </h4>
      <div className="p-4">{body}</div>
    </section>
  );
}

/** A Section child that spans both columns. */
export const Wide = ({ children, className = "" }) => <div className={`min-w-0 sm:col-span-2 ${className}`}>{children}</div>;

let zones = null;
/** Every IANA zone the browser knows (the server checks with the same Intl), for a time-zone Combobox. */
export const timeZoneOptions = () => (zones ||= (() => { try { return Intl.supportedValuesOf("timeZone").map((value) => ({ value })); } catch { return []; } })());
/** A context-window Combobox's list: the engine's own number first, then the usual sizes. */
export const contextOptions = () => [{ value: t("خودکار (از موتور)") }, ...CONTEXT_PRESETS.map((n) => ({ value: formatTokenSize(n) }))];
