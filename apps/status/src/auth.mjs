// Sign-in for the details, which must work while Griffin itself is down: the owner token, checked
// against its SHA-256 that the app writes into the shared status folder (owner.sha256; the token never
// leaves the app's data folder). The session is a cookie signed with a key derived from that hash, so
// resetting the owner token in Griffin signs every status page out too. No state, no database.
import crypto from "node:crypto";
import fs from "node:fs";

export const COOKIE = "griffin_status";
const SESSION_MS = 12 * 3_600_000;
const IP_TRIES = 5;
const IP_WINDOW_MS = 15 * 60_000;
const GLOBAL_TRIES = 30;

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * hashFile: owner.sha256 (hex digest of the owner token). tokenFile: the token itself, for setups that
 * mount it (development). now: injectable clock.
 */
export function createAuth({ hashFile, tokenFile = null, now = Date.now } = {}) {
  const fails = new Map(); // ip -> [times]
  let global = [];

  function ownerHash() {
    try {
      const h = fs.readFileSync(hashFile, "utf8").trim().toLowerCase();
      if (/^[0-9a-f]{64}$/.test(h)) return h;
    } catch {
      /* not written yet */
    }
    if (tokenFile) {
      try {
        const t = fs.readFileSync(tokenFile, "utf8").trim();
        if (t) return sha256(t);
      } catch {
        /* none */
      }
    }
    return null;
  }
  const key = (h) => crypto.createHmac("sha256", h).update("griffin-status-session").digest();
  const sign = (h, exp) => crypto.createHmac("sha256", key(h)).update(String(exp)).digest("base64url");

  /** Whether this many failures from `ip` (and from everyone) still allow a try; retryAfter in seconds when not. */
  function allowed(ip) {
    const t = now();
    global = global.filter((x) => t - x < IP_WINDOW_MS);
    const mine = (fails.get(ip) || []).filter((x) => t - x < IP_WINDOW_MS);
    fails.set(ip, mine);
    if (mine.length >= IP_TRIES) return { ok: false, retryAfter: Math.ceil((mine[0] + IP_WINDOW_MS - t) / 1000) };
    if (global.length >= GLOBAL_TRIES) return { ok: false, retryAfter: Math.ceil((global[0] + IP_WINDOW_MS - t) / 1000) };
    return { ok: true };
  }

  /** { cookie } on the right token, { error, status, retryAfter? } otherwise. */
  function login(token, ip) {
    const gate = allowed(ip);
    if (!gate.ok) return { error: "too-many", status: 429, retryAfter: gate.retryAfter };
    const h = ownerHash();
    if (!h) return { error: "not-ready", status: 503 };
    if (!token || !same(sha256(String(token).trim()), h)) {
      const t = now();
      fails.get(ip).push(t);
      global.push(t);
      return { error: "wrong", status: 401 };
    }
    fails.delete(ip);
    const exp = now() + SESSION_MS;
    return { cookie: `${exp}.${sign(h, exp)}`, maxAge: SESSION_MS / 1000 };
  }

  /** Whether a cookie value is a live session. */
  function valid(value) {
    const [exp, sig] = String(value || "").split(".");
    if (!exp || !sig || !(Number(exp) > now())) return false;
    const h = ownerHash();
    return Boolean(h) && same(sig, sign(h, exp));
  }

  return { login, valid, ready: () => Boolean(ownerHash()) };
}

/** The cookie value of `name` from a Cookie header. */
export function cookieValue(header, name) {
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
