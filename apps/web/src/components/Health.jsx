import { Bot, Cable, Clock, Cpu, HardDrive, MemoryStick, Radar, Server, Sparkles } from "lucide-react";
import { loadLevel } from "../host-health.js";
import { usePolling } from "../api.js";
import { BRAND } from "../brand.js";
import { locale, num, t } from "../i18n.js";
import { Group, Item } from "./SettingsParts.jsx";
import { clockLabel } from "../elapsed.js";
import { netError } from "../net-error.js";

const CLUSTER_NAMES = {}; // optional display names per cluster id
const OPS_MODES = { record: t("فقط ثبت"), shadow: t("سایه (بدون ارسال)"), live: t("فعال", { ctx: "status" }), off: t("خاموش") };

// A provider with no key/URL is a choice, not an outage: shown muted and not counted as a problem.
// No key yet, or the optional tools add-on (broker) not installed: a setup step, not «down».
const notConfigured = (check) => /^no .*(api key|base url)/i.test(String(check?.error || "")) || netError(check?.error).missing;

function stateOf(check) {
  if (!check) return "none";
  if (check.ok) return "ok";
  return notConfigured(check) ? "none" : "bad";
}

export function StatusSection() {
  const health = usePolling("/api/health", 15_000);
  const engines = (usePolling("/api/providers", 60_000)?.providers || []).filter((p) => p.enabled);

  if (!health) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border bg-card p-5 text-sm text-muted-foreground">
        <span className="agent-dots text-signal" aria-hidden><i /><i /><i /></span>
        {t("در حال بررسی…")}
      </div>
    );
  }

  const providers = [
    ["Claude", health.claude],
    ["OpenAI", health.openai],
    ...(health.cursor && !notConfigured(health.cursor) ? [["Cursor", health.cursor]] : []),
  ].filter(([, check]) => check);
  const clusters = Object.entries(health.clusters || {});
  const ops = health.ops;
  const opsBad = Boolean(ops && ops.mode !== "off" && (ops.error || (ops.lastPollAt && !ops.lastOkAt)));
  const problems = [
    ...(engines.length ? engines.map((p) => engineState(p) === "bad") : providers.map(([, c]) => stateOf(c) === "bad")),
    stateOf(health.broker) === "bad",
    ...clusters.map(([, c]) => !c.api?.ok),
    opsBad,
  ].filter(Boolean).length;
  const warn = problems || health.stale;

  return (
    <div className="space-y-6">
      <div className={`flex items-center gap-3 rounded-2xl border px-4 py-3.5 ${warn ? "border-warn/40 bg-warn/8" : "border-ok/30 bg-ok/8"}`}>
        <Dot state={warn ? "warn" : "ok"} large />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{health.stale ? t("اتصال به سرور قطع است") : problems ? t("{n} مورد نیاز به توجه دارد", { n: num(problems) }) : t("همه‌چیز سالم است")}</p>
          <p className="text-xs text-muted-foreground">
            {health.activeRuns ? t("{n} کار در حال اجرا", { n: num(health.activeRuns) }) : t("کاری در حال اجرا نیست")} · {t("هر ۱۵ ثانیه به‌روز می‌شود")}
          </p>
        </div>
      </div>

      <Group title={t("مدل‌ها")}>
        {/* Every engine account this install has on (GET /api/providers), not three fixed names
            (audit 12-17: Claude/OpenAI/Cursor were hardcoded); the old checks stay when the list
            is not in yet. */}
        {engines?.length
          ? engines.map((p) => (
            <Item key={p.id} icon={Bot} title={p.label || p.name || p.id} trailing={<Pill state={engineState(p)} title={p.health?.error || p.state || ""}>{engineStateLabel(p)}</Pill>} />
          ))
          : providers.map(([name, check]) => (
            <Item key={name} icon={name === "Cursor" ? Sparkles : Bot} title={name} trailing={<Check check={check} />} />
          ))}
      </Group>

      <Group title={t("زیرساخت")}>
        <Item icon={Cable} title={t("کارگزار ابزارها")} trailing={<Check check={health.broker} />} />
        {ops ? (
          <Item
            icon={Radar}
            title={t("دریافت هشدارها")}
            subtitle={[
              OPS_MODES[ops.mode] || ops.mode,
              ops.openIncidents ? t("{n} حادثهٔ باز", { n: num(ops.openIncidents) }) : null,
              ops.lastOkAt ? t("آخرین خواندن {when}", { when: ago(ops.lastOkAt) }) : t("هنوز خوانده نشده"),
            ].filter(Boolean).join(" · ")}
            trailing={<Pill state={ops.mode === "off" ? "none" : opsBad ? "bad" : "ok"} title={ops.error || ""}>{ops.mode === "off" ? t("خاموش") : opsBad ? t("خطا") : t("فعال", { ctx: "status" })}</Pill>}
          />
        ) : null}
      </Group>

      <HostGroup />

      {clusters.length ? (
        <Group title={t("کلاسترها")}>
          {clusters.map(([name, c]) => (
            <Item
              key={name}
              icon={Server}
              title={CLUSTER_NAMES[name] || name}
              trailing={
                <>
                  <Pill state={stateOf(c.api)} title={tip(c.api)}>API</Pill>
                  <Pill state={c.emergency ? stateOf(c.emergency) : "none"} title={c.emergency ? tip(c.emergency) : t("تعریف نشده")}>{t("اضطراری")}</Pill>
                </>
              }
            />
          ))}
        </Group>
      ) : null}
    </div>
  );
}

// The machine Griffin runs on (GET /api/host, from /proc): live while this page is open.
// An engine account's state as the page's three colours, and its word.
// (The same reading as the Engines page's card, Providers.jsx computeStatus.)
function engineState(p) {
  if (p.blocked || p.licenseRequired || p.state === "auth" || p.state === "credit" || (p.hasKey && p.health && !p.health.ok)) return "bad";
  if (!p.hasKey || p.state === "limited") return "warn";
  return "ok";
}
function engineStateLabel(p) {
  if (p.blocked || p.licenseRequired) return t("مسدود");
  if (!p.hasKey || p.state === "auth") return t("نیاز به ورود");
  if (p.state === "credit") return t("اعتبار تمام");
  if (p.state === "limited") return t("محدود");
  if (p.health && !p.health.ok) return t("پاسخ نداد");
  return t("سالم");
}

// The machine Griffin runs on (GET /api/host, from /proc): live while this page is open.
function HostGroup() {
  const host = usePolling("/api/host", 5_000);
  if (!host?.at) return null;
  const pct = (n) => (n == null ? "—" : `${fa(n)}%`);
  const tone = (n) => (n == null ? "none" : { danger: "bad", warn: "warn", ok: "ok" }[loadLevel(n)]);
  return (
    <Group title={host.stale ? t("سرور (به‌روز نمی‌شود)") : t("سرور")}>
      <Item
        icon={Cpu}
        title={t("پردازنده")}
        subtitle={[host.cpu?.cores ? t("{n} هسته", { n: fa(host.cpu.cores) }) : null, host.load ? t("بار {load}", { load: host.load.map((n) => fa(n)).join(" · ") }) : null].filter(Boolean).join(" · ")}
        trailing={<Pill state={tone(host.cpu?.percent)}>{pct(host.cpu?.percent)}</Pill>}
      />
      <Item
        icon={MemoryStick}
        title={t("حافظه")}
        subtitle={host.memory ? t("{used} از {total} · خود {name} {rss}", { used: gib(host.memory.used), total: gib(host.memory.total), name: BRAND.name, rss: gib(host.process?.rssBytes) }) : null}
        trailing={<Pill state={tone(host.memory?.percent)}>{pct(host.memory?.percent)}</Pill>}
      />
      {host.disk ? (
        <Item icon={HardDrive} title={t("دیسک")} subtitle={t("{free} آزاد از {total}", { free: gib(host.disk.available), total: gib(host.disk.total) })} trailing={<Pill state={tone(host.disk.percent)}>{pct(host.disk.percent)}</Pill>} />
      ) : null}
      <Item
        icon={Clock}
        title={t("روشن از")}
        subtitle={t("سرور {name}: {started} · خود ماشین: {uptime}", { name: BRAND.name, started: host.process?.startedAt ? new Date(host.process.startedAt).toLocaleString(locale) : "—", uptime: uptime(host.uptimeS) })}
      />
    </Group>
  );
}

const fa = (n) => num(n, { maximumFractionDigits: 2 });
const gib = (bytes) => (bytes == null ? "—" : t("{n} گیگ", { n: fa(Math.round((bytes / 2 ** 30) * 10) / 10) }));

function uptime(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return [d ? t("{n} روز", { ctx: "short", n: fa(d) }) : null, h ? t("{n} ساعت", { n: fa(h) }) : null, !d && m ? t("{n} دقیقه", { n: fa(m) }) : null].filter(Boolean).join(t(" و ")) || t("کمتر از یک دقیقه");
}

function Check({ check }) {
  const state = stateOf(check);
  const label = state === "ok" ? t("سالم") : state === "none" ? t("پیکربندی نشده") : t("قطع");
  return (
    <>
      {state === "ok" && check?.ms != null ? <span className="ltr text-[11px] text-muted-foreground">{check.ms}ms</span> : null}
      <Pill state={state} title={tip(check)}>{label}</Pill>
    </>
  );
}

export function Pill({ state, title, children }) {
  const tone = state === "ok" ? "bg-ok/12 text-ok" : state === "bad" ? "bg-bad/12 text-bad" : state === "warn" ? "bg-warn/15 text-warn" : "bg-muted text-muted-foreground";
  return (
    <span title={title} className={`inline-flex max-w-48 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${tone}`}>
      <Dot state={state} />
      <span className="truncate">{children}</span>
    </span>
  );
}

export function Dot({ state, large = false }) {
  const color = state === "ok" ? "bg-ok" : state === "warn" ? "bg-warn" : state === "bad" ? "bg-bad" : "bg-muted-foreground/40";
  return <span className={`inline-block shrink-0 rounded-full ${color} ${large ? "size-2.5" : "size-1.5"}`} />;
}

function tip(check) {
  if (!check) return "";
  return check.ok ? `OK ${check.status ?? ""} ${check.ms ?? ""}ms` : netError(check.error || "down").text;
}

const ago = (at) => clockLabel(at);
