const $ = (id) => document.getElementById(id);
const ask = (msg) => chrome.runtime.sendMessage(msg);

const STATE_WORD = {
  on: "وصل",
  connecting: "در حال اتصال…",
  paused: "متوقف",
  error: "خطا",
  off: "قطع",
};

let lastStatus = null;
let activeTab = "servers";
let addOpen = false;
let editingId = null;
let confirmingUnpair = null;

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "style") node.setAttribute("style", v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (v != null && v !== false) node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of [].concat(children)) {
    if (c == null || c === false) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

function fmtCountdown(sec) {
  if (sec == null) return "دستی";
  if (sec <= 0) return "در حال بستن…";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function hexOf(color) {
  return lastStatus?.colorHex?.[color] || "#f97316";
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return ""; }
}

function switchTab(name) {
  activeTab = name;
  for (const b of document.querySelectorAll(".tab")) {
    b.classList.toggle("active", b.dataset.tab === name);
  }
  for (const p of ["servers", "groups", "settings"]) {
    $(`panel-${p}`).hidden = p !== name;
  }
}

for (const b of document.querySelectorAll(".tab")) {
  b.addEventListener("click", () => switchTab(b.dataset.tab));
}

function renderServers(s) {
  const list = $("serverList");
  list.textContent = "";
  const items = s.servers || [];
  $("serversCount").textContent = String(items.length);
  $("serversCount").classList.toggle("has", items.length > 0);

  if (!items.length) {
    list.appendChild(el("div", { class: "empty", text: "هنوز به هیچ گریفینی وصل نیستید. از فرم پایین یک گریفین اضافه کنید." }));
    addOpen = true;
  }

  for (const srv of items) {
    const meta = [];
    if (srv.label) meta.push(el("span", { class: "meta-chip", text: srv.label }));
    if (srv.controlledTabs) meta.push(el("span", { class: "meta-chip", text: `${srv.controlledTabs} تب کنترل‌شده` }));
    if (srv.groupCount) meta.push(el("span", { class: "meta-chip", text: `${srv.groupCount} گروه` }));

    const card = el("div", { class: "card" }, [
      el("div", { class: "srv-head" }, [
        el("img", {
          src: "icon48.png",
          alt: "",
          style: "width:32px;height:32px;border-radius:9px;flex:none;border:1px solid var(--border)",
        }),
        el("div", { class: "srv-main" }, [
          el("div", { class: "srv-title" }, [
            el("span", { class: "srv-name", text: srv.name || hostOf(srv.server) || "گریفین" }),
            el("span", { class: `pill ${srv.state}`, text: STATE_WORD[srv.state] || srv.state }),
          ]),
          el("div", { class: "srv-url", text: srv.server }),
        ]),
      ]),
      meta.length ? el("div", { class: "srv-meta" }, meta) : null,
      srv.error ? el("div", { class: "err", text: srv.error }) : null,
      srv.latest ? el("div", { class: "err", style: "background:var(--accent-soft);color:var(--accent-text)", text: `نسخهٔ ${srv.latest} آماده است؛ دوباره دانلود و Reload کنید.` }) : null,
      el("div", { class: "actions" }, [
        el("button", {
          type: "button",
          class: "btn flex",
          text: srv.enabled ? "توقف" : "اتصال مجدد",
          onclick: async () => {
            await ask({ type: srv.enabled ? "pause" : "resume", id: srv.id });
            setTimeout(render, 250);
          },
        }),
        el("button", {
          type: "button",
          class: "btn",
          text: editingId === srv.id ? "بستن" : "ویرایش نام",
          onclick: () => {
            editingId = editingId === srv.id ? null : srv.id;
            renderServers(lastStatus);
          },
        }),
        el("button", {
          type: "button",
          class: `btn${confirmingUnpair === srv.id ? " danger" : ""}`,
          text: confirmingUnpair === srv.id ? "مطمئنید؟ حذف" : "قطع جفت",
          onclick: async () => {
            if (confirmingUnpair !== srv.id) {
              confirmingUnpair = srv.id;
              renderServers(lastStatus);
              setTimeout(() => { if (confirmingUnpair === srv.id) { confirmingUnpair = null; if (lastStatus) renderServers(lastStatus); } }, 4000);
              return;
            }
            confirmingUnpair = null;
            await ask({ type: "unpair", id: srv.id });
            render();
          },
        }),
      ]),
    ]);

    if (editingId === srv.id) {
      const nameIn = el("input", { type: "text", value: srv.name || "" });
      const labelIn = el("input", { type: "text", value: srv.label || "" });
      card.appendChild(el("div", { class: "edit-box" }, [
        el("div", { class: "row2" }, [
          el("div", {}, [el("label", { text: "نام نمایشی در افزونه" }), nameIn]),
          el("div", {}, [el("label", { text: "نام مرورگر" }), labelIn]),
        ]),
        el("button", {
          type: "button",
          class: "btn primary",
          style: "width:100%;margin-top:8px",
          text: "ذخیره",
          onclick: async () => {
            await ask({ type: "updateServer", id: srv.id, name: nameIn.value, label: labelIn.value });
            editingId = null;
            render();
          },
        }),
      ]));
    }

    list.appendChild(card);
  }

  $("addForm").hidden = !addOpen;
  $("showAddBtn").hidden = addOpen;
}

function renderGroups(s) {
  const list = $("groupList");
  list.textContent = "";
  const groups = s.groups || [];
  const ungrouped = s.ungroupedControlled || [];
  const totalCount = groups.length + ungrouped.length;
  $("groupsCount").textContent = String(totalCount);
  $("groupsCount").classList.toggle("has", totalCount > 0);
  $("closeAllBtn").hidden = groups.length === 0;

  if (!groups.length && !ungrouped.length) {
    list.appendChild(el("div", { class: "empty", text: "الان هیچ گروه یا تب کنترل‌شده‌ای باز نیست." }));
  }

  for (const g of groups) {
    const colorHex = hexOf(g.color);
    const host = hostOf(g.serverUrl);
    const statusText = g.active
      ? "در حال کار"
      : g.legacy
        ? "گروه قدیمی"
        : g.closesInSec != null
          ? `بستن در ${fmtCountdown(g.closesInSec)}`
          : "دستی";

    const ownerBadge = el("span", { class: "owner-chip" }, [
      el("span", { text: g.serverName || "گریفین" }),
      host ? el("span", { class: "host-chip", text: `(${host})` }) : null,
    ]);

    const card = el("div", { class: "grp-card" }, [
      el("div", { class: "grp-top" }, [
        el("div", { class: "grp-stripe", style: `background:${colorHex};min-height:32px` }),
        el("div", {
          class: "grp-body",
          title: "رفتن به این گروه",
          onclick: () => ask({ type: "focusGroup", groupId: g.groupId }),
        }, [
          el("div", { class: "grp-title", text: g.title }),
          el("div", { class: "grp-sub" }, [
            ownerBadge,
            el("span", { text: `${g.tabCount} تب` }),
            g.controlledCount ? el("span", { style: "color:var(--accent-text);font-weight:600", text: `· ${g.controlledCount} فعال` }) : null,
            el("span", { text: `· ${statusText}` }),
          ]),
        ]),
        el("button", {
          type: "button",
          class: "grp-close",
          title: g.openedCount ? "بستن این گروه" : "خارج کردن تب‌ها از گروه",
          text: "×",
          onclick: async () => {
            await ask({ type: "closeGroup", groupId: g.groupId, onlyOpened: true });
            render();
          },
        }),
      ]),
    ]);

    if (Array.isArray(g.tabs) && g.tabs.length) {
      const tabRows = g.tabs.slice(0, 6).map((t) =>
        el("div", {
          class: "grp-tab-row",
          title: t.url || t.title,
          onclick: () => ask({ type: "focusTab", tabId: t.tabId }),
        }, [
          el("span", { class: `grp-tab-dot${t.controlled ? " live" : ""}` }),
          el("span", { class: "grp-tab-title", text: t.title || t.url || "تب" }),
          t.controlled ? el("span", { class: "owner-chip", style: "font-size:9.5px", text: t.serverName || g.serverName }) : null,
        ])
      );
      if (g.tabs.length > 6) {
        tabRows.push(el("div", { style: "font-size:10px;color:var(--subtle);padding-right:12px", text: `و ${g.tabs.length - 6} تب دیگر…` }));
      }
      card.appendChild(el("div", { class: "grp-tabs" }, tabRows));
    }

    list.appendChild(card);
  }

  $("ungroupedBox").hidden = ungrouped.length === 0;
  const uList = $("ungroupedList");
  uList.textContent = "";
  for (const t of ungrouped) {
    const host = hostOf(t.serverUrl);
    uList.appendChild(el("div", { class: "grp-card" }, [
      el("div", { class: "grp-top" }, [
        el("span", { class: "grp-tab-dot live" }),
        el("div", {
          class: "grp-body",
          onclick: () => ask({ type: "focusTab", tabId: t.tabId }),
        }, [
          el("div", { class: "grp-title", text: t.title || t.url || "تب" }),
          el("div", { class: "grp-sub" }, [
            el("span", { class: "owner-chip" }, [
              el("span", { text: t.serverName || "گریفین" }),
              host ? el("span", { class: "host-chip", text: `(${host})` }) : null,
            ]),
          ]),
        ]),
        el("button", {
          type: "button",
          class: "grp-close",
          title: "قطع کنترل این تب",
          text: "×",
          onclick: async () => {
            await ask({ type: "detachTab", tabId: t.tabId });
            render();
          },
        }),
      ]),
    ]));
  }
}

function renderSettings(s) {
  const p = s.prefs || {};
  $("prefAutoClose").value = String(p.autoCloseMin ?? 3);
  $("prefMaxGroups").value = String(p.maxFinishedGroups ?? 1);
  $("prefShowChatTitle").checked = p.showChatTitle !== false;

  $("diagIncognito").textContent = s.allowedIncognito ? "فعال" : "غیرفعال";
  $("diagIncognito").className = s.allowedIncognito ? "ok-text" : "warn-text";
  $("diagFile").textContent = s.allowedFileUrls ? "فعال" : "غیرفعال";
  $("diagFile").className = s.allowedFileUrls ? "ok-text" : "warn-text";
}

async function render() {
  const s = await ask({ type: "status" });
  if (!s) return;
  lastStatus = s;

  $("version").textContent = `v${s.version}`;
  const items = s.servers || [];
  const connected = items.filter((x) => x.state === "on").length;
  const errors = items.filter((x) => x.state === "error").length;

  const pill = $("summaryPill");
  if (connected > 0) {
    pill.className = "summary-pill ok";
    $("summaryText").textContent = items.length > 1 ? `${connected} از ${items.length} وصل` : "وصل است";
  } else if (errors > 0) {
    pill.className = "summary-pill err";
    $("summaryText").textContent = "خطای اتصال";
  } else if (items.some((x) => x.state === "connecting")) {
    pill.className = "summary-pill warn";
    $("summaryText").textContent = "در حال اتصال";
  } else if (items.some((x) => x.state === "paused")) {
    pill.className = "summary-pill";
    $("summaryText").textContent = "متوقف";
  } else {
    pill.className = "summary-pill";
    $("summaryText").textContent = "وصل نیست";
  }

  const updateSrv = items.find((x) => x.latest) || null;
  $("updateBanner").hidden = !s.latest;
  $("updateText").textContent = s.latest
    ? `نسخهٔ ${s.latest} آماده است. روی همان پوشه باز کنید و در chrome://extensions دکمهٔ Reload را بزنید (اتصال‌ها حفظ می‌شوند).`
    : "";
  $("updateDownloadBtn").dataset.url = updateSrv ? `${updateSrv.server}/api/mybrowser/extension.zip` : "";

  if (!$("addServer").value && s.defaultServer && !items.some((x) => x.server === s.defaultServer)) {
    $("addServer").value = s.defaultServer;
  }
  if (!$("addLabel").placeholder && s.defaultLabel) $("addLabel").placeholder = s.defaultLabel;

  renderServers(s);
  renderGroups(s);
  renderSettings(s);
}

$("showAddBtn").addEventListener("click", () => {
  addOpen = true;
  $("addError").hidden = true;
  renderServers(lastStatus);
});
$("cancelAddBtn").addEventListener("click", () => {
  addOpen = false;
  $("addError").hidden = true;
  renderServers(lastStatus);
});

$("addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("pairBtn").disabled = true;
  $("pairBtn").textContent = "در حال اتصال…";
  $("addError").hidden = true;
  const r = await ask({
    type: "pair",
    server: $("addServer").value,
    code: $("addCode").value,
    name: $("addName").value,
    label: $("addLabel").value,
  });
  $("pairBtn").disabled = false;
  $("pairBtn").textContent = "اتصال";
  if (!r?.ok) {
    $("addError").hidden = false;
    $("addError").textContent = r?.error || "اتصال انجام نشد";
    return;
  }
  $("addCode").value = "";
  $("addName").value = "";
  addOpen = false;
  await render();
});

$("closeAllBtn").addEventListener("click", async () => {
  await ask({ type: "closeAllGroups", onlyOpened: true });
  render();
});

async function savePrefs() {
  await ask({
    type: "savePrefs",
    prefs: {
      autoCloseMin: Number($("prefAutoClose").value),
      maxFinishedGroups: Number($("prefMaxGroups").value),
      showChatTitle: $("prefShowChatTitle").checked,
    },
  });
  render();
}
$("prefAutoClose").addEventListener("change", savePrefs);
$("prefMaxGroups").addEventListener("change", savePrefs);
$("prefShowChatTitle").addEventListener("change", savePrefs);
$("openExtBtn").addEventListener("click", () => ask({ type: "openExtensionsPage" }));
$("updateReloadBtn").addEventListener("click", () => ask({ type: "openExtensionsPage" }));
$("updateDownloadBtn").addEventListener("click", () => {
  const url = $("updateDownloadBtn").dataset.url;
  if (url) chrome.tabs.create({ url });
});

chrome.runtime.onMessage.addListener((m) => { if (m.type === "state") render(); });
setInterval(() => { if (activeTab === "groups" && (lastStatus?.groups?.length || lastStatus?.ungroupedControlled?.length)) render(); }, 5000);
render();
