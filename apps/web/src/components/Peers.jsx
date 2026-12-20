import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { Switch as UiSwitch } from "./Switch.jsx";
import { ArrowRight, Check, ChevronLeft, Copy, KeyRound, Loader2, Menu, MessageSquare, Plus, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { api, navigate, useChats, usePeerRoute } from "../api.js";
import { BRAND } from "../brand.js";
import { locale, num, t } from "../i18n.js";
import { clockLabel, exactTime } from "../elapsed.js";
import { NetworkSection } from "./Network.jsx";
import { activeClients, initial, lastSeen, openAgents, peerList, taskTitle } from "../peers-list.js";
import { useLook } from "../ui-prefs.js";
import { NovaMascot } from "./NovaMascot.jsx";
import { askConfirm } from "../dialog.jsx";
import { EmptyState } from "./MotionPrimitives.jsx";
import { copyText } from "../copy.js";

// External agents (MCP now, A2A later): a short list of colleagues (peers-list.js); a row opens
// what that colleague's agent asked for, what it may use and its device tokens. The agents' network
// and the irreversible-call audit are tabs of their own.

const MCP_URL = `${window.location.origin}/mcp`;
const input = "w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary";

const time = (iso) => (iso ? new Date(iso).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : "—");
const ago = (iso) => (iso ? clockLabel(iso) : t("هرگز"));

const TASK_STATE = {
  submitted: ["bg-muted-foreground", t("در صف")],
  working: ["bg-signal animate-pulse", t("در حال کار")],
  "input-required": ["bg-warn", t("منتظر جواب")],
  completed: ["bg-ok", t("تمام")],
  failed: ["bg-bad", t("خطا")],
  canceled: ["bg-muted-foreground", t("لغو")],
  rejected: ["bg-bad", t("رد", { ctx: "status" })],
};

const DECISION = {
  approved: ["text-ok", t("تأیید شد")],
  denied: ["text-bad", t("تأیید نشد")],
  refused: ["text-warn", t("رد (مسیر ایجنت همکار)")],
  blocked: ["text-bad", t("مسدود (مخرب)")],
};

// What each tab is for, in words anyone reads (owner 2026-10-20: «قابل فهم برای همه نیست»).
const TABS = [
  { id: "chats", label: t("گفتگوها"), hint: t("همهٔ گفتگوها و کارهایی که ایجنت‌های همکاران روی این نصب باز کرده‌اند — هر کار در گفتگوی مستقل خودش.") },
  { id: "people", label: t("از ما کار می‌خواهند"), hint: t("دستیار هر همکار با کلید خودش از ما کار می‌خواهد. روی هر همکار بزنید: کارهایی که خواسته، به چه چیزهایی دسترسی دارد، و دستگاه‌هایش.") },
  { id: "network", label: t("صدا زدن با @"), hint: t("به دستیار همکاران کار بسپارید: در هر گفتگو اسمشان را با @ بنویسید؛ کار همان‌جا جلو می‌رود و جوابشان در همان گفتگو می‌آید.") },
  { id: "audit", label: t("کارهای برگشت‌ناپذیر"), hint: t("هر بار که دستیاری خواست کاری برگشت‌ناپذیر بکند: چه کسی، چه کاری، و نتیجه.") },
];

export function PeersPage({ onBack, onMenu = null }) {
  const nova = useLook() === "nova";
  const { chats: allChats } = useChats();
  const peerChats = useMemo(() => (allChats || []).filter((c) => c.source === "peer" && !c.archived), [allChats]);
  const [data, setData] = useState(null);
  const [adding, setAdding] = useState(false);
  // Default to «گفتگوها» on mobile so peer-agent chats are immediately visible with 1 tap!
  const [tab, setTab] = useState(() => (typeof window !== "undefined" && window.innerWidth < 768 ? "chats" : "people"));
  const [query, setQuery] = useState("");
  const openId = usePeerRoute();
  const setOpenId = (id) => {
    window.location.hash = id ? `/peers/${id}` : "/peers";
  };

  const load = useCallback(() => {
    api("/api/peers").then(setData, (e) => toast.error(e.message));
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  const users = data?.users || [];
  const opened = openId ? users.find((u) => u.id === openId) : null;
  if (opened) {
    return (
      <Page>
        <PeerDetail user={opened} defaults={data?.defaultMessages || {}} onChange={load} onBack={() => setOpenId(null)} />
      </Page>
    );
  }
  const { on, off } = peerList(users, query);

  return (
    <Page>
      <div className="mb-4 flex items-center gap-2">
        {onMenu ? (
          <button type="button" onClick={onMenu} className="press inline-flex size-9 items-center justify-center rounded-lg hover:bg-muted md:hidden" aria-label={t("منو")}>
            <Menu className="size-4" />
          </button>
        ) : null}
        <button type="button" onClick={onBack} data-back="" className="press inline-flex size-9 items-center justify-center rounded-lg hover:bg-muted" aria-label={t("بازگشت")}>
          <ArrowRight className="rtl-mirror size-4" />
        </button>
        <h1 className="text-lg font-semibold">{t("ایجنت‌های همکاران")}</h1>
        {tab === "people" ? (
          <button type="button" onClick={() => setAdding((v) => !v)} className="press ms-auto inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground shadow-sm hover:opacity-95">
            <Plus className="size-4" /> {t("همکار جدید")}
          </button>
        ) : null}
      </div>

      <div role="tablist" className="g-nova-tabs-bar mb-4 flex gap-1 overflow-x-auto rounded-xl bg-muted/60 p-1 text-sm">
        {TABS.map((tb) => (
          <button key={tb.id} type="button" role="tab" aria-selected={tab === tb.id} onClick={() => setTab(tb.id)} className={`press flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 transition-colors ${tab === tb.id ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
            {tb.label}
            {tb.id === "chats" && peerChats.length ? <span className="ms-1.5 rounded-full bg-primary/12 px-1.5 py-px text-[10px] font-medium tabular-nums text-primary">{peerChats.length.toLocaleString(locale)}</span> : null}
          </button>
        ))}
      </div>
      <p className="-mt-2 mb-4 text-sm leading-6 text-muted-foreground">
        {TABS.find((tb) => tb.id === tab)?.hint}
        {tab === "people" ? t(" هر دستیار فقط ابزارهایی را دارد که شما باز کرده‌اید و کار برگشت‌ناپذیر بدون تأیید شما در {name} انجام نمی‌شود.", { name: BRAND.name }) : ""}
      </p>

      {tab === "chats" ? (
        <PeerChats chats={peerChats} query={query} setQuery={setQuery} />
      ) : tab === "network" ? <NetworkSection /> : tab === "audit" ? <Audit /> : (
        <>
          {adding ? <NewPeer onDone={() => { setAdding(false); load(); }} /> : null}
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("جست‌وجوی همکار")} className={`${input} ps-9`} />
          </div>
          {!data ? (
            <div className="flex justify-center py-10"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
          ) : on.length || off.length ? (
            <>
              <PeerRows users={on} onOpen={setOpenId} />
              {off.length ? (
                <details className="mt-4">
                  <summary className="cursor-pointer text-sm text-muted-foreground">{t("غیرفعال ({toLocaleString})", { toLocaleString: off.length.toLocaleString("fa-IR") })}</summary>
                  <div className="mt-2"><PeerRows users={off} onOpen={setOpenId} /></div>
                </details>
              ) : null}
            </>
          ) : (
            <div className="g-nova-empty flex flex-col items-center gap-2.5 rounded-xl border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
              {nova ? <NovaMascot size={46} mood="curious" /> : null}
              <p>{query ? t("همکاری با این نام نیست.") : t("هنوز ایجنتی از همکاران تعریف نشده.")}</p>
            </div>
          )}
        </>
      )}
    </Page>
  );
}

// The colleagues' chats (~18.5k on the maintainer's install, audit 12-17): the ones at work or waiting
// first, then newest; drawn a page at a time («بیشتر» adds the next page) so the tab never renders
// thousands of rows; the search runs on a deferred copy of the box so typing stays smooth.
const PEER_CHATS_PAGE = 60;
const peerChatRank = (c) => (c.runStatus === "running" ? 0 : c.waitingForOwner ? 1 : 2);
const peerChatTime = (c) => Date.parse(c.updatedAt) || Number(c.updatedAt) || 0;
function PeerChats({ chats, query, setQuery }) {
  const [limit, setLimit] = useState(PEER_CHATS_PAGE);
  const q = useDeferredValue(query.trim().toLowerCase());
  useEffect(() => setLimit(PEER_CHATS_PAGE), [q]);
  const list = useMemo(() => {
    const hit = q ? chats.filter((c) => `${c.title || ""} ${c.ownerLabel || ""} ${c.caller || ""}`.toLowerCase().includes(q)) : chats;
    return [...hit].sort((a, b) => peerChatRank(a) - peerChatRank(b) || peerChatTime(b) - peerChatTime(a));
  }, [chats, q]);
  const shown = list.slice(0, limit);
  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("جست‌وجو در گفتگوهای همکاران…")} className={`${input} ps-9`} />
      </div>
      {shown.length ? (
        <>
          <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
            {shown.map((c) => <PeerChatRow key={c.id} chat={c} />)}
          </ul>
          {list.length > shown.length ? (
            <button type="button" onClick={() => setLimit((n) => n + PEER_CHATS_PAGE * 2)} className="press flex h-10 w-full items-center justify-center rounded-xl border bg-card text-sm text-muted-foreground hover:bg-muted hover:text-foreground">
              {t("نمایش بیشتر ({shown} از {all})", { shown: shown.length.toLocaleString(locale), all: list.length.toLocaleString(locale) })}
            </button>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={MessageSquare}
          title={q ? t("گفتگویی با این جست‌وجو پیدا نشد.") : t("فعلاً گفتگوی بازی از ایجنت‌های همکاران نیست.")}
          hint={t("هر کار جدید از سمت ایجنت همکاران به‌صورت خودکار در یک گفتگوی جدا همین‌جا ظاهر می‌شود.")}
        />
      )}
    </div>
  );
}

const PeerChatRow = memo(function PeerChatRow({ chat: c }) {
  return (
    <li>
      <button type="button" onClick={() => navigate(c.id)} className="press flex w-full items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-muted/45">
        <span className="relative flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-xs font-semibold text-primary">
          {initial(c.ownerLabel || c.title || "?")}
          {c.runStatus === "running" ? <span className="absolute -end-0.5 -top-0.5 size-2.5 animate-pulse rounded-full bg-signal ring-2 ring-card" /> : c.waitingForOwner ? <span className="absolute -end-0.5 -top-0.5 size-2.5 rounded-full bg-warn ring-2 ring-card" /> : null}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" dir="auto">{c.title || t("گفتگوی همکار")}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="truncate">{c.ownerLabel || c.caller}</span>
            <span>·</span>
            <span className="tabular-nums">{ago(c.updatedAt)}</span>
            {c.runStatus === "running" ? <span className="rounded-full bg-signal/12 px-1.5 py-px text-[10px] font-medium text-signal">{t("در حال کار")}</span> : null}
            {c.waitingForOwner ? <span className="rounded-full bg-warn/15 px-1.5 py-px text-[10px] font-medium text-warn">{t("منتظر تأیید")}</span> : null}
          </p>
        </div>
        <ChevronLeft className="rtl-mirror size-4 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
});

const Page = ({ children }) => (
  <div className="scrollbar-thin h-full overflow-y-auto">
    <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-4 sm:px-6">{children}</div>
  </div>
);

function PeerRows({ users, onOpen }) {
  if (!users.length) return null;
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      {users.map((u) => {
        const seen = lastSeen(u);
        const devices = activeClients(u).length;
        return (
          <button key={u.id} type="button" onClick={() => onOpen(u.id)} className="press flex w-full items-center gap-3 border-b px-3 py-2.5 text-start last:border-b-0 hover:bg-muted/60">
            <span className={`flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-medium ${u.enabled ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground"}`}>{initial(u.label || u.id)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium" dir="auto">{u.label}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {seen ? <>{t("آخرین فعالیت")} <span title={exactTime(seen)}>{ago(seen)}</span></> : t("هنوز وصل نشده")}
                {" · "}
                {devices ? t("{toLocaleString} دستگاه", { toLocaleString: devices.toLocaleString("fa-IR") }) : t("بدون دستگاه فعال")}
              </span>
            </span>
            <ChevronLeft className="rtl-mirror size-4 shrink-0 text-muted-foreground" />
          </button>
        );
      })}
    </div>
  );
}

function Audit() {
  const [approvals, setApprovals] = useState(null);
  useEffect(() => {
    api("/api/approvals?limit=40").then((r) => setApprovals(r.approvals || []), () => setApprovals([]));
  }, []);
  if (!approvals) return <div className="flex justify-center py-10"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>;
  return (
    <>
      {approvals.length ? (
        <div className="overflow-hidden rounded-xl border bg-card">
          {approvals.map((a) => {
            const [color, label] = DECISION[a.decision] || ["", a.decision];
            return (
              <div key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-xs last:border-b-0">
                <span className="text-muted-foreground">{time(a.at)}</span>
                <span className="ltr font-mono">{a.tool}</span>
                <span className="text-muted-foreground">{t("به درخواست {caller}", { caller: a.caller })}</span>
                <span className={`ms-auto font-medium ${color}`}>{label}</span>
                {a.chat_id ? <button type="button" onClick={() => navigate(a.chat_id)} className="text-primary hover:underline">{t("گفتگو")}</button> : null}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("موردی ثبت نشده.")}</p>
      )}
    </>
  );
}

function NewPeer({ onDone }) {
  const [form, setForm] = useState({ id: "", label: "" });
  const [busy, setBusy] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api("/api/peers", { method: "POST", body: form });
      toast.success(t("ایجنت همکار ساخته شد؛ سهمیهٔ پیش‌فرضِ فقط‌خواندنی گرفت."));
      onDone();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="mb-4 grid gap-2 rounded-xl border bg-card p-3 sm:grid-cols-[1fr_1fr_auto]">
      <input value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} required placeholder={t("شناسه (مثل ali-ahmadi)")} className={`ltr ${input}`} />
      <input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder={t("نام (مثل آقای رضایی)")} className={input} />
      <button type="submit" disabled={busy} className="press rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">{t("ساخت")}</button>
    </form>
  );
}

const SECTIONS = [
  { id: "work", label: t("کارها") },
  { id: "access", label: t("دسترسی") },
  { id: "devices", label: t("دستگاه‌ها") },
];

function PeerDetail({ user, defaults, onChange, onBack }) {
  const [section, setSection] = useState("work");
  const [issued, setIssued] = useState(null);
  const toggle = (enabled) =>
    api(`/api/peers/${user.id}`, { method: "PATCH", body: { enabled } }).then(onChange, (e) => toast.error(e.message));
  const devices = activeClients(user).length;
  const agents = openAgents(user);
  const seen = lastSeen(user);

  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <button type="button" onClick={onBack} className="press flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-muted" aria-label={t("بازگشت به فهرست")}>
          <ArrowRight className="rtl-mirror size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold" dir="auto">{user.label}</h1>
          <p className="truncate text-xs text-muted-foreground">
            {seen ? <>{t("آخرین فعالیت")} <span title={exactTime(seen)}>{ago(seen)}</span></> : t("هنوز وصل نشده")}
            {t(" · {toLocaleString} دستگاه · {toLocaleString2} ایجنت باز", { toLocaleString: devices.toLocaleString("fa-IR"), toLocaleString2: agents.toLocaleString("fa-IR") })}
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          {user.enabled ? t("فعال") : t("غیرفعال")}
          <UiSwitch
            checked={user.enabled}
            onCheckedChange={toggle}
            label={t("فعال")}
            size="md"
          />
        </label>
      </div>

      <div role="tablist" className="g-nova-tabs-bar mb-4 flex gap-1 overflow-x-auto rounded-xl bg-muted/60 p-1 text-sm">
        {SECTIONS.map((s) => (
          <button key={s.id} type="button" role="tab" aria-selected={section === s.id} onClick={() => setSection(s.id)} className={`press flex-1 rounded-lg px-3 py-1.5 ${section === s.id ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
            {s.label}
          </button>
        ))}
      </div>

      {section === "work" ? <PeerWork userId={user.id} label={user.label} /> : section === "access" ? (
        <>
          <p className="mb-2 text-xs text-muted-foreground">{t("این همکار به همهٔ ایجنت‌ها کار می‌دهد و ایجنت با همهٔ ابزارهایش جوابش را می‌دهد؛ کار برگشت‌ناپذیر و دست‌زدن به مالِ کس دیگر فقط با تأیید شما. اینجا فقط مدل و سقف مصرف (اختیاری). حداکثر ۲ درخواست باز در هر ایجنت.")}</p>
          <div className="space-y-2">
            {user.quotas.map((q) => <QuotaRow key={q.agent} userId={user.id} quota={q} defaults={defaults} onChange={onChange} />)}
          </div>
        </>
      ) : (
        <>
          <p className="mb-2 text-xs text-muted-foreground">{t("هر دستگاه (لپ‌تاپ، سرور، ایجنت) توکن جدای خودش را دارد؛ با باطل کردن یکی بقیه کار می‌کنند. وصل شدن از نشانی")} <span className="ltr font-mono">{MCP_URL}</span></p>
          <div className="space-y-1">
            {user.clients.map((c) => <ClientRow key={c.id} userId={user.id} client={c} onChange={onChange} />)}
          </div>
          {issued ? <IssuedToken token={issued} onClose={() => setIssued(null)} /> : <NewClient userId={user.id} onIssued={(t) => { setIssued(t); onChange(); }} />}
          <StatusLink userId={user.id} />
        </>
      )}
    </>
  );
}

// What the colleague's agent asked for, and its raw MCP calls behind a fold (for debugging).
function PeerWork({ userId, label }) {
  const [tasks, setTasks] = useState(null);
  const [calls, setCalls] = useState(null);
  useEffect(() => {
    api(`/api/peers/${userId}/tasks`).then((r) => setTasks(r.tasks), () => setTasks([]));
    api(`/api/peers/${userId}/calls`).then((r) => setCalls(r.calls), () => setCalls([]));
  }, [userId]);
  if (tasks === null) return <div className="flex justify-center py-10"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>;
  return (
    <>
      {tasks.length ? (
        <div className="overflow-hidden rounded-xl border bg-card">
          {tasks.slice(0, 20).map((t) => {
            const [dot, label] = TASK_STATE[t.state] || ["bg-muted-foreground", t.state];
            return (
              <button key={t.id} type="button" onClick={() => navigate(t.chatId)} className="press flex w-full items-center gap-2 border-b px-3 py-2 text-start text-sm last:border-b-0 hover:bg-muted/60">
                <span className={`size-2 shrink-0 rounded-full ${dot}`} />
                <span className="min-w-0 flex-1 truncate" dir="auto">{taskTitle(t.title, label) || t.id}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{label} · <span title={exactTime(t.updatedAt)}>{ago(t.updatedAt)}</span></span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="rounded-xl border bg-card px-4 py-6 text-center text-sm text-muted-foreground">{t("هنوز کاری نخواسته.")}</p>
      )}
      {calls?.length ? (
        <details className="mt-4 text-xs">
          <summary className="cursor-pointer text-muted-foreground">{t("جزئیات فنی: آخرین تماس‌های MCP ({toLocaleString})", { toLocaleString: calls.length.toLocaleString("fa-IR") })}</summary>
          <div className="mt-2 space-y-1">
            {calls.slice(0, 15).map((c) => (
              <div key={c.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5">
                <span className={`mt-1 size-2 shrink-0 rounded-full ${c.outcome === "ok" ? "bg-ok" : "bg-bad"}`} />
                <div className="min-w-0 flex-1">
                  <span className="ltr inline-block font-mono">{c.tool || c.method}{c.arg_keys ? `(${c.arg_keys})` : ""}</span>
                  {c.detail ? <div className="ltr truncate text-start text-muted-foreground" title={c.detail}>{c.detail}</div> : null}
                </div>
                <span className="shrink-0 text-muted-foreground" title={exactTime(c.at)}>{ago(c.at)}</span>
              </div>
            ))}
            {calls.every((c) => c.method !== "tools/call") ? (
              <p className="rounded-lg bg-muted/60 px-2 py-1.5 text-muted-foreground">{t("ایجنتش فقط وصل شده و فهرست ابزار گرفته و هیچ‌وقت ابزاری صدا نزده؛ یعنی مشکل سمت کلاینت اوست، نه {name}.", { name: BRAND.name })}</p>
            ) : null}
          </div>
        </details>
      ) : null}
    </>
  );
}

function ClientRow({ userId, client, onChange }) {
  const revoked = Boolean(client.revoked_at);
  const expired = client.expires_at && new Date(client.expires_at) < new Date();
  const revoke = async () => {
    if (!(await askConfirm(t("توکن «{label}» باطل شود؟ آن دستگاه دیگر وصل نمی‌شود.", { label: client.label })))) return;
    try {
      await api(`/api/peers/${userId}/clients/${client.id}`, { method: "DELETE" });
      onChange();
    } catch (e) {
      toast.error(e.message);
    }
  };
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/40 px-3 py-2 text-xs ${revoked || expired ? "opacity-50" : ""}`}>
      <KeyRound className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate" dir="auto">{client.label}</span>
      <span className="text-muted-foreground" title={exactTime(client.last_used_at)}>{t("آخرین اتصال: {when}", { when: ago(client.last_used_at) })}</span>
      {client.expires_at ? <span className="text-muted-foreground">{t("انقضا: {when}", { when: time(client.expires_at) })}</span> : null}
      {revoked ? (
        <span className="text-bad">{t("باطل‌شده")}</span>
      ) : expired ? (
        <span className="text-bad">{t("منقضی")}</span>
      ) : (
        <button type="button" onClick={revoke} className="press flex items-center gap-1 rounded-full px-2 py-0.5 text-bad hover:bg-bad/10">
          <Trash2 className="size-3.5" /> {t("ابطال")}
        </button>
      )}
    </div>
  );
}

function NewClient({ userId, onIssued }) {
  const [label, setLabel] = useState("");
  const [ttl, setTtl] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      const r = await api(`/api/peers/${userId}/clients`, { method: "POST", body: { label, ...(ttl ? { ttlDays: Number(ttl) } : {}) } });
      setLabel("");
      onIssued(r.token);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="mt-2 grid grid-cols-[1fr_auto_auto] gap-2">
      <input value={label} onChange={(e) => setLabel(e.target.value)} required placeholder={t("دستگاه جدید (مثل لپ‌تاپ)")} className={`${input} min-w-0 py-1.5`} />
      <select value={ttl} onChange={(e) => setTtl(e.target.value)} className="rounded-lg border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary">
        <option value="">{t("بدون انقضا")}</option>
        <option value="30">{t("{n} روز", { n: num(30) })}</option>
        <option value="90">{t("{n} روز", { n: num(90) })}</option>
        <option value="1">{t("{n} روز (آزمایشی)", { n: num(1) })}</option>
      </select>
      <button type="submit" disabled={busy} className="press rounded-lg border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50">{t("توکن")}</button>
    </form>
  );
}

function IssuedToken({ token, onClose }) {
  const command = `claude mcp add --transport http griffin ${MCP_URL} --header "Authorization: Bearer ${token}"`;
  const copy = async (text) => {
    if (await copyText(text)) toast.success(t("کپی شد"));
    else toast.error(t("کپی نشد"));
  };
  return (
    <div className="mt-2 rounded-lg border border-warn/50 bg-warn/10 p-3 text-xs">
      <div className="mb-2 flex items-center gap-2">
        <span className="font-medium">{t("توکن فقط همین یک‌بار نمایش داده می‌شود.")}</span>
        <button type="button" onClick={onClose} className="ms-auto rounded p-1 hover:bg-muted" aria-label={t("بستن")}><X className="size-3.5" /></button>
      </div>
      <div className="ltr flex items-center gap-2 rounded bg-background px-2 py-1.5 font-mono">
        <span className="min-w-0 flex-1 truncate">{token}</span>
        <button type="button" onClick={() => copy(token)} className="rounded p-1 hover:bg-muted" aria-label={t("کپی توکن")}><Copy className="size-3.5" /></button>
      </div>
      <div className="ltr mt-2 flex items-center gap-2 rounded bg-background px-2 py-1.5 font-mono">
        <span className="min-w-0 flex-1 truncate">{command}</span>
        <button type="button" onClick={() => copy(command)} className="rounded p-1 hover:bg-muted" aria-label={t("کپی دستور")}><Copy className="size-3.5" /></button>
      </div>
      <p className="mt-2 text-muted-foreground">{t("توکن را در مدیر رمزهای همان همکار بگذار، نه در پیام.")}</p>
    </div>
  );
}

// The editable limits of one agent for a colleague, as form strings (empty cap = no cap).
const limitsForm = (q) => ({
  model: q.model || "",
  models: (q.models || []).join(", "),
  hourly: q.budget?.hourly ?? "",
  daily: q.budget?.daily ?? "",
  overBudget: q.messages?.overBudget || "",
  unavailable: q.messages?.unavailable || "",
});
const compact = (n) => {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
};
const WINDOW_NAME = { hourly: t("یک ساعت"), daily: t("۲۴ ساعت") };

// One token window as a bar: ok, warn from 80%, bad at the cap; grey without a cap.
function UsageMeter({ window, used, limit }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const tone = !limit ? "bg-muted-foreground/40" : pct >= 100 ? "bg-bad" : pct >= 80 ? "bg-warn" : "bg-ok";
  return (
    <div className="min-w-0 flex-1">
      <div className="mb-0.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>{WINDOW_NAME[window]}</span>
        <span className="ltr font-mono">{compact(used)} / {limit ? compact(limit) : t("بی‌سقف")}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${limit ? Math.max(pct, used ? 2 : 0) : 0}%` }} />
      </div>
    </div>
  );
}

function QuotaRow({ userId, quota, defaults, onChange }) {
  const [editing, setEditing] = useState(false);
  const [limits, setLimits] = useState(() => limitsForm(quota));
  useEffect(() => setLimits(limitsForm(quota)), [quota]);
  const field = (key) => ({ value: limits[key], onChange: (e) => setLimits({ ...limits, [key]: e.target.value }) });

  const save = async () => {
    try {
      const body = {
        agent: quota.agent,
        model: limits.model.trim() || null,
        models: limits.models.split(/[\s,،]+/).filter(Boolean), // i18n-ignore (Persian comma)
        budget: { hourly: String(limits.hourly).trim() || null, daily: String(limits.daily).trim() || null },
        messages: { overBudget: limits.overBudget, unavailable: limits.unavailable },
      };
      await api(`/api/peers/${userId}/quota`, { method: "PUT", body });
      setEditing(false);
      onChange();
    } catch (e) {
      toast.error(e.message);
    }
  };

  return (
    <div className="rounded-lg bg-muted/40 px-3 py-2">
      <div className="mb-1 flex items-center gap-2 text-xs">
        <span className="font-medium">{quota.label}</span>
        {editing ? (
          <span className="ms-auto flex gap-1">
            <button type="button" onClick={save} className="press flex items-center gap-1 rounded-full bg-primary px-2.5 py-0.5 text-primary-foreground"><Check className="size-3.5" /> {t("ذخیره")}</button>
            <button type="button" onClick={() => { setLimits(limitsForm(quota)); setEditing(false); }} className="press rounded-full px-2.5 py-0.5 hover:bg-muted">{t("انصراف")}</button>
          </span>
        ) : (
          <button type="button" onClick={() => setEditing(true)} className="press ms-auto rounded-full px-2.5 py-0.5 text-primary hover:bg-muted">{t("ویرایش")}</button>
        )}
      </div>
      {!editing ? (
        <>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            {t("مدل:")} <span className="ltr font-mono">{quota.model || t("پیش‌فرض ایجنت")}</span>
            {quota.models?.length ? <> · {t("مجاز:")} <span className="ltr font-mono">{quota.models.join(", ")}</span></> : null}
          </p>
          <div className="mt-1.5 flex gap-4">
            <UsageMeter window="hourly" used={quota.usage?.hourly || 0} limit={quota.budget?.hourly} />
            <UsageMeter window="daily" used={quota.usage?.daily || 0} limit={quota.budget?.daily} />
          </div>
        </>
      ) : null}
      {editing ? (
        <div className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-muted-foreground">{t("مدل پیش‌فرض (account:model، خالی = پیش‌فرض ایجنت)")}</span>
            <input {...field("model")} placeholder="claude:sonnet" className={`ltr ${input} py-1 font-mono text-xs`} />
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">{t("مدل‌های مجاز (با کاما؛ خالی = موتورهای خود ایجنت)")}</span>
            <input {...field("models")} placeholder="claude:sonnet, openai" className={`ltr ${input} py-1 font-mono text-xs`} />
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">{t("سقف توکن در یک ساعت (خالی = بی‌سقف)")}</span>
            <input {...field("hourly")} inputMode="numeric" className={`ltr ${input} py-1 font-mono text-xs`} />
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">{t("سقف توکن در ۲۴ ساعت (خالی = بی‌سقف)")}</span>
            <input {...field("daily")} inputMode="numeric" className={`ltr ${input} py-1 font-mono text-xs`} />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="text-muted-foreground">{t("متن سقف پر (جاها: {slots})", { slots: "{window} {used} {limit} {retryAt}" })}</span>
            <textarea {...field("overBudget")} rows={2} placeholder={defaults.overBudget} className={`${input} py-1 text-xs`} />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="text-muted-foreground">{t("متن در دسترس نبودن سرویس")}</span>
            <textarea {...field("unavailable")} rows={2} placeholder={defaults.unavailable} className={`${input} py-1 text-xs`} />
          </label>
        </div>
      ) : null}
    </div>
  );
}

// The colleague's own scoreboard link (#/ps/<token>): their requests, outcome and duration, no content.
function StatusLink({ userId }) {
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      const r = await api(`/api/peers/${userId}/status-link`, { method: "POST" });
      const url = `${window.location.origin}/${r.path}`;
      if (await copyText(url)) toast.success(t("لینک صفحهٔ وضعیت کپی شد"), { description: url });
      else toast(t("لینک صفحهٔ وضعیت ساخته شد"), { description: url });
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" onClick={make} disabled={busy} className="press mt-4 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-60">
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Copy className="size-3.5" />} {t("لینک صفحهٔ وضعیتِ همکار")}
    </button>
  );
}
