// Griffin — مرورگر من (v0.4.3)
// Multi-Griffin service worker: connects simultaneously over WebSocket to one or more Griffin servers,
// gives each Griffin its own emoji/color/title on Chrome tab groups and control badges, closes finished
// groups automatically so tabs never pile up, and inspects both live and already-open/previous pages.

const LEGACY_GROUP_TITLE = "گریفین";
const BADGE_ID = "__griffin_control_badge__";
const IDLE_DETACH_MS = 10 * 60_000;
const IDLE_GROUP_MS = 15 * 60_000;
const MAX_CONSOLE = 400;
const MAX_REQUESTS = 600;
const MAX_DETACHED_CACHE = 50;
const SNAPSHOT_CHARS = 14_000;
const PROTOCOL = "1.3";

const SERVER_PRESETS = [
  { emoji: "🦅", color: "orange" },
  { emoji: "🦊", color: "blue" },
  { emoji: "🦉", color: "purple" },
  { emoji: "🐬", color: "cyan" },
  { emoji: "🦎", color: "green" },
  { emoji: "🐝", color: "yellow" },
  { emoji: "🦩", color: "pink" },
  { emoji: "🦚", color: "red" },
  { emoji: "🐺", color: "grey" },
];

const COLOR_HEX = {
  orange: "#f97316",
  blue: "#3b82f6",
  purple: "#a855f7",
  cyan: "#06b6d4",
  green: "#22c55e",
  yellow: "#eab308",
  pink: "#ec4899",
  red: "#ef4444",
  grey: "#71717a",
};

const DEFAULT_PREFS = {
  autoCloseMin: 3,       // 0 = immediately on run finish, -1 = manual only
  maxFinishedGroups: 1,  // -1 = unlimited
  showChatTitle: true,
};

// Runtime maps (in-memory; durable state lives in chrome.storage.local)
const runtime = new Map();       // connId -> { ws, state, error, latest, pairWaiter, lastConnectedAt, activeTabs: Set }
const attached = new Map();      // tabId -> { lastUsed, connId, chatId, console: [], reported: 0, net: Map }
const detachedCache = new Map(); // tabId -> { console: [], net: [], url, title, detachedAt }
const closeTimers = new Map();   // groupId -> timeoutId
let currentTab = null;
let readyPromise = null;
let baked = null;
let confirming = null;

// Durable state mirrors (loaded via ensureReady)
let servers = [];        // [{ id, server, token, deviceId, label, name, emoji, color, enabled, addedAt, lastConnectedAt }]
let prefs = { ...DEFAULT_PREFS };
let managedGroups = {};  // groupId -> { groupId, connId, chatId, chatTitle, title, emoji, color, windowId, createdAt, finishedAt, active, tabIds: [] }
let openedTabs = {};     // tabId -> { connId, chatId, groupId, windowId, openedAt }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const makeId = () => crypto.randomUUID ? crypto.randomUUID().slice(0, 12) : Math.random().toString(36).slice(2, 14);
const cap = (s, n) => (s && s.length > n ? `${s.slice(0, n)}… [${s.length - n} more]` : s);
const cleanText = (s, max = 32) => String(s || "").replace(/[\u0000-\u001f\u200b-\u200f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

function wsUrl(server) {
  const u = new URL(server);
  u.protocol = u.protocol === "http:" ? "ws:" : "wss:";
  u.pathname = "/api/mybrowser/ws";
  u.search = "";
  u.hash = "";
  return u.toString();
}

function defaultLabel() {
  const ua = navigator.userAgent;
  const brand = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : "Chrome";
  const os = /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${brand} · ${os}` : brand;
}

function friendlyNameFromServer(origin, serverName = "") {
  if (cleanText(serverName, 24)) return cleanText(serverName, 24);
  try {
    const host = new URL(origin).hostname;
    if (/^(localhost|127\.0\.0\.1)$/.test(host)) return "گریفین محلی";
    if (host.includes(".")) {
      const sub = host.split(".")[0];
      if (/^griffin$/i.test(sub)) return "گریفین";
      return cleanText(sub, 20) || "گریفین";
    }
    return cleanText(host, 20) || "گریفین";
  } catch {
    return "گریفین";
  }
}

function nextPreset(existing = servers) {
  const usedColors = new Set(existing.map((s) => s.color));
  const usedEmoji = new Set(existing.map((s) => s.emoji));
  const free = SERVER_PRESETS.find((p) => !usedColors.has(p.color) && !usedEmoji.has(p.emoji));
  if (free) return { ...free };
  const freeColor = SERVER_PRESETS.find((p) => !usedColors.has(p.color));
  return freeColor ? { ...freeColor } : { ...SERVER_PRESETS[existing.length % SERVER_PRESETS.length] };
}

function getServer(connId) {
  return servers.find((s) => s.id === connId) || null;
}

function getServerByOrigin(origin) {
  return servers.find((s) => s.server === origin) || null;
}

function getRuntime(connId) {
  let rt = runtime.get(connId);
  if (!rt) {
    rt = { ws: null, state: "off", error: "", latest: null, pairWaiter: null, lastConnectedAt: null, activeTabs: new Set() };
    runtime.set(connId, rt);
  }
  return rt;
}

const bakedServer = async () => {
  if (baked !== null) return baked;
  try { baked = (await (await fetch(chrome.runtime.getURL("config.json"))).json()).server || ""; } catch { baked = ""; }
  return baked;
};

function checkServer(raw) {
  const u = new URL(String(raw || "").trim());
  if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.|10\.|192\.168\.|172\.)/.test(u.hostname))) {
    throw new Error("https:// address needed");
  }
  return u.origin;
}

const newer = (a, b) => {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

async function saveState() {
  await chrome.storage.local.set({ servers, prefs, managedGroups, openedTabs });
}

function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const data = await chrome.storage.local.get([
        "servers", "prefs", "managedGroups", "openedTabs",
        // Legacy v0.3.0 keys for seamless migration
        "server", "token", "enabled", "label", "deviceId",
      ]);
      if (Array.isArray(data.servers) && data.servers.length) {
        servers = data.servers.map((s, idx) => ({
          id: s.id || makeId(),
          server: s.server,
          token: s.token || "",
          deviceId: s.deviceId || "",
          label: s.label || defaultLabel(),
          name: s.name || friendlyNameFromServer(s.server),
          emoji: s.emoji || SERVER_PRESETS[idx % SERVER_PRESETS.length].emoji,
          color: COLOR_HEX[s.color] ? s.color : SERVER_PRESETS[idx % SERVER_PRESETS.length].color,
          enabled: s.enabled !== false,
          addedAt: s.addedAt || new Date().toISOString(),
          lastConnectedAt: s.lastConnectedAt || null,
        }));
      } else if (data.server && data.token) {
        servers = [{
          id: makeId(),
          server: data.server,
          token: data.token,
          deviceId: data.deviceId || "",
          label: data.label || defaultLabel(),
          name: friendlyNameFromServer(data.server),
          emoji: "🦅",
          color: "orange",
          enabled: data.enabled !== false,
          addedAt: new Date().toISOString(),
          lastConnectedAt: null,
        }];
      } else {
        servers = [];
      }
      prefs = { ...DEFAULT_PREFS, ...(data.prefs && typeof data.prefs === "object" ? data.prefs : {}) };
      managedGroups = data.managedGroups && typeof data.managedGroups === "object" ? { ...data.managedGroups } : {};
      openedTabs = data.openedTabs && typeof data.openedTabs === "object" ? { ...data.openedTabs } : {};

      // Persist migration and prune stale group/tab ids that no longer exist in Chrome
      await pruneDeadEntries();
      await saveState();
      // Recover tabs still attached across a service-worker wake
      await recoverAttachedTargets();
      await cleanupFinishedGroups();
    })();
  }
  return readyPromise;
}

async function pruneDeadEntries() {
  const [liveTabs, liveGroups] = await Promise.all([
    chrome.tabs.query({}).catch(() => []),
    chrome.tabGroups.query({}).catch(() => []),
  ]);
  const liveTabIds = new Set(liveTabs.map((t) => String(t.id)));
  const liveGroupIds = new Set(liveGroups.map((g) => String(g.id)));
  let changed = false;
  for (const tid of Object.keys(openedTabs)) {
    if (!liveTabIds.has(String(tid))) { delete openedTabs[tid]; changed = true; }
  }
  for (const gid of Object.keys(managedGroups)) {
    const rec = managedGroups[gid];
    if (!liveGroupIds.has(String(gid))) {
      delete managedGroups[gid];
      clearCloseTimer(Number(gid));
      changed = true;
    } else if (rec && Array.isArray(rec.tabIds)) {
      const kept = rec.tabIds.filter((id) => liveTabIds.has(String(id)));
      if (kept.length !== rec.tabIds.length) { rec.tabIds = kept; changed = true; }
    }
  }
  if (changed) await saveState();
}

async function recoverAttachedTargets() {
  try {
    const targets = await chrome.debugger.getTargets();
    for (const t of targets) {
      if (!t.attached || t.tabId == null || attached.has(t.tabId)) continue;
      if (/^(about:blank|chrome:|chrome-extension:)/i.test(t.url || "")) continue;
      const opened = openedTabs[String(t.tabId)];
      if (!opened && !servers.length) continue;
      attached.set(t.tabId, {
        lastUsed: Date.now(),
        connId: opened?.connId || servers[0]?.id || null,
        chatId: opened?.chatId || null,
        console: [],
        reported: 0,
        net: new Map(),
      });
    }
  } catch {}
}

function broadcastState() {
  updateActionBadge();
  chrome.runtime.sendMessage({ type: "state" }).catch(() => {});
}

function updateActionBadge() {
  const myVer = chrome.runtime.getManifest().version;
  let hasUpdate = false;
  let connectedCount = 0;
  let errorCount = 0;
  let pausedCount = 0;
  for (const s of servers) {
    const rt = getRuntime(s.id);
    if (rt.latest && newer(rt.latest, myVer)) hasUpdate = true;
    if (rt.state === "on") connectedCount += 1;
    else if (rt.state === "error") errorCount += 1;
    else if (rt.state === "paused") pausedCount += 1;
  }
  if (hasUpdate) {
    chrome.action.setBadgeText({ text: "↑" }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#f97316" }).catch(() => {});
    return;
  }
  if (attached.size > 0) {
    chrome.action.setBadgeText({ text: String(attached.size) }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#f97316" }).catch(() => {});
    return;
  }
  if (connectedCount > 0) {
    chrome.action.setBadgeText({ text: "" }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#16a34a" }).catch(() => {});
    return;
  }
  if (errorCount > 0) {
    chrome.action.setBadgeText({ text: "!" }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#dc2626" }).catch(() => {});
    return;
  }
  if (pausedCount > 0) {
    chrome.action.setBadgeText({ text: "II" }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#71717a" }).catch(() => {});
    return;
  }
  chrome.action.setBadgeText({ text: "" }).catch(() => {});
}

function setConnState(connId, next, error = "") {
  const rt = getRuntime(connId);
  rt.state = next;
  if (error) rt.error = error;
  if (next === "on") {
    rt.error = "";
    rt.lastConnectedAt = new Date().toISOString();
    const srv = getServer(connId);
    if (srv) { srv.lastConnectedAt = rt.lastConnectedAt; saveState().catch(() => {}); }
  }
  broadcastState();
}

// ---- Connections (multiple simultaneous Griffin servers) ------------------------------------------

async function connectServer(srv, { pairCode = null, tempId = null } = {}) {
  const id = srv?.id || tempId;
  if (!id || !srv?.server) return;
  if (!pairCode && (!srv.enabled || !srv.token)) return;
  const rt = getRuntime(id);
  if (rt.ws && rt.ws.readyState <= 1) {
    if (!pairCode) return;
    try { rt.ws.close(); } catch {}
  }
  let sock;
  try {
    sock = new WebSocket(wsUrl(srv.server));
  } catch (e) {
    setConnState(id, "error", String(e.message || e));
    return;
  }
  rt.ws = sock;
  setConnState(id, "connecting");
  const info = {
    version: chrome.runtime.getManifest().version,
    browser: (navigator.userAgent.match(/(Edg|OPR|Chrome)\/[\d.]+/) || ["Chromium"])[0],
    label: srv.label || defaultLabel(),
  };
  sock.onopen = () => {
    try {
      sock.send(JSON.stringify(pairCode
        ? { type: "pair", code: pairCode, ...info }
        : { type: "hello", token: srv.token, ...info }));
    } catch {}
  };
  sock.onmessage = (e) => onSocketMessage(id, sock, srv, e.data);
  sock.onerror = () => {
    if (rt.ws === sock && rt.state === "connecting") rt.error = "could not reach the server";
  };
  sock.onclose = () => {
    if (rt.ws !== sock) return;
    rt.ws = null;
    if (rt.pairWaiter) {
      rt.pairWaiter({ ok: false, error: rt.error || "the server closed the connection" });
      rt.pairWaiter = null;
    }
    const latestSrv = getServer(id);
    if (latestSrv && latestSrv.enabled !== false && rt.state !== "paused") {
      setConnState(id, rt.error ? "error" : "off", rt.error);
    } else if (rt.state !== "paused") {
      setConnState(id, "off", rt.error);
    }
  };
}

async function connectAll() {
  await ensureReady();
  for (const srv of servers) {
    if (srv.enabled && srv.token) connectServer(srv);
  }
}

async function onSocketMessage(connId, sock, initialSrv, data) {
  let m;
  try { m = JSON.parse(data); } catch { return; }
  const rt = getRuntime(connId);

  if (m.type === "paired") {
    let srv = getServer(connId) || getServerByOrigin(initialSrv.server);
    if (!srv) {
      const preset = nextPreset(servers);
      srv = {
        id: connId,
        server: initialSrv.server,
        token: m.token,
        deviceId: m.deviceId,
        label: m.label || initialSrv.label || defaultLabel(),
        name: initialSrv.name || friendlyNameFromServer(initialSrv.server, m.serverName),
        emoji: initialSrv.emoji || preset.emoji,
        color: COLOR_HEX[initialSrv.color] ? initialSrv.color : preset.color,
        enabled: true,
        addedAt: new Date().toISOString(),
        lastConnectedAt: new Date().toISOString(),
      };
      servers.push(srv);
    } else {
      srv.token = m.token;
      srv.deviceId = m.deviceId;
      srv.label = m.label || srv.label || defaultLabel();
      if (!srv.customName && m.serverName) srv.name = friendlyNameFromServer(srv.server, m.serverName);
      srv.enabled = true;
      srv.lastConnectedAt = new Date().toISOString();
      if (srv.id !== connId) {
        runtime.set(srv.id, rt);
        runtime.delete(connId);
        connId = srv.id;
      }
    }
    await saveState();
    noteLatest(connId, m.latest);
    setConnState(connId, "on");
    if (rt.pairWaiter) { rt.pairWaiter({ ok: true, serverId: connId, label: srv.label, name: srv.name }); rt.pairWaiter = null; }
    return;
  }

  if (m.type === "welcome") {
    const srv = getServer(connId);
    if (srv) {
      if (!srv.customName && m.serverName) {
        const nextName = friendlyNameFromServer(srv.server, m.serverName);
        if (nextName !== srv.name) { srv.name = nextName; await saveState(); }
      }
      if (m.label && m.label !== srv.label) { srv.label = m.label; await saveState(); }
    }
    noteLatest(connId, m.latest);
    setConnState(connId, "on");
    if (Array.isArray(m.activeChatIds)) {
      await syncActiveChats(connId, m.activeChatIds);
    }
    return;
  }

  if (m.type === "pong") return;

  if (m.type === "error") {
    const msg = m.error || "error";
    rt.error = msg;
    if (m.unpaired) {
      const srv = getServer(connId);
      if (srv) { srv.token = ""; srv.deviceId = ""; srv.enabled = false; await saveState(); }
    }
    setConnState(connId, "error", msg);
    if (rt.pairWaiter) { rt.pairWaiter({ ok: false, error: msg }); rt.pairWaiter = null; }
    return;
  }

  if (m.type === "event") {
    if (m.event === "run.started" && m.chatId) {
      await markChatActive(connId, m.chatId, m.chatTitle);
    } else if (m.event === "run.finished" && m.chatId) {
      await markChatFinished(connId, m.chatId);
    } else if (m.event === "runs.sync" && Array.isArray(m.activeChatIds)) {
      await syncActiveChats(connId, m.activeChatIds);
    }
    return;
  }

  if (m.id != null && m.cmd) {
    let reply;
    try {
      const args = m.args && typeof m.args === "object" ? m.args : {};
      reply = {
        id: m.id,
        ok: true,
        result: await handle(m.cmd, args, {
          connId,
          chatId: m.chatId || args.chatId || null,
          chatTitle: m.chatTitle || args.chatTitle || "",
          groupEmoji: m.groupEmoji || args.emoji || "",
          groupColor: m.groupColor || args.color || "",
        }),
      };
    } catch (e) {
      reply = { id: m.id, ok: false, error: String(e?.message || e).slice(0, 1200) };
    }
    try { sock.send(JSON.stringify(reply)); } catch {}
  }
}

function noteLatest(connId, version) {
  const rt = getRuntime(connId);
  rt.latest = version && newer(version, chrome.runtime.getManifest().version) ? version : null;
  broadcastState();
}

async function pauseServer(connId) {
  const srv = getServer(connId);
  if (srv) { srv.enabled = false; await saveState(); }
  for (const [tabId, rec] of [...attached.entries()]) {
    if (rec.connId === connId) await detach(tabId);
  }
  const rt = getRuntime(connId);
  setConnState(connId, "paused");
  if (rt.ws) { const s = rt.ws; rt.ws = null; try { s.close(); } catch {} }
}

async function pauseAll() {
  for (const srv of servers) {
    if (srv.enabled) await pauseServer(srv.id);
  }
}

async function resumeServer(connId) {
  const srv = getServer(connId);
  if (!srv || !srv.token) return;
  srv.enabled = true;
  await saveState();
  const rt = getRuntime(connId);
  rt.error = "";
  rt.state = "off";
  await connectServer(srv);
}

async function unpairServer(connId) {
  await pauseServer(connId);
  servers = servers.filter((s) => s.id !== connId);
  runtime.delete(connId);
  await saveState();
  broadcastState();
}

async function pair(server, code, { label, name, emoji, color } = {}) {
  await ensureReady();
  const existing = getServerByOrigin(server);
  const preset = existing ? { emoji: existing.emoji, color: existing.color } : nextPreset(servers);
  const connId = existing ? existing.id : makeId();
  const draft = {
    id: connId,
    server,
    label: String(label || "").trim() || existing?.label || defaultLabel(),
    name: cleanText(name, 24) || existing?.name || "",
    customName: Boolean(cleanText(name, 24) || existing?.customName),
    emoji: String(emoji || "").trim() || preset.emoji,
    color: COLOR_HEX[color] ? color : preset.color,
  };
  if (existing) {
    if (cleanText(name, 24)) { existing.name = cleanText(name, 24); existing.customName = true; }
    if (emoji) existing.emoji = String(emoji).trim();
    if (COLOR_HEX[color]) existing.color = color;
    if (String(label || "").trim()) existing.label = String(label).trim();
    await saveState();
  }
  const rt = getRuntime(connId);
  rt.error = "";
  const done = new Promise((resolve) => {
    rt.pairWaiter = resolve;
    setTimeout(() => {
      if (rt.pairWaiter === resolve) {
        rt.pairWaiter = null;
        resolve({ ok: false, error: "no answer from the server" });
      }
    }, 15_000);
  });
  await connectServer(draft, { pairCode: String(code || ""), tempId: connId });
  return done;
}

async function confirmOrigin(origin) {
  await ensureReady();
  if (origin === (await bakedServer())) return true;
  if (servers.some((s) => s.server === origin && s.token)) return true;
  if (confirming) return false;
  return new Promise((resolve) => {
    confirming = { origin, resolve };
    chrome.windows.create({
      url: chrome.runtime.getURL(`confirm.html#${encodeURIComponent(origin)}`),
      type: "popup",
      width: 440,
      height: 320,
      focused: true,
    }, (win) => {
      const gone = (id) => {
        if (id === win?.id && confirming?.resolve === resolve) {
          confirming = null;
          resolve(false);
          chrome.windows.onRemoved.removeListener(gone);
        }
      };
      chrome.windows.onRemoved.addListener(gone);
    });
  });
}

// Keepalive + periodic cleanup + reconnect
setInterval(() => {
  for (const rt of runtime.values()) {
    if (rt.ws?.readyState === 1) {
      try { rt.ws.send(JSON.stringify({ type: "ping" })); } catch {}
    }
  }
}, 20_000);

function ensureTickAlarm() {
  chrome.alarms.get("griffin-tick", (existing) => {
    if (!existing) chrome.alarms.create("griffin-tick", { periodInMinutes: 1 });
  });
}
ensureTickAlarm();
chrome.alarms.onAlarm.addListener(async (alarm) => {
  await ensureReady();
  if (alarm?.name?.startsWith("griffin-close-")) {
    await cleanupFinishedGroups();
    return;
  }
  for (const [tabId, rec] of [...attached.entries()]) {
    if (Date.now() - rec.lastUsed > IDLE_DETACH_MS) await detach(tabId);
  }
  await pruneDeadEntries();
  await cleanupFinishedGroups();
  await connectAll();
});

chrome.runtime.onStartup.addListener(() => { ensureReady().then(connectAll); });
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await ensureReady();
  await connectAll();
  const server = await bakedServer();
  if (reason === "install" && server && !servers.some((s) => s.server === server && s.token)) {
    chrome.tabs.create({ url: `${server}/#/settings/mybrowser` });
  }
});

ensureReady().then(connectAll);

// ---- Tab groups, identity & automatic cleanup -----------------------------------------------------

const CHAT_COLORS = ["orange", "blue", "purple", "cyan", "green", "yellow", "pink", "red", "grey"];
const CHAT_EMOJIS = ["🔍", "🧪", "🧭", "🛠", "📊", "🚀", "🌐", "🧩", "⚡", "🎯", "📝", "🔬", "🛡", "📦", "💡", "🔎"];

function chatThemeOf(chatId = "", chatTitle = "") {
  const s = String(chatId || chatTitle || "chat");
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return { emoji: CHAT_EMOJIS[h % CHAT_EMOJIS.length], color: CHAT_COLORS[h % CHAT_COLORS.length] };
}

function buildGroupTitle(chatTitle = "", emoji = "🔍") {
  const em = String(emoji || "").trim() || "🔍";
  const shortChat = prefs.showChatTitle !== false ? cleanText(chatTitle, 26) : "";
  return shortChat ? `${em} ${shortChat}` : `${em} تب`;
}

function clearCloseTimer(groupId) {
  const t = closeTimers.get(groupId);
  if (t) { clearTimeout(t); closeTimers.delete(groupId); }
  chrome.alarms.clear(`griffin-close-${groupId}`).catch(() => {});
}

function scheduleCloseTimer(groupId, delayMs) {
  clearCloseTimer(groupId);
  if (delayMs < 0) return;
  const capped = Math.min(delayMs, 30 * 60_000);
  const waitMs = Math.max(50, capped);
  const timer = setTimeout(() => {
    closeTimers.delete(groupId);
    cleanupFinishedGroups().catch(() => {});
  }, waitMs);
  closeTimers.set(groupId, timer);
  // Persistent MV3 alarm so Chrome wakes the worker even if it slept past setTimeout.
  chrome.alarms.create(`griffin-close-${groupId}`, { when: Date.now() + Math.max(1000, waitMs) });
}

async function addToGroup(tabId, { connId = null, chatId = null, chatTitle = "", emoji = "", color = "" } = {}) {
  const tab = await chrome.tabs.get(tabId);
  const srv = getServer(connId) || servers[0] || null;
  const fallback = chatThemeOf(chatId, chatTitle);

  // 1) Reuse an existing managed group in this window for the same (connId, chatId)
  const existingGroups = await chrome.tabGroups.query({ windowId: tab.windowId }).catch(() => []);
  let match = null;
  if (chatId) {
    match = existingGroups.find((g) => {
      const m = managedGroups[String(g.id)];
      return m && m.connId === (srv?.id || connId) && m.chatId === chatId;
    });
  }
  // 2) If no chatId, reuse this server's active untitled group in this window
  if (!match && !chatId) {
    match = existingGroups.find((g) => {
      const m = managedGroups[String(g.id)];
      return m && m.connId === (srv?.id || connId) && !m.chatId;
    });
  }

  let groupId;
  if (match) {
    groupId = match.id;
    await chrome.tabs.group({ groupId, tabIds: [tabId] });
    const rec = managedGroups[String(groupId)] || {};
    const nextEmoji = String(emoji || "").trim() || rec.emoji || fallback.emoji;
    const nextColor = (color && COLOR_HEX[color]) ? color : (rec.color && COLOR_HEX[rec.color] ? rec.color : fallback.color);
    const nextChatTitle = chatTitle || rec.chatTitle || "";
    const nextTitle = (chatTitle || emoji) ? buildGroupTitle(nextChatTitle, nextEmoji) : (rec.title || match.title || buildGroupTitle(nextChatTitle, nextEmoji));
    if (nextTitle !== match.title || nextColor !== match.color || match.collapsed) {
      await chrome.tabGroups.update(groupId, { title: nextTitle, color: nextColor, collapsed: false }).catch(() => {});
    }
    managedGroups[String(groupId)] = {
      ...rec,
      groupId,
      connId: srv?.id || connId || rec.connId || null,
      chatId: chatId || rec.chatId || null,
      chatTitle: nextChatTitle,
      title: nextTitle,
      emoji: nextEmoji,
      color: nextColor,
      windowId: tab.windowId,
      active: true,
      finishedAt: null,
      lastUsedAt: Date.now(),
      tabIds: [...new Set([...(rec.tabIds || []), tabId])],
    };
    clearCloseTimer(groupId);
  } else {
    const nextEmoji = String(emoji || "").trim() || fallback.emoji;
    const nextColor = (color && COLOR_HEX[color]) ? color : fallback.color;
    const desiredTitle = buildGroupTitle(chatTitle, nextEmoji);
    groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId: tab.windowId } });
    await chrome.tabGroups.update(groupId, { title: desiredTitle, color: nextColor });
    managedGroups[String(groupId)] = {
      groupId,
      connId: srv?.id || connId || null,
      chatId: chatId || null,
      chatTitle: chatTitle || "",
      title: desiredTitle,
      emoji: nextEmoji,
      color: nextColor,
      windowId: tab.windowId,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      finishedAt: null,
      active: true,
      tabIds: [tabId],
    };
  }
  const opened = openedTabs[String(tabId)];
  if (opened) opened.groupId = groupId;
  await saveState();
  broadcastState();
  return groupId;
}

async function markChatActive(connId, chatId, chatTitle = "") {
  let changed = false;
  const now = Date.now();
  for (const rec of Object.values(managedGroups)) {
    if (rec.connId === connId && rec.chatId === chatId) {
      rec.active = true;
      rec.finishedAt = null;
      rec.lastUsedAt = now;
      if (chatTitle && !rec.chatTitle) {
        rec.chatTitle = chatTitle;
        rec.title = buildGroupTitle(chatTitle, rec.emoji || chatThemeOf(chatId, chatTitle).emoji);
        await chrome.tabGroups.update(rec.groupId, { title: rec.title }).catch(() => {});
      }
      clearCloseTimer(rec.groupId);
      changed = true;
    }
  }
  if (changed) { await saveState(); broadcastState(); }
}

async function syncActiveChats(connId, activeChatIds = []) {
  const activeSet = new Set(activeChatIds.filter(Boolean));
  const now = Date.now();
  const staleChatIds = new Set();
  let changed = false;
  for (const rec of Object.values(managedGroups)) {
    if (!rec || rec.connId !== connId || rec.active === false) continue;
    if (rec.chatId) {
      if (!activeSet.has(rec.chatId)) staleChatIds.add(rec.chatId);
      else rec.lastUsedAt = now;
    } else if (now - (rec.lastUsedAt || rec.createdAt || 0) >= IDLE_GROUP_MS) {
      rec.active = false;
      rec.finishedAt = now;
      changed = true;
      await chrome.tabGroups.update(rec.groupId, { collapsed: true }).catch(() => {});
      if (prefs.autoCloseMin > 0) scheduleCloseTimer(rec.groupId, prefs.autoCloseMin * 60_000);
    }
  }
  for (const cid of staleChatIds) {
    await markChatFinished(connId, cid);
  }
  if (changed) {
    await saveState();
    await cleanupFinishedGroups();
    broadcastState();
  }
}

async function markChatFinished(connId, chatId) {
  const now = Date.now();
  let changed = false;
  // Detach debugger from tabs belonging to this chat so badge & Chrome bar vanish promptly
  for (const [tabId, rec] of [...attached.entries()]) {
    if (rec.connId === connId && rec.chatId === chatId) {
      await detach(tabId);
    }
  }
  for (const rec of Object.values(managedGroups)) {
    if (rec.connId === connId && rec.chatId === chatId && rec.active !== false) {
      rec.active = false;
      rec.finishedAt = now;
      changed = true;
      // Collapse immediately so Chrome stays uncluttered even during grace period
      await chrome.tabGroups.update(rec.groupId, { collapsed: true }).catch(() => {});
      if (prefs.autoCloseMin > 0) {
        scheduleCloseTimer(rec.groupId, prefs.autoCloseMin * 60_000);
      }
    }
  }
  if (changed) {
    await saveState();
    await cleanupFinishedGroups();
    broadcastState();
  }
}

async function closeManagedGroup(groupId, { onlyOpened = true } = {}) {
  const gid = Number(groupId);
  clearCloseTimer(gid);
  const tabs = await chrome.tabs.query({ groupId: gid }).catch(() => []);
  const toClose = [];
  const toUngroup = [];
  for (const t of tabs) {
    await detach(t.id);
    if (!onlyOpened || openedTabs[String(t.id)]) toClose.push(t.id);
    else toUngroup.push(t.id);
  }
  const allGrouped = [...toUngroup, ...toClose];
  // Ungroup ALL tabs before closing them so Chrome dissolves the group instead of keeping it in Saved Tab Groups.
  if (allGrouped.length) await chrome.tabs.ungroup(allGrouped).catch(() => {});
  if (toClose.length) {
    for (const id of toClose) delete openedTabs[String(id)];
    await chrome.tabs.remove(toClose).catch(() => {});
  }
  delete managedGroups[String(gid)];
  await saveState();
  await closeEmptyGriffinWindow();
  broadcastState();
  return { groupId: gid, closedTabs: toClose, ungroupedTabs: toUngroup };
}

async function closeAllGroups({ connId = null, onlyOpened = true } = {}) {
  const liveGroups = await chrome.tabGroups.query({}).catch(() => []);
  const targets = new Set();
  for (const [gid, rec] of Object.entries(managedGroups)) {
    if (!connId || rec.connId === connId) targets.add(Number(gid));
  }
  // Also include legacy exact-"گریفین" groups when closing all
  if (!connId) {
    for (const g of liveGroups) {
      if (g.title === LEGACY_GROUP_TITLE) targets.add(g.id);
    }
  }
  const results = [];
  for (const gid of targets) {
    results.push(await closeManagedGroup(gid, { onlyOpened }));
  }
  return results;
}

async function closeEmptyGriffinWindow() {
  const { griffinWindowId } = await chrome.storage.session.get("griffinWindowId");
  if (griffinWindowId == null) return;
  try {
    const win = await chrome.windows.get(griffinWindowId, { populate: true });
    const tabs = win.tabs || [];
    if (tabs.length === 0) {
      await chrome.windows.remove(griffinWindowId).catch(() => {});
      return;
    }
    if (tabs.length === 1) {
      const u = tabs[0].url || tabs[0].pendingUrl || "";
      if (/^(about:blank|chrome:\/\/newtab\/?)$/.test(u) && !attached.has(tabs[0].id)) {
        await chrome.windows.remove(griffinWindowId).catch(() => {});
      }
    }
  } catch {
    await chrome.storage.session.remove("griffinWindowId").catch(() => {});
  }
}

async function cleanupFinishedGroups() {
  const now = Date.now();
  // Safety net: any group left "active" with no chatId, or from a disconnected server,
  // or idle past IDLE_GROUP_MS without a live run confirmation, transitions to finished.
  let transitioned = false;
  for (const rec of Object.values(managedGroups)) {
    if (!rec || rec.active === false) continue;
    const rt = rec.connId ? runtime.get(rec.connId) : null;
    const isConnected = rt?.state === "on";
    const last = rec.lastUsedAt || rec.createdAt || 0;
    const idleLong = last > 0 && (now - last) >= IDLE_GROUP_MS;
    if ((!rec.chatId && idleLong) || (!isConnected && idleLong)) {
      rec.active = false;
      rec.finishedAt = now;
      transitioned = true;
      await chrome.tabGroups.update(rec.groupId, { collapsed: true }).catch(() => {});
    }
  }
  if (transitioned) await saveState();

  const finished = Object.values(managedGroups)
    .filter((g) => g && g.active === false && g.finishedAt != null)
    .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0)); // newest first

  const toClose = new Set();
  // Enforce maxFinishedGroups
  if (prefs.maxFinishedGroups >= 0 && finished.length > prefs.maxFinishedGroups) {
    for (const g of finished.slice(prefs.maxFinishedGroups)) toClose.add(g.groupId);
  }
  // Enforce autoCloseMin (0 = immediate, -1 = manual)
  if (prefs.autoCloseMin >= 0) {
    const ttl = prefs.autoCloseMin * 60_000;
    for (const g of finished) {
      if (now - g.finishedAt >= ttl) toClose.add(g.groupId);
    }
  }
  for (const gid of toClose) {
    await closeManagedGroup(gid, { onlyOpened: true });
  }
}

async function listPopupTabsAndGroups() {
  const [groups, tabs] = await Promise.all([
    chrome.tabGroups.query({}).catch(() => []),
    chrome.tabs.query({}).catch(() => []),
  ]);
  const tabsByGroup = new Map();
  for (const t of tabs) {
    if (t.groupId >= 0) {
      const arr = tabsByGroup.get(t.groupId) || [];
      arr.push(t);
      tabsByGroup.set(t.groupId, arr);
    }
  }
  const managedGroupIds = new Set();
  const out = [];
  for (const g of groups) {
    const meta = managedGroups[String(g.id)];
    const isLegacy = !meta && g.title === LEGACY_GROUP_TITLE;
    if (!meta && !isLegacy) continue;
    managedGroupIds.add(g.id);
    const gTabs = tabsByGroup.get(g.id) || [];
    const openedCount = gTabs.filter((t) => Boolean(openedTabs[String(t.id)])).length;
    const controlledCount = gTabs.filter((t) => attached.has(t.id)).length;
    const srv = meta?.connId ? getServer(meta.connId) : null;
    let closesInSec = null;
    if (meta && !meta.active && meta.finishedAt != null && prefs.autoCloseMin >= 0) {
      closesInSec = Math.max(0, Math.round((meta.finishedAt + prefs.autoCloseMin * 60_000 - Date.now()) / 1000));
    }
    out.push({
      groupId: g.id,
      title: g.title || meta?.title || LEGACY_GROUP_TITLE,
      color: g.color || meta?.color || "orange",
      emoji: meta?.emoji || (isLegacy ? "🟠" : "🔍"),
      windowId: g.windowId,
      collapsed: Boolean(g.collapsed),
      connId: meta?.connId || null,
      serverName: srv?.name || (isLegacy ? "گروه قدیمی" : "گریفین"),
      serverUrl: srv?.server || "",
      chatId: meta?.chatId || null,
      active: isLegacy ? false : Boolean(meta?.active),
      finishedAt: meta?.finishedAt || null,
      closesInSec,
      tabCount: gTabs.length,
      openedCount,
      controlledCount,
      firstTabId: gTabs[0]?.id ?? null,
      legacy: isLegacy,
      tabs: gTabs.map((t) => {
        const rec = attached.get(t.id);
        const tabSrv = rec?.connId ? getServer(rec.connId) : srv;
        return {
          tabId: t.id,
          title: cap(t.title || t.url || "تب", 60),
          url: cap(t.url || t.pendingUrl || "", 120),
          controlled: Boolean(rec),
          openedByGriffin: Boolean(openedTabs[String(t.id)]),
          serverName: tabSrv?.name || (isLegacy ? "گروه قدیمی" : "گریفین"),
        };
      }),
    });
  }
  const ungroupedControlled = [];
  for (const t of tabs) {
    const rec = attached.get(t.id);
    if (!rec || managedGroupIds.has(t.groupId)) continue;
    const srv = rec.connId ? getServer(rec.connId) : null;
    ungroupedControlled.push({
      tabId: t.id,
      title: cap(t.title || t.url || "تب", 60),
      url: cap(t.url || t.pendingUrl || "", 120),
      connId: rec.connId || null,
      serverName: srv?.name || "گریفین",
      serverUrl: srv?.server || "",
      windowId: t.windowId,
    });
  }
  return { groups: out, ungroupedControlled };
}

// ---- Tabs, debugger, control badge & scripting fallback -------------------------------------------

const cdp = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);
const RESTRICTED = /^(chrome|edge|brave|opera|vivaldi|chrome-extension|chrome-search|devtools|view-source):/i;
const isRestrictedUrl = (url) => RESTRICTED.test(url) || /^https:\/\/chromewebstore\.google\.com/.test(url);

async function resolveTab(args = {}) {
  const ids = [args.tabId, currentTab].filter((v) => v != null);
  for (const id of ids) {
    try {
      const tab = await chrome.tabs.get(Number(id));
      currentTab = tab.id;
      return tab;
    } catch {
      if (id === args.tabId) throw new Error(`no tab ${id}: take chrome_tabs list`);
    }
  }
  const own = await griffinWindow({ create: false });
  const [tab] = own
    ? await chrome.tabs.query({ active: true, windowId: own.id })
    : await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) throw new Error("no open tab");
  currentTab = tab.id;
  return tab;
}

function friendlyAttachError(err, url) {
  const msg = String(err?.message || err);
  if (/another debugger/i.test(msg)) {
    return `DevTools خودِ کروم روی این تب باز است؛ برای کنترل/CDP کامل آن را ببندید (${url})`;
  }
  if (/cannot access/i.test(msg) || /restricted/i.test(msg)) {
    return `Chrome does not let extensions control this page (${url})`;
  }
  return msg;
}

async function ensureAttached(tabId, ctx = {}) {
  const rec = attached.get(tabId);
  if (rec) {
    rec.lastUsed = Date.now();
    if (ctx.connId) rec.connId = ctx.connId;
    if (ctx.chatId) rec.chatId = ctx.chatId;
    return rec;
  }
  const tab = await chrome.tabs.get(tabId);
  const url = tab.pendingUrl || tab.url || "";
  if (isRestrictedUrl(url)) throw new Error(`Chrome does not let extensions control this page (${url})`);
  try {
    await chrome.debugger.attach({ tabId }, PROTOCOL);
  } catch (e) {
    if (!/already attached/i.test(String(e.message)) || /another debugger/i.test(String(e.message))) {
      throw new Error(friendlyAttachError(e, url));
    }
    try { await chrome.debugger.detach({ tabId }); } catch {}
    try {
      await chrome.debugger.attach({ tabId }, PROTOCOL);
    } catch (e2) {
      throw new Error(friendlyAttachError(e2, url));
    }
  }
  const fresh = {
    lastUsed: Date.now(),
    connId: ctx.connId || servers[0]?.id || null,
    chatId: ctx.chatId || null,
    console: [],
    reported: 0,
    net: new Map(),
  };
  attached.set(tabId, fresh);
  await Promise.all(["Page.enable", "Runtime.enable", "Network.enable", "Log.enable", "Accessibility.enable"].map((m) => cdp(tabId, m).catch(() => {})));
  await cdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  await badge(tabId, true, fresh.connId);
  broadcastState();
  return fresh;
}

function cacheDetached(tabId, rec) {
  if (!rec || (!rec.console.length && !rec.net.size)) return;
  detachedCache.set(tabId, {
    console: rec.console.slice(-MAX_CONSOLE),
    net: [...rec.net.values()].slice(-MAX_REQUESTS),
    detachedAt: Date.now(),
  });
  if (detachedCache.size > MAX_DETACHED_CACHE) {
    detachedCache.delete(detachedCache.keys().next().value);
  }
}

async function detach(tabId) {
  const rec = attached.get(tabId);
  if (rec) cacheDetached(tabId, rec);
  attached.delete(tabId);
  await badge(tabId, false);
  try { await chrome.debugger.detach({ tabId }); } catch {}
  broadcastState();
}

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId == null) return;
  const rec = attached.get(source.tabId);
  if (rec) cacheDetached(source.tabId, rec);
  attached.delete(source.tabId);
  badge(source.tabId, false);
  broadcastState();
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  attached.delete(tabId);
  detachedCache.delete(tabId);
  if (currentTab === tabId) currentTab = null;
  let changed = false;
  if (openedTabs[String(tabId)]) { delete openedTabs[String(tabId)]; changed = true; }
  for (const rec of Object.values(managedGroups)) {
    if (Array.isArray(rec.tabIds) && rec.tabIds.includes(tabId)) {
      rec.tabIds = rec.tabIds.filter((id) => id !== tabId);
      changed = true;
    }
  }
  if (changed) { await saveState(); broadcastState(); }
});

chrome.tabGroups.onRemoved.addListener(async (group) => {
  clearCloseTimer(group.id);
  if (managedGroups[String(group.id)]) {
    delete managedGroups[String(group.id)];
    await saveState();
    broadcastState();
  }
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "complete" && attached.has(tabId)) {
    badge(tabId, true, attached.get(tabId)?.connId);
  }
});

// In-page badge (closed shadow root, aria-hidden so snapshots never see it)
function badgeFn(show, id, label, color) {
  let host = document.getElementById(id);
  if (!show) { if (host) host.remove(); return; }
  if (host) { host.style.visibility = ""; return; }
  host = document.createElement("div");
  host.id = id;
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "all:initial;position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483647;";
  const root = host.attachShadow({ mode: "closed" });
  const bg = color || "#f97316";
  root.innerHTML = `<style>
    .b{display:flex;align-items:center;gap:8px;padding:3px 10px 4px;background:${bg};color:#fff;font:600 12px/1.7 Vazirmatn,Tahoma,"Segoe UI",system-ui,sans-serif;border-radius:0 0 10px 10px;box-shadow:0 2px 10px rgba(0,0,0,.25);direction:rtl;white-space:nowrap;user-select:none}
    .d{width:7px;height:7px;border-radius:50%;background:#fff;animation:p 1.4s ease-in-out infinite}
    @keyframes p{50%{opacity:.3}}
    button{all:unset;cursor:pointer;background:rgba(0,0,0,.22);padding:0 8px;border-radius:6px}
    button:hover{background:rgba(0,0,0,.38)}
  </style><div class="b"><span class="d"></span><span></span><button type="button" title="توقف کنترل">توقف</button></div>`;
  root.querySelector("span:nth-of-type(2)").textContent = `${label || "گریفین"} در حال کنترل این تب است`;
  root.querySelector("button").addEventListener("click", () => chrome.runtime.sendMessage({ type: "stop" }));
  (document.body || document.documentElement).appendChild(host);
}

async function badge(tabId, show, connId = null) {
  const rec = attached.get(tabId);
  const chatId = rec?.chatId || null;
  const gMeta = Object.values(managedGroups).find((g) => g.chatId && g.chatId === chatId) || null;
  const fallback = chatThemeOf(chatId || String(tabId), gMeta?.chatTitle || "");
  const em = gMeta?.emoji || fallback.emoji;
  const color = (gMeta?.color && COLOR_HEX[gMeta.color]) || COLOR_HEX[fallback.color] || "#f97316";
  const shortTitle = gMeta?.chatTitle ? cleanText(gMeta.chatTitle, 20) : "";
  const label = shortTitle ? `${em} ${shortTitle}` : `${em} گریفین`;
  try { await chrome.scripting.executeScript({ target: { tabId }, func: badgeFn, args: [show, BADGE_ID, label, color] }); } catch {}
}

const badgeVisibility = (tabId, visible) =>
  cdp(tabId, "Runtime.evaluate", { expression: `(()=>{const b=document.getElementById(${JSON.stringify(BADGE_ID)});if(b)b.style.visibility=${visible ? "''" : "'hidden'"}})()` }).catch(() => {});

// Griffin's own window
async function griffinWindow({ create = true } = {}) {
  const { griffinWindowId } = await chrome.storage.session.get("griffinWindowId");
  if (griffinWindowId != null) {
    try { return await chrome.windows.get(griffinWindowId, { populate: true }); } catch {}
  }
  if (!create) return null;
  const win = await chrome.windows.create({ url: "about:blank", type: "normal", focused: true, state: "normal" });
  await chrome.storage.session.set({ griffinWindowId: win.id });
  return chrome.windows.get(win.id, { populate: true });
}
chrome.windows.onRemoved.addListener(async (id) => {
  const { griffinWindowId } = await chrome.storage.session.get("griffinWindowId");
  if (id === griffinWindowId) await chrome.storage.session.remove("griffinWindowId");
});

async function waitLoaded(tabId, ms = 30_000) {
  await sleep(250);
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.status === "complete") return;
    await sleep(200);
  }
}

// Scripting fallback for read-only inspection when chrome.debugger can't attach (e.g. DevTools is open)
async function execInTab(tabId, func, args = []) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args });
  return res?.result;
}

// ---- DevTools events, kept per tab ----------------------------------------------------------------

function remote(a) {
  if (!a) return "";
  if ("value" in a) return typeof a.value === "string" ? a.value : JSON.stringify(a.value);
  if (a.unserializableValue) return a.unserializableValue;
  if (a.preview?.properties) return `${a.preview.description || a.className || "Object"} {${a.preview.properties.map((p) => `${p.name}: ${p.value}`).join(", ")}${a.preview.overflow ? ", …" : ""}}`;
  return a.description || a.type || "";
}
const where = (url, line) => (url ? `${url}${line != null ? `:${line + 1}` : ""}` : undefined);

chrome.debugger.onEvent.addListener((source, method, p) => {
  const rec = attached.get(source.tabId);
  if (!rec) return;
  const log = (entry) => {
    rec.console.push({ at: new Date().toISOString(), ...entry });
    if (rec.console.length > MAX_CONSOLE) {
      rec.console.splice(0, rec.console.length - MAX_CONSOLE);
      rec.reported = Math.max(0, rec.reported - 1);
    }
  };
  if (method === "Runtime.consoleAPICalled") {
    const frame = p.stackTrace?.callFrames?.[0];
    log({ level: p.type, text: (p.args || []).map(remote).join(" ").slice(0, 2000), source: where(frame?.url, frame?.lineNumber) });
  } else if (method === "Runtime.exceptionThrown") {
    const d = p.exceptionDetails || {};
    log({ level: "exception", text: String(d.exception?.description || d.text || "").slice(0, 2000), source: where(d.url, d.lineNumber) });
  } else if (method === "Log.entryAdded") {
    const e = p.entry || {};
    log({ level: `browser.${e.level}`, text: String(e.text || "").slice(0, 2000), source: e.url });
  } else if (method === "Network.requestWillBeSent") {
    const old = rec.net.get(p.requestId);
    if (old && p.redirectResponse) {
      old.redirects = [...(old.redirects || []), { url: old.url, status: p.redirectResponse.status }];
    }
    const entry = old || { requestId: p.requestId };
    Object.assign(entry, {
      method: p.request.method,
      url: p.request.url,
      type: p.type,
      start: p.timestamp,
      at: Date.now(), // wall-clock epoch ms (p.timestamp is monotonic, NOT epoch!)
      requestHeaders: p.request.headers,
      hasPostData: Boolean(p.request.hasPostData),
      postData: postDataOf(p.request),
      initiator: p.initiator?.type,
    });
    rec.net.set(p.requestId, entry);
    if (rec.net.size > MAX_REQUESTS) rec.net.delete(rec.net.keys().next().value);
  } else if (method === "Network.responseReceived") {
    const entry = rec.net.get(p.requestId);
    if (entry) {
      Object.assign(entry, {
        status: p.response.status,
        statusText: p.response.statusText,
        mimeType: p.response.mimeType,
        responseHeaders: p.response.headers,
        remote: p.response.remoteIPAddress,
        protocol: p.response.protocol,
        fromCache: p.response.fromDiskCache || p.response.fromServiceWorker || p.response.fromPrefetchCache || undefined,
      });
    }
  } else if (method === "Network.loadingFinished") {
    const entry = rec.net.get(p.requestId);
    if (entry) Object.assign(entry, { size: p.encodedDataLength, ms: Math.round((p.timestamp - entry.start) * 1000) });
  } else if (method === "Network.loadingFailed") {
    const entry = rec.net.get(p.requestId);
    if (entry) {
      Object.assign(entry, {
        failed: true,
        errorText: p.errorText,
        canceled: p.canceled || undefined,
        blockedReason: p.blockedReason,
        ms: Math.round((p.timestamp - entry.start) * 1000),
      });
    }
    if (entry && !p.canceled) log({ level: "network", text: `${entry.method} ${entry.url} failed: ${p.errorText}${p.blockedReason ? ` (${p.blockedReason})` : ""}` });
  }
});

function postDataOf(req) {
  if (typeof req.postData === "string") return req.postData.slice(0, 16_000);
  if (!req.postDataEntries?.length) return undefined;
  try {
    const bytes = Uint8Array.from(req.postDataEntries.map((e) => atob(e.bytes || "")).join(""), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes).slice(0, 16_000);
  } catch { return undefined; }
}

function freshEvents(rec, since) {
  const out = rec.console.slice(rec.reported).filter((e) => /error|exception|network|assert/.test(e.level)).map((e) => `${e.level}: ${e.text}`.slice(0, 300));
  rec.reported = rec.console.length;
  for (const e of rec.net.values()) {
    const ts = e.at || 0;
    if (ts >= since - 50 && e.status >= 400 && e.type !== "Ping") {
      out.push(`http ${e.status}: ${e.method} ${e.url}`.slice(0, 300));
    }
  }
  return out.slice(-12);
}

// ---- Reading the page -----------------------------------------------------------------------------

const SKIP = new Set(["generic", "none", "presentation", "InlineTextBox", "LineBreak", "GenericContainer", "Ignored"]);
const PROPS = new Set(["checked", "expanded", "selected", "disabled", "focused", "required", "level", "pressed", "readonly", "invalid", "url", "modal"]);
const quote = (s) => JSON.stringify(String(s).replace(/\s+/g, " ").trim().slice(0, 200));

function renderTree(nodes, { depth, indent = 0 } = {}) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId) || nodes[0];
  const lines = [];
  const walk = (n, d) => {
    if (!n) return;
    const role = n.role?.value || "";
    const name = String(n.name?.value ?? "").trim();
    const kids = (n.childIds || []).map((id) => byId.get(id));
    if (n.ignored || role === "RootWebArea" || (SKIP.has(role) && !name)) { for (const k of kids) walk(k, d); return; }
    if (depth && d >= depth) return;
    const pad = "  ".repeat(d + indent);
    if (role === "StaticText") { if (name) lines.push(`${pad}- text: ${quote(name)}`); return; }
    let line = `${pad}- ${role}${name ? ` ${quote(name)}` : ""}`;
    const value = n.value?.value;
    if (value != null && value !== "" && String(value) !== name) line += `: ${quote(value)}`;
    for (const p of n.properties || []) {
      if (!PROPS.has(p.name)) continue;
      const v = p.value?.value;
      if (v === false || v === "false" || v == null || v === "") continue;
      if (p.name === "url") { if (role === "link") line += ` <${String(v).slice(0, 160)}>`; continue; }
      line += v === true || v === "true" ? ` [${p.name}]` : ` [${p.name}=${v}]`;
    }
    if (n.backendDOMNodeId) line += ` [ref=e${n.backendDOMNodeId}]`;
    lines.push(line);
    const onlyText = name && kids.every((k) => !k || ["StaticText", "InlineTextBox"].includes(k.role?.value));
    if (!onlyText) for (const k of kids) walk(k, d + 1);
  };
  walk(root, 0);
  return lines;
}

async function snapshot(tabId, { depth, maxChars } = {}) {
  const { nodes } = await cdp(tabId, "Accessibility.getFullAXTree", {});
  const lines = renderTree(nodes || [], { depth });
  try {
    const { frameTree } = await cdp(tabId, "Page.getFrameTree");
    const frames = [];
    const collect = (t) => { for (const c of t.childFrames || []) { frames.push(c.frame); collect(c); } };
    collect(frameTree);
    for (const f of frames.slice(0, 8)) {
      try {
        const sub = await cdp(tabId, "Accessibility.getFullAXTree", { frameId: f.id });
        const inner = renderTree(sub.nodes || [], { depth, indent: 1 });
        if (inner.length) lines.push(`- iframe ${quote(f.url)}`, ...inner);
      } catch {}
    }
  } catch {}
  let text = lines.join("\n");
  const capChars = Number(maxChars) || SNAPSHOT_CHARS;
  if (text.length > capChars) text = `${text.slice(0, capChars)}\n… [${text.length - capChars} more characters: chrome_snapshot with depth, or chrome_eval to read one part]`;
  return text;
}

async function scriptingSnapshot(tabId, maxChars = SNAPSHOT_CHARS) {
  const text = await execInTab(tabId, (badgeId) => {
    const lines = [];
    const els = document.querySelectorAll("h1,h2,h3,h4,a,button,input,select,textarea,[role=button],[role=link],p,li");
    for (const el of els) {
      if (el.id === badgeId || el.closest(`#${badgeId}`)) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const tag = el.tagName.toLowerCase();
      const txt = (el.innerText || el.value || el.getAttribute("aria-label") || el.placeholder || "").replace(/\s+/g, " ").trim().slice(0, 160);
      if (!txt && !["input", "select", "textarea"].includes(tag)) continue;
      if (tag === "a") lines.push(`- link ${JSON.stringify(txt)} <${(el.href || "").slice(0, 160)}>`);
      else if (tag === "button" || el.getAttribute("role") === "button") lines.push(`- button ${JSON.stringify(txt)}`);
      else if (["input", "textarea", "select"].includes(tag)) lines.push(`- ${tag} ${JSON.stringify(el.name || el.id || el.type || "")}: ${JSON.stringify(el.value || "")}`);
      else lines.push(`- ${tag}: ${JSON.stringify(txt)}`);
      if (lines.length > 350) break;
    }
    return lines.join("\n");
  }, [BADGE_ID]);
  const capChars = Number(maxChars) || SNAPSHOT_CHARS;
  return cap(String(text || ""), capChars);
}

async function pageState(tabId, { withSnapshot = true, depth, maxChars, since = Date.now() } = {}) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return { tabId, closed: true };
  const out = { tabId, url: tab.url, title: tab.title, ...(tab.status !== "complete" ? { loading: true } : {}) };
  const rec = attached.get(tabId);
  if (rec) {
    const events = freshEvents(rec, since);
    if (events.length) out.events = events;
  }
  if (withSnapshot && rec) {
    out.snapshot = await snapshot(tabId, { depth, maxChars }).catch((e) => `(snapshot failed: ${e.message})`);
  }
  return out;
}

// ---- Acting on the page ---------------------------------------------------------------------------

async function call(tabId, objectId, fn, args = []) {
  const r = await cdp(tabId, "Runtime.callFunctionOn", { objectId, functionDeclaration: String(fn), arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "script error");
  return r.result?.value;
}

async function resolveRef(tabId, ref) {
  const id = Number(String(ref || "").replace(/^\[?(ref=)?e?/, "").replace(/\]$/, ""));
  if (!id) throw new Error("ref is like e123 (from chrome_snapshot)");
  try {
    const { object } = await cdp(tabId, "DOM.resolveNode", { backendNodeId: id });
    return object.objectId;
  } catch {
    await cdp(tabId, "DOM.getDocument", { depth: 0 }).catch(() => {});
    try { const { object } = await cdp(tabId, "DOM.resolveNode", { backendNodeId: id }); return object.objectId; } catch {}
    throw new Error(`ref ${ref} is gone (the page changed): take a new chrome_snapshot`);
  }
}

async function findByText(tabId, text) {
  const r = await cdp(tabId, "Runtime.evaluate", {
    expression: `(() => { const want = ${JSON.stringify(String(text))}.toLowerCase(); const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const all = [...document.querySelectorAll("a,button,[role=button],[role=link],[role=menuitem],[role=tab],[role=option],input[type=submit],input[type=button],label,summary,li,td,span,div,p,h1,h2,h3,h4")];
      const hits = all.filter((e) => vis(e) && ((e.innerText || e.value || "").toLowerCase().includes(want) || (e.getAttribute("aria-label") || "").toLowerCase().includes(want)));
      const score = (e) => (e.matches("a,button,[role=button],[role=link],[role=menuitem],[role=tab],[role=option],input,summary,label") ? 0 : 1e6) + (e.innerText || "").length;
      hits.sort((a, b) => score(a) - score(b)); return hits[0] || null; })()`,
  });
  if (!r.result?.objectId) throw new Error(`no visible element with the text «${text}»`);
  return r.result.objectId;
}

async function point(tabId, objectId) {
  const p = await call(tabId, objectId, function (badgeId) {
    const el = this.nodeType === 1 ? this : this.parentElement;
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    let x = r.left + r.width / 2;
    let y = r.top + r.height / 2;
    let win = el.ownerDocument.defaultView;
    while (win && win.frameElement) {
      const f = win.frameElement.getBoundingClientRect();
      x += f.left + win.frameElement.clientLeft;
      y += f.top + win.frameElement.clientTop;
      win = win.parent;
    }
    const b = document.getElementById(badgeId);
    if (b) b.style.visibility = "hidden";
    return { x, y, w: r.width, h: r.height };
  }, [BADGE_ID]);
  if (!p || (p.w === 0 && p.h === 0)) throw new Error("the element is not visible on the page");
  return p;
}

const mouse = (tabId, type, x, y, extra = {}) => cdp(tabId, "Input.dispatchMouseEvent", { type, x, y, ...extra });

async function click(tabId, objectId, { button = "left", double = false } = {}) {
  const { x, y } = await point(tabId, objectId);
  const buttons = { left: 1, right: 2, middle: 4 }[button] || 1;
  await mouse(tabId, "mouseMoved", x, y, { button: "none" });
  await mouse(tabId, "mousePressed", x, y, { button, buttons, clickCount: 1 });
  await mouse(tabId, "mouseReleased", x, y, { button, buttons: 0, clickCount: 1 });
  if (double) {
    await mouse(tabId, "mousePressed", x, y, { button, buttons, clickCount: 2 });
    await mouse(tabId, "mouseReleased", x, y, { button, buttons: 0, clickCount: 2 });
  }
  await badgeVisibility(tabId, true);
}

const KEYS = {
  Enter: [13, "Enter", "\r"], Tab: [9, "Tab"], Escape: [27, "Escape"], Backspace: [8, "Backspace"], Delete: [46, "Delete"],
  ArrowUp: [38, "ArrowUp"], ArrowDown: [40, "ArrowDown"], ArrowLeft: [37, "ArrowLeft"], ArrowRight: [39, "ArrowRight"],
  Home: [36, "Home"], End: [35, "End"], PageUp: [33, "PageUp"], PageDown: [34, "PageDown"], Space: [32, "Space", " "], " ": [32, "Space", " "],
  F5: [116, "F5"], F12: [123, "F12"],
};
const MODS = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Command: 4, Cmd: 4, Shift: 8 };
const EDIT_COMMANDS = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo", y: "redo" };

async function press(tabId, chord) {
  const parts = String(chord).split("+").filter(Boolean);
  const keyName = parts.pop() || chord;
  let modifiers = 0;
  for (const m of parts) { if (!MODS[m]) throw new Error(`unknown modifier ${m}`); modifiers |= MODS[m]; }
  let def = KEYS[keyName];
  if (!def && keyName.length === 1) {
    const up = keyName.toUpperCase();
    def = [up.charCodeAt(0), /[A-Z]/.test(up) ? `Key${up}` : /[0-9]/.test(up) ? `Digit${up}` : "", keyName];
  }
  if (!def) throw new Error(`unknown key ${keyName}`);
  const [vk, code, text] = def;
  const ctrlish = modifiers & (2 | 4);
  const command = ctrlish && EDIT_COMMANDS[keyName.toLowerCase()];
  const key = keyName === "Space" ? " " : keyName;
  await cdp(tabId, "Input.dispatchKeyEvent", { type: text && !ctrlish ? "keyDown" : "rawKeyDown", modifiers, key, code, windowsVirtualKeyCode: vk, ...(text && !ctrlish ? { text, unmodifiedText: text } : {}), ...(command ? { commands: [command] } : {}) });
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", modifiers, key, code, windowsVirtualKeyCode: vk });
}

async function settle(tabId) {
  await sleep(300);
  await waitLoaded(tabId, 10_000);
}

async function typeInto(tabId, objectId, { text = "", append = false, submit = false }) {
  const focused = await call(tabId, objectId, function (append) {
    const el = this.nodeType === 1 ? this : this.parentElement;
    el.scrollIntoView({ block: "center", behavior: "instant" });
    el.focus();
    if (append) {
      if (typeof el.setSelectionRange === "function") { try { const n = el.value.length; el.setSelectionRange(n, n); } catch {} }
    } else if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) {
      try { el.select(); } catch { document.execCommand("selectAll"); }
    } else if (el.isContentEditable) {
      const r = document.createRange(); r.selectNodeContents(el);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    }
    return document.activeElement === el || el.contains(document.activeElement);
  }, [append]);
  if (!focused) throw new Error("could not focus that element (is it a field?)");
  if (text === "" && !append) await press(tabId, "Delete");
  else if (text) await cdp(tabId, "Input.insertText", { text });
  if (submit) { await press(tabId, "Enter"); await settle(tabId); }
}

// ---- Debugging helpers ----------------------------------------------------------------------------

const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token|x-xsrf-token)$/i;
const SECRET_FIELD = /pass|token|secret|otp|pin$|cvv|card|auth|session|sid$|cookie/i;
const maskHeaders = (h) => (h ? Object.fromEntries(Object.entries(h).map(([k, v]) => [k, SECRET_HEADER.test(k) ? "[masked]" : v])) : undefined);
function maskBody(body) {
  if (!body) return body;
  try {
    const walk = (v) => (Array.isArray(v) ? v.map(walk) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_FIELD.test(k) ? "[masked]" : walk(x)])) : v);
    return JSON.stringify(walk(JSON.parse(body)));
  } catch {}
  if (/^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(body)) {
    return body.split("&").map((pair) => { const [k] = pair.split("="); return SECRET_FIELD.test(decodeURIComponent(k)) ? `${k}=[masked]` : pair; }).join("&");
  }
  return body;
}
const brief = (e) => ({
  requestId: e.requestId,
  method: e.method,
  url: cap(e.url, 300),
  type: e.type,
  status: e.status,
  ms: e.ms,
  size: e.size,
  ...(e.failed ? { failed: e.errorText || true } : {}),
  ...(e.fromCache ? { cache: true } : {}),
  ...(e.redirects ? { redirects: e.redirects.length } : {}),
  ...(e.source ? { source: e.source } : {}),
});

async function resourceTimingEntries(tabId, useScripting = false) {
  const fn = () => {
    const nav = performance.getEntriesByType("navigation").map((e) => ({
      method: "GET",
      url: e.name,
      type: "document",
      status: e.responseStatus || undefined,
      ms: Math.round(e.duration || 0),
      size: e.transferSize || 0,
      protocol: e.nextHopProtocol || undefined,
      source: "resource-timing",
    }));
    const res = performance.getEntriesByType("resource").map((e) => ({
      method: "GET",
      url: e.name,
      type: e.initiatorType || "other",
      status: e.responseStatus || undefined,
      ms: Math.round(e.duration || 0),
      size: e.transferSize || 0,
      protocol: e.nextHopProtocol || undefined,
      source: "resource-timing",
    }));
    return [...nav, ...res];
  };
  try {
    if (useScripting) return (await execInTab(tabId, fn)) || [];
    const r = await cdp(tabId, "Runtime.evaluate", { expression: `(${fn.toString()})()`, returnByValue: true });
    return Array.isArray(r.result?.value) ? r.result.value : [];
  } catch {
    return (await execInTab(tabId, fn).catch(() => [])) || [];
  }
}

async function readStorage(tabId, useScripting = false) {
  const fn = (secretPattern) => {
    const re = new RegExp(secretPattern, "i");
    const dump = (store) => {
      const out = {};
      try {
        for (let i = 0; i < store.length && i < 100; i += 1) {
          const k = store.key(i);
          if (!k) continue;
          const v = String(store.getItem(k) ?? "");
          out[k] = re.test(k) ? "[masked]" : (v.length > 300 ? `${v.slice(0, 300)}…` : v);
        }
      } catch {}
      return out;
    };
    const cookieNames = [];
    try {
      for (const part of String(document.cookie || "").split(";")) {
        const name = part.split("=")[0]?.trim();
        if (name) cookieNames.push(name);
      }
    } catch {}
    return { origin: location.origin, localStorage: dump(localStorage), sessionStorage: dump(sessionStorage), cookieNames };
  };
  const pat = SECRET_FIELD.source;
  if (useScripting) return execInTab(tabId, fn, [pat]);
  const r = await cdp(tabId, "Runtime.evaluate", { expression: `(${fn.toString()})(${JSON.stringify(pat)})`, returnByValue: true });
  return r.result?.value || null;
}

// ---- Popup / extension messaging ------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    await ensureReady();
    const fromExtension = sender.id === chrome.runtime.id && String(sender.url || "").startsWith(chrome.runtime.getURL(""));
    if (msg.type === "pageHello" || msg.type === "pagePair") {
      const origin = sender.origin || new URL(sender.url).origin;
      const srv = getServerByOrigin(origin);
      const here = Boolean(srv?.token);
      const rt = srv ? getRuntime(srv.id) : null;
      if (msg.type === "pageHello") {
        return {
          version: chrome.runtime.getManifest().version,
          paired: here,
          state: here ? rt.state : null,
          label: srv?.label || defaultLabel(),
          name: srv?.name || friendlyNameFromServer(origin),
          emoji: srv?.emoji || "🦅",
          color: srv?.color || "orange",
          serverCount: servers.length,
        };
      }
      if (here && rt.state === "on") return { ok: true, label: srv.label, name: srv.name };
      if (!(await confirmOrigin(origin))) return { ok: false, error: "not confirmed" };
      return pair(checkServer(origin), msg.code, { label: srv?.label, name: srv?.name });
    }
    if (msg.type === "stop" && sender.tab) {
      const rec = attached.get(sender.tab.id);
      if (rec?.connId) await pauseServer(rec.connId);
      else await pauseAll();
      return { ok: true };
    }
    if (!fromExtension) return { ok: false };

    if (msg.type === "confirmAnswer") {
      if (confirming) { const { resolve } = confirming; confirming = null; resolve(Boolean(msg.yes)); }
      return { ok: true };
    }
    if (msg.type === "status") {
      const [allowedIncognito, allowedFileUrls, tabInfo, bakedUrl] = await Promise.all([
        chrome.extension.isAllowedIncognitoAccess().catch(() => false),
        chrome.extension.isAllowedFileSchemeAccess().catch(() => false),
        listPopupTabsAndGroups(),
        bakedServer(),
      ]);
      const { groups, ungroupedControlled } = tabInfo;
      const list = servers.map((s) => {
        const rt = getRuntime(s.id);
        const tabCount = [...attached.values()].filter((r) => r.connId === s.id).length;
        const groupCount = groups.filter((g) => g.connId === s.id).length;
        return {
          id: s.id,
          server: s.server,
          name: s.name,
          emoji: s.emoji,
          color: s.color,
          label: s.label,
          enabled: s.enabled,
          paired: Boolean(s.token),
          state: rt.state,
          error: rt.error,
          latest: rt.latest,
          lastConnectedAt: rt.lastConnectedAt || s.lastConnectedAt,
          controlledTabs: tabCount,
          groupCount,
        };
      });
      return {
        version: chrome.runtime.getManifest().version,
        extensionId: chrome.runtime.id,
        defaultServer: bakedUrl,
        defaultLabel: defaultLabel(),
        servers: list,
        groups,
        ungroupedControlled,
        prefs,
        controlled: attached.size,
        allowedIncognito,
        allowedFileUrls,
        // Legacy fields for any older caller
        state: list.find((s) => s.state === "on")?.state || list[0]?.state || "off",
        paired: list.some((s) => s.paired),
        latest: list.find((s) => s.latest)?.latest || null,
        presets: SERVER_PRESETS,
        colorHex: COLOR_HEX,
      };
    }
    if (msg.type === "pair") {
      let server;
      try { server = checkServer(msg.server); } catch (e) { return { ok: false, error: `آدرس نامعتبر است: ${e.message}` }; }
      return pair(server, msg.code, { label: msg.label, name: msg.name, emoji: msg.emoji, color: msg.color });
    }
    if (msg.type === "updateServer") {
      const srv = getServer(msg.id);
      if (!srv) return { ok: false, error: "سرور پیدا نشد" };
      if (msg.name != null) { srv.name = cleanText(msg.name, 24) || friendlyNameFromServer(srv.server); srv.customName = true; }
      if (msg.label != null) srv.label = cleanText(msg.label, 40) || defaultLabel();
      await saveState();
      broadcastState();
      return { ok: true };
    }
    if (msg.type === "detachTab") {
      await detach(Number(msg.tabId));
      return { ok: true };
    }
    if (msg.type === "focusTab") {
      const tab = await chrome.tabs.get(Number(msg.tabId)).catch(() => null);
      if (tab) {
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      return { ok: true };
    }
    if (msg.type === "pause") { if (msg.id) await pauseServer(msg.id); else await pauseAll(); return { ok: true }; }
    if (msg.type === "resume") { if (msg.id) await resumeServer(msg.id); else await connectAll(); return { ok: true }; }
    if (msg.type === "unpair") { if (msg.id) await unpairServer(msg.id); return { ok: true }; }
    if (msg.type === "savePrefs") {
      const p = msg.prefs || {};
      if (typeof p.autoCloseMin === "number") prefs.autoCloseMin = p.autoCloseMin;
      if (typeof p.maxFinishedGroups === "number") prefs.maxFinishedGroups = p.maxFinishedGroups;
      if (typeof p.showChatTitle === "boolean") prefs.showChatTitle = p.showChatTitle;
      await saveState();
      await cleanupFinishedGroups();
      broadcastState();
      return { ok: true, prefs };
    }
    if (msg.type === "closeGroup") {
      const r = await closeManagedGroup(msg.groupId, { onlyOpened: msg.onlyOpened !== false });
      return { ok: true, ...r };
    }
    if (msg.type === "closeAllGroups") {
      const r = await closeAllGroups({ connId: msg.connId || null, onlyOpened: msg.onlyOpened !== false });
      return { ok: true, closed: r.length };
    }
    if (msg.type === "focusGroup") {
      const gid = Number(msg.groupId);
      const tabs = await chrome.tabs.query({ groupId: gid }).catch(() => []);
      if (tabs.length) {
        await chrome.tabGroups.update(gid, { collapsed: false }).catch(() => {});
        await chrome.tabs.update(tabs[0].id, { active: true });
        await chrome.windows.update(tabs[0].windowId, { focused: true });
      }
      return { ok: true };
    }
    if (msg.type === "openExtensionsPage") {
      await chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
      return { ok: true };
    }
    return { ok: false };
  })().then(reply, (e) => reply({ ok: false, error: String(e?.message || e) }));
  return true;
});

// ---- The commands ---------------------------------------------------------------------------------

async function handle(cmd, a, ctx = {}) {
  await ensureReady();
  const connId = ctx.connId || servers[0]?.id || null;
  const chatId = ctx.chatId || a.chatId || null;
  const chatTitle = ctx.chatTitle || a.chatTitle || "";

  if (cmd === "tabs.list") {
    const [wins, groups, allowedIncognito, allowedFileUrls] = await Promise.all([
      chrome.windows.getAll({ populate: true }),
      chrome.tabGroups.query({}),
      chrome.extension.isAllowedIncognitoAccess().catch(() => false),
      chrome.extension.isAllowedFileSchemeAccess().catch(() => false),
    ]);
    const own = (await chrome.storage.session.get("griffinWindowId")).griffinWindowId;
    return {
      current: currentTab,
      griffinWindowId: own ?? null,
      access: { incognito: allowedIncognito, fileUrls: allowedFileUrls },
      windows: wins.map((w) => ({
        windowId: w.id,
        ...(w.id === own ? { griffin: true } : {}),
        focused: w.focused || undefined,
        incognito: w.incognito || undefined,
        tabs: (w.tabs || []).map((t) => ({
          tabId: t.id,
          index: t.index,
          title: cap(t.title, 120),
          url: cap(t.url || t.pendingUrl, 200),
          ...(t.active ? { active: true } : {}),
          ...(t.groupId >= 0 ? { groupId: t.groupId } : {}),
          ...(attached.has(t.id) ? { controlled: true } : {}),
          ...(openedTabs[String(t.id)] ? { openedByGriffin: true } : {}),
          ...(t.pinned ? { pinned: true } : {}),
          ...(t.status !== "complete" ? { status: t.status } : {}),
        })),
      })),
      groups: groups.map((g) => {
        const meta = managedGroups[String(g.id)];
        return {
          groupId: g.id,
          title: g.title,
          color: g.color,
          windowId: g.windowId,
          ...(g.collapsed ? { collapsed: true } : {}),
          ...(meta ? { griffin: true, active: Boolean(meta.active), chatId: meta.chatId || undefined } : {}),
        };
      }),
    };
  }

  if (cmd === "tabs.history") {
    const query = String(a.query || a.text || "");
    const limit = Math.min(Math.max(Number(a.limit) || 30, 1), 100);
    const startTime = a.hours ? Date.now() - Number(a.hours) * 3_600_000 : Date.now() - 7 * 24 * 3_600_000;
    const items = await chrome.history.search({ text: query, maxResults: limit, startTime });
    return {
      count: items.length,
      items: items.map((i) => ({
        url: cap(i.url, 300),
        title: cap(i.title, 160),
        lastVisitTime: i.lastVisitTime ? new Date(i.lastVisitTime).toISOString() : undefined,
        visitCount: i.visitCount,
      })),
    };
  }

  if (cmd === "tabs.recent") {
    const limit = Math.min(Math.max(Number(a.limit) || 25, 1), 25);
    const sessions = await chrome.sessions.getRecentlyClosed({ maxResults: limit });
    return {
      count: sessions.length,
      items: sessions.map((s) => {
        if (s.tab) {
          return { type: "tab", sessionId: s.tab.sessionId, title: cap(s.tab.title, 160), url: cap(s.tab.url, 300), lastModified: s.lastModified ? new Date(s.lastModified * 1000).toISOString() : undefined };
        }
        return {
          type: "window",
          sessionId: s.window?.sessionId,
          lastModified: s.lastModified ? new Date(s.lastModified * 1000).toISOString() : undefined,
          tabs: (s.window?.tabs || []).slice(0, 10).map((t) => ({ title: cap(t.title, 120), url: cap(t.url, 240) })),
        };
      }),
    };
  }

  if (cmd === "tabs.downloads") {
    const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 50);
    const items = await chrome.downloads.search({
      ...(a.query ? { query: [String(a.query)] } : {}),
      limit,
      orderBy: ["-startTime"],
    });
    return {
      count: items.length,
      items: items.map((d) => ({
        id: d.id,
        filename: d.filename,
        url: cap(d.url, 240),
        state: d.state,
        mime: d.mime,
        totalBytes: d.totalBytes,
        startTime: d.startTime,
      })),
    };
  }

  if (cmd === "tabs.closeGroup") {
    if (a.groupId == null) throw new Error("give groupId (from chrome_tabs list)");
    return closeManagedGroup(a.groupId, { onlyOpened: a.onlyOpened !== false });
  }

  if (cmd === "tabs.closeAllGroups") {
    return { closed: await closeAllGroups({ connId: a.all ? null : connId, onlyOpened: a.onlyOpened !== false }) };
  }

  if (cmd === "tabs.done") {
    if (a.groupId != null) {
      await markChatFinished(connId, managedGroups[String(a.groupId)]?.chatId || chatId);
      if (a.closeNow) return closeManagedGroup(a.groupId, { onlyOpened: true });
      return { done: true, groupId: Number(a.groupId) };
    }
    await markChatFinished(connId, chatId);
    return { done: true, chatId };
  }

  if (cmd === "tabs.open") {
    const url = String(a.url || "");
    if (!/^https?:\/\//i.test(url)) throw new Error("url must start with http:// or https://");
    const since = Date.now();
    let tab;
    if (a.windowId) {
      tab = await chrome.tabs.create({ url: "about:blank", active: a.active !== false, windowId: a.windowId });
    } else if (a.ownWindow === false) {
      const own = (await chrome.storage.session.get("griffinWindowId")).griffinWindowId;
      const last = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
      const others = (await chrome.windows.getAll({ windowTypes: ["normal"] })).filter((w) => w.id !== own);
      const target = last && last.id !== own ? last : others[0];
      tab = target
        ? await chrome.tabs.create({ url: "about:blank", active: a.active !== false, windowId: target.id })
        : (await chrome.windows.create({ url: "about:blank" })).tabs[0];
    } else {
      const win = await griffinWindow();
      const blank = win.tabs.length === 1 && /^(about:blank|chrome:\/\/newtab\/?)$/.test(win.tabs[0].url || win.tabs[0].pendingUrl || "") ? win.tabs[0] : null;
      tab = blank || await chrome.tabs.create({ url: "about:blank", active: a.active !== false, windowId: win.id });
      if (blank && /^chrome:/.test(blank.url || blank.pendingUrl || "")) await chrome.tabs.update(blank.id, { url: "about:blank" });
    }
    currentTab = tab.id;
    openedTabs[String(tab.id)] = { connId, chatId, groupId: null, windowId: tab.windowId, openedAt: Date.now() };
    await saveState();
    if (a.group !== false) await addToGroup(tab.id, { connId, chatId, chatTitle, emoji: a.emoji || ctx.groupEmoji || "", color: a.color || ctx.groupColor || "" }).catch(() => {});
    let status = null;
    let error;
    try {
      const rec = await ensureAttached(tab.id, { connId, chatId });
      const nav = await cdp(tab.id, "Page.navigate", { url });
      error = nav.errorText;
      await waitLoaded(tab.id);
      status = rec.net.get(nav.loaderId)?.status ?? null;
    } catch (e) {
      if (/Chrome does not let/.test(e.message)) throw e;
      await chrome.tabs.update(tab.id, { url });
      await waitLoaded(tab.id);
      await ensureAttached(tab.id, { connId, chatId }).catch(() => {});
    }
    return { status, ...(error ? { error } : {}), ...(await pageState(tab.id, { since, maxChars: a.maxChars })) };
  }

  if (cmd === "tabs.window") {
    const win = await griffinWindow();
    const ids = (a.tabIds || (a.tabId != null ? [a.tabId] : [])).map(Number);
    if (ids.length) {
      await chrome.tabs.move(ids, { windowId: win.id, index: -1 });
      for (const id of ids) await addToGroup(id, { connId, chatId, chatTitle, emoji: a.emoji || ctx.groupEmoji || "", color: a.color || ctx.groupColor || "" }).catch(() => {});
      const blank = win.tabs.find((t) => t.url === "about:blank" && !ids.includes(t.id));
      if (blank && win.tabs.length === 1) await chrome.tabs.remove(blank.id).catch(() => {});
      await chrome.tabs.update(ids[ids.length - 1], { active: true });
      currentTab = ids[ids.length - 1];
    }
    if (a.active !== false) await chrome.windows.update(win.id, { focused: true });
    const now = await chrome.windows.get(win.id, { populate: true });
    return { windowId: now.id, tabs: now.tabs.map((t) => ({ tabId: t.id, title: t.title, url: t.url, ...(t.active ? { active: true } : {}) })) };
  }

  if (cmd === "tabs.close") {
    const ids = (a.tabIds?.length ? a.tabIds : [a.tabId ?? (await resolveTab(a)).id]).map(Number);
    for (const id of ids) {
      attached.delete(id);
      detachedCache.delete(id);
      delete openedTabs[String(id)];
    }
    // Ungroup before closing so Chrome does not leave a ghost group in Saved Tab Groups.
    await chrome.tabs.ungroup(ids).catch(() => {});
    await chrome.tabs.remove(ids);
    await saveState();
    await closeEmptyGriffinWindow();
    broadcastState();
    return { closed: ids };
  }

  if (cmd === "tabs.group" || cmd === "tabs.ungroup" || cmd === "tabs.move") {
    const ids = (a.tabIds?.length ? a.tabIds : [(await resolveTab(a)).id]).map(Number);
    if (cmd === "tabs.ungroup") { await chrome.tabs.ungroup(ids); return { ungrouped: ids }; }
    if (cmd === "tabs.move") {
      const moved = await chrome.tabs.move(ids, { index: a.index ?? -1, ...(a.windowId ? { windowId: a.windowId } : {}) });
      return { moved: [].concat(moved).map((t) => ({ tabId: t.id, index: t.index, windowId: t.windowId })) };
    }
    const fallback = chatThemeOf(chatId, chatTitle);
    const groupEmoji = String(a.emoji || ctx.groupEmoji || "").trim() || fallback.emoji;
    const groupColor = (a.color && COLOR_HEX[a.color]) ? a.color : ((ctx.groupColor && COLOR_HEX[ctx.groupColor]) ? ctx.groupColor : fallback.color);
    const groupId = await chrome.tabs.group({ tabIds: ids, ...(a.groupId != null ? { groupId: a.groupId } : {}) });
    const patch = {
      ...(a.title != null ? { title: a.title } : (!a.groupId ? { title: buildGroupTitle(chatTitle, groupEmoji) } : {})),
      ...(a.color ? { color: a.color } : (!a.groupId ? { color: groupColor } : {})),
      ...(a.collapsed != null ? { collapsed: a.collapsed } : {}),
    };
    const group = Object.keys(patch).length ? await chrome.tabGroups.update(groupId, patch) : await chrome.tabGroups.get(groupId);
    const existing = managedGroups[String(groupId)] || {};
    managedGroups[String(groupId)] = {
      ...existing,
      groupId,
      connId,
      chatId,
      chatTitle,
      title: group.title,
      emoji: groupEmoji,
      color: group.color,
      windowId: group.windowId,
      createdAt: existing.createdAt || Date.now(),
      lastUsedAt: Date.now(),
      active: true,
      finishedAt: null,
      tabIds: [...new Set([...(existing.tabIds || []), ...ids])],
    };
    await saveState();
    broadcastState();
    return { groupId, title: group.title, color: group.color, tabIds: ids };
  }

  if (cmd === "tabs.detach") {
    const tab = await resolveTab(a);
    await detach(tab.id);
    return { detached: tab.id };
  }

  const tab = await resolveTab(a);
  const tabId = tab.id;

  if (cmd === "tabs.activate") {
    await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return pageState(tabId, { withSnapshot: false });
  }

  if (cmd === "tabs.navigate") {
    const since = Date.now();
    const rec = await ensureAttached(tabId, { connId, chatId });
    if (a.go === "back") await chrome.tabs.goBack(tabId);
    else if (a.go === "forward") await chrome.tabs.goForward(tabId);
    else if (a.go === "reload") await chrome.tabs.reload(tabId);
    else {
      if (!/^https?:\/\//i.test(String(a.url || ""))) throw new Error("url must start with http:// or https://, or give go");
      const nav = await cdp(tabId, "Page.navigate", { url: a.url });
      await waitLoaded(tabId);
      return { status: rec.net.get(nav.loaderId)?.status ?? null, ...(nav.errorText ? { error: nav.errorText } : {}), ...(await pageState(tabId, { since, maxChars: a.maxChars })) };
    }
    await waitLoaded(tabId);
    return pageState(tabId, { since, maxChars: a.maxChars });
  }

  // Read-only commands that can work via chrome.scripting fallback even when DevTools is already open!
  if (cmd === "debug.frames") {
    const webFrames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => []);
    let cdpFrames = [];
    try {
      await ensureAttached(tabId, { connId, chatId });
      const { frameTree } = await cdp(tabId, "Page.getFrameTree");
      const collect = (t, parent = null) => {
        if (!t?.frame) return;
        cdpFrames.push({ frameId: t.frame.id, parentId: parent, url: t.frame.url, name: t.frame.name || undefined, securityOrigin: t.frame.securityOrigin });
        for (const c of t.childFrames || []) collect(c, t.frame.id);
      };
      collect(frameTree);
    } catch {}
    return {
      tabId,
      url: tab.url,
      frames: webFrames?.length
        ? webFrames.map((f) => ({ frameId: f.frameId, parentFrameId: f.parentFrameId, url: cap(f.url, 300), crossOrigin: f.frameId !== 0 && !f.url?.startsWith(new URL(tab.url || "http://x").origin) }))
        : cdpFrames,
      ...(cdpFrames.length ? { cdpFrames } : {}),
    };
  }

  if (cmd === "debug.console" && !attached.has(tabId) && detachedCache.has(tabId)) {
    const cached = detachedCache.get(tabId);
    const limit = Number(a.limit) || 100;
    const items = cached.console.filter((e) => !a.errorsOnly || /error|exception|network|assert/.test(e.level)).filter((e) => !a.filter || e.text.includes(a.filter)).slice(-limit);
    return { tabId, url: tab.url, detached: true, count: items.length, console: items };
  }

  // Try attaching CDP; for read-only inspection commands allow scripting fallback when DevTools blocks attach
  let rec = null;
  let attachErr = null;
  const CAN_FALLBACK = new Set(["page.snapshot", "page.eval", "debug.network", "debug.performance", "debug.dom", "debug.storage"]);
  try {
    rec = await ensureAttached(tabId, { connId, chatId });
  } catch (e) {
    attachErr = e;
    if (!CAN_FALLBACK.has(cmd) || isRestrictedUrl(tab.pendingUrl || tab.url || "")) throw e;
  }

  const useScripting = !rec;
  const since = Date.now();
  const after = (extra = {}) =>
    a.snapshot === false
      ? pageState(tabId, { withSnapshot: false, since }).then((s) => ({ ...extra, ...s }))
      : pageState(tabId, { since, maxChars: a.maxChars }).then((s) => ({ ...extra, ...s }));

  switch (cmd) {
    case "page.snapshot":
      if (useScripting) {
        return { tabId, url: tab.url, title: tab.title, fallback: "scripting", note_attach: attachErr?.message, snapshot: await scriptingSnapshot(tabId, a.maxChars) };
      }
      return pageState(tabId, { depth: a.depth, maxChars: a.maxChars, since: 0 });
    case "page.click": {
      const obj = a.ref ? await resolveRef(tabId, a.ref) : a.text ? await findByText(tabId, a.text) : null;
      if (!obj) throw new Error("give ref (from chrome_snapshot) or text");
      await click(tabId, obj, { button: a.button, double: a.double });
      await settle(tabId);
      return after();
    }
    case "page.hover": {
      const { x, y } = await point(tabId, await resolveRef(tabId, a.ref));
      await mouse(tabId, "mouseMoved", x, y, { button: "none" });
      await badgeVisibility(tabId, true);
      await sleep(300);
      return after();
    }
    case "page.type": {
      if (!a.ref) throw new Error("give ref of the field (from chrome_snapshot)");
      await typeInto(tabId, await resolveRef(tabId, a.ref), { text: String(a.text ?? ""), append: a.append, submit: a.submit });
      return after();
    }
    case "page.select": {
      const chosen = await call(tabId, await resolveRef(tabId, a.ref), function (values) {
        if (this.tagName !== "SELECT") throw new Error("not a <select>: click it and pick the option instead");
        const chosen = [];
        for (const o of this.options) {
          const hit = values.includes(o.value) || values.includes(o.label) || values.includes(o.textContent.trim());
          if (this.multiple) o.selected = hit;
          else if (hit && !chosen.length) o.selected = true;
          if (hit && (this.multiple || chosen.length === 0)) chosen.push(o.value);
        }
        if (!chosen.length) throw new Error("no option matches");
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
        return chosen;
      }, [(a.values || []).map(String)]);
      return after({ selected: chosen });
    }
    case "page.press": {
      if (!a.key) throw new Error("give key, e.g. Enter or Control+A");
      await press(tabId, a.key);
      await settle(tabId);
      return after();
    }
    case "page.scroll": {
      if (a.ref) await call(tabId, await resolveRef(tabId, a.ref), function () { (this.nodeType === 1 ? this : this.parentElement).scrollIntoView({ block: "center", behavior: "instant" }); });
      else {
        const { result } = await cdp(tabId, "Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true });
        const [w, h] = result.value;
        await mouse(tabId, "mouseWheel", w / 2, h / 2, { deltaX: 0, deltaY: Number(a.dy) || h * 0.8 });
        await sleep(300);
      }
      return after();
    }
    case "page.wait": {
      const ms = Math.min(Number(a.seconds) || 15, 60) * 1000;
      if (!a.text && !a.textGone) { await sleep(ms); return after(); }
      const want = String(a.text || a.textGone);
      const until = Date.now() + ms;
      for (;;) {
        const { result } = await cdp(tabId, "Runtime.evaluate", { expression: `(document.body?.innerText || "").includes(${JSON.stringify(want)})`, returnByValue: true }).catch(() => ({ result: {} }));
        if (Boolean(result?.value) === Boolean(a.text)) break;
        if (Date.now() > until) throw new Error(`waited ${ms / 1000}s: «${want}» ${a.text ? "did not appear" : "is still there"}`);
        await sleep(300);
      }
      return after();
    }
    case "page.eval": {
      let value;
      if (useScripting) {
        value = await execInTab(tabId, (expr) => {
          // eslint-disable-next-line no-eval
          return (0, eval)(expr);
        }, [String(a.expression || "")]);
      } else if (a.ref) {
        value = await call(tabId, await resolveRef(tabId, a.ref), `function () { return Promise.resolve((${a.expression})(this)); }`);
      } else {
        const r = await cdp(tabId, "Runtime.evaluate", {
          expression: String(a.expression || ""),
          returnByValue: true,
          awaitPromise: true,
          userGesture: true,
          replMode: true,
          includeCommandLineAPI: true,
        });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "script error");
        value = r.result?.value ?? (r.result?.type === "undefined" ? null : r.result?.description ?? null);
      }
      let json;
      try { json = JSON.stringify(value === undefined ? null : value); } catch { json = JSON.stringify(String(value)); }
      return { value: cap(json, 40_000), ...(useScripting ? { fallback: "scripting" } : {}), ...(await pageState(tabId, { withSnapshot: false, since })) };
    }
    case "page.screenshot": {
      await badgeVisibility(tabId, false);
      try {
        let params = { format: "png" };
        if (a.fullPage) {
          const m = await cdp(tabId, "Page.getLayoutMetrics");
          const size = m.cssContentSize || m.contentSize;
          params = { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(Math.ceil(size.height), 16_000), scale: 1 } };
        }
        const shot = await Promise.race([
          cdp(tabId, "Page.captureScreenshot", params),
          sleep(20_000).then(() => { throw new Error("the tab gave no picture in 20s (a background tab may not paint): chrome_tabs activate it first"); }),
        ]);
        return { png: shot.data, ...(await pageState(tabId, { withSnapshot: false, since })) };
      } finally {
        await badgeVisibility(tabId, true);
      }
    }
    case "debug.console": {
      const limit = Number(a.limit) || 100;
      const items = rec.console.filter((e) => !a.errorsOnly || /error|exception|network|assert/.test(e.level)).filter((e) => !a.filter || e.text.includes(a.filter)).slice(-limit);
      if (a.clear) { rec.console = []; rec.reported = 0; }
      return { tabId, url: tab.url, recordingSince: "the moment Griffin first worked in this tab", count: items.length, console: items };
    }
    case "debug.network": {
      const limit = Number(a.limit) || 100;
      let items = rec ? [...rec.net.values()] : (detachedCache.get(tabId)?.net || []);
      let source = rec ? "cdp" : "cache";
      if (!items.length || a.includeResources) {
        const resEntries = await resourceTimingEntries(tabId, useScripting);
        if (!items.length) {
          items = resEntries;
          source = "resource-timing";
        } else if (resEntries.length) {
          const seen = new Set(items.map((e) => e.url));
          for (const r of resEntries) if (!seen.has(r.url)) items.push(r);
          source = "cdp+resource-timing";
        }
      }
      const filtered = items
        .filter((e) => !a.filter || (e.url || "").includes(a.filter))
        .filter((e) => !a.errorsOnly || e.failed || e.status >= 400)
        .slice(-limit)
        .map(brief);
      if (a.clear && rec) rec.net.clear();
      return {
        tabId,
        url: tab.url,
        source,
        ...(useScripting ? { fallback: "scripting" } : {}),
        ...(source === "resource-timing" ? { hint: "Loaded before Griffin attached; showing Performance Resource Timing entries (reload for headers/bodies)." } : {}),
        count: filtered.length,
        requests: filtered,
      };
    }
    case "debug.request": {
      const e = rec.net.get(String(a.requestId || ""));
      if (!e) throw new Error("no such requestId in this tab (reload to capture full headers/bodies, or see chrome_devtools network)");
      const out = {
        ...brief(e),
        statusText: e.statusText,
        mimeType: e.mimeType,
        remote: e.remote,
        protocol: e.protocol,
        initiator: e.initiator,
        redirectChain: e.redirects,
        requestHeaders: maskHeaders(e.requestHeaders),
        responseHeaders: maskHeaders(e.responseHeaders),
      };
      if (e.hasPostData) {
        let body = e.postData;
        if (body == null) { try { body = (await cdp(tabId, "Network.getRequestPostData", { requestId: e.requestId })).postData; } catch {} }
        out.postData = body == null ? "(not available any more)" : cap(maskBody(body), 8000);
      }
      try {
        const body = await cdp(tabId, "Network.getResponseBody", { requestId: e.requestId });
        out.body = body.base64Encoded ? `(binary, ${Math.round((body.body.length * 3) / 4)} bytes)` : cap(body.body, 20_000);
      } catch {
        out.body = "(not available: the page navigated since, or Chrome dropped it; reload and read it right after)";
      }
      return out;
    }
    case "debug.performance": {
      if (useScripting) {
        const nav = await execInTab(tabId, () => ({
          navigation: performance.getEntriesByType("navigation")[0] || null,
          resourcesCount: performance.getEntriesByType("resource").length,
          memory: performance.memory ? { usedJSHeapSize: performance.memory.usedJSHeapSize, totalJSHeapSize: performance.memory.totalJSHeapSize } : null,
        }));
        return { tabId, url: tab.url, fallback: "scripting", ...nav };
      }
      await cdp(tabId, "Performance.enable").catch(() => {});
      const { metrics } = await cdp(tabId, "Performance.getMetrics");
      const nav = await cdp(tabId, "Runtime.evaluate", { expression: "JSON.stringify(performance.getEntriesByType('navigation')[0] || null)", returnByValue: true });
      return { tabId, url: tab.url, metrics: Object.fromEntries((metrics || []).map((m) => [m.name, m.value])), navigation: JSON.parse(nav.result?.value || "null") };
    }
    case "debug.dom": {
      const html = useScripting
        ? await execInTab(tabId, () => document.documentElement.outerHTML)
        : a.ref
          ? await call(tabId, await resolveRef(tabId, a.ref), function () { return this.nodeType === 1 ? this.outerHTML : this.textContent; })
          : (await cdp(tabId, "Runtime.evaluate", { expression: "document.documentElement.outerHTML", returnByValue: true })).result?.value;
      return {
        tabId,
        url: tab.url,
        ...(useScripting ? { fallback: "scripting" } : {}),
        html: cap(String(html || "").replace(new RegExp(`<div id="${BADGE_ID}"[^>]*></div>`), ""), 60_000),
      };
    }
    case "debug.storage": {
      const data = await readStorage(tabId, useScripting);
      return { tabId, url: tab.url, ...(useScripting ? { fallback: "scripting" } : {}), ...data };
    }
    case "debug.styles": {
      if (!a.ref && !a.filter) throw new Error("give ref (from chrome_snapshot) or filter (CSS selector)");
      const objId = a.ref
        ? await resolveRef(tabId, a.ref)
        : (await cdp(tabId, "Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(String(a.filter))})` })).result?.objectId;
      if (!objId) throw new Error(`element not found (${a.ref || a.filter})`);
      const info = await call(tabId, objId, function () {
        const el = this.nodeType === 1 ? this : this.parentElement;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const keys = [
          "display", "position", "top", "right", "bottom", "left", "zIndex",
          "width", "height", "margin", "padding", "boxSizing",
          "color", "backgroundColor", "border", "borderRadius", "opacity", "visibility", "overflow",
          "fontFamily", "fontSize", "fontWeight", "lineHeight", "textAlign", "direction",
          "flexDirection", "alignItems", "justifyContent", "gap", "gridTemplateColumns",
        ];
        const computed = {};
        for (const k of keys) computed[k] = cs[k];
        return {
          tag: el.tagName.toLowerCase(),
          id: el.id || undefined,
          className: typeof el.className === "string" ? el.className : undefined,
          rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
          computed,
        };
      });
      return { tabId, url: tab.url, ...info };
    }
    case "cdp": {
      if (!/^[A-Z][A-Za-z]+\.[a-zA-Z]+$/.test(String(a.method || ""))) throw new Error("method is like Domain.command");
      const result = await cdp(tabId, a.method, a.params || {});
      const json = JSON.stringify(result ?? null);
      return { tabId, result: json.length > 60_000 ? `${json.slice(0, 60_000)}… [truncated]` : result };
    }
    default:
      throw new Error(`unknown command ${cmd}`);
  }
}
