// A turn that ends on a promise with nothing left to wake it: «بعد از سبز شدن CI ایمیج را می‌سازم»
// and no background task, no subtask, no open question — nobody comes back, and the chat reads
// «تمام شد» while the work is half done (2026-10-20, chat «دیزاین ماژولار»: «نصب شد؟» again and
// again). The OpenAI-compatible engine catches this inside its loop (providers/openai.mjs); the
// runner catches it for every other engine, once per message of the owner.

import { promisesWork } from "./providers/openai.mjs";

// «بعد از … می‌سازم», «وقتی … تمام شد … می‌زنم», «منتظر … هستم»: the next step is promised for later.
// Not «تا»: «تا جایی که می‌دانم», «تا الان …» are no promise. Nor a verb of knowing, seeing or being
// able («می‌دانم», «می‌بینم», «می‌توانم»): «وقتی لاگ را نگاه می‌کنم می‌بینم که …» describes, it does not promise.
// The promised verb closes its sentence (or its clause before «و»): «وقتی … نگاه می‌کنم، می‌بینم که …» goes on.
const AFTER_PROMISE = /(?:بعد از|پس از|وقتی|همین که|به محض)\s[^.!؟?\n]{0,140}\sمی[‌\s]?(?!(?:دان|دون|بین|فهم|توان|تون|خواه|خوا|شناس|گوی|گ)(?:م|یم)(?=[\s.!،؟?]|$))[^\s.!،؟?‌]{2,}(?:م|یم)(?=\s*(?:[.!،؟?\n]|$|و\s))/u;
const WAITING_ON = /منتظر\s[^.!؟?\n]{0,100}(?:هستم|می[‌\s]?مانم|می[‌\s]?مونم)(?=[\s.!،]|$)/u;
const ONCE_EN = /\b(?:once|when|after)\b[^.!?\n]{0,120}\bI(?:'ll| will)\b/i;
// Handing the polling to the owner («چند دقیقه بعد بپرسید»): he is the one who would come back.
const ASK_LATER = /(?:بعد(?:اً|ا)?|چند دقیقه(?:\s(?:دیگر|بعد))?|کمی بعد)[^.!؟?\n]{0,60}(?:بپرسید|بپرس|سر بزنید|چک کنید)/u;
// An offer, a question, or the next move left to him: «اگر بخواهید …», «بگویید …», «خبرم کنید»,
// «let me know when … and I'll …» — he is the one who starts the next turn, nothing is left hanging.
const LEFT_TO_HIM = /(^|\s)(اگر|اگه|در صورت|if you|بگویید|بگید|بفرمایید|با شماست|تأیید|تایید|خبر(?:م|مان)?\s(?:کنید|بدید|بدهید)|let me know|tell me|ping me)(?=\s|$|[.!،,])/i;

/** True when the turn's closing text leaves its own work for a later turn nobody will start. */
export function leavesWorkOpen(text) {
  const clean = String(text || "").trim();
  if (!clean) return false;
  if (ASK_LATER.test(clean.slice(-500))) return true;
  const last = clean.split(/(?<=[.!؟?\n])\s+/u).filter(Boolean).slice(-3).join(" ").slice(-400);
  if (/[؟?]\s*$/.test(last) || LEFT_TO_HIM.test(last)) return false;
  if (promisesWork(clean)) return true;
  return AFTER_PROMISE.test(last) || WAITING_ON.test(last) || ONCE_EN.test(last);
}

// Tools whose call in the turn means something will come back: a reminder of this chat (later), a job,
// a subtask or a worker, Claude Code's own wake-ups and watchers, a tool build or an access card.
export const WAKE_TOOLS = new Set(["later", "jobs_create", "jobs_run", "delegate", "run_workers", "ScheduleWakeup", "CronCreate", "Monitor", "build_tool", "owner_task"]);

/**
 * The note that sends the turn on. Only Claude Code has «Bash run_in_background»; every other engine is
 * told to use `later` (the chat's own reminder) — naming a tool it does not have sent it looking for one.
 */
// i18n-ignore-start: prompt for the model
export function followThroughNudge({ claude = false, cut = false } = {}) {
  if (cut) {
    return "[تذکر سیستمی — این پیام را سیستم فرستاده، نه Owner] نوبت قبلت بعد از یک فراخوانی ابزار، بدون هیچ جوابی تمام شد و کار نیمه‌کاره ماند. از همان‌جا که ماندی ادامه بده: نتیجهٔ آخرین ابزار را ببین، کار را تمام کن و نتیجه را بنویس. کارهای انجام‌شده را تکرار نکن.";
  }
  const wait = claude
    ? "یک کار پس‌زمینه بگذار که تا تمام شدن آن صبر کند و بعد خودش تمام شود (Bash با run_in_background و یک حلقهٔ until که وضعیت را هر چند ثانیه می‌خواند، با سقف زمان)؛ با تمام شدنش دوباره بیدار می‌شوی و ادامه می‌دهی. برای انتظاری بیشتر از چند دقیقه later {in, text} بگذار."
    : "با later {in, text} یک یادآوری برای همین چت بگذار تا سر وقتش بیدار شوی و ادامه بدهی (مثلاً in: \"10m\" و متنی که بگوید چه چیزی را چک کنی).";
  return (
    "[تذکر سیستمی — این پیام را سیستم فرستاده، نه Owner] نوبت قبلت با قول کاری تمام شد که هنوز انجام نشده، و هیچ چیز بیدارت نمی‌کند: نه کار پس‌زمینه‌ای در جریان است، نه زیرکاری، نه یادآوری‌ای. " +
    `کار را خودت به سرانجام برسان: اگر همین حالا شدنی است انجامش بده. اگر منتظر چیزی هستی (CI، ساخت ایمیج، نصب، پاسخ یک سرویس)، ${wait} از Owner نخواه که بعداً بپرسد. ` +
    "اگر واقعاً مانعی هست که فقط Owner برمی‌دارد، همان را دقیق بگو. جواب قبلی‌ات را تکرار نکن؛ فقط ادامه و نتیجه را بنویس."
  );
}
// i18n-ignore-end
export const FOLLOW_THROUGH_NUDGE = followThroughNudge({ claude: true });
