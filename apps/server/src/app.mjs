import { stallMiddleware } from "./stall.mjs";
import { registerWatchdog } from "./watchdog.mjs";
import { langMiddleware, tr } from "./i18n.mjs";
import { SCORE_ABOVE, SCORE_BELOW, resolveScore, scoreCeiling, scoreRows } from "./model-tier.mjs";
import { canUserAccessChat, memberApiGuard, registerUserRoutes, userCaller } from "./users.mjs";
import { CapError, openTeam, registerTeamRoutes, roleOf } from "./team.mjs";
import { memberEngines, memberRepos } from "./member-space.mjs";
import { readBuildCommit, readChangelog } from "./build-commit.mjs";
import { handoffDismissed } from "./handoff.mjs";
import { startSuggestedChat } from "./suggest-start.mjs";
import { colleagueCaller, endFullAccess, grantFullAccess, pageGrantNote } from "./colleague-access.mjs";
import { COVERAGE_CALLER, coverageOwnerNote } from "./integrations/coverage.mjs";
import { isGlobalChat, motherInfo } from "./integrations/mother.mjs";
import { createTimelineCache, olderPage, toolResult } from "./timeline-cache.mjs";
import { genv } from "./env.mjs";
import { usageByModel } from "@griffin/timeline";
import { autoTitle } from "./titles.mjs";
import { servingHeaders } from "./media.mjs";
import { artifactPage, artifactRows } from "./artifacts.mjs";
import { AGENTS, DEFAULT_AGENT } from "./agents/registry.mjs";
import { DEFAULT_PROVIDER, normalizeProvider, PROVIDERS } from "./providers/index.mjs";
import { contextCategories, modelContextWindow } from "./model-window.mjs";
import { EFFORTS, accountModel, effortOf, splitModel } from "./providers/ids.mjs";
import { chatAdvice } from "./usage-advice.mjs";
import { heavyKey, isHeavyEffort, isHeavyModel, modelHoldOn, needsConfirm, shownChoice } from "./model-policy.mjs";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maskText } from "./redact.mjs";
import { watchChat } from "./viewers.mjs";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { streamSSE } from "hono/streaming";
import { BusyError, fastWanted, keptIds, ownerTyped, setFastWanted } from "./runner.mjs";
import { branchName, branchOfTree } from "./worktrees.mjs";
import { extensionCommands as extensionCommandList, publicCommands, repoCommands } from "./slash-commands.mjs";
import { deliverPeer, thirdPartyKey } from "./related.mjs";
import { proposalKey, routeKey } from "./proposals.mjs";
import { COMPACT_COMMAND, addTurn, forkChat } from "./fork.mjs";
import { isOwnersMessage } from "./owner-chat-tools.mjs";
import { materializeTaskChat } from "./tasks.mjs";
import { buildInbox, removeOwnerTask } from "./inbox.mjs";
import { currentProduct } from "./identity.mjs";
import { PERSONA } from "./persona.mjs";
import { explainRun } from "./why.mjs";
import { isDateKey, ownerTimeZone, TOKEN_USAGE_MAX_DAYS } from "./token-usage.mjs";
import { usageAnswers } from "./usage-read.mjs";
import { newestOnly } from "./chat-search.mjs";
import { registerGuestRoutes, registerOwnerShareRoutes } from "./private-share.mjs";
import { createUploads, registerUploadRoutes } from "./uploads.mjs";
import { promptSha, publicSuggestion, setSideAllowEdits, settleSuggestion, sideAllowsEdits, SUGGEST_NOTE_MAX } from "./chat-tools.mjs";
import { fitPdfBudget, MAX_FILES, notePdfs, parseFiles, pdfKey, unnotePdfs } from "./attachments.mjs";
import { noteOwnerOrder, ownerLabel } from "./guard.mjs";
import { isReminder, reminderMessage } from "./later.mjs";
import { withStartingCall } from "./task-notes.mjs";
import { buildPrompt, parseAnswer, wordFallback, DIGEST_CHATS, MAX_PICKS } from "./describe-search.mjs";

// A chat's mode: «agent» and «plan», and for Claude the permission modes of providers/claude.mjs.
const CHAT_MODES = new Set(["agent", "plan", "auto", "ask", "edits"]);

const MAX_TEXT = 20_000;
// How long one built chat list may answer other pages without a «chats» event (see /api/chats).
const LIST_REUSE_MS = 10_000;
const TASK_OUTPUT_TAIL = 64 * 1024;

// i18n-dynamic-start
const NO_MCP_SESSION = "هیچ جلسهٔ باز Claude Code نیست؛ در یک گفتگو پیامی بفرستید تا سرورهای MCP بالا بیایند، بعد دوباره ببینید.";
// i18n-dynamic-end

// Name, status, scope and tool count of an MCP server: never its config (headers, env, URLs with keys).
export function publicMcpServer(server) {
  return {
    name: String(server?.name || ""),
    status: String(server?.status || "unknown"),
    scope: server?.scope || server?.source || null,
    error: server?.error ? maskText(String(server.error)).slice(0, 500) : null,
    tools: Array.isArray(server?.tools) ? server.tools.length : null,
    serverName: server?.serverInfo?.name || null,
  };
}
const MAX_IMAGES = 20;
// What goes to the model inside the message, as before: the rest of a message's pictures are kept as
// files, so a message of many cannot weigh the session down on every later turn.
const MAX_INLINE_IMAGES = 4;
const MAX_IMAGE_BASE64 = 7_000_000; // ~5 MB
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

// What publicChat asks the runner about a chat (set by createApp): Claude's suggested next message,
// the auto-continue time and fast mode.
let live = null;

// onNoteRun(note, { chat } | { error }): a timed note («بعداً») ran or failed; the server tells the owner.
// Private shares (private-share.mjs), behind privateShare() (the PRIVATE_SHARE switch, default on):
// guestTelegram is the owner's Telegram account as { resolve, search, send }, or a getter returning it
// (null while not connected); onGuestActivity(chat, { kind, from, text? }) rings the owner when the
// person leaves a note or moves the share to a new device.
// The commit this build came from (build-commit.mjs): read once per process, on first use.
let bootCommit;
const runningCommit = () => (bootCommit === undefined ? (bootCommit = readBuildCommit()) : bootCommit);

// Engines whose «/compact» Griffin does itself (a fresh session seeded with a short recap, fork.mjs
// compactedTurns): all but Claude Code (its own compaction) and Cursor (its SDK takes no seed).
const griffinCompacts = (engine) => Boolean(engine) && engine !== "claude" && engine !== "cursor";

export function createApp({ store, runner, heldToDefaults = () => false, modelUnavailable = () => false, concurrentAdvice = () => null, describeSearch = null, timelines = createTimelineCache({ store }), usageReads = usageAnswers(store), chatHits = (query, options) => store.searchChatHits(query, options), isValidRepo = () => false, defaultRepo = () => null, folderSwitch = null, asks, models = async () => [], usage = async () => ({ providers: [] }), contextWindowOf = () => null, contextPartsOf = () => null, compactAtOf = () => null, onCompact = () => {}, extraRoutes, auth, version = "dev", uploadsDir = join(tmpdir(), `griffin-uploads-${process.pid}`), movedHosts = [], publicUrl = "", onNoteRun = null, sideChat = () => true, privateShare = () => false, guestTelegram = null, onGuestActivity = null, nextStepReturns = () => false, enterKey = () => "enter", searchMessages = () => false, iconVersion = () => "", buildCommit = runningCommit(), sessionRecheckMs = 60_000, updates = null, previews = null, mentionNote = () => "", repoDirOf = null, extensionCommands = () => [], memberSpaces = null, onModeChosen = () => {}, onModelChanged = () => {}, onClientError = () => {}, engineName = (id) => id, watchdog = null }) {
  const app = new Hono();
  const sendingByClientId = new Map(); // "<chatId>:<clientId>" -> the send still in flight
  const uploads = createUploads(uploadsDir);
  // What the owner tagged with «@» in a message (agents, colleagues' agents, his chats): a note for
  // the chat's agent only.
  const tagged = (text, chat) => {
    try {
      // The owner's own chats and agents are his to tag (audit IDOR: a member's «@title» resolved
      // one of his chats and handed its id and title to the member's agent).
      if (chat?.user_id || String(chat?.caller || "").startsWith("user:")) return "";
      return mentionNote(text, chat) || "";
    } catch {
      return "";
    }
  };

  // Everything a request does speaks its reader's language (i18n.mjs).
  app.use("*", langMiddleware);
  // What each stall of the event loop was serving (stall.mjs).
  app.use("*", stallMiddleware);

  // Live previews of apps (previews.mjs): /p/<token>/… is proxied to the sandbox, and answered before
  // anything else (the old-name redirect below included) because the preview host may be that name.
  if (previews) {
    app.use("*", async (c, next) => {
      const res = await previews.handle(c.req.raw);
      return res || next();
    });
  }

  // The public name moved (GRIFFIN_OLD_HOSTS → GRIFFIN_PUBLIC_URL): a browser on an old
  // name gets a permanent redirect. Only GET/HEAD — MCP clients and Telegram webhooks POST and do not
  // follow redirects, so they keep being served on the old name.
  if (movedHosts.length && publicUrl) {
    app.use("*", async (c, next) => {
      const host = String(c.req.header("x-forwarded-host") || c.req.header("host") || "").split(",")[0].trim().split(":")[0].toLowerCase();
      if ((c.req.method === "GET" || c.req.method === "HEAD") && movedHosts.includes(host)) {
        const url = new URL(c.req.url);
        const base = publicUrl.replace(/\/+$/, "");
        // A page opened on the old name with its login cookie: carry the session to the new name
        // (auth.carryCode), so nobody types the token again. 302 — the code is single use.
        const code = c.req.method === "GET" && !url.pathname.startsWith("/api/") && auth?.carryCode ? await auth.carryCode(c) : null;
        if (code) return c.redirect(`${base}/api/auth/carry?c=${code}&to=${encodeURIComponent(url.pathname + url.search)}`, 302);
        return c.redirect(`${base}${url.pathname}${url.search}`, 301);
      }
      return next();
    });
  }
  live = {
    heldToDefaults,
    suggestion: (id) => runner.suggestion?.(id) ?? null,
    limitResumeAt: (id) => runner.limitResumeAt?.(id) ?? null,
    fastState: (id) => runner.fastState?.(id) ?? null,
    backgroundTasks: (id) => runner.backgroundTasks?.(id) || [],
    wakeups: (id) => runner.wakeups?.(id) || [],
    // Parked on a question only the owner answers (in memory: asks keyed by the chain's root) —
    // any open one, not only the queue head.
    waitingForOwner: (id) => Boolean(asks?.ownerWaiting?.(id) ?? asks?.audienceOf?.(id) === "owner"),
  };
  const knownAgent = (id) => Boolean(id && (store.getAgentProfile?.(id) || AGENTS[id]));

  // SSE: the session a stream was opened with is re-checked at most every sessionRecheckMs for as
  // long as it is open; a revoked (or expired) session closes it. Without auth, always live.
  function sessionWatch(c) {
    const check = auth?.sessionChecker?.(c);
    if (!check) return () => true;
    let checkedAt = Date.now();
    let ok = true;
    return () => {
      if (ok && Date.now() - checkedAt >= sessionRecheckMs) {
        checkedAt = Date.now();
        ok = check();
      }
      return ok;
    };
  }

  // quietSec: seconds since the last thing happened in any chat (0 while a run is working). griffin-pull's
  // automatic update waits for it, so an install is not restarted under someone who is mid-conversation.
  // Newest event by primary key: cheap even on a huge events table.
  // A run parked on a question to a person does not hold it at 0 (2026-11-28: six chats parked on an
  // answer for hours kept one install «not quiet» all morning; the release fixing its engine
  // was never taken). The question they asked is itself the last event. Working runs hold it at 0.
  const quietSec = () => {
    // workingRuns, the same as a press waits for: parked runs (waiting for a person) are not work.
    const working = typeof runner.workingCount === "function" ? runner.workingCount() : runner.activeCount();
    if (working > 0) return 0;
    try {
      const last = store.db.prepare("SELECT at FROM events ORDER BY id DESC LIMIT 1").get();
      const t = last ? Date.parse(last.at) : NaN;
      return Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 1000)) : null;
    } catch { return null; }
  };
  app.get("/healthz", (c) => {
    const q = quietSec();
    return c.json({ ok: true, version, ...(buildCommit ? { commit: buildCommit } : {}), activeRuns: runner.activeCount(), workingRuns: runner.workingCount?.() ?? runner.activeCount(), ...(q === null ? {} : { quietSec: q }) });
  });

  // The CDN (NSIN) in front must never cache or buffer an API response — each can be session-scoped
  // or live. no-store is set before the handler (media may override it); an SSE stream gets
  // no-transform and x-accel-buffering after, so an intermediary does not hold its events back.
  app.use("/api/*", async (c, next) => {
    c.header("cache-control", "no-store");
    await next();
    if (c.res.headers.get("content-type")?.startsWith("text/event-stream")) {
      c.res.headers.set("cache-control", "no-cache, no-transform");
      c.res.headers.set("x-accel-buffering", "no");
    }
  });
  // JSON answers go out gzipped: the chat list alone was ~900 KB raw on an install with ~800 chats,
  // fetched on every list change by every open page, through the CDN and the colleagues' relays.
  // Streams (text/event-stream) and answers already encoded (the timeline) are left as they are.
  app.use("/api/*", compress({ encoding: "gzip" }));

  // The assistant's name and the product for this install (persona.mjs, identity.mjs): the login page
  // needs them before auth, and a fresh browser takes the product's skin. No owner name here.
  app.get("/api/public/brand/info", (c) => {
    const product = currentProduct();
    return c.json({ name: PERSONA.name, latin: PERSONA.latin, product: product.name, productLatin: product.latin, productId: product.id, skin: product.skin, iconV: iconVersion(), modelHold: modelHoldOn(genv("MODEL_HOLD", "off")), statusUrl: genv("STATUS_URL", "") || null });
  });

  // The model score table (model-scores.mjs), for every other Griffin install: they read it from here when they have no
  // Artificial Analysis key of their own. Public, read-only, numbers only; registered before the /:token route below.
  app.get("/api/public/model-scores", (c) => {
    const rows = scoreRows();
    c.header("cache-control", "public, max-age=3600");
    return c.json({ source: "Artificial Analysis Intelligence Index", attribution: "https://artificialanalysis.ai", at: new Date().toISOString(), rows });
  });

  // Public read-only view of a shared chat. Registered before auth; everything is scoped to the
  // chat the token belongs to (media and charts of other chats are not reachable through it).
  const shared = (c) => store.chatForShare(c.req.param("token"));
  app.get("/api/public/:token", async (c) => {
    const chat = shared(c);
    if (!chat) return c.json({ error: "not found" }, 404);
    c.header("cache-control", "no-store");
    c.header("x-robots-tag", "noindex");
    store.chatOpened?.(chat.id);
    const { timeline } = await timelines.get(chat.id);
    return c.json({ chat: { title: chat.title, createdAt: chat.created_at }, timeline });
  });
  app.get("/api/public/:token/media/:id", (c) => {
    const chat = shared(c);
    const media = chat && store.getMedia?.(c.req.param("id"));
    if (!media || media.chat_id !== chat.id) return c.json({ error: "not found" }, 404);
    return sendMedia(c, media);
  });
  app.get("/api/public/:token/media/:id/page", (c) => {
    const chat = shared(c);
    const media = chat && store.getMedia?.(c.req.param("id"));
    if (!media || media.chat_id !== chat.id) return c.json({ error: "not found" }, 404);
    return sendArtifactPage(c, media);
  });
  app.get("/api/public/:token/charts/:id", (c) => {
    const chat = shared(c);
    const chart = chat && store.getChart(c.req.param("id"));
    if (!chart || chart.chat_id !== chat.id) return c.json({ error: "not found" }, 404);
    return c.json({ chart });
  });

  // A colleague's own scoreboard (owner, 2026-10-05: trust comes back from numbers, not promises):
  // their recent requests to Griffin with outcome and duration. Link-only, no login, no chat content.
  app.get("/api/public/peer-status/:token", (c) => {
    const userId = store.getKv(`peerstatus:${c.req.param("token")}`);
    const peer = userId && store.getPeerUser?.(userId);
    if (!peer) return c.json({ error: "not found" }, 404);
    c.header("cache-control", "no-store");
    c.header("x-robots-tag", "noindex");
    const weekAgo = Date.now() - 7 * 86400_000;
    const tasks = store.listTasks(userId, { limit: 200 }).filter((t) => Date.parse(t.created_at) > weekAgo);
    const minutes = (t) => Math.max(0, Math.round((Date.parse(t.updated_at) - Date.parse(t.created_at)) / 6_000) / 10);
    const done = tasks.filter((t) => ["completed", "failed", "canceled", "rejected"].includes(t.state));
    const sorted = done.map(minutes).sort((a, b) => a - b);
    return c.json({
      label: peer.label || userId,
      stats: {
        total: tasks.length,
        completed: tasks.filter((t) => t.state === "completed").length,
        failed: tasks.filter((t) => ["failed", "canceled", "rejected"].includes(t.state)).length,
        open: tasks.length - done.length,
        medianMinutes: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
        within5: done.filter((t) => minutes(t) <= 5).length,
      },
      tasks: tasks.slice(0, 100).map((t) => ({
        at: t.created_at,
        state: t.state,
        minutes: done.includes(t) ? minutes(t) : null,
        title: String(store.getChat(t.chat_id)?.title || "").replace(/^[^:]*:\s*/, "").slice(0, 140),
        reason: t.state_reason || null,
        checkpoints: Number(store.getKv(`peerck:${t.id}`) || 0),
      })),
    });
  });

  // Private shares: one chat for one named person, behind a code sent to their Telegram.
  registerGuestRoutes(app, { store, timelines, sendMedia, sendArtifactPage, guestTelegram, publicUrl, onGuestActivity, enabled: privateShare });

  // The status sidecar's own door (watchdog.mjs), before the login: its bearer is watchdog.key.
  if (watchdog) {
    app.use("/api/*", watchdog.activity.middleware);
    registerWatchdog(app, { store, runner, updates, ...watchdog });
  }

  if (auth) {
    auth.routes(app);
    app.use("/api/*", auth.middleware);
  } else {
    app.get("/api/auth/me", (c) => c.json({ authenticated: true }));
    app.post("/api/auth/login", (c) => c.json({ ok: true }));
    app.post("/api/auth/logout", (c) => c.json({ ok: true }));
  }
  app.use("/api/*", memberApiGuard());
  const team = openTeam(store);
  // A chat shared with this user (team.mjs) is theirs to read: these views only, never its folder,
  // its tools' settings or anything that writes.
  const SHARED_READ = /^\/api\/chats\/[^/]+(\/(timeline(\/older)?|events|stream|tool-result|media|charts|sides|tasks(\/[^/]+\/output)?|refs|search))?$/;
  const canReadChat = (user, chatId) => canUserAccessChat(store, user, chatId) || Boolean(team.shareAccess(user.id, chatId));
  const enforceChatOwner = async (c, next) => {
    const authUser = c.get?.("authUser");
    if (!authUser) return next();
    const id = c.req.param("id");
    if (!id || id === "search" || id === "describe-search" || id === "delete-archived") return next();
    const reading = c.req.method === "GET" || c.req.method === "HEAD";
    if (canUserAccessChat(store, authUser, id)) {
      // A viewer keeps reading their own chats (a member turned viewer) but changes nothing in them.
      if (roleOf(authUser) === "viewer" && !reading) return c.json({ error: tr("نقش «بیننده» فقط می‌خواند.") }, 403);
      return next();
    }
    if (reading && SHARED_READ.test(c.req.path) && team.shareAccess(authUser.id, id)) return next();
    return c.json({ error: "chat not found" }, 404);
  };
  app.use("/api/chats/:id", enforceChatOwner);
  app.use("/api/chats/:id/*", enforceChatOwner);
  registerUserRoutes(app, { store, readJson, memberSpaces, isValidRepo, publicUrl, security: auth?.memberSecurity || null, isCentral: () => genv("INSTALL_MODE", "") === "central" });
  registerTeamRoutes(app, { store, readJson, isActive: (id) => Boolean(runner.isActive?.(id)), publicChat: (s, chat) => publicChat(s, chat), usage });
  // The running version and what changed (the web shows the news once after an update).
  let changes;
  app.get("/api/version", (c) => {
    changes ??= readChangelog();
    return c.json({ commit: buildCommit || null, changes: updates ? updates.persian(changes.slice(0, 40)) : changes });
  });
  // A newer release the owner may take (update.mjs): what it changes, and «آپدیت» asks the host to install it.
  app.get("/api/update", (c) => {
    if (!updates) return c.json({ current: buildCommit || null, available: null, requested: null, status: null });
    // `live` = what is going on in this install right now: the update waits for it to be quiet.
    const live = { active: runner.activeCount(), working: runner.workingCount?.() ?? runner.activeCount(), quietSec: quietSec() };
    return c.json({ ...updates.state(), live });
  });
  app.post("/api/update", async (c) => {
    if (!updates) return c.json({ error: tr("این نصب آپدیت از داخل برنامه ندارد") }, 404);
    const body = await readJson(c);
    const out = updates.request(typeof body.commit === "string" ? body.commit : null);
    return c.json(out, out.error ? 409 : 200);
  });
  if (extraRoutes) extraRoutes(app);

  // Every open page reloads the list (and the archive) on the same «chats» event: one build — a few
  // hundred ms of synchronous SQL and mapping on an install with ~800 chats — serves them all until
  // the next change, and at most LIST_REUSE_MS for anything that changes without an event.
  const listReuse = new Map();
  store.bus?.on?.("chats", () => listReuse.clear());
  const reusedList = (key, build) => {
    const hit = listReuse.get(key);
    if (hit && Date.now() - hit.at < LIST_REUSE_MS) return hit.value;
    const value = build();
    listReuse.set(key, { at: Date.now(), value });
    return value;
  };
  app.get("/api/chats", (c) => {
    const authUser = c.get?.("authUser") || null;
    const archived = c.req.query("archived") === "1";
    const personId = !authUser ? (c.req.query("person") || null) : null;
    const cacheKey = `${authUser ? `u:${authUser.id}` : "owner"}|${archived ? 1 : 0}|${personId || ""}`;
    const value = reusedList(cacheKey, () => {
      const childrenByParent = childChatsByParent(store);
      const reads = listReads(store);
      const withChildren = (chat) => publicChat(reads, chat, childrenByParent.get(chat.id));
      if (personId) return { chats: store.listChatsForPerson(personId, { archived }).map(withChildren) };
      const userId = authUser?.id || null;
      // Chats others shared with this user (team.mjs) follow their own, marked with the access given.
      const shared = userId && !archived ? team.sharedWith(userId).map((chat) => ({ ...withChildren(chat), shared: { access: chat.share_access, by: chat.shared_by } })) : [];
      return { chats: [...store.listChatsBySource({ archived, userId }).map(withChildren), ...shared], ...(archived ? {} : { archiveStamp: store.archiveStamp?.({ userId }) ?? null }), sideChat: sideChat(), privateShare: authUser ? false : Boolean(privateShare()), nextStepReturns: nextStepReturns() === true, enterKey: enterKey() === "shiftEnter" ? "shiftEnter" : "enter" };
    });
    return c.json(value);
  });

  // Words inside messages (CHAT_SEARCH_MESSAGES=on, an explicit choice in Settings or the sidebar's
  // offer). Off: { on: false, ready } — ready says an index is already built here, so the sidebar
  // offers the switch instead of staying silent. Each hit carries the chat's title and the message to
  // open (chat-search.mjs chatHits, on the search worker; a question overtaken by a newer one answers 409).
  const newestHits = newestOnly(chatHits);
  app.get("/api/chats/search", async (c) => {
    if (!searchMessages()) return c.json({ ids: [], hits: [], on: false, ready: Boolean(store.searchReady?.()) });
    const authUser = c.get?.("authUser") || null;
    const userId = authUser?.id || null;
    const hits = store.searchReady() ? await newestHits(`list:${userId}`, String(c.req.query("q") || "").slice(0, 200), { userId }) : [];
    if (!hits) return c.json({ error: "a newer search took its place" }, 409);
    return c.json({ ids: hits.map((h) => h.id), hits, on: true });
  });

  // The in-chat search (Ctrl+F in a chat): every message of this chat that holds the words, newest
  // first, each with its snippet and the timeline message to open (older pages are fetched for it).
  app.get("/api/chats/:id/search", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    if (!searchMessages()) return c.json({ hits: [], on: false });
    const hits = store.searchReady() ? await newestHits(`chat:${c.get?.("authUser")?.id || ""}:${chat.id}`, String(c.req.query("q") || "").slice(0, 200), { chatId: chat.id, userId: chat.user_id ?? null, limit: 200, snippets: 200 }) : [];
    if (!hits) return c.json({ error: "a newer search took its place" }, 409);
    return c.json({ hits: hits.map(({ event, message, snippet, loose }) => ({ event, message, snippet, ...(loose ? { loose } : {}) })), on: true });
  });

  // «جستجوی توصیفی»: a cheap model picks the chat the person describes out of a digest of the newest
  // ones (describe-search.mjs). Not behind CHAT_SEARCH_MESSAGES: it reads no index.
  app.post("/api/chats/describe-search", async (c) => {
    if (!describeSearch) return c.json({ hits: [], on: false });
    const authUser = c.get?.("authUser") || null;
    const body = await readJson(c);
    const description = String(body?.q || "").trim().slice(0, 300);
    if ([...description].length < 3) return c.json({ error: "describe the chat in a few words" }, 400);
    const allRows = store
      .listChatsBySource({ archived: body?.archived === true, userId: authUser?.id || null })
      .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
    const ftsHits = store.searchReady?.()
      ? await Promise.resolve(chatHits(description, { userId: authUser?.id || null, limit: 24, snippets: 12 })).catch(() => [])
      : [];
    const byId = new Map(allRows.map((r) => [r.id, r]));
    const rows = allRows.slice(0, DIGEST_CHATS);
    const inRows = new Set(rows.map((r) => r.id));
    for (const h of ftsHits) {
      const found = byId.get(h.id);
      if (found && !inRows.has(found.id)) {
        inRows.add(found.id);
        rows.push(found);
      }
    }
    // Title, first message, latest messages and the end of the latest answer: one query (chatDigests).
    const digests = store.chatDigests(rows.map((r) => r.id));
    const chats = rows.map((r) => ({ id: r.id, title: r.title, updated_at: r.updated_at, ...(digests.get(r.id) || { first: "" }) }));
    const titles = new Map(rows.map((r) => [r.id, r.title]));
    // `why`: the model's reason for the row (chat-list.js keeps it even when the title also matches).
    const shape = (list) => list.map((h) => ({ id: h.id, title: titles.get(h.id) || null, why: h.reason, snippet: h.reason }));
    try {
      const answer = await describeSearch(buildPrompt(description, chats));
      const picks = parseAnswer(answer, chats);
      return c.json({ hits: shape(picks), on: true });
    } catch (error) {
      // No engine answered: combine FTS message matches + chats sharing the most words, so the button still gives accurate hits.
      const why = String(error?.message || error).slice(0, 200);
      console.error(`[describe-search] ${why}`);
      const merged = [];
      const seen = new Set();
      for (const h of ftsHits) {
        if (!byId.has(h.id) || seen.has(h.id)) continue;
        seen.add(h.id);
        const cleanSnip = String(h.snippet || "").replace(/[\u0002\u0003]/g, "").trim();
        merged.push({ id: h.id, reason: cleanSnip || tr("تطابق در متن پیام‌ها") });
        if (merged.length >= MAX_PICKS) break;
      }
      for (const w of wordFallback(description, chats)) {
        if (merged.length >= MAX_PICKS) break;
        if (seen.has(w.id)) continue;
        seen.add(w.id);
        merged.push(w);
      }
      return c.json({ hits: shape(merged), on: true, degraded: why });
    }
  });

  // Everything waiting for the owner, from every chain, for the main page (inbox.mjs).
  app.get("/api/inbox", (c) => c.json(buildInbox({ store, asks, isActive: (chatId) => runner.isActive(chatId), nameOf: engineName, canSwitch: (chatId) => Boolean(runner.fallbackOf?.(chatId)) })));
  // The board's limit line: «use another model now» moves every chat waiting for a reset that has
  // another usable engine onto it and starts them (runner.useFallbackNow); the rest keep waiting.
  app.post("/api/inbox/limit/switch", async (c) => {
    const moved = (await runner.useFallbackNow?.()) || [];
    return c.json({ ok: true, moved: moved.length });
  });

  // A chore the assistant left him: done or let go, it leaves the board either way. Access he granted wakes
  // the conversation that asked, so the agent carries on with the work itself.
  app.post("/api/inbox/chores/:id", async (c) => {
    const { action } = await readJson(c);
    if (action !== "done" && action !== "dismiss") return c.json({ error: "action must be done or dismiss" }, 400);
    const task = removeOwnerTask(store, c.req.param("id"));
    if (!task) return c.json({ error: "not found" }, 404);
    if (action === "done" && task.access && task.chatId && store.getChat(task.chatId)) {
      // An archived chat would have its new run cancelled by the worktree release (index.mjs).
      if (store.getChat(task.chatId).archived) store.updateChat(task.chatId, { archived: false });
      const mother = motherInfo(store, task.chatId);
      // A thread asked: the root steers that thread (a send to the child itself would not report back).
      let thread = task.askedIn ? store.getChat(task.askedIn) : null;
      while (thread?.parent_chat_id && thread.parent_chat_id !== task.chatId) thread = store.getChat(thread.parent_chat_id);
      const asker = thread?.parent_chat_id === task.chatId ? ` رشتهٔ «${thread.title || thread.id}» (id ${thread.id}) خواسته بود: با subtasks steer همان را ادامه بده.` : " کار را خودت ادامه بده."; // i18n-ignore: message for the model
      const line = `دسترسی را دادم: «${task.access}».${asker}`; // i18n-ignore: message for the model
      const text = mother ? coverageOwnerNote(mother.name, line) : line;
      await runner.send(task.chatId, { text, from: { kind: "owner_web" }, intent: runner.isActive(task.chatId) ? "queue" : "send" }).catch((error) => console.error(`[inbox] wake ${task.chatId}: ${error.message}`));
    }
    return c.json({ ok: true });
  });

  // The owner's chat groups, in their order. A group holds chats only through chats.group_id.
  const groupName = (value) => (typeof value === "string" ? value.trim().slice(0, 60) : "");
  // looseAt: where «بدون گروه» sits among them (null = last), set by drag and drop like the groups.
  app.get("/api/groups", (c) => {
    const userId = c.get?.("authUser")?.id || null;
    return c.json({ groups: store.listGroups({ userId }), looseAt: store.looseGroupAt({ userId }) });
  });
  app.put("/api/groups/order", async (c) => {
    const userId = c.get?.("authUser")?.id || null;
    if (!store.orderGroups((await readJson(c)).order, { userId })) return c.json({ error: "order must list every group id once, plus \"none\" at most once" }, 400);
    return c.json({ groups: store.listGroups({ userId }), looseAt: store.looseGroupAt({ userId }) });
  });
  app.post("/api/groups", async (c) => {
    const userId = c.get?.("authUser")?.id || null;
    const name = groupName((await readJson(c)).name);
    if (!name) return c.json({ error: "name required" }, 400);
    return c.json({ group: store.createGroup(name, { userId }) }, 201);
  });
  app.patch("/api/groups/:id", async (c) => {
    const userId = c.get?.("authUser")?.id || null;
    if (!store.getGroup(c.req.param("id"), { userId })) return c.json({ error: "not found" }, 404);
    const name = groupName((await readJson(c)).name);
    if (!name) return c.json({ error: "name required" }, 400);
    return c.json({ group: store.renameGroup(c.req.param("id"), name, { userId }) });
  });
  app.delete("/api/groups/:id", (c) => {
    const userId = c.get?.("authUser")?.id || null;
    if (!store.deleteGroup(c.req.param("id"), { userId })) return c.json({ error: "not found" }, 404);
    return c.json({ ok: true });
  });

  // A member runs only on the engines the owner allowed them (member-space.mjs); empty = every engine.
  // A chat model is "<account>:<model>" (or a bare account); the owner may name either in the list.
  const engineAllowed = (value, userId = null) => {
    if (!userId || !value) return true;
    const allowed = memberEngines(store.getAppUser?.(userId));
    if (!allowed.length) return true;
    const at = String(value).indexOf(":");
    const split = splitModel(value) || (at > 0 ? { provider: value.slice(0, at), model: value.slice(at + 1) } : null);
    const provider = split?.provider || value;
    return allowed.includes(provider) || (split ? allowed.includes(`${split.provider}:${split.model}`) : false);
  };
  // A member works only in the repos the owner gave them (member-space.mjs); the owner in any.
  const repoAllowed = (repo, userId = null) => isValidRepo(repo) && (!userId || memberRepos(store.getAppUser?.(userId)).includes(repo));
  const unknownModel = (model) => tr("مدلی به نام «{model}» در هیچ موتوری نیست", { model: String(model).slice(0, 80) });
  // An engine's model list is read when first asked for: a bare name not found yet gets one read
  // before it is refused.
  const readModelsFor = async (model) => {
    if (typeof model !== "string" || !model || store.chatModel(model)) return;
    let timer;
    await Promise.race([
      Promise.resolve(models()).catch(() => {}),
      new Promise((resolve) => { timer = setTimeout(resolve, 8_000); }),
    ]);
    clearTimeout(timer);
  };
  // A new chat's settings as the composer sent them: { error } or what createChatWith takes.
  // Shared by POST /api/chats and a note («بعداً») that starts a new chat.
  const newChatSettings = (body, { userId = null } = {}) => {
    const agent = typeof body.agent === "string" && knownAgent(body.agent) ? body.agent : DEFAULT_AGENT;
    const profile = store.getAgentProfile?.(agent);
    // sim: a dry-run chat (sim.mjs) — optionally as a colleague's thread (caller team, unlinked).
    const sim = !userId && body.sim === true;
    // The repo is fixed before the first run makes the chat's worktree. No repo field = the default
    // repo for an owner chat; "" = none.
    const fallback = !sim ? defaultRepo() : null;
    const repo = typeof body.repo === "string" ? body.repo : userId ? (fallback && repoAllowed(fallback, userId) ? fallback : null) : fallback;
    if (repo && !repoAllowed(repo, userId)) return { error: "unknown repo" };
    // «+» on a group's heading: the new chat starts in that group.
    let groupId = typeof body.groupId === "string" && body.groupId ? body.groupId : null;
    if (groupId && !store.getGroup(groupId, { userId })) return { error: "unknown group" };
    const folder = typeof body.folder === "string" ? body.folder.trim().slice(0, 40) : "";
    if (!groupId && folder && typeof body.module === "string" && /^[a-z][a-z0-9-]{1,31}$/.test(body.module)) {
      groupId = (store.listGroups({ userId }).find((g) => g.name === folder) || store.createGroup(folder, { userId })).id;
    }
    // A bare model («opus») is written with its account; one no account serves is refused, not dropped.
    const named = typeof body.model === "string" && body.model ? body.model : null;
    const asked = named ? store.chatModel(named, profile?.provider) : null;
    if (named && !asked) return { error: unknownModel(named) };
    // A stronger model or a higher effort starts a chat only when the owner confirmed it by hand
    // (model-policy.mjs); otherwise the chat opens on the default, Sonnet at «medium».
    if (asked && !engineAllowed(asked, userId)) return { error: tr("این موتور برای شما باز نیست") };
    const heavyOk = body.confirm === true;
    const picked = asked && (heavyOk || !isHeavyModel(asked)) ? asked : isHeavyModel(profile?.model) ? null : profile?.model || null;
    // A chat never opens pinned on a model no account can serve right now (every account that runs it is
    // at its plan limit, refused or signed out; owner 2026-12-12: «نباید چت تازه‌ای بتونه با مدلی که در
    // دسترس نیست شروع بشه»): it opens unpinned and the automatic route picks a working engine.
    const unavailable = Boolean(picked) && modelUnavailable(picked);
    const model = unavailable ? null : picked;
    const effort = effortOf(body.effort);
    return {
      heavyOk: { model: Boolean(asked) && heavyOk && isHeavyModel(asked), effort: heavyOk && isHeavyEffort(effort) },
      fields: {
        model,
        // Default «خودکار» (owner 2026-10-21): «بدون پرسیدن» now really has no limits, so it is a choice.
        mode: CHAT_MODES.has(body.mode) ? body.mode : "auto",
        agent,
        provider: normalizeProvider((unavailable ? null : splitModel(asked)?.provider) || profile?.provider),
        sim,
        caller: userId ? userCaller(userId) : sim && body.caller === COVERAGE_CALLER ? COVERAGE_CALLER : "owner",
        ...(userId ? { userId } : {}),
      },
      effort: heavyOk || !isHeavyEffort(effort) ? effort : null,
      repo: repo || null,
      groupId,
      // A module's page opened this chat (modules/<id>): it is the module's until the module is off.
      module: typeof body.module === "string" && /^[a-z][a-z0-9-]{1,31}$/.test(body.module) ? body.module : null,
      // What the chat is about elsewhere (a module's task, …): chat_refs.
      refs: Array.isArray(body.refs) ? body.refs : [],
    };
  };
  const createChatWith = (settings, title) => {
    const chat = store.createChat({ title, ...settings.fields });
    if (settings.effort) store.updateChat(chat.id, { effort: settings.effort });
    if (settings.heavyOk?.model || settings.heavyOk?.effort) store.setKv(heavyKey(chat.id), settings.heavyOk);
    if (settings.repo) store.updateChat(chat.id, { repo: settings.repo });
    if (settings.groupId) store.updateChat(chat.id, { groupId: settings.groupId });
    if (settings.module) store.updateChat(chat.id, { module: settings.module });
    if (settings.refs?.length) store.addChatRefs(chat.id, settings.refs);
    return store.getChat(chat.id);
  };

  registerUploadRoutes(app, uploads, readJson);

  app.post("/api/chats", async (c) => {
    const authUser = c.get?.("authUser") || null;
    const body = await readJson(c);
    const input = parseMessage(body, uploads);
    if (input.error) return c.json({ error: input.error }, 400);
    await readModelsFor(body.model);
    const settings = newChatSettings(body, { userId: authUser?.id || null });
    if (settings.error) return c.json({ error: settings.error }, 400);
    // Over a cap: refused before an empty chat is made (the send below checks it again, team.mjs).
    if (authUser) team.admitUser(authUser.id, { isActive: (id) => Boolean(runner.isActive?.(id)) });
    const chat = createChatWith(settings, typeof body.title === "string" && body.title ? body.title : titleFrom(input.text));
    const sent = await runner.send(chat.id, { ...input, clientId: clientIdOf(body), ownerText: !authUser, typed: true, note: tagged(input.text, chat) });
    notePdfs(store, chat.id, input.files);
    return c.json({ chat: publicChat(store, store.getChat(chat.id)), ...sent }, 201);
  });

  // The owner's text in a colleague's thread goes framed as the owner's note to that colleague —
  // only true when the chat is linked (or a mother chat, linked or not yet); an unlinked team chat (a
  // simulation) takes the text as-is.
  const ownerFramed = (chat, input) =>
    chat.caller === COVERAGE_CALLER && input.text && (motherInfo(store, chat.id) || store.linksForChat(chat.id).length)
      ? { ...input, text: coverageOwnerNote(store.getPerson?.(chat.person_id)?.display_name, input.text) }
      : input;

  // --- Notes («بعداً»): the owner writes a message now and sends it later — by hand,
  // or at a time chosen relative to now. Into an existing chat (queued behind its run if one is
  // active) or as the first message of a new chat with the composer's settings.
  const NOTE_OPTION_KEYS = ["repo", "model", "agent", "mode", "effort", "groupId"];
  const noteOptions = (raw) => {
    if (!raw || typeof raw !== "object") return {};
    const picked = {};
    for (const key of NOTE_OPTION_KEYS) if (typeof raw[key] === "string") picked[key] = raw[key].slice(0, 200);
    return picked;
  };
  // undefined = not given; null = no time; else the normalized ISO time, or { error }.
  const parseRunAt = (value) => {
    if (value === undefined) return undefined;
    if (value === null || value === "") return null;
    const at = typeof value === "string" || typeof value === "number" ? new Date(value) : null;
    if (!at || Number.isNaN(at.getTime())) return { error: "invalid runAt" };
    if (at.getTime() < Date.now() - 60_000) return { error: "runAt is in the past" };
    return at.toISOString();
  };
  const publicNote = (row) =>
    row && {
      id: row.id,
      text: row.text,
      chatId: row.chat_id || null,
      chatTitle: row.chat_title || null,
      runAt: row.run_at || null,
      status: row.status,
      reminder: isReminder(row),
      error: row.error || null,
      startedChatId: row.started_chat_id || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };

  /** Runs one note (claimed first, so it runs once). Returns { note, chat } or { error, status, note? }. */
  const runNote = async (id, { scheduled = false, userId = undefined } = {}) => {
    const row = store.getNote(id, { userId });
    if (!row) return { error: "not found", status: 404 };
    const ownerUserId = row.user_id || null;
    if (!store.claimNote(row.id)) return { error: `already ${row.status}`, status: 409 };
    let created = null;
    const tell = (note, outcome) =>
      scheduled && !ownerUserId && note && !reminderMessage(row) ? Promise.resolve().then(() => onNoteRun?.(note, outcome)).catch((failure) => console.error(`[notes] onNoteRun: ${failure.message}`)) : null;
    const fail = async (error, status = 400) => {
      // A new chat made for this attempt goes with it: a retry makes its own, never a second one.
      if (created) store.deleteChat(created.id);
      const note = publicNote(store.finishNote(row.id, { error }));
      await tell(note, { error });
      return { error, status, note };
    };
    try {
      let chat;
      if (row.chat_id) {
        chat = store.getChat(row.chat_id);
        if (!chat || (ownerUserId && chat.user_id !== ownerUserId)) return await fail(tr("چتِ مقصد دیگر وجود ندارد"), 404);
        const reminder = reminderMessage(row);
        if (reminder) await runner.send(chat.id, { text: reminder, images: [], intent: "queue", from: { kind: "reminder" } });
        else await runner.send(chat.id, { ...ownerFramed(chat, { text: row.text, images: [] }), intent: "queue", ownerText: !ownerUserId, typed: true });
      } else {
        const settings = newChatSettings(row.options ? JSON.parse(row.options) : {}, { userId: ownerUserId });
        if (settings.error) return await fail(settings.error);
        chat = created = createChatWith(settings, titleFrom(row.text));
        await runner.send(chat.id, { text: row.text, images: [], ownerText: !ownerUserId, typed: true });
      }
      const note = publicNote(store.finishNote(row.id, { startedChatId: chat.id }));
      const fresh = store.getChat(chat.id);
      await tell(note, { chat: fresh });
      return { note, chat: publicChat(store, fresh) };
    } catch (error) {
      return await fail(error instanceof BusyError ? tr("چت مشغول بود؛ دوباره اجرا کنید") : String(error?.message || error), 409);
    }
  };

  app.notes = {
    run: runNote,
    /** Runs every open note whose time has come; returns the ids it ran (or tried to). The server ticks this. */
    async runDue(nowMs = Date.now()) {
      const ran = [];
      for (const id of store.dueNotes(new Date(nowMs).toISOString())) {
        const result = await runNote(id, { scheduled: true });
        if (result.error && !result.note) continue; // deleted, or a click got there first
        ran.push(id);
      }
      return ran;
    },
  };

  app.get("/api/notes", (c) => {
    const userId = c.get?.("authUser")?.id || null;
    return c.json({ notes: store.listNotes({ userId }).map(publicNote) });
  });

  app.post("/api/notes", async (c) => {
    const authUser = c.get?.("authUser") || null;
    const userId = authUser?.id || null;
    const body = await readJson(c);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) return c.json({ error: "text required" }, 400);
    if (text.length > MAX_TEXT) return c.json({ error: "text too long" }, 400);
    const chatId = typeof body.chatId === "string" && body.chatId ? body.chatId : null;
    if (chatId && (authUser ? !canUserAccessChat(store, authUser, chatId) : !store.getChat(chatId))) return c.json({ error: "chat not found" }, 404);
    const runAt = parseRunAt(body.runAt);
    if (runAt?.error) return c.json({ error: runAt.error }, 400);
    let options = null;
    if (!chatId) {
      options = noteOptions(body.options);
      await readModelsFor(options.model);
      const settings = newChatSettings(options, { userId });
      if (settings.error) return c.json({ error: settings.error }, 400);
    }
    return c.json({ note: publicNote(store.createNote({ text, chatId, options, runAt: runAt ?? null, userId })) }, 201);
  });

  app.patch("/api/notes/:id", async (c) => {
    const userId = c.get?.("authUser")?.id || null;
    const row = store.getNote(c.req.param("id"), { userId });
    if (!row) return c.json({ error: "not found" }, 404);
    const body = await readJson(c);
    const patch = {};
    if (body.text !== undefined) {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return c.json({ error: "text required" }, 400);
      if (text.length > MAX_TEXT) return c.json({ error: "text too long" }, 400);
      patch.text = text;
    }
    const runAt = parseRunAt(body.runAt);
    if (runAt?.error) return c.json({ error: runAt.error }, 400);
    if (runAt !== undefined) patch.runAt = runAt;
    const updated = store.updateNote(row.id, patch);
    if (!updated) return c.json({ error: `already ${row.status}` }, 409);
    return c.json({ note: publicNote(updated) });
  });

  app.delete("/api/notes/:id", (c) => {
    const userId = c.get?.("authUser")?.id || null;
    const row = store.getNote(c.req.param("id"), { userId });
    if (!row || !store.deleteNote(row.id)) return c.json({ error: "not found" }, 404);
    return c.json({ ok: true });
  });

  app.post("/api/notes/:id/run", async (c) => {
    const userId = c.get?.("authUser")?.id || null;
    const result = await runNote(c.req.param("id"), { userId });
    if (result.error) return c.json({ error: result.error, ...(result.note ? { note: result.note } : {}) }, result.status);
    return c.json(result, 201);
  });

  // «چرا؟» (why.mjs): how one reply came about, from that run's events, the review/guard decisions
  // recorded meanwhile, and the manifest its session started with. Bounded reads only.
  app.get("/api/chats/:id/runs/:runId/why", (c) => {
    const chatId = c.req.param("id");
    const run = store.getRun(c.req.param("runId"));
    if (!run || run.chat_id !== chatId) return c.json({ error: "not found" }, 404);
    const events = store.runEvents(run.id);
    const lastId = events.at(-1)?.id ?? Number.MAX_SAFE_INTEGER;
    const manifestEvent = store.latestManifestEvent(chatId, lastId);
    const manifest = manifestEvent?.data || null;
    const approvals = store.approvalsBetween(chatId, run.started_at, run.ended_at || new Date().toISOString());
    return c.json({ ...explainRun(events, { approvals, manifest }), manifest });
  });

  app.get("/api/blobs/:hash", (c) => {
    const hash = c.req.param("hash");
    if (!/^[0-9a-f]{64}$/.test(hash)) return c.json({ error: "invalid hash" }, 400);
    const text = store.getBlob(hash);
    if (text == null) return c.json({ error: "not found" }, 404);
    return c.text(text);
  });

  // What a chat is about elsewhere (chat_refs), and the chats about each thing of one kind.
  app.get("/api/chats/:id/refs", (c) => (store.getChat(c.req.param("id")) ? c.json({ refs: store.chatRefsOf(c.req.param("id")) }) : c.json({ error: "not found" }, 404)));
  app.post("/api/chats/:id/refs", async (c) => {
    if (!store.getChat(c.req.param("id"))) return c.json({ error: "not found" }, 404);
    const body = await readJson(c);
    return c.json({ added: store.addChatRefs(c.req.param("id"), body?.refs) });
  });
  app.delete("/api/chats/:id/refs", (c) => {
    if (!store.getChat(c.req.param("id"))) return c.json({ error: "not found" }, 404);
    const kind = String(c.req.query("kind") || "");
    const ref = String(c.req.query("ref") || "");
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(kind) || !/^[\w.-]{1,80}$/.test(ref)) return c.json({ error: "kind or ref" }, 400);
    return c.json({ removed: store.removeChatRef(c.req.param("id"), kind, ref) });
  });
  app.get("/api/chat-refs", (c) => {
    const kind = String(c.req.query("kind") || "");
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(kind)) return c.json({ error: "kind" }, 400);
    return c.json({ refs: store.chatsByRefKind(kind) });
  });

  app.get("/api/chats/:id", async (c) => {
    const row = store.getChat(c.req.param("id"));
    if (!row) return c.json({ error: "not found" }, 404);
    // getChat has no run columns; the latest run (runs_chat index) gives a chat opened outside the
    // list — a sub-agent, a thread, an old job run — its runStatus, so its error bar shows.
    const last = store.db.prepare("SELECT status, started_at FROM runs WHERE chat_id = ? ORDER BY started_at DESC LIMIT 1").get(row.id);
    const chat = { ...row, run_status: last?.status ?? null, run_started_at: last?.started_at ?? null };
    // Tokens per model only here, not in the list: summed from the cached fold (the same one the
    // timeline route serves; a warm entry reads only events after it, by events_chat).
    // usage: input + output (Griffin's header); usageBilled: everything billed (the header's
    // full count, flag headerCounts).
    const { messages } = (await timelines.get(chat.id)).timeline;
    const usage = usageByModel(messages);
    const usageBilled = usageByModel(messages, { billed: true });
    return c.json({ chat: { ...publicChat(store, chat, childChatsOf(store, chat.id)), usage, usageBilled }, active: runner.isActive(chat.id) });
  });

  // Context gauge (engine-agnostic): the last run's prompt tokens over the window, and the account the next
  // turn runs on (`provider`: the composer's usage ring follows it).
  // The window is index.mjs windowOf (the owner's number, else what the engine reported or listed for
  // that model), else the model family's window (model-window.mjs), else GRIFFIN_CONTEXT_WINDOW. «خلاصه‌سازی» is the existing /compact command.
  app.get("/api/chats/:id/context", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const messages = (await timelines.get(chat.id)).timeline.messages;
    const lastAt = messages.findLastIndex((m) => m.role === "assistant" && m.usage?.context);
    const last = messages[lastAt];
    // A «/compact» after the last measured turn: that number is the old session's, not the next one's.
    const compacted = messages.findLastIndex((m) => m.role === "user" && COMPACT_COMMAND.test(m.text || "")) > lastAt;
    // The window is the one of the model the next turn runs on: the chat's pinned model (a switch counts at
    // once, owner 2026-12-21: chats moved off DeepSeek kept its 128k), else the model the last turn was
    // routed to. «auto» is no model.
    const real = (id) => (id && id !== "auto" ? id : "");
    const split = accountModel(chat.model);
    const pinned = real(split ? split.model : chat.model);
    const model = pinned || real(last?.model) || "";
    const provider = pinned ? split?.provider || chat.provider : last?.provider || chat.provider;
    // Claude: the SDK's own count (getContextUsage) of the live agent's last turn — the real window of the
    // model (1M too). Only while that is still the model: after a switch its window is the old model's.
    const exact = runner.contextUsage?.(chat.id);
    const sameModel = exact?.model && (!model || String(exact.model).includes(model.replace(/\[1m\]$/, "")));
    if (sameModel && Number(exact.totalTokens) >= 0 && Number(exact.rawMaxTokens || exact.maxTokens) > 0) {
      // The model's own window (1M); the session compacts at CLAUDE_COMPACT_WINDOW inside it. The owner's
      // number or the endpoint's listed one (what its run's env told Claude Code) still comes first.
      const window = Number(contextWindowOf?.(provider, model)) || Number(exact.rawMaxTokens || exact.maxTokens);
      const used = Number(exact.totalTokens);
      // Where this run compacts: Griffin's own trigger (claude.mjs) or Claude Code's, whichever is first.
      const own = Number(exact.isAutoCompactEnabled !== false && exact.autoCompactThreshold) || 0;
      const ats = [Number(compactAtOf?.(provider, window)) || 0, own].filter((n) => n > 0);
      const compactAt = ats.length ? Math.min(...ats) : null;
      const sdk = Array.isArray(exact.categories) && exact.categories.length ? exact.categories : null;
      const categories = contextCategories({ window, used, compactAt, ...(sdk ? { sdk } : { parts: contextPartsOf?.(chat.id) }) });
      return c.json({ available: true, exact: true, used, window, percent: Math.min(100, Math.round((used / window) * 100)), model: exact.model || null, provider: provider || null, categories, compactAt, estimated: !sdk });
    }
    const window = modelContextWindow({ model, configWindow: contextWindowOf?.(provider, model), envWindow: process.env.GRIFFIN_CONTEXT_WINDOW });
    const used = Number(exact?.totalTokens) >= 0 && exact?.model ? Number(exact.totalTokens) : Number(last?.usage?.context) || 0;
    // Every other engine: Griffin's estimate of what it sends (index.mjs contextParts), scaled to the
    // engine-reported total. compactAt null: the engine compacts by itself, at a point it does not say.
    const compactAt = Number(compactAtOf?.(provider, window)) || null;
    const breakdown = { categories: contextCategories({ window, used, parts: contextPartsOf?.(chat.id), compactAt }), compactAt, estimated: true };
    if ((!last && !exact) || compacted) return c.json({ available: false, used: 0, window, percent: 0, model: model || null, provider: provider || null, ...breakdown, ...(compacted ? { compacted: true } : {}) });
    return c.json({ available: true, used, window, percent: Math.min(100, Math.round((used / window) * 100)), model: model || null, provider: provider || null, ...breakdown });
  });

  // The quiet nudges under the composer (usage-advice.mjs): this install's day is far above its usual
  // one, and a chat on a heavy model whose recent turns were light. The usage read is cached a few minutes.
  // Never waited for: the last value stands while a new one is read (usage-read.mjs).
  let spendCache = { at: 0, value: null };
  const spendNow = () => {
    if (Date.now() - spendCache.at > 300_000) {
      spendCache.at = Date.now();
      Promise.resolve().then(() => usageReads.spend()).then((value) => (spendCache.value = value), (error) => console.error(`[usage] spend: ${error.message}`));
    }
    return spendCache.value;
  };
  app.get("/api/chats/:id/advice", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    if ((chat.caller || "owner") !== "owner") return c.json({ spend: null, model: null });
    const concurrent = concurrentAdvice(chat) || null;
    const extra = concurrent ? { concurrent } : {};
    if (runner.isActive(chat.id)) return c.json({ spend: null, model: null, ...extra });
    // A tool call only counts: its input (a whole file, often) is not read.
    const events = store.db
      .prepare("SELECT id, type, run_id AS runId, CASE WHEN type = 'tool.started' THEN '{}' ELSE data END AS data FROM chat_events WHERE chat_id = ? AND type IN ('run.started','tool.started','usage') ORDER BY id DESC LIMIT 600")
      .all(chat.id)
      .map((e) => {
        try {
          return { ...e, data: JSON.parse(e.data) };
        } catch {
          return { ...e, data: {} };
        }
      });
    const model = events.find((e) => e.type === "run.started")?.data?.model || chat.model;
    return c.json({ spend: spendNow(), model: chatAdvice(events, { model }), ...extra });
  });

  // Permanent delete: only an archived owner chat that is not running (owner 2026-10-20: the archive
  // menu had «خروج از بایگانی» but no way to drop a chat for good). Its worktree goes with the startup sweep.
  const dropArchivedChat = (chat, authUser = null) => {
    const owned = authUser ? chat?.user_id === authUser.id : (chat?.caller || "owner") === "owner" && !chat?.user_id;
    if (!chat?.archived || !owned) return "not archived";
    const family = [chat.id, ...store.listSideChats(chat.id).map((side) => side.id), ...store.listChildChatIds(chat.id)];
    if (family.some((id) => runner.isActive(id))) return "busy";
    store.deleteChat(chat.id);
    return null;
  };

  app.delete("/api/chats/:id", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const refused = dropArchivedChat(chat, c.get?.("authUser") || null);
    if (refused === "busy") return c.json({ error: "busy" }, 409);
    if (refused) return c.json({ error: "only an archived chat can be deleted; archive it first" }, 409);
    return c.json({ ok: true });
  });

  // Bulk: the given ids, or (no ids) every archived chat. A chat that is not archived or still running is skipped.
  app.post("/api/chats/delete-archived", async (c) => {
    const authUser = c.get?.("authUser") || null;
    const body = await readJson(c);
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((id) => typeof id === "string")
      : store.listChats({ archived: true, userId: authUser?.id || null }).map((chat) => chat.id);
    const deleted = [];
    const skipped = [];
    for (const id of ids) {
      const chat = store.getChat(id);
      if (!chat) continue;
      (dropArchivedChat(chat, authUser) ? skipped : deleted).push(id);
    }
    return c.json({ deleted, skipped });
  });

  // Browser errors, forwarded to Sentry by index.mjs (apps/web/src/error-report.js).
  // Rate-limit reports and cap the bytes read before parsing.
  let clientErrorWindow = { at: 0, n: 0 };
  app.post("/api/client-error", bodyLimit({ maxSize: 4096 }), async (c) => {
    const now = Date.now();
    if (now - clientErrorWindow.at > 60_000) clientErrorWindow = { at: now, n: 0 };
    if (++clientErrorWindow.n > 30) return c.json({ ok: false }, 429);
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ ok: false }, 400);
    try { onClientError(body); } catch { /* reporting never breaks the page */ }
    return c.json({ ok: true });
  });
  app.patch("/api/chats/:id", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const body = await readJson(c);
    const patch = {};
    if (typeof body.title === "string" && body.title.trim()) {
      patch.title = body.title.trim().slice(0, 120);
      store.setKv?.(`title-manual:${chat.id}`, true);
    }
    if (typeof body.pinned === "boolean") patch.pinned = body.pinned;
    if (typeof body.archived === "boolean") patch.archived = body.archived;
    if (body.groupId === null) patch.groupId = null;
    else if (typeof body.groupId === "string") {
      const userId = c.get?.("authUser")?.id || null;
      if (!store.getGroup(body.groupId, { userId })) return c.json({ error: "unknown group" }, 400);
      patch.groupId = body.groupId;
    }
    if (CHAT_MODES.has(body.mode)) patch.mode = body.mode;
    // The person chose the mode: Griffin stops moving it by itself (settleHeldMode in index.mjs) until he changes it again.
    // Also when the same mode is picked again: that is his yes for a shell closed by someone else's words.
    if (patch.mode) {
      store.setKv(`mode-user:${chat.id}`, true);
      store.deleteKv?.(`mode-auto:${chat.id}`);
      onModeChosen(chat, patch.mode);
    }
    // A colleague's conversation: his «بدون پرسیدن» on the page is the full-access grant, any other
    // mode ends it (colleague-access.mjs).
    let pageGrant = false;
    if (patch.mode && !chat.parent_chat_id && colleagueCaller(chat.caller)) {
      pageGrant = patch.mode === "agent" && chat.mode !== "agent";
      if (patch.mode === "agent") grantFullAccess(store, chat.id, { why: tr("از صفحهٔ چت") });
      else endFullAccess(store, chat.id);
    }
    // A chat's repo changes here only until its worktree exists (the first run makes it); after
    // that it moves with POST /api/chats/:id/folder.
    if ("repo" in body) {
      if (chat.worktree_path) return c.json({ error: "this chat already works in its own worktree; move it with /folder" }, 409);
      if (body.repo && !repoAllowed(body.repo, c.get?.("authUser")?.id || null)) return c.json({ error: "unknown repo" }, 400);
      patch.repo = body.repo || null;
    }
    // From here the model is «account:model»; a bare one no account serves is refused.
    if (typeof body.model === "string" && body.model) {
      await readModelsFor(body.model);
      const written = store.chatModel(body.model, chat.provider);
      if (!written) return c.json({ error: unknownModel(body.model) }, 400);
      body.model = written;
    }
    // A stronger model or a higher effort is a second, explicit confirmation (model-policy.mjs).
    if (body.confirm !== true && modelHoldOn(genv("MODEL_HOLD", "off"))) {
      const need = needsConfirm({ model: typeof body.model === "string" ? body.model : null, effort: "effort" in body ? effortOf(body.effort) : null });
      if (need.length) return c.json({ error: "confirm_required", needs: need }, 409);
    }
    if (typeof body.model === "string" && body.model && !engineAllowed(body.model, c.get?.("authUser")?.id || null)) return c.json({ error: tr("این موتور برای شما باز نیست") }, 403);
    if (typeof body.model === "string") {
      patch.model = body.model || null;
      // A model from another provider ("claude:haiku") moves the chat there; the session handle
      // is provider-specific, so updateChat drops it when the provider changes.
      const profile = store.getAgentProfile?.(chat.agent || DEFAULT_AGENT);
      const next = normalizeProvider(splitModel(patch.model)?.provider || profile?.provider || chat.provider);
      if (next !== chat.provider) {
        if (runner.isActive(chat.id)) return c.json({ error: "busy" }, 409);
        patch.provider = next;
      }
    }
    if ("effort" in body) patch.effort = effortOf(body.effort);
    if (typeof body.model === "string" || "effort" in body) {
      const ok = { ...(store.getKv(heavyKey(chat.id)) || {}) };
      if (typeof body.model === "string") ok.model = isHeavyModel(body.model);
      if ("effort" in body) ok.effort = isHeavyEffort(patch.effort);
      if (ok.model || ok.effort) store.setKv(heavyKey(chat.id), ok);
      else store.deleteKv(heavyKey(chat.id));
    }
    if ("runsOn" in body) return c.json({ error: "Use the chat mode to select access" }, 400);
    // Fast mode (Claude, Opus only, billed from extra usage): the chat's switch, from its next run.
    if (typeof body.fast === "boolean" && ownerTyped(store, chat)) {
      setFastWanted(store, chat.id, body.fast);
      store.bus.emit("chats", { type: "live", chatId: chat.id });
    }
    // Tying a chat to one of the owner's people is his (audit IDOR: a member could point their chat at any person).
    if (!c.get?.("authUser") && typeof body.personId === "string" && body.personId.trim()) patch.personId = body.personId.trim();
    if (typeof body.agent === "string" && knownAgent(body.agent) && body.agent !== chat.agent) {
      if (runner.isActive(chat.id)) return c.json({ error: "busy" }, 409);
      patch.agent = body.agent;
      const profile = store.getAgentProfile?.(body.agent);
      if (profile) {
        patch.provider = normalizeProvider(profile.provider);
        if (!("model" in patch)) patch.model = profile.model || null;
      }
    }
    // Provider lives on the agent profile — ignore chat-level provider patches from old clients.
    if (typeof body.provider === "string" && PROVIDERS.includes(body.provider)) {
      /* no-op: use PATCH /api/agents/:id */
    }
    const updated = store.updateChat(chat.id, patch);
    if ("model" in patch && patch.model !== chat.model) onModelChanged(updated);
    if (pageGrant) {
      const name = motherInfo(store, chat.id)?.name;
      await Promise.resolve(runner.send(chat.id, { text: name ? coverageOwnerNote(name, pageGrantNote()) : pageGrantNote(), from: { kind: "owner_web" }, intent: "queue" })).catch((error) => console.error(`[chats] page grant ${chat.id}: ${error.message}`));
    }
    return c.json({ chat: publicChat(store, updated) });
  });

  // Moving an open chat to another repo («تغییر پوشه» after a confirmation that says
  // what stays behind). GET ?repo= says what a move would leave behind; POST { repo } moves. The old
  // tree is set aside untouched, never deleted. Owner chats with a repo of their own only.
  const folderRequest = (c, repo) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return { response: c.json({ error: "not found" }, 404) };
    if (!folderSwitch) return { response: c.json({ error: "not available" }, 501) };
    const authUser = c.get?.("authUser") || null;
    const ownedChat = authUser ? chat.user_id === authUser.id : (chat.caller || "owner") === "owner";
    if (chat.side_of || chat.parent_chat_id || !ownedChat || !chat.repo) {
      return { response: c.json({ error: "this chat has no folder of its own" }, 400) };
    }
    const target = typeof repo === "string" ? repo.trim() : "";
    if (!target || !repoAllowed(target, authUser?.id || null)) return { response: c.json({ error: "unknown repo" }, 400) };
    if (target === chat.repo) return { response: c.json({ error: "already on this repo" }, 400) };
    return { chat, target };
  };
  app.get("/api/chats/:id/folder", async (c) => {
    const { response, chat, target } = folderRequest(c, c.req.query("repo"));
    return response || c.json(await folderSwitch.preview(chat, target));
  });
  app.post("/api/chats/:id/folder", async (c) => {
    const { response, chat, target } = folderRequest(c, (await readJson(c)).repo);
    if (response) return response;
    const outcome = await folderSwitch.apply(chat, target);
    if (outcome.error === "busy") return c.json({ error: "busy" }, 409);
    if (outcome.error) return c.json({ error: outcome.error }, 500);
    return c.json({ chat: publicChat(store, store.getChat(chat.id)), parked: outcome.parked });
  });

  app.post("/api/chats/:id/messages", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const body = await readJson(c);
    const input = parseMessage(body, uploads);
    if (input.error) return c.json({ error: input.error }, 400);
    const intent = ["send", "queue", "steer", "force"].includes(body.intent) ? body.intent : "send";
    // The page's id for this message: a resend (its answer was lost to a restart or a 502) is
    // answered without storing the message again; a copy still in flight shares its answer.
    const clientId = clientIdOf(body);
    const key = clientId && `${chat.id}:${clientId}`;
    if (clientId && store.userEventIdByClientId?.(chat.id, clientId)) return c.json({ delivered: "duplicate" });
    if (key && sendingByClientId.has(key)) {
      const first = await sendingByClientId.get(key).catch(() => null);
      if (!first) return c.json({ error: "retry" }, 503);
      return first.status < 300 ? c.json({ delivered: "duplicate" }) : c.json(first.body, first.status);
    }
    // After the duplicate checks: a resend of a message already charged is not refused by its own bytes.
    // PDFs past the chat's budget are kept (saved, named by path) instead of riding the session.
    if (input.files?.length) input.files = fitPdfBudget(store, chat.id, input.files);
    store.keepJobChat?.(chat.id);
    // A message to an archived chat brings it back: archived, the worktree sweep would stop this
    // run and take its worktree as soon as the run made one.
    if (chat.archived) store.updateChat(chat.id, { archived: false });
    // The owner moved on: the chat no longer continues by itself after the plan limit resets.
    runner.cancelLimitResume?.(chat.id);
    // «/compact» on every engine without its own (griffinCompacts): the next run starts a fresh session
    // seeded with a short text recap (fork.mjs compactedTurns) — tool calls and results drop out.
    // Before (2026-12-22) only the «openai» kind: OpenCode got «/compact» as a plain prompt.
    if (COMPACT_COMMAND.test(input.text || "") && !input.images?.length && !input.files?.length && griffinCompacts(runner.engineOf?.(chat))) {
      if (runner.isActive(chat.id)) return c.json({ error: "busy" }, 409);
      store.setAgentId(chat.id, null);
      addTurn(store, chat.id, input.text.trim(), tr("در حال نوشتن خلاصهٔ گفتگو؛ نوبت بعد از آن خلاصه و چند پیام آخر شروع می‌شود."), { clientId });
      // The summary itself (index.mjs compactChat): written by a model, posted as a note when done.
      onCompact(chat.id);
      return c.json({ delivered: "compacted" }, 202);
    }
    // The run is parked on a question to the owner: a typed message answers it instead of waiting
    // in the queue for the answer the owner believes they just gave. Not a "/" command.
    // With files, the text answers and the files follow as the next message (they cannot ride an
    // answer, and the question would otherwise stay open while they wait behind it).
    const answerText = input.files?.length ? `${input.text}\n\n[${input.files.length} فایل پیوست در پیام بعدی می‌رسد]` : input.text; // i18n-ignore: message for the model
    // An exact approval word settles this chat's own plan card (asks.approvePlanByText), never a
    // plan card elsewhere in the chain; any other text answers the oldest open question as before.
    if (asks?.isWaiting(chat.id) && !input.images?.length && !input.files?.length && asks.approvePlanByText?.(chat.id, input.text)) {
      store.appendEvent(chat.id, runner.runIdOf?.(chat.id) ?? null, "user", { text: input.text, images: 0, intent: "steer", ...(clientId ? { clientId } : {}) });
      return c.json({ delivered: "answer" }, 202);
    }
    if (asks?.isWaiting(chat.id) && !input.images?.length && !/^\s*\/\S/.test(input.text || "") && asks.answer(chat.id, { answer: answerText })) {
      // With the run's id: the thread shows it under the question, not under the final answer.
      store.appendEvent(chat.id, runner.runIdOf?.(chat.id) ?? null, "user", { text: input.text, images: 0, intent: "steer", ...(clientId ? { clientId } : {}) });
      if (input.files?.length) {
        // The answer is in; the files must not be lost silently if they cannot follow it.
        try {
          await runner.send(chat.id, { ...ownerFramed(chat, { text: "فایل‌های پیوستِ پاسخِ قبلی:", images: [] }), files: input.files, intent: "queue", ownerText: !c.get?.("authUser"), typed: true }); // i18n-ignore: message for the model
          notePdfs(store, chat.id, input.files);
        } catch (error) {
          return c.json({ delivered: "answer", filesError: String(error?.message || error) }, 202);
        }
      }
      return c.json({ delivered: "answer" }, 202);
    }
    // The owner's own message starting a fresh run moves this chat on from a colleague's text
    // (related.mjs chat_send last hop); a queued/steered one or a "/" command leaves the mark.
    if (!runner.isActive(chat.id) && !/^\s*\/\S/.test(input.text || "")) store.deleteKv?.(thirdPartyKey(chat.id));
    try {
      const framed = ownerFramed(chat, input);
      const sending = (async () => {
        try {
          const authUser = c.get?.("authUser") || null;
          if (!authUser && chat.caller !== "owner") noteOwnerOrder(store, chat.id, input.text);
          const out = await runner.send(chat.id, { ...framed, intent, clientId, ownerText: !authUser, typed: true, note: tagged(input.text, chat) });
          notePdfs(store, chat.id, input.files);
          return { status: 202, body: out };
        } catch (error) {
          if (error instanceof BusyError) return { status: 409, body: { error: "busy" } };
          throw error;
        }
      })();
      if (key) sendingByClientId.set(key, sending);
      const answer = await sending;
      return c.json(answer.body, answer.status);
    } finally {
      if (key) sendingByClientId.delete(key);
    }
  });

  // «دوباره»: the kept message goes again; with nothing kept, a failed last run is asked to continue.
  app.post("/api/chats/:id/retry", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    try {
      const kept = runner.retry(chat.id);
      if (kept?.status !== "nothing-kept") return c.json(kept, 202);
      const last = store.db.prepare("SELECT status, error FROM runs WHERE chat_id = ? ORDER BY started_at DESC LIMIT 1").get(chat.id);
      if (last?.status !== "error") return c.json(kept, 202);
      runner.cancelLimitResume?.(chat.id);
      const text = `کار قبلی با خطا قطع شد${last.error ? `: «${String(last.error).slice(0, 200)}»` : ""}. از همان‌جا که ماند ادامه بده.`; // i18n-ignore: message for the model
      return c.json({ ...(await runner.send(chat.id, { ...ownerFramed(chat, { text, images: [] }), intent: "send" })), delivered: "continue" }, 202);
    } catch (error) {
      if (error instanceof BusyError) return c.json({ error: "busy" }, 409);
      throw error;
    }
  });

  // «حل شد»: the owner handled this chat's failure — its kept messages and the desk's failed card go,
  // and it stops reading as an error (runStatusOf) until its next run.
  app.post("/api/chats/:id/resolve", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    if (runner.isActive(chat.id)) return c.json({ error: "busy" }, 409);
    runner.cancelLimitResume?.(chat.id);
    for (const keptId of keptIds(store, chat.id)) runner.dropKept?.(chat.id, keptId);
    const waiting = store.getKv("tgwaiting");
    if (Array.isArray(waiting)) {
      const left = waiting.filter((w) => !(w.kind === "failed" && w.chatId === chat.id));
      if (left.length < waiting.length) {
        store.setKv("tgwaiting", left);
        for (const w of waiting) {
          if (left.includes(w) || store.getKv(`tgstate:${w.personId}`)?.state !== "failed") continue;
          store.setKv(`tgstate:${w.personId}`, { state: "no_reply", line: tr("حل شد"), at: new Date().toISOString() });
        }
      }
    }
    store.setKv(`resolved:${chat.id}`, new Date().toISOString());
    store.bus.emit("chats", { type: "updated", chatId: chat.id });
    return c.json({ ok: true });
  });

  // «حذف»: drops one kept message, named by its stable id (chat.kept), without sending it.
  app.delete("/api/chats/:id/kept/:keptId", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    if (!runner.dropKept(chat.id, c.req.param("keptId"))) return c.json({ error: "not kept" }, 404);
    store.bus.emit("chats", { type: "updated", chatId: chat.id });
    return c.json({ ok: true });
  });

  // The older name for the same thing (older clients and scripts): a kept message is an
  // «undelivered» one. Owner chats only; not while a run is open (the list may still change).
  app.delete("/api/chats/:id/undelivered/:msgId", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    if ((chat.caller || "owner") !== "owner") return c.json({ error: "owner only" }, 403);
    const id = c.req.param("msgId");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return c.json({ error: "bad id" }, 400);
    if (runner.isActive?.(chat.id)) return c.json({ error: "busy" }, 409);
    if (!runner.dropKept(chat.id, id)) return c.json({ error: tr("این پیام دیگر در فهرست ارسال‌نشده‌ها نیست؛ صفحه را تازه کنید.") }, 404);
    store.bus.emit("chats", { type: "updated", chatId: chat.id });
    return c.json({ ok: true, pendingUndelivered: keptIds(store, chat.id).length });
  });

  // «حذف»/«ویرایش» on a «در صف» message (its user event id, web QueuePeek): it leaves the queue and
  // never runs; user.queue «removed» takes it off the thread. 404 when it is not waiting; 409
  // «merged» when it waits merged with others in one kept message (its «حذف» drops them together).
  // Config CLAUDE_BACKGROUND_TASKS: the chat's live background tasks, and a stop for each one.
  app.get("/api/chats/:id/tasks", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    // A live task has no output file yet (Claude Code names it when the task ends), so the row opens on
    // what started it: the command / prompt of the tool call that is its tool_use_id, masked.
    const live = runner.backgroundTasks?.(chat.id) || [];
    const tasks = live.length ? withStartingCall(store, chat.id, live) : live;
    return c.json({ tasks, ended: runner.endedTasks?.(chat.id) || [], enabled: genv("CLAUDE_BACKGROUND_TASKS", "on") !== "off" });
  });
  app.post("/api/chats/:id/tasks/:taskId/stop", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    let stopped = false;
    try {
      stopped = await runner.stopTask?.(chat.id, c.req.param("taskId"));
    } catch (error) {
      return c.json({ error: String(error?.message || error) }, 502);
    }
    if (!stopped) return c.json({ error: "no such running task" }, 404);
    return c.json({ ok: true });
  });

  // The end of an ended task's output file (a background shell's log). Only the file Claude Code
  // named for this chat's own task: the path comes from the runner, never from the request.
  app.get("/api/chats/:id/tasks/:taskId/output", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    if ((chat.caller || "owner") !== "owner") return c.json({ error: "owner only" }, 403);
    const file = runner.taskOutputFile?.(chat.id, c.req.param("taskId"));
    if (!file) return c.json({ error: tr("خروجی این کار در دسترس نیست (فقط کارهای تمام‌شدهٔ همین اجرای گریفین).") }, 404);
    c.header("cache-control", "no-store");
    try {
      const handle = await fs.open(file, "r");
      try {
        const { size } = await handle.stat();
        const length = Math.min(size, TASK_OUTPUT_TAIL);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, size - length);
        return c.json({ text: maskText(buffer.toString("utf8")), truncated: size > length, bytes: size });
      } finally {
        await handle.close();
      }
    } catch {
      return c.json({ error: tr("فایل خروجی دیگر خواندنی نیست؛ Claude Code آن را پاک کرده است.") }, 404);
    }
  });

  // MCP servers of a chat's open Claude Code process, and their reconnect / on-off.
  // Settings uses the newest open process: an MCP server's live state exists only inside one.
  app.get("/api/chats/:id/mcp", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    return c.json(await mcpView(chat.id));
  });
  app.post("/api/chats/:id/mcp", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    if ((chat.caller || "owner") !== "owner") return c.json({ error: "owner only" }, 403);
    return mcpAction(c, chat.id);
  });
  app.get("/api/mcp", async (c) => {
    const chatId = runner.latestSessionChat?.() || null;
    if (!chatId) return c.json({ available: false, reason: tr(NO_MCP_SESSION) });
    return c.json({ ...(await mcpView(chatId)), chatId, chatTitle: store.getChat(chatId)?.title || "" });
  });
  app.post("/api/mcp", async (c) => {
    const chatId = runner.latestSessionChat?.() || null;
    if (!chatId) return c.json({ error: tr(NO_MCP_SESSION) }, 409);
    return mcpAction(c, chatId);
  });
  async function mcpView(chatId) {
    try {
      const servers = await runner.mcpStatus?.(chatId);
      if (!Array.isArray(servers)) return { available: false, reason: tr(NO_MCP_SESSION) };
      return { available: true, servers: servers.map(publicMcpServer) };
    } catch (error) {
      return { available: false, reason: maskText(String(error?.message || error)) };
    }
  }
  async function mcpAction(c, chatId) {
    const body = await readJson(c);
    if (!["reconnect", "toggle"].includes(body.action) || typeof body.name !== "string" || !body.name) return c.json({ error: tr("action باید reconnect یا toggle باشد و name نام سرور MCP.") }, 400);
    if (body.action === "toggle" && typeof body.enabled !== "boolean") return c.json({ error: tr("enabled باید true یا false باشد.") }, 400);
    try {
      const done = await runner.mcpControl?.(chatId, body.action, body.name, body.enabled);
      if (!done) return c.json({ error: tr(NO_MCP_SESSION) }, 409);
      return c.json(await mcpView(chatId));
    } catch (error) {
      return c.json({ error: maskText(String(error?.message || error)) }, 409);
    }
  }

  app.delete("/api/chats/:id/queue/:eventId", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    let removed;
    try {
      removed = runner.unqueue(chat.id, c.req.param("eventId"), (message) => unnotePdfs(store, chat.id, message?.files));
    } catch (error) {
      if (error?.code === "merged") return c.json({ error: "merged" }, 409);
      throw error;
    }
    if (!removed) return c.json({ error: "not queued" }, 404);
    store.bus.emit("chats", { type: "updated", chatId: chat.id });
    return c.json({ ok: true });
  });

  // Side chats: an aside next to an owner's chat. It starts with that chat's
  // conversation as context (index.mjs seedMessages) and never writes into it.
  app.get("/api/chats/:id/sides", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    return c.json({ chats: store.listSideChats(chat.id).map((side) => publicChat(store, side)) });
  });

  app.post("/api/chats/:id/side", async (c) => {
    const parent = store.getChat(c.req.param("id"));
    if (!parent) return c.json({ error: "not found" }, 404);
    if (!sideChat()) return c.json({ error: "side chat is off (SIDE_CHAT)" }, 404);
    if (parent.side_of) return c.json({ error: "a side chat cannot have a side chat" }, 400);
    const body = await readJson(c);
    const input = parseMessage(body, uploads);
    if (input.error) return c.json({ error: input.error }, 400);
    // Titled by the question, not by the quote it may start with.
    const asked = input.text.split("\n").filter((line) => !line.startsWith(">")).join("\n").trim();
    const chat = store.createChat({
      title: titleFrom(asked || input.text),
      model: parent.model || null,
      mode: parent.mode || "auto",
      agent: parent.agent || DEFAULT_AGENT,
      provider: normalizeProvider(parent.provider),
      caller: parent.caller || "owner",
      userId: parent.user_id || null,
      sideOf: parent.id,
    });
    if (parent.effort) store.updateChat(chat.id, { effort: parent.effort });
    const parentOk = store.getKv(heavyKey(parent.id));
    if (parentOk) store.setKv(heavyKey(chat.id), parentOk);
    // Changes files unless the owner turned «اجازهٔ تغییر فایل» off for this side chat (literal false).
    setSideAllowEdits(store, chat.id, body?.allowEdits !== false);
    const sent = await runner.send(chat.id, { ...input, ownerText: !c.get?.("authUser"), typed: true, note: tagged(input.text, chat) });
    notePdfs(store, chat.id, input.files);
    return c.json({ chat: publicChat(store, store.getChat(chat.id)), ...sent }, 201);
  });

  // Chats an agent suggested with chat_suggest. Nothing runs until the owner starts one.
  app.get("/api/suggestions", (c) => {
    const status = c.req.query("status") || null;
    if (status && !["open", "started", "dismissed"].includes(status)) return c.json({ error: "invalid status" }, 400);
    return c.json({ suggestions: store.listSuggestions({ status }).map(publicSuggestion) });
  });
  app.get("/api/suggestions/:id", (c) => {
    const row = store.getSuggestion(c.req.param("id"));
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json({ suggestion: publicSuggestion(row) });
  });

  // Starts the suggested chat: its prompt as the first message, on the suggestion's repo and model.
  // The owner may change the model on the card and add a note before or after the prompt; the
  // client sends back the hash of the prompt it showed, so only that prompt can run.
  app.post("/api/suggestions/:id/start", async (c) => {
    const row = store.getSuggestion(c.req.param("id"));
    if (!row) return c.json({ error: "not found" }, 404);
    if (row.status !== "open") return c.json({ error: `already ${row.status}` }, 409);
    const body = await readJson(c);
    const seen = typeof body.promptSha === "string" ? body.promptSha : "";
    if (!seen) return c.json({ error: "promptSha is required" }, 400);
    if (seen !== promptSha(row.prompt)) return c.json({ error: "the prompt changed since it was shown; reload and read it again" }, 409);
    if (row.repo && !isValidRepo(row.repo)) return c.json({ error: "invalid repo" }, 400);
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (note.length > SUGGEST_NOTE_MAX) return c.json({ error: `note is longer than ${SUGGEST_NOTE_MAX} characters` }, 400);
    // "" = the owner picked «خودکار» on the card; absent = the suggested model.
    const model = typeof body.model === "string" ? body.model.slice(0, 200) : row.model || "";
    const out = await startSuggestedChat({ store, runner, row, model, note, notePosition: body.notePosition });
    if (!out) return c.json({ error: "already started" }, 409);
    return c.json({ chat: publicChat(store, out.chat), suggestion: publicSuggestion(store.getSuggestion(row.id)), ...out.sent }, 201);
  });

  app.post("/api/suggestions/:id/dismiss", (c) => {
    const row = store.getSuggestion(c.req.param("id"));
    if (!row) return c.json({ error: "not found" }, 404);
    if (row.status === "started") return c.json({ error: "already started" }, 409);
    if (row.status === "open" && settleSuggestion(store, row.id, "dismissed")) {
      handoffDismissed(store, runner, row.id, { frame: (from, text) => (motherInfo(store, from) ? coverageOwnerNote(motherInfo(store, from).name, text) : text) });
    }
    return c.json({ suggestion: publicSuggestion(store.getSuggestion(row.id)) });
  });

  // Stops the chat's running turn and waits (up to waitMs) until the runner has let go of it.
  const stopTurn = async (chatId, waitMs = 20_000) => {
    await runner.cancel(chatId).catch(() => {});
    const until = Date.now() + waitMs;
    while (runner.isActive(chatId) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 200));
    return !runner.isActive(chatId);
  };

  // Rewind: truncate the chat back to a user message (eventId), then optionally re-ask with edited
  // text. The transcript after that point is dropped and the model session is reseeded from the rest.
  app.post("/api/chats/:id/rewind", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    if (chat.caller === "task" || chat.parent_chat_id) return c.json({ error: "read-only chat" }, 400);
    const body = await readJson(c);
    const eventId = Number(body.eventId);
    if (!Number.isInteger(eventId) || eventId <= 0) return c.json({ error: "eventId required" }, 400);
    // Editing or rewinding while the agent works on it: stop that turn first (as the Stop button
    // would), then cut. A preview changes nothing, so it never stops anything.
    if (runner.isActive(chat.id) && body.dryRun !== true && !(await stopTurn(chat.id))) {
      return c.json({ error: "busy", message: tr("کار در حال اجرا هنوز متوقف نشده؛ چند ثانیه بعد دوباره بفرستید.") }, 409);
    }
    const edited = typeof body.text === "string" ? body.text.trim() : "";
    const moved = store.getKv(`repomove:${chat.id}`);
    if (moved?.noteId && eventId <= moved.noteId) return c.json({ error: tr("این گفتگو بعد از آن پیام به ریپوی دیگری رفته؛ برگشت به قبل از آن ممکن نیست") }, 409);
    // What to take back: the files, the conversation, or both (default). dryRun
    // previews the files without changing anything, for the dialog's choices.
    const wantFiles = body.files !== false;
    const wantConversation = body.conversation !== false || Boolean(edited);
    if (body.dryRun === true) {
      const preview = (await runner.rewindFiles?.(chat, eventId, { dryRun: true }).catch(() => null)) || null;
      return c.json({ files: preview?.error ? { canRewind: false, changed: 0 } : preview || { canRewind: false, changed: 0 }, conversation: { canRewind: true } });
    }
    if (!wantFiles && !wantConversation) return c.json({ error: tr("چیزی برای برگشت انتخاب نشده؛ فایل‌ها، گفتگو یا هر دو را انتخاب کنید.") }, 400);
    // Before the cut: the files Claude changed since that message go back too (runner.rewindFiles).
    const files = wantFiles ? await runner.rewindFiles?.(chat, eventId) : null;
    const fileResult = files ? { files } : {};
    if (wantConversation) store.rewindChat(chat.id, eventId);
    if (!edited) return c.json({ ok: true, ...fileResult });
    // An edit resends text only (files would skip the chat's PDF budget).
    const input = parseMessage({ ...body, text: edited, files: undefined });
    if (input.error) return c.json({ error: input.error }, 400);
    try {
      // A member's edit is the member's words, never the owner's (audit Medium: was ownerText: true).
      return c.json({ ...(await runner.send(chat.id, { ...input, ownerText: !c.get?.("authUser"), typed: true, note: tagged(input.text, chat) })), ...fileResult }, 202);
    } catch (error) {
      if (error instanceof BusyError) return c.json({ error: "busy" }, 409);
      throw error;
    }
  });

  // Owner: mint (or return) the colleague's status link; DELETE revokes it.
  app.post("/api/peers/:id/status-link", (c) => {
    const userId = c.req.param("id");
    if (!store.getPeerUser?.(userId)) return c.json({ error: "unknown peer" }, 404);
    let token = store.getKv(`peerstatus-of:${userId}`);
    if (!token) {
      token = randomBytes(24).toString("base64url");
      store.setKv(`peerstatus:${token}`, userId);
      store.setKv(`peerstatus-of:${userId}`, token);
    }
    return c.json({ token, path: `#/ps/${token}` });
  });
  app.delete("/api/peers/:id/status-link", (c) => {
    const userId = c.req.param("id");
    const token = store.getKv(`peerstatus-of:${userId}`);
    if (token) {
      store.deleteKv?.(`peerstatus:${token}`);
      store.deleteKv?.(`peerstatus-of:${userId}`);
    }
    return c.json({ ok: true });
  });

  // Answer to an ask_owner question. Delivered to the waiting tool call when there is one;
  // otherwise (run already over) it becomes a normal message so the answer is never lost.
  app.post("/api/chats/:id/answer", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const body = await readJson(c);
    const askId = typeof body.askId === "string" && /^[a-f0-9]{6,16}$/i.test(body.askId) ? body.askId.toLowerCase() : null;
    const selected = Array.isArray(body.selected) ? body.selected.map(String).slice(0, 6) : [];
    const answer = [selected.join("، "), typeof body.text === "string" ? body.text.trim() : ""].filter(Boolean).join(" — ").slice(0, 4000); // i18n-ignore: answer text for the model
    if (!answer) return c.json({ error: "empty answer" }, 400);
    store.keepJobChat?.(chat.id);
    // A card that names its question answers exactly that one. If it is no longer open it was
    // answered elsewhere (Telegram, another tab) or its run ended: no hold, no follow-up message,
    // so a stale card can never start a duplicate run.
    if (askId) {
      // A plan-limit card (PLAN_FALLBACK=ask) is the runner's own; a stale one falls through to 409.
      if (runner.answerFallback?.(chat.id, askId, selected)) return c.json({ delivered: "tool" });
      if (runner.answerStepDown?.(chat.id, askId, selected)) return c.json({ delivered: "tool" });
      if (asks?.answer(chat.id, { answer, selected, askId, stepGrant: body.stepGrant === true })) return c.json({ delivered: "tool" });
      return c.json({ error: tr("این سؤال دیگر باز نیست"), gone: true }, 409);
    }
    const asked = typeof body.question === "string" ? body.question : null;
    // A stale card (its run stopped or its question timed out, Ask.jsx) is a follow-up message: never
    // matched to an open question, never waited for, never held for whatever is asked next.
    const stale = body.stale === true;
    if (!stale && asks?.answer(chat.id, { answer, selected, question: asked })) return c.json({ delivered: "tool" });
    if (!stale && asks && runner.isActive(chat.id)) {
      // The card is visible but its tool has not started waiting yet (the engine calls it after a
      // round trip, or after slower tools of the same round): wait for exactly this question — even
      // while another question of the chain is open — instead of queueing a duplicate message.
      const ready = await asks.waitForQuestion(chat.id, { timeoutMs: 15_000, question: asked, stillActive: () => runner.isActive(chat.id) });
      if (ready && asks.answer(chat.id, { answer, selected, question: asked })) return c.json({ delivered: "tool" });
      // Hold it for the question only while nothing is open on the chain: with another one open,
      // this card's own question is gone (stopped, answered elsewhere) and its answer is the
      // follow-up message the card promised — never held for the chain's next question.
      if (runner.isActive(chat.id) && !asks.isWaiting(chat.id)) {
        asks.holdEarly(chat.id, { answer, selected, question: body.question });
        return c.json({ delivered: "held" });
      }
    }
    const question = typeof body.question === "string" ? body.question.slice(0, 500) : "";
    const text = question ? `پاسخ به سؤالت «${question}»: ${answer}` : answer; // i18n-ignore: message for the model
    const intent = runner.isActive(chat.id) ? "queue" : "send";
    return c.json(await runner.send(chat.id, { text, images: [], intent }), 202);
  });

  app.get("/api/media/:id", (c) => {
    const media = store.getMedia?.(c.req.param("id"));
    const authUser = c.get?.("authUser") || null;
    if (!media || (authUser && !canReadChat(authUser, media.chat_id))) return c.json({ error: "not found" }, 404);
    return sendMedia(c, media);
  });

  // An HTML artifact as a page that may run (artifacts.mjs artifactPage); any other file stays as above.
  app.get("/api/media/:id/page", (c) => {
    const media = store.getMedia?.(c.req.param("id"));
    const authUser = c.get?.("authUser") || null;
    if (!media || (authUser && !canReadChat(authUser, media.chat_id))) return c.json({ error: "not found" }, 404);
    return sendArtifactPage(c, media);
  });

  app.post("/api/chats/:id/share", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    return c.json({ share: store.shareChat(chat.id) });
  });

  app.get("/api/chats/:id/share", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    return c.json({ share: store.getShareForChat(chat.id) });
  });

  app.delete("/api/chats/:id/share", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    return c.json({ revoked: store.revokeShare(chat.id) });
  });

  registerOwnerShareRoutes(app, { store, guestTelegram, publicUrl, enabled: privateShare });

  // The chat's «آرتیفکت‌ها» panel: its artifacts at their latest version (artifacts.mjs).
  app.get("/api/chats/:id/artifacts", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    return c.json({ artifacts: artifactRows(store, chat.id) });
  });

  app.get("/api/chats/:id/media", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    return c.json({ media: store.listMedia?.(chat.id) || [] });
  });

  app.get("/api/charts/:id", (c) => {
    const chart = store.getChart(c.req.param("id"));
    const authUser = c.get?.("authUser") || null;
    if (!chart || (authUser && !canReadChat(authUser, chart.chat_id))) return c.json({ error: "not found" }, 404);
    return c.json({ chart });
  });

  app.get("/api/chats/:id/charts", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    return c.json({ charts: store.listCharts(chat.id) });
  });

  // «لغو» on the auto-continue row: only the wait for the limit ends, nothing else stops.
  app.delete("/api/chats/:id/limit-resume", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    runner.cancelLimitResume?.(chat.id);
    return c.json({ ok: true });
  });

  // The composer's «/» list: Griffin's own commands, and on Claude its session's commands and skills.
  // Also the engine of the chat's next run (routing is too costly to run for every chat in the list).
  app.get("/api/commands", (c) => {
    // No chat: the new-chat page, on the engine a new chat would run on (as listed there).
    // A member names only a chat of their own (audit IDOR: ?chat= read another person's session commands).
    const authUser = c.get?.("authUser") || null;
    const asked = c.req.query("chat") || "";
    const chat = (asked && (!authUser || canUserAccessChat(store, authUser, asked)) ? store.getChat(asked) : null) || null;
    const engine = runner.engineOf?.(chat) ?? null;
    const local = [
      { name: "clear", description: tr("گفتگوی تازه"), argumentHint: "", local: true },
      ...(griffinCompacts(engine) ? [{ name: "compact", description: tr("فشرده کردن گفتگو: نوبت بعد فقط با متن گفتگو شروع می‌شود"), argumentHint: "", local: true }] : []),
    ];
    // Claude: the live session list (runner.commandsFor, cached from onCommands). Every other
    // engine: the repo's own command files, read from disk (slash-commands.mjs) — a chat without
    // a repo gets nothing extra, as before. Same names, so the menu no longer depends on the engine.
    const own = engine === "claude"
      ? runner.commandsFor?.(chat) || []
      : publicCommands(repoCommands(repoDirOf?.(chat)));
    // An extension's commands (<id>:<name>) on every engine: expanded by the runner, not by the engine.
    const ext = authUser ? [] : publicCommands(extensionCommandList(extensionCommands())); // the owner's, like the expansion
    return c.json({ engine, commands: [...own, ...ext, ...local.filter((l) => !own.some((o) => o.name === l.name))] });
  });

  // «ادامه در گفتگوی تازه از اینجا»: a new chat holding this chat's conversation up to the end of one
  // of its runs, in the same working folder. The turns are copied in (shown, and the seed of an
  // OpenAI-engine session); a Claude run's session is forked too (SDK forkSession) so Claude keeps
  // its full context.
  app.post("/api/chats/:id/fork", async (c) => {
    const parent = store.getChat(c.req.param("id"));
    if (!parent) return c.json({ error: "not found" }, 404);
    const authUser = c.get?.("authUser") || null;
    const canFork = authUser
      ? parent.user_id === authUser.id && !parent.parent_chat_id && !parent.side_of && !parent.job_id
      : ownerTyped(store, parent);
    if (!canFork) return c.json({ error: "owner's main chats only" }, 403);
    const body = await readJson(c);
    const chat = await forkChat({ store, runner, parent, runId: typeof body.runId === "string" ? body.runId : "" });
    if (chat.error) return c.json({ error: chat.error }, chat.status);
    return c.json({ chat: publicChat(store, store.getChat(chat.id)) }, 201);
  });

  // «بیار اینجا» on a colleague's message that went to a fork while the owner worked here
  // (proposals.mjs): it joins this chat now, by his click, and the colleague's follow-ups come here too.
  app.post("/api/chats/:id/proposals/:pid/accept", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    const held = store.getKv(proposalKey(c.req.param("pid")));
    if (!chat || !held || held.target !== chat.id) return c.json({ error: "not found" }, 404);
    store.deleteKv(proposalKey(c.req.param("pid")));
    if (held.peerChatId) store.setKv(routeKey(held.peerChatId), { target: chat.id, dest: chat.id });
    store.appendEvent(chat.id, null, "tg.note", { kind: "proposal_done", name: held.from?.name || "", chatId: held.dest });
    return c.json(await deliverPeer({ store, runner, chatId: chat.id, message: held.message, from: held.from, by: held.by }), 202);
  });

  app.post("/api/chats/:id/cancel", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    return c.json(await runner.cancel(chat.id));
  });

  // Initial load: the folded timeline in one response (thousands of stream events made big chats
  // take tens of seconds to appear). The client then streams from lastEventId. A client that
  // still holds this chat sends ?have=<its lastEventId>&rev=<rev> and gets a one-line answer.
  app.get("/api/chats/:id/timeline", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    store.chatOpened?.(chat.id); // warm for another week; a cold chat's rows come back (archive-db.mjs)
    let entry = await timelines.get(chat.id);
    const tail = entry.timeline.messages.findLast((m) => m.role === "assistant");
    if (tail?.status === "running" && tail.runId && !runner?.isActive?.(chat.id)) {
      const runRow = store.getRun?.(tail.runId);
      if (runRow && runRow.status && runRow.status !== "running") {
        store.appendEvent(chat.id, tail.runId, "run.finished", {
          status: runRow.status,
          ...(runRow.error ? { error: runRow.error } : {}),
        });
        entry = await timelines.get(chat.id);
      }
    }
    if (c.req.query("rev") === entry.rev && Number(c.req.query("have")) === entry.timeline.lastEventId) {
      return c.json({ unchanged: true, rev: entry.rev });
    }
    // ?limit=N: only the last N messages (timeline.earlier says how many come before them); the
    // page opens at once however long the chat is and fetches the rest from /timeline/older.
    // Without it the whole timeline is served, as scripts and the guest pages expect.
    const limit = Math.min(Math.floor(Number(c.req.query("limit"))) || 0, 500);
    const view = limit > 0 ? entry.tail(limit) : entry;
    const headers = { "content-type": "application/json; charset=UTF-8", vary: "accept-encoding" };
    if (/\bgzip\b/i.test(c.req.header("accept-encoding") || "") && view.body.length > 1024) {
      return c.body(await view.gzip(), 200, { ...headers, "content-encoding": "gzip" });
    }
    return c.body(view.body, 200, headers);
  });

  // The page of messages just before ?before=<message id> (the oldest one the client holds).
  app.get("/api/chats/:id/timeline/older", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const limit = Math.min(Math.floor(Number(c.req.query("limit"))) || 40, 500);
    const entry = await timelines.get(chat.id);
    const page = olderPage(entry.timeline, String(c.req.query("before") || ""), limit, chat.id);
    if (!page) return c.json({ error: "message not found" }, 404);
    return c.json(page);
  });

  // A tool result a page left out for its size (timeline-cache.mjs liteMessages), when its card opens.
  app.get("/api/chats/:id/tool-result", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const found = toolResult((await timelines.get(chat.id)).timeline, String(c.req.query("callId") || ""));
    return found ? c.json(found) : c.json({ error: "tool call not found" }, 404);
  });

  // Open a Cursor `task` (زیرایجنت) transcript as a hidden child chat.
  app.post("/api/chats/:id/tasks", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const body = await readJson(c);
    const callId = typeof body.callId === "string" ? body.callId : "";
    if (!callId) return c.json({ error: "callId required" }, 400);
    try {
      const child = materializeTaskChat(store, chat.id, callId);
      return c.json({ chat: publicChat(store, child) }, 201);
    } catch (error) {
      return c.json({ error: error.message || "task materialize failed" }, 400);
    }
  });

  app.get("/api/chats/:id/events", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const after = Number(c.req.query("after") || 0);
    return c.json({ events: store.eventsAfter(chat.id, after) });
  });

  // Replays everything after Last-Event-ID (or ?after=), then streams live events.
  app.get("/api/chats/:id/stream", (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat) return c.json({ error: "not found" }, 404);
    const after = Number(c.req.header("last-event-id") || c.req.query("after") || 0);
    const live = sessionWatch(c);
    return streamSSE(c, async (stream) => {
      const pending = [];
      let wake = null;
      const onEvent = (event) => {
        pending.push(event);
        wake?.();
      };
      store.bus.on(`chat:${chat.id}`, onEvent);
      const unwatch = watchChat(chat.id);
      stream.onAbort(() => {
        store.bus.off(`chat:${chat.id}`, onEvent);
        unwatch();
        wake?.();
      });
      try {
        // Replay in small pages with a yield between them: allEvents' 5 000-row page and JSON.parse
        // of every row ran on one tick and froze the server for seconds on a big chat (2026-12-17).
        let last = after;
        while (!stream.aborted) {
          const page = store.eventsAfter(chat.id, last, 500);
          if (!page.length) break;
          for (const event of page) {
            if (stream.aborted) break;
            await writeEvent(stream, event);
            last = event.id;
          }
          if (page.length < 500) break;
          await new Promise((resolve) => setImmediate(resolve));
        }
        while (!stream.aborted && live()) {
          while (pending.length) {
            const event = pending.shift();
            if (event.id <= last) continue;
            await writeEvent(stream, event);
            last = event.id;
          }
          await waitFor(Math.min(15_000, sessionRecheckMs), (resolve) => (wake = resolve));
          wake = null;
          if (!live()) break;
          if (!pending.length && !stream.aborted) await stream.writeSSE({ event: "ping", data: "" });
        }
      } finally {
        store.bus.off(`chat:${chat.id}`, onEvent);
        unwatch();
      }
    });
  });

  // Chat list changes (new chat, run started/finished, rename) for the sidebar, and changes of
  // what waits for the owner (Telegram drafts, kept messages, notes, todo steps) for his main page.
  app.get("/api/stream", (c) => {
    const live = sessionWatch(c);
    return streamSSE(c, async (stream) => {
      let wake = null;
      let dirtyChats = false;
      let dirtyInbox = false;
      let dirtyPrefs = null;
      let dirtyNotices = false;
      const authUser = c.get?.("authUser") || null;
      const onChats = (evt) => {
        if (authUser) {
          if (evt?.userId && evt.userId !== authUser.id) return;
          if (evt?.chatId && !canReadChat(authUser, evt.chatId)) return;
        }
        dirtyChats = true;
        wake?.();
      };
      const onInbox = () => {
        dirtyInbox = true;
        wake?.();
      };
      // notices.mjs: one person's list ({ user }: their id, null = the owner) or everyone's ({}).
      const onNotices = (evt) => {
        if (evt && "user" in evt && evt.user !== (authUser?.id ?? null)) return;
        dirtyNotices = true;
        wake?.();
      };
      const onPrefs = (payload) => {
        dirtyPrefs = payload?.kind || "all";
        wake?.();
      };
      store.bus.on("chats", onChats);
      store.bus.on("notices", onNotices);
      if (!authUser) {
        store.bus.on("inbox", onInbox);
        store.bus.on("prefs", onPrefs);
      }
      stream.onAbort(() => wake?.());
      try {
        while (!stream.aborted && live()) {
          await waitFor(Math.min(15_000, sessionRecheckMs), (resolve) => (wake = resolve));
          wake = null;
          if (stream.aborted || !live()) break;
          if (!dirtyChats && !dirtyInbox && !dirtyPrefs && !dirtyNotices) {
            await stream.writeSSE({ event: "ping", data: "" });
            continue;
          }
          if (dirtyChats) {
            dirtyChats = false;
            await stream.writeSSE({ event: "chats", data: "changed" });
          }
          if (dirtyInbox) {
            dirtyInbox = false;
            await stream.writeSSE({ event: "inbox", data: "changed" });
          }
          if (dirtyNotices) {
            dirtyNotices = false;
            await stream.writeSSE({ event: "notices", data: "changed" });
          }
          if (dirtyPrefs) {
            const kind = dirtyPrefs;
            dirtyPrefs = null;
            await stream.writeSSE({ event: "prefs", data: kind });
          }
        }
      } finally {
        store.bus.off("chats", onChats);
        store.bus.off("notices", onNotices);
        store.bus.off("inbox", onInbox);
        store.bus.off("prefs", onPrefs);
      }
    });
  });

  app.get("/api/models", async (c) => {
    const provider = c.req.query("provider") || null;
    // provider=all: every provider's models, each tagged, for the cross-provider picker.
    let list = await models(provider === "all" ? null : provider);
    // A member's picker lists only the engines the owner allowed them.
    const member = c.get?.("authUser");
    if (member && Array.isArray(list)) {
      const allowed = memberEngines(store.getAppUser?.(member.id));
      if (allowed.length) list = list.filter((m) => !m?.provider || allowed.includes(m.provider) || allowed.includes(`${m.provider}:${m.id}`));
      // The engine's address (an in-house gateway's host) is the owner's: the logo needs only the kind.
      list = list.map((m) => (m?.engine?.baseUrl ? { ...m, engine: { ...m.engine, baseUrl: undefined } } : m));
    }
    // Each model carries its Artificial Analysis Intelligence Index (model-tier.mjs; null when the table
    // does not know it), so the picker shows the rank without leaving the app.
    // Read at the chat's effort (query ?effort=, «medium» when none: the default of every chat).
    const asked = String(c.req.query("effort") || "").trim().toLowerCase();
    const scoreEffort = EFFORTS.includes(asked) ? asked : "medium";
    if (Array.isArray(list)) {
      list = list.map((m) => {
        if (!m || typeof m !== "object") return m;
        const resolved = resolveScore(m.id, scoreEffort);
        return {
          ...m,
          score: resolved.score,
          scoreEffortResolved: resolved.resolvedEffort,
          scoreCappedAtMax: resolved.cappedAtMax,
          scores: resolved.scores,
        };
      });
    }
    return c.json({ models: list, provider: provider || null, effortLevels: EFFORTS, scoreEffort, scoreCeiling: scoreCeiling(), scoreBand: { below: SCORE_BELOW, above: SCORE_ABOVE } });
  });

  app.get("/api/usage", async (c) => c.json(await usage()));
  // Token consumption over time, by model and by chat (Settings → «مصرف توکن»); spans every chat, so
  // owner-only like the rest of /api/*.
  // The token page polls this every minute (and the day view every minute); the read is a 30-day
  // scan on the usage worker, cached briefly (from the ask) so tabs and reloads share one read.
  const tokenUsageCache = new Map();
  const cachedTokenUsage = (key, build) => {
    const hit = tokenUsageCache.get(key);
    if (hit && Date.now() - hit.at < (hit.done ? 30_000 : Infinity)) return hit.value;
    const value = build();
    tokenUsageCache.set(key, { at: Date.now(), value });
    value.then(() => (tokenUsageCache.get(key)?.value === value ? tokenUsageCache.set(key, { at: Date.now(), value, done: true }) : null), () => tokenUsageCache.delete(key));
    if (tokenUsageCache.size > 32) tokenUsageCache.delete(tokenUsageCache.keys().next().value);
    return value;
  };
  app.get("/api/usage/tokens", async (c) => {
    const asked = Number(c.req.query("days"));
    const date = c.req.query("date");
    // Trial: the per-chat day breakdown is shown only where GRIFFIN_DAY_BREAKDOWN=on until it is rolled out.
    const dayBreakdown = process.env.GRIFFIN_DAY_BREAKDOWN === "on";
    if (date !== undefined && !dayBreakdown) return c.json({ error: "not available" }, 404);
    if (date !== undefined && !isDateKey(date)) return c.json({ error: "date must be YYYY-MM-DD" }, 400);
    const timeZone = ownerTimeZone();
    const hasDays = c.req.query("days") !== undefined;
    const days = Number.isInteger(asked) && asked >= 1 ? Math.min(asked, TOKEN_USAGE_MAX_DAYS) : 30;
    const key = `${date ?? ""}|${hasDays ? days : ""}|${timeZone}|${dayBreakdown ? 1 : 0}`;
    const payload = await cachedTokenUsage(key, async () => usageReads.tokens({ days: date === undefined || hasDays ? days : null, date: date ?? null, timeZone, dayBreakdown }));
    return c.json(payload);
  });

  app.onError((error, c) => {
    // A person's limit (team.mjs): said to them, in both languages, with what ran out.
    if (error instanceof CapError) return c.json({ error: error.message, errorEn: error.en, cap: error.kind }, 429);
    console.error("[http]", error);
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}

function writeEvent(stream, event) {
  return stream.writeSSE({ id: String(event.id), event: "event", data: JSON.stringify(event) });
}

function waitFor(ms, register) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    register(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function readJson(c) {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

// A page's message id: a short plain token (crypto.randomUUID or its fallback).
const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const clientIdOf = (body) => (typeof body.clientId === "string" && CLIENT_ID.test(body.clientId) ? body.clientId : null);

function parseMessage(raw, uploads) {
  const body = uploads ? uploads.fill(raw) : raw;
  if (body.error) return { error: body.error };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return { error: "text required" };
  if (text.length > MAX_TEXT) return { error: "text too long" };
  const all = Array.isArray(body.images) ? body.images : [];
  if (all.length > MAX_IMAGES) return { error: "too many images" };
  for (const image of all) {
    if (typeof image?.mimeType !== "string" || !image.mimeType.startsWith("image/") || typeof image?.data !== "string") {
      return { error: "invalid image" };
    }
  }
  // A picture Claude cannot take inline (over ~5 MB, or a type like HEIC) is kept as a file instead.
  const images = all.filter((image) => IMAGE_TYPES.has(image.mimeType) && image.data.length <= MAX_IMAGE_BASE64).slice(0, MAX_INLINE_IMAGES);
  const asFiles = all.filter((image) => !images.includes(image)).map((image, i) => ({ name: image.name || `image-${i + 1}.${image.mimeType.slice(6).replace(/[^a-z0-9]+/gi, "") || "img"}`, mimeType: image.mimeType, data: image.data }));
  const parsed = parseFiles(asFiles.length && (body.files == null || Array.isArray(body.files)) ? [...(body.files || []), ...asFiles] : body.files, { maxFiles: MAX_FILES + asFiles.length });
  if (parsed.error) return { error: parsed.error };
  return { text, images: images.map(({ data, mimeType }) => ({ data, mimeType })), ...(parsed.files.length ? { files: parsed.files } : {}) };
}

const titleFrom = autoTitle;

// Peer-call child chats (ask_agent/delegate) grouped by parent, newest first, capped per parent so
// long-lived chats do not flood the sidebar nest.
// The sidebar list asks the same few things of every chat: on 2026-10-28 that was ~10 queries per
// chat, ~0.4 s for 745 chats with every other request waiting, on each list reload. Here each is read
// once for the whole list: the per-chat kv keys by prefix, the agent profiles and the reminders.
const LIST_KV_PREFIXES = ["kept:", "fast:", "resolved:", "motherof:", "side-edits:"];
function listReads(store) {
  if (!store.kvWithPrefix || !store.nextNoteAtAll) return store;
  const byPrefix = new Map();
  const byKey = new Map();
  const profiles = new Map();
  let notes = null;
  return Object.assign(Object.create(store), {
    getKv(key) {
      const prefix = LIST_KV_PREFIXES.find((p) => String(key).startsWith(p));
      if (prefix) {
        if (!byPrefix.has(prefix)) byPrefix.set(prefix, store.kvWithPrefix(prefix));
        return byPrefix.get(prefix).get(key) ?? null;
      }
      if (!byKey.has(key)) byKey.set(key, store.getKv(key));
      return byKey.get(key);
    },
    getAgentProfile(id) {
      if (!profiles.has(id)) profiles.set(id, store.getAgentProfile(id));
      return profiles.get(id);
    },
    nextNoteAt(chatId) {
      notes ||= store.nextNoteAtAll();
      return notes.get(chatId) ?? null;
    },
  });
}

// One chat's children, shaped like a childChatsByParent entry (undefined when it has none).
function childChatsOf(store, chatId, { perParent = 30 } = {}) {
  if (!store.listChildChatsOf) return childChatsByParent(store, { perParent }).get(chatId);
  const list = store.listChildChatsOf(chatId, perParent);
  return list.length ? list : undefined;
}

function childChatsByParent(store, { perParent = 30 } = {}) {
  const map = new Map();
  for (const child of store.listChildChatsAll?.() || []) {
    const list = map.get(child.parent_chat_id) || Object.assign([], { total: 0 });
    list.total += 1;
    if (list.length < perParent) list.push(child);
    map.set(child.parent_chat_id, list);
  }
  return map;
}

// «حل شد»: the owner marked this chat's failure handled (kv resolved:<chat>, an ISO time). It covers
// runs that started before it; the next run starts later and shows its own status.
function runStatusOf(store, chat) {
  const status = chat.run_status || null;
  if (status !== "error") return status;
  const at = store.getKv?.(`resolved:${chat.id}`);
  return typeof at === "string" && at > (chat.run_started_at || "") ? "resolved" : status;
}

function publicChat(store, chat, children = null) {
  if (!chat) return null;
  const agentId = chat.agent || DEFAULT_AGENT;
  const profile = store.getAgentProfile?.(agentId);
  // A row from before with a bare model shows as what it runs.
  const model = chat.model ? store.chatModel?.(chat.model, chat.provider) ?? null : null;
  const provider = splitModel(model)?.provider || profile?.provider || chat.provider || DEFAULT_PROVIDER;
  const stored = { model: chat.model ? model : profile?.model ?? null, effort: chat.effort || null };
  const shown = live?.heldToDefaults?.(chat, provider) ? shownChoice(stored, (needsConfirm(stored).length && store.getKv(heavyKey(chat.id))) || {}) : stored;
  const kept = keptIds(store, chat.id);
  return {
    id: chat.id,
    title: chat.title,
    model: shown.model,
    effort: shown.effort,
    mode: chat.mode,
    agent: agentId,
    provider,
    agents: store.agentsWorked(chat),
    caller: chat.caller || "owner",
    source: chat.source || null,
    ownerKey: chat.owner_key || null,
    ownerLabel: chat.owner_label || null,
    // A colleague's agent's chat: whose it is, shown by the sidebar instead of in the title.
    ...(String(chat.caller || "").startsWith("peer:") ? { peerLabel: ownerLabel(store, String(chat.caller).slice("peer:".length)) } : {}),
    parentChatId: chat.parent_chat_id || null,
    personId: chat.person_id || null,
    mother: chat.caller === COVERAGE_CALLER && Boolean(motherInfo(store, chat.id)),
    global: isGlobalChat(store, chat.id),
    sideOf: chat.side_of || null,
    ...(chat.side_of ? { allowEdits: sideAllowsEdits(store, chat) } : {}),
    // The repo it works on, its own branch, and the worktree once the first run made it.
    repo: chat.repo || null,
    ...(chat.repo ? { branch: branchOfTree(chat.worktree_path) || branchName(chat.id), worktreePath: chat.worktree_path || null } : {}),
    // Kept messages waiting for «ارسال دوباره» (oldest first); the thread's retry notice follows it.
    kept,
    // Older names for the same list (older clients and scripts).
    undeliveredIds: kept,
    pendingUndelivered: kept.length,
    pinned: Boolean(chat.pinned),
    groupId: chat.group_id || null,
    archived: Boolean(chat.archived),
    runStatus: runStatusOf(store, chat),
    // Config CLAUDE_BACKGROUND_TASKS: how many background tasks run in this chat now.
    // A pending wake-up (ScheduleWakeup, CronCreate, /loop) wakes it like a background task does.
    backgroundTasks: (live?.backgroundTasks?.(chat.id)?.length || 0) + (live?.wakeups?.(chat.id)?.length || 0),
    runStartedAt: chat.run_started_at || null,
    // Claude's suggested next message; when it continues by itself after the plan limit resets (ms);
    // the fast-mode switch and what Claude Code last said of it.
    suggestion: chat.archived ? null : live?.suggestion(chat.id) ?? null,
    limitResumeAt: live?.limitResumeAt(chat.id) ?? null,
    waitingForOwner: Boolean(live?.waitingForOwner(chat.id)),
    // A reminder (the agent's `later`, or a timed «بعداً» into this chat) still to run: the sidebar's clock.
    reminderAt: store.nextNoteAt?.(chat.id) ?? null,
    fast: fastWanted(store, chat.id),
    fastState: live?.fastState(chat.id) ?? null,
    createdAt: chat.created_at,
    updatedAt: chat.updated_at,
    ...(children?.length
      ? {
          childCount: children.total || children.length,
          children: children.map((child) => ({
            id: child.id,
            title: child.title,
            agent: child.agent || DEFAULT_AGENT,
            provider: child.provider || null,
            model: child.model || null,
            effort: child.effort || null,
            runStatus: runStatusOf(store, child),
            createdAt: child.created_at,
            updatedAt: child.updated_at,
          })),
        }
      : {}),
  };
}

// Only an artifact's own HTML may run; an HTML file from anywhere else stays plain text (servingHeaders).
function sendArtifactPage(c, media) {
  if (!media.meta?.artifact || media.mime_type !== "text/html") return c.json({ error: "not found" }, 404);
  const page = artifactPage(Buffer.from(media.data).toString("utf8"));
  return c.body(page.body, 200, page.headers);
}

function sendMedia(c, media) {
  const headers = servingHeaders(media);
  const data = Buffer.from(media.data);
  // Range requests let video/audio seek (Safari refuses to play without them).
  const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") || "");
  if (range && (range[1] || range[2])) {
    const size = data.length;
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(size - 1, end);
    if (start > end || start >= size) return c.body(null, 416, { "content-range": `bytes */${size}` });
    return c.body(data.subarray(start, end + 1), 206, { ...headers, "content-range": `bytes ${start}-${end}/${size}` });
  }
  return c.body(data, 200, headers);
}
