import { tr } from "../i18n.mjs";
import { MAX_AUDIO_BYTES } from "../stt.mjs";

const VOICE_CACHE_KV = "tg:voice-cache";
const CACHE_MAX = 400;
const inFlight = new Map();

/** True when a gramjs/teleproto message carries a voice note or audio file. */
export function isVoiceMessage(message) {
  if (!message?.media) return false;
  if (message.voice || message.audio) return true;
  const mime = String(message.document?.mimeType || "").toLowerCase();
  return /^audio\//.test(mime) || mime === "application/ogg";
}

/** MIME type of a Telegram voice/audio message for STT. */
export function voiceMimeType(message) {
  const raw = String(message?.document?.mimeType || "").split(";")[0].trim().toLowerCase();
  if (raw) return raw;
  return message?.voice ? "audio/ogg" : "audio/mpeg";
}

/** Bounded transcript cache keyed by `<peerId>:<msgId>`, backed by store KV when available. */
export function createVoiceCache({ store = null, max = CACHE_MAX } = {}) {
  const mem = new Map();
  const keyOf = (peerId, msgId) => `${String(peerId || "")}:${Number(msgId)}`;
  const readAll = () => {
    const raw = store?.getKv?.(VOICE_CACHE_KV);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  };

  return {
    get(peerId, msgId) {
      if (msgId == null || !Number.isFinite(Number(msgId))) return null;
      const k = keyOf(peerId, msgId);
      if (store?.getKv) {
        const entry = readAll()[k];
        return typeof entry?.text === "string" ? entry.text : null;
      }
      return mem.has(k) ? mem.get(k) : null;
    },
    set(peerId, msgId, text) {
      if (msgId == null || !Number.isFinite(Number(msgId)) || typeof text !== "string") return;
      const k = keyOf(peerId, msgId);
      if (store?.setKv) {
        const all = { ...readAll() };
        delete all[k];
        all[k] = { text, at: Date.now() };
        const keys = Object.keys(all);
        if (keys.length > max) {
          for (const old of keys.slice(0, keys.length - max)) delete all[old];
        }
        store.setKv(VOICE_CACHE_KV, all);
        return;
      }
      if (mem.has(k)) mem.delete(k);
      mem.set(k, text);
      while (mem.size > max) mem.delete(mem.keys().next().value);
    },
  };
}

/**
 * Download and transcribe one Telegram voice/audio message with cache + in-flight dedup.
 * Never throws; returns `{ ok: true, text, cached }` or `{ ok: false, reason, status?, error? }`.
 */
export async function transcribeTelegramMessage({ client, message, peerId = "", transcribe = null, cache = null, maxBytes = MAX_AUDIO_BYTES, fresh = false, log = console }) {
  if (!isVoiceMessage(message)) return { ok: false, reason: "not_voice" };
  const msgId = message?.id;
  // fresh: «تبدیل دوباره» (a wrong or empty transcript): the service is asked again and the cache rewritten.
  const cached = fresh ? null : cache?.get(peerId, msgId);
  if (cached !== null && cached !== undefined) return { ok: true, text: cached, cached: true };
  if (Number(message.document?.size || 0) > maxBytes) {
    return { ok: false, reason: "too_large", status: 413, error: tr("این پیام صوتی بزرگ‌تر از ۱۵ مگابایت است.") };
  }
  if (typeof transcribe !== "function") {
    return { ok: false, reason: "unconfigured", status: 503, error: tr("تبدیل صدا به متن راه نیفتاده؛ در تنظیمات ← «تبدیل صدا به متن» کلیدش را بگذارید.") };
  }
  if (!client || typeof client.downloadMedia !== "function") {
    return { ok: false, reason: "no_client", status: 503, error: tr("اکانت تلگرام وصل نیست.") };
  }

  const dedupKey = msgId != null ? `${String(peerId || "")}:${Number(msgId)}` : null;
  if (dedupKey && inFlight.has(dedupKey)) return inFlight.get(dedupKey);

  const task = (async () => {
    try {
      const buf = await client.downloadMedia(message, {});
      if (!buf?.length) return { ok: false, reason: "empty", status: 404, error: tr("فایل صوتی پیدا نشد.") };
      const text = String((await transcribe(Buffer.from(buf), voiceMimeType(message))) || "").trim();
      cache?.set(peerId, msgId, text);
      return { ok: true, text, cached: false };
    } catch (error) {
      log.warn?.(`[tg-voice] transcribe failed (${peerId}/${msgId ?? "?"}): ${error?.message || "error"}`);
      return { ok: false, reason: "failed", status: error?.status || 502, error: error?.message || tr("تبدیل ویس به متن انجام نشد.") };
    } finally {
      if (dedupKey) inFlight.delete(dedupKey);
    }
  })();

  if (dedupKey) inFlight.set(dedupKey, task);
  return task;
}
