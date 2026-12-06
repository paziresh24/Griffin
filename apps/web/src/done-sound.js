// «نوا»: a soft chime when a chat's run ends, so a finished job is heard from another tab or window
// (owner 2026-12-04: «وقتی یک کار چت تموم میشه صدا بکند که متوجه تمام شدنش بشیم»). Flag «doneSound».
// Only a run seen running in this page and then ended counts — opening the app with chats already
// done stays quiet. Scheduled-job and colleague chats run in the background on their own and stay quiet.
const QUIET_SOURCES = new Set(["job", "peer", "ops"]);
const ENDED = new Set(["finished", "error"]); // a stop the person pressed needs no sound

/** The chats whose run ended since the last look; `seen` (id → runStatus) is updated in place. */
export function endedRuns(seen, chats) {
  const out = [];
  for (const c of chats || []) {
    if (!c?.id) continue;
    const before = seen.get(c.id);
    if (before === "running" && ENDED.has(c.runStatus) && !QUIET_SOURCES.has(c.source) && !c.global && !c.mother) {
      out.push({ id: c.id, status: c.runStatus });
    }
    seen.set(c.id, c.runStatus);
  }
  return out;
}

// The browser plays sound only after the person touched the page once: the context is made and
// resumed on the first pointer or key, then reused.
let ctx = null;
function audio() {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return null;
  if (!ctx) ctx = new AC();
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}
if (typeof window !== "undefined") {
  const unlock = () => {
    audio();
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
}

let lastAt = 0;
/** Two soft rising notes when it finished; one low note when it failed. At most once every 1.5 s. */
export function playDone(ok = true) {
  const now = Date.now();
  if (now - lastAt < 1500) return;
  lastAt = now;
  const ac = audio();
  if (!ac || ac.state !== "running") return;
  const notes = ok ? [[880, 0], [1318.5, 0.13]] : [[392, 0]];
  for (const [freq, at] of notes) {
    const t0 = ac.currentTime + at;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.16, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
    osc.connect(gain).connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + 0.5);
  }
}

/** The finished chats' rows in the sidebar get a short ring (styles.css «NOVA MOTION»). */
export function flashDone(ids, doc = globalThis.document) {
  if (!doc) return;
  for (const id of ids) {
    const row = doc.querySelector(`a[href="#/c/${globalThis.CSS?.escape ? CSS.escape(id) : id}"]`)?.closest(".g-chat-row");
    if (!row) continue;
    row.classList.remove("g-just-done");
    void row.offsetWidth; // restart the animation when it finishes twice in a row
    row.classList.add("g-just-done");
    setTimeout(() => row.classList.remove("g-just-done"), 2000);
  }
}
