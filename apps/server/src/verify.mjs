// Maker/checker separation (harness-engineering's structural fix — "a model is its own output's
// best defense attorney"): when a run in a teammate / peer / unattended chat finishes, the
// read-only probes its final report leaned on are re-executed OUTSIDE the model — no context, no
// LLM, deterministic — and the stable parts are compared with what the run recorded. Agreement is
// one timeline event; a mismatch is injected as a system line so the agent's NEXT turn corrects
// the record with the person it reported to. Read-only probes only; GRIFFIN_VERIFY=off disables.

const PROBES = ["http_check", "dns_lookup"];
// The report a person receives usually comes from a DELEGATED subtask (caller "griffin") — the
// trust question is who the ROOT chat belongs to, not who ran this particular leg (2026-10-03:
// three days live, zero verifications, because probes live in subtask chats the direct caller
// gate never covered — same root-lookup lesson as the guard's peerRooted).
const VERIFY_CALLERS = (caller) => caller === "team" || caller === "scheduler" || caller === "ops" || String(caller || "").startsWith("peer:");
const MAX_PROBES = 20;
const PARALLEL = 4;
const CALL_MS = 20_000;
// The correction's own opening: a run that answers it is not verified again (no loop).
export const VERIFY_MARK = "[راستی‌آزمایی خودکار"; // i18n-ignore: marker matched in code
const SENT_KEY = (chatId) => `verifysent:${chatId}`;
const RESEND_MS = 60 * 60_000;

// DNS answers that share a record are one rotating set (round-robin, geo), not a changed record.
function overlaps(name, was, now) {
  if (name !== "dns_lookup") return false;
  const set = (sig) => new Set(String(sig).replace(/^records=/, "").replace(/ error=.*$/, "").split("|").filter(Boolean));
  const a = set(was);
  for (const record of set(now)) if (a.has(record)) return true;
  return false;
}

// The stable part of a probe's answer — everything volatile (timings, ms, headers beyond status)
// is deliberately dropped so a healthy re-check never false-alarms.
function signature(name, raw) {
  if (name === "http_check") return `status=${raw?.status ?? "none"}${raw?.error ? ` error=${raw.error}` : ""}`;
  if (name === "dns_lookup") return `records=${[...(raw?.records || [])].sort().join("|")}${raw?.error ? ` error=${raw.error}` : ""}`;
  return null;
}

// Events hold the SDK shape ({status, value:{content:[{text:JSON}]}}); the broker returns the raw
// execute() value. Accept both (and the plain object), tolerate non-JSON text.
function rawOf(result) {
  const value = result?.value ?? result;
  const text = value?.content?.[0]?.text;
  if (typeof text === "string") {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* plain text result */
    }
  }
  return value && typeof value === "object" ? value : {};
}

function probeKey(name, args) {
  const src = { ...(args || {}) };
  delete src.why;
  try {
    return `${name}\u0000${JSON.stringify(src)}`;
  } catch {
    return `${name}\u0000${String(args)}`;
  }
}

export function createVerifier({
  store,
  callTool,
  runner,
  log = console,
  probes = PROBES,
  mayVerifyCaller = VERIFY_CALLERS,
  enabled = () => process.env.GRIFFIN_VERIFY !== "off",
} = {}) {
  async function callWithTimeout(name, args) {
    return Promise.race([
      callTool(name, args),
      new Promise((_r, reject) => setTimeout(() => reject(new Error("verify timeout")), CALL_MS)),
    ]);
  }

  /**
   * Re-check the probes of the LAST finished run in this chat. The gate reads the ROOT chat's
   * caller (delegated subtasks inherit trust from their root); a mismatch is reported to the
   * ROOT chat — the conversation that received the claim. Returns a small summary object
   * (also {skipped: reason} shapes) so tests and callers can assert without parsing logs.
   */
  async function verifyFinishedRun(chatId) {
    try {
      if (!enabled()) return { skipped: "off" };
      const chat = store.getChat?.(chatId) || null;
      const rootId = store?.rootChatId?.(chatId) || chatId;
      const rootChat = rootId === chatId ? chat : store.getChat?.(rootId) || null;
      if (!mayVerifyCaller(rootChat?.caller ?? chat?.caller)) return { skipped: "caller" };
      const reportChatId = rootChat ? rootId : chatId; // where the claim was consumed
      // Only a new run of THIS chat makes its last run stale. The root being busy is normal — a
      // subtask finishes while its parent still works — and the correction queues there (audit 2026-12:
      // every subtask's probes were skipped because its parent was active).
      if (typeof runner?.isActive === "function" && runner.isActive(chatId)) return { skipped: "active" };

      const lastId = store.lastEventId?.(chatId) ?? 0;
      const events = (store.eventsAfter?.(chatId, Math.max(0, lastId - 4000), 4000) || []);
      // Only the last run: drop everything before its run.started.
      let start = 0;
      for (let i = events.length - 1; i >= 0; i -= 1) if (events[i].type === "run.started") { start = i; break; }
      const run = events.slice(start);
      const runId = run.find((e) => e.type === "run.started")?.runId || null;
      // A run that answered a correction of ours is not checked again: re-probing what it re-probed
      // is how a rotating DNS answer looped (audit 2026-12).
      const before = events.slice(0, start);
      const lastUser = [...before].reverse().find((e) => e.type === "user");
      if (String(lastUser?.data?.text || "").startsWith(VERIFY_MARK)) return { skipped: "verify-answer" };

      const last = new Map(); // probeKey -> {name, args, raw, sig}; the latest call of each probe wins
      for (const event of run) {
        if (event.type !== "tool.done") continue;
        const data = event.data || {};
        if (!probes.includes(data.name) || data.result?.status !== "success") continue;
        const raw = rawOf(data.result);
        const sig = signature(data.name, raw);
        if (sig == null) continue;
        const key = probeKey(data.name, data.args);
        last.delete(key);
        last.set(key, { name: data.name, args: data.args || {}, raw, sig });
      }
      // Every probe the run made (the latest ones if there are very many), not the first five.
      const checks = [...last.values()].slice(-MAX_PROBES);
      if (!checks.length) return { skipped: "no-probes" };

      const fresh = async (check) => {
        try {
          return { sig: signature(check.name, rawOf({ value: await callWithTimeout(check.name, check.args) })) };
        } catch (error) {
          return { error: `re-check failed: ${error?.message || error}` };
        }
      };
      const results = [];
      const mismatches = [];
      for (let i = 0; i < checks.length; i += PARALLEL) {
        await Promise.all(checks.slice(i, i + PARALLEL).map(async (check) => {
          const now1 = await fresh(check);
          if (now1.error) {
            results.push({ name: check.name, args: check.args, verified: false, reason: now1.error });
            return;
          }
          if (now1.sig === check.sig) {
            results.push({ name: check.name, args: check.args, verified: true, was: check.sig, now: now1.sig });
            return;
          }
          // A different answer: ask once more. An answer that changes from one ask to the next (round-
          // robin DNS, a flapping endpoint) is volatile, not a drift the report got wrong.
          const now2 = await fresh(check);
          const volatile = Boolean(now2.error) || now2.sig !== now1.sig || overlaps(check.name, check.sig, now1.sig);
          const row = { name: check.name, args: check.args, verified: volatile ? null : false, volatile, was: check.sig, now: now1.sig };
          results.push(row);
          if (!volatile) mismatches.push(row);
        }));
      }

      const reportChat = reportChatId === chatId ? chat : store.getChat?.(reportChatId) || null;
      if (mismatches.length) {
        store.appendEvent?.(chatId, runId, "run.phase", {
          phase: "verify-mismatch",
          note: mismatches.map((m) => `${m.name}: ${m.was} → ${m.now}`).join(" · ").slice(0, 500),
        });
        // An archived chat is not woken for it, and one correction per conversation an hour at most.
        const sentAt = Number(store.getKv?.(SENT_KEY(reportChatId))) || 0;
        if (reportChat?.archived || chat?.archived) {
          log.error?.(`[verify] chat ${chatId}: ${mismatches.length} drifted probe(s); ${reportChatId} is archived — not woken`);
          return { checks: results.length, mismatches: mismatches.length, sent: false, why: "archived" };
        }
        if (Date.now() - sentAt < RESEND_MS) return { checks: results.length, mismatches: mismatches.length, sent: false, why: "cooldown" };
        // i18n-ignore-start: correction prompt for the model
        const lines = mismatches
          .map((m) => `- ${m.name} ${m.args?.url || m.args?.name || ""}: موقع گزارش ${m.was}، الان ${m.now}`)
          .join("\n");
        const text =
          `${VERIFY_MARK} — این پیام را سیستم فرستاده، نه Owner]\n` +
          `ادعای پایان کارِ همین رند با وضعیت فعلی سیستم نمی‌خواند:\n${lines}\n` +
          `به کسی که کار را گزارش کردی یک خط اصلاح بفرست؛ ادعای قبلی را تکرار نکن و اگر ریشه‌اش را می‌دانی بگو.`;
        // i18n-ignore-end
        store.setKv?.(SENT_KEY(reportChatId), String(Date.now()));
        await runner.send(reportChatId, { text, images: [], intent: "queue" });
        log.error?.(`[verify] chat ${chatId}: ${mismatches.length}/${checks.length} probe(s) drifted — correction queued in ${reportChatId}`);
      } else {
        const volatileCount = results.filter((r) => r.volatile).length;
        store.appendEvent?.(chatId, runId, "run.phase", { phase: "verified", note: `${checks.length} probe(s) re-checked, unchanged${volatileCount ? ` (${volatileCount} volatile)` : ""}` });
      }
      return { checks: results.length, mismatches: mismatches.length };
    } catch (error) {
      log.error?.(`[verify] chat ${chatId}: ${error?.message || error}`);
      return { skipped: "error" };
    }
  }

  return { verifyFinishedRun };
}
