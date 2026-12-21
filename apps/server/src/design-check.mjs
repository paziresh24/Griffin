import dns from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assertPublicUrl, storeMedia } from "./media.mjs";

// design_check: the objective half of the design process (owner 2026-12-21: designs from every engine came
// out careless — overflowing pages, clipped labels, covered buttons, off-brand colours). A real Chromium
// renders the page at each viewport and theme, a small script in the page measures it (collect), and the
// rules below (checkSnapshot, pure) turn the measurements into findings. lintSource is the static half,
// over the files the turn changed. design-gate.mjs makes the runner ask for it after a UI edit.

export const DESIGN_CHECK_TOOL = "design_check";
export const DEFAULT_VIEWPORTS = [{ width: 1440, height: 900 }, { width: 768, height: 1024 }, { width: 375, height: 812 }];
const RUN_MS = 90_000;
const MOBILE_MAX = 600;
const PERSIAN = /[\u0600-\u06FF]/;

// --- colours -------------------------------------------------------------------------------------
/** "rgb(1, 2, 3)" / "rgba(1, 2, 3, 0.5)" / "#abc" → [r, g, b, a]; null for anything else. */
export function parseColor(value) {
  const s = String(value || "").trim().toLowerCase();
  let m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (m) {
    const a = m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return [+m[1], +m[2], +m[3], a];
  }
  m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (!m || ![3, 4, 6, 8].includes(m[1].length)) return null;
  const h = m[1].length <= 4 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
}
const over = (top, bottom) => {
  const a = top[3] + bottom[3] * (1 - top[3]);
  if (!a) return [0, 0, 0, 0];
  return [0, 1, 2].map((i) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a).concat(a);
};
const luminance = ([r, g, b]) => {
  const ch = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};
/** WCAG contrast of a text colour over a stack of backgrounds (top first, canvas assumed white below). */
export function contrastRatio(text, stack = []) {
  let bg = [255, 255, 255, 1];
  for (const layer of [...stack].reverse()) {
    const c = parseColor(layer);
    if (c) bg = over(c, bg);
  }
  const fg = over(parseColor(text) || [0, 0, 0, 1], bg);
  const [l1, l2] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (l1 + 0.05) / (l2 + 0.05);
}
const rgbKey = (value) => {
  const c = parseColor(value);
  return c ? c.slice(0, 3).map(Math.round).join(",") : null;
};

// --- the rules over one rendered page --------------------------------------------------------------
/**
 * Findings for one snapshot (what collect() measured at one viewport and theme). Pure: tests feed it
 * synthetic boxes and styles. Each finding: { severity: FAIL|WARN|INFO, rule, viewport, theme, selector, detail }.
 */
export function checkSnapshot(snap, { theme = "light", dir = "auto", selectors = {} } = {}) {
  const vw = snap.viewport.width;
  const vp = `${vw}x${snap.viewport.height}`;
  const out = [];
  const add = (severity, rule, selector, detail) => out.push({ severity, rule, viewport: vp, theme, selector: selector || null, detail });
  const els = (snap.elements || []).filter((e) => e.w > 0 && e.h > 0);

  // 1. wider than the screen: the document scrolls sideways; name the boxes that stick out.
  if ((snap.doc?.scrollWidth || 0) > vw + 1) {
    const culprits = els.filter((e) => !e.clip && (e.x + e.w > vw + 1 || e.x < -1)).sort((a, b) => b.x + b.w - (a.x + a.w)).slice(0, 5);
    add("FAIL", "horizontal-overflow", culprits.map((e) => e.sel).join(", ") || "html", `page is ${snap.doc.scrollWidth}px wide in a ${vw}px viewport`);
  }
  for (const e of els) {
    // 2. text cut by its own box (an ellipsis is a choice, still worth a look)
    if (e.text && e.cw > 0 && e.sw > e.cw + 2 && !/auto|scroll/.test(e.ox || "") && !["INPUT", "TEXTAREA", "SELECT"].includes(e.tag)) {
      add(e.to === "ellipsis" ? "WARN" : "FAIL", "clipped-text", e.sel, `text needs ${e.sw}px, box is ${e.cw}px${e.to === "ellipsis" ? " (ellipsis)" : ""}: «${e.text.slice(0, 50)}»`);
    }
    // 3. a control another element sits on
    if ((e.inter || e.protect) && e.covered) add("FAIL", "covered-control", e.sel, `covered at its centre by ${e.covered}`);
    if (e.protect && e.clip) add("FAIL", "protected-hidden", e.sel, "a protected element is clipped by an ancestor");
    // 4. tap targets on a phone (inline links in running text are exempt, as in WCAG 2.5.8)
    if (e.inter && vw < MOBILE_MAX && !e.inline) {
      const small = Math.min(e.w, e.h);
      if (small < 24) add("FAIL", "tap-target", e.sel, `${Math.round(e.w)}×${Math.round(e.h)}px (minimum 24, aim for 44)`);
      else if (small < 44) add("WARN", "tap-target", e.sel, `${Math.round(e.w)}×${Math.round(e.h)}px (aim for 44×44)`);
    }
    // 5. contrast, WCAG AA (approximate: the composited background under the box)
    if (e.text && e.color) {
      if (e.bgImage) add("INFO", "contrast-unknown", e.sel, "text over an image or gradient: check its contrast by eye");
      else {
        const ratio = contrastRatio(e.color, e.bg || []);
        const large = e.fs >= 24 || (e.fs >= 18.66 && e.fw >= 700);
        const need = large ? 3 : 4.5;
        if (ratio < need) add("FAIL", "contrast", e.sel, `${ratio.toFixed(2)}:1, needs ${need}:1 (${e.color} on ${(e.bg || [])[0] || "white"}): «${e.text.slice(0, 40)}»`);
      }
    }
  }
  for (const sel of snap.missingProtect || []) add("FAIL", "protected-hidden", sel, "a protected element is not visible");
  // 6. one filled primary action per region
  if (selectors.primary?.length) {
    const byRegion = new Map();
    for (const e of els.filter((x) => x.primary)) byRegion.set(e.region || "page", [...(byRegion.get(e.region || "page") || []), e]);
    for (const [region, list] of byRegion) if (list.length > 1) add("WARN", "primary-actions", list.map((e) => e.sel).join(", "), `${list.length} primary buttons in one region (${region}); keep one`);
  }
  // 7. the page's own errors
  for (const text of (snap.console || []).slice(0, 5)) add("FAIL", "console-error", null, String(text).slice(0, 300));
  for (const text of (snap.pageErrors || []).slice(0, 5)) add("FAIL", "page-error", null, String(text).slice(0, 300));
  // 8. values outside the tokens (only when a tokens file was given)
  if (snap.tokens) out.push(...offTokens(els, snap.tokens).map((f) => ({ ...f, viewport: vp, theme })));
  // 9. RTL hygiene
  const rtl = dir === "rtl" || (dir === "auto" && snap.doc?.dir === "rtl");
  if (dir === "rtl" && snap.doc?.dir && snap.doc.dir !== "rtl") add("WARN", "rtl-direction", "html", `the page renders ${snap.doc.dir}, rtl expected (dir="rtl" on <html>)`);
  if (rtl) {
    const left = els.filter((e) => e.text && e.ta === "left");
    for (const e of left.slice(0, 8)) add("WARN", "rtl-physical", e.sel, "text-align: left on a text block (use start)");
    for (const r of (snap.physical || []).slice(0, 10)) add("WARN", "rtl-physical", r.selector, `${r.props.join(", ")} in a style rule (use margin/padding-inline-start/end, inset-inline-start/end)`);
    for (const e of els.filter((x) => x.text && PERSIAN.test(x.text) && /[0-9]/.test(x.text)).slice(0, 5)) add("INFO", "latin-digits", e.sel, `Latin digits in Persian text: «${e.text.slice(0, 40)}»`);
  }
  return out;
}

function offTokens(els, tokens) {
  const out = [];
  const colors = new Set((tokens.colors || []).map(rgbKey).filter(Boolean));
  const radii = new Set((tokens.radii || []).map(String));
  const sizes = new Set((tokens.fontSizes || []).map(String));
  const tally = (kind, value, e) => {
    const key = `${kind}\u0000${value}`;
    const row = out.find((r) => r.key === key);
    if (row) row.count += 1;
    else out.push({ key, kind, value, count: 1, sel: e.sel });
  };
  for (const e of els) {
    if (colors.size) {
      for (const value of [e.text ? e.color : null, e.ownBg, e.bc]) {
        const c = parseColor(value);
        if (c && c[3] > 0 && !colors.has(rgbKey(value))) tally("colour", value, e);
      }
    }
    if (radii.size && e.br && e.br !== "0px" && !radii.has(e.br)) tally("radius", e.br, e);
    if (sizes.size && e.text && e.fs && !sizes.has(`${e.fs}px`)) tally("font-size", `${e.fs}px`, e);
  }
  return out
    .sort((a, b) => b.count - a.count)
    .slice(0, 20)
    .map((r) => ({ severity: "WARN", rule: "off-token", selector: r.sel, detail: `${r.kind} ${r.value} (${r.count} element${r.count > 1 ? "s" : ""}) is not in the tokens` }));
}

// --- tokens file -----------------------------------------------------------------------------------
const COLORISH = /^(#[0-9a-f]{3,8}\b|(rgb|hsl|hwb|lab|lch|oklab|oklch|color)a?\()/i;
/** {colors, radii, fontSizes}: raw values from CSS custom properties or a JSON tokens file. */
export function parseTokens(text, file = "") {
  const pairs = [];
  if (/\.json$/i.test(file) || /^\s*[[{]/.test(text)) {
    const walk = (node, keys) => {
      if (node && typeof node === "object" && !Array.isArray(node)) {
        if ("$value" in node || "value" in node) return pairs.push([[...keys, node.$type || node.type || ""].join("."), String(node.$value ?? node.value)]);
        for (const [k, v] of Object.entries(node)) walk(v, [...keys, k]);
      } else if (typeof node === "string" || typeof node === "number") pairs.push([keys.join("."), String(node)]);
    };
    walk(JSON.parse(text), []);
  } else {
    for (const m of String(text).matchAll(/--([\w-]+)\s*:\s*([^;{}]+)/g)) pairs.push([m[1], m[2].trim()]);
  }
  const tokens = { colors: [], radii: [], fontSizes: [] };
  for (const [name, value] of pairs) {
    const n = name.toLowerCase();
    if (/radius|rounded/.test(n)) tokens.radii.push(value);
    else if (/font-?size|text-(xs|sm|base|lg|xl|\d)|fontsize|\bfs\b|type-?scale/.test(n) || (/size/.test(n) && /font|text|type/.test(n))) tokens.fontSizes.push(value);
    else if (COLORISH.test(value) || /colou?r/.test(n)) tokens.colors.push(value);
  }
  return tokens;
}

// --- static lint over changed files ----------------------------------------------------------------
const COMPONENT = /\.(jsx|tsx|vue|svelte)$/i;
const TOKEN_FILE = /(token|theme|colou?rs?|palette|tailwind\.config|globals?\.css|variables)/i;
const PHYSICAL_TW = /(?<![\w:-])-?(?:[a-z0-9]+:)*(ml|mr|pl|pr|left|right)-(?:\[[^\]]+\]|[\w./]+)|(?<![\w-])(?:[a-z0-9]+:)*text-(left|right)(?![\w-])/g;
/**
 * Findings for one source file. deps: the package.json dependency names next to it; shadcn: a
 * components.json exists. Each finding: { severity, rule, file, line, detail }.
 */
export function lintSource(file, text, { deps = [], shadcn = false } = {}) {
  const out = [];
  const lines = String(text).split("\n");
  const has = (re) => deps.some((d) => re.test(d));
  const component = COMPONENT.test(file);
  const markup = component || /\.html?$/i.test(file);
  const add = (rule, line, detail) => out.length < 40 && out.push({ severity: "WARN", rule, file, line, detail });
  lines.forEach((raw, i) => {
    const line = raw.slice(0, 400);
    if (component && !TOKEN_FILE.test(file)) {
      const m = /(?<![\w&])#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{1,5})?\b|\b(?:rgba?|hsla?|oklch)\(/.exec(line);
      if (m && !/^\s*(\/\/|\*|<!--)/.test(line)) add("raw-colour", i + 1, `${m[0]} — use a token / theme variable`);
    }
    if (markup) {
      for (const m of line.matchAll(PHYSICAL_TW)) {
        if (!/class(Name)?\s*=|cn\(|clsx\(|cva\(|tw`|["'`]/.test(line)) break;
        add("physical-utility", i + 1, `${m[0]} — use ms-/me-/ps-/pe-/start-/end-/text-start/text-end`);
      }
    }
    if (component && has(/^lucide-react$/) && /<svg[\s>]/.test(line)) add("inline-svg-icon", i + 1, "inline <svg> — lucide-react is installed, use its icon");
    if (component && (has(/^@radix-ui\//) || has(/^radix-ui$/) || shadcn) && !/components\/ui\//.test(file) && /role=["'{`]+(dialog|alertdialog|menu|listbox)|aria-modal/.test(line)) {
      add("hand-rolled-overlay", i + 1, "hand-rolled dialog/menu — use the Radix / shadcn component the project has");
    }
    if ((component || /components\/.*\.(s?css)$/i.test(file)) && has(/^(motion|framer-motion)$/) && /@keyframes\b/.test(line)) add("raw-keyframes", i + 1, "@keyframes in a component — motion is installed, animate with it");
  });
  return out;
}

/** The dependency names of the package.json nearest to `file` (up to `root`), and whether shadcn's components.json sits there. */
export function projectOf(file, root) {
  for (let dir = path.dirname(file); dir.startsWith(root); dir = path.dirname(dir)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      return { deps: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }), shadcn: fs.existsSync(path.join(dir, "components.json")) };
    } catch {
      if (dir === root || dir === path.dirname(dir)) break;
    }
  }
  return { deps: [], shadcn: false };
}

// --- the report ------------------------------------------------------------------------------------
export function summarize(findings) {
  const n = (s) => findings.filter((f) => f.severity === s).length;
  return { fail: n("FAIL"), warn: n("WARN"), info: n("INFO") };
}
/** The first line is read by the runner's design gate (design-gate.mjs CHECK_LINE): keep its shape. */
export function reportMarkdown({ target, findings, lint = [], shots = [] }) {
  const all = [...findings, ...lint];
  const { fail, warn, info } = summarize(all);
  const esc = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
  // The same finding at several viewports/themes is one row.
  const groups = new Map();
  for (const f of findings) {
    const key = [f.severity, f.rule, f.selector, f.detail].join("\u0000");
    const g = groups.get(key) || { ...f, viewports: new Set(), themes: new Set() };
    g.viewports.add(f.viewport);
    g.themes.add(f.theme);
    groups.set(key, g);
  }
  const grouped = [...groups.values()];
  const rows = grouped.slice(0, 60).map((f) => `| ${f.severity} | ${f.rule} | ${[...f.viewports].join(" ")} | ${[...f.themes].join(" ")} | ${esc(f.selector)} | ${esc(f.detail)} |`);
  const lintRows = lint.slice(0, 40).map((f) => `| ${f.severity} | ${f.rule} | ${esc(f.file)}:${f.line} | ${esc(f.detail)} |`);
  return [
    `design_check: ${fail} FAIL, ${warn} WARN, ${info} INFO — ${target || "files"}`,
    "",
    rows.length ? ["| severity | rule | viewport | theme | selector | detail |", "|---|---|---|---|---|---|", ...rows].join("\n") : "",
    grouped.length > 60 ? `… ${grouped.length - 60} more in the JSON` : "",
    lintRows.length ? ["", "Static lint:", "| severity | rule | where | detail |", "|---|---|---|---|", ...lintRows].join("\n") : "",
    shots.length ? `\nScreenshots (failing elements outlined red, warnings orange): ${shots.map((s) => s.path).join(", ")}` : "",
    fail ? "\nFix every FAIL, then run design_check again." : "",
  ].filter(Boolean).join("\n");
}

// --- the page side: runs inside Chromium ------------------------------------------------------------
function collect({ primary = [], protect = [], tokenValues = null }) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "META", "LINK", "BR", "HEAD", "TITLE"]);
  const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[tabindex]:not([tabindex="-1"])';
  const REGION = "section,header,footer,main,aside,nav,form,dialog,article,[role=dialog],[data-region]";
  const all = (list) => new Set(list.flatMap((s) => { try { return [...document.querySelectorAll(s)]; } catch { return []; } }));
  const primarySet = all(primary);
  const protectSet = all(protect);
  const sel = (el) => {
    const part = (e) => e.id ? `${e.tagName.toLowerCase()}#${e.id}` : `${e.tagName.toLowerCase()}${[...e.classList].slice(0, 2).map((c) => `.${c}`).join("")}`;
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 3; e = e.parentElement) {
      parts.unshift(part(e));
      if (e.id) break;
    }
    return parts.join(" > ").slice(0, 160);
  };
  const transparent = (c) => !c || c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c);
  const bgOf = (el) => {
    const stack = [];
    for (let p = el; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.backgroundImage && cs.backgroundImage !== "none") return { image: true, stack };
      if (!transparent(cs.backgroundColor)) {
        stack.push(cs.backgroundColor);
        if (!/rgba/.test(cs.backgroundColor)) break;
      }
    }
    return { image: false, stack };
  };
  const clipped = (el, r) => {
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/hidden|clip|auto|scroll/.test(cs.overflowX) || /hidden|clip/.test(cs.overflow)) {
        const pr = p.getBoundingClientRect();
        if (r.left < pr.left - 1 || r.right > pr.right + 1) return true;
      }
    }
    return false;
  };
  const elements = [];
  const nodes = [...document.body.querySelectorAll("*")].filter((el) => !SKIP.has(el.tagName)).slice(0, 4000);
  window.__dc = nodes;
  const interactive = new Set(document.querySelectorAll(INTERACTIVE));
  nodes.forEach((el, i) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim().slice(0, 160);
    const inter = interactive.has(el) && !el.disabled;
    const bg = text ? bgOf(el) : { image: false, stack: [] };
    elements.push({
      i,
      sel: sel(el),
      tag: el.tagName,
      x: Math.round(r.left),
      y: Math.round(r.top + window.scrollY),
      w: Math.round(r.width),
      h: Math.round(r.height),
      text,
      inter,
      inline: el.tagName === "A" && cs.display === "inline",
      clip: r.right > vw + 1 || r.left < -1 || protectSet.has(el) ? clipped(el, r) : false,
      sw: text ? el.scrollWidth : 0,
      cw: text ? el.clientWidth : 0,
      ox: cs.overflowX,
      to: cs.textOverflow,
      color: cs.color,
      bg: bg.stack,
      bgImage: bg.image,
      ownBg: transparent(cs.backgroundColor) ? null : cs.backgroundColor,
      bc: parseFloat(cs.borderTopWidth) > 0 ? cs.borderTopColor : null,
      fs: parseFloat(cs.fontSize),
      fw: Number(cs.fontWeight) || 400,
      ta: cs.textAlign,
      br: cs.borderTopLeftRadius,
      primary: primarySet.has(el),
      protect: protectSet.has(el),
      region: primarySet.has(el) && el.closest(REGION) ? sel(el.closest(REGION)) : null,
      covered: null,
    });
  });
  // What sits on each control: scrolled to the middle of the screen, elementFromPoint at its centre.
  for (const e of elements.filter((x) => x.inter || x.protect).slice(0, 400)) {
    const el = nodes[e.i];
    window.scrollTo({ top: Math.max(0, e.y - vh / 2), behavior: "instant" });
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > vw || cy > vh) continue;
    const hit = document.elementFromPoint(cx, cy);
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el) && !(el.labels && [...el.labels].some((l) => l.contains(hit)))) e.covered = sel(hit);
  }
  window.scrollTo({ top: 0, behavior: "instant" });
  const missingProtect = protect.filter((s) => { try { const el = document.querySelector(s); return !el || !el.getClientRects().length; } catch { return false; } });
  // Physical left/right in the page's own style sheets (computed styles cannot tell them from logical ones).
  const physical = [];
  // text-align is read from the computed style (checkSnapshot), not here: a rule and its elements would say it twice.
  const PHYS = /(?:^|[\s;{])((?:margin|padding)-(?:left|right)|(?<![-\w])(?:left|right)(?=\s*:))/g;
  const scan = (rules) => {
    for (const rule of rules) {
      if (physical.length >= 30) return;
      if (rule.cssRules && !rule.selectorText) { scan(rule.cssRules); continue; }
      if (!rule.selectorText || !rule.style) continue;
      const body = rule.style.cssText;
      const props = [...new Set([...body.matchAll(PHYS)].map((m) => m[1].replace(/\s+/g, " ")))];
      if (!props.length) continue;
      let count = 0;
      try { count = document.querySelectorAll(rule.selectorText).length; } catch {}
      if (count) physical.push({ selector: rule.selectorText.slice(0, 120), props, count });
    }
  };
  for (const sheet of document.styleSheets) { try { scan(sheet.cssRules); } catch {} }
  let tokens = null;
  if (tokenValues) {
    const probe = document.createElement("div");
    document.body.appendChild(probe);
    const norm = (prop, list) => [...new Set(list.map((v) => { probe.style[prop] = ""; probe.style[prop] = v; return probe.style[prop] ? getComputedStyle(probe)[prop] : null; }).filter(Boolean))];
    tokens = { colors: norm("color", tokenValues.colors || []), radii: norm("borderTopLeftRadius", tokenValues.radii || []), fontSizes: norm("fontSize", tokenValues.fontSizes || []) };
    probe.remove();
  }
  return {
    viewport: { width: vw, height: vh },
    doc: { scrollWidth: document.documentElement.scrollWidth, dir: getComputedStyle(document.body || document.documentElement).direction },
    elements,
    missingProtect,
    physical,
    tokens,
  };
}
function outline(marks) {
  for (const [i, color] of marks) {
    const el = window.__dc?.[i];
    if (el) el.style.setProperty("outline", `3px solid ${color}`, "important");
  }
}

// --- running it ------------------------------------------------------------------------------------
/** The URL to open: an http(s) URL, or an .html file under one of `roots` (as file://). */
export function resolveTarget(target, roots) {
  const t = String(target || "").trim();
  if (/^https?:\/\//i.test(t)) return new URL(t);
  if (!path.isAbsolute(t)) throw new Error("target must be an http(s) URL or an absolute path to an .html file in the workspace");
  const real = fs.realpathSync(t);
  if (!roots.some((r) => real === r || real.startsWith(r.endsWith(path.sep) ? r : r + path.sep))) throw new Error("target file is outside the workspace");
  if (!/\.html?$/i.test(real)) throw new Error("target file must be .html");
  return pathToFileURL(real);
}

/**
 * Renders `target` at every viewport × theme and returns { findings, shots }. The page's own scripts run:
 * requests to private addresses other than the target's own origin are refused (the app's network
 * stays out of reach), and file:// only inside `roots`. Always closes the browser; `timeoutMs` bounds all of it.
 */
export async function runDesignCheck({ target, viewports = DEFAULT_VIEWPORTS, themes = ["light", "dark"], dir = "auto", selectors = {}, tokens = null, roots, outDir, loadChromium, executablePath, timeoutMs = RUN_MS, lookup = dns.lookup }) {
  const url = resolveTarget(target, roots);
  const chromium = await loadChromium();
  const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run"] });
  let timer = null;
  const work = (async () => {
    const findings = [];
    const shots = [];
    const blocked = new Set();
    const publicHost = new Map();
    fs.mkdirSync(outDir, { recursive: true });
    for (const theme of themes) {
      for (const vp of viewports) {
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: theme === "dark" ? "dark" : "light", deviceScaleFactor: 1 });
        await context.route("**/*", async (route) => {
          const req = new URL(route.request().url());
          const allowed = req.protocol === "data:" || req.protocol === "blob:" || req.origin === url.origin && req.protocol !== "file:"
            || (req.protocol === "file:" && roots.some((r) => decodeURIComponent(req.pathname).startsWith(r)))
            || (/^https?:$/.test(req.protocol) && (publicHost.get(req.host) ?? publicHost.set(req.host, await assertPublicUrl(req.href, { lookup }).then(() => true, () => false)).get(req.host)));
          if (allowed) return route.continue();
          blocked.add(req.href);
          return route.abort("blockedbyclient");
        });
        const page = await context.newPage();
        const consoleErrors = [];
        const pageErrors = [];
        page.on("console", (m) => {
          if (m.type() === "error" && !blocked.has(m.location()?.url || "") && !/ERR_BLOCKED_BY_CLIENT/.test(m.text())) consoleErrors.push(m.text());
        });
        page.on("pageerror", (e) => pageErrors.push(String(e?.message || e)));
        await page.goto(url.href, { waitUntil: "load", timeout: 30_000 });
        await page.waitForTimeout(400);
        const snap = await page.evaluate(collect, { primary: selectors.primary || [], protect: selectors.protect || [], tokenValues: tokens });
        snap.console = consoleErrors;
        snap.pageErrors = pageErrors;
        const found = checkSnapshot(snap, { theme, dir, selectors });
        findings.push(...found);
        const bySel = new Map(snap.elements.map((e) => [e.sel, e.i]));
        // FAILs last, so their red wins over a warning's orange on the same element.
        const marks = found.filter((f) => f.selector && f.severity !== "INFO").sort((a, b) => (a.severity === "FAIL") - (b.severity === "FAIL")).flatMap((f) => f.selector.split(", ").map((s) => [bySel.get(s), f.severity === "FAIL" ? "#e11d48" : "#f59e0b"])).filter(([i]) => i != null);
        await page.evaluate(outline, marks);
        const file = path.join(outDir, `${vp.width}x${vp.height}-${theme}.png`);
        // The whole page (an overflow shows as the extra width), up to four screens tall. No clip: on an rtl page
        // that overflows, page x 0 is the empty far left.
        const tall = (await page.evaluate(() => document.documentElement.scrollHeight)) > vp.height * 4;
        await page.screenshot({ path: file, fullPage: !tall });
        shots.push({ path: file, viewport: `${vp.width}x${vp.height}`, theme, fail: found.filter((f) => f.severity === "FAIL").length });
        await context.close();
      }
    }
    return { findings, shots, blocked: [...blocked].slice(0, 10) };
  })();
  try {
    return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`design_check took longer than ${Math.round(timeoutMs / 1000)} s`)), timeoutMs); })]);
  } finally {
    clearTimeout(timer);
    work.catch(() => {});
    await browser.close().catch(() => {});
  }
}

// --- the tool ----------------------------------------------------------------------------------------
const inside = (file, roots) => roots.some((r) => file === r || file.startsWith(r + path.sep));
const realRoots = (roots) => [...new Set(roots.map((r) => { try { return fs.realpathSync(r); } catch { return null; } }).filter(Boolean))];
function viewportsOf(list) {
  if (!Array.isArray(list) || !list.length) return DEFAULT_VIEWPORTS;
  return list.slice(0, 6).map((v) => {
    const [w, h] = typeof v === "string" ? v.split(/[x×]/i).map(Number) : [Number(v?.width), Number(v?.height)];
    if (!(w >= 200 && w <= 4000 && h >= 200 && h <= 4000)) throw new Error(`bad viewport ${JSON.stringify(v)} (e.g. "375x812")`);
    return { width: Math.round(w), height: Math.round(h) };
  });
}

/** Where the last design_check of a chat left its screenshots (design_critique reads them). */
export const lastCheckKey = (chatId) => `design-check:${chatId}`;

/**
 * design_check for one chat. roots: the folders whose files it may open (the workspace, or a member's own
 * folder); outRoot: where screenshots go (<data>/design-check). chromiumPath null = no browser on this install.
 */
export function designCheckTool({ store, chatId, roots, outRoot, loadChromium, chromiumPath }) {
  const storeShot = (s) => {
    const { raw, ...media } = storeMedia(store, { chatId, name: path.basename(s.path), mimeType: "image/png", data: fs.readFileSync(s.path), meta: { source: "design_check", title: `${s.viewport} ${s.theme}` } });
    return { mediaId: media.mediaId, media };
  };
  const ok = (value, images = []) => ({ content: [{ type: "text", text: JSON.stringify(value) }, ...images] });
  const fail = (error) => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: String(error?.message || error) }) }] });
  return {
    description:
      "Objective design check of a page you built: renders it in a real Chromium at desktop/tablet/phone (default 1440x900, 768x1024, 375x812) in light and dark, and reports FAIL/WARN/INFO for horizontal overflow, clipped text, controls covered by other elements, tap targets under 24/44px on phones, WCAG AA text contrast, console/page errors, more than one primary button per region (selectors.primary), colours/radii/font sizes outside a tokens file (tokens), and RTL hygiene (dir: rtl). files: also lints changed source files (raw colours, physical Tailwind utilities, inline SVG icons with lucide-react, hand-rolled dialogs with Radix/shadcn, raw @keyframes with motion). Returns a report and screenshots with failing elements outlined. Run it after every UI change, fix every FAIL, run it again.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "http(s) URL of the page (a dev server or preview), or an absolute path to an .html file in the workspace" },
        viewports: { type: "array", items: { type: "string" }, description: 'e.g. ["1440x900","375x812"]' },
        themes: { type: "array", items: { type: "string", enum: ["light", "dark"] } },
        dir: { type: "string", enum: ["auto", "rtl", "ltr"], description: "the direction the page should have (rtl turns on the RTL checks)" },
        tokens: { type: "string", description: "absolute path of a tokens file: CSS custom properties or JSON" },
        selectors: { type: "object", properties: { protect: { type: "array", items: { type: "string" } }, primary: { type: "array", items: { type: "string" } } }, additionalProperties: false },
        files: { type: "array", items: { type: "string" }, description: "changed source files to lint (absolute paths)" },
      },
      additionalProperties: false,
    },
    async execute(args) {
      try {
        const allowed = realRoots(roots);
        if (!args?.target && !args?.files?.length) return fail("give target (a URL or an .html path) and/or files to lint");
        const lint = [];
        for (const raw of (args.files || []).slice(0, 50)) {
          const file = path.resolve(String(raw));
          let real;
          try { real = fs.realpathSync(file); } catch { lint.push({ severity: "INFO", rule: "missing-file", file, line: 0, detail: "not found" }); continue; }
          if (!inside(real, allowed)) return fail(`${raw} is outside the workspace`);
          if (fs.statSync(real).size > 400_000) continue;
          lint.push(...lintSource(real, fs.readFileSync(real, "utf8"), projectOf(real, allowed.find((r) => inside(real, [r])))));
        }
        if (!args.target) {
          const report = reportMarkdown({ target: null, findings: [], lint }).replace(/^design_check:/, "design_check (lint only):");
          return ok({ report, lint });
        }
        if (!chromiumPath) return ok({ report: "design_check: unavailable — this install has no Chromium; review the page by hand and say so in your answer.", lint });
        let tokens = null;
        if (args.tokens) {
          const file = fs.realpathSync(path.resolve(String(args.tokens)));
          if (!inside(file, allowed)) return fail("tokens file is outside the workspace");
          tokens = parseTokens(fs.readFileSync(file, "utf8"), file);
        }
        const themes = (Array.isArray(args.themes) && args.themes.length ? args.themes : ["light", "dark"]).filter((t) => t === "light" || t === "dark");
        const outDir = path.join(outRoot, String(chatId).replace(/[^\w-]/g, "_"), String(Date.now()));
        const { findings, shots, blocked } = await runDesignCheck({ target: args.target, viewports: viewportsOf(args.viewports), themes, dir: args.dir || "auto", selectors: args.selectors || {}, tokens, roots: allowed, outDir, loadChromium, executablePath: chromiumPath });
        const media = shots.map((s) => ({ ...s, ...storeShot(s) }));
        // The chat keeps its pictures in its media; on disk only the last few runs stay (design_critique reads the newest).
        const runs = fs.readdirSync(path.dirname(outDir)).sort();
        for (const old of runs.slice(0, -5)) fs.rmSync(path.join(path.dirname(outDir), old), { recursive: true, force: true });
        store.setKv(lastCheckKey(chatId), { at: new Date().toISOString(), target: String(args.target), shots: shots.map((s) => s.path), ...summarize(findings) });
        const worst = [...media].sort((a, b) => b.fail - a.fail);
        const images = worst.slice(0, 2).map((s) => ({ type: "image", data: fs.readFileSync(s.path).toString("base64"), mimeType: "image/png" }));
        return ok({
          report: reportMarkdown({ target: args.target, findings, lint, shots }),
          summary: summarize([...findings, ...lint]),
          findings: findings.slice(0, 200),
          lint,
          ...(blocked.length ? { blockedRequests: blocked } : {}),
          screenshots: media.map(({ path: p, viewport, theme, fail: f, mediaId }) => ({ path: p, viewport, theme, fail: f, mediaId })),
          media: worst[0]?.media || null,
        }, images);
      } catch (error) {
        // No playwright-core or a Chromium that will not start: nothing to check with, not a design failure.
        if (/playwright-core is not installed|Failed to launch|Executable doesn't exist|browserType\.launch/i.test(String(error?.message))) {
          return ok({ report: `design_check: unavailable — the browser did not start (${String(error.message).split("\n")[0].slice(0, 160)}); review the page by hand and say so in your answer.` });
        }
        return fail(error);
      }
    },
  };
}
