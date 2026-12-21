import { tr } from "./i18n.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { clientAddress, DEFAULT_TRUSTED_PROXIES, fromThisMachine, normalizeIp, trusts } from "./listen.mjs";
import { passkeyRoutes } from "./passkeys.mjs";
import { newRecoveryCodes, newTotpSecret, otpauthUri, recoveryHash, totpMatch } from "./totp.mjs";
import { hashUserToken, mintUserToken, publicAppUser } from "./users.mjs";
import { consumeCode, mintCode, revokeCodes } from "./one-time-codes.mjs";
import { openTeam } from "./team.mjs";

const COOKIE = "griffin_session";
// A sign-in lasts 14 days, counted from when it was made: a cookie copied off a device is dead within two weeks, and
// «logout» / session_version still kill it at once. A passkey makes a fresh sign-in one touch.
const SESSION_MS = 14 * 24 * 3_600_000;
const FAILURE_WINDOW_MS = 15 * 60_000;
const GLOBAL_FAILURE_WINDOW_MS = 10 * 60_000;
// Wrong second-step codes after a right token, across every address: past this many in the window,
// code sign-in from the network closes until it ends (only someone holding the token gets here).
const CODE_MISS_CAP = 10;
const PENDING_SETUP_MS = 10 * 60_000;

// Local owner auth with no external identity provider, so it keeps working when external auth
// (and Authentik) is down. The owner token lives in the data volume (0600).
// Two-step sign-in (whoever holds the token could otherwise sign in from anywhere): once the owner turns it on, the token alone no longer opens Griffin from the network —
// a sign-in also needs the 6-digit code of an authenticator app (or a one-time recovery code), and
// the token as a Bearer header works only from this machine itself (its own scripts, the CLI on the
// server). A request from this machine needs no code: whoever can send one already has the data folder.
// The app secret lives in the secret store (secrets.mjs), never in the database.
export function createAuth({
  dataDir,
  store,
  secrets = null,
  issuer = "Griffin",
  // Only with GRIFFIN_REQUIRE_2FA=on (index.mjs): until two-step sign-in is set up, a signed-in page can
  // only set it up — every other /api call answers 403 { setupRequired }. Off by default: everyone is
  // offered it in the sidebar instead (owner 2026-10-25: «برای همه پیشنهادش رو بده»), and forcing it
  // goes install by install first.
  requireTwoStep = false,
  // onEvent({ kind: "login" | "code-miss" | "code-locked" | "2fa-on" | "2fa-off" | "passkey-added" | "passkey-removed", ip, via, name, userAgent }) — the owner hears of each.
  onEvent = null,
  secureCookie = false,
  publicUrl = "",
  trustedProxies = DEFAULT_TRUSTED_PROXIES,
  globalFailureCap = 50,
  globalOverflowDelayMs = 2_000,
}) {
  const tokenFile = path.join(dataDir, "owner.token");
  if (!fs.existsSync(tokenFile)) {
    fs.writeFileSync(tokenFile, `${crypto.randomBytes(24).toString("base64url")}\n`, { mode: 0o600 });
  }
  const ownerToken = () => fs.readFileSync(tokenFile, "utf8").trim();
  // A new owner token, written whole (temp file + rename) so a crash never leaves it empty.
  function writeOwnerToken() {
    const token = crypto.randomBytes(24).toString("base64url");
    const tmp = `${tokenFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
    fs.renameSync(tmp, tokenFile);
    return token;
  }
  const isOwnerToken = (value) => {
    const given = Buffer.from(String(value || ""));
    const expected = Buffer.from(ownerToken());
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  };

  let secret = store.getKv("session_secret");
  if (!secret) {
    secret = crypto.randomBytes(32).toString("base64url");
    store.setKv("session_secret", secret);
  }

  let publicOrigin = null;
  let publicHost = null;
  try {
    if (publicUrl) ({ origin: publicOrigin, host: publicHost } = new URL(publicUrl));
  } catch {
    /* invalid PUBLIC_URL: same-origin only */
  }

  // Where the app secret is kept: the secret store when given (always in index.mjs), else the kv.
  const TOTP_SECRET = "auth/totp";
  const box = secrets || {
    get: (name) => store.getKv(`secret:${name}`) || null,
    set: (name, value) => store.setKv(`secret:${name}`, value),
    delete: (name) => store.deleteKv(`secret:${name}`),
  };
  // { enabledAt, lastStep, recovery: [sha256 of unused codes] } while two-step sign-in is on.
  const twoStep = () => {
    const state = store.getKv("auth_2fa");
    return state && typeof state === "object" && box.get(TOTP_SECRET) ? state : null;
  };
  const local = (c) => fromThisMachine(c, { publicHost });
  // Who must set two-step sign-in up before doing anything (config REQUIRE_2FA, owner's plan
  // 2026-12-06): "off", "owner" ("on" = the owner, as before), "members" or "all". A function, so a
  // change in Settings applies at once.
  const policy = () => {
    const raw = typeof requireTwoStep === "function" ? requireTwoStep() : requireTwoStep;
    const mode = raw === true || raw === "on" ? "owner" : typeof raw === "string" ? raw : "off";
    return { owner: mode === "owner" || mode === "all", members: mode === "members" || mode === "all" };
  };
  const setupRequired = () => policy().owner && !twoStep();

  // A member's own two-step sign-in (centralized install): their app secret in the secret store
  // under their own name, their state (enabledAt, lastStep, recovery hashes) in kv, their passkeys
  // apart from the owner's (passkeys.mjs). Nothing of one member opens another's account.
  const memberSecretName = (id) => `auth/totp/user/${id}`;
  const memberStateKey = (id) => `auth_2fa:user:${id}`;
  const memberTwoStep = (id) => {
    const state = store.getKv(memberStateKey(id));
    return state && typeof state === "object" && box.get(memberSecretName(id)) ? state : null;
  };
  const memberPasskeyCount = (id) => {
    const items = store.getKv(`auth_passkeys:user:${id}`);
    return Array.isArray(items) ? items.length : 0;
  };
  // A passkey is itself two factors (the device and the face, finger or PIN), so it counts too.
  const memberSetupRequired = (id) => policy().members && !memberTwoStep(id) && !memberPasskeyCount(id);
  const memberMisses = new Map(); // user id -> [times of wrong codes]
  const memberLocked = (id, now = Date.now()) => {
    const list = (memberMisses.get(id) || []).filter((t) => now - t < FAILURE_WINDOW_MS);
    memberMisses.set(id, list);
    return list.length >= CODE_MISS_CAP ? Math.ceil((list[0] + FAILURE_WINDOW_MS - now) / 1000) : 0;
  };
  function acceptMemberCode(id, code) {
    const state = memberTwoStep(id);
    if (!state) return null;
    const step = totpMatch(box.get(memberSecretName(id)), code);
    if (step !== null && step > Number(state.lastStep || 0)) {
      store.setKv(memberStateKey(id), { ...state, lastStep: step });
      return "totp";
    }
    const hash = recoveryHash(code);
    const left = Array.isArray(state.recovery) ? state.recovery : [];
    if (String(code || "").replace(/[^a-z0-9]/gi, "").length === 10 && left.includes(hash)) {
      store.setKv(memberStateKey(id), { ...state, recovery: left.filter((h) => h !== hash) });
      return "recovery";
    }
    return null;
  }
  /** The owner's reset for a member who lost their phone: their code, recovery codes and passkeys go. */
  function resetMemberTwoStep(id) {
    box.delete(memberSecretName(id));
    store.deleteKv(memberStateKey(id));
    store.deleteKv(`auth_passkeys:user:${id}`);
  }
  const tell = (event) => {
    try {
      onEvent?.(event);
    } catch {
      /* a notice never breaks sign-in */
    }
  };
  let codeMisses = [];
  const codeLocked = (now = Date.now()) => {
    codeMisses = codeMisses.filter((t) => now - t < FAILURE_WINDOW_MS);
    return codeMisses.length >= CODE_MISS_CAP ? Math.ceil((codeMisses[0] + FAILURE_WINDOW_MS - now) / 1000) : 0;
  };
  // "totp" | "recovery" | null. A step already used, or a recovery code already spent, never works again.
  function acceptCode(code) {
    const state = twoStep();
    if (!state) return null;
    const step = totpMatch(box.get(TOTP_SECRET), code);
    if (step !== null && step > Number(state.lastStep || 0)) {
      store.setKv("auth_2fa", { ...state, lastStep: step });
      return "totp";
    }
    const hash = recoveryHash(code);
    const left = Array.isArray(state.recovery) ? state.recovery : [];
    if (String(code || "").replace(/[^a-z0-9]/gi, "").length === 10 && left.includes(hash)) {
      store.setKv("auth_2fa", { ...state, recovery: left.filter((h) => h !== hash) });
      return "recovery";
    }
    return null;
  }
  const pendingSetups = new Map(); // session id -> { secret, expires }
  const sessionIdOf = (value) => {
    const parts = String(value || "").split(".");
    return parts[0] === "u" ? parts[4] || "" : parts[2] || "";
  };

  const failures = new Map(); // ip -> { count, until }
  let globalFailures = []; // failure times across every address
  const clientIp = (c) => clientAddress(c.env?.incoming, trustedProxies);

  // Expired entries go on every check, so memory holds only the recent window even under a flood.
  function prune(now) {
    for (const [ip, entry] of failures) if (now >= entry.until) failures.delete(ip);
    globalFailures = globalFailures.filter((t) => now - t < GLOBAL_FAILURE_WINDOW_MS);
  }

  const MAX_TRIES = 5;
  // Seconds this address still has to wait, or 0.
  function limited(ip) {
    const now = Date.now();
    prune(now);
    const entry = failures.get(ip);
    return entry && entry.count >= MAX_TRIES && now < entry.until ? Math.ceil((entry.until - now) / 1000) : 0;
  }

  function recordFailure(ip) {
    const now = Date.now();
    const entry = failures.get(ip);
    const count = entry && now < entry.until ? entry.count + 1 : 1;
    failures.set(ip, { count, until: now + FAILURE_WINDOW_MS });
    globalFailures.push(now);
    return Math.max(0, MAX_TRIES - count);
  }

  // Revoked session ids: one kv map { id: revokedAt } . An id older than the longest cookie lifetime can never come back and is pruned on write.
  function revokedMap() {
    const map = store.getKv("session_revoked");
    return map && typeof map === "object" && !Array.isArray(map) ? map : {};
  }
  function revoke(sessionId) {
    const now = Date.now();
    const next = {};
    for (const [id, at] of Object.entries(revokedMap())) if (now - Number(at) <= SESSION_MS) next[id] = at;
    next[sessionId] = now;
    store.setKv("session_revoked", next);
  }
  // session_revoked:<id> is an older per-key format.
  const isRevoked = (sessionId) => Boolean(revokedMap()[sessionId] || store.getKv(`session_revoked:${sessionId}`));

  // Value = issued.version[.sessionId]. A Griffin cookie from before session ids has none; it is
  // still accepted (re-issued with an id on use) so existing devices are not logged out.
  function valueValid(value) {
    if (!value || String(value).startsWith("u.")) return false;
    const [issued, version, sessionId] = String(value).split(".");
    if (Date.now() - Number(issued) > SESSION_MS) return false;
    if (version !== String(store.getKv("session_version") || 1)) return false;
    return !sessionId || !isRevoked(sessionId);
  }

  // Secure over HTTPS: directly, on the public host, or when a trusted proxy (CIDR list) vouches
  // with x-forwarded-proto. Plain LAN HTTP still needs a cookie it can send back.
  function secure(c) {
    if (secureCookie || new URL(c.req.url).protocol === "https:") return true;
    if (publicHost && c.req.header("host") === publicHost) return true;
    const peer = normalizeIp(c.env?.incoming?.socket?.remoteAddress);
    return trusts(trustedProxies, peer) && c.req.header("x-forwarded-proto") === "https";
  }

  async function issue(c, sessionId = crypto.randomBytes(16).toString("base64url")) {
    const value = `${Date.now()}.${store.getKv("session_version") || 1}.${sessionId}`;
    await setSignedCookie(c, COOKIE, value, secret, {
      httpOnly: true,
      // Strict holds: every link Griffin sends (Telegram, push) opens the public SPA shell
      // (/#/c/<id>), and its /api fetches are same-site, so the cookie goes with them.
      sameSite: "Strict",
      secure: secure(c),
      path: "/",
      maxAge: SESSION_MS / 1000,
    });
    return value;
  }

  // The request's live session value, or null. An id-less cookie is re-issued with a session id.
  async function session(c) {
    const value = await getSignedCookie(c, secret, COOKIE);
    if (!valueValid(value)) return null;
    return String(value).split(".")[2] ? value : issue(c);
  }

  function userValueState(value) {
    if (!value || !String(value).startsWith("u.") || !store.getAppUser) return null;
    const [, userId, issued, version, sessionId] = String(value).split(".");
    if (!userId || !sessionId || Date.now() - Number(issued) > SESSION_MS || isRevoked(sessionId)) return null;
    const row = store.getAppUser(userId);
    if (!row || !row.enabled || version !== String(row.session_version || 1)) return null;
    return { value, row, user: publicAppUser(row) };
  }
  async function issueUser(c, row, sessionId = crypto.randomBytes(16).toString("base64url")) {
    const value = `u.${row.id}.${Date.now()}.${row.session_version || 1}.${sessionId}`;
    await setSignedCookie(c, COOKIE, value, secret, {
      httpOnly: true,
      sameSite: "Strict",
      secure: secure(c),
      path: "/",
      maxAge: SESSION_MS / 1000,
    });
    return value;
  }
  async function requireOwnerSession(c) {
    const value = await session(c);
    if (value) return { value, denied: null };
    if (await userSession(c)) return { value: null, denied: c.json({ error: "owner access required" }, 403) };
    return { value: null, denied: c.json({ error: "unauthorized" }, 401) };
  }

  async function userSession(c) {
    const value = await getSignedCookie(c, secret, COOKIE);
    return userValueState(value);
  }

  // The public name moved (OLD_HOSTS, app.mjs): the browser's cookie belongs to the old name, so the
  // redirect carries the session over with a one-time code instead of asking for the token again
  // (nobody should be locked out by a rename). Single use, two minutes, in memory.
  const carries = new Map();
  async function carryCode(c) {
    const value = await session(c);
    if (!value) return null;
    const now = Date.now();
    for (const [code, item] of carries) if (item.expires < now) carries.delete(code);
    const code = crypto.randomBytes(24).toString("base64url");
    carries.set(code, { expires: now + 120_000 });
    return code;
  }
  const safeTarget = (to) => (typeof to === "string" && to.startsWith("/") && !to.startsWith("//") && !to.startsWith("/\\") ? to : "/");

  return {
    carryCode,
    /** For the users page: whether a member has their second step on, and how many passkeys. */
    /** Whether this person (null: the owner) has two-step sign-in or a passkey on (the 2FA notice, notices.mjs). */
    twoStepOn: (id) => (id ? Boolean(memberTwoStep(id)) || memberPasskeyCount(id) > 0 : Boolean(twoStep())),
    memberSecurity: (id) => ({ twoStep: Boolean(memberTwoStep(id)), passkeys: memberPasskeyCount(id), setupRequired: memberSetupRequired(id) }),
    resetMemberTwoStep,
    routes(app) {
      app.get("/api/auth/carry", async (c) => {
        const code = String(c.req.query("c") || "");
        const item = carries.get(code);
        carries.delete(code);
        if (item && item.expires >= Date.now()) await issue(c);
        c.header("cache-control", "no-store");
        return c.redirect(safeTarget(c.req.query("to")), 302);
      });

      // Same-origin check for every state-changing request, JSON included
      // (the cookie is also SameSite=Strict).
      app.use("/api/*", async (c, next) => {
        if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return next();
        const site = c.req.header("sec-fetch-site");
        if (site && !["same-origin", "none"].includes(site)) return c.json({ error: "cross-site request" }, 403);
        const origin = c.req.header("origin");
        if (origin && origin !== new URL(c.req.url).origin && origin !== publicOrigin) return c.json({ error: "cross-origin request" }, 403);
        return next();
      });

      app.post("/api/auth/login", async (c) => {
        const ip = clientIp(c);
        // retryAfter / remaining let the login page say exactly how long to wait or how many tries are left.
        const wait = limited(ip);
        if (wait) {
          c.header("retry-after", String(wait));
          return c.json({ error: "too many attempts", retryAfter: wait }, 429);
        }
        // A flood across many addresses never locks anyone out (the owner's own address must get
        // in); it only slows every attempt while it lasts.
        if (globalFailures.length >= globalFailureCap) await new Promise((resolve) => setTimeout(resolve, globalOverflowDelayMs));
        const body = await c.req.json().catch(() => ({}));
        if (!isOwnerToken(body.token)) {
          const hash = hashUserToken(body.token);
          const member = hash && store.findAppUserByTokenHash ? store.findAppUserByTokenHash(hash) : null;
          if (member) {
            if (!member.enabled) {
              recordFailure(ip);
              return c.json({ error: tr("این حساب غیرفعال شده است.") }, 403);
            }
            // Their own second step, when they turned it on: the token alone is not enough.
            if (memberTwoStep(member.id)) {
              const code = String(body.code || "").trim();
              if (!code) return c.json({ error: "code required", needCode: true }, 401);
              const locked = memberLocked(member.id);
              if (locked) {
                c.header("retry-after", String(locked));
                return c.json({ error: "too many wrong codes", needCode: true, retryAfter: locked }, 429);
              }
              if (!acceptMemberCode(member.id, code)) {
                memberMisses.set(member.id, [...(memberMisses.get(member.id) || []), Date.now()]);
                const remaining = recordFailure(ip);
                tell({ kind: memberLocked(member.id) ? "code-locked" : "code-miss", ip, name: member.display_name, userAgent: String(c.req.header("user-agent") || "").slice(0, 160) });
                return c.json({ error: "invalid code", needCode: true, remaining, ...(remaining ? {} : { retryAfter: FAILURE_WINDOW_MS / 1000 }) }, 401);
              }
            }
            failures.delete(ip);
            const fresh = store.updateAppUser(member.id, { lastLoginAt: new Date().toISOString() }) || member;
            await issueUser(c, fresh);
            return c.json({ ok: true, role: fresh.role || "member", user: publicAppUser(fresh), ...(memberSetupRequired(fresh.id) ? { setupRequired: true } : {}) });
          }
          const remaining = recordFailure(ip);
          return c.json({ error: "invalid token", remaining, ...(remaining ? {} : { retryAfter: FAILURE_WINDOW_MS / 1000 }) }, 401);
        }
        const userAgent = String(c.req.header("user-agent") || "").slice(0, 160);
        let via = "token";
        if (twoStep() && local(c)) via = "local";
        else if (twoStep()) {
          const code = String(body.code || "").trim();
          if (!code) return c.json({ error: "code required", needCode: true }, 401);
          const locked = codeLocked();
          if (locked) {
            c.header("retry-after", String(locked));
            return c.json({ error: "too many wrong codes", needCode: true, retryAfter: locked }, 429);
          }
          via = acceptCode(code);
          if (!via) {
            // The token was right: whoever this is holds it. The owner hears at once.
            codeMisses.push(Date.now());
            const remaining = recordFailure(ip);
            tell({ kind: codeLocked() ? "code-locked" : "code-miss", ip, userAgent });
            return c.json({ error: "invalid code", needCode: true, remaining, ...(remaining ? {} : { retryAfter: FAILURE_WINDOW_MS / 1000 }) }, 401);
          }
        }
        failures.delete(ip);
        await issue(c);
        if (via !== "local" && !local(c)) tell({ kind: "login", ip, via, userAgent });
        return c.json({ ok: true });
      });

      // A team invite (users.mjs, one-time-codes.mjs): the link's code works once, before it expires,
      // and signs the person in with a fresh personal token shown to them once (any older token of
      // theirs stops working). With their own two-step on, only the token comes back: they sign in with it and their code.
      app.post("/api/auth/invite", async (c) => {
        const ip = clientIp(c);
        const wait = limited(ip);
        if (wait) {
          c.header("retry-after", String(wait));
          return c.json({ error: "too many attempts", retryAfter: wait }, 429);
        }
        const body = await c.req.json().catch(() => ({}));
        const used = consumeCode(store, { purpose: "invite", code: body.code });
        const row = used ? store.getAppUser?.(used.subject) : null;
        if (!row || !row.enabled) {
          recordFailure(ip);
          return c.json({ error: tr("این لینک دعوت معتبر نیست، منقضی شده یا قبلاً استفاده شده است.") }, 410);
        }
        failures.delete(ip);
        const token = mintUserToken();
        const fresh = store.updateAppUser(row.id, { tokenHash: hashUserToken(token), bumpSessionVersion: true, lastLoginAt: new Date().toISOString() });
        openTeam(store).audit({ id: row.id }, "invite.accepted", row.id);
        c.header("cache-control", "no-store");
        if (memberTwoStep(row.id)) return c.json({ ok: true, token, needCode: true });
        await issueUser(c, fresh);
        return c.json({ ok: true, token, role: fresh.role || "member", user: publicAppUser(fresh), ...(memberSetupRequired(fresh.id) ? { setupRequired: true } : {}) });
      });

      // The owner's one-time sign-in link (the installer's first login, `griffin login-link` later), a
      // one-time code (one-time-codes.mjs) of purpose "owner-login". Minted only from this machine with
      // the owner token, so it is no more than what the shell holding the data folder already has;
      // a new one voids the older ones.
      app.post("/api/auth/login-link", async (c) => {
        const header = c.req.header("authorization") || "";
        if (!(local(c) && header.startsWith("Bearer ") && isOwnerToken(header.slice(7).trim()))) return c.json({ error: "only from the server itself, with the owner token" }, 403);
        const body = await c.req.json().catch(() => ({}));
        const minutes = Math.min(Math.max(Number(body.minutes) || 60, 1), 24 * 60);
        revokeCodes(store, { purpose: "owner-login", subject: "owner" });
        const { code, expiresAt } = mintCode(store, { purpose: "owner-login", subject: "owner", ttlMs: minutes * 60_000, by: "owner" });
        const base = publicOrigin || new URL(c.req.url).origin;
        c.header("cache-control", "no-store");
        return c.json({ url: `${base}/#login=${code}`, expiresAt });
      });
      // Use: the login page posts the code from the link's fragment (never sent in a URL, so link
      // previews and proxy logs never see or spend it). Rate-limited like the token.
      app.post("/api/auth/login-link/use", async (c) => {
        const ip = clientIp(c);
        const wait = limited(ip);
        if (wait) {
          c.header("retry-after", String(wait));
          return c.json({ error: "too many attempts", retryAfter: wait }, 429);
        }
        const body = await c.req.json().catch(() => ({}));
        if (!consumeCode(store, { purpose: "owner-login", code: body.code })) {
          recordFailure(ip);
          return c.json({ error: "this sign-in link is used or expired" }, 401);
        }
        failures.delete(ip);
        await issue(c);
        tell({ kind: "login", ip, via: "link", userAgent: String(c.req.header("user-agent") || "").slice(0, 160) });
        return c.json({ ok: true });
      });

      // Passkeys (passkeys.mjs): a sign-in with the device itself; adding one needs fresh proof.
      passkeyRoutes(app, {
        store,
        issuer,
        session,
        issue,
        tell,
        limited,
        recordFailure,
        clearFailures: (ip) => failures.delete(ip),
        clientIp,
        proofOk: (body) => (twoStep() ? (acceptCode(body.code) ? true : "invalid code") : isOwnerToken(body.token) ? true : "invalid token"),
        // A member's own passkeys: proof is their current code, or their own token while they have none.
        userSession,
        issueUser,
        memberProofOk: (row, body) => (memberTwoStep(row.id) ? (acceptMemberCode(row.id, body.code) ? true : "invalid code") : hashUserToken(body.token) && hashUserToken(body.token) === row.token_hash ? true : "invalid token"),
      });

      // Two-step sign-in. Under /api/auth/ (public in the middleware), so each route checks the page's
      // login cookie itself: a Bearer token never turns it on or off, except from this machine (off,
      // for a lost phone: `curl -X POST -H "Authorization: Bearer $(cat data/owner.token)" http://127.0.0.1:<port>/api/auth/2fa/disable`).
      // Whose two-step sign-in this page is changing: the owner's (his login cookie) or a member's
      // (their own cookie). { denied } when neither. Each subject has its own secret and state.
      async function subjectOf(c) {
        const value = await session(c);
        if (value) {
          return {
            value,
            member: null,
            state: () => twoStep(),
            setState: (next) => store.setKv("auth_2fa", next),
            secretGet: () => box.get(TOTP_SECRET),
            secretSet: (secretValue) => box.set(TOTP_SECRET, secretValue, { note: "two-step sign-in (authenticator app)" }),
            clear: () => {
              box.delete(TOTP_SECRET);
              store.deleteKv("auth_2fa");
            },
            accept: (code) => acceptCode(code),
            required: () => policy().owner,
            account: publicHost || c.req.header("host") || "server",
            // Every other device signed out, this page kept in.
            renew: async () => {
              store.setKv("session_version", Number(store.getKv("session_version") || 1) + 1);
              await issue(c);
            },
          };
        }
        const us = await userSession(c);
        if (!us) return { denied: c.json({ error: "unauthorized" }, 401) };
        const id = us.row.id;
        return {
          value: us.value,
          member: us.row,
          state: () => memberTwoStep(id),
          setState: (next) => store.setKv(memberStateKey(id), next),
          secretGet: () => box.get(memberSecretName(id)),
          secretSet: (secretValue) => box.set(memberSecretName(id), secretValue, { note: `two-step sign-in of ${us.row.username}` }),
          clear: () => {
            box.delete(memberSecretName(id));
            store.deleteKv(memberStateKey(id));
          },
          accept: (code) => acceptMemberCode(id, code),
          required: () => policy().members,
          account: `${us.row.username}@${publicHost || c.req.header("host") || "server"}`,
          renew: async () => {
            const row = store.updateAppUser(id, { bumpSessionVersion: true });
            await issueUser(c, row);
          },
        };
      }

      // Two-step sign-in. Under /api/auth/ (public in the middleware), so each route checks the page's
      // login cookie itself: a Bearer token never turns it on or off, except from this machine (off,
      // for a lost phone: `curl -X POST -H "Authorization: Bearer $(cat data/owner.token)" http://127.0.0.1:<port>/api/auth/2fa/disable`).
      // A member's lost phone: the owner resets it (POST /api/users/:id/2fa/reset).
      app.get("/api/auth/2fa", async (c) => {
        const who = await subjectOf(c);
        if (who.denied) return who.denied;
        const state = who.state();
        return c.json({ enabled: Boolean(state), required: who.required(), enabledAt: state?.enabledAt || null, recoveryLeft: state ? (state.recovery || []).length : 0 });
      });

      // A fresh app secret for this page to show (QR + text); it counts only once a code from it is confirmed.
      app.post("/api/auth/2fa/setup", async (c) => {
        const who = await subjectOf(c);
        if (who.denied) return who.denied;
        if (who.state()) return c.json({ error: "already on" }, 409);
        const now = Date.now();
        for (const [id, item] of pendingSetups) if (item.expires < now) pendingSetups.delete(id);
        const secret = newTotpSecret();
        pendingSetups.set(sessionIdOf(who.value), { secret, expires: now + PENDING_SETUP_MS });
        const uri = otpauthUri(secret, { issuer, account: who.account });
        const { renderSVG } = await import("uqr");
        c.header("cache-control", "no-store");
        return c.json({ secret, uri, svg: renderSVG(uri, { border: 2 }) });
      });

      // Turns it on with a code from the new secret; every other device is signed out (whoever held the
      // token before now holds nothing), this page stays in, and the recovery codes are shown once.
      app.post("/api/auth/2fa/enable", async (c) => {
        const who = await subjectOf(c);
        if (who.denied) return who.denied;
        if (who.state()) return c.json({ error: "already on" }, 409);
        const pending = pendingSetups.get(sessionIdOf(who.value));
        if (!pending || pending.expires < Date.now()) return c.json({ error: "setup expired" }, 410);
        const body = await c.req.json().catch(() => ({}));
        const step = totpMatch(pending.secret, body.code);
        if (step === null) return c.json({ error: "invalid code" }, 400);
        pendingSetups.delete(sessionIdOf(who.value));
        const codes = newRecoveryCodes();
        who.secretSet(pending.secret);
        who.setState({ enabledAt: new Date().toISOString(), lastStep: step, recovery: codes.map(recoveryHash) });
        await who.renew();
        tell({ kind: "2fa-on", ip: clientIp(c), ...(who.member ? { name: who.member.display_name } : {}) });
        c.header("cache-control", "no-store");
        return c.json({ ok: true, recoveryCodes: codes });
      });

      // New recovery codes (the old ones stop working); needs a current code.
      app.post("/api/auth/2fa/recovery", async (c) => {
        const who = await subjectOf(c);
        if (who.denied) return who.denied;
        if (!who.state()) return c.json({ error: "not on" }, 409);
        const body = await c.req.json().catch(() => ({}));
        if (!who.accept(body.code)) return c.json({ error: "invalid code" }, 400);
        const codes = newRecoveryCodes();
        who.setState({ ...who.state(), recovery: codes.map(recoveryHash) });
        c.header("cache-control", "no-store");
        return c.json({ ok: true, recoveryCodes: codes });
      });

      // Off: the page's cookie and a current code — or the owner token from this machine itself.
      app.post("/api/auth/2fa/disable", async (c) => {
        const header = c.req.header("authorization") || "";
        const fromShell = local(c) && header.startsWith("Bearer ") && isOwnerToken(header.slice(7).trim());
        if (fromShell) {
          if (!twoStep()) return c.json({ ok: true });
          box.delete(TOTP_SECRET);
          store.deleteKv("auth_2fa");
          tell({ kind: "2fa-off", ip: clientIp(c), via: "local" });
          return c.json({ ok: true });
        }
        const who = await subjectOf(c);
        if (who.denied) return who.denied;
        if (!who.state()) return c.json({ ok: true });
        // Required on this install: only the server's shell (owner) or the owner's reset (a member)
        // turns it off, and the next sign-in sets it up again.
        if (who.required()) return c.json({ error: "two-step sign-in is required on this install" }, 409);
        const body = await c.req.json().catch(() => ({}));
        if (!who.accept(body.code)) return c.json({ error: "invalid code" }, 400);
        who.clear();
        tell({ kind: "2fa-off", ip: clientIp(c), via: "code", ...(who.member ? { name: who.member.display_name } : {}) });
        return c.json({ ok: true });
      });

      // The owner, for one member: sign them out of every device, or reset their second step (a lost
      // phone) so their next sign-in sets it up again. Only the owner's own login cookie.
      // The owner, or a team admin for a member or viewer (never another admin, never themselves).
      async function teamManagerFor(c, row) {
        if (await session(c)) return { actor: null, denied: null };
        const state = await userSession(c);
        if (!state) return { denied: c.json({ error: "unauthorized" }, 401) };
        if (state.row.role !== "admin" || !row || row.role === "admin" || row.id === state.row.id) return { denied: c.json({ error: "owner access required" }, 403) };
        return { actor: state.user, denied: null };
      }
      app.post("/api/users/:id/sign-out", async (c) => {
        const row = store.getAppUser?.(c.req.param("id"));
        const { actor, denied } = await teamManagerFor(c, row);
        if (denied) return denied;
        if (!row) return c.json({ error: tr("کاربر پیدا نشد.") }, 404);
        store.updateAppUser(row.id, { bumpSessionVersion: true });
        openTeam(store).audit(actor, "user.signout", row.id, { targetName: row.display_name });
        return c.json({ ok: true });
      });
      app.post("/api/users/:id/2fa/reset", async (c) => {
        const row = store.getAppUser?.(c.req.param("id"));
        const { actor, denied } = await teamManagerFor(c, row);
        if (denied) return denied;
        if (!row) return c.json({ error: tr("کاربر پیدا نشد.") }, 404);
        resetMemberTwoStep(row.id);
        store.updateAppUser(row.id, { bumpSessionVersion: true });
        openTeam(store).audit(actor, "user.2fa_reset", row.id, { targetName: row.display_name });
        return c.json({ ok: true });
      });

      // Ends this session only (its id is revoked server-side, so a copied cookie dies too);
      // revoke-all is the every-device action.
      app.post("/api/auth/logout", async (c) => {
        const sessionId = sessionIdOf(await getSignedCookie(c, secret, COOKIE));
        if (sessionId) revoke(sessionId);
        deleteCookie(c, COOKIE, { path: "/" });
        return c.json({ ok: true });
      });

      app.post("/api/auth/my-token", async (c) => {
        const us = await userSession(c);
        if (!us) return c.json({ error: "unauthorized" }, 401);
        const token = mintUserToken();
        const updated = store.updateAppUser(us.row.id, { tokenHash: hashUserToken(token), bumpSessionVersion: true });
        await issueUser(c, updated);
        c.header("cache-control", "no-store");
        return c.json({ ok: true, token });
      });

      // Ends every session on every device (a member: every session of theirs, nobody else's).
      app.post("/api/auth/revoke-all", async (c) => {
        const us = await userSession(c);
        if (us && !(await session(c))) {
          store.updateAppUser(us.row.id, { bumpSessionVersion: true });
          deleteCookie(c, COOKIE, { path: "/" });
          return c.json({ ok: true });
        }
        const { denied } = await requireOwnerSession(c);
        if (denied) return denied;
        store.setKv("session_version", Number(store.getKv("session_version") || 1) + 1);
        deleteCookie(c, COOKIE, { path: "/" });
        return c.json({ ok: true });
      });

      // Resets the owner token: the old one stops working at once (login, Bearer, the CLI) and every
      // other device is signed out; this page gets a fresh cookie and the new token, once. Only the
      // page's login cookie can do it — a Bearer holder (a script, a leaked token) cannot.
      app.post("/api/auth/rotate-token", async (c) => {
        const { denied } = await requireOwnerSession(c);
        if (denied) return denied;
        const token = writeOwnerToken();
        store.setKv("session_version", Number(store.getKv("session_version") || 1) + 1);
        await issue(c);
        c.header("cache-control", "no-store");
        return c.json({ ok: true, token });
      });

      app.get("/api/auth/me", async (c) => {
        const value = await session(c);
        if (value) return c.json({ authenticated: true, ...(setupRequired() ? { setupRequired: true } : {}) });
        const us = await userSession(c);
        if (us) return c.json({ authenticated: true, role: us.user.role, user: us.user, ...(memberSetupRequired(us.row.id) ? { setupRequired: true } : {}) });
        return c.json({ authenticated: false });
      });
    },

    // For long-lived responses (SSE): re-checks, later, what this request was authenticated with —
    // false once its session is revoked, expired or the version bumped (or the owner token changed).
    sessionChecker(c) {
      const uval = c.get?.("userSession");
      if (uval) return () => Boolean(userValueState(uval));
      const value = c.get?.("session");
      if (value) return () => valueValid(value);
      const header = c.req.header("authorization") || "";
      if (header.startsWith("Bearer ") && c.get?.("authUser")) {
        const hash = hashUserToken(header.slice(7).trim());
        return () => {
          const row = hash && store.findAppUserByTokenHash ? store.findAppUserByTokenHash(hash) : null;
          return Boolean(row && row.enabled);
        };
      }
      const near = local(c);
      return () => header.startsWith("Bearer ") && isOwnerToken(header.slice(7).trim()) && (near || !twoStep());
    },

    async middleware(c, next) {
      // Sign-in routes are public; /api/auth/zai (the owner's Z.ai account, account-routes.mjs) is not.
      const signIn = c.req.path.startsWith("/api/auth/") && !/^\/api\/auth\/zai(\/|$)/.test(c.req.path);
      if (signIn || c.req.path.startsWith("/api/public/")) return next();
      // How the owner was recognised (jobs/routes.mjs: only the page's login cookie writes as "owner";
      // the token is what a script — or a job's Bash — would carry).
      const value = await session(c);
      if (value) {
        // Not set up yet: this page may only set it up (the /api/auth/ routes above), nothing else.
        if (setupRequired()) return c.json({ error: "two-step sign-in must be set up first", setupRequired: true }, 403);
        c.set?.("session", value);
        c.set?.("ownerVia", "cookie");
        return next();
      }
      // The owner token as a Bearer header is equivalent to the login cookie — it is the same
      // credential — so the CLI and scripts work without a browser session. With two-step sign-in on,
      // only from this machine: from the network the token alone is not enough any more.
      const us = await userSession(c);
      if (us) {
        // Required for members and not set up yet: their page may only set it up (/api/auth/ above).
        if (memberSetupRequired(us.row.id)) return c.json({ error: "two-step sign-in must be set up first", setupRequired: true }, 403);
        c.set?.("userSession", us.value);
        c.set?.("authUser", us.user);
        return next();
      }
      const header = c.req.header("authorization") || "";
      if (header.startsWith("Bearer ")) {
        const bearer = header.slice(7).trim();
        if (isOwnerToken(bearer)) {
          if (twoStep() && !local(c)) return c.json({ error: "two-step sign-in is on: the owner token works only from the server itself" }, 401);
          c.set?.("ownerVia", "token");
          return next();
        }
        const hash = hashUserToken(bearer);
        const member = hash && store.findAppUserByTokenHash ? store.findAppUserByTokenHash(hash) : null;
        if (member && member.enabled) {
          // With their two-step sign-in on (or required), their token alone works only from this machine.
          if ((memberTwoStep(member.id) || memberSetupRequired(member.id)) && !local(c)) return c.json({ error: "two-step sign-in is on: this token works only from the server itself" }, 401);
          c.set?.("authUser", publicAppUser(member));
          return next();
        }
      }
      return c.json({ error: "unauthorized" }, 401);
    },
  };
}
